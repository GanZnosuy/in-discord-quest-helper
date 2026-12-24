/**
 * Order lifecycle routes & shared authoritative approval helper:
 *   POST /order/create         Create PENDING order (account-based; HWID optional!)
 *   GET  /order/status?code=   Poll order status (owner-locked)
 *   GET  /me/orders            List authenticated user's orders
 *   POST /order/notify-paid    Buyer reports ZaloPay sent -> pings Discord Admin buttons + Email
 */
import { isAuthRequired, resolveCaller } from '../lib/auth-middleware.js';
import { signProLicense } from '../lib/crypto.js';
import {
  buildOrderQrInfo,
  checkRateLimit,
  EMAIL_RE,
  generateOrderCode,
  HWID_RE,
  jsonResponse,
  NOTIFY_COOLDOWN_MS,
  ORDER_CODE_RE,
  PENDING_TTL_SEC,
  PLANS,
  readJsonSafe,
  sanitizeWebhookText,
} from '../lib/http.js';
import { notifyAdminOrderPending, notifyOrderApproved } from '../lib/notify.js';

export async function approveOrderRecord(env, store, order, { sourceLabel = 'Admin đã duyệt', paidAmount = null, txId = '', ctx = null } = {}) {
  if (!order) return null;
  if (order.status === 'PAID') {
    return { order, idempotent: true };
  }

  // Grant Pro directly to the buyer's account when accountId exists
  let ent = null;
  if (order.accountId) {
    ent = await store.grantEntitlement(order.accountId, order.plan, order.days);
    if (!order.discordUserId && typeof store.listIdentities === 'function') {
      try {
        const idents = await store.listIdentities(order.accountId);
        const dc = (idents || []).find((i) => i && i.provider === 'discord' && i.subject);
        if (dc) order.discordUserId = String(dc.subject);
      } catch (_) {}
    }
  }

  // Also mint Ed25519 backup key (bound to HWID if supplied, else ANY single-use voucher)
  const targetHwid = order.hwid && HWID_RE.test(order.hwid) ? order.hwid : 'ANY';
  const signed = await signProLicense(env.ED25519_PRIV_PKCS8_PEM, targetHwid, order.plan, order.days);

  order.status = 'PAID';
  order.paidAt = new Date().toISOString();
  order.paidAmount = paidAmount !== null ? Number(paidAmount) : Number(order.amount || 0);
  if (txId) order.txId = String(txId);
  order.exp = ent ? ent.exp : signed.exp;
  order.licenseKey = signed.licenseKey;

  await store.saveOrder(order);

  const notifyTask = notifyOrderApproved(env, order, sourceLabel);
  if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(notifyTask);
  else await notifyTask;

  return { order, idempotent: false, entitlement: ent };
}

function isOrderOwner(order, auth) {
  if (order.accountId && auth.account && order.accountId === auth.account.id) return true;
  if (order.ownerUid && auth.firebaseUser && order.ownerUid === auth.firebaseUser.uid) return true;
  if (order.ownerUid && auth.account && order.ownerUid === auth.account.id) return true;
  return false;
}

