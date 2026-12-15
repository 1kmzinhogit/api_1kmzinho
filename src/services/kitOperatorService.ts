import type { Request, Response } from 'express';
import { prisma } from '../config/db.js';
import { validarCpfRepasse } from './orderManagementRules.js';
import { EntregaKitError } from './kitDeliveryRules.js';
import { obterSessaoPainel } from './teamAccessService.js';
import { criarLembrancaOperador } from './kitOperatorRemember.js';

export type OperadorKit = { sessao_id: string; acesso_id: string; nome_completo: string; cpf: string };

export async function obterOperadorKit(sessaoId: string, acessoId: string) {
  if (!/^[a-f0-9-]{36}$/i.test(sessaoId)) return null;
  const [operador] = await prisma.$queryRaw<OperadorKit[]>`SELECT sessao_id, acesso_id, nome_completo, cpf
    FROM identificacoes_entrega_kits WHERE sessao_id = ${sessaoId}::uuid AND acesso_id = ${acessoId}::uuid AND expira_em > now()`;
  return operador ?? null;
}

export function validarIdentificacaoKit(body: unknown) {
  const input = body && typeof body === 'object' ? body as Record<string, unknown> : {};
  const nome = typeof input.nomeCompleto === 'string' ? input.nomeCompleto.trim().replace(/\s+/g, ' ') : '';
  if (nome.length < 3 || nome.length > 150 || !/^\p{L}[\p{L}\p{M}'’-]*(?: [\p{L}\p{M}'’-]+)+$/u.test(nome)) {
    throw new EntregaKitError('Informe seu nome completo, com nome e sobrenome.', 400);
  }
  return { nomeCompleto: nome, cpf: validarCpfRepasse(input.cpf) };
}

export function resumoOperador(operador: OperadorKit | null | undefined) {
  return operador ? { nomeCompleto: operador.nome_completo, cpfMascarado: `***.***.${operador.cpf.slice(6, 9)}-**` } : null;
}

export async function identificarOperadorKit(req: Request, res: Response) {
  try {
    const session = await obterSessaoPainel(req);
    if (!session || session.role !== 'kit_delivery' || !session.accessId) return res.status(403).json({ erro: 'Identificação disponível somente para equipe de entrega.' });
    const input = validarIdentificacaoKit(req.body);
    const [operador] = await prisma.$queryRaw<OperadorKit[]>`INSERT INTO identificacoes_entrega_kits
      (sessao_id, acesso_id, nome_completo, cpf, expira_em)
      VALUES (${session.nonce}::uuid, ${session.accessId}::uuid, ${input.nomeCompleto}, ${input.cpf}, ${session.expiraEm})
      ON CONFLICT (sessao_id) DO UPDATE SET sessao_id = EXCLUDED.sessao_id
      RETURNING sessao_id, acesso_id, nome_completo, cpf`;
    if (!operador || operador.nome_completo !== input.nomeCompleto || operador.cpf !== input.cpf) {
      return res.status(409).json({ erro: 'Esta sessão já está identificada. Saia e entre novamente para trocar de operador.' });
    }
    res.setHeader('Set-Cookie', criarLembrancaOperador(input, session.accessId, session.revision ?? 0));
    return res.json({ authenticated: true, role: session.role, expiresAt: session.expiraEm, nomeEvento: session.nomeEvento,
      identificacaoObrigatoria: false, operador: resumoOperador(operador) });
  } catch (error) {
    if (error instanceof EntregaKitError) return res.status(error.status).json({ erro: error.message });
    return res.status(503).json({ erro: 'Não foi possível salvar sua identificação. Tente novamente.' });
  }
}
