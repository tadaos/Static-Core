# S4: PDF sem Python = atualização incremental (bytes originais intactos + anexo no fim) com anotação nativa (nota e caixa de texto).
# Só funciona quando o dicionário da página está fora de object stream; senão o agente deve recusar.
param([string]$In = (Join-Path $PSScriptRoot 'samples\relatorio.pdf'), [string]$Out = (Join-Path $PSScriptRoot 'out\relatorio-proposta.pdf'), [int]$PageIndex = 0)
$ErrorActionPreference = 'Stop'
$latin = [Text.Encoding]::GetEncoding(28591)
$bytes = [IO.File]::ReadAllBytes($In); $s = $latin.GetString($bytes)
function Get-Obj([int]$n) { $m = [regex]::Match($s, "(?<![0-9])$n 0 obj\s*([\s\S]*?)endobj"); if (-not $m.Success) { throw "objeto $n não está em texto plano (object stream?): recusar" }; $m.Groups[1].Value.Trim() }
function Get-PdfText([string]$t) { $b = [Text.Encoding]::BigEndianUnicode.GetBytes($t); '<FEFF' + (($b | ForEach-Object { $_.ToString('X2') }) -join '') + '>' }
$startxref = [int]([regex]::Matches($s, 'startxref\s+(\d+)') | Select-Object -Last 1).Groups[1].Value
$trailer = ([regex]::Matches($s, 'trailer\s*<<([\s\S]*?)>>\s*startxref') | Select-Object -Last 1).Groups[1].Value
$size = [int][regex]::Match($trailer, '/Size\s+(\d+)').Groups[1].Value
$root = [regex]::Match($trailer, '/Root\s+(\d+) 0 R').Groups[1].Value
$info = [regex]::Match($trailer, '/Info\s+\d+ 0 R').Value; $id = [regex]::Match($trailer, '/ID\s*\[[^\]]*\]').Value
$pagesRef = [regex]::Match((Get-Obj $root), '/Pages\s+(\d+) 0 R').Groups[1].Value
$kids = [regex]::Matches([regex]::Match((Get-Obj $pagesRef), '/Kids\s*\[([^\]]*)\]').Groups[1].Value, '(\d+) 0 R')
$pageNum = [int]$kids[$PageIndex].Groups[1].Value     # (árvore com /Pages aninhado: fora do escopo da prova)
$page = Get-Obj $pageNum
$mb = [regex]::Match($page, '/MediaBox\s*\[\s*([\d.\s]+)\]').Groups[1].Value -split '\s+' | Where-Object { $_ } | ForEach-Object { [double]::Parse($_, [Globalization.CultureInfo]::InvariantCulture) }
$top = $mb[3]; $note = $size; $box = $size + 1
$date = "D:20261127120000Z"
$objs = [ordered]@{}
$objs["$note"] = "<< /Type /Annot /Subtype /Text /Rect [500 $($top-90) 520 $($top-70)] /Contents $(Get-PdfText 'Sugiro citar o percentual de crescimento.') /T $(Get-PdfText 'Claude') /M ($date) /Name /Comment /C [1 0.8 0] /F 4 /P $pageNum 0 R >>"
$objs["$box"] = "<< /Type /Annot /Subtype /FreeText /Rect [60 $($top-60) 300 $($top-40)] /Contents $(Get-PdfText 'Revisado por Claude: ver observação') /T $(Get-PdfText 'Claude') /M ($date) /DA (/Helv 10 Tf 0 0 1 rg) /F 4 /P $pageNum 0 R >>"
if ($page -match '/Annots\s*\[') { $newPage = [regex]::Replace($page, '/Annots\s*\[', "/Annots [$note 0 R $box 0 R ", 1) }
elseif ($page -match '/Annots\s+\d+ 0 R') { throw 'Annots indireto: fora do escopo da prova' }
else { $newPage = $page -replace '>>\s*$', "/Annots [$note 0 R $box 0 R] >>" }
$objs["$pageNum"] = $newPage
$sb = New-Object Text.StringBuilder; [void]$sb.Append("`n"); $offsets = @{}
foreach ($k in $objs.Keys) { $offsets[$k] = $bytes.Length + $sb.Length; [void]$sb.Append("$k 0 obj`n$($objs[$k])`nendobj`n") }
$xref = $bytes.Length + $sb.Length
[void]$sb.Append("xref`n0 1`n0000000000 65535 f`r`n")
foreach ($k in ($objs.Keys | Sort-Object { [int]$_ })) { [void]$sb.Append("$k 1`n{0:D10} 00000 n`r`n" -f $offsets[$k]) }
[void]$sb.Append("trailer`n<< /Size $($box+1) /Root $root 0 R $info $id /Prev $startxref >>`nstartxref`n$xref`n%%EOF`n")
$fs = [IO.File]::Open($Out, 'Create'); try { $fs.Write($bytes, 0, $bytes.Length); $tail = $latin.GetBytes($sb.ToString()); $fs.Write($tail, 0, $tail.Length) } finally { $fs.Close() }
"ok página=$pageNum anotações=$note,$box bytes originais preservados=$($bytes.Length)"
