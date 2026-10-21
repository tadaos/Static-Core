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
