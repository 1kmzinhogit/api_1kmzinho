import { createHmac, randomBytes, randomUUID, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import type { NextFunction, Request, Response } from 'express';
import { prisma } from '../config/db.js';
import { autenticarSenhaAdmin, obterSessaoAdmin } from './adminAuthService.js';
import { EVENTO_TESTE_KITS, participanteTesteKit } from './kitDeliveryTestService.js';
import { listarEventosDashboard } from './adminDashboardService.js';
import { obterOperadorKit, validarIdentificacaoKit, type DonoPerfilKit } from './kitOperatorService.js';
import { EntregaKitError } from './kitDeliveryRules.js';

const scrypt = promisify(scryptCallback);
type Access = DonoPerfilKit & { id: string; nome: string; nome_evento: string | null; enabled: boolean; password_hash: string; password_lookup: string | null; revision: number };
const validId = (id: unknown): id is string => typeof id === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(id);
const publicAccess = (access: Access) => ({ id: access.id, nome: access.nome, nomeEvento: access.nome_evento, enabled: access.enabled,
  operador: access.operador_cpf ? { nomeCompleto: access.operador_nome_completo, cpf: access.operador_cpf } : null });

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

function passwordLookup(password: string) {
  const secret = process.env.ADMIN_SECRET_KEY ?? process.env.ADMIN_SESSION_SECRET;
  if (!secret) throw new Error('Autenticação não configurada.');
  return createHmac('sha256', secret).update('kit-delivery-password\0').update(password).digest('hex');
}

export async function autenticarEquipe(password: unknown) {
  if (typeof password !== 'string' || password.length < 8 || password.length > 128) return null;
  const lookup = passwordLookup(password);
  const candidates = await prisma.$queryRaw<Access[]>`SELECT * FROM acessos_equipe_kits
    WHERE enabled = true AND nome_evento IS NOT NULL AND password_lookup = ${lookup}`;
  const access = candidates[0];
  return access && await verifyTeamPassword(password, access.password_hash) ? access : null;
}

export async function obterSessaoPainel(req: Request) {
  const session = obterSessaoAdmin(req);
  if (!session) return null;
  if (session.role === 'admin') return { ...session, nomeEvento: undefined as string | undefined };
  if (!validId(session.accessId)) return null;
  const [access] = await prisma.$queryRaw<Access[]>`SELECT * FROM acessos_equipe_kits WHERE id = ${session.accessId}::uuid`;
  if (!access?.enabled || !access.nome_evento || session.revision !== access.revision) return null;
  const operador = await obterOperadorKit(session.nonce, access.id, access, session.expiraEm);
  if (access.operador_cpf && !operador) return null;
  return { ...session, nomeEvento: access.nome_evento, operador };
}

export function teamRouteAllowed(method: string, path: string) {
  path = path.replace(/\/+$/, '');
  if (method === 'POST' && ['/admin/auth/logout', '/admin/auth/identificacao'].includes(path)) return true;
  if (method === 'POST' && /^\/admin\/pedidos\/[^/]+\/repasse$/.test(path)) return true;
  if (method === 'GET' && ['/admin/auth/session', '/admin/auth/sessao', '/admin/entrega-kits/eventos', '/admin/inscricoes'].includes(path)) return true;
  if (method === 'GET' && /^\/admin\/pedidos\/[^/]+(?:\/comprovante)?$/.test(path)) return true;
  return method === 'PATCH' && /^\/admin\/pedidos\/[^/]+\/(?:numero-peito|kit|dados-kit)$/.test(path);
}

export async function exigirSessaoPainel(req: Request, res: Response, next: NextFunction) {
  try {
    const session = await obterSessaoPainel(req);
    if (!session) return res.status(401).json({ authenticated: false, erro: 'Sessão inválida ou acesso desativado.' });
    if (session.role === 'kit_delivery') {
      const path = (req.originalUrl.split('?')[0] ?? '').replace(/\/+$/, '');
      if (!teamRouteAllowed(req.method, path)) return res.status(403).json({ erro: 'Acesso permitido somente à entrega de kits.' });
      const operador = 'operador' in session ? session.operador : null;
      if (!operador && !['/admin/auth/session', '/admin/auth/sessao', '/admin/auth/logout', '/admin/auth/identificacao'].includes(path)) {
        return res.status(403).json({ codigo: 'IDENTIFICACAO_OBRIGATORIA', erro: 'Atualize o painel e informe seu nome completo e CPF antes de acessar os kits.' });
      }
      res.locals.operadorEntrega = operador;
      res.locals.teamEvent = session.nomeEvento;
      if (path === '/admin/inscricoes') {
        if (req.query.nomeEvento && req.query.nomeEvento !== session.nomeEvento) return res.status(403).json({ erro: 'Este acesso permite somente o evento vinculado.' });
        if (!['cpf', 'dataNascimento', 'email', 'nomeAproximado'].some(key => typeof req.query[key] === 'string' && String(req.query[key]).trim())) {
          return res.status(400).json({ erro: 'Informe os dados de um participante para pesquisar.' });
        }
      }
      const match = path.match(/^\/admin\/pedidos\/([^/]+)(?:\/(?:numero-peito|kit|comprovante|dados-kit|repasse))?$/);
      if (match) {
        let id: string;
        try { id = decodeURIComponent(match[1]!); } catch { return res.status(400).json({ erro: 'Inscrição inválida.' }); }
        if (!validId(id)) return res.status(400).json({ erro: 'Inscrição inválida.' });
        const test = participanteTesteKit(id);
        const order = test ?? await prisma.pedido.findUnique({ where: { id }, select: { nomeEvento: true } });
        if (!order || order.nomeEvento !== session.nomeEvento) return res.status(403).json({ erro: 'Inscrição indisponível para este acesso.' });
      }
    }
    return next();
  } catch {
    return res.status(503).json({ erro: 'Não foi possível validar o acesso. Tente novamente.' });
  }
}

export async function consultarAcessoEquipe(_req: Request, res: Response) {
  try {
    const accesses = await prisma.$queryRaw<Access[]>`SELECT id, nome, nome_evento, enabled, operador_nome_completo, operador_cpf FROM acessos_equipe_kits ORDER BY criado_em, id`;
    return res.json({ acessos: accesses.map(publicAccess) });
  } catch {
    return res.status(503).json({ erro: 'Não foi possível carregar os acessos.' });
  }
}

export async function salvarAcessoEquipe(req: Request, res: Response) {
  const id = req.params.accessId;
  if (id !== undefined && !validId(id)) return res.status(400).json({ erro: 'Acesso inválido.' });
  const { enabled, password, nome, nomeEvento, operador } = req.body ?? {};
  if (typeof enabled !== 'boolean') return res.status(400).json({ erro: 'Status inválido.' });
  try {
    // A status change preserves the password and always revokes previous sessions.
    if (id && password === undefined && nome === undefined && nomeEvento === undefined && operador === undefined) {
      const [access] = await prisma.$queryRaw<Access[]>`UPDATE acessos_equipe_kits SET enabled = ${enabled}, revision = revision + 1
        WHERE id = ${id}::uuid AND (${enabled} = false OR nome_evento IS NOT NULL) RETURNING *`;
      if (!access) return res.status(409).json({ erro: 'Vincule um evento antes de ativar este acesso.' });
      return res.json(publicAccess(access));
    }
    if (typeof nome !== 'string' || !nome.trim() || nome.trim().length > 100 ||
        typeof nomeEvento !== 'string' || !nomeEvento.trim() || nomeEvento.length > 200 ||
        typeof password !== 'string' || password.length < 8 || password.length > 128) {
      return res.status(400).json({ erro: 'Informe nome, evento e senha de 8 a 128 caracteres.' });
    }
    if (autenticarSenhaAdmin(password)) return res.status(400).json({ erro: 'Use uma senha diferente da administrativa.' });
    const dono = operador === undefined || operador === null ? null : validarIdentificacaoKit(operador);
    const alterarDono = operador !== undefined;
    if (id && alterarDono) {
      const [atual] = await prisma.$queryRaw<Access[]>`SELECT * FROM acessos_equipe_kits WHERE id = ${id}::uuid`;
      if (!atual) return res.status(404).json({ erro: 'Acesso não encontrado.' });
      const donoAlterado = (atual.operador_cpf ?? null) !== (dono?.cpf ?? null)
        || (atual.operador_nome_completo ?? null) !== (dono?.nomeCompleto ?? null);
      if (donoAlterado && await verifyTeamPassword(password, atual.password_hash)) {
        return res.status(400).json({ erro: 'Ao trocar o responsável, use uma senha diferente da atual.' });
      }
    }
    const events = await listarEventosDashboard();
    if (nomeEvento !== EVENTO_TESTE_KITS && !events.some(event => event.nomeEvento === nomeEvento)) {
      return res.status(400).json({ erro: 'Selecione um evento válido.' });
    }
    const hash = await hashTeamPassword(password);
    const lookup = passwordLookup(password);
    const accessId = id ?? randomUUID();
    const name = nome.trim();
    const access = id
      ? (await prisma.$queryRaw<Access[]>`UPDATE acessos_equipe_kits SET nome = ${name}, nome_evento = ${nomeEvento},
          enabled = ${enabled}, password_hash = ${hash}, password_lookup = ${lookup}, revision = revision + 1,
          operador_nome_completo = CASE WHEN ${alterarDono} THEN ${dono?.nomeCompleto ?? null} ELSE operador_nome_completo END,
          operador_cpf = CASE WHEN ${alterarDono} THEN ${dono?.cpf ?? null} ELSE operador_cpf END
          WHERE id = ${id}::uuid RETURNING *`)[0]
      : (await prisma.$queryRaw<Access[]>`INSERT INTO acessos_equipe_kits (id, nome, nome_evento, enabled, password_hash, password_lookup, operador_nome_completo, operador_cpf)
          VALUES (${accessId}::uuid, ${name}, ${nomeEvento}, ${enabled}, ${hash}, ${lookup}, ${dono?.nomeCompleto ?? null}, ${dono?.cpf ?? null}) RETURNING *`)[0];
    if (!access) return res.status(404).json({ erro: 'Acesso não encontrado.' });
    return res.status(id ? 200 : 201).json(publicAccess(access));
  } catch (error) {
    if (error instanceof EntregaKitError) return res.status(error.status).json({ erro: error.message });
    if (typeof error === 'object' && error && 'meta' in error && (error.meta as { code?: string })?.code === '23505') {
      return res.status(409).json({ erro: 'Essa senha já está vinculada a outro acesso. Escolha uma senha diferente.' });
    }
    return res.status(503).json({ erro: 'Não foi possível salvar o acesso. Tente novamente.' });
  }
}

export async function excluirAcessoEquipe(req: Request, res: Response) {
  const id = req.params.accessId;
  if (!validId(id)) return res.status(400).json({ erro: 'Acesso inválido.' });
  if (req.body?.confirmacao !== 'EXCLUIR ACESSO') return res.status(400).json({ erro: 'Confirme a exclusão deste acesso.' });
  try {
    await prisma.$executeRaw`DELETE FROM acessos_equipe_kits WHERE id = ${id}::uuid`;
    return res.json({ success: true });
  } catch {
    return res.status(503).json({ erro: 'Não foi possível excluir o acesso.' });
  }
}
