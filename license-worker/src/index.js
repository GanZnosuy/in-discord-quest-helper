/**
 * Cloudflare Worker — Automatic VietQR + SePay Payment & Ed25519 HWID License Server
 * Zero external dependencies. Matches `tools/sign-license.mjs` and `discord_core_hook.js` byte-for-byte.
 *
 * Endpoints:
 *   POST /order/create         Create PENDING order, return dynamic QR (bound to Firebase uid when enabled)
 *   GET  /order/status?code=   Poll order status; reveals licenseKey ONLY to owner once PAID
 *   GET  /me/orders            List authenticated Google user's orders & issued Pro keys
 *   POST /license/redeem       Global single-use key redemption (records burnedByUid if signed in)
 *   POST /webhook/sepay        Verify SePay webhook, match amount & orderCode, sign Ed25519 key
 *   POST /admin/issue          Protected manual key issuer (gift / replacement HWID)
 */

import {
  extractBearerToken,
  isFirebaseConfigured,
  verifyFirebaseIdToken,
} from './firebase-auth.js';

const HWID_RE = /^IDQH-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}$/;
const ORDER_CODE_RE = /^IDQH[0-9]{6}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const PLANS = {
  PRO_30D: { amount: 29000, days: 30, label: 'Pro 30 ngày' },
  PRO_90D: { amount: 69000, days: 90, label: 'Pro 90 ngày' },
  PRO_LIFETIME: { amount: 149000, days: 0, label: 'Pro Trọn đời' },
};

const PENDING_TTL_SEC = 24 * 3600;
const RATE_LIMIT_WINDOW_SEC = 60;
const RATE_LIMIT_MAX_PER_IP = 10;
const NOTIFY_COOLDOWN_MS = 5 * 60 * 1000;
const inFlightBurns = new Set();

// ==================== CRYPTO HELPERS ====================
function toBase64Url(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function timingSafeEqualStr(a, b) {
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

async function importEd25519PrivateKey(pkcs8Pem) {
  const cleaned = String(pkcs8Pem || '').replace(/-----[^-]+-----/g, '').replace(/\s+/g, '');
  if (!cleaned) throw new Error('Missing ED25519_PRIV_PKCS8_PEM secret');
  const raw = atob(cleaned);
  const der = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) der[i] = raw.charCodeAt(i);
  return crypto.subtle.importKey('pkcs8', der, { name: 'Ed25519' }, false, ['sign']);
}

function randomHex(byteLen) {
  const b = new Uint8Array(byteLen);
  crypto.getRandomValues(b);
  return Array.from(b).map((x) => x.toString(16).padStart(2, '0')).join('');
}

function randomBase64Url(byteLen) {
  const b = new Uint8Array(byteLen);
  crypto.getRandomValues(b);
  return toBase64Url(b);
}

async function sha256Hex(text) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(text || '')));
  return Array.from(new Uint8Array(digest)).map((x) => x.toString(16).padStart(2, '0')).join('');
}

async function importEd25519PublicKey(spkiB64) {
  const cleaned = String(spkiB64 || '').replace(/-----[^-]+-----/g, '').replace(/\s+/g, '');
  const raw = atob(cleaned);
  const der = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) der[i] = raw.charCodeAt(i);
  return crypto.subtle.importKey('spki', der, { name: 'Ed25519' }, false, ['verify']);
}

