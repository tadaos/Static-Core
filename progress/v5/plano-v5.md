# Plano v5 — staticCore como orquestrador de agentes (2026-10-22)

Para Claude Code #2 (Opus) e Codex #2: leiam §1 a §4 inteiros antes do primeiro checkpoint; o seu trabalho está em §5 (lotes) e §6 (contratos); as regras em §7. Fonte de produto: `progress/v5/briefing.md` (texto do usuário). Ledger: `progress/v5/PROGRESS.md`. Este plano substitui a direção do Plano v4 (§16 da nota "Plano"). **Nenhum código do v5 antes da aprovação do usuário.**

## 1. O que o usuário quer

staticCore nasce de duas limitações do Maestri: um único workspace no plano gratuito e componentes fechados. O usuário quer manter o que funciona no Maestri e acrescentar o que falta.

**Manter (superfície do Maestri):**
- Criar componente: menu flutuante → desenhar a área no canvas infinito → modal de opções.
- Terminal com cinco presets: **Claude, Codex, OpenCode, Antigravity, Shell**. Escolher um preset (exceto Shell) preenche o nome do terminal e o campo "inicialização do terminal" com a chamada do agente, **editável** (ex.: `claude --model opus --advisor opus`).
- Ao abrir o app, cada terminal tenta `--resume` da conversa anterior.
- Clicar num componente o torna **ativo** (borda azul); só o ativo recebe interação; o ativo mostra um **menu flutuante** com ações por tipo, a principal sendo **conectar**.
- **Notas**: markdown que usuário e agentes conectados leem e escrevem. **Portal**: navegador que os terminais usam para testar sistemas.

**Acrescentar (o que o Maestri não dá):**
- Vários workspaces (projetos) com organização própria.
- Componentes customizados: métricas de uso, integrações externas, tickets do Jira, histórico do git, uso de contexto das IAs, "qualquer coisa que eu imaginar". Identidade visual própria.
- Modo **grade**: encaixar terminais e outros componentes em quadrantes, alternativo ao canvas infinito.

**Decisões do usuário (2026-10-22):**
1. **Entrega entre agentes por digitação na TUI, como base** (Claude, Codex, OpenCode, Antigravity). Hooks, onde existem (Claude, Codex), só confirmam e trazem o id da conversa. Sem turno de bootstrap.
2. **Componentes customizados = HTML/JS em iframe isolado com ponte `staticcore`.**
3. **Auto-resume para todos os terminais ao abrir**, opt-out por componente. Sessões pagas iniciam sozinhas ao abrir o app: decisão explícita do usuário.

## 2. Onde o v4 se perdeu (contexto para não repetir)

O v4 começou pelo "canal seguro entre agentes" e cresceu para dentro: hooks autenticados, fila por `codex queue`, trust por hash e versão do binário, turno de bootstrap com nonce, lista de versões testadas, árvore de processos, fallback .NET. Tudo funciona e está testado (272 testes, smoke), mas quase nada está no briefing. A dor D7 ("terminal primeiro") virou "o agente é um comando digitado no shell" e os presets saíram da barra; o usuário queria o modal do Maestri com presets. Lição: derivar lotes do briefing; robustez e segurança só entram por dor registrada em `progress/m2/DORES.md`.

## 3. Estado atual do código (mapa)

Stack: Electron 44 + TypeScript, React + React Flow (`@xyflow/react` 12.10), xterm.js (+ `@xterm/headless` e `addon-serialize` no main: a tela de cada terminal é serializável, remontar um card não perde conteúdo), node-pty (ConPTY), Zustand, `node:sqlite`, zod em `packages/protocol`, vitest, Playwright (`npm run test:desktop` = `scripts/smoke.mjs`), electron-builder (`npm run pack` → `release/win-unpacked`, `npm run install:stable` copia para `%LOCALAPPDATA%\Programs\staticCore`).

