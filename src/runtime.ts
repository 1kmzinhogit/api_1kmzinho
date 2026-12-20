export type PapelProcesso = 'api' | 'worker' | 'all';
export type Encerrar = () => Promise<void>;

export function resolverPapelProcesso(argumento?: string, ambiente?: string): PapelProcesso {
  const papel = argumento ?? ambiente ?? 'all';
  if (papel !== 'api' && papel !== 'worker' && papel !== 'all') {
    throw new Error('PROCESS_ROLE deve ser api, worker ou all.');
  }
  return papel;
}

export function lerPrazoEncerramento(valor?: string): number {
  const prazo = Number(valor ?? 25000);
  if (!Number.isInteger(prazo) || prazo < 100 || prazo > 250000) {
    throw new Error('SHUTDOWN_TIMEOUT_MS deve ser um inteiro entre 100 e 250000.');
  }
  return prazo;
}

export async function iniciarRuntime(papel: PapelProcesso, dependencias: {
  conectar: () => Promise<void>;
  desconectar: Encerrar;
  iniciarApi: () => Promise<Encerrar>;
  iniciarWorker: () => Promise<Encerrar>;
}): Promise<Encerrar> {
  const encerramentos: Encerrar[] = [];
  let encerrando: Promise<void> | undefined;
  const encerrar = () => encerrando ??= (async () => {
    // Interrompe novas entradas em todos os componentes antes de fechar o banco.
    const resultados = await Promise.allSettled(encerramentos.map(parar => parar()));
    await dependencias.desconectar();
    const falha = resultados.find(resultado => resultado.status === 'rejected');
    if (falha?.status === 'rejected') throw falha.reason;
  })();
  try {
    await dependencias.conectar();
    if (papel !== 'worker') encerramentos.push(await dependencias.iniciarApi());
    if (papel !== 'api') encerramentos.push(await dependencias.iniciarWorker());
    return encerrar;
  } catch (erro) {
    await encerrar().catch(() => {});
    throw erro;
  }
}
