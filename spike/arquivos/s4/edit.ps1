# S4: ida e volta de edição sem Python, só PowerShell 5.1 + .NET (System.IO.Compression), como um agente faria.
# Regra da receita: abrir o pacote em modo Update e trocar só as partes editadas; nunca Expand/Compress-Archive.
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression, System.IO.Compression.FileSystem
$src = Join-Path $PSScriptRoot 'samples'; $out = Join-Path $PSScriptRoot 'out'
New-Item -ItemType Directory -Force $out | Out-Null
$utf8 = New-Object Text.UTF8Encoding $false

function Read-Part($zip, $name) { $e = $zip.GetEntry($name); if (-not $e) { return $null }; $r = New-Object IO.StreamReader($e.Open(), $utf8); try { $r.ReadToEnd() } finally { $r.Close() } }
function Write-Part($zip, $name, $text) {
  $old = $zip.GetEntry($name); if ($old) { $old.Delete() }
  $w = New-Object IO.StreamWriter($zip.CreateEntry($name, [IO.Compression.CompressionLevel]::Optimal).Open(), $utf8); try { $w.Write($text) } finally { $w.Close() }
}
function Replace-Once([string]$text, [string]$old, [string]$new) {
  $i = $text.IndexOf($old); if ($i -lt 0 -or $text.IndexOf($old, $i + 1) -ge 0) { throw "trecho não encontrado uma única vez: $old" }
  $text.Substring(0, $i) + $new + $text.Substring($i + $old.Length)
}
function Open-Copy($name, $copy) { Copy-Item (Join-Path $src $name) (Join-Path $out $copy) -Force; [IO.Compression.ZipFile]::Open((Join-Path $out $copy), 'Update') }

