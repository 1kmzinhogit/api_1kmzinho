import { type Request, type Response } from "express";
import { CatalogError } from '../services/catalogService.js';
import * as servicoPagamento from "../services/paymentService.js";
import { sessaoAdminValida } from "../services/adminAuthService.js";
import { CheckoutFilaCheiaError } from "../services/checkoutQueue.js";
import { CheckoutPagamentoIndisponivelError } from "../services/paymentErrors.js";

export async function checkout(req: Request, res: Response) {
  try {
    const payload = req.body;

    if (
      !payload?.kitId ||
      !payload?.cpf ||
      !payload?.contato ||
      !payload?.email ||
      !payload?.nomeNaCamisa ||
      !payload?.dataNascimento ||
      !payload?.nomePessoa ||
      !payload?.corCamisa
    ) {
      return res
        .status(400)
        .json({ erro: "Informe kitId, e-mail e os dados obrigatórios do participante." });
    }

    const resultado = await servicoPagamento.criarPedido(payload);

    return res.status(200).json(resultado);
  } catch (error: unknown) {
    if (error instanceof CatalogError) return res.status(error.status).json({ erro: error.message });
    if (error instanceof CheckoutPagamentoIndisponivelError) {
      res.setHeader("Retry-After", "120");
      return res.status(503).json({
        erro: error.message,
        codigo: "PAGAMENTO_TEMPORARIAMENTE_INDISPONIVEL",
      });
    }

    if (error instanceof CheckoutFilaCheiaError) {
      res.setHeader("Retry-After", "5");
      return res.status(503).json({ erro: error.message, codigo: "FILA_CHECKOUT_CHEIA" });
    }

    console.error("Erro ao criar pedido:", error);

    if (error instanceof Error) {
      if (error.message.includes("Cupom atingiu o limite")) {
        return res.status(409).json({ erro: error.message });
      }
      if (
        error.message.includes("kitId inválido") ||
        error.message.includes("kitId não pertence") ||
        error.message.includes("e-mail válido") ||
        error.message.includes("distância personalizada") ||
        error.message.includes("Cupom inválido") ||
        error.message.includes("Cupom com desconto") ||
        error.message.includes("Cupom não encontrado") ||
        error.message.includes("Cupom está inativo") ||
        error.message.includes("Cupom não é válido") ||
        error.message.includes("Cupom expirou") ||
        error.message.includes("Cupom atingiu o limite")
      ) {
        return res.status(400).json({ erro: error.message });
      }

      if (
        error.message.includes("Já existe uma compra") ||
        error.message.includes("Lote esgotado") ||
        error.message.includes("Lote ainda") ||
        error.message.includes("Lote encerrado") ||
        error.message.includes("Vagas esgotadas")
      ) {
        return res.status(409).json({ erro: error.message });
      }
    }

    return res.status(500).json({ erro: "Erro ao processar pagamento." });
  }
}

export async function validarCupomCheckout(req: Request, res: Response) {
  try {
    const kitId = typeof req.body?.kitId === "string" ? req.body.kitId.trim() : "";
    const cupom = typeof req.body?.cupom === "string" ? req.body.cupom.trim() : "";
    const categoria = req.body?.categoria;

    if (!kitId || !cupom || !["MASCULINO", "FEMININO", "MAIOR_60", "LGBTQIA", "PCD"].includes(categoria)) {
      return res.status(400).json({ erro: "Informe corrida, categoria e cupom." });
    }

    return res.status(200).json(await servicoPagamento.validarCupomCheckout({
      kitId,
      categoria,
      cupom,
    }));
  } catch (error: unknown) {
    if (error instanceof Error) {
      if (error.message.includes("não encontrado")) return res.status(404).json({ erro: error.message });
      return res.status(400).json({ erro: error.message });
    }
    console.error("Erro ao validar cupom:", error);
    return res.status(500).json({ erro: "Não foi possível validar o cupom." });
  }
}

export async function consultarPorCpf(req: Request, res: Response) {
  res.setHeader('Cache-Control', 'no-store');
  try {
    const cpf = typeof req.query.cpf === "string" ? req.query.cpf : "";
    const email = typeof req.query.email === "string" ? req.query.email : "";

    if (!cpf || !email) {
      return res.status(400).json({ erro: "Informe o CPF e o e-mail cadastrado na compra." });
    }

    const pedidos = await servicoPagamento.consultarPedidosPorCpf(cpf, email);

    return res.status(200).json({ pedidos });
  } catch (error: unknown) {
    console.error("Erro ao consultar pedidos por CPF:", error);

    if (
      error instanceof Error
      && (error.message.includes("CPF inválido") || error.message.includes("e-mail válido"))
    ) {
      return res.status(400).json({ erro: error.message });
    }

    return res.status(500).json({ erro: "Erro ao consultar pedidos." });
  }
}

