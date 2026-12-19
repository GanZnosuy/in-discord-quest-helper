# 🎯 In-Discord Quest Helper

Tích hợp giao diện **Auto Quest Helper** trực tiếp ngay bên trong **Discord** — dùng được trên cả **Windows (Desktop)** và **Mobile (Android / iOS qua Revenge, Bunny, Kettu, Vendetta)**.

Không cần mở app rời · Không cần paste code vào DevTools Console · Không gửi token hay dữ liệu cá nhân ra ngoài.

[![Latest Release](https://img.shields.io/github/v/release/GanZnosuy/in-discord-quest-helper?label=Release&color=5865f2)](https://github.com/GanZnosuy/in-discord-quest-helper/releases/latest)
[![Website](https://img.shields.io/badge/Website-Live%20Demo%20%26%20Pricing-5865f2)](https://ganznosuy.github.io/in-discord-quest-helper/)
[![Windows Installer](https://img.shields.io/badge/Windows-1--Click%20Setup-10b981?logo=windows)](https://github.com/GanZnosuy/in-discord-quest-helper/releases/latest/download/DiscordQuestHelper-Setup.bat)
[![Mobile Plugin](https://img.shields.io/badge/Mobile-Revenge%20%2F%20Bunny%20%2F%20Vendetta-a855f7)](https://ganznosuy.github.io/in-discord-quest-helper/mobile-plugin/)
[![License: Source-Available](https://img.shields.io/badge/License-Source--Available%20(Personal%20Use)-orange)](./LICENSE)

---

## Mục lục
- [So sánh tính năng PC vs Mobile](#so-sánh-tính-năng-pc-vs-mobile)
- [1. Cài đặt & Sử dụng trên Windows (PC)](#1-cài-đặt--sử-dụng-trên-windows-pc)
- [2. Cài đặt & Sử dụng trên Mobile (Android / iOS)](#2-cài-đặt--sử-dụng-trên-mobile-android--ios)
- [3. Phát triển & Kiểm thử](#3-phát-triển--kiểm-thử)
- [4. Cấu trúc repository](#4-cấu-trúc-repository)
- [5. Bảo mật & Lưu ý](#5-bảo-mật--lưu-ý)

---

## So sánh tính năng PC vs Mobile

| Tính năng | Windows (Discord Desktop) | Mobile (Revenge / Bunny / Kettu / Vendetta) |
|---|---|---|
| Cách tích hợp | Hook Electron `discord_desktop_core` | Plugin JS chạy trong React Native |
| Cài đặt | Tải 1 file `.bat` nhấp đúp | Dán 1 URL plugin trong Settings |
| Mở giao diện | Nút nổi **Quest Helper** / `Ctrl + Shift + Q` | **Settings → Plugins → Quest Helper** / lệnh `/quests` |
| `WATCH_VIDEO` / `WATCH_VIDEO_ON_MOBILE` | Hỗ trợ (tối đa 3 song song) | Hỗ trợ (tối đa 3 song song) |
| `PLAY_ACTIVITY` | Hỗ trợ | Hỗ trợ |
| `PLAY_ON_DESKTOP` | Hỗ trợ đầy đủ (giả lập game native, 1x/2x song song) | Thử HTTP heartbeat fallback |
| `STREAM_ON_DESKTOP` | Hỗ trợ đầy đủ | Thử HTTP heartbeat fallback (bỏ qua nếu cần Desktop) |
| `ACHIEVEMENT_IN_ACTIVITY` (`Mốc Activity`) | **Phiên bản Pro** — bật công tắc **Mốc Activity PRO** (OAuth2 tạm + relay cục bộ `127.0.0.1` → `discordsays.com` + tự thu hồi quyền) | Chưa hỗ trợ (cần Electron main-process relay) |
| `PLAY_ON_XBOX` | Không hỗ trợ (cần thiết bị/presence Xbox thật) | Không hỗ trợ |
| Tự canh 24/7 | Có | Có (tự quét mỗi 15 phút) |
| Số dư Orbs | Có | Có |
| Hot-reload khi sửa code | Có (tự nạp lại `in_discord_quest_helper.js`) | Bật/tắt hoặc cập nhật plugin |
| Tự giữ hook sau khi Discord update | Có (`InDiscordQuestHelper-AutoPatch.vbs`) | Tự cập nhật từ GitHub Pages |

---

## 1. Cài đặt & Sử dụng trên Windows (PC)

### Yêu cầu
- Windows 10 hoặc Windows 11 (đã có sẵn PowerShell 5.1, không cần cài thêm Node/Python).
- Đã cài **Discord Desktop** (`Stable`, `PTB` hoặc `Canary`).

### Cách 1: Tải 1 file cài đặt tự động (Khuyên dùng)
1. Tải file **[DiscordQuestHelper-Setup.bat](https://github.com/GanZnosuy/in-discord-quest-helper/releases/latest/download/DiscordQuestHelper-Setup.bat)**.
2. Nhấp đúp chuột vào file vừa tải để chạy.
   > Nếu Windows SmartScreen hiện cảnh báo *"Windows protected your PC"*: bấm **More info** → **Run anyway** (file là script văn bản thuần, bạn có thể mở bằng Notepad để kiểm tra trước khi chạy).
3. Chờ vài giây, installer sẽ tự động:
   - Tải đầy đủ file vào `%LOCALAPPDATA%\Programs\InDiscordQuestHelper`.
   - Sao lưu file gốc `index.js.orig` và vá toàn bộ Discord đã cài (`Stable`, `PTB`, `Canary`).
   - Cài helper chạy ngầm trong Startup (`InDiscordQuestHelper-AutoPatch.vbs`) để tự vá lại sau mỗi lần Discord tự update.
   - Tạo sẵn `Uninstall.bat` trong thư mục cài đặt.
   - Khởi động lại Discord để nạp giao diện ngay lập tức.

### Cách 2: Cài nhanh bằng 1 dòng PowerShell
Mở **PowerShell** và chạy:
```powershell
irm https://raw.githubusercontent.com/GanZnosuy/in-discord-quest-helper/main/install.ps1 | iex
```

Các tham số tùy chọn khi chạy `install.ps1`:
- `-NoRestart` — không tự khởi động lại Discord sau khi cài.
- `-NoStartupGuard` — không tạo helper tự vá lại trong thư mục Startup.
- `-Uninstall` — gỡ cài đặt và khôi phục Discord về nguyên bản.

### Cách sử dụng trên PC
1. Mở Discord Desktop → bấm nút nổi **Quest Helper** trên màn hình, hoặc nhấn **`Ctrl + Shift + Q`** để bật/tắt bảng điều khiển.
2. Giao diện gồm:
   - **Thanh trạng thái & Orbs**: hiển thị số dư `Orbs` và tiến độ nhiệm vụ đang chạy.
   - **Nút hành động chính**:
     - `Chạy tất cả`: tự nhận nhiệm vụ (enroll) và xếp hàng chạy toàn bộ quest được hỗ trợ.
     - `Dừng hết`: hủy ngay các tác vụ đang chạy và xóa giả lập game.
     - `Quét / Làm mới`: đồng bộ lại danh sách quest và Orbs từ Discord.
   - **Công tắc `Tự canh 24/7`**: tự động quét & cày nhiệm vụ mới liên tục (hỗ trợ tự chạy tiếp sau khi reload Discord).
   - **Số luồng game (`1x` / `2x`)**: chọn chạy 1 hoặc 2 nhiệm vụ game desktop cùng lúc.
   - **Các tab**:
     - `Cần làm`: nhiệm vụ chưa hoàn thành (có thể bấm chạy từng cái hoặc tất cả).
     - `Nhận quà`: nhiệm vụ đã xong, bấm **Nhận quà** để mở Discord Quest Home nhận thưởng.
     - `Đã xong`: lịch sử các nhiệm vụ đã nhận thưởng.
   - **Giả lập game thủ công**: tìm kiếm và bật/tắt trạng thái đang chơi game bất kỳ.

### Cập nhật trên PC
- Chạy lại `DiscordQuestHelper-Setup.bat` hoặc lệnh PowerShell ở Cách 2 — installer sẽ tự ghi đè bản mới nhất và vá lại Discord.

### Gỡ cài đặt trên PC
Chọn một trong 3 cách:
1. Chạy file: `%LOCALAPPDATA%\Programs\InDiscordQuestHelper\Uninstall.bat`
2. Hoặc chạy: `DiscordQuestHelper-Setup.bat /uninstall`
3. Hoặc chạy PowerShell:
   ```powershell
   & ([scriptblock]::Create((irm https://raw.githubusercontent.com/GanZnosuy/in-discord-quest-helper/main/install.ps1))) -Uninstall
   ```
Quá trình gỡ sẽ khôi phục toàn bộ `index.js.orig` (hoặc về code gốc `module.exports = require('./core.asar');`), xóa helper trong Startup, đặt cờ `.hook_disabled`, xóa thư mục cài đặt và khởi động lại Discord.

### Xử lý lỗi thường gặp (PC)
- **Mở Discord không thấy nút Quest Helper / bấm `Ctrl + Shift + Q` không hiện**:
  - Chạy lại `DiscordQuestHelper-Setup.bat` (Discord vừa update tạo thư mục `app-1.0.xxxx` mới).
  - Kiểm tra chắc chắn đã tắt hẳn Discord dưới khay hệ thống (System Tray) rồi mở lại.
- **Báo lỗi kết nối mạng khi tải từ GitHub**:
  - Kiểm tra mạng / VPN / Firewall có chặn `raw.githubusercontent.com` không.
- **PowerShell báo lỗi ExecutionPolicy**:
  - `DiscordQuestHelper-Setup.bat` đã tự thêm `-ExecutionPolicy Bypass`. Nếu chạy thủ công script cục bộ, thêm `-ExecutionPolicy Bypass` vào lệnh `powershell.exe`.
- **Không thấy Quest trên `DiscordPTB` hoặc `DiscordCanary`**:
  - Script đã tự quét cả 3 kênh `Discord`, `DiscordPTB`, `DiscordCanary` trong `%LOCALAPPDATA%`. Sau khi cài, hãy khởi động lại đúng bản Discord bạn đang dùng.

---

## 2. Cài đặt & Sử dụng trên Mobile (Android / iOS)

### Yêu cầu
- Đã cài một bản **Discord Mod trên mobile** hỗ trợ plugin hệ Vendetta: **Revenge**, **Bunny**, **Kettu** hoặc **Vendetta**.
  *(Discord gốc từ Play Store / App Store không hỗ trợ plugin trực tiếp.)*

### Hướng dẫn cài đặt
1. Mở app Discord mod trên điện thoại.
2. Vào **Settings → Plugins** → bấm biểu tượng dấu **`+`** (Add Plugin).
3. Dán chính xác URL sau:
   ```text
   https://ganznosuy.github.io/in-discord-quest-helper/mobile-plugin/
   ```
4. Bấm **Install** rồi gạt công tắc **bật** plugin **Discord Quest Helper**.
   - Trang copy nhanh 1 chạm: https://ganznosuy.github.io/in-discord-quest-helper/mobile-plugin/

### Cách sử dụng trên Mobile
#### Cách A: Giao diện cài đặt của plugin (Đầy đủ nhất)
Vào **Settings → Plugins → Discord Quest Helper → biểu tượng Settings (bánh răng)**.
- **Header**: hiển thị số dư `Orbs`, trạng thái hiện tại, nút **▶ Chạy tất cả** / **⏹ Dừng hết** / **↻ Quét**.
- **Tự canh 24/7**: tự động quét & cày nhiệm vụ mới mỗi 15 phút khi bật app.
- **Hiện thông báo (Toast)**: hiện thông báo ngắn mỗi khi hoàn thành nhiệm vụ.
- **3 tab**: `Cần làm` · `Nhận quà` · `Đã xong`.
- **Mỗi thẻ nhiệm vụ** có: nhãn loại quest (`VIDEO`, `VIDEO MOB`, `ACTIVITY`, `GAME API`, `STREAM`), phần thưởng, thanh tiến độ (`giây đã chạy / mục tiêu`), cảnh báo nếu bị bỏ qua, và nút **▶ Chạy** / **⏹ Dừng** / **🎁 Nhận quà**.
- **Mở trang Discord Quest Home ↗**: mở nhanh trang nhận thưởng ngay trong Discord.

#### Cách B: Lệnh chat `/quests`
Gõ trong bất kỳ kênh chat nào (chỉ mình bạn thấy thông báo / phản hồi cục bộ):

| Lệnh | Tác dụng |
|---|---|
| `/quests status` | Xem số quest cần làm, chờ nhận thưởng, đang chạy và số dư Orbs |
| `/quests run` | Bắt đầu tự nhận & chạy toàn bộ quest được hỗ trợ |
| `/quests stop` | Dừng toàn bộ tác vụ đang chạy |

### Giới hạn kỹ thuật trên Mobile
- `WATCH_VIDEO`, `WATCH_VIDEO_ON_MOBILE`, `PLAY_ACTIVITY`: hoạt động trực tiếp qua Discord REST API.
- `PLAY_ON_DESKTOP` & `STREAM_ON_DESKTOP`: Discord Mobile (React Native) không có tiến trình game Windows hay module stream desktop, nên plugin sẽ thử gửi HTTP heartbeat fallback. Nếu Discord server không cộng tiến độ, plugin sẽ tự bỏ qua và ghi rõ lý do trên thẻ quest (hãy hoàn thành những quest đó bằng bản Windows PC).

### Cập nhật & Gỡ plugin trên Mobile
- **Cập nhật**: trong **Settings → Plugins**, bấm giữ/chọn **Discord Quest Helper** → **Refetch / Update** (hoặc bật Auto-update của client mod).
- **Gỡ cài đặt**: tắt công tắc hoặc chọn **Delete / Remove** trong danh sách Plugins.

### Xử lý lỗi thường gặp (Mobile)
- **Báo *"Failed to fetch manifest"* hoặc không cài được**:
  - Đảm bảo URL có dấu `/` ở cuối: `https://ganznosuy.github.io/in-discord-quest-helper/mobile-plugin/`
  - Kiểm tra kết nối mạng (hoặc thử mở URL trên trình duyệt điện thoại để chắc chắn truy cập được).
- **Không thấy nhiệm vụ nào trong tab `Cần làm`**:
  - Bấm nút **↻ Quét**, hoặc mở trang **Quest Home** trong Discord một lần để server cấp danh sách quest mới.
- **Nhiệm vụ bị báo vàng *"Discord yêu cầu bản Desktop"***:
  - Đây là giới hạn phía server Discord đối với quest Desktop/Stream; dùng bản Windows PC ở mục 1 để chạy full.
- **Không thấy lệnh `/quests`**:
  - Một số bản fork Discord mod có thể thay đổi API `registerCommand`; bạn vẫn dùng bình thường toàn bộ chức năng trong **Settings của plugin**.

---

## 3. Phát triển & Kiểm thử

Yêu cầu: **Node.js 18+** (không cần `npm install` — 0 dependency ngoài).

### Chạy test bản Windows PC
```bash
node --test tests/test_in_discord_quest_helper.mjs
```

### Build & test bản Mobile (Revenge / Bunny / Kettu / Vendetta)
```bash
node mobile-plugin/build.mjs
node --test mobile-plugin/tests/test_mobile_plugin.mjs
```
Lệnh `build.mjs` sẽ tự:
- Kiểm tra & đóng gói `mobile-plugin/src/index.js` sang `mobile-plugin/dist/` và `docs/mobile-plugin/`.
- Tính lại mã **SHA-256** và cập nhật `manifest.json` + trang `docs/mobile-plugin/index.html`.
- Sau khi push `main`, GitHub Pages tự động deploy bản plugin mới.

---

## 4. Cấu trúc repository

```text
in-discord-quest-helper/
├── DiscordQuestHelper-Setup.bat       # File cài đặt 1-click cho Windows
├── install.ps1                        # Script cài đặt / cập nhật / gỡ từ xa (Windows)
├── install_discord_hook.ps1           # Patch discord_desktop_core/index.js (Stable/PTB/Canary)
├── uninstall_discord_hook.ps1         # Khôi phục index.js gốc & gỡ auto-repatch helper
├── discord_core_hook.js               # Hook Electron main process (nạp an toàn + hot-reload)
├── in_discord_quest_helper.js         # UI & engine auto-quest cho Discord Desktop
├── tests/
│   └── test_in_discord_quest_helper.mjs
├── mobile-plugin/
│   ├── src/index.js                   # Mã nguồn plugin Revenge / Bunny / Kettu / Vendetta
│   ├── manifest.template.json         # Template manifest cho plugin mobile
│   ├── build.mjs                      # Script build & tính SHA-256 (0 dependency)
│   └── tests/
│       └── test_mobile_plugin.mjs
└── docs/                              # GitHub Pages (trang tải & host plugin mobile)
    ├── index.html
    └── mobile-plugin/
        ├── index.html
        ├── index.js
        └── manifest.json
```

---

## 5. Mô hình Pro, Quảng cáo & Giấy phép

- **Website & công cụ ước tính doanh thu**: https://ganznosuy.github.io/in-discord-quest-helper/
- **Quảng cáo sạch & Google AdSense**: bản Free giới hạn **5 nhiệm vụ/ngày**, hiển thị 1 banner tĩnh ở footer và có tỉ lệ (`35%`, cooldown `120s`) tạm dừng ngắn giữa nhiệm vụ kèm nút mở trang [`docs/ad-break.html`](./docs/ad-break.html) (nơi gắn mã Google AdSense hợp lệ trên domain của bạn — *không nhúng trực tiếp AdSense vào `discord.com` vì bị CSP chặn và vi phạm ToS Google*). Cấu hình qua [`docs/ads.json`](./docs/ads.json).
- **Định hướng gói Pro**: đề xuất `29.000đ/tháng` · `69.000đ/3 tháng` · `149.000đ trọn đời` (quốc tế `$2/tháng` · `$9 trọn đời`) — **không giới hạn quest/ngày**, **tự động hoàn thành `ACHIEVEMENT_IN_ACTIVITY` (Mốc Activity)**, tắt 100% quảng cáo & ngắt quãng, Webhook Telegram/Discord, thống kê Orbs & hỗ trợ ưu tiên.
- **Giấy phép mới**: đã chuyển từ MIT sang **[GanZnosuy Source-Available License v1.0](./LICENSE)** (cho phép xem code kiểm chứng bảo mật và dùng cá nhân miễn phí; nghiêm cấm bán lại, phân phối lại bản sửa đổi, hoặc tắt quảng cáo/vượt khóa Pro khi chưa có sự đồng ý bằng văn bản).
- **Bảo mật & ToS**: toàn bộ request chạy cục bộ trong phiên Discord của bạn, không gửi token hay dữ liệu cá nhân ra ngoài. Tự động hóa nhiệm vụ có thể trái Điều khoản dịch vụ (ToS) của Discord — người dùng tự chịu trách nhiệm khi sử dụng.
