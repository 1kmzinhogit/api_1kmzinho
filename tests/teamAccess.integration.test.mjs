import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import pg from 'pg'
const load = path => import(pathToFileURL(resolve(path)).href)
const { prisma } = await load('src/config/db.ts')
const team = await load('src/services/teamAccessService.ts')
const auth = await load('src/services/adminAuthService.ts')
const cookie = access => auth.criarCookieSessaoAdmin('kit_delivery', access.revision, access.id).cookie.split(';')[0]
const req = value => ({ headers: { cookie: value } })
const response = () => ({ code: 200, status(code) { this.code = code; return this }, json(data) { this.data = data; return this } })

test('PostgreSQL: migração e ciclo de acessos por evento, somente em tabelas temporárias', async () => {
  const client = new pg.Client({ connectionString: process.env.DIRECT_URL ?? process.env.DATABASE_URL, connectionTimeoutMillis: 15000 })
  await client.connect()
  try {
    await client.query('BEGIN')
    // Both tables shadow production names only in this connection. All changes roll back.
    await client.query('CREATE TEMP TABLE acesso_equipe_kits (id integer PRIMARY KEY, enabled boolean, password_hash text, revision integer) ON COMMIT DROP')
    const oldHash = await team.hashTeamPassword('legacy-team-password')
    await client.query('INSERT INTO acesso_equipe_kits VALUES (1, true, $1, 1)', [oldHash])
    const sql = (await readFile('prisma/migrations/20261214000000_acessos_kits_evento/migration.sql', 'utf8'))
      .replace(/^BEGIN;\s*/m, '').replace(/^COMMIT;\s*/m, '').replace('CREATE TABLE acessos_equipe_kits', 'CREATE TEMP TABLE acessos_equipe_kits')
    await client.query(sql)
    const migrated = (await client.query('SELECT * FROM acessos_equipe_kits')).rows[0]
    assert.equal(migrated.enabled, false); assert.equal(migrated.nome_evento, null); assert.equal(migrated.password_hash, oldHash)
    assert.equal((await client.query('SELECT password_hash FROM acesso_equipe_kits')).rows[0].password_hash, null)
    async function query(parts, ...values) {
      const text = parts.reduce((sql, part, i) => sql + (i ? `$${i}` : '') + part, '')
      await client.query('SAVEPOINT access_operation')
      try {
        const result = await client.query(text, values)
        await client.query('RELEASE SAVEPOINT access_operation')
        return result
      } catch (error) {
        await client.query('ROLLBACK TO SAVEPOINT access_operation')
        await client.query('RELEASE SAVEPOINT access_operation')
        throw { meta: { code: error.code } }
      }
    }
    prisma.$queryRaw = async (...args) => (await query(...args)).rows
    prisma.$executeRaw = async (...args) => (await query(...args)).rowCount
    prisma.configLote.findMany = async () => ['Evento A', 'Evento B'].map(nomeEvento => ({ nomeEvento, precos: [] }))
    const create = async (nomeEvento, password) => {
      const res = response()
      await team.salvarAcessoEquipe({ params: {}, body: { nome: `Mesa ${nomeEvento}`, nomeEvento, password, enabled: true } }, res)
      assert.equal(res.code, 201); return res.data
    }
    const first = await create('Evento A', 'temporary-password-a')
    const second = await create('Evento B', 'temporary-password-b')
    const firstLogin = await team.autenticarEquipe('temporary-password-a')
    const secondLogin = await team.autenticarEquipe('temporary-password-b')
    const firstSession = req(cookie(firstLogin)), secondSession = req(cookie(secondLogin))
    assert.equal((await team.obterSessaoPainel(firstSession)).nomeEvento, 'Evento A')
    const duplicate = response()
    await team.salvarAcessoEquipe({ params: {}, body: { nome: 'Outra mesa', nomeEvento: 'Evento B', password: 'temporary-password-a', enabled: true } }, duplicate)
    assert.equal(duplicate.code, 409)
    const reset = response()
    await team.salvarAcessoEquipe({ params: { accessId: first.id }, body: { nome: 'Mesa A', nomeEvento: 'Evento A', password: 'temporary-password-reset', enabled: true } }, reset)
    assert.equal(reset.code, 200)
    assert.equal(await team.obterSessaoPainel(firstSession), null)
    assert.equal(await team.autenticarEquipe('temporary-password-a'), null)
    assert.equal((await team.obterSessaoPainel(secondSession)).nomeEvento, 'Evento B')
    const current = await team.autenticarEquipe('temporary-password-reset')
    const currentSession = req(cookie(current))
    await team.salvarAcessoEquipe({ params: { accessId: first.id }, body: { enabled: false } }, response())
    assert.equal(await team.obterSessaoPainel(currentSession), null)
    await team.salvarAcessoEquipe({ params: { accessId: first.id }, body: { enabled: true } }, response())
    assert.equal(await team.obterSessaoPainel(currentSession), null)
    const removed = response()
    await team.excluirAcessoEquipe({ params: { accessId: first.id }, body: { confirmacao: 'EXCLUIR ACESSO' } }, removed)
    assert.equal(removed.code, 200); assert.equal(await team.autenticarEquipe('temporary-password-reset'), null)
    assert.equal((await team.autenticarEquipe('temporary-password-b')).id, second.id)
    const listed = response(); await team.consultarAcessoEquipe({}, listed)
    assert.equal(listed.data.acessos.some(access => 'password_hash' in access || 'password_lookup' in access), false)
  } finally {
    await client.query('ROLLBACK').catch(() => {})
    await client.end()
    await prisma.$disconnect()
  }
})
