# Parecer — nomes únicos (main)
1. CONCORDO com escopo por workspace e entre tipos; corrija a justificativa: dispatcher inclui terminal/nota/portal, NÃO componente (src/main/wiring/dispatcher.ts:29); componentes têm resolução própria (src/cli/component.ts:20).
2. CONCORDO com NFC/espaços/trim/minúsculas como política de colisão. Resolver continua exato (src/main/dispatcher.ts:152; src/cli/component.ts:23); documentar que buscar “claude” não encontra “Claude”.
3. CONCORDO com #N e menor livre, com ressalvas: retirar sufixo só ao precisar numerar; reservar títulos existentes antes de deduplicar; calcular corte pelo tamanho real do sufixo, sem partir surrogate pair.
4. CONCORDO com automático numerar e explícito recusar, incluindo a exceção deliberada de note create --name. Hoje a nota deriva também da primeira linha do conteúdo, não só “Nota” (src/main/store.ts:111).
5. DISCORDO da proposta como escrita: terminal:create recebe tanto nome explícito quanto automático e não pode sempre numerar; layout:save também transporta renomeação explícita e não pode silenciosamente numerá-la (src/renderer/src.tsx:126; src/main/wiring/ipc-terminals.ts:21).
   Main deve distinguir intenção, validar contra estado atual e devolver resultado aceito; só compartilhar helpers não garante autoridade. Store.saveLayout hoje apenas valida schema e persiste (src/main/store.ts:85).
6. CONCORDO com migração idempotente de todos os workspaces e log das alterações: boot já percorre store.list() sem filtrar fechados (src/main/wiring/core.ts:39). Deduplicar DEPOIS de migrar terminais: programOf pode depender do título legado (src/main/card-data.ts:33).
7. CONCORDO em manter defesas: ambiguidade é recusada antes de conferir tipo no dispatcher (src/main/dispatcher.ts:153); CLI de componentes conta nós distintos (src/cli/component.ts:24).
8. CONCORDO com duplicar usando base #N; o fluxo atual acrescenta “(cópia)” e aceita aviso de repetição (src/renderer/src.tsx:176).

A. Retornar títulos aceitos por nodeId, com revisão/identificação do save; aplicar só se o título local ainda corresponder ao enviado. Retornar layout inteiro sem controle pode apagar edições posteriores.
   Hoje layout:save retorna undefined (src/main/wiring/ipc-workspaces.ts:86), preload só repassa invoke (src/preload/index.ts:13), e a fila ignora resultado (src/renderer/src.tsx:99).
   note:card já resolve criação/remoção, não renomeação; sua reconciliação reconhece o nó por id, sem conferir título (src/main/wiring/note-events.ts:34). Rejeitar save exige rollback/rebase explícito da UI otimista.
B. #N é viável como argumento entre aspas: usar exemplos stcore ask "Claude #2". A CLI compara o argumento recebido literalmente (src/main/dispatcher.ts:152; src/cli/component.ts:23); não introduzir interpretação própria de #.
C. Prefiro chave sem caixa para evitar nomes visualmente quase iguais; é decisão de produto, não requisito do resolver exato. Aplicar a mesma chave em TODOS os escritores e na migração (src/main/store.ts:112; src/main/dispatcher.ts:152).
D. Fora do escopo dos títulos de cards: list usa sessionId quando não há nó (src/main/dispatcher.ts:243), e resolve aceita sessionId diretamente mesmo antes de salvar card (src/main/dispatcher.ts:163). Preservar esse fallback.
E. Escritor direto adicional é configureTerminal (src/main/card-data.ts:110), chamado por create/configure; migração preserva dados/título (src/main/card-data.ts:88).
   Reopen relê layout após await e preserva o título atual (src/main/reopen.ts:61; src/main/reopen.ts:67); auto-resume não precisa inventar nome.
   card-sync regrava layout preservando título (src/main/wiring/card-sync.ts:25); portal persiste URL, não o título da página no card (src/main/wiring/portal.ts:39).
   component:switch preserva os demais dados; o save do renderer continua autorizado a trocar título (src/main/wiring/components.ts:360; src/main/components/switch.ts:37).

Lacunas/corridas a fechar:
- terminal:create faz await launch antes de ler/inserir no layout: reservar/validar nome no trecho síncrono final, sem await entre escolha e persistência (src/main/wiring/ipc-terminals.ts:29; src/main/wiring/ipc-terminals.ts:33).
- Deduplicar só depois de mesclar terminais pendentes e noteCards: ambos podem acrescentar nós ausentes no snapshot recebido (src/main/wiring/ipc-workspaces.ts:88; src/main/wiring/ipc-workspaces.ts:94).
- Save antigo pode desfazer card:configure ou título corrigido: withMainData protege sessão/configuração, mas não título (src/main/card-data.ts:40; src/main/card-data.ts:110). Comparar apenas com salvo não distingue edição nova de snapshot atrasado.
- A fila serializa saves do renderer, não IPC create/configure nem CLI; snapshots já enfileirados retêm títulos antigos (src/renderer/src.tsx:99). Precisa revisão ou protocolo de alteração de título por nó.
- Migração “A, A, A #2” deve preservar o #2 preexistente e dar #3 à duplicata; um passe ingênuo rouba nomes válidos. Reexecutar deve ser no-op.
- LayoutSchema aceita título vazio e até 200 caracteres, enquanto TerminalOptions exige 1–80; unificar saneamento/validação e tratar UUID como nome, pois ids têm precedência (packages/protocol/index.ts:26; packages/protocol/index.ts:47; src/main/dispatcher.ts:151).
- Especificar bases vazias após retirar sufixo, #1/#02, Unicode composto, títulos longos e colisões causadas pelo corte; testar menor livre e ausência de renumeração de nomes já únicos.

N1/N2/N3: divisão serve como frentes, com contrato definido antes e entrega integrada N1+N2.
N1 deve incluir protocolo/preload (intenção automática/explícita, retorno, revisão), reconciliação de pendentes, proteção contra save antigo e regra central para todos os escritores.
N2 deve consumir respostas sem perder edições locais e reverter recusas explícitas; não basta usar title de terminal:create.
N3 deve testar main com create concorrente, CLI note cruzando save, configure cruzando save antigo, migração com sufixos preexistentes/fechados e idempotência; smoke sozinho não cobre essas falhas.
