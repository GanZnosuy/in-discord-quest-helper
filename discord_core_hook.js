'use strict';
// Electron main-process hook for native in-Discord Quest Helper UI.
// Safe no-op on any error; never interferes with Discord boot or core.asar exports.
// Includes a tightly-scoped loopback relay (127.0.0.1 ephemeral port + per-boot token)
// exclusively for https://<numericAppId>.discordsays.com/.proxy/acf/{authorize,quest/progress}.

const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');
const crypto = require('crypto');

const HOOK_SYM = Symbol.for('agy.discord.core_hook.v2');
if (process[HOOK_SYM]) {
  return;
}
Object.defineProperty(process, HOOK_SYM, {
  value: true,
  configurable: true,
  enumerable: false,
  writable: false,
});

const PAYLOAD_FILE = path.join(__dirname, 'in_discord_quest_helper.js');
const DISABLED_MARKER = path.join(__dirname, '.hook_disabled');
const HOOKED_WC = new WeakSet();
const NUMERIC_ID = /^\d+$/;
const MAX_BODY_BYTES = 65536;
const RELAY_TIMEOUT_MS = 15000;
const ALLOWED_ORIGIN_RE = /^https:\/\/(?:canary\.|ptb\.)?discord(?:app)?\.com$/i;

let payloadCache = { mtimeMs: -1, code: '' };
let relayInfo = null; // { url, token, server }

function isHookDisabled() {
  try {
    return fs.existsSync(DISABLED_MARKER);
  } catch (_) {
    return false;
  }
}

