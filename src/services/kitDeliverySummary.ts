import type { Request, Response } from 'express';
import { Prisma } from '@prisma/client';
import { prisma } from '../config/db.js';
import { EntregaKitError } from './kitDeliveryRules.js';

export function filtrosResumoEntregas(query: Record<string, unknown>, now = new Date()) {
  const hoje = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
  const dataInicio = query.dataInicio ?? hoje;
  const dataFim = query.dataFim ?? dataInicio;
  function date(value: unknown) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new EntregaKitError('Informe datas válidas.', 400);
    const result = new Date(`${value}T00:00:00-03:00`);
    if (!Number.isFinite(result.getTime()) || new Date(`${value}T12:00:00Z`).toISOString().slice(0, 10) !== value) throw new EntregaKitError('Informe datas válidas.', 400);
    return result;
  }
  const inicio = date(dataInicio);
  const fim = new Date(date(dataFim).getTime() + 86400000);
  if (fim <= inicio || fim.getTime() - inicio.getTime() > 366 * 86400000) throw new EntregaKitError('Selecione um período de até 366 dias, com início anterior ou igual ao fim.', 400);
  const nomeEvento = query.nomeEvento ?? '';
  const recebimento = query.recebimento ?? 'todos';
  if (typeof nomeEvento !== 'string' || nomeEvento.length > 200) throw new EntregaKitError('Evento inválido.', 400);
  if (!['todos', 'terceiro', 'semTerceiro'].includes(recebimento as string)) throw new EntregaKitError('Filtro de recebimento inválido.', 400);
  const pagina = query.pagina === undefined ? 1 : Number(query.pagina);
  if (typeof query.pagina === 'object' || !Number.isSafeInteger(pagina) || pagina < 1 || pagina > 100000) throw new EntregaKitError('Página inválida.', 400);
  return { dataInicio: String(dataInicio), dataFim: String(dataFim), inicio, fim, nomeEvento: nomeEvento.trim(), recebimento, pagina };
}

export async function resumoEntregasKits(req: Request, res: Response) {
  try {
    const filters = filtrosResumoEntregas(req.query);
    const from = Prisma.sql`FROM pedidos p
      LEFT JOIN aprovacoes_entrega_kits a ON a.pedido_id = p.id AND a.entregue_em = p.kit_entregue_em AT TIME ZONE 'UTC'
      WHERE p.kit_entregue_em >= (${filters.inicio.toISOString()}::timestamptz AT TIME ZONE 'UTC')
        AND p.kit_entregue_em < (${filters.fim.toISOString()}::timestamptz AT TIME ZONE 'UTC')
        AND (${filters.nomeEvento || null}::text IS NULL OR p.nome_evento = ${filters.nomeEvento || null})
        AND (${filters.recebimento} = 'todos' OR (${filters.recebimento} = 'terceiro' AND a.nome_terceiro IS NOT NULL)
          OR (${filters.recebimento} = 'semTerceiro' AND a.nome_terceiro IS NULL))`;
    const eventos = await prisma.$queryRaw<Array<{ nomeEvento: string; total: number; terceiros: number; ultimaEntregaEm: Date }>>`
      SELECT p.nome_evento AS "nomeEvento", count(*)::int AS total,
        count(*) FILTER (WHERE a.nome_terceiro IS NOT NULL)::int AS terceiros,
        max(p.kit_entregue_em) AT TIME ZONE 'UTC' AS "ultimaEntregaEm"
      ${from}
      GROUP BY p.nome_evento ORDER BY total DESC, p.nome_evento ASC`;
    const total = eventos.reduce((sum, event) => sum + event.total, 0);
    const limite = 20;
    const totalPaginas = Math.ceil(total / limite);
    const pagina = Math.min(filters.pagina, Math.max(1, totalPaginas));
    const entregas = await prisma.$queryRaw<Array<{ id: string; nomeParticipante: string; numeroPeito: number | null; numeroInscricao: number | null;
      nomeEvento: string; lote: string; numeroCamisa: string | null; entregueEm: Date; recebedorTerceiro: { nomeCompleto: string } | null }>>`
      SELECT p.id, p.nome_pessoa AS "nomeParticipante", COALESCE(p.numero_peito, CASE WHEN p.modo_numero_peito = 'INSCRICAO' THEN p.numero_inscricao END) AS "numeroPeito", p.numero_inscricao AS "numeroInscricao", p.nome_evento AS "nomeEvento",
        p.lote, p.numero_camisa AS "numeroCamisa", p.kit_entregue_em AT TIME ZONE 'UTC' AS "entregueEm",
        CASE WHEN a.nome_terceiro IS NULL THEN NULL ELSE json_build_object('nomeCompleto', a.nome_terceiro) END AS "recebedorTerceiro"
      ${from} ORDER BY p.kit_entregue_em DESC, p.id DESC LIMIT ${limite} OFFSET ${(pagina - 1) * limite}`;
    res.setHeader('Cache-Control', 'no-store');
    return res.json({ dataInicio: filters.dataInicio, dataFim: filters.dataFim, fusoHorario: 'America/Sao_Paulo',
      total, terceiros: eventos.reduce((sum, event) => sum + event.terceiros, 0), eventos, entregas, pagina, limite, totalPaginas });
  } catch (error) {
    if (error instanceof EntregaKitError) return res.status(error.status).json({ erro: error.message });
    return res.status(503).json({ erro: 'Não foi possível carregar o resumo de entregas.' });
  }
}
