import type { Request, Response } from 'express';
import { EntregaKitError } from '../services/kitDeliveryService.js';
import { alterarInscricaoAdmin } from '../services/orderManagementService.js';

function handle(mode: 'edit' | 'transfer') {
  return async (req: Request, res: Response) => {
    try {
      return res.json(await alterarInscricaoAdmin(String(req.params.id), req.body, mode));
    } catch (error) {
      if (error instanceof EntregaKitError) return res.status(error.status).json({ erro: error.message });
      console.error('Falha no atendimento administrativo do pedido', { id: String(req.params.id), mode });
      return res.status(500).json({ erro: 'Não foi possível salvar. Consulte o pedido novamente antes de tentar outra vez.' });
    }
  };
}
export const editarKitAdmin = handle('edit');
export const repassarInscricaoAdmin = handle('transfer');
