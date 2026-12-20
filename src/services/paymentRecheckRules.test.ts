import assert from 'node:assert/strict';
import { test } from 'node:test';
import { configuracaoConferenciaPagamento, filtroConferenciaPagamentos } from './paymentRecheckRules.js';

test('conferência usa cinco minutos, varredura de dez segundos e no máximo dois consumidores', () => {
  assert.deepEqual(configuracaoConferenciaPagamento({}), { intervaloConferenciaMs: 300000, intervaloVarreduraMs: 10000, concorrencia: 2 });
  assert.deepEqual(configuracaoConferenciaPagamento({ PAYMENT_RECHECK_INTERVAL_MS: '5000', PAYMENT_RECHECK_SCAN_INTERVAL_MS: '1000', PAYMENT_CHECK_CONCURRENCY: '1' }),
    { intervaloConferenciaMs: 5000, intervaloVarreduraMs: 1000, concorrencia: 1 });
  for (const value of ['0', '-1', 'NaN', 'Infinity', '1.5', '3']) {
    assert.throws(() => configuracaoConferenciaPagamento({ PAYMENT_CHECK_CONCURRENCY: value }));
  }
  assert.throws(() => configuracaoConferenciaPagamento({ PAYMENT_RECHECK_INTERVAL_MS: '999' }));
  assert.throws(() => configuracaoConferenciaPagamento({ PAYMENT_RECHECK_SCAN_INTERVAL_MS: '3600001' }));
});

test('cancelados entram na mesma reconciliação periódica de aprovados sem exigir ID de pagamento conhecido', () => {
  const agora = new Date('2026-12-20T12:00:00Z');
  const filtro = filtroConferenciaPagamentos(agora, 300000);
  assert.deepEqual(filtro.idPreferencia, { not: null });
  assert.deepEqual(filtro.referenciaExterna, { not: null });
  assert.equal(filtro.idPagamento, undefined);
  assert.deepEqual((filtro.OR as any[])[0], {
    status: { in: ['APROVADO', 'CANCELADO', 'REJEITADO'] },
    OR: [{ pagamentoVerificadoEm: null }, { pagamentoVerificadoEm: { lt: new Date('2026-12-20T11:55:00Z') } }],
  });
  assert.deepEqual((filtro.OR as any[])[1], {
    status: 'PENDENTE', criadoEm: { lt: new Date(agora.getTime() - 30 * 86400000) },
    OR: [{ pagamentoVerificadoEm: null }, { pagamentoVerificadoEm: { lt: new Date(agora.getTime() - 86400000) } }],
  });
});
