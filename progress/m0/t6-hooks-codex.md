# T6 — hooks Codex

Status: passou com ressalvas. Inline, trust e payloads reais dos três eventos comprovados em TUI 0.163.0. Histórico das tentativas abaixo.

## Código e isolamento
`spike/codex/hook.cjs`: observer grava JSONL somente com STCORE_SPIKE_SESSION, retorna `{}` sem texto de log em stdout. Nenhuma instalação no home do usuário ou mudança de trust. `probe.cjs hooks` usa CODEX_HOME isolado e remove IDs da sessão principal herdados.

## Execução
`node spike/codex/probe.cjs hooks`

CLI 0.163.0: exec --json --sandbox read-only --ignore-user-config --strict-config com overrides `hooks.SessionStart`, `hooks.UserPromptSubmit`, `hooks.Stop`, cada um com array de grupos e command observer. Nenhum bypass de trust ou de sandbox.

Não ocorreu erro de parsing/config. Apareceram thread.started/turn.started. Não apareceu hooks-out/events.jsonl. Tentativa de rede do Codex aninhado falhou com Windows os error 10054 para Responses WebSocket; fallback HTTPS também falhou. Deadline de 20s encerrou o processo descartável (exit null/sinal de kill). Não houve resposta do modelo.

Não é possível concluir que ausência de eventos seja só trust: pode ser o caminho exec ou inicialização/config. Não marcar hooks como funcionando. Evidências locais ignoradas: evidence/hooks.stdout.txt e hooks.stderr.txt.

## Próximo teste
TUI descartável no harness PTY, inspecionar /hooks e confiar somente no observer revisado por hash, sem bypass. Rede de modelo precisa funcionar fora da sandbox herdada ou via transporte oficialmente permitido. Capturar eventos reais e verificar `{}` por evento; o teste unitário do helper não substitui execução real.

Fontes de semântica (não evidência de execução): https://developers.openai.com/codex/hooks .

## TUI em home isolado
`node spike/codex/tui-probe.cjs` usa node-pty/headless instalados pelo Claude (somente leitura), CODEX_HOME próprio e nenhum prompt de modelo. A TUI abre, mas chega no wizard de login, pois home isolado não tem credencial. O primeiro harness enviou `/hooks` após espera fixa e isso navegou o wizard até a entrada de API key — **evidência concreta de que espera fixa não é prontidão**. Não forneceu chave nem concluiu login. Corrigido: harness agora só captura tela e para sem enviar comandos até prontidão validada. Capturas locais evidence/tui-startup.txt, tui-hooks.txt e tui-raw.txt.

No encerramento via kill, helper conpty_console_list_agent.js reportou AttachConsole failed; processo principal do probe retornou 0, portanto exit 0 isoladamente não é aprovação do cleanup. A T1 deve tratar esse caminho.

Bloqueio: login no home descartável / falta de rede no exec aninhado. Nenhuma credencial copiada, nenhum login alterado, nenhum trust persistido. Precisa sessão descartável autenticada via harness externo do Claude para verificar os três hooks.

## Harness externo autenticado
Servidor do Claude PID 12948, pipe com ACE específica. `node spike/codex/spawn-hooks.cjs` criou sessão descartável id=2 PID=19464 com hooks inline e read-only. Primeiro screen é **Folder access**, solicitando trust persistido do root staticCore. Não confirmei; avisei Claude para tratar com usuário. Nem /hooks nem modelo alcançados ainda. Não chamar este bloqueio de falha de hooks.

## Validação concluída após reinício do harness (PID 24728)
- WORK movido para `%LOCALAPPDATA%/stcore-spike/work`, fora do repo. Override de project trust por invocação autorizado pelo Claude; sem confirmação persistida de confiança no projeto.
- Sessão de hooks id=1 do harness novo: tela `Hooks need review / 3 hooks are new or changed`. Review mostrou Installed=1, Active=0, Review=1. Parei antes de trust e matei a sessão.
- **Usuário autorizou explicitamente** confiar nos três hooks deste observador revisado. Sessão id=5 mostrou exatamente os mesmos 3 hooks; confirmei `Trust all and continue` para esses três, sem bypass. Matei e abri sessão id=8 para testar com trust prévio.
- Config inline por evento: `hooks.<Event>=[{hooks=[{type="command",command="node \\"<absoluto>/hook.cjs\\"",timeout=2}]}]`; script `spawn-hooks.cjs` serializa o argumento real. Nenhum hooks.json global foi instalado.
- Observer inalterado: `spike/codex/hook.cjs`, SHA256 `E2C6A3F5C302C74964DF507B9D8F3EFF037DAB4A59D0CB63D0ECDAAFA8EC4B7F`.

### Trust persistido e revogação
Foi alterado SOMENTE o trust necessário em `%USERPROFILE%/.codex/config.toml` (338 → 814 bytes; hashes integrais antes/depois em `spike/codex/evidence/trust-{before,after}-files.json`). Entradas adicionadas em `[hooks.state]`:

| Identificador abaixo de hooks.state | trusted_hash |
|---|---|
| `C:\<session-flags>\config.toml:session_start:0:0` | `sha256:90cebb68af41b4f2e54a06dbf9eae62e666a854d9888400e9da278e6f31397fd` |
| `C:\<session-flags>\config.toml:user_prompt_submit:0:0` | `sha256:758e044fc35fbc1f681b0d364ee22b6094c247290bb1f14d94bb38536af3317c` |
| `C:\<session-flags>\config.toml:stop:0:0` | `sha256:a6377404f0c43995b66007f6150b65e64d58f43e014e22279279a21c0300fcc2` |

