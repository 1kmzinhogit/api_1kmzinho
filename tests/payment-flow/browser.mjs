import assert from 'node:assert/strict';
import { writeFile, mkdir } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { chromium } from 'playwright';

const panel = 'http://panel:4173';
const provider = 'http://provider:8081';
const report = { scenarios: [], findings: [], browserErrors: [], startedAt: new Date().toISOString() };
await mkdir('/artifacts', { recursive: true });
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
const context = await browser.newContext({ viewport: { width: 1440, height: 1050 }, timezoneId: 'America/Sao_Paulo' });
const page = await context.newPage();
page.on('pageerror', error => report.browserErrors.push(error.message));
await context.route('**/*', route => new URL(route.request().url()).origin === panel ? route.continue() : route.abort());

async function fixture(path, data) {
  const r = await fetch(provider + path, { method: data === undefined ? 'GET' : 'POST',
    headers: { 'Content-Type': 'application/json' }, body: data === undefined ? undefined : JSON.stringify(data) });
  const value = await r.json();
  assert.equal(r.ok, true, JSON.stringify(value));
  return value;
}
async function api(path, method = 'GET', data) {
  const r = await context.request.fetch(panel + '/api' + path, { method, data });
  return { status: r.status(), body: r.headers()['content-type']?.includes('application/json') ? await r.json() : await r.text() };
}
async function until(condition, timeout = 20000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    const result = await condition();
    if (result) return result;
    await sleep(250);
  }
  throw new Error(`Estado esperado não apareceu em ${timeout} ms.`);
}
const state = s => fixture(`/scenarios/${s.slug}`);
const webhook = async id => {
  const result = await api('/webhooks/mercadopago', 'POST', { type: 'payment', data: { id } });
  assert.equal(result.status, 200);
};
async function waitStatus(s, status, timeout) {
  return until(async () => { const v = await state(s); return v.order.status === status ? v : false; }, timeout);
}
async function approved(slug, name) {
  const s = await fixture('/scenarios', { slug, name, status: 'approved' });
  await webhook(s.paymentId);
  await waitStatus(s, 'APROVADO');
  await until(async () => (await state(s)).receipts === 1);
  return s;
}
async function search(s) {
  await page.goto(panel + '/entrega-kits');
  await page.locator('#kit-search-type').selectOption('email');
  await page.locator('#kit-search-value').fill(s.email);
  await page.getByRole('button', { name: 'Pesquisar', exact: true }).click();
  const card = page.locator('article.kit-delivery-card').filter({ has: page.getByRole('heading', { name: s.name, exact: true }) });
  await card.waitFor({ state: 'visible', timeout: 15000 });
  return card;
}
async function photo(name) { await page.screenshot({ path: `/artifacts/${name}.png`, fullPage: true }); }
async function scenario(name, work) {
  if (process.env.FLOW_ONLY_SCENARIOS && !name.includes(process.env.FLOW_ONLY_SCENARIOS)) return;
  const start = Date.now();
  try {
    const details = await work();
    const result = { name, status: details?.limitation ? 'LIMITACAO' : 'PASSOU', milliseconds: Date.now() - start, ...details };
    report.scenarios.push(result);
    console.log(JSON.stringify(result));
  } catch (error) {
    report.scenarios.push({ name, status: 'FALHOU', milliseconds: Date.now() - start, error: error.message });
    await photo(`falha-${report.scenarios.length}`).catch(() => {});
    console.error(JSON.stringify(report.scenarios.at(-1)));
  }
}

