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
  const internalFluxEvents = new WeakSet();

  if (rootEl[GUARD_SYM] && typeof rootEl[GUARD_SYM].ping === 'function') {
    rootEl[GUARD_SYM].ping();
    return;
  }

  for (const oldSym of LEGACY_SYMS) {
    try {
      if (rootEl[oldSym] && typeof rootEl[oldSym].dispose === 'function') {
        rootEl[oldSym].dispose();
      }
      delete rootEl[oldSym];
    } catch (_) {}
  }

  const isDiscordNativeHost = Boolean(typeof window === 'object' && window && window.DiscordNative);
  const rawTestTimings = (typeof window === 'object' && window && window[TEST_TIMING_SYM]) || null;
  const fastCfg = isDiscordNativeHost ? null : rawTestTimings;
  let pendingTamperReason = isDiscordNativeHost && rawTestTimings ? 'test_timings_injection' : '';
  const TIMINGS = {
    enrollSpacingMs: (fastCfg && fastCfg.enrollSpacingMs) || 1650,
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
  };

  const STYLE_ID = 'agy-qhub-style';
  const DOCK_ID = 'agy-qhub-dock';
  const PANEL_ID = 'agy-qhub-panel';
  const PILL_ID = 'agy-qhub-pill';
  const AUTOPILOT_KEY = 'agy_ui_qhub_autopilot_v1';
  const CONTINUOUS_KEY = 'agy_ui_qhub_continuous_v1';
  const GAME_CONC_KEY = 'agy_ui_qhub_game_conc_v1';
  const ACH_BYPASS_KEY = 'agy_ui_qhub_ach_bypass_v1';
  const DAILY_QUOTA_KEY = 'agy_ui_qhub_daily_v1';
  const RELAY_SYM = Symbol.for('agy.ui.qhub.relay');

  const AUTO_SUPPORTED_TASKS = [
    'WATCH_VIDEO',
    'WATCH_VIDEO_ON_MOBILE',
    'PLAY_ON_DESKTOP',
    'PLAY_ACTIVITY',
    'STREAM_ON_DESKTOP',
    'ACHIEVEMENT_IN_ACTIVITY',
  ];
  const ALL_KNOWN_TASKS = [...AUTO_SUPPORTED_TASKS, 'ACHIEVEMENT_IN_GAME'];

  const state = {
    disposed: false,
    stopEpoch: 0,
    bootAttempts: 0,
    bootTimer: null,
    mods: null,
    panelOpen: false,
    activeTab: 'todo',
    quests: [],
    orbsBalance: null,
    loading: false,
    statusText: 'Sẵn sàng',
    autoPilot: false,
    autoPilotTimer: null,
    achievementBypass: true,
    licenseDrawerOpen: false,
    licenseInputMsg: '',
    sec: {
      hwid: fastCfg ? 'IDQH-0000-TEST-0000' : 'IDQH-LOCAL-INIT',
      locked: false,
      lockReason: '',
      strikes: 0,
      maxStrikes: 5,
      pro: false,
      plan: 'FREE',
      exp: 0,
      dailyCount: 0,
    },
    adBreak: null, // { questName, remainingSec, url }
    lastAdBreakAt: 0,
    gameConcurrency: 1,
    continuousMode: false,
    queueAbort: false,
    sweepRunning: false,
    videoQueue: [],
    activityQueue: [],
    gameQueue: [],
    videoWorkers: 0,
    activityWorkers: 0,
    gameWorkers: 0,
    activeTasks: new Map(), // questId -> { token, type, progress, target, cancel() }
    skippedQuests: new Map(), // questId -> reason string
    idleResolvers: new Set(),
    lastRenderSig: '',
    simSearch: '',
    uiTimer: null,
    tombstoneTimer: null,
    spoof: {
      hooksInstalled: false,
      games: new Map(), // spoofKey -> { key, questId, appId, appName, isStream, fakeGame }
      tombstones: new Map(), // pid -> { game, expiresAt }
      origRunningMethods: null,
      pendingPidInfo: null,
      origGetStreamerActiveStreamMetadata: null,
      hadOwnStreamMeta: false,
      origDispatch: null,
      hadOwnDispatch: false,
      origSetObservedGamesCallback: null,
      hadOwnObservedCb: false,
      broadPatched: [],
      hbSuccessFn: null,
      hbFailFn: null,
    },
  };

  try {
    state.autoPilot = localStorage.getItem(AUTOPILOT_KEY) === '1';
    const savedAch = localStorage.getItem(ACH_BYPASS_KEY);
    if (savedAch !== null) state.achievementBypass = savedAch === '1';
    const savedConc = Number(localStorage.getItem(GAME_CONC_KEY) || '1');
    if (savedConc === 1 || savedConc === 2) state.gameConcurrency = savedConc;
    state.continuousMode = sessionStorage.getItem(CONTINUOUS_KEY) === '1';
  } catch (_) {}

  // ==================== UNTHROTTLED WORKER CLOCK ====================
  const bgClock = (() => {
    const waiters = new Set();
    let worker = null;
    let fallbackInterval = null;

    const pulse = () => {
      const now = Date.now();
      for (const w of [...waiters]) {
        if (w.cancelled() || now >= w.deadline) {
          waiters.delete(w);
          w.finish();
        }
      }
    };

    try {
      if (typeof Worker === 'function' && typeof Blob === 'function' && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
        const blob = new Blob(
          ['let t=null;onmessage=e=>{clearInterval(t);if(e.data>0)t=setInterval(()=>postMessage(1),e.data);};'],
          { type: 'application/javascript' }
        );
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
            resolve();
          };
          const entry = { deadline: Date.now() + dur, cancelled, finish };
          waiters.add(entry);
          timer = setTimeout(finish, dur);
        });
      },
      wakeCancelled() {
        pulse();
      },
      dispose() {
        for (const w of [...waiters]) w.finish();
        waiters.clear();
        if (worker) {
          try { worker.postMessage(0); worker.terminate(); } catch (_) {}
          worker = null;
        }
        if (fallbackInterval !== null) {
          clearInterval(fallbackInterval);
          fallbackInterval = null;
        }
      },
    };
  })();

  // ==================== REF-COUNTED STACK SANITIZER ====================
  let stackGuardDepth = 0;
  let savedHadOwnPrepare = false;
  let savedPrevPrepare = undefined;
  let cachedFallbackAssetUrl = '';

  function getFallbackDiscordAssetFrame() {
    if (cachedFallbackAssetUrl) return cachedFallbackAssetUrl;
    try {
      const scripts = document.scripts || [];
      for (let i = 0; i < scripts.length; i++) {
        const src = String((scripts[i] && scripts[i].src) || '');
        if (/^https:\/\/(?:canary\.|ptb\.)?discord(?:app)?\.com\/assets\//i.test(src)) {
          cachedFallbackAssetUrl = `    at ${src}:1:1`;
          return cachedFallbackAssetUrl;
        }
      }
    } catch (_) {}
    cachedFallbackAssetUrl = '    at https://discord.com/assets/web.js:1:1';
    return cachedFallbackAssetUrl;
  }

  function cleanPrepareStackTrace(err, structured) {
    try {
      if (Array.isArray(structured)) {
        const cleanFrames = structured.filter((frame) => {
          try {
            const file = String((frame && frame.getFileName && frame.getFileName()) || '');
            return /^https:\/\/(?:canary\.|ptb\.)?discord(?:app)?\.com\/assets\//i.test(file);
          } catch (_) {
            return false;
          }
        });
        const header = `${err && err.name ? err.name : 'Error'}${err && err.message ? ': ' + err.message : ''}`;
        if (cleanFrames.length > 0) {
          return header + '\n' + cleanFrames.map((f) => '    at ' + String(f)).join('\n');
        }
        return header + '\n' + getFallbackDiscordAssetFrame();
      }
    } catch (_) {}
    return typeof savedPrevPrepare === 'function'
      ? savedPrevPrepare(err, structured)
      : String(err && err.stack ? err.stack : 'Error');
  }

  async function withCleanDiscordStack(fn) {
    if (stackGuardDepth === 0) {
      savedHadOwnPrepare = Object.prototype.hasOwnProperty.call(Error, 'prepareStackTrace');
      savedPrevPrepare = Error.prepareStackTrace;
      Error.prepareStackTrace = cleanPrepareStackTrace;
    }
    stackGuardDepth++;
    try {
      return await fn();
    } finally {
      stackGuardDepth = Math.max(0, stackGuardDepth - 1);
      if (stackGuardDepth === 0) {
        if (savedHadOwnPrepare) {
          Error.prepareStackTrace = savedPrevPrepare;
        } else {
          delete Error.prepareStackTrace;
        }
        savedPrevPrepare = undefined;
      }
    }
  }

  // ==================== TIMEOUT & RATE-LIMIT RETRY LAYER ====================
  function withTimeout(promise, ms, label) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(`${label || 'Request'} timed out after ${ms}ms`));
      }, ms);
      Promise.resolve(promise).then(
        (val) => { clearTimeout(timer); resolve(val); },
        (err) => { clearTimeout(timer); reject(err); }
      );
    });
  }

  function extractRetryAfterMs(err) {
    if (!err || typeof err !== 'object') return 0;
    const body = err.body && typeof err.body === 'object' ? err.body : null;
    const headers = err.headers && typeof err.headers === 'object' ? err.headers : null;
    const rawSec =
      (body && (body.retry_after ?? body.retryAfter)) ??
      err.retry_after ??
      err.retryAfter ??
      (headers && (headers['retry-after'] ?? headers['Retry-After']));
    const sec = Number(rawSec);
    if (Number.isFinite(sec) && sec > 0) {
      return Math.min(60000, Math.ceil(sec * 1000) + 450);
    }
    return 0;
  }

  function isRateLimitError(err) {
    if (!err || typeof err !== 'object') return false;
    const st = Number(err.status ?? err.statusCode ?? (err.body && err.body.status) ?? 0);
    return st === 429 || extractRetryAfterMs(err) > 0;
  }

  function isTransientError(err) {
    if (!err) return false;
    if (isRateLimitError(err)) return true;
    const st = Number(err.status ?? err.statusCode ?? 0);
    if (st >= 500 && st <= 599) return true;
    if (st === 0 || st === 408) return true;
    const msg = String(err.message || err || '').toLowerCase();
    return msg.includes('timed out') || msg.includes('network') || msg.includes('fetch') || msg.includes('econn') || msg.includes('socket');
  }

  async function callWithRetry(label, fn, opts = {}) {
    const maxRetries = opts.maxRetries ?? 6;
    const isCancelled = opts.isCancelled || (() => state.disposed || state.queueAbort);
    let transientFailures = 0;
    let rateLimitHits = 0;

    while (!isCancelled()) {
      try {
        return await withTimeout(withCleanDiscordStack(fn), opts.timeoutMs || TIMINGS.requestTimeoutMs, label);
      } catch (err) {
        if (isCancelled()) throw err;
        if (isRateLimitError(err) && rateLimitHits < 10) {
          rateLimitHits++;
          const waitMs = extractRetryAfterMs(err) || (TIMINGS.retryBaseMs * Math.min(6, rateLimitHits));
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
      if (desc) {
        return typeof (desc.get ? Reflect.get(candidate, name) : desc.value) === 'function';
      }
    }
    return false;
  }

  function isRealEnumNumber(obj, key) {
    if (!obj || typeof obj !== 'object') return false;
    try {
      if (Object.hasOwn(obj, 'getRunningGames')) return false;
      const v = obj[key];
      return typeof v === 'number' && Number.isFinite(v);
    } catch (_) {
      return false;
    }
  }

  function discoverModules() {
    if (state.mods && state.mods.QuestsStore && state.mods.api && state.mods.FluxDispatcher) {
      return state.mods;
    }
    if (!Array.isArray(window.webpackChunkdiscord_app)) return null;

    let wpRequire = null;
    try {
      wpRequire = window.webpackChunkdiscord_app.push([[Symbol()], {}, (r) => r]);
      if (window.webpackChunkdiscord_app.length > 0) {
        const tail = window.webpackChunkdiscord_app[window.webpackChunkdiscord_app.length - 1];
        if (Array.isArray(tail) && tail[0] && typeof tail[0][0] === 'symbol') {
          window.webpackChunkdiscord_app.pop();
        }
      }
    } catch (_) {
      return null;
    }
    if (!wpRequire || !wpRequire.c) return null;

    const mods = {
      wpRequire,
      FluxDispatcher: null,
      RunningGameStore: null,
      QuestsStore: null,
      ApplicationStreamingStore: null,
      NativeUtils: null,
      DetectableGameStore: null,
      AdDeliveryStore: null,
      UserStore: null,
      api: null,
      actions: {
        fetchCurrentQuests: null,
        fetchQuestToDeliver: null,
        enrollInQuest: null,
        sendVideoProgress: null,
        sendHeartbeat: null,
      },
      enums: {
        questHomeDesktop: 11,
        questBarPlacement: 1,
      },
    };

    const apiCandidates = [];

    for (const m of Object.values(wpRequire.c)) {
      const exp = m && m.exports;
      if (!exp) continue;

      const values = [exp];
      if (typeof exp === 'object' || typeof exp === 'function') {
        for (const k of Object.keys(exp)) {
          try { values.push(exp[k]); } catch (_) {}
        }
        try { if (exp.default) values.push(exp.default); } catch (_) {}
        try { if (exp.Ay) values.push(exp.Ay); } catch (_) {}
        try { if (exp.A) values.push(exp.A); } catch (_) {}
      }

      for (const val of values) {
        if (!val) continue;
        try {
          if (!mods.FluxDispatcher && val.__proto__ && typeof val.__proto__.flushWaitQueue === 'function') {
            mods.FluxDispatcher = val;
          }
          if (!mods.ApplicationStreamingStore && val.__proto__ && typeof val.__proto__.getStreamerActiveStreamMetadata === 'function') {
            mods.ApplicationStreamingStore = val;
          }
          if (!mods.RunningGameStore && typeof val.getRunningGames === 'function') {
            try {
              const g = val.getRunningGames();
              if (Array.isArray(g)) mods.RunningGameStore = val;
            } catch (_) {}
          }
          if (!mods.QuestsStore && val.__proto__ && typeof val.__proto__.getQuest === 'function') {
            mods.QuestsStore = val;
          }
          if (!mods.AdDeliveryStore && typeof val.getQuestAdDecisionByQuestId === 'function' && !Object.hasOwn(val, 'getRunningGames')) {
            mods.AdDeliveryStore = val;
          }
          if (!mods.UserStore && typeof val.getCurrentUser === 'function' && typeof val.getUser === 'function' && !Object.hasOwn(val, 'getRunningGames')) {
            try {
              const u = val.getCurrentUser();
              if (u === undefined || (u && typeof u.id === 'string')) mods.UserStore = val;
            } catch (_) {}
          }
          if (
            !mods.NativeUtils &&
            !Object.hasOwn(val, 'getRunningGames') &&
            typeof val.getDiscordUtils === 'function' &&
            typeof val.setObservedGamesCallback === 'function' &&
            typeof val.setGameCandidateOverrides === 'function'
          ) {
            mods.NativeUtils = val;
          }
          if (
            !mods.DetectableGameStore &&
            typeof val.getDetectableGame === 'function' &&
            typeof val.getGameByExecutable === 'function' &&
            Array.isArray(val.games)
          ) {
            mods.DetectableGameStore = val;
          }
          if (typeof val.get === 'function' && typeof val.post === 'function') {
            apiCandidates.push(val);
          }
          if (isRealEnumNumber(val, 'QUEST_HOME_DESKTOP')) {
            mods.enums.questHomeDesktop = val.QUEST_HOME_DESKTOP;
          }
          if (isRealEnumNumber(val, 'DESKTOP_ACCOUNT_PANEL_AREA')) {
            mods.enums.questBarPlacement = val.DESKTOP_ACCOUNT_PANEL_AREA;
          }
          if (typeof val === 'function') {
            const src = String(val);
            if (!mods.actions.fetchCurrentQuests && src.includes('QUESTS_FETCH_CURRENT_QUESTS_BEGIN')) {
              mods.actions.fetchCurrentQuests = val;
            } else if (!mods.actions.fetchQuestToDeliver && src.includes('QUESTS_FETCH_QUEST_TO_DELIVER_BEGIN')) {
              mods.actions.fetchQuestToDeliver = val;
            } else if (!mods.actions.enrollInQuest && src.includes('QUESTS_ENROLL_BEGIN')) {
              mods.actions.enrollInQuest = val;
            } else if (!mods.actions.sendVideoProgress && src.includes('QUESTS_VIDEO_PROGRESS') && src.includes('timestamp')) {
              mods.actions.sendVideoProgress = val;
            } else if (!mods.actions.sendHeartbeat && src.includes('QUESTS_SEND_HEARTBEAT_SUCCESS') && src.includes('QUESTS_HEARTBEAT')) {
              mods.actions.sendHeartbeat = val;
            }
          }
        } catch (_) {}
      }
    }

    const apiMatches = [...new Set(apiCandidates)].filter((c) => {
      try {
        return (
          typeof c === 'object' &&
          !Object.hasOwn(c, 'getRunningGames') &&
          ['get', 'post', 'put', 'patch', 'del'].every((n) => hasConcreteMethod(c, n))
        );
      } catch (_) {
        return false;
      }
    });
    mods.api = apiMatches[0] || null;

    if (!mods.QuestsStore || !mods.FluxDispatcher || !mods.api) return null;
    state.mods = mods;
    return mods;
  }

  // ==================== FINGERPRINT & QUEST PARSING ====================
  function getCurrentUserId() {
    const mods = discoverModules();
    if (!mods) return '';
    try {
      const u = mods.UserStore && mods.UserStore.getCurrentUser && mods.UserStore.getCurrentUser();
      if (u && u.id) return String(u.id);
    } catch (_) {}
    try {
      for (const q of readRawQuestsFromStore()) {
        const uid = q && q.userStatus && (q.userStatus.userId || q.userStatus.user_id);
        if (uid) return String(uid);
      }
    } catch (_) {}
    return '';
  }

  function formatTwoSegmentExePath(exePath) {
    return String(exePath || '')
      .trim()
      .toLowerCase()
      .replace(/\\/g, '/')
      .split('/')
      .filter(Boolean)
      .slice(-2)
      .join('/');
  }

  async function synthesizeExecutableFingerprint(applicationId, exePath, realGames) {
    if (typeof crypto === 'undefined' || !crypto.subtle || typeof crypto.subtle.digest !== 'function') {
      return undefined;
    }
    const userId = getCurrentUserId();
    if (!userId) return undefined;

    const enc = new TextEncoder();
    const sha256 = async (txt) => new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(txt)));
    const xorKey = await sha256(userId + 'https://discord.com/careers');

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
            const flags = plain[1];
            const fsLow = pv.getUint32(0x02, true);
            const fsHigh = pv.getUint32(0x06, true);
            const tds = pv.getUint32(0x0a, true);
            const imgSize = pv.getUint32(0x0e, true);
            if ((flags & 0xfc) === 0 && fsHigh === 0 && fsLow >= 4096 && tds >= 0x386d4380 && tds <= 0x7fffffff && imgSize >= 0x1000 && (imgSize & 0xfff) === 0) {
              harvestedHw = plain.slice(0x32, 0x52);
              break;
            }
          }
        } catch (_) {}
      }
    }

    const normPath = formatTwoSegmentExePath(exePath);
    const seed = String(applicationId) + ':' + normPath;
    const seedHash = await sha256('seed:' + seed);
    const sv = new DataView(seedHash.buffer);
    const baseMb = 20 + (sv.getUint32(0, true) % 120);
    const extraBytes = (sv.getUint32(4, true) % 1024) * 512;
    const fileSize = BigInt(baseMb * 1024 * 1024 + extraBytes);
    const timeDateStamp = (1704067200 + (sv.getUint32(8, true) % 55000000)) >>> 0;
    const pages = 0x3800 + (sv.getUint16(12, true) % 0x4000);
    const sizeOfImage = (pages * 0x1000) >>> 0;

    const hPeHeaders = await sha256(`PE_HEADERS_V1:${seed}:${timeDateStamp}:${sizeOfImage}`);
    const hSections = await sha256(`PE_SECTIONS_V1:${seed}:${sizeOfImage}`);
    const hCert = await sha256(`AUTHENTICODE_CERT_V1:${seed}`);
    const hHw = harvestedHw && harvestedHw.length === 32
      ? harvestedHw
      : await sha256(`hw:win32:${navigator.hardwareConcurrency || 16}:${userId}`);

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
    if (!mods || !mods.QuestsStore) return [];
    const qMap = mods.QuestsStore.quests;
    if (!qMap) return [];
    if (Array.isArray(qMap)) return qMap;
    if (typeof qMap.values === 'function') return [...qMap.values()];
    if (typeof qMap === 'object') return Object.values(qMap);
    return [];
  }

  function safePatchQuestUserStatus(q, patch) {
    if (!q || typeof q !== 'object' || !patch) return;
    try {
      q.userStatus = { ...(q.userStatus || {}), ...patch };
    } catch (_) {}
  }

  function mergeApiQuestsIntoStore(apiBody) {
    const mods = discoverModules();
    if (!mods || !mods.QuestsStore) return;
    const list = Array.isArray(apiBody) ? apiBody : (apiBody && Array.isArray(apiBody.quests) ? apiBody.quests : null);
    if (!list) return;
    const qMap = mods.QuestsStore.quests;
    if (!qMap || typeof qMap.get !== 'function' || typeof qMap.set !== 'function') return;
    for (const apiQ of list) {
      if (!apiQ || !apiQ.id) continue;
      const id = String(apiQ.id);
      const existing = qMap.get(id);
      const us = apiQ.user_status || apiQ.userStatus;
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
    let idx = state.videoQueue.indexOf(questId);
    if (idx !== -1) return { lane: 'video', index: idx + 1 };
    idx = state.activityQueue.indexOf(questId);
    if (idx !== -1) return { lane: 'activity', index: idx + 1 };
    idx = state.gameQueue.indexOf(questId);
    if (idx !== -1) return { lane: 'game', index: idx + 1 };
    return null;
  }

  function parseQuest(q) {
    if (!q || !q.id || !q.config) return null;
    const cfg = q.config;
    const now = Date.now();
    const expIso = cfg.expiresAt || cfg.expires_at;
    const expiresAt = expIso ? new Date(expIso).getTime() : Infinity;
    const expired = Number.isFinite(expiresAt) && expiresAt <= now;

    const tc = cfg.taskConfigV2 || cfg.task_config_v2 || cfg.taskConfig || cfg.task_config || {};
    const tasksObj = tc.tasks || {};
    let chosenTask = null;
    for (const tName of ALL_KNOWN_TASKS) {
      if (tasksObj[tName]) {
        chosenTask = { key: tName, ...tasksObj[tName] };
        break;
      }
    }
    if (!chosenTask) {
      for (const [k, v] of Object.entries(tasksObj)) {
        const tType = (v && v.type) || k;
        if (ALL_KNOWN_TASKS.includes(tType)) {
          chosenTask = { key: k, ...v, type: tType };
          break;
        }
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
      if (us.progress[propKey] && typeof us.progress[propKey].value === 'number') {
        progress = us.progress[propKey].value;
      } else if (us.progress[taskKey] && typeof us.progress[taskKey].value === 'number') {
        progress = us.progress[taskKey].value;
      } else if (!tasksObj[propKey]) {
        const vals = Object.values(us.progress);
        if (vals[0] && typeof vals[0].value === 'number') progress = vals[0].value;
      }
    } else if (us && typeof (us.streamProgressSeconds ?? us.stream_progress_seconds) === 'number') {
      progress = us.streamProgressSeconds ?? us.stream_progress_seconds;
    }

    const idStr = String(q.id);
    const activeRun = state.activeTasks.get(idStr);
    if (activeRun && typeof activeRun.progress === 'number' && activeRun.progress > progress) {
      progress = activeRun.progress;
    }
    if (completedAt) progress = Math.max(progress, target);

    const msgs = cfg.messages || {};
    const questName = msgs.questName || msgs.quest_name || 'Discord Quest';
    const gameTitle = msgs.gameTitle || msgs.game_title || (cfg.application && cfg.application.name) || questName;
    const appId =
      (chosenTask && chosenTask.applications && chosenTask.applications[0] && chosenTask.applications[0].id) ||
      (cfg.application && cfg.application.id) ||
      idStr;

    let rewardLabel = 'Phần thưởng Quest';
    let orbQty = 0;
    const rewardsCfg = cfg.rewardsConfig || cfg.rewards_config || {};
    const rewards = rewardsCfg.rewards || [];
    if (rewards[0]) {
      const r0 = rewards[0];
      orbQty = Number(r0.orbQuantity ?? r0.orb_quantity ?? 0);
      const rMsgs = r0.messages || {};
      rewardLabel = rMsgs.name || rMsgs.nameWithArticle || rMsgs.name_with_article || (orbQty ? `${orbQty} Orbs` : rewardLabel);
    }

    const supported = AUTO_SUPPORTED_TASKS.includes(taskKey) && (taskKey !== 'ACHIEVEMENT_IN_ACTIVITY' || (state.achievementBypass && isProActive()));
    const queueInfo = getQueuePositionInfo(idStr);
    const skipReason = state.skippedQuests.get(idStr) || '';

    return {
      id: idStr,
      raw: q,
      questName,
      gameTitle,
      appId: String(appId),
      taskKey,
      supported,
      target,
      progress: Math.min(target, Math.max(0, progress)),
      enrolled: Boolean(enrolledAt),
      enrolledAt,
      completed: Boolean(completedAt),
      claimed: Boolean(claimedAt),
      expired,
      expiresAt,
      rewardLabel,
      orbQty,
      running: Boolean(activeRun),
      queued: Boolean(queueInfo),
      queueIndex: queueInfo ? queueInfo.index : 0,
      skipReason,
    };
  }

  function syncQuestsFromStore() {
    const rawList = readRawQuestsFromStore();
    const parsed = [];
    for (const item of rawList) {
      const pq = parseQuest(item);
      if (!pq) continue;
      if (pq.expired && !pq.claimed && !pq.completed) continue;
      if (pq.completed && state.skippedQuests.has(pq.id)) {
        state.skippedQuests.delete(pq.id);
      }
      parsed.push(pq);
    }
    parsed.sort((a, b) => {
      const rank = (x) => (x.running ? 0 : x.queued ? 1 : !x.completed ? 2 : !x.claimed ? 3 : 4);
      const d = rank(a) - rank(b);
      if (d !== 0) return d;
      if (a.queued && b.queued) return a.queueIndex - b.queueIndex;
      return (b.orbQty || 0) - (a.orbQty || 0);
    });
    state.quests = parsed;
    renderUI();
    return parsed;
  }

  let refreshInFlight = null;
  async function refreshAllData(silent = false) {
    if (refreshInFlight) return refreshInFlight;
    const mods = discoverModules();
    if (!mods) return;

    refreshInFlight = (async () => {
      if (!silent) {
        state.loading = true;
        state.statusText = 'Đang đồng bộ danh sách Quest & Orbs...';
        renderUI();
      }
      try {
        if (typeof mods.actions.fetchCurrentQuests === 'function') {
          const r = await callWithRetry('fetchCurrentQuests', () => mods.actions.fetchCurrentQuests(), { maxRetries: 3 }).catch(() => null);
          if (r && r.body) mergeApiQuestsIntoStore(r.body);
        } else {
          const r = await callWithRetry('quests/@me', () => mods.api.get({ url: '/quests/@me' }), { maxRetries: 3 }).catch(() => null);
          if (r && r.body) mergeApiQuestsIntoStore(r.body);
        }
        if (typeof mods.actions.fetchQuestToDeliver === 'function') {
          await withCleanDiscordStack(() => mods.actions.fetchQuestToDeliver(mods.enums.questBarPlacement, 'QuestHome')).catch(() => {});
        }
        try {
          const balRes = await withTimeout(
            withCleanDiscordStack(() => mods.api.get({ url: '/users/@me/virtual-currency/balance' })),
            10000,
            'orbs'
          );
          if (balRes && balRes.body && typeof balRes.body.balance === 'number') {
            state.orbsBalance = balRes.body.balance;
          }
        } catch (_) {}
        syncQuestsFromStore();
        if (!silent) state.statusText = 'Đã cập nhật mới nhất';
      } catch (e) {
        if (!silent) state.statusText = 'Lỗi tải Quest: ' + String(e && e.message ? e.message : e);
      } finally {
        state.loading = false;
        refreshInFlight = null;
        renderUI();
      }
    })();

    return refreshInFlight;
  }

  // ==================== SERIALIZED RATE-SAFE ENROLLMENT ====================
  let enrollChain = Promise.resolve();
  let lastEnrollAt = 0;

  function readEnrolledTimestamp(mods, questId) {
    const q = mods.QuestsStore.getQuest(questId);
    const us = q && (q.userStatus || q.user_status);
    const iso = us && (us.enrolledAt || us.enrolled_at);
    if (!iso) return null;
    const ts = new Date(iso).getTime();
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

      const elapsed = Date.now() - lastEnrollAt;
      const waitGap = TIMINGS.enrollSpacingMs - elapsed;
      if (waitGap > 0) {
        const jitter = Math.floor(Math.random() * Math.min(250, Math.max(2, Math.ceil(TIMINGS.enrollSpacingMs * 0.2))));
        await bgClock.sleep(waitGap + jitter, isCancelled);
      }
      if (isCancelled && isCancelled()) throw new Error('Cancelled');

      state.statusText = `📝 Đang nhận nhiệm vụ: ${quest.questName}...`;
      renderUI();

      if (typeof mods.actions.fetchQuestToDeliver === 'function') {
        await withCleanDiscordStack(() => mods.actions.fetchQuestToDeliver(mods.enums.questBarPlacement, 'QuestHome')).catch(() => {});
      }

      if (typeof mods.actions.enrollInQuest === 'function') {
        const res = await callWithRetry(
          'enrollInQuest',
          () =>
            mods.actions.enrollInQuest(quest.id, {
              questContent: mods.enums.questHomeDesktop,
              questContentCTA: 'ACCEPT_QUEST',
              sourceQuestContent: mods.enums.questHomeDesktop,
            }),
          { isCancelled, maxRetries: 4 }
        ).catch(() => null);

        lastEnrollAt = Date.now();
        if (res && res.userStatus && res.userStatus.enrolledAt) {
          return new Date(res.userStatus.enrolledAt).getTime();
        }
        const storeTs = readEnrolledTimestamp(mods, quest.id);
        if (storeTs) return storeTs;
      }

      // Direct HTTP fallback with full 429 retry_after & 5xx backoff
      const postRes = await callWithRetry(
        'enrollApi',
        () =>
          mods.api.post({
            url: `/quests/${quest.id}/enroll`,
            body: { location: mods.enums.questHomeDesktop, is_targeted: false, metadata_raw: null },
          }),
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
    } finally {
      release();
    }
  }

  // ==================== MULTI-GAME SPOOF ENGINE ====================
  function pruneTombstones() {
    const now = Date.now();
    for (const [pid, entry] of state.spoof.tombstones.entries()) {
      if (entry.expiresAt <= now) state.spoof.tombstones.delete(pid);
    }
  }

  function sameGame(a, b) {
    if (!a || !b) return false;
    if (String(a.id) === String(b.id)) return true;
    return b.pid != null && a.pid === b.pid;
  }

  function getActiveFakeGames() {
    const out = [];
    for (const entry of state.spoof.games.values()) {
      if (entry && entry.fakeGame) out.push(entry.fakeGame);
    }
    return out;
  }

  function mergeAllFakeGames(baseList) {
    const out = Array.isArray(baseList) ? baseList.slice() : [];
    for (const fg of getActiveFakeGames()) {
      if (!out.some((g) => sameGame(g, fg))) out.push(fg);
    }
    return out;
  }

  function saveMethodSnapshot(obj, methodNames) {
    const snap = {};
    for (const name of methodNames) {
      snap[name] = {
        hadOwn: Object.prototype.hasOwnProperty.call(obj, name),
        fn: typeof obj[name] === 'function' ? obj[name] : null,
      };
    }
    return snap;
  }

  function restoreMethodSnapshot(obj, snap, skipKeys = null) {
    if (!obj || !snap) return;
    for (const [name, info] of Object.entries(snap)) {
      if (skipKeys && skipKeys.has(name)) continue;
      try {
        if (info.hadOwn) {
          obj[name] = info.fn;
        } else {
          delete obj[name];
        }
      } catch (_) {}
    }
  }

  function ensureSpoofHooksInstalled(mods) {
    const sp = state.spoof;
    if (sp.hooksInstalled) return;

    if (state.tombstoneTimer !== null) {
      clearTimeout(state.tombstoneTimer);
      state.tombstoneTimer = null;
    }
    sp.origRunningMethods = saveMethodSnapshot(mods.RunningGameStore, [
      'getRunningGames',
      'getGameForPID',
      'getVisibleRunningGames',
      'getVisibleGame',
      'getCurrentGameForAnalytics',
      'getGameForName',
    ]);
    if (sp.pendingPidInfo) {
      sp.origRunningMethods.getGameForPID = sp.pendingPidInfo;
      sp.pendingPidInfo = null;
    }

    const origGetRunning = sp.origRunningMethods.getRunningGames.fn;
    const origGetVisible = sp.origRunningMethods.getVisibleGame.fn;
    const origGetAnalytics = sp.origRunningMethods.getCurrentGameForAnalytics.fn;
    const origGetVisibleList = sp.origRunningMethods.getVisibleRunningGames.fn;

    const patchedGetRunningGames = function () {
      let base = [];
      try { if (origGetRunning) base = origGetRunning.call(mods.RunningGameStore); } catch (_) {}
      return sp.games.size > 0 ? mergeAllFakeGames(base) : (Array.isArray(base) ? base : []);
    };

    const patchedGetGameForPID = function (pid) {
      for (const fg of getActiveFakeGames()) {
        if (fg.pid === pid) return fg;
      }
      pruneTombstones();
      const tomb = sp.tombstones.get(pid);
      if (tomb) return tomb.game;
      return patchedGetRunningGames().find((g) => g && g.pid === pid) || null;
    };

    const patchedGetGameForName = function (name) {
      const needle = String(name || '').toLowerCase();
      return patchedGetRunningGames().find((x) => x && String(x.name || '').toLowerCase() === needle) || null;
    };

    const patchedGetVisibleGame = function () {
      const activeVisible = getActiveFakeGames().find((fg) => !fg.hidden);
      if (activeVisible) return activeVisible;
      try {
        const v = origGetVisible && origGetVisible.call(mods.RunningGameStore);
        if (v) return v;
      } catch (_) {}
      return patchedGetRunningGames().find((g) => g && !g.hidden) || null;
    };

    const patchedGetCurrentGameForAnalytics = function () {
      const firstFake = getActiveFakeGames()[0];
      if (firstFake) return firstFake;
      try {
        const c = origGetAnalytics && origGetAnalytics.call(mods.RunningGameStore);
        if (c) return c;
      } catch (_) {}
      return patchedGetRunningGames()[0] || null;
    };

    mods.RunningGameStore.getRunningGames = patchedGetRunningGames;
    mods.RunningGameStore.getGameForPID = patchedGetGameForPID;
    if (sp.origRunningMethods.getGameForName.fn) mods.RunningGameStore.getGameForName = patchedGetGameForName;
    if (origGetVisible) mods.RunningGameStore.getVisibleGame = patchedGetVisibleGame;
    if (origGetAnalytics) mods.RunningGameStore.getCurrentGameForAnalytics = patchedGetCurrentGameForAnalytics;
    if (origGetVisibleList) {
      mods.RunningGameStore.getVisibleRunningGames = function () {
        let base = [];
        try { base = origGetVisibleList.call(mods.RunningGameStore); } catch (_) {}
        return sp.games.size > 0 ? mergeAllFakeGames(base) : (Array.isArray(base) ? base : []);
      };
    }

    // Deduplicated secondary RunningGameStore export patching with prototype-safe snapshot
    sp.broadPatched = [];
    const seenStores = new Set([mods.RunningGameStore]);
    for (const m of Object.values(mods.wpRequire.c)) {
      const exp = m && m.exports;
      if (!exp || typeof exp !== 'object') continue;
      for (const k of Object.keys(exp)) {
        try {
          const val = exp[k];
          if (!val || typeof val !== 'object' || seenStores.has(val) || Object.hasOwn(val, 'getRunningGames') && typeof val.getRunningGames !== 'function') {
            continue;
          }
          if (typeof val.getRunningGames !== 'function') continue;
          let sample = null;
          try { sample = val.getRunningGames(); } catch (_) { continue; }
          if (!Array.isArray(sample)) continue;
          seenStores.add(val);

          const snap = saveMethodSnapshot(val, ['getRunningGames', 'getGameForPID', 'getVisibleRunningGames']);
          val.getRunningGames = patchedGetRunningGames;
          if (snap.getGameForPID.fn) val.getGameForPID = patchedGetGameForPID;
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

    // Wrap NativeUtils.setObservedGamesCallback so native C++ process scans never wipe spoofed games
    if (mods.NativeUtils && typeof mods.NativeUtils.setObservedGamesCallback === 'function' && !sp.origSetObservedGamesCallback) {
      sp.hadOwnObservedCb = Object.prototype.hasOwnProperty.call(mods.NativeUtils, 'setObservedGamesCallback');
      const origObs = mods.NativeUtils.setObservedGamesCallback;
      sp.origSetObservedGamesCallback = origObs;
      mods.NativeUtils.setObservedGamesCallback = function (config, flag, cb, userId) {
        const wrappedCb = typeof cb === 'function'
          ? function (games) {
              return cb(sp.games.size > 0 ? mergeAllFakeGames(games) : games);
            }
          : cb;
        return origObs.call(mods.NativeUtils, config, flag, wrappedCb, userId);
      };
    }

    // Wrap FluxDispatcher.dispatch so native RUNNING_GAMES_CHANGE events keep active spoofs alive
    if (mods.FluxDispatcher && !sp.origDispatch) {
      sp.hadOwnDispatch = Object.prototype.hasOwnProperty.call(mods.FluxDispatcher, 'dispatch');
      const rawDispatch = mods.FluxDispatcher.dispatch;
      sp.origDispatch = rawDispatch;
      mods.FluxDispatcher.dispatch = function (event) {
        if (event && event.type === 'RUNNING_GAMES_CHANGE' && !internalFluxEvents.has(event) && sp.games.size > 0) {
          const activeFakes = getActiveFakeGames();
          let games = Array.isArray(event.games) ? event.games.slice() : [];
          const added = Array.isArray(event.added) ? event.added.slice() : [];
          let removed = Array.isArray(event.removed) ? event.removed.slice() : [];
          for (const fg of activeFakes) {
            const already = games.some((g) => sameGame(g, fg));
            if (!already) {
              games.push(fg);
              if (!added.some((g) => sameGame(g, fg))) added.push(fg);
            }
            removed = removed.filter((g) => !sameGame(g, fg));
          }
          event = { ...event, games, added, removed };
        }
        return rawDispatch.call(mods.FluxDispatcher, event);
      };
    }

    // Stream metadata hook (returns active stream entry if any active spoof is a stream quest)
    if (mods.ApplicationStreamingStore && !sp.origGetStreamerActiveStreamMetadata) {
      sp.hadOwnStreamMeta = Object.prototype.hasOwnProperty.call(mods.ApplicationStreamingStore, 'getStreamerActiveStreamMetadata');
      const origStream = mods.ApplicationStreamingStore.getStreamerActiveStreamMetadata;
      sp.origGetStreamerActiveStreamMetadata = origStream;
      mods.ApplicationStreamingStore.getStreamerActiveStreamMetadata = function (...args) {
        for (const entry of sp.games.values()) {
          if (entry && entry.isStream && entry.fakeGame) {
            return { id: String(entry.appId), pid: entry.fakeGame.pid, sourceName: null };
          }
        }
        return origStream ? origStream.apply(mods.ApplicationStreamingStore, args) : null;
      };
    }

    // Subscribe to heartbeat events once and route progress to matching active task(s)
    if (mods.FluxDispatcher && !sp.hbSuccessFn) {
      sp.hbSuccessFn = (data) => {
        try {
          if (!data || !data.userStatus) return;
          const qid = String(data.questId || data.quest_id || data.userStatus.questId || data.userStatus.quest_id || '');
          let val = 0;
          if (data.userStatus.progress && typeof data.userStatus.progress === 'object') {
            const vals = Object.values(data.userStatus.progress);
            if (vals[0] && typeof vals[0].value === 'number') val = vals[0].value;
          } else if (typeof data.userStatus.streamProgressSeconds === 'number') {
            val = data.userStatus.streamProgressSeconds;
          }
          if (qid && state.activeTasks.has(qid)) {
            const t = state.activeTasks.get(qid);
            if (val > t.progress) {
              t.progress = val;
              t.lastAdvanceAt = Date.now();
            }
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
    if (!mods) {
      sp.hooksInstalled = false;
      return;
    }

    if (sp.origDispatch && mods.FluxDispatcher) {
      if (sp.hadOwnDispatch) mods.FluxDispatcher.dispatch = sp.origDispatch;
      else delete mods.FluxDispatcher.dispatch;
      sp.origDispatch = null;
    }

    if (mods.RunningGameStore && sp.origRunningMethods) {
      pruneTombstones();
      const hasTombstones = !state.disposed && sp.tombstones.size > 0;
      const skip = hasTombstones ? new Set(['getGameForPID']) : null;
      restoreMethodSnapshot(mods.RunningGameStore, sp.origRunningMethods, skip);

      if (hasTombstones) {
        const pidInfo = sp.origRunningMethods.getGameForPID;
        sp.pendingPidInfo = pidInfo;
        mods.RunningGameStore.getGameForPID = function (pid) {
          pruneTombstones();
          const tomb = sp.tombstones.get(pid);
          if (tomb) return tomb.game;
          return pidInfo && pidInfo.fn ? pidInfo.fn.call(mods.RunningGameStore, pid) : null;
        };
        clearTimeout(state.tombstoneTimer);
        state.tombstoneTimer = setTimeout(() => {
          state.tombstoneTimer = null;
          if (sp.games.size === 0 && mods.RunningGameStore && pidInfo) {
            pruneTombstones();
            if (pidInfo.hadOwn) mods.RunningGameStore.getGameForPID = pidInfo.fn;
            else delete mods.RunningGameStore.getGameForPID;
            if (sp.pendingPidInfo === pidInfo) sp.pendingPidInfo = null;
          }
        }, 16000);
      }
      sp.origRunningMethods = null;
    }

    for (const patch of sp.broadPatched) {
      restoreMethodSnapshot(patch.val, patch.snap);
    }
    sp.broadPatched = [];

    if (sp.origGetStreamerActiveStreamMetadata && mods.ApplicationStreamingStore) {
      if (sp.hadOwnStreamMeta) {
        mods.ApplicationStreamingStore.getStreamerActiveStreamMetadata = sp.origGetStreamerActiveStreamMetadata;
      } else {
        delete mods.ApplicationStreamingStore.getStreamerActiveStreamMetadata;
      }
      sp.origGetStreamerActiveStreamMetadata = null;
    }

    if (sp.origSetObservedGamesCallback && mods.NativeUtils) {
      if (sp.hadOwnObservedCb) {
        mods.NativeUtils.setObservedGamesCallback = sp.origSetObservedGamesCallback;
      } else {
        delete mods.NativeUtils.setObservedGamesCallback;
      }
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
    for (const g of Array.isArray(realGames) ? realGames : []) {
      const p = Number(g && g.pid);
      if (Number.isInteger(p) && p > 0) used.add(p);
    }
    for (const e of state.spoof.games.values()) {
      if (e && e.fakeGame && e.fakeGame.pid) used.add(e.fakeGame.pid);
    }
    for (const pid of state.spoof.tombstones.keys()) used.add(pid);

    for (let i = 0; i < 64; i++) {
      const candidate = (1100 + Math.floor(Math.random() * 14000)) * 4;
      if (!used.has(candidate)) return candidate;
    }
    let fallback = 44000;
    while (used.has(fallback)) fallback += 4;
    return fallback;
  }

  async function addSpoofEntry(spoofKey, appId, appName, isStream = false, questId = null, isCancelled = null) {
    if (isHwidLocked()) throw new Error(state.sec.lockReason || 'Thiết bị đã bị khóa HWID');
    const mods = discoverModules();
    if (!mods || !mods.RunningGameStore) throw new Error('RunningGameStore không khả dụng trên bản Discord này');

    if (state.spoof.games.has(spoofKey)) {
      await removeSpoofEntry(spoofKey);
    }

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
      const catGame = mods.DetectableGameStore && mods.DetectableGameStore.getDetectableGame && mods.DetectableGameStore.getDetectableGame(String(appId));
      const exes = (catGame && catGame.executables) || [];
      const winExe = exes.find((e) => e && e.os === 'win32' && e.name && !e.isLauncher) || exes.find((e) => e && e.os === 'win32' && e.name);
      if (winExe && winExe.name) {
        exeRel = String(winExe.name).replace(/^>+/, '').replace(/\\/g, '/');
      } else {
        const pubRes = await withTimeout(
          withCleanDiscordStack(() => mods.api.get({ url: `/applications/public?application_ids=${appId}` })),
          10000,
          'applications/public'
        );
        const pubExes = (pubRes && pubRes.body && pubRes.body[0] && pubRes.body[0].executables) || [];
        const pWin = pubExes.find((e) => e && e.os === 'win32' && e.name);
        if (pWin && pWin.name) exeRel = String(pWin.name).replace(/^>+/, '').replace(/\\/g, '/');
      }
    } catch (_) {}

    const exeBase = exeRel.split('/').pop() || (cleanApp + '.exe');
    const normExePath = exeRel.includes('/')
      ? `c:/program files/${exeRel.toLowerCase()}`
      : `c:/program files/${cleanApp.toLowerCase()}/${exeBase.toLowerCase()}`;
    const winCmdPath = exeRel.includes('/')
      ? `C:\\Program Files\\${exeRel.replace(/\//g, '\\')}`
      : `C:\\Program Files\\${cleanApp}\\${exeBase}`;

    const synthPid = allocateRealisticWindowsPid(realGames);
    const fingerprint = await synthesizeExecutableFingerprint(String(appId), normExePath, realGames);

    const fakeGame = {
      id: String(appId),
      name: appName,
      origGameName: appName,
      processName: appName,
      pid: synthPid,
      pidPath: [synthPid],
      hidden: false,
      elevated: false,
      sandboxed: false,
      lastFocused: Math.floor(Date.now() / 1000),
      start: Date.now(),
      exePath: normExePath,
      exeName: exeBase,
      cmdLine: `"${winCmdPath}"`,
      windowHandle: null,
      fullscreenType: 0,
      isLauncher: false,
      distributor: undefined,
      sku: undefined,
      gameMetadata: undefined,
      executableFingerprint: fingerprint,
    };

    if ((isCancelled && isCancelled()) || state.disposed) {
      if (sp.games.size === 0) uninstallSpoofHooksIfIdle();
      return null;
    }
    const entry = {
      key: spoofKey,
      questId,
      appId: String(appId),
      appName,
      isStream,
      fakeGame,
    };
    sp.games.set(spoofKey, entry);

    const merged = mergeAllFakeGames(realGames);
    const addEvent = {
      type: 'RUNNING_GAMES_CHANGE',
      removed: [],
      added: [fakeGame],
      games: merged,
    };
    internalFluxEvents.add(addEvent);
    await withCleanDiscordStack(() => mods.FluxDispatcher.dispatch(addEvent));
    renderUI();
    return entry;
  }

  async function removeSpoofEntry(spoofKey) {
    const sp = state.spoof;
    const entry = sp.games.get(spoofKey);
    if (!entry) return;

    sp.games.delete(spoofKey);
    const prevFake = entry.fakeGame;
    if (prevFake && prevFake.pid != null) {
      sp.tombstones.set(prevFake.pid, { game: prevFake, expiresAt: Date.now() + 15000 });
    }

    const mods = discoverModules();
    if (mods && mods.FluxDispatcher && mods.RunningGameStore) {
      let realGames = [];
      try {
        const origFn = sp.origRunningMethods && sp.origRunningMethods.getRunningGames.fn;
        const r = origFn ? origFn.call(mods.RunningGameStore) : [];
        if (Array.isArray(r)) realGames = r.filter((g) => !sameGame(g, prevFake));
      } catch (_) {}
      const remaining = mergeAllFakeGames(realGames);

      if (sp.games.size === 0) {
        uninstallSpoofHooksIfIdle();
      }

      const rmEvent = {
        type: 'RUNNING_GAMES_CHANGE',
        removed: [prevFake],
        added: [],
        games: remaining,
      };
      internalFluxEvents.add(rmEvent);
      await withCleanDiscordStack(() => mods.FluxDispatcher.dispatch(rmEvent)).catch(() => {});
    } else if (sp.games.size === 0) {
      uninstallSpoofHooksIfIdle();
    }
    renderUI();
  }

  async function removeAllSpoofs() {
    for (const key of [...state.spoof.games.keys()]) {
      await removeSpoofEntry(key);
    }
    uninstallSpoofHooksIfIdle();
  }

  // ==================== INDIVIDUAL QUEST EXECUTORS ====================
  async function executeVideoQuest(questId) {
    const mods = discoverModules();
    if (!mods || state.activeTasks.has(questId)) return;
    const rawQ = mods.QuestsStore.getQuest(questId);
    const quest = parseQuest(rawQ);
    if (!quest || quest.completed || quest.expired) return;

    let cancelled = false;
    const runToken = Symbol(quest.id);
    const isCancelled = () => cancelled || state.disposed || state.queueAbort;
    const taskRecord = {
      token: runToken,
      type: 'video',
      progress: quest.progress || 0,
      target: quest.target,
      lastAdvanceAt: Date.now(),
      cancel: () => { cancelled = true; },
    };
    state.activeTasks.set(quest.id, taskRecord);
    renderUI();

    try {
      const enrolledAt = await ensureEnrolled(quest, isCancelled);
      let secondsDone = Math.max(0, quest.progress || 0);
      const secondsNeeded = quest.target;
      const speed = TIMINGS.videoSpeedSec;
      const maxFuture = TIMINGS.videoMaxFutureSec;
      let completed = false;

      const sendStep = async (ts) => {
        if (typeof mods.actions.sendVideoProgress === 'function') {
          const r = await callWithRetry(
            'video-progress',
            () => mods.actions.sendVideoProgress(quest.id, ts),
            { isCancelled, maxRetries: 6 }
          );
          const qNow = mods.QuestsStore.getQuest(quest.id);
          return Boolean(
            (r && r.body && r.body.completed_at != null) ||
            (qNow && (qNow.userStatus || qNow.user_status) && ((qNow.userStatus || qNow.user_status).completedAt || (qNow.userStatus || qNow.user_status).completed_at))
          );
        }
        const r = await callWithRetry(
          'video-progress',
          () => mods.api.post({ url: `/quests/${quest.id}/video-progress`, body: { timestamp: ts } }),
          { isCancelled, maxRetries: 6 }
        );
        return Boolean(r && r.body && r.body.completed_at != null);
      };

      while (!isCancelled() && secondsDone < secondsNeeded) {
        await maybeRunAdBreak(quest.questName, isCancelled);
        if (isCancelled()) break;
        const maxAllowed = Math.floor((Date.now() - enrolledAt + 250) / 1000) + maxFuture;
        const diff = maxAllowed - secondsDone;
        const remaining = secondsNeeded - secondsDone;
        const stepNeeded = Math.min(speed, Math.max(0.25, remaining));
        const nextTs = Math.min(secondsNeeded, secondsDone + speed);

        if (diff >= stepNeeded) {
          const jittered = nextTs >= secondsNeeded
            ? secondsNeeded
            : Math.min(secondsNeeded, Number((nextTs + Math.random() * 0.75 + 0.05).toFixed(3)));
          completed = await sendStep(jittered);
          secondsDone = nextTs;
          taskRecord.progress = secondsDone;
          taskRecord.lastAdvanceAt = Date.now();
          state.statusText = `📺 Video: ${quest.questName} (${Math.floor(secondsDone)}/${secondsNeeded}s)`;
          syncQuestsFromStore();
          if (completed || secondsDone >= secondsNeeded) break;
        }
        await bgClock.sleep(TIMINGS.videoIntervalMs, isCancelled);
      }

      if (!isCancelled() && !completed) {
        completed = await sendStep(secondsNeeded).catch(() => false);
      }
      if (!isCancelled()) {
        taskRecord.progress = secondsNeeded;
        incrementDailyQuestCount();
        await refreshAllData(true);
        state.statusText = `✅ Hoàn thành Video: ${quest.questName}`;
      }
    } finally {
      if (state.activeTasks.get(quest.id) === taskRecord) {
        state.activeTasks.delete(quest.id);
      }
      syncQuestsFromStore();
    }
  }

  async function executePlayActivityQuest(questId) {
    const mods = discoverModules();
    if (!mods || state.activeTasks.has(questId)) return;
    const quest = parseQuest(mods.QuestsStore.getQuest(questId));
    if (!quest || quest.completed || quest.expired) return;

    let cancelled = false;
    const isCancelled = () => cancelled || state.disposed || state.queueAbort;
    const taskRecord = {
      token: Symbol(quest.id),
      type: 'activity',
      progress: quest.progress || 0,
      target: quest.target,
      lastAdvanceAt: Date.now(),
      cancel: () => { cancelled = true; },
    };
    state.activeTasks.set(quest.id, taskRecord);
    renderUI();

    let sessionStarted = false;
    try {
      await ensureEnrolled(quest, isCancelled);
      const startedAt = Date.now();

      while (!isCancelled()) {
        await maybeRunAdBreak(quest.questName, isCancelled);
        if (isCancelled()) break;
        const res = await callWithRetry(
          'activity-heartbeat',
          () =>
            typeof mods.actions.sendHeartbeat === 'function'
              ? mods.actions.sendHeartbeat({
                  questId: quest.id,
                  applicationId: quest.appId,
                  terminal: false,
                })
              : mods.api.post({
                  url: `/quests/${quest.id}/heartbeat`,
                  body: { application_id: quest.appId, terminal: false },
                }),
          { isCancelled, maxRetries: 6 }
        );
        sessionStarted = true;
        if (res && res.body) {
          const q = mods.QuestsStore.getQuest(quest.id);
          if (q) {
            q.userStatus = {
              ...(q.userStatus || {}),
              progress: res.body.progress || (q.userStatus && q.userStatus.progress) || {},
              completedAt: res.body.completed_at || (q.userStatus && q.userStatus.completedAt) || null,
            };
          }
        }

        const pq = parseQuest(mods.QuestsStore.getQuest(quest.id));
        if (pq) {
          if (pq.progress > taskRecord.progress) {
            taskRecord.progress = pq.progress;
            taskRecord.lastAdvanceAt = Date.now();
          }
          state.statusText = `🕹️ Activity: ${quest.questName} (${Math.floor(taskRecord.progress)}/${quest.target}s)`;
          syncQuestsFromStore();
          if (pq.completed || pq.progress >= quest.target) break;
        }

        if (Date.now() - Math.max(startedAt, taskRecord.lastAdvanceAt) >= TIMINGS.streamStallSkipMs * 1.6) {
          state.skippedQuests.set(quest.id, 'Activity không tăng tiến độ tự động');
          break;
        }

        await bgClock.sleep(TIMINGS.activityIntervalMs, isCancelled);
      }

      if (sessionStarted && !state.disposed) {
        await callWithRetry(
          'activity-terminal',
          () => mods.api.post({ url: `/quests/${quest.id}/heartbeat`, body: { terminal: true } }),
          { isCancelled: () => state.disposed, maxRetries: 2 }
        ).catch(() => {});
      }
      if (!isCancelled()) {
        incrementDailyQuestCount();
        await refreshAllData(true);
        state.statusText = `✅ Hoàn thành Activity: ${quest.questName}`;
      }
    } finally {
      if (state.activeTasks.get(quest.id) === taskRecord) {
        state.activeTasks.delete(quest.id);
      }
      syncQuestsFromStore();
    }
  }

  async function executeDesktopGameOrStreamQuest(questId) {
    const mods = discoverModules();
    if (!mods || state.activeTasks.has(questId)) return;
    const quest = parseQuest(mods.QuestsStore.getQuest(questId));
    if (!quest || quest.completed || quest.expired) return;

    let cancelled = false;
    const isStream = quest.taskKey === 'STREAM_ON_DESKTOP';
    const spoofKey = `quest:${quest.id}`;
    const isCancelled = () => cancelled || state.disposed || state.queueAbort;
    const now0 = Date.now();

    const taskRecord = {
      token: Symbol(quest.id),
      type: isStream ? 'stream' : 'play',
      progress: quest.progress || 0,
      target: quest.target,
      lastAdvanceAt: now0,
      serverCompleted: false,
      cancel: () => { cancelled = true; },
    };
    state.activeTasks.set(quest.id, taskRecord);
    renderUI();

    try {
      await ensureEnrolled(quest, isCancelled);
      if (isCancelled()) return;

      const spoofEntry = await addSpoofEntry(spoofKey, quest.appId, quest.gameTitle, isStream, quest.id, isCancelled);
      if (!spoofEntry || isCancelled()) return;
      const twoSegExe = formatTwoSegmentExePath(spoofEntry.fakeGame.exePath);
      const startedAt = Date.now();
      let lastBackupHbAt = startedAt;
      let pollTick = 0;

      state.statusText = `🎮 Đang treo ${quest.gameTitle}: ${Math.floor(taskRecord.progress)}/${quest.target}s`;
      renderUI();

      while (!isCancelled()) {
        await bgClock.sleep(TIMINGS.gamePollMs, isCancelled);
        if (isCancelled()) break;
        pollTick++;

        // Verify spoofed game is still visible in RunningGameStore; re-assert if needed
        try {
          const curGames = mods.RunningGameStore.getRunningGames();
          if (!Array.isArray(curGames) || !curGames.some((g) => sameGame(g, spoofEntry.fakeGame))) {
            const reEvent = {
              type: 'RUNNING_GAMES_CHANGE',
              removed: [],
              added: [spoofEntry.fakeGame],
              games: mergeAllFakeGames(Array.isArray(curGames) ? curGames : []),
            };
            internalFluxEvents.add(reEvent);
            await withCleanDiscordStack(() => mods.FluxDispatcher.dispatch(reEvent)).catch(() => {});
          }
        } catch (_) {}

        if (pollTick % 2 === 0) {
          await refreshAllData(true);
        }

        let pq = parseQuest(mods.QuestsStore.getQuest(quest.id));
        if (pq) {
          if (pq.progress > taskRecord.progress) {
            taskRecord.progress = pq.progress;
            taskRecord.lastAdvanceAt = Date.now();
          }
          if (pq.completed || taskRecord.serverCompleted || taskRecord.progress >= quest.target) {
            break;
          }
        }

        const now = Date.now();
        // Active backup signed heartbeat when Discord's internal 60s timer is delayed/throttled
        if (now - taskRecord.lastAdvanceAt >= TIMINGS.backupHeartbeatAfterMs && now - lastBackupHbAt >= TIMINGS.backupHeartbeatAfterMs * 0.85) {
          lastBackupHbAt = now;
          try {
            const hbRes = await callWithRetry(
              'quest-heartbeat',
              () =>
                typeof mods.actions.sendHeartbeat === 'function'
                  ? mods.actions.sendHeartbeat({
                      questId: quest.id,
                      applicationId: quest.appId,
                      terminal: false,
                      executablePath: twoSegExe,
                      executableFingerprint: spoofEntry.fakeGame.executableFingerprint,
                    })
                  : mods.api.post({
                      url: `/quests/${quest.id}/heartbeat`,
                      body: {
                        application_id: quest.appId,
                        terminal: false,
                        executable_path: twoSegExe,
                        executable_fingerprint: spoofEntry.fakeGame.executableFingerprint,
                      },
                    }),
              { isCancelled, maxRetries: 4 }
            );
            if (hbRes && hbRes.body) {
              const qRaw = mods.QuestsStore.getQuest(quest.id);
              if (qRaw) {
                qRaw.userStatus = {
                  ...(qRaw.userStatus || {}),
                  progress: hbRes.body.progress || (qRaw.userStatus && qRaw.userStatus.progress) || {},
                  completedAt: hbRes.body.completed_at || (qRaw.userStatus && qRaw.userStatus.completedAt) || null,
                };
              }
            }
            pq = parseQuest(mods.QuestsStore.getQuest(quest.id));
            if (pq && pq.progress > taskRecord.progress) {
              taskRecord.progress = pq.progress;
              taskRecord.lastAdvanceAt = Date.now();
            }
            if (pq && (pq.completed || taskRecord.progress >= quest.target)) {
              break;
            }
          } catch (_) {}
        }

        // Stall watchdog: never allow an un-streamed STREAM_ON_DESKTOP or dead quest to freeze the queue
        const stallLimit = isStream ? TIMINGS.streamStallSkipMs : TIMINGS.streamStallSkipMs * 1.8;
        if (Date.now() - taskRecord.lastAdvanceAt >= stallLimit) {
          state.skippedQuests.set(
            quest.id,
            isStream
              ? 'Cần vào Kênh Thoại & bật Stream để chạy nhiệm vụ Stream này'
              : 'Chưa nhận được tiến độ từ máy chủ, tự chuyển sang Quest kế tiếp'
          );
          state.statusText = `⏭ Tạm bỏ qua ${quest.questName} để không nghẽn hàng chờ`;
          break;
        }

        state.statusText = `🎮 Đang treo ${quest.gameTitle}: ${Math.floor(taskRecord.progress)}/${quest.target}s`;
        syncQuestsFromStore();
      }

      if (!isCancelled() && !state.skippedQuests.has(quest.id)) {
        incrementDailyQuestCount();
        await refreshAllData(true);
        state.statusText = `✅ Hoàn thành Quest: ${quest.questName}`;
      }
    } finally {
      await removeSpoofEntry(spoofKey);
      if (state.activeTasks.get(quest.id) === taskRecord) {
        state.activeTasks.delete(quest.id);
      }
      syncQuestsFromStore();
    }
  }

  // ==================== 3-LANE CONTINUOUS SCHEDULER ====================
  function isEngineBusy() {
    return (
      state.sweepRunning ||
      state.videoWorkers > 0 ||
      state.activityWorkers > 0 ||
      state.gameWorkers > 0 ||
      state.videoQueue.length > 0 ||
      state.activityQueue.length > 0 ||
      state.gameQueue.length > 0 ||
      state.activeTasks.size > 0
    );
  }

  function notifyIdleIfDrained() {
    if (!isEngineBusy()) {
      for (const resolve of [...state.idleResolvers]) {
        state.idleResolvers.delete(resolve);
        resolve();
      }
    }
  }

  function waitForAllLanesIdle(timeoutMs = 0) {
    if (!isEngineBusy()) return Promise.resolve();
    return new Promise((resolve) => {
      let timer = null;
      const done = () => {
        if (timer !== null) clearTimeout(timer);
        state.idleResolvers.delete(done);
        resolve();
      };
      state.idleResolvers.add(done);
      if (timeoutMs > 0) timer = setTimeout(done, timeoutMs);
    });
  }

  function pumpVideoLane() {
    while (!state.disposed && !state.queueAbort && state.videoWorkers < TIMINGS.maxVideoConcurrency && state.videoQueue.length > 0) {
      const qid = state.videoQueue.shift();
      if (!qid || state.activeTasks.has(qid)) continue;
      state.videoWorkers++;
      syncQuestsFromStore();
      (async () => {
        try {
          await executeVideoQuest(qid);
        } catch (err) {
          state.statusText = `⚠️ Video lỗi nhẹ (${qid}): ${String(err && err.message ? err.message : err)}`;
        } finally {
          state.videoWorkers = Math.max(0, state.videoWorkers - 1);
          renderUI();
          if (!state.disposed && !state.queueAbort) pumpVideoLane();
          notifyIdleIfDrained();
        }
      })();
    }
  }

  // ==================== ACHIEVEMENT_IN_ACTIVITY (OAUTH2 + DISCORDSAYS ACF) ====================
  function getDiscordSaysRelay() {
    try {
      const r = typeof window === 'object' && window && window[RELAY_SYM];
      if (r && r.url && r.token) return r;
    } catch (_) {}
    return null;
  }

  async function callDiscordSaysEndpoint(endpointPath, payload) {
    const relay = getDiscordSaysRelay();
    if (relay) {
      const r = await fetch(`${relay.url}${endpointPath}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Agy-Relay-Token': relay.token,
        },
        body: JSON.stringify(payload),
      });
      return await r.json();
    }
    // Browser-web fallback (no Electron CSP block); Desktop Electron requires loopback relay.
    const { appId, questId, referrer } = payload;
    const url = `https://${appId}.discordsays.com/.proxy${endpointPath}`;
    const headers =
      endpointPath === '/acf/authorize'
        ? { 'Content-Type': 'application/json', 'X-Auth-Token': '', 'X-Discord-Quest-ID': questId, Referer: referrer }
        : { 'Content-Type': 'application/json', 'X-Auth-Token': payload.token, 'X-Discord-Quest-ID': questId, Referer: referrer };
    const body =
      endpointPath === '/acf/authorize'
        ? JSON.stringify({ code: payload.authCode })
        : JSON.stringify({ progress: payload.target, quest_id: questId });
    const res = await fetch(url, { method: 'POST', headers, body });
    return { ok: res.ok, status: res.status, body: await res.text() };
  }

  function parseDiscordSaysError(stage, resp) {
    let body = resp && resp.body;
    if (typeof body === 'string') {
      try { body = JSON.parse(body); } catch (_) {}
    }
    const msg =
      (body && typeof body === 'object' && (body.message || body.error)) ||
      (typeof body === 'string' && body.trim().slice(0, 180)) ||
      `${stage} HTTP ${(resp && resp.status) || 0}`;
    return new Error(String(msg));
  }

  function readCurrentAccountId(mods) {
    try {
      const u = mods && mods.UserStore && typeof mods.UserStore.getCurrentUser === 'function' ? mods.UserStore.getCurrentUser() : null;
      return u && typeof u.id === 'string' ? u.id : null;
    } catch (_) {
      return null;
    }
  }

  async function apiDeleteOAuthToken(api, tokenId) {
    if (typeof api.del === 'function') {
      return api.del({ url: `/oauth2/tokens/${tokenId}` });
    }
    if (typeof api.delete === 'function') {
      return api.delete({ url: `/oauth2/tokens/${tokenId}` });
    }
    throw new Error('Không tìm thấy api.del để thu hồi OAuth grant');
  }

  async function executeAchievementInActivityQuest(questId) {
    const mods = discoverModules();
    if (!mods || state.activeTasks.has(questId)) return;
    const quest = parseQuest(mods.QuestsStore.getQuest(questId));
    if (!quest || quest.completed || quest.expired) return;

    if (!isProActive()) {
      state.skippedQuests.set(quest.id, 'Tính năng Pro: nâng cấp Pro để tự động hoàn thành Mốc Activity');
      state.statusText = '👑 Mốc Activity tự động chỉ dành cho phiên bản Pro';
      renderUI();
      return;
    }

    if (!state.achievementBypass) {
      state.skippedQuests.set(quest.id, 'Đang tắt tự động Mốc Activity (OAuth)');
      return;
    }

    const appId = String(quest.appId || '');
    if (!/^\d+$/.test(appId)) {
      state.skippedQuests.set(quest.id, 'Thiếu application ID hợp lệ cho Activity');
      return;
    }

    const accountId = readCurrentAccountId(mods);
    if (!accountId) {
      state.skippedQuests.set(quest.id, 'Chưa xác định được tài khoản Discord hiện tại');
      return;
    }

    let cancelled = false;
    const isCancelled = () => cancelled || state.disposed || state.queueAbort;
    const taskRecord = {
      token: Symbol(quest.id),
      type: 'achievement',
      progress: quest.progress || 0,
      target: quest.target,
      lastAdvanceAt: Date.now(),
      cancel: () => { cancelled = true; },
    };
    state.activeTasks.set(quest.id, taskRecord);
    renderUI();

    let preGrantIds = null;
    let authorizationStarted = false;
    try {
      await ensureEnrolled(quest, isCancelled);
      if (isCancelled()) return;

      // 1. Snapshot existing OAuth grants so cleanup revokes ONLY what we create
      state.statusText = `🔐 Kiểm tra quyền OAuth: ${quest.questName}...`;
      renderUI();
      if (readCurrentAccountId(mods) !== accountId) throw new Error('Tài khoản Discord đã đổi trước khi snapshot OAuth');
      const before = await callWithRetry('oauth2/tokens', () => mods.api.get({ url: '/oauth2/tokens' }), { isCancelled, maxRetries: 3 });
      if (readCurrentAccountId(mods) !== accountId) throw new Error('Tài khoản Discord đã đổi sau khi snapshot OAuth');
      preGrantIds = new Set(
        ((before && before.body) || [])
          .filter((tk) => tk && tk.application && String(tk.application.id) === appId)
          .map((tk) => String(tk.id))
      );

      // 2. Authorize Activity app (OAuth2 code flow)
      state.statusText = `🕹️ Cấp quyền tạm Activity: ${quest.questName}...`;
      renderUI();
      if (readCurrentAccountId(mods) !== accountId) throw new Error('Tài khoản Discord đã đổi trước khi authorize');
      authorizationStarted = true;
      const authRes = await mods.api.post({
        url: '/oauth2/authorize',
        query: {
          response_type: 'code',
          client_id: appId,
          scope: 'identify applications.commands applications.entitlements',
        },
        body: {
          permissions: '0',
          authorize: true,
          integration_type: 1,
          location_context: { guild_id: '10000', channel_id: '10000', channel_type: 10000 },
        },
      });
      if (isCancelled()) return;
      const loc = authRes && authRes.body && authRes.body.location;
      if (!loc) throw new Error('Không nhận được location từ /oauth2/authorize');
      const authCode = new URL(loc).searchParams.get('code');
      if (!authCode) throw new Error('Không có auth code trong phản hồi OAuth');

      // 3. Mint proxy ticket
      const ticketRes = await mods.api.post({ url: `/applications/${appId}/proxy-tickets`, body: {} });
      if (isCancelled()) return;
      const proxyTicket = ticketRes && ticketRes.body && ticketRes.body.ticket;
      if (!proxyTicket) throw new Error('Không lấy được proxy-ticket');

      const referrer = `https://${appId}.discordsays.com/?instance_id=example-cl-instance&platform=desktop&discord_proxy_ticket=${encodeURIComponent(proxyTicket)}`;

      // 4. Exchange authCode at Activity Cloud Framework (/.proxy/acf/authorize)
      state.statusText = `⚡ Gửi mốc Activity: ${quest.questName}...`;
      renderUI();
      const dsAuthRes = await callDiscordSaysEndpoint('/acf/authorize', {
        appId,
        questId: quest.id,
        authCode,
        referrer,
      });
      if (!dsAuthRes || !dsAuthRes.ok) {
        throw parseDiscordSaysError('discordsays authorize', dsAuthRes);
      }
      let dsToken = '';
      try {
        dsToken = (JSON.parse(dsAuthRes.body) || {}).token || '';
      } catch (_) {
        throw new Error('Activity trả về phản hồi không phải JSON');
      }
      if (!dsToken) throw new Error('Thiếu X-Auth-Token từ discordsays');

      // 5. Submit quest progress milestone (/.proxy/acf/quest/progress)
      const progRes = await callDiscordSaysEndpoint('/acf/quest/progress', {
        appId,
        questId: quest.id,
        token: dsToken,
        target: quest.target,
        referrer,
      });
      if (!progRes || !progRes.ok) {
        throw parseDiscordSaysError('discordsays progress', progRes);
      }

      taskRecord.progress = quest.target;
      taskRecord.lastAdvanceAt = Date.now();
      const rawQuest = mods.QuestsStore.getQuest(quest.id);
      if (rawQuest) {
        const curUs = rawQuest.userStatus || rawQuest.user_status || {};
        safePatchQuestUserStatus(rawQuest, {
          completedAt: curUs.completedAt || curUs.completed_at || new Date().toISOString(),
          progress: {
            ...(curUs.progress || {}),
            [quest.taskKey]: { value: quest.target },
          },
        });
      }
      await refreshAllData(true);
      state.statusText = `✅ Hoàn thành Mốc Activity: ${quest.questName}`;
    } catch (err) {
      if (!isCancelled()) {
        const code = err && ((err.body && err.body.code) || err.code);
        const msg =
          code === 50165
            ? 'Activity bị giới hạn tuổi hoặc đã gỡ'
            : String((err && err.message) || err || 'Lỗi Mốc Activity').includes('Failed to fetch')
              ? 'Cần khởi động lại Discord để bật relay Mốc Activity'
              : String((err && err.message) || err);
        state.skippedQuests.set(quest.id, msg);
        state.statusText = `⏭️ Bỏ qua ${quest.questName}: ${msg}`;
      }
    } finally {
      // 6. Guaranteed compensating OAuth grant cleanup (account-scoped)
      if (preGrantIds && authorizationStarted && readCurrentAccountId(mods) === accountId) {
        try {
          const after = await mods.api.get({ url: '/oauth2/tokens' });
          if (readCurrentAccountId(mods) === accountId) {
            const created = ((after && after.body) || []).filter(
              (tk) => tk && tk.application && String(tk.application.id) === appId && !preGrantIds.has(String(tk.id))
            );
            for (const tk of created) {
              if (readCurrentAccountId(mods) !== accountId) break;
              await apiDeleteOAuthToken(mods.api, String(tk.id)).catch(() => {});
            }
          }
        } catch (_) {}
      }
      if (state.activeTasks.get(quest.id) === taskRecord) {
        state.activeTasks.delete(quest.id);
      }
      syncQuestsFromStore();
    }
  }

  function pumpActivityLane() {
    while (!state.disposed && !state.queueAbort && state.activityWorkers < TIMINGS.maxActivityConcurrency && state.activityQueue.length > 0) {
      const qid = state.activityQueue.shift();
      if (!qid || state.activeTasks.has(qid)) continue;
      state.activityWorkers++;
      syncQuestsFromStore();
      (async () => {
        try {
          const mods = discoverModules();
          const raw = mods && mods.QuestsStore ? mods.QuestsStore.getQuest(qid) : null;
          const pq = raw ? parseQuest(raw) : state.quests.find((x) => x.id === qid);
          if (pq && pq.taskKey === 'ACHIEVEMENT_IN_ACTIVITY') {
            await executeAchievementInActivityQuest(qid);
          } else {
            await executePlayActivityQuest(qid);
          }
        } catch (err) {
          state.statusText = `⚠️ Activity lỗi nhẹ (${qid}): ${String(err && err.message ? err.message : err)}`;
        } finally {
          state.activityWorkers = Math.max(0, state.activityWorkers - 1);
          renderUI();
          if (!state.disposed && !state.queueAbort) pumpActivityLane();
          notifyIdleIfDrained();
        }
      })();
    }
  }

  function pumpGameLane() {
    while (!state.disposed && !state.queueAbort && state.gameWorkers < state.gameConcurrency && state.gameQueue.length > 0) {
      const qid = state.gameQueue.shift();
      if (!qid || state.activeTasks.has(qid)) continue;
      state.gameWorkers++;
      syncQuestsFromStore();
      (async () => {
        try {
          await executeDesktopGameOrStreamQuest(qid);
        } catch (err) {
          state.statusText = `⚠️ Game Quest lỗi nhẹ (${qid}): ${String(err && err.message ? err.message : err)}`;
        } finally {
          state.gameWorkers = Math.max(0, state.gameWorkers - 1);
          renderUI();
          if (!state.disposed && !state.queueAbort) pumpGameLane();
          notifyIdleIfDrained();
        }
      })();
    }
  }

  function pumpAllLanes() {
    pumpVideoLane();
    pumpActivityLane();
    pumpGameLane();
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
      const lim = getFreeDailyLimit();
      state.statusText = `👑 Đã đạt giới hạn ${lim} nhiệm vụ/ngày (Free) — nâng cấp Pro để không giới hạn`;
      renderUI();
      return false;
    }

    state.queueAbort = false;
    if (pq.taskKey === 'WATCH_VIDEO' || pq.taskKey === 'WATCH_VIDEO_ON_MOBILE') {
      state.videoQueue.push(id);
      pumpVideoLane();
    } else if (pq.taskKey === 'PLAY_ACTIVITY' || pq.taskKey === 'ACHIEVEMENT_IN_ACTIVITY') {
      state.activityQueue.push(id);
      pumpActivityLane();
    } else {
      // Prioritize PLAY_ON_DESKTOP ahead of STREAM_ON_DESKTOP inside gameQueue so guaranteed quests finish first
      if (pq.taskKey === 'PLAY_ON_DESKTOP') {
        const firstStreamIdx = state.gameQueue.findIndex((gid) => {
          const gq = state.quests.find((x) => x.id === gid);
          return gq && gq.taskKey === 'STREAM_ON_DESKTOP';
        });
        if (firstStreamIdx !== -1) state.gameQueue.splice(firstStreamIdx, 0, id);
        else state.gameQueue.push(id);
      } else {
        state.gameQueue.push(id);
      }
      pumpGameLane();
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
    try { sessionStorage.setItem(CONTINUOUS_KEY, '1'); } catch (_) {}
    const sweepEpoch = state.stopEpoch;
    const sweepAborted = () => state.disposed || state.queueAbort || sweepEpoch !== state.stopEpoch;
    renderUI();

    try {
      const maxPasses = 3;
      for (let pass = 1; pass <= maxPasses && !sweepAborted(); pass++) {
        await refreshAllData(true);
        if (sweepAborted()) break;

        const candidates = state.quests.filter(
          (q) => !q.completed && !q.expired && q.supported && !state.skippedQuests.has(q.id)
        );
        if (candidates.length === 0 && state.activeTasks.size === 0) {
          break;
        }

        let added = 0;
        for (const q of candidates) {
          if (enqueueQuestById(q.id, false)) added++;
        }

        if (added > 0) {
          state.statusText = `⚡ Chạy liên tục (Đợt ${pass}): đang xử lý ${state.activeTasks.size + state.videoQueue.length + state.activityQueue.length + state.gameQueue.length} Quest...`;
          renderUI();
        }

        // Wait until all 3 lanes drain before checking for newly unlocked/remaining quests
        while (!sweepAborted()) {
          const remainingWork =
            state.videoWorkers +
            state.activityWorkers +
            state.gameWorkers +
            state.videoQueue.length +
            state.activityQueue.length +
            state.gameQueue.length +
            state.activeTasks.size;
          if (remainingWork === 0) break;
          await bgClock.sleep(Math.min(1000, TIMINGS.sweepDelayMs), sweepAborted);
        }

        if (sweepAborted()) break;
        await bgClock.sleep(TIMINGS.sweepDelayMs, sweepAborted);
      }

      if (!sweepAborted()) {
        await refreshAllData(true);
        const skippedCount = state.skippedQuests.size;
        state.statusText = skippedCount > 0
          ? `🎉 Đã chạy xong chuỗi Quest! (${skippedCount} Quest cần thao tác thủ công)`
          : '🎉 Đã hoàn thành liên tục toàn bộ Quest khả dụng!';
      }
    } finally {
      state.sweepRunning = false;
      state.continuousMode = false;
      try { sessionStorage.removeItem(CONTINUOUS_KEY); } catch (_) {}
      renderUI();
      notifyIdleIfDrained();
    }
  }

  async function stopAllActive() {
    state.stopEpoch++;
    state.queueAbort = true;
    state.continuousMode = false;
    try { sessionStorage.removeItem(CONTINUOUS_KEY); } catch (_) {}
    state.videoQueue = [];
    state.activityQueue = [];
    state.gameQueue = [];
    for (const t of state.activeTasks.values()) {
      try { t.cancel(); } catch (_) {}
    }
    await removeAllSpoofs();
    const drainDeadline = Date.now() + 4000;
    while (state.activeTasks.size > 0 && Date.now() < drainDeadline) {
      bgClock.wakeCancelled();
      await new Promise((r) => setTimeout(r, 25));
    }
    state.queueAbort = false;
    state.statusText = '⏹ Đã dừng toàn bộ hàng chờ và khôi phục trạng thái sạch';
    syncQuestsFromStore();
    notifyIdleIfDrained();
  }

  function setGameConcurrency(nextConc) {
    const val = nextConc === 2 ? 2 : 1;
    state.gameConcurrency = val;
    try { localStorage.setItem(GAME_CONC_KEY, String(val)); } catch (_) {}
    pumpGameLane();
    renderUI();
  }

  function openDiscordQuestHome() {
    try {
      window.history.pushState({}, '', '/quest-home');
      window.dispatchEvent(new PopStateEvent('popstate'));
    } catch (_) {
      location.hash = '';
    }
    state.panelOpen = false;
    renderUI();
  }

  function configureAutoPilot(enabled) {
    state.autoPilot = Boolean(enabled);
    try { localStorage.setItem(AUTOPILOT_KEY, state.autoPilot ? '1' : '0'); } catch (_) {}
    if (state.autoPilotTimer) {
      clearInterval(state.autoPilotTimer);
      state.autoPilotTimer = null;
    }
    if (state.autoPilot) {
      state.autoPilotTimer = setInterval(async () => {
        if (state.disposed || isEngineBusy()) return;
        await refreshAllData(true);
        const todo = state.quests.filter((q) => !q.completed && !q.expired && q.supported);
        if (todo.length > 0) runAllPendingQuests();
      }, 10 * 60 * 1000);
    }
    renderUI();
  }

  // ==================== FOCUS-SAFE & SCROLL-SAFE UI RENDERER ====================
  function fmtSec(s) {
    const n = Math.max(0, Math.floor(Number(s) || 0));
    const m = Math.floor(n / 60);
    const sec = n % 60;
    return `${m}:${sec < 10 ? '0' : ''}${sec}`;
  }

  function fmtProgressLabel(q) {
    const pct = Math.min(100, Math.round((q.progress / q.target) * 100));
    if (q.taskKey === 'ACHIEVEMENT_IN_ACTIVITY' || q.taskKey === 'ACHIEVEMENT_IN_GAME') {
      return `${Math.floor(q.progress)} / ${q.target} mốc (${pct}%)`;
    }
    return `${fmtSec(q.progress)} / ${fmtSec(q.target)} (${pct}%)`;
  }

  function taskBadgeLabel(taskKey) {
    switch (taskKey) {
      case 'WATCH_VIDEO':
      case 'WATCH_VIDEO_ON_MOBILE':
        return '📺 Video';
      case 'PLAY_ON_DESKTOP':
        return '🎮 Chơi Game';
      case 'STREAM_ON_DESKTOP':
        return '📡 Stream';
      case 'PLAY_ACTIVITY':
        return '☁️ Cloud Activity';
      case 'ACHIEVEMENT_IN_ACTIVITY':
      case 'ACHIEVEMENT_IN_GAME':
        return '🕹️ Mốc Activity';
      default:
        return taskKey;
    }
  }

  function ensureStyles() {
    let st = document.getElementById(STYLE_ID);
    if (!st) {
      st = document.createElement('style');
      st.id = STYLE_ID;
      (document.head || document.documentElement).appendChild(st);
    }
    const css = `
      #${DOCK_ID}{position:fixed;right:16px;bottom:118px;z-index:2147483200;font-family:'gg sans','Segoe UI',system-ui,sans-serif;color:#f2f3f5;user-select:none}
      #${PILL_ID}{display:inline-flex;align-items:center;gap:7px;padding:7px 13px;border-radius:999px;border:1px solid rgba(129,140,248,.42);background:rgba(17,19,28,.88);backdrop-filter:blur(14px);color:#f8fafc;font-size:12.5px;font-weight:700;cursor:pointer;box-shadow:0 8px 24px rgba(0,0,0,.45);transition:transform .14s ease,border-color .14s ease,background .14s ease}
      #${PILL_ID}:hover{transform:translateY(-1px);border-color:#818cf8;background:rgba(30,34,52,.95)}
      #${PILL_ID} .q-dot{width:8px;height:8px;border-radius:50%;background:#4ade80;box-shadow:0 0 8px #4ade80}
      #${PILL_ID} .q-dot.busy{background:#38bdf8;box-shadow:0 0 10px #38bdf8;animation:agyQPulse 1.1s infinite alternate}
      #${PILL_ID} .q-badge{background:linear-gradient(135deg,#5865f2,#7c3aed);color:#fff;font-size:10.5px;font-weight:800;padding:1px 6px;border-radius:999px}
      #${PILL_ID} .q-badge.claim{background:linear-gradient(135deg,#f59e0b,#ec4899)}
      #${PANEL_ID}{position:absolute;right:0;bottom:44px;width:426px;max-height:78vh;display:none;flex-direction:column;border-radius:14px;border:1px solid rgba(148,163,184,.22);background:rgba(15,17,26,.96);backdrop-filter:blur(20px);box-shadow:0 20px 50px rgba(0,0,0,.68);overflow:hidden}
      #${PANEL_ID}.open{display:flex}
      .agy-qh-hd{display:flex;align-items:center;justify-content:space-between;padding:12px 14px;border-bottom:1px solid rgba(255,255,255,.08);background:linear-gradient(90deg,rgba(88,101,242,.18),rgba(56,189,248,.08))}
      .agy-qh-title{display:flex;align-items:center;gap:8px;font-size:14px;font-weight:800;color:#fff}
      .agy-qh-orbs{font-size:11.5px;font-weight:700;padding:3px 9px;border-radius:999px;background:rgba(168,85,247,.2);border:1px solid rgba(192,132,252,.38);color:#e9d5ff}
      .agy-qh-bar{display:flex;gap:6px;padding:9px 12px;border-bottom:1px solid rgba(255,255,255,.06);align-items:center;flex-wrap:wrap}
      .agy-qh-btn{border:1px solid rgba(255,255,255,.14);background:rgba(255,255,255,.06);color:#e2e8f0;font:inherit;font-size:11.5px;font-weight:700;padding:5px 9px;border-radius:8px;cursor:pointer;transition:background .14s,border-color .14s}
      .agy-qh-btn:hover{background:rgba(255,255,255,.14);border-color:rgba(255,255,255,.28)}
      .agy-qh-btn.primary{background:linear-gradient(135deg,#5865f2,#6366f1);border-color:#818cf8;color:#fff}
      .agy-qh-btn.primary:hover{filter:brightness(1.1)}
      .agy-qh-btn.queued{background:rgba(16,185,129,.16);border-color:rgba(52,211,153,.4);color:#a7f3d0}
      .agy-qh-btn.danger{background:rgba(239,68,68,.18);border-color:rgba(248,113,113,.4);color:#fecaca}
      .agy-qh-btn.claim{background:linear-gradient(135deg,#059669,#10b981);border-color:#34d399;color:#fff}
      .agy-qh-tabs{display:flex;gap:4px;padding:7px 12px;border-bottom:1px solid rgba(255,255,255,.06)}
      .agy-qh-tab{flex:1;text-align:center;padding:5px 4px;border-radius:7px;font-size:11.5px;font-weight:700;color:#94a3b8;cursor:pointer;background:transparent;border:none}
      .agy-qh-tab.active{background:rgba(88,101,242,.24);color:#fff}
      .agy-qh-list{flex:1;overflow-y:auto;padding:10px 12px;display:flex;flex-direction:column;gap:8px;max-height:48vh}
      .agy-qh-card{padding:10px 11px;border-radius:10px;border:1px solid rgba(255,255,255,.08);background:rgba(255,255,255,.035);display:flex;flex-direction:column;gap:6px}
      .agy-qh-card.running{border-color:#38bdf8;background:rgba(56,189,248,.09)}
      .agy-qh-card.queued{border-color:rgba(52,211,153,.45);background:rgba(16,185,129,.06)}
      .agy-qh-row{display:flex;justify-content:space-between;align-items:center;gap:8px}
      .agy-qh-qname{font-size:12.5px;font-weight:700;color:#f8fafc;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .agy-qh-sub{font-size:11px;color:#94a3b8;display:flex;gap:6px;align-items:center;flex-wrap:wrap}
      .agy-qh-tag{padding:1px 6px;border-radius:5px;background:rgba(148,163,184,.16);color:#cbd5e1;font-size:10.5px;font-weight:600}
      .agy-qh-tag.reward{background:rgba(168,85,247,.2);color:#e9d5ff}
      .agy-qh-tag.warn{background:rgba(245,158,11,.18);color:#fde68a}
      .agy-qh-prog{height:5px;border-radius:999px;background:rgba(255,255,255,.1);overflow:hidden}
      .agy-qh-prog > i{display:block;height:100%;background:linear-gradient(90deg,#5865f2,#38bdf8);transition:width .3s ease}
      .agy-qh-ft{padding:8px 12px;border-top:1px solid rgba(255,255,255,.07);font-size:11px;color:#94a3b8;display:flex;justify-content:space-between;align-items:center;gap:8px;background:rgba(0,0,0,.22)}
      .agy-qh-inp{width:100%;padding:7px 10px;border-radius:8px;border:1px solid rgba(255,255,255,.16);background:rgba(0,0,0,.35);color:#fff;font:inherit;font-size:12px;outline:none;box-sizing:border-box}
      .agy-qh-inp:focus{border-color:#818cf8}
      @keyframes agyQPulse{from{opacity:.45;transform:scale(.9)}to{opacity:1;transform:scale(1.15)}}
    `;
    if (st.textContent !== css) st.textContent = css;
  }

  function ensureShell() {
    ensureStyles();
    if (!document.body) return null;
    let dock = document.getElementById(DOCK_ID);
    if (!dock) {
      dock = document.createElement('div');
      dock.id = DOCK_ID;
      document.body.appendChild(dock);
    }
    if (!dock.dataset || dock.dataset.qhubVer !== '131') {
      if (dock.dataset) dock.dataset.qhubVer = '131';
      dock.textContent = '';

      const panel = document.createElement('div');
      panel.id = PANEL_ID;

      const pill = document.createElement('button');
      pill.id = PILL_ID;
      pill.type = 'button';
      pill.title = 'Mở Quest Helper ngay trong Discord (Ctrl+Shift+Q)';
      pill.addEventListener('click', () => {
        state.panelOpen = !state.panelOpen;
        state.lastRenderSig = '';
        if (state.panelOpen) {
          syncQuestsFromStore();
          if (state.orbsBalance === null) refreshAllData(true);
        }
        renderUI();
      });

      dock.append(panel, pill);
      state.lastRenderSig = '';
    }
    return dock;
  }

  function buildStructuralSignature(todoList, claimList, doneList, isBusy, totalQueued) {
    const manualSpoofs = [...state.spoof.games.values()]
      .filter((e) => !e.questId)
      .map((e) => e.appId)
      .join(',');
    const rows = state.quests
      .map((q) => `${q.id}:${q.running ? 'R' : q.queued ? 'Q' + q.queueIndex : q.completed ? (q.claimed ? 'D' : 'C') : 'T'}:${q.skipReason}`)
      .join('|');
    return [
      state.panelOpen ? '1' : '0',
      state.activeTab,
      state.loading ? '1' : '0',
      state.sweepRunning ? '1' : '0',
      isBusy ? '1' : '0',
      state.autoPilot ? '1' : '0',
      state.gameConcurrency,
      state.orbsBalance ?? 'null',
      todoList.length,
      claimList.length,
      doneList.length,
      totalQueued,
      manualSpoofs,
      rows,
    ].join('#');
  }

  function updatePillDOM(pill, todoList, claimList, isBusy, totalQueued) {
    pill.textContent = '';
    const dot = document.createElement('span');
    dot.className = 'q-dot' + (isBusy ? ' busy' : '');
    const lbl = document.createElement('span');
    const activeCount = state.activeTasks.size || (state.spoof.games.size > 0 ? state.spoof.games.size : 0);
    lbl.textContent = isBusy
      ? `⚡ Đang chạy ${activeCount}${totalQueued > 0 ? ` (+${totalQueued} chờ)` : ''}`
      : '🎯 Quest Helper';
    pill.append(dot, lbl);

    if (claimList.length > 0) {
      const b = document.createElement('span');
      b.className = 'q-badge claim';
      b.textContent = `🎁 ${claimList.length}`;
      pill.appendChild(b);
    } else if (todoList.length > 0) {
      const b = document.createElement('span');
      b.className = 'q-badge';
      b.textContent = String(todoList.length);
      pill.appendChild(b);
    }
  }

  function updateDynamicProgressInPlace(panel) {
    const stEl = panel.querySelector('.agy-qh-status-txt');
    if (stEl) stEl.textContent = state.statusText;
    for (const q of state.quests) {
      const card = panel.querySelector(`[data-quest-id="${q.id}"]`);
      if (!card) continue;
      const pct = Math.min(100, Math.round((q.progress / q.target) * 100));
      const timeEl = card.querySelector('.agy-qh-time');
      if (timeEl) timeEl.textContent = fmtProgressLabel(q);
      const fillEl = card.querySelector('.agy-qh-prog-fill');
      if (fillEl) fillEl.style.width = `${pct}%`;
    }
  }

  function renderUI() {
    if (state.disposed) return;
    const dock = ensureShell();
    if (!dock) return;
    const pill = document.getElementById(PILL_ID);
    const panel = document.getElementById(PANEL_ID);
    if (!pill || !panel) return;

    const todoList = state.quests.filter((q) => !q.completed && !q.expired);
    const claimList = state.quests.filter((q) => q.completed && !q.claimed);
    const doneList = state.quests.filter((q) => q.claimed);
    const totalQueued = state.videoQueue.length + state.activityQueue.length + state.gameQueue.length;
    const isBusy = isEngineBusy() || state.spoof.games.size > 0;

    updatePillDOM(pill, todoList, claimList, isBusy, totalQueued);
    panel.classList.toggle('open', state.panelOpen);
    if (!state.panelOpen) return;

    const sig = buildStructuralSignature(todoList, claimList, doneList, isBusy, totalQueued);
    const activeEl = document.activeElement;
    const simInputFocused = Boolean(activeEl && activeEl.classList && activeEl.classList.contains('agy-qh-inp'));

    if (sig === state.lastRenderSig || (simInputFocused && state.activeTab === 'sim')) {
      updateDynamicProgressInPlace(panel);
      return;
    }
    state.lastRenderSig = sig;

    const oldList = panel.querySelector('.agy-qh-list');
    const prevScrollTop = oldList ? oldList.scrollTop : 0;

    panel.textContent = '';

    // 1. Header
    const hd = document.createElement('div');
    hd.className = 'agy-qh-hd';
    const titleWrap = document.createElement('div');
    titleWrap.className = 'agy-qh-title';
    titleWrap.textContent = '🎯 Discord Quest Helper';
    if (state.orbsBalance !== null) {
      const orbs = document.createElement('span');
      orbs.className = 'agy-qh-orbs';
      orbs.textContent = `🔮 ${state.orbsBalance} Orbs`;
      titleWrap.appendChild(orbs);
    }
    const quotaTag = document.createElement('button');
    quotaTag.type = 'button';
    quotaTag.className = 'agy-qh-quota';
    if (isHwidLocked()) {
      quotaTag.style.cssText = 'cursor:pointer;font-size:10px;font-weight:800;padding:2px 7px;border-radius:999px;background:rgba(239,68,68,.3);color:#fecaca;border:1px solid #ef4444;';
      quotaTag.textContent = '🔒 KHÓA HWID';
    } else if (isProActive()) {
      quotaTag.style.cssText = 'cursor:pointer;font-size:10px;font-weight:800;padding:2px 7px;border-radius:999px;background:linear-gradient(135deg,#a78bfa,#5865f2);color:#fff;border:0;';
      quotaTag.textContent = '🔑 PRO ∞';
    } else {
      const used = getDailyQuestCount();
      const lim = getFreeDailyLimit();
      quotaTag.style.cssText = `cursor:pointer;font-size:10px;font-weight:700;padding:2px 7px;border-radius:999px;background:${used >= lim ? 'rgba(239,68,68,.24)' : 'rgba(255,255,255,.09)'};color:${used >= lim ? '#fca5a5' : '#cbd5e1'};border:1px solid rgba(255,255,255,.16);`;
      quotaTag.textContent = `🔑 ${used}/${lim} hôm nay`;
      quotaTag.title = 'Bấm để xem mã HWID hoặc nhập khóa kích hoạt Pro';
    }
    quotaTag.addEventListener('click', () => {
      state.licenseDrawerOpen = !state.licenseDrawerOpen;
      state.lastRenderSig = '';
      renderUI();
    });
    titleWrap.appendChild(quotaTag);
    const closeBtn = document.createElement('button');
    closeBtn.className = 'agy-qh-btn';
    closeBtn.textContent = '✕';
    closeBtn.addEventListener('click', () => {
      state.panelOpen = false;
      state.lastRenderSig = '';
      renderUI();
    });
    hd.append(titleWrap, closeBtn);
    panel.appendChild(hd);

    // 2. Action Toolbar
    const bar = document.createElement('div');
    bar.className = 'agy-qh-bar';

    const autoSupportedCount = todoList.filter((q) => q.supported).length;
    const btnRunAll = document.createElement('button');
    btnRunAll.className = 'agy-qh-btn primary';
    btnRunAll.textContent = state.sweepRunning
      ? `⚡ Liên tục (${state.activeTasks.size} chạy / ${totalQueued} chờ)`
      : `⚡ Chạy Liên Tục (${autoSupportedCount})`;
    btnRunAll.disabled = state.sweepRunning;
    btnRunAll.addEventListener('click', () => runAllPendingQuests());

    const btnConc = document.createElement('button');
    btnConc.className = 'agy-qh-btn';
    btnConc.title = 'Số Game Quest giả lập song song cùng lúc (1x an toàn mặc định, 2x chạy kép 2 game)';
    btnConc.textContent = `🎮 ${state.gameConcurrency}x`;
    btnConc.addEventListener('click', () => setGameConcurrency(state.gameConcurrency === 1 ? 2 : 1));

    const btnRefresh = document.createElement('button');
    btnRefresh.className = 'agy-qh-btn';
    btnRefresh.textContent = state.loading ? '...' : '🔄';
    btnRefresh.title = 'Làm mới danh sách Quest';
    btnRefresh.addEventListener('click', () => refreshAllData(false));

    bar.append(btnRunAll, btnConc, btnRefresh);

    if (isBusy) {
      const btnStop = document.createElement('button');
      btnStop.className = 'agy-qh-btn danger';
      btnStop.textContent = '⏹ Dừng hết';
      btnStop.addEventListener('click', () => stopAllActive());
      bar.appendChild(btnStop);
    }

    const achLbl = document.createElement('label');
    const proOn = isProActive();
    achLbl.title = proOn
      ? 'PRO: Tự động hoàn thành ACHIEVEMENT_IN_ACTIVITY qua OAuth2 tạm + discordsays ACF (tự thu hồi quyền ngay sau khi xong)'
      : 'Tính năng Pro: Nâng cấp Pro để tự động hoàn thành Mốc Activity (OAuth2 + discordsays ACF)';
    achLbl.style.cssText = 'display:flex;align-items:center;gap:4px;font-size:11px;color:#cbd5e1;cursor:pointer;';
    const achChk = document.createElement('input');
    achChk.type = 'checkbox';
    achChk.checked = proOn && state.achievementBypass;
    achChk.addEventListener('change', () => {
      if (!isProActive()) {
        achChk.checked = false;
        state.statusText = '👑 Tự động Mốc Activity thuộc phiên bản Pro — bấm Xem gói Pro để mở khóa';
        openSafeExternalUrl('https://ganznosuy.github.io/in-discord-quest-helper/#pro');
        renderUI();
        return;
      }
      state.achievementBypass = achChk.checked;
      try { localStorage.setItem(ACH_BYPASS_KEY, state.achievementBypass ? '1' : '0'); } catch (_) {}
      state.lastRenderSig = '';
      syncQuestsFromStore();
    });
    const achTxt = document.createElement('span');
    achTxt.textContent = 'Mốc Activity';
    const achProTag = document.createElement('span');
    achProTag.textContent = 'PRO';
    achProTag.style.cssText = 'font-size:8.5px;font-weight:800;padding:1px 4px;border-radius:4px;background:linear-gradient(135deg,#a78bfa,#5865f2);color:#fff;letter-spacing:.3px;';
    achLbl.append(achChk, achTxt, achProTag);
    bar.appendChild(achLbl);

    const autoLbl = document.createElement('label');
    autoLbl.style.cssText = 'margin-left:auto;display:flex;align-items:center;gap:5px;font-size:11px;color:#cbd5e1;cursor:pointer;';
    const autoChk = document.createElement('input');
    autoChk.type = 'checkbox';
    autoChk.checked = state.autoPilot;
    autoChk.addEventListener('change', () => configureAutoPilot(autoChk.checked));
    const autoTxt = document.createElement('span');
    autoTxt.textContent = 'Tự canh 24/7';
    autoLbl.append(autoChk, autoTxt);
    bar.appendChild(autoLbl);
    panel.appendChild(bar);

    // 2b. Account Login (Google / Discord — no manual HWID/key!) + collapsible voucher fallback
    if (state.licenseDrawerOpen && !isHwidLocked()) {
      const licBox = document.createElement('div');
      licBox.style.cssText = 'padding:9px 10px;border-bottom:1px solid rgba(255,255,255,.08);background:rgba(88,101,242,.09);display:grid;gap:7px;font-size:11px;';

      const activeAcc = state.sec.deviceAccount || state.sec.googleProfile;
      if (activeAcc) {
        const gpRow = document.createElement('div');
        gpRow.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:6px;padding:6px 8px;border-radius:8px;background:rgba(16,185,129,.12);border:1px solid rgba(16,185,129,.3);';
        const gpLeft = document.createElement('div');
        gpLeft.style.cssText = 'display:flex;align-items:center;gap:6px;min-width:0;color:#d1fae5;font-size:11px;font-weight:700;';
        if (activeAcc.picture) {
          const av = document.createElement('img');
          av.src = activeAcc.picture;
          av.referrerPolicy = 'no-referrer';
          av.style.cssText = 'width:18px;height:18px;border-radius:50%;object-fit:cover;flex-shrink:0;';
          gpLeft.appendChild(av);
        }
        const gpTxt = document.createElement('span');
        gpTxt.style.cssText = 'overflow:hidden;text-overflow:ellipsis;white-space:nowrap;';
        gpTxt.textContent = `${activeAcc.name}${activeAcc.email ? ' • ' + activeAcc.email : ''}`;
        gpLeft.appendChild(gpTxt);

        const acts = document.createElement('div');
        acts.style.cssText = 'display:flex;gap:4px;flex-shrink:0;';
        if (state.sec.hasRefreshToken) {
          const refBtn = document.createElement('button');
          refBtn.className = 'agy-qh-btn';
          refBtn.style.cssText = 'padding:2px 6px;font-size:9.5px;';
          refBtn.textContent = '↻';
          refBtn.title = 'Đồng bộ lại quyền Pro từ tài khoản';
          refBtn.addEventListener('click', () => { refreshDeviceSession().catch(() => {}); });
          acts.appendChild(refBtn);
        }
        const unBtn = document.createElement('button');
        unBtn.className = 'agy-qh-btn';
        unBtn.style.cssText = 'padding:2px 6px;font-size:9.5px;';
        unBtn.textContent = 'Đăng xuất';
        unBtn.addEventListener('click', () => { unlinkGoogleAccount().catch(() => {}); });
        acts.appendChild(unBtn);
        gpRow.append(gpLeft, acts);
        licBox.appendChild(gpRow);
      } else {
        const loginRow = document.createElement('div');
        loginRow.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:8px;';
        const statusSpan = document.createElement('span');
        statusSpan.style.cssText = 'color:#cbd5e1;';
        statusSpan.textContent = isProActive()
          ? `👑 PRO (${state.sec.plan})`
          : 'Đăng nhập để tự động kích hoạt Pro theo tài khoản (không cần nhập HWID)';
        const loginBtn = document.createElement('button');
        loginBtn.className = 'agy-qh-btn primary';
        loginBtn.style.cssText = 'padding:5px 10px;font-size:11px;white-space:nowrap;';
        loginBtn.textContent = '🔐 Đăng nhập (Google / Discord)';
        loginBtn.addEventListener('click', () => { startDeviceLoginFlow().catch(() => {}); });
        loginRow.append(statusSpan, loginBtn);
        licBox.appendChild(loginRow);
      }

      if (state.deviceLoginCode) {
        const codeBox = document.createElement('div');
        codeBox.style.cssText = 'padding:7px 10px;border-radius:8px;background:rgba(88,101,242,.2);border:1px solid rgba(167,139,250,.55);display:flex;align-items:center;justify-content:space-between;gap:8px;';
        const cTxt = document.createElement('span');
        cTxt.style.cssText = 'color:#f5f3ff;font-size:11.5px;font-weight:800;letter-spacing:0.06em;';
        cTxt.textContent = `Mã xác nhận: ${state.deviceLoginCode}`;
        const cSub = document.createElement('span');
        cSub.style.cssText = 'color:#fde68a;font-size:10px;';
        cSub.textContent = 'Đang chờ xác nhận trên trình duyệt...';
        codeBox.append(cTxt, cSub);
        licBox.appendChild(codeBox);
      }

      if (!isProActive()) {
        const manualDetails = document.createElement('details');
        manualDetails.style.cssText = 'color:#94a3b8;font-size:10.5px;';
        const sum = document.createElement('summary');
        sum.style.cssText = 'cursor:pointer;user-select:none;';
        sum.textContent = 'Nhập mã quà tặng / thông tin thiết bị (tùy chọn)';
        manualDetails.appendChild(sum);

        const inner = document.createElement('div');
        inner.style.cssText = 'display:grid;gap:6px;margin-top:6px;';
        const hwidRow = document.createElement('div');
        hwidRow.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:6px;color:#cbd5e1;font-size:10px;';
        const hwidTxt = document.createElement('span');
        hwidTxt.textContent = `HWID: ${state.sec.hwid}`;
        const copyHwidBtn = document.createElement('button');
        copyHwidBtn.className = 'agy-qh-btn';
        copyHwidBtn.style.cssText = 'padding:2px 7px;font-size:9.5px;';
        copyHwidBtn.textContent = 'Copy HWID';
        copyHwidBtn.addEventListener('click', () => {
          try { navigator.clipboard.writeText(state.sec.hwid); copyHwidBtn.textContent = 'Đã copy ✓'; } catch (_) {}
        });
        hwidRow.append(hwidTxt, copyHwidBtn);
        inner.appendChild(hwidRow);

        const inpRow = document.createElement('div');
        inpRow.style.cssText = 'display:flex;gap:6px;';
        const licInp = document.createElement('input');
        licInp.className = 'agy-qh-inp';
        licInp.placeholder = 'Dán mã quà tặng Ed25519 (IDQH1....)';
        licInp.style.cssText = 'flex:1;padding:5px 8px;font-size:11px;';
        const actBtn = document.createElement('button');
        actBtn.className = 'agy-qh-btn primary';
        actBtn.style.cssText = 'padding:5px 10px;font-size:11px;';
        actBtn.textContent = 'Kích hoạt';
        actBtn.addEventListener('click', () => {
          activateLicenseKey(licInp.value).catch(() => {});
        });
        inpRow.append(licInp, actBtn);
        inner.appendChild(inpRow);

        const warn = document.createElement('div');
        warn.style.cssText = 'font-size:10px;color:#fca5a5;';
        const rem = Math.max(0, (state.sec.maxStrikes || 5) - (state.sec.strikes || 0));
        warn.textContent = state.licenseInputMsg || `⚠ Bảo vệ chống bypass: còn ${rem}/${state.sec.maxStrikes || 5} lượt thử trước khi khóa thiết bị.`;
        inner.appendChild(warn);

        manualDetails.appendChild(inner);
        licBox.appendChild(manualDetails);
      }
      panel.appendChild(licBox);
    }

    // 3. Tabs
    const tabs = document.createElement('div');
    tabs.className = 'agy-qh-tabs';
    for (const [tKey, tName] of [
      ['todo', `Cần làm (${todoList.length})`],
      ['claim', `Nhận quà (${claimList.length})`],
      ['done', `Đã xong (${doneList.length})`],
      ['sim', '🎮 Giả lập'],
    ]) {
      const tb = document.createElement('button');
      tb.className = 'agy-qh-tab' + (state.activeTab === tKey ? ' active' : '');
      tb.textContent = tName;
      tb.addEventListener('click', () => {
        state.activeTab = tKey;
        state.lastRenderSig = '';
        renderUI();
      });
      tabs.appendChild(tb);
    }
    panel.appendChild(tabs);

    // 4. List Content
    const list = document.createElement('div');
    list.className = 'agy-qh-list';

    if (state.activeTab === 'sim') {
      const mods = discoverModules();
      const allGames = (mods && mods.DetectableGameStore && Array.isArray(mods.DetectableGameStore.games))
        ? mods.DetectableGameStore.games
        : [];

      for (const entry of state.spoof.games.values()) {
        if (entry.questId) continue;
        const activeBanner = document.createElement('div');
        activeBanner.className = 'agy-qh-card running';
        const r = document.createElement('div');
        r.className = 'agy-qh-row';
        const inf = document.createElement('div');
        inf.className = 'agy-qh-qname';
        inf.textContent = `🟢 Đang giả lập: ${entry.appName}`;
        const stopSim = document.createElement('button');
        stopSim.className = 'agy-qh-btn danger';
        stopSim.textContent = '⏹ Dừng';
        stopSim.addEventListener('click', () => removeSpoofEntry(entry.key));
        r.append(inf, stopSim);
        activeBanner.appendChild(r);
        list.appendChild(activeBanner);
      }

      const inp = document.createElement('input');
      inp.className = 'agy-qh-inp';
      inp.placeholder = `Tìm trong ${allGames.length.toLocaleString()} game Discord (có thể bật nhiều game)...`;
      inp.value = state.simSearch;
      inp.addEventListener('input', () => {
        state.simSearch = inp.value;
        renderSimResults(resultsBox, allGames);
      });
      const resultsBox = document.createElement('div');
      resultsBox.style.cssText = 'display:flex;flex-direction:column;gap:6px;';
      list.append(inp, resultsBox);
      renderSimResults(resultsBox, allGames);
    } else {
      const shown = state.activeTab === 'todo' ? todoList : state.activeTab === 'claim' ? claimList : doneList;
      if (shown.length === 0) {
        const empty = document.createElement('div');
        empty.style.cssText = 'padding:26px 12px;text-align:center;color:#94a3b8;font-size:12.5px;';
        empty.textContent = state.activeTab === 'todo'
          ? '🎉 Tuyệt vời! Không có Quest nào tồn đọng.'
          : state.activeTab === 'claim'
            ? 'Không có phần thưởng nào chưa nhận.'
            : 'Chưa có lịch sử Quest đã nhận.';
        list.appendChild(empty);
      } else {
        for (const q of shown) {
          const card = document.createElement('div');
          card.className = 'agy-qh-card' + (q.running ? ' running' : q.queued ? ' queued' : '');
          card.dataset.questId = q.id;

          const row1 = document.createElement('div');
          row1.className = 'agy-qh-row';
          const qTitle = document.createElement('div');
          qTitle.className = 'agy-qh-qname';
          qTitle.title = `${q.gameTitle} — ${q.questName}`;
          qTitle.textContent = q.questName;

          if (q.running) {
            const bStop = document.createElement('button');
            bStop.className = 'agy-qh-btn danger';
            bStop.textContent = '⏹ Dừng';
            bStop.addEventListener('click', () => stopSingleQuest(q.id));
            row1.append(qTitle, bStop);
          } else if (q.queued) {
            const bUnqueue = document.createElement('button');
            bUnqueue.className = 'agy-qh-btn queued';
            bUnqueue.textContent = `⏳ Chờ #${q.queueIndex} ✕`;
            bUnqueue.title = 'Bấm để bỏ khỏi hàng chờ';
            bUnqueue.addEventListener('click', () => dequeueQuestById(q.id));
            row1.append(qTitle, bUnqueue);
          } else if (!q.completed) {
            const bStart = document.createElement('button');
            bStart.className = 'agy-qh-btn primary';
            const hasActiveInSameLane =
              (q.taskKey === 'PLAY_ON_DESKTOP' || q.taskKey === 'STREAM_ON_DESKTOP') && state.gameWorkers >= state.gameConcurrency;
            bStart.textContent = !q.supported ? '🕹️ Mở Quest' : hasActiveInSameLane ? '➕ Xếp hàng' : '▶ Làm ngay';
            bStart.addEventListener('click', () => {
              if (q.supported) enqueueQuestById(q.id, true);
              else openDiscordQuestHome();
            });
            row1.append(qTitle, bStart);
          } else if (!q.claimed) {
            const bClaim = document.createElement('button');
            bClaim.className = 'agy-qh-btn claim';
            bClaim.textContent = '🎁 Nhận quà';
            bClaim.addEventListener('click', () => openDiscordQuestHome());
            row1.append(qTitle, bClaim);
          } else {
            const doneTag = document.createElement('span');
            doneTag.className = 'agy-qh-tag';
            doneTag.textContent = '✓ Đã nhận';
            row1.append(qTitle, doneTag);
          }

          const sub = document.createElement('div');
          sub.className = 'agy-qh-sub';
          const tBadge = document.createElement('span');
          tBadge.className = 'agy-qh-tag';
          tBadge.textContent = taskBadgeLabel(q.taskKey);
          const rBadge = document.createElement('span');
          rBadge.className = 'agy-qh-tag reward';
          rBadge.textContent = `🎁 ${q.rewardLabel}`;
          const pct = Math.min(100, Math.round((q.progress / q.target) * 100));
          const timeTxt = document.createElement('span');
          timeTxt.className = 'agy-qh-time';
          timeTxt.style.marginLeft = 'auto';
          timeTxt.textContent = fmtProgressLabel(q);
          sub.append(tBadge, rBadge, timeTxt);

          if (q.skipReason) {
            const warnTag = document.createElement('span');
            warnTag.className = 'agy-qh-tag warn';
            warnTag.textContent = `⚠️ ${q.skipReason}`;
            sub.appendChild(warnTag);
          }

          const prog = document.createElement('div');
          prog.className = 'agy-qh-prog';
          const barFill = document.createElement('i');
          barFill.className = 'agy-qh-prog-fill';
          barFill.style.width = `${pct}%`;
          prog.appendChild(barFill);

          card.append(row1, sub, prog);
          list.appendChild(card);
        }
      }
    }
    panel.appendChild(list);
    list.scrollTop = prevScrollTop;

    // 4b. Full-Panel RED HWID Lockout Overlay (permanent anti-bypass enforcement)
    if (isHwidLocked()) {
      const lk = document.createElement('div');
      lk.className = 'agy-qh-hwid-locked';
      lk.style.cssText = 'position:absolute;inset:42px 0 0 0;z-index:50;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;padding:22px;background:radial-gradient(circle at 50% 0%,rgba(239,68,68,.35),rgba(12,13,20,.98) 62%);backdrop-filter:blur(12px);border-radius:0 0 14px 14px;';
      const lkBadge = document.createElement('div');
      lkBadge.style.cssText = 'font-size:11px;font-weight:900;letter-spacing:.7px;padding:4px 12px;border-radius:999px;background:#ef4444;color:#fff;margin-bottom:10px;';
      lkBadge.textContent = '🔒 THIẾT BỊ ĐÃ BỊ KHÓA HWID';
      const lkTitle = document.createElement('div');
      lkTitle.style.cssText = 'font-size:18px;font-weight:900;color:#fecaca;margin-bottom:8px;';
      lkTitle.textContent = 'Phát hiện cố gắng Bypass / Giả mạo bản quyền';
      const lkSub = document.createElement('div');
      lkSub.style.cssText = 'font-size:12px;color:#cbd5e1;max-width:330px;line-height:1.5;margin-bottom:14px;';
      lkSub.textContent = state.sec.lockReason || 'Thiết bị này đã vượt quá giới hạn bảo mật và bị vô hiệu hóa toàn bộ tính năng Quest Helper.';
      const lkCode = document.createElement('div');
      lkCode.style.cssText = 'font-family:monospace;font-size:12.5px;font-weight:800;padding:8px 14px;border-radius:8px;background:rgba(0,0,0,.45);border:1px solid rgba(239,68,68,.5);color:#fca5a5;margin-bottom:12px;';
      lkCode.textContent = `HWID: ${state.sec.hwid}`;
      const lkCopy = document.createElement('button');
      lkCopy.className = 'agy-qh-btn';
      lkCopy.style.cssText = 'padding:7px 14px;font-size:11.5px;';
      lkCopy.textContent = 'Sao chép HWID để liên hệ hỗ trợ';
      lkCopy.addEventListener('click', () => {
        try { navigator.clipboard.writeText(state.sec.hwid); lkCopy.textContent = 'Đã sao chép HWID ✓'; } catch (_) {}
      });
      lk.append(lkBadge, lkTitle, lkSub, lkCode, lkCopy);
      panel.appendChild(lk);
    }

    // 5. BIG Full-Panel Pro Upgrade Interstitial Overlay (Free tier only, 15s mandatory wait)
    if (state.adBreak && !isProActive()) {
      const ov = document.createElement('div');
      ov.className = 'agy-qh-adbreak-overlay';
      ov.style.cssText = 'position:absolute;inset:0;z-index:40;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;padding:20px;background:radial-gradient(circle at 50% 0%,rgba(167,139,250,.32),rgba(15,17,28,.97) 58%);backdrop-filter:blur(10px);border-radius:14px;';

      const crown = document.createElement('div');
      crown.style.cssText = 'font-size:11px;font-weight:800;letter-spacing:.7px;padding:4px 12px;border-radius:999px;background:linear-gradient(135deg,#a78bfa,#5865f2);color:#fff;margin-bottom:10px;';
      crown.textContent = '👑 QUẢNG CÁO • NÂNG CẤP PRO';

      const heading = document.createElement('div');
      heading.style.cssText = 'font-size:19px;font-weight:900;color:#fff;line-height:1.25;margin-bottom:6px;';
      heading.textContent = state.adBreak.headline || 'NÂNG CẤP PRO NGAY — KHÔNG CHỜ ĐỢI';

      const sub = document.createElement('div');
      sub.style.cssText = 'font-size:12px;color:#cbd5e1;max-width:340px;line-height:1.45;margin-bottom:12px;';
      sub.textContent = state.adBreak.subtext || 'Mở khóa không giới hạn nhiệm vụ/ngày, tự động hoàn thành Mốc Activity (700 Orbs/quest) và tắt 100% quảng cáo.';

      const perks = document.createElement('div');
      perks.style.cssText = 'width:100%;max-width:330px;text-align:left;background:rgba(0,0,0,.35);border:1px solid rgba(255,255,255,.12);border-radius:10px;padding:9px 12px;margin-bottom:14px;font-size:11.5px;color:#e2e8f0;line-height:1.6;';
      perks.textContent = '✓ Không giới hạn quest/ngày (Free: 5/ngày)\n✓ Tự động Mốc Activity (700 Orbs/quest)\n✓ Tắt 100% quảng cáo & không chờ 15s';
      perks.style.whiteSpace = 'pre-line';

      const countBig = document.createElement('div');
      countBig.className = 'agy-qh-ad-count';
      countBig.style.cssText = 'font-size:44px;font-weight:900;line-height:1;color:#fde68a;margin-bottom:6px;';
      countBig.textContent = `${state.adBreak.remainingSec}s`;

      const barWrap = document.createElement('div');
      barWrap.style.cssText = 'width:100%;max-width:330px;height:8px;border-radius:999px;background:rgba(255,255,255,.12);overflow:hidden;margin-bottom:14px;';
      const barFill = document.createElement('div');
      barFill.className = 'agy-qh-ad-fill';
      const pctDone = Math.min(100, Math.round((((state.adBreak.totalSec || 15) - state.adBreak.remainingSec) / Math.max(1, state.adBreak.totalSec || 15)) * 100));
      barFill.style.cssText = `height:100%;width:${pctDone}%;border-radius:999px;background:linear-gradient(90deg,#5865f2,#a78bfa,#34d399);transition:width .4s linear;`;
      barWrap.appendChild(barFill);

      const qNote = document.createElement('div');
      qNote.style.cssText = 'font-size:11px;color:#94a3b8;margin-bottom:12px;';
      qNote.textContent = `Đang tạm dừng: ${state.adBreak.questName}`;

      const ctaPro = document.createElement('button');
      ctaPro.className = 'agy-qh-btn';
      ctaPro.style.cssText = 'width:100%;max-width:330px;padding:11px 16px;font-size:13.5px;font-weight:800;border-radius:10px;background:linear-gradient(135deg,#5865f2,#a78bfa);border:0;color:#fff;box-shadow:0 10px 28px rgba(88,101,242,.45);cursor:pointer;margin-bottom:8px;';
      ctaPro.textContent = '👑 NÂNG CẤP PRO NGAY (149.000đ TRỌN ĐỜI)';
      ctaPro.addEventListener('click', () => openSafeExternalUrl(state.adBreak && state.adBreak.url));

      const waitHint = document.createElement('div');
      waitHint.className = 'agy-qh-ad-wait';
      waitHint.style.cssText = 'font-size:11px;color:#94a3b8;';
      waitHint.textContent = `Vui lòng đợi ${state.adBreak.remainingSec} giây để tự tiếp tục...`;

      ov.append(crown, heading, sub, perks, countBig, barWrap, qNote, ctaPro, waitHint);
      panel.style.position = 'fixed';
      panel.appendChild(ov);
    }

    // 6. Sponsor / Pro strip (remote config, non-intrusive, hidden automatically for Pro tier)
    const sponsorCfg = getActiveSponsorConfig();
    if (sponsorCfg && sponsorCfg.enabled && !isProActive()) {
      const adBar = document.createElement('div');
      adBar.className = 'agy-qh-ad';
      adBar.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:8px;padding:6px 10px;border-top:1px solid rgba(255,255,255,.07);background:linear-gradient(90deg,rgba(88,101,242,.12),rgba(168,85,247,.08));font-size:11px;color:#cbd5e1;';
      const adLeft = document.createElement('div');
      adLeft.style.cssText = 'display:flex;align-items:center;gap:6px;min-width:0;overflow:hidden;';
      const adTag = document.createElement('span');
      adTag.style.cssText = 'flex-shrink:0;font-size:9.5px;font-weight:800;letter-spacing:.4px;padding:1px 5px;border-radius:4px;background:rgba(168,85,247,.28);color:#e9d5ff;border:1px solid rgba(192,132,252,.35);';
      adTag.textContent = sponsorCfg.label || 'SPONSOR';
      const adTxt = document.createElement('span');
      adTxt.style.cssText = 'overflow:hidden;text-overflow:ellipsis;white-space:nowrap;';
      adTxt.textContent = sponsorCfg.text || '';
      adLeft.append(adTag, adTxt);
      const adBtn = document.createElement('button');
      adBtn.className = 'agy-qh-btn';
      adBtn.style.cssText = 'flex-shrink:0;padding:2px 7px;font-size:10.5px;background:#5865f2;border-color:#7289da;color:#fff;';
      adBtn.textContent = sponsorCfg.cta || 'Xem ↗';
      adBtn.addEventListener('click', () => openSafeExternalUrl(sponsorCfg.url));
      adBar.append(adLeft, adBtn);
      panel.appendChild(adBar);
    }

    // 6. Footer Status
    const ft = document.createElement('div');
    ft.className = 'agy-qh-ft';
    const stSpan = document.createElement('span');
    stSpan.className = 'agy-qh-status-txt';
    stSpan.style.cssText = 'overflow:hidden;text-overflow:ellipsis;white-space:nowrap;';
    stSpan.textContent = state.statusText;
    const qhLink = document.createElement('button');
    qhLink.className = 'agy-qh-btn';
    qhLink.style.padding = '3px 8px';
    qhLink.textContent = 'Trang Quest ↗';
    qhLink.addEventListener('click', () => openDiscordQuestHome());
    ft.append(stSpan, qhLink);
    panel.appendChild(ft);
  }

  // ==================== ED25519 LICENSE, HWID LOCKOUT & SPONSOR CONFIG ====================
  const SPONSOR_URL = 'https://ganznosuy.github.io/in-discord-quest-helper/ads.json';
  const SPONSOR_CACHE_KEY = 'agy_ui_qhub_sponsor_v1';
  const HONEYPOT_STORAGE_KEY = 'agy_ui_qhub_license_v1_active';
  const SEC_FALLBACK_KEY = 'agy_ui_qhub_sec_v2';
  const PUBLIC_SPKI_B64 = 'MCowBQYDK2VwAyEAKXnseICS2jXP4JUV6RkTTwKfcC75B8tzi9Uog/KpoB0=';
  const MAX_BYPASS_STRIKES = 5;

  const DEFAULT_SPONSOR = {
    enabled: true,
    label: 'PRO',
    text: '👑 Nâng cấp Pro: Tự động Mốc Activity · Không giới hạn quest/ngày · Tắt sạch quảng cáo',
    cta: 'Nâng cấp Pro ↗',
    url: 'https://ganznosuy.github.io/in-discord-quest-helper/#pro',
    freeDailyLimit: 5,
    maxBypassStrikes: 5,
    blockedHwids: [],
    interstitial: {
      enabled: true,
      chance: 0.45,
      cooldownSec: 120,
      waitSec: 15,
      headline: 'NÂNG CẤP PRO NGAY — KHÔNG CHỜ ĐỢI',
      subtext: 'Mở khóa không giới hạn nhiệm vụ/ngày, tự động hoàn thành Mốc Activity (700 Orbs/quest) và tắt 100% quảng cáo.',
      url: 'https://ganznosuy.github.io/in-discord-quest-helper/#pro',
    },
    licenseEndpoint: '',
  };
  let sponsorLoaded = false;
  let sponsorConfig = DEFAULT_SPONSOR;
  let importedVerifyKeyPromise = null;

  function todayDateKey() {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }

  function b64ToBytes(b64) {
    const norm = String(b64 || '').replace(/-/g, '+').replace(/_/g, '/');
    const pad = norm + '='.repeat((4 - (norm.length % 4)) % 4);
    const bin = atob(pad);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  function getEd25519VerifyKey() {
    if (!importedVerifyKeyPromise) {
      importedVerifyKeyPromise = crypto.subtle.importKey(
        'spki',
        b64ToBytes(PUBLIC_SPKI_B64),
        { name: 'Ed25519' },
        false,
        ['verify']
      );
    }
    return importedVerifyKeyPromise;
  }

  async function verifyEd25519TokenRenderer(tokenStr, expectedHwid) {
    const raw = String(tokenStr || '').trim();
    if (!raw) return { valid: false, reason: 'Chưa nhập khóa bản quyền' };
    const parts = raw.split('.');
    if (parts.length !== 3 || parts[0] !== 'IDQH1') {
      return { valid: false, reason: 'Định dạng khóa không hợp lệ' };
    }
    try {
      const key = await getEd25519VerifyKey();
      const msgBytes = new TextEncoder().encode(`IDQH1.${parts[1]}`);
      const sigBytes = b64ToBytes(parts[2]);
      if (sigBytes.length !== 64) return { valid: false, reason: 'Chữ ký Ed25519 không hợp lệ' };
      const ok = await crypto.subtle.verify('Ed25519', key, sigBytes, msgBytes);
      if (!ok) return { valid: false, reason: 'Chữ ký khóa giả mạo hoặc không hợp lệ' };
      const payload = JSON.parse(new TextDecoder().decode(b64ToBytes(parts[1])));
      if (!payload || payload.v !== 1 || payload.tier !== 'PRO') {
        return { valid: false, reason: 'Nội dung khóa không hợp lệ' };
      }
      if (isDiscordNativeHost && payload.hwid === 'IDQH-0000-TEST-0000') {
        return { valid: false, reason: 'Khóa test không hợp lệ trên thiết bị thật' };
      }
      if (payload.hwid !== expectedHwid) {
        return { valid: false, reason: `Khóa thuộc mã HWID khác (${payload.hwid})` };
      }
      const nowSec = Math.floor(Date.now() / 1000);
      if (payload.exp && Number(payload.exp) > 0 && Number(payload.exp) <= nowSec) {
        return { valid: false, reason: 'Khóa Pro đã hết hạn' };
      }
      return { valid: true, plan: String(payload.plan || 'PRO'), exp: Number(payload.exp || 0) };
    } catch (_) {
      return { valid: false, reason: 'Không thể xác thực chữ ký Ed25519' };
    }
  }

  function loadFallbackSecStore() {
    let a = null, b = null;
    try { a = JSON.parse(localStorage.getItem(SEC_FALLBACK_KEY) || 'null'); } catch (_) {}
    try { b = JSON.parse(sessionStorage.getItem(SEC_FALLBACK_KEY) || 'null'); } catch (_) {}
    const strikes = Math.max(Number((a && a.strikes) || 0), Number((b && b.strikes) || 0));
    const locked = Boolean((a && a.locked) || (b && b.locked) || strikes >= MAX_BYPASS_STRIKES);
    const lockReason = (a && a.lockReason) || (b && b.lockReason) || '';
    const hwid = (a && a.hwid) || (b && b.hwid) || state.sec.hwid;
    const token = (a && a.token) || (b && b.token) || '';
    return { hwid, strikes, locked, lockReason, token };
  }

  function saveFallbackSecStore(rec) {
    const s = JSON.stringify(rec);
    try { localStorage.setItem(SEC_FALLBACK_KEY, s); } catch (_) {}
    try { sessionStorage.setItem(SEC_FALLBACK_KEY, s); } catch (_) {}
  }

  function isRemoteHwidBlocked(hwid) {
    const list = sponsorConfig && Array.isArray(sponsorConfig.blockedHwids) ? sponsorConfig.blockedHwids : [];
    const target = String(hwid || '').trim().toUpperCase();
    return Boolean(target && list.some((x) => String(x || '').trim().toUpperCase() === target));
  }

  function isHwidLocked() {
    return Boolean(state.sec.locked || isRemoteHwidBlocked(state.sec.hwid));
  }

  function isProActive() {
    checkHoneypotTamper();
    return Boolean(state.sec.pro && !isHwidLocked());
  }

  function applyRelaySecuritySnapshot(snap) {
    if (!snap || typeof snap !== 'object') return;
    if (snap.hwid) state.sec.hwid = String(snap.hwid);
    state.sec.strikes = Math.max(state.sec.strikes, Number(snap.strikes || 0));
    state.sec.maxStrikes = Number(snap.maxStrikes || MAX_BYPASS_STRIKES);
    state.sec.locked = Boolean(snap.locked || state.sec.strikes >= state.sec.maxStrikes || isRemoteHwidBlocked(state.sec.hwid));
    if (snap.lockReason) state.sec.lockReason = String(snap.lockReason);
    state.sec.pro = Boolean(snap.pro && !state.sec.locked);
    state.sec.plan = state.sec.pro ? String(snap.plan || 'PRO') : 'FREE';
    state.sec.exp = Number(snap.exp || 0);
    if (typeof snap.dailyCount === 'number') {
      state.sec.dailyCount = Math.max(state.sec.dailyCount, Math.floor(snap.dailyCount));
    }
    state.sec.googleProfile = snap.googleProfile && typeof snap.googleProfile === 'object' ? snap.googleProfile : null;
    state.sec.deviceAccount = snap.deviceAccount && typeof snap.deviceAccount === 'object' ? snap.deviceAccount : null;
    state.sec.hasRefreshToken = Boolean(snap.hasRefreshToken);
    if (state.sec.locked && isEngineBusy()) {
      stopAllActive().catch(() => {});
    }
  }

  const DEFAULT_WORKER_API = 'https://idqh-license-worker.vuongvanan1904.workers.dev';
  function getWorkerApiBase() {
    const ep = sponsorConfig && /^https:\/\//i.test(String(sponsorConfig.licenseEndpoint || ''))
      ? String(sponsorConfig.licenseEndpoint).replace(/\/+$/, '')
      : '';
    return ep || DEFAULT_WORKER_API;
  }

  let devicePollTimer = null;
  async function startDeviceLoginFlow() {
    const apiBase = getWorkerApiBase();
    const relay = getDiscordSaysRelay();
    if (devicePollTimer) { clearInterval(devicePollTimer); devicePollTimer = null; }
    state.deviceLoginCode = 'Đang tạo...';
    state.lastRenderSig = '';
    renderUI();

    try {
      const r = await fetch(`${apiBase}/device/start`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ hwid: state.sec.hwid, platform: 'pc' }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok || !d.ok || !d.deviceCode || !d.verifyUrl) {
        state.deviceLoginCode = '';
        state.statusText = `⚠️ ${d.error || 'Không khởi tạo được phiên đăng nhập.'}`;
        state.lastRenderSig = '';
        renderUI();
        return;
      }
      state.deviceLoginCode = d.userCode;
      state.lastRenderSig = '';
      renderUI();
      try { window.open(d.verifyUrl, '_blank', 'noopener'); } catch (_) {}

      let tries = 0;
      devicePollTimer = setInterval(async () => {
        tries++;
        if (tries > 120) {
          clearInterval(devicePollTimer);
          devicePollTimer = null;
          state.deviceLoginCode = '';
          state.lastRenderSig = '';
          renderUI();
          return;
        }
        try {
          const pr = await fetch(`${apiBase}/device/poll`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ deviceCode: d.deviceCode }),
          });
          if (pr.status === 410 || pr.status === 409) {
            clearInterval(devicePollTimer);
            devicePollTimer = null;
            state.deviceLoginCode = '';
            state.lastRenderSig = '';
            renderUI();
            return;
          }
          const pd = await pr.json().catch(() => ({}));
          if (pd && pd.status === 'APPROVED') {
            clearInterval(devicePollTimer);
            devicePollTimer = null;
            state.deviceLoginCode = '';
            if (relay && typeof fetch === 'function') {
              const sr = await fetch(`${relay.url}/sec/device-cert`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'X-Agy-Relay-Token': relay.token },
                body: JSON.stringify({
                  cert: pd.cert || '',
                  refreshToken: pd.refreshToken || '',
                  account: pd.account || null,
                }),
              });
              if (sr && sr.ok) applyRelaySecuritySnapshot(await sr.json());
            } else {
              state.sec.deviceAccount = pd.account || null;
            }
            state.statusText = pd.cert
              ? `✓ Đã đăng nhập ${pd.account && pd.account.name ? pd.account.name : ''} — PRO đã kích hoạt!`
              : `✓ Đã đăng nhập ${pd.account && pd.account.name ? pd.account.name : ''} (gói Free)`;
            state.lastRenderSig = '';
            syncQuestsFromStore();
            renderUI();
          }
        } catch (_) {}
      }, 3000);
    } catch (_) {
      state.deviceLoginCode = '';
      state.statusText = '⚠️ Không kết nối được máy chủ đăng nhập.';
      state.lastRenderSig = '';
      renderUI();
    }
  }

  async function refreshDeviceSession() {
    const relay = getDiscordSaysRelay();
    if (!relay || typeof fetch !== 'function' || !state.sec.hasRefreshToken) return;
    try {
      const r = await fetch(`${relay.url}/sec/device-refresh`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Agy-Relay-Token': relay.token },
        body: JSON.stringify({ apiBase: getWorkerApiBase() }),
      });
      if (r && r.ok) {
        const snap = await r.json();
        applyRelaySecuritySnapshot(snap);
        state.lastRenderSig = '';
        syncQuestsFromStore();
        renderUI();
      }
    } catch (_) {}
  }

  let googlePollTimer = null;
  async function unlinkGoogleAccount() {
    const relay = getDiscordSaysRelay();
    if (devicePollTimer) { clearInterval(devicePollTimer); devicePollTimer = null; }
    if (googlePollTimer) { clearInterval(googlePollTimer); googlePollTimer = null; }
    state.deviceLoginCode = '';
    if (relay && typeof fetch === 'function') {
      try {
        const r = await fetch(`${relay.url}/sec/device-logout`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Agy-Relay-Token': relay.token },
          body: '{}',
        });
        if (r && r.ok) {
          applyRelaySecuritySnapshot(await r.json());
        }
      } catch (_) {}
    } else {
      state.sec.googleProfile = null;
      state.sec.deviceAccount = null;
      state.sec.hasRefreshToken = false;
    }
    state.lastRenderSig = '';
    renderUI();
  }

  function recordLocalBypassStrike(weight, reason) {
    const fb = loadFallbackSecStore();
    fb.strikes = Math.max(state.sec.strikes, fb.strikes) + weight;
    if (fb.strikes >= MAX_BYPASS_STRIKES) {
      fb.locked = true;
      fb.lockReason = reason;
    }
    saveFallbackSecStore(fb);
    state.sec.strikes = fb.strikes;
    if (fb.locked) {
      state.sec.locked = true;
      state.sec.lockReason = fb.lockReason;
      state.sec.pro = false;
      if (isEngineBusy()) stopAllActive().catch(() => {});
    }
    const relay = getDiscordSaysRelay();
    if (relay && typeof fetch === 'function') {
      fetch(`${relay.url}/sec/status`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Agy-Relay-Token': relay.token },
        body: JSON.stringify({ tamperReason: reason, blockedHwids: sponsorConfig.blockedHwids || [] }),
      })
        .then((r) => (r && r.ok ? r.json() : null))
        .then((snap) => { if (snap) { applyRelaySecuritySnapshot(snap); state.lastRenderSig = ''; renderUI(); } })
        .catch(() => {});
    }
    state.lastRenderSig = '';
    syncQuestsFromStore();
  }

  function checkHoneypotTamper() {
    try {
      if (pendingTamperReason) {
        const r = pendingTamperReason;
        pendingTamperReason = '';
        recordLocalBypassStrike(2, `Phát hiện can thiệp biến runtime (${r})`);
      }
      const hp = localStorage.getItem(HONEYPOT_STORAGE_KEY);
      if (hp !== null) {
        localStorage.removeItem(HONEYPOT_STORAGE_KEY);
        if (!state.sec.pro) {
          recordLocalBypassStrike(2, 'Khóa HWID: phát hiện cố gắng giả mạo Pro trong localStorage');
        }
      }
    } catch (_) {}
  }

  async function initSecurityState() {
    const relay = getDiscordSaysRelay();
    if (relay && relay.sec) {
      applyRelaySecuritySnapshot(relay.sec);
    } else {
      const fb = loadFallbackSecStore();
      if (!fastCfg && fb.hwid === 'IDQH-LOCAL-INIT') {
        const rand = new Uint8Array(6);
        crypto.getRandomValues(rand);
        const hex = Array.from(rand).map((b) => b.toString(16).padStart(2, '0')).join('').toUpperCase();
        fb.hwid = `IDQH-${hex.slice(0, 4)}-${hex.slice(4, 8)}-${hex.slice(8, 12)}`;
        saveFallbackSecStore(fb);
      }
      state.sec.hwid = fb.hwid;
      state.sec.strikes = fb.strikes;
      state.sec.locked = fb.locked || isRemoteHwidBlocked(fb.hwid);
      state.sec.lockReason = fb.lockReason;
      if (!state.sec.locked && fb.token) {
        const check = await verifyEd25519TokenRenderer(fb.token, state.sec.hwid);
        state.sec.pro = check.valid;
        state.sec.plan = check.valid ? check.plan : 'FREE';
      }
    }
    checkHoneypotTamper();
    if (relay && typeof fetch === 'function') {
      try {
        const r = await fetch(`${relay.url}/sec/status`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Agy-Relay-Token': relay.token },
          body: JSON.stringify({ blockedHwids: sponsorConfig.blockedHwids || [] }),
        });
        if (r && r.ok) applyRelaySecuritySnapshot(await r.json());
      } catch (_) {}
      if (!fastCfg && state.sec.hasRefreshToken) {
        refreshDeviceSession().catch(() => {});
      }
    }
    state.lastRenderSig = '';
    syncQuestsFromStore();
  }

  async function activateLicenseKey(rawKey) {
    checkHoneypotTamper();
    if (isHwidLocked()) {
      state.licenseInputMsg = `🔒 ${state.sec.lockReason || 'HWID đã bị khóa'}`;
      state.lastRenderSig = '';
      renderUI();
      return { ok: false, locked: true, reason: state.sec.lockReason };
    }
    const rawKeyInput = String(rawKey || '').trim();
    let candidate = rawKeyInput;

    // Global single-use redemption: when licenseEndpoint is configured, burn key once on server
    const licEp = sponsorConfig && /^https:\/\//i.test(String(sponsorConfig.licenseEndpoint || ''))
      ? String(sponsorConfig.licenseEndpoint).replace(/\/+$/, '')
      : '';
    if (licEp && typeof fetch === 'function' && !fastCfg) {
      try {
        const rr = await fetch(`${licEp}/license/redeem`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ licenseKey: rawKeyInput, hwid: state.sec.hwid }),
        });
        const rdata = await rr.json();
        if (!rr.ok || !rdata.ok || !rdata.activatedCert) {
          recordLocalBypassStrike(1, `Khóa HWID: nhập sai hoặc tái sử dụng khóa Pro quá ${MAX_BYPASS_STRIKES} lần`);
          const rem = Math.max(0, MAX_BYPASS_STRIKES - state.sec.strikes);
          state.licenseInputMsg = `❌ ${rdata.error || 'Khóa không hợp lệ hoặc đã dùng'} (còn ${rem} lần thử)`;
          state.lastRenderSig = '';
          renderUI();
          return { ok: false, status: rr.status, reason: rdata.error, locked: isHwidLocked(), remaining: rem };
        }
        candidate = rdata.activatedCert;
      } catch (_) {
        state.licenseInputMsg = '⚠️ Không kết nối được máy chủ kích hoạt 1 lần. Vui lòng thử lại khi có mạng.';
        state.lastRenderSig = '';
        renderUI();
        return { ok: false, reason: 'network error' };
      }
    }

    const relay = getDiscordSaysRelay();
    if (relay && typeof fetch === 'function' && !fastCfg) {
      try {
        const r = await fetch(`${relay.url}/sec/activate`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Agy-Relay-Token': relay.token },
          body: JSON.stringify({ licenseKey: candidate }),
        });
        const res = await r.json();
        applyRelaySecuritySnapshot(res);
        state.licenseInputMsg = res.ok
          ? `✅ Đã kích hoạt bản quyền ${res.plan}!`
          : `❌ ${res.reason} (còn ${res.remaining ?? 0} lần thử)`;
        state.lastRenderSig = '';
        syncQuestsFromStore();
        return res;
      } catch (_) {}
    }

    const check = await verifyEd25519TokenRenderer(candidate, state.sec.hwid);
    if (!check.valid) {
      recordLocalBypassStrike(1, `Khóa HWID: nhập sai hoặc giả mạo khóa Pro quá ${MAX_BYPASS_STRIKES} lần`);
      const rem = Math.max(0, MAX_BYPASS_STRIKES - state.sec.strikes);
      state.licenseInputMsg = `❌ ${check.reason} (còn ${rem} lần thử)`;
      state.lastRenderSig = '';
      renderUI();
      return { ok: false, locked: isHwidLocked(), strikes: state.sec.strikes, remaining: rem, reason: check.reason };
    }

    const fb = loadFallbackSecStore();
    fb.token = candidate;
    fb.strikes = 0;
    saveFallbackSecStore(fb);
    state.sec.pro = true;
    state.sec.plan = check.plan;
    state.sec.exp = check.exp;
    state.sec.strikes = 0;
    state.licenseInputMsg = `✅ Đã kích hoạt bản quyền ${check.plan}!`;
    state.licenseDrawerOpen = false;
    state.lastRenderSig = '';
    syncQuestsFromStore();
    return { ok: true, pro: true, plan: check.plan, locked: false };
  }

  function getFreeDailyLimit() {
    if (fastCfg && typeof fastCfg.freeDailyLimit === 'number' && fastCfg.freeDailyLimit > 0) {
      return Math.floor(fastCfg.freeDailyLimit);
    }
    const cfgLim = sponsorConfig && Number(sponsorConfig.freeDailyLimit);
    return Number.isFinite(cfgLim) && cfgLim > 0 ? Math.floor(cfgLim) : 5;
  }

  function getDailyQuestCount() {
    let localCount = 0;
    try {
      const rec = JSON.parse(localStorage.getItem(DAILY_QUOTA_KEY) || 'null');
      if (rec && rec.date === todayDateKey() && typeof rec.count === 'number') {
        localCount = Math.max(0, Math.floor(rec.count));
      }
    } catch (_) {}
    return Math.max(localCount, Number(state.sec.dailyCount || 0));
  }

  function incrementDailyQuestCount() {
    const next = getDailyQuestCount() + 1;
    state.sec.dailyCount = next;
    try {
      localStorage.setItem(DAILY_QUOTA_KEY, JSON.stringify({ date: todayDateKey(), count: next }));
    } catch (_) {}
    const relay = getDiscordSaysRelay();
    if (relay && typeof fetch === 'function' && !fastCfg) {
      fetch(`${relay.url}/sec/quota-inc`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Agy-Relay-Token': relay.token },
        body: '{}',
      })
        .then((r) => (r && r.ok ? r.json() : null))
        .then((snap) => { if (snap) applyRelaySecuritySnapshot(snap); })
        .catch(() => {});
    }
    return next;
  }

  function canRunMoreQuestsToday() {
    if (isHwidLocked()) return false;
    if (isProActive()) return true;
    return getDailyQuestCount() + state.activeTasks.size < getFreeDailyLimit();
  }

  async function maybeRunAdBreak(questName, isCancelled) {
    if (isProActive() || isHwidLocked() || state.disposed || (isCancelled && isCancelled())) return false;
    const cfg = (sponsorConfig && sponsorConfig.interstitial) || DEFAULT_SPONSOR.interstitial;
    if (!cfg || !cfg.enabled) return false;

    const chance =
      fastCfg && typeof fastCfg.adBreakChance === 'number'
        ? fastCfg.adBreakChance
        : fastCfg
          ? 0
          : Number(cfg.chance ?? 0.45);
    if (!Number.isFinite(chance) || chance <= 0) return false;

    const cooldownMs = fastCfg && typeof fastCfg.adBreakCooldownMs === 'number'
      ? fastCfg.adBreakCooldownMs
      : Math.max(10, Number(cfg.cooldownSec ?? 120)) * 1000;
    if (Date.now() - state.lastAdBreakAt < cooldownMs) return false;
    if (Math.random() >= chance) return false;

    state.lastAdBreakAt = Date.now();
    const waitMs = fastCfg && typeof fastCfg.adBreakWaitMs === 'number'
      ? fastCfg.adBreakWaitMs
      : Math.max(15, Number(cfg.waitSec ?? 15)) * 1000;
    const totalSec = Math.max(1, Math.ceil(waitMs / 1000));
    const adUrl = /^https:\/\//i.test(String(cfg.url || ''))
      ? String(cfg.url)
      : DEFAULT_SPONSOR.interstitial.url;

    const stepMs = Math.min(1000, Math.max(10, waitMs));
    let leftMs = waitMs;
    state.adBreak = {
      questName,
      remainingSec: totalSec,
      totalSec,
      headline: cfg.headline || DEFAULT_SPONSOR.interstitial.headline,
      subtext: cfg.subtext || DEFAULT_SPONSOR.interstitial.subtext,
      url: adUrl,
    };
    state.statusText = `👑 Tạm dừng quảng cáo Pro (${totalSec}s) — Nâng cấp để không chờ`;
    state.lastRenderSig = '';
    renderUI();

    while (leftMs > 0 && !state.disposed && !(isCancelled && isCancelled()) && !isProActive()) {
      const slice = Math.min(stepMs, leftMs);
      await bgClock.sleep(slice, isCancelled);
      leftMs -= slice;
      if (state.adBreak) {
        state.adBreak.remainingSec = Math.max(0, Math.ceil(leftMs / 1000));
        state.statusText = `👑 Tạm dừng quảng cáo Pro (${state.adBreak.remainingSec}s) — Nâng cấp để không chờ`;
        const panel = document.getElementById(PANEL_ID);
        if (panel) {
          const cEl = panel.querySelector('.agy-qh-ad-count');
          const fEl = panel.querySelector('.agy-qh-ad-fill');
          const wEl = panel.querySelector('.agy-qh-ad-wait');
          if (cEl) cEl.textContent = `${state.adBreak.remainingSec}s`;
          if (fEl) {
            const pctDone = Math.min(100, Math.round(((totalSec - state.adBreak.remainingSec) / totalSec) * 100));
            fEl.style.width = `${pctDone}%`;
          }
          if (wEl) wEl.textContent = `Vui lòng đợi ${state.adBreak.remainingSec} giây để tự tiếp tục...`;
        }
      }
    }

    state.adBreak = null;
    state.lastRenderSig = '';
    renderUI();
    return true;
  }

  function openSafeExternalUrl(rawUrl) {
    const u = String(rawUrl || '');
    if (!/^https:\/\//i.test(u)) return;
    try { window.open(u, '_blank', 'noopener,noreferrer'); } catch (_) {}
  }

  function getActiveSponsorConfig() {
    if (!sponsorLoaded) {
      sponsorLoaded = true;
      try {
        const cached = JSON.parse(localStorage.getItem(SPONSOR_CACHE_KEY) || 'null');
        if (cached && cached.cfg && Date.now() - (cached.ts || 0) < 6 * 3600 * 1000) {
          sponsorConfig = { ...DEFAULT_SPONSOR, ...cached.cfg };
        }
      } catch (_) {}
      if (typeof fetch === 'function' && typeof location !== 'undefined' && /^https:/i.test(location.href || '') && !fastCfg) {
        fetch(SPONSOR_URL, { cache: 'no-store' })
          .then((r) => (r && r.ok ? r.json() : null))
          .then((cfg) => {
            if (!cfg || typeof cfg !== 'object') return;
            if (cfg.url && !/^https:\/\//i.test(String(cfg.url))) delete cfg.url;
            sponsorConfig = { ...DEFAULT_SPONSOR, ...cfg };
            try { localStorage.setItem(SPONSOR_CACHE_KEY, JSON.stringify({ ts: Date.now(), cfg: sponsorConfig })); } catch (_) {}
            if (isRemoteHwidBlocked(state.sec.hwid)) {
              state.sec.locked = true;
              state.sec.lockReason = 'HWID thiết bị này đã bị khóa trên hệ thống';
              state.sec.pro = false;
            }
            if (state.panelOpen) { state.lastRenderSig = ''; renderUI(); }
          })
          .catch(() => {});
      }
    }
    return sponsorConfig;
  }

  function renderSimResults(container, allGames) {
    container.textContent = '';
    const q = state.simSearch.trim().toLowerCase();
    const matches = [];
    for (let i = 0; i < allGames.length && matches.length < 25; i++) {
      const g = allGames[i];
      if (!g || !g.name) continue;
      if (!q || g.name.toLowerCase().includes(q)) matches.push(g);
    }
    for (const g of matches) {
      const spoofKey = `manual:${g.id}`;
      const isRunning = state.spoof.games.has(spoofKey);
      const row = document.createElement('div');
      row.className = 'agy-qh-card' + (isRunning ? ' running' : '');
      const inner = document.createElement('div');
      inner.className = 'agy-qh-row';
      const nm = document.createElement('div');
      nm.className = 'agy-qh-qname';
      nm.textContent = g.name;
      const btn = document.createElement('button');
      btn.className = isRunning ? 'agy-qh-btn danger' : 'agy-qh-btn primary';
      btn.textContent = isRunning ? '⏹ Dừng' : '▶ Chơi giả lập';
      btn.addEventListener('click', async () => {
        try {
          if (state.spoof.games.has(spoofKey)) {
            await removeSpoofEntry(spoofKey);
            state.statusText = `⏹ Đã dừng giả lập: ${g.name}`;
          } else {
            await addSpoofEntry(spoofKey, g.id, g.name, false, null);
            state.statusText = `🟢 Đang giả lập chơi: ${g.name}`;
          }
          state.lastRenderSig = '';
          renderUI();
        } catch (err) {
          state.statusText = 'Lỗi giả lập: ' + String(err && err.message ? err.message : err);
          renderUI();
        }
      });
      inner.append(nm, btn);
      row.appendChild(inner);
      container.appendChild(row);
    }
  }

  // ==================== LIFECYCLE, AUTO-RESUME & HOT UPGRADE ====================
  function onKeyDown(ev) {
    if (ev.ctrlKey && ev.shiftKey && (ev.key === 'Q' || ev.key === 'q')) {
      ev.preventDefault();
      if (typeof ev.stopImmediatePropagation === 'function') ev.stopImmediatePropagation();
      state.panelOpen = !state.panelOpen;
      state.lastRenderSig = '';
      if (state.panelOpen) syncQuestsFromStore();
      renderUI();
    }
  }

  function boot() {
    state.bootTimer = null;
    if (state.disposed) return;
    ensureShell();
    initSecurityState().catch(() => {});
    const mods = discoverModules();
    if (mods) {
      state.bootAttempts = 0;
      syncQuestsFromStore();
      refreshAllData(true).then(() => {
        if (state.disposed) return;
        if (state.autoPilot) configureAutoPilot(true);
        if (state.continuousMode || state.autoPilot) {
          const pending = state.quests.filter((q) => !q.completed && !q.expired && q.supported);
          if (pending.length > 0 && !state.sweepRunning) {
            runAllPendingQuests();
          }
        }
      });
    } else if (state.bootAttempts < 120) {
      state.bootAttempts++;
      state.bootTimer = setTimeout(boot, 1500);
    }
  }

  function dispose() {
    if (state.disposed) return;
    state.disposed = true;
    state.queueAbort = true;
    if (state.bootTimer !== null) clearTimeout(state.bootTimer);
    if (state.uiTimer !== null) clearInterval(state.uiTimer);
    if (state.autoPilotTimer !== null) clearInterval(state.autoPilotTimer);
    if (state.tombstoneTimer !== null) clearTimeout(state.tombstoneTimer);
    state.tombstoneTimer = null;
    try {
      const pid = state.spoof.pendingPidInfo;
      const mods = state.mods;
      if (pid && mods && mods.RunningGameStore && state.spoof.games.size === 0) {
        if (pid.hadOwn) mods.RunningGameStore.getGameForPID = pid.fn;
        else delete mods.RunningGameStore.getGameForPID;
        state.spoof.pendingPidInfo = null;
      }
    } catch (_) {}
    try { window.removeEventListener('keydown', onKeyDown, true); } catch (_) {}
    for (const t of state.activeTasks.values()) {
      try { t.cancel(); } catch (_) {}
    }
    state.activeTasks.clear();
    state.videoQueue = [];
    state.activityQueue = [];
    state.gameQueue = [];
    bgClock.dispose();
    void removeAllSpoofs();
    notifyIdleIfDrained();
    try { delete rootEl[GUARD_SYM]; } catch (_) {}
  }

  window.addEventListener('keydown', onKeyDown, true);

  state.uiTimer = setInterval(() => {
    if (state.disposed) return;
    if (document.body && (!document.getElementById(DOCK_ID) || !document.getElementById(STYLE_ID))) {
      state.lastRenderSig = '';
      ensureShell();
      renderUI();
    }
    if (!state.mods && /^https:\/\/(?:canary\.|ptb\.)?discord(?:app)?\.com\/(?:channels|quest-home)/i.test(location.href)) {
      if (state.bootTimer === null) boot();
    }
  }, 2500);

  Object.defineProperty(rootEl, GUARD_SYM, {
    value: {
      version: 131,
      ping: () => {
        ensureShell();
        syncQuestsFromStore();
      },
      toggle: () => {
        state.panelOpen = !state.panelOpen;
        state.lastRenderSig = '';
        if (state.panelOpen) syncQuestsFromStore();
        renderUI();
      },
      runAll: () => runAllPendingQuests(),
      enqueueQuest: (id) => enqueueQuestById(id, true),
      stopAll: () => stopAllActive(),
      waitForIdle: (timeoutMs = 0) => waitForAllLanesIdle(timeoutMs),
      activateLicense: (tokenStr) => activateLicenseKey(tokenStr),
      getSecurityState: () => ({ ...state.sec, locked: isHwidLocked(), pro: isProActive() }),
      dispose,
    },
    configurable: true,
    enumerable: false,
    writable: false,
  });

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot, { once: true });
  } else {
    boot();
  }
})();
