import assert from 'node:assert/strict';
import { after, afterEach, before, beforeEach, mock, test } from 'node:test';
import type { AddressInfo } from 'node:net';
import { Prisma } from '@prisma/client';

// Cliente falso instalado antes dos imports: estes testes nunca acessam banco ou pagamentos reais.
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = 'postgresql://test:test@127.0.0.1:1/test';
process.env.DIRECT_URL = process.env.DATABASE_URL;
process.env.MP_ACCESS_TOKEN = 'TEST-kit-delivery';
process.env.ADMIN_SECRET_KEY = 'local-kit-delivery-test-session';
process.env.ADMIN_AUTH_ENABLED = 'true';
const unexpected = async (): Promise<never> => { throw new Error('Acesso não simulado bloqueado'); };
global.prismaGlobal = {
  pedido: { findUnique: unexpected, updateMany: unexpected, count: unexpected, findMany: unexpected, findFirst: unexpected },
  pagamento: { findFirst: unexpected },
  configLote: { findFirst: unexpected, findMany: unexpected },
  $queryRaw: unexpected, $executeRaw: unexpected, $transaction: unexpected,
  entregaKitTeste: { findMany: unexpected, create: unexpected, deleteMany: unexpected },
} as unknown as import('@prisma/client').PrismaClient;

const { prisma } = await import('../config/db.js');
const { Payment, Preference } = await import('mercadopago');
const { app } = await import('../app.js');
const { criarCookieSessaoAdmin } = await import('./adminAuthService.js');
const { gerarComprovantePedidoCliente } = await import('./paymentService.js');
const { EVENTO_TESTE_KITS, participantesTesteKits, CONFIRMACAO_REINICIAR_KITS, informacoesTesteKits } = await import('./kitDeliveryTestService.js');
const server = app.listen(0, '127.0.0.1');
let origin: string;
const id = '11111111-1111-4111-8111-111111111111';
const order = {
  id, cpf: '123.456.789-00', email: 'pessoa@example.test', status: 'APROVADO', kitEntregueEm: null,
  numeroInscricao: 42, codigoPedido: 'KIT42', nomePessoa: 'Pessoa Teste', nomeEvento: 'Corrida Local',
  lote: 'Kit completo', distancia: '5KM', categoria: 'MASCULINO', valorIngresso: 90,
  descontoCupom: 10, codigoCupom: 'TESTE10', total: 85, criadoEm: new Date('2026-11-01T12:00:00Z'),
  idPagamento: '123', idPreferencia: 'preferencia-teste', referenciaExterna: id,
};
const headers = () => ({ Cookie: criarCookieSessaoAdmin().cookie.split(';')[0]!, 'Content-Type': 'application/json' });
const deliver = () => fetch(`${origin}/admin/pedidos/${id}/kit`, { method: 'PATCH', headers: headers(), body: '{}' });

before(async () => {
  if (!server.listening) await new Promise<void>((resolve) => server.once('listening', resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
beforeEach(() => {
  mock.method(prisma.pedido, 'findUnique', async () => ({ ...order }));
  mock.method(Payment.prototype, 'get', async () => ({ id: 123, external_reference: id, status: 'approved', transaction_amount: 85, currency_id: 'BRL', collector_id: 456 }));
  mock.method(Preference.prototype, 'get', async () => ({ collector_id: 456 }));
  mock.method(prisma, '$queryRaw', async () => []);
  mock.method(prisma, '$executeRaw', async () => 1);
  mock.method(prisma.entregaKitTeste, 'findMany', async () => []);
  let queue = Promise.resolve();
  mock.method(prisma, '$transaction', (callback: (client: typeof prisma) => Promise<unknown>) => {
    const result = queue.then(() => callback(prisma));
    queue = result.then(() => undefined, () => undefined);
    return result;
  });
});
afterEach(() => mock.restoreAll());
after(async () => { await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())); });

test('health identifica a versão com conferência financeira obrigatória na entrega', async () => {
  const response = await fetch(origin + '/health');
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('x-payment-delivery-check'), 'required');
  assert.deepEqual(await response.json(), { ok: true });
});

test('consulta, baixa e comprovante exigem sessão administrativa', async () => {
  for (const [method, path] of [
    ['GET', '/admin/inscricoes?cpf=12345678900'],
    ['PATCH', `/admin/pedidos/${id}/kit`],
    ['GET', `/admin/pedidos/${id}/comprovante`],
    ['GET', '/admin/entrega-kits/eventos'],
    ['GET', '/admin/entrega-kits/resumo'],
    ['POST', '/admin/entrega-kits/teste/reiniciar'],
  ]) {
    const response = await fetch(`${origin}${path}`, { method });
    assert.equal(response.status, 401, `${method} ${path}`);
  }
});

test('CPF com e sem pontuação usa correspondência exata, evento e todas as datas', async () => {
  const count = mock.method(prisma.pedido, 'count', async () => 1);
  const find = mock.method(prisma.pedido, 'findMany', async () => [order]);
  for (const cpf of ['12345678900', '123.456.789-00']) {
    const response = await fetch(`${origin}/admin/inscricoes?cpf=${encodeURIComponent(cpf)}&nomeEvento=Corrida%20Local`, { headers: headers() });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.pedidos[0].id, id);
    assert.equal(body.pedidos[0].kitEntregueEm, null);
    const query = find.mock.calls.at(-1)!.arguments[0]!;
    assert.deepEqual(new Set((query.where?.cpf as Prisma.StringFilter).in), new Set(['12345678900', '123.456.789-00']));
    assert.equal(query.where?.nomeEvento, 'Corrida Local');
    assert.equal(query.where?.criadoEm, undefined);
    assert.equal(query.where?.status, undefined, 'pagamentos pendentes também devem aparecer para explicar o bloqueio');
    assert.equal(query.select?.kitEntregueEm, true);
    assert.equal(count.mock.callCount() > 0, true);
  }
});

