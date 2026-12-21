# staticRelay: o que mudou de v0.2.0 a v0.18.0, e o que isso dá ao staticCore

Lido em 2026-12-19 no repositório `C:\Users\tadao\Organirz\notWork\staticHarness` (tags `v0.2.0` e `v0.18.0`, HEAD `a251123`), sem alterar nada lá. Fontes: `README.md`, `TASKS.md` (seções 9 a 24 e "Pendências do staticCore", linhas 2280 a 2373), `AGENTS.md`, `git log v0.2.0..v0.18.0`, `src/protocol.ts`, `src/types.ts`, `src/cli.ts`, `src/server.ts`, `src/engine.ts`, `src/bridge.ts`, `src/store.ts` e os adaptadores. As referências `arquivo:linha` sem prefixo são do staticRelay em v0.18.0.

Estado do staticCore no momento da leitura: a cópia de trabalho já aponta `staticrelay: github:tadaos/staticrelay#v0.18.0` no `package.json`, e `node_modules/staticrelay` está em 0.18.0. Os arquivos do card de agente ainda não estão no git (`src/main/wiring/engine.ts`, `src/renderer/engine/`, `src/renderer/cards/AgentCard.tsx`, `progress/v5/contratos/6.7-agente.md`). Rodei `npx tsc --noEmit` no staticCore (só leitura): são 11 erros, todos nos arquivos do motor, listados em 1.2.

## 1. Quebras para o cliente escrito contra a 0.2.0

### 1.1 O que não muda no fio

- **Comando de subida.** `serve [config] [--dir] [--port] [--token-stdin]` continua aceito como está (`src/cli.ts:72-89`). Entraram só flags novas: `--secret-requests` e `--remote-port` (`src/cli.ts:251-253`), e `autoContinue` e `remote` no config (`src/cli.ts:286`, `:353-356`). O `engine.ts` do staticCore não precisa mudar a linha de comando.
- **Aviso de porta.** Continua `{"listening":<porta>}` (`src/cli.ts:381`). Só com a porta remota ligada vira `{"listening":N,"remotePort":M}`, e aí a regex de `src/main/wiring/engine.ts:38` (`/\{"listening":(\d+)\}/`) não casa mais. Enquanto não houver porta remota, nada muda.
- **Token pelo stdin e fim pelo stdin fechado.** Iguais (`src/cli.ts:268`, `:387`).
- **Pasta de dados.** Continua `<dir>/.relay/state.db` e `<dir>/.relay/server.json`. O arquivo de estado da 0.2.0 (sem tabela `meta`) é aberto como versão 1 e carimbado (README "Versão do esquema"). `MIGRATIONS` está vazio (`src/store.ts:60-63`), então nenhuma migração remodela registros e o cursor do cliente continua válido. Novidades dentro de `.relay`: `attachments/`, `secrets/`, `wt/` (worktrees). Voltar a um motor mais velho depois de abrir com a 0.18 perde campos novos (o `contextFrom`, por exemplo).
- **Autenticação local.** `auth { token }` continua a primeira chamada, e a resposta continua tendo `ok: true`. `AuthParams` virou união (`src/protocol.ts:392-395`), cuja primeira forma é a de hoje. Pareamento e credenciais de aparelhos só existem na porta remota, desligada por padrão.
- **Versão do protocolo.** `PROTOCOL_VERSION = 1` (`src/protocol.ts:47`). Um cliente que não manda `protocol` entra (é o caso do staticCore). Não houve nenhuma mudança que subisse o número: tudo que entrou foi acréscimo.
- **Quadros.** `{ id, method, params }`, `{ id, result }`, `{ id, error }` e `{ stream: "events", item }` iguais. `subscribe { afterSequence }` igual, com o mesmo `mode: 'snapshot' | 'events'` (`src/protocol.ts:438-441`).

### 1.2 Erros de tipo (saída do `tsc --noEmit` no staticCore)

