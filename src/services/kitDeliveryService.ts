import { Prisma } from '@prisma/client';
import { prisma } from '../config/db.js';
import { EntregaKitError, validarIdPedidoKit } from './kitDeliveryRules.js';
import { salvarNumeroPeitoTeste, confirmarEntregaTesteKit, participanteTesteKit } from './kitDeliveryTestService.js';
import type { OperadorKit } from './kitOperatorService.js';
import { registrarAprovacaoKit } from './kitDeliveryAudit.js';
import { validarRecebedorTerceiro } from './kitRecipientRules.js';
import { conferirPagamentoParaEntrega } from './paymentDeliveryService.js';
export { EntregaKitError, validarIdPedidoKit } from './kitDeliveryRules.js';

function validarVersao(esperadoAtualizadoEm: unknown): asserts esperadoAtualizadoEm is string {
  if (typeof esperadoAtualizadoEm !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(esperadoAtualizadoEm) || !Number.isFinite(Date.parse(esperadoAtualizadoEm))) {
    throw new EntregaKitError('Versão do pedido inválida. Atualize a consulta.', 400);
  }
}

function validarNumero(numeroPeito: unknown): asserts numeroPeito is number {
  if (typeof numeroPeito !== 'number' || !Number.isInteger(numeroPeito) || numeroPeito < 1 || numeroPeito > 2147483647) {
    throw new EntregaKitError('Informe um número de peito inteiro e positivo.', 400);
  }
}

function tratarConflitoNumero(error: unknown): never {
  if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002' && String(error.meta?.target).includes('numero_peito')) {
    throw new EntregaKitError('Número de peito já usado nesta corrida. Confira o kit.', 409);
  }
  throw error;
}

export async function salvarNumeroPeito(id: string, versao: unknown, numeroPeito: unknown) {
  validarIdPedidoKit(id);
  validarVersao(versao);
  validarNumero(numeroPeito);
  if (participanteTesteKit(id)) return salvarNumeroPeitoTeste(id, versao, numeroPeito);
  const atualizadoEm = new Date(Math.max(Date.now(), Date.parse(versao) + 1));
  const resultado = await prisma.pedido.updateMany({
    where: { id, status: 'APROVADO', kitEntregueEm: null, modoNumeroPeito: 'ENTREGA', atualizadoEm: new Date(versao) },
    data: { numeroPeito, atualizadoEm },
  }).catch(tratarConflitoNumero);
  if (!resultado.count) throw new EntregaKitError('Inscrição alterada ou indisponível para numeração. Atualize a consulta.', 409);
  return { id, numeroPeito, atualizadoEm };
}

export async function confirmarEntregaKit(id: string, esperadoAtualizadoEm?: unknown, operador?: OperadorKit | null, terceiro?: unknown, numeroPeito?: unknown) {
  validarIdPedidoKit(id);
  const recebedorTerceiro = validarRecebedorTerceiro(terceiro);
  if (esperadoAtualizadoEm !== undefined) validarVersao(esperadoAtualizadoEm);
  if (participanteTesteKit(id)) {
    return confirmarEntregaTesteKit(id, esperadoAtualizadoEm, operador, recebedorTerceiro, numeroPeito);
  }
  await conferirPagamentoParaEntrega(id);
  return prisma.$transaction(async tx => {
    const atribuicaoNaEntrega = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM pedidos WHERE id = ${id} AND modo_numero_peito = 'ENTREGA'
    `;
    if (atribuicaoNaEntrega.length) {
      validarNumero(numeroPeito);
    } else if (numeroPeito !== undefined) {
      throw new EntregaKitError('Esta corrida não permite atribuir número de peito. Atualize a consulta.', 400);
    }
    const kitEntregueEm = new Date();
    // A condição é conferida pelo banco na mesma escrita, inclusive entre dois atendentes.
    const resultado = await tx.pedido.updateMany({
      where: { id, status: 'APROVADO', kitEntregueEm: null, ...(typeof esperadoAtualizadoEm === 'string' ? { atualizadoEm: new Date(esperadoAtualizadoEm) } : {}) },
      data: { kitEntregueEm, ...(typeof numeroPeito === 'number' ? { numeroPeito } : {}) },
    });
    if (resultado.count === 1) {
      await registrarAprovacaoKit(tx, id, kitEntregueEm, operador, undefined, recebedorTerceiro);
      return { id, kitEntregueEm, recebedorTerceiro, numeroPeito };
    }

    const pedido = await tx.pedido.findUnique({
      where: { id }, select: { status: true, kitEntregueEm: true },
    });
    if (!pedido) throw new EntregaKitError('Pedido não encontrado.', 404);
    if (pedido.kitEntregueEm) throw new EntregaKitError('KIT JÁ ENTREGUE. Atualize a consulta para conferir a baixa.', 409);
    if (pedido.status === 'APROVADO' && esperadoAtualizadoEm !== undefined) throw new EntregaKitError('Dados ou titular alterados. Atualize a consulta antes de entregar o kit.', 409);
    throw new EntregaKitError('A entrega exige pagamento aprovado.', 409);
  }).catch(tratarConflitoNumero);
}
