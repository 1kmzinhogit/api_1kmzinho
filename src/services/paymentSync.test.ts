import assert from 'node:assert/strict';
import { test, mock, beforeEach, afterEach } from 'node:test';
import type { Request, Response } from 'express';
import type { AddressInfo } from 'node:net';

// As credenciais reais nunca são usadas por estes testes.
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = 'postgresql://test:test@127.0.0.1:1/test';
process.env.DIRECT_URL = process.env.DATABASE_URL;
process.env.MP_ACCESS_TOKEN = 'TEST-payment-sync';
process.env.ADMIN_SECRET_KEY = 'local-payment-sync-test-session';
process.env.ADMIN_AUTH_ENABLED = 'true';
// Instala um cliente falso antes de carregar os serviços; nenhuma conexão é criada.
global.prismaGlobal = {
  pedido: { findUnique: async () => { throw new Error('Leitura não simulada'); }, updateMany: async () => ({ count: 1 }) },
  $executeRaw: async () => { throw new Error('Escrita não simulada'); },
  $queryRaw: async (sql: TemplateStringsArray) => {
    if (sql.join('').includes('FROM catalogo_eventos')) return [{ nome: 'prova encerrada' }];
    throw new Error('Consulta não simulada');
  },
  $transaction: async () => { throw new Error('Transação não simulada'); },
} as unknown as import('@prisma/client').PrismaClient;
const { prisma } = await import('../config/db.js');
const { MerchantOrder, Payment, Preference } = await import('mercadopago');
const { processarWebhookPagamento, reconciliarPedidoPendente, verificarPagamentoPedido, conferirPagamentoHistorico } = await import('./paymentService.js');
const { handleWebhook } = await import('../webhooks/mercadoPago.js');
const { consultarStatusPagamento } = await import('../controllers/paymentStatusController.js');
const { executarTarefaPagamento } = await import('./paymentQueue.js');
const { obterPedidoAdmin } = await import('../controllers/adminPedidoController.js');
beforeEach(() => { mock.method(MerchantOrder.prototype, 'search', async () => ({ elements: [], total: 0 })); });
afterEach(() => mock.restoreAll());

const idPedido = '11111111-1111-4111-8111-111111111111';
const pedidoBase = { id: idPedido, referenciaExterna: idPedido, status: 'PENDENTE', idPagamento: null, idPreferencia: 'preference-1', nomeEvento: 'Corrida', lote: 'Lote 1', total: 35.3, codigoCupom: null, numeroInscricao: null, criadoEm: new Date() };
const pagamentoBase = { id: 123, external_reference: idPedido, status: 'approved', transaction_amount: 35.3, currency_id: 'BRL', collector_id: 456 };

test('corridas encerradas dispensam as duas filas e a recuperação pelo status público', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-18T03:00:00Z') });
  const pedido = { ...pedidoBase, idPagamento: '123', pagamentoVerificadoEm: null };
  mock.method(prisma.pedido, 'findUnique', async () => pedido);
  const enqueue = mock.method(prisma, '$executeRaw', async () => 1);
  const get = mock.method(Payment.prototype, 'get', async () => assert.fail('Consulta indevida'));
  const search = mock.method(Payment.prototype, 'search', async () => assert.fail('Busca indevida'));
  for (const nomeEvento of ['KM Solidário', 'KM SOLIDARIO', 'Prova Encerrada']) {
    pedido.nomeEvento = nomeEvento;
    pedido.status = 'PENDENTE';
    assert.equal(await reconciliarPedidoPendente(idPedido), undefined);
    const { state, res } = resposta();
    await consultarStatusPagamento({ query: { referencia: idPedido } } as unknown as Request, res);
    assert.deepEqual(state.body, { status: 'PENDENTE' });
    pedido.status = 'APROVADO';
    await conferirPagamentoHistorico(idPedido);
  }
  assert.equal(get.mock.callCount() + search.mock.callCount() + enqueue.mock.callCount(), 0);
});

test('corte na meia-noite de Brasília invalida o cache do dia anterior', async t => {
  const { eventoEncerradoParaPagamento } = await import('./paymentEventCutoff.js');
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-18T02:59:59Z') });
  assert.equal(await eventoEncerradoParaPagamento('KM Solidário'), false);
  t.mock.timers.tick(1000);
  assert.equal(await eventoEncerradoParaPagamento('KM Solidário'), true);
});