test('entrega prioriza inscrição aprovada antes da paginação, preservando tentativas pendentes', async () => {
  const pending = Array.from({ length: 25 }, (_, index) => ({ ...order, id: `pending-${index}`, status: 'PENDENTE' }));
  const approved = { ...order, id: 'approved-old' };
  let rows = [...pending, approved];
  const filtered = (where?: Prisma.PedidoWhereInput) => {
    const status = Array.isArray(where?.AND) ? where.AND[1]?.status : undefined;
    return status === 'APROVADO' ? rows.filter(row => row.status === 'APROVADO')
      : typeof status === 'object' && status && status.not === 'APROVADO' ? rows.filter(row => row.status !== 'APROVADO') : rows;
  };
  mock.method(prisma.pedido, 'count', async ({ where }: Prisma.PedidoCountArgs) => filtered(where).length);
  mock.method(prisma.pedido, 'findMany', async ({ where, skip = 0, take = 20 }: Prisma.PedidoFindManyArgs) => filtered(where).slice(skip, skip + take));
  const query = '/admin/inscricoes?cpf=12345678900&entregaKit=true';
  const firstResponse = await fetch(origin + query, { headers: headers() });
  const first = await firstResponse.json();
  assert.equal(firstResponse.headers.get('cache-control'), 'no-store');
  assert.equal(first.totalAprovadas, 1);
  assert.equal(first.pedidos[0].id, approved.id);
  assert.equal(first.pedidos.length, 20);
  assert.equal(first.pedidos[1].status, 'PENDENTE');
  const second = await (await fetch(origin + query + '&pagina=2', { headers: headers() })).json();
  assert.equal(second.pedidos.length, 6);
  assert.equal(new Set([...first.pedidos, ...second.pedidos].map(row => row.id)).size, 26);
  const normal = await (await fetch(origin + '/admin/inscricoes?cpf=12345678900', { headers: headers() })).json();
  assert.equal(normal.pedidos[0].status, 'PENDENTE');
  assert.equal(normal.totalAprovadas, undefined);
  rows = [...pending.slice(0, 4), ...Array.from({ length: 23 }, (_, index) => ({ ...approved, id: `approved-${index}` }))];
  const split = await (await fetch(origin + query + '&pagina=2', { headers: headers() })).json();
  assert.equal(split.totalAprovadas, 23);
  assert.deepEqual(split.pedidos.map((row: { status: string }) => row.status), ['APROVADO', 'APROVADO', 'APROVADO', 'PENDENTE', 'PENDENTE', 'PENDENTE', 'PENDENTE']);
  rows = pending;
  const onlyPending = await (await fetch(origin + query, { headers: headers() })).json();
  assert.equal(onlyPending.totalAprovadas, 0);
  assert.ok(onlyPending.pedidos.every((row: { status: string }) => row.status === 'PENDENTE'));
});

test('consulta de kits mostra data do reembolso confirmado sem expor dados brutos', async () => {
  mock.method(prisma.pedido, 'count', async () => 1);
  mock.method(prisma.pedido, 'findMany', async () => [{ ...order, status: 'CANCELADO', pagamentos: [{
    status: 'CANCELADO', criadoEm: order.criadoEm, respostaRaw: { status: 'refunded', payer: { email: 'privado@example.test' },
      refunds: [{ status: 'approved', amount: 85, date_created: '2026-12-15T10:30:45-03:00' }] },
  }] }]);
  const response = await fetch(`${origin}/admin/inscricoes?cpf=12345678900`, { headers: headers() });
  assert.equal(response.status, 200);
  const pedido = (await response.json()).pedidos[0];
  assert.equal(pedido.statusReembolso, 'CONFIRMADO');
  assert.equal(pedido.reembolsadoEm, '2026-12-15T13:30:45.000Z');
  assert.equal(pedido.pagamentos, undefined);
});

test('consulta rejeita CPF incompleto e IDs inválidos antes de acessar dados', async () => {
  mock.method(console, 'error', () => undefined);
  for (const cpf of ['', '123', '123456789001', 'abc12345678900', '123&cpf=456']) {
    const response = await fetch(`${origin}/admin/inscricoes?cpf=${encodeURIComponent(cpf)}`, { headers: headers() });
    assert.equal(response.status, 400, cpf);
  }
  for (const [method, suffix] of [['PATCH', 'kit'], ['GET', 'comprovante']]) {
    const response = await fetch(`${origin}/admin/pedidos/invalido/${suffix}`, { method, headers: headers() });
    assert.equal(response.status, 400);
  }
});

