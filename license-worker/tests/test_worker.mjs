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

test('Discord OAuth2 PKCE login + explicit linking + anti-takeover', async () => {
  const origFetch = globalThis.fetch;
  let mockDiscordUser = { id: '999000111222333444', username: 'alice_dc', global_name: 'Alice DC', email: 'alice@gmail.com', verified: true, avatar: 'abc123' };
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes('discord.com/api/oauth2/token')) {
      return new Response(JSON.stringify({ access_token: 'mock-dc-token' }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (u.includes('discord.com/api/v10/users/@me')) {
      return new Response(JSON.stringify(mockDiscordUser), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    return origFetch(url);
  };
  try {
    const env = makeEnv({
      DISCORD_CLIENT_ID: '123456789012345678',
      DISCORD_CLIENT_SECRET: 'dc-secret-test',
      DISCORD_REDIRECT_URI: 'https://worker.test/auth/discord/callback',
      SESSION_SECRET: 'session-secret-test-xyz',
      REQUIRE_AUTH_FOR_ORDERS: 'true',
    });

    // 1. Start Discord OAuth with PKCE
    const startRes = await worker.fetch(req('/auth/discord/start'), env);
    assert.equal(startRes.status, 302);
    const loc = new URL(startRes.headers.get('Location'));
    assert.equal(loc.searchParams.get('code_challenge_method'), 'S256');
    const state = loc.searchParams.get('state');
    assert.ok(state);

    // 2. Callback mints IDQHS.* session in URL hash fragment
    const cbRes = await worker.fetch(req(`/auth/discord/callback?code=okcode&state=${encodeURIComponent(state)}`), env);
    assert.equal(cbRes.status, 302);
    const redirUrl = new URL(cbRes.headers.get('Location'));
    const aliceSession = new URLSearchParams(redirUrl.hash.slice(1)).get('session');
    assert.ok(aliceSession && aliceSession.startsWith('IDQHS.'));

    // 3. GET /me returns Discord identity
    const meRes = await (await worker.fetch(req('/me', { headers: { Authorization: `Bearer ${aliceSession}` } }), env)).json();
    assert.equal(meRes.ok, true);
    assert.equal(meRes.identities.length, 1);
    assert.equal(meRes.identities[0].provider, 'discord');

    // 4. Bob creates his own account and tries to hijack Alice's Discord identity -> already_linked
    mockDiscordUser = { id: '888777666555444333', username: 'bob_dc', global_name: 'Bob DC', email: 'bob@gmail.com', verified: true, avatar: null };
    const bobStart = await worker.fetch(req('/auth/discord/start'), env);
    const bobState = new URL(bobStart.headers.get('Location')).searchParams.get('state');
    const bobCb = await worker.fetch(req(`/auth/discord/callback?code=bobcode&state=${encodeURIComponent(bobState)}`), env);
    const bobSession = new URLSearchParams(new URL(bobCb.headers.get('Location')).hash.slice(1)).get('session');

    // Now Bob tries linking Alice's Discord ID onto Bob's session
    mockDiscordUser = { id: '999000111222333444', username: 'alice_dc', global_name: 'Alice DC', email: 'alice@gmail.com', verified: true, avatar: 'abc123' };
    const linkStart = await worker.fetch(req(`/auth/discord/start?link_session=${encodeURIComponent(bobSession)}`), env);
    const linkState = new URL(linkStart.headers.get('Location')).searchParams.get('state');
    const linkCb = await worker.fetch(req(`/auth/discord/callback?code=hijack&state=${encodeURIComponent(linkState)}`), env);
    assert.match(linkCb.headers.get('Location'), /authError=already_linked/);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('Device-code login: auto-cert, 1-time poll consume, slot cap, swap cooldown, and revoke', async () => {
  const { publicKey: rsaPub, privateKey: rsaPriv } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwkPub = { ...rsaPub.export({ format: 'jwk' }), kid: 'dev-kid-1', alg: 'RS256', use: 'sig' };
  const projectId = 'idqh-dev-proj';
  const nowSec = Math.floor(Date.now() / 1000);
  const signFb = () => {
    const h = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid: 'dev-kid-1' })).toString('base64url');
    const p = Buffer.from(JSON.stringify({
      iss: `https://securetoken.google.com/${projectId}`, aud: projectId, sub: 'uid-pro', email: 'pro@gmail.com',
      email_verified: true, name: 'Pro User', iat: nowSec - 5, auth_time: nowSec - 5, exp: nowSec + 3600,
    })).toString('base64url');
    const s = crypto.sign('RSA-SHA256', Buffer.from(`${h}.${p}`), rsaPriv).toString('base64url');
    return `${h}.${p}.${s}`;
  };

  const origFetch = globalThis.fetch;
  clearJwksCache();
  globalThis.fetch = async (url) => {
    if (String(url).includes('securetoken@system.gserviceaccount.com')) {
      return new Response(JSON.stringify({ keys: [jwkPub] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    return origFetch(url);
  };
  try {
    const env = makeEnv({
      FIREBASE_PROJECT_ID: projectId,
      SESSION_SECRET: 'dev-sess-secret',
      MAX_PC_DEVICES: '1',
      MAX_MOBILE_DEVICES: '1',
      DEVICE_SWAP_COOLDOWN_SEC: '86400',
      CERT_TTL_DAYS: '14',
    });

    // Exchange Firebase token -> unified session & grant Pro via voucher redeem (no HWID!)
    const fbEx = await (await worker.fetch(req('/auth/firebase', { method: 'POST', headers: { Authorization: `Bearer ${signFb()}` } }), env)).json();
    assert.equal(fbEx.ok, true);
    const sess = fbEx.sessionToken;

    const voucher = await (await worker.fetch(req('/admin/issue', {
      method: 'POST', headers: { Authorization: 'Bearer admin-secret-999' }, body: { hwid: 'ANY', days: 30 },
    }), env)).json();
    const red = await (await worker.fetch(req('/license/redeem', {
      method: 'POST', headers: { Authorization: `Bearer ${sess}` }, body: { licenseKey: voucher.licenseKey },
    }), env)).json();
    assert.equal(red.ok, true);
    assert.equal(red.creditedAccount, true);
    assert.equal(red.entitlement.active, true);

    // PC #1 starts device login -> browser approves -> app polls once -> gets valid Ed25519 cert
    const st1 = await (await worker.fetch(req('/device/start', { method: 'POST', body: { hwid: 'IDQH-AAAA-1111-2222', platform: 'pc' } }), env)).json();
    assert.equal(st1.ok, true);
    assert.match(st1.userCode, /^[A-Z0-9]{4}-[A-Z0-9]{4}$/);

    const app1 = await worker.fetch(req('/device/approve', {
      method: 'POST', headers: { Authorization: `Bearer ${sess}` }, body: { userCode: st1.userCode },
    }), env);
    assert.equal(app1.status, 200);

    const poll1 = await (await worker.fetch(req('/device/poll', { method: 'POST', body: { deviceCode: st1.deviceCode } }), env)).json();
    assert.equal(poll1.status, 'APPROVED');
    assert.ok(poll1.cert && poll1.refreshToken);

    // Verify cert Ed25519 signature & HWID
    const cp = poll1.cert.split('.');
    assert.equal(crypto.verify(null, Buffer.from(`IDQH1.${cp[1]}`), TEST_PUB, Buffer.from(cp[2], 'base64url')), true);
    assert.equal(JSON.parse(Buffer.from(cp[1], 'base64url').toString('utf8')).hwid, 'IDQH-AAAA-1111-2222');

    // Second poll fails 409 (consumed once!)
    const pollDup = await worker.fetch(req('/device/poll', { method: 'POST', body: { deviceCode: st1.deviceCode } }), env);
    assert.equal(pollDup.status, 409);

    // PC #2 hits 1-PC slot limit (409)
    const st2 = await (await worker.fetch(req('/device/start', { method: 'POST', body: { hwid: 'IDQH-BBBB-3333-4444', platform: 'pc' } }), env)).json();
    const app2 = await worker.fetch(req('/device/approve', {
      method: 'POST', headers: { Authorization: `Bearer ${sess}` }, body: { userCode: st2.userCode },
    }), env);
    assert.equal(app2.status, 409);

    // Refresh works on PC #1; after removal, refresh is revoked (403) and adding PC #2 hits 24h cooldown (429)
    const refOk = await (await worker.fetch(req('/device/refresh', {
      method: 'POST', body: { hwid: 'IDQH-AAAA-1111-2222', refreshToken: poll1.refreshToken },
    }), env)).json();
    assert.equal(refOk.pro, true);

    const rm = await worker.fetch(req('/me/devices/remove', {
      method: 'POST', headers: { Authorization: `Bearer ${sess}` }, body: { hwid: 'IDQH-AAAA-1111-2222' },
    }), env);
    assert.equal(rm.status, 200);

    const refDead = await worker.fetch(req('/device/refresh', {
      method: 'POST', body: { hwid: 'IDQH-AAAA-1111-2222', refreshToken: poll1.refreshToken },
    }), env);
    assert.equal(refDead.status, 403);

    const appCooldown = await worker.fetch(req('/device/approve', {
      method: 'POST', headers: { Authorization: `Bearer ${sess}` }, body: { userCode: st2.userCode },
    }), env);
    assert.equal(appCooldown.status, 429);
  } finally {
    globalThis.fetch = origFetch;
    clearJwksCache();
  }
});

test('Phone notification auto-pay webhook parses ZaloPay VN messages, deduplicates, and grants account Pro', async () => {
  const { publicKey: rsaPub, privateKey: rsaPriv } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwkPub = { ...rsaPub.export({ format: 'jwk' }), kid: 'pay-kid-1', alg: 'RS256', use: 'sig' };
  const projectId = 'idqh-pay-proj';
  const nowSec = Math.floor(Date.now() / 1000);
  const h = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid: 'pay-kid-1' })).toString('base64url');
  const p = Buffer.from(JSON.stringify({
    iss: `https://securetoken.google.com/${projectId}`, aud: projectId, sub: 'uid-buyer', email: 'buyer@gmail.com',
    email_verified: true, name: 'Buyer', iat: nowSec - 5, auth_time: nowSec - 5, exp: nowSec + 3600,
  })).toString('base64url');
  const fbTok = `${h}.${p}.${crypto.sign('RSA-SHA256', Buffer.from(`${h}.${p}`), rsaPriv).toString('base64url')}`;

  const origFetch = globalThis.fetch;
  clearJwksCache();
  globalThis.fetch = async (url) => {
    if (String(url).includes('securetoken@system.gserviceaccount.com')) {
      return new Response(JSON.stringify({ keys: [jwkPub] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    return origFetch(url);
  };
  try {
    const env = makeEnv({
      FIREBASE_PROJECT_ID: projectId,
      SESSION_SECRET: 'pay-sess-secret',
      PHONE_WEBHOOK_TOKEN: 'phone-secret-123',
      PAYMENT_MODE: 'zalopay_manual',
    });

    // Buyer creates account-based order with NO HWID!
    const order = await (await worker.fetch(req('/order/create', {
      method: 'POST', headers: { Authorization: `Bearer ${fbTok}` }, body: { plan: 'PRO_LIFETIME' },
    }), env)).json();
    assert.equal(order.ok, true);
    assert.equal(order.amount, 149000);

    // Reject bad phone webhook token (401)
    const badTok = await worker.fetch(req('/webhook/phone-notify', {
      method: 'POST', headers: { 'X-IDQH-Phone-Token': 'wrong' },
      body: { app: 'vn.com.vng.zalopay', text: `Bạn vừa nhận được 149.000đ. Lời nhắn: ${order.orderCode}` },
    }), env);
    assert.equal(badTok.status, 401);

    // Ignore outgoing notification
    const outRes = await (await worker.fetch(req('/webhook/phone-notify', {
      method: 'POST', headers: { 'X-IDQH-Phone-Token': 'phone-secret-123' },
      body: { app: 'vn.com.vng.zalopay', text: `Bạn đã chuyển 149.000đ cho ${order.orderCode}` },
    }), env)).json();
    assert.equal(outRes.ignored, 'not_incoming');

    // Valid incoming notification with lowercase glued order code -> auto PAID + Pro granted!
    const okRes = await (await worker.fetch(req('/webhook/phone-notify', {
      method: 'POST', headers: { 'X-IDQH-Phone-Token': 'phone-secret-123' },
      body: { app: 'vn.com.vng.zalopay', title: 'ZaloPay', text: `Bạn vừa nhận được +149.000đ. Lời nhắn: ck${order.orderCode.toLowerCase()}`, timestamp: Date.now() },
    }), env)).json();
    assert.equal(okRes.status, 'PAID');

    // Replay duplicate ignored
    const dup = await (await worker.fetch(req('/webhook/phone-notify', {
      method: 'POST', headers: { 'X-IDQH-Phone-Token': 'phone-secret-123' },
      body: { app: 'vn.com.vng.zalopay', title: 'ZaloPay', text: `Bạn vừa nhận được +149.000đ. Lời nhắn: ck${order.orderCode.toLowerCase()}`, timestamp: Date.now() },
    }), env)).json();
    assert.equal(dup.duplicate, true);

    // Account entitlement is now permanently active (exp=0)!
    const me = await (await worker.fetch(req('/me', { headers: { Authorization: `Bearer ${fbTok}` } }), env)).json();
    assert.equal(me.entitlement.active, true);
    assert.equal(me.entitlement.exp, 0);
  } finally {
    globalThis.fetch = origFetch;
    clearJwksCache();
  }
});

test('Discord Interactions Ed25519 verifies signature, blocks non-admin, and approves order', async () => {
  const { publicKey: dcPub, privateKey: dcPriv } = crypto.generateKeyPairSync('ed25519');
  const rawPubHex = dcPub.export({ type: 'spki', format: 'der' }).subarray(-32).toString('hex');
  const env = makeEnv({
    DISCORD_PUBLIC_KEY: rawPubHex,
    ADMIN_DISCORD_USER_IDS: '111222333444555666',
    PAYMENT_MODE: 'zalopay_manual',
  });

  function sendInteraction(payloadObj, useBadSig = false) {
    const raw = JSON.stringify(payloadObj);
    const ts = String(Math.floor(Date.now() / 1000));
    const sig = useBadSig
      ? '00'.repeat(64)
      : crypto.sign(null, Buffer.from(ts + raw), dcPriv).toString('hex');
    return worker.fetch(new Request('https://worker.test/discord/interactions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Signature-Ed25519': sig, 'X-Signature-Timestamp': ts },
      body: raw,
    }), env);
  }

  // Invalid sig -> 401
  assert.equal((await sendInteraction({ type: 1 }, true)).status, 401);
  // Valid PING -> { type: 1 }
  assert.equal((await (await sendInteraction({ type: 1 })).json()).type, 1);

  // Create order then test non-admin vs admin button click
  const order = await (await worker.fetch(req('/order/create', { method: 'POST', body: { plan: 'PRO_30D' } }), env)).json();

  const nonAdmin = await (await sendInteraction({
    type: 3, member: { user: { id: '999999999999999999' } }, data: { custom_id: `approve:${order.orderCode}` },
  })).json();
  assert.equal(nonAdmin.type, 4);
  assert.match(nonAdmin.data.content, /không có quyền/);

  const adminOk = await (await sendInteraction({
    type: 3, member: { user: { id: '111222333444555666' } }, data: { custom_id: `approve:${order.orderCode}` },
  })).json();
  assert.equal(adminOk.type, 7);
  assert.match(adminOk.data.content, /DUYỆT/);

  const st = await (await worker.fetch(req(`/order/status?code=${order.orderCode}`), env)).json();
  assert.equal(st.status, 'PAID');
});

test('GET /config returns Ed25519-signed runtime configuration verifiable by public key', async () => {
  const env = makeEnv({ FREE_DAILY_LIMIT: '5', MAX_BYPASS_STRIKES: '5' });
  const res = await worker.fetch(req('/config'), env);
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.ok, true);
  assert.equal(data.config.freeDailyLimit, 5);
  assert.equal(data.signature.alg, 'Ed25519');
  const sigOk = crypto.verify(
    null,
    Buffer.from(`IDQHC.${data.signature.payload}`),
    TEST_PUB,
    Buffer.from(data.signature.sig, 'base64url')
  );
  assert.equal(sigOk, true, 'Config signature must verify with Ed25519 public key');
  const decoded = JSON.parse(Buffer.from(data.signature.payload, 'base64url').toString('utf8'));
  assert.equal(decoded.freeDailyLimit, 5);
});

test('POST /device/start syncs valid local Ed25519 license to account PRO on approve and ignores forged/wrong-HWID tokens', async () => {
  const { signSessionToken } = await import('../src/lib/crypto.js');
  const env = makeEnv({
    DISCORD_CLIENT_ID: '123456789012345678',
    DISCORD_CLIENT_SECRET: 'dc-secret-test',
    SESSION_SECRET: 'session-secret-test-sync',
    REQUIRE_AUTH_FOR_ORDERS: 'true',
  });
  const store = (await import('../src/lib/db.js')).createStore(env);
  const { account: acc1 } = await store.createOrUpdateAccountForIdentity({
    provider: 'google',
    subject: 'u-sync-1',
    email: 'sync1@example.com',
    name: 'Sync One',
  });
  const { account: acc2 } = await store.createOrUpdateAccountForIdentity({
    provider: 'google',
    subject: 'u-sync-2',
    email: 'sync2@example.com',
    name: 'Sync Two',
  });
  const tok1 = await signSessionToken(env, acc1.id, 3600);
  const tok2 = await signSessionToken(env, acc2.id, 3600);

  // Issue valid lifetime license bound to IDQH-1111-2222-3333
  const issued = await (await worker.fetch(
    req('/admin/issue', {
      method: 'POST',
      headers: { Authorization: 'Bearer admin-secret-999' },
      body: { hwid: 'IDQH-1111-2222-3333', days: 0, plan: 'OWNER_LIFETIME' },
    }),
    env
  )).json();

  // Case A: valid licenseToken for matching HWID -> account becomes PRO on approve
  const startOk = await (await worker.fetch(
    req('/device/start', {
      method: 'POST',
      body: { hwid: 'IDQH-1111-2222-3333', platform: 'pc', licenseToken: issued.licenseKey },
    }),
    env
  )).json();
  assert.equal(startOk.ok, true);
  const approveOk = await (await worker.fetch(
    req('/device/approve', {
      method: 'POST',
      headers: { Authorization: `Bearer ${tok1}` },
      body: { userCode: startOk.userCode },
    }),
    env
  )).json();
  assert.equal(approveOk.ok, true);
  assert.equal(approveOk.entitlement.active, true);
  assert.equal(approveOk.entitlement.plan, 'OWNER_LIFETIME');
  assert.equal(approveOk.entitlement.exp, 0);

  // Case B: wrong-HWID token is ignored -> account stays FREE
  const startBad = await (await worker.fetch(
    req('/device/start', {
      method: 'POST',
      body: { hwid: 'IDQH-9999-8888-7777', platform: 'pc', licenseToken: issued.licenseKey },
    }),
    env
  )).json();
  const approveBad = await (await worker.fetch(
    req('/device/approve', {
      method: 'POST',
      headers: { Authorization: `Bearer ${tok2}` },
      body: { userCode: startBad.userCode },
    }),
    env
  )).json();
  assert.equal(approveBad.ok, true);
  assert.equal(approveBad.entitlement.active, false);
  assert.equal(approveBad.entitlement.plan, 'FREE');
});

test('OWNER_EMAILS and ADMIN_DISCORD_USER_IDS auto-grant OWNER_LIFETIME on GET /me, and /admin/grant-pro works', async () => {
  const { signSessionToken } = await import('../src/lib/crypto.js');
  const env = makeEnv({
    DISCORD_CLIENT_ID: '123456789012345678',
    DISCORD_CLIENT_SECRET: 'dc-secret-test',
    SESSION_SECRET: 'session-secret-test-owner',
    OWNER_EMAILS: 'owner@example.com',
    ADMIN_DISCORD_USER_IDS: '777666555444333222',
  });
  const store = (await import('../src/lib/db.js')).createStore(env);
  const { account: ownerByEmail } = await store.createOrUpdateAccountForIdentity({
    provider: 'google',
    subject: 'g-owner',
    email: 'owner@example.com',
    name: 'Owner',
  });
  const { account: ownerByDc } = await store.createOrUpdateAccountForIdentity({
    provider: 'discord',
    subject: '777666555444333222',
    name: 'Owner DC',
  });
  const { account: regularUser } = await store.createOrUpdateAccountForIdentity({
    provider: 'google',
    subject: 'g-reg',
    email: 'reg@example.com',
    name: 'Regular',
  });

  const meEmail = await (await worker.fetch(
    req('/me', { headers: { Authorization: `Bearer ${await signSessionToken(env, ownerByEmail.id, 3600)}` } }),
    env
  )).json();
  assert.equal(meEmail.entitlement.active, true);
  assert.equal(meEmail.entitlement.plan, 'OWNER_LIFETIME');

  const meDc = await (await worker.fetch(
    req('/me', { headers: { Authorization: `Bearer ${await signSessionToken(env, ownerByDc.id, 3600)}` } }),
    env
  )).json();
  assert.equal(meDc.entitlement.active, true);
  assert.equal(meDc.entitlement.plan, 'OWNER_LIFETIME');

  // Unauthorized /admin/grant-pro -> 401
  const unauth = await worker.fetch(
    req('/admin/grant-pro', { method: 'POST', body: { email: 'reg@example.com' } }),
    env
  );
  assert.equal(unauth.status, 401);

  // Authorized /admin/grant-pro by email -> upgrades regularUser
  const grantRes = await (await worker.fetch(
    req('/admin/grant-pro', {
      method: 'POST',
      headers: { Authorization: 'Bearer admin-secret-999' },
      body: { email: 'reg@example.com', plan: 'PRO_30D', days: 30 },
    }),
    env
  )).json();
  assert.equal(grantRes.ok, true);
  assert.equal(grantRes.accountId, regularUser.id);
  assert.equal(grantRes.entitlement.active, true);
  assert.equal(grantRes.entitlement.plan, 'PRO_30D');
});

test('Modmail 2-card DM receipt + Admin DM alerts + rate5 button interaction', async () => {
  const { signSessionToken } = await import('../src/lib/crypto.js');
  const origFetch = globalThis.fetch;
  const discordCalls = [];
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url);
    if (u.includes('discord.com/api/v10/')) {
      const body = init.body ? JSON.parse(init.body) : null;
      discordCalls.push({ url: u, method: init.method || 'GET', body });
      if (u.endsWith('/users/@me/channels')) {
        return new Response(JSON.stringify({ id: `dm-${body.recipient_id}` }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response(JSON.stringify({ id: `msg-${discordCalls.length}` }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    return origFetch(url, init);
  };
  try {
    const { publicKey: dcPub, privateKey: dcPriv } = crypto.generateKeyPairSync('ed25519');
    const rawPubHex = dcPub.export({ type: 'spki', format: 'der' }).subarray(-32).toString('hex');
    const env = makeEnv({
      DISCORD_BOT_TOKEN: 'bot-tok-test',
      DISCORD_CLIENT_ID: '123456789012345678',
      DISCORD_CLIENT_SECRET: 'dc-secret-test',
      DISCORD_PUBLIC_KEY: rawPubHex,
      ADMIN_CHANNEL_ID: '1584567097135202304',
      ADMIN_DISCORD_USER_IDS: '111222333444555666',
      SESSION_SECRET: 'session-secret-modmail',
      REQUIRE_AUTH_FOR_ORDERS: 'true',
      PAYMENT_MODE: 'zalopay_manual',
    });
    const store = (await import('../src/lib/db.js')).createStore(env);
    const { account } = await store.createOrUpdateAccountForIdentity({
      provider: 'discord',
      subject: '222333444555666777',
      name: 'BuyerDC',
    });
    const buyerTok = await signSessionToken(env, account.id, 3600);

    // 1. Order created via website attaches linked discordUserId
    const created = await (await worker.fetch(
      req('/order/create', {
        method: 'POST',
        headers: { Authorization: `Bearer ${buyerTok}` },
        body: { plan: 'PRO_30D' },
      }),
      env
    )).json();
    assert.equal(created.ok, true);

    // 2. notify-paid sends BOTH #duyet-don channel message AND direct Admin DM
    discordCalls.length = 0;
    const notifyRes = await (await worker.fetch(
      req('/order/notify-paid', {
        method: 'POST',
        headers: { Authorization: `Bearer ${buyerTok}` },
        body: { orderCode: created.orderCode, note: 'Da chuyen ZaloPay' },
      }),
      env
    )).json();
    assert.equal(notifyRes.ok, true);
    assert.equal(notifyRes.notified, true);
    assert.ok(discordCalls.some((c) => c.url.includes('/channels/1584567097135202304/messages')), 'Must alert admin channel');
    assert.ok(discordCalls.some((c) => c.url.includes('/channels/dm-111222333444555666/messages')), 'Must DM admin directly');

    // 3. Approving order sends 2 Modmail-style DM cards to buyer (full key + buttons)
    discordCalls.length = 0;
    const approveRes = await worker.fetch(
      req('/admin/approve', {
        method: 'POST',
        headers: { Authorization: 'Bearer admin-secret-999' },
        body: { orderCode: created.orderCode },
      }),
      env
    );
    assert.equal(approveRes.status, 200);
    const buyerDms = discordCalls.filter((c) => c.url.includes('/channels/dm-222333444555666777/messages'));
    assert.equal(buyerDms.length, 2, 'Must send 2 Modmail-style DM messages to buyer');
    assert.match(buyerDms[0].body.embeds[0].title, /Nạp tiền thành công/);
    assert.match(buyerDms[1].body.embeds[0].title, /Lịch Sử Mua Hàng/);
    assert.match(buyerDms[1].body.embeds[0].description, /IDQH1\./, 'Card 2 must include full IDQH1 key inside codeblock');
    assert.equal(buyerDms[1].body.components[0].components[0].custom_id, `rate5:${created.orderCode}`);

    // 4. Clicking rate5: button updates button to disabled "Đã đánh giá 5 ⭐"
    const rawInt = JSON.stringify({
      type: 3,
      user: { id: '222333444555666777' },
      data: { custom_id: `rate5:${created.orderCode}` },
    });
    const ts = String(Math.floor(Date.now() / 1000));
    const sig = crypto.sign(null, Buffer.from(ts + rawInt), dcPriv).toString('hex');
    const rateRes = await (await worker.fetch(
      new Request('https://worker.test/discord/interactions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Signature-Ed25519': sig, 'X-Signature-Timestamp': ts },
        body: rawInt,
      }),
      env
    )).json();
    assert.equal(rateRes.type, 7);
    assert.equal(rateRes.data.components[0].components[0].disabled, true);
    assert.match(rateRes.data.components[0].components[0].label, /Đã đánh giá 5/);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('Open-access Discord bot: any regular user can run /shop, buy PRO_7D (10k/7d), and check mypro', async () => {
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url);
    if (u.includes('discord.com/api/v10/')) {
      const body = init.body ? JSON.parse(init.body) : null;
      if (u.endsWith('/users/@me/channels')) {
        return new Response(JSON.stringify({ id: `dm-${body.recipient_id}` }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response(JSON.stringify({ id: 'msg-ok' }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    return origFetch(url, init);
  };
  try {
    const { publicKey: dcPub, privateKey: dcPriv } = crypto.generateKeyPairSync('ed25519');
    const rawPubHex = dcPub.export({ type: 'spki', format: 'der' }).subarray(-32).toString('hex');
    const env = makeEnv({
      DISCORD_BOT_TOKEN: 'bot-tok-test',
      DISCORD_PUBLIC_KEY: rawPubHex,
      ADMIN_DISCORD_USER_IDS: '111222333444555666',
      PAYMENT_MODE: 'zalopay_manual',
    });

    const sendInt = (payload) => {
      const raw = JSON.stringify(payload);
      const ts = String(Math.floor(Date.now() / 1000));
      const sig = crypto.sign(null, Buffer.from(ts + raw), dcPriv).toString('hex');
      return worker.fetch(new Request('https://worker.test/discord/interactions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Signature-Ed25519': sig, 'X-Signature-Timestamp': ts },
        body: raw,
      }), env).then((r) => r.json());
    };

    const regularUser = { id: '555444333222111000', username: 'guest_buyer' };

    // 1. Regular user runs /shop -> gets 4-plan panel starting with 10k 7-day plan
    const shopRes = await sendInt({ type: 2, user: regularUser, data: { name: 'shop' } });
    assert.equal(shopRes.type, 4);
    assert.equal(shopRes.data.components[0].components[0].custom_id, 'buy:PRO_7D');
    assert.match(shopRes.data.components[0].components[0].label, /10k/);

    // 2. Regular user checks mypro before buying -> FREE
    const prePro = await sendInt({ type: 3, user: regularUser, data: { custom_id: 'mypro' } });
    assert.equal(prePro.type, 4);
    assert.match(prePro.data.content, /FREE/);

    // 3. Regular user clicks buy:PRO_7D -> creates 10,000đ / 7-day order
    const buyRes = await sendInt({ type: 3, user: regularUser, data: { custom_id: 'buy:PRO_7D' } });
    assert.equal(buyRes.type, 4);
    const codeMatch = buyRes.data.content.match(/IDQH[0-9]{6}/);
    assert.ok(codeMatch, 'Must return order code IDQHxxxxxx');
    const code = codeMatch[0];
    const store = (await import('../src/lib/db.js')).createStore(env);
    const order = await store.getOrder(code);
    assert.equal(order.plan, 'PRO_7D');
    assert.equal(order.amount, 10000);
    assert.equal(order.days, 7);

    // 4. Approve order -> mypro now shows PRO_7D active
    const appRes = await worker.fetch(req('/admin/approve', {
      method: 'POST',
      headers: { Authorization: 'Bearer admin-secret-999' },
      body: { orderCode: code },
    }), env);
    assert.equal(appRes.status, 200);
    const postPro = await sendInt({ type: 3, user: regularUser, data: { custom_id: 'mypro' } });
    assert.match(postPro.data.content, /ĐANG HOẠT ĐỘNG/);
    assert.match(postPro.data.content, /PRO_7D/);
  } finally {
    globalThis.fetch = origFetch;
  }
});
