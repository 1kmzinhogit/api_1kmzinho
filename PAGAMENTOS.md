# Confirmação de pagamentos

## Publicação

1. No ambiente da API, aplique a migração aditiva **antes** de publicar o código:

   ```sh
   npm run pagamentos:migrar
   ```

   O comando usa o banco definido no ambiente atual. Cria somente a tabela `fila_pagamentos` e seu índice, sem alterar pedidos existentes. A execução é idempotente. Para aplicar migrations pendentes e registrar o histórico do Prisma, use `npx prisma migrate deploy`.

2. Compile e publique a API com `npm run build` e `npm start`. O worker é iniciado pelo processo HTTP; mantenha uma instância ativa para evitar atrasos por suspensão do serviço.
3. Publique `1mzinho_site` e `adminFront`. Configure `API_URL`/`NEXT_PUBLIC_API_URL` do site e a URL da API já usada pelo painel.
4. Confirme `API_PUBLIC_URL`, `FRONTEND_URL`, `MP_ACCESS_TOKEN` e as credenciais de SMTP existentes. `API_PUBLIC_URL` deve apontar para o endereço HTTPS público da API.
5. Em ambiente de testes do Mercado Pago, confirme: retorno pendente, aprovação posterior, atualização automática, número de inscrição único, comprovante e reentrega do webhook. Não simule pagamentos contra produção.

## Comportamento

- O webhook grava o ID na fila antes do HTTP 200. Se o banco falhar, responde 500 para permitir reentrega. Consultas ao Mercado Pago, PDF e SMTP ficam fora do request.
- Tarefas usam leases de cinco minutos, `FOR UPDATE SKIP LOCKED`, token de posse e revisão. Após queda do processo, outro worker pode retomar a tarefa. Eventos recebidos durante o processamento preservam uma nova revisão.
- Workers separados processam webhooks e reconciliação a cada segundo; comprovantes a cada dois segundos. Cada caminho processa uma tarefa por vez por instância.
- A partir da meia-noite de Brasília após a corrida presencial, a API deixa de agendar e executar consultas automáticas ao Mercado Pago, inclusive pelo status público e por Minhas compras. Usa a data publicada ou a última publicação do catálogo. Para o KM Solidário, considera a prova em 17/12/2026. Eventos virtuais ou sem data mantêm as regras de consulta por idade do pedido. Webhooks e consultas administrativas manuais continuam disponíveis. O corte não altera pedidos.
- Pendentes dos últimos 30 dias entram na reconciliação em lotes de 50 a cada 30 segundos, com cursor. A recuperação consulta o Mercado Pago por referência exata e prioriza tentativas aprovadas. Falhas técnicas usam espera crescente entre 5 e 300 segundos. A consulta de um cliente antecipa uma tarefa existente para, no máximo, dez segundos após a solicitação, sujeita ao volume da fila.
- Aguardar pagamento é reagendamento normal, sem log de erro ou aumento de `tentativas`; falhas técnicas anteriores são limpas após uma consulta bem-sucedida. Até uma hora de idade, a consulta ocorre a cada 30 segundos. Sem pagamento identificado, passa para cinco minutos até um dia, uma hora entre um e sete dias, e seis horas entre sete e 30 dias. Quando existe pagamento identificado, o intervalo permanece em cinco minutos após a primeira hora.
- A partir de 30 dias de idade, uma consulta bem-sucedida sem aprovação encerra a tarefa em vez de reagendá-la. Isso também trata tarefas antigas já existentes na fila, sem migração adicional ou cancelamento do pedido. Webhooks continuam processando qualquer idade. Uma consulta em Minhas compras pode criar uma nova verificação de pedido antigo; uma aprovação encontrada nessa consulta ainda é registrada. Erros técnicos mantêm a tarefa para nova tentativa, inclusive em pedidos antigos, para evitar descartar uma confirmação por indisponibilidade do provedor.
- A confirmação valida referência, valor em centavos, BRL e recebedor da preferência. O estado e o comprovante são gravados/enfileirados na mesma transação. Eventos pendentes/rejeitados e outras tentativas não desfazem uma aprovação. Reembolso do mesmo pagamento continua permitido.
- A página de retorno consulta somente o estado do banco. Parâmetros da URL não autorizam confirmação. A referência UUID permite consultar somente o status, sem dados pessoais.
- Retorno e Minhas compras consultam a API a cada quatro segundos por até cinco minutos enquanto pendentes. As consultas pausam com a aba oculta. Depois desse prazo, o usuário pode consultar Minhas compras novamente. O painel atualiza pedidos a cada cinco segundos enquanto visível.
- Comprovantes usam os campos existentes de reserva e envio; erros de SMTP não desfazem a aprovação. Relatórios mantêm a recuperação periódica já existente. O envio de e-mail tem semântica de pelo menos uma tentativa: uma queda entre aceitação pelo SMTP e gravação do envio pode causar duplicação, sem duplicar a inscrição.

## Prevenção de reembolso após utilização

- A retirada registrada em `kitEntregueEm` bloqueia novas solicitações e estornos pela API, inclusive administrativos.
- A KM Solidário bloqueia reembolsos a partir de `2026-12-17T00:00:00-03:00`, mesmo quando o prazo de sete ou 30 dias ainda estiver aberto.
- Outras corridas presenciais do catálogo usam a data e o horário da publicação atual, ou da última publicação quando não estão publicadas. Sem horário, o bloqueio começa à meia-noite de Brasília. Eventos virtuais e eventos legados sem data no catálogo mantêm a regra por prazo e retirada do kit.
- A consulta do cliente informa a indisponibilidade e limita `dataLimiteReembolso` ao início do evento quando esse início ocorrer antes do prazo original. O instante inicial do evento já está bloqueado.
- O estorno confere o pedido sob bloqueio de linha até concluir a atualização financeira, impedindo retirada de kit ou outro estorno concorrente. `ignorarPrazo` não contorna os bloqueios por kit ou início do evento.
- Validação isolada, com banco e Mercado Pago simulados: `node --import tsx --test src/services/refundRules.test.ts src/services/refundProtection.test.ts`.

## Verificação e diagnóstico

```sh
npm run test:pagamentos
npm run build
```

Os testes isolam banco, Mercado Pago e SMTP. Não realizam transações financeiras nem substituem validação da migração e concorrência em PostgreSQL de homologação.

Nos logs, acompanhe `Webhook de pagamento persistido`, `Pagamento sincronizado`, `Falha na fila de pagamentos` e `Erro no sincronizador de pagamentos`. Compare `aprovadoEm` com os horários de recebimento e sincronização.

Consulta operacional, somente leitura:

```sql
SELECT tipo, COUNT(*) AS tarefas, MIN(criado_em) AS mais_antiga,
       MAX(tentativas) AS maior_numero_tentativas
FROM fila_pagamentos
GROUP BY tipo;

SELECT chave, tentativas, disponivel_em, bloqueado_ate, ultimo_erro
FROM fila_pagamentos
WHERE tentativas > 0
ORDER BY disponivel_em
LIMIT 50;
```

O pagamento ainda pode permanecer pendente no provedor. Os intervalos acima não garantem prazo de aprovação bancária. Se precisar reverter a versão da API, mantenha a tabela da fila para preservar tarefas e permitir retomada; não remova a tabela como parte de rollback.
