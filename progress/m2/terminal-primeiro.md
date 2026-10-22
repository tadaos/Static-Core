# L4.4 — terminal primeiro (design para aprovação)

Estado: sem implementação. Parte Codex #2: registry, gerações, dispatcher e hooks. Claude #2 acrescentará UI, launcher e wrappers. O contrato completo depende de aprovação do Fable.

## Registry, processo e identidade do agente

Hoje o registry e a PTY usam o mesmo id/generation; o provider é definido antes do spawn, e o exit da PTY revoga a sessão. Um pwsh que sobrevive a vários agentes quebra essa equivalência. Proposta: manter identidade estável da **PTY/card** e criar uma identidade autenticada de **invocação do agente** por execução do wrapper. Não incrementar a geração da PTY quando só o filho troca: snapshot/input/resize continuam endereçando o shell vivo. A geração da invocação e seu token são separados, com vínculo explícito ao terminalId/workspaceId.

O pwsh nasce registrado como shell, com STCORE_* para operações permitidas ao shell. Esses dados não promovem o shell a Claude/Codex por inferência de tela. O wrapper solicita ao supervisor uma invocação antes de iniciar o executável real, informando provedor esperado, cwd, opções de role/resume e metadados preparados pelo main. O supervisor retorna credenciais restritas à invocação; o wrapper as instala **no ambiente do filho**, preservando/restaurando o ambiente do pwsh em finally. Evitar token na linha de comando, layout, log e arquivos de instruções.

Resolver o executável real fora do diretório dos wrappers para evitar recursão. Os argumentos digitados seguem como argv; nunca concatenar shell string. Comandos que evitem o wrapper deliberadamente continuam processos comuns, sem promessa de integração. O wrapper não confere trust pelo usuário nem desliga controles do provedor.

### SessionStart e mapeamento

O payload atual só carrega session_id/evento; esses eventos existem nos dois provedores. **Não é possível inferir com segurança Claude versus Codex só do UUID ou do nome SessionStart.** O provedor esperado vem da invocação autenticada aberta pelo wrapper e do hook configurado para ela; SessionStart confirma o providerId, não escolhe arbitrariamente o provider. Validar token, geração da invocação, workspace, provedor esperado e root/subagent antes de bind. Resume pode pré-vincular UUID, mas exige confirmação igual pelo hook. UUID divergente trava a invocação.

Hooks antigos não podem contaminar a execução nova: cada invocação tem id/token novos; revogar ao terminar e rejeitar hooks atrasados. Não reusar a credencial genérica do pwsh como identidade de todos os agentes. A posse da credencial segue o modelo atual de autenticação de processo local; não é atestação criptográfica do binário.

### Duas execuções e comandos anteriores

Rodar `git`, scripts ou qualquer comando antes do agente não muda o provider do shell e não liga entrega. Na primeira execução integrada, criar invocação e associá-la ao card; só o SessionStart confirmado permite o fluxo do provedor. Ao o filho retornar, wrapper sinaliza encerramento ao supervisor e volta ao shell. O retorno do wrapper precisa de canal de lifecycle, pois o evento exit da PTY não detecta exit do filho.

Nova execução sequencial cria outra invocação, sem herdar providerConfirmed, bootstrapped, turno ou estado de trust do processo anterior. Pedidos do agente anterior não migram silenciosamente: queued falha por target_exited; tentado sem confirmação fica unknown conforme Requests.targetExited. Conversa/resume e capabilities lembradas pelo card são reaplicadas explicitamente à identidade nova, sem replay de pedidos.

Execução simultânea no mesmo terminal (job/background/segundo wrapper) deve ser recusada enquanto houver uma invocação ativa: um card não tem dois alvos de entrega. Reserva atômica no supervisor impede corrida entre wrappers. Se o wrapper morrer sem finally, o card permanece indisponível até detectar a morte do filho ou encerrar explicitamente a invocação; não liberar pelo simples silêncio de hooks. O design de launcher deve especificar como supervisiona PID/handle do filho e seu término. Exit da PTY encerra/revoga todas as invocações vinculadas.

## Dispatcher e capabilities

Separar resolução visual do destino autenticado: nomes/edges continuam ligados ao card, mas o envio resolve a **invocação ativa confirmada**. Nunca tratar pwsh idle como alvo LLM. Para cards sem agente ativo, devolver indisponibilidade clara; não criar pedido para um agente futuro indefinido. Se o agente está iniciando e já tem invocação reservada, pode aceitar queued para essa invocação, aguardando seu gate de entrega.

Conectar concede o conjunto aplicável (L4.2), mantido pelo card. Ativação/término de invocação reavalia os grants vivos; revogação da edge deve valer imediatamente. Isso exige adaptar o resolvedor das capabilities ao novo vínculo card→invocação; não basta trocar provider='pwsh' no registry atual. Requests continuam referindo a identidade concreta de origem/alvo, com workspace e geração verificadas, serialização por alvo e unknown sem retry.

