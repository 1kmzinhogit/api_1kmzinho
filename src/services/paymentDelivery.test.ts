import assert from 'node:assert/strict';
import { afterEach, beforeEach, mock, test } from 'node:test';

process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = 'postgresql://test:test@127.0.0.1:1/test';
process.env.DIRECT_URL = process.env.DATABASE_URL;
process.env.MP_ACCESS_TOKEN = 'TEST-payment-delivery';
const unexpected = async (): Promise<never> => { throw new Error('Acesso não simulado'); };
global.prismaGlobal = {
  pedido: { findUnique: unexpected }, $transaction: unexpected, $executeRaw: unexpected,
} as unknown as import('@prisma/client').PrismaClient;
const { prisma } = await import('../config/db.js');
const { Payment, Preference } = await import('mercadopago');
const { conferirPagamentoParaEntrega } = await import('./paymentDeliveryService.js');
const id = '11111111-1111-4111-8111-111111111111';
const order = { id, status: 'APROVADO', kitEntregueEm: null, idPagamento: '123', idPreferencia: 'pref', referenciaExterna: id, total: 85 };
const payment = { id: 123, status: 'approved', external_reference: id, transaction_amount: 85, currency_id: 'BRL', collector_id: 456 };
beforeEach(() => {
  mock.method(console, 'error', () => {});
  mock.method(prisma.pedido, 'findUnique', async () => ({ ...order }));
  mock.method(Payment.prototype, 'get', async () => ({ ...payment }));
  mock.method(Preference.prototype, 'get', async () => ({ collector_id: 456 }));
});
afterEach(() => mock.restoreAll());

test('aprovação atual é validada sem transação ou escrita que invalide a versão da tela', async () => {
  const tx = mock.method(prisma, '$transaction', unexpected);
  const write = mock.method(prisma, '$executeRaw', unexpected);
  await conferirPagamentoParaEntrega(id);
  assert.equal(tx.mock.callCount(), 0);
  assert.equal(write.mock.callCount(), 0);
});

test('valor, referência, moeda e recebedor divergentes bloqueiam entrega', async () => {
  const get = mock.method(Payment.prototype, 'get', async () => ({ ...payment }));
  for (const change of [{ transaction_amount: 1 }, { external_reference: 'outro' }, { currency_id: 'USD' }, { collector_id: 999 }]) {
    get.mock.mockImplementation(async () => ({ ...payment, ...change }));
    await assert.rejects(conferirPagamentoParaEntrega(id), (erro: any) => erro.status === 503);
  }
});

test('indisponibilidade e inscrição sem referência verificável não liberam kit', async () => {
  mock.method(Payment.prototype, 'get', async () => { throw { status: 503, message: 'Provedor indisponível' }; });
  await assert.rejects(conferirPagamentoParaEntrega(id), (erro: any) => erro.status === 503);
  mock.method(prisma.pedido, 'findUnique', async () => ({ ...order, idPagamento: null }));
  await assert.rejects(conferirPagamentoParaEntrega(id), (erro: any) => erro.status === 503);
});

test('pedidos inexistentes, sem aprovação ou já retirados não provocam consulta remota', async () => {
  const find = mock.method(prisma.pedido, 'findUnique', async () => null);
  const get = mock.method(Payment.prototype, 'get', unexpected);
  for (const value of [null, { ...order, status: 'PENDENTE' }, { ...order, kitEntregueEm: new Date() }]) {
    find.mock.mockImplementation(async () => value as any);
    await conferirPagamentoParaEntrega(id);
  }
  assert.equal(get.mock.callCount(), 0);
});

test('chamadas simultâneas compartilham consulta; uma entrega posterior não usa cache', async () => {
  let liberar!: () => void;
  const espera = new Promise<void>(resolve => { liberar = resolve; });
  const get = mock.method(Payment.prototype, 'get', async () => { await espera; return { ...payment }; });
  const tarefas = Array.from({ length: 20 }, () => conferirPagamentoParaEntrega(id));
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(get.mock.callCount(), 1);
  liberar();
  await Promise.all(tarefas);
  await conferirPagamentoParaEntrega(id);
  assert.equal(get.mock.callCount(), 2);
});