| Onde no staticCore | Causa no staticRelay | O que fazer |
|---|---|---|
| `src/renderer/engine/client.ts:101` e `:104` | `ServerFrame` ganhou `DeltaFrame` (`src/protocol.ts:551-556`, `{ stream: 'deltas', item: TextDelta }`). `'stream' in frame` não estreita mais para o quadro de eventos, e `frame.item.event` não existe em `TextDelta`. | Testar `frame.stream === 'events'`. Sem `deltas: true` no `subscribe`, nada muda em tempo de execução. |
| `src/renderer/engine/model.ts:58` (`Desired`) | `AgentDefinition` ganhou `workspace?: AgentWorkspace` (`src/protocol.ts:123`, `src/types.ts:621`). O `Desired` do staticCore soma `workspace?: string` (o id do projeto do canvas), e a interseção vira impossível. | Renomear o campo do staticCore (por exemplo `canvas`) ou usar `Omit<AgentDefinition, 'workspace'>`. Importante: `syncCommands` já tira `workspace` antes de mandar `agent.add`. Se um dia mandasse, o motor leria o id do canvas como projeto cadastrado e recusaria. |
| `src/renderer/engine/model.ts:120` (`conversation()`) | `ItemEvent` (`src/types.ts:1122-1124`, a partir de `AdapterEvent`, `:144-167`) ganhou `reasoning`, `plan`, `notice` e `message`. O ramo `else if (event.isError)` supõe que o resto é `tool_result`. | Testar `event.type === 'tool_result'`. Em tempo de execução, hoje raciocínio, plano, avisos e mensagens de `steer` somem calados. O plano do Codex em modo de plano é a própria resposta do turno: precisa aparecer. |
| `src/renderer/engine/model.ts:140` (`requestSummary`) e `src/renderer/cards/AgentCard.tsx:137-139` | `RequestRecord` ganhou `kind: 'secret'` com `label`, `reason`, `provided` (`src/types.ts:1115`). | Tratar `secret` à parte. Em tempo de execução só aparece com `--secret-requests` ou um estado antigo que o tinha ligado, mas o card quebra ao renderizar se aparecer (chama `request.questions.every`). |
| `src/renderer/engine/model.test.ts:80` e `:165` | `Snapshot` exige `conversations`, `tasks`, `schedules`, `models` (`src/types.ts:1240-1251`). `projects`, `worktrees`, `checkpoints` são opcionais. | Completar os objetos de teste. |

### 1.3 Quebras de comportamento (compilam, mas fazem a coisa errada)

1. **Filhos de `delegate` são mortos pelo sync.** Desde a 0.10.0 um agente cria filhos (`AgentRecord.parent`, `src/types.ts:938`). `syncCommands` manda `agent.remove` para todo agente fora de `desired`, então o filho e a tarefa dele morrem na rodada seguinte. E como o motor acrescenta o filho aos `peers` de um pai com lista, o `agent.setPeers` seguinte tira o filho e o pai deixa de alcançá-lo. Ignorar agentes com `parent` na remoção e comparar pares sem os filhos (TASKS.md:2330-2331).
2. **Pedidos dos filhos ficam invisíveis.** Aprovações e perguntas de um filho vão ao host com `request.agent` igual ao nome do filho. `attend()` em `client.ts` só notifica e marca pedidos cujo agente tem card, e `conversation()` só lista os do próprio agente. Um filho que pede aprovação fica parado sem ninguém ver. É preciso subir pela cadeia de `parent` até o card.
3. **Mensagem `cancelled`.** `MessageRecord.status` ganhou `cancelled` (`src/types.ts:958`). Hoje cai no ramo genérico e aparece como mensagem entregue.
4. **Tipos de mensagem novos.** `MessageKind` (`src/types.ts:677`) ganhou `task`, `task_result`, `scheduled` e `continuation`, com remetentes rótulo `engine` e `schedule`, e a compactação automática chega como `from: "engine"`, `text: "/compact"`, `auto: "compact"` (`src/types.ts:986`). O card mostra tudo isso como mensagem de "engine" ou "schedule".
5. **Classe de falha `output`.** `FailureKind` ganhou `output` (`src/types.ts:300`). Falta em `FAILURES`.
6. **Custo e conversa misturados.** `agentCost` soma por `sessionId`, e `conversation()` junta turnos de todas as conversas do agente. Desde a 0.7.0 há histórico (`session.switch`, `/clear` não apagam). Agrupar por `TurnRecord.conversation` (`src/types.ts:1053`), o id do `ConversationRecord`.
7. **Remover agente agora tira mais coisa.** Fechar um projeto manda `agent.remove`: isso tira agendamentos do agente, cancela tarefas que ele delegou e remove os filhos em todos os níveis (README "Tarefas", "Agendamentos"). Antes não havia nada disso a perder.
8. **`message.send` responde mais tarde.** A resposta ganhou `delivery` (`src/protocol.ts:471`) e, com `mode: 'steer'`, só chega quando o adaptador decide. Para `queue`, continua imediata.
9. **Capacidades por agente mudam sozinhas.** `AgentRecord.capabilities` (`src/types.ts:885`) pode ser corrigido pela sessão (por exemplo `steer: false`). Decidir pelo registro do agente, não pela lista do `auth`.
10. **Opções de permissão.** `permissionMode`, `sandbox` e `approvalPolicy` continuam valendo sem `mode`. Com `mode` (`RunMode`, `src/types.ts:16`) elas são ignoradas, e várias chaves passam a ser recusadas. O card pode trocar as três pelo eixo comum `mode` + `interaction`.
11. **Ponte MCP stdio do ACP.** O adaptador ACP acha a ponte por `new URL('../mcp-stdio' + extensão, import.meta.url)` (`src/adapters/acp.ts:110`). Com o motor empacotado num arquivo só em `out/engine/index.mjs`, esse caminho aponta para um arquivo que não existe. Só importa para um CLI ACP sem MCP por HTTP (o OpenCode tem HTTP).
12. **Códigos de erro novos.** `forbidden`, `rate_limited`, `incompatible` (`src/protocol.ts:516-537`). O cliente só lê `error.message`, então nada quebra.
13. **Recomendado, não obrigatório.** Mandar `auth { token, protocol: 1 }` para ser recusado com clareza (código 4426) por um motor incompatível, e ler da resposta `adapters` (capacidades por nome, inclusive perfis ACP) e `secretRequests` (`src/protocol.ts:403-428`).

