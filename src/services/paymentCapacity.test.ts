import assert from 'node:assert/strict';
import { afterEach, mock, test } from 'node:test';

process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = 'postgresql://test:test@127.0.0.1:1/test';
process.env.DIRECT_URL = process.env.DATABASE_URL;
process.env.MP_ACCESS_TOKEN = 'TEST-capacity-confirmation';
process.env.DOTENV_CONFIG_QUIET = 'true';
// Não permite banco, e-mail ou operações financeiras reais.
const unmocked = async (): Promise<never> => { throw new Error('Acesso não simulado'); };
global.prismaGlobal = {
  pedido: { findUnique: unmocked, findFirst: unmocked, updateMany: unmocked },
  pagamento: { findUnique: unmocked },
  $transaction: unmocked,
} as unknown as import('@prisma/client').PrismaClient;
const { prisma } = await import('../config/db.js');
const { Payment, PaymentRefund, Preference } = await import('mercadopago');
const { processarWebhookPagamento, processarWebhookPagamentoSimulado } = await import('./paymentService.js');
const { newCatalogConfig, catalogLotName } = await import('../catalog/catalogRules.js');
afterEach(() => mock.restoreAll());

function scenario(options: { approved?: number; shared?: boolean; category?: boolean; categoryGroup?: boolean } = {}) {
  const event = 'Desafio Silvetes 2027';
  const config = newCatalogConfig();
  config.nome = event;
  const catalogKit = config.kits[0]!;
  const catalogLot = catalogKit.lotes[0]!;
  const price = catalogLot.precos.find(item => item.categoria === 'MASCULINO')!;
  price.ativo = true;
  price.limiteVagas = 1;
  if (options.categoryGroup) {
    config.gruposVagas = [{ id: 'grupo-categorias', nome: 'Grupo', capacidade: 1 }];
    price.grupoVagas = 'grupo-categorias';
    price.limiteVagas = null;
  }
  const category = options.category || options.categoryGroup;
  const lots: any[] = ['Etapa mensal', 'Segundo kit'].map((name, index) => ({
    id: category ? catalogLot.id : `kit-${index}`, nomeEvento: event,
    lote: category ? catalogLotName(catalogKit, catalogLot) : name, distancia: 'virtual',
    capacidade: 100, viradaPorCapacidade: true,
    grupoCapacidade: options.shared ? 'grupo-compartilhado' : null,
    capacidadeGrupo: options.shared ? 100 : null,
  }));
  const orders = new Map<string, any>(['1', '2'].map((id, index) => [id, {
    id, referenciaExterna: id, idPreferencia: `preferencia-${id}`, idPagamento: null,
    nomeEvento: event, lote: lots[options.shared ? index : 0]!.lote,
    status: 'PENDENTE', numeroInscricao: null, total: 45, categoria: 'MASCULINO', codigoCupom: null,
  }]));
  const remote = new Map<string, any>(['1', '2'].map(id => [id, {
    id, external_reference: id, status: 'approved', transaction_amount: 45,
    currency_id: 'BRL', collector_id: 456, date_approved: '2026-12-08T15:00:00-03:00',
  }]));
  const payments = new Map<string, any>();
  const jobs: any[] = [];
  const refunds: any[] = [];
  let approved = options.approved ?? 99;
  let refundFailures = 0;
  let commitFailures = 0;
  let countFailures = 0;
  let queueTail = Promise.resolve();

  mock.method(prisma.pedido, 'findUnique', async ({ where }: any) => orders.get(where.id ?? where.referenciaExterna));
  mock.method(prisma.pedido, 'findFirst', async ({ where }: any) => orders.get(where.OR?.[0]?.id));
  mock.method(prisma.pagamento, 'findUnique', async ({ where }: any) => payments.get(where.idPagamentoMp) ?? null);
  mock.method(prisma, '$transaction', async (fn: any, options: any) => {
    let release: (() => void) | undefined;
    let locked = false;
    const tx = {
      $executeRaw: async (sql: TemplateStringsArray, ...values: any[]) => {
        const statement = String(sql);
        if (statement.includes('pg_advisory_xact_lock') && statement.includes('hashtext(')) {
          const previous = queueTail;
          queueTail = new Promise<void>(resolve => { release = resolve; });
          await previous;
          locked = true;
          assert.equal(values[0], event, 'todas as aprovações disputam a mesma trava do evento');
          assert.equal(options.isolationLevel, 'ReadCommitted', 'leituras precisam enxergar a aprovação anterior após esperar a trava');
        } else if (statement.includes('INSERT INTO fila_pagamentos')) {
          assert.equal(locked, true, 'decisão e fila persistidas dentro da trava');
          jobs.push({ key: values[0], type: values[1], resource: values[2] });
        }
        return 1;
      },
      $queryRaw: async () => [{ id: 'catalogo', publicado: config }],
      configLote: {
        findFirst: async ({ where }: any) => lots.find(lot => lot.lote === where.lote) ?? null,
        findMany: async () => lots,
      },
      pedido: {
        findUniqueOrThrow: async ({ where }: any) => orders.get(where.id),
        count: async ({ where }: any) => {
          assert.equal(locked, true, 'contagem dos aprovados exige trava antes da leitura');
          assert.equal(where.status, 'APROVADO');
          if (countFailures-- > 0) throw new Error('Falha na contagem');
          return approved + [...orders.values()].filter(order => order.status === 'APROVADO').length;
        },
        groupBy: async ({ where }: any) => {
          assert.equal(locked, true);
          assert.equal(where.status, 'APROVADO');
          return [{ lote: catalogLotName(catalogKit, catalogLot), categoria: 'MASCULINO', _count: { _all: 1 } }];
        },
        findFirst: async () => ({ numeroInscricao: approved + [...orders.values()].filter(order => order.status === 'APROVADO').length }),
        update: async ({ where, data }: any) => {
          assert.equal(locked, true, 'aprovação deve acontecer antes de liberar a trava');
          const updated = { ...orders.get(where.id), ...data };
          orders.set(where.id, updated);
          return updated;
        },
        updateMany: async ({ where, data }: any) => {
          const current = orders.get(where.id);
          if (!current || current.idPagamento !== where.idPagamento || current.status !== where.status) return { count: 0 };
          orders.set(where.id, { ...current, ...data });
          return { count: 1 };
        },
      },
      pagamento: {
        findUnique: async ({ where }: any) => payments.get(where.idPagamentoMp) ?? null,
        upsert: async ({ where, create, update }: any) => {
          const current = payments.get(where.idPagamentoMp);
          const result = current ? { ...current, ...update } : create;
          payments.set(where.idPagamentoMp, result);
          return result;
        },
        update: async ({ where, data }: any) => {
          if (commitFailures-- > 0) throw new Error('Falha após estorno');
          const result = { ...payments.get(where.idPagamentoMp), ...data };
          payments.set(where.idPagamentoMp, result);
          return result;
        },
      },
    };
    try { return await fn(tx); }
    finally { release?.(); }
  });
  mock.method(Payment.prototype, 'get', async ({ id }: any) => ({ ...remote.get(id) }));
  mock.method(Preference.prototype, 'get', async () => ({ collector_id: 456 }));
  mock.method(PaymentRefund.prototype, 'create', async (input: any) => {
    refunds.push(input);
    if (refundFailures-- > 0) throw new Error('Estorno indisponível');
    remote.set(input.payment_id, { ...remote.get(input.payment_id), status: 'refunded', transaction_amount_refunded: 45 });
    return { id: `estorno-${input.payment_id}`, status: 'approved', amount: 45 };
  });
  mock.method(console, 'info', () => {});
  return {
    orders, payments, jobs, refunds, lots,
    setApproved(value: number) { approved = value; },
    failRefund() { refundFailures = 1; },
    failCommit() { commitFailures = 1; },
    failCount() { countFailures = 1; },
    approvedCount() { return approved + [...orders.values()].filter(order => order.status === 'APROVADO').length; },
  };
}

