# Plano v5 (2026-10-22): staticCore como orquestrador de agentes

Fonte: `progress/v5/briefing.md` (texto do usuário + 3 decisões). Pareceres de viabilidade incorporados: Claude Code #2 (renderer/UX) e Codex #2 (backend/entrega), 2026-10-22. Substitui a direção do Plano v4 (§16 da nota "Plano") a partir daqui. **Aguarda aprovação do usuário antes de qualquer código.**

## 1. Objetivo

Um orquestrador de agentes local, com a superfície do Maestri (criar componente pelo menu flutuante, desenhar a área, modal de opções, ativar por clique, menu por componente, conectar), vários workspaces, componentes customizados escritos pelo usuário ou pelos agentes, Portal dirigido pelos agentes, modo grade alternativo ao canvas, e identidade visual própria. Critério de sucesso de cada lote: o usuário usa aquela parte no dia seguinte e ela substitui o equivalente do Maestri.

## 2. Decisões fechadas

1. **Entrega entre agentes por digitação na TUI, como base** (Claude, Codex, OpenCode, Antigravity). "Primeiro segundo" significa a primeira caixa comprovadamente pronta, não durante carregamento ou login. Hooks, onde existem (Claude, Codex), seguem autenticados e só confirmam: SessionStart identifica a conversa, UserPromptSubmit confirma o envelope exato. Sem turno de bootstrap. Saem como transporte: `codex queue`, nonce, `awaiting_human_turn`, dependência de SessionStart para liberar escrita; a lista de versões testadas vira informativa. O critério do M0 ("zero injeção indevida") permanece como condições do adaptador: região editável vazia com cursor e placeholder do preset, estável em mais de uma amostra, sem seleção, modal, permissão, login ou autocomplete de `/` ou `@`; invocação viva com geração atual e marca de retorno ao prompt do pwsh ausente, revalidadas antes do paste e antes do Enter; paste delimitado com controles filtrados; Enter só se a tela mostrar o texto colado; região não vazia nunca é sobrescrita e digitação humana cancela a tentativa. Depois de qualquer escrita o pedido fica `attempted`/`unknown`, nunca há retry automático, "não confirmado" fica visível e bloqueia a próxima entrega àquele card até resolução explícita; reenvio manual avisa duplicação. Preset ainda não validado recebe só o paste, sem Enter. Risco residual aceito: a PTY é compartilhada com o pwsh e o filho pode morrer entre a inspeção e a escrita; se isso doer, a alternativa é PTY dedicada ao agente.
2. **Componentes customizados em HTML/JS num iframe isolado com ponte.** Uma pasta por componente (`component.json` + `index.html`) servida por protocolo próprio (`stcore-component://<id>/`), iframe `sandbox="allow-scripts"` sem `allow-same-origin`, CSP sem rede (`connect-src 'none'`); a ponte `staticcore` é um MessageChannel por instância, tipado e versionado em `packages/protocol`, validando a janela de origem; nunca expõe ipcRenderer, Node, tokens ou filesystem. O manifesto pede capacidades (agents, context, git, storage, http hosts) e o usuário concede e revoga como numa aresta; HTTP só pelo main (`net.fetch`), com allowlist de origem e método, limites, redirecionamentos revalidados e bloqueio de destinos locais/privados; credenciais ficam no host. Tema por variáveis CSS injetadas e evento `theme`.
3. **Auto-resume para todos os terminais ao abrir**, opt-out por componente (`data.autoResume=false`). Decisão explícita do usuário: sessões pagas iniciam automaticamente ao abrir o app. Relançamento em série, um por vez até a caixa do agente ficar pronta. Id de conversa isolado por card, provedor e cwd; nunca substituir id ausente por conversa alheia por mtime global; sem id confiável, o card mostra "retomada indeterminada" e usa só o comando (ou o "continuar última" do CLI, como fallback informado). Smoke e testes nunca disparam auto-run nem auto-resume (flag de ambiente, como `STCORE_SHELL_ISOLATION`).