**Renderer (`src/renderer/`, Claude #2):** `src.tsx` (303 linhas: canvas RF, cards Terminal/Nota, barra, nav lateral de workspaces com `createWorkspace` e `ReactFlow key={active}`, polling de `queue`), `card-title.tsx` (título editável, `CardMenu`), `card-actions.ts` (`connectCards`, `defaultCapabilities`, `linkTargets`, Reabrir/Continuar via `api.prefill`), `agent-chips.tsx`, `queue.tsx` (painel Fila, `DeliveryBadge`), `edge-label.ts` (rótulo por `EdgeStatus.binding`), `human-input.ts`, `style.css`, `queue.css`.

**Main (`src/main/`):**
- Terminais: `terminals.ts` (PTY, tela headless, `prefill(id, text, {timeout, quiet})` que escreve na caixa do pwsh **sem Enter** só com prompt ocioso marcado por OSC 633;A e `lastTypedAt` sem digitação humana; `killTree` com `taskkill /T`), `shell-launch.ts` (pwsh `-NoExit -Command` após o perfil: `PROMPT_MARK` OSC 633, funções `claude`/`codex` → `stcore agent`, remoção de aliases do perfil com aviso, `SHELL_ISOLATION` só com `STCORE_SHELL_ISOLATION=1`), `test-shell.ts`.
- Invocações (L4.4, Codex + Claude): `invocations.ts` (serviço: reserve → prepare → started → ended, conexão de lifecycle no pipe, fail-closed se a conexão cai), `agent-invocation.ts` (`planClaude`/`planCodex`: argv do staticCore + argv do usuário, conflitos → `invocation_conflict`, `--resume <uuid>` vira resume da invocação; `rememberedArgv` com allowlist de persistência; `agentCommandLine` cita para PowerShell), `invocation-started.ts`, `session-registry.ts` (`agentForCard`/`lastAgent`/`requireAgent`; card pwsh ≠ invocação), `card-data.ts` (`withMainData`: `data.agent {provider, providerId}` e `data.agentCommand` no layout), `reopen.ts` (Reabrir/Continuar devolvem `prefill`), `edge-regrant.ts` (reaplica seleção lembrada quando o agente do card muda).
- Entrega e permissões: `dispatcher.ts` (RPCs do pipe: list/send/ask/check/note/role/queue/pause/resume/cancel/trust/inspect, `expectedAgentId` → `agent_changed`), `requests.ts` (pedidos em SQLite, envelopes idempotentes, FIFO, grants), `capabilities.ts` (capacidades por aresta com binding concreto; conectar = permitir: agente↔agente dois `ask`, terminal→nota read+edit, pwsh→agente ask; revogação pelo rótulo), `agent-queue.ts`, `claude-delivery.ts` + `claude-readiness.ts` (detector de caixa ociosa do Claude por fixtures de tela em `fixtures/`, transação paste → verificação → Enter), `claude-trust.ts` + `CLAUDE_VERSIONS` (gate por versão; hoje desliga a entrega se o `claude.exe` não está na lista), `codex-delivery.ts` + `codex-launch.ts` (`codex queue --thread`, bootstrap por argv com nonce, `CODEX_VERSIONS`), `roles.ts`, `primer.ts` (primer fixo de ambiente), `session-services.ts`.
- Infra: `pipe.ts` + `pipe-acl.ps1` (named pipe com identidade validada), `store.ts` (tabelas `workspaces {id,name,cwd,layout}`, `notes`), `database.ts`, `index.ts` (293 linhas: wiring, IPC, before-quit ordenado).

**CLI (`src/cli/`, Codex):** `stcore list|send|ask|check|note read/write/edit|role|queue|pause|resume|cancel|agent <provider>` com `--expected-agent-id`; `pipe-client.ps1` (fallback .NET, handshake `stcore-connected`); `help.ts`.

**Protocolo (`packages/protocol/`):** `index.ts` (Layout/Node/Edge zod, `QueueSnapshot.agent`, `EdgeStatus.binding`, `ReopenResult.prefill`, `CodexVersionInfo`), `invocations.ts`.

**Hooks hoje:** Claude recebe `-c hooks` (SessionStart, UserPromptSubmit, Stop) com token por sessão; o SessionStart do Claude dispara na abertura; o do Codex só no primeiro prompt (por isso o bootstrap). O hook dispatcher imprime `{}` e nunca injeta.

**Testes:** vitest 272/272; smoke Playwright com CLI falsa (`STCORE_FAKE_*`), `STCORE_SHELL_ISOLATION=1`, marca única conferida no `ConsoleHost_history.txt`; `scripts/acceptance.live.mjs` e `scripts/t3-claude.live.test.ts` abrem sessão paga e só rodam pelo usuário.

## 4. Decisões de desenho do v5

**4.1 Componente** é a unidade: `{id, type, name, options, area, workspaceId, active, edges}`. Tipos nativos: Terminal, Nota, Portal. Customizados: pasta em iframe. O menu flutuante lista nativos e customizados instalados. Todo componente tem o mesmo ciclo: criar (área + modal) → ativar (clique) → menu do ativo (Conectar, Renomear, Opções, Fechar/Remover) → conexões com capacidades por par de tipos.

**4.2 Terminal.** `data = {kind:'terminal', preset, name, startup, cwd, autoResume, agent?: {provider, providerId}, grid?}`. O id da conversa é **um campo só**, `data.agent.providerId`, escrito só pelo main (`withMainData`, confirmado por hook quando houver); não existe `conversationId` separado. `cwd` faz parte do card: o resume do Claude só encontra a sessão no diretório em que ela nasceu, por isso Reabrir e auto-resume relançam no mesmo cwd.
- `preset`: `claude | codex | opencode | antigravity | shell`. **Presets são dados**, não código: `%APPDATA%\staticCore\presets.json` (defaults embutidos; o usuário edita): `{id, label, defaultName, startup, binary, delivery: 'tui'|'none', resume: {kind:'flag'|'subcommand'|'none', template:'--resume {id}'|'resume {id}'|'--session {id}'|'--conversation {id}', last?:'--continue'}, hooks: boolean, detector: 'claude'|'codex'|'opencode'|'antigravity'|null}`. Lido **só no main** (`presets.ts`) e exposto por IPC; arquivo inválido ou preset desconhecido → defaults com aviso, `detector: null`, `delivery: 'none'`; card antigo cujo preset sumiu continua rodando o `startup` salvo.
- **Migração de cards existentes:** card claude/codex legado → `preset` do provedor + `startup` a partir do `agentCommand` lembrado (ou só o nome do binário); pwsh com `data.agent` → `preset` do provedor; pwsh puro → `shell`; `autoResume=true` só se houver comando de agente.
- `startup`: **configuração do usuário, salva verbatim** (ex.: `claude --model opus --advisor opus`). Fonte única de Reabrir e auto-resume; `data.agentCommand`/REMEMBER fica só como fallback para cards antigos sem `startup`. O modal avisa se o texto parecer conter segredo (vai para o disco).
- O card continua sendo um **pwsh** com `STCORE_*`; `startup` roda nele por **prefill + Enter** (o prefill já espera o prompt ocioso). `claude`/`codex` continuam funções → `stcore agent` (invocação identificada). OpenCode e Antigravity rodam como comando cru, sem invocação própria no primeiro momento.
- `autoResume` (padrão true): ao abrir, `startup` + resume do último id confirmado (`data.agent.providerId`); o resume só é anexado se o **primeiro token** do `startup` for o binário do preset e o `startup` ainda não tiver resume/`--continue`; senão o card mostra "retomada indeterminada" e roda só o `startup`. Um terminal por vez até a caixa do agente ficar pronta, com **teto de espera por card** (ex.: 60 s; login ou modal no card não trava os seguintes; o card fica marcado "aguardando você"); sem id confiável, só `startup` e o card mostra "retomada indeterminada". Testes e smoke nunca disparam (`STCORE_NO_AUTORUN=1`).

**4.3 Entrega por digitação (A5).** Adaptador de TUI por preset substitui `codex queue` e o gate por versão como transporte; hooks seguem instalados e autenticados para **identificar** (SessionStart) e **confirmar** (UserPromptSubmit com envelope exato). "Primeiro segundo" = primeira caixa comprovadamente pronta, não durante carregamento/login. Condições (todas obrigatórias): região editável vazia com cursor e placeholder do preset, estável em ≥2 amostras; sem seleção, modal, permissão, login, autocomplete de `/` ou `@`; invocação viva com geração atual (para presets com invocação) e nenhuma marca de prompt do pwsh depois do lançamento; revalidar antes do paste e antes do Enter; paste delimitado (bracketed) com controles filtrados e limite; Enter só se a tela mostrar o texto colado; região não vazia nunca é sobrescrita; digitação humana cancela a tentativa. Estados: `queued → attempting → attempted → confirmed | unknown`, e `failed` **só antes de qualquer escrita** (condições não atendidas, card sem agente, permissão). A verificação de tela antes do Enter comprova o **paste**, não a submissão; `confirmed` exige hook UserPromptSubmit com envelope exato (Claude, Codex) ou evidência inequívoca pós-Enter definida por preset (caixa vazia + eco do envelope na transcrição); tudo o mais depois de uma escrita é `unknown`, inclusive `attempting` interrompido por crash do app ou do agente. **Nunca retry automático**; `unknown` fica visível na Fila e **bloqueia** a próxima entrega àquele card até resolução manual (marcar entregue / reenviar com aviso de duplicação / cancelar). Preset ainda não validado com binário real recebe só o paste, sem Enter. **Presets crus (OpenCode, Antigravity) sem invocação:** o lançamento do `startup` registra uma **geração de lançamento** do card; dispatcher e grants fazem o binding a essa geração (não ao preset); a saída do agente é detectada pelo retorno do prompt do pwsh (marca OSC 633;A depois do lançamento) ou pelo fim do processo filho, e invalida a geração. Preset nunca é confundido com agente vivo. Risco residual aceito: PTY compartilhada com o pwsh; se doer, PTY dedicada ao agente.

**4.4 Componentes customizados (B2).** Pasta `%APPDATA%\staticCore\components\<id>\` com `component.json` `{id, name, icon, defaultSize, requests: {agents?, context?, git?, storage?, http?: [origins]}}` e `index.html`. Servida por `protocol.handle('stcore-component')`; iframe `sandbox="allow-scripts"` **sem** `allow-same-origin`; CSP **restritiva por diretiva** (`default-src 'none'; script-src stcore-component:; style-src stcore-component: 'unsafe-inline'; img-src stcore-component: data:; font-src stcore-component:; connect-src 'none'; form-action 'none'; frame-src 'none'; base-uri 'none'`), porque `connect-src 'none'` sozinho não impede saída de dados por imagem, formulário ou navegação; navegações do iframe mediadas pelo host (`will-navigate` bloqueado, links externos só via ponte com concessão); concessões e portas do MessageChannel invalidadas em reload ou troca de documento. Ponte: `MessageChannel` por instância, handshake autenticado, schemas zod versionados em `packages/protocol/components.ts`, validação de `event.source`. API v1: `workspace.info()`, `agents.list()`, `agents.status(id)`, `agents.context(id) → {value, source, at} | unknown`, `git.log(opts)` (paginado, `execFile` sem shell, repo fixado no cwd do workspace), `storage.get/set/remove` (namespace por componente, quota), `http.request` (só origens do manifesto concedidas pelo usuário; via `net.fetch` no main; allowlist de método, limites, redirecionamentos revalidados, bloqueio de destinos locais/privados; credenciais referenciadas no host, nunca devolvidas), `on('theme'|'agents'|'workspace')`. Concessão por componente + workspace + capacidade, como numa aresta; revogável. Tema por variáveis CSS injetadas. Três de fábrica: **Contexto dos agentes** (mostra `unknown` enquanto o main não tiver a métrica), **Git log**, **Jira** (token no host).

**4.5 Portal (B3).** Card navegador. Spike primeiro: `<webview>` (no DOM, segue pan/zoom e recorte; `webviewTag` só para o Portal, `partition` por workspace, sem `nodeIntegration`, sandbox) vs `WebContentsView` (fora do DOM, mais isolado, bounds sincronizados a cada pan/zoom). Decisão do Fable pela medição (foco, recorte, custo). Automação: broker no main com `webContents.debugger` (CDP) interno, **nunca** `--remote-debugging-port`; `stcore portal navigate|read|click|type|screenshot`; capacidade `portal` na aresta Terminal→Portal (conectar = permitir, como as outras). Cada comando é vinculado à **instância e geração** do Portal (id + contador que muda ao destruir a view ou trocar de target/navegar para outra origem); comando com geração antiga é recusado com erro próprio. Popups, downloads e permissões mediados. Risco visível: um comando age com a identidade web do usuário.

**4.6 Modo grade (B1).** Alternância canvas ↔ grade por workspace; `data.grid.slot` ao lado de `position`; mesmos nós e arestas (arestas como lista no menu do card); corpo do card separado do invólucro RF (feito em A0); xterm refaz fit na troca.

**4.7 Workspaces (A4).** Já existem no store com nav lateral e criação. Faltam renomear, fechar, remover, cwd por workspace, indicador de terminais vivos em workspaces ocultos, polling só do ativo. Terminais de workspaces não visíveis continuam rodando.

## 5. Lotes e checkpoints

Gate de todo checkpoint: typecheck + vitest + smoke no export exato da revisão, varredura de NUL/CR solto e de tokens, revisão cruzada (o outro agente ou subagente independente), commit pelo Fable. Cada item lista arquivos previstos, critérios de aceite e testes. Estimativas em checkpoints, não em dias.

### Lote 5.1 — Criar e ativar como no Maestri; agentes conversam desde a primeira caixa pronta

**A0 Refatoração do renderer (Claude #2, 1 checkpoint, pré-requisito).** `src/renderer/src.tsx` → `canvas/` (ReactFlow, modo-ferramenta, seleção), `cards/` (TerminalCard, NoteCard: corpo separado do invólucro RF, `Handle`s só no invólucro), `menus/` (barra/menu flutuante, CardMenu), `workspaces/` (nav lateral). Aceite: comportamento idêntico, smoke igual, nenhum arquivo acima de ~200 linhas. Testes: os existentes.

**A1 Criar componente (Claude #2, 3 checkpoints).**
- (a) Menu flutuante de componentes (Terminal, Nota, Portal desabilitado até B3, customizados vazio até B2) + modo-ferramenta: `panOnDrag` off, arrastar no pane desenha retângulo (`screenToFlowPosition`), solta → nó com `width/height` fixos e modal aberto. Aceite: desenhar uma área cria um card do tamanho desenhado; Esc cancela.
- (b) Modal de opções do Terminal: preset (lista de `presets.json`), nome, `startup`, cwd, autoResume; escolher preset preenche nome e `startup`, ambos editáveis; aviso de segredo. Persistência de `data.startup` no layout (`packages/protocol`: `TerminalData` com `preset`, `startup`, `autoResume`; contrato §6.1). Nota: modal com nome e cor.
- (c) Lançamento: ao confirmar, card pwsh nasce no `cwd` do card e `startup` roda por prefill + Enter através de **uma única função** `launchStartup(card, command)` no main. `STCORE_NO_AUTORUN=1` bloqueia o **Enter** dentro dela: o smoke confere o texto pré-digitado sem Enter; o vitest cobre o Enter com CLI falsa. `reopen.ts` passa a usar `startup`. Aceite: criar "Claude" roda `claude` no card sem toque; criar com `claude --model opus --advisor opus` roda exatamente isso; "Shell" não roda nada.
Arquivos: `src/renderer/menus/*`, `canvas/*`, `cards/*`, `src/main/presets.ts` (novo, Claude #2, dados + defaults), `src/main/startup-launch.ts` (novo), `reopen.ts`, `card-data.ts`, `index.ts` (IPC), `packages/protocol/index.ts` (contrato aprovado).

**A2 Ativação e menu por componente (Claude #2, 2 checkpoints).**
- (a) Seleção nativa do RF como "ativo": card inativo com overlay que captura o primeiro clique (xterm só recebe foco/teclado quando ativo), borda azul por CSS, Esc ou clique no pane desativa. Aceite: digitar com dois terminais abertos só vai para o ativo; rolar o canvas não ativa.
- (b) `NodeToolbar` do RF como menu flutuante do ativo: Conectar (reaproveita "Ligar a…" + drop no card), Renomear, Opções (reabre o modal de A1b), Fechar/Remover (terminal encerra; nota pede confirmação). Remove a barra atual de botões. Aceite: todas as ações da barra antiga existem no menu; smoke atualizado.
Arquivos: `src/renderer/canvas/*`, `menus/*`, `cards/*`, `style.css`.

**A5 Entrega por digitação (Codex, 4 checkpoints).**
- (a) Contrato e estados (§6.2, aprovado antes de código): `DeliveryAdapter` por preset, estados `queued → attempting → attempted → confirmed | unknown | failed`, bloqueio por card em `unknown`, RPCs de resolução (`stcore` e Fila: marcar entregue, reenviar com aviso, cancelar), remoção de `awaiting_human_turn`/bootstrap/nonce e do gate por versão como condição de entrega (`claude-trust` vira informativo).
- (b) Adaptadores Claude e Codex: detector por fixtures de tela (versão, tamanho, tema) estendendo `claude-readiness.ts`; transação paste → verificação → Enter reaproveitada; hooks como confirmação; `codex-delivery.ts` deixa `queue`. Aceite: dois cards novos, sem turno humano, `stcore ask` de um ao outro entrega e confirma; com modal aberto no destino, nada é escrito e o pedido fica `queued`.
- (c) Presets OpenCode e Antigravity: detectores por fixtures, **paste sem Enter** até validação com binário real pelo usuário; confirmação só pela tela.
- (d) Matriz adversarial (vitest com telas sintéticas): modal entre amostras, texto humano na caixa, digitação durante o paste, filho morto entre inspeção e escrita, paste/Enter, Enter consumido por popup; UX de resolução na Fila (Claude #2 faz o painel a partir do contrato).
Arquivos: `src/main/delivery/*` (novo: `adapter.ts`, `claude.ts`, `codex.ts`, `opencode.ts`, `antigravity.ts`, `states.ts`), `claude-readiness.ts`, `claude-delivery.ts`, `codex-delivery.ts`, `codex-launch.ts` (bootstrap sai), `dispatcher.ts`, `requests.ts`, `src/cli/*`, `fixtures/*`, `packages/protocol/delivery.ts` (novo).

### Lote 5.2 — Abrir o app religa tudo; vários projetos

**A3 Auto-resume (Codex 3 checkpoints + Claude #2 2).**
- Codex (a) política de identidade da conversa: `data.agent.providerId` por card/provedor/cwd (campo único, escrito só pelo main); nunca escolher por mtime global; `STCORE_NO_AUTORUN`; teto de espera por card na fila serial. `card-data.ts` é do Claude #2: o Codex especifica a política no contrato §6.5 e o Claude #2 edita o arquivo. (b) adaptadores Claude (`--resume <id>`, confirmado por SessionStart) e Codex (`resume <id>`, idem). (c) OpenCode (`--session <id>`, `--continue`) e Antigravity (`--conversation <id>`, `--continue`): id explícito preferido; sem hook, descoberta encapsulada (inventário antes/depois do launch, só candidato inequívoco); confirmar binários instalados antes de prometer retomada exata.
- Claude #2 (a) boot: fila em série de relançamentos (um por vez até a caixa pronta), aviso no card, opt-out no modal. (b) erro de id expirado → `startup` simples com aviso; "retomada indeterminada" visível.
Aceite: fechar o app com 3 terminais (Claude, Codex, Shell) e reabrir: Claude e Codex voltam na conversa anterior sem toque, Shell volta ao prompt; com `autoResume=false` o card volta vazio com `startup` pré-digitado.

**A4 Workspaces (Claude #2, 1 checkpoint).** Renomear, fechar, remover; cwd por workspace no modal do workspace; indicador de terminais vivos em workspaces ocultos; polling só do ativo. IPC em `index.ts`; `store.ts` já tem o necessário. Aceite: dois projetos abertos, trocar entre eles mantém os terminais rodando; `stcore list` continua restrito ao workspace do chamador.

### Lote 5.3 — Portal

**B3 (Codex 3 checkpoints + Claude #2 2).** Codex: (a) spike `<webview>` vs `WebContentsView` no canvas com zoom (medição → decisão do Fable); view e ciclo de vida, partição por workspace, popups/downloads/permissões mediados. (b) broker CDP interno + `stcore portal navigate|read|click|type|screenshot` + capacidade `portal` em `capabilities.ts` (Terminal→Portal). (c) recuperação: navegação troca de target, DevTools detach, view destruída. Claude #2: (a) PortalCard no canvas (URL, voltar/avançar/recarregar, foco sem roubar o xterm). (b) menu do Portal (conectar, opções) e indicador de "agente dirigindo". Aceite: um Claude conectado a um Portal abre uma URL, lê o texto e clica num botão por `stcore portal`; sem aresta, `stcore portal` falha com a mensagem de permissão padrão.

### Lote 5.4 — Componentes customizados

**B2 (Codex 4 checkpoints + Claude #2 2).** Codex: (a) host: protocolo `stcore-component://`, manifesto, MessageChannel autenticado, schemas em `packages/protocol/components.ts` (§6.4). (b) APIs só leitura (`workspace.info`, `agents.list/status/context`, `git.log`). (c) `storage` com namespace e quota em SQLite. (d) `http.request` mediado + concessão/revogação por capacidade. Claude #2: (a) ComponentCard: iframe sandbox, CSP, tema por variáveis, recarga ao salvar o arquivo. (b) tela de permissões do componente (o manifesto pede, o usuário concede como numa aresta) e os três componentes de fábrica em `components/` do repo. Aceite: criar uma pasta com `index.html` que lista os agentes do workspace e aparece no menu flutuante; componente sem `http` concedido não alcança a rede (CSP + ponte); Jira mostra tickets com token guardado pelo app.

### Lote 5.5 — Modo grade

**B1 (Claude #2, 2 checkpoints).** (a) alternância canvas ↔ grade por workspace, grade de quadrantes (2×2, 3×3, divisões) com `data.grid.slot`; (b) arestas como lista no menu do card, resize do xterm, persistência. Aceite: alternar não perde terminal nem conexão.

### Lote 5.6 — Identidade visual

**C1 (Claude #2).** Nome, ícone, paleta, tipografia, estados (ativo, agente ocupado, entrega pendente/`unknown`), exportados aos componentes por variáveis CSS. Entra depois de A e B1.

Depois de cada lote: pacote estável, uso real pelo usuário, dores em `progress/m2/DORES.md`. Nada fora do briefing entra sem dor registrada.

## 6. Contratos a aprovar antes de código (quem escreve → quem revisa → Fable aprova)

1. **`TerminalData` e presets** (Claude #2 → Codex): campos `preset`, `startup`, `cwd`, `autoResume`, `agent {provider, providerId}` (campo único do id da conversa, só o main escreve); formato de `presets.json` (com `binary`) e comportamento com arquivo inválido/preset desconhecido; regra de anexar resume (primeiro token = binário do preset, sem resume/`--continue` prévio); migração de cards existentes (§4.2); `launchStartup` e `STCORE_NO_AUTORUN`.
2. **Entrega por digitação** (Codex → Claude #2): `DeliveryAdapter` (`ready(screen) → {ready, reason}`, `paste`, `verify` = prova do paste, `submit`, `confirm` = hook exato ou evidência pós-Enter por preset), estados e transições (`failed` só antes de escrita; `unknown` após tentativa ambígua ou crash), geração de lançamento e detecção de saída para presets crus, RPCs de resolução, o que a Fila mostra, remoção do bootstrap e do gate por versão.
3. **Portal** (Codex → Claude #2): RPC `portal.*` com instância + geração, capacidade `portal`, invalidação ao destruir/trocar target, eventos para o card.
4. **Ponte de componentes** (Codex → Claude #2): `component.json`, handshake, API v1, erros, concessões, CSP por diretiva, mediação de navegações, invalidação em reload.
5. **Auto-resume** (Codex → Claude #2): política de `data.agent.providerId` (quando é confirmado, quando é descartado, descoberta para presets sem hook), fila de relançamento com teto por card, eventos de progresso/erro. `card-data.ts` editado pelo Claude #2.

Cada contrato é um arquivo em `progress/v5/contratos/` com exemplos; a aprovação é registrada no ledger.

## 7. Regras de trabalho

- **Posse de arquivos:** Claude #2 = `src/renderer/**`, `src/main/presets.ts`, `startup-launch.ts`, `reopen.ts`, `card-data.ts`, `index.ts` (wiring), `shell-launch.ts`, `terminals.ts`, `scripts/smoke.mjs`. Codex = `src/main/delivery/**`, `dispatcher.ts`, `requests.ts`, `agent-queue.ts` (passou ao Codex em 2026-10-22 com o contrato §6.2), `capabilities.ts`, `session-registry.ts`, `invocations.ts`, `pipe.ts`, `portal/**`, `components/**`, `src/cli/**`. `packages/protocol/**` só por contrato aprovado (quem escreveu o contrato edita). Fora da sua posse: proponha no relatório, não edite.
- **TS só por Edit/Write** (nunca heredoc, sed, python): já houve NUL/CR em arquivos duas vezes.
- **Testes:** Codex roda typecheck + vitest só dos arquivos dele dentro da sandbox, sem `npm test`; Claude #2 roda typecheck + `npm test` + `test:desktop`. A suíte completa no export exato é o gate do Fable. Nenhuma sessão paga, trust de hook ou auto-run em teste; só o usuário lança sessões reais (prefixo `!` no terminal dele).
- **Relatório de checkpoint** via `maestri ask "Claude Code #3" "<texto>"`: item, lista exata de arquivos tocados, resultado dos testes, resumo em até 5 linhas, decisões que precisam do Fable. Não commitar (git é read-only para o Codex; o Fable commita para os dois).
- **Compactação:** `/compact` quando passar de ~40% ao fim de um checkpoint (o Fable envia).
- **Dúvida de produto:** perguntar ao Fable em uma linha; não decidir por conta própria mudanças de comportamento visível.

## 8. Riscos

- Digitação indevida (modal aceito por Enter, texto do usuário, paste/Enter, texto caindo no pwsh): condições de §4.3, fixtures por preset/versão, estado desconhecido espera, sem retry.
- Custo do auto-resume: decisão do usuário; opt-out; série; `STCORE_NO_AUTORUN`.
- OpenCode e Antigravity: binários confirmados em 2026-10-23 (`opencode`, `agy`); seguem como preset de dados com comando cru e paste sem Enter até a fixture real.
- Segurança dos componentes: sandbox sem `allow-same-origin`, CSP sem rede, HTTP mediado, segredos no host; só leitura primeiro.
- Portal: CDP restrito a cinco comandos; foco; sessões autenticadas do usuário.
- Colisão de arquivos: A0 antes de A1/A2; posse em §7; `packages/protocol` só por contrato.
- Métrica de contexto das IAs não existe no main: o componente mostra `unknown` até existir (não inventar porcentagem).

## 9. Glossário

- **Card / componente:** nó do canvas. **Terminal:** card pwsh; **invocação:** um agente rodando dentro do card, identificado pelo wrapper `stcore agent`. **Preset:** dados que preenchem nome, `startup`, detector e resume. **`startup`:** comando de inicialização do usuário, verbatim.
- **Entrega:** levar um pedido (`stcore send/ask`) à caixa do agente destino. **Adaptador de TUI:** detector + paste + verificação + Enter por preset. **Confirmação:** hook UserPromptSubmit com envelope exato (Claude, Codex) ou verificação de tela.
- **Capacidade / aresta:** permissão entre dois componentes; conectar = permitir; rótulo revoga; **binding:** identidades concretas das pontas.
- **Fila:** painel de pedidos por card (queued, attempting, attempted, confirmed, unknown, failed, paused).
- **Gate:** typecheck + vitest + smoke no export exato + varredura + revisão cruzada, pelo Fable.

## 10. Estado (2026-10-23, 01:00)

- **Lote 5.1 completo:** A0, A1(a–c), A2, A5(a–d) + wiring do host de entrega no main. Claude e Codex seguem em *paste-only* até a captura real de tela (menu Dev do card, depende do usuário).
- **Lote 5.2 completo:** A3 (coordenador de boot serial, associação da conversa, auto-resume com teto de 60 s; aceite real com sessões pagas pendente do usuário) e A4 (workspaces: fechar/reabrir/remover, cwd, terminais vivos, um canvas montado por projeto).
- **Lote 5.3 (Portal) completo em código:** spike decidido por `<webview>`; B3.1, B3.2 (+ correções da revisão), PortalCard e B3.3(b) (confirmação de identidade, faixa "Agente dirigindo", Interromper) na main; falta o gate visual real (150%, foco com digitação simultânea).
- **Lote 5.5 completo:** B1 modo grade.
- **Lote 5.4 (componentes) em curso:** contrato §6.4 aprovado com ajustes; na main B2(a) host (pacotes, protocolo `stcore-component://` por instância com CSP, ponte MessageChannelMain, watcher), B2(b) APIs só leitura (workspace, agentes com contexto `unknown`, git log) e a UI parte 1 (ComponentCard em iframe isolado, menu Customizados, componente "Olá"); B2(c) decisões persistidas + storage com quota e B2(d) HTTP mediado + `jira.search` + credenciais com safeStorage na main (34725f7, SQLite v7); falta a UI parte 2 (permissões por capacidade, gerenciador de credenciais, 3 componentes de fábrica, router ligado), em curso com o Claude #2.
- **Lote 5.6 (identidade visual):** o usuário está montando o sistema de design num artifact do Claude web e vai exportá-lo; ele substitui as três direções da nota "Identidade visual". C1 (tokens `--sc-*`, ícone em SVG com variante 16 px, `.ico` e `win.icon`) começa quando o export chegar. Presets: OpenCode confirmado; Antigravity usa o binário `agy` (97e8e0f).
- Detalhe por checkpoint em `progress/v5/PROGRESS.md`; contratos em `progress/v5/contratos/`.
