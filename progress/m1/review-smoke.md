# M1: revisão independente + smoke de interface (Claude Code #2)

Escopo: o estado não commitado do M1 em 2026-10-21 (src/, packages/protocol, scripts/), lido por inteiro. Revisor: Claude Code #2. Autor: Codex #2.
Esta revisão é a primeira revisão independente do M1. Ela não substitui a verificação mecânica.

## Smoke (`npm run test:desktop`, fora da sandbox do Codex, com sandbox/contextIsolation do Electron ativos)

1. **1ª execução: FALHOU.** "Saída perdida no reload". Snapshot capturado: `seq=1`, data `ESC[?1004h`, tela vazia.
2. Diagnóstico:
   - **Bug no smoke:** `page.waitForFunction(async …)` resolve mesmo quando o predicado retorna `false`, porque a Promise é truthy. Prova: `waitForFunction(async () => false)` resolveu na sonda. A checagem da saída antes do reload nunca validou nada.
   - O input foi enviado antes de o pwsh exibir o prompt (cerca de 1 s após o spawn).
   - O app em si funciona: uma sonda no main do Electron mostrou `seq` 1 → 3, com o prompt `PS …\projeto com espaço>` em cerca de 1 s.
   - Hipótese descartada: DSR do ConPTY sem resposta. O pwsh imprime o prompt sem resposta ao DSR, com e sem o env filtrado.
3. Correções no `scripts/smoke.mjs`:
   - Polling no lado do Node (`until`).
   - Espera do prompt antes de digitar.
   - Checagem do texto renderizado no xterm (`.xterm-rows`) antes e depois do reload, além do snapshot.
   - Evidência gravada na falha (`snapshot-after-reload.json`, `canvas-failed.png`).
4. **2ª execução: PASSOU** (`.cache/smoke-TKlKt3`).
   - Casos: nota persistida, Unicode no shell, troca de workspace, reload do renderer, encerramento do terminal.
   - `canvas.png` inspecionado: prompt com espaço no path, eco do comando e `SMOKE_ação_391` renderizados após o reload.
   - Não cobre: claude/codex (nenhum LLM lançado), paste multiline, Ctrl-C, resize manual, pacote `release/`.

## Achados da revisão (ordem de severidade)

| # | Sev. | Onde | Achado | Sugestão |
|---|---|---|---|---|
| R1 | Média (risco a verificar) | terminals.ts / renderer | Consultas do terminal (DSR `ESC[6n`, DA) só são respondidas pelo xterm do renderer. Elas ficam sem resposta: com o card desmontado (outro workspace ativo, reload em curso); e quando a consulta chega antes do snapshot (o evento tem `seq <= snapshot.seq` e é descartado; a serialização não contém a consulta). TUIs crossterm (Codex) consultam a posição do cursor e podem travar ou falhar. Não reproduzido com pwsh. | Um único responsável pelas respostas: o headless no main responde (`terminal.onData → pty.write`) e o renderer filtra as respostas (ou o main responde só sem renderer anexado). Testar com codex/claude em workspace inativo. |
| R2 | Média (latente) | terminals.ts `resolveCommand` | No fallback `.cmd`, o comando vira `pwsh -Command "& 'x.cmd' …"`. O `.cmd` re-parseia os args via cmd.exe, então `developer_instructions` com `& \| % ^ "` ou quebras de linha pode quebrar ou injetar comando. Hoje claude=`.exe` e codex=`codex.js` direto, então o caminho não é exercitado. | Recusar role (ou args não triviais) no fallback `.cmd`, em vez de tentar escapar. |
| R3 | Baixa | terminals.ts `launch` | `sessions.size >= 100` conta sessões encerradas, que nunca são removidas (e cada uma mantém o headless com 2000 linhas). Depois de 100 terminais numa execução, nenhum outro abre até reiniciar. | Liberar o headless/sessão encerrada após o snapshot final, ou contar só as vivas e limitar a memória. |
| R4 | Baixa | terminals.ts `agentEnvironment` | `^CLAUDE` também remove variáveis de configuração do usuário (ex.: `CLAUDE_CONFIG_DIR`), e `^CODEX_` remove `CODEX_HOME`. Isso muda qual login/config a TUI usa se o usuário depender delas. | Denylist das identidades (CLAUDE_CODE_*, CLAUDECODE, CLAUDE_PID, MAESTRI_*, STCORE_*) + allowlist explícita de config; decidir com o usuário. |
| R5 | Baixa | store.ts / requests.ts | `Requests` cria tabelas fora do `user_version` (migrações em dois lugares). `Store.workspace()` faz `list()` de tudo e parseia todos os layouts a cada IPC. | Centralizar as migrações; consulta direta por id. |
| R6 | Baixa | index.ts | `STCORE_DATA_DIR` não é validado como absoluto (o README exige). | `isAbsolute` + erro. |
| R7 | Info | smoke | Corrigido acima. O teste unitário de terminais já fazia polling correto. | — |

