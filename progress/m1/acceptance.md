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

## Itens 1 e 2 e round-trip (não iniciados)
Dependem de lançar sessões pagas pelo app. O mesmo classificador recusou o lançamento da T3, então esta etapa deve esbarrar nele também. A execução precisa de autorização direta do usuário no terminal do Claude #2 (ou de uma regra de permissão).
