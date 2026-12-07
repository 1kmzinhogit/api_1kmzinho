BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE fila_pagamentos
  DROP CONSTRAINT IF EXISTS fila_pagamentos_tipo_check,
  ADD CONSTRAINT fila_pagamentos_tipo_check
    CHECK (tipo IN ('PAGAMENTO', 'RECONCILIAR', 'COMPROVANTE', 'CONFERIR'));

COMMIT;