Enquanto não houver agente ativo, operações de shell já autorizadas podem continuar usando sua identidade própria; elas não ganham identidade do agente encerrado. Um send de shell para agente depende de capability real, não de afirmar um provider no payload.

## Readiness, trust e transportes

Claude: preparar hooks/primer/role antes do filho; registrar versão e hash do **executável realmente selecionado** por invocação. Estado/trust de versão continua chegando pelo snapshot de delivery; mudanças de PATH/binário não herdam aprovação. SessionStart autentica o providerId; o detector continua precisando de prontidão positiva, caixa vazia, ausência de modal e quietude humana. A inspeção lê a mesma PTY, mas valida que a invocação ainda é a ativa depois de cada await. Pausar/iniciar outro comando não autoriza paste em pwsh. Finalização observada desliga entrega antes de devolver o prompt ao shell.

Codex: versão known/untested/unavailable continua informativa; queue executa fora da PTY por binário seguro, nunca pelo wrapper interativo recém-inserido no PATH. `--thread` usa apenas providerId confirmado da invocação ativa. Gate inicial é o aprovado no L4.1 (proposta de bootstrap por argv para novos agentes); queue exit 0 não confirma Submit, e UserPromptSubmit valida o envelope integral como hoje. O quiet period de input humano e as verificações de geração/encerramento continuam. Não enviar no PTY para contornar falta de thread.

Shutdown: recusar novas reservas/invocações e aguardar preparações em voo com limite; manter dispatcher → pipe → registry → terminais → store. Encerrar o card mata a árvore do pwsh e seus agentes, conforme L3.1. O encerramento normal só do agente preserva o terminal e invalida sua identidade de entrega.

## Pontos a fechar com Claude #2 / Fable

- API interna de reserva/início/fim de invocação e supervisão do filho (inclusive morte abrupta do wrapper).
- Vínculos terminalId/invocationId nos snapshots, nomes, capabilities, save/reopen/resume; migração mínima do layout atual.
- Política de role, cwd e `--resume` digitados versus configuração do card; wrapper não deve acrescentar opções conflitantes silenciosamente.
- Testes de dois wrappers concorrentes, hook atrasado, shell retornado antes de paste/queue, revogação de edge, trust por executável e fechamento durante preparação. Nenhum teste real pago sem autorização.

## UI, launcher e wrappers (Claude #2)

Claude #2, 2026-10-22. Estado: design, sem código.

### Princípio

O card é um **terminal pwsh**; o agente é um comando que roda dentro dele. A linha que o usuário vê e edita é só o que ele mesmo digitaria (`claude --model opus --advisor opus`). Os argumentos do staticCore (hooks, primer, role, `--session-id`/`--resume`) e as credenciais da invocação entram pelo wrapper e nunca aparecem na linha digitada, no histórico do PSReadLine nem no layout.

### UI

- **Barra:** "+ Terminal" substitui "+ pwsh", "+ claude" e "+ codex", e "+ Nota" continua. Um menu ao lado ("▾") oferece **Terminal com claude** e **Terminal com codex**, que abrem o pwsh e pré-digitam `claude ` ou `codex `. O seletor de role continua na barra e vale para o próximo agente que nascer no card: ele fica gravado em `data.role` quando o card é criado e pode ser trocado no menu ⋯ do card.
- **Card ocioso** (shell sem invocação ativa): o cabeçalho mostra dois chips, `claude` e `codex`. Clicar pré-digita o comando **sem Enter** e põe o foco no xterm, para o usuário acrescentar flags e rodar. O título padrão do card é "Terminal", renomeável como hoje (L4.5).
- **Card com agente ativo** (invocação confirmada pelo SessionStart): o cabeçalho troca os chips por um selo `claude 2.1.308` ou `codex 0.163.0`, mais Fila e o selo "Entrega desligada" do L4.1, que hoje dependem de `program !== 'pwsh'` e passam a depender da invocação ativa. "Encerrar" continua encerrando o **card** (pwsh e árvore, L3.1). Para sair só do agente, o usuário usa o próprio comando do agente (`/exit`, Ctrl+C); o card volta ao estado ocioso e a entrega desliga antes de o prompt do shell voltar (seção do Codex).
- **Card encerrado:**
  - "Reabrir" abre um pwsh novo no mesmo card e pré-digita o último comando de agente do card, se houver, sem flags de resume.
  - "Continuar conversa" pré-digita `claude --resume <providerId>` ou `codex resume <providerId>`.
  - Nenhum dos dois aperta Enter. As capabilities lembradas são reaplicadas quando a nova invocação é confirmada, não no spawn do shell.

