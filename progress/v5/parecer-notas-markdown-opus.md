# Parecer Opus — nota como visualizador de Markdown (UI/renderer)

Base lida: `src/renderer/cards/NoteCard.tsx` (71 linhas: textarea, autosave 500 ms + blur, CAS por `revision`, `adopt` de `note:changed` só sem rascunho pendente, foco A2a pelo `active`), `menus/NoteOptions.tsx` (nome + cor), `style.css` (`.note textarea`, `.sized`, `[data-color]`), `scripts/smoke.mjs` (espera `.card-state` "r1", lê/escreve nota via stcore). `package.json` já tem CodeMirror 6 (view/state/language/commands/search, lang-css/html/js/json) e `@lezer/highlight`, usados em `studio/editor.ts`. **Não há** `@codemirror/lang-markdown` nem lib de render.

## 1. Interação ver/editar
- Dois modos: **Ler** (HTML renderizado) e **Editar** (o textarea de hoje, intacto). Padrão: **Ler** quando a nota tem texto; nota vazia abre em Editar (o placeholder continua sendo o convite).
- Alternância: botão no header (ícone ✎/👁, `aria-pressed`), duplo clique no corpo em leitura entra em Editar com o cursor no fim, `Esc` em Editar volta a Ler (depois de `save()`). Atalho Ctrl+E com o card ativo.
- Estado **por nota**, em `data.mode` (campo do renderer, como `data.color`), salvo pelo mesmo caminho de layout; sem preferência global na fatia 1 (pergunta 9a).
- A2a: o primeiro clique ativa o card e **não** muda de modo. Em Ler, ativo não rouba foco para textarea; o corpo recebe `tabIndex=0` para rolar com teclado. `useEffect([active])` só foca o textarea se modo = Editar.
- Seleção/cópia em Ler: corpo com `nodrag nowheel` e `user-select:text`, para selecionar sem arrastar o card; Ctrl+C copia o texto renderizado; "Copiar conteúdo" do menu continua copiando o Markdown cru. Adicionar "Copiar como texto".
- Maximizar (`canvas/maximize.ts`): o modo se mantém; maximizada em Ler ganha largura de leitura (`max-width: 72ch` centrado).
- Sair de Editar por blur já salva; ao trocar para Ler com save pendente, renderiza `textRef` (o rascunho), não o salvo.

## 2. Biblioteca
- Recomendo **`marked`** (~40 KB min, ~12 KB gz, GFM nativo, sem deps) + **`DOMPurify`** (~20 KB min, ~8 KB gz). Total ≈ 20 KB gz no bundle do renderer. `micromark`+`mdast` é mais correto mas mais pesado e verboso; `markdown-it` similar a marked, plugins para checklist. Parser próprio: não — tabelas, listas aninhadas e escape são onde parser caseiro quebra.
- Alternativa sem dependência nova de render: `@codemirror/lang-markdown` (Lezer, ~30 KB gz com o parser GFM) e gerar o HTML da árvore — reaproveita a pilha, mas é código nosso para manter. Fica como plano B.
- Subconjunto: títulos, ênfase, listas, citações, `hr`, links, código inline e em bloco, **tabelas GFM, checklist GFM, tachado, autolink**. HTML cru do Markdown: **desligado** (escapado), e DOMPurify ainda passa por cima (nota pode vir de agente = conteúdo externo).
- Realce de código: usar `@lezer/highlight` + as linguagens que já temos (js/ts/json/css/html) via `highlightCode`, classes `tok-*` mapeadas a tokens. Linguagem desconhecida = monoespaçado sem cor. Sem highlight.js.
- Render memorizado por `text` (`useMemo`); nota de 1 MB: render com teto (ex.: >200 KB mostra aviso e abre Editar).

## 3. Checkbox clicável
Sim, na fatia 3. O renderer do item marca a posição de origem (`data-src-line`/offset do `[ ]` via token do marked). Clique troca `[ ]`↔`[x]` naquele offset em `textRef` e chama o mesmo `edit()` → autosave → CAS. Se houver conflito, o clique é recusado com a mensagem atual. Nunca reescrever o texto inteiro a partir do HTML. Desabilitado durante `saving` para não cruzar offsets.

