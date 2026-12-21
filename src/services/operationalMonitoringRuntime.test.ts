import assert from 'node:assert/strict';
import { afterEach, mock, test } from 'node:test';
import { monitoramento } from './operationalMonitoring.js';

process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = 'postgresql://test:test@127.0.0.1:1/test';
global.prismaGlobal = {
  $queryRaw: async () => { throw new Error('Consulta não simulada'); },
} as unknown as import('@prisma/client').PrismaClient;
const { prisma } = await import('../config/db.js');
const { coletarEstadoFila, iniciarMonitoramentoOperacional } = await import('./operationalMonitoringRuntime.js');

afterEach(() => mock.restoreAll());

test('coleta somente agregados da fila em uma consulta, sem IDs ou payloads', async () => {
  const fila = [{ tipo: 'PAGAMENTO', total: 3, prontas: 1, em_execucao: 1, agendadas: 0, suspensas: 1, atraso_segundos: 15 }];
  const query = mock.method(prisma, '$queryRaw', async () => fila);
  const emitir = mock.method(monitoramento, 'emitir', () => {});
  await coletarEstadoFila();
  assert.equal(query.mock.callCount(), 1);
  assert.deepEqual(emitir.mock.calls[0].arguments, ['fila_pagamentos_resumo', { fila }]);
  const sql = String(query.mock.calls[0].arguments[0]);
  assert.match(sql, /GROUP BY tipo/);
  assert.ok(!sql.includes('SELECT *'));
});

test('timer limita coleta a uma por vez, recupera após falha e pode ser encerrado', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  let falhar!: (erro: Error) => void;
  const query = mock.method(prisma, '$queryRaw', () => new Promise((_resolve, reject) => { falhar = reject; }));
  const emitir = mock.method(monitoramento, 'emitir', () => {});
  const resumo = mock.method(monitoramento, 'resumo', () => {});
  const parar = iniciarMonitoramentoOperacional();
  t.after(parar);
  t.mock.timers.tick(60_000);
  t.mock.timers.tick(60_000);
  assert.equal(query.mock.callCount(), 1, 'não sobrepõe consulta ainda em execução');
  falhar(new Error('conexão indisponível: segredo'));
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(emitir.mock.calls[0].arguments, ['monitoramento_falha_coleta', { componente: 'fila_pagamentos' }]);
  t.mock.timers.tick(60_000);
  assert.equal(query.mock.callCount(), 2);
  falhar(new Error('nova falha'));
  await new Promise(resolve => setImmediate(resolve));
  await parar();
  const antes = resumo.mock.callCount();
  t.mock.timers.tick(60_000);
  assert.equal(resumo.mock.callCount(), antes);
  assert.equal(query.mock.callCount(), 2);
});
