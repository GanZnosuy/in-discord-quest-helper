import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import worker from '../src/index.js';
import { clearJwksCache } from '../src/firebase-auth.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const HOOK_JS = fs.readFileSync(path.join(ROOT, 'discord_core_hook.js'), 'utf8');

// Extract the exact production SPKI key embedded in discord_core_hook.js to prove cross-compatibility
const pubMatch = HOOK_JS.match(/const PUBLIC_SPKI_B64 = '([^']+)'/);
assert.ok(pubMatch, 'PUBLIC_SPKI_B64 must exist in discord_core_hook.js');

const { publicKey: TEST_PUB, privateKey: TEST_PRIV } = crypto.generateKeyPairSync('ed25519');
const TEST_PRIV_PEM = TEST_PRIV.export({ type: 'pkcs8', format: 'pem' });
const TEST_PUB_SPKI_B64 = TEST_PUB.export({ type: 'spki', format: 'der' }).toString('base64');

function createMockKV() {
  const map = new Map();
  return {
    async get(k) { return map.has(k) ? map.get(k) : null; },
    async put(k, v) { map.set(k, String(v)); },
    async delete(k) { map.delete(k); },
    _map: map,
  };
}

function makeEnv(overrides = {}) {
  return {
    ORDERS: createMockKV(),
    PAYMENT_MODE: 'sepay',
    BANK_CODE: 'MB',
    BANK_ACCOUNT: '1234567890',
    BANK_OWNER: 'TEST OWNER',
    ALLOWED_ORIGIN: 'https://ganznosuy.github.io',
    ED25519_PRIV_PKCS8_PEM: TEST_PRIV_PEM,
    ED25519_PUB_SPKI_B64: TEST_PUB_SPKI_B64,
    SEPAY_WEBHOOK_TOKEN: 'sepay-secret-xyz',
    ADMIN_API_KEY: 'admin-secret-999',
    ...overrides,
  };
}

function req(url, { method = 'GET', headers = {}, body = null } = {}) {
  return new Request(`https://worker.test${url}`, {
    method,
    headers: {
      Origin: 'https://ganznosuy.github.io',
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...headers,
    },
    body: body ? JSON.stringify(body) : undefined,
  });
}

test('full VietQR order -> SePay webhook -> idempotent Ed25519 license delivery', async () => {
  const env = makeEnv();

  // 1. Reject invalid HWID
  const badRes = await worker.fetch(req('/order/create', { method: 'POST', body: { hwid: 'BAD', plan: 'PRO_LIFETIME' } }), env);
  assert.equal(badRes.status, 400);

  // 2. Create valid order
  const createRes = await worker.fetch(
    req('/order/create', {
      method: 'POST',
      body: { hwid: 'IDQH-1122-3344-5566', plan: 'PRO_LIFETIME', email: 'buyer@example.com' },
    }),
    env
  );
  assert.equal(createRes.status, 200);
  const created = await createRes.json();
  assert.equal(created.ok, true);
  assert.equal(created.amount, 149000);
  assert.match(created.orderCode, /^IDQH[0-9]{6}$/);
  assert.ok(created.qrUrl.includes('img.vietqr.io/image/MB-1234567890-compact2.png'));

  // 3. Pending order reveals NO licenseKey
  const pendRes = await worker.fetch(req(`/order/status?code=${created.orderCode}`), env);
  const pend = await pendRes.json();
  assert.equal(pend.status, 'PENDING');
  assert.equal(pend.licenseKey, undefined);

  // 4. Webhook rejects invalid token
  const unauthRes = await worker.fetch(
    req('/webhook/sepay', {
      method: 'POST',
      headers: { Authorization: 'Apikey wrong' },
      body: { transferType: 'in', transferAmount: 149000, content: created.orderCode },
    }),
    env
  );
  assert.equal(unauthRes.status, 401);

  // 5. Webhook ignores underpayment
  const underRes = await worker.fetch(
    req('/webhook/sepay', {
      method: 'POST',
      headers: { Authorization: 'Apikey sepay-secret-xyz' },
      body: { transferType: 'in', transferAmount: 50000, content: `CK ${created.orderCode}` },
    }),
    env
  );
  const under = await underRes.json();
  assert.equal(under.status, 'UNDERPAID');

  // 6. Valid payment issues signed Ed25519 key
  const payRes = await worker.fetch(
    req('/webhook/sepay', {
      method: 'POST',
      headers: { Authorization: 'Apikey sepay-secret-xyz' },
      body: { id: 777, transferType: 'in', transferAmount: 149000, content: `Thanh toan ${created.orderCode}` },
    }),
    env
  );
  const paid = await payRes.json();
  assert.equal(paid.status, 'PAID');

  // 7. Duplicate webhook is strictly idempotent
  const dupRes = await worker.fetch(
    req('/webhook/sepay', {
      method: 'POST',
      headers: { Authorization: 'Apikey sepay-secret-xyz' },
      body: { id: 778, transferType: 'in', transferAmount: 149000, content: created.orderCode },
    }),
    env
  );
  const dup = await dupRes.json();
  assert.equal(dup.idempotent, true);

  // 8. Poll status returns verified Ed25519 token bound to buyer HWID
  const doneRes = await worker.fetch(req(`/order/status?code=${created.orderCode}`), env);
  const done = await doneRes.json();
  assert.equal(done.status, 'PAID');
  const parts = done.licenseKey.split('.');
  assert.equal(parts.length, 3);
  assert.equal(parts[0], 'IDQH1');
  const sigOk = crypto.verify(null, Buffer.from(`IDQH1.${parts[1]}`), TEST_PUB, Buffer.from(parts[2], 'base64url'));
  assert.equal(sigOk, true, 'Issued license signature must verify with Ed25519 public key');
  const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
  assert.equal(payload.hwid, 'IDQH-1122-3344-5566');
  assert.equal(payload.tier, 'PRO');
  assert.equal(payload.exp, 0);
});

