# Parecer: modo grade (Opus, renderer e UX), 2026-11-15

Base: spec §7, protótipo (quadrantes v2 ~542-620, vínculos ~734-775), `canvas/grid.ts`, `Canvas.tsx`, `style.css:21`, `CardToolbar.tsx`, smoke B1.
Real hoje: 4 divisões fixas (`SPLITS`), `data.grid.{slot,out}`, células calculadas em `cellRect` sobre `area` (y = `GRID_TOP` 100), cards fora da grade com `display:none` e lista "Fora da grade", edges `hidden` quando `fixed`.

## 1. O que falta frente ao protótipo (custo)
| Item | Custo |
|---|---|
| Árvore de divisões com pesos (`h`/`v`, `w`, normalização) no lugar de `SPLITS`+slot; folha com id estável | M (modelo puro + testes; migração dos 4 splits para árvores equivalentes é trivial) |
| Redimensionar no vão (8px, só os dois vizinhos, mín. 8%) | P/M (pointer capture numa camada própria; xterm refaz fit só no fim) |
| Arrastar cabeçalho: centro troca, borda encaixa, faixa externa 22px cria coluna/linha, faixa de prévia | M (pointer events, não HTML5 DnD: iframes e xterm engolem `dragover`) |
| Célula vazia com atalho de componentes (os mesmos tipos/presets da barra) | P |
| Barra de componentes: com seleção troca o conteúdo, sem seleção preenche a 1ª vazia | M (trocar conteúdo = remover card? decisão de produto; sugiro "nova célula ao lado" em vez de destruir terminal) |
| Presets de layout (inclui "seu exemplo") | P (árvores literais) |
| + coluna / + linha / setas ←↑↓→ / Remover / Esvaziar na barra inferior | P |
| Barra inferior contextual (substitui a faixa de menu acima da grade) | M |
| Vínculos visíveis na grade (curva, etiqueta `→ destino`/`← origem`, acender com atividade real) | M (hoje edges ficam `hidden: fixed`; o tráfego real já existe via ActivityContext) |
| Criar vínculo "Enviar para…" clicando no destino | P (reusa `connect(source,target)`) |

## 2. Problemas e arestas do atual
- **GRID_TOP fixo em 100px**: reserva a faixa do menu do card ativo da 1ª linha o tempo todo; com 2×2 em 800px de altura perde ~12%. Menu numa barra inferior (ou sobreposto dentro da célula) libera tudo.
- **Fora da grade = `display:none`**: o xterm mede 0×0 enquanto escondido; ao voltar precisa de fit, e um resize do PTY para 0 colunas não pode escapar (verificar se o fit ignora 0). Iframe escondido perde `IntersectionObserver` (ok, intencional), mas o retorno é um salto sem transição.
- **Lista "Fora da grade" come 216px** e só existe porque os splits têm capacidade fixa. Com a árvore, "não cabe" deixa de existir: todo card é célula; o "fora" vira só "minimizado"/lista opcional.
- **Troca de split reembaralha** (`withSlots` persiste ao entrar na grade e a cada mudança de split): ir 3×3 → 1+2 → 3×3 não devolve o arranjo, pois os `out` competem por slot. Com árvore persistida, o arranjo é o que o usuário fez.
- **Teclado**: não há navegação entre células (Ctrl+setas / Alt+setas) nem atalho de split; Esc só desativa. A paleta esconde "Focar card" na grade, então não há como pular para uma célula pelo teclado.
- **Foco**: clicar no corpo de um card numa célula não ativa se o alvo for o iframe (depende do evento do main); vale conferir que a célula ativa tem contorno visível (hoje `box-shadow:none` no `in-grid`).
- **Resize do xterm**: cada mudança de `area` (janela, lista que aparece/some) refaz o fit de todos os terminais ao mesmo tempo; no arrasto do vão isso vai disparar a cada quadro. Precisa de debounce/rAF e fit só no `pointerup`, com o card em escala CSS durante o arrasto (ou só atualizar no fim).
- **Maximizar**: ok, mas sai ao trocar de modo; na grade "maximizar" poderia ser simplesmente dar peso total à célula (zoom da célula), sem a camada separada.
- **Vínculos somem na grade**: o usuário perde a visão das conexões justamente onde os cards ficam lado a lado.
- **Posições inteiras**: `cellRect` divide frações por 3 e devolve subpixel; o snap do commit f30f9a7 só cobre o viewport. Arredondar as células (como o protótipo faz implícito) evita texto borrado nos iframes.

## 3. Encaixar a árvore no React Flow sem remontar
- Manter o que o B1 já acerta: **o mesmo `<ReactFlow>` e os mesmos nodes**; a árvore só calcula `position/width/height` por node id. Folha = `{ id, node?: nodeId }`; célula vazia = folha sem node.
- Persistir em `layout.view.tree` (não em `node.data`): a árvore é do modo, as posições do canvas nunca são tocadas. Node sem folha ao entrar na grade → anexado como nova coluna/linha (regra determinística). Folha cujo node sumiu → vira vazia (ou some na normalização).
- Função pura `layoutTree(tree, area, gap) → { cells: Record<leafId, Rect>, gutters[] }` com arredondamento; testes unitários como os de `grid.ts` hoje.
- Células vazias, vãos, faixas de drop, barra inferior e SVG de vínculos numa **camada overlay** (Panel/portal sobre o pane, em coordenadas de tela, zoom 1), fora dos nodes: nada disso força rerender dos cards.
- Arrasto/troca/encaixe muda só a árvore → só `position/size` dos nodes muda → React Flow move o mesmo DOM. Terminais e iframes nunca desmontam (chave = node id, já é).
- Durante o arrasto do vão: atualizar a árvore em estado local e aplicar via CSS; persistir (`onChange`) só no fim.

## 4. Ordem de fatias
1. **G1 modelo**: árvore + normalização + `layoutTree` + migração dos 4 splits em presets + testes. Renderiza igual ao hoje. Remove `GRID_TOP` para uma barra inferior mínima.
2. **G2 redimensionar no vão** (com fit do xterm no fim) + arredondamento.
3. **G3 arrastar cabeçalho** (troca/encaixe/borda externa, prévia) com pointer events; sem lista "fora" (todo card é célula).
4. **G4 células vazias, + coluna/+ linha, setas, Remover/Esvaziar, presets** na barra inferior.
5. **G5 vínculos visíveis + "Enviar para…"** (reusa edges e atividade reais).
6. **G6 teclado**: navegar entre células, mover célula com atalho, paleta com "Ir para célula".
Smoke a cada fatia: o PID/sessão do terminal e a página do iframe sobrevivem a troca, encaixe e resize (como o B1 já checa).

## 5. Ideias além do protótipo
- **Layouts salvos por workspace** (nomear o arranjo atual e voltar a ele), além dos presets.
- **Zoom de célula** em vez de maximizar: Ctrl+Enter dá peso total temporário, mantendo o vizinho em 0 visível como trilho.
- **Abas numa célula** (vários cards empilhados numa folha), resolvendo "mais cards que espaço" sem lista lateral.
- **Arrastar da lista de cards/barra de componentes direto para uma faixa** (cria e encaixa no mesmo gesto).
- **Duplo clique no vão** iguala os pesos dos irmãos.
- Vínculos: **leitura implícita, escrita explícita** (concordo com a recomendação da spec); o tooltip já mostrar a última coisa enviada.
