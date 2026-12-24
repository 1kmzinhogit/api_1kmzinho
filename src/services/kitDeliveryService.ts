import { Prisma } from '@prisma/client';
import { prisma } from '../config/db.js';
import { EntregaKitError, validarIdPedidoKit } from './kitDeliveryRules.js';
import { confirmarEntregaTesteKit, participanteTesteKit } from './kitDeliveryTestService.js';
import type { OperadorKit } from './kitOperatorService.js';
import { registrarAprovacaoKit } from './kitDeliveryAudit.js';
import { validarRecebedorTerceiro } from './kitRecipientRules.js';
import { conferirPagamentoParaEntrega } from './paymentDeliveryService.js';
export { EntregaKitError, validarIdPedidoKit } from './kitDeliveryRules.js';

export async function confirmarEntregaKit(id: string, esperadoAtualizadoEm?: unknown, operador?: OperadorKit | null, terceiro?: unknown, numeroPeito?: unknown) {
  validarIdPedidoKit(id);
  const recebedorTerceiro = validarRecebedorTerceiro(terceiro);
  if (esperadoAtualizadoEm !== undefined && (typeof esperadoAtualizadoEm !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(esperadoAtualizadoEm) || !Number.isFinite(Date.parse(esperadoAtualizadoEm)))) {
    throw new EntregaKitError('Versão do pedido inválida. Atualize a consulta.', 400);
  }
  if (participanteTesteKit(id)) {
    if (numeroPeito !== undefined) throw new EntregaKitError('O evento de teste não usa número de peito.', 400);
    return confirmarEntregaTesteKit(id, esperadoAtualizadoEm, operador, recebedorTerceiro);
  }
  await conferirPagamentoParaEntrega(id);
  return prisma.$transaction(async tx => {
    const atribuicaoNaEntrega = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM pedidos WHERE id = ${id} AND modo_numero_peito = 'ENTREGA'
    `;
    if (atribuicaoNaEntrega.length) {
      if (typeof numeroPeito !== 'number' || !Number.isInteger(numeroPeito) || numeroPeito < 1 || numeroPeito > 2147483647) {
        throw new EntregaKitError('Informe um número de peito inteiro e positivo.', 400);
      }
    } else if (numeroPeito !== undefined) {
      throw new EntregaKitError('Esta corrida não permite atribuir número de peito. Atualize a consulta.', 400);
    }
    const kitEntregueEm = new Date();
    // A condição é conferida pelo banco na mesma escrita, inclusive entre dois atendentes.
    const resultado = await tx.pedido.updateMany({
      where: { id, status: 'APROVADO', kitEntregueEm: null, ...(typeof esperadoAtualizadoEm === 'string' ? { atualizadoEm: new Date(esperadoAtualizadoEm) } : {}) },
      data: { kitEntregueEm, ...(typeof numeroPeito === 'number' ? { numeroPeito } : {}) },
    });
    if (resultado.count === 1) {
      await registrarAprovacaoKit(tx, id, kitEntregueEm, operador, undefined, recebedorTerceiro);
      return { id, kitEntregueEm, recebedorTerceiro, numeroPeito };
    }

    const pedido = await tx.pedido.findUnique({
      where: { id }, select: { status: true, kitEntregueEm: true },
    });
    if (!pedido) throw new EntregaKitError('Pedido não encontrado.', 404);
    if (pedido.kitEntregueEm) throw new EntregaKitError('KIT JÁ ENTREGUE. Atualize a consulta para conferir a baixa.', 409);
    if (pedido.status === 'APROVADO' && esperadoAtualizadoEm !== undefined) throw new EntregaKitError('Dados ou titular alterados. Atualize a consulta antes de entregar o kit.', 409);
    throw new EntregaKitError('A entrega exige pagamento aprovado.', 409);
  }).catch((error: unknown) => {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002' && String(error.meta?.target).includes('numero_peito')) {
      throw new EntregaKitError('Número de peito já usado nesta corrida. Confira o kit.', 409);
    }
    throw error;
  });
}
