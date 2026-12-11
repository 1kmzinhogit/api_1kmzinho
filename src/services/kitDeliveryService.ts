import { prisma } from '../config/db.js';

export class EntregaKitError extends Error {
  constructor(message: string, public readonly status: number) {
    super(message);
  }
}

export function validarIdPedidoKit(id: string) {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
    throw new EntregaKitError('Pedido inválido.', 400);
  }
}

export async function confirmarEntregaKit(id: string, esperadoAtualizadoEm?: unknown) {
  validarIdPedidoKit(id);
  if (esperadoAtualizadoEm !== undefined && (typeof esperadoAtualizadoEm !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(esperadoAtualizadoEm) || !Number.isFinite(Date.parse(esperadoAtualizadoEm)))) {
    throw new EntregaKitError('Versão do pedido inválida. Atualize a consulta.', 400);
  }
  const kitEntregueEm = new Date();
  // A condição é conferida pelo banco na mesma escrita, inclusive entre dois atendentes.
  const resultado = await prisma.pedido.updateMany({
    where: { id, status: 'APROVADO', kitEntregueEm: null, ...(typeof esperadoAtualizadoEm === 'string' ? { atualizadoEm: new Date(esperadoAtualizadoEm) } : {}) },
    data: { kitEntregueEm },
  });
  if (resultado.count === 1) return { id, kitEntregueEm };

  const pedido = await prisma.pedido.findUnique({
    where: { id }, select: { status: true, kitEntregueEm: true },
  });
  if (!pedido) throw new EntregaKitError('Pedido não encontrado.', 404);
  if (pedido.kitEntregueEm) throw new EntregaKitError('KIT JÁ ENTREGUE. Atualize a consulta para conferir a baixa.', 409);
  if (pedido.status === 'APROVADO' && esperadoAtualizadoEm !== undefined) throw new EntregaKitError('Dados ou titular alterados. Atualize a consulta antes de entregar o kit.', 409);
  throw new EntregaKitError('A entrega exige pagamento aprovado.', 409);
}
