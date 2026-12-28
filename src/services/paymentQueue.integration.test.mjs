import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test, mock } from 'node:test';
import pg from 'pg';
import { lerOpcoes, reprocessarFila } from '../../scripts/reprocessar-fila-pagamentos.mjs';

test('opções do reprocessamento exigem aplicação explícita e limitam o lote', () => {
  assert.deepEqual(lerOpcoes([]), { tipo: undefined, limite: 50, aplicar: false });
  assert.deepEqual(lerOpcoes(['--tipo', 'CONFERIR', '--limite', '2', '--aplicar']), { tipo: 'CONFERIR', limite: 2, aplicar: true });
  for (const args of [['--limite', '0'], ['--limite', '501'], ['--limite', '-1'], ['--tipo', 'INVALIDO'], ['--desconhecido']]) {
    assert.throws(() => lerOpcoes(args));
  }
});

// A conexão real só opera na tabela temporária desta sessão; não chama Mercado Pago.
test('fila com PostgreSQL: migração, suspensão, retomada e revisões concorrentes', { skip: !process.env.TEST_DATABASE_URL }, async t => {
  const client = new pg.Client({ connectionString: process.env.TEST_DATABASE_URL, connectionTimeoutMillis: 10000, statement_timeout: 10000 });
  const log = mock.method(console, 'error', () => {});
  try {
    await client.connect();
    await client.query('CREATE TEMP TABLE catalogo_eventos (nome text, publicado jsonb, ultima_publicacao jsonb)');
    await client.query(`INSERT INTO catalogo_eventos VALUES
      ('Antiga', NULL, '{"modalidade":"PRESENCIAL","data":"2000-01-01"}'),
      ('Virtual', '{"modalidade":"VIRTUAL","data":"2000-01-01"}', NULL),
      ('Sem data', '{"modalidade":"PRESENCIAL"}', NULL),
      ('Remarcada', '{"modalidade":"PRESENCIAL","data":"2099-01-01"}', '{"modalidade":"PRESENCIAL","data":"2000-01-01"}')`);
    const inicial = await readFile(new URL('../../prisma/migrations/20261206000000_fila_pagamentos/migration.sql', import.meta.url), 'utf8');
    await client.query(inicial.replace('CREATE TABLE IF NOT EXISTS fila_pagamentos', 'CREATE TEMP TABLE fila_pagamentos'));
    assert.equal((await client.query("SELECT relpersistence FROM pg_class WHERE oid='fila_pagamentos'::regclass")).rows[0].relpersistence, 't');
    await client.query("INSERT INTO fila_pagamentos(chave,tipo,recurso,tentativas) VALUES ('RECONCILIAR:legado','RECONCILIAR','legado',3685)");
    const antes = (await client.query('SELECT * FROM fila_pagamentos')).rows[0];
    const migracao = await readFile(new URL('../../prisma/migrations/20261220000000_suspensao_fila_pagamentos/migration.sql', import.meta.url), 'utf8');
    await client.query(migracao);
    await client.query(migracao);
    assert.deepEqual((await client.query('SELECT * FROM fila_pagamentos')).rows[0], { ...antes, suspenso_em: null });
    const sql = (partes, valores) => partes.reduce((texto, parte, i) => texto + (i ? `$${i}` : '') + parte, '');
    const adapter = {
      $executeRaw: async (partes, ...valores) => (await client.query(sql(partes, valores), valores)).rowCount,
      $queryRaw: async (partes, ...valores) => (await client.query(sql(partes, valores), valores)).rows,
    };
    global.prismaGlobal = adapter;
    const { enfileirarPagamento, executarTarefaPagamento, solicitarReconciliacao } = await import('./paymentQueue.js');
    const linha = async chave => (await client.query('SELECT * FROM fila_pagamentos WHERE chave=$1', [chave])).rows[0];

    await t.test('legado recebe tentativa corrigida e limpa milhares de falhas', async () => {
      await executarTarefaPagamento(['RECONCILIAR'], async () => ({ repetirEmSegundos: 21600 }));
      const tarefa = await linha('RECONCILIAR:legado');
      assert.equal(tarefa.tentativas, 0);
      assert.equal(tarefa.suspenso_em, null);
      assert.equal(tarefa.token, null);
      assert.ok(tarefa.disponivel_em > new Date());
    });

    await t.test('dez falhas preservam erro do SDK e suspendem sem apagar tarefa', async () => {
      await enfileirarPagamento('PAGAMENTO', 'falha', adapter);
      for (let tentativa = 0; tentativa < 10; tentativa++) {
        await client.query("UPDATE fila_pagamentos SET disponivel_em=NOW() WHERE chave='PAGAMENTO:falha'");
        assert.equal(await executarTarefaPagamento(['PAGAMENTO'], async () => { throw { status: 400, error: 'bad_request', message: 'Erro do provedor' }; }), true);
      }
      const tarefa = await linha('PAGAMENTO:falha');
      assert.equal(tarefa.tentativas, 10);
      assert.ok(tarefa.suspenso_em instanceof Date);
      assert.equal(tarefa.ultimo_erro, 'HTTP 400: [bad_request] Erro do provedor');
      assert.equal(tarefa.token, null);
      assert.equal(await executarTarefaPagamento(['PAGAMENTO'], async () => assert.fail('Suspensa não pode ser processada')), false);
      assert.match(log.mock.calls.at(-1).arguments[0], /tarefa de pagamento suspensa/);
    });

    await t.test('varredura automática e consulta de status não reativam suspensão', async () => {
      await enfileirarPagamento('PAGAMENTO', 'falha', adapter);
      await client.query("UPDATE fila_pagamentos SET tipo='RECONCILIAR',chave='RECONCILIAR:falha' WHERE chave='PAGAMENTO:falha'");
      const { eventoEncerradoParaPagamento } = await import('./paymentEventCutoff.js');
      assert.equal(await eventoEncerradoParaPagamento('Antiga'), true);
      for (const nome of ['Virtual', 'Sem data', 'Remarcada']) assert.equal(await eventoEncerradoParaPagamento(nome), false);
      await solicitarReconciliacao('falha', 'Remarcada');
      assert.ok((await linha('RECONCILIAR:falha')).suspenso_em);
      assert.equal(await executarTarefaPagamento(['RECONCILIAR'], async () => assert.fail('Suspensa não pode ser processada')), false);
    });

    await t.test('simulação não altera e retomada respeita tipo, limite e leases', async () => {
      await client.query("INSERT INTO fila_pagamentos(chave,tipo,recurso,suspenso_em,bloqueado_ate) VALUES ('PAGAMENTO:bloqueada','PAGAMENTO','bloqueada',NOW(),NOW()+INTERVAL '1 hour'),('PAGAMENTO:outra','PAGAMENTO','outra',NOW(),NULL)");
      const antes = (await client.query('SELECT * FROM fila_pagamentos ORDER BY chave')).rows;
      assert.deepEqual(await reprocessarFila(client, lerOpcoes(['--tipo', 'RECONCILIAR', '--limite', '1'])), [{ tipo: 'RECONCILIAR', quantidade: 1 }]);
      assert.deepEqual((await client.query('SELECT * FROM fila_pagamentos ORDER BY chave')).rows, antes);
      assert.deepEqual(await reprocessarFila(client, lerOpcoes(['--tipo', 'RECONCILIAR', '--limite', '1', '--aplicar'])), [{ tipo: 'RECONCILIAR', quantidade: 1 }]);
      const retomada = await linha('RECONCILIAR:falha');
      assert.equal(retomada.suspenso_em, null);
      assert.equal(retomada.tentativas, 0);
      assert.equal(retomada.revisao, 2);
      assert.ok(retomada.ultimo_erro, 'Preserva diagnóstico até a próxima conclusão');
      assert.deepEqual(await reprocessarFila(client, lerOpcoes(['--tipo', 'PAGAMENTO', '--aplicar'])), [{ tipo: 'PAGAMENTO', quantidade: 1 }]);
      assert.ok((await linha('PAGAMENTO:bloqueada')).suspenso_em);
      await executarTarefaPagamento(['PAGAMENTO'], async () => {});
    });

    await t.test('webhook novo reativa suspensão e conclusão remove apenas a tarefa', async () => {
      await client.query("UPDATE fila_pagamentos SET bloqueado_ate=NULL WHERE chave='PAGAMENTO:bloqueada'");
      await enfileirarPagamento('PAGAMENTO', 'bloqueada', adapter, true);
      assert.equal((await linha('PAGAMENTO:bloqueada')).suspenso_em, null);
      assert.equal(await executarTarefaPagamento(['PAGAMENTO'], async () => {}), true);
      assert.equal(await linha('PAGAMENTO:bloqueada'), undefined);
    });

    await t.test('evento novo durante falha não herda suspensão da revisão anterior', async () => {
      await enfileirarPagamento('PAGAMENTO', 'concorrente', adapter);
      await client.query("UPDATE fila_pagamentos SET tentativas=9 WHERE chave='PAGAMENTO:concorrente'");
      await executarTarefaPagamento(['PAGAMENTO'], async () => {
        await enfileirarPagamento('PAGAMENTO', 'concorrente', adapter, true);
        throw new Error('Falha da revisão antiga');
      });
      const tarefa = await linha('PAGAMENTO:concorrente');
      assert.equal(tarefa.revisao, 2);
      assert.equal(tarefa.tentativas, 0);
      assert.equal(tarefa.suspenso_em, null);
      assert.equal(tarefa.ultimo_erro, null);
      assert.equal(tarefa.token, null);
      await executarTarefaPagamento(['PAGAMENTO'], async () => {});
      assert.equal(await linha('PAGAMENTO:concorrente'), undefined);
    });

    await t.test('revisão nova durante sucesso permanece para outro processamento', async () => {
      await enfileirarPagamento('PAGAMENTO', 'revisao', adapter);
      await executarTarefaPagamento(['PAGAMENTO'], async () => { await enfileirarPagamento('PAGAMENTO', 'revisao', adapter, true); });
      assert.equal((await linha('PAGAMENTO:revisao')).revisao, 2);
      assert.equal((await linha('PAGAMENTO:revisao')).token, null);
    });
  } finally { log.mock.restore(); await client.end(); }
});
