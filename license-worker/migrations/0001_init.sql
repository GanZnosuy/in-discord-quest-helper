-- Cloudflare D1 Schema for In-Discord Quest Helper Account-Based Pro
-- Apply via: npx wrangler d1 execute idqh-db --remote --file=./migrations/0001_init.sql

CREATE TABLE IF NOT EXISTS accounts (
  id TEXT PRIMARY KEY,
  display_name TEXT NOT NULL DEFAULT '',
  primary_email TEXT NOT NULL DEFAULT '',
  avatar_url TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS identities (
  provider TEXT NOT NULL,
  subject TEXT NOT NULL,
  account_id TEXT NOT NULL,
  email TEXT NOT NULL DEFAULT '',
  display_name TEXT NOT NULL DEFAULT '',
  avatar_url TEXT NOT NULL DEFAULT '',
  linked_at TEXT NOT NULL,
  PRIMARY KEY (provider, subject)
);
CREATE INDEX IF NOT EXISTS idx_identities_account ON identities(account_id);

CREATE TABLE IF NOT EXISTS entitlements (
  account_id TEXT PRIMARY KEY,
  plan TEXT NOT NULL DEFAULT 'FREE',
  exp INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS devices (
  account_id TEXT NOT NULL,
  hwid TEXT NOT NULL,
  platform TEXT NOT NULL,
  refresh_hash TEXT NOT NULL,
  last_seen TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (account_id, hwid)
);

CREATE TABLE IF NOT EXISTS device_swaps (
  account_id TEXT PRIMARY KEY,
  last_swap_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS device_codes (
  device_code TEXT PRIMARY KEY,
  user_code TEXT UNIQUE NOT NULL,
  hwid TEXT NOT NULL,
  platform TEXT NOT NULL,
  status TEXT NOT NULL,
  account_id TEXT NOT NULL DEFAULT '',
  account_json TEXT NOT NULL DEFAULT '',
  entitlement_json TEXT NOT NULL DEFAULT '',
  cert TEXT NOT NULL DEFAULT '',
  refresh_token TEXT NOT NULL DEFAULT '',
  expires_at INTEGER NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_device_codes_user ON device_codes(user_code);

CREATE TABLE IF NOT EXISTS orders (
  code TEXT PRIMARY KEY,
  account_id TEXT NOT NULL DEFAULT '',
  owner_uid TEXT NOT NULL DEFAULT '',
  owner_name TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '',
  hwid TEXT NOT NULL DEFAULT '',
  plan TEXT NOT NULL,
  plan_label TEXT NOT NULL DEFAULT '',
  days INTEGER NOT NULL DEFAULT 0,
  amount INTEGER NOT NULL,
  status TEXT NOT NULL,
  payment_mode TEXT NOT NULL DEFAULT 'zalopay_manual',
  buyer_note TEXT NOT NULL DEFAULT '',
  notified_at TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  paid_at TEXT NOT NULL DEFAULT '',
  paid_amount INTEGER NOT NULL DEFAULT 0,
  exp INTEGER NOT NULL DEFAULT 0,
  license_key TEXT NOT NULL DEFAULT '',
  tx_id TEXT NOT NULL DEFAULT '',
  underpaid_amount INTEGER NOT NULL DEFAULT 0,
  last_tx_id TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_orders_account ON orders(account_id);
CREATE INDEX IF NOT EXISTS idx_orders_owner_uid ON orders(owner_uid);

CREATE TABLE IF NOT EXISTS payments (
  raw_hash TEXT PRIMARY KEY,
  app TEXT NOT NULL DEFAULT '',
  amount INTEGER NOT NULL DEFAULT 0,
  order_code TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL,
  raw_preview TEXT NOT NULL DEFAULT '',
  received_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS redemptions (
  burn_id TEXT PRIMARY KEY,
  hwid TEXT NOT NULL DEFAULT '',
  plan TEXT NOT NULL DEFAULT '',
  account_id TEXT NOT NULL DEFAULT '',
  burned_by_uid TEXT NOT NULL DEFAULT '',
  burned_by_email TEXT NOT NULL DEFAULT '',
  burned_at TEXT NOT NULL
);
