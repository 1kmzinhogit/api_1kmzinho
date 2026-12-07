import { PrismaClient } from "@prisma/client";

declare global {
  // eslint-disable-next-line no-var
  var prismaGlobal: PrismaClient | undefined;
}

export function limitarConexoesBanco(valor: string | undefined) {
  if (!valor) return undefined;
  let url: URL;
  try {
    url = new URL(valor);
    if (!['postgres:', 'postgresql:'].includes(url.protocol)) throw new Error();
  } catch {
    throw new Error('DATABASE_URL deve ser uma URL PostgreSQL válida.');
  }
  const limite = Number(url.searchParams.get('connection_limit'));
  url.searchParams.set('connection_limit', Number.isInteger(limite) && limite > 0 && limite <= 3 ? String(limite) : '3');
  url.searchParams.set('pool_timeout', '20');
  return url.toString();
}

export const prisma =
  global.prismaGlobal ??
  new PrismaClient({
    datasourceUrl: limitarConexoesBanco(process.env.DATABASE_URL),
    transactionOptions: { maxWait: 20_000 },
    log:
      process.env.NODE_ENV === "development"
        ? ["query", "error", "warn"]
        : ["error"],
  });

global.prismaGlobal = prisma;
