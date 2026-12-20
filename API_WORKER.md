# API e worker separados

## Processos

| Modo | HTTP | Sincronização, comprovantes, relatórios automáticos e métricas |
| --- | --- | --- |
| `api` | Sim | Não |
| `worker` | Não | Sim |
| `all` | Sim, em um processo filho | Sim, em outro processo filho |

`npm start` lê `PROCESS_ROLE`; o padrão `all` inicia um supervisor com dois processos Node no mesmo container: um `api` e um `worker`. Esse é o modelo para aproveitar o serviço Render existente, sem contratar outro serviço. O supervisor não abre conexão com o banco nem recebe HTTP. Um argumento explícito tem prioridade sobre a variável:

```sh
npm run start:api
npm run start:worker
```

Ambos usam a mesma fila PostgreSQL, com reserva, token, revisão, retries e suspensão já existentes. O worker não abre porta HTTP e continua vivo com a fila vazia. Não há nova migração de banco.

O serviço continua compartilhando CPU, memória, reinícios e limite de instâncias. Separar processos isola os event loops, mas não aumenta os recursos do plano. Se qualquer filho encerrar inesperadamente, o supervisor sinaliza o outro e sai com código 1, permitindo que a plataforma reinicie o conjunto. Isso evita manter HTTP saudável com o processamento de pagamentos parado. O supervisor encaminha `SIGTERM`/`SIGINT` e aguarda ambos, concedendo dois segundos além do prazo dos filhos antes de forçar sua saída.

Os processos verificam a conexão PostgreSQL antes de iniciar. Em `SIGTERM`/`SIGINT`, a API para de aceitar conexões novas e aguarda requests; o worker cancela timers e aguarda operações já iniciadas. O banco fecha após essa drenagem. `SHUTDOWN_TIMEOUT_MS` limita a espera, com padrão de 25 segundos; ao exceder, o processo sai com código 1 e tarefas com lease permanecem para retomada. O prazo da plataforma deve ser maior que o da aplicação. Reserva de comprovantes mantém seu prazo próprio, de dez minutos.

O isolamento cobre o processamento automático. Exportações PDF/Excel e conferências solicitadas diretamente por rotas HTTP continuam executando na API.

## Docker Compose

Mesmo modelo do serviço Render existente, com um container de aplicação e dois processos:

```sh
docker compose -f docker-compose.shared.yml up -d --build
docker compose -f docker-compose.shared.yml logs -f app
```

Esse Compose limita o container a 512 MB e 0,5 CPU para simular os recursos do plano. O PostgreSQL continua sendo o banco configurado no ambiente.

Para executar API e worker em containers distintos:

```sh
docker compose up -d --build
docker compose logs -f api_corrida worker
```

O serviço `migracoes` aplica migrations uma vez, antes de iniciar API e worker. Somente a API expõe uma porta. O processo Node recebe sinais diretamente; `init` cuida dos processos filhos e o Compose concede 30 segundos para parada. O build exclui `.env` e arquivos locais de planejamento.

## Usar o serviço Render existente

1. Publique o código no serviço atual e preserve o comando padrão do Docker. Migrations continuam sendo aplicadas uma vez, antes do supervisor.
2. Use `PROCESS_ROLE=all` ou deixe a variável ausente. Se houver comando personalizado, ele deve iniciar `node dist/server.js` ou `npm start`, sem o argumento `api`.
3. Confirme os logs `Subprocesso iniciado; papel=api` e `Subprocesso iniciado; papel=worker`, com PIDs diferentes.
4. Consulte `/health`: o corpo continua `{ "ok": true }`, com `X-Process-Role: api` e `X-Process-Layout: shared-container`. Confirme também as métricas e o consumo da fila.
5. Mantenha uma réplica do serviço: a fila de checkout ainda é local ao processo da API. Monitore a memória total do container e a fila antes de ajustar recursos.

Esse fluxo não cria Background Worker, não usa o Blueprint e não contrata um plano adicional. O arquivo `render.worker.yaml` permanece somente como alternativa futura para serviços independentes, sujeita a contratação separada.

O limite atual é de até três conexões PostgreSQL por processo: API e worker podem usar até seis em regime normal. Em deploys sobrepostos, considere até doze, além de migrations e ferramentas administrativas. A separação não eleva a capacidade do banco automaticamente.

Em rollback, publique a versão anterior mantendo `PROCESS_ROLE=all`; ela volta ao processamento integrado anterior. A fila persistente não deve ser apagada. Para migrar futuramente para serviços independentes, ative primeiro um worker externo, confirme seu processamento e somente depois altere o serviço HTTP para `PROCESS_ROLE=api`.

Referências: [Background Workers](https://render.com/docs/background-workers), [Blueprints](https://render.com/docs/blueprint-spec) e [encerramento no Render](https://render.com/docs/deploys#graceful-shutdown). O preço deve ser conferido na [tabela do Render](https://render.com/pricing) antes de contratar o novo serviço.

## Observabilidade

O worker publica `Métricas da fila de pagamentos` a cada 60 segundos, com contagens por tipo: tarefas prontas, em execução, suspensas, maior atraso das tarefas prontas e memória RSS do processo. Não registra dados dos participantes. `WORKER_METRICS_INTERVAL_MS=0` desativa essa coleta. Uma tarefa aguardando pagamento, com disponibilidade futura, não entra no atraso das tarefas prontas.

Os logs de inicialização e encerramento identificam o papel. Monitore atraso crescente, tarefas suspensas e saídas por prazo excedido. `/health` permanece como liveness da API; `X-Process-Layout: shared-container` identifica o modelo compartilhado e `standalone` identifica um processo independente. O supervisor encerra o conjunto se um filho morrer, mas uma tarefa apenas lenta exige monitorar as métricas da fila.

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

O mesmo teste valida o container compartilhado limitado a 512 MB e 0,5 CPU: dois PIDs Node distintos, HTTP e fila funcionando, drenagem pelo supervisor, falha de cada filho, reinício e `SIGINT`. A memória registrada é de um cenário sintético leve; não representa capacidade sob pico de compras ou geração de relatórios.
