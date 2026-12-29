import { ajustesEvento } from "./teamRules.js";
import { resumirEquipes } from "./teamSummary.js";
import { prisma } from "../config/db.js";
import { obterDataPagamento } from "./paymentSyncRules.js";

export async function gerarExcelKits(nomeEvento: string): Promise<Buffer> {
  const pedidos = await prisma.pedido.findMany({
    where: { nomeEvento, status: "APROVADO" },
    include: { itens: true, pagamentos: { where: { status: 'APROVADO' }, orderBy: { criadoEm: 'asc' }, take: 1, select: { status: true, criadoEm: true } } },
    orderBy: [{ lote: "asc" }, { nomePessoa: "asc" }],
  });

  if (pedidos.length === 0) {
    throw new Error("Nenhum pedido aprovado encontrado para este evento.");
  }

  const cabecalhos = [
    "Nº inscrição", "Nome completo", "CPF", "E-mail", "Contato", "Equipe",
    "Evento", "Distância", "Kit/lote", "Categoria", "Tamanho da camisa",
    "Cor da camisa", "Itens", "Valor da inscrição", "Total pago", "Pedido criado em", "Pagamento aprovado em", "Data do pagamento estimada", "Número de peito", "Equipe agrupada",
  ];
  const linhas = pedidos.map((pedido) => [
    pedido.numeroInscricao ?? "",
    pedido.nomePessoa,
    formatarCPF(pedido.cpf),
    pedido.email ?? "",
    pedido.contato,
    pedido.equipe || "",
    pedido.nomeEvento,
    pedido.distancia,
    pedido.lote,
    pedido.categoria,
    limparProdutoAusente(pedido.numeroCamisa, ["sem tamanho"]),
    limparProdutoAusente(pedido.corCamisa, ["sem cor"]),
    pedido.itens.map((item) => `${item.titulo} (${item.quantidade}x)`).join("; "),
    pedido.valorIngresso,
    pedido.total,
    pedido.criadoEm.toISOString(),
    obterDataPagamento(pedido, pedido.pagamentos).dataPagamento?.toISOString() ?? '',
    obterDataPagamento(pedido, pedido.pagamentos).dataPagamentoEstimada ? 'Sim' : 'Não',
    pedido.numeroPeito ?? (pedido.modoNumeroPeito === 'INSCRICAO' ? pedido.numeroInscricao ?? '' : ''),
  ]);

  return montarExcel(nomeEvento, pedidos, { cabecalhos, linhas }, await ajustesEvento(nomeEvento));
}

type Valor = string | number | null | undefined;

export function aba(nome: string, titulos: string[], linhas: Valor[][], larguras: number[] = []) {
  return `<Worksheet ss:Name="${nome}">
  <Table>
   ${larguras.map(l => `<Column ss:Width="${l}"/>`).join("")}
   <Row>${titulos.map(t => celula(t, "String", "Header")).join("")}</Row>
   ${linhas.map(linha => `<Row>${linha.map((valor, i) =>
     celula(valor, typeof valor === "number" ? "Number" : "String",
       nome === "Participantes" && (i === 13 || i === 14) ? "Currency" : undefined)
   ).join("")}</Row>`).join("\n")}
  </Table>
  <AutoFilter xmlns="urn:schemas-microsoft-com:office:excel" x:Range="R1C1:R${linhas.length + 1}C${titulos.length}"/>
 </Worksheet>`;
}

export function montarExcel(
  evento: string,
  pedidos: { equipe: string; distancia: string; kitEntregueEm?: Date | null }[],
  participantes?: { cabecalhos: string[]; linhas: Valor[][] },
  ajustes = new Map<string, string>(),
) {
  if (!pedidos.length) throw new Error("Nenhum pedido aprovado encontrado para este evento.");
  const { grupos, equipeDe } = resumirEquipes(pedidos, ajustes);
  const abas = [];
  if (participantes) {
    participantes.linhas.forEach((linha, i) => linha.push(equipeDe(pedidos[i].equipe)));
    abas.push(aba("Participantes", participantes.cabecalhos, participantes.linhas));
  }
  abas.push(aba("Resumo por equipe", ["Evento", "Assessoria / Equipe", "Inscritos", "Inscrições aprovadas por equipe", "Por distância", "Grafias", "Retirados", "Pendentes"],
    grupos.map(g => [evento, g.nome, g.total,
      g.chave ? "█".repeat(Math.max(1, Math.round(25 * g.total / grupos[0].total))) : "",
      [...g.distancias].sort(([a], [b]) => a.localeCompare(b, "pt-BR", { numeric: true }))
        .map(([d, n]) => `${d}: ${n}`).join(" | "), g.grafias.size, g.retirados, g.total - g.retirados]),
    [180, 190, 75, 250, 220, 65, 75, 75]));
  abas.push(aba("Grafias", ["Equipe agrupada", "Grafia informada", "Inscrições aprovadas"],
    grupos.flatMap(g => [...g.grafias].sort(([a], [b]) => a.localeCompare(b, "pt-BR"))
      .map(([nome, n]) => [g.nome, nome || "(em branco)", n])),
    [200, 200, 125]));

  return planilha(abas);
}

export function planilha(abas: string[]) {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<?mso-application progid="Excel.Sheet"?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet"
 xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet"
 xmlns:x="urn:schemas-microsoft-com:office:excel">
 <Styles>
  <Style ss:ID="Header"><Font ss:Bold="1" ss:Color="#FFFFFF"/><Interior ss:Color="#16446F" ss:Pattern="Solid"/></Style>
  <Style ss:ID="Currency"><NumberFormat ss:Format="&quot;R$&quot; #,##0.00"/></Style>
 </Styles>
 ${abas.join("\n")}
</Workbook>`;

  return Buffer.from(xml, "utf8");
}

function celula(valor: unknown, tipo: "String" | "Number", estilo?: string) {
  const style = estilo ? ` ss:StyleID="${estilo}"` : "";
  return `<Cell${style}><Data ss:Type="${tipo}">${escaparXml(String(valor ?? ""))}</Data></Cell>`;
}

function escaparXml(valor: string) {
  return valor.replace(/&/g, "&amp;").replace(/</g, "&lt;")
    .replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
}

function formatarCPF(cpf: string) {
  const numeros = cpf.replace(/\D/g, "");
  return numeros.replace(/(\d{3})(\d{3})(\d{3})(\d{2})/, "$1.$2.$3-$4");
}

function limparProdutoAusente(valor: unknown, marcadoresEspecificos: string[]) {
  if (typeof valor !== "string" || !valor.trim()) return "";
  const texto = valor.trim();
  const marcador = texto.toLocaleLowerCase("pt-BR");
  const ausentes = [
    "null", "undefined", "empty", "não informado", "nao informado", "n/a", "-", "—",
    ...marcadoresEspecificos,
  ];
  return ausentes.includes(marcador) ? "" : texto;
}
