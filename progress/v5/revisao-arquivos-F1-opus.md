# Arquivo F1 · lado renderer · Opus

2026-11-27. Sem commit. Typecheck limpo; `vitest` de `src/file-viewer` e `src/renderer` passou (27 arquivos, 162 testes antes dos últimos 4 do visualizador; `src/file-viewer` sozinho: 16). Gate completo não rodado. Smoke: ver o fim.

## Dependência
- `pdfjs-dist` **6.5.438** exato em `package.json` + lock. O lock também ganhou `@napi-rs/canvas` (opcional do pdf.js, só para Node). Ele não entra no pacote, porque `files` é `out/**`.
- Incidente: um `npm install --omit=optional` apagou do `node_modules` os binários opcionais (rollup nativo). Restaurei com `npm install`. O lock final difere do HEAD só em pdfjs-dist e napi-rs.

## Arquivos
- **Visualizador (novo, `src/file-viewer/`)**
  - `index.html`: CSP igual ao do main.
  - `main.ts`: fetch de `../revision`, fila de comandos até carregar, `ready`/`error`, seleção.
  - `host.ts`: transporte; só tipos do protocolo, para não empacotar o zod.
  - `pdf-view.ts`: pdf.js com worker local, cmaps, fontes padrão, wasm e icc. Páginas virtualizadas (canvas + camada de texto só perto da área visível, teto de 16 MPx por canvas). Sem AnnotationLayer, portanto sem links, formulários ou scripts. Busca marca os acertos nos spans. Aviso "sem texto" quando nenhuma página tem texto.
  - `txt-view.ts`: linhas numeradas de altura fixa, sem quebra, só as visíveis no DOM; linha acima de 20 mil caracteres aparece cortada com "…".
  - `text-decode.ts`: BOM, UTF-8 estrito, senão Windows-1252.
  - `search.ts`: ignora caixa e acento, com offsets no texto original e caminho rápido para ASCII.
  - `layout.ts`, `view.ts`, `viewer.css` (tokens + bloco `.textLayer` copiado do pdf.js).
  - Testes: `viewer.test.ts`, `host.test.ts`. O teste confere os eventos contra o zod do protocolo.
- **Renderer**
  - `cards/FileCard.tsx` (novo):
    - Estado por `onFileChanged` + `fileState`, maior `seq`.
    - Reserva por hash e `<webview key=viewId>` com `partition`/`src` da reserva. Libera ao desmontar ou trocar. `file_stale_view` e "Recarregar prévia" pedem reserva nova.
    - Barra com zoom, página/linha, busca com lista de resultados, Atualizar, Abrir no aplicativo, Mostrar na pasta, Localizar…
    - Faixa com a frase e a ação de cada `status`, e erros da prévia (senha, inválido, parou).
    - Rodapé com nome, revisão e seleção. Remover passa por `fileRemove`, sem Duplicar.
  - `cards/file-state.ts` + teste (palavras, frases e ações por status; seq; formatos).
  - `cards/attach-queue.ts` (novo): fila de attach da janela, compartilhada. `PortalCard.tsx` passa a usá-la, porque Portal e Arquivo dividem o slot único do autorizador.
  - `canvas/Canvas.tsx`: tipo `file`, mínimo, "Arquivo…" no menu do canvas e na célula vazia da grade.
  - `canvas/DrawLayer.tsx`: `ToolKind 'file'`, tamanho padrão.
  - `menus/ComponentMenu.tsx`: ▤ no dock e "Arquivo (PDF, TXT)" no menu.
  - `menus/CommandPalette.tsx`: Adicionar Arquivo.
  - `menus/CardToolbar.tsx`: prop `duplicable`.
  - `src.tsx`:
    - `addFile` chama `fileOpen` com a área desenhada e acrescenta o nó sem duplicar com `canvas:card`. Cancelar o seletor não cria nada.
    - Duplicar ignora `file`.
  - `style.css`: bloco Arquivo com os tokens.
