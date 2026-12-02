import { type Categoria } from "@prisma/client";
import { randomUUID } from "node:crypto";
import { prisma } from "../config/db.js";

const CATEGORIAS_ACEITAS = new Set<Categoria>([
  "MASCULINO",
  "FEMININO",
  "MAIOR_60",
  "LGBTQIA",
  "PCD",
]);

type PrecoInput = {
  categoria?: unknown;
  valor?: unknown;
  ativo?: unknown;
};

type LoteInput = {
  id?: unknown;
  lote?: unknown;
  capacidade?: unknown;
  capacidadeAtual?: unknown;
  ilimitado?: unknown;
  dataInicio?: unknown;
  dataFim?: unknown;
  viradaPorData?: unknown;
  viradaPorCapacidade?: unknown;
  virada_por_data?: unknown;
  virada_por_capacidade?: unknown;
  ativo?: unknown;
  precos?: unknown;
  grupoCapacidade?: unknown;
  capacidadeGrupo?: unknown;
};

type CadastroEventoLotesInput = {
  nomeEvento?: unknown;
  distancia?: unknown;
  lotes?: unknown;
  lote?: unknown;
  capacidade?: unknown;
  ativo?: unknown;
  precos?: unknown;
  grupoCapacidade?: unknown;
};

export async function cadastrarEventoLotes(payload: CadastroEventoLotesInput) {
  const dados = validarCadastroEventoLotes(payload);

  const lotesSalvos = await prisma.$transaction(async (tx) => {
    const salvos = [];

    for (const lote of dados.lotes) {
      await tx.configLote.upsert({
        where: { id: lote.id },
        create: {
          id: lote.id,
          nomeEvento: dados.nomeEvento,
          distancia: dados.distancia,
          lote: lote.lote,
          capacidade: lote.capacidade,
          capacidadeAtual: lote.capacidadeAtual,
          grupoCapacidade: lote.grupoCapacidade,
          capacidadeGrupo: lote.capacidadeGrupo,
          dataInicio: lote.dataInicio,
          dataFim: lote.dataFim,
          viradaPorData: lote.viradaPorData,
          viradaPorCapacidade: lote.viradaPorCapacidade,
          ativo: lote.ativo,
          notificado: false,
        },
        update: {
          nomeEvento: dados.nomeEvento,
          distancia: dados.distancia,
          lote: lote.lote,
          capacidade: lote.capacidade,
          capacidadeAtual: lote.capacidadeAtual,
          grupoCapacidade: lote.grupoCapacidade,
          capacidadeGrupo: lote.capacidadeGrupo,
          dataInicio: lote.dataInicio,
          dataFim: lote.dataFim,
          viradaPorData: lote.viradaPorData,
          viradaPorCapacidade: lote.viradaPorCapacidade,
          ativo: lote.ativo,
        },
      });

      for (const preco of lote.precos) {
        await tx.precoLote.upsert({
          where: {
            configLote_categoria: {
              idConfigLote: lote.id,
              categoria: preco.categoria,
            },
          },
          create: {
            idConfigLote: lote.id,
            categoria: preco.categoria,
            valor: preco.valor,
            ativo: preco.ativo,
          },
          update: {
            valor: preco.valor,
            ativo: preco.ativo,
          },
        });
      }

      salvos.push({
        id: lote.id,
        lote: lote.lote,
        capacidade: lote.capacidade,
        precos: lote.precos.length,
      });
    }

    return salvos;
  });

  return {
    ok: true,
    evento: dados.nomeEvento,
    lotesSalvos,
  };
}

function validarCadastroEventoLotes(payload: CadastroEventoLotesInput) {
  const nomeEvento = stringObrigatoria(payload.nomeEvento, "nomeEvento");
  const distancia = stringObrigatoria(payload.distancia, "distancia");

  const lotesRecebidos = Array.isArray(payload.lotes)
    ? payload.lotes
    : payload.lote ? [{
        id: `lote-${randomUUID()}`,
        lote: payload.lote,
        capacidade: payload.capacidade,
        ativo: payload.ativo,
        precos: payload.precos,
        grupoCapacidade: payload.grupoCapacidade,
      }] : null;

  if (!lotesRecebidos || lotesRecebidos.length === 0) {
    throw new Error("lotes precisa ser um array com pelo menos 1 item.");
  }

  return {
    nomeEvento,
    distancia,
    lotes: lotesRecebidos.map((loteRaw, index) => validarLote(loteRaw, index)),
  };
}

