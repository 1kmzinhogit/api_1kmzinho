# Integração do painel administrativo React

Este documento é para o projeto React do painel. O painel consome esta API; ele **não** deve acessar o Supabase diretamente.

## Conferência de pagamentos e horários

Se a fila rejeitar `CONFERIR` com SQLSTATE `23514`, execute `npm run pagamentos:fila:migrar` no ambiente do banco. A migração `20261207000001_fila_conferencia` amplia a restrição de tipos sem apagar tarefas ou alterar pagamentos. O comando completo `pagamentos:precisao:migrar` também inclui esta etapa. Não modifique migrações já aplicadas.

O teste de integração `src/services/paymentQueueMigration.test.mjs` usa `TEST_DATABASE_URL` e cria apenas tabelas temporárias. Ele reproduz a rejeição no esquema antigo e verifica migração repetida, tarefas preservadas, inserção real de `CONFERIR` pelo serviço e rejeição de tipos inválidos. Sem essa variável, o teste é marcado como ignorado.

O cliente Prisma da API usa até três conexões por processo, respeitando limites menores já configurados em `DATABASE_URL`. Consultas excedentes aguardam na fila FIFO nativa por até vinte segundos; transações também podem esperar até vinte segundos para iniciar. A fila persistente `fila_pagamentos` mantém as tarefas de pagamento e suas novas tentativas. Não há outra fila de aplicação.

Esse limite é aplicado no código, sem precisar editar senhas ou trocar o modo/porta do Supabase. Após publicar, reinicie/reimplante a API para encerrar o pool antigo. Cada processo/instância tem seu próprio pool: serviços adicionais e processos locais continuam compartilhando o limite total do banco. `DIRECT_URL` permanece reservado às ferramentas de banco. Nenhuma migração é necessária para este ajuste de conexões.

Antes de publicar esta versão da API, execute `npm run pagamentos:precisao:migrar` no ambiente com o banco correto, depois `npx prisma generate` e `npm run build`. A migração é aditiva e pode ser repetida: preserva criação/status dos pedidos e recupera a primeira aprovação válida já salva nas respostas do Mercado Pago. Não envia e-mails.

Os pedidos retornados na lista e no detalhe incluem:

- `aprovadoEm`: aprovação real informada pelo Mercado Pago, quando disponível.
- `dataPagamento` e `dataPagamentoEstimada`: data usada no gerenciamento e indicação explícita de estimativa no histórico sem aprovação recuperável.
- `pagamentoVerificadoEm`: última tentativa de consulta, incluindo falhas.
- `pagamentoSincronizadoEm`: última atualização válida do pagamento no banco.
- `resultadoVerificacaoPagamento`: `APROVADO`, `PENDENTE`, `REJEITADO`, `CANCELADO`, `NAO_LOCALIZADO` ou `ERRO`; `null` significa ainda não consultado.

`POST /admin/pedidos/:id/verificar-pagamento`, corpo `{}`, exige a mesma sessão administrativa e devolve o detalhe atualizado. Erros: `400` para ID inválido, `404` para pedido inexistente, `502` para falha na consulta. Falha e ausência de resultados não aprovam nem cancelam pedidos. A confirmação continua validando referência, valor, moeda e recebedor.

A checagem usa o ID conhecido, a referência com paginação e, se necessário, as ordens do checkout. Os pendentes recentes mantêm a recuperação automática existente. O histórico ainda não verificado é conferido em lotes de até dez pedidos por minuto, em fila separada; pagamentos conhecidos são revistos diariamente. Uma falha recebe novas tentativas e alerta no log após três falhas consecutivas. Compras já aprovadas não reenviam comprovantes nessa recuperação.

A busca geral do Mercado Pago cobre os últimos doze meses. Para registros mais antigos, a recuperação depende da resposta já guardada e da disponibilidade de consulta por ID. Horários são enviados em ISO e o painel os exibe em `America/Sao_Paulo`, com segundos. Comprovantes permanecem com o formato anterior.

