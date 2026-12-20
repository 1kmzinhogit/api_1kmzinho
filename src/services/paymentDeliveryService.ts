import { Payment, Preference } from 'mercadopago';
import { prisma } from '../config/db.js';
import { mp } from '../config/mercadoPago.js';
import { validarPagamentoRecebido } from './paymentSyncRules.js';
import { processarWebhookPagamento } from './paymentService.js';
import { EntregaKitError } from './kitDeliveryRules.js';
import { descreverErroPagamento } from './paymentQueueRules.js';

const conferencias = new Map<string, Promise<void>>();

async function conferir(id: string) {
  const pedido = await prisma.pedido.findUnique({ where: { id }, include: {
    pagamentos: { where: { status: 'APROVADO' }, select: { idPagamentoMp: true }, orderBy: { criadoEm: 'desc' } },
  } });
  // Mantém os erros de inexistência, duplicata e status na escrita condicional da entrega.
  if (!pedido || pedido.status !== 'APROVADO' || pedido.kitEntregueEm) return;
  try {
    const idPagamento = pedido.idPagamento ?? pedido.pagamentos?.[0]?.idPagamentoMp;
    if (!idPagamento || !pedido.idPreferencia) throw new Error('Inscrição sem referência de pagamento verificável.');
    const pagamento = await new Payment(mp).get({ id: idPagamento });
    const preferencia = await new Preference(mp).get({ preferenceId: pedido.idPreferencia });
    validarPagamentoRecebido(pedido, pagamento, preferencia.collector_id);
    if (pagamento.status !== 'approved') {
      // Atualiza o estado e os dados de estorno pelo mesmo fluxo idempotente do webhook.
      await processarWebhookPagamento(idPagamento);
      throw new EntregaKitError('Pagamento não está aprovado no provedor. A entrega não foi registrada; atualize a consulta.', 409);
    }
    // Não escreve timestamps de uma aprovação inalterada: preserva a versão conferida pelo atendente.
    // A escrita seguinte ainda exige status aprovado, kit não entregue e a versão original.
  } catch (erro) {
    if (erro instanceof EntregaKitError) throw erro;
    console.error('Falha na conferência financeira antes da entrega:', descreverErroPagamento(erro));
    throw new EntregaKitError('Não foi possível confirmar o pagamento agora. A entrega não foi registrada. Tente novamente.', 503);
  }
}

// Somente chamadas simultâneas compartilham a consulta; não há cache de aprovação para uma entrega futura.
export function conferirPagamentoParaEntrega(id: string): Promise<void> {
  const atual = conferencias.get(id);
  if (atual) return atual;
  const tarefa = conferir(id).finally(() => { conferencias.delete(id); });
  conferencias.set(id, tarefa);
  return tarefa;
}
