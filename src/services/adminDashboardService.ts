import { limitesAprovacao, vendasAprovadasSql } from "./vendasAprovadasSql.js";
import { type Prisma, type StatusPedido } from "@prisma/client";
import { prisma } from "../config/db.js";
import { listarStatusLotes } from "./paymentService.js";
import { obterDataPagamento } from "./paymentSyncRules.js";
import { obterInfoReembolso } from './paymentRefundInfo.js';
import { gerarVariacoesCpf } from "./customerAccessRules.js";
import { birthDateVariants, prepareApproximateName } from "./participantSearchRules.js";
import { paginarNomesAproximados } from './participantSearchService.js';
import { EVENTO_TESTE_KITS, listarParticipantesTesteKits } from './kitDeliveryTestService.js';
import { recebedoresEntregas } from './kitDeliveryAudit.js';

type FiltrosDashboard = {
  nomeEvento?: string;
  dataInicio?: Date;
  dataFim?: Date;
};

type StatusLoteDashboard = {
  id: string;
  nomeEvento: string;
  lote: string;
  distancia: string;
  capacidade: number;
  vagasReservaveis: number;
  percentualVendido: number;
  precos: Array<{ valor: number }>;
  grupoCapacidade: string | null;
  [campo: string]: unknown;
};

export function validarFiltrosDashboard(query: Record<string, unknown>): FiltrosDashboard {
  const filtros = {
    nomeEvento: textoOpcional(query.nomeEvento, "nomeEvento"),
    dataInicio: dataOpcional(query.dataInicio, "dataInicio"),
    dataFim: dataOpcional(query.dataFim, "dataFim"),
  };
  if (filtros.dataInicio && filtros.dataFim && filtros.dataInicio > filtros.dataFim) {
    throw new Error("intervalo de datas inválido.");
  }
  return filtros;
}

export async function listarEventosDashboard() {
  const lotes = await prisma.configLote.findMany({
    select: { id: true, nomeEvento: true, distancia: true, lote: true, capacidade: true, ativo: true, grupoCapacidade: true, capacidadeGrupo: true, precos: { where: { ativo: true }, select: { valor: true } } },
    orderBy: [{ nomeEvento: "asc" }, { distancia: "asc" }, { lote: "asc" }],
  });
  const eventos = new Map<string, { nomeEvento: string; lotes: Array<typeof lotes[number]> }>();

  for (const lote of lotes) {
    const evento = eventos.get(lote.nomeEvento) ?? {
      nomeEvento: lote.nomeEvento,
      lotes: [],
    };
    evento.lotes.push(lote);
    eventos.set(lote.nomeEvento, evento);
  }

  return Array.from(eventos.values()).map((evento) => ({
    nomeEvento: evento.nomeEvento,
    lotes: evento.lotes.map((lote) => ({
      id: lote.id, nomeEvento: lote.nomeEvento, distancia: lote.distancia, lote: lote.lote,
      capacidade: lote.capacidade, ativo: lote.ativo,
      grupoCapacidade: lote.grupoCapacidade ? { id: lote.grupoCapacidade, capacidadeTotal: lote.capacidadeGrupo } : null,
      precos: Array.from(new Set(lote.precos.map((preco) => preco.valor))),
    })),
  }));
}

