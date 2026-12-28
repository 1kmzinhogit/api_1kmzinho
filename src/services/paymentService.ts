import { MerchantOrder, Payment, PaymentRefund, Preference } from "mercadopago";
import { Prisma, type Pedido } from "@prisma/client";
import { v4 as uuid } from "uuid";
import { mp } from "../config/mercadoPago.js";
import { monitoramento, monitorarClienteMp } from './operationalMonitoring.js';
import { deveConferirHistorico } from './paymentHistoryRules.js';
import { eventoEncerradoParaPagamento } from './paymentEventCutoff.js';
import { configuracaoConferenciaPagamento } from './paymentRecheckRules.js';
import { config } from "../config/env.js";
import { prisma } from "../config/db.js";
import { type CheckoutInput, type CategoriaPedido } from "../models/Pedidos.js";
import {
  calcularSlots,
  loteDentroDaJanela,
  montarItensMercadoPago,
  validarJanelaLoteDisponivel,
  validarLoteDisponivel,
  type KitCheckout,
} from "./checkoutRules.js";
import { gerarCodigoPedido } from "./codigoPedidoService.js";
import { verificarLoteENotificar } from "./pdfService.js";
import { formatarKitOuModalidade, gerarPDFComprovante } from "./comprovanteService.js";
import { calcularInfoReembolso } from "./refundRules.js";
import {
  encontrarRegraCapacidadeCompartilhada,
  encontrarRegraPorEventoEDistancia,
  normalizarDistancia,
} from "./sharedCapacityRules.js";
import {
  credenciaisClienteCorrespondem,
  gerarVariacoesCpf,
  normalizarEmailCliente,
} from "./customerAccessRules.js";
import { validarElegibilidadeCupom } from "./couponRules.js";
import { filaCheckout } from "./checkoutQueue.js";
import { CheckoutPagamentoIndisponivelError } from "./paymentErrors.js";
import { aceitarAtualizacaoPagamento, dataAprovacaoPagamento, validarPagamentoRecebido, intervaloReconciliacaoPendente } from './paymentSyncRules.js';
import { enfileirarPagamento, solicitarReconciliacao } from './paymentQueue.js';
import { enviarComprovanteInscricao } from './emailService.js';
import { checkoutBib, CatalogError, loadCatalogLot, resolveCatalogCheckout, reserveCatalogCategory } from './catalogService.js';

import { verificarVagaParaAprovacao, pagamentoSemVaga, reembolsarPagamentoSemVaga } from './paymentCapacityService.js';

let statusCache: { data: unknown; expiresAt: number } | null = null;
export function invalidateCatalogLotStatusCache() { statusCache = null; }
const MAX_TENTATIVAS_TRANSACAO = 5;
const KIT_DISTANCIA_CONFIGURAVEL_ID = "desafio-silvetes-2027-etapa-mensal";
const ALIASES_KIT_PERCURSO = new Map<string, string>([
  ["desafio-silvetes-2027-25-km", "25KM"],
  ["desafio-silvetes-2027-50-km", "50KM"],
  ["desafio-silvetes-2027-100-km", "100KM"],
  ["desafio-silvetes-2027-150-km", "150KM"],
  ["desafio-silvetes-2027-200-km", "200KM"],
]);

function resolverKitPercurso(kitId: string) {
  return {
    kitId: ALIASES_KIT_PERCURSO.has(kitId) ? KIT_DISTANCIA_CONFIGURAVEL_ID : kitId,
    distanciaAlias: ALIASES_KIT_PERCURSO.get(kitId) ?? null,
  };
}

function normalizarDistanciaPersonalizada(valor: unknown): string | null {
  if (valor === undefined || valor === null || valor === "") return null;
  const texto = String(valor).trim().replace(/\s*km\s*$/i, "").replace(",", ".");
  if (!/^\d+(?:\.\d{1,3})?$/.test(texto)) {
    throw new Error("Informe a distância personalizada em km, por exemplo 3 ou 3,5.");
  }
  const km = Number(texto);
  if (!Number.isFinite(km) || km <= 0 || km > 1_000_000) {
    throw new Error("A distância personalizada deve ser maior que 0 e menor ou igual a 1000000 km.");
  }
  return `${Number(km.toFixed(3)).toString()}KM`;
}

type SolicitacaoReembolsoRaw = {
  id: string;
  id_pedido: string;
  status: string;
  email_contato: string;
  observacao: string | null;
  criado_em: Date;
  atualizado_em: Date;
};

type SolicitacaoReembolsoListagemRaw = SolicitacaoReembolsoRaw & {
  codigo_pedido: string | null;
  nome_evento: string;
  lote: string;
  distancia: string;
  total: number;
  nome_pessoa: string;
  cpf_pedido: string;
  contato: string;
};

