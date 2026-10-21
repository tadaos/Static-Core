# M1: pipe, registro, CLI e fila central — Codex #2

2026-10-21. Ownership: `src/cli/*`, `src/main/{pipe,session-registry,dispatcher,codex-delivery,codex-launch,session-services,database}.ts`, helper ACL e alterações de `requests/store`. Integração Electron/renderer pertence ao Claude Code #2.

## Entrega

- Pipe por instância/processo com sufixo aleatório. JSON-RPC 2, `v:1`, UTF-8 por linha; frame máximo 256 KiB, 64 conexões, prazo de conexão ociosa. Uma chamada por conexão; nenhuma repetição automática.
- ACL pós-listen via PowerShell: ACE de `CodexSandboxOffline` apenas `ReadData|WriteData` (sem `CreateNewInstance`, corrigido em P1). Não concede Everyone. Falha do helper impede aceitar RPC; não relaxa a ACL. Helper fora do asar.
- Registro criado antes do spawn: UUID local, geração, token aleatório de 32 bytes, workspace, provider, providerId e role congelada. Credenciais por `STCORE_PIPE/SESSION/GENERATION/TOKEN`, nunca argv nem listagem. Revogação na saída/restart. Token reduz acidentes; não é sandbox contra processos do usuário.
- `SessionStart` autenticado vincula provider UUID; demais hooks exigem o mesmo UUID. Eventos de subagente recusados. Divergência desliga a entrega e exige novo terminal, inclusive após `/clear` (não transfere a identidade silenciosamente).
- Hook Submit exige envelope integral normalizado e turn/prompt id. Stop anexa candidato correlacionado; nunca vira reply. Codex só libera queue após primeiro Submit+Stop correlacionados; prompt nonce opcional no launcher. Nenhum bootstrap pago é iniciado pelos testes.
- Fila única por alvo: exclusão de entrega, pause antes de nova escrita, callback síncrono de persistência antes de tentar. Falha após escrita é incerta, sem retry. Codex usa execução direta `queue --thread`, não injeta na TUI. Claude usa o adapter guardado entregue pelo parceiro.
- Tentativa incerta bloqueia novas entregas até resolução **explícita** do operador. `resolveUnknown` persiste timestamp sem alterar outcome/reason/result e sem interromper o agente; operador assume a possibilidade de execução ainda ativa. `operatorCancel` só retira queued/pending e registra motivo próprio. CLI de agente não concede essas ações privilegiadas.
- CLI: list/send/ask/reply/status/check/cancel/pause/resume/note/role/hook. `ask` sai 0 só com reply; prazo retorna exit 2, preservando queued/pending se ainda não tentou, ou unknown após tentativa. Não cancela; reply tardio aceito. `--request-id` permite consultar envio cuja confirmação se perdeu. `-` lê corpo integral do stdin, preservando CRLF. `check <peer>` é diagnóstico de viewport, sujeito à capability; não resposta.
- Notas exigem capability e pertencimento ao workspace; escrita exige revisão CAS. `role set` seleciona preferência persistida para próximo lançamento daquele provider no workspace; não altera role já gravada.
- Migrações centralizadas, atualmente versão 4 (deadline do cliente separado), transacionais. Dados v1 preservados; versões futuras recusadas. `Store.workspace` consulta por id.

## Build e distribuição

`npm run build` gera `out/cli/index.cjs`, `stcore.cmd`, `pipe-client.ps1` e helper ACL. electron-builder copia CLI/helpers para resources fora do asar. **Node 24 externo no PATH é requisito atual**, inclusive no pacote; não é executável CLI independente. Hooks usam caminho absoluto do Node e bundle. Nenhum trust automático, bypass ou alteração de config global.

## Evidência e limites

- Build/typecheck passaram. Suíte completa às 14:32: **109/109 em 18 arquivos**, incluindo os arquivos integrados pelo parceiro. Teste adicional focado de shutdown drenado também passou (3/3 em dispatcher.test).
- Pipe real em testes: Unicode, token inválido, revogação, deadline, oversize e falha de ACL simulada; execução do helper real e conexão cruzando sandbox são verificações distintas.
- Claude #2 reportou smoke externo do app com `stcore list` digitado no PowerShell gerenciado: PATH, Node, pipe/ACL, auth e listagem passaram. Log em `review-smoke.md`. Isso ainda não prova cliente Codex sandboxado acessando a instância externa do app.
- Adapters Codex testados com executores falsos, sem lançar LLM. Turno real, hook trust revisado, fingerprint 2.1.306/opt-in e round-trip dentro do app permanecem pendentes.
- Sessões pagas e trust de hooks **não** foram iniciados/gravados por esta implementação.
- Git local é somente leitura nesta sandbox: checkpoint inicial falhou em `.git/index.lock`. Fable realizou `e988274` do lado dele. Próximos commits dependem dele; não alterei permissões de `.git`.
- `electron-builder --win dir` passou e os três arquivos externos foram conferidos no pacote. A última defesa adicionada depois disso recusa wrappers pwsh/cmd/.cmd/.bat no adapter queue **antes** de marcar a tentativa; teste focado 3/3 + typecheck passaram. O pacote final precisa de rebuild para incluir essa revisão (não usar o artefato anterior como prova da última alteração).
- CLI compilada, `hook Stop` sem credenciais: stdout `{}` e exit 0.

