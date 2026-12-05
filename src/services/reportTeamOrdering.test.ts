import assert from "node:assert/strict";
import { test } from "node:test";
import { agruparEquipesParaRelatorio } from "./reportTeamOrdering.js";

test("aproxima caixa, acentos e espaços preservando cabeçalhos e participantes", () => {
  const pedidos = [
    { id: "1", equipe: "Equipe Doida" },
    { id: "2", equipe: "Equipe Corredores" },
    { id: "3", equipe: " equipe  dóida " },
    { id: "4", equipe: "Equipe doida" },
    { id: "5", equipe: "EquipeDoida" },
  ];
  const grupos = agruparEquipesParaRelatorio(pedidos);
  const indices = grupos.flatMap(([nome], i) => nome === "Equipe Corredores" ? [] : [i]);
  assert.equal(indices.at(-1)! - indices[0], 3);
  assert.equal(grupos.length, 5);
  assert.deepEqual(grupos.flatMap(([, membros]) => membros.map((p) => p.id)).sort(), ["1", "2", "3", "4", "5"]);
  assert.deepEqual(pedidos.map((p) => p.id), ["1", "2", "3", "4", "5"]);
});

test("aproxima erro de digitação mesmo com outra equipe entre as grafias no alfabeto", () => {
  const pedidos = [
    { equipe: "Equipe Doida" },
    { equipe: "Equipe Fortaleza" },
    { equipe: "Equipe Xoida" },
  ];
  assert.deepEqual(agruparEquipesParaRelatorio(pedidos).map(([nome]) => nome), [
    "Equipe Doida", "Equipe Xoida", "Equipe Fortaleza",
  ]);
});

test("proximidade independe de data, hora, nome do atleta e ordem de entrada", () => {
  const pedidos = [
    { equipe: "Equipe Doida", nomePessoa: "Zélia", criadoEm: "2026-12-04T23:59:00Z" },
    { equipe: "Equipe Fortaleza", nomePessoa: "Maria", criadoEm: "2026-11-01T12:00:00Z" },
    { equipe: "Equipe Xoida", nomePessoa: "Ana", criadoEm: "2025-01-01T00:00:00Z" },
  ];
  const nomes = (entrada: typeof pedidos) => agruparEquipesParaRelatorio(entrada).map(([nome]) => nome);
  assert.deepEqual(nomes(pedidos), nomes([...pedidos].reverse()));
  assert.deepEqual(nomes(pedidos), ["Equipe Doida", "Equipe Xoida", "Equipe Fortaleza"]);
});

test("preserva ordem dos membros dentro de cada grafia de equipe", () => {
  const pedidos = [
    { id: "mais-antigo", equipe: "Equipe Doida" },
    { id: "outra-grafia", equipe: "equipe doida" },
    { id: "mais-recente", equipe: "Equipe Doida" },
  ];
  const grupo = agruparEquipesParaRelatorio(pedidos).find(([nome]) => nome === "Equipe Doida")!;
  assert.deepEqual(grupo[1].map((p) => p.id), ["mais-antigo", "mais-recente"]);
});

test("suporta equipes numéricas, nomes especiais e ausência de equipe sem perder pedidos", () => {
  const pedidos = [
    { equipe: "10" }, { equipe: "2" }, { equipe: "__proto__" },
    { equipe: "constructor" }, { equipe: null }, { equipe: "" }, { equipe: "   " },
  ];
  const grupos = agruparEquipesParaRelatorio(pedidos);
  assert.equal(grupos.flatMap(([, membros]) => membros).length, pedidos.length);
  assert.equal(grupos.find(([nome]) => nome === "")![1].length, 2);
  assert.equal(grupos[0][0], "");
  assert.equal(grupos[1][0], "   ");
  assert.deepEqual(agruparEquipesParaRelatorio([]), []);
});

test("tolera até duas edições em nomes longos, mantendo famílias separadas", () => {
  const pedidos = [
    { equipe: "Equipe Doida" }, { equipe: "Equipe Fortaleza" },
    { equipe: "Equipe Xoidz" }, { equipe: "Equipe Vencedores" },
  ];
  assert.deepEqual(agruparEquipesParaRelatorio(pedidos).map(([nome]) => nome), [
    "Equipe Doida", "Equipe Xoidz", "Equipe Fortaleza", "Equipe Vencedores",
  ]);
});
