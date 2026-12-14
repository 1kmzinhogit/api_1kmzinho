import test, { beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
const load = path => import(pathToFileURL(resolve(path)).href)
const { prisma } = await load('src/config/db.ts')
const auth = await load('src/services/adminAuthService.ts')
const team = await load('src/services/teamAccessService.ts')
const authController = await load('src/controllers/adminAuthController.ts')
const kitController = await load('src/controllers/kitDeliveryController.ts')
const dashboardController = await load('src/controllers/adminDashboardController.ts')
const orderController = await load('src/controllers/adminPedidoController.ts')
process.env.ADMIN_PASSWORD = 'admin-test-password'
process.env.ADMIN_SECRET_KEY = 'test-signing-secret'
process.env.ADMIN_AUTH_ENABLED = 'true'
const ids = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222']
const lookup = value => createHmac('sha256', process.env.ADMIN_SECRET_KEY).update('kit-delivery-password\0').update(value).digest('hex')
let accesses, statements
const response = () => ({ code: 200, locals: {}, status(code) { this.code = code; return this }, json(data) { this.data = data; return this }, setHeader(name, value) { this[name] = value } })
const cookie = (id = ids[0], revision = 1) => auth.criarCookieSessaoAdmin('kit_delivery', revision, id).cookie.split(';')[0]
const request = (path = '/admin/auth/session', method = 'GET', value = cookie()) => ({ headers: { cookie: value }, method, originalUrl: path, query: {} })

beforeEach(async () => {
  accesses = await Promise.all(ids.map(async (id, i) => ({ id, nome: `Equipe ${i}`, nome_evento: `Evento ${i ? 'B' : 'A'}`, enabled: true, password_hash: await team.hashTeamPassword(`team-password-${i}`), password_lookup: lookup(`team-password-${i}`), revision: 1 })))
  statements = []
  prisma.configLote.findMany = async () => ['Evento A', 'Evento B'].map(nomeEvento => ({ nomeEvento, precos: [] }))
  prisma.$queryRaw = async (parts, ...values) => {
    const sql = parts.join('?'); statements.push({ sql, values })
    if (sql.includes('WHERE enabled = true')) return accesses.filter(access => access.enabled && access.nome_evento && access.password_lookup === values[0])
    if (sql.startsWith('SELECT')) return sql.includes('WHERE id =') ? accesses.filter(access => access.id === values[0]) : [...accesses]
    if (sql.includes('INSERT INTO')) {
      if (accesses.some(access => access.password_lookup === values[5])) throw { meta: { code: '23505' } }
      const [id, nome, nome_evento, enabled, password_hash, password_lookup] = values
      const access = { id, nome, nome_evento, enabled, password_hash, password_lookup, revision: 1 }
      accesses.push(access); return [access]
    }
    if (sql.includes('UPDATE') && sql.includes('password_hash =')) {
      const [nome, nome_evento, enabled, password_hash, password_lookup, id] = values
      if (accesses.some(access => access.id !== id && access.password_lookup === password_lookup)) throw { meta: { code: '23505' } }
      const access = accesses.find(access => access.id === id)
      if (!access) return []
      Object.assign(access, { nome, nome_evento, enabled, password_hash, password_lookup, revision: access.revision + 1 }); return [access]
    }
    if (sql.includes('UPDATE')) {
      const access = accesses.find(access => access.id === values[1])
      if (!access || values[0] && !access.nome_evento) return []
      access.enabled = values[0]; access.revision++; return [access]
    }
    throw new Error(`SQL inesperado: ${sql}`)
  }
  prisma.$executeRaw = async (parts, ...values) => {
    statements.push({ sql: parts.join('?'), values })
    accesses = accesses.filter(access => access.id !== values[0]); return 1
  }
  prisma.pedido.findUnique = async ({ where }) => ({ nomeEvento: where.id === ids[0] ? 'Evento A' : 'Evento B' })
})

test('hash com salt, senha incorreta e valores malformados', async () => {
  assert.equal(await team.verifyTeamPassword('team-password-0', accesses[0].password_hash), true)
  assert.equal(await team.verifyTeamPassword('wrong-password', accesses[0].password_hash), false)
  assert.equal(await team.verifyTeamPassword({}, accesses[0].password_hash), false)
  assert.notEqual(await team.hashTeamPassword('team-password-0'), accesses[0].password_hash)
})
test('senhas diferentes autenticam em eventos diferentes', async () => {
  for (let i = 0; i < 2; i++) {
    const res = response()
    await authController.loginAdmin({ body: { password: `team-password-${i}` } }, res)
    assert.equal(res.code, 200); assert.equal(res.data.nomeEvento, i ? 'Evento B' : 'Evento A')
    const session = await team.obterSessaoPainel({ headers: { cookie: res['Set-Cookie'].split(';')[0] } })
    assert.equal(session.accessId, ids[i]); assert.equal(session.nomeEvento, res.data.nomeEvento)
  }
  assert.equal(await team.autenticarEquipe('wrong-password'), null)
})
test('administrador preservado e equipe nunca vira administrador', async () => {
  assert.equal(auth.sessaoAdminValida(request()), false)
  const adminCookie = auth.criarCookieSessaoAdmin().cookie.split(';')[0]
  assert.equal((await team.obterSessaoPainel(request('/admin/auth/session', 'GET', adminCookie))).role, 'admin')
  const legacyCookie = auth.criarCookieSessaoAdmin('kit_delivery', 1).cookie.split(';')[0]
  assert.equal(await team.obterSessaoPainel(request('/admin/auth/session', 'GET', legacyCookie)), null)
})
test('bloqueia administração, criação e exclusão para equipe', async () => {
  for (const [method, path] of [['GET', '/admin/acesso-equipe'], ['POST', '/admin/acesso-equipe'], ['DELETE', `/admin/acesso-equipe/${ids[0]}`], ['GET', '/admin/dashboard/resumo'], ['POST', `/admin/pedidos/${ids[0]}/verificar-pagamento`], ['DELETE', `/admin/pedidos/${ids[0]}/teste`]]) {
    const res = response(); await team.exigirSessaoPainel(request(path, method), res, () => assert.fail('Acesso indevido'))
    assert.equal(res.code, 403)
  }
})
test('busca exige participante e rejeita evento diferente', async () => {
  const req = request('/admin/inscricoes'); let res = response()
  await team.exigirSessaoPainel(req, res, () => assert.fail('Busca vazia')); assert.equal(res.code, 400)
  req.query = { cpf: '12345678901', nomeEvento: 'Evento B' }; res = response()
  await team.exigirSessaoPainel(req, res, () => assert.fail('Outro evento')); assert.equal(res.code, 403)
  req.query = { cpf: '12345678901' }; res = response(); let allowed = false
  await team.exigirSessaoPainel(req, res, () => { allowed = true }); assert.equal(allowed, true); assert.equal(res.locals.teamEvent, 'Evento A')
})
test('detalhe, edição, repasse, comprovante e entrega verificam o evento pelo ID', async () => {
  for (const [method, suffix] of [['GET', 'comprovante'], ['PATCH', 'kit'], ['GET', ''], ['PATCH', 'dados-kit'], ['POST', 'repasse']]) {
    const denied = response()
    await team.exigirSessaoPainel(request(`/admin/pedidos/${ids[1]}/${suffix}`, method), denied, () => assert.fail('ID de outro evento'))
    assert.equal(denied.code, 403)
    let allowed = false
    await team.exigirSessaoPainel(request(`/admin/pedidos/${ids[0]}/${suffix}`, method), response(), () => { allowed = true })
    assert.equal(allowed, true)
  }
})

test('edição e repasse fictícios também exigem o evento vinculado e ID válido', async () => {
  const fakeId = 'e17e6a00-0000-4000-8000-000000000099'
  for (const [method, suffix] of [['GET', ''], ['PATCH', 'dados-kit'], ['POST', 'repasse']]) {
    let res = response()
    await team.exigirSessaoPainel(request(`/admin/pedidos/${fakeId}/${suffix}`, method), res, () => assert.fail('Evento fictício de outro acesso'))
    assert.equal(res.code, 403)
    accesses[0].nome_evento = 'TESTE INTERNO — Entrega de kits'
    let allowed = false
    res = response()
    await team.exigirSessaoPainel(request(`/admin/pedidos/${fakeId}/${suffix}`, method), res, () => { allowed = true })
    assert.equal(allowed, true)
    accesses[0].nome_evento = 'Evento A'
    res = response()
    await team.exigirSessaoPainel(request(`/admin/pedidos/invalido/${suffix}`, method), res, () => assert.fail('ID inválido'))
    assert.equal(res.code, 400)
  }
})
test('a listagem de eventos retorna apenas o evento vinculado', async () => {
  const res = response(); res.locals.teamEvent = 'Evento B'
  await kitController.eventosEntregaKitAdmin({}, res)
  assert.deepEqual(res.data.eventos.map(event => event.nomeEvento), ['Evento B'])
})

test('detalhe para edição da equipe lê somente os campos de atendimento', async () => {
  let query
  prisma.pedido.findUnique = async args => { query = args; return { id: ids[0], nomeEvento: 'Evento A', nomePessoa: 'Pessoa Teste' } }
  const res = response(); res.locals.teamEvent = 'Evento A'
  await orderController.obterPedidoAdmin({ params: { id: ids[0] } }, res)
  assert.equal(res.code, 200)
  assert.equal(query.include, undefined)
  assert.equal(query.select.cpf, true)
  assert.equal(query.select.email, true)
  assert.equal(query.select.dataNascimento, true)
  for (const field of ['pagamentos', 'solicitacoesReembolso', 'referenciaExterna', 'idPagamento']) assert.equal(query.select[field], undefined)
  assert.equal(res['Cache-Control'], 'no-store')
})
test('consulta sem filtro de evento recebe o escopo da sessão no banco', async () => {
  const filters = []
  prisma.pedido.count = async ({ where }) => { filters.push(where); return 0 }
  prisma.pedido.findMany = async ({ where }) => { filters.push(where); return [] }
  const req = request('/admin/inscricoes'); req.query = { email: 'test@example.invalid' }
  const res = response()
  await team.exigirSessaoPainel(req, res, async () => { await dashboardController.listarPedidosAdmin(req, res) })
  assert.equal(res.code, 200); assert.ok(filters.length >= 2)
  assert.equal(filters.every(filter => filter.nomeEvento === 'Evento A'), true)
})
test('cria acesso com hash, sem expor credenciais e rejeita senha repetida', async () => {
  const payload = { enabled: true, nome: 'Mesa 2', nomeEvento: 'Evento A', password: 'new-team-password' }
  let res = response(); await team.salvarAcessoEquipe({ params: {}, body: payload }, res)
  assert.equal(res.code, 201); assert.deepEqual(Object.keys(res.data).sort(), ['enabled', 'id', 'nome', 'nomeEvento'])
  const stored = accesses.find(access => access.id === res.data.id)
  assert.equal(await team.verifyTeamPassword(payload.password, stored.password_hash), true)
  res = response(); await team.salvarAcessoEquipe({ params: {}, body: { ...payload, nomeEvento: 'Evento B' } }, res)
  assert.equal(res.code, 409)
})
test('redefinição invalida somente sessões daquele acesso', async () => {
  const req = request(); const other = request('/admin/auth/session', 'GET', cookie(ids[1]))
  const res = response(); await team.salvarAcessoEquipe({ params: { accessId: ids[0] }, body: { enabled: true, nome: 'Nova mesa', nomeEvento: 'Evento A', password: 'reset-team-password' } }, res)
  assert.equal(res.code, 200); assert.equal(await team.obterSessaoPainel(req), null)
  assert.equal((await team.obterSessaoPainel(other)).nomeEvento, 'Evento B')
  assert.equal(await team.autenticarEquipe('team-password-0'), null)
  assert.equal((await team.autenticarEquipe('reset-team-password')).id, ids[0])
})
test('desativar e reativar não recupera sessões antigas', async () => {
  const req = request()
  for (const enabled of [false, true]) {
    await team.salvarAcessoEquipe({ params: { accessId: ids[0] }, body: { enabled } }, response())
    assert.equal(await team.obterSessaoPainel(req), null)
  }
})
test('excluir exige confirmação e remove somente a senha selecionada', async () => {
  const req = request(); const res = response()
  await team.excluirAcessoEquipe({ params: { accessId: ids[0] }, body: {} }, res); assert.equal(res.code, 400)
  await team.excluirAcessoEquipe({ params: { accessId: ids[0] }, body: { confirmacao: 'EXCLUIR ACESSO' } }, response())
  assert.equal(await team.obterSessaoPainel(req), null); assert.equal(await team.autenticarEquipe('team-password-0'), null)
  assert.equal((await team.autenticarEquipe('team-password-1')).id, ids[1])
  assert.match(statements.at(-1).sql, /acessos_equipe_kits/)
  assert.equal(statements.some(statement => /DELETE FROM pedidos/.test(statement.sql)), false)
})
test('acesso legado sem evento não pode ser ativado', async () => {
  accesses[0].nome_evento = null; accesses[0].enabled = false
  const res = response(); await team.salvarAcessoEquipe({ params: { accessId: ids[0] }, body: { enabled: true } }, res)
  assert.equal(res.code, 409); assert.equal(await team.obterSessaoPainel(request()), null)
})
test('valida evento, senha administrativa e campos obrigatórios', async () => {
  for (const body of [{ enabled: true }, { enabled: true, nome: 'Mesa', nomeEvento: 'Evento A', password: 'admin-test-password' }, { enabled: true, nome: 'Mesa', nomeEvento: 'Outro evento', password: 'new-team-password' }]) {
    const res = response(); await team.salvarAcessoEquipe({ params: {}, body }, res); assert.equal(res.code, 400)
  }
})
test('falha de banco bloqueia equipe e não bloqueia sessão administrativa', async () => {
  prisma.$queryRaw = async () => { throw new Error('offline') }
  const res = response(); await team.exigirSessaoPainel(request(), res, () => assert.fail('Falha aberta'))
  assert.equal(res.code, 503)
  assert.equal((await team.obterSessaoPainel(request('/admin/auth/session', 'GET', auth.criarCookieSessaoAdmin().cookie.split(';')[0]))).role, 'admin')
})
