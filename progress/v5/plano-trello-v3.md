# Plano: Trello v3, escrita livre e configuração mínima

2026-11-25. Pareceres: `parecer-trello-v3-opus.md` (UX/configuração) e `parecer-trello-v3-codex.md` (host/segurança).
Pedido do usuário: ele e as IAs ligadas ao card criam, editam, removem, movem e fazem as demais ações dos cartões
livremente; configuração mínima. Substitui a aprovação por uso da v2 (`plano-trello-v2.md`) onde este plano disser.

## Decisões de coordenação (o usuário pode reverter)

1. **Sem faixa por uso.** Uma concessão permanente por nó + ação + tipo de ator (o componente do card, os agentes
   ligados), revogável em Permissões, presa ao pacote e à definição das ações (atualização que amplia as ações não
   herda o consentimento) e ao quadro escolhido. Com ela, a ação executa direto. Sem ela, vale a faixa da v2.
2. **Remover = arquivar**, livre e com desfazer no card. **Exclusão definitiva** (cartão, checklist, comentário) é ação
   marcada `risk: "destructive"`: fica fora do preset e tem um interruptor próprio em Permissões ("Excluir sem
   perguntar"); desligado, cada exclusão pede a faixa. No card, o usuário confirma a exclusão com um clique a mais.
3. **Ator.** Clique no iframe não prova humano: o ator é "componente do card". Agente via `stcore component act` é
   autenticado pela sessão, exige aresta viva e a concessão de agentes. O diário guarda ator, nó, ação, alvo, estado.
4. **Travas que ficam:** limite de taxa por ator e por nó (estourou: recusa com código fechado, sem fila); diário e
   recibo idempotente por requestId; sem repetição automática; prévia do Estúdio não escreve; origem, DNS e
   redirecionamento como hoje; chamador nunca fornece URL, método, cabeçalho ou corpo livre.
5. **Escopo no quadro:** o manifesto declara, por ação, uma verificação que o host faz antes de enviar (um GET
   declarado cujo campo precisa ser igual ao quadro guardado pelo card; para criar, a lista de destino). Genérico,
   sem código de Trello no main. Falha na verificação: nada é enviado.
6. **Uma chave só** (`trello`, API key + token de leitura e escrita). `http.request` com essa chave só faz GET
   (declarado no manifesto e imposto no host); toda mutação passa pelo executor de ações. `trelloWrite` some.
7. **Um clique de fábrica:** ao criar o card de um pacote de fábrica, o diálogo oferece "Permitir o que o Trello
   precisa" (rede, chave, armazenamento, abrir trello.com, ações não destrutivas para o card e para os agentes
   ligados, entregar a agentes e anexar a notas continuam separados). Cópias e importados não herdam o preset.
8. **Chaves com ajuda:** o diálogo de Chaves mostra o link para pegar a API key e, depois de digitada, o link de
   autorização já montado (`scope=read,write`, `expiration=never`); o componente continua sem ver a chave. Depois o
   card valida a conta e pede o quadro, como hoje.
9. **Migração:** quem tem `trelloWrite` passa a usá-la como a chave única (se as contas divergirem, o usuário
   escolhe); concessões antigas de propor ação não viram execução permanente sem o clique do item 7.

## Operações

Criar (lista, título; descrição, prazo, etiquetas, membros opcionais), renomear, descrição, prazo e concluído,
etiquetas, membros, mover e reordenar, arquivar e restaurar, excluir; comentar, editar e excluir comentário;
checklist criar, renomear, excluir; item criar, renomear, marcar, excluir.
Fora: anexos, capas, campos personalizados, criar lista ou quadro, OAuth com retorno automático.

## Fatias

| # | O que | Quem | Revisão |
|---|---|---|---|
| W1 | Motor: DELETE, parâmetros opcionais, destino `path/query/body`, tipos novos (data, posição, texto que pode esvaziar), `risk`, verificação de escopo declarada; CLI `act` aceita os novos tipos | Codex | Fable |
| W2 | Concessão permanente por nó/ação/ator, execução direta do componente e do agente, limite de taxa, Permissões mostra e revoga, interruptor de exclusão | Codex (main) + Opus (diálogo) | cruzada |
| W3 | Chave única só-GET no `http.request`, preset de fábrica em um clique, ajuda de links em Chaves, migração | Codex (main) + Opus (diálogo) | cruzada |
| W4 | Manifesto do Trello com todas as ações; UI: criar, renomear, descrição, prazo, etiquetas, membros, arrastar, arquivar com desfazer | Opus | só gate |
| W5 | Comentários e checklists completos, exclusão com confirmação, chave `actions` e ajuda da CLI para os agentes | Opus | só gate |
| W6 | Fechamento: smoke pelo iframe e pela CLI, contrato §21–§24, README, PROGRESS, pacote | Opus | só gate |

W1 a W3 em sequência (Codex). W4 começa depois da W1 (funciona com a faixa até a W2 entrar).

## Testes obrigatórios

Os do parecer do Codex, seção 5: em cada negativa, zero mutações enviadas (lista de outro quadro, cartão alheio,
revogação durante a verificação, aresta removida, geração antiga, prévia, estouro de taxa); DELETE, opcional
ausente/vazio/false, query codificada, parâmetro extra; escrita por `http.request` com a chave única recusada;
preset não herdado por cópia; migração com zero, uma e duas chaves; recibos e erros sem segredo nem texto.

## Fluxo

Agente implementa sem commitar, Fable roda o gate e commita. TS só por Edit/Write (Codex por apply_patch).
Aceite com quadro real só com token e OK do usuário.
