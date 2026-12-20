import assert from 'node:assert/strict';
import { afterEach, mock, test } from 'node:test';
import { descreverErroPagamento, MAX_TENTATIVAS_PAGAMENTO } from './paymentQueueRules.js';

process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = 'postgresql://test:test@127.0.0.1:1/test';
global.prismaGlobal = {
  $executeRaw: async () => { throw new Error('Escrita não simulada'); },
  $queryRaw: async () => { throw new Error('Consulta não simulada'); },
} as unknown as import('@prisma/client').PrismaClient;
const { prisma } = await import('../config/db.js');
const { enfileirarPagamento, executarTarefaPagamento } = await import('./paymentQueue.js');
afterEach(() => mock.restoreAll());

test('preserva diagnóstico do objeto JSON lançado pelo SDK, sem serializar payloads', () => {
  assert.equal(descreverErroPagamento({ status: 400, error: 'bad_request', message: 'Limit cannot be greater than 50 for searches.',
    headers: { authorization: 'segredo' }, payer: { nome: 'privado' } }),
  'HTTP 400: [bad_request] Limit cannot be greater than 50 for searches.');
  assert.equal(descreverErroPagamento(new Error('Timeout do provedor')), 'Timeout do provedor');
  assert.equal(descreverErroPagamento(null), 'Falha no processamento');
  assert.equal(descreverErroPagamento('Falha de rede'), 'Falha de rede');
  assert.equal(descreverErroPagamento({ status: '400', message: 'erro' }), 'erro');
});

test('limita diagnóstico e remove dados pessoais, URLs e tokens', () => {
  const mensagem = descreverErroPagamento(new Error('a@exemplo.com 123.456.789-00 12345678900 '
    + 'https://host.test?token=segredo APP_USR-segredo TEST-segredo Bearer segredo\n'
    + '11111111-1111-4111-8111-111111111111 ' + 'x'.repeat(1000)));
  assert.equal(mensagem.length, 500);
  for (const dado of ['a@exemplo.com', '123.456.789-00', '12345678900', 'segredo', '\n', '11111111-1111-4111-8111-111111111111']) {
    assert.ok(!mensagem.includes(dado));
  }
});

function preparar(tentativas: number, atualizadas = 1) {
  mock.method(prisma, '$queryRaw', async () => [{ chave: 'PAGAMENTO:123', recurso: '123', tipo: 'PAGAMENTO', revisao: 2, tentativas }]);
  const writes: unknown[][] = [];
  mock.method(prisma, '$executeRaw', async (...args: unknown[]) => { writes.push(args); return atualizadas; });
  const log = mock.method(console, 'error', () => {});
  return { writes, log };
}

test('erro do SDK mantém tarefa para retry e grava a mensagem útil', async () => {
  const { writes, log } = preparar(0);
  await executarTarefaPagamento(['PAGAMENTO'], async () => { throw { status: 400, error: 'bad_request', message: 'Limit cannot be greater than 50 for searches.' }; });
  assert.ok(writes[0].includes('HTTP 400: [bad_request] Limit cannot be greater than 50 for searches.'));
  assert.ok(writes[0].includes(false));
  assert.equal((log.mock.calls[0].arguments[1] as { suspensa: boolean }).suspensa, false);
});

test('limite de falhas suspende sem apagar tarefa e emite alerta', async () => {
  const { writes, log } = preparar(MAX_TENTATIVAS_PAGAMENTO - 1);
  await executarTarefaPagamento(['PAGAMENTO'], async () => { throw new Error('Provedor indisponível'); });
  assert.ok(writes[0].includes(true));
  assert.match(String(log.mock.calls[0].arguments[0]), /tarefa de pagamento suspensa/);
  assert.ok(!writes.some(write => String(write[0]).includes('DELETE')));
});

test('tarefa legada com milhares de tentativas ainda pode concluir após correção', async () => {
  const { writes, log } = preparar(3685);
  await executarTarefaPagamento(['RECONCILIAR'], async () => ({ repetirEmSegundos: 21600 }));
  assert.match(String(writes[0][0]), /tentativas = 0, ultimo_erro = NULL/);
  assert.equal(log.mock.callCount(), 0);
});

test('falha de revisão antiga libera lease sem alertar suspensão de um evento novo', async () => {
  const { writes, log } = preparar(9, 0);
  await executarTarefaPagamento(['PAGAMENTO'], async () => { throw new Error('Falha antiga'); });
  assert.match(String(writes[0][0]), /AND revisao =/);
  assert.match(String(writes[1][0]), /SET token = NULL, bloqueado_ate = NULL/);
  assert.equal(log.mock.callCount(), 0);
});

test('webhook novo reativa tarefa suspensa e zera falhas da revisão anterior', async () => {
  const writes = mock.method(prisma, '$executeRaw', async () => 1);
  await enfileirarPagamento('PAGAMENTO', '123', prisma, true);
  assert.match(String(writes.mock.calls[0].arguments[0]), /tentativas = 0, suspenso_em = NULL/);
});
