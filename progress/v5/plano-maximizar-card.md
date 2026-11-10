# Plano: maximizar card com duplo clique no cabeçalho (FINAL, 2026-11-10)

Pedido do usuário: duplo clique no cabeçalho de um componente o "maximiza", como no Maestri: o card sobe como um
modal ocupando boa parte da tela. Pareceres: `parecer-maximizar-opus.md`, `parecer-maximizar-codex.md`.

## Decisões

1. **Todo tipo de card** (terminal, nota, portal, componente), no canvas e na grade. Na grade, só card que está numa
   vaga; card "Fora da grade" não maximiza (trazer à grade antes).
2. **Gesto**: duplo clique no cabeçalho (inclusive o nome) alterna maximizar/restaurar; ignorado quando o alvo está
   em `button, input, textarea, select, a, [role=menu], .card-menu`. O duplo clique no nome DEIXA de renomear:
   renomear fica no lápis e no menu do card (trocar o `title` "Duplo clique para renomear" e o comentário em
   `card-title.tsx`). Botão visível ⤢ no cabeçalho (`nodrag`, teclado, `aria-pressed`, rótulo "Maximizar"/
   "Restaurar"). `stopPropagation` no dblclick e `zoomOnDoubleClick` desligado enquanto maximizado. O cabeçalho
   continua arrastável quando não maximizado.
3. **Sem remontar** (técnica da grade): estado `maximized: nodeId | null` no `Flow`, só em memória, nunca salvo.
   Enquanto maximizado:
   - viewport identidade por UMA condição `GridViewport identity={grid || maximized}` (guarda e devolve o viewport
     uma vez só, também ao alternar grade com maximizado);
   - o nó recebe posição/tamanho de um retângulo central calculado por função pura (`maximizedRect(area)`: ~90% da
     largura, altura até ~88%, faixa de ~48 px acima reservada ao `NodeToolbar`, margens mínimas, nunca menor que o
     mínimo do tipo quando a janela permite), `draggable: false`, sem `NodeResizer`, `zIndex` alto na prop do nó,
     classe `sized maximized`; SEM animação de largura/altura (um único tamanho final para o PTY);
   - nada do layout salvo é tocado: `onNodesChange` não grava (como na grade), setas de mover/redimensionar saem
     cedo, `nodesDraggable`/`nodesConnectable` desligados, arestas ocultas, Zoom/Minimap/Background ocultos,
     comandos de viewport da paleta (`fit`, `focus`) e ferramenta de desenhar restauram antes de agir.
4. **Fundo**: camada escurecida dentro do `<ReactFlow>`, acima dos outros nós e painéis (inclusive "Fora da grade")
   e abaixo do maximizado e do seu `NodeToolbar`; clique nela restaura (não dispara `onPaneClick`/menu do pane). Os
   outros cards seguem montados e vivos (sessões não são suspensas) mas `inert` (sem ponteiro, Tab nem foco).
5. **Sair**: duplo clique no cabeçalho, botão ⤢, clique no fundo, Esc do canvas (regra `OWNS_ESCAPE`; o primeiro
   Esc restaura e mantém o card ativo, o segundo solta), Esc vindo do Portal (`onPortalDeactivate`) e do iframe de
   componente (`onComponentEscape`) do card maximizado também restaura. Restaura sozinho ao: trocar de workspace,
   alternar grade/canvas, o card ser removido ou sair da grade, escolher ferramenta de criar card.
6. **O maximizado é o card ativo** (`setActive`), com o foco DOM movido para o nó ao entrar e devolvido ao
   restaurar; os demais ficam inativos (Portal `active=false`). Terminal: resize pelo caminho atual (debounce
   100 ms, `resizeSteps` D71 intactos); nenhum código do main muda. Portal: o `<webview>` segue o card e os
   `portalBounds` devem ser reenviados após o salto (conferir que `moved`/ResizeObserver cobrem; senão forçar).
7. **Acessibilidade**: `aria-pressed` no botão ⤢, anúncio por `aria-live` ("Card X maximizado"/"restaurado"),
   `inert` no restante.

Fora do escopo: persistir o estado maximizado; maximizar card fora da grade; mudanças no main.

## Tasks

- **X1 — estado, colocação e gesto**: `maximizedRect` + testes; `Canvas.tsx` (estado, nós, viewport único, fundo,
  inert, bloqueios da decisão 3, saídas da decisão 5, foco); cabeçalho dos quatro cards (duplo clique + botão ⤢,
  via contexto do card); `card-title.tsx` (renomear sem duplo clique); CSS. Testes unitários do retângulo e do
  filtro de alvo do duplo clique.
- **X2 — menu, paleta, smoke, docs**: "Maximizar"/"Restaurar" no menu do card e na paleta; smoke: duplo clique
  maximiza terminal (mesma sessão, PTY com mais colunas, posição/tamanho salvos intactos após restaurar), Esc e
  fundo restauram, nota e componente (iframe sem novo handshake) e Portal (sem reload) maximizam, renomear pelo
  lápis segue funcionando, maximizar/restaurar durante uma entrega do agente falso não duplica nem perde o pedido;
  README, PROGRESS.

Fluxo: Opus implementa sem commitar → Codex revisa (APROVO/RECUSO) → Fable valida contra o plano, gate e commit.
