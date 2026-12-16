import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRequire } from 'node:module';
import { Prisma } from '@prisma/client';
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
    await client.query("CREATE TEMP TABLE pedidos (id text, nome_evento text, kit_entregue_em timestamp(3), nome_pessoa text DEFAULT 'Participante Teste', numero_inscricao int DEFAULT 42, lote text DEFAULT 'Kit completo', numero_camisa text DEFAULT 'M') ON COMMIT DROP");
    await client.query('CREATE TEMP TABLE aprovacoes_entrega_kits (pedido_id text, entregue_em timestamptz, nome_terceiro text) ON COMMIT DROP');
    await client.query(`INSERT INTO pedidos (id, nome_evento, kit_entregue_em) VALUES
      ('antes', 'A', '2026-12-15 02:59:59.999'), ('inicio', 'A', '2026-12-15 03:00:00'),
      ('ultimo', 'A', '2026-12-16 02:59:59.999'), ('fora', 'B', '2026-12-16 03:00:00'),
      ('legado', 'B', '2026-12-15 16:00:00'), ('pendente', 'B', NULL)`);
    await client.query(`INSERT INTO aprovacoes_entrega_kits VALUES
      ('inicio', '2026-12-15T03:00:00Z', 'Pessoa Terceira'),
      ('legado', '2026-12-14T16:00:00Z', 'Auditoria antiga')`);
    prisma.$queryRaw = (async (parts: TemplateStringsArray, ...values: unknown[]) => {
      const sql = Prisma.sql(parts, ...values);
      return (await client.query(sql.text, sql.values)).rows;
    }) as typeof prisma.$queryRaw;
    async function query(filters: Record<string, string>) {
      let body: { total: number; terceiros: number; eventos: Array<{ nomeEvento: string }>; pagina: number; totalPaginas: number;
        entregas: Array<{ id: string; entregueEm: Date; nomeParticipante: string; lote: string; recebedorTerceiro: { nomeCompleto: string } | null }> };
      const response = { setHeader() {}, status(code: number) { throw new Error(`HTTP ${code}`); }, json(value: typeof body) { body = value; } };
      await resumoEntregasKits({ query: { dataInicio: '2026-12-15', dataFim: '2026-12-15', ...filters } } as unknown as Request, response as unknown as Response);
      return body!;
    }
    const all = await query({});
    assert.equal(all.total, 3);
    assert.equal(all.terceiros, 1);
    assert.equal(all.eventos.length, 2);
    assert.deepEqual(all.entregas.map(row => row.id), ['ultimo', 'legado', 'inicio']);
    assert.equal(all.entregas[0]!.entregueEm.toISOString(), '2026-12-16T02:59:59.999Z');
    assert.equal(all.entregas[0]!.nomeParticipante, 'Participante Teste');
    assert.equal(all.entregas[0]!.lote, 'Kit completo');
    assert.equal(all.entregas[1]!.recebedorTerceiro, null);
    assert.equal(all.entregas[2]!.recebedorTerceiro!.nomeCompleto, 'Pessoa Terceira');
    assert.equal((await query({ nomeEvento: 'B' })).total, 1);
    assert.equal((await query({ recebimento: 'terceiro' })).total, 1);
    assert.equal((await query({ recebimento: 'semTerceiro' })).total, 2);
    assert.equal((await query({ nomeEvento: 'inexistente' })).total, 0);
    assert.deepEqual((await query({ nomeEvento: 'inexistente' })).entregas, []);
    await client.query("INSERT INTO pedidos (id, nome_evento, kit_entregue_em) SELECT 'page-' || n, 'C', '2026-12-17 15:00:00'::timestamp + n * interval '1 second' FROM generate_series(1,21) AS n");
    const first = await query({ dataInicio: '2026-12-17', dataFim: '2026-12-17' });
    const second = await query({ dataInicio: '2026-12-17', dataFim: '2026-12-17', pagina: '2' });
    assert.equal(first.total, 21);
    assert.equal(first.entregas.length, 20);
    assert.equal(second.entregas.length, 1);
    assert.equal(second.entregas[0]!.id, 'page-1');
    assert.equal(second.totalPaginas, 2);
    assert.equal((await query({ dataInicio: '2026-12-17', dataFim: '2026-12-17', pagina: '999' })).pagina, 2);
  } finally {
    prisma.$queryRaw = original;
    await client.query('ROLLBACK');
    await client.end();
    await prisma.$disconnect();
  }
});
