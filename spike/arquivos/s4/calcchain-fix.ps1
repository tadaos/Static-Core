# S4: mesma edição do neg-calcchain, mas removendo o calcChain (parte, relação e content type): Excel reconstrói.
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression, System.IO.Compression.FileSystem
$utf8 = New-Object Text.UTF8Encoding $false
$p = Join-Path $PSScriptRoot 'out\fix-calcchain.xlsx'; Copy-Item (Join-Path $PSScriptRoot 'samples\planilha.xlsx') $p -Force
$z = [IO.Compression.ZipFile]::Open($p, 'Update')
function Read-Part($n) { $r = New-Object IO.StreamReader($z.GetEntry($n).Open(), $utf8); try { $r.ReadToEnd() } finally { $r.Close() } }
function Write-Part($n, $t) { $z.GetEntry($n).Delete(); $w = New-Object IO.StreamWriter($z.CreateEntry($n).Open(), $utf8); try { $w.Write($t) } finally { $w.Close() } }
try {
  Write-Part 'xl/worksheets/sheet1.xml' ((Read-Part 'xl/worksheets/sheet1.xml') -replace '<f>B4\*C4</f><v>60</v>', '<v>70</v>')
  $z.GetEntry('xl/calcChain.xml').Delete()
  Write-Part 'xl/_rels/workbook.xml.rels' ((Read-Part 'xl/_rels/workbook.xml.rels') -replace '<Relationship [^>]*calcChain[^>]*/>', '')
  Write-Part '[Content_Types].xml' ((Read-Part '[Content_Types].xml') -replace '<Override [^>]*calcChain[^>]*/>', '')
} finally { $z.Dispose() }
'ok'
