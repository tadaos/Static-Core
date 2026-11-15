# Parecer (Opus): componente "Uso das IAs"

Concordo com o desenho em 4 partes. Pontos abaixo, por ordem de risco.

## Riscos no desenho
1. **`claude -p` carrega a config do usuário.** Mesmo em pasta vazia, lê `~/.claude/settings.json`: hooks
   (inclusive o SessionStart do staticCore), plugins e servidores MCP. Pode subir MCPs a cada poll e, se o
   ambiente herdar `STCORE_*`, se registrar como card. Exigir ambiente mínimo **sem** nenhuma `STCORE_*`/`MAESTRI_*`,
   e testar flags que desligam fontes de configuração e MCP (verificar na versão local antes de assumir o nome).
   Critério do teste: o log do staticCore não mostra hook nenhum durante um poll.
2. **Corrida com sessões reais.** `codex app-server` pode renovar o token OAuth e regravar `auth.json` enquanto
   uma sessão viva também renova. O risco é baixo com 300 s, mas pede: um processo por provedor por vez, sem
   reexecutar em falha de auth (mostrar "erro de leitura"), `CODEX_SQLITE_HOME` próprio como o Maestri faz.
3. **Várias instâncias (stable + dev).** Cada uma fazendo poll dobra o custo e a corrida do item 2. Proposta:
   cache em arquivo fora do userData (`~/.staticcore/usage-cache.json`, com `fetchedAt` por provedor e um lock
   simples por arquivo `.lock` com pid). Quem for fazer poll lê o cache antes; se tiver menos de 60 s, usa o cache.
   Assim o intervalo mínimo vale para todas as instâncias, não para cada uma.
4. **Processo.** Timeout duro (10 s) com kill da árvore (job object ou `taskkill /T`), stdout limitado (64 KiB),
   parse estrito; resolver o `.exe` uma vez e guardar com o mtime do arquivo; `--version` só quando o mtime mudar.
5. **Exposição.** O iframe recebe só o que o brief lista. Mas o plano e o percentual já dizem algo sobre a conta:
   `usage` deve ser uma capacidade declarada em `component.json` e aprovada como as outras, não liberada para
   qualquer componente. O componente de fábrica a declara.

## Histórico
- **Sparkline da sessão:** amostras do próprio staticCore (`five_hour.utilization` por poll), guardadas só na
  janela atual (cortar quando `resets_at` muda). É barato e não lê nada além do que já buscamos.
- **Barras de 7 dias:** o valor de cada dia = o quanto o % semanal subiu naquele dia, tirado das amostras
  (soma das subidas, tratando reset como recomeço). **Não** ler transcripts/rollouts para contar tokens: isso
  abre arquivos de conversa, o que vai contra "só contadores" do SPEC, e custa I/O a cada atualização.
  Guardar no máximo 8 dias, uma amostra por poll, no banco existente ou no mesmo cache.
- **Primeiro dia:** sparkline com o ponto atual e o texto "coletando desde HH:MM"; barras vazias e tracejadas
  com "histórico começa hoje". Nunca preencher com zeros, porque zero parece consumo real.

## CLIs sem fonte (gemini, opencode, aider) e modo API
- Detectar e mostrar nome + versão, sem anéis, com "uso indisponível: este CLI não informa limites".
  Não inventar números. Pode-se até deixar fora da varredura inicial; o mais honesto é aparecerem como chip cinza.
- **API/pay-as-you-go:** o Claude responde com `rate_limits_available: false`/sem assinatura. Mostrar "API, sem
  limite de plano" e nada de custo: não há fonte local confiável de valor gasto, e o custo por sessão do
  statusline/transcript é estimativa. Fica marcado como ABERTO no SPEC até existir fonte.

## Onde encaixa e tasks
- Main: `src/main/usage/` (`service.ts` com poll, cache e lock; `exe.ts` para resolver o `.exe`; um leitor por
  provedor: `claude.ts`, `codex.ts`, `antigravity.ts`), com fixtures de resposta como em `src/main/fixtures/delivery/`.
- Protocolo: `src/main/components/protocol.ts` (SDK `usage.get` + `'usage'` na lista de eventos de `on`),
  `api.ts`/`router.ts` (rota que checa a capacidade), `packages.ts` (validar `requests.usage`).
  Contrato: nova seção em `progress/v5/contratos/6.4-componentes.md`.
- Componente: `components/usage/` como `components/status/` (component.json, index.html, js, css), com
  `/__sdk/theme.css` no lugar das variáveis do protótipo e sem fontes externas.
- **4 tasks:** U1 leitores + serviço + cache/lock + testes com fixtures (revisão cruzada: processo e credencial);
  U2 capacidade/método/evento + contrato 6.4; U3 componente de fábrica (estados do SPEC, a11y, reduced-motion);
  U4 histórico persistido + aceite real com stable e dev abertas ao mesmo tempo.

## Ideia melhor (verificar antes)
- Fonte passiva para o Codex: os rollouts das sessões vivas costumam trazer `rate_limits` nos eventos
  `token_count`. Se a última linha recente servir, dá o número sem abrir processo. Mas isso é ler arquivo de
  sessão; usar só se der para ler apenas o fim do arquivo e só o campo. Senão, ficar com o app-server.
- Botão "atualizar" no card (respeitando o mínimo de 60 s) e poll só com o card visível e a janela em foco.
  Isso resolve o "a cada poucos segundos" do SPEC sem pagar processo.
