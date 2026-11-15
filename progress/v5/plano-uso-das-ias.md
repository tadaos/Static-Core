# Plano: componente "Uso das IAs" (FINAL, 2026-11-15)

Pedido do usuário: implementar o componente prototipado em `design/Uso das IAs · componente do Orquestra.html`.
Pareceres em `parecer-uso-das-ias-opus.md` e `parecer-uso-das-ias-codex.md`. Referência de como o Maestri faz:
`~/.maestri/usage/providers/` (`AGENTS.md`, `claude.json`, `codex.json`, `antigravity.json`).

## Decisões

Do usuário (2026-11-15):

1. **Barras "últimos 7 dias" = subida diária** do percentual semanal observado.
2. **CLIs sem fonte ficam de fora** (opencode, aider, Gemini CLI): nem chip, nem seção. Entram quando houver fonte.
3. **Quais agentes aparecem é configurável**, e acrescentar uma CLI nova tem de ser barato.

Do Fable, sobre os pareceres (o usuário pode reverter):

4. **Leitores fixos num registro**, um arquivo por provider, mais uma preferência ligado/desligado por provider.
   Uma CLI nova é um arquivo de leitor e uma linha no registro. Formato declarativo externo como o do Maestri não
   entra agora.
5. **Providers iniciais: `claude`, `codex`, `antigravity`** (`agy`, que tem fonte e ocupa o lugar do "Gemini" do
   protótipo). Claude e Codex ligados por padrão; só aparece o que for detectado. **Antigravity desligado por
   padrão desde a U1**: `agy -p /usage --output-format json` rodado à mão tratou `/usage` como prompt e chamou o
   modelo (~9 mil tokens). Só liga depois de um aceite real que mostre a leitura sem chamada de modelo.
6. **Nunca ler transcript, rollout ou arquivo de credencial.** Só a resposta da própria CLI.
7. **Histórico é o observado pelo staticCore**, rotulado assim. Dia sem amostra fica vazio e tracejado, nunca zero.
   Sem custo em dinheiro: modo API mostra "API, sem limite de plano".
8. **Estado compartilhado entre instâncias** (stable e dev): cache, trava e amostras num só lugar,
   `%APPDATA%/staticCore/shared/usage/`, fora do userData de cada instância.
9. **`usage` é capacidade declarada e concedida** como as outras; vale para o método e para o evento.
10. **WSL fica fora.**

## Fatos verificados nesta máquina (Claude Code 2.1.322, Codex 0.167.1)

- Claude: `claude -p --input-format stream-json --output-format stream-json --verbose --no-session-persistence
  --setting-sources "" --strict-mcp-config --disable-slash-commands`, stdin
  `{"type":"control_request","request_id":"<id>","request":{"subtype":"get_usage","skip_behaviors":true}}`,
  esperar `control_response` com o mesmo id. ~0,9 s. A resposta chega antes de qualquer outro evento.
  **`--bare` não serve**: não lê o login OAuth e devolve `rate_limits_available:false`.
  Campos em `/response/response`: `subscription_type`, `rate_limits_available`,
  `rate_limits.five_hour|seven_day.{utilization,resets_at}`, `rate_limits.model_scoped[]`
  (`display_name`, `utilization`, `resets_at`).
- Codex: `codex app-server --stdio`, uma mensagem JSON por linha: `{"id":1,"method":"initialize","params":
  {"clientInfo":{"name":"staticcore","title":"staticCore","version":"1"}}}` → esperar id 1 →
  `{"method":"initialized"}` → `{"id":2,"method":"account/rateLimits/read","params":
  {"excludeResetCreditDetails":true}}` → esperar id 2. ~1,5 s. Com `CODEX_SQLITE_HOME` numa pasta própria.
  Campos em `/result`: `ordinaryUsageAllowed`, `rateLimits.{planType,primary,secondary}` com
  `usedPercent`, `windowDurationMins`, `resetsAt` (epoch em segundos).
- Antigravity: `agy -p /usage --output-format json`; `/status == "SUCCESS"`, `/command/data/groups[]` com
  `name` e `buckets[]` (`id`, `remaining_fraction`, `reset_time` ISO, `window`). Não rodado à mão por nós; o
  `.status.json` do Maestri mostra que funciona aqui. Timeout do Maestri: 90 s.
- O `codex` do PATH é `codex.cmd`; o executável real está em
  `%APPDATA%/npm/node_modules/@openai/codex/node_modules/@openai/codex-win32-x64/vendor/x86_64-pc-windows-msvc/bin/codex.exe`.

## Modelo de dados (o que sai do main)

```
UsageState { providers: UsageProvider[], scannedAt }
UsageProvider {
  id, name, state: 'ready'|'stale'|'unavailable'|'not_signed_in'|'error'|'reading',
  version?: string, plan?: string, limitsApply: boolean,
  windows: [{ id, kind: 'session'|'weekly'|'extra', label?: string, usedPercent, resetsAt: ISO|null, durationSeconds|null }],
  sampledAt: ISO|null, error?: código fechado
}
```

Janelas vêm da fonte, sem fixar 5 h/semana; `extra` usa o nome que a fonte deu. Nenhum caminho, conta, e-mail ou
saída bruta sai do main. Provider não detectado ou desligado não aparece na lista.

## Tasks

Implementa: Opus stCore. Revisa: Codex stCore (U1, U2, U3 e U5; U4 é UI, só gate). Gate e commit: Fable.
Só Edit/Write em `.ts`. O Codex não sai do sandbox para rodar testes que sobem processo.

### U1. Leitores e serviço (`src/main/usage/`)

