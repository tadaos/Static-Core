# Parecer (Opus) — plano-nomes-unicos.md

O estado atual descrito confere com o código. Detalhes: `normalizeTitle` só avisa (`renderer/card-title.tsx:11`);
`addPreset` numera "X 2" (`renderer/src.tsx:211-213`); Duplicar usa "(cópia)" (`src.tsx:176`); `createNote` faz
"Nota 2" com corte em 76 (`main/store.ts:111-113`); `layout:save` grava o que chega (`main/wiring/ipc-workspaces.ts:86-97`).

## Decisões
1. Concordo. O dispatcher compara entre todos os tipos (`main/dispatcher.ts:152`).
2. Concordo, com uma ressalva: a CLI continua com comparação exata e o nome único passa a ignorar caixa. Assim
   "claude" não acha "Claude" e erra com "not found", em vez de "ambiguous". Aceitável, mas vale dizer isso no help.
3. Concordo. Só retirar ` #N` da base quando N≥2, para que "Sala #1" continue sendo uma base válida. Cortar a base
   antes do sufixo e não depois (hoje `store.ts:113` corta em 76 fixo).
4. Concordo no princípio. Mas renomear no card NÃO passa por IPC que possa recusar: `src.tsx:123` valida e grava pelo
   `updateIn` → `layout:save` (`src.tsx:97-99`). A recusa explícita, portanto, fica só no renderer. O main, em
   `layout:save`, renumera em silêncio, sem erro. O plano precisa dizer isso.
5. Concordo que o main seja a autoridade e que o módulo fique em `packages/protocol`. Para `layout:save`, a regra
   "o que mudou em relação ao salvo perde" é boa. Excluir os nós de `creating` (`ipc-workspaces.ts:88-93`): esses já
   foram nomeados pelo `terminal:create`.
6. Concordo. Rodar a migração antes do `componentCards`/`exposed-view`, para não publicar nomes repetidos aos
   componentes (`main/components/exposed-view.ts:41`, `main/wiring/components.ts:91`).
7. Concordo.
8. Concordo. A base de Duplicar tem que vir do título já sem ` #N` (decisão 3).

## Pontos abertos
- A. Recusar o save inteiro é ruim: `layout:save` leva junto movimentos, arestas e redimensionamentos, e o erro só
  vira `setError` (`src.tsx:99`). Proposta: `layout:save` devolve `{ renamed: Record<nodeId,title> }` (vazio no caso
  normal). O renderer aplica um patch só no `data.title` desses nós sobre o estado ATUAL (`layouts.get`), não sobre o
  layout enviado, porque a fila pode já ter saves mais novos. Não precisa de evento novo. A corrida real é
  `stcore note create` (main) contra Nota/Portal criados no renderer com layout velho: os dois escolhem "Nota #2", e o
  renderer só vê a nota do main pelo `noteCards`/`change.added` (`src.tsx:84-86`).
- B. `#` é seguro: só vira comentário em bash/pwsh no início de palavra. `Claude #2` sem aspas quebra de qualquer
  forma por causa do espaço. Mantenho `#N`, igual ao Maestri. A skill/primer deve mostrar o nome entre aspas.
- C. Vale. Evita "claude"/"Claude" visualmente ambíguos e custa só a `nameKey`. Ver a ressalva em 2.
- D. Fora do escopo. Não está no layout, e o sessionId é um UUID, que `normalizeTitle` já proíbe como título
  (`card-title.tsx:10`). Não colide.
- E. Escritores de título encontrados:
  - adoção de auto-resume insere nó vindo do main (`src.tsx:84-86`). O nó já existe no layout salvo, sem título
    novo: ok.
  - `card:configure` (`main/wiring/ipc-terminals.ts:45-47`) só é chamado pelo modal de Terminal. Nota/Portal/
    Componente renomeados no modal vão por `layout:save` (`renderer/menus/CardOptions.tsx:32`), então a recusa
    deles também fica só no renderer.
  - `renamedData` (`card-title.tsx:16-18`) copia o título legado para `program`. Na migração, renumerar um terminal
    antigo sem `program` chamado "claude" perderia o programa. A migração precisa chamar `renamedData`.
  - componente sem título usa o componentId como nome (`main/wiring/components.ts:91`): normalizar na migração.
  - `switch.ts` não mexe no título: ok. Não achei escritores em card-sync nem em portal fora do layout.
  - importar/abrir um workspace de fora, se existir: passa pela migração do boot? Conferir onde `migrateLayout` roda.

## Divisão
Serve, com ajustes. N1 inclui o retorno `renamed` do `layout:save` e o `title` do `terminal:create`. N2 depende
desse contrato, então N1 primeiro. Os dois podem rodar em paralelo se o tipo do retorno for fixado antes. N3 ok.
Acrescentar ao smoke: renomear para "claude" com "Claude" existente (caixa), e Duplicar "X #2" → "X #3".
