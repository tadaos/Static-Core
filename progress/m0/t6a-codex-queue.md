# T6a — codex queue

Status: passou. Enfileiramento offline e consumo em TUI idle/busy com UserPromptSubmit e Stop comprovados; ressalvas abaixo.

## Isolamento
`node spike/codex/queue-probe.cjs` obtém SOMENTE o UUID emitido pelo exec descartável do teste de hooks e aborta caso coincida com CODEX_THREAD_ID ou CODEX_SESSION_ID principal. Usa CODEX_HOME isolado, sem escalar. Não enviou nada à thread desta conversa.

## Evidência
Target descartável: `01a15b93-4fbc-7891-8ca0-9ce493ab8c69`.

Comando efetivo: `codex queue --thread <target> --message "M0_QUEUE_PROBE: reply OK only."`.

Exit 0: `Queued message 01a15b94-aba5-73d2-ac18-3dc71368d052 for thread 01a15b93-4fbc-7891-8ca0-9ce493ab8c69.`

Leitura SOMENTE read-only do queue_1.sqlite isolado, via node:sqlite, confirmou linha em queued_items com mesmo id/thread e payload UserInput.content.type=text, texto exato. Não alterei o banco nem usei seu schema privado como API da solução; é apenas evidência forense do spike.

## Conclusão limitada
Exit 0 do queue significa pedido persistido, NÃO turno executado nem entrega ao modelo. A thread exec descartável já estava encerrada pelo deadline de rede, e a linha permaneceu na fila. Este comportamento confirma a necessidade de distinguir queued/submitted/replied. Payload/turno/hook e comportamento TUI ociosa/ocupada ainda precisam do harness e conectividade do modelo.

Evidência reproduzível: spike/codex/queue-probe.cjs e evidence/queue-result.json. Não repetir esse probe automaticamente: cada execução cria novo item de fila.

## TUI externa autenticada: idle e busy
Script `node spike/codex/queue-roundtrip.cjs`; TUI descartável id=8 do harness, read-only, hooks do observador confiados com autorização explícita (ver t6-hooks-codex.md), thread `01a15b9a-ca1e-7e90-bdfa-f3ef7297c425`. O comando queue roda em pwsh descartável do harness, como usuário tadao; **não** foi testado com escrita no banco real de dentro da sandbox Codex. A T4 trata o transporte sandbox → supervisor, que pode executar queue externamente.

1. Tela positivamente idle capturada. `codex queue --thread <id> --message '<envelope>'` em subprocesso id=10.
2. Ao observar `Working (...)` na TUI, script enviou outro queue em subprocesso id=11. Ambas as CLIs encerraram com exit 0. Nenhum texto de tarefa foi escrito no PTY para estes dois pedidos.
3. Hooks registrados:

| UTC observado | Evento | Pedido/resultado | turn_id |
|---|---|---|---|
| 23:18:13.434 | UserPromptSubmit | m0-queue-idle-001 / Return QUEUE_IDLE_OK only. | 01a15b9b-b308-7f72-9f3d-31422b50722f |
| 23:18:15.162 | Stop | QUEUE_IDLE_OK | mesmo |
| 23:18:15.761 | UserPromptSubmit | m0-queue-busy-002 / Return QUEUE_BUSY_OK only. | 01a15b9b-bbdd-71c3-8d9f-21e9b4e999dc |
| 23:18:17.740 | Stop | QUEUE_BUSY_OK | mesmo |

Segundo queue criado às 23:18:13.135 após Working observado, antes do primeiro Stop; o segundo UserPromptSubmit veio só após o primeiro Stop. A ordem observada é fila sequencial, não interrupção do turno ativo. Cada requestId e corpo foram preservados integralmente. Sem duplicação nesta amostra.

Evidência: `spike/codex/evidence/queue-live-result.json` inclui telas idle/busy, horários, IDs dos processos e eventos brutos relevantes; `hooks-out/events.jsonl` contém payloads reais. Teste anterior independente na sessão de roles também produziu IDLE_QUEUE_OK via queue, sem hooks.

## Recomendação / limites
Para Codex 0.163.0, priorizar transporte nativo queue ao invés de paste de prompts. Ainda é necessário bootstrap do thread_id (SessionStart é lazy no primeiro prompt, ver T6), validação de versão, autenticação/capabilities no supervisor, deadlines e reply explícito para sucesso do protocolo. Não assumir cancelamento/idempotência nativos: não testados. `queue` exit 0 não é ack de modelo; UserPromptSubmit pode ser bloqueado por outros hooks, e Stop não substitui reply.

Teste busy observou Working e ordenação por hooks, não cobriu aprovação pendente, modal/picker, input humano parcial ou reinício/crash. Esses casos continuam na suíte de prontidão/robustez; não declarar envio irrestrito para qualquer estado validado.
