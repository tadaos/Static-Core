# M2 — uso diário (início 2026-10-21)

Referência: nota "Plano" §12 e §16. Régua do §1: só entra o que impede o uso diário ou o que doer nele.
Coordenação: Fable (Claude Code #3) verifica (typecheck, `npm test`, `npm run test:desktop`, varredura de NUL e de tokens) e commita na `main`. Implementador entrega numa revisão; o outro agente revisa a mesma revisão. Nenhuma sessão paga nem trust de hook sem o usuário.

Legenda: ⬜ pendente · 🔄 em andamento · ✅ passou · ❌ falhou · ⚠ com ressalva

## Lote 1: pré-requisitos do primeiro dia — **fechado em 2026-10-21** (8a984c7; vitest 163/163 em 27 arquivos)

| # | Item | Dono | Revisor | Status |
|---|---|---|---|---|
| L1.1 | Instalação estável fora do repo (`scripts/install-stable.mjs`, `npm run install:stable`) | Claude Code #2 | Codex #2 | ✅ a1f402d + a07bb65; re-revisão do Codex aprovada. Falta a instalação real e o trust dos hooks pelo usuário |
| L1.2a | Nome nos cards: título editável e persistido no layout; main entrega ao dispatcher um resolvedor de nomes por workspace | Claude Code #2 | Codex #2 | ✅ 4b58b0d + 9c214eb (compilação) + 45f72e9 (P2 legado); revisão do Codex aprovada |
| L1.2b | `stcore list` com nome/tipo/id/estado + notas acessíveis ao chamador; `send`/`ask`/`check`/`note` aceitam nome único ou id; ambíguo = erro | Codex #2 | Claude Code #2 | ✅ commit 3bcc3ee; revisão do Claude aprovada (obs. baixa: card de execução anterior conta na ambiguidade; o L1.3a atualiza `data.sessionId` no reabrir) |
| L1.3a | Reabrir / Continuar conversa / Remover card na UI e no main; `prepareClaudeLaunch({ resume })` → `--resume <id>`; reaplicar capabilities lembradas das edges do nó | Claude Code #2 | Codex #2 | ⚠ 45f72e9 + 8a984c7 (P1-P3 da revisão: `card-actions.ts`, `reopen.ts` single-flight, cleanup do `claude-launch`); revisão do Codex aprovada. Continuar conversa com sessão real não verificado: fica para o uso |
| L1.3b | `prepareCodexLaunch({ resume })` → `codex resume <threadId>`; registry aceita providerId pré-vinculado no resume; verificar se o SessionStart do resume traz o mesmo `session_id` (Claude e Codex) | Codex #2 | Claude Code #2 | ⚠ commit 3bcc3ee; igualdade do session_id no resume não capturada empiricamente (falha fechada); revisão do Claude aprovada |
| L1.4 | Medição: memória por PTY e tamanho do snapshot com 3 terminais ativos (sem agente pago) | Codex #2 | Claude Code #2 | ⚠ baseline em `medicao-pty.md`: +20,35 MiB por terminal no working set do Electron (sem pwsh/conhost), snapshot inicial 80 B; sem orçamento, sem otimização |

Contrato L1.2 (main → dispatcher): `names(workspaceId) => { nodeId, title, type: 'terminal'|'note', sessionId? }[]`, lido do layout salvo; a resolução vive no dispatcher (Codex) e nunca aceita nome de outro workspace.
Contrato L1.3: o nó guarda `data.providerId` (gravado pelo main quando o SessionStart chega) e `data.role.name`; "Reabrir" lança sem resume; "Continuar conversa" passa `resume: providerId`. `registry.create` com `providerId` pré-definido continua exigindo que o SessionStart confirme o mesmo id; divergência mantém `provider_session_changed`.

## Lote 2: dores do primeiro uso (2026-10-21, ver `DORES.md`) — **fechado em 2026-10-21** (b5651f9; vitest 172/172 em 28 arquivos)

| # | Item | Dono | Revisor | Status |
|---|---|---|---|---|
| L2.1 | Erros do `stcore` legíveis: erro devolvido pelo app (capability ausente, alvo desconhecido, nome ambíguo, pedido inexistente) é impresso como está e sai com código próprio; "send unconfirmed" só em falha de transporte depois de o pedido poder ter sido criado. Mensagem de capability diz o que falta e como conceder (ligar os cards e marcar `ask`). `stcore help` e `stcore <cmd> --help` com a sintaxe de cada comando. Estado `starting` do Codex vira `awaiting_human_turn` no `list` | Codex #2 | Claude Code #2 | 🔄 commit d6528ef (`src/cli/errors.ts`, `help.ts`; RpcApplicationError exit 3; `missingAsk` no dispatcher); revisão do Claude: aprovado com P1 médio (`help.ts` reconhecia `-h`/`--help` em qualquer posição do argv, inclusive no corpo) corrigido em b5651f9, com P2a (requestId nos erros de transporte após send aceito); re-revisão do Claude aprovada. P2b (fallback .NET classifica pipe ausente como possivelmente enviado) fica em aberto, baixa |
| L2.2 | Primer do ambiente: texto fixo (`src/main/primer.ts`, ~15 linhas) anexado ao system prompt de toda sessão claude (`--append-system-prompt-file`, antes da role) e codex (`developer_instructions`, antes da role): "você está no staticCore, não no Maestri; não use a skill/CLI `maestri`"; `stcore list` para ver cards, estados e permissões; `ask`/`reply`/`note read|write <nome> <revisão>`/`check`; permissões vêm das conexões do canvas e só o usuário concede; envelope de pedido e `stcore reply` | Claude Code #2 (texto + claude-launch) · Codex #2 (codex-launch) | cruzado | 🔄 parte Codex em d6528ef (`prepareCodexLaunch({ primerText, roleText })`, primer antes da role, 64 KiB no composto); parte Claude em 3031770 (`src/main/primer.ts`, `instructions.md` sempre presente no claude-launch); revisão do Codex aprovada com limitação registrada: conversas Claude iniciadas antes do lote 2 reutilizam o system prompt gravado (`--system-prompt-snapshot on`) e só recebem o primer depois de compactar; Continuar conversa não injeta o primer, Reabrir sim. Decisão: não desligar o snapshot (mudaria a role também) |
| L2.3 | Última linha do terminal cortada no card: `fit` × padding/borda do `.terminal-body`; conferir que o `rows` enviado ao PTY cabe inteiro no card e que a linha de status do Claude fica visível (o detector lê a tela do headless, não do renderer, mas o usuário precisa ver) | Claude Code #2 | Codex #2 | 🔄 commit 3031770: causa = FitAddon desconta só o padding do `.xterm`, não do pai; padding movido para `.terminal-body .xterm`; smoke confere última linha dentro do card e rows do PTY = rows renderizadas; revisão do Codex aprovada |

Contrato L2.2: `primerText(program: 'claude'|'codex'): string` exportado de `src/main/primer.ts` (Claude #2); `prepareCodexLaunch` recebe `roleText` já composto pelo `index.ts` (primer + role) ou um campo `primer` separado, a combinar; a role continua opcional e o hash exibido continua sendo só da role.

## Lote 3: robustez do §12 (aberto em 2026-10-21; origem: objetivo do §16, não dor nova)

| # | Item | Dono | Revisor | Status |
|---|---|---|---|---|
| L3.1 | Shutdown limpo: fechar o app (X da janela ou quit) encerra todas as PTYs **e a árvore de filhos** (pwsh com um filho vivo, sem agente pago), fecha dispatcher → pipe → registry → terminais → banco nessa ordem e salva o layout; na execução seguinte os pedidos pendentes aparecem com `app_restarted`. Teste com harness pwsh (sem Electron) + passo no smoke. De carona: `terminals.test` 'passed-through terminal query' deixa de depender do comprimento do cwd (hoje falha no export do `checkout-index`) | Claude Code #2 | Codex #2 | ⬜ |
| L3.2 | Versão do Codex: `codex --version` detectada no launch (mesmo padrão do `detectVersion` do Claude: execFile, timeout, nunca via .cmd/shell), lista `CODEX_VERSIONS` testadas em `codex-launch.ts`, estado `known`/`untested`/`unavailable` exposto ao card pelo mesmo caminho em que o estado de trust do Claude chega hoje. Versão não testada só avisa no rótulo, nunca bloqueia (a entrega via `codex queue` não injeta no PTY). Contrato escrito em `progress/m2/codex-version.md` antes do rótulo | Codex #2 (launch/registry/protocol) · Claude Code #2 (rótulo no card) | cruzado | 🔄 parte Codex em 1dafb1a (`detectCodexVersion`, `CODEX_VERSIONS=[0.163.0]`, `delivery.codexVersion` só para codex); typecheck e 176/177 na revisão exata (falha conhecida do terminals.test no export); revisão independente (subagente) aprovada, P3 (pré-release → untested) em c12eedd; rótulo do Claude #2 pendente |
| L3.3 | P2b do L2.1: fallback .NET classifica pipe ausente (app fechado) como falha **antes** da escrita, com mensagem "app não está aberto", nunca "possivelmente enviado" | Codex #2 | Claude Code #2 | 🔄 commit 67821a2 (pipe-client.ps1 exit 2 antes da escrita, windows-client.ts → RpcTransportError mayHaveBeenSent=false, windows-client.test.ts com helper .NET real); typecheck e 172/173 na revisão exata (falha conhecida do terminals.test no export); revisão do Claude #2 pendente. Complemento em 1dafb1a: handshake `stcore-connected` (o frame só vai ao helper depois do Connect; deadline/abort anteriores são `mayHaveBeenSent=false`). Revisão independente (subagente) aprovada; P3 fechados em c12eedd |

Fora do lote 3 (sem dor): reconexão além do reattach do renderer já aceito no M1; detector dim; whoami no hook; corrida paste/Enter; gate §8.

## Adiado (decisão do coordenador, 2026-10-21)
- Gate de revisão com card de evidência (§8, listado no §11): não entregue no M1; fica para quando doer no uso. Começa manual, como o §8 previa.

## Dores do uso
Registro em `DORES.md`: cada dor vira item só depois de anotada.

## Diário
- 2026-10-21: M1 aceito e limpo (7569f05). Lote 1 do M2 definido e despachado aos agentes.
- 2026-10-21: L1.4 medido (harness `scripts/measure-pty.mjs` rodado pelo Claude #2 fora da sandbox); L1.2b/L1.3b em validação pelo Codex.
- 2026-10-21: L1.2b/L1.3b (3bcc3ee) e L1.1 (a1f402d) commitados após typecheck + 144/144 + NUL; revisões cruzadas despachadas. Claude #2 segue no L1.2a.
- 2026-10-21: revisão do L1.1 pelo Codex: P1 alta (janela entre os dois renames deixa só `.old`, apagado na execução seguinte antes da cópia), P2 média (sem testes de rollback). Encaminhados ao Claude #2.
- 2026-10-21: revisão do 3bcc3ee pelo Claude #2: aprovado sem achados; `check` aceita alvo encerrado com `ask` concedido (diagnóstico, aceitável).
- 2026-10-21: L1.1 corrigido (a07bb65) e L1.2a (4b58b0d) commitados após typecheck + 152/152 + smoke (Claude #2) + NUL; enviados ao Codex para revisão. Claude #2 segue no L1.3a.
- 2026-10-21: Codex aprovou a correção do L1.1 e achou P1/P2 no L1.2a. P1 é falha do gate: o typecheck rodou antes do `git add` e o Claude salvou index.ts (WIP do L1.3a) no intervalo. Regra nova: verificar a revisão exata (worktree destacado do commit) antes de declarar o checkpoint.
- 2026-10-21: `9c214eb` devolve a `main` a um estado que compila (index.ts só com a entrega de nomes); confirmado com `tsc` num worktree destacado da revisão. O WIP do L1.3a segue intacto na árvore do Claude #2.
- 2026-10-21: L1.3a + P2 do L1.2a commitados em 45f72e9 com typecheck na revisão exata (export do index) e 153/153; Codex revisando. Claude #2 escreve `reabrir-cards.md` e o roteiro de instalação do usuário.
- 2026-10-21: revisão do 45f72e9 pelo Codex: P1/P2 altas (corrida de workspace no renderer; reopen sem single-flight), P3 média (cleanup do claude-launch). Encaminhadas ao Claude #2. Instalação do usuário aguarda a correção.
- 2026-10-21: P1-P3 do L1.3a corrigidos em 8a984c7 (163/163, typecheck na revisão exata); Codex re-revisando. Lote 1 fecha com esse veredito.
- 2026-10-21: Codex aprovou 8a984c7. **Lote 1 fechado.** Próximo passo é do usuário: `npm run install:stable`, trust dos 3 hooks no caminho instalado, uso nos 2 projetos, dores em `DORES.md`. Agentes em espera sem edições.
- 2026-10-21: primeiro uso real pelo usuário (1 claude, 1 codex, 1 nota ligada aos dois com read/edit). Notas funcionaram nos dois sentidos; `ask` falhou por falta de edge agente↔agente com erro ilegível; agentes puxaram a skill do Maestri; última linha do terminal cortada. Lote 2 aberto com L2.1–L2.3.
- 2026-10-21: L2.1 + metade Codex do L2.2 em d6528ef (typecheck e vitest na revisão exata: 167/168; a única falha, `terminals.test` 'passed-through terminal query', passa na árvore de trabalho e depende do comprimento do caminho do cwd no prompt do pwsh, não do código alterado). Claude #2 segue no primer e no L2.3.
- 2026-10-21: L2.2 (parte Claude) + L2.3 em 3031770; Claude #2 aprovou d6528ef com P1 médio no `help.ts` (Codex corrigindo). Smoke do Claude passou 4/5 com um TimeoutError intermitente sem passo identificado; Fable repete o smoke na árvore commitada.
- 2026-10-21: P1/P2a do L2.1 corrigidos em b5651f9 (172/172). Smoke do Fable na árvore de 3031770: PASS. Codex revisa 3031770; Claude re-revisa b5651f9.
- 2026-10-21: Codex aprovou 3031770 com uma limitação de compatibilidade (primer não entra em conversas Claude anteriores ao lote 2 até compactar; `claude --help` confirma o snapshot `on` por padrão). Registrada, sem mudança de código.
- 2026-10-21: Claude aprovou b5651f9. **Lote 2 fechado.** Pacote regerado para o usuário rodar `npm run install:stable` (mesmo caminho da CLI, hooks sem novo trust).
- 2026-10-21: lote 3 (robustez do §12: shutdown limpo, versão do Codex, P2b) definido. Codex #2 recebe L3.3 e L3.2; Claude #2 recebe L3.1 e o rótulo do L3.2 quando a caixa de entrada dele estiver livre (há texto do usuário não enviado).
- 2026-10-21: L3.3 commitado em 67821a2 (gate na revisão exata; o `git add -A` arrastou o WIP do L3.2 e foi desfeito antes do export: regra, `git add` só dos arquivos do item). Revisão aguarda a caixa de entrada do Claude #2 esvaziar. Codex #2 em 28% de contexto, segue no L3.2.
- 2026-10-21: L3.2 (parte Codex) + handshake do L3.3 em 1dafb1a (177/177 na árvore do Codex; 176/177 no export). Codex #2 em 47% de contexto, sem itens: em espera. Claude #2 continua com texto do usuário não enviado na caixa; L3.1, rótulo do L3.2 e revisões de 67821a2/1dafb1a aguardam.
- 2026-10-21: revisão independente de 67821a2 + 1dafb1a (subagente do Fable, porque o Claude #2 segue indisponível): aprovada, sem P1/P2; P3: texto do erro pré-handshake enganoso no cenário do fallback (só entra após EACCES/EPERM), asserções do windows-client.test vazias pelo instanceof entre bundles, regex de versão rejeita pré-release, busy-spin do Connect .NET, probe de versão em série no launch. Os quatro primeiros encaminhados ao Codex #2 como complemento.
- 2026-10-21: P3 da revisão fechados em c12eedd (176/177 no export, falha conhecida). Parte Codex do lote 3 completa: L3.3 ✅, L3.2 metade backend. Codex #2 (59%) compacta e fica em espera. Falta: L3.1 e rótulo do L3.2 (Claude #2, ainda indisponível).
- 2026-10-21: o "texto não enviado" na caixa do Claude #2 era sugestão de prompt do próprio Claude Code (esclarecido pelo usuário). L3.1 + rótulo do L3.2 despachados ao Claude #2; a revisão independente do subagente vale como revisão da parte Codex.
