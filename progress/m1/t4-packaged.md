# N1, pacote Windows e T4 cruzado — Codex #2

2026-10-21. Sem Claude/Codex reais, sem trust e sem alteração de política persistida.

## N1

As invocações do helper de ACL e do cliente estreito usam `powershell.exe -ExecutionPolicy Bypass -File ...`. A opção vale só para o processo criado; não desativa a sandbox do Electron/Codex, não aceita trust de hooks e não altera `Set-ExecutionPolicy` da máquina/usuário. Políticas impostas por Group Policy continuam tendo precedência.

Teste `src/main/execution-policy.test.ts`:

- herda `PSExecutionPolicyPreference=Restricted`;
- execução comum do fixture `.ps1` é negada;
- a invocação real de `applySandboxAcl` executa um probe e observa `Bypass` no processo;
- `windowsExchange` executa o helper real e faz RPC autenticado no pipe descartável;
- valores HKLM/HKCU e ambiente do pai são idênticos antes/depois.

Typecheck/build passaram; suíte completa **120/120 em 20 arquivos**.

## Pacote

`electron-builder --win dir` passou. Artefato `release/win-unpacked/staticCore.exe`; CLI e `pipe-client.ps1` em `resources/cli`, helper ACL em `resources/pipe-acl.ps1`. Hashes dos arquivos da CLI no pacote conferem com o build/source. Continua exigindo Node 24 externo.

## Harness sem LLM

- `node scripts/t4-external.mjs`: deve rodar fora da sandbox. Abre o pacote com sandbox/contextIsolation intactos e duas sessões PowerShell descartáveis; grava credenciais só em `.cache/t4-*`; uma fixture SQL explícita concede ask entre os shells para testar o control-plane sem entrega de agente. Faz hook sintético no contexto externo e grava identidade/SID. Aguarda `stop` ou 15 min; finally fecha o app.
- `node scripts/t4-client.mjs`: deve rodar nesta sandbox padrão. Usa exclusivamente a CLI empacotada. Testa list/send/status/reply Unicode, token inválido, Node direto negado, e tentativa de criar outra instância do pipe (deve falhar com `UnauthorizedAccessException`). Registra separadamente o hook sintético direct-only e sua identidade.
- Tokens não aparecem no stdout/argv. Resultados no diretório do teste. O Claude Code #2 cria `stop` após copiar evidências externas.

## N2 — escopo da evidência

Um hook sintético executado pela sandbox mede a identidade da sandbox; outro executado pelo launcher externo mede a do launcher. Nenhum desses dois, sozinho, prova onde o **Codex real** executa seus hooks. Falha do sintético sandboxado não será contada como sucesso pelo `{}`/exit 0: `hookDelivered` usa stderr vazio e é independente do resultado do transporte. Sem agentes reais autorizados, a hipótese sobre hooks nativos continua pendente.

## Resultado T4

**Transporte e contrato do pedido passaram**, com o pacote externo iniciado pelo Claude Code #2. Diretório `.cache/t4-kiwlbU`; evidências `external-hook.json`, `sandbox-squatting.json`, `sandbox-result.json` e `t4-control.json` (este último no `.cache/` principal). Tokens permanecem apenas nos arquivos locais a/b.json e não são copiados para este log.

- Node direto dentro da sandbox: **EPERM**, como esperado com a ACE estreita.
- Tentativa de criar outra instância com `NamedPipeServerStream`: **DENIED:System.UnauthorizedAccessException**. Não houve instância falsa.
- CLI empacotada através do helper, com Restricted herdado: `list` **820 ms**, `send` **755 ms**, `reply` **921 ms**. `status` confirmou pending e depois replied; Unicode/multiline e resposta integral preservados. Token inválido recusado. Nenhum token nas listagens.
- Request `554ee5b4-83f2-45b6-965b-741b6370fcd2`: replied, com a ressalva explícita de identidade shell/fixture SQL (não execução por LLM).
- Processo externo e terminais: `LAPTOP-BN1C5IRL\tadao`, SID terminando em **1001**. Hook sintético: exit 0, stdout `{}`, stderr vazio: **entregue**.
- Cliente sandboxado: `LAPTOP-BN1C5IRL\CodexSandboxOffline`, SID terminando em **1003**. Hook sintético direct-only: exit 0, stdout `{}`, stderr `stcore hook: rpc_failed`, **234 ms**, `hookDelivered=false`. Não promovido a sucesso.
- Cabeçalhos localizados do `whoami` sofreram decodificação OEM/UTF-8; nomes/SIDs ASCII estão íntegros. Isso não afetou os pedidos Unicode testados.

### Decisão sobre N2

Fable orientou **manter direct-only**. Ele verificou no M0 que os arquivos gravados pelos hooks das sessões Codex reais pertencem a `tadao`, enquanto arquivos escritos pelo agente sandboxado pertencem a `CodexSandboxOffline`. Esse indício é compatível com os dois contextos medidos no sintético; a ressalva de arquivos pré-criados pelo harness foi registrada por ele. O T4 não lançou Codex real nem mediu `whoami` dentro de um hook nativo real. A hipótese do launcher não foi trocada por uma afirmação de prova direta; o aceite real de agentes continua separado.

Claude Code #2 copiou evidência sem tokens para `progress/m1/evidence/t4-*.json`, registrou o lado externo em `progress/m1/t4-external.md` e confirmou cleanup: `stop` às 15:07:13, zero `staticCore.exe` e nenhum PowerShell do app remanescente na auditoria Win32_Process.
