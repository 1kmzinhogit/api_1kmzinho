import { prisma } from '../config/db.js';

// Compartilha apenas os nomes entre os dois agendadores e os consumidores da fila.
let cache: { dia: string; expira: number; nomes: Set<string> } | undefined;

export async function eventosEncerradosParaPagamento() {
  const agora = Date.now();
  const dia = new Date(agora - 3 * 3600_000).toISOString().slice(0, 10);
  if (cache && cache.dia === dia && agora < cache.expira) return cache.nomes;

  const eventos = await prisma.$queryRaw<Array<{ nome: string }>>`
    SELECT lower(trim(nome)) AS nome FROM catalogo_eventos
    WHERE COALESCE(publicado, ultima_publicacao)->>'modalidade' = 'PRESENCIAL'
      AND COALESCE(publicado, ultima_publicacao)->>'data' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
      AND COALESCE(publicado, ultima_publicacao)->>'data' < ${dia}
  `;
  const nomes = new Set(eventos.map(evento => evento.nome));
  // Corrida anterior ao catálogo.
  if (dia > '2026-12-17') {
    nomes.add('km solidário');
    nomes.add('km solidario');
  }
  cache = { dia, expira: agora + 30_000, nomes };
  return nomes;
}

export async function eventoEncerradoParaPagamento(nome: string) {
  return (await eventosEncerradosParaPagamento()).has(nome.trim().toLowerCase());
}
