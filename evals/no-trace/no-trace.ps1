<#
.SYNOPSIS
  No-trace audit for a Windows lab computer, after a Pocketdesk Lab-mode sign-out.

.DESCRIPTION
  Close every browser window first (open browsers keep files locked and write on exit), then run:

    powershell -ExecutionPolicy Bypass -File no-trace.ps1 -PocketdeskHost pd.example.com `
      -Canaries "you@example.com","my-project"

  It scans Chrome, Edge, Brave and Firefox profiles of the current Windows user for the
  Pocketdesk host name and for your canary strings (things only you had: your email, a file or
  project name). Site data from Pocketdesk = FAIL. Browser history and metadata (visited URLs,
  per-site settings) and Chrome's compiled copy of the public app code are warnings: browsers
  keep those whatever a site does; use a Guest / InPrivate window to avoid them. Any canary hit
  anywhere = FAIL. Exit code 0 = nothing of yours left.
#>
param(
  [Parameter(Mandatory = $true)][string]$PocketdeskHost,
  [string[]]$Canaries = @(),
  [string[]]$Profiles = @()
)
$ErrorActionPreference = "SilentlyContinue"

if ($Profiles.Count -eq 0) {
  $Profiles = @(
    "$env:LOCALAPPDATA\Google\Chrome\User Data",
    "$env:LOCALAPPDATA\Microsoft\Edge\User Data",
    "$env:LOCALAPPDATA\BraveSoftware\Brave-Browser\User Data",
    "$env:LOCALAPPDATA\Chromium\User Data",
    "$env:APPDATA\Mozilla\Firefox\Profiles",
    "$env:LOCALAPPDATA\Mozilla\Firefox\Profiles"
  )
}

$latin1 = [Text.Encoding]::GetEncoding(28591)
$unicode = [Text.Encoding]::Unicode
function Read-Text([string]$path) {
  try {
    $info = Get-Item -LiteralPath $path
    if ($info.Length -gt 200MB) { return "" }
    $bytes = [IO.File]::ReadAllBytes($path)
    # Both 8-bit and UTF-16 copies, so strings stored either way are found.
    return $latin1.GetString($bytes) + "`n" + $unicode.GetString($bytes)
  } catch { return $null }
}

$historyPatterns = @(
  '\\History$', '\\History-journal$', '\\Visited Links$', '\\Top Sites', '\\Favicons', '\\Shortcuts',
  '\\Network Action Predictor', '\\Sessions\\', '\\Current Session$', '\\Current Tabs$',
  '\\Last Session$', '\\Last Tabs$', 'places\.sqlite', 'favicons\.sqlite', 'sessionstore', '\\DIPS',
  '\\Network Persistent State$', '\\TransportSecurity$', '\\Reporting and NEL', '\\BrowsingTopicsState',
  '\\Preferences$', '\\Secure Preferences$', '\\Site Characteristics Database\\', '\\Trust Tokens',
  '\\Shared Dictionary\\', 'heavy_ad_intervention', 'optimization_guide', '\\AutofillStrikeDatabase\\',
  '\\Platform Notifications\\', '\\Segmentation Platform\\', 'segmentation_platform', '\\QuotaManager',
  'commerce_subscription_db', 'discounts_db', 'parcel_tracking_db', 'shared_proto_db'
)
function Test-History([string]$path) {
  foreach ($p in $historyPatterns) { if ($path -match $p) { return $true } }
  return $false
}
$hostRe = [regex]::Escape($PocketdeskHost)
function Test-PublicCodeCache([string]$path, [string]$text) {
  if ($path -notmatch '\\Code Cache\\') { return $false }
  $urls = [regex]::Matches($text, "https?://$hostRe[^\s\x00-\x1f""']*") | ForEach-Object { $_.Value } | Sort-Object -Unique
  if (-not $urls) { return $false }
  return -not ($urls | Where-Object { $_ -notmatch '/_next/static/' })
}

$fail = 0; $warn = 0
foreach ($root in $Profiles) {
  if (-not (Test-Path -LiteralPath $root)) { continue }
  Write-Host "== $root"
  $locked = 0
  Get-ChildItem -LiteralPath $root -Recurse -File -Force | ForEach-Object {
    $text = Read-Text $_.FullName
    if ($null -eq $text) { $locked++; return }
    $rel = $_.FullName.Substring($root.Length + 1)
    foreach ($c in $Canaries) {
      if ($c -and $text.Contains($c)) { Write-Host "  LEFT  user data `"$c`": $rel" -ForegroundColor Red; $script:fail++ }
    }
    if ($text.Contains($PocketdeskHost)) {
      if (Test-PublicCodeCache $_.FullName $text) {
        Write-Host "  warn  compiled public app code (no user data): $rel"; $script:warn++
      } elseif (Test-History $_.FullName) {
        Write-Host "  warn  browser history/metadata: $rel"; $script:warn++
      } else {
        Write-Host "  LEFT  $rel" -ForegroundColor Red; $script:fail++
      }
    }
  }
  if ($locked -gt 0) { Write-Host "  warn  $locked file(s) couldn't be read: close the browser and run again"; $warn++ }
}

# Saved Windows credentials for the host.
if ((cmdkey /list) -match $hostRe) { Write-Host "  LEFT  Windows Credential Manager has an entry for $PocketdeskHost" -ForegroundColor Red; $fail++ }

# Downloads made in the last 12 hours.
$dl = Join-Path $env:USERPROFILE "Downloads"
$recent = Get-ChildItem -LiteralPath $dl -File -Recurse | Where-Object { $_.LastWriteTime -gt (Get-Date).AddHours(-12) }
if ($recent) { Write-Host "  warn  $($recent.Count) file(s) in Downloads changed in the last 12 h: check they aren't yours"; $warn++ }

# Clipboard (the current item; Windows clipboard history is checked by hand: Win+V).
$clip = Get-Clipboard -Raw
if ($clip) {
  $hit = $Canaries | Where-Object { $_ -and $clip.Contains($_) }
  if ($hit) { Write-Host "  LEFT  the clipboard holds your data" -ForegroundColor Red; $fail++ }
  else { Write-Host "  warn  the clipboard is not empty"; $warn++ }
}

Write-Host ""
if ($fail -eq 0) {
  Write-Host "OK: nothing of yours left ($warn warning(s)). Also press Win+V and clear clipboard history." -ForegroundColor Green
  exit 0
} else {
  Write-Host "FOUND $fail leftover(s) ($warn warning(s))" -ForegroundColor Red
  exit 1
}
