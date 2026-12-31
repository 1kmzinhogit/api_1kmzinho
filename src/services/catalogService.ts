import { createHash, randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { prisma } from '../config/db.js';
import { publicationState, validateCatalogConfig, resolveCatalogDistance, catalogLotName, catalogQuotaAvailability, type CatalogConfig, type CatalogLot, type CatalogMedia, type CatalogEvent, type CatalogCategory } from '../catalog/catalogRules.js';
import { MAX_MEDIA_BYTES, optimizeCatalogImage } from './catalogMedia.js';
import { confirmCatalogRemoval } from '../catalog/eventManagementRules.js';

export class CatalogError extends Error {
  constructor(message: string, public status = 400) { super(message); }
}
type Client = Pick<Prisma.TransactionClient, '$queryRaw'>;
type Row = { id: string; nome: string; slug: string; rascunho: CatalogConfig; publicado: CatalogConfig | null; ultima_publicacao: CatalogConfig | null; versao: number; publicado_em: Date | null; atualizado_em: Date; excluido_em: Date | null };
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const LEGACY_NAMES = new Set(['km solidário', 'km solidario', 'desafio silvetes 2027']);
function mapEvent(row: Row, publicView = false): CatalogEvent & { excluidoEm: string | null } {
  return { id: row.id, versao: publicView ? row.publicado_em!.getTime() : row.versao, config: publicView ? row.publicado! : row.rascunho,
    situacao: row.publicado ? publicationState(row.publicado) : undefined,
    publicado: Boolean(row.publicado), publicadoEm: row.publicado_em?.toISOString() ?? null, atualizadoEm: row.atualizado_em.toISOString(), excluidoEm: row.excluido_em?.toISOString() ?? null };
}
function validId(id: string) { if (!UUID.test(id)) throw new CatalogError('Evento inválido.'); }
function validate(input: unknown, publishing = false) {
  try { return validateCatalogConfig(input, publishing); }
  catch (error) { throw new CatalogError(error instanceof Error ? error.message : 'Cadastro inválido.'); }
}
export async function listCatalogAdmin(trash = false) {
  const rows = trash
    ? await prisma.$queryRaw<Row[]>`SELECT * FROM catalogo_eventos WHERE excluido_em IS NOT NULL ORDER BY excluido_em DESC`
    : await prisma.$queryRaw<Row[]>`SELECT * FROM catalogo_eventos WHERE excluido_em IS NULL ORDER BY atualizado_em DESC`;
  return rows.map(row => mapEvent(row));
}
export async function listCatalogPublic(slug?: string) {
  try {
    const rows = slug
      ? await prisma.$queryRaw<Row[]>`SELECT * FROM catalogo_eventos WHERE publicado IS NOT NULL AND excluido_em IS NULL AND slug = ${slug}`
      : await prisma.$queryRaw<Row[]>`SELECT * FROM catalogo_eventos WHERE publicado IS NOT NULL AND excluido_em IS NULL ORDER BY publicado_em DESC`;
    return rows.filter(row => row.publicado && publicationState(row.publicado) === 'Publicada').map(row => mapEvent(row, true));
  } catch (error) {
    // An additive rollout must not break the existing static catalog before migration.
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2010' && error.meta?.code === '42P01') return [];
    throw error;
  }
}
function assetIds(config: CatalogConfig) {
  return [...new Set([...config.imagens.map(i => i.arquivo.id), ...config.documentos.map(d => d.arquivo.id), ...(config.compartilhamento ? [config.compartilhamento.id] : [])])];
}
async function canonicalAssets(tx: Prisma.TransactionClient, config: CatalogConfig) {
  const ids = assetIds(config);
  if (!ids.length) return config;
  const rows = await tx.$queryRaw<Array<{ id: string; url: string; nome: string; mime: string; bytes: number; original_bytes: number }>>`
    SELECT id, url, nome, mime, octet_length(conteudo)::int AS bytes, original_bytes FROM catalogo_midias WHERE id IN (${Prisma.join(ids)})`;
  if (rows.length !== ids.length) throw new CatalogError('Um arquivo não existe mais. Faça o upload novamente.');
  const media = new Map(rows.map(row => [row.id, { id: row.id, url: row.url, nome: row.nome, mime: row.mime, bytes: row.bytes, originalBytes: row.original_bytes }]));
  config.imagens = config.imagens.map(i => ({ ...i, arquivo: media.get(i.arquivo.id)! }));
  config.documentos = config.documentos.map(d => ({ ...d, arquivo: media.get(d.arquivo.id)! }));
  if (config.compartilhamento) config.compartilhamento = media.get(config.compartilhamento.id)!;
  return config;
}
export async function saveCatalogEvent(input: unknown, id?: string, expectedVersion?: number) {
  const config = validate(input);
  if (id) validId(id);
  if (!config.nome.trim() || !config.slug) throw new CatalogError('Informe nome e endereço para salvar o rascunho.');
  if (LEGACY_NAMES.has(config.nome.trim().toLocaleLowerCase('pt-BR')) || ['km-solidario-2026', 'desafio-silvetes-2027'].includes(config.slug)) throw new CatalogError('Essa corrida usa o cadastro fixo existente. Crie uma nova corrida com outro nome e endereço.');
  return prisma.$transaction(async tx => {
    // Serialize name/slug claims and publishing against legacy registration writes.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('catalogo-admin'))`;
    const existing = id ? (await tx.$queryRaw<Row[]>`SELECT * FROM catalogo_eventos WHERE id = ${id} FOR UPDATE`)[0] : null;
    if (id && !existing) throw new CatalogError('Corrida não encontrada.', 404);
    if (existing?.excluido_em) throw new CatalogError('Esta corrida está na lixeira. Restaure o cadastro antes de editar.', 409);
    if (existing && existing.versao !== expectedVersion) throw new CatalogError('O cadastro mudou em outra aba. Reabra a corrida antes de salvar.', 409);
    if (existing?.publicado_em && (existing.nome !== config.nome.trim() || existing.slug !== config.slug)) throw new CatalogError('Nome e endereço ficam fixos depois da primeira publicação para preservar inscrições e links.');
    const collisions = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM catalogo_eventos WHERE (lower(nome) = lower(${config.nome.trim()}) OR slug = ${config.slug}) AND id <> ${id ?? ''}`;
    if (collisions.length) throw new CatalogError('Já existe corrida com esse nome ou endereço.', 409);
    const legacy = await tx.configLote.findFirst({ where: { nomeEvento: { equals: config.nome.trim(), mode: 'insensitive' }, NOT: { id: { startsWith: 'catalogo-lote-' } } }, select: { id: true } });
    if (legacy) throw new CatalogError('Esse nome pertence a um evento do fluxo atual. Use outro nome.');
    config.nome = config.nome.trim();
    await canonicalAssets(tx, config);
    validate(config);
    // IDs are permanent and must never be borrowed from another event, even in drafts.
    const lotIds = config.kits.flatMap(k => k.lotes.map(l => l.id));
    const owners = await tx.$queryRaw<Array<{ evento_id: string }>>`SELECT evento_id FROM catalogo_lotes WHERE id IN (${Prisma.join(lotIds)}) AND evento_id <> ${id ?? ''}`;
    if (owners.length) throw new CatalogError('Um ID de lote pertence a outra corrida.');
    const newId = id ?? randomUUID();
    const rows = existing
      ? await tx.$queryRaw<Row[]>`UPDATE catalogo_eventos SET rascunho = ${JSON.stringify(config)}::jsonb, nome = ${config.nome}, slug = ${config.slug}, versao = versao + 1, atualizado_em = now() WHERE id = ${newId} RETURNING *`
      : await tx.$queryRaw<Row[]>`INSERT INTO catalogo_eventos (id, nome, slug, rascunho) VALUES (${newId}, ${config.nome}, ${config.slug}, ${JSON.stringify(config)}::jsonb) RETURNING *`;
    return mapEvent(rows[0]);
  });
}
export function catalogPriceUpsert(idConfigLote: string, { categoria, valor, ativo }: CatalogLot['precos'][number]): Prisma.PrecoLoteUpsertArgs {
  // As cotas ficam no JSON do catálogo e não são colunas de precos_lote.
  return {
    where: { configLote_categoria: { idConfigLote, categoria } },
    create: { idConfigLote, categoria, valor, ativo },
    update: { valor, ativo },
  };
}

export async function publishCatalogEvent(id: string, version: number, publishing: boolean) {
  validId(id);
  return prisma.$transaction(async tx => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('catalogo-admin'))`;
    const row = (await tx.$queryRaw<Row[]>`SELECT * FROM catalogo_eventos WHERE id = ${id} FOR UPDATE`)[0];
    if (!row) throw new CatalogError('Corrida não encontrada.', 404);
    if (row.excluido_em) throw new CatalogError('Esta corrida está na lixeira. Restaure o cadastro antes de publicar.', 409);
    if (row.versao !== version) throw new CatalogError('O cadastro mudou. Reabra a corrida antes de publicar.', 409);
    const config = validate(row.rascunho, publishing);
    const previous = row.ultima_publicacao;
    if (publishing) {
      // Números automáticos e escolhidos não podem disputar a mesma sequência.
      if (previous && (previous.modoNumeroPeito ?? 'INSCRICAO') !== (config.modoNumeroPeito ?? 'INSCRICAO') &&
          await tx.pedido.findFirst({ where: { nomeEvento: config.nome }, select: { id: true } })) {
        throw new CatalogError('Não é possível trocar a numeração de peito depois do primeiro pedido.', 409);
      }
      await canonicalAssets(tx, config);
      validate(config, true);
      const quotas = catalogQuotaAvailability(config, await readCatalogOccupancy(tx, config.nome));
      if (quotas.some(quota => quota.limite !== null && quota.ocupadas > quota.limite)) throw new CatalogError('O limite de vagas da categoria ou grupo é menor que as inscrições aprovadas existentes.');
      // Published names and IDs cannot silently change the scope of existing orders.
      const oldKits = previous?.kits ?? [];
      for (const oldKit of oldKits) {
        const current = config.kits.find(k => k.id === oldKit.id);
        if (!current || oldKit.lotes.some(l => !current.lotes.some(n => n.id === l.id))) throw new CatalogError('Preserve os kits e lotes já publicados. Desative os lotes em vez de excluí-los.');
      }
      for (const kit of config.kits) {
        const oldKit = oldKits.find(k => k.id === kit.id);
        if (oldKit && oldKit.nome !== kit.nome) throw new CatalogError('Preserve o nome de kits já publicados. Para outra opção, adicione um kit.');
        for (const lot of kit.lotes) {
          const oldOwner = oldKits.find(k => k.lotes.some(l => l.id === lot.id));
          if (oldOwner && (oldOwner.id !== kit.id || oldOwner.lotes.find(l => l.id === lot.id)!.nome !== lot.nome)) throw new CatalogError('Preserve o nome e o kit dos lotes já publicados.');
          const foreign = await tx.configLote.findUnique({ where: { id: lot.id }, select: { nomeEvento: true, lote: true } });
          if (foreign && foreign.nomeEvento !== config.nome) throw new CatalogError('ID de lote já utilizado em outro evento.');
          const owner = await tx.$queryRaw<Array<{ evento_id: string }>>`SELECT evento_id FROM catalogo_lotes WHERE id = ${lot.id}`;
          if (owner.length && owner[0].evento_id !== id) throw new CatalogError('ID de lote pertence a outra corrida.');
          const nomeLote = catalogLotName(kit, lot);
          if (foreign && foreign.lote !== nomeLote) throw new CatalogError('O nome e o kit de um lote já publicado devem ser preservados.');
          const used = await tx.pedido.count({ where: { nomeEvento: config.nome, lote: nomeLote, status: 'APROVADO' } });
          if (lot.capacidade < used) throw new CatalogError('A capacidade não pode ser menor que as inscrições aprovadas existentes.');
          const data = { nomeEvento: config.nome, lote: nomeLote,
            distancia: config.distancia.modo === 'FIXA' ? `${config.distancia.fixaKm}KM` : config.distancia.modo === 'LIVRE' ? 'LIVRE' : 'MULTIPLAS',
            capacidade: lot.capacidade, capacidadeAtual: used, ativo: lot.ativo, dataInicio: lot.inicio ? new Date(lot.inicio) : null, dataFim: lot.fim ? new Date(lot.fim) : null,
            viradaPorData: true, viradaPorCapacidade: true,
            grupoCapacidade: config.capacidadeCompartilhada ? `catalogo-${id}` : null, capacidadeGrupo: config.capacidadeCompartilhada };
          await tx.configLote.upsert({ where: { id: lot.id }, create: { id: lot.id, ...data }, update: data });
          await tx.precoLote.updateMany({ where: { idConfigLote: lot.id }, data: { ativo: false } });
          for (const price of lot.precos) await tx.precoLote.upsert(catalogPriceUpsert(lot.id, price));
          await tx.$executeRaw`INSERT INTO catalogo_lotes (id, evento_id) VALUES (${lot.id}, ${id}) ON CONFLICT (id) DO NOTHING`;
        }
      }
      if (config.capacidadeCompartilhada) {
        const total = await tx.pedido.count({ where: { nomeEvento: config.nome, status: 'APROVADO' } });
        if (total > config.capacidadeCompartilhada) throw new CatalogError('O limite compartilhado é menor que as inscrições aprovadas atuais.');
      }
    }
    const activeIds = publishing ? config.kits.flatMap(k => k.lotes.map(l => l.id)) : [];
    const mapped = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM catalogo_lotes WHERE evento_id = ${id}`;
    const removed = mapped.map(m => m.id).filter(lotId => !activeIds.includes(lotId));
    if (removed.length) await tx.configLote.updateMany({ where: { id: { in: removed } }, data: { ativo: false } });
    const rows = publishing
      ? await tx.$queryRaw<Row[]>`UPDATE catalogo_eventos SET publicado = ${JSON.stringify(config)}::jsonb, ultima_publicacao = ${JSON.stringify(config)}::jsonb, rascunho = ${JSON.stringify(config)}::jsonb, publicado_em = now(), versao = versao + 1, atualizado_em = now() WHERE id = ${id} RETURNING *`
      : await tx.$queryRaw<Row[]>`UPDATE catalogo_eventos SET publicado = NULL, versao = versao + 1, atualizado_em = now() WHERE id = ${id} RETURNING *`;
    return mapEvent(rows[0]);
  }, { timeout: 20000 });
}
async function changeCatalogDeletion(id: string, version: number, restoring: boolean, confirmation?: unknown) {
  validId(id);
  return prisma.$transaction(async tx => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('catalogo-admin'))`;
    const row = (await tx.$queryRaw<Row[]>`SELECT * FROM catalogo_eventos WHERE id = ${id} FOR UPDATE`)[0];
    if (!row) throw new CatalogError('Corrida não encontrada.', 404);
    if (row.versao !== version) throw new CatalogError('O cadastro mudou. Atualize a lista antes de continuar.', 409);
    if (restoring ? !row.excluido_em : Boolean(row.excluido_em)) throw new CatalogError(restoring ? 'Esta corrida não está na lixeira.' : 'Esta corrida já está na lixeira.', 409);
    if (!restoring) {
      try { confirmCatalogRemoval(row.rascunho.nome, confirmation); }
      catch (error) { throw new CatalogError(error instanceof Error ? error.message : 'Confirmação inválida.'); }
    }
    // Never remove orders or media. Restoring keeps the event offline until reviewed.
    const lots = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM catalogo_lotes WHERE evento_id = ${id}`;
    if (lots.length) await tx.configLote.updateMany({ where: { id: { in: lots.map(lot => lot.id) } }, data: { ativo: false } });
    const rows = restoring
      ? await tx.$queryRaw<Row[]>`UPDATE catalogo_eventos SET excluido_em = NULL, publicado = NULL, versao = versao + 1, atualizado_em = now() WHERE id = ${id} RETURNING *`
      : await tx.$queryRaw<Row[]>`UPDATE catalogo_eventos SET excluido_em = now(), publicado = NULL, versao = versao + 1, atualizado_em = now() WHERE id = ${id} RETURNING *`;
    return mapEvent(rows[0]);
  });
}
export const removeCatalogEvent = (id: string, version: number, confirmation: unknown) => changeCatalogDeletion(id, version, false, confirmation);
export const restoreCatalogEvent = (id: string, version: number) => changeCatalogDeletion(id, version, true);

export async function loadCatalogLot(client: Client, lotId: string) {
  const rows = await client.$queryRaw<Array<{ id: string; publicado: CatalogConfig | null }>>`
    SELECT e.id, e.publicado FROM catalogo_eventos e JOIN catalogo_lotes l ON l.evento_id = e.id WHERE l.id = ${lotId} AND e.excluido_em IS NULL FOR SHARE OF e`;
  const config = rows[0]?.publicado;
  if (!config) throw new CatalogError('Esta corrida não está publicada ou o lote não existe.');
  const state = publicationState(config);
  if (state === 'Agendada') throw new CatalogError('As inscrições desta corrida ainda não abriram.', 409);
  if (state === 'Encerrada') throw new CatalogError('As inscrições desta corrida já encerraram.', 409);
  for (const kit of config.kits) {
    const lot = kit.lotes.find(l => l.id === lotId);
    if (lot?.ativo) return { eventId: rows[0].id, config, kit, lot };
  }
  throw new CatalogError('Este lote não está disponível.');
}
export function checkoutBib(mode: CatalogConfig['modoNumeroPeito'], value: unknown) {
  if (mode !== 'ESCOLHA') {
    if (value !== undefined) throw new CatalogError('Esta corrida não permite escolher o número de peito.');
    return undefined;
  }
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 2147483647) {
    throw new CatalogError('Informe um número de peito inteiro e positivo.');
  }
  return value;
}

export async function bibAvailable(kitId: string, numeroPeito: number) {
  const { config } = await loadCatalogLot(prisma, kitId);
  checkoutBib(config.modoNumeroPeito, numeroPeito);
  const existing = await prisma.pedido.findUnique({
    where: { nomeEvento_numeroPeito: { nomeEvento: config.nome, numeroPeito } }, select: { id: true },
  });
  return !existing;
}

export async function resolveCatalogCheckout(client: Client, lotId: string, distance: unknown, shirt?: string, color?: string) {
  const result = await loadCatalogLot(client, lotId);
  let chosenDistance: string;
  try { chosenDistance = resolveCatalogDistance(result.config, distance); }
  catch (error) { throw new CatalogError(error instanceof Error ? error.message : 'Distância inválida.'); }
  if (result.kit.incluiCamisa && (!result.kit.tamanhos.includes(shirt ?? '') || !result.kit.cores.some(c => c.nome === color))) throw new CatalogError('Escolha tamanho e cor cadastrados para a camisa.');
  return { ...result, distancia: chosenDistance, taxaServico: result.kit.taxaServico };
}
async function readCatalogOccupancy(client: Pick<Prisma.TransactionClient, 'pedido'>, nomeEvento: string) {
  const groups = await client.pedido.groupBy({ by: ['lote', 'categoria'],
    where: { nomeEvento, status: 'APROVADO' }, _count: { _all: true } });
  return groups.map(group => ({ lote: group.lote, categoria: group.categoria, total: group._count._all }));
}
export async function reserveCatalogCategory(tx: Prisma.TransactionClient, context: Awaited<ReturnType<typeof loadCatalogLot>>, category: CatalogCategory) {
  const price = context.lot.precos.find(p => p.categoria === category && p.ativo);
  if (!price) throw new CatalogError('Categoria não disponível neste lote.');
  if (price.limiteVagas === null && !price.grupoVagas) return;
  const quotaKey = `${context.eventId}:catalogo-vagas:${price.grupoVagas ?? `${context.lot.id}:${category}`}`;
  // Held until commit: categories in different lots that share a group serialize here.
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${quotaKey}, 0))`;
  const quotas = catalogQuotaAvailability(context.config, await readCatalogOccupancy(tx, context.config.nome));
  const quota = quotas.find(q => q.loteId === context.lot.id && q.categoria === category);
  if (!quota || (quota.vagasDisponiveis !== null && quota.vagasDisponiveis <= 0)) throw new CatalogError('Vagas esgotadas para esta categoria ou grupo compartilhado.', 409);
}
export async function listCatalogAvailability() {
  const events = await listCatalogPublic();
  if (!events.length) return [];
  const groups = await prisma.pedido.groupBy({ by: ['nomeEvento', 'lote', 'categoria'],
    where: { nomeEvento: { in: events.map(event => event.config.nome) }, status: 'APROVADO' }, _count: { _all: true } });
  return events.flatMap(event => catalogQuotaAvailability(event.config, groups.filter(g => g.nomeEvento === event.config.nome).map(g => ({ lote: g.lote, categoria: g.categoria, total: g._count._all }))));
}
let mediaQueue: Promise<unknown> = Promise.resolve();
export async function uploadCatalogMedia(input: unknown, origin: string): Promise<CatalogMedia> {
  if (!input || typeof input !== 'object') throw new CatalogError('Arquivo inválido.');
  const { nome, base64, tipo } = input as Record<string, unknown>;
  if (typeof nome !== 'string' || !nome.trim() || nome.length > 200 || typeof base64 !== 'string' || base64.length > Math.ceil(MAX_MEDIA_BYTES / 3) * 4 || !/^[A-Za-z0-9+/]*={0,2}$/.test(base64) || base64.length % 4 !== 0) throw new CatalogError('Arquivo inválido ou maior que 5 MB.');
  const data = Buffer.from(base64, 'base64');
  if (!data.length || data.length > MAX_MEDIA_BYTES) throw new CatalogError('Use arquivos de até 5 MB.');
  const task = mediaQueue.then(async () => {
    try {
      if (tipo === 'application/pdf') {
        if (data.subarray(0, 5).toString() !== '%PDF-') throw new Error('PDF inválido.');
        return { data, mime: 'application/pdf', originalBytes: data.length };
      }
      return await optimizeCatalogImage(data);
    } catch (error) { throw new CatalogError(error instanceof Error ? error.message : 'Imagem inválida.'); }
  });
  mediaQueue = task.catch(() => undefined);
  const optimized = await task;
  const hash = createHash('sha256').update(optimized.data).digest('hex');
  const id = randomUUID();
  const url = `${origin}/catalogo/midias/${id}`;
  const rows = await prisma.$queryRaw<Array<{ id: string; url: string; nome: string; mime: string; bytes: number; original_bytes: number }>>`
    INSERT INTO catalogo_midias (id, hash, nome, mime, conteudo, original_bytes, url)
    VALUES (${id}, ${hash}, ${nome.trim()}, ${optimized.mime}, ${optimized.data}, ${optimized.originalBytes}, ${url})
    ON CONFLICT (hash) DO UPDATE SET hash = EXCLUDED.hash
    RETURNING id, url, nome, mime, octet_length(conteudo)::int AS bytes, original_bytes`;
  const row = rows[0];
  return { id: row.id, url: row.url, nome: row.nome, mime: row.mime, bytes: row.bytes, originalBytes: optimized.originalBytes };
}
export async function getCatalogMedia(id: string) {
  validId(id);
  const rows = await prisma.$queryRaw<Array<{ conteudo: Buffer; mime: string; hash: string; nome: string }>>`SELECT conteudo, mime, hash, nome FROM catalogo_midias WHERE id = ${id}`;
  if (!rows[0]) throw new CatalogError('Arquivo não encontrado.', 404);
  return rows[0];
}
