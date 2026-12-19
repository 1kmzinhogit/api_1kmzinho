import { randomUUID } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import type { Request, Response } from 'express';
import { prisma } from '../config/db.js';
import type { OperadorKit } from './kitOperatorService.js';
import type { RecebedorTerceiro } from './kitRecipientRules.js';

export async function recebedoresEntregas(tx: Prisma.TransactionClient, pedidos: Array<{ id: string; kitEntregueEm: Date | null }>) {
  const entregues = pedidos.filter(pedido => pedido.kitEntregueEm);
  if (!entregues.length) return new Map<string, RecebedorTerceiro>();
  const rows = await tx.$queryRaw<Array<{ pedido_id: string; entregue_em: Date; nome_terceiro: string; cpf_terceiro: string }>>`
    SELECT pedido_id, entregue_em, nome_terceiro, cpf_terceiro FROM aprovacoes_entrega_kits
    WHERE pedido_id = ANY(${entregues.map(pedido => pedido.id)}::text[]) AND nome_terceiro IS NOT NULL`;
  const dates = new Map(entregues.map(pedido => [pedido.id, pedido.kitEntregueEm!.getTime()]));
  return new Map(rows.filter(row => dates.get(row.pedido_id) === row.entregue_em.getTime())
    .map(row => [row.pedido_id, { nomeCompleto: row.nome_terceiro, cpf: row.cpf_terceiro }]));
}

export async function registrarAprovacaoKit(tx: Prisma.TransactionClient, id: string, entregueEm: Date, operador?: OperadorKit | null,
  teste?: { nomeEvento: string; nomePessoa: string; codigoPedido: string | null }, terceiro?: RecebedorTerceiro | null) {
  const auditId = randomUUID();
  const perfil = operador ? 'kit_delivery' : 'admin';
  if (teste) {
    await tx.$executeRaw`INSERT INTO aprovacoes_entrega_kits
      (id, pedido_id, nome_evento, nome_participante, codigo_pedido, somente_teste, entregue_em, perfil, sessao_id, acesso_id, nome_operador, cpf_operador, nome_terceiro, cpf_terceiro)
      VALUES (${auditId}::uuid, ${id}, ${teste.nomeEvento}, ${teste.nomePessoa}, ${teste.codigoPedido}, true, ${entregueEm}, ${perfil},
        ${operador?.sessao_id ?? null}::uuid, ${operador?.acesso_id ?? null}::uuid, ${operador?.nome_completo ?? null}, ${operador?.cpf ?? null}, ${terceiro?.nomeCompleto ?? null}, ${terceiro?.cpf ?? null})`;
  } else {
    const count = await tx.$executeRaw`INSERT INTO aprovacoes_entrega_kits
      (id, pedido_id, nome_evento, nome_participante, codigo_pedido, entregue_em, perfil, sessao_id, acesso_id, nome_operador, cpf_operador, nome_terceiro, cpf_terceiro)
      SELECT ${auditId}::uuid, id, nome_evento, nome_pessoa, codigo_pedido, ${entregueEm}, ${perfil},
        ${operador?.sessao_id ?? null}::uuid, ${operador?.acesso_id ?? null}::uuid, ${operador?.nome_completo ?? null}, ${operador?.cpf ?? null}, ${terceiro?.nomeCompleto ?? null}, ${terceiro?.cpf ?? null}
      FROM pedidos WHERE id = ${id}`;
    if (count !== 1) throw new Error('Não foi possível registrar o responsável pela entrega.');
  }
}

export async function listarAprovacoesKits(req: Request, res: Response) {
  const pagina = req.query.pagina === undefined ? 1 : Number(req.query.pagina);
  const acessoId = req.query.acessoId === undefined ? null : req.query.acessoId;
  if (!Number.isSafeInteger(pagina) || pagina < 1 || pagina > 100000) return res.status(400).json({ erro: 'Página inválida.' });
  if (acessoId !== null && (typeof acessoId !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(acessoId))) {
    return res.status(400).json({ erro: 'Perfil de entrega inválido.' });
  }
  try {
    const offset = (pagina - 1) * 50;
    const [rows, totals] = await Promise.all([
      prisma.$queryRaw<Array<Record<string, unknown>>>`SELECT a.id, a.pedido_id AS "pedidoId", a.nome_evento AS "nomeEvento",
        a.nome_participante AS "nomeParticipante", a.codigo_pedido AS "codigoPedido", a.somente_teste AS "somenteTeste",
        a.entregue_em AS "entregueEm", a.perfil, a.nome_operador AS "nomeOperador", a.cpf_operador AS "cpfOperador",
        a.acesso_id AS "acessoId", e.nome AS "nomeAcesso",
        CASE WHEN a.nome_terceiro IS NULL THEN NULL ELSE json_build_object('nomeCompleto', a.nome_terceiro, 'cpf', a.cpf_terceiro) END AS "recebedorTerceiro"
        FROM aprovacoes_entrega_kits a LEFT JOIN acessos_equipe_kits e ON e.id = a.acesso_id
        WHERE (${acessoId}::uuid IS NULL OR a.acesso_id = ${acessoId}::uuid)
        ORDER BY a.entregue_em DESC, a.id DESC LIMIT 50 OFFSET ${offset}`,
      prisma.$queryRaw<Array<{ total: bigint }>>`SELECT count(*) AS total FROM aprovacoes_entrega_kits
        WHERE (${acessoId}::uuid IS NULL OR acesso_id = ${acessoId}::uuid)`,
    ]);
    res.setHeader('Cache-Control', 'no-store');
    return res.json({ aprovacoes: rows, pagina, total: Number(totals[0]?.total ?? 0), totalPaginas: Math.ceil(Number(totals[0]?.total ?? 0) / 50) });
  } catch {
    return res.status(503).json({ erro: 'Não foi possível carregar o histórico de entregas.' });
  }
}
