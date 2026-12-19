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

test('comparação otimizada preserva a distância original em nomes e erros variados', () => {
  function distanciaOriginal(a: string, b: string) {
    const matriz = Array.from({ length: a.length + 1 }, (_, i) => Array.from({ length: b.length + 1 }, (_, j) => i === 0 ? j : j === 0 ? i : 0));
    for (let i = 1; i <= a.length; i++) {
      for (let j = 1; j <= b.length; j++) {
        matriz[i][j] = Math.min(matriz[i - 1][j] + 1, matriz[i][j - 1] + 1, matriz[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
        if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) matriz[i][j] = Math.min(matriz[i][j], matriz[i - 2][j - 2] + 1);
      }
    }
    return matriz[a.length][b.length];
  }
  let estado = 123456;
  const aleatorio = (maximo: number) => {
    estado = (Math.imul(estado, 1664525) + 1013904223) >>> 0;
    return (estado >>> 8) % maximo;
  };
  const palavra = (tamanho: number) => Array.from({ length: tamanho }, () => 'abcd'[aleatorio(4)]).join('');
  for (let i = 0; i < 4000; i++) {
    const termo = palavra(3 + aleatorio(12));
    const posicao = aleatorio(termo.length - 1);
    const nomes = [
      palavra(1 + aleatorio(16)), termo,
      termo.slice(0, posicao) + termo[posicao + 1] + termo[posicao] + termo.slice(posicao + 2),
      termo.slice(0, posicao) + 'x' + termo.slice(posicao),
      termo.slice(0, posicao) + termo.slice(posicao + 1),
      'x' + termo.slice(1, -1) + 'y',
    ];
    const corresponde = prepareApproximateName(termo);
    const tolerancia = termo.length >= 8 ? 2 : termo.length >= 4 ? 1 : 0;
    for (const nome of nomes) {
      const esperado = nome.includes(termo) || distanciaOriginal(termo, nome) <= tolerancia;
      assert.equal(corresponde(nome), esperado, `${termo}: ${nome}`);
    }
  }
});