test('dois pagamentos simultâneos pela última vaga geram só 100 aprovados e estornam o excedente', async () => {
  const state = scenario();
  const results = await Promise.all([processarWebhookPagamento('1'), processarWebhookPagamento('2')]);
  assert.deepEqual(results.map(result => result.status).sort(), ['APROVADO', 'CANCELADO']);
  assert.equal(state.approvedCount(), 100);
  const denied = [...state.orders.values()].find(order => order.status === 'CANCELADO');
  assert.equal(denied.numeroInscricao, null);
  assert.equal(denied.resultadoVerificacaoPagamento, 'SEM_VAGA_REEMBOLSADO');
  assert.equal(state.jobs.filter(job => job.type === 'COMPROVANTE').length, 1);
  assert.equal(state.refunds.length, 1);
  assert.equal(state.refunds[0].body, undefined, 'estorno total, incluindo a taxa');
  assert.equal(state.refunds[0].requestOptions.idempotencyKey, `lotacao-${denied.idPagamento}`);
});

test('webhook repetido da última aprovação não ocupa outra vaga nem duplica o comprovante', async () => {
  const state = scenario();
  await processarWebhookPagamento('1');
  await processarWebhookPagamento('1');
  assert.equal(state.approvedCount(), 100);
  assert.equal(state.orders.get('1').numeroInscricao, 100);
  assert.equal(state.jobs.filter(job => job.type === 'COMPROVANTE').length, 1);
  assert.equal(state.refunds.length, 0);
});

