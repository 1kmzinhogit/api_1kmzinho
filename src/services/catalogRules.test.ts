import test from 'node:test'
import assert from 'node:assert/strict'
import { publicationState, newCatalogConfig, newCatalogLot, resolveCatalogDistance, validateCatalogConfig, catalogQuotaAvailability, catalogLotName } from '../catalog/catalogRules.js'

test('exibição opcional preserva cadastros antigos e rejeita valores inválidos', () => {
  const config = ready()
  assert.deepEqual(validateCatalogConfig(config, true), config)
  config.exibicao = { cupom: false, inscricao: true, distanciaTopo: false, vagas: false }
  assert.deepEqual(validateCatalogConfig(config, true).exibicao, config.exibicao)
  for (const exibicao of [{ cupom: 'false' }, { desconhecido: true }, null, []]) {
    assert.throws(() => validateCatalogConfig({ ...config, exibicao }), /exibição/)
  }
})

test('agendamento permite início sem fim e fecha exatamente no horário configurado', () => {
  const config = ready()
  const start = Date.parse('2027-01-10T12:00:00.000Z')
  assert.equal(publicationState(config, start), 'Publicada')
  config.publicarEm = new Date(start).toISOString()
  assert.equal(publicationState(config, start - 1), 'Agendada')
  assert.equal(publicationState(config, start), 'Publicada')
  config.encerrarEm = new Date(start + 60000).toISOString()
  assert.equal(publicationState(config, start + 59999), 'Publicada')
  assert.equal(publicationState(config, start + 60000), 'Encerrada')
  assert.doesNotThrow(() => validateCatalogConfig(config, true))
  config.encerrarEm = config.publicarEm
  assert.throws(() => validateCatalogConfig(config), /posterior/)
  config.publicarEm = 'horário inválido'
  assert.throws(() => validateCatalogConfig(config), /Horário/)
})

