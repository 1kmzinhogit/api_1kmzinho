import assert from 'node:assert/strict';
import { afterEach, mock, test } from 'node:test';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { comOrigemMonitorada, MonitoramentoOperacional, monitoramento, monitorarClienteMp } from './operationalMonitoring.js';

afterEach(() => mock.restoreAll());

test('HTTP usa template da rota, omite dados privados e conta cada resposta uma vez', async t => {
  const linhas: string[] = [];
  const monitor = new MonitoramentoOperacional(linha => linhas.push(linha));
  const app = express();
  app.use(monitor.middleware());
  app.get('/pedidos/:cpf', (_req, res) => res.sendStatus(200));
  app.get('/health', (_req, res) => res.sendStatus(200));
  const server = createServer(app);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const res = await fetch(`${base}/pedidos/12345678900?token=segredo`, {
    headers: { authorization: 'Bearer segredo', cookie: 'sessao=privada', 'user-agent': 'pessoa@exemplo.com' },
  });
  await res.text();
  assert.match(res.headers.get('x-request-id')!, /^[a-f0-9-]{36}$/);
  await (await fetch(`${base}/12345678900?token=segredo`)).text();
  await (await fetch(`${base}/health`)).text();
  monitor.resumo();
  assert.equal(linhas.length, 3, 'health aparece somente no resumo');
  const resumo = JSON.parse(linhas.at(-1)!);
  assert.equal(resumo.atividade.reduce((total: number, item: { total: number }) => total + item.total, 0), 3);
  assert.ok(resumo.atividade.some((item: { grupo: string }) => item.grupo.includes('/pedidos/:cpf')));
  assert.ok(resumo.atividade.some((item: { grupo: string }) => item.grupo.includes('<sem_rota>')));
  for (const privado of ['12345678900', 'segredo', 'privada', 'pessoa@exemplo.com']) assert.ok(!linhas.join('').includes(privado));
});

test('limita detalhes HTTP por janela, mantendo total agregado e memória limitada', () => {
  const linhas: string[] = [];
  const monitor = new MonitoramentoOperacional(linha => linhas.push(linha));
  const middleware = monitor.middleware();
  for (let i = 0; i < 130; i++) {
    const callbacks: Record<string, () => void> = {};
    const res = { setHeader() {}, once(evento: string, callback: () => void) { callbacks[evento] = callback; }, writableFinished: true, statusCode: 200 };
    middleware({ path: '/pedidos', method: 'GET', route: { path: '/pedidos' } } as never, res as never, () => {});
    callbacks.finish();
    callbacks.close();
  }
  monitor.resumo();
  const resumo = JSON.parse(linhas.at(-1)!);
  assert.equal(linhas.length, 121);
  assert.equal(resumo.logsHttpOmitidos, 10);
  assert.equal(resumo.atividade[0].total, 130);
  for (let i = 0; i < 1000; i++) monitor.registrar(`grupo${i}`, 1);
  monitor.resumo();
  const limitado = JSON.parse(linhas.at(-1)!);
  assert.equal(limitado.atividade.length, 257);
  assert.equal(limitado.atividade.reduce((total: number, item: { total: number }) => total + item.total, 0), 1000);
});

test('conexão encerrada registra 499 uma vez; falha de saída de logs não afeta o processamento', () => {
  const linhas: string[] = [];
  const monitor = new MonitoramentoOperacional(linha => linhas.push(linha));
  const callbacks: Record<string, () => void> = {};
  const res = { setHeader() {}, once(evento: string, callback: () => void) { callbacks[evento] = callback; }, writableFinished: false, statusCode: 200 };
  monitor.middleware()({ path: '/checkout', method: 'POST', route: { path: '/checkout' } } as never, res as never, () => {});
  callbacks.close();
  callbacks.finish();
  assert.equal(linhas.length, 1);
  assert.equal(JSON.parse(linhas[0]).status, 499);
  const falhando = new MonitoramentoOperacional(() => { throw new Error('stdout indisponível'); });
  assert.doesNotThrow(() => falhando.resumo());
});

test('SDK preserva argumentos, retorno, this, erro original e origem em operações concorrentes', async () => {
  const registros: unknown[][] = [];
  mock.method(monitoramento, 'registrar', (...args: unknown[]) => { registros.push(args); });
  const erro = { message: 'payload privado', payer: { cpf: '12345678900' } };
  const cliente = { marcador: 42, async get(id: string) {
    await new Promise(resolve => setImmediate(resolve));
    if (id === 'falha') throw erro;
    return { marcador: this.marcador, id };
  } };
  const monitorado = monitorarClienteMp(cliente, 'Payment');
  await Promise.all([
    comOrigemMonitorada('CONFERIR', async () => assert.deepEqual(await monitorado.get('ok'), { marcador: 42, id: 'ok' })),
    comOrigemMonitorada('PAGAMENTO', () => assert.rejects(monitorado.get('falha'), e => e === erro)),
  ]);
  assert.deepEqual(registros.map(r => [r[0], r[2]]).sort(), [
    ['mercadopago|CONFERIR|Payment.get', false], ['mercadopago|PAGAMENTO|Payment.get', true],
  ]);
  assert.ok(!JSON.stringify(registros).includes('12345678900'));
});