$date = '2026-11-27T12:00:00Z'
# ---------- DOCX: controle de alterações (w:del/w:ins), parágrafo inserido rastreado, comentário nativo ----------
$z = Open-Copy 'relatorio.docx' 'relatorio-proposta.docx'
try {
  $doc = Read-Part $z 'word/document.xml'
  $doc = Replace-Once $doc '<w:r><w:t>O faturamento cresceu 12% em relação ao trimestre anterior, com destaque para a região Sul.</w:t></w:r>' (
    '<w:r><w:t xml:space="preserve">O faturamento cresceu </w:t></w:r>' +
    "<w:del w:id=`"9001`" w:author=`"Claude`" w:date=`"$date`"><w:r><w:delText>12%</w:delText></w:r></w:del>" +
    "<w:ins w:id=`"9002`" w:author=`"Claude`" w:date=`"$date`"><w:r><w:t>15%</w:t></w:r></w:ins>" +
    '<w:r><w:t xml:space="preserve"> em relação ao trimestre anterior, com destaque para a região Sul.</w:t></w:r>')
  # comentário ancorado em "ampliar o orçamento de marketing"
  $doc = Replace-Once $doc '<w:r><w:t>A equipe recomenda ampliar o orçamento de marketing no próximo trimestre.</w:t></w:r></w:p>' (
    '<w:r><w:t xml:space="preserve">A equipe recomenda </w:t></w:r><w:commentRangeStart w:id="0"/>' +
    '<w:r><w:t>ampliar o orçamento de marketing</w:t></w:r><w:commentRangeEnd w:id="0"/>' +
    '<w:r><w:rPr><w:rStyle w:val="Refdecomentrio"/></w:rPr><w:commentReference w:id="0"/></w:r>' +
    '<w:r><w:t xml:space="preserve"> no próximo trimestre.</w:t></w:r></w:p>' +
    # novo parágrafo inteiro como inserção rastreada (marca de parágrafo também rastreada)
    "<w:p><w:pPr><w:rPr><w:ins w:id=`"9003`" w:author=`"Claude`" w:date=`"$date`"/></w:rPr></w:pPr>" +
    "<w:ins w:id=`"9004`" w:author=`"Claude`" w:date=`"$date`"><w:r><w:t>Sugestão: rever a meta da região Norte.</w:t></w:r></w:ins></w:p>")
  Write-Part $z 'word/document.xml' $doc
  Write-Part $z 'word/comments.xml' ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<w:comments xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
    "<w:comment w:id=`"0`" w:author=`"Claude`" w:initials=`"CL`" w:date=`"$date`"><w:p><w:r><w:t>Qual valor? Sugiro citar o percentual.</w:t></w:r></w:p></w:comment></w:comments>")
  $rels = Read-Part $z 'word/_rels/document.xml.rels'
  $rels = Replace-Once $rels '</Relationships>' '<Relationship Id="rIdStc1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments" Target="comments.xml"/></Relationships>'
  Write-Part $z 'word/_rels/document.xml.rels' $rels
  $ct = Read-Part $z '[Content_Types].xml'
  $ct = Replace-Once $ct '</Types>' '<Override PartName="/word/comments.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml"/></Types>'
  Write-Part $z '[Content_Types].xml' $ct
} finally { $z.Dispose() }

# ---------- XLSX: valor, texto (inlineStr), fórmula alterada e nova, recálculo ao abrir ----------
$z = Open-Copy 'planilha.xlsx' 'planilha-proposta.xlsx'
try {
  $sheet = Read-Part $z 'xl/worksheets/sheet1.xml'
  $sheet = [regex]::Replace($sheet, '<c r="C2"([^>]*)><v>[^<]*</v></c>', '<c r="C2"$1><v>3</v></c>')                     # preço 2,5 -> 3
  $sheet = [regex]::Replace($sheet, '<c r="A3"([^>]*?) t="s"><v>\d+</v></c>', '<c r="A3"$1 t="inlineStr"><is><t>Caderno A4</t></is></c>')
  $sheet = [regex]::Replace($sheet, '<c r="D5"([^>]*)><f>SUM\(D2:D4\)</f><v>[^<]*</v></c>', '<c r="D5"$1><f>SUM(D2:D4)*0.9</f></c>')  # fórmula nova, sem cache
  Write-Part $z 'xl/worksheets/sheet1.xml' $sheet
  $wb = Read-Part $z 'xl/workbook.xml'
  if ($wb -match '<calcPr[^>]*fullCalcOnLoad') { } elseif ($wb -match '<calcPr') { $wb = $wb -replace '<calcPr', '<calcPr fullCalcOnLoad="1"' } else { $wb = $wb -replace '</workbook>', '<calcPr fullCalcOnLoad="1"/></workbook>' }
  Write-Part $z 'xl/workbook.xml' $wb
} finally { $z.Dispose() }

# ---------- PPTX: trocar texto de um item do slide 2 ----------
$z = Open-Copy 'apresentacao.pptx' 'apresentacao-proposta.pptx'
try {
  $s2 = Read-Part $z 'ppt/slides/slide2.xml'
  $s2 = Replace-Once $s2 '>Marketing ampliado<' '>Marketing ampliado em 20%<'
  Write-Part $z 'ppt/slides/slide2.xml' $s2
} finally { $z.Dispose() }

# ---------- TXT: preservar codificação (BOM) e fim de linha ----------
$tp = Join-Path $src 'notas.txt'; $raw = [IO.File]::ReadAllBytes($tp)
$bom = $raw.Length -ge 3 -and $raw[0] -eq 0xEF -and $raw[1] -eq 0xBB -and $raw[2] -eq 0xBF
$txt = [IO.File]::ReadAllText($tp); $txt = Replace-Once $txt '- Revisar contrato' '- Revisar contrato (cláusula 4)'
[IO.File]::WriteAllText((Join-Path $out 'notas-proposta.txt'), $txt, (New-Object Text.UTF8Encoding $bom))

# ---------- Controles negativos (o validador precisa acusá-los) ----------
# 1) XML quebrado no document.xml
$z = Open-Copy 'relatorio.docx' 'neg-xml-quebrado.docx'; try { $d = Read-Part $z 'word/document.xml'; Write-Part $z 'word/document.xml' ($d -replace '</w:body>', '<w:p><w:r><w:t>sem fechar</w:r></w:p></w:body>') } finally { $z.Dispose() }
# 1b) xlsx: fórmula listada no calcChain virando constante, sem limpar o calcChain
$z = Open-Copy 'planilha.xlsx' 'neg-calcchain.xlsx'; try { $s = Read-Part $z 'xl/worksheets/sheet1.xml'; Write-Part $z 'xl/worksheets/sheet1.xml' ($s -replace '<f>B4\*C4</f><v>60</v>', '<v>70</v>') } finally { $z.Dispose() }
# 2) caminho "intuitivo": Expand-Archive + Compress-Archive (PowerShell 5.1)
$tmp = Join-Path $out 'neg-expand'; Remove-Item $tmp -Recurse -Force -ErrorAction SilentlyContinue
Copy-Item (Join-Path $src 'relatorio.docx') (Join-Path $out 'neg.zip') -Force; Expand-Archive (Join-Path $out 'neg.zip') $tmp; Remove-Item (Join-Path $out 'neg.zip')
$dp = Join-Path $tmp 'word\document.xml'; [IO.File]::WriteAllText($dp, ([IO.File]::ReadAllText($dp) -replace '12%', '15%'), $utf8)
$neg = Join-Path $out 'neg-compress-archive.zip'; Remove-Item $neg -ErrorAction SilentlyContinue
Compress-Archive -Path (Join-Path $tmp '*') -DestinationPath $neg
Move-Item $neg (Join-Path $out 'neg-compress-archive.docx') -Force; Remove-Item $tmp -Recurse -Force
"PS $($PSVersionTable.PSVersion) ok"; Get-ChildItem $out | Select-Object Name, Length