export async function criarPedido(payload: CheckoutInput) {
  if (!emailValido(payload.email)) {
    throw new Error("Informe um e-mail válido para receber o comprovante.");
  }

  const kitResolvido = resolverKitPercurso(payload.kitId);
  const distanciaPersonalizada = normalizarDistanciaPersonalizada(payload.distanciaPersonalizada);
  const distanciaPedido = distanciaPersonalizada ?? kitResolvido.distanciaAlias;
  if (kitResolvido.kitId === KIT_DISTANCIA_CONFIGURAVEL_ID && !distanciaPedido) {
    throw new Error("Informe a distância escolhida em metros no campo distanciaPersonalizada.");
  }

  const categoria = payload.categoria ?? "MASCULINO";
  const idPedido = uuid();

  const { pedido, itensMercadoPago, slots, distancia, taxaServico } = await filaCheckout.executar(() =>
    executarTransacaoComTentativa(() =>
      prisma.$transaction(
        async (tx) => {
          const regraCatalogo = payload.kitId.startsWith('catalogo-lote-')
            ? await resolveCatalogCheckout(tx, payload.kitId, payload.distanciaPersonalizada, payload.numeroCamisa, payload.corCamisa)
            : null;
          const modoNumeroPeito = regraCatalogo?.config.modoNumeroPeito ?? 'INSCRICAO';
          const numeroPeito = checkoutBib(modoNumeroPeito, payload.numeroPeito);
          const distanciaPedido = regraCatalogo?.distancia ?? distanciaPersonalizada ?? kitResolvido.distanciaAlias;
          const kit = await buscarKitCheckout(tx, kitResolvido.kitId, categoria);

          // Serialize code generation using the same scope as the unique constraint.
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`${kit.nomeEvento.length}:${kit.nomeEvento}${kit.lote}`}, 0))`;
          if (regraCatalogo) await reserveCatalogCategory(tx, regraCatalogo, categoria);
          validarJanelaLoteDisponivel(kit.dataInicio, kit.dataFim, kit.viradaPorData);

          const regraCapacidadeCompartilhada = kit.grupoCapacidade
            ? await buscarRegraCapacidadeDoBanco(tx, kit)
            : encontrarRegraCapacidadeCompartilhada(kit.id) ??
              encontrarRegraPorEventoEDistancia(kit.nomeEvento, kit.distancia);
          if (regraCapacidadeCompartilhada) {
            if (!regraCapacidadeCompartilhada.kitIds.includes(kit.id)) {
              throw new Error("kitId não pertence ao evento ou distância da capacidade compartilhada.");
            }
            await validarCapacidadeCompartilhada(tx, kit, regraCapacidadeCompartilhada);
          }

          const existente = await tx.pedido.findFirst({
            where: {
              cpf: payload.cpf,
              nomeEvento: kit.nomeEvento,
              status: "APROVADO",
            },
          });

          if (existente) {
            throw new Error("Já existe uma compra aprovada para este CPF neste evento.");
          }

          const pedidosDoLote = {
            nomeEvento: kit.nomeEvento,
            lote: kit.lote,
          };
          const controlarCapacidade = kit.viradaPorCapacidade && (!regraCapacidadeCompartilhada || Boolean(regraCatalogo));
          const soldSlots = controlarCapacidade
            ? await tx.pedido.count({ where: { ...pedidosDoLote, status: "APROVADO" } })
            : 0;

          const slotsLote = calcularSlots(kit.capacidade, soldSlots);
          if (controlarCapacidade && kit.capacidade < Number.MAX_SAFE_INTEGER) {
            validarLoteDisponivel(slotsLote);
          }

          const taxaServico = regraCatalogo?.taxaServico ?? obterTaxaServicoKit(kit.id);
          const cupomCodigo = payload.cupom?.trim().toUpperCase() || null;
          let descontoCupom = 0;
          if (cupomCodigo) {
            await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${cupomCodigo}))`;
            const cupom = await tx.cupom.findUnique({ where: { codigo: cupomCodigo } });
            const usos = !cupom || cupom.limiteUsos === null ? 0 : await tx.pedido.count({
              where: { codigoCupom: cupom.codigo, status: "APROVADO" },
            });
            validarElegibilidadeCupom(cupom, kit.nomeEvento, usos);
            if (!Number.isFinite(cupom.desconto) || cupom.desconto <= 0) {
              throw new Error("Cupom com desconto inválido.");
            }
            descontoCupom = Math.min(cupom.desconto, kit.preco.valor);
          }
          const itens = montarItensMercadoPago(kit, taxaServico, descontoCupom);
          const total = itens.reduce(
            (somaCentavos, itemCheckout) =>
              somaCentavos + Math.round(itemCheckout.unit_price * 100) * itemCheckout.quantity,
            0
          ) / 100;
          const codigoPedido = await gerarCodigoPedido(tx, kit.nomeEvento, kit.lote);

          const pedidoCriado = await tx.pedido.create({
            data: {
              id: idPedido,
              codigoPedido,
              referenciaExterna: idPedido,
              modoNumeroPeito, numeroPeito,
              total,
              cpf: payload.cpf,
              contato: payload.contato,
              email: payload.email.trim().toLowerCase(),
              nomeEvento: kit.nomeEvento,
              distancia: distanciaPedido ?? kit.distancia,
              lote: kit.lote,
              valorIngresso: kit.preco.valor,
              codigoCupom: cupomCodigo,
              descontoCupom,
              nomeNaCamisa: payload.nomeNaCamisa,
              dataNascimento: payload.dataNascimento,
              nomePessoa: payload.nomePessoa,
              corCamisa: payload.corCamisa,
              equipe: payload.equipe ?? "",
              categoria,
              numeroCamisa: payload.numeroCamisa,
              itens: {
                create: itens.map((itemCheckout) => ({
                  titulo: itemCheckout.title,
                  quantidade: itemCheckout.quantity,
                  valorUnit: itemCheckout.unit_price,
                })),
              },
            },
            include: { itens: true },
          });

          return {
            pedido: pedidoCriado,
            itensMercadoPago: itens,
            slots: slotsLote,
            distancia: distanciaPedido ?? kit.distancia,
            taxaServico,
            descontoCupom,
          };
          },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable }
      )
    )
  );

  const preference = monitorarClienteMp(new Preference(mp), 'Preference');
  const preferenceBody = {
    items: itensMercadoPago,
    external_reference: pedido.id,
    back_urls: {
      success: `${process.env.FRONTEND_URL}/pagamento/status?status=sucesso`,
      failure: `${process.env.FRONTEND_URL}/pagamento/status?status=erro`,
      pending: `${process.env.FRONTEND_URL}/pagamento/status?status=pendente`,
    },
    auto_return: "approved",
    notification_url: `${config.app.apiPublicUrl}/webhooks/mercadopago`,
  };
  const idempotencyKey = pedido.id;

  let resposta;

  try {
    resposta = await preference.create({
      body: preferenceBody,
      requestOptions: {
        idempotencyKey,
        timeout: config.mercadoPago.requestTimeoutMs,
      },
    });
  } catch (error: unknown) {
    console.error("Erro ao criar preferência no Mercado Pago:", {
      mercadoPago: extrairErroMercadoPago(error),
      idempotencyKey,
      preferenceBody,
    });

    if (erroTemporarioMercadoPago(error) || pedido.numeroPeito) {
      await prisma.pedido.update({
        where: { id: pedido.id },
        data: { status: "REJEITADO", numeroPeito: null },
      }).catch((erroAtualizacao) => {
        console.error(`Não foi possível liberar o pedido ${pedido.id} após falha do Mercado Pago:`, erroAtualizacao);
      });
      if (erroTemporarioMercadoPago(error)) throw new CheckoutPagamentoIndisponivelError();
    }

    throw error;
  }

  if (!resposta.id) {
    if (pedido.numeroPeito) await prisma.pedido.update({ where: { id: pedido.id }, data: { status: "REJEITADO", numeroPeito: null } });
    throw new Error("Mercado Pago não retornou o ID da preferência.");
  }

  await prisma.pedido.update({
    where: { id: pedido.id },
    data: { idPreferencia: resposta.id },
  });

  return {
    idPedido: pedido.id,
    codigoPedido: pedido.codigoPedido,
    idPreferencia: resposta.id,
    linkPagamento: resposta.init_point,
    linkSandbox: resposta.sandbox_init_point,
    status: pedido.status,
    nomeEvento: pedido.nomeEvento,
    distancia,
    lote: pedido.lote,
    valorIngresso: pedido.valorIngresso,
    taxaServico,
    codigoCupom: pedido.codigoCupom,
    descontoCupom: pedido.descontoCupom,
    total: pedido.total,
    totalSlots: slots.totalSlots,
    soldSlots: slots.soldSlots,
    remainingSlots: slots.remainingSlots,
  };
}

export async function validarCupomCheckout(params: {
  kitId: string;
  categoria: CategoriaPedido;
  cupom: string;
}) {
  const regraCatalogo = params.kitId.startsWith('catalogo-lote-')
    ? await loadCatalogLot(prisma, params.kitId)
    : null;
  const kitResolvido = resolverKitPercurso(params.kitId);
  const kit = await prisma.configLote.findFirst({
    where: { id: kitResolvido.kitId, ativo: true },
    include: {
      precos: {
        where: { categoria: params.categoria, ativo: true },
        take: 1,
      },
    },
  });

  if (!kit) throw new Error(`Kit "${params.kitId}" não encontrado ou inativo.`);
  if (kit.precos.length === 0) throw new Error(`Não há preço ativo para a categoria ${params.categoria} neste kit.`);

  const codigoCupom = params.cupom.trim().toUpperCase();
  const cupom = await prisma.cupom.findUnique({ where: { codigo: codigoCupom } });
  const usos = !cupom || cupom.limiteUsos === null ? 0 : await prisma.pedido.count({
    where: { codigoCupom, status: "APROVADO" },
  });
  validarElegibilidadeCupom(cupom, kit.nomeEvento, usos);
  if (!Number.isFinite(cupom.desconto) || cupom.desconto <= 0) {
    throw new Error("Cupom com desconto inválido.");
  }

  const valorIngresso = kit.precos[0].valor;
  const descontoCupom = Math.min(cupom.desconto, valorIngresso);
  const taxaServico = regraCatalogo?.kit.taxaServico ?? obterTaxaServicoKit(kit.id);
  const total = Math.round((valorIngresso - descontoCupom + taxaServico) * 100) / 100;

  return { codigoCupom, valorIngresso, descontoCupom, taxaServico, total };
}

function obterTaxaServicoKit(kitId: string) {
  if (kitId === "desafio-silvetes-2027-etapa-mensal") return 5;
  if (kitId === "km-solidario-2026-lote-unico") return 0;
  return config.checkout.taxaServico;
}

async function obterDescricaoKitComprovante(nomeEvento: string, lote: string) {
  const kitCadastrado = await prisma.configLote.findFirst({
    where: { nomeEvento, lote },
    select: { id: true },
  });

  return formatarKitOuModalidade(lote, Boolean(kitCadastrado));
}

async function buscarKitCheckout(
  tx: Prisma.TransactionClient,
  kitId: string,
  categoria: CategoriaPedido
): Promise<KitCheckout> {
  const kit = await tx.configLote.findFirst({
    where: {
      id: kitId,
      ativo: true,
    },
    include: {
      precos: {
        where: {
          categoria,
          ativo: true,
        },
        take: 1,
      },
    },
  });

  if (!kit || kit.precos.length === 0) {
    throw new Error("kitId inválido ou sem preço ativo para a categoria.");
  }

  return {
    id: kit.id,
    nomeEvento: kit.nomeEvento,
    distancia: "distancia" in kit ? String(kit.distancia) : "1KM",
    lote: kit.lote,
    capacidade: kit.capacidade,
    grupoCapacidade: kit.grupoCapacidade,
    capacidadeGrupo: kit.capacidadeGrupo,
    dataInicio: kit.dataInicio,
    dataFim: kit.dataFim,
    viradaPorData: kit.viradaPorData,
    viradaPorCapacidade: kit.viradaPorCapacidade,
    preco: {
      categoria,
      valor: kit.precos[0].valor,
    },
  };
}

