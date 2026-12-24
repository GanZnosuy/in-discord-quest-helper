/**
 * Incoming Webhook & Interaction routes:
 *   POST /webhook/sepay          SePay bank transfer webhook
 *   POST /webhook/phone-notify   Android SmsForwarder ZaloPay/bank notification auto-confirm
 *   POST /discord/interactions   Discord bot Approve / Reject button clicks (Ed25519 verified)
 */
import { ensureOwnerEntitlement } from '../lib/auth-middleware.js';
import { sha256Hex, timingSafeEqualStr, verifyDiscordSignature } from '../lib/crypto.js';
import {
  buildOrderQrInfo,
  checkRateLimit,
  extractAuthToken,
  extractOrderCode,
  generateOrderCode,
  getPublicSiteUrl,
  jsonResponse,
  NOTIFY_COOLDOWN_MS,
  ORDER_CODE_RE,
  PENDING_TTL_SEC,
  PLANS,
  readJsonSafe,
  sanitizeWebhookText,
} from '../lib/http.js';
import { notifyAdminOrderPending, notifyAdminUnmatchedPayment, sendDiscordDM } from '../lib/notify.js';
import { parsePhoneNotification } from '../lib/payments.js';
import { approveOrderRecord } from './orders.js';

function buildOrderCheckoutPayload(env, order, qrInfo) {
  const amountStr = Number(order.amount || 0).toLocaleString('vi-VN') + 'đ';
  const embed = {
    title: `🛒 Đơn Pro #${order.code} — ${order.planLabel || order.plan}`,
    color: 0x5865f2,
    description: [
      `• **Số tiền**: **${amountStr}**`,
      `• **Nội dung chuyển khoản BẮT BUỘC**: \`${order.code}\``,
      qrInfo.ownerLabel ? `• **Chủ tài khoản**: **${sanitizeWebhookText(qrInfo.ownerLabel, 80)}**` : null,
      `• **Cổng**: ${sanitizeWebhookText(qrInfo.providerLabel || 'ZaloPay', 40)}`,
      '',
      '**Hướng dẫn thanh toán & kích hoạt:**',
      `1. Quét mã QR ZaloPay bên dưới, chuyển đúng **${amountStr}**.`,
      `2. Ở ô **Lời nhắn / Nội dung**, nhập chính xác mã \`${order.code}\`.`,
      '3. Bấm nút **Tôi đã chuyển khoản** bên dưới (nếu máy chủ tự nhận thông báo ZaloPay thì Pro sẽ tự lên ngay!).',
      '4. Sau khi duyệt xong, bot sẽ **nhắn riêng xác nhận**. Bạn mở app / web → **Đăng nhập bằng Discord** là tự có Pro (1 PC + 1 Mobile, không cần nhập HWID).',
      '',
      '🌐 Web đăng nhập & tải app: https://ganznosuy.github.io/in-discord-quest-helper/',
    ].filter(Boolean).join('\n'),
    footer: { text: 'Đơn có hiệu lực trong 30 phút · Kiểm tra bằng nút Đơn của tôi hoặc /trangthai' },
    timestamp: new Date().toISOString(),
  };
  if (qrInfo.qrUrl && /^https:\/\//i.test(qrInfo.qrUrl)) {
    embed.image = { url: qrInfo.qrUrl };
  }
  return {
    embeds: [embed],
    components: [
      {
        type: 1,
        components: [
          { type: 2, style: 3, label: 'Tôi đã chuyển khoản', emoji: { name: '✅' }, custom_id: `paid:${order.code}` },
          { type: 2, style: 5, label: 'Mở web đăng nhập', url: 'https://ganznosuy.github.io/in-discord-quest-helper/' },
        ],
      },
    ],
  };
}

