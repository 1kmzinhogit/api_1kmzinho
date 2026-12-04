import { prisma } from "../config/db.js";
import { validarBalancoMensal } from "./balancoMensalRules.js";

type Venda = {
  id: string; codigoPedido: string | null; nomePessoa: string; nomeEvento: string;
  lote: string; distancia: string; aprovadoEm: string; dataEstimada: boolean;
};
type Resultado = {
  total: number; valorTotal: number; datasEstimadas: number;
  eventos: Array<{ nomeEvento: string; tickets: number; valorTotal: number }>;
  vendas: Venda[];
};

export async function obterBalancoMensal(query: Record<string, unknown>) {
  const filtros = validarBalancoMensal(query);
  // Uma linha por pedido/inscrição, mesmo com várias tentativas de pagamento.
  // date_approved é fornecida pelo Mercado Pago; histórico sem ela usa a data
  // do registro de pagamento, ou a criação do pedido, sinalizada como estimada.
  const [resultado] = await prisma.$queryRaw<Resultado[]>`
    WITH aprovados AS (
      SELECT p.id, p.codigo_pedido, p.nome_pessoa, p.nome_evento, p.lote, p.distancia,
        p.total,
        COALESCE(pg.aprovado_em, pg.registrado_em, p.criado_em AT TIME ZONE 'UTC') AS aprovado_em,
        pg.aprovado_em IS NULL AS data_estimada
      FROM pedidos p
      LEFT JOIN LATERAL (
        SELECT MIN(NULLIF(resposta_raw->>'date_approved', '')::timestamptz) AS aprovado_em,
          MIN(criado_em AT TIME ZONE 'UTC') AS registrado_em
        FROM pagamentos WHERE id_pedido = p.id AND status = 'APROVADO'
      ) pg ON TRUE
      WHERE p.status = 'APROVADO'
        AND (${filtros.nomeEvento}::text IS NULL OR p.nome_evento = ${filtros.nomeEvento})
    ), mensal AS (
      SELECT * FROM aprovados WHERE aprovado_em >= ${filtros.inicio} AND aprovado_em < ${filtros.fim}
    ), eventos AS (
      SELECT nome_evento AS "nomeEvento", COUNT(*)::int AS tickets,
        ROUND(SUM(total)::numeric, 2)::float8 AS "valorTotal"
      FROM mensal GROUP BY nome_evento ORDER BY nome_evento
    ), pagina AS (
      SELECT id, codigo_pedido AS "codigoPedido", nome_pessoa AS "nomePessoa",
        nome_evento AS "nomeEvento", lote, distancia, aprovado_em AS "aprovadoEm",
        data_estimada AS "dataEstimada"
      FROM mensal ORDER BY aprovado_em DESC, id
      LIMIT ${filtros.limite} OFFSET ${(filtros.pagina - 1) * filtros.limite}
    )
    SELECT COUNT(*)::int AS total, COALESCE(ROUND(SUM(total)::numeric, 2)::float8, 0) AS "valorTotal",
      COUNT(*) FILTER (WHERE data_estimada)::int AS "datasEstimadas",
      COALESCE((SELECT json_agg(eventos) FROM eventos), '[]'::json) AS eventos,
      COALESCE((SELECT json_agg(pagina) FROM pagina), '[]'::json) AS vendas
    FROM mensal
  `;
  return {
    mes: filtros.mes, atualizadoEm: new Date(), fusoHorario: "America/Sao_Paulo",
    ...resultado, pagina: filtros.pagina, limite: filtros.limite,
    totalPaginas: Math.ceil(resultado.total / filtros.limite),
  };
}
