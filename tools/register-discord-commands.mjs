#!/usr/bin/env node
/**
 * Registers /shop, /mua, and /trangthai as OPEN-ACCESS commands (anyone in server or DM).
 * Registers BOTH Global commands (universal + DM) AND Guild commands (instant in 4 Mùa -).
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

const openMeta = {
  default_member_permissions: null,
  dm_permission: true,
  integration_types: [0, 1], // Guild install + User install
  contexts: [0, 1, 2],       // Guild, Bot DM, Private Channel
};

const commands = [
  {
    name: 'shop',
    description: 'Mở bảng chọn gói Pro (từ 10.000đ) và xem trạng thái tài khoản',
    ...openMeta,
  },
  {
    name: 'mua',
    description: 'Tạo đơn mua gói Pro In-Discord Quest Helper và lấy mã QR ZaloPay',
    ...openMeta,
    options: [
      {
        name: 'goi',
        description: 'Chọn gói Pro muốn mua',
        type: 3, // STRING
        required: true,
        choices: [
          { name: '⚡ Pro 7 ngày — 10.000đ (Dùng thử)', value: 'PRO_7D' },
          { name: '💎 Pro 30 ngày — 29.000đ', value: 'PRO_30D' },
          { name: '🔥 Pro 90 ngày — 69.000đ', value: 'PRO_90D' },
          { name: '👑 Pro Trọn đời — 149.000đ', value: 'PRO_LIFETIME' },
        ],
      },
    ],
  },
  {
    name: 'trangthai',
    description: 'Kiểm tra trạng thái đơn Pro của bạn',
    ...openMeta,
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

async function putCommands(url, label, required) {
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
    if (required) {
      console.error(`${label} failed (${res.status}): ${text}`);
      process.exit(1);
    }
    console.warn(`[!] ${label} skipped (${res.status}): bot may not be invited to guild ${GUILD_ID} yet.`);
    return;
  }
  const parsed = JSON.parse(text);
  console.log(`[+] ${label}: registered ${parsed.length} commands (${parsed.map((c) => '/' + c.name).join(', ')})`);
}

await putCommands(`https://discord.com/api/v10/applications/${APP_ID}/commands`, 'Global', true);
await putCommands(`https://discord.com/api/v10/applications/${APP_ID}/guilds/${GUILD_ID}/commands`, `Guild ${GUILD_ID}`, false);
