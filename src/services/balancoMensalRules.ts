export function validarBalancoMensal(query: Record<string, unknown>) {
  if (typeof query.mes !== "string" || !/^\d{4}-(0[1-9]|1[0-2])$/.test(query.mes)) {
    throw new Error("mes inválido. Use AAAA-MM.");
  }
  const ano = Number(query.mes.slice(0, 4));
  const mes = Number(query.mes.slice(5));
  if (ano < 2000 || ano > 9998) throw new Error("mes inválido.");
  const pagina = query.pagina === undefined ? 1 : Number(query.pagina);
  if ((query.pagina !== undefined && (typeof query.pagina !== "string" || !/^\d+$/.test(query.pagina))) ||
      !Number.isSafeInteger(pagina) || pagina < 1 || pagina > 1_000_000) {
    throw new Error("pagina inválida.");
  }
  if (query.nomeEvento !== undefined && typeof query.nomeEvento !== "string") {
    throw new Error("nomeEvento inválido.");
  }
  const nomeEvento = query.nomeEvento?.trim() || null;
  // Limites exclusivos em São Paulo (UTC-3); não dependem do fuso do servidor.
  const inicio = new Date(`${query.mes}-01T00:00:00-03:00`);
  const fim = new Date(Date.UTC(ano, mes, 1, 3));
  return { mes: query.mes, inicio, fim, pagina, limite: 50, nomeEvento };
}
