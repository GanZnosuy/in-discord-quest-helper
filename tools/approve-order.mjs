#!/usr/bin/env node
/**
 * One-command owner helper to approve a ZaloPay order and deliver a single-use ~375-char Pro key.
 * Reads Worker URL & ADMIN_API_KEY strictly from local .owner_keys/ (never committed to git).
 *
 * Usage:
 *   node tools/approve-order.mjs IDQH123456
 */
import fs from 'node:fs';
import path from 'node:path';

const code = String(process.argv[2] || '').trim().toUpperCase();
if (!/^IDQH[0-9]{6}$/.test(code)) {
  console.error('Usage: node tools/approve-order.mjs IDQH123456');
  process.exit(1);
}

const localAppData = process.env.LOCALAPPDATA || '';
const ownerDir = path.join(localAppData, 'Programs', 'DiscordQuestHelper', '.owner_keys');
const urlFile = path.join(ownerDir, 'worker_url.txt');
const keyFile = path.join(ownerDir, 'admin_api_key.txt');

if (!fs.existsSync(urlFile) || !fs.existsSync(keyFile)) {
  console.error(`Missing ${urlFile} or ${keyFile}. Run .\\license-worker\\deploy.ps1 first.`);
  process.exit(1);
}

const workerUrl = fs.readFileSync(urlFile, 'utf8').trim().replace(/\/+$/, '');
const adminKey = fs.readFileSync(keyFile, 'utf8').trim();

const res = await fetch(`${workerUrl}/admin/approve`, {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${adminKey}`,
  },
  body: JSON.stringify({ orderCode: code }),
});

const data = await res.json().catch(() => ({}));
if (!res.ok || !data.ok) {
  console.error(`Approve failed (HTTP ${res.status}):`, data.error || data);
  process.exit(1);
}

console.log(`APPROVED: ${data.orderCode}`);
console.log(`HWID:     ${data.hwid}`);
console.log(`EXP:      ${data.exp === 0 ? 'LIFETIME' : new Date(data.exp * 1000).toISOString()}`);
console.log(`KEY LEN:  ${String(data.licenseKey || '').length} chars`);
console.log(`(Buyer's browser modal receives this key automatically via polling / Google Order History.)`);
