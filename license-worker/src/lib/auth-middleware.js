/**
 * Unified Auth Middleware: accepts either IDQHS.* Worker session token (Google or Discord)
 * OR a Firebase RS256 ID Token (auto-provisions/loads the corresponding Google account).
 */
import { extractBearerToken, isFirebaseConfigured, verifyFirebaseIdToken } from '../firebase-auth.js';
import { verifySessionToken } from './crypto.js';

export function isAuthRequired(env) {
  const hasDiscord = Boolean(env && env.DISCORD_CLIENT_ID && env.DISCORD_CLIENT_SECRET);
  if (!isFirebaseConfigured(env) && !hasDiscord) return false;
  return String(env.REQUIRE_AUTH_FOR_ORDERS || 'true').trim().toLowerCase() !== 'false';
}

export async function resolveCaller(request, env, store) {
  const hasDiscord = Boolean(env && env.DISCORD_CLIENT_ID && env.DISCORD_CLIENT_SECRET);
  const fbConfigured = isFirebaseConfigured(env);
  if (!fbConfigured && !hasDiscord) {
    return { configured: false, account: null, firebaseUser: null, error: '' };
  }

  const token = extractBearerToken(request);
  if (!token) {
    return { configured: true, account: null, firebaseUser: null, error: 'Vui lòng đăng nhập bằng Google hoặc Discord.' };
  }

  // 1. Unified HMAC session token (works for both Google & Discord login)
  if (token.startsWith('IDQHS.')) {
    const check = await verifySessionToken(env, token);
    if (!check.valid) {
      return { configured: true, account: null, firebaseUser: null, error: check.reason };
    }
    const account = await store.getAccount(check.accountId);
    if (!account) {
      return { configured: true, account: null, firebaseUser: null, error: 'Không tìm thấy tài khoản.' };
    }
    return { configured: true, account, firebaseUser: null, error: '' };
  }

  // 2. Firebase Google ID Token (backwards-compatible direct bearer)
  if (!fbConfigured) {
    return { configured: true, account: null, firebaseUser: null, error: 'Phiên đăng nhập không hợp lệ.' };
  }
  const fb = await verifyFirebaseIdToken(token, String(env.FIREBASE_PROJECT_ID).trim());
  if (!fb.valid) {
    return { configured: true, account: null, firebaseUser: null, error: fb.reason };
  }
  const { account } = await store.createOrUpdateAccountForIdentity({
    provider: 'google',
    subject: fb.user.uid,
    email: fb.user.email,
    name: fb.user.name,
    picture: fb.user.picture,
  });
  return { configured: true, account, firebaseUser: fb.user, error: '' };
}

export async function ensureOwnerEntitlement(env, store, accountId) {
  if (!accountId) return { active: false, plan: 'FREE', exp: 0 };
  const ownerEmails = new Set(
    String((env && env.OWNER_EMAILS) || '')
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean)
  );
  const adminDiscordIds = new Set(
    String((env && env.ADMIN_DISCORD_USER_IDS) || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
  );
  const cur = await store.getEntitlement(accountId);
  if (cur.active && cur.exp === 0) return cur;

  if (ownerEmails.size === 0 && adminDiscordIds.size === 0) return cur;

  const account = await store.getAccount(accountId);
  const identities = await store.listIdentities(accountId);
  const emailMatch =
    (account && account.primaryEmail && ownerEmails.has(String(account.primaryEmail).trim().toLowerCase())) ||
    identities.some((i) => i.email && ownerEmails.has(String(i.email).trim().toLowerCase()));
  const discordMatch = identities.some(
    (i) => i.provider === 'discord' && adminDiscordIds.has(String(i.subject || '').trim())
  );

  if (emailMatch || discordMatch) {
    return store.syncEntitlementFromLicense(accountId, 'OWNER_LIFETIME', 0);
  }
  return cur;
}
