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
