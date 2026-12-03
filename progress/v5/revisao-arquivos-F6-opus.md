# F6 · lado prévia e renderer: XLSX (Opus, 2026-12-02)

Sem commit. Nada em `src/main`, `src/preload`, `src/cli` nem `src/file-extractor`. O typecheck global estava limpo na última rodada. `vitest` de `src/renderer`, `src/file-viewer` e `packages`: todos passam.

**Smoke (uma rodada, falhou no meu bloco).** Tudo antes do bloco XLSX passou: F1 a F3, Portal e o `.csv` recusado. O bloco parou em "Grade do XLSX" com `missing:0`, um bug real: sem `sheetStubs`, o SheetJS descarta a célula com `<f>` e sem `<v>`. Corrigi lendo com stubs (`t:'z'` com fórmula conta como "sem valor salvo", e o `v:0` que o SheetJS inventa é ignorado). Fiz teste de unidade e conferi na bancada um arquivo com `<f>` sem `<v>`, que mostrou 1 célula "sem valor salvo". O smoke **não** foi rodado de novo (limite de uma rodada), então o bloco XLSX do card e o que vem depois dele no smoke continuam sem execução completa.

## Feito
- **SheetJS CE 0.20.3**, do tarball oficial, com versão exata. `integrity` sha512 no lock e SHA-256 conferido. Licença Apache-2.0, sem NOTICE, copiada para `out/file-viewer/sheetjs/LICENSE` pelo `build.mjs`. Versão, URL e hashes estão no contrato (subseção "F6 · Prévia XLSX").
  - Só o worker da página isolada usa o SheetJS (`xlsx-worker`, 372 KB). Conferido no build com dois marcadores (`Sh33tJ5` e `unrecognized character`): os dois aparecem no worker e em nenhum arquivo de `out/renderer` nem de `out/main`.
- **Grade** (`src/file-viewer/xlsx-{cells,model,view,worker}.ts`):
  - **Leitura.** Antes do SheetJS, a página confere o ZIP com o `OfficeZip` do extrator e expande todas as partes dentro dos limites. A leitura roda num worker com prazo de 25 s.
  - **Limites.** 100 mil linhas por aba e 1 milhão de células. Quando corta, a aba diz até onde mostra.
  - **Desenho.** Só o que está na tela é desenhado, com cabeçalhos fixos, larguras e alturas do arquivo (linha e coluna ocultas ficam com 0) e células mescladas.
  - **Cores e alinhamento.** Desenha o preenchimento sólido RGB, inclusive em célula vazia com estilo, com texto branco sobre fundo escuro. O alinhamento segue o tipo do valor, e o texto transborda para células vazias.
  - **Linhas de grade.** Seguem o `showGridLines` do arquivo.
  - **Formatos.** Número e data como salvos, em pt-BR: `R$ 4.500,00`, `5,0%`, formato 14 como dd/mm/aaaa, VERDADEIRO/FALSO, `#N/D`.
    - O formato `R$ …` sem aspas, que o Google Sheets grava e o SheetJS recusava, é corrigido.
    - `dd.mm.yyyy` também.
  - **Barra de fórmula.** Mostra a fórmula (`ƒx =…`, matriz `{…}`) separada de "Valor salvo: R$ 29.969,50 (29969,5)". Sem valor salvo aparece "Sem valor salvo: o Excel calcula ao abrir", também na própria célula.
  - **Links.** Ficam inertes, com o destino na barra.
  - **Abas e navegação.** Abas embaixo, com "(oculta)" para abas ocultas ou muito ocultas. A barra do card navega por aba ("Aba N/M").
  - **Busca, zoom e teclado.** Busca em todas as abas, com rótulo `Aba!A1` limitado a 40 caracteres. Zoom e setas, Enter e Tab movem a seleção.
  - **Fora desta grade.** Uma nota por aba lista gráficos, imagens, formas, tabelas formatadas, comentários, formatação condicional, listas de validação e painéis congelados.
- **Transporte** (`packages/protocol/file.ts`, acréscimos opcionais): `goTo {cell?, sheet?}` e `selection {cell?, sheet?}`. O renderer agora envia nas seleções de XLSX o nome da aba e o endereço A1.
- **Card:**
  - **Âncora.** Segue o contrato: `cell`, número da linha, `Aba!A1` e `quote:''`. O main confere o trecho contra o valor cru, que é diferente do texto formatado da grade.
  - **Observações.** Mostram "Célula Aba!A1" e, sem célula selecionada, "Clique numa célula…". O clique na observação leva à célula. O rodapé mostra a célula selecionada.
  - **Abrir no Excel.** Está no aviso do formato, na barra, no menu e nos estados bloqueados. Há textos próprios de planilha para .xls, macros (.xlsm), senha, proteção, inválido e grande demais. O menu agora diz "Arquivo (PDF, Word, Excel, PowerPoint, TXT)".
  - **Diferença de células da proposta.** Lista "N células alteradas (mostrando M)", cada linha com antes e depois (fórmula e valor salvo) e o aviso "valor recalculado ao abrir no Excel". O clique mostra a proposta e vai à célula quando ela fica pronta.
  - **Pedidos.** Usam `fileAgentRequests` e `onFileAgentRequestChanged`. A consulta a cada 3 s saiu. Ao remontar, a faixa volta com o pedido mais recente se ainda estiver aberto ou tiver terminado há menos de 10 minutos. Pedido fechado pela pessoa não volta enquanto o card estiver montado.
