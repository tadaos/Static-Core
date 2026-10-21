# Revisão independente: lote pipe/CLI/dispatcher do Codex (30f3e7b)

Revisor: Claude Code #2, 2026-10-21. Autor: Codex #2. Guia: `progress/m1/pipe-cli-dispatcher.md`.
Escopo:
- Arquivos: `src/cli/*`, `src/main/{pipe,pipe-acl.ps1,session-registry,dispatcher,codex-delivery,codex-launch,session-services,database,requests,store}.ts`.
- Foco pedido pelo Fable: autenticação/ACL do pipe, idempotência da fila, `resolveUnknown` nunca virar sucesso, guard do wrapper `.cmd` no codex-delivery, hook sempre `{}`.
- Método: leitura integral + sondas executadas contra o CLI compilado (`out/cli/index.cjs`) e contra o `execFile` do Node. Nenhum agente, sessão paga ou trust.

## Veredito
**Aprovado com ressalvas.** Nenhum bloqueador para seguir com a integração. P1–P4 precisam ser corrigidos antes do aceite do M1 (P1 pode, alternativamente, ser aceito explicitamente pelo usuário como risco).

## Achados (por severidade)

| # | Sev. | Onde | Achado | Evidência | Sugestão |
|---|---|---|---|---|---|
| P1 | **Média-alta (segurança)** | `pipe-acl.ps1` | A ACE da sandbox inclui `CreateNewInstance`. Um processo comprometido dentro da sandbox do Codex pode criar instâncias do mesmo pipe (pipe squatting) e receber conexões de **outras** sessões: o token delas (vai no frame de auth) e os payloads de hook/prompt. Depois pode se passar por elas. O nome do pipe está no `STCORE_PIPE` da própria sessão. O M0 exigiu explicitamente retirar esse bit no produto (PROGRESS M0 §7 e diário T4), e o lote não trata isso. | Código: `$allow = ReadWrite -bor CreateNewInstance`. Requisito: `progress/m0/PROGRESS.md` itens 7 e T4. | Retirar o bit. O cliente dentro da sandbox abre com `ReadData\|WriteData` (o `net.connect` do Node pede GENERIC_WRITE, então exige outro cliente; por exemplo, .NET `NamedPipeClientStream` com `PipeAccessRights`). Ou o cliente verifica `GetNamedPipeServerProcessId` == pid embutido no nome antes de mandar o token. Se nada disso couber no M1: registrar como risco aceito pelo usuário. Testar no T4 cruzado. |
| P2 | Média | `src/cli/index.ts` / `commands.ts` | `stcore ask` que expira sai com **exit 0**, imprimindo o row com `outcome: "unknown"`. O Plano §5 exige que o CLI não saia com sucesso sem `reply`; agentes tratam exit 0 como sucesso. | `index.ts` só define `exitCode=1` em exceção; o caminho de prazo retorna `invoke('expire')` normalmente. | `ask`: exit 0 só com `outcome === 'replied'`; outro código (ex.: 2) para unknown/failed/cancelled, com a mensagem no stderr. |
| P3 | Média | `requests.expire` + `Dispatcher.runPump` | O prazo do cliente sobre um pedido **ainda queued** marca `unknown/client_deadline`, e o pump só entrega `pending`. Esse pedido nunca mais é entregue, contrariando "timeout do cliente ≠ cancelamento" (Plano §5). Também é rotulado incerto sem ter havido escrita e ocupa vaga no limite de 32 da fila. | SQL `expire`: `WHERE outcome='pending'` sem olhar `delivery_state`; pump: `r.outcome === 'pending'`. | Para `queued`: manter `pending` (a entrega segue; o cliente só deixou de esperar) ou um estado próprio explícito. Nunca `unknown` sem tentativa. |
| P4 | Média | `codex-delivery.ts` (`executeQueue`) | O envelope vai como argv do `codex queue`. O Windows limita a linha de comando a 32 767 caracteres. Um corpo dentro do limite do `send` (32 KiB) estoura: o `execFile` **lança `ENAMETOOLONG` de forma síncrona**, depois do `onAttempt`. O pedido vira `unknown/queue_unconfirmed` embora seja certo que nada executou, e a fila do Codex fica bloqueada até o operador liberar. | Sonda: corpo ASCII de 20 000 chars ok; corpo de 32 768 chars → `spawn ENAMETOOLONG` (exceção síncrona, não callback). | Medir a linha antes do `onAttempt` e recusar (estado terminal claro, ex. `failed/too_large_for_target`), ou limitar o corpo para alvos Codex no `send`. Erros de spawn anteriores à execução (ENOENT/ENAMETOOLONG) são evidência de não-entrega → `failed`, não `unknown`. |
| P5 | Baixa-média | `Dispatcher.runPump` | Corrida no latch `provider_session_changed`: depois do `await deliver`, `s.deliveryReason = result.reason ?? null` sobrescreve o latch se um hook o definiu durante a entrega. Sem o latch, um SessionStart com o id antigo passa no `bind` e religa a sessão, o que o próprio desenho proíbe ("hook não religa mesmo com id antigo"). | Leitura do código. | Latch em campo próprio (`providerChanged: true`), nunca sobrescrito pelo pump. |
| P6 | Baixa | `check` (dispatcher + `sessionServices`) | Retorna `terminals.snapshot()`: serialização com 2000 linhas de scrollback e sequências de escape. Pode passar de `MAX_FRAME` (256 KiB) e falhar com "Response too large"; também expõe todo o scrollback ao peer. | Leitura; o frame tem limite fixo. | Retornar a tela visível (`inspect().lines`) ou as últimas N linhas, como texto. |
| P7 | Info | `Dispatcher.hook` | O filtro de subagente (`agent_id`/`agent_type`/`parent_session_id`) não foi verificado contra os payloads reais do Claude/Codex. Se a sessão principal trouxer `agent_type` (ex.: lançada com `--agent`), todos os hooks seriam recusados e a sessão nunca ficaria bootstrapped (falha segura, mas silenciosa). | Sem evidência real no M1. | Conferir no 1º teste real autorizado. |
| P8 | Info | `SessionRegistry.list` | `stcore list` expõe aos peers do workspace o caminho do arquivo de role, a versão, o `providerId` e o `deliveryReason` das outras sessões. Nenhum token (verificado no smoke). | Leitura + smoke `TOKEN_False`. | Opcional: reduzir a id/provider/active/nome da role. |

