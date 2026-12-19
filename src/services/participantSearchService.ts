import type { Prisma } from '@prisma/client';
import { prisma } from '../config/db.js';

const TAMANHO_LOTE = 500;

export async function paginarNomesAproximados(
  where: Prisma.PedidoWhereInput,
  corresponde: (nome: string) => boolean,
  pagina: number,
  limite: number,
  entregaKit: boolean,
) {
  const ids: string[] = [];
  let total = 0;
  let totalAprovadas = 0;
  const inicio = (pagina - 1) * limite;
  // A correspondência aproximada ocorre antes da contagem e da paginação.
  // Apenas IDs e nomes são lidos nesta etapa; os detalhes continuam paginados.
  // Duas passagens preservam a prioridade de aprovados na entrega de kits.
  const grupos: Prisma.PedidoWhereInput[] = entregaKit
    ? [{ AND: [where, { status: 'APROVADO' }] }, { AND: [where, { status: { not: 'APROVADO' } }] }]
    : [where];

  for (const filtro of grupos) {
    let cursor: string | undefined;
    while (true) {
      const candidatos = await prisma.pedido.findMany({
        where: filtro,
        select: { id: true, nomePessoa: true, status: true },
        orderBy: [{ criadoEm: 'desc' }, { id: 'desc' }],
        take: TAMANHO_LOTE,
        ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      });
      for (const candidato of candidatos) {
        if (!corresponde(candidato.nomePessoa)) continue;
        if (total >= inicio && ids.length < limite) ids.push(candidato.id);
        total++;
        if (candidato.status === 'APROVADO') totalAprovadas++;
      }
      if (candidatos.length < TAMANHO_LOTE) break;
      cursor = candidatos.at(-1)!.id;
    }
  }
  return { ids, total, totalAprovadas };
}
