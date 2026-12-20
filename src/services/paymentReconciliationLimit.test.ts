import assert from 'node:assert/strict';
import { afterEach, mock, test } from 'node:test';

process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = 'postgresql://test:test@127.0.0.1:1/test';
process.env.DIRECT_URL = process.env.DATABASE_URL;
process.env.MP_ACCESS_TOKEN = 'TEST-reconciliation-limit';
global.prismaGlobal = {
  pedido: { findUnique: async () => { throw new Error('Leitura não simulada'); }, updateMany: async () => ({ count: 1 }) },
  $transaction: async () => { throw new Error('Transação financeira indevida'); },
} as unknown as import('@prisma/client').PrismaClient;
const { prisma } = await import('../config/db.js');
const { MerchantOrder, Payment } = await import('mercadopago');
const { verificarPagamentoPedido } = await import('./paymentService.js');
afterEach(() => mock.restoreAll());

test('fallback de ordens respeita limite 50 e percorre páginas sem alterar estado financeiro', async () => {
  const referencia = '11111111-1111-4111-8111-111111111111';
  mock.method(prisma.pedido, 'findUnique', async () => ({ id: referencia, referenciaExterna: referencia,
    idPreferencia: 'preferencia-teste', status: 'PENDENTE', pagamentos: [], atualizadoEm: new Date() }));
  mock.method(Payment.prototype, 'search', async () => ({ results: [] }));
  const offsets: number[] = [];
  mock.method(MerchantOrder.prototype, 'search', async ({ options }: any) => {
    if (options.limit > 50) throw { status: 400, error: 'bad_request', message: 'Limit cannot be greater than 50 for searches.' };
    assert.equal(options.preference_id, 'preferencia-teste');
    offsets.push(options.offset);
    return { total: 51, next_offset: options.offset === 0 ? 50 : 51, elements: Array.from({ length: options.offset === 0 ? 50 : 1 }, () => ({
      preference_id: 'preferencia-teste', external_reference: referencia, payments: [],
    })) };
  });
  const update = mock.method(prisma.pedido, 'updateMany', async () => ({ count: 1 }));
  assert.deepEqual(await verificarPagamentoPedido(referencia), { resultadoVerificacaoPagamento: 'NAO_LOCALIZADO' });
  assert.deepEqual(offsets, [0, 50]);
  assert.equal(update.mock.callCount(), 1);
  assert.equal(update.mock.calls[0].arguments[0]!.data?.status, undefined);
});
