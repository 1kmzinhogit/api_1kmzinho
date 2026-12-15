import type { Request, Response } from 'express';
import { prisma } from '../config/db.js';
import { validarCpfRepasse } from './orderManagementRules.js';
import { EntregaKitError } from './kitDeliveryRules.js';
import { obterSessaoPainel } from './teamAccessService.js';
import { criarLembrancaOperador } from './kitOperatorRemember.js';

export type OperadorKit = { sessao_id: string; acesso_id: string; nome_completo: string; cpf: string };
export type DonoPerfilKit = { operador_nome_completo?: string | null; operador_cpf?: string | null };

export async function obterOperadorKit(sessaoId: string, acessoId: string, perfil?: DonoPerfilKit, expiraEm?: Date) {
  if (!/^[a-f0-9-]{36}$/i.test(sessaoId)) return null;
  let [operador] = await prisma.$queryRaw<OperadorKit[]>`SELECT sessao_id, acesso_id, nome_completo, cpf
    FROM identificacoes_entrega_kits WHERE sessao_id = ${sessaoId}::uuid AND acesso_id = ${acessoId}::uuid AND expira_em > now()`;
  if (perfil?.operador_nome_completo && perfil.operador_cpf) {
    if (!operador && expiraEm) {
      [operador] = await prisma.$queryRaw<OperadorKit[]>`INSERT INTO identificacoes_entrega_kits
        (sessao_id, acesso_id, nome_completo, cpf, expira_em)
        VALUES (${sessaoId}::uuid, ${acessoId}::uuid, ${perfil.operador_nome_completo}, ${perfil.operador_cpf}, ${expiraEm})
        ON CONFLICT (sessao_id) DO UPDATE SET sessao_id = EXCLUDED.sessao_id
        RETURNING sessao_id, acesso_id, nome_completo, cpf`;
    }
    if (operador?.nome_completo !== perfil.operador_nome_completo || operador?.cpf !== perfil.operador_cpf) return null;
  }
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
    const operador = await prisma.$transaction(async tx => {
      const [perfil] = await tx.$queryRaw<Array<DonoPerfilKit & { revision: number; enabled: boolean }>>`SELECT operador_nome_completo, operador_cpf, revision, enabled
        FROM acessos_equipe_kits WHERE id = ${session.accessId}::uuid FOR UPDATE`;
      if (!perfil?.enabled || perfil.revision !== session.revision) throw new EntregaKitError('Acesso alterado. Entre novamente.', 401);
      if (perfil.operador_cpf && (perfil.operador_cpf !== input.cpf || perfil.operador_nome_completo !== input.nomeCompleto)) {
        throw new EntregaKitError('Este perfil já pertence a outra identificação. Use seu próprio acesso ou solicite a correção ao administrador.', 409);
      }
      const [registro] = await tx.$queryRaw<OperadorKit[]>`INSERT INTO identificacoes_entrega_kits
        (sessao_id, acesso_id, nome_completo, cpf, expira_em)
        VALUES (${session.nonce}::uuid, ${session.accessId}::uuid, ${input.nomeCompleto}, ${input.cpf}, ${session.expiraEm})
        ON CONFLICT (sessao_id) DO UPDATE SET sessao_id = EXCLUDED.sessao_id
        RETURNING sessao_id, acesso_id, nome_completo, cpf`;
      if (!registro || registro.nome_completo !== input.nomeCompleto || registro.cpf !== input.cpf) {
        throw new EntregaKitError('Esta sessão já está identificada. Solicite a correção ao administrador.', 409);
      }
      if (!perfil.operador_cpf) await tx.$executeRaw`UPDATE acessos_equipe_kits
        SET operador_nome_completo = ${input.nomeCompleto}, operador_cpf = ${input.cpf} WHERE id = ${session.accessId}::uuid`;
      return registro;
    });
    res.setHeader('Set-Cookie', criarLembrancaOperador(input, session.accessId, session.revision ?? 0));
    return res.json({ authenticated: true, role: session.role, expiresAt: session.expiraEm, nomeEvento: session.nomeEvento,
      identificacaoObrigatoria: false, operador: resumoOperador(operador) });
  } catch (error) {
    if (error instanceof EntregaKitError) return res.status(error.status).json({ erro: error.message });
    return res.status(503).json({ erro: 'Não foi possível salvar sua identificação. Tente novamente.' });
  }
}