Confirmados como corretos:
- IPC restrito ao `mainFrame` da janela.
- CSP sem inline script.
- sandbox/contextIsolation.
- Lock de instância após `setPath(userData)`.
- Reanexação com buffer + resync em lacuna.
- Resize serializado após o parse.
- Backpressure de 1 MB.
- Notas com CAS e layout que nunca grava texto.
- Contrato de requests: envelope exato, `<pasted_content>` só cobrindo o prompt inteiro, reply tardio, cancel com `late_result`, `app_restarted`, `target_exited`.

Fora do escopo desta revisão (ainda não existem): pipe/CLI, hooks, entrega, capabilities na UI, fila, gate.

## Correções R1–R4 (Claude Code #2, 2026-10-21, ownership de terminals.ts + renderer cedido pelo Codex)

- **R1: medição antes da correção.** Sob o ConPTY deste Windows, consultas emitidas pelo filho:
  - Interceptadas pelo conhost (não chegam ao pty): DSR `CSI 6n`, DA1 `CSI c`, DA2 `CSI > c`, DECRQM, OSC 10/11. O conhost também responde `CSI 18t` diretamente, e a resposta aparece como input no pwsh.
  - Repassadas ao terminal: XTVERSION `CSI > q`, consulta kitty `CSI ? u`, `CSI 14t`.
  - O `@xterm/headless` responde apenas DSR/DA (justamente as que nunca chegam). O xterm completo do renderer respondia XTVERSION/14t. Como o DA1 sentinela já foi respondido pelo conhost, uma resposta tardia do renderer entraria no TUI como texto digitado.
- **R1: correção.**
  - O headless é o único responsável pelas respostas (`terminal.onData → pty.write`). Hoje isso é inerte no Windows, mas cobre futuros modos de passthrough do ConPTY.
  - O renderer encaminha só input humano via `coreService.onUserInput` (interno do xterm 6.0.0 fixado; disparo síncrono antes do `onData`, conferido no bundle). Exceção: os relatórios de foco exatos `CSI I`/`CSI O`.
  - Sem o evento interno, o input é desativado com erro visível (fail-closed).
  - `src/renderer/human-input.ts` + teste com headless: tecla/seta passam; respostas a `> q`, `6n` e `c` não passam; `input(…, false)` sintético também não.
  - Teste de PTY: as consultas repassadas não viram input espúrio.
- **R2:** o fallback `.cmd` recusa **qualquer** argumento extra.
- **R3:**
  - Limite só para as sessões vivas (12).
  - As encerradas ficam retidas com o snapshot final, até 20, liberadas com `dispose` do headless (FIFO).
  - `dispose(id)` explícito só vale para sessão encerrada.
- **R4:** `CODEX_HOME` e `CLAUDE_CONFIG_DIR` preservados (sem diferenciar maiúsculas); identidades do pai, `NODE_OPTIONS` e `ELECTRON_*` continuam removidos.
- **Interface (a) para entrega/hooks:**
  - `launch(ws, program, cwd, string[] | {args, env, id, generation})`, compatível com a chamada atual. `env` só aceita chaves `STCORE_*` validadas. O `id` precisa ser um UUID não repetido. O retorno passa a ser `{id, generation}`.
  - `inspect(id)` assíncrono, depois do parse: `lines`, `cursor`, `bracketedPaste`, `altScreen`, `seq`, `generation`, `lastOutputAt`/`lastHumanInputAt` (`performance.now`).
  - `input` (IPC do renderer) marca humano; `write` (interno) não marca.
- **Verificação:**
  - `npm run typecheck` ok.
  - `npm test`: 18/18 em 5 arquivos. O `AttachConsole failed` no stderr é a pendência conhecida do M0 e não falha os testes.
  - `npm run test:desktop`: PASSOU (`.cache/smoke-4gYxsV`), agora com **teclado real** digitando no xterm.
- **Não coberto:** claude/codex reais em workspace inativo (nenhum LLM lançado); `onBinary` (mouse X10 binário) continua não encaminhado, como antes.
- **Acoplamento registrado:** `forwardHumanInput` depende de `_core.coreService.onUserInput`, interno do `@xterm/xterm` 6.0.0 (fixado). Está coberto por `human-input.test.ts`. **Revisão obrigatória ao atualizar o xterm.**
- **Lacuna registrada:** XTVERSION, kitty `CSI ? u` e `CSI 14t` ficam sem resposta de propósito (sem contrato de capacidades coerente). Pendente: teste com Codex/Claude reais em workspace inativo e após reload.

## Integração main/UI (Claude Code #2, 2026-10-21; index.ts/preload/protocol/src.tsx cedidos pelo Codex)
- `index.ts`:
  - Registro criado antes do spawn (id/geração/env `STCORE_*`).
  - Claude via `prepareClaudeLaunch` (hooks com `"<node.exe>" "<cli>/index.cjs" hook`; sem Node ou CLI, sem hooks).
  - Codex com role via `developer_instructions`, sem hooks.
  - CLI no PATH (`pathPrepend`).
  - Dispatcher com entrega Claude + Codex + `sessionServices`.
  - Role padrão via `preferredRole`, gravada em `session.role`.
  - Caminhos empacotados via `process.resourcesPath` (cli, pipe-acl.ps1).
  - Saída do processo → `targetExited` + `revoke` + `releaseClaudeLaunch`.
  - `before-quit` fecha dispatcher → pipe → registry → terminais → db.
