import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { calcularInfoReembolso, eventoTemDataAlterada } from "./refundRules.js";

const envOriginal = process.env.EVENTOS_COM_DATA_ALTERADA;

afterEach(() => {
  process.env.EVENTOS_COM_DATA_ALTERADA = envOriginal;
});

test("permite reembolso de pedido aprovado ate 7 dias da compra", () => {
  process.env.EVENTOS_COM_DATA_ALTERADA = "";

  const info = calcularInfoReembolso({
    status: "APROVADO",
    criadoEm: new Date("2026-05-01T10:00:00.000Z"),
    nomeEvento: "Corrida da Familia",
    agora: new Date("2026-05-08T10:00:00.000Z"),
  });

  assert.equal(info.prazoReembolsoDias, 7);
  assert.equal(info.permiteSolicitarReembolso, true);
  assert.equal(info.dataLimiteReembolso.toISOString(), "2026-05-08T10:00:00.000Z");
});

test("bloqueia reembolso depois de 7 dias quando evento nao teve data alterada", () => {
  process.env.EVENTOS_COM_DATA_ALTERADA = "";

  const info = calcularInfoReembolso({
    status: "APROVADO",
    criadoEm: new Date("2026-05-01T10:00:00.000Z"),
    nomeEvento: "Corrida da Familia",
    agora: new Date("2026-05-08T10:00:01.000Z"),
  });

  assert.equal(info.permiteSolicitarReembolso, false);
  assert.equal(info.motivoIndisponibilidadeReembolso, "Prazo de 7 dias para solicitar reembolso expirado.");
});

test("usa prazo de 30 dias para evento com data alterada", () => {
  process.env.EVENTOS_COM_DATA_ALTERADA = "Corrida da Família";

  const info = calcularInfoReembolso({
    status: "APROVADO",
    criadoEm: new Date("2026-05-01T10:00:00.000Z"),
    nomeEvento: "Corrida da Familia",
    agora: new Date("2026-05-31T10:00:00.000Z"),
  });

  assert.equal(eventoTemDataAlterada("Corrida da Familia"), true);
  assert.equal(info.eventoComDataAlterada, true);
  assert.equal(info.prazoReembolsoDias, 30);
  assert.equal(info.permiteSolicitarReembolso, true);
});

test("bloqueia reembolso de pedido nao aprovado", () => {
  const info = calcularInfoReembolso({
    status: "PENDENTE",
    criadoEm: new Date("2026-05-01T10:00:00.000Z"),
    nomeEvento: "Corrida da Familia",
    agora: new Date("2026-05-02T10:00:00.000Z"),
  });

  assert.equal(info.permiteSolicitarReembolso, false);
  assert.equal(info.motivoIndisponibilidadeReembolso, "Pedido ainda nao esta aprovado para reembolso.");
});

test("KM Solidário bloqueia à meia-noite de 17/12 em Brasília, mesmo com prazo de 30 dias", () => {
  process.env.EVENTOS_COM_DATA_ALTERADA = "KM Solidário";
  const pedido = { status: "APROVADO", criadoEm: new Date("2026-12-15T12:00:00-03:00"), nomeEvento: " KM SOLIDÁRIO " };
  const antes = calcularInfoReembolso({ ...pedido, agora: new Date("2026-12-17T02:59:59.999Z") });
  assert.equal(antes.permiteSolicitarReembolso, true);
  assert.equal(antes.dataLimiteReembolso.toISOString(), "2026-12-17T03:00:00.000Z");
  for (const agora of ["2026-12-17T03:00:00Z", "2026-12-18T12:00:00Z", "2026-12-22T12:00:00Z"]) {
    const info = calcularInfoReembolso({ ...pedido, agora: new Date(agora) });
    assert.equal(info.permiteSolicitarReembolso, false);
    assert.match(info.motivoIndisponibilidadeReembolso!, /início do evento/);
  }
});

test("retirada do kit bloqueia reembolso antes da corrida e dentro dos sete dias", () => {
  const info = calcularInfoReembolso({ status: "APROVADO", nomeEvento: "KM Solidario",
    criadoEm: new Date("2026-12-15T12:00:00Z"), kitEntregueEm: new Date("2026-12-16T10:00:00Z"),
    agora: new Date("2026-12-16T11:00:00Z") });
  assert.equal(info.permiteSolicitarReembolso, false);
  assert.match(info.motivoIndisponibilidadeReembolso!, /kit já foi retirado/);
});

test("outras corridas bloqueiam no início cadastrado e preservam prazo menor de sete dias", () => {
  const pedido = { status: "APROVADO", nomeEvento: "Corrida Local", criadoEm: new Date("2026-12-15T12:00:00Z") };
  const inicioEvento = new Date("2026-12-17T07:00:00-03:00");
  assert.equal(calcularInfoReembolso({ ...pedido, inicioEvento, agora: new Date(inicioEvento.getTime() - 1) }).permiteSolicitarReembolso, true);
  assert.equal(calcularInfoReembolso({ ...pedido, inicioEvento, agora: inicioEvento }).permiteSolicitarReembolso, false);
  const expirado = calcularInfoReembolso({ ...pedido, inicioEvento: new Date("2027-01-01T10:00:00Z"), agora: new Date("2026-12-23T12:00:00Z") });
  assert.equal(expirado.permiteSolicitarReembolso, false);
  assert.equal(expirado.dataLimiteReembolso.toISOString(), "2026-12-22T12:00:00.000Z");
});
