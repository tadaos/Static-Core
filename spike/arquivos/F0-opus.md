# F0 / S4: edição sem Python, ida e volta por formato (Opus, 2026-11-27)

Pergunta: num Windows de escritório sem Python, um agente edita uma cópia de docx/xlsx/pptx/pdf/txt de modo que o Office
abra sem reparo e o resto fique preservado? Eu fiz o papel do agente, só com Windows PowerShell 5.1 + .NET.
Scripts e arquivos em `spike/arquivos/s4/`: `make-samples.ps1` (amostras criadas pelo próprio Office), `edit.ps1`,
`calcchain-fix.ps1`, `pdf-annot.ps1` (receitas, PS 5.1), `validate.ps1` (Office por COM, pwsh 7), `out/` (resultados).
Nada em src/ nem em package.json.

## 1. Ambiente
| Item | Nesta máquina | Garantido num Windows 10/11 de escritório? |
|---|---|---|
| Windows PowerShell 5.1 | 5.1.26100 | **sim** (vem com o Windows) |
| PowerShell 7 | 7.6.10 | não |
| System.IO.Compression (ZipArchive) | .NET Framework 4.x | **sim**, mas no 5.1 exige `Add-Type -AssemblyName System.IO.Compression, System.IO.Compression.FileSystem` |
| Node | v24 (instalado à parte) | **não**. O Claude Code nativo é um `claude.exe` único (403 MB) e não põe `node` no PATH. O Codex via npm exige Node, mas isso não serve de garantia |
| Python | existe (C:\Python311), **não usado** | não |
| Office | M365 Home 16.0.20625 x64, Click-to-Run, **"Produto Não Licenciado"** | provável, sem garantia |
| ExecutionPolicy | LocalMachine RemoteSigned; LanguageMode FullLanguage | o padrão do cliente é Restricted; GPO e AppLocker/WDAC podem impor **Constrained Language**, que bloqueia `Add-Type` e chamadas .NET e quebra toda a receita (não testado aqui) |

Não havia Office do usuário aberto em nenhum momento. Todo COM rodou em instância própria e invisível, e só matei processos
com `/Automation` iniciados por mim.

## 2. Resultado por formato
**DOCX: PASSOU.** Via ZipArchive em modo Update, trocando só `document.xml` e a rels e somando `comments.xml` e o
content type, mais: `w:del`/`w:ins` (12% → 15%), um parágrafo novo rastreado (marca de parágrafo com `w:rPr/w:ins`) e um
comentário nativo com intervalo. O Word abriu sem reparo, por COM com `OpenAndRepair=false`: 3 revisões de autor
"Claude", 1 comentário ancorado no trecho certo, cabeçalho e tabela intactos, e 16 de 19 partes byte-idênticas ao original.
Controle negativo: o mesmo arquivo com XML quebrado o Word **recusou** ("Erro no Word ao tentar abrir"), então o
validador acusa corrupção de fato.

**XLSX: PASSOU (com receita).** Mudei um valor (C2), um texto via `t="inlineStr"` (sem mexer em `sharedStrings`) e uma
fórmula (D5 `SUM(D2:D4)*0.9`, sem `<v>` em cache), e pus `fullCalcOnLoad="1"` em `calcPr`. O Excel abriu e recalculou:
D2=30, D5=135, e `Resumo!B1`=135 (referência entre abas). Formatação e negrito preservados; 12 de 14 partes intactas.
Controles: (a) uma fórmula listada no `calcChain.xml` virou constante → o Excel **não abriu** (com DisplayAlerts
desligado, falha em vez de reparar); a mesma edição apagando `calcChain.xml`, a rel e o override abriu. (b) Sem
`fullCalcOnLoad`, o Excel mostrou o total **antigo** em cache (D5=145 com D4 alterado). Consequência para o plano: a
proposta de agente muitas vezes não traz valor em cache, e a grade/diferença do card (SheetJS) vai mostrar a fórmula
sem valor. Exibir "recalculado ao abrir no Excel", nunca vazio nem zero.

**PPTX: PASSOU (só troca de texto).** Troquei o texto de um item do slide 2 em `slide2.xml`. O PowerPoint abriu, as
notas foram preservadas e 45 de 46 partes ficaram intactas. Limite: a troca literal só funciona com o trecho inteiro num
`<a:r>`. Texto quebrado em runs (formatação, correção ortográfica) faz a receita falhar de forma segura (`Replace-Once`
lança erro). Slide novo, layout e imagens não foram testados e ficam fora.

**TXT: PASSOU.** Ler bytes, detectar BOM, editar e gravar com o mesmo BOM e o mesmo fim de linha (CRLF preservado).

**PDF: PARCIAL.**
- Editar texto: **FALHOU por natureza.** O PDF do Word usa fontes subconjunto Identity-H, então não há como trocar
  palavras sem ferramenta de fontes.
- Anotar: **PASSOU.** Atualização incremental: bytes originais idênticos (prefixo conferido) e anexo no fim com nota
  `/Text` e caixa `/FreeText` em UTF-16, página reescrita com `/Annots` e xref clássica com `/Prev`. Funcionou no arquivo
  híbrido do Word (xref stream + clássica). O pdf.js (o visualizador do plano) leu o texto intacto e as 2 anotações com
  autor e conteúdo.