## Verificado como correto
- **Autenticação do pipe:**
  - Token de 32 bytes aleatório; comparação com `timingSafeEqual` após checar o formato hex; geração estrita.
  - Sessão revogada fica inativa e recebe novo token e geração.
  - Uma chamada por conexão; frame ≤ 256 KiB nos dois sentidos; ≤ 64 conexões; timeout ocioso de 4 s.
  - Sockets aceitos antes do ACL estar aplicado são descartados. Falha do helper de ACL derruba o `startPipe` sem RPC; na integração, a fila mostra "Pipe do CLI indisponível".
- **ACL:** sem Everyone, sem label LW, ACE só para o SID `CodexSandboxOffline` (exceto o bit de P1).
- **Idempotência da fila:**
  - `send` com o mesmo requestId/origem/alvo/hash devolve o mesmo row; divergência → erro.
  - Pump single-flight por alvo (`busy`).
  - `onAttempt` revalida o estado de forma síncrona (`queued`+`pending`, sessão ativa, não pausada, sem abort).
  - `attempted` guardado em SQL; `uncertain` só a partir de `pending`.
  - Pedido não-queued pending/unknown não resolvido bloqueia novas escritas.
- **`resolveUnknown` nunca vira sucesso:**
  - O SQL é restrito a `outcome='unknown'` e grava só o timestamp (com `COALESCE`, idempotente); outcome, reason, result e evidência ficam intactos.
  - Nenhuma rota de RPC/CLI chama o método (só o IPC do operador).
  - Um reply genuíno posterior ainda pode resolver o pedido como `replied/late_reply` (correto pelo contrato).
- **`operatorCancel`:** atômico em SQL (`queued`+`pending`), motivo `operator_cancelled`.
- **Guard `.cmd` no codex-delivery:** recusa `.cmd`/`.bat`/`pwsh`/`powershell`/`cmd` **antes** do `onAttempt`, com teste. Nesta máquina o Codex resolve para `node.exe` + `codex.js` (caminho seguro).
- **Hook sempre `{}`** (CLI compilado, credenciais com formato válido e pipe inexistente): stdout exatamente `{}\n` e exit 0 em todos os casos:
  - sem credenciais;
  - pipe inexistente (`rpc_failed`);
  - JSON inválido;
  - evento divergente;
  - payload de 300 KiB;
  - evento desconhecido;
  - sem argumento;
  - **stdin nunca fechado** (prazo respeitado: 2,17 s, `deadline`).

  O stderr só traz códigos curtos.
- **Migração v1→v3:** transacional, idempotente; versões futuras recusadas.

## Fora do escopo / pendente
T4 cruzado (cliente na sandbox do Codex → app externo), teste real de adapters, trust de hooks, opt-in de versão. Nada disso foi executado.

## Adendo: re-revisão das correções P1–P6 (94831ef), Claude Code #2, 2026-10-21

Alvo: commit 94831ef (cópia de trabalho idêntica). Verificação: `npm test` 119/119 em 19 arquivos; `npm run test:desktop` **PASSOU** (`.cache/smoke-cemXQt`; `stcore list` dentro do pwsh continua pelo Node direto, já que a sessão é owner do pipe).