test('baixa registra data/hora sem alterar status financeiro', async () => {
  const update = mock.method(prisma.pedido, 'updateMany', async () => ({ count: 1 }));
  const response = await deliver();
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.id, id);
  assert.match(result.message, /KIT APROVADO/);
  assert.ok(Number.isFinite(Date.parse(result.kitEntregueEm)));
  const query = update.mock.calls[0]!.arguments[0]!;
  assert.deepEqual(query.where, { id, status: 'APROVADO', kitEntregueEm: null });
  assert.deepEqual(Object.keys(query.data), ['kitEntregueEm']);
});

test('terceiro fica no registro da entrega sem alterar titular ou pagamento', async () => {
  const update = mock.method(prisma.pedido, 'updateMany', async () => ({ count: 1 }));
  const audit = mock.method(prisma, '$executeRaw', async () => 1);
  const response = await fetch(`${origin}/admin/pedidos/${id}/kit`, { method: 'PATCH', headers: headers(),
    body: JSON.stringify({ recebedorTerceiro: { nomeCompleto: ' Maria  da Silva ', cpf: '529.982.247-25' } }) });
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).recebedorTerceiro, { nomeCompleto: 'Maria da Silva', cpf: '52998224725' });
  assert.deepEqual(Object.keys(update.mock.calls[0]!.arguments[0]!.data), ['kitEntregueEm']);
  const args = audit.mock.calls[0]!.arguments as unknown[];
  assert.ok(args.includes('Maria da Silva'));
  assert.ok(args.includes('52998224725'));
});

test('dados inválidos do terceiro impedem qualquer baixa', async () => {
  const update = mock.method(prisma.pedido, 'updateMany', async () => ({ count: 1 }));
  for (const recebedorTerceiro of [null, [], {}, { nomeCompleto: 'Maria', cpf: '52998224725' },
    { nomeCompleto: 'Maria Silva', cpf: '11111111111' }, { nomeCompleto: 'Maria Silva', cpf: '52998224724' }]) {
    const response = await fetch(`${origin}/admin/pedidos/${id}/kit`, { method: 'PATCH', headers: headers(), body: JSON.stringify({ recebedorTerceiro }) });
    assert.equal(response.status, 400);
  }
  assert.equal(update.mock.callCount(), 0);
});

test('consulta recupera o terceiro vinculado ao horário desta entrega', async () => {
  const kitEntregueEm = new Date('2026-12-15T12:00:00.000Z');
  mock.method(prisma.pedido, 'count', async () => 1);
  mock.method(prisma.pedido, 'findMany', async () => [{ ...order, kitEntregueEm }]);
  mock.method(prisma, '$queryRaw', async () => [
    { pedido_id: id, entregue_em: new Date('2026-12-14T12:00:00.000Z'), nome_terceiro: 'Terceiro Antigo', cpf_terceiro: '11144477735' },
    { pedido_id: id, entregue_em: kitEntregueEm, nome_terceiro: 'Maria Silva', cpf_terceiro: '52998224725' },
  ]);
  const response = await fetch(`${origin}/admin/inscricoes?cpf=12345678900`, { headers: headers() });
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).pedidos[0].recebedorTerceiro, { nomeCompleto: 'Maria Silva', cpf: '52998224725' });
});

test('pendente, rejeitado e cancelado não permitem entrega', async () => {
  mock.method(prisma.pedido, 'updateMany', async () => ({ count: 0 }));
  const find = mock.method(prisma.pedido, 'findUnique', async () => ({ ...order, status: 'PENDENTE' }));
  for (const status of ['PENDENTE', 'REJEITADO', 'CANCELADO']) {
    find.mock.mockImplementation(async () => ({ ...order, status }));
    const response = await deliver();
    assert.equal(response.status, 409, status);
    assert.match((await response.json()).erro, /pagamento aprovado/);
  }
});

test('baixa repetida mantém data original e informa kit já entregue', async () => {
  const original = new Date('2026-12-06T15:00:00Z');
  mock.method(prisma.pedido, 'updateMany', async () => ({ count: 0 }));
  mock.method(prisma.pedido, 'findUnique', async () => ({ ...order, kitEntregueEm: original }));
  const response = await deliver();
  assert.equal(response.status, 409);
  assert.match((await response.json()).erro, /KIT JÁ ENTREGUE/);
});

test('pedido inexistente retorna 404', async () => {
  mock.method(prisma.pedido, 'updateMany', async () => ({ count: 0 }));
  mock.method(prisma.pedido, 'findUnique', async () => null);
  assert.equal((await deliver()).status, 404);
  assert.equal((await fetch(`${origin}/admin/pedidos/${id}/comprovante`, { headers: headers() })).status, 404);
});

