import { randomUUID } from 'node:crypto';
import { eventoEncerradoParaPagamento } from './paymentEventCutoff.js';
import type { Prisma } from '@prisma/client';
import { prisma } from '../config/db.js';
import { atrasoNovaTentativa } from './paymentSyncRules.js';
import { descreverErroPagamento, MAX_TENTATIVAS_PAGAMENTO } from './paymentQueueRules.js';
import { comOrigemMonitorada, monitoramento } from './operationalMonitoring.js';

export type TipoTarefaPagamento = 'PAGAMENTO' | 'RECONCILIAR' | 'COMPROVANTE' | 'CONFERIR';
type Client = Pick<Prisma.TransactionClient, '$executeRaw'>;
type Job = { chave: string; tipo: TipoTarefaPagamento; recurso: string; revisao: number; tentativas: number; token: string };
export type ReagendamentoPagamento = { repetirEmSegundos: number };

export async function enfileirarPagamento(tipo: TipoTarefaPagamento, recurso: string, client: Client = prisma, novoEvento = false) {
  const chave = `${tipo}:${recurso}`;
  if (novoEvento) {
    await client.$executeRaw`INSERT INTO fila_pagamentos (chave, tipo, recurso) VALUES (${chave}, ${tipo}, ${recurso})
      ON CONFLICT (chave) DO UPDATE SET revisao = fila_pagamentos.revisao + 1, disponivel_em = NOW(),
        tentativas = 0, suspenso_em = NULL`;
  } else {
    await client.$executeRaw`INSERT INTO fila_pagamentos (chave, tipo, recurso) VALUES (${chave}, ${tipo}, ${recurso}) ON CONFLICT (chave) DO NOTHING`;
  }
}

export async function solicitarReconciliacao(idPedido: string, nomeEvento: string) {
  if (await eventoEncerradoParaPagamento(nomeEvento)) return;
  const chave = `RECONCILIAR:${idPedido}`;
  await prisma.$executeRaw`INSERT INTO fila_pagamentos (chave, tipo, recurso) VALUES (${chave}, 'RECONCILIAR', ${idPedido})
    ON CONFLICT (chave) DO UPDATE SET disponivel_em = LEAST(fila_pagamentos.disponivel_em, NOW() + INTERVAL '10 seconds')`;
}

export async function executarTarefaPagamento(tipos: TipoTarefaPagamento[], processar: (job: Job) => Promise<void | ReagendamentoPagamento>) {
  const token = randomUUID();
  const jobs = await prisma.$queryRaw<Job[]>`UPDATE fila_pagamentos SET token = ${token}, bloqueado_ate = NOW() + INTERVAL '5 minutes'
    WHERE chave = (SELECT chave FROM fila_pagamentos WHERE tipo = ANY(${tipos}::text[]) AND suspenso_em IS NULL AND disponivel_em <= NOW()
      AND (bloqueado_ate IS NULL OR bloqueado_ate < NOW()) ORDER BY disponivel_em, criado_em LIMIT 1 FOR UPDATE SKIP LOCKED)
    RETURNING *`;
  const job = jobs[0];
  if (!job) return false;
  const inicio = performance.now();
  let resultadoMonitoramento = 'concluida';
  try {
    const resultado = await comOrigemMonitorada(job.tipo, () => processar(job));
    if (resultado) {
      resultadoMonitoramento = 'reagendada';
      const atraso = resultado.repetirEmSegundos;
      if (!Number.isFinite(atraso) || atraso <= 0) throw new Error('Intervalo de reconciliação inválido.');
      // Aguardar pagamento é operação normal: não acumula falhas técnicas.
      await prisma.$executeRaw`UPDATE fila_pagamentos SET tentativas = 0, ultimo_erro = NULL,
        disponivel_em = NOW() + ${atraso} * INTERVAL '1 second'
        WHERE chave = ${job.chave} AND token = ${token} AND revisao = ${job.revisao}`;
    } else {
      await prisma.$executeRaw`DELETE FROM fila_pagamentos WHERE chave = ${job.chave} AND token = ${token} AND revisao = ${job.revisao}`;
    }
    // Outro webhook pode ter chegado enquanto o recurso era consultado.
    await prisma.$executeRaw`UPDATE fila_pagamentos SET token = NULL, bloqueado_ate = NULL WHERE chave = ${job.chave} AND token = ${token}`;
  } catch (error) {
    resultadoMonitoramento = 'falha';
    const mensagem = descreverErroPagamento(error);
    const atraso = atrasoNovaTentativa(job.tentativas);
    const suspender = job.tentativas + 1 >= MAX_TENTATIVAS_PAGAMENTO;
    if (suspender) resultadoMonitoramento = 'suspensa';
    const atualizadas = await prisma.$executeRaw`UPDATE fila_pagamentos SET token = NULL, bloqueado_ate = NULL, tentativas = tentativas + 1,
      suspenso_em = CASE WHEN ${suspender} THEN NOW() ELSE NULL END,
      ultimo_erro = ${mensagem.slice(0, 500)}, disponivel_em = NOW() + ${atraso} * INTERVAL '1 second'
      WHERE chave = ${job.chave} AND token = ${token} AND revisao = ${job.revisao}`;
    // Uma revisão nova não herda a falha nem a suspensão da operação anterior.
    await prisma.$executeRaw`UPDATE fila_pagamentos SET token = NULL, bloqueado_ate = NULL WHERE chave = ${job.chave} AND token = ${token}`;
    if (atualizadas) {
      console.error(suspender ? 'ALERTA: tarefa de pagamento suspensa:'
        : job.tentativas >= 2 ? 'ALERTA: falhas repetidas na fila de pagamentos:' : 'Falha na fila de pagamentos:',
      { chave: job.chave, tentativa: job.tentativas + 1, suspensa: suspender, erro: mensagem });
    }
  } finally {
    monitoramento.registrar(`fila|${job.tipo}|${resultadoMonitoramento}`, performance.now() - inicio,
      resultadoMonitoramento === 'falha' || resultadoMonitoramento === 'suspensa');
  }
  return true;
}
