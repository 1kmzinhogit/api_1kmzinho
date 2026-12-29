type PedidoComEquipe = { equipe?: string | null };

export function chaveEquipe(equipe: string): string {
  return equipe.normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .toLocaleLowerCase("pt-BR").replace(/\s+/g, "");
}

function comparar(a: string, b: string): number {
  return a.localeCompare(b, "pt-BR") || (a < b ? -1 : a > b ? 1 : 0);
}

export function equipesSimilares(a: string, b: string): boolean {
  if (a === b) return true;
  // Nomes curtos não recebem aproximação para evitar associações excessivas.
  if (Math.min(a.length, b.length) < 5) return false;
  const limite = Math.min(a.length, b.length) >= 10 ? 2 : 1;
  if (Math.abs(a.length - b.length) > limite) return false;

  let anterior = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const atual = [i];
    for (let j = 1; j <= b.length; j++) {
      atual[j] = Math.min(
        atual[j - 1] + 1,
        anterior[j] + 1,
        anterior[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
    if (Math.min(...atual) > limite) return false;
    anterior = atual;
  }
  return anterior[b.length] <= limite;
}

/** Aproxima grafias similares no PDF, preservando cada grupo e seus pedidos. */
export function agruparEquipesParaRelatorio<T extends PedidoComEquipe>(
  pedidos: readonly T[],
): Array<[string, T[]]> {
  const grupos = new Map<string, T[]>();
  for (const pedido of pedidos) {
    const equipe = pedido.equipe ?? "";
    const membros = grupos.get(equipe) ?? [];
    membros.push(pedido);
    grupos.set(equipe, membros);
  }

  const chaves = new Map(Array.from(grupos.keys(), (equipe) => [equipe, chaveEquipe(equipe)]));
  const nomes = Array.from(new Set(chaves.values())).sort(comparar);
  const familias = nomes.map((_, i) => i);
  const raiz = (indice: number): number => {
    while (familias[indice] !== indice) {
      familias[indice] = familias[familias[indice]];
      indice = familias[indice];
    }
    return indice;
  };

  // Famílias são calculadas antes da ordenação: similaridade não é um comparador
  // transitivo. Datas e nomes de participantes não influenciam esta proximidade.
  for (let i = 0; i < nomes.length; i++) {
    for (let j = i + 1; j < nomes.length; j++) {
      if (equipesSimilares(nomes[i], nomes[j])) familias[raiz(j)] = raiz(i);
    }
  }
  const familiaPorNome = new Map(nomes.map((nome, i) => [nome, nomes[raiz(i)]]));

  return Array.from(grupos.entries()).sort(([a], [b]) => {
    const chaveA = chaves.get(a)!;
    const chaveB = chaves.get(b)!;
    return comparar(familiaPorNome.get(chaveA)!, familiaPorNome.get(chaveB)!)
      || comparar(chaveA, chaveB) || comparar(a, b);
  });
}