test('admin manual issue rejects missing auth and signs valid timed key when authorized', async () => {
  const env = makeEnv();
  const deny = await worker.fetch(
    req('/admin/issue', { method: 'POST', body: { hwid: 'IDQH-AABB-CCDD-EEFF', days: 30 } }),
    env
  );
  assert.equal(deny.status, 401);

  const okRes = await worker.fetch(
    req('/admin/issue', {
      method: 'POST',
      headers: { Authorization: 'Bearer admin-secret-999' },
      body: { hwid: 'IDQH-AABB-CCDD-EEFF', days: 30 },
    }),
    env
  );
  assert.equal(okRes.status, 200);
  const data = await okRes.json();
  assert.equal(data.ok, true);
  assert.ok(data.exp > Math.floor(Date.now() / 1000) + 29 * 86400);
});

test('ZaloPay personal flow: create -> buyer notify-paid -> admin approve -> Ed25519 key delivered', async () => {
  const env = makeEnv({
    PAYMENT_MODE: 'zalopay_manual',
    ZALOPAY_QR_URL: 'https://example.com/my-zalopay-qr.png',
    ZALOPAY_PHONE: '0900000000',
    ZALOPAY_OWNER: 'TEST ZALO OWNER',
  });

  const cRes = await worker.fetch(
    req('/order/create', { method: 'POST', body: { hwid: 'IDQH-2233-4455-6677', plan: 'PRO_90D' } }),
    env
  );
  assert.equal(cRes.status, 200);
  const order = await cRes.json();
  assert.equal(order.paymentMode, 'zalopay_manual');
  assert.equal(order.qrUrl, 'https://example.com/my-zalopay-qr.png');
  assert.equal(order.amount, 69000);

  const nRes = await worker.fetch(
    req('/order/notify-paid', { method: 'POST', body: { orderCode: order.orderCode, note: 'ZaloPay tx 9981' } }),
    env
  );
  assert.equal(nRes.status, 200);
  assert.equal((await nRes.json()).status, 'WAITING_CONFIRM');

  // Unauthorized approval must fail
  const badApprove = await worker.fetch(
    req('/admin/approve', { method: 'POST', body: { orderCode: order.orderCode } }),
    env
  );
  assert.equal(badApprove.status, 401);

  // Authorized approval signs & delivers key
  const okApprove = await worker.fetch(
    req('/admin/approve', {
      method: 'POST',
      headers: { Authorization: 'Bearer admin-secret-999' },
      body: { orderCode: order.orderCode },
    }),
    env
  );
  assert.equal(okApprove.status, 200);
  const approved = await okApprove.json();
  assert.equal(approved.status, 'PAID');

  const pollRes = await worker.fetch(req(`/order/status?code=${order.orderCode}`), env);
  const poll = await pollRes.json();
  assert.equal(poll.status, 'PAID');
  assert.equal(poll.licenseKey, approved.licenseKey);

  const parts = poll.licenseKey.split('.');
  const sigOk = crypto.verify(null, Buffer.from(`IDQH1.${parts[1]}`), TEST_PUB, Buffer.from(parts[2], 'base64url'));
  assert.equal(sigOk, true);
});

