import assert from 'node:assert/strict';
import { test } from 'node:test';
import { aceitarAtualizacaoPagamento, atrasoNovaTentativa, dataAprovacaoPagamento, obterDataPagamento, validarPagamentoRecebido, intervaloReconciliacaoPendente } from './paymentSyncRules.js';

test('aprovação usa o horário e fuso do provedor, independentemente da gravação local', () => {
  const aprovadoEm = dataAprovacaoPagamento({ date_approved: '2026-12-01T23:59:58.123-03:00' });
  assert.equal(aprovadoEm?.toISOString(), '2026-12-02T02:59:58.123Z');
  const pedido = { status: 'APROVADO', criadoEm: new Date('2026-12-01T18:00:00Z') };
  const pagamentos = [{ status: 'APROVADO', criadoEm: new Date('2026-12-02T03:30:00Z'), respostaRaw: { date_approved: '2026-12-01T23:59:58.123-03:00' } }];
  assert.deepEqual(obterDataPagamento(pedido, pagamentos), { dataPagamento: aprovadoEm, dataPagamentoEstimada: false });
  assert.deepEqual(obterDataPagamento({ ...pedido, aprovadoEm }, []), { dataPagamento: aprovadoEm, dataPagamentoEstimada: false });
});

test('histórico sem aprovação distingue estimativa de criação e pedido sem pagamento', () => {
  const criadoEm = new Date('2026-12-01T18:00:00Z');
  const registradoEm = new Date('2026-12-01T19:00:00Z');
  for (const raw of [null, {}, { date_approved: '' }, { date_approved: 'inválido' }, { date_approved: '2026-12-01T18:00:00' }]) {
    assert.equal(dataAprovacaoPagamento(raw), null);
  }
  assert.deepEqual(obterDataPagamento({ status: 'APROVADO', criadoEm }, [{ status: 'APROVADO', criadoEm: registradoEm }]), { dataPagamento: registradoEm, dataPagamentoEstimada: true });
  assert.deepEqual(obterDataPagamento({ status: 'APROVADO', criadoEm }), { dataPagamento: criadoEm, dataPagamentoEstimada: true });
  assert.deepEqual(obterDataPagamento({ status: 'PENDENTE', criadoEm }), { dataPagamento: null, dataPagamentoEstimada: false });
});

test('eventos atrasados e outras tentativas não desfazem inscrição aprovada', () => {
  const atual = { status: 'APROVADO' as const, idPagamento: '123' };
  assert.equal(aceitarAtualizacaoPagamento(atual, '123', 'PENDENTE'), false);
  assert.equal(aceitarAtualizacaoPagamento(atual, '123', 'REJEITADO'), false);
  assert.equal(aceitarAtualizacaoPagamento(atual, '456', 'CANCELADO'), false);
  assert.equal(aceitarAtualizacaoPagamento(atual, '456', 'APROVADO'), false);
  assert.equal(aceitarAtualizacaoPagamento(atual, '123', 'CANCELADO'), true);
  assert.equal(aceitarAtualizacaoPagamento(atual, '123', 'APROVADO'), true);
});

test('reembolso não é revertido por aprovação atrasada do mesmo pagamento', () => {
  assert.equal(aceitarAtualizacaoPagamento({ status: 'CANCELADO', idPagamento: '123' }, '123', 'APROVADO'), false);
  assert.equal(aceitarAtualizacaoPagamento({ status: 'PENDENTE', idPagamento: null }, '123', 'APROVADO'), true);
});

test('confirmação exige referência, valor em centavos, moeda e recebedor corretos', () => {
  const pedido = { referenciaExterna: 'pedido-123', total: 35.30 };
  const pagamento = { external_reference: 'pedido-123', transaction_amount: 35.3, currency_id: 'BRL', collector_id: 123 };
  assert.doesNotThrow(() => validarPagamentoRecebido(pedido, pagamento, '123'));
  for (const alteracao of [
    { external_reference: 'outro' }, { transaction_amount: 35.29 }, { transaction_amount: NaN },
    { currency_id: 'USD' }, { collector_id: 456 }, { transaction_amount: undefined },
  ]) assert.throws(() => validarPagamentoRecebido(pedido, { ...pagamento, ...alteracao }, 123));
  assert.throws(() => validarPagamentoRecebido(pedido, pagamento, undefined));
});

test('novas tentativas usam espera crescente limitada a cinco minutos', () => {
  assert.equal(atrasoNovaTentativa(0), 5);
  assert.equal(atrasoNovaTentativa(1), 10);
  assert.equal(atrasoNovaTentativa(30), 300);
});

test('checkout sem pagamento reduz frequência conforme a idade e encerra em 30 dias', () => {
  const agora = Date.parse('2026-12-06T12:00:00Z');
  const intervalo = (idade: number, possuiPagamento = false) => intervaloReconciliacaoPendente(new Date(agora - idade), possuiPagamento, agora);
  assert.equal(intervalo(0), 30);
  assert.equal(intervalo(3600_000), 300);
  assert.equal(intervalo(86400_000), 3600);
  assert.equal(intervalo(7 * 86400_000), 21600);
  assert.equal(intervalo(30 * 86400_000), null);
  assert.equal(intervalo(31 * 86400_000, true), null);
  assert.equal(intervalo(7 * 86400_000, true), 300);
  assert.throws(() => intervaloReconciliacaoPendente(new Date('invalid'), false), /Data/);
});
