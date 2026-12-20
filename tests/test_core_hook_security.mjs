import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HOOK_SRC = path.join(ROOT, 'discord_core_hook.js');

function runDirectHookHarness(bodyJs, tmpDir) {
  const localApp = path.join(tmpDir, 'LocalAppData');
  const appData = path.join(tmpDir, 'AppData');
  const hookDir = path.join(tmpDir, 'hook');
  fs.mkdirSync(path.join(localApp, 'Discord'), { recursive: true });
  fs.mkdirSync(path.join(appData, 'discord'), { recursive: true });
  fs.mkdirSync(hookDir, { recursive: true });
  const hookCopy = path.join(hookDir, 'discord_core_hook.js');
  if (!fs.existsSync(hookCopy)) {
    fs.copyFileSync(HOOK_SRC, hookCopy);
  }
  const runnerPath = path.join(tmpDir, `runner_${Date.now()}_${Math.random().toString(16).slice(2)}.cjs`);
  const code = `
const http = require('http');
const Module = require('module');
let capturedServer = null;
const origCreateServer = http.createServer;
http.createServer = function () {
  const srv = origCreateServer.apply(this, arguments);
  capturedServer = srv;
  return srv;
};
const origLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'electron') {
    return {
      app: { on() {} },
      BrowserWindow: {
        getAllWindows() {
          return [{
            webContents: {
              isDestroyed() { return false; },
              getURL() { return 'https://discord.com/channels/@me'; },
              on() {},
              executeJavaScript(js) {
                globalThis.__CAPTURED_RELAY__ = js;
                return Promise.resolve();
              },
            },
          }];
        },
      },
    };
  }
  return origLoad.apply(this, arguments);
};
// Dummy payload file so injectIntoWebContents fires with relay config
const fs = require('fs');
const path = require('path');
const hookDir = ${JSON.stringify(hookDir)};
fs.writeFileSync(path.join(hookDir, 'in_discord_quest_helper.js'), '/*noop*/', 'utf8');
require(${JSON.stringify(hookCopy)});
function extractRelayCfg(js) {
  const marker = "window[Symbol.for('agy.ui.qhub.relay')]={";
  const start = String(js || '').indexOf(marker);
  if (start < 0) return null;
  const end = String(js).indexOf(';}catch', start);
  if (end < 0) return null;
  return JSON.parse(String(js).slice(start + marker.length - 1, end));
}
function waitForRelay() {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const timer = setInterval(() => {
      if (capturedServer && capturedServer.address()) {
        const addr = capturedServer.address();
        const url = 'http://127.0.0.1:' + addr.port;
        const parsed = extractRelayCfg(globalThis.__CAPTURED_RELAY__);
        if (parsed) {
          clearInterval(timer);
          resolve(parsed);
          return;
        }
        clearInterval(timer);
        resolve({ url, token: null });
      } else if (Date.now() - start > 5000) {
        clearInterval(timer);
        reject(new Error('Relay server did not bind in time'));
      }
    }, 20);
  });
}
function postJson(url, body, headers = {}) {
  return fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  }).then(async (r) => ({ status: r.status, data: await r.json().catch(() => ({})) }));
}
(async () => {
  const localSec = path.join(process.env.LOCALAPPDATA, 'Discord', '.idqh_sec.json');
  const appSec = path.join(process.env.APPDATA, 'discord', '.idqh_sec.json');
  ${bodyJs}
  if (capturedServer) capturedServer.close();
})().catch((err) => {
  console.error(err);
  if (capturedServer) capturedServer.close();
  process.exit(1);
});
`;
  fs.writeFileSync(runnerPath, code, 'utf8');
  return spawnSync(process.execPath, [runnerPath], {
    env: {
      ...process.env,
      LOCALAPPDATA: localApp,
      APPDATA: appData,
    },
    encoding: 'utf8',
    timeout: 15000,
  });
}