### Pré-digitar sem Enter

- O renderer pede ao main `prefill(cardId, text)`. O main só escreve na PTY depois de reconhecer o prompt ocioso do pwsh: última linha não vazia `PS <caminho>> ` com o cursor logo após ela e nenhuma saída nos últimos 300 ms. A escrita usa `terminals.write`, de supervisor, sem `\r` e sem bracketed paste. O prazo é de 10 s; se ele vencer, nada é escrito e o card mostra "Digite `claude` no terminal".
- Se houver input humano depois do launch (`lastHumanInputAt`), o prefill é descartado: o usuário já está digitando. O texto é fixo (`claude `, `codex `, ou o último comando gravado) e validado contra caracteres de controle.

### Wrappers: como `claude` e `codex` chegam ao staticCore

- **Escolha: função do PowerShell no lugar de `.cmd` no PATH.** O pwsh do card nasce com `-NoLogo -NoExit -Command <script inline>`, que define duas funções na sessão:

  ```powershell
  function claude { & $env:STCORE_NODE $env:STCORE_AGENT claude @args }
  function codex  { & $env:STCORE_NODE $env:STCORE_AGENT codex @args }
  ```

  `STCORE_AGENT` aponta para o `index.cjs` do CLI já instalado (subcomando interno `agent`). Os motivos:
  - Um `.cmd` repassa `%*` pelo cmd.exe, e um prompt com `&`, `%`, `^` ou aspas seria reinterpretado. É o mesmo problema que já faz o `resolveCommand` recusar argumentos extras em wrapper `.cmd`.
  - Uma função recebe `@args` já separados pelo PowerShell 7, que os passa ao `node` com a quotação nativa correta.
  - Script inline em `-Command` não passa pela política de execução, ao contrário de um `.ps1` em disco.
  - Funções têm precedência sobre o PATH, então não há recursão: o wrapper resolve o executável real com `resolveCommand` sobre o PATH herdado, sem o diretório do CLI.
- **Bypass deliberado:** `claude.exe` ou `& 'C:\…\claude.exe'` rodam sem integração (seção do Codex), e o card continua ocioso.
- **O wrapper (`stcore agent <provedor> …args`), em Node, sem shell:**
  1. **Reserva.** Abre uma conexão no pipe com as credenciais do **shell** (`STCORE_SESSION`/`STCORE_TOKEN` do card) e pede `invocation.reserve { provider, argv }`. O supervisor recusa se já houver invocação ativa no card (reserva atômica), se o shell estiver encerrando ou se a app estiver em shutdown. Na resposta vêm:
     - `invocationId`, token e geração da invocação;
     - os arquivos preparados pelo main com a mesma lógica de hoje: `prepareClaudeLaunch` (settings com hooks, `instructions.md` com primer e role) ou `prepareCodexLaunch` (`-c hooks…`, `developer_instructions`, bootstrap do L4.1);
     - os argumentos a acrescentar;
     - a versão e o hash do executável selecionado (`ClaudeBinary`).
  2. **Lançamento.** Dispara o executável real com `stdio: 'inherit'` (o filho herda a console da PTY), argv = flags do staticCore + argv do usuário, e um env igual ao do shell **mais** as credenciais da invocação e `DISABLE_AUTOUPDATER=1` (Claude). O env do pwsh não é alterado, então não há nada a restaurar. Ctrl+C é ignorado no wrapper enquanto o filho vive, porque o filho trata o próprio.
  3. **Ciclo de vida** (resposta ao primeiro ponto em aberto do Codex). A conexão de pipe da reserva **fica aberta enquanto o filho vive**: o wrapper manda `started { pid }` após o spawn e `ended { exitCode }` quando o filho sai, e só então fecha. O supervisor trata **qualquer queda da conexão** como fim da invocação: revoga o token, desliga a entrega e falha os pedidos `queued` com `target_exited`. Isso cobre a morte abrupta do wrapper sem depender de silêncio de hooks. Se o wrapper morrer e o filho continuar vivo, o filho segue como processo comum, sem entrega (fecha seguro). O `taskkill /T` do L3.1 continua matando tudo ao Encerrar o card, porque wrapper e filho são descendentes do pwsh.
  4. **Retorno.** O wrapper devolve o exit code do filho ao pwsh (`$LASTEXITCODE`).

### Flags digitadas versus configuração do card (ponto em aberto)

