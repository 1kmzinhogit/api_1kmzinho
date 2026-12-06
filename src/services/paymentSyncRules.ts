export type PaymentStatus = 'PENDENTE' | 'APROVADO' | 'REJEITADO' | 'CANCELADO';

// Atrasos e tentativas diferentes não podem desfazer uma compra já confirmada.
export function aceitarAtualizacaoPagamento(atual: { status: PaymentStatus; idPagamento: string | null }, id: string, status: PaymentStatus) {
  if (atual.idPagamento && atual.idPagamento !== id && atual.status === 'APROVADO') return false;
  if (atual.status === 'APROVADO' && (status === 'PENDENTE' || status === 'REJEITADO')) return false;
  if (atual.status === 'CANCELADO' && atual.idPagamento === id && status !== 'CANCELADO') return false;
  return true;
}

export function validarPagamentoRecebido(
  pedido: { referenciaExterna: string | null; total: number },
  pagamento: { external_reference?: string; transaction_amount?: number; currency_id?: string; collector_id?: number | string },
  collectorId: number | string | undefined,
) {
  if (!pedido.referenciaExterna || pagamento.external_reference !== pedido.referenciaExterna) throw new Error('Referência do pagamento divergente.');
  if (!Number.isFinite(pagamento.transaction_amount) || Math.round(pagamento.transaction_amount! * 100) !== Math.round(pedido.total * 100)) throw new Error('Valor do pagamento divergente.');
  if (pagamento.currency_id !== 'BRL') throw new Error('Moeda do pagamento divergente.');
  if (!collectorId || String(pagamento.collector_id) !== String(collectorId)) throw new Error('Recebedor do pagamento divergente.');
}

export function atrasoNovaTentativa(tentativas: number) {
  return Math.min(300, 5 * 2 ** Math.min(tentativas, 6));
}

export function intervaloReconciliacaoPendente(criadoEm: Date, possuiPagamento: boolean, agora = Date.now()): number | null {
  const idade = Math.max(0, agora - criadoEm.getTime());
  if (!Number.isFinite(idade)) throw new Error('Data do pedido inválida para reconciliação.');
  // Encerrar a consulta automática não altera o pedido ou impede um webhook futuro.
  if (idade >= 30 * 86400_000) return null;
  if (idade < 3600_000) return 30;
  if (possuiPagamento || idade < 86400_000) return 300;
  if (idade < 7 * 86400_000) return 3600;
  return 21600;
}

export const REFERENCIA_PEDIDO = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
