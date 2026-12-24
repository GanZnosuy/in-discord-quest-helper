#!/usr/bin/env node
/**
 * Posts the clickable 4-plan Pro shop panel into #mua-pro-chi-tu-10k (1584581427846971603).
 * Anyone in the server can click buttons to order, check orders, or check Pro status!
 *
 *   $env:DISCORD_BOT_TOKEN = "<BOT_TOKEN>"
 *   node tools/post-shop-message.mjs
 */
const CHANNEL_ID = process.env.SHOP_CHANNEL_ID || '1584581427846971603';
const TOKEN = String(process.env.DISCORD_BOT_TOKEN || '').trim();

if (!TOKEN) {
  console.error('Missing DISCORD_BOT_TOKEN env var.');
  process.exit(1);
}

const payload = {
  allowed_mentions: { parse: [] },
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
        '• Không giới hạn quest/ngày & tắt 100% quảng cáo',
        '• Tự động Mốc Activity (700 Orbs) & lá chắn chống "Bạn bận rộn quá!"',
        '• Tự động gắn vào **tài khoản Discord của bạn** (1 PC + 1 Mobile, không cần nhập HWID)',
        '',
        '⚠️ **Mở "Cho phép tin nhắn trực tiếp từ thành viên máy chủ"** để bot gửi QR & biên lai thẳng vào DM.',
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
        { type: 2, style: 5, label: 'Web tải app & đăng nhập', url: 'https://ganznosuy.github.io/in-discord-quest-helper/' },
      ],
    },
  ],
};

const res = await fetch(`https://discord.com/api/v10/channels/${CHANNEL_ID}/messages`, {
  method: 'POST',
  headers: {
    Authorization: `Bot ${TOKEN}`,
    'Content-Type': 'application/json',
  },
  body: JSON.stringify(payload),
});

const text = await res.text();
if (!res.ok) {
  console.error(`Failed (${res.status}): ${text}`);
  process.exit(1);
}
const msg = JSON.parse(text);
console.log(`Posted interactive 4-plan shop panel to #mua-pro-chi-tu-10k (${CHANNEL_ID}), message ID: ${msg.id}`);
