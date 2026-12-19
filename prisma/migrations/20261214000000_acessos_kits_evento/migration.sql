BEGIN;
CREATE TABLE acessos_equipe_kits (
  id uuid PRIMARY KEY,
  nome text NOT NULL,
  nome_evento text,
  enabled boolean NOT NULL DEFAULT false,
  password_hash text NOT NULL,
  password_lookup text UNIQUE,
  revision integer NOT NULL DEFAULT 1,
  criado_em timestamptz NOT NULL DEFAULT now(),
  CHECK (NOT enabled OR nome_evento IS NOT NULL)
);
-- Preserve an existing password as an inactive card until an administrator assigns an event.
INSERT INTO acessos_equipe_kits (id, nome, password_hash)
SELECT '00000000-0000-4000-8000-000000000001', 'Equipe de entrega', password_hash
FROM acesso_equipe_kits WHERE id = 1 AND password_hash IS NOT NULL;
UPDATE acesso_equipe_kits SET enabled = false, password_hash = NULL, revision = revision + 1 WHERE id = 1;
COMMIT;
