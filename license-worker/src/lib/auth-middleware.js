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
