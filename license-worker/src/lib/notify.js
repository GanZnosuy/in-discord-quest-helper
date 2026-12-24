/**
 * Admin & Buyer Notifications:
 * - Discord Bot interactive messages with Approve / Reject buttons (in private admin channel)
 * - Fallback to Discord Webhook (`allowed_mentions: { parse: [] }`)
 * - Email notifications via Resend (owner alerts + buyer confirmation)
 */
import { getPublicSiteUrl, sanitizeWebhookText } from './http.js';

function formatVnDateTime(dateInput, sep = ' ') {
  const d = dateInput ? new Date(dateInput) : new Date();
  const ms = Number.isNaN(d.getTime()) ? Date.now() : d.getTime();
  // Shift to UTC+7 (Asia/Ho_Chi_Minh) deterministically in Workers runtime
  const vn = new Date(ms + 7 * 3600 * 1000);
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(vn.getUTCDate())}/${pad(vn.getUTCMonth() + 1)}/${vn.getUTCFullYear()}${sep}${pad(vn.getUTCHours())}:${pad(vn.getUTCMinutes())}:${pad(vn.getUTCSeconds())}`;
}

async function sendAdminDiscordDMs(env, payload) {
  const ids = String(env.ADMIN_DISCORD_USER_IDS || '')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => /^\d{15,22}$/.test(s));
  let anySent = false;
  for (const uid of ids) {
    if (await sendDiscordDM(env, uid, payload)) anySent = true;
  }
  return anySent;
}

async function sendResend(env, { to, subject, text }) {
  const apiKey = String(env.RESEND_API_KEY || '').trim();
  const from = String(env.RESEND_FROM || '').trim();
  if (!apiKey || !from || !to) return false;
  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ from, to: [to], subject, text }),
    });
    return res.ok;
  } catch (_) {
    return false;
  }
}

async function sendDiscordBotMessage(env, payload) {
  const token = String(env.DISCORD_BOT_TOKEN || '').trim();
  const channelId = String(env.ADMIN_CHANNEL_ID || '').trim();
  if (!token || !/^\d{15,22}$/.test(channelId)) return false;
  try {
    const res = await fetch(`https://discord.com/api/v10/channels/${channelId}/messages`, {
      method: 'POST',
      headers: {
        Authorization: `Bot ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ allowed_mentions: { parse: [] }, ...payload }),
    });
    return res.ok;
  } catch (_) {
    return false;
  }
}

export async function sendDiscordDM(env, userId, payload) {
  const token = String(env.DISCORD_BOT_TOKEN || '').trim();
  const uid = String(userId || '').trim();
  if (!token || !/^\d{15,22}$/.test(uid)) return false;
  try {
    const dmRes = await fetch('https://discord.com/api/v10/users/@me/channels', {
      method: 'POST',
      headers: {
        Authorization: `Bot ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ recipient_id: uid }),
    });
    if (!dmRes.ok) return false;
    const dm = await dmRes.json();
    if (!dm || !dm.id) return false;
    const msgRes = await fetch(`https://discord.com/api/v10/channels/${dm.id}/messages`, {
      method: 'POST',
      headers: {
        Authorization: `Bot ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ allowed_mentions: { parse: [] }, ...payload }),
    });
    return msgRes.ok;
  } catch (_) {
    return false;
  }
}

async function sendDiscordWebhook(env, content) {
  const webhook = String(env.ADMIN_DISCORD_WEBHOOK || '').trim();
  if (!/^https:\/\/(?:canary\.|ptb\.)?discord(?:app)?\.com\/api\/webhooks\//i.test(webhook)) return false;
  try {
    const res = await fetch(webhook, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ allowed_mentions: { parse: [] }, content }),
    });
    return res.ok;
  } catch (_) {
    return false;
  }
}

export async function notifyAdminOrderPending(env, order, note = '', label = 'Khách báo đã chuyển ZaloPay — cần duyệt') {
  const safeNote = sanitizeWebhookText(note, 140);
  const safeEmail = sanitizeWebhookText(order.email, 160);
  const safeHwid = sanitizeWebhookText(order.hwid, 32);
  const safeCode = sanitizeWebhookText(order.code, 16);
  const amountStr = Number(order.amount || 0).toLocaleString('vi-VN') + 'đ';

  const adminCardPayload = {
    embeds: [
      {
        title: `🔔 ${sanitizeWebhookText(label, 120)}`,
        color: 0xf59e0b,
        fields: [
          { name: 'Mã đơn', value: `\`${safeCode}\``, inline: true },
          { name: 'Gói', value: `${sanitizeWebhookText(order.plan, 32)} (${amountStr})`, inline: true },
          safeHwid ? { name: 'HWID', value: `\`${safeHwid}\``, inline: true } : null,
          safeEmail ? { name: 'Email', value: safeEmail, inline: true } : null,
          safeNote ? { name: 'Ghi chú / Thông báo', value: safeNote, inline: false } : null,
        ].filter(Boolean),
        timestamp: new Date().toISOString(),
      },
    ],
    components: [
      {
        type: 1,
        components: [
          { type: 2, style: 3, label: 'Duyệt & Cấp Pro', emoji: { name: '✅' }, custom_id: `approve:${safeCode}` },
          { type: 2, style: 4, label: 'Từ chối', emoji: { name: '❌' }, custom_id: `reject:${safeCode}` },
        ],
      },
    ],
  };

  const channelSent = await sendDiscordBotMessage(env, adminCardPayload);
  const adminDmSent = await sendAdminDiscordDMs(env, adminCardPayload);

  let webhookSent = false;
  if (!channelSent) {
    webhookSent = await sendDiscordWebhook(
      env,
      [
        `🔔 **${sanitizeWebhookText(label, 120)}**`,
        `• Mã đơn: \`${safeCode}\``,
        `• Gói: **${sanitizeWebhookText(order.plan, 32)}** (${amountStr})`,
        safeHwid ? `• HWID: \`${safeHwid}\`` : null,
        safeNote ? `• Ghi chú: ${safeNote}` : null,
        safeEmail ? `• Email: ${safeEmail}` : null,
        `• Duyệt: \`node tools/approve-order.mjs ${safeCode}\``,
      ].filter(Boolean).join('\n')
    );
  }

  let emailSent = false;
  const adminEmail = String(env.ADMIN_NOTIFY_EMAIL || '').trim();
  if (adminEmail) {
    emailSent = await sendResend(env, {
      to: adminEmail,
      subject: `[IDQH] Cần duyệt đơn ${safeCode} (${amountStr})`,
      text: [
        label,
        `Mã đơn: ${safeCode}`,
        `Gói: ${order.plan} (${amountStr})`,
        safeEmail ? `Email khách: ${safeEmail}` : '',
        safeNote ? `Ghi chú: ${safeNote}` : '',
        `Duyệt nhanh trong kênh Discord admin hoặc chạy: node tools/approve-order.mjs ${safeCode}`,
      ].filter(Boolean).join('\n'),
    });
  }
  return { channelSent, adminDmSent, webhookSent, emailSent };
}

