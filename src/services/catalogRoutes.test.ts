import test from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';

// Never use the project's real credentials or contact its database in route tests.
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = 'postgresql://test:test@127.0.0.1:1/test';
process.env.DIRECT_URL = process.env.DATABASE_URL;
process.env.MP_ACCESS_TOKEN = 'TEST-catalog-routes';
process.env.ADMIN_SECRET_KEY = 'catalog-test-session-secret';
process.env.ADMIN_AUTH_ENABLED = 'true';
const { app } = await import('../app.js');
const { criarCookieSessaoAdmin } = await import('./adminAuthService.js');

test('todas as escritas do catálogo e upload exigem sessão administrativa', async () => {
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    for (const [method, path] of [
      ['GET', '/admin/catalogo/corridas'],
      ['POST', '/admin/catalogo/corridas'],
      ['PUT', '/admin/catalogo/corridas/11111111-1111-4111-8111-111111111111'],
      ['POST', '/admin/catalogo/corridas/11111111-1111-4111-8111-111111111111/publicar'],
      ['POST', '/admin/catalogo/corridas/11111111-1111-4111-8111-111111111111/despublicar'],
      ['DELETE', '/admin/catalogo/corridas/11111111-1111-4111-8111-111111111111'],
      ['POST', '/admin/catalogo/corridas/11111111-1111-4111-8111-111111111111/restaurar'],
      ['POST', '/admin/catalogo/midias'],
    ]) {
      const response = await fetch(`${origin}${path}`, { method, headers: { 'Content-Type': 'application/json' }, ...(method === 'GET' ? {} : { body: '{}' }) });
      assert.equal(response.status, 401, `${method} ${path}`);
    }
    const malformed = await fetch(`${origin}/admin/catalogo/midias`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{invalid-json' });
    assert.equal(malformed.status, 401, 'authenticate before parsing upload body');
    const publicRead = await fetch(`${origin}/catalogo/midias/invalid`);
    assert.equal(publicRead.status, 400, 'public read validates ID without requiring an admin session');
    const cookie = criarCookieSessaoAdmin().cookie.split(';')[0];
    for (const [method, path] of [['DELETE', '/admin/catalogo/corridas/invalid'], ['POST', '/admin/catalogo/corridas/invalid/restaurar']]) {
      const response = await fetch(`${origin}${path}`, { method, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: '{}' });
      assert.equal(response.status, 400, `${method} ${path} reaches the authorized handler without touching the database`);
      assert.match((await response.json()).erro, /Evento inválido/);
    }
  } finally { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
});
