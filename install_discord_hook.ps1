#Requires -Version 5.1
# Patches all local Discord (Stable, PTB, Canary) desktop_core index.js files
# to load discord_core_hook.js safely. Reversible via uninstall_discord_hook.ps1.

param(
    [switch]$Silent
)

$ErrorActionPreference = "Stop"
$hookJs = Join-Path $PSScriptRoot "discord_core_hook.js"
if (-not (Test-Path -LiteralPath $hookJs)) {
    throw "Missing hook file: $hookJs"
}

$disabledMarker = Join-Path $PSScriptRoot ".hook_disabled"
if (Test-Path -LiteralPath $disabledMarker) {
    Remove-Item -LiteralPath $disabledMarker -Force
}

$jsonHookPath = ConvertTo-Json -InputObject ([string]$hookJs) -Compress
$patchContent = "/* AGY_DISCORD_QUEST_HOOK_V1 */`ntry { require($jsonHookPath); } catch (_) {}`nmodule.exports = require('./core.asar');"
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)

$channels = @("Discord", "DiscordPTB", "DiscordCanary")
$targets = @()
foreach ($ch in $channels) {
    $discordBase = Join-Path $env:LOCALAPPDATA $ch
    if (-not (Test-Path -LiteralPath $discordBase)) { continue }
    $found = Get-ChildItem -Path $discordBase -Directory -Filter "app-*" -ErrorAction SilentlyContinue | ForEach-Object {
        $modulesDir = Join-Path $_.FullName "modules"
        if (Test-Path -LiteralPath $modulesDir) {
            Get-ChildItem -Path $modulesDir -Filter "index.js" -Recurse -ErrorAction SilentlyContinue | Where-Object {
                $_.Directory.Name -eq "discord_desktop_core"
            }
        }
    }
    if ($found) { $targets += $found }
}

if ($targets.Count -eq 0) {
    if (-not $Silent) {
        Write-Warning "No Discord desktop_core module found in %LOCALAPPDATA% (checked Discord, DiscordPTB, DiscordCanary)."
    }
    exit 0
}

$patchedCount = 0
$alreadyCount = 0
foreach ($idx in $targets) {
    $raw = [System.IO.File]::ReadAllText($idx.FullName, [System.Text.Encoding]::UTF8)
    $bak = "$($idx.FullName).orig"
    if (-not (Test-Path -LiteralPath $bak) -and ($raw -notmatch 'AGY_DISCORD_QUEST_HOOK_V1')) {
        Copy-Item -LiteralPath $idx.FullName -Destination $bak -Force
    }
    if ($raw -ne $patchContent) {
        [System.IO.File]::WriteAllText($idx.FullName, $patchContent, $utf8NoBom)
        if (-not $Silent) { Write-Output "Patched: $($idx.FullName)" }
        $patchedCount++
    } else {
        if (-not $Silent) { Write-Output "Already patched: $($idx.FullName)" }
        $alreadyCount++
    }
}

if (-not $Silent) {
    Write-Output "Done. Patched $patchedCount module(s) ($alreadyCount already up to date)."
}
