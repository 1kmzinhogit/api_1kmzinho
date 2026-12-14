import { type Request, type Response } from "express";
import { prisma } from "../config/db.js";
import { validarExclusaoTeste } from "../services/adminPedidoRules.js";
import { verificarPagamentoPedido } from "../services/paymentService.js";
import { dataAprovacaoPagamento, obterDataPagamento, REFERENCIA_PEDIDO } from "../services/paymentSyncRules.js";

export async function verificarPagamentoAdmin(req: Request, res: Response) {
  const id = String(req.params.id);
  if (!REFERENCIA_PEDIDO.test(id)) return res.status(400).json({ erro: 'ID do pedido inválido.' });
  try {
    await verificarPagamentoPedido(id);
    return obterPedidoAdmin(req, res);
  } catch (error) {
    if (error instanceof Error && error.message === 'Pedido não encontrado.') return res.status(404).json({ erro: error.message });
    console.error('Falha na conferência administrativa do pagamento:', { id });
    return res.status(502).json({ erro: 'Não foi possível concluir a consulta ao Mercado Pago. Tente novamente.' });
  }
}

import { participanteTesteKit, obterParticipanteTesteKit } from '../services/kitDeliveryTestService.js';

export async function obterPedidoAdmin(req: Request, res: Response) {
  try {
    if (participanteTesteKit(String(req.params.id))) {
      res.setHeader('Cache-Control', 'no-store');
      return res.json(await obterParticipanteTesteKit(String(req.params.id)));
    }
    if (res.locals.teamEvent) {
      const pedido = await prisma.pedido.findUnique({ where: { id: String(req.params.id) }, select: {
        id: true, nomePessoa: true, cpf: true, email: true, dataNascimento: true, contato: true,
        nomeEvento: true, lote: true, status: true, numeroCamisa: true, nomeNaCamisa: true,
        corCamisa: true, equipe: true, atualizadoEm: true, kitEntregueEm: true,
        codigoPedido: true, numeroInscricao: true,
      } });
      if (!pedido || pedido.nomeEvento !== res.locals.teamEvent) return res.status(403).json({ erro: 'Inscrição indisponível para este acesso.' });
      res.setHeader('Cache-Control', 'no-store');
      return res.json(pedido);
    }
    const pedido = await prisma.pedido.findUnique({
      where: { id: String(req.params.id) },
      include: {
        itens: true,
        pagamentos: { select: { id: true, idPagamentoMp: true, status: true, criadoEm: true, respostaRaw: true } },
        solicitacoesReembolso: true,
      },
    });
    if (!pedido) return res.status(404).json({ erro: "Pedido não encontrado." });
    return res.json({
      ...pedido, ...obterDataPagamento(pedido, pedido.pagamentos),
      pagamentos: pedido.pagamentos.map(({ respostaRaw, ...pagamento }) => ({ ...pagamento, aprovadoEm: dataAprovacaoPagamento(respostaRaw) })),
    });
  } catch {
    return res.status(500).json({ erro: "Não foi possível carregar o pedido." });
  }
}

export async function excluirPedidoTesteAdmin(req: Request, res: Response) {
  const id = String(req.params.id);
  try {
    await prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM pedidos WHERE id = ${id} FOR UPDATE`;
      if (!rows.length) throw new Error("Pedido não encontrado.");
      const pedido = await tx.pedido.findUniqueOrThrow({ where: { id } });
      validarExclusaoTeste(pedido, req.body);
      // Serializa com a geração de códigos do checkout no mesmo evento e lote.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`${pedido.nomeEvento.length}:${pedido.nomeEvento}${pedido.lote}`}, 0))`;
      await tx.pedido.delete({ where: { id } });
      await tx.configLote.updateMany({
        where: { nomeEvento: pedido.nomeEvento, lote: pedido.lote, capacidadeAtual: { gt: 0 } },
        data: { capacidadeAtual: { decrement: 1 } },
      });
    });
    console.info("Pedido excluído como teste pelo administrador", { id });
    return res.json({ success: true, message: "Pedido de teste excluído. Nenhum estorno foi solicitado." });
  } catch (error) {
    if (error instanceof Error && ["Pedido não encontrado.", "Confirmação inválida."].includes(error.message)) {
      return res.status(error.message === "Pedido não encontrado." ? 404 : 400).json({ erro: error.message });
    }
    return res.status(500).json({ erro: "Não foi possível excluir o pedido. Atualize e confira os dados." });
  }
}
