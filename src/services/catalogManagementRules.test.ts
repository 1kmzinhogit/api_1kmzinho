import test from 'node:test'
import assert from 'node:assert/strict'
import { confirmCatalogRemoval } from '../catalog/eventManagementRules.js'

test('exclusão exige o nome exato, incluindo letras maiúsculas e acentos', () => {
  assert.doesNotThrow(() => confirmCatalogRemoval('Corrida União', 'Corrida União'))
  assert.doesNotThrow(() => confirmCatalogRemoval('Corrida União', '  Corrida União  '))
  for (const wrong of ['', 'EXCLUIR', 'Corrida Uniao', 'corrida união', 'Outra corrida', null, undefined, true]) {
    assert.throws(() => confirmCatalogRemoval('Corrida União', wrong), /nome da corrida/)
  }
  assert.throws(() => confirmCatalogRemoval('', ''))
})