- **Smoke:**
  - Caso novo do card XLSX com fixture gerada: grade, mescla, sem valor salvo, abas, busca `Resumo!A1`, clique em célula com fórmula e valor separados, observação ancorada e volta à célula.
  - O caso "planilha recusada" deixou de valer: agora um `.csv` é recusado, com Excel na lista de aceitos.

## Bancada (cópia em `.cache/f6`, app isolado pelo driver, sem agente)
A planilha real abriu e confere com o arquivo: valores, datas `2026-01-15`, `R$ 4.500,00`, `5,0%`, VERDADEIRO/FALSO, mesclas, faixas azuis de cabeçalho, linhas de grade ocultas, fórmula de B5 com valor salvo e observação na célula C12 salva pelo main. Uma planilha de 80 mil células ficou pronta em 4,5 s e a busca respondeu em 0,8 s.

**O que sai diferente do Excel, sem suavizar:**
- **Fontes.** Nenhuma: nem tamanho, negrito, cor nem família. O título de 16 pt em negrito branco aparece em 11 px normal, e os valores azuis em negrito de 14 pt aparecem pretos e normais. O SheetJS CE não lê fontes.
- **Bordas.** Nenhuma: as 14 do arquivo somem. Também falta o alinhamento do arquivo: centralizado, vertical e quebra de texto.
- **Cores.** Só sai o preenchimento sólido RGB. Cores de tema não saem.
- **Objetos.** O gráfico, a formatação condicional, a tabela formatada (estilo e filtros) e a validação (as caixas de seleção da coluna J) não são desenhados. A nota da aba os lista.
- **Larguras.** São a conta do Excel com Calibri 11 (7 px por dígito). Este arquivo usa Arial e Roboto, então as colunas podem diferir alguns pixels.
- **Fórmulas.** Aparecem como gravadas, em inglês e com vírgula: `IFERROR(SUM(I9:I16), 0)`. O Excel em pt-BR mostra `SEERRO(SOMA(I9:I16); 0)`. Nomes de mês em formatos `mmm` ficam em inglês.
- **Abas ocultas.** Aparecem (marcadas). No Excel, não. A grade abre na aba ativa do arquivo (`activeTab`), como o Excel.
- **Valores dependentes desatualizados na proposta.** Uma proposta gravada com `fullCalcOnLoad` mantém o `<v>` antigo nas fórmulas que dependem das células mudadas. Exemplo: o agente muda G9, e I9 e B5 continuam com os totais antigos. Essas células não entram no `xlsxDiff`, porque o conteúdo delas não mudou. Na Proposta, a grade mostra esses totais antigos como "Valor salvo", e o Excel mostrará outros. Quando o `workbook.xml` pede recálculo (`fullCalcOnLoad` ou `forceFullCalc`), a nota da aba avisa: "O arquivo pede recálculo ao abrir: os valores salvos das fórmulas podem estar desatualizados". A grade continua sem dizer quais células.
- **Lista de células da proposta.** Mostra o valor cru em pt-BR (`29969,5`, VERDADEIRO), sem o formato de número da célula, porque o diff do main não traz o formato.
- **Seleção.** Só uma célula; não há seleção de intervalo.
- **Transbordamento de texto.** É uma estimativa de largura, não a medição do Excel.

## Para o Codex (achados da bancada no main)
- **Possível falso positivo de conteúdo ativo.** XLSX gravado pelo SheetJS 0.20.3 sai como `active_content`. Foram três casos:
  - 200 linhas, como o SheetJS grava;
  - o mesmo arquivo sem `xl/metadata.xml` (parte, override e relação removidos);
  - 250 mil linhas sem `metadata.xml`.

  Logo, a causa não é `metadata.xml`. Restam `docProps`, `theme` ou `styles` como o SheetJS escreve, mas não investiguei. Não abri esses arquivos no Excel, então "o Excel abre sem reparo" é suposição. Arquivos montados à mão, só com as partes mínimas, abrem normalmente.
- **Planilha grande bloqueada inteira.** Acima de 100 mil células, o card fica em `archive_limit` ("grande demais"), sem prévia nem leitura. O limite de 1 milhão da prévia nunca chega a valer pelo card. Se a intenção é que planilhas grandes abram, o limite do extrator não pode bloquear a prévia. Troquei o texto do card nesse caso.

## Limites e o que falta
- **Proposta XLSX ponta a ponta.** Não foi exercitada na bancada (precisaria de um agente com `copy`/`propose`). A lista de células tem só teste de unidade e de render.
- **Captura de tela.** Com webview, o `page.screenshot` do Playwright mostra a prévia deslocada depois de interações. A janela real (`BrowserWindow.capturePage`) está certa. Por isso as capturas da bancada usam `capturePage`.
- **Edições fora do Edit/Write.** Duas trocas em TS foram feitas com python no início, contra a instrução: o padrão de largura de coluna em `xlsx-model.ts` e o campo `fill` em `xlsx-cells.ts`. O conteúdo foi revisado e o resto foi só por Edit/Write.
