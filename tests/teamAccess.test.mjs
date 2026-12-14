import test from 'node:test'
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const load = path => import(pathToFileURL(resolve(path)).href)
const { prisma } = await load('src/config/db.ts')
const auth = await load('src/services/adminAuthService.ts')
const team = await load('src/services/teamAccessService.ts')
const controller = await load('src/controllers/adminAuthController.ts')

process.env.ADMIN_PASSWORD = 'admin-test-password'
process.env.ADMIN_SECRET_KEY = 'test-session-secret-for-local-tests'
process.env.ADMIN_AUTH_ENABLED = 'true'
let config = { enabled: true, password_hash: await team.hashTeamPassword('team-test-password'), revision: 1 }
prisma.$queryRaw = async () => [config]

function response() {
  return { code: 200, status(code) { this.code = code; return this }, json(data) { this.data = data; return this }, setHeader(name, value) { this[name] = value } }
}
function request(cookie, method = 'GET', path = '/admin/auth/session') {
  return { headers: { cookie }, method, originalUrl: path, query: {} }
}
const cookie = (role, revision) => auth.criarCookieSessaoAdmin(role, revision).cookie.split(';')[0]

test('senha da equipe usa hash com salt e rejeita senha incorreta', async () => {
  assert.equal(await team.verifyTeamPassword('team-test-password', config.password_hash), true)
  assert.equal(await team.verifyTeamPassword('wrong-password', config.password_hash), false)
  assert.notEqual(await team.hashTeamPassword('team-test-password'), config.password_hash)
})

test('login identifica administrador e equipe sem expor hash', async () => {
  for (const [password, role] of [['admin-test-password', 'admin'], ['team-test-password', 'kit_delivery']]) {
    const res = response()
    await controller.loginAdmin({ body: { password } }, res)
    assert.equal(res.code, 200)
    assert.equal(res.data.role, role)
    assert.equal(res.data.password_hash, undefined)
  }
})

test('equipe não passa nas verificações administrativas existentes', () => {
  assert.equal(auth.sessaoAdminValida(request(cookie('kit_delivery', 1))), false)
  assert.equal(auth.sessaoAdminValida(request(cookie('admin'))), true)
})

test('bloqueia rotas administrativas, repasse, edição e reinício de testes', async () => {
  for (const [method, path] of [['GET', '/admin/dashboard/resumo'], ['PUT', '/admin/acesso-equipe'], ['GET', '/admin/pedidos/123'], ['PATCH', '/admin/pedidos/123/dados-kit'], ['POST', '/admin/pedidos/123/repasse'], ['POST', '/admin/entrega-kits/teste/reiniciar']]) {
    const res = response()
    await team.exigirSessaoPainel(request(cookie('kit_delivery', 1), method, path), res, () => assert.fail('Acesso indevido'))
    assert.equal(res.code, 403)
  }
})

test('permite somente operações da entrega e exige pesquisa de participante', async () => {
  for (const [method, path] of [['GET', '/admin/entrega-kits/eventos'], ['GET', '/admin/pedidos/123/comprovante'], ['PATCH', '/admin/pedidos/123/kit'], ['POST', '/admin/auth/logout']]) {
    let allowed = false
    await team.exigirSessaoPainel(request(cookie('kit_delivery', 1), method, path), response(), () => { allowed = true })
    assert.equal(allowed, true)
  }
  const req = request(cookie('kit_delivery', 1), 'GET', '/admin/inscricoes')
  const res = response()
  await team.exigirSessaoPainel(req, res, () => assert.fail('Busca vazia'))
  assert.equal(res.code, 400)
  req.query.cpf = '12345678901'
  let allowed = false
  await team.exigirSessaoPainel(req, response(), () => { allowed = true })
  assert.equal(allowed, true)
})

test('desativação, troca e reativação invalidam as sessões antigas', async () => {
  const req = request(cookie('kit_delivery', 1))
  config.enabled = false
  assert.equal(await team.obterSessaoPainel(req), null)
  assert.equal(await team.autenticarEquipe('team-test-password'), null)
  config = { ...config, enabled: true, revision: 2 }
  assert.equal(await team.obterSessaoPainel(req), null)
  assert.equal((await team.obterSessaoPainel(request(cookie('kit_delivery', 2)))).role, 'kit_delivery')
  assert.equal((await team.obterSessaoPainel(request(cookie('admin')))).role, 'admin')
})

test('falha no banco bloqueia equipe e preserva acesso administrativo', async () => {
  prisma.$queryRaw = async () => { throw new Error('offline') }
  const res = response()
  await team.exigirSessaoPainel(request(cookie('kit_delivery', 2)), res, () => assert.fail('Acesso sem validar banco'))
  assert.equal(res.code, 503)
  assert.equal((await team.obterSessaoPainel(request(cookie('admin')))).role, 'admin')
})

test('configuração valida senha e impede reutilizar senha administrativa', async () => {
  for (const body of [{ enabled: 'true' }, { enabled: true, password: 'short' }, { enabled: true, password: 'admin-test-password' }]) {
    const res = response()
    await team.salvarAcessoEquipe({ body }, res)
    assert.equal(res.code, 400)
  }
})

test('salva somente hash, incrementa revisão e não retorna credenciais', async () => {
  let captured
  prisma.$queryRaw = async (sql, ...values) => {
    captured = { sql: sql.join('?'), values }
    return [{ ...config, enabled: true }]
  }
  const res = response()
  await team.salvarAcessoEquipe({ body: { enabled: true, password: 'new-team-password' } }, res)
  assert.equal(res.code, 200)
  assert.deepEqual(res.data, { enabled: true, configured: true })
  assert.match(captured.sql, /revision = revision \+ 1/)
  assert.equal(captured.values.includes('new-team-password'), false)
  assert.equal(await team.verifyTeamPassword('new-team-password', captured.values[1]), true)
  await team.salvarAcessoEquipe({ body: { enabled: false } }, response())
  assert.equal(captured.values[0], false)
  assert.equal(captured.values[1], null)
  prisma.$queryRaw = async () => []
  const empty = response()
  await team.salvarAcessoEquipe({ body: { enabled: true } }, empty)
  assert.equal(empty.code, 400)
})