## 2. Capacidades novas, por tarefa e versão

Na ordem das versões (a numeração das tarefas não é a ordem de entrega).

- **Tarefa 9 (0.3.0).** `PROTOCOL_VERSION`, `auth { protocol? }` com resposta `{ ok, protocol, version, adapters }`, erro `incompatible` (fecha com 4426), `ConnectionFile.protocol`, tabela `meta` com versão de esquema e migrações, `AdapterCapabilities` (`src/types.ts:387`) gravado em `AgentRecord.capabilities`.
- **Tarefa 10 (0.4.0).** Itens `reasoning`, `notice` (`compaction`, `model_rerouted`, `retrying`, depois `background_turn`), `tool_use.detail` (`ToolDetail`: `command`, `file_change`, `web_search`, `todo`, `subagent`, `mcp`), `tool_result.exitCode`, `TurnRecord.usage` (`TokenUsage`), texto parcial por `subscribe { deltas: true }` com `DeltaFrame`/`TextDelta`, fechamento 4413 para conexão lenta.
- **Tarefa 12 (0.5.0).** `message.send { mode }` com `DeliveryMode` = `queue | steer | auto | interrupt`, `CommandResult.delivery`, `message.edit`, `message.cancel`, `message.move`, `MessageRecord.order` e `steered`, item `message`, `turn.interrupt { hold }`, `AgentRecord.held`, `agent.resume`, capacidade `steer`.
- **Tarefa 13 (0.6.0).** `mode` (`approval-required`, `auto-accept-edits`, `auto`, `full-access`) e `interaction` (`default`, `plan`) em `agent.add`/`agent.update`, `status.mode`/`status.interaction`, item `plan`, plano no Codex, capacidades `modes`, `planMode`, `planApproval`.
- **Tarefas 14 e 24 (0.7.0 e 0.8.0).** `ConversationRecord`, evento `conversation`, `session.switch`, `session.forget`, `session.rename`, `agent.restore`, `agent.fork` (nativo), `TurnRecord.conversation`, `AgentRecord.forkFrom`, capacidade `fork`. A 24 só corrige defeitos, sem contrato.
- **Tarefa 11 (0.9.0).** `attachment.add { name, mimeType, data }`, `attachment.read { id }`, `message.send { attachments }`, `MessageRecord.attachments` com `delivery`, capacidade `attachments` (`images`, `files`, `steer`).
- **Tarefa 15 (0.10.0).** Ferramentas da ponte `delegate`, `task_status`, `task_cancel`. `TaskRecord` e evento `task`, mensagens `task` e `task_result`, `AgentRecord.parent` (agentes filhos), `task.start`, `task.cancel`, `turn.interrupt { tasks }`, opções `maxDepth` e `maxChildren`.
- **Tarefa 16 (0.11.0).** `ModelsRecord` e evento `models`, `models.refresh { adapter }`, ferramenta `list_models`, `status.modelKnown` e `status.effortKnown`, capacidade `models`, `strelay models`.
- **Tarefa 21 (0.12.0).** `mcpServers` por agente (`stdio` ou `http`, valores em texto ou `{ fromEnv }`, `src/types.ts:30-53`), `userMcp`, `tools.deny` (`ToolRules`), `status.mcp` (`McpServerState`), capacidades `mcp` e `toolDeny`.
- **Tarefa 19 (0.13.0).** Ferramenta `request_secret` e pedido `kind: 'secret'`, `request.secret { requestId, value }`, `--secret-requests`, `auth.secretRequests`. Saída estruturada: `outputSchema` em `message.send` e `task.start`, ferramenta `submit_output`, `TurnRecord.output`, `TaskRecord.output`, falha `output`.
- **Tarefa 20 (0.14.0).** `ScheduleRecord` e evento `schedule`, `schedule.add/update/remove/run`, ferramentas `schedule_message`, `list_schedules`, `cancel_schedule`, mensagens `scheduled` e `continuation`, `turn.continue`, `TurnRecord.cut`, `autoContinue`, `status.background`, `autoCompact`.
- **Tarefa 17 (0.15.0).** `context.send { from, to }`, `context.clear`, `AgentRecord.contextFrom`, bifurcação portátil entre CLIs, `agent.update { adapter }` (troca de CLI levando a conversa como transcrição).
- **Tarefa 22 (0.16.0).** Adaptador ACP por perfil (`acpAdapters` no config), `options.acpMode`, ponte `mcp-stdio`. Conferido com OpenCode 2.4.5. Sem mudança de contrato.
- **Tarefa 23 (0.17.0).** Porta remota (`--remote-port`), `auth { pairingCode }`, `client.invite`, `client.inviteCancel`, `client.list`, `client.revoke`, `client.setPermissions`, `PairedClient`, `ClientPermission` = `read | send | respond`, erros `forbidden` e `rate_limited`, tabela `COMMAND_PERMISSIONS` (`src/server.ts:152`), `strelay clients`.
- **Tarefa 18 (0.18.0).** `ProjectRecord`, `WorktreeRecord`, `CheckpointRecord` e seus eventos, `project.add/update/remove`, `agent.moveWorkspace`, `worktree.create/remove`, `checkpoint.diff`, `checkpoint.restore`, `checkpoint.recover`, `AgentDefinition.workspace`, `ConversationRecord.cwd`.