export async function notifyAdminUnmatchedPayment(env, payment) {
  const amountStr = Number(payment.amount || 0).toLocaleString('vi-VN') + 'đ';
  const preview = sanitizeWebhookText(payment.rawPreview, 220);
  const msg = `⚠️ **Nhận tiền KHÔNG khớp mã đơn**\n• App: \`${sanitizeWebhookText(payment.app, 60)}\`\n• Số tiền: **${amountStr}**\n• Nội dung: ${preview}`;
  const botSent = await sendDiscordBotMessage(env, { content: msg });
  if (!botSent) await sendDiscordWebhook(env, msg);
  const adminEmail = String(env.ADMIN_NOTIFY_EMAIL || '').trim();
  if (adminEmail) {
    await sendResend(env, {
      to: adminEmail,
      subject: `[IDQH] Tiền về không khớp mã đơn (${amountStr})`,
      text: `App: ${payment.app}\nSố tiền: ${amountStr}\nNội dung: ${preview}`,
    });
  }
}

export async function notifyOrderApproved(env, order, sourceLabel = 'Admin đã duyệt') {
  const amountStr = Number(order.paidAmount || order.amount || 0).toLocaleString('vi-VN') + 'đ';
  const safeCode = sanitizeWebhookText(order.code, 16);
  const safeEmail = sanitizeWebhookText(order.email, 160);
  const safeHwid = sanitizeWebhookText(order.hwid, 32);
  const msg = [
    `💰 **Đơn Pro đã hoàn tất (${sanitizeWebhookText(sourceLabel, 60)})**`,
    `• Mã đơn: \`${safeCode}\``,
    `• Gói: **${sanitizeWebhookText(order.plan, 32)}** (${amountStr})`,
    safeHwid ? `• HWID: \`${safeHwid}\`` : null,
    safeEmail ? `• Email: ${safeEmail}` : null,
  ].filter(Boolean).join('\n');

  const botSent = await sendDiscordBotMessage(env, { content: msg });
  if (!botSent) await sendDiscordWebhook(env, msg);

  const adminEmail = String(env.ADMIN_NOTIFY_EMAIL || '').trim();
  if (adminEmail) {
    await sendResend(env, {
      to: adminEmail,
      subject: `[IDQH] Đã duyệt đơn ${safeCode} (${amountStr})`,
      text: msg.replace(/[*`]/g, ''),
    });
  }

  if (order.discordUserId) {
    const expTxt = order.exp === 0 ? 'Trọn đời ∞' : `Hạn ${new Date(order.exp * 1000).toISOString().slice(0, 10)}`;
    const planLabel = sanitizeWebhookText(order.planLabel || order.plan, 40);
    const paidAt = order.paidAt || Date.now();
    const siteUrl = getPublicSiteUrl(env);
    const keyBlock = order.licenseKey
      ? String(order.licenseKey).trim()
      : 'Tài khoản Discord này đã được cấp Pro tự động — chỉ cần mở app và đăng nhập!';

    // Card 1: Modmail-style green payment confirmation embed
    await sendDiscordDM(env, order.discordUserId, {
      embeds: [
        {
          title: '✅ Nạp tiền thành công',
          color: 0x22c55e,
          description: [
            `Đã nạp: **${amountStr}**`,
            `Gói: **${planLabel}**`,
            `Nội dung: \`${safeCode}\``,
            `Mã đơn: \`${safeCode}\``,
          ].join('\n'),
          footer: { text: formatVnDateTime(paidAt, ' ') },
        },
      ],
    });

    // Card 2: Modmail-style dark "Lịch Sử Mua Hàng" embed with full license key & buttons
    await sendDiscordDM(env, order.discordUserId, {
      embeds: [
        {
          title: 'Lịch Sử Mua Hàng',
          color: 0x2b2d31,
          description: [
            `📝 **${planLabel}** | \`${amountStr}\``,
            '',
            `\`\`\`text\n${keyBlock}\n\`\`\``,
            '',
            `💰 **Hiệu lực:** \`${sanitizeWebhookText(order.plan, 32)} · ${expTxt}\``,
            '🔐 Mở app **Discord Quest Helper** → **Đăng nhập (Google / Discord)** là tự lên Pro (khóa trên dùng dự phòng 1 lần).',
          ].join('\n'),
          footer: { text: `Thời gian: ${formatVnDateTime(paidAt, ' - ')}` },
        },
      ],
      components: [
        {
          type: 1,
          components: [
            { type: 2, style: 2, label: 'Đánh giá 5 ★', emoji: { name: '⭐' }, custom_id: `rate5:${safeCode}` },
            { type: 2, style: 5, label: 'Ticket hỗ trợ', emoji: { name: '📩' }, url: 'https://discord.com/channels/1557757431369703444/1584581427846971603' },
            { type: 2, style: 5, label: 'Mở Web', emoji: { name: '🌐' }, url: siteUrl },
          ],
        },
      ],
    });
  }

  if (order.email) {
    const expTxt = order.exp === 0 ? 'Trọn đời' : new Date(order.exp * 1000).toISOString().slice(0, 10);
    await sendResend(env, {
      to: order.email,
      subject: `Thanh toán thành công (${safeCode}) — In-Discord Quest Helper Pro`,
      text: [
        'Cảm ơn bạn đã nâng cấp In-Discord Quest Helper Pro!',
        '',
        `Mã đơn: ${safeCode}`,
        `Gói: ${order.plan} (Hạn: ${expTxt})`,
        '',
        'Cách dùng: Mở Discord Desktop hoặc Plugin Mobile -> bấm "Đăng nhập (Google / Discord)" -> Pro sẽ tự động kích hoạt, không cần nhập HWID hay key!',
        order.licenseKey ? `\n(Khóa dự phòng nếu cần: ${order.licenseKey})` : '',
      ].filter(Boolean).join('\n'),
    });
  }
}