async function verifyLicenseWithWorker(tokenStr, spkiB64) {
  const raw = String(tokenStr || '').trim();
  const parts = raw.split('.');
  if (parts.length !== 3 || parts[0] !== 'IDQH1') return { valid: false, reason: 'Định dạng khóa không hợp lệ' };
  if (!spkiB64) return { valid: false, reason: 'Máy chủ chưa cấu hình ED25519_PUB_SPKI_B64' };
  try {
    const pubKey = await importEd25519PublicKey(spkiB64);
    const normSig = parts[2].replace(/-/g, '+').replace(/_/g, '/');
    const padSig = normSig + '='.repeat((4 - (normSig.length % 4)) % 4);
    const sigBin = atob(padSig);
    const sigBytes = new Uint8Array(sigBin.length);
    for (let i = 0; i < sigBin.length; i++) sigBytes[i] = sigBin.charCodeAt(i);
    if (sigBytes.length !== 64) return { valid: false, reason: 'Chữ ký Ed25519 không hợp lệ' };
    const ok = await crypto.subtle.verify('Ed25519', pubKey, sigBytes, new TextEncoder().encode(`IDQH1.${parts[1]}`));
    if (!ok) return { valid: false, reason: 'Chữ ký khóa giả mạo hoặc bị sửa' };
    const normPay = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padPay = normPay + '='.repeat((4 - (normPay.length % 4)) % 4);
    const payStr = new TextDecoder().decode(Uint8Array.from(atob(padPay), (c) => c.charCodeAt(0)));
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
  // Every key carries a unique 128-bit jti + 512-bit CSPRNG salt (~380+ chars total, never repeatable)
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

function generateOrderCode() {
  const buf = new Uint32Array(1);
  crypto.getRandomValues(buf);
  const num = 100000 + (buf[0] % 900000);
  return `IDQH${num}`;
}

function buildVietQrUrl(env, amount, orderCode) {
  const bank = encodeURIComponent(String(env.BANK_CODE || 'MB').trim());
  const acc = encodeURIComponent(String(env.BANK_ACCOUNT || '').trim());
  const owner = encodeURIComponent(String(env.BANK_OWNER || '').trim());
  const info = encodeURIComponent(orderCode);
  return `https://img.vietqr.io/image/${bank}-${acc}-compact2.png?amount=${amount}&addInfo=${info}&accountName=${owner}`;
}

function buildOrderQrInfo(env, amount, orderCode) {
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

function sanitizeWebhookText(s, maxLen = 140) {
  return String(s || '')
    .replace(/[\r\n`<>]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

async function sendAdminPendingNotice(env, order, note) {
  const webhook = String(env.ADMIN_DISCORD_WEBHOOK || '').trim();
  if (!/^https:\/\/(?:canary\.|ptb\.)?discord(?:app)?\.com\/api\/webhooks\//i.test(webhook)) return;
  try {
    const safeNote = sanitizeWebhookText(note, 140);
    const safeEmail = sanitizeWebhookText(order.email, 160);
    const safeHwid = sanitizeWebhookText(order.hwid, 32);
    await fetch(webhook, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        allowed_mentions: { parse: [] },
        content: [
          `🔔 **Khách báo đã chuyển ZaloPay — cần duyệt**`,
          `• Mã đơn: \`${order.code}\``,
          `• Gói: **${order.plan}** (${order.amount.toLocaleString('vi-VN')}đ)`,
          `• HWID: \`${safeHwid}\``,
          safeNote ? `• Lời nhắn/Mã GD: ${safeNote}` : null,
          safeEmail ? `• Email: ${safeEmail}` : null,
          `• Duyệt tự động gửi key: \`POST /admin/approve { "orderCode": "${order.code}" }\``,
        ].filter(Boolean).join('\n'),
      }),
    });
  } catch (_) {}
}

function corsHeaders(request, env) {
  const reqOrigin = String(request.headers.get('Origin') || '');
  const allowedCfg = String(env.ALLOWED_ORIGIN || 'https://ganznosuy.github.io')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const allow = allowedCfg.includes(reqOrigin) ? reqOrigin : allowedCfg[0] || '*';
  return {
    'Access-Control-Allow-Origin': allow,
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Max-Age': '600',
    Vary: 'Origin',
  };
}

function jsonResponse(obj, status, headers) {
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

async function readJsonSafe(request) {
  try {
    const text = await request.text();
    if (!text || text.length > 32768) return null;
    return JSON.parse(text);
  } catch (_) {
    return null;
  }
}

function extractOrderCode(text) {
  const m = String(text || '').toUpperCase().match(/\b(IDQH[0-9]{6})\b/);
  return m ? m[1] : null;
}

function extractAuthToken(request) {
  const auth = String(request.headers.get('Authorization') || '').trim();
  const m = auth.match(/^(?:Apikey|Bearer)\s+(.+)$/i);
  if (m) return m[1].trim();
  return String(request.headers.get('X-Api-Key') || '').trim();
}

// ==================== NOTIFICATIONS (BEST EFFORT) ====================
async function sendAdminDiscordNotice(env, order) {
  const webhook = String(env.ADMIN_DISCORD_WEBHOOK || '').trim();
  if (!/^https:\/\/(?:canary\.|ptb\.)?discord(?:app)?\.com\/api\/webhooks\//i.test(webhook)) return;
  try {
    const safeEmail = sanitizeWebhookText(order.email, 160);
    const safeHwid = sanitizeWebhookText(order.hwid, 32);
    await fetch(webhook, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        allowed_mentions: { parse: [] },
        content: `💰 **Đơn Pro mới đã thanh toán**\n• Mã đơn: \`${order.code}\`\n• Gói: **${order.plan}** (${order.amount.toLocaleString('vi-VN')}đ)\n• HWID: \`${safeHwid}\`${safeEmail ? `\n• Email: ${safeEmail}` : ''}`,
      }),
    });
  } catch (_) {}
}

