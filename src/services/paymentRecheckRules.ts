import type { Prisma } from '@prisma/client';

export function configuracaoConferenciaPagamento(env: NodeJS.ProcessEnv = process.env) {
  function inteiro(nome: string, padrao: number, minimo: number, maximo: number) {
    const valor = Number(env[nome] ?? padrao);
    if (!Number.isInteger(valor) || valor < minimo || valor > maximo) throw new Error(`${nome} deve estar entre ${minimo} e ${maximo}.`);
    return valor;
  }
  return {
    intervaloConferenciaMs: inteiro('PAYMENT_RECHECK_INTERVAL_MS', 86400000, 1000, 86400000),
    intervaloVarreduraMs: inteiro('PAYMENT_RECHECK_SCAN_INTERVAL_MS', 60000, 1000, 3600000),
    intervaloConsumoMs: inteiro('PAYMENT_CHECK_INTERVAL_MS', 5000, 1000, 60000),
    concorrencia: inteiro('PAYMENT_CHECK_CONCURRENCY', 1, 1, 2),
  };
}

export function filtroConferenciaPagamentos(agora: Date, intervaloMs: number): Prisma.PedidoWhereInput {
  return {
    idPreferencia: { not: null }, referenciaExterna: { not: null },
    OR: [
      {
        status: 'APROVADO',
        OR: [{ pagamentoVerificadoEm: null }, { pagamentoVerificadoEm: { lt: new Date(agora.getTime() - 86400000) } }],
      },
      {
        status: { in: ['CANCELADO', 'REJEITADO'] },
        OR: [{ pagamentoVerificadoEm: null }, { pagamentoVerificadoEm: { lt: new Date(agora.getTime() - intervaloMs) } }],
      },
      {
        status: 'PENDENTE', criadoEm: { lt: new Date(agora.getTime() - 30 * 86400000) },
        OR: [{ pagamentoVerificadoEm: null }, { pagamentoVerificadoEm: { lt: new Date(agora.getTime() - 86400000) } }],
      },
    ],
  };
}
