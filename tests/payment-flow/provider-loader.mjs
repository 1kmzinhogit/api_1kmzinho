// Preload exclusivo do teste Docker. Falha antes de instalar qualquer substituição fora do ambiente descartável.
if (process.env.NODE_ENV !== 'test' || process.env.MP_ACCESS_TOKEN !== 'TEST-isolated-payment-flow'
  || new URL(process.env.DATABASE_URL).hostname !== 'db'
  || new URL(process.env.DATABASE_URL).pathname !== '/flow_test'
  || process.env.FLOW_PROVIDER_URL !== 'http://provider:8081') {
  throw new Error('O provedor fictício exige o banco e a rede do teste isolado.');
}

const { Payment, PaymentRefund, Preference, MerchantOrder } = await import('mercadopago');
const { default: nodemailer } = await import('nodemailer');
async function request(path, body) {
  const response = await fetch(process.env.FLOW_PROVIDER_URL + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(5000),
  });
  const value = await response.json();
  if (!response.ok) throw value;
  return value;
}

Payment.prototype.get = ({ id }) => request(`/payments/${encodeURIComponent(id)}`);
Payment.prototype.search = ({ options }) => request(`/payments-search?${new URLSearchParams(options)}`);
MerchantOrder.prototype.search = ({ options }) => request(`/orders-search?${new URLSearchParams(options)}`);
Preference.prototype.get = ({ preferenceId }) => request(`/preferences/${encodeURIComponent(preferenceId)}`);
PaymentRefund.prototype.create = ({ payment_id, body }) => request(`/refunds/${encodeURIComponent(payment_id)}`, body ?? {});
nodemailer.createTransport = () => ({
  sendMail: message => request('/mail', { to: message.to, subject: message.subject, bytes: message.attachments?.reduce((n, a) => n + (a.content?.length ?? 0), 0) ?? 0 }),
});
