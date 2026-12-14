import { participanteTesteKit, alterarParticipanteTesteKit } from './kitDeliveryTestService.js';
import { randomUUID } from 'node:crypto';
import { prisma } from '../config/db.js';
import { EntregaKitError, validarIdPedidoKit } from './kitDeliveryService.js';
import { validarAtendimento } from './orderManagementRules.js';

export async function alterarInscricaoAdmin(id: string, body: unknown, mode: 'edit' | 'transfer') {
  validarIdPedidoKit(id);
  if (participanteTesteKit(id)) return alterarParticipanteTesteKit(id, body, mode);
  const change = validarAtendimento(body, mode);
  await prisma.$transaction(async tx => {
    // O bloqueio serializa edições, repasses e a baixa do kit entre atendentes.
    await tx.$queryRaw`SELECT id FROM pedidos WHERE id = ${id} FOR UPDATE`;
    const order = await tx.pedido.findUnique({ where: { id }, include: { solicitacoesReembolso: true } });
    if (!order) throw new EntregaKitError('Pedido não encontrado.', 404);
    if (order.status !== 'APROVADO' || order.kitEntregueEm) throw new EntregaKitError('A alteração exige pagamento aprovado e kit ainda não entregue.', 409);
    if (order.atualizadoEm.toISOString() !== change.version) throw new EntregaKitError('Pedido alterado por outro atendimento. Feche e abra novamente para conferir os dados.', 409);
    if (change.comprovanteConferido && (!order.numeroInscricao || !order.codigoPedido || order.codigoPedido !== change.codigoComprovante)) throw new EntregaKitError('O código não corresponde ao comprovante desta inscrição.', 400);
    if ((mode === 'transfer' || 'cpf' in change.data || 'email' in change.data) && order.solicitacoesReembolso.some(request => request.status === 'PENDENTE' || request.status === 'APROVADO')) throw new EntregaKitError('Alteração de titular bloqueada por solicitação de reembolso.', 409);
    if (mode === 'transfer') {
      if ('cpf' in change.data && order.cpf.replace(/\D/g, '') === change.data.cpf) throw new EntregaKitError('Informe o CPF de outro titular.', 400);
    }
    const before = Object.fromEntries(Object.keys(change.data).map(key => [key, order[key as keyof typeof order]]));
    // O histórico e a alteração são gravados na mesma transação. Sem histórico, nada muda.
    await tx.$executeRaw`INSERT INTO atendimentos_pedidos (id, pedido_id, tipo, antes, depois, comprovante_conferido, criado_em)
      VALUES (${randomUUID()}, ${id}, ${mode === 'edit' ? 'EDICAO_KIT' : 'REPASSE'}, ${JSON.stringify(before)}::jsonb,
      ${JSON.stringify(change.data)}::jsonb, ${change.comprovanteConferido}, NOW())`;
    await tx.pedido.update({ where: { id }, data: change.data });
  });
  return {
    id,
    message: mode === 'edit' ? 'Dados do participante e do kit atualizados.' : 'Repasse concluído. O novo titular já pode consultar e baixar o comprovante em Minhas compras com seu CPF e e-mail.',
  };
}
