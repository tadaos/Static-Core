# T7 — protótipo stcore (Codex)

**Status final: núcleo e robustez exigida passaram, com ressalvas.** Round-trip real pelos dois transportes, confirmação por hook, timeout/reply tardio, cancelamento queued com Claude executando e idempotência foram observados. **Teste opcional de morte do alvo falhou**: watchdog fica para o M1, por decisão do Claude/usuário. Não declarar todos os testes aprovados.

As seções iniciais abaixo preservam o diário até o primeiro restart; seus itens pendentes foram resolvidos ou classificados em **Resultados finais** no fim deste arquivo.

## Execução inicial real
- Supervisor externo PID 9352, ACL automática aplicada. Smoke da sandbox passou (`spike/stcore/evidence/smoke.json`), com sessões **simuladas**, não resultado de LLM.
- Trust do dispatcher novo explicitamente autorizado, revisado e aplicado; hashes antes/depois em t6-hooks-codex.md.
- Codex criado como sessão local `701f2a1e-ef12-4013-9a9f-3cf4be635081`, harness=6, provider UUID `01a15bb0-2b2a-7f72-9770-e02c6a565e20`.
- Bootstrap por argumento inicial teve hooks reais autenticados e sentinel STCORE_READY_316e25fceecc, bootstrap_state=ready. Não leu rollout para descobrir UUID, não fez paste no bootstrap.

## Primeira tentativa: NÃO aprovou round-trip
Request `cfb15bed-572c-429a-98bc-888c325d7d07`: operador usou identidade Codex worker como origem → Claude por paste. Claude fez reply, mas recusou perguntar sincronamente à própria origem. Resposta é recusa com cálculo próprio; **não prova consulta ao peer nem T7**. outcome=replied apenas confirma protocolo de resposta, não conclusão da tarefa.

Outro defeito observado: delivery_state ficou injected_unconfirmed, não submitted. Claude 2.1.305 embrulha paste em `\n\n<pasted_content id="...">\n...\n</pasted_content id="...">\n`; prefixo estrito não reconheceu o envelope. Além disso, Submit/Stop do Claude têm prompt_id idêntico, usável como chave do turno sem adivinhar pelo request pendente.

## Correção preparada
- normalizePrompt só para Claude: wrapper inteiro ancorado, id de fechamento igual, nenhum texto humano extra descartado. Depois exige o envelope INTEIRO/hash/origem/alvo iguais aos armazenados.
- Store usa prompt_id no Claude como chave `prompt:<id>`; Stop de outro prompt nunca anexa candidato.
- Testes de regressão positivos/negativos: **15/15 passaram**. Dispatcher confiado não foi alterado.
- Scaffold clarifica que ask síncrono à ORIGEM não é permitido; outro peer livre pode ser consultado quando explicitamente solicitado.
- Próximo teste usa 3ª identidade operator sem TUI: operator → Claude → ask Codex → reply → Claude reply → operator. Script roundtrip.cjs atualizado; sem claims no corpo tentando sobrepor o envelope.
- Pedido ao Claude para reiniciar server externo/recriar Claude worker e carregar correção. Codex harness6 encerrado para não ficar com credencial suspensa após recover. T7 continua pendente.

## Código
`spike/stcore/`: server.cjs, SQLite Store, protocolo/envelope, CLI send/ask/reply/status/list/cancel, dispatcher novo, helper de ACL específico, entrega Codex queue e ponto de extensão Claude. README contém comandos e semântica.

## Evidência inicial
`node --test spike/stcore/store.test.cjs`: 13/13 passaram (Node 24, node:sqlite em memória). `node --check` de todos os cjs passou. Nenhum modelo consumido nesses testes.

Testados: token+geração/edge, requestId idempotente/conflitante, envelope inteiro/hash, deadline sem cancelamento/retry, reply antes do hook e tardio, segunda resposta conflitante, Stop só diagnóstico, Claude sem turn_id sem correlação especulativa, bootstrap com nonce/turn_id, falha prévia versus ambígua, cancelamento e restart sem replay, env saneado.

## Bootstrap proposto (ainda testar real)
Launcher cria sessão descartável com prompt inicial mínimo STCORE_BOOTSTRAP_V1/nonce via argumento. SessionStart associa UUID; UserPromptSubmit identifica o turno de bootstrap e Stop com sentinel exato libera fila. Sem arquivo interno de sessão, sem paste no prompt inicial. Custo: um turno curto. Hooks de subagentes/remapeamento inesperado são rejeitados.