export async function listarStatusLotes(nomeEvento?: string) {
  const agora = Date.now();

  if (!nomeEvento && statusCache && agora < statusCache.expiresAt) {
    return statusCache.data;
  }

  const lotes = await prisma.configLote.findMany({
    where: nomeEvento ? { nomeEvento } : undefined,
    select: {
      id: true,
      nomeEvento: true,
      distancia: true,
      lote: true,
      ativo: true,
      capacidade: true,
      grupoCapacidade: true,
      capacidadeGrupo: true,
      dataInicio: true,
      dataFim: true,
      viradaPorData: true,
      viradaPorCapacidade: true,
      precos: {
        where: { ativo: true },
        orderBy: { categoria: "asc" },
        select: {
          categoria: true,
          valor: true,
        },
      },
    },
    orderBy: [
      { nomeEvento: "asc" },
      { distancia: "asc" },
      { dataInicio: "asc" },
      { lote: "asc" },
    ],
  });

  const dataAtual = new Date(agora);
  const totaisPorLote = await buscarTotaisPedidosPorLote(
    lotes.map((lote) => ({
      nomeEvento: lote.nomeEvento,
      lote: lote.lote,
    }))
  );

  const resultado = lotes.map((loteConfig) => {
    const regraEstatica = encontrarRegraCapacidadeCompartilhada(loteConfig.id);
    const regraCapacidadeCompartilhada = loteConfig.grupoCapacidade && loteConfig.capacidadeGrupo
      ? {
          capacidadeTotal: loteConfig.capacidadeGrupo,
          kitIds: lotes
            .filter((item) => item.grupoCapacidade === loteConfig.grupoCapacidade)
            .map((item) => item.id),
        }
      : regraEstatica;
    const totais = totaisPorLote.get(chaveLote(loteConfig.nomeEvento, loteConfig.lote));
    const vendidos = totais?.vendidos ?? 0;
    const reservados = totais?.reservados ?? 0;

    const totaisCompartilhados = regraCapacidadeCompartilhada
      ? regraCapacidadeCompartilhada.kitIds.reduce(
          (acumulado, kitId) => {
            const kitRelacionado = lotes.find((item) => item.id === kitId);
            if (!kitRelacionado) return acumulado;
            const totalKit = totaisPorLote.get(
              chaveLote(kitRelacionado.nomeEvento, kitRelacionado.lote)
            );
            return {
              vendidos: acumulado.vendidos + (totalKit?.vendidos ?? 0),
              reservados: acumulado.reservados + (totalKit?.reservados ?? 0),
            };
          },
          { vendidos: 0, reservados: 0 }
        )
      : null;

    const capacidadeEfetiva = regraCapacidadeCompartilhada?.capacidadeTotal ?? loteConfig.capacidade;
    const vendidosEfetivos = totaisCompartilhados?.vendidos ?? vendidos;
    const ilimitado = capacidadeEfetiva >= Number.MAX_SAFE_INTEGER;
    const limiteLoteCatalogo = loteConfig.id.startsWith('catalogo-lote-');
    const vagasRestantes = ilimitado ? Number.MAX_SAFE_INTEGER : Math.min(Math.max(0, capacidadeEfetiva - vendidosEfetivos), limiteLoteCatalogo ? Math.max(0, loteConfig.capacidade - vendidos) : Infinity);
    const vagasReservaveis = vagasRestantes;
    const percentualVendido = calcularPercentual(vendidosEfetivos, capacidadeEfetiva);
    const dentroDaJanela = loteDentroDaJanela(
      loteConfig.dataInicio,
      loteConfig.dataFim,
      loteConfig.viradaPorData,
      dataAtual
    );
    const disponivel =
      loteConfig.ativo &&
      dentroDaJanela &&
      (!loteConfig.viradaPorCapacidade || ilimitado || vagasReservaveis > 0) &&
      loteConfig.precos.length > 0;

    return {
      id: loteConfig.id,
      nomeEvento: loteConfig.nomeEvento,
      distancia: loteConfig.distancia,
      lote: loteConfig.lote,
      ativo: loteConfig.ativo,
      disponivel,
      motivoIndisponibilidade: motivoIndisponibilidadeLote({
        ativo: loteConfig.ativo,
        dataInicio: loteConfig.dataInicio,
        dataFim: loteConfig.dataFim,
        viradaPorData: loteConfig.viradaPorData,
        viradaPorCapacidade: loteConfig.viradaPorCapacidade,
        dentroDaJanela,
        vagasReservaveis,
        possuiPrecoAtivo: loteConfig.precos.length > 0,
        agora: dataAtual,
      }),
      capacidade: loteConfig.capacidade,
      vendidos,
      reservados,
      vagasRestantes,
      vagasReservaveis,
      percentualVendido,
      ...(regraCapacidadeCompartilhada
        ? {
            capacidadeTotal: regraCapacidadeCompartilhada.capacidadeTotal,
            vendidosTotal: vendidosEfetivos,
            vagasRestantesTotal: vagasRestantes,
          }
        : {}),
      dataInicio: loteConfig.dataInicio,
      dataFim: loteConfig.dataFim,
      viradaPorData: loteConfig.viradaPorData,
      viradaPorCapacidade: loteConfig.viradaPorCapacidade,
      grupoCapacidade: loteConfig.grupoCapacidade,
      capacidadeGrupo: loteConfig.capacidadeGrupo,
      precos: loteConfig.precos.map((preco) => ({
        categoria: preco.categoria,
        valor: preco.valor,
      })),
    };
  });

  if (!nomeEvento) {
    statusCache = { data: resultado, expiresAt: agora + 5000 };
  }

  return resultado;
}

type RegraCapacidade = {
  nomeEvento: string;
  distancia: string;
  capacidadeTotal: number;
  kitIds: string[];
};

async function buscarRegraCapacidadeDoBanco(tx: Prisma.TransactionClient, kit: KitCheckout): Promise<RegraCapacidade> {
  const kits = await tx.configLote.findMany({
    where: { grupoCapacidade: kit.grupoCapacidade ?? undefined },
    select: { id: true, capacidadeGrupo: true },
  });
  const capacidadeTotal = kit.capacidadeGrupo;
  if (!capacidadeTotal || kits.length === 0 || kits.some((item) => item.capacidadeGrupo !== capacidadeTotal)) {
    throw new Error("Configuração do grupo de capacidade está incompleta.");
  }
  return { nomeEvento: kit.nomeEvento, distancia: normalizarDistancia(kit.distancia), capacidadeTotal, kitIds: kits.map((item) => item.id) };
}

async function validarCapacidadeCompartilhada(
  tx: Prisma.TransactionClient,
  kit: KitCheckout,
  regra: RegraCapacidade
) {
  if (
    kit.nomeEvento !== regra.nomeEvento ||
    normalizarDistancia(kit.distancia) !== regra.distancia ||
    !regra.kitIds.includes(kit.id)
  ) {
    throw new Error("kitId não pertence ao evento ou distância da capacidade compartilhada.");
  }

  const kitsBloqueados = await tx.$queryRaw<Array<{ id: string; lote: string }>>`
    SELECT id, lote
    FROM config_lotes
    WHERE id IN (${Prisma.join(regra.kitIds)})
      AND nome_evento = ${regra.nomeEvento}
      AND UPPER(distancia) = ${regra.distancia}
    FOR UPDATE
  `;

  if (kitsBloqueados.length !== regra.kitIds.length) {
    throw new Error("Configuração dos kits com capacidade compartilhada está incompleta.");
  }

  const ocupacaoTotal = await tx.pedido.count({
    where: {
      nomeEvento: regra.nomeEvento,
      lote: { in: kitsBloqueados.map((item) => item.lote) },
      status: "APROVADO",
    },
  });

  if (ocupacaoTotal >= regra.capacidadeTotal) {
    throw new Error("Vagas esgotadas");
  }

}

async function buscarTotaisPedidosPorLote(
  lotes: Array<{ nomeEvento: string; lote: string }>
): Promise<Map<string, { vendidos: number; reservados: number }>> {
  if (lotes.length === 0) {
    return new Map();
  }

  const eventos = Array.from(new Set(lotes.map((lote) => lote.nomeEvento)));
  const chavesPermitidas = new Set(
    lotes.map((lote) => chaveLote(lote.nomeEvento, lote.lote))
  );
  const totais = await prisma.pedido.groupBy({
    by: ["nomeEvento", "lote", "status"],
    where: {
      nomeEvento: { in: eventos },
      status: { in: ["PENDENTE", "APROVADO"] },
    },
    _count: { _all: true },
  });
  const porLote = new Map<string, { vendidos: number; reservados: number }>();

  for (const total of totais) {
    const key = chaveLote(total.nomeEvento, total.lote);

    if (!chavesPermitidas.has(key)) {
      continue;
    }

    const atual = porLote.get(key) ?? { vendidos: 0, reservados: 0 };
    const quantidade = total._count._all;

    if (total.status === "APROVADO") {
      atual.vendidos += quantidade;
    }

    atual.reservados += quantidade;
    porLote.set(key, atual);
  }

  return porLote;
}