## Variável do React

No `.env` do projeto React:

```env
VITE_API_URL=https://sua-api.onrender.com
```

Não use no React `DATABASE_URL`, `DIRECT_URL`, `MP_ACCESS_TOKEN`, `EMAIL_PASSWORD`, `EVENTOS_ADMIN_TOKEN` ou `REEMBOLSO_ADMIN_TOKEN`.

## Variáveis da API

Configure no ambiente desta API:

```env
FRONTEND_URL=https://site-publico.com
ADMIN_FRONTEND_URL=https://painel.seudominio.com
ADMIN_PASSWORD=uma_senha_forte
ADMIN_SECRET_KEY=um_segredo_longo_e_aleatorio
ADMIN_AUTH_ENABLED=true
```

`ADMIN_FRONTEND_URL` deve ser a origem exata do projeto React, sem barra no final. Em produção, a sessão usa cookie `HttpOnly`, `Secure` e `SameSite=None`.

## Requisições

Use `credentials: "include"` em todas as chamadas, pois a sessão administrativa fica em cookie.

```ts
const apiUrl = import.meta.env.VITE_API_URL;

async function api(path: string, options: RequestInit = {}) {
  const response = await fetch(`${apiUrl}${path}`, {
    ...options,
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
      ...options.headers,
    },
  });

  const body = await response.json().catch(() => null);
  if (!response.ok) throw new Error(body?.erro ?? "Erro ao consultar a API.");
  return body;
}
```

## Autenticação

### Login

```ts
await api("/admin/auth/login", {
  method: "POST",
  body: JSON.stringify({ password: senha }),
});
```

Resposta:

```json
{ "authenticated": true, "expiresAt": "2026-07-27T20:00:00.000Z" }
```

Erros: `401` para senha inválida; `500` se a autenticação não estiver configurada na API.

### Sessão

```ts
const sessao = await api("/admin/auth/session");
// { authenticated: true, expiresAt: "..." }
```

Sem uma sessão válida, a rota retorna `401` com
`{ "authenticated": false, "erro": "Sessão administrativa inválida ou expirada." }`.
O caminho legado `/admin/auth/sessao` continua disponível.

### Logout

```ts
await api("/admin/auth/logout", { method: "POST" });
```

As sessões expiram em 8 horas. As rotas do dashboard retornam `401` caso não exista sessão válida.

## Dashboard

### Eventos

```ts
const { eventos } = await api("/admin/dashboard/eventos");
```

Resposta:

```json
{
  "eventos": [
    {
      "nomeEvento": "Juntos Rumo ao Céu",
      "distancias": ["5km"],
      "totalLotes": 2,
      "lotesAtivos": 2
    }
  ]
}
```

### Resumo e métricas

```ts
const params = new URLSearchParams({
  nomeEvento: "Juntos Rumo ao Céu",
  dataInicio: "2026-07-01T00:00:00.000Z",
  dataFim: "2026-07-31T23:59:59.999Z",
});
const resumo = await api(`/admin/dashboard/resumo?${params}`);
```

Filtros opcionais: `nomeEvento`, `dataInicio` e `dataFim` em ISO 8601. O período considera a data de criação do pedido.

`resumo.resumo` contém:

```txt
inscricoesAprovadas
pedidosPendentes
pedidosRejeitados
pedidosCancelados
valorArrecadado
valorInscricoes
valorTaxas
ticketMedio
```

`resumo.lotes` combina capacidade/vagas atuais com vendas e valores do período selecionado. Os campos do período terminam em `Periodo`, por exemplo `vendasAprovadasPeriodo` e `valorArrecadadoPeriodo`.

`resumo.distanciasSelecionadas` lista as distâncias escolhidas nos pedidos aprovados, usando o mesmo valor salvo no comprovante. Cada item contém `nomeEvento` e `distancia` (por exemplo, `{ nomeEvento: "Corrida", distancia: "3.5KM" }`). A lista respeita os filtros de evento e período.

