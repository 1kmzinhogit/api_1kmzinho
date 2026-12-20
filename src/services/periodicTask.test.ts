import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { iniciarTarefaPeriodica } from './periodicTask.js';

test('timer não sobrepõe tarefa e parar aguarda conclusão sem iniciar outra', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  let liberar!: () => void;
  const operacao = new Promise<void>(resolve => { liberar = resolve; });
  let execucoes = 0;
  const parar = iniciarTarefaPeriodica(async () => { execucoes++; await operacao; }, 1000, () => assert.fail('erro inesperado'));
  await setImmediate();
  t.mock.timers.tick(10000);
  await setImmediate();
  assert.equal(execucoes, 1);
  let encerrada = false;
  const encerramento = parar().then(() => { encerrada = true; });
  await setImmediate();
  assert.equal(encerrada, false);
  liberar();
  await encerramento;
  t.mock.timers.tick(10000);
  await setImmediate();
  assert.equal(execucoes, 1);
  await parar();
});

test('falha é registrada e a próxima execução pode recuperar', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  let execucoes = 0;
  const erros: unknown[] = [];
  const parar = iniciarTarefaPeriodica(async () => {
    execucoes++;
    if (execucoes === 1) throw new Error('falha transitória');
  }, 1000, erro => { erros.push(erro); });
  await setImmediate();
  assert.equal(erros.length, 1);
  t.mock.timers.tick(1000);
  await setImmediate();
  assert.equal(execucoes, 2);
  assert.equal(erros.length, 1);
  await parar();
});

test('rejeita intervalos que provocariam loop acelerado ou overflow', () => {
  for (const intervalo of [0, -1, NaN, Infinity, 2147483648, 0.5]) {
    assert.throws(() => iniciarTarefaPeriodica(async () => {}, intervalo, () => {}));
  }
});