**Decisões do coordenador a partir dos pareceres:**
- **Comando de inicialização é configuração do usuário e é salvo verbatim** em `data.startup` (ex.: `claude --model opus --advisor opus`), como no Maestri. O comando lembrado por allowlist (`data.agentCommand`/REMEMBER) deixa de ser a fonte de Reabrir e auto-resume; fica só como fallback para cards sem `startup`. Ao salvar um comando que pareça conter segredo, o modal avisa que ele vai para o disco.
- **Presets são dados**, não código: lista editável na configuração (nome, comando padrão, forma de resume, hooks sim/não, detector), para OpenCode e Antigravity entrarem e mudarem sem release. OpenCode e Antigravity rodam como comando cru (sem função pwsh nem invocação própria no primeiro momento); entrega só por digitação; resume via `--session <id>`/`--continue` (OpenCode) e `--conversation <id>`/`--continue` (Antigravity), a confirmar com os binários instalados antes de prometer retomada exata.
- **Portal: spike antes de escolher.** Claude #2 prefere `<webview>` no canvas (segue pan/zoom e recorte do DOM); Codex prefere `WebContentsView` (fora do DOM, mais isolado, bounds sincronizados à mão). Checkpoint 1 do Portal é um spike dos dois no canvas com zoom, medindo foco, recorte e custo; a escolha é minha com base na medição. Em comum: conteúdo remoto sem Node nem preload privilegiado, partição por workspace, popups/downloads/permissões mediados, automação via `webContents.debugger` (CDP) interno, nunca `--remote-debugging-port`.
- **Checkpoint 0 de refatoração** antes da frente A: `src/renderer/src.tsx` (303 linhas densas) quebrado em `canvas/`, `cards/`, `menus/`, separando o corpo do card do invólucro do React Flow (pré-requisito do modo grade e de A1/A2 não colidirem).
- **Portal antes dos componentes customizados**: é o segundo componente mais usado pelo usuário e define o padrão de capacidade para conteúdo web que a ponte reaproveita. Modo grade por último.

**Mantido do que existe:** Electron + TS + React Flow 12 + xterm (headless + serialize, remontar card não perde tela) + `node:sqlite`; card de terminal = pwsh com `STCORE_*`; `claude`/`codex` via `stcore agent` com invocação identificada; prefill com espera do prompt ocioso; conectar = permitir com revogação no rótulo e grants por binding; Requests/SQLite, envelopes idempotentes, FIFO, pause/cancel; notas markdown; `stcore` (list/send/ask/check/note/role); shutdown limpo; instalação estável; workspaces no store com nav lateral e `createWorkspace` já existentes.

**Sai da prioridade:** F4 do L4.4, validação do L4.1, bootstrap do Codex, trust por versão como gate.

## 3. Modelo unificador: componente

Todo componente tem id, tipo, nome, opções, área (posição e tamanho no canvas; `data.grid.slot` na grade), workspace, estado ativo e conexões cujas capacidades dependem dos tipos nas pontas. Tipos nativos: **Terminal**, **Nota**, **Portal**. Customizados: pasta de componente em iframe. O menu flutuante lista nativos e customizados instalados.

**Terminal:** preset (`claude` | `codex` | `opencode` | `antigravity` | `shell`), nome (preenchido pelo preset, editável), `startup` (preenchido pelo preset, editável, verbatim), cwd (padrão o do workspace), `autoResume` (ligado). O preset define o adaptador de entrega (detector, resume, hooks). Shell não recebe entrega.

## 4. Frentes e lotes

Cada lote é usável sozinho e passa pelo gate atual (typecheck + vitest + smoke no export exato, revisão cruzada, varredura de NUL/tokens). Estimativas em checkpoints de entrega, não em dias.

### Frente A: superfície Maestri

