/**
 * Zero-dependency WebCrypto helpers for Cloudflare Workers:
 * - Ed25519 Pro license signing & verification (matches discord_core_hook.js byte-for-byte)
 * - Unified HMAC-SHA256 session tokens (IDQHS.*)
 * - HMAC-signed Discord OAuth2 PKCE state tokens
 * - Discord Interactions Ed25519 webhook signature verification
 */

export function toBase64Url(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function fromBase64Url(str) {
  const norm = String(str || '').replace(/-/g, '+').replace(/_/g, '/');
  const pad = norm + '='.repeat((4 - (norm.length % 4)) % 4);
  const bin = atob(pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function hexToBytes(hex) {
  const clean = String(hex || '').trim().toLowerCase();
  if (!clean || clean.length % 2 !== 0 || !/^[0-9a-f]+$/.test(clean)) return null;
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export function timingSafeEqualStr(a, b) {
  const sa = String(a || '');
  const sb = String(b || '');
  const enc = new TextEncoder();
  const ba = enc.encode(sa);
  const bb = enc.encode(sb);
  const max = Math.max(ba.length, bb.length);
  let diff = ba.length ^ bb.length;
  for (let i = 0; i < max; i++) {
    diff |= (ba[i] || 0) ^ (bb[i] || 0);
  }
  return diff === 0;
}

export function randomHex(byteLen) {
  const b = new Uint8Array(byteLen);
  crypto.getRandomValues(b);
  return Array.from(b).map((x) => x.toString(16).padStart(2, '0')).join('');
}

export function randomBase64Url(byteLen) {
  const b = new Uint8Array(byteLen);
  crypto.getRandomValues(b);
  return toBase64Url(b);
}

export async function sha256Hex(text) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(text || '')));
  return Array.from(new Uint8Array(digest)).map((x) => x.toString(16).padStart(2, '0')).join('');
}

export async function sha256Base64Url(text) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(text || '')));
  return toBase64Url(new Uint8Array(digest));
}

export async function importEd25519PrivateKey(pkcs8Pem) {
  const cleaned = String(pkcs8Pem || '').replace(/-----[^-]+-----/g, '').replace(/\s+/g, '');
  if (!cleaned) throw new Error('Missing ED25519_PRIV_PKCS8_PEM secret');
  const raw = atob(cleaned);
  const der = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) der[i] = raw.charCodeAt(i);
  return crypto.subtle.importKey('pkcs8', der, { name: 'Ed25519' }, false, ['sign']);
}

export async function importEd25519PublicKey(spkiB64) {
  const cleaned = String(spkiB64 || '').replace(/-----[^-]+-----/g, '').replace(/\s+/g, '');
  const raw = atob(cleaned);
  const der = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) der[i] = raw.charCodeAt(i);
  return crypto.subtle.importKey('spki', der, { name: 'Ed25519' }, false, ['verify']);
}

export async function verifyLicenseWithWorker(tokenStr, spkiB64) {
  const raw = String(tokenStr || '').trim();
  const parts = raw.split('.');
  if (parts.length !== 3 || parts[0] !== 'IDQH1') return { valid: false, reason: 'Định dạng khóa không hợp lệ' };
  if (!spkiB64) return { valid: false, reason: 'Máy chủ chưa cấu hình ED25519_PUB_SPKI_B64' };
  try {
    const pubKey = await importEd25519PublicKey(spkiB64);
    const sigBytes = fromBase64Url(parts[2]);
    if (sigBytes.length !== 64) return { valid: false, reason: 'Chữ ký Ed25519 không hợp lệ' };
    const ok = await crypto.subtle.verify('Ed25519', pubKey, sigBytes, new TextEncoder().encode(`IDQH1.${parts[1]}`));
    if (!ok) return { valid: false, reason: 'Chữ ký khóa giả mạo hoặc bị sửa' };
    const payStr = new TextDecoder().decode(fromBase64Url(parts[1]));
    const payload = JSON.parse(payStr);
    if (!payload || payload.v !== 1 || payload.tier !== 'PRO') return { valid: false, reason: 'Payload khóa không hợp lệ' };
    return { valid: true, payload };
  } catch (_) {
    return { valid: false, reason: 'Không thể giải mã khóa bản quyền' };
  }
}

export async function signProLicense(pkcs8Pem, hwid, plan, days, nowSecOverride = null, extra = {}) {
  const nowSec = nowSecOverride !== null ? nowSecOverride : Math.floor(Date.now() / 1000);
  const expSec = days > 0 ? nowSec + Math.round(days * 86400) : 0;
  const jti = randomHex(16);
  const salt = randomBase64Url(48);
  const payload = {
    v: 1,
    tier: 'PRO',
    hwid,
    exp: expSec,
    iat: nowSec,
    plan,
    jti,
    once: true,
    salt,
    ...extra,
  };
  const payloadB64 = toBase64Url(new TextEncoder().encode(JSON.stringify(payload)));
  const msgBytes = new TextEncoder().encode(`IDQH1.${payloadB64}`);
  const privKey = await importEd25519PrivateKey(pkcs8Pem);
  const sig = new Uint8Array(await crypto.subtle.sign('Ed25519', privKey, msgBytes));
  return {
    licenseKey: `IDQH1.${payloadB64}.${toBase64Url(sig)}`,
    jti,
    exp: expSec,
    iat: nowSec,
  };
}

