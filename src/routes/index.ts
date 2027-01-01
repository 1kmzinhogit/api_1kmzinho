import { ajustarEquipe, sugerirEquipes } from "../controllers/teamController.js";
import { obterPedidoAdmin, excluirPedidoTesteAdmin, verificarPagamentoAdmin } from "../controllers/adminPedidoController.js";
import { salvarNumeroPeitoAdmin, baixarKitAdmin, comprovanteKitAdmin, eventosEntregaKitAdmin, reiniciarEntregaTesteAdmin } from "../controllers/kitDeliveryController.js";
import { editarKitAdmin, repassarInscricaoAdmin } from '../controllers/orderManagementController.js';
import { listarConfiguracaoEventos } from "../controllers/eventoAdminController.js";
import { Router } from "express";
import { consultarStatusPagamento } from '../controllers/paymentStatusController.js';
import * as catalogo from '../controllers/catalogController.js';
import {
  atualizarStatusSolicitacaoReembolso,
  cancelarPagamento,
  checkout,
  baixarComprovantePedido,
  consultarPorCpf,
  listarStatusLotes,
  validarCupomCheckout,
  listarSolicitacoesReembolso,
  reembolso,
  solicitarReembolso,
} from "../controllers/paymentController.js";
import { cadastrarEventoLotes } from "../controllers/eventoAdminController.js";
import {
  pesquisarParticipantesRelatorio,
  relatorioExcelPorEvento,
  relatorioEquipes,
  relatorioPDFIndividual,
  relatorioPorEvento,
  relatorioPorLote,
} from "../controllers/reportController.js";
import { handleWebhook } from "../webhooks/mercadoPago.js";
import { loginAdmin, logoutAdmin, sessaoAdmin } from "../controllers/adminAuthController.js";
import {
  balancoMensalAdmin,
  evolucaoVendasAdmin,
  listarEventosAdmin,
  listarPedidosAdmin,
  resumoAdmin,
} from "../controllers/adminDashboardController.js";
import { exigirSessaoAdmin } from "../services/adminAuthService.js";
import { alterarStatusCupomAdmin, listarCorridasCuponsAdmin, listarCuponsAdmin, salvarCupomAdmin } from "../controllers/cupomAdminController.js";

import { exigirSessaoPainel, consultarAcessoEquipe, salvarAcessoEquipe, excluirAcessoEquipe } from '../services/teamAccessService.js';
import { identificarOperadorKit } from '../services/kitOperatorService.js';
import { listarAprovacoesKits } from '../services/kitDeliveryAudit.js';
import { resumoEntregasKits } from '../services/kitDeliverySummary.js';

const router = Router();

router.get("/health", (_req, res) => {
  res.setHeader('X-Process-Role', res.app.locals.processRole ?? 'all');
  res.setHeader('X-Process-Layout', res.app.locals.processLayout ?? 'standalone');
  res.setHeader('X-Payment-Delivery-Check', 'required');
  res.setHeader('X-Operational-Monitoring', 'v1');
  res.setHeader('X-Team-Reports', 'v2');
  return res.status(200).json({ ok: true });
});

// Pagamento
router.get("/catalogo/equipes", sugerirEquipes);
router.post("/checkout", checkout);
router.post("/cupons/validar", validarCupomCheckout);
router.get("/lotes/status", listarStatusLotes);
router.get('/pagamentos/status', consultarStatusPagamento);
router.get('/catalogo/corridas', catalogo.listPublic);
router.get('/catalogo/corridas/:slug', catalogo.listPublic);
router.get('/catalogo/midias/:id', catalogo.media);
router.get('/catalogo/numero-peito', catalogo.bibAvailability);
router.get('/catalogo/disponibilidade', catalogo.availability);

