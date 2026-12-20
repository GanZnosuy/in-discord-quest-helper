#!/usr/bin/env node
/**
 * Offline Ed25519 Single-Use Super-Long Pro License Signer (Owner Only)
 * Every generated key carries a unique 128-bit `jti` + 384-bit CSPRNG `salt` (~320-380+ chars)
 * and is flagged `once: true` so it can be activated strictly ONE time only.
 *
 * Usage:
 *   # Bound to one buyer HWID:
 *   node tools/sign-license.mjs --hwid IDQH-XXXX-XXXX-XXXX --days 0
 *
 *   # Pre-generated unbound single-use batch (burns on first device redemption via Worker):
 *   node tools/sign-license.mjs --any --days 30 --count 5
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

function parseArgs(argv) {
  const out = { days: 0, plan: 'PRO_LIFETIME', hwid: '', any: false, count: 1, key: '' };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--hwid' && argv[i + 1]) out.hwid = String(argv[++i]).trim().toUpperCase();
    else if (a === '--any') out.any = true;
    else if (a === '--count' && argv[i + 1]) out.count = Math.max(1, Math.min(50, Math.floor(Number(argv[++i]) || 1)));
    else if (a === '--days' && argv[i + 1]) out.days = Number(argv[++i]);
    else if (a === '--plan' && argv[i + 1]) out.plan = String(argv[++i]).trim();
    else if (a === '--key' && argv[i + 1]) out.key = String(argv[++i]).trim();
  }
  return out;
}

const args = parseArgs(process.argv);
const defaultKeyPath = path.join(
  process.env.LOCALAPPDATA || '',
  'Programs',
  'DiscordQuestHelper',
  '.owner_keys',
  'ed25519_private.pem'
);
const keyPath = args.key || defaultKeyPath;
const targetHwid = args.any ? 'ANY' : args.hwid;

if (!args.any && (!targetHwid || !/^IDQH-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}$/.test(targetHwid))) {
  console.error('Error: pass --hwid IDQH-XXXX-XXXX-XXXX or --any for single-use voucher keys.');
  process.exit(1);
}
if (!fs.existsSync(keyPath)) {
  console.error(`Error: Ed25519 private key not found at: ${keyPath}`);
  process.exit(1);
}

const privPem = fs.readFileSync(keyPath, 'utf8');
const nowSec = Math.floor(Date.now() / 1000);
const expSec = args.days > 0 ? nowSec + Math.round(args.days * 86400) : 0;
const plan = args.days > 0 ? `PRO_${args.days}D` : args.plan;

for (let i = 0; i < args.count; i++) {
  const jti = crypto.randomBytes(16).toString('hex');
  const salt = crypto.randomBytes(48).toString('base64url');
  const payload = {
    v: 1,
    tier: 'PRO',
    hwid: targetHwid,
    exp: expSec,
    iat: nowSec,
    plan,
    jti,
    once: true,
    salt,
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sigB64 = crypto.sign(null, Buffer.from(`IDQH1.${payloadB64}`, 'utf8'), privPem).toString('base64url');
  const licenseKey = `IDQH1.${payloadB64}.${sigB64}`;

  if (args.count > 1) console.log(`--- KEY #${i + 1} (${licenseKey.length} chars, jti=${jti}) ---`);
  else {
    console.log('HWID:       ', targetHwid);
    console.log('Plan:       ', plan);
    console.log('Single-Use: ', 'YES (burns on first activation)');
    console.log('Length:     ', `${licenseKey.length} characters`);
    console.log('JTI:        ', jti);
    console.log('Expires:    ', expSec === 0 ? 'NEVER (Lifetime)' : new Date(expSec * 1000).toISOString());
  }
  console.log(licenseKey);
}
