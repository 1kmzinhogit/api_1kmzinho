import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';

// Não carrega .env nem reutiliza serviços, volumes ou credenciais do usuário.
const root = fileURLToPath(new URL('..', import.meta.url));
const panel = resolve(process.env.FLOW_PANEL_DIST ?? '../painel/dist');
if (!existsSync(resolve(panel, 'index.html'))) throw new Error('Defina FLOW_PANEL_DIST com o build do painel a validar.');
const artifacts = resolve(process.env.FLOW_ARTIFACTS_DIR ?? '../artifacts');
const source = resolve(root, 'tests/payment-flow');
mkdirSync(artifacts, { recursive: true });
const prefix = `api1km-flow-${randomUUID().slice(0, 8)}`;
const network = `${prefix}-net`;
const containers = [];
let networkCreated = false;
const docker = (args, options = {}) => execFileSync('docker', args, { encoding: 'utf8', timeout: 60000,
  stdio: ['pipe', 'pipe', 'pipe'], maxBuffer: 8 * 1024 * 1024, ...options }).trim();
const logs = name => {
  const r = spawnSync('docker', ['logs', name], { encoding: 'utf8', timeout: 10000, windowsHide: true });
  return (r.stdout ?? '') + (r.stderr ?? '');
};
function create(suffix, alias, image, env, command, mounts = []) {
  const name = `${prefix}-${suffix}`;
  docker(['create', '--name', name, '--label', `api1km.payment-flow=${prefix}`, '--network', network, '--network-alias', alias,
    ...Object.entries(env).flatMap(([key, value]) => ['--env', `${key}=${value}`]),
    ...mounts.flatMap(([src, dst, readonly = true]) => ['--mount', `type=bind,src=${src},dst=${dst}${readonly ? ',readonly' : ''}`]), image, ...command]);
  containers.push(name);
  return name;
}
async function until(work, timeout = 20000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    try { if (work()) return; } catch {}
    await sleep(250);
  }
  throw new Error('Serviço de teste não ficou pronto.');
}
const local = {
  NODE_ENV: 'test', DATABASE_URL: 'postgresql://flow:flow@db:5432/flow_test?connection_limit=3&pool_timeout=20',
  DIRECT_URL: 'postgresql://flow:flow@db:5432/flow_test', MP_ACCESS_TOKEN: 'TEST-isolated-payment-flow',
  FLOW_PROVIDER_URL: 'http://provider:8081', NODE_OPTIONS: '--import=/app/flow/provider-loader.mjs',
  ADMIN_PASSWORD: 'flow-admin-password', ADMIN_SECRET_KEY: 'flow-admin-secret-only-for-isolated-tests', ADMIN_AUTH_ENABLED: 'true',
  FRONTEND_URL: 'http://panel:4173', ADMIN_FRONTEND_URL: 'http://panel:4173', API_PUBLIC_URL: 'http://app:3000',
  EMAIL_USER: 'organizador@example.invalid', EMAIL_PASSWORD: 'test-only', EMAIL_DESTINO: 'organizador@example.invalid',
  RELATORIO_LOTES_INTERVAL_MS: '0', WORKER_METRICS_INTERVAL_MS: '5000', PORT: '3000', PROCESS_ROLE: 'all',
  PAYMENT_RECHECK_INTERVAL_MS: '5000', PAYMENT_RECHECK_SCAN_INTERVAL_MS: '1000', PAYMENT_CHECK_CONCURRENCY: '2',
};
try {
  docker(['network', 'create', '--internal', '--label', `api1km.payment-flow=${prefix}`, network]); networkCreated = true;
  const db = create('db', 'db', 'postgres:16', { POSTGRES_USER: 'flow', POSTGRES_PASSWORD: 'flow', POSTGRES_DB: 'flow_test' }, []);
  docker(['start', db]);
  await until(() => docker(['exec', db, 'pg_isready', '-U', 'flow', '-d', 'flow_test']).includes('accepting connections'));
  docker(['run', '--rm', '--network', network, '--env', `DATABASE_URL=${local.DATABASE_URL}`, '--env', `DIRECT_URL=${local.DIRECT_URL}`,
    'api-1km-flow:app', 'npx', 'prisma', 'db', 'push', '--skip-generate']);
  // Estrutura legada confirmada por leitura de metadados em produção; db push não representa esses dois detalhes.
  docker(['exec', '-i', db, 'psql', '-U', 'flow', '-d', 'flow_test', '-v', 'ON_ERROR_STOP=1'], { input: `
    ALTER TABLE solicitacoes_reembolso ALTER COLUMN atualizado_em SET DEFAULT CURRENT_TIMESTAMP;
    CREATE UNIQUE INDEX solicitacoes_reembolso_pendente_id_pedido_key ON solicitacoes_reembolso(id_pedido) WHERE status='PENDENTE';
  ` });
  for (const migration of ['20261212000000_atendimentos_kits_teste', '20261213000000_acesso_entrega',
    '20261214000000_acessos_kits_evento', '20261215000000_identificacao_entrega_kits',
    '20261215000001_operador_fixo_perfil', '20261215000002_recebedor_terceiro']) {
    docker(['exec', '-i', db, 'psql', '-U', 'flow', '-d', 'flow_test', '-v', 'ON_ERROR_STOP=1'],
      { input: readFileSync(resolve(root, 'prisma/migrations', migration, 'migration.sql'), 'utf8') });
  }
  const providerEnv = { NODE_ENV: 'test', DATABASE_URL: local.DATABASE_URL };
  const provider = create('provider', 'provider', 'api-1km-flow:app', providerEnv, ['node', '/app/flow/provider.mjs'], [[source, '/app/flow']]);
  docker(['start', provider]);
  await until(() => docker(['exec', provider, 'node', '-e', "fetch('http://127.0.0.1:8081/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]) === '');
  const app = create('app', 'app', 'api-1km-flow:app', local, ['node', 'dist/server.js'], [[source, '/app/flow']]);
  docker(['start', app]);
  await until(() => docker(['exec', app, 'node', '-e', "fetch('http://127.0.0.1:3000/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]) === '', 30000);
  const ui = create('panel', 'panel', 'api-1km-flow:app', {}, ['node', '/app/flow/panel-server.mjs'], [[source, '/app/flow'], [panel, '/app/panel']]);
  docker(['start', ui]);
  const runner = create('browser', 'browser', 'api-1km-flow:browser', { FLOW_ONLY_SCENARIOS: process.env.FLOW_ONLY_SCENARIOS ?? '' },
    ['node', 'browser.mjs'], [[artifacts, '/artifacts', false]]);
  docker(['start', runner]);
  const emitted = new Set();
  await until(() => {
    const currentLogs = logs(runner);
    for (const line of currentLogs.split(/\r?\n/).filter(line => line.startsWith('{'))) {
      if (!emitted.has(line)) { console.log(line); emitted.add(line); }
    }
    return docker(['inspect', '--format', '{{.State.Running}}', runner]) === 'false';
  }, 420000);
  const code = Number(docker(['inspect', '--format', '{{.State.ExitCode}}', runner]));
  writeFileSync(resolve(artifacts, 'environment.json'), JSON.stringify({
    apiRevision: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim(),
    appImage: docker(['image', 'inspect', '--format', '{{.Id}}', 'api-1km-flow:app']),
    browserExitCode: code, networkInternal: true, syntheticCredentials: true,
    testRecheckIntervalMs: Number(local.PAYMENT_RECHECK_INTERVAL_MS),
    testScanIntervalMs: Number(local.PAYMENT_RECHECK_SCAN_INTERVAL_MS),
  }, null, 2));
  console.log(JSON.stringify({ artifacts, browserExitCode: code }));
  process.exitCode = code;
} catch (error) {
  console.error('Falha no ambiente isolado:', error.message);
  process.exitCode = 1;
} finally {
  for (const name of containers) {
    try { writeFileSync(resolve(artifacts, `${name.split(prefix + '-')[1]}.log`), logs(name)); } catch {}
  }
  for (const name of [...containers].reverse()) {
    try {
      if (docker(['inspect', '--format', '{{index .Config.Labels "api1km.payment-flow"}}', name]) === prefix) docker(['rm', '-f', '-v', name]);
    } catch {}
  }
  if (networkCreated) { try { docker(['network', 'rm', network]); } catch {} }
}
