$ErrorActionPreference = 'Stop'
$rows = @(Get-CimInstance Win32_Process | Where-Object {
  $_.Name -match '^(node|codex)\.exe$' -and $_.CommandLine -match 'ROLE_START_T5_9237|ROLE_RESUME_T5_7193|M0 disposable hook probe'
} | Select-Object ProcessId,ParentProcessId,Name,CreationDate)
ConvertTo-Json -InputObject $rows -Depth 5 | Set-Content -LiteralPath (Join-Path $PSScriptRoot 'evidence/cleanup-processes.json') -Encoding utf8
'Probe processes still present: ' + $rows.Count
$rows | Format-Table -AutoSize
