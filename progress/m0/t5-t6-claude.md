# T5 + T6: Claude: role no start/resume e hooks

**Dono:** Claude Code #2 · **Status:** ✅ (2026-10-20) · claude 2.1.305 via harness, pasta descartável `%LOCALAPPDATA%\stcore-spike\work\t6c`

## Setup
- Observer: `spike/claude/t6/hook.cjs` (grava o payload em `out/events.jsonl` só com STCORE_SESSION, **imprime nada**).
- `--settings spike/claude/t6/stcore-settings.json`: SessionStart/UserPromptSubmit/Stop/Notification → observer (tag `settings`).
- Hook de projeto em `<work>/t6c/.claude/settings.json`: UserPromptSubmit/Stop → observer (tag `project`), para testar o merge.
- Role: `--append-system-prompt-file spike/claude/t6/role-reviewer.md` ("ROLE?" → `ROLE_MARKER_R1`).
- Folder trust aceito nas pastas descartáveis (autorizado pelo usuário).

## T6: hooks ✅
- **`--settings` faz MERGE com os hooks do projeto**: no mesmo turno dispararam `project` e `settings` para UserPromptSubmit e Stop. Hooks vindos de `--settings` **não pedem trust** (diferente do Codex). O fallback de hook global não é necessário no Claude.
- Payloads reais:
  - `SessionStart`: `session_id, transcript_path, cwd, scratchpad_dir, hook_event_name, source, model`. **Dispara já na abertura** (`source=startup`), antes de qualquer prompt (no Codex só dispara no 1º prompt). Com `--session-id <uuid>`, o `session_id` é o fixado.
  - `UserPromptSubmit`: `prompt` integral (`[stcore req=r-001] ROLE?`).
  - `Stop`: `last_assistant_message` (`ROLE_MARKER_R1`). **Sem `turn_id`** no Claude.
- Resume: `SessionStart source=resume`, **mesmo `session_id`**.

## T5: role ✅
| Sessão | Arquivo da role | Resposta |
|---|---|---|
| nova (`--session-id`) | R1 | `ROLE_MARKER_R1` ✅ |
| `--resume <id>` com o arquivo trocado para R2 | R2 | `ROLE_MARKER_R1` (mantém a gravada; bate com a doc do system-prompt-snapshot) |
| nova (controle) | R2 | `ROLE_MARKER_R2` ✅ |
- cwd = pasta do projeto em todos os casos (a role não muda o cwd).

## Achado de segurança: env herdado (vale para o produto)
- O harness iniciado a partir desta sessão Claude repassava às sessões filhas `CLAUDE_CODE_MESSAGING_TOKEN/SOCKET`, `CLAUDE_CODE_SESSION_ID`, `CLAUDE_CODE_CHILD_SESSION`, `MAESTRI_PIPE/TERMINAL_ID/...`. Uma sonda podia se passar pelo processo pai (Maestri / cross-session messaging). E `CLAUDE_CODE_CHILD_SESSION` herdado **desliga a gravação do transcript** ("Transcript saving is off").
- Corrigido no harness (remove `/^(CLAUDE|MAESTRI_|CODEX_|STCORE_)/`) e no protótipo stcore (`env.cjs`, do Codex). **Regra do launcher no M1: env do agente montado por denylist/allowlist; nunca herdar a identidade do processo pai.**
