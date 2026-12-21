import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deveConferirHistorico, INTERVALO_CONFERENCIA_HISTORICO_MS as dia } from './paymentHistoryRules.js';

const agora = Date.parse('2026-12-21T10:00:00Z');
const aprovado = {
  status: 'APROVADO', criadoEm: new Date(agora - 40 * dia), idPagamento: '123', idPreferencia: 'pref',
  referenciaExterna: 'pedido', pagamentoVerificadoEm: new Date(agora), resultadoVerificacaoPagamento: 'APROVADO',
};

test('aprovado atualizado por webhook sai do histórico por 24h, mesmo com tarefa antiga na fila', () => {
  assert.equal(deveConferirHistorico(aprovado, agora), false);
  assert.equal(deveConferirHistorico(aprovado, agora + dia - 1), false);
  assert.equal(deveConferirHistorico(aprovado, agora + dia), true);
  assert.equal(deveConferirHistorico({ ...aprovado, pagamentoVerificadoEm: null }, agora), true);
});

test('falha técnica permite retry e pedido sem pagamento também respeita intervalo diário', () => {
  assert.equal(deveConferirHistorico({ ...aprovado, resultadoVerificacaoPagamento: 'ERRO' }, agora), true);
  assert.equal(deveConferirHistorico({ ...aprovado, status: 'REJEITADO', idPagamento: null }, agora + 2 * dia), true);
  assert.equal(deveConferirHistorico({ ...aprovado, status: 'REJEITADO', idPagamento: null }, agora), false);
  assert.equal(deveConferirHistorico({ ...aprovado, status: 'REJEITADO', idPagamento: null, pagamentoVerificadoEm: null }, agora), true);
});

test('histórico preserva recuperação de cancelados e dispensa pendentes recentes ou pedidos sem referência', () => {
  assert.equal(deveConferirHistorico({ ...aprovado, status: 'CANCELADO', pagamentoVerificadoEm: null }, agora), true);
  assert.equal(deveConferirHistorico({ ...aprovado, status: 'PENDENTE', criadoEm: new Date(agora), pagamentoVerificadoEm: null }, agora), false);
  assert.equal(deveConferirHistorico({ ...aprovado, status: 'PENDENTE', pagamentoVerificadoEm: null }, agora), true);
  assert.equal(deveConferirHistorico({ ...aprovado, referenciaExterna: null }, agora + 2 * dia), false);
});

test('configuração legada curta não reativa consultas frequentes de aprovados', () => {
  assert.equal(deveConferirHistorico(aprovado, agora + 3600_000, 5000), false);
  assert.equal(deveConferirHistorico({ ...aprovado, status: 'CANCELADO' }, agora + 5000, 5000), true);
});