- **Conflitos.**
  - Claude:
    - `--settings`, `--append-system-prompt-file` e `--session-id` digitados conflitam com o que o wrapper acrescenta. Nesse caso o wrapper **não integra**: imprime uma linha ("staticCore: --settings digitado; rodando sem integração ao canvas") e roda o comando do usuário como está.
    - `--resume <id>` digitado vira o resume da invocação (providerId esperado = `<id>`, confirmado pelo SessionStart).
    - `--continue`, sem id, integra sem providerId esperado: o primeiro SessionStart da invocação liga.
  - Codex: `resume <id>` idem; `-c hooks.*` digitado não integra. Prompt posicional digitado é ponto para o Codex fechar com o bootstrap do L4.1.
- **Role:** só a do card (`data.role`), aplicada pelo wrapper. Sem role digitada.
- **cwd:** o diretório atual do pwsh no momento do comando, informado na reserva e validado como absoluto. O supervisor registra esse cwd na invocação, sem o forçar para o do projeto.
- **Último comando lembrado:** o card guarda `data.agentCommand = { provider, argv }` só com o argv **do usuário**, sem as flags do staticCore e sem `--resume`. Ele serve para o "Reabrir" pré-digitar. Prompts posicionais não são guardados, porque podem conter texto sensível; ficam só as flags.

### Modelo de dados e migração mínima

- **Card:** `type: 'terminal'`, `data.program: 'pwsh'`, `data.sessionId` (identidade da PTY, como hoje). Além disso, `data.agent?: { provider, providerId }`, gravado pelo main no SessionStart da invocação, como o `providerId` de hoje, e `data.agentCommand?`.
- **Cards antigos** com `program: 'claude' | 'codex'` continuam funcionando até serem encerrados. "Reabrir" ou "Continuar conversa" num deles cria o card novo: pwsh, com o comando pré-digitado e o `providerId` antigo para `--resume`.
- **Nomes e capabilities** continuam presos ao card. A resolução de destino troca de `sessionId` para "invocação ativa do card" (seção do Codex). O renderer só precisa de `edgeStatus` e `queue(cardId)` respondendo pela invocação ativa.

### Testes propostos (parte UI/launcher)

- Unitários:
  - parser de flags do wrapper (conflitos → sem integração; `--resume` e `--continue`);
  - montagem do argv sem shell;
  - `agentCommand` sem prompts;
  - reconhecimento do prompt ocioso do pwsh para o prefill;
  - descarte do prefill após input humano.
- Integração sem sessão paga: o wrapper com um "provedor" falso (um `node` que imprime argv/env e espera Enter) confere:
  - reserva, `started` e `ended`;
  - queda da conexão = fim;
  - segunda execução simultânea recusada;
  - `taskkill` do card mata wrapper e filho.
- Smoke: "+ Terminal", clique no chip `claude` → a linha mostra `claude ` sem execução (não roda, não há sessão paga); "Reabrir" pré-digita o último comando gravado.

### Ordem de implementação sugerida (depois da aprovação)

1. Invocação no supervisor (Codex) + subcomando `agent` com provedor falso e ciclo de vida (Claude), testados juntos.
2. Funções no pwsh, prefill e UI ("+ Terminal", chips, selo do agente).
3. Fila, selo de entrega, nomes e capabilities pela invocação ativa; Reabrir/Continuar no modelo novo; migração dos cards antigos.
4. Sonda real só com OK do usuário, via `!`.

## Decisão do Fable (2026-10-22): aprovado em fases, com condições

**Aprovado:** card = pwsh; agente = comando; funções `claude`/`codex` definidas no pwsh do card chamando `stcore agent <provedor>`; invocação autenticada por execução com identidade separada da PTY; conexão do pipe aberta como ciclo de vida (queda = fim, fecha seguro); SessionStart confirma o providerId; flags conflitantes = sem integração com aviso; prefill só com prompt ocioso e sem Enter; cards antigos funcionam até serem encerrados.

**Condições:**
1. **Fases com gate próprio** (commit + revisão cruzada por fase), na ordem sugerida: F1 invocação no supervisor + `stcore agent` com provedor falso + ciclo de vida; F2 funções no pwsh, prefill, "+ Terminal", chips e selo do agente; F3 Fila, selo de entrega, nomes e capabilities pela invocação ativa, Reabrir/Continuar no modelo novo, migração dos cards antigos; F4 sonda real só com OK do usuário.
2. **Contrato da F1 antes do código**, escrito pelo Codex #2 no topo desta seção e lido pelo Claude #2: métodos `invocation.reserve/started/ended` (payloads zod em `packages/protocol`), o que o main devolve na reserva (arquivos preparados, args extras, versão/hash), erros (invocação ativa, shell encerrando, shutdown), e o que acontece com `queued` quando a conexão cai.
3. **Divisão:** Codex #2 = registry da invocação, RPCs do pipe, dispatcher/capabilities resolvendo a invocação ativa, subcomando `stcore agent` (src/cli é dele), `stcore list` mostrando "Terminal (claude ativo)" ou equivalente. Claude Code #2 = lado do main que atende a reserva com `prepareClaudeLaunch`/`prepareCodexLaunch` (index.ts), definição das funções no launch do pwsh (`STCORE_NODE`/`STCORE_AGENT`), prefill (main + renderer), UI, Reabrir/Continuar, migração.
4. **Invariantes que não mudam:** nenhum token em argv, layout, log ou arquivo de instruções; nenhuma entrega sem invocação confirmada; nenhuma inferência de provedor pela tela; `codex queue` pelo binário real, nunca pelo wrapper; detector do Claude com as mesmas exigências; Encerrar mata a árvore (L3.1); nada de sessão paga sem o usuário.
5. **Riscos aceitos e anotados:** perfil do PowerShell do usuário carrega antes do `-Command` (funções vencem aliases, mas um profile que falhe pode atrasar o prompt e o prefill); PSReadLine com predição pode alterar a tela ociosa (prefill desiste em 10 s, nunca força); wrapper vivo com filho morto ou vice-versa fecha seguro, sem entrega.
6. **Fora:** mudar o modelo de hooks, app-server do Codex, roles digitadas.

