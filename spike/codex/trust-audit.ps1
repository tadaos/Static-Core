param([ValidateSet('before','after')][string]$Phase = 'before', [ValidatePattern('^[a-z0-9-]*$')][string]$Tag = '')
$ErrorActionPreference = 'Stop'
$codexDir = Join-Path $env:USERPROFILE '.codex'
$entries = Get-ChildItem -LiteralPath $codexDir -File -Force | Where-Object { $_.Name -match 'hook|trust|config' } | ForEach-Object {
  [pscustomobject]@{ Name=$_.Name; Length=$_.Length; Modified=$_.LastWriteTimeUtc.ToString('o'); SHA256=(Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash }
}
$prefix = if ($Tag) { 'trust-' + $Tag + '-' } else { 'trust-' }
$target = Join-Path $PSScriptRoot ('evidence/' + $prefix + $Phase + '-files.json')
$entries | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $target -Encoding utf8
$entries | Format-Table -AutoSize
if ($Phase -eq 'after') {
  # Export only hook/trust identifiers, never the user's full configuration.
  $lines = Get-Content -LiteralPath (Join-Path $codexDir 'config.toml') | Where-Object { $_ -match 'hook|trust|[0-9a-fA-F]{64}' }
  $lines | Set-Content -LiteralPath (Join-Path $PSScriptRoot ('evidence/' + $prefix + 'entries.txt')) -Encoding utf8
  $lines
}
