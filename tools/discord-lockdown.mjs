#!/usr/bin/env node
/**
 * Optional local Discord server lockdown helper (zero dependencies).
 * Creates a private category ("🔒 KHU KÍN") with #bot-điều-khiển, #bot-log, #duyệt-đơn
 * visible ONLY to the allowed role + specified bot roles, and hides those bot roles
 * from every public category.
 *
 * Defaults to --dry-run (safe preview). Pass --apply to execute changes.
 *
 * Required env vars:
 *   DISCORD_BOT_TOKEN   Bot token with Manage Channels + Manage Roles (runs strictly locally)
 *   DISCORD_GUILD_ID    Target server ID
 *   BOT_ROLE_IDS        Comma-separated role IDs of the 2 bots to hide inside the private zone
 * Optional:
 *   ALLOW_ROLE_NAME     Default: "🔒 Inner Circle"
 *   CATEGORY_NAME       Default: "🔒 KHU KÍN"
 */

const APPLY = process.argv.includes('--apply');
const TOKEN = String(process.env.DISCORD_BOT_TOKEN || '').trim();
const GUILD_ID = String(process.env.DISCORD_GUILD_ID || '').trim();
const BOT_ROLE_IDS = String(process.env.BOT_ROLE_IDS || '').split(',').map((s) => s.trim()).filter((s) => /^\d{15,22}$/.test(s));
const ALLOW_ROLE_NAME = String(process.env.ALLOW_ROLE_NAME || '🔒 Inner Circle').trim();
const CATEGORY_NAME = String(process.env.CATEGORY_NAME || '🔒 KHU KÍN').trim();

const VIEW_CHANNEL = 1n << 10n;
const SEND_MESSAGES = 1n << 11n;
const EMBED_LINKS = 1n << 14n;
const READ_HISTORY = 1n << 16n;
const USE_APP_COMMANDS = 1n << 31n;

if (!TOKEN || !/^\d{15,22}$/.test(GUILD_ID) || BOT_ROLE_IDS.length === 0) {
  console.error('Missing required env vars: DISCORD_BOT_TOKEN, DISCORD_GUILD_ID, BOT_ROLE_IDS');
  process.exit(1);
}

async function api(method, endpoint, body) {
  if (!APPLY && method !== 'GET') {
    console.log(`[DRY-RUN] ${method} ${endpoint}`, body ? JSON.stringify(body) : '');
    return { id: 'dry-run-id', name: body && body.name };
  }
  const res = await fetch(`https://discord.com/api/v10${endpoint}`, {
    method,
    headers: {
      Authorization: `Bot ${TOKEN}`,
      'Content-Type': 'application/json',
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) {
    const txt = await res.text().catch(() => '');
    throw new Error(`Discord API ${method} ${endpoint} failed (${res.status}): ${txt}`);
  }
  return res.status === 204 ? null : res.json();
}

const roles = await api('GET', `/guilds/${GUILD_ID}/roles`);
const channels = await api('GET', `/guilds/${GUILD_ID}/channels`);

let allowRole = roles.find((r) => r.name === ALLOW_ROLE_NAME);
if (!allowRole) {
  console.log(`Creating role "${ALLOW_ROLE_NAME}"...`);
  allowRole = await api('POST', `/guilds/${GUILD_ID}/roles`, {
    name: ALLOW_ROLE_NAME,
    permissions: '0',
    mentionable: false,
  });
}

const privateOverwrites = [
  { id: GUILD_ID, type: 0, allow: '0', deny: String(VIEW_CHANNEL) },
  {
    id: allowRole.id,
    type: 0,
    allow: String(VIEW_CHANNEL | SEND_MESSAGES | READ_HISTORY | USE_APP_COMMANDS),
    deny: '0',
  },
  ...BOT_ROLE_IDS.map((rid) => ({
    id: rid,
    type: 0,
    allow: String(VIEW_CHANNEL | SEND_MESSAGES | EMBED_LINKS | READ_HISTORY),
    deny: '0',
  })),
];

let privateCat = channels.find((c) => c.type === 4 && c.name === CATEGORY_NAME);
if (!privateCat) {
  console.log(`Creating private category "${CATEGORY_NAME}"...`);
  privateCat = await api('POST', `/guilds/${GUILD_ID}/channels`, {
    name: CATEGORY_NAME,
    type: 4,
    permission_overwrites: privateOverwrites,
  });
} else {
  console.log(`Updating permissions on existing "${CATEGORY_NAME}" (${privateCat.id})...`);
  await api('PATCH', `/channels/${privateCat.id}`, {
    permission_overwrites: privateOverwrites,
  });
}

for (const chName of ['bot-điều-khiển', 'bot-log', 'duyệt-đơn']) {
  const exists = channels.find((c) => c.type === 0 && c.name === chName && c.parent_id === privateCat.id);
  if (!exists) {
    console.log(`Creating private channel #${chName}...`);
    await api('POST', `/guilds/${GUILD_ID}/channels`, {
      name: chName,
      type: 0,
      parent_id: privateCat.id,
      permission_overwrites: privateOverwrites,
    });
  }
}

// Hide bot roles from every other (public) category
for (const cat of channels.filter((c) => c.type === 4 && c.id !== privateCat.id)) {
  const next = [...(cat.permission_overwrites || [])].filter((ow) => !BOT_ROLE_IDS.includes(ow.id));
  for (const rid of BOT_ROLE_IDS) {
    next.push({ id: rid, type: 0, allow: '0', deny: String(VIEW_CHANNEL) });
  }
  console.log(`Hiding ${BOT_ROLE_IDS.length} bot role(s) from public category "${cat.name}" (${cat.id})...`);
  await api('PATCH', `/channels/${cat.id}`, { permission_overwrites: next });
}

console.log(APPLY ? 'DONE: Private bot zone applied.' : 'DRY-RUN complete. Re-run with --apply to execute.');