function chaveLote(nomeEvento: string, lote: string): string {
  return `${nomeEvento}\u0000${lote}`;
}

function extrairErroMercadoPago(error: unknown) {
  if (!isRecord(error)) {
    return { message: String(error) };
  }

  const apiResponse = isRecord(error.api_response) ? error.api_response : undefined;
  const response = isRecord(error.response) ? error.response : undefined;
  const headers = extrairHeaders(apiResponse?.headers ?? response?.headers);

  return {
    name: typeof error.name === "string" ? error.name : undefined,
    message: typeof error.message === "string" ? error.message : undefined,
    status: error.status ?? response?.status ?? apiResponse?.status,
    error: error.error,
    cause: error.cause,
    body: response?.data ?? error.body,
    xRequestId: headers["x-request-id"],
    headers,
  };
}

function erroTemporarioMercadoPago(error: unknown) {
  if (!isRecord(error)) return false;

  const status = typeof error.status === "number" ? error.status : undefined;
  if (status !== undefined) return [500, 502, 503, 504].includes(status);

  const causa = isRecord(error.cause) ? error.cause : error;
  const codigo = typeof causa.code === "string" ? causa.code : "";
  const tipo = typeof error.type === "string" ? error.type : "";
  const mensagem = typeof error.message === "string" ? error.message : "";

  return (
    tipo === "request-timeout" ||
    /timeout|timed out|network timeout/i.test(mensagem) ||
    ["ECONNABORTED", "ETIMEDOUT", "ECONNRESET", "ENETUNREACH", "EHOSTUNREACH", "EAI_AGAIN"].includes(codigo)
  );
}

function extrairHeaders(headers: unknown): Record<string, string> {
  if (!headers) {
    return {};
  }

  if (Array.isArray(headers)) {
    return Object.fromEntries(
      headers
        .filter((header): header is [string, string[] | string] => Array.isArray(header))
        .map(([key, value]) => [
          key.toLowerCase(),
          Array.isArray(value) ? value.join(", ") : String(value),
        ])
    );
  }

  if (isRecord(headers)) {
    return Object.fromEntries(
      Object.entries(headers).map(([key, value]) => [key.toLowerCase(), String(value)])
    );
  }

  return {};
}

function calcularPercentual(valor: number, total: number): number {
  if (total <= 0) {
    return 0;
  }

  return Math.min(100, Math.round((valor / total) * 10000) / 100);
}

function motivoIndisponibilidadeLote(params: {
  ativo: boolean;
  dataInicio: Date | null;
  dataFim: Date | null;
  viradaPorData: boolean;
  viradaPorCapacidade: boolean;
  dentroDaJanela: boolean;
  vagasReservaveis: number;
  possuiPrecoAtivo: boolean;
  agora: Date;
}): string | null {
  if (!params.ativo) {
    return "Lote inativo.";
  }

  if (params.viradaPorData && params.dataInicio && params.agora < params.dataInicio) {
    return "Lote ainda não está disponível.";
  }

  if (params.viradaPorData && params.dataFim && params.agora > params.dataFim) {
    return "Lote encerrado.";
  }

  if (params.viradaPorData && !params.dentroDaJanela) {
    return "Lote fora do período de venda.";
  }

  if (params.viradaPorCapacidade && params.vagasReservaveis <= 0) {
    return "Lote esgotado ou com pagamentos em processamento.";
  }

  if (!params.possuiPrecoAtivo) {
    return "Lote sem preço ativo.";
  }

  return null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

export async function processarWebhookPagamento(idPagamentoMp: string) {
  const clientePagamento = monitorarClienteMp(new Payment(mp), 'Payment');
  const pagamentoMp = await clientePagamento.get({ id: idPagamentoMp });
  return sincronizarPagamentoMp(pagamentoMp);
}

async function sincronizarPagamentoMp(pagamentoMp: Awaited<ReturnType<Payment['get']>>) {

  const status = pagamentoMp.status;
  const referenciaExterna = pagamentoMp.external_reference;

  if (!referenciaExterna) {
    throw new Error("Referência externa ausente no pagamento.");
  }

  const pedido = await prisma.pedido.findUnique({
    where: { referenciaExterna },
  });

  if (!pedido) {
    throw new Error(`Pedido não encontrado: ${referenciaExterna}`);
  }

  const statusMapeado = mapearStatus(status ?? "pending");

  if (!pedido.idPreferencia) throw new Error('Pedido sem preferência de pagamento.');
  const preferencia = await monitorarClienteMp(new Preference(mp), 'Preference').get({ preferenceId: pedido.idPreferencia });
  validarPagamentoRecebido(pedido, pagamentoMp, preferencia.collector_id);

  const pedidoSincronizado = await registrarPagamento({
    pedidoId: pedido.id,
    nomeEvento: pedido.nomeEvento,
    idPagamentoMp: String(pagamentoMp.id),
    status: statusMapeado,
    respostaRaw: pagamentoMp as object,
  });

  if (!pedidoSincronizado.pagamentoExcedente && ['refunded', 'charged_back'].includes(status ?? '') && pedidoSincronizado.status === 'CANCELADO' && pedidoSincronizado.idPagamento === String(pagamentoMp.id)) {
    await marcarSolicitacoesPendentesComoProcessadas(pedido.id);
  }

  if (pedidoSincronizado.pagamentoExcedente) await reembolsarPagamentoSemVaga(pagamentoMp);

  console.info('Pagamento sincronizado:', { idPedido: pedido.id, idPagamentoMp: pagamentoMp.id, status: pedidoSincronizado.status, aprovadoEm: pagamentoMp.date_approved });

  return { idPedido: pedido.id, status: pedidoSincronizado.status };
}

export async function processarWebhookPagamentoSimulado(params: {
  idPedido?: string;
  referenciaExterna?: string;
  idPagamentoMp: string;
  statusMp: string;
}) {
  const filtros: Prisma.PedidoWhereInput[] = [];

  if (params.idPedido) {
    filtros.push({ id: params.idPedido });
  }

  if (params.referenciaExterna) {
    filtros.push({ referenciaExterna: params.referenciaExterna });
  }

  if (filtros.length === 0) {
    throw new Error("Informe idPedido ou referenciaExterna para simular webhook.");
  }

  const pedido = await prisma.pedido.findFirst({
    where: { OR: filtros },
  });

  if (!pedido) {
    throw new Error("Pedido não encontrado para simulação de webhook.");
  }

  const statusMapeado = mapearStatus(params.statusMp);
  const respostaRaw = {
    id: params.idPagamentoMp,
    status: params.statusMp,
    external_reference: pedido.referenciaExterna,
    simulated: true,
  };

  const pedidoSincronizado = await registrarPagamento({
    pedidoId: pedido.id,
    nomeEvento: pedido.nomeEvento,
    idPagamentoMp: params.idPagamentoMp,
    status: statusMapeado,
    respostaRaw,
  });

  if (['refunded', 'charged_back'].includes(params.statusMp) && pedidoSincronizado.status === 'CANCELADO' && pedidoSincronizado.idPagamento === params.idPagamentoMp) {
    await marcarSolicitacoesPendentesComoProcessadas(pedido.id);
  }

  return { idPedido: pedido.id, status: pedidoSincronizado.status };
}

async function registrarPagamento(params: {
  pedidoId: string;
  nomeEvento: string;
  idPagamentoMp: string;
  status: "PENDENTE" | "APROVADO" | "REJEITADO" | "CANCELADO";
  respostaRaw: object;
}): Promise<Pedido & { pagamentoExcedente?: boolean }> {
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${params.nomeEvento}))`;

    const pedidoAtual = await tx.pedido.findUniqueOrThrow({ where: { id: params.pedidoId } });
    const pagamentoAnterior = await tx.pagamento.findUnique({ where: { idPagamentoMp: params.idPagamentoMp } });
    if (pagamentoSemVaga(pagamentoAnterior?.respostaRaw)) {
      // Uma decisão de excedente é definitiva, mesmo se uma vaga for liberada depois.
      if (pagamentoAnterior!.status !== 'CANCELADO') await enfileirarPagamento('PAGAMENTO', params.idPagamentoMp, tx);
      return { ...pedidoAtual, pagamentoExcedente: true };
    }
    if (!aceitarAtualizacaoPagamento(pedidoAtual, params.idPagamentoMp, params.status)) {
      return tx.pedido.update({ where: { id: params.pedidoId }, data: { pagamentoVerificadoEm: new Date(), resultadoVerificacaoPagamento: pedidoAtual.status } });
    }
    if (params.status === 'APROVADO' && pedidoAtual.status !== 'APROVADO') {
      const motivo = await verificarVagaParaAprovacao(tx, pedidoAtual);
      if (motivo) {
        const agora = new Date();
        const respostaRaw = { ...params.respostaRaw, controleVagasLocal: { recusado: true, motivo } };
        await tx.pagamento.upsert({
          where: { idPagamentoMp: params.idPagamentoMp },
          update: { status: 'APROVADO', respostaRaw },
          create: { idPagamentoMp: params.idPagamentoMp, idPedido: params.pedidoId, status: 'APROVADO', respostaRaw },
        });
        const cancelado = await tx.pedido.update({ where: { id: params.pedidoId }, data: {
          status: 'CANCELADO', idPagamento: params.idPagamentoMp, numeroPeito: null,
          pagamentoSincronizadoEm: agora, pagamentoVerificadoEm: agora,
          resultadoVerificacaoPagamento: 'SEM_VAGA_REEMBOLSO_PENDENTE',
        } });
        // Reusa a fila durável: falhas no estorno continuam sendo tentadas pelo worker.
        if (!('simulated' in params.respostaRaw && params.respostaRaw.simulated === true)) {
          await enfileirarPagamento('PAGAMENTO', params.idPagamentoMp, tx);
        }
        return { ...cancelado, pagamentoExcedente: true };
      }
    }
    if (params.status === "APROVADO" && pedidoAtual.status !== "APROVADO" && pedidoAtual.codigoCupom) {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${pedidoAtual.codigoCupom}))`;
      const cupom = await tx.cupom.findUnique({ where: { codigo: pedidoAtual.codigoCupom } });
      if (cupom?.limiteUsos !== null && cupom?.limiteUsos !== undefined) {
        const usos = await tx.pedido.count({ where: { codigoCupom: cupom.codigo, status: "APROVADO" } });
        if (usos >= cupom.limiteUsos) {
          throw new Error("Este cupom atingiu o limite de usos antes da confirmação do pagamento.");
        }
      }
    }
    let numeroInscricao = pedidoAtual.numeroInscricao;

    if (params.status === "APROVADO" && !numeroInscricao) {
      const ultimoPedido = await tx.pedido.findFirst({
        where: {
          nomeEvento: params.nomeEvento,
          numeroInscricao: { not: null },
        },
        orderBy: { numeroInscricao: "desc" },
        select: { numeroInscricao: true },
      });
      numeroInscricao = (ultimoPedido?.numeroInscricao ?? 0) + 1;
    }

    const agora = new Date();
    const dataAprovacao = dataAprovacaoPagamento(params.respostaRaw);
    const registrarAprovacao = dataAprovacao && ['APROVADO', 'CANCELADO'].includes(params.status) && (!pedidoAtual.aprovadoEm || dataAprovacao < pedidoAtual.aprovadoEm);
    const pedidoAtualizado = await tx.pedido.update({
      where: { id: params.pedidoId },
      data: {
        status: params.status,
        idPagamento: params.idPagamentoMp,
        pagamentoSincronizadoEm: agora,
        pagamentoVerificadoEm: agora,
        resultadoVerificacaoPagamento: params.status,
        ...(registrarAprovacao ? { aprovadoEm: dataAprovacao } : {}),
        ...(numeroInscricao ? { numeroInscricao } : {}),
        ...(numeroInscricao && (pedidoAtual.modoNumeroPeito ?? 'INSCRICAO') === 'INSCRICAO' ? { numeroPeito: numeroInscricao } : {}),
        ...((params.status === 'CANCELADO' || params.status === 'REJEITADO') && pedidoAtual.modoNumeroPeito === 'ESCOLHA' && !pedidoAtual.kitEntregueEm
          ? { numeroPeito: null, modoNumeroPeito: 'ENTREGA' } : {}),
      },
    });

    await tx.pagamento.upsert({
      where: { idPagamentoMp: params.idPagamentoMp },
      update: { status: params.status, respostaRaw: params.respostaRaw },
      create: {
        idPagamentoMp: params.idPagamentoMp,
        status: params.status,
        respostaRaw: params.respostaRaw,
        idPedido: params.pedidoId,
      },
    });

    if (params.status === 'APROVADO' && pedidoAtual.status !== 'APROVADO') {
      await enfileirarPagamento('COMPROVANTE', params.pedidoId, tx);
    }

    return pedidoAtualizado;
  }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
}

