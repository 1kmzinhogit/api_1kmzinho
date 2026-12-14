import { EntregaKitError } from './kitDeliveryRules.js';
import { normalizarEmailCliente } from './customerAccessRules.js';

const fail = (message: string): never => { throw new EntregaKitError(message, 400); };
function text(value: unknown, label: string, max: number, required = false) {
  if (typeof value !== 'string') return fail(`${label} inválido.`);
  const result = value.trim();
  if ((required && !result) || result.length > max || [...result].some(char => char.charCodeAt(0) < 32)) return fail(`${label} inválido.`);
  return result;
}
export function validarCpfRepasse(value: unknown) {
  const raw = text(value, 'CPF', 14, true);
  if (!/^[\d.-]+$/.test(raw)) return fail('CPF inválido.');
  const cpf = raw.replace(/\D/g, '');
  if (cpf.length !== 11 || /^(\d)\1+$/.test(cpf)) return fail('CPF inválido.');
  for (let size = 9; size <= 10; size++) {
    const sum = [...cpf.slice(0, size)].reduce((total, digit, i) => total + Number(digit) * (size + 1 - i), 0);
    const digit = (sum * 10) % 11 % 10;
    if (digit !== Number(cpf[size])) return fail('CPF inválido.');
  }
  return cpf;
}
export function validarAtendimento(body: unknown, mode: 'edit' | 'transfer') {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return fail('Dados inválidos.');
  const input = body as Record<string, unknown>;
  const allowed = mode === 'edit'
    ? ['numeroCamisa', 'nomeNaCamisa', 'corCamisa', 'equipe', 'esperadoAtualizadoEm', 'nomePessoa', 'cpf', 'email', 'dataNascimento', 'contato', 'codigoComprovante', 'comprovanteConferido']
    : ['nomePessoa', 'cpf', 'email', 'dataNascimento', 'contato', 'codigoComprovante', 'comprovanteConferido', 'esperadoAtualizadoEm'];
  if (Object.keys(input).some(key => !allowed.includes(key))) return fail('Campo não permitido.');
  const version = text(input.esperadoAtualizadoEm, 'Versão do pedido', 30, true);
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(version) || !Number.isFinite(Date.parse(version))) return fail('Atualize o pedido antes de salvar.');
  if (mode === 'edit') {
    const identity: { nomePessoa?: string; cpf?: string; email?: string; dataNascimento?: string; contato?: string } = {};
    if ('nomePessoa' in input) identity.nomePessoa = text(input.nomePessoa, 'Nome completo', 120, true);
    if ('cpf' in input) identity.cpf = validarCpfRepasse(input.cpf);
    if ('email' in input) {
      const email = normalizarEmailCliente(text(input.email, 'E-mail', 254, true));
      if (!email) return fail('E-mail inválido.');
      identity.email = email;
    }
    if ('dataNascimento' in input) identity.dataNascimento = validarNascimento(input.dataNascimento);
    if ('contato' in input) identity.contato = text(input.contato, 'Telefone', 30, true);
    const personal = Object.keys(identity).length > 0;
    if (personal && input.comprovanteConferido !== true) return fail('Confira o comprovante apresentado antes de corrigir os dados pessoais.');
    return {
      version, codigoComprovante: personal ? text(input.codigoComprovante, 'Código do comprovante', 120, true) : '',
      comprovanteConferido: personal,
      data: {
        numeroCamisa: text(input.numeroCamisa, 'Tamanho da camisa', 20).toUpperCase() || null,
        nomeNaCamisa: text(input.nomeNaCamisa, 'Nome na camisa', 120),
        corCamisa: text(input.corCamisa, 'Cor da camisa', 60),
        equipe: text(input.equipe, 'Equipe', 120),
        ...identity,
      },
    };
  }
  if (input.comprovanteConferido !== true) return fail('Confira o comprovante apresentado.');
  const email = normalizarEmailCliente(text(input.email, 'E-mail', 254, true));
  if (!email) return fail('E-mail inválido.');
  const dataNascimento = validarNascimento(input.dataNascimento);
  return {
    version, codigoComprovante: text(input.codigoComprovante, 'Código do comprovante', 120, true), comprovanteConferido: true,
    data: {
      nomePessoa: text(input.nomePessoa, 'Nome completo', 120, true),
      cpf: validarCpfRepasse(input.cpf), email, dataNascimento,
      contato: text(input.contato, 'Telefone', 30, true),
    },
  };
}

function validarNascimento(value: unknown) {
  const dataNascimento = text(value, 'Data de nascimento', 10, true);
  const birth = new Date(`${dataNascimento}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dataNascimento) || !Number.isFinite(birth.getTime()) || birth.toISOString().slice(0, 10) !== dataNascimento || birth > new Date() || birth.getUTCFullYear() < 1900) return fail('Data de nascimento inválida.');
  return dataNascimento;
}
