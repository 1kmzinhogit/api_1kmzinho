# Validação integrada de pagamentos, reembolsos e kits

## Escopo e isolamento

O teste executa a API e o worker reais no modo supervisionado, PostgreSQL descartável e um build real do painel em Chromium. Somente Mercado Pago e SMTP são substituídos por serviços fictícios. Os webhooks passam pelo endpoint normal e a fila persistente é consumida pelo worker normal; não é usado `modoTeste` do webhook.

O orquestrador não lê `.env`. Cria containers com nomes únicos e credenciais sintéticas em uma rede Docker interna sem saída para serviços financeiros ou e-mail. O preload fictício recusa qualquer ambiente que não seja `test`, qualquer banco diferente de `db/flow_test` e qualquer token diferente do token sintético previsto. Não há cobranças ou estornos reais.

O schema nasce com Prisma DB Push, recebe as migrations de auditoria/acessos e dois detalhes legados presentes em produção: default de `solicitacoes_reembolso.atualizado_em` e índice único parcial por pedido com solicitação pendente. Esses detalhes foram confirmados por leitura de metadados; o teste não altera o banco real. Sua ausência no schema Prisma, por si só, não prova falha do reembolso em produção.

## Preparação

Compile o painel que deseja validar. O diretório padrão esperado pelo script é `../painel/dist`, relativo ao diretório onde o comando é executado. Defina `FLOW_PANEL_DIST` para outro build. Um build de produção usa `/api` na mesma origem; o servidor de teste encaminha essas chamadas à API isolada.

Na raiz da API:

```sh
docker build -t api-1km-flow:app .
docker build -f tests/payment-flow/Dockerfile.browser -t api-1km-flow:browser tests/payment-flow
npm run test:fluxo:docker
```

O segundo comando usa a imagem oficial Playwright com Chromium já instalado. Os builds precisam de acesso aos registros de pacotes/imagens. Depois de prontos, os containers de execução usam somente a rede interna.

Variáveis opcionais do orquestrador:

- `FLOW_PANEL_DIST`: caminho para os arquivos compilados do painel.
- `FLOW_ARTIFACTS_DIR`: destino de relatórios, screenshots, PDF sintético e logs; padrão `../artifacts`.
- `FLOW_ONLY_SCENARIOS`: executa somente cenários cujo nome contém esse texto. Exemplo: `Reembolso solicitado`.

Os recursos de teste são identificados por label e removidos após a execução. O teste remove somente containers, volumes anônimos e rede que ele próprio criou. Imagens e evidências permanecem para reprodução e inspeção.

## Cenários e evidências

1. Aprovação de pagamento, quatro webhooks duplicados, evento atrasado, número/data preservados, um comprovante por participante e PDF válido. Mede separadamente o tempo de atualização do banco e do painel.
2. Pix expirado: pedido cancelado, entrega bloqueada e ausência de indicação falsa de reembolso.
3. Nova tentativa aprovada: expiração repetida do Pix antigo não desfaz a aprovação válida.
4. Pagamento sem webhook: varredura e reconciliação automáticas atualizam banco e painel.
5. Solicitação pública de reembolso: estorno fictício, persistência de solicitação processada, indicação de data/hora, kit bloqueado e conferência das telas Pedidos/Reembolsos.
6. Entrega efetiva pela interface: baixa, auditoria, repetição bloqueada e estorno pela API bloqueado após retirada. Um estorno externo posterior é refletido sem apagar o histórico da entrega.
7. Vinte requests de entrega concorrentes: exatamente um aceito, dezenove conflitos e uma auditoria.
8. Nova tentativa aprovada sem webhook após cancelamento: exige recuperação automática, sem conferência manual.
9. Estorno externo sem webhook: exige recuperação automática sem alterar idade dos registros.
10. Estorno imediatamente antes da baixa, com banco ainda aprovado: a conferência síncrona bloqueia a entrega e atualiza o estado.
11. Indisponibilidade do provedor: HTTP 503 sem baixa ou auditoria de entrega.

Para validar a elegibilidade e a varredura sem aguardar minutos, o ambiente descartável usa `PAYMENT_RECHECK_INTERVAL_MS=5000` e `PAYMENT_RECHECK_SCAN_INTERVAL_MS=1000`. `environment.json` registra esses valores. Os padrões de produção são conferência diária, varredura de um minuto e um consumidor histórico a cada cinco segundos; aprovados respeitam 24 horas mesmo com configuração legada mais curta, cobertos por testes unitários; os tempos de recuperação do Docker não devem ser divulgados como prazo de produção.

`report.json` contém resultados e limitações; `environment.json` registra revisão da API e imagem; os PNGs registram a interface; `comprovante-teste.pdf` contém somente dados fictícios. Logs dos containers são salvos antes da limpeza.

Códigos de saída:

- `0`: cenários executados sem falhas ou limitações registradas.
- `1`: falha de preparação, asserção inesperada ou erro JavaScript no navegador.
- `2`: fluxo executado, mas limitações funcionais/temporais foram reproduzidas.

Uma limitação reproduzida não deve ser tratada como aprovação integral do produto. Os testes não comprovam liquidação bancária real, disponibilidade do Mercado Pago, todos os cadastros de corridas, reembolso parcial ou carga máxima de produção.
