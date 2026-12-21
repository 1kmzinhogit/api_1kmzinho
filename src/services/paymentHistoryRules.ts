export const INTERVALO_CONFERENCIA_HISTORICO_MS = 24 * 60 * 60_000;

export function deveConferirHistorico(pedido: {
  status: string; criadoEm: Date; idPagamento: string | null; idPreferencia: string | null;
  referenciaExterna: string | null; pagamentoVerificadoEm: Date | null; resultadoVerificacaoPagamento: string | null;
}, agora = Date.now(), intervaloMs = INTERVALO_CONFERENCIA_HISTORICO_MS) {
  if (!pedido.idPreferencia || !pedido.referenciaExterna) return false;
  if (!['APROVADO', 'CANCELADO', 'REJEITADO'].includes(pedido.status)
    && !(pedido.status === 'PENDENTE' && pedido.criadoEm.getTime() < agora - 30 * INTERVALO_CONFERENCIA_HISTORICO_MS)) return false;
  // Falhas técnicas seguem o backoff da fila; não são tratadas como conferências bem-sucedidas.
  if (pedido.resultadoVerificacaoPagamento === 'ERRO' || !pedido.pagamentoVerificadoEm) return true;
  const intervalo = pedido.status === 'APROVADO' || pedido.status === 'PENDENTE'
    ? INTERVALO_CONFERENCIA_HISTORICO_MS : intervaloMs;
  return pedido.pagamentoVerificadoEm.getTime() <= agora - intervalo;
}
