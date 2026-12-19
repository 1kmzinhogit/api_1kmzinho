# Otimização de consultas e códigos de pedido

## Comportamento

- A geração de código usa um incremento atômico por evento e lote no PostgreSQL.
- Os códigos existentes permanecem intactos. A migração inicializa cada contador pelo maior sufixo numérico válido já utilizado.
- Novos códigos seguem o mesmo prefixo e preenchimento com zeros. Lacunas de códigos excluídos não são reutilizadas.
- No checkout, o incremento faz parte da transação do pedido: um rollback também desfaz o incremento.
- Um trigger atualiza o contador quando a versão antiga da API ou um script insere códigos numéricos. Isso permite aplicar a migração antes de atualizar todos os processos.
- A busca aproximada percorre blocos de até 500 candidatos com cursor e retém somente os IDs da página solicitada.
- Dois índices de ordenação sustentam a leitura por cursor, com e sem filtro de evento.
- A contagem continua exata, com aprovados primeiro na entrega de kits e preservação de todos os filtros.
- A comparação mantém acentos, palavras em ordem diferente, partes de nomes e a mesma tolerância a erros. O cálculo usa três linhas de memória e uma faixa limitada de comparação.

## Implantação sem Docker

1. Prepare o build da nova versão com `npm run build`.
2. Pause o checkout e os demais processos que criam pedidos, inclusive scripts antigos.
3. No ambiente de destino, execute `npm run consultas:migrar` com as variáveis de conexão corretas.
4. Inicie a nova versão da API e retome as compras. Todos os processos que geram códigos devem usar a versão nova.

A migração é aditiva e transacional. Ela bloqueia escritas em `pedidos` durante a inicialização dos contadores; execute em uma janela de manutenção. Reexecutá-la não reduz contadores já utilizados. Não publique o serviço novo antes da migração: a geração de códigos depende da tabela `contadores_codigo_pedido`.

O comando usa `prisma db execute`, seguindo os scripts manuais existentes do projeto, e não registra a execução em `_prisma_migrations`. Em ambientes que mantêm todo o histórico pelo Prisma Migrate, aplique a migration pelo fluxo habitual de `prisma migrate deploy` em vez de misturar os dois fluxos.

## Validação e limites

Execute `npm run test:consultas` e `npx tsc --noEmit -p tsconfig.json`.

A busca aproximada ainda percorre os candidatos que atendem aos demais filtros. A melhoria limita memória, elimina listas enormes de IDs e contagens SQL adicionais nesse caminho, e reduz o trabalho por comparação. Não substitui um índice de busca nem promete tempo constante em bases grandes.

Em alterações simultâneas, totais e detalhes podem variar entre consultas, como na paginação anterior. A migração cria dois índices de ordenação e não altera os demais fluxos de pagamento.
