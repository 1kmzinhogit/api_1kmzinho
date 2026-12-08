import { prisma } from '../config/db.js';
import { EntregaKitError, validarIdPedidoKit } from './kitDeliveryRules.js';
import { confirmarEntregaTesteKit, participanteTesteKit } from './kitDeliveryTestService.js';
export { EntregaKitError, validarIdPedidoKit } from './kitDeliveryRules.js';

export async function confirmarEntregaKit(id: string) {
  validarIdPedidoKit(id);
  if (participanteTesteKit(id)) return confirmarEntregaTesteKit(id);
  const kitEntregueEm = new Date();
  // A condição é conferida pelo banco na mesma escrita, inclusive entre dois atendentes.
  const resultado = await prisma.pedido.updateMany({
    where: { id, status: 'APROVADO', kitEntregueEm: null },
    data: { kitEntregueEm },
  });
  if (resultado.count === 1) return { id, kitEntregueEm };

  const pedido = await prisma.pedido.findUnique({
    where: { id }, select: { status: true, kitEntregueEm: true },
  });
  if (!pedido) throw new EntregaKitError('Pedido não encontrado.', 404);
  if (pedido.kitEntregueEm) throw new EntregaKitError('KIT JÁ ENTREGUE. Atualize a consulta para conferir a baixa.', 409);
  throw new EntregaKitError('A entrega exige pagamento aprovado.', 409);
}
