import { prisma } from '../config/db.js';
import { enfileirarPagamento, executarTarefaPagamento } from './paymentQueue.js';
import { processarWebhookPagamento, reconciliarPedidoPendente, processarComprovanteConfirmado, conferirPagamentoHistorico } from './paymentService.js';
import { iniciarTarefaPeriodica } from './periodicTask.js';
import { eventosEncerradosParaPagamento } from './paymentEventCutoff.js';
import { configuracaoConferenciaPagamento, filtroConferenciaPagamentos } from './paymentRecheckRules.js';

export function iniciarSincronizacaoPagamentos() {
  const conferencia = configuracaoConferenciaPagamento();
  console.info('Configuração de conferência de pagamentos:', JSON.stringify({ ...conferencia, intervaloAprovadosMs: 86400000 }));
  const tarefas: Array<() => Promise<void>> = [];
  // Cada caminho tem limite próprio: SMTP e buscas de pendências não bloqueiam webhooks.
  function repetir(operacao: () => Promise<unknown>, intervalo: number) {
    tarefas.push(iniciarTarefaPeriodica(operacao, intervalo,
      error => console.error('Erro no sincronizador de pagamentos:', error)));
  }
  repetir(() => executarTarefaPagamento(['PAGAMENTO'], job => processarWebhookPagamento(job.recurso).then(() => {})), 1000);
  repetir(() => executarTarefaPagamento(['RECONCILIAR'], job => reconciliarPedidoPendente(job.recurso)), 1000);
  repetir(() => executarTarefaPagamento(['COMPROVANTE'], job => processarComprovanteConfirmado(job.recurso)), 2000);
  repetir(() => Promise.all(Array.from({ length: conferencia.concorrencia }, () =>
    executarTarefaPagamento(['CONFERIR'], job => conferirPagamentoHistorico(job.recurso)))), conferencia.intervaloConsumoMs);

  let cursor: string | undefined;
  repetir(async () => {
    const pedidos = await prisma.pedido.findMany({
      where: {
        nomeEvento: { notIn: [...await eventosEncerradosParaPagamento()], mode: 'insensitive' },
        status: 'PENDENTE', idPreferencia: { not: null }, criadoEm: { gte: new Date(Date.now() - 30 * 86400_000) },
      },
      orderBy: { id: 'asc' }, take: 50, ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      select: { id: true },
    });
    for (const pedido of pedidos) await enfileirarPagamento('RECONCILIAR', pedido.id);
    cursor = pedidos.length === 50 ? pedidos.at(-1)!.id : undefined;
  }, 30_000);

  // Histórico tem fila própria para não atrasar a confirmação de compras atuais.
  let cursorHistorico: string | undefined;
  repetir(async () => {
    const pedidos = await prisma.pedido.findMany({
      where: {
        ...filtroConferenciaPagamentos(new Date(), conferencia.intervaloConferenciaMs),
        nomeEvento: { notIn: [...await eventosEncerradosParaPagamento()], mode: 'insensitive' },
      },
      orderBy: { id: 'asc' }, take: 10, ...(cursorHistorico ? { cursor: { id: cursorHistorico }, skip: 1 } : {}),
      select: { id: true },
    });
    for (const pedido of pedidos) await enfileirarPagamento('CONFERIR', pedido.id);
    cursorHistorico = pedidos.length === 10 ? pedidos.at(-1)!.id : undefined;
  }, conferencia.intervaloVarreduraMs);
  return async () => { await Promise.all(tarefas.map(parar => parar())); };
}
