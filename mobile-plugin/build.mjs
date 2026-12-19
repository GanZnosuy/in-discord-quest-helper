import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const SRC_FILE = path.join(ROOT, 'src', 'index.js');
const MANIFEST_TPL = path.join(ROOT, 'manifest.template.json');
const DIST_DIR = path.join(ROOT, 'dist');
const PAGES_DIR = path.resolve(ROOT, '..', 'docs', 'mobile-plugin');

const rawCode = (await readFile(SRC_FILE, 'utf8')).trim().replace(/;+$/, '');
const manifest = JSON.parse(await readFile(MANIFEST_TPL, 'utf8'));

const hash = createHash('sha256').update(rawCode, 'utf8').digest('hex');
manifest.main = 'index.js';
manifest.hash = hash;

await mkdir(DIST_DIR, { recursive: true });
await mkdir(PAGES_DIR, { recursive: true });

await writeFile(path.join(DIST_DIR, 'index.js'), rawCode, 'utf8');
await writeFile(path.join(DIST_DIR, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');

await writeFile(path.join(PAGES_DIR, 'index.js'), rawCode, 'utf8');
await writeFile(path.join(PAGES_DIR, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');

const landingHtml = `<!doctype html>
<html lang="vi">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Discord Quest Helper — Mobile Plugin</title>
  <style>
    body { margin: 0; font-family: system-ui, -apple-system, sans-serif; background: #111218; color: #f2f3f5; display: flex; justify-content: center; padding: 28px 16px 48px; }
    .card { max-width: 600px; width: 100%; background: #1a1c26; border: 1px solid #2a2d3d; border-radius: 16px; padding: 24px; }
    h1 { margin: 0 0 8px; font-size: 22px; }
    h2 { margin: 18px 0 8px; font-size: 16px; }
    p, li { color: #9ea5b5; line-height: 1.55; font-size: 14px; }
    ol, ul { margin: 6px 0 12px; padding-left: 20px; }
    code { display: block; background: #0e0f14; border: 1px solid #2a2d3d; border-radius: 10px; padding: 12px; color: #a5b4fc; word-break: break-all; margin: 10px 0; font-size: 13px; }
    .inline { display: inline; padding: 2px 6px; margin: 0; border-radius: 6px; font-size: 12.5px; }
    .btns { display: flex; flex-wrap: wrap; gap: 8px; }
    button, a.btn { display: inline-block; background: #5865f2; color: #fff; text-decoration: none; border: 0; border-radius: 10px; padding: 10px 16px; font-weight: 700; font-size: 13.5px; cursor: pointer; }
    a.btn.ghost { background: #262938; border: 1px solid #2a2d3d; }
    table { width: 100%; border-collapse: collapse; margin-top: 6px; font-size: 13px; }
    th, td { text-align: left; padding: 7px 8px; border-bottom: 1px solid #2a2d3d; color: #9ea5b5; }
    th { color: #f2f3f5; }
    small { color: #6d7485; display: block; margin-top: 16px; word-break: break-all; }
  </style>
</head>
<body>
  <div class="card">
    <h1>🎯 Discord Quest Helper (Mobile)</h1>
    <p>Plugin dành cho <b>Revenge / Bunny / Kettu / Vendetta</b> (Android &amp; iOS). Không gửi token ra bên ngoài.</p>
    <h2>1. Cài đặt</h2>
    <ol>
      <li>Mở app Discord mod → <b>Settings → Plugins → dấu (+)</b>.</li>
      <li>Dán đúng URL dưới đây (giữ nguyên dấu <code class="inline">/</code> ở cuối):</li>
    </ol>
    <code id="url">https://ganznosuy.github.io/in-discord-quest-helper/mobile-plugin/</code>
    <div class="btns">
      <button onclick="navigator.clipboard.writeText(document.getElementById('url').textContent.trim()).then(()=>this.textContent='Đã sao chép ✓')">Sao chép link plugin</button>
      <a class="btn ghost" href="https://github.com/GanZnosuy/in-discord-quest-helper#readme">Hướng dẫn đầy đủ</a>
      <a class="btn ghost" href="../">Trang chính (PC + Mobile)</a>
    </div>
    <ol start="3">
      <li>Bật công tắc plugin <b>Discord Quest Helper</b>.</li>
      <li>Mở <b>Settings của plugin</b> để dùng giao diện điều khiển trực tiếp.</li>
    </ol>
    <h2>2. Lệnh chat</h2>
    <table>
      <tr><th>Lệnh</th><th>Tác dụng</th></tr>
      <tr><td><code class="inline">/quests status</code></td><td>Xem số quest cần làm, chờ nhận quà, đang chạy &amp; Orbs</td></tr>
      <tr><td><code class="inline">/quests run</code></td><td>Bắt đầu tự nhận &amp; chạy toàn bộ quest được hỗ trợ</td></tr>
      <tr><td><code class="inline">/quests stop</code></td><td>Dừng toàn bộ tác vụ đang chạy</td></tr>
    </table>
    <h2>3. Lưu ý</h2>
    <ul>
      <li><b>WATCH_VIDEO</b>, <b>WATCH_VIDEO_ON_MOBILE</b>, <b>PLAY_ACTIVITY</b>: chạy trực tiếp qua API.</li>
      <li><b>PLAY_ON_DESKTOP</b> &amp; <b>STREAM_ON_DESKTOP</b>: thử HTTP heartbeat fallback; tự bỏ qua và báo rõ nếu Discord yêu cầu client Windows PC.</li>
    </ul>
    <small>SHA-256: ${hash}</small>
  </div>
</body>
</html>
`;

await writeFile(path.join(PAGES_DIR, 'index.html'), landingHtml, 'utf8');
console.log(`Built mobile plugin (${Buffer.byteLength(rawCode, 'utf8')} bytes)`);
console.log(`SHA-256: ${hash}`);
