'use strict';
// Electron main-process hook for native in-Discord Quest Helper UI.
// Safe no-op on any error; never interferes with Discord boot or core.asar exports.
// Authoritative Ed25519 HWID license verifier, dual-mirror HMAC tamper/strike lockout,
// and CSP-exempt loopback relay strictly for https://<numericAppId>.discordsays.com/.proxy/acf/*.

const fs = require('fs');
const path = require('path');
const os = require('os');
const http = require('http');
const https = require('https');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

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
const PAYLOAD_SIG_FILE = path.join(__dirname, 'in_discord_quest_helper.sig');
const AD_VIDEO_FILE = path.join(__dirname, 'pro-ad-spotify.mp4');
const AD_VIDEO_URL = 'https://ganznosuy.github.io/in-discord-quest-helper/assets/pro-ad-spotify.mp4';
const MAX_AD_VIDEO_BYTES = 5 * 1024 * 1024;
const LICENSE_FILE = path.join(__dirname, 'license.key');
const DISABLED_MARKER = path.join(__dirname, '.hook_disabled');
const HOOKED_WC = new WeakSet();
const NUMERIC_ID = /^\d+$/;
const MAX_BODY_BYTES = 65536;
const RELAY_TIMEOUT_MS = 15000;
const MAX_STRIKES = 5;
const ALLOWED_ORIGIN_RE = /^https:\/\/(?:canary\.|ptb\.)?discord(?:app)?\.com$/i;

// Ed25519 SPKI Public Key (32-byte Curve25519 verify-only key; private key never shipped)
const PUBLIC_SPKI_B64 = 'MCowBQYDK2VwAyEAKXnseICS2jXP4JUV6RkTTwKfcC75B8tzi9Uog/KpoB0=';
const PUBLIC_KEY_OBJ = crypto.createPublicKey({
  key: Buffer.from(PUBLIC_SPKI_B64, 'base64'),
  format: 'der',
  type: 'spki',
});

let payloadCache = { mtimeMs: -1, sigMtimeMs: -1, code: '', sig: '' };
let relayInfo = null;
let cachedIdentity = null;

// ==================== MACHINE HWID & DUAL-MIRROR SEALED STATE ====================
function readMachineGuid() {
  try {
    const out = execFileSync(
      'reg.exe',
      ['query', 'HKLM\\SOFTWARE\\Microsoft\\Cryptography', '/v', 'MachineGuid'],
      { encoding: 'utf8', windowsHide: true, timeout: 2500 }
    );
    const m = out.match(/MachineGuid\s+REG_SZ\s+([^\r\n]+)/i);
    if (m && m[1]) return m[1].trim();
  } catch (_) {}
  return [os.hostname(), os.platform(), os.arch(), (os.cpus()[0] && os.cpus()[0].model) || ''].join('|');
}

function getMachineIdentity() {
  if (cachedIdentity) return cachedIdentity;
  const raw = readMachineGuid().toLowerCase();
  const hwidFull = crypto.createHash('sha256').update('idqh-hwid-v1:' + raw).digest('hex');
  const hwid =
    'IDQH-' +
    hwidFull.slice(0, 4).toUpperCase() +
    '-' +
    hwidFull.slice(4, 8).toUpperCase() +
    '-' +
    hwidFull.slice(8, 12).toUpperCase();
  const sealKey = crypto.createHash('sha256').update('idqh-seal-v1:' + hwidFull).digest();
  cachedIdentity = { hwid, hwidFull, sealKey };
  return cachedIdentity;
}

function todayDateKey() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function getStatePaths() {
  const p = [];
  if (process.env.LOCALAPPDATA) p.push(path.join(process.env.LOCALAPPDATA, 'Discord', '.idqh_sec.json'));
  if (process.env.APPDATA) p.push(path.join(process.env.APPDATA, 'discord', '.idqh_sec.json'));
  p.push(path.join(__dirname, '.idqh_sec.json'));
  return [...new Set(p)];
}

