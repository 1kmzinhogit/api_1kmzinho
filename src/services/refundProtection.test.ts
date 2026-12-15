import assert from 'node:assert/strict';
import { afterEach, mock, test } from 'node:test';

process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = 'postgresql://test:test@127.0.0.1:1/test';
process.env.DIRECT_URL = process.env.DATABASE_URL;
process.env.MP_ACCESS_TOKEN = 'TEST-refund-protection';
const unexpected = async (): Promise<never> => { throw new Error('Acesso não simulado'); };
global.prismaGlobal = {
  pedido: { findUnique: unexpected, findFirst: unexpected, findMany: unexpected, update: unexpected },
  pagamento: { upsert: unexpected },
  $queryRaw: unexpected, $executeRaw: unexpected, $transaction: unexpected,
} as unknown as import('@prisma/client').PrismaClient;
const { prisma } = await import('../config/db.js');
const { PaymentRefund } = await import('mercadopago');
const { consultarPedidosPorCpf, solicitarReembolsoPedido, reembolsarPedido } = await import('./paymentService.js');
afterEach(() => { mock.restoreAll(); mock.timers.reset(); });

function scenario(evento = 'KM Solidário') {
  mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-16T12:00:00Z') });
  const order = { id: 'pedido-teste', status: 'APROVADO', nomeEvento: evento, criadoEm: new Date('2026-12-15T12:00:00Z'),
    kitEntregueEm: null as Date | null, cpf: '12345678900', email: 'teste@example.test', nomePessoa: 'Pessoa Teste', pagamentos: [], total: 100, idPagamento: 'mp-teste' };
  const log: string[] = [];
  mock.method(prisma.pedido, 'findUnique', async () => { log.push('leitura'); return order; });
  mock.method(prisma.pedido, 'findFirst', async () => order);
  mock.method(prisma.pedido, 'findMany', async () => [order]);
  mock.method(prisma, '$queryRaw', async (sql: TemplateStringsArray) => {
    if (sql.join('').includes('FOR UPDATE')) { log.push('bloqueio'); return [{ id: order.id }]; }
    return [{ config: { data: '2026-12-17', hora: '07:00', modalidade: 'PRESENCIAL' } }];
  });
  mock.method(prisma, '$transaction', async (callback: (tx: typeof prisma) => Promise<unknown>) => callback(prisma));
  mock.method(prisma.pedido, 'update', async () => { order.status = 'CANCELADO'; return order; });
  mock.method(prisma.pagamento, 'upsert', async () => ({}));
  mock.method(prisma, '$executeRaw', async () => 1);
  const refund = mock.method(PaymentRefund.prototype, 'create', async () => ({ status: 'approved', id: 1, amount: 100 }));
  return { order, log, refund };
}

test('consulta esconde reembolso e solicitação bloqueia kit retirado sem acionar Mercado Pago', async () => {
  const { order, refund } = scenario();
  order.kitEntregueEm = new Date();
  const [consulta] = await consultarPedidosPorCpf(order.cpf, order.email);
  assert.equal(consulta!.permiteSolicitarReembolso, false);
  assert.match(consulta!.motivoIndisponibilidadeReembolso!, /kit já foi retirado/);
  await assert.rejects(solicitarReembolsoPedido({ idPedido: order.id, cpf: order.cpf, emailContato: order.email }), /kit já foi retirado/);
  await assert.rejects(reembolsarPedido({ idPedido: order.id, ignorarPrazo: true }), /kit já foi retirado/);
  assert.equal(refund.mock.callCount(), 0);
});

test('KM Solidário bloqueia consulta, solicitação e estorno administrativo no dia 17', async () => {
  const { order, refund } = scenario();
  mock.timers.setTime(new Date('2026-12-17T03:00:00Z').getTime());
  assert.equal((await consultarPedidosPorCpf(order.cpf, order.email))[0]!.permiteSolicitarReembolso, false);
  await assert.rejects(solicitarReembolsoPedido({ idPedido: order.id, cpf: order.cpf, emailContato: order.email }), /início do evento/);
  await assert.rejects(reembolsarPedido({ idPedido: order.id, ignorarPrazo: true }), /início do evento/);
  assert.equal(refund.mock.callCount(), 0);
});

test('estorno confere pedido sob bloqueio e preserva reembolso válido antes do dia 17', async () => {
  const { order, log, refund } = scenario();
  const result = await reembolsarPedido({ idPedido: order.id });
  assert.deepEqual(log.slice(0, 2), ['bloqueio', 'leitura']);
  assert.equal(refund.mock.callCount(), 1);
  assert.equal(result.status, 'CANCELADO');
});

test('corrida do catálogo bloqueia a partir do horário publicado', async () => {
  const { order, refund } = scenario('Corrida Local');
  mock.timers.setTime(new Date('2026-12-17T10:00:00Z').getTime());
  const [consulta] = await consultarPedidosPorCpf(order.cpf, order.email);
  assert.equal(consulta!.permiteSolicitarReembolso, false);
  await assert.rejects(reembolsarPedido({ idPedido: order.id }), /início do evento/);
  assert.equal(refund.mock.callCount(), 0);
});
