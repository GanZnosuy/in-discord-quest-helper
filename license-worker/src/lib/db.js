/**
 * Dual-mode storage repository for idqh-license-worker:
 * - Uses Cloudflare D1 (`env.DB`) when bound (strongly consistent SQL)
 * - Seamlessly falls back to Cloudflare KV (`env.ORDERS`) when `env.DB` is absent
 */
import { randomHex } from './crypto.js';

function nowSec() {
  return Math.floor(Date.now() / 1000);
}

function nowIso() {
  return new Date().toISOString();
}

function normalizeEntitlement(ent) {
  if (!ent) return { active: false, plan: 'FREE', exp: 0 };
  const exp = Number(ent.exp || 0);
  const plan = String(ent.plan || 'FREE');
  const active = plan !== 'FREE' && (exp === 0 || exp > nowSec());
  return { active, plan: active ? plan : 'FREE', exp: active ? exp : 0 };
}

function computeGrantedEntitlement(current, plan, days) {
  const curExp = Number((current && current.exp) || 0);
  const curPlan = String((current && current.plan) || 'FREE');
  // Never downgrade an existing lifetime plan
  if (curPlan !== 'FREE' && curExp === 0) {
    return { plan: curPlan, exp: 0 };
  }
  const d = Number(days || 0);
  if (d === 0) {
    return { plan: String(plan || 'PRO_LIFETIME'), exp: 0 };
  }
  const base = Math.max(nowSec(), curExp);
  return { plan: String(plan || `PRO_${d}D`), exp: base + Math.round(d * 86400) };
}

function computeSyncedEntitlement(current, plan, exp) {
  const curExp = Number((current && current.exp) || 0);
  const curPlan = String((current && current.plan) || 'FREE');
  // Never downgrade an existing lifetime plan
  if (curPlan !== 'FREE' && curExp === 0) {
    return { plan: curPlan, exp: 0 };
  }
  const inExp = Number(exp || 0);
  if (inExp === 0) {
    return { plan: String(plan || 'PRO_LIFETIME'), exp: 0 };
  }
  const nextExp = Math.max(curExp, inExp);
  if (nextExp <= nowSec()) {
    return current ? { plan: curPlan, exp: curExp } : { plan: 'FREE', exp: 0 };
  }
  const nextPlan = nextExp > curExp || curPlan === 'FREE' ? String(plan || 'PRO') : curPlan;
  return { plan: nextPlan, exp: nextExp };
}