## 3. O que serve ao objetivo: agentes do motor falando entre si e com o canvas

### 3.1 Pares e as ferramentas `ask`, `send`, `list_agents`

- **No fio.** Cada sessão do agente recebe o servidor MCP `relay` do próprio motor, com uma URL secreta por sessão. Quem chama é identificado pela URL, nunca por argumento (README "Conceitos"). As instruções que o agente recebe listam os pares e as ferramentas (`src/engine.ts:7884-7912`). A lista das ferramentas está em `src/bridge.ts:86-286`.
- **Quem pode.** `peers` limita com quem cada agente fala (`agent.setPeers`). O staticCore já monta isso das arestas entre cards de agente, mais `user`.
- **Entrega.** `ask` e `send` entre agentes vão sempre para a fila do destino, nunca para dentro do turno em andamento (README "Fila e mensagem no meio do turno"). `ask` bloqueia quem perguntou até o turno do destino terminar, e a ferramenta devolve a resposta final. Pergunta em ciclo (A espera B, B pergunta a A) é recusada com explicação. Um `ask` a `user` vira um pedido `kind: 'question'` que qualquer cliente responde.
- **Como o agente recebe.** A mensagem começa um turno do destino com a linha `[relay from=<remetente> kind=<ask|send|...>]` (`src/engine.ts:7873`). Se o destino está ocupado, ela espera o fim do turno atual. Só texto: anexos só em mensagens do usuário.
- **Limites.** `maxTurns` (40) depois de cada mensagem do usuário, contando turnos de tarefas e despertares. Tempo-limite de turno (30 min).
- **Para o staticCore.** Já funciona hoje entre cards de agente ligados. O que falta é tudo que não é card de agente: o motor não conhece terminais, notas, Portais, arquivos nem componentes.

### 3.2 Delegação e agentes filhos (subagentes)

