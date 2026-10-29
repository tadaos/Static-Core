# Maestri como referência de arquitetura (leitura de 2026-10-29)

Decisão do usuário (2026-10-29): o staticCore segue fielmente, na medida do possível, o que o Maestri faz; reescrever CLI e sistema é permitido se preciso. Este documento é a referência que os lotes 5.58–5.63 implementam. Fonte: `maestri.exe` (CLI e daemon, Swift) e `out/main/index.js` extraído do `app.asar` do Maestri 0.28.2 (build 110), lidos pelo Fable; nenhum `ask` pago foi gasto.

## 1. Processos e transporte

- Um binário, dois papéis: o Electron lança `maestri.exe --serve <token>` (token = 4 bytes aleatórios em hex por lançamento do app) como filho e fala com ele por frames JSON em stdio. O daemon abre o named pipe `\\.\pipe\maestri-<token>` (unix socket no WSL) e devolve `ready {envVarName: MAESTRI_PIPE|MAESTRI_SOCKET, address}`.
- O nome do pipe **não tem pid**. Se o daemon cai, o Electron o relança com backoff (5 s de referência, dobrando) e o mesmo token; se o endereço mudar, loga "terminals spawned before the crash may be unreachable". Sessões tmux persistentes recebem o novo endereço depois.
- Fonte única: o Electron guarda `transport = {envVarName, envVarValue, cliBinaryDir}` e injeta em TODO PTY num único ponto, junto de `MAESTRI_TERMINAL_ID`, `MAESTRI_WORKSPACE_ID`, `MAESTRI_CLI` e o diretório da CLI no PATH. Sem transporte: aviso "[pty] spawning … without inter-agent transport".
- A CLI só monta um request HTTP/1.1 (`/ask`, `/notify`, `/list`, `/check`, `/connect`, `/note/*`, `/portal/*`, `/role/*`, `/team/*`, `/floor/*`, `/routine/*`, `/workspace/*`, `/preset/*`) com cabeçalhos `X-Terminal-ID`, `X-Agent-Name`, `X-Note-Name` etc. e lê a resposta. `maestri list` 58 ms, `maestri check` 73 ms de ida e volta. `maestri debug` diagnostica elevação, pipe morto e env ausente.

## 2. Quem faz o quê

- **Electron**: node-pty + um `@xterm/headless` por terminal (bracketedPasteMode, textBeforeCursor com linhas quebradas, getPlainText dos últimos 5 KB, hash da tela). Manda ao daemon toda a saída de PTY (`ptyOutput {dataBase64, contentHash}`), `terminalStarted`, `setFocusedTerminal`, `clearAttention`, `config`. As rotas HTTP de notas/portal/roles/floors/`/check`/`/connect` vivem no Electron, mas o daemon recebe o HTTP e repassa por `query {method:"httpRoute"}`.
- **Daemon**: servidor do pipe; `/ask` e `/notify` (não existem no Electron); resolução de nomes e alcance por queries ao Electron (`resolveAgentName`, `teamReach`, `connectVerdict`, `resolveNoteName {graph}`); identidade do agente a partir da **linha de comando de lançamento** (`agent.identity {command}` → `{binary, isAgent, kindLabel, supportsClipboardImagePaste, defaultIcon, legacyAgentType}`); atividade (`terminalActivity {active, attention, working, hasActiveWork}`, `turnEnded`, `attention`), `asksInFlight {id: {fromTerminalId, toTerminalId}}` para a UI.

## 3. Entrega de um prompt (`ask`)

1. Daemon → Electron `deliverPrompt {terminalId, text}`.
2. Electron pede ao daemon o **plano**: `promptDeliveryPlan {stage:"full", text, bracketed, local, agentBinary}` → `writes: [{data, delayMs}]` (timeout 3 s). Escreve a primeira parte, replica as demais com os atrasos.
3. **Confirmação do Enter** em laço (`confirmInBackground`): a cada tentativa manda `promptSubmitFollowUp {attempt, text, beforeCursor, entersSent}`; o daemon responde `{action: "done"|"enter", delayMs}`. `beforeCursor` é o texto antes do cursor no xterm headless: se o prompt ainda está no composer, sai outro `\r`. Aborta se um humano digitou depois do início (`lastHumanInputAt`) ou se o PTY trocou. Uma fila por terminal (`deliveryLines`); nova entrega cancela a confirmação anterior.
4. **Ocioso sem hooks**: zero referências a SessionStart/UserPromptSubmit/`--settings`; nenhum padrão de TUI ("esc to interrupt") no binário. O daemon decide por saída quieta + `contentHash` estável. O hash cobre as linhas visíveis (pulando as 3 de cima quando a tela tem ≥ 12 linhas) e a contagem de scroll (`hashVisibleContent`). Símbolos no binário: `idleTimeout`, `onTerminalIdle`, `reportedIdleTerminals`, `armSettle/cancelSettle`, `focusSettleMilliseconds`. Observado ao vivo: shell silencioso devolve a tela aos ~5–6 s; Claude ocupado recebe o texto digitado quando o prompt volta.
5. O `ask` volta com a tela (`getPlainText`, últimos 5 KB) quando o alvo fica ocioso; ask back resolve na hora com nota "responded by messaging you directly". Mensagens ao usuário: "' has NOT finished yet: it received your prompt and keeps working; it will message you or you can run `maestri check`".

## 4. Notas, portal, shell

- Notas são `.md` em `~/.maestri/workspaces/<id>/notes/`, vigiadas por chokidar (awaitWriteFinish 80 ms). `/note/edit {name, old, new}` é substituição de substring (400 "old text not found in note"); `/note/write` substitui; 403 "No connection to note" quando o grafo do canvas não liga o terminal à nota; 423 quando trancada; auto-rename pela primeira linha salvo `--name`.
- `/portal/*` roda no Electron sobre o `webContents` do portal (snapshot/a11y, click, hover, drag, screenshot, upload, key, type, scroll, useragent), com `ensureAwake`/`keepAwake`.
- Terminal shell é alvo de `ask` como qualquer outro; o plano por `agentBinary` nulo é do daemon (não lido).

## 5. O que o staticCore adota (lotes)

| Maestri | staticCore hoje | Lote |
|---|---|---|
| Pipe sem pid, fixo durante o app, injetado de um único objeto `transport` | `stcore-<instance>-<pid>-<uuid>`; env montado em dois lugares | 5.58 |
| `maestri debug`; stderr do daemon no console | nada; motivo do adiamento só no card | 5.58 |
| Ocioso por saída quieta + hash de tela estável, sem hooks, igual para todo agente | hook SessionStart obrigatório para Claude; guardas de estilo/layout por agente | 5.59 |
| Plano de escrita + laço de confirmação do Enter por `textBeforeCursor` | colagem + verificação por regex de tela; `paste_unverified_enter` | 5.60 |
| Identidade pela linha de comando; `asksInFlight` na UI; estado working/attention | preset + detector; sem contagem de asks | 5.61 |
| `note create/edit/delete`, edit por substring, locked | `note read/write` por revisão | 5.62 |
| — | aceite real com higiene de processos | 5.63 |

Não verificado (compilado em Swift): algoritmo exato do ocioso e seus tempos; plano por agente; `ask` a shell puro. Os lotes fixam valores iniciais e calibram com fixtures reais (`src/main/fixtures/delivery/*`) e no aceite.
