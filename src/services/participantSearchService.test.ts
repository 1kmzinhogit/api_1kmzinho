import assert from 'node:assert/strict';
import { afterEach, mock, test } from 'node:test';
import type { Prisma, StatusPedido } from '@prisma/client';
import { prepareApproximateName } from './participantSearchRules.js';

const unexpected = async () => { throw new Error('Acesso não simulado bloqueado'); };
global.prismaGlobal = { pedido: { findMany: unexpected } } as unknown as import('@prisma/client').PrismaClient;
const { prisma } = await import('../config/db.js');
const { paginarNomesAproximados } = await import('./participantSearchService.js');
afterEach(() => mock.restoreAll());

type Candidato = { id: string; nomePessoa: string; status: StatusPedido };
function simular(candidatos: Candidato[]) {
  return mock.method(prisma.pedido, 'findMany', async (args: Prisma.PedidoFindManyArgs) => {
    const grupos = (args.where?.AND as Prisma.PedidoWhereInput[] | undefined);
    assert.equal(grupos ? grupos[0]?.nomeEvento : args.where?.nomeEvento, 'Corrida');
    const status = grupos?.[1]?.status;
    const filtrados = candidatos.filter(item => !status || (status === 'APROVADO' ? item.status === status : item.status !== 'APROVADO'));
    const inicio = args.cursor ? filtrados.findIndex(item => item.id === args.cursor!.id) + 1 : 0;
    assert.equal(args.skip, args.cursor ? 1 : undefined);
    assert.equal(args.take, 500);
    return filtrados.slice(inicio, inicio + args.take!);
  });
}

test('busca percorre lotes com cursor, mantém totais e guarda somente a página solicitada', async () => {
  const candidatos = Array.from({ length: 1501 }, (_, i): Candidato => ({
    id: String(i), nomePessoa: i % 2 ? 'Maria Souza' : 'João da Silva', status: i % 3 ? 'APROVADO' : 'PENDENTE',
  }));
  const find = simular(candidatos);
  const result = await paginarNomesAproximados({ nomeEvento: 'Corrida' }, prepareApproximateName('joao sliva'), 251, 3, false);
  assert.equal(result.total, 751);
  assert.equal(result.totalAprovadas, 500);
  assert.deepEqual(result.ids, ['1500']);
  assert.equal(find.mock.callCount(), 4);
});

test('entrega prioriza aprovados e preenche a mesma página com outros status', async () => {
  simular([
    { id: 'pendente-recente', nomePessoa: 'João Silva', status: 'PENDENTE' },
    { id: 'aprovado-recente', nomePessoa: 'João Silva', status: 'APROVADO' },
    { id: 'aprovado-antigo', nomePessoa: 'João Silva', status: 'APROVADO' },
    { id: 'cancelado', nomePessoa: 'João Silva', status: 'CANCELADO' },
    { id: 'outro-nome', nomePessoa: 'Maria Souza', status: 'APROVADO' },
  ]);
  const result = await paginarNomesAproximados({ nomeEvento: 'Corrida' }, prepareApproximateName('joao sliva'), 1, 3, true);
  assert.deepEqual(result, { ids: ['aprovado-recente', 'aprovado-antigo', 'pendente-recente'], total: 4, totalAprovadas: 2 });
});

test('página além do fim mantém contagem e não retorna IDs de outras páginas', async () => {
  simular([{ id: 'um', nomePessoa: 'João Silva', status: 'APROVADO' }]);
  assert.deepEqual(await paginarNomesAproximados({ nomeEvento: 'Corrida' }, prepareApproximateName('joao'), 2, 20, false), {
    ids: [], total: 1, totalAprovadas: 1,
  });
});

test('nenhuma correspondência retorna contagens zeradas', async () => {
  simular([{ id: 'um', nomePessoa: 'Maria Souza', status: 'APROVADO' }]);
  assert.deepEqual(await paginarNomesAproximados({ nomeEvento: 'Corrida' }, prepareApproximateName('joao'), 1, 20, true), {
    ids: [], total: 0, totalAprovadas: 0,
  });
});
