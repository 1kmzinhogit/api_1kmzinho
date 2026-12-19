import { EntregaKitError } from './kitDeliveryRules.js';
import { validarCpfRepasse } from './orderManagementRules.js';

export type RecebedorTerceiro = { nomeCompleto: string; cpf: string };

export function validarRecebedorTerceiro(value: unknown): RecebedorTerceiro | null {
  if (value === undefined) return null;
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new EntregaKitError('Dados do terceiro inválidos.', 400);
  }
  const input = value as Record<string, unknown>;
  const nomeCompleto = typeof input.nomeCompleto === 'string' ? input.nomeCompleto.trim().replace(/\s+/g, ' ') : '';
  if (nomeCompleto.length < 3 || nomeCompleto.length > 150 || !/^\p{L}[\p{L}\p{M}'’-]*(?: [\p{L}\p{M}'’-]+)+$/u.test(nomeCompleto)) {
    throw new EntregaKitError('Informe o nome completo do terceiro, com nome e sobrenome.', 400);
  }
  return { nomeCompleto, cpf: validarCpfRepasse(input.cpf) };
}
