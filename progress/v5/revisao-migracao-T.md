# Revisão da migração — Task T

2026-11-11 — Codex stCore. Revisão da implementação sem commit contra `plano-migracao.md` (incluindo Decisões) e `parecer-migracao-opus.md`.

**APROVO. P1: nenhum. P2: nenhum.**

- O RPC `terminal.create` valida objeto strict, aceitando somente `preset` e `name`. Workspace e card vêm da sessão autenticada, com resolução da invocação para seu shell. O preset precisa existir na lista resolvida por `loadPresets`; startup e nome padrão vêm dessa lista. Não há entrada de env, comando, startup ou cwd do chamador.
- `agentTerminalCreator` usa o serviço extraído do IPC. O launch é `pwsh`, role nula, sem resume, no cwd do workspace. O caminho normal de launch cria sessão e token próprios e injeta suas credenciais de transporte; não reutiliza as do criador.
- O card recebe uma única aresta criador→novo. Não copia conexões. Isso respeita a decisão de manter a aresta como permissão inteira, sem criar capacidade adicional nem RPC de connect.
- O limite continua em `Terminals.launch` (12 PTYs vivos), antes do save/announcement. Falha de launch não cria card. Nome automático é decidido novamente depois do await, junto do save, e recebe ` #N` quando necessário. Falha de startup posterior conserva o card e retorna `startup` com o resultado.
- `canvas:card` transporta nó e aresta; `note:card` permanece como alias. O renderer consome somente o evento novo e monta o Terminal com o sessionId existente; `useTerminalView` faz snapshot/attach, sem novo launch.
- O nó criado pelo agente deliberadamente não entra em `creating`. Assim, `forwardNoteCards.reconcile` encontra sua ausência no save atrasado e reinsere nó e aresta juntos, inclusive em saves atrasados repetidos. Um save que já contém o nó confirma o recebimento, permitindo remoção posterior da aresta pelo usuário. A sugestão de arestas soltas do parecer não é necessária aqui: connect foi excluído pelas Decisões.
- O IPC `terminal:create` usa o mesmo serviço, mantendo `creating`, retorno ao renderer, ausência de aresta e ausência de anúncio. Help, skill gerada e primer cobrem o comando e a ausência de repetição automática.

Validação executada no sandbox:

- `npm run typecheck`: passou.
- `npm test -- src/main/wiring/terminal-create.test.ts src/main/dispatcher-terminal-create.test.ts src/cli/commands.test.ts src/main/wiring/note-events.test.ts`: 4 arquivos, 34 testes passaram.

Limites da validação: o teste do limite de PTYs simula a recusa do launch; o isolamento de conexões é exercitado por `edgeConnections`, sem entrega real por ask. Não executei pwsh real nem pedi saída do sandbox. O smoke real de criação, startup com Enter, attach e `ask` ao novo card fica para o gate do Fable, conforme solicitado e previsto no fechamento do plano.
