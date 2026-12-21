import { prisma } from '../config/db.js';
import { monitoramento } from './operationalMonitoring.js';

export async function coletarEstadoFila() {
  const fila = await prisma.$queryRaw<Array<{
    tipo: string; total: number; prontas: number; em_execucao: number; agendadas: number; suspensas: number; atraso_segundos: number;
  }>>`SELECT tipo, COUNT(*)::int AS total,
    COUNT(*) FILTER (WHERE suspenso_em IS NULL AND disponivel_em <= NOW() AND (bloqueado_ate IS NULL OR bloqueado_ate < NOW()))::int AS prontas,
    COUNT(*) FILTER (WHERE suspenso_em IS NULL AND bloqueado_ate >= NOW())::int AS em_execucao,
    COUNT(*) FILTER (WHERE suspenso_em IS NULL AND disponivel_em > NOW() AND (bloqueado_ate IS NULL OR bloqueado_ate < NOW()))::int AS agendadas,
    COUNT(*) FILTER (WHERE suspenso_em IS NOT NULL)::int AS suspensas,
    COALESCE(MAX(EXTRACT(EPOCH FROM NOW() - disponivel_em)) FILTER
      (WHERE suspenso_em IS NULL AND disponivel_em <= NOW() AND (bloqueado_ate IS NULL OR bloqueado_ate < NOW())), 0)::int AS atraso_segundos
    FROM fila_pagamentos GROUP BY tipo ORDER BY tipo`;
  monitoramento.emitir('fila_pagamentos_resumo', { fila });
}

export function iniciarMonitoramentoOperacional(opcoes: { coletarFila?: boolean } = {}) {
  let coletando = false;
  let parado = false;
  let pendente: Promise<void> | undefined;
  const timer = setInterval(() => {
    monitoramento.resumo();
    if (opcoes.coletarFila === false || coletando) return;
    coletando = true;
    pendente = coletarEstadoFila()
      .catch(() => monitoramento.emitir('monitoramento_falha_coleta', { componente: 'fila_pagamentos' }))
      .finally(() => { coletando = false; });
  }, 60_000);
  timer.unref();
  return async () => {
    if (parado) return;
    parado = true;
    clearInterval(timer);
    await pendente;
    monitoramento.resumo();
  };
}