export async function handleOrderRoutes(request, env, store, pathname, url, ip, cors, ctx) {
  // 1. POST /order/create
  if (pathname === '/order/create' && request.method === 'POST') {
    const allowed = await checkRateLimit(env, ip, 'create', 10);
    if (!allowed) return jsonResponse({ ok: false, error: 'Quá nhiều yêu cầu, vui lòng thử lại sau 1 phút.' }, 429, cors);

    const auth = await resolveCaller(request, env, store);
    if (isAuthRequired(env) && !auth.account) {
      return jsonResponse({ ok: false, error: auth.error || 'Vui lòng đăng nhập Google hoặc Discord trước khi mua Pro.' }, 401, cors);
    }

    const body = await readJsonSafe(request);
    if (!body) return jsonResponse({ ok: false, error: 'Dữ liệu JSON không hợp lệ.' }, 400, cors);

    const rawHwid = String(body.hwid || '').trim().toUpperCase();
    // HWID is now optional when buying Pro for an account!
    if (rawHwid && !HWID_RE.test(rawHwid)) {
      return jsonResponse({ ok: false, error: 'Mã HWID không hợp lệ (định dạng IDQH-XXXX-XXXX-XXXX).' }, 400, cors);
    }
    const planKey = String(body.plan || '').trim().toUpperCase();
    const plan = PLANS[planKey];
    if (!plan) return jsonResponse({ ok: false, error: 'Gói bản quyền không hợp lệ.' }, 400, cors);

    const email = auth.firebaseUser && auth.firebaseUser.email
      ? auth.firebaseUser.email
      : auth.account && auth.account.primaryEmail
        ? auth.account.primaryEmail
        : String(body.email || '').trim().toLowerCase();
    if (email && !EMAIL_RE.test(email)) {
      return jsonResponse({ ok: false, error: 'Địa chỉ email không hợp lệ.' }, 400, cors);
    }

    const mode = String(env.PAYMENT_MODE || 'zalopay_manual').trim().toLowerCase();
    if (mode === 'sepay' && (!env.BANK_ACCOUNT || env.BANK_ACCOUNT === '0000000000')) {
      return jsonResponse({ ok: false, error: 'Cổng thanh toán chưa được cấu hình số tài khoản.' }, 503, cors);
    }

    let code = generateOrderCode();
    for (let i = 0; i < 5; i++) {
      if (!(await store.getOrder(code))) break;
      code = generateOrderCode();
    }

    let discordUserId = '';
    if (auth.account && typeof store.listIdentities === 'function') {
      try {
        const idents = await store.listIdentities(auth.account.id);
        const dc = (idents || []).find((i) => i && i.provider === 'discord' && i.subject);
        if (dc) discordUserId = String(dc.subject);
      } catch (_) {}
    }

    const order = {
      code,
      status: 'PENDING',
      paymentMode: mode,
      hwid: rawHwid,
      plan: planKey,
      planLabel: plan.label,
      days: plan.days,
      amount: plan.amount,
      email: email || '',
      accountId: auth.account ? auth.account.id : '',
      ownerUid: auth.firebaseUser ? auth.firebaseUser.uid : (auth.account ? auth.account.id : ''),
      ownerName: auth.account ? auth.account.displayName || '' : '',
      discordUserId,
      createdAt: new Date().toISOString(),
      paidAt: null,
      exp: 0,
      licenseKey: '',
    };
    await store.saveOrder(order, PENDING_TTL_SEC);
    if (order.accountId) await store.recordUserOrderIndex(order.accountId, code);
    if (order.ownerUid && order.ownerUid !== order.accountId) await store.recordUserOrderIndex(order.ownerUid, code);

    const qrInfo = buildOrderQrInfo(env, plan.amount, code);
    return jsonResponse(
      {
        ok: true,
        orderCode: code,
        status: 'PENDING',
        plan: planKey,
        planLabel: plan.label,
        amount: plan.amount,
        hwid: rawHwid,
        expiresInSec: 1800,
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

  // 2. GET /order/status?code=
  if (pathname === '/order/status' && request.method === 'GET') {
    const allowed = await checkRateLimit(env, ip, 'status', 40);
    if (!allowed) return jsonResponse({ ok: false, error: 'Quá nhiều yêu cầu, vui lòng thử lại sau 1 phút.' }, 429, cors);

    const code = String(url.searchParams.get('code') || '').trim().toUpperCase();
    if (!ORDER_CODE_RE.test(code)) return jsonResponse({ ok: false, error: 'Mã đơn không hợp lệ.' }, 400, cors);

    let preAuth = null;
    if (isAuthRequired(env)) {
      preAuth = await resolveCaller(request, env, store);
      if (!preAuth.account) {
        return jsonResponse({ ok: false, error: preAuth.error || 'Vui lòng đăng nhập để xem đơn hàng này.' }, 401, cors);
      }
    }

    const order = await store.getOrder(code);
    if (!order) return jsonResponse({ ok: false, error: 'Không tìm thấy đơn hàng hoặc đơn đã hết hạn.' }, 404, cors);

    if (order.accountId || order.ownerUid) {
      const auth = preAuth || (await resolveCaller(request, env, store));
      if (!auth.account) return jsonResponse({ ok: false, error: auth.error || 'Vui lòng đăng nhập.' }, 401, cors);
      if (!isOrderOwner(order, auth)) {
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
          hwid: order.hwid || '',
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
        hwid: order.hwid || '',
      },
      200,
      cors
    );
  }

  // 3. GET /me/orders (backwards-compatible endpoint)
  if (pathname === '/me/orders' && request.method === 'GET') {
    const allowed = await checkRateLimit(env, ip, 'me', 20);
    if (!allowed) return jsonResponse({ ok: false, error: 'Quá nhiều yêu cầu.' }, 429, cors);
    const auth = await resolveCaller(request, env, store);
    if (!auth.configured) return jsonResponse({ ok: false, error: 'Đăng nhập chưa được cấu hình.' }, 503, cors);
    if (!auth.account) return jsonResponse({ ok: false, error: auth.error || 'Unauthorized' }, 401, cors);

    const aOrders = await store.listOrdersByOwner(auth.account.id);
    const fOrders = auth.firebaseUser ? await store.listOrdersByOwner(auth.firebaseUser.uid) : [];
    const map = new Map();
    for (const o of [...aOrders, ...fOrders]) {
      if (o && o.code && !map.has(o.code)) map.set(o.code, o);
    }
    const orders = Array.from(map.values()).map((o) => ({
      orderCode: o.code,
      status: o.status,
      plan: o.plan,
      planLabel: o.planLabel,
      amount: o.amount,
      hwid: o.hwid || '',
      exp: o.exp || 0,
      createdAt: o.createdAt,
      paidAt: o.paidAt || null,
      licenseKey: o.status === 'PAID' ? o.licenseKey || '' : '',
    }));

    return jsonResponse(
      {
        ok: true,
        uid: auth.firebaseUser ? auth.firebaseUser.uid : auth.account.id,
        email: auth.account.primaryEmail || '',
        orders,
      },
      200,
      cors
    );
  }

  // 4. POST /order/notify-paid
  if (pathname === '/order/notify-paid' && request.method === 'POST') {
    const allowed = await checkRateLimit(env, ip, 'notify', 10);
    if (!allowed) return jsonResponse({ ok: false, error: 'Quá nhiều yêu cầu, vui lòng thử lại sau.' }, 429, cors);

    const body = await readJsonSafe(request);
    if (!body) return jsonResponse({ ok: false, error: 'Dữ liệu JSON không hợp lệ.' }, 400, cors);
    const code = String(body.orderCode || '').trim().toUpperCase();
    const note = sanitizeWebhookText(body.note, 140);
    if (!ORDER_CODE_RE.test(code)) return jsonResponse({ ok: false, error: 'Mã đơn không hợp lệ.' }, 400, cors);

    const order = await store.getOrder(code);
    if (!order) return jsonResponse({ ok: false, error: 'Không tìm thấy đơn hàng.' }, 404, cors);

    if (order.accountId || order.ownerUid) {
      const auth = await resolveCaller(request, env, store);
      if (!auth.account) return jsonResponse({ ok: false, error: auth.error || 'Vui lòng đăng nhập.' }, 401, cors);
      if (!isOrderOwner(order, auth)) {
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
    await store.saveOrder(order, PENDING_TTL_SEC);

    const notice = notifyAdminOrderPending(env, order, note);
    if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(notice);
    else await notice;

    const notified = Boolean(env.DISCORD_BOT_TOKEN || env.ADMIN_DISCORD_WEBHOOK || env.RESEND_API_KEY);
    return jsonResponse({ ok: true, status: 'WAITING_CONFIRM', orderCode: code, notified }, 200, cors);
  }

  return null;
}