### Balanço mensal

`GET /admin/dashboard/balanco-mensal?mes=2026-11&pagina=1` exige sessão administrativa.

- `mes`: obrigatório, formato `AAAA-MM`; `pagina`: inteiro positivo, padrão `1`.
- Retorna `total` de tickets, `valorTotal`, `eventos` com tickets e valor por evento, `vendas` paginadas, `datasEstimadas`, `pagina`, `limite` (50), `totalPaginas` e `atualizadoEm`.
- Cada pedido/inscrição conta uma vez, independentemente das tentativas de pagamento ou itens adicionais.
- Considera somente pedidos atualmente `APROVADO`; cancelados e reembolsados ficam de fora.
- Usa `date_approved` do pagamento, no fuso `America/Sao_Paulo`, com início inclusivo e fim exclusivo do mês.
- Sem data de aprovação histórica, usa o registro do pagamento ou a criação do pedido. Esses tickets têm `dataEstimada: true`.
- `valorTotal` corresponde ao total pago pelos compradores, incluindo taxas; não representa comissão ou repasse líquido.
- As métricas e o resumo por evento abrangem o mês inteiro, mesmo ao trocar a página da lista.

### Confirmação de exclusão de pedido de teste

`DELETE /admin/pedidos/:id/teste` exige `codigoPedido`, `nomeEvento`, `lote`, `confirmacao: "EXCLUIR TESTE"` e `fraseConfirmacao: "excluir pedido"` no JSON. A frase deve ser digitada no painel, além do código e da caixa de confirmação. Confirmações ausentes ou divergentes retornam `400`.

Publique API e painel juntos: a API passa a exigir o novo campo de confirmação. Essas alterações não exigem migração de banco.

### Inscrições paginadas

```ts
const pedidos = await api(
  "/admin/inscricoes?nomeEvento=Juntos%20Rumo%20ao%20C%C3%A9u&status=APROVADO&pagina=1&limite=100"
);
```

O caminho legado `/admin/dashboard/pedidos` continua disponível.

Filtros opcionais:

```txt
nomeEvento
lote
equipe
cpf: CPF completo, com ou sem pontuação (correspondência exata)
email: e-mail completo, correspondência exata sem diferenciar maiúsculas
dataNascimento: AAAA-MM-DD; corresponde também a DD/MM/AAAA armazenado
nomeAproximado: 3 a 120 caracteres; aceita partes, acentos e pequenos erros de digitação
numeroCamisa
numeroInscricao
status: PENDENTE | APROVADO | REJEITADO | CANCELADO
busca: nome, e-mail, equipe ou código do pedido
dataInicio: data `YYYY-MM-DD` ou ISO 8601 (aplicada desde o início do dia)
dataFim: data `YYYY-MM-DD` ou ISO 8601 (aplicada até o fim do dia)
pagina: padrão 1
limite: padrão 20, máximo 100
```

Resposta:

```json
{
  "pagina": 1,
  "limite": 100,
  "total": 1,
  "totalPaginas": 1,
  "pedidos": []
}
```

Para consultar mais de 100 registros, incremente `pagina` até `totalPaginas`.
Cada pedido inclui número de inscrição, status, participante, e-mail, contato, evento,
distância, lote, categoria, equipe, tamanho/cor de camisa, valores, data de compra e
data de envio do comprovante, itens da compra e `kitEntregueEm` (nulo enquanto não entregue).
CPF e data de nascimento são retornados nas consultas com cpf, email, dataNascimento ou nomeAproximado, para conferir a identidade antes da entrega.

A busca por nome compara IDs e nomes no servidor antes da contagem e paginação; seu custo cresce com o total de inscrições dos eventos selecionados. Os detalhes permanecem paginados. Não exige extensão ou migração no banco. Publique frontend e API juntos para disponibilizar as novas modalidades.

O evento fictício de entrega mantém consulta exclusiva pelo CPF fictício, conforme seu fluxo existente.

### Entrega de kits

