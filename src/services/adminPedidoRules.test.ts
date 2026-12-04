import assert from "node:assert/strict";
import { test } from "node:test";
import { validarExclusaoTeste } from "./adminPedidoRules.js";

const pedido = { codigoPedido: "A123", nomeEvento: "Corrida", lote: "Lote 1" };
const confirmacao = { ...pedido, confirmacao: "EXCLUIR TESTE", fraseConfirmacao: "excluir pedido" };

test("exclusão exige frase digitada e confirmação do pedido exato", () => {
  assert.doesNotThrow(() => validarExclusaoTeste(pedido, confirmacao));
  for (const fraseConfirmacao of [undefined, "", "excluir", "EXCLUIR PEDIDO", true]) {
    assert.throws(() => validarExclusaoTeste(pedido, { ...confirmacao, fraseConfirmacao }), /Confirmação inválida/);
  }
  for (const campo of ["codigoPedido", "nomeEvento", "lote", "confirmacao"]) {
    assert.throws(() => validarExclusaoTeste(pedido, { ...confirmacao, [campo]: "outro" }), /Confirmação inválida/);
  }
  assert.throws(() => validarExclusaoTeste({ ...pedido, codigoPedido: null }, confirmacao), /Confirmação inválida/);
});