`spike/codex/evidence/trust-entries.txt` contém somente linhas hook/trust, não a config inteira. Esses hashes são da definição do hook (não confundir com SHA256 do arquivo acima). Para revogar depois: revisar/desabilitar esses três no `/hooks` com a mesma configuração, ou remover **somente essas entradas de trust** após revisão do usuário; não apagar hooks.state/config.toml inteiro nem outras entradas. Não revoguei automaticamente: a solicitação foi registrar para revogação posterior.

### Payload real e resposta neutra
Sessão descartável: `01a15b9a-ca1e-7e90-bdfa-f3ef7297c425`, cwd `.../stcore-spike/work/codex-hooks`, read-only. Env STCORE_SPIKE_SESSION=external-hooks-v1. Arquivo real `spike/codex/hooks-out/events.jsonl`.

| UTC observado | Evento | Campos relevantes |
|---|---|---|
| 23:17:36.156 | SessionStart | source=startup, session_id, cwd, model, permission_mode=default, transcript_path |
| 23:17:36.673 | UserPromptSubmit | turn_id=`01a15b9b-201b-7491-b563-31f496d6dd90`, prompt integral |
| 23:17:39.890 | Stop | mesmo turn_id, stop_hook_active=false, last_assistant_message=HOOK_OK |

Prompt real: `STCORE_REQUEST {"requestId":"m0-hook-req-001","body":"Return HOOK_OK only."}`. O hook preservou requestId/corpo exatamente. O observador retornou `{}` nos três eventos; modelo produziu HOOK_OK e voltou ao prompt sem erro de hook/bloqueio/continuação. Isto comprova resposta neutra nesses caminhos, não todos os tipos de hook.

**Ressalva importante:** SessionStart não apareceu ao abrir a TUI já confiada (e nem ao mostrar prompt idle); somente quando enviamos o primeiro prompt. Portanto, não podemos depender dele para conhecer providerSessionId antes da primeira entrega no Codex. O timestamp do rollout inicia às 20:17:13, mas SessionStart observado só às 20:17:36. Precisamos de estratégia de bootstrap explícita ou fonte suportada alternativa. `source=startup` não prova prontidão visual.

### Conclusão
Hooks CLI por invocação são viáveis e exigem trust por hash; fallback global não foi necessário. Sem bypass, sem sandbox desativada, sem instalação de hook para todas as sessões. As três entradas de trust autorizadas permanecem para revogação posterior. Capturas/JSON de queue live corroboram os eventos e ausência de duplicação nesta amostra.

Cleanup: TUIs de hooks e roles encerradas via harness kill. `cleanup-audit.ps1` consultou Win32_Process para node/codex com marcadores exclusivos destes probes: zero processos remanescentes (`evidence/cleanup-processes.json` = []). Harness do Claude e servidor T4 não foram encerrados por mim. Logs raw do harness e payloads locais são preservados; credenciais/token de conexão não são evidência publicável.

## T7 — novo dispatcher autorizado (2026-10-20 23:40 UTC)
O usuário autorizou explicitamente o comando novo `node "<absoluto>/spike/stcore/hook.cjs"`, timeout=3, para os três eventos nas TUIs descartáveis do harness. Revisto pelo Claude antes de confirmar. Não alterei nem reutilizei silenciosamente o observer antigo.

SHA256 do dispatcher: `05EFBFE7D847668AB2BB09002387FDBA8C6719E984ECF80C5686E97CE6F8DA90`. Trust realizado no prompt da sessão harness id=6, que exibiu exatamente 3 hooks novos/alterados. Sem bypass.

Os mesmos três slots de hooks.state foram atualizados (config.toml continuou com 814 bytes):

| Evento/slot em C:\<session-flags>\config.toml | Hash ANTES (observer) | Hash DEPOIS (dispatcher) |
|---|---|---|
| session_start:0:0 | 90cebb68af41b4f2e54a06dbf9eae62e666a854d9888400e9da278e6f31397fd | 8d8e1ce34ad0df97dce18924b8ed2a943b668125334197865c2c61e56411fb0f |
| user_prompt_submit:0:0 | 758e044fc35fbc1f681b0d364ee22b6094c247290bb1f14d94bb38536af3317c | 212a05495ef1ca089364231fc22c60727e4f384f83d9fe67668a69fb4bbc0050 |
| stop:0:0 | a6377404f0c43995b66007f6150b65e64d58f43e014e22279279a21c0300fcc2 | bd0d0cbd5015c0683814f7b3807c164e81357d8866c7f24a713f61d6fcc84fcd |

Todos os valores usam prefixo `sha256:` em trusted_hash. Hash do config inteiro antes: `276E90B51EDB03DCE798BDAE0B13D63E7BE00E14AF94B460DDBE7D7A2801E0D2`; depois: `AE63BE5F5504B81DC006C476E7952CB6A421D26F55FCACC1B1C7EEF06B70A2CD`. Evidências separadas `spike/codex/evidence/trust-t7-{before,after}-files.json` e trust-t7-entries.txt. Audit passou a aceitar tag para não sobrepor as evidências anteriores.

Revogação posterior: revisar/desabilitar esses três hooks, ou remover só os três slots após revisão. Para restaurar o trust do observer antigo, os hashes ANTES estão registrados; não restaurar silenciosamente config.toml inteiro. Alterar o arquivo executado mantendo o mesmo comando não é revisão/trust automática do seu conteúdo: manter processo de revisão de código.

Dispatcher real capturou SessionStart → UserPromptSubmit → Stop de bootstrap e o servidor marcou provider_bound/bootstrap_submitted/bootstrap_ready; stdout neutro `{}` aceito, sem erro. Payloads locais em spike/stcore/runtime/hook-observations.jsonl. Nenhum novo trust é necessário para corrigir a normalização server-side do wrapper Claude; hook.cjs permanece inalterado.
