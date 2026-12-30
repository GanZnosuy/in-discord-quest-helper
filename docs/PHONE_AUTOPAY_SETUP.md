# Hướng dẫn tự động xác nhận tiền qua điện thoại Android (0đ)

Khi khách chuyển khoản qua **ZaloPay / ngân hàng** và ghi đúng **mã đơn** (ví dụ `IDQH482910`), điện thoại Android của bạn tự đọc thông báo nhận tiền và gửi thẳng về Cloudflare Worker để **tự động cấp Pro cho tài khoản khách** trong vài giây.

> [!NOTE]
> Chỉ hỗ trợ **Android** (iOS/iPhone không cho ứng dụng đọc thông báo của app khác).

---

## Bước 1: Tạo mã bí mật cho webhook trên Cloudflare Worker

Chạy trong PowerShell (mã bí mật không bao giờ ghi vào GitHub):

```powershell
# Tự sinh chuỗi ngẫu nhiên 32 byte rồi đẩy thẳng lên Cloudflare Secret
$b = New-Object byte[] 32
[System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b)
$tok = -join ($b | ForEach-Object { $_.ToString('x2') })
Set-Clipboard $tok
$tok | npx --yes wrangler secret put PHONE_WEBHOOK_TOKEN --name idqh-license-worker
```
*(Chuỗi bí mật đã nằm trong clipboard của bạn để dán sang bước 3 — dán xong nhớ xóa clipboard.)*

---

## Bước 2: Cài SmsForwarder (mã nguồn mở) trên Android

1. Tải bản chính thức mới nhất từ GitHub Releases: `pppscn/SmsForwarder` (APK).
2. Cấp đủ 2 quyền:
   - **Notification Access** (Quyền truy cập thông báo) → bật cho `SmsForwarder`.
   - **Tắt tối ưu pin (Battery Optimization → Unrestricted / Không hạn chế)** và **khóa app trong Recent Apps** (Samsung / Xiaomi / Oppo đặc biệt cần bật *Autostart*).

---

## Bước 3: Thêm kênh Webhook trong SmsForwarder

1. Mở `SmsForwarder` → **Senders** → **Add (+) → Webhook**:
   - **Name**: `IDQH AutoPay`
   - **Webhook Server**:
     ```text
     https://idqh-license-worker.vuongvanan1904.workers.dev/webhook/phone-notify
     ```
   - **Request Method**: `POST`
   - **Custom Headers**:
     ```text
     Content-Type: application/json
     X-IDQH-Phone-Token: <DÁN_CHUỖI_BÍ_MẬT_BƯỚC_1>
     ```
   - **JSON Payload (Body)**:
     ```json
     {
       "app": "[app]",
       "title": "[title]",
       "text": "[msg]",
       "timestamp": "[timestamp]"
     }
     ```
2. Bấm **Test** → kiểm tra trả về HTTP `200`.

---

## Bước 4: Lọc chỉ chuyển tiếp thông báo nhận tiền ZaloPay / Ngân hàng

1. Vào **Rules** → **Add (+) → App Notifications**:
   - **Sender**: `IDQH AutoPay`
   - **App Package** (chọn các app bạn nhận tiền):
     - ZaloPay: `vn.com.vng.zalopay`
     - *(Tùy chọn)* Ngân hàng của bạn (MB, Vietcombank, BIDV, Techcombank, Momo...)
   - **Match Mode**: Regex / Keywords chứa `nhận` hoặc `+` hoặc `IDQH`.
2. Lưu & bật rule.

---

## Bước 5: Chụp mẫu & kiểm thử

1. Tự chuyển thử `1.000đ` hoặc tạo 1 đơn test trên web rồi gửi JSON mẫu về `/webhook/phone-notify`.
2. Nếu thông báo ZaloPay **không kèm nội dung lời nhắn**, Worker sẽ tự báo về kênh `#duyệt-đơn` trên Discord (mục `Nhận tiền KHÔNG khớp mã đơn`) kèm số tiền & nội dung để bạn bấm nút **Duyệt** trong 1 giây.

## Xử lý sự cố thường gặp
- **Báo `401 Unauthorized`**: `X-IDQH-Phone-Token` trên app không khớp secret `PHONE_WEBHOOK_TOKEN` trên Worker.
- **Không thấy chuyển tiếp khi khóa màn hình**: bật lại *Autostart*, tắt *Battery Saver / Sleeping Apps* cho SmsForwarder.
- **Trùng thông báo**: Worker tự loại bỏ trùng lặp trong cửa sổ 10 phút (`duplicate: true`) nên khách không bao giờ được cộng 2 lần.
