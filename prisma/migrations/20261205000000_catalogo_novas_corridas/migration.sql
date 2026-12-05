-- Additive migration: no changes to existing race, order or payment records.
CREATE TABLE IF NOT EXISTS catalogo_eventos (
  id TEXT PRIMARY KEY,
  nome TEXT NOT NULL UNIQUE,
  slug TEXT NOT NULL UNIQUE,
  rascunho JSONB NOT NULL,
  publicado JSONB,
  ultima_publicacao JSONB,
  versao INTEGER NOT NULL DEFAULT 1,
  publicado_em TIMESTAMPTZ,
  atualizado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS catalogo_eventos_nome_lower ON catalogo_eventos (lower(nome));
CREATE TABLE IF NOT EXISTS catalogo_lotes (
  id TEXT PRIMARY KEY,
  evento_id TEXT NOT NULL REFERENCES catalogo_eventos(id)
);
CREATE INDEX IF NOT EXISTS catalogo_lotes_evento_id ON catalogo_lotes(evento_id);
CREATE TABLE IF NOT EXISTS catalogo_midias (
  id TEXT PRIMARY KEY,
  hash TEXT NOT NULL UNIQUE,
  nome TEXT NOT NULL,
  mime TEXT NOT NULL CHECK (mime IN ('image/jpeg', 'image/png', 'image/webp', 'application/pdf')),
  conteudo BYTEA NOT NULL CHECK (octet_length(conteudo) BETWEEN 1 AND 5242880),
  original_bytes INTEGER NOT NULL CHECK (original_bytes BETWEEN 1 AND 5242880),
  url TEXT NOT NULL,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);