test('tarefa pendente antiga encerra sem consultar Mercado Pago após aprovação ou cancelamento', async () => {
  let status = 'APROVADO';
  mock.method(prisma.pedido, 'findUnique', async () => ({ ...pedidoBase, status }));
  const get = mock.method(Payment.prototype, 'get', async () => { throw new Error('Consulta indevida'); });
  const search = mock.method(Payment.prototype, 'search', async () => { throw new Error('Busca indevida'); });
  const update = mock.method(prisma.pedido, 'updateMany', async () => { throw new Error('Alteração indevida'); });
  await reconciliarPedidoPendente(idPedido);
  status = 'CANCELADO';
  await reconciliarPedidoPendente(idPedido);
  assert.equal(get.mock.callCount() + search.mock.callCount() + update.mock.callCount(), 0);
});

test('tarefa histórica antiga não consulta aprovado já atualizado por webhook nas últimas 24h', async () => {
  mock.method(prisma.pedido, 'findUnique', async () => ({ ...pedidoBase, status: 'APROVADO', idPagamento: '123', pagamentoVerificadoEm: new Date(), resultadoVerificacaoPagamento: 'APROVADO' }));
  const get = mock.method(Payment.prototype, 'get', async () => { throw new Error('Consulta indevida'); });
  const search = mock.method(Payment.prototype, 'search', async () => { throw new Error('Busca indevida'); });
  await conferirPagamentoHistorico(idPedido);
  assert.equal(get.mock.callCount() + search.mock.callCount(), 0);
});

test('conferência diária vencida ainda consulta e valida pagamento aprovado', async () => {
  mock.method(prisma.pedido, 'findUnique', async () => ({ ...pedidoBase, status: 'APROVADO', idPagamento: '123',
    pagamentoVerificadoEm: new Date(Date.now() - 25 * 3600_000), resultadoVerificacaoPagamento: 'APROVADO', pagamentos: [] }));
  const get = mock.method(Payment.prototype, 'get', async () => ({ ...pagamentoBase }));
  mock.method(Preference.prototype, 'get', async () => ({ collector_id: 456 }));
  const transaction = mock.method(prisma, '$transaction', async () => ({ status: 'APROVADO', idPagamento: '123' }));
  await conferirPagamentoHistorico(idPedido);
  assert.equal(get.mock.callCount(), 1);
  assert.equal(transaction.mock.callCount(), 1);
});

function resposta() {
  const state = { code: 200, body: undefined as unknown, headers: {} as Record<string, string> };
  const res = {
    locals: {},
    status(code: number) { state.code = code; return res; },
    sendStatus(code: number) { state.code = code; return res; },
    json(body: unknown) { state.body = body; return res; },
    setHeader(key: string, value: string) { state.headers[key] = value; },
  };
  return { state, res: res as unknown as Response };
}

test('webhook só confirma recebimento depois de persistir; não consulta Mercado Pago no request', async () => {
  const writes: unknown[][] = [];
  let release!: () => void;
  const persisted = new Promise<void>(resolve => { release = resolve; });
  mock.method(prisma, '$executeRaw', async (...args: unknown[]) => { writes.push(args); await persisted; return 1; });
  const remote = mock.method(Payment.prototype, 'get', async () => { throw new Error('Consulta remota indevida'); });
  const { state, res } = resposta();
  state.code = 0;
  const handling = handleWebhook({ body: { type: 'payment', data: { id: 123 } }, query: {} } as unknown as Request, res);
  await Promise.resolve();
  assert.equal(state.code, 0);
  release();
  await handling;
  assert.equal(state.code, 200);
  assert.equal(writes.length, 1);
  assert.equal(remote.mock.callCount(), 0);
});

test('falha ao persistir webhook retorna 500 para permitir reentrega', async () => {
  mock.method(console, 'error', () => {});
  mock.method(prisma, '$executeRaw', async () => { throw new Error('Banco indisponível'); });
  const { state, res } = resposta();
  await handleWebhook({ body: { type: 'payment', data: { id: 123 } }, query: {} } as unknown as Request, res);
  assert.equal(state.code, 500);
});