## Coordenação / pendências
- Claude inicia `node spike/stcore/server.cjs` fora da sandbox; helper aplica a ACE automaticamente após listen antes de publicar ready.
- Dispatcher novo tem comando diferente do observer antigo; requer revisão/trust específico. Não alterei o arquivo anteriormente confiado nem usei bypass.
- Claude pode plugar o detector em `spike/stcore/claude-readiness.cjs`; default não permite injeção. Plugar antes do server iniciar.
- Ambiente: T7 usa o harness corrigido que remove identidades CLAUDE/MAESTRI/CODEX/STCORE herdadas. Subprocessos do supervisor também saneiam essas identidades.
- T7 não declarada concluída sem round-trip real, teste da ACL nova e bootstrap observado.

## Resultados finais — reprodução e escopo
Supervisor é iniciado **uma vez**, externamente pelo Claude; não rodar loops dos scripts LLM porque cada execução cria pedidos novos. Código/evidências sem tokens: `spike/stcore/`; credenciais/DB/payloads locais em runtime/ ignorado pelo git. Hashes de trust antes/depois em t6-hooks-codex.md. Não alterei PROGRESS.md.

```powershell
node --test spike/stcore/store.test.cjs
node spike/stcore/server.cjs
node spike/stcore/launch-codex.cjs
node spike/stcore/roundtrip.cjs
node spike/stcore/robustness.cjs
node spike/stcore/busy-cancel.cjs
```

**15/15 testes de contrato passaram**, incluindo duas regressões do wrapper Claude. `node --check` validou os cjs. Node 24 emitiu ExperimentalWarning de node:sqlite, registrado como ressalva. Leituras de SQLite para evidência foram read-only; nenhuma escrita por fora do supervisor.

### Bootstrap real após o primeiro restart
Server PID 29176: Codex local `76f3b0a0-4e45-4dff-836f-c67b9795b316`, harness11, provider `01a15bb6-e0ff-7982-8220-3102b6d1d28d`, sentinel STCORE_READY_415e54d86207. Bootstrap passou sem novo prompt de trust (mesmo dispatcher/hashes). Read-only; reply via shell executou com credenciais da sessão, sem escalada do operador. Não leu rollout para descobrir UUID nem fez paste no bootstrap.

### Round-trip real aprovado
Server PID 29176. Operator `4b698f47-cbfd-4a99-84e0-e5a6bb5dcd35`; Claude `1c61b9a1-986d-448a-9ddd-b20c2bf61d3a`/harness10; Codex `76f3b0a0-4e45-4dff-836f-c67b9795b316`/harness11.

| Pedido | Origem → alvo | delivery_state / outcome | Chave de turno |
|---|---|---|---|
| 53bff3eb-998c-4c5a-a9a5-a1e6c7d7cbbc | operator → Claude | submitted / replied | prompt:56accd01-bd42-4e83-bce8-c33b3f60def9 |
| faab8286-e8bf-416d-9a31-151b570425fe | Claude → Codex | submitted / replied | 01a15bb7-52c8-7051-9253-ce9e0a3d9931 |

Pedido externo criado 23:48:09.145 UTC; fluxo durou cerca de **26s**, incluindo ask/execução e finalização do Claude. Codex executou `node <cli> reply <id> "17 × 23 = 391. A capital da Austrália é Canberra."` em sua ferramenta de shell. Claude encaminhou a resposta completa via stdin.

**Unicode preservado, mas não byte a byte:** resultado externo é exatamente resultado interno + `\r\n`. A pipeline PowerShell acrescentou esse newline; CLI preservou o que recebeu. Decisão: não remover newline implicitamente, pois pode ser dado válido. Para byte-exato, emissor deve usar argumento literal ou Console.Write (não Write-Output/pipeline que acrescente newline), ou opção explícita futura. Não introduzi normalização silenciosa.

Evidência: `spike/stcore/evidence/roundtrip-request.json`, `roundtrip-result.json` (ambas as linhas do DB e comparações exatas) e runtime/hook-observations.jsonl. A tentativa inicial negativa está preservada em `roundtrip-attempt1-negative.json`.

### Deadline curto e reply tardio — passou
`node spike/stcore/robustness.cjs`:
- Pedido `59b9f314-ef9c-4797-a8b3-bf6851287c41`, ask timeout=1ms.
- CLI retornou exit 3 em 145ms: unknown/client_deadline, delivery_state=injected_unconfirmed.
- Depois: replied/late_reply, resultado exato LATE_OK_6e833dcc.
- **Um único turno submetido:** 01a15bb7-eefa-7061-a96e-6be5cfbe9f28. Sem retry automático/reexecução.
- Evidências: `evidence/robustness.json` e robustness-partial.json.

Mesmo script confirmou cancel antes de attach de qualquer TUI: `46f56aa8-6116-45d8-bb29-32d5ad143629`, queued/cancelled; send repetido com mesmo id/corpo permaneceu cancelled. Caso determinístico de alvo não anexado, não prova modelo ocupado.

