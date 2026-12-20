import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { setTimeout as esperar } from 'node:timers/promises';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

// Não lê .env. Todos os recursos, dados e credenciais pertencem a este teste.
// A rede interna bloqueia acesso externo a Mercado Pago e SMTP.
test('API e worker em containers isolados: processamento, reinícios e shutdown', { timeout: 240000 }, async t => {
  const prefixo = `api1km-runtime-${randomUUID().slice(0, 8)}`;
  const rede = `${prefixo}-net`;
  const banco = `${prefixo}-db`;
  const api = `${prefixo}-api`;
  const worker = `${prefixo}-worker`;
  const compartilhado = `${prefixo}-compartilhado`;
  const imagem = process.env.RUNTIME_TEST_IMAGE || 'api-1km-runtime:test';
  const containers = [];
  const filhos = [];
  let redeCriada = false;
  const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8', timeout: 45000, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const sql = texto => docker('exec', banco, 'psql', '-U', 'runtime', '-d', 'runtime', '-qtAX', '-v', 'ON_ERROR_STOP=1', '-c', texto);
  const quantidade = chave => Number(sql(`SELECT count(*) FROM fila_pagamentos WHERE chave='${chave}'`));
  async function ate(condicao, prazo = 15000) {
    const inicio = Date.now();
    while (Date.now() - inicio < prazo) {
      if (await condicao()) return;
      await esperar(200);
    }
    assert.fail('Condição não foi atingida no prazo do teste.');
  }
  const estado = nome => JSON.parse(docker('inspect', '--format', '{{json .State}}', nome));
  const saude = (nome = api, layout = 'standalone') => docker('exec', nome, 'node', '-e', `fetch('http://127.0.0.1:3000/health').then(async r=>{if(!r.ok||r.headers.get('x-process-role')!=='api'||r.headers.get('x-process-layout')!=='${layout}')process.exit(1);console.log((await r.json()).ok)}).catch(()=>process.exit(1))`);
  const chave = nome => `RECONCILIAR:${nome}`;
  const inserir = nome => sql(`INSERT INTO fila_pagamentos(chave,tipo,recurso) VALUES ('${chave(nome)}','RECONCILIAR','${nome}')`);
  function criarProcesso(nome, papel) {
    const ambiente = {
      DATABASE_URL: 'postgresql://runtime:runtime@db:5432/runtime?connection_limit=3&pool_timeout=20',
      DIRECT_URL: 'postgresql://runtime:runtime@db:5432/runtime',
      NODE_ENV: 'test', MP_ACCESS_TOKEN: 'TEST-docker-runtime', PORT: '3000',
      RELATORIO_LOTES_INTERVAL_MS: '0', WORKER_METRICS_INTERVAL_MS: '500', SHUTDOWN_TIMEOUT_MS: '2500',
    };
    docker('create', '--name', nome, '--label', `api1km.runtime-test=${prefixo}`, '--network', rede,
      ...(papel === 'all' ? ['--memory', '512m', '--memory-swap', '512m', '--cpus', '0.5'] : []),
      ...Object.entries(ambiente).flatMap(([nome, valor]) => ['--env', `${nome}=${valor}`]), imagem,
      'node', 'dist/server.js', papel);
    containers.push(nome);
  }
  async function bloquearPedidos() {
    const filho = spawn('docker', ['exec', '--env', 'PGAPPNAME=runtime-lock', banco, 'psql', '-U', 'runtime', '-d', 'runtime',
      '-v', 'ON_ERROR_STOP=1', '-c', 'BEGIN; LOCK TABLE pedidos IN ACCESS EXCLUSIVE MODE; SELECT pg_sleep(120); COMMIT;'], { stdio: 'ignore', windowsHide: true });
    filhos.push(filho);
    await ate(() => Number(sql("SELECT count(*) FROM pg_locks WHERE relation='pedidos'::regclass AND mode='AccessExclusiveLock' AND granted")) === 1);
  }
  function liberarPedidos() {
    sql("SELECT pg_cancel_backend(pid) FROM pg_stat_activity WHERE application_name='runtime-lock' AND pid<>pg_backend_pid()");
  }
  const emExecucao = nome => sql(`SELECT token IS NOT NULL FROM fila_pagamentos WHERE chave='${chave(nome)}'`) === 't';
  try {
    docker('network', 'create', '--internal', '--label', `api1km.runtime-test=${prefixo}`, rede);
    redeCriada = true;
    docker('run', '-d', '--name', banco, '--label', `api1km.runtime-test=${prefixo}`, '--network', rede, '--network-alias', 'db',
      '--env', 'POSTGRES_USER=runtime', '--env', 'POSTGRES_PASSWORD=runtime', '--env', 'POSTGRES_DB=runtime', 'postgres:16');
    containers.push(banco);
    await ate(() => { try { return docker('exec', banco, 'pg_isready', '-U', 'runtime', '-d', 'runtime').includes('accepting connections'); } catch { return false; } });
    docker('run', '--rm', '--network', rede, '--env', 'DATABASE_URL=postgresql://runtime:runtime@db:5432/runtime',
      '--env', 'DIRECT_URL=postgresql://runtime:runtime@db:5432/runtime', imagem,
      'npx', 'prisma', 'db', 'push', '--skip-generate');
    criarProcesso(api, 'api');
    criarProcesso(worker, 'worker');

    await t.test('API responde sem consumir fila ou iniciar schedulers', async () => {
      inserir('somente-api');
      docker('start', api);
      await ate(() => { try { return saude() === 'true'; } catch { return false; } });
      await esperar(1300);
      assert.equal(quantidade(chave('somente-api')), 1);
      assert.ok(!docker('logs', api).includes('Worker iniciado'));
      assert.equal(docker('exec', api, 'node', '-e', "console.log(require('fs').existsSync('/app/.env'))"), 'false');
    });

    await t.test('worker consome fila sem abrir porta HTTP e publica métricas', async () => {
      docker('start', worker);
      await ate(() => quantidade(chave('somente-api')) === 0);
      assert.equal(docker('exec', worker, 'node', '-e', "fetch('http://127.0.0.1:3000/health').then(()=>process.exit(1)).catch(()=>console.log('sem-http'))"), 'sem-http');
      await ate(() => docker('logs', worker).includes('Métricas da fila de pagamentos:'));
      assert.equal(estado(worker).Running, true);
      assert.equal(saude(), 'true');
    });

    await t.test('parar e reiniciar worker preserva fila e disponibilidade da API', async () => {
      docker('stop', '--time', '5', worker);
      assert.equal(estado(worker).ExitCode, 0);
      inserir('apos-reinicio');
      await esperar(1200);
      assert.equal(quantidade(chave('apos-reinicio')), 1);
      assert.equal(saude(), 'true');
      docker('start', worker);
      await ate(() => quantidade(chave('apos-reinicio')) === 0);
    });

    await t.test('SIGTERM drena tarefa assumida sem iniciar a próxima', async () => {
      await bloquearPedidos();
      inserir('drenagem');
      await ate(() => emExecucao('drenagem'));
      docker('kill', '--signal', 'TERM', worker);
      await esperar(250);
      assert.equal(estado(worker).Running, true, 'worker precisa aguardar a tarefa bloqueada');
      inserir('depois-do-sinal');
      liberarPedidos();
      await ate(() => !estado(worker).Running);
      assert.equal(estado(worker).ExitCode, 0);
      assert.equal(quantidade(chave('drenagem')), 0);
      assert.equal(quantidade(chave('depois-do-sinal')), 1);
      docker('start', worker);
      await ate(() => quantidade(chave('depois-do-sinal')) === 0);
    });

    await t.test('queda abrupta preserva lease e retoma após sua expiração simulada', async () => {
      await bloquearPedidos();
      inserir('queda');
      await ate(() => emExecucao('queda'));
      docker('kill', '--signal', 'KILL', worker);
      liberarPedidos();
      assert.equal(quantidade(chave('queda')), 1);
      assert.equal(sql(`SELECT bloqueado_ate > NOW() FROM fila_pagamentos WHERE chave='${chave('queda')}'`), 't');
      sql(`UPDATE fila_pagamentos SET bloqueado_ate=NOW()+INTERVAL '2 seconds' WHERE chave='${chave('queda')}'`);
      docker('start', worker);
      await ate(() => quantidade(chave('queda')) === 0);
      assert.equal(saude(), 'true');
    });

    await t.test('prazo máximo encerra worker travado sem excluir tarefa', async () => {
      await bloquearPedidos();
      inserir('timeout');
      await ate(() => emExecucao('timeout'));
      docker('kill', '--signal', 'TERM', worker);
      await ate(() => !estado(worker).Running);
      assert.equal(estado(worker).ExitCode, 1);
      assert.equal(quantidade(chave('timeout')), 1);
      liberarPedidos();
      assert.equal(saude(), 'true');
    });

    await t.test('SIGTERM encerra API normalmente', async () => {
      docker('stop', '--time', '5', api);
      assert.equal(estado(api).ExitCode, 0);
      assert.ok(docker('logs', api).includes('Encerramento concluído; papel=api'));
    });

    const saudavel = () => { try { return saude(compartilhado, 'shared-container') === 'true'; } catch { return false; } };
    const matarFilho = papel => docker('exec', compartilhado, 'node', '-e',
      `const fs=require('fs');for(const pid of fs.readdirSync('/proc').filter(p=>/^\\d+$/.test(p))){try{const args=fs.readFileSync('/proc/'+pid+'/cmdline','utf8').split('\\0');if(args.some(a=>a.endsWith('/dist/server.js'))&&args.includes('${papel}')){process.kill(Number(pid),'SIGKILL');process.exit(0)}}catch{}}process.exit(1)`);

    await t.test('serviço de 512 MB mantém API e worker em processos distintos no mesmo container', async () => {
      criarProcesso(compartilhado, 'all');
      docker('start', compartilhado);
      await ate(saudavel, 25000);
      inserir('compartilhado');
      await ate(() => quantidade(chave('compartilhado')) === 0);
      const logs = docker('logs', compartilhado);
      const pids = [...logs.matchAll(/Subprocesso iniciado; papel=(api|worker); pid=(\d+)/g)];
      assert.equal(pids.length, 2);
      assert.notEqual(pids[0][2], pids[1][2]);
      assert.ok(logs.includes('Métricas da fila de pagamentos:'));
      assert.equal(estado(compartilhado).OOMKilled, false);
      console.info('Memória em repouso no cenário de teste:', docker('stats', '--no-stream', '--format', '{{.MemUsage}}', compartilhado));
    });

    await t.test('supervisor encaminha SIGTERM e drena tarefa no container compartilhado', async () => {
      await bloquearPedidos();
      inserir('drenagem-compartilhada');
      await ate(() => emExecucao('drenagem-compartilhada'));
      docker('kill', '--signal', 'TERM', compartilhado);
      await esperar(250);
      assert.equal(estado(compartilhado).Running, true);
      liberarPedidos();
      await ate(() => !estado(compartilhado).Running);
      assert.equal(estado(compartilhado).ExitCode, 0);
      assert.equal(quantidade(chave('drenagem-compartilhada')), 0);
    });

    await t.test('queda do filho worker encerra conjunto e reinício recupera processamento', async () => {
      docker('start', compartilhado);
      await ate(saudavel, 25000);
      matarFilho('worker');
      await ate(() => !estado(compartilhado).Running);
      assert.equal(estado(compartilhado).ExitCode, 1);
      inserir('reinicio-compartilhado');
      docker('start', compartilhado);
      await ate(saudavel, 25000);
      await ate(() => quantidade(chave('reinicio-compartilhado')) === 0);
    });

    await t.test('queda do filho API também encerra conjunto sem deixar worker isolado', async () => {
      matarFilho('api');
      await ate(() => !estado(compartilhado).Running);
      assert.equal(estado(compartilhado).ExitCode, 1);
    });

    await t.test('SIGINT é encaminhado aos dois filhos e encerra serviço compartilhado', async () => {
      docker('start', compartilhado);
      await ate(saudavel, 25000);
      docker('kill', '--signal', 'INT', compartilhado);
      await ate(() => !estado(compartilhado).Running);
      assert.equal(estado(compartilhado).ExitCode, 0);
    });
  } finally {
    for (const nome of [...containers].reverse()) {
      // Remove somente containers que este teste criou e identificou.
      try {
        const dono = docker('inspect', '--format', '{{index .Config.Labels "api1km.runtime-test"}}', nome);
        if (dono === prefixo) docker('rm', '-f', '-v', nome);
      } catch {}
    }
    for (const filho of filhos) filho.kill();
    if (redeCriada) { try { docker('network', 'rm', rede); } catch {} }
  }
});
