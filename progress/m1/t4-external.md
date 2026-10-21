# M1: T4 externo (sandbox do Codex → app empacotado), 2026-10-21

Participantes: Claude Code #2 (launcher externo, fora da sandbox), Codex #2 (cliente dentro da sandbox), Fable (coordenação).
Escopo: CLI empacotada dentro da sandbox padrão do Codex contra o app empacotado fora dela. Dois pwsh descartáveis no app; capability `ask` A→B via fixture SQL explícita.
**Sem agentes, sem sessão paga, sem trust de hooks.** Não prova o contexto de hooks de um Codex/Claude real.

## Execução
- Pacote: `release/win-unpacked` construído às 15:03:57, com o N1 (`-ExecutionPolicy Bypass` de processo) e o CLI/helper em `resources/` (fora do asar). O app foi lançado pelo Playwright com o `staticCore.exe` empacotado, sem flags; sandbox e contextIsolation do Electron intactos.
- `scripts/t4-external.mjs`:
  - 1ª tentativa falhou no próprio harness: `whoami.exe` resolveu para o coreutils do Git Bash ("extra operand /user"). O app fechou pelo `finally`.
  - Corrigido nos dois scripts para `%SystemRoot%\System32\whoami.exe`; 2ª execução: `T4 READY` (`.cache/t4-kiwlbU`).
- `scripts/t4-client.mjs` rodou **uma vez** dentro da sandbox (Codex), às 15:06:35.
- Encerramento:
  - Arquivo `stop` criado às 15:07:13; o app fechou (0 `staticCore.exe`).
  - Auditoria Win32_Process: nenhum pwsh do app restante. Só o shell do executor do Codex (pai `codex-command-runner-0.163.0.exe`) e o shell da ferramenta do Claude.

## Resultado (evidência sem tokens em `evidence/t4-sandbox-result.json` e `evidence/t4-external-hook.json`)
| Verificação | Resultado |
|---|---|
| Identidades | Externo (launcher e terminais do app): `laptop-bn1c5irl\tadao`, SID `…-1001`. Sandbox: `laptop-bn1c5irl\codexsandboxoffline`, SID `…-1003`. |
| Node direto da sandbox | `EPERM` (a ACE estreita não concede o que o `net.connect` pede). |
| Transporte (fallback .NET com `PSExecutionPolicyPreference=Restricted` herdado) | **Passou**: list 820 ms, send 755 ms, reply 921 ms. |
| Contrato do pedido | **Passou**: send A→B queued; status pending; reply de B (Unicode + multilinha via stdin); status `replied` com resultado íntegro (`554ee5b4-83f2-45b6-965b-741b6370fcd2`); token inválido recusado; `list` sem tokens. |
| **P1: squatting** | **Bloqueado**: `NamedPipeServerStream` ilimitado sobre o nome do pipe, de dentro da sandbox → `DENIED: System.UnauthorizedAccessException`. |
| Tokens na evidência | Nenhum (conferido contra `a.json`/`b.json`, que ficaram só em `.cache`). |

## N1
Corrigido (`-ExecutionPolicy Bypass` no `applySandboxAcl` e no `windowsExchange`) e exercitado no pacote: o pipe subiu (ACL aplicada) e o helper rodou com a política `Restricted` herdada.

## N2: identidade dos hooks
- **Hook sintético** (`stcore hook SessionStart` com as credenciais da sessão A):
  - de fora da sandbox (tadao): code 0, `{}`, stderr vazio → **entregue**;
  - de dentro da sandbox: code 0, `{}`, stderr `stcore hook: rpc_failed`, 234 ms → **não entregue** (`hookDelivered=false`), como esperado pelo desenho só-direto.
- **Evidência do M0** (Fable, via Get-Acl/owner):
  - os arquivos escritos pelos hooks do Codex real, `spike/codex/hooks-out/events.jsonl` (20:17) e `spike/stcore/runtime/hook-observations.jsonl` (20:39, T7), têm dono `tadao`;
  - os arquivos escritos pelos **comandos do agente** dentro da sandbox (`spike/codex/evidence/*.json`, rollout em isolated-home) têm dono `CodexSandboxOffline` (`…-1003`).
- **Conclusão provisória:** no codex-cli 0.163, os hooks rodam com a identidade do processo da TUI (o usuário do launcher), não com a da sandbox. Isso sustenta o hook só-direto. Ressalva: os arquivos de hook podem ter sido pré-criados pelo harness (tadao) e só anexados pelos hooks, então o dono do arquivo não prova sozinho a identidade do processo do hook.
- **Pendente (exige agente real, com OK do usuário):** registrar o `whoami /user` de dentro de um hook disparado por um Codex real lançado pelo app. Se for `…-1003`, os hooks seriam negados e a entrega ao Codex nunca ligaria (falha segura, mas silenciosa).

## Não coberto
Hooks e adapters reais (Claude/Codex), round-trip entre agentes, trust de hooks, opt-in do Claude 2.1.306, bracketed paste do Claude, fixture de capability via UI (aqui foi SQL).
