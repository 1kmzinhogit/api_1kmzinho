import { pathToFileURL } from 'node:url';

const TIPOS = ['PAGAMENTO', 'RECONCILIAR', 'COMPROVANTE', 'CONFERIR'];

export function lerOpcoes(args) {
  const opcoes = { tipo: undefined, limite: 50, aplicar: false };
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--aplicar') opcoes.aplicar = true;
    else if (args[i] === '--tipo' && TIPOS.includes(args[i + 1])) opcoes.tipo = args[++i];
    else if (args[i] === '--limite' && /^\d+$/.test(args[i + 1] ?? '')) opcoes.limite = Number(args[++i]);
    else throw new Error('Use [--tipo PAGAMENTO|RECONCILIAR|COMPROVANTE|CONFERIR] [--limite 1..500] [--aplicar].');
  }
  if (opcoes.limite < 1 || opcoes.limite > 500) throw new Error('Limite deve estar entre 1 e 500.');
  return opcoes;
}

export async function reprocessarFila(client, opcoes) {
  const selecao = `SELECT chave, tipo FROM fila_pagamentos
    WHERE suspenso_em IS NOT NULL AND ($1::text IS NULL OR tipo = $1)
      AND (bloqueado_ate IS NULL OR bloqueado_ate < NOW())
    ORDER BY suspenso_em, chave LIMIT $2`;
  const sql = opcoes.aplicar
    ? `WITH selecionadas AS (${selecao} FOR UPDATE SKIP LOCKED), retomadas AS (
        UPDATE fila_pagamentos f SET suspenso_em = NULL, tentativas = 0,
          disponivel_em = NOW(), bloqueado_ate = NULL, token = NULL, revisao = f.revisao + 1
        FROM selecionadas s WHERE f.chave = s.chave RETURNING f.tipo
      ) SELECT tipo, count(*)::int AS quantidade FROM retomadas GROUP BY tipo ORDER BY tipo`
    : `WITH selecionadas AS (${selecao}) SELECT tipo, count(*)::int AS quantidade FROM selecionadas GROUP BY tipo ORDER BY tipo`;
  return (await client.query(sql, [opcoes.tipo ?? null, opcoes.limite])).rows;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let client;
  try {
    const opcoes = lerOpcoes(process.argv.slice(2));
    const { default: dotenv } = await import('dotenv');
    const { default: pg } = await import('pg');
    dotenv.config({ quiet: true });
    const connectionString = process.env.DIRECT_URL || process.env.DATABASE_URL;
    if (!connectionString) throw new Error('Configure DIRECT_URL ou DATABASE_URL.');
    client = new pg.Client({ connectionString, connectionTimeoutMillis: 10000, statement_timeout: 10000 });
    await client.connect();
    const tarefas = await reprocessarFila(client, opcoes);
    console.log(JSON.stringify({ modo: opcoes.aplicar ? 'aplicado' : 'simulacao', tarefas }));
  } catch (error) {
    console.error('Falha no reprocessamento:', error?.code ?? 'verifique argumentos, configuração e migração da fila');
    process.exitCode = 1;
  } finally { await client?.end(); }
}
