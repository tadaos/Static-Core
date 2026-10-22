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
