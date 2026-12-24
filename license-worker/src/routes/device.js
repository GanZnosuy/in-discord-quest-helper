/**
 * Device-Code Login routes (works identically on PC Discord Desktop & Mobile plugin):
 *   POST /device/start    App generates userCode + deviceCode (HWID auto-detected)
 *   POST /device/approve  Signed-in browser approves userCode -> binds device + mints short-lived Ed25519 cert
 *   POST /device/poll     App polls until APPROVED (one-time consumption)
 *   POST /device/refresh  Silent background renewal of Ed25519 cert + revocation check
 *   POST /device/unlink   Device signs itself out
 */
import { ensureOwnerEntitlement, resolveCaller } from '../lib/auth-middleware.js';
import { randomHex, sha256Hex, signProLicense, timingSafeEqualStr, verifyLicenseWithWorker } from '../lib/crypto.js';
import {
  checkRateLimit,
  DEVICE_CODE_TTL_SEC,
  generateUserCode,
  getPublicSiteUrl,
  HWID_RE,
  jsonResponse,
  readJsonSafe,
  USER_CODE_RE,
} from '../lib/http.js';

function getLimits(env) {
  return {
    maxPc: Math.max(1, Number(env.MAX_PC_DEVICES || 1)),
    maxMobile: Math.max(1, Number(env.MAX_MOBILE_DEVICES || 1)),
    swapCooldownSec: Math.max(0, Number(env.DEVICE_SWAP_COOLDOWN_SEC ?? 86400)),
    certTtlDays: Math.max(1, Number(env.CERT_TTL_DAYS || 14)),
  };
}

async function mintDeviceCert(env, accountId, hwid, entitlement, certTtlDays) {
  if (!entitlement || !entitlement.active) return '';
  const nowSec = Math.floor(Date.now() / 1000);
  let days = certTtlDays;
  if (entitlement.exp > 0) {
    const remDays = (entitlement.exp - nowSec) / 86400;
    if (remDays <= 0) return '';
    days = Math.max(0.05, Math.min(certTtlDays, remDays));
  }
  const signed = await signProLicense(env.ED25519_PRIV_PKCS8_PEM, hwid, entitlement.plan, days, nowSec, {
    once: false,
    redeemed: true,
    accountId,
  });
  return signed.licenseKey;
}

