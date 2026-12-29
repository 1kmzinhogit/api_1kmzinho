import PDFDocument from "pdfkit";
import { resumirEquipes } from "./teamSummary.js";

export function gerarPDFEquipes(evento: string, pedidos: { equipe: string; distancia: string; kitEntregueEm?: Date | null }[], ajustes = new Map<string, string>()): Promise<Buffer> {
  const { grupos } = resumirEquipes(pedidos, ajustes);
  const ranking = grupos.filter(g => g.chave);
  const semEquipe = grupos.find(g => !g.chave)?.total ?? 0;
  const porPagina = 16;
  const paginas = Math.max(1, Math.ceil(ranking.length / porPagina));
  const azul = "#143450", verde = "#008579", cinza = "#526B7B";

  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: "A4", margin: 0, autoFirstPage: false });
    const partes: Buffer[] = [];
    doc.on("data", bloco => partes.push(bloco));
    doc.on("error", reject);
    doc.on("end", () => resolve(Buffer.concat(partes)));

    function texto(valor: string, x: number, y: number, width: number, size: number,
      cor = azul, negrito = false, align: "left" | "right" = "left") {
      doc.font(negrito ? "Helvetica-Bold" : "Helvetica").fontSize(size).fillColor(cor)
        .text(valor, x, y, { width, height: size * 1.35, ellipsis: true, align });
    }

    for (let p = 0; p < paginas; p++) {
      doc.addPage();
      doc.rect(0, 0, 596, 115).fill(azul);
      texto("INSCRIÇÕES APROVADAS", 36, 24, 520, 10, "#80E0CB", true);
      texto("Assessorias e equipes", 36, 44, 520, 25, "#FFFFFF", true);
      texto(evento, 36, 80, 520, 13, "#FFFFFF");
      const totais = [["Inscritos", pedidos.length], ["Equipes", ranking.length], ["Sem equipe", semEquipe]];
      totais.forEach(([label, valor], i) => {
        const x = 36 + i * 178;
        doc.roundedRect(x, 132, 167, 58, 5).fill("#EDF4F6");
        texto(String(label), x + 12, 142, 145, 10, cinza);
        texto(String(valor), x + 12, 157, 145, 20, azul, true);
      });
      texto("ASSESSORIA / EQUIPE", 36, 212, 250, 10, cinza, true);
      texto("RETIRADOS    PENDENTES    TOTAL", 340, 212, 219, 10, cinza, true, "right");
      if (!ranking.length) texto("Nenhuma equipe informada.", 36, 246, 500, 12);
      const inicio = p * porPagina;
      ranking.slice(inicio, inicio + porPagina).forEach((g, i) => {
        const y = 235 + i * 33;
        texto(g.nome, 36, y, 210, 11, azul, true);
        doc.rect(257, y, 109, 12).fill("#EAF0F3");
        doc.rect(257, y, 109 * g.total / ranking[0].total, 12).fill(verde);
        texto(String(g.retirados), 372, y, 50, 11, cinza, false, "right");
        texto(String(g.total - g.retirados), 450, y, 47, 11, cinza, false, "right");
        texto(String(g.total), 505, y, 54, 11, azul, true, "right");
      });
      doc.rect(36, 779, 523, 1).fill("#D0DFE5");
      texto("Nomes semelhantes foram agrupados. Confira as grafias no Excel.", 36, 793, 440, 9, cinza);
      texto(`${p + 1} / ${paginas}`, 480, 793, 79, 9, cinza, true, "right");
    }
    doc.end();
  });
}
