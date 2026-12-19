# In-Discord Quest Helper

Tích hợp giao diện **Auto Quest Helper** trực tiếp ngay trong **Discord Desktop** (không cần mở app rời, không cần paste code vào Console).

## Cài đặt nhanh (1 file duy nhất)

### Cách 1: Tải file cài đặt tự động (Khuyên dùng)
1. Tải file **[DiscordQuestHelper-Setup.bat](https://github.com/GanZnosuy/in-discord-quest-helper/releases/latest/download/DiscordQuestHelper-Setup.bat)**
2. Nhấp đúp chuột chạy file đó.
3. Script sẽ tự động:
   - Tải đầy đủ mã nguồn về `%LOCALAPPDATA%\Programs\InDiscordQuestHelper`
   - Sao lưu file gốc (`index.js.orig`) và tích hợp hook vào Discord (`Stable`, `PTB`, `Canary`)
   - Cài guard tự động vá lại khi Windows khởi động (tránh mất hook sau khi Discord tự update)
   - Khởi động lại Discord để dùng ngay

### Cách 2: Chạy 1 dòng PowerShell
```powershell
irm https://raw.githubusercontent.com/GanZnosuy/in-discord-quest-helper/main/install.ps1 | iex
```

## Sử dụng
- Mở Discord → bấm nút **Quest Helper** nổi trong giao diện hoặc nhấn phím tắt **`Ctrl + Shift + Q`**.
- Hỗ trợ tự động hoàn thành các loại nhiệm vụ:
  - `WATCH_VIDEO` / `WATCH_VIDEO_ON_MOBILE` (chạy song song tối đa 3 video)
  - `PLAY_ON_DESKTOP` (hỗ trợ chạy song song 1x hoặc 2x game)
  - `PLAY_ACTIVITY`
  - `STREAM_ON_DESKTOP`
- Có chế độ **Tự canh 24/7**, hiển thị số dư **Orbs**, tự nhận nhiệm vụ & nút **Nhận quà**.
- **Hot-reload**: chỉnh sửa `in_discord_quest_helper.js` tự nạp lại vào Discord mà không cần restart.

## Gỡ cài đặt
Chọn một trong hai cách:
- Chạy `%LOCALAPPDATA%\Programs\InDiscordQuestHelper\Uninstall.bat`
- Hoặc chạy `DiscordQuestHelper-Setup.bat /uninstall`
- Hoặc chạy PowerShell:
  ```powershell
  & ([scriptblock]::Create((irm https://raw.githubusercontent.com/GanZnosuy/in-discord-quest-helper/main/install.ps1))) -Uninstall
  ```

## Cài đặt trên Mobile (Revenge / Bunny / Kettu / Vendetta)

Dành cho **Discord Mod trên Android / iOS** (chạy trực tiếp ngay trong app Discord mobile):

1. Mở Discord mod → **Settings → Plugins → dấu (`+`)**.
2. Dán link plugin sau:
   ```text
   https://ganznosuy.github.io/in-discord-quest-helper/mobile-plugin/
   ```
3. Bật plugin **Discord Quest Helper**.
4. Mở **Settings của plugin** để dùng giao diện điều khiển (hoặc gõ **`/quests`** trong chat với tùy chọn `status` / `run` / `stop`).

### Hỗ trợ trên Mobile
- `WATCH_VIDEO` & `WATCH_VIDEO_ON_MOBILE` (tối đa 3 video song song)
- `PLAY_ACTIVITY`
- `PLAY_ON_DESKTOP` / `STREAM_ON_DESKTOP` (thử qua HTTP heartbeat fallback; tự bỏ qua và báo rõ nếu Discord yêu cầu client Desktop)
- **Tự canh 24/7** (tự quét mỗi 15 phút), hiển thị số dư **Orbs**, thông báo **Toast**, nút mở **Quest Home**.

Build lại bản mobile sau khi sửa code:
```bash
node mobile-plugin/build.mjs
node --test mobile-plugin/tests/test_mobile_plugin.mjs
```

## Kiểm thử (PC)
```bash
node --test tests/test_in_discord_quest_helper.mjs
```

## Cấu trúc repo
- `DiscordQuestHelper-Setup.bat` — File cài đặt 1-click cho người dùng Windows
- `install.ps1` — Script cài đặt / cập nhật / gỡ cài đặt từ xa (Windows)
- `discord_core_hook.js` — Hook Electron main process (nạp payload an toàn + hot-reload)
- `in_discord_quest_helper.js` — Giao diện và engine auto-quest chạy trong Discord Desktop
- `install_discord_hook.ps1` — Patch `discord_desktop_core/index.js` (hỗ trợ Stable/PTB/Canary)
- `uninstall_discord_hook.ps1` — Khôi phục `index.js` gốc và gỡ auto-repatch helper
- `mobile-plugin/` — Mã nguồn, script build & test plugin cho Revenge / Bunny / Kettu / Vendetta
- `docs/mobile-plugin/` — Bundle `manifest.json` & `index.js` host trực tiếp qua GitHub Pages
- `tests/test_in_discord_quest_helper.mjs` — Bộ test tự động (Node test runner)

## Lưu ý
- Chỉ hỗ trợ **Discord Desktop trên Windows** (Windows 10/11).
- Không gửi token hay dữ liệu cá nhân ra bên ngoài; toàn bộ thao tác chạy cục bộ trong Discord client.
- Tự động hóa nhiệm vụ có thể trái với Điều khoản dịch vụ (ToS) của Discord — hãy cân nhắc trước khi sử dụng.
