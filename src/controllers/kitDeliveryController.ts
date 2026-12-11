import type { Request, Response } from 'express';
import { confirmarEntregaKit, EntregaKitError, validarIdPedidoKit } from '../services/kitDeliveryService.js';
import { gerarComprovantePedidoAdmin } from '../services/paymentService.js';

export async function baixarKitAdmin(req: Request, res: Response) {
  try {
    const pedido = await confirmarEntregaKit(String(req.params.id), req.body?.esperadoAtualizadoEm);
    return res.json({ message: 'KIT APROVADO — entrega registrada.', ...pedido });
  } catch (error) {
    if (error instanceof EntregaKitError) return res.status(error.status).json({ erro: error.message });
    console.error('Erro ao registrar entrega do kit:', error);
    return res.status(500).json({ erro: 'Não foi possível registrar a entrega. Consulte o CPF novamente antes de tentar outra vez.' });
  }
}

export async function comprovanteKitAdmin(req: Request, res: Response) {
  try {
    const id = String(req.params.id);
    validarIdPedidoKit(id);
    const { pdf, numeroInscricao } = await gerarComprovantePedidoAdmin(id);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="comprovante-inscricao-${numeroInscricao}.pdf"`);
    return res.send(pdf);
  } catch (error) {
    if (error instanceof EntregaKitError) return res.status(error.status).json({ erro: error.message });
    if (error instanceof Error) {
      if (error.message === 'Pedido não encontrado.') return res.status(404).json({ erro: error.message });
      if (error.message === 'O comprovante fica disponível após a confirmação do pagamento.'
        || error.message === 'A inscrição ainda está sendo confirmada. Tente novamente em instantes.') {
        return res.status(409).json({ erro: error.message });
      }
    }
    console.error('Erro ao carregar comprovante administrativo:', error);
    return res.status(500).json({ erro: 'Não foi possível carregar o comprovante.' });
  }
}
