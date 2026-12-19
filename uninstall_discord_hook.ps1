#Requires -Version 5.1
# Restores original unpatched Discord (Stable, PTB, Canary) desktop_core index.js files,
# sets .hook_disabled marker, and removes the optional Startup auto-repatch helper.

param(
    [switch]$RemoveFiles,
    [switch]$Silent
)

$ErrorActionPreference = "Stop"
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
$disabledMarker = Join-Path $PSScriptRoot ".hook_disabled"
[System.IO.File]::WriteAllText($disabledMarker, "disabled", $utf8NoBom)

# Remove Startup auto-repatch helper if installed
$startupVbs = Join-Path ([Environment]::GetFolderPath("Startup")) "InDiscordQuestHelper-AutoPatch.vbs"
if (Test-Path -LiteralPath $startupVbs) {
    Remove-Item -LiteralPath $startupVbs -Force -ErrorAction SilentlyContinue
    if (-not $Silent) { Write-Output "Removed startup auto-patch: $startupVbs" }
}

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

$restoredCount = 0
foreach ($idx in $targets) {
    $bak = "$($idx.FullName).orig"
    if (Test-Path -LiteralPath $bak) {
        Copy-Item -LiteralPath $bak -Destination $idx.FullName -Force -ErrorAction Stop
        if ((Test-Path -LiteralPath $idx.FullName) -and ((Get-Item -LiteralPath $idx.FullName).Length -gt 0)) {
            Remove-Item -LiteralPath $bak -Force
            if (-not $Silent) { Write-Output "Restored from backup: $($idx.FullName)" }
            $restoredCount++
        }
    } else {
        $raw = [System.IO.File]::ReadAllText($idx.FullName, [System.Text.Encoding]::UTF8)
        if ($raw -match 'AGY_DISCORD_QUEST_HOOK_V1') {
            [System.IO.File]::WriteAllText($idx.FullName, "module.exports = require('./core.asar');", $utf8NoBom)
            if (-not $Silent) { Write-Output "Reset to stock: $($idx.FullName)" }
            $restoredCount++
        }
    }
}

if (-not $Silent) {
    Write-Output "Restored $restoredCount Discord desktop_core module(s)."
    Write-Output "Hook disabled marker written: $disabledMarker"
}

if ($RemoveFiles) {
    $installDir = $PSScriptRoot
    Start-Process -FilePath "cmd.exe" -ArgumentList "/c ping -n 2 127.0.0.1 >nul & rmdir /s /q `"$installDir`"" -WindowStyle Hidden
    if (-not $Silent) { Write-Output "Scheduled removal of: $installDir" }
}
