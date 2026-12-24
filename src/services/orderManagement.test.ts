import assert from 'node:assert/strict';
import { after, afterEach, before, mock, test } from 'node:test';
import { Payment, Preference } from 'mercadopago';
import type { AddressInfo } from 'node:net';

process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = 'postgresql://test:test@127.0.0.1:1/test';
process.env.DIRECT_URL = process.env.DATABASE_URL;
process.env.MP_ACCESS_TOKEN = 'TEST-order-management';
process.env.ADMIN_SECRET_KEY = 'local-order-management-test-session';
process.env.ADMIN_AUTH_ENABLED = 'true';
const unexpected = async (): Promise<never> => { throw new Error('Acesso não simulado bloqueado'); };
global.prismaGlobal = {
  pedido: { findUnique: unexpected, findFirst: unexpected, findMany: unexpected, update: unexpected, updateMany: unexpected },
  pagamento: { findFirst: unexpected },
  configLote: { findFirst: unexpected },
  $transaction: unexpected, $queryRaw: unexpected,
} as unknown as import('@prisma/client').PrismaClient;
const { prisma } = await import('../config/db.js');
const { app } = await import('../app.js');
const { criarCookieSessaoAdmin } = await import('./adminAuthService.js');
const { validarAtendimento, validarCpfRepasse } = await import('./orderManagementRules.js');
const { credenciaisClienteCorrespondem } = await import('./customerAccessRules.js');
const { gerarComprovantePedidoCliente, consultarPedidosPorCpf } = await import('./paymentService.js');
const id = '11111111-1111-4111-8111-111111111111';
const version = '2026-12-10T10:00:00.000Z';
const order = {
  id, cpf: '11144477735', email: 'antigo@example.test', nomePessoa: 'Titular anterior',
  atualizadoEm: new Date(version), status: 'APROVADO', kitEntregueEm: null,
  solicitacoesReembolso: [] as { status: string }[], numeroInscricao: 42, codigoPedido: 'KIT42',
};
const kit = { numeroCamisa: ' gg ', nomeNaCamisa: 'Maria', corCamisa: 'Azul', equipe: '', esperadoAtualizadoEm: version };
const transfer = {
  nomePessoa: 'Nova Pessoa', cpf: '529.982.247-25', email: ' NOVO@example.test ',
  dataNascimento: '1995-02-28', contato: '91999999999', esperadoAtualizadoEm: version,
};
const server = app.listen(0, '127.0.0.1');
let origin: string;
const headers = () => ({ Cookie: criarCookieSessaoAdmin().cookie.split(';')[0]!, 'Content-Type': 'application/json' });
const request = (suffix: string, body: unknown) => fetch(`${origin}/admin/pedidos/${id}/${suffix}`, { method: suffix === 'repasse' ? 'POST' : 'PATCH', headers: headers(), body: JSON.stringify(body) });
before(async () => {
  if (!server.listening) await new Promise<void>(resolve => server.once('listening', resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(() => mock.restoreAll());
after(async () => { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); });

function transaction(current: typeof order | null = order, auditFails = false) {
  const writes: Record<string, unknown>[] = [];
  const audit: unknown[][] = [];
  const tx = {
    $queryRaw: async () => [{ id }],
    pedido: { findUnique: async () => current, update: async (args: { data: Record<string, unknown> }) => { writes.push(args.data); return current; } },
    $executeRaw: async (...args: unknown[]) => { if (auditFails) throw new Error('Falha no histórico'); audit.push(args); return 1; },
  };
  mock.method(prisma, '$transaction', async (callback: (client: typeof tx) => Promise<unknown>) => callback(tx));
  return { writes, audit };
}

test('edição e repasse exigem sessão administrativa', async () => {
  for (const [suffix, method] of [['dados-kit', 'PATCH'], ['repasse', 'POST']]) {
    const response = await fetch(`${origin}/admin/pedidos/${id}/${suffix}`, { method });
    assert.equal(response.status, 401);
  }
});

test('senha de equipe abre edição e salva dados ou repasse somente no evento vinculado', async () => {
  const accessId = '22222222-2222-4222-8222-222222222222';
  const teamHeaders = { Cookie: criarCookieSessaoAdmin('kit_delivery', 1, accessId).cookie.split(';')[0]!, 'Content-Type': 'application/json' };
  mock.method(prisma, '$queryRaw', async () => [{ id: accessId, enabled: true, nome_evento: 'Corrida Local', revision: 1 }]);
  mock.method(prisma.pedido, 'findUnique', async () => ({ ...order, nomeEvento: 'Corrida Local' }));
  const tx = transaction();
  const detail = await fetch(`${origin}/admin/pedidos/${id}`, { headers: teamHeaders });
  assert.equal(detail.status, 200);
  assert.equal((await detail.json()).email, order.email);
  assert.equal((await fetch(`${origin}/admin/pedidos/${id}/dados-kit`, { method: 'PATCH', headers: teamHeaders, body: JSON.stringify({ ...kit, ...transfer }) })).status, 200);
  assert.equal((await fetch(`${origin}/admin/pedidos/${id}/repasse`, { method: 'POST', headers: teamHeaders, body: JSON.stringify(transfer) })).status, 200);
  assert.equal(tx.writes.length, 2);
  mock.restoreAll();
  mock.method(prisma, '$queryRaw', async () => [{ id: accessId, enabled: true, nome_evento: 'Outro evento', revision: 1 }]);
  mock.method(prisma.pedido, 'findUnique', async () => ({ ...order, nomeEvento: 'Corrida Local' }));
  const denied = transaction();
  for (const [suffix, method, payload] of [['dados-kit', 'PATCH', { ...kit, ...transfer }], ['repasse', 'POST', transfer]] as const) {
    assert.equal((await fetch(`${origin}/admin/pedidos/${id}/${suffix}`, { method, headers: teamHeaders, body: JSON.stringify(payload) })).status, 403);
  }
  assert.equal(denied.writes.length, 0);
});
test('CPF verifica dígitos e rejeita dados adulterados', () => {
  assert.equal(validarCpfRepasse(transfer.cpf), '52998224725');
  for (const value of ['11111111111', '52998224724', '123', 'abc52998224725', null]) assert.throws(() => validarCpfRepasse(value));
});
test('repasse exige nascimento real e e-mail válido', () => {
  for (const change of [{ dataNascimento: '2025-02-31' }, { dataNascimento: '2100-01-01' }, { email: 'invalido' }, { nomePessoa: '' }, { esperadoAtualizadoEm: '' }]) {
    assert.throws(() => validarAtendimento({ ...transfer, ...change }, 'transfer'));
  }
});
test('campos financeiros, lote e inscrição não são editáveis', () => {
  for (const field of ['total', 'status', 'lote', 'numeroInscricao']) assert.throws(() => validarAtendimento({ ...kit, [field]: 'alterado' }, 'edit'));
});

test('editar dados pessoais valida CPF, e-mail e nascimento', () => {
  const personal = { ...kit, ...transfer };
  for (const change of [{ cpf: '52998224724' }, { email: 'invalido' }, { dataNascimento: '1995-02-31' }, { contato: '' }, { nomePessoa: '' }]) {
    assert.throws(() => validarAtendimento({ ...personal, ...change }, 'edit'));
  }
});

test('edição corrige todos os dados pessoais e do kit, com histórico e novas credenciais', async () => {
  const tx = transaction();
  const response = await request('dados-kit', { ...kit, ...transfer });
  assert.equal(response.status, 200);
  assert.deepEqual(tx.writes[0], { numeroCamisa: 'GG', nomeNaCamisa: 'Maria', corCamisa: 'Azul', equipe: '', nomePessoa: 'Nova Pessoa', cpf: '52998224725', email: 'novo@example.test', dataNascimento: '1995-02-28', contato: '91999999999' });
  assert.equal(tx.audit[0]!.at(-1), false);
  const edited = { ...order, ...tx.writes[0] } as typeof order;
  assert.equal(credenciaisClienteCorrespondem(edited, '52998224725', 'novo@example.test'), true);
  assert.equal(credenciaisClienteCorrespondem(edited, order.cpf, order.email), false);
});

test('correção pessoal ignora código legado e respeita reembolso e versão', async () => {
  let tx = transaction();
  assert.equal((await request('dados-kit', { ...kit, ...transfer, codigoComprovante: 'OUTRO', comprovanteConferido: false })).status, 200);
  assert.equal(tx.writes.length, 1);
  assert.equal(tx.audit[0]!.at(-1), false);
  mock.restoreAll();
  tx = transaction({ ...order, solicitacoesReembolso: [{ status: 'PENDENTE' }] });
  assert.equal((await request('dados-kit', { ...kit, ...transfer })).status, 409);
  assert.equal(tx.writes.length, 0);
  mock.restoreAll();
  tx = transaction({ ...order, atualizadoEm: new Date('2026-12-10T11:00:00Z') });
  assert.equal((await request('dados-kit', { ...kit, ...transfer })).status, 409);
  assert.equal(tx.writes.length, 0);
});
test('edição grava somente os dados do kit e registra histórico', async () => {
  const tx = transaction();
  assert.equal((await request('dados-kit', kit)).status, 200);
  assert.deepEqual(tx.writes, [{ numeroCamisa: 'GG', nomeNaCamisa: 'Maria', corCamisa: 'Azul', equipe: '' }]);
  assert.equal(tx.audit.length, 1);
});
test('repasse normaliza titular e preserva pagamento, kit e inscrição', async () => {
  const tx = transaction();
  assert.equal((await request('repasse', transfer)).status, 200);
  assert.deepEqual(tx.writes, [{ nomePessoa: transfer.nomePessoa, cpf: '52998224725', email: 'novo@example.test', dataNascimento: transfer.dataNascimento, contato: transfer.contato }]);
  assert.equal(tx.audit.length, 1);
  const moved = { ...order, ...tx.writes[0] } as typeof order;
  assert.equal(credenciaisClienteCorrespondem(moved, '52998224725', 'novo@example.test'), true);
  assert.equal(credenciaisClienteCorrespondem(moved, order.cpf, order.email), false);
});
test('kit entregue, pagamento pendente e versão antiga bloqueiam escrita', async () => {
  for (const change of [{ kitEntregueEm: new Date() }, { status: 'PENDENTE' }, { atualizadoEm: new Date('2026-12-10T11:00:00Z') }]) {
    mock.restoreAll();
    const tx = transaction({ ...order, ...change } as typeof order);
    for (const [suffix, payload] of [['dados-kit', kit], ['repasse', transfer]] as const) assert.equal((await request(suffix, payload)).status, 409);
    assert.equal(tx.writes.length, 0);
    assert.equal(tx.audit.length, 0);
  }
});
test('repasse ignora código legado e rejeita mesmo CPF e reembolso aberto', async () => {
  let tx = transaction();
  assert.equal((await request('repasse', { ...transfer, codigoComprovante: 'OUTRO', comprovanteConferido: false })).status, 200);
  assert.equal(tx.audit[0]!.at(-1), false);
  assert.equal((await request('repasse', { ...transfer, cpf: order.cpf })).status, 400);
  assert.equal(tx.writes.length, 1);
  mock.restoreAll();
  tx = transaction({ ...order, solicitacoesReembolso: [{ status: 'PENDENTE' }] });
  assert.equal((await request('repasse', transfer)).status, 409);
  assert.equal(tx.writes.length, 0);
});
test('pedido inexistente retorna 404', async () => {
  transaction(null);
  assert.equal((await request('repasse', transfer)).status, 404);
});
test('falha ao registrar histórico impede alteração do titular', async () => {
  mock.method(console, 'error', () => undefined);
  const tx = transaction(order, true);
  assert.equal((await request('repasse', transfer)).status, 500);
  assert.equal(tx.writes.length, 0);
});
test('titular anterior perde acesso ao comprovante após repasse', async () => {
  mock.method(prisma.pedido, 'findFirst', async () => ({ ...order, cpf: '52998224725', email: 'novo@example.test' }));
  await assert.rejects(() => gerarComprovantePedidoCliente({ idPedido: id, cpf: order.cpf, email: order.email }), /Pedido não encontrado/);
});

test('novo titular, mesmo sem compras anteriores, consulta a inscrição e baixa o comprovante', async () => {
  mock.method(prisma, '$queryRaw', async () => []);
  const moved = {
    ...order, cpf: '52998224725', email: 'novo@example.test', nomePessoa: 'Nova Pessoa',
    nomeEvento: 'Corrida local', lote: 'Kit completo', distancia: '5KM', categoria: 'MASCULINO',
    valorIngresso: 90, descontoCupom: 0, codigoCupom: null, total: 90,
    contato: transfer.contato, criadoEm: new Date('2026-12-01T12:00:00Z'),
    pagamentos: [{ respostaRaw: { payer: { email: order.email } } }],
  };
  const find = mock.method(prisma.pedido, 'findMany', async () => [moved]);
  mock.method(prisma.pedido, 'findFirst', async () => moved);
  mock.method(prisma.pagamento, 'findFirst', async () => ({ criadoEm: moved.criadoEm }));
  mock.method(prisma.configLote, 'findFirst', async () => ({ id: 'kit-local' }));
  const list = await consultarPedidosPorCpf(moved.cpf, moved.email);
  assert.equal(list.length, 1);
  assert.equal(list[0]!.idPedido, id);
  assert.equal(list[0]!.emailContato, moved.email, 'Não expõe o e-mail do pagador anterior');
  assert.deepEqual(find.mock.calls[0]!.arguments[0]!.where?.email, { equals: moved.email, mode: 'insensitive' });
  const receipt = await gerarComprovantePedidoCliente({ idPedido: id, cpf: moved.cpf, email: moved.email });
  assert.equal(receipt.numeroInscricao, order.numeroInscricao);
  assert.equal(receipt.pdf.subarray(0, 4).toString(), '%PDF');
  assert.deepEqual(await consultarPedidosPorCpf(order.cpf, order.email), []);
});

test('entrega com versão anterior ao repasse é bloqueada', async () => {
  mock.method(prisma, '$transaction', async (callback: any) => callback(prisma));
  const update = mock.method(prisma.pedido, 'updateMany', async () => ({ count: 0 }));
  mock.method(Payment.prototype, 'get', async () => ({ id: 123, external_reference: id, status: 'approved', transaction_amount: 85, currency_id: 'BRL', collector_id: 456 }));
  mock.method(Preference.prototype, 'get', async () => ({ collector_id: 456 }));
  mock.method(prisma, '$queryRaw', async () => []);
  mock.method(prisma.pedido, 'findUnique', async () => ({
    ...order, atualizadoEm: new Date('2026-12-10T11:00:00Z'), total: 85,
    idPagamento: '123', idPreferencia: 'preferencia-teste', referenciaExterna: id,
  }));
  const response = await fetch(`${origin}/admin/pedidos/${id}/kit`, { method: 'PATCH', headers: headers(), body: JSON.stringify({ esperadoAtualizadoEm: version }) });
  assert.equal(response.status, 409);
  assert.match((await response.json()).erro, /titular alterados/);
  assert.deepEqual(update.mock.calls[0]!.arguments[0]!.where?.atualizadoEm, new Date(version));
});
