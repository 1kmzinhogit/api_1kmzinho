import { Prisma } from "@prisma/client";

// Uma linha por inscrição, pela primeira aprovação. Mantém o histórico sem date_approved.
export function vendasAprovadasSql(nomeEvento?: string | null) {
  return Prisma.sql`
    SELECT p.id, p.codigo_pedido, p.nome_pessoa, p.nome_evento, p.lote, p.distancia,
      p.total, p.valor_ingresso,
      COALESCE(pg.aprovado_em, pg.registrado_em, p.criado_em AT TIME ZONE 'UTC') AS aprovado_em,
      pg.aprovado_em IS NULL AS data_estimada
    FROM pedidos p
    LEFT JOIN LATERAL (
      SELECT MIN(NULLIF(resposta_raw->>'date_approved', '')::timestamptz) AS aprovado_em,
        MIN(criado_em AT TIME ZONE 'UTC') AS registrado_em
      FROM pagamentos WHERE id_pedido = p.id AND status = 'APROVADO'
    ) pg ON TRUE
    WHERE p.status = 'APROVADO'
      AND (${nomeEvento || null}::text IS NULL OR p.nome_evento = ${nomeEvento || null})
  `;
}

// Os filtros legados representam dias UTC; o resumo interpreta esses dias em Brasília.
export function limitesAprovacao(dataInicio?: Date, dataFim?: Date) {
  return {
    inicio: dataInicio ? new Date(dataInicio.toISOString().slice(0, 10) + 'T00:00:00-03:00') : null,
    fim: dataFim ? new Date(new Date(dataFim.toISOString().slice(0, 10) + 'T00:00:00-03:00').getTime() + 86_400_000) : null,
  };
}