- **No fio.** Ferramentas `delegate { task, agent?, name?, role?, model?, outputSchema? }`, `task_status { taskId }`, `task_cancel { taskId }`. `delegate` volta na hora com `{ taskId, agent, next }`. Sem `agent`, cria um filho com o mesmo adaptador, a mesma pasta, a permissão, os servidores MCP e `tools` da raiz, `parent` no registro e `peers: [pai]`.
- **Despertar.** Quando a tarefa termina, o motor manda ao delegante uma mensagem `kind: 'task_result'` (cortada em 16 KiB, o inteiro em `task_status`). Se o delegante está no meio de um turno e o adaptador tem `steer`, esse despertar entra no turno em andamento. É a única mensagem vinda de outro agente que entra no meio de um turno. Vários resultados com o agente ocupado se juntam num despertar só.
- **Host.** `task.start { to, text, outputSchema? }` cria tarefa do usuário (resposta `{ taskId, messageId }`, resultado em `TaskRecord.result`), `task.cancel { taskId }` para qualquer uma, `turn.interrupt { tasks: true }` cancela em cascata.
- **Limites.** `maxDepth` 3, `maxChildren` 8. Um agente num worktree não cria filhos. `agent.update` num filho só aceita `model` e `role`.
- **Para o staticCore.** Mostrar filhos e tarefas dentro do card do pai (ou como cards efêmeros ligados a ele), e corrigir o sync (1.3, itens 1 e 2). `task.start` é também o melhor jeito de implementar um `stcore ask` vindo de fora para um agente do motor (3.6).

### 3.3 Fila, steer, interrupção e continuação

- `message.send { mode }`: `queue` (padrão), `steer` (entra no turno se o CLI aceitar), `auto`, `interrupt` (interrompe e fica em primeiro). Só mensagens do usuário entram no meio do turno. `steer` vira fila sem erro em vários casos (pedido pendente, comando de barra, saída estruturada, CLI sem a capacidade).
- `message.edit`, `message.cancel`, `message.move` sobre mensagens `queued`, ordenadas por `order`.
- `turn.interrupt { agent?, hold?, tasks? }` e `agent.resume`. Com `hold`, a fila espera até o usuário soltar ou mandar mensagem. Mensagem de outro agente entra na fila, mas não solta.
- `turn.continue` e `autoContinue`: retoma turnos que uma queda do motor cortou (`TurnRecord.cut: 'running'`), no máximo 3 vezes em 5 minutos.
- **Para o staticCore.** É a base para um evento externo (um componente, um terminal) alcançar um agente do motor no meio do turno: o main manda `message.send` com `mode: 'auto'`. Ver 3.6 sobre o remetente.

### 3.4 Aprovações, perguntas, segredos e saída estruturada

- `RequestRecord` (`src/types.ts:1100-1116`) com `kind` `approval`, `question` ou `secret`. Respostas: `request.resolve { decision }` (`accept`, `acceptForSession`, `decline { message }`, `cancel`), `request.answer { answers | null }`, `request.secret { value }`. O pedido expira quando o turno acaba. A primeira resposta vale, e as outras recebem `already_settled`.
- `acceptForSession` não é gravado: vale enquanto o processo do agente vive e a conversa é a mesma.
- Saída estruturada: `outputSchema` em `message.send` ou `task.start`. O agente entrega pelo `submit_output`, conferido contra um subconjunto de JSON Schema. Uma tarefa de agente também pode pedir (`delegate { outputSchema }`).
- **Para o staticCore.** Um componente custom (quadro de tarefas, Trello) pode pedir a um agente um dado no formato dele por `task.start { outputSchema }` e ler `TaskRecord.output`, em vez de interpretar texto livre. Segredos servem para o agente pedir um token sem ele passar pela conversa.

### 3.5 Servidores MCP por agente: o jeito de o host dar ferramentas próprias

É o único mecanismo da 0.18.0 para o staticCore oferecer ferramentas suas a um agente do motor.

