/**
 * Authentication & Account routes:
 *   POST   /auth/firebase           Exchange Firebase ID Token -> unified IDQHS.* session
 *   GET    /auth/discord/start      Redirect to Discord OAuth2 (PKCE + HMAC state, supports ?link_session=)
 *   GET    /auth/discord/callback   Handle Discord callback, mint session or link to existing account
 *   GET    /me                      Return profile, linked identities, Pro entitlement, devices, orders
 *   POST   /me/devices/remove       Unlink a device from the signed-in account
 *   DELETE /me/devices/:hwid        Unlink a device from the signed-in account
 */
import { extractBearerToken, isFirebaseConfigured, verifyFirebaseIdToken } from '../firebase-auth.js';
import { ensureOwnerEntitlement, resolveCaller } from '../lib/auth-middleware.js';
import {
  randomBase64Url,
  sha256Base64Url,
  signOAuthState,
  signSessionToken,
  verifyOAuthState,
  verifySessionToken,
} from '../lib/crypto.js';
import { checkRateLimit, getPublicSiteUrl, HWID_RE, jsonResponse, readJsonSafe } from '../lib/http.js';

function sanitizeIdentities(list) {
  return (list || []).map((i) => ({
    provider: i.provider,
    email: i.email || '',
    displayName: i.displayName || '',
    avatarUrl: i.avatarUrl || '',
    linkedAt: i.linkedAt,
  }));
}

function redirectToSite(env, fragmentParams) {
  const base = getPublicSiteUrl(env);
  const hash = new URLSearchParams(fragmentParams).toString();
  return new Response(null, {
    status: 302,
    headers: {
      Location: `${base}#${hash}`,
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
    },
  });
}

