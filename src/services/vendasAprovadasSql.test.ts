import assert from "node:assert/strict";
import { test } from "node:test";
import { limitesAprovacao } from "./vendasAprovadasSql.js";

test("converte dias do resumo para início inclusivo e fim exclusivo em Brasília", () => {
  const { inicio, fim } = limitesAprovacao(new Date("2026-12-01T00:00:00Z"), new Date("2026-12-31T23:59:59.999Z"));
  assert.equal(inicio?.toISOString(), "2026-12-01T03:00:00.000Z");
  assert.equal(fim?.toISOString(), "2027-01-01T03:00:00.000Z");
  // Pedido 0162: aprovado em novembro em Brasília, embora já fosse dezembro UTC.
  assert.ok(new Date("2026-12-01T00:52:55Z") < inicio!);
  assert.ok(new Date("2026-12-01T03:00:00Z") >= inicio!);
  assert.ok(new Date("2027-01-01T02:59:59.999Z") < fim!);
  assert.ok(new Date("2027-01-01T03:00:00Z") >= fim!);
});

test("aceita período aberto e fevereiro bissexto", () => {
  assert.deepEqual(limitesAprovacao(), { inicio: null, fim: null });
  assert.equal(limitesAprovacao(undefined, new Date("2024-02-29T23:59:59.999Z")).fim?.toISOString(), "2024-03-01T03:00:00.000Z");
  assert.equal(limitesAprovacao(new Date("2026-01-01T00:00:00Z")).fim, null);
});