test('aprovação repetida preserva número e data sem reenviar comprovante histórico', async () => {
  let atual: any = { ...pedidoBase };
  const writes: unknown[][] = [];
  const tx = {
    $executeRaw: async (...args: unknown[]) => { writes.push(args); return 1; },
    pedido: {
      findUniqueOrThrow: async () => atual,
      findFirst: async () => ({ numeroInscricao: 7 }),
      update: async ({ data }: any) => { atual = { ...atual, ...data }; return atual; },
    },
    configLote: { findFirst: async () => ({ id: 'historico', viradaPorCapacidade: false }) },
    pagamento: { findUnique: async () => null, upsert: async () => ({}) },
  };
  mock.method(prisma.pedido, 'findUnique', async () => atual);
  mock.method(prisma, '$transaction', async (fn: any) => fn(tx));
  const payment = mock.method(Payment.prototype, 'get', async () => ({ ...pagamentoBase, date_approved: '2026-12-07T15:00:00-03:00' }));
  mock.method(Preference.prototype, 'get', async () => ({ collector_id: 456 }));
  await processarWebhookPagamento('123');
  await processarWebhookPagamento('123');
  assert.equal(atual.status, 'APROVADO');
  assert.equal(atual.numeroInscricao, 8);
  assert.equal(atual.numeroPeito, 8);
  assert.equal(writes.filter(args => String(args[0]).includes('INSERT INTO fila_pagamentos')).length, 1);
  assert.equal(atual.aprovadoEm.toISOString(), '2026-12-07T18:00:00.000Z');
  assert.ok(atual.pagamentoSincronizadoEm instanceof Date);
  assert.equal(atual.resultadoVerificacaoPagamento, 'APROVADO');
  payment.mock.mockImplementation(async () => ({ ...pagamentoBase, status: 'pending', date_approved: '2026-12-07T15:00:00-03:00' }));
  const resultado = await processarWebhookPagamento('123');
  assert.equal(resultado.status, 'APROVADO');
  assert.equal(atual.numeroInscricao, 8);
  assert.equal(writes.filter(args => String(args[0]).includes('INSERT INTO fila_pagamentos')).length, 1);
  assert.equal(atual.aprovadoEm.toISOString(), '2026-12-07T18:00:00.000Z');
});

test('cancelamento de outra tentativa não marca reembolso da compra aprovada como processado', async () => {
  mock.method(prisma.pedido, 'findUnique', async () => ({ ...pedidoBase, status: 'APROVADO', idPagamento: '123' }));
  mock.method(Payment.prototype, 'get', async () => ({ ...pagamentoBase, id: 999, status: 'cancelled' }));
  mock.method(Preference.prototype, 'get', async () => ({ collector_id: 456 }));
  mock.method(prisma, '$transaction', async () => ({ status: 'APROVADO', idPagamento: '123' }));
  const writes = mock.method(prisma, '$executeRaw', async () => 1);
  const resultado = await processarWebhookPagamento('999');
  assert.equal(resultado.status, 'APROVADO');
  assert.equal(writes.mock.callCount(), 0);
});

test('Pix antigo expirado e repetido preserva compra paga; só estorno real processa reembolso', async () => {
  let atual: any = { ...pedidoBase };
  const pagamentos = new Map<string, any>();
  const writes: unknown[][] = [];
  const tx = {
    $executeRaw: async (...args: unknown[]) => { writes.push(args); return 1; },
    pedido: {
      findUniqueOrThrow: async () => atual,
      findFirst: async () => ({ numeroInscricao: 7 }),
      update: async ({ data }: any) => { atual = { ...atual, ...data }; return atual; },
    },
    configLote: { findFirst: async () => ({ id: 'historico', viradaPorCapacidade: false }) },
    pagamento: {
      findUnique: async ({ where }: any) => pagamentos.get(where.idPagamentoMp) ?? null,
      upsert: async ({ where, create, update }: any) => {
        const registro = pagamentos.has(where.idPagamentoMp) ? update : create;
        pagamentos.set(where.idPagamentoMp, registro);
        return registro;
      },
    },
  };
  mock.method(prisma.pedido, 'findUnique', async () => atual);
  mock.method(prisma, '$transaction', async (fn: any) => fn(tx));
  mock.method(prisma, '$executeRaw', async (...args: unknown[]) => { writes.push(args); return 1; });
  mock.method(Preference.prototype, 'get', async () => ({ collector_id: 456 }));
  let antigo = 'pending';
  let pago = 'approved';
  mock.method(Payment.prototype, 'get', async ({ id }: any) => ({ ...pagamentoBase,
    id: Number(id), status: id === '999' ? antigo : pago,
    ...(id === '123' ? { date_approved: '2026-12-04T00:50:22-03:00' } : {}),
  }));
  await processarWebhookPagamento('999');
  await processarWebhookPagamento('123');
  antigo = 'cancelled';
  await processarWebhookPagamento('999');
  await processarWebhookPagamento('999');
  await processarWebhookPagamento('123');
  assert.equal(atual.status, 'APROVADO');
  assert.equal(atual.idPagamento, '123');
  assert.equal(atual.numeroInscricao, 8);
  assert.equal(writes.filter(args => String(args[0]).includes('UPDATE solicitacoes_reembolso')).length, 0);
  assert.equal(writes.filter(args => String(args[0]).includes('INSERT INTO fila_pagamentos')).length, 1);
  pago = 'refunded';
  await processarWebhookPagamento('123');
  assert.equal(atual.status, 'CANCELADO');
  assert.equal(atual.idPagamento, '123');
  assert.equal(writes.filter(args => String(args[0]).includes('UPDATE solicitacoes_reembolso')).length, 1);
});

