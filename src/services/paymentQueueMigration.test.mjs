import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import pg from 'pg';

// Integração opt-in: só cria tabelas temporárias, mesmo quando executada num banco compartilhado.
test('migração permite CONFERIR, preserva tarefas e continua rejeitando tipos inválidos', { skip: !process.env.TEST_DATABASE_URL }, async () => {
  const db = new pg.Client({ connectionString: process.env.TEST_DATABASE_URL, connectionTimeoutMillis: 10000, query_timeout: 15000, statement_timeout: 15000 });
  try {
    await db.connect();
    const inicial = await readFile(new URL('../../prisma/migrations/20261206000000_fila_pagamentos/migration.sql', import.meta.url), 'utf8');
    await db.query(inicial.replace('CREATE TABLE IF NOT EXISTS fila_pagamentos', 'CREATE TEMP TABLE fila_pagamentos'));
    const tabela = await db.query("SELECT relpersistence FROM pg_class WHERE oid = 'fila_pagamentos'::regclass");
    assert.equal(tabela.rows[0].relpersistence, 't', 'nunca executar o teste contra uma tabela persistente');
    for (const tipo of ['PAGAMENTO', 'RECONCILIAR', 'COMPROVANTE']) {
      await db.query('INSERT INTO fila_pagamentos (chave,tipo,recurso,tentativas) VALUES ($1,$2,$3,2)', [`${tipo}:anterior`, tipo, 'anterior']);
    }
    const antes = (await db.query('SELECT * FROM fila_pagamentos ORDER BY chave')).rows;
    await assert.rejects(db.query("INSERT INTO fila_pagamentos (chave,tipo,recurso) VALUES ('CONFERIR:antes','CONFERIR','antes')"), { code: '23514' });
    const migracao = await readFile(new URL('../../prisma/migrations/20261207000001_fila_conferencia/migration.sql', import.meta.url), 'utf8');
    await db.query(migracao);
    await db.query(migracao);
    assert.deepEqual((await db.query('SELECT * FROM fila_pagamentos ORDER BY chave')).rows, antes);
    const adapter = {
      $executeRaw: async (partes, ...valores) => {
        const sql = partes.reduce((texto, parte, indice) => texto + (indice ? `$${indice}` : '') + parte, '');
        return (await db.query(sql, valores)).rowCount;
      },
    };
    // O módulo usa um cliente falso; a única conexão real pertence ao teste e às tabelas temporárias.
    global.prismaGlobal = adapter;
    const { enfileirarPagamento } = await import('./paymentQueue.js');
    await enfileirarPagamento('CONFERIR', 'depois', adapter);
    await enfileirarPagamento('CONFERIR', 'depois', adapter);
    const tarefas = (await db.query('SELECT chave,tipo FROM fila_pagamentos WHERE recurso = $1', ['depois'])).rows;
    assert.deepEqual(tarefas, [{ chave: 'CONFERIR:depois', tipo: 'CONFERIR' }]);
    await assert.rejects(db.query("INSERT INTO fila_pagamentos (chave,tipo,recurso) VALUES ('INVALIDO:depois','INVALIDO','depois')"), { code: '23514' });
  } finally { await db.end(); }
});
