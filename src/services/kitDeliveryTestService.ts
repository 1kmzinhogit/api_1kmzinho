import { Prisma } from '@prisma/client';
import { prisma } from '../config/db.js';
import { EntregaKitError } from './kitDeliveryRules.js';

export const EVENTO_TESTE_KITS = 'TESTE INTERNO — Entrega de kits';
export const CONFIRMACAO_REINICIAR_KITS = 'REINICIAR TESTE DE ENTREGA';
export const participantesTesteKits = Array.from({ length: 16 }, (_, index) => {
  const number = index + 1;
  const status = number === 13 ? 'PENDENTE' : number === 14 ? 'REJEITADO' : number === 15 ? 'CANCELADO' : 'APROVADO';
  return {
    id: `e17e6a00-0000-4000-8000-${String(number).padStart(12, '0')}`,
    cpf: String(number).padStart(11, '0'), nomePessoa: `Participante Teste ${String(number).padStart(2, '0')}`,
    nomeEvento: EVENTO_TESTE_KITS, lote: 'Kit de teste', distancia: '5KM', categoria: 'MASCULINO',
    codigoPedido: `TESTE-KIT-${number}`, numeroInscricao: status === 'APROVADO' ? number : null,
    status, total: 0, valorIngresso: 0, criadoEm: new Date('2026-12-08T12:00:00Z'),
    email: null, contato: 'Fictício', equipe: 'Equipe de teste', numeroCamisa: 'M', corCamisa: 'Verde',
    nomeNaCamisa: 'TESTE', comprovanteEnviadoEm: null, somenteTeste: true,
    itens: [{ id: `teste-item-${number}`, titulo: 'Kit fictício para teste de entrega', quantidade: 1 }],
  };
});

export function participanteTesteKit(id: string) {
  return participantesTesteKits.find(order => order.id === id);
}

export async function listarParticipantesTesteKits(cpf: string, pagina: number, limite: number) {
  const matches = participantesTesteKits.filter(order => order.cpf === cpf.replace(/\D/g, ''));
  const selected = matches.slice((pagina - 1) * limite, pagina * limite);
  const deliveries = selected.length ? await prisma.entregaKitTeste.findMany({ where: { id: { in: selected.map(order => order.id) } } }) : [];
  const dates = new Map(deliveries.map(delivery => [delivery.id, delivery.kitEntregueEm]));
  return { pagina, limite, total: matches.length, totalPaginas: Math.ceil(matches.length / limite),
    pedidos: selected.map(order => ({ ...order, kitEntregueEm: dates.get(order.id) ?? null })) };
}

export async function confirmarEntregaTesteKit(id: string) {
  const order = participanteTesteKit(id);
  if (!order) throw new EntregaKitError('Participante de teste não encontrado.', 404);
  if (order.status !== 'APROVADO') throw new EntregaKitError('A entrega exige pagamento aprovado.', 409);
  const kitEntregueEm = new Date();
  try {
    // A chave única permite uma única baixa, inclusive entre processos e atendentes distintos.
    await prisma.entregaKitTeste.create({ data: { id, kitEntregueEm } });
    return { id, kitEntregueEm };
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      throw new EntregaKitError('KIT JÁ ENTREGUE. Atualize a consulta para conferir a baixa.', 409);
    }
    throw error;
  }
}

export async function reiniciarTesteKits(confirmacao: unknown) {
  if (confirmacao !== CONFIRMACAO_REINICIAR_KITS) throw new EntregaKitError('Confirme o reinício do teste de entrega.', 400);
  const result = await prisma.entregaKitTeste.deleteMany({ where: { id: { in: participantesTesteKits.map(order => order.id) } } });
  return { entregasReiniciadas: result.count };
}
