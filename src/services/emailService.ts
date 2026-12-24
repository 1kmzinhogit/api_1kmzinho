import nodemailer from "nodemailer";
import {
  formatarNumeroInscricao, numeroPeitoComprovante,
  gerarPDFComprovante,
  type DadosComprovante,
} from "./comprovanteService.js";

const emailUsuario = process.env.EMAIL_USUARIO ?? process.env.EMAIL_USER;
const emailSenha = process.env.EMAIL_SENHA ?? process.env.EMAIL_PASSWORD;
const emailOrganizador =
  process.env.EMAIL_ORGANIZADOR ?? process.env.EMAIL_DESTINO ?? emailUsuario;
const emailTimeoutMs = Number(process.env.EMAIL_TIMEOUT_MS ?? 15000);

const transporter = nodemailer.createTransport({
  service: "gmail",
  auth: {
    user: emailUsuario,
    pass: emailSenha,
  },
  connectionTimeout: emailTimeoutMs,
  greetingTimeout: emailTimeoutMs,
  socketTimeout: emailTimeoutMs,
});

export type ResumoCamisasRelatorio = {
  totalCamisas: number;
  camisas: Array<{
    tamanho: string;
    cor: string;
    quantidade: number;
  }>;
  atletas: Array<{
    nome: string;
    tamanho: string;
    cor: string;
  }>;
};

export async function enviarRelatorioKits(
  pdfBuffer: Buffer,
  nomeEvento: string,
  lote: string,
  totalKits: number,
  resumo?: ResumoCamisasRelatorio,
  destinatario: string = emailOrganizador ?? ""
) {
  validarConfiguracaoEmail(destinatario);

  await transporter.sendMail({
    from: `"API 1km" <${emailUsuario}>`,
    to: destinatario,
    subject: `📦 Kits prontos — ${nomeEvento} | ${lote}`,
    html: `
      <h2>Relatório de Kits — ${lote} encerrado!</h2>
      <p>O <strong>${lote}</strong> do evento <strong>${nomeEvento}</strong> foi encerrado.</p>
      <p>Total de kits aprovados neste lote: <strong>${totalKits}</strong></p>
      ${resumo ? montarHtmlResumoCamisas(resumo) : ""}
      <p>O PDF com todos os kits está anexado a este e-mail.</p>
      <br/>
      <small>Enviado automaticamente pela API 1km</small>
    `,
    attachments: [
      {
        filename: `kits-${nomeEvento}-${lote}.pdf`.replace(/\s+/g, "_"),
        content: pdfBuffer,
        contentType: "application/pdf",
      },
    ],
  });
}

export async function enviarSolicitacaoReembolso(params: {
  idPedido: string;
  codigoPedido: string | null;
  nomeEvento: string;
  lote: string;
  distancia: string;
  nomePessoa: string;
  cpf: string;
  contato: string;
  emailContato: string;
  total: number;
  dataCompra: Date;
  dataLimiteReembolso: Date;
  prazoReembolsoDias: number;
  eventoComDataAlterada: boolean;
  observacao?: string;
}) {
  validarConfiguracaoEmail(emailOrganizador);

  await transporter.sendMail({
    from: `"API 1km" <${emailUsuario}>`,
    to: emailOrganizador,
    replyTo: params.emailContato,
    subject: `Solicitacao de reembolso - ${params.nomeEvento} - ${params.codigoPedido ?? params.idPedido}`,
    html: `
      <h2>Solicitacao de reembolso</h2>
      <p>Um participante solicitou reembolso pelo site.</p>

      <h3>Pedido</h3>
      <ul>
        <li><strong>ID:</strong> ${escaparHtml(params.idPedido)}</li>
        <li><strong>Codigo:</strong> ${escaparHtml(params.codigoPedido ?? "-")}</li>
        <li><strong>Evento:</strong> ${escaparHtml(params.nomeEvento)}</li>
        <li><strong>Lote:</strong> ${escaparHtml(params.lote)}</li>
        <li><strong>Distancia:</strong> ${escaparHtml(params.distancia)}</li>
        <li><strong>Total:</strong> R$ ${params.total.toFixed(2)}</li>
      </ul>

      <h3>Participante</h3>
      <ul>
        <li><strong>Nome:</strong> ${escaparHtml(params.nomePessoa)}</li>
        <li><strong>CPF:</strong> ${escaparHtml(params.cpf)}</li>
        <li><strong>Contato salvo:</strong> ${escaparHtml(params.contato)}</li>
        <li><strong>E-mail informado:</strong> ${escaparHtml(params.emailContato)}</li>
      </ul>

      <h3>Janela de reembolso</h3>
      <ul>
        <li><strong>Data da compra:</strong> ${formatarData(params.dataCompra)}</li>
        <li><strong>Data limite:</strong> ${formatarData(params.dataLimiteReembolso)}</li>
        <li><strong>Prazo:</strong> ${params.prazoReembolsoDias} dias</li>
        <li><strong>Evento com data alterada:</strong> ${params.eventoComDataAlterada ? "Sim" : "Nao"}</li>
      </ul>

      ${
        params.observacao
          ? `<h3>Observacao</h3><p>${escaparHtml(params.observacao)}</p>`
          : ""
      }

      <p>Processe o reembolso pelo Mercado Pago. Quando o Mercado Pago enviar o webhook de refund, a API atualizara o pedido para CANCELADO.</p>
      <br/>
      <small>Enviado automaticamente pela API 1km</small>
    `,
  });
}

