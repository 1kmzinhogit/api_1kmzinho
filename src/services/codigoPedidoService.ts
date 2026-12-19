import { type PrismaClient } from "@prisma/client";

type PrismaTransaction = Omit<
  PrismaClient,
  "$connect" | "$disconnect" | "$on" | "$transaction" | "$use" | "$extends"
>;

export async function gerarCodigoPedido(
  prisma: PrismaClient | PrismaTransaction,
  nomeEvento: string,
  lote: string
) {
  // A migração inicializa o contador pelo maior código existente. O incremento
  // participa da transação do pedido e o PostgreSQL serializa somente este lote.
  const [contador] = await prisma.$queryRaw<Array<{ sequencial: bigint }>>`
    INSERT INTO contadores_codigo_pedido (nome_evento, lote, sequencial)
    VALUES (${nomeEvento}, ${lote}, 1)
    ON CONFLICT (nome_evento, lote) DO UPDATE
      SET sequencial = contadores_codigo_pedido.sequencial + 1
    RETURNING sequencial`;
  if (!contador) throw new Error("Não foi possível gerar o código do pedido.");
  const prefixo = extrairNumeroLote(lote).toString().padStart(2, "0");
  return `${prefixo}${contador.sequencial.toString().padStart(2, "0")}`;
}

function extrairNumeroLote(lote: string) {
  const encontrado = lote.match(/\d+/);

  if (!encontrado) {
    return 1n;
  }

  return BigInt(encontrado[0]);
}
