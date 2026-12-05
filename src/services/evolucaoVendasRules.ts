const DIA_MS = 86_400_000;

export type DiaVendas = {
  data: string;
  aprovadas: number;
  pendentes: number;
  arrecadacao: number;
  datasEstimadas: number;
};

function lerData(valor: unknown, campo: string) {
  if (typeof valor !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(valor)) {
    throw new Error(`${campo} inválida. Use AAAA-MM-DD.`);
  }
  const data = new Date(`${valor}T00:00:00Z`);
  if (!Number.isFinite(data.getTime()) || data.toISOString().slice(0, 10) !== valor || valor < "2000-01-01" || valor > "9998-12-31") {
    throw new Error(`${campo} inválida.`);
  }
  return data;
}

function deslocar(data: string, dias: number) {
  return new Date(new Date(`${data}T00:00:00Z`).getTime() + dias * DIA_MS).toISOString().slice(0, 10);
}

export function validarEvolucaoVendas(query: Record<string, unknown>) {
  const inicio = lerData(query.dataInicio, "dataInicio");
  const fim = lerData(query.dataFim, "dataFim");
  const dias = (fim.getTime() - inicio.getTime()) / DIA_MS + 1;
  if (dias < 1 || dias > 366) throw new Error("intervalo inválido. Selecione entre 1 e 366 dias.");
  if (query.nomeEvento !== undefined && typeof query.nomeEvento !== "string") {
    throw new Error("nomeEvento inválido.");
  }
  const dataInicio = inicio.toISOString().slice(0, 10);
  const dataFim = fim.toISOString().slice(0, 10);
  return {
    nomeEvento: query.nomeEvento?.trim() || null,
    periodo: { dataInicio, dataFim, dias },
    periodoAnterior: { dataInicio: deslocar(dataInicio, -dias), dataFim: deslocar(dataInicio, -1), dias },
  };
}

const arredondar = (valor: number) => Math.round((valor + Number.EPSILON) * 100) / 100;

export function montarEvolucaoVendas(filtros: ReturnType<typeof validarEvolucaoVendas>, linhas: DiaVendas[]) {
  const porDia = new Map(linhas.map((dia) => [dia.data, dia]));
  const serie = (inicio: string) => Array.from({ length: filtros.periodo.dias }, (_, indice) => {
    const data = deslocar(inicio, indice);
    return porDia.get(data) ?? { data, aprovadas: 0, pendentes: 0, arrecadacao: 0, datasEstimadas: 0 };
  });
  const atual = serie(filtros.periodo.dataInicio);
  const anterior = serie(filtros.periodoAnterior.dataInicio);
  const totalizar = (dias: DiaVendas[]) => dias.reduce((total, dia) => ({
    aprovadas: total.aprovadas + dia.aprovadas,
    pendentes: total.pendentes + dia.pendentes,
    arrecadacao: arredondar(total.arrecadacao + dia.arrecadacao),
    datasEstimadas: total.datasEstimadas + dia.datasEstimadas,
  }), { aprovadas: 0, pendentes: 0, arrecadacao: 0, datasEstimadas: 0 });
  const totaisAtual = totalizar(atual);
  const totaisAnterior = totalizar(anterior);
  const comparar = (valor: number, anterior: number) => ({
    diferenca: arredondar(valor - anterior),
    percentual: anterior === 0 ? (valor === 0 ? 0 : null) : arredondar((valor - anterior) / anterior * 100),
  });
  return {
    atualizadoEm: new Date().toISOString(),
    fusoHorario: "America/Sao_Paulo",
    periodo: filtros.periodo,
    periodoAnterior: filtros.periodoAnterior,
    atual: totaisAtual,
    anterior: totaisAnterior,
    comparacao: {
      aprovadas: comparar(totaisAtual.aprovadas, totaisAnterior.aprovadas),
      pendentes: comparar(totaisAtual.pendentes, totaisAnterior.pendentes),
      arrecadacao: comparar(totaisAtual.arrecadacao, totaisAnterior.arrecadacao),
    },
    serie: atual,
    serieAnterior: anterior,
  };
}