test('excedente recusado nunca é aprovado em webhook atrasado, mesmo se liberar vaga depois', async () => {
  const state = scenario({ approved: 100 });
  await processarWebhookPagamento('1');
  state.setApproved(99);
  await processarWebhookPagamento('1');
  assert.equal(state.orders.get('1').status, 'CANCELADO');
  assert.equal(state.orders.get('1').numeroInscricao, null);
  assert.equal(state.refunds.length, 1);
  assert.equal(state.jobs.filter(job => job.type === 'COMPROVANTE').length, 0);
});

test('falha de estorno mantém pagamento real registrado e tarefa durável para nova tentativa', async () => {
  const state = scenario({ approved: 100 });
  state.failRefund();
  await assert.rejects(() => processarWebhookPagamento('1'), /Estorno indisponível/);
  assert.equal(state.orders.get('1').status, 'CANCELADO');
  assert.equal(state.payments.get('1').status, 'APROVADO');
  assert.equal(state.orders.get('1').resultadoVerificacaoPagamento, 'SEM_VAGA_REEMBOLSO_PENDENTE');
  assert.ok(state.jobs.some(job => job.type === 'PAGAMENTO' && job.resource === '1'));
  await processarWebhookPagamento('1');
  assert.equal(state.orders.get('1').resultadoVerificacaoPagamento, 'SEM_VAGA_REEMBOLSADO');
  assert.equal(state.payments.get('1').status, 'CANCELADO');
  assert.equal(state.refunds[0].requestOptions.idempotencyKey, state.refunds[1].requestOptions.idempotencyKey);
  assert.equal(state.approvedCount(), 100);
});

test('estorno concluído no provedor e falha no banco são recuperados sem nova devolução', async () => {
  const state = scenario({ approved: 100 });
  state.failCommit();
  await assert.rejects(() => processarWebhookPagamento('1'), /Falha após estorno/);
  await processarWebhookPagamento('1');
  assert.equal(state.refunds.length, 1);
  assert.equal(state.payments.get('1').status, 'CANCELADO');
  assert.equal(state.orders.get('1').resultadoVerificacaoPagamento, 'SEM_VAGA_REEMBOLSADO');
});

test('kits diferentes disputam a última vaga do grupo compartilhado', async () => {
  const state = scenario({ shared: true });
  await Promise.all([processarWebhookPagamento('1'), processarWebhookPagamento('2')]);
  assert.equal(state.approvedCount(), 100);
  assert.equal(state.refunds.length, 1);
});

for (const categoryGroup of [false, true]) {
  test(`aprovação também respeita a cota ${categoryGroup ? 'compartilhada de categorias' : 'individual da categoria'}`, async () => {
    const state = scenario({ approved: 0, category: true, categoryGroup });
    await processarWebhookPagamento('1');
    assert.equal(state.approvedCount(), 0);
    assert.equal(state.orders.get('1').status, 'CANCELADO');
    assert.equal(state.refunds.length, 1);
  });
}

test('falha de leitura da capacidade não aprova inscrição nem dispara estorno sem decisão persistida', async () => {
  const state = scenario();
  state.failCount();
  await assert.rejects(() => processarWebhookPagamento('1'), /Falha na contagem/);
  assert.equal(state.orders.get('1').status, 'PENDENTE');
  assert.equal(state.payments.size, 0);
  assert.equal(state.refunds.length, 0);
});

test('lote ausente impede confirmação sem ignorar a validação de capacidade', async () => {
  const state = scenario();
  state.lots.splice(0);
  await assert.rejects(() => processarWebhookPagamento('1'), /Configuração do lote ausente/);
  assert.equal(state.orders.get('1').status, 'PENDENTE');
  assert.equal(state.refunds.length, 0);
});

test('simulação também respeita o teto e não executa estorno real', async () => {
  const state = scenario({ approved: 100 });
  const result = await processarWebhookPagamentoSimulado({ idPedido: '1', idPagamentoMp: '1', statusMp: 'approved' });
  assert.equal(result.status, 'CANCELADO');
  assert.equal(state.approvedCount(), 100);
  assert.equal(state.refunds.length, 0);
  assert.equal(state.jobs.length, 0);
});
