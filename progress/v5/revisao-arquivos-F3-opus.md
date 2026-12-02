# F3 · lado prévia e renderer (Opus) · 2026-11-27

Sem commit. Typecheck limpo; testes do que toquei passando (46).

**Smoke**: o `scripts/smoke.mjs` completo para antes da F3, no passo "Capturar fixture de entrega" do menu Dev (Legado, linha ~787: o botão Dev não aparece). A falha não tem relação com Arquivo, e o Codex investiga o mesmo ponto em `.cache/f3-focus.mjs`. Uma cópia com só esse passo removido (`.cache/f3-smoke.mjs`, fora do repositório) passou inteira, **exit 0**, sobre o build com o trabalho do Codex: F1, F1b, F2 e os passos novos da F3. O `.doc` abriu como "formato antigo", com Abrir no aplicativo e sem prévia. Ajustes do próprio smoke: o aviso de arraste é procurado em qualquer Canvas (cada projeto aberto tem o seu) e o alerta de erro é fechado depois do teste de arraste, porque ele empurra o Canvas e deslocava os passos da grade.

## O que foi feito
1. **DOCX** (`src/file-viewer/docx-view.ts`, `flow-view.ts`, `marks.ts`). Usa docx-preview **0.4.1 exata** (Apache-2.0, depende só de jszip 3.10.2 MIT/GPL; sem fetch nem XHR no bundle; `new Function` só no polyfill de setImmediate, que a CSP barra). O ZIP passa antes pelo `OfficeZip` do extrator (limites, cifra), e só depois pelo parser. Opções:
   - `renderChanges` ligado, com CSS próprio para `ins`/`del`.
   - `renderAltChunks` desligado: o padrão renderia HTML embutido num iframe com `srcdoc`.
   - `renderComments` desligado: comentários ficam para a F5.
   - Links sem `href`, com o destino no title; clique anulado na captura; `#marcador` rola dentro da página.
   - Imagens vinculadas de fora contadas pelos rels de todas as partes, com aviso na página ("1 imagem vinculada de fora do arquivo não foi carregada").
   - Rótulo fixo no card: "Visualização aproximada: a paginação pode diferir do Word".
   - Zoom por CSS `zoom`, ajuste à largura pela página mais larga, busca com lista e acerto atual (CSS Custom Highlights, sem reescrever o DOM do documento), seleção.
   - Navegação por parágrafo.
2. **PPTX** (`pptx.ts` puro, `pptx-view.ts`). Lê o OOXML pelo `OfficeZip` na página isolada.
   - Ordem da `p:sldIdLst` pelos rels, com slide oculto marcado.
   - Título pelo placeholder title/ctrTitle; sem placeholder, por forma chamada Título/Title (é o caso do arquivo real).
   - Textos de grupos e tabelas (linhas "a | b"); notas do placeholder body e de formas livres.
   - "Fora desta visualização: N imagens, N gráficos". Card com "Somente texto e notas dos slides" e o botão **Abrir no PowerPoint** em destaque.
   - Busca e navegação por slide; acerto nas notas listado como "Slide N · notas".
3. **TXT** (`txt-wrap.ts`, `txt-doc.ts`). A quebra de linha vem ligada.
   - Linhas em blocos de 200, no fluxo normal. Só os blocos próximos da área visível têm DOM, medido de verdade; nada é posicionado por conta de colunas, então nenhuma linha sobrepõe outra.
   - Número só na primeira linha visual.
   - O alternador "Quebrar linhas" troca de vista mantendo linha, zoom e busca. Sem quebra, a vista F1 continua igual.
4. **Estados**. O Codex criou os seis estados em `file-state.ts`; reescrevi os textos de formato antigo, macro, senha e proteção, todos com Abrir no aplicativo. O card não reserva prévia em estado bloqueado. `unitName`/`unitStep` cobrem Parágrafo e Slide com o gênero certo ("Próximo parágrafo").
5. **Arrastar** (`src/renderer/canvas/file-drop.ts`, `Canvas.tsx`).
   - O roteamento por extensão vem antes da importação: um `.json` continua indo para o Studio; pdf/txt/docx/pptx/doc/ppt/docm/pptm vão para `fileOpenDropped` em cascata (até 8); `.xlsx` recebe recusa própria.
   - Durante um arrasto do SO, `body.os-file-drag` deixa só a prévia de Arquivo e o terminal transparentes ao ponteiro. Portal e componentes continuam donos do próprio drop (upload num site, componente que aceita arquivo), como na T7. Sobre os demais cards, o aviso "Solte fora dos cards para abrir o arquivo" acompanha o cursor, com `dropEffect=none`.
   - Menu: "Arquivo (PDF, Word, PowerPoint, TXT)".
6. **Testes**: `office.test.ts` (PPTX com xmldom, numeração DOCX, linhas da quebra, `wrap`, rótulos), `file-drop.test.ts` e casos novos em `file-state.test.ts`. O smoke ganhou fixtures DOCX e PPTX geradas em código (zip sem compressão) e passos para quebra de linha, DOCX, PPTX, `.doc` bloqueado e arraste sintético.

