import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import type { ChildProcess } from 'node:child_process';
import { test } from 'node:test';
import { supervisionarProcessos } from './supervisor.js';

class Filho extends EventEmitter {
  pid: number;
  sinais: NodeJS.Signals[] = [];
  constructor(pid: number) { super(); this.pid = pid; }
  kill(sinal: NodeJS.Signals) { this.sinais.push(sinal); return true; }
  sair(codigo: number | null = 0, sinal: NodeJS.Signals | null = null) { this.emit('exit', codigo, sinal); }
}

function preparar(t: import('node:test').TestContext) {
  t.mock.method(console, 'info', () => {});
  t.mock.method(console, 'error', () => {});
  const sinais = new EventEmitter();
  const api = new Filho(11);
  const worker = new Filho(22);
  const papeis: string[] = [];
  const criar = (papel: 'api' | 'worker') => {
    papeis.push(papel);
    return (papel === 'api' ? api : worker) as unknown as ChildProcess;
  };
  return { sinais, api, worker, papeis, criar };
}

test('supervisor cria API e worker uma vez, encaminha SIGTERM e aguarda ambos', async t => {
  const { sinais, api, worker, papeis, criar } = preparar(t);
  const resultado = supervisionarProcessos(criar, sinais, 100);
  assert.deepEqual(papeis, ['api', 'worker']);
  sinais.emit('SIGTERM');
  sinais.emit('SIGINT');
  assert.deepEqual(api.sinais, ['SIGTERM']);
  assert.deepEqual(worker.sinais, ['SIGTERM']);
  let terminou = false;
  void resultado.then(() => { terminou = true; });
  worker.sair();
  await Promise.resolve();
  assert.equal(terminou, false);
  api.sair();
  assert.equal(await resultado, 0);
  assert.equal(sinais.listenerCount('SIGTERM'), 0);
  assert.equal(sinais.listenerCount('SIGINT'), 0);
});

for (const codigo of [0, 1]) {
  test(`saída inesperada do worker com código ${codigo} encerra conjunto com falha`, async t => {
    const { sinais, api, worker, criar } = preparar(t);
    const resultado = supervisionarProcessos(criar, sinais, 100);
    worker.sair(codigo);
    assert.deepEqual(api.sinais, ['SIGTERM']);
    api.sair();
    assert.equal(await resultado, 1);
  });
}

test('SIGINT também aguarda encerramento normal dos filhos', async t => {
  const { sinais, api, worker, criar } = preparar(t);
  const resultado = supervisionarProcessos(criar, sinais, 100);
  sinais.emit('SIGINT');
  assert.deepEqual(api.sinais, ['SIGINT']);
  assert.deepEqual(worker.sinais, ['SIGINT']);
  api.sair(); worker.sair();
  assert.equal(await resultado, 0);
});

test('filhos que excedem prazo recebem SIGKILL e supervisor informa falha', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { sinais, api, worker, criar } = preparar(t);
  const resultado = supervisionarProcessos(criar, sinais, 100);
  sinais.emit('SIGTERM');
  t.mock.timers.tick(2100);
  assert.deepEqual(api.sinais, ['SIGTERM', 'SIGKILL']);
  assert.deepEqual(worker.sinais, ['SIGTERM', 'SIGKILL']);
  api.sair(null, 'SIGKILL'); worker.sair(null, 'SIGKILL');
  assert.equal(await resultado, 1);
});

test('falha ao criar worker encerra API já iniciada', async t => {
  const { sinais, api, criar } = preparar(t);
  const resultado = supervisionarProcessos(papel => {
    if (papel === 'worker') throw new Error('spawn indisponível');
    return criar(papel);
  }, sinais, 100);
  assert.deepEqual(api.sinais, ['SIGTERM']);
  api.sair();
  assert.equal(await resultado, 1);
});

test('erro assíncrono de spawn não deixa o outro filho funcionando sozinho', async t => {
  const { sinais, api, worker, criar } = preparar(t);
  const resultado = supervisionarProcessos(criar, sinais, 100);
  worker.emit('error', new Error('spawn falhou'));
  assert.deepEqual(api.sinais, ['SIGTERM']);
  api.sair();
  assert.equal(await resultado, 1);
});

test('falha antes de criar qualquer filho limpa sinais e conclui', async t => {
  const { sinais } = preparar(t);
  assert.equal(await supervisionarProcessos(() => { throw new Error('spawn falhou'); }, sinais, 100), 1);
  assert.equal(sinais.listenerCount('SIGTERM'), 0);
});
