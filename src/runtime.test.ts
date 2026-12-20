import assert from 'node:assert/strict';
import { test } from 'node:test';
import { iniciarRuntime, lerPrazoEncerramento, resolverPapelProcesso } from './runtime.js';

test('papel explícito tem prioridade; padrão compatível preserva processamento', () => {
  assert.equal(resolverPapelProcesso(), 'all');
  assert.equal(resolverPapelProcesso(undefined, 'api'), 'api');
  assert.equal(resolverPapelProcesso('worker', 'api'), 'worker');
  for (const valor of ['', 'API', 'outro']) assert.throws(() => resolverPapelProcesso(valor));
  assert.equal(lerPrazoEncerramento(), 25000);
  for (const valor of ['0', '-1', 'NaN', 'Infinity', '250001', '1.5']) assert.throws(() => lerPrazoEncerramento(valor));
});

for (const papel of ['api', 'worker', 'all'] as const) {
  test(`${papel} inicia somente seus componentes e encerra banco por último`, async () => {
    const eventos: string[] = [];
    const parar = await iniciarRuntime(papel, {
      conectar: async () => { eventos.push('conectar'); },
      desconectar: async () => { eventos.push('desconectar'); },
      iniciarApi: async () => { eventos.push('api'); return async () => { eventos.push('parar-api'); }; },
      iniciarWorker: async () => { eventos.push('worker'); return async () => { eventos.push('parar-worker'); }; },
    });
    assert.deepEqual(eventos, ['conectar', ...(papel !== 'worker' ? ['api'] : []), ...(papel !== 'api' ? ['worker'] : [])]);
    await Promise.all([parar(), parar()]);
    assert.equal(eventos.filter(evento => evento === 'desconectar').length, 1);
    assert.equal(eventos.at(-1), 'desconectar');
    assert.equal(eventos.filter(evento => evento === 'parar-worker').length, papel === 'api' ? 0 : 1);
  });
}

test('shutdown aguarda tarefas em andamento antes de desconectar', async () => {
  let liberar!: () => void;
  let desconectado = false;
  const emAndamento = new Promise<void>(resolve => { liberar = resolve; });
  const parar = await iniciarRuntime('worker', {
    conectar: async () => {}, desconectar: async () => { desconectado = true; },
    iniciarApi: async () => { assert.fail('worker não inicia HTTP'); },
    iniciarWorker: async () => () => emAndamento,
  });
  const encerrando = parar();
  await Promise.resolve();
  assert.equal(desconectado, false);
  liberar();
  await encerrando;
  assert.equal(desconectado, true);
});

test('falha parcial fecha API já aberta e desconecta sem iniciar outra cópia', async () => {
  const eventos: string[] = [];
  await assert.rejects(iniciarRuntime('all', {
    conectar: async () => {}, desconectar: async () => { eventos.push('desconectar'); },
    iniciarApi: async () => async () => { eventos.push('parar-api'); },
    iniciarWorker: async () => { throw new Error('configuração inválida'); },
  }), /configuração inválida/);
  assert.deepEqual(eventos, ['parar-api', 'desconectar']);
});

test('falha ao parar componente não impede drenagem dos demais e desconexão', async () => {
  const eventos: string[] = [];
  const parar = await iniciarRuntime('all', {
    conectar: async () => {}, desconectar: async () => { eventos.push('desconectar'); },
    iniciarApi: async () => async () => { throw new Error('falha-api'); },
    iniciarWorker: async () => async () => { eventos.push('parar-worker'); },
  });
  await assert.rejects(parar(), /falha-api/);
  assert.deepEqual(eventos, ['parar-worker', 'desconectar']);
});

test('falha no banco não abre HTTP nem inicia tarefas', async () => {
  let fechamentos = 0;
  await assert.rejects(iniciarRuntime('all', {
    conectar: async () => { throw new Error('banco indisponível'); },
    desconectar: async () => { fechamentos++; },
    iniciarApi: async () => { assert.fail('HTTP indevido'); },
    iniciarWorker: async () => { assert.fail('worker indevido'); },
  }), /banco indisponível/);
  assert.equal(fechamentos, 1);
});