function validarLote(loteRaw: unknown, index: number) {
  if (!isRecord(loteRaw)) {
    throw new Error(`lotes[${index}] precisa ser um objeto.`);
  }

  const lote = loteRaw as LoteInput;
  const id = stringObrigatoria(lote.id, `lotes[${index}].id`);
  const nomeLote = stringObrigatoria(lote.lote, `lotes[${index}].lote`);
  const ilimitado = lote.ilimitado === true;
  const capacidade = ilimitado
    ? Number.MAX_SAFE_INTEGER
    : numeroInteiroMaiorQueZero(lote.capacidade, `lotes[${index}].capacidade`);
  const capacidadeAtual =
    lote.capacidadeAtual === undefined || lote.capacidadeAtual === null
      ? 0
      : numeroInteiroNaoNegativo(lote.capacidadeAtual, `lotes[${index}].capacidadeAtual`);
  const grupo = validarGrupoCapacidade(lote.grupoCapacidade, lote.capacidadeGrupo, index);
  const dataInicio = dataOpcional(lote.dataInicio, `lotes[${index}].dataInicio`);
  const dataFim = dataOpcional(lote.dataFim, `lotes[${index}].dataFim`);
  const viradaPorData = booleanOpcional(
    lote.viradaPorData ?? lote.virada_por_data,
    true,
    `lotes[${index}].viradaPorData`
  );
  const viradaPorCapacidade = ilimitado
    ? false
    : booleanOpcional(
        lote.viradaPorCapacidade ?? lote.virada_por_capacidade,
        true,
        `lotes[${index}].viradaPorCapacidade`
      );

  if (dataInicio && dataFim && dataFim <= dataInicio) {
    throw new Error(`lotes[${index}].dataFim precisa ser maior que dataInicio.`);
  }

  if (!Array.isArray(lote.precos) || lote.precos.length === 0) {
    throw new Error(`lotes[${index}].precos precisa ser um array com pelo menos 1 item.`);
  }

  return {
    id,
    lote: nomeLote,
    capacidade,
    ilimitado,
    capacidadeAtual,
    dataInicio,
    dataFim,
    viradaPorData,
    viradaPorCapacidade,
    ativo: booleanOpcional(lote.ativo, true, `lotes[${index}].ativo`),
    grupoCapacidade: grupo.id,
    capacidadeGrupo: grupo.capacidade,
    precos: lote.precos.flatMap((preco, precoIndex) =>
      typeof preco === "number"
        ? Array.from(CATEGORIAS_ACEITAS).map((categoria) => ({ categoria, valor: numeroNaoNegativo(preco, `lotes[${index}].precos[${precoIndex}]`), ativo: true }))
        : [validarPreco(preco, `lotes[${index}].precos[${precoIndex}]`)]
    ),
  };
}

function validarGrupoCapacidade(valor: unknown, capacidadeValor: unknown, index: number) {
  if (valor === undefined || valor === null || valor === "") return { id: null, capacidade: null };
  if (typeof valor === "string") {
    return {
      id: stringObrigatoria(valor, `lotes[${index}].grupoCapacidade`),
      capacidade: numeroInteiroMaiorQueZero(capacidadeValor, `lotes[${index}].capacidadeGrupo`),
    };
  }
  if (!isRecord(valor)) throw new Error(`lotes[${index}].grupoCapacidade inválido.`);
  return {
    id: stringObrigatoria(valor.id, `lotes[${index}].grupoCapacidade.id`),
    capacidade: numeroInteiroMaiorQueZero(valor.capacidadeTotal ?? valor.capacidade, `lotes[${index}].grupoCapacidade.capacidadeTotal`),
  };
}

function validarPreco(precoRaw: unknown, caminho: string) {
  if (!isRecord(precoRaw)) {
    throw new Error(`${caminho} precisa ser um objeto.`);
  }

  const preco = precoRaw as PrecoInput;
  const categoria = stringObrigatoria(preco.categoria, `${caminho}.categoria`) as Categoria;

  if (!CATEGORIAS_ACEITAS.has(categoria)) {
    throw new Error(`${caminho}.categoria inválida.`);
  }

  const valor = numeroNaoNegativo(preco.valor, `${caminho}.valor`);

  return {
    categoria,
    valor,
    ativo: booleanOpcional(preco.ativo, true, `${caminho}.ativo`),
  };
}

function stringObrigatoria(valor: unknown, campo: string) {
  if (typeof valor !== "string" || !valor.trim()) {
    throw new Error(`${campo} é obrigatório.`);
  }

  return valor.trim();
}

function numeroInteiroMaiorQueZero(valor: unknown, campo: string) {
  const numero = Number(valor);

  if (!Number.isInteger(numero) || numero <= 0) {
    throw new Error(`${campo} precisa ser maior que 0.`);
  }

  return numero;
}

function numeroInteiroNaoNegativo(valor: unknown, campo: string) {
  const numero = Number(valor);

  if (!Number.isInteger(numero) || numero < 0) {
    throw new Error(`${campo} precisa ser número inteiro maior ou igual a 0.`);
  }

  return numero;
}

function numeroNaoNegativo(valor: unknown, campo: string) {
  const numero = Number(valor);

  if (!Number.isFinite(numero) || numero < 0) {
    throw new Error(`${campo} precisa ser número maior ou igual a 0.`);
  }

  return numero;
}

function dataOpcional(valor: unknown, campo: string) {
  if (valor === undefined || valor === null || valor === "") {
    return null;
  }

  if (typeof valor !== "string") {
    throw new Error(`${campo} precisa ser string ISO ou null.`);
  }

  const data = new Date(valor);

  if (Number.isNaN(data.getTime())) {
    throw new Error(`${campo} inválida.`);
  }

  return data;
}

function booleanOpcional(valor: unknown, padrao: boolean, campo: string) {
  if (valor === undefined || valor === null) {
    return padrao;
  }

  if (typeof valor !== "boolean") {
    throw new Error(`${campo} precisa ser boolean.`);
  }

  return valor;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

export async function listarConfiguracaoEventos() {
  const lotes = await prisma.configLote.findMany({
    include: { precos: { orderBy: { categoria: "asc" } } },
    orderBy: [{ nomeEvento: "asc" }, { lote: "asc" }],
  });
  return { lotes };
}