- **No fio.** `agent.add { agent: { ..., mcpServers, userMcp?, tools? } }` e `agent.update { mcpServers }` (`src/protocol.ts:137-141`, `:238-241`). `McpServer` (`src/types.ts:40`) é `{ type: 'stdio', command, args?, env? }` ou `{ type: 'http', url, headers? }`. Até 32 servidores por agente. O nome `relay` é reservado. A troca vale no próximo turno, com o processo reaberto e a conversa mantida, e é recusada no meio de um turno.
- **Tradução.** Claude: o servidor entra no arquivo `--mcp-config` que o adaptador já escreve por sessão. Codex: chaves `mcp_servers.<nome>.*` em `thread/start`. ACP: não suportado (o motor recusa `mcpServers` num agente ACP).
- **Valores secretos.** Um valor em texto em `env` ou `headers` é gravado como veio: fica no `state.db`, nos eventos e na fotografia que todo cliente lê. `{ fromEnv: 'NOME' }` lê a variável do ambiente do processo do motor na hora de abrir a sessão e nunca grava o valor. Problema: o ambiente do motor é fixado quando o staticCore o sobe, então `fromEnv` só serve para um segredo único do app inteiro, não para um token por card criado depois.
- **Aprovação.** As ferramentas desses servidores não são pré-aprovadas. No Claude dá para pré-aprovar com `options.allowedTools` (continua valendo com `mode`), por exemplo o servidor inteiro `mcp__stcore` (a forma exata aceita pelo CLI precisa ser conferida). No Codex não há como fora de `full-access`: com `mode`, toda chave de `config` com "approval" é recusada, e com `mcpServers` dado, qualquer chave sob `mcp_servers` em `config` também. Cada chamada vira pedido de aprovação, aliviado só pelo `acceptForSession` (que se perde quando o processo reabre).
- **Herança.** Filhos herdam `mcpServers` da raiz, com a mesma identidade.
- **Estado.** `status.mcp` diz se cada servidor subiu (`starting`, `ready`, `failed`).
- **Como o staticCore usaria.** Um servidor MCP `stcore` por card de agente, com as mesmas operações da CLI `stcore` (ask, send, list, note, portal, component, file, notify). Duas formas:
  1. `stdio`: `{ type: 'stdio', command: <node externo>, args: [<out/cli/stcore-mcp.cjs>], env: { STCORE_PIPE, STCORE_TOKEN, STCORE_SESSION } }`, reaproveitando o cliente de pipe da CLI e a identidade que o main já dá aos terminais. O token iria em texto para o estado do motor. Mitigação: token por card, emitido e revogável pelo main, que só vale no pipe dessa instância.
  2. `http`: um servidor MCP no próprio main em 127.0.0.1, com `headers: { Authorization: 'Bearer <token do card>' }`. Mesmo problema do token gravado, sem processo extra por sessão.
  Em qualquer das duas, o main confere a permissão pela aresta do canvas, exatamente como faz hoje para a CLI de um terminal. O motor não precisa saber de notas nem de Portais.

### 3.6 CLI no PATH, ambiente do agente e mensagens que chegam de fora

- **Ambiente.** O motor sobe cada CLI com o ambiente do próprio processo (`src/adapters/process.ts:58`, e no Claude `src/adapters/claude.ts:892`, que só acrescenta `MCP_TOOL_TIMEOUT`). Não existe `env` por agente para o processo do CLI. Pôr `stcore` no PATH do motor dá a CLI a todos os agentes, mas sem identidade: `STCORE_TOKEN` e `STCORE_SESSION` seriam os mesmos para todos, ou nenhum. Por isso o caminho é o MCP de 3.5, cujo `env` é por agente. Um agente com shell ainda poderia rodar `stcore` se o servidor MCP lhe desse um token, mas isso só repetiria o MCP com mais risco.
- **Remetente.** Tudo que o host manda chega como do usuário: `message.send` não tem `from` e chama `engine.dispatch` com `user` (`src/server.ts:471-490`), e o motor só aceita `kind` `ask` ou `send` de fora. Um evento de componente ou um `stcore send` de um terminal chegaria como `[relay from=user kind=send]`. O staticCore teria de identificar a origem no texto (por exemplo uma primeira linha "Do card Nota X:"), e o agente não tem como distinguir isso de algo que a pessoa digitou.
- **Terminal pergunta a um agente do motor (`stcore ask`).** O main manda `task.start { to, text }`, espera o evento `task` terminar e devolve `TaskRecord.result` (ou a falha). Tem a vantagem de não prender o remetente na proteção de ciclo e de poder pedir `outputSchema`. Alternativa: `message.send` e esperar o `TurnRecord` cujo `messageId` é o da resposta.
- **Terminal avisa um agente do motor (`stcore send`).** `message.send { mode: 'queue' }` ou `'auto'` (entra no turno em andamento quando o CLI aceita).
- **Agente do motor fala com terminal, nota, Portal, componente.** Pela ferramenta do servidor MCP `stcore` (3.5), que vai ao dispatcher do main como a CLI de um terminal vai hoje.
- **No meio ou no fim do turno.** Entre agentes do motor, sempre na fila, lido no próximo turno, exceto o `task_result`, que pode entrar no turno em andamento. Do host, pode entrar no meio por `steer`/`auto`. O fim de um turno de qualquer agente chega ao cliente como evento `turn` com `status` final.

### 3.7 Contexto entre conversas e bifurcação

