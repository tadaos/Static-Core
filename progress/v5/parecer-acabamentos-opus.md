# Parecer Opus (renderer/UX): acabamentos A/B/C — 2026-11-08

Base lida: `plano-acabamentos-rascunho.md`; `ExposedCardWatch`/`throttled` em `src/main/components/exposed-view.ts`; `ComponentPreviews` em `preview.ts`.

## A. Indicador no card
- **Broadcast por workspace**, não assinatura por card. Um evento `components:card-summary {workspaceId, nodes: {[nodeId]: {keys, readers, listening}}}` emitido pelo main com `throttled` (já existe, 500 ms) e só para o workspace ativo. Motivo: cards montam/desmontam com rolagem/zoom e troca de workspace; N assinaturas viram N watchers e corrida de limpeza no unmount. O renderer guarda o mapa num store e cada card lê o seu nó (seletor, sem rerender global).
- Mandar o mapa inteiro (é pequeno: 3 números por nó) a cada mudança, mais um snapshot ao ativar o workspace. Nada de diffs.
- Só contagens: `keys` = nº de chaves com valor, `readers` = nº de agentes com aresta, `listening` = boolean. Nenhum nome de chave no evento (o diálogo já mostra).
- Regra de exibição no renderer: ícone de expose se `keys>0 && readers>0`; ícone de mensagem se `listening && readers>0`. Sem aresta, nada (como o plano).
- Tooltip: "3 valores expostos a 2 agentes" / "Recebe mensagens de agentes conectados". Clique abre o diálogo na aba Agentes; `aria-label` igual ao tooltip; botão real (foco por teclado), não `span` com onClick, e `stopPropagation` para não arrastar/selecionar o card.

## B. Rascunho na prévia
- **Ao vivo desligado por padrão**; atalho Ctrl+Shift+Enter sempre disponível; toggle "Ao vivo" no painel da prévia, lembrado por usuário (não por componente). Ligado por padrão recarrega iframe a cada pausa de digitação, perde estado do componente (contador, expose) e confunde quem testa mensagens.
- Debounce 500 ms ok, mas **só disparar se o conjunto de buffers sujos mudou de hash** desde o último envio (evita recarga por cursor/undo que volta ao mesmo texto).
- Erro do manifesto rascunho: mesmo painel de erro que o card já usa (lista zod com caminho), dentro da área da prévia, com a faixa acima. **Não** derrubar a última prévia boa antes de validar: valida no main, se falhar mostra o erro e oferece "Ver última prévia válida". Erro de JS do rascunho já sai no console da prévia (sem mudança).
- Faixa: "Prévia mostra rascunho não salvo · Salvar (Ctrl+S) · Descartar rascunho". Descartar limpa o overlay e recarrega do disco. Ao salvar com sucesso: limpar overlay **depois** do write confirmado, não antes (senão pisca a versão de disco antiga).
- Trocar de componente/fechar Estúdio limpa o overlay (main também limpa no detach da prévia — Codex confirma).

## C. Trocar card para a cópia
- Ação em dois lugares: (1) aviso não-modal no Estúdio logo após "Editar" criar a cópia: "Você está editando <id>-copy. Os cards do canvas continuam usando <id>. [Trocar cards neste workspace]"; (2) menu do card: "Usar cópia…" (submenu se houver `-copy`, `-copy-2`) e, no card de cópia, "Voltar ao original".
- Confirmação curta antes de trocar (perde-se estado): "O card passa a usar <id>-copy. Permissões, configurações e segredos não são copiados; o componente vai pedir de novo. Valores expostos e mensagens recomeçam." [Trocar] [Cancelar]. Sem checkbox "não perguntar".
- Escopo do botão do aviso: só cards do workspace ativo; mostrar contagem ("2 cards"). Menu do card troca só aquele card.
- v1 só fábrica ↔ suas cópias: concordo.

## Ordem
A1 → C1 → B1 → B2 → F. A e C são pequenos e independentes e dão valor visível; B é o maior e tem a parte de segurança (overlay) que deve ter parecer do Codex fechado antes de B1. B2 depende de B1.

## Riscos
1. **A: card-summary com workspace inativo** — cards de workspace em segundo plano ficariam com mapa velho; ao reativar, snapshot obrigatório (senão ícone fantasma).
2. **A: `listening` pisca** em recarga de instância (off→on); throttle cobre, mas o renderer não deve animar entrada/saída do ícone.
3. **B: overlay e binários** — rascunho referencia imagem nova ainda não salva → 404 na prévia. Texto na faixa ou console: "arquivo binário não salvo: vem do disco".
4. **B: recarga perde estado da prévia** (expose/mensagens de teste); aceitável, mas documentar no painel ("ao vivo recarrega a prévia").
5. **B: arquivos renomeados/novos não salvos** — overlay precisa enviar a lista de nomes dos buffers do Estúdio, inclusive arquivo novo nunca salvo; arquivo apagado no rascunho não some do disco servido (decidir: overlay com tombstone ou fora da v1 — sugiro fora).
6. **C: undo** — troca não entra no undo do layout? Se o layout tem undo, a troca deve ser uma operação desfazível única; senão "Voltar ao original" cobre.
7. **C: cópia apagada depois** — card apontando para `<id>-copy` removida cai no estado "componente não encontrado" existente; oferecer ali "Voltar ao original" se o id casar com o padrão.