test('expiração do próprio Pix não confirma solicitação de reembolso', async () => {
  mock.method(prisma.pedido, 'findUnique', async () => ({ ...pedidoBase, idPagamento: '123' }));
  mock.method(Payment.prototype, 'get', async () => ({ ...pagamentoBase, status: 'cancelled', status_detail: 'expired' }));
  mock.method(Preference.prototype, 'get', async () => ({ collector_id: 456 }));
  mock.method(prisma, '$transaction', async () => ({ status: 'CANCELADO', idPagamento: '123' }));
  const writes = mock.method(prisma, '$executeRaw', async () => 1);
  await processarWebhookPagamento('123');
  assert.equal(writes.mock.callCount(), 0);
});

test('valor ou conta divergente não chega à transação de confirmação', async () => {
  mock.method(prisma.pedido, 'findUnique', async () => ({ ...pedidoBase }));
  mock.method(Preference.prototype, 'get', async () => ({ collector_id: 456 }));
  const transaction = mock.method(prisma, '$transaction', async () => { throw new Error('Transação indevida'); });
  const payment = mock.method(Payment.prototype, 'get', async () => ({ ...pagamentoBase, transaction_amount: 1 }));
  await assert.rejects(processarWebhookPagamento('123'), /Valor/);
  payment.mock.mockImplementation(async () => ({ ...pagamentoBase, collector_id: 999 }));
  await assert.rejects(processarWebhookPagamento('123'), /Recebedor/);
  assert.equal(transaction.mock.callCount(), 0);
});

test('status público retorna somente o estado do banco e agenda recuperação', async () => {
  mock.method(prisma.pedido, 'findUnique', async () => ({ ...pedidoBase }));
  const enqueue = mock.method(prisma, '$executeRaw', async () => 1);
  const { state, res } = resposta();
  await consultarStatusPagamento({ query: { referencia: idPedido } } as unknown as Request, res);
  assert.deepEqual(state.body, { status: 'PENDENTE' });
  assert.equal(state.headers['Cache-Control'], 'no-store');
  assert.equal(enqueue.mock.callCount(), 1);
});

test('status rejeita referência inválida antes de consultar o banco', async () => {
  const read = mock.method(prisma.pedido, 'findUnique', async () => { throw new Error('Consulta indevida'); });
  const { state, res } = resposta();
  await consultarStatusPagamento({ query: { referencia: 'invalid' } } as unknown as Request, res);
  assert.equal(state.code, 400);
  assert.equal(read.mock.callCount(), 0);
});

test('reconciliação consulta referência exata e prioriza aprovação entre tentativas', async () => {
  let reads = 0;
  mock.method(prisma.pedido, 'findUnique', async () => ++reads > 1 ? { ...pedidoBase, status: 'APROVADO' } : { ...pedidoBase });
  const search = mock.method(Payment.prototype, 'search', async () => ({ results: [
    { id: '999', status: 'approved', external_reference: 'outro-pedido' },
    { id: '456', status: 'rejected', external_reference: idPedido },
    { id: '123', status: 'approved', external_reference: idPedido },
  ] }));
  const payment = mock.method(Payment.prototype, 'get', async () => ({ ...pagamentoBase }));
  mock.method(Preference.prototype, 'get', async () => ({ collector_id: 456 }));
  mock.method(prisma, '$transaction', async () => ({ status: 'APROVADO', idPagamento: '123' }));
  await reconciliarPedidoPendente(idPedido);
  assert.equal(search.mock.calls[0].arguments[0]?.options?.external_reference, idPedido);
  assert.deepEqual(payment.mock.calls[0].arguments[0], { id: '123' });
});

