/**
 * Shared HTTP helpers, constants, QR builders, and KV rate limiting for idqh-license-worker.
 */

export const HWID_RE = /^IDQH-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}$/;
export const ORDER_CODE_RE = /^IDQH[0-9]{6}$/;
export const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const USER_CODE_RE = /^[A-Z0-9]{4}-[A-Z0-9]{4}$/;

export const PLANS = {
  PRO_7D: { amount: 10000, days: 7, label: 'Pro 7 ngày' },
  PRO_30D: { amount: 29000, days: 30, label: 'Pro 30 ngày' },
  PRO_90D: { amount: 69000, days: 90, label: 'Pro 90 ngày' },
  PRO_LIFETIME: { amount: 149000, days: 0, label: 'Pro Trọn đời' },
};

export const PENDING_TTL_SEC = 24 * 3600;
export const ORDER_DISPLAY_TTL_SEC = 30 * 60;
export const RATE_LIMIT_WINDOW_SEC = 60;
export const RATE_LIMIT_MAX_PER_IP = 10;
export const NOTIFY_COOLDOWN_MS = 5 * 60 * 1000;
export const DEVICE_CODE_TTL_SEC = 10 * 60;

export function generateOrderCode() {
  const buf = new Uint32Array(1);
  crypto.getRandomValues(buf);
  const num = 100000 + (buf[0] % 900000);
  return `IDQH${num}`;
}

export function generateUserCode() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const buf = new Uint8Array(8);
  crypto.getRandomValues(buf);
  let s = '';
  for (let i = 0; i < 8; i++) {
    s += alphabet[buf[i] % alphabet.length];
    if (i === 3) s += '-';
  }
  return s;
}

export function sanitizeWebhookText(s, maxLen = 140) {
  return String(s || '')
    .replace(/[\r\n`<>]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

export function buildVietQrUrl(env, amount, orderCode) {
  const bank = encodeURIComponent(String(env.BANK_CODE || 'MB').trim());
  const acc = encodeURIComponent(String(env.BANK_ACCOUNT || '').trim());
  const owner = encodeURIComponent(String(env.BANK_OWNER || '').trim());
  const info = encodeURIComponent(orderCode);
  return `https://img.vietqr.io/image/${bank}-${acc}-compact2.png?amount=${amount}&addInfo=${info}&accountName=${owner}`;
}

export function buildOrderQrInfo(env, amount, orderCode) {
  const mode = String(env.PAYMENT_MODE || 'zalopay_manual').trim().toLowerCase();
  if (mode === 'zalopay_manual') {
    const qrUrl = /^https:\/\//i.test(String(env.ZALOPAY_QR_URL || '').trim())
      ? String(env.ZALOPAY_QR_URL).trim()
      : '';
    return {
      paymentMode: 'zalopay_manual',
      qrUrl,
      providerLabel: 'ZaloPay',
      accountLabel: String(env.ZALOPAY_PHONE || '').trim(),
      ownerLabel: String(env.ZALOPAY_OWNER || '').trim(),
    };
  }
  return {
    paymentMode: 'sepay',
    qrUrl: buildVietQrUrl(env, amount, orderCode),
    providerLabel: String(env.BANK_CODE || 'MB').trim(),
    accountLabel: String(env.BANK_ACCOUNT || '').trim(),
    ownerLabel: String(env.BANK_OWNER || '').trim(),
  };
}

export function corsHeaders(request, env) {
  const reqOrigin = String(request.headers.get('Origin') || '');
  const allowedCfg = String(env.ALLOWED_ORIGIN || 'https://ganznosuy.github.io')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const allow = allowedCfg.includes(reqOrigin) ? reqOrigin : allowedCfg[0] || '*';
  return {
    'Access-Control-Allow-Origin': allow,
    'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Max-Age': '600',
    Vary: 'Origin',
  };
}

export function jsonResponse(obj, status, headers = {}) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'X-Frame-Options': 'DENY',
      ...headers,
    },
  });
}

export async function readJsonSafe(request) {
  try {
    const text = await request.text();
    if (!text || text.length > 32768) return null;
    return JSON.parse(text);
  } catch (_) {
    return null;
  }
}

export function extractOrderCode(text) {
  const m = String(text || '').toUpperCase().match(/IDQH\s*([0-9]{6})/);
  return m ? `IDQH${m[1]}` : null;
}

export function extractAuthToken(request) {
  const auth = String(request.headers.get('Authorization') || '').trim();
  const m = auth.match(/^(?:Apikey|Bearer)\s+(.+)$/i);
  if (m) return m[1].trim();
  return String(request.headers.get('X-Api-Key') || '').trim();
}

export async function checkRateLimit(env, ip, bucketName = 'default', maxPerWindow = RATE_LIMIT_MAX_PER_IP) {
  if (!env.ORDERS || !ip) return true;
  const bucket = Math.floor(Date.now() / (RATE_LIMIT_WINDOW_SEC * 1000));
  const key = `rl:${bucketName}:${ip}:${bucket}`;
  const cur = Number((await env.ORDERS.get(key)) || '0');
  if (cur >= maxPerWindow) return false;
  await env.ORDERS.put(key, String(cur + 1), { expirationTtl: RATE_LIMIT_WINDOW_SEC * 2 });
  return true;
}

export function getPublicSiteUrl(env) {
  const raw = String(env.PUBLIC_SITE_URL || 'https://ganznosuy.github.io/in-discord-quest-helper/').trim();
  return raw.endsWith('/') ? raw : `${raw}/`;
}