export async function handleDeviceRoutes(request, env, store, pathname, _url, ip, cors) {
  const limits = getLimits(env);

  // POST /device/start
  if (pathname === '/device/start' && request.method === 'POST') {
    const allowed = await checkRateLimit(env, ip, 'devstart', 15);
    if (!allowed) return jsonResponse({ ok: false, error: 'Quá nhiều yêu cầu, vui lòng thử lại sau.' }, 429, cors);

    const body = await readJsonSafe(request);
    if (!body) return jsonResponse({ ok: false, error: 'Invalid JSON' }, 400, cors);

    const hwid = String(body.hwid || '').trim().toUpperCase();
    const platform = String(body.platform || 'pc').trim().toLowerCase() === 'mobile' ? 'mobile' : 'pc';
    if (!HWID_RE.test(hwid)) {
      return jsonResponse({ ok: false, error: 'Mã HWID không hợp lệ.' }, 400, cors);
    }

    let userCode = generateUserCode();
    for (let i = 0; i < 5; i++) {
      const exists = await store.getDeviceCodeByUser(userCode);
      if (!exists) break;
      userCode = generateUserCode();
    }
    const deviceCode = randomHex(24);
    const nowSec = Math.floor(Date.now() / 1000);
    let verifiedLocalLicense = null;
    const rawLic = String(body.licenseToken || '').trim();
    if (rawLic && env.ED25519_PUB_SPKI_B64) {
      const check = await verifyLicenseWithWorker(rawLic, env.ED25519_PUB_SPKI_B64);
      const pay = check && check.valid ? check.payload : null;
      const payHwid = pay ? String(pay.hwid || '').trim().toUpperCase() : '';
      const payExp = pay ? Number(pay.exp || 0) : -1;
      if (
        pay &&
        payHwid === hwid &&
        hwid !== 'IDQH-0000-TEST-0000' &&
        (payExp === 0 || payExp > nowSec)
      ) {
        verifiedLocalLicense = { plan: String(pay.plan || 'PRO'), exp: payExp };
      }
    }
    const rec = {
      deviceCode,
      userCode,
      hwid,
      platform,
      status: 'PENDING',
      accountId: '',
      account: null,
      entitlement: null,
      verifiedLocalLicense,
      cert: '',
      refreshToken: '',
      expiresAt: nowSec + DEVICE_CODE_TTL_SEC,
      createdAt: new Date().toISOString(),
    };
    await store.saveDeviceCode(rec, DEVICE_CODE_TTL_SEC);

    const verifyUrl = `${getPublicSiteUrl(env)}?code=${encodeURIComponent(userCode)}`;
    return jsonResponse(
      { ok: true, userCode, deviceCode, verifyUrl, expiresIn: DEVICE_CODE_TTL_SEC },
      200,
      cors
    );
  }

  // POST /device/approve
  if (pathname === '/device/approve' && request.method === 'POST') {
    const allowed = await checkRateLimit(env, ip, 'devapprove', 15);
    if (!allowed) return jsonResponse({ ok: false, error: 'Quá nhiều yêu cầu.' }, 429, cors);

    const auth = await resolveCaller(request, env, store);
    if (!auth.account) return jsonResponse({ ok: false, error: auth.error || 'Vui lòng đăng nhập trước.' }, 401, cors);

    const body = await readJsonSafe(request);
    const userCode = String((body && body.userCode) || '').trim().toUpperCase();
    if (!USER_CODE_RE.test(userCode)) {
      return jsonResponse({ ok: false, error: 'Mã thiết bị không hợp lệ (dạng XXXX-XXXX).' }, 400, cors);
    }

    const rec = await store.getDeviceCodeByUser(userCode);
    const nowSec = Math.floor(Date.now() / 1000);
    if (!rec || rec.expiresAt <= nowSec) {
      return jsonResponse({ ok: false, error: 'Mã xác nhận đã hết hạn, vui lòng bấm Đăng nhập lại trong app.' }, 410, cors);
    }
    if (rec.status !== 'PENDING') {
      return jsonResponse({ ok: false, error: 'Mã xác nhận này đã được sử dụng.' }, 409, cors);
    }

    const account = auth.account;
    const devices = await store.listDevices(account.id);
    const alreadyBound = devices.find((d) => d.hwid === rec.hwid);

    if (!alreadyBound) {
      const platformCount = devices.filter((d) => d.platform === rec.platform).length;
      const cap = rec.platform === 'mobile' ? limits.maxMobile : limits.maxPc;
      if (platformCount >= cap) {
        return jsonResponse(
          {
            ok: false,
            error: `Tài khoản đã đạt giới hạn thiết bị (${limits.maxPc} PC / ${limits.maxMobile} Mobile). Vui lòng gỡ thiết bị cũ trong mục Tài khoản.`,
          },
          409,
          cors
        );
      }

      if (limits.swapCooldownSec > 0) {
        const lastSwap = await store.getLastDeviceSwap(account.id);
        if (lastSwap) {
          const elapsedSec = (Date.now() - Date.parse(lastSwap)) / 1000;
          if (elapsedSec < limits.swapCooldownSec) {
            const waitHrs = Math.ceil((limits.swapCooldownSec - elapsedSec) / 3600);
            return jsonResponse(
              {
                ok: false,
                error: `Vui lòng đợi thêm ~${waitHrs} giờ sau khi gỡ thiết bị cũ để gắn thiết bị mới.`,
              },
              429,
              cors
            );
          }
        }
      }
    }

    const refreshToken = randomHex(32);
    const refreshHash = await sha256Hex(refreshToken);
    await store.upsertDevice(account.id, { hwid: rec.hwid, platform: rec.platform, refreshHash });

    if (rec.verifiedLocalLicense && typeof store.syncEntitlementFromLicense === 'function') {
      await store.syncEntitlementFromLicense(
        account.id,
        rec.verifiedLocalLicense.plan,
        rec.verifiedLocalLicense.exp
      );
    }
    const entitlement = await ensureOwnerEntitlement(env, store, account.id);
    const cert = await mintDeviceCert(env, account.id, rec.hwid, entitlement, limits.certTtlDays);

    rec.status = 'APPROVED';
    rec.accountId = account.id;
    rec.account = {
      id: account.id,
      name: account.displayName || account.primaryEmail || '',
      email: account.primaryEmail || '',
      picture: account.avatarUrl || '',
    };
    rec.entitlement = entitlement;
    rec.cert = cert;
    rec.refreshToken = refreshToken;
    await store.saveDeviceCode(rec, 300);

    return jsonResponse(
      { ok: true, status: 'APPROVED', platform: rec.platform, entitlement, account: rec.account },
      200,
      cors
    );
  }

  // POST /device/poll (one-time retrieval of cert + refreshToken)
  if (pathname === '/device/poll' && request.method === 'POST') {
    const allowed = await checkRateLimit(env, ip, 'devpoll', 45);
    if (!allowed) return jsonResponse({ ok: false, error: 'Quá nhiều yêu cầu.' }, 429, cors);

    const body = await readJsonSafe(request);
    const deviceCode = String((body && body.deviceCode) || '').trim();
    if (!deviceCode || deviceCode.length < 16) {
      return jsonResponse({ ok: false, error: 'Invalid deviceCode' }, 400, cors);
    }

    const rec = await store.getDeviceCodeByDevice(deviceCode);
    const nowSec = Math.floor(Date.now() / 1000);
    if (!rec || rec.expiresAt <= nowSec) {
      return jsonResponse({ ok: false, status: 'EXPIRED', error: 'Phiên đăng nhập đã hết hạn.' }, 410, cors);
    }
    if (rec.status === 'PENDING') {
      return jsonResponse({ ok: true, status: 'PENDING' }, 200, cors);
    }
    if (rec.status === 'CONSUMED') {
      return jsonResponse({ ok: false, status: 'CONSUMED', error: 'Mã đã được nhận trước đó.' }, 409, cors);
    }

    // Consume immediately so refreshToken is never exposed twice
    const out = {
      ok: true,
      status: 'APPROVED',
      cert: rec.cert || '',
      refreshToken: rec.refreshToken || '',
      account: rec.account || null,
      entitlement: rec.entitlement || { active: false, plan: 'FREE', exp: 0 },
    };
    rec.status = 'CONSUMED';
    rec.cert = '';
    rec.refreshToken = '';
    await store.saveDeviceCode(rec, 120);
    return jsonResponse(out, 200, cors);
  }

  // POST /device/refresh
  if (pathname === '/device/refresh' && request.method === 'POST') {
    const allowed = await checkRateLimit(env, ip, 'devrefresh', 20);
    if (!allowed) return jsonResponse({ ok: false, error: 'Quá nhiều yêu cầu.' }, 429, cors);

    const body = await readJsonSafe(request);
    const hwid = String((body && body.hwid) || '').trim().toUpperCase();
    const refreshToken = String((body && body.refreshToken) || '').trim();
    if (!HWID_RE.test(hwid) || !refreshToken) {
      return jsonResponse({ ok: false, error: 'Invalid credentials' }, 400, cors);
    }

    const dev = await store.getDeviceByHwid(hwid);
    const givenHash = await sha256Hex(refreshToken);
    if (!dev || !timingSafeEqualStr(givenHash, dev.refreshHash)) {
      return jsonResponse({ ok: false, revoked: true, error: 'Thiết bị đã bị gỡ khỏi tài khoản.' }, 403, cors);
    }

    await store.upsertDevice(dev.accountId, { hwid: dev.hwid, platform: dev.platform, refreshHash: dev.refreshHash });
    const account = await store.getAccount(dev.accountId);
    const entitlement = await ensureOwnerEntitlement(env, store, dev.accountId);
    const cert = await mintDeviceCert(env, dev.accountId, dev.hwid, entitlement, limits.certTtlDays);

    return jsonResponse(
      {
        ok: true,
        pro: entitlement.active,
        cert,
        entitlement,
        account: account
          ? {
              id: account.id,
              name: account.displayName || account.primaryEmail || '',
              email: account.primaryEmail || '',
              picture: account.avatarUrl || '',
            }
          : null,
      },
      200,
      cors
    );
  }

  // POST /device/unlink
  if (pathname === '/device/unlink' && request.method === 'POST') {
    const allowed = await checkRateLimit(env, ip, 'devrefresh', 20);
    if (!allowed) return jsonResponse({ ok: false, error: 'Too many requests' }, 429, cors);
    const body = await readJsonSafe(request);
    const hwid = String((body && body.hwid) || '').trim().toUpperCase();
    const refreshToken = String((body && body.refreshToken) || '').trim();
    if (!HWID_RE.test(hwid) || !refreshToken) {
      return jsonResponse({ ok: false, error: 'Invalid credentials' }, 400, cors);
    }
    const dev = await store.getDeviceByHwid(hwid);
    const givenHash = await sha256Hex(refreshToken);
    if (dev && timingSafeEqualStr(givenHash, dev.refreshHash)) {
      await store.removeDevice(dev.accountId, hwid);
      await store.recordDeviceSwap(dev.accountId);
    }
    return jsonResponse({ ok: true }, 200, cors);
  }

  return null;
}
