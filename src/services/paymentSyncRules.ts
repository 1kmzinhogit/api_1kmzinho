export type PaymentStatus = 'PENDENTE' | 'APROVADO' | 'REJEITADO' | 'CANCELADO';

export function dataAprovacaoPagamento(resposta: unknown): Date | null {
  if (!resposta || typeof resposta !== 'object' || !('date_approved' in resposta)) return null;
  const valor = resposta.date_approved;
  if (typeof valor !== 'string' || !/^\d{4}-\d{2}-\d{2}T.*(Z|[+-]\d{2}:\d{2})$/.test(valor)) return null;
  const data = new Date(valor);
  return Number.isFinite(data.getTime()) ? data : null;
}

export function obterDataPagamento(
  pedido: { status: string; criadoEm: Date; aprovadoEm?: Date | null },
  pagamentos: Array<{ status?: string; criadoEm: Date; respostaRaw?: unknown }> = [],
) {
  const confirmados = pagamentos.filter(p => p.status === 'APROVADO' || p.status === 'CANCELADO');
  const datas = confirmados.map(p => dataAprovacaoPagamento(p.respostaRaw)).filter((d): d is Date => d !== null);
  const aprovadoEm = pedido.aprovadoEm ?? (datas.length ? new Date(Math.min(...datas.map(d => d.getTime()))) : null);
  const estimada = pedido.status === 'APROVADO' && !aprovadoEm;
  const registros = confirmados.filter(p => p.status === 'APROVADO').map(p => p.criadoEm.getTime());
  return {
    dataPagamento: aprovadoEm ?? (estimada ? registros.length ? new Date(Math.min(...registros)) : pedido.criadoEm : null),
    dataPagamentoEstimada: estimada,
  };
}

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