test('pedido cancelado por tentativa expirada recupera outro pagamento aprovado', async () => {
  const pedido = { ...pedidoBase, status: 'CANCELADO', idPagamento: '999', pagamentos: [{ idPagamentoMp: '123', status: 'APROVADO' }] };
  mock.method(prisma.pedido, 'findUnique', async () => pedido);
  const payment = mock.method(Payment.prototype, 'get', async ({ id }: any) => id === '999'
    ? { ...pagamentoBase, id: 999, status: 'cancelled', status_detail: 'expired', date_approved: null }
    : { ...pagamentoBase });
  const search = mock.method(Payment.prototype, 'search', async () => ({ results: [{ ...pagamentoBase }] }));
  mock.method(Preference.prototype, 'get', async () => ({ collector_id: 456 }));
  mock.method(prisma, '$transaction', async () => ({ status: 'APROVADO', idPagamento: '123' }));
  assert.deepEqual(await verificarPagamentoPedido(idPedido), { resultadoVerificacaoPagamento: 'APROVADO' });
  assert.equal(search.mock.callCount(), 0);
  assert.deepEqual(payment.mock.calls.map(call => call.arguments[0]), [{ id: '999' }, { id: '123' }, { id: '123' }]);
});

test('cancelamento sem histórico aprovado busca outra tentativa pela referência exata', async () => {
  mock.method(prisma.pedido, 'findUnique', async () => ({ ...pedidoBase, status: 'CANCELADO', idPagamento: '999', pagamentos: [] }));
  mock.method(Payment.prototype, 'get', async ({ id }: any) => id === '999'
    ? { ...pagamentoBase, id: 999, status: 'cancelled', date_approved: null }
    : { ...pagamentoBase });
  const search = mock.method(Payment.prototype, 'search', async () => ({ results: [{ ...pagamentoBase }] }));
  mock.method(Preference.prototype, 'get', async () => ({ collector_id: 456 }));
  mock.method(prisma, '$transaction', async () => ({ status: 'APROVADO', idPagamento: '123' }));
  assert.deepEqual(await verificarPagamentoPedido(idPedido), { resultadoVerificacaoPagamento: 'APROVADO' });
  assert.equal(search.mock.calls[0].arguments[0]?.options?.external_reference, idPedido);
});

test('histórico local aprovado não substitui validação atual do recebedor e valor', async () => {
  mock.method(prisma.pedido, 'findUnique', async () => ({ ...pedidoBase, status: 'CANCELADO', idPagamento: '999', pagamentos: [{ idPagamentoMp: '123', status: 'APROVADO' }] }));
  mock.method(Payment.prototype, 'get', async ({ id }: any) => id === '999'
    ? { ...pagamentoBase, id: 999, status: 'cancelled', date_approved: null }
    : { ...pagamentoBase, transaction_amount: 1 });
  mock.method(Preference.prototype, 'get', async () => ({ collector_id: 456 }));
  const transaction = mock.method(prisma, '$transaction', async () => { throw new Error('Escrita indevida'); });
  await assert.rejects(verificarPagamentoPedido(idPedido), /Valor do pagamento divergente/);
  assert.equal(transaction.mock.callCount(), 0);
});

test('reembolso confirmado mantém a conferência vinculada ao próprio pagamento', async () => {
  mock.method(prisma.pedido, 'findUnique', async () => ({ ...pedidoBase, status: 'CANCELADO', idPagamento: '123' }));
  mock.method(Payment.prototype, 'get', async () => ({ ...pagamentoBase, status: 'refunded', date_approved: '2026-12-04T00:50:22-03:00' }));
  const search = mock.method(Payment.prototype, 'search', async () => { throw new Error('Busca indevida'); });
  mock.method(Preference.prototype, 'get', async () => ({ collector_id: 456 }));
  mock.method(prisma, '$transaction', async () => ({ status: 'CANCELADO', idPagamento: '123' }));
  mock.method(prisma, '$executeRaw', async () => 1);
  assert.deepEqual(await verificarPagamentoPedido(idPedido), { resultadoVerificacaoPagamento: 'CANCELADO' });
  assert.equal(search.mock.callCount(), 0);
});

