import type { Prisma } from '@prisma/client';
import { validarAtendimento } from './orderManagementRules.js';
import { gerarPDFComprovante } from './comprovanteService.js';
import { cenariosTesteAtendimento, cpfsRepasseTeste } from './kitTestScenarios.js';
import { prisma } from '../config/db.js';
import { EntregaKitError } from './kitDeliveryRules.js';
import { origemTesteKits, copiaTesteKitsEm, perfisTesteKits } from './kitDeliveryTestData.js';
import { birthDateVariants, prepareApproximateName } from './participantSearchRules.js';
import type { OperadorKit } from './kitOperatorService.js';
import { registrarAprovacaoKit, recebedoresEntregas } from './kitDeliveryAudit.js';
import type { RecebedorTerceiro } from './kitRecipientRules.js';

export const EVENTO_TESTE_KITS = 'TESTE INTERNO — Entrega de kits';
export const CONFIRMACAO_REINICIAR_KITS = 'REINICIAR TESTE DE ENTREGA';
const versaoPerfisTesteEm = new Date('2026-12-14T19:38:55.000Z');
let sequencialTeste = 0;
export const participantesTesteKits = perfisTesteKits.flatMap(({ quantidade, ...profile }) => Array.from({ length: quantidade }, () => {
  const number = ++sequencialTeste;
  return { ...profile, numeroPeitoNaEntrega: false,
    id: `e17e6a00-0000-4000-8000-${String(number).padStart(12, '0')}`,
    cpf: String(number).padStart(11, '0'), nomePessoa: `Participante Teste ${String(number).padStart(2, '0')}`,
    nomeEvento: EVENTO_TESTE_KITS,
    codigoPedido: `TESTE-SILVETES-${number}`, numeroPeito: profile.status === 'APROVADO' ? number : null, numeroInscricao: profile.status === 'APROVADO' ? number : null,
    criadoEm: new Date(copiaTesteKitsEm),
    email: `participante.teste${String(number).padStart(2, '0')}@example.invalid`,
    dataNascimento: `1990-${String((number - 1) % 12 + 1).padStart(2, '0')}-15`,
    contato: '00000000000', equipe: 'Equipe de teste',
    nomeNaCamisa: 'TESTE', comprovanteEnviadoEm: null, somenteTeste: true,
    itens: profile.itens.map((item, index) => ({ ...item, id: `teste-item-${number}-${index}` })),
  };
}));

const participantesAtendimento = cenariosTesteAtendimento.map(item => ({
  ...participantesTesteKits[0]!,
  id: `e17e6a00-0000-4000-8000-${String(item.numero).padStart(12, '0')}`,
  cpf: item.cpf, nomePessoa: item.nomePessoa, codigoPedido: item.codigoPedido,
  email: item.emailNovoTitular, dataNascimento: item.dataNascimentoNovoTitular, contato: item.contatoNovoTitular,
  status: item.status, numeroPeito: item.status === 'APROVADO' ? item.numero : null, numeroInscricao: item.status === 'APROVADO' ? item.numero : null,
  numeroCamisa: item.numeroCamisa, corCamisa: item.corCamisa, equipe: item.equipe,
  distancia: item.distancia, nomeNaCamisa: item.nomeNaCamisa,
  lote: 'Kit completo de teste', valorIngresso: 80, total: 85, descontoCupom: 0,
  itens: [{ id: `teste-item-${item.numero}-0`, titulo: 'Kit completo de teste', quantidade: 1 },
    { id: `teste-item-${item.numero}-1`, titulo: 'Taxa de serviço fictícia', quantidade: 1 }],
}));
participantesTesteKits.push(...participantesAtendimento);