### Contrato F1

Codex #2, 2026-10-22. **Contrato antes do código**, para leitura do Claude #2/Fable. A F1 não liga funções/UI novas nem migra cards. Compatibilidade: sessões de agentes lançadas diretamente continuam com o caminho atual.

#### Wire e schemas (`packages/protocol`)

Manter o envelope JSON-RPC atual (`jsonrpc: '2.0'`, `v: 1`, `id`, `auth`, `method`, `params`), newline-delimited e limitado por `MAX_FRAME`. Só o canal de lifecycle passa a aceitar várias requisições/respostas sequenciais na mesma conexão. Chamadas normais/hook continuam one-shot. Não usar o helper PowerShell one-shot como canal persistente; erro de conexão aqui encerra com mensagem clara, sem retry de reserva.

As definições a exportar em `packages/protocol` são estas (nomes fazem parte do contrato):

```ts
const AgentProviderSchema = z.enum(['claude', 'codex'])
const InvocationArgSchema = z.string().max(65536).refine(s => !s.includes('\0'))
const InvocationReserveSchema = z.object({
  provider: AgentProviderSchema,
  argv: z.array(InvocationArgSchema).max(256),
  cwd: z.string().min(1).max(32767).refine(isAbsolute).refine(s => !s.includes('\0')),
}).strict()
const InvocationStartedSchema = z.object({
  invocationId: z.string().uuid(),
  pid: z.number().int().positive().max(0xffffffff),
}).strict()
const InvocationEndedSchema = z.object({
  invocationId: z.string().uuid(),
  exitCode: z.number().int().nullable(),
  signal: z.string().max(64).nullable(),
}).strict()
const InvocationReserveResultSchema = z.object({
  invocationId: z.string().uuid(),
  generation: z.number().int().positive(),
  token: z.string().regex(/^[0-9a-f]{64}$/),
  launch: z.object({
    file: z.string().min(1).refine(isAbsolute),
    args: z.array(InvocationArgSchema).max(512),
    env: z.record(z.string(), z.string()),
    preparedFiles: z.array(z.string().refine(isAbsolute)).max(16),
    version: z.string().max(200).nullable(),
    sha256: z.string().regex(/^[0-9a-f]{64}$/i).nullable(),
  }).strict(),
}).strict()
```

`isAbsolute` significa validação de caminho absoluto da plataforma alvo, com refinamento compatível com o bundle renderer (não importar `node:path` no protocolo compartilhado). Os schemas reais também limitam o total serializado ao MAX_FRAME. `launch.env` aceita só switches permitidos pelo launcher (hoje `DISABLE_AUTOUPDATER=1`), nunca STCORE_TOKEN/credenciais nem NODE_OPTIONS; o wrapper monta STCORE_* a partir do resultado e do pipe autenticado original. `preparedFiles` contém caminhos, não conteúdo nem tokens.

**`launch.args` é o argv final completo**, já mesclado pelo preparador com o argv do usuário; o wrapper não concatena os argumentos uma segunda vez. Isso resolve a posição dos argumentos extras/posicionais em `codex resume`. O main reutiliza os preparadores existentes, valida flags conflitantes e seleciona o executável real (fora de wrappers), retornando inclusive prefixos como `node.exe + codex.js`. O wrapper não resolve outro binário depois da reserva: versão/hash e file devem referir ao mesmo comando. Para Claude, hash obrigatório para oferecer trust; null continua entrega desligada. Para Codex, hash pode ser null e versão permanece informativa.

#### Reserva e preparação pelo main

