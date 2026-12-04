export function validarExclusaoTeste(
  pedido: { codigoPedido: string | null; nomeEvento: string; lote: string },
  body: unknown,
) {
  const dados = body && typeof body === "object" ? body as Record<string, unknown> : {};
  if (!pedido.codigoPedido || dados.codigoPedido !== pedido.codigoPedido ||
      dados.nomeEvento !== pedido.nomeEvento || dados.lote !== pedido.lote ||
      dados.confirmacao !== "EXCLUIR TESTE" || dados.fraseConfirmacao !== "excluir pedido") {
    throw new Error("Confirmação inválida.");
  }
}
