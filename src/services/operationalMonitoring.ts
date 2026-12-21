import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import type { RequestHandler } from 'express';

type Origem = 'publico' | 'painel' | 'webhook' | 'saude' | 'PAGAMENTO' | 'RECONCILIAR' | 'CONFERIR' | 'COMPROVANTE' | 'interno';
type Contexto = { origem: Origem; requestId?: string };
type Contador = { total: number; falhas: number; duracaoTotalMs: number; duracaoMaxMs: number };
const contexto = new AsyncLocalStorage<Contexto>();
const metodos = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'HEAD']);

export function comOrigemMonitorada<T>(origem: Origem, operacao: () => T): T {
  return contexto.run({ origem }, operacao);
}

// Somente dimensões controladas pelo código entram nos resumos. Nunca guardar payloads ou URLs recebidas.
export class MonitoramentoOperacional {
  private contadores = new Map<string, Contador>();
  private inicio = Date.now();
  private logsHttp = 0;
  private omitidosHttp = 0;
  private cpuAnterior = process.cpuUsage();

  constructor(private escrever: (linha: string) => void = linha => console.info(linha)) {}

  emitir(evento: string, dados: object) {
    // Falha de observabilidade não pode interromper checkout, webhook ou worker.
    try { this.escrever(JSON.stringify({ evento, timestamp: new Date().toISOString(), pid: process.pid, ...dados })); }
    catch { /* O processamento de negócio continua mesmo se a saída de logs falhar. */ }
  }

  registrar(chave: string, duracaoMs: number, falha = false) {
    // Limite de memória mesmo diante de muitas combinações de status/rotas.
    if (!this.contadores.has(chave) && this.contadores.size >= 256) chave = 'outros';
    const contador = this.contadores.get(chave) ?? { total: 0, falhas: 0, duracaoTotalMs: 0, duracaoMaxMs: 0 };
    contador.total++;
    contador.falhas += Number(falha);
    contador.duracaoTotalMs += duracaoMs;
    contador.duracaoMaxMs = Math.max(contador.duracaoMaxMs, duracaoMs);
    this.contadores.set(chave, contador);
  }

  middleware(): RequestHandler {
    return (req, res, next) => {
      const origem: Origem = req.path === '/health' ? 'saude'
        : req.path.startsWith('/webhooks/') ? 'webhook'
        : req.path.startsWith('/admin/') ? 'painel' : 'publico';
      const requestId = randomUUID();
      const inicio = performance.now();
      const metodo = metodos.has(req.method) ? req.method : 'OUTRO';
      res.setHeader('X-Request-Id', requestId);
      let registrado = false;
      const concluir = () => {
        if (registrado) return;
        registrado = true;
        const duracaoMs = Math.round(performance.now() - inicio);
        // req.route.path é o template Express, sem CPF, slug, ID ou query string enviados pelo cliente.
        const rota = typeof req.route?.path === 'string' ? req.route.path : '<sem_rota>';
        const status = res.writableFinished ? res.statusCode : 499;
        this.registrar(`http|${origem}|${metodo}|${rota}|${status}`, duracaoMs, status >= 500 || status === 499);
        if (origem === 'saude') return;
        if (this.logsHttp++ < 120) this.emitir('http_request', { requestId, origem, metodo, rota, status, duracaoMs });
        else this.omitidosHttp++;
      };
      res.once('finish', concluir);
      res.once('close', concluir);
      contexto.run({ origem, requestId }, next);
    };
  }

  resumo() {
    const agora = Date.now();
    const cpu = process.cpuUsage();
    const atividade = Array.from(this.contadores, ([grupo, contador]) => ({
      grupo, total: contador.total, falhas: contador.falhas,
      duracaoMediaMs: Math.round(contador.duracaoTotalMs / contador.total),
      duracaoMaxMs: Math.round(contador.duracaoMaxMs),
    }));
    this.emitir('monitoramento_resumo', {
      janelaMs: agora - this.inicio, atividade, logsHttpOmitidos: this.omitidosHttp,
      memoriaRssBytes: process.memoryUsage().rss,
      cpuMs: Math.round((cpu.user - this.cpuAnterior.user + cpu.system - this.cpuAnterior.system) / 1000),
    });
    this.contadores.clear();
    this.inicio = agora;
    this.cpuAnterior = cpu;
    this.logsHttp = 0;
    this.omitidosHttp = 0;
  }
}

export const monitoramento = new MonitoramentoOperacional();

// Conta operações lógicas do SDK; retries internos do SDK não são requisições HTTP de entrada.
export function monitorarClienteMp<T extends object>(cliente: T, recurso: 'Payment' | 'Preference' | 'MerchantOrder' | 'PaymentRefund'): T {
  const operacoes = new Set(['get', 'search', 'create', 'cancel', 'update']);
  return new Proxy(cliente, {
    get(alvo, propriedade, receiver) {
      const valor = Reflect.get(alvo, propriedade, receiver);
      if (typeof propriedade !== 'string' || !operacoes.has(propriedade) || typeof valor !== 'function') return valor;
      return async (...args: unknown[]) => {
        const inicio = performance.now();
        const origem = contexto.getStore()?.origem ?? 'interno';
        let falha = false;
        try { return await Reflect.apply(valor, alvo, args); }
        catch (erro) { falha = true; throw erro; }
        finally { monitoramento.registrar(`mercadopago|${origem}|${recurso}.${propriedade}`, performance.now() - inicio, falha); }
      };
    },
  });
}