`invocation.reserve` usa **credenciais do shell pwsh**, nunca as de um agente. terminalId/workspaceId vêm da autenticação; não são aceitos no payload. Só um shell vivo pode reservar. Reservar atomicamente a vaga antes de qualquer await de versão/hash/preparação: uma segunda conexão não pode preparar outro agente no mesmo card.

Interface para o lado do main: o serviço de invocações recebe `prepare({ shell, invocation, input })`, onde `shell`/`invocation` são ManagedSession e `input` é InvocationReserveSchema. O callback retorna `{ launch, providerId?, bootstrapPrompt?, role? }` e uma função `release()` idempotente para remover os arquivos/entradas de runtime quando terminar. `launch` é o objeto validado acima; providerId/bootstrapPrompt/role são metadados internos e não precisam ir na resposta. O main registra ClaudeBinary pelo **invocationId**, não pelo shellId, para as regras de trust. Preparação de Claude/Codex, role e parsing de flags ficam com Claude #2 no main; o serviço, o pipe e o wrapper CLI ficam com Codex #2.

O serviço cria a identidade da invocação e instala providerId esperado/bootstrapPrompt/role/version **antes de responder**, para que o primeiro hook já possa autenticar. Antes de responder, revalidar shell ativo, conexão viva e ausência de shutdown. Se a conexão cair durante prepare, revogar imediatamente a identidade/reserva; ao prepare terminar, executar release e descartar resultado. Nenhum spawn após essa falha.

Flags conflitantes não geram uma reserva integrada: o preparador devolve erro específico com orientação; o futuro caminho sem integração roda só após detectar esse conflito, nunca após falha de transporte/shutdown/invocação ocupada. O contrato não autoriza usar falha de reserva como fallback genérico para spawnar processo não gerenciado. Na F1, testar o preparador com provedor falso **injetado pelos testes**, sem adicionar provider='fake', caminho de executável ou bypass aceito no wire de produção.

#### `started`, hooks e `ended`

`invocation.started` e `invocation.ended` continuam usando auth do shell e **a mesma conexão que reservou**. Ter invocationId/token de agente em outra conexão não dá posse do lifecycle. Respostas: `{ accepted: true }`. started só transita reserved → running uma vez; repetição do mesmo PID é idempotente e PID divergente é erro. PID é diagnóstico/lifecycle, não autorização para matar um processo por número; Encerrar segue a árvore da PTY.

O wrapper inicia o comando retornado por spawn sem shell, `stdio: 'inherit'`, env saneado com credenciais da invocação só no filho, e manda started após spawn. Hooks podem chegar **antes da resposta started**: autenticar e guardar a confirmação normalmente, mas só permitir entrega quando started e SessionStart estiverem ambos confirmados, além do gate do provedor. Reservado/iniciando pode acumular queued para aquela identidade; não entregar em pwsh.

Se o spawn falhar, enviar ended com exitCode/signal null e encerrar. Se started falhar ou o canal cair, desabilitar a integração, encerrar o filho iniciado pelo próprio wrapper e não relançar. Ao exit do filho, enviar ended antes de devolver controle ao pwsh; em seguida fechar o socket. ended é idempotente na conexão proprietária; close posterior não duplica efeitos. Ctrl+C no wrapper não deve encerrar o canal enquanto o filho ainda está vivo.

Não aplicar o timeout ocioso de 4 s do RPC comum ao canal após reserve; um modelo pode ficar ocioso por horas. Limitar tempo de conexão inicial/preparação e tamanho de cada frame, processar frames em série, rejeitar método estranho ao lifecycle nessa conexão e fechar com cleanup em frame inválido, erro ou desconexão. O limite de sockets continua valendo.

#### Fim, falhas e pedidos

ended, queda do socket, saída do shell e shutdown invalidam a invocação de forma idempotente: desligar elegibilidade **antes** de liberar a vaga; revogar token/geração; classificar pedidos com `Requests.targetExited(invocationId)`; liberar recursos preparados. queued pendente → failed/target_exited; injected_unconfirmed ou submitted pendente → unknown/target_exited. replied/cancelled/failed não são promovidos nem reexecutados. Novo agente recebe identidade/token novos e nunca herda os pedidos antigos. Hooks tardios são recusados pela autenticação.

O serviço oferece `close()` e recusa reservas após seu início; o main o fecha/invalida durante o shutdown e mantém a ordem aprovada dispatcher → pipe → registry → terminals → store. A queda causada por pipe.close pode classificar antes de fechar o banco. O callback de exit da PTY encerra também sua invocação; não depender de finally do wrapper.

Erros de aplicação seguem o JSON-RPC atual (`code: -32000`), com prefixo estável no message para o wrapper distinguir sem expor tokens:

