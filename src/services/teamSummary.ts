import { chaveEquipe, equipesSimilares } from "./reportTeamOrdering.js";

export type Inscricao = { equipe: string | null; distancia: string; kitEntregueEm?: Date | null };
type Grupo = {
  chave: string;
  nome: string;
  total: number;
  grafias: Map<string, number>;
};

const ausentes = new Set(["", "semequipe", "semassessoria", "avulso", "avulsa", "individual", "nenhuma", "nenhum", "naoinformado", "n/a", "null", "undefined"]);

function normalizar(nome: string) {
  const chave = chaveEquipe(nome).replace(/[.‐–—_-]/g, "");
  return ausentes.has(chave) ? "" : chave;
}

function somar(mapa: Map<string, number>, chave: string, valor = 1) {
  mapa.set(chave, (mapa.get(chave) ?? 0) + valor);
}

function comparar(a: string, b: string) {
  return a.localeCompare(b, "pt-BR", { numeric: true }) || (a < b ? -1 : a > b ? 1 : 0);
}

function identificar(grupo: Grupo) {
  const [nome] = [...grupo.grafias].sort(([a, x], [b, y]) => y - x || comparar(a, b))[0];
  grupo.nome = grupo.chave ? nome : "Sem equipe";
}

function prioridade(a: Grupo, b: Grupo) {
  return Number(!a.chave) - Number(!b.chave) || b.total - a.total || comparar(a.nome, b.nome);
}

function dadosComparacao(nome: string) {
  const parte = nome.replace(/^(equipe|assessoria)\s+/i, "").trim();
  const chave = normalizar(parte);
  // Preserva números e subdivisões como "Corredores A" e "Corredores B".
  const sufixo = parte.match(/\s([a-z]{1,2})$/i)?.[1].toLowerCase() ?? "";
  const numeros = chave.match(/\d+/g)?.join(",") ?? "";
  return { chave, faixa: `${sufixo}:${numeros}` };
}

function automatico(pedidos: readonly Inscricao[]) {
  const exatos = new Map<string, Grupo>();
  for (const pedido of pedidos) {
    const grafia = limparGrafia(pedido.equipe);
    const chave = normalizar(grafia);
    let grupo = exatos.get(chave);
    if (!grupo) {
      grupo = { chave, nome: "", total: 0, grafias: new Map() };
      exatos.set(chave, grupo);
    }
    grupo.total++;
    somar(grupo.grafias, grafia);
  }
  const grupos: Grupo[] = [];
  const representantes = new Map<string, { chave: string; grupo: Grupo }[]>();
  const porChave = new Map<string, Grupo>();
  for (const grupo of exatos.values()) identificar(grupo);
  // Compara somente com os representantes originais para evitar fusões em cadeia.
  for (const grupo of [...exatos.values()].sort(prioridade)) {
    const { chave, faixa } = dadosComparacao(grupo.nome);
    const lista = representantes.get(faixa) ?? [];
    const candidatos = grupo.chave && chave && chave.length <= 100
      ? lista.filter(r => equipesSimilares(r.chave, chave)) : [];
    if (candidatos.length !== 1) {
      grupos.push(grupo);
      if (grupo.chave && chave && chave.length <= 100) {
        lista.push({ chave, grupo });
        representantes.set(faixa, lista);
      }
      porChave.set(grupo.chave, grupo);
      continue;
    }
    const destino = candidatos[0].grupo;
    destino.total += grupo.total;
    for (const [nome, n] of grupo.grafias) somar(destino.grafias, nome, n);

    porChave.set(grupo.chave, destino);
  }
  for (const grupo of grupos) identificar(grupo);
  return (nome: string) => porChave.get(normalizar(nome))?.nome ?? "Sem equipe";
}

export const limparGrafia = (nome: string | null) => (nome ?? "").trim().replace(/\s+/g, " ");
export const temEquipe = (nome: string) => Boolean(normalizar(nome));

export function resumirEquipes(pedidos: readonly Inscricao[], ajustes = new Map<string, string>()) {
  const sugerir = automatico(pedidos.filter(p => !ajustes.has(limparGrafia(p.equipe))));
  const equipeDe = (nome: string) => ajustes.get(limparGrafia(nome)) ?? sugerir(nome);
  const finais = new Map<string, Grupo & { retirados: number; distancias: Map<string, number> }>();
  for (const pedido of pedidos) {
    const grafia = limparGrafia(pedido.equipe);
    const nome = equipeDe(grafia);
    let grupo = finais.get(nome);
    if (!grupo) {
      grupo = { chave: normalizar(nome), nome, total: 0, retirados: 0, grafias: new Map(), distancias: new Map() };
      finais.set(nome, grupo);
    }
    grupo.total++;
    if (pedido.kitEntregueEm) grupo.retirados++;
    somar(grupo.grafias, grafia);
    somar(grupo.distancias, pedido.distancia.trim().toUpperCase().replace(/(\d)\s+KM$/, "$1KM") || "Não informada");
  }
  return { grupos: [...finais.values()].sort(prioridade), equipeDe };
}