async function sendResendEmail(env, order) {
  const apiKey = String(env.RESEND_API_KEY || '').trim();
  const from = String(env.RESEND_FROM || '').trim();
  if (!apiKey || !from || !order.email) return;
  try {
    const expTxt = order.exp === 0 ? 'Trọn đời' : new Date(order.exp * 1000).toISOString().slice(0, 10);
    await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from,
        to: [order.email],
        subject: `Khóa bản quyền Pro (${order.code}) — In-Discord Quest Helper`,
        text: [
          `Cảm ơn bạn đã nâng cấp In-Discord Quest Helper Pro!`,
          ``,
          `Mã đơn: ${order.code}`,
          `Gói: ${order.plan} (Hạn: ${expTxt})`,
          `HWID: ${order.hwid}`,
          ``,
          `Khóa kích hoạt của bạn:`,
          order.licenseKey,
          ``,
          `Cách kích hoạt: Mở Discord Desktop -> Ctrl + Shift + Q -> bấm nút biểu tượng chìa khóa -> dán khóa trên.`,
        ].join('\n'),
      }),
    });
  } catch (_) {}
}

function isAuthRequired(env) {
  if (!isFirebaseConfigured(env)) return false;
  return String(env.REQUIRE_AUTH_FOR_ORDERS || 'true').trim().toLowerCase() !== 'false';
}

async function resolveFirebaseCaller(request, env) {
  if (!isFirebaseConfigured(env)) {
    return { configured: false, user: null, error: '' };
  }
  const token = extractBearerToken(request);
  if (!token) {
    return { configured: true, user: null, error: 'Vui lòng đăng nhập bằng tài khoản Google.' };
  }
  const check = await verifyFirebaseIdToken(token, String(env.FIREBASE_PROJECT_ID).trim());
  if (!check.valid) {
    return { configured: true, user: null, error: check.reason };
  }
  return { configured: true, user: check.user, error: '' };
}

async function recordUserOrderIndex(env, uid, orderCode) {
  if (!env.ORDERS || !uid || !orderCode) return;
  const idxKey = `userOrders:${uid}`;
  let list = [];
  try {
    const raw = await env.ORDERS.get(idxKey);
    if (raw) list = JSON.parse(raw);
    if (!Array.isArray(list)) list = [];
  } catch (_) {
    list = [];
  }
  const next = [orderCode, ...list.filter((c) => c !== orderCode)].slice(0, 50);
  await env.ORDERS.put(idxKey, JSON.stringify(next));
}

async function checkRateLimit(env, ip, bucketName = 'default', maxPerWindow = RATE_LIMIT_MAX_PER_IP) {
  if (!env.ORDERS || !ip) return true;
  const bucket = Math.floor(Date.now() / (RATE_LIMIT_WINDOW_SEC * 1000));
  const key = `rl:${bucketName}:${ip}:${bucket}`;
  const cur = Number((await env.ORDERS.get(key)) || '0');
  if (cur >= maxPerWindow) return false;
  await env.ORDERS.put(key, String(cur + 1), { expirationTtl: RATE_LIMIT_WINDOW_SEC * 2 });
  return true;
}

