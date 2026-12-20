import http from 'node:http';
import { randomUUID } from 'node:crypto';
import pg from 'pg';

const url = new URL(process.env.DATABASE_URL);
if (process.env.NODE_ENV !== 'test' || url.hostname !== 'db' || url.pathname !== '/flow_test') throw new Error('Banco descartável obrigatório.');
const db = new pg.Pool({ connectionString: url.toString(), max: 2 });
const payments = new Map();
const scenarios = new Map();
const mail = [];
const calls = { refunds: 0, paymentReads: 0 };
let sequence = 10000;
const event = 'E2E Corrida Virtual';
await db.query(`INSERT INTO config_lotes(id,nome_evento,lote,capacidade,ativo,virada_por_data,virada_por_capacidade)
  VALUES ('flow-kit',$1,'Kit E2E',1000,true,false,true) ON CONFLICT DO NOTHING`, [event]);

function payment(scenario, status = 'pending') {
  const value = { id: ++sequence, external_reference: scenario.id, status, status_detail: status === 'cancelled' ? 'expired' : status,
    transaction_amount: 85, currency_id: 'BRL', collector_id: 456, date_created: new Date().toISOString() };
  if (status === 'approved') value.date_approved = new Date().toISOString();
  payments.set(String(value.id), value);
  return value;
}
async function body(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  return chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {};
}
async function state(scenario) {
  const order = (await db.query('SELECT id,status,id_pagamento,numero_inscricao,aprovado_em,kit_entregue_em,comprovante_enviado_em,atualizado_em,pagamento_verificado_em,resultado_verificacao_pagamento FROM pedidos WHERE id=$1', [scenario.id])).rows[0];
  const jobs = (await db.query('SELECT tipo,tentativas,suspenso_em FROM fila_pagamentos WHERE recurso=$1', [scenario.id])).rows;
  const audits = Number((await db.query('SELECT count(*) FROM aprovacoes_entrega_kits WHERE pedido_id=$1', [scenario.id])).rows[0].count);
  return { ...scenario, order, jobs, audits, receipts: mail.filter(m => m.to === scenario.email).length, calls };
}
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://provider:8081');
  const parts = url.pathname.split('/').filter(Boolean);
  const send = (value, status = 200) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(value)); };
  try {
    if (url.pathname === '/health') return send({ ok: true });
    if (url.pathname === '/scenarios' && req.method === 'POST') {
      const input = await body(req);
      if (!/^[a-z-]+$/.test(input.slug) || scenarios.has(input.slug)) return send({ erro: 'Cenário inválido ou repetido.' }, 400);
      const scenario = { slug: input.slug, id: randomUUID(), name: input.name, event, email: `${input.slug}@example.invalid`, cpf: '90000000175' };
      const initial = payment(scenario, input.status ?? 'pending');
      scenario.paymentId = String(initial.id);
      await db.query(`INSERT INTO pedidos (id,status,referencia_externa,id_preferencia,cpf,contato,email,nome_evento,lote,
        valor_ingresso,total,nome_na_camisa,data_nascimento,cor_camisa,nome_pessoa,numero_camisa,codigo_pedido,criado_em,atualizado_em)
        VALUES ($1,'PENDENTE',$1,$2,$3,'00000000000',$4,$5,'Kit E2E',80,85,'TESTE','1995-01-01','Azul',$6,'M',$7,NOW(),NOW())`,
      [scenario.id, `pref-${scenario.id}`, scenario.cpf, scenario.email, event, scenario.name, input.slug.toUpperCase()]);
      scenarios.set(input.slug, scenario);
      return send(await state(scenario));
    }
    if (parts[0] === 'scenarios') {
      const scenario = scenarios.get(parts[1]);
      if (!scenario) return send({ erro: 'Cenário não encontrado.' }, 404);
      if (parts[2] === 'payment' && req.method === 'POST') {
        const input = await body(req);
        const current = input.newAttempt ? payment(scenario) : payments.get(String(input.id ?? scenario.paymentId));
        current.status = input.status;
        current.status_detail = input.status === 'cancelled' ? 'expired' : input.status;
        if (typeof input.unavailable === 'boolean') current.unavailable = input.unavailable;
        if (input.status === 'approved') current.date_approved ??= new Date().toISOString();
        if (input.status === 'refunded') {
          current.transaction_amount_refunded = 85;
          current.refunds = [{ id: ++sequence, status: 'approved', amount: 85, date_created: new Date().toISOString() }];
        }
        if (input.newAttempt) scenario.paymentId = String(current.id);
        return send({ ...await state(scenario), changedPaymentId: String(current.id) });
      }
      if (parts[2] === 'age-verification' && req.method === 'POST') {
        await db.query("UPDATE pedidos SET pagamento_verificado_em=NOW()-INTERVAL '25 hours' WHERE id=$1", [scenario.id]);
      }
      return send(await state(scenario));
    }
    if (parts[0] === 'payments' && parts[1]) {
      calls.paymentReads++;
      if (payments.get(parts[1])?.unavailable) return send({ status: 503, message: 'Provedor fictício temporariamente indisponível.' }, 503);
      return payments.has(parts[1]) ? send(payments.get(parts[1])) : send({ status: 404, message: 'Not found' }, 404);
    }
    if (url.pathname === '/payments-search') {
      const values = [...payments.values()].filter(p => p.external_reference === url.searchParams.get('external_reference'));
      const offset = Number(url.searchParams.get('offset') ?? 0);
      const limit = Number(url.searchParams.get('limit') ?? 100);
      return send({ results: values.slice(offset, offset + limit), paging: { total: values.length } });
    }
    if (url.pathname === '/orders-search') {
      if (Number(url.searchParams.get('limit')) > 50) return send({ status: 400, error: 'bad_request', message: 'Limit cannot be greater than 50 for searches.' }, 400);
      return send({ elements: [], total: 0 });
    }
    if (parts[0] === 'preferences') return send({ collector_id: 456 });
    if (parts[0] === 'refunds' && req.method === 'POST') {
      const value = payments.get(parts[1]);
      if (!value) return send({ status: 404, message: 'Not found' }, 404);
      const input = await body(req);
      const refund = { id: ++sequence, status: 'approved', amount: input.amount ?? value.transaction_amount, date_created: new Date().toISOString() };
      calls.refunds++;
      value.status = 'refunded'; value.refunds = [refund]; value.transaction_amount_refunded = refund.amount;
      return send(refund);
    }
    if (url.pathname === '/mail' && req.method === 'POST') { mail.push(await body(req)); return send({ accepted: true }); }
    return send({ erro: 'Rota fictícia não implementada.' }, 404);
  } catch (error) { console.error(error.message); return send({ erro: error.message }, 500); }
});
server.listen(8081, '0.0.0.0', () => console.info('Provedor e SMTP fictícios prontos.'));
