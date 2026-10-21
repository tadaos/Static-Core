$ErrorActionPreference = 'Stop'
$ids = @(Get-ChildItem -LiteralPath (Join-Path $PSScriptRoot 'runtime') -Filter 'session-*.json' -File | ForEach-Object {
  $session = Get-Content -LiteralPath $_.FullName -Raw | ConvertFrom-Json
  if ($session.provider -eq 'codex') { $session.id }
})
$pattern = ($ids | ForEach-Object { [regex]::Escape($_) }) -join '|'
$rows = @()
if ($pattern) {
  $rows = @(Get-CimInstance Win32_Process | Where-Object {
    $_.Name -match '^(node|codex)\.exe$' -and $_.CommandLine -match $pattern
  } | Select-Object ProcessId,ParentProcessId,Name,CreationDate)
}
$evidence = [pscustomobject]@{ At=[DateTime]::UtcNow.ToString('o'); CodexProbeSessionIds=$ids; MatchingProcesses=$rows }
$evidence | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath (Join-Path $PSScriptRoot 'evidence/cleanup-processes.json') -Encoding utf8
'Matching Codex probe processes: ' + $rows.Count
$rows | Format-Table -AutoSize
