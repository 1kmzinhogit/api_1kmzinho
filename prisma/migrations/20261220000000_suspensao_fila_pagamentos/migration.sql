BEGIN;
SET LOCAL lock_timeout = '5s';

-- Aditiva: tarefas antigas continuam elegíveis e recebem uma tentativa com a correção.
ALTER TABLE fila_pagamentos ADD COLUMN IF NOT EXISTS suspenso_em TIMESTAMPTZ;

COMMIT;
