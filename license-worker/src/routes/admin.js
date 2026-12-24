/**
 * Admin & Voucher Redemption routes:
 *   POST /admin/approve     Protected order approval (grants account Pro + backup key)
 *   POST /admin/issue       Protected manual voucher/key issuer (1..20 keys)
 *   POST /license/redeem    Single-use 375-char key redemption (credits account when signed in, or HWID)
 */
import { extractBearerToken } from '../firebase-auth.js';
import { resolveCaller } from '../lib/auth-middleware.js';
import { sha256Hex, signConfigPayload, signProLicense, timingSafeEqualStr, verifyLicenseWithWorker } from '../lib/crypto.js';
import {
  checkRateLimit,
  extractAuthToken,
  getPublicSiteUrl,
  HWID_RE,
  jsonResponse,
  ORDER_CODE_RE,
  readJsonSafe,
} from '../lib/http.js';
import { approveOrderRecord } from './orders.js';

const inFlightBurns = new Set();

export async function handleAdminRoutes(request, env, store, pathname, _url, ip, cors, ctx) {
  // GET /config — Ed25519-signed runtime sponsor/limit configuration served over HTTPS
  if (pathname === '/config' && request.method === 'GET') {
    const allowed = await checkRateLimit(env, ip, 'config', 60);
    if (!allowed) return jsonResponse({ ok: false, error: 'Too many requests' }, 429, cors);

    const siteUrl = getPublicSiteUrl(env);
    const proUrl = `${siteUrl}#pro`;
    const blockedHwids = String(env.BLOCKED_HWIDS || '')
      .split(',')
      .map((s) => s.trim().toUpperCase())
      .filter((s) => /^IDQH-[A-F0-9-]+$/i.test(s));
    const config = {
      enabled: true,
      version: 5,
      label: 'PRO',
      text: '👑 Nâng cấp Pro: Tự động Mốc Activity · Không giới hạn quest/ngày · Tắt sạch quảng cáo',
      cta: 'Nâng cấp Pro ↗',
      url: proUrl,
      freeDailyLimit: Math.max(1, Math.min(1000, Math.floor(Number(env.FREE_DAILY_LIMIT || 5)))),
      maxBypassStrikes: Math.max(1, Math.min(20, Math.floor(Number(env.MAX_BYPASS_STRIKES || 5)))),
      blockedHwids,
      interstitial: {
        enabled: true,
        chance: 0.45,
        cooldownSec: 120,
        waitSec: 15,
        headline: 'NÂNG CẤP PRO NGAY — KHÔNG CHỜ ĐỢI',
        subtext: 'Mở khóa không giới hạn nhiệm vụ/ngày, tự động hoàn thành Mốc Activity (700 Orbs/quest) và tắt 100% quảng cáo.',
        url: proUrl,
      },
      updatedAt: new Date().toISOString().slice(0, 10),
    };
    let signed = null;
    if (env.ED25519_PRIV_PKCS8_PEM) {
      try {
        signed = await signConfigPayload(env.ED25519_PRIV_PKCS8_PEM, config);
      } catch (_) {
        return jsonResponse({ ok: false, error: 'Config signing failed' }, 503, cors);
      }
    }
    return jsonResponse({ ok: true, config, signature: signed }, 200, cors);
  }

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

    if (!env.ED25519_PUB_SPKI_B64) {
      return jsonResponse({ ok: false, error: 'Máy chủ chưa cấu hình ED25519_PUB_SPKI_B64' }, 503, cors);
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
      const meta = {
        hwid: rawHwid || 'ACCOUNT',
        plan: p.plan,
        accountId: auth.account ? auth.account.id : '',
        burnedByUid: auth.firebaseUser ? auth.firebaseUser.uid : (auth.account ? auth.account.id : ''),
        burnedByEmail: auth.firebaseUser ? auth.firebaseUser.email : (auth.account ? auth.account.primaryEmail : ''),
        burnedAt: new Date().toISOString(),
      };
      const burnRes = typeof store.tryBurnJti === 'function'
        ? await store.tryBurnJti(burnId, meta)
        : (await store.isJtiBurned(burnId))
          ? { burned: false, duplicate: true }
          : (await store.burnJti(burnId, meta), { burned: true, duplicate: false });
      if (!burnRes.burned) {
        return jsonResponse(
          { ok: false, error: 'Khóa này đã được kích hoạt trước đó (mỗi khóa chỉ dùng được 1 lần duy nhất).' },
          409,
          cors
        );
      }
    } catch (_) {
      return jsonResponse({ ok: false, error: 'Lỗi lưu trữ tạm thời, vui lòng thử lại sau.' }, 503, cors);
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
      if (!env.ED25519_PRIV_PKCS8_PEM) {
        return jsonResponse({ ok: false, error: 'Máy chủ chưa cấu hình khóa ký chứng chỉ.' }, 503, cors);
      }
      try {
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
      } catch (_) {
        return jsonResponse({ ok: false, error: 'Không thể ký chứng chỉ thiết bị, vui lòng thử lại.' }, 503, cors);
      }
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

  // POST /admin/grant-pro — manually grant Pro entitlement to an account by accountId, email, or discordUserId
  if (pathname === '/admin/grant-pro' && request.method === 'POST') {
    const allowed = await checkRateLimit(env, ip, 'admin', 20);
    if (!allowed) return jsonResponse({ ok: false, error: 'Too many requests' }, 429, cors);

    const expected = String(env.ADMIN_API_KEY || '').trim();
    const received = extractAuthToken(request);
    if (!expected || !received || !timingSafeEqualStr(received, expected)) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors);
    }
    const body = await readJsonSafe(request);
    if (!body) return jsonResponse({ ok: false, error: 'Invalid JSON' }, 400, cors);

    let accountId = String(body.accountId || '').trim();
    if (!accountId && body.email && typeof store.findAccountByEmail === 'function') {
      const acc = await store.findAccountByEmail(body.email);
      if (acc && acc.id) accountId = acc.id;
    }
    if (!accountId && body.discordUserId) {
      const ident = await store.findIdentity('discord', String(body.discordUserId).trim());
      if (ident && ident.accountId) accountId = ident.accountId;
    }
    if (!accountId) {
      return jsonResponse({ ok: false, error: 'Account not found' }, 404, cors);
    }
    const account = await store.getAccount(accountId);
    if (!account) {
      return jsonResponse({ ok: false, error: 'Account not found' }, 404, cors);
    }
    const days = Number(body.days ?? 0);
    if (!Number.isFinite(days) || days < 0 || days > 3650) {
      return jsonResponse({ ok: false, error: 'Invalid days (must be 0..3650)' }, 400, cors);
    }
    const plan = String(body.plan || (days > 0 ? `PRO_${days}D` : 'PRO_LIFETIME')).trim();
    const entitlement = await store.grantEntitlement(accountId, plan, days);
    return jsonResponse({ ok: true, accountId, entitlement }, 200, cors);
  }

  return null;
}
