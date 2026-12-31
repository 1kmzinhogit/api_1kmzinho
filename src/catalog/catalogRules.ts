export const CATALOG_VERSION = 1 as const
export const CATEGORIES = ['MASCULINO', 'FEMININO', 'MAIOR_60', 'LGBTQIA', 'PCD'] as const
export type CatalogCategory = typeof CATEGORIES[number]
export type CatalogQuotaGroup = { id: string; nome: string; capacidade: number }
export type CatalogMedia = { id: string; url: string; nome: string; mime: string; bytes: number; originalBytes: number }
export type CatalogImage = { arquivo: CatalogMedia; ajuste: 'cover' | 'contain'; alt: string }
export type CatalogLot = {
  id: string; nome: string; capacidade: number; ativo: boolean
  inicio: string | null; fim: string | null
  precos: Array<{ categoria: CatalogCategory; valor: number; ativo: boolean; limiteVagas: number | null; grupoVagas: string | null }>
}
export type CatalogKit = {
  id: string; nome: string; incluiCamisa: boolean; tamanhos: string[]
  cores: Array<{ nome: string; cor: string }>; taxaServico: number; lotes: CatalogLot[]
}
export const displayOptions = {
  distanciaTopo: 'Distância no topo do card',
  vagas: 'Quantidade de vagas disponíveis',
  organizacao: 'Organizador e equipe da corrida',
  compartilhar: 'Botão de compartilhar',
  cupom: 'Campo de cupom de desconto',
  equipe: 'Campo de equipe ou assessoria',
  camisa: 'Aviso sobre inclusão de camisa',
  numero: 'Aviso sobre número de peito',
  inscricao: 'Usar “Inscrever-se” em vez de “Comprar Kit”',
} as const

export type CatalogConfig = {
  publicarEm?: string | null
  encerrarEm?: string | null
  exibicao?: Partial<Record<keyof typeof displayOptions, boolean>>
  schemaVersion: 1; nome: string; slug: string; descricao: string; observacoes: string
  modoNumeroPeito?: 'INSCRICAO' | 'ENTREGA' | 'ESCOLHA'
  modalidade: 'PRESENCIAL' | 'VIRTUAL'; organizador: string; equipe: string
  local: string; data: string; hora: string
  imagens: CatalogImage[]; compartilhamento: CatalogMedia | null
  documentos: Array<{ titulo: string; arquivo: CatalogMedia }>
  distancia: {
    modo: 'FIXA' | 'LISTA' | 'LIVRE'; fixaKm: number; opcoesKm: number[]
    permitirOutra: boolean; minimoKm: number; maximoKm: number
  }
  capacidadeCompartilhada: number | null; gruposVagas: CatalogQuotaGroup[]; kits: CatalogKit[]
}
export type CatalogEvent = {
  id: string; versao: number; config: CatalogConfig
  situacao?: 'Agendada' | 'Encerrada' | 'Publicada'
  publicado: boolean; publicadoEm: string | null; atualizadoEm: string
}
export const CATEGORY_LABELS: Record<CatalogCategory, string> = {
  MASCULINO: 'Masculino', FEMININO: 'Feminino', MAIOR_60: '60+', LGBTQIA: 'LGBTQIA+', PCD: 'PCD',
}

