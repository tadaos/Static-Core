# M1: detector Claude, entrega ao Claude e hooks (Claude Code #2, 2026-10-21)

Ownership: `src/main/claude-readiness.ts`, `src/main/claude-delivery.ts`, `src/hooks/*`. Ainda **não conectados** ao `index.ts`: a integração aguarda o pipe/client/registro/dispatcher do Codex.

## claude-readiness.ts
- Port do detector T3 do M0 (`spike/claude/t3/detector.cjs`) + `pasteMatches` (`spike/stcore/claude-readiness.cjs`), puro, sobre `Terminals.inspect()`.
- `claudeReadiness(screen, version)`: só reconhecimento positivo. Versões conhecidas: `2.1.305`. Versão desconhecida ou nula = nunca pronto.
- `claudePasteLanded(screen, text, version)`: modo colapsado (`[Pasted text #N +K lines]`) ou literal (sem whitespace, cursor na última linha). Prova o **formato**; a igualdade só é provada pelo envelope no UserPromptSubmit.
- Fixtures **reais** do 2.1.305 em `src/main/fixtures/claude-2.1.305.json`, extraídas das evidências do M0: startup ocioso, fim de turno, turno ocupado com a caixa vazia e paste literal pendente com cursor. O cursor de startup/fim de turno não estava na evidência e foi fixado em x=2, como a suíte T3 observou.
- Suíte (19 casos):
  - Telas reais: ocioso ×2, turno ocupado (o falso-pronto clássico), paste pendente.
  - Bloqueadores derivados: input parcial, slash, multiline, cursor fora/deslocado, placeholder com cursor movido, hooks rodando, sem sinal positivo, `esc to interrupt`, diálogo de permissão (`1. Yes` pré-selecionado), trust (`No, exit`).
  - Paste literal real lido corretamente (NBSP/quebra/recuo); adulterado, texto extra, outro requestId, cursor errado, turno ocupado e versão desconhecida são rejeitados.

## claude-delivery.ts
`createClaudeDelivery(deps)` → `deliverToClaude({sessionId, generation, envelope, signal, onAttempt})` → `{state: 'not_ready'|'attempted'|'unknown', reason?}`. Uma única tentativa, sem fila e sem retry.
- **not_ready só antes de qualquer escrita.** Motivos de recusa:
  - envelope com controle/ESC: `unsafe_envelope`. Um `ESC[201~` no corpo fecharia o bracketed paste.
  - cancelado;
  - processo encerrado ou ausente;
  - outra geração;
  - tecla humana dentro de `humanQuietMs` (padrão 15 s): `human_control`;
  - bracketed paste desligado;
  - detector não pronto.
- `onAttempt()` síncrono roda depois da última validação e antes da 1ª escrita, sem await no meio. Se ele lançar erro, nada é escrito (`attempt_not_recorded`).
- Depois do paste:
  - Polling (até 3 s) até `claudePasteLanded`; revalidação final; só então o Enter.
  - Qualquer dúvida retém o Enter → `unknown`: `*_after_paste`, `*_before_enter`, `changed_before_enter`, `paste_not_confirmed`, falha de escrita.
  - Um paste não confirmado **fica na caixa** (nenhuma tecla extra é enviada para limpar).
- 20 testes com terminal falso roteirizado e relógio simulado. Nenhum LLM lançado.

## src/hooks
- `settings.ts`: `claudeHookSettings(command)` (conteúdo do `--settings`) e `codexHookArgs(command)` (`-c hooks.<Event>=…`) para SessionStart/UserPromptSubmit/Stop, timeout 3 s.
  - O `command` é a linha absoluta do dispatcher; o evento é acrescentado.
  - Codex: trust por hash vale para o comando **exato**; mudar o caminho (dev × empacotado) exige novo trust.
- `dispatch.ts`: puro.
  - Sem credenciais `STCORE_PIPE/SESSION/GENERATION/TOKEN` válidas: `{}` sem ler o stdin e sem RPC.
  - Valida evento, JSON, tamanho (192 KiB), objeto e `hook_event_name` coerente.
  - Chama `rpcCall(credentials, 'hook.event', {event, payload}, {timeoutMs})`.
  - stdout é sempre exatamente `{}\n`; erros viram códigos curtos, nunca texto do payload.