// ==================== HMAC SESSION & OAUTH STATE ====================
async function importSessionKey(env) {
  const explicit = String((env && env.SESSION_SECRET) || '').trim();
  const seed = explicit
    ? explicit
    : `idqh-session-v1:${String((env && (env.ED25519_PRIV_PKCS8_PEM || env.ADMIN_API_KEY)) || '')}`;
  if (!seed || seed === 'idqh-session-v1:') {
    throw new Error('Missing SESSION_SECRET or signing secret for session tokens');
  }
  const keyBytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(seed));
  return crypto.subtle.importKey('raw', keyBytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}

export async function signSessionToken(env, accountId, ttlSec = 3600) {
  const nowSec = Math.floor(Date.now() / 1000);
  const payload = { v: 1, sub: String(accountId), iat: nowSec, exp: nowSec + ttlSec };
  const payB64 = toBase64Url(new TextEncoder().encode(JSON.stringify(payload)));
  const key = await importSessionKey(env);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`IDQHS.${payB64}`)));
  return `IDQHS.${payB64}.${toBase64Url(sig)}`;
}

export async function verifySessionToken(env, token) {
  const raw = String(token || '').trim();
  const parts = raw.split('.');
  if (parts.length !== 3 || parts[0] !== 'IDQHS') {
    return { valid: false, reason: 'Định dạng phiên đăng nhập không hợp lệ.' };
  }
  try {
    const key = await importSessionKey(env);
    const sig = fromBase64Url(parts[2]);
    const ok = await crypto.subtle.verify('HMAC', key, sig, new TextEncoder().encode(`IDQHS.${parts[1]}`));
    if (!ok) return { valid: false, reason: 'Chữ ký phiên đăng nhập không hợp lệ.' };
    const payload = JSON.parse(new TextDecoder().decode(fromBase64Url(parts[1])));
    const nowSec = Math.floor(Date.now() / 1000);
    if (!payload || payload.v !== 1 || typeof payload.sub !== 'string' || !payload.sub) {
      return { valid: false, reason: 'Payload phiên không hợp lệ.' };
    }
    if (!Number.isFinite(Number(payload.exp)) || Number(payload.exp) <= nowSec) {
      return { valid: false, reason: 'Phiên đăng nhập đã hết hạn, vui lòng đăng nhập lại.' };
    }
    return { valid: true, accountId: payload.sub, payload };
  } catch (_) {
    return { valid: false, reason: 'Không xác minh được phiên đăng nhập.' };
  }
}

export async function signOAuthState(env, obj, ttlSec = 600) {
  const nowSec = Math.floor(Date.now() / 1000);
  const payload = { ...obj, v: 1, exp: nowSec + ttlSec };
  const payB64 = toBase64Url(new TextEncoder().encode(JSON.stringify(payload)));
  const key = await importSessionKey(env);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`IDQHO.${payB64}`)));
  return `${payB64}.${toBase64Url(sig)}`;
}

export async function verifyOAuthState(env, stateStr) {
  const parts = String(stateStr || '').split('.');
  if (parts.length !== 2) return null;
  try {
    const key = await importSessionKey(env);
    const ok = await crypto.subtle.verify('HMAC', key, fromBase64Url(parts[1]), new TextEncoder().encode(`IDQHO.${parts[0]}`));
    if (!ok) return null;
    const payload = JSON.parse(new TextDecoder().decode(fromBase64Url(parts[0])));
    if (!payload || payload.v !== 1 || Number(payload.exp) <= Math.floor(Date.now() / 1000)) return null;
    return payload;
  } catch (_) {
    return null;
  }
}

export async function verifyDiscordSignature(publicKeyHex, signatureHex, timestamp, rawBody) {
  const pubBytes = hexToBytes(publicKeyHex);
  const sigBytes = hexToBytes(signatureHex);
  const ts = String(timestamp || '');
  if (!pubBytes || pubBytes.length !== 32 || !sigBytes || sigBytes.length !== 64 || !ts) {
    return false;
  }
  try {
    const key = await crypto.subtle.importKey('raw', pubBytes, { name: 'Ed25519' }, false, ['verify']);
    const msg = new TextEncoder().encode(ts + String(rawBody || ''));
    return await crypto.subtle.verify('Ed25519', key, sigBytes, msg);
  } catch (_) {
    return false;
  }
}

export async function signConfigPayload(pkcs8Pem, configObj) {
  const privKey = await importEd25519PrivateKey(pkcs8Pem);
  const payloadB64 = toBase64Url(new TextEncoder().encode(JSON.stringify(configObj)));
  const sigBytes = new Uint8Array(
    await crypto.subtle.sign('Ed25519', privKey, new TextEncoder().encode(`IDQHC.${payloadB64}`))
  );
  return { payload: payloadB64, sig: toBase64Url(sigBytes), alg: 'Ed25519' };
}
