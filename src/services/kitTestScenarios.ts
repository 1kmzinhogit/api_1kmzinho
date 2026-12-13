// Dados sintéticos exclusivos do evento interno; não criam compras ou cobranças.
function cpfComDigitos(base: string) {
  let cpf = base;
  for (let size = 9; size <= 10; size++) {
    const sum = [...cpf].reduce((total, digit, index) => total + Number(digit) * (size + 1 - index), 0);
    cpf += String((sum * 10) % 11 % 10);
  }
  return cpf;
}

const nomes = ['Ana', 'Bruno', 'Carla', 'Diego', 'Elisa', 'Felipe', 'Gabriela', 'Hugo', 'Isabela', 'João', 'Laura', 'Marcos'];
export const cenariosTesteAtendimento = Array.from({ length: 60 }, (_, index) => {
  const numero = index + 97;
  const sequencia = String(index + 1).padStart(2, '0');
  const status: 'APROVADO' | 'PENDENTE' | 'REJEITADO' | 'CANCELADO' = index < 48 ? 'APROVADO' : index < 56 ? 'PENDENTE' : index < 58 ? 'REJEITADO' : 'CANCELADO';
  return {
    numero, nomePessoa: `${nomes[index % nomes.length]} Teste Atendimento ${sequencia}`,
    cpf: String(numero).padStart(11, '0'), codigoPedido: `TESTE-ATENDIMENTO-${sequencia}`,
    status, numeroCamisa: ['P', 'M', 'G', 'GG', 'XG'][index % 5]!,
    corCamisa: ['Azul', 'Branca', 'Preta'][index % 3]!,
    equipe: `Equipe Teste ${index % 4 + 1}`, distancia: ['5KM', '10KM', '15KM'][index % 3]!,
    nomeNaCamisa: `TESTE ${sequencia}`,
    nomeNovoTitular: `Novo Titular Teste ${sequencia}`,
    cpfNovoTitular: cpfComDigitos(`901${String(index + 1).padStart(6, '0')}`),
    emailNovoTitular: `titular.teste${sequencia}@example.invalid`,
    dataNascimentoNovoTitular: `1990-${String(index % 12 + 1).padStart(2, '0')}-15`,
    contatoNovoTitular: '00000000000',
  };
});

export const cpfsRepasseTeste = ['90000000175', '90000000256', '90000000337', ...cenariosTesteAtendimento.map(item => item.cpfNovoTitular)];
