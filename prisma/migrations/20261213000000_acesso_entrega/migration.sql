CREATE TABLE IF NOT EXISTS acesso_equipe_kits (
  id integer PRIMARY KEY CHECK (id = 1),
  enabled boolean NOT NULL DEFAULT false,
  password_hash text,
  revision integer NOT NULL DEFAULT 1
);
INSERT INTO acesso_equipe_kits (id) VALUES (1) ON CONFLICT (id) DO NOTHING;
