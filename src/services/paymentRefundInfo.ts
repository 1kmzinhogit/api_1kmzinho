type Registro = Record<string, unknown>;
const registro = (value: unknown): Registro => value && typeof value === 'object' && !Array.isArray(value) ? value as Registro : {};

// Cancelamento e expiração de Pix não comprovam devolução de dinheiro.
export function obterInfoReembolso(pagamentos: Array<{ respostaRaw?: unknown }> = [], totalPedido?: number) {
  let statusReembolso: 'CONFIRMADO' | 'PARCIAL' | null = null;
  let reembolsadoEm: Date | null = null;
  for (const pagamento of pagamentos) {
    const raw = registro(pagamento.respostaRaw);
    const refunds = [registro(raw.refund), registro(raw.reembolsoPorLotacao),
      ...(Array.isArray(raw.refunds) ? raw.refunds.map(registro) : [])];
    const confirmados = refunds.filter(refund => refund.status === 'approved');
    if (raw.status !== 'refunded' && !confirmados.length) continue;
    const valor = typeof raw.transaction_amount_refunded === 'number' && raw.transaction_amount_refunded > 0
      ? raw.transaction_amount_refunded
      : confirmados.reduce((sum, refund) => sum + (typeof refund.amount === 'number' ? refund.amount : 0), 0);
    const parcial = raw.status !== 'refunded' && typeof totalPedido === 'number' && valor > 0
      && Math.round(valor * 100) < Math.round(totalPedido * 100);
    if (statusReembolso !== 'CONFIRMADO') statusReembolso = parcial ? 'PARCIAL' : 'CONFIRMADO';
    for (const refund of confirmados) {
      if (typeof refund.date_created !== 'string' || !/(Z|[+-]\d{2}:\d{2})$/.test(refund.date_created)) continue;
      const data = new Date(refund.date_created);
      if (Number.isFinite(data.getTime()) && (!reembolsadoEm || data > reembolsadoEm)) reembolsadoEm = data;
    }
  }
  return { statusReembolso, reembolsadoEm };
}