function safeEqualStr(a, b) {
  const sa = String(a || '');
  const sb = String(b || '');
  if (!sa || !sb) return false;
  const ba = Buffer.from(sa, 'utf8');
  const bb = Buffer.from(sb, 'utf8');
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

const WORKER_API_DEFAULT = 'https://idqh-license-worker.vuongvanan1904.workers.dev';
const ALLOWED_AVATAR_RE = /^https:\/\/(?:lh[0-9a-z-]*\.googleusercontent\.com|googleusercontent\.com|cdn\.discordapp\.com)\//i;

function sanitizeGoogleProfile(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const email = String(raw.email || '').trim().toLowerCase().slice(0, 160);
  const name = String(raw.name || '').trim().slice(0, 80);
  if (!email && !name) return null;
  const picRaw = String(raw.picture || '').trim().slice(0, 320);
  const picture = ALLOWED_AVATAR_RE.test(picRaw) ? picRaw : '';
  return {
    name: name || email,
    email,
    picture,
    linkedAt: Number(raw.linkedAt || Date.now()),
  };
}

function sanitizeDeviceAuth(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const refreshToken = String(raw.refreshToken || '').trim().slice(0, 128);
  const accountId = String(raw.accountId || '').trim().slice(0, 64);
  const name = String(raw.name || '').trim().slice(0, 80);
  const email = String(raw.email || '').trim().toLowerCase().slice(0, 160);
  const picRaw = String(raw.picture || '').trim().slice(0, 320);
  const picture = ALLOWED_AVATAR_RE.test(picRaw) ? picRaw : '';
  if (!refreshToken && !accountId && !name && !email) return null;
  return {
    accountId,
    name: name || email || 'Tài khoản Pro',
    email,
    picture,
    refreshToken,
    linkedAt: Number(raw.linkedAt || Date.now()),
  };
}

function computeStateMac(sealKey, dataObj) {
  const canonicalObj = {
    hwid: dataObj.hwid,
    strikes: Number(dataObj.strikes || 0),
    locked: Boolean(dataObj.locked),
    lockReason: String(dataObj.lockReason || ''),
    dailyDate: String(dataObj.dailyDate || ''),
    dailyCount: Number(dataObj.dailyCount || 0),
    licenseToken: String(dataObj.licenseToken || ''),
    usedJtis: Array.isArray(dataObj.usedJtis) ? dataObj.usedJtis : [],
  };
  const gp = sanitizeGoogleProfile(dataObj.googleProfile);
  if (gp) canonicalObj.googleProfile = gp;
  const da = sanitizeDeviceAuth(dataObj.deviceAuth);
  if (da) canonicalObj.deviceAuth = da;
  return crypto.createHmac('sha256', sealKey).update(JSON.stringify(canonicalObj), 'utf8').digest('hex');
}

function loadSealedSecurityState() {
  const { hwid, sealKey } = getMachineIdentity();
  const today = todayDateKey();
  const merged = {
    hwid,
    strikes: 0,
    locked: false,
    lockReason: '',
    dailyDate: today,
    dailyCount: 0,
    licenseToken: '',
    usedJtis: [],
    googleProfile: null,
    deviceAuth: null,
  };
  let tamperDetected = false;

  for (const fp of getStatePaths()) {
    try {
      if (!fs.existsSync(fp)) continue;
      const parsed = JSON.parse(fs.readFileSync(fp, 'utf8'));
      if (!parsed || typeof parsed !== 'object' || !parsed.data || !parsed.mac) {
        tamperDetected = true;
        continue;
      }
      const expectedMac = computeStateMac(sealKey, parsed.data);
      const a = Buffer.from(String(parsed.mac), 'hex');
      const b = Buffer.from(expectedMac, 'hex');
      if (a.length !== b.length || !crypto.timingSafeEqual(a, b) || parsed.data.hwid !== hwid) {
        tamperDetected = true;
        continue;
      }
      const d = parsed.data;
      if (Number(d.strikes || 0) > merged.strikes) merged.strikes = Number(d.strikes);
      if (d.locked) {
        merged.locked = true;
        merged.lockReason = String(d.lockReason || 'Phát hiện can thiệp bản quyền quá giới hạn');
      }
      if (d.dailyDate === today && Number(d.dailyCount || 0) > merged.dailyCount) {
        merged.dailyCount = Number(d.dailyCount);
      }
      if (d.licenseToken && !merged.licenseToken) {
        merged.licenseToken = String(d.licenseToken);
      }
      if (Array.isArray(d.usedJtis)) {
        merged.usedJtis = [...new Set([...merged.usedJtis, ...d.usedJtis.map(String)])];
      }
      const gp = sanitizeGoogleProfile(d.googleProfile);
      if (gp && (!merged.googleProfile || gp.linkedAt > merged.googleProfile.linkedAt)) {
        merged.googleProfile = gp;
      }
      const da = sanitizeDeviceAuth(d.deviceAuth);
      if (da && (!merged.deviceAuth || da.linkedAt > merged.deviceAuth.linkedAt)) {
        merged.deviceAuth = da;
      }
    } catch (_) {
      tamperDetected = true;
    }
  }

  // Load license.key from install folder if present
  try {
    if (fs.existsSync(LICENSE_FILE)) {
      const fileTok = fs.readFileSync(LICENSE_FILE, 'utf8').trim();
      if (fileTok) merged.licenseToken = fileTok;
    }
  } catch (_) {}

  if (tamperDetected) {
    merged.strikes += 2;
    if (merged.strikes >= MAX_STRIKES) {
      merged.locked = true;
      merged.lockReason = 'Khóa HWID: phát hiện chỉnh sửa tệp trạng thái bảo mật (.idqh_sec)';
    }
    saveSealedSecurityState(merged);
  }
  return merged;
}

// (sanitizeGoogleProfile moved above computeStateMac)

function saveSealedSecurityState(stateObj) {
  const { hwid, sealKey } = getMachineIdentity();
  const clean = {
    hwid,
    strikes: Math.max(0, Math.floor(Number(stateObj.strikes || 0))),
    locked: Boolean(stateObj.locked) || Number(stateObj.strikes || 0) >= MAX_STRIKES,
    lockReason: String(stateObj.lockReason || ''),
    dailyDate: String(stateObj.dailyDate || todayDateKey()),
    dailyCount: Math.max(0, Math.floor(Number(stateObj.dailyCount || 0))),
    licenseToken: String(stateObj.licenseToken || ''),
    usedJtis: Array.isArray(stateObj.usedJtis) ? [...new Set(stateObj.usedJtis.map(String))].slice(-200) : [],
    googleProfile: sanitizeGoogleProfile(stateObj.googleProfile),
    deviceAuth: sanitizeDeviceAuth(stateObj.deviceAuth),
  };
  if (clean.locked && !clean.lockReason) {
    clean.lockReason = 'Khóa HWID: vượt quá số lần thử bypass / nhập sai khóa bản quyền';
  }
  const payload = JSON.stringify({ data: clean, mac: computeStateMac(sealKey, clean) });
  for (const fp of getStatePaths()) {
    try {
      const dir = path.dirname(fp);
      if (fs.existsSync(dir)) {
        fs.writeFileSync(fp, payload, 'utf8');
      }
    } catch (_) {}
  }
  return clean;
}

function verifyEd25519License(tokenStr, expectedHwid) {
  const raw = String(tokenStr || '').trim();
  if (!raw) return { valid: false, reason: 'Chưa có khóa bản quyền' };
  const parts = raw.split('.');
  if (parts.length !== 3 || parts[0] !== 'IDQH1') {
    return { valid: false, reason: 'Định dạng khóa không hợp lệ' };
  }
  try {
    const signedBytes = Buffer.from(`IDQH1.${parts[1]}`, 'utf8');
    const sigBytes = Buffer.from(parts[2], 'base64url');
    if (sigBytes.length !== 64) {
      return { valid: false, reason: 'Chữ ký Ed25519 không hợp lệ' };
    }
    const ok = crypto.verify(null, signedBytes, PUBLIC_KEY_OBJ, sigBytes);
    if (!ok) {
      return { valid: false, reason: 'Chữ ký khóa giả mạo hoặc bị chỉnh sửa' };
    }
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    if (!payload || payload.v !== 1 || payload.tier !== 'PRO') {
      return { valid: false, reason: 'Payload khóa không hợp lệ' };
    }
    if (payload.hwid === 'IDQH-0000-TEST-0000') {
      return { valid: false, reason: 'Khóa unit-test bị từ chối trên thiết bị thật' };
    }
    if (payload.hwid === 'ANY') {
      return { valid: false, reason: 'Khóa dùng 1 lần cần kích hoạt trực tuyến qua máy chủ xác thực' };
    }
    if (payload.hwid !== expectedHwid) {
      return { valid: false, reason: `Khóa này thuộc thiết bị khác (${payload.hwid})` };
    }
    const nowSec = Math.floor(Date.now() / 1000);
    if (payload.exp && Number(payload.exp) > 0 && Number(payload.exp) <= nowSec) {
      return { valid: false, reason: 'Khóa Pro đã hết hạn' };
    }
    return {
      valid: true,
      plan: String(payload.plan || 'PRO'),
      exp: Number(payload.exp || 0),
      jti: payload.jti ? String(payload.jti) : '',
      once: Boolean(payload.once),
    };
  } catch (_) {
    return { valid: false, reason: 'Không thể giải mã khóa bản quyền' };
  }
}

function recordBypassStrike(secState, weight, reason) {
  secState.strikes = Math.max(0, Number(secState.strikes || 0)) + weight;
  if (secState.strikes >= MAX_STRIKES) {
    secState.locked = true;
    secState.lockReason = reason;
  }
  return saveSealedSecurityState(secState);
}

function evaluateCurrentSecurity(secState, remoteBlockedList) {
  const { hwid, hwidFull } = getMachineIdentity();
  if (Array.isArray(remoteBlockedList)) {
    const blocked = remoteBlockedList.some((entry) => {
      const e = String(entry || '').trim().toUpperCase();
      return e && (e === hwid || e === hwidFull.toUpperCase());
    });
    if (blocked && !secState.locked) {
      secState.locked = true;
      secState.lockReason = 'HWID thiết bị này đã bị khóa trên hệ thống';
      saveSealedSecurityState(secState);
    }
  }
  if (secState.dailyDate !== todayDateKey()) {
    secState.dailyDate = todayDateKey();
    secState.dailyCount = 0;
    saveSealedSecurityState(secState);
  }
  let lic = secState.locked ? { valid: false } : verifyEd25519License(secState.licenseToken, hwid);
  // Never downgrade a valid local lifetime license.key on disk
  if (!secState.locked && !(lic.valid && lic.exp === 0)) {
    try {
      if (fs.existsSync(LICENSE_FILE)) {
        const diskTok = fs.readFileSync(LICENSE_FILE, 'utf8').trim();
        if (diskTok) {
          const diskLic = verifyEd25519License(diskTok, hwid);
          if (diskLic.valid && (!lic.valid || diskLic.exp === 0 || (lic.exp > 0 && diskLic.exp > lic.exp))) {
            lic = diskLic;
          }
        }
      }
    } catch (_) {}
  }
  const da = sanitizeDeviceAuth(secState.deviceAuth);
  return {
    hwid,
    locked: Boolean(secState.locked),
    lockReason: secState.lockReason || '',
    strikes: secState.strikes,
    maxStrikes: MAX_STRIKES,
    pro: Boolean(lic.valid && !secState.locked),
    plan: lic.valid ? lic.plan : 'FREE',
    exp: lic.valid ? lic.exp : 0,
    dailyDate: secState.dailyDate,
    dailyCount: secState.dailyCount,
    googleProfile: sanitizeGoogleProfile(secState.googleProfile),
    deviceAccount: da ? { name: da.name, email: da.email, picture: da.picture, linkedAt: da.linkedAt } : null,
    hasRefreshToken: Boolean(da && da.refreshToken),
  };
}

// ==================== DISCORDSAYS RELAY & HOOK ====================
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
          headers: { ...headers, 'Content-Length': buf.length },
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
            resolve({ ok: status >= 200 && status < 300, status, body: Buffer.concat(chunks).toString('utf8') });
          });
        }
      );
      req.on('timeout', () => req.destroy(new Error('discordsays request timeout')));
      req.on('error', (err) => resolve({ ok: false, status: 0, body: JSON.stringify({ error: String((err && err.message) || err) }) }));
      req.write(buf);
      req.end();
    } catch (err) {
      resolve({ ok: false, status: 0, body: JSON.stringify({ error: String((err && err.message) || err) }) });
    }
  });
}

