/**
 * Cloudflare Worker — Account-Based Pro (Google + Discord), Device Login,
 * ZaloPay/Phone Auto-Pay, Discord Interactive Approval Buttons & Ed25519 License Server.
 * Zero external runtime dependencies.
 */
import { signProLicense } from './lib/crypto.js';
import { createStore } from './lib/db.js';
import { corsHeaders, jsonResponse } from './lib/http.js';
import { handleAdminRoutes } from './routes/admin.js';
import { handleAuthRoutes } from './routes/auth.js';
import { handleDeviceRoutes } from './routes/device.js';
import { handleOrderRoutes } from './routes/orders.js';
import { handleWebhookRoutes } from './routes/webhooks.js';

export { signProLicense };

export default {
  async fetch(request, env, ctx) {
    const cors = corsHeaders(request, env);
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: cors });
    }

    const url = new URL(request.url);
    const pathname = url.pathname.replace(/\/+$/, '') || '/';
    const ip = String(request.headers.get('CF-Connecting-IP') || 'unknown');

    if (pathname === '/health' && request.method === 'GET') {
      const store = createStore(env);
      return jsonResponse({ ok: true, service: 'idqh-license-worker', store: store.mode }, 200, cors);
    }

    const store = createStore(env);
    const handlers = [
      handleAuthRoutes,
      handleDeviceRoutes,
      handleOrderRoutes,
      handleWebhookRoutes,
      handleAdminRoutes,
    ];
    for (const handler of handlers) {
      const res = await handler(request, env, store, pathname, url, ip, cors, ctx);
      if (res) return res;
    }

    return jsonResponse({ ok: false, error: 'Not found' }, 404, cors);
  },
};
