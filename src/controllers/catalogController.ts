import type { Request, Response } from 'express';
import * as service from '../services/catalogService.js';
import { invalidateCatalogLotStatusCache } from '../services/paymentService.js';

function failure(res: Response, error: unknown) {
  if (error instanceof service.CatalogError) return res.status(error.status).json({ erro: error.message });
  console.error('Falha no catálogo de novas corridas:', error);
  return res.status(500).json({ erro: 'Não foi possível acessar o catálogo. Confira a configuração e a migração do banco.' });
}
export async function bibAvailability(req: Request, res: Response) {
  res.setHeader('Cache-Control', 'no-store');
  try {
    const { kitId, numeroPeito } = req.query;
    if (typeof kitId !== 'string' || !/^catalogo-lote-[a-f0-9-]{36}$/.test(kitId) ||
        typeof numeroPeito !== 'string' || !/^[1-9][0-9]{0,9}$/.test(numeroPeito)) {
      throw new service.CatalogError('Lote ou número inválido.');
    }
    return res.json({ disponivel: await service.bibAvailable(kitId, Number(numeroPeito)) });
  } catch (error) { return failure(res, error); }
}
export async function listAdmin(req: Request, res: Response) {
  try { return res.json({ eventos: await service.listCatalogAdmin(req.query.lixeira === 'true') }); } catch (error) { return failure(res, error); }
}
export async function remove(req: Request, res: Response) {
  try {
    const result = await service.removeCatalogEvent(String(req.params.id), req.body?.versao, req.body?.confirmacao);
    invalidateCatalogLotStatusCache();
    return res.json(result);
  } catch (error) { return failure(res, error); }
}
export async function restore(req: Request, res: Response) {
  try {
    const result = await service.restoreCatalogEvent(String(req.params.id), req.body?.versao);
    invalidateCatalogLotStatusCache();
    return res.json(result);
  } catch (error) { return failure(res, error); }
}
export async function save(req: Request, res: Response) {
  try {
    return res.json(await service.saveCatalogEvent(req.body?.config, req.params.id as string | undefined, req.body?.versao));
  } catch (error) { return failure(res, error); }
}
export async function publish(req: Request, res: Response) {
  try {
    const result = await service.publishCatalogEvent(String(req.params.id), req.body?.versao, true);
    invalidateCatalogLotStatusCache();
    return res.json(result);
  }
  catch (error) { return failure(res, error); }
}
export async function unpublish(req: Request, res: Response) {
  try {
    const result = await service.publishCatalogEvent(String(req.params.id), req.body?.versao, false);
    invalidateCatalogLotStatusCache();
    return res.json(result);
  }
  catch (error) { return failure(res, error); }
}
export async function listPublic(req: Request, res: Response) {
  try {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Catalog-Management', 'lixeira-v1');
    const events = await service.listCatalogPublic(req.params.slug as string | undefined);
    if (req.params.slug && !events.length) return res.status(404).json({ erro: 'Corrida não encontrada.' });
    return res.json(req.params.slug ? events[0] : { eventos: events });
  } catch (error) { return failure(res, error); }
}
export async function upload(req: Request, res: Response) {
  try {
    const origin = (process.env.API_PUBLIC_URL ?? process.env.PUBLIC_API_URL ?? `${req.hostname === 'localhost' || req.hostname === '127.0.0.1' ? 'http' : 'https'}://${req.get('host')}`).replace(/\/$/, '');
    return res.status(201).json(await service.uploadCatalogMedia(req.body, origin));
  } catch (error) { return failure(res, error); }
}
export async function availability(_req: Request, res: Response) {
  try {
    res.setHeader('Cache-Control', 'no-store');
    return res.json({ categorias: await service.listCatalogAvailability() });
  } catch (error) { return failure(res, error); }
}
export async function media(req: Request, res: Response) {
  try {
    const file = await service.getCatalogMedia(String(req.params.id));
    res.setHeader('Content-Type', file.mime);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    res.setHeader('ETag', `"${file.hash}"`);
    res.setHeader('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(file.nome)}`);
    if (req.headers['if-none-match'] === `"${file.hash}"`) return res.status(304).end();
    return res.send(Buffer.from(file.conteudo));
  } catch (error) { return failure(res, error); }
}
