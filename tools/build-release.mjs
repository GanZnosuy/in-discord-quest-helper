#!/usr/bin/env node
/**
 * Builds minified, closed-source web distribution artifacts into docs/dl/.
 * Stages esbuild work in %TEMP% to avoid OneDrive filesystem traversal issues.
 * Signs docs/dl/in_discord_quest_helper.js -> docs/dl/in_discord_quest_helper.sig
 * and verifies the detached Ed25519 signature against docs/dl/discord_core_hook.js.
 */
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = path.join(ROOT, 'docs', 'dl');
const STAGE_DIR = path.join(os.tmpdir(), 'idqh-esbuild-work');

fs.mkdirSync(OUT_DIR, { recursive: true });
fs.rmSync(STAGE_DIR, { recursive: true, force: true });
fs.mkdirSync(STAGE_DIR, { recursive: true });

function runEsbuild(inFile, outFile, platform) {
  const stagedIn = path.join(STAGE_DIR, path.basename(inFile));
  const stagedOut = path.join(STAGE_DIR, path.basename(inFile) + '.min.js');
  fs.copyFileSync(inFile, stagedIn);
  const npxCmd = process.platform === 'win32' ? 'npx.cmd' : 'npx';
  const args = [
    '--yes',
    'esbuild@0.25.0',
    stagedIn,
    '--minify',
    '--legal-comments=none',
    `--target=${platform === 'node' ? 'node18' : 'es2022'}`,
    `--outfile=${stagedOut}`,
  ];
  execFileSync(npxCmd, args, {
    cwd: STAGE_DIR,
    stdio: 'inherit',
    shell: process.platform === 'win32',
  });
  fs.copyFileSync(stagedOut, outFile);
}

try {
  const hookSrc = path.join(ROOT, 'discord_core_hook.js');
  const payloadSrc = path.join(ROOT, 'in_discord_quest_helper.js');
  const hookOut = path.join(OUT_DIR, 'discord_core_hook.js');
  const payloadOut = path.join(OUT_DIR, 'in_discord_quest_helper.js');
  const sigOut = path.join(OUT_DIR, 'in_discord_quest_helper.sig');

  runEsbuild(hookSrc, hookOut, 'node');
  runEsbuild(payloadSrc, payloadOut, 'browser');

  // Sign the minified payload against the minified hook's pinned PUBLIC_SPKI_B64
  execFileSync(
    process.execPath,
    [path.join(ROOT, 'tools', 'sign-payload.mjs'), '--payload', payloadOut, '--out', sigOut, '--hook', hookOut],
    { cwd: ROOT, stdio: 'inherit' }
  );

  // Copy installer helpers into docs/dl/
  for (const name of ['install.ps1', 'DiscordQuestHelper-Setup.bat', 'install_discord_hook.ps1', 'uninstall_discord_hook.ps1']) {
    fs.copyFileSync(path.join(ROOT, name), path.join(OUT_DIR, name));
  }

  // Final independent verification of docs/dl signature
  const hookText = fs.readFileSync(hookOut, 'utf8');
  const spkiMatch = hookText.match(/PUBLIC_SPKI_B64\s*=\s*['"]([^'"]+)['"]/);
  if (!spkiMatch) throw new Error('PUBLIC_SPKI_B64 missing from minified docs/dl/discord_core_hook.js');
  const pubKey = crypto.createPublicKey({ key: Buffer.from(spkiMatch[1], 'base64'), format: 'der', type: 'spki' });
  const payloadNorm = fs.readFileSync(payloadOut, 'utf8').replace(/\r\n/g, '\n');
  const hashHex = crypto.createHash('sha256').update(payloadNorm, 'utf8').digest('hex');
  const sigBytes = Buffer.from(fs.readFileSync(sigOut, 'utf8').trim(), 'base64url');
  const ok = crypto.verify(null, Buffer.from(`IDQHP.${hashHex}`, 'utf8'), pubKey, sigBytes);
  if (!ok) throw new Error('Final Ed25519 verification failed for docs/dl/ artifacts');

  const hookStat = fs.statSync(hookOut);
  const payStat = fs.statSync(payloadOut);
  console.log(`Built docs/dl/ successfully: hook=${hookStat.size}B, payload=${payStat.size}B, sig=${sigBytes.length}B (verified=true)`);
} finally {
  fs.rmSync(STAGE_DIR, { recursive: true, force: true });
}
