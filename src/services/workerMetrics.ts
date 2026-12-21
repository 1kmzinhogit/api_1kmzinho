import { iniciarTarefaPeriodica } from './periodicTask.js';
import { coletarEstadoFila } from './operationalMonitoringRuntime.js';
import { monitoramento } from './operationalMonitoring.js';

export function iniciarMetricasWorker() {
  const intervalo = Number(process.env.WORKER_METRICS_INTERVAL_MS ?? 60000);
  if (intervalo === 0) return async () => {};
  return iniciarTarefaPeriodica(async () => {
    await coletarEstadoFila();
  }, intervalo, () => monitoramento.emitir('monitoramento_falha_coleta', { componente: 'fila_pagamentos' }));
}
