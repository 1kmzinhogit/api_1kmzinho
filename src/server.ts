import "./config/env.js";
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { iniciarRuntime, lerPrazoEncerramento, resolverPapelProcesso, type Encerrar } from './runtime.js';
import { descreverErroPagamento } from './services/paymentQueueRules.js';
import { supervisionarProcessos } from './supervisor.js';

let prisma: typeof import('./config/db.js')['prisma'] | undefined;
try {
  const papel = resolverPapelProcesso(process.argv[2], process.env.PROCESS_ROLE);
  const prazo = lerPrazoEncerramento(process.env.SHUTDOWN_TIMEOUT_MS);
  if (papel === 'all') {
    process.exitCode = await supervisionarProcessos(filho => spawn(process.execPath,
      [fileURLToPath(import.meta.url), filho], {
        stdio: 'inherit',
        env: { ...process.env, PROCESS_ROLE: filho, RUNTIME_LAYOUT: 'shared-container' },
      }), process, prazo);
  } else {
    const { prisma: banco } = await import('./config/db.js');
    prisma = banco;
    const encerrar = await iniciarRuntime(papel, {
      conectar: async () => { await banco.$connect(); await banco.$queryRaw`SELECT 1`; },
      desconectar: () => banco.$disconnect(),
      iniciarApi: async () => {
        const { iniciarMonitoramentoOperacional } = await import('./services/operationalMonitoringRuntime.js');
        const { app } = await import('./app.js');
        app.locals.processRole = papel;
        app.locals.processLayout = process.env.RUNTIME_LAYOUT ?? 'standalone';
        const porta = Number(process.env.PORT) || 3000;
        return new Promise<Encerrar>((resolve, reject) => {
          const servidor = app.listen(porta, () => {
            console.log(`Servidor rodando na porta ${porta}; papel=${papel}`);
            const pararMonitoramento = iniciarMonitoramentoOperacional({ coletarFila: false });
            resolve(async () => {
              await new Promise<void>((concluido, falhou) => {
                servidor.close(erro => erro ? falhou(erro) : concluido());
              });
              await pararMonitoramento();
            });
          });
          servidor.once('error', reject);
        });
      },
      iniciarWorker: async () => {
        const { iniciarMonitoramentoOperacional } = await import('./services/operationalMonitoringRuntime.js');
        const { iniciarSincronizacaoPagamentos } = await import('./services/paymentSyncScheduler.js');
        const { iniciarVerificadorRelatoriosDeLote } = await import('./services/loteNotificationScheduler.js');
        const { iniciarMetricasWorker } = await import('./services/workerMetrics.js');
        const tarefas: Encerrar[] = [];
        try {
          tarefas.push(iniciarSincronizacaoPagamentos());
          tarefas.push(iniciarVerificadorRelatoriosDeLote());
          tarefas.push(iniciarMonitoramentoOperacional({ coletarFila: false }));
          tarefas.push(iniciarMetricasWorker());
        } catch (erro) {
          await Promise.allSettled(tarefas.map(parar => parar()));
          throw erro;
        }
        console.info(`Worker iniciado; papel=${papel}; limite de conexões por processo=3`);
        return async () => { await Promise.all(tarefas.map(parar => parar())); };
      },
    });
    let finalizando = false;
    const finalizar = (sinal: string) => {
      if (finalizando) return;
      finalizando = true;
      console.info(`Encerramento iniciado; papel=${papel}; sinal=${sinal}`);
      const limite = setTimeout(() => {
        console.error(`Prazo de encerramento excedido; papel=${papel}; tarefas retomam pelo lease.`);
        process.exit(1);
      }, prazo);
      void encerrar().then(() => {
        clearTimeout(limite);
        console.info(`Encerramento concluído; papel=${papel}`);
        process.exitCode = 0;
      }, erro => {
        clearTimeout(limite);
        console.error('Falha ao encerrar processo:', descreverErroPagamento(erro));
        process.exitCode = 1;
      });
    };
    process.on('SIGTERM', () => finalizar('SIGTERM'));
    process.on('SIGINT', () => finalizar('SIGINT'));
  }
} catch (erro) {
  console.error('Falha ao iniciar processo:', descreverErroPagamento(erro));
  await prisma?.$disconnect().catch(() => {});
  process.exitCode = 1;
}