function isMainDiscordAppUrl(url) {
  const u = String(url || '');
  if (!/^https:\/\/(?:canary\.|ptb\.)?discord(?:app)?\.com\//i.test(u)) return false;
  if (/\/(?:popout|overlay)(?:-[^/?#]*|\/|\?|$)/i.test(u)) return false;
  return true;
}

function isValidDiscordSaysReferrer(appId, referrer) {
  if (!NUMERIC_ID.test(String(appId || ''))) return false;
  try {
    const u = new URL(String(referrer || ''));
    return u.protocol === 'https:' && u.hostname === `${appId}.discordsays.com`;
  } catch (_) {
    return false;
  }
}

function postDiscordSays(targetUrl, headers, bodyStr) {
  return new Promise((resolve) => {
    try {
      const u = new URL(targetUrl);
      const buf = Buffer.from(bodyStr, 'utf8');
      const req = https.request(
        {
          protocol: 'https:',
          hostname: u.hostname,
          port: 443,
          path: u.pathname + u.search,
          method: 'POST',
          headers: {
            ...headers,
            'Content-Length': buf.length,
          },
          timeout: RELAY_TIMEOUT_MS,
        },
        (res) => {
          const chunks = [];
          let total = 0;
          res.on('data', (c) => {
            total += c.length;
            if (total <= 1024 * 1024) chunks.push(c);
          });
          res.on('end', () => {
            const status = Number(res.statusCode || 0);
            resolve({
              ok: status >= 200 && status < 300,
              status,
              body: Buffer.concat(chunks).toString('utf8'),
            });
          });
        }
      );
      req.on('timeout', () => {
        req.destroy(new Error('discordsays request timeout'));
      });
      req.on('error', (err) => {
        resolve({ ok: false, status: 0, body: JSON.stringify({ error: String((err && err.message) || err) }) });
      });
      req.write(buf);
      req.end();
    } catch (err) {
      resolve({ ok: false, status: 0, body: JSON.stringify({ error: String((err && err.message) || err) }) });
    }
  });
}

function setCorsHeaders(req, res) {
  const origin = String(req.headers.origin || '');
  if (ALLOWED_ORIGIN_RE.test(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  }
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Agy-Relay-Token');
  res.setHeader('Access-Control-Max-Age', '600');
}

function sendJson(res, status, obj) {
  const data = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(data);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let len = 0;
    req.on('data', (chunk) => {
      len += chunk.length;
      if (len > MAX_BODY_BYTES) {
        reject(new Error('payload too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'));
      } catch (_) {
        reject(new Error('invalid json'));
      }
    });
    req.on('error', reject);
  });
}

function startLoopbackRelay() {
  if (relayInfo) return relayInfo;
  try {
    const token = crypto.randomBytes(24).toString('hex');
    const server = http.createServer(async (req, res) => {
      setCorsHeaders(req, res);
      if (req.method === 'OPTIONS') {
        res.writeHead(204);
        res.end();
        return;
      }
      if (req.method !== 'POST') {
        return sendJson(res, 405, { ok: false, status: 405, body: '{"error":"method not allowed"}' });
      }
      const reqToken = String(req.headers['x-agy-relay-token'] || '');
      if (!reqToken || reqToken !== token) {
        return sendJson(res, 403, { ok: false, status: 403, body: '{"error":"forbidden"}' });
      }
      const urlPath = String(req.url || '').split('?')[0];
      if (urlPath !== '/acf/authorize' && urlPath !== '/acf/quest/progress') {
        return sendJson(res, 404, { ok: false, status: 404, body: '{"error":"not found"}' });
      }

      let body;
      try {
        body = await readJsonBody(req);
      } catch (err) {
        return sendJson(res, 400, { ok: false, status: 400, body: JSON.stringify({ error: err.message }) });
      }

      const appId = String(body.appId || '');
      const questId = String(body.questId || '');
      const referrer = String(body.referrer || '');
      if (!NUMERIC_ID.test(appId) || !NUMERIC_ID.test(questId) || !isValidDiscordSaysReferrer(appId, referrer)) {
        return sendJson(res, 400, { ok: false, status: 400, body: '{"error":"invalid request params"}' });
      }

      if (urlPath === '/acf/authorize') {
        const authCode = String(body.authCode || '');
        if (!authCode) {
          return sendJson(res, 400, { ok: false, status: 400, body: '{"error":"missing authCode"}' });
        }
        const out = await postDiscordSays(
          `https://${appId}.discordsays.com/.proxy/acf/authorize`,
          {
            'Content-Type': 'application/json',
            'X-Auth-Token': '',
            'X-Discord-Quest-ID': questId,
            Referer: referrer,
          },
          JSON.stringify({ code: authCode })
        );
        return sendJson(res, 200, out);
      }

      const dsToken = String(body.token || '');
      const target = Number(body.target);
      if (!dsToken || !Number.isFinite(target) || target <= 0) {
        return sendJson(res, 400, { ok: false, status: 400, body: '{"error":"invalid progress params"}' });
      }
      const out = await postDiscordSays(
        `https://${appId}.discordsays.com/.proxy/acf/quest/progress`,
        {
          'Content-Type': 'application/json',
          'X-Auth-Token': dsToken,
          'X-Discord-Quest-ID': questId,
          Referer: referrer,
        },
        JSON.stringify({ progress: target, quest_id: questId })
      );
      return sendJson(res, 200, out);
    });

    server.on('error', () => {
      relayInfo = null;
    });
    server.listen(0, '127.0.0.1', () => {
      try {
        const addr = server.address();
        if (addr && typeof addr === 'object' && addr.port) {
          relayInfo = {
            url: `http://127.0.0.1:${addr.port}`,
            token,
            server,
          };
        }
      } catch (_) {}
    });
    if (typeof server.unref === 'function') server.unref();
  } catch (_) {
    relayInfo = null;
  }
  return relayInfo;
}

function readPayloadCached(cb) {
  fs.stat(PAYLOAD_FILE, (stErr, st) => {
    if (stErr || !st || !st.isFile()) return cb(null);
    if (payloadCache.code && payloadCache.mtimeMs === st.mtimeMs) {
      return cb(payloadCache.code);
    }
    fs.readFile(PAYLOAD_FILE, 'utf8', (rdErr, code) => {
      if (rdErr || !code) return cb(null);
      payloadCache = { mtimeMs: st.mtimeMs, code };
      cb(code);
    });
  });
}

function buildInjectedCode(code) {
  if (relayInfo && relayInfo.url && relayInfo.token) {
    const cfg = JSON.stringify({ url: relayInfo.url, token: relayInfo.token });
    return `try{window[Symbol.for('agy.ui.qhub.relay')]=${cfg};}catch(_){}\n${code}`;
  }
  return code;
}

function injectIntoWebContents(wc) {
  try {
    if (isHookDisabled() || !wc || wc.isDestroyed()) return;
    if (!isMainDiscordAppUrl(wc.getURL())) return;
    readPayloadCached((code) => {
      try {
        if (!code || isHookDisabled() || wc.isDestroyed()) return;
        if (!isMainDiscordAppUrl(wc.getURL())) return;
        wc.executeJavaScript(buildInjectedCode(code), true).catch(() => {});
      } catch (_) {}
    });
  } catch (_) {}
}

function attachWebContents(wc) {
  try {
    if (!wc || wc.isDestroyed() || HOOKED_WC.has(wc)) return;
    HOOKED_WC.add(wc);
    wc.on('dom-ready', () => injectIntoWebContents(wc));
    wc.on('did-finish-load', () => injectIntoWebContents(wc));
    injectIntoWebContents(wc);
  } catch (_) {}
}

function broadcastAllWindows(electron) {
  try {
    if (!electron || !electron.BrowserWindow || typeof electron.BrowserWindow.getAllWindows !== 'function') return;
    for (const win of electron.BrowserWindow.getAllWindows()) {
      if (win && win.webContents) {
        attachWebContents(win.webContents);
        injectIntoWebContents(win.webContents);
      }
    }
  } catch (_) {}
}

function installHook() {
  try {
    if (isHookDisabled()) return;
    startLoopbackRelay();
    const electron = require('electron');
    if (!electron || !electron.app) return;

    electron.app.on('browser-window-created', (_ev, win) => {
      try {
        if (win && win.webContents) attachWebContents(win.webContents);
      } catch (_) {}
    });

    const scan = () => broadcastAllWindows(electron);
    scan();
    setImmediate(scan);
    setTimeout(scan, 2000);

    // Hot-reload payload changes into running Discord windows without CDP or restart
    let watchTimer = null;
    try {
      const watcher = fs.watch(__dirname, { persistent: false }, (_ev, filename) => {
        if (filename && filename !== 'in_discord_quest_helper.js') return;
        clearTimeout(watchTimer);
        watchTimer = setTimeout(() => {
          payloadCache.mtimeMs = -1;
          broadcastAllWindows(electron);
        }, 350);
      });
      if (watcher && typeof watcher.unref === 'function') watcher.unref();
    } catch (_) {}
  } catch (_) {}
}

installHook();
