import { prisma } from '../config/db.js';
import { enfileirarPagamento, executarTarefaPagamento } from './paymentQueue.js';
import { processarWebhookPagamento, reconciliarPedidoPendente, processarComprovanteConfirmado, verificarPagamentoPedido } from './paymentService.js';

export function iniciarSincronizacaoPagamentos() {
  // Cada caminho tem limite próprio: SMTP e buscas de pendências não bloqueiam webhooks.
  function repetir(operacao: () => Promise<unknown>, intervalo: number) {
    let executando = false;
    const executar = async () => {
      if (executando) return;
      executando = true;
      try { await operacao(); }
      catch (error) { console.error('Erro no sincronizador de pagamentos:', error); }
      finally { executando = false; }
    };
    void executar();
    setInterval(() => void executar(), intervalo).unref();
  }
  repetir(() => executarTarefaPagamento(['PAGAMENTO'], job => processarWebhookPagamento(job.recurso).then(() => {})), 1000);
  repetir(() => executarTarefaPagamento(['RECONCILIAR'], job => reconciliarPedidoPendente(job.recurso)), 1000);
  repetir(() => executarTarefaPagamento(['COMPROVANTE'], job => processarComprovanteConfirmado(job.recurso)), 2000);
  repetir(() => executarTarefaPagamento(['CONFERIR'], job => verificarPagamentoPedido(job.recurso).then(() => {})), 5000);

  let cursor: string | undefined;
  repetir(async () => {
    const pedidos = await prisma.pedido.findMany({
      where: { status: 'PENDENTE', idPreferencia: { not: null }, criadoEm: { gte: new Date(Date.now() - 30 * 86400_000) } },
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
        idPreferencia: { not: null }, referenciaExterna: { not: null },
        AND: [
          { OR: [{ status: { in: ['APROVADO', 'REJEITADO'] } }, { status: 'PENDENTE', criadoEm: { lt: new Date(Date.now() - 30 * 86400_000) } }] },
          { OR: [{ pagamentoVerificadoEm: null }, { idPagamento: { not: null }, pagamentoVerificadoEm: { lt: new Date(Date.now() - 86400_000) } }] },
        ],
      },
      orderBy: { id: 'asc' }, take: 10, ...(cursorHistorico ? { cursor: { id: cursorHistorico }, skip: 1 } : {}),
      select: { id: true },
    });
    for (const pedido of pedidos) await enfileirarPagamento('CONFERIR', pedido.id);
    cursorHistorico = pedidos.length === 10 ? pedidos.at(-1)!.id : undefined;
  }, 60_000);
}
