-- Estado isolado dos participantes fictícios. Não cria pedidos ou pagamentos.
CREATE TABLE IF NOT EXISTS atendimentos_kits_teste (
  id UUID PRIMARY KEY,
  dados JSONB NOT NULL DEFAULT '{}'::jsonb,
  atualizado_em TIMESTAMP(3) NOT NULL
);