function buildShopPanelPayload(env) {
  const siteUrl = getPublicSiteUrl(env);
  return {
    embeds: [
      {
        title: '🛒 CỬA HÀNG PRO — IN-DISCORD QUEST HELPER',
        color: 0x5865f2,
        description: [
          'Bấm **nút gói Pro bên dưới** — bot sẽ **nhắn riêng (DM)** ngay mã đơn `IDQHxxxxxx`, mã QR ZaloPay và hướng dẫn chi tiết.',
          '',
          '💎 **Bảng giá chính thức**',
          '• **⚡ Pro 7 ngày** — **10.000đ** *(Dùng thử)*',
          '• **💎 Pro 30 ngày** — **29.000đ**',
          '• **🔥 Pro 90 ngày** — **69.000đ**',
          '• **👑 Pro Trọn đời** — **149.000đ**',
          '',
          '✅ **Quyền lợi Pro**',
          '• Không giới hạn quest/ngày & tắt 100% quảng cáo (có video Spotify)',
          '• Tự động Mốc Activity (700 Orbs) & lá chắn chống "Bạn bận rộn quá!"',
          '• Tự động gắn vào **tài khoản Discord** (1 PC + 1 Mobile, không cần nhập HWID)',
        ].join('\n'),
        footer: { text: 'Ai cũng dùng được · Gõ /shop hoặc /mua bất cứ lúc nào (kể cả trong DM)' },
      },
    ],
    components: [
      {
        type: 1,
        components: [
          { type: 2, style: 2, label: '7 ngày — 10k', emoji: { name: '⚡' }, custom_id: 'buy:PRO_7D' },
          { type: 2, style: 1, label: '30 ngày — 29k', emoji: { name: '💎' }, custom_id: 'buy:PRO_30D' },
          { type: 2, style: 1, label: '90 ngày — 69k', emoji: { name: '🔥' }, custom_id: 'buy:PRO_90D' },
          { type: 2, style: 3, label: 'Trọn đời — 149k', emoji: { name: '👑' }, custom_id: 'buy:PRO_LIFETIME' },
        ],
      },
      {
        type: 1,
        components: [
          { type: 2, style: 2, label: 'Đơn của tôi', emoji: { name: '📦' }, custom_id: 'myorders' },
          { type: 2, style: 2, label: 'Trạng thái Pro', emoji: { name: '👑' }, custom_id: 'mypro' },
          { type: 2, style: 5, label: 'Web tải app', url: siteUrl },
        ],
      },
    ],
  };
}