try {
  await page.goto(panel + '/login');
  await page.getByLabel('Senha de acesso', { exact: true }).fill('flow-admin-password');
  await page.getByRole('button', { name: /Entrar/ }).click();
  await page.waitForURL(url => url.pathname !== '/login', { timeout: 15000 });

  await scenario('Pagamento aprovado, duplicatas, evento atrasado e atualização automática do painel', async () => {
    const s = await fixture('/scenarios', { slug: 'aprovacao', name: 'Pessoa Teste Aprovacao' });
    const card = await search(s);
    await card.getByText('PAGAMENTO PENDENTE', { exact: true }).waitFor();
    assert.equal((await api(`/admin/pedidos/${s.id}/kit`, 'PATCH', { esperadoAtualizadoEm: s.order.atualizado_em })).status, 409);
    await fixture(`/scenarios/${s.slug}/payment`, { status: 'approved' });
    const start = Date.now();
    await Promise.all(Array.from({ length: 4 }, () => webhook(s.paymentId)));
    const approvedState = await waitStatus(s, 'APROVADO');
    const backendLatency = Date.now() - start;
    await card.getByText('PRONTO PARA ENTREGA', { exact: true }).waitFor({ timeout: 20000 });
    const latency = Date.now() - start;
    assert.ok(latency < 8000, `O painel demorou ${latency} ms para refletir a aprovação.`);
    const before = await waitStatus(s, 'APROVADO');
    assert.ok(before.order.numero_inscricao);
    assert.equal(before.order.numero_inscricao, approvedState.order.numero_inscricao);
    await until(async () => (await state(s)).receipts === 1);
    const pdf = await context.request.get(panel + `/api/admin/pedidos/${s.id}/comprovante`);
    assert.equal(pdf.status(), 200);
    const pdfBytes = await pdf.body();
    assert.equal(pdfBytes.subarray(0, 4).toString(), '%PDF');
    await writeFile('/artifacts/comprovante-teste.pdf', pdfBytes);
    await fixture(`/scenarios/${s.slug}/payment`, { status: 'pending' });
    await webhook(s.paymentId);
    await until(async () => !(await state(s)).jobs.some(j => j.tipo === 'PAGAMENTO'));
    const after = await state(s);
    assert.equal(after.order.status, 'APROVADO');
    assert.equal(after.order.numero_inscricao, before.order.numero_inscricao);
    assert.equal(after.order.aprovado_em, before.order.aprovado_em);
    assert.equal(after.receipts, 1);
    await fixture(`/scenarios/${s.slug}/payment`, { status: 'approved' });
    await photo('01-aprovado-duplicado-atrasado');
    if (latency > 10000 && backendLatency < latency / 2) {
      report.findings.push({ code: 'POLLING_PENDENTE_15S', severity: 'media',
        detail: `A API aprovou em ${backendLatency} ms, mas a tela com pagamento pendente levou ${latency} ms para refletir a aprovação. A regra do painel consulta resultados sem aprovado disponível a cada 15 segundos.` });
    }
    return { backendConfirmationMs: backendLatency, automaticPanelUpdateMs: latency, receipts: after.receipts, pdfBytes: pdfBytes.length };
  });

  await scenario('Pix expirado bloqueia kit e não aparece como reembolso', async () => {
    const s = await fixture('/scenarios', { slug: 'pix-expirado', name: 'Pessoa Teste Pix Expirado' });
    await fixture(`/scenarios/${s.slug}/payment`, { status: 'cancelled' });
    await webhook(s.paymentId);
    await waitStatus(s, 'CANCELADO');
    const card = await search(s);
    await card.getByText('PAGAMENTO CANCELADO', { exact: true }).waitFor();
    await card.getByText('Reembolso não confirmado nos registros. Cancelamento não comprova devolução.', { exact: true }).waitFor();
    assert.equal(await card.getByRole('button', { name: 'Aprovar entrega', exact: true }).count(), 0);
    assert.equal((await api(`/admin/pedidos/${s.id}/kit`, 'PATCH', {})).status, 409);
    await photo('02-pix-expirado-sem-reembolso');
  });

  await scenario('Pix antigo expirado não desfaz aprovação de outra tentativa', async () => {
    const s = await fixture('/scenarios', { slug: 'tentativas', name: 'Pessoa Teste Tentativas' });
    await fixture(`/scenarios/${s.slug}/payment`, { status: 'cancelled' });
    await webhook(s.paymentId);
    await waitStatus(s, 'CANCELADO');
    const next = await fixture(`/scenarios/${s.slug}/payment`, { status: 'approved', newAttempt: true });
    await webhook(next.changedPaymentId);
    await waitStatus(s, 'APROVADO');
    await webhook(s.paymentId); await webhook(s.paymentId);
    await until(async () => !(await state(s)).jobs.some(j => j.tipo === 'PAGAMENTO'));
    const stored = await state(s);
    assert.equal(stored.order.status, 'APROVADO');
    assert.equal(stored.order.id_pagamento, next.changedPaymentId);
    const card = await search(s);
    await card.getByText('PRONTO PARA ENTREGA', { exact: true }).waitFor();
    await photo('03-outra-tentativa-aprovada');
  });

  await scenario('Pagamento aprovado sem webhook é recuperado automaticamente', async () => {
    const s = await fixture('/scenarios', { slug: 'sem-webhook', name: 'Pessoa Teste Sem Webhook' });
    const card = await search(s);
    await fixture(`/scenarios/${s.slug}/payment`, { status: 'approved' });
    const start = Date.now();
    await waitStatus(s, 'APROVADO', 50000);
    await card.getByText('PRONTO PARA ENTREGA', { exact: true }).waitFor({ timeout: 15000 });
    await photo('04-recuperacao-sem-webhook');
    return { recoveryMs: Date.now() - start };
  });

  await scenario('Reembolso solicitado, persistido e exibido no painel bloqueia entrega', async () => {
    const s = await approved('reembolso', 'Pessoa Teste Reembolso');
    const response = await api(`/pedidos/${s.id}/solicitar-reembolso`, 'POST', { cpf: s.cpf, emailContato: s.email, observacao: 'Teste isolado de fluxo completo.' });
    assert.ok([200, 201].includes(response.status), JSON.stringify(response));
    await waitStatus(s, 'CANCELADO');
    const card = await search(s);
    await card.getByText(/Reembolso confirmado em/).waitFor();
    assert.equal(await card.getByRole('button', { name: 'Aprovar entrega', exact: true }).count(), 0);
    assert.equal((await api(`/admin/pedidos/${s.id}/kit`, 'PATCH', {})).status, 409);
    await photo('05-reembolso-confirmado');
    const list = await api('/reembolsos/solicitacoes?status=PROCESSADO');
    assert.equal(list.status, 200);
    assert.ok(Array.isArray(list.body) && list.body.some(r => r.email === s.email && r.status === 'PROCESSADO'
      && r.id === response.body.idSolicitacao), 'Solicitação processada precisa permanecer registrada.');
    await page.goto(panel + '/pedidos');
    const row = page.getByRole('row').filter({ has: page.getByText(s.name, { exact: true }) });
    await row.getByText('CANCELADO', { exact: true }).waitFor();
    assert.equal(await row.getByText(/Reembolso confirmado/).count(), 0);
    await photo('05b-pedidos-mostra-cancelado');
    await page.goto(panel + '/reembolsos');
    await page.getByRole('heading', { name: 'Reembolsos pendentes', exact: true }).waitFor();
    assert.equal(await page.getByText(s.name, { exact: true }).count(), 0);
    await photo('06-tela-somente-reembolsos-pendentes');
    return { note: 'Tela Reembolsos lista somente pendentes; a tabela Pedidos exibe CANCELADO. O reembolso concluído permanece no banco/API e é identificado explicitamente na entrega de kits.' };
  });

  await scenario('Entrega pelo painel, auditoria, duplicata e bloqueio de estorno após retirada', async () => {
    const s = await approved('entrega', 'Pessoa Teste Entrega');
    const card = await search(s);
    await card.getByRole('button', { name: 'Aprovar entrega', exact: true }).click();
    await card.getByRole('button', { name: 'Confirmar entrega', exact: true }).click();
    await card.getByText('KIT APROVADO', { exact: true }).waitFor();
    const stored = await state(s);
    assert.ok(stored.order.kit_entregue_em);
    assert.equal(stored.audits, 1);
    assert.equal((await api(`/admin/pedidos/${s.id}/kit`, 'PATCH', {})).status, 409);
    const calls = stored.calls.refunds;
    const refund = await api(`/pedidos/${s.id}/reembolso`, 'POST', {});
    assert.ok([400, 409].includes(refund.status), JSON.stringify(refund));
    assert.equal((await state(s)).calls.refunds, calls);
    await photo('07-kit-entregue-auditado');
    await fixture(`/scenarios/${s.slug}/payment`, { status: 'refunded' });
    await webhook(s.paymentId);
    await waitStatus(s, 'CANCELADO');
    await card.getByText(/Reembolso confirmado em/).waitFor({ timeout: 15000 });
    assert.ok((await state(s)).order.kit_entregue_em, 'Estorno externo não apaga a retirada histórica.');
    await photo('08-estorno-externo-preserva-retirada');
  });

  await scenario('Duas mesas concorrentes registram somente uma entrega', async () => {
    const s = await approved('concorrencia', 'Pessoa Teste Concorrencia');
    const current = await state(s);
    const results = await Promise.all(Array.from({ length: 20 }, () => api(`/admin/pedidos/${s.id}/kit`, 'PATCH', { esperadoAtualizadoEm: current.order.atualizado_em })));
    assert.equal(results.filter(r => r.status === 200).length, 1, JSON.stringify(results));
    assert.equal(results.filter(r => r.status === 409).length, 19);
    assert.equal((await state(s)).audits, 1);
    const card = await search(s);
    await card.getByText('KIT APROVADO', { exact: true }).waitFor();
    await photo('09-entrega-concorrente');
  });

  await scenario('Nova tentativa aprovada sem webhook após Pix já cancelado', async () => {
    const s = await fixture('/scenarios', { slug: 'cancelado-sem-evento', name: 'Pessoa Teste Cancelado Sem Evento' });
    await fixture(`/scenarios/${s.slug}/payment`, { status: 'cancelled' });
    await webhook(s.paymentId);
    await waitStatus(s, 'CANCELADO');
    await until(async () => !(await state(s)).jobs.length);
    await fixture(`/scenarios/${s.slug}/payment`, { status: 'approved', newAttempt: true });
    const start = Date.now();
    await waitStatus(s, 'APROVADO', 20000);
    const card = await search(s);
    await card.getByText('PRONTO PARA ENTREGA', { exact: true }).waitFor();
    await photo('10-cancelado-recuperado-automaticamente');
    return { automaticRecoveryMs: Date.now() - start, testRecheckIntervalMs: 5000 };
  });

  await scenario('Reembolso externo sem webhook é recuperado sem aguardar 24 horas', async () => {
    const s = await approved('reembolso-sem-evento', 'Pessoa Teste Reembolso Sem Evento');
    await until(async () => !(await state(s)).jobs.length);
    await fixture(`/scenarios/${s.slug}/payment`, { status: 'refunded' });
    const start = Date.now();
    await waitStatus(s, 'CANCELADO', 20000);
    const card = await search(s);
    await card.getByText(/Reembolso confirmado em/).waitFor();
    assert.equal(await card.getByRole('button', { name: 'Aprovar entrega', exact: true }).count(), 0);
    await photo('11-reembolso-sem-webhook-recuperado');
    return { automaticRecoveryMs: Date.now() - start, testRecheckIntervalMs: 5000 };
  });

  await scenario('Estorno imediatamente antes da baixa é conferido e bloqueia kit mesmo com banco ainda aprovado', async () => {
    const s = await approved('guarda-financeira', 'Pessoa Teste Guarda Financeira');
    const current = await state(s);
    await fixture(`/scenarios/${s.slug}/payment`, { status: 'refunded' });
    assert.equal((await state(s)).order.status, 'APROVADO', 'Fixture exige janela anterior à reconciliação.');
    const delivery = await api(`/admin/pedidos/${s.id}/kit`, 'PATCH', { esperadoAtualizadoEm: current.order.atualizado_em });
    assert.equal(delivery.status, 409, JSON.stringify(delivery));
    const stored = await state(s);
    assert.equal(stored.order.status, 'CANCELADO');
    assert.equal(stored.order.kit_entregue_em, null);
    assert.equal(stored.audits, 0);
    const card = await search(s);
    await card.getByText(/Reembolso confirmado em/).waitFor();
    await photo('12-guarda-financeira-bloqueia-estorno');
  });

  await scenario('Indisponibilidade do provedor bloqueia baixa sem registrar entrega', async () => {
    const s = await approved('provedor-indisponivel', 'Pessoa Teste Provedor Indisponivel');
    await fixture(`/scenarios/${s.slug}/payment`, { status: 'approved', unavailable: true });
    const current = await state(s);
    const delivery = await api(`/admin/pedidos/${s.id}/kit`, 'PATCH', { esperadoAtualizadoEm: current.order.atualizado_em });
    assert.equal(delivery.status, 503, JSON.stringify(delivery));
    const stored = await state(s);
    assert.equal(stored.order.kit_entregue_em, null);
    assert.equal(stored.audits, 0);
    await fixture(`/scenarios/${s.slug}/payment`, { status: 'approved', unavailable: false });
  });
} catch (error) {
  report.scenarios.push({ name: 'Inicialização/login', status: 'FALHOU', error: error.message });
  await photo('falha-inicializacao').catch(() => {});
} finally {
  report.finishedAt = new Date().toISOString();
  await writeFile('/artifacts/report.json', JSON.stringify(report, null, 2));
  await browser.close();
}
console.log(JSON.stringify({ summary: report.scenarios.map(({ name, status }) => ({ name, status })), findings: report.findings, browserErrors: report.browserErrors }));
process.exitCode = report.scenarios.some(s => s.status === 'FALHOU') || report.browserErrors.length ? 1 : report.findings.length ? 2 : 0;
