import { prisma } from '../config/db.js';
import { EntregaKitError, validarIdPedidoKit } from './kitDeliveryRules.js';
import { confirmarEntregaTesteKit, participanteTesteKit } from './kitDeliveryTestService.js';
import type { OperadorKit } from './kitOperatorService.js';
import { registrarAprovacaoKit } from './kitDeliveryAudit.js';
import { validarRecebedorTerceiro } from './kitRecipientRules.js';
import { conferirPagamentoParaEntrega } from './paymentDeliveryService.js';
export { EntregaKitError, validarIdPedidoKit } from './kitDeliveryRules.js';

export async function confirmarEntregaKit(id: string, esperadoAtualizadoEm?: unknown, operador?: OperadorKit | null, terceiro?: unknown) {
  validarIdPedidoKit(id);
  const recebedorTerceiro = validarRecebedorTerceiro(terceiro);
  if (esperadoAtualizadoEm !== undefined && (typeof esperadoAtualizadoEm !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(esperadoAtualizadoEm) || !Number.isFinite(Date.parse(esperadoAtualizadoEm)))) {
    throw new EntregaKitError('Versão do pedido inválida. Atualize a consulta.', 400);
  }
  if (participanteTesteKit(id)) return confirmarEntregaTesteKit(id, esperadoAtualizadoEm, operador, recebedorTerceiro);
  await conferirPagamentoParaEntrega(id);
  return prisma.$transaction(async tx => {
    const kitEntregueEm = new Date();
    // A condição é conferida pelo banco na mesma escrita, inclusive entre dois atendentes.
    const resultado = await tx.pedido.updateMany({
      where: { id, status: 'APROVADO', kitEntregueEm: null, ...(typeof esperadoAtualizadoEm === 'string' ? { atualizadoEm: new Date(esperadoAtualizadoEm) } : {}) },
      data: { kitEntregueEm },
    });
    if (resultado.count === 1) {
      await registrarAprovacaoKit(tx, id, kitEntregueEm, operador, undefined, recebedorTerceiro);
      return { id, kitEntregueEm, recebedorTerceiro };
    }

    const pedido = await tx.pedido.findUnique({
      where: { id }, select: { status: true, kitEntregueEm: true },
    });
    if (!pedido) throw new EntregaKitError('Pedido não encontrado.', 404);
    if (pedido.kitEntregueEm) throw new EntregaKitError('KIT JÁ ENTREGUE. Atualize a consulta para conferir a baixa.', 409);
    if (pedido.status === 'APROVADO' && esperadoAtualizadoEm !== undefined) throw new EntregaKitError('Dados ou titular alterados. Atualize a consulta antes de entregar o kit.', 409);
    throw new EntregaKitError('A entrega exige pagamento aprovado.', 409);
  });
}
