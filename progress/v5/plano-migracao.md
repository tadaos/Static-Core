# Plano: o que falta para desenvolver dentro do staticCore (FINAL, 2026-11-11)

Pedido do usuário: resolver o que atrapalharia migrar o desenvolvimento do Maestri para o staticCore. Rascunho em
`plano-migracao-rascunho.md`; pareceres em `parecer-migracao-opus.md` e `parecer-migracao-codex.md`.

## Decisões (Fable, sobre os pareceres)

1. **A aresta continua sendo a permissão inteira** (decisão do usuário, 5.34/D27). O Codex pediu uma capacidade
   explícita para `raw` e para criar terminais; não entra: recriaria o esquema que o usuário mandou remover, e o
   `ask` a um shell ligado já executa uma linha de comando. Fica documentado no help e no contrato que um card
   ligado pode mandar teclas ao outro (inclusive responder um pedido de permissão do agente).
2. **`stcore connect` fica fora.** Os dois pareceres apontam delegação de permissão (C ligado a A e B passaria a
   conceder A↔B). O usuário desenha a aresta implementador↔revisor à mão.
3. **Entrega pelo estado declarado (E) fica fora.** Cruzamento do main.log estável (05/11): sem divergência
   visível, `not_settled` some em 2 a 3 s com `done` declarado no intervalo; o ganho seria ~3 s por entrega, e os
   ids de `[7501]` (PTY) e de `[delivery]` (invocação) não pareiam. A task S passa a logar a invocação junto, para
   decidir E com o log do primeiro período de uso real.
4. **Sem script de atualização destacado.** Risco maior que o ganho (os dois pareceres). Fica o passo manual
   documentado e a cópia anterior preservada para rollback.
5. `error` declarado não vira `idle`: cai no hash, como se não houvesse relato.

## Tasks

Implementa: Opus stCore. Revisa: Codex stCore (R, S e T são backend/segurança). Gate e commit: Fable.

### R. Teclas cruas: `stcore ask <alvo> --raw '<texto com escapes>'`

1. CLI: `--raw` em `ask`; o texto vai literal no JSON (sem decodificar na CLI; `-` lê do stdin). Não cria pedido,
   não espera resposta de agente.
2. RPC `raw` no dispatcher: alvo resolvido e autorizado como em `check` (Terminal do mesmo workspace, ligado ao
   chamador, ou o próprio), vivo. Card com agente: as teclas vão ao PTY do card (é onde o agente lê).
3. Decodificação no main: `\n` → `\r`, `\r`, `\t`, `\e`, `\xHH`, `\\`; outra barra é erro. Entrada até 8 KiB,
   decodificado até 4 KiB, NUL recusado.
4. Recusas (nada é escrito): `delivery_in_flight` enquanto houver tentativa de entrega ao alvo em curso no host
   (da inspeção inicial até confirmar ou falhar), startup/prefill em curso no PTY, ou pedido ao alvo em estado
   `unknown`/parcial não resolvido; `human_control` se houve digitação humana no card nos últimos 2 s. A checagem
   e o write ficam no mesmo trecho síncrono (sem await entre eles), com vínculo e geração revalidados.
5. Escrita por `terminals.write` (não conta como digitação humana). Se há pedido confirmado em voo para o alvo, a
   intervenção fica registrada no pedido (campo ou log `[raw]` com origem, alvo, bytes, requestId) e aparece no
   `status`.
6. Resposta: a tela do alvo (formato do `check`) 500 ms depois do write.
7. Help, skill e primer: `/clear`, `/compact`, `/new` do Codex (com o Enter extra), `\x03`; e a frase da decisão 1.
8. Testes: decodificação; cada recusa; corrida raw × entrega (o raw pedido durante uma tentativa é recusado e a
   entrega termina intacta); raw a shell (`\x03` interrompe um comando).

### S. D70: rótulo de estado pelo que o agente declarou

1. `terminals.ts`: o relato é apagado (e emitido como `clear`) quando o shell desenha o prompt (OSC 633;A: o
   programa que relatou saiu). Um relato nunca sobrevive à volta ao prompt.
2. O main guarda com o relato a invocação ativa no momento em que chegou; `targetVisibility` só usa relato da
   invocação ativa atual. `[7501]` no log passa a trazer o id da invocação.
3. Rótulo com relato válido: idle/done → `idle`; working → `working`; blocked → `waiting` com
   permission → `user_permission`, question → `user_choice`, auth → `user_auth` (novo); error ou sem relato →
   hash, como hoje.
4. Menu/escolha visto na tela (`observer.waiting`) vale por cima de um `idle` declarado.
5. Só o rótulo (`list`, `status`, `send`, card). A entrega não lê o relato.
6. Testes: Codex parado com rodapé que muda → `idle`; relato de invocação anterior ignorado; volta ao prompt
   limpa; blocked por kind.

### T. `stcore terminal create --preset <nome> [--name "Nome"]`

1. Extrair de `wiring/ipc-terminals.ts` (`terminal:create`) uma função do main (launch, `creating`, nome único,
   `saveLayout`, `links.componentCards`, `launchStartup`) usada pelo IPC e pelo dispatcher, sem mudar o IPC.
2. RPC `terminal.create`: só preset existente (`loadPresets`), cwd efetivo do workspace, sem env, comando ou cwd
   vindos do chamador; credencial própria da sessão nova; card ao lado do card do chamador e aresta só entre os
   dois (nenhuma aresta herdada). Limite de 12 PTYs como hoje. Startup com Enter; se o startup falhar depois de o
   card existir, a resposta diz (`startup`), e o card fica.
3. Resposta: nome atribuído, nodeId, sessionId, startup. Sem repetição automática.
4. Evento genérico `canvas:card` (`{workspaceId, added:{node, edges}} | {removed}`), com `note:card` mantido como
   alias; o renderer monta o Terminal com o `sessionId` já vivo (só attach, como Reabrir) e o `reconcile` protege
   nó e aresta novos de um `layout:save` atrasado.
5. Help, skill e primer.
6. Testes: preset inexistente; limite de PTYs; nome repetido ganha `#N`; save atrasado do renderer não apaga o
   card nem a aresta; `ask` do criador ao card novo funciona.

### U. Atualizar o app estável

1. Verificar na prática que `stable` e `dev` abrem ao mesmo tempo, cada uma com seus cards e seu `stcore`
   (relatar o que foi observado).
2. `installStable` deixa de apagar `.old` no fim (já é apagada no início da instalação seguinte): a versão
   anterior fica para rollback manual. Mensagem final diz onde ela está.
3. README: desenvolver dentro do staticCore (agentes na estável, teste na dev; atualizar = fechar o app,
   `npm run pack`, `npm run install:stable`, abrir, auto-resume; voltar atrás = renomear `.old`).

### F. Fechamento

Smoke: `ask --raw '\x03'` interrompe um comando num shell ligado e é recusado durante entrega; `terminal create`
+ `ask` ao card criado; rótulo pelo relato com agente falso que emite OSC 7501 (idle com tela mudando; limpa ao
voltar ao prompt). Contrato §6.1/§6.2, README, PROGRESS, pacote.

## Ordem

R → S → T → U → F. Uma task por vez, `/clear` nos agentes entre tasks.

## Fora deste plano

`stcore connect`; entrega pelo estado declarado (decidir com o log do uso real); atualização por script; `check`
com histórico; resposta do `ask` pela mensagem do hook Stop (usuário adiou em 2026-11-11).
