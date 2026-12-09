import assert from 'node:assert/strict';
import { test } from 'node:test';
import { birthDateVariants, prepareApproximateName } from './participantSearchRules.js';

test('nome aceita partes, acentos, ordem diferente e erros de digitação', () => {
  for (const query of ['joao', 'silva joao', 'joao sliva', 'joao silv', 'joao silba']) {
    assert.equal(prepareApproximateName(query)('João da Silva'), true, query);
  }
  assert.equal(prepareApproximateName('Maria Souza')('Maria de Souza'), true);
  assert.equal(prepareApproximateName('Gulherme')('Guilherme Santos'), true);
  assert.equal(prepareApproximateName('joao souza')('João da Silva'), false);
  assert.equal(prepareApproximateName('ana')('Alice Santos'), false);
  for (const query of ['a', 'de do', 'a'.repeat(121)]) assert.throws(() => prepareApproximateName(query));
});

test('nascimento valida calendário e aceita os formatos armazenados', () => {
  assert.deepEqual(birthDateVariants('1990-05-23'), ['1990-05-23', '23/05/1990']);
  assert.deepEqual(birthDateVariants('2000-02-29'), ['2000-02-29', '29/02/2000']);
  for (const value of ['2023-02-29', '1990-13-01', '1990-04-31', '23/05/1990', '2100-01-01', '0001-01-01']) assert.throws(() => birthDateVariants(value));
});
