# API e worker separados

## Processos

| Modo | HTTP | Sincronização, comprovantes, relatórios automáticos e métricas |
| --- | --- | --- |
| `api` | Sim | Não |
| `worker` | Não | Sim |
| `all` | Sim | Sim |

`npm start` lê `PROCESS_ROLE`; o padrão `all` preserva implantações existentes durante a transição. Um argumento explícito tem prioridade sobre a variável:

```sh
npm run start:api
npm run start:worker
```

Ambos usam a mesma fila PostgreSQL, com reserva, token, revisão, retries e suspensão já existentes. O worker não abre porta HTTP e continua vivo com a fila vazia. Não há nova migração de banco.

Os processos verificam a conexão PostgreSQL antes de iniciar. Em `SIGTERM`/`SIGINT`, a API para de aceitar conexões novas e aguarda requests; o worker cancela timers e aguarda operações já iniciadas. O banco fecha após essa drenagem. `SHUTDOWN_TIMEOUT_MS` limita a espera, com padrão de 25 segundos; ao exceder, o processo sai com código 1 e tarefas com lease permanecem para retomada. O prazo da plataforma deve ser maior que o da aplicação. Reserva de comprovantes mantém seu prazo próprio, de dez minutos.

O isolamento cobre o processamento automático. Exportações PDF/Excel e conferências solicitadas diretamente por rotas HTTP continuam executando na API.

## Docker Compose

```sh
docker compose up -d --build
docker compose logs -f api_corrida worker
```

O serviço `migracoes` aplica migrations uma vez, antes de iniciar API e worker. Somente a API expõe uma porta. O processo Node recebe sinais diretamente; `init` cuida dos processos filhos e o Compose concede 30 segundos para parada. O build exclui `.env` e arquivos locais de planejamento.

## Implantação gradual no Render

1. Publique o código mantendo a API atual em `all`. Isso preserva o processamento sem depender de um serviço ainda inexistente.
2. Após revisar e autorizar o custo, crie o Background Worker usando `render.worker.yaml`. Selecione a mesma região da API e confira o plano antes de aplicar. O Blueprint define somente o novo worker, sem recriar a API.
3. Copie as configurações de banco, Mercado Pago e SMTP do serviço existente por um grupo de ambiente ou pelos campos secretos do Render. Não coloque credenciais no Git. O worker usa `node dist/server.js worker`, sem repetir migrations.
4. Confirme `Worker iniciado; papel=worker`, métricas da fila e processamento normal. Durante a transição, os workers antigos e novos compartilham os leases PostgreSQL. Relatórios automáticos mantêm sua reserva distribuída existente.
5. Somente após essa confirmação, altere `PROCESS_ROLE=api` no serviço HTTP e publique novamente. Preserve o comando padrão do Docker para aplicar migrations antes da API. Se o serviço usar comando personalizado, confira que ele inicia o papel `api`.
6. Mantenha uma réplica da API: a fila de checkout ainda é local. Comece com um worker e ajuste somente após medir fila, memória e conexões.

O limite atual é de até três conexões PostgreSQL por processo: API e worker podem usar até seis em regime normal. Em deploys sobrepostos, considere até doze, além de migrations e ferramentas administrativas. A separação não eleva a capacidade do banco automaticamente.

Em rollback operacional, retorne primeiro a API para `PROCESS_ROLE=all` e confirme seu processamento; só depois pare o worker. A fila persistente é compartilhada e não deve ser apagada.

Referências: [Background Workers](https://render.com/docs/background-workers), [Blueprints](https://render.com/docs/blueprint-spec) e [encerramento no Render](https://render.com/docs/deploys#graceful-shutdown). O preço deve ser conferido na [tabela do Render](https://render.com/pricing) antes de contratar o novo serviço.

## Observabilidade

O worker publica `Métricas da fila de pagamentos` a cada 60 segundos, com contagens por tipo: tarefas prontas, em execução, suspensas, maior atraso das tarefas prontas e memória RSS do processo. Não registra dados dos participantes. `WORKER_METRICS_INTERVAL_MS=0` desativa essa coleta. Uma tarefa aguardando pagamento, com disponibilidade futura, não entra no atraso das tarefas prontas.

Os logs de inicialização e encerramento identificam o papel. Monitore atraso crescente, tarefas suspensas e saídas por prazo excedido. `/health` permanece como liveness da API, com o cabeçalho `X-Process-Role` para confirmar `api` ou `all`; não mede a saúde do worker.

## Validação

```sh
npm run test:runtime
npm run build
npm run test:pagamentos
docker build -t api-1km-runtime:test .
npm run test:runtime:docker
```

O teste Docker não lê `.env`, usa credenciais sintéticas e cria PostgreSQL, API e worker em uma rede interna sem saída para Mercado Pago ou SMTP. Não acessa o banco real nem os containers já existentes. Remove somente recursos criados e identificados pelo próprio teste.

Os cenários cobrem API sem consumo da fila; worker sem HTTP; métricas; parada e reinício mantendo a API disponível; drenagem de tarefa bloqueada; interrupção abrupta com expiração de lease simulada no banco de teste; saída por prazo máximo sem excluir tarefa; e encerramento normal da API.