- `context.send { from, to }` marca em `to` a transcrição da conversa atual de `from` (montada do estado, sem modelo, teto `maxContextChars` 60 000), entregue antes da primeira mensagem do próximo turno. `context.clear` tira. Só o host faz isso: não há ferramenta na ponte.
- `agent.fork { from, agent }` cria um agente com cópia da conversa (nativa no mesmo CLI, transcrição entre CLIs).
- **Para o staticCore.** "Passar contexto" de um card a outro por um gesto no canvas, "bifurcar card", e trocar o CLI de um card sem perder o assunto (`agent.update { adapter }`).

### 3.8 Agendamentos

- Host: `schedule.add { agent, text, when, fresh? }` com `once`, `interval` ou `daily`. Agente: `schedule_message { text, inSeconds? | at? }` só para si, até 16.
- **Para o staticCore.** "Me acorde depois" de um agente funciona sozinho. Um componente que precisa de revisão periódica por um agente pode criar um agendamento em vez de manter temporizador próprio. Cuidado com 1.3 item 7: fechar o projeto remove o agente e os agendamentos.

### 3.9 Anexos

- `attachment.add` e depois `message.send { attachments }`. Imagens vão na própria mensagem (Claude e Codex), PDF no Claude, o resto como caminho em disco.
- **Para o staticCore.** Soltar um arquivo no card de agente, mandar uma captura de Portal ou uma página de um card de Arquivo como imagem. Só em mensagens do usuário, então serve ao host, não a um agente mandando arquivos a outro.

### 3.10 Projetos, worktrees e checkpoints

- `project.add { root, setup? }` por pasta de canvas, agentes com `workspace: { projectId }`, `worktree.create { id, projectId, baseRef?, branch?, runSetup? }` e `agent.moveWorkspace` para dar a um card um checkout próprio. Cada turno num worktree tem `CheckpointRecord` com `before`/`after` em refs ocultas, `checkpoint.diff { turnId }` (patch até 1 MiB) e `checkpoint.restore`.
- Exige `git` no PATH do processo do motor e estado em arquivo (o staticCore já usa arquivo).
- **Para o staticCore.** Agentes em paralelo sem pisar nos arquivos um do outro, diff por turno mostrado no card ou no componente Git, e "voltar a este ponto". Os worktrees ficam em `<userData>/engine/.relay/wt`.

### 3.11 Texto parcial, raciocínio e detalhes de ferramenta

- `subscribe { deltas: true }` e `DeltaFrame`, itens `reasoning`, `plan`, `notice`, `tool_use.detail`. Dão ao card a mesma leitura que o T3 tem, com comandos e edições de arquivo descritos igual nos dois CLIs. O `detail.kind: 'subagent'` mostra o subagente nativo do Claude (`Task`) só como item, sem registro próprio.

### 3.12 Clientes pareados e permissões por cliente

- Segunda porta, pareamento por código de 8 símbolos, credencial de 30 dias, permissões `read`, `send`, `respond`. Tudo o mais fica com o dono.
- **Para o staticCore.** Não serve para dar a um componente do canvas uma visão restrita: `read` vê todos os agentes, sem recorte por agente nem por projeto. Serve para um app de celular acompanhar e aprovar. O renderer do staticCore continua sendo o dono, pela porta local.

### 3.13 ACP e catálogo de modelos

- Perfis `acpAdapters` trazem OpenCode e outros CLIs ACP como adaptador de card. Mas um agente ACP não tem `questions`, `steer`, `cost`, `usage`, `mcpServers` nem `tools`, então não receberia o servidor `stcore` de 3.5.
- `models.refresh { adapter }` e `Snapshot.models` permitem trocar o campo de modelo livre do card por uma lista com os esforços aceitos.

## 4. Lacunas: o que o objetivo pede e a 0.18.0 não tem

