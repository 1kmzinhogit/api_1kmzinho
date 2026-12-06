CREATE TABLE IF NOT EXISTS fila_pagamentos (
  chave TEXT PRIMARY KEY,
  tipo TEXT NOT NULL CHECK (tipo IN ('PAGAMENTO', 'RECONCILIAR', 'COMPROVANTE')),
  recurso TEXT NOT NULL,
  revisao INTEGER NOT NULL DEFAULT 1,
  tentativas INTEGER NOT NULL DEFAULT 0,
  disponivel_em TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  bloqueado_ate TIMESTAMPTZ,
  token TEXT,
  ultimo_erro TEXT,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS fila_pagamentos_disponivel_idx ON fila_pagamentos (tipo, disponivel_em);
