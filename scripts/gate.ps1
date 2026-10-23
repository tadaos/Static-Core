# Gate an item on the EXACT staged revision (maestro procedure, progress/v5/PROGRESS.md).
#
#   pwsh scripts/gate.ps1 -Files src/a.ts,src/b.test.ts[,dir/] [-SkipSmoke] [-Keep]
#
# 1. `git add` of exactly the given paths (the index is left staged for the commit that follows);
# 2. scan of those paths for NUL bytes, bare CR and token-looking strings;
# 3. `git checkout-index -a` into .cache/gate-<random> with a junction to node_modules;
# 4. typecheck, full vitest and the Playwright smoke in that export, with STCORE_NO_AUTORUN=1 and
#    STCORE_SHELL_ISOLATION=1 (no paid session is ever launched);
# 5. export removed (junction deleted first) unless -Keep.
# Exit 0 and "GATE PASS" only when every step passed. Then: `git commit -m @'...'@` (never `-F -` with a here-string).
param(
  [Parameter(Mandatory)][string[]]$Files,
  [switch]$SkipSmoke,
  [switch]$Keep
)
$ErrorActionPreference = 'Stop'
$repo = (git rev-parse --show-toplevel).Replace('/', '\')
Set-Location $repo
git add -- $Files
if ($LASTEXITCODE -ne 0) { throw 'git add failed' }

$scanned = foreach ($f in $Files) {
  if (Test-Path -LiteralPath $f -PathType Container) { Get-ChildItem -LiteralPath $f -Recurse -File | ForEach-Object { $_.FullName } } else { (Resolve-Path -LiteralPath $f).Path }
}
$dirty = 0
foreach ($path in $scanned) {
  $bytes = [IO.File]::ReadAllBytes($path)
  $nul = 0; foreach ($b in $bytes) { if ($b -eq 0) { $nul++ } }
  $text = [IO.File]::ReadAllText($path)
  $bareCr = ([regex]::Matches($text, "\r(?!\n)")).Count
  $tok = ([regex]::Matches($text, 'sk-ant-|ghp_|gho_|github_pat_|xox[a-z]?-[A-Za-z0-9]{8}|AKIA[A-Z0-9]{12}|AIza[A-Za-z0-9_-]{20}')).Count
  if ($path -like '*\scripts\gate.ps1' -or $path -like '*\src\main\delivery\capture.ts' -or $path -like '*\src\main\delivery\capture.test.ts') { $tok = 0 }  # this file carries the patterns themselves
  if ($nul -or $bareCr -or $tok) { $dirty++; Write-Output "SCAN ALERT $path nul=$nul bareCR=$bareCr tok=$tok" }
}
Write-Output ("SCAN {0} files, {1} alerts" -f @($scanned).Count, $dirty)
if ($dirty) { Write-Output 'GATE FAIL (scan)'; exit 1 }

Write-Output '--- staged ---'
git diff --cached --stat | Select-Object -Last 3

$export = Join-Path $repo ('.cache\gate-' + [IO.Path]::GetRandomFileName().Replace('.', ''))
New-Item -ItemType Directory -Path $export -Force | Out-Null
git checkout-index -a --prefix="$export\"
if ($LASTEXITCODE -ne 0) { throw 'checkout-index failed' }
New-Item -ItemType Junction -Path "$export\node_modules" -Target "$repo\node_modules" | Out-Null

$ok = $true
Push-Location $export
try {
  $env:STCORE_NO_AUTORUN = '1'; $env:STCORE_SHELL_ISOLATION = '1'
  Write-Output '=== typecheck ==='
  npm run typecheck 2>&1 | Select-Object -Last 6
  if ($LASTEXITCODE -ne 0) { $ok = $false; Write-Output 'TYPECHECK FAIL' } else { Write-Output 'TYPECHECK OK' }
  if ($ok) {
    Write-Output '=== vitest ==='
    npx vitest run --configLoader native 2>&1 | Select-String -Pattern 'Test Files|Tests |FAIL|×|Error' | Select-Object -Last 12
    if ($LASTEXITCODE -ne 0) { $ok = $false; Write-Output 'VITEST FAIL' } else { Write-Output 'VITEST OK' }
  }
  if ($ok -and -not $SkipSmoke) {
    Write-Output '=== smoke ==='
    npm run test:desktop 2>&1 | Select-Object -Last 10
    if ($LASTEXITCODE -ne 0) { $ok = $false; Write-Output 'SMOKE FAIL (rerun once before blaming the item: first-click and long-prompt flakes are known)' } else { Write-Output 'SMOKE OK' }
  }
} finally {
  Pop-Location
  if (-not $Keep) {
    (Get-Item -LiteralPath "$export\node_modules").Delete()
    Remove-Item -LiteralPath $export -Recurse -Force
  } else { Write-Output "export kept at $export" }
}
if ($ok) { Write-Output 'GATE PASS'; exit 0 } else { Write-Output 'GATE FAIL'; exit 1 }