export function newCatalogLot(): CatalogLot {
  return { id: `catalogo-lote-${crypto.randomUUID()}`, nome: '1º lote', capacidade: 100,
    ativo: true, inicio: null, fim: null,
    precos: CATEGORIES.map(categoria => ({ categoria, valor: 50, ativo: ['MASCULINO', 'FEMININO'].includes(categoria), limiteVagas: null, grupoVagas: null })) }
}
export function newCatalogKit(): CatalogKit {
  return { id: `catalogo-kit-${crypto.randomUUID()}`, nome: 'Inscrição', incluiCamisa: false,
    tamanhos: ['PP', 'P', 'M', 'G', 'GG'], cores: [{ nome: 'Branco', cor: '#ffffff' }],
    taxaServico: 0, lotes: [newCatalogLot()] }
}
export function newCatalogConfig(): CatalogConfig {
  return { schemaVersion: 1, nome: '', slug: '', descricao: '', observacoes: '', modalidade: 'PRESENCIAL',
    organizador: '', equipe: '', local: '', data: '', hora: '', imagens: [],
    compartilhamento: null, documentos: [], capacidadeCompartilhada: null, gruposVagas: [],
    distancia: { modo: 'FIXA', fixaKm: 5, opcoesKm: [3, 5, 10], permitirOutra: false, minimoKm: 1, maximoKm: 1000 },
    kits: [newCatalogKit()] }
}
export function catalogSlug(value: string) {
  return value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
}
function check(ok: unknown, message: string): asserts ok { if (!ok) throw new Error(message) }
function record(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}
function text(value: unknown, max: number): value is string { return typeof value === 'string' && value.length <= max }
function number(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max
}
function km(value: unknown): value is number {
  return number(value, 0.001, 1_000_000) && Math.abs(value * 1000 - Math.round(value * 1000)) < 0.00001
}
function media(value: unknown): asserts value is CatalogMedia {
  check(record(value) && typeof value.id === 'string' && /^[a-f0-9-]{36}$/.test(value.id), 'Arquivo inválido. Faça o upload novamente.')
  check(text(value.url, 2048) && /^https?:\/\//.test(value.url), 'URL de arquivo inválida.')
  check(text(value.nome, 200) && ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'].includes(String(value.mime)), 'Tipo de arquivo inválido.')
  check(number(value.bytes, 1, 5 * 1024 * 1024) && number(value.originalBytes, 1, 5 * 1024 * 1024), 'Tamanho de arquivo inválido.')
}
export function publicationState(config: CatalogConfig, now = Date.now()) {
  if (config.publicarEm && now < Date.parse(config.publicarEm)) return 'Agendada'
  if (config.encerrarEm && now >= Date.parse(config.encerrarEm)) return 'Encerrada'
  return 'Publicada'
}

export function validateCatalogConfig(input: unknown, publishing = false): CatalogConfig {
  check(record(input) && input.schemaVersion === CATALOG_VERSION, 'Versão de cadastro inválida.')
  for (const value of [input.publicarEm, input.encerrarEm]) {
    check(value == null || (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T.*Z$/.test(value) && Number.isFinite(Date.parse(value))), 'Horário de publicação inválido.')
  }
  if (input.publicarEm && input.encerrarEm) {
    check(Date.parse(String(input.publicarEm)) < Date.parse(String(input.encerrarEm)), 'O encerramento deve ser posterior à publicação.')
  }
  if (input.exibicao !== undefined) {
    check(record(input.exibicao) && Object.entries(input.exibicao).every(([key, value]) =>
      Object.prototype.hasOwnProperty.call(displayOptions, key) && typeof value === 'boolean'), 'Revise as opções de exibição do card.')
  }
  check(input.modoNumeroPeito === undefined || ['INSCRICAO', 'ENTREGA', 'ESCOLHA'].some(mode => mode === input.modoNumeroPeito), 'Opção de número de peito inválida.')
  for (const [key, max] of Object.entries({ nome: 160, slug: 180, descricao: 6000, observacoes: 2000, organizador: 160, equipe: 160, local: 400, data: 10, hora: 5 })) {
    check(text(input[key], max), `Campo ${key} inválido (máximo ${max} caracteres).`)
  }
  check(input.slug === '' || /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(String(input.slug)), 'Use letras minúsculas, números e hífens no endereço.')
  check(['PRESENCIAL', 'VIRTUAL'].includes(String(input.modalidade)), 'Modalidade inválida.')
  if (input.data) {
    const date = new Date(`${input.data}T12:00:00Z`)
    check(/^\d{4}-\d{2}-\d{2}$/.test(String(input.data)) && Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === input.data, 'Data da corrida inválida.')
  }
  check(!input.hora || /^([01]\d|2[0-3]):[0-5]\d$/.test(String(input.hora)), 'Horário inválido.')
  check(input.capacidadeCompartilhada === null || (number(input.capacidadeCompartilhada, 1, 2_147_483_647) && Number.isInteger(input.capacidadeCompartilhada)), 'Capacidade compartilhada inválida.')
  check(Array.isArray(input.gruposVagas) && input.gruposVagas.length <= 30, 'Use até 30 grupos de vagas por corrida.')
  const groupIds = new Set<string>()
  const groupNames = new Set<string>()
  for (const group of input.gruposVagas) {
    check(record(group) && typeof group.id === 'string' && /^catalogo-grupo-[a-f0-9-]{36}$/.test(group.id) && !groupIds.has(group.id), 'ID do grupo de vagas inválido ou repetido.')
    check(text(group.nome, 100) && group.nome.trim() && !groupNames.has(group.nome.trim().toLowerCase()), 'Informe nomes diferentes para os grupos de vagas.')
    check(number(group.capacidade, 1, 2_147_483_647) && Number.isInteger(group.capacidade), 'Capacidade do grupo de categorias inválida.')
    groupIds.add(group.id); groupNames.add(group.nome.trim().toLowerCase())
  }
  check(record(input.distancia), 'Configure a distância.')
  const d = input.distancia
  check(['FIXA', 'LISTA', 'LIVRE'].includes(String(d.modo)) && typeof d.permitirOutra === 'boolean', 'Modo de distância inválido.')
  check(km(d.fixaKm) && km(d.minimoKm) && km(d.maximoKm) && d.maximoKm >= d.minimoKm, 'Informe limites de KM válidos, com até três casas decimais.')
  check(Array.isArray(d.opcoesKm) && d.opcoesKm.length <= 30 && d.opcoesKm.every(km) && new Set(d.opcoesKm).size === d.opcoesKm.length, 'As opções de KM devem ser positivas e diferentes (máximo 30).')
  if (d.modo === 'LISTA') check(d.opcoesKm.length > 0, 'Adicione pelo menos uma opção de KM.')
  check(Array.isArray(input.imagens) && input.imagens.length <= 3, 'Use até três imagens por corrida.')
  for (const image of input.imagens) {
    check(record(image) && ['cover', 'contain'].includes(String(image.ajuste)) && text(image.alt, 200), 'Configuração de imagem inválida.')
    media(image.arquivo)
    check(image.arquivo.mime.startsWith('image/'), 'Use imagens no banner e na galeria.')
  }
  if (input.compartilhamento !== null) { media(input.compartilhamento); check(input.compartilhamento.mime.startsWith('image/'), 'Compartilhamento exige uma imagem.') }
  check(Array.isArray(input.documentos) && input.documentos.length <= 5, 'Use até cinco documentos.')
  for (const doc of input.documentos) {
    check(record(doc) && text(doc.titulo, 160) && doc.titulo.trim(), 'Informe o título do documento.')
    media(doc.arquivo); check(doc.arquivo.mime === 'application/pdf', 'O regulamento deve ser PDF.')
  }
  check(Array.isArray(input.kits) && input.kits.length > 0 && input.kits.length <= 12, 'Cadastre entre um e doze kits.')
  const ids = new Set<string>()
  for (const kit of input.kits) {
    check(record(kit) && typeof kit.id === 'string' && /^catalogo-kit-[a-f0-9-]{36}$/.test(kit.id) && !ids.has(kit.id), 'ID de kit inválido ou repetido.')
    ids.add(kit.id)
    check(text(kit.nome, 100) && typeof kit.incluiCamisa === 'boolean' && number(kit.taxaServico, 0, 10000), 'Nome, camisa ou taxa do kit inválidos.')
    check(Math.abs(kit.taxaServico * 100 - Math.round(kit.taxaServico * 100)) < 0.00001, 'Use até duas casas decimais na taxa do kit.')
    check(Array.isArray(kit.tamanhos) && kit.tamanhos.length <= 15 && kit.tamanhos.every(s => text(s, 15) && s.trim()), 'Tamanhos de camisa inválidos.')
    check(Array.isArray(kit.cores) && kit.cores.length <= 15 && kit.cores.every(c => record(c) && text(c.nome, 50) && c.nome.trim() && typeof c.cor === 'string' && /^#[0-9a-f]{6}$/i.test(c.cor)), 'Cores de camisa inválidas.')
    check(new Set(kit.tamanhos).size === kit.tamanhos.length && new Set(kit.cores.map(c => c.nome.toLowerCase())).size === kit.cores.length && new Set(kit.cores.map(c => c.cor.toLowerCase())).size === kit.cores.length, 'Tamanhos e cores do kit não podem se repetir.')
    check(Array.isArray(kit.lotes) && kit.lotes.length > 0 && kit.lotes.length <= 20, 'Cada kit deve ter entre um e vinte lotes.')
    for (const lot of kit.lotes) {
      check(record(lot) && typeof lot.id === 'string' && /^catalogo-lote-[a-f0-9-]{36}$/.test(lot.id) && !ids.has(lot.id), 'ID de lote inválido ou repetido.')
      ids.add(lot.id)
      check(text(lot.nome, 100) && typeof lot.ativo === 'boolean' && number(lot.capacidade, 1, 2_147_483_647) && Number.isInteger(lot.capacidade), 'Nome, situação ou capacidade do lote inválidos.')
      for (const date of [lot.inicio, lot.fim]) check(date === null || (typeof date === 'string' && /^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/.test(date) && Number.isFinite(Date.parse(date))), 'Use datas de venda com fuso horário.')
      check(!lot.inicio || !lot.fim || Date.parse(String(lot.inicio)) < Date.parse(String(lot.fim)), 'O fim das vendas deve ser posterior ao início.')
      check(Array.isArray(lot.precos) && lot.precos.length > 0 && lot.precos.length <= CATEGORIES.length, 'Preços do lote inválidos.')
      const categories = new Set<string>()
      for (const price of lot.precos) {
        check(record(price) && CATEGORIES.includes(price.categoria as CatalogCategory) && !categories.has(String(price.categoria)), 'Categoria inválida ou repetida.')
        categories.add(String(price.categoria))
        check(number(price.valor, 0, 100000) && typeof price.ativo === 'boolean' && Math.abs(price.valor * 100 - Math.round(price.valor * 100)) < 0.00001, 'Preço inválido. Use reais com até duas casas decimais.')
        check(price.limiteVagas === null || (number(price.limiteVagas, 1, 2_147_483_647) && Number.isInteger(price.limiteVagas)), 'Informe um limite inteiro positivo para as vagas próprias da categoria.')
        check(price.grupoVagas === null || (typeof price.grupoVagas === 'string' && groupIds.has(price.grupoVagas)), 'Vincule a categoria a um grupo de vagas existente.')
        check(price.limiteVagas === null || price.grupoVagas === null, 'Escolha vagas próprias ou grupo compartilhado para a categoria.')
        if (publishing && price.ativo) check(price.valor > 0, 'O checkout atual exige preço maior que zero nas categorias ativas.')
      }
      if (publishing) check(lot.nome.trim() && (!lot.ativo || lot.precos.some(p => p.ativo)), 'Informe o nome e pelo menos um preço em cada lote ativo.')
    }
    if (publishing) check(kit.nome.trim() && (!kit.incluiCamisa || (kit.tamanhos.length > 0 && kit.cores.length > 0)), 'Informe o nome do kit e suas opções de camisa.')
  }
  if (publishing) {
    check(String(input.nome).trim() && input.slug && String(input.descricao).trim() && String(input.organizador).trim(), 'Para publicar, informe nome, endereço, descrição e organizador.')
    check(input.imagens.length > 0, 'Envie pelo menos uma imagem para publicar.')
    check(input.modalidade === 'VIRTUAL' || (input.local && input.data && input.hora), 'Corrida presencial exige local, data e horário.')
    check(input.kits.some(k => k.lotes.some((l: CatalogLot) => l.ativo)), 'Ative pelo menos um lote para publicar.')
  }
  return structuredClone(input) as CatalogConfig
}
export function resolveCatalogDistance(config: CatalogConfig, value: unknown): string {
  const d = config.distancia
  const parsed = value === undefined || value === null || value === '' ? null
    : Number(String(value).trim().replace(/\s*km$/i, '').replace(',', '.'))
  if (d.modo === 'FIXA') {
    check(parsed === null || parsed === d.fixaKm, 'A distância desta corrida é fixa.')
    return `${d.fixaKm}KM`
  }
  check(parsed !== null && km(parsed), 'Informe uma distância em KM válida, com até três casas decimais.')
  if (d.modo === 'LISTA' && d.opcoesKm.includes(parsed)) return `${parsed}KM`
  check(d.modo === 'LIVRE' || d.permitirOutra, 'Escolha uma das distâncias cadastradas.')
  check(parsed >= d.minimoKm && parsed <= d.maximoKm, `Informe uma distância entre ${d.minimoKm} e ${d.maximoKm} km.`)
  return `${parsed}KM`
}
export function distanceLabel(config: CatalogConfig) {
  const d = config.distancia
  return d.modo === 'FIXA' ? `${d.fixaKm} km` : d.modo === 'LISTA' ? `${d.opcoesKm.join(' / ')} km` : 'KM livre'
}

export function catalogLotName(kit: Pick<CatalogKit, 'nome'>, lot: Pick<CatalogLot, 'nome' | 'id'>) {
  return `${kit.nome} · ${lot.nome} · ${lot.id.slice(-8)}`
}
export type CatalogOccupancy = { lote: string; categoria: string; total: number }
export type CatalogQuotaAvailability = { loteId: string; categoria: CatalogCategory; limite: number | null; ocupadas: number; vagasDisponiveis: number | null; grupoVagas: string | null }
export function catalogQuotaAvailability(config: CatalogConfig, orders: CatalogOccupancy[]): CatalogQuotaAvailability[] {
  const counts = new Map(orders.map(order => [`${order.lote}\0${order.categoria}`, order.total]))
  const groupCounts = new Map<string, number>()
  for (const kit of config.kits) for (const lot of kit.lotes) for (const price of lot.precos) {
    if (price.grupoVagas) groupCounts.set(price.grupoVagas, (groupCounts.get(price.grupoVagas) ?? 0) + (counts.get(`${catalogLotName(kit, lot)}\0${price.categoria}`) ?? 0))
  }
  return config.kits.flatMap(kit => kit.lotes.flatMap(lot => lot.precos.map(price => {
    const ownCount = counts.get(`${catalogLotName(kit, lot)}\0${price.categoria}`) ?? 0
    const limit = price.grupoVagas ? config.gruposVagas.find(group => group.id === price.grupoVagas)?.capacidade ?? 0 : price.limiteVagas
    const used = price.grupoVagas ? groupCounts.get(price.grupoVagas) ?? 0 : ownCount
    return { loteId: lot.id, categoria: price.categoria, limite: limit, ocupadas: used,
      vagasDisponiveis: limit === null ? null : Math.max(0, limit - used), grupoVagas: price.grupoVagas }
  })))
}