- Frágil: falha se a página estiver em object stream (comum em PDFs de outros geradores; a receita recusa), com árvore
  de páginas aninhada, com `/Annots` indireto, ou com PDF assinado (o anexo invalida a assinatura visualmente). Também
  sem `/AP`: o FreeText pode não aparecer em todo leitor.
- Não validei no Edge nem no Acrobat (exige olho humano).

## 3. Armadilhas reais que o agente vai cair (para a skill)
1. `Expand-Archive`/`Compress-Archive` (5.1) grava os nomes com `\` (`word\document.xml`) e recusa a extensão .docx. O
   Word tolerou nesta máquina, mas é pacote fora da especificação. **Proibir**; usar ZipArchive Update e trocar só a parte.
2. Script .ps1 UTF-8 **sem BOM** é lido como ANSI no 5.1, e os acentos dos trechos viram `Ã§`: o replace não acha nada.
   Gravar .ps1 com BOM, ou mandar o comando inline.
3. Função com nome curto colide com alias embutido: `RP` = `Remove-ItemProperty`. Sem stdin, o comando **travou**
   esperando um parâmetro. Usar nomes Verb-Noun únicos e rodar com stdin nulo.
4. `[ordered]@{}` com chave inteira é tratado como índice (ArgumentOutOfRange). Usar chave string.
5. XML: gravar UTF-8 sem BOM; editar por substituição exata e única (falhar se 0 ou >1 ocorrências); não reformatar o XML.
6. Automação do Office pode travar num diálogo invisível. Meu primeiro `make-samples` sob 5.1 travou com o Word em
   `/Automation`, causa não determinada (licença/primeira execução?). Todo uso de COM precisa de prazo e matar só o PID
   próprio. O PowerPoint por COM **se anexa à instância do usuário** se houver uma: nunca automatizar com o Office do usuário aberto.

## 4. Marca de origem (Zone.Identifier, ZoneId=3)
- Abrir pelo shell (= "Abrir no aplicativo"): Word e Excel abriram em **Modo de Exibição Protegido** (título conferido).
  Com o atributo somente leitura e sem marca: Word "[Somente Leitura]", editável só por Salvar como.
- `Documents.Open` por COM **ignora** o Modo Protegido: abriu normal. Não serve de prova do que a pessoa vê.
- Propagação: `Copy-Item`, `File.Copy` e `fs.copyFile` (CopyFile) **levam** a marca; ZipArchive Update a mantém na cópia
  de trabalho; ler bytes e gravar (o "copiar pelo handle" do main) **perde** a marca.
- Consequência: proposta derivada de um anexo de e-mail chega ao Word sem marca e abre editável. Recomendo que o main
  copie o Zone.Identifier do original para a cópia temporária de "Abrir proposta" e para "Salvar como cópia".

## 5. Receita recomendada para a skill (sem Python, PowerShell 5.1)
- Trabalhar só na cópia de `stcore file copy`. Comandos inline em `powershell.exe -NoProfile` (ou .ps1 com BOM),
  `Add-Type` das duas assemblies, `ZipFile.Open(path,'Update')`, ler a parte, substituir de forma exata e única, apagar e
  recriar só essa entrada, `Dispose`.
- DOCX: editar por `w:ins`/`w:del` com `w:author` = nome do agente; comentário = `comments.xml` + rel + override +
  `commentRangeStart/End/commentReference`; nunca apagar parágrafo sem `w:del`.
- XLSX: texto por `inlineStr`; ao mudar valor ou fórmula, `fullCalcOnLoad="1"`; ao remover ou converter fórmula, apagar
  `calcChain.xml` + rel + override; não mexer em `sharedStrings`.
- PPTX: só trocar texto dentro de um `<a:r>`; se o trecho estiver dividido, reportar em vez de reescrever o parágrafo.
- TXT: preservar BOM e EOL.
- PDF: não editar; no máximo anotação incremental, e só se o S4 virar ferramenta do staticCore (ver corte).
- Se a sessão estiver em Constrained Language ou o `Add-Type` falhar: parar e dizer à pessoa, sem improvisar.

## 6. O que cortar ou ajustar na matriz do plano
- **PDF, proposta de edição: cortar da v1.** Fica "ler e anotar" com as observações do staticCore. Anotação nativa em
  PDF é viável, mas como receita de agente em PowerShell é frágil por gerador. Se voltar, que seja ferramenta do
  próprio staticCore (processo isolado), não script do agente.
- **PPTX, proposta: restringir a "trocar texto existente"**, dito na skill; slides, layout e imagens fora.
- **XLSX, diferença de células:** tratar "fórmula sem valor salvo" como estado próprio.
- **DOCX e TXT: mantêm "sim".**
- Plano: acrescentar a propagação do Zone.Identifier (item 4) e a checagem de Constrained Language no aceite da F5.

## 7. Limites desta prova
Amostras pequenas geradas pelo próprio Office. Faltam arquivos reais de escritório: docx com campos, sumário, controle
de alterações preexistente ou de outro editor; xlsx com tabelas, nomes ou pivô; pptx com runs quebrados. Validação
visual humana não feita. Office não licenciado. Constrained Language e GPO não testados. Repetir a ida e volta com 3
arquivos reais do usuário antes de fechar a F5.
