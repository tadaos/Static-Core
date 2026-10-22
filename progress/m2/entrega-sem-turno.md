# L4.1 — entrega sem turno humano

## Codex — investigação e proposta (Codex #2, 2026-10-22)

Estado: proposta para aprovação do Fable; nenhum código de produção alterado e nenhuma sessão de modelo aberta nesta investigação.

### Causa no código atual

`src/main/index.ts` chama `prepareCodexLaunch` com `bootstrap: false`. Em `dispatcher.ts`, SessionStart autentica e vincula o providerId, mas só libera `bootstrapped` imediatamente para Claude. Para Codex, UserPromptSubmit guarda o turn_id e Stop do mesmo turno libera a fila. `runPump` e `createCodexDelivery` exigem bootstrapped. Sem prompt automático, o primeiro turno acaba sendo o do usuário: o estado `awaiting_human_turn` descreve esse bloqueio real.

### Evidência e limites

Nesta investigação, `codex --version` retornou **0.163.0**; `codex queue --help` descreve queue para sessão existente, com `--thread` UUID ou nome exato. Ambos são comandos de inspeção; nenhum iniciou sessão. Houve aviso de aliases/home no ambiente restrito, sem impedir esses resultados.

Evidência empírica anterior, na mesma versão, em [T6](../m0/t6-hooks-codex.md), seção “Payload real e resposta neutra”: a TUI já estava aberta e idle; SessionStart só apareceu ao enviar o primeiro prompt, às 23:17:36.156 UTC, seguido por UserPromptSubmit às 23:17:36.673 e Stop às 23:17:39.890. O timestamp do rollout era anterior, 20:17:13 no horário local. Isso mostra identidade/timestamp de sessão anterior ao turno, **não prova o instante em que o arquivo foi fisicamente criado nem que queue já conseguiria resolver o UUID**. O staticCore não recebe esse UUID antes do hook naquela amostra.

[T6a](../m0/t6a-codex-queue.md) comprovou queue idle/busy após o primeiro turno e persistência offline para thread já existente. Não testou queue no intervalo SessionStart → primeiro UserPromptSubmit. Portanto não há evidência suficiente para declarar esse intervalo suportado. Só liberar no SessionStart não resolve o caso observado, porque o próprio evento é lazy.

[T7](../m0/t7-stcore-prototype-codex.md), seções “Execução inicial real” e “Bootstrap real após o primeiro restart”, comprovou um primeiro prompt por argv, sem paste e sem ler rollout para descobrir UUID, com hooks autenticados e posterior round-trip por queue. É evidência do caminho, não validação do pacote atual.