const nomesPeito = ["Alice","Bernardo","Cecilia","Daniel","Estela","Fabricio","Giovana","Henrique","Isadora","Joaquim"];
const exemplosPeito = nomesPeito.map((nome, index) => {
  const numero = 157 + index;
  const base = participantesAtendimento[index]!;
  return {
    ...base, id: 'e17e6a00-0000-4000-8000-' + String(numero).padStart(12, '0'),
    nomePessoa: nome + ' Teste Peito', cpf: String(numero).padStart(11, '0'),
    email: nome.toLowerCase() + '.peito@example.invalid', codigoPedido: 'TESTE-PEITO-' + numero,
    numeroInscricao: numero, numeroPeitoNaEntrega: true, numeroPeito: null,
    itens: base.itens.map((item, i) => ({ ...item, id: 'teste-item-' + numero + '-' + i })),
  };
});
participantesTesteKits.push(...exemplosPeito);

export const informacoesTesteKits = {
  cpfsTestePeito: exemplosPeito.map(item => item.cpf),
  origemTeste: origemTesteKits,
  copiaTesteEm: copiaTesteKitsEm,
  participantesAdicionaisTeste: cenariosTesteAtendimento.length,
  totalParticipantesTeste: participantesTesteKits.length,
  contagemStatusTeste: participantesTesteKits.reduce<Record<string, number>>((counts, order) => ({ ...counts, [order.status]: (counts[order.status] ?? 0) + 1 }), {}),
  exemplosTeste: ['APROVADO', 'PENDENTE', 'REJEITADO', 'CANCELADO'].flatMap(status => {
    const order = participantesTesteKits.find(item => item.status === status);
    return order ? [{ cpf: order.cpf, status }] : [];
  }),
};

export function participanteTesteKit(id: string) {
  return participantesTesteKits.find(order => order.id === id);
}

type Client = Prisma.TransactionClient;
type State = { id: string; dados: Record<string, string | null>; atualizado_em: Date };

async function estados(client: Client) {
  return client.$queryRaw<State[]>`SELECT id, dados, atualizado_em FROM atendimentos_kits_teste`;
}

async function participantesAtuais(client: Client) {
  const [changes, deliveries] = await Promise.all([
    estados(client),
    client.entregaKitTeste.findMany({ where: { id: { in: participantesTesteKits.map(order => order.id) } } }),
  ]);
  const byId = new Map(changes.map(state => [state.id, state]));
  const recebedores = await recebedoresEntregas(client, deliveries);
  const dates = new Map(deliveries.map(delivery => [delivery.id, delivery.kitEntregueEm]));
  return participantesTesteKits.map(order => {
    const state = byId.get(order.id);
    return { ...order, ...state?.dados,
      atualizadoEm: new Date(Math.max(state?.atualizado_em.getTime() ?? 0, versaoPerfisTesteEm.getTime())).toISOString(),
      kitEntregueEm: dates.get(order.id) ?? null,
      recebedorTerceiro: recebedores.get(order.id) ?? null,
    };
  });
}

export async function obterParticipanteTesteKit(id: string) {
  return (await participantesAtuais(prisma)).find(order => order.id === id);
}

type FiltrosParticipanteTeste = { cpf?: string; email?: string; dataNascimento?: string; nomeAproximado?: string };

export async function listarParticipantesTesteKits(consulta: string | FiltrosParticipanteTeste, pagina: number, limite: number, entregaKit = false) {
  const filtros = typeof consulta === 'string' ? { cpf: consulta } : consulta;
  const cpf = filtros.cpf?.replace(/\D/g, '');
  const email = filtros.email?.trim().toLowerCase();
  const datas = filtros.dataNascimento ? birthDateVariants(filtros.dataNascimento) : undefined;
  const matchName = filtros.nomeAproximado ? prepareApproximateName(filtros.nomeAproximado) : undefined;
  const matches = (await participantesAtuais(prisma)).filter(order => {
    const identity = order as { email?: string | null; dataNascimento?: string | null };
    return Boolean(cpf || email || datas || matchName)
      && (!cpf || order.cpf === cpf)
      && (!email || identity.email?.toLowerCase() === email)
      && (!datas || Boolean(identity.dataNascimento && datas.includes(identity.dataNascimento)))
      && (!matchName || matchName(order.nomePessoa));
  });
  if (entregaKit) matches.sort((a, b) => Number(b.status === 'APROVADO') - Number(a.status === 'APROVADO'));
  return { pagina, limite, total: matches.length, totalPaginas: Math.ceil(matches.length / limite),
    ...(entregaKit ? { totalAprovadas: matches.filter(order => order.status === 'APROVADO').length } : {}),
    pedidos: matches.slice((pagina - 1) * limite, pagina * limite) };
}

