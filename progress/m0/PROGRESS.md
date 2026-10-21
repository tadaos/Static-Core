# M0 — Spike Windows: progresso

Plano de referência: nota "Plano" (v4.1) no canvas do Maestri, §10.
Critério geral: zero injeções indevidas na suíte, sem alegar garantia geral. Se os itens 3 ou 4 falharem, parar e reavaliar.

Legenda: ⬜ pendente · 🔄 em andamento · ✅ passou · ❌ falhou · ⚠ passou com ressalva

## Ambiente (2026-10-20)
- Windows 11 Pro 10.0.26200, AMD64
- Node v24.14.1, npm 11.18.0, pnpm 11.20.0, git 2.56.0, Python 3.11.0
- VS Build Tools 2019 (VC x86/x64)
- claude 2.1.305, codex-cli 0.163.0
- Pacotes atuais no npm: electron 44.9.2, node-pty 1.1.0, better-sqlite3 13.0.3, @xterm/headless 6.0.0, @xterm/addon-serialize 0.14.0

## Divisão
| # | Task | Dono | Status | Log |
|---|---|---|---|---|
| 1 | ConPTY via node-pty (PT-BR, espaços, paste multiline, resize, Ctrl-C) + empacotar node-pty/better-sqlite3 | Claude Code #2 | ✅ (better-sqlite3 → `node:sqlite`; npmRebuild=false) | [t1](t1-conpty.md) |
| 2 | @xterm/headless + serialize: reanexar (alternate screen, resize, scrollback) | Claude Code #2 | ✅ 40/40 (watermark = seq parseado) | [t2](t2-reattach.md) |
| 3 | Detector de prontidão claude/codex + suíte de casos | Claude Code #2 (claude) + Codex #2 (codex) | Codex: queue dispensa detector / Claude ✅ 0 falso-pronto (S1–S8) | [t3 claude](t3-readiness-claude.md) · [t3 codex](t3-readiness-codex.md) |
| 4 | `stcore` conectando ao pipe de dentro da sandbox do Codex | Codex #2 | ✅ (ACE específica p/ CodexSandboxOffline) | [t4](t4-pipe-sandbox.md) |
| 5 | Role no start/resume (append-system-prompt-file, developer_instructions) | Claude Code #2 (claude) + Codex #2 (codex) | Codex ✅ / Claude ✅ (resume mantém a role gravada) | [t5 codex](t5-roles-codex.md) · [t5/t6 claude](t5-t6-claude.md) |
| 6 | Hooks: Claude `--settings`, Codex `-c hooks.Stop`, payloads, SessionStart, UserPromptSubmit | Claude Code #2 (claude) + Codex #2 (codex) | Codex ✅ / Claude ✅ (`--settings` faz merge, sem trust) | [t6 codex](t6-hooks-codex.md) · [t5/t6 claude](t5-t6-claude.md) |
| 6a | `codex queue --thread` como entrega sem PTY | Codex #2 | ✅ entrega sem PTY (TUI ociosa e ocupada) | [t6a](t6a-codex-queue.md) |
| 7 | Round-trip Claude→Codex→Claude com ask/reply | ambos | ⚠ **passou com ressalvas**: núcleo, deadline/reply tardio, cancel queued com o modelo ocupado e idempotência ✅; target-exit opcional ❌ (watchdog → M1) | [t7](t7-stcore-prototype-codex.md) |
| 8 | Duas instâncias (uso + dev) convivendo | Claude Code #2 | ✅ | [t8](t8-instances.md) |

## Conclusão do M0 (2026-10-20): os critérios de parada passaram
- **T3** (detector, Claude): 0 falso-pronto na suíte, incluindo o diálogo de permissão real. **T4** (pipe na sandbox do Codex): passou com ACE específica. Não há motivo para parar.

### Mudanças propostas para o Plano (M1)
1. **SQLite: `node:sqlite` embutido** em vez de better-sqlite3 (sem prebuild para o Electron 44). Fixar a versão do Electron; ainda emite ExperimentalWarning no Node 24.
2. **node-pty: `npmRebuild=false`** + asarUnpack (N-API com prebuilds); filtrar os prebuilds não-Windows.
3. **Entrega ao Codex = `codex queue --thread`** (sem PTY); bootstrap por prompt inicial com nonce + SessionStart/Stop. O detector de prontidão só é necessário para o Claude.
4. **Hooks:** Claude via `--settings` (merge, sem trust); Codex via `-c hooks.*` + trust por hash, uma vez por comando de dispatcher (mudar o comando = novo trust). O dispatcher responde `{}` e nunca imprime outra coisa.
5. **Correlação de turno:** Codex `turn_id`; Claude `prompt_id` (Submit e Stop). Normalizar o wrapper `<pasted_content>` do Claude só quando ele cobre o prompt inteiro.
6. **Detector Claude:** reconhecimento positivo pela linha de status (spinner × `· done`) + cursor; caixa vazia ≠ ocioso. Diálogos de permissão e trust têm opção pré-selecionada, então um Enter cego é perigoso.
7. **Pipe:** ACE para `CodexSandboxOffline` aplicada após o listen (o SD é compartilhado entre instâncias); o client do produto deve abrir sem o bit CreateNewInstance.
8. **Launcher:** env por denylist/allowlist (nunca herdar CLAUDE_CODE_*/MAESTRI_*/CODEX_* do pai); por instância: userData/DB/pipe/lock.
9. **Reanexação:** watermark = seq **parseado** pelo headless.
10. **Roles:** no resume, Claude e Codex mantêm a role gravada; trocar role = sessão nova (confirmado nos dois).

