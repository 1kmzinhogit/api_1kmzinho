import type { Pedido, Prisma } from '@prisma/client';
import { Payment, PaymentRefund } from 'mercadopago';
import { prisma } from '../config/db.js';
import { mp } from '../config/mercadoPago.js';
import { config } from '../config/env.js';
import { monitorarClienteMp } from './operationalMonitoring.js';
import { CatalogError, loadCatalogLot, reserveCatalogCategory } from './catalogService.js';
import { encontrarRegraCapacidadeCompartilhada } from './sharedCapacityRules.js';

// Executar somente dentro da transação que detém a trava do evento.
export async function verificarVagaParaAprovacao(tx: Prisma.TransactionClient, pedido: Pedido): Promise<string | null> {
  const lote = await tx.configLote.findFirst({ where: { nomeEvento: pedido.nomeEvento, lote: pedido.lote } });
  if (!lote) throw new Error('Configuração do lote ausente na confirmação do pagamento.');
  const regraEstatica = encontrarRegraCapacidadeCompartilhada(lote.id);
  if (lote.grupoCapacidade || regraEstatica) {
    const lotes = await tx.configLote.findMany({
      where: lote.grupoCapacidade
        ? { nomeEvento: pedido.nomeEvento, grupoCapacidade: lote.grupoCapacidade }
        : { id: { in: regraEstatica!.kitIds } },
    });
    const capacidade = lote.grupoCapacidade ? lote.capacidadeGrupo : regraEstatica!.capacidadeTotal;
    if (!capacidade || !lotes.length || (regraEstatica && !lote.grupoCapacidade && lotes.length !== regraEstatica.kitIds.length) || (lote.grupoCapacidade && lotes.some(item => item.capacidadeGrupo !== capacidade))) {
      throw new Error('Configuração da capacidade compartilhada está incompleta.');
    }
    const aprovados = await tx.pedido.count({ where: {
      nomeEvento: pedido.nomeEvento, lote: { in: lotes.map(item => item.lote) }, status: 'APROVADO',
    } });
    if (aprovados >= capacidade) return 'Vagas compartilhadas esgotadas.';
  }
  if (lote.viradaPorCapacidade && (!lote.grupoCapacidade && !regraEstatica || lote.id.startsWith('catalogo-lote-'))) {
    const aprovados = await tx.pedido.count({ where: { nomeEvento: pedido.nomeEvento, lote: pedido.lote, status: 'APROVADO' } });
    if (aprovados >= lote.capacidade) return 'Vagas do lote esgotadas.';
  }
  if (lote.id.startsWith('catalogo-lote-')) {
    try {
      const contexto = await loadCatalogLot(tx, lote.id);
      await reserveCatalogCategory(tx, contexto, pedido.categoria);
    } catch (error) {
      if (error instanceof CatalogError) return error.message;
      throw error;
    }
  }
  return null;
}

export function pagamentoSemVaga(resposta: unknown): boolean {
  if (!resposta || typeof resposta !== 'object' || !('controleVagasLocal' in resposta)) return false;
  const controle = resposta.controleVagasLocal;
  return Boolean(controle && typeof controle === 'object' && 'recusado' in controle && controle.recusado === true);
}

// O registro e a fila são persistidos antes desta chamada; rede nunca ocupa a trava da última vaga.
export async function reembolsarPagamentoSemVaga(pagamentoMp: Awaited<ReturnType<Payment['get']>>) {
  const idPagamentoMp = String(pagamentoMp.id);
  const pagamento = await prisma.pagamento.findUnique({ where: { idPagamentoMp } });
  if (!pagamento || !pagamentoSemVaga(pagamento.respostaRaw) || pagamento.status === 'CANCELADO') return;
  let reembolso: object;
  if (['refunded', 'cancelled', 'charged_back'].includes(pagamentoMp.status ?? '')) {
    reembolso = { status: pagamentoMp.status, confirmadoNoProvedor: true };
  } else {
    if (pagamentoMp.status !== 'approved') throw new Error('Pagamento excedente ainda não está disponível para reembolso.');
    const retorno = await monitorarClienteMp(new PaymentRefund(mp), 'PaymentRefund').create({
      payment_id: idPagamentoMp,
      requestOptions: { idempotencyKey: `lotacao-${idPagamentoMp}`, timeout: config.mercadoPago.requestTimeoutMs },
    });
    if (retorno.status !== 'approved') throw new Error(`Reembolso por lotação não confirmado: ${retorno.status ?? 'sem status'}.`);
    reembolso = retorno;
  }
  await prisma.$transaction(async (tx) => {
    await tx.pagamento.update({ where: { idPagamentoMp }, data: {
      status: 'CANCELADO', respostaRaw: { ...(pagamento.respostaRaw as object), reembolsoPorLotacao: reembolso } as Prisma.InputJsonObject,
    } });
    await tx.pedido.updateMany({
      where: { id: pagamento.idPedido, idPagamento: idPagamentoMp, status: 'CANCELADO' },
      data: { resultadoVerificacaoPagamento: 'SEM_VAGA_REEMBOLSADO', pagamentoSincronizadoEm: new Date() },
    });
  });
}