- IPC: `queue:state` (DTO camelCase + `delivery.{enabled, reason}`), `queue:pause`, `queue:cancel` (só queued+pending, verificado sem await).
- UI: botão "Fila" nos cards de agente abre o `QueuePanel` (refresh a cada 2 s só com o painel aberto; aviso de por que a entrega está desligada).
- `terminals.ts`: `pathPrepend` (diretórios absolutos validados, antes de toda entrada herdada; o pwsh insere `$PSHOME` antes, observado no teste).
- **Smoke (PASSOU)**, agora também com:
  - IPC da fila (estado, pausa/retomada, motivo da entrega desligada);
  - credenciais `STCORE_*` no ambiente (token de 64 chars);
  - **`stcore list` de dentro do pwsh** → pipe com ACL → auth por token → registro (`LIST_pwsh_True`). Nenhum agente lançado.
- `npm test`: 103/103 em 16 arquivos.

### Achados da revisão da integração (para o Codex)
| # | Sev. | Achado |
|---|---|---|
| D1 | Alta | `Dispatcher.pump` bloqueia a fila em qualquer pedido não-queued com pending/unknown, mas não existe ação do operador para resolver um `unknown`. O 1º incerto trava a fila do alvo para sempre (inclusive `submitted` sem reply + `expire`). Precisa de "resolver/arquivar incerto" (estado persistido em requests) + botão na fila. |
| D2 | Média | O cancelamento pelo operador usa `requests.cancel(origin)` e grava `origin_cancelled`. Precisa de motivo próprio (`operator_cancelled`). |
| D3 | Média | Claude `/clear` (e possivelmente compact/fork) troca o `session_id`. O SessionStart falha no `bind` mas `bootstrapped` continua true: a entrega segue, o Submit nunca correlaciona e cai em D1. Sugestão: mismatch → `bootstrapped=false` + motivo visível. |
| D4 | Alta (aceite) | Não há UI que conceda capabilities: `send` sempre falha com "Edge não concede ask". Faltam edges com capabilities (§11). |
| D5 | Baixa | Motivo de `not_ready` do pump (ex.: `human_control`) não fica visível; sugerir `lastDeliveryReason` no registro. |
| D6 | Decisão | Codex lançado sem `codexHookArgs` → nunca `bootstrapped`. Passar os hooks faz a TUI pedir revisão de trust na abertura (o usuário decide; não é auto-trust). |

### Fixes D1–D6 integrados (Claude Code #2, 2026-10-21)
- **D1**:
  - IPC `queue:resolve` → `requests.resolveUnknown` + pump.
  - Na fila, botão "Liberar fila…" só para `unknown` não resolvido, com **confirmação inline**: não interrompe o alvo, não muda o resultado e pode liberar o próximo pedido enquanto este roda.
  - Depois de liberado, o pedido continua "Incerto", com nota.
- **D2**: `queue:cancel` → `requests.operatorCancel` (`operator_cancelled`, atômico em SQL).
- **D3/D5**: `deliveryStatus` mostra `provider_session_changed` ("abra um novo terminal") e o último `deliveryReason` do `not_ready`.
- **D4: `src/main/capabilities.ts` + UI de conexões.**
  - Conectar cria uma aresta sem permissões (tracejada).
  - O rótulo abre um painel com as capabilities aplicáveis: `ask` para agente; ler/editar nota, separados. Padrão nenhuma. "Aplicar" chama `edge:authorize`; remover a conexão revoga.
  - Validações no main:
    - origem é terminal vivo, destino é terminal vivo não-pwsh ou nota, mesmo workspace;
    - sem duplicata;
    - `layout:save` nunca concede nada (testado);
    - a seleção salva no edge só reaparece como "Requer nova autorização".
  - Status relido a cada 3 s.
  - 5 testes unitários.
- **D6**: Codex lançado com `prepareCodexLaunch` (hooks por invocação, `bootstrap:false`, sem auto-trust). R6: `STCORE_DATA_DIR` precisa ser absoluto.
- `sessionServices(..., id => terminals.snapshot(id))` habilita `check`.
- `before-quit` aguarda `dispatcher.close()` → `pipe.close()` → registry/terminais/db.
- **Smoke (PASSOU, `.cache/smoke-y0hDWd`)**: tudo anterior +
  - `stcore list` sem token no JSON;
  - **capability ponta a ponta pelo CLI dentro do pwsh**: `stcore note read` recusado sem grant (`BEFORE_False`), lido após `edge:authorize(['read-note'])` (`AFTER_True`) e recusado após `edge:revoke` (`REVOKED_False`);
  - reload com a conexão salva → rótulo "Requer nova autorização" → painel aberto (`edge.png` inspecionado).
- `npm test`: 112/112 em 18 arquivos. Build ok. Nenhum agente, sessão paga ou trust.
