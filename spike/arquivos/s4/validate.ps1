# S4: valida as cópias no Office real, em instâncias COM próprias e invisíveis, só leitura. Roda em pwsh 7.
param([string[]]$Only)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression.FileSystem
$src = Join-Path $PSScriptRoot 'samples'; $out = Join-Path $PSScriptRoot 'out'
if (Get-Process WINWORD,EXCEL,POWERPNT -ErrorAction SilentlyContinue | Where-Object { (Get-CimInstance Win32_Process -Filter "ProcessId=$($_.Id)").CommandLine -notmatch '/automation' }) { throw 'Office do usuário aberto: não validar' }

function Compare-Parts($orig, $copy) {
  $a = [IO.Compression.ZipFile]::OpenRead($orig); $b = [IO.Compression.ZipFile]::OpenRead($copy)
  try {
    $hash = { param($e) $m = New-Object IO.MemoryStream; $s = $e.Open(); $s.CopyTo($m); $s.Close(); [Convert]::ToBase64String([Security.Cryptography.SHA256]::HashData($m.ToArray())) }
    $ha = @{}; foreach ($e in $a.Entries) { $ha[$e.FullName] = & $hash $e }
    $hb = @{}; foreach ($e in $b.Entries) { $hb[$e.FullName] = & $hash $e }
    $changed = @($hb.Keys | Where-Object { $ha.ContainsKey($_) -and $ha[$_] -ne $hb[$_] }); $added = @($hb.Keys | Where-Object { -not $ha.ContainsKey($_) }); $gone = @($ha.Keys | Where-Object { -not $hb.ContainsKey($_) })
    "  partes: alteradas=[$($changed -join ', ')] novas=[$($added -join ', ')] removidas=[$($gone -join ', ')] intactas=$($ha.Count - $changed.Count - $gone.Count)/$($ha.Count)"
  } finally { $a.Dispose(); $b.Dispose() }
}

$w = New-Object -ComObject Word.Application; $w.Visible = $false; $w.DisplayAlerts = 0
try {
  foreach ($f in 'relatorio-proposta.docx', 'neg-xml-quebrado.docx', 'neg-compress-archive.docx') {
    $p = Join-Path $out $f; "== $f"
    if ($f -notlike 'neg-*') { Compare-Parts (Join-Path $src 'relatorio.docx') $p }
    try {
      $d = $w.Documents.Open($p, $false, $true, $false, '', '', $false, '', '', 0, 0, $false, $false, 0, $true)
      "  abriu: revisões=$($d.Revisions.Count) comentários=$($d.Comments.Count) tabelas=$($d.Tables.Count) parágrafos=$($d.Paragraphs.Count)"
      foreach ($r in $d.Revisions) { "  rev tipo=$($r.Type) autor=$($r.Author) texto='$($r.Range.Text)'" }
      foreach ($c in $d.Comments) { "  comentário autor=$($c.Author) em='$($c.Scope.Text)' texto='$($c.Range.Text)'" }
      "  cabeçalho='$($d.Sections.Item(1).Headers.Item(1).Range.Text.Trim())' tabela(2,2)='$($d.Tables.Item(1).Cell(2,2).Range.Text.Trim([char]13,[char]7))'"
      $d.Revisions.AcceptAll(); "  após aceitar: '$($d.Paragraphs.Item(2).Range.Text.Trim())'"
      $d.Close(0)
    } catch { "  FALHOU ao abrir: $($_.Exception.Message.Split([Environment]::NewLine)[0])" }
  }
} finally { $w.Quit(); [void][Runtime.InteropServices.Marshal]::ReleaseComObject($w) }

$x = New-Object -ComObject Excel.Application; $x.Visible = $false; $x.DisplayAlerts = $false
try {
  foreach ($f in 'planilha-proposta.xlsx', 'neg-calcchain.xlsx') {
    $p = Join-Path $out $f; "== $f"
    if ($f -notlike 'neg-*') { Compare-Parts (Join-Path $src 'planilha.xlsx') $p }
    try {
      $b = $x.Workbooks.Open($p, 0, $true)
      $v = $b.Worksheets.Item('Vendas'); $r = $b.Worksheets.Item('Resumo')
      "  abriu: nome='$($b.Name)' C2=$($v.Range('C2').Value2) A3='$($v.Range('A3').Value2)' D2=$($v.Range('D2').Value2) D4=$($v.Range('D4').Value2) D5=$($v.Range('D5').Formula) => $($v.Range('D5').Value2) Resumo!B1=$($r.Range('B1').Value2) formato C2='$($v.Range('C2').Text)' negrito A1=$($v.Range('A1').Font.Bold)"
      $b.Close($false)
    } catch { "  FALHOU ao abrir: $($_.Exception.Message)" }
  }
} finally { $x.Quit(); [void][Runtime.InteropServices.Marshal]::ReleaseComObject($x) }

$pp = New-Object -ComObject PowerPoint.Application
try {
  $f = 'apresentacao-proposta.pptx'; $p = Join-Path $out $f; "== $f"
  Compare-Parts (Join-Path $src 'apresentacao.pptx') $p
  try {
    $pr = $pp.Presentations.Open($p, -1, 0, 0)
    "  abriu: slides=$($pr.Slides.Count) slide2='$($pr.Slides.Item(2).Shapes.Item(2).TextFrame.TextRange.Text -replace "`r",' / ')' notas='$($pr.Slides.Item(2).NotesPage.Shapes.Item(2).TextFrame.TextRange.Text)'"
    $pr.Close()
  } catch { "  FALHOU ao abrir: $($_.Exception.Message)" }
} finally { $pp.Quit(); [void][Runtime.InteropServices.Marshal]::ReleaseComObject($pp) }

"== notas-proposta.txt"; $raw = [IO.File]::ReadAllBytes((Join-Path $out 'notas-proposta.txt')); "  BOM=$($raw[0] -eq 0xEF) CRLF=$([Text.Encoding]::UTF8.GetString($raw).Contains("`r`n")) texto: $([IO.File]::ReadAllText((Join-Path $out 'notas-proposta.txt')) -replace "`r`n",' | ')"
