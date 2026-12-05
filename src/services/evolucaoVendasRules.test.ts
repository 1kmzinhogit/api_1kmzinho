import assert from "node:assert/strict";
import { test } from "node:test";
import { montarEvolucaoVendas, validarEvolucaoVendas } from "./evolucaoVendasRules.js";

test("compara janelas inclusivas do mesmo tamanho sem sobreposição", () => {
  const filtros = validarEvolucaoVendas({ dataInicio: "2026-12-01", dataFim: "2026-12-05" });
  assert.deepEqual(filtros.periodo, { dataInicio: "2026-12-01", dataFim: "2026-12-05", dias: 5 });
  assert.deepEqual(filtros.periodoAnterior, { dataInicio: "2026-11-26", dataFim: "2026-11-30", dias: 5 });
  const umDia = validarEvolucaoVendas({ dataInicio: "2026-01-01", dataFim: "2026-01-01" });
  assert.equal(umDia.periodoAnterior.dataInicio, "2025-12-31");
  assert.equal(umDia.periodoAnterior.dataFim, "2025-12-31");
});

test("preserva fevereiro bissexto e aceita no máximo 366 dias", () => {
  const bissexto = validarEvolucaoVendas({ dataInicio: "2024-02-29", dataFim: "2024-03-01" });
  assert.equal(bissexto.periodo.dias, 2);
  assert.equal(bissexto.periodoAnterior.dataInicio, "2024-02-27");
  assert.equal(validarEvolucaoVendas({ dataInicio: "2024-01-01", dataFim: "2024-12-31" }).periodo.dias, 366);
  assert.throws(() => validarEvolucaoVendas({ dataInicio: "2024-01-01", dataFim: "2025-01-01" }), /inválido/);
});

test("rejeita datas inexistentes, intervalos invertidos e valores inesperados", () => {
  for (const dataInicio of [undefined, null, [], {}, 123, "2026-02-29", "2026-04-31", "2026-13-01", "2026-1-01", "1999-12-31", "9999-01-01", "2026-12-01T00:00:00Z"]) {
    assert.throws(() => validarEvolucaoVendas({ dataInicio, dataFim: "2026-12-05" }), /inválid/);
  }
  assert.throws(() => validarEvolucaoVendas({ dataInicio: "2026-12-05", dataFim: "2026-12-01" }), /inválido/);
  for (const nomeEvento of [[], {}, 123, null]) {
    assert.throws(() => validarEvolucaoVendas({ dataInicio: "2026-12-01", dataFim: "2026-12-05", nomeEvento }), /nomeEvento inválido/);
  }
  assert.equal(validarEvolucaoVendas({ dataInicio: "2026-12-01", dataFim: "2026-12-05", nomeEvento: " Corrida d'Água " }).nomeEvento, "Corrida d'Água");
});

test("preenche dias sem vendas e totaliza somente as respectivas janelas", () => {
  const filtros = validarEvolucaoVendas({ dataInicio: "2026-12-01", dataFim: "2026-12-03" });
  const resultado = montarEvolucaoVendas(filtros, [
    { data: "2026-12-03", aprovadas: 3, pendentes: 1, arrecadacao: 0.2, datasEstimadas: 1 },
    { data: "2026-12-01", aprovadas: 1, pendentes: 2, arrecadacao: 0.1, datasEstimadas: 0 },
    { data: "2026-11-30", aprovadas: 2, pendentes: 4, arrecadacao: 1, datasEstimadas: 1 },
    { data: "2020-01-01", aprovadas: 999, pendentes: 999, arrecadacao: 999, datasEstimadas: 0 },
  ]);
  assert.equal(resultado.serie.length, 3);
  assert.deepEqual(resultado.serie[1], { data: "2026-12-02", aprovadas: 0, pendentes: 0, arrecadacao: 0, datasEstimadas: 0 });
  assert.equal(resultado.serieAnterior[0].data, "2026-11-28");
  assert.deepEqual(resultado.atual, { aprovadas: 4, pendentes: 3, arrecadacao: 0.3, datasEstimadas: 1 });
  assert.equal(resultado.anterior.aprovadas, 2);
  assert.deepEqual(resultado.comparacao.aprovadas, { diferenca: 2, percentual: 100 });
  assert.deepEqual(resultado.comparacao.pendentes, { diferenca: -1, percentual: -25 });
  assert.deepEqual(resultado.comparacao.arrecadacao, { diferenca: -0.7, percentual: -70 });
});

test("não inventa crescimento percentual quando o período anterior está zerado", () => {
  const filtros = validarEvolucaoVendas({ dataInicio: "2026-12-01", dataFim: "2026-12-01" });
  const vazio = montarEvolucaoVendas(filtros, []);
  assert.deepEqual(vazio.comparacao.aprovadas, { diferenca: 0, percentual: 0 });
  const novo = montarEvolucaoVendas(filtros, [{ data: "2026-12-01", aprovadas: 1, pendentes: 0, arrecadacao: 100, datasEstimadas: 0 }]);
  assert.deepEqual(novo.comparacao.arrecadacao, { diferenca: 100, percentual: null });
  const queda = montarEvolucaoVendas(filtros, [{ data: "2026-11-30", aprovadas: 1, pendentes: 0, arrecadacao: 100, datasEstimadas: 0 }]);
  assert.deepEqual(queda.comparacao.arrecadacao, { diferenca: -100, percentual: -100 });
});