export async function reconciliarPedidoPendente(idPedido: string) {
  const pedido = await prisma.pedido.findUnique({ where: { id: idPedido }, select: {
    nomeEvento: true, status: true, criadoEm: true, referenciaExterna: true, idPreferencia: true,
  } });
  if (!pedido || !pedido.referenciaExterna || !pedido.idPreferencia) return;
  // Uma tarefa persistida antes da aprovação não deve continuar consultando o provedor.
  if (pedido.status !== 'PENDENTE') {
    monitoramento.registrar('fila_ignorada|RECONCILIAR|pedido_finalizado', 0);
    return;
  }
  if (await eventoEncerradoParaPagamento(pedido.nomeEvento)) return;
  const resultado = await verificarPagamentoPedido(idPedido);
  const atual = await prisma.pedido.findUnique({ where: { id: idPedido }, select: { status: true } });
  if (atual?.status === 'PENDENTE') {
    const intervalo = intervaloReconciliacaoPendente(pedido.criadoEm, resultado.resultadoVerificacaoPagamento !== 'NAO_LOCALIZADO');
    if (intervalo !== null) return { repetirEmSegundos: intervalo };
    console.info('Reconciliação automática encerrada por idade; pedido preservado:', { idPedido });
  }
}

export async function conferirPagamentoHistorico(idPedido: string) {
  const pedido = await prisma.pedido.findUnique({ where: { id: idPedido }, select: {
    status: true, criadoEm: true, idPagamento: true, idPreferencia: true, referenciaExterna: true,
    nomeEvento: true, pagamentoVerificadoEm: true, resultadoVerificacaoPagamento: true,
  } });
  // Revalidar na execução: um webhook pode ter atualizado o pedido depois do enfileiramento.
  if (!pedido || !deveConferirHistorico(pedido, Date.now(), configuracaoConferenciaPagamento().intervaloConferenciaMs)
    || await eventoEncerradoParaPagamento(pedido.nomeEvento)) {
    monitoramento.registrar('fila_ignorada|CONFERIR|conferencia_desnecessaria', 0);
    return;
  }
  await verificarPagamentoPedido(idPedido);
}

