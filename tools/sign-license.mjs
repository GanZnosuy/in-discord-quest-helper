#!/usr/bin/env node
/**
 * Offline Ed25519 Pro License Signer (Owner Only)
 * Private key stays strictly offline outside the repository.
 *
 * Usage:
 *   node tools/sign-license.mjs --hwid IDQH-XXXX-XXXX-XXXX [--days 30|90|0] [--plan PRO_LIFETIME] [--key C:\path\to\ed25519_private.pem]
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

function parseArgs(argv) {
  const out = { days: 0, plan: 'PRO_LIFETIME', hwid: '', key: '' };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--hwid' && argv[i + 1]) out.hwid = String(argv[++i]).trim().toUpperCase();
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

if (!args.hwid || !/^IDQH-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}$/.test(args.hwid)) {
  console.error('Error: --hwid must match IDQH-XXXX-XXXX-XXXX (hex uppercase).');
  process.exit(1);
}
if (!fs.existsSync(keyPath)) {
  console.error(`Error: Ed25519 private key not found at: ${keyPath}`);
  process.exit(1);
}

const privPem = fs.readFileSync(keyPath, 'utf8');
const nowSec = Math.floor(Date.now() / 1000);
const expSec = args.days > 0 ? nowSec + Math.round(args.days * 86400) : 0;

const payload = {
  v: 1,
  tier: 'PRO',
  hwid: args.hwid,
  exp: expSec,
  iat: nowSec,
  plan: args.days > 0 ? `PRO_${args.days}D` : args.plan,
};

const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
const sigB64 = crypto.sign(null, Buffer.from(`IDQH1.${payloadB64}`, 'utf8'), privPem).toString('base64url');
const licenseKey = `IDQH1.${payloadB64}.${sigB64}`;

console.log('HWID:       ', payload.hwid);
console.log('Plan:       ', payload.plan);
console.log('Expires:    ', expSec === 0 ? 'NEVER (Lifetime)' : new Date(expSec * 1000).toISOString());
console.log('License Key:', licenseKey);
