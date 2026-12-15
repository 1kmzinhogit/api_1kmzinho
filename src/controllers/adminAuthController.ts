import { type Request, type Response } from "express";
import {
  autenticarSenhaAdmin,
  criarCookieSessaoAdmin,
  limparCookieSessaoAdmin,
} from "../services/adminAuthService.js";

import { autenticarEquipe, obterSessaoPainel } from '../services/teamAccessService.js';
import { obterOperadorKit, resumoOperador } from '../services/kitOperatorService.js';
import { criarLembrancaOperador, lerLembrancaOperador } from '../services/kitOperatorRemember.js';

export async function loginAdmin(req: Request, res: Response) {
  try {
    const senha = req.body?.password ?? req.body?.senha;
    const admin = autenticarSenhaAdmin(senha);
    const equipe = admin ? null : await autenticarEquipe(senha);
    if (!admin && !equipe) return res.status(401).json({ erro: "Senha inválida." });
    const role = admin ? 'admin' : 'kit_delivery';
    const sessao = criarCookieSessaoAdmin(role, equipe?.revision, equipe?.id);
    const operador = equipe?.operador_cpf ? await obterOperadorKit(sessao.nonce, equipe.id, equipe, sessao.expiraEm) : null;
    if (equipe?.operador_cpf && !operador) throw new Error('Não foi possível identificar o responsável do perfil.');
    res.setHeader("Set-Cookie", sessao.cookie);
    return res.status(200).json({ authenticated: true, expiresAt: sessao.expiraEm, role, nomeEvento: equipe?.nome_evento,
      identificacaoObrigatoria: role === 'kit_delivery' && !operador, operador: resumoOperador(operador),
      identificacaoSalva: equipe && !operador ? lerLembrancaOperador(req, equipe.id, equipe.revision) : null });
  } catch (error) {
    console.error("Erro ao autenticar painel administrativo:", error);
    return res.status(500).json({ erro: "Autenticação do painel não configurada." });
  }
}

export async function logoutAdmin(req: Request, res: Response) {
  const cookies = [limparCookieSessaoAdmin()];
  try {
    const session = await obterSessaoPainel(req);
    const operador = session && 'operador' in session ? session.operador : null;
    if (operador && session?.accessId) cookies.push(criarLembrancaOperador({ nomeCompleto: operador.nome_completo, cpf: operador.cpf }, session.accessId, session.revision ?? 0));
  } catch { /* Sair continua disponível se não for possível renovar os dados lembrados. */ }
  res.setHeader("Set-Cookie", cookies);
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
  if (operador && sessao.accessId) {
    res.setHeader('Set-Cookie', criarLembrancaOperador({ nomeCompleto: operador.nome_completo, cpf: operador.cpf }, sessao.accessId, sessao.revision ?? 0));
  }
  return res.status(200).json({ authenticated: true, expiresAt: sessao.expiraEm, role, nomeEvento: sessao.nomeEvento,
    identificacaoObrigatoria: role === 'kit_delivery' && !operador, operador: resumoOperador(operador),
    identificacaoSalva: role === 'kit_delivery' && !operador && sessao.accessId
      ? lerLembrancaOperador(req, sessao.accessId, sessao.revision ?? 0) : null });
}
