# S4: cria amostras realistas com o próprio Office, em instâncias COM próprias e invisíveis.
$ErrorActionPreference = 'Stop'
$dir = Join-Path $PSScriptRoot 'samples'; New-Item -ItemType Directory -Force $dir | Out-Null
if (Get-Process WINWORD,EXCEL,POWERPNT -ErrorAction SilentlyContinue) { throw 'Office do usuário aberto: abortar' }

if (-not $env:SKIPWORD) {
$w = New-Object -ComObject Word.Application; $w.Visible = $false; $w.DisplayAlerts = 0
try {
  $d = $w.Documents.Add()
  $s = $w.Selection
  $s.Style = $d.Styles.Item(-2); $s.TypeText('Relatório Trimestral'); $s.TypeParagraph()
  $s.Style = $d.Styles.Item(-1)
  $s.Font.Bold = 1; $s.TypeText('Resumo: '); $s.Font.Bold = 0
  $s.TypeText('O faturamento cresceu 12% em relação ao trimestre anterior, com destaque para a região Sul.'); $s.TypeParagraph()
  $s.TypeText('A equipe recomenda ampliar o orçamento de marketing no próximo trimestre.'); $s.TypeParagraph()
  $t = $d.Tables.Add($s.Range, 3, 2); $t.Borders.Enable = 1
  $t.Cell(1,1).Range.Text = 'Região'; $t.Cell(1,2).Range.Text = 'Receita'
  $t.Cell(2,1).Range.Text = 'Sul'; $t.Cell(2,2).Range.Text = 'R$ 1.200.000'
  $t.Cell(3,1).Range.Text = 'Norte'; $t.Cell(3,2).Range.Text = 'R$ 800.000'
  $s.EndKey(6) | Out-Null; $s.TypeParagraph()
  $s.TypeText('Conclusão: manter a estratégia atual.')
  $d.Sections.Item(1).Headers.Item(1).Range.Text = 'Empresa Exemplo - Confidencial'
  $d.Sections.Item(1).Footers.Item(1).PageNumbers.Add() | Out-Null
  $d.SaveAs2((Join-Path $dir 'relatorio.docx'), 16)
  $d.ExportAsFixedFormat((Join-Path $dir 'relatorio.pdf'), 17)
  $d.Close(0)
} finally { $w.Quit(); [void][Runtime.InteropServices.Marshal]::ReleaseComObject($w) } }

$x = New-Object -ComObject Excel.Application; $x.Visible = $false; $x.DisplayAlerts = $false
try {
  $b = $x.Workbooks.Add(); $sh = $b.Worksheets.Item(1); $sh.Name = 'Vendas'
  $sh.Range('A1').Value2 = 'Produto'; $sh.Range('B1').Value2 = 'Qtd'; $sh.Range('C1').Value2 = 'Preço'; $sh.Range('D1').Value2 = 'Total'
  $rows = @(@('Caneta',10,2.5),@('Caderno',4,15),@('Grampeador',2,30))
  for ($i=0; $i -lt 3; $i++) { $r=$i+2; $sh.Cells.Item($r,1).Value2=[string]$rows[$i][0]; $sh.Cells.Item($r,2).Value2=[double]$rows[$i][1]; $sh.Cells.Item($r,3).Value2=[double]$rows[$i][2]; $sh.Cells.Item($r,4).Formula="=B$r*C$r" }
  $sh.Range('A5').Value2 = 'Soma'; $sh.Range('D5').Formula = '=SUM(D2:D4)'
  $sh.Range('A1:D1').Font.Bold = $true; $sh.Range('C2:D5').NumberFormat = '#,##0.00'
  $s2 = $b.Worksheets.Add([Type]::Missing, $sh); $s2.Name = 'Resumo'; $s2.Range('A1').Value2 = 'Total geral'; $s2.Range('B1').Formula = '=Vendas!D5'
  $b.SaveAs((Join-Path $dir 'planilha.xlsx'), 51); $b.Close($false)
} finally { $x.Quit(); [void][Runtime.InteropServices.Marshal]::ReleaseComObject($x) }

$p = New-Object -ComObject PowerPoint.Application
try {
  $pr = $p.Presentations.Add(0)
  $s1 = $pr.Slides.Add(1, 1); $s1.Shapes.Item(1).TextFrame.TextRange.Text = 'Resultados do Trimestre'; $s1.Shapes.Item(2).TextFrame.TextRange.Text = 'Apresentação para a diretoria'
  $s2 = $pr.Slides.Add(2, 2); $s2.Shapes.Item(1).TextFrame.TextRange.Text = 'Destaques'; $s2.Shapes.Item(2).TextFrame.TextRange.Text = "Faturamento +12%`rRegião Sul em alta`rMarketing ampliado"
  $s2.NotesPage.Shapes.Item(2).TextFrame.TextRange.Text = 'Falar do Sul primeiro.'
  $pr.SaveAs((Join-Path $dir 'apresentacao.pptx'), 24); $pr.Close()
} finally { $p.Quit(); [void][Runtime.InteropServices.Marshal]::ReleaseComObject($p) }

[IO.File]::WriteAllText((Join-Path $dir 'notas.txt'), "Lista de tarefas`r`n- Ligar para o fornecedor`r`n- Revisar contrato`r`n- Enviar relatório até sexta`r`n", (New-Object Text.UTF8Encoding $true))
Get-ChildItem $dir | select Name,Length
