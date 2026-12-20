/**
 * Zero-dependency Firebase ID Token (RS256) verifier for Cloudflare Workers.
 * Verifies Google Sign-In tokens against Google's SecureToken JWKS endpoint.
 */

const GOOGLE_JWKS_URL =
  'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';
const KID_RE = /^[A-Za-z0-9_-]{8,128}$/;
const MAX_JWT_LEN = 8192;
const JWKS_REFRESH_COOLDOWN_MS = 60_000;

let jwksCache = { keys: null, expiresAt: 0 };
let lastForcedRefreshMs = 0;

function b64UrlToBytes(b64u) {
  const norm = String(b64u || '').replace(/-/g, '+').replace(/_/g, '/');
  const pad = norm + '='.repeat((4 - (norm.length % 4)) % 4);
  const bin = atob(pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function decodeJwtPart(b64u) {
  const bytes = b64UrlToBytes(b64u);
  return JSON.parse(new TextDecoder().decode(bytes));
}

function parseMaxAge(cacheControl) {
  const m = String(cacheControl || '').match(/max-age=(\d+)/i);
  return m ? Math.max(60, Math.min(86400, Number(m[1]))) : 3600;
}

async function fetchGoogleJwks(nowMs) {
  if (jwksCache.keys && jwksCache.expiresAt > nowMs) {
    return jwksCache.keys;
  }
  const res = await fetch(GOOGLE_JWKS_URL, { method: 'GET' });
  if (!res.ok) throw new Error(`Failed to fetch Google JWKS (${res.status})`);
  const data = await res.json();
  if (!data || !Array.isArray(data.keys)) throw new Error('Invalid JWKS response');
  const ttlSec = parseMaxAge(res.headers.get('Cache-Control'));
  jwksCache = { keys: data.keys, expiresAt: nowMs + ttlSec * 1000 };
  return data.keys;
}

export function clearJwksCache() {
  jwksCache = { keys: null, expiresAt: 0 };
  lastForcedRefreshMs = 0;
}

export function extractBearerToken(request) {
  const auth = String(request.headers.get('Authorization') || '').trim();
  const m = auth.match(/^Bearer\s+(.+)$/i);
  return m ? m[1].trim() : '';
}

export function isFirebaseConfigured(env) {
  const pid = String((env && env.FIREBASE_PROJECT_ID) || '').trim();
  return Boolean(pid && !pid.startsWith('REPLACE_WITH_'));
}

export async function verifyFirebaseIdToken(token, projectId, opts = {}) {
  const raw = String(token || '').trim();
  const pid = String(projectId || '').trim();
  if (!raw || !pid) return { valid: false, reason: 'Thiếu token đăng nhập hoặc cấu hình Firebase.' };
  if (raw.length > MAX_JWT_LEN) return { valid: false, reason: 'Token đăng nhập vượt quá độ dài cho phép.' };

  const parts = raw.split('.');
  if (parts.length !== 3) return { valid: false, reason: 'Định dạng token không hợp lệ.' };

  let header;
  let payload;
  try {
    header = decodeJwtPart(parts[0]);
    payload = decodeJwtPart(parts[1]);
  } catch (_) {
    return { valid: false, reason: 'Không giải mã được token đăng nhập.' };
  }

  if (!header || header.alg !== 'RS256' || typeof header.kid !== 'string' || !KID_RE.test(header.kid)) {
    return { valid: false, reason: 'Thuật toán token không được hỗ trợ.' };
  }

  const nowMs = opts.nowMs !== undefined ? opts.nowMs : Date.now();
  const nowSec = Math.floor(nowMs / 1000);

  if (payload.iss !== `https://securetoken.google.com/${pid}`) {
    return { valid: false, reason: 'Token không thuộc dự án Firebase này (iss).' };
  }
  if (payload.aud !== pid) {
    return { valid: false, reason: 'Token không khớp đối tượng dự án (aud).' };
  }
  if (!Number.isFinite(Number(payload.exp)) || Number(payload.exp) <= nowSec) {
    return { valid: false, reason: 'Phiên đăng nhập đã hết hạn, vui lòng đăng nhập lại.' };
  }
  if (!Number.isFinite(Number(payload.iat)) || Number(payload.iat) > nowSec + 60) {
    return { valid: false, reason: 'Thời gian phát hành token không hợp lệ (iat).' };
  }
  if (!Number.isFinite(Number(payload.auth_time)) || Number(payload.auth_time) <= 0 || Number(payload.auth_time) > nowSec + 60) {
    return { valid: false, reason: 'Thời gian xác thực phiên không hợp lệ (auth_time).' };
  }
  if (typeof payload.sub !== 'string' || payload.sub.length === 0 || payload.sub.length > 128) {
    return { valid: false, reason: 'Thiếu mã người dùng Firebase (uid).' };
  }
  if (payload.email_verified !== true) {
    return { valid: false, reason: 'Email Google chưa được xác minh.' };
  }

  try {
    const keys = opts.jwks || (await fetchGoogleJwks(nowMs));
    const jwk = keys.find((k) => k && k.kid === header.kid);
    if (!jwk) {
      // Rate-limited forced refresh in case Google rotated keys (blocks fake-kid DoS)
      if (!opts.jwks && nowMs - lastForcedRefreshMs >= JWKS_REFRESH_COOLDOWN_MS) {
        lastForcedRefreshMs = nowMs;
        jwksCache = { keys: null, expiresAt: 0 };
        const fresh = await fetchGoogleJwks(nowMs);
        const retryJwk = fresh.find((k) => k && k.kid === header.kid);
        if (!retryJwk) return { valid: false, reason: 'Không tìm thấy khóa xác thực token (kid).' };
        return verifyWithJwk(retryJwk, parts, payload);
      }
      return { valid: false, reason: 'Không tìm thấy khóa xác thực token (kid).' };
    }
    return verifyWithJwk(jwk, parts, payload);
  } catch (_) {
    return { valid: false, reason: 'Không thể xác thực phiên đăng nhập với Google.' };
  }
}

async function verifyWithJwk(jwk, parts, payload) {
  if (!jwk || jwk.kty !== 'RSA') {
    return { valid: false, reason: 'Khóa xác thực không hợp lệ (kty).' };
  }
  const key = await crypto.subtle.importKey(
    'jwk',
    jwk,
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['verify']
  );
  const sig = b64UrlToBytes(parts[2]);
  const msg = new TextEncoder().encode(`${parts[0]}.${parts[1]}`);
  const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, sig, msg);
  if (!ok) return { valid: false, reason: 'Chữ ký token đăng nhập không hợp lệ.' };

  return {
    valid: true,
    user: {
      uid: payload.sub,
      email: String(payload.email || '').trim().toLowerCase(),
      name: String(payload.name || '').trim(),
      picture: String(payload.picture || '').trim(),
    },
  };
}
