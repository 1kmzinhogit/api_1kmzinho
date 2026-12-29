import { ajustesEvento } from "../services/teamRules.js";
import { resumirEquipes } from "../services/teamSummary.js";
import { listaEquipe } from "../services/teamRoster.js";
import { type Request, type Response } from "express";
import {
  buscarParticipantesRelatorio,
  gerarPDFKitIndividual,
  gerarPDFKits,
  gerarPDFKitsPorLote,
} from "../services/pdfService.js";
import { gerarExcelKits, montarExcel } from "../services/excelService.js";
import { gerarPDFEquipes } from "../services/teamSummaryPdf.js";
import { prisma } from "../config/db.js";

export async function relatorioPorEvento(req: Request, res: Response) {
  try {
    const { nomeEvento } = req.params;

    if (!nomeEvento) {
      return res.status(400).json({ erro: "Nome do evento é obrigatório." });
    }

    const nomeDecodificado = decodeURIComponent(String(nomeEvento));
    const pdfBuffer = await gerarPDFKits(nomeDecodificado);

    res.setHeader("Content-Type", "application/pdf");
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="kits-${nomeEvento}.pdf"`
    );

    return res.send(pdfBuffer);
  } catch (error: unknown) {
    console.error("Erro ao gerar PDF:", error);

    if (error instanceof Error && error.message.includes("Nenhum pedido aprovado")) {
      return res.status(404).json({ erro: error.message });
    }

    return res.status(500).json({ erro: "Erro ao gerar relatório." });
  }
}

export async function relatorioPorLote(req: Request, res: Response) {
  try {
    const { nomeEvento, lote } = req.params;

    if (!nomeEvento || !lote) {
      return res.status(400).json({ erro: "Nome do evento e lote são obrigatórios." });
    }

    const pdfBuffer = await gerarPDFKitsPorLote(
      decodeURIComponent(String(nomeEvento)),
      decodeURIComponent(String(lote))
    );

    res.setHeader("Content-Type", "application/pdf");
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="kits-${nomeEvento}-${lote}.pdf"`
    );

    return res.send(pdfBuffer);
  } catch (error: unknown) {
    console.error("Erro ao gerar PDF por lote:", error);

    if (error instanceof Error && error.message.includes("Nenhum pedido aprovado")) {
      return res.status(404).json({ erro: error.message });
    }

    return res.status(500).json({ erro: "Erro ao gerar relatório." });
  }
}

export async function relatorioEquipes(req: Request, res: Response) {
  try {
    const nomeEvento = String(req.params.nomeEvento ?? "");
    if (!nomeEvento) return res.status(400).json({ erro: "Nome do evento é obrigatório." });
    const individual = req.query.equipe;
    if (individual !== undefined && (typeof individual !== "string" || !individual.trim())) {
      return res.status(400).json({ erro: "Selecione uma equipe." });
    }
    res.set("Cache-Control", "private, no-store");
    const where = { nomeEvento, status: "APROVADO" as const };
    const [pedidos, ajustes] = await Promise.all([
      prisma.pedido.findMany({ where, select: { equipe: true, distancia: true, kitEntregueEm: true } }),
      ajustesEvento(nomeEvento),
    ]);
    const pdf = req.query.formato === "pdf";
    if (individual || req.query.formato === "json") {
      const { grupos, equipeDe } = resumirEquipes(pedidos, ajustes);
      if (!individual) return res.json(grupos.map(g => ({
        nome: g.nome, total: g.total, retirados: g.retirados, pendentes: g.total - g.retirados,
        semEquipe: !g.chave,
        grafias: [...g.grafias].map(([nome, total]) => ({ nome, total, manual: ajustes.has(nome) })),
      })));
      const grafias = [...new Set(pedidos.filter(p => equipeDe(p.equipe) === individual).map(p => p.equipe))];
      if (!grafias.length) return res.status(404).json({ erro: "Equipe não encontrada neste evento." });
      const atletas = await prisma.pedido.findMany({
        where: { ...where, equipe: { in: grafias } }, orderBy: [{ nomePessoa: "asc" }, { id: "asc" }],
        select: { nomePessoa: true, distancia: true, categoria: true, numeroCamisa: true,
          numeroPeito: true, modoNumeroPeito: true, numeroInscricao: true, kitEntregueEm: true },
      });
      const arquivo = await listaEquipe(nomeEvento, individual, atletas, pdf);
      return res.attachment(`equipe-${nomeArquivo(individual)}.${pdf ? "pdf" : "xls"}`).send(arquivo);
    }
    if (!pedidos.length) return res.status(404).json({ erro: "Nenhum pedido aprovado encontrado para este evento." });
    const buffer = pdf ? await gerarPDFEquipes(nomeEvento, pedidos, ajustes) : montarExcel(nomeEvento, pedidos, undefined, ajustes);
    return res.attachment(`equipes-${nomeArquivo(nomeEvento)}.${pdf ? "pdf" : "xls"}`).send(buffer);
  } catch (error) {
    console.error("Erro ao gerar resumo de equipes", error);
    return res.status(500).json({ erro: "Erro ao gerar resumo de equipes." });
  }
}

