import type { ChildProcess } from 'node:child_process';

type Sinais = Pick<NodeJS.EventEmitter, 'on' | 'removeListener'>;

// Se um filho parar inesperadamente, encerra o conjunto para a plataforma reiniciá-lo.
// Isso evita uma API aparentemente saudável enquanto a fila fica sem consumidor.
export function supervisionarProcessos(
  criarFilho: (papel: 'api' | 'worker') => ChildProcess,
  sinais: Sinais,
  prazo: number,
): Promise<number> {
  return new Promise(resolve => {
    const ativos = new Map<ChildProcess, string>();
    let criando = true;
    let encerrando = false;
    let falhou = false;
    let concluido = false;
    let limite: ReturnType<typeof setTimeout> | undefined;

    const concluir = () => {
      if (criando || ativos.size || concluido) return;
      concluido = true;
      if (limite) clearTimeout(limite);
      sinais.removeListener('SIGTERM', aoTerminar);
      sinais.removeListener('SIGINT', aoInterromper);
      console.info(`Supervisor encerrado; codigo=${falhou ? 1 : 0}`);
      resolve(falhou ? 1 : 0);
    };
    const encerrar = (sinal: NodeJS.Signals) => {
      if (encerrando) return;
      encerrando = true;
      console.info(`Supervisor encerrando filhos; sinal=${sinal}`);
      // Os filhos têm seu próprio prazo; o supervisor concede margem para sua saída.
      limite = setTimeout(() => {
        falhou = true;
        console.error('Supervisor excedeu prazo; encerrando filhos restantes.');
        for (const filho of ativos.keys()) filho.kill('SIGKILL');
      }, prazo + 2000);
      for (const filho of ativos.keys()) filho.kill(sinal);
      concluir();
    };
    const aoTerminar = () => encerrar('SIGTERM');
    const aoInterromper = () => encerrar('SIGINT');
    const terminou = (filho: ChildProcess, codigo: number | null, sinal: NodeJS.Signals | null) => {
      const papel = ativos.get(filho);
      if (!ativos.delete(filho)) return;
      if (!encerrando || codigo !== 0) falhou = true;
      console.info(`Subprocesso encerrado; papel=${papel}; codigo=${codigo}; sinal=${sinal}`);
      if (!encerrando) encerrar('SIGTERM');
      concluir();
    };

    sinais.on('SIGTERM', aoTerminar);
    sinais.on('SIGINT', aoInterromper);
    for (const papel of ['api', 'worker'] as const) {
      if (encerrando) break;
      try {
        const filho = criarFilho(papel);
        ativos.set(filho, papel);
        filho.once('exit', (codigo, sinal) => terminou(filho, codigo, sinal));
        filho.once('error', () => {
          console.error(`Falha ao iniciar subprocesso; papel=${papel}`);
          terminou(filho, 1, null);
        });
        console.info(`Subprocesso iniciado; papel=${papel}; pid=${filho.pid}`);
      } catch {
        falhou = true;
        console.error(`Falha ao criar subprocesso; papel=${papel}`);
        encerrar('SIGTERM');
      }
    }
    criando = false;
    concluir();
  });
}
