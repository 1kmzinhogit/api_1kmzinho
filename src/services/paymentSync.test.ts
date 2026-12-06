import assert from 'node:assert/strict';
import { test, mock, afterEach } from 'node:test';
import type { Request, Response } from 'express';

// As credenciais reais nunca são usadas por estes testes.
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = 'postgresql://test:test@127.0.0.1:1/test';
process.env.DIRECT_URL = process.env.DATABASE_URL;
process.env.MP_ACCESS_TOKEN = 'TEST-payment-sync';
// Instala um cliente falso antes de carregar os serviços; nenhuma conexão é criada.
global.prismaGlobal = {
  pedido: { findUnique: async () => { throw new Error('Leitura não simulada'); } },
  $executeRaw: async () => { throw new Error('Escrita não simulada'); },
  $queryRaw: async () => { throw new Error('Consulta não simulada'); },
  $transaction: async () => { throw new Error('Transação não simulada'); },
} as unknown as import('@prisma/client').PrismaClient;
const { prisma } = await import('../config/db.js');
const { Payment, Preference } = await import('mercadopago');
const { processarWebhookPagamento, reconciliarPedidoPendente } = await import('./paymentService.js');
const { handleWebhook } = await import('../webhooks/mercadoPago.js');
const { consultarStatusPagamento } = await import('../controllers/paymentStatusController.js');
const { executarTarefaPagamento } = await import('./paymentQueue.js');
afterEach(() => mock.restoreAll());

const idPedido = '11111111-1111-4111-8111-111111111111';
const pedidoBase = { id: idPedido, referenciaExterna: idPedido, status: 'PENDENTE', idPagamento: null, idPreferencia: 'preference-1', nomeEvento: 'Corrida', lote: 'Lote 1', total: 35.3, codigoCupom: null, numeroInscricao: null, criadoEm: new Date() };
const pagamentoBase = { id: 123, external_reference: idPedido, status: 'approved', transaction_amount: 35.3, currency_id: 'BRL', collector_id: 456 };

function resposta() {
  const state = { code: 200, body: undefined as unknown, headers: {} as Record<string, string> };
  const res = {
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

test('aprovação repetida preserva número e enfileira comprovante dentro da transação', async () => {
  let atual: any = { ...pedidoBase };
  const writes: unknown[][] = [];
  const tx = {
    $executeRaw: async (...args: unknown[]) => { writes.push(args); return 1; },
    pedido: {
      findUniqueOrThrow: async () => atual,
      findFirst: async () => ({ numeroInscricao: 7 }),
      update: async ({ data }: any) => { atual = { ...atual, ...data }; return atual; },
    },
    pagamento: { upsert: async () => ({}) },
  };
  mock.method(prisma.pedido, 'findUnique', async () => atual);
  mock.method(prisma, '$transaction', async (fn: any) => fn(tx));
  const payment = mock.method(Payment.prototype, 'get', async () => ({ ...pagamentoBase }));
  mock.method(Preference.prototype, 'get', async () => ({ collector_id: 456 }));
  await processarWebhookPagamento('123');
  await processarWebhookPagamento('123');
  assert.equal(atual.status, 'APROVADO');
  assert.equal(atual.numeroInscricao, 8);
  assert.equal(writes.filter(args => String(args[0]).includes('INSERT INTO fila_pagamentos')).length, 2);
  payment.mock.mockImplementation(async () => ({ ...pagamentoBase, status: 'pending' }));
  const resultado = await processarWebhookPagamento('123');
  assert.equal(resultado.status, 'APROVADO');
  assert.equal(atual.numeroInscricao, 8);
  assert.equal(writes.filter(args => String(args[0]).includes('INSERT INTO fila_pagamentos')).length, 2);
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

test('falha no worker mantém tarefa com nova tentativa e sem apagar o evento', async () => {
  mock.method(console, 'error', () => {});
  mock.method(prisma, '$queryRaw', async () => [{ chave: 'PAGAMENTO:123', recurso: '123', tipo: 'PAGAMENTO', revisao: 2, tentativas: 0 }]);
  const writes: unknown[][] = [];
  mock.method(prisma, '$executeRaw', async (...args: unknown[]) => { writes.push(args); return 1; });
  await executarTarefaPagamento(['PAGAMENTO'], async () => { throw new Error('Timeout do provedor'); });
  assert.equal(writes.length, 1);
  assert.ok(String(writes[0][0]).includes('tentativas = tentativas + 1'));
  assert.ok(!String(writes[0][0]).includes('DELETE'));
  assert.ok(writes[0].includes('Timeout do provedor'));
});

test('pendência normal reagenda sem lançar erro ou alterar o pedido', async () => {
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
