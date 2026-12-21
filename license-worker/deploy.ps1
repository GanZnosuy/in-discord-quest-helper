# One-click deploy script for idqh-license-worker (Windows PowerShell 5.1+)
# - Logs into Wrangler if needed (opens browser -> click Allow)
# - Stages Worker into %TEMP%\idqh-worker-deploy (avoids OneDrive esbuild traversal error)
# - Deploys Worker + KV binding ORDERS
# - Uploads ED25519_PRIV_PKCS8_PEM & ADMIN_API_KEY straight from local .owner_keys/ (never printed, never committed)
# - Auto-wires deployed URL into docs/firebase-config.js and docs/ads.json (UTF-8 without BOM)
# - Verifies live GET /health

$ErrorActionPreference = 'Stop'
$env:WRANGLER_HIDE_BANNER = 'true'
$WorkerDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$RepoDir = Split-Path -Parent $WorkerDir
$StageDir = Join-Path $env:TEMP 'idqh-worker-deploy'
$OwnerKeysDir = Join-Path $env:LOCALAPPDATA 'Programs\DiscordQuestHelper\.owner_keys'
$PrivKeyPath = Join-Path $OwnerKeysDir 'ed25519_private.pem'
$AdminKeyPath = Join-Path $OwnerKeysDir 'admin_api_key.txt'
$WorkerUrlPath = Join-Path $OwnerKeysDir 'worker_url.txt'
$Utf8NoBom = New-Object System.Text.UTF8Encoding($false)

if (-not (Test-Path $PrivKeyPath)) {
  throw "Missing offline private key at: $PrivKeyPath"
}

if (Test-Path $StageDir) { Remove-Item -Recurse -Force $StageDir }
New-Item -ItemType Directory -Path "$StageDir\src" -Force | Out-Null
Copy-Item "$WorkerDir\wrangler.toml" "$StageDir\wrangler.toml" -Force
Copy-Item "$WorkerDir\package.json" "$StageDir\package.json" -Force
Copy-Item "$WorkerDir\src\*" "$StageDir\src\" -Force

try {
  Set-Location $StageDir

  # 1. Authenticate Wrangler if needed (PS 5.1 safe around native stderr)
  $ErrorActionPreference = 'Continue'
  $whoami = (npx --yes wrangler whoami 2>&1 | Out-String)
  $whoExit = $LASTEXITCODE
  $ErrorActionPreference = 'Stop'
  if ($whoami -match 'not authenticated' -or $whoExit -ne 0) {
    Write-Host 'Opening browser for Cloudflare Wrangler login...' -ForegroundColor Cyan
    $ErrorActionPreference = 'Continue'
    npx --yes wrangler login
    $loginExit = $LASTEXITCODE
    $ErrorActionPreference = 'Stop'
    if ($loginExit -ne 0) { throw 'Wrangler login failed.' }
  }

  # 2. Deploy Worker and capture live URL
  Write-Host 'Deploying idqh-license-worker...' -ForegroundColor Cyan
  $ErrorActionPreference = 'Continue'
  $deployOut = (npx --yes wrangler deploy 2>&1 | Out-String)
  $depExit = $LASTEXITCODE
  $ErrorActionPreference = 'Stop'
  Write-Host $deployOut
  if ($depExit -ne 0) { throw 'wrangler deploy failed.' }

  $urlMatch = [regex]::Match($deployOut, 'https://[a-zA-Z0-9._-]+\.workers\.dev')
  if (-not $urlMatch.Success) {
    throw 'Could not parse deployed *.workers.dev URL from wrangler output.'
  }
  $WorkerUrl = $urlMatch.Value.TrimEnd('/')
  Write-Host "Deployed URL: $WorkerUrl" -ForegroundColor Green

  # 3. Ensure local ADMIN_API_KEY exists (never printed)
  if (-not (Test-Path $AdminKeyPath)) {
    $bytes = New-Object byte[] 32
    $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
    $rng.GetBytes($bytes)
    $rng.Dispose()
    $adminKey = -join ($bytes | ForEach-Object { $_.ToString('x2') })
    [System.IO.File]::WriteAllText($AdminKeyPath, $adminKey, $Utf8NoBom)
    Write-Host "Generated local ADMIN_API_KEY at $AdminKeyPath (not printed)." -ForegroundColor Yellow
  }
  [System.IO.File]::WriteAllText($WorkerUrlPath, $WorkerUrl, $Utf8NoBom)

  # 4. Upload secrets directly from disk (no stdout leak)
  Write-Host 'Uploading ED25519_PRIV_PKCS8_PEM secret...' -ForegroundColor Cyan
  $ErrorActionPreference = 'Continue'
  Get-Content -Path $PrivKeyPath -Raw | npx --yes wrangler secret put ED25519_PRIV_PKCS8_PEM | Out-Host
  $s1Exit = $LASTEXITCODE
  $ErrorActionPreference = 'Stop'
  if ($s1Exit -ne 0) { throw 'Failed to set ED25519_PRIV_PKCS8_PEM secret.' }

  Write-Host 'Uploading ADMIN_API_KEY secret...' -ForegroundColor Cyan
  $ErrorActionPreference = 'Continue'
  Get-Content -Path $AdminKeyPath -Raw | npx --yes wrangler secret put ADMIN_API_KEY | Out-Host
  $s2Exit = $LASTEXITCODE
  $ErrorActionPreference = 'Stop'
  if ($s2Exit -ne 0) { throw 'Failed to set ADMIN_API_KEY secret.' }

  # 5. Wire live URL into docs/firebase-config.js and docs/ads.json (UTF-8 without BOM)
  $fbCfg = Join-Path $RepoDir 'docs\firebase-config.js'
  $fbText = [System.IO.File]::ReadAllText($fbCfg, $Utf8NoBom)
  $fbNext = [regex]::Replace($fbText, "window\.IDQH_PAYMENT_API_BASE\s*=\s*'[^']*';", "window.IDQH_PAYMENT_API_BASE = '$WorkerUrl';")
  [System.IO.File]::WriteAllText($fbCfg, $fbNext, $Utf8NoBom)

  $adsFile = Join-Path $RepoDir 'docs\ads.json'
  $adsText = [System.IO.File]::ReadAllText($adsFile, $Utf8NoBom)
  $adsObj = $adsText | ConvertFrom-Json
  $adsObj.licenseEndpoint = $WorkerUrl
  [System.IO.File]::WriteAllText($adsFile, (($adsObj | ConvertTo-Json -Depth 10) + "`n"), $Utf8NoBom)

  # 6. Verify live /health
  Write-Host "Verifying $WorkerUrl/health ..." -ForegroundColor Cyan
  $health = Invoke-RestMethod -Uri "$WorkerUrl/health" -Method GET -TimeoutSec 15
  if (-not $health.ok) { throw 'Health check returned non-ok.' }
  Write-Host "LIVE OK: $($health | ConvertTo-Json -Compress)" -ForegroundColor Green
  Write-Host ''
  Write-Host 'Next step: git add docs/firebase-config.js docs/ads.json; git commit -m "chore: wire live worker URL"; git push origin main' -ForegroundColor Cyan
} finally {
  Set-Location $RepoDir
  if (Test-Path $StageDir) { Remove-Item -Recurse -Force $StageDir -ErrorAction SilentlyContinue }
}