export async function handleAuthRoutes(request, env, store, pathname, url, ip, cors) {
  // POST /auth/firebase -> exchange Firebase ID token for unified IDQH_SESSION
  if (pathname === '/auth/firebase' && request.method === 'POST') {
    const allowed = await checkRateLimit(env, ip, 'auth', 20);
    if (!allowed) return jsonResponse({ ok: false, error: 'Quá nhiều yêu cầu, vui lòng thử lại sau.' }, 429, cors);
    if (!isFirebaseConfigured(env)) {
      return jsonResponse({ ok: false, error: 'Firebase Auth chưa được cấu hình.' }, 503, cors);
    }
    const fbToken = extractBearerToken(request);
    if (!fbToken) return jsonResponse({ ok: false, error: 'Thiếu Firebase ID token.' }, 401, cors);
    const check = await verifyFirebaseIdToken(fbToken, String(env.FIREBASE_PROJECT_ID).trim());
    if (!check.valid) return jsonResponse({ ok: false, error: check.reason }, 401, cors);

    const { account } = await store.createOrUpdateAccountForIdentity({
      provider: 'google',
      subject: check.user.uid,
      email: check.user.email,
      name: check.user.name,
      picture: check.user.picture,
    });
    const sessionToken = await signSessionToken(env, account.id, 3600);
    const identities = await store.listIdentities(account.id);
    const entitlement = await ensureOwnerEntitlement(env, store, account.id);
    return jsonResponse(
      { ok: true, sessionToken, account, identities: sanitizeIdentities(identities), entitlement },
      200,
      cors
    );
  }

  // GET /auth/discord/start
  if (pathname === '/auth/discord/start' && request.method === 'GET') {
    const allowed = await checkRateLimit(env, ip, 'auth', 20);
    if (!allowed) return jsonResponse({ ok: false, error: 'Too many requests' }, 429, cors);
    const clientId = String(env.DISCORD_CLIENT_ID || '').trim();
    const redirectUri = String(env.DISCORD_REDIRECT_URI || '').trim();
    if (!clientId || !redirectUri) {
      return jsonResponse({ ok: false, error: 'Đăng nhập Discord chưa được cấu hình trên máy chủ.' }, 503, cors);
    }

    let linkAccountId = '';
    const linkTok = url.searchParams.get('link_session') || '';
    if (linkTok) {
      const check = await verifySessionToken(env, linkTok);
      if (!check.valid) return jsonResponse({ ok: false, error: 'Phiên liên kết không hợp lệ.' }, 401, cors);
      linkAccountId = check.accountId;
    }

    const verifier = randomBase64Url(32);
    const challenge = await sha256Base64Url(verifier);
    const state = await signOAuthState(env, { verifier, linkAccountId }, 600);

    const authorizeUrl = new URL('https://discord.com/api/oauth2/authorize');
    authorizeUrl.searchParams.set('client_id', clientId);
    authorizeUrl.searchParams.set('response_type', 'code');
    authorizeUrl.searchParams.set('redirect_uri', redirectUri);
    authorizeUrl.searchParams.set('scope', 'identify email');
    authorizeUrl.searchParams.set('state', state);
    authorizeUrl.searchParams.set('code_challenge', challenge);
    authorizeUrl.searchParams.set('code_challenge_method', 'S256');
    authorizeUrl.searchParams.set('prompt', 'consent');

    return new Response(null, {
      status: 302,
      headers: { Location: authorizeUrl.toString(), 'Cache-Control': 'no-store' },
    });
  }

  // GET /auth/discord/callback
  if (pathname === '/auth/discord/callback' && request.method === 'GET') {
    const allowed = await checkRateLimit(env, ip, 'auth', 20);
    if (!allowed) return redirectToSite(env, { authError: 'rate_limited' });

    const code = String(url.searchParams.get('code') || '').trim();
    const stateStr = String(url.searchParams.get('state') || '').trim();
    const errParam = String(url.searchParams.get('error') || '').trim();
    if (errParam) return redirectToSite(env, { authError: 'discord_cancelled' });
    if (!code || !stateStr) return redirectToSite(env, { authError: 'missing_code' });

    const state = await verifyOAuthState(env, stateStr);
    if (!state || !state.verifier) return redirectToSite(env, { authError: 'invalid_state' });

    const clientId = String(env.DISCORD_CLIENT_ID || '').trim();
    const clientSecret = String(env.DISCORD_CLIENT_SECRET || '').trim();
    const redirectUri = String(env.DISCORD_REDIRECT_URI || '').trim();
    if (!clientId || !clientSecret || !redirectUri) {
      return redirectToSite(env, { authError: 'discord_unconfigured' });
    }

    try {
      const tokRes = await fetch('https://discord.com/api/oauth2/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          client_id: clientId,
          client_secret: clientSecret,
          grant_type: 'authorization_code',
          code,
          redirect_uri: redirectUri,
          code_verifier: state.verifier,
        }),
      });
      if (!tokRes.ok) return redirectToSite(env, { authError: 'token_exchange_failed' });
      const tokData = await tokRes.json();
      if (!tokData || !tokData.access_token) return redirectToSite(env, { authError: 'no_access_token' });

      const userRes = await fetch('https://discord.com/api/v10/users/@me', {
        headers: { Authorization: `Bearer ${tokData.access_token}` },
      });
      if (!userRes.ok) return redirectToSite(env, { authError: 'profile_fetch_failed' });
      const du = await userRes.json();
      if (!du || !du.id) return redirectToSite(env, { authError: 'invalid_profile' });

      const avatarUrl = du.avatar ? `https://cdn.discordapp.com/avatars/${du.id}/${du.avatar}.png` : '';
      const displayName = String(du.global_name || du.username || 'Discord User').trim().slice(0, 80);
      const email = du.verified ? String(du.email || '').trim().toLowerCase() : '';

      let targetAccountId = '';
      if (state.linkAccountId) {
        const linked = await store.linkIdentityToAccount(state.linkAccountId, {
          provider: 'discord',
          subject: String(du.id),
          email,
          name: displayName,
          picture: avatarUrl,
        });
        if (!linked.ok) {
          return redirectToSite(env, { authError: linked.conflict ? 'already_linked' : 'link_failed' });
        }
        targetAccountId = state.linkAccountId;
      } else {
        const { account } = await store.createOrUpdateAccountForIdentity({
          provider: 'discord',
          subject: String(du.id),
          email,
          name: displayName,
          picture: avatarUrl,
        });
        targetAccountId = account.id;
      }

      await ensureOwnerEntitlement(env, store, targetAccountId);
      const sessionToken = await signSessionToken(env, targetAccountId, 3600);
      return redirectToSite(env, { session: sessionToken });
    } catch (_) {
      return redirectToSite(env, { authError: 'discord_error' });
    }
  }

  // GET /me
  if (pathname === '/me' && request.method === 'GET') {
    const allowed = await checkRateLimit(env, ip, 'me', 30);
    if (!allowed) return jsonResponse({ ok: false, error: 'Quá nhiều yêu cầu.' }, 429, cors);
    const auth = await resolveCaller(request, env, store);
    if (!auth.configured) return jsonResponse({ ok: false, error: 'Đăng nhập chưa được cấu hình.' }, 503, cors);
    if (!auth.account) return jsonResponse({ ok: false, error: auth.error || 'Unauthorized' }, 401, cors);

    const identities = await store.listIdentities(auth.account.id);
    const entitlement = await ensureOwnerEntitlement(env, store, auth.account.id);
    const devices = (await store.listDevices(auth.account.id)).map((d) => ({
      hwid: d.hwid,
      platform: d.platform,
      lastSeen: d.lastSeen,
      createdAt: d.createdAt,
    }));
    const rawOrders = await store.listOrdersByOwner(auth.account.id);
    // Merge legacy Firebase uid orders if different key
    const fbUid = auth.firebaseUser ? auth.firebaseUser.uid : '';
    const extraOrders = fbUid ? await store.listOrdersByOwner(fbUid) : [];
    const mergedMap = new Map();
    for (const o of [...rawOrders, ...extraOrders]) {
      if (o && o.code && !mergedMap.has(o.code)) mergedMap.set(o.code, o);
    }
    const orders = Array.from(mergedMap.values())
      .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')))
      .map((o) => ({
        orderCode: o.code,
        status: o.status,
        plan: o.plan,
        planLabel: o.planLabel,
        amount: o.amount,
        hwid: o.hwid || '',
        exp: o.exp || 0,
        createdAt: o.createdAt,
        paidAt: o.paidAt || null,
        licenseKey: o.status === 'PAID' ? o.licenseKey || '' : '',
      }));

    return jsonResponse(
      {
        ok: true,
        account: auth.account,
        identities: sanitizeIdentities(identities),
        entitlement,
        devices,
        orders,
      },
      200,
      cors
    );
  }

  // POST /me/devices/remove or DELETE /me/devices/:hwid
  if (
    (pathname === '/me/devices/remove' && request.method === 'POST') ||
    (pathname.startsWith('/me/devices/') && request.method === 'DELETE')
  ) {
    const allowed = await checkRateLimit(env, ip, 'me', 20);
    if (!allowed) return jsonResponse({ ok: false, error: 'Quá nhiều yêu cầu.' }, 429, cors);
    const auth = await resolveCaller(request, env, store);
    if (!auth.account) return jsonResponse({ ok: false, error: auth.error || 'Unauthorized' }, 401, cors);

    let hwid = '';
    if (request.method === 'DELETE') {
      hwid = decodeURIComponent(pathname.slice('/me/devices/'.length)).trim().toUpperCase();
    } else {
      const body = await readJsonSafe(request);
      hwid = String((body && body.hwid) || '').trim().toUpperCase();
    }
    if (!HWID_RE.test(hwid)) {
      return jsonResponse({ ok: false, error: 'Mã HWID không hợp lệ.' }, 400, cors);
    }
    const removed = await store.removeDevice(auth.account.id, hwid);
    if (removed) {
      await store.recordDeviceSwap(auth.account.id);
    }
    return jsonResponse({ ok: true, removed, hwid }, 200, cors);
  }

  return null;
}
