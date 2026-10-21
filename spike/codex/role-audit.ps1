$ErrorActionPreference = 'Stop'
$thread = '01a15b98-aa40-7670-a8df-c2e4dbdd8107'
$root = Join-Path $env:USERPROFILE '.codex/sessions'
$files = @(Get-ChildItem -LiteralPath $root -Recurse -File -Filter ('*' + $thread + '*.jsonl'))
$results = @()
foreach ($file in $files) {
  $lineNumber = 0
  foreach ($line in [System.IO.File]::ReadLines($file.FullName)) {
    $lineNumber++
    if ($line -notmatch 'ROLE_START_T5_9237|ROLE_RESUME_T5_7193|REPO_MARKER_T5_4812') { continue }
    try { $item = $line | ConvertFrom-Json -Depth 100 } catch { continue }
    $results += [pscustomobject]@{
      File=$file.Name; Line=$lineNumber; Type=$item.type; PayloadType=$item.payload.type; Role=$item.payload.role
      Markers=@([regex]::Matches($line, 'ROLE_START_T5_9237|ROLE_RESUME_T5_7193|REPO_MARKER_T5_4812') | ForEach-Object { $_.Value })
      DeveloperInstructionsMarkers=@([regex]::Matches([string]$item.payload.developer_instructions, 'ROLE_START_T5_9237|ROLE_RESUME_T5_7193') | ForEach-Object { $_.Value })
    }
  }
}
# Marker-only rows from the one disposable thread; no user account/auth/config dump.
$results | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath (Join-Path $PSScriptRoot 'evidence/role-rollout-markers.json') -Encoding utf8
'Matched files: ' + $files.Count
$results | Select-Object File,Line,Type,PayloadType,Role,Markers | Format-Table -AutoSize
