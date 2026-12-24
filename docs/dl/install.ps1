#Requires -Version 5.1
<#
.SYNOPSIS
    One-step installer / updater / uninstaller for In-Discord Quest Helper.
.DESCRIPTION
    Downloads the latest release files from GitHub into %LOCALAPPDATA%\Programs\InDiscordQuestHelper,
    patches Discord (Stable, PTB, Canary) desktop_core/index.js safely with .orig backups,
    installs a silent Startup auto-repatch helper so Discord updates keep working,
    and optionally restarts Discord.
#>
param(
    [switch]$Uninstall,
    [switch]$NoRestart,
    [switch]$NoStartupGuard,
    [string]$BaseUrl = "https://ganznosuy.github.io/in-discord-quest-helper/dl",
    [string]$Branch = "main",
    [string]$Repo = "GanZnosuy/in-discord-quest-helper"
)

$ErrorActionPreference = "Stop"

if ($BaseUrl -notmatch '^https://[A-Za-z0-9._:/-]+$' -or $BaseUrl -match '\.\.') {
    throw "Invalid -BaseUrl parameter: '$BaseUrl'."
}
if ($Repo -notmatch '^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$') {
    throw "Invalid -Repo parameter: '$Repo' (expected 'owner/name')."
}
if ($Branch -notmatch '^[A-Za-z0-9_./-]+$' -or $Branch -match '\.\.') {
    throw "Invalid -Branch parameter: '$Branch'."
}

# Ensure TLS 1.2 for PowerShell 5.1 on Windows 10/11
try {
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
} catch {}

$installDir = Join-Path $env:LOCALAPPDATA "Programs\InDiscordQuestHelper"
$startupVbs = Join-Path ([Environment]::GetFolderPath("Startup")) "InDiscordQuestHelper-AutoPatch.vbs"
$baseUrl = $BaseUrl.TrimEnd('/')
$files = @(
    "discord_core_hook.js",
    "in_discord_quest_helper.js",
    "in_discord_quest_helper.sig",
    "install_discord_hook.ps1",
    "uninstall_discord_hook.ps1"
)

function Write-Step($msg) {
    Write-Host "[*] $msg" -ForegroundColor Cyan
}

function Write-Ok($msg) {
    Write-Host "[+] $msg" -ForegroundColor Green
}

function Write-Warn($msg) {
    Write-Host "[!] $msg" -ForegroundColor Yellow
}

function Restart-DiscordChannels {
    $channels = @(
        @{ Name = "Discord";       Proc = "Discord";       Dir = "Discord" },
        @{ Name = "Discord PTB";   Proc = "DiscordPTB";    Dir = "DiscordPTB" },
        @{ Name = "Discord Canary";Proc = "DiscordCanary"; Dir = "DiscordCanary" }
    )
    $restarted = $false
    foreach ($ch in $channels) {
        $procs = Get-Process -Name $ch.Proc -ErrorAction SilentlyContinue
        if (-not $procs) { continue }
        $updateExe = Join-Path (Join-Path $env:LOCALAPPDATA $ch.Dir) "Update.exe"
        if (-not (Test-Path -LiteralPath $updateExe)) { continue }

        Write-Step "Restarting $($ch.Name)..."
        $procs | Stop-Process -Force -ErrorAction SilentlyContinue
        Start-Sleep -Seconds 2
        $exeName = "$($ch.Proc).exe"
        Start-Process -FilePath $updateExe -ArgumentList "--processStart $exeName" | Out-Null
        Write-Ok "$($ch.Name) restarted."
        $restarted = $true
    }
    return $restarted
}

Write-Host ""
Write-Host "==========================================" -ForegroundColor Magenta
Write-Host "   In-Discord Quest Helper Auto-Installer" -ForegroundColor Magenta
Write-Host "==========================================" -ForegroundColor Magenta
Write-Host ""

if ($Uninstall) {
    Write-Step "Uninstalling In-Discord Quest Helper..."
    $uninst = Join-Path $installDir "uninstall_discord_hook.ps1"
    if (Test-Path -LiteralPath $uninst) {
        & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $uninst -RemoveFiles
    } else {
        # Fallback restore even if install folder was already deleted
        if (Test-Path -LiteralPath $startupVbs) {
            Remove-Item -LiteralPath $startupVbs -Force -ErrorAction SilentlyContinue
        }
        $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
        foreach ($ch in @("Discord", "DiscordPTB", "DiscordCanary")) {
            $base = Join-Path $env:LOCALAPPDATA $ch
            if (-not (Test-Path -LiteralPath $base)) { continue }
            Get-ChildItem -Path $base -Directory -Filter "app-*" -ErrorAction SilentlyContinue | ForEach-Object {
                $mod = Join-Path $_.FullName "modules"
                if (Test-Path -LiteralPath $mod) {
                    Get-ChildItem -Path $mod -Filter "index.js" -Recurse -ErrorAction SilentlyContinue | Where-Object {
                        $_.Directory.Name -eq "discord_desktop_core"
                    } | ForEach-Object {
                        $bak = "$($_.FullName).orig"
                        if (Test-Path -LiteralPath $bak) {
                            Copy-Item -LiteralPath $bak -Destination $_.FullName -Force
                            Remove-Item -LiteralPath $bak -Force
                            Write-Ok "Restored: $($_.FullName)"
                        } else {
                            $raw = [System.IO.File]::ReadAllText($_.FullName, [System.Text.Encoding]::UTF8)
                            if ($raw -match 'AGY_DISCORD_QUEST_HOOK_V1') {
                                [System.IO.File]::WriteAllText($_.FullName, "module.exports = require('./core.asar');", $utf8NoBom)
                                Write-Ok "Reset to stock: $($_.FullName)"
                            }
                        }
                    }
                }
            }
        }
    }
    if (-not $NoRestart) {
        [void](Restart-DiscordChannels)
    }
    Write-Host ""
    Write-Ok "Uninstall complete. Discord restored to original state."
    exit 0
}

