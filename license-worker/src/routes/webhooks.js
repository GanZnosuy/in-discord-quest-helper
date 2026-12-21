/**
 * Incoming Webhook & Interaction routes:
 *   POST /webhook/sepay          SePay bank transfer webhook
 *   POST /webhook/phone-notify   Android SmsForwarder ZaloPay/bank notification auto-confirm
 *   POST /discord/interactions   Discord bot Approve / Reject button clicks (Ed25519 verified)
 */
import { sha256Hex, timingSafeEqualStr, verifyDiscordSignature } from '../lib/crypto.js';
import {
  checkRateLimit,
  extractAuthToken,
  extractOrderCode,
  jsonResponse,
  ORDER_CODE_RE,
  PENDING_TTL_SEC,
  readJsonSafe,
  sanitizeWebhookText,
} from '../lib/http.js';
import { notifyAdminOrderPending, notifyAdminUnmatchedPayment } from '../lib/notify.js';
import { parsePhoneNotification } from '../lib/payments.js';
import { approveOrderRecord } from './orders.js';

export async function handleWebhookRoutes(request, env, store, pathname, _url, ip, cors, ctx) {
  // 1. POST /webhook/sepay
  if (pathname === '/webhook/sepay' && request.method === 'POST') {
    const allowed = await checkRateLimit(env, ip, 'webhook', 60);
    if (!allowed) return jsonResponse({ ok: false, error: 'Too many requests' }, 429, cors);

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

    const orderCode = extractOrderCode(`${body.content || ''} ${body.description || ''} ${body.code || ''}`);
    if (!orderCode) return jsonResponse({ ok: true, ignored: 'no matching order code' }, 200, cors);

    const order = await store.getOrder(orderCode);
    if (!order) return jsonResponse({ ok: true, ignored: 'order not found' }, 200, cors);
    if (order.status === 'PAID') return jsonResponse({ ok: true, status: 'PAID', idempotent: true, orderCode }, 200, cors);

    const transferAmount = Number(body.transferAmount || 0);
    if (!Number.isFinite(transferAmount) || transferAmount < order.amount) {
      order.underpaidAmount = transferAmount;
      order.lastTxId = String(body.id || '');
      await store.saveOrder(order, PENDING_TTL_SEC);
      return jsonResponse({ ok: true, status: 'UNDERPAID', expected: order.amount, received: transferAmount }, 200, cors);
    }

    await approveOrderRecord(env, store, order, {
      sourceLabel: 'SePay tự động',
      paidAmount: transferAmount,
      txId: String(body.id || ''),
      ctx,
    });
    return jsonResponse({ ok: true, status: 'PAID', orderCode }, 200, cors);
  }

  // 2. POST /webhook/phone-notify (Android SmsForwarder)
  if (pathname === '/webhook/phone-notify' && request.method === 'POST') {
    const allowed = await checkRateLimit(env, ip, 'phone', 30);
    if (!allowed) return jsonResponse({ ok: false, error: 'Too many requests' }, 429, cors);

    const expected = String(env.PHONE_WEBHOOK_TOKEN || '').trim();
    const received = String(request.headers.get('X-IDQH-Phone-Token') || '').trim();
    if (!expected || !received || !timingSafeEqualStr(received, expected)) {
      return jsonResponse({ ok: false, error: 'Unauthorized' }, 401, cors);
    }

    const body = await readJsonSafe(request);
    if (!body) return jsonResponse({ ok: false, error: 'Invalid JSON' }, 400, cors);

    // Optional anti-replay timestamp check (±10 min skew)
    if (body.timestamp !== undefined) {
      const ts = Number(body.timestamp);
      const tsMs = ts > 1e12 ? ts : ts * 1000;
      if (!Number.isFinite(tsMs) || Math.abs(Date.now() - tsMs) > 10 * 60 * 1000) {
        return jsonResponse({ ok: false, error: 'Stale timestamp' }, 400, cors);
      }
    }

    const parsed = parsePhoneNotification({
      app: body.app || body.package || '',
      title: body.title || '',
      text: body.text || body.content || body.msg || '',
    });

    if (!parsed.isIncoming || parsed.amount <= 0) {
      return jsonResponse({ ok: true, ignored: 'not_incoming' }, 200, cors);
    }

    const bucket10m = Math.floor(Date.now() / (10 * 60 * 1000));
    const rawHash = await sha256Hex(`${parsed.app}|${parsed.amount}|${parsed.combined}|${bucket10m}`);
    if (await store.isPaymentRecorded(rawHash)) {
      return jsonResponse({ ok: true, duplicate: true }, 200, cors);
    }

    const preview = sanitizeWebhookText(parsed.combined, 220);

    if (!parsed.orderCode) {
      await store.recordPayment({ rawHash, app: parsed.app, amount: parsed.amount, orderCode: '', status: 'UNMATCHED', rawPreview: preview });
      const t = notifyAdminUnmatchedPayment(env, { app: parsed.app, amount: parsed.amount, rawPreview: preview });
      if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(t);
      else await t;
      return jsonResponse({ ok: true, status: 'UNMATCHED', amount: parsed.amount }, 200, cors);
    }

    const order = await store.getOrder(parsed.orderCode);
    if (!order) {
      await store.recordPayment({ rawHash, app: parsed.app, amount: parsed.amount, orderCode: parsed.orderCode, status: 'ORDER_NOT_FOUND', rawPreview: preview });
      const t = notifyAdminUnmatchedPayment(env, { app: parsed.app, amount: parsed.amount, rawPreview: preview });
      if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(t);
      else await t;
      return jsonResponse({ ok: true, status: 'ORDER_NOT_FOUND', orderCode: parsed.orderCode }, 200, cors);
    }

    if (order.status === 'PAID') {
      await store.recordPayment({ rawHash, app: parsed.app, amount: parsed.amount, orderCode: order.code, status: 'DUPLICATE_PAID', rawPreview: preview });
      return jsonResponse({ ok: true, status: 'PAID', idempotent: true, orderCode: order.code }, 200, cors);
    }

    if (parsed.amount < order.amount) {
      order.status = 'UNDERPAID';
      order.underpaidAmount = parsed.amount;
      await store.saveOrder(order, PENDING_TTL_SEC);
      await store.recordPayment({ rawHash, app: parsed.app, amount: parsed.amount, orderCode: order.code, status: 'UNDERPAID', rawPreview: preview });
      const t = notifyAdminOrderPending(env, order, `Thiếu tiền: nhận ${parsed.amount.toLocaleString('vi-VN')}đ / cần ${order.amount.toLocaleString('vi-VN')}đ`, 'Đơn chuyển thiếu tiền — cần kiểm tra');
      if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(t);
      else await t;
      return jsonResponse({ ok: true, status: 'UNDERPAID', orderCode: order.code, received: parsed.amount, expected: order.amount }, 200, cors);
    }

    await store.recordPayment({ rawHash, app: parsed.app, amount: parsed.amount, orderCode: order.code, status: 'MATCHED', rawPreview: preview });
    await approveOrderRecord(env, store, order, {
      sourceLabel: `Tự động (${parsed.app || 'điện thoại'})`,
      paidAmount: parsed.amount,
      txId: rawHash.slice(0, 16),
      ctx,
    });
    return jsonResponse({ ok: true, status: 'PAID', orderCode: order.code, amount: parsed.amount }, 200, cors);
  }

  // 3. POST /discord/interactions (Approve / Reject buttons in private Discord admin channel)
  if (pathname === '/discord/interactions' && request.method === 'POST') {
    const pubKey = String(env.DISCORD_PUBLIC_KEY || '').trim();
    const sig = request.headers.get('X-Signature-Ed25519') || '';
    const ts = request.headers.get('X-Signature-Timestamp') || '';
    const rawBody = await request.text();

    const sigOk = await verifyDiscordSignature(pubKey, sig, ts, rawBody);
    if (!sigOk) {
      return jsonResponse({ error: 'Invalid request signature' }, 401, cors);
    }

    let interaction;
    try { interaction = JSON.parse(rawBody); } catch (_) {
      return jsonResponse({ error: 'Invalid JSON' }, 400, cors);
    }

    // Discord PING check
    if (interaction.type === 1) {
      return jsonResponse({ type: 1 }, 200, cors);
    }

    // MESSAGE_COMPONENT (button click)
    if (interaction.type === 3 && interaction.data && typeof interaction.data.custom_id === 'string') {
      const callerId = String((interaction.member && interaction.member.user && interaction.member.user.id) || (interaction.user && interaction.user.id) || '');
      const allowedIds = String(env.ADMIN_DISCORD_USER_IDS || '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      if (!callerId || !allowedIds.includes(callerId)) {
        return jsonResponse({ type: 4, data: { content: '⛔ Bạn không có quyền duyệt đơn.', flags: 64 } }, 200, cors);
      }

      const m = interaction.data.custom_id.match(/^(approve|reject):(IDQH[0-9]{6})$/);
      if (!m || !ORDER_CODE_RE.test(m[2])) {
        return jsonResponse({ type: 4, data: { content: '⚠️ Hành động không hợp lệ.', flags: 64 } }, 200, cors);
      }
      const [, action, code] = m;
      const order = await store.getOrder(code);
      if (!order) {
        return jsonResponse({ type: 7, data: { content: `⚠️ Không tìm thấy đơn \`${code}\`.`, components: [] } }, 200, cors);
      }

      if (action === 'approve') {
        const res = await approveOrderRecord(env, store, order, {
          sourceLabel: `Discord Admin <@${callerId}>`,
          ctx,
        });
        const label = res.idempotent ? 'đã được duyệt trước đó' : 'đã DUYỆT & cấp Pro thành công';
        return jsonResponse(
          { type: 7, data: { content: `✅ Đơn \`${code}\` (${order.plan}) ${label} bởi <@${callerId}>.`, embeds: [], components: [] } },
          200,
          cors
        );
      }

      order.status = 'REJECTED';
      await store.saveOrder(order);
      return jsonResponse(
        { type: 7, data: { content: `❌ Đơn \`${code}\` đã bị TỪ CHỐI bởi <@${callerId}>.`, embeds: [], components: [] } },
        200,
        cors
      );
    }

    return jsonResponse({ type: 4, data: { content: 'Unsupported interaction.', flags: 64 } }, 200, cors);
  }

  return null;
}