test('duas baixas simultâneas têm apenas um sucesso na escrita condicional', async () => {
  let kitEntregueEm: Date | null = null;
  let writes = 0;
  mock.method(prisma.pedido, 'updateMany', async (args: Prisma.PedidoUpdateManyArgs) => {
    assert.equal(args.where?.status, 'APROVADO');
    assert.equal(args.where?.kitEntregueEm, null);
    if (kitEntregueEm) return { count: 0 };
    kitEntregueEm = args.data.kitEntregueEm as Date;
    writes += 1;
    return { count: 1 };
  });
  mock.method(prisma.pedido, 'findUnique', async () => ({ ...order, kitEntregueEm }));
  const responses = await Promise.all([deliver(), deliver()]);
  assert.deepEqual(responses.map((response) => response.status).sort(), [200, 409]);
  assert.equal(writes, 1);
});

test('aprovação grava responsável da sessão na mesma transação; repetição não duplica auditoria', async () => {
  const { confirmarEntregaKit } = await import('./kitDeliveryService.js');
  const operador = { sessao_id: '22222222-2222-4222-8222-222222222222', acesso_id: '33333333-3333-4333-8333-333333333333', nome_completo: 'Operador Teste', cpf: '52998224725' };
  let delivered: Date | null = null;
  mock.method(prisma.pedido, 'updateMany', async ({ data }: Prisma.PedidoUpdateManyArgs) => {
    if (delivered) return { count: 0 };
    delivered = data.kitEntregueEm as Date; return { count: 1 };
  });
  mock.method(prisma.pedido, 'findUnique', async () => ({ ...order, kitEntregueEm: delivered }));
  const writes = mock.method(prisma, '$executeRaw', async () => 1);
  await confirmarEntregaKit(id, undefined, operador);
  assert.equal(writes.mock.callCount(), 1);
  const values = writes.mock.calls[0]!.arguments as unknown[];
  assert.ok(values.includes(operador.nome_completo)); assert.ok(values.includes(operador.cpf));
  assert.ok(values.includes(operador.sessao_id)); assert.ok(values.includes(operador.acesso_id));
  await assert.rejects(confirmarEntregaKit(id, undefined, operador), /KIT JÁ ENTREGUE/);
  assert.equal(writes.mock.callCount(), 1);
});

test('admin vê o mesmo PDF da sacola sem exigir e-mail do participante', async () => {
  mock.method(prisma.pedido, 'findUnique', async () => order);
  mock.method(prisma.pedido, 'findFirst', async () => order);
  mock.method(prisma.pagamento, 'findFirst', async () => ({ criadoEm: order.criadoEm }));
  mock.method(prisma.configLote, 'findFirst', async () => ({ id: 'kit-teste' }));
  const response = await fetch(`${origin}/admin/pedidos/${id}/comprovante`, { headers: headers() });
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type')!, /application\/pdf/);
  const adminPdf = Buffer.from(await response.arrayBuffer());
  const customer = await gerarComprovantePedidoCliente({ idPedido: id, cpf: order.cpf, email: order.email });
  assert.equal(adminPdf.subarray(0, 4).toString(), '%PDF');
  // PDFKit inclui metadados variáveis. O conteúdo comprimido das páginas deve ser idêntico.
  const streams = (buffer: Buffer) => [...buffer.toString('latin1').matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)].map((match) => match[1]);
  assert.ok(streams(adminPdf).length > 0);
  assert.deepEqual(streams(adminPdf), streams(customer.pdf));
});

test('comprovante bloqueia pagamento pendente e inscrição ainda sem número', async () => {
  const find = mock.method(prisma.pedido, 'findUnique', async () => ({ ...order, status: 'PENDENTE', numeroInscricao: order.numeroInscricao as number | null }));
  const url = `${origin}/admin/pedidos/${id}/comprovante`;
  assert.equal((await fetch(url, { headers: headers() })).status, 409);
  find.mock.mockImplementation(async () => ({ ...order, numeroInscricao: null }));
  assert.equal((await fetch(url, { headers: headers() })).status, 409);
});

test('evento fictício aparece apenas na lista administrativa de entrega', async () => {
  mock.method(prisma.configLote, 'findMany', async () => [{
    id: 'kit', nomeEvento: order.nomeEvento, distancia: '5KM', lote: order.lote,
    capacidade: 100, ativo: true, grupoCapacidade: null, capacidadeGrupo: null, precos: [],
  }]);
  const events = await fetch(`${origin}/admin/entrega-kits/eventos`, { headers: headers() });
  assert.equal(events.status, 200);
  const body = await events.json();
  const fake = body.eventos.find((event: { nomeEvento: string }) => event.nomeEvento === EVENTO_TESTE_KITS);
  assert.equal(fake.somentePainel, true);
  assert.equal(fake.cpfsTeste.length, 166);
  assert.equal(fake.origemTeste, 'Desafio Silvetes 2027');
  assert.equal(fake.totalParticipantesTeste, 166);
  assert.deepEqual(fake.contagemStatusTeste, { APROVADO: 126, PENDENTE: 32, REJEITADO: 3, CANCELADO: 5 });
  for (const example of fake.exemplosTeste) {
    assert.equal(participantesTesteKits.find(order => order.cpf === example.cpf)?.status, example.status);
  }
  const normal = await fetch(`${origin}/admin/dashboard/eventos`, { headers: headers() });
  assert.equal(normal.status, 200);
  assert.equal((await normal.json()).some((event: { nomeEvento: string }) => event.nomeEvento === EVENTO_TESTE_KITS), false);
});

