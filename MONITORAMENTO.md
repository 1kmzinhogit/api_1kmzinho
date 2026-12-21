# Monitoramento da API e dos pagamentos

O monitoramento inicia nos processos API e worker de `src/server.ts`, sem dependência ou assinatura adicional e sem migração de banco. Os logs aparecem no Render após publicar esta versão. Não há envio a Sentry ou outro serviço externo.

## O que pesquisar nos logs do Render

| Evento JSON | Conteúdo |
| --- | --- |
| `http_request` | Método, template da rota, status, duração e `requestId` gerado pela aplicação. |
| `monitoramento_resumo` | Contagens, falhas, duração média/máxima por grupo, CPU consumida na janela e memória RSS. Emitido a cada minuto. |
| `fila_pagamentos_resumo` | Total de tarefas, prontas, em execução, agendadas, suspensas e atraso da tarefa pronta mais antiga, por tipo. Emitido a cada minuto. |
| `monitoramento_falha_coleta` | A consulta das métricas da fila falhou; o processamento da API continua. |

Todos incluem horário UTC e PID. Em múltiplos processos ou réplicas, cada processo tem seus próprios contadores; a fotografia do banco representa a fila compartilhada. Os valores de CPU são milissegundos consumidos no intervalo, não porcentagem.

O grupo `http|painel|GET|/admin/pedidos/:id|200`, por exemplo, conta respostas do painel. As rotas usam os templates Express, nunca os valores de CPF, ID, nome de evento ou query string recebidos. Requisições encerradas antes de completar a resposta recebem status diagnóstico `499`; isso não significa que a API enviou HTTP 499 ao cliente. Requisições barradas antes de chegar à rota e URLs inexistentes usam `<sem_rota>`.

Os detalhes HTTP ficam limitados às primeiras 120 requisições por janela de um minuto, por processo. O resumo continua contabilizando todas, e informa `logsHttpOmitidos`. `/health` entra apenas no resumo. Há no máximo 256 grupos distintos mais o agregado `outros` por janela, limitando a memória dos contadores. Esses limites valem para o novo monitoramento; logs de negócio existentes continuam ativos.

Não são registrados corpo, cookies, cabeçalhos de autenticação, IP, User-Agent, query string ou respostas do Mercado Pago pelo novo monitoramento. O cabeçalho de resposta `X-Request-Id` permite localizar a linha HTTP correspondente. A categoria `painel` indica uma execução em rota `/admin/`, não uma comprovação da identidade de quem chamou.

## Distinguir entrada HTTP de consultas externas

- `http|...`: chamadas recebidas pela aplicação. Inclui `/health` local, que pode não aparecer no gráfico público de requisições do Render.
- `mercadopago|PAGAMENTO|Payment.get`: operação do SDK iniciada por uma tarefa de pagamento, normalmente enfileirada por webhook; recuperações de reembolso por lotação também usam essa fila.
- `mercadopago|RECONCILIAR|...`: recuperação automática de pagamento pendente.
- `mercadopago|CONFERIR|...`: conferência histórica de segurança.
- `mercadopago|painel|...` ou `mercadopago|publico|...`: operação iniciada durante uma requisição HTTP.
- `fila|TIPO|concluida`, `reagendada`, `falha` ou `suspensa`: resultado da execução de uma tarefa.
- `fila_ignorada|...`: tarefa antiga dispensada sem consultar o provedor.

As contagens do Mercado Pago representam operações lógicas do SDK, não cada tentativa HTTP interna do SDK, bytes transferidos ou quantidade de novas compras. Resumos com origem `interno` indicam execução fora dos contextos instrumentados. A duração representa a operação completa, incluindo a espera do SDK. Grupos diferentes têm unidades distintas e não devem ser somados como se fossem requisições HTTP.

## Gatilhos e limites da sincronização

O webhook existente continua sendo o gatilho principal: a API persiste a notificação na fila antes de responder. O worker consulta o Mercado Pago e valida referência, valor, moeda e recebedor. A confirmação não depende de atualizar o painel.

Pendentes mantêm recuperação com intervalo crescente e limite de idade já existente. Uma tarefa `RECONCILIAR` que encontrar o pedido aprovado, rejeitado ou cancelado termina sem consultar o Mercado Pago. O registro financeiro não é alterado por essa dispensa.

A conferência histórica de segurança passa do padrão anterior de cinco minutos para uma vez ao dia. Por padrão, seleciona até dez pedidos por minuto e processa uma tarefa histórica a cada cinco segundos, por processo. As variáveis PAYMENT_RECHECK_INTERVAL_MS, PAYMENT_RECHECK_SCAN_INTERVAL_MS, PAYMENT_CHECK_INTERVAL_MS e PAYMENT_CHECK_CONCURRENCY permitem ajustar os intervalos e a concorrência; aprovados mantêm o mínimo de 24 horas mesmo com configuração legada mais curta. O log de inicialização informa a configuração efetiva. Antes de consultar o provedor, verifica novamente o estado do pedido: aprovados conferidos nas últimas 24 horas são dispensados mesmo que uma tarefa anterior ainda exista na fila. Falhas técnicas continuam seguindo as novas tentativas e suspensão da fila. Cancelados e rejeitados, inclusive sem ID de pagamento conhecido, continuam elegíveis para a recuperação diária de aprovações que chegaram sem notificação.

Webhooks novos não são bloqueados pela janela diária. Conferência manual e a verificação obrigatória antes da entrega de kit mantêm suas regras existentes. Não foram modificadas as configurações da aplicação no portal do Mercado Pago: a entrega dos webhooks precisa estar funcionando. Se uma notificação falhar, a conferência histórica oferece recuperação posterior, não detecção imediata. A auditoria diária gera chamadas externas; ela não as elimina.

As verificações de estado reduzem trabalho obsoleto; não criam uma trava global por pedido. Um webhook e uma conferência que já começaram simultaneamente ainda podem consultar o mesmo pagamento. As proteções financeiras e de idempotência existentes permanecem responsáveis pela atualização segura.

## Validação local

Execute `npm run test:monitoramento` e `npm run build`. Os testes usam um servidor HTTP local e clientes simulados para banco e Mercado Pago, sem transações financeiras reais.
