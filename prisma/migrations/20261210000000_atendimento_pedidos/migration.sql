CREATE TABLE IF NOT EXISTS atendimentos_pedidos (
  id TEXT PRIMARY KEY,
  pedido_id TEXT NOT NULL,
  tipo TEXT NOT NULL,
  antes JSONB NOT NULL,
  depois JSONB NOT NULL,
  comprovante_conferido BOOLEAN NOT NULL DEFAULT FALSE,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS atendimentos_pedidos_pedido_id_idx ON atendimentos_pedidos(pedido_id);