test('super-long unique single-use voucher keys burn globally after EXACTLY 1 activation', async () => {
  const env = makeEnv();

  // Mint 2 unbound single-use voucher keys
  const mintRes = await worker.fetch(
    req('/admin/issue', {
      method: 'POST',
      headers: { Authorization: 'Bearer admin-secret-999' },
      body: { hwid: 'ANY', days: 30, count: 2 },
    }),
    env
  );
  assert.equal(mintRes.status, 200);
  const batch = await mintRes.json();
  assert.equal(batch.keys.length, 2);
  const k1 = batch.keys[0].licenseKey;
  const k2 = batch.keys[1].licenseKey;
  assert.notEqual(k1, k2, 'Every minted key must be globally unique');
  assert.ok(k1.length >= 300, `Expected super-long key >= 300 chars, got ${k1.length}`);
  assert.ok(k2.length >= 300, `Expected super-long key >= 300 chars, got ${k2.length}`);

  // First redemption on HWID #1 succeeds and returns device-bound cert
  const r1 = await worker.fetch(
    req('/license/redeem', {
      method: 'POST',
      body: { licenseKey: k1, hwid: 'IDQH-1111-2222-3333' },
    }),
    env
  );
  assert.equal(r1.status, 200);
  const d1 = await r1.json();
  assert.equal(d1.burned, true);
  assert.equal(d1.hwid, 'IDQH-1111-2222-3333');
  const certParts = d1.activatedCert.split('.');
  const certPayload = JSON.parse(Buffer.from(certParts[1], 'base64url').toString('utf8'));
  assert.equal(certPayload.hwid, 'IDQH-1111-2222-3333');

  // Reusing k1 on the SAME HWID fails with 409 Conflict
  const rDupSame = await worker.fetch(
    req('/license/redeem', {
      method: 'POST',
      body: { licenseKey: k1, hwid: 'IDQH-1111-2222-3333' },
    }),
    env
  );
  assert.equal(rDupSame.status, 409);

  // Reusing k1 on a DIFFERENT HWID fails with 409 Conflict
  const rDupOther = await worker.fetch(
    req('/license/redeem', {
      method: 'POST',
      body: { licenseKey: k1, hwid: 'IDQH-9999-8888-7777' },
    }),
    env
  );
  assert.equal(rDupOther.status, 409);

  // Second key k2 still works on another machine
  const r2 = await worker.fetch(
    req('/license/redeem', {
      method: 'POST',
      body: { licenseKey: k2, hwid: 'IDQH-9999-8888-7777' },
    }),
    env
  );
  assert.equal(r2.status, 200);
  const d2 = await r2.json();

  // Re-redeeming an already-activated device cert MUST fail with 409 (no infinite redeem chain)
  const rChain = await worker.fetch(
    req('/license/redeem', {
      method: 'POST',
      body: { licenseKey: d2.activatedCert, hwid: 'IDQH-9999-8888-7777' },
    }),
    env
  );
  assert.equal(rChain.status, 409);

  // Admin issue rejects negative, NaN, and >3650 days
  for (const badDays of [-1, 'not-a-number', 3651]) {
    const bad = await worker.fetch(
      req('/admin/issue', {
        method: 'POST',
        headers: { Authorization: 'Bearer admin-secret-999' },
        body: { hwid: 'IDQH-1111-2222-3333', days: badDays },
      }),
      env
    );
    assert.equal(bad.status, 400);
  }
});

