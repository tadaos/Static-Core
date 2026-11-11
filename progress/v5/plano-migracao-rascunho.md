# Plano: o que falta para desenvolver dentro do staticCore (RASCUNHO, 2026-11-11)

Pedido do usuário: resolver o que atrapalharia migrar o desenvolvimento do Maestri para o staticCore. Hoje o trio
(coordenador + implementador + revisor) roda no Maestri; a lista abaixo é o que o coordenador usa lá e não tem aqui,
mais o que confunde ou quebra numa sessão longa.

Regra de fundo (2026-10-29): seguir o Maestri à letra onde ele já resolve.

## Levantamento (código de 1e0eebf)

- `stcore` não manda teclas cruas. O coordenador usa `maestri ask X --raw '/clear\n'`, `'/compact\n'`, `'\x03'`
  (maestri-observado-2026-11-05.md §1.4: `POST /raw {raw,to}`, escapes decodificadas no app, 1 byte lido sem Enter,
  a tela volta em ~0,5 s).
- `stcore` não cria terminais nem arestas. Só `note create` cria card (session-services.ts `note.create`,
  `store.createNote`: à esquerda do card do chamador, já ligado). O Maestri tem `/team/recruit` e `/connect`.
- D70: `stcore list` mostra Codex parado como `working`. O rótulo vem de `targetVisibility` (agent-queue.ts:27):
  `settled()` pelo hash da tela. Desde o 5.69 o main guarda o estado declarado por OSC 7501 (`Inspection.reported`).
  O main.log da instância estável (até 2026-11-10) tem 179 linhas `[7501]`: Claude Code e Codex declaram
  idle/working/done em uso real.
- A entrega ainda decide pela tela (fase 2 do plano-estado-declarado-2026-11-05.md não feita). No mesmo log:
  16 `not_settled` e 18 `human_control` em `deliveryReason`.
- Atualizar o app: `install:stable` recusa com `staticCore.exe` aberto. Fechar derruba os PTYs; o auto-resume do
  boot reabre os cards. As instâncias `stable` (pacote) e `dev` (`npm run dev`) têm userData e pipe próprios
  (wiring/environment.ts) e o lock de instância única vem depois de `configureInstance` (index.ts:28-30).

## Tasks propostas

### R. Teclas cruas: `stcore ask <alvo> --raw '<texto com escapes>'`

1. CLI: `--raw` em `ask` (como no Maestri); o texto vai literal no JSON, sem decodificar na CLI.
2. RPC `raw` no dispatcher: alvo resolvido como em `check` (terminal do mesmo workspace, ligado ao chamador, ou o
   próprio), vivo. Escapes decodificadas no main: `\n` (vira `\r`, Enter), `\r`, `\t`, `\e`, `\xHH`, `\\`. Qualquer
   outra barra é erro. Até 4 KiB depois de decodificar; NUL recusado.
3. Escrita por `terminals.write` (do supervisor: não conta como digitação humana), fora da fila de pedidos.
4. Recusa com `delivery_in_flight` enquanto uma entrega ao mesmo alvo está entre o primeiro write e a confirmação do
   Enter (um `\x03` no meio de uma colagem estraga o pedido).
5. Resposta: a tela (como `check`) depois de 500 ms.
6. Help, skill e primer: exemplos `/clear`, `/compact`, `/new` do Codex, `\x03`.

### T. Montar o time pela CLI: `stcore terminal create` e `stcore connect`

1. `stcore terminal create --preset <nome> [--name "Nome"]`: cria um card Terminal ao lado do card do chamador, já
   ligado a ele, e roda o startup do preset com Enter (mesmo caminho de `terminal:create` + `launchStartup`).
   Responde o nome atribuído (nomes únicos N1). Limite de 12 PTYs e erros do preset como hoje.
2. `stcore connect "<A>" "<B>"`: cria a aresta entre dois Terminais. Permitido só quando o chamador já está ligado
   aos dois (ou é um deles). Nunca liga Portal, componente ou nota por este comando: a aresta é a permissão inteira
   (5.34) e um Portal carrega a identidade web do usuário.
3. Sem `close`/`dismiss`: fechar card continua sendo do usuário.
4. O renderer aprende o card e a aresta novos pelo mesmo aviso que `note create` usa.

### S. D70: rótulo de estado pelo que o agente declarou

1. `targetVisibility`: com `reported` não nulo da geração atual, o rótulo vem dele (idle/done → `idle`,
   working → `working`, blocked → `waiting` com o kind, error → `idle`). Sem relato: hash, como hoje.
2. Menu/escolha detectado pela tela (`observer.waiting`) continua valendo por cima de um `idle` declarado.
3. Só o rótulo (`list`, `status`, card). A entrega não muda nesta task.

### E. Entrega pelo estado declarado (fase 2 do plano de 2026-11-05)

1. Primeiro passo, sem código: cruzar no main.log cada `not_settled`/`[delivery]` com o `[7501]` vizinho. Só segue
   se o declarado concordar com o que a tela decidiu, ou explicar a divergência a favor do declarado.
2. Com relato da geração atual: idle/done entrega, working enfileira, blocked vira motivo explícito
   (`user_permission`/`user_choice`); o fim da resposta do `ask` é a volta a idle/done (com o texto lido da tela,
   como hoje). Sem relato: tudo como hoje (hash + adapters).
3. As checagens de composer antes do Enter (`paste_not_shown`, `enter_not_confirmed`) ficam.

### U. Atualizar o app estável de dentro dele

1. Verificar (sem código) que `stable` e `dev` abrem ao mesmo tempo, cada uma com seus cards e seu `stcore`.
2. `npm run update:stable`: processo destacado (fora da árvore do PTY) que pede ao app estável para encerrar,
   espera o exe sair, roda `installStable` e reabre o app; o auto-resume devolve os cards. Recusa se o pacote em
   `release/win-unpacked` não existir. Log em arquivo, porque quem chamou morre no meio.
3. README: fluxo de desenvolvimento dentro do staticCore (agentes na estável, teste na dev, atualização por U.2).

### F. Fechamento

Smoke (raw num shell: `\x03` interrompe um comando; `terminal create` + `connect` + `ask` entre os dois; rótulo
por estado declarado com agente falso que emite OSC 7501), contrato, README, PROGRESS, pacote.

## Ordem sugerida

R → S → T → U → E → F. R e S são pequenas e destravam o coordenador; E é a de maior risco e fica por último, com o
aceite real do usuário entre U e E.

## Perguntas aos pareceres

1. R.4: a recusa `delivery_in_flight` basta, ou o raw deveria entrar na fila do alvo?
2. T.2: a regra "chamador já ligado aos dois" é suficiente contra escalada de permissão?
3. S.1: `error` → `idle` está certo? E relato velho de um agente que morreu sem `clear`?
4. E: vale fazer agora, ou só S e deixar E para depois do primeiro período de uso real dentro do staticCore?
5. U.2: riscos de encerrar o app por comando de um agente hospedado nele.
6. O que falta nesta lista para o fluxo coordenador + implementador + revisor rodar no staticCore?