- **Build:** `scripts/build.mjs` compila o visualizador com vite para `out/file-viewer/` (`base './'`) e copia `pdfjs/{cmaps,standard_fonts,iccs,wasm}` (sem quickjs) + LICENSE. O `assetRoot` do main (`out/file-viewer`, prefixo `viewer/`) e os tipos MIME dele cobrem todos os nomes gerados.
- **Smoke:** `scripts/smoke.mjs` ganhou o bloco Arquivo F1, logo depois do Portal no Projeto B:
  - fixtures geradas (PDF de 2 páginas com texto, PDF sem texto, TXT de 300 linhas) e o seletor do main substituído via `application.evaluate`, restaurado no fim;
  - prévia desenhada (canvas + spans), zoom 110%, busca "ALVO" → 2 com marcas, clique no resultado leva à página 2;
  - TXT junto do PDF e do Portal (300 linhas, virtualizado, busca "acao" acha "Ação", ir à linha 250); Portal continua anexado;
  - sem Duplicar; Remover some do layout; PDF sem texto mostra o aviso.

## Desvios e lacunas do contrato (não mexi em main/protocol/preload)
1. **Build compila em vez de copiar.** O contrato diz que o build "copia `src/file-viewer/`". Ele precisa compilar TS e empacotar o pdf.js, e a saída fica onde o main lê. O Codex não deve acrescentar uma cópia crua.
2. **Sem "ajustar à largura".** A escala é absoluta e nenhum evento informa a escala atual. Card e página começam em 100%, e um A4 num card de 460 px abre com rolagem horizontal. Proposta: comando `{type:'fit'}` e evento `{type:'zoom', scale}`.
3. **"Sem texto" não chega ao card.** Não há evento para isso, então o aviso aparece só dentro da prévia. Proposta: evento `{type:'info', hasText:false}` (ou campo em `pages`).
4. **Tema.** A prévia usa os tokens padrão (Sinal), não o tema do usuário. Proposta: tema validado na query da página.
5. **Sem "ir ao acerto N".** O clique no resultado vai à página e todos os acertos dela ficam marcados, sem destaque do atual. Proposta: `goTo` com `match`.
6. **Momento do `ready`.** É emitido quando o documento carregou, não só com o listener instalado. Comandos que chegam antes ficam na fila e valem depois.
7. **pdf.js 6 não tem mais `isEvalSupported`.** A garantia vem do CSP sem `unsafe-eval`. `enableScripting` não se aplica, porque nada cria AnnotationLayer; o sandbox/quickjs nem é copiado.
8. Localizar (que confirma por `showMessageBox`) e os estados `missing`/`busy`/`changed` não estão no smoke. A UI deles é só a faixa com a ação.

## Pendências
- Seleção no TXT só cobre as linhas renderizadas (virtualização).
- A busca no PDF espera o texto de todas as páginas: em PDF grande, a lista demora.
- Smoke: ver abaixo.

## Build e smoke
- `node scripts/build.mjs` completo passou.
  - `out/file-viewer` tem `index.html`, os assets do vite (worker `.mjs`, chunk do pdf.js, CSS) e `pdfjs/{cmaps (169), standard_fonts, iccs, wasm (3 .wasm + 2 fallbacks, sem quickjs)}`.
  - Todos os nomes passam no filtro de segmento de `views.ts:respond`. Os `LICENSE*` sem extensão dão 403, o que não importa, porque nada os busca.
- O bloco do smoke também cobre Maximizar: a webview preenche o corpo, a página continua desenhada e Restaurar devolve.
- A grade não entra no smoke, porque perturbaria as asserções de 4 cards do B1. O card é o mesmo nó do React Flow, como o Portal.
- **Smoke não rodado:** o lado main ainda não tinha terminado (sem relatório do Codex). Por isso o comportamento do visualizador em execução **não está verificado**: worker do pdf.js sob o CSP, camada de texto e marcas, virtualização. Só os módulos puros e o build estão provados.