test('discord_core_hook: Google link enforces origin, nonce lockout, avatar whitelist, and HMAC sealing', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'idqh-hook-sec-'));
  try {
    // Phase 1: wait for relay, grab token from injected script after listening, test /auth/google-link
    const phase1 = runDirectHookHarness(`
      const info = await waitForRelay();
      // Wait for buildInjectedCode inside setTimeout(scan, 2000) or read token via hook reload
      let relayCfg = info;
      if (!relayCfg.token) {
        await new Promise((r) => setTimeout(r, 2200));
        relayCfg = extractRelayCfg(globalThis.__CAPTURED_RELAY__);
        if (!relayCfg) throw new Error('Could not capture relay token: ' + String(globalThis.__CAPTURED_RELAY__ || '').slice(0, 120));
      }
      // 1. Start link session via authenticated relay endpoint
      const start = await postJson(relayCfg.url + '/sec/google-link-start', {}, { 'X-Agy-Relay-Token': relayCfg.token });
      if (start.status !== 200 || !start.data.nonce) throw new Error('google-link-start failed: ' + JSON.stringify(start));

      // 2. Reject untrusted origin
      const badOrig = await postJson(
        relayCfg.url + '/auth/google-link',
        { linkCode: start.data.nonce, name: 'Mallory', email: 'm@evil.test' },
        { Origin: 'https://evil.test' }
      );
      if (badOrig.status !== 403) throw new Error('Expected 403 for bad origin, got ' + badOrig.status);

      // 3. Five wrong nonce attempts lock out linkPending even for real nonce
      for (let i = 0; i < 5; i++) {
        const bad = await postJson(
          relayCfg.url + '/auth/google-link',
          { linkCode: '0'.repeat(32), name: 'Bad', email: 'bad@test.com' },
          { Origin: 'https://ganznosuy.github.io' }
        );
        if (bad.status !== 403) throw new Error('Expected 403 for wrong nonce #' + i);
      }
      const afterLock = await postJson(
        relayCfg.url + '/auth/google-link',
        { linkCode: start.data.nonce, name: 'Alice', email: 'alice@gmail.com' },
        { Origin: 'https://ganznosuy.github.io' }
      );
      if (afterLock.status !== 403) throw new Error('Expected 403 after 5 failed nonce attempts, got ' + afterLock.status);

      // 4. Fresh session: reject non-Google avatar host, keep valid Google avatar
      const start2 = await postJson(relayCfg.url + '/sec/google-link-start', {}, { 'X-Agy-Relay-Token': relayCfg.token });
      const okEvilPic = await postJson(
        relayCfg.url + '/auth/google-link',
        { linkCode: start2.data.nonce, name: 'Alice', email: 'alice@gmail.com', picture: 'https://evil.test/track.png' },
        { Origin: 'https://ganznosuy.github.io' }
      );
      if (okEvilPic.status !== 200) throw new Error('Expected 200 on valid link, got ' + okEvilPic.status);
      if (okEvilPic.data.googleProfile.picture !== '') {
        throw new Error('Expected non-Google avatar to be stripped, got ' + okEvilPic.data.picture);
      }

      // 5. Nonce is single-use
      const replay = await postJson(
        relayCfg.url + '/auth/google-link',
        { linkCode: start2.data.nonce, name: 'Replay', email: 'r@gmail.com' },
        { Origin: 'https://ganznosuy.github.io' }
      );
      if (replay.status !== 403) throw new Error('Expected 403 on nonce replay');

      // 6. Valid Google avatar URL is accepted and persisted
      const start3 = await postJson(relayCfg.url + '/sec/google-link-start', {}, { 'X-Agy-Relay-Token': relayCfg.token });
      const okGoodPic = await postJson(
        relayCfg.url + '/auth/google-link',
        { linkCode: start3.data.nonce, name: 'Alice', email: 'alice@gmail.com', picture: 'https://lh3.googleusercontent.com/a/test-avatar' },
        { Origin: 'https://ganznosuy.github.io' }
      );
      if (okGoodPic.status !== 200 || okGoodPic.data.googleProfile.picture !== 'https://lh3.googleusercontent.com/a/test-avatar') {
        throw new Error('Expected Google avatar to be preserved: ' + JSON.stringify(okGoodPic));
      }

      // 7. Query string on CORS preflight does not spoof /auth/google-link
      const optSpoof = await fetch(relayCfg.url + '/sec/status?x=/auth/google-link', {
        method: 'OPTIONS',
        headers: { Origin: 'https://ganznosuy.github.io' },
      });
      if (optSpoof.headers.get('access-control-allow-origin')) {
        throw new Error('Expected no ACAO header for spoofed query path');
      }
      console.log('PHASE1_OK');
    `, tmpDir);
    assert.equal(phase1.status, 0, `Phase 1 failed: ${phase1.stderr}\n${phase1.stdout}`);
    assert.match(phase1.stdout, /PHASE1_OK/);

    // Phase 2: reload cleanly and verify googleProfile persisted with valid HMAC (0 strikes)
    const phase2 = runDirectHookHarness(`
      await new Promise((r) => setTimeout(r, 2200));
      const relayCfg = extractRelayCfg(globalThis.__CAPTURED_RELAY__);
      if (!relayCfg) throw new Error('Phase 2 missing relay cfg');
      if (relayCfg.sec.strikes !== 0) throw new Error('Expected 0 strikes on valid reload, got ' + relayCfg.sec.strikes);
      if (!relayCfg.sec.googleProfile || relayCfg.sec.googleProfile.email !== 'alice@gmail.com') {
        throw new Error('googleProfile did not persist: ' + JSON.stringify(relayCfg.sec.googleProfile));
      }
      console.log('PHASE2_OK');
    `, tmpDir);
    assert.equal(phase2.status, 0, `Phase 2 failed: ${phase2.stderr}\n${phase2.stdout}`);
    assert.match(phase2.stdout, /PHASE2_OK/);

    // Phase 3: tamper with googleProfile inside .idqh_sec.json -> HMAC MUST detect and add +2 strikes
    const secFile = path.join(tmpDir, 'LocalAppData', 'Discord', '.idqh_sec.json');
    const secRaw = JSON.parse(fs.readFileSync(secFile, 'utf8'));
    secRaw.data.googleProfile.email = 'spoofed@evil.test';
    fs.writeFileSync(secFile, JSON.stringify(secRaw), 'utf8');

    const phase3 = runDirectHookHarness(`
      await new Promise((r) => setTimeout(r, 2200));
      const relayCfg = extractRelayCfg(globalThis.__CAPTURED_RELAY__);
      if (!relayCfg) throw new Error('Phase 3 missing relay cfg');
      if (relayCfg.sec.strikes < 2) {
        throw new Error('Expected HMAC tamper detection to add >=2 strikes, got ' + relayCfg.sec.strikes);
      }
      console.log('PHASE3_OK');
    `, tmpDir);
    assert.equal(phase3.status, 0, `Phase 3 failed: ${phase3.stderr}\n${phase3.stdout}`);
    assert.match(phase3.stdout, /PHASE3_OK/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
