# Reconciliação e conferência financeira na entrega

## Correções

- A conferência periódica inclui APROVADO, CANCELADO e REJEITADO com preferência e referência externa. Não exige um ID de pagamento já conhecido, permitindo descobrir uma tentativa posterior aprovada após Pix expirado sem webhook.
- Esses estados voltam a ficar elegíveis após cinco minutos sem conferência, em vez da janela anterior de 24 horas para aprovações. Pendentes antigos mantêm a recuperação histórica diária; a reconciliação adaptativa dos pendentes recentes continua independente.
- O scanner percorre blocos de 20 IDs com cursor, por padrão a cada dez segundos. Dois consumidores processam CONFERIR, com execução a cada segundo e sem sobreposição de lotes. A fila continua persistente, com deduplicação, leases, revisão, retries e suspensão; a varredura não reativa tarefas suspensas.
- Antes de registrar entrega real, a API consulta o pagamento no Mercado Pago e valida referência, valor, moeda e recebedor. Status não aprovado é sincronizado pelo fluxo idempotente existente e a baixa retorna HTTP 409. Falha da consulta ou ausência de referência verificável retorna HTTP 503 e não registra entrega.
- A chamada remota fica fora da transação da entrega. Uma aprovação inalterada não escreve timestamps, preservando a versão que o atendente conferiu. A baixa ainda exige status aprovado, kit não retirado e a versão original enviada pelo painel.
- Somente chamadas simultâneas para a mesma inscrição compartilham a consulta. Não há cache de aprovação para uma entrega posterior. O evento interno fictício mantém o fluxo isolado já existente.

## Configuração

| Variável | Padrão | Limites |
| --- | --- | --- |
| PAYMENT_RECHECK_INTERVAL_MS | 300000 | 1000 a 86400000 |
| PAYMENT_RECHECK_SCAN_INTERVAL_MS | 10000 | 1000 a 3600000 |
| PAYMENT_CHECK_CONCURRENCY | 2 | 1 a 2 |

Cinco minutos representam o tempo para voltar a ficar elegível, não um prazo máximo de confirmação. Varredura, fila, duração das chamadas e indisponibilidade do provedor adicionam espera. Os webhooks continuam sendo a confirmação principal e têm seu consumidor próprio. A conferência no momento da entrega protege a baixa mesmo antes de a reconciliação de fundo descobrir um estorno.

API e worker continuam no mesmo serviço Render, sem contratação adicional. Não há migração nova. O limite de conexões PostgreSQL por processo continua em três; a concorrência adicionada é limitada e as chamadas ao provedor não retêm transações de entrega.

## Impacto operacional

Uma entrega real passa a depender de o Mercado Pago responder à conferência. Em indisponibilidade, a orientação é aguardar e tentar novamente; não há liberação automática de kit baseada somente no estado antigo do banco. Não existe atomicidade entre uma consulta ao provedor externo e uma escrita posterior no PostgreSQL: um evento externo pode ocorrer depois da consulta. A mudança reduz essa janela, mas não representa garantia absoluta de consistência em qualquer falha distribuída.

O critério de reembolso parcial não foi alterado. Não foi criada uma tela de histórico completo de reembolsos concluídos. Os webhooks, as regras contra eventos atrasados, o número da inscrição, o envio idempotente de comprovantes e a auditoria de kits são preservados.

`GET /health` mantém o corpo e acrescenta `X-Payment-Delivery-Check: required`, permitindo confirmar a versão publicada. Acompanhe métricas da fila, tarefas suspensas e HTTP 503 na entrega. Havendo backlog, avalie volume e duração das consultas antes de reduzir intervalos.

## Validação

```sh
npm run test:conferencia
npm run test:pagamentos
npm run test:kits
npm run build
```

A validação integrada usa o painel compilado, API e worker reais e PostgreSQL descartável. Somente Mercado Pago e SMTP são fictícios; não há transações financeiras reais. O Docker de teste usa intervalos reduzidos de cinco segundos para elegibilidade e um segundo para varredura; os padrões de produção de cinco minutos e dez segundos são verificados nos testes unitários. Os tempos dessa simulação não são SLA de produção.

O roteiro integrado exige recuperação automática de cancelado e de estorno sem webhook, sem conferência manual ou alteração da idade dos registros. Também cobre estorno imediatamente antes da baixa com banco ainda aprovado, indisponibilidade do provedor, duplicatas e vinte entregas concorrentes com somente uma aceita. Instruções em `tests/payment-flow/README.md`.