# Detect installed Discord channels
$foundChannels = @()
foreach ($ch in @("Discord", "DiscordPTB", "DiscordCanary")) {
    if (Test-Path -LiteralPath (Join-Path $env:LOCALAPPDATA $ch)) {
        $foundChannels += $ch
    }
}
if ($foundChannels.Count -eq 0) {
    Write-Warn "No local Discord installation detected in %LOCALAPPDATA%."
    Write-Warn "Please install Discord Desktop first: https://discord.com/download"
    exit 1
}
Write-Ok "Detected: $($foundChannels -join ', ')"

# Create install directory
if (-not (Test-Path -LiteralPath $installDir)) {
    New-Item -ItemType Directory -Path $installDir -Force | Out-Null
}
Write-Step "Install directory: $installDir"

# Download latest files atomically via temp path
$cacheBust = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
foreach ($name in $files) {
    $url = "$baseUrl/$name`?t=$cacheBust"
    $target = Join-Path $installDir $name
    $tmp = "$target.tmp"
    Write-Step "Downloading $name..."
    Invoke-WebRequest -Uri $url -OutFile $tmp -UseBasicParsing -TimeoutSec 30
    $info = Get-Item -LiteralPath $tmp
    $minBytes = if ($name -eq "in_discord_quest_helper.sig") { 64 } else { 100 }
    if ($info.Length -lt $minBytes) {
        Remove-Item -LiteralPath $tmp -Force -ErrorAction SilentlyContinue
        throw "Downloaded file '$name' is unexpectedly small ($($info.Length) bytes)."
    }
    Move-Item -LiteralPath $tmp -Destination $target -Force
    Write-Ok "Installed $name ($($info.Length) bytes)"
}

# Create local Uninstall.bat shortcut inside install directory
$uninstallBat = Join-Path $installDir "Uninstall.bat"
$uninstallBatContent = @"
@echo off
chcp 65001 >nul
title Uninstall In-Discord Quest Helper
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0uninstall_discord_hook.ps1" -RemoveFiles
echo.
echo Da go cai dat! Vui long khoi dong lai Discord.
pause
"@
[System.IO.File]::WriteAllText($uninstallBat, $uninstallBatContent, (New-Object System.Text.UTF8Encoding($false)))

# Patch Discord desktop_core modules
Write-Step "Patching Discord desktop_core..."
$patchScript = Join-Path $installDir "install_discord_hook.ps1"
& powershell.exe -NoProfile -ExecutionPolicy Bypass -File $patchScript
if ($LASTEXITCODE -ne 0) {
    throw "Failed to patch Discord desktop_core (exit code $LASTEXITCODE)."
}

# Register silent Startup auto-repatch helper so Discord updates don't wipe the hook
if (-not $NoStartupGuard) {
    $escapedScript = $patchScript.Replace('"', '""')
    $vbsContent = @"
Option Explicit
Dim fso, sh, disabledMarker
Set fso = CreateObject("Scripting.FileSystemObject")
disabledMarker = fso.BuildPath("$($installDir.Replace('"', '""'))", ".hook_disabled")
If Not fso.FileExists(disabledMarker) Then
  Set sh = CreateObject("WScript.Shell")
  sh.Run "powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File ""$escapedScript"" -Silent", 0, False
End If
"@
    [System.IO.File]::WriteAllText($startupVbs, $vbsContent, [System.Text.Encoding]::ASCII)
    Write-Ok "Installed silent auto-repatch helper for Discord updates."
}

# Restart Discord so hook loads immediately
if (-not $NoRestart) {
    $restarted = Restart-DiscordChannels
    if (-not $restarted) {
        Write-Warn "Discord is not currently running. Open Discord to start using Quest Helper."
    }
}

Write-Host ""
Write-Host "==========================================" -ForegroundColor Green
Write-Host "   CAI DAT THANH CONG!" -ForegroundColor Green
Write-Host "==========================================" -ForegroundColor Green
Write-Host "  * Mo Discord -> nhan Ctrl + Shift + Q (hoac bam nut Quest Helper)" -ForegroundColor White
Write-Host "  * Thu muc cai dat: $installDir" -ForegroundColor Gray
Write-Host "  * Go cai dat: chay $uninstallBat" -ForegroundColor Gray
Write-Host ""
