import assert from 'node:assert/strict';
import { afterEach, mock, test } from 'node:test';
import type { Request, Response } from 'express';
import { prisma } from '../config/db.js';
import { filtrosResumoEntregas, resumoEntregasKits } from './kitDeliverySummary.js';

afterEach(() => mock.restoreAll());
test('dia de Brasília muda às 03h UTC e inclui o último dia inteiro', () => {
  const yesterday = filtrosResumoEntregas({}, new Date('2026-12-16T02:59:59.999Z'));
  assert.equal(yesterday.dataInicio, '2026-12-15');
  assert.equal(yesterday.inicio.toISOString(), '2026-12-15T03:00:00.000Z');
  assert.equal(yesterday.fim.toISOString(), '2026-12-16T03:00:00.000Z');
  assert.equal(filtrosResumoEntregas({}, new Date('2026-12-16T03:00:00.000Z')).dataInicio, '2026-12-16');
});
test('rejeita datas impossíveis, períodos invertidos ou excessivos e filtros inválidos', () => {
  for (const query of [{ dataInicio: '2026-02-30' }, { dataInicio: ['2026-12-15'] },
    { dataInicio: '2026-12-16', dataFim: '2026-12-15' }, { dataInicio: '2025-01-01', dataFim: '2026-12-15' },
    { nomeEvento: [] }, { recebimento: 'qualquer' }, { pagina: '0' }, { pagina: '1.5' }, { pagina: [] }, { pagina: '100001' }]) assert.throws(() => filtrosResumoEntregas(query));
});
test('evento e recebimento preservam filtros com período inclusivo', () => {
  const result = filtrosResumoEntregas({ dataInicio: '2026-12-01', dataFim: '2026-12-15', nomeEvento: ' Corrida A ', recebimento: 'terceiro' });
  assert.equal(result.nomeEvento, 'Corrida A');
  assert.equal(result.recebimento, 'terceiro');
  assert.equal(result.fim.toISOString(), '2026-12-16T03:00:00.000Z');
});
function response() {
  return { code: 200, body: undefined as unknown, headers: {} as Record<string, string>,
    status(code: number) { this.code = code; return this; }, json(body: unknown) { this.body = body; return this; },
    setHeader(name: string, value: string) { this.headers[name] = value; } };
}
test('resumo soma todos os eventos sem depender da paginação do histórico', async () => {
  mock.method(prisma, '$queryRaw', async () => [{ nomeEvento: 'A', total: 80, terceiros: 7 }, { nomeEvento: 'B', total: 35, terceiros: 2 }]);
  const res = response();
  await resumoEntregasKits({ query: {} } as Request, res as unknown as Response);
  assert.equal(res.code, 200);
  assert.equal((res.body as { total: number }).total, 115);
  assert.equal((res.body as { terceiros: number }).terceiros, 9);
  assert.equal(res.headers['Cache-Control'], 'no-store');
});
test('nenhuma entrega retorna totais zerados e falha não retorna um zero enganoso', async () => {
  const query = mock.method(prisma, '$queryRaw', async () => []);
  const res = response();
  await resumoEntregasKits({ query: {} } as Request, res as unknown as Response);
  assert.equal((res.body as { total: number }).total, 0);
  query.mock.mockImplementation(async () => { throw new Error('indisponível'); });
  await resumoEntregasKits({ query: {} } as Request, res as unknown as Response);
  assert.equal(res.code, 503);
});