function ready() {
  const config = newCatalogConfig()
  Object.assign(config, { nome: 'Nova corrida teste', slug: 'nova-corrida-teste', descricao: 'Descrição', organizador: 'Equipe', local: 'Praça', data: '2027-03-10', hora: '07:00' })
  config.imagens = [{ arquivo: { id: '11111111-1111-4111-8111-111111111111', url: 'https://example.test/catalogo/midias/11111111-1111-4111-8111-111111111111', nome: 'teste.webp', mime: 'image/webp', bytes: 1024, originalBytes: 2048 }, ajuste: 'cover', alt: 'Banner' }]
  return config
}
test('rascunho incompleto é válido; publicação exige conteúdo', () => {
  assert.doesNotThrow(() => validateCatalogConfig(newCatalogConfig()))
  assert.throws(() => validateCatalogConfig(newCatalogConfig(), true), /publicar/)
  assert.doesNotThrow(() => validateCatalogConfig(ready(), true))
})
test('KM fixo impede override e aceita confirmação da mesma distância', () => {
  const config = ready()
  assert.equal(resolveCatalogDistance(config, undefined), '5KM')
  assert.equal(resolveCatalogDistance(config, '5 km'), '5KM')
  assert.throws(() => resolveCatalogDistance(config, 10), /fixa/)
})
test('lista permite somente percursos cadastrados', () => {
  const config = ready(); config.distancia.modo = 'LISTA'
  assert.equal(resolveCatalogDistance(config, 3), '3KM')
  assert.throws(() => resolveCatalogDistance(config, 7), /cadastradas/)
  assert.throws(() => resolveCatalogDistance(config, ''), /válida/)
})
test('outro percurso respeita limites e precisão', () => {
  const config = ready(); Object.assign(config.distancia, { modo: 'LISTA', permitirOutra: true, minimoKm: 2, maximoKm: 20 })
  assert.equal(resolveCatalogDistance(config, '3,125 km'), '3.125KM')
  for (const invalid of [0, -1, 1.999, 20.001, 3.1234, 'abc', NaN, Infinity]) assert.throws(() => resolveCatalogDistance(config, invalid))
})
test('distância livre exige número dentro dos limites', () => {
  const config = ready(); config.distancia.modo = 'LIVRE'
  assert.equal(resolveCatalogDistance(config, '42,195'), '42.195KM')
  assert.throws(() => resolveCatalogDistance(config, 1001), /entre/)
})
test('cadastro bloqueia distâncias duplicadas, zero ou precisão excessiva', () => {
  for (const options of [[5, 5], [0], [3.1234]]) {
    const config = ready(); config.distancia.opcoesKm = options
    assert.throws(() => validateCatalogConfig(config), /opções de KM/)
  }
})
test('IDs de lotes são únicos e não aceitam namespace das corridas fixas', () => {
  const config = ready(); config.kits[0]!.lotes[0]!.id = 'km-solidario-2026-lote-unico'
  assert.throws(() => validateCatalogConfig(config), /ID de lote/)
  const duplicate = ready(); duplicate.kits[0]!.lotes.push(structuredClone(duplicate.kits[0]!.lotes[0]!))
  assert.throws(() => validateCatalogConfig(duplicate), /repetido/)
})
test('lotação usa inteiro compatível com o banco; fim das vendas supera início', () => {
  const config = ready(); config.kits[0]!.lotes[0]!.capacidade = 2_147_483_648
  assert.throws(() => validateCatalogConfig(config), /capacidade/)
  config.kits[0]!.lotes[0]!.capacidade = 100
  Object.assign(config.kits[0]!.lotes[0]!, { inicio: '2027-01-02T00:00:00Z', fim: '2027-01-01T00:00:00Z' })
  assert.throws(() => validateCatalogConfig(config), /posterior/)
})
test('preço zero não publica; taxa negativa e categoria repetida são rejeitadas', () => {
  const config = ready(); config.kits[0]!.lotes[0]!.precos[0]!.valor = 0
  assert.throws(() => validateCatalogConfig(config, true), /maior que zero/)
  config.kits[0]!.taxaServico = -1
  assert.throws(() => validateCatalogConfig(config), /taxa/)
  const duplicate = ready(); duplicate.kits[0]!.lotes[0]!.precos[1]!.categoria = 'MASCULINO'
  assert.throws(() => validateCatalogConfig(duplicate), /repetida/)
})
test('PDF não pode ocupar lugar de imagem e arquivos são limitados', () => {
  const config = ready(); config.imagens[0]!.arquivo.mime = 'application/pdf'
  assert.throws(() => validateCatalogConfig(config), /imagens/)
  config.imagens[0]!.arquivo.mime = 'image/webp'; config.imagens[0]!.arquivo.bytes = 6 * 1024 * 1024
  assert.throws(() => validateCatalogConfig(config), /Tamanho/)
})
test('virtual dispensa local, data e horário, mas kit com camisa exige opções', () => {
  const config = ready(); Object.assign(config, { modalidade: 'VIRTUAL', local: '', data: '', hora: '' })
  assert.doesNotThrow(() => validateCatalogConfig(config, true))
  config.kits[0]!.incluiCamisa = true; config.kits[0]!.cores = []
  assert.throws(() => validateCatalogConfig(config, true), /camisa/)
})
test('contrato validado é cópia independente do formulário', () => {
  const config = ready(); const copy = validateCatalogConfig(config, true)
  copy.nome = 'Outra corrida'
  assert.equal(config.nome, 'Nova corrida teste')
})
test('limites próprios mantêm ocupação independente por categoria e lote', () => {
  const config = ready(), kit = config.kits[0]!, lot = kit.lotes[0]!
  lot.precos[0]!.limiteVagas = 40; lot.precos[1]!.limiteVagas = 60
  const quotas = catalogQuotaAvailability(config, [{ lote: catalogLotName(kit, lot), categoria: 'MASCULINO', total: 39 }, { lote: catalogLotName(kit, lot), categoria: 'FEMININO', total: 20 }])
  assert.equal(quotas.find(q => q.categoria === 'MASCULINO')!.vagasDisponiveis, 1)
  assert.equal(quotas.find(q => q.categoria === 'FEMININO')!.vagasDisponiveis, 40)
  assert.equal(quotas.find(q => q.categoria === 'PCD')!.vagasDisponiveis, null)
})
test('categorias em lotes diferentes consomem o mesmo grupo, sem somar vagas de outra categoria', () => {
  const config = ready(), kit = config.kits[0]!, first = kit.lotes[0]!, second = newCatalogLot()
  kit.lotes.push(second)
  const groupId = `catalogo-grupo-${crypto.randomUUID()}`
  config.gruposVagas = [{ id: groupId, nome: 'Grupo inclusivo', capacidade: 30 }]
  first.precos[0]!.grupoVagas = groupId; second.precos[1]!.grupoVagas = groupId
  const quotas = catalogQuotaAvailability(config, [
    { lote: catalogLotName(kit, first), categoria: 'MASCULINO', total: 10 },
    { lote: catalogLotName(kit, second), categoria: 'FEMININO', total: 19 },
    { lote: catalogLotName(kit, first), categoria: 'FEMININO', total: 50 },
  ])
  assert.equal(quotas.find(q => q.loteId === first.id && q.categoria === 'MASCULINO')!.vagasDisponiveis, 1)
  assert.equal(quotas.find(q => q.loteId === second.id && q.categoria === 'FEMININO')!.vagasDisponiveis, 1)
})
test('grupo inexistente, limite fracionário e dupla regra são rejeitados', () => {
  const config = ready(), price = config.kits[0]!.lotes[0]!.precos[0]!
  price.grupoVagas = `catalogo-grupo-${crypto.randomUUID()}`
  assert.throws(() => validateCatalogConfig(config), /existente/)
  config.gruposVagas = [{ id: price.grupoVagas, nome: 'Grupo', capacidade: 10 }]
  price.limiteVagas = 5
  assert.throws(() => validateCatalogConfig(config), /próprias ou grupo/)
  price.grupoVagas = null; price.limiteVagas = 1.5
  assert.throws(() => validateCatalogConfig(config), /inteiro positivo/)
})
test('carrossel aceita três fotos; observações e PDFs possuem limites', () => {
  const config = ready()
  config.imagens = Array.from({ length: 3 }, () => structuredClone(config.imagens[0]!))
  config.observacoes = 'Trazer documento com foto.'
  config.documentos = [{ titulo: 'Regulamento', arquivo: { ...config.imagens[0]!.arquivo, mime: 'application/pdf', nome: 'regulamento.pdf' } }]
  assert.doesNotThrow(() => validateCatalogConfig(config, true))
  config.imagens.push(structuredClone(config.imagens[0]!))
  assert.throws(() => validateCatalogConfig(config), /três imagens/)
  config.imagens.pop(); config.observacoes = 'x'.repeat(2001)
  assert.throws(() => validateCatalogConfig(config), /observacoes/)
  config.observacoes = ''; config.documentos = Array.from({ length: 6 }, () => structuredClone(config.documentos[0]!))
  assert.throws(() => validateCatalogConfig(config), /cinco documentos/)
})
