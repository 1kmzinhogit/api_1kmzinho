const normalize = (value: string) => value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

// Distância de edição com suporte à troca de duas letras vizinhas.
function distance(a: string, b: string): number {
  const matrix = Array.from({ length: a.length + 1 }, (_, i) => Array.from({ length: b.length + 1 }, (_, j) => i === 0 ? j : j === 0 ? i : 0));
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      matrix[i][j] = Math.min(matrix[i - 1][j] + 1, matrix[i][j - 1] + 1, matrix[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) matrix[i][j] = Math.min(matrix[i][j], matrix[i - 2][j - 2] + 1);
    }
  }
  return matrix[a.length][b.length];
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
      return Math.abs(term.length - word.length) <= tolerance && distance(term, word) <= tolerance;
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
