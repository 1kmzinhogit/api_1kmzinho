import { randomBytes, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import type { NextFunction, Request, Response } from 'express';
import { prisma } from '../config/db.js';
import { autenticarSenhaAdmin, obterSessaoAdmin } from './adminAuthService.js';

const scrypt = promisify(scryptCallback);
type Access = { enabled: boolean; password_hash: string | null; revision: number };

async function configuration() {
  const [config] = await prisma.$queryRaw<Access[]>`SELECT enabled, password_hash, revision FROM acesso_equipe_kits WHERE id = 1`;
  if (!config) throw new Error('Configuração de acesso da equipe indisponível.');
  return config;
}

export async function hashTeamPassword(password: string) {
  const salt = randomBytes(16).toString('hex');
  const hash = await scrypt(password, salt, 64) as Buffer;
  return `${salt}:${hash.toString('hex')}`;
}

export async function verifyTeamPassword(password: unknown, stored: string) {
  if (typeof password !== 'string' || password.length < 8 || password.length > 128) return false;
  const [salt, value] = stored.split(':');
  if (!salt || !value) return false;
  const hash = await scrypt(password, salt, 64) as Buffer;
  const expected = Buffer.from(value, 'hex');
  return hash.length === expected.length && timingSafeEqual(hash, expected);
}

export async function autenticarEquipe(password: unknown) {
  const config = await configuration();
  return config.enabled && config.password_hash && await verifyTeamPassword(password, config.password_hash)
    ? { revision: config.revision } : null;
}

export async function obterSessaoPainel(req: Request) {
  const session = obterSessaoAdmin(req);
  if (!session || session.role === 'admin') return session;
  const config = await configuration();
  return config.enabled && config.password_hash && session.revision === config.revision ? session : null;
}

export function teamRouteAllowed(method: string, path: string) {
  path = path.replace(/\/+$/, '');
  if (method === 'POST' && path === '/admin/auth/logout') return true;
  if (method === 'GET' && ['/admin/auth/session', '/admin/auth/sessao', '/admin/entrega-kits/eventos', '/admin/inscricoes'].includes(path)) return true;
  if (method === 'GET' && /^\/admin\/pedidos\/[^/]+\/comprovante$/.test(path)) return true;
  return method === 'PATCH' && /^\/admin\/pedidos\/[^/]+\/kit$/.test(path);
}

export async function exigirSessaoPainel(req: Request, res: Response, next: NextFunction) {
  try {
    const session = await obterSessaoPainel(req);
    if (!session) return res.status(401).json({ authenticated: false, erro: 'Sessão inválida ou acesso desativado.' });
    if (session.role === 'kit_delivery') {
      const path = req.originalUrl.split('?')[0] ?? '';
      if (!teamRouteAllowed(req.method, path)) return res.status(403).json({ erro: 'Acesso permitido somente à entrega de kits.' });
      if (path.replace(/\/+$/, '') === '/admin/inscricoes' &&
          !['cpf', 'dataNascimento', 'email', 'nomeAproximado'].some(key => typeof req.query[key] === 'string' && String(req.query[key]).trim())) {
        return res.status(400).json({ erro: 'Informe os dados de um participante para pesquisar.' });
      }
    }
    return next();
  } catch {
    return res.status(503).json({ erro: 'Não foi possível validar o acesso. Tente novamente.' });
  }
}

export async function consultarAcessoEquipe(_req: Request, res: Response) {
  try {
    const config = await configuration();
    return res.json({ enabled: config.enabled, configured: Boolean(config.password_hash) });
  } catch {
    return res.status(503).json({ erro: 'Configuração de acesso indisponível.' });
  }
}

export async function salvarAcessoEquipe(req: Request, res: Response) {
  const { enabled, password } = req.body ?? {};
  if (typeof enabled !== 'boolean' || (password !== undefined &&
      (typeof password !== 'string' || password.length < 8 || password.length > 128))) {
    return res.status(400).json({ erro: 'Informe o status e uma senha de 8 a 128 caracteres.' });
  }
  try {
    if (password !== undefined && autenticarSenhaAdmin(password)) {
      return res.status(400).json({ erro: 'Use uma senha diferente da senha administrativa.' });
    }
    const hash = password === undefined ? null : await hashTeamPassword(password);
    const [config] = await prisma.$queryRaw<Access[]>`
      UPDATE acesso_equipe_kits SET enabled = ${enabled},
        password_hash = COALESCE(${hash}, password_hash), revision = revision + 1
      WHERE id = 1 AND (${enabled} = false OR COALESCE(${hash}, password_hash) IS NOT NULL)
      RETURNING enabled, password_hash, revision`;
    if (!config) return res.status(400).json({ erro: 'Defina uma senha antes de ativar o acesso.' });
    return res.json({ enabled: config.enabled, configured: Boolean(config.password_hash) });
  } catch {
    return res.status(503).json({ erro: 'Não foi possível salvar o acesso. Tente novamente.' });
  }
}