export async function enviarComprovanteInscricao(
  dados: DadosComprovante & { email: string }
) {
  validarConfiguracaoEmail(dados.email);
  const pdfBuffer = await gerarPDFComprovante(dados);
  const numeroFormatado = formatarNumeroInscricao(dados.numeroInscricao);

  await transporter.sendMail({
    from: `"1KMzinho" <${emailUsuario}>`,
    to: dados.email,
    subject: `Inscrição confirmada #${numeroFormatado} — ${dados.nomeEvento}`,
    html: `
      <div style="font-family: Arial, sans-serif; max-width: 620px; margin: auto; color: #222;">
        <div style="background: #123e63; color: #fff; padding: 24px;">
          <h1 style="margin: 0; font-size: 24px;">1KMzinho</h1>
          <p style="margin: 7px 0 0;">Comprovante eletrônico de inscrição</p>
        </div>
        <div style="padding: 24px; border: 1px solid #e2e7eb;">
          <h2 style="color: #123e63; margin-top: 0;">Pagamento confirmado!</h2>
          <p>Olá, <strong>${escaparHtml(dados.nomePessoa)}</strong>.</p>
          <p>Seu pagamento foi confirmado e sua inscrição está garantida.</p>
          <p style="font-size: 20px;"><strong>Nº da sua inscrição: ${numeroFormatado}</strong></p>
          <p>Número de peito: ${numeroPeitoComprovante(dados)}</p>
          <ul>
            <li><strong>Evento:</strong> ${escaparHtml(dados.nomeEvento)}</li>
            <li><strong>Distância:</strong> ${escaparHtml(dados.distancia)}</li>
            <li><strong>Kit / lote:</strong> ${escaparHtml(dados.lote)}</li>
            <li><strong>Categoria:</strong> ${escaparHtml(dados.categoria)}</li>
            <li><strong>Código do pedido:</strong> ${escaparHtml(dados.codigoPedido ?? "-")}</li>
            <li><strong>Total pago:</strong> R$ ${dados.total.toFixed(2).replace(".", ",")}</li>
          </ul>
          <p>Seu comprovante em PDF está anexado. Você pode baixá-lo ou imprimi-lo quando precisar.</p>
          <p>Compra realizada pela plataforma <strong>1KMzinho</strong>.</p>
        </div>
      </div>
    `,
    attachments: [
      {
        filename: `comprovante-inscricao-${numeroFormatado}.pdf`,
        content: pdfBuffer,
        contentType: "application/pdf",
      },
    ],
  });
}

function validarConfiguracaoEmail(destinatario?: string) {
  if (!emailUsuario || !emailSenha || !destinatario) {
    throw new Error(
      "Configuração de e-mail incompleta. Verifique EMAIL_USER, EMAIL_PASSWORD e EMAIL_DESTINO no Render."
    );
  }
}

function formatarData(data: Date): string {
  return new Intl.DateTimeFormat("pt-BR", {
    dateStyle: "short",
    timeStyle: "short",
    timeZone: "America/Sao_Paulo",
  }).format(data);
}

function montarHtmlResumoCamisas(resumo: ResumoCamisasRelatorio): string {
  const linhasCamisas = resumo.camisas
    .map(
      (item) => `
        <tr>
          <td style="padding: 6px 10px; border-bottom: 1px solid #ddd;">${escaparHtml(item.tamanho)}</td>
          <td style="padding: 6px 10px; border-bottom: 1px solid #ddd;">${escaparHtml(item.cor)}</td>
          <td style="padding: 6px 10px; border-bottom: 1px solid #ddd; text-align: right;">${item.quantidade}</td>
        </tr>
      `
    )
    .join("");

  const linhasAtletas = resumo.atletas
    .map(
      (atleta) => `
        <tr>
          <td style="padding: 6px 10px; border-bottom: 1px solid #eee;">${escaparHtml(atleta.nome)}</td>
          <td style="padding: 6px 10px; border-bottom: 1px solid #eee;">${escaparHtml(atleta.tamanho)}</td>
          <td style="padding: 6px 10px; border-bottom: 1px solid #eee;">${escaparHtml(atleta.cor)}</td>
        </tr>
      `
    )
    .join("");

  return `
    <h3>Resumo de camisas</h3>
    <p><strong>TOTAL ${resumo.totalCamisas} camisas</strong></p>
    <table cellpadding="0" cellspacing="0" style="border-collapse: collapse; width: 100%; max-width: 520px;">
      <thead>
        <tr>
          <th align="left" style="padding: 6px 10px; border-bottom: 2px solid #bbb;">Tamanho</th>
          <th align="left" style="padding: 6px 10px; border-bottom: 2px solid #bbb;">Cor</th>
          <th align="right" style="padding: 6px 10px; border-bottom: 2px solid #bbb;">Quantidade</th>
        </tr>
      </thead>
      <tbody>${linhasCamisas}</tbody>
    </table>

    <h3>Atletas inscritos</h3>
    <table cellpadding="0" cellspacing="0" style="border-collapse: collapse; width: 100%; max-width: 720px;">
      <thead>
        <tr>
          <th align="left" style="padding: 6px 10px; border-bottom: 2px solid #bbb;">Nome</th>
          <th align="left" style="padding: 6px 10px; border-bottom: 2px solid #bbb;">Tamanho</th>
          <th align="left" style="padding: 6px 10px; border-bottom: 2px solid #bbb;">Cor</th>
        </tr>
      </thead>
      <tbody>${linhasAtletas}</tbody>
    </table>
    <br/>
  `;
}

function escaparHtml(valor: string): string {
  return valor
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}
