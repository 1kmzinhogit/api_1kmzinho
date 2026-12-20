import { prisma } from '../config/db.js';
import { iniciarTarefaPeriodica } from './periodicTask.js';

export function iniciarMetricasWorker() {
  const intervalo = Number(process.env.WORKER_METRICS_INTERVAL_MS ?? 60000);
  if (intervalo === 0) return async () => {};
  return iniciarTarefaPeriodica(async () => {
    const fila = await prisma.$queryRaw<Array<{
      tipo: string; prontas: number; em_execucao: number; suspensas: number; atraso_segundos: number;
    }>>`SELECT tipo,
      COUNT(*) FILTER (WHERE suspenso_em IS NULL AND disponivel_em <= NOW() AND (bloqueado_ate IS NULL OR bloqueado_ate < NOW()))::int AS prontas,
      COUNT(*) FILTER (WHERE bloqueado_ate >= NOW())::int AS em_execucao,
      COUNT(*) FILTER (WHERE suspenso_em IS NOT NULL)::int AS suspensas,
      COALESCE(MAX(EXTRACT(EPOCH FROM NOW() - disponivel_em)) FILTER
        (WHERE suspenso_em IS NULL AND disponivel_em <= NOW() AND (bloqueado_ate IS NULL OR bloqueado_ate < NOW())), 0)::int AS atraso_segundos
      FROM fila_pagamentos GROUP BY tipo ORDER BY tipo`;
    console.info('Métricas da fila de pagamentos:', JSON.stringify({ fila, memoriaRssBytes: process.memoryUsage().rss }));
  }, intervalo, erro => console.error('Falha ao coletar métricas da fila:', erro));
}
