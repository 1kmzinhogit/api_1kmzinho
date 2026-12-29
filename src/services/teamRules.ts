import { prisma } from "../config/db.js";
import { limparGrafia, temEquipe } from "./teamSummary.js";
import { chaveEquipe } from "./reportTeamOrdering.js";

export async function ajustesEvento(nomeEvento: string) {
  const regras = await prisma.agrupamentoEquipe.findMany({ where: { nomeEvento } });
  return new Map(regras.map(r => [r.grafia, r.destino]));
}

export function sugestoesPublicas(nomes: string[], busca: string) {
  const consulta = chaveEquipe(busca);
  if (consulta.length < 2) return [];
  const contagens = new Map<string, { nome: string; total: number }>();
  for (const valor of nomes) {
    const nome = limparGrafia(valor);
    const chave = chaveEquipe(nome);
    if (!temEquipe(nome) || !chave.includes(consulta) || !/^[\p{L}\p{M}\d .&'-]{3,64}$/u.test(nome)
        || nome.replace(/\D/g, "").length > 4 || /www\.|\.com\b/i.test(nome)) continue;
    const grupo = contagens.get(chave) ?? { nome, total: 0 };
    grupo.total++;
    contagens.set(chave, grupo);
  }
  return [...contagens.values()].filter(g => g.total >= 3)
    .sort((a, b) => b.total - a.total || a.nome.localeCompare(b.nome, "pt-BR"))
    .slice(0, 8).map(g => g.nome);
}