test('falha no worker mantém tarefa com nova tentativa e sem apagar o evento', async () => {
  mock.method(console, 'error', () => {});
  mock.method(prisma, '$queryRaw', async () => [{ chave: 'PAGAMENTO:123', recurso: '123', tipo: 'PAGAMENTO', revisao: 2, tentativas: 0 }]);
  const writes: unknown[][] = [];
  mock.method(prisma, '$executeRaw', async (...args: unknown[]) => { writes.push(args); return 1; });
  await executarTarefaPagamento(['PAGAMENTO'], async () => { throw new Error('Timeout do provedor'); });
  assert.equal(writes.length, 2);
  assert.ok(String(writes[0][0]).includes('tentativas = tentativas + 1'));
  assert.ok(!String(writes[0][0]).includes('DELETE'));
  assert.ok(writes[0].includes('Timeout do provedor'));
});

test('pendência normal reagenda sem lançar erro ou alterar o status financeiro', async () => {
  mock.method(prisma.pedido, 'findUnique', async () => ({ ...pedidoBase }));
  mock.method(Payment.prototype, 'search', async () => ({ results: [] }));
  const transaction = mock.method(prisma, '$transaction', async () => { throw new Error('Confirmação indevida'); });
  assert.deepEqual(await reconciliarPedidoPendente(idPedido), { repetirEmSegundos: 30 });
  assert.equal(transaction.mock.callCount(), 0);
});

test('pedido antigo sem aprovação encerra a tarefa, preservando o pedido', async () => {
  mock.method(prisma.pedido, 'findUnique', async () => ({ ...pedidoBase, criadoEm: new Date(Date.now() - 31 * 86400_000) }));
  const search = mock.method(Payment.prototype, 'search', async () => ({ results: [] }));
  const transaction = mock.method(prisma, '$transaction', async () => { throw new Error('Alteração indevida'); });
  assert.equal(await reconciliarPedidoPendente(idPedido), undefined);
  assert.equal(search.mock.callCount(), 1, 'consulta manual ainda verifica pagamentos antigos');
  assert.equal(transaction.mock.callCount(), 0);
});

test('aprovação encontrada em pedido antigo é processada antes do encerramento por idade', async () => {
  let reads = 0;
  mock.method(prisma.pedido, 'findUnique', async () => ({ ...pedidoBase, criadoEm: new Date(Date.now() - 31 * 86400_000), ...(++reads > 1 ? { status: 'APROVADO' } : {}) }));
  mock.method(Payment.prototype, 'search', async () => ({ results: [{ id: '123', external_reference: idPedido, status: 'approved' }] }));
  mock.method(Payment.prototype, 'get', async () => ({ ...pagamentoBase }));
  mock.method(Preference.prototype, 'get', async () => ({ collector_id: 456 }));
  const transaction = mock.method(prisma, '$transaction', async () => ({ status: 'APROVADO', idPagamento: '123' }));
  assert.equal(await reconciliarPedidoPendente(idPedido), undefined);
  assert.equal(transaction.mock.callCount(), 1);
});

test('worker limpa falhas antigas na pendência normal, mantém revisão e não registra erro', async () => {
  mock.method(prisma, '$queryRaw', async () => [{ chave: `RECONCILIAR:${idPedido}`, recurso: idPedido, tipo: 'RECONCILIAR', revisao: 2, tentativas: 7 }]);
  const writes: unknown[][] = [];
  mock.method(prisma, '$executeRaw', async (...args: unknown[]) => { writes.push(args); return 1; });
  const errorLog = mock.method(console, 'error', () => {});
  await executarTarefaPagamento(['RECONCILIAR'], async () => ({ repetirEmSegundos: 21600 }));
  assert.equal(errorLog.mock.callCount(), 0);
  assert.equal(writes.length, 2);
  assert.ok(String(writes[0][0]).includes('tentativas = 0, ultimo_erro = NULL'));
  assert.ok(String(writes[0][0]).includes('AND revisao ='));
  assert.ok(writes[0].includes(21600));
  assert.ok(!writes.some(args => String(args[0]).includes('DELETE')));
});