function setCorsHeaders(req, res) {
  const origin = String(req.headers.origin || '');
  const urlPath = String(req.url || '').split('?')[0];
  if (urlPath === '/auth/google-link') {
    if (origin === 'https://ganznosuy.github.io') {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Private-Network', 'true');
      res.setHeader('Vary', 'Origin');
    }
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    res.setHeader('Access-Control-Max-Age', '600');
    return;
  }
  if (ALLOWED_ORIGIN_RE.test(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  }
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Agy-Relay-Token');
  res.setHeader('Access-Control-Max-Age', '600');
}

function isValidMp4Buffer(buf) {
  return Boolean(buf && buf.length >= 16 && buf.length <= MAX_AD_VIDEO_BYTES && buf.subarray(4, 8).toString('ascii') === 'ftyp');
}

function downloadHttpsBuffer(targetUrl, redirectsLeft = 2) {
  return new Promise((resolve) => {
    try {
      const u = new URL(targetUrl);
      if (
        u.protocol !== 'https:' ||
        (u.hostname !== 'ganznosuy.github.io' && u.hostname !== 'objects.githubusercontent.com')
      ) {
        return resolve(null);
      }
      const req = https.get(
        { hostname: u.hostname, port: 443, path: u.pathname + u.search, timeout: RELAY_TIMEOUT_MS },
        (res) => {
          const st = Number(res.statusCode || 0);
          if ((st === 301 || st === 302 || st === 307 || st === 308) && res.headers.location && redirectsLeft > 0) {
            res.resume();
            return resolve(downloadHttpsBuffer(new URL(res.headers.location, u).toString(), redirectsLeft - 1));
          }
          if (st !== 200) { res.resume(); return resolve(null); }
          const chunks = [];
          let total = 0;
          res.on('data', (c) => {
            total += c.length;
            if (total > MAX_AD_VIDEO_BYTES) {
              req.destroy();
              return resolve(null);
            }
            chunks.push(c);
          });
          res.on('end', () => resolve(Buffer.concat(chunks)));
        }
      );
      req.on('timeout', () => { req.destroy(); resolve(null); });
      req.on('error', () => resolve(null));
    } catch (_) {
      resolve(null);
    }
  });
}

async function loadOrFetchAdVideo() {
  try {
    if (fs.existsSync(AD_VIDEO_FILE)) {
      const st = fs.statSync(AD_VIDEO_FILE);
      if (st.isFile() && st.size >= 16 && st.size <= MAX_AD_VIDEO_BYTES) {
        const buf = fs.readFileSync(AD_VIDEO_FILE);
        if (isValidMp4Buffer(buf)) return buf;
      }
    }
  } catch (_) {}
  const fetched = await downloadHttpsBuffer(AD_VIDEO_URL, 2);
  if (isValidMp4Buffer(fetched)) {
    try {
      const tmp = `${AD_VIDEO_FILE}.tmp`;
      fs.writeFileSync(tmp, fetched);
      fs.renameSync(tmp, AD_VIDEO_FILE);
    } catch (_) {}
    return fetched;
  }
  return null;
}

function sendJson(res, status, obj) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(obj));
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
    let secState = loadSealedSecurityState();
    let linkPending = null;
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
      const urlPath = String(req.url || '').split('?')[0];

      // Dedicated display-profile link endpoint from official GitHub Pages (one-time nonce, never grants Pro)
      if (urlPath === '/auth/google-link') {
        const origin = String(req.headers.origin || '');
        if (origin !== 'https://ganznosuy.github.io') {
          return sendJson(res, 403, { ok: false, error: 'origin not allowed' });
        }
        let linkBody;
        try { linkBody = await readJsonBody(req); } catch (_) {
          return sendJson(res, 400, { ok: false, error: 'invalid json' });
        }
        const nonce = String((linkBody && linkBody.linkCode) || '').trim();
        if (!linkPending || Date.now() > linkPending.expiresAt) {
          linkPending = null;
          return sendJson(res, 403, { ok: false, error: 'link session expired' });
        }
        if (!safeEqualStr(nonce, linkPending.nonce)) {
          linkPending.attempts = Number(linkPending.attempts || 0) + 1;
          if (linkPending.attempts >= 5) {
            linkPending = null;
          }
          return sendJson(res, 403, { ok: false, error: 'invalid link code' });
        }
        const profile = sanitizeGoogleProfile({
          name: linkBody.name,
          email: linkBody.email,
          picture: linkBody.picture,
          linkedAt: Date.now(),
        });
        if (!profile) {
          return sendJson(res, 400, { ok: false, error: 'empty profile' });
        }
        linkPending = null;
        secState.googleProfile = profile;
        secState = saveSealedSecurityState(secState);
        return sendJson(res, 200, { ok: true, googleProfile: profile });
      }

      const reqToken = String(req.headers['x-agy-relay-token'] || '');
      if (!safeEqualStr(reqToken, token)) {
        return sendJson(res, 403, { ok: false, status: 403, body: '{"error":"forbidden"}' });
      }

      let body;
      try {
        body = await readJsonBody(req);
      } catch (err) {
        return sendJson(res, 400, { ok: false, status: 400, body: JSON.stringify({ error: err.message }) });
      }

      // Security / License / Quota endpoints
      if (urlPath === '/sec/status') {
        if (body && body.tamperReason) {
          secState = recordBypassStrike(
            secState,
            2,
            `Khóa HWID: phát hiện cố gắng bypass qua DevTools (${String(body.tamperReason).slice(0, 60)})`
          );
        }
        const snap = evaluateCurrentSecurity(secState, body && body.blockedHwids);
        return sendJson(res, 200, { ok: true, ...snap });
      }

      if (urlPath === '/sec/activate') {
        const snapBefore = evaluateCurrentSecurity(secState, null);
        if (snapBefore.locked) {
          return sendJson(res, 403, { ok: false, reason: snapBefore.lockReason, ...snapBefore });
        }
        const candidate = String((body && body.licenseKey) || '').trim();
        const check = verifyEd25519License(candidate, snapBefore.hwid);
        if (!check.valid) {
          secState = recordBypassStrike(
            secState,
            1,
            `Khóa HWID: nhập sai hoặc giả mạo khóa Pro quá ${MAX_STRIKES} lần`
          );
          const snapAfter = evaluateCurrentSecurity(secState, null);
          return sendJson(res, 403, {
            ok: false,
            reason: check.reason,
            remaining: Math.max(0, MAX_STRIKES - snapAfter.strikes),
            ...snapAfter,
          });
        }
        // Local single-use burn check: reject re-activating the same jti once already burned
        if (check.jti && Array.isArray(secState.usedJtis) && secState.usedJtis.includes(check.jti)) {
          secState = recordBypassStrike(
            secState,
            1,
            'Khóa HWID: cố gắng kích hoạt lại khóa chỉ dùng 1 lần'
          );
          const snapAfter = evaluateCurrentSecurity(secState, null);
          return sendJson(res, 403, {
            ok: false,
            reason: 'Khóa này đã được kích hoạt trước đó (chỉ dùng được 1 lần duy nhất).',
            remaining: Math.max(0, MAX_STRIKES - snapAfter.strikes),
            ...snapAfter,
          });
        }
        if (check.jti) {
          secState.usedJtis = [...new Set([...(secState.usedJtis || []), check.jti])];
        }
        secState.licenseToken = candidate;
        secState.strikes = 0;
        secState = saveSealedSecurityState(secState);
        try { fs.writeFileSync(LICENSE_FILE, candidate, 'utf8'); } catch (_) {}
        const snapOk = evaluateCurrentSecurity(secState, null);
        return sendJson(res, 200, { ok: true, ...snapOk });
      }

      if (urlPath === '/sec/google-link-start') {
        const snap = evaluateCurrentSecurity(secState, null);
        const addr = server.address();
        const port = addr && typeof addr === 'object' ? addr.port : 0;
        const nonce = crypto.randomBytes(16).toString('hex');
        linkPending = { nonce, expiresAt: Date.now() + 10 * 60 * 1000, attempts: 0 };
        const url = `https://ganznosuy.github.io/in-discord-quest-helper/?linkHwid=${encodeURIComponent(snap.hwid)}&lp=${port}&ln=${nonce}`;
        return sendJson(res, 200, { ok: true, port, nonce, url });
      }

      if (urlPath === '/sec/google-unlink') {
        secState.googleProfile = null;
        secState = saveSealedSecurityState(secState);
        return sendJson(res, 200, { ok: true, ...evaluateCurrentSecurity(secState, null) });
      }

      // Main-process device-code start (attaches verified local license.key so local PRO syncs to web account)
      if (urlPath === '/sec/device-start') {
        const snap = evaluateCurrentSecurity(secState, null);
        const apiBaseRaw = String((body && body.apiBase) || WORKER_API_DEFAULT).trim().replace(/\/+$/, '');
        const apiBase = /^https:\/\/idqh-license-worker\.[a-z0-9-]+\.workers\.dev$/i.test(apiBaseRaw)
          ? apiBaseRaw
          : WORKER_API_DEFAULT;
        let localLicenseToken = '';
        try {
          if (fs.existsSync(LICENSE_FILE)) {
            const diskTok = fs.readFileSync(LICENSE_FILE, 'utf8').trim();
            if (diskTok && verifyEd25519License(diskTok, snap.hwid).valid) localLicenseToken = diskTok;
          }
        } catch (_) {}
        if (!localLicenseToken && secState.licenseToken && verifyEd25519License(secState.licenseToken, snap.hwid).valid) {
          localLicenseToken = secState.licenseToken;
        }
        const out = await new Promise((resolve) => {
          try {
            const u = new URL(`${apiBase}/device/start`);
            const buf = Buffer.from(
              JSON.stringify({ hwid: snap.hwid, platform: 'pc', licenseToken: localLicenseToken }),
              'utf8'
            );
            const r = https.request(
              { hostname: u.hostname, port: 443, path: u.pathname, method: 'POST', timeout: RELAY_TIMEOUT_MS, headers: { 'Content-Type': 'application/json', 'Content-Length': buf.length } },
              (resp) => {
                const chunks = [];
                resp.on('data', (c) => chunks.push(c));
                resp.on('end', () => {
                  try { resolve({ status: resp.statusCode || 0, data: JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') }); }
                  catch (_) { resolve({ status: resp.statusCode || 0, data: {} }); }
                });
              }
            );
            r.on('error', () => resolve({ status: 0, data: {} }));
            r.on('timeout', () => r.destroy());
            r.write(buf);
            r.end();
          } catch (_) { resolve({ status: 0, data: {} }); }
        });
        if (out.status === 200 && out.data && out.data.ok) {
          return sendJson(res, 200, { ok: true, ...out.data });
        }
        return sendJson(res, out.status >= 400 ? out.status : 502, {
          ok: false,
          error: (out.data && out.data.error) || 'Không khởi tạo được phiên đăng nhập.',
        });
      }

      // Account-based Device Login: store verified Ed25519 cert + sealed refreshToken in main process
      if (urlPath === '/sec/device-cert') {
        const snapBefore = evaluateCurrentSecurity(secState, null);
        if (snapBefore.locked) {
          return sendJson(res, 403, { ok: false, reason: snapBefore.lockReason, ...snapBefore });
        }
        const cert = String((body && body.cert) || '').trim();
        const refreshToken = String((body && body.refreshToken) || '').trim();
        const acc = (body && body.account) || {};
        if (cert) {
          const check = verifyEd25519License(cert, snapBefore.hwid);
          if (!check.valid) {
            return sendJson(res, 403, { ok: false, reason: check.reason, ...snapBefore });
          }
          secState.licenseToken = cert;
          secState.strikes = 0;
        } else if (!fs.existsSync(LICENSE_FILE)) {
          secState.licenseToken = '';
        }
        secState.deviceAuth = sanitizeDeviceAuth({
          accountId: acc.id,
          name: acc.name,
          email: acc.email,
          picture: acc.picture,
          refreshToken,
          linkedAt: Date.now(),
        });
        secState = saveSealedSecurityState(secState);
        return sendJson(res, 200, { ok: true, ...evaluateCurrentSecurity(secState, null) });
      }

      // Main-process silent refresh (keeps refreshToken strictly out of renderer JS)
      if (urlPath === '/sec/device-refresh') {
        const snap = evaluateCurrentSecurity(secState, null);
        const da = sanitizeDeviceAuth(secState.deviceAuth);
        if (!da || !da.refreshToken) {
          return sendJson(res, 200, { ok: false, noSession: true, ...snap });
        }
        const apiBaseRaw = String((body && body.apiBase) || WORKER_API_DEFAULT).trim().replace(/\/+$/, '');
        const apiBase = /^https:\/\/idqh-license-worker\.[a-z0-9-]+\.workers\.dev$/i.test(apiBaseRaw)
          ? apiBaseRaw
          : WORKER_API_DEFAULT;
        const out = await new Promise((resolve) => {
          try {
            const u = new URL(`${apiBase}/device/refresh`);
            const buf = Buffer.from(JSON.stringify({ hwid: snap.hwid, refreshToken: da.refreshToken }), 'utf8');
            const r = https.request(
              { hostname: u.hostname, port: 443, path: u.pathname, method: 'POST', timeout: RELAY_TIMEOUT_MS, headers: { 'Content-Type': 'application/json', 'Content-Length': buf.length } },
              (resp) => {
                const chunks = [];
                resp.on('data', (c) => chunks.push(c));
                resp.on('end', () => {
                  try { resolve({ status: resp.statusCode || 0, data: JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') }); }
                  catch (_) { resolve({ status: resp.statusCode || 0, data: {} }); }
                });
              }
            );
            r.on('error', () => resolve({ status: 0, data: {} }));
            r.on('timeout', () => r.destroy());
            r.write(buf);
            r.end();
          } catch (_) { resolve({ status: 0, data: {} }); }
        });
        if (out.status === 403 && out.data && out.data.revoked) {
          secState.deviceAuth = null;
          if (!fs.existsSync(LICENSE_FILE)) secState.licenseToken = '';
          secState = saveSealedSecurityState(secState);
          return sendJson(res, 200, { ok: false, revoked: true, ...evaluateCurrentSecurity(secState, null) });
        }
        if (out.status === 200 && out.data && out.data.ok) {
          const nextCert = String(out.data.cert || '').trim();
          if (nextCert) {
            const check = verifyEd25519License(nextCert, snap.hwid);
            if (check.valid) secState.licenseToken = nextCert;
          } else if (!fs.existsSync(LICENSE_FILE)) {
            secState.licenseToken = '';
          }
          if (out.data.account) {
            secState.deviceAuth = sanitizeDeviceAuth({ ...da, ...out.data.account, refreshToken: da.refreshToken });
          }
          secState = saveSealedSecurityState(secState);
          return sendJson(res, 200, { ok: true, ...evaluateCurrentSecurity(secState, null) });
        }
        return sendJson(res, 200, { ok: false, offline: true, ...evaluateCurrentSecurity(secState, null) });
      }

      if (urlPath === '/sec/device-logout') {
        const snap = evaluateCurrentSecurity(secState, null);
        const da = sanitizeDeviceAuth(secState.deviceAuth);
        if (da && da.refreshToken) {
          try {
            const u = new URL(`${WORKER_API_DEFAULT}/device/unlink`);
            const buf = Buffer.from(JSON.stringify({ hwid: snap.hwid, refreshToken: da.refreshToken }), 'utf8');
            const reqOut = https.request({ hostname: u.hostname, port: 443, path: u.pathname, method: 'POST', timeout: 5000, headers: { 'Content-Type': 'application/json', 'Content-Length': buf.length } }, () => {});
            reqOut.on('error', () => {});
            reqOut.write(buf);
            reqOut.end();
          } catch (_) {}
        }
        secState.deviceAuth = null;
        secState.googleProfile = null;
        if (!fs.existsSync(LICENSE_FILE)) secState.licenseToken = '';
        secState = saveSealedSecurityState(secState);
        return sendJson(res, 200, { ok: true, ...evaluateCurrentSecurity(secState, null) });
      }

      if (urlPath === '/sec/quota-inc') {
        const snap = evaluateCurrentSecurity(secState, null);
        if (!snap.pro && !snap.locked) {
          secState.dailyDate = todayDateKey();
          secState.dailyCount = Number(secState.dailyCount || 0) + 1;
          secState = saveSealedSecurityState(secState);
        }
        return sendJson(res, 200, { ok: true, ...evaluateCurrentSecurity(secState, null) });
      }

      if (urlPath === '/ad/video') {
        const vidBuf = await loadOrFetchAdVideo();
        if (!vidBuf) {
          return sendJson(res, 404, { ok: false, error: 'ad video unavailable' });
        }
        res.writeHead(200, {
          'Content-Type': 'video/mp4',
          'Content-Length': vidBuf.length,
          'Cache-Control': 'no-store',
        });
        res.end(vidBuf);
        return;
      }

      if (urlPath !== '/acf/authorize' && urlPath !== '/acf/quest/progress') {
        return sendJson(res, 404, { ok: false, status: 404, body: '{"error":"not found"}' });
      }

      // Authoritative Main-Process Pro check on /acf/*
      const authSnap = evaluateCurrentSecurity(secState, null);
      if (authSnap.locked || !authSnap.pro) {
        secState = recordBypassStrike(
          secState,
          2,
          'Khóa HWID: gọi trái phép relay Mốc Activity Pro khi chưa có bản quyền hợp lệ'
        );
        const afterSnap = evaluateCurrentSecurity(secState, null);
        return sendJson(res, 403, {
          ok: false,
          status: 403,
          locked: afterSnap.locked,
          body: JSON.stringify({
            error: afterSnap.locked
              ? afterSnap.lockReason
              : 'Yêu cầu bản quyền Pro hợp lệ (chữ ký Ed25519) để dùng Mốc Activity',
          }),
        });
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
          { 'Content-Type': 'application/json', 'X-Auth-Token': '', 'X-Discord-Quest-ID': questId, Referer: referrer },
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
        { 'Content-Type': 'application/json', 'X-Auth-Token': dsToken, 'X-Discord-Quest-ID': questId, Referer: referrer },
        JSON.stringify({ progress: target, quest_id: questId })
      );
      return sendJson(res, 200, out);
    });

    server.on('error', () => { relayInfo = null; });
    server.listen(0, '127.0.0.1', () => {
      try {
        const addr = server.address();
        if (addr && typeof addr === 'object' && addr.port) {
          const initSnap = evaluateCurrentSecurity(secState, null);
          relayInfo = { url: `http://127.0.0.1:${addr.port}`, token, server, initSnap };
        }
      } catch (_) {}
    });
    if (typeof server.unref === 'function') server.unref();
  } catch (_) {
    relayInfo = null;
  }
  return relayInfo;
}

function verifyPayloadIntegrity(code, sigB64Url) {
  try {
    if (!code || typeof code !== 'string') return false;
    const rawSig = String(sigB64Url || '').trim();
    if (!rawSig || !/^[A-Za-z0-9_-]{80,100}$/.test(rawSig)) return false;
    const sigBytes = Buffer.from(rawSig, 'base64url');
    if (sigBytes.length !== 64) return false;
    const normalized = code.replace(/\r\n/g, '\n');
    const hashHex = crypto.createHash('sha256').update(normalized, 'utf8').digest('hex');
    const message = Buffer.from(`IDQHP.${hashHex}`, 'utf8');
    return crypto.verify(null, message, PUBLIC_KEY_OBJ, sigBytes);
  } catch (_) {
    return false;
  }
}

function readPayloadCached(cb) {
  fs.stat(PAYLOAD_FILE, (stErr, st) => {
    if (stErr || !st || !st.isFile()) return cb(null);
    fs.stat(PAYLOAD_SIG_FILE, (sigStErr, sigSt) => {
      if (sigStErr || !sigSt || !sigSt.isFile()) {
        payloadCache = { mtimeMs: -1, sigMtimeMs: -1, code: '', sig: '' };
        return cb(null);
      }
      if (
        payloadCache.code &&
        payloadCache.sig &&
        payloadCache.mtimeMs === st.mtimeMs &&
        payloadCache.sigMtimeMs === sigSt.mtimeMs
      ) {
        return cb(verifyPayloadIntegrity(payloadCache.code, payloadCache.sig) ? payloadCache.code : null);
      }
      fs.readFile(PAYLOAD_FILE, 'utf8', (rdErr, code) => {
        if (rdErr || !code) return cb(null);
        fs.readFile(PAYLOAD_SIG_FILE, 'utf8', (sigRdErr, sigText) => {
          if (sigRdErr || !sigText) {
            payloadCache = { mtimeMs: -1, sigMtimeMs: -1, code: '', sig: '' };
            return cb(null);
          }
          const sig = sigText.trim();
          if (!verifyPayloadIntegrity(code, sig)) {
            payloadCache = { mtimeMs: -1, sigMtimeMs: -1, code: '', sig: '' };
            return cb(null);
          }
          payloadCache = { mtimeMs: st.mtimeMs, sigMtimeMs: sigSt.mtimeMs, code, sig };
          cb(code);
        });
      });
    });
  });
}

function buildInjectedCode(code) {
  if (relayInfo && relayInfo.url && relayInfo.token) {
    const secState = loadSealedSecurityState();
    const snap = evaluateCurrentSecurity(secState, null);
    const cfg = JSON.stringify({ url: relayInfo.url, token: relayInfo.token, sec: snap });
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

    let watchTimer = null;
    try {
      const watcher = fs.watch(__dirname, { persistent: false }, (_ev, filename) => {
        if (
          filename &&
          filename !== 'in_discord_quest_helper.js' &&
          filename !== 'in_discord_quest_helper.sig' &&
          filename !== 'license.key'
        ) return;
        clearTimeout(watchTimer);
        watchTimer = setTimeout(() => {
          payloadCache.mtimeMs = -1;
          payloadCache.sigMtimeMs = -1;
          broadcastAllWindows(electron);
        }, 350);
      });
      if (watcher && typeof watcher.unref === 'function') watcher.unref();
    } catch (_) {}
  } catch (_) {}
}

installHook();
