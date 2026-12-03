# F5 · lado renderer: Observações e Pedir ao agente (Opus, 2026-12-02)

Sem commit. Typecheck limpo no que é meu. Os erros da árvore são do trabalho em andamento do Codex: `src/file-extractor/office.ts` (`wordProposal`), `src/main/files/files.test.ts:286` e `windows-copy.test.ts:27`. Fechar um painel (✕, Esc, pedido enviado) devolve o foco ao botão da barra. O nome do agente na lista do pedido e na observação vem do título do card Terminal nos dois casos (`wiring/files.ts:83`, `:108`). `vitest` de `src/renderer/cards` e `keep-files`: 55 passam. `node --check` do smoke ok; smoke e gate não rodados.

## Feito
- **Estados puros** (`cards/file-notes.ts`, testes em `file-notes.test.ts`): autor ("Você" ou o nome do agente), data, rótulo do ponto (página, linha, parágrafo, slide, "Tabela N, linha N, célula N"), ordem por data e id, descarte de lista com `seq` antigo, âncora do contrato a partir da seleção ou da unidade na tela, destino da navegação, linha do estado do pedido, erros do contrato em português e repetição de `processing` com os mesmos argumentos e UUIDs.
- **Observações** (`FileComments.tsx`): botão "Observações (N)" na barra (`aria-expanded`), painel lateral sobre a prévia como a lista de resultados. Mostra autor, data, ponto, trecho e texto, tudo como texto puro (sem HTML nem link; testado com `<b>` e URL), e "de versão anterior" quando `stale`.
  - O clique leva a prévia ao ponto pelo `goTo` existente. Num DOCX, o parágrafo vai por `p:N` e a célula de tabela por busca do trecho, porque a prévia não numera células. Se uma proposta estiver na prévia, o card volta ao Original e navega no `ready`.
  - Criar: o ponto (trecho ou unidade) aparece antes de salvar. Se o main recusar o trecho (`file_invalid_anchor`), aparece "Salvar só com a linha/página…". Com proposta na prévia, o campo fica desativado com o motivo.
  - Excluir pede confirmação no lugar (Confirmar exclusão / Manter). O status fica numa região viva; Esc fecha.
  - A lista assina `onFileCommentsChanged` antes de listar.
- **Pedir ao agente** (`FileAsk.tsx`): faixa sob a barra com os agentes de `fileAgentTargets`, o texto, a escolha de incluir o ponto e **Ver mensagem**, que mostra o `body` integral do main num `<pre>`. **Enviar** só fica ativo depois da prévia; qualquer mudança derruba a prévia, e `file_request_changed` pede uma nova.
  - Depois de enviar, uma faixa no card mostra o estado: na fila, enviado e aguardando, respondido com o que deixou, ou o aviso "respondeu, mas não deixou observação nem proposta". Mostra também não entregue, entrega incerta e cancelado, com o motivo.
- **Âncora sem mexer na prévia:** o evento `selection` existente (texto até 8192 e número da unidade) e o `pages` (unidade na tela) bastam para a âncora do contrato. Por isso nada mudou em `src/file-viewer` nem nas mensagens da prévia.
- **Grade e maximizado:** os painéis vivem dentro do card (o de observações no `card-body`, o de pedido entre a barra e o corpo), sem portal. Não conferi visualmente.
- **Smoke:** lado do card logo depois do bloco F5 do Codex, sem repetir a CLI.
  - Contagem "Observações (1)"; painel com a observação do agente (nome e "Linha 2"), sem link.
  - Criação pela tela na linha visível (âncora `line`, revisão certa) e exclusão com confirmação.
  - Pedir ao agente: lista o Terminal ligado e mostra a mensagem antes de enviar, com Enviar ativo. O envio não é feito: a entrega ao agente falso não passa pela fila da TUI no smoke.
  - Caso novo na lista `cases`.

## Pontos para registrar
- **Sem evento de estado do pedido:** o contrato manda consultar pelo UUID. O card consulta a cada 3 s até um estado final, e também quando mudam observações ou propostas. Um evento `file:agent-request-changed` evitaria a consulta periódica.
- **Pedido some ao remontar:** o card só acompanha o último pedido, guardado no estado do componente. Recarregar a janela ou trocar de projeto perde a faixa. Falta um canal para listar os pedidos do card.
- **Trecho da tela diferente da extração:** a seleção vem do DOM da prévia. No PDF, quebras de linha e espaços da camada de texto podem não bater com a extração, e o main responde `file_invalid_anchor`. O card oferece salvar só com a unidade.
- **Seleção sem unidade:** seleção dentro de tabela do DOCX não tem número de parágrafo na prévia, então vai como o parágrafo na tela, sem trecho.
- **Envio do pedido sem cobertura ponta a ponta:** "Enviar", com o estado avançando até `replied`, só tem testes de unidade.
