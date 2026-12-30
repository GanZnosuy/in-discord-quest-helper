# Thiết lập lại Server Discord — Khu kín cho 2 Bot & Duyệt đơn

Hướng dẫn từng bước để đưa **2 con bot hiện có** của bạn vào một **khu vực riêng tư** mà chỉ bạn và những người bạn cho phép mới nhìn thấy được (người thường không thấy kênh, không thấy lệnh, và không thấy bot trong danh sách thành viên ở các kênh công khai).

---

## Bước 1: Tạo Role riêng & sắp xếp thứ tự

1. Vào **Server Settings → Roles → Create Role**:
   - Tên: `🔒 Inner Circle`
   - Tắt hết quyền nguy hiểm (không bật `Administrator`).
   - Gán role này cho tài khoản của bạn và những người bạn tin tưởng.
2. **Kéo thứ tự Role**:
   - `Admin / Chủ server` *(trên cùng)*
   - `🔒 Inner Circle`
   - `Role Bot 1`, `Role Bot 2`
   - `@everyone` *(dưới cùng)*

---

## Bước 2: Gỡ quyền `Administrator` thừa của 2 bot

> [!IMPORTANT]
> Nếu bot vẫn giữ quyền **Administrator**, Discord luôn cho phép bot nhìn thấy mọi kênh dù bạn chặn ở quyền kênh.

1. Vào **Server Settings → Roles → [Role Bot 1] / [Role Bot 2]**.
2. **Tắt** `Administrator`.
3. Chỉ bật các quyền thực sự cần: `View Channels`, `Send Messages`, `Embed Links`, `Read Message History`, `Use External Emojis`.

---

## Bước 3: Tạo khu kín `🔒 KHU KÍN`

1. Chuột phải vùng trống danh sách kênh → **Create Category**:
   - Tên: `🔒 KHU KÍN`
   - Bật **Private Category** → chọn `🔒 Inner Circle`, `Role Bot 1`, `Role Bot 2`.
2. Mở **Edit Category → Permissions** và kiểm tra:
   - `@everyone`: ❌ **View Channel**
   - `🔒 Inner Circle`: ✅ View Channel, Send Messages, Use Application Commands, Read Message History
   - `Role Bot 1` & `Role Bot 2`: ✅ View Channel, Send Messages, Embed Links, Read Message History
3. Tạo 3 kênh bên trong (mặc định **Sync permissions** với category):
   - `#bot-điều-khiển` *(chạy lệnh bot)*
   - `#bot-log` *(nhật ký hệ thống)*
   - `#duyệt-đơn` *(thông báo đơn Pro kèm nút Duyệt / Từ chối)*

---

## Bước 4: Ẩn 2 bot khỏi khu công khai

1. Với **mỗi category công khai** (chung, thông báo, hỗ trợ...):
   - Chuột phải category → **Edit Category → Permissions**
   - Nhấn **+** thêm `Role Bot 1` và `Role Bot 2`
   - Đặt **❌ View Channel** cho cả 2 role bot.
   - Đảm bảo mọi kênh con trong category đó đã **Sync permissions**.
2. Khi đó, thành viên thường mở các kênh công khai sẽ **không nhìn thấy 2 bot** trong danh sách thành viên bên phải.

---

## Bước 5: Khóa Slash Commands của 2 bot

1. Vào **Server Settings → Integrations → [Bot 1]** (lặp lại cho **Bot 2**):
   - **Roles & Members**:
     - `@everyone`: ❌
     - `🔒 Inner Circle`: ✅
   - **Channels**:
     - `All Channels`: ❌
     - `#bot-điều-khiển`: ✅ (chỉ cho phép gọi lệnh trong kênh kín)

---

## Bước 6: Kiểm tra bằng góc nhìn người thường

1. **Server Settings → Roles → `@everyone` → View Server as Role**.
2. Xác nhận:
   - Không thấy category `🔒 KHU KÍN` và 3 kênh bên trong.
   - Ở mọi kênh công khai, không thấy 2 bot trong cột thành viên.
   - Gõ `/` không hiện lệnh của 2 bot.

---

## Bước 7: (Tùy chọn) Chạy script tự động khóa khu kín

Script chạy **cục bộ** trên máy bạn (không gửi token bot qua chat/GitHub). Mặc định ở chế độ **`--dry-run`** (chỉ in kế hoạch, không sửa server):

```powershell
$env:DISCORD_BOT_TOKEN = "<TOKEN_BOT_QUAN_LY>"
$env:DISCORD_GUILD_ID = "<ID_SERVER>"
$env:BOT_ROLE_IDS = "<ROLE_ID_BOT_1>,<ROLE_ID_BOT_2>"
$env:ALLOW_ROLE_NAME = "🔒 Inner Circle"

# Xem trước (an toàn, không đổi gì):
node tools/discord-lockdown.mjs

# Thực thi thật sau khi đã kiểm tra danh sách:
node tools/discord-lockdown.mjs --apply
```

*(Để lấy `GUILD_ID` / `ROLE_ID`: bật **Discord Settings → Advanced → Developer Mode**, chuột phải tên server / role → Copy ID.)*

---

## Bước 8: Nối nút Duyệt / Từ chối đơn Pro vào `#duyệt-đơn`

Trong **Discord Developer Portal** (`https://discord.com/developers/applications`):
1. Chọn Bot (hoặc tạo app mới `IDQH Admin`):
   - **General Information** → copy `PUBLIC KEY` và `APPLICATION ID` (`DISCORD_CLIENT_ID`).
   - **OAuth2 → Redirects** → thêm:
     `https://idqh-license-worker.vuongvanan1904.workers.dev/auth/discord/callback`
   - **Interactions Endpoint URL** → điền:
     `https://idqh-license-worker.vuongvanan1904.workers.dev/discord/interactions`
2. Điền vào `license-worker/wrangler.toml`:
   - `DISCORD_CLIENT_ID`, `DISCORD_PUBLIC_KEY`, `ADMIN_CHANNEL_ID` (ID kênh `#duyệt-đơn`), `ADMIN_DISCORD_USER_IDS` (ID tài khoản Discord của bạn, cách nhau bằng dấu phẩy).
3. Đẩy 2 secret lên Cloudflare (không ghi vào repo):
   ```powershell
   npx --yes wrangler secret put DISCORD_CLIENT_SECRET --name idqh-license-worker
   npx --yes wrangler secret put DISCORD_BOT_TOKEN --name idqh-license-worker
   ```
4. Chạy lại `.\license-worker\deploy.ps1` → xong! Mỗi đơn chờ duyệt sẽ hiện thẳng trong `#duyệt-đơn` kèm 2 nút **✅ Duyệt & Cấp Pro** / **❌ Từ chối**.
