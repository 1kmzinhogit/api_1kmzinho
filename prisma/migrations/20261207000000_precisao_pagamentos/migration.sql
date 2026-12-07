BEGIN;

ALTER TABLE pedidos
  ADD COLUMN IF NOT EXISTS aprovado_em TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS pagamento_verificado_em TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS pagamento_sincronizado_em TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS resultado_verificacao_pagamento TEXT;

-- Respostas antigas ou incompletas não podem impedir a recuperação do restante.
CREATE OR REPLACE FUNCTION pg_temp.data_aprovacao(valor TEXT) RETURNS TIMESTAMPTZ
LANGUAGE plpgsql AS $$
BEGIN
  IF valor !~ '^\d{4}-\d{2}-\d{2}T.*(Z|[+-]\d{2}:\d{2})$' THEN RETURN NULL; END IF;
  RETURN NULLIF(valor, '')::timestamptz;
EXCEPTION WHEN invalid_datetime_format OR datetime_field_overflow THEN
  RETURN NULL;
END;
$$;

UPDATE pedidos p SET aprovado_em = datas.aprovado_em
FROM (
  SELECT id_pedido, MIN(pg_temp.data_aprovacao(resposta_raw->>'date_approved')) AS aprovado_em
  FROM pagamentos WHERE status IN ('APROVADO', 'CANCELADO') GROUP BY id_pedido
) datas
WHERE p.id = datas.id_pedido AND p.aprovado_em IS NULL AND datas.aprovado_em IS NOT NULL;

-- Sem alterar status, criação ou comprovantes. A fila existente consulta os dados faltantes após a publicação.
COMMIT;
