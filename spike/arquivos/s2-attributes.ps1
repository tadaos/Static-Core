param([Parameter(Mandatory)][string]$LiteralPath)
$ErrorActionPreference = 'Stop'
$clock = [Diagnostics.Stopwatch]::StartNew()
$bits = [int][IO.File]::GetAttributes($LiteralPath)
$first = $clock.Elapsed.TotalMilliseconds
$clock.Restart()
for ($i = 0; $i -lt 100; $i++) {
    if ([int][IO.File]::GetAttributes($LiteralPath) -ne $bits) { throw 'Atributos mudaram durante a sondagem' }
}
[pscustomobject]@{
    bits = ('0x{0:X8}' -f $bits)
    reparse = [bool]($bits -band 0x400)
    offline = [bool]($bits -band 0x1000)
    recallOnOpen = [bool]($bits -band 0x40000)
    pinned = [bool]($bits -band 0x80000)
    unpinned = [bool]($bits -band 0x100000)
    recallOnDataAccess = [bool]($bits -band 0x400000)
    firstMs = [Math]::Round($first, 3)
    warmMeanMs = [Math]::Round($clock.Elapsed.TotalMilliseconds / 100, 3)
} | ConvertTo-Json -Compress