test('busca percorre páginas e encontra aprovação ausente da primeira', async () => {
  mock.method(prisma.pedido, 'findUnique', async () => ({ ...pedidoBase }));
  const search = mock.method(Payment.prototype, 'search', async ({ options }: any) => options.offset === 0
    ? { results: [{ id: '456', status: 'rejected', external_reference: idPedido }], paging: { total: 2 } }
    : { results: [{ id: '123', status: 'approved', external_reference: idPedido }], paging: { total: 2 } });
  const get = mock.method(Payment.prototype, 'get', async () => ({ ...pagamentoBase }));
  mock.method(Preference.prototype, 'get', async () => ({ collector_id: 456 }));
  mock.method(prisma, '$transaction', async () => ({ status: 'APROVADO', idPagamento: '123' }));
  assert.deepEqual(await verificarPagamentoPedido(idPedido), { resultadoVerificacaoPagamento: 'APROVADO' });
  assert.equal(search.mock.callCount(), 2);
  assert.deepEqual(get.mock.calls[0].arguments[0], { id: '123' });
});

test('pagamento conhecido é consultado diretamente, inclusive fora da janela de pesquisa', async () => {
  let idPagamento: string | null = '123';
  mock.method(prisma.pedido, 'findUnique', async () => ({ ...pedidoBase, status: 'APROVADO', idPagamento, pagamentos: [{ idPagamentoMp: '123', status: 'APROVADO' }] }));
  const search = mock.method(Payment.prototype, 'search', async () => { throw new Error('Busca geral indevida'); });
  mock.method(Payment.prototype, 'get', async () => ({ ...pagamentoBase }));
  mock.method(Preference.prototype, 'get', async () => ({ collector_id: 456 }));
  mock.method(prisma, '$transaction', async () => ({ status: 'APROVADO', idPagamento: '123' }));
  await verificarPagamentoPedido(idPedido);
  idPagamento = null;
  await verificarPagamentoPedido(idPedido);
  assert.equal(search.mock.callCount(), 0);
});

test('ID associado a outra referência é erro de verificação, sem confirmar outro pedido', async () => {
  mock.method(prisma.pedido, 'findUnique', async () => ({ ...pedidoBase, idPagamento: '123' }));
  mock.method(Payment.prototype, 'get', async () => ({ ...pagamentoBase, external_reference: 'outro-pedido' }));
  const update = mock.method(prisma.pedido, 'updateMany', async () => ({ count: 1 }));
  const transaction = mock.method(prisma, '$transaction', async () => { throw new Error('Confirmação indevida'); });
  await assert.rejects(verificarPagamentoPedido(idPedido), /Referência/);
  assert.equal(update.mock.calls[0].arguments[0]!.data?.resultadoVerificacaoPagamento, 'ERRO');
  assert.equal(transaction.mock.callCount(), 0);
});

test('checkout recupera pagamento ausente da busca sem aceitar ordem de outro pedido', async () => {
  mock.method(prisma.pedido, 'findUnique', async () => ({ ...pedidoBase }));
  mock.method(Payment.prototype, 'search', async () => ({ results: [] }));
  mock.method(MerchantOrder.prototype, 'search', async () => ({ total: 2, elements: [
    { preference_id: 'preference-1', external_reference: 'outro-pedido', payments: [{ id: 999 }] },
    { preference_id: 'preference-1', external_reference: idPedido, payments: [{ id: 123 }] },
  ] }));
  const get = mock.method(Payment.prototype, 'get', async () => ({ ...pagamentoBase }));
  mock.method(Preference.prototype, 'get', async () => ({ collector_id: 456 }));
  mock.method(prisma, '$transaction', async () => ({ status: 'APROVADO', idPagamento: '123' }));
  await verificarPagamentoPedido(idPedido);
  assert.ok(get.mock.calls.every(call => call.arguments[0]?.id === '123'));
});

test('ausência de pagamento registra consulta sem mudar status ou inventar aprovação', async () => {
  const atualizadoEm = new Date('2026-12-07T18:00:00Z');
  mock.method(prisma.pedido, 'findUnique', async () => ({ ...pedidoBase, atualizadoEm }));
  mock.method(Payment.prototype, 'search', async () => ({ results: [] }));
  const update = mock.method(prisma.pedido, 'updateMany', async () => ({ count: 1 }));
  assert.deepEqual(await verificarPagamentoPedido(idPedido), { resultadoVerificacaoPagamento: 'NAO_LOCALIZADO' });
  const data = update.mock.calls[0].arguments[0]!.data;
  assert.equal(data?.resultadoVerificacaoPagamento, 'NAO_LOCALIZADO');
  assert.equal(data?.status, undefined);
  assert.equal(data?.aprovadoEm, undefined);
  assert.equal(data?.criadoEm, undefined);
  assert.equal(update.mock.calls[0].arguments[0]!.where?.atualizadoEm, atualizadoEm, 'consulta vazia não deve sobrescrever uma confirmação concorrente');
});

