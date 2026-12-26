@echo off
setlocal
chcp 65001 >nul
title In-Discord Quest Helper - Auto Installer

set "BASE_URL=https://ganznosuy.github.io/in-discord-quest-helper/dl"
set "MODE="
if /I "%~1"=="/uninstall" set "MODE=-Uninstall"
if /I "%~1"=="-uninstall" set "MODE=-Uninstall"
if /I "%~1"=="uninstall" set "MODE=-Uninstall"

echo.
echo ==========================================================
echo    In-Discord Quest Helper - Tu dong cai dat tat ca
echo ==========================================================
echo.

powershell.exe -NoProfile -ExecutionPolicy Bypass -Command ^
  "$ErrorActionPreference='Stop';" ^
  "try{[Net.ServicePointManager]::SecurityProtocol=[Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12}catch{};" ^
  "$t=[DateTimeOffset]::UtcNow.ToUnixTimeSeconds();" ^
  "$u='%BASE_URL%/install.ps1?t='+$t;" ^
  "$p=Join-Path $env:TEMP 'idqh_install.ps1';" ^
  "Write-Host '[*] Downloading installer...' -ForegroundColor Cyan;" ^
  "Invoke-WebRequest -Uri $u -OutFile $p -UseBasicParsing -TimeoutSec 30;" ^
  "& $p %MODE%;" ^
  "Remove-Item -LiteralPath $p -Force -ErrorAction SilentlyContinue"

if errorlevel 1 (
  echo.
  echo [!] Co loi xay ra khi cai dat. Kiem tra ket noi mang va thu lai.
  pause
  exit /b 1
)

echo.
echo Nhan phim bat ky de dong cua so nay...
pause >nul
endlocal
