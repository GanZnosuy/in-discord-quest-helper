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
    body { margin: 0; font-family: system-ui, sans-serif; background: #111218; color: #f2f3f5; display: flex; justify-content: center; padding: 32px 16px; }
    .card { max-width: 560px; width: 100%; background: #1a1c26; border: 1px solid #2a2d3d; border-radius: 16px; padding: 24px; }
    h1 { margin: 0 0 8px; font-size: 22px; }
    p { color: #9ea5b5; line-height: 1.5; }
    code { display: block; background: #0e0f14; border: 1px solid #2a2d3d; border-radius: 10px; padding: 12px; color: #a5b4fc; word-break: break-all; margin: 12px 0; }
    button { background: #5865f2; color: #fff; border: 0; border-radius: 10px; padding: 10px 16px; font-weight: 700; cursor: pointer; }
    small { color: #6d7485; display: block; margin-top: 16px; }
  </style>
</head>
<body>
  <div class="card">
    <h1>🎯 Discord Quest Helper (Mobile)</h1>
    <p>Dán link dưới đây vào <b>Revenge / Bunny / Kettu / Vendetta → Settings → Plugins → dấu (+)</b>:</p>
    <code id="url">https://ganznosuy.github.io/in-discord-quest-helper/mobile-plugin/</code>
    <button onclick="navigator.clipboard.writeText(document.getElementById('url').textContent).then(()=>this.textContent='Đã sao chép ✓')">Sao chép link plugin</button>
    <p style="margin-top:16px">Sau khi cài xong, mở phần <b>Settings của plugin</b> để dùng giao diện điều khiển hoặc gõ <code>/quests</code> trong chat.</p>
    <small>SHA-256: ${hash}</small>
  </div>
</body>
</html>
`;

await writeFile(path.join(PAGES_DIR, 'index.html'), landingHtml, 'utf8');
console.log(`Built mobile plugin (${Buffer.byteLength(rawCode, 'utf8')} bytes)`);
console.log(`SHA-256: ${hash}`);
