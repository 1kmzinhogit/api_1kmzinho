import type { Request, Response } from 'express';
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
  return { dataInicio: String(dataInicio), dataFim: String(dataFim), inicio, fim, nomeEvento: nomeEvento.trim(), recebimento };
}

export async function resumoEntregasKits(req: Request, res: Response) {
  try {
    const filters = filtrosResumoEntregas(req.query);
    const eventos = await prisma.$queryRaw<Array<{ nomeEvento: string; total: number; terceiros: number; ultimaEntregaEm: Date }>>`
      SELECT p.nome_evento AS "nomeEvento", count(*)::int AS total,
        count(*) FILTER (WHERE a.nome_terceiro IS NOT NULL)::int AS terceiros,
        max(p.kit_entregue_em) AT TIME ZONE 'UTC' AS "ultimaEntregaEm"
      FROM pedidos p
      LEFT JOIN aprovacoes_entrega_kits a ON a.pedido_id = p.id AND a.entregue_em = p.kit_entregue_em AT TIME ZONE 'UTC'
      WHERE p.kit_entregue_em >= (${filters.inicio.toISOString()}::timestamptz AT TIME ZONE 'UTC')
        AND p.kit_entregue_em < (${filters.fim.toISOString()}::timestamptz AT TIME ZONE 'UTC')
        AND (${filters.nomeEvento || null}::text IS NULL OR p.nome_evento = ${filters.nomeEvento || null})
        AND (${filters.recebimento} = 'todos' OR (${filters.recebimento} = 'terceiro' AND a.nome_terceiro IS NOT NULL)
          OR (${filters.recebimento} = 'semTerceiro' AND a.nome_terceiro IS NULL))
      GROUP BY p.nome_evento ORDER BY total DESC, p.nome_evento ASC`;
    res.setHeader('Cache-Control', 'no-store');
    return res.json({ dataInicio: filters.dataInicio, dataFim: filters.dataFim, fusoHorario: 'America/Sao_Paulo',
      total: eventos.reduce((sum, event) => sum + event.total, 0), terceiros: eventos.reduce((sum, event) => sum + event.terceiros, 0), eventos });
  } catch (error) {
    if (error instanceof EntregaKitError) return res.status(error.status).json({ erro: error.message });
    return res.status(503).json({ erro: 'Não foi possível carregar o resumo de entregas.' });
  }
}
