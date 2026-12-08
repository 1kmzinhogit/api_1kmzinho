ALTER TABLE pedidos ADD COLUMN IF NOT EXISTS kit_entregue_em TIMESTAMP(3);

-- Somente entregas fictícias do evento administrativo; não cria pedidos ou pagamentos.
CREATE TABLE IF NOT EXISTS entregas_kits_teste (
  id UUID PRIMARY KEY,
  kit_entregue_em TIMESTAMP(3) NOT NULL
);
