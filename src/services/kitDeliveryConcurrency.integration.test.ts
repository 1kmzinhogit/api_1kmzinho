import assert from 'node:assert/strict';
import { test, mock } from 'node:test';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { PrismaClient, type Prisma } from '@prisma/client';

// Opt-in: nunca reutiliza DATABASE_URL nem permite banco remoto.
const databaseUrl = process.env.KIT_CONCURRENCY_DATABASE_URL;
const requests = Number(process.env.KIT_CONCURRENCY_REQUESTS ?? 200);
const transport = process.env.KIT_CONCURRENCY_TRANSPORT ?? 'http';

test('concorrência com PostgreSQL real isolado', { skip: !databaseUrl, timeout: 180_000 }, async t => {
  const url = new URL(databaseUrl!);
  assert.ok(['postgres:', 'postgresql:'].includes(url.protocol));
  assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname), 'Use PostgreSQL local descartável.');
  assert.ok(Number.isInteger(requests) && requests >= 2 && requests <= 2_000);
  assert.ok(['http', 'service'].includes(transport));
  const schema = `kits_concurrency_${randomUUID().replaceAll('-', '')}`;
  url.searchParams.set('schema', schema);
  // Mesmo limite de conexões usado pela API em produção.
  url.searchParams.set('connection_limit', '3');
  url.searchParams.set('pool_timeout', '20');
  process.env.DATABASE_URL = url.toString();
  process.env.DIRECT_URL = url.toString();
  process.env.NODE_ENV = 'test';
  process.env.MP_ACCESS_TOKEN = 'TEST-local-concurrency';
  process.env.ADMIN_SECRET_KEY = 'local-concurrency-session-only';
  process.env.ADMIN_AUTH_ENABLED = 'true';
  const prisma = new PrismaClient({ datasourceUrl: url.toString(), transactionOptions: { maxWait: 20_000 } });
  global.prismaGlobal = prisma;
  const { Payment, Preference } = await import('mercadopago');
  mock.method(Payment.prototype, 'get', async ({ id }: { id: string }) => {
    const pedido = await prisma.pedido.findUniqueOrThrow({ where: { idPagamento: String(id) } });
    return { id: Number(id), status: 'approved', external_reference: pedido.referenciaExterna!, transaction_amount: pedido.total, currency_id: 'BRL', collector_id: 456 };
  });
  mock.method(Preference.prototype, 'get', async () => ({ collector_id: 456 }));
  t.after(() => mock.restoreAll());
  let server: import('node:http').Server | undefined;

  try {
    await prisma.$executeRawUnsafe(`CREATE SCHEMA "${schema}"`);
    execFileSync(process.execPath, [
      fileURLToPath(new URL('../../node_modules/prisma/build/index.js', import.meta.url)),
      'db', 'push', '--skip-generate', '--schema', fileURLToPath(new URL('../../prisma/schema.prisma', import.meta.url)),
    ], { env: process.env, stdio: 'pipe', timeout: 60_000 });
    await prisma.$executeRaw`CREATE TABLE atendimentos_kits_teste (
      id UUID PRIMARY KEY, dados JSONB NOT NULL DEFAULT '{}'::jsonb, atualizado_em TIMESTAMP(3) NOT NULL
    )`;
    const auditMigration = readFileSync(fileURLToPath(new URL('../../prisma/migrations/20261215000000_identificacao_entrega_kits/migration.sql', import.meta.url)), 'utf8');
    for (const statement of auditMigration.replace(/^BEGIN;\s*/m, '').replace(/^COMMIT;\s*/m, '').split(';').filter(value => value.trim())) {
      await prisma.$executeRawUnsafe(statement);
    }
    const recipientMigration = readFileSync(fileURLToPath(new URL('../../prisma/migrations/20261215000002_recebedor_terceiro/migration.sql', import.meta.url)), 'utf8');
    for (const statement of recipientMigration.replace(/^BEGIN;\s*/m, '').replace(/^COMMIT;\s*/m, '').split(';').filter(value => value.trim())) {
      await prisma.$executeRawUnsafe(statement);
    }

    const { app } = await import('../app.js');
    const { criarCookieSessaoAdmin } = await import('./adminAuthService.js');
    const { participantesTesteKits } = await import('./kitDeliveryTestService.js');
    const { confirmarEntregaKit, EntregaKitError } = await import('./kitDeliveryService.js');
    const { alterarInscricaoAdmin } = await import('./orderManagementService.js');
    server = app.listen({ port: 0, host: '127.0.0.1', backlog: 2_048 });
    if (!server.listening) await new Promise<void>(resolve => server!.once('listening', resolve));
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const cookie = criarCookieSessaoAdmin().cookie.split(';')[0]!;
    const request = async (id: string, suffix: string, payload: Record<string, unknown>): Promise<{ status: number; body: Record<string, unknown> }> => {
      if (transport === 'service') {
        try {
          const result = suffix === 'kit'
            ? await confirmarEntregaKit(id, payload.esperadoAtualizadoEm, undefined, payload.recebedorTerceiro)
            : await alterarInscricaoAdmin(id, payload, suffix === 'repasse' ? 'transfer' : 'edit');
          return { status: 200, body: JSON.parse(JSON.stringify(result)) };
        } catch (error) {
          if (error instanceof EntregaKitError) return { status: error.status, body: { erro: error.message } };
          throw error;
        }
      }
      const response = await fetch(`${origin}/admin/pedidos/${id}/${suffix}`, {
        method: suffix === 'repasse' ? 'POST' : 'PATCH',
        headers: { Cookie: cookie, 'Content-Type': 'application/json' },
        body: JSON.stringify(payload), signal: AbortSignal.timeout(60_000),
      });
      return { status: response.status, body: await response.json() };
    };
    let registration = 0;
    const fixture = (): Prisma.PedidoCreateManyInput => {
      const id = randomUUID();
      return {
        id, referenciaExterna: id, idPreferencia: 'preferencia-local', idPagamento: String(100000 + registration + 1),
        status: 'APROVADO', cpf: '11144477735', contato: '00000000000',
        email: 'antigo@example.invalid', nomeEvento: schema, lote: 'Kit local',
        valorIngresso: 80, total: 85, nomeNaCamisa: 'TESTE', dataNascimento: '1995-01-01',
        corCamisa: 'Azul', nomePessoa: 'Participante local', numeroCamisa: 'M',
        codigoPedido: randomUUID(), numeroInscricao: ++registration,
        atualizadoEm: new Date(Date.now() - 60_000),
      };
    };
    const createOrder = () => prisma.pedido.create({ data: fixture() });
    const assertSingleWinner = (responses: { status: number }[]) => {
      assert.equal(responses.filter(result => result.status === 200).length, 1);
      assert.equal(responses.filter(result => result.status === 409).length, requests - 1);
    };
    const batch = async <T>(label: string, work: (index: number) => Promise<T>) => {
      const start = performance.now();
      const settled = await Promise.allSettled(Array.from({ length: requests }, (_, index) => work(index)));
      const failures = settled.filter(result => result.status === 'rejected');
      assert.equal(failures.length, 0, `Falhas de transporte: ${failures.length}; ${failures[0]?.reason?.cause ?? failures[0]?.reason ?? ''}`);
      const results = settled.map(result => (result as PromiseFulfilledResult<T>).value);
      t.diagnostic(`${label}: ${requests} solicitações, ${Math.round(performance.now() - start)} ms, pool=3, transporte=${transport}`);
      return results;
    };

    await t.test('mesma inscrição: uma entrega aceita, demais retornam conflito', async () => {
      const order = await createOrder();
      const results = await batch('mesma inscrição', () => request(order.id, 'kit', { esperadoAtualizadoEm: order.atualizadoEm.toISOString() }));
      assertSingleWinner(results);
      const stored = await prisma.pedido.findUniqueOrThrow({ where: { id: order.id } });
      assert.equal(stored.kitEntregueEm!.toISOString(), results.find(result => result.status === 200)!.body.kitEntregueEm);
      assert.equal(stored.status, 'APROVADO');
      const repeated = await request(order.id, 'kit', { esperadoAtualizadoEm: stored.atualizadoEm.toISOString() });
      assert.equal(repeated.status, 409);
      assert.equal((await prisma.pedido.findUniqueOrThrow({ where: { id: order.id } })).kitEntregueEm!.toISOString(), stored.kitEntregueEm!.toISOString());
    });

    await t.test('participantes distintos: todas as entregas são registradas', async () => {
      const orders = Array.from({ length: requests }, () => fixture());
      await prisma.pedido.createMany({ data: orders });
      const results = await batch('participantes distintos', index => request(orders[index]!.id!, 'kit', { esperadoAtualizadoEm: (orders[index]!.atualizadoEm as Date).toISOString() }));
      assert.equal(results.filter(result => result.status === 200).length, requests);
      assert.equal(await prisma.pedido.count({ where: { id: { in: orders.map(order => order.id!) }, kitEntregueEm: { not: null } } }), requests);
    });

    await t.test('entrega, edição e repasse disputam a mesma versão sem sobrescrever titular', async () => {
      const order = await createOrder();
      const version = order.atualizadoEm.toISOString();
      const operations = [
        { suffix: 'kit', payload: { esperadoAtualizadoEm: version } },
        { suffix: 'dados-kit', payload: { numeroCamisa: 'GG', nomeNaCamisa: 'NOVO', corCamisa: 'Verde', equipe: '', esperadoAtualizadoEm: version } },
        { suffix: 'repasse', payload: { nomePessoa: 'Novo titular', cpf: '52998224725', email: 'novo@example.invalid', dataNascimento: '1994-05-12', contato: '00000000000', codigoComprovante: order.codigoPedido, comprovanteConferido: true, esperadoAtualizadoEm: version } },
      ];
      const results = await batch('entrega/edição/repasse', async index => {
        const operation = operations[index % operations.length]!;
        return { ...await request(order.id, operation.suffix, operation.payload), suffix: operation.suffix };
      });
      assertSingleWinner(results);
      const winner = results.find(result => result.status === 200)!;
      const stored = await prisma.pedido.findUniqueOrThrow({ where: { id: order.id } });
      assert.equal(Boolean(stored.kitEntregueEm), winner.suffix === 'kit');
      assert.equal(stored.cpf, winner.suffix === 'repasse' ? '52998224725' : order.cpf);
      assert.equal(stored.numeroCamisa, winner.suffix === 'dados-kit' ? 'GG' : order.numeroCamisa);
      assert.equal(await prisma.atendimentoPedido.count({ where: { pedidoId: order.id } }), winner.suffix === 'kit' ? 0 : 1);
    });

    await t.test('repasse concluído invalida entrega da tela antiga', async () => {
      const order = await createOrder();
      const moved = await request(order.id, 'repasse', { nomePessoa: 'Novo titular', cpf: '52998224725', email: 'novo@example.invalid', dataNascimento: '1994-05-12', contato: '00000000000', codigoComprovante: order.codigoPedido, comprovanteConferido: true, esperadoAtualizadoEm: order.atualizadoEm.toISOString() });
      assert.equal(moved.status, 200);
      const results = await batch('telas antigas após repasse', () => request(order.id, 'kit', { esperadoAtualizadoEm: order.atualizadoEm.toISOString() }));
      assert.equal(results.filter(result => result.status === 409).length, requests);
      assert.equal((await prisma.pedido.findUniqueOrThrow({ where: { id: order.id } })).kitEntregueEm, null);
    });

    await t.test('evento fictício também aceita só uma entrega com bloqueio real do PostgreSQL', async () => {
      const order = participantesTesteKits.find(item => item.status === 'APROVADO')!;
      const { listarParticipantesTesteKits } = await import('./kitDeliveryTestService.js');
      const current = (await listarParticipantesTesteKits(order.cpf, 1, 20)).pedidos[0]!;
      const version = (current as { atualizadoEm?: string }).atualizadoEm ?? order.criadoEm.toISOString();
      const results = await batch('evento fictício', () => request(order.id, 'kit', { esperadoAtualizadoEm: version }));
      assertSingleWinner(results);
      assert.equal(await prisma.entregaKitTeste.count({ where: { id: order.id } }), 1);
    });
  } finally {
    if (server) await new Promise<void>((resolve, reject) => server!.close(error => error ? reject(error) : resolve()));
    // Só remove o schema aleatório criado acima, nunca tabelas da aplicação real.
    await prisma.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await prisma.$disconnect();
    delete global.prismaGlobal;
  }
});