## 4. Links e imagens
- Links `http(s):`/`mailto:`: clique pede ao main abrir no navegador do sistema (`shell.openExternal` via IPC novo e restrito a esses esquemas); nunca navega o renderer. `title` mostra a URL. Opcional: Ctrl+clique abre num Portal ligado (pergunta 9c).
- Âncoras `#x` rolam dentro da nota. Esquemas `javascript:`, `file:`, `data:` em link: texto puro.
- Imagens: **não carregar remotas por padrão** (rastreamento/CSP); mostrar placeholder "imagem: alt (url)" com botão "carregar". `data:image/*` pequeno pode render. CSP do renderer precisa ser conferida (`img-src`).

## 5. Adopt em leitura
`adopt` não muda: troca `text`; o HTML re-renderiza. Preservar rolagem: guardar `scrollTop` do corpo antes, restaurar depois (proporcional se a altura mudou muito); se o usuário estava no fim, ficar no fim (útil para notas que agentes anexam — V7 do Trello). Em Editar a regra atual (só adota sem rascunho) segue igual. Sinal discreto "atualizada por fora" por 2 s no header.

## 6. Estilos
Classe `.note-md` dentro de `.card-body`: fonte `var(--sc-sans)` 14/1.6 como o textarea; código `var(--sc-mono)` em `var(--sc-sunken)`; bordas `var(--sc-line)`; links `var(--sc-accent)`; citação com borda `var(--sc-accent2-soft)`; checkbox `accent-color: var(--sc-accent)`; tabelas com `overflow-x:auto`. `[data-color]` continua só no header/borda. `.sized` faz o corpo `flex:1; overflow:auto`. Nada de hex novo.

## 7. Testes e smoke
- Unit (`note-markdown.test.ts`): render de GFM, HTML cru escapado, `javascript:` neutralizado, imagem remota vira placeholder, toggle de checkbox no offset certo (inclusive com dois itens iguais, listas aninhadas e CRLF).
- Smoke: nota com texto abre em Ler (`.note-md h1`), duplo clique → textarea, digitar, Esc → render com o novo texto e `r` incrementa; `stcore note write` com a nota em Ler e rolada → texto novo e rolagem mantida; clicar checkbox → `r+1` e o Markdown lido por `stcore note read` tem `[x]`. O passo atual que espera "r1" precisa entrar em Editar primeiro (nota nova é vazia → já está em Editar; conferir).

## 8. Fatias
1. **Ler/Editar básico**: deps `marked`+`dompurify`; `cards/note-markdown.ts` (render+sanitização), `NoteCard.tsx` (modo, botão, Esc/duplo clique, foco A2a), `style.css`, unit test, smoke.
2. **Links/imagens**: IPC `shell:open-external` (preload + `src/main/wiring/*`), handler de clique em `note-markdown.ts`, placeholder de imagem, CSP; testes.
3. **Checkbox**: offsets no render, toggle em `NoteCard.tsx`; testes de offset; smoke.
4. **Realce de código** com `@lezer/highlight` (`note-markdown.ts`, `style.css`).
5. **Adopt com rolagem** + aviso "atualizada por fora"; maximizar com largura de leitura; menu "Copiar como texto".
(Revisão cruzada do Codex só na 2 — IPC e abertura externa são segurança.)

## 9. Perguntas para o usuário
a) Modo padrão: sempre Ler, ou lembrar por nota (proposta: por nota, Ler quando há texto)?
b) Alternância: botão + duplo clique + Esc bastam, ou quer editar ao lado (split) quando maximizada?
c) Links: navegador do sistema ou Portal do staticCore?
d) Imagens remotas: bloquear com "carregar" (proposta) ou carregar direto?
e) Checkbox clicável na leitura: quer (edita o texto e gera revisão)?
f) Aceita +~20 KB gz de dependência (marked+DOMPurify) em vez de manter render próprio sobre Lezer?
