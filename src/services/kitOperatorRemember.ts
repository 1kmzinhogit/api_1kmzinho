import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import type { Request } from 'express';

const PRAZO_MS = 30 * 86400_000;
const cookieName = (accessId: string) => `kit_operator_remember_${accessId}`;
function key() {
  const secret = process.env.ADMIN_SECRET_KEY ?? process.env.ADMIN_SESSION_SECRET;
  if (!secret) throw new Error('Autenticação não configurada.');
  return createHash('sha256').update('kit-operator-remember\0').update(secret).digest();
}

export function criarLembrancaOperador(dados: { nomeCompleto: string; cpf: string }, accessId: string, revision: number) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key(), iv);
  const payload = JSON.stringify({ ...dados, accessId, revision, expiraEm: Date.now() + PRAZO_MS });
  const encrypted = Buffer.concat([cipher.update(payload, 'utf8'), cipher.final()]);
  const token = Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString('base64url');
  const flags = process.env.NODE_ENV === 'production' ? 'SameSite=None; Secure' : 'SameSite=Lax';
  return `${cookieName(accessId)}=${token}; Path=/; HttpOnly; ${flags}; Max-Age=${PRAZO_MS / 1000}`;
}

// Lembrar os campos não identifica nem autoriza a nova sessão: exige confirmação após a senha.
export function lerLembrancaOperador(req: Request, accessId: string, revision: number) {
  try {
    const prefix = `${cookieName(accessId)}=`;
    const value = req.headers?.cookie?.split(';').map(part => part.trim()).find(part => part.startsWith(prefix))?.slice(prefix.length);
    if (!value || value.length > 2048) return null;
    const token = Buffer.from(value, 'base64url');
    if (token.length < 29) return null;
    const cipher = createDecipheriv('aes-256-gcm', key(), token.subarray(0, 12));
    cipher.setAuthTag(token.subarray(12, 28));
    const data = JSON.parse(Buffer.concat([cipher.update(token.subarray(28)), cipher.final()]).toString('utf8'));
    if (data.accessId !== accessId || data.revision !== revision || typeof data.expiraEm !== 'number' || data.expiraEm <= Date.now()
      || typeof data.nomeCompleto !== 'string' || data.nomeCompleto.length > 150 || typeof data.cpf !== 'string' || !/^\d{11}$/.test(data.cpf)) return null;
    return { nomeCompleto: data.nomeCompleto as string, cpf: data.cpf as string };
  } catch { return null; }
}