test('consulta de teste usa apenas o armazenamento fictício e exige CPF completo', async () => {
  mock.method(console, 'error', () => undefined);
  mock.method(prisma.entregaKitTeste, 'findMany', async () => []);
  const query = new URLSearchParams({ nomeEvento: EVENTO_TESTE_KITS, cpf: participantesTesteKits[0]!.cpf });
  const response = await fetch(`${origin}/admin/inscricoes?${query}`, { headers: headers() });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.total, 1);
  assert.equal(body.pedidos[0].somenteTeste, true);
  assert.equal(body.pedidos[0].total, participantesTesteKits[0]!.total);
  assert.equal(body.pedidos[0].kitEntregueEm, null);
  const missing = await fetch(`${origin}/admin/inscricoes?nomeEvento=${encodeURIComponent(EVENTO_TESTE_KITS)}`, { headers: headers() });
  assert.equal(missing.status, 400);
});

test('entrega fictícia também vincula terceiro e recupera os dados na consulta', async () => {
  const fake = participantesTesteKits[0]!;
  let date: Date | null = null;
  let recipient: Record<string, unknown> | undefined;
  mock.method(prisma.entregaKitTeste, 'create', async ({ data }: Prisma.EntregaKitTesteCreateArgs) => {
    date = data.kitEntregueEm as Date;
    return data;
  });
  mock.method(prisma.entregaKitTeste, 'findMany', async () => date ? [{ id: fake.id, kitEntregueEm: date }] : []);
  mock.method(prisma, '$queryRaw', async (parts: TemplateStringsArray) => parts.join('').includes('nome_terceiro') && recipient ? [recipient] : []);
  mock.method(prisma, '$executeRaw', async (parts: TemplateStringsArray, ...values: unknown[]) => {
    if (parts.join('').includes('INSERT INTO aprovacoes_entrega_kits')) {
      recipient = { pedido_id: fake.id, entregue_em: date, nome_terceiro: values.at(-2), cpf_terceiro: values.at(-1) };
    }
    return 1;
  });
  const current = await (await fetch(`${origin}/admin/pedidos/${fake.id}`, { headers: headers() })).json();
  const response = await fetch(`${origin}/admin/pedidos/${fake.id}/kit`, { method: 'PATCH', headers: headers(), body: JSON.stringify({
    esperadoAtualizadoEm: current.atualizadoEm, recebedorTerceiro: { nomeCompleto: 'Maria Silva', cpf: '52998224725' },
  }) });
  assert.equal(response.status, 200);
  const query = new URLSearchParams({ nomeEvento: EVENTO_TESTE_KITS, cpf: fake.cpf });
  const result = await (await fetch(`${origin}/admin/inscricoes?${query}`, { headers: headers() })).json();
  assert.deepEqual(result.pedidos[0].recebedorTerceiro, { nomeCompleto: 'Maria Silva', cpf: '52998224725' });
  assert.equal(result.pedidos[0].cpf, fake.cpf);
});

test('25 mesas simultâneas só registram uma entrega fictícia', async () => {
  const dates = new Map<string, Date>();
  mock.method(prisma.entregaKitTeste, 'create', async ({ data }: Prisma.EntregaKitTesteCreateArgs) => {
    if (dates.has(data.id)) throw new Prisma.PrismaClientKnownRequestError('Duplicado', { code: 'P2002', clientVersion: 'test' });
    dates.set(data.id, data.kitEntregueEm as Date);
    return data;
  });
  mock.method(prisma.entregaKitTeste, 'findMany', async () => [...dates].map(([id, kitEntregueEm]) => ({ id, kitEntregueEm })));
  const fake = participantesTesteKits[0]!;
  const current = await (await fetch(`${origin}/admin/pedidos/${fake.id}`, { headers: headers() })).json();
  const responses = await Promise.all(Array.from({ length: 25 }, () => fetch(`${origin}/admin/pedidos/${fake.id}/kit`, { method: 'PATCH', headers: headers(), body: JSON.stringify({ esperadoAtualizadoEm: current.atualizadoEm }) })));
  assert.equal(responses.filter(response => response.status === 200).length, 1);
  assert.equal(responses.filter(response => response.status === 409).length, 24);
  assert.equal(dates.size, 1);
});

test('pagamentos fictícios não aprovados continuam bloqueados', async () => {
  for (const fake of participantesTesteKits.filter(order => order.status !== 'APROVADO')) {
    const response = await fetch(`${origin}/admin/pedidos/${fake.id}/kit`, { method: 'PATCH', headers: headers(), body: '{}' });
    assert.equal(response.status, 409);
  }
});