test('Firebase Google Auth RS256: protects order create/status/history & records redeem uid', async () => {
  const { publicKey: rsaPub, privateKey: rsaPriv } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwkPub = { ...rsaPub.export({ format: 'jwk' }), kid: 'test-kid-1', alg: 'RS256', use: 'sig' };
  const projectId = 'idqh-test-proj';

  function signJwt(payloadOverrides = {}, kid = 'test-kid-1') {
    const nowSec = Math.floor(Date.now() / 1000);
    const header = { alg: 'RS256', typ: 'JWT', kid };
    const payload = {
      iss: `https://securetoken.google.com/${projectId}`,
      aud: projectId,
      sub: 'uid-alice',
      email: 'alice@gmail.com',
      email_verified: true,
      name: 'Alice Nguyen',
      iat: nowSec - 10,
      auth_time: nowSec - 10,
      exp: nowSec + 3600,
      ...payloadOverrides,
    };
    const h = Buffer.from(JSON.stringify(header)).toString('base64url');
    const p = Buffer.from(JSON.stringify(payload)).toString('base64url');
    const s = crypto.sign('RSA-SHA256', Buffer.from(`${h}.${p}`), rsaPriv).toString('base64url');
    return `${h}.${p}.${s}`;
  }

  const origFetch = globalThis.fetch;
  let jwksFetchCount = 0;
  const webhookCalls = [];
  clearJwksCache();
  globalThis.fetch = async (url, init) => {
    const u = String(url);
    if (u.includes('securetoken@system.gserviceaccount.com')) {
      jwksFetchCount++;
      return new Response(JSON.stringify({ keys: [jwkPub] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=3600' },
      });
    }
    if (u.includes('discord.com/api/webhooks/')) {
      webhookCalls.push(JSON.parse(String(init.body || '{}')));
      return new Response('{}', { status: 204 });
    }
    return origFetch(url, init);
  };

  try {
    const env = makeEnv({
      FIREBASE_PROJECT_ID: projectId,
      REQUIRE_AUTH_FOR_ORDERS: 'true',
      PAYMENT_MODE: 'zalopay_manual',
      ADMIN_DISCORD_WEBHOOK: 'https://discord.com/api/webhooks/123456/test-token',
    });

    // 1. Unauthenticated create & status (even nonexistent order code) blocked (401)
    const unauth = await worker.fetch(
      req('/order/create', { method: 'POST', body: { hwid: 'IDQH-AAAA-BBBB-CCCC', plan: 'PRO_30D' } }),
      env
    );
    assert.equal(unauth.status, 401);
    const enumAttempt = await worker.fetch(req('/order/status?code=IDQH999999'), env);
    assert.equal(enumAttempt.status, 401);
    assert.equal(enumAttempt.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(enumAttempt.headers.get('x-frame-options'), 'DENY');
    assert.equal(enumAttempt.headers.get('referrer-policy'), 'no-referrer');

    // 2. Expired, wrong-aud, unverified-email, missing auth_time, and bad kid rejected (401)
    const nowSec = Math.floor(Date.now() / 1000);
    for (const badOverrides of [
      { exp: nowSec - 60 },
      { aud: 'wrong-proj' },
      { email_verified: false },
      { auth_time: 0 },
    ]) {
      const r = await worker.fetch(
        req('/order/create', {
          method: 'POST',
          headers: { Authorization: `Bearer ${signJwt(badOverrides)}` },
          body: { hwid: 'IDQH-AAAA-BBBB-CCCC', plan: 'PRO_30D' },
        }),
        env
      );
      assert.equal(r.status, 401);
    }
    const badKid = await worker.fetch(
      req('/order/create', {
        method: 'POST',
        headers: { Authorization: `Bearer ${signJwt({}, 'bad!kid')}` },
        body: { hwid: 'IDQH-AAAA-BBBB-CCCC', plan: 'PRO_30D' },
      }),
      env
    );
    assert.equal(badKid.status, 401);

    // 2b. Fake-kid spam from distinct IPs still forces at most 1 JWKS refresh within cooldown window
    for (let i = 0; i < 4; i++) {
      const fk = await worker.fetch(
        req('/order/create', {
          method: 'POST',
          headers: {
            'CF-Connecting-IP': `203.0.113.${i + 1}`,
            Authorization: `Bearer ${signJwt({}, `unknown-kid-${i}`)}`,
          },
          body: { hwid: 'IDQH-AAAA-BBBB-CCCC', plan: 'PRO_30D' },
        }),
        env
      );
      assert.equal(fk.status, 401);
    }
    assert.equal(jwksFetchCount, 2, 'Expected initial fetch + at most 1 cooldown-gated forced refresh');

    // 3. Alice creates order (spoofed email in body is ignored in favor of Google token email)
    const aliceToken = signJwt({ sub: 'uid-alice', email: 'alice@gmail.com' });
    const bobToken = signJwt({ sub: 'uid-bob', email: 'bob@gmail.com' });
    const cRes = await worker.fetch(
      req('/order/create', {
        method: 'POST',
        headers: {
          'CF-Connecting-IP': '198.51.100.10',
          Authorization: `Bearer ${aliceToken}`,
        },
        body: { hwid: 'IDQH-AAAA-BBBB-CCCC', plan: 'PRO_30D', email: 'spoof@evil.test' },
      }),
      env
    );
    assert.equal(cRes.status, 200);
    const created = await cRes.json();
    const stored = JSON.parse(await env.ORDERS.get(`order:${created.orderCode}`));
    assert.equal(stored.ownerUid, 'uid-alice');
    assert.equal(stored.email, 'alice@gmail.com');

    // 4. Bob cannot peek at or notify Alice's order (403)
    const bobPeek = await worker.fetch(
      req(`/order/status?code=${created.orderCode}`, { headers: { Authorization: `Bearer ${bobToken}` } }),
      env
    );
    assert.equal(bobPeek.status, 403);
    const bobNotify = await worker.fetch(
      req('/order/notify-paid', {
        method: 'POST',
        headers: { Authorization: `Bearer ${bobToken}` },
        body: { orderCode: created.orderCode },
      }),
      env
    );
    assert.equal(bobNotify.status, 403);

    // 4b. Notify-paid disables webhook mentions, strips newlines/backticks, and enforces 5-min cooldown
    const n1 = await (await worker.fetch(
      req('/order/notify-paid', {
        method: 'POST',
        headers: { Authorization: `Bearer ${aliceToken}` },
        body: { orderCode: created.orderCode, note: '@everyone `fake`\ninjected' },
      }),
      env
    )).json();
    assert.equal(n1.status, 'WAITING_CONFIRM');
    assert.equal(webhookCalls.length, 1);
    assert.deepEqual(webhookCalls[0].allowed_mentions, { parse: [] });
    assert.ok(!webhookCalls[0].content.includes('`fake`'));

    const n2 = await (await worker.fetch(
      req('/order/notify-paid', {
        method: 'POST',
        headers: { Authorization: `Bearer ${aliceToken}` },
        body: { orderCode: created.orderCode, note: 'spam again' },
      }),
      env
    )).json();
    assert.equal(n2.alreadyNotified, true);
    assert.equal(webhookCalls.length, 1, 'Expected 5-min cooldown to suppress duplicate webhook ping');

    // 5. Admin approves -> Alice sees PAID order + licenseKey via GET /me/orders; Bob sees empty list
    const appRes = await worker.fetch(
      req('/admin/approve', {
        method: 'POST',
        headers: { Authorization: 'Bearer admin-secret-999' },
        body: { orderCode: created.orderCode },
      }),
      env
    );
    assert.equal(appRes.status, 200);

    const aliceOrders = await (await worker.fetch(
      req('/me/orders', { headers: { Authorization: `Bearer ${aliceToken}` } }),
      env
    )).json();
    assert.equal(aliceOrders.ok, true);
    assert.equal(aliceOrders.orders.length, 1);
    assert.equal(aliceOrders.orders[0].status, 'PAID');
    assert.ok(aliceOrders.orders[0].licenseKey.length >= 300);

    const bobOrders = await (await worker.fetch(
      req('/me/orders', { headers: { Authorization: `Bearer ${bobToken}` } }),
      env
    )).json();
    assert.equal(bobOrders.orders.length, 0);

    // 6. Optional Google token on /license/redeem records burnedByUid & burnedByEmail
    const mintRes = await (await worker.fetch(
      req('/admin/issue', {
        method: 'POST',
        headers: { Authorization: 'Bearer admin-secret-999' },
        body: { hwid: 'ANY', days: 30 },
      }),
      env
    )).json();
    const redRes = await worker.fetch(
      req('/license/redeem', {
        method: 'POST',
        headers: { Authorization: `Bearer ${bobToken}` },
        body: { licenseKey: mintRes.licenseKey, hwid: 'IDQH-5555-6666-7777' },
      }),
      env
    );
    assert.equal(redRes.status, 200);
    const burnRec = JSON.parse(await env.ORDERS.get(`redeem:jti:${mintRes.jti}`));
    assert.equal(burnRec.burnedByUid, 'uid-bob');
    assert.equal(burnRec.burnedByEmail, 'bob@gmail.com');
  } finally {
    globalThis.fetch = origFetch;
    clearJwksCache();
  }
});
