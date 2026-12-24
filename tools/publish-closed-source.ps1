#Requires -Version 5.1
<#
.SYNOPSIS
    Moves full readable source to a PRIVATE backup repo (GanZnosuy/idqh-private)
    and publishes ONLY static website + minified docs/dl/ artifacts to the public Pages repo.
    DO NOT run until you explicitly confirm you want to replace the public repo contents!
#>
param(
    [string]$PrivateRepo = "GanZnosuy/idqh-private",
    [string]$PublicRepo = "GanZnosuy/in-discord-quest-helper",
    [switch]$Yes
)

$ErrorActionPreference = "Stop"
$RepoRoot = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
$StagePub = Join-Path $env:TEMP "idqh-public-pages-only"

Write-Host ""
Write-Host "=== CLOSED-SOURCE WEB PUBLISH ===" -ForegroundColor Magenta
Write-Host "Private source repo : https://github.com/$PrivateRepo" -ForegroundColor Cyan
Write-Host "Public Pages repo   : https://github.com/$PublicRepo (ONLY README.md + docs/ + minified docs/dl/)" -ForegroundColor Yellow
Write-Host ""

if (-not $Yes) {
    $confirm = Read-Host "Type YES to move source to private repo and publish docs/-only to public repo"
    if ($confirm -ne "YES") {
        Write-Host "Cancelled." -ForegroundColor Gray
        exit 0
    }
}

# 1. Rebuild minified docs/dl/
Set-Location $RepoRoot
node tools/build-release.mjs
if ($LASTEXITCODE -ne 0) { throw "build-release.mjs failed." }

# 2. Ensure private repo exists and push full source history
$ErrorActionPreference = "Continue"
gh repo view $PrivateRepo *> $null
$exists = ($LASTEXITCODE -eq 0)
$ErrorActionPreference = "Stop"
if (-not $exists) {
    gh repo create $PrivateRepo --private --description "Private source repository for In-Discord Quest Helper"
    if ($LASTEXITCODE -ne 0) { throw "Failed to create private repo $PrivateRepo" }
}
$ErrorActionPreference = "Continue"
git remote get-url private *> $null
$hasRemote = ($LASTEXITCODE -eq 0)
$ErrorActionPreference = "Stop"
if (-not $hasRemote) {
    git remote add private "https://github.com/$PrivateRepo.git"
}
git push private --all
if ($LASTEXITCODE -ne 0) { throw "Failed to push branches to private repo." }
git push private --tags

# 3. Stage ONLY docs/ contents inside docs/ (matches GitHub Pages source.path="/docs") plus minimal README.md
if (Test-Path -LiteralPath $StagePub) { Remove-Item -Recurse -Force -LiteralPath $StagePub }
$StageDocs = Join-Path $StagePub "docs"
New-Item -ItemType Directory -Path $StageDocs -Force | Out-Null
Copy-Item -Path (Join-Path $RepoRoot "docs\*") -Destination $StageDocs -Recurse -Force
New-Item -ItemType File -Path (Join-Path $StageDocs ".nojekyll") -Force | Out-Null

$pubReadme = @"
# In-Discord Quest Helper

Official website & downloads: https://ganznosuy.github.io/in-discord-quest-helper/

All source code is private. Public releases and installers are served directly from the website above.
"@
[System.IO.File]::WriteAllText((Join-Path $StagePub "README.md"), $pubReadme, (New-Object System.Text.UTF8Encoding($false)))

try {
    Set-Location $StagePub
    git init -b main
    git add -A
    git commit -m "chore: publish static storefront and minified downloads"
    git remote add origin "https://github.com/$PublicRepo.git"
    git push origin main --force
    if ($LASTEXITCODE -ne 0) { throw "Failed to push public docs-only repo." }
    Write-Host "[+] Public repo now contains ONLY README.md + docs/ (minified downloads). Source safely in $PrivateRepo!" -ForegroundColor Green
} finally {
    Set-Location $RepoRoot
    if (Test-Path -LiteralPath $StagePub) { Remove-Item -Recurse -Force -LiteralPath $StagePub }
}
