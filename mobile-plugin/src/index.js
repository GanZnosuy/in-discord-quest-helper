(function () {
  'use strict';

  const V = typeof vendetta !== 'undefined' ? vendetta : null;
  if (!V) return {};

  const metro = V.metro || {};
  const common = metro.common || {};
  const React = common.React || (typeof window !== 'undefined' ? window.React : null);
  const RN = common.ReactNative || {};
  const FluxDispatcher = common.FluxDispatcher || null;
  const urlMod = common.url || null;
  const uiToasts = (V.ui && V.ui.toasts) || {};
  const storage = (V.plugin && V.plugin.storage) || {};
  const logger = V.logger || console;

  const TIMINGS = {
    enrollSpacingMs: 1650,
    videoSpeedSec: 10,
    videoIntervalMs: 10000,
    videoMaxFutureSec: 10,
    activityIntervalMs: 60000,
    desktopFallbackIntervalMs: 30000,
    stallSkipMs: 150000,
    autoPilotSweepMs: 15 * 60 * 1000,
    retryBaseMs: 2000,
    maxVideoConcurrency: 3,
  };

  const VIDEO_TASKS = ['WATCH_VIDEO', 'WATCH_VIDEO_ON_MOBILE'];
  const HEARTBEAT_TASKS = ['PLAY_ACTIVITY', 'PLAY_ON_DESKTOP', 'STREAM_ON_DESKTOP'];
  const SUPPORTED_TASKS = [...VIDEO_TASKS, ...HEARTBEAT_TASKS];

  const COLORS = {
    bg: '#111218',
    card: '#1a1c26',
    cardBorder: '#2a2d3d',
    accent: '#5865f2',
    accentHover: '#4752c4',
    success: '#10b981',
    warning: '#f59e0b',
    danger: '#ef4444',
    orbsBg: 'rgba(168, 85, 247, 0.22)',
    orbsBorder: 'rgba(192, 132, 252, 0.45)',
    orbsText: '#e9d5ff',
    text: '#f2f3f5',
    sub: '#9ea5b5',
    dim: '#6d7485',
    track: '#272a38',
  };

  const runtime = {
    disposed: false,
    quests: [],
    orbsBalance: null,
    loading: false,
    statusText: 'Sẵn sàng',
    activeTasks: new Map(), // questId -> { type, progress, target, lastAdvanceAt, cancel() }
    skippedQuests: new Map(), // questId -> reason
    queueAbort: false,
    sweepRunning: false,
    videoQueue: [],
    hbQueue: [],
    videoWorkers: 0,
    hbWorkers: 0,
    listeners: new Set(),
    activeTimers: new Set(),
    autoPilotTimer: null,
    enrollChain: Promise.resolve(),
    lastEnrollAt: 0,
    unregisterCmd: null,
    cachedMods: null,
  };

  function getSetting(key, fallback) {
    try {
      return storage[key] === undefined ? fallback : storage[key];
    } catch (_) {
      return fallback;
    }
  }

  function setSetting(key, val) {
    try {
      storage[key] = val;
    } catch (_) {}
  }

  function toast(msg) {
    if (!getSetting('showToasts', true)) return;
    try {
      if (typeof uiToasts.showToast === 'function') {
        uiToasts.showToast(String(msg));
      }
    } catch (_) {}
  }

  function notify() {
    for (const fn of runtime.listeners) {
      try { fn(); } catch (_) {}
    }
  }

  function sleep(ms, isCancelled) {
    return new Promise((resolve) => {
      if (runtime.disposed || (isCancelled && isCancelled())) return resolve();
      const id = setTimeout(() => {
        runtime.activeTimers.delete(id);
        resolve();
      }, Math.max(0, ms));
      runtime.activeTimers.add(id);
    });
  }

  function clearAllTimers() {
    for (const id of runtime.activeTimers) {
      try { clearTimeout(id); } catch (_) {}
    }
    runtime.activeTimers.clear();
    if (runtime.autoPilotTimer) {
      clearInterval(runtime.autoPilotTimer);
      runtime.autoPilotTimer = null;
    }
  }

  // ==================== METRO MODULE DISCOVERY ====================
  function findSafe(fn) {
    try {
      return fn();
    } catch (_) {
      return null;
    }
  }

  function getMods() {
    if (runtime.cachedMods && runtime.cachedMods.api) return runtime.cachedMods;
    const findByProps = metro.findByProps || (() => null);
    const findByStoreName = metro.findByStoreName || (() => null);

    const api =
      findSafe(() => findByProps('getAPIBaseURL', 'get', 'post')) ||
      findSafe(() => findByProps('get', 'post', 'patch', 'del')) ||
      null;
    const QuestsStore = findSafe(() => findByStoreName('QuestsStore')) || null;
    const UserStore = findSafe(() => findByStoreName('UserStore')) || null;
    const MessageActions = findSafe(() => findByProps('sendBotMessage', 'receiveMessage')) || null;

    const mods = { api, QuestsStore, UserStore, MessageActions, FluxDispatcher };
    if (api) runtime.cachedMods = mods;
    return mods;
  }

  // ==================== RATE-SAFE API RETRY ====================
  function parseRetryAfterMs(err) {
    const body = (err && (err.body || err.data)) || null;
    if (body && typeof body.retry_after === 'number' && Number.isFinite(body.retry_after)) {
      return Math.ceil(body.retry_after * 1000) + 250;
    }
    const headers = err && err.headers;
    const hVal = headers && (headers['retry-after'] || headers['Retry-After']);
    if (hVal) {
      const sec = Number(hVal);
      if (Number.isFinite(sec) && sec > 0) return Math.ceil(sec * 1000) + 250;
    }
    return 0;
  }

  async function callWithRetry(label, fn, opts) {
    const { isCancelled = () => false, maxRetries = 5 } = opts || {};
    let attempt = 0;
    while (true) {
      if (runtime.disposed || isCancelled()) throw new Error('Cancelled');
      try {
        return await fn();
      } catch (err) {
        if (runtime.disposed || isCancelled()) throw new Error('Cancelled');
        const status = Number((err && (err.status || err.statusCode)) || 0);
        const retryable = status === 429 || status === 500 || status === 502 || status === 503 || status === 504 || status === 0;
        if (!retryable || attempt >= maxRetries) {
          throw err;
        }
        attempt++;
        const waitMs =
          parseRetryAfterMs(err) ||
          Math.min(20000, TIMINGS.retryBaseMs * Math.pow(1.6, attempt - 1) + Math.floor(Math.random() * 400));
        runtime.statusText = `Chờ thử lại ${label} (${Math.ceil(waitMs / 1000)}s)...`;
        notify();
        await sleep(waitMs, isCancelled);
      }
    }
  }

  // ==================== QUEST PARSING ====================
  function normalizeRawQuest(q) {
    if (!q || !q.id || !q.config) return null;
    const cfg = q.config || {};
    const tc = cfg.taskConfigV2 || cfg.task_config_v2 || cfg.taskConfig || cfg.task_config || {};
    const tasksObj = tc.tasks || {};
    const us = q.userStatus || q.user_status || {};

    let chosenTask = null;
    for (const tName of SUPPORTED_TASKS) {
      if (tasksObj[tName]) {
        chosenTask = { key: tName, ...tasksObj[tName] };
        break;
      }
    }
    if (!chosenTask) {
      for (const [k, v] of Object.entries(tasksObj)) {
        const tType = v && v.type;
        if (tType && SUPPORTED_TASKS.includes(tType)) {
          chosenTask = { key: k, ...v, type: tType };
          break;
        }
      }
    }
    if (!chosenTask) {
      const firstKey = Object.keys(tasksObj)[0];
      if (firstKey) chosenTask = { key: firstKey, ...tasksObj[firstKey] };
    }

    const taskKey = chosenTask ? chosenTask.type || chosenTask.key : 'UNKNOWN';
    const propKey = chosenTask ? chosenTask.key : taskKey;
    const target = Number((chosenTask && chosenTask.target) || 0);

    const enrolledIso = us.enrolledAt || us.enrolled_at || null;
    const completedIso = us.completedAt || us.completed_at || null;
    const claimedIso = us.claimedAt || us.claimed_at || null;
    const expiresIso = cfg.expiresAt || cfg.expires_at || null;

    let progress = 0;
    if (us.progress && typeof us.progress === 'object') {
      if (us.progress[propKey] && typeof us.progress[propKey].value === 'number') {
        progress = us.progress[propKey].value;
      } else if (us.progress[taskKey] && typeof us.progress[taskKey].value === 'number') {
        progress = us.progress[taskKey].value;
      } else {
        const vals = Object.values(us.progress).filter((x) => x && typeof x.value === 'number');
        if (vals.length > 0) progress = vals[0].value;
      }
    }

    const active = runtime.activeTasks.get(q.id);
    if (active && active.progress > progress) progress = active.progress;

    const enrolledAt = enrolledIso ? new Date(enrolledIso).getTime() : null;
    const completed = Boolean(completedIso) || (target > 0 && progress >= target);
    const claimed = Boolean(claimedIso);
    const expired = expiresIso ? new Date(expiresIso).getTime() < Date.now() : false;

    const msgs = cfg.messages || {};
    const app = cfg.application || {};
    const questName = msgs.questName || msgs.quest_name || app.name || `Quest ${q.id}`;
    const appName = app.name || msgs.gameTitle || msgs.game_title || '';
    const appId = app.id || null;

    const rewardsCfg = cfg.rewardsConfig || cfg.rewards_config || {};
    const firstReward = Array.isArray(rewardsCfg.rewards) ? rewardsCfg.rewards[0] : null;
    const rMsgs = (firstReward && firstReward.messages) || {};
    const orbQty = (firstReward && (firstReward.orbQuantity || firstReward.orb_quantity)) || 0;
    const rewardLabel =
      rMsgs.name ||
      rMsgs.nameWithArticle ||
      rMsgs.name_with_article ||
      (orbQty ? `${orbQty} Orbs` : 'Phần thưởng Discord');

    const supported = SUPPORTED_TASKS.includes(taskKey);
    const queued = runtime.videoQueue.includes(q.id) || runtime.hbQueue.includes(q.id);
    const skipReason = runtime.skippedQuests.get(q.id) || '';

    return {
      id: String(q.id),
      questName,
      appName,
      appId: appId ? String(appId) : null,
      taskKey,
      target: target > 0 ? target : 60,
      progress: Math.max(0, Math.min(target > 0 ? target : progress, progress)),
      enrolled: Boolean(enrolledAt),
      enrolledAt,
      completed,
      claimed,
      expired,
      rewardLabel,
      supported,
      running: Boolean(active),
      queued,
      skipReason,
    };
  }

  function mergeRawMaps(storeQuests, apiQuests) {
    const map = new Map();
    const put = (q) => {
      if (!q || !q.id) return;
      const id = String(q.id);
      const prev = map.get(id);
      if (!prev) {
        map.set(id, q);
        return;
      }
      const prevUs = prev.userStatus || prev.user_status || {};
      const nextUs = q.userStatus || q.user_status || {};
      map.set(id, {
        ...prev,
        ...q,
        config: q.config || prev.config,
        userStatus: { ...prevUs, ...nextUs },
      });
    };

    for (const q of storeQuests || []) put(q);
    for (const q of apiQuests || []) put(q);
    return Array.from(map.values());
  }

  function readStoreQuests(mods) {
    if (!mods.QuestsStore) return [];
    try {
      const m = mods.QuestsStore.quests;
      if (m && typeof m.values === 'function') return Array.from(m.values());
      if (m && typeof m === 'object') return Object.values(m);
    } catch (_) {}
    return [];
  }

  function sortQuests(list) {
    const rank = (x) => (x.running ? 0 : x.queued ? 1 : !x.completed ? 2 : !x.claimed ? 3 : 4);
    return list
      .filter((x) => x && (!x.expired || x.completed || x.claimed))
      .sort((a, b) => rank(a) - rank(b) || Number(b.supported) - Number(a.supported) || a.questName.localeCompare(b.questName));
  }

  async function refreshQuests(silent) {
    const mods = getMods();
    if (!mods.api) {
      runtime.statusText = 'Discord API chưa sẵn sàng';
      notify();
      return [];
    }
    if (runtime.loading) return runtime.quests;
    runtime.loading = true;
    if (!silent) {
      runtime.statusText = 'Đang đồng bộ danh sách Quest & Orbs...';
      notify();
    }

    try {
      const res = await callWithRetry(
        'quests/@me',
        () => mods.api.get({ url: '/quests/@me' }),
        { maxRetries: 3 }
      ).catch(() => null);

      const apiQuests = (res && res.body && Array.isArray(res.body.quests) && res.body.quests) || [];
      const storeQuests = readStoreQuests(mods);
      const merged = mergeRawMaps(storeQuests, apiQuests);
      runtime.quests = sortQuests(merged.map(normalizeRawQuest).filter(Boolean));

      try {
        const balRes = await mods.api.get({ url: '/users/@me/virtual-currency/balance' });
        if (balRes && balRes.body && typeof balRes.body.balance === 'number') {
          runtime.orbsBalance = balRes.body.balance;
        }
      } catch (_) {}

      if (!silent) {
        const todoCount = runtime.quests.filter((q) => !q.completed && !q.expired).length;
        runtime.statusText = `Đã đồng bộ: ${todoCount} nhiệm vụ cần làm`;
      }
      return runtime.quests;
    } finally {
      runtime.loading = false;
      notify();
    }
  }

  // ==================== ENROLLMENT ====================
  async function ensureEnrolled(quest, isCancelled) {
    if (quest.enrolled && quest.enrolledAt) return quest.enrolledAt;
    const mods = getMods();
    if (!mods.api) throw new Error('Discord API chưa sẵn sàng');

    let release;
    const prev = runtime.enrollChain;
    runtime.enrollChain = new Promise((r) => { release = r; });
    await prev;

    try {
      if (isCancelled()) throw new Error('Cancelled');
      const live = runtime.quests.find((x) => x.id === quest.id);
      if (live && live.enrolled && live.enrolledAt) return live.enrolledAt;

      const waitGap = TIMINGS.enrollSpacingMs - (Date.now() - runtime.lastEnrollAt);
      if (waitGap > 0) {
        await sleep(waitGap + Math.floor(Math.random() * 250), isCancelled);
      }
      if (isCancelled()) throw new Error('Cancelled');

      runtime.statusText = `Đang nhận nhiệm vụ: ${quest.questName}...`;
      notify();

      const postRes = await callWithRetry(
        'enroll',
        () =>
          mods.api.post({
            url: `/quests/${quest.id}/enroll`,
            body: { location: 11, is_targeted: false, metadata_raw: null },
          }),
        { isCancelled, maxRetries: 5 }
      );
      runtime.lastEnrollAt = Date.now();

      const iso = postRes && postRes.body && (postRes.body.enrolled_at || postRes.body.enrolledAt);
      if (iso) {
        const ts = new Date(iso).getTime();
        if (live) {
          live.enrolled = true;
          live.enrolledAt = ts;
        }
        return ts;
      }
      return Date.now();
    } finally {
      release();
    }
  }

  // ==================== TASK RUNNERS ====================
  function updateQuestProgressLocal(questId, val, completed) {
    const q = runtime.quests.find((x) => x.id === questId);
    if (!q) return;
    if (typeof val === 'number' && val > q.progress) {
      q.progress = Math.min(q.target, val);
    }
    if (completed || q.progress >= q.target) {
      q.completed = true;
      q.progress = q.target;
    }
    notify();
  }

  async function runVideoQuest(questId) {
    const mods = getMods();
    const quest = runtime.quests.find((q) => q.id === questId);
    if (!mods.api || !quest || quest.completed || quest.expired || runtime.activeTasks.has(questId)) return;

    let cancelled = false;
    const isCancelled = () => cancelled || runtime.disposed || runtime.queueAbort;
    const rec = {
      type: 'video',
      progress: quest.progress || 0,
      target: quest.target,
      lastAdvanceAt: Date.now(),
      cancel: () => { cancelled = true; },
    };
    runtime.activeTasks.set(questId, rec);
    notify();

    try {
      const enrolledAt = await ensureEnrolled(quest, isCancelled);
      let done = Math.max(0, quest.progress || 0);
      const target = quest.target;
      let completed = false;

      const sendStep = async (ts) => {
        const r = await callWithRetry(
          'video-progress',
          () => mods.api.post({ url: `/quests/${questId}/video-progress`, body: { timestamp: ts } }),
          { isCancelled, maxRetries: 6 }
        );
        return Boolean(r && r.body && r.body.completed_at != null);
      };

      while (!isCancelled() && done < target) {
        await maybeMobileAdBreak(quest.questName, isCancelled);
        if (isCancelled()) break;
        const maxAllowed = Math.floor((Date.now() - enrolledAt + 250) / 1000) + TIMINGS.videoMaxFutureSec;
        const stepNeeded = Math.min(TIMINGS.videoSpeedSec, Math.max(0.25, target - done));
        const nextTs = Math.min(target, done + TIMINGS.videoSpeedSec);

        if (maxAllowed - done >= stepNeeded) {
          const jittered =
            nextTs >= target
              ? target
              : Math.min(target, Number((nextTs + Math.random() * 0.75 + 0.05).toFixed(3)));
          completed = await sendStep(jittered);
          done = nextTs;
          rec.progress = done;
          rec.lastAdvanceAt = Date.now();
          runtime.statusText = `Video: ${quest.questName} (${Math.floor(done)}/${target}s)`;
          updateQuestProgressLocal(questId, done, completed);
          if (completed || done >= target) break;
        }
        await sleep(TIMINGS.videoIntervalMs, isCancelled);
      }

      if (!isCancelled() && !completed) {
        completed = await sendStep(target).catch(() => false);
      }
      if (!isCancelled()) {
        incrementDailyCount();
        updateQuestProgressLocal(questId, target, true);
        runtime.statusText = `Hoàn thành Video: ${quest.questName}`;
        toast(`Hoàn thành: ${quest.questName}`);
        await refreshQuests(true);
      }
    } catch (err) {
      if (!isCancelled()) {
        const msg = (err && err.message) || 'Lỗi video quest';
        runtime.skippedQuests.set(questId, msg);
        runtime.statusText = `Bỏ qua ${quest.questName}: ${msg}`;
        logger.warn?.('[QuestHelper]', err);
      }
    } finally {
      if (runtime.activeTasks.get(questId) === rec) runtime.activeTasks.delete(questId);
      notify();
    }
  }

  async function runHeartbeatQuest(questId) {
    const mods = getMods();
    const quest = runtime.quests.find((q) => q.id === questId);
    if (!mods.api || !quest || quest.completed || quest.expired || runtime.activeTasks.has(questId)) return;

    const isActivity = quest.taskKey === 'PLAY_ACTIVITY';
    let cancelled = false;
    const isCancelled = () => cancelled || runtime.disposed || runtime.queueAbort;
    const rec = {
      type: isActivity ? 'activity' : 'desktop-fallback',
      progress: quest.progress || 0,
      target: quest.target,
      lastAdvanceAt: Date.now(),
      cancel: () => { cancelled = true; },
    };
    runtime.activeTasks.set(questId, rec);
    notify();

    let sessionStarted = false;
    try {
      await ensureEnrolled(quest, isCancelled);
      const startedAt = Date.now();
      const intervalMs = isActivity ? TIMINGS.activityIntervalMs : TIMINGS.desktopFallbackIntervalMs;

      while (!isCancelled()) {
        const body = quest.appId
          ? { application_id: quest.appId, terminal: false }
          : { terminal: false };

        const res = await callWithRetry(
          isActivity ? 'activity-heartbeat' : 'quest-heartbeat',
          () => mods.api.post({ url: `/quests/${questId}/heartbeat`, body }),
          { isCancelled, maxRetries: 5 }
        );
        sessionStarted = true;

        const b = (res && res.body) || {};
        let newProgress = rec.progress;
        if (b.progress && typeof b.progress === 'object') {
          const entry = b.progress[quest.taskKey] || Object.values(b.progress)[0];
          if (entry && typeof entry.value === 'number') newProgress = entry.value;
        }
        const done = Boolean(b.completed_at) || newProgress >= quest.target;
        if (newProgress > rec.progress) {
          rec.progress = newProgress;
          rec.lastAdvanceAt = Date.now();
        }

        const label = isActivity ? 'Activity' : 'Game/Stream API';
        runtime.statusText = `${label}: ${quest.questName} (${Math.floor(rec.progress)}/${quest.target}s)`;
        updateQuestProgressLocal(questId, rec.progress, done);
        if (done) break;

        const stallLimit = isActivity ? TIMINGS.stallSkipMs * 1.6 : TIMINGS.stallSkipMs;
        if (Date.now() - Math.max(startedAt, rec.lastAdvanceAt) >= stallLimit) {
          const reason = isActivity
            ? 'Activity không tăng tiến độ tự động'
            : 'Discord yêu cầu bản Desktop cho nhiệm vụ này';
          runtime.skippedQuests.set(questId, reason);
          runtime.statusText = `Bỏ qua ${quest.questName}: ${reason}`;
          break;
        }

        await sleep(intervalMs, isCancelled);
      }

      if (sessionStarted && !runtime.disposed) {
        await mods.api
          .post({ url: `/quests/${questId}/heartbeat`, body: { terminal: true } })
          .catch(() => {});
      }

      if (!isCancelled() && !runtime.skippedQuests.has(questId)) {
        incrementDailyCount();
        runtime.statusText = `Hoàn thành: ${quest.questName}`;
        toast(`Hoàn thành: ${quest.questName}`);
        await refreshQuests(true);
      }
    } catch (err) {
      if (!isCancelled()) {
        const msg =
          quest.taskKey === 'STREAM_ON_DESKTOP'
            ? 'Nhiệm vụ Stream cần bản Discord Desktop'
            : (err && err.message) || 'Lỗi heartbeat quest';
        runtime.skippedQuests.set(questId, msg);
        runtime.statusText = `Bỏ qua ${quest.questName}: ${msg}`;
      }
    } finally {
      if (runtime.activeTasks.get(questId) === rec) runtime.activeTasks.delete(questId);
      notify();
    }
  }

  // ==================== QUEUE ENGINE ====================
  function pumpQueues() {
    if (runtime.disposed || runtime.queueAbort) return;

    while (runtime.videoWorkers < TIMINGS.maxVideoConcurrency && runtime.videoQueue.length > 0) {
      const nextId = runtime.videoQueue.shift();
      runtime.videoWorkers++;
      runVideoQuest(nextId).finally(() => {
        runtime.videoWorkers = Math.max(0, runtime.videoWorkers - 1);
        pumpQueues();
        checkIdle();
      });
    }

    while (runtime.hbWorkers < 1 && runtime.hbQueue.length > 0) {
      const nextId = runtime.hbQueue.shift();
      runtime.hbWorkers++;
      runHeartbeatQuest(nextId).finally(() => {
        runtime.hbWorkers = Math.max(0, runtime.hbWorkers - 1);
        pumpQueues();
        checkIdle();
      });
    }
    notify();
  }

  function checkIdle() {
    if (
      runtime.videoWorkers === 0 &&
      runtime.hbWorkers === 0 &&
      runtime.videoQueue.length === 0 &&
      runtime.hbQueue.length === 0 &&
      runtime.activeTasks.size === 0
    ) {
      runtime.sweepRunning = false;
      notify();
    }
  }

  function todayKey() {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }

  function getFreeDailyLimit() {
    const lim = mobileSponsor && Number(mobileSponsor.freeDailyLimit);
    return Number.isFinite(lim) && lim > 0 ? Math.floor(lim) : 5;
  }

  function getDailyCount() {
    const rec = getSetting('dailyQuota', null);
    if (rec && rec.date === todayKey() && typeof rec.count === 'number') {
      return Math.max(0, Math.floor(rec.count));
    }
    return 0;
  }

  function incrementDailyCount() {
    setSetting('dailyQuota', { date: todayKey(), count: getDailyCount() + 1 });
  }

  const MAX_MOBILE_STRIKES = 5;

  function getMobileHwid() {
    let h = getSetting('deviceHwid', '');
    if (!h || !/^IDQH-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}$/.test(h)) {
      let hex = '';
      for (let i = 0; i < 12; i++) hex += Math.floor(Math.random() * 16).toString(16).toUpperCase();
      h = `IDQH-${hex.slice(0, 4)}-${hex.slice(4, 8)}-${hex.slice(8, 12)}`;
      setSetting('deviceHwid', h);
    }
    return h;
  }

  function recordMobileStrike(weight, reason) {
    const next = Math.max(0, Number(getSetting('secStrikes', 0))) + weight;
    setSetting('secStrikes', next);
    if (next >= MAX_MOBILE_STRIKES) {
      setSetting('hwidLocked', true);
      setSetting('hwidLockReason', reason);
      stopAll();
    }
    notify();
  }

  function checkMobileHoneypot() {
    if (getSetting('proActive', undefined) !== undefined) {
      try { delete storage.proActive; } catch (_) { setSetting('proActive', undefined); }
      recordMobileStrike(2, 'Khóa HWID: phát hiện can thiệp storage.proActive trái phép');
    }
  }

  function isMobileLocked() {
    const hwid = getMobileHwid();
    const list = (mobileSponsor && Array.isArray(mobileSponsor.blockedHwids) && mobileSponsor.blockedHwids) || [];
    const remoteBanned = list.some((x) => String(x || '').trim().toUpperCase() === hwid);
    return Boolean(getSetting('hwidLocked', false) || Number(getSetting('secStrikes', 0)) >= MAX_MOBILE_STRIKES || remoteBanned);
  }

  const DEFAULT_MOBILE_API = 'https://idqh-license-worker.vuongvanan1904.workers.dev';
  function getMobileApiBase() {
    const ep = mobileSponsor && /^https:\/\//i.test(String(mobileSponsor.licenseEndpoint || ''))
      ? String(mobileSponsor.licenseEndpoint).replace(/\/+$/, '')
      : '';
    return ep || DEFAULT_MOBILE_API;
  }

  function decodeMobileCertPayload(certStr) {
    try {
      const parts = String(certStr || '').trim().split('.');
      if (parts.length !== 3 || parts[0] !== 'IDQH1') return null;
      const b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
      const pad = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
      const bin = typeof atob === 'function' ? atob(pad) : Buffer.from(pad, 'base64').toString('binary');
      const obj = JSON.parse(bin);
      if (!obj || obj.v !== 1 || obj.tier !== 'PRO') return null;
      if (obj.hwid !== getMobileHwid()) return null;
      if (obj.exp && Number(obj.exp) > 0 && Number(obj.exp) <= Math.floor(Date.now() / 1000)) return null;
      return obj;
    } catch (_) {
      return null;
    }
  }

  function isMobilePro() {
    checkMobileHoneypot();
    if (isMobileLocked()) return false;
    if (runtime.verifiedPro === true) return true;
    const cert = getSetting('mobileCert', '');
    if (cert && decodeMobileCertPayload(cert)) return true;
    return false;
  }

  async function refreshMobileSession() {
    const rt = getSetting('mobileRefreshToken', '');
    if (!rt || typeof fetch !== 'function') return;
    try {
      const r = await fetch(`${getMobileApiBase()}/device/refresh`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ hwid: getMobileHwid(), refreshToken: rt }),
      });
      if (r.status === 403) {
        setSetting('mobileCert', '');
        setSetting('mobileRefreshToken', '');
        setSetting('mobileAccount', null);
        runtime.verifiedPro = false;
        notify();
        return;
      }
      const d = await r.json().catch(() => ({}));
      if (r.ok && d && d.ok) {
        setSetting('mobileCert', d.cert || '');
        if (d.account) setSetting('mobileAccount', d.account);
        runtime.verifiedPro = Boolean(d.cert && decodeMobileCertPayload(d.cert));
        notify();
      }
    } catch (_) {}
  }

  async function startMobileDeviceLogin() {
    if (typeof fetch !== 'function') return;
    if (runtime.devicePollTimer) { clearInterval(runtime.devicePollTimer); runtime.devicePollTimer = null; }
    runtime.deviceCodeDisplay = 'Đang tạo...';
    notify();
    try {
      const apiBase = getMobileApiBase();
      const r = await fetch(`${apiBase}/device/start`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ hwid: getMobileHwid(), platform: 'mobile' }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok || !d.ok || !d.deviceCode || !d.verifyUrl) {
        runtime.deviceCodeDisplay = '';
        toast(d.error || 'Không tạo được mã đăng nhập');
        notify();
        return;
      }
      runtime.deviceCodeDisplay = d.userCode;
      notify();
      openSafeUrl(d.verifyUrl);

      let tries = 0;
      runtime.devicePollTimer = setInterval(async () => {
        tries++;
        if (runtime.disposed || tries > 120) {
          clearInterval(runtime.devicePollTimer);
          runtime.devicePollTimer = null;
          runtime.deviceCodeDisplay = '';
          notify();
          return;
        }
        try {
          const pr = await fetch(`${apiBase}/device/poll`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ deviceCode: d.deviceCode }),
          });
          if (pr.status === 410 || pr.status === 409) {
            clearInterval(runtime.devicePollTimer);
            runtime.devicePollTimer = null;
            runtime.deviceCodeDisplay = '';
            notify();
            return;
          }
          const pd = await pr.json().catch(() => ({}));
          if (pd && pd.status === 'APPROVED') {
            clearInterval(runtime.devicePollTimer);
            runtime.devicePollTimer = null;
            runtime.deviceCodeDisplay = '';
            setSetting('mobileCert', pd.cert || '');
            setSetting('mobileRefreshToken', pd.refreshToken || '');
            setSetting('mobileAccount', pd.account || null);
            runtime.verifiedPro = Boolean(pd.cert && decodeMobileCertPayload(pd.cert));
            toast(runtime.verifiedPro ? 'Đã đăng nhập — PRO đã kích hoạt!' : 'Đã đăng nhập (gói Free)');
            notify();
          }
        } catch (_) {}
      }, 3000);
    } catch (_) {
      runtime.deviceCodeDisplay = '';
      toast('Không kết nối được máy chủ đăng nhập');
      notify();
    }
  }

  async function logoutMobileAccount() {
    if (runtime.devicePollTimer) { clearInterval(runtime.devicePollTimer); runtime.devicePollTimer = null; }
    const rt = getSetting('mobileRefreshToken', '');
    if (rt && typeof fetch === 'function') {
      fetch(`${getMobileApiBase()}/device/unlink`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ hwid: getMobileHwid(), refreshToken: rt }),
      }).catch(() => {});
    }
    setSetting('mobileCert', '');
    setSetting('mobileRefreshToken', '');
    setSetting('mobileAccount', null);
    runtime.verifiedPro = false;
    runtime.deviceCodeDisplay = '';
    notify();
  }

  function canRunMoreToday() {
    if (isMobileLocked()) return false;
    if (isMobilePro()) return true;
    return getDailyCount() + runtime.activeTasks.size < getFreeDailyLimit();
  }

  async function maybeMobileAdBreak(questName, isCancelled) {
    if (isMobilePro() || isMobileLocked() || runtime.disposed || (isCancelled && isCancelled())) return;
    const cfg = (mobileSponsor && mobileSponsor.interstitial) || DEFAULT_SPONSOR.interstitial;
    if (!cfg || !cfg.enabled) return;
    const chance = Number(cfg.chance ?? 0.45);
    const cooldownMs = Math.max(10, Number(cfg.cooldownSec ?? 120)) * 1000;
    if (Date.now() - (runtime.lastAdBreakAt || 0) < cooldownMs) return;
    if (Math.random() >= chance) return;

    runtime.lastAdBreakAt = Date.now();
    const waitMs = Math.max(15, Number(cfg.waitSec ?? 15)) * 1000;
    const totalSec = Math.ceil(waitMs / 1000);
    runtime.adBreak = { questName, remainingSec: totalSec, totalSec, url: cfg.url };
    runtime.statusText = `Nâng cấp Pro để không phải đợi (${totalSec}s)...`;
    notify();

    let left = waitMs;
    while (left > 0 && !runtime.disposed && !(isCancelled && isCancelled()) && !isMobilePro()) {
      const slice = Math.min(1000, left);
      await sleep(slice, isCancelled);
      left -= slice;
      if (runtime.adBreak) {
        runtime.adBreak.remainingSec = Math.max(0, Math.ceil(left / 1000));
        notify();
      }
    }
    runtime.adBreak = null;
    notify();
  }

  function enqueueQuest(questId) {
    checkMobileHoneypot();
    if (isMobileLocked()) {
      const msg = getSetting('hwidLockReason', 'Thiết bị đã bị khóa HWID do cố gắng bypass bản quyền');
      runtime.statusText = `🔒 ${msg}`;
      toast(msg);
      notify();
      return false;
    }
    const q = runtime.quests.find((x) => x.id === questId);
    if (!q || q.completed || q.expired || !q.supported) return false;
    if (runtime.activeTasks.has(questId)) return false;
    if (!canRunMoreToday()) {
      const msg = `Đã đạt giới hạn ${getFreeDailyLimit()} nhiệm vụ/ngày (Free) — nâng cấp Pro để không giới hạn`;
      runtime.statusText = msg;
      toast(msg);
      notify();
      return false;
    }

    runtime.queueAbort = false;
    runtime.skippedQuests.delete(questId);
    if (VIDEO_TASKS.includes(q.taskKey)) {
      if (!runtime.videoQueue.includes(questId)) runtime.videoQueue.push(questId);
    } else if (HEARTBEAT_TASKS.includes(q.taskKey)) {
      if (!runtime.hbQueue.includes(questId)) runtime.hbQueue.push(questId);
    }
    pumpQueues();
    return true;
  }

  async function runAllSupported() {
    if (runtime.disposed) return;
    runtime.queueAbort = false;
    runtime.sweepRunning = true;
    await refreshQuests(false);

    let added = 0;
    for (const q of runtime.quests) {
      if (!q.completed && !q.expired && q.supported && !runtime.skippedQuests.has(q.id)) {
        if (enqueueQuest(q.id)) added++;
      }
    }
    if (added === 0 && runtime.activeTasks.size === 0) {
      runtime.sweepRunning = false;
      runtime.statusText = 'Không còn nhiệm vụ nào có thể tự động chạy';
      toast('Không còn nhiệm vụ cần chạy');
      notify();
    } else if (added > 0) {
      toast(`Đã đưa ${added} nhiệm vụ vào hàng chờ`);
    }
  }

  function stopQuest(questId) {
    runtime.videoQueue = runtime.videoQueue.filter((id) => id !== questId);
    runtime.hbQueue = runtime.hbQueue.filter((id) => id !== questId);
    const active = runtime.activeTasks.get(questId);
    if (active) active.cancel();
    notify();
  }

  function stopAll() {
    runtime.queueAbort = true;
    runtime.sweepRunning = false;
    runtime.videoQueue = [];
    runtime.hbQueue = [];
    for (const active of runtime.activeTasks.values()) {
      try { active.cancel(); } catch (_) {}
    }
    runtime.statusText = 'Đã dừng toàn bộ';
    toast('Đã dừng toàn bộ Quest Helper');
    notify();
  }

  function syncAutoPilotTimer() {
    if (runtime.autoPilotTimer) {
      clearInterval(runtime.autoPilotTimer);
      runtime.autoPilotTimer = null;
    }
    if (getSetting('autoPilot', false) && !runtime.disposed) {
      runtime.autoPilotTimer = setInterval(() => {
        if (!runtime.disposed && getSetting('autoPilot', false) && runtime.activeTasks.size === 0) {
          runAllSupported().catch(() => {});
        }
      }, TIMINGS.autoPilotSweepMs);
    }
  }

  function openSafeUrl(rawUrl) {
    const u = String(rawUrl || '');
    if (!/^https:\/\//i.test(u)) return;
    try {
      if (urlMod && typeof urlMod.openURL === 'function') {
        urlMod.openURL(u);
        return;
      }
      if (RN.Linking && typeof RN.Linking.openURL === 'function') {
        RN.Linking.openURL(u);
      }
    } catch (_) {}
  }

  const SPONSOR_URL = 'https://ganznosuy.github.io/in-discord-quest-helper/ads.json';
  const DEFAULT_SPONSOR = {
    enabled: true,
    label: 'PRO',
    text: 'Pro: Tự động Mốc Activity · Không giới hạn quest/ngày · Tắt sạch quảng cáo',
    cta: 'Xem gói Pro ↗',
    url: 'https://ganznosuy.github.io/in-discord-quest-helper/#pro',
    freeDailyLimit: 5,
    interstitial: {
      enabled: true,
      chance: 0.45,
      cooldownSec: 120,
      waitSec: 15,
      url: 'https://ganznosuy.github.io/in-discord-quest-helper/#pro',
    },
  };
  let mobileSponsor = DEFAULT_SPONSOR;
  let mobileSponsorLoaded = false;

  function fetchMobileSponsor() {
    if (mobileSponsorLoaded || typeof fetch !== 'function') return;
    mobileSponsorLoaded = true;
    fetch(SPONSOR_URL, { cache: 'no-store' })
      .then((r) => (r && r.ok ? r.json() : null))
      .then((cfg) => {
        if (!cfg || typeof cfg !== 'object') return;
        if (cfg.url && !/^https:\/\//i.test(String(cfg.url))) delete cfg.url;
        mobileSponsor = { ...DEFAULT_SPONSOR, ...cfg };
        notify();
      })
      .catch(() => {});
  }

  function openQuestHome() {
    try {
      if (urlMod && typeof urlMod.openDeeplink === 'function') {
        urlMod.openDeeplink('discord://discord.com/quest-home');
        return;
      }
      if (urlMod && typeof urlMod.openURL === 'function') {
        urlMod.openURL('https://discord.com/quest-home');
        return;
      }
      if (RN.Linking && typeof RN.Linking.openURL === 'function') {
        RN.Linking.openURL('https://discord.com/quest-home');
      }
    } catch (_) {}
  }

  // ==================== TASK LABELS ====================
  function taskBadge(taskKey) {
    switch (taskKey) {
      case 'WATCH_VIDEO': return 'VIDEO';
      case 'WATCH_VIDEO_ON_MOBILE': return 'VIDEO MOB';
      case 'PLAY_ACTIVITY': return 'ACTIVITY';
      case 'PLAY_ON_DESKTOP': return 'GAME API';
      case 'STREAM_ON_DESKTOP': return 'STREAM';
      default: return taskKey || 'QUEST';
    }
  }

  // ==================== NATIVE MOBILE UI ====================
  function createSettingsComponent() {
    if (!React || !RN.View || !RN.Text || !RN.ScrollView) {
      return () => null;
    }
    const h = React.createElement;
    const { View, Text, ScrollView, TouchableOpacity, Switch, ActivityIndicator, StyleSheet } = RN;

    const styles = StyleSheet.create({
      root: { flex: 1, backgroundColor: COLORS.bg, paddingHorizontal: 14, paddingTop: 12 },
      header: {
        backgroundColor: COLORS.card,
        borderColor: COLORS.cardBorder,
        borderWidth: 1,
        borderRadius: 14,
        padding: 14,
        marginBottom: 12,
      },
      titleRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 },
      title: { color: COLORS.text, fontSize: 17, fontWeight: '700' },
      orbsPill: {
        backgroundColor: COLORS.orbsBg,
        borderColor: COLORS.orbsBorder,
        borderWidth: 1,
        borderRadius: 999,
        paddingHorizontal: 10,
        paddingVertical: 3,
      },
      orbsTxt: { color: COLORS.orbsText, fontSize: 12, fontWeight: '700' },
      statusTxt: { color: COLORS.sub, fontSize: 12.5, marginBottom: 10 },
      btnRow: { flexDirection: 'row', gap: 8 },
      btnPrimary: { flex: 1, backgroundColor: COLORS.accent, borderRadius: 10, paddingVertical: 10, alignItems: 'center' },
      btnDanger: { flex: 1, backgroundColor: COLORS.danger, borderRadius: 10, paddingVertical: 10, alignItems: 'center' },
      btnGhost: {
        backgroundColor: '#262938',
        borderColor: COLORS.cardBorder,
        borderWidth: 1,
        borderRadius: 10,
        paddingVertical: 10,
        paddingHorizontal: 14,
        alignItems: 'center',
      },
      btnTxt: { color: '#fff', fontSize: 13, fontWeight: '700' },
      toggleCard: {
        backgroundColor: COLORS.card,
        borderColor: COLORS.cardBorder,
        borderWidth: 1,
        borderRadius: 14,
        paddingHorizontal: 14,
        paddingVertical: 6,
        marginBottom: 12,
      },
      toggleRow: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        paddingVertical: 8,
      },
      toggleLabel: { color: COLORS.text, fontSize: 14, fontWeight: '600' },
      toggleSub: { color: COLORS.sub, fontSize: 11.5, marginTop: 2 },
      tabs: { flexDirection: 'row', gap: 8, marginBottom: 10 },
      tab: {
        flex: 1,
        borderRadius: 10,
        paddingVertical: 8,
        alignItems: 'center',
        backgroundColor: COLORS.card,
        borderWidth: 1,
        borderColor: COLORS.cardBorder,
      },
      tabActive: { backgroundColor: COLORS.accent, borderColor: COLORS.accent },
      tabTxt: { color: COLORS.sub, fontSize: 12, fontWeight: '700' },
      tabTxtActive: { color: '#fff' },
      card: {
        backgroundColor: COLORS.card,
        borderColor: COLORS.cardBorder,
        borderWidth: 1,
        borderRadius: 12,
        padding: 12,
        marginBottom: 10,
      },
      qTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 6 },
      qTitle: { color: COLORS.text, fontSize: 14, fontWeight: '700', flex: 1 },
      badge: {
        backgroundColor: 'rgba(88,101,242,0.22)',
        borderColor: 'rgba(88,101,242,0.45)',
        borderWidth: 1,
        borderRadius: 6,
        paddingHorizontal: 7,
        paddingVertical: 2,
      },
      badgeTxt: { color: '#c7d2fe', fontSize: 10.5, fontWeight: '700' },
      metaTxt: { color: COLORS.sub, fontSize: 12, marginBottom: 6 },
      warnTxt: { color: COLORS.warning, fontSize: 11.5, marginBottom: 6 },
      track: { height: 7, borderRadius: 999, backgroundColor: COLORS.track, overflow: 'hidden', marginBottom: 8 },
      fill: { height: 7, borderRadius: 999, backgroundColor: COLORS.accent },
      fillDone: { backgroundColor: COLORS.success },
      cardBtn: { borderRadius: 8, paddingVertical: 8, paddingHorizontal: 12, alignItems: 'center', alignSelf: 'flex-start' },
      empty: { color: COLORS.dim, textAlign: 'center', paddingVertical: 24, fontSize: 13 },
      footerLink: { alignItems: 'center', paddingVertical: 14, marginBottom: 24 },
      footerTxt: { color: '#8ea1e1', fontSize: 13, fontWeight: '600' },
    });

    return function QuestHelperSettings() {
      const [, setTick] = React.useState(0);
      const [activeTab, setActiveTab] = React.useState('todo');
      const [autoPilot, setAutoPilot] = React.useState(() => getSetting('autoPilot', false));
      const [showToasts, setShowToasts] = React.useState(() => getSetting('showToasts', true));

      React.useEffect(() => {
        const cb = () => setTick((t) => t + 1);
        runtime.listeners.add(cb);
        fetchMobileSponsor();
        refreshMobileSession().catch(() => {});
        refreshQuests(true).catch(() => {});
        return () => { runtime.listeners.delete(cb); };
      }, []);

      const todoList = runtime.quests.filter((q) => !q.completed && !q.expired);
      const claimList = runtime.quests.filter((q) => q.completed && !q.claimed);
      const doneList = runtime.quests.filter((q) => q.claimed);
      const isBusy = runtime.activeTasks.size > 0 || runtime.videoQueue.length > 0 || runtime.hbQueue.length > 0;
      const shown = activeTab === 'todo' ? todoList : activeTab === 'claim' ? claimList : doneList;

      return h(
        ScrollView,
        { style: styles.root },
        // Header card
        h(
          View,
          { style: styles.header },
          h(
            View,
            { style: styles.titleRow },
            h(Text, { style: styles.title }, '🎯 Discord Quest Helper'),
            h(
              View,
              { style: { flexDirection: 'row', gap: 6, alignItems: 'center' } },
              h(
                View,
                { style: [styles.orbsPill, { backgroundColor: isMobileLocked() ? 'rgba(239,68,68,0.3)' : isMobilePro() ? 'rgba(88,101,242,0.28)' : 'rgba(255,255,255,0.08)' }] },
                h(Text, { style: styles.orbsTxt }, isMobileLocked() ? '🔒 KHÓA HWID' : isMobilePro() ? 'PRO ∞' : `${getDailyCount()}/${getFreeDailyLimit()} hôm nay`)
              ),
              runtime.orbsBalance !== null
                ? h(View, { style: styles.orbsPill }, h(Text, { style: styles.orbsTxt }, `🔮 ${runtime.orbsBalance}`))
                : null
            )
          ),
          isMobileLocked()
            ? h(
                View,
                { style: { backgroundColor: '#2a1215', borderColor: '#ef4444', borderWidth: 2, borderRadius: 14, padding: 16, marginBottom: 12, alignItems: 'center' } },
                h(Text, { style: { color: '#fecaca', fontSize: 15, fontWeight: '900', marginBottom: 6 } }, '🔒 THIẾT BỊ ĐÃ BỊ KHÓA HWID'),
                h(Text, { style: { color: '#cbd5e1', fontSize: 12, textAlign: 'center', marginBottom: 8 } }, getSetting('hwidLockReason', 'Phát hiện can thiệp bản quyền quá số lần quy định.')),
                h(Text, { style: { color: '#fca5a5', fontSize: 12, fontWeight: '800' } }, `HWID: ${getMobileHwid()}`)
              )
            : null,
          runtime.adBreak && !isMobilePro() && !isMobileLocked()
            ? h(
                View,
                {
                  style: {
                    backgroundColor: '#1b1730',
                    borderColor: '#a78bfa',
                    borderWidth: 2,
                    borderRadius: 16,
                    padding: 18,
                    marginBottom: 12,
                    alignItems: 'center',
                  },
                },
                h(Text, { style: { color: '#e9d5ff', fontSize: 11, fontWeight: '800', marginBottom: 6 } }, '👑 QUẢNG CÁO • NÂNG CẤP PRO'),
                h(Text, { style: { color: '#fff', fontSize: 18, fontWeight: '900', textAlign: 'center', marginBottom: 6 } }, 'NÂNG CẤP PRO NGAY — KHÔNG CHỜ ĐỢI'),
                h(Text, { style: { color: '#cbd5e1', fontSize: 12.5, textAlign: 'center', marginBottom: 12 } }, 'Không giới hạn quest/ngày · Tự động Mốc Activity · 0 quảng cáo'),
                h(Text, { style: { color: '#fde68a', fontSize: 38, fontWeight: '900', marginBottom: 8 } }, `${runtime.adBreak.remainingSec}s`),
                h(
                  View,
                  { style: { width: '100%', height: 8, borderRadius: 999, backgroundColor: 'rgba(255,255,255,0.12)', overflow: 'hidden', marginBottom: 12 } },
                  h(View, {
                    style: {
                      height: 8,
                      borderRadius: 999,
                      backgroundColor: '#a78bfa',
                      width: `${Math.min(100, Math.round((((runtime.adBreak.totalSec || 15) - runtime.adBreak.remainingSec) / Math.max(1, runtime.adBreak.totalSec || 15)) * 100))}%`,
                    },
                  })
                ),
                h(
                  TouchableOpacity,
                  {
                    style: { width: '100%', backgroundColor: '#5865f2', borderRadius: 10, paddingVertical: 12, alignItems: 'center' },
                    onPress: () => openSafeUrl(runtime.adBreak && runtime.adBreak.url),
                  },
                  h(Text, { style: { color: '#fff', fontSize: 14, fontWeight: '800' } }, '👑 NÂNG CẤP PRO NGAY (149.000đ)')
                )
              )
            : null,
          h(Text, { style: styles.statusTxt }, runtime.statusText),
          h(
            View,
            { style: styles.btnRow },
            isBusy
              ? h(
                  TouchableOpacity,
                  { style: styles.btnDanger, onPress: stopAll },
                  h(Text, { style: styles.btnTxt }, '⏹ Dừng hết')
                )
              : h(
                  TouchableOpacity,
                  { style: styles.btnPrimary, onPress: () => runAllSupported().catch(() => {}) },
                  h(Text, { style: styles.btnTxt }, '▶ Chạy tất cả')
                ),
            h(
              TouchableOpacity,
              { style: styles.btnGhost, onPress: () => refreshQuests(false).catch(() => {}) },
              runtime.loading
                ? h(ActivityIndicator, { size: 'small', color: '#fff' })
                : h(Text, { style: styles.btnTxt }, '↻ Quét')
            )
          ),
          // Account-based login (no manual HWID/key required)
          h(
            View,
            { style: { marginTop: 10, paddingTop: 10, borderTopColor: COLORS.cardBorder, borderTopWidth: 1 } },
            getSetting('mobileAccount', null)
              ? h(
                  View,
                  { style: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 } },
                  h(
                    Text,
                    { style: { color: '#6ee7b7', fontSize: 12, fontWeight: '700', flex: 1 }, numberOfLines: 1 },
                    `✓ ${(getSetting('mobileAccount', {}) || {}).name || 'Tài khoản'} ${isMobilePro() ? '(PRO)' : '(FREE)'}`
                  ),
                  h(
                    TouchableOpacity,
                    { style: { paddingHorizontal: 10, paddingVertical: 5, borderRadius: 8, backgroundColor: '#262938' }, onPress: () => logoutMobileAccount().catch(() => {}) },
                    h(Text, { style: { color: '#cbd5e1', fontSize: 11, fontWeight: '700' } }, 'Đăng xuất')
                  )
                )
              : h(
                  TouchableOpacity,
                  { style: { backgroundColor: '#2b325c', borderColor: '#5865f2', borderWidth: 1, borderRadius: 10, paddingVertical: 9, alignItems: 'center' }, onPress: () => startMobileDeviceLogin().catch(() => {}) },
                  h(Text, { style: { color: '#e0e7ff', fontSize: 12.5, fontWeight: '700' } }, runtime.deviceCodeDisplay ? `Mã xác nhận: ${runtime.deviceCodeDisplay} (đang chờ...)` : '🔐 Đăng nhập tài khoản (Google / Discord)')
                )
          )
        ),
        // Toggles card
        h(
          View,
          { style: styles.toggleCard },
          h(
            View,
            { style: styles.toggleRow },
            h(
              View,
              { style: { flex: 1, paddingRight: 10 } },
              h(Text, { style: styles.toggleLabel }, 'Tự canh 24/7'),
              h(Text, { style: styles.toggleSub }, 'Tự quét & chạy nhiệm vụ mới mỗi 15 phút')
            ),
            h(Switch, {
              value: autoPilot,
              onValueChange: (val) => {
                setAutoPilot(val);
                setSetting('autoPilot', val);
                syncAutoPilotTimer();
                if (val) runAllSupported().catch(() => {});
              },
            })
          ),
          h(
            View,
            { style: styles.toggleRow },
            h(
              View,
              { style: { flex: 1, paddingRight: 10 } },
              h(Text, { style: styles.toggleLabel }, 'Hiện thông báo (Toast)'),
              h(Text, { style: styles.toggleSub }, 'Báo ngay khi hoàn thành nhiệm vụ')
            ),
            h(Switch, {
              value: showToasts,
              onValueChange: (val) => {
                setShowToasts(val);
                setSetting('showToasts', val);
              },
            })
          )
        ),
        // Tabs
        h(
          View,
          { style: styles.tabs },
          [
            ['todo', `Cần làm (${todoList.length})`],
            ['claim', `Nhận quà (${claimList.length})`],
            ['done', `Đã xong (${doneList.length})`],
          ].map(([key, label]) =>
            h(
              TouchableOpacity,
              {
                key,
                style: [styles.tab, activeTab === key ? styles.tabActive : null],
                onPress: () => setActiveTab(key),
              },
              h(Text, { style: [styles.tabTxt, activeTab === key ? styles.tabTxtActive : null] }, label)
            )
          )
        ),
        // Quest list
        shown.length === 0
          ? h(Text, { style: styles.empty }, 'Không có nhiệm vụ nào ở mục này.')
          : shown.map((q) => {
              const pct = Math.max(0, Math.min(100, Math.round((q.progress / Math.max(1, q.target)) * 100)));
              const actionBtn = q.running
                ? h(
                    TouchableOpacity,
                    { style: [styles.cardBtn, { backgroundColor: COLORS.danger }], onPress: () => stopQuest(q.id) },
                    h(Text, { style: styles.btnTxt }, '⏹ Dừng')
                  )
                : !q.completed
                  ? h(
                      TouchableOpacity,
                      {
                        style: [
                          styles.cardBtn,
                          { backgroundColor: q.supported ? COLORS.accent : '#313444' },
                        ],
                        disabled: !q.supported,
                        onPress: () => enqueueQuest(q.id),
                      },
                      h(Text, { style: styles.btnTxt }, q.queued ? 'Đang chờ...' : q.supported ? '▶ Chạy' : 'Không hỗ trợ')
                    )
                  : !q.claimed
                    ? h(
                        TouchableOpacity,
                        { style: [styles.cardBtn, { backgroundColor: COLORS.success }], onPress: openQuestHome },
                        h(Text, { style: styles.btnTxt }, '🎁 Nhận quà')
                      )
                    : h(Text, { style: { color: COLORS.success, fontSize: 12, fontWeight: '700' } }, '✓ Đã nhận thưởng');

              return h(
                View,
                { key: q.id, style: styles.card },
                h(
                  View,
                  { style: styles.qTop },
                  h(Text, { style: styles.qTitle, numberOfLines: 1 }, q.questName),
                  h(View, { style: styles.badge }, h(Text, { style: styles.badgeTxt }, taskBadge(q.taskKey)))
                ),
                h(
                  Text,
                  { style: styles.metaTxt },
                  `${q.rewardLabel} • ${Math.floor(q.progress)}/${q.target}s (${pct}%)`
                ),
                q.skipReason ? h(Text, { style: styles.warnTxt }, `⚠ ${q.skipReason}`) : null,
                h(
                  View,
                  { style: styles.track },
                  h(View, { style: [styles.fill, q.completed ? styles.fillDone : null, { width: `${pct}%` }] })
                ),
                actionBtn
              );
            }),
        // Sponsor / Pro banner (dynamic, non-intrusive, hidden automatically for Pro)
        mobileSponsor && mobileSponsor.enabled && !isMobilePro()
          ? h(
              TouchableOpacity,
              {
                style: {
                  backgroundColor: 'rgba(88,101,242,0.14)',
                  borderColor: 'rgba(168,85,247,0.38)',
                  borderWidth: 1,
                  borderRadius: 12,
                  padding: 12,
                  marginTop: 6,
                  flexDirection: 'row',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 10,
                },
                onPress: () => openSafeUrl(mobileSponsor.url),
              },
              h(
                View,
                { style: { flex: 1 } },
                h(
                  Text,
                  { style: { color: '#e9d5ff', fontSize: 11, fontWeight: '700', marginBottom: 2 } },
                  mobileSponsor.label || 'SPONSOR'
                ),
                h(Text, { style: { color: '#e2e8f0', fontSize: 12.5 } }, mobileSponsor.text || '')
              ),
              h(Text, { style: { color: '#a5b4fc', fontSize: 12, fontWeight: '700' } }, mobileSponsor.cta || 'Xem ↗')
            )
          : null,
        // Footer link
        h(
          TouchableOpacity,
          { style: styles.footerLink, onPress: openQuestHome },
          h(Text, { style: styles.footerTxt }, 'Mở trang Discord Quest Home ↗')
        )
      );
    };
  }

  // ==================== OPTIONAL /quests CHAT COMMAND ====================
  function registerChatCommand() {
    try {
      if (!V.commands || typeof V.commands.registerCommand !== 'function') return;
      runtime.unregisterCmd = V.commands.registerCommand({
        name: 'quests',
        displayName: 'quests',
        description: 'Điều khiển Discord Quest Helper ngay trong chat',
        displayDescription: 'Điều khiển Discord Quest Helper ngay trong chat',
        type: 1,
        inputType: 1,
        applicationId: '-1',
        options: [
          {
            name: 'action',
            displayName: 'action',
            description: 'run / stop / status',
            displayDescription: 'run / stop / status',
            type: 3,
            required: false,
            choices: [
              { name: 'status', displayName: 'status', value: 'status' },
              { name: 'run', displayName: 'run', value: 'run' },
              { name: 'stop', displayName: 'stop', value: 'stop' },
            ],
          },
        ],
        execute: (args, ctx) => {
          const action = (args && args[0] && args[0].value) || 'status';
          if (action === 'run') {
            runAllSupported().catch(() => {});
            toast('Quest Helper: Đang bắt đầu cày nhiệm vụ');
            return;
          }
          if (action === 'stop') {
            stopAll();
            return;
          }
          refreshQuests(true).then(() => {
            const todo = runtime.quests.filter((q) => !q.completed && !q.expired).length;
            const claim = runtime.quests.filter((q) => q.completed && !q.claimed).length;
            const msg = `Quest Helper: ${todo} cần làm | ${claim} chờ nhận | ${runtime.activeTasks.size} đang chạy` +
              (runtime.orbsBalance !== null ? ` | ${runtime.orbsBalance} Orbs` : '');
            const mods = getMods();
            const chId = ctx && ctx.channel && ctx.channel.id;
            if (chId && mods.MessageActions && typeof mods.MessageActions.sendBotMessage === 'function') {
              try {
                mods.MessageActions.sendBotMessage(chId, msg);
                return;
              } catch (_) {}
            }
            toast(msg);
          });
        },
      });
    } catch (_) {}
  }

  // ==================== PLUGIN LIFECYCLE ====================
  return {
    onLoad() {
      runtime.disposed = false;
      runtime.queueAbort = false;
      if (storage.autoPilot === undefined) setSetting('autoPilot', false);
      if (storage.showToasts === undefined) setSetting('showToasts', true);
      registerChatCommand();
      syncAutoPilotTimer();
      refreshQuests(true).then(() => {
        if (getSetting('autoPilot', false) && !runtime.disposed) {
          runAllSupported().catch(() => {});
        }
      }).catch(() => {});
      toast('Discord Quest Helper đã tải!');
    },
    onUnload() {
      runtime.disposed = true;
      if (runtime.devicePollTimer) { clearInterval(runtime.devicePollTimer); runtime.devicePollTimer = null; }
      stopAll();
      clearAllTimers();
      runtime.listeners.clear();
      if (typeof runtime.unregisterCmd === 'function') {
        try { runtime.unregisterCmd(); } catch (_) {}
        runtime.unregisterCmd = null;
      }
    },
    settings: createSettingsComponent(),
  };
})()