export async function verificarPagamentoPedido(idPedido: string) {
  const pedido = await prisma.pedido.findUnique({ where: { id: idPedido }, include: { pagamentos: { select: { idPagamentoMp: true, status: true }, orderBy: { criadoEm: 'desc' } } } });
  if (!pedido) throw new Error('Pedido não encontrado.');
  try {
    if (!pedido.referenciaExterna || !pedido.idPreferencia) throw new Error('Pedido sem referência ou preferência de pagamento.');
    const cliente = monitorarClienteMp(new Payment(mp), 'Payment');
    const candidatos: Array<{ id?: string | number; status?: string; external_reference?: string }> = [];
    let pagamentoDireto: Awaited<ReturnType<Payment['get']>> | undefined;
    const idConhecido = pedido.idPagamento ?? pedido.pagamentos?.find(p => p.status === 'APROVADO')?.idPagamentoMp ?? pedido.pagamentos?.[0]?.idPagamentoMp;
    if (idConhecido) {
      try {
        pagamentoDireto = await cliente.get({ id: idConhecido });
        if (pagamentoDireto.external_reference !== pedido.referenciaExterna) throw new Error('Referência do pagamento divergente.');
        candidatos.push(pagamentoDireto);
      }
      catch (error) { if ((error as { status?: number }).status !== 404) throw error; }
    }
    // Uma compra já confirmada deve ser conferida pelo seu próprio pagamento.
    // Uma tentativa não paga cancelada pode ocultar outra tentativa aprovada no histórico antigo.
    const cancelamentoSemPagamento = pedido.status === 'CANCELADO'
      && pagamentoDireto?.status === 'cancelled' && !pagamentoDireto.date_approved;
    if (cancelamentoSemPagamento) {
      for (const historico of pedido.pagamentos ?? []) {
        if (historico.status !== 'APROVADO' || historico.idPagamentoMp === idConhecido) continue;
        try {
          const confirmado = await cliente.get({ id: historico.idPagamentoMp });
          if (confirmado.external_reference !== pedido.referenciaExterna) throw new Error('Referência do pagamento divergente.');
          candidatos.push(confirmado);
        } catch (error) { if ((error as { status?: number }).status !== 404) throw error; }
      }
    }
    if (!candidatos.length || !['APROVADO', 'CANCELADO'].includes(pedido.status)
      || (cancelamentoSemPagamento && !candidatos.some(p => p.status === 'approved'))) {
      let offset = 0;
      while (true) {
        const busca = await cliente.search({ options: { external_reference: pedido.referenciaExterna, sort: 'date_created', criteria: 'desc', limit: 100, offset } });
        const pagina = busca.results ?? [];
        candidatos.push(...pagina.filter(p => p.external_reference === pedido.referenciaExterna));
        offset += pagina.length;
        if (!pagina.length || offset >= (busca.paging?.total ?? offset)) break;
      }
      if (!candidatos.length) {
        const ordens = monitorarClienteMp(new MerchantOrder(mp), 'MerchantOrder');
        let offset = 0;
        while (true) {
          const pagina = await ordens.search({ options: { preference_id: pedido.idPreferencia, limit: 50, offset } });
          for (const ordem of pagina.elements ?? []) {
            if (ordem.preference_id !== pedido.idPreferencia || ordem.external_reference !== pedido.referenciaExterna) continue;
            for (const pagamento of ordem.payments ?? []) {
              if (pagamento.id) candidatos.push(await cliente.get({ id: String(pagamento.id) }));
            }
          }
          const proximo = pagina.next_offset ?? offset + (pagina.elements?.length ?? 0);
          if (proximo <= offset || proximo >= pagina.total) break;
          offset = proximo;
        }
      }
    }
    const correspondentes = candidatos.filter(p => p.external_reference === pedido.referenciaExterna);
    const pagamento = correspondentes.find(p => p.status === 'approved')
      ?? correspondentes.find(p => ['pending', 'in_process', 'authorized'].includes(p.status ?? ''))
      ?? correspondentes[0];
    if (pagamento?.id) {
      const sincronizado = pagamentoDireto && String(pagamentoDireto.id) === String(pagamento.id)
        ? await sincronizarPagamentoMp(pagamentoDireto) : await processarWebhookPagamento(String(pagamento.id));
      return { resultadoVerificacaoPagamento: sincronizado.status };
    }
    await prisma.pedido.updateMany({ where: { id: idPedido, atualizadoEm: pedido.atualizadoEm }, data: { pagamentoVerificadoEm: new Date(), resultadoVerificacaoPagamento: 'NAO_LOCALIZADO' } });
    return { resultadoVerificacaoPagamento: 'NAO_LOCALIZADO' };
  } catch (error) {
    await prisma.pedido.updateMany({ where: { id: idPedido, atualizadoEm: pedido.atualizadoEm }, data: { pagamentoVerificadoEm: new Date(), resultadoVerificacaoPagamento: 'ERRO' } });
    throw error;
  }
}

export async function processarComprovanteConfirmado(idPedido: string) {
  const pedido = await prisma.pedido.findUnique({ where: { id: idPedido } });
  if (!pedido || pedido.status !== 'APROVADO' || !pedido.numeroInscricao) return;
  // Relatórios têm sua própria recuperação periódica e não impedem o comprovante.
  // Verifica virada de lote ao aprovar pagamento
  await verificarLoteENotificar(pedido.nomeEvento, pedido.lote).catch(error => console.error('Erro no relatório de lote:', error));
  if (pedido.comprovanteEnviadoEm || !pedido.email) return;
  const reserva = new Date();
  const reservado = await prisma.pedido.updateMany({
    where: { id: idPedido, comprovanteEnviadoEm: null, OR: [{ comprovanteReservadoEm: null }, { comprovanteReservadoEm: { lt: new Date(Date.now() - 10 * 60_000) } }] },
    data: { comprovanteReservadoEm: reserva },
  });
  if (!reservado.count) throw new Error('Comprovante reservado por outro processamento.');
  try {
    const pagamento = await prisma.pagamento.findFirst({ where: { idPedido, status: 'APROVADO' }, orderBy: { criadoEm: 'asc' } });
    await enviarComprovanteInscricao({
      ...pedido, email: pedido.email, numeroInscricao: pedido.numeroInscricao,
      lote: await obterDescricaoKitComprovante(pedido.nomeEvento, pedido.lote),
      taxaServico: Math.max(0, Math.round((pedido.total - pedido.valorIngresso + pedido.descontoCupom) * 100) / 100),
      confirmadoEm: pagamento?.criadoEm ?? pedido.criadoEm,
    });
    await prisma.pedido.updateMany({ where: { id: idPedido, comprovanteReservadoEm: reserva }, data: { comprovanteEnviadoEm: new Date(), comprovanteReservadoEm: null } });
  } catch (error) {
    await prisma.pedido.updateMany({ where: { id: idPedido, comprovanteReservadoEm: reserva }, data: { comprovanteReservadoEm: null } });
    throw error;
  }
}

async function executarTransacaoComTentativa<T>(operacao: () => Promise<T>): Promise<T> {
  for (let tentativa = 1; tentativa <= MAX_TENTATIVAS_TRANSACAO; tentativa++) {
    try {
      return await operacao();
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002' && String(error.meta?.target).includes('numero_peito')) {
        throw new CatalogError('Número de peito indisponível. Escolha outro.', 409);
      }
      const conflitoTransitorio =
        error instanceof Prisma.PrismaClientKnownRequestError &&
        (error.code === "P2034" ||
          (error.code === "P2002" &&
            Array.isArray(error.meta?.target) &&
            error.meta.target.includes("codigo_pedido")));
      if (!conflitoTransitorio || tentativa === MAX_TENTATIVAS_TRANSACAO) throw error;

      const esperaMs = 75 * tentativa + Math.floor(Math.random() * 75);
      await new Promise((resolve) => setTimeout(resolve, esperaMs));
    }
  }

  throw new Error("Não foi possível concluir a transação.");
}

async function inicioEventoReembolso(nomeEvento: string, db: Pick<Prisma.TransactionClient, '$queryRaw'> = prisma) {
  const nome = nomeEvento.normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase();
  if (nome === 'km solidario') return new Date('2026-12-17T00:00:00-03:00');
  const eventos = await db.$queryRaw<Array<{ config: { data?: string; hora?: string; modalidade?: string } | null }>>`
    SELECT COALESCE(publicado, ultima_publicacao) AS config FROM catalogo_eventos
    WHERE lower(nome) = lower(${nomeEvento.trim()})
  `;
  const config = eventos[0]?.config;
  if (!config?.data || config.modalidade === 'VIRTUAL') return null;
  const inicio = new Date(`${config.data}T${config.hora || '00:00'}:00-03:00`);
  if (!Number.isFinite(inicio.getTime())) throw new Error('Reembolso indisponível: data do evento inválida.');
  return inicio;
}

export async function consultarPedidosPorCpf(cpf: string, email: string) {
  const cpfsPossiveis = gerarVariacoesCpf(cpf);
  const emailNormalizado = normalizarEmailCliente(email);

  if (cpfsPossiveis.length === 0) {
    throw new Error("CPF inválido.");
  }

  if (!emailNormalizado) {
    throw new Error("Informe um e-mail válido.");
  }

  const pedidos = await prisma.pedido.findMany({
    where: {
      cpf: { in: cpfsPossiveis },
      email: { equals: emailNormalizado, mode: "insensitive" },
      status: { in: ["APROVADO", "PENDENTE", "CANCELADO", "REJEITADO"] },
    },
    orderBy: { criadoEm: "desc" },
    select: {
      id: true,
      codigoPedido: true,
      status: true,
      cpf: true,
      contato: true,
      email: true,
      nomeEvento: true,
      lote: true,
      distancia: true,
      total: true,
      criadoEm: true,
      kitEntregueEm: true,
      nomePessoa: true,
      pagamentos: {
        orderBy: { criadoEm: "desc" },
        take: 1,
        select: { respostaRaw: true },
      },
    },
  });

  for (const pedido of pedidos.filter(p => p.status === 'PENDENTE').slice(0, 10)) {
    await solicitarReconciliacao(pedido.id, pedido.nomeEvento);
  }

  const inicios = new Map(await Promise.all([...new Set(pedidos.map(p => p.nomeEvento))]
    .map(async nome => [nome, await inicioEventoReembolso(nome)] as const)));

  return pedidos
    .filter((pedido) => credenciaisClienteCorrespondem(pedido, cpf, emailNormalizado))
    .map((pedido) => {
      const infoReembolso = calcularInfoReembolso({
        status: pedido.status,
        criadoEm: pedido.criadoEm,
        nomeEvento: pedido.nomeEvento,
        kitEntregueEm: pedido.kitEntregueEm,
        inicioEvento: inicios.get(pedido.nomeEvento),
      });

      return {
        idPedido: pedido.id,
        codigoPedido: pedido.codigoPedido,
        status: pedido.status,
        nomeEvento: pedido.nomeEvento,
        lote: pedido.lote,
        distancia: pedido.distancia,
        total: pedido.total,
        criadoEm: pedido.criadoEm,
        dataCompra: infoReembolso.dataCompra,
        emailContato: pedido.email ?? extrairEmailContato(pedido.contato, pedido.pagamentos[0]?.respostaRaw),
        prazoReembolsoDias: infoReembolso.prazoReembolsoDias,
        dataLimiteReembolso: infoReembolso.dataLimiteReembolso,
        eventoComDataAlterada: infoReembolso.eventoComDataAlterada,
        nomePessoa: mascararNome(pedido.nomePessoa),
        permiteSolicitarReembolso: infoReembolso.permiteSolicitarReembolso,
        motivoIndisponibilidadeReembolso: infoReembolso.motivoIndisponibilidadeReembolso,
      };
    });
}