test('falha de consulta é diferente de pagamento ausente e não altera status financeiro', async () => {
  mock.method(prisma.pedido, 'findUnique', async () => ({ ...pedidoBase }));
  mock.method(Payment.prototype, 'search', async () => { throw new Error('Timeout do provedor'); });
  const update = mock.method(prisma.pedido, 'updateMany', async () => ({ count: 1 }));
  await assert.rejects(verificarPagamentoPedido(idPedido), /Timeout/);
  const data = update.mock.calls[0].arguments[0]!.data;
  assert.equal(data?.resultadoVerificacaoPagamento, 'ERRO');
  assert.equal(data?.status, undefined);
});

test('alerta identifica três falhas consecutivas sem perder tarefa ou parar novas tentativas', async () => {
  mock.method(prisma, '$queryRaw', async () => [{ chave: 'PAGAMENTO:123', recurso: '123', tipo: 'PAGAMENTO', revisao: 1, tentativas: 2 }]);
  mock.method(prisma, '$executeRaw', async () => 1);
  const log = mock.method(console, 'error', () => {});
  await executarTarefaPagamento(['PAGAMENTO'], async () => { throw new Error('Timeout'); });
  assert.match(String(log.mock.calls[0].arguments[0]), /ALERTA/);
});

test('detalhe administrativo expõe aprovação e estimativa sem expor a resposta bruta', async () => {
  mock.method(prisma.pedido, 'findUnique', async () => ({ ...pedidoBase, status: 'APROVADO', pagamentos: [
    { idPagamentoMp: '123', status: 'APROVADO', criadoEm: new Date('2026-12-07T19:00:00Z'), respostaRaw: { date_approved: '2026-12-07T15:00:01-03:00', payer: { email: 'privado@example.test' } } },
  ] }));
  const { state, res } = resposta();
  await obterPedidoAdmin({ params: { id: idPedido } } as unknown as Request, res);
  const body = state.body as any;
  assert.equal(body.dataPagamento.toISOString(), '2026-12-07T18:00:01.000Z');
  assert.equal(body.dataPagamentoEstimada, false);
  assert.equal(body.pagamentos[0].respostaRaw, undefined);
});

test('conferência administrativa exige sessão, valida ID e retorna resultado da consulta', async () => {
  const { app } = await import('../app.js');
  const { criarCookieSessaoAdmin } = await import('./adminAuthService.js');
  const server = app.listen(0, '127.0.0.1');
  if (!server.listening) await new Promise<void>(resolve => server.once('listening', resolve));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  let registro: any = { ...pedidoBase, pagamentos: [], itens: [], solicitacoesReembolso: [] };
  mock.method(prisma.pedido, 'findUnique', async () => registro);
  mock.method(prisma.pedido, 'updateMany', async ({ data }: any) => { registro = { ...registro, ...data }; return { count: 1 }; });
  mock.method(Payment.prototype, 'search', async () => ({ results: [] }));
  const headers = { Cookie: criarCookieSessaoAdmin().cookie.split(';')[0]!, 'Content-Type': 'application/json' };
  try {
    const path = `/admin/pedidos/${idPedido}/verificar-pagamento`;
    assert.equal((await fetch(`${origin}${path}`, { method: 'POST' })).status, 401);
    assert.equal((await fetch(`${origin}/admin/pedidos/invalido/verificar-pagamento`, { method: 'POST', headers, body: '{}' })).status, 400);
    const response = await fetch(`${origin}${path}`, { method: 'POST', headers, body: '{}' });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.status, 'PENDENTE');
    assert.equal(body.resultadoVerificacaoPagamento, 'NAO_LOCALIZADO');
    assert.ok(Number.isFinite(Date.parse(body.pagamentoVerificadoEm)));
    mock.method(console, 'error', () => {});
    mock.method(Payment.prototype, 'search', async () => { throw new Error('Timeout'); });
    assert.equal((await fetch(`${origin}${path}`, { method: 'POST', headers, body: '{}' })).status, 502);
    assert.equal(registro.resultadoVerificacaoPagamento, 'ERRO');
    assert.equal(registro.status, 'PENDENTE');
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});
