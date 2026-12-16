import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRequire } from 'node:module';
import type { Request, Response } from 'express';
import { prisma } from '../config/db.js';
import { resumoEntregasKits } from './kitDeliverySummary.js';
const pg = createRequire(import.meta.url)('pg');

test('PostgreSQL: período em Brasília, eventos, terceiros e entregas sem auditoria', { skip: !process.env.KIT_SUMMARY_DATABASE_TEST }, async () => {
  const url = new URL(process.env.DIRECT_URL || process.env.DATABASE_URL!);
  for (const key of ['connection_limit', 'pool_timeout', 'pgbouncer']) url.searchParams.delete(key);
  const client = new pg.Client({ connectionString: url.toString(), connectionTimeoutMillis: 15000 });
  const original = prisma.$queryRaw;
  await client.connect();
  try {
    await client.query('BEGIN');
    // Tabelas temporárias ocultam os nomes reais somente nesta conexão; tudo termina em rollback.
    await client.query('CREATE TEMP TABLE pedidos (id text, nome_evento text, kit_entregue_em timestamp(3)) ON COMMIT DROP');
    await client.query('CREATE TEMP TABLE aprovacoes_entrega_kits (pedido_id text, entregue_em timestamptz, nome_terceiro text) ON COMMIT DROP');
    await client.query(`INSERT INTO pedidos VALUES
      ('antes', 'A', '2026-12-15 02:59:59.999'), ('inicio', 'A', '2026-12-15 03:00:00'),
      ('ultimo', 'A', '2026-12-16 02:59:59.999'), ('fora', 'B', '2026-12-16 03:00:00'),
      ('legado', 'B', '2026-12-15 16:00:00'), ('pendente', 'B', NULL)`);
    await client.query(`INSERT INTO aprovacoes_entrega_kits VALUES
      ('inicio', '2026-12-15T03:00:00Z', 'Pessoa Terceira'),
      ('legado', '2026-12-14T16:00:00Z', 'Auditoria antiga')`);
    prisma.$queryRaw = (async (parts: TemplateStringsArray, ...values: unknown[]) => {
      const text = parts.reduce((sql, part, index) => sql + (index ? '$' + index : '') + part, '');
      return (await client.query(text, values)).rows;
    }) as typeof prisma.$queryRaw;
    async function query(filters: Record<string, string>) {
      let body: { total: number; terceiros: number; eventos: Array<{ nomeEvento: string }> };
      const response = { setHeader() {}, status(code: number) { throw new Error(`HTTP ${code}`); }, json(value: typeof body) { body = value; } };
      await resumoEntregasKits({ query: { dataInicio: '2026-12-15', dataFim: '2026-12-15', ...filters } } as unknown as Request, response as unknown as Response);
      return body!;
    }
    const all = await query({});
    assert.equal(all.total, 3);
    assert.equal(all.terceiros, 1);
    assert.equal(all.eventos.length, 2);
    assert.equal((await query({ nomeEvento: 'B' })).total, 1);
    assert.equal((await query({ recebimento: 'terceiro' })).total, 1);
    assert.equal((await query({ recebimento: 'semTerceiro' })).total, 2);
    assert.equal((await query({ nomeEvento: 'inexistente' })).total, 0);
  } finally {
    prisma.$queryRaw = original;
    await client.query('ROLLBACK');
    await client.end();
    await prisma.$disconnect();
  }
});