export async function gerarComprovantePedidoCliente(params: {
  idPedido: string;
  cpf: string;
  email: string;
}) {
  const cpfsPossiveis = gerarVariacoesCpf(params.cpf);
  const emailNormalizado = normalizarEmailCliente(params.email);

  if (cpfsPossiveis.length === 0) throw new Error("CPF inválido.");
  if (!emailNormalizado) throw new Error("Informe um e-mail válido.");

  const pedido = await prisma.pedido.findFirst({
    where: {
      id: params.idPedido,
      cpf: { in: cpfsPossiveis },
      email: { equals: emailNormalizado, mode: "insensitive" },
    },
  });

  if (!pedido || !credenciaisClienteCorrespondem(pedido, params.cpf, emailNormalizado)) {
    throw new Error("Pedido não encontrado para o CPF e e-mail informados.");
  }
  return gerarComprovantePedido(pedido);
}

export async function gerarComprovantePedidoAdmin(idPedido: string) {
  const pedido = await prisma.pedido.findUnique({ where: { id: idPedido } });
  if (!pedido) throw new Error("Pedido não encontrado.");
  return gerarComprovantePedido(pedido);
}

async function gerarComprovantePedido(pedido: Pedido) {
  if (pedido.status !== "APROVADO") {
    throw new Error("O comprovante fica disponível após a confirmação do pagamento.");
  }
  if (!pedido.numeroInscricao) {
    throw new Error("A inscrição ainda está sendo confirmada. Tente novamente em instantes.");
  }

  const taxaServico = Math.max(
    0,
    Math.round((pedido.total - pedido.valorIngresso + pedido.descontoCupom) * 100) / 100
  );
  const pagamentoConfirmado = await prisma.pagamento.findFirst({
    where: { idPedido: pedido.id, status: "APROVADO" },
    orderBy: { criadoEm: "asc" },
    select: { criadoEm: true },
  });
  const pdf = await gerarPDFComprovante({
    numeroInscricao: pedido.numeroInscricao,
    numeroPeito: pedido.numeroPeito, modoNumeroPeito: pedido.modoNumeroPeito,
    codigoPedido: pedido.codigoPedido,
    nomePessoa: pedido.nomePessoa,
    numeroCamisa: pedido.numeroCamisa, nomeNaCamisa: pedido.nomeNaCamisa,
    corCamisa: pedido.corCamisa, equipe: pedido.equipe,
    nomeEvento: pedido.nomeEvento,
    distancia: pedido.distancia,
    lote: await obterDescricaoKitComprovante(pedido.nomeEvento, pedido.lote),
    categoria: pedido.categoria,
    valorIngresso: pedido.valorIngresso,
    descontoCupom: pedido.descontoCupom,
    codigoCupom: pedido.codigoCupom,
    taxaServico,
    total: pedido.total,
    confirmadoEm: pagamentoConfirmado?.criadoEm ?? pedido.criadoEm,
  });

  return { pdf, numeroInscricao: pedido.numeroInscricao };
}

export async function solicitarReembolsoPedido(params: {
  idPedido: string;
  cpf: string;
  emailContato: string;
  observacao?: string;
}) {
  const cpfsPossiveis = gerarVariacoesCpf(params.cpf);
  const emailNormalizado = normalizarEmailCliente(params.emailContato);

  if (cpfsPossiveis.length === 0) {
    throw new Error("CPF inválido.");
  }

  if (!emailNormalizado) {
    throw new Error("Informe um e-mail válido para contato.");
  }

  const pedido = await prisma.pedido.findFirst({
    where: {
      id: params.idPedido,
      cpf: { in: cpfsPossiveis },
      email: { equals: emailNormalizado, mode: "insensitive" },
    },
    include: { pagamentos: true },
  });

  if (!pedido || !credenciaisClienteCorrespondem(pedido, params.cpf, emailNormalizado)) {
    throw new Error("Pedido não encontrado para o CPF e e-mail informados.");
  }

  if (pedido.status !== "APROVADO") {
    throw new Error(
      "Compra não foi efetuada ou ainda não foi aprovada. Por isso, não será possível solicitar reembolso."
    );
  }

  const infoReembolso = calcularInfoReembolso({
    status: pedido.status,
    criadoEm: pedido.criadoEm,
    nomeEvento: pedido.nomeEvento,
    kitEntregueEm: pedido.kitEntregueEm,
    inicioEvento: await inicioEventoReembolso(pedido.nomeEvento),
  });

  if (!infoReembolso.permiteSolicitarReembolso) {
    throw new Error(
      infoReembolso.motivoIndisponibilidadeReembolso
        ?? "Pedido fora do prazo permitido para reembolso."
    );
  }

  const [solicitacao] = await prisma.$queryRaw<SolicitacaoReembolsoRaw[]>`
    INSERT INTO solicitacoes_reembolso (
      id,
      id_pedido,
      cpf,
      email_contato,
      observacao,
      status
    )
    VALUES (
      ${uuid()},
      ${pedido.id},
      ${params.cpf},
      ${emailNormalizado},
      ${params.observacao ?? null},
      'PENDENTE'
    )
    ON CONFLICT (id_pedido) WHERE status = 'PENDENTE'
    DO UPDATE SET
      cpf = EXCLUDED.cpf,
      email_contato = EXCLUDED.email_contato,
      observacao = EXCLUDED.observacao,
      atualizado_em = CURRENT_TIMESTAMP
    RETURNING id, id_pedido, status, email_contato, observacao, criado_em, atualizado_em
  `;

  const reembolso = await reembolsarPedido({
    idPedido: pedido.id,
  });

  return {
    ok: true,
    idPedido: pedido.id,
    idSolicitacao: solicitacao.id,
    statusSolicitacao: "PROCESSADO",
    emailContato: emailNormalizado,
    reembolso,
    mensagem: "Reembolso processado com sucesso.",
  };
}

export async function listarSolicitacoesReembolso(status = "PENDENTE") {
  const solicitacoes = await prisma.$queryRaw<SolicitacaoReembolsoListagemRaw[]>`
    SELECT
      sr.id,
      sr.id_pedido,
      sr.status,
      sr.email_contato,
      sr.observacao,
      sr.criado_em,
      sr.atualizado_em,
      p.codigo_pedido,
      p.nome_evento,
      p.lote,
      p.distancia,
      p.total,
      p.nome_pessoa,
      p.cpf AS cpf_pedido,
      p.contato
    FROM solicitacoes_reembolso sr
    INNER JOIN pedidos p ON p.id = sr.id_pedido
    WHERE sr.status = ${status}
    ORDER BY sr.criado_em DESC
  `;

  return solicitacoes.map((solicitacao) => ({
    idSolicitacao: solicitacao.id,
    idPedido: solicitacao.id_pedido,
    codigoPedido: solicitacao.codigo_pedido,
    statusSolicitacao: solicitacao.status,
    emailContato: solicitacao.email_contato,
    observacao: solicitacao.observacao,
    criadoEm: solicitacao.criado_em,
    atualizadoEm: solicitacao.atualizado_em,
    pedido: {
      nomeEvento: solicitacao.nome_evento,
      lote: solicitacao.lote,
      distancia: solicitacao.distancia,
      total: solicitacao.total,
      nomePessoa: solicitacao.nome_pessoa,
      cpf: solicitacao.cpf_pedido,
      contato: solicitacao.contato,
    },
  }));
}

export async function atualizarStatusSolicitacaoReembolso(params: {
  idSolicitacao: string;
  status: string;
}) {
  const status = normalizarStatusSolicitacao(params.status);

  if (!status) {
    throw new Error("Status de solicitação inválido.");
  }

  const [solicitacao] = await prisma.$queryRaw<SolicitacaoReembolsoRaw[]>`
    UPDATE solicitacoes_reembolso
    SET
      status = ${status},
      atualizado_em = CURRENT_TIMESTAMP
    WHERE id = ${params.idSolicitacao}
    RETURNING id, id_pedido, status, email_contato, observacao, criado_em, atualizado_em
  `;

  if (!solicitacao) {
    throw new Error("Solicitação de reembolso não encontrada.");
  }

  return {
    idSolicitacao: solicitacao.id,
    idPedido: solicitacao.id_pedido,
    statusSolicitacao: solicitacao.status,
    emailContato: solicitacao.email_contato,
    observacao: solicitacao.observacao,
    criadoEm: solicitacao.criado_em,
    atualizadoEm: solicitacao.atualizado_em,
  };
}

