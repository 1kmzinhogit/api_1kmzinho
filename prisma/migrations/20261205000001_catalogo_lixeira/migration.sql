-- Soft deletion keeps orders, media and historical catalog snapshots intact.
ALTER TABLE catalogo_eventos ADD COLUMN IF NOT EXISTS excluido_em TIMESTAMPTZ;
