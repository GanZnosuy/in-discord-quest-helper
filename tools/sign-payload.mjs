#!/usr/bin/env node
/**
 * Detached Ed25519 signer for in_discord_quest_helper.js -> in_discord_quest_helper.sig.
 * Domain prefix: "IDQHP." + sha256Hex(normalized LF payload).
 * Key lookup order:
 *   1. process.env.ED25519_PRIV_PKCS8_PEM
 *   2. %LOCALAPPDATA%\Programs\DiscordQuestHelper\.owner_keys\ed25519_private.pem
 * Never prints or writes the private key.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function argValue(flag, fallback) {
  const idx = process.argv.indexOf(flag);
  if (idx !== -1 && idx + 1 < process.argv.length) return path.resolve(process.argv[idx + 1]);
  return fallback;
}

const payloadPath = argValue('--payload', path.join(ROOT, 'in_discord_quest_helper.js'));
const sigPath = argValue('--out', path.join(ROOT, 'in_discord_quest_helper.sig'));
const hookPath = argValue('--hook', path.join(ROOT, 'discord_core_hook.js'));

function loadPrivateKeyPem() {
  const fromEnv = String(process.env.ED25519_PRIV_PKCS8_PEM || '').trim();
  if (fromEnv) return fromEnv;
  const localAppData = process.env.LOCALAPPDATA || '';
  if (!localAppData) {
    throw new Error('Set ED25519_PRIV_PKCS8_PEM or LOCALAPPDATA to locate ed25519_private.pem');
  }
  const keyFile = path.join(localAppData, 'Programs', 'DiscordQuestHelper', '.owner_keys', 'ed25519_private.pem');
  if (!fs.existsSync(keyFile)) {
    throw new Error(`Private key not found at ${keyFile}`);
  }
  return fs.readFileSync(keyFile, 'utf8');
}

function extractPinnedSpki(hookFile) {
  const src = fs.readFileSync(hookFile, 'utf8');
  const m = src.match(/const\s+PUBLIC_SPKI_B64\s*=\s*'([^']+)'/);
  if (!m) throw new Error(`PUBLIC_SPKI_B64 not found in ${hookFile}`);
  return m[1];
}

const rawCode = fs.readFileSync(payloadPath, 'utf8');
const normalized = rawCode.replace(/\r\n/g, '\n');
const sha256Hex = crypto.createHash('sha256').update(normalized, 'utf8').digest('hex');
const message = Buffer.from(`IDQHP.${sha256Hex}`, 'utf8');

const privKey = crypto.createPrivateKey(loadPrivateKeyPem());
const sigBytes = crypto.sign(null, message, privKey);
const sigB64Url = sigBytes.toString('base64url');

// Verify against the exact public key pinned in discord_core_hook.js before writing
const pinnedSpki = extractPinnedSpki(hookPath);
const pubKey = crypto.createPublicKey({
  key: Buffer.from(pinnedSpki, 'base64'),
  format: 'der',
  type: 'spki',
});
const ok = crypto.verify(null, message, pubKey, sigBytes);
if (!ok) {
  throw new Error('Generated signature failed verification against PUBLIC_SPKI_B64 in discord_core_hook.js');
}

fs.writeFileSync(sigPath, sigB64Url, 'utf8');
console.log(`Signed ${path.basename(payloadPath)} -> ${path.basename(sigPath)} (sha256=${sha256Hex.slice(0, 12)}..., sig=${sigB64Url.length}B, verified=true)`);
