import test from 'node:test'
import assert from 'node:assert/strict'
import { confirmCatalogRemoval } from '../catalog/eventManagementRules.js'
import { catalogPriceUpsert } from './catalogService.js'

test('publicação mantém cotas no catálogo e grava apenas campos de preço no Prisma', () => {
  for (const grupoVagas of [null, 'grupo-1']) {
    const price = { categoria: 'FEMININO' as const, ativo: true, valor: 45, grupoVagas, limiteVagas: grupoVagas ? null : 103 }
    assert.deepEqual(catalogPriceUpsert('lote-1', price), {
      where: { configLote_categoria: { idConfigLote: 'lote-1', categoria: 'FEMININO' } },
      create: { idConfigLote: 'lote-1', categoria: 'FEMININO', valor: 45, ativo: true },
      update: { valor: 45, ativo: true },
    })
  }
})

test('exclusão exige o nome exato, incluindo letras maiúsculas e acentos', () => {
  assert.doesNotThrow(() => confirmCatalogRemoval('Corrida União', 'Corrida União'))
  assert.doesNotThrow(() => confirmCatalogRemoval('Corrida União', '  Corrida União  '))
  for (const wrong of ['', 'EXCLUIR', 'Corrida Uniao', 'corrida união', 'Outra corrida', null, undefined, true]) {
    assert.throws(() => confirmCatalogRemoval('Corrida União', wrong), /nome da corrida/)
  }
  assert.throws(() => confirmCatalogRemoval('', ''))
})