test('reiniciar teste exige confirmação e só pode apagar os IDs fictícios conhecidos', async () => {
  const remove = mock.method(prisma.entregaKitTeste, 'deleteMany', async () => ({ count: 2 }));
  const reset = (confirmacao: string) => fetch(`${origin}/admin/entrega-kits/teste/reiniciar`, { method: 'POST', headers: headers(), body: JSON.stringify({ confirmacao }) });
  assert.equal((await reset('')).status, 400);
  assert.equal(remove.mock.callCount(), 0);
  const response = await reset(CONFIRMACAO_REINICIAR_KITS);
  assert.equal(response.status, 200);
  assert.equal((await response.json()).entregasReiniciadas, 2);
  assert.deepEqual(remove.mock.calls[0]!.arguments[0]!.where, { id: { in: participantesTesteKits.map(order => order.id) } });
});

test('participante fictício gera PDF de teste sem pagamento real', async () => {
  const response = await fetch(`${origin}/admin/pedidos/${participantesTesteKits[0]!.id}/comprovante`, { headers: headers() });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(Buffer.from(await response.arrayBuffer()).subarray(0, 4).toString(), '%PDF');
});

test('cópia da Silvetes usa identidades fictícias, preserva volume e não inventa camisa', () => {
  assert.equal(participantesTesteKits.length, 166);
  assert.equal(new Set(participantesTesteKits.map(order => order.id)).size, 166);
  assert.equal(new Set(participantesTesteKits.map(order => order.cpf)).size, 166);
  assert.deepEqual(informacoesTesteKits.contagemStatusTeste, { APROVADO: 126, PENDENTE: 32, REJEITADO: 3, CANCELADO: 5 });
  for (const order of participantesTesteKits.slice(0, 96)) {
    assert.match(order.nomePessoa, /^Participante Teste \d+$/);
    assert.match(order.cpf, /^00000000\d{3}$/);
    assert.match(order.codigoPedido, /^TESTE-SILVETES-/);
    assert.equal(order.nomeEvento, EVENTO_TESTE_KITS);
    assert.match(order.email, /^participante\.teste\d+@example\.invalid$/);
    assert.match(order.dataNascimento, /^1990-\d{2}-15$/);
    assert.equal(order.contato, '00000000000');
    assert.equal(Boolean(order.numeroCamisa), false);
    assert.equal(order.somenteTeste, true);
    assert.equal('idPagamento' in order, false);
    assert.equal('referenciaExterna' in order, false);
    assert.equal('kitEntregueEm' in order, false);
  }
});

test('e-mail e nascimento filtram no banco e retornam dados para conferir o participante', async () => {
  mock.method(prisma.pedido, 'count', async () => 1);
  const find = mock.method(prisma.pedido, 'findMany', async () => [order]);
  for (const filter of ['email=Pessoa%40example.test', 'dataNascimento=1990-05-23']) {
    const response = await fetch(`${origin}/admin/inscricoes?${filter}&nomeEvento=Corrida%20Local`, { headers: headers() });
    assert.equal(response.status, 200);
    const query = find.mock.calls.at(-1)!.arguments[0]!;
    assert.equal(query.where?.nomeEvento, 'Corrida Local');
    assert.equal(query.where?.criadoEm, undefined);
    assert.equal(query.select?.cpf, true);
    assert.equal(query.select?.dataNascimento, true);
    if (filter.startsWith('email')) assert.deepEqual(query.where?.email, { equals: 'Pessoa@example.test', mode: 'insensitive' });
    else assert.deepEqual(query.where?.dataNascimento, { in: ['1990-05-23', '23/05/1990'] });
  }
});

test('nome aproximado encontra inscrições antes da paginação e respeita o evento', async () => {
  const count = mock.method(prisma.pedido, 'count', unexpected);
  const find = mock.method(prisma.pedido, 'findMany', async (args: Prisma.PedidoFindManyArgs | undefined) => !args?.select?.email
    ? [{ id: 'primeiro', nomePessoa: 'João Silva', status: 'PENDENTE' }, { id, nomePessoa: 'João da Silva', status: 'APROVADO' }, { id: 'outro', nomePessoa: 'Maria Souza', status: 'APROVADO' }]
    : [order]);
  const response = await fetch(`${origin}/admin/inscricoes?nomeAproximado=joao%20sliva&nomeEvento=Corrida%20Local&pagina=2&limite=1`, { headers: headers() });
  assert.equal(response.status, 200);
  const candidates = find.mock.calls[0]!.arguments[0]!;
  assert.deepEqual(candidates.select, { id: true, nomePessoa: true, status: true });
  assert.equal(candidates.where?.nomeEvento, 'Corrida Local');
  assert.equal(candidates.take, 500);
  const page = find.mock.calls[1]!.arguments[0]!;
  assert.deepEqual(page.where, { AND: [{ nomeEvento: 'Corrida Local' }, { id: { in: [id] } }] });
  assert.equal(page.skip, 0);
  assert.equal(page.take, 1);
  assert.equal(count.mock.callCount(), 0);
  const body = await response.json();
  assert.equal(body.total, 2);
  assert.equal(body.totalPaginas, 2);
  assert.deepEqual(body.pedidos.map((pedido: { id: string }) => pedido.id), [id]);
});

