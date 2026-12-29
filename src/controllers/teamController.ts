import type { Request, Response } from "express";
import { prisma } from "../config/db.js";
import { ajustesEvento, sugestoesPublicas } from "../services/teamRules.js";
import { limparGrafia, temEquipe } from "../services/teamSummary.js";

// Compartilha somente grafias de equipes por um minuto entre buscas do mesmo evento.
const cache = new Map<string, { ate: number; nomes: string[] }>();

export async function ajustarEquipe(req: Request, res: Response) {
  const nomeEvento = String(req.params.nomeEvento);
  const grafia = req.body?.grafia;
  const destino = req.body?.destino;
  if (typeof grafia !== "string" || !temEquipe(grafia) || grafia.length > 200 ||
      (destino !== null && (typeof destino !== "string" || !temEquipe(destino) ||
        destino.length > 160 || /[\u0000-\u001f]/.test(destino)))) {
    return res.status(400).json({ erro: "Informe a grafia e o nome correto da equipe." });
  }
  try {
    const chave = { nomeEvento, grafia: limparGrafia(grafia) };
    if (destino === null) {
      await prisma.agrupamentoEquipe.deleteMany({ where: chave });
    } else {
      const pedidos = await prisma.pedido.findMany({ where: { nomeEvento, status: "APROVADO" }, select: { equipe: true }, distinct: ["equipe"] });
      if (!pedidos.some(p => limparGrafia(p.equipe) === chave.grafia)) {
        return res.status(404).json({ erro: "Grafia não encontrada neste evento." });
      }
      const nome = limparGrafia(destino);
      await prisma.agrupamentoEquipe.upsert({
        where: { nomeEvento_grafia: chave }, create: { ...chave, destino: nome }, update: { destino: nome },
      });
    }
    cache.delete(nomeEvento);
    return res.sendStatus(204);
  } catch {
    return res.status(500).json({ erro: "Não foi possível salvar o agrupamento." });
  }
}

export async function sugerirEquipes(req: Request, res: Response) {
  const { nomeEvento, busca } = req.query;
  if (typeof nomeEvento !== "string" || !nomeEvento || nomeEvento.length > 160 ||
      typeof busca !== "string" || busca.trim().length < 2 || busca.length > 64) return res.json([]);
  try {
    const anterior = cache.get(nomeEvento);
    if (anterior && anterior.ate > Date.now()) return res.json(sugestoesPublicas(anterior.nomes, busca));
    const ativo = await prisma.configLote.findFirst({ where: { nomeEvento, ativo: true }, select: { id: true } });
    if (!ativo) return res.json([]);
    const [pedidos, ajustes] = await Promise.all([
      prisma.pedido.findMany({ where: { nomeEvento, status: "APROVADO", equipe: { not: "" } }, select: { equipe: true } }),
      ajustesEvento(nomeEvento),
    ]);
    const nomes = pedidos.map(p => ajustes.get(limparGrafia(p.equipe)) ?? p.equipe);
    if (cache.size >= 32) cache.delete(cache.keys().next().value!);
    cache.set(nomeEvento, { ate: Date.now() + 60_000, nomes });
    return res.json(sugestoesPublicas(nomes, busca));
  } catch {
    return res.status(503).json([]);
  }
}