O painel usa `/entrega-kits`, com o mesmo login administrativo. Todas as mesas
consultam as mesmas inscrições; não há divisão por perfil, equipe ou lote.
O botão Pesquisar por permite escolher CPF, nascimento, e-mail ou nome aproximado. A consulta não aplica período de compra e atualiza automaticamente a cada
3 segundos enquanto a tela está ativa, inclusive após reconectar ou voltar à aba.

- `GET /admin/inscricoes?cpf=12345678900&nomeEvento=Corrida`: reutiliza a consulta acima; evento é opcional.
- `GET /admin/pedidos/:id/comprovante`: retorna o mesmo PDF da sacola de compras, usando o mesmo gerador e dados.
- `PATCH /admin/pedidos/:id/kit`, corpo `{}`: registra a entrega e retorna `{ id, kitEntregueEm, message }`.
- `GET /admin/entrega-kits/eventos`: lista eventos reais e o evento fictício reservado à tela de entrega.
- `POST /admin/entrega-kits/teste/reiniciar`, corpo `{ "confirmacao": "REINICIAR TESTE DE ENTREGA" }`: reinicia apenas as entregas fictícias.

As rotas exigem sessão administrativa. A baixa aceita somente pagamento `APROVADO`
e `kitEntregueEm` nulo, em uma única escrita condicional no banco. Duas mesas podem
consultar o mesmo participante; apenas uma consegue registrar a entrega. Uma
segunda tentativa retorna HTTP 409 e preserva a data original. O status financeiro
permanece inalterado. O painel exibe `KIT APROVADO` após a entrega.

Preparação local (com `DATABASE_URL` e `DIRECT_URL` apontando para banco de teste):

```sh
npm run kits:migrar
npm run prisma:generate
npm run test:kits
npm run build
```

A migração adiciona `pedidos.kit_entregue_em`, sem marcar inscrições antigas
como entregues, e cria `entregas_kits_teste` para guardar somente as datas de entregas fictícias.
Antes de publicar a API, a coluna e a tabela precisam existir no banco de destino.
Os testes automatizados usam cliente de banco falso e não executam migrações nem
contatam pagamentos reais.

O evento `TESTE INTERNO — Entrega de kits` aparece apenas na lista administrativa de
entrega. O conjunto atual reproduz os 96 registros da Silvetes copiados em 08/12/2026:
68 aprovados, 24 pendentes, 1 rejeitado e 3 cancelados. Preserva kits, distâncias,
categorias, valores e opções de camisa, com nomes e CPFs fictícios (`00000000001`
a `00000000096`). A tela mostra exemplos calculados por status e a data da cópia.
A origem não tem tamanho de camisa informado; nenhum tamanho foi inventado.
Não são criados pedidos, pagamentos, lotes públicos ou comprovantes;
indicadores financeiros e filas de pagamento usam os dados reais existentes.

Para testar várias mesas, consulte o mesmo CPF fictício em mais de uma sessão e confirme
a entrega ao mesmo tempo. Uma resposta deve ser 200; as demais retornam 409. A consulta
seguinte preserva a data da primeira baixa. A opção de reinício limpa apenas os IDs
fictícios conhecidos e permite repetir o teste.

## Relatórios

As rotas de PDF exigem a mesma sessão administrativa por cookie usada pelo painel.
Sem uma sessão válida, a API responde `401`.

Baixar PDF de evento:

```ts
window.open(`${apiUrl}/relatorio/${encodeURIComponent(nomeEvento)}/pdf`, "_blank");
```

Baixar PDF de lote:

```ts
window.open(
  `${apiUrl}/relatorio/${encodeURIComponent(nomeEvento)}/lote/${encodeURIComponent(lote)}/pdf`,
  "_blank"
);
```

## Cupons de desconto

O painel pode cadastrar cupons sem acessar o banco. Todas estas rotas usam a
sessão administrativa por cookie (`credentials: "include"`).

### Corridas disponíveis