- `run.ts`: `runHook(event, rpcCall, streams?)` para o `src/cli`. Lê o stdin com limite e prazo total (2 s) e escreve `{}` uma única vez, mesmo com o stdin sem fechar ou o app ausente.
- 15 testes.

## Verificação
- `npm run typecheck`: ok.
- `npm test`: **72/72** em 8 arquivos (o stderr `AttachConsole failed` é a pendência conhecida do M0).

## Pendências / riscos
- **Bracketed paste no Claude real não verificado no M1:** se o 2.1.305 não ativar `?2004h`, a entrega recusa sempre (fail-closed). Verificar no primeiro teste real.
- Texto antigo na tela com palavras de bloqueador (ex.: "Esc to cancel" num envelope anterior) deixa o detector NOT ready (falha segura, pode travar a fila até o texto sair da tela).
- Fingerprint só do 2.1.305; versão é obtida pelo launcher (ainda não implementado: `claude --version` antes do spawn).
- Permissão para o worker rodar `stcore reply` sem prompt (o spike usava `permissions.allow` no `--settings`) **não** foi incluída: concede permissão ao agente e depende de decisão do usuário.

## Launcher Claude: `src/main/claude-launch.ts` (2026-10-21)
- `prepareClaudeLaunch({sessionId, cwd, roleText?, dispatcherCommand, runtimeDir}, detectVersion?)` → `{args, version, providerId, directory}`.
  - `--session-id <providerId UUID novo>`.
  - `--settings <runtimeDir>/claude/<sessionId>/settings.json` (conteúdo = `claudeHookSettings`).
  - `--append-system-prompt-file <…>/role.md` se houver role (texto literal, até 64 KiB).
- Tudo é validado antes de escrever. O diretório da sessão nunca é reutilizado (id repetido falha; arquivos com `wx`).
- Nenhum arg de cwd ou permissão; nada global ou no repo.
- `releaseClaudeLaunch(runtimeDir, sessionId)` remove só o diretório da sessão.
- `detectClaudeVersion(resolved)`:
  - Executa o binário resolvido direto (sem shell), `--version`, prazo de 5 s, saída até 4 KiB.
  - Só aceita `^X.Y.Z (Claude Code)$`; qualquer falha → `null`, e a entrega fica desligada.
  - Nunca executa o fallback `.cmd`.
- 9 testes (binário falso via Node: ok, saída inesperada, exit≠0, travado, saída grande, inexistente, `.cmd`). Contra o binário real: **`2.1.306`**.
- **Achado:** o Claude instalado se atualizou sozinho para **2.1.306** desde o M0 (2.1.305). Com o fingerprint atual, a entrega recusa tudo (`unknown-version`), o que é correto pela política, mas a lista vai ficar desatualizada continuamente.
  - Necessário: o opt-in "confiar nesta versão" do Plano §5 (binário + versão + adapter, revogável) e uma rodada da suíte T3 contra a versão nova antes de habilitar.
- **Ainda não verificado no app:** merge dos hooks do `--settings` + `--session-id` + role juntos numa sessão real lançada pelo app (o M0 usou o harness).

Verificação: typecheck ok; `npm test` 81/81 em 9 arquivos.

## Fila visível: `src/renderer/queue.tsx` (2026-10-21)
- `QueuePanel({sessionId, state, onPause, onCancel, onRefresh})` por props. Tipos exportados no arquivo: `QueueRequest`, `QueueState`, `QueuePanelProps`. Helper puro `describeRequest`.
- Ainda **não montado** em `src.tsx`/preload/protocol: a integração com a DesktopApi é do Codex. Estilos em `queue.css`, sem tocar no `style.css`.
- Regras:
  - Cancelar só aparece em queued+pending.
  - Sem botão de retry.
  - `unknown` = "Incerto", com aviso de não reenviar.
  - O candidate do Stop fica em "Diagnóstico (não é resposta)", separado da resposta.
  - `lateResult` de cancelado aparece à parte, "não conta como sucesso".
  - Pausa = toggle `aria-pressed`, com aviso de que não cancela nem interrompe.
  - Estados de carregando, erro e vazio; erro de ação em `role=alert`; ações desabilitadas enquanto uma roda.
  - Sem polling.
- 8 testes (helpers + markup via `react-dom/server`, sem nova dependência). Não verificado visualmente nem com cliques (sem DOM de teste); verificar ao montar no app.
- `npm test`: 89/89 em 10 arquivos.
