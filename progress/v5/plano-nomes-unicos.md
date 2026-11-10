# Plano: nomes únicos de cards por workspace (FINAL, 2026-11-10)

Pedido do usuário: cards novos nascem com o nome padrão e o sistema aceita nomes repetidos; a CLI não consegue
escolher o alvo só pelo nome. Proibir nomes repetidos dentro de um workspace e numerar os novos como o Maestri
("Claude #2"). Pareceres: `parecer-nomes-opus.md`, `parecer-nomes-codex.md`.

## Decisões

1. **Escopo**: único entre TODOS os cards do workspace (terminal, nota, portal, componente). Workspaces diferentes
   podem repetir. (Dispatcher resolve terminal/nota/portal; componentes pela CLI própria; uma regra só para todos.)
2. **Chave de colisão** `nameKey`: NFC + espaços colapsados + trim + `toLowerCase`. "claude" colide com "Claude".
   A resolução da CLI continua exata (documentar no help: o nome é como aparece no `stcore list`).
3. **Sufixo** `" #N"`, N ≥ 2, menor livre. `uniqueName(base, taken)`: se a base está livre, fica como está; só ao
   precisar numerar retira um ` #N` final (N ≥ 2, sem zeros à esquerda; "Sala #1" e "X #02" são bases normais); base
   vazia após retirar → usa o título inteiro como base. Corte para caber em 80 por code points (sem partir surrogate),
   calculado pelo tamanho real do sufixo; se o corte colidir, segue para o próximo N.
4. **Automático numera, explícito recusa**. Automático: criação rápida por preset, Nota, Portal, Componente,
   Duplicar (base = título da origem, sem "(cópia)"), `stcore note create` (com ou sem `--name`). Explícito: renomear
   no card, modais de opções, modal de novo Terminal → erro "Já existe outro card chamado "X" neste projeto.", nada muda.
5. **O título é do main** (como preset/startup/cwd):
   - `card:rename (workspace, node, title)` — IPC novo, todos os tipos: saneia (uma linha, 1–80, não UUID), recusa
     colisão com outro nó, grava, devolve `{ title }`. Mantém a regra de `renamedData` (terminal legado sem `program`
     guarda o título antigo em `program`). Chama `links.componentCards`.
   - `card:configure`: recusa título que colide com outro nó (mesmo erro), antes de gravar.
   - `terminal:create`: opção `naming: 'auto' | 'exact'` (default `exact`). `exact` repetido → erro ANTES do launch;
     `auto` → numera. O nome é escolhido/revalidado no trecho síncrono final (após o `await launch`, sem await entre
     escolher e gravar); `exact` que perdeu a corrida ali → encerra a sessão e lança. Devolve `title`.
   - `layout:save`: nó que já existe no salvo mantém o título SALVO (o enviado é ignorado; save atrasado não desfaz
     rename/configure). Nó novo: título saneado (vazio/UUID → padrão do tipo: Terminal/Nota/Portal/Componente) e
     tornado único contra o layout final, DEPOIS de mesclar `creating` e `noteCards.reconcile`. Devolve
     `{ titles: Record<nodeId, string> }` só com os nós cujo título gravado difere do enviado (vazio no caso normal).
   - `store.createNote`: usa `uniqueName` (chave sem caixa, sufixo `#N`).
   - Módulo puro `packages/protocol/card-names.ts` (`cleanName`, `nameKey`, `uniqueName`, `dedupeTitles`), usado por
     main e renderer.
6. **Migração no boot** (todos os workspaces, abertos ou fechados, DEPOIS de `migrateLayout` e antes de publicar
   nomes a componentes): título vazio → padrão do tipo; repetidos: reserva primeiro todos os títulos, o primeiro na
   ordem do layout mantém, os demais ganham `#N` livre ("A, A, A #2" → "A, A #3, A #2"). Idempotente; alterações no
   main.log. Terminal legado renumerado preserva `program` (regra de `renamedData`).
7. **Defesa mantida**: erros de ambiguidade no dispatcher e na CLI ficam.
8. **Renderer**: renomear (card e modais de Nota/Portal/Componente) chama `card:rename` e só aplica o título local
   após o sucesso (erro → `setError`, título volta); aplica o `titles` devolvido por `layout:save` sobre o estado
   ATUAL (`layouts.get`), só no `data.title`; usa o `title` de `terminal:create`. Para exibir já o nome certo, calcula
   o padrão com `uniqueName` antes de criar. `normalizeTitle` passa a devolver erro em colisão (por `nameKey`).

Fora do escopo: sessão sem nó no layout (`title = sessionId`); resolução da CLI sem caixa.

## Tasks

- **N1 — módulo + main + rename pelo IPC** (uma entrega, para o gate não regredir):
  `card-names.ts` + testes; `card:rename`, `card:configure`, `terminal:create` (`naming`, `title`), `layout:save`
  (título salvo vence, nós novos únicos, retorno `titles`), `createNote`, migração no boot; protocolo/preload/api;
  no renderer SÓ o necessário: renomear e modais passam por `card:rename`. Testes main: create concorrente, CLI
  note create cruzando save, save antigo após rename/configure, migração com sufixos preexistentes/fechados/
  idempotência, casos de `uniqueName` (corte, Unicode, #1/#02, base vazia).
- **N2 — renderer**: padrões numerados em Nota/Portal/Componente/preset (`naming: 'auto'`)/Duplicar; modais recusam
  repetido com erro no próprio modal; aplica `titles` do `layout:save` e `title` do `terminal:create`; tira o aviso
  antigo; testes de `card-title`.
- **N3 — fechamento**: smoke (dois Claude → "Claude", "Claude #2"; renomear para "claude" falha; Duplicar "X #2" →
  "X #3"; `stcore ask "Claude #2"`), help/primer/skill com nome entre aspas, contrato, README, PROGRESS.

Fluxo: Opus implementa sem commitar → Codex revisa (APROVO/RECUSO) → Fable valida contra o plano, gate e commit.
