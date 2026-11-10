# Parecer (Opus): plano maximizar card

Conferi Canvas.tsx, cards/*, card-title.tsx, CardToolbar.tsx, use-terminal-view.ts e style.css. O plano está certo sobre o código.

## Decisões
1. Concordo. Os quatro corpos já crescem com `.sized` (style.css:7,12,19,23); a grade prova que funciona.
2. Concordo, com ressalva: o `title` "Duplo clique para renomear" (card-title.tsx:37) e o comentário (card-title.tsx:34) mudam; o lápis
   `.card-rename` já é `nodrag`. Os controles do cabeçalho (`card-state`, Fila, menu) precisam de `closest('button,input,a,[role=menu],.nodrag')` → ignora.
3. Concordo. É o caminho de Canvas.tsx:137-142 com mais um ramo; `onNodesChange` já zera `kept` na grade (Canvas.tsx:193): estender para `grid || maximized`.
   O teclado de setas (Canvas.tsx:177) também precisa sair cedo quando maximizado, senão move/redimensiona o salvo.
4. Concordo. Fundo dentro do `<ReactFlow>` como `Panel` ou div fora do viewport com z-index entre os nós e o maximizado; o maximizado precisa de
   `zIndex` alto no próprio nó (prop `zIndex` do node), não só CSS, porque o React Flow escreve z-index inline. Arestas: `hidden: grid || !!maximized` (Canvas.tsx:164).
5. Concordo. Esc hoje só faz `setActive(null)` (Canvas.tsx:93): ordem certa é restaurar primeiro e manter ativo; segundo Esc solta.
6. Concordo. Portal e componente também devem pegar `active` para tirar o `Shield` (context.tsx:22), senão o clique no corpo só ativa.
7. Concordo em parte: "botão" com `aria-expanded` não existe — o gesto é duplo clique. Pôr `aria-expanded` no item de menu/toolbar, um botão
   visível ⤢ no cabeçalho (acessível por teclado, nodrag) e anunciar via `aria-live`. O fundo não precisa de `aria-hidden` se os outros nós ficarem `inert`
   (melhor: `inert` impede Tab até eles). Foco: mover para o nó maximizado e devolver ao restaurar.

## Pontos abertos
- A. Sim, identidade. `GridViewport` (Canvas.tsx:220-225) guarda e devolve; generalizar a prop para `identity={grid || !!maximized}` para não
  salvar/restaurar duas vezes ao alternar grade com maximizado (o efeito roda em mudança da flag, não do motivo).
- B. Sim: o `CardToolbar` é `NodeToolbar` Position.Top offset 8 (menus/CardToolbar.tsx:48); reservar ~40 px acima do retângulo (ou `GRID_TOP` se for
  mais simples, Canvas.tsx:45). NodeToolbar fica fora do viewport e ganha z-index próprio: verificar que fica acima do fundo.
- C. O `<webview>` é DOM e segue o card, mas o main recebe `portalBounds` (rect/clip, PortalCard.tsx:105-111) por `transform`/`moved`/ResizeObserver
  (PortalCard.tsx:113-118). Mudar posição sem mudar `transform` (viewport já identidade) dispara só se `moved` mudar: conferir que `moved` cobre o salto
  de posição do nó maximizado, senão o driver usa rect velho. Piscar: a reanexação não ocorre (não remonta).
- D. O drag do React Flow não inicia em duplo clique sem movimento (limiar `nodeDragThreshold` 1 px padrão); tolerável. `zoomOnDoubleClick`
  (Canvas.tsx:165) é do pane d3-zoom e o cabeçalho está dentro do nó: o d3 ignora dblclick em `.react-flow__node`? Não confiar: `stopPropagation`
  no handler e desligar `zoomOnDoubleClick` enquanto maximizado. Com o duplo clique, o primeiro clique seleciona: ok, é o desejado.
- E. Na grade, só cards em slot podem maximizar (off-grid é `display:none`, style.css:21); se o card sair da grade, restaurar (efeito igual a Canvas.tsx:130).
  `useVisible` (context.tsx:21) não precisa mudar. A lista "Fora da grade" (Panel z-index 7) deve ficar sob o fundo.
- F. Já há debounce de 100 ms e espera de `card-resizing` (use-terminal-view.ts:95-104): ir e voltar são dois resizes, cada um um repaint do ConPTY;
  aceitável. Alternar rápido (< 100 ms) colapsa em um. Sem trabalho extra.

## Casos não vistos
- Remover/duplicar card pela paleta enquanto maximizado; criar card novo (ferramenta `tool`) → restaurar antes (`choose`, Canvas.tsx:99).
- Menu de contexto do pane e `onPaneClick` (Canvas.tsx:166): com o fundo cobrindo, o clique é do fundo; garantir que não dispara `setActive(null)` antes.
- Janela redimensionada: retângulo depende de `width/height` do store (Canvas.tsx:133), já reativo — ok, mas o terminal resize segue.
- Nota em edição (textarea) e renomear aberto: duplo clique no input não deve maximizar (cobre o filtro de `input`).
- Minimap/Zoom/Background (Canvas.tsx:207) devem sumir como na grade.
- Drag de arquivo (onDrop) e conexão por arrasto devem estar desligados (`nodesConnectable={false}`, handles ocultos).

## X1/X2
Serve. Sugiro mover para X1 o botão ⤢ e o `inert`/foco (acessibilidade não deve ficar para depois) e deixar X2 só menu/paleta, smoke e docs.
