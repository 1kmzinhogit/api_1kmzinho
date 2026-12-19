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
let accesses, statements, identities, autoIdentified
const response = () => ({ code: 200, locals: {}, status(code) { this.code = code; return this }, json(data) { this.data = data; return this }, setHeader(name, value) { this[name] = value } })
const cookie = (id = ids[0], revision = 1) => auth.criarCookieSessaoAdmin('kit_delivery', revision, id).cookie.split(';')[0]
const request = (path = '/admin/auth/session', method = 'GET', value = cookie()) => ({ headers: { cookie: value }, method, originalUrl: path, query: {} })

beforeEach(async () => {
  accesses = await Promise.all(ids.map(async (id, i) => ({ id, nome: `Equipe ${i}`, nome_evento: `Evento ${i ? 'B' : 'A'}`, enabled: true, password_hash: await team.hashTeamPassword(`team-password-${i}`), password_lookup: lookup(`team-password-${i}`), revision: 1 })))
  statements = []
  prisma.$transaction = async callback => callback(prisma)
  identities = new Map(); autoIdentified = true
  prisma.configLote.findMany = async () => ['Evento A', 'Evento B'].map(nomeEvento => ({ nomeEvento, precos: [] }))
  prisma.$queryRaw = async (parts, ...values) => {
    const sql = parts.join('?'); statements.push({ sql, values })
    if (sql.includes('identificacoes_entrega_kits')) {
      if (sql.includes('INSERT')) {
        const [sessao_id, acesso_id, nome_completo, cpf] = values
        if (!identities.has(sessao_id)) identities.set(sessao_id, { sessao_id, acesso_id, nome_completo, cpf })
        return [identities.get(sessao_id)]
      }
      return identities.has(values[0]) ? [identities.get(values[0])] : autoIdentified
        ? [{ sessao_id: values[0], acesso_id: values[1], nome_completo: 'Operador Teste', cpf: '52998224725' }] : []
    }
    if (sql.includes('WHERE enabled = true')) return accesses.filter(access => access.enabled && access.nome_evento && access.password_lookup === values[0])
    if (sql.startsWith('SELECT')) return sql.includes('WHERE id =') ? accesses.filter(access => access.id === values[0]) : [...accesses]
    if (sql.includes('INSERT INTO')) {
      if (accesses.some(access => access.password_lookup === values[5])) throw { meta: { code: '23505' } }
      const [id, nome, nome_evento, enabled, password_hash, password_lookup, operador_nome_completo, operador_cpf] = values
      const access = { id, nome, nome_evento, enabled, password_hash, password_lookup, operador_nome_completo, operador_cpf, revision: 1 }
      accesses.push(access); return [access]
    }
    if (sql.includes('UPDATE') && sql.includes('password_hash =')) {
      const [nome, nome_evento, enabled, password_hash, password_lookup, alterarDono, operador_nome_completo, , operador_cpf] = values
      const id = values.at(-1)
      if (accesses.some(access => access.id !== id && access.password_lookup === password_lookup)) throw { meta: { code: '23505' } }
      const access = accesses.find(access => access.id === id)
      if (!access) return []
      Object.assign(access, { nome, nome_evento, enabled, password_hash, password_lookup, revision: access.revision + 1 });
      if (alterarDono) Object.assign(access, { operador_nome_completo, operador_cpf })
      return [access]
    }
    if (sql.includes('UPDATE')) {
      const access = accesses.find(access => access.id === values[1])
      if (!access || values[0] && !access.nome_evento) return []
      access.enabled = values[0]; access.revision++; return [access]
    }
    throw new Error(`SQL inesperado: ${sql}`)
  }
  prisma.$executeRaw = async (parts, ...values) => {
    const sql = parts.join('?'); statements.push({ sql, values })
    if (sql.includes('SET operador_nome_completo')) {
      const access = accesses.find(access => access.id === values[2])
      if (access) Object.assign(access, { operador_nome_completo: values[0], operador_cpf: values[1] })
      return access ? 1 : 0
    }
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
test('admin e equipe veem a mesma inscrição aprovada antes de outra tentativa pendente', async () => {
  const base = { nomePessoa: 'Participante Teste', nomeEvento: 'Evento A', criadoEm: new Date('2026-12-07T00:00:00Z'), kitEntregueEm: null, total: 85, pagamentos: [] }
  const approved = { ...base, id: ids[0], status: 'APROVADO' }
  const pending = { ...base, id: ids[1], status: 'PENDENTE' }
  prisma.pedido.count = async ({ where }) => where.AND ? 1 : 2
  prisma.pedido.findMany = async ({ where }) => where.AND[1].status === 'APROVADO' ? [approved] : [pending]
  const query = { cpf: '52998224725', entregaKit: 'true' }
  const adminRes = response()
  await dashboardController.listarPedidosAdmin({ query: { ...query, nomeEvento: 'Evento A' } }, adminRes)
  const teamRes = response()
  const teamReq = request('/admin/inscricoes'); teamReq.query = query
  await team.exigirSessaoPainel(teamReq, teamRes, async () => dashboardController.listarPedidosAdmin(teamReq, teamRes))
  assert.equal(teamRes.code, 200)
  assert.equal(teamRes.data.totalAprovadas, 1)
  assert.deepEqual(teamRes.data.pedidos.map(order => [order.id, order.status]), adminRes.data.pedidos.map(order => [order.id, order.status]))
  assert.equal(teamRes.data.pedidos[0].status, 'APROVADO')
  assert.equal(teamRes.data.pedidos[1].status, 'PENDENTE')
  assert.equal(teamRes['Cache-Control'], 'no-store')
})

test('cria acesso com hash, sem expor credenciais e rejeita senha repetida', async () => {
  const payload = { enabled: true, nome: 'Mesa 2', nomeEvento: 'Evento A', password: 'new-team-password' }
  let res = response(); await team.salvarAcessoEquipe({ params: {}, body: payload }, res)
  assert.equal(res.code, 201); assert.deepEqual(Object.keys(res.data).sort(), ['enabled', 'id', 'nome', 'nomeEvento', 'operador'])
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

test('senha existente abre sessão pendente e bloqueia kits antes da identificação', async () => {
  autoIdentified = false
  const login = response()
  await authController.loginAdmin({ body: { password: 'team-password-0' } }, login)
  assert.equal(login.data.identificacaoObrigatoria, true)
  const sessionCookie = login['Set-Cookie'].split(';')[0]
  const blocked = response()
  await team.exigirSessaoPainel(request(`/admin/pedidos/${ids[0]}/kit`, 'PATCH', sessionCookie), blocked, () => assert.fail('Entrega sem operador'))
  assert.equal(blocked.code, 403)
  assert.equal(blocked.data.codigo, 'IDENTIFICACAO_OBRIGATORIA')
  const session = response()
  await authController.sessaoAdmin(request('/admin/auth/session', 'GET', sessionCookie), session)
  assert.equal(session.data.identificacaoObrigatoria, true)
});

test('identificação fica na sessão, é imutável e não vaza CPF completo na resposta', async () => {
  autoIdentified = false
  const { identificarOperadorKit } = await load('src/services/kitOperatorService.ts')
  const currentCookie = cookie()
  const current = request('/admin/auth/identificacao', 'POST', currentCookie)
  current.body = { nomeCompleto: '  Operador   Teste ', cpf: '529.982.247-25' }
  let res = response()
  await identificarOperadorKit(current, res)
  assert.equal(res.code, 200); assert.equal(res.data.identificacaoObrigatoria, false)
  assert.equal(res.data.operador.nomeCompleto, 'Operador Teste')
  assert.equal(JSON.stringify(res.data).includes('52998224725'), false)
  const session = await team.obterSessaoPainel(current)
  assert.equal(session.operador.cpf, '52998224725')
  assert.equal((await team.obterSessaoPainel(request())).operador.nome_completo, 'Operador Teste', 'outra sessão da mesma senha carrega o responsável do perfil')
  current.body = { nomeCompleto: 'Outra Pessoa', cpf: '11144477735' }
  res = response(); await identificarOperadorKit(current, res)
  assert.equal(res.code, 409)
  assert.equal((await team.obterSessaoPainel(current)).operador.nome_completo, 'Operador Teste')
});

test('nome incompleto e CPF inválido não são persistidos; equipe não consulta histórico', async () => {
  autoIdentified = false
  const { identificarOperadorKit } = await load('src/services/kitOperatorService.ts')
  for (const body of [{ nomeCompleto: 'Pessoa', cpf: '52998224725' }, { nomeCompleto: 'Pessoa Teste', cpf: '11111111111' }]) {
    const req = request('/admin/auth/identificacao', 'POST'); req.body = body
    const res = response(); await identificarOperadorKit(req, res)
    assert.equal(res.code, 400)
  }
  assert.equal(identities.size, 0)
  const res = response()
  await team.exigirSessaoPainel(request('/admin/entrega-kits/aprovacoes'), res, () => assert.fail('Histórico privado'))
  assert.equal(res.code, 403)
});

test('relogin em outra máquina, sem cookies, carrega o responsável vinculado e libera os kits', async () => {
  autoIdentified = false
  const { identificarOperadorKit } = await load('src/services/kitOperatorService.ts')
  const firstCookie = cookie()
  const identification = request('/admin/auth/identificacao', 'POST', firstCookie)
  identification.body = { nomeCompleto: 'Operador Teste', cpf: '52998224725' }
  const saved = response(); await identificarOperadorKit(identification, saved)
  const login = response()
  await authController.loginAdmin({ headers: {}, body: { password: 'team-password-0' } }, login)
  assert.equal(login.data.identificacaoSalva, null)
  assert.equal(login.data.identificacaoObrigatoria, false)
  assert.equal(login.data.operador.nomeCompleto, 'Operador Teste')
  const newCookie = login['Set-Cookie'].split(';')[0]
  const res = response()
  let allowed = false
  await team.exigirSessaoPainel(request(`/admin/pedidos/${ids[0]}/kit`, 'PATCH', newCookie), res, () => { allowed = true })
  assert.equal(allowed, true)
  assert.equal(res.locals.operadorEntrega.cpf, '52998224725')
});

test('histórico com filtro permanece exclusivo do acesso principal', async () => {
  const req = request(`/admin/entrega-kits/aprovacoes?acessoId=${ids[0]}`)
  const res = response()
  await team.exigirSessaoPainel(req, res, () => assert.fail('Equipe não pode ler histórico'))
  assert.equal(res.code, 403)
});

test('sair preserva os campos da identificação existente para o próximo login', async () => {
  const logout = response(); await authController.logoutAdmin(request('/admin/auth/logout', 'POST'), logout)
  assert.match(logout['Set-Cookie'][0], /Max-Age=0/)
  const remembered = logout['Set-Cookie'][1].split(';')[0]
  const login = response()
  await authController.loginAdmin({ headers: { cookie: remembered }, body: { password: 'team-password-0' } }, login)
  assert.deepEqual(login.data.identificacaoSalva, { nomeCompleto: 'Operador Teste', cpf: '52998224725' })
  assert.equal(login.data.identificacaoObrigatoria, true)
});

test('apenas administrador corrige o responsável com nova senha e revoga sessões anteriores', async () => {
  autoIdentified = false
  const { identificarOperadorKit } = await load('src/services/kitOperatorService.ts')
  const oldCookie = cookie()
  const first = request('/admin/auth/identificacao', 'POST', oldCookie)
  first.body = { nomeCompleto: 'Pessoa Original', cpf: '52998224725' }
  let res = response(); await identificarOperadorKit(first, res); assert.equal(res.code, 200)
  const oldIdentity = [...identities.values()][0]
  const other = request('/admin/auth/identificacao', 'POST')
  other.body = { nomeCompleto: 'Outra Pessoa', cpf: '11144477735' }
  res = response(); await identificarOperadorKit(other, res); assert.equal(res.code, 409)
  const admin = response()
  const samePassword = response()
  await team.salvarAcessoEquipe({ params: { accessId: ids[0] }, body: { nome: 'Pessoa nova', nomeEvento: 'Evento A', enabled: true,
    password: 'team-password-0', operador: { nomeCompleto: 'Outra Pessoa', cpf: '11144477735' } } }, samePassword)
  assert.equal(samePassword.code, 400, 'trocar de pessoa deve substituir a senha antiga')
  await team.salvarAcessoEquipe({ params: { accessId: ids[0] }, body: { nome: 'Pessoa nova', nomeEvento: 'Evento A', enabled: true,
    password: 'replacement-password', operador: { nomeCompleto: 'Outra Pessoa', cpf: '11144477735' } } }, admin)
  assert.equal(admin.code, 200); assert.equal(admin.data.operador.cpf, '11144477735')
  assert.equal(await team.obterSessaoPainel(request('/admin/auth/session', 'GET', oldCookie)), null)
  const login = response()
  await authController.loginAdmin({ headers: {}, body: { password: 'replacement-password' } }, login)
  assert.equal(login.data.operador.nomeCompleto, 'Outra Pessoa'); assert.equal(login.data.identificacaoObrigatoria, false)
  assert.equal(oldIdentity.nome_completo, 'Pessoa Original', 'identificação histórica não pode ser reescrita')
  const otherProfile = response()
  await authController.loginAdmin({ headers: {}, body: { password: 'team-password-1' } }, otherProfile)
  assert.equal(otherProfile.data.identificacaoObrigatoria, true)
});
