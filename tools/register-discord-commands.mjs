#!/usr/bin/env node
/**
 * Registers /mua and /trangthai guild slash commands on Discord for IDQH Admin.
 * Runs locally with your bot token (never committed or sent through chat):
 *
 *   $env:DISCORD_BOT_TOKEN = "<BOT_TOKEN>"
 *   node tools/register-discord-commands.mjs
 */
const APP_ID = process.env.DISCORD_CLIENT_ID || '1584562537012404226';
const GUILD_ID = process.env.DISCORD_GUILD_ID || '1557757431369703444';
const TOKEN = String(process.env.DISCORD_BOT_TOKEN || '').trim();

if (!TOKEN) {
  console.error('Missing DISCORD_BOT_TOKEN env var.');
  process.exit(1);
}

const commands = [
  {
    name: 'mua',
    description: 'Tạo đơn mua gói Pro In-Discord Quest Helper và lấy mã QR ZaloPay',
    options: [
      {
        name: 'goi',
        description: 'Chọn gói Pro muốn mua',
        type: 3, // STRING
        required: true,
        choices: [
          { name: 'Pro 30 ngày — 29.000đ', value: 'PRO_30D' },
          { name: 'Pro 90 ngày — 69.000đ', value: 'PRO_90D' },
          { name: 'Pro Trọn đời — 149.000đ', value: 'PRO_LIFETIME' },
        ],
      },
    ],
  },
  {
    name: 'trangthai',
    description: 'Kiểm tra trạng thái đơn Pro của bạn',
    options: [
      {
        name: 'ma_don',
        description: 'Mã đơn (vd: IDQH123456), bỏ trống để xem đơn gần nhất',
        type: 3, // STRING
        required: false,
      },
    ],
  },
];

const url = `https://discord.com/api/v10/applications/${APP_ID}/guilds/${GUILD_ID}/commands`;
const res = await fetch(url, {
  method: 'PUT',
  headers: {
    Authorization: `Bot ${TOKEN}`,
    'Content-Type': 'application/json',
  },
  body: JSON.stringify(commands),
});

const text = await res.text();
if (!res.ok) {
  console.error(`Failed (${res.status}): ${text}`);
  process.exit(1);
}

const parsed = JSON.parse(text);
console.log(`Registered ${parsed.length} commands on guild ${GUILD_ID}: ${parsed.map((c) => '/' + c.name).join(', ')}`);