export async function baixarComprovantePedido(req: Request, res: Response) {
  try {
    const idPedidoParam = Array.isArray(req.params.idPedido)
      ? req.params.idPedido[0]
      : req.params.idPedido;
    const idPedido = idPedidoParam || (typeof req.body?.idPedido === "string" ? req.body.idPedido.trim() : "");
    const cpf = typeof req.body?.cpf === "string" ? req.body.cpf : "";
    const email = typeof req.body?.email === "string" ? req.body.email.trim() : "";

    if (!idPedido || !cpf || !email) {
      return res.status(400).json({ erro: "Informe o CPF e o e-mail cadastrado na compra." });
    }

    const { pdf, numeroInscricao } = await servicoPagamento.gerarComprovantePedidoCliente({
      idPedido,
      cpf,
      email,
    });

    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="comprovante-inscricao-${String(numeroInscricao).padStart(4, "0")}.pdf"`
    );
    res.setHeader("Content-Length", String(pdf.length));
    return res.status(200).send(pdf);
  } catch (error: unknown) {
    if (error instanceof Error) {
      if (error.message.includes("não encontrado")) {
        return res.status(404).json({ erro: error.message });
      }
      if (
        error.message.includes("CPF inválido") ||
        error.message.includes("e-mail válido") ||
        error.message.includes("disponível após") ||
        error.message.includes("ainda está sendo confirmada")
      ) {
        return res.status(400).json({ erro: error.message });
      }
    }
    console.error("Erro ao gerar comprovante do pedido:", error);
    return res.status(500).json({ erro: "Não foi possível gerar o comprovante agora." });
  }
}

export async function listarStatusLotes(req: Request, res: Response) {
  try {
    const nomeEvento =
      typeof req.query.nomeEvento === "string" ? req.query.nomeEvento.trim() : undefined;
    const lotes = await servicoPagamento.listarStatusLotes(nomeEvento || undefined);

    return res.status(200).json({ lotes });
  } catch (error: unknown) {
    console.error("Erro ao listar status dos lotes:", error);

    return res.status(500).json({ erro: "Erro ao listar status dos lotes." });
  }
}

export async function solicitarReembolso(req: Request, res: Response) {
  try {
    const idPedido = Array.isArray(req.params.idPedido)
      ? req.params.idPedido[0]
      : req.params.idPedido;
    const cpf = typeof req.body?.cpf === "string" ? req.body.cpf : "";
    const emailContato =
      typeof req.body?.emailContato === "string" ? req.body.emailContato.trim() : "";
    const observacao =
      typeof req.body?.observacao === "string" ? req.body.observacao.trim() : undefined;

    if (!idPedido || !cpf || !emailContato) {
      return res.status(400).json({
        erro: "Informe idPedido, CPF e e-mail de contato para solicitar reembolso.",
      });
    }

    const resultado = await servicoPagamento.solicitarReembolsoPedido({
      idPedido,
      cpf,
      emailContato,
      observacao,
    });

    return res.status(200).json(resultado);
  } catch (error: unknown) {
    console.error("Erro ao solicitar reembolso:", error);

    if (error instanceof Error) {
      if (error.message.includes("não encontrado")) {
        return res.status(404).json({ erro: error.message });
      }

      if (
        error.message.includes("CPF inválido") ||
        error.message.includes("e-mail válido") ||
        error.message.includes("Compra não foi efetuada") ||
        error.message.includes("Pedido ainda") ||
        error.message.startsWith("Reembolso indisponível:") ||
        error.message.includes("Prazo de")
      ) {
        return res.status(400).json({ erro: error.message });
      }

      return res.status(502).json({ erro: error.message });
    }

    return res.status(500).json({ erro: "Erro ao solicitar reembolso." });
  }
}

export async function listarSolicitacoesReembolso(req: Request, res: Response) {
  try {
    const autorizado = validarTokenAdmin(req);

    if (!autorizado.ok) {
      return res.status(autorizado.status).json({ erro: autorizado.erro });
    }

    const status = typeof req.query.status === "string" ? req.query.status : "PENDENTE";
    const solicitacoes = await servicoPagamento.listarSolicitacoesReembolso(status);

    return res.status(200).json(solicitacoes.map((solicitacao) => ({
      id: solicitacao.idSolicitacao,
      nome: solicitacao.pedido.nomePessoa,
      email: solicitacao.emailContato,
      nomeEvento: solicitacao.pedido.nomeEvento,
      lote: solicitacao.pedido.lote,
      motivo: solicitacao.observacao,
      status: solicitacao.statusSolicitacao,
      criadoEm: solicitacao.criadoEm,
    })));
  } catch (error: unknown) {
    console.error("Erro ao listar solicitações de reembolso:", error);

    return res.status(500).json({ erro: "Erro ao listar solicitações de reembolso." });
  }
}

export async function atualizarStatusSolicitacaoReembolso(req: Request, res: Response) {
  try {
    const autorizado = validarTokenAdmin(req);

    if (!autorizado.ok) {
      return res.status(autorizado.status).json({ erro: autorizado.erro });
    }

    const idSolicitacao = Array.isArray(req.params.idSolicitacao)
      ? req.params.idSolicitacao[0]
      : req.params.idSolicitacao;
    const status = typeof req.body?.status === "string" ? req.body.status : "";

    if (!idSolicitacao || !status) {
      return res.status(400).json({ erro: "Informe idSolicitacao e status." });
    }

    const solicitacao = await servicoPagamento.atualizarStatusSolicitacaoReembolso({
      idSolicitacao,
      status,
    });

    return res.status(200).json({ solicitacao });
  } catch (error: unknown) {
    console.error("Erro ao atualizar solicitação de reembolso:", error);

    if (error instanceof Error) {
      if (error.message.includes("não encontrada")) {
        return res.status(404).json({ erro: error.message });
      }

      if (error.message.includes("Status de solicitação inválido")) {
        return res.status(400).json({ erro: error.message });
      }
    }

    return res.status(500).json({ erro: "Erro ao atualizar solicitação de reembolso." });
  }
}

export async function reembolso(req: Request, res: Response) {
  try {
    const autorizado = validarTokenAdmin(req);

    if (!autorizado.ok) {
      return res.status(autorizado.status).json({ erro: autorizado.erro });
    }

    const amount = req.body?.amount;
    const idPedido = Array.isArray(req.params.idPedido)
      ? req.params.idPedido[0]
      : req.params.idPedido;

    const resultado = await servicoPagamento.reembolsarPedido({
      idPedido,
      amount: amount === undefined ? undefined : Number(amount),
    });

    return res.status(200).json(resultado);
  } catch (error: unknown) {
    console.error("Erro ao reembolsar pedido:", error);

    if (error instanceof Error) {
      if (
        error.message.includes("não encontrado") ||
        error.message.includes("não possui pagamento")
      ) {
        return res.status(404).json({ erro: error.message });
      }

      if (
        error.message.includes("Apenas pedidos aprovados") ||
        error.message.includes("Valor de reembolso") ||
        error.message.startsWith("Reembolso indisponível:") ||
        error.message.includes("Prazo de")
      ) {
        return res.status(400).json({ erro: error.message });
      }

      return res.status(502).json({ erro: error.message });
    }

    return res.status(500).json({ erro: "Erro ao reembolsar pedido." });
  }
}

export async function cancelarPagamento(req: Request, res: Response) {
  try {
    const autorizado = validarTokenAdmin(req);

    if (!autorizado.ok) {
      return res.status(autorizado.status).json({ erro: autorizado.erro });
    }

    const idPedido = Array.isArray(req.params.idPedido)
      ? req.params.idPedido[0]
      : req.params.idPedido;

    const resultado = await servicoPagamento.cancelarPagamentoPendente({ idPedido });

    return res.status(200).json(resultado);
  } catch (error: unknown) {
    console.error("Erro ao cancelar pagamento:", error);

    if (error instanceof Error) {
      if (
        error.message.includes("não encontrado") ||
        error.message.includes("não possui pagamento")
      ) {
        return res.status(404).json({ erro: error.message });
      }

      if (
        error.message.includes("Apenas pedidos pendentes") ||
        error.message.includes("não pode ser cancelado")
      ) {
        return res.status(400).json({ erro: error.message });
      }

      return res.status(502).json({ erro: error.message });
    }

    return res.status(500).json({ erro: "Erro ao cancelar pagamento." });
  }
}

function validarTokenAdmin(req: Request):
  | { ok: true }
  | { ok: false; status: number; erro: string } {
  if (sessaoAdminValida(req)) return { ok: true };

  const tokenConfigurado = process.env.REEMBOLSO_ADMIN_TOKEN;
  const authorization = req.headers.authorization;
  const headerAdminToken = req.headers["x-admin-token"];
  const tokenRecebido = authorization?.startsWith("Bearer ")
    ? authorization.slice("Bearer ".length)
    : Array.isArray(headerAdminToken)
      ? headerAdminToken[0]
      : headerAdminToken;

  if (!tokenConfigurado) {
    return { ok: false, status: 500, erro: "Token de reembolso não configurado." };
  }

  if (tokenRecebido !== tokenConfigurado) {
    return { ok: false, status: 401, erro: "Não autorizado." };
  }

  return { ok: true };
}