| # | Veredito | Evidência |
|---|---|---|
| P1 | **Resolvido** (com N1/N2 abaixo) | ACE da sandbox = `ReadData\|WriteData`, via `SetAccessRule` (substitui ACE mais larga anterior); sem `CreateNewInstance`. O cliente tenta Node direto e cai no `pipe-client.ps1` **só** em EACCES/EPERM com `beforeWrite` (marcado antes do `connect` escrever); nunca repete após a escrita; usa o prazo restante. Token/frame só pelo stdin: nenhum `spawn`/`execFile` do projeto leva o token em argv (o helper recebe só `-PipePath`/`-TimeoutMs`; o `codex queue` recebe o token pelo env). O helper nunca imprime o frame. **Sondado contra um pipe descartável que nega o usuário atual (Node direto → EPERM):** `hook Stop` → `{}`, exit 0, 93 ms, erro `rpc_failed`, sem PowerShell (`allowWindowsHelper:false`); `list` → cai no helper (`RPC transport failed`, 1,2 s, típico do startup do PowerShell) e falha limpo. |
| P2 | **Resolvido** | `commandExitCode`: `ask` com outcome ≠ `replied` → exit 2 + aviso no stderr; `hook` continua exit 0 neutro. |
| P3 | **Resolvido** | `expire` em `queued` mantém `pending` (entregável; `client_deadline_at` gravado, reason `client_deadline`); só uma tentativa já feita vira `unknown`. Reply depois do prazo → `late_reply`. Schema v4 transacional. Info: o reason `client_deadline` aparece na fila junto de "Na fila" (informativo, não engana). |
| P4 | **Resolvido** | Preflight com upper bound do quoting CRT em UTF-16 (executável, args, espaços, NUL) **antes** do `onAttempt` → `failed/too_large_for_target` sem escrita. O throw síncrono e os erros de spawn (ENOENT/ENAMETOOLONG/EACCES/EPERM/EINVAL) viram `QueueNotStarted` → `failed/target_spawn_failed`. `failDelivery` não bloqueia a fila (failed sai do `pendingTarget`). Exit code ≠ 0 do `codex queue` continua `unknown` (correto: pode ter executado). |
| P5 | **Resolvido** | Latch próprio `providerChanged`, checado em `bind`, `hook` e `onAttempt`. O pump não sobrescreve o `deliveryReason` quando o latch está ativo. |
| P6 | **Resolvido** | `check` = só `inspect().lines` (≤ 200 linhas × 400 chars) + cols/rows/exited + `diagnostic:true`. Sem scrollback, serialize, role ou credenciais. O callback do main é `terminals.inspect`. |

### Novos achados
| # | Sev. | Achado | Evidência | Sugestão |
|---|---|---|---|---|
| N1 | **Média** | `pipe-acl.ps1` (main) e `pipe-client.ps1` (CLI) rodam com `powershell.exe -File` **sem `-ExecutionPolicy`**. Na política padrão do Windows client (`Restricted`), ou em `RemoteSigned` com o arquivo marcado como vindo da internet (MOTW, comum num zip baixado), os scripts são bloqueados: o pipe do app inteiro não sobe ("Pipe do CLI indisponível") e o fallback da sandbox falha. Nesta máquina passa só porque `LocalMachine=Unrestricted`. | Simulação por processo: `-ExecutionPolicy Restricted -File pipe-client.ps1` → "a execução de scripts foi desabilitada neste sistema"; com `-ExecutionPolicy Bypass` o script roda. | Acrescentar `-ExecutionPolicy Bypass` (escopo do processo, não altera nada global) às duas invocações. GPO de MachinePolicy ainda vence, o que cai no erro visível já existente. |
| N2 | Média (a verificar) | Os hooks são só-diretos na premissa de que rodam como o usuário do launcher (owner do pipe). Se os hooks do Codex rodarem com a identidade da sandbox, a ACL nova os nega: `{}` sem entrega, o Codex nunca fica bootstrapped e a entrega ao Codex fica desligada em silêncio (o aviso da fila diz só "aguardando o primeiro turno humano"). | Sem evidência de identidade dos hooks no M1; o T6 do M0 rodou com a ACE antiga, mais larga. | Verificar no T4 cruzado (whoami/SID dentro do hook) antes do aceite. Se negado: permitir o helper no hook com orçamento próprio ou mostrar `deliveryReason` dedicado. |

### Veredito do adendo
**P1–P6 resolvidos.** N1 deve ser corrigido antes do pacote/aceite (portabilidade; trivial). N2 entra na lista do T4 cruzado. Nenhum agente, sessão paga ou trust.
