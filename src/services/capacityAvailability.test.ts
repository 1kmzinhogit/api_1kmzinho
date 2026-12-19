import assert from 'node:assert/strict';
import { afterEach, mock, test } from 'node:test';
import type { CheckoutInput } from '../models/Pedidos.js';

process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = 'postgresql://test:test@127.0.0.1:1/test';
process.env.DIRECT_URL = process.env.DATABASE_URL;
process.env.MP_ACCESS_TOKEN = 'TEST-capacity-availability';
process.env.DOTENV_CONFIG_QUIET = 'true';
// Nenhum acesso ao banco ou ao Mercado Pago é permitido nos testes.
const unmocked = async (): Promise<never> => { throw new Error('Acesso não simulado'); };
global.prismaGlobal = {
  configLote: { findMany: unmocked },
  pedido: { groupBy: unmocked, update: unmocked },
  $queryRaw: unmocked,
  $transaction: unmocked,
} as unknown as import('@prisma/client').PrismaClient;
const { prisma } = await import('../config/db.js');
const { Preference } = await import('mercadopago');
const { criarPedido, listarStatusLotes } = await import('./paymentService.js');
const { reserveCatalogCategory, listCatalogAvailability } = await import('./catalogService.js');
const { newCatalogConfig, catalogLotName } = await import('../catalog/catalogRules.js');
afterEach(() => mock.restoreAll());

const lot = {
  id: 'desafio-silvetes-2027-etapa-mensal', nomeEvento: 'Desafio Silvetes 2027',
  distancia: 'virtual', lote: 'Etapa mensal', capacidade: 100, ativo: true,
  grupoCapacidade: null, capacidadeGrupo: null, dataInicio: null, dataFim: null,
  viradaPorData: true, viradaPorCapacidade: true,
  precos: [{ categoria: 'MASCULINO', valor: 45 }],
};

test('status deixa 33 vagas com 67 aprovados e 24 pendentes, mantendo o total informativo', async () => {
  mock.method(prisma.configLote, 'findMany', async () => [lot]);
  mock.method(prisma.pedido, 'groupBy', async () => [
    { nomeEvento: lot.nomeEvento, lote: lot.lote, status: 'APROVADO', _count: { _all: 67 } },
    { nomeEvento: lot.nomeEvento, lote: lot.lote, status: 'PENDENTE', _count: { _all: 24 } },
  ]);
  const statuses = await listarStatusLotes(lot.nomeEvento);
  assert.ok(Array.isArray(statuses));
  const [status] = statuses;
  assert.equal(status!.reservados, 91);
  assert.equal(status!.vagasRestantes, 33);
  assert.equal(status!.vagasReservaveis, 33);
  assert.equal(status!.disponivel, true);
});

test('status compartilhado desconta aprovados dos dois kits e ignora pendentes', async () => {
  const lots = ['completo', 'simples'].map((name) => ({ ...lot, id: name, lote: name, grupoCapacidade: 'grupo', capacidadeGrupo: 100 }));
  mock.method(prisma.configLote, 'findMany', async () => lots);
  mock.method(prisma.pedido, 'groupBy', async () => [
    { nomeEvento: lot.nomeEvento, lote: 'completo', status: 'APROVADO', _count: { _all: 40 } },
    { nomeEvento: lot.nomeEvento, lote: 'simples', status: 'APROVADO', _count: { _all: 27 } },
    { nomeEvento: lot.nomeEvento, lote: 'completo', status: 'PENDENTE', _count: { _all: 200 } },
  ]);
  const statuses = await listarStatusLotes(lot.nomeEvento);
  assert.ok(Array.isArray(statuses));
  for (const status of statuses) {
    assert.equal(status.vagasReservaveis, 33);
    assert.equal(status.vendidosTotal, 67);
    assert.equal(status.disponivel, true);
  }
});

