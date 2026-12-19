BEGIN;
CREATE TABLE identificacoes_entrega_kits (
  sessao_id uuid PRIMARY KEY,
  acesso_id uuid NOT NULL,
  nome_completo text NOT NULL CHECK (length(nome_completo) BETWEEN 3 AND 150),
  cpf varchar(11) NOT NULL CHECK (cpf ~ '^[0-9]{11}$'),
  identificado_em timestamptz NOT NULL DEFAULT now(),
  expira_em timestamptz NOT NULL
);
CREATE TABLE aprovacoes_entrega_kits (
  id uuid PRIMARY KEY,
  pedido_id text NOT NULL,
  nome_evento text NOT NULL,
  nome_participante text NOT NULL,
  codigo_pedido text,
  somente_teste boolean NOT NULL DEFAULT false,
  entregue_em timestamptz NOT NULL,
  perfil text NOT NULL CHECK (perfil IN ('admin', 'kit_delivery')),
  sessao_id uuid,
  acesso_id uuid,
  nome_operador text,
  cpf_operador varchar(11),
  CHECK (perfil = 'admin' OR (sessao_id IS NOT NULL AND acesso_id IS NOT NULL AND nome_operador IS NOT NULL AND cpf_operador IS NOT NULL)),
  UNIQUE (pedido_id, entregue_em)
);
CREATE INDEX aprovacoes_entrega_kits_data_idx ON aprovacoes_entrega_kits (entregue_em DESC, id);
CREATE INDEX aprovacoes_entrega_kits_acesso_idx ON aprovacoes_entrega_kits (acesso_id, entregue_em DESC);
COMMIT;
