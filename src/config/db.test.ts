import assert from 'node:assert/strict';
import { after, test } from 'node:test';

// Nunca usa credenciais reais nem abre consultas ao banco.
process.env.DATABASE_URL = 'postgresql://teste:teste@127.0.0.1:1/teste';
process.env.NODE_ENV = 'production';
const { limitarConexoesBanco, prisma } = await import('./db.js');
after(async () => { await prisma.$disconnect(); });

test('limita o pool a três conexões e define espera de vinte segundos', () => {
  const url = new URL(limitarConexoesBanco('postgresql://teste:senha@localhost:5432/banco')!);
  assert.equal(url.searchParams.get('connection_limit'), '3');
  assert.equal(url.searchParams.get('pool_timeout'), '20');
});

test('respeita limites menores e reduz valores excessivos ou inválidos', () => {
  for (const [valor, esperado] of [['1','1'], ['2','2'], ['3','3'], ['15','3'], ['0','3'], ['-1','3'], ['1.5','3'], ['abc','3']]) {
    const url = new URL(limitarConexoesBanco(`postgresql://teste:senha@localhost/banco?connection_limit=${valor}`)!);
    assert.equal(url.searchParams.get('connection_limit'), esperado, valor);
  }
});

test('preserva credenciais, banco, porta e parâmetros do pooler sem alterar o ambiente', () => {
  const original = 'postgresql://teste:sen%40ha@localhost:6543/banco?schema=public&pgbouncer=true&sslmode=require';
  const antes = process.env.DATABASE_URL;
  const url = new URL(limitarConexoesBanco(original)!);
  assert.equal(url.password, 'sen%40ha');
  assert.equal(url.port, '6543');
  assert.equal(url.pathname, '/banco');
  for (const [chave, valor] of [['schema','public'], ['pgbouncer','true'], ['sslmode','require']]) assert.equal(url.searchParams.get(chave), valor);
  assert.equal(process.env.DATABASE_URL, antes);
});

test('evita espera ilimitada e parâmetros de conexão duplicados', () => {
  const url = new URL(limitarConexoesBanco('postgresql://teste:senha@localhost/banco?connection_limit=50&connection_limit=80&pool_timeout=0')!);
  assert.deepEqual(url.searchParams.getAll('connection_limit'), ['3']);
  assert.deepEqual(url.searchParams.getAll('pool_timeout'), ['20']);
});

test('URL inválida não expõe credenciais no erro', () => {
  assert.equal(limitarConexoesBanco(undefined), undefined);
  for (const valor of ['credencial-privada-inválida', 'https://teste:senha@localhost/banco']) {
    assert.throws(() => limitarConexoesBanco(valor), { message: 'DATABASE_URL deve ser uma URL PostgreSQL válida.' });
  }
});

test('mantém uma única instância global do Prisma também em produção', () => {
  assert.equal(global.prismaGlobal, prisma);
});
