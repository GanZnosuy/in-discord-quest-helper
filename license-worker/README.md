# In-Discord Quest Helper — Automatic Payment & Ed25519 License Worker

Cloudflare Worker (Free tier — `0đ VPS`) handling:
- Dynamic **VietQR** order creation (`POST /order/create`)
- Auto-polling order status (`GET /order/status?code=IDQHxxxxxx`)
- **SePay** bank transfer webhook verification (`POST /webhook/sepay`) with idempotency & underpayment protection
- **Ed25519 HWID-bound** license signing matching `discord_core_hook.js` byte-for-byte
- Optional **Resend** buyer email & **Discord Admin Webhook** notification

## Deploy Steps

1. Install Wrangler CLI and log in:
   ```bash
   npm install -g wrangler
   wrangler login
   ```
2. Create KV namespace and update `id` in `wrangler.toml`:
   ```bash
   cd license-worker
   wrangler kv namespace create ORDERS
   ```
3. Set your real `BANK_CODE`, `BANK_ACCOUNT`, `BANK_OWNER` in `wrangler.toml`.
4. Upload secrets (never commit these files):
   ```bash
   # PowerShell: pipe your offline private key into Wrangler secret
   Get-Content "$env:LOCALAPPDATA\Programs\DiscordQuestHelper\.owner_keys\ed25519_private.pem" -Raw | wrangler secret put ED25519_PRIV_PKCS8_PEM
   wrangler secret put SEPAY_WEBHOOK_TOKEN
   wrangler secret put ADMIN_API_KEY
   # Optional:
   wrangler secret put RESEND_API_KEY
   wrangler secret put ADMIN_DISCORD_WEBHOOK
   ```
5. Deploy:
   ```bash
   wrangler deploy
   ```
6. Point SePay webhook to `https://<your-worker>.workers.dev/webhook/sepay` with auth header `Authorization: Apikey <SEPAY_WEBHOOK_TOKEN>`.
7. Set `PAYMENT_API_BASE` in `docs/index.html` to `https://<your-worker>.workers.dev` and push to `main`.

## Local Tests

```bash
node --test license-worker/tests/test_worker.mjs
```