async function createAndDeliverDiscordOrder(env, store, callerId, callerName, planKey, sourceLabel, ctx, cors) {
  const allowed = await checkRateLimit(env, `discord:${callerId}`, 'discord_buy', 5);
  if (!allowed) {
    return jsonResponse({ type: 4, data: { content: '⏳ Bạn tạo đơn hơi nhanh, vui lòng thử lại sau 1 phút.', flags: 64 } }, 200, cors);
  }
  const plan = PLANS[planKey];
  if (!plan) {
    return jsonResponse({ type: 4, data: { content: '⚠️ Gói không hợp lệ. Chọn PRO_7D, PRO_30D, PRO_90D hoặc PRO_LIFETIME.', flags: 64 } }, 200, cors);
  }

  const { account } = await store.createOrUpdateAccountForIdentity({
    provider: 'discord',
    subject: callerId,
    name: callerName,
  });

  let code = generateOrderCode();
  for (let i = 0; i < 5; i++) {
    if (!(await store.getOrder(code))) break;
    code = generateOrderCode();
  }

  const mode = String(env.PAYMENT_MODE || 'zalopay_manual').trim().toLowerCase();
  const order = {
    code,
    status: 'PENDING',
    paymentMode: mode,
    hwid: '',
    plan: planKey,
    planLabel: plan.label,
    days: plan.days,
    amount: plan.amount,
    email: '',
    accountId: account.id,
    ownerUid: account.id,
    ownerName: callerName,
    discordUserId: callerId,
    createdAt: new Date().toISOString(),
    paidAt: null,
    exp: 0,
    licenseKey: '',
  };
  await store.saveOrder(order, PENDING_TTL_SEC);
  await store.recordUserOrderIndex(account.id, code);

  const qrInfo = buildOrderQrInfo(env, plan.amount, code);
  const checkoutPayload = buildOrderCheckoutPayload(env, order, qrInfo);

  const notice = notifyAdminOrderPending(
    env,
    order,
    `Tạo từ ${sourceLabel} bởi ${callerName} (${callerId})`,
    'Đơn mới tạo trong Discord — chờ chuyển khoản'
  );
  if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(notice);
  else await notice;

  const dmSent = await sendDiscordDM(env, callerId, checkoutPayload);
  if (dmSent) {
    return jsonResponse(
      {
        type: 4,
        data: {
          flags: 64,
          content: `📩 Đã tạo đơn **\`${code}\`** (${plan.label}) và gửi **mã QR ZaloPay + hướng dẫn thanh toán/đăng nhập** vào **tin nhắn riêng (DM)** của bạn!\n*(Kiểm tra hộp thư từ **IDQH Admin** ngay nhé.)*`,
        },
      },
      200,
      cors
    );
  }

  // Fallback if user has server DMs disabled
  return jsonResponse({ type: 4, data: { flags: 64, ...checkoutPayload } }, 200, cors);
}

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

    const callerUser = (interaction.member && interaction.member.user) || interaction.user || null;
    const callerId = String((callerUser && callerUser.id) || '');
    const callerName = sanitizeWebhookText(
      (callerUser && (callerUser.global_name || callerUser.username)) || `discord-${callerId}`,
      60
    );

    // APPLICATION_COMMAND (/mua, /trangthai)
    if (interaction.type === 2 && interaction.data && typeof interaction.data.name === 'string') {
      const cmd = interaction.data.name.toLowerCase();
      if (!callerId) {
        return jsonResponse({ type: 4, data: { content: '⚠️ Không xác định được tài khoản Discord.', flags: 64 } }, 200, cors);
      }

      if (cmd === 'shop') {
        return jsonResponse({ type: 4, data: { flags: 64, ...buildShopPanelPayload(env) } }, 200, cors);
      }

      if (cmd === 'mua') {
        const opts = Array.isArray(interaction.data.options) ? interaction.data.options : [];
        const goiOpt = opts.find((o) => o && o.name === 'goi');
        const planKey = String((goiOpt && goiOpt.value) || 'PRO_7D').trim().toUpperCase();
        return createAndDeliverDiscordOrder(env, store, callerId, callerName, planKey, 'Discord /mua', ctx, cors);
      }

      if (cmd === 'trangthai') {
        const opts = Array.isArray(interaction.data.options) ? interaction.data.options : [];
        const codeOpt = opts.find((o) => o && o.name === 'ma_don');
        const ident = await store.findIdentity('discord', callerId);
        let order = null;

        if (codeOpt && codeOpt.value) {
          const code = String(codeOpt.value).trim().toUpperCase();
          if (!ORDER_CODE_RE.test(code)) {
            return jsonResponse({ type: 4, data: { content: '⚠️ Mã đơn phải có dạng `IDQH123456`.', flags: 64 } }, 200, cors);
          }
          const found = await store.getOrder(code);
          if (!found) {
            return jsonResponse({ type: 4, data: { content: `⚠️ Không tìm thấy đơn \`${code}\`.`, flags: 64 } }, 200, cors);
          }
          const isOwner = found.discordUserId === callerId || (ident && found.accountId === ident.accountId);
          if (!isOwner) {
            return jsonResponse({ type: 4, data: { content: '⛔ Đơn này không thuộc tài khoản Discord của bạn.', flags: 64 } }, 200, cors);
          }
          order = found;
        } else if (ident && ident.accountId) {
          const list = await store.listOrdersByOwner(ident.accountId);
          order = list && list.length > 0 ? list[0] : null;
        }

        if (!order) {
          return jsonResponse({ type: 4, data: { content: 'ℹ️ Bạn chưa có đơn nào. Gõ `/mua` để tạo đơn mới.', flags: 64 } }, 200, cors);
        }

        const amountStr = Number(order.amount || 0).toLocaleString('vi-VN') + 'đ';
        const statusLabel = {
          PENDING: '⏳ Chờ chuyển khoản',
          WAITING_CONFIRM: '🔔 Đang chờ Admin duyệt',
          UNDERPAID: '⚠️ Chuyển thiếu tiền',
          PAID: '✅ Đã thanh toán & cấp Pro',
          REJECTED: '❌ Đã từ chối',
        }[order.status] || order.status;

        return jsonResponse(
          {
            type: 4,
            data: {
              flags: 64,
              content: `**Đơn \`${order.code}\`** · ${order.planLabel || order.plan} (${amountStr})\nTrạng thái: **${statusLabel}**`,
            },
          },
          200,
          cors
        );
      }

      return jsonResponse({ type: 4, data: { content: '⚠️ Lệnh chưa được hỗ trợ.', flags: 64 } }, 200, cors);
    }

    // MESSAGE_COMPONENT (button click)
    if (interaction.type === 3 && interaction.data && typeof interaction.data.custom_id === 'string') {
      const buyMatch = interaction.data.custom_id.match(/^buy:(PRO_7D|PRO_30D|PRO_90D|PRO_LIFETIME)$/);
      if (buyMatch) {
        if (!callerId) {
          return jsonResponse({ type: 4, data: { content: '⚠️ Không xác định được tài khoản Discord.', flags: 64 } }, 200, cors);
        }
        return createAndDeliverDiscordOrder(env, store, callerId, callerName, buyMatch[1], 'Nút mua #mua-pro', ctx, cors);
      }

      if (interaction.data.custom_id === 'mypro') {
        if (!callerId) {
          return jsonResponse({ type: 4, data: { content: '⚠️ Không xác định được tài khoản Discord.', flags: 64 } }, 200, cors);
        }
        const ident = await store.findIdentity('discord', callerId);
        if (!ident || !ident.accountId) {
          return jsonResponse(
            {
              type: 4,
              data: {
                flags: 64,
                content: 'ℹ️ Tài khoản Discord của bạn hiện đang ở gói **FREE** (5 nhiệm vụ/ngày).\nBấm **⚡ 7 ngày — 10k** hoặc gõ `/shop` để nâng cấp Pro ngay!',
              },
            },
            200,
            cors
          );
        }
        const ent = await ensureOwnerEntitlement(env, store, ident.accountId);
        const devices = typeof store.listDevices === 'function' ? await store.listDevices(ident.accountId) : [];
        const orders = await store.listOrdersByOwner(ident.accountId);
        const latestPaid = (orders || []).find((o) => o && o.status === 'PAID');
        if (!ent.active) {
          return jsonResponse(
            {
              type: 4,
              data: {
                flags: 64,
                content: `ℹ️ Tài khoản Discord của bạn hiện đang ở gói **FREE** (5 nhiệm vụ/ngày).\n• Thiết bị đã gắn: **${devices.length}**\nGõ \`/shop\` hoặc bấm nút **7 ngày — 10k** để nâng cấp Pro!`,
              },
            },
            200,
            cors
          );
        }
        const expTxt = ent.exp === 0 ? 'Trọn đời ∞' : `Hạn ${new Date(ent.exp * 1000).toISOString().slice(0, 10)}`;
        const keyNote = latestPaid && latestPaid.licenseKey
          ? `\n• Mã dự phòng gần nhất: \`${latestPaid.code}\``
          : '';
        return jsonResponse(
          {
            type: 4,
            data: {
              flags: 64,
              content: [
                `👑 **Trạng thái Pro của bạn: ĐANG HOẠT ĐỘNG**`,
                `• Gói: **${ent.plan}** (${expTxt})`,
                `• Thiết bị đã gắn: **${devices.length}** (tối đa 1 PC + 1 Mobile)${keyNote}`,
                `• Mở app **Discord Quest Helper** → **Đăng nhập bằng Discord** để đồng bộ ngay!`,
              ].join('\n'),
            },
          },
          200,
          cors
        );
      }

      if (interaction.data.custom_id === 'myorders') {
        if (!callerId) {
          return jsonResponse({ type: 4, data: { content: '⚠️ Không xác định được tài khoản Discord.', flags: 64 } }, 200, cors);
        }
        const ident = await store.findIdentity('discord', callerId);
        const list = ident && ident.accountId ? await store.listOrdersByOwner(ident.accountId) : [];
        if (!list || list.length === 0) {
          return jsonResponse({ type: 4, data: { content: 'ℹ️ Bạn chưa có đơn nào. Bấm 1 trong 3 nút gói Pro bên trên để tạo đơn!', flags: 64 } }, 200, cors);
        }
        const statusMap = {
          PENDING: '⏳ Chờ chuyển',
          WAITING_CONFIRM: '🔔 Chờ duyệt',
          UNDERPAID: '⚠️ Thiếu tiền',
          PAID: '✅ Đã lên Pro',
          REJECTED: '❌ Từ chối',
        };
        const lines = list.slice(0, 5).map((o) => {
          const amt = Number(o.amount || 0).toLocaleString('vi-VN') + 'đ';
          return `• \`${o.code}\` — **${o.planLabel || o.plan}** (${amt}) · ${statusMap[o.status] || o.status}`;
        });
        return jsonResponse(
          { type: 4, data: { flags: 64, content: `📦 **Đơn hàng của bạn:**\n${lines.join('\n')}` } },
          200,
          cors
        );
      }

      const rateMatch = interaction.data.custom_id.match(/^rate5:(IDQH[0-9]{6})$/);
      if (rateMatch && ORDER_CODE_RE.test(rateMatch[1])) {
        const code = rateMatch[1];
        const order = await store.getOrder(code);
        if (order && callerId) {
          const ident = await store.findIdentity('discord', callerId);
          const isOwner = order.discordUserId === callerId || (ident && order.accountId === ident.accountId);
          if (!isOwner && order.discordUserId) {
            return jsonResponse({ type: 4, data: { content: '⛔ Đơn này không thuộc tài khoản Discord của bạn.', flags: 64 } }, 200, cors);
          }
        }
        return jsonResponse(
          {
            type: 7,
            data: {
              components: [
                {
                  type: 1,
                  components: [
                    { type: 2, style: 2, label: 'Đã đánh giá 5 ⭐', disabled: true, custom_id: `rated:${code}` },
                    { type: 2, style: 5, label: 'Ticket hỗ trợ', emoji: { name: '📩' }, url: 'https://discord.com/channels/1557757431369703444/1584581427846971603' },
                    { type: 2, style: 5, label: 'Mở Web', emoji: { name: '🌐' }, url: getPublicSiteUrl(env) },
                  ],
                },
              ],
            },
          },
          200,
          cors
        );
      }

      const paidMatch = interaction.data.custom_id.match(/^paid:(IDQH[0-9]{6})$/);
      if (paidMatch && ORDER_CODE_RE.test(paidMatch[1])) {
        const code = paidMatch[1];
        const order = await store.getOrder(code);
        if (!order) {
          return jsonResponse({ type: 4, data: { content: `⚠️ Không tìm thấy đơn \`${code}\`.`, flags: 64 } }, 200, cors);
        }
        const ident = callerId ? await store.findIdentity('discord', callerId) : null;
        const isOwner = callerId && (order.discordUserId === callerId || (ident && order.accountId === ident.accountId));
        if (!isOwner) {
          return jsonResponse({ type: 4, data: { content: '⛔ Đơn này không thuộc tài khoản Discord của bạn.', flags: 64 } }, 200, cors);
        }
        if (order.status === 'PAID') {
          return jsonResponse({ type: 4, data: { content: `✅ Đơn \`${code}\` đã được duyệt & cấp Pro rồi!`, flags: 64 } }, 200, cors);
        }
        if (
          order.status === 'WAITING_CONFIRM' &&
          order.notifiedAt &&
          Date.now() - Date.parse(order.notifiedAt) < NOTIFY_COOLDOWN_MS
        ) {
          return jsonResponse({ type: 4, data: { content: `🔔 Đơn \`${code}\` đã được báo duyệt rồi, vui lòng chờ admin xác nhận.`, flags: 64 } }, 200, cors);
        }

        order.status = 'WAITING_CONFIRM';
        order.buyerNote = `Báo chuyển từ Discord bởi ${callerName} (${callerId})`;
        order.notifiedAt = new Date().toISOString();
        await store.saveOrder(order, PENDING_TTL_SEC);

        const notice = notifyAdminOrderPending(env, order, order.buyerNote, 'Khách bấm Đã chuyển khoản trên Discord');
        if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(notice);
        else await notice;

        return jsonResponse(
          { type: 4, data: { content: `🔔 Đã báo Admin kiểm tra đơn \`${code}\`. Khi duyệt xong, tài khoản Discord của bạn sẽ tự động lên Pro!`, flags: 64 } },
          200,
          cors
        );
      }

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
