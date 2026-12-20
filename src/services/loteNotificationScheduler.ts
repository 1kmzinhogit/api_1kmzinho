import { verificarLotesEncerradosENotificar } from "./pdfService.js";
import { iniciarTarefaPeriodica } from './periodicTask.js';

const intervaloMs = Number(process.env.RELATORIO_LOTES_INTERVAL_MS ?? 5 * 60 * 1000);

export function iniciarVerificadorRelatoriosDeLote() {
  if (intervaloMs <= 0) {
    console.log("Verificador de relatórios de lote desativado.");
    return async () => {};
  }

  return iniciarTarefaPeriodica(verificarLotesEncerradosENotificar, intervaloMs,
    err => console.error("Erro ao verificar lotes encerrados para envio de relatório:", err));
}
