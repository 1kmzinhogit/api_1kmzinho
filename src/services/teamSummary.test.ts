import assert from "node:assert/strict";
import { test } from "node:test";
import { resumirEquipes } from "./teamSummary.js";
import { montarExcel } from "./excelService.js";
import { gerarPDFEquipes } from "./teamSummaryPdf.js";

const inscricao = (equipe: string) => ({ equipe, distancia: "5 km" });

test("consolida grafias, assessorias e erros sem alterar inscrições", () => {
  const pedidos = ["Silvetes", "Silvetes", " Sílve tes ", "SILVETES", "Silvetess", "Assessoria Silvetes"].map(inscricao);
  pedidos[1].distancia = "10KM";
  const { grupos, equipeDe } = resumirEquipes(pedidos);
  assert.equal(grupos.length, 1);
  assert.equal(grupos[0].nome, "Silvetes");
  assert.equal(grupos[0].total, 6);
  assert.equal(grupos[0].distancias.get("5KM"), 5);
  assert.equal(grupos[0].grafias.size, 5);
  assert.equal(equipeDe("Silvetess"), "Silvetes");
  assert.equal(pedidos[2].equipe, " Sílve tes ");
});

test("preserva siglas, números, núcleos e grafias ambíguas", () => {
  const nomes = ["ABC", "ABD", "Equipe Runners 1", "Equipe Runners 2", "Silvetes A", "Silvetes B",
    "Aurora", "Aurora", "Auroxx", "Auroxx", "Aurorx"];
  const pedidos = nomes.map(inscricao);
  const resumo = (p: typeof pedidos) => resumirEquipes(p).grupos.map(g => [g.nome, g.total]);
  assert.equal(resumo(pedidos).length, 9);
  assert.deepEqual(resumo(pedidos), resumo([...pedidos].reverse()));
});

test("ordena por inscritos e separa ausências mesmo em maioria", () => {
  const pedidos = ["", "  ", "Sem equipe", "Avulso", "Time", "Time", "Time", "Aurora"].map(inscricao);
  assert.deepEqual(resumirEquipes(pedidos).grupos.map(g => [g.nome, g.total]),
    [["Time", 3], ["Aurora", 1], ["Sem equipe", 4]]);
});

test("Excel isolado omite participantes e Excel completo mantém equipe original", () => {
  const pedidos = ["Sol & Mar", "SOL&MAR"].map(inscricao);
  const xml = montarExcel("Prova", pedidos).toString();
  assert.doesNotMatch(xml, /Participantes/);
  assert.match(xml, /Sol &amp; Mar/);
  assert.match(xml, /5KM: 2/);
  assert.match(xml, /Grafias/);
  const completo = montarExcel("Prova", pedidos, { cabecalhos: ["Equipe", "Equipe agrupada"], linhas: pedidos.map(p => [p.equipe]) }).toString();
  assert.match(completo, /Participantes/);
  assert.match(completo, /SOL&amp;MAR/);
});

test("PDF pagina o ranking e aceita evento sem equipes", async () => {
  const pedidos = Array.from({ length: 17 }, (_, i) => inscricao("Time " + i));
  for (const [dados, paginas] of [[pedidos, 2], [[inscricao("")], 1]] as const) {
    const pdf = await gerarPDFEquipes("Teste", [...dados]);
    assert.equal(pdf.toString("latin1").match(/\/Type \/Page\b/g)?.length, paginas);
  }
});

import { sugestoesPublicas } from "./teamRules.js";
import { listaEquipe } from "./teamRoster.js";

test("ajustes unem e separam grafias por evento sem mudar os pedidos", () => {
  const pedidos = [
    { ...inscricao("Montanhas"), kitEntregueEm: new Date() },
    inscricao("Montanhass"), inscricao("Serra"), inscricao(""),
  ];
  const ajustes = new Map([["Montanhass", "Outra"], ["Serra", "Montanhas"]]);
  const resumo = resumirEquipes(pedidos, ajustes);
  assert.deepEqual(resumo.grupos.map(g => [g.nome, g.total, g.retirados]),
    [["Montanhas", 2, 1], ["Outra", 1, 0], ["Sem equipe", 1, 0]]);
  assert.equal(resumo.equipeDe(" Serra "), "Montanhas");
  assert.equal(resumirEquipes(pedidos).equipeDe("Serra"), "Serra");
  assert.equal(resumirEquipes(pedidos).equipeDe("Montanhass"), "Montanhas");
  const arquivo = montarExcel("Corrida", pedidos, undefined, ajustes).toString();
  assert.match(arquivo, /Outra/);
  assert.match(arquivo, /Pendentes/);
});

test("sugestões limitam nomes raros, dados de contato e documentos", () => {
  const nomes = ["Pés Livres", "PÉS LIVRES", "Pes Livres", "Pessoal", "Pessoal",
    ...Array(3).fill(["Pes 12345678901", "pes@teste.com", "Pes.com", "Pes 99 1234 5678"]).flat()];
  assert.deepEqual(sugestoesPublicas(nomes, "pes"), ["Pés Livres"]);
  assert.deepEqual(sugestoesPublicas(nomes, "P"), []);
});

test("lista individual traz números de peito, situação e paginação", async () => {
  const atletas = Array.from({ length: 38 }, (_, i) => ({
    nomePessoa: "Atleta & " + i, distancia: "5KM", categoria: "FEMININO", numeroCamisa: "P",
    numeroPeito: i === 0 ? 801 : null, numeroInscricao: 900 + i, modoNumeroPeito: "INSCRICAO",
    kitEntregueEm: i === 0 ? new Date() : null,
  }));
  const xml = (await listaEquipe("Prova", "Serra", atletas, false)).toString();
  for (const valor of ["Atleta &amp; 0", ">801<", ">901<", "Retirado", "Pendente", ">37<"]) assert.ok(xml.includes(valor));
  assert.ok(!xml.includes(">900<"));
  const pdf = await listaEquipe("Prova", "Serra", atletas, true);
  assert.ok((pdf.toString("latin1").match(/\/Type \/Page\b/g)?.length ?? 0) > 1);
});
