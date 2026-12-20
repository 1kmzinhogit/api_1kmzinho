# Correção e recuperação da fila de pagamentos

## Causa confirmada

A busca de ordens (`MerchantOrder.search`) enviava `limit: 100`. Uma consulta real, somente leitura, retornou HTTP 400: `Limit cannot be greater than 50 for searches.` O limite passa a 50, preservando a paginação e a validação da preferência e referência.

O SDK rejeita algumas chamadas com objetos JSON em vez de `Error`. A fila agora preserva status, código e mensagem, com limite de 500 caracteres e filtragem de URLs, tokens, e-mails, CPF e UUID. Payloads e headers não são serializados.

## Comportamento e implantação

1. Compile e teste a versão antes da publicação.
2. Aplique `prisma/migrations/20261220000000_suspensao_fila_pagamentos/migration.sql` pelo fluxo de migrations usado no ambiente. A coluna `suspenso_em` precisa existir antes de iniciar esta versão. Docker já executa `prisma migrate deploy` no início; outros ambientes devem aplicar a migração antes da atualização dos processos.
3. Publique a API e acompanhe os alertas e o tamanho da fila. Esta alteração não publica nem migra produção automaticamente.

A migração é aditiva e reexecutável. Não zera tentativas antigas nem altera pedidos ou pagamentos. As tarefas legadas continuam elegíveis: se a tentativa com a correção funcionar, o worker conclui ou limpa as falhas e reagenda normalmente. Se falhar novamente e já tiver dez falhas, suspende para análise.

Após dez falhas técnicas consecutivas, a tarefa permanece na mesma tabela com `suspenso_em`, erro e contador preservados. O worker emite `ALERTA: tarefa de pagamento suspensa:` e deixa de buscá-la. Configure alerta operacional para esse evento e para tarefas suspensas, especialmente pagamentos e comprovantes. Não há notificação externa automática neste repositório.

Uma consulta bem-sucedida que apenas aguarda pagamento zera falhas; ela não consome tentativas técnicas. A varredura automática e consultas de status não removem a suspensão. Um novo webhook cria uma nova revisão, zera tentativas e reativa a tarefa correspondente. Falhas de revisões antigas não atrasam nem suspendem o evento novo.

Não exclua tarefas suspensas. Após corrigir a causa, simule um lote de retomada:

```sh
node scripts/reprocessar-fila-pagamentos.mjs --tipo RECONCILIAR --limite 50
```

Revise as contagens e aplique explicitamente:

```sh
node scripts/reprocessar-fila-pagamentos.mjs --tipo RECONCILIAR --limite 50 --aplicar
```

O script usa `DIRECT_URL` ou `DATABASE_URL` do ambiente, não chama Mercado Pago e não altera pedidos/pagamentos. Retoma somente tarefas suspensas, respeita leases ativos e permite no máximo 500 por execução. Preserva o último erro até a próxima conclusão e incrementa a revisão. Sem `--tipo`, considera todos os tipos, mantendo o limite do lote. Sem `--aplicar`, não escreve.

Diagnóstico somente leitura:

```sql
SELECT tipo, COUNT(*) AS tarefas,
       COUNT(*) FILTER (WHERE suspenso_em IS NOT NULL) AS suspensas,
       MAX(tentativas) AS maior_numero_tentativas
FROM fila_pagamentos GROUP BY tipo;
```

## Testes

```sh
node --import tsx --test src/services/paymentQueue.test.ts src/services/paymentReconciliationLimit.test.ts src/services/paymentQueue.integration.test.mjs
npm run test:pagamentos
npm run build
```

Com `TEST_DATABASE_URL` definido, o teste de integração usa uma tabela temporária na própria sessão PostgreSQL. Valida migração reexecutável, recuperação do legado, suspensão, retomada limitada e eventos concorrentes. Não altera tabelas persistentes nem chama Mercado Pago. Sem essa variável, a integração é ignorada; os demais testes continuam isolados.

Em rollback da API, mantenha a coluna. A versão antiga ignora `suspenso_em` e pode retomar tarefas suspensas; não dependa dessa proteção durante o rollback.
