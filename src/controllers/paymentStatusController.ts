import type { Request, Response } from 'express';
import { prisma } from '../config/db.js';
import { REFERENCIA_PEDIDO } from '../services/paymentSyncRules.js';
import { solicitarReconciliacao } from '../services/paymentQueue.js';

export async function consultarStatusPagamento(req: Request, res: Response) {
  res.setHeader('Cache-Control', 'no-store');
  const referencia = req.query.referencia;
  if (typeof referencia !== 'string' || !REFERENCIA_PEDIDO.test(referencia)) return res.status(400).json({ erro: 'Referência inválida.' });
  try {
    // A referência UUID funciona como capacidade de leitura. Nenhum dado pessoal é exposto.
    const pedido = await prisma.pedido.findUnique({ where: { referenciaExterna: referencia }, select: { id: true, status: true, idPreferencia: true, nomeEvento: true } });
    if (!pedido) return res.status(404).json({ erro: 'Pedido não encontrado.' });
    if (pedido.status === 'PENDENTE' && pedido.idPreferencia) await solicitarReconciliacao(pedido.id, pedido.nomeEvento);
    return res.json({ status: pedido.status });
  } catch (error) {
    console.error('Erro ao consultar status do pagamento:', error);
    return res.status(503).json({ erro: 'Não foi possível verificar o pagamento agora.' });
  }
}
