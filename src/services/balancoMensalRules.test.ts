import assert from "node:assert/strict";
import { test } from "node:test";
import { validarBalancoMensal } from "./balancoMensalRules.js";

test("filtro opcional de evento aceita nome, normaliza espaços e mantém balanço geral", () => {
  for (const nomeEvento of [undefined, "", "   "]) {
    assert.equal(validarBalancoMensal({ mes: "2026-12", nomeEvento }).nomeEvento, null);
  }
  assert.equal(validarBalancoMensal({ mes: "2026-12", nomeEvento: " Corrida d'Água " }).nomeEvento, "Corrida d'Água");
  for (const nomeEvento of [null, [], {}, 123]) {
    assert.throws(() => validarBalancoMensal({ mes: "2026-12", nomeEvento }), /nomeEvento inválido/);
  }
});

test("limites do mês em São Paulo, incluindo fevereiro bissexto e virada do ano", () => {
  const fevereiro = validarBalancoMensal({ mes: "2024-02" });
  assert.equal(fevereiro.inicio.toISOString(), "2024-02-01T03:00:00.000Z");
  assert.equal(fevereiro.fim.toISOString(), "2024-03-01T03:00:00.000Z");
  const dezembro = validarBalancoMensal({ mes: "2026-12", pagina: "2" });
  assert.equal(dezembro.fim.toISOString(), "2027-01-01T03:00:00.000Z");
  assert.equal(dezembro.pagina, 2);
});

test("rejeita meses e paginação inválidos antes de consultar o banco", () => {
  for (const mes of [undefined, [], "2026-00", "2026-13", "26-12", "2026-1", "1999-12", "2026-12-01"]) {
    assert.throws(() => validarBalancoMensal({ mes }), /inválido/);
  }
  for (const pagina of ["0", "-1", "1.5", "abc", [], "1000001"]) {
    assert.throws(() => validarBalancoMensal({ mes: "2026-12", pagina }), /inválida/);
  }
});