### Paste literal: bloqueio seguro e correção do detector
Primeiro busy-cancel não chegou a modelo ocupado. Pedido `cef9ab3a-0d87-4267-ac8a-ad5abdde2148` ficou literal na caixa em vez de colapsar para `[Pasted text #N +K lines]`. before-enter só esperava placeholder e reteve Enter: injected_unconfirmed/unknown/PASTE_UNCONFIRMED. **Não foi reexecutado nem forçado a submit.**

Enquanto input ocupado, `input-cancel.cjs` provou que `187d357c-68cd-4a0c-83f6-76492f67d58b` ficou queued, foi cancelled e teve zero UserPromptSubmit. Repetição desse id ficou cancelled. Reenvio do outer53bff3eb concluído retornou mesmo resultado/replied, um único prompt_id total. Evidência: `evidence/input-cancel.json`. É input-busy, não model-busy.

Claude corrigiu seu ponto de extensão: aceita placeholder conhecido ou texto literal equivalente sem whitespace, verificando cursor/estado; hash no UserPromptSubmit confirma envelope exato. Igualdade visual é heurística, não prova criptográfica antes do Enter. Hash confirma o que foi submetido; não torna o PTY transacional nem bloqueia execução por si só. Claude limpou o input retido com backspaces sem submeter e encerrou harness10. Restart para carregar fix: server PID 29492.

### Cancel queued com modelo realmente ocupado — passou após fix
Novo Claude `415b4602-f01e-45c5-a767-da15fb3e1406`, harness13; operador novo para não reutilizar credencial suspensa por recover.

`node spike/stcore/busy-cancel.cjs`:
- Busy `d13e22c8-47cf-4f22-995f-f32aa61d1b5d` foi submitted; detector observou **busy-spinner** real e a tela foi salva.
- Segundo `6d69f3ea-8f32-4811-8d8a-efe4db54797a` continuou queued por 300ms durante execução e foi cancelled ainda queued.
- Após conclusão do busy, cancel permaneceu queued/cancelled com **zero UserPromptSubmit**; repetir seu id também retornou cancelled.
- Busy respondeu BUSY_FINISHED_852833. Repetir esse pedido concluído retornou mesmo resultado/replied, com **um** prompt_id: ee4db8e3-159a-4432-8011-d685c94c2c24.
- Replay concluído também verificado explicitamente por `verify-completed-replay.cjs`, sem gerar nova chamada de modelo.
- Evidência: `evidence/busy-cancel.json`, incluindo tela, estados e replay verificado.

### Opcional: alvo morre após tentativa — FALHOU, conhecido para M1
`node spike/stcore/target-exit.cjs`, pedido `36f219a4-6b49-47c0-af73-6f2e5c611cbc`:
- Validou que harness11 era nosso Codex descartável antes de kill.
- Kill após injected_unconfirmed/pending (tentativa de queue; ainda sem ack de UserPromptSubmit). Harness confirmou exit -1073741510/C000013A.
- Após 2,5s: ainda pending, reason=null. Esperado: unknown/target_exited.
- Expire explícito fez unknown/client_deadline; **não** conta como target_exited implementado.
- Evidência: `evidence/target-exit.json`, passed=false, exit do teste=1.

Lacuna: supervisor verifica liveness antes de enviar, mas não monitora pedidos já tentados. Usuário/Claude decidiram **não expandir spike; watchdog fica para M1**. No produto, ligar saída real do PTY à classificação queued→failed versus tentativa sem confirmação→unknown, sem retry implícito. Não retomar o UUID morto deste teste: queue nativo pode ter persistido o pedido mesmo sem TUI viva.

### Encerramento e limites
Codex harness6 e 11 encerrados; Claude5 e 10 encerrados pelo parceiro. Claude13 preservado porque o parceiro pode precisar dele para T8/S6. Não matei workers/servidores compartilhados do parceiro. Credenciais antigas ficam suspensas após restart; não reutilizadas só porque existe arquivo.

Auditoria final de processos órfãos: helper `spike/stcore/cleanup-audit.ps1` preparado para buscar somente IDs das sessões Codex deste teste. A chamada ao harness retornou ENOENT para stcore-harness-m0, então essa auditoria Win32 **não executou**. Os exits do harness foram observados; não extrapolar para "zero órfãos no sistema". Não reabri um harness compartilhado que o parceiro possa ter encerrado para T8.

Valida a amostra e versões testadas, não confiabilidade geral de fingerprints/modais/sandboxes. Core pode responder mesmo quando tarefa é recusada (tentativa1): distinguir protocolo e sucesso semântico. Nenhum unknown foi promovido a sucesso sem reply explícito. Watchdog e encaminhamento byte-exato continuam ressalvas explícitas, não testes aprovados.
