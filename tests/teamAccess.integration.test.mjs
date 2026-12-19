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
const response = () => ({ code: 200, status(code) { this.code = code; return this }, json(data) { this.data = data; return this }, setHeader(name, value) { this[name] = value } })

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
    const identitySql = (await readFile('prisma/migrations/20261215000000_identificacao_entrega_kits/migration.sql', 'utf8'))
      .replace(/^BEGIN;\s*/m, '').replace(/^COMMIT;\s*/m, '').replaceAll('CREATE TABLE ', 'CREATE TEMP TABLE ')
    await client.query(identitySql)
    await client.query("INSERT INTO identificacoes_entrega_kits (sessao_id, acesso_id, nome_completo, cpf, expira_em) VALUES ('00000000-0000-4000-8000-000000000002', '00000000-0000-4000-8000-000000000001', 'Legado Teste', '52998224725', now() - interval '1 day')")
    await client.query("INSERT INTO acessos_equipe_kits (id, nome, enabled, password_hash) VALUES ('00000000-0000-4000-8000-000000000003', 'Perfil compartilhado', false, $1)", [oldHash])
    await client.query("INSERT INTO identificacoes_entrega_kits (sessao_id, acesso_id, nome_completo, cpf, expira_em) VALUES ('00000000-0000-4000-8000-000000000004', '00000000-0000-4000-8000-000000000003', 'Pessoa Um', '52998224725', now()), ('00000000-0000-4000-8000-000000000005', '00000000-0000-4000-8000-000000000003', 'Pessoa Dois', '11144477735', now())")
    const fixedOwnerSql = (await readFile('prisma/migrations/20261215000001_operador_fixo_perfil/migration.sql', 'utf8'))
      .replace(/^BEGIN;\s*/m, '').replace(/^COMMIT;\s*/m, '')
    await client.query(fixedOwnerSql)
    const migrated = (await client.query("SELECT * FROM acessos_equipe_kits WHERE id = '00000000-0000-4000-8000-000000000001'")).rows[0]
    assert.equal(migrated.enabled, false); assert.equal(migrated.nome_evento, null); assert.equal(migrated.password_hash, oldHash)
    assert.equal(migrated.operador_nome_completo, 'Legado Teste')
    assert.equal((await client.query("SELECT operador_cpf FROM acessos_equipe_kits WHERE id = '00000000-0000-4000-8000-000000000003'")).rows[0].operador_cpf, null, 'perfil com pessoas diferentes não recebe responsável arbitrário')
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
    prisma.$transaction = async callback => {
      await client.query('SAVEPOINT owner_transaction')
      try {
        const result = await callback(prisma)
        await client.query('RELEASE SAVEPOINT owner_transaction')
        return result
      } catch (error) {
        await client.query('ROLLBACK TO SAVEPOINT owner_transaction')
        await client.query('RELEASE SAVEPOINT owner_transaction')
        throw error
      }
    }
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
    assert.equal((await team.obterSessaoPainel(firstSession)).operador, null)
    const { identificarOperadorKit } = await load('src/services/kitOperatorService.ts')
    const identification = response()
    await identificarOperadorKit({ ...firstSession, body: { nomeCompleto: 'Operador Teste', cpf: '52998224725' } }, identification)
    assert.equal(identification.code, 200)
    const operator = (await team.obterSessaoPainel(firstSession)).operador
    assert.equal(operator.nome_completo, 'Operador Teste')
    const newDeviceSession = req(cookie(await team.autenticarEquipe('temporary-password-a')))
    assert.equal((await team.obterSessaoPainel(newDeviceSession)).operador.cpf, '52998224725')
    assert.equal((await client.query('SELECT operador_cpf FROM acessos_equipe_kits WHERE id = $1', [first.id])).rows[0].operador_cpf, '52998224725')
    assert.equal((await team.obterSessaoPainel(secondSession)).operador, null)

    await client.query(`CREATE TEMP TABLE pedidos (id text PRIMARY KEY, status text, kit_entregue_em timestamptz,
      nome_evento text, nome_pessoa text, codigo_pedido text) ON COMMIT DROP`)
    const orderId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
    await client.query('INSERT INTO pedidos VALUES ($1, $2, NULL, $3, $4, $5)', [orderId, 'APROVADO', 'Evento A', 'Participante Teste', 'TESTE01'])
    prisma.pedido.updateMany = async ({ where, data }) => ({ count: (await client.query(
      'UPDATE pedidos SET kit_entregue_em = $1 WHERE id = $2 AND status = $3 AND kit_entregue_em IS NULL',
      [data.kitEntregueEm, where.id, where.status])).rowCount })
    prisma.pedido.findUnique = async ({ where }) => (await client.query('SELECT status, kit_entregue_em AS "kitEntregueEm" FROM pedidos WHERE id = $1', [where.id])).rows[0]
    prisma.$transaction = async callback => {
      await client.query('SAVEPOINT delivery_transaction')
      try {
        const result = await callback(prisma)
        await client.query('RELEASE SAVEPOINT delivery_transaction')
        return result
      } catch (error) {
        await client.query('ROLLBACK TO SAVEPOINT delivery_transaction')
        await client.query('RELEASE SAVEPOINT delivery_transaction')
        throw error
      }
    }
    const { confirmarEntregaKit } = await load('src/services/kitDeliveryService.ts')
    await confirmarEntregaKit(orderId, undefined, operator)
    await assert.rejects(confirmarEntregaKit(orderId, undefined, operator), /KIT JÁ ENTREGUE/)
    const audits = (await client.query('SELECT * FROM aprovacoes_entrega_kits')).rows
    assert.equal(audits.length, 1)
    assert.equal(audits[0].nome_operador, 'Operador Teste')
    assert.equal(audits[0].cpf_operador, '52998224725')
    assert.equal(audits[0].acesso_id, first.id)
    const { listarAprovacoesKits } = await load('src/services/kitDeliveryAudit.ts')
    const firstHistory = response()
    await listarAprovacoesKits({ query: { acessoId: first.id } }, firstHistory)
    assert.equal(firstHistory.data.total, 1)
    assert.equal(firstHistory.data.aprovacoes[0].acessoId, first.id)
    const secondHistory = response()
    await listarAprovacoesKits({ query: { acessoId: second.id } }, secondHistory)
    assert.equal(secondHistory.data.total, 0)
    assert.deepEqual(secondHistory.data.aprovacoes, [])
    await client.query('UPDATE pedidos SET kit_entregue_em = NULL WHERE id = $1', [orderId])
    await client.query("ALTER TABLE aprovacoes_entrega_kits ADD CONSTRAINT falha_auditoria CHECK (nome_operador <> 'Falha Teste')")
    await assert.rejects(confirmarEntregaKit(orderId, undefined, { ...operator, nome_completo: 'Falha Teste' }))
    assert.equal((await client.query('SELECT kit_entregue_em FROM pedidos WHERE id = $1', [orderId])).rows[0].kit_entregue_em, null)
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
    assert.equal((await client.query('SELECT count(*)::integer AS total FROM aprovacoes_entrega_kits')).rows[0].total, 1, 'excluir senha preserva histórico')
    assert.equal((await team.autenticarEquipe('temporary-password-b')).id, second.id)
    const listed = response(); await team.consultarAcessoEquipe({}, listed)
    assert.equal(listed.data.acessos.some(access => 'password_hash' in access || 'password_lookup' in access), false)
  } finally {
    await client.query('ROLLBACK').catch(() => {})
    await client.end()
    await prisma.$disconnect()
  }
})