1. **Ferramentas do host pelo protocolo.** Não há como o cliente WebSocket registrar ferramentas que o motor exponha na ponte `relay` e repasse ao cliente para responder (um pedido `kind: 'tool'` que o host atende). Os pedidos são só `approval`, `question` e `secret`. Hoje o host precisa rodar um servidor MCP externo (3.5).
2. **Identidade e segredo por agente.** Não há `env` por agente para o processo do CLI, e um valor por agente em `mcpServers` só entra em texto, gravado no estado e visível a todo cliente. `fromEnv` lê só o ambiente do motor, fixado na subida. Faltaria um `fromHost` (valor dado pelo cliente dono, guardado só em memória) ou `env` por agente não gravado.
3. **Pré-aprovação das ferramentas do host.** No Codex, as ferramentas de um servidor do agente pedem aprovação a cada chamada fora de `full-access`, e não há opção para marcar um servidor como confiável. ACP não aceita servidores do agente.
4. **Remetente que não é o usuário.** `message.send` sempre vem de `user`. Não há `from` do host (uma nota, um componente, um terminal) nem um `kind` para evento externo. O agente não distingue o que a pessoa digitou do que um componente disparou, e o `peers` não pode limitar essas origens.
5. **Participantes fora do motor.** `peers`, `list_agents` e a proteção de ciclo só conhecem agentes do motor. Um agente de terminal não aparece em `list_agents`, e um `ask` cruzado (motor → terminal → motor) escapa da detecção de ciclo.
6. **Mensagens entre agentes no meio do turno.** Só o `task_result` entra num turno em andamento. Não há `send` com `steer` entre agentes, nem ferramenta para interromper um par, nem difusão para vários pares.
7. **Remover sem perder.** Fechar um projeto do canvas precisa remover os agentes (é o único jeito de tirá-los do motor), e isso apaga agendamentos, cancela tarefas e remove filhos. Faltaria um "pausar agente" que o tire de cena sem esses efeitos.
8. **Recorte de leitura.** `read` vê tudo, de todos os agentes. Não serve para entregar a um componente custom só o que é do card ligado a ele.
9. **ACP pela metade.** Sem perguntas, `steer`, MCP do agente e `tools`. E a ponte `mcp-stdio` não acompanha o motor empacotado num arquivo só.
10. **Codex.** Só `/compact` como comando, sem skills do Codex. `acceptForSession` se perde a cada reabertura do processo (ociosidade de 10 min).
11. **Um motor por pasta de estado.** O staticCore sobe um só para todos os projetos, o que é compatível. Mas `agent.add` com `cwd` de um agente já cadastrado num projeto de outra pasta é recusado (TASKS.md:2371).

## 5. Recomendação: ordem de adoção no staticCore

1. **Subir para a 0.18.0 de verdade** (barato, obrigatório). Corrigir os 11 erros de 1.2 e os itens 1 a 6 de 1.3: filhos fora do sync, pedidos de filhos subindo até o card do pai, `cancelled`, tipos de mensagem novos com rótulo, falha `output`, conversa e custo por `TurnRecord.conversation`. Mandar `protocol: 1` no `auth`. Mostrar `plan`, `reasoning` e `notice` na conversa.
2. **Servidor MCP `stcore` por card de agente** (médio, o de maior valor). Reaproveita o dispatcher e a regra de arestas que os terminais já usam: o agente do motor passa a ler e escrever notas, operar Portais, ler cards de Arquivo, falar com componentes e com agentes de terminal. Começar pelo Claude com `allowedTools`. No Codex, aceitar os pedidos com "sempre nesta sessão" até o motor ganhar a lacuna 3. Token por card emitido pelo main.
3. **Entrada vinda de terminais e componentes** (barato depois do 2). `stcore ask` para um card do motor vira `task.start` e devolve `TaskRecord.result`. `stcore send` vira `message.send { mode: 'auto' }` com a origem na primeira linha do texto.
4. **Delegação visível** (médio). Filhos e tarefas no card do pai, `task.start` e `task.cancel` pela interface, `turn.interrupt { tasks: true }`.
5. **Fila e steer na interface** (barato). Modo de envio pela capacidade `steer`, editar, cancelar e reordenar a fila, interromper com `hold`. Texto em fluxo por `deltas: true`.
6. **Contexto e bifurcação** (barato). Gesto no canvas para `context.send`, "bifurcar card" com `agent.fork`, troca de CLI com `agent.update { adapter }` no lugar de remover e recriar.
7. **Anexos** (barato a médio). Soltar arquivos no card, capturas de Portal e páginas de card de Arquivo como imagem.
8. **Saída estruturada para componentes** (médio). Componentes custom pedindo dados por `task.start { outputSchema }`.
9. **Projetos, worktrees e checkpoints** (caro). Um projeto por pasta de canvas, worktree opcional por card, diff por turno ligado ao componente Git, restauração com o fluxo de `checkpoint.recover`.
10. **Agendamentos, segredos, `autoContinue`** quando houver demanda, depois de resolver a remoção de agentes ao fechar projeto (lacuna 7).

Deixar para depois: porta remota e pareamento (não ajudam o canvas) e ACP (sem MCP do agente, não entra no esquema do item 2). Pedir ao staticRelay, nesta ordem: valores por agente não gravados para `mcpServers` (lacuna 2), confiança por servidor no Codex (lacuna 3), remetente do host em `message.send` (lacuna 4).
