// Um timer referenciado mantém o worker vivo mesmo quando a fila está vazia.
// Parar cancela novas execuções e aguarda a operação que já assumiu uma tarefa.
export function iniciarTarefaPeriodica(operacao: () => Promise<unknown>, intervalo: number, aoFalhar: (erro: unknown) => void) {
  if (!Number.isInteger(intervalo) || intervalo <= 0 || intervalo > 2147483647) {
    throw new Error('Intervalo da tarefa periódica deve ser um inteiro entre 1 e 2147483647.');
  }
  let parada = false;
  let pendente: Promise<void> | undefined;
  function executar() {
    if (parada || pendente) return;
    pendente = Promise.resolve().then(operacao).then(() => {}, aoFalhar).finally(() => { pendente = undefined; });
  }
  const timer = setInterval(executar, intervalo);
  executar();
  return async () => {
    parada = true;
    clearInterval(timer);
    await pendente;
  };
}
