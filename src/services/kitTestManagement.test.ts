import assert from 'node:assert/strict';
import { after, before, beforeEach, mock, test } from 'node:test';
import { inflateSync } from 'node:zlib';
import type { AddressInfo } from 'node:net';
import { writeFileSync } from 'node:fs';

process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = 'postgresql://test:test@127.0.0.1:1/test';
process.env.DIRECT_URL = process.env.DATABASE_URL;
process.env.MP_ACCESS_TOKEN = 'TEST-kits-isolados';
process.env.ADMIN_SECRET_KEY = 'local-kits-isolados-session';
process.env.ADMIN_AUTH_ENABLED = 'true';
const unexpected = async (): Promise<never> => { throw new Error('Escrita ou leitura de dados reais bloqueada'); };
const states = new Map<string, { id: string; dados: Record<string, string | null>; atualizado_em: Date }>();
const deliveries = new Map<string, Date>();
let queue = Promise.resolve();
const client = {
  pedido: { findUnique: unexpected, update: unexpected, findMany: unexpected },
  pagamento: { findFirst: unexpected },
  configLote: { findFirst: unexpected },
  entregaKitTeste: {
    findMany: async () => [...deliveries].map(([id, kitEntregueEm]) => ({ id, kitEntregueEm })),
    create: async ({ data }: { data: { id: string; kitEntregueEm: Date } }) => { deliveries.set(data.id, data.kitEntregueEm); return data; },
    deleteMany: async () => { const count = deliveries.size; deliveries.clear(); return { count }; },
  },
  $queryRaw: async () => [...states.values()],
  $executeRaw: async (parts: TemplateStringsArray, ...values: unknown[]) => {
    const sql = parts.join('?');
    if (sql.includes('pg_advisory_xact_lock')) return 1;
    if (sql.includes('INSERT INTO aprovacoes_entrega_kits')) return 1;
    if (sql.includes('unnest')) {
      for (const id of values[0] as string[]) states.set(id, { id, dados: {}, atualizado_em: new Date(Math.max(Date.now(), (states.get(id)?.atualizado_em.getTime() ?? 0) + 1)) });
      return 96;
    }
    assert.ok(sql.includes('INSERT INTO atendimentos_kits_teste'));
    states.set(values[0] as string, { id: values[0] as string, dados: JSON.parse(values[1] as string), atualizado_em: values[2] as Date });
    return 1;
  },
  $transaction: (callback: (tx: import('@prisma/client').Prisma.TransactionClient) => Promise<unknown>): Promise<unknown> => {
    const result = queue.then(() => callback(client as unknown as import('@prisma/client').Prisma.TransactionClient));
    queue = result.then(() => undefined, () => undefined);
    return result;
  },
};
global.prismaGlobal = client as unknown as import('@prisma/client').PrismaClient;
const { app } = await import('../app.js');
const { criarCookieSessaoAdmin } = await import('./adminAuthService.js');
const { participantesTesteKits, EVENTO_TESTE_KITS, CONFIRMACAO_REINICIAR_KITS } = await import('./kitDeliveryTestService.js');
const { cenariosTesteAtendimento } = await import('./kitTestScenarios.js');
const server = app.listen(0, '127.0.0.1');
let origin: string;
const id = participantesTesteKits[5]!.id;
const headers = () => ({ Cookie: criarCookieSessaoAdmin().cookie.split(';')[0]!, 'Content-Type': 'application/json' });
const request = (route: string, method = 'GET', body?: unknown) => fetch(`${origin}${route}`, { method, headers: headers(), ...(body ? { body: JSON.stringify(body) } : {}) });
const detail = async (target = id) => (await request(`/admin/pedidos/${target}`)).json();
const search = async (cpf: string) => (await request(`/admin/inscricoes?${new URLSearchParams({ nomeEvento: EVENTO_TESTE_KITS, cpf })}`)).json();
const kit = (version: string) => ({ numeroCamisa: 'GG', nomeNaCamisa: 'MARINA', corCamisa: 'Azul', equipe: 'Equipe Teste', esperadoAtualizadoEm: version });
const transfer = (version: string) => ({ nomePessoa: 'Marina Teste Repasse', cpf: '90000000175', email: 'marina.repasse@example.invalid', dataNascimento: '1994-05-12', contato: '00000000000', codigoComprovante: 'TESTE-SILVETES-6', comprovanteConferido: true, esperadoAtualizadoEm: version });
function pdfText(buffer: Buffer) {
  return [...buffer.toString('latin1').matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)].map(match => {
    try { return [...inflateSync(Buffer.from(match[1]!, 'latin1')).toString('latin1').matchAll(/<([0-9a-f]+)>/gi)].map(item => Buffer.from(item[1]!, 'hex').toString('latin1')).join(''); } catch { return ''; }
  }).join('');
}
before(async () => {
  if (!server.listening) await new Promise<void>(resolve => server.once('listening', resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
beforeEach(() => { states.clear(); deliveries.clear(); });
after(async () => { mock.restoreAll(); await new Promise<void>(resolve => server.close(() => resolve())); });

const searchBy = (filters: Record<string, string>) => request(`/admin/inscricoes?${new URLSearchParams({ nomeEvento: EVENTO_TESTE_KITS, ...filters })}`);

test('todos os perfis fictícios têm e-mail único, nascimento e telefone sintéticos', () => {
  assert.equal(new Set(participantesTesteKits.map(order => order.email)).size, 156);
  for (const order of participantesTesteKits) {
    assert.match(order.email, /^[^\s@]+@example\.invalid$/);
    assert.match(order.dataNascimento, /^1990-\d{2}-15$/);
    assert.equal(order.contato, '00000000000');
  }
});

test('os 60 e-mails da relação encontram os mesmos cadastros que CPF, nome e nascimento', async () => {
  for (const scenario of cenariosTesteAtendimento) {
    const byEmailResponse = await searchBy({ email: scenario.emailNovoTitular.toUpperCase() });
    assert.equal(byEmailResponse.status, 200);
    const byEmail = await byEmailResponse.json();
    assert.equal(byEmail.total, 1);
    const order = byEmail.pedidos[0];
    assert.equal(order.nomePessoa, scenario.nomePessoa);
    assert.equal(order.cpf, scenario.cpf);
    assert.equal(order.email, scenario.emailNovoTitular);
    assert.equal(order.dataNascimento, scenario.dataNascimentoNovoTitular);
    assert.equal(order.contato, scenario.contatoNovoTitular);
    const byIdentity = await (await searchBy({ cpf: scenario.cpf, nomeAproximado: scenario.nomePessoa, dataNascimento: scenario.dataNascimentoNovoTitular })).json();
    assert.equal(byIdentity.total, 1);
    assert.equal(byIdentity.pedidos[0].id, order.id);
  }
});

test('completar perfis preserva repasses e entregas existentes e invalida conferência antiga', async () => {
  const oldVersion = '2026-12-13T12:00:00.000Z';
  states.set(id, { id, dados: { nomePessoa: 'Marina Preservada', cpf: '90000000175', email: 'preservado@example.invalid', dataNascimento: '1994-05-12', contato: '00000000000' }, atualizado_em: new Date(oldVersion) });
  const deliveredAt = new Date('2026-12-13T13:00:00.000Z');
  deliveries.set(id, deliveredAt);
  const current = await detail();
  assert.equal(current.nomePessoa, 'Marina Preservada');
  assert.equal(current.email, 'preservado@example.invalid');
  assert.equal(current.dataNascimento, '1994-05-12');
  assert.equal(current.kitEntregueEm, deliveredAt.toISOString());
  assert.notEqual(current.atualizadoEm, oldVersion);
  assert.equal((await (await searchBy({ email: 'preservado@example.invalid' })).json()).pedidos[0].id, id);
  deliveries.clear();
  assert.equal((await request(`/admin/pedidos/${id}/kit`, 'PATCH', { esperadoAtualizadoEm: oldVersion })).status, 409);
});

test('evento interno encontra Ana por nome completo, parcial e com erro de digitação', async () => {
  for (const nomeAproximado of ['Ana Teste Atendimento 01', 'ana atendimento 01', 'Ana Teste Atendimneto 01']) {
    const response = await searchBy({ nomeAproximado });
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.equal(result.total, 1);
    assert.equal(result.pedidos[0].cpf, '00000000097');
  }
});

test('editar participante fictício atualiza todos os campos e buscas sem alterar inscrição ou pagamento', async () => {
  const initial = await detail();
  const payload = { ...kit(initial.atualizadoEm), nomePessoa: 'Marina Corrigida', cpf: '90000000175', email: 'corrigida@example.invalid', dataNascimento: '1992-07-12', contato: '00000000000', codigoComprovante: initial.codigoPedido, comprovanteConferido: true };
  assert.equal((await request(`/admin/pedidos/${id}/dados-kit`, 'PATCH', payload)).status, 200);
  const current = await detail();
  for (const key of ['nomePessoa', 'cpf', 'email', 'dataNascimento', 'contato', 'numeroCamisa']) assert.equal(current[key], payload[key as keyof typeof payload]);
  for (const key of ['id', 'numeroInscricao', 'codigoPedido', 'total', 'status']) assert.equal(current[key], initial[key]);
  assert.equal((await search(initial.cpf)).total, 0);
  assert.equal((await (await searchBy({ email: initial.email })).json()).total, 0);
  for (const filter of [{ cpf: payload.cpf }, { email: payload.email }, { nomeAproximado: payload.nomePessoa }, { dataNascimento: payload.dataNascimento }] as Record<string, string>[]) {
    assert.equal((await (await searchBy(filter)).json()).pedidos[0].id, id);
  }
  assert.equal((await request(`/admin/pedidos/${id}/kit`, 'PATCH', { esperadoAtualizadoEm: initial.atualizadoEm })).status, 409);
});

test('correção fictícia rejeita código incorreto, CPF duplicado ou fora da lista e e-mail externo', async () => {
  const initial = await detail();
  const base = { ...kit(initial.atualizadoEm), email: 'corrigida@example.invalid', codigoComprovante: initial.codigoPedido, comprovanteConferido: true };
  for (const patch of [{ codigoComprovante: 'OUTRO' }, { cpf: '52998224725' }, { email: 'pessoa@example.com' }]) {
    assert.equal((await request(`/admin/pedidos/${id}/dados-kit`, 'PATCH', { ...base, ...patch })).status, 400);
  }
  states.set(participantesTesteKits[0]!.id, { id: participantesTesteKits[0]!.id, dados: { cpf: '90000000175' }, atualizado_em: new Date() });
  assert.equal((await request(`/admin/pedidos/${id}/dados-kit`, 'PATCH', { ...base, cpf: '90000000175' })).status, 409);
  assert.equal((await detail()).cpf, initial.cpf);
});

test('nome filtra antes da paginação e combina com CPF', async () => {
  const response = await searchBy({ nomeAproximado: 'Ana Atendimento', pagina: '2', limite: '2' });
  const result = await response.json();
  assert.equal(response.status, 200);
  assert.equal(result.total, 5);
  assert.equal(result.totalPaginas, 3);
  assert.deepEqual(result.pedidos.map((order: { cpf: string }) => order.cpf), ['00000000121', '00000000133']);
  assert.equal((await (await searchBy({ nomeAproximado: 'Ana Atendimento 01', cpf: '00000000098' })).json()).total, 0);
  assert.equal((await (await searchBy({ nomeAproximado: 'Pessoa Inexistente' })).json()).total, 0);
});

test('repasse atualiza busca por nome, e-mail e nascimento sem consultar pedidos reais', async () => {
  const initial = await detail();
  assert.equal((await request(`/admin/pedidos/${id}/repasse`, 'POST', transfer(initial.atualizadoEm))).status, 200);
  for (const filters of [
    { nomeAproximado: 'Marina Teste Repasse' },
    { email: 'MARINA.REPASSE@example.invalid' },
    { dataNascimento: '1994-05-12' },
  ] as Record<string, string>[]) {
    const response = await searchBy(filters);
    const result = await response.json();
    assert.equal(response.status, 200);
    assert.equal(result.total, 1);
    assert.equal(result.pedidos[0].id, id);
  }
  assert.equal((await (await searchBy({ nomeAproximado: initial.nomePessoa })).json()).total, 0);
});

test('evento interno rejeita busca vazia e entradas inválidas', async () => {
  mock.method(console, 'error', () => undefined);
  for (const filters of [{}, { cpf: '97' }, { nomeAproximado: 'An' }, { email: 'invalido' }, { dataNascimento: '1994-02-31' }] as Record<string, string>[]) {
    assert.equal((await searchBy(filters)).status, 400);
  }
});

test('editar e repassar preserva inscrição e atualiza consulta e conteúdo do PDF', async () => {
  const initial = await detail();
  assert.equal((await request(`/admin/pedidos/${id}/dados-kit`, 'PATCH', kit(initial.atualizadoEm))).status, 200);
  const edited = await detail();
  assert.equal(edited.numeroCamisa, 'GG');
  assert.notEqual(edited.atualizadoEm, initial.atualizadoEm);
  assert.equal((await request(`/admin/pedidos/${id}/repasse`, 'POST', transfer(edited.atualizadoEm))).status, 200);
  const moved = await detail();
  assert.equal((await search(initial.cpf)).total, 0);
  assert.equal((await search(moved.cpf)).pedidos[0].nomePessoa, 'Marina Teste Repasse');
  assert.equal(moved.numeroInscricao, initial.numeroInscricao);
  assert.equal(moved.total, initial.total);
  assert.equal(moved.numeroCamisa, 'GG');
  const response = await request(`/admin/pedidos/${id}/comprovante`);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const pdf = Buffer.from(await response.arrayBuffer());
  const text = pdfText(pdf);
  for (const value of ['Marina Teste Repasse', 'GG', 'MARINA', 'Azul', 'Equipe Teste', 'SEM VALIDADE']) assert.ok(text.includes(value), value);
  writeFileSync(new URL('../../../comprovante-teste.pdf', import.meta.url), pdf);
});

test('tela anterior ao repasse não entrega nem sobrescreve o novo titular', async () => {
  const initial = await detail();
  await request(`/admin/pedidos/${id}/repasse`, 'POST', transfer(initial.atualizadoEm));
  assert.equal((await request(`/admin/pedidos/${id}/kit`, 'PATCH', { esperadoAtualizadoEm: initial.atualizadoEm })).status, 409);
  assert.equal((await request(`/admin/pedidos/${id}/dados-kit`, 'PATCH', kit(initial.atualizadoEm))).status, 409);
  const current = await detail();
  assert.equal((await request(`/admin/pedidos/${id}/kit`, 'PATCH', { esperadoAtualizadoEm: current.atualizadoEm })).status, 200);
  assert.equal((await request(`/admin/pedidos/${id}/repasse`, 'POST', transfer(current.atualizadoEm))).status, 409);
});

test('código incorreto, CPF fora da lista e e-mail real não alteram teste', async () => {
  const initial = await detail();
  for (const patch of [{ codigoComprovante: 'ERRADO' }, { cpf: '52998224725' }, { email: 'marina@example.com' }, { comprovanteConferido: false }]) {
    assert.equal((await request(`/admin/pedidos/${id}/repasse`, 'POST', { ...transfer(initial.atualizadoEm), ...patch })).status, 400);
    assert.equal(states.size, 0);
  }
});

test('reinício restaura kit e titular e invalida telas anteriores', async () => {
  const initial = await detail();
  await request(`/admin/pedidos/${id}/dados-kit`, 'PATCH', kit(initial.atualizadoEm));
  const edited = await detail();
  await request(`/admin/pedidos/${id}/repasse`, 'POST', transfer(edited.atualizadoEm));
  const moved = await detail();
  await request(`/admin/pedidos/${id}/kit`, 'PATCH', { esperadoAtualizadoEm: moved.atualizadoEm });
  assert.equal((await request('/admin/entrega-kits/teste/reiniciar', 'POST', { confirmacao: CONFIRMACAO_REINICIAR_KITS })).status, 200);
  const reset = await detail();
  assert.equal(reset.cpf, initial.cpf);
  assert.equal(reset.numeroCamisa, initial.numeroCamisa);
  assert.equal(reset.kitEntregueEm, null);
  assert.notEqual(reset.atualizadoEm, initial.atualizadoEm);
  assert.equal((await search('90000000175')).total, 0);
  assert.equal((await request(`/admin/pedidos/${id}/kit`, 'PATCH', { esperadoAtualizadoEm: initial.atualizadoEm })).status, 409);
});

test('duas mesas não repassam para o mesmo CPF nem entregam duas vezes', async () => {
  const initial = await detail();
  const otherId = participantesTesteKits[6]!.id;
  const other = await detail(otherId);
  const responses = await Promise.all([
    request(`/admin/pedidos/${id}/repasse`, 'POST', transfer(initial.atualizadoEm)),
    request(`/admin/pedidos/${otherId}/repasse`, 'POST', { ...transfer(other.atualizadoEm), codigoComprovante: other.codigoPedido }),
  ]);
  assert.deepEqual(responses.map(response => response.status).sort(), [200, 409]);
  const current = await detail();
  const deliveries = await Promise.all(Array.from({ length: 25 }, () => request(`/admin/pedidos/${id}/kit`, 'PATCH', { esperadoAtualizadoEm: current.atualizadoEm })));
  assert.equal(deliveries.filter(response => response.status === 200).length, 1);
  assert.equal(deliveries.filter(response => response.status === 409).length, 24);
});

test('pendente, rejeitado e cancelado bloqueiam edição, repasse e PDF', async () => {
  for (const status of ['PENDENTE', 'REJEITADO', 'CANCELADO']) {
    const target = participantesTesteKits.find(order => order.status === status)!;
    const current = await detail(target.id);
    assert.equal((await request(`/admin/pedidos/${target.id}/dados-kit`, 'PATCH', kit(current.atualizadoEm))).status, 409);
    assert.equal((await request(`/admin/pedidos/${target.id}/repasse`, 'POST', transfer(current.atualizadoEm))).status, 409);
    assert.equal((await request(`/admin/pedidos/${target.id}/comprovante`)).status, 409);
  }
});

test('60 inscrições adicionais têm camisas variadas e destinos válidos de repasse', async () => {
  const { validarCpfRepasse } = await import('./orderManagementRules.js');
  assert.equal(cenariosTesteAtendimento.length, 60);
  assert.equal(new Set(cenariosTesteAtendimento.map(item => item.cpfNovoTitular)).size, 60);
  assert.equal(new Set(cenariosTesteAtendimento.map(item => item.numeroCamisa)).size, 5);
  assert.equal(participantesTesteKits.length, 156);
  assert.deepEqual(cenariosTesteAtendimento.reduce<Record<string, number>>((counts, item) => ({ ...counts, [item.status]: (counts[item.status] ?? 0) + 1 }), {}), { APROVADO: 48, PENDENTE: 8, REJEITADO: 2, CANCELADO: 2 });
  for (const item of cenariosTesteAtendimento) {
    assert.equal(validarCpfRepasse(item.cpfNovoTitular), item.cpfNovoTitular);
    const result = await search(item.cpf);
    assert.equal(result.total, 1);
    assert.equal(result.pedidos[0].nomePessoa, item.nomePessoa);
    assert.equal(result.pedidos[0].numeroCamisa, item.numeroCamisa);
  }
  const target = cenariosTesteAtendimento[0]!;
  const current = (await search(target.cpf)).pedidos[0];
  const body = { ...transfer(current.atualizadoEm), nomePessoa: target.nomeNovoTitular, cpf: target.cpfNovoTitular, email: target.emailNovoTitular, codigoComprovante: target.codigoPedido };
  assert.equal((await request(`/admin/pedidos/${current.id}/repasse`, 'POST', body)).status, 200);
  assert.equal((await search(target.cpfNovoTitular)).pedidos[0].nomePessoa, target.nomeNovoTitular);
});
