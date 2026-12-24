(() => {
  'use strict';

  // Only execute inside main Discord app frames (never popouts, overlay, splash, or about:blank)
  if (!/^https:\/\/(?:canary\.|ptb\.)?discord(?:app)?\.com\//i.test(location.href)) return;
  if (/\/(?:popout|overlay)(?:-[^/?#]*|\/|\?|$)/i.test(location.pathname) || /discord overlay/i.test(document.title || '')) return;
  const rootEl = document.documentElement;
  if (!rootEl) return;

  const LEGACY_SYMS = [Symbol.for('agy.ui.qhub.v122'), Symbol.for('agy.ui.qhub.v130')];
  const GUARD_SYM = Symbol.for('agy.ui.qhub.v131');
  const TEST_TIMING_SYM = Symbol.for('agy.ui.qhub.test_timings');
  const RELAY_SYM = Symbol.for('agy.ui.qhub.relay');
  const INSTANCE_ID = `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  const internalFluxEvents = new WeakSet();

  if (rootEl[GUARD_SYM] && typeof rootEl[GUARD_SYM].ping === 'function') {
    rootEl[GUARD_SYM].ping();
    return;
  }
  for (const oldSym of LEGACY_SYMS) {
    try {
      if (rootEl[oldSym] && typeof rootEl[oldSym].dispose === 'function') rootEl[oldSym].dispose();
      delete rootEl[oldSym];
    } catch (_) {}
  }

  const isDiscordNativeHost = Boolean(typeof window === 'object' && window && window.DiscordNative);
  const rawTestTimings = (typeof window === 'object' && window && window[TEST_TIMING_SYM]) || null;
  const fastCfg = isDiscordNativeHost ? null : rawTestTimings;
  let pendingTamperReason = isDiscordNativeHost && rawTestTimings ? 'test_timings_injection' : '';

  const TIMINGS = Object.freeze({
    enrollSpacingMs: (fastCfg && fastCfg.enrollSpacingMs) || 1800,
    antiBusyEnrollMs: fastCfg ? Number(fastCfg.antiBusyEnrollMs ?? 5) : 9500,
    antiBusyWaveSize: fastCfg ? Number(fastCfg.antiBusyWaveSize ?? 3) : 3,
    antiBusyWaveRestMs: fastCfg ? Number(fastCfg.antiBusyWaveRestMs ?? 20) : 55000,
    videoSpeedSec: 10,
    videoIntervalMs: (fastCfg && fastCfg.videoIntervalMs) || 10000,
    videoMaxFutureSec: 10,
    activityIntervalMs: (fastCfg && fastCfg.activityIntervalMs) || 60000,
    gamePollMs: (fastCfg && fastCfg.gamePollMs) || 15000,
    backupHeartbeatAfterMs: (fastCfg && fastCfg.backupHeartbeatAfterMs) || 66000,
    streamStallSkipMs: (fastCfg && fastCfg.streamStallSkipMs) || 150000,
    sweepDelayMs: (fastCfg && fastCfg.sweepDelayMs) || 2500,
    retryBaseMs: (fastCfg && fastCfg.retryBaseMs) || 2000,
    requestTimeoutMs: 15000,
    maxVideoConcurrency: 3,
    maxActivityConcurrency: 1,
  });

  const IDS = Object.freeze({ style: 'agy-qhub-style', dock: 'agy-qhub-dock', panel: 'agy-qhub-panel', pill: 'agy-qhub-pill' });
  const KEYS = Object.freeze({
    autopilot: 'agy_ui_qhub_autopilot_v1',
    continuous: 'agy_ui_qhub_continuous_v1',
    gameConc: 'agy_ui_qhub_game_conc_v1',
    achBypass: 'agy_ui_qhub_ach_bypass_v1',
    antiBusy: 'agy_ui_qhub_antibusy_v1',
    daily: 'agy_ui_qhub_daily_v1',
    sponsorCache: 'agy_ui_qhub_sponsor_v1',
    honeypot: 'agy_ui_qhub_license_v1_active',
    secFallback: 'agy_ui_qhub_sec_v2',
  });
  const AUTO_SUPPORTED_TASKS = Object.freeze([
    'WATCH_VIDEO', 'WATCH_VIDEO_ON_MOBILE', 'PLAY_ON_DESKTOP', 'PLAY_ACTIVITY', 'STREAM_ON_DESKTOP', 'ACHIEVEMENT_IN_ACTIVITY',
  ]);
  const ALL_KNOWN_TASKS = Object.freeze([...AUTO_SUPPORTED_TASKS, 'ACHIEVEMENT_IN_GAME']);

  const SPONSOR_URL = 'https://ganznosuy.github.io/in-discord-quest-helper/ads.json';
  const DEFAULT_WORKER_API = 'https://idqh-license-worker.vuongvanan1904.workers.dev';
  const PUBLIC_SPKI_B64 = 'MCowBQYDK2VwAyEAKXnseICS2jXP4JUV6RkTTwKfcC75B8tzi9Uog/KpoB0=';
  const MAX_BYPASS_STRIKES = 5;
  const ALLOWED_LICENSE_ENDPOINT_RE = /^https:\/\/[a-z0-9.-]*vuongvanan1904\.workers\.dev(?:\/[^\s?#]*)?$/i;
  const ALLOWED_SPONSOR_URL_RE = /^https:\/\/(?:ganznosuy\.github\.io\/|github\.com\/GanZnosuy\/)/i;
  const DEFAULT_SPONSOR = Object.freeze({
    enabled: true,
    label: 'PRO',
    text: '👑 Nâng cấp Pro: Tự động Mốc Activity · Không giới hạn quest/ngày · Tắt sạch quảng cáo',
    cta: 'Nâng cấp Pro ↗',
    url: 'https://ganznosuy.github.io/in-discord-quest-helper/#pro',
    freeDailyLimit: 5,
    maxBypassStrikes: 5,
    blockedHwids: Object.freeze([]),
    interstitial: Object.freeze({
      enabled: true,
      chance: 0.45,
      cooldownSec: 120,
      waitSec: 15,
      headline: 'NÂNG CẤP PRO NGAY — KHÔNG CHỜ ĐỢI',
      subtext: 'Mở khóa không giới hạn nhiệm vụ/ngày, tự động hoàn thành Mốc Activity (700 Orbs/quest) và tắt 100% quảng cáo.',
      url: 'https://ganznosuy.github.io/in-discord-quest-helper/#pro',
    }),
    licenseEndpoint: '',
  });

  function todayDateKey() {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }

  const state = {
    disposed: false, stopEpoch: 0, bootAttempts: 0, bootTimer: null, mods: null,
    panelOpen: false, activeTab: 'todo', quests: [], orbsBalance: null, loading: false,
    statusText: 'Sẵn sàng', autoPilot: false, autoPilotTimer: null, achievementBypass: true,
    antiBusyShield: fastCfg ? Boolean(fastCfg.antiBusyShield) : true,
    discordCooldownUntil: 0, discordCooldownReason: '', antiBusyWaveCount: 0,
    licenseDrawerOpen: false, licenseInputMsg: '', deviceLoginCode: '',
    sec: {
      hwid: fastCfg ? 'IDQH-0000-TEST-0000' : 'IDQH-LOCAL-INIT',
      locked: false, lockReason: '', strikes: 0, maxStrikes: MAX_BYPASS_STRIKES,
      pro: false, plan: 'FREE', exp: 0, dailyDate: todayDateKey(), dailyCount: 0,
      googleProfile: null, deviceAccount: null, hasRefreshToken: false,
    },
    adBreak: null, lastAdBreakAt: 0, gameConcurrency: 1, continuousMode: false,
    queueAbort: false, sweepRunning: false,
    videoQueue: [], activityQueue: [], gameQueue: [],
    videoWorkers: 0, activityWorkers: 0, gameWorkers: 0,
    activeTasks: new Map(), skippedQuests: new Map(), idleResolvers: new Set(),
    lastRenderSig: '', simSearch: '', uiTimer: null, tombstoneTimer: null,
    spoof: {
      hooksInstalled: false, games: new Map(), tombstones: new Map(),
      origRunningMethods: null, pendingPidInfo: null,
      origGetStreamerActiveStreamMetadata: null, hadOwnStreamMeta: false,
      origDispatch: null, hadOwnDispatch: false,
      origSetObservedGamesCallback: null, hadOwnObservedCb: false,
      broadPatched: [], hbSuccessFn: null,
    },
  };

  let sponsorLoaded = false;
  let sponsorConfig = DEFAULT_SPONSOR;
  let importedVerifyKeyPromise = null;
  let devicePollTimer = null;
  let antiBusyResumeTimer = null;
  let activeAdVideoUrl = '';
  let refreshInFlight = null;
  let enrollChain = Promise.resolve();
  let lastEnrollAt = 0;

  try {
    state.autoPilot = localStorage.getItem(KEYS.autopilot) === '1';
    const savedAch = localStorage.getItem(KEYS.achBypass);
    if (savedAch !== null) state.achievementBypass = savedAch === '1';
    if (!fastCfg) {
      const savedAb = localStorage.getItem(KEYS.antiBusy);
      if (savedAb !== null) state.antiBusyShield = savedAb === '1';
    }
    const savedConc = Number(localStorage.getItem(KEYS.gameConc) || '1');
    if (savedConc === 1 || savedConc === 2) state.gameConcurrency = savedConc;
    state.continuousMode = sessionStorage.getItem(KEYS.continuous) === '1';
  } catch (_) {}

  // ==================== UNTHROTTLED WORKER CLOCK ====================
  const bgClock = (() => {
    const waiters = new Set();
    let worker = null;
    let fallbackInterval = null;

    const stopFallback = () => {
      if (fallbackInterval !== null) {
        clearInterval(fallbackInterval);
        fallbackInterval = null;
      }
    };
    const pulse = () => {
      const now = Date.now();
      for (const w of [...waiters]) {
        if (w.cancelled() || now >= w.deadline) {
          waiters.delete(w);
          w.finish();
        }
      }
      if (waiters.size === 0) stopFallback();
    };
    const ensureFallback = () => {
      if (!worker && fallbackInterval === null && waiters.size > 0 && !state.disposed) {
        fallbackInterval = setInterval(pulse, 1000);
        if (fallbackInterval && typeof fallbackInterval.unref === 'function') fallbackInterval.unref();
      }
    };

    try {
      if (typeof Worker === 'function' && typeof Blob === 'function' && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
        const blob = new Blob(['let t=null;onmessage=e=>{clearInterval(t);if(e.data>0)t=setInterval(()=>postMessage(1),e.data);};'], { type: 'application/javascript' });
        const url = URL.createObjectURL(blob);
        worker = new Worker(url);
        try { URL.revokeObjectURL(url); } catch (_) {}
        worker.onmessage = pulse;
        worker.postMessage(1000);
      }
    } catch (_) {
      worker = null;
    }

    return {
      sleep(ms, isCancelledFn) {
        const dur = Math.max(0, Number(ms) || 0);
        const cancelled = typeof isCancelledFn === 'function' ? isCancelledFn : () => state.disposed;
        if (dur === 0 || cancelled()) return Promise.resolve();
        return new Promise((resolve) => {
          let settled = false;
          let timer = null;
          const finish = () => {
            if (settled) return;
            settled = true;
            if (timer !== null) clearTimeout(timer);
            waiters.delete(entry);
            if (waiters.size === 0) stopFallback();
            resolve();
          };
          const entry = { deadline: Date.now() + dur, cancelled, finish };
          waiters.add(entry);
          ensureFallback();
          timer = setTimeout(finish, dur);
        });
      },
      wakeCancelled: pulse,
      hasFallbackTimer: () => fallbackInterval !== null,
      dispose() {
        for (const w of [...waiters]) w.finish();
        waiters.clear();
        stopFallback();
        if (worker) {
          try { worker.postMessage(0); worker.terminate(); } catch (_) {}
          worker = null;
        }
      },
    };
  })();

  // ==================== STACK SANITIZER ====================
  let stackGuardDepth = 0, savedHadOwnPrepare = false, savedPrevPrepare, cachedFallbackAssetUrl = '';

  function getFallbackDiscordAssetFrame() {
    if (cachedFallbackAssetUrl) return cachedFallbackAssetUrl;
    try {
      const scripts = document.scripts || [];
      for (let i = 0; i < scripts.length; i++) {
        const src = String((scripts[i] && scripts[i].src) || '');
        if (/^https:\/\/(?:canary\.|ptb\.)?discord(?:app)?\.com\/assets\//i.test(src)) {
          return (cachedFallbackAssetUrl = `    at ${src}:1:1`);
        }
      }
    } catch (_) {}
    return (cachedFallbackAssetUrl = '    at https://discord.com/assets/web.js:1:1');
  }

  function cleanPrepareStackTrace(err, structured) {
    try {
      if (Array.isArray(structured)) {
        const cleanFrames = structured.filter((f) => /^https:\/\/(?:canary\.|ptb\.)?discord(?:app)?\.com\/assets\//i.test(String((f && f.getFileName && f.getFileName()) || '')));
        const header = `${err && err.name ? err.name : 'Error'}${err && err.message ? ': ' + err.message : ''}`;
        return header + '\n' + (cleanFrames.length ? cleanFrames.map((f) => '    at ' + String(f)).join('\n') : getFallbackDiscordAssetFrame());
      }
    } catch (_) {}
    return typeof savedPrevPrepare === 'function' ? savedPrevPrepare(err, structured) : String((err && err.stack) || 'Error');
  }

  async function withCleanDiscordStack(fn) {
    if (stackGuardDepth === 0) {
      savedHadOwnPrepare = Object.prototype.hasOwnProperty.call(Error, 'prepareStackTrace');
      savedPrevPrepare = Error.prepareStackTrace;
      Error.prepareStackTrace = cleanPrepareStackTrace;
    }
    stackGuardDepth++;
    try { return await fn(); } finally {
      stackGuardDepth = Math.max(0, stackGuardDepth - 1);
      if (stackGuardDepth === 0) {
        if (savedHadOwnPrepare) Error.prepareStackTrace = savedPrevPrepare;
        else delete Error.prepareStackTrace;
        savedPrevPrepare = undefined;
      }
    }
  }

  // ==================== NETWORK, HTTP HELPERS & ANTI-BLOCK GUARD ====================
  function withTimeout(promise, ms, label) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`${label || 'Request'} timed out after ${ms}ms`)), ms);
      Promise.resolve(promise).then(
        (v) => { clearTimeout(timer); resolve(v); },
        (e) => { clearTimeout(timer); reject(e); }
      );
    });
  }

  function getDiscordSaysRelay() {
    try {
      const r = typeof window === 'object' && window && window[RELAY_SYM];
      if (r && r.url && r.token) return r;
    } catch (_) {}
    return null;
  }

  async function postJson(url, body, headers = {}, label = 'HTTP POST', timeoutMs = TIMINGS.requestTimeoutMs) {
    const r = await withTimeout(
      fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body || {}) }),
      timeoutMs,
      label
    );
    const data = await r.json().catch(() => ({}));
    return { ok: r.ok, status: r.status, data };
  }

  async function relayPost(path, body = {}, label = path, timeoutMs = TIMINGS.requestTimeoutMs) {
    const relay = getDiscordSaysRelay();
    if (!relay || typeof fetch !== 'function') return null;
    return postJson(`${relay.url}${path}`, body, { 'X-Agy-Relay-Token': relay.token }, label, timeoutMs);
  }

  const antiBlock = { strikes: 0, cooldownUntil: 0, lastReason: '' };
  const isProAntiBusyActive = () => Boolean(isProActive() && state.antiBusyShield);

  function parseFutureTimestamp(raw) {
    if (!raw) return 0;
    if (typeof raw === 'number' && Number.isFinite(raw)) {
      const ms = raw > 1e12 ? raw : raw * 1000;
      return ms > Date.now() ? ms : 0;
    }
    if (typeof raw === 'string') {
      const ms = Date.parse(raw);
      if (Number.isFinite(ms) && ms > Date.now()) return ms;
    }
    return 0;
  }

  function detectDiscordBusyCooldown(mods, errOrBody) {
    const now = Date.now();
    // 1. Inspect QuestsStore if provided
    const qs = mods && mods.QuestsStore;
    if (qs) {
      try {
        const direct = qs.questEnrollmentBlockedUntil || qs.enrollmentBlockedUntil ||
          (typeof qs.getQuestEnrollmentBlockedUntil === 'function' ? qs.getQuestEnrollmentBlockedUntil() : null);
        const ms = parseFutureTimestamp(direct);
        if (ms > now) return ms;
      } catch (_) {}
    }
    // 2. Inspect API response or error payload
    if (errOrBody && typeof errOrBody === 'object') {
      const body = (errOrBody.body && typeof errOrBody.body === 'object') ? errOrBody.body : errOrBody;
      const explicit = parseFutureTimestamp(body.quest_enrollment_blocked_until || body.enrollment_blocked_until);
      if (explicit > now) return explicit;
      const msg = String(body.message || body.error || errOrBody.message || '').toLowerCase();
      if (/bận rộn|too many quests|enrollment.*limit|quest.*cooldown|busy/.test(msg)) {
        const retrySec = Number(body.retry_after ?? body.retryAfter ?? errOrBody.retry_after ?? 0);
        return now + (Number.isFinite(retrySec) && retrySec > 0 ? Math.min(86400, retrySec) * 1000 : 3600 * 1000);
      }
    }
    return 0;
  }

  function armDiscordCooldown(untilMs, reason) {
    if (!Number.isFinite(untilMs) || untilMs <= Date.now()) return;
    state.discordCooldownUntil = Math.max(state.discordCooldownUntil, untilMs);
    state.discordCooldownReason = reason || 'Discord tạm giới hạn nhận nhiệm vụ mới ("Bạn bận rộn quá!")';
    if (isProAntiBusyActive() && !state.disposed) {
      if (antiBusyResumeTimer !== null) clearTimeout(antiBusyResumeTimer);
      const waitMs = Math.min(2147483000, Math.max(1000, state.discordCooldownUntil - Date.now() + 1500));
      antiBusyResumeTimer = setTimeout(() => {
        antiBusyResumeTimer = null;
        if (state.disposed) return;
        if (Date.now() >= state.discordCooldownUntil) {
          state.discordCooldownUntil = 0;
          state.discordCooldownReason = '';
          if (isProAntiBusyActive() && !state.sweepRunning) {
            state.statusText = '🛡️ Đã hết thời gian chờ Discord — Pro tự động chạy tiếp!';
            runAllPendingQuests();
          }
          renderUI();
        }
      }, waitMs);
      if (antiBusyResumeTimer && typeof antiBusyResumeTimer.unref === 'function') antiBusyResumeTimer.unref();
    }
    state.lastRenderSig = '';
    renderUI();
  }

  function classifyDiscordBlockError(err) {
    if (!err || typeof err !== 'object') return '';
    if (detectDiscordBusyCooldown(null, err) > 0) {
      return 'Discord báo "Bạn bận rộn quá!" — tạm nghỉ chờ mở khóa';
    }
    const st = Number(err.status ?? err.statusCode ?? (err.body && err.body.status) ?? 0);
    const code = Number((err.body && err.body.code) ?? err.code ?? 0);
    const body = err.body && typeof err.body === 'object' ? err.body : null;
    const msg = String((body && (body.message || body.error)) || err.message || '').toLowerCase();
    if (body && (body.captcha_key || body.captcha_sitekey)) {
      return 'Discord yêu cầu xác minh Captcha — dừng gửi tự động để tránh bị khóa';
    }
    if (code === 50165) return 'Activity/Quest bị giới hạn độ tuổi hoặc đã bị gỡ';
    if (st === 403 || ((st === 400 || st === 404) && /ineligible|not eligible|unavailable|region|country|cannot enroll|forbidden/.test(msg))) {
      return 'Discord báo Không khả dụng (giới hạn vùng/VPN, tài khoản hoặc chưa bật Chia sẻ hoạt động)';
    }
    return '';
  }

  function recordAntiBlockSignal(status, reason) {
    if (status !== 429 && status !== 403) return;
    antiBlock.strikes++;
    antiBlock.lastReason = reason || `HTTP ${status}`;
    if (antiBlock.strikes >= 3) {
      const coolMs = fastCfg
        ? Number(fastCfg.antiBlockCooldownMs || 0)
        : Math.min(180000, 25000 * antiBlock.strikes);
      if (coolMs > 0) antiBlock.cooldownUntil = Math.max(antiBlock.cooldownUntil, Date.now() + coolMs);
    }
  }

  function extractRetryAfterMs(err) {
    if (!err || typeof err !== 'object') return 0;
    const body = err.body && typeof err.body === 'object' ? err.body : null;
    const headers = err.headers && typeof err.headers === 'object' ? err.headers : null;
    const sec = Number((body && (body.retry_after ?? body.retryAfter)) ?? err.retry_after ?? err.retryAfter ?? (headers && (headers['retry-after'] ?? headers['Retry-After'])));
    return Number.isFinite(sec) && sec > 0 ? Math.min(60000, Math.ceil(sec * 1000) + 450) : 0;
  }

  function isRateLimitError(err) {
    if (!err || typeof err !== 'object') return false;
    return Number(err.status ?? err.statusCode ?? (err.body && err.body.status) ?? 0) === 429 || extractRetryAfterMs(err) > 0;
  }

  function isTransientError(err) {
    if (!err) return false;
    if (isRateLimitError(err)) return true;
    const st = Number(err.status ?? err.statusCode ?? 0);
    if ((st >= 500 && st <= 599) || st === 0 || st === 408) return true;
    const msg = String(err.message || err || '').toLowerCase();
    return /timed out|network|fetch|econn|socket/.test(msg);
  }

  async function callWithRetry(label, fn, opts = {}) {
    const maxRetries = opts.maxRetries ?? 6;
    const isCancelled = opts.isCancelled || (() => state.disposed || state.queueAbort);
    let transientFailures = 0, rateLimitHits = 0;

    while (!isCancelled()) {
      const coolLeft = antiBlock.cooldownUntil - Date.now();
      if (coolLeft > 0) {
        state.statusText = `🛡️ Anti-Block: tạm hạ nhiệt ${Math.ceil(coolLeft / 1000)}s...`;
        renderUI();
        await bgClock.sleep(coolLeft, isCancelled);
        if (isCancelled()) break;
      }
      try {
        const res = await withTimeout(withCleanDiscordStack(fn), opts.timeoutMs || TIMINGS.requestTimeoutMs, label);
        antiBlock.strikes = 0;
        antiBlock.lastReason = '';
        return res;
      } catch (err) {
        if (isCancelled()) throw err;
        const blockReason = classifyDiscordBlockError(err);
        if (blockReason) {
          const busyUntil = detectDiscordBusyCooldown(null, err);
          if (busyUntil > 0) armDiscordCooldown(busyUntil, blockReason);
          const st = Number((err && (err.status ?? err.statusCode ?? (err.body && err.body.status))) || 0);
          if (st === 403) recordAntiBlockSignal(403, blockReason);
          const hardErr = err instanceof Error ? err : new Error(blockReason);
          hardErr.hardSkip = true;
          hardErr.blockReason = blockReason;
          if (busyUntil > 0) hardErr.busyUntilMs = busyUntil;
          if (!hardErr.status && st) hardErr.status = st;
          throw hardErr;
        }
        if (isRateLimitError(err) && rateLimitHits < 10) {
          rateLimitHits++;
          recordAntiBlockSignal(429, `HTTP 429 (${label})`);
          const waitMs = Math.max(
            extractRetryAfterMs(err) || TIMINGS.retryBaseMs * Math.min(6, rateLimitHits),
            Math.max(0, antiBlock.cooldownUntil - Date.now())
          );
          state.statusText = `⏳ Discord giới hạn tốc độ (${label}), chờ ${(waitMs / 1000).toFixed(1)}s rồi tự chạy tiếp...`;
          renderUI();
          await bgClock.sleep(waitMs, isCancelled);
          continue;
        }
        if (isTransientError(err) && transientFailures < maxRetries) {
          transientFailures++;
          const backoffMs = Math.min(20000, TIMINGS.retryBaseMs * Math.pow(1.7, transientFailures - 1));
          state.statusText = `🔄 Mạng chập chờn (${label}), thử lại lần ${transientFailures}/${maxRetries}...`;
          renderUI();
          await bgClock.sleep(backoffMs, isCancelled);
          continue;
        }
        throw err;
      }
    }
    throw new Error('Cancelled');
  }

  // ==================== WEBPACK DISCOVERY ====================
  function hasConcreteMethod(candidate, name) {
    const seen = new Set();
    for (let owner = candidate; owner && !seen.has(owner); owner = Object.getPrototypeOf(owner)) {
      seen.add(owner);
      const desc = Object.getOwnPropertyDescriptor(owner, name);
      if (desc) return typeof (desc.get ? Reflect.get(candidate, name) : desc.value) === 'function';
    }
    return false;
  }

  function isRealEnumNumber(obj, key) {
    if (!obj || typeof obj !== 'object') return false;
    try {
      return !Object.hasOwn(obj, 'getRunningGames') && typeof obj[key] === 'number' && Number.isFinite(obj[key]);
    } catch (_) { return false; }
  }

  function discoverModules() {
    if (state.mods && state.mods.QuestsStore && state.mods.api && state.mods.FluxDispatcher) return state.mods;
    if (!Array.isArray(window.webpackChunkdiscord_app)) return null;

    let wpRequire = null;
    try {
      wpRequire = window.webpackChunkdiscord_app.push([[Symbol()], {}, (r) => r]);
      const tail = window.webpackChunkdiscord_app[window.webpackChunkdiscord_app.length - 1];
      if (Array.isArray(tail) && tail[0] && typeof tail[0][0] === 'symbol') window.webpackChunkdiscord_app.pop();
    } catch (_) { return null; }
    if (!wpRequire || !wpRequire.c) return null;

    const mods = {
      wpRequire, FluxDispatcher: null, RunningGameStore: null, QuestsStore: null,
      ApplicationStreamingStore: null, NativeUtils: null, DetectableGameStore: null,
      AdDeliveryStore: null, UserStore: null, api: null,
      actions: { fetchCurrentQuests: null, fetchQuestToDeliver: null, enrollInQuest: null, sendVideoProgress: null, sendHeartbeat: null },
      enums: { questHomeDesktop: 11, questBarPlacement: 1 },
    };
    const apiCandidates = [];

    for (const m of Object.values(wpRequire.c)) {
      const exp = m && m.exports;
      if (!exp) continue;
      const values = [exp];
      if (typeof exp === 'object' || typeof exp === 'function') {
        for (const k of Object.keys(exp)) try { values.push(exp[k]); } catch (_) {}
        for (const k of ['default', 'Ay', 'A']) try { if (exp[k]) values.push(exp[k]); } catch (_) {}
      }
      for (const val of values) {
        if (!val) continue;
        try {
          if (!mods.FluxDispatcher && val.__proto__ && typeof val.__proto__.flushWaitQueue === 'function') mods.FluxDispatcher = val;
          if (!mods.ApplicationStreamingStore && val.__proto__ && typeof val.__proto__.getStreamerActiveStreamMetadata === 'function') mods.ApplicationStreamingStore = val;
          if (!mods.RunningGameStore && typeof val.getRunningGames === 'function') {
            try { if (Array.isArray(val.getRunningGames())) mods.RunningGameStore = val; } catch (_) {}
          }
          if (!mods.QuestsStore && val.__proto__ && typeof val.__proto__.getQuest === 'function') mods.QuestsStore = val;
          if (!mods.AdDeliveryStore && typeof val.getQuestAdDecisionByQuestId === 'function' && !Object.hasOwn(val, 'getRunningGames')) mods.AdDeliveryStore = val;
          if (!mods.UserStore && typeof val.getCurrentUser === 'function' && typeof val.getUser === 'function' && !Object.hasOwn(val, 'getRunningGames')) {
            try { const u = val.getCurrentUser(); if (u === undefined || (u && typeof u.id === 'string')) mods.UserStore = val; } catch (_) {}
          }
          if (!mods.NativeUtils && !Object.hasOwn(val, 'getRunningGames') && typeof val.getDiscordUtils === 'function' && typeof val.setObservedGamesCallback === 'function' && typeof val.setGameCandidateOverrides === 'function') mods.NativeUtils = val;
          if (!mods.DetectableGameStore && typeof val.getDetectableGame === 'function' && typeof val.getGameByExecutable === 'function' && Array.isArray(val.games)) mods.DetectableGameStore = val;
          if (typeof val.get === 'function' && typeof val.post === 'function') apiCandidates.push(val);
          if (isRealEnumNumber(val, 'QUEST_HOME_DESKTOP')) mods.enums.questHomeDesktop = val.QUEST_HOME_DESKTOP;
          if (isRealEnumNumber(val, 'DESKTOP_ACCOUNT_PANEL_AREA')) mods.enums.questBarPlacement = val.DESKTOP_ACCOUNT_PANEL_AREA;
          if (typeof val === 'function') {
            const src = String(val);
            if (!mods.actions.fetchCurrentQuests && src.includes('QUESTS_FETCH_CURRENT_QUESTS_BEGIN')) mods.actions.fetchCurrentQuests = val;
            else if (!mods.actions.fetchQuestToDeliver && src.includes('QUESTS_FETCH_QUEST_TO_DELIVER_BEGIN')) mods.actions.fetchQuestToDeliver = val;
            else if (!mods.actions.enrollInQuest && src.includes('QUESTS_ENROLL_BEGIN')) mods.actions.enrollInQuest = val;
            else if (!mods.actions.sendVideoProgress && src.includes('QUESTS_VIDEO_PROGRESS') && src.includes('timestamp')) mods.actions.sendVideoProgress = val;
            else if (!mods.actions.sendHeartbeat && src.includes('QUESTS_SEND_HEARTBEAT_SUCCESS') && src.includes('QUESTS_HEARTBEAT')) mods.actions.sendHeartbeat = val;
          }
        } catch (_) {}
      }
    }

    mods.api = [...new Set(apiCandidates)].find((c) => {
      try {
        return typeof c === 'object' && !Object.hasOwn(c, 'getRunningGames') && ['get', 'post', 'put', 'patch', 'del'].every((n) => hasConcreteMethod(c, n));
      } catch (_) { return false; }
    }) || null;

    if (!mods.QuestsStore || !mods.FluxDispatcher || !mods.api) return null;
    state.mods = mods;
    return mods;
  }

  // ==================== FINGERPRINT & QUEST PARSING ====================
  function readCurrentAccountId(mods) {
    try {
      const u = mods && mods.UserStore && mods.UserStore.getCurrentUser && mods.UserStore.getCurrentUser();
      return u && typeof u.id === 'string' ? u.id : null;
    } catch (_) { return null; }
  }

  function getCurrentUserId() {
    const mods = discoverModules();
    const uid = readCurrentAccountId(mods);
    if (uid) return uid;
    for (const q of readRawQuestsFromStore()) {
      const fallback = q && q.userStatus && (q.userStatus.userId || q.userStatus.user_id);
      if (fallback) return String(fallback);
    }
    return '';
  }

  function formatTwoSegmentExePath(exePath) {
    return String(exePath || '').trim().toLowerCase().replace(/\\/g, '/').split('/').filter(Boolean).slice(-2).join('/');
  }

  async function synthesizeExecutableFingerprint(applicationId, exePath, realGames) {
    if (typeof crypto === 'undefined' || !crypto.subtle || typeof crypto.subtle.digest !== 'function') return undefined;
    const userId = getCurrentUserId();
    if (!userId) return undefined;

    const enc = new TextEncoder();
    const sha256 = async (txt) => new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(txt)));
    const normPath = formatTwoSegmentExePath(exePath);
    const seed = `${applicationId}:${normPath}`;
    const [xorKey, seedHash] = await Promise.all([sha256(userId + 'https://discord.com/careers'), sha256('seed:' + seed)]);

    let harvestedHw = null;
    if (Array.isArray(realGames)) {
      for (const cand of realGames) {
        if (!cand || typeof cand.executableFingerprint !== 'string' || cand.executableFingerprint.length !== 196) continue;
        try {
          const raw = Uint8Array.from(atob(cand.executableFingerprint), (c) => c.charCodeAt(0));
          if (raw.length === 0x92 && raw[0] === 0x01) {
            const plain = new Uint8Array(0x92);
            plain[0] = raw[0];
            for (let i = 1; i < 0x92; i++) plain[i] = raw[i] ^ xorKey[(i - 1) & 31];
            const pv = new DataView(plain.buffer);
            const flags = plain[1], fsLow = pv.getUint32(0x02, true), fsHigh = pv.getUint32(0x06, true), tds = pv.getUint32(0x0a, true), imgSize = pv.getUint32(0x0e, true);
            if ((flags & 0xfc) === 0 && fsHigh === 0 && fsLow >= 4096 && tds >= 0x386d4380 && tds <= 0x7fffffff && imgSize >= 0x1000 && (imgSize & 0xfff) === 0) {
              harvestedHw = plain.slice(0x32, 0x52);
              break;
            }
          }
        } catch (_) {}
      }
    }

    const sv = new DataView(seedHash.buffer);
    const fileSize = BigInt((20 + (sv.getUint32(0, true) % 120)) * 1024 * 1024 + (sv.getUint32(4, true) % 1024) * 512);
    const timeDateStamp = (1704067200 + (sv.getUint32(8, true) % 55000000)) >>> 0;
    const sizeOfImage = ((0x3800 + (sv.getUint16(12, true) % 0x4000)) * 0x1000) >>> 0;

    const [hPeHeaders, hSections, hCert, hHw] = await Promise.all([
      sha256(`PE_HEADERS_V1:${seed}:${timeDateStamp}:${sizeOfImage}`),
      sha256(`PE_SECTIONS_V1:${seed}:${sizeOfImage}`),
      sha256(`AUTHENTICODE_CERT_V1:${seed}`),
      harvestedHw && harvestedHw.length === 32 ? Promise.resolve(harvestedHw) : sha256(`hw:win32:${navigator.hardwareConcurrency || 16}:${userId}`),
    ]);

    const buf = new Uint8Array(0x92);
    const pv = new DataView(buf.buffer);
    buf[0x00] = 0x01;
    buf[0x01] = normPath.endsWith('.exe') ? 0x03 : 0x01;
    pv.setBigUint64(0x02, fileSize, true);
    pv.setUint32(0x0a, timeDateStamp, true);
    pv.setUint32(0x0e, sizeOfImage, true);
    buf.set(hPeHeaders, 0x12);
    buf.set(hHw, 0x32);
    buf.set(hSections, 0x52);
    buf.set(hCert, 0x72);

    const out = new Uint8Array(0x92);
    out[0] = buf[0];
    for (let i = 1; i < 0x92; i++) out[i] = buf[i] ^ xorKey[(i - 1) & 31];
    let bin = '';
    for (let i = 0; i < out.length; i++) bin += String.fromCharCode(out[i]);
    return btoa(bin);
  }

  function readRawQuestsFromStore() {
    const mods = discoverModules();
    const qMap = mods && mods.QuestsStore && mods.QuestsStore.quests;
    if (!qMap) return [];
    if (Array.isArray(qMap)) return qMap;
    return typeof qMap.values === 'function' ? [...qMap.values()] : typeof qMap === 'object' ? Object.values(qMap) : [];
  }

  function safePatchQuestUserStatus(q, patch) {
    if (!q || typeof q !== 'object' || !patch) return;
    try { q.userStatus = { ...(q.userStatus || {}), ...patch }; } catch (_) {}
  }

  function mergeApiQuestsIntoStore(apiBody) {
    const mods = discoverModules();
    const busyMs = detectDiscordBusyCooldown(mods, apiBody);
    if (busyMs > 0) armDiscordCooldown(busyMs);
    const qMap = mods && mods.QuestsStore && mods.QuestsStore.quests;
    const list = Array.isArray(apiBody) ? apiBody : (apiBody && Array.isArray(apiBody.quests) ? apiBody.quests : null);
    if (!qMap || !list || typeof qMap.get !== 'function' || typeof qMap.set !== 'function') return;
    for (const apiQ of list) {
      if (!apiQ || !apiQ.id) continue;
      const id = String(apiQ.id), existing = qMap.get(id), us = apiQ.user_status || apiQ.userStatus;
      if (existing && us) {
        safePatchQuestUserStatus(existing, {
          ...us,
          enrolledAt: us.enrolledAt || us.enrolled_at || (existing.userStatus && existing.userStatus.enrolledAt) || null,
          completedAt: us.completedAt || us.completed_at || (existing.userStatus && existing.userStatus.completedAt) || null,
          claimedAt: us.claimedAt || us.claimed_at || (existing.userStatus && existing.userStatus.claimedAt) || null,
          progress: us.progress || (existing.userStatus && existing.userStatus.progress) || {},
        });
      } else if (!existing) {
        try { qMap.set(id, apiQ); } catch (_) {}
      }
    }
  }

  function getQueuePositionInfo(questId) {
    for (const [lane, key] of [['video', 'videoQueue'], ['activity', 'activityQueue'], ['game', 'gameQueue']]) {
      const idx = state[key].indexOf(questId);
      if (idx !== -1) return { lane, index: idx + 1 };
    }
    return null;
  }

  function parseQuest(q) {
    if (!q || !q.id || !q.config) return null;
    const cfg = q.config;
    const expIso = cfg.expiresAt || cfg.expires_at;
    const expiresAt = expIso ? new Date(expIso).getTime() : Infinity;
    const expired = Number.isFinite(expiresAt) && expiresAt <= Date.now();
    const tasksObj = (cfg.taskConfigV2 || cfg.task_config_v2 || cfg.taskConfig || cfg.task_config || {}).tasks || {};

    let chosenTask = null;
    for (const tName of ALL_KNOWN_TASKS) {
      if (tasksObj[tName]) { chosenTask = { key: tName, ...tasksObj[tName] }; break; }
    }
    if (!chosenTask) {
      for (const [k, v] of Object.entries(tasksObj)) {
        const tType = (v && v.type) || k;
        if (ALL_KNOWN_TASKS.includes(tType)) { chosenTask = { key: k, ...v, type: tType }; break; }
      }
    }
    if (!chosenTask) {
      const firstKey = Object.keys(tasksObj)[0];
      if (firstKey) chosenTask = { key: firstKey, ...tasksObj[firstKey] };
    }

    const taskKey = chosenTask ? (chosenTask.type || chosenTask.key) : 'UNKNOWN';
    const propKey = chosenTask ? chosenTask.key : taskKey;
    const target = Number((chosenTask && chosenTask.target) || 0) || 1;
    const us = q.userStatus || q.user_status || null;
    const enrolledAt = us && (us.enrolledAt || us.enrolled_at) ? new Date(us.enrolledAt || us.enrolled_at).getTime() : null;
    const completedAt = us && (us.completedAt || us.completed_at) ? new Date(us.completedAt || us.completed_at).getTime() : null;
    const claimedAt = us && (us.claimedAt || us.claimed_at) ? new Date(us.claimedAt || us.claimed_at).getTime() : null;

    let progress = 0;
    if (us && us.progress && typeof us.progress === 'object') {
      if (us.progress[propKey] && typeof us.progress[propKey].value === 'number') progress = us.progress[propKey].value;
      else if (us.progress[taskKey] && typeof us.progress[taskKey].value === 'number') progress = us.progress[taskKey].value;
      else if (!tasksObj[propKey]) {
        const vals = Object.values(us.progress);
        if (vals[0] && typeof vals[0].value === 'number') progress = vals[0].value;
      }
    } else if (us && typeof (us.streamProgressSeconds ?? us.stream_progress_seconds) === 'number') {
      progress = us.streamProgressSeconds ?? us.stream_progress_seconds;
    }

    const idStr = String(q.id);
    const activeRun = state.activeTasks.get(idStr);
    if (activeRun && typeof activeRun.progress === 'number' && activeRun.progress > progress) progress = activeRun.progress;
    if (completedAt) progress = Math.max(progress, target);

    const msgs = cfg.messages || {};
    const questName = msgs.questName || msgs.quest_name || 'Discord Quest';
    const gameTitle = msgs.gameTitle || msgs.game_title || (cfg.application && cfg.application.name) || questName;
    const appId = (chosenTask && chosenTask.applications && chosenTask.applications[0] && chosenTask.applications[0].id) || (cfg.application && cfg.application.id) || idStr;
    const r0 = ((cfg.rewardsConfig || cfg.rewards_config || {}).rewards || [])[0];
    const orbQty = r0 ? Number(r0.orbQuantity ?? r0.orb_quantity ?? 0) : 0;
    const rMsgs = (r0 && r0.messages) || {};
    const rewardLabel = rMsgs.name || rMsgs.nameWithArticle || rMsgs.name_with_article || (orbQty ? `${orbQty} Orbs` : 'Phần thưởng Quest');

    const ineligible = q.ineligible === true || cfg.ineligible === true;
    const supported = !ineligible && AUTO_SUPPORTED_TASKS.includes(taskKey) && (taskKey !== 'ACHIEVEMENT_IN_ACTIVITY' || (state.achievementBypass && isProActive()));
    const queueInfo = getQueuePositionInfo(idStr);

    const isConsoleOnly = taskKey === 'PLAY_ON_XBOX' || taskKey === 'PLAY_ON_PLAYSTATION';
    return {
      id: idStr, raw: q, questName, gameTitle, appId: String(appId), taskKey, supported, ineligible,
      target, progress: Math.min(target, Math.max(0, progress)),
      enrolled: Boolean(enrolledAt), enrolledAt, completed: Boolean(completedAt), claimed: Boolean(claimedAt),
      expired, expiresAt, rewardLabel, orbQty,
      running: Boolean(activeRun), queued: Boolean(queueInfo), queueIndex: queueInfo ? queueInfo.index : 0,
      skipReason:
        state.skippedQuests.get(idStr) ||
        (ineligible
          ? 'Discord báo Không khả dụng'
          : isConsoleOnly
            ? 'Quest độc quyền Console — Discord kiểm tra trực tiếp từ máy chủ Xbox/PSN, không giả lập từ PC được'
            : ''),
    };
  }

  function syncQuestsFromStore() {
    const parsed = [];
    for (const item of readRawQuestsFromStore()) {
      const pq = parseQuest(item);
      if (!pq || (pq.expired && !pq.claimed && !pq.completed)) continue;
      if (pq.completed && state.skippedQuests.has(pq.id)) state.skippedQuests.delete(pq.id);
      parsed.push(pq);
    }
    const rank = (x) => (x.running ? 0 : x.queued ? 1 : !x.completed ? 2 : !x.claimed ? 3 : 4);
    parsed.sort((a, b) => rank(a) - rank(b) || (a.queued && b.queued ? a.queueIndex - b.queueIndex : (b.orbQty || 0) - (a.orbQty || 0)));
    state.quests = parsed;
    renderUI();
    return parsed;
  }

  async function refreshAllData(silent = false) {
    if (refreshInFlight) return refreshInFlight;
    const mods = discoverModules();
    if (!mods) return;
    refreshInFlight = (async () => {
      if (!silent) { state.loading = true; state.statusText = 'Đang đồng bộ danh sách Quest & Orbs...'; renderUI(); }
      try {
        const qRes = await callWithRetry(
          typeof mods.actions.fetchCurrentQuests === 'function' ? 'fetchCurrentQuests' : 'quests/@me',
          () => (typeof mods.actions.fetchCurrentQuests === 'function' ? mods.actions.fetchCurrentQuests() : mods.api.get({ url: '/quests/@me' })),
          { maxRetries: 3 }
        ).catch(() => null);
        if (qRes && qRes.body) mergeApiQuestsIntoStore(qRes.body);
        const storeBusy = detectDiscordBusyCooldown(mods, qRes && qRes.body);
        if (storeBusy > 0) armDiscordCooldown(storeBusy);
        if (typeof mods.actions.fetchQuestToDeliver === 'function') {
          await withTimeout(withCleanDiscordStack(() => mods.actions.fetchQuestToDeliver(mods.enums.questBarPlacement, 'QuestHome')), 10000, 'fetchQuestToDeliver').catch(() => {});
        }
        try {
          const balRes = await withTimeout(withCleanDiscordStack(() => mods.api.get({ url: '/users/@me/virtual-currency/balance' })), 10000, 'orbs');
          if (balRes && balRes.body && typeof balRes.body.balance === 'number') state.orbsBalance = balRes.body.balance;
        } catch (_) {}
        syncQuestsFromStore();
        if (!silent) state.statusText = 'Đã cập nhật mới nhất';
      } catch (e) {
        if (!silent) state.statusText = 'Lỗi tải Quest: ' + String((e && e.message) || e);
      } finally {
        state.loading = false;
        refreshInFlight = null;
        renderUI();
      }
    })();
    return refreshInFlight;
  }

  // ==================== SERIALIZED RATE-SAFE ENROLLMENT ====================
  function readEnrolledTimestamp(mods, questId) {
    const q = mods.QuestsStore.getQuest(questId);
    const iso = q && (q.userStatus || q.user_status) && ((q.userStatus || q.user_status).enrolledAt || (q.userStatus || q.user_status).enrolled_at);
    const ts = iso ? new Date(iso).getTime() : NaN;
    return Number.isFinite(ts) ? ts : null;
  }

  async function ensureEnrolled(quest, isCancelled) {
    const mods = discoverModules();
    if (!mods) throw new Error('Discord Webpack chưa sẵn sàng');
    const existingTs = readEnrolledTimestamp(mods, quest.id);
    if (existingTs) return existingTs;

    let release;
    const prevLock = enrollChain;
    enrollChain = new Promise((r) => { release = r; });
    await prevLock;
    try {
      if (isCancelled && isCancelled()) throw new Error('Cancelled');
      const recheckTs = readEnrolledTimestamp(mods, quest.id);
      if (recheckTs) return recheckTs;

      if (state.discordCooldownUntil > Date.now()) {
        const busyErr = new Error('Discord đang giới hạn nhận nhiệm vụ mới ("Bạn bận rộn quá!")');
        busyErr.hardSkip = true;
        busyErr.blockReason = 'Chờ hết cooldown Discord (quest đã nhận vẫn chạy bình thường)';
        busyErr.busyUntilMs = state.discordCooldownUntil;
        throw busyErr;
      }

      const spacingBase = isProAntiBusyActive() ? TIMINGS.antiBusyEnrollMs : TIMINGS.enrollSpacingMs;
      const waitGap = spacingBase - (Date.now() - lastEnrollAt);
      if (waitGap > 0) {
        const jitter = Math.floor(Math.random() * Math.min(isProAntiBusyActive() ? 1800 : 350, Math.max(2, Math.ceil(spacingBase * 0.25))));
        await bgClock.sleep(waitGap + jitter, isCancelled);
      }
      if (isCancelled && isCancelled()) throw new Error('Cancelled');

      state.statusText = `📝 Đang nhận nhiệm vụ: ${quest.questName}...`;
      renderUI();
      if (typeof mods.actions.fetchQuestToDeliver === 'function') {
        await withTimeout(withCleanDiscordStack(() => mods.actions.fetchQuestToDeliver(mods.enums.questBarPlacement, 'QuestHome')), 10000, 'fetchQuestToDeliver').catch(() => {});
      }
      if (typeof mods.actions.enrollInQuest === 'function') {
        const res = await callWithRetry(
          'enrollInQuest',
          () => mods.actions.enrollInQuest(quest.id, { questContent: mods.enums.questHomeDesktop, questContentCTA: 'ACCEPT_QUEST', sourceQuestContent: mods.enums.questHomeDesktop }),
          { isCancelled, maxRetries: 4 }
        ).catch((e) => { if (e && e.hardSkip) throw e; return null; });
        lastEnrollAt = Date.now();
        if (res && res.userStatus && res.userStatus.enrolledAt) return new Date(res.userStatus.enrolledAt).getTime();
        const storeTs = readEnrolledTimestamp(mods, quest.id);
        if (storeTs) return storeTs;
      }

      const postRes = await callWithRetry(
        'enrollApi',
        () => mods.api.post({ url: `/quests/${quest.id}/enroll`, body: { location: mods.enums.questHomeDesktop, is_targeted: false, metadata_raw: null } }),
        { isCancelled, maxRetries: 6 }
      );
      lastEnrollAt = Date.now();
      const enrolledIso = postRes && postRes.body && (postRes.body.enrolled_at || postRes.body.enrolledAt);
      if (enrolledIso) {
        const q = mods.QuestsStore.getQuest(quest.id);
        if (q) safePatchQuestUserStatus(q, { enrolledAt: enrolledIso });
        return new Date(enrolledIso).getTime();
      }
      await refreshAllData(true);
      const afterTs = readEnrolledTimestamp(mods, quest.id);
      if (afterTs) return afterTs;
      throw new Error('Không thể nhận Quest này (kiểm tra điều kiện trên Quest Home)');
    } finally { release(); }
  }

  // ==================== MULTI-GAME SPOOF ENGINE ====================
  const pruneTombstones = () => {
    const now = Date.now();
    for (const [pid, e] of state.spoof.tombstones.entries()) if (e.expiresAt <= now) state.spoof.tombstones.delete(pid);
  };
  const sameGame = (a, b) => Boolean(a && b && (String(a.id) === String(b.id) || (b.pid != null && a.pid === b.pid)));
  const getActiveFakeGames = () => [...state.spoof.games.values()].filter((e) => e && e.fakeGame).map((e) => e.fakeGame);
  const mergeAllFakeGames = (baseList) => {
    const out = Array.isArray(baseList) ? baseList.slice() : [];
    for (const fg of getActiveFakeGames()) if (!out.some((g) => sameGame(g, fg))) out.push(fg);
    return out;
  };
  const saveMethodSnapshot = (obj, names) => Object.fromEntries(names.map((n) => [n, { hadOwn: Object.prototype.hasOwnProperty.call(obj, n), fn: typeof obj[n] === 'function' ? obj[n] : null }]));
  const restoreProp = (obj, key, hadOwn, orig) => {
    try { if (hadOwn) obj[key] = orig; else delete obj[key]; } catch (_) {}
  };
  function restoreMethodSnapshot(obj, snap, skipKeys = null) {
    if (!obj || !snap) return;
    for (const [n, info] of Object.entries(snap)) if (!skipKeys || !skipKeys.has(n)) restoreProp(obj, n, info.hadOwn, info.fn);
  }

  function ensureSpoofHooksInstalled(mods) {
    const sp = state.spoof;
    if (sp.hooksInstalled) return;
    if (state.tombstoneTimer !== null) { clearTimeout(state.tombstoneTimer); state.tombstoneTimer = null; }
    sp.origRunningMethods = saveMethodSnapshot(mods.RunningGameStore, ['getRunningGames', 'getGameForPID', 'getVisibleRunningGames', 'getVisibleGame', 'getCurrentGameForAnalytics', 'getGameForName']);
    if (sp.pendingPidInfo) { sp.origRunningMethods.getGameForPID = sp.pendingPidInfo; sp.pendingPidInfo = null; }

    const { getRunningGames: oRun, getVisibleGame: oVis, getCurrentGameForAnalytics: oAna, getVisibleRunningGames: oVisL, getGameForName: oName } = sp.origRunningMethods;
    const pRun = function () {
      let base = [];
      try { if (oRun.fn) base = oRun.fn.call(mods.RunningGameStore); } catch (_) {}
      return sp.games.size > 0 ? mergeAllFakeGames(base) : (Array.isArray(base) ? base : []);
    };
    const pPid = function (pid) {
      for (const fg of getActiveFakeGames()) if (fg.pid === pid) return fg;
      pruneTombstones();
      const tomb = sp.tombstones.get(pid);
      return tomb ? tomb.game : pRun().find((g) => g && g.pid === pid) || null;
    };
    mods.RunningGameStore.getRunningGames = pRun;
    mods.RunningGameStore.getGameForPID = pPid;
    if (oName.fn) mods.RunningGameStore.getGameForName = (name) => pRun().find((x) => x && String(x.name || '').toLowerCase() === String(name || '').toLowerCase()) || null;
    if (oVis.fn) mods.RunningGameStore.getVisibleGame = function () {
      const active = getActiveFakeGames().find((fg) => !fg.hidden);
      if (active) return active;
      try { const v = oVis.fn.call(mods.RunningGameStore); if (v) return v; } catch (_) {}
      return pRun().find((g) => g && !g.hidden) || null;
    };
    if (oAna.fn) mods.RunningGameStore.getCurrentGameForAnalytics = function () {
      const first = getActiveFakeGames()[0];
      if (first) return first;
      try { const c = oAna.fn.call(mods.RunningGameStore); if (c) return c; } catch (_) {}
      return pRun()[0] || null;
    };
    if (oVisL.fn) mods.RunningGameStore.getVisibleRunningGames = function () {
      let base = [];
      try { base = oVisL.fn.call(mods.RunningGameStore); } catch (_) {}
      return sp.games.size > 0 ? mergeAllFakeGames(base) : (Array.isArray(base) ? base : []);
    };

    sp.broadPatched = [];
    const seen = new Set([mods.RunningGameStore]);
    for (const m of Object.values(mods.wpRequire.c)) {
      const exp = m && m.exports;
      if (!exp || typeof exp !== 'object') continue;
      for (const k of Object.keys(exp)) {
        try {
          const val = exp[k];
          if (!val || typeof val !== 'object' || seen.has(val) || typeof val.getRunningGames !== 'function') continue;
          let sample;
          try { sample = val.getRunningGames(); } catch (_) { continue; }
          if (!Array.isArray(sample)) continue;
          seen.add(val);
          const snap = saveMethodSnapshot(val, ['getRunningGames', 'getGameForPID', 'getVisibleRunningGames']);
          val.getRunningGames = pRun;
          if (snap.getGameForPID.fn) val.getGameForPID = pPid;
          if (snap.getVisibleRunningGames.fn) {
            const origSecVis = snap.getVisibleRunningGames.fn;
            val.getVisibleRunningGames = function () {
              let b = [];
              try { b = origSecVis.call(val); } catch (_) {}
              return sp.games.size > 0 ? mergeAllFakeGames(b) : (Array.isArray(b) ? b : []);
            };
          }
          sp.broadPatched.push({ val, snap });
        } catch (_) {}
      }
    }

    if (mods.NativeUtils && typeof mods.NativeUtils.setObservedGamesCallback === 'function' && !sp.origSetObservedGamesCallback) {
      sp.hadOwnObservedCb = Object.prototype.hasOwnProperty.call(mods.NativeUtils, 'setObservedGamesCallback');
      const origObs = (sp.origSetObservedGamesCallback = mods.NativeUtils.setObservedGamesCallback);
      mods.NativeUtils.setObservedGamesCallback = (cfg, flag, cb, uid) => origObs.call(mods.NativeUtils, cfg, flag, typeof cb === 'function' ? (games) => cb(sp.games.size > 0 ? mergeAllFakeGames(games) : games) : cb, uid);
    }
    if (mods.FluxDispatcher && !sp.origDispatch) {
      sp.hadOwnDispatch = Object.prototype.hasOwnProperty.call(mods.FluxDispatcher, 'dispatch');
      const rawDispatch = (sp.origDispatch = mods.FluxDispatcher.dispatch);
      mods.FluxDispatcher.dispatch = function (event) {
        if (event && event.type === 'RUNNING_GAMES_CHANGE' && !internalFluxEvents.has(event) && sp.games.size > 0) {
          const games = Array.isArray(event.games) ? event.games.slice() : [];
          const added = Array.isArray(event.added) ? event.added.slice() : [];
          let removed = Array.isArray(event.removed) ? event.removed.slice() : [];
          for (const fg of getActiveFakeGames()) {
            if (!games.some((g) => sameGame(g, fg))) { games.push(fg); if (!added.some((g) => sameGame(g, fg))) added.push(fg); }
            removed = removed.filter((g) => !sameGame(g, fg));
          }
          event = { ...event, games, added, removed };
        }
        return rawDispatch.call(mods.FluxDispatcher, event);
      };
    }
    if (mods.ApplicationStreamingStore && !sp.origGetStreamerActiveStreamMetadata) {
      sp.hadOwnStreamMeta = Object.prototype.hasOwnProperty.call(mods.ApplicationStreamingStore, 'getStreamerActiveStreamMetadata');
      const origStream = (sp.origGetStreamerActiveStreamMetadata = mods.ApplicationStreamingStore.getStreamerActiveStreamMetadata);
      mods.ApplicationStreamingStore.getStreamerActiveStreamMetadata = function (...args) {
        for (const e of sp.games.values()) if (e && e.isStream && e.fakeGame) return { id: String(e.appId), pid: e.fakeGame.pid, sourceName: null };
        return origStream ? origStream.apply(mods.ApplicationStreamingStore, args) : null;
      };
    }
    if (mods.FluxDispatcher && !sp.hbSuccessFn) {
      sp.hbSuccessFn = (data) => {
        try {
          if (!data || !data.userStatus) return;
          const qid = String(data.questId || data.quest_id || data.userStatus.questId || data.userStatus.quest_id || '');
          let val = 0;
          if (data.userStatus.progress && typeof data.userStatus.progress === 'object') {
            const v0 = Object.values(data.userStatus.progress)[0];
            if (v0 && typeof v0.value === 'number') val = v0.value;
          } else if (typeof data.userStatus.streamProgressSeconds === 'number') val = data.userStatus.streamProgressSeconds;
          if (qid && state.activeTasks.has(qid)) {
            const t = state.activeTasks.get(qid);
            if (val > t.progress) { t.progress = val; t.lastAdvanceAt = Date.now(); }
            if (data.userStatus.completedAt) t.serverCompleted = true;
          }
          syncQuestsFromStore();
        } catch (_) {}
      };
      mods.FluxDispatcher.subscribe('QUESTS_SEND_HEARTBEAT_SUCCESS', sp.hbSuccessFn);
    }
    sp.hooksInstalled = true;
  }

  function uninstallSpoofHooksIfIdle() {
    const sp = state.spoof;
    if (sp.games.size > 0 || !sp.hooksInstalled) return;
    const mods = discoverModules();
    if (!mods) { sp.hooksInstalled = false; return; }

    if (sp.origDispatch && mods.FluxDispatcher) {
      restoreProp(mods.FluxDispatcher, 'dispatch', sp.hadOwnDispatch, sp.origDispatch);
      sp.origDispatch = null;
    }
    if (mods.RunningGameStore && sp.origRunningMethods) {
      pruneTombstones();
      const hasTombstones = !state.disposed && sp.tombstones.size > 0;
      restoreMethodSnapshot(mods.RunningGameStore, sp.origRunningMethods, hasTombstones ? new Set(['getGameForPID']) : null);
      if (hasTombstones) {
        const pidInfo = (sp.pendingPidInfo = sp.origRunningMethods.getGameForPID);
        mods.RunningGameStore.getGameForPID = (pid) => {
          pruneTombstones();
          const tomb = sp.tombstones.get(pid);
          return tomb ? tomb.game : pidInfo && pidInfo.fn ? pidInfo.fn.call(mods.RunningGameStore, pid) : null;
        };
        clearTimeout(state.tombstoneTimer);
        state.tombstoneTimer = setTimeout(() => {
          state.tombstoneTimer = null;
          if (sp.games.size === 0 && mods.RunningGameStore && pidInfo) {
            pruneTombstones();
            restoreProp(mods.RunningGameStore, 'getGameForPID', pidInfo.hadOwn, pidInfo.fn);
            if (sp.pendingPidInfo === pidInfo) sp.pendingPidInfo = null;
          }
        }, 16000);
      }
      sp.origRunningMethods = null;
    }
    for (const p of sp.broadPatched) restoreMethodSnapshot(p.val, p.snap);
    sp.broadPatched = [];
    if (sp.origGetStreamerActiveStreamMetadata && mods.ApplicationStreamingStore) {
      restoreProp(mods.ApplicationStreamingStore, 'getStreamerActiveStreamMetadata', sp.hadOwnStreamMeta, sp.origGetStreamerActiveStreamMetadata);
      sp.origGetStreamerActiveStreamMetadata = null;
    }
    if (sp.origSetObservedGamesCallback && mods.NativeUtils) {
      restoreProp(mods.NativeUtils, 'setObservedGamesCallback', sp.hadOwnObservedCb, sp.origSetObservedGamesCallback);
      sp.origSetObservedGamesCallback = null;
    }
    if (sp.hbSuccessFn && mods.FluxDispatcher) {
      try { mods.FluxDispatcher.unsubscribe('QUESTS_SEND_HEARTBEAT_SUCCESS', sp.hbSuccessFn); } catch (_) {}
      sp.hbSuccessFn = null;
    }
    sp.hooksInstalled = false;
  }

  function allocateRealisticWindowsPid(realGames) {
    const used = new Set();
    for (const g of Array.isArray(realGames) ? realGames : []) if (Number.isInteger(Number(g && g.pid)) && g.pid > 0) used.add(Number(g.pid));
    for (const e of state.spoof.games.values()) if (e && e.fakeGame && e.fakeGame.pid) used.add(e.fakeGame.pid);
    for (const pid of state.spoof.tombstones.keys()) used.add(pid);
    for (let i = 0; i < 64; i++) {
      const c = (1100 + Math.floor(Math.random() * 14000)) * 4;
      if (!used.has(c)) return c;
    }
    let fb = 44000;
    while (used.has(fb)) fb += 4;
    return fb;
  }

  async function addSpoofEntry(spoofKey, appId, appName, isStream = false, questId = null, isCancelled = null) {
    if (isHwidLocked()) throw new Error(state.sec.lockReason || 'Thiết bị đã bị khóa HWID');
    const mods = discoverModules();
    if (!mods || !mods.RunningGameStore) throw new Error('RunningGameStore không khả dụng trên bản Discord này');
    if (state.spoof.games.has(spoofKey)) await removeSpoofEntry(spoofKey);

    ensureSpoofHooksInstalled(mods);
    const sp = state.spoof;
    let realGames = [];
    try {
      const origFn = sp.origRunningMethods && sp.origRunningMethods.getRunningGames.fn;
      const r = origFn ? origFn.call(mods.RunningGameStore) : [];
      if (Array.isArray(r)) realGames = r.slice();
    } catch (_) {}

    const cleanApp = String(appName || 'Game').replace(/[\/\\:*?"<>|]/g, ' ').replace(/\s+/g, ' ').trim() || 'Game';
    let exeRel = cleanApp.toLowerCase().replace(/\s+/g, '') + '.exe';
    try {
      const exes = (mods.DetectableGameStore && mods.DetectableGameStore.getDetectableGame && (mods.DetectableGameStore.getDetectableGame(String(appId)) || {}).executables) || [];
      const winExe = exes.find((e) => e && e.os === 'win32' && e.name && !e.isLauncher) || exes.find((e) => e && e.os === 'win32' && e.name);
      if (winExe) exeRel = String(winExe.name).replace(/^>+/, '').replace(/\\/g, '/');
      else {
        const pubRes = await withTimeout(withCleanDiscordStack(() => mods.api.get({ url: `/applications/public?application_ids=${appId}` })), 10000, 'applications/public');
        const pWin = (((pubRes && pubRes.body && pubRes.body[0] && pubRes.body[0].executables) || [])).find((e) => e && e.os === 'win32' && e.name);
        if (pWin) exeRel = String(pWin.name).replace(/^>+/, '').replace(/\\/g, '/');
      }
    } catch (_) {}

    const exeBase = exeRel.split('/').pop() || (cleanApp + '.exe');
    const normExePath = exeRel.includes('/') ? `c:/program files/${exeRel.toLowerCase()}` : `c:/program files/${cleanApp.toLowerCase()}/${exeBase.toLowerCase()}`;
    const winCmdPath = exeRel.includes('/') ? `C:\\Program Files\\${exeRel.replace(/\//g, '\\')}` : `C:\\Program Files\\${cleanApp}\\${exeBase}`;
    const synthPid = allocateRealisticWindowsPid(realGames);
    const fingerprint = await synthesizeExecutableFingerprint(String(appId), normExePath, realGames);

    const fakeGame = {
      id: String(appId), name: appName, origGameName: appName, processName: appName,
      pid: synthPid, pidPath: [synthPid], hidden: false, elevated: false, sandboxed: false,
      lastFocused: Math.floor(Date.now() / 1000), start: Date.now(), exePath: normExePath, exeName: exeBase,
      cmdLine: `"${winCmdPath}"`, windowHandle: null, fullscreenType: 0, isLauncher: false,
      distributor: undefined, sku: undefined, gameMetadata: undefined, executableFingerprint: fingerprint,
    };
    if ((isCancelled && isCancelled()) || state.disposed) {
      if (sp.games.size === 0) uninstallSpoofHooksIfIdle();
      return null;
    }
    const entry = { key: spoofKey, questId, appId: String(appId), appName, isStream, fakeGame };
    sp.games.set(spoofKey, entry);
    const ev = { type: 'RUNNING_GAMES_CHANGE', removed: [], added: [fakeGame], games: mergeAllFakeGames(realGames) };
    internalFluxEvents.add(ev);
    await withCleanDiscordStack(() => mods.FluxDispatcher.dispatch(ev));
    renderUI();
    return entry;
  }

  async function removeSpoofEntry(spoofKey) {
    const sp = state.spoof;
    const entry = sp.games.get(spoofKey);
    if (!entry) return;
    sp.games.delete(spoofKey);
    const prevFake = entry.fakeGame;
    if (prevFake && prevFake.pid != null) sp.tombstones.set(prevFake.pid, { game: prevFake, expiresAt: Date.now() + 15000 });
    const mods = discoverModules();
    if (mods && mods.FluxDispatcher && mods.RunningGameStore) {
      let realGames = [];
      try {
        const origFn = sp.origRunningMethods && sp.origRunningMethods.getRunningGames.fn;
        const r = origFn ? origFn.call(mods.RunningGameStore) : [];
        if (Array.isArray(r)) realGames = r.filter((g) => !sameGame(g, prevFake));
      } catch (_) {}
      const remaining = mergeAllFakeGames(realGames);
      if (sp.games.size === 0) uninstallSpoofHooksIfIdle();
      const ev = { type: 'RUNNING_GAMES_CHANGE', removed: [prevFake], added: [], games: remaining };
      internalFluxEvents.add(ev);
      await withCleanDiscordStack(() => mods.FluxDispatcher.dispatch(ev)).catch(() => {});
    } else if (sp.games.size === 0) uninstallSpoofHooksIfIdle();
    renderUI();
  }

  async function removeAllSpoofs() {
    for (const k of [...state.spoof.games.keys()]) await removeSpoofEntry(k);
    uninstallSpoofHooksIfIdle();
  }

  // ==================== INDIVIDUAL QUEST EXECUTORS ====================
  async function runQuestTask(questId, type, extra, runner) {
    const mods = discoverModules();
    if (!mods || state.activeTasks.has(questId)) return;
    const quest = parseQuest(mods.QuestsStore.getQuest(questId));
    if (!quest || quest.completed || quest.expired) return;
    let cancelled = false;
    const isCancelled = () => cancelled || state.disposed || state.queueAbort;
    const taskRecord = { token: Symbol(quest.id), type: typeof type === 'function' ? type(quest) : type, progress: quest.progress || 0, target: quest.target, lastAdvanceAt: Date.now(), ...extra, cancel: () => { cancelled = true; } };
    state.activeTasks.set(quest.id, taskRecord);
    renderUI();
    try { await runner(mods, quest, taskRecord, isCancelled); }
    catch (err) {
      if (err && err.hardSkip) {
        state.skippedQuests.set(quest.id, err.blockReason || err.message);
        state.statusText = `🛡️ Bỏ qua ${quest.questName}: ${err.blockReason || err.message}`;
      } else throw err;
    } finally {
      if (state.activeTasks.get(quest.id) === taskRecord) state.activeTasks.delete(quest.id);
      syncQuestsFromStore();
    }
  }

  async function executeVideoQuest(questId) {
    return runQuestTask(questId, 'video', null, async (mods, quest, taskRecord, isCancelled) => {
      const enrolledAt = Math.min(await ensureEnrolled(quest, isCancelled), Date.now());
      let secondsDone = Math.max(0, quest.progress || 0), completed = false;
      const secondsNeeded = quest.target, stallLimit = Math.max(TIMINGS.videoIntervalMs * 4, TIMINGS.streamStallSkipMs);
      const sendStep = async (ts) => {
        if (typeof mods.actions.sendVideoProgress === 'function') {
          const r = await callWithRetry('video-progress', () => mods.actions.sendVideoProgress(quest.id, ts), { isCancelled, maxRetries: 6 });
          const qNow = mods.QuestsStore.getQuest(quest.id);
          const usNow = qNow && (qNow.userStatus || qNow.user_status);
          return Boolean((r && r.body && r.body.completed_at != null) || (usNow && (usNow.completedAt || usNow.completed_at)));
        }
        const r = await callWithRetry('video-progress', () => mods.api.post({ url: `/quests/${quest.id}/video-progress`, body: { timestamp: ts } }), { isCancelled, maxRetries: 6 });
        return Boolean(r && r.body && r.body.completed_at != null);
      };
      while (!isCancelled() && secondsDone < secondsNeeded) {
        if (await maybeRunAdBreak(quest.questName, isCancelled)) taskRecord.lastAdvanceAt = Date.now();
        if (isCancelled()) break;
        const maxAllowed = Math.floor((Date.now() - enrolledAt + 250) / 1000) + TIMINGS.videoMaxFutureSec;
        const nextTs = Math.min(secondsNeeded, secondsDone + TIMINGS.videoSpeedSec);
        if (maxAllowed - secondsDone >= Math.min(TIMINGS.videoSpeedSec, Math.max(0.25, secondsNeeded - secondsDone))) {
          const jittered = nextTs >= secondsNeeded ? secondsNeeded : Math.min(secondsNeeded, Number((nextTs + Math.random() * 0.75 + 0.05).toFixed(3)));
          completed = await sendStep(jittered);
          secondsDone = nextTs; taskRecord.progress = secondsDone; taskRecord.lastAdvanceAt = Date.now();
          state.statusText = `📺 Video: ${quest.questName} (${Math.floor(secondsDone)}/${secondsNeeded}s)`;
          syncQuestsFromStore();
          if (completed || secondsDone >= secondsNeeded) break;
        } else if (Date.now() - taskRecord.lastAdvanceAt >= stallLimit) {
          state.skippedQuests.set(quest.id, 'Video không tăng tiến độ tự động'); break;
        }
        await bgClock.sleep(TIMINGS.videoIntervalMs, isCancelled);
      }
      if (!isCancelled() && !state.skippedQuests.has(quest.id)) {
        if (!completed) {
          try { completed = await sendStep(secondsNeeded); } catch (e) { if (e && e.hardSkip) throw e; completed = false; }
        }
        if (!completed) { await refreshAllData(true); completed = Boolean((parseQuest(mods.QuestsStore.getQuest(quest.id)) || {}).completed); }
        if (completed) {
          taskRecord.progress = secondsNeeded; incrementDailyQuestCount(); await refreshAllData(true);
          state.statusText = `✅ Hoàn thành Video: ${quest.questName}`;
        } else state.skippedQuests.set(quest.id, 'Chưa xác nhận hoàn thành Video từ máy chủ');
      }
    });
  }

  async function executePlayActivityQuest(questId) {
    return runQuestTask(questId, 'activity', null, async (mods, quest, taskRecord, isCancelled) => {
      let sessionStarted = false;
      await ensureEnrolled(quest, isCancelled);
      const startedAt = Date.now();
      while (!isCancelled()) {
        if (await maybeRunAdBreak(quest.questName, isCancelled)) taskRecord.lastAdvanceAt = Date.now();
        if (isCancelled()) break;
        const res = await callWithRetry(
          'activity-heartbeat',
          () => typeof mods.actions.sendHeartbeat === 'function'
            ? mods.actions.sendHeartbeat({ questId: quest.id, applicationId: quest.appId, terminal: false })
            : mods.api.post({ url: `/quests/${quest.id}/heartbeat`, body: { application_id: quest.appId, terminal: false } }),
          { isCancelled, maxRetries: 6 }
        );
        sessionStarted = true;
        if (res && res.body) {
          const q = mods.QuestsStore.getQuest(quest.id);
          if (q) safePatchQuestUserStatus(q, { progress: res.body.progress || (q.userStatus && q.userStatus.progress) || {}, completedAt: res.body.completed_at || (q.userStatus && q.userStatus.completedAt) || null });
        }
        const pq = parseQuest(mods.QuestsStore.getQuest(quest.id));
        if (pq) {
          if (pq.progress > taskRecord.progress) { taskRecord.progress = pq.progress; taskRecord.lastAdvanceAt = Date.now(); }
          state.statusText = `🕹️ Activity: ${quest.questName} (${Math.floor(taskRecord.progress)}/${quest.target}s)`;
          syncQuestsFromStore();
          if (pq.completed || pq.progress >= quest.target) break;
        }
        if (Date.now() - Math.max(startedAt, taskRecord.lastAdvanceAt) >= TIMINGS.streamStallSkipMs * 1.6) {
          state.skippedQuests.set(quest.id, 'Activity không tăng tiến độ tự động'); break;
        }
        await bgClock.sleep(TIMINGS.activityIntervalMs, isCancelled);
      }
      if (sessionStarted && !state.disposed) {
        await callWithRetry('activity-terminal', () => mods.api.post({ url: `/quests/${quest.id}/heartbeat`, body: { terminal: true } }), { isCancelled: () => state.disposed, maxRetries: 2 }).catch(() => {});
      }
      if (!isCancelled() && !state.skippedQuests.has(quest.id)) {
        incrementDailyQuestCount(); await refreshAllData(true); state.statusText = `✅ Hoàn thành Activity: ${quest.questName}`;
      }
    });
  }

  async function executeDesktopGameOrStreamQuest(questId) {
    return runQuestTask(questId, (q) => (q.taskKey === 'STREAM_ON_DESKTOP' ? 'stream' : 'play'), { serverCompleted: false }, async (mods, quest, taskRecord, isCancelled) => {
      const isStream = quest.taskKey === 'STREAM_ON_DESKTOP', spoofKey = `quest:${quest.id}`;
      try {
        await ensureEnrolled(quest, isCancelled);
        if (isCancelled()) return;
        const spoofEntry = await addSpoofEntry(spoofKey, quest.appId, quest.gameTitle, isStream, quest.id, isCancelled);
        if (!spoofEntry || isCancelled()) return;
        const twoSegExe = formatTwoSegmentExePath(spoofEntry.fakeGame.exePath);
        let lastBackupHbAt = Date.now(), pollTick = 0;
        state.statusText = `🎮 Đang treo ${quest.gameTitle}: ${Math.floor(taskRecord.progress)}/${quest.target}s`; renderUI();
        while (!isCancelled()) {
          await bgClock.sleep(TIMINGS.gamePollMs, isCancelled);
          if (isCancelled()) break;
          pollTick++;
          try {
            const curGames = mods.RunningGameStore.getRunningGames();
            if (!Array.isArray(curGames) || !curGames.some((g) => sameGame(g, spoofEntry.fakeGame))) {
              const reEv = { type: 'RUNNING_GAMES_CHANGE', removed: [], added: [spoofEntry.fakeGame], games: mergeAllFakeGames(Array.isArray(curGames) ? curGames : []) };
              internalFluxEvents.add(reEv);
              await withCleanDiscordStack(() => mods.FluxDispatcher.dispatch(reEv)).catch(() => {});
            }
          } catch (_) {}
          if (pollTick % 2 === 0) await refreshAllData(true);
          let pq = parseQuest(mods.QuestsStore.getQuest(quest.id));
          if (pq) {
            if (pq.progress > taskRecord.progress) { taskRecord.progress = pq.progress; taskRecord.lastAdvanceAt = Date.now(); }
            if (pq.completed || taskRecord.serverCompleted || taskRecord.progress >= quest.target) break;
          }
          const now = Date.now();
          if (now - taskRecord.lastAdvanceAt >= TIMINGS.backupHeartbeatAfterMs && now - lastBackupHbAt >= TIMINGS.backupHeartbeatAfterMs * 0.85) {
            lastBackupHbAt = now;
            try {
              const hbRes = await callWithRetry(
                'quest-heartbeat',
                () => typeof mods.actions.sendHeartbeat === 'function'
                  ? mods.actions.sendHeartbeat({ questId: quest.id, applicationId: quest.appId, terminal: false, executablePath: twoSegExe, executableFingerprint: spoofEntry.fakeGame.executableFingerprint })
                  : mods.api.post({ url: `/quests/${quest.id}/heartbeat`, body: { application_id: quest.appId, terminal: false, executable_path: twoSegExe, executable_fingerprint: spoofEntry.fakeGame.executableFingerprint } }),
                { isCancelled, maxRetries: 4 }
              );
              if (hbRes && hbRes.body) {
                const qRaw = mods.QuestsStore.getQuest(quest.id);
                if (qRaw) safePatchQuestUserStatus(qRaw, { progress: hbRes.body.progress || (qRaw.userStatus && qRaw.userStatus.progress) || {}, completedAt: hbRes.body.completed_at || (qRaw.userStatus && qRaw.userStatus.completedAt) || null });
              }
              pq = parseQuest(mods.QuestsStore.getQuest(quest.id));
              if (pq && pq.progress > taskRecord.progress) { taskRecord.progress = pq.progress; taskRecord.lastAdvanceAt = Date.now(); }
              if (pq && (pq.completed || taskRecord.progress >= quest.target)) break;
            } catch (e) { if (e && e.hardSkip) throw e; }
          }
          const stallLimit = isStream ? TIMINGS.streamStallSkipMs : TIMINGS.streamStallSkipMs * 1.8;
          if (Date.now() - taskRecord.lastAdvanceAt >= stallLimit) {
            state.skippedQuests.set(quest.id, isStream ? 'Cần vào Kênh Thoại & bật Stream để chạy nhiệm vụ Stream này' : 'Chưa nhận được tiến độ từ máy chủ, tự chuyển sang Quest kế tiếp');
            state.statusText = `⏭ Tạm bỏ qua ${quest.questName} để không nghẽn hàng chờ`; break;
          }
          state.statusText = `🎮 Đang treo ${quest.gameTitle}: ${Math.floor(taskRecord.progress)}/${quest.target}s`; syncQuestsFromStore();
        }
        if (!isCancelled() && !state.skippedQuests.has(quest.id)) {
          incrementDailyQuestCount(); await refreshAllData(true); state.statusText = `✅ Hoàn thành Quest: ${quest.questName}`;
        }
      } finally { await removeSpoofEntry(spoofKey); }
    });
  }

  // ==================== ACHIEVEMENT_IN_ACTIVITY (OAUTH2 + DISCORDSAYS ACF) ====================
  async function callDiscordSaysEndpoint(endpointPath, payload) {
    const relay = getDiscordSaysRelay();
    if (relay) {
      const res = await relayPost(endpointPath, payload, endpointPath);
      return res ? res.data : { ok: false, status: 0, body: '{}' };
    }
    const { appId, questId, referrer } = payload;
    const isAuth = endpointPath === '/acf/authorize';
    const res = await withTimeout(
      fetch(`https://${appId}.discordsays.com/.proxy${endpointPath}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Auth-Token': isAuth ? '' : payload.token, 'X-Discord-Quest-ID': questId, Referer: referrer },
        body: JSON.stringify(isAuth ? { code: payload.authCode } : { progress: payload.target, quest_id: questId }),
      }),
      TIMINGS.requestTimeoutMs,
      endpointPath
    );
    return { ok: res.ok, status: res.status, body: await res.text() };
  }

  function parseDiscordSaysError(stage, resp) {
    let body = resp && resp.body;
    if (typeof body === 'string') try { body = JSON.parse(body); } catch (_) {}
    const msg = (body && typeof body === 'object' && (body.message || body.error)) || (typeof body === 'string' && body.trim().slice(0, 180)) || `${stage} HTTP ${(resp && resp.status) || 0}`;
    return new Error(String(msg));
  }

  const apiDeleteOAuthToken = (api, id) => {
    if (typeof api.del === 'function') return api.del({ url: `/oauth2/tokens/${id}` });
    if (typeof api.delete === 'function') return api.delete({ url: `/oauth2/tokens/${id}` });
    return Promise.reject(new Error('Không tìm thấy api.del để thu hồi OAuth grant'));
  };

  async function executeAchievementInActivityQuest(questId) {
    const preMods = discoverModules();
    if (!preMods || state.activeTasks.has(questId)) return;
    const preQ = parseQuest(preMods.QuestsStore.getQuest(questId));
    if (!preQ || preQ.completed || preQ.expired) return;
    if (!isProActive()) {
      state.skippedQuests.set(preQ.id, 'Tính năng Pro: nâng cấp Pro để tự động hoàn thành Mốc Activity');
      state.statusText = '👑 Mốc Activity tự động chỉ dành cho phiên bản Pro';
      renderUI(); return;
    }
    if (!state.achievementBypass) { state.skippedQuests.set(preQ.id, 'Đang tắt tự động Mốc Activity (OAuth)'); return; }
    const appId = String(preQ.appId || '');
    if (!/^\d+$/.test(appId)) { state.skippedQuests.set(preQ.id, 'Thiếu application ID hợp lệ cho Activity'); return; }
    const accountId = readCurrentAccountId(preMods);
    if (!accountId) { state.skippedQuests.set(preQ.id, 'Chưa xác định được tài khoản Discord hiện tại'); return; }

    return runQuestTask(questId, 'achievement', null, async (mods, quest, taskRecord, isCancelled) => {
      let preGrantIds = null, authorizationStarted = false;
      try {
        await ensureEnrolled(quest, isCancelled);
        if (isCancelled()) return;
        state.statusText = `🔐 Kiểm tra quyền OAuth: ${quest.questName}...`; renderUI();
        if (readCurrentAccountId(mods) !== accountId) throw new Error('Tài khoản Discord đã đổi trước khi snapshot OAuth');
        const before = await callWithRetry('oauth2/tokens', () => mods.api.get({ url: '/oauth2/tokens' }), { isCancelled, maxRetries: 3 });
        if (readCurrentAccountId(mods) !== accountId) throw new Error('Tài khoản Discord đã đổi sau khi snapshot OAuth');
        preGrantIds = new Set(((before && before.body) || []).filter((tk) => tk && tk.application && String(tk.application.id) === appId).map((tk) => String(tk.id)));

        state.statusText = `🕹️ Cấp quyền tạm Activity: ${quest.questName}...`; renderUI();
        if (readCurrentAccountId(mods) !== accountId) throw new Error('Tài khoản Discord đã đổi trước khi authorize');
        authorizationStarted = true;
        const authRes = await withTimeout(mods.api.post({
          url: '/oauth2/authorize',
          query: { response_type: 'code', client_id: appId, scope: 'identify applications.commands applications.entitlements' },
          body: { permissions: '0', authorize: true, integration_type: 1, location_context: { guild_id: '10000', channel_id: '10000', channel_type: 10000 } },
        }), TIMINGS.requestTimeoutMs, 'oauth2/authorize');
        if (isCancelled()) return;
        const authCode = authRes && authRes.body && authRes.body.location ? new URL(authRes.body.location).searchParams.get('code') : '';
        if (!authCode) throw new Error('Không có auth code trong phản hồi OAuth');

        const ticketRes = await withTimeout(mods.api.post({ url: `/applications/${appId}/proxy-tickets`, body: {} }), TIMINGS.requestTimeoutMs, 'proxy-tickets');
        if (isCancelled()) return;
        const proxyTicket = ticketRes && ticketRes.body && ticketRes.body.ticket;
        if (!proxyTicket) throw new Error('Không lấy được proxy-ticket');
        const referrer = `https://${appId}.discordsays.com/?instance_id=example-cl-instance&platform=desktop&discord_proxy_ticket=${encodeURIComponent(proxyTicket)}`;

        state.statusText = `⚡ Gửi mốc Activity: ${quest.questName}...`; renderUI();
        const dsAuthRes = await callDiscordSaysEndpoint('/acf/authorize', { appId, questId: quest.id, authCode, referrer });
        if (!dsAuthRes || !dsAuthRes.ok) throw parseDiscordSaysError('discordsays authorize', dsAuthRes);
        let dsToken = '';
        try { dsToken = (JSON.parse(dsAuthRes.body) || {}).token || ''; } catch (_) { throw new Error('Activity trả về phản hồi không phải JSON'); }
        if (!dsToken) throw new Error('Thiếu X-Auth-Token từ discordsays');
        const progRes = await callDiscordSaysEndpoint('/acf/quest/progress', { appId, questId: quest.id, token: dsToken, target: quest.target, referrer });
        if (!progRes || !progRes.ok) throw parseDiscordSaysError('discordsays progress', progRes);

        taskRecord.progress = quest.target; taskRecord.lastAdvanceAt = Date.now();
        const rawQuest = mods.QuestsStore.getQuest(quest.id);
        if (rawQuest) {
          const curUs = rawQuest.userStatus || rawQuest.user_status || {};
          safePatchQuestUserStatus(rawQuest, { completedAt: curUs.completedAt || curUs.completed_at || new Date().toISOString(), progress: { ...(curUs.progress || {}), [quest.taskKey]: { value: quest.target } } });
        }
        if (!isCancelled()) incrementDailyQuestCount();
        await refreshAllData(true);
        state.statusText = `✅ Hoàn thành Mốc Activity: ${quest.questName}`;
      } catch (err) {
        if (!isCancelled()) {
          const msg = (err && err.blockReason) || classifyDiscordBlockError(err) || (String((err && err.message) || err || '').includes('Failed to fetch') ? 'Cần khởi động lại Discord để bật relay Mốc Activity' : String((err && err.message) || err || 'Lỗi Mốc Activity'));
          state.skippedQuests.set(quest.id, msg);
          state.statusText = `⏭️ Bỏ qua ${quest.questName}: ${msg}`;
        }
      } finally {
        if (preGrantIds && authorizationStarted && readCurrentAccountId(mods) === accountId) {
          try {
            const after = await withTimeout(mods.api.get({ url: '/oauth2/tokens' }), TIMINGS.requestTimeoutMs, 'oauth2/tokens-cleanup');
            if (readCurrentAccountId(mods) === accountId) {
              for (const tk of ((after && after.body) || []).filter((t) => t && t.application && String(t.application.id) === appId && !preGrantIds.has(String(t.id)))) {
                if (readCurrentAccountId(mods) !== accountId) break;
                await withTimeout(apiDeleteOAuthToken(mods.api, String(tk.id)), TIMINGS.requestTimeoutMs, 'oauth2/delete').catch(() => {});
              }
            }
          } catch (_) {}
        }
      }
    });
  }

  // ==================== UNIFIED 3-LANE SCHEDULER ====================
  const LANES = {
    video: { queueKey: 'videoQueue', workerKey: 'videoWorkers', maxConc: () => (isProAntiBusyActive() ? 1 : TIMINGS.maxVideoConcurrency), label: 'Video', run: executeVideoQuest },
    activity: {
      queueKey: 'activityQueue', workerKey: 'activityWorkers', maxConc: () => TIMINGS.maxActivityConcurrency, label: 'Activity',
      run: (qid) => {
        const mods = discoverModules();
        const raw = mods && mods.QuestsStore ? mods.QuestsStore.getQuest(qid) : null;
        const pq = raw ? parseQuest(raw) : state.quests.find((x) => x.id === qid);
        return pq && pq.taskKey === 'ACHIEVEMENT_IN_ACTIVITY' ? executeAchievementInActivityQuest(qid) : executePlayActivityQuest(qid);
      },
    },
    game: { queueKey: 'gameQueue', workerKey: 'gameWorkers', maxConc: () => (isProAntiBusyActive() ? 1 : state.gameConcurrency), label: 'Game Quest', run: executeDesktopGameOrStreamQuest },
  };

  const totalQueuedCount = () => state.videoQueue.length + state.activityQueue.length + state.gameQueue.length;
  const isEngineBusy = () => state.sweepRunning || state.videoWorkers > 0 || state.activityWorkers > 0 || state.gameWorkers > 0 || totalQueuedCount() > 0 || state.activeTasks.size > 0;
  function notifyIdleIfDrained() {
    if (!isEngineBusy()) for (const res of [...state.idleResolvers]) { state.idleResolvers.delete(res); res(); }
  }
  function waitForAllLanesIdle(timeoutMs = 0) {
    if (!isEngineBusy()) return Promise.resolve();
    return new Promise((resolve) => {
      let timer = null;
      const done = () => { if (timer !== null) clearTimeout(timer); state.idleResolvers.delete(done); resolve(); };
      state.idleResolvers.add(done);
      if (timeoutMs > 0) timer = setTimeout(done, timeoutMs);
    });
  }
  const clearAllQueues = () => { state.videoQueue = []; state.activityQueue = []; state.gameQueue = []; };

  function pumpLane(laneName) {
    const lane = LANES[laneName];
    if (!lane) return;
    while (!state.disposed && !state.queueAbort && state[lane.workerKey] < lane.maxConc() && state[lane.queueKey].length > 0) {
      if (!canStartNextQuestToday()) {
        clearAllQueues();
        state.statusText = `👑 Đã đạt giới hạn ${getFreeDailyLimit()} nhiệm vụ/ngày (Free) — nâng cấp Pro để không giới hạn`;
        renderUI();
        break;
      }
      const qid = state[lane.queueKey].shift();
      if (!qid || state.activeTasks.has(qid)) continue;
      state[lane.workerKey]++;
      syncQuestsFromStore();
      (async () => {
        try {
          await lane.run(qid);
        } catch (err) {
          if (err && err.hardSkip) {
            state.skippedQuests.set(qid, err.blockReason || err.message);
            state.statusText = `🛡️ Bỏ qua ${qid}: ${err.blockReason || err.message}`;
          } else {
            state.statusText = `⚠️ ${lane.label} lỗi nhẹ (${qid}): ${String((err && err.message) || err)}`;
          }
        } finally {
          state[lane.workerKey] = Math.max(0, state[lane.workerKey] - 1);
          renderUI();
          if (!state.disposed && !state.queueAbort) pumpLane(laneName);
          notifyIdleIfDrained();
        }
      })();
    }
  }

  function enqueueQuestById(questId, clearSkip = true) {
    checkHoneypotTamper();
    if (isHwidLocked()) {
      state.statusText = `🔒 ${state.sec.lockReason || 'Thiết bị đã bị khóa HWID do can thiệp bản quyền'}`;
      renderUI();
      return false;
    }
    const id = String(questId);
    if (clearSkip) state.skippedQuests.delete(id);
    if (state.activeTasks.has(id) || getQueuePositionInfo(id)) return false;
    const mods = discoverModules();
    const raw = mods && mods.QuestsStore ? mods.QuestsStore.getQuest(id) : null;
    const pq = raw ? parseQuest(raw) : state.quests.find((x) => x.id === id);
    if (!pq || pq.completed || pq.expired || !pq.supported) return false;
    if (!canRunMoreQuestsToday()) {
      state.statusText = `👑 Đã đạt giới hạn ${getFreeDailyLimit()} nhiệm vụ/ngày (Free) — nâng cấp Pro để không giới hạn`;
      renderUI();
      return false;
    }
    state.queueAbort = false;
    if (pq.taskKey === 'WATCH_VIDEO' || pq.taskKey === 'WATCH_VIDEO_ON_MOBILE') {
      state.videoQueue.push(id); pumpLane('video');
    } else if (pq.taskKey === 'PLAY_ACTIVITY' || pq.taskKey === 'ACHIEVEMENT_IN_ACTIVITY') {
      state.activityQueue.push(id); pumpLane('activity');
    } else {
      if (pq.taskKey === 'PLAY_ON_DESKTOP') {
        const idx = state.gameQueue.findIndex((gid) => { const gq = state.quests.find((x) => x.id === gid); return gq && gq.taskKey === 'STREAM_ON_DESKTOP'; });
        if (idx !== -1) state.gameQueue.splice(idx, 0, id); else state.gameQueue.push(id);
      } else state.gameQueue.push(id);
      pumpLane('game');
    }
    syncQuestsFromStore();
    return true;
  }

  function dequeueQuestById(questId) {
    const id = String(questId);
    state.videoQueue = state.videoQueue.filter((x) => x !== id);
    state.activityQueue = state.activityQueue.filter((x) => x !== id);
    state.gameQueue = state.gameQueue.filter((x) => x !== id);
    syncQuestsFromStore();
    notifyIdleIfDrained();
  }

  async function stopSingleQuest(questId) {
    const id = String(questId);
    dequeueQuestById(id);
    const active = state.activeTasks.get(id);
    if (active) active.cancel();
    await removeSpoofEntry(`quest:${id}`);
    syncQuestsFromStore();
  }

  async function runAllPendingQuests() {
    checkHoneypotTamper();
    if (isHwidLocked()) {
      state.statusText = `🔒 ${state.sec.lockReason || 'Thiết bị đã bị khóa HWID do can thiệp bản quyền'}`;
      renderUI();
      return;
    }
    if (state.sweepRunning) return;
    state.sweepRunning = true;
    state.continuousMode = true;
    state.queueAbort = false;
    state.skippedQuests.clear();
    try { sessionStorage.setItem(KEYS.continuous, '1'); } catch (_) {}
    const sweepEpoch = state.stopEpoch;
    const sweepAborted = () => state.disposed || state.queueAbort || sweepEpoch !== state.stopEpoch;
    let hitDailyLimit = false;
    renderUI();

    try {
      for (let pass = 1; pass <= 3 && !sweepAborted(); pass++) {
        await refreshAllData(true);
        if (sweepAborted()) break;
        if (!canRunMoreQuestsToday()) { hitDailyLimit = true; break; }
        let candidates = state.quests.filter((q) => !q.completed && !q.expired && q.supported && !state.skippedQuests.has(q.id));
        // During Discord's "Bạn bận rộn quá!" cooldown, only run already-enrolled quests
        if (state.discordCooldownUntil > Date.now()) {
          candidates = candidates.filter((q) => q.enrolled);
        }
        // PRO Anti-Busy Shield: prioritize enrolled -> highest Orbs -> expiring soonest
        if (isProAntiBusyActive()) {
          candidates = candidates.slice().sort(
            (a, b) => (b.enrolled ? 1 : 0) - (a.enrolled ? 1 : 0) ||
              (b.orbQty || 0) - (a.orbQty || 0) ||
              (a.expiresAt || Infinity) - (b.expiresAt || Infinity)
          );
          if (candidates.length > TIMINGS.antiBusyWaveSize) {
            candidates = candidates.slice(0, TIMINGS.antiBusyWaveSize);
          }
        }
        if (candidates.length === 0 && state.activeTasks.size === 0) break;

        let added = 0;
        for (const q of candidates) {
          if (!canRunMoreQuestsToday()) { hitDailyLimit = true; break; }
          if (enqueueQuestById(q.id, false)) added++;
        }
        if (added > 0) {
          state.statusText = `⚡ Chạy liên tục (Đợt ${pass}): đang xử lý ${state.activeTasks.size + totalQueuedCount()} Quest...`;
          renderUI();
        }
        while (!sweepAborted()) {
          const remaining = state.videoWorkers + state.activityWorkers + state.gameWorkers + totalQueuedCount() + state.activeTasks.size;
          if (remaining === 0) break;
          await bgClock.sleep(Math.min(1000, TIMINGS.sweepDelayMs), sweepAborted);
        }
        if (sweepAborted() || hitDailyLimit || !canRunMoreQuestsToday()) {
          if (!canRunMoreQuestsToday()) hitDailyLimit = true;
          break;
        }
        if (isProAntiBusyActive() && state.discordCooldownUntil <= Date.now()) {
          const morePending = state.quests.some((q) => !q.completed && !q.expired && q.supported && !state.skippedQuests.has(q.id));
          if (morePending) {
            state.antiBusyWaveCount++;
            state.statusText = `🛡️ Chống "Bạn bận rộn quá!" (PRO): nghỉ hạ nhiệt ${Math.ceil(TIMINGS.antiBusyWaveRestMs / 1000)}s trước đợt tiếp...`;
            renderUI();
            await bgClock.sleep(TIMINGS.antiBusyWaveRestMs, sweepAborted);
            continue;
          }
        }
        await bgClock.sleep(TIMINGS.sweepDelayMs, sweepAborted);
      }
      if (!sweepAborted()) {
        await refreshAllData(true);
        state.statusText = hitDailyLimit
          ? `👑 Đã đạt giới hạn ${getFreeDailyLimit()} nhiệm vụ/ngày (Free) — nâng cấp Pro để không giới hạn`
          : state.skippedQuests.size > 0
            ? `🎉 Đã chạy xong chuỗi Quest! (${state.skippedQuests.size} Quest cần thao tác thủ công)`
            : '🎉 Đã hoàn thành liên tục toàn bộ Quest khả dụng!';
      }
    } finally {
      state.sweepRunning = false;
      state.continuousMode = false;
      try { sessionStorage.removeItem(KEYS.continuous); } catch (_) {}
      renderUI();
      notifyIdleIfDrained();
    }
  }

  async function stopAllActive() {
    state.stopEpoch++;
    state.queueAbort = true;
    state.continuousMode = false;
    try { sessionStorage.removeItem(KEYS.continuous); } catch (_) {}
    clearAllQueues();
    for (const t of state.activeTasks.values()) try { t.cancel(); } catch (_) {}
    await removeAllSpoofs();
    const deadline = Date.now() + 4000;
    while (state.activeTasks.size > 0 && Date.now() < deadline) {
      bgClock.wakeCancelled();
      await new Promise((r) => setTimeout(r, 25));
    }
    state.queueAbort = false;
    state.statusText = '⏹ Đã dừng toàn bộ hàng chờ và khôi phục trạng thái sạch';
    syncQuestsFromStore();
    notifyIdleIfDrained();
  }

  function setGameConcurrency(nextConc) {
    state.gameConcurrency = nextConc === 2 ? 2 : 1;
    try { localStorage.setItem(KEYS.gameConc, String(state.gameConcurrency)); } catch (_) {}
    pumpLane('game');
    renderUI();
  }

  function openDiscordQuestHome() {
    try { window.history.pushState({}, '', '/quest-home'); window.dispatchEvent(new PopStateEvent('popstate')); } catch (_) { location.hash = ''; }
    state.panelOpen = false;
    renderUI();
  }

  function configureAutoPilot(enabled) {
    state.autoPilot = Boolean(enabled);
    try { localStorage.setItem(KEYS.autopilot, state.autoPilot ? '1' : '0'); } catch (_) {}
    if (state.autoPilotTimer) { clearInterval(state.autoPilotTimer); state.autoPilotTimer = null; }
    if (state.autoPilot) {
      state.autoPilotTimer = setInterval(async () => {
        if (state.disposed || isEngineBusy()) return;
        await refreshAllData(true);
        if (state.quests.some((q) => !q.completed && !q.expired && q.supported)) runAllPendingQuests();
      }, 10 * 60 * 1000);
    }
    renderUI();
  }

  // ==================== FOCUS-SAFE & CSS-CLEAN UI RENDERER ====================
  function h(tag, cls, txt, ...kids) {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (txt !== undefined && txt !== null) el.textContent = String(txt);
    for (const k of kids) if (k) el.appendChild(k);
    return el;
  }
  const btn = (cls, txt, onClick, title) => {
    const b = h('button', cls, txt);
    b.type = 'button';
    if (title) b.title = title;
    if (onClick) b.addEventListener('click', onClick);
    return b;
  };
  const fmtSec = (s) => { const n = Math.max(0, Math.floor(Number(s) || 0)); return `${Math.floor(n / 60)}:${String(n % 60).padStart(2, '0')}`; };
  const fmtProgressLabel = (q) => {
    const pct = Math.min(100, Math.round((q.progress / q.target) * 100));
    return q.taskKey === 'ACHIEVEMENT_IN_ACTIVITY' || q.taskKey === 'ACHIEVEMENT_IN_GAME' ? `${Math.floor(q.progress)} / ${q.target} mốc (${pct}%)` : `${fmtSec(q.progress)} / ${fmtSec(q.target)} (${pct}%)`;
  };
  const TASK_LABELS = { WATCH_VIDEO: '📺 Video', WATCH_VIDEO_ON_MOBILE: '📺 Video', PLAY_ON_DESKTOP: '🎮 Chơi Game', STREAM_ON_DESKTOP: '📡 Stream', PLAY_ACTIVITY: '☁️ Cloud Activity', ACHIEVEMENT_IN_ACTIVITY: '🕹️ Mốc Activity', ACHIEVEMENT_IN_GAME: '🕹️ Mốc Activity', PLAY_ON_XBOX: '🎮 Chỉ Xbox (Server)', PLAY_ON_PLAYSTATION: '🎮 Chỉ PS5 (Server)' };
  const taskBadgeLabel = (k) => TASK_LABELS[k] || k;

  function ensureStyles() {
    let st = document.getElementById(IDS.style);
    if (!st) { st = document.createElement('style'); st.id = IDS.style; (document.head || document.documentElement).appendChild(st); }
    const css = [
      `#${IDS.dock}{position:fixed;right:16px;bottom:118px;z-index:2147483200;font-family:'gg sans','Segoe UI',system-ui,sans-serif;color:#f2f3f5;user-select:none}`,
      `#${IDS.pill}{display:inline-flex;align-items:center;gap:7px;padding:7px 13px;border-radius:999px;border:1px solid rgba(129,140,248,.42);background:rgba(17,19,28,.88);backdrop-filter:blur(14px);color:#f8fafc;font-size:12.5px;font-weight:700;cursor:pointer;box-shadow:0 8px 24px rgba(0,0,0,.45);transition:transform .14s,border-color .14s,background .14s}#${IDS.pill}:hover{transform:translateY(-1px);border-color:#818cf8;background:rgba(30,34,52,.95)}#${IDS.pill} .q-dot{width:8px;height:8px;border-radius:50%;background:#4ade80;box-shadow:0 0 8px #4ade80}#${IDS.pill} .q-dot.busy{background:#38bdf8;box-shadow:0 0 10px #38bdf8;animation:agyQPulse 1.1s infinite alternate}#${IDS.pill} .q-badge{background:linear-gradient(135deg,#5865f2,#7c3aed);color:#fff;font-size:10.5px;font-weight:800;padding:1px 6px;border-radius:999px}#${IDS.pill} .q-badge.claim{background:linear-gradient(135deg,#f59e0b,#ec4899)}`,
      `#${IDS.panel}{position:absolute;right:0;bottom:44px;width:426px;max-height:78vh;display:none;flex-direction:column;border-radius:14px;border:1px solid rgba(148,163,184,.22);background:rgba(15,17,26,.96);backdrop-filter:blur(20px);box-shadow:0 20px 50px rgba(0,0,0,.68);overflow:hidden}#${IDS.panel}.open{display:flex}`,
      `.agy-qh-hd{display:flex;align-items:center;justify-content:space-between;padding:12px 14px;border-bottom:1px solid rgba(255,255,255,.08);background:linear-gradient(90deg,rgba(88,101,242,.18),rgba(56,189,248,.08))}.agy-qh-title{display:flex;align-items:center;gap:8px;font-size:14px;font-weight:800;color:#fff}.agy-qh-orbs{font-size:11.5px;font-weight:700;padding:3px 9px;border-radius:999px;background:rgba(168,85,247,.2);border:1px solid rgba(192,132,252,.38);color:#e9d5ff}.agy-qh-quota{cursor:pointer;font-size:10px;font-weight:700;padding:2px 7px;border-radius:999px;background:rgba(255,255,255,.09);color:#cbd5e1;border:1px solid rgba(255,255,255,.16)}.agy-qh-quota.limit{background:rgba(239,68,68,.24);color:#fca5a5}.agy-qh-quota.pro{font-weight:800;background:linear-gradient(135deg,#a78bfa,#5865f2);color:#fff;border:0}.agy-qh-quota.locked{font-weight:800;background:rgba(239,68,68,.3);color:#fecaca;border-color:#ef4444}`,
      `.agy-qh-bar{display:flex;gap:6px;padding:9px 12px;border-bottom:1px solid rgba(255,255,255,.06);align-items:center;flex-wrap:wrap}.agy-qh-btn{border:1px solid rgba(255,255,255,.14);background:rgba(255,255,255,.06);color:#e2e8f0;font:inherit;font-size:11.5px;font-weight:700;padding:5px 9px;border-radius:8px;cursor:pointer;transition:background .14s,border-color .14s}.agy-qh-btn:hover{background:rgba(255,255,255,.14);border-color:rgba(255,255,255,.28)}.agy-qh-btn.primary{background:linear-gradient(135deg,#5865f2,#6366f1);border-color:#818cf8;color:#fff}.agy-qh-btn.primary:hover{filter:brightness(1.1)}.agy-qh-btn.queued{background:rgba(16,185,129,.16);border-color:rgba(52,211,153,.4);color:#a7f3d0}.agy-qh-btn.danger{background:rgba(239,68,68,.18);border-color:rgba(248,113,113,.4);color:#fecaca}.agy-qh-btn.claim{background:linear-gradient(135deg,#059669,#10b981);border-color:#34d399;color:#fff}.agy-qh-btn.xs{padding:2px 6px;font-size:9.5px}.agy-qh-btn.sm{padding:5px 10px;font-size:11px;white-space:nowrap}.agy-qh-btn.link{padding:3px 8px}.agy-qh-btn.ad-cta{flex-shrink:0;padding:2px 7px;font-size:10.5px;background:#5865f2;border-color:#7289da;color:#fff}.agy-qh-btn.lk-copy{padding:7px 14px;font-size:11.5px}.agy-qh-btn.ov-cta{width:100%;max-width:330px;padding:11px 16px;font-size:13.5px;font-weight:800;border-radius:10px;background:linear-gradient(135deg,#5865f2,#a78bfa);border:0;color:#fff;box-shadow:0 10px 28px rgba(88,101,242,.45);margin-bottom:8px}`,
      `.agy-qh-chk{display:flex;align-items:center;gap:4px;font-size:11px;color:#cbd5e1;cursor:pointer}.agy-qh-chk.right{margin-left:auto;gap:5px}.agy-qh-pro-pill{font-size:8.5px;font-weight:800;padding:1px 4px;border-radius:4px;background:linear-gradient(135deg,#a78bfa,#5865f2);color:#fff;letter-spacing:.3px}`,
      `.agy-qh-lic{padding:9px 10px;border-bottom:1px solid rgba(255,255,255,.08);background:rgba(88,101,242,.09);display:grid;gap:7px;font-size:11px}.agy-qh-accbar{padding:6px 10px;border-bottom:1px solid rgba(255,255,255,.07);background:rgba(88,101,242,.08);display:grid;gap:5px;font-size:11px}.agy-qh-coolbar{padding:6px 10px;border-bottom:1px solid rgba(245,158,11,.35);background:rgba(245,158,11,.14);color:#fde68a;font-size:11px;font-weight:700;line-height:1.35}.agy-qh-acc{display:flex;align-items:center;justify-content:space-between;gap:6px;padding:6px 8px;border-radius:8px;background:rgba(16,185,129,.12);border:1px solid rgba(16,185,129,.3)}.agy-qh-acc-l{display:flex;align-items:center;gap:6px;min-width:0;color:#d1fae5;font-size:11px;font-weight:700}.agy-qh-av{width:18px;height:18px;border-radius:50%;object-fit:cover;flex-shrink:0}.agy-qh-trunc{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.agy-qh-acts{display:flex;gap:4px;flex-shrink:0}.agy-qh-login-row{display:flex;align-items:center;justify-content:space-between;gap:8px;color:#cbd5e1}.agy-qh-codebox{padding:7px 10px;border-radius:8px;background:rgba(88,101,242,.2);border:1px solid rgba(167,139,250,.55);display:flex;align-items:center;justify-content:space-between;gap:8px}.agy-qh-code{color:#f5f3ff;font-size:11.5px;font-weight:800;letter-spacing:.06em}.agy-qh-code-sub{color:#fde68a;font-size:10px}.agy-qh-details{color:#94a3b8;font-size:10.5px}.agy-qh-sum{cursor:pointer;user-select:none}.agy-qh-det-in{display:grid;gap:6px;margin-top:6px}.agy-qh-hwid-row{display:flex;align-items:center;justify-content:space-between;gap:6px;color:#cbd5e1;font-size:10px}.agy-qh-inp-row{display:flex;gap:6px}.agy-qh-warn-txt{font-size:10px;color:#fca5a5}`,
      `.agy-qh-tabs{display:flex;gap:4px;padding:7px 12px;border-bottom:1px solid rgba(255,255,255,.06)}.agy-qh-tab{flex:1;text-align:center;padding:5px 4px;border-radius:7px;font-size:11.5px;font-weight:700;color:#94a3b8;cursor:pointer;background:transparent;border:none}.agy-qh-tab.active{background:rgba(88,101,242,.24);color:#fff}.agy-qh-list{flex:1;overflow-y:auto;padding:10px 12px;display:flex;flex-direction:column;gap:8px;max-height:48vh}.agy-qh-sim-res{display:flex;flex-direction:column;gap:6px}.agy-qh-empty{padding:26px 12px;text-align:center;color:#94a3b8;font-size:12.5px}`,
      `.agy-qh-card{padding:10px 11px;border-radius:10px;border:1px solid rgba(255,255,255,.08);background:rgba(255,255,255,.035);display:flex;flex-direction:column;gap:6px}.agy-qh-card.running{border-color:#38bdf8;background:rgba(56,189,248,.09)}.agy-qh-card.queued{border-color:rgba(52,211,153,.45);background:rgba(16,185,129,.06)}.agy-qh-row{display:flex;justify-content:space-between;align-items:center;gap:8px}.agy-qh-qname{font-size:12.5px;font-weight:700;color:#f8fafc;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.agy-qh-sub{font-size:11px;color:#94a3b8;display:flex;gap:6px;align-items:center;flex-wrap:wrap}.agy-qh-time{margin-left:auto}.agy-qh-tag{padding:1px 6px;border-radius:5px;background:rgba(148,163,184,.16);color:#cbd5e1;font-size:10.5px;font-weight:600}.agy-qh-tag.reward{background:rgba(168,85,247,.2);color:#e9d5ff}.agy-qh-tag.warn{background:rgba(245,158,11,.18);color:#fde68a}.agy-qh-prog{height:5px;border-radius:999px;background:rgba(255,255,255,.1);overflow:hidden}.agy-qh-prog>i{display:block;height:100%;background:linear-gradient(90deg,#5865f2,#38bdf8);transition:width .3s ease}`,
      `.agy-qh-hwid-locked{position:absolute;inset:42px 0 0 0;z-index:50;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;padding:22px;background:radial-gradient(circle at 50% 0%,rgba(239,68,68,.35),rgba(12,13,20,.98) 62%);backdrop-filter:blur(12px);border-radius:0 0 14px 14px}.agy-qh-lk-badge{font-size:11px;font-weight:900;letter-spacing:.7px;padding:4px 12px;border-radius:999px;background:#ef4444;color:#fff;margin-bottom:10px}.agy-qh-lk-title{font-size:18px;font-weight:900;color:#fecaca;margin-bottom:8px}.agy-qh-lk-sub{font-size:12px;color:#cbd5e1;max-width:330px;line-height:1.5;margin-bottom:14px}.agy-qh-lk-code{font-family:monospace;font-size:12.5px;font-weight:800;padding:8px 14px;border-radius:8px;background:rgba(0,0,0,.45);border:1px solid rgba(239,68,68,.5);color:#fca5a5;margin-bottom:12px}`,
      `.agy-qh-adbreak-overlay{position:absolute;inset:0;z-index:40;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;padding:16px 20px;background:radial-gradient(circle at 50% 0%,rgba(29,185,84,.28),rgba(88,101,242,.22) 38%,rgba(12,14,24,.97) 72%);backdrop-filter:blur(10px);border-radius:14px}.agy-qh-ad-vid-wrap{position:relative;width:100%;max-width:340px;aspect-ratio:16/9;border-radius:12px;overflow:hidden;border:1px solid rgba(29,185,84,.45);box-shadow:0 10px 28px rgba(0,0,0,.45);margin-bottom:10px;background:#0b0d17}.agy-qh-ad-vid{width:100%;height:100%;object-fit:cover;display:block}.agy-qh-ad-mute{position:absolute;top:7px;right:7px;z-index:2;border:1px solid rgba(255,255,255,.28);border-radius:999px;padding:3px 9px;background:rgba(11,13,23,.72);color:#fff;font-size:10.5px;font-weight:700;cursor:pointer}.agy-qh-ov-crown{font-size:11px;font-weight:800;letter-spacing:.7px;padding:4px 12px;border-radius:999px;background:linear-gradient(135deg,#1db954,#5865f2);color:#fff;margin-bottom:8px}.agy-qh-ov-hd{font-size:18px;font-weight:900;color:#fff;line-height:1.25;margin-bottom:6px}.agy-qh-ov-sub{font-size:12px;color:#cbd5e1;max-width:340px;line-height:1.45;margin-bottom:10px}.agy-qh-ov-perks{width:100%;max-width:330px;text-align:left;background:rgba(0,0,0,.35);border:1px solid rgba(255,255,255,.12);border-radius:10px;padding:9px 12px;margin-bottom:12px;font-size:11.5px;color:#e2e8f0;line-height:1.6;white-space:pre-line}.agy-qh-ad-count{font-size:38px;font-weight:900;line-height:1;color:#fde68a;margin-bottom:6px}.agy-qh-ov-bar{width:100%;max-width:330px;height:8px;border-radius:999px;background:rgba(255,255,255,.12);overflow:hidden;margin-bottom:10px}.agy-qh-ad-fill{height:100%;border-radius:999px;background:linear-gradient(90deg,#1db954,#a78bfa,#34d399);transition:width .4s linear}.agy-qh-ov-note,.agy-qh-ad-wait{font-size:11px;color:#94a3b8}.agy-qh-ov-note{margin-bottom:10px}`,
      `.agy-qh-ad{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:6px 10px;border-top:1px solid rgba(255,255,255,.07);background:linear-gradient(90deg,rgba(88,101,242,.12),rgba(168,85,247,.08));font-size:11px;color:#cbd5e1}.agy-qh-ad-l{display:flex;align-items:center;gap:6px;min-width:0;overflow:hidden}.agy-qh-ad-tag{flex-shrink:0;font-size:9.5px;font-weight:800;letter-spacing:.4px;padding:1px 5px;border-radius:4px;background:rgba(168,85,247,.28);color:#e9d5ff;border:1px solid rgba(192,132,252,.35)}.agy-qh-ft{padding:8px 12px;border-top:1px solid rgba(255,255,255,.07);font-size:11px;color:#94a3b8;display:flex;justify-content:space-between;align-items:center;gap:8px;background:rgba(0,0,0,.22)}.agy-qh-inp{width:100%;padding:7px 10px;border-radius:8px;border:1px solid rgba(255,255,255,.16);background:rgba(0,0,0,.35);color:#fff;font:inherit;font-size:12px;outline:none;box-sizing:border-box}.agy-qh-inp.sm{flex:1;padding:5px 8px;font-size:11px}.agy-qh-inp:focus{border-color:#818cf8}@keyframes agyQPulse{from{opacity:.45;transform:scale(.9)}to{opacity:1;transform:scale(1.15)}}`,
    ].join('\n');
    if (st.textContent !== css) st.textContent = css;
  }

  function ensureShell() {
    ensureStyles();
    if (!document.body) return null;
    let dock = document.getElementById(IDS.dock);
    if (!dock) { dock = h('div'); dock.id = IDS.dock; document.body.appendChild(dock); }
    if (!dock.dataset || dock.dataset.qhubInstance !== INSTANCE_ID) {
      if (dock.dataset) dock.dataset.qhubInstance = INSTANCE_ID;
      dock.textContent = '';
      const panel = h('div'); panel.id = IDS.panel;
      const pill = btn('', '', () => {
        state.panelOpen = !state.panelOpen;
        state.lastRenderSig = '';
        if (state.panelOpen) { syncQuestsFromStore(); if (state.orbsBalance === null) refreshAllData(true); }
        renderUI();
      }, 'Mở Quest Helper ngay trong Discord (Ctrl+Shift+Q)');
      pill.id = IDS.pill;
      dock.append(panel, pill);
      state.lastRenderSig = '';
    }
    return dock;
  }

  function buildStructuralSignature(todoList, claimList, doneList, isBusy, totalQueued) {
    const manualSpoofs = [...state.spoof.games.values()].filter((e) => !e.questId).map((e) => e.appId).join(',');
    const rows = state.quests.map((q) => `${q.id}:${q.running ? 'R' : q.queued ? 'Q' + q.queueIndex : q.completed ? (q.claimed ? 'D' : 'C') : 'T'}:${q.skipReason}`).join('|');
    return [
      state.panelOpen ? 1 : 0, state.activeTab, state.loading ? 1 : 0, state.sweepRunning ? 1 : 0, isBusy ? 1 : 0,
      state.autoPilot ? 1 : 0, state.achievementBypass ? 1 : 0, state.antiBusyShield ? 1 : 0,
      state.discordCooldownUntil > Date.now() ? 1 : 0, state.licenseDrawerOpen ? 1 : 0,
      state.deviceLoginCode, state.sec.deviceAccount || state.sec.googleProfile ? 1 : 0, state.sec.plan,
      state.adBreak ? 1 : 0, isProActive() ? 1 : 0, isHwidLocked() ? 1 : 0,
      getDailyQuestCount(), getFreeDailyLimit(), state.gameConcurrency, state.orbsBalance ?? 'null',
      todoList.length, claimList.length, doneList.length, totalQueued, manualSpoofs, rows,
    ].join('#');
  }

  function updatePillDOM(pill, todoList, claimList, isBusy, totalQueued) {
    pill.textContent = '';
    const activeCount = state.activeTasks.size || state.spoof.games.size;
    pill.append(
      h('span', 'q-dot' + (isBusy ? ' busy' : '')),
      h('span', '', isBusy ? `⚡ Đang chạy ${activeCount}${totalQueued > 0 ? ` (+${totalQueued} chờ)` : ''}` : '🎯 Quest Helper')
    );
    if (claimList.length > 0) pill.appendChild(h('span', 'q-badge claim', `🎁 ${claimList.length}`));
    else if (todoList.length > 0) pill.appendChild(h('span', 'q-badge', String(todoList.length)));
  }

  function updateDynamicProgressInPlace(panel) {
    const stEl = panel.querySelector('.agy-qh-status-txt');
    if (stEl) stEl.textContent = state.statusText;
    for (const q of state.quests) {
      const card = panel.querySelector(`[data-quest-id="${q.id}"]`);
      if (!card) continue;
      const t = card.querySelector('.agy-qh-time');
      if (t) t.textContent = fmtProgressLabel(q);
      const f = card.querySelector('.agy-qh-prog-fill');
      if (f) f.style.width = `${Math.min(100, Math.round((q.progress / q.target) * 100))}%`;
    }
  }

  function renderUI() {
    if (state.disposed) return;
    const dock = ensureShell();
    if (!dock) return;
    const pill = document.getElementById(IDS.pill);
    const panel = document.getElementById(IDS.panel);
    if (!pill || !panel) return;

    const todoList = state.quests.filter((q) => !q.completed && !q.expired);
    const claimList = state.quests.filter((q) => q.completed && !q.claimed);
    const doneList = state.quests.filter((q) => q.claimed);
    const totalQueued = totalQueuedCount();
    const isBusy = isEngineBusy() || state.spoof.games.size > 0;

    updatePillDOM(pill, todoList, claimList, isBusy, totalQueued);
    panel.classList.toggle('open', state.panelOpen);
    if (!state.panelOpen) return;

    const sig = buildStructuralSignature(todoList, claimList, doneList, isBusy, totalQueued);
    const simInputFocused = Boolean(document.activeElement && document.activeElement.classList && document.activeElement.classList.contains('agy-qh-inp'));
    if (sig === state.lastRenderSig || (simInputFocused && state.activeTab === 'sim')) { updateDynamicProgressInPlace(panel); return; }
    state.lastRenderSig = sig;
    const oldList = panel.querySelector('.agy-qh-list');
    const prevScrollTop = oldList ? oldList.scrollTop : 0;
    panel.textContent = '';

    // 1. Header
    const proOn = isProActive();
    const locked = isHwidLocked();
    const used = getDailyQuestCount();
    const lim = getFreeDailyLimit();
    const titleWrap = h('div', 'agy-qh-title', '🎯 Discord Quest Helper', state.orbsBalance !== null ? h('span', 'agy-qh-orbs', `🔮 ${state.orbsBalance} Orbs`) : null);
    const quotaTag = btn(
      'agy-qh-quota' + (locked ? ' locked' : proOn ? ' pro' : used >= lim ? ' limit' : ''),
      locked ? '🔒 KHÓA HWID' : proOn ? '🔑 PRO ∞' : `🔑 ${used}/${lim} hôm nay`,
      () => { state.licenseDrawerOpen = !state.licenseDrawerOpen; state.lastRenderSig = ''; renderUI(); },
      locked || proOn ? '' : 'Bấm để xem mã HWID hoặc nhập khóa kích hoạt Pro'
    );
    titleWrap.appendChild(quotaTag);
    panel.appendChild(h('div', 'agy-qh-hd', null, titleWrap, btn('agy-qh-btn', '✕', () => { state.panelOpen = false; state.lastRenderSig = ''; renderUI(); })));

    // 2. Action Toolbar
    const btnRunAll = btn('agy-qh-btn primary', state.sweepRunning ? `⚡ Liên tục (${state.activeTasks.size} chạy / ${totalQueued} chờ)` : `⚡ Chạy Liên Tục (${todoList.filter((q) => q.supported).length})`, () => runAllPendingQuests());
    btnRunAll.disabled = state.sweepRunning;
    const bar = h('div', 'agy-qh-bar', null,
      btnRunAll,
      btn('agy-qh-btn', `🎮 ${state.gameConcurrency}x`, () => setGameConcurrency(state.gameConcurrency === 1 ? 2 : 1), 'Số Game Quest giả lập song song (1x an toàn mặc định, 2x chạy kép)'),
      btn('agy-qh-btn', state.loading ? '...' : '🔄', () => refreshAllData(false), 'Làm mới danh sách Quest'),
      isBusy ? btn('agy-qh-btn danger', '⏹ Dừng hết', () => stopAllActive()) : null
    );
    const achChk = h('input'); achChk.type = 'checkbox'; achChk.checked = proOn && state.achievementBypass;
    achChk.addEventListener('change', () => {
      if (!isProActive()) {
        achChk.checked = false;
        state.statusText = '👑 Tự động Mốc Activity thuộc phiên bản Pro — bấm Xem gói Pro để mở khóa';
        openSafeExternalUrl('https://ganznosuy.github.io/in-discord-quest-helper/#pro');
        renderUI();
        return;
      }
      state.achievementBypass = achChk.checked;
      try { localStorage.setItem(KEYS.achBypass, state.achievementBypass ? '1' : '0'); } catch (_) {}
      state.lastRenderSig = ''; syncQuestsFromStore();
    });
    const achLbl = h('label', 'agy-qh-chk', null, achChk, h('span', '', 'Mốc Activity'), h('span', 'agy-qh-pro-pill', 'PRO'));
    achLbl.title = proOn ? 'PRO: Tự động hoàn thành ACHIEVEMENT_IN_ACTIVITY qua OAuth2 tạm' : 'Tính năng Pro: Nâng cấp Pro để mở khóa Mốc Activity';
    const abChk = h('input'); abChk.type = 'checkbox'; abChk.checked = isProAntiBusyActive();
    abChk.addEventListener('change', () => {
      if (!isProActive()) {
        abChk.checked = false;
        state.statusText = '👑 Lá chắn chống "Bạn bận rộn quá!" & tự chạy tiếp sau cooldown chỉ dành cho bản Pro';
        openSafeExternalUrl('https://ganznosuy.github.io/in-discord-quest-helper/#pro');
        renderUI();
        return;
      }
      state.antiBusyShield = abChk.checked;
      try { localStorage.setItem(KEYS.antiBusy, state.antiBusyShield ? '1' : '0'); } catch (_) {}
      state.lastRenderSig = ''; renderUI();
    });
    const abLbl = h('label', 'agy-qh-chk', null, abChk, h('span', '', '🛡️ Chống "Tại sao ư?"'), h('span', 'agy-qh-pro-pill', 'PRO'));
    abLbl.title = proOn ? 'PRO: Chạy chậm nhịp 1x, ưu tiên quest Orbs cao & đã nhận, tự chạy tiếp khi hết cooldown' : 'Tính năng Pro: Chống thông báo "Bạn bận rộn quá!"';
    const autoChk = h('input'); autoChk.type = 'checkbox'; autoChk.checked = state.autoPilot;
    autoChk.addEventListener('change', () => configureAutoPilot(autoChk.checked));
    bar.append(achLbl, abLbl, h('label', 'agy-qh-chk right', null, autoChk, h('span', '', 'Tự canh 24/7')));
    panel.appendChild(bar);

    // 2a. Always-visible compact Account Bar (no need to click quota badge to find login)
    if (!locked) {
      const accBar = h('div', 'agy-qh-accbar');
      const activeAcc = state.sec.deviceAccount || state.sec.googleProfile;
      if (activeAcc) {
        const gpLeft = h('div', 'agy-qh-acc-l');
        if (activeAcc.picture && /^https:\/\//i.test(String(activeAcc.picture))) {
          const av = h('img', 'agy-qh-av'); av.src = activeAcc.picture; av.referrerPolicy = 'no-referrer';
          gpLeft.appendChild(av);
        }
        gpLeft.appendChild(h('span', 'agy-qh-trunc', `${activeAcc.name}${activeAcc.email ? ' • ' + activeAcc.email : ''}`));
        const acts = h('div', 'agy-qh-acts', null,
          state.sec.hasRefreshToken ? btn('agy-qh-btn xs', '↻', () => { refreshDeviceSession().catch(() => {}); }, 'Đồng bộ lại quyền Pro') : null,
          btn('agy-qh-btn xs', 'Đăng xuất', () => { unlinkGoogleAccount().catch(() => {}); })
        );
        accBar.appendChild(h('div', 'agy-qh-acc', null, gpLeft, acts));
      } else {
        accBar.appendChild(h('div', 'agy-qh-login-row', null,
          h('span', 'agy-qh-trunc', proOn ? `👑 PRO (${state.sec.plan}) · Đồng bộ sang Web` : 'Đồng bộ Pro giữa Discord & Web'),
          btn('agy-qh-btn primary xs', '🔐 Đăng nhập (Google / Discord)', () => { startDeviceLoginFlow().catch(() => {}); })
        ));
      }
      if (state.deviceLoginCode) {
        accBar.appendChild(h('div', 'agy-qh-codebox', null,
          h('span', 'agy-qh-code', `Mã xác nhận: ${state.deviceLoginCode}`),
          h('span', 'agy-qh-code-sub', 'Đang chờ xác nhận trên web...')
        ));
      }
      panel.appendChild(accBar);
    }

    // 2a-bis. Discord "Bạn bận rộn quá!" Cooldown Banner
    if (state.discordCooldownUntil > Date.now()) {
      const remSec = Math.max(0, Math.ceil((state.discordCooldownUntil - Date.now()) / 1000));
      const hh = String(Math.floor(remSec / 3600)).padStart(2, '0');
      const mm = String(Math.floor((remSec % 3600) / 60)).padStart(2, '0');
      const ss = String(remSec % 60).padStart(2, '0');
      const coolMsg = isProAntiBusyActive()
        ? `🛡️ Discord báo "Bạn bận rộn quá!" — còn ${hh}:${mm}:${ss} · Pro sẽ tự chạy tiếp khi mở khóa (quest đã nhận vẫn chạy bình thường)`
        : `⏳ Discord báo "Bạn bận rộn quá!" — còn ${hh}:${mm}:${ss} · Nâng cấp Pro để bật lá chắn tránh bị chặn & tự chạy tiếp`;
      panel.appendChild(h('div', 'agy-qh-coolbar', coolMsg));
    }

    // 2b. Optional License / Voucher Drawer (toggled via quota badge)
    if (state.licenseDrawerOpen && !locked) {
      const licBox = h('div', 'agy-qh-lic');
      if (!proOn) {
        const copyBtn = btn('agy-qh-btn xs', 'Copy HWID', () => { try { navigator.clipboard.writeText(state.sec.hwid); copyBtn.textContent = 'Đã copy ✓'; } catch (_) {} });
        const licInp = h('input', 'agy-qh-inp sm'); licInp.placeholder = 'Dán mã quà tặng Ed25519 (IDQH1....)';
        const maxS = getMaxBypassStrikes();
        const rem = Math.max(0, maxS - (state.sec.strikes || 0));
        licBox.appendChild(h('details', 'agy-qh-details', null,
          h('summary', 'agy-qh-sum', 'Nhập mã quà tặng / thông tin thiết bị (tùy chọn)'),
          h('div', 'agy-qh-det-in', null,
            h('div', 'agy-qh-hwid-row', null, h('span', '', `HWID: ${state.sec.hwid}`), copyBtn),
            h('div', 'agy-qh-inp-row', null, licInp, btn('agy-qh-btn primary sm', 'Kích hoạt', () => { activateLicenseKey(licInp.value).catch(() => {}); })),
            h('div', 'agy-qh-warn-txt', state.licenseInputMsg || `⚠ Bảo vệ chống bypass: còn ${rem}/${maxS} lượt thử trước khi khóa thiết bị.`)
          )
        ));
      } else {
        const copyBtn = btn('agy-qh-btn xs', 'Copy HWID', () => { try { navigator.clipboard.writeText(state.sec.hwid); copyBtn.textContent = 'Đã copy ✓'; } catch (_) {} });
        licBox.appendChild(h('div', 'agy-qh-hwid-row', null, h('span', '', `👑 ${state.sec.plan} · HWID: ${state.sec.hwid}`), copyBtn));
      }
      panel.appendChild(licBox);
    }

    // 3. Tabs
    const tabs = h('div', 'agy-qh-tabs');
    for (const [tKey, tName] of [['todo', `Cần làm (${todoList.length})`], ['claim', `Nhận quà (${claimList.length})`], ['done', `Đã xong (${doneList.length})`], ['sim', '🎮 Giả lập']]) {
      tabs.appendChild(btn('agy-qh-tab' + (state.activeTab === tKey ? ' active' : ''), tName, () => { state.activeTab = tKey; state.lastRenderSig = ''; renderUI(); }));
    }
    panel.appendChild(tabs);

    // 4. List
    const list = h('div', 'agy-qh-list');
    if (state.activeTab === 'sim') {
      const mods = discoverModules();
      const allGames = (mods && mods.DetectableGameStore && Array.isArray(mods.DetectableGameStore.games)) ? mods.DetectableGameStore.games : [];
      for (const e of state.spoof.games.values()) {
        if (e.questId) continue;
        list.appendChild(h('div', 'agy-qh-card running', null, h('div', 'agy-qh-row', null, h('div', 'agy-qh-qname', `🟢 Đang giả lập: ${e.appName}`), btn('agy-qh-btn danger', '⏹ Dừng', () => removeSpoofEntry(e.key)))));
      }
      const inp = h('input', 'agy-qh-inp');
      inp.placeholder = `Tìm trong ${allGames.length.toLocaleString()} game Discord (có thể bật nhiều game)...`;
      inp.value = state.simSearch;
      const resultsBox = h('div', 'agy-qh-sim-res');
      inp.addEventListener('input', () => { state.simSearch = inp.value; renderSimResults(resultsBox, allGames); });
      list.append(inp, resultsBox);
      renderSimResults(resultsBox, allGames);
    } else {
      const shown = state.activeTab === 'todo' ? todoList : state.activeTab === 'claim' ? claimList : doneList;
      if (shown.length === 0) {
        list.appendChild(h('div', 'agy-qh-empty', state.activeTab === 'todo' ? '🎉 Tuyệt vời! Không có Quest nào tồn đọng.' : state.activeTab === 'claim' ? 'Không có phần thưởng nào chưa nhận.' : 'Chưa có lịch sử Quest đã nhận.'));
      } else {
        for (const q of shown) {
          const card = h('div', 'agy-qh-card' + (q.running ? ' running' : q.queued ? ' queued' : ''));
          card.dataset.questId = q.id;
          const qTitle = h('div', 'agy-qh-qname', q.questName);
          qTitle.title = `${q.gameTitle} — ${q.questName}`;
          let actionEl;
          if (q.running) actionEl = btn('agy-qh-btn danger', '⏹ Dừng', () => stopSingleQuest(q.id));
          else if (q.queued) actionEl = btn('agy-qh-btn queued', `⏳ Chờ #${q.queueIndex} ✕`, () => dequeueQuestById(q.id), 'Bấm để bỏ khỏi hàng chờ');
          else if (!q.completed) {
            const gameFull = (q.taskKey === 'PLAY_ON_DESKTOP' || q.taskKey === 'STREAM_ON_DESKTOP') && state.gameWorkers >= state.gameConcurrency;
            actionEl = btn('agy-qh-btn primary', !q.supported ? '🕹️ Mở Quest' : gameFull ? '➕ Xếp hàng' : '▶ Làm ngay', () => (q.supported ? enqueueQuestById(q.id, true) : openDiscordQuestHome()));
          } else if (!q.claimed) actionEl = btn('agy-qh-btn claim', '🎁 Nhận quà', () => openDiscordQuestHome());
          else actionEl = h('span', 'agy-qh-tag', '✓ Đã nhận');

          const pct = Math.min(100, Math.round((q.progress / q.target) * 100));
          const sub = h('div', 'agy-qh-sub', null, h('span', 'agy-qh-tag', taskBadgeLabel(q.taskKey)), h('span', 'agy-qh-tag reward', `🎁 ${q.rewardLabel}`), h('span', 'agy-qh-time', fmtProgressLabel(q)), q.skipReason ? h('span', 'agy-qh-tag warn', `⚠️ ${q.skipReason}`) : null);
          const barFill = h('i', 'agy-qh-prog-fill'); barFill.style.width = `${pct}%`;
          card.append(h('div', 'agy-qh-row', null, qTitle, actionEl), sub, h('div', 'agy-qh-prog', null, barFill));
          list.appendChild(card);
        }
      }
    }
    panel.appendChild(list);
    list.scrollTop = prevScrollTop;

    // 4b. HWID Lockout Overlay
    if (locked) {
      const lkCopy = btn('agy-qh-btn lk-copy', 'Sao chép HWID để liên hệ hỗ trợ', () => { try { navigator.clipboard.writeText(state.sec.hwid); lkCopy.textContent = 'Đã sao chép HWID ✓'; } catch (_) {} });
      panel.appendChild(h('div', 'agy-qh-hwid-locked', null,
        h('div', 'agy-qh-lk-badge', '🔒 THIẾT BỊ ĐÃ BỊ KHÓA HWID'),
        h('div', 'agy-qh-lk-title', 'Phát hiện cố gắng Bypass / Giả mạo bản quyền'),
        h('div', 'agy-qh-lk-sub', state.sec.lockReason || 'Thiết bị này đã vượt quá giới hạn bảo mật và bị vô hiệu hóa toàn bộ tính năng Quest Helper.'),
        h('div', 'agy-qh-lk-code', `HWID: ${state.sec.hwid}`),
        lkCopy
      ));
    }

    // 5. AdBreak Overlay (absolute inside panel; NEVER mutates panel.style.position)
    if (state.adBreak && !proOn) {
      const pctDone = Math.min(100, Math.round((((state.adBreak.totalSec || 15) - state.adBreak.remainingSec) / Math.max(1, state.adBreak.totalSec || 15)) * 100));
      const fill = h('div', 'agy-qh-ad-fill'); fill.style.width = `${pctDone}%`;
      let mediaEl;
      if (state.adBreak.videoUrl) {
        const vid = h('video', 'agy-qh-ad-vid');
        vid.src = state.adBreak.videoUrl;
        vid.autoplay = true;
        vid.playsInline = true;
        vid.volume = 0.85;
        vid.muted = Boolean(state.adBreak.muted);
        const muteBtn = btn('agy-qh-ad-mute', vid.muted ? '🔇 Bật tiếng' : '🔊 Tắt tiếng', () => {
          vid.muted = !vid.muted;
          if (state.adBreak) state.adBreak.muted = vid.muted;
          muteBtn.textContent = vid.muted ? '🔇 Bật tiếng' : '🔊 Tắt tiếng';
          if (!vid.muted && typeof vid.play === 'function') vid.play().catch(() => {});
        });
        if (typeof vid.play === 'function') {
          const pp = vid.play();
          if (pp && typeof pp.catch === 'function') {
            pp.catch(() => {
              vid.muted = true;
              if (state.adBreak) state.adBreak.muted = true;
              muteBtn.textContent = '🔇 Bật tiếng';
              try { const retry = vid.play(); if (retry && typeof retry.catch === 'function') retry.catch(() => {}); } catch (_) {}
            });
          }
        }
        mediaEl = h('div', 'agy-qh-ad-vid-wrap', null, vid, muteBtn);
      } else {
        mediaEl = h('div', 'agy-qh-ov-perks', '✓ Không giới hạn quest/ngày (Free: 5/ngày)\n✓ Tự động Mốc Activity (700 Orbs/quest)\n✓ Tắt 100% quảng cáo & không chờ 15s');
      }
      panel.appendChild(h('div', 'agy-qh-adbreak-overlay', null,
        h('div', 'agy-qh-ov-crown', '🎧 QUẢNG CÁO • NÂNG CẤP PRO'),
        h('div', 'agy-qh-ov-hd', state.adBreak.headline || DEFAULT_SPONSOR.interstitial.headline),
        state.adBreak.videoUrl ? null : h('div', 'agy-qh-ov-sub', state.adBreak.subtext || DEFAULT_SPONSOR.interstitial.subtext),
        mediaEl,
        h('div', 'agy-qh-ad-count', `${state.adBreak.remainingSec}s`),
        h('div', 'agy-qh-ov-bar', null, fill),
        h('div', 'agy-qh-ov-note', `Đang tạm dừng: ${state.adBreak.questName}`),
        btn('agy-qh-btn ov-cta', '👑 NÂNG CẤP PRO NGAY (149.000đ TRỌN ĐỜI)', () => openSafeExternalUrl(state.adBreak && state.adBreak.url)),
        h('div', 'agy-qh-ad-wait', `Vui lòng đợi ${state.adBreak.remainingSec} giây để tự tiếp tục...`)
      ));
    }

    // 6. Sponsor Strip & Footer
    const spCfg = getActiveSponsorConfig();
    if (spCfg && spCfg.enabled && !proOn) {
      panel.appendChild(h('div', 'agy-qh-ad', null,
        h('div', 'agy-qh-ad-l', null, h('span', 'agy-qh-ad-tag', spCfg.label || 'SPONSOR'), h('span', 'agy-qh-trunc', spCfg.text || '')),
        btn('agy-qh-btn ad-cta', spCfg.cta || 'Xem ↗', () => openSafeExternalUrl(spCfg.url))
      ));
    }
    panel.appendChild(h('div', 'agy-qh-ft', null, h('span', 'agy-qh-status-txt agy-qh-trunc', state.statusText), btn('agy-qh-btn link', 'Trang Quest ↗', () => openDiscordQuestHome())));
  }

  function renderSimResults(container, allGames) {
    container.textContent = '';
    const q = state.simSearch.trim().toLowerCase();
    const matches = [];
    for (let i = 0; i < allGames.length && matches.length < 25; i++) {
      const g = allGames[i];
      if (g && g.name && (!q || g.name.toLowerCase().includes(q))) matches.push(g);
    }
    for (const g of matches) {
      const spoofKey = `manual:${g.id}`, running = state.spoof.games.has(spoofKey);
      container.appendChild(h('div', 'agy-qh-card' + (running ? ' running' : ''), null,
        h('div', 'agy-qh-row', null,
          h('div', 'agy-qh-qname', g.name),
          btn(running ? 'agy-qh-btn danger' : 'agy-qh-btn primary', running ? '⏹ Dừng' : '▶ Chơi giả lập', async () => {
            try {
              if (state.spoof.games.has(spoofKey)) { await removeSpoofEntry(spoofKey); state.statusText = `⏹ Đã dừng giả lập: ${g.name}`; }
              else { await addSpoofEntry(spoofKey, g.id, g.name, false, null); state.statusText = `🟢 Đang giả lập chơi: ${g.name}`; }
              state.lastRenderSig = ''; renderUI();
            } catch (err) { state.statusText = 'Lỗi giả lập: ' + String((err && err.message) || err); renderUI(); }
          })
        )
      ));
    }
  }

  // ==================== ED25519 LICENSE, QUOTA, SANITIZER & DEVICE LOGIN ====================
  function sanitizeSponsorConfig(raw) {
    const out = { ...DEFAULT_SPONSOR, blockedHwids: [], interstitial: { ...DEFAULT_SPONSOR.interstitial } };
    if (!raw || typeof raw !== 'object') return out;
    if (typeof raw.enabled === 'boolean') out.enabled = raw.enabled;
    if (typeof raw.label === 'string') out.label = raw.label.trim().slice(0, 16) || DEFAULT_SPONSOR.label;
    if (typeof raw.text === 'string') out.text = raw.text.trim().slice(0, 180);
    if (typeof raw.cta === 'string') out.cta = raw.cta.trim().slice(0, 32) || DEFAULT_SPONSOR.cta;
    if (typeof raw.url === 'string' && ALLOWED_SPONSOR_URL_RE.test(raw.url.trim())) out.url = raw.url.trim();
    const lim = Number(raw.freeDailyLimit);
    if (Number.isFinite(lim) && lim >= 1 && lim <= 1000) out.freeDailyLimit = Math.floor(lim);
    const ms = Number(raw.maxBypassStrikes);
    if (Number.isFinite(ms) && ms >= 1 && ms <= 20) out.maxBypassStrikes = Math.floor(ms);
    if (Array.isArray(raw.blockedHwids)) {
      out.blockedHwids = raw.blockedHwids.map((x) => String(x || '').trim().toUpperCase()).filter((x) => /^IDQH-[A-F0-9-]+$/i.test(x));
    }
    if (typeof raw.licenseEndpoint === 'string' && ALLOWED_LICENSE_ENDPOINT_RE.test(raw.licenseEndpoint.trim())) {
      out.licenseEndpoint = raw.licenseEndpoint.trim().replace(/\/+$/, '');
    }
    if (raw.interstitial && typeof raw.interstitial === 'object') {
      const it = raw.interstitial;
      if (typeof it.enabled === 'boolean') out.interstitial.enabled = it.enabled;
      const ch = Number(it.chance); if (Number.isFinite(ch) && ch >= 0 && ch <= 1) out.interstitial.chance = ch;
      const cd = Number(it.cooldownSec); if (Number.isFinite(cd) && cd >= 10 && cd <= 86400) out.interstitial.cooldownSec = Math.floor(cd);
      const wt = Number(it.waitSec); if (Number.isFinite(wt) && wt >= 5 && wt <= 60) out.interstitial.waitSec = Math.floor(wt);
      if (typeof it.headline === 'string' && it.headline.trim()) out.interstitial.headline = it.headline.trim().slice(0, 100);
      if (typeof it.subtext === 'string' && it.subtext.trim()) out.interstitial.subtext = it.subtext.trim().slice(0, 240);
      if (typeof it.url === 'string' && ALLOWED_SPONSOR_URL_RE.test(it.url.trim())) out.interstitial.url = it.url.trim();
    }
    return out;
  }

  function b64ToBytes(b64) {
    const norm = String(b64 || '').replace(/-/g, '+').replace(/_/g, '/');
    const bin = atob(norm + '='.repeat((4 - (norm.length % 4)) % 4));
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  const getEd25519VerifyKey = () => (importedVerifyKeyPromise ||= crypto.subtle.importKey('spki', b64ToBytes(PUBLIC_SPKI_B64), { name: 'Ed25519' }, false, ['verify']));

  async function verifyEd25519TokenRenderer(tokenStr, expectedHwid) {
    const parts = String(tokenStr || '').trim().split('.');
    if (parts.length !== 3 || parts[0] !== 'IDQH1') return { valid: false, reason: 'Định dạng khóa không hợp lệ' };
    try {
      const sigBytes = b64ToBytes(parts[2]);
      if (sigBytes.length !== 64) return { valid: false, reason: 'Chữ ký Ed25519 không hợp lệ' };
      const ok = await crypto.subtle.verify('Ed25519', await getEd25519VerifyKey(), sigBytes, new TextEncoder().encode(`IDQH1.${parts[1]}`));
      if (!ok) return { valid: false, reason: 'Chữ ký khóa giả mạo hoặc không hợp lệ' };
      const p = JSON.parse(new TextDecoder().decode(b64ToBytes(parts[1])));
      if (!p || p.v !== 1 || p.tier !== 'PRO') return { valid: false, reason: 'Nội dung khóa không hợp lệ' };
      if (isDiscordNativeHost && p.hwid === 'IDQH-0000-TEST-0000') return { valid: false, reason: 'Khóa test không hợp lệ trên thiết bị thật' };
      if (p.hwid !== expectedHwid) return { valid: false, reason: `Khóa thuộc mã HWID khác (${p.hwid})` };
      if (p.exp && Number(p.exp) > 0 && Number(p.exp) <= Math.floor(Date.now() / 1000)) return { valid: false, reason: 'Khóa Pro đã hết hạn' };
      return { valid: true, plan: String(p.plan || 'PRO'), exp: Number(p.exp || 0) };
    } catch (_) { return { valid: false, reason: 'Không thể xác thực chữ ký Ed25519' }; }
  }

  const getMaxBypassStrikes = () => {
    const cfg = sponsorConfig && Number(sponsorConfig.maxBypassStrikes);
    return Number.isFinite(cfg) && cfg >= 1 && cfg <= 20 ? Math.floor(cfg) : MAX_BYPASS_STRIKES;
  };
  const getWorkerApiBase = () => {
    const ep = sponsorConfig && ALLOWED_LICENSE_ENDPOINT_RE.test(String(sponsorConfig.licenseEndpoint || '')) ? String(sponsorConfig.licenseEndpoint).replace(/\/+$/, '') : '';
    return ep || DEFAULT_WORKER_API;
  };

  function loadFallbackSecStore() {
    let a = null, b = null;
    try { a = JSON.parse(localStorage.getItem(KEYS.secFallback) || 'null'); } catch (_) {}
    try { b = JSON.parse(sessionStorage.getItem(KEYS.secFallback) || 'null'); } catch (_) {}
    const strikes = Math.max(Number((a && a.strikes) || 0), Number((b && b.strikes) || 0));
    return {
      hwid: (a && a.hwid) || (b && b.hwid) || state.sec.hwid,
      strikes,
      locked: Boolean((a && a.locked) || (b && b.locked) || strikes >= getMaxBypassStrikes()),
      lockReason: (a && a.lockReason) || (b && b.lockReason) || '',
      token: (a && a.token) || (b && b.token) || '',
    };
  }
  function saveFallbackSecStore(rec) {
    const s = JSON.stringify(rec);
    try { localStorage.setItem(KEYS.secFallback, s); } catch (_) {}
    try { sessionStorage.setItem(KEYS.secFallback, s); } catch (_) {}
  }

  function isRemoteHwidBlocked(hwid) {
    const list = sponsorConfig && Array.isArray(sponsorConfig.blockedHwids) ? sponsorConfig.blockedHwids : [];
    const target = String(hwid || '').trim().toUpperCase();
    return Boolean(target && list.some((x) => String(x || '').trim().toUpperCase() === target));
  }
  const isHwidLocked = () => Boolean(state.sec.locked || isRemoteHwidBlocked(state.sec.hwid));
  function isProActive() { checkHoneypotTamper(); return Boolean(state.sec.pro && !isHwidLocked()); }

  function ensureDailyQuotaDateFresh() {
    const today = todayDateKey();
    if (state.sec.dailyDate !== today) {
      state.sec.dailyDate = today;
      state.sec.dailyCount = 0;
      if (!fastCfg && getDiscordSaysRelay()) {
        relayPost('/sec/status', { blockedHwids: sponsorConfig.blockedHwids || [] }, '/sec/status')
          .then((r) => { if (r && r.ok) applyRelaySecuritySnapshot(r.data); }).catch(() => {});
      }
    }
  }

  function applyRelaySecuritySnapshot(snap) {
    if (!snap || typeof snap !== 'object') return;
    if (snap.hwid) state.sec.hwid = String(snap.hwid);
    state.sec.strikes = Math.max(state.sec.strikes, Number(snap.strikes || 0));
    state.sec.maxStrikes = Number(snap.maxStrikes || getMaxBypassStrikes());
    state.sec.locked = Boolean(snap.locked || state.sec.strikes >= state.sec.maxStrikes || isRemoteHwidBlocked(state.sec.hwid));
    if (snap.lockReason) state.sec.lockReason = String(snap.lockReason);
    state.sec.pro = Boolean(snap.pro && !state.sec.locked);
    state.sec.plan = state.sec.pro ? String(snap.plan || 'PRO') : 'FREE';
    state.sec.exp = Number(snap.exp || 0);
    const today = todayDateKey();
    if (state.sec.dailyDate !== today) { state.sec.dailyDate = today; state.sec.dailyCount = 0; }
    if (typeof snap.dailyCount === 'number' && (!snap.dailyDate || snap.dailyDate === today)) {
      state.sec.dailyCount = Math.max(state.sec.dailyCount, Math.floor(snap.dailyCount));
    }
    state.sec.googleProfile = snap.googleProfile && typeof snap.googleProfile === 'object' ? snap.googleProfile : null;
    state.sec.deviceAccount = snap.deviceAccount && typeof snap.deviceAccount === 'object' ? snap.deviceAccount : null;
    state.sec.hasRefreshToken = Boolean(snap.hasRefreshToken);
    if (state.sec.locked && isEngineBusy()) stopAllActive().catch(() => {});
  }

  function clearDevicePollTimer() {
    if (devicePollTimer !== null) { clearInterval(devicePollTimer); devicePollTimer = null; }
  }

  async function startDeviceLoginFlow() {
    const apiBase = getWorkerApiBase();
    clearDevicePollTimer();
    state.deviceLoginCode = 'Đang tạo...';
    state.lastRenderSig = ''; renderUI();
    try {
      const r = getDiscordSaysRelay()
        ? await relayPost('/sec/device-start', { apiBase }, '/sec/device-start')
        : await postJson(`${apiBase}/device/start`, { hwid: state.sec.hwid, platform: 'pc' }, {}, 'device/start');
      if (state.disposed) return;
      const d = r.data || {};
      if (!r.ok || !d.ok || !d.deviceCode || !d.verifyUrl) {
        state.deviceLoginCode = '';
        state.statusText = `⚠️ ${d.error || 'Không khởi tạo được phiên đăng nhập.'}`;
        state.lastRenderSig = ''; renderUI();
        return;
      }
      state.deviceLoginCode = d.userCode;
      state.lastRenderSig = ''; renderUI();
      try { window.open(d.verifyUrl, '_blank', 'noopener'); } catch (_) {}

      let tries = 0;
      devicePollTimer = setInterval(async () => {
        if (state.disposed) { clearDevicePollTimer(); return; }
        if (++tries > 120) { clearDevicePollTimer(); state.deviceLoginCode = ''; state.lastRenderSig = ''; renderUI(); return; }
        try {
          const pr = await postJson(`${apiBase}/device/poll`, { deviceCode: d.deviceCode }, {}, 'device/poll');
          if (state.disposed) { clearDevicePollTimer(); return; }
          if (pr.status === 410 || pr.status === 409) { clearDevicePollTimer(); state.deviceLoginCode = ''; state.lastRenderSig = ''; renderUI(); return; }
          const pd = pr.data || {};
          if (pd.status === 'APPROVED') {
            clearDevicePollTimer();
            state.deviceLoginCode = '';
            const sr = await relayPost('/sec/device-cert', { cert: pd.cert || '', refreshToken: pd.refreshToken || '', account: pd.account || null }, '/sec/device-cert');
            if (state.disposed) return;
            if (sr && sr.ok) applyRelaySecuritySnapshot(sr.data);
            else if (!getDiscordSaysRelay()) state.sec.deviceAccount = pd.account || null;
            state.statusText = (pd.cert || isProActive())
              ? `✓ Đã đăng nhập ${(pd.account && pd.account.name) || ''} — PRO đã đồng bộ!`
              : `✓ Đã đăng nhập ${(pd.account && pd.account.name) || ''} (gói Free)`;
            state.lastRenderSig = ''; syncQuestsFromStore(); renderUI();
          }
        } catch (_) {}
      }, 3000);
    } catch (_) {
      if (state.disposed) return;
      state.deviceLoginCode = ''; state.statusText = '⚠️ Không kết nối được máy chủ đăng nhập.';
      state.lastRenderSig = ''; renderUI();
    }
  }

  async function refreshDeviceSession() {
    if (!state.sec.hasRefreshToken) return;
    try {
      const r = await relayPost('/sec/device-refresh', { apiBase: getWorkerApiBase() }, '/sec/device-refresh');
      if (state.disposed || !r || !r.ok) return;
      applyRelaySecuritySnapshot(r.data);
      state.lastRenderSig = ''; syncQuestsFromStore(); renderUI();
    } catch (_) {}
  }

  async function unlinkGoogleAccount() {
    clearDevicePollTimer();
    state.deviceLoginCode = '';
    if (getDiscordSaysRelay()) {
      try { const r = await relayPost('/sec/device-logout', {}, '/sec/device-logout'); if (r && r.ok) applyRelaySecuritySnapshot(r.data); } catch (_) {}
    } else {
      state.sec.googleProfile = null; state.sec.deviceAccount = null; state.sec.hasRefreshToken = false;
    }
    state.lastRenderSig = ''; renderUI();
  }

  function recordLocalBypassStrike(weight, reason) {
    const maxS = getMaxBypassStrikes();
    const fb = loadFallbackSecStore();
    fb.strikes = Math.max(state.sec.strikes, fb.strikes) + weight;
    if (fb.strikes >= maxS) { fb.locked = true; fb.lockReason = reason; }
    saveFallbackSecStore(fb);
    state.sec.strikes = fb.strikes;
    state.sec.maxStrikes = maxS;
    if (fb.locked) { state.sec.locked = true; state.sec.lockReason = fb.lockReason; state.sec.pro = false; if (isEngineBusy()) stopAllActive().catch(() => {}); }
    if (getDiscordSaysRelay()) {
      relayPost('/sec/status', { tamperReason: reason, blockedHwids: sponsorConfig.blockedHwids || [] }, '/sec/status')
        .then((r) => { if (r && r.ok) { applyRelaySecuritySnapshot(r.data); state.lastRenderSig = ''; renderUI(); } }).catch(() => {});
    }
    state.lastRenderSig = ''; syncQuestsFromStore();
  }

  function checkHoneypotTamper() {
    try {
      if (pendingTamperReason) {
        const r = pendingTamperReason; pendingTamperReason = '';
        recordLocalBypassStrike(2, `Phát hiện can thiệp biến runtime (${r})`);
      }
      if (localStorage.getItem(KEYS.honeypot) !== null) {
        localStorage.removeItem(KEYS.honeypot);
        if (!state.sec.pro) recordLocalBypassStrike(2, 'Khóa HWID: phát hiện cố gắng giả mạo Pro trong localStorage');
      }
    } catch (_) {}
  }

  async function initSecurityState() {
    getActiveSponsorConfig();
    const relay = getDiscordSaysRelay();
    if (relay && relay.sec) {
      applyRelaySecuritySnapshot(relay.sec);
    } else {
      const fb = loadFallbackSecStore();
      if (!fastCfg && fb.hwid === 'IDQH-LOCAL-INIT') {
        const rand = new Uint8Array(6); crypto.getRandomValues(rand);
        const hex = Array.from(rand).map((b) => b.toString(16).padStart(2, '0')).join('').toUpperCase();
        fb.hwid = `IDQH-${hex.slice(0, 4)}-${hex.slice(4, 8)}-${hex.slice(8, 12)}`;
        saveFallbackSecStore(fb);
      }
      state.sec.hwid = fb.hwid; state.sec.strikes = fb.strikes; state.sec.maxStrikes = getMaxBypassStrikes();
      state.sec.locked = fb.locked || isRemoteHwidBlocked(fb.hwid); state.sec.lockReason = fb.lockReason;
      if (!state.sec.locked && fb.token) {
        const check = await verifyEd25519TokenRenderer(fb.token, state.sec.hwid);
        state.sec.pro = check.valid; state.sec.plan = check.valid ? check.plan : 'FREE';
      }
    }
    checkHoneypotTamper();
    if (relay && typeof fetch === 'function') {
      try { const r = await relayPost('/sec/status', { blockedHwids: sponsorConfig.blockedHwids || [] }, '/sec/status'); if (r && r.ok) applyRelaySecuritySnapshot(r.data); } catch (_) {}
      if (!fastCfg && state.sec.hasRefreshToken) refreshDeviceSession().catch(() => {});
    }
    state.lastRenderSig = ''; syncQuestsFromStore();
  }

  async function activateLicenseKey(rawKey) {
    checkHoneypotTamper();
    if (isHwidLocked()) {
      state.licenseInputMsg = `🔒 ${state.sec.lockReason || 'HWID đã bị khóa'}`;
      state.lastRenderSig = ''; renderUI();
      return { ok: false, locked: true, reason: state.sec.lockReason };
    }
    const maxS = getMaxBypassStrikes();
    let candidate = String(rawKey || '').trim();
    const apiBase = getWorkerApiBase();
    const shouldRedeemRemote = Boolean(apiBase && typeof fetch === 'function' && (!fastCfg || fastCfg.enableRemoteRedeem === true));

    if (shouldRedeemRemote) {
      try {
        const rr = await postJson(`${apiBase}/license/redeem`, { licenseKey: candidate, hwid: state.sec.hwid }, {}, '/license/redeem');
        const rdata = rr.data || {};
        if (!rr.ok || !rdata.ok || !rdata.activatedCert) {
          // Infrastructure / rate-limit errors must NEVER strike or lock out legitimate users
          if (rr.status >= 500 || rr.status === 429 || rr.status === 408) {
            state.licenseInputMsg = `⚠️ Máy chủ xác thực tạm bận (HTTP ${rr.status}). Chưa trừ lượt thử — vui lòng thử lại.`;
            state.lastRenderSig = ''; renderUI();
            return { ok: false, status: rr.status, transient: true, reason: rdata.error || 'server error', locked: isHwidLocked(), strikes: state.sec.strikes };
          }
          if (rr.status === 400 || rr.status === 403 || rr.status === 404 || rr.status === 409) {
            recordLocalBypassStrike(1, `Khóa HWID: nhập sai hoặc tái sử dụng khóa Pro quá ${maxS} lần`);
          }
          const rem = Math.max(0, maxS - state.sec.strikes);
          state.licenseInputMsg = `❌ ${rdata.error || 'Khóa không hợp lệ hoặc đã dùng'} (còn ${rem} lần thử)`;
          state.lastRenderSig = ''; renderUI();
          return { ok: false, status: rr.status, reason: rdata.error, locked: isHwidLocked(), strikes: state.sec.strikes, remaining: rem };
        }
        candidate = rdata.activatedCert;
      } catch (_) {
        state.licenseInputMsg = '⚠️ Không kết nối được máy chủ kích hoạt 1 lần. Chưa trừ lượt thử — vui lòng thử lại khi có mạng.';
        state.lastRenderSig = ''; renderUI();
        return { ok: false, transient: true, reason: 'network error', locked: isHwidLocked(), strikes: state.sec.strikes };
      }
    }

    if (getDiscordSaysRelay() && typeof fetch === 'function' && !fastCfg) {
      try {
        const r = await relayPost('/sec/activate', { licenseKey: candidate }, '/sec/activate');
        if (r && r.data) {
          applyRelaySecuritySnapshot(r.data);
          state.licenseInputMsg = r.data.ok ? `✅ Đã kích hoạt bản quyền ${r.data.plan}!` : `❌ ${r.data.reason} (còn ${r.data.remaining ?? 0} lần thử)`;
          state.lastRenderSig = ''; syncQuestsFromStore();
          return r.data;
        }
      } catch (_) {}
    }

    const check = await verifyEd25519TokenRenderer(candidate, state.sec.hwid);
    if (!check.valid) {
      recordLocalBypassStrike(1, `Khóa HWID: nhập sai hoặc giả mạo khóa Pro quá ${maxS} lần`);
      const rem = Math.max(0, maxS - state.sec.strikes);
      state.licenseInputMsg = `❌ ${check.reason} (còn ${rem} lần thử)`;
      state.lastRenderSig = ''; renderUI();
      return { ok: false, locked: isHwidLocked(), strikes: state.sec.strikes, remaining: rem, reason: check.reason };
    }
    const fb = loadFallbackSecStore();
    fb.token = candidate; fb.strikes = 0; saveFallbackSecStore(fb);
    state.sec.pro = true; state.sec.plan = check.plan; state.sec.exp = check.exp; state.sec.strikes = 0;
    state.licenseInputMsg = `✅ Đã kích hoạt bản quyền ${check.plan}!`;
    state.licenseDrawerOpen = false; state.lastRenderSig = ''; syncQuestsFromStore();
    return { ok: true, pro: true, plan: check.plan, locked: false };
  }

  function getFreeDailyLimit() {
    if (fastCfg && typeof fastCfg.freeDailyLimit === 'number' && fastCfg.freeDailyLimit > 0) return Math.floor(fastCfg.freeDailyLimit);
    const lim = sponsorConfig && Number(sponsorConfig.freeDailyLimit);
    return Number.isFinite(lim) && lim > 0 ? Math.floor(lim) : 5;
  }

  function getDailyQuestCount() {
    ensureDailyQuotaDateFresh();
    let localCount = 0;
    try {
      const rec = JSON.parse(localStorage.getItem(KEYS.daily) || 'null');
      if (rec && rec.date === todayDateKey() && typeof rec.count === 'number') localCount = Math.max(0, Math.floor(rec.count));
    } catch (_) {}
    return Math.max(localCount, Number(state.sec.dailyCount || 0));
  }

  function incrementDailyQuestCount() {
    ensureDailyQuotaDateFresh();
    const today = todayDateKey();
    const next = getDailyQuestCount() + 1;
    state.sec.dailyDate = today;
    state.sec.dailyCount = next;
    try { localStorage.setItem(KEYS.daily, JSON.stringify({ date: today, count: next })); } catch (_) {}
    if (getDiscordSaysRelay() && !fastCfg) {
      relayPost('/sec/quota-inc', {}, '/sec/quota-inc').then((r) => { if (r && r.ok) applyRelaySecuritySnapshot(r.data); }).catch(() => {});
    }
    return next;
  }

  function canStartNextQuestToday() {
    if (isHwidLocked()) return false;
    return isProActive() || getDailyQuestCount() + state.activeTasks.size < getFreeDailyLimit();
  }
  function canRunMoreQuestsToday() {
    if (isHwidLocked()) return false;
    return isProActive() || getDailyQuestCount() + state.activeTasks.size + totalQueuedCount() < getFreeDailyLimit();
  }

  function cleanupAdVideo() {
    if (activeAdVideoUrl) {
      try { if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') URL.revokeObjectURL(activeAdVideoUrl); } catch (_) {}
      activeAdVideoUrl = '';
    }
  }

  async function loadAdVideoBlobUrl() {
    const relay = getDiscordSaysRelay();
    if (!relay || typeof fetch !== 'function' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') return '';
    try {
      const res = await withTimeout(
        fetch(`${relay.url}/ad/video`, { method: 'POST', headers: { 'X-Agy-Relay-Token': relay.token } }),
        8000,
        'ad/video'
      );
      if (!res || !res.ok || typeof res.blob !== 'function') return '';
      const blob = await res.blob();
      if (!blob || blob.size < 16) return '';
      return URL.createObjectURL(blob);
    } catch (_) {
      return '';
    }
  }

  async function maybeRunAdBreak(questName, isCancelled) {
    if (isProActive() || isHwidLocked() || state.disposed || (isCancelled && isCancelled())) return false;
    const cfg = (sponsorConfig && sponsorConfig.interstitial) || DEFAULT_SPONSOR.interstitial;
    if (!cfg || !cfg.enabled) return false;
    const chance = fastCfg && typeof fastCfg.adBreakChance === 'number' ? fastCfg.adBreakChance : fastCfg ? 0 : Number(cfg.chance ?? 0.45);
    if (!Number.isFinite(chance) || chance <= 0) return false;
    const cooldownMs = fastCfg && typeof fastCfg.adBreakCooldownMs === 'number' ? fastCfg.adBreakCooldownMs : Math.max(10, Number(cfg.cooldownSec ?? 120)) * 1000;
    if (Date.now() - state.lastAdBreakAt < cooldownMs || Math.random() >= chance) return false;

    cleanupAdVideo();
    state.lastAdBreakAt = Date.now();
    const waitMs = fastCfg && typeof fastCfg.adBreakWaitMs === 'number' ? fastCfg.adBreakWaitMs : Math.max(15, Number(cfg.waitSec ?? 15)) * 1000;
    const totalSec = Math.max(1, Math.ceil(waitMs / 1000));
    const stepMs = Math.min(1000, Math.max(10, waitMs));
    let leftMs = waitMs;
    state.adBreak = {
      questName, remainingSec: totalSec, totalSec,
      videoUrl: '', muted: false,
      headline: cfg.headline || DEFAULT_SPONSOR.interstitial.headline,
      subtext: cfg.subtext || DEFAULT_SPONSOR.interstitial.subtext,
      url: ALLOWED_SPONSOR_URL_RE.test(String(cfg.url || '')) ? String(cfg.url) : DEFAULT_SPONSOR.interstitial.url,
    };
    state.statusText = `👑 Tạm dừng quảng cáo Pro (${totalSec}s) — Nâng cấp để không chờ`;
    state.lastRenderSig = ''; renderUI();

    if (!fastCfg || fastCfg.enableAdVideo === true) {
      loadAdVideoBlobUrl().then((blobUrl) => {
        if (!blobUrl) return;
        if (!state.adBreak || state.disposed || isProActive()) {
          try { if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') URL.revokeObjectURL(blobUrl); } catch (_) {}
          return;
        }
        activeAdVideoUrl = blobUrl;
        state.adBreak.videoUrl = blobUrl;
        state.lastRenderSig = ''; renderUI();
      }).catch(() => {});
    }

    while (leftMs > 0 && !state.disposed && !(isCancelled && isCancelled()) && !isProActive()) {
      const slice = Math.min(stepMs, leftMs);
      await bgClock.sleep(slice, isCancelled);
      leftMs -= slice;
      if (state.adBreak) {
        state.adBreak.remainingSec = Math.max(0, Math.ceil(leftMs / 1000));
        state.statusText = `👑 Tạm dừng quảng cáo Pro (${state.adBreak.remainingSec}s) — Nâng cấp để không chờ`;
        const panel = document.getElementById(IDS.panel);
        if (panel) {
          const cEl = panel.querySelector('.agy-qh-ad-count'), fEl = panel.querySelector('.agy-qh-ad-fill'), wEl = panel.querySelector('.agy-qh-ad-wait');
          if (cEl) cEl.textContent = `${state.adBreak.remainingSec}s`;
          if (fEl) fEl.style.width = `${Math.min(100, Math.round(((totalSec - state.adBreak.remainingSec) / totalSec) * 100))}%`;
          if (wEl) wEl.textContent = `Vui lòng đợi ${state.adBreak.remainingSec} giây để tự tiếp tục...`;
        }
      }
    }
    cleanupAdVideo();
    state.adBreak = null; state.lastRenderSig = ''; renderUI();
    return true;
  }

  function openSafeExternalUrl(rawUrl) {
    const u = String(rawUrl || '');
    if (!/^https:\/\//i.test(u)) return;
    try { window.open(u, '_blank', 'noopener,noreferrer'); } catch (_) {}
  }

  async function verifySignedConfigPayload(signature) {
    if (!signature || typeof signature !== 'object') return null;
    if (signature.alg !== 'Ed25519') return null;
    const payloadB64 = String(signature.payload || '').trim();
    const sigB64 = String(signature.sig || '').trim();
    if (!payloadB64 || !sigB64) return null;
    try {
      const sigBytes = b64ToBytes(sigB64);
      if (sigBytes.length !== 64) return null;
      const ok = await crypto.subtle.verify(
        'Ed25519',
        await getEd25519VerifyKey(),
        sigBytes,
        new TextEncoder().encode(`IDQHC.${payloadB64}`)
      );
      if (!ok) return null;
      const parsed = JSON.parse(new TextDecoder().decode(b64ToBytes(payloadB64)));
      return parsed && typeof parsed === 'object' ? parsed : null;
    } catch (_) {
      return null;
    }
  }

  let sponsorConfigVerified = false;
  function applySponsorConfig(rawCfg, verified) {
    if (!rawCfg || typeof rawCfg !== 'object') return;
    const sanitized = sanitizeSponsorConfig(rawCfg);
    if (verified) {
      sponsorConfig = sanitized;
      sponsorConfigVerified = true;
    } else if (sponsorConfigVerified) {
      // Never allow unsigned fallback ads.json to loosen security/quota fields from a verified /config
      sponsorConfig = {
        ...sponsorConfig,
        enabled: sanitized.enabled,
        label: sanitized.label,
        text: sanitized.text,
        cta: sanitized.cta,
        url: sanitized.url,
        interstitial: sanitized.interstitial,
      };
    } else {
      sponsorConfig = sanitized;
    }
    try {
      localStorage.setItem(KEYS.sponsorCache, JSON.stringify({ ts: Date.now(), verified: sponsorConfigVerified, cfg: sponsorConfig }));
    } catch (_) {}
    if (isRemoteHwidBlocked(state.sec.hwid)) {
      state.sec.locked = true; state.sec.lockReason = 'HWID thiết bị này đã bị khóa trên hệ thống'; state.sec.pro = false;
    }
    if (state.panelOpen) { state.lastRenderSig = ''; renderUI(); }
  }

  async function fetchRemoteConfig() {
    const cfgUrl = `${getWorkerApiBase()}/config`;
    try {
      const res = await withTimeout(fetch(cfgUrl, { cache: 'no-store' }), TIMINGS.requestTimeoutMs, 'worker/config');
      if (res && res.ok) {
        const data = await res.json();
        const verifiedCfg = await verifySignedConfigPayload(data && data.signature);
        if (verifiedCfg) {
          applySponsorConfig(verifiedCfg, true);
          return;
        }
      }
    } catch (_) {}
    try {
      const res = await withTimeout(fetch(SPONSOR_URL, { cache: 'no-store' }), TIMINGS.requestTimeoutMs, 'ads.json');
      if (res && res.ok) {
        const cfg = await res.json();
        if (cfg && typeof cfg === 'object') applySponsorConfig(cfg, false);
      }
    } catch (_) {}
  }

  function getActiveSponsorConfig() {
    if (!sponsorLoaded) {
      sponsorLoaded = true;
      try {
        const cached = JSON.parse(localStorage.getItem(KEYS.sponsorCache) || 'null');
        if (cached && cached.cfg && Date.now() - (cached.ts || 0) < 6 * 3600 * 1000) {
          sponsorConfig = sanitizeSponsorConfig(cached.cfg);
          sponsorConfigVerified = Boolean(cached.verified);
        }
      } catch (_) {}
      const shouldFetch = typeof fetch === 'function' && (
        (typeof location !== 'undefined' && /^https:/i.test(location.href || '') && !fastCfg) ||
        (fastCfg && (fastCfg.enableSponsorFetch === true || fastCfg.enableConfigFetch === true))
      );
      if (shouldFetch) {
        fetchRemoteConfig().catch(() => {});
      }
    }
    return sponsorConfig;
  }

  // ==================== LIFECYCLE & PUBLIC API ====================
  function onKeyDown(ev) {
    if (ev.ctrlKey && ev.shiftKey && (ev.key === 'Q' || ev.key === 'q')) {
      ev.preventDefault();
      if (typeof ev.stopImmediatePropagation === 'function') ev.stopImmediatePropagation();
      state.panelOpen = !state.panelOpen; state.lastRenderSig = '';
      if (state.panelOpen) syncQuestsFromStore();
      renderUI();
    }
  }

  function boot() {
    state.bootTimer = null;
    if (state.disposed) return;
    ensureShell();
    initSecurityState().catch(() => {});
    if (discoverModules()) {
      state.bootAttempts = 0;
      syncQuestsFromStore();
      refreshAllData(true).then(() => {
        if (state.disposed) return;
        if (state.autoPilot) configureAutoPilot(true);
        if ((state.continuousMode || state.autoPilot) && state.quests.some((q) => !q.completed && !q.expired && q.supported) && !state.sweepRunning) {
          runAllPendingQuests();
        }
      });
    } else if (state.bootAttempts < 120) {
      state.bootAttempts++;
      state.bootTimer = setTimeout(boot, 1500);
    }
  }

  function dispose() {
    if (state.disposed) return;
    state.disposed = true; state.queueAbort = true;
    clearDevicePollTimer();
    cleanupAdVideo();
    if (antiBusyResumeTimer !== null) { clearTimeout(antiBusyResumeTimer); antiBusyResumeTimer = null; }
    if (state.bootTimer !== null) { clearTimeout(state.bootTimer); state.bootTimer = null; }
    if (state.uiTimer !== null) { clearInterval(state.uiTimer); state.uiTimer = null; }
    if (state.autoPilotTimer !== null) { clearInterval(state.autoPilotTimer); state.autoPilotTimer = null; }
    if (state.tombstoneTimer !== null) { clearTimeout(state.tombstoneTimer); state.tombstoneTimer = null; }
    try {
      const pid = state.spoof.pendingPidInfo, mods = state.mods;
      if (pid && mods && mods.RunningGameStore && state.spoof.games.size === 0) {
        if (pid.hadOwn) mods.RunningGameStore.getGameForPID = pid.fn; else delete mods.RunningGameStore.getGameForPID;
        state.spoof.pendingPidInfo = null;
      }
    } catch (_) {}
    try { window.removeEventListener('keydown', onKeyDown, true); } catch (_) {}
    for (const t of state.activeTasks.values()) try { t.cancel(); } catch (_) {}
    state.activeTasks.clear();
    clearAllQueues();
    bgClock.dispose();
    void removeAllSpoofs();
    try { const d = document.getElementById(IDS.dock); if (d && typeof d.remove === 'function') d.remove(); } catch (_) {}
    notifyIdleIfDrained();
    try { delete rootEl[GUARD_SYM]; } catch (_) {}
  }

  window.addEventListener('keydown', onKeyDown, true);
  state.uiTimer = setInterval(() => {
    if (state.disposed) return;
    if (document.body && (!document.getElementById(IDS.dock) || !document.getElementById(IDS.style))) {
      state.lastRenderSig = ''; ensureShell(); renderUI();
    }
    if (!state.mods && /^https:\/\/(?:canary\.|ptb\.)?discord(?:app)?\.com\/(?:channels|quest-home)/i.test(location.href) && state.bootTimer === null) boot();
  }, 2500);

  Object.defineProperty(rootEl, GUARD_SYM, {
    value: Object.freeze({
      version: 131,
      ping: () => { ensureShell(); syncQuestsFromStore(); },
      toggle: () => { state.panelOpen = !state.panelOpen; state.lastRenderSig = ''; if (state.panelOpen) syncQuestsFromStore(); renderUI(); },
      runAll: () => runAllPendingQuests(),
      enqueueQuest: (id) => enqueueQuestById(id, true),
      stopAll: () => stopAllActive(),
      waitForIdle: (timeoutMs = 0) => waitForAllLanesIdle(timeoutMs),
      activateLicense: (tokenStr) => activateLicenseKey(tokenStr),
      getSecurityState: () => ({ ...state.sec, locked: isHwidLocked(), pro: isProActive(), maxStrikes: getMaxBypassStrikes(), dailyCount: getDailyQuestCount(), antiBlock: { ...antiBlock }, antiBusyActive: isProAntiBusyActive(), discordCooldownUntil: state.discordCooldownUntil }),
      dispose,
    }),
    configurable: true, enumerable: false, writable: false,
  });

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot, { once: true });
  else boot();
})();
