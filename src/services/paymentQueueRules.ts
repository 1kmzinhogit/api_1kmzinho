export const MAX_TENTATIVAS_PAGAMENTO = 10;

// O SDK pode rejeitar com um objeto JSON, sem herdar de Error.
// Nunca serializar payloads, headers ou credenciais do provedor.
export function descreverErroPagamento(erro: unknown): string {
  const objeto = erro !== null && typeof erro === 'object' ? erro as Record<string, unknown> : undefined;
  const mensagem = typeof objeto?.message === 'string' ? objeto.message
    : typeof erro === 'string' ? erro : 'Falha no processamento';
  const status = objeto?.status;
  const http = typeof status === 'number' && Number.isInteger(status) && status >= 100 && status <= 599
    ? `HTTP ${status}: ` : '';
  const codigo = typeof objeto?.error === 'string' && /^[a-zA-Z0-9_.-]{1,60}$/.test(objeto.error)
    ? `[${objeto.error}] ` : '';
  return `${http}${codigo}${mensagem}`
    .replace(/https?:\/\/\S+/gi, '[URL omitida]')
    .replace(/\b(?:APP_USR|TEST)-[\w-]+/g, '[token omitido]')
    .replace(/\bBearer\s+\S+/gi, 'Bearer [omitido]')
    .replace(/\b[\w.+-]+@[\w.-]+\b/g, '[email omitido]')
    .replace(/\b\d{3}\.?\d{3}\.?\d{3}-?\d{2}\b/g, '[CPF omitido]')
    .replace(/\b[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\b/gi, '[id omitido]')
    .replace(/[\r\n\t]+/g, ' ')
    .slice(0, 500);
}
