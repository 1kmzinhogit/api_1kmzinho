import assert from 'node:assert/strict';
import { test } from 'node:test';
import { gerarCodigoPedido } from './codigoPedidoService.js';

test('código preserva prefixo e formatação sem ler a lista de pedidos', async () => {
  for (const [lote, sequencial, esperado] of [
    ['Lote 1', 1n, '0101'], ['Lote 002', 123n, '02123'],
    ['Lote especial', 9n, '0109'], ['Lote 100', 1000n, '1001000'],
    ['Lote 3', 9007199254740993n, '039007199254740993'],
  ] as const) {
    const client = {
      $queryRaw: async (sql: TemplateStringsArray, ...values: unknown[]) => {
        assert.deepEqual(values, ['Corrida', lote]);
        assert.match(sql.join('?'), /ON CONFLICT \(nome_evento, lote\) DO UPDATE/);
        return [{ sequencial }];
      },
    };
    assert.equal(await gerarCodigoPedido(client as Parameters<typeof gerarCodigoPedido>[0], 'Corrida', lote), esperado);
  }
});

test('falha do contador impede emitir código e preserva o erro da transação', async () => {
  const error = new Error('transação abortada');
  const client = { $queryRaw: async () => { throw error; } };
  await assert.rejects(gerarCodigoPedido(client as unknown as Parameters<typeof gerarCodigoPedido>[0], 'Corrida', 'Lote 1'), error);
});
