# One-click deploy script for idqh-license-worker (Windows PowerShell)
# - Logs into Wrangler if needed (opens browser -> click Allow)
# - Deploys Worker + KV binding ORDERS
# - Uploads ED25519_PRIV_PKCS8_PEM & ADMIN_API_KEY straight from local .owner_keys/ (never printed, never committed)
# - Auto-wires deployed URL into docs/firebase-config.js and docs/ads.json
# - Verifies live GET /health

$ErrorActionPreference = 'Stop'
$WorkerDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$RepoDir = Split-Path -Parent $WorkerDir
$OwnerKeysDir = Join-Path $env:LOCALAPPDATA 'Programs\DiscordQuestHelper\.owner_keys'
$PrivKeyPath = Join-Path $OwnerKeysDir 'ed25519_private.pem'
$AdminKeyPath = Join-Path $OwnerKeysDir 'admin_api_key.txt'
$WorkerUrlPath = Join-Path $OwnerKeysDir 'worker_url.txt'

if (-not (Test-Path $PrivKeyPath)) {
  throw "Missing offline private key at: $PrivKeyPath"
}

Set-Location $WorkerDir

# 1. Authenticate Wrangler if needed
$whoami = npx --yes wrangler whoami 2>&1 | Out-String
if ($whoami -match 'not authenticated' -or $LASTEXITCODE -ne 0) {
  Write-Host 'Opening browser for Cloudflare Wrangler login...' -ForegroundColor Cyan
  npx --yes wrangler login
  if ($LASTEXITCODE -ne 0) { throw 'Wrangler login failed.' }
}

# 2. Deploy Worker and capture live URL
Write-Host 'Deploying idqh-license-worker...' -ForegroundColor Cyan
$deployOut = npx --yes wrangler deploy 2>&1 | Out-String
Write-Host $deployOut
if ($LASTEXITCODE -ne 0) { throw 'wrangler deploy failed.' }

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
  Set-Content -Path $AdminKeyPath -Value $adminKey -NoNewline -Encoding ASCII
  Write-Host "Generated local ADMIN_API_KEY at $AdminKeyPath (not printed)." -ForegroundColor Yellow
}
Set-Content -Path $WorkerUrlPath -Value $WorkerUrl -NoNewline -Encoding ASCII

# 4. Upload secrets directly from disk (no stdout leak)
Write-Host 'Uploading ED25519_PRIV_PKCS8_PEM secret...' -ForegroundColor Cyan
Get-Content -Path $PrivKeyPath -Raw | npx --yes wrangler secret put ED25519_PRIV_PKCS8_PEM | Out-Host
if ($LASTEXITCODE -ne 0) { throw 'Failed to set ED25519_PRIV_PKCS8_PEM secret.' }

Write-Host 'Uploading ADMIN_API_KEY secret...' -ForegroundColor Cyan
Get-Content -Path $AdminKeyPath -Raw | npx --yes wrangler secret put ADMIN_API_KEY | Out-Host
if ($LASTEXITCODE -ne 0) { throw 'Failed to set ADMIN_API_KEY secret.' }

# 5. Wire live URL into docs/firebase-config.js and docs/ads.json
$fbCfg = Join-Path $RepoDir 'docs\firebase-config.js'
$fbText = Get-Content -Path $fbCfg -Raw
$fbNext = [regex]::Replace($fbText, "window\.IDQH_PAYMENT_API_BASE\s*=\s*'[^']*';", "window.IDQH_PAYMENT_API_BASE = '$WorkerUrl';")
Set-Content -Path $fbCfg -Value $fbNext -NoNewline -Encoding UTF8

$adsFile = Join-Path $RepoDir 'docs\ads.json'
$adsText = Get-Content -Path $adsFile -Raw
$adsObj = $adsText | ConvertFrom-Json
$adsObj.licenseEndpoint = $WorkerUrl
($adsObj | ConvertTo-Json -Depth 10) + "`n" | Set-Content -Path $adsFile -NoNewline -Encoding UTF8

# 6. Verify live /health
Write-Host "Verifying $WorkerUrl/health ..." -ForegroundColor Cyan
$health = Invoke-RestMethod -Uri "$WorkerUrl/health" -Method GET -TimeoutSec 15
if (-not $health.ok) { throw 'Health check returned non-ok.' }
Write-Host "LIVE OK: $($health | ConvertTo-Json -Compress)" -ForegroundColor Green
Write-Host ''
Write-Host 'Next step: git add docs/firebase-config.js docs/ads.json; git commit -m "chore: wire live worker URL"; git push origin main' -ForegroundColor Cyan