test('nome aproximado mantém aprovados primeiro após carregar os detalhes da página', async () => {
  const aprovadoRecente = { ...order, id: 'aprovado-recente', nomePessoa: 'João Silva', status: 'APROVADO' };
  const aprovadoAntigo = { ...order, id: 'aprovado-antigo', nomePessoa: 'João Silva', status: 'APROVADO' };
  const pendente = { ...order, id: 'pendente-recente', nomePessoa: 'João Silva', status: 'PENDENTE' };
  const cancelado = { ...order, id: 'cancelado', nomePessoa: 'João Silva', status: 'CANCELADO' };
  const count = mock.method(prisma.pedido, 'count', unexpected);
  mock.method(prisma.pedido, 'findMany', async (args: Prisma.PedidoFindManyArgs) => {
    if (args.select?.email) return [pendente, aprovadoAntigo, aprovadoRecente];
    const status = (args.where?.AND as Prisma.PedidoWhereInput[])[1]?.status;
    return status === 'APROVADO' ? [aprovadoRecente, aprovadoAntigo] : [pendente, cancelado];
  });
  const response = await fetch(`${origin}/admin/inscricoes?nomeAproximado=joao%20sliva&nomeEvento=Corrida%20Local&entregaKit=true&limite=3`, { headers: headers() });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.total, 4);
  assert.equal(body.totalAprovadas, 2);
  assert.deepEqual(body.pedidos.map((pedido: { id: string }) => pedido.id), ['aprovado-recente', 'aprovado-antigo', 'pendente-recente']);
  assert.equal(count.mock.callCount(), 0);
});

test('novos filtros inválidos são rejeitados antes de consultar o banco', async () => {
  mock.method(console, 'error', () => undefined);
  const find = mock.method(prisma.pedido, 'findMany', unexpected);
  for (const filter of ['email=', 'email=invalido', 'dataNascimento=', 'dataNascimento=2023-02-29', 'nomeAproximado=', 'nomeAproximado=ab']) {
    const response = await fetch(`${origin}/admin/inscricoes?${filter}`, { headers: headers() });
    assert.equal(response.status, 400, filter);
  }
  assert.equal(find.mock.callCount(), 0);
});

const entregarComNumero = (numeroPeito: unknown) => fetch(`${origin}/admin/pedidos/${id}/kit`, {
  method: 'PATCH', headers: headers(), body: JSON.stringify({ numeroPeito }),
});

test('salvar número exige versão e grava sem entregar o kit', async () => {
  const update = mock.method(prisma.pedido, 'updateMany', async () => ({ count: 1 }));
  const save = (esperadoAtualizadoEm?: string) => fetch(origin + '/admin/pedidos/' + id + '/numero-peito', {
    method: 'PATCH', headers: headers(), body: JSON.stringify({ esperadoAtualizadoEm, numeroPeito: 42 }),
  });
  assert.equal((await save()).status, 400);
  const version = new Date().toISOString();
  const result = await save(version);
  assert.equal(result.status, 200);
  const { where, data } = update.mock.calls[0]!.arguments[0]!;
  assert.deepEqual(where, { id, status: 'APROVADO', kitEntregueEm: null, modoNumeroPeito: 'ENTREGA', atualizadoEm: new Date(version) });
  assert.deepEqual(data, { numeroPeito: 42, atualizadoEm: new Date((await result.json()).atualizadoEm) });
});

test('número de peito só é aceito e exigido em corrida configurada', async () => {
  const update = mock.method(prisma.pedido, 'updateMany', async () => ({ count: 1 }));
  assert.equal((await entregarComNumero(42)).status, 400);
  mock.method(prisma, '$queryRaw', async () => [{ nome: order.nomeEvento }]);
  for (const invalid of [undefined, null, -1, 1.2, 0, '12', 2147483648]) {
    assert.equal((await entregarComNumero(invalid)).status, 400);
  }
  assert.equal(update.mock.callCount(), 0);
  const result = await entregarComNumero(42);
  assert.equal(result.status, 200);
  assert.equal((await result.json()).numeroPeito, 42);
  const data = update.mock.calls[0]!.arguments[0]!.data;
  assert.equal(data.numeroPeito, 42);
  assert.ok(data.kitEntregueEm instanceof Date);
});

test('número de peito repetido retorna conflito sem registrar aprovação', async () => {
  mock.method(prisma, '$queryRaw', async () => [{ nome: order.nomeEvento }]);
  const audit = mock.method(prisma, '$executeRaw', async () => 1);
  mock.method(prisma.pedido, 'updateMany', async () => {
    throw new Prisma.PrismaClientKnownRequestError('Unique constraint', {
      code: 'P2002', clientVersion: '5', meta: { target: ['nome_evento', 'numero_peito'] },
    });
  });
  const result = await entregarComNumero(42);
  assert.equal(result.status, 409);
  assert.match((await result.json()).erro, /já usado/);
  assert.equal(audit.mock.callCount(), 0);
});

