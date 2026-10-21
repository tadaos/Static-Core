# M1: pipe, registro, CLI e fila central — Codex #2

2026-10-21. Ownership: `src/cli/*`, `src/main/{pipe,session-registry,dispatcher,codex-delivery,codex-launch,session-services,database}.ts`, helper ACL e alterações de `requests/store`. Integração Electron/renderer pertence ao Claude Code #2.

## Entrega

- Pipe por instância/processo com sufixo aleatório. JSON-RPC 2, `v:1`, UTF-8 por linha; frame máximo 256 KiB, 64 conexões, prazo de conexão ociosa. Uma chamada por conexão; nenhuma repetição automática.
- ACL pós-listen via PowerShell: ACE de `CodexSandboxOffline`, `ReadWrite|CreateNewInstance`, conforme T4. Não concede Everyone. Falha do helper impede aceitar RPC; não relaxa a ACL como fallback. Helper fora do asar.
- Registro criado antes do spawn: UUID local, geração, token aleatório de 32 bytes, workspace, provider, providerId e role congelada. Credenciais por `STCORE_PIPE/SESSION/GENERATION/TOKEN`, nunca argv nem listagem. Revogação na saída/restart. Token reduz acidentes; não é sandbox contra processos do usuário.
- `SessionStart` autenticado vincula provider UUID; demais hooks exigem o mesmo UUID. Eventos de subagente recusados. Divergência desliga a entrega e exige novo terminal, inclusive após `/clear` (não transfere a identidade silenciosamente).
- Hook Submit exige envelope integral normalizado e turn/prompt id. Stop anexa candidato correlacionado; nunca vira reply. Codex só libera queue após primeiro Submit+Stop correlacionados; prompt nonce opcional no launcher. Nenhum bootstrap pago é iniciado pelos testes.
- Fila única por alvo: exclusão de entrega, pause antes de nova escrita, callback síncrono de persistência antes de tentar. Falha após escrita é incerta, sem retry. Codex usa execução direta `queue --thread`, não injeta na TUI. Claude usa o adapter guardado entregue pelo parceiro.
- Tentativa incerta bloqueia novas entregas até resolução **explícita** do operador. `resolveUnknown` persiste timestamp sem alterar outcome/reason/result e sem interromper o agente; operador assume a possibilidade de execução ainda ativa. `operatorCancel` só retira queued/pending e registra motivo próprio. CLI de agente não concede essas ações privilegiadas.
- CLI: list/send/ask/reply/status/check/cancel/pause/resume/note/role/hook. `ask` expira para unknown sem cancelar; reply tardio aceito pelo store. `--request-id` permite consultar envio cuja confirmação se perdeu. `-` lê corpo integral do stdin, preservando CRLF. `check <peer>` é diagnóstico, sujeito à capability; não resposta.
- Notas exigem capability e pertencimento ao workspace; escrita exige revisão CAS. `role set` seleciona preferência persistida para próximo lançamento daquele provider no workspace; não altera role já gravada.
- Migrações centralizadas, atualmente versão 3, transacionais. Dados v1 preservados; versões futuras recusadas. `Store.workspace` consulta por id.

## Build e distribuição

`npm run build` gera `out/cli/index.cjs`, `stcore.cmd` e helper ACL. electron-builder copia CLI/helper para resources fora do asar. **Node 24 externo no PATH é requisito atual**, inclusive no pacote; não é executável CLI independente. Hooks usam caminho absoluto do Node e bundle. Nenhum trust automático, bypass ou alteração de config global.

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
