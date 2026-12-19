const PRAZO_REEMBOLSO_PADRAO_DIAS = 7;
const PRAZO_REEMBOLSO_EVENTO_ALTERADO_DIAS = 30;
const UM_DIA_MS = 24 * 60 * 60 * 1000;

export interface RefundInfo {
  dataCompra: Date;
  prazoReembolsoDias: number;
  dataLimiteReembolso: Date;
  eventoComDataAlterada: boolean;
  permiteSolicitarReembolso: boolean;
  motivoIndisponibilidadeReembolso: string | null;
}

export function calcularInfoReembolso(params: {
  status: string;
  criadoEm: Date;
  nomeEvento: string;
  kitEntregueEm?: Date | null;
  inicioEvento?: Date | null;
  agora?: Date;
}): RefundInfo {
  const dataCompra = params.criadoEm;
  const eventoComDataAlterada = eventoTemDataAlterada(params.nomeEvento);
  const prazoReembolsoDias = eventoComDataAlterada
    ? PRAZO_REEMBOLSO_EVENTO_ALTERADO_DIAS
    : PRAZO_REEMBOLSO_PADRAO_DIAS;
  const limitePrazo = adicionarDias(dataCompra, prazoReembolsoDias);
  // A KM Solidário encerra reembolsos no início do dia 17, em Brasília.
  const inicioEvento = normalizarTexto(params.nomeEvento) === "km solidario"
    ? new Date("2026-12-17T00:00:00-03:00")
    : params.inicioEvento;
  const dataLimiteReembolso = inicioEvento && inicioEvento < limitePrazo ? inicioEvento : limitePrazo;
  const agora = params.agora ?? new Date();
  const pedidoAprovado = params.status === "APROVADO";
  const dentroDoPrazo = agora.getTime() <= limitePrazo.getTime();
  const motivoBloqueio = params.kitEntregueEm
    ? "Reembolso indisponível: o kit já foi retirado."
    : inicioEvento && agora >= inicioEvento
      ? "Reembolso indisponível: o prazo encerrou com o início do evento."
      : null;

  return {
    dataCompra,
    prazoReembolsoDias,
    dataLimiteReembolso,
    eventoComDataAlterada,
    permiteSolicitarReembolso: pedidoAprovado && dentroDoPrazo && !motivoBloqueio,
    motivoIndisponibilidadeReembolso: motivoBloqueio ?? definirMotivoIndisponibilidade({
      pedidoAprovado,
      dentroDoPrazo,
      eventoComDataAlterada,
    }),
  };
}

export function eventoTemDataAlterada(nomeEvento: string): boolean {
  const eventosAlterados = (process.env.EVENTOS_COM_DATA_ALTERADA ?? "")
    .split(",")
    .map((evento) => normalizarTexto(evento))
    .filter(Boolean);

  return eventosAlterados.includes(normalizarTexto(nomeEvento));
}

function adicionarDias(data: Date, dias: number): Date {
  return new Date(data.getTime() + dias * UM_DIA_MS);
}

function definirMotivoIndisponibilidade(params: {
  pedidoAprovado: boolean;
  dentroDoPrazo: boolean;
  eventoComDataAlterada: boolean;
}): string | null {
  if (!params.pedidoAprovado) {
    return "Pedido ainda nao esta aprovado para reembolso.";
  }

  if (!params.dentroDoPrazo) {
    const prazo = params.eventoComDataAlterada
      ? PRAZO_REEMBOLSO_EVENTO_ALTERADO_DIAS
      : PRAZO_REEMBOLSO_PADRAO_DIAS;

    return `Prazo de ${prazo} dias para solicitar reembolso expirado.`;
  }

  return null;
}

function normalizarTexto(texto: string): string {
  return texto
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim()
    .toLowerCase();
}
