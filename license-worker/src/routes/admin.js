/**
 * Admin & Voucher Redemption routes:
 *   POST /admin/approve     Protected order approval (grants account Pro + backup key)
 *   POST /admin/issue       Protected manual voucher/key issuer (1..20 keys)
 *   POST /license/redeem    Single-use 375-char key redemption (credits account when signed in, or HWID)
 */
import { extractBearerToken } from '../firebase-auth.js';
import { resolveCaller } from '../lib/auth-middleware.js';
import { sha256Hex, signProLicense, timingSafeEqualStr, verifyLicenseWithWorker } from '../lib/crypto.js';
import {
  checkRateLimit,
  extractAuthToken,
  HWID_RE,
  jsonResponse,
  ORDER_CODE_RE,
  readJsonSafe,
} from '../lib/http.js';
import { approveOrderRecord } from './orders.js';

const inFlightBurns = new Set();

export async function handleAdminRoutes(request, env, store, pathname, _url, ip, cors, ctx) {
  // POST /admin/approve
  if (pathname === '/admin/approve' && request.method === 'POST') {
    const allowed = await checkRateLimit(env, ip, 'admin', 20);
    if (!allowed) return jsonResponse({ ok: false, error: 'Too many requests' }, 429, cors);

    const expected = String(env.ADMIN_API_KEY || '').trim();
    const received = extractAuthToken(request);
    if (!expected || !received || !timingSafeEqualStr(received, expected)) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors);
    }
    const body = await readJsonSafe(request);
    if (!body) return jsonResponse({ ok: false, error: 'Invalid JSON' }, 400, cors);
    const code = String(body.orderCode || '').trim().toUpperCase();
    if (!ORDER_CODE_RE.test(code)) return jsonResponse({ ok: false, error: 'Invalid orderCode' }, 400, cors);

    const order = await store.getOrder(code);
    if (!order) return jsonResponse({ ok: false, error: 'Order not found' }, 404, cors);

    const res = await approveOrderRecord(env, store, order, { sourceLabel: 'Admin CLI duyệt', ctx });
    return jsonResponse(
      {
        ok: true,
        status: 'PAID',
        idempotent: res.idempotent,
        orderCode: code,
        hwid: res.order.hwid || '',
        accountId: res.order.accountId || '',
        licenseKey: res.order.licenseKey,
        exp: res.order.exp,
      },
      200,
      cors
    );
  }

  // POST /license/redeem
  if (pathname === '/license/redeem' && request.method === 'POST') {
    const allowed = await checkRateLimit(env, ip, 'redeem', 10);
    if (!allowed) return jsonResponse({ ok: false, error: 'Quá nhiều yêu cầu, vui lòng thử lại sau 1 phút.' }, 429, cors);

    const body = await readJsonSafe(request);
    if (!body) return jsonResponse({ ok: false, error: 'Invalid JSON' }, 400, cors);

    const candidate = String(body.licenseKey || '').trim();
    const rawHwid = String(body.hwid || '').trim().toUpperCase();
    const hasCallerToken = Boolean(extractBearerToken(request));
    let auth = { account: null, firebaseUser: null };
    if (hasCallerToken) {
      auth = await resolveCaller(request, env, store);
    }

    // Allow omitting HWID when redeeming voucher straight into a signed-in account!
    if (!rawHwid && !auth.account) {
      return jsonResponse({ ok: false, error: 'Mã HWID không hợp lệ.' }, 400, cors);
    }
    if (rawHwid && !HWID_RE.test(rawHwid)) {
      return jsonResponse({ ok: false, error: 'Mã HWID không hợp lệ.' }, 400, cors);
    }

    const check = await verifyLicenseWithWorker(candidate, env.ED25519_PUB_SPKI_B64);
    if (!check.valid) return jsonResponse({ ok: false, error: check.reason }, 403, cors);
    const p = check.payload;

    if (p.redeemed === true || Boolean(p.parentJti)) {
      return jsonResponse(
        { ok: false, error: 'Chứng chỉ này đã được kích hoạt khóa thiết bị — hãy dán trực tiếp vào Discord.' },
        409,
        cors
      );
    }
    if (p.hwid !== 'ANY' && rawHwid && p.hwid !== rawHwid) {
      return jsonResponse({ ok: false, error: `Khóa này thuộc thiết bị khác (${p.hwid}).` }, 403, cors);
    }
    const nowSec = Math.floor(Date.now() / 1000);
    if (p.exp && Number(p.exp) > 0 && Number(p.exp) <= nowSec) {
      return jsonResponse({ ok: false, error: 'Khóa Pro đã hết hạn.' }, 403, cors);
    }

    const burnId = p.jti ? `jti:${String(p.jti)}` : `hash:${await sha256Hex(candidate)}`;
    const burnKey = `redeem:${burnId}`;
    if (inFlightBurns.has(burnKey)) {
      return jsonResponse({ ok: false, error: 'Khóa này đang được kích hoạt ở yêu cầu khác.' }, 409, cors);
    }
    inFlightBurns.add(burnKey);
    try {
      if (await store.isJtiBurned(burnId)) {
        return jsonResponse(
          { ok: false, error: 'Khóa này đã được kích hoạt trước đó (mỗi khóa chỉ dùng được 1 lần duy nhất).' },
          409,
          cors
        );
      }
      await store.burnJti(burnId, {
        hwid: rawHwid || 'ACCOUNT',
        plan: p.plan,
        accountId: auth.account ? auth.account.id : '',
        burnedByUid: auth.firebaseUser ? auth.firebaseUser.uid : (auth.account ? auth.account.id : ''),
        burnedByEmail: auth.firebaseUser ? auth.firebaseUser.email : (auth.account ? auth.account.primaryEmail : ''),
        burnedAt: new Date().toISOString(),
      });
    } finally {
      inFlightBurns.delete(burnKey);
    }

    const remainingDays = p.exp && Number(p.exp) > 0 ? Math.max(0.01, (Number(p.exp) - nowSec) / 86400) : 0;
    let entitlement = null;
    if (auth.account) {
      entitlement = await store.grantEntitlement(auth.account.id, String(p.plan || 'PRO'), remainingDays);
    }

    let activatedCert = '';
    let certExp = entitlement ? entitlement.exp : 0;
    if (rawHwid) {
      const cert = await signProLicense(
        env.ED25519_PRIV_PKCS8_PEM,
        rawHwid,
        String(p.plan || 'PRO'),
        remainingDays,
        nowSec,
        { parentJti: p.jti || '', once: false, redeemed: true }
      );
      activatedCert = cert.licenseKey;
      certExp = cert.exp;
    }

    return jsonResponse(
      {
        ok: true,
        burned: true,
        creditedAccount: Boolean(auth.account),
        entitlement,
        hwid: rawHwid || '',
        plan: String(p.plan || 'PRO'),
        exp: certExp,
        activatedCert,
      },
      200,
      cors
    );
  }

  // POST /admin/issue
  if (pathname === '/admin/issue' && request.method === 'POST') {
    const allowed = await checkRateLimit(env, ip, 'admin', 20);
    if (!allowed) return jsonResponse({ ok: false, error: 'Too many requests' }, 429, cors);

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

  return null;
}