- **A0 Refatoração do renderer** (Claude #2, 1 checkpoint): `src.tsx` em `canvas/`, `cards/`, `menus/`; corpo do card separado do invólucro RF; sem mudança de comportamento (smoke igual).
- **A1 Criar componente como no Maestri** (Claude #2, 3 checkpoints): menu flutuante; modo-ferramenta no canvas (panOnDrag off, retângulo via `screenToFlowPosition`) desenha a área; modal com presets preenchendo nome e `startup` editáveis; ao confirmar, card pwsh nasce e `startup` roda por prefill **com Enter** (espera do prompt ocioso já existente), atrás de uma única função de lançamento testada com CLI falsa, mesma barreira do smoke. Presets como dados.
- **A2 Ativação e menu por componente** (Claude #2, 2 checkpoints): seleção nativa do RF; card inativo com overlay que captura o clique (xterm só recebe foco quando ativo); borda azul; `NodeToolbar` como menu flutuante: Conectar (reaproveita "Ligar a…" e drop no card), Renomear, Opções (reabre o modal), Fechar/Remover; Esc ou clique no pane desativa. Remove a barra atual.
- **A5 Entrega por digitação** (Codex, 4 checkpoints): (1) contrato e estados (`attempted`/`unknown`/confirmado, bloqueio por card, resolução manual, UX na Fila); (2) adaptador Claude + Codex (detector por fixtures de versão, tamanho e tema; paste → verificação → Enter; hooks como confirmação; remoção do bootstrap e do gate por versão); (3) presets OpenCode + Antigravity (paste sem Enter até validar); (4) matriz adversarial (modal entre amostras, texto humano, paste/Enter, filho morto) e UX de resolução.

### Frente B: dia a dia

- **A3 Auto-resume ao abrir** (Codex backend 3 checkpoints + Claude UI 2): persistência e política (id por card/provedor/cwd, opt-out, flag de ambiente); adaptadores Claude/Codex (`--resume <id>`, `resume <id>`, confirmados por SessionStart); descoberta e adaptadores OpenCode/Antigravity (id explícito preferido, fallback "continuar última" informado). UI: relançamento em série no boot, erro de id expirado cai para `startup` simples com aviso no card.
- **A4 Workspaces** (Claude #2, 1 checkpoint): renomear, fechar, remover; cwd por workspace; indicador de terminais vivos em workspaces ocultos; polling só do ativo. Terminais de workspaces não visíveis continuam rodando.

### Frente C: componentes e Portal

- **B3 Portal** (Codex 3 checkpoints + Claude 2): spike `<webview>` vs `WebContentsView` no canvas (decisão do Fable); view e ciclo de vida com partição por workspace; broker CDP interno com `stcore portal <navigate|read|click|type|screenshot>` e capacidade `portal` na aresta Terminal→Portal; integração ao canvas e recuperação (navegação troca de target, DevTools detach). Risco aceito e visível: um comando de automação age com a identidade web do usuário.
- **B2 SDK de componentes** (Codex host/ponte 4 checkpoints + Claude host do iframe 2): host e handshake (protocolo `stcore-component://`, MessageChannel autenticado por instância, manifesto); APIs só leitura (`workspace.info`, `agents.list/status`, `agents.context` com valor, fonte e data ou `unknown`, `git.log` paginado via `execFile` sem shell); `storage.get/set/remove` com namespace e quota; `http.request` mediado com permissões e revogação. Três componentes de fábrica: **Contexto dos agentes**, **Git log**, **Jira**. Risco: dados de contexto das IAs não existem hoje no main; o componente mostra `unknown` até existirem.
- **B1 Modo grade** (Claude #2, 2 checkpoints): alternância canvas ↔ grade por workspace; células recebem componentes existentes (`data.grid.slot`); arestas como lista no menu do card; resize do xterm na troca.

### Frente D: identidade visual

- **C1 Tema** (Claude #2): nome, ícone, paleta, tipografia, estados (ativo, agente ocupado, entrega pendente), exportados aos componentes por variáveis CSS. Entra depois de A e B1.

## 5. Ordem

1. **Lote 5.1:** A0 → A1 + A2 (Claude #2) em paralelo com A5 (Codex). Resultado: criar e ativar componentes como no Maestri; agentes conversam desde a primeira caixa pronta, sem bootstrap.
2. **Lote 5.2:** A3 + A4. Resultado: abrir o app religa tudo; vários projetos.
3. **Lote 5.3:** B3 Portal.
4. **Lote 5.4:** B2 componentes customizados.
5. **Lote 5.5:** B1 modo grade.
6. **Lote 5.6:** C1 identidade.

Depois de cada lote: pacote estável, uso real, dores em `progress/m2/DORES.md`. Nada fora do briefing entra sem dor registrada. Total estimado: ~19 checkpoints de renderer (Claude #2) e ~14 de backend (Codex).

## 6. O que muda na tubulação atual

- A5 substitui `codex-delivery`/`claude-delivery` por adaptadores de digitação por preset; hooks continuam instalados para id e confirmação; `claude-trust`/`CLAUDE_VERSIONS` informativos; bootstrap do Codex sai.
- A1 introduz `data.startup` e presets como dados; `reopen.ts` passa a usar `startup`.
- A3 generaliza `reopen.ts` em relançamento em série no boot.
- A4 expõe no IPC renomear/fechar/remover workspace.
- B3 adiciona `portal` ao protocolo, ao `stcore` e às capacidades.
- B2 adiciona o host de iframe no renderer e o módulo `components` no main.

## 7. Riscos e resposta

- **Digitação indevida:** condições da decisão 1; fixtures por preset e versão; estado desconhecido espera; sem retry.
- **Custo do auto-resume:** decisão do usuário; opt-out; série; flag de ambiente para testes.
- **OpenCode e Antigravity:** binários a confirmar; entram como preset de dados com comando cru e paste sem Enter até validação.
- **Segurança dos componentes:** sandbox sem `allow-same-origin`, CSP sem rede, HTTP mediado com allowlist e bloqueio de destinos privados, segredos no host; começa só leitura.
- **Portal:** poder do CDP restrito a cinco comandos; foco roubado do xterm; sessões autenticadas do usuário.
- **Colisão de arquivos:** A0 antes de A1/A2; Claude #2 no renderer, Codex no main/CLI; fronteiras em `packages/protocol` só por contrato aprovado.

## 8. Papéis

Claude Code #2: renderer/UX (A0, A1, A2, A4, UI de A3, host do iframe, canvas do Portal, B1, C1). Codex #2: main/entrega/CLI (A5, backend de A3, broker do Portal, host e ponte de B2). Fable: plano, lotes, gate, commits, revisões cruzadas, ledger em `progress/v5/PROGRESS.md`.