// Todas as escritas fictícias usam o mesmo bloqueio, inclusive o reinício entre mesas.
async function testeTransaction<T>(work: (tx: Client) => Promise<T>) {
  return prisma.$transaction(async tx => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(17461212)`;
    return work(tx);
  });
}

export async function alterarParticipanteTesteKit(id: string, body: unknown, mode: 'edit' | 'transfer') {
  const change = validarAtendimento(body, mode);
  return testeTransaction(async tx => {
    const orders = await participantesAtuais(tx);
    const order = orders.find(item => item.id === id);
    if (!order) throw new EntregaKitError('Participante de teste não encontrado.', 404);
    if (order.status !== 'APROVADO' || order.kitEntregueEm) throw new EntregaKitError('A alteração exige pagamento aprovado e kit ainda não entregue.', 409);
    if (change.version !== order.atualizadoEm) throw new EntregaKitError('Pedido alterado por outro atendimento. Feche e abra novamente para conferir os dados.', 409);
    if ('email' in change.data && !change.data.email?.endsWith('@example.invalid')) throw new EntregaKitError('No teste, use e-mail terminado em @example.invalid.', 400);
    if ('cpf' in change.data && change.data.cpf !== order.cpf) {
      if (!change.data.cpf || !cpfsRepasseTeste.includes(change.data.cpf)) throw new EntregaKitError('Use um CPF de novo titular da lista de testes.', 400);
      if (orders.some(item => item.id !== id && item.cpf === change.data.cpf)) throw new EntregaKitError('Escolha outro CPF de teste que ainda não esteja em uso.', 409);
    }
    if (mode === 'transfer') {
      if (!('cpf' in change.data) || !change.data.cpf || !cpfsRepasseTeste.includes(change.data.cpf)) throw new EntregaKitError('Use um CPF de novo titular da lista de testes.', 400);
      if (!('email' in change.data) || !change.data.email?.endsWith('@example.invalid')) throw new EntregaKitError('No teste, use e-mail terminado em @example.invalid.', 400);
      if (change.data.cpf === order.cpf || orders.some(item => item.id !== id && item.cpf === change.data.cpf)) throw new EntregaKitError('Escolha outro CPF de teste que ainda não esteja em uso.', 409);
    }
    const previous = (await estados(tx)).find(state => state.id === id)?.dados ?? {};
    const data = JSON.stringify({ ...previous, ...change.data });
    const version = new Date(Math.max(Date.now(), Date.parse(order.atualizadoEm) + 1));
    await tx.$executeRaw`INSERT INTO atendimentos_kits_teste (id, dados, atualizado_em)
      VALUES (${id}::uuid, ${data}::jsonb, ${version})
      ON CONFLICT (id) DO UPDATE SET dados = EXCLUDED.dados, atualizado_em = EXCLUDED.atualizado_em`;
    return { id, message: mode === 'edit' ? 'Dados do participante e do kit de teste atualizados.' : 'Repasse de teste concluído. Consulte pelo novo CPF e abra o comprovante atualizado no painel. Sem acesso a Minhas compras ou envio de e-mail.' };
  });
}

async function prepararKitTeste(tx: Client, id: string, esperadoAtualizadoEm: unknown, numeroPeito: unknown) {
  const orders = await participantesAtuais(tx);
  const order = orders.find(item => item.id === id);
  if (!order) throw new EntregaKitError('Participante de teste não encontrado.', 404);
  if (order.status !== 'APROVADO') throw new EntregaKitError('A entrega exige pagamento aprovado.', 409);
  if (order.kitEntregueEm) throw new EntregaKitError('KIT JÁ ENTREGUE. Atualize a consulta para conferir a baixa.', 409);
  if (esperadoAtualizadoEm !== order.atualizadoEm) throw new EntregaKitError('Dados ou titular alterados. Atualize a consulta antes de entregar o kit.', 409);
  const atualizadoEm = new Date(Math.max(Date.now(), Date.parse(order.atualizadoEm) + 1));
  if (order.numeroPeitoNaEntrega) {
    if (typeof numeroPeito !== 'number' || !Number.isInteger(numeroPeito) || numeroPeito < 1 || numeroPeito > 2147483647) {
      throw new EntregaKitError('Informe um número de peito inteiro e positivo.', 400);
    }
    if (orders.some(item => item.id !== id && item.numeroPeito === numeroPeito)) {
      throw new EntregaKitError('Número de peito já utilizado. Escolha outro número.', 409);
    }
    await tx.$executeRaw`INSERT INTO atendimentos_kits_teste (id, dados, atualizado_em)
      VALUES (${id}::uuid, jsonb_build_object('numeroPeito', ${numeroPeito}::integer), ${atualizadoEm})
      ON CONFLICT (id) DO UPDATE SET dados = atendimentos_kits_teste.dados || EXCLUDED.dados,
        atualizado_em = EXCLUDED.atualizado_em`;
  } else if (numeroPeito !== undefined) {
    throw new EntregaKitError('Esta inscrição já tem número de peito.', 400);
  }
  return { order, atualizadoEm };
}

export async function salvarNumeroPeitoTeste(id: string, versao: string, numeroPeito: number) {
  return testeTransaction(async tx => {
    const { atualizadoEm } = await prepararKitTeste(tx, id, versao, numeroPeito);
    return { id, numeroPeito, atualizadoEm };
  });
}

export async function confirmarEntregaTesteKit(id: string, esperadoAtualizadoEm?: unknown, operador?: OperadorKit | null, recebedorTerceiro?: RecebedorTerceiro | null, numeroPeito?: unknown) {
  return testeTransaction(async tx => {
    const { order } = await prepararKitTeste(tx, id, esperadoAtualizadoEm, numeroPeito);
    const kitEntregueEm = new Date();
    await tx.entregaKitTeste.create({ data: { id, kitEntregueEm } });
    await registrarAprovacaoKit(tx, id, kitEntregueEm, operador, order, recebedorTerceiro);
    return { id, kitEntregueEm, numeroPeito, recebedorTerceiro: recebedorTerceiro ?? null };
  });
}

export async function comprovanteParticipanteTesteKit(id: string) {
  const order = await obterParticipanteTesteKit(id);
  if (!order || order.status !== 'APROVADO' || !order.numeroInscricao) throw new EntregaKitError('O comprovante de teste exige inscrição aprovada.', 409);
  const pdf = await gerarPDFComprovante({ ...order, confirmadoEm: order.criadoEm,
    taxaServico: Math.max(0, order.total - order.valorIngresso + order.descontoCupom),
    numeroInscricao: order.numeroInscricao, somenteTeste: true });
  return { pdf, numeroInscricao: order.numeroInscricao };
}

export async function reiniciarTesteKits(confirmacao: unknown) {
  if (confirmacao !== CONFIRMACAO_REINICIAR_KITS) throw new EntregaKitError('Confirme o reinício do teste de entrega.', 400);
  return testeTransaction(async tx => {
    const ids = participantesTesteKits.map(order => order.id);
    const result = await tx.entregaKitTeste.deleteMany({ where: { id: { in: ids } } });
    // Mantém uma versão nova para também invalidar telas abertas antes do reinício.
    await tx.$executeRaw`INSERT INTO atendimentos_kits_teste (id, dados, atualizado_em)
      SELECT id, '{}'::jsonb, clock_timestamp() FROM unnest(${ids}::uuid[]) AS ids(id)
      ON CONFLICT (id) DO UPDATE SET dados = '{}'::jsonb,
      atualizado_em = GREATEST(EXCLUDED.atualizado_em, atendimentos_kits_teste.atualizado_em + interval '1 millisecond')`;
    return { entregasReiniciadas: result.count };
  });
}