export async function reembolsarPedido(params: {
  idPedido: string;
  amount?: number;
  ignorarPrazo?: boolean;
}) {
  return prisma.$transaction(async tx => {
    // Impede entrega do kit e dois estornos concorrentes enquanto o pedido é conferido.
    await tx.$queryRaw`SELECT id FROM pedidos WHERE id = ${params.idPedido} FOR UPDATE`;
    const pedido = await tx.pedido.findUnique({
      where: { id: params.idPedido },
      include: { pagamentos: true },
    });

    if (!pedido) {
      throw new Error("Pedido não encontrado.");
    }

    if (pedido.status !== "APROVADO") {
      throw new Error("Apenas pedidos aprovados podem ser reembolsados.");
    }

    const infoReembolso = calcularInfoReembolso({
      status: pedido.status,
      criadoEm: pedido.criadoEm,
      nomeEvento: pedido.nomeEvento,
      kitEntregueEm: pedido.kitEntregueEm,
      inicioEvento: await inicioEventoReembolso(pedido.nomeEvento, tx),
    });

    if (infoReembolso.motivoIndisponibilidadeReembolso?.startsWith('Reembolso indisponível:') ||
        (!params.ignorarPrazo && !infoReembolso.permiteSolicitarReembolso)) {
      throw new Error(
        infoReembolso.motivoIndisponibilidadeReembolso ??
          "Pedido fora do prazo permitido para reembolso."
      );
    }

    const idPagamentoMp =
      pedido.idPagamento ?? pedido.pagamentos.at(-1)?.idPagamentoMp;

    if (!idPagamentoMp) {
      throw new Error("Pedido não possui pagamento confirmado para reembolso.");
    }

    if (params.amount !== undefined) {
      if (!Number.isFinite(params.amount) || params.amount <= 0) {
        throw new Error("Valor de reembolso inválido.");
      }

      if (params.amount !== pedido.total) {
        throw new Error("Esta API permite apenas reembolso total do pedido.");
      }
    }

    const clienteReembolso = monitorarClienteMp(new PaymentRefund(mp), 'PaymentRefund');
    const reembolso = await clienteReembolso.create({
      payment_id: idPagamentoMp,
      body: params.amount ? { amount: params.amount } : undefined,
    });

    if (reembolso.status !== "approved") {
      throw new Error(`Reembolso não aprovado pelo Mercado Pago: ${reembolso.status ?? "sem status"}.`);
    }

    await tx.pedido.update({
      where: { id: pedido.id },
      data: { status: "CANCELADO", ...(pedido.modoNumeroPeito === 'ESCOLHA' && !pedido.kitEntregueEm ? { numeroPeito: null, modoNumeroPeito: 'ENTREGA' } : {}) },
    });
    await tx.pagamento.upsert({
      where: { idPagamentoMp },
      update: {
        status: "CANCELADO",
        respostaRaw: {
          ...(pedido.pagamentos.at(-1)?.respostaRaw as object | null),
          refund: reembolso as object,
        },
      },
      create: {
        idPagamentoMp,
        status: "CANCELADO",
        respostaRaw: { refund: reembolso as object },
        idPedido: pedido.id,
      },
    });

    await marcarSolicitacoesPendentesComoProcessadas(pedido.id, tx);

    return {
      idPedido: pedido.id,
      status: "CANCELADO",
      idReembolso: reembolso.id,
      valorReembolsado: reembolso.amount,
    };
  }, { timeout: 30_000 });
}

export async function cancelarPagamentoPendente(params: {
  idPedido: string;
}) {
  const pedido = await prisma.pedido.findUnique({
    where: { id: params.idPedido },
    include: { pagamentos: true },
  });

  if (!pedido) {
    throw new Error("Pedido não encontrado.");
  }

  if (pedido.status !== "PENDENTE") {
    throw new Error("Apenas pedidos pendentes podem ser cancelados. Pedidos aprovados devem seguir o fluxo de reembolso.");
  }

  const idPagamentoMp =
    pedido.idPagamento ?? pedido.pagamentos.at(-1)?.idPagamentoMp;

  if (!idPagamentoMp) {
    throw new Error("Pedido não possui pagamento pendente para cancelamento.");
  }

  const clientePagamento = monitorarClienteMp(new Payment(mp), 'Payment');
  const pagamentoMp = await clientePagamento.get({ id: idPagamentoMp });
  const statusMp = pagamentoMp.status ?? "";

  if (!["pending", "in_process"].includes(statusMp)) {
    throw new Error(`Pagamento não pode ser cancelado no status atual do Mercado Pago: ${statusMp || "sem status"}.`);
  }

  const pagamentoCancelado = await clientePagamento.cancel({ id: idPagamentoMp });
  const statusMapeado = mapearStatus(pagamentoCancelado.status ?? "cancelled");

  await prisma.$transaction([
    prisma.pedido.update({
      where: { id: pedido.id },
      data: { status: statusMapeado },
    }),
    prisma.pagamento.upsert({
      where: { idPagamentoMp },
      update: {
        status: statusMapeado,
        respostaRaw: pagamentoCancelado as object,
      },
      create: {
        idPagamentoMp,
        status: statusMapeado,
        respostaRaw: pagamentoCancelado as object,
        idPedido: pedido.id,
      },
    }),
  ]);

  return {
    idPedido: pedido.id,
    status: statusMapeado,
    idPagamentoMp,
    statusMercadoPago: pagamentoCancelado.status,
    statusDetalheMercadoPago: pagamentoCancelado.status_detail,
  };
}

async function marcarSolicitacoesPendentesComoProcessadas(idPedido: string, db: Pick<Prisma.TransactionClient, '$executeRaw'> = prisma) {
  await db.$executeRaw`
    UPDATE solicitacoes_reembolso
    SET
      status = 'PROCESSADO',
      atualizado_em = CURRENT_TIMESTAMP
    WHERE id_pedido = ${idPedido}
      AND status = 'PENDENTE'
  `;
}

function normalizarStatusSolicitacao(status: string): string | null {
  const statusNormalizado = status.trim().toUpperCase();
  const permitidos = new Set(["PENDENTE", "PROCESSADO", "REJEITADO"]);

  return permitidos.has(statusNormalizado) ? statusNormalizado : null;
}

function emailValido(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
}

function extrairEmailContato(contato: string, respostaRaw?: Prisma.JsonValue): string | null {
  if (emailValido(contato)) {
    return contato;
  }

  const emailPagamento = buscarEmailEmObjeto(respostaRaw);

  return emailPagamento && emailValido(emailPagamento) ? emailPagamento : null;
}

function buscarEmailEmObjeto(valor: Prisma.JsonValue | undefined): string | null {
  if (!valor || typeof valor !== "object") {
    return null;
  }

  if (Array.isArray(valor)) {
    for (const item of valor) {
      const email = buscarEmailEmObjeto(item);
      if (email) {
        return email;
      }
    }

    return null;
  }

  const objeto = valor as Record<string, Prisma.JsonValue>;
  const emailDireto = objeto.email;

  if (typeof emailDireto === "string") {
    return emailDireto;
  }

  for (const chave of ["payer", "cardholder", "additional_info"]) {
    const email = buscarEmailEmObjeto(objeto[chave]);
    if (email) {
      return email;
    }
  }

  return null;
}

function mascararNome(nome: string): string {
  const partes = nome.trim().split(/\s+/);

  if (partes.length === 0 || !partes[0]) {
    return "";
  }

  return partes.length === 1 ? partes[0] : `${partes[0]} ${partes.at(-1)?.[0] ?? ""}.`;
}

function mapearStatus(statusMp: string): "PENDENTE" | "APROVADO" | "REJEITADO" | "CANCELADO" {
  const mapa: Record<string, "PENDENTE" | "APROVADO" | "REJEITADO" | "CANCELADO"> = {
    approved: "APROVADO",
    rejected: "REJEITADO",
    pending: "PENDENTE",
    cancelled: "CANCELADO",
    in_process: "PENDENTE",
    in_mediation: "PENDENTE",
    authorized: "PENDENTE",
    refunded: "CANCELADO",
    charged_back: "CANCELADO",
  };

  return mapa[statusMp] ?? "PENDENTE";
}