## Acréscimos ao protocolo (para dobrar no 6.6)
- `FileViewCommand`: `{type:'wrap', on:boolean}` (só TXT). O card reenvia em cada `ready` quando desligado.
- `FileViewEvent.error.code`: `limit_exceeded` (a guarda da página recusou o ZIP).
- `searchResults.matches[].label?: string` (até 40). Vale "Tabela N" no DOCX e "Slide N · notas" no PPTX; o card mostra o rótulo no lugar de "Unidade N".
- DOCX e PPTX marcam o acerto com CSS Highlights (`stcore-hit`, `stcore-current`), não com `mark.hit.current` (regra da F1b, que continua valendo para PDF e TXT).
- A prévia importa `src/file-extractor/zip.ts` (`OfficeZip`). Se o Codex mudar essa API, a prévia quebra no typecheck.

## Alinhamento com a seção F3 do Codex
- "Parágrafo N" do card = `path:"p:N"` do CLI (parágrafos do corpo fora de tabela), **não** `anchor.number`, que é o ordinal de paginação e conta células também. "Tabela N" = `table:N`, com tabelas aninhadas numeradas em profundidade como no extrator. Slide N = `slide:N`.
- Conferido no DOCX real por contagem independente do XML: 59 = 59, e p20 e p30 têm o mesmo texto no card e no XML. **Não** conferi por `stcore file read` (pediria sessão de agente).
- Divergência possível: docx-preview descarta parágrafos de corpo dentro de `customXml`, `ins` ou `moveTo` de nível de bloco, que o extrator conta. Num documento assim, o card mostra menos conteúdo e a numeração desliza. Não acontece nos arquivos testados.

## Bancada (app construído, instância isolada pelo driver, capturas por `capturePage`)
Cópias em `.cache/live/f3/files`; originais intocados. O Word não estava aberto: exportei a cópia para PDF numa instância própria invisível (`AutomationSecurity=3`, somente leitura) e comparei lado a lado com o PDF no card de PDF. Numa segunda execução do script de fixture, um erro deixou a instância órfã; encerrei-a (só ela existia) e confirmei 0 processos WINWORD ao fim. Capturas `01`–`11` em `.cache/live/f3/`.

**DOCX real** (2 MB, só texto, listas, código, fontes embutidas; sem tabela, imagem, cabeçalho, caixa de texto ou alterações):
- Fontes embutidas (Inter, Merriweather, RobotoMono), títulos, negrito/itálico, listas com marcador e numeradas, bloco de código colorido: praticamente iguais ao Word.
- **Paginação**: o Word dá 3 páginas; o docx-preview mostra **uma folha contínua** (sem quebras explícitas no arquivo não há onde quebrar).
- **Entrelinha** mais apertada que no Word: o estilo pede 1,25 e espaços depois, e a prévia fica mais compacta.
- **Recuo dos marcadores** menor que no Word.

**DOCX gerado pelo Word para cobrir o resto** (rotulado `rico-gerado.docx`, não é do usuário):
- **Cabeçalho**: sai certo.
- **Rodapé**: o texto sai, mas o **número de página** fica numa linha à esquerda, não onde o Word põe.
- **Tabela**: bordas e sombreamento certos; **largura menor** e linhas mais altas que no Word.
- **Numeração**: certa, com recuo diferente.
- **Imagem incorporada**: tamanho e posição certos.
- **Caixa de texto flutuante**: **errada**. Sem borda, fora da posição e com aparência de título grande (azul, 2× maior).
- **Alterações controladas**: aparecem (inserção verde sublinhada, exclusão vermelha riscada). O PDF do Word sai sem marcação, então ali não há comparação.
- **Link**: inerte, com o destino no title.

**Não exercitado**: comentários (desligados), notas de rodapé (desenhadas, mas fora da busca e das unidades; o mesmo vale para cabeçalho e rodapé), SmartArt e gráficos em DOCX, documento com várias seções e orientação mista, imagem externa num arquivo real (só a fixture do smoke).

**PPTX real** (6 slides; as notas existem mas estão vazias, então só a fixture cobre notas): todos os títulos (por nome de forma), textos, acentos e símbolos (±, ×, R$), a tabela em linhas e "1 gráfico" e "2 imagens" fora da visualização. Formas sem texto não são contadas. A comparação com o PowerPoint ficou só por XML (sem COM, decisão 3).

**docx-preview serve como padrão?** Serve para a promessa da v1, "visualização aproximada": texto, estilos, listas, tabelas simples, imagens inline, cabeçalho e alterações saem legíveis e fiéis o bastante para ler e buscar. Não serve para julgar layout: sem paginação do Word, entrelinha e larguras diferentes, caixas de texto e objetos flutuantes errados. Mantenho o rótulo fixo e o Abrir no aplicativo à vista.

**Arrastar de verdade do Explorer não foi testado.** Só eventos sintéticos: aviso sobre o card, `.docx` roteado para o caminho do card, que recusa por não ter caminho (File criado em JS), `.xlsx` recusado e `.json` indo para a importação. Um arrasto real do Explorer, que passa por `webUtils.getPathForFile`, fica para o aceite do usuário.

## Observações
- Violei a regra "TS só por Edit/Write" em dois arquivos: os casos novos de `file-state.test.ts` (heredoc + sed no import) e o rótulo do menu em `ComponentMenu.tsx` (sed). O conteúdo de ambos está conferido; o resto foi por Edit/Write.
- Defeito achado e corrigido na bancada: ao alternar a quebra, a vista antiga, já destacada, continuava reportando posição e o card pulava para a última linha.
- Na quebra de linha, a linha atual de um bloco ainda não desenhado é estimada até ele entrar na área visível. `goTo` sempre desenha o bloco antes de rolar.
- `package.json`: `docx-preview` 0.4.1 (dependência) e `@xmldom/xmldom` 0.8.15 (devDependency, já estava na árvore via electron-builder, só para os testes).
