BEGIN;

-- Impede novas compras durante a leitura inicial, sem alterar pedidos existentes.
LOCK TABLE pedidos IN SHARE ROW EXCLUSIVE MODE;

CREATE TABLE IF NOT EXISTS contadores_codigo_pedido (
  nome_evento TEXT NOT NULL,
  lote TEXT NOT NULL,
  sequencial BIGINT NOT NULL CHECK (sequencial >= 0),
  PRIMARY KEY (nome_evento, lote)
);

-- Sustenta a ordenação dos blocos de busca, com ou sem filtro de evento.
CREATE INDEX IF NOT EXISTS pedidos_busca_cursor_idx ON pedidos (criado_em DESC, id DESC);
CREATE INDEX IF NOT EXISTS pedidos_evento_busca_cursor_idx ON pedidos (nome_evento, criado_em DESC, id DESC);

-- Executado uma vez na implantação, em vez de reler o lote em cada checkout.
WITH numeros AS (
  SELECT nome_evento, lote, codigo_pedido,
    COALESCE(substring(lote FROM '[0-9]+'), '1')::numeric::text AS numero
  FROM pedidos
), prefixos AS (
  SELECT *, lpad(numero, GREATEST(2, length(numero)), '0') AS prefixo
  FROM numeros
), sufixos AS (
  SELECT nome_evento, lote,
    CASE WHEN starts_with(codigo_pedido, prefixo)
      THEN substring(codigo_pedido FROM length(prefixo) + 1) END AS sufixo
  FROM prefixos
), validos AS (
  SELECT nome_evento, lote,
    CASE WHEN sufixo ~ '^[0-9]{1,18}$' THEN sufixo::bigint ELSE 0 END AS sequencial
  FROM sufixos
)
INSERT INTO contadores_codigo_pedido (nome_evento, lote, sequencial)
SELECT nome_evento, lote, MAX(sequencial) FROM validos GROUP BY nome_evento, lote
ON CONFLICT (nome_evento, lote) DO UPDATE
  SET sequencial = GREATEST(contadores_codigo_pedido.sequencial, EXCLUDED.sequencial);

-- Mantém o contador atualizado enquanto a versão anterior da API ainda cria
-- pedidos. O código novo já incrementou o contador na mesma transação.
CREATE OR REPLACE FUNCTION sincronizar_contador_codigo_pedido() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  numero TEXT;
  prefixo TEXT;
  sufixo TEXT;
BEGIN
  numero := COALESCE(substring(NEW.lote FROM '[0-9]+'), '1')::numeric::text;
  prefixo := lpad(numero, GREATEST(2, length(numero)), '0');
  IF starts_with(NEW.codigo_pedido, prefixo) THEN
    sufixo := substring(NEW.codigo_pedido FROM length(prefixo) + 1);
    IF sufixo ~ '^[0-9]{1,18}$' THEN
      INSERT INTO contadores_codigo_pedido (nome_evento, lote, sequencial)
      VALUES (NEW.nome_evento, NEW.lote, sufixo::bigint)
      ON CONFLICT (nome_evento, lote) DO UPDATE
        SET sequencial = EXCLUDED.sequencial
        WHERE contadores_codigo_pedido.sequencial < EXCLUDED.sequencial;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'pedidos'::regclass AND tgname = 'pedidos_sincronizar_contador_codigo') THEN
    CREATE TRIGGER pedidos_sincronizar_contador_codigo
      AFTER INSERT OR UPDATE OF nome_evento, lote, codigo_pedido ON pedidos
      FOR EACH ROW EXECUTE FUNCTION sincronizar_contador_codigo_pedido();
  END IF;
END;
$$;

COMMIT;
