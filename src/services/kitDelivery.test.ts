import assert from 'node:assert/strict';
import { after, afterEach, before, mock, test } from 'node:test';
import type { AddressInfo } from 'node:net';
import type { Prisma } from '@prisma/client';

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
  configLote: { findFirst: unexpected },
} as unknown as import('@prisma/client').PrismaClient;

const { prisma } = await import('../config/db.js');
const { app } = await import('../app.js');
const { criarCookieSessaoAdmin } = await import('./adminAuthService.js');
const { gerarComprovantePedidoCliente } = await import('./paymentService.js');
const server = app.listen(0, '127.0.0.1');
let origin: string;
const id = '11111111-1111-4111-8111-111111111111';
const order = {
  id, cpf: '123.456.789-00', email: 'pessoa@example.test', status: 'APROVADO', kitEntregueEm: null,
  numeroInscricao: 42, codigoPedido: 'KIT42', nomePessoa: 'Pessoa Teste', nomeEvento: 'Corrida Local',
  lote: 'Kit completo', distancia: '5KM', categoria: 'MASCULINO', valorIngresso: 90,
  descontoCupom: 10, codigoCupom: 'TESTE10', total: 85, criadoEm: new Date('2026-11-01T12:00:00Z'),
};
const headers = () => ({ Cookie: criarCookieSessaoAdmin().cookie.split(';')[0]!, 'Content-Type': 'application/json' });
const deliver = () => fetch(`${origin}/admin/pedidos/${id}/kit`, { method: 'PATCH', headers: headers(), body: '{}' });

before(async () => {
  if (!server.listening) await new Promise<void>((resolve) => server.once('listening', resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(() => mock.restoreAll());
after(async () => { await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())); });

test('consulta, baixa e comprovante exigem sessão administrativa', async () => {
  for (const [method, path] of [
    ['GET', '/admin/inscricoes?cpf=12345678900'],
    ['PATCH', `/admin/pedidos/${id}/kit`],
    ['GET', `/admin/pedidos/${id}/comprovante`],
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
  const count = mock.method(prisma.pedido, 'count', async () => 1);
  const find = mock.method(prisma.pedido, 'findMany', async (args: Prisma.PedidoFindManyArgs | undefined) => args?.select?.nomePessoa && !args?.select?.status
    ? [{ id, nomePessoa: 'João da Silva' }, { id: 'outro', nomePessoa: 'Maria Souza' }]
    : [order]);
  const response = await fetch(`${origin}/admin/inscricoes?nomeAproximado=joao%20sliva&nomeEvento=Corrida%20Local&pagina=2&limite=1`, { headers: headers() });
  assert.equal(response.status, 200);
  const candidates = find.mock.calls[0]!.arguments[0]!;
  assert.deepEqual(candidates.select, { id: true, nomePessoa: true });
  assert.equal(candidates.where?.nomeEvento, 'Corrida Local');
  assert.equal(candidates.take, undefined);
  const page = find.mock.calls[1]!.arguments[0]!;
  assert.deepEqual(page.where?.id, { in: [id] });
  assert.equal(page.skip, 1);
  assert.equal(page.take, 1);
  assert.deepEqual(count.mock.calls[0]!.arguments[0]?.where?.id, { in: [id] });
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
