BEGIN;
SET LOCAL lock_timeout = '5s';
ALTER TABLE "pedidos" ADD COLUMN IF NOT EXISTS "numero_peito" INTEGER CHECK ("numero_peito" > 0);
ALTER TABLE "pedidos" ADD COLUMN IF NOT EXISTS "modo_numero_peito" TEXT NOT NULL DEFAULT 'INSCRICAO'
  CHECK ("modo_numero_peito" IN ('INSCRICAO', 'ENTREGA', 'ESCOLHA'));
CREATE UNIQUE INDEX IF NOT EXISTS "pedidos_nome_evento_numero_peito_key" ON "pedidos" ("nome_evento", "numero_peito");
COMMIT;