| Prefixo | Cenário | Ação |
|---|---|---|
| `invocation_active` | shell já reservado/rodando | Recusar; não spawnar |
| `shell_ending` | shell inativo/encerrando ou geração obsoleta | Recusar; não spawnar |
| `shutting_down` | serviço/main em shutdown | Recusar; não spawnar |
| `invocation_owner` | lifecycle por outra conexão/shell | Recusar |
| `invocation_state` | started com PID diferente/fora do estado permitido | Recusar |
| `invocation_invalid` | payload/limites/cwd inválidos | Recusar |
| `invocation_prepare` | falha de launcher/resolução | Revogar reserva, release, sem spawn |
| `invocation_conflict` | flags incompatíveis com integração | Sem reserva; futuro wrapper pode executar modo sem integração com aviso |

Falha de autenticação continua Unauthorized, antes do serviço. Reserva não tem retry automático: resposta perdida pode ter criado uma reserva, mas a queda do socket a encerra; um comando novo é uma nova execução explícita.

#### Resolução e `stcore list`

Registry mantém vínculo shellId → invocationId, com APIs para consultar invocação atual e shell dono. Dispatcher resolve nome/nodeId/shellId para a invocação ativa quando existe; IDs de agente antigos não são redirecionados. Pedidos guardam invocationId concreto. Target shell sem invocação continua recusado como receptor de LLM. Revalidar estado/generation e vínculo depois de await, antes de cada tentativa; parar entrega se houve fim, mesmo que a PTY sobreviva.

`stcore list` mostra **uma entrada por card/PTY**, sem linha extra da invocação: `{ id: shellId, title, type: 'terminal', program: 'pwsh', agent: { provider, invocationId, state } | null, state, capabilities }`. `agent.state` = `starting` até started+SessionStart, depois `active`; estado geral usa ready/starting/paused/exited conforme o gate atual. Título do usuário preservado; o CLI pode apresentar `Terminal (claude ativo)` ou `Terminal (codex iniciando)` a partir de agent, sem gravar isso no título. Credenciais/bootstrapPrompt nunca aparecem. Agentes diretos legados preservam sua listagem existente. capabilities são as efetivas para o destino concreto atual; não mostrar ask concedido para o shell como se autorizasse automaticamente uma nova invocação. Reaplicação por edge/card precisa chamar o resolvedor novo, preservando revogação imediata (UI e migração completas ficam na F3).

#### Gate da F1

Testes sem modelo: reserva concorrente, owner inválido, preparação pendente com disconnect/shutdown, hooks antes de started, queued versus tentado no disconnect, fim idempotente, token antigo recusado, novo agente sem herança/replay, argv/env/exit do provedor falso, listagem única e resolução pelo alvo ativo. Typecheck + vitest focados na sandbox; suíte completa e commit pelo Fable. Nenhum código desta fase foi escrito antes deste contrato.

