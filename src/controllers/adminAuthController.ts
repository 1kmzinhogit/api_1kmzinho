import { type Request, type Response } from "express";
import {
  autenticarSenhaAdmin,
  criarCookieSessaoAdmin,
  limparCookieSessaoAdmin,
} from "../services/adminAuthService.js";

import { autenticarEquipe, obterSessaoPainel } from '../services/teamAccessService.js';
import { resumoOperador } from '../services/kitOperatorService.js';

export async function loginAdmin(req: Request, res: Response) {
  try {
    const senha = req.body?.password ?? req.body?.senha;
    const admin = autenticarSenhaAdmin(senha);
    const equipe = admin ? null : await autenticarEquipe(senha);
    if (!admin && !equipe) return res.status(401).json({ erro: "Senha inválida." });
    const role = admin ? 'admin' : 'kit_delivery';
    const sessao = criarCookieSessaoAdmin(role, equipe?.revision, equipe?.id);
    res.setHeader("Set-Cookie", sessao.cookie);
    return res.status(200).json({ authenticated: true, expiresAt: sessao.expiraEm, role, nomeEvento: equipe?.nome_evento,
      identificacaoObrigatoria: role === 'kit_delivery', operador: null });
  } catch (error) {
    console.error("Erro ao autenticar painel administrativo:", error);
    return res.status(500).json({ erro: "Autenticação do painel não configurada." });
  }
}

export function logoutAdmin(_req: Request, res: Response) {
  res.setHeader("Set-Cookie", limparCookieSessaoAdmin());
  return res.status(200).json({ success: true });
}

export async function sessaoAdmin(req: Request, res: Response) {
  const sessao = await obterSessaoPainel(req);
  const role = sessao?.role;
  if (!sessao) {
    return res.status(401).json({
      authenticated: false,
      erro: "Sessão administrativa inválida ou expirada.",
    });
  }

  const operador = 'operador' in sessao ? sessao.operador : null;
  return res.status(200).json({ authenticated: true, expiresAt: sessao.expiraEm, role, nomeEvento: sessao.nomeEvento,
    identificacaoObrigatoria: role === 'kit_delivery' && !operador, operador: resumoOperador(operador) });
}
