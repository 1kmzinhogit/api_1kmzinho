import assert from 'node:assert/strict';
import { afterEach, mock, test } from 'node:test';
import type { Request } from 'express';
import { criarLembrancaOperador, lerLembrancaOperador } from './kitOperatorRemember.js';

process.env.ADMIN_SECRET_KEY = 'test-only-remember-secret';
const access = '11111111-1111-4111-8111-111111111111';
const data = { nomeCompleto: 'Operador Teste', cpf: '52998224725' };
const req = (cookie: string) => ({ headers: { cookie: cookie.split(';')[0] } }) as Request;
afterEach(() => mock.restoreAll());

test('lembra nome e CPF em cookie HttpOnly criptografado e separado por perfil', () => {
  const cookie = criarLembrancaOperador(data, access, 1);
  assert.deepEqual(lerLembrancaOperador(req(cookie), access, 1), data);
  assert.match(cookie, /HttpOnly/); assert.match(cookie, /Max-Age=2592000/);
  const encrypted = Buffer.from(cookie.split(';')[0]!.split('=')[1]!, 'base64url').toString('utf8');
  assert.equal(encrypted.includes(data.cpf), false); assert.equal(encrypted.includes(data.nomeCompleto), false);
  assert.equal(lerLembrancaOperador(req(cookie), '22222222-2222-4222-8222-222222222222', 1), null);
  const other = '22222222-2222-4222-8222-222222222222';
  assert.equal(lerLembrancaOperador(req(cookie.replace(access, other)), other, 1), null);
  assert.equal(lerLembrancaOperador(req(cookie), access, 2), null);
});

test('cookie adulterado ou expirado não preenche identidade', () => {
  let now = 1_800_000_000_000;
  mock.method(Date, 'now', () => now);
  const cookie = criarLembrancaOperador(data, access, 1);
  const header = cookie.split(';')[0]!;
  const index = header.indexOf('=') + 8;
  const corrupt = header.slice(0, index) + (header[index] === 'A' ? 'B' : 'A') + header.slice(index + 1);
  assert.equal(lerLembrancaOperador(req(corrupt), access, 1), null);
  now += 30 * 86400_000;
  assert.equal(lerLembrancaOperador(req(cookie), access, 1), null);
});
