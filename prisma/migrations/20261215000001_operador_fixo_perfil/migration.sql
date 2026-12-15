BEGIN;
ALTER TABLE acessos_equipe_kits
  ADD COLUMN operador_nome_completo text,
  ADD COLUMN operador_cpf varchar(11),
  ADD CONSTRAINT acessos_equipe_operador_completo CHECK (
    (operador_nome_completo IS NULL AND operador_cpf IS NULL)
    OR (operador_nome_completo IS NOT NULL AND length(operador_nome_completo) BETWEEN 3 AND 150
      AND operador_cpf IS NOT NULL AND operador_cpf ~ '^[0-9]{11}$')
  );
-- Preserve only unambiguous identities. Shared profiles must identify their owner once.
WITH identidades_unicas AS (
  SELECT acesso_id, min(nome_completo) AS nome, min(cpf) AS cpf
  FROM identificacoes_entrega_kits
  GROUP BY acesso_id HAVING count(DISTINCT (nome_completo, cpf)) = 1
)
UPDATE acessos_equipe_kits AS acesso
SET operador_nome_completo = identidade.nome, operador_cpf = identidade.cpf
FROM identidades_unicas AS identidade WHERE acesso.id = identidade.acesso_id;
COMMIT;