export async function obterResumoDashboard(filtros: FiltrosDashboard) {
  const where = montarWhere(filtros);
  const { inicio, fim } = limitesAprovacao(filtros.dataInicio, filtros.dataFim);
  const [outrosGrupos, lotesStatus, gruposAprovados] = await Promise.all([
    prisma.pedido.groupBy({
      by: ["nomeEvento", "lote", "distancia", "status"],
      where: { ...where, status: { not: "APROVADO" } },
      _count: { _all: true },
      _sum: { total: true, valorIngresso: true },
    }),
    listarStatusLotes(filtros.nomeEvento) as Promise<StatusLoteDashboard[]>,
    prisma.$queryRaw<Array<{
      nomeEvento: string; lote: string; distancia: string; quantidade: number;
      total: number; valorIngresso: number;
    }>>`
      WITH aprovados AS (${vendasAprovadasSql(filtros.nomeEvento)})
      SELECT nome_evento AS "nomeEvento", lote, distancia, COUNT(*)::int AS quantidade,
        SUM(total)::float8 AS total, SUM(valor_ingresso)::float8 AS "valorIngresso"
      FROM aprovados
      WHERE (${inicio}::timestamptz IS NULL OR aprovado_em >= ${inicio})
        AND (${fim}::timestamptz IS NULL OR aprovado_em < ${fim})
      GROUP BY nome_evento, lote, distancia
    `,
  ]);
  const grupos = [...outrosGrupos, ...gruposAprovados.map((grupo) => ({
    nomeEvento: grupo.nomeEvento, lote: grupo.lote, distancia: grupo.distancia,
    status: "APROVADO" as const,
    _count: { _all: grupo.quantidade },
    _sum: { total: grupo.total, valorIngresso: grupo.valorIngresso },
  }))];

  const totaisStatus: Record<StatusPedido, number> = {
    APROVADO: 0,
    PENDENTE: 0,
    REJEITADO: 0,
    CANCELADO: 0,
  };
  let valorArrecadado = 0;
  let valorInscricoes = 0;
  const porLote = new Map<string, { aprovados: number; pendentes: number; rejeitados: number; cancelados: number; valorArrecadado: number; valorInscricoes: number }>();

  for (const grupo of grupos) {
    const quantidade = grupo._count._all;
    totaisStatus[grupo.status] += quantidade;
    const chave = `${grupo.nomeEvento}::${grupo.lote}::${grupo.distancia}`;
    const atual = porLote.get(chave) ?? {
      aprovados: 0, pendentes: 0, rejeitados: 0, cancelados: 0, valorArrecadado: 0, valorInscricoes: 0,
    };
    if (grupo.status === "APROVADO") {
      atual.aprovados += quantidade;
      atual.valorArrecadado += grupo._sum.total ?? 0;
      atual.valorInscricoes += grupo._sum.valorIngresso ?? 0;
      valorArrecadado += grupo._sum.total ?? 0;
      valorInscricoes += grupo._sum.valorIngresso ?? 0;
    } else if (grupo.status === "PENDENTE") atual.pendentes += quantidade;
    else if (grupo.status === "REJEITADO") atual.rejeitados += quantidade;
    else atual.cancelados += quantidade;
    porLote.set(chave, atual);
  }

  const gruposVagas = new Set<string>();
  const vagasRestantes = lotesStatus.reduce((total, lote) => {
    const chave = lote.grupoCapacidade ? `grupo:${lote.grupoCapacidade}` : `lote:${lote.id}`;
    if (gruposVagas.has(chave)) return total;
    gruposVagas.add(chave);
    return total + lote.vagasReservaveis;
  }, 0);
  const distanciasSelecionadas = Array.from(
    new Map(
      grupos
        .filter((grupo) => grupo.status === "APROVADO")
        .map((grupo) => [
          JSON.stringify([grupo.nomeEvento, grupo.distancia]),
          { nomeEvento: grupo.nomeEvento, distancia: grupo.distancia },
        ])
    ).values()
  ).sort((a, b) => a.nomeEvento.localeCompare(b.nomeEvento) || a.distancia.localeCompare(b.distancia));

  return {
    atualizadoEm: new Date(),
    distanciasSelecionadas,
    resumo: {
      inscricoesAprovadas: totaisStatus.APROVADO,
      pedidosPendentes: totaisStatus.PENDENTE,
      pedidosRejeitados: totaisStatus.REJEITADO,
      pedidosCancelados: totaisStatus.CANCELADO,
      valorArrecadado,
      valorInscricoes,
      valorTaxas: Math.round((valorArrecadado - valorInscricoes) * 100) / 100,
      ticketMedio: totaisStatus.APROVADO ? valorArrecadado / totaisStatus.APROVADO : 0,
      vagasRestantes,
    },
    lotes: lotesStatus.map((lote) => {
      const metricas = porLote.get(`${lote.nomeEvento}::${lote.lote}::${lote.distancia}`) ?? {
        aprovados: 0, pendentes: 0, rejeitados: 0, cancelados: 0, valorArrecadado: 0, valorInscricoes: 0,
      };
      return {
        nomeEvento: lote.nomeEvento,
        distancia: lote.distancia,
        lote: lote.lote,
        capacidade: lote.capacidade,
        vendidos: metricas.aprovados,
        pendentes: metricas.pendentes,
        vagasRestantes: lote.vagasReservaveis,
        percentualVendido: lote.percentualVendido,
        valorArrecadado: metricas.valorArrecadado,
        valorInscricoes: metricas.valorInscricoes,
        valorTaxas: Math.round((metricas.valorArrecadado - metricas.valorInscricoes) * 100) / 100,
        precos: Array.from(new Set(lote.precos.map((preco) => preco.valor))),
      };
    }),
  };
}

