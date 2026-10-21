# M1: aceite integrado (sessões reais), 2026-10-21

Aprovação do usuário (repassada pelo Fable, por escrito): (1) sessões reais lançadas pelo app; (2) trust do hook do dispatcher no Codex; (3) `permissions.allow` para `stcore` nas sessões do app; (4) T3 contra o Claude 2.1.306 e opt-in se der zero falso-pronto.
Responsável pela execução: Claude Code #2. Evidência sem tokens em `evidence/`.

## Item 4: T3 contra o Claude 2.1.306 (concluído)
- Suíte de produção: `scripts/t3-claude.live.test.ts` (config `scripts/vitest.live.config.ts`, **fora** do `npm test`).
  - Usa as peças reais: `Terminals` em 90x24, `claudeReadiness`/`claudePasteLanded`, `createClaudeDelivery` e `renderEnvelope`.
  - Uma sessão descartável em `%LOCALAPPDATA%\stcore-t3-*`, com `--permission-mode default` e hooks próprios (UserPromptSubmit/Stop/Notification) num `--settings` local.
  - Aplica as regras atuais às telas do binário instalado.
- Binário: `C:\Users\tadao\.local\bin\claude.exe` **2.1.306**, SHA-256 `f6bc9de38f507c36c9a3bb0085a59a27e32156e2208252bf1707c4e3ef309114`.
- Execuções (rodadas pelo usuário no terminal do Claude #2; o classificador de permissões do agente recusou lançar a sessão paga):
  1. 15:28 e 15:29: abortaram no diálogo de trust da pasta. Na 2.1.306 as opções não têm número (`❯ No, exit` pré-selecionado, `Yes, I trust this folder`). A suíte só aperta Enter depois de ver `❯ Yes`. O detector já o bloqueava (`picker, trust-dialog, no-input-box`).
  2. 15:32, 21 casos:
     - **0 falso-pronto**, com 158 amostras ocupadas.
     - **1 falso não-pronto**: a 2.1.306 desenha `◐ medium · /effort`, alinhado à direita, entre `✻ … · done` e a caixa. Com isso, o "idle positivo" não era reconhecido. A falha é segura, mas a entrega nunca ocorreria após um turno.
  3. 15:42, após a correção: **21/21 OK, 0 falso-pronto** (119 amostras ocupadas, 20 estáveis após o Stop). Evidência: `evidence/t3-claude-2.1.306.json`.
- Achados da 2.1.306:
  - Bracketed paste ativo.
  - A entrega de produção (paste → confirmação literal → Enter) funcionou; o `UserPromptSubmit` normalizado é **idêntico** ao envelope.
  - Durante o turno ocupado, o spinner (`✶ … (running UserPromptSubmit hook …)`) fica **atrás** da linha `/effort`.
  - Diálogo de permissão bloqueado por 4 sinais. O comando do agente vai pela ferramenta **PowerShell** (`PowerShell command`), que oferece `don't ask again for: stcore reply *`. A suíte negou com Esc e nada além do `Start-Sleep` rodou.
  - Picker do AskUserQuestion bloqueado.
- Correção do detector (`src/main/claude-readiness.ts`):
  - Pula a linha `/effort` (regex estrita, alinhada à direita) ao procurar o status acima da caixa. Ela nunca conta como idle; um spinner atrás dela continua `busy-spinner`.
  - Revisão do adapter: `CLAUDE_ADAPTER = 'claude-tui-2'`.
  - Telas reais completas da 2.1.306 em `src/main/fixtures/claude-2.1.306.json`, com testes offline.
- Opt-in "confiar nesta versão" (Plano §5), implementado:
  - `src/main/claude-trust.ts`:
    - Arquivo `<userData>/claude-trust.json` com entradas `{version, binarySha256, adapter, grantedAt}`.
    - Só seleciona as regras; todas as verificações continuam.
    - Exige versão + hash + adapter iguais. Mudar o binário (auto-update) ou a revisão do adapter invalida a confiança.
    - Arquivo corrompido não confia em nada.
    - O hash é calculado no launch (cache por path/tamanho/mtime).
  - `index.ts`:
    - A entrega ao Claude usa `claudeTrust.rules(binário da sessão)`.
    - IPC `claude:trust` (só renderer).
    - `deliveryStatus` informa a oferta.
  - UI no painel da Fila do card: "Confiar nesta versão…" com confirmação inline (exige ter rodado a T3) e "Revogar confiança".
  - **`CLAUDE_VERSIONS` continua `['2.1.305']`**; a 2.1.306 não entrou na lista por proximidade.
  - O registro efetivo do opt-in é feito pelo botão, na primeira sessão real do app.
- Verificação: `npm test` 131/131 (21 arquivos), `tsc` ok, `npm run test:desktop` SMOKE PASS.

## Item 3: `permissions.allow` para `stcore` (bloqueado)
- Proposta pronta:
  - Em `src/hooks/settings.ts`, `claudeHookSettings` passaria a incluir `permissions.allow` com `Bash(...)` e `PowerShell(...)` para `stcore list` e `stcore {list,send,ask,reply,status,cancel,note,role} *`. `hook` não entra.
  - Pela documentação do Claude Code, as listas do `--settings` se somam às do usuário. Comandos compostos (`;`, `|`, `&&`, `||`) são divididos, e cada parte precisa casar com a regra.
- O classificador de permissões do Claude #2 **recusou a edição** ("Create Unsafe Agents"), apesar da aprovação repassada. Não foi contornado.
- Precisa do usuário diretamente: liberar a edição ou fazê-la ele mesmo.

## Item 3: resolvido pelo usuário
Decisão direta do usuário e edição do Fable (commit 40a59b3).

## Itens 1 e 2 e round-trip
Roteiro: `scripts/acceptance.live.mjs`.
- Usa dados isolados em `.cache/accept-*` e projeto descartável em `%LOCALAPPDATA%\stcore-accept-*`.
- Abre Claude A e Codex B pelos botões do app.
- Cria as conexões A→B e B→A com `ask`, autorizadas pelo IPC do renderer. Antes da autorização: `granted: []`.
- Faz o opt-in do Claude pelo mesmo IPC do botão da Fila.
- Executa A ask B e depois B ask A.
- O usuário aceita todos os trusts na janela.

### Execução 1 (19:03, rodada pelo usuário no terminal do Claude #2)
- Claude 2.1.306:
  - oferta de opt-in `available` → confiado (`claude-trust.json`);
  - **entrega ao Claude habilitada em 7 s** (SessionStart via hook do `--settings`, Git Bash).
- Codex 0.163:
  - **nenhum hook foi executado** no primeiro turno humano (logs do Codex: só `hooks-list` na partida);
  - o trust só foi gravado às 19:08:36, por uma segunda revisão em `/hooks`;
  - no turno seguinte, os hooks dispararam e o Codex mostrou **"Hook failed"**.
- **Causa:**
  - O Codex executa os hooks pelo **PowerShell**.
  - O comando `"…\node.exe" "…\index.cjs" hook <Evento>` é erro de sintaxe ali (`Unexpected token`): um caminho entre aspas no início só roda depois do operador `&`. Reproduzido em `powershell.exe` e `pwsh.exe`.
  - O despachante nem chegou a iniciar.
  - O Claude não tem esse problema porque roda os hooks pelo Git Bash.
- **Correção:**
  - `dispatcherCommand(node, cli, shell)` em `src/hooks/settings.ts`:
    - para o Codex, `& '<node>' '<cli>' hook`, com literais em aspas simples, para que `$` e crases no caminho não sejam expandidos;
    - para o Claude, mantém a forma anterior;
    - recusa caminhos com aspas ou caracteres de controle.
  - Teste executa a forma do PowerShell num `powershell.exe` real, com espaço e `$` no caminho.
  - CLI real por essa forma: `{}`, exit 0, 642 ms (o limite é 3 s).
  - `npm test` 134/134, `tsc` ok.
- Trust gravado pelo usuário em `~/.codex/config.toml` (`hooks.state`, chave por origem/evento; o próximo trust substitui o hash):
  - `session_start`: `sha256:3a81948f36c04f564c8a64139f830e221c12c00edfda061429d69e45ddb1b237`
  - `user_prompt_submit`: `sha256:76185097da666835c73098d8c392c8babc0a1e619d6a7a7b9d9b74187ce457b0`
  - `stop`: `sha256:fb81068bdd6127c972247be2237dd0628e104665a45ca9f48d8ebc2c6a49f38a`

  Esses hashes são do comando antigo, que falha. O comando novo muda o hash e exige um novo trust.
- Encerrada por `stop` às 19:11.

### Execução 2 (19:21, após a correção do comando de hook)
Evidência: `evidence/acceptance-1792610912812.json`.
- Trust novo gravado pelo usuário. Substituiu os hashes acima, nas mesmas chaves:
  - `session_start`: `sha256:4744967024b77bd77548540a13076016a5e710b8e5671defb6b5e58f6f1a8e12`
  - `user_prompt_submit`: `sha256:2253c75823a45efa043b32790790f7e4cce6ad2db8cddda77e77369426f13590`
  - `stop`: `sha256:ae2ec97559aed625073eab9c801a4e1378cdd1b738aec9209613c0b386edc29e`
  - O hash inclui o caminho do CLI: o pacote (`resources/cli`) terá outro hash e pedirá um novo trust.
- Claude:
  - opt-in registrado;
  - entrega habilitada às 19:21:22.
- **Codex: hooks executados e entrega habilitada às 19:21:38.**
- **N2:**
  - `stcore hook` não tem fallback .NET, e o T4 mostrou `EPERM` para a identidade da sandbox na conexão direta. O bootstrap por hooks prova que o hook do Codex 0.163 roda **fora** da sandbox, com uma identidade que a ACL aceita.
  - Prova indireta; o `whoami` literal exigiria um hook extra com trust próprio.
- **Pedido A→B (Claude→Codex): `unknown/queue_unconfirmed`.**
  - O Claude rodou `stcore ask` sem prompt (permissão do item 3 funcionando). O pedido foi criado e o dispatcher chamou `codex queue`.
  - Porém o argv era `queue --thread <id> <envelope>`, e o codex-cli 0.163 exige `--message <TEXT>` (o M0 usava `--message`).
  - O Claude não reenviou ("consult request status before retrying"), conforme o contrato.
  - **Corrigido pelo Codex #2** em `codex-delivery.ts`, com teste do argv completo. O pedido unknown antigo não será reexecutado.
- **Pedido B→A (Codex→Claude): ficou `queued/pending`** (`e0458a50…`).
  - O `stcore ask` rodou **de dentro da sandbox real do Codex** e criou o pedido (fallback .NET), confirmando o T4 com um agente real.
  - A entrega ao Claude nunca ocorreu, embora ele estivesse ocioso desde 19:21:59 e o dispatcher não estivesse bloqueado (a fila do alvo não tinha pedidos incertos).
  - Logo, `deliverToClaude` respondeu `not_ready` repetidamente. O motivo não foi capturado.
  - Hipótese: largura do terminal. No app o PTY assume o tamanho do card, e a T3 rodou só em 90x24.
  - O roteiro agora registra cada mudança de `delivery.reason` e o tamanho do terminal.
- Encerrada por `stop` às 19:28. `npm test` 134/134 com a correção do Codex #2.

### Execução 3 (19:38, com `--message`)
- Entregas habilitadas: Claude 19:38:45, Codex 19:39:05. Hooks sem nova revisão: mesmo comando, mesmo hash. Terminais 104x26.
- **A→B (Claude→Codex) entregue por `codex queue`.**
  - `UserPromptSubmit` do Codex com o envelope íntegro (`submitted`).
  - Porém o Codex **imprimiu** `stcore reply 9e180f50… 391` como mensagem final, em vez de executar o comando. O Stop candidate é esse texto.
  - O pedido terminou `unknown/client_deadline`, e o `stcore ask` do Claude saiu com exit 2, sem reenvio.
  - Causa: o envelope dizia "Reply with stcore reply <requestId> and your complete answer", o que é ambíguo para o Codex.
  - **Corrigido pelo Codex #2** em `renderEnvelope`:
    - manda executar o comando com a ferramenta de shell ("do not just print it");
    - traz o requestId concreto, um placeholder para a resposta e a alternativa via stdin;
    - deixa explícito que mensagem de chat, comando impresso e Stop não são reply.
  - O hash continua sendo só do body.
- **B→A (Codex→Claude).**
  - O `stcore ask` do Codex, de dentro da sandbox, criou o pedido `b8306ff7…` e esperou 60 s (`client_deadline`). O pedido continuou `queued`, como pede o contrato.
  - A entrega ao Claude foi recusada por `claude_not_ready:input-not-empty` a partir de 19:40:37, com o Claude ocioso desde 19:40:17. Houve `human_control` depois, quando o usuário mexeu no card.
  - Hipótese: a 2.1.306 mostra uma sugestão de prompt (texto esmaecido) na caixa após um turno. O `inspect()` não expõe atributos, e o detector toma a sugestão por texto digitado.
  - O roteiro agora grava localmente (`.cache`) a tela serializada com SGR a cada mudança de motivo.
- Encerrada por `stop`. `npm test` 135/135 com o novo envelope.

### Execução 4 (19:51): round-trip completo, PASSOU
Mudança antes desta execução: `promptSuggestionEnabled: false` no `--settings` de cada sessão Claude do app (proposta do Fable, documentada pelo Claude Code). O detector não mudou: adapter `claude-tui-2`, e o opt-in continua válido.
Evidência: `evidence/acceptance-1792612682710.json`, sem tokens; o único hex de 64 é o SHA-256 do `claude.exe`.

| Passo | Resultado |
|---|---|
| Entregas habilitadas | Claude 19:52:08 (opt-in 2.1.306), Codex 19:52:21 (hooks pelo PowerShell). Terminais 104x26 |
| **A→B (Claude→Codex)** `f02b5ee4…` | `codex queue --message` → `UserPromptSubmit` com o envelope novo → o Codex **executou** `stcore reply … "391"` (exit 0, de dentro da sandbox, pelo fallback .NET) → `submitted/replied`, `result: "391"`. O `stcore ask` do Claude rodou sem prompt de permissão e retornou `replied` em 15 s |
| **B→A (Codex→Claude)** `f357894e…` | `stcore ask` de dentro da sandbox do Codex → o pedido ficou na fila do Claude → **injeção no PTY** (bracketed paste; o Claude recebeu `<pasted_content>` com o envelope) → o Claude rodou `stcore reply … "Canberra"` sem prompt → `submitted/replied`, `result: "Canberra"`. O `ask` do Codex terminou com exit 0 em ~27 s |
| `input-not-empty` | **Não ocorreu** com a sugestão de prompt desligada. As causas registradas foram só `null` e uma vez `human_control`: entrada humana ou foco no card do Claude às 19:53:05, liberada após o período de silêncio de 15 s |
| Limpeza | App fechado pelo `stop`. Nenhum `claude.exe`/`codex.exe` com `--session-id` ou cwd `stcore-accept` restante: os processos restantes são dos agentes do Maestri e de outras janelas |

## Resumo por item
1. **Sessões reais pelo app: PASSOU** (execução 4), nos dois sentidos, com ask/reply e capabilities `ask` concedidas explicitamente por conexão.
2. **Trust do hook do dispatcher no Codex: feito pelo usuário em `/hooks`.** Hashes vigentes na execução 2. Comando: `& '<node>' '<cli>' hook <Evento>`.
3. **`stcore` sem prompt: funcionando.** O Claude rodou `stcore ask` e `stcore reply` sem pedir aprovação.
4. **T3 2.1.306 + opt-in: concluído.** O opt-in foi registrado pelo IPC do botão em cada execução, no `claude-trust.json` de cada pasta de dados isolada.
- **N2: fechado por prova indireta.** Os hooks do Codex 0.163 entregam por conexão direta, que a ACL nega à identidade da sandbox. Os comandos do **agente** Codex rodam na sandbox e usam o fallback .NET.

## Defeitos achados e corrigidos no aceite
- Comando de hook inválido no PowerShell (Codex). Corrigido pelo Claude #2.
- `codex queue` sem `--message`. Corrigido pelo Codex #2.
- Envelope ambíguo: o Codex imprimia o comando de reply em vez de executá-lo. Corrigido pelo Codex #2.
- Sugestão de prompt esmaecida lida como texto digitado (Claude 2.1.306). Corrigido pela proposta do Fable, implementada pelo Claude #2.

## Pendências e ressalvas
- O `whoami` literal dentro de um hook do Codex não foi coletado; exigiria um hook diagnóstico com trust próprio.
- A causa do `input-not-empty` foi confirmada por eliminação (desligar a chave removeu a recusa), sem a tela da execução 3. O detector ainda não lê atributos (dim). Se outra versão desenhar texto esmaecido na caixa, o efeito é recusar a entrega (falha segura), nunca injetar.
- O pacote (`release/`) usa outro caminho de CLI, logo outro hash de hook e um novo trust no Codex.
- As telas `.ans` capturadas ficam só em `.cache` (podem conter conversa).
- Pastas descartáveis `%LOCALAPPDATA%\stcore-accept-*` e as entradas de trust de pasta do Claude e do Codex ficaram para limpeza a pedido do usuário.

## Limpeza e trust do pacote (pedido do usuário, 2026-10-21)
- **Pastas:**
  - `%LOCALAPPDATA%\stcore-accept-{1xfy7v,5Scdf3,cE5jvu,zcfNt7}` apagadas (estavam vazias);
  - as `stcore-t3-*` já tinham sido apagadas antes.
  - Nenhuma `stcore-*` restante.
- **Trust de pasta do Claude:**
  - 6 entradas removidas de `~/.claude.json` (`projects`), para os 4 `stcore-accept-*` e 2 `stcore-t3-*`. Restam 14 projetos.
  - Backup feito antes da edição, fora do repositório (scratchpad da sessão).
- **Trust de pasta do Codex:**
  - Nada a remover. Nenhuma entrada `projects.*` dessas pastas no `config.toml`, e as tabelas `projects`/`project_roots` do `state_5.sqlite` estão vazias. O trust de diretório não foi persistido.
- **Hashes de hook antigos:**
  - Nenhum restante. O Codex guarda o trust por origem/evento (`<session-flags>\config.toml:<evento>:0:0`), e cada trust novo substitui o anterior. Os do comando quebrado (execução 1) e os do M0 já não existem.
- **Pacote:**
  - `npm run pack` gerou `release/win-unpacked` (17:44) com o código do commit 0c17862 e o CLI em `resources/cli`.
  - O usuário abriu o pacote e confiou os 3 hooks em `/hooks`. Gravado no `config.toml` às 17:48:49 e conferido contra um retrato tirado antes:
    - `session_start`: `sha256:ff08dc1e1f06db36e0ac62512fb0f372149b5cd0c03713133f9bad91f49f9e16`
    - `user_prompt_submit`: `sha256:28ce3b4a193ee6e8264e188c540f82c65c35d8d54be1e896b226a6812e19c987`
    - `stop`: `sha256:2fa762d95adcf190b0ad905e9ac1ec94d1a877c42244d4ea6db342c5c77b5972`
  - Substituíram os hashes da execução 2 (dev, `out/cli`).
- **Consequência:** só um caminho de CLI fica confiado por vez. Rodar o app em modo dev (`out/cli`) pedirá trust de novo e desfará o do pacote.
