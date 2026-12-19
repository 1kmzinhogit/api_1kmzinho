BEGIN;
ALTER TABLE aprovacoes_entrega_kits
  ADD COLUMN nome_terceiro text,
  ADD COLUMN cpf_terceiro varchar(11),
  ADD CONSTRAINT aprovacoes_terceiro_completo CHECK (
    (nome_terceiro IS NULL AND cpf_terceiro IS NULL) OR
    (nome_terceiro IS NOT NULL AND cpf_terceiro IS NOT NULL
      AND length(nome_terceiro) BETWEEN 3 AND 150 AND cpf_terceiro ~ '^[0-9]{11}$')
  );
COMMIT;