export async function relatorioExcelPorEvento(req: Request, res: Response) {
  try {
    const nomeEvento = String(req.params.nomeEvento ?? "");
    if (!nomeEvento) return res.status(400).json({ erro: "Nome do evento é obrigatório." });

    const buffer = await gerarExcelKits(nomeEvento);
    res.setHeader(
      "Content-Type",
      "application/vnd.ms-excel; charset=utf-8"
    );
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="participantes-${nomeArquivo(nomeEvento)}.xls"`
    );
    return res.send(buffer);
  } catch (error: unknown) {
    console.error("Erro ao gerar Excel:", error);
    if (error instanceof Error && error.message.includes("Nenhum pedido aprovado")) {
      return res.status(404).json({ erro: error.message });
    }
    return res.status(500).json({ erro: "Erro ao gerar relatório Excel." });
  }
}

export async function pesquisarParticipantesRelatorio(req: Request, res: Response) {
  try {
    const nomeEvento = decodeURIComponent(String(req.params.nomeEvento ?? ""));
    const busca = typeof req.query.busca === "string" ? req.query.busca : "";
    if (!nomeEvento || busca.trim().length < 2) {
      return res.status(400).json({ erro: "Informe ao menos 2 caracteres do nome ou CPF." });
    }
    const participantes = await buscarParticipantesRelatorio(nomeEvento, busca);
    return res.json({ participantes });
  } catch (error) {
    console.error("Erro ao pesquisar participante do relatório:", error);
    return res.status(500).json({ erro: "Erro ao pesquisar participante." });
  }
}

export async function relatorioPDFIndividual(req: Request, res: Response) {
  try {
    const nomeEvento = decodeURIComponent(String(req.params.nomeEvento ?? ""));
    const idPedido = String(req.params.idPedido ?? "");
    if (!nomeEvento || !idPedido) {
      return res.status(400).json({ erro: "Evento e participante são obrigatórios." });
    }
    const buffer = await gerarPDFKitIndividual(nomeEvento, idPedido);
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="kit-individual-${nomeArquivo(nomeEvento)}.pdf"`
    );
    return res.send(buffer);
  } catch (error: unknown) {
    console.error("Erro ao gerar PDF individual:", error);
    if (error instanceof Error && error.message.includes("não encontrado")) {
      return res.status(404).json({ erro: error.message });
    }
    return res.status(500).json({ erro: "Erro ao gerar relatório individual." });
  }
}

function nomeArquivo(valor: string) {
  return valor.normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-zA-Z0-9]+/g, "-").replace(/^-|-$/g, "").toLowerCase();
}