function createKvStore(kv) {
  async function getJson(k) {
    const raw = await kv.get(k);
    if (!raw) return null;
    try { return JSON.parse(raw); } catch (_) { return null; }
  }
  async function putJson(k, val, opts) {
    await kv.put(k, JSON.stringify(val), opts);
  }

  return {
    mode: 'kv',
    async findIdentity(provider, subject) {
      return getJson(`ident:${provider}:${subject}`);
    },
    async getAccount(accountId) {
      return getJson(`acc:${accountId}`);
    },
    async listIdentities(accountId) {
      const idx = (await getJson(`accIdents:${accountId}`)) || [];
      const out = [];
      for (const ref of idx) {
        const it = await getJson(`ident:${ref}`);
        if (it) out.push(it);
      }
      return out;
    },
    async createOrUpdateAccountForIdentity({ provider, subject, email = '', name = '', picture = '' }) {
      const ts = nowIso();
      const identKey = `ident:${provider}:${subject}`;
      const existing = await getJson(identKey);
      if (existing && existing.accountId) {
        const updatedIdent = {
          ...existing,
          email: email || existing.email || '',
          displayName: name || existing.displayName || '',
          avatarUrl: picture || existing.avatarUrl || '',
        };
        await putJson(identKey, updatedIdent);
        let acc = await getJson(`acc:${existing.accountId}`);
        if (!acc) {
          acc = { id: existing.accountId, displayName: name || email, primaryEmail: email, avatarUrl: picture, createdAt: ts, updatedAt: ts };
        } else {
          acc = {
            ...acc,
            displayName: name || acc.displayName || '',
            primaryEmail: acc.primaryEmail || email || '',
            avatarUrl: picture || acc.avatarUrl || '',
            updatedAt: ts,
          };
        }
        await putJson(`acc:${acc.id}`, acc);
        if (acc.primaryEmail) {
          await kv.put(`email:${String(acc.primaryEmail).toLowerCase()}`, acc.id);
        }
        return { account: acc, identity: updatedIdent, created: false };
      }

      const accountId = `acct_${randomHex(10)}`;
      const account = {
        id: accountId,
        displayName: name || email || provider,
        primaryEmail: email || '',
        avatarUrl: picture || '',
        createdAt: ts,
        updatedAt: ts,
      };
      const identity = {
        provider,
        subject,
        accountId,
        email: email || '',
        displayName: name || '',
        avatarUrl: picture || '',
        linkedAt: ts,
      };
      await putJson(`acc:${accountId}`, account);
      await putJson(identKey, identity);
      await putJson(`accIdents:${accountId}`, [`${provider}:${subject}`]);
      if (email) {
        await kv.put(`email:${String(email).toLowerCase()}`, accountId);
      }
      return { account, identity, created: true };
    },
    async findAccountByEmail(email) {
      const clean = String(email || '').trim().toLowerCase();
      if (!clean) return null;
      const accountId = await kv.get(`email:${clean}`);
      if (!accountId) return null;
      return getJson(`acc:${accountId}`);
    },
    async linkIdentityToAccount(accountId, { provider, subject, email = '', name = '', picture = '' }) {
      const identKey = `ident:${provider}:${subject}`;
      const existing = await getJson(identKey);
      if (existing && existing.accountId && existing.accountId !== accountId) {
        return { ok: false, conflict: true, error: 'Tài khoản này đã được liên kết với một hồ sơ khác.' };
      }
      const acc = await getJson(`acc:${accountId}`);
      if (!acc) return { ok: false, error: 'Không tìm thấy tài khoản gốc.' };
      const identity = {
        provider,
        subject,
        accountId,
        email: email || '',
        displayName: name || '',
        avatarUrl: picture || '',
        linkedAt: existing ? existing.linkedAt : nowIso(),
      };
      await putJson(identKey, identity);
      const refs = (await getJson(`accIdents:${accountId}`)) || [];
      if (!refs.includes(`${provider}:${subject}`)) {
        refs.push(`${provider}:${subject}`);
        await putJson(`accIdents:${accountId}`, refs);
      }
      if (!acc.avatarUrl && picture) {
        acc.avatarUrl = picture;
        acc.updatedAt = nowIso();
        await putJson(`acc:${accountId}`, acc);
      }
      if (email) {
        await kv.put(`email:${String(email).toLowerCase()}`, accountId);
      }
      return { ok: true, identity, account: acc };
    },
    async getEntitlement(accountId) {
      return normalizeEntitlement(await getJson(`ent:${accountId}`));
    },
    async grantEntitlement(accountId, plan, days) {
      const cur = await getJson(`ent:${accountId}`);
      const next = computeGrantedEntitlement(cur, plan, days);
      const rec = { accountId, plan: next.plan, exp: next.exp, updatedAt: nowIso() };
      await putJson(`ent:${accountId}`, rec);
      return normalizeEntitlement(rec);
    },
    async syncEntitlementFromLicense(accountId, plan, exp) {
      const cur = await getJson(`ent:${accountId}`);
      const next = computeSyncedEntitlement(cur, plan, exp);
      const rec = { accountId, plan: next.plan, exp: next.exp, updatedAt: nowIso() };
      await putJson(`ent:${accountId}`, rec);
      return normalizeEntitlement(rec);
    },
    async listDevices(accountId) {
      return (await getJson(`devs:${accountId}`)) || [];
    },
    async getDevice(accountId, hwid) {
      const list = (await getJson(`devs:${accountId}`)) || [];
      return list.find((d) => d.hwid === hwid) || null;
    },
    async getDeviceByHwid(hwid) {
      const ref = await getJson(`devhwid:${hwid}`);
      if (!ref || !ref.accountId) return null;
      return this.getDevice(ref.accountId, hwid);
    },
    async upsertDevice(accountId, { hwid, platform, refreshHash }) {
      const ts = nowIso();
      const list = (await getJson(`devs:${accountId}`)) || [];
      const idx = list.findIndex((d) => d.hwid === hwid);
      const rec = {
        accountId,
        hwid,
        platform,
        refreshHash,
        lastSeen: ts,
        createdAt: idx >= 0 ? list[idx].createdAt : ts,
      };
      if (idx >= 0) list[idx] = rec;
      else list.push(rec);
      await putJson(`devs:${accountId}`, list);
      await putJson(`devhwid:${hwid}`, { accountId, hwid });
      return rec;
    },
    async removeDevice(accountId, hwid) {
      const list = (await getJson(`devs:${accountId}`)) || [];
      const next = list.filter((d) => d.hwid !== hwid);
      await putJson(`devs:${accountId}`, next);
      const ref = await getJson(`devhwid:${hwid}`);
      if (ref && ref.accountId === accountId) {
        await kv.delete(`devhwid:${hwid}`);
      }
      return list.length !== next.length;
    },
    async getLastDeviceSwap(accountId) {
      const rec = await getJson(`devswap:${accountId}`);
      return rec ? rec.lastSwapAt : null;
    },
    async recordDeviceSwap(accountId) {
      const ts = nowIso();
      await putJson(`devswap:${accountId}`, { lastSwapAt: ts });
      return ts;
    },
    async saveDeviceCode(rec, ttlSec = 600) {
      await putJson(`devcode:${rec.deviceCode}`, rec, { expirationTtl: ttlSec });
      await putJson(`usercode:${rec.userCode}`, { deviceCode: rec.deviceCode }, { expirationTtl: ttlSec });
    },
    async getDeviceCodeByDevice(deviceCode) {
      return getJson(`devcode:${deviceCode}`);
    },
    async getDeviceCodeByUser(userCode) {
      const map = await getJson(`usercode:${userCode}`);
      if (!map || !map.deviceCode) return null;
      return getJson(`devcode:${map.deviceCode}`);
    },
    async saveOrder(order, ttlSec) {
      await putJson(`order:${order.code}`, order, ttlSec ? { expirationTtl: ttlSec } : undefined);
    },
    async getOrder(code) {
      return getJson(`order:${code}`);
    },
    async recordUserOrderIndex(ownerKey, code) {
      if (!ownerKey || !code) return;
      const list = (await getJson(`userOrders:${ownerKey}`)) || [];
      const next = [code, ...(Array.isArray(list) ? list : []).filter((c) => c !== code)].slice(0, 50);
      await putJson(`userOrders:${ownerKey}`, next);
    },
    async listOrdersByOwner(ownerKey) {
      if (!ownerKey) return [];
      const codes = (await getJson(`userOrders:${ownerKey}`)) || [];
      const out = [];
      for (const code of codes) {
        const o = await getJson(`order:${code}`);
        if (o) out.push(o);
      }
      return out;
    },
    async isPaymentRecorded(rawHash) {
      return Boolean(await kv.get(`pay:${rawHash}`));
    },
    async recordPayment(payment) {
      await putJson(`pay:${payment.rawHash}`, payment);
    },
    async isJtiBurned(burnId) {
      return Boolean(await kv.get(`redeem:${burnId}`));
    },
    async burnJti(burnId, meta) {
      await putJson(`redeem:${burnId}`, meta);
    },
    async tryBurnJti(burnId, meta) {
      if (await kv.get(`redeem:${burnId}`)) return { burned: false, duplicate: true };
      await putJson(`redeem:${burnId}`, meta);
      return { burned: true, duplicate: false };
    },
  };
}

