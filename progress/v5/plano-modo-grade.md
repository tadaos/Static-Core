# Plano: modo grade em árvore (2026-11-15)

Base: spec §7 e protótipo (`design/`), pareceres `parecer-modo-grade-{opus,codex}.md`. Opus implementa, Codex revisa modelo/main, Fable roda o gate e commita.

## Decisões do usuário (2026-11-15)

1. **Card que não cabe:** card novo encaixa sozinho como célula (primeira vazia; sem vazia, nova coluna à direita da raiz). Só fica "fora da grade" o card que o usuário remover da grade de propósito, ou o excedente ao aplicar um preset menor. A lista lateral só aparece quando há algum.
2. **Barra de componentes:** com célula vazia selecionada, preenche a célula; com célula ocupada selecionada, cria a célula ao lado (direita). Nunca substitui nem encerra um card. Sem seleção: primeira vazia, senão a regra do item 1.
3. **Vínculos:** continuam sendo as arestas entre cards, com a autorização de hoje no main. A grade só as mostra. Nada de vínculo por célula nem leitura implícita.

## Modelo

- `Layout.grid = { version: 1, root: Tree, out: UUID[] }` (campo novo, opcional; `view.mode` segue canvas/grid; `view.split` vira legado só de leitura).
- `Cell = { kind: 'cell', id: UUID, nodeId: UUID | null }`; `Split = { kind: 'split', axis: 'h' | 'v', children: Tree[], weights: number[] }` (`h` lado a lado).
- `nodeId` é a única associação card↔célula (no máximo uma folha por card). `out` lista os cards retirados de propósito. `data.grid` do nó deixa de ser lido depois da migração.
- Limites: profundidade 16, 100 folhas, 2+ filhos por divisão; orçamento conferido antes da recursão. Pesos finitos e positivos, soma 1. Piso de 8% só no redimensionar.
- Núcleo puro compartilhado (main e renderer), imutável e testado: `normalize` (unária colapsa, mesmo eixo achata, raiz vazia = uma célula), `reconcile(layout)` (card excluído → célula vazia; card sem célula e fora de `out` → regra do item 1; duplicata → a primeira vale), `migrate` (split+slot+out legados → árvore equivalente às coordenadas de `SPLITS`, ocupação pelo `gridPlacement` legado), `layoutTree(tree, area, gap)` → retângulos inteiros e vãos, e as operações `dock`, `dockRoot`, `swap`, `remove`, `empty`, `resize`.
- Mudar a árvore nunca toca `position`/tamanho do canvas, sessões, arestas ou autorizações, e nunca remonta terminal ou iframe (mesmo React Flow, mesmos nós).
- Precedência (Codex, P2): card numa célula vence `out` (sai de `out`); excedente de preset entra em `out`; no limite cheio (100 folhas ou profundidade) o card que não encaixa vai para `out`, sem perda e sem falhar o save.
- O reconcile roda depois da fusão com os dados do main, em todos os que gravam layout, e o layout canônico volta ao renderer. Save atrasado não pode desfazer árvore nem `out`: usar a revisão/CAS que já existir no caminho de save, ou o menor mecanismo que resolva.
- Main valida e reconcilia a grade em todo save. A estável antiga descarta `grid` ao salvar: instalar a estável junto com a G1.

## Fatias

- **G1 modelo:** protocolo, núcleo puro + testes, migração, Canvas renderizando pela árvore (visual igual ao de hoje), as 4 divisões antigas como presets no seletor, células em pixel inteiro, card novo encaixa sozinho. Smoke: terminal e iframe sobrevivem.
- **G2 redimensionar no vão:** 8 px, dois vizinhos, mín. 8%, fit do xterm só no fim; duplo clique iguala os pesos.
- **G3 arrastar pelo cabeçalho:** centro troca, borda encaixa, faixa externa de 22 px cria coluna/linha, prévia; pointer events.
- **G4 células e barra:** célula vazia com atalho de componentes, barra contextual embaixo (fim do `GRID_TOP`), setas de nova célula, Esvaziar/Remover da grade, "+ coluna"/"+ linha", presets do protótipo, regra 2 da barra de componentes.
- **G5 vínculos:** arestas visíveis na grade, etiquetas `→`/`←` no cabeçalho, atividade real, "Enviar para…".
- **G6 teclado:** navegar e mover entre células, "Ir para célula" na paleta.

Depois, se o usuário quiser: zoom de célula, arranjos nomeados por workspace, abas numa célula.