A [documentação oficial de hooks](https://learn.chatgpt.com/docs/hooks) descreve SessionStart/source e avisa que o formato do transcript não é interface estável. Não estabelece a disponibilidade de queue antes do primeiro turno. Não usar arquivo interno, SQLite ou varredura de sessões como fonte de identidade em produção.

### Proposta preferida para aprovação

Reativar o bootstrap já existente para **sessões Codex novas**: `prepareCodexLaunch({ bootstrap: true, ... })`, preservando `bootstrapPrompt` no ManagedSession antes do spawn. O prompt atual contém nonce aleatório e pede somente OK, sem ferramentas. SessionStart vincula a identidade; somente UserPromptSubmit com prompt exato e Stop do mesmo turn_id liberam a fila. A confirmação dos pedidos continua sendo o envelope integral em UserPromptSubmit; exit 0 de queue continua significando apenas tentativa persistida, nunca submitted/replied.

Não basta mudar false para true e descartar o retorno: sem guardar bootstrapPrompt, qualquer turno poderia liberar o gate. Não exigir a resposta textual OK como ack de pedido; o gate é a correlação do turno. Preservar pause, human_control, geração, falha fechada por troca de providerId e ausência de replay de unknown.

Custo: um turno de modelo por sessão nova, incluindo o contexto/primer/role carregado, não apenas os tokens de OK. Latência: inicialização e conclusão desse turno antes da primeira entrega. Riscos: modelo pode ignorar a instrução de não usar ferramentas; login/trust/erro de rede/hook bloqueado continuam segurando a fila. Não renovar trust automaticamente nem tentar bootstrap repetidamente após falha ambígua.

Resume requer decisão separada: o helper hoje suprime bootstrap quando há resume. Não declarar o problema resolvido para “Continuar conversa” por esse patch. Investigar SessionStart no resume autorizado; se também for lazy, propor prompt inicial de bootstrap compatível com `codex resume --help`, em vez de liberar por UUID pré-vinculado sem confirmação.

Alternativa sem turno extra: liberar no SessionStart, **somente depois de comprovar** que ele chega antes de input humano e queue consome nesse ponto. Na evidência atual ela não cobre startup novo. Trocar a TUI por app-server ampliaria o escopo; não proposto para L4.1.

### Validação real que depende do usuário

Não executada. Para uma sessão descartável do usuário, o comando mínimo de bootstrap é:

```powershell
codex --sandbox read-only 'staticCore session bootstrap L4_1_USER_PROBE. Reply only OK. Do not call tools.'
```

Esse comando **consome um turno** e sozinho verifica apenas argv; não verifica hooks do staticCore. Para testar o pacote, após aprovação/implementação, abrir um card Codex novo com os hooks atuais, não digitar nada, e enviar de outro card já autorizado:

```powershell
stcore send '<nome único do card novo>' 'Responda a este pedido com stcore reply; resultado: L4_1_OK'
```

Registrar SessionStart, Submit/Stop do nonce e Submit do envelope, com IDs/horários sem tokens. Se o usuário fornecer um UUID **capturado pelo hook do novo alvo antes de qualquer turno**, o probe alternativo exato é `codex queue --thread '<UUID_DO_ALVO_DESCARTAVEL>' --message 'L4_1_PRETURN: Reply only OK. Do not call tools.'`. Esse queue também pode iniciar turno pago; nunca usar UUID desta conversa ou de sessão alheia. Caso não haja SessionStart antes do primeiro prompt, registrar ausência e não adivinhar UUID pelo rollout.

Testes de implementação propostos: gate por nonce/turn_id, hooks fora de ordem e de subagente, resume sem confirmação, primeiro pedido mantido queued até bootstrap e submitted apenas pelo envelope exato. Typecheck e suíte completa antes de entregar código.

### Codex — decisão aprovada e implementação (2026-10-22)

Fable aprovou reativar bootstrap por argv somente para sessões novas. O launch agora solicita `bootstrap: true` e guarda `bootstrapPrompt` na sessão antes do spawn. O gate existente exige esse prompt exato em UserPromptSubmit e Stop do mesmo turn_id; outros turnos não liberam. Nenhum replay adicionado. **Resume continua sem bootstrap automático e aguarda decisão separada**; não foi declarado resolvido.

Validação na sandbox: typecheck e 18/18 testes focados (`codex-launch`, `codex-delivery`, `dispatcher`), incluindo nonce diferente por sessão, hooks antes de SessionStart/fora de ordem/subagente, primeiro pedido queued até bootstrap, confirmação só pelo envelope integral e ausência de repetição. A suíte completa fica com o gate do Fable; nenhuma sessão de modelo/trust foi executada.

## Claude

### Claude — investigação (Claude #2, 2026-10-22)

Estado: causa com evidência; nenhum código de produção alterado e nenhuma sessão de modelo aberta. Fontes: leitura (somente leitura) do `workspace.sqlite` e do `runtime/` da instalação estável (`%APPDATA%\staticCore\stable`), `claude --version`, datas dos binários em `~\.local\share\claude\versions`, e o código atual.

#### Causa: a entrega ao Claude estava desligada pela versão, antes e depois de qualquer turno

1. **O binário em uso não está entre as versões testadas.** `CLAUDE_VERSIONS = ['2.1.305']` (`claude-readiness.ts`). Hoje `claude --version` = **2.1.308**. Os binários instalados no período do uso foram:
   - 2.1.306: 21/10 01:40;
   - 2.1.307: 21/10 19:17;
   - 2.1.308: 22/10 01:34:38.
2. **O app estável não tem confiança registrada.** Não existe `claude-trust.json` em `%APPDATA%\staticCore\stable`. O opt-in da 2.1.306 do aceite do M1 foi dado em outra instância e valeria só para aquele SHA-256. Com isso, `ClaudeTrust.rules()` devolve `null` e a sessão fica `available`. Em `src/main/index.ts:189`, a fila mostra "Claude 2.1.x não está entre as versões testadas: entrega automática desligada" e o detector devolve `unknown-version`. **Nenhuma tentativa de escrita acontece, com ou sem turno humano.**
3. **O card Claude do uso foi lançado 13 s antes de uma auto-atualização.** O diretório da sessão `runtime/claude/b8478eff…` foi criado às 01:34:25; o `claude.exe` foi substituído às 01:34:38. O launcher mediu a versão e o hash da 2.1.307, e a atualização trocou o arquivo durante a sessão.
4. **O banco confirma que o Claude nunca foi alvo de um pedido entregue.** Os 4 registros de `agent_requests`:
   - 2 alvos de execuções anteriores terminaram `target_exited` e `app_restarted` sem sair de `queued`;
   - os 2 `submitted/replied` têm **origem** no card Claude (`b8478eff`) e **alvo** no card Codex (`49fef5d5`).

   A interação que o usuário viu foi o Claude pedindo ao Codex. O Claude só agiu depois de receber uma mensagem humana, como qualquer agente ocioso, e o Codex só recebeu depois do próprio turno humano (causa do lado Codex, acima).

#### O que não é a causa (lado Claude)

- **SessionStart preguiçoso:** no Claude, ele dispara na abertura (`source=startup`, M0 T5/T6). O M1 mediu "entrega ao Claude habilitada em 7 s" sem turno. `bootstrapped` do Claude vem desse evento.
- **Detector exigindo algo que só aparece depois do primeiro turno:** a tela inicial real da 2.1.306 (`fixtures/claude-2.1.306.json`, `startupIdle`) é reconhecida como pronta pelo ramo "banner + placeholder `Try "…"` com cursor em x=2". O ramo pós-turno é a linha `✻ … · done`.
- **Diálogo de confiança da pasta:** bloqueia (`trust-dialog`) até o usuário responder. Isso é uma tecla, não uma mensagem, e não explica precisar de uma mensagem.

#### Riscos que continuam depois de resolver a versão (hipóteses, não verificadas sem sessão)

- **Tela inicial num projeto real.** O ramo de startup exige o banner `Claude Code v…` na área visível e o placeholder `Try "…"`. Em projeto real, com mais blocos acima da caixa (notas de versão após atualização, avisos de MCP/hooks), o banner pode rolar para fora da área visível ou o placeholder pode mudar. O resultado seria um "não pronto" seguro até o primeiro turno, o mesmo sintoma relatado.
- **Continuar conversa (`--resume`).** A tela mostra a conversa anterior, sem banner. Se a linha `· done` não estiver visível acima da caixa, também fica não-pronto até um turno.
- **Ritmo de atualização.** Foram 3 versões em ~24 h. Como o opt-in é por SHA-256 + versão, cada auto-atualização volta a desligar a entrega, e o usuário só vê o motivo se abrir a Fila.

#### Proposta (aguarda decisão do Fable/usuário)

1. **Visibilidade (barato, sem risco).** Quando a entrega estiver desligada por versão ou por confiança, o cabeçalho do card mostra um selo "Entrega desligada" com o motivo e o botão de confiar. Hoje isso só aparece dentro da Fila.
2. **Versão.** Três caminhos; recomendo o (a):
   - **(a)** O usuário roda a suíte T3 (`scripts/t3-claude.live.test.ts`, sessão paga, via `!`) contra a 2.1.308 e confia. Se não houver falso-pronto, a 2.1.308 entra em `CLAUDE_VERSIONS`. Para conter o ritmo de atualização, as sessões do app recebem `DISABLE_AUTOUPDATER=1`; a atualização fica a cargo do `claude update` manual do usuário, seguido de uma nova T3.
   - **(b)** Fixar o binário testado (`~\.local\share\claude\versions\<testada>`) nas sessões do app. Depende de o instalador manter versões antigas, o que não é garantido.
   - **(c)** Relaxar o gate para "mesmo major.minor com fixtures offline passando". Não recomendo: a T3 achou uma mudança de tela entre patches (`◐ … /effort` na 2.1.306).
3. **Prova do startup real.** Depois do item 2, uma sonda do usuário via `!`: abrir um card Claude novo no projeto real, não digitar nada e enviar `stcore send` de outro card. Ela confirma ou derruba a hipótese da tela inicial. Se falhar, o motivo exato fica em `delivery.reason`, com os `reasons` do detector e a tela inspecionada, e ela vira fixture.

#### Decisão do Fable (2026-10-22) e implementação

- **(1) aprovado:** selo "Entrega desligada: <motivo>" logo abaixo do cabeçalho de todo card de agente ativo, lido a cada 3 s do mesmo `delivery` da Fila. Quando o motivo é versão não testada, o selo traz o mesmo "Confiar nesta versão…", com confirmação. O selo some quando a entrega liga. Card pwsh não tem selo, assim como não tem Fila.
- **(2) aprovado (a):** as sessões `claude` lançadas pelo app recebem `DISABLE_AUTOUPDATER=1`. Isso entra por `ClaudeLaunch.env`, e o filtro do launch aceita essa única variável além de `STCORE_*`. Assim, a versão e o hash medidos no launch continuam sendo os do binário em execução. **O usuário atualiza o Claude fora do app quando quiser** (`claude update` num terminal comum). A versão nova volta a mostrar o selo até ser testada ou confiada.
- Sem relaxar a checagem por major.minor.

#### Para o usuário: ligar a entrega ao Claude 2.1.308

Escolha um dos caminhos.

**Caminho simples (sem evidência).** Num card Claude ativo, o selo amarelo diz "Entrega desligada: Claude 2.1.308 não está entre as versões testadas". Clique em **Confiar nesta versão…** e confirme. A confiança vale só para este binário (SHA-256) e esta revisão do adapter, e pode ser revogada na Fila. Todas as checagens de prontidão continuam valendo. O risco é que uma mudança de tela da 2.1.308 ainda não vista pela T3 cause um "não pronto" (seguro) ou, no pior caso, um falso-pronto.

**Caminho com evidência (T3, sessão paga descartável).** No terminal do Claude #2, com o prefixo `!` (Git Bash), rode:

```bash
! DISABLE_AUTOUPDATER=1 npx vitest run --configLoader native --config scripts/vitest.live.config.ts scripts/t3-claude.live.test.ts
```

Num PowerShell comum, na raiz do repositório: `$env:DISABLE_AUTOUPDATER='1'; npx vitest run --configLoader native --config scripts/vitest.live.config.ts scripts/t3-claude.live.test.ts`.

A suíte abre uma sessão descartável em `%LOCALAPPDATA%\stcore-t3-*`, aplica as regras atuais às telas do binário instalado (`claude --version` deve dizer 2.1.308) e falha em qualquer falso-pronto. Se passar com 0 falso-pronto, confie pelo card como no caminho simples, ou peça para incluir a 2.1.308 em `CLAUDE_VERSIONS` com a evidência em `progress/m1/evidence`.
