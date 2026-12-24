#Requires -Version 5.1
<#
.SYNOPSIS
    Configures Discord OAuth2 + Interactive Bot secrets on Cloudflare Worker
    and registers /mua, /trangthai + clickable #mua-pro shop message.
    Secrets are entered masked locally and NEVER printed or committed.
#>
$ErrorActionPreference = "Stop"
$AppId = "1584562537012404226"
$RepoRoot = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
$WorkerDir = Join-Path $RepoRoot "license-worker"
$StageDir = Join-Path $env:TEMP "idqh-worker-secret-stage"

Write-Host ""
Write-Host "==========================================================" -ForegroundColor Magenta
Write-Host "   IDQH Admin Discord Bot & OAuth2 Setup ($AppId)" -ForegroundColor Magenta
Write-Host "==========================================================" -ForegroundColor Magenta
Write-Host "Lay 2 gia tri tai https://discord.com/developers/applications/$AppId" -ForegroundColor Cyan
Write-Host "  1. OAuth2 -> Client Secret" -ForegroundColor White
Write-Host "  2. Bot    -> Reset Token (Copy Bot Token)" -ForegroundColor White
Write-Host ""

$secClientSecret = Read-Host -AsSecureString "Dan DISCORD_CLIENT_SECRET (an khi nhap)"
$secBotToken     = Read-Host -AsSecureString "Dan DISCORD_BOT_TOKEN (an khi nhap)"

function ConvertFrom-SecurePlain([Security.SecureString]$s) {
    $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($s)
    try { return [Runtime.InteropServices.Marshal]::PtrToStringAuto($bstr) }
    finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr) }
}

$plainSecret = (ConvertFrom-SecurePlain $secClientSecret).Trim()
$plainBot    = (ConvertFrom-SecurePlain $secBotToken).Trim()

if (-not $plainSecret -or -not $plainBot) {
    throw "Thieu DISCORD_CLIENT_SECRET hoac DISCORD_BOT_TOKEN."
}

if (Test-Path -LiteralPath $StageDir) { Remove-Item -Recurse -Force -LiteralPath $StageDir }
New-Item -ItemType Directory -Path $StageDir -Force | Out-Null
Copy-Item "$WorkerDir\wrangler.toml" "$StageDir\wrangler.toml" -Force

try {
    # 1. Verify bot token directly against Discord API
    $headers = @{ Authorization = "Bot $plainBot" }
    $me = Invoke-RestMethod -Uri "https://discord.com/api/v10/users/@me" -Headers $headers -Method GET -TimeoutSec 15
    Write-Host "[+] Discord Bot xac thuc OK: $($me.username) ($($me.id))" -ForegroundColor Green

    # 1b. Ensure bot is already invited to guild 4 Mua - (1557757431369703444)
    $guildId = "1557757431369703444"
    $inviteUrl = "https://discord.com/oauth2/authorize?client_id=$AppId&permissions=274877975552&scope=bot%20applications.commands"
    $inGuild = $false
    try {
        Invoke-RestMethod -Uri "https://discord.com/api/v10/guilds/$guildId" -Headers $headers -Method GET -TimeoutSec 15 | Out-Null
        $inGuild = $true
        Write-Host "[+] Bot da o trong server 4 Mua - ($guildId)." -ForegroundColor Green
    } catch {
        Write-Host "[!] Bot chua duoc moi vao server 4 Mua -!" -ForegroundColor Yellow
        Write-Host "    Mo link sau de moi bot: $inviteUrl" -ForegroundColor Cyan
        try { Start-Process $inviteUrl } catch {}
        Read-Host "    Sau khi them bot vao server '4 Mua -', nhan ENTER de tiep tuc" | Out-Null
    }

    # 2. Upload both secrets to Cloudflare Worker from %TEMP% stage
    Set-Location $StageDir
    $ErrorActionPreference = "Continue"
    $plainSecret | npx --yes wrangler secret put DISCORD_CLIENT_SECRET | Out-Host
    if ($LASTEXITCODE -ne 0) { throw "Failed to upload DISCORD_CLIENT_SECRET" }
    $plainBot | npx --yes wrangler secret put DISCORD_BOT_TOKEN | Out-Host
    if ($LASTEXITCODE -ne 0) { throw "Failed to upload DISCORD_BOT_TOKEN" }
    $ErrorActionPreference = "Stop"

    # 3. Register slash commands and post #mua-pro clickable shop panel
    Set-Location $RepoRoot
    $env:DISCORD_BOT_TOKEN = $plainBot
    node tools/register-discord-commands.mjs
    if ($LASTEXITCODE -ne 0) { throw "register-discord-commands.mjs failed" }
    node tools/post-shop-message.mjs
    if ($LASTEXITCODE -ne 0) { throw "post-shop-message.mjs failed" }

    # 4. Send quick test embed to #duyet-don (1584567097135202304) to confirm bot permissions
    $adminCh = "1584567097135202304"
    $testBody = @{
        embeds = @(
            @{
                title = "✅ IDQH Admin Bot đã kết nối kênh duyệt đơn thành công!"
                color = 0x22c55e
                description = "Từ giờ mỗi khi khách báo chuyển khoản, bot sẽ gửi thẻ duyệt đơn **ngay tại đây** và **DM riêng cho Admin**."
            }
        )
    } | ConvertTo-Json -Depth 5
    Invoke-RestMethod -Uri "https://discord.com/api/v10/channels/$adminCh/messages" -Headers @{ Authorization = "Bot $plainBot"; "Content-Type" = "application/json" } -Method POST -Body ([System.Text.Encoding]::UTF8.GetBytes($testBody)) -TimeoutSec 15 | Out-Null
    Write-Host "[+] Da gui tin nhan kiem tra vao #duyet-don ($adminCh)!" -ForegroundColor Green

    Write-Host ""
    Write-Host "[+] HOAN TAT! Bot Discord (#mua-pro, /mua, /trangthai) va '+ Lien ket Discord' da hoat dong!" -ForegroundColor Green
} finally {
    Remove-Item Env:\DISCORD_BOT_TOKEN -ErrorAction SilentlyContinue
    $plainSecret = $null
    $plainBot = $null
    Set-Location $RepoRoot
    if (Test-Path -LiteralPath $StageDir) { Remove-Item -Recurse -Force -LiteralPath $StageDir -ErrorAction SilentlyContinue }
}
