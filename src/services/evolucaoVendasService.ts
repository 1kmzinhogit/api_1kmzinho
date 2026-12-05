import { prisma } from "../config/db.js";
import { montarEvolucaoVendas, validarEvolucaoVendas, type DiaVendas } from "./evolucaoVendasRules.js";

export async function obterEvolucaoVendas(query: Record<string, unknown>) {
  const filtros = validarEvolucaoVendas(query);
  // Mesma regra do balanço mensal: uma inscrição por pedido, pela primeira
  // aprovação. Histórico sem date_approved usa registro do pagamento ou pedido.
  const linhas = await prisma.$queryRaw<DiaVendas[]>`
    WITH aprovados AS (
      SELECT p.total,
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
    ), movimentos AS (
      SELECT (aprovado_em AT TIME ZONE 'America/Sao_Paulo')::date AS dia,
        1 AS aprovadas, 0 AS pendentes, total AS arrecadacao,
        data_estimada::int AS datas_estimadas
      FROM aprovados
      UNION ALL
      SELECT (p.criado_em AT TIME ZONE 'UTC' AT TIME ZONE 'America/Sao_Paulo')::date AS dia,
        0, 1, 0, 0
      FROM pedidos p
      WHERE p.status = 'PENDENTE'
        AND (${filtros.nomeEvento}::text IS NULL OR p.nome_evento = ${filtros.nomeEvento})
    )
    SELECT dia::text AS data, SUM(aprovadas)::int AS aprovadas,
      SUM(pendentes)::int AS pendentes,
      ROUND(SUM(arrecadacao)::numeric, 2)::float8 AS arrecadacao,
      SUM(datas_estimadas)::int AS "datasEstimadas"
    FROM movimentos
    WHERE dia >= ${filtros.periodoAnterior.dataInicio}::date AND dia <= ${filtros.periodo.dataFim}::date
    GROUP BY dia ORDER BY dia
  `;
  return montarEvolucaoVendas(filtros, linhas);
}