// ==================== ROUTE HANDLER ====================
export default {
  async fetch(request, env, ctx) {
    const cors = corsHeaders(request, env);
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: cors });
    }

    const url = new URL(request.url);
    const pathname = url.pathname.replace(/\/+$/, '') || '/';

    if (pathname === '/health' && request.method === 'GET') {
      return jsonResponse({ ok: true, service: 'idqh-license-worker' }, 200, cors);
    }

    const ip = String(request.headers.get('CF-Connecting-IP') || 'unknown');

    // 1. Create PENDING Order & VietQR/ZaloPay
    if (pathname === '/order/create' && request.method === 'POST') {
      const allowed = await checkRateLimit(env, ip, 'create', 10);
      if (!allowed) {
        return jsonResponse({ ok: false, error: 'Quá nhiều yêu cầu, vui lòng thử lại sau 1 phút.' }, 429, cors);
      }

      const auth = await resolveFirebaseCaller(request, env);
      if (isAuthRequired(env) && !auth.user) {
        return jsonResponse({ ok: false, error: auth.error || 'Vui lòng đăng nhập Google trước khi mua gói Pro.' }, 401, cors);
      }

      const body = await readJsonSafe(request);
      if (!body) return jsonResponse({ ok: false, error: 'Dữ liệu JSON không hợp lệ.' }, 400, cors);

      const hwid = String(body.hwid || '').trim().toUpperCase();
      const planKey = String(body.plan || '').trim().toUpperCase();
      const email = auth.user && auth.user.email
        ? auth.user.email
        : String(body.email || '').trim().toLowerCase();

      if (!HWID_RE.test(hwid)) {
        return jsonResponse({ ok: false, error: 'Mã HWID không hợp lệ (định dạng IDQH-XXXX-XXXX-XXXX).' }, 400, cors);
      }
      const plan = PLANS[planKey];
      if (!plan) {
        return jsonResponse({ ok: false, error: 'Gói bản quyền không hợp lệ.' }, 400, cors);
      }
      if (email && !EMAIL_RE.test(email)) {
        return jsonResponse({ ok: false, error: 'Địa chỉ email không hợp lệ.' }, 400, cors);
      }
      const mode = String(env.PAYMENT_MODE || 'zalopay_manual').trim().toLowerCase();
      if (mode === 'sepay' && (!env.BANK_ACCOUNT || env.BANK_ACCOUNT === '0000000000')) {
        return jsonResponse({ ok: false, error: 'Cổng thanh toán chưa được cấu hình số tài khoản.' }, 503, cors);
      }

      let code = generateOrderCode();
      for (let i = 0; i < 5; i++) {
        const existing = await env.ORDERS.get(`order:${code}`);
        if (!existing) break;
        code = generateOrderCode();
      }

      const nowIso = new Date().toISOString();
      const order = {
        code,
        status: 'PENDING',
        paymentMode: mode,
        hwid,
        plan: planKey,
        planLabel: plan.label,
        days: plan.days,
        amount: plan.amount,
        email: email || '',
        ownerUid: auth.user ? auth.user.uid : '',
        ownerName: auth.user ? auth.user.name : '',
        createdAt: nowIso,
        paidAt: null,
        exp: 0,
        licenseKey: '',
      };
      await env.ORDERS.put(`order:${code}`, JSON.stringify(order), { expirationTtl: PENDING_TTL_SEC });
      if (auth.user && auth.user.uid) {
        await recordUserOrderIndex(env, auth.user.uid, code);
      }
      const qrInfo = buildOrderQrInfo(env, plan.amount, code);

      return jsonResponse(
        {
          ok: true,
          orderCode: code,
          status: 'PENDING',
          plan: planKey,
          planLabel: plan.label,
          amount: plan.amount,
          hwid,
          bankCode: qrInfo.providerLabel,
          bankAccount: qrInfo.accountLabel,
          bankOwner: qrInfo.ownerLabel,
          paymentMode: qrInfo.paymentMode,
          qrUrl: qrInfo.qrUrl,
        },
        200,
        cors
      );
    }

    // 2. Poll Order Status
    if (pathname === '/order/status' && request.method === 'GET') {
      const allowed = await checkRateLimit(env, ip, 'status', 40);
      if (!allowed) {
        return jsonResponse({ ok: false, error: 'Quá nhiều yêu cầu, vui lòng thử lại sau 1 phút.' }, 429, cors);
      }
      const code = String(url.searchParams.get('code') || '').trim().toUpperCase();
      if (!ORDER_CODE_RE.test(code)) {
        return jsonResponse({ ok: false, error: 'Mã đơn không hợp lệ.' }, 400, cors);
      }

      let preAuth = null;
      if (isAuthRequired(env)) {
        preAuth = await resolveFirebaseCaller(request, env);
        if (!preAuth.user) {
          return jsonResponse({ ok: false, error: preAuth.error || 'Vui lòng đăng nhập Google để xem đơn hàng này.' }, 401, cors);
        }
      }

      const raw = await env.ORDERS.get(`order:${code}`);
      if (!raw) return jsonResponse({ ok: false, error: 'Không tìm thấy đơn hàng hoặc đơn đã hết hạn.' }, 404, cors);
      const order = JSON.parse(raw);

      // Protect order status & licenseKey when order belongs to a Google account
      if (order.ownerUid) {
        const auth = preAuth || (await resolveFirebaseCaller(request, env));
        if (!auth.user) {
          return jsonResponse({ ok: false, error: auth.error || 'Vui lòng đăng nhập Google để xem đơn hàng này.' }, 401, cors);
        }
        if (auth.user.uid !== order.ownerUid) {
          return jsonResponse({ ok: false, error: 'Bạn không có quyền xem đơn hàng của tài khoản khác.' }, 403, cors);
        }
      }

      if (order.status === 'PAID') {
        return jsonResponse(
          {
            ok: true,
            orderCode: order.code,
            status: 'PAID',
            plan: order.plan,
            planLabel: order.planLabel,
            amount: order.amount,
            hwid: order.hwid,
            exp: order.exp,
            paidAt: order.paidAt,
            licenseKey: order.licenseKey,
          },
          200,
          cors
        );
      }

      return jsonResponse(
        {
          ok: true,
          orderCode: order.code,
          status: order.status,
          plan: order.plan,
          planLabel: order.planLabel,
          amount: order.amount,
          hwid: order.hwid,
        },
        200,
        cors
      );
    }

    // 2a. Authenticated user's order & key history
    if (pathname === '/me/orders' && request.method === 'GET') {
      const allowed = await checkRateLimit(env, ip, 'me', 20);
      if (!allowed) {
        return jsonResponse({ ok: false, error: 'Quá nhiều yêu cầu, vui lòng thử lại sau 1 phút.' }, 429, cors);
      }
      if (!isFirebaseConfigured(env)) {
        return jsonResponse({ ok: false, error: 'Firebase Auth chưa được cấu hình trên máy chủ.' }, 503, cors);
      }
      const auth = await resolveFirebaseCaller(request, env);
      if (!auth.user) {
        return jsonResponse({ ok: false, error: auth.error || 'Unauthorized' }, 401, cors);
      }
      let codes = [];
      try {
        const idxRaw = await env.ORDERS.get(`userOrders:${auth.user.uid}`);
        if (idxRaw) codes = JSON.parse(idxRaw);
        if (!Array.isArray(codes)) codes = [];
      } catch (_) {
        codes = [];
      }
      const orders = [];
      for (const code of codes) {
        const raw = await env.ORDERS.get(`order:${code}`);
        if (!raw) continue;
        const o = JSON.parse(raw);
        if (o.ownerUid && o.ownerUid !== auth.user.uid) continue;
        orders.push({
          orderCode: o.code,
          status: o.status,
          plan: o.plan,
          planLabel: o.planLabel,
          amount: o.amount,
          hwid: o.hwid,
          exp: o.exp || 0,
          createdAt: o.createdAt,
          paidAt: o.paidAt || null,
          licenseKey: o.status === 'PAID' ? o.licenseKey : '',
        });
      }
      return jsonResponse(
        {
          ok: true,
          uid: auth.user.uid,
          email: auth.user.email,
          orders,
        },
        200,
        cors
      );
    }

    // 2b. Buyer reports ZaloPay transfer sent -> pings Admin Discord Webhook
    if (pathname === '/order/notify-paid' && request.method === 'POST') {
      const allowed = await checkRateLimit(env, ip, 'notify', 10);
      if (!allowed) {
        return jsonResponse({ ok: false, error: 'Quá nhiều yêu cầu, vui lòng thử lại sau.' }, 429, cors);
      }
      const body = await readJsonSafe(request);
      if (!body) return jsonResponse({ ok: false, error: 'Dữ liệu JSON không hợp lệ.' }, 400, cors);
      const code = String(body.orderCode || '').trim().toUpperCase();
      const note = sanitizeWebhookText(body.note, 140);
      if (!ORDER_CODE_RE.test(code)) {
        return jsonResponse({ ok: false, error: 'Mã đơn không hợp lệ.' }, 400, cors);
      }
      const raw = await env.ORDERS.get(`order:${code}`);
      if (!raw) return jsonResponse({ ok: false, error: 'Không tìm thấy đơn hàng.' }, 404, cors);
      const order = JSON.parse(raw);
      if (order.ownerUid) {
        const auth = await resolveFirebaseCaller(request, env);
        if (!auth.user) {
          return jsonResponse({ ok: false, error: auth.error || 'Vui lòng đăng nhập Google.' }, 401, cors);
        }
        if (auth.user.uid !== order.ownerUid) {
          return jsonResponse({ ok: false, error: 'Bạn không có quyền thao tác đơn hàng này.' }, 403, cors);
        }
      }
      if (order.status === 'PAID') {
        return jsonResponse({ ok: true, status: 'PAID', orderCode: code, licenseKey: order.licenseKey }, 200, cors);
      }
      if (
        order.status === 'WAITING_CONFIRM' &&
        order.notifiedAt &&
        Date.now() - Date.parse(order.notifiedAt) < NOTIFY_COOLDOWN_MS
      ) {
        return jsonResponse({ ok: true, status: 'WAITING_CONFIRM', orderCode: code, alreadyNotified: true }, 200, cors);
      }
      order.status = 'WAITING_CONFIRM';
      order.buyerNote = note;
      order.notifiedAt = new Date().toISOString();
      await env.ORDERS.put(`order:${code}`, JSON.stringify(order), { expirationTtl: PENDING_TTL_SEC });
      const notice = sendAdminPendingNotice(env, order, note);
      if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(notice);
      else await notice;
      return jsonResponse({ ok: true, status: 'WAITING_CONFIRM', orderCode: code }, 200, cors);
    }

    // 2c. Admin approves a ZaloPay order -> signs Ed25519 key & delivers to polling buyer + email
    if (pathname === '/admin/approve' && request.method === 'POST') {
      const allowed = await checkRateLimit(env, ip, 'admin', 20);
      if (!allowed) {
        return jsonResponse({ ok: false, error: 'Too many requests' }, 429, cors);
      }
      const expected = String(env.ADMIN_API_KEY || '').trim();
      const received = extractAuthToken(request);
      if (!expected || !received || !timingSafeEqualStr(received, expected)) {
        return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors);
      }
      const body = await readJsonSafe(request);
      if (!body) return jsonResponse({ ok: false, error: 'Invalid JSON' }, 400, cors);
      const code = String(body.orderCode || '').trim().toUpperCase();
      if (!ORDER_CODE_RE.test(code)) {
        return jsonResponse({ ok: false, error: 'Invalid orderCode' }, 400, cors);
      }
      const raw = await env.ORDERS.get(`order:${code}`);
      if (!raw) return jsonResponse({ ok: false, error: 'Order not found' }, 404, cors);
      const order = JSON.parse(raw);
      if (order.status === 'PAID') {
        return jsonResponse({ ok: true, status: 'PAID', idempotent: true, orderCode: code, licenseKey: order.licenseKey }, 200, cors);
      }
      const signed = await signProLicense(env.ED25519_PRIV_PKCS8_PEM, order.hwid, order.plan, order.days);
      order.status = 'PAID';
      order.paidAt = new Date().toISOString();
      order.paidAmount = order.amount;
      order.exp = signed.exp;
      order.licenseKey = signed.licenseKey;
      await env.ORDERS.put(`order:${code}`, JSON.stringify(order));
      const notifyTask = Promise.all([sendAdminDiscordNotice(env, order), sendResendEmail(env, order)]);
      if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(notifyTask);
      else await notifyTask;
      return jsonResponse({ ok: true, status: 'PAID', orderCode: code, hwid: order.hwid, licenseKey: order.licenseKey, exp: order.exp }, 200, cors);
    }

    // 3. SePay Bank Transfer Webhook (Authoritative Ed25519 Issuance)
    if (pathname === '/webhook/sepay' && request.method === 'POST') {
      const allowed = await checkRateLimit(env, ip, 'webhook', 60);
      if (!allowed) {
        return jsonResponse({ ok: false, error: 'Too many requests' }, 429, cors);
      }
      const expected = String(env.SEPAY_WEBHOOK_TOKEN || '').trim();
      const received = extractAuthToken(request);
      if (!expected || !received || !timingSafeEqualStr(received, expected)) {
        return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors);
      }

      const body = await readJsonSafe(request);
      if (!body) return jsonResponse({ ok: false, error: 'Invalid JSON' }, 400, cors);

      if (String(body.transferType || '').toLowerCase() !== 'in') {
        return jsonResponse({ ok: true, ignored: 'outgoing transfer' }, 200, cors);
      }

      const txText = `${body.content || ''} ${body.description || ''} ${body.code || ''}`;
      const orderCode = extractOrderCode(txText);
      if (!orderCode) {
        return jsonResponse({ ok: true, ignored: 'no matching order code' }, 200, cors);
      }

      const raw = await env.ORDERS.get(`order:${orderCode}`);
      if (!raw) {
        return jsonResponse({ ok: true, ignored: 'order not found' }, 200, cors);
      }

      const order = JSON.parse(raw);
      // Idempotency: duplicate webhook deliveries return success without re-signing
      if (order.status === 'PAID') {
        return jsonResponse({ ok: true, status: 'PAID', idempotent: true, orderCode }, 200, cors);
      }

      const transferAmount = Number(body.transferAmount || 0);
      if (!Number.isFinite(transferAmount) || transferAmount < order.amount) {
        order.underpaidAmount = transferAmount;
        order.lastTxId = String(body.id || '');
        await env.ORDERS.put(`order:${orderCode}`, JSON.stringify(order), { expirationTtl: PENDING_TTL_SEC });
        return jsonResponse({ ok: true, status: 'UNDERPAID', expected: order.amount, received: transferAmount }, 200, cors);
      }

      const signed = await signProLicense(env.ED25519_PRIV_PKCS8_PEM, order.hwid, order.plan, order.days);
      order.status = 'PAID';
      order.paidAt = new Date().toISOString();
      order.txId = String(body.id || '');
      order.paidAmount = transferAmount;
      order.exp = signed.exp;
      order.licenseKey = signed.licenseKey;

      // Paid orders persist without TTL so buyers can always re-fetch via order code
      await env.ORDERS.put(`order:${orderCode}`, JSON.stringify(order));

      const notifyTask = Promise.all([sendAdminDiscordNotice(env, order), sendResendEmail(env, order)]);
      if (ctx && typeof ctx.waitUntil === 'function') {
        ctx.waitUntil(notifyTask);
      } else {
        await notifyTask;
      }

      return jsonResponse({ ok: true, status: 'PAID', orderCode }, 200, cors);
    }

    // 3b. Global Single-Use Key Redemption (burns key forever after EXACTLY 1 activation)
    if (pathname === '/license/redeem' && request.method === 'POST') {
      const allowed = await checkRateLimit(env, ip, 'redeem', 10);
      if (!allowed) {
        return jsonResponse({ ok: false, error: 'Quá nhiều yêu cầu, vui lòng thử lại sau 1 phút.' }, 429, cors);
      }
      const body = await readJsonSafe(request);
      if (!body) return jsonResponse({ ok: false, error: 'Invalid JSON' }, 400, cors);

      const candidate = String(body.licenseKey || '').trim();
      const hwid = String(body.hwid || '').trim().toUpperCase();
      if (!HWID_RE.test(hwid)) {
        return jsonResponse({ ok: false, error: 'Mã HWID không hợp lệ.' }, 400, cors);
      }

      const check = await verifyLicenseWithWorker(candidate, env.ED25519_PUB_SPKI_B64);
      if (!check.valid) {
        return jsonResponse({ ok: false, error: check.reason }, 403, cors);
      }
      const p = check.payload;
      if (p.redeemed === true || Boolean(p.parentJti)) {
        return jsonResponse(
          { ok: false, error: 'Chứng chỉ này đã được kích hoạt khóa thiết bị — hãy dán trực tiếp vào Discord.' },
          409,
          cors
        );
      }
      if (p.hwid !== 'ANY' && p.hwid !== hwid) {
        return jsonResponse({ ok: false, error: `Khóa này thuộc thiết bị khác (${p.hwid}).` }, 403, cors);
      }
      const nowSec = Math.floor(Date.now() / 1000);
      if (p.exp && Number(p.exp) > 0 && Number(p.exp) <= nowSec) {
        return jsonResponse({ ok: false, error: 'Khóa Pro đã hết hạn.' }, 403, cors);
      }

      // Optional Google account binding on redeem for audit / HWID support
      let redeemedBy = null;
      if (isFirebaseConfigured(env) && extractBearerToken(request)) {
        const auth = await resolveFirebaseCaller(request, env);
        if (auth.user) redeemedBy = auth.user;
      }

      // Burn key by jti (or full key SHA-256 fallback) — strictly single-use worldwide
      const burnId = p.jti ? `jti:${String(p.jti)}` : `hash:${await sha256Hex(candidate)}`;
      const burnKey = `redeem:${burnId}`;
      if (inFlightBurns.has(burnKey)) {
        return jsonResponse(
          { ok: false, error: 'Khóa này đang được kích hoạt ở một yêu cầu khác, vui lòng thử lại sau.' },
          409,
          cors
        );
      }
      inFlightBurns.add(burnKey);
      try {
        const alreadyUsed = await env.ORDERS.get(burnKey);
        if (alreadyUsed) {
          return jsonResponse(
            { ok: false, error: 'Khóa này đã được kích hoạt trước đó (mỗi khóa chỉ dùng được 1 lần duy nhất).' },
            409,
            cors
          );
        }

        // Record permanent burn (no TTL)
        await env.ORDERS.put(
          burnKey,
          JSON.stringify({
            hwid,
            plan: p.plan,
            burnedAt: new Date().toISOString(),
            burnedByUid: redeemedBy ? redeemedBy.uid : '',
            burnedByEmail: redeemedBy ? redeemedBy.email : '',
          })
        );
      } finally {
        inFlightBurns.delete(burnKey);
      }

      // Issue final device-bound Pro certificate for offline use on this HWID (non-redeemable again)
      const remainingDays = p.exp && Number(p.exp) > 0 ? Math.max(0.01, (Number(p.exp) - nowSec) / 86400) : 0;
      const cert = await signProLicense(
        env.ED25519_PRIV_PKCS8_PEM,
        hwid,
        String(p.plan || 'PRO'),
        remainingDays,
        nowSec,
        { parentJti: p.jti || '', once: false, redeemed: true }
      );

      return jsonResponse(
        {
          ok: true,
          burned: true,
          hwid,
          plan: String(p.plan || 'PRO'),
          exp: cert.exp,
          activatedCert: cert.licenseKey,
        },
        200,
        cors
      );
    }

    // 4. Protected Admin Manual Key Issuer (supports --hwid ANY for pre-generated single-use voucher batches)
    if (pathname === '/admin/issue' && request.method === 'POST') {
      const allowed = await checkRateLimit(env, ip, 'admin', 20);
      if (!allowed) {
        return jsonResponse({ ok: false, error: 'Too many requests' }, 429, cors);
      }
      const expected = String(env.ADMIN_API_KEY || '').trim();
      const received = extractAuthToken(request);
      if (!expected || !received || !timingSafeEqualStr(received, expected)) {
        return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors);
      }
      const body = await readJsonSafe(request);
      if (!body) return jsonResponse({ ok: false, error: 'Invalid JSON' }, 400, cors);
      const hwid = String(body.hwid || '').trim().toUpperCase();
      const days = Number(body.days ?? 0);
      if (!Number.isFinite(days) || days < 0 || days > 3650) {
        return jsonResponse({ ok: false, error: 'Invalid days (must be 0..3650)' }, 400, cors);
      }
      const plan = String(body.plan || (days > 0 ? `PRO_${days}D` : 'PRO_LIFETIME')).trim();
      if (hwid !== 'ANY' && !HWID_RE.test(hwid)) {
        return jsonResponse({ ok: false, error: 'Invalid HWID (use IDQH-XXXX-XXXX-XXXX or ANY)' }, 400, cors);
      }
      const count = Math.max(1, Math.min(20, Math.floor(Number(body.count || 1))));
      if (count === 1) {
        const signed = await signProLicense(env.ED25519_PRIV_PKCS8_PEM, hwid, plan, days);
        return jsonResponse({ ok: true, hwid, plan, singleUse: true, ...signed }, 200, cors);
      }
      const keys = [];
      for (let i = 0; i < count; i++) {
        keys.push(await signProLicense(env.ED25519_PRIV_PKCS8_PEM, hwid, plan, days));
      }
      return jsonResponse({ ok: true, hwid, plan, singleUse: true, count, keys }, 200, cors);
    }

    return jsonResponse({ ok: false, error: 'Not found' }, 404, cors);
  },
};