```ts
const { corridas } = await api<string[]>("/admin/cupons/corridas");
```

Use a lista em um campo de seleção. Ela inclui eventos com lotes cadastrados.

### Listar cupons

```ts
const { cupons } = await api<{ cupons: Cupom[] }>("/admin/cupons");
```

### Criar cupom

```ts
await api("/admin/cupons", {
  method: "POST",
  body: JSON.stringify({
    codigo: "CORRE10",
    nomeEvento: "Corrida 1KM 2026",
    desconto: 10,
    limiteUsos: 100, // opcional; null remove o limite
    validadeAte: "2026-12-31T23:59:59-03:00", // ISO 8601 opcional; null remove a validade
  }),
});
```

O desconto é um valor fixo em reais; se superar o valor da inscrição, ele é
limitado ao valor da inscrição. `limiteUsos` deve ser um inteiro positivo ou
`null`; `validadeAte` deve ser uma data ISO 8601 com fuso (`Z` ou offset) ou
`null`. A validade é comparada pelo instante representado no fuso enviado. O
código aceita letras, números, hífen e sublinhado (3 a 40 caracteres) e é salvo
em maiúsculas. Para editar, envie também `id` no mesmo endpoint; omitir ou enviar
`null` remove cada limite opcional. O limite editado não pode ficar abaixo dos
usos já consumidos. Para ativar/desativar, use:

```ts
await api(`/admin/cupons/${id}/ativo`, {
  method: "PATCH",
  body: JSON.stringify({ ativo: false }),
});
```

Tipos mínimos para a interface:

```ts
type Cupom = {
  id: string;
  codigo: string;
  nomeEvento: string;
  desconto: number;
  limiteUsos: number | null;
  validadeAte: string | null;
  usos: number;
  ativo: boolean;
  criadoEm: string;
};
```

No formulário de inscrição, envie o código informado pelo cliente como campo
opcional `cupom` no `POST /checkout`. A API valida se existe, está ativo e
pertence ao evento escolhido; preços e desconto são calculados no servidor.
Pedidos retornam `codigoCupom` e `descontoCupom` na listagem admin. `usos` conta
somente pedidos `APROVADO`; pendentes, rejeitados e cancelados não consomem uso.
O webhook confirma a aprovação e valida o limite dentro de uma transação
serializada pelo código do cupom, de modo que compras simultâneas não ultrapassem
o limite. Pedidos antigos continuam sem limite e sem validade.

Para validar o código antes de criar o pedido, o site pode chamar a rota pública
`POST /cupons/validar` com `kitId`, `categoria` (`MASCULINO`, `FEMININO`,
`MAIOR_60`, `LGBTQIA` ou `PCD`) e `cupom`. A resposta inclui `codigoCupom`,
`valorIngresso`, `descontoCupom`, `taxaServico` e `total`. Essa chamada não cria
pedido nem reserva o cupom; o `POST /checkout` valida novamente ao concluir a
compra e retorna `codigoCupom`, `descontoCupom` e `total` aplicados.

Exemplo copiável para usar na área do checkout do frontend:

```ts
type CupomValidado = {
  codigoCupom: string;
  valorIngresso: number;
  descontoCupom: number;
  taxaServico: number;
  total: number;
};

async function validarCupomNoCheckout(params: {
  kitId: string;
  categoria: "MASCULINO" | "FEMININO" | "MAIOR_60" | "LGBTQIA" | "PCD";
  cupom: string;
}): Promise<CupomValidado> {
  const response = await fetch(`${import.meta.env.VITE_API_URL}/cupons/validar`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(params),
  });
  const body = await response.json().catch(() => null);
  if (!response.ok) throw new Error(body?.erro ?? "Não foi possível validar o cupom.");
  return body as CupomValidado;
}

// Ao clicar em “Aplicar cupom” na tela:
const validacao = await validarCupomNoCheckout({ kitId, categoria, cupom });
setCupomAplicado(validacao);

// Exibir na tela (valores retornados pela API):
// validacao.valorIngresso, validacao.descontoCupom,
// validacao.taxaServico e validacao.total

// No envio final do checkout, incluir o mesmo código no payload:
const pedido = await api("/checkout", {
  method: "POST",
  body: JSON.stringify({ ...dadosParticipante, kitId, categoria, cupom: validacao.codigoCupom }),
});
```