## Pendências do aceite

Revisão independente do novo lote; capability UI explícita; fila/resolução visual; gate de revisão; opt-in por binário+versão+adapter; prova cruzada sandbox/app; pacote atualizado; testes reais de adapters e round-trip autorizados pelo usuário. Não declarar M1 concluído.

## Correções P1–P6 da revisão ca6610b (2026-10-21)

- **P1:** alternativa .NET escolhida, sem aceitar risco de pipe squatting. A ACE é substituída por `ReadData|WriteData`; o helper `NamedPipeClientStream` abre com os mesmos direitos. O cliente tenta Node direto primeiro (owner do pipe), e só após `EPERM/EACCES` **antes da escrita** tenta o helper com o restante do prazo. Nunca repete após escrita. Payload/token só no stdin, stderr do helper nunca os imprime. JSON-RPC `v:1`, framing e auth não mudaram; mudou o transporte Windows e o recurso empacotado exigido. Hooks compilados usam **somente Node direto** (`allowWindowsHelper:false`), para seu prazo de 2 s não depender do startup do PowerShell; hooks negados respondem neutro com erro, sem fallback. T4 cruzado continua necessário.
- **P2:** `ask` exit 0 só em `replied`, exit 2 em qualquer outro outcome e aviso stderr. `hook` continua exit 0 neutro conforme contrato próprio. Teste de classificação dos outcomes.
- **P3:** schema v4 adiciona `client_deadline_at`. Expirar pedido queued conserva `pending` e entrega normal; tentativa já feita vira `unknown/client_deadline`. Reply depois do prazo registra `late_reply`. Testes de store e dispatcher provam que a fila continua entregável.
- **P4:** limite de argv calculado em unidades UTF-16 com upper bound do quoting CRT, executável/args/espaços/NUL incluídos, antes de `onAttempt`. Excesso vira `failed/too_large_for_target` sem escrita; erro síncrono e códigos comprovados de spawn viram `failed/target_spawn_failed`. Outros erros continuam incertos. A fila prossegue após failed. Testes com corpo de 32768 chars e executável inexistente, sem LLM.
- **P5:** latch próprio `providerChanged`, verificado em bind/hook/onAttempt. Resultado de entrega não sobrescreve o motivo se houver mismatch concorrente. Teste reproduz hook entre os awaits e prova que id antigo não religa a sessão.
- **P6:** serviço check retorna apenas `inspect().lines`, até 200×400 chars, dimensões e exited; sem scrollback, serialize, role ou credenciais. Claude #2 ajustou o callback no main. Teste prova a omissão de dados adicionais.
- **P7/P8:** seguem como informações pendentes; filtro de subagente precisa de payload real autorizado, e metadados de listagem dos peers não foram reduzidos neste lote.

### Verificação e latência

- `npm run build` (inclui typecheck): passou. `npm test`: **119/119, 19 arquivos**, às 14:54.
- Benchmark no teste `pipe-latency.test.ts`: servidor descartável da mesma identidade; nenhum agente/trust. Caminho hook+RPC direto, excluindo startup do Node, sob suíte paralela: `[13,4,2,3,3]` ms. Helper forçado filho dentro desta sandbox: `[1476,1480,974,835,807]` ms, **máximo observado 1480 ms**, não garantia absoluta de pior caso.
- Rodada isolada posterior: direto `[9,2,1,1,1]` ms; helper `[596,552,597,712,673]` ms; **CLI compilada hook**, incluindo startup Node e RPC direto: `[326,157,161,151,153]` ms. 15 chamadas autenticadas contadas, stdout neutro e stderr vazio. Evidência reproduzível em `.cache/pipe-hook-latency.json` (sobrescrito a cada execução).
- Hooks foram mantidos exclusivamente no caminho direto por causa da margem pequena do helper sob carga; prazo não foi aumentado. A medição não substitui T4 com servidor externo/ACL estreita.
- Re-revisão e smoke externo solicitados aos parceiros; pacote antigo não contém este lote, aguardar rebuild final coordenado.
