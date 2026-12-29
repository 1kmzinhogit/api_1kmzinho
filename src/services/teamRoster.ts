import PDFDocument from "pdfkit";
import { aba, planilha } from "./excelService.js";

export type AtletaEquipe = {
  nomePessoa: string; distancia: string; categoria: string; numeroCamisa: string | null;
  numeroPeito: number | null; modoNumeroPeito: string; numeroInscricao: number | null;
  kitEntregueEm: Date | null;
};

export async function listaEquipe(evento: string, equipe: string, atletas: AtletaEquipe[], pdf: boolean) {
  const retirados = atletas.filter(a => a.kitEntregueEm).length;
  const pendentes = atletas.length - retirados;
  const colunas = ["Atleta", "Distância", "Categoria", "Camisa", "Peito", "Kit"];
  const linhas = atletas.map(a => [
    a.nomePessoa, a.distancia, a.categoria, a.numeroCamisa || "-",
    a.numeroPeito ?? (a.modoNumeroPeito === "INSCRICAO" ? a.numeroInscricao : null) ?? "-",
    a.kitEntregueEm ? "Retirado" : "Pendente",
  ]);
  if (!pdf) return planilha([
    aba("Equipe", ["Evento", "Equipe", "Inscritos", "Retirados", "Pendentes"],
      [[evento, equipe, atletas.length, retirados, pendentes]], [220, 200, 85, 85, 85]),
    aba("Atletas", colunas, linhas, [240, 95, 100, 75, 70, 90]),
  ]);

  return new Promise<Buffer>((resolve, reject) => {
    const doc = new PDFDocument({ size: "A4", layout: "landscape", margin: 0, autoFirstPage: false });
    const blocos: Buffer[] = [];
    doc.on("data", b => blocos.push(b));
    doc.on("error", reject);
    doc.on("end", () => resolve(Buffer.concat(blocos)));
    const x = [38, 327, 440, 558, 643, 718, 816];
    const azul = "#143450";
    let pagina = 0, y = 0;
    function cabecalho() {
      doc.addPage();
      doc.rect(0, 0, 842, 105).fill(azul);
      doc.fillColor("#91E7D8").font("Helvetica-Bold").fontSize(11).text(evento, 38, 15, { width: 670, height: 15, ellipsis: true });
      doc.text("Pág. " + (++pagina), 755, 15);
      doc.fillColor("white").fontSize(19).text(equipe, 38, 35, { width: 763, height: 26, ellipsis: true });
      doc.font("Helvetica").fontSize(12).text(`${atletas.length} inscritos     /     ${retirados} kits retirados     /     ${pendentes} pendentes`, 38, 74);
      doc.font("Helvetica-Bold").fillColor(azul).fontSize(10);
      colunas.forEach((nome, i) => doc.text(nome.toUpperCase(), x[i], 121));
      y = 143;
    }
    cabecalho();
    linhas.forEach((linha, index) => {
      const larguras = linha.map((_, i) => x[i+1] - x[i] - 12);
      doc.font("Helvetica").fontSize(10);
      const altura = Math.min(400, Math.max(...linha.map((v, i) => doc.heightOfString(String(v), { width: larguras[i] })))) + 13;
      if (y + altura > 566) cabecalho();
      if (index % 2 === 0) doc.rect(28, y, 786, altura).fill("#EFF5F7");
      linha.forEach((v, i) => doc.font("Helvetica").fillColor(i === 5 && v === "Retirado" ? "#00776A" : azul)
        .text(String(v), x[i], y + 6, { width: larguras[i], height: altura - 8, ellipsis: true }));
      y += altura;
    });
    doc.end();
  });
}