1. `exe.ts`: resolve o executável real por nome (`.exe`/`.com`) no PATH do processo e nas pastas usuais
   (`~/.local/bin`, `.bun/bin`, `.volta/bin`, `.cargo/bin`, `%LOCALAPPDATA%/Programs/OpenAI/Codex/bin`,
   `%LOCALAPPDATA%/agy/bin`, `%APPDATA%/npm` e, para o Codex, o `.exe` dentro do pacote npm). Nunca `.cmd`,
   `.bat`, `.ps1`. Guarda caminho + mtime; `--version` só quando o mtime muda.
2. `run.ts`: processo sem shell, argumentos fixos, cwd numa pasta temporária vazia apagada no fim, ambiente
   mínimo (lista de permitidos como a do Maestri; nenhuma `STCORE_*`, `MAESTRI_*`, `CLAUDE*`, `CODEX_*`,
   `ELECTRON_RUN_AS_NODE`, `NODE_OPTIONS`), stderr descartado, teto de stdout (1 MiB), timeout total e
   encerramento da árvore (`taskkill /T /F`). Dois modos: troca de mensagens por linha e documento único.
3. `providers/{claude,codex,antigravity}.ts`: comando, passos e mapeamento estrito para `UsageProvider`, com
   os comandos da seção de fatos. Resposta fora do formato → `error` com código, nunca número inventado.
   `registry.ts` lista os providers.
4. `service.ts`: uma leitura em voo por provider; no máximo duas ao mesmo tempo; mínimo de 60 s entre leituras
   do mesmo provider (também no pedido manual); intervalo 300 s (600 no antigravity) com jitter; backoff até
   30 min; falha de login não repete sozinha. Só lê enquanto houver interessado (`retain`/`release`); sem
   interessado, nenhum processo. Falha mantém o último valor como `stale` com o horário.
5. `shared.ts`: cache em `%APPDATA%/staticCore/shared/usage/state.json` com escrita atômica e versão de formato;
   trava por provider com dono (pid + instância) e prazo; quem vai ler consulta o cache antes e usa o que tiver
   menos de 60 s. Cache de formato desconhecido é ignorado.
6. Testes com fixtures das três respostas reais (em `src/main/fixtures/usage/`), mais: timeout, saída grande,
   JSON inválido, não logado, `rate_limits_available:false`, executável ausente, duas instâncias disputando a
   trava, cooldown. Os testes não sobem CLI real: o executor é injetado.
7. Fora desta task: ponte de componentes, UI, histórico.

### U2. Contrato e ponte

1. `packages/protocol/components.ts`: `requests.usage: true` no manifesto, capacidade `usage`, método
   `usage.get`, método `usage.refresh` (respeita o cooldown; devolve o estado atual), evento `usage`, esquemas
   de `UsageState`.
2. `src/main/components/{api,router,protocol}.ts` e `packages/sdk/staticcore.d.ts`:
   `staticcore.usage.get()`, `.refresh()`, `on('usage', …)`. Sem concessão: `component_permission_denied` no
   método e nenhum evento; revogar corta a publicação.
3. UI de concessões mostra a capacidade com texto claro ("ver plano e uso das suas CLIs de IA").
4. Contrato: seção nova em `contratos/6.4-componentes.md`.

### U3. Ciclo de vida, visibilidade e preferência

1. `wiring`: um serviço por app; cada instância de componente com a capacidade concedida e **visível segundo o
   host** (viewport do canvas, workspace ativo, janela visível) faz `retain`; sair de vista, fechar, revogar ou
   trocar de workspace faz `release`. `ComponentCard.tsx` já tem `useVisible`.
2. Prévia do Estúdio: `usage.get` devolve o cache; não dispara leitura sozinha (só o botão).
3. Preferência por provider (ligado/desligado) guardada no main e editável em Configurações; desligado não é
   detectado nem lido.

### U4. Componente de fábrica `components/usage`

1. Aparência e comportamento do protótipo: cabeçalho com estado e botão varrer, linha de varredura com chips só
   dos providers do registro ligados, seções em grade (mínimo 270 px), anéis com contagem, limiares 60/85 e
   aviso "perto do limite", container queries, reduced-motion, `role="img"` e `aria-label` nos anéis.
2. Tema pelo SDK (`/__sdk/theme.css`), sem fontes externas, sem o script injetado no HTML, sem `postMessage`
   próprio.
3. Estados: varrendo, detectadas, nenhuma encontrada, sem permissão, indisponível, não logado, API sem limite
   de plano, desatualizado (com horário), erro de leitura.
4. Contagem regressiva do reset no cliente a partir de `resetsAt`; "atualizado há Ns" a partir de `sampledAt`.
5. Sem os dois gráficos de histórico nesta task (o lugar fica reservado, sem dados falsos).
6. Smoke: card abre com serviço falso, mostra dois providers, um anel muda com o evento.

### U5. Histórico

1. Amostra por leitura bem-sucedida em `shared/usage/samples.json` (por provider e janela: `at`, `usedPercent`,
   `resetsAt`), retenção de 8 dias, escrita atômica sob a mesma trava.
2. Série da sessão: amostras da janela curta atual; corta quando `resetsAt` muda; lacuna quebra o traço.
3. Barras: por dia local, soma das subidas do percentual da janela semanal entre amostras consecutivas; queda
   (reset) recomeça a contagem; dia sem amostra = ausente; dia com cobertura parcial marcado.
4. Contrato: `usage.history` (ou campos no `UsageState`, a decidir na task) sob a mesma capacidade.
5. Componente: sparkline e barras do protótipo; primeiro dia com "coletando desde HH:MM" e barras tracejadas.
6. Aceite real: stable e dev abertas juntas, uma só leitura por provider por intervalo, log sem hook durante a
   leitura do Claude.
