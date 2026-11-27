$ErrorActionPreference = 'Stop'
$fixture = Join-Path $PSScriptRoot ('.s2-share-' + [Guid]::NewGuid())
[IO.Directory]::CreateDirectory($fixture) | Out-Null
$file = Join-Path $fixture 'source'
$pending = Join-Path $fixture 'pending'

function Expect-WindowsError([scriptblock]$Operation, [int[]]$Allowed = @(32)) {
    try { & $Operation } catch {
        $code = $_.Exception.GetBaseException().HResult -band 0xFFFF
        if ($code -notin $Allowed) { throw }
        return $code
    }
    throw 'Expected file sharing or access error'
}

try {
    [IO.File]::WriteAllText($file, 'AAAA')
    $writer = [IO.File]::Open($file, 'Open', 'Write', 'ReadWrite')
    try {
        $writer.WriteByte(66)
        $writer.Flush()
        $activeWriter = Expect-WindowsError { [IO.File]::Open($file, 'Open', 'Read', 'Read').Dispose() }
        $writer.Write([byte[]](66, 66, 66), 0, 3)
        $writer.Flush()
    } finally { $writer.Dispose() }
    $reader = [IO.File]::Open($file, 'Open', 'Read', 'Read')
    try {
        $newWriter = Expect-WindowsError { [IO.File]::Open($file, 'Open', 'Write', 'ReadWrite').Dispose() }
        [IO.File]::WriteAllText($pending, 'CCCC')
        $replace = Expect-WindowsError { [IO.File]::Move($pending, $file, $true) } @(5, 32)
        $bytes = [byte[]]::new(4)
        $reader.ReadExactly($bytes)
        if ([Text.Encoding]::ASCII.GetString($bytes) -ne 'BBBB') { throw 'Expected complete B revision' }
    } finally { $reader.Dispose() }
    [IO.File]::Move($pending, $file, $true)
    if ([IO.File]::ReadAllText($file) -ne 'CCCC') { throw 'Expected complete C revision' }
    [pscustomobject]@{ activeWriter = $activeWriter; newWriter = $newWriter; replaceWhileReading = $replace; stable = 'BBBB'; afterRelease = 'CCCC' } | ConvertTo-Json -Compress
} finally {
    if ([IO.Path]::IsPathFullyQualified($fixture) -and [IO.Path]::GetDirectoryName($fixture) -eq $PSScriptRoot -and [IO.Path]::GetFileName($fixture).StartsWith('.s2-share-')) {
        Remove-Item -LiteralPath $fixture -Recurse -Force
    }
}