function createD1Store(db) {
  const kvFallbackOrderIdx = async (ownerKey) => {
    const { results } = await db
      .prepare('SELECT * FROM orders WHERE account_id = ? OR owner_uid = ? ORDER BY created_at DESC LIMIT 50')
      .bind(ownerKey, ownerKey)
      .all();
    return (results || []).map(rowToOrder);
  };

  function rowToOrder(r) {
    if (!r) return null;
    return {
      code: r.code,
      accountId: r.account_id || '',
      ownerUid: r.owner_uid || '',
      ownerName: r.owner_name || '',
      email: r.email || '',
      hwid: r.hwid || '',
      plan: r.plan,
      planLabel: r.plan_label || '',
      days: Number(r.days || 0),
      amount: Number(r.amount || 0),
      status: r.status,
      paymentMode: r.payment_mode || 'zalopay_manual',
      buyerNote: r.buyer_note || '',
      notifiedAt: r.notified_at || '',
      createdAt: r.created_at,
      paidAt: r.paid_at || null,
      paidAmount: Number(r.paid_amount || 0),
      exp: Number(r.exp || 0),
      licenseKey: r.license_key || '',
      txId: r.tx_id || '',
      underpaidAmount: Number(r.underpaid_amount || 0),
      lastTxId: r.last_tx_id || '',
    };
  }

  return {
    mode: 'd1',
    async findIdentity(provider, subject) {
      const r = await db.prepare('SELECT * FROM identities WHERE provider = ? AND subject = ?').bind(provider, subject).first();
      if (!r) return null;
      return {
        provider: r.provider,
        subject: r.subject,
        accountId: r.account_id,
        email: r.email,
        displayName: r.display_name,
        avatarUrl: r.avatar_url,
        linkedAt: r.linked_at,
      };
    },
    async getAccount(accountId) {
      const r = await db.prepare('SELECT * FROM accounts WHERE id = ?').bind(accountId).first();
      if (!r) return null;
      return {
        id: r.id,
        displayName: r.display_name,
        primaryEmail: r.primary_email,
        avatarUrl: r.avatar_url,
        createdAt: r.created_at,
        updatedAt: r.updated_at,
      };
    },
    async findAccountByEmail(email) {
      const clean = String(email || '').trim().toLowerCase();
      if (!clean) return null;
      const r = await db.prepare('SELECT * FROM accounts WHERE LOWER(primary_email) = ? LIMIT 1').bind(clean).first();
      if (r) {
        return {
          id: r.id,
          displayName: r.display_name,
          primaryEmail: r.primary_email,
          avatarUrl: r.avatar_url,
          createdAt: r.created_at,
          updatedAt: r.updated_at,
        };
      }
      const idr = await db.prepare('SELECT account_id FROM identities WHERE LOWER(email) = ? LIMIT 1').bind(clean).first();
      return idr ? this.getAccount(idr.account_id) : null;
    },
    async listIdentities(accountId) {
      const { results } = await db.prepare('SELECT * FROM identities WHERE account_id = ?').bind(accountId).all();
      return (results || []).map((r) => ({
        provider: r.provider,
        subject: r.subject,
        accountId: r.account_id,
        email: r.email,
        displayName: r.display_name,
        avatarUrl: r.avatar_url,
        linkedAt: r.linked_at,
      }));
    },
    async createOrUpdateAccountForIdentity({ provider, subject, email = '', name = '', picture = '' }) {
      const ts = nowIso();
      const existing = await this.findIdentity(provider, subject);
      if (existing) {
        await db.prepare('UPDATE identities SET email = ?, display_name = ?, avatar_url = ? WHERE provider = ? AND subject = ?')
          .bind(email || existing.email, name || existing.displayName, picture || existing.avatarUrl, provider, subject)
          .run();
        const acc = await this.getAccount(existing.accountId);
        const nextName = name || (acc && acc.displayName) || email;
        const nextEmail = (acc && acc.primaryEmail) || email;
        const nextPic = picture || (acc && acc.avatarUrl) || '';
        await db.prepare('UPDATE accounts SET display_name = ?, primary_email = ?, avatar_url = ?, updated_at = ? WHERE id = ?')
          .bind(nextName, nextEmail, nextPic, ts, existing.accountId)
          .run();
        return {
          account: { id: existing.accountId, displayName: nextName, primaryEmail: nextEmail, avatarUrl: nextPic, createdAt: (acc && acc.createdAt) || ts, updatedAt: ts },
          identity: { ...existing, email: email || existing.email, displayName: name || existing.displayName, avatarUrl: picture || existing.avatarUrl },
          created: false,
        };
      }
      const accountId = `acct_${randomHex(10)}`;
      const account = { id: accountId, displayName: name || email || provider, primaryEmail: email, avatarUrl: picture, createdAt: ts, updatedAt: ts };
      const identity = { provider, subject, accountId, email, displayName: name, avatarUrl: picture, linkedAt: ts };
      await db.batch([
        db.prepare('INSERT INTO accounts (id, display_name, primary_email, avatar_url, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
          .bind(account.id, account.displayName, account.primaryEmail, account.avatarUrl, ts, ts),
        db.prepare('INSERT INTO identities (provider, subject, account_id, email, display_name, avatar_url, linked_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
          .bind(provider, subject, accountId, email, name, picture, ts),
      ]);
      return { account, identity, created: true };
    },
    async linkIdentityToAccount(accountId, { provider, subject, email = '', name = '', picture = '' }) {
      const existing = await this.findIdentity(provider, subject);
      if (existing && existing.accountId !== accountId) {
        return { ok: false, conflict: true, error: 'Tài khoản này đã được liên kết với một hồ sơ khác.' };
      }
      const acc = await this.getAccount(accountId);
      if (!acc) return { ok: false, error: 'Không tìm thấy tài khoản gốc.' };
      const ts = nowIso();
      if (existing) {
        await db.prepare('UPDATE identities SET email = ?, display_name = ?, avatar_url = ? WHERE provider = ? AND subject = ?')
          .bind(email || existing.email, name || existing.displayName, picture || existing.avatarUrl, provider, subject).run();
      } else {
        await db.prepare('INSERT INTO identities (provider, subject, account_id, email, display_name, avatar_url, linked_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
          .bind(provider, subject, accountId, email, name, picture, ts).run();
      }
      if (!acc.avatarUrl && picture) {
        await db.prepare('UPDATE accounts SET avatar_url = ?, updated_at = ? WHERE id = ?').bind(picture, ts, accountId).run();
        acc.avatarUrl = picture;
      }
      return { ok: true, account: acc, identity: { provider, subject, accountId, email, displayName: name, avatarUrl: picture, linkedAt: existing ? existing.linkedAt : ts } };
    },
    async getEntitlement(accountId) {
      const r = await db.prepare('SELECT plan, exp FROM entitlements WHERE account_id = ?').bind(accountId).first();
      return normalizeEntitlement(r);
    },
    async grantEntitlement(accountId, plan, days) {
      const cur = await db.prepare('SELECT plan, exp FROM entitlements WHERE account_id = ?').bind(accountId).first();
      const next = computeGrantedEntitlement(cur, plan, days);
      await db.prepare(
        'INSERT INTO entitlements (account_id, plan, exp, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(account_id) DO UPDATE SET plan = excluded.plan, exp = excluded.exp, updated_at = excluded.updated_at'
      ).bind(accountId, next.plan, next.exp, nowIso()).run();
      return normalizeEntitlement(next);
    },
    async syncEntitlementFromLicense(accountId, plan, exp) {
      const cur = await db.prepare('SELECT plan, exp FROM entitlements WHERE account_id = ?').bind(accountId).first();
      const next = computeSyncedEntitlement(cur, plan, exp);
      await db.prepare(
        'INSERT INTO entitlements (account_id, plan, exp, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(account_id) DO UPDATE SET plan = excluded.plan, exp = excluded.exp, updated_at = excluded.updated_at'
      ).bind(accountId, next.plan, next.exp, nowIso()).run();
      return normalizeEntitlement(next);
    },
    async listDevices(accountId) {
      const { results } = await db.prepare('SELECT * FROM devices WHERE account_id = ? ORDER BY created_at DESC').bind(accountId).all();
      return (results || []).map((r) => ({ accountId: r.account_id, hwid: r.hwid, platform: r.platform, refreshHash: r.refresh_hash, lastSeen: r.last_seen, createdAt: r.created_at }));
    },
    async getDevice(accountId, hwid) {
      const r = await db.prepare('SELECT * FROM devices WHERE account_id = ? AND hwid = ?').bind(accountId, hwid).first();
      if (!r) return null;
      return { accountId: r.account_id, hwid: r.hwid, platform: r.platform, refreshHash: r.refresh_hash, lastSeen: r.last_seen, createdAt: r.created_at };
    },
    async getDeviceByHwid(hwid) {
      const r = await db.prepare('SELECT * FROM devices WHERE hwid = ? ORDER BY last_seen DESC LIMIT 1').bind(hwid).first();
      if (!r) return null;
      return { accountId: r.account_id, hwid: r.hwid, platform: r.platform, refreshHash: r.refresh_hash, lastSeen: r.last_seen, createdAt: r.created_at };
    },
    async upsertDevice(accountId, { hwid, platform, refreshHash }) {
      const ts = nowIso();
      await db.prepare(
        'INSERT INTO devices (account_id, hwid, platform, refresh_hash, last_seen, created_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(account_id, hwid) DO UPDATE SET platform = excluded.platform, refresh_hash = excluded.refresh_hash, last_seen = excluded.last_seen'
      ).bind(accountId, hwid, platform, refreshHash, ts, ts).run();
      return this.getDevice(accountId, hwid);
    },
    async removeDevice(accountId, hwid) {
      const res = await db.prepare('DELETE FROM devices WHERE account_id = ? AND hwid = ?').bind(accountId, hwid).run();
      return Boolean(res && res.meta && res.meta.changes > 0);
    },
    async getLastDeviceSwap(accountId) {
      const r = await db.prepare('SELECT last_swap_at FROM device_swaps WHERE account_id = ?').bind(accountId).first();
      return r ? r.last_swap_at : null;
    },
    async recordDeviceSwap(accountId) {
      const ts = nowIso();
      await db.prepare(
        'INSERT INTO device_swaps (account_id, last_swap_at) VALUES (?, ?) ON CONFLICT(account_id) DO UPDATE SET last_swap_at = excluded.last_swap_at'
      ).bind(accountId, ts).run();
      return ts;
    },
    async saveDeviceCode(rec) {
      await db.prepare(
        'INSERT INTO device_codes (device_code, user_code, hwid, platform, status, account_id, account_json, entitlement_json, cert, refresh_token, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(device_code) DO UPDATE SET status = excluded.status, account_id = excluded.account_id, account_json = excluded.account_json, entitlement_json = excluded.entitlement_json, cert = excluded.cert, refresh_token = excluded.refresh_token'
      ).bind(
        rec.deviceCode, rec.userCode, rec.hwid, rec.platform, rec.status,
        rec.accountId || '', rec.account ? JSON.stringify(rec.account) : '',
        rec.entitlement ? JSON.stringify(rec.entitlement) : '',
        rec.cert || '', rec.refreshToken || '', rec.expiresAt, rec.createdAt || nowIso()
      ).run();
    },
    async getDeviceCodeByDevice(deviceCode) {
      const r = await db.prepare('SELECT * FROM device_codes WHERE device_code = ?').bind(deviceCode).first();
      return r ? rowToDeviceCode(r) : null;
    },
    async getDeviceCodeByUser(userCode) {
      const r = await db.prepare('SELECT * FROM device_codes WHERE user_code = ?').bind(userCode).first();
      return r ? rowToDeviceCode(r) : null;
    },
    async saveOrder(order) {
      await db.prepare(
        `INSERT INTO orders (code, account_id, owner_uid, owner_name, email, hwid, plan, plan_label, days, amount, status, payment_mode, buyer_note, notified_at, created_at, paid_at, paid_amount, exp, license_key, tx_id, underpaid_amount, last_tx_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(code) DO UPDATE SET status = excluded.status, buyer_note = excluded.buyer_note, notified_at = excluded.notified_at, paid_at = excluded.paid_at, paid_amount = excluded.paid_amount, exp = excluded.exp, license_key = excluded.license_key, tx_id = excluded.tx_id, underpaid_amount = excluded.underpaid_amount, last_tx_id = excluded.last_tx_id`
      ).bind(
        order.code, order.accountId || '', order.ownerUid || '', order.ownerName || '', order.email || '',
        order.hwid || '', order.plan, order.planLabel || '', Number(order.days || 0), Number(order.amount || 0),
        order.status, order.paymentMode || 'zalopay_manual', order.buyerNote || '', order.notifiedAt || '',
        order.createdAt || nowIso(), order.paidAt || '', Number(order.paidAmount || 0), Number(order.exp || 0),
        order.licenseKey || '', order.txId || '', Number(order.underpaidAmount || 0), order.lastTxId || ''
      ).run();
    },
    async getOrder(code) {
      return rowToOrder(await db.prepare('SELECT * FROM orders WHERE code = ?').bind(code).first());
    },
    async recordUserOrderIndex() { /* Indexed directly by orders.account_id / owner_uid */ },
    async listOrdersByOwner(ownerKey) {
      return kvFallbackOrderIdx(ownerKey);
    },
    async isPaymentRecorded(rawHash) {
      const r = await db.prepare('SELECT raw_hash FROM payments WHERE raw_hash = ?').bind(rawHash).first();
      return Boolean(r);
    },
    async recordPayment(p) {
      await db.prepare('INSERT OR IGNORE INTO payments (raw_hash, app, amount, order_code, status, raw_preview, received_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .bind(p.rawHash, p.app || '', Number(p.amount || 0), p.orderCode || '', p.status, p.rawPreview || '', p.receivedAt || nowIso()).run();
    },
    async isJtiBurned(burnId) {
      const r = await db.prepare('SELECT burn_id FROM redemptions WHERE burn_id = ?').bind(burnId).first();
      return Boolean(r);
    },
    async burnJti(burnId, meta) {
      await db.prepare('INSERT INTO redemptions (burn_id, hwid, plan, account_id, burned_by_uid, burned_by_email, burned_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .bind(burnId, meta.hwid || '', meta.plan || '', meta.accountId || '', meta.burnedByUid || '', meta.burnedByEmail || '', meta.burnedAt || nowIso()).run();
    },
    async tryBurnJti(burnId, meta) {
      // Atomic single-use burn enforced by SQLite PRIMARY KEY constraint on redemptions.burn_id
      const res = await db.prepare(
        'INSERT OR IGNORE INTO redemptions (burn_id, hwid, plan, account_id, burned_by_uid, burned_by_email, burned_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
      ).bind(burnId, meta.hwid || '', meta.plan || '', meta.accountId || '', meta.burnedByUid || '', meta.burnedByEmail || '', meta.burnedAt || nowIso()).run();
      const changes = Number((res && res.meta && res.meta.changes) || 0);
      return changes > 0 ? { burned: true, duplicate: false } : { burned: false, duplicate: true };
    },
  };

  function rowToDeviceCode(r) {
    return {
      deviceCode: r.device_code,
      userCode: r.user_code,
      hwid: r.hwid,
      platform: r.platform,
      status: r.status,
      accountId: r.account_id || '',
      account: r.account_json ? JSON.parse(r.account_json) : null,
      entitlement: r.entitlement_json ? JSON.parse(r.entitlement_json) : null,
      cert: r.cert || '',
      refreshToken: r.refresh_token || '',
      expiresAt: Number(r.expires_at || 0),
      createdAt: r.created_at,
    };
  }
}

export function createStore(env) {
  if (env && env.DB && typeof env.DB.prepare === 'function') {
    return createD1Store(env.DB);
  }
  return createKvStore(env.ORDERS);
}
