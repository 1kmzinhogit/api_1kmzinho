import type { Request, Response } from 'express';
import { salvarNumeroPeito, confirmarEntregaKit, EntregaKitError, validarIdPedidoKit } from '../services/kitDeliveryService.js';
import { gerarComprovantePedidoAdmin } from '../services/paymentService.js';
import { listarEventosDashboard } from '../services/adminDashboardService.js';
import { EVENTO_TESTE_KITS, comprovanteParticipanteTesteKit, participanteTesteKit, participantesTesteKits, reiniciarTesteKits, informacoesTesteKits } from '../services/kitDeliveryTestService.js';

export async function eventosEntregaKitAdmin(_req: Request, res: Response) {
  try {
    const eventos = await listarEventosDashboard();
    const todos = [...eventos, { nomeEvento: EVENTO_TESTE_KITS, lotes: [], somentePainel: true,
      cpfsTeste: participantesTesteKits.map(order => order.cpf), ...informacoesTesteKits }];
    return res.json({ eventos: res.locals.teamEvent ? todos.filter(evento => evento.nomeEvento === res.locals.teamEvent) : todos });
  } catch (error) {
    console.error('Erro ao listar eventos de entrega:', error);
    return res.status(500).json({ erro: 'Não foi possível carregar os eventos de entrega.' });
  }
}

export async function reiniciarEntregaTesteAdmin(req: Request, res: Response) {
  try {
    return res.json({ message: 'Entregas, edições e repasses do evento de teste reiniciados.', ...await reiniciarTesteKits(req.body?.confirmacao) });
  } catch (error) {
    if (error instanceof EntregaKitError) return res.status(error.status).json({ erro: error.message });
    console.error('Erro ao reiniciar teste de entrega:', error);
    return res.status(500).json({ erro: 'Não foi possível reiniciar o teste de entrega.' });
  }
}

export async function salvarNumeroPeitoAdmin(req: Request, res: Response) {
  try {
    return res.json(await salvarNumeroPeito(String(req.params.id), req.body?.esperadoAtualizadoEm, req.body?.numeroPeito));
  } catch (error) {
    if (error instanceof EntregaKitError) return res.status(error.status).json({ erro: error.message });
    console.error('Erro ao salvar número de peito:', error);
    return res.status(500).json({ erro: 'Não foi possível salvar o número de peito.' });
  }
}

export async function baixarKitAdmin(req: Request, res: Response) {
  try {
    const pedido = await confirmarEntregaKit(String(req.params.id), req.body?.esperadoAtualizadoEm, res.locals.operadorEntrega, req.body?.recebedorTerceiro, req.body?.numeroPeito);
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
    const { pdf, numeroInscricao } = participanteTesteKit(id)
      ? await comprovanteParticipanteTesteKit(id) : await gerarComprovantePedidoAdmin(id);
    res.setHeader('Cache-Control', 'no-store');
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