### Pendências conhecidas (entram no M1 ou M2)
- Watchdog para o alvo morrer **após** a injeção (`unknown`, `reason=target_exited`): não implementado no protótipo.
- Corrida de tecla humana entre o paste e o Enter: coberta por revalidação, sem teste automatizado.
- `AttachConsole failed` no kill do node-pty sem console: verificar a árvore de processos no Electron.
- Memória por PTY e tamanho do snapshot não medidos. Updater do stable com o dev aberto.
- Revogar os trusts de hooks do Codex (hashes em `spike/codex/evidence/trust-*`) e as entradas de pasta do Claude em `~/.claude.json` para `%LOCALAPPDATA%\stcore-spike\work\*`, quando o usuário quiser.

## Estrutura do spike
- `spike/` — código descartável do M0 (não vira o app; aprendizados vão para os logs)
- `progress/m0/tN-*.md` — log por task: objetivo, como testar, resultado, evidência (comandos/saídas), conclusão

## Diário
- 2026-10-20: repo git inicializado, estrutura de progresso criada, divisão proposta ao Codex.
- 2026-10-20: **T4 passou** (Codex). Default do Node falha com EPERM: a sandbox roda como usuário local `CodexSandboxOffline` (SID ...-1003) e o DACL default do Node só dá leitura a Everyone. Uma ACE específica `0x12019f` para esse SID, aplicada **depois** do `listen()` via WRITE_DAC (o SD é compartilhado entre as instâncias do pipe), resolve. Sem Everyone, sem label LW, sem RC. Para comparação, o pipe do Maestri usa owner + RESTRICTED + SID de logon + label LW. Ressalva: a ACE inclui CreateNewInstance (o GENERIC_WRITE do client Node exige); no produto, o client deve abrir só com READ|FILE_WRITE_DATA para retirar esse bit. PID do peer não verificado ainda.
- 2026-10-20: **T1 parte Node passou** (ver t1-conpty.md). Achado: `AttachConsole failed` no kill do node-pty sem console.
- 2026-10-20: **harness externo** `spike/harness/` (node-pty + @xterm/headless via pipe com ACE da sandbox; allowlist codex/claude/pwsh, bloqueia args de bypass, cwd preso a `work/`) entregue ao Codex para T3/T5/T6/T6a com sessões autenticadas descartáveis.
- 2026-10-20: T5 (Codex) parcial: `developer_instructions` e AGENTS.md coexistem (debug prompt-input). T6a parcial: `codex queue` sai com exit 0 e grava em queue_1.sqlite, mas sem TUI ativa a mensagem fica parada (exit 0 ≠ entrega). T6 parcial: hooks inline aceitos pelo strict-config, sem evento capturado ainda. Achado: uma espera fixa caiu no wizard de login/API key, o que é evidência concreta contra injeção por tempo.
- 2026-10-20: **usuário autorizou** o trust dos 3 hooks do observador `spike/codex/hook.cjs` (SessionStart/UserPromptSubmit/Stop), só nas sessões do harness. O trust gravou 3 entradas `hooks.state` no `~/.codex/config.toml` (hashes em `spike/codex/evidence/trust-entries.txt`, para revogar depois). Harness: o WORK foi movido para fora do repo (`%LOCALAPPDATA%\stcore-spike\work`) para o prompt de trust de pasta não mirar a raiz do staticCore; override `projects.<dir>.trust_level` por invocação aprovado para pastas descartáveis; novo método `writeFile` preso ao WORK.
- 2026-10-20: **T6 Codex passou**: `-c hooks.*` por invocação funciona (exige trust por hash); `{}` aceito nos 3 eventos; payloads reais: SessionStart(startup), UserPromptSubmit com `prompt` integral + `turn_id`, Stop com `last_assistant_message` + mesmo `turn_id`. ⚠ **SessionStart só dispara no primeiro prompt**, não na tela ociosa inicial: o mapeamento da sessão precisa de outra via antes do primeiro pedido (ex.: um prompt de bootstrap ou o `codex queue` do primeiro pedido como gatilho).
- 2026-10-20: **T6a passou**: `codex queue --thread` entrega com a TUI ociosa **e** ocupada, sem paste; dois pedidos sequenciais com requestIds/corpos integrais (`spike/codex/evidence/queue-live-result.json`). Sem TUI ativa, a mensagem fica na fila. **Consequência para o plano: entrega ao Codex via queue; o detector de prontidão vira só fallback no Codex** (o Claude continua precisando dele).
- 2026-10-20: **T1 passou** (Electron dev + empacotado). better-sqlite3 sem prebuild para o Electron 44 → proposta de usar `node:sqlite` embutido (funcionou, com WAL e CAS). node-pty N-API dispensa o rebuild (`npmRebuild=false`).
- 2026-10-20: T5 Codex: `codex resume` mantém a role antiga (coerente com o que vimos no Claude); controle com sessão nova em andamento.
- 2026-10-20: **T2 passou**: 40/40 reanexações idênticas. Regra nova: o watermark do snapshot é o último seq *parseado* pelo headless, não o recebido (a 1ª versão perdia linhas no meio do stream).
- 2026-10-20: **Codex concluiu T4, T5, T6 e T6a** (logs t4, t5-roles-codex, t6-hooks-codex, t6a-codex-queue). T5 Codex: no start, `developer_instructions` **soma** com o AGENTS.md; o **resume conserva a role antiga** nesta versão, e uma sessão nova aplica a nova (comprovado por marker no rollout). Processos das sondas encerrados (audit Win32 = 0). T3 Codex parcial: a tela "busy" mostra `Working` **e** prompt/input vazio ao mesmo tempo, então regex de prompt + input vazio não bastam para o Codex. **Decisão proposta: entrega ao Codex via `codex queue` na versão validada; bootstrap do UUID antes do primeiro queue (SessionStart é preguiçoso).**
- 2026-10-20: **T5/T6 Claude passaram**: `--append-system-prompt-file` aplica a role; o resume mantém a gravada; os hooks do `--settings` fazem **merge** com os do projeto e não pedem trust; o SessionStart dispara já na abertura. **Achado de segurança:** o env herdado vazava CLAUDE_CODE_MESSAGING_TOKEN/MAESTRI_* para as sessões filhas; corrigido no harness e no protótipo (env por denylist/allowlist).
- 2026-10-20: **T3 Claude passou**: no 2.1.305 a caixa fica vazia durante o turno e sem "esc to interrupt" (a 1ª versão do detector deu 64/65 falso-prontos). O detector final usa a linha de status (spinner × `✻ … · done`) e o cursor; **0 falso-pronto em 173 amostras ocupado + diálogo de permissão real** (com "1. Yes" pré-selecionado). Plugado em `spike/stcore/claude-readiness.cjs`.
- 2026-10-20: **T7 passou** (protótipo `spike/stcore/` do Codex): operator → Claude (paste) → Claude `ask` → Codex (`codex queue`) → Codex `reply` → Claude `reply`. Os dois pedidos ficaram `submitted` (Codex `turn_id`, Claude `prompt_id`) + `replied`, cerca de 26 s, Unicode íntegro. Robustez (Codex): timeout → unknown/client_deadline e reply tardio aceito sem reexecução; cancel com o pedido queued; requestId repetido idempotente. Evidência negativa útil: o 1º teste aninhado foi **recusado pelo worker Claude** (ciclo A↔B; não aceitou "autorização" declarada pelo próprio peer). Bug achado e corrigido: o UserPromptSubmit do Claude embrulha a colagem em `<pasted_content>`. **Lacuna:** sem watchdog para o alvo morrer após a injeção (`target_exited` não implementado).
- 2026-10-20: **T8 passou**: as instâncias stable e dev coexistem (userData/DB/pipe/lock separados); uma 2ª dev é recusada pelo lock.
- 2026-10-20: **busy-cancel**: a 1ª rodada achou um bug no before-enter do Claude (pastes pequenos ficam **literais** na caixa, não colapsam); o Enter foi retido corretamente (`cef9ab3a` → unknown, sem execução). Corrigido em `claude-readiness.cjs` (literal com o conteúdo igual sem whitespace + cursor na última linha). **Reteste passou** (server 29492): `d13e22c8` submitted com o detector vendo `busy-spinner` real; `6d69f3ea` ficou queued e foi cancelado com **zero** UserPromptSubmit; repetir o ID cancelado continua cancelled; reenviar o ID já concluído devolve o mesmo resultado com **um** prompt_id (sem reexecução). Cancel com o input ocupado também passou (`187d357c`).
- 2026-10-20: **target-exit (opcional) FALHOU como previsto**: o Codex morto após `injected_unconfirmed` deixou o pedido `pending` (só o expire explícito levou a unknown/client_deadline). Lacuna registrada para o M1: watchdog/evento de lifecycle após o envio.
- 2026-10-20: **M0 encerrado.** Processos do spike finalizados (workers, stcore server, harness, pipe server da T4).
- 2026-10-20: **Auditoria final de órfãos** (Claude Code #2, Win32_Process, depois do encerramento do harness/server): nenhum processo de sonda restante. O único `codex.js --no-daemon` (pid 22696, pai pwsh 18760, iniciado às 18:21) é o **Codex #2 do canvas**, não uma sonda; os `claude` das 18:21/18:37 são agentes do canvas. Nenhum pipe `stcore*` aberto.