test('consulta pública verifica o mesmo número em toda a corrida sem expor o titular', async () => {
  const kitId = 'catalogo-lote-' + id;
  const consultar = (numero: string) => fetch(origin + '/catalogo/numero-peito?kitId=' + kitId + '&numeroPeito=' + numero);
  const config = { nome: 'Corrida de teste', modoNumeroPeito: 'ESCOLHA', kits: [{ lotes: [{ id: kitId, ativo: true }] }] };
  mock.method(prisma, '$queryRaw', async () => [{ id, publicado: config }]);
  const lookup = mock.method(prisma.pedido, 'findUnique', async () => null as { id: string } | null);
  const free = await consultar('41');
  assert.equal(free.status, 200);
  assert.deepEqual(await free.json(), { disponivel: true });
  assert.deepEqual(lookup.mock.calls[0]!.arguments[0]!.where, { nomeEvento_numeroPeito: { nomeEvento: config.nome, numeroPeito: 41 } });
  lookup.mock.mockImplementation(async () => ({ id }));
  assert.deepEqual(await (await consultar('41')).json(), { disponivel: false });
  for (const n of ['0', '1.1', '2147483648']) assert.equal((await consultar(n)).status, 400);
  config.modoNumeroPeito = 'ENTREGA';
  assert.equal((await consultar('41')).status, 400);
  assert.equal(lookup.mock.callCount(), 2);
});

test('checkout respeita o modo do card e exige número válido na escolha', async () => {
  const { checkoutBib } = await import('./catalogService.js');
  for (const mode of [undefined, 'INSCRICAO', 'ENTREGA'] as const) {
    assert.equal(checkoutBib(mode, undefined), undefined);
    assert.throws(() => checkoutBib(mode, 7), /não permite/);
  }
  for (const n of [undefined, null, '42', 0, -1, 3.5, 2147483648]) assert.throws(() => checkoutBib('ESCOLHA', n), /positivo/);
  assert.equal(checkoutBib('ESCOLHA', 42), 42);
});

test('dez inscrições de peito permitem busca por CPF, e-mail e nome e atribuição única na entrega', async () => {
  const group = participantesTesteKits.filter(item => item.numeroPeitoNaEntrega);
  assert.equal(group.length, 10);
  const states: { id: string; dados: { numeroPeito: number }; atualizado_em: Date }[] = [];
  mock.method(prisma, '$queryRaw', async (sql: TemplateStringsArray) => sql.join('').includes('FROM atendimentos_kits_teste') ? states : []);
  mock.method(prisma, '$executeRaw', async (sql: TemplateStringsArray, id: string, numeroPeito: number) => {
    if (sql.join('').includes('jsonb_build_object')) states.push({ id, dados: { numeroPeito }, atualizado_em: new Date() });
    return 1;
  });
  mock.method(prisma.entregaKitTeste, 'create', async ({ data }: Prisma.EntregaKitTesteCreateArgs) => data);
  async function searchBy(filters: Record<string, string>) {
    const query = new URLSearchParams({ nomeEvento: EVENTO_TESTE_KITS, entregaKit: 'true', ...filters });
    const res = await fetch(origin + '/admin/inscricoes?' + query, { headers: headers() });
    assert.equal(res.status, 200);
    return (await res.json()).pedidos;
  }
  for (const item of group) {
    const filters: Record<string, string>[] = [{ cpf: item.cpf }, { email: item.email }, { nomeAproximado: item.nomePessoa }];
    for (const filter of filters) {
      const results = await searchBy(filter);
      const found = results.find((row: { id: string }) => row.id === item.id);
      assert.equal(found.numeroPeitoNaEntrega, true);
      assert.equal(found.status, 'APROVADO');
      assert.equal(found.numeroPeito, null);
    }
  }
  async function deliver(index: number, numeroPeito?: number) {
    const item = group[index]!;
    const [current] = await searchBy({ cpf: item.cpf });
    return fetch(origin + '/admin/pedidos/' + item.id + '/kit', {
      method: 'PATCH', headers: headers(), body: JSON.stringify({ esperadoAtualizadoEm: current.atualizadoEm, numeroPeito }),
    });
  }
  assert.equal((await deliver(0)).status, 400);
  assert.equal((await deliver(0, 0)).status, 400);
  const current = (await searchBy({ cpf: group[0]!.cpf }))[0];
  const saved = await fetch(origin + '/admin/pedidos/' + current.id + '/numero-peito', {
    method: 'PATCH', headers: headers(), body: JSON.stringify({ esperadoAtualizadoEm: current.atualizadoEm, numeroPeito: 501 }),
  });
  assert.equal(saved.status, 200);
  const pending = (await searchBy({ cpf: group[0]!.cpf }))[0];
  assert.equal(pending.numeroPeito, 501);
  assert.equal(pending.kitEntregueEm, null);
  assert.equal((await deliver(1, 501)).status, 409);
  assert.equal((await deliver(0, 501)).status, 200);
  assert.equal((await searchBy({ cpf: group[0]!.cpf }))[0].numeroPeito, 501);
  assert.equal((await deliver(1, 501)).status, 409);
  assert.equal((await deliver(1, 502)).status, 200);
});
