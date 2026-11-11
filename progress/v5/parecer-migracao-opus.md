# Parecer Opus: plano-migracao-rascunho (2026-11-11, código de 1e0eebf)

## Fatos conferidos
- Confere: `targetVisibility` (agent-queue.ts:16) decide só por `ScreenReplyObserver` + `settled()`; `reported` só é
  anexado na linha do `list` (agent-queue.ts:45), não muda `state`. `Session.reported` existe (terminals.ts:124/178)
  e vai no `inspect` (terminals.ts:248).
- Confere: `note.create` (session-services.ts:52) → `store.createNote`; escrita do supervisor separada da humana
  (terminals.ts:258-270).
- Erro de fato / omissão em T.1: "mesmo caminho de `terminal:create`" não existe como serviço. O create é um handler
  IPC em wiring/ipc-terminals.ts:22-50 (launch, `creating`, `saveLayout`, `links.componentCards`, `launchStartup`).
  T precisa primeiro extrair isso para uma função do main chamada pelo IPC e pelo dispatcher; senão duplica.
- Erro em T.4: o "aviso que `note create` usa" é `store.onNoteCard` → canal `note:card` + `forwardNoteCards.reconcile`
  (wiring/note-events.ts), tipado só para nota. Não serve como está para terminal nem para aresta solta.
- `reported` não carrega geração própria: vive no objeto Session; "geração atual" = sessão atual. Mas um Codex que
  sai e devolve o pwsh deixa `reported` do Codex na mesma Session (ver P3).

## Como o renderer deve aprender card/aresta do main
Generalizar `note:card` para `canvas:card` com `{workspaceId, added:{node, edges}} | {removed}` e um novo
`{edgeAdded}`; o `reconcile` passa a guardar também arestas soltas pendentes (hoje só readiciona arestas de nó
adicionado, então um `layout:save` atrasado do renderer apagaria a aresta do `connect`). Para terminal: o renderer
monta o nó com `sessionId` já vivo e só faz `attach` (como Reabrir), sem novo launch. Manter `note:card` como alias
até migrar o renderer.

## Respostas
1. R.4: recusa basta. Pôr raw na fila contradiz o uso (`\x03` serve justamente para interromper um agente ocupado
   ou preso). Recusar só na janela write→Enter-confirmado está certo; acrescentar recusa se `lastHumanInputAt`
   recente (<2 s), para não colar no meio do que o usuário digita.
2. T.2: basta, porque `connected` (connections.ts:24-36) só aceita aresta direta: ligar A↔B não dá a A o que B
   alcança. Acrescentar: mesmo workspace, ambos Terminais vivos, e log `[connect]` com quem pediu.
3. S.1: `error`→`idle` ok para rótulo. Relato velho é o risco real: limpar `reported` quando a invocação ativa muda
   (registry.activeInvocation diferente da que relatou) ou quando a tela volta ao prompt do pwsh; e expirar se não
   houver byte novo do PTY há N min com `working` (agente morto sem `clear`) → cair no hash.
4. E: depois. S resolve o D70 visível; E mexe no caminho que hoje funciona. Fazer só E.1 (cruzar log, sem código)
   agora e decidir E.2 com o log do primeiro período de uso dentro do staticCore.
5. U.2: (a) o agente que chamou morre no meio e o auto-resume pode reabrir a conversa sem o contexto do "estou
   atualizando" — escrever nota/arquivo de estado antes; (b) processo destacado precisa sair da job object do
   ConPTY/Electron (`detached` + `CREATE_BREAKAWAY_FROM_JOB`), senão morre junto; (c) pedido de encerrar deve ser
   o mesmo caminho do fechar da janela (flush de layout, notas, fila), não kill; (d) pacote quebrado = sem app para
   rodar os agentes: manter cópia anterior e rollback automático se o exe novo não subir em X s; (e) só por pedido
   explícito do usuário (comando de terminal, não RPC de agente).
6. Falta: `stcore check` com tela suficiente para o coordenador (scroll/últimas N linhas); `ask` com espera por
   resposta e timeout configurável como `maestri ask`; equivalente a `/compact` funcionar já é R; notas de memória
   por cwd (o Maestri fragmenta, aqui conferir se o cwd do card é o do repo); e um `stcore list` que mostre fila
   pendente por alvo para o coordenador não mandar em cima (memória "Codex turn interrupt").

## Cortar/encolher
- T.2 `connect`: adiar. `terminal create` já liga ao chamador; coordenador cria os dois e os liga a si; ligar
  implementador↔revisor direto pode ficar manual na primeira rodada.
- U.2 vira só U.1 + README com passo manual (fechar, `install:stable`, abrir) até haver uso real; script é o maior
  risco de perder a sessão.
- E fica fora deste plano (só E.1).
Ordem proposta: R → S → T.1 (com extração do create e evento genérico) → U.1 → F.
