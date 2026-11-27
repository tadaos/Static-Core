$ErrorActionPreference = 'Stop'
$electron = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '../../node_modules/electron/dist/electron.exe')).Path
$scratch = Join-Path $PSScriptRoot ('.s1-run-' + [Guid]::NewGuid())
[IO.Directory]::CreateDirectory($scratch) | Out-Null
try {
    $stdout = Join-Path $scratch 'out.log'
    $stderr = Join-Path $scratch 'err.log'
    $arguments = @(
        '--enable-logging=stderr'
        ('--user-data-dir="{0}"' -f (Join-Path $scratch 'profile'))
        ('"{0}"' -f (Join-Path $PSScriptRoot 's1.cjs'))
    )
    $child = Start-Process -FilePath $electron -ArgumentList $arguments -WindowStyle Hidden -RedirectStandardOutput $stdout -RedirectStandardError $stderr -PassThru -Wait
    Get-Content -LiteralPath $stdout
    if ($child.ExitCode -ne 0) {
        Get-Content -LiteralPath $stderr | Where-Object { $_ -notmatch 'host-beat' } | Select-Object -Last 30
        exit $child.ExitCode
    }
} finally {
    $resolved = (Resolve-Path -LiteralPath $scratch).Path
    if ([IO.Path]::IsPathFullyQualified($resolved) -and [IO.Path]::GetDirectoryName($resolved) -eq $PSScriptRoot -and [IO.Path]::GetFileName($resolved).StartsWith('.s1-run-')) {
        Remove-Item -LiteralPath $resolved -Recurse -Force
    }
}