async function checkout(sold: number, shared = false) {
  const kit = { ...lot, grupoCapacidade: shared ? 'grupo' : null, capacidadeGrupo: shared ? 100 : null };
  const counts: unknown[] = [];
  const tx = {
    configLote: {
      findFirst: async () => kit,
      findMany: async () => [{ id: lot.id, capacidadeGrupo: 100 }],
    },
    pedido: {
      findFirst: async () => null,
      findMany: async () => [],
      count: async ({ where }: any) => {
        counts.push(where);
        return where.status === 'APROVADO' ? sold : sold + 200;
      },
      create: async ({ data }: any) => ({ ...data, status: 'PENDENTE', itens: [] }),
    },
    $executeRaw: async () => 1,
    $queryRaw: async (sql: TemplateStringsArray) => sql.join('').includes('contadores_codigo_pedido')
      ? [{ sequencial: 1n }]
      : [{ id: lot.id, lote: lot.lote, capacidadeAtual: 267 }],
  };
  mock.method(prisma, '$transaction', async (fn: any) => fn(tx));
  mock.method(prisma.pedido, 'update', async () => ({}));
  mock.method(Preference.prototype, 'create', async () => ({ id: 'fake-preference', init_point: 'https://example.test/pagar' }));
  const input = {
    kitId: lot.id, distanciaPersonalizada: '5', email: 'test@example.test', cpf: '00000000000',
    categoria: 'MASCULINO', nomePessoa: 'Teste', contato: '00000000000', numeroCamisa: 'M',
  } as CheckoutInput;
  const result = await criarPedido(input);
  assert.ok(counts.length > 0);
  for (const where of counts) assert.equal((where as { status: string }).status, 'APROVADO');
  return result;
}

test('checkout individual aceita compra com 67 aprovados e mais de 100 pendentes', async () => {
  const result = await checkout(67);
  assert.equal(result.remainingSlots, 33);
  assert.equal(result.idPreferencia, 'fake-preference');
  assert.equal(result.codigoPedido, '0101');
});

test('checkout individual bloqueia quando os 100 pagamentos já foram aprovados', async () => {
  await assert.rejects(() => checkout(100), /Lote esgotado/);
});

test('checkout compartilhado ignora contador histórico de reservas pendentes', async () => {
  const result = await checkout(67, true);
  assert.equal(result.idPreferencia, 'fake-preference');
});

test('checkout compartilhado bloqueia com 100 aprovados', async () => {
  await assert.rejects(() => checkout(100, true), /Vagas esgotadas/);
});

test('cota de categoria permite nova compra até o limite aprovado', async () => {
  const config = newCatalogConfig();
  const kit = config.kits[0]!;
  const lot = kit.lotes[0]!;
  const price = lot.precos.find(item => item.categoria === 'MASCULINO')!;
  price.limiteVagas = 100;
  price.ativo = true;
  const context = { eventId: 'evento', config, kit, lot };
  let sold = 67;
  const tx = {
    $executeRaw: async () => 1,
    pedido: { groupBy: async ({ where }: any) => {
      assert.equal(where.status, 'APROVADO');
      return [{ lote: catalogLotName(kit, lot), categoria: 'MASCULINO', _count: { _all: sold } }];
    } },
  } as unknown as import('@prisma/client').Prisma.TransactionClient;
  await assert.doesNotReject(() => reserveCatalogCategory(tx, context, 'MASCULINO'));
  sold = 100;
  await assert.rejects(() => reserveCatalogCategory(tx, context, 'MASCULINO'), /Vagas esgotadas/);
});

test('disponibilidade pública de categorias usa somente pagamentos aprovados', async () => {
  const config = newCatalogConfig();
  const kit = config.kits[0]!;
  const lot = kit.lotes[0]!;
  lot.precos.find(price => price.categoria === 'MASCULINO')!.limiteVagas = 100;
  mock.method(prisma, '$queryRaw', async () => [{ id: 'evento', publicado: config, publicado_em: new Date(), atualizado_em: new Date(), excluido_em: null }]);
  mock.method(prisma.pedido, 'groupBy', async ({ where }: any) => {
    assert.equal(where.status, 'APROVADO');
    return [{ nomeEvento: config.nome, lote: catalogLotName(kit, lot), categoria: 'MASCULINO', _count: { _all: 67 } }];
  });
  const quotas = await listCatalogAvailability();
  assert.equal(quotas.find(quota => quota.categoria === 'MASCULINO')!.vagasDisponiveis, 33);
});
