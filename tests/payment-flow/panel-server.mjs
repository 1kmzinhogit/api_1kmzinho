import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve, extname } from 'node:path';

const root = '/app/panel';
const mime = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2' };
http.createServer(async (req, res) => {
  if (req.url.startsWith('/api/')) {
    const proxy = http.request({ hostname: 'app', port: 3000, path: req.url.slice(4), method: req.method,
      headers: { ...req.headers, host: 'app:3000' } }, response => {
      res.writeHead(response.statusCode, response.headers); response.pipe(res);
    });
    proxy.on('error', () => { res.writeHead(502); res.end(); });
    req.pipe(proxy);
    return;
  }
  const path = resolve(root, '.' + decodeURIComponent(req.url.split('?')[0]));
  if (!path.startsWith(root + '/') && path !== root) { res.writeHead(400); res.end(); return; }
  try {
    const data = await readFile(path);
    res.writeHead(200, { 'Content-Type': mime[extname(path)] ?? 'application/octet-stream' }); res.end(data);
  } catch {
    res.writeHead(200, { 'Content-Type': 'text/html' }); res.end(await readFile(root + '/index.html'));
  }
}).listen(4173, '0.0.0.0', () => console.info('Painel de teste pronto.'));
