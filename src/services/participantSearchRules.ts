const normalize = (value: string) => value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

// Distância de edição com suporte à troca de duas letras vizinhas.
function withinDistance(a: string, b: string, tolerance: number): boolean {
  if (Math.abs(a.length - b.length) > tolerance) return false;
  if (!tolerance) return a === b;
  const cutoff = tolerance + 1;
  let previousPrevious = new Int32Array(b.length + 1).fill(cutoff);
  let previous = new Int32Array(b.length + 1).fill(cutoff);
  let current = new Int32Array(b.length + 1);
  for (let j = 0; j <= Math.min(b.length, tolerance); j++) previous[j] = j;
  for (let i = 1; i <= a.length; i++) {
    current.fill(cutoff);
    current[0] = i;
    // Só calcula a faixa que ainda pode satisfazer a tolerância de uma ou duas letras.
    for (let j = Math.max(1, i - tolerance); j <= Math.min(b.length, i + tolerance); j++) {
      current[j] = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) current[j] = Math.min(current[j], previousPrevious[j - 2] + 1);
    }
    [previousPrevious, previous, current] = [previous, current, previousPrevious];
  }
  return previous[b.length] <= tolerance;
}

export function prepareApproximateName(value: string): (name: string) => boolean {
  const query = normalize(value);
  if (query.replace(/\s/g, '').length < 3 || query.length > 120) throw new Error('Nome inválido. Informe entre 3 e 120 letras.');
  const terms = query.split(/\s+/).filter(term => !['de', 'da', 'do', 'das', 'dos', 'e'].includes(term));
  if (!terms.length) throw new Error('Nome inválido. Informe parte do nome do participante.');
  return (name) => {
    const words = normalize(name).split(/\s+/);
    return terms.every(term => words.some(word => {
      if (word === term || (term.length >= 3 && word.includes(term))) return true;
      const tolerance = term.length >= 8 ? 2 : term.length >= 4 ? 1 : 0;
      return withinDistance(term, word, tolerance);
    }));
  };
}

export function birthDateVariants(value: string): string[] {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  const date = new Date(`${value}T00:00:00.000Z`);
  if (!match || Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value || value > new Date().toISOString().slice(0, 10) || Number(match[1]) < 1900) {
    throw new Error('Data de nascimento inválida. Use AAAA-MM-DD.');
  }
  return [value, `${match[3]}/${match[2]}/${match[1]}`];
}
