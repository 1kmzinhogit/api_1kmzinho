import assert from 'node:assert/strict';
import { test } from 'node:test';
import { configuracaoConferenciaPagamento, filtroConferenciaPagamentos } from './paymentRecheckRules.js';

test('conferência diária usa varredura de um minuto e um consumidor a cada cinco segundos', () => {
  assert.deepEqual(configuracaoConferenciaPagamento({}), { intervaloConferenciaMs: 86400000, intervaloVarreduraMs: 60000, intervaloConsumoMs: 5000, concorrencia: 1 });
  assert.deepEqual(configuracaoConferenciaPagamento({ PAYMENT_RECHECK_INTERVAL_MS: '5000', PAYMENT_RECHECK_SCAN_INTERVAL_MS: '1000', PAYMENT_CHECK_CONCURRENCY: '1' }),
    { intervaloConferenciaMs: 5000, intervaloVarreduraMs: 1000, intervaloConsumoMs: 5000, concorrencia: 1 });
  for (const value of ['0', '-1', 'NaN', 'Infinity', '1.5', '3']) {
    assert.throws(() => configuracaoConferenciaPagamento({ PAYMENT_CHECK_CONCURRENCY: value }));
  }
  assert.throws(() => configuracaoConferenciaPagamento({ PAYMENT_RECHECK_INTERVAL_MS: '999' }));
  assert.throws(() => configuracaoConferenciaPagamento({ PAYMENT_RECHECK_SCAN_INTERVAL_MS: '3600001' }));
  assert.throws(() => configuracaoConferenciaPagamento({ PAYMENT_CHECK_INTERVAL_MS: '999' }));
});

test('cancelados entram na mesma reconciliação periódica de aprovados sem exigir ID de pagamento conhecido', () => {
  const agora = new Date('2026-12-20T12:00:00Z');
  const filtro = filtroConferenciaPagamentos(agora, 300000);
  assert.deepEqual(filtro.idPreferencia, { not: null });
  assert.deepEqual(filtro.referenciaExterna, { not: null });
  assert.equal(filtro.idPagamento, undefined);
  assert.deepEqual((filtro.OR as any[])[0], {
    status: 'APROVADO',
    OR: [{ pagamentoVerificadoEm: null }, { pagamentoVerificadoEm: { lt: new Date('2026-12-19T12:00:00Z') } }],
  });
  assert.deepEqual((filtro.OR as any[])[1], {
    status: { in: ['CANCELADO', 'REJEITADO'] },
    OR: [{ pagamentoVerificadoEm: null }, { pagamentoVerificadoEm: { lt: new Date('2026-12-20T11:55:00Z') } }],
  });
  assert.deepEqual((filtro.OR as any[])[2], {
    status: 'PENDENTE', criadoEm: { lt: new Date(agora.getTime() - 30 * 86400000) },
    OR: [{ pagamentoVerificadoEm: null }, { pagamentoVerificadoEm: { lt: new Date(agora.getTime() - 86400000) } }],
  });
});
