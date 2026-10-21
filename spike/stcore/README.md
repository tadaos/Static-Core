# stcore — protótipo descartável T7

Node 24, Windows, sem dependências npm; `node:sqlite` guarda requests/sessions/edges/eventos. Não é o app nem um sandbox. Runtime/credenciais/DB ficam em `runtime/` (ignorado pelo git).

## Iniciar (Claude, fora da sandbox)

```powershell
node spike/stcore/server.cjs
```

Só publica `runtime/connection.json` depois do listen + helper Windows PowerShell aplicar a ACE à conta LOCAL CodexSandboxOffline. Se a ACL falhar, não anuncia ready. Não concede Everyone/FullControl/RC, nem muda integrity label. A ACE ReadWrite+CreateNewInstance mantém a ressalva já medida na T4. Este protótipo não verifica PID/token Win32 do peer: valida token de sessão + geração, e não promete isolamento de processos do mesmo usuário que possam ler os arquivos de credenciais.

```powershell
node spike/stcore/cli.cjs --admin list
node spike/stcore/launch-codex.cjs
```

Launcher cria sessão nova descartável via harness, read-only, sem identidades herdadas do pai (harness atualizado), e injeta apenas STCORE_PIPE/SESSION/TOKEN/GENERATION. Não reusa UUID de outra sessão. Override de confiança da pasta descartável é por invocação e já foi autorizado; **não** confirma nem contorna trust de hook. O comando **novo** `node "<absoluto>/spike/stcore/hook.cjs"` (timeout=3, três eventos) precisa de revisão/trust próprio; não reutiliza o observer antigo confiado. Nenhuma alteração em spike/codex/hook.cjs.

### Bootstrap Codex
Prompt posicional do launcher `STCORE_BOOTSTRAP_V1` contém sessão local, geração e nonce; não usa paste nem leitura de rollout. SessionStart autenticado associa o UUID, UserPromptSubmit registra turn_id e Stop desse turno precisa retornar o sentinel exato STCORE_READY_<nonce>. Só então a fila usa `codex queue --thread`. Sem hook/trust/rede/Stop correto, bootstrap não libera a fila. Um turno curto adicional é custo explícito. SessionStart não é tratado como prontidão visual.

## Operação/admin e sessão Claude
`admin.cjs` exporta `admin(method, params)` e evita imprimir tokens nos exemplos. Métodos admin: session.create {name,provider}, session.attach {id,harnessId}, edge.connect {origin,target}. A criação retorna credenciais para o launcher; guardar em runtime e passar via env, não notas/logs.

Criar Claude: session.create(provider=claude), usar STCORE_* retornados no env do harness, flags/settings preparados pelo Claude e session.attach ao harness id real. Criar edges nas duas direções se desejado. Após attach, o supervisor valida também o PID da instância do harness para recusar ID reaproveitado depois de restart.

### Interface de entrega Claude (Claude é dono deste ponto de extensão)
`deliverToClaude(session, text, onAttempt)` em delivery.cjs usa o harness. Importa `claude-readiness.cjs`, inicialmente stub ready=false e agora integrado pelo Claude ao detector T3. **Carregar antes de iniciar o server.** Callback `(session,screen,{phase,text}) -> {ready,reason}` com fases before-paste e before-enter. Reconhece placeholder colapsado ou literal da versão testada; a comparação visual é heurística. Hash/envelope no UserPromptSubmit confirmam o texto exato depois do Enter. Em incerteza após paste, Enter é retido e outcome unknown, sem reinjetar. Espera fixa não basta.

## CLI de sessão
Use `node <absoluto>/spike/stcore/cli.cjs` (stcore.cmd é conveniência quando sua pasta está no PATH). Env precisa das quatro STCORE_*. Para operadores/testes existe `--session-file runtime/<credencial>.json`; nunca ler admin connection.json a partir de um agente.

```text
send <target-id> <body> [--request-id id]
ask <target-id> <body> [--request-id id] [--timeout-ms 30000]
reply <requestId> <texto | --file caminho | --stdin>
status <requestId>
list
cancel <requestId>
hook                   # dispatcher, stdin=payload; stdout={}
```

send/ask aceitam --file/--stdin para corpo multiline. IDs são estáveis, nomes apenas apresentação. Edges admin autorizam send; status só origem/alvo; reply só alvo. Hooks não podem usar token admin. Nenhuma chamada de agente altera edges/identidades.

Eixos: delivery_state queued → injected_unconfirmed → submitted; outcome pending → replied/unknown/failed/cancelled. injected_unconfirmed significa tentativa de transporte (inclusive queue), não confirmação do modelo. UserPromptSubmit precisa do envelope inteiro exato, hash SHA256, target/origin/requestId armazenados e sessão/geração autenticadas. Não basta substring do UUID. Mesmo esse evento é pré-envio e outro hook pode bloquear; a semântica de submitted não é prova de execução.

- requestId repetido com mesmo origin/target/hash retorna o mesmo pedido sem novo envio; conflito falha.
- ask imprime requestId em stderr antes do RPC. Timeout marca unknown/client_deadline, **não cancela** e não reenvia; queued pode ainda ser entregue uma única vez. Use cancel para impedir entrega ainda queued.
- reply tardio em unknown promove replied/late_reply. Reply antes do hook é aceito e hook posterior não regride outcome. Segunda resposta idêntica é idempotente; diferente é conflito.
- Cancel não desfaz efeitos. Reply após cancel fica em late_result, sem resultado de sucesso. Falha comprovada antes da tentativa é failed; erro ambíguo depois da tentativa é unknown.
- Stop só anexa candidate com chave de turno correspondente (turn_id no Codex; prompt_id observado no Claude 2.1.305); não altera outcome. Sem essa chave não adivinha pelo request pendente. candidate é diagnóstico, nunca result.
- Claude 2.1.305 envolve paste multiline em pasted_content. A normalização aceita somente wrapper inteiro ancorado, mesmo id de abertura/fechamento e sem texto adicional; em seguida ainda compara o envelope inteiro e o hash. Não faz busca solta de requestId no prompt.
- Restart suspende identidades anteriores e marca requests tentados pendentes como unknown; não retoma nem reenvia automaticamente.

## Verificação
```powershell
node --test spike/stcore/store.test.cjs
```
Testes de contrato com SQLite em memória: 15/15 passaram. Round-trip real, ACL, bootstrap, deadline/reply tardio e cancelamento queued com modelo ocupado também executados externamente; evidências em progress/m0/t7-stcore-prototype-codex.md e evidence/. Não confundir testes determinísticos e execução real. O teste opcional de morte após tentativa FALHOU: sem watchdog pós-envio, a linha fica pending até deadline, em vez de unknown/target_exited. Usuário decidiu watchdog para M1. Nunca retomar o UUID descartável morto nem reenviar seu pedido.

Testes reais coordenados: `roundtrip.cjs` cria identidade operator sem TUI, que pede ao Claude consultar o Codex e devolver a resposta. Assim a origem não coincide com o peer consultado e não se cria espera de volta à origem. `robustness.cjs` exercita ask com deadline 1ms, espera um reply tardio por até 45s e confirma um único turno observado; depois cancela um pedido para alvo não anexado (nenhum PTY/modelo lançado para esse alvo). Não rodar automaticamente em loop: cada execução cria pedidos de teste novos e pode consumir tokens.