export async function listarPedidosDashboard(query: Record<string, unknown>) {
  if (query.entregaKit !== undefined && !['true', 'false'].includes(query.entregaKit as string)) throw new Error('Filtro de entrega inválido.');
  const entregaKit = query.entregaKit === 'true';
  const filtros = validarFiltrosDashboard(query);
  const statusTexto = textoOpcional(query.status, "status");
  const status = statusTexto?.toUpperCase() as StatusPedido | undefined;
  if (status && !["PENDENTE", "APROVADO", "REJEITADO", "CANCELADO"].includes(status)) {
    throw new Error("status inválido.");
  }
  const lote = textoOpcional(query.lote, "lote");
  const equipe = textoOpcional(query.equipe, "equipe");
  const numeroCamisa = textoOpcional(query.numeroCamisa, "numeroCamisa");
  const numeroInscricao = inteiroOpcional(query.numeroInscricao, "numeroInscricao");
  const busca = textoOpcional(query.busca, "busca");
  const cpf = textoOpcional(query.cpf, "cpf");
  const cpfs = cpf ? gerarVariacoesCpf(cpf) : [];
  const email = textoOpcional(query.email, "email");
  const nascimento = textoOpcional(query.dataNascimento, "dataNascimento");
  const nome = textoOpcional(query.nomeAproximado, "nomeAproximado");
  if (query.email !== undefined && (!email || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) throw new Error("E-mail inválido.");
  if (query.dataNascimento !== undefined && !nascimento) throw new Error("Data de nascimento inválida. Informe a data completa.");
  if (query.nomeAproximado !== undefined && !nome) throw new Error("Nome inválido. Informe parte do nome.");
  const datasNascimento = nascimento ? birthDateVariants(nascimento) : undefined;
  const matchName = nome ? prepareApproximateName(nome) : undefined;
  if (query.cpf !== undefined && (!cpf || !/^[\d.\s-]+$/.test(cpf) || !cpfs.length)) {
    throw new Error("CPF inválido. Informe os 11 dígitos.");
  }
  const pagina = numeroPagina(query.pagina, "pagina", 1, Number.MAX_SAFE_INTEGER);
  const limite = numeroPagina(query.limite, "limite", 20, 100);
  if (filtros.nomeEvento === EVENTO_TESTE_KITS) {
    if (!cpf && !email && !nascimento && !nome) throw new Error('Consulta inválida. Informe CPF, data de nascimento, e-mail ou nome para consultar o evento de teste.');
    return listarParticipantesTesteKits({ cpf, email, dataNascimento: nascimento, nomeAproximado: nome }, pagina, limite, entregaKit);
  }
  const where: Prisma.PedidoWhereInput = {
    ...montarWhere(filtros),
    ...(status ? { status } : {}),
    ...(cpf ? { cpf: { in: cpfs } } : {}),
    ...(email ? { email: { equals: email, mode: "insensitive" } } : {}),
    ...(datasNascimento ? { dataNascimento: { in: datasNascimento } } : {}),
    ...(lote ? { lote } : {}),
    ...(equipe ? { equipe: { contains: equipe, mode: "insensitive" } } : {}),
    ...(numeroCamisa ? { numeroCamisa } : {}),
    ...(numeroInscricao !== undefined ? { numeroInscricao } : {}),
  };
  if (busca) {
    where.OR = [
      { nomePessoa: { contains: busca, mode: "insensitive" } },
      { email: { contains: busca, mode: "insensitive" } },
      { codigoPedido: { contains: busca, mode: "insensitive" } },
      { equipe: { contains: busca, mode: "insensitive" } },
    ];
  }

  const paginaNomes = matchName
    ? await paginarNomesAproximados(where, matchName, pagina, limite, entregaKit)
    : undefined;
  const consultaParticipante = Boolean(cpf || email || nascimento || nome);
  const select = {
        aprovadoEm: true, pagamentoVerificadoEm: true, pagamentoSincronizadoEm: true, resultadoVerificacaoPagamento: true,
        pagamentos: { orderBy: { criadoEm: 'asc' }, select: { status: true, criadoEm: true, respostaRaw: true } },
        id: true, codigoPedido: true, modoNumeroPeito: true, numeroPeito: true, numeroInscricao: true, status: true, nomePessoa: true,
        email: true, contato: true, nomeEvento: true, distancia: true, lote: true,
        categoria: true, equipe: true, numeroCamisa: true, corCamisa: true,
        valorIngresso: true, total: true, criadoEm: true, atualizadoEm: true, comprovanteEnviadoEm: true,
        codigoCupom: true, descontoCupom: true, cpf: consultaParticipante, dataNascimento: consultaParticipante, nomeNaCamisa: true, kitEntregueEm: true,
        itens: { select: { id: true, titulo: true, quantidade: true } },
  } satisfies Prisma.PedidoSelect;
  const find = (filter: Prisma.PedidoWhereInput, skip: number, take: number) => prisma.pedido.findMany({
    where: filter, orderBy: [{ criadoEm: 'desc' }, { id: 'desc' }], skip, take, select,
  });
  const [total, totalAprovadas] = paginaNomes
    ? [paginaNomes.total, entregaKit ? paginaNomes.totalAprovadas : undefined]
    : await Promise.all([
    prisma.pedido.count({ where }),
    entregaKit ? prisma.pedido.count({ where: { AND: [where, { status: 'APROVADO' }] } }) : Promise.resolve(undefined),
  ]);
  const offset = (pagina - 1) * limite;
  const aprovadasNaPagina = Math.max(0, Math.min(limite, (totalAprovadas ?? 0) - offset));
  const pedidos = paginaNomes
    ? (paginaNomes.ids.length ? await find({ AND: [where, { id: { in: paginaNomes.ids } }] }, 0, limite) : [])
    : entregaKit ? (await Promise.all([
    aprovadasNaPagina ? find({ AND: [where, { status: 'APROVADO' }] }, offset, aprovadasNaPagina) : Promise.resolve([]),
    limite > aprovadasNaPagina ? find({ AND: [where, { status: { not: 'APROVADO' } }] }, Math.max(0, offset - (totalAprovadas ?? 0)), limite - aprovadasNaPagina) : Promise.resolve([]),
  ])).flat() : await find(where, offset, limite);
  if (paginaNomes) {
    const posicoes = new Map(paginaNomes.ids.map((id, indice) => [id, indice]));
    pedidos.sort((a, b) => posicoes.get(a.id)! - posicoes.get(b.id)!);
  }
  const recebedores = await recebedoresEntregas(prisma, pedidos);
  return {
    pagina, limite, total, totalPaginas: Math.ceil(total / limite), ...(entregaKit ? { totalAprovadas } : {}),
    pedidos: pedidos.map(({ pagamentos, ...pedido }) => ({ ...pedido,
      numeroPeito: pedido.numeroPeito ?? (pedido.modoNumeroPeito === 'INSCRICAO' ? pedido.numeroInscricao : null),
      numeroPeitoNaEntrega: pedido.modoNumeroPeito === 'ENTREGA', recebedorTerceiro: recebedores.get(pedido.id) ?? null, ...obterDataPagamento(pedido, pagamentos),
      ...obterInfoReembolso(pagamentos, pedido.total) })),
  };
}

function montarWhere(filtros: FiltrosDashboard): Prisma.PedidoWhereInput {
  const { inicio, fim } = limitesAprovacao(filtros.dataInicio, filtros.dataFim);
  return {
    ...(filtros.nomeEvento ? { nomeEvento: filtros.nomeEvento } : {}),
    ...(inicio || fim ? { criadoEm: { ...(inicio ? { gte: inicio } : {}), ...(fim ? { lt: fim } : {}) } } : {}),
  };
}

function textoOpcional(valor: unknown, campo: string) {
  if (valor === undefined) return undefined;
  if (typeof valor !== "string") throw new Error(`${campo} inválido.`);
  return valor.trim() || undefined;
}

function dataOpcional(valor: unknown, campo: string) {
  const texto = textoOpcional(valor, campo);
  if (!texto) return undefined;
  const apenasData = /^(\d{4})-(\d{2})-(\d{2})$/.exec(texto);
  const data = apenasData
    ? new Date(`${texto}T${campo === "dataFim" ? "23:59:59.999" : "00:00:00.000"}Z`)
    : new Date(texto);
  if (Number.isNaN(data.getTime())) throw new Error(`${campo} inválida.`);
  if (campo === "dataInicio") data.setUTCHours(0, 0, 0, 0);
  if (campo === "dataFim") data.setUTCHours(23, 59, 59, 999);
  return data;
}

function inteiroOpcional(valor: unknown, campo: string) {
  if (valor === undefined || valor === "") return undefined;
  const numero = Number(valor);
  if (!Number.isInteger(numero) || numero < 0) throw new Error(`${campo} inválido.`);
  return numero;
}

function numeroPagina(valor: unknown, campo: string, padrao: number, maximo: number) {
  if (valor === undefined) return padrao;
  const numero = Number(valor);
  if (!Number.isInteger(numero) || numero < 1 || numero > maximo) throw new Error(`${campo} inválida.`);
  return numero;
}
