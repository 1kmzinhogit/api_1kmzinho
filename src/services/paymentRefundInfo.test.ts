import assert from 'node:assert/strict';
import { test } from 'node:test';
import { obterInfoReembolso } from './paymentRefundInfo.js';

test('Pix expirado e compra aprovada sem devolução não são reembolsos', () => {
  assert.deepEqual(obterInfoReembolso([
    { respostaRaw: { status: 'cancelled', status_detail: 'expired', refunds: [] } },
    { respostaRaw: { status: 'approved', transaction_amount_refunded: 0, refunds: [] } },
  ], 10), { statusReembolso: null, reembolsadoEm: null });
});

test('reembolso confirmado usa a data do estorno com o fuso do provedor', () => {
  const info = obterInfoReembolso([{ respostaRaw: { status: 'refunded',
    refunds: [{ status: 'approved', amount: 10, date_created: '2026-12-15T10:30:45-04:00' }],
  } }], 10);
  assert.equal(info.statusReembolso, 'CONFIRMADO');
  assert.equal(info.reembolsadoEm?.toISOString(), '2026-12-15T14:30:45.000Z');
});

test('estorno administrativo e devolução por lotação preservam a data confirmada', () => {
  for (const key of ['refund', 'reembolsoPorLotacao']) {
    const info = obterInfoReembolso([{ respostaRaw: { [key]: {
      status: 'approved', amount: 10, date_created: '2026-12-15T14:30:45Z',
    } } }], 10);
    assert.equal(info.statusReembolso, 'CONFIRMADO');
    assert.equal(info.reembolsadoEm?.toISOString(), '2026-12-15T14:30:45.000Z');
  }
});

test('sem data de estorno não usa criação do pedido nem atualização do pagamento', () => {
  assert.deepEqual(obterInfoReembolso([{ respostaRaw: { status: 'refunded',
    date_created: '2026-12-01T00:00:00Z', date_last_updated: '2026-12-15T00:00:00Z',
  } }]), { statusReembolso: 'CONFIRMADO', reembolsadoEm: null });
});

test('reembolso pendente ou rejeitado não comprova devolução', () => {
  for (const status of ['pending', 'rejected']) {
    assert.deepEqual(obterInfoReembolso([{ respostaRaw: { refund: { status, date_created: '2026-12-15T00:00:00Z' } } }]),
      { statusReembolso: null, reembolsadoEm: null });
  }
});

test('devolução parcial é distinguida e a última parcela define a data', () => {
  const refunds = [{ status: 'approved', amount: 3, date_created: '2026-12-14T12:00:00Z' },
    { status: 'approved', amount: 2, date_created: '2026-12-15T12:00:00Z' }];
  const info = obterInfoReembolso([{ respostaRaw: { status: 'approved', transaction_amount_refunded: 5, refunds } }], 10);
  assert.equal(info.statusReembolso, 'PARCIAL');
  assert.equal(info.reembolsadoEm?.toISOString(), '2026-12-15T12:00:00.000Z');
});