Limpe `cupomAplicado` se o usuário trocar o lote (`kitId`), categoria ou o
código. A tela deve exibir os valores da resposta da API e tratar `body.erro`
quando a validação retornar `400` (inativo, expirado, limite esgotado ou corrida
incorreta). O checkout valida novamente, pois a disponibilidade pode mudar entre
a validação e o envio do pedido.

O componente React independente [`CupomCheckout.tsx`](./CupomCheckout.tsx)
renderiza o campo de código, botão **Aplicar**, mensagens de erro e resumo do
desconto/total retornado pela API. Coloque o componente dentro da área do
checkout e encaminhe o código validado ao payload final:

```tsx
const [cupomAplicado, setCupomAplicado] = useState<CupomValidado | null>(null);

<CupomCheckout
  apiUrl={import.meta.env.VITE_API_URL}
  kitId={kitSelecionado.id}
  categoria={categoria}
  onCupomChange={setCupomAplicado}
/>

// Ao montar os dados para POST /checkout:
const payload = {
  ...dadosParticipante,
  kitId: kitSelecionado.id,
  categoria,
  ...(cupomAplicado ? { cupom: cupomAplicado.codigoCupom } : {}),
};
```

O componente invalida o cupom aplicado se o código mudar. Se o lote ou a
categoria puderem mudar na mesma tela, limpe também `cupomAplicado` ao mudar
qualquer um desses campos.

## Regras visuais recomendadas

- Validar sessão antes de abrir o dashboard; em caso de `401`, mostrar login.
- Usar TanStack Query e atualizar resumo/eventos a cada 30 segundos.
- Exibir valores com `Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" })`.
- Tratar `401` redirecionando para a tela de login.
- Não exibir tokens ou credenciais no navegador.

## Resumo de assessorias e equipes por evento

Usar a sessão do painel e codificar o nome do evento com `encodeURIComponent`.

- `GET /admin/relatorios/:nomeEvento/equipes?formato=pdf` baixa o ranking com gráfico de barras.
- `GET /admin/relatorios/:nomeEvento/equipes` baixa o Excel com resumo e grafias, sem dados individuais.
- `GET /admin/relatorios/:nomeEvento/excel` inclui essas abas e a coluna Equipe agrupada na lista de participantes.

Cada pedido aprovado conta uma inscrição. Sem pedidos aprovados, a API retorna 404.
O ranking usa o campo equipe para assessorias e equipes. O relatório ignora diferenças de caixa,
acentos, espaços, pontos e hífens. Aproxima uma edição a partir de cinco caracteres e duas a partir
de dez. Números distintos permanecem separados. A aba Grafias permite conferir agrupamentos
automáticos. Os cadastros originais permanecem intactos.

### Equipes individuais e ajustes

- `GET /admin/relatorios/:nomeEvento/equipes?formato=json` lista equipes, grafias, inscritos, retirados e pendentes de todo o evento.
- `GET /admin/relatorios/:nomeEvento/equipes?formato=pdf&equipe=...` baixa a relação de atletas do grupo. Use `formato=xls` para Excel e codifique o nome exato retornado no JSON.
- `PATCH /admin/relatorios/:nomeEvento/equipes` recebe `{"grafia":"Nome informado","destino":"Equipe escolhida"}`. O ajuste vale para uma grafia de um evento. Envie `destino: null` para restaurar a classificação automática.
- `GET /catalogo/equipes?nomeEvento=...&busca=...` sugere até oito nomes recorrentes em eventos com lote ativo. Exige pelo menos dois caracteres de busca e três inscrições aprovadas por nome. O preenchimento continua livre.