// Painel administrativo (sessão por cookie httpOnly)
router.post("/admin/auth/login", loginAdmin);
router.use("/admin", exigirSessaoPainel);
router.post('/admin/auth/identificacao', identificarOperadorKit);
router.get('/admin/entrega-kits/aprovacoes', exigirSessaoAdmin, listarAprovacoesKits);
router.get('/admin/entrega-kits/resumo', exigirSessaoAdmin, resumoEntregasKits);
router.get('/admin/acesso-equipe', consultarAcessoEquipe);
router.post('/admin/acesso-equipe', salvarAcessoEquipe);
router.put('/admin/acesso-equipe/:accessId', salvarAcessoEquipe);
router.delete('/admin/acesso-equipe/:accessId', excluirAcessoEquipe);
router.get('/admin/catalogo/corridas', catalogo.listAdmin);
router.post('/admin/catalogo/corridas', catalogo.save);
router.put('/admin/catalogo/corridas/:id', catalogo.save);
router.post('/admin/catalogo/corridas/:id/publicar', catalogo.publish);
router.post('/admin/catalogo/corridas/:id/despublicar', catalogo.unpublish);
router.delete('/admin/catalogo/corridas/:id', catalogo.remove);
router.post('/admin/catalogo/corridas/:id/restaurar', catalogo.restore);
router.post('/admin/catalogo/midias', catalogo.upload);
router.post("/admin/auth/logout", logoutAdmin);
router.get("/admin/auth/session", sessaoAdmin);
router.get("/admin/auth/sessao", sessaoAdmin);
router.get('/admin/entrega-kits/eventos', eventosEntregaKitAdmin);
router.post('/admin/entrega-kits/teste/reiniciar', reiniciarEntregaTesteAdmin);
router.get("/admin/pedidos/:id", obterPedidoAdmin);
router.post("/admin/pedidos/:id/verificar-pagamento", verificarPagamentoAdmin);
router.patch("/admin/pedidos/:id/numero-peito", salvarNumeroPeitoAdmin);
router.patch("/admin/pedidos/:id/kit", baixarKitAdmin);
router.patch('/admin/pedidos/:id/dados-kit', editarKitAdmin);
router.post('/admin/pedidos/:id/repasse', repassarInscricaoAdmin);
router.get("/admin/pedidos/:id/comprovante", comprovanteKitAdmin);
router.delete("/admin/pedidos/:id/teste", excluirPedidoTesteAdmin);
router.get("/admin/inscricoes", listarPedidosAdmin);
router.get("/admin/dashboard/eventos", exigirSessaoAdmin, listarEventosAdmin);
router.get("/admin/dashboard/resumo", exigirSessaoAdmin, resumoAdmin);
router.get("/admin/dashboard/balanco-mensal", balancoMensalAdmin);
router.get("/admin/dashboard/evolucao", evolucaoVendasAdmin);
router.get("/admin/dashboard/pedidos", exigirSessaoAdmin, listarPedidosAdmin);
router.get("/admin/eventos/lotes", listarConfiguracaoEventos);
router.post("/admin/eventos/lotes", cadastrarEventoLotes);
router.get("/admin/cupons", listarCuponsAdmin);
router.get("/admin/cupons/corridas", listarCorridasCuponsAdmin);
router.post("/admin/cupons", salvarCupomAdmin);
router.patch("/admin/cupons/:id/ativo", alterarStatusCupomAdmin);
router.get("/admin/relatorios/:nomeEvento/excel", relatorioExcelPorEvento);
router.get("/admin/relatorios/:nomeEvento/equipes", relatorioEquipes);
router.patch("/admin/relatorios/:nomeEvento/equipes", exigirSessaoAdmin, ajustarEquipe);
router.get("/admin/relatorios/:nomeEvento/participantes", pesquisarParticipantesRelatorio);
router.get("/admin/relatorios/:nomeEvento/participantes/:idPedido/pdf", relatorioPDFIndividual);
router.get("/pedidos/consulta", consultarPorCpf);
router.post("/pedidos/comprovante", baixarComprovantePedido);
router.post("/pedidos/:idPedido/comprovante", baixarComprovantePedido);
router.post("/pedidos/:idPedido/solicitar-reembolso", solicitarReembolso);
router.post("/pedidos/:idPedido/cancelamento", cancelarPagamento);
router.post("/pedidos/:idPedido/reembolso", reembolso);
router.get("/reembolsos/solicitacoes", listarSolicitacoesReembolso);
router.patch("/reembolsos/solicitacoes/:idSolicitacao", atualizarStatusSolicitacaoReembolso);

// Webhooks
router.post("/webhooks/mercadopago", handleWebhook);

// Relatórios PDF (exigem a sessão criada pelo login administrativo)
router.get("/relatorio/:nomeEvento/pdf", exigirSessaoAdmin, relatorioPorEvento);
router.get("/relatorio/:nomeEvento/lote/:lote/pdf", exigirSessaoAdmin, relatorioPorLote);

export default router;