**Contrato F1 aprovado pelo Fable (2026-10-22).** Observações que valem como parte do contrato: (1) o wrapper monta `STCORE_SESSION=<invocationId>`, `STCORE_GENERATION` e `STCORE_TOKEN` só no env do filho, a partir da resposta da reserva, e herda `STCORE_PIPE` do shell; (2) o timeout ocioso de 4 s do pipe não vale para a conexão de lifecycle depois do `reserve`, mas o limite de sockets e o tamanho de frame continuam; (3) o callback `prepare` (Claude #2, index.ts) é o único lugar que mescla argv do usuário, detecta conflito (`invocation_conflict`) e escolhe o executável real; (4) a F1 não muda a UI nem migra cards; o `list` com `agent` já pode entrar.
### Contrato F3

Proposta Codex #2, 2026-10-22; só texto, implementação após aprovação. `cardId` abaixo = `data.sessionId` da PTY, não nodeId; workspace/nodeId identificam ações de layout.

**Snapshot e ações (main/renderer: Claude #2).**
- `queue(cardId): Promise<QueueSnapshot>` captura uma vez a invocação reservada/rodando ou a própria sessão legada claude/codex.
- Acrescentar `agent: { invocationId:string; generation:number; provider:'claude'|'codex'; state:'starting'|'active'|'exited'; version:string|null } | null`; no legado, invocationId é o id legado.
- Manter paused, requests e `delivery:{enabled,reason,trust?,codexVersion?}`. requests só do target concreto capturado, nunca misturar invocações.
- starting até started+SessionStart; active confirma identidade, não habilita entrega sozinho. enabled também exige pipe, ausência de pause, bootstrap/readiness e trust; reason explica o gate pendente.
- Claude trust usa binário/hash/versão da invocação e opt-in atual, nunca hook. codexVersion known/untested/unavailable é informativo e nunca bloqueia queue.
- Sem invocação: `agent:null, paused:false, requests:[], delivery:{enabled:false,reason:'Nenhum agente ativo neste terminal.'}`; sem trust/codexVersion antigos. PTY encerrada usa reason 'Sessão encerrada.'.
- Sem token/bootstrapPrompt/cwd/settings no snapshot. Renderer limpa estado ao trocar invocationId e descarta refresh ultrapassado; badge/chips/fila dependem de agent, não program do card.
- Acrescentar `expectedAgentId:string` a pauseQueue/trustClaude/cancelRequest/resolveRequest. Main exige agente atual igual ao snapshot, senão `agent_changed` e refresh; cancel/resolve também exigem row.target igual.
- Após await, trust revalida id/geração/hash antes de mudar confiança; snapshot não concede autoridade. Histórico anterior permanece no banco, sem aparecer como fila do agente novo.

**Edges por card (Codex #2; integração main/UI: Claude #2).**
- IPC preservado: edgeStatus(workspaceId), authorizeEdge(workspaceId,edgeId,selection), revokeEdge(workspaceId,edgeId); resolver layout nodeId → cardId → identidade concreta atual.
- EdgeStatus mantém granted/allowed/problem e acrescenta `binding:{originId:string;targetId:string}|null`; nota usa nodeId, agente invocationId, sem credenciais.
- Status mostra grants reais do binding atual; agente novo não herda grant antigo. Target pwsh ocioso não permite ask; shell pode continuar origem das operações próprias já autorizadas.
- Authorize captura extremos vivos e substitui/revoga binding anterior; revoke usa binding registrado mesmo após ended. Remover edge/card revoga antes de perder referência.
- Seleção em edge.data.capabilities só vira grant por chamada explícita do main a authorize no lifecycle novo (também ao trocar origem), com layout salvo/validado; salvar layout/status nunca concede.
- Main reaplica seleção lembrada quando ambos os extremos existem; sem seleção não inventa grant. Fim revoga grants da identidade encerrada; pedidos seguem targetExited, sem replay. Status sinaliza intervalo sem binding.

**Reabrir, Continuar e legado.**
- Registry retém por shell a última invocação efetivamente iniciada, inclusive após ended: `{invocationId,provider,providerId}`; providerId só se confirmado por SessionStart. Reserva falha não apaga última conversa.
- Reabrir cria pwsh e pré-digita comando lembrado, sem Enter/resume. Continuar requer último providerId confirmado e mesmo provider, acrescentando resume pelo prepare; nunca inventar UUID/reutilizar token ou geração.
- Comando/argv lembrado e persistência de providerId para reinício ficam no layout (Claude #2, sem prompt sensível); registry é memória desta execução. Sem memória, usar layout validado, nunca id antigo como identidade viva.
- Cards antigos program claude/codex continuam listados, resolvíveis e entregáveis pelos adapters/gates existentes até encerrar; fila/capabilities usam id legado. Reabrir/Continuar migra só o card escolhido para pwsh, sem migrar pedidos/grants implicitamente.

**APIs internas propostas para index.ts (Codex #2).**
```ts
type LastAgent = { invocationId:string; provider:'claude'|'codex'; providerId:string|null }
// SessionRegistry; get/activeInvocation/shellFor/invocationEligible/onRevoke permanecem.
agentForCard(cardId:string): ManagedSession | undefined // ativa ou legado; undefined ocioso/encerrado
lastAgent(cardId:string): LastAgent | undefined // cópia sem credenciais, retida após ended
requireAgent(cardId:string, expectedAgentId:string): ManagedSession // atual/ativo, senão agent_changed
// Dispatcher; requests/trust/binários e montagem de QueueSnapshot continuam no main.
pauseCard(cardId:string, expectedAgentId:string, paused:boolean): void
// Retorno de edgeCapabilities; EdgeStatus ganha binding.
status(workspaceId:string): Record<string, EdgeStatus>
authorize(workspaceId:string, edgeId:string, selection:Capability[]): Capability[]
revoke(workspaceId:string, edgeId:string): void
```

Adapters recebem invocationId; index usa shellFor para achar PTY e revalida invocação/geração antes de inspect/write/queue. shellFor não autoriza entrega em shell ocioso; Codex não tem fallback de queue para escrita na PTY.

**Contrato F3 aprovado pelo Fable (2026-10-22).** Observações: (1) `queue(cardId)` com `agent:null` e razão "Nenhum agente ativo neste terminal." é o estado normal de um card pwsh ocioso e não deve aparecer como erro na UI; (2) `expectedAgentId` em pause/trust/cancel/resolve é obrigatório no IPC e no CLI (`stcore pause|resume|cancel`) com o mesmo erro `agent_changed`; (3) a migração de um card legado acontece só por Reabrir/Continuar escolhidos pelo usuário, nunca em lote; (4) Codex implementa registry/dispatcher/capabilities com `binding`; Claude #2 implementa `queue`, ações, UI e layout depois do (d).
