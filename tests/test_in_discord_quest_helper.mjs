import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import test from 'node:test';
import { webcrypto } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const HELPER_PATH = path.resolve(TEST_DIR, '..', 'in_discord_quest_helper.js');

// Genuine Ed25519-signed test fixtures bound exclusively to synthetic non-hex HWID IDQH-0000-TEST-0000
const VALID_TEST_TOKEN = 'IDQH1.eyJ2IjoxLCJ0aWVyIjoiUFJPIiwiaHdpZCI6IklEUUgtMDAwMC1URVNULTAwMDAiLCJleHAiOjAsInBsYW4iOiJVTklUX1RFU1QifQ.f9zQU6TyPxnK7mHkK5UC1j3pHA9-vbp2e6DUZC9vFmbQs4frKwkhRBPG6xHt0pT0--1Ol4QWb8nk7GW7X81yAQ';
const EXPIRED_TEST_TOKEN = 'IDQH1.eyJ2IjoxLCJ0aWVyIjoiUFJPIiwiaHdpZCI6IklEUUgtMDAwMC1URVNULTAwMDAiLCJleHAiOjE3MDAwMDAwMDAsInBsYW4iOiJFWFBJUkVEX1RFU1QifQ.YJInulFSvB-8E0HKGPY-Lrcl5ZMlmElelSDYEBkwTijmfzJY-0r4_VPiQNycyZENmvxLCF7sz2grvUR7tFT1Cw';
const OTHER_HWID_TOKEN = 'IDQH1.eyJ2IjoxLCJ0aWVyIjoiUFJPIiwiaHdpZCI6IklEUUgtQUFBQS1CQkJCLUNDQ0MiLCJleHAiOjAsInBsYW4iOiJXUk9OR19IV0lEIn0.oCcZnBrD52Te3a61PAgv6kkYXVn4tB964bLETJa9w1HRNIDDUjb1XOKqYQlamO-vYCDtGPc2nCaimWG5YsBqDw';

function createMiniDom() {
  const idMap = new Map();

  class MiniElement {
    constructor(tagName) {
      this.tagName = String(tagName || 'DIV').toUpperCase();
      this._id = '';
      this.className = '';
      this.style = {};
      this.dataset = {};
      this.children = [];
      this.parentNode = null;
      this._text = '';
      this.listeners = new Map();
      this.scrollTop = 0;
      this.value = '';
      this.checked = false;
      this.disabled = false;
      this.src = '';
      this.classList = {
        toggle: (cls, force) => {
          const set = new Set(String(this.className || '').split(/\s+/).filter(Boolean));
          const add = force === undefined ? !set.has(cls) : Boolean(force);
          if (add) set.add(cls);
          else set.delete(cls);
          this.className = [...set].join(' ');
        },
        add: (cls) => this.classList.toggle(cls, true),
        remove: (cls) => this.classList.toggle(cls, false),
        contains: (cls) => new Set(String(this.className || '').split(/\s+/).filter(Boolean)).has(cls),
      };
    }
    get id() { return this._id; }
    set id(v) {
      if (this._id && idMap.get(this._id) === this) idMap.delete(this._id);
      this._id = String(v || '');
      if (this._id) idMap.set(this._id, this);
    }
    get textContent() { return this._text; }
    set textContent(v) {
      for (const ch of this.children) this._unregisterTree(ch);
      this.children = [];
      this._text = String(v ?? '');
    }
    _unregisterTree(node) {
      if (!node) return;
      if (node._id && idMap.get(node._id) === node) idMap.delete(node._id);
      for (const c of node.children || []) this._unregisterTree(c);
    }
    _registerTree(node) {
      if (!node) return;
      if (node._id) idMap.set(node._id, node);
      for (const c of node.children || []) this._registerTree(c);
    }
    appendChild(child) {
      if (!child) return child;
      child.parentNode = this;
      this.children.push(child);
      this._registerTree(child);
      return child;
    }
    append(...nodes) {
      for (const n of nodes) {
        if (typeof n === 'string') {
          const s = new MiniElement('SPAN');
          s.textContent = n;
          this.appendChild(s);
        } else {
          this.appendChild(n);
        }
      }
    }
    remove() {
      this._unregisterTree(this);
      if (this.parentNode) {
        this.parentNode.children = this.parentNode.children.filter((c) => c !== this);
        this.parentNode = null;
      }
    }
    querySelector(sel) {
      return this.querySelectorAll(sel)[0] || null;
    }
    querySelectorAll(sel) {
      const out = [];
      const match = (el) => {
        if (sel.startsWith('#')) return el._id === sel.slice(1);
        if (sel.startsWith('.')) return el.classList.contains(sel.slice(1));
        const attrM = sel.match(/^\[data-([a-z0-9-]+)="([^"]+)"\]$/i);
        if (attrM) {
          const camel = attrM[1].replace(/-([a-z])/g, (_, c) => c.toUpperCase());
          return String(el.dataset[camel] || '') === attrM[2];
        }
        return el.tagName === sel.toUpperCase();
      };
      const walk = (node) => {
        for (const c of node.children || []) {
          if (match(c)) out.push(c);
          walk(c);
        }
      };
      walk(this);
      return out;
    }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    }
    removeEventListener(type, fn) {
      if (!this.listeners.has(type)) return;
      this.listeners.set(type, this.listeners.get(type).filter((f) => f !== fn));
    }
  }

  const documentElement = new MiniElement('HTML');
  const head = new MiniElement('HEAD');
  const scriptEl = new MiniElement('SCRIPT');
  scriptEl.src = 'https://discord.com/assets/web.12345abc.js';
  head.appendChild(scriptEl);
  const body = new MiniElement('BODY');
  documentElement.append(head, body);

  const makeStorage = () => {
    const m = new Map();
    return {
      getItem: (k) => (m.has(k) ? m.get(k) : null),
      setItem: (k, v) => m.set(k, String(v)),
      removeItem: (k) => m.delete(k),
    };
  };

  const winListeners = new Map();
  const document = {
    readyState: 'complete',
    title: '@Duy Anh - Discord',
    documentElement,
    head,
    body,
    activeElement: null,
    scripts: [scriptEl],
    createElement: (tag) => new MiniElement(tag),
    getElementById: (id) => idMap.get(id) || null,
    querySelector: (sel) => documentElement.querySelector(sel),
    querySelectorAll: (sel) => documentElement.querySelectorAll(sel),
    addEventListener: () => {},
  };

  const sandbox = {
    location: { href: 'https://discord.com/channels/@me', pathname: '/channels/@me', hash: '' },
    history: { pushState: () => {} },
    navigator: { hardwareConcurrency: 16 },
    document,
    localStorage: makeStorage(),
    sessionStorage: makeStorage(),
    crypto: webcrypto,
    TextEncoder,
    TextDecoder,
    URL,
    btoa: (s) => Buffer.from(s, 'binary').toString('base64'),
    atob: (s) => Buffer.from(s, 'base64').toString('binary'),
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    PopStateEvent: class PopStateEvent { constructor(t) { this.type = t; } },
    addEventListener: (t, fn) => {
      if (!winListeners.has(t)) winListeners.set(t, []);
      winListeners.get(t).push(fn);
    },
    removeEventListener: (t, fn) => {
      if (!winListeners.has(t)) return;
      winListeners.set(t, winListeners.get(t).filter((f) => f !== fn));
    },
    dispatchEvent: (ev) => {
      const fns = winListeners.get(ev && ev.type) || [];
      for (const fn of [...fns]) fn(ev);
    },
  };
  const context = vm.createContext(sandbox);
  sandbox.window = context;
  sandbox.globalThis = context;
  const vmError = vm.runInContext('Error', context);
  return { window: sandbox, document, context, vmError };
}

function createDiscordHarness(opts = {}) {
  const { window, document, context, vmError } = createMiniDom();

  const questMap = new Map();
  for (const q of opts.initialQuests || []) {
    questMap.set(String(q.id), structuredClone(q));
  }

  const subs = new Map();
  const dispatched = [];
  let enroll429Remaining = opts.enroll429Count || 0;
  let video429Remaining = opts.video429Count || 0;
  let heartbeat502Remaining = opts.heartbeat502Count || 0;
  let maxConcurrentRunningGamesSeen = 0;
  let hbAdvanceCount = 0;

  const FluxDispatcher = Object.create({ flushWaitQueue() {} });
  FluxDispatcher.dispatch = function (ev) {
    dispatched.push(ev);
    if (ev && ev.type === 'RUNNING_GAMES_CHANGE' && Array.isArray(ev.games)) {
      if (ev.games.length > maxConcurrentRunningGamesSeen) {
        maxConcurrentRunningGamesSeen = ev.games.length;
      }
    }
    const list = subs.get(ev && ev.type);
    if (list) {
      for (const fn of [...list]) fn(ev);
    }
    return Promise.resolve();
  };
  FluxDispatcher.subscribe = function (type, fn) {
    if (!subs.has(type)) subs.set(type, new Set());
    subs.get(type).add(fn);
  };
  FluxDispatcher.unsubscribe = function (type, fn) {
    if (subs.has(type)) subs.get(type).delete(fn);
  };

  class ProtoRunningStore {
    getRunningGames() { return []; }
    getGameForPID(_pid) { return null; }
    getVisibleRunningGames() { return []; }
    getVisibleGame() { return null; }
    getCurrentGameForAnalytics() { return null; }
    getGameForName(_name) { return null; }
  }
  const RunningGameStore = new ProtoRunningStore();
  const SecondaryRunningStore = new ProtoRunningStore();

  const QuestsStore = Object.create({
    getQuest(id) {
      return questMap.get(String(id)) || null;
    },
  });
  QuestsStore.quests = questMap;

  const ApplicationStreamingStore = Object.create({
    getStreamerActiveStreamMetadata() { return null; },
  });

  let observedCb = null;
  const NativeUtils = {
    getDiscordUtils() {
      return { setGameCandidateOverrides() {} };
    },
    setObservedGamesCallback(_cfg, _flag, cb) {
      observedCb = cb;
    },
    setGameCandidateOverrides() {},
  };

  const DetectableGameStore = {
    games: [
      {
        id: 'app-game-1',
        name: 'Valorant Test',
        executables: [{ os: 'win32', name: 'shootergame/binaries/win64/valorant-win64-shipping.exe', isLauncher: false }],
        aliases: [],
        thirdPartySkus: [],
      },
      {
        id: 'app-game-2',
        name: 'Cyberpunk Test',
        executables: [{ os: 'win32', name: 'bin/x64/cyberpunk2077.exe', isLauncher: false }],
        aliases: [],
        thirdPartySkus: [],
      },
      {
        id: 'app-game-3',
        name: 'Apex Test',
        executables: [{ os: 'win32', name: 'r5apex.exe', isLauncher: false }],
        aliases: [],
        thirdPartySkus: [],
      },
    ],
    getDetectableGame(id) {
      return this.games.find((g) => g.id === String(id)) || null;
    },
    getGameByExecutable() { return null; },
  };

  const UserStore = {
    getCurrentUser() { return { id: '888888888888888888' }; },
    getUser() { return { id: '888888888888888888' }; },
  };

  const capturedStacks = [];
  const heartbeatCalls = [];

  const api = {
    async get({ url }) {
      if (url === '/users/@me/virtual-currency/balance') return { body: { balance: 11100 } };
      if (url === '/quests/@me') return { body: { quests: [...questMap.values()] } };
      if (url.startsWith('/applications/public')) {
        return { body: [{ id: 'app-fallback', name: 'Fallback', executables: [{ os: 'win32', name: 'game.exe' }] }] };
      }
      return { body: {} };
    },
    async post({ url, body }) {
      const st = vm.runInContext('new Error("analytics").stack', context);
      capturedStacks.push(String(st || ''));

      const enrollMatch = url.match(/^\/quests\/([^/]+)\/enroll$/);
      if (enrollMatch) {
        if (enroll429Remaining > 0) {
          enroll429Remaining--;
          const err = new Error('Too Many Requests');
          err.status = 429;
          err.body = { retry_after: 0.02 };
          throw err;
        }
        const q = questMap.get(enrollMatch[1]);
        const iso = new Date(Date.now() - (opts.backdateEnrollSec || 120) * 1000).toISOString();
        if (q) {
          q.userStatus = q.userStatus || { progress: {} };
          q.userStatus.enrolledAt = iso;
        }
        return { body: { enrolled_at: iso } };
      }

      const vpMatch = url.match(/^\/quests\/([^/]+)\/video-progress$/);
      if (vpMatch) {
        if (video429Remaining > 0) {
          video429Remaining--;
          const err = new Error('Rate limited video');
          err.status = 429;
          err.body = { retry_after: 0.02 };
          throw err;
        }
        const q = questMap.get(vpMatch[1]);
        if (q) {
          q.userStatus = q.userStatus || { progress: {} };
          const tasks = (q.config.taskConfigV2 || q.config.taskConfig).tasks;
          const tKey = Object.keys(tasks)[0];
          const target = tasks[tKey].target;
          const val = Math.min(target, Number(body.timestamp || 0));
          q.userStatus.progress[tKey] = { value: val };
          if (val >= target) q.userStatus.completedAt = new Date().toISOString();
          return {
            body: {
              completed_at: q.userStatus.completedAt || null,
              progress: q.userStatus.progress,
            },
          };
        }
      }

      const hbMatch = url.match(/^\/quests\/([^/]+)\/heartbeat$/);
      if (hbMatch) {
        if (heartbeat502Remaining > 0) {
          heartbeat502Remaining--;
          const err = new Error('Bad Gateway');
          err.status = 502;
          throw err;
        }
        heartbeatCalls.push({ questId: hbMatch[1], body });
        const q = questMap.get(hbMatch[1]);
        if (q) {
          q.userStatus = q.userStatus || { progress: {} };
          const tasks = (q.config.taskConfigV2 || q.config.taskConfig).tasks;
          const tKey = Object.keys(tasks)[0];
          const target = tasks[tKey].target;
          if (tKey === 'STREAM_ON_DESKTOP' && opts.streamStalls) {
            q.userStatus.progress[tKey] = { value: 0 };
          } else {
            const prev = (q.userStatus.progress[tKey] && q.userStatus.progress[tKey].value) || 0;
            hbAdvanceCount++;
            const frozen = opts.hbStopAfter != null && hbAdvanceCount > opts.hbStopAfter;
            const next = frozen || (body && body.terminal) ? prev : Math.min(target, prev + (opts.hbStepSec || 60));
            q.userStatus.progress[tKey] = { value: next };
            if (next >= target) q.userStatus.completedAt = new Date().toISOString();
          }
          return {
            body: {
              completed_at: q.userStatus.completedAt || null,
              progress: q.userStatus.progress,
            },
          };
        }
      }
      return { body: {} };
    },
    async put() { return { body: {} }; },
    async patch() { return { body: {} }; },
    async del() { return { body: {} }; },
  };

  const actions = {
    fetchCurrentQuests: async function fetchCurrentQuests() {
      const tag = 'QUESTS_FETCH_CURRENT_QUESTS_BEGIN';
      void tag;
      return api.get({ url: '/quests/@me' });
    },
    fetchQuestToDeliver: async function fetchQuestToDeliver() {
      const tag = 'QUESTS_FETCH_QUEST_TO_DELIVER_BEGIN';
      void tag;
      return {};
    },
    enrollInQuest: async function enrollInQuest(questId) {
      const tag = 'QUESTS_ENROLL_BEGIN';
      void tag;
      try {
        const r = await api.post({ url: `/quests/${questId}/enroll`, body: {} });
        return { userStatus: { enrolledAt: r.body.enrolled_at } };
      } catch (e) {
        if (opts.swallowEnrollError) return { type: 'unknown_error' };
        throw e;
      }
    },
    sendVideoProgress: async function sendVideoProgress(questId, timestamp) {
      const tag = 'QUESTS_VIDEO_PROGRESS';
      void tag;
      return api.post({ url: `/quests/${questId}/video-progress`, body: { timestamp } });
    },
    sendHeartbeat: async function sendHeartbeat(payload) {
      const tag1 = 'QUESTS_SEND_HEARTBEAT_SUCCESS';
      const tag2 = 'QUESTS_HEARTBEAT';
      void tag1;
      void tag2;
      const r = await api.post({
        url: `/quests/${payload.questId}/heartbeat`,
        body: {
          application_id: payload.applicationId,
          terminal: Boolean(payload.terminal),
          executable_path: payload.executablePath,
          executable_fingerprint: payload.executableFingerprint,
        },
      });
      const q = questMap.get(String(payload.questId));
      FluxDispatcher.dispatch({
        type: 'QUESTS_SEND_HEARTBEAT_SUCCESS',
        questId: payload.questId,
        userStatus: q ? q.userStatus : null,
      });
      return r;
    },
  };

  const wpCache = {
    1: { exports: { default: FluxDispatcher } },
    2: { exports: { default: RunningGameStore, secondary: SecondaryRunningStore } },
    3: { exports: { default: QuestsStore } },
    4: { exports: { default: ApplicationStreamingStore } },
    5: { exports: { default: NativeUtils } },
    6: { exports: { default: DetectableGameStore } },
    7: { exports: { default: UserStore } },
    8: { exports: { default: api } },
    9: { exports: actions },
    10: {
      exports: {
        default: new Proxy(
          {},
          {
            get(_t, prop) {
              if (prop === '__proto__') return Object.prototype;
              return () => ({ locale: 'vi', ast: [] });
            },
            has() { return true; },
          }
        ),
      },
    },
  };

  const wpRequire = (id) => wpCache[id]?.exports;
  wpRequire.c = wpCache;

  window.webpackChunkdiscord_app = [];
  window.webpackChunkdiscord_app.push = function (chunk) {
    if (Array.isArray(chunk) && typeof chunk[2] === 'function') return chunk[2](wpRequire);
    return Array.prototype.push.call(this, chunk);
  };

  window[Symbol.for('agy.ui.qhub.test_timings')] = {
    enrollSpacingMs: 12,
    videoIntervalMs: 20,
    activityIntervalMs: 30,
    gamePollMs: 25,
    backupHeartbeatAfterMs: 55,
    streamStallSkipMs: 130,
    sweepDelayMs: 20,
    retryBaseMs: 15,
  };

  return {
    window,
    document,
    context,
    api,
    vmError,
    questMap,
    RunningGameStore,
    SecondaryRunningStore,
    FluxDispatcher,
    capturedStacks,
    heartbeatCalls,
    getMaxConcurrentGames: () => maxConcurrentRunningGamesSeen,
    triggerNativeScan(games) {
      if (observedCb) observedCb(games);
    },
  };
}

function makeQuest(id, taskKey, target, appId = `app-${id}`, extra = {}) {
  return {
    id,
    config: {
      expiresAt: new Date(Date.now() + 86400 * 1000).toISOString(),
      application: { id: appId, name: `Game ${id}` },
      messages: { questName: `Quest ${id}`, gameTitle: `Game ${id}` },
      rewardsConfig: { rewards: [{ orbQuantity: 150, messages: { name: '150 Orbs' } }] },
      taskConfigV2: {
        tasks: {
          [taskKey]: { type: taskKey, target },
        },
      },
    },
    userStatus: extra.enrolled
      ? { enrolledAt: new Date(Date.now() - 120 * 1000).toISOString(), progress: {} }
      : null,
  };
}

test('runs 9 mixed quests continuously to completion despite 429 & 502 errors, preserving clean stack and clean store state', async (t) => {
  const quests = [
    makeQuest('v1', 'WATCH_VIDEO', 25),
    makeQuest('v2', 'WATCH_VIDEO_ON_MOBILE', 18),
    makeQuest('v3', 'WATCH_VIDEO', 20),
    makeQuest('v4', 'WATCH_VIDEO', 15),
    makeQuest('act1', 'PLAY_ACTIVITY', 120, 'app-act-1'),
    makeQuest('stream1', 'STREAM_ON_DESKTOP', 120, 'app-stream-1'),
    makeQuest('g1', 'PLAY_ON_DESKTOP', 120, 'app-game-1'),
    makeQuest('g2', 'PLAY_ON_DESKTOP', 120, 'app-game-2'),
    makeQuest('ach1', 'ACHIEVEMENT_IN_ACTIVITY', 3, 'app-ach-1'),
  ];

  const harness = createDiscordHarness({
    initialQuests: quests,
    enroll429Count: 2,
    video429Count: 2,
    heartbeat502Count: 1,
    streamStalls: true,
    swallowEnrollError: true,
    hbStepSec: 60,
  });

  assert.equal(Object.prototype.hasOwnProperty.call(harness.vmError, 'prepareStackTrace'), false);

  const code = fs.readFileSync(HELPER_PATH, 'utf8');
  harness.context.localStorage.setItem('agy_ui_qhub_sec_v2', JSON.stringify({ hwid: 'IDQH-0000-TEST-0000', strikes: 0, locked: false, token: VALID_TEST_TOKEN }));
  vm.runInContext(code, harness.context);

  const guardSym = Symbol.for('agy.ui.qhub.v131');
  const apiHandle = harness.document.documentElement[guardSym];
  assert.ok(apiHandle, 'Expected v130 Symbol handle on documentElement');
  t.after(() => apiHandle.dispose());
  await apiHandle.activateLicense(VALID_TEST_TOKEN);

  await apiHandle.runAll();

  for (const id of ['v1', 'v2', 'v3', 'v4', 'act1', 'g1', 'g2']) {
    const q = harness.questMap.get(id);
    assert.ok(q?.userStatus?.completedAt, `Expected quest ${id} to complete continuously`);
  }

  const g1Hb = harness.heartbeatCalls.find((c) => c.questId === 'g1');
  assert.ok(g1Hb, 'Expected active backup sendHeartbeat for g1');
  assert.equal(g1Hb.body.executable_path, 'win64/valorant-win64-shipping.exe');
  assert.equal(typeof g1Hb.body.executable_fingerprint, 'string');
  assert.equal(g1Hb.body.executable_fingerprint.length, 196);

  assert.ok(harness.capturedStacks.length > 0, 'Expected captured analytics stacks');
  for (const st of harness.capturedStacks) {
    assert.ok(st.includes('https://discord.com/assets/'), `Expected sanitized Discord asset frame, got: ${st}`);
    assert.ok(!st.includes('evalmachine'), `Must never leak VM/injected frames: ${st}`);
  }

  assert.equal(
    Object.prototype.hasOwnProperty.call(harness.vmError, 'prepareStackTrace'),
    false,
    'Error.prepareStackTrace must be deleted cleanly when initially absent'
  );
  assert.equal(harness.RunningGameStore.getRunningGames().length, 0);
  assert.equal(Object.prototype.hasOwnProperty.call(harness.SecondaryRunningStore, 'getRunningGames'), false);
});

test('manual clicking queues multiple game quests without cancelling active runs and preserves pre-existing Sentry prepareStackTrace', async (t) => {
  const quests = [
    makeQuest('g1', 'PLAY_ON_DESKTOP', 120, 'app-game-1'),
    makeQuest('g2', 'PLAY_ON_DESKTOP', 120, 'app-game-2'),
    makeQuest('g3', 'PLAY_ON_DESKTOP', 60, 'app-game-3'),
  ];
  const harness = createDiscordHarness({
    initialQuests: quests,
    hbStepSec: 60,
  });

  const sentryPrepare = (err) => `Sentry:${err.message}`;
  harness.vmError.prepareStackTrace = sentryPrepare;

  const code = fs.readFileSync(HELPER_PATH, 'utf8');
  vm.runInContext(code, harness.context);

  const apiHandle = harness.document.documentElement[Symbol.for('agy.ui.qhub.v131')];
  t.after(() => apiHandle.dispose());

  apiHandle.enqueueQuest('g1');
  await new Promise((r) => setTimeout(r, 20));
  apiHandle.enqueueQuest('g2');
  apiHandle.enqueueQuest('g3');

  harness.triggerNativeScan([]);

  await apiHandle.waitForIdle(6000);

  for (const id of ['g1', 'g2', 'g3']) {
    const q = harness.questMap.get(id);
    assert.ok(q?.userStatus?.completedAt, `Expected manually queued quest ${id} to complete without cancellation`);
  }
  assert.equal(harness.vmError.prepareStackTrace, sentryPrepare, 'Must preserve pre-existing Sentry prepareStackTrace');
});

test('supports 2x parallel desktop game spoofing and hot-upgrades cleanly over v122', async (t) => {
  const quests = [
    makeQuest('g1', 'PLAY_ON_DESKTOP', 120, 'app-game-1'),
    makeQuest('g2', 'PLAY_ON_DESKTOP', 60, 'app-game-2'),
  ];
  const harness = createDiscordHarness({
    initialQuests: quests,
    hbStepSec: 60,
  });

  // Simulate legacy v122 symbol & dock
  let v122Disposed = false;
  harness.document.documentElement[Symbol.for('agy.ui.qhub.v122')] = {
    dispose: () => { v122Disposed = true; },
  };
  harness.window.localStorage.setItem('agy_ui_qhub_game_conc_v1', '2');

  const code = fs.readFileSync(HELPER_PATH, 'utf8');
  vm.runInContext(code, harness.context);

  assert.equal(v122Disposed, true, 'Expected legacy v122 dispose() called on upgrade');
  assert.equal(harness.document.documentElement[Symbol.for('agy.ui.qhub.v122')], undefined);

  const apiHandle = harness.document.documentElement[Symbol.for('agy.ui.qhub.v131')];
  t.after(() => apiHandle.dispose());

  await apiHandle.runAll();

  assert.ok(harness.questMap.get('g1')?.userStatus?.completedAt);
  assert.ok(harness.questMap.get('g2')?.userStatus?.completedAt);
  assert.ok(harness.getMaxConcurrentGames() >= 2, `Expected 2 games spoofed concurrently in RunningGameStore, saw max=${harness.getMaxConcurrentGames()}`);
  assert.equal(harness.RunningGameStore.getRunningGames().length, 0);
});

test('auto-resumes continuous multi-quest run after Discord reload and sweeps newly unlocked quests in pass 2', async (t) => {
  const quests = [
    makeQuest('v_first', 'WATCH_VIDEO', 10),
    makeQuest('g_first', 'PLAY_ON_DESKTOP', 60, 'app-game-1'),
  ];
  const harness = createDiscordHarness({
    initialQuests: quests,
    hbStepSec: 60,
  });

  // Simulate mid-run renderer reload where sessionStorage kept continuous flag
  harness.window.sessionStorage.setItem('agy_ui_qhub_continuous_v1', '1');

  // Inject a newly unlocked quest right after g_first completes so Pass 2 sweeps it automatically
  let chainedInjected = false;
  const origGet = harness.window.webpackChunkdiscord_app.push([[Symbol()], {}, (r) => r])(8).default.get;
  const apiMod = harness.window.webpackChunkdiscord_app.push([[Symbol()], {}, (r) => r])(8).default;
  apiMod.get = async function (opts) {
    if (
      opts &&
      opts.url === '/quests/@me' &&
      !chainedInjected &&
      harness.questMap.get('g_first')?.userStatus?.completedAt
    ) {
      chainedInjected = true;
      harness.questMap.set('g_chained', makeQuest('g_chained', 'PLAY_ON_DESKTOP', 60, 'app-game-3'));
    }
    return origGet.call(this, opts);
  };

  const code = fs.readFileSync(HELPER_PATH, 'utf8');
  vm.runInContext(code, harness.context);

  const apiHandle = harness.document.documentElement[Symbol.for('agy.ui.qhub.v131')];
  t.after(() => apiHandle.dispose());

  // Wait briefly for boot() auto-resume to kick off, then wait until all passes idle
  await new Promise((r) => setTimeout(r, 40));
  await apiHandle.waitForIdle(6000);

  assert.ok(harness.questMap.get('v_first')?.userStatus?.completedAt, 'Expected v_first auto-resumed');
  assert.ok(harness.questMap.get('g_first')?.userStatus?.completedAt, 'Expected g_first auto-resumed');
  assert.ok(harness.questMap.get('g_chained')?.userStatus?.completedAt, 'Expected newly unlocked g_chained swept in Pass 2');
});


test('sequential game quests never nest getGameForPID wrappers (restored to prototype on dispose)', async (t) => {
  const harness = createDiscordHarness({
    initialQuests: [makeQuest('g1', 'PLAY_ON_DESKTOP', 60, 'app-game-1'), makeQuest('g2', 'PLAY_ON_DESKTOP', 60, 'app-game-2'), makeQuest('g3', 'PLAY_ON_DESKTOP', 60, 'app-game-3')],
    hbStepSec: 60,
  });
  vm.runInContext(fs.readFileSync(HELPER_PATH, 'utf8'), harness.context);
  const api = harness.document.documentElement[Symbol.for('agy.ui.qhub.v131')];
  await api.runAll();
  api.dispose();
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(Object.prototype.hasOwnProperty.call(harness.RunningGameStore, 'getGameForPID'), false, 'getGameForPID must not stay shadowed as own property');
  assert.equal(Object.prototype.hasOwnProperty.call(harness.RunningGameStore, 'getRunningGames'), false);
});

test('mid-quest stall (progress advances once then freezes) is skipped instead of deadlocking the queue', async (t) => {
  const harness = createDiscordHarness({
    initialQuests: [makeQuest('s1', 'STREAM_ON_DESKTOP', 600, 'app-stream-1'), makeQuest('g1', 'PLAY_ON_DESKTOP', 60, 'app-game-1')],
    hbStepSec: 60,
    hbStopAfter: 1,
  });
  vm.runInContext(fs.readFileSync(HELPER_PATH, 'utf8'), harness.context);
  const api = harness.document.documentElement[Symbol.for('agy.ui.qhub.v131')];
  t.after(() => api.dispose());
  const started = Date.now();
  await api.runAll();
  assert.ok(Date.now() - started < 8000, 'queue must not deadlock');
  assert.ok(!harness.questMap.get('s1')?.userStatus?.completedAt);
  assert.equal(harness.RunningGameStore.getRunningGames().length, 0);
});

test('stopAll cancels running quests, clears spoofs and leaves engine reusable', async (t) => {
  const harness = createDiscordHarness({
    initialQuests: [makeQuest('g1', 'PLAY_ON_DESKTOP', 600, 'app-game-1'), makeQuest('v1', 'WATCH_VIDEO', 300)],
    hbStepSec: 10,
  });
  vm.runInContext(fs.readFileSync(HELPER_PATH, 'utf8'), harness.context);
  const api = harness.document.documentElement[Symbol.for('agy.ui.qhub.v131')];
  t.after(() => api.dispose());
  const run = api.runAll();
  await new Promise((r) => setTimeout(r, 120));
  await api.stopAll();
  await run;
  assert.equal(harness.RunningGameStore.getRunningGames().length, 0);
  await api.waitForIdle(2000);
  assert.equal(api.enqueueQuest('v1'), true, 'engine must accept new work after stop');
});

test('ACHIEVEMENT_IN_ACTIVITY uses task applications[0].id, completes via relay, and revokes only created OAuth grant', async (t) => {
  const qid = '1499999999999999001';
  const taskAppId = '1399999999999999111';
  const q = {
    id: qid,
    config: {
      expiresAt: new Date(Date.now() + 86400000).toISOString(),
      application: { id: '1200000000000000000', name: 'Old App ID' },
      messages: { questName: "Audible's Exoplanet" },
      taskConfigV2: {
        tasks: {
          ACHIEVEMENT_IN_ACTIVITY: {
            type: 'ACHIEVEMENT_IN_ACTIVITY',
            target: 4,
            applications: [{ id: taskAppId }],
          },
        },
      },
      rewardsConfig: { rewards: [{ orbQuantity: 700, messages: { name: '700 Orbs' } }] },
    },
    userStatus: { enrolledAt: new Date(Date.now() - 5000).toISOString(), progress: {} },
  };

  const harness = createDiscordHarness({ initialQuests: [q] });
  const grants = [{ id: 'existing-grant-1', application: { id: taskAppId } }];
  const deletedGrants = [];
  const relayCalls = [];

  const origGet = harness.api.get.bind(harness.api);
  const origPost = harness.api.post.bind(harness.api);
  harness.api.get = async (req) => {
    if (req.url === '/oauth2/tokens') return { body: [...grants] };
    return origGet(req);
  };
  harness.api.post = async (req) => {
    if (req.url === '/oauth2/authorize') {
      assert.equal(req.query.client_id, taskAppId, 'must use task applications[0].id');
      grants.push({ id: 'temp-grant-2', application: { id: taskAppId } });
      return { body: { location: 'https://discord.com/callback?code=fake-code-123' } };
    }
    if (req.url === `/applications/${taskAppId}/proxy-tickets`) {
      return { body: { ticket: 'proxy-tkt-abc' } };
    }
    return origPost(req);
  };
  harness.api.del = async (req) => {
    const id = req.url.split('/').pop();
    deletedGrants.push(id);
    const idx = grants.findIndex((g) => g.id === id);
    if (idx !== -1) grants.splice(idx, 1);
    return { body: {} };
  };

  harness.window[Symbol.for('agy.ui.qhub.relay')] = {
    url: 'http://127.0.0.1:49999',
    token: 'boot-tok',
    sec: { hwid: 'IDQH-0000-TEST-0000', pro: true, locked: false, strikes: 0, maxStrikes: 5, plan: 'UNIT_TEST', exp: 0, dailyCount: 0 },
  };
  harness.context.URL = URL;
  harness.context.fetch = async (url, init) => {
    if (url.endsWith('/sec/status') || url.endsWith('/sec/quota-inc')) {
      return { ok: true, async json() { return { ok: true, hwid: 'IDQH-0000-TEST-0000', pro: true, locked: false, strikes: 0, maxStrikes: 5, plan: 'UNIT_TEST' }; } };
    }
    const body = JSON.parse(init.body || '{}');
    relayCalls.push({ url, tokenHdr: init.headers['X-Agy-Relay-Token'], body });
    if (url.endsWith('/acf/authorize')) {
      assert.equal(body.authCode, 'fake-code-123');
      return { ok: true, async json() { return { ok: true, status: 200, body: JSON.stringify({ token: 'ds-tok-999' }) }; } };
    }
    if (url.endsWith('/acf/quest/progress')) {
      assert.equal(body.token, 'ds-tok-999');
      assert.equal(body.target, 4);
      const liveQ = harness.questMap.get(qid);
      liveQ.userStatus.progress = { ACHIEVEMENT_IN_ACTIVITY: { value: 4 } };
      liveQ.userStatus.completedAt = new Date().toISOString();
      return { ok: true, async json() { return { ok: true, status: 200, body: '{"ok":true}' }; } };
    }
    throw new Error('Unexpected fetch url: ' + url);
  };

  vm.runInContext(fs.readFileSync(HELPER_PATH, 'utf8'), harness.context);
  const api = harness.document.documentElement[Symbol.for('agy.ui.qhub.v131')];
  t.after(() => api.dispose());

  await api.runAll();

  assert.equal(relayCalls.length, 2);
  assert.equal(relayCalls[0].tokenHdr, 'boot-tok');
  assert.deepEqual(deletedGrants, ['temp-grant-2'], 'must revoke only newly created grant');
  assert.deepEqual(grants.map((g) => g.id), ['existing-grant-1'], 'must preserve pre-existing grant');
  assert.ok(harness.questMap.get(qid).userStatus.completedAt, 'quest must be marked completed');
});

test('ACHIEVEMENT_IN_ACTIVITY skips age-gated 50165 quest cleanly and revokes temp OAuth grant', async (t) => {
  const qid = '1499999999999999002';
  const taskAppId = '1399999999999999222';
  const q = {
    id: qid,
    config: {
      expiresAt: new Date(Date.now() + 86400000).toISOString(),
      messages: { questName: 'Age Gated Activity' },
      taskConfigV2: {
        tasks: {
          ACHIEVEMENT_IN_ACTIVITY: { type: 'ACHIEVEMENT_IN_ACTIVITY', target: 5, applications: [{ id: taskAppId }] },
        },
      },
      rewardsConfig: { rewards: [{ orbQuantity: 700, messages: { name: '700 Orbs' } }] },
    },
    userStatus: { enrolledAt: new Date(Date.now() - 5000).toISOString(), progress: {} },
  };

  const harness = createDiscordHarness({ initialQuests: [q] });
  const grants = [];
  const deletedGrants = [];

  const origGet = harness.api.get.bind(harness.api);
  const origPost = harness.api.post.bind(harness.api);
  harness.api.get = async (req) => (req.url === '/oauth2/tokens' ? { body: [...grants] } : origGet(req));
  harness.api.post = async (req) => {
    if (req.url === '/oauth2/authorize') {
      grants.push({ id: 'temp-gated-grant', application: { id: taskAppId } });
      return { body: { location: 'https://discord.com/callback?code=code-50165' } };
    }
    if (req.url === `/applications/${taskAppId}/proxy-tickets`) {
      throw { status: 403, body: { code: 50165, message: 'Age gated' } };
    }
    return origPost(req);
  };
  harness.api.del = async (req) => {
    deletedGrants.push(req.url.split('/').pop());
    return { body: {} };
  };

  vm.runInContext(fs.readFileSync(HELPER_PATH, 'utf8'), harness.context);
  const api = harness.document.documentElement[Symbol.for('agy.ui.qhub.v131')];
  t.after(() => api.dispose());
  await api.activateLicense(VALID_TEST_TOKEN);

  await api.runAll();

  assert.deepEqual(deletedGrants, ['temp-gated-grant']);
  assert.ok(!q.userStatus.completedAt);
  const stateSnap = api.getState ? api.getState() : null;
  if (stateSnap && stateSnap.skippedQuests && typeof stateSnap.skippedQuests.get === 'function') {
    assert.match(String(stateSnap.skippedQuests.get(qid)), /giới hạn tuổi|50165/i);
  }
});

test('Free tier blocks ACHIEVEMENT_IN_ACTIVITY without calling /oauth2/authorize', async (t) => {
  const qid = '1499999999999999003';
  const taskAppId = '1399999999999999333';
  const q = {
    id: qid,
    config: {
      expiresAt: new Date(Date.now() + 86400000).toISOString(),
      messages: { questName: 'Pro Only Activity' },
      taskConfigV2: {
        tasks: {
          ACHIEVEMENT_IN_ACTIVITY: { type: 'ACHIEVEMENT_IN_ACTIVITY', target: 4, applications: [{ id: taskAppId }] },
        },
      },
      rewardsConfig: { rewards: [{ orbQuantity: 700, messages: { name: '700 Orbs' } }] },
    },
    userStatus: { enrolledAt: new Date(Date.now() - 5000).toISOString(), progress: {} },
  };

  const harness = createDiscordHarness({ initialQuests: [q] });
  let oauthCalled = false;
  const origPost = harness.api.post.bind(harness.api);
  harness.api.post = async (req) => {
    if (req.url === '/oauth2/authorize') oauthCalled = true;
    return origPost(req);
  };

  vm.runInContext(fs.readFileSync(HELPER_PATH, 'utf8'), harness.context);
  const api = harness.document.documentElement[Symbol.for('agy.ui.qhub.v131')];
  t.after(() => api.dispose());

  assert.equal(api.enqueueQuest(qid), false, 'Free tier must not enqueue ACHIEVEMENT_IN_ACTIVITY');
  await api.runAll();
  assert.equal(oauthCalled, false, 'Free tier must never call /oauth2/authorize');
  assert.ok(!harness.questMap.get(qid).userStatus.completedAt);
});

test('Free tier enforces 5 quests/day quota and stops 6th quest', async (t) => {
  const today = new Date();
  const key = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
  const harness = createDiscordHarness({
    initialQuests: [makeQuest('q6', 'WATCH_VIDEO', 60)],
  });
  harness.context.localStorage.setItem('agy_ui_qhub_daily_v1', JSON.stringify({ date: key, count: 5 }));

  vm.runInContext(fs.readFileSync(HELPER_PATH, 'utf8'), harness.context);
  const api = harness.document.documentElement[Symbol.for('agy.ui.qhub.v131')];
  t.after(() => api.dispose());

  assert.equal(api.enqueueQuest('q6'), false, '6th quest today must be blocked on Free tier');
  await api.runAll();
  assert.ok(!harness.questMap.get('q6').userStatus?.completedAt, '6th quest must not complete on Free tier');
});

test('Free tier mid-quest ad interruption pauses cleanly and resumes quest to completion', async (t) => {
  const harness = createDiscordHarness({
    initialQuests: [makeQuest('v_ad', 'WATCH_VIDEO', 60)],
  });
  harness.window[Symbol.for('agy.ui.qhub.test_timings')] = {
    ...harness.window[Symbol.for('agy.ui.qhub.test_timings')],
    adBreakChance: 1.0,
    adBreakWaitMs: 60,
    adBreakCooldownMs: 0,
  };

  vm.runInContext(fs.readFileSync(HELPER_PATH, 'utf8'), harness.context);
  const api = harness.document.documentElement[Symbol.for('agy.ui.qhub.v131')];
  t.after(() => api.dispose());

  await api.runAll();
  assert.ok(harness.questMap.get('v_ad').userStatus?.completedAt, 'quest must resume and finish after ad break');
  const saved = JSON.parse(harness.context.localStorage.getItem('agy_ui_qhub_daily_v1') || '{}');
  assert.equal(saved.count, 1, 'daily counter must increment after completion');
});

test('Ed25519 license audit: valid grants Pro; expired, wrong-HWID, and tampered keys fail closed', async (t) => {
  const harness = createDiscordHarness({ initialQuests: [] });
  vm.runInContext(fs.readFileSync(HELPER_PATH, 'utf8'), harness.context);
  const api = harness.document.documentElement[Symbol.for('agy.ui.qhub.v131')];
  t.after(() => api.dispose());

  const tampered = VALID_TEST_TOKEN.slice(0, -4) + 'AAAA';
  const rTamper = await api.activateLicense(tampered);
  assert.equal(rTamper.ok, false);
  assert.equal(api.getSecurityState().pro, false);

  const rExp = await api.activateLicense(EXPIRED_TEST_TOKEN);
  assert.equal(rExp.ok, false);
  assert.equal(api.getSecurityState().pro, false);

  const rWrongHwid = await api.activateLicense(OTHER_HWID_TOKEN);
  assert.equal(rWrongHwid.ok, false);
  assert.equal(api.getSecurityState().pro, false);
  assert.equal(api.getSecurityState().strikes, 3);

  const rValid = await api.activateLicense(VALID_TEST_TOKEN);
  assert.equal(rValid.ok, true);
  assert.equal(api.getSecurityState().pro, true);
  assert.equal(api.getSecurityState().strikes, 0);
});

test('Brute-force / forged key attempts (>=5) permanently lock HWID and block even valid keys & quests', async (t) => {
  const harness = createDiscordHarness({
    initialQuests: [makeQuest('v_lock', 'WATCH_VIDEO', 60)],
  });
  vm.runInContext(fs.readFileSync(HELPER_PATH, 'utf8'), harness.context);
  const api = harness.document.documentElement[Symbol.for('agy.ui.qhub.v131')];
  t.after(() => api.dispose());

  for (let i = 1; i <= 5; i++) {
    const r = await api.activateLicense(`IDQH1.forged.${i}`);
    assert.equal(r.ok, false);
  }

  const sec = api.getSecurityState();
  assert.equal(sec.locked, true, 'HWID must lock after 5 forged attempts');
  assert.equal(sec.pro, false);

  // Even a genuine Ed25519 key must be rejected once HWID is locked
  const afterLock = await api.activateLicense(VALID_TEST_TOKEN);
  assert.equal(afterLock.ok, false);
  assert.equal(api.enqueueQuest('v_lock'), false, 'locked HWID must block all quests');
});

test('DevTools localStorage honeypot bypass attempt refuses Pro and locks HWID after 3 attempts', async (t) => {
  const harness = createDiscordHarness({
    initialQuests: [makeQuest('v_hp', 'WATCH_VIDEO', 60)],
  });
  vm.runInContext(fs.readFileSync(HELPER_PATH, 'utf8'), harness.context);
  const api = harness.document.documentElement[Symbol.for('agy.ui.qhub.v131')];
  t.after(() => api.dispose());

  for (let i = 0; i < 3; i++) {
    harness.context.localStorage.setItem('agy_ui_qhub_license_v1_active', '1');
    api.getSecurityState();
  }

  const sec = api.getSecurityState();
  assert.equal(sec.pro, false, 'honeypot must never grant Pro');
  assert.equal(sec.locked, true, '3 localStorage bypass attempts (3x2=6 >= 5) must lock HWID');
  assert.equal(harness.context.localStorage.getItem('agy_ui_qhub_license_v1_active'), null);
  assert.equal(api.enqueueQuest('v_hp'), false);
});

// ==================== PHASE 5.2 REGRESSION TESTS ====================

test('1. Free daily quota strict cap: 8 video quests stop strictly at 5 completed', async (t) => {
  const quests = Array.from({ length: 8 }, (_, i) => makeQuest(`fv${i + 1}`, 'WATCH_VIDEO', 15));
  const harness = createDiscordHarness({ initialQuests: quests });
  vm.runInContext(fs.readFileSync(HELPER_PATH, 'utf8'), harness.context);
  const api = harness.document.documentElement[Symbol.for('agy.ui.qhub.v131')];
  t.after(() => api.dispose());

  await api.runAll();
  const completedCount = quests.filter((q) => harness.questMap.get(q.id)?.userStatus?.completedAt).length;
  assert.equal(completedCount, 5, `Free tier must complete strictly 5 quests, got ${completedCount}`);
  assert.equal(api.getSecurityState().dailyCount, 5);
  assert.equal(api.enqueueQuest('fv8'), false);
});

test('2. Midnight rollover: yesterday quota=5 resets to 0 automatically today', async (t) => {
  const y = new Date(Date.now() - 86400 * 1000);
  const yKey = `${y.getFullYear()}-${String(y.getMonth() + 1).padStart(2, '0')}-${String(y.getDate()).padStart(2, '0')}`;
  const harness = createDiscordHarness({ initialQuests: [makeQuest('mr1', 'WATCH_VIDEO', 15)] });
  harness.context.localStorage.setItem('agy_ui_qhub_daily_v1', JSON.stringify({ date: yKey, count: 5 }));

  vm.runInContext(fs.readFileSync(HELPER_PATH, 'utf8'), harness.context);
  const api = harness.document.documentElement[Symbol.for('agy.ui.qhub.v131')];
  t.after(() => api.dispose());

  assert.equal(api.getSecurityState().dailyCount, 0, 'Yesterday quota must reset to 0 today');
  await api.runAll();
  assert.ok(harness.questMap.get('mr1')?.userStatus?.completedAt, 'Quest must run and complete after rollover');
  assert.equal(api.getSecurityState().dailyCount, 1);
});

test('3. No false quota charge on PLAY_ACTIVITY stall or WATCH_VIDEO final-step error', async (t) => {
  // Case A: PLAY_ACTIVITY stalls
  const hAct = createDiscordHarness({
    initialQuests: [makeQuest('st_act', 'PLAY_ACTIVITY', 600, 'app-act-stall')],
    hbStopAfter: 0,
  });
  vm.runInContext(fs.readFileSync(HELPER_PATH, 'utf8'), hAct.context);
  const apiAct = hAct.document.documentElement[Symbol.for('agy.ui.qhub.v131')];
  t.after(() => apiAct.dispose());
  await apiAct.runAll();
  assert.ok(!hAct.questMap.get('st_act')?.userStatus?.completedAt);
  assert.equal(apiAct.getSecurityState().dailyCount, 0, 'Stalled PLAY_ACTIVITY must NOT increment dailyCount');

  // Case B: WATCH_VIDEO returns non-completed + error on final step
  const hVid = createDiscordHarness({
    initialQuests: [makeQuest('err_vid', 'WATCH_VIDEO', 15)],
  });
  const origPost = hVid.api.post.bind(hVid.api);
  hVid.api.post = async (req) => {
    if (req.url === '/quests/err_vid/video-progress') {
      const err = new Error('Forbidden');
      err.status = 403;
      err.body = { message: 'Quest ineligible in your region' };
      throw err;
    }
    return origPost(req);
  };
  vm.runInContext(fs.readFileSync(HELPER_PATH, 'utf8'), hVid.context);
  const apiVid = hVid.document.documentElement[Symbol.for('agy.ui.qhub.v131')];
  t.after(() => apiVid.dispose());
  await apiVid.runAll();
  assert.ok(!hVid.questMap.get('err_vid')?.userStatus?.completedAt);
  assert.equal(apiVid.getSecurityState().dailyCount, 0, 'Failed WATCH_VIDEO must NOT increment dailyCount');
});

test('4. Anti-Block hardSkip stops immediately on 403/captcha and triggers cooldown after 3 signals', async (t) => {
  const quests = [
    makeQuest('ab1', 'WATCH_VIDEO', 20, 'app-ab1', { enrolled: true }),
    makeQuest('ab2', 'WATCH_VIDEO', 20, 'app-ab2', { enrolled: true }),
    makeQuest('ab3', 'WATCH_VIDEO', 20, 'app-ab3', { enrolled: true }),
  ];
  const harness = createDiscordHarness({ initialQuests: quests });
  harness.window[Symbol.for('agy.ui.qhub.test_timings')] = {
    ...harness.window[Symbol.for('agy.ui.qhub.test_timings')],
    antiBlockCooldownMs: 250,
  };
  let videoPostCalls = 0;
  let strikesAt3rdError = 0;
  const origPost = harness.api.post.bind(harness.api);
  let apiHandle = null;
  harness.api.post = async (req) => {
    if (req.url.endsWith('/video-progress')) {
      videoPostCalls++;
      const err = new Error('Captcha required');
      err.status = 403;
      err.body = { captcha_key: ['captcha-required'], message: 'ineligible' };
      setTimeout(() => {
        if (videoPostCalls === 3 && apiHandle) {
          strikesAt3rdError = apiHandle.getSecurityState().antiBlock.strikes;
        }
      }, 0);
      throw err;
    }
    return origPost(req);
  };
  vm.runInContext(fs.readFileSync(HELPER_PATH, 'utf8'), harness.context);
  apiHandle = harness.document.documentElement[Symbol.for('agy.ui.qhub.v131')];
  t.after(() => apiHandle.dispose());

  const t0 = Date.now();
  await apiHandle.runAll();
  const elapsed = Date.now() - t0;
  assert.equal(videoPostCalls, 3, 'Each quest must hardSkip after exactly 1 API attempt (no 6x retry)');
  assert.ok(strikesAt3rdError >= 3, `Expected >= 3 antiBlock strikes on 3rd 403, got ${strikesAt3rdError}`);
  const ab = apiHandle.getSecurityState().antiBlock;
  assert.ok(ab.cooldownUntil > 0, 'Expected antiBlock circuit breaker cooldownUntil to be armed');
  assert.ok(elapsed >= 200, `Expected circuit breaker cooldown to delay subsequent refresh (>=200ms), got ${elapsed}ms`);
});

test('5. No false HWID lockout on server 503; locks properly after 5 explicit 403 rejections', async (t) => {
  const harness = createDiscordHarness({ initialQuests: [] });
  harness.window[Symbol.for('agy.ui.qhub.test_timings')] = {
    ...harness.window[Symbol.for('agy.ui.qhub.test_timings')],
    enableRemoteRedeem: true,
  };
  let mockStatus = 503;
  harness.context.fetch = async () => ({
    ok: false,
    status: mockStatus,
    async json() { return { ok: false, error: mockStatus === 503 ? 'Service Unavailable' : 'Invalid key' }; },
  });
  vm.runInContext(fs.readFileSync(HELPER_PATH, 'utf8'), harness.context);
  const api = harness.document.documentElement[Symbol.for('agy.ui.qhub.v131')];
  t.after(() => api.dispose());

  for (let i = 0; i < 6; i++) {
    const r = await api.activateLicense('IDQH1.fake.key');
    assert.equal(r.ok, false);
    assert.equal(r.transient, true);
  }
  assert.equal(api.getSecurityState().strikes, 0, '6x HTTP 503 must NOT add strikes');
  assert.equal(api.getSecurityState().locked, false, '6x HTTP 503 must NOT lock HWID');

  mockStatus = 403;
  for (let i = 0; i < 5; i++) {
    await api.activateLicense('IDQH1.bad.key');
  }
  assert.equal(api.getSecurityState().locked, true, '5x HTTP 403 must lock HWID');
});

test('6. Remote ads.json sanitization drops unsafe endpoints, javascript: URLs, and negative limits', async (t) => {
  const harness = createDiscordHarness({ initialQuests: [] });
  harness.window[Symbol.for('agy.ui.qhub.test_timings')] = {
    ...harness.window[Symbol.for('agy.ui.qhub.test_timings')],
    enableSponsorFetch: true,
    freeDailyLimit: undefined,
  };
  harness.context.fetch = async () => ({
    ok: true,
    status: 200,
    async json() {
      return {
        licenseEndpoint: 'https://evil.example.com',
        url: 'javascript:alert(1)',
        freeDailyLimit: -10,
        maxBypassStrikes: 999,
        blockedHwids: ['not-an-hwid', 'IDQH-DEAD-BEEF-0001'],
        interstitial: { enabled: true, url: 'javascript:evil()', chance: 5, waitSec: 1 },
      };
    },
  });
  vm.runInContext(fs.readFileSync(HELPER_PATH, 'utf8'), harness.context);
  const api = harness.document.documentElement[Symbol.for('agy.ui.qhub.v131')];
  t.after(() => api.dispose());

  await new Promise((r) => setTimeout(r, 40));
  const cached = JSON.parse(harness.context.localStorage.getItem('agy_ui_qhub_sponsor_v1') || 'null');
  assert.ok(cached && cached.cfg, 'Sanitized ads.json should be cached');
  assert.equal(cached.cfg.licenseEndpoint, '', 'Evil licenseEndpoint must be dropped');
  assert.match(cached.cfg.url, /^https:\/\/ganznosuy\.github\.io\//, 'javascript: URL must fall back to safe default');
  assert.equal(cached.cfg.freeDailyLimit, 5, 'Negative freeDailyLimit must fall back to 5');
  assert.equal(cached.cfg.maxBypassStrikes, 5, 'Out-of-range maxBypassStrikes must fall back to 5');
  assert.deepEqual(cached.cfg.blockedHwids, ['IDQH-DEAD-BEEF-0001']);
  assert.match(cached.cfg.interstitial.url, /^https:\/\/ganznosuy\.github\.io\//);
  assert.equal(cached.cfg.interstitial.waitSec, 15);
});

test('7. Hot-reload DOM lifecycle: dispose removes dock & reload restores clickable pill cleanly', async (t) => {
  const harness = createDiscordHarness({ initialQuests: [] });
  const code = fs.readFileSync(HELPER_PATH, 'utf8');
  vm.runInContext(code, harness.context);

  const api1 = harness.document.documentElement[Symbol.for('agy.ui.qhub.v131')];
  assert.ok(harness.document.getElementById('agy-qhub-dock'), 'Dock must exist after load');
  api1.dispose();
  assert.equal(harness.document.getElementById('agy-qhub-dock'), null, 'Dock must be removed on dispose()');
  assert.equal(harness.document.documentElement[Symbol.for('agy.ui.qhub.v131')], undefined);

  vm.runInContext(code, harness.context);
  const api2 = harness.document.documentElement[Symbol.for('agy.ui.qhub.v131')];
  t.after(() => api2.dispose());
  const pill = harness.document.getElementById('agy-qhub-pill');
  const panel = harness.document.getElementById('agy-qhub-panel');
  assert.ok(pill && panel, 'Reloaded pill & panel must exist');
  const clickHandlers = pill.listeners.get('click') || [];
  assert.ok(clickHandlers.length >= 1, 'Reloaded pill must bind click handler');
  clickHandlers[0]();
  assert.equal(panel.classList.contains('open'), true, 'Clicking reloaded pill must open panel');
  clickHandlers[0]();
  assert.equal(panel.classList.contains('open'), false, 'Clicking reloaded pill again must close panel');
});

test('8. AdBreak layout safety: panel.style.position is never stuck at fixed during or after ad break', async (t) => {
  const harness = createDiscordHarness({
    initialQuests: [makeQuest('ad_pos', 'WATCH_VIDEO', 60)],
  });
  harness.window[Symbol.for('agy.ui.qhub.test_timings')] = {
    ...harness.window[Symbol.for('agy.ui.qhub.test_timings')],
    adBreakChance: 1.0,
    adBreakWaitMs: 60,
    adBreakCooldownMs: 0,
  };
  vm.runInContext(fs.readFileSync(HELPER_PATH, 'utf8'), harness.context);
  const api = harness.document.documentElement[Symbol.for('agy.ui.qhub.v131')];
  t.after(() => api.dispose());

  api.toggle();
  const runPromise = api.runAll();
  await new Promise((r) => setTimeout(r, 25));
  const panel = harness.document.getElementById('agy-qhub-panel');
  assert.notEqual(panel.style.position, 'fixed', 'panel.style.position must never be set to fixed during ad break');
  await runPromise;
  assert.notEqual(panel.style.position, 'fixed', 'panel.style.position must remain clean after ad break');
});

test('9. Worker GET /config Ed25519 verification accepts valid signed payload and protects verified limits on tamper', async (t) => {
  const { generateKeyPairSync, sign } = await import('node:crypto');
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const spkiB64 = publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
  const patchedHelper = fs
    .readFileSync(HELPER_PATH, 'utf8')
    .replace(/const PUBLIC_SPKI_B64 = '[^']+';/, `const PUBLIC_SPKI_B64 = '${spkiB64}';`);

  const signCfg = (obj) => {
    const payload = Buffer.from(JSON.stringify(obj), 'utf8').toString('base64url');
    const sig = sign(null, Buffer.from(`IDQHC.${payload}`, 'utf8'), privateKey).toString('base64url');
    return { payload, sig, alg: 'Ed25519' };
  };

  // Case A: valid Ed25519-signed /config is accepted, cached as verified, and ads.json is NOT requested
  const hOk = createDiscordHarness({ initialQuests: [] });
  hOk.window[Symbol.for('agy.ui.qhub.test_timings')] = {
    ...hOk.window[Symbol.for('agy.ui.qhub.test_timings')],
    enableConfigFetch: true,
    freeDailyLimit: undefined,
  };
  const fetchedUrlsOk = [];
  const goodCfg = {
    enabled: true,
    label: 'VERIFIED',
    text: 'Signed from Worker',
    cta: 'Upgrade',
    url: 'https://ganznosuy.github.io/in-discord-quest-helper/#pro',
    freeDailyLimit: 3,
    maxBypassStrikes: 4,
    blockedHwids: ['IDQH-BAD0-0000-0001'],
  };
  hOk.context.fetch = async (url) => {
    fetchedUrlsOk.push(String(url));
    if (String(url).endsWith('/config')) {
      return { ok: true, status: 200, async json() { return { ok: true, config: { freeDailyLimit: 999 }, signature: signCfg(goodCfg) }; } };
    }
    throw new Error('Unexpected fallback fetch: ' + url);
  };
  vm.runInContext(patchedHelper, hOk.context);
  const apiOk = hOk.document.documentElement[Symbol.for('agy.ui.qhub.v131')];
  t.after(() => apiOk.dispose());

  await new Promise((r) => setTimeout(r, 60));
  assert.equal(fetchedUrlsOk.length, 1, 'Must fetch only Worker /config when signature is valid');
  assert.match(fetchedUrlsOk[0], /\/config$/);
  const cachedOk = JSON.parse(hOk.context.localStorage.getItem('agy_ui_qhub_sponsor_v1') || 'null');
  assert.equal(cachedOk.verified, true);
  assert.equal(cachedOk.cfg.freeDailyLimit, 3, 'Must trust signed payload, NOT unsigned data.config');
  assert.equal(cachedOk.cfg.maxBypassStrikes, 4);
  assert.deepEqual(cachedOk.cfg.blockedHwids, ['IDQH-BAD0-0000-0001']);

  // Case B: tampered /config signature is rejected; unsigned ads.json cannot override verified security limits
  const hTamper = createDiscordHarness({ initialQuests: [] });
  hTamper.window[Symbol.for('agy.ui.qhub.test_timings')] = {
    ...hTamper.window[Symbol.for('agy.ui.qhub.test_timings')],
    enableConfigFetch: true,
    freeDailyLimit: undefined,
  };
  hTamper.context.localStorage.setItem('agy_ui_qhub_sponsor_v1', JSON.stringify({
    ts: Date.now(),
    verified: true,
    cfg: goodCfg,
  }));
  const fetchedUrlsTamper = [];
  const badSig = signCfg({ ...goodCfg, freeDailyLimit: 99 });
  badSig.sig = (badSig.sig[0] === 'A' ? 'B' : 'A') + badSig.sig.slice(1);
  hTamper.context.fetch = async (url) => {
    fetchedUrlsTamper.push(String(url));
    if (String(url).endsWith('/config')) {
      return { ok: true, status: 200, async json() { return { ok: true, config: { freeDailyLimit: 999 }, signature: badSig }; } };
    }
    if (String(url).endsWith('/ads.json')) {
      return { ok: true, status: 200, async json() { return { text: 'Fallback banner', freeDailyLimit: 50, maxBypassStrikes: 20, blockedHwids: [] }; } };
    }
    throw new Error('Unexpected fetch: ' + url);
  };
  vm.runInContext(patchedHelper, hTamper.context);
  const apiTamper = hTamper.document.documentElement[Symbol.for('agy.ui.qhub.v131')];
  t.after(() => apiTamper.dispose());

  await new Promise((r) => setTimeout(r, 60));
  assert.equal(fetchedUrlsTamper.length, 2, 'Should fall back to ads.json when /config signature fails');
  const cachedTamper = JSON.parse(hTamper.context.localStorage.getItem('agy_ui_qhub_sponsor_v1') || 'null');
  assert.equal(cachedTamper.verified, true);
  assert.equal(cachedTamper.cfg.text, 'Fallback banner', 'Display banner may update from fallback');
  assert.equal(cachedTamper.cfg.freeDailyLimit, 3, 'Unsigned fallback must NOT loosen verified freeDailyLimit');
  assert.equal(cachedTamper.cfg.maxBypassStrikes, 4, 'Unsigned fallback must NOT loosen verified maxBypassStrikes');
  assert.deepEqual(cachedTamper.cfg.blockedHwids, ['IDQH-BAD0-0000-0001'], 'Unsigned fallback must NOT clear verified blockedHwids');
});

test('10. Always-visible account bar renders Login button without clicking quota badge', async (t) => {
  const harness = createDiscordHarness({ initialQuests: [] });
  vm.runInContext(fs.readFileSync(HELPER_PATH, 'utf8'), harness.context);
  const api = harness.document.documentElement[Symbol.for('agy.ui.qhub.v131')];
  t.after(() => api.dispose());

  api.toggle();
  const panel = harness.document.getElementById('agy-qhub-panel');
  const accBar = panel.querySelector('.agy-qh-accbar');
  assert.ok(accBar, 'Account bar must be visible immediately in open panel');
  const btns = accBar.querySelectorAll('button');
  assert.ok(btns.some((b) => /Đăng nhập/.test(b.textContent)), 'Login button must be visible without opening quota drawer');
});

test('11. PRO Anti-Busy Shield: Free cannot enable; Pro prioritizes enrolled+high-Orbs, respects cooldown, shows banner', async (t) => {
  // Case A: Free tier -> antiBusyActive must stay false
  const hFree = createDiscordHarness({ initialQuests: [] });
  hFree.window[Symbol.for('agy.ui.qhub.test_timings')] = {
    ...hFree.window[Symbol.for('agy.ui.qhub.test_timings')],
    antiBusyShield: true,
    proToken: '',
  };
  hFree.window[Symbol.for('agy.ui.qhub.relay')] = {
    url: 'http://127.0.0.1:49999',
    token: 'tok',
    sec: { hwid: 'IDQH-0000-TEST-0000', pro: false, locked: false, strikes: 0, maxStrikes: 5, plan: 'FREE', exp: 0, dailyCount: 0 },
  };
  vm.runInContext(fs.readFileSync(HELPER_PATH, 'utf8'), hFree.context);
  const apiFree = hFree.document.documentElement[Symbol.for('agy.ui.qhub.v131')];
  t.after(() => apiFree.dispose());
  assert.equal(apiFree.getSecurityState().antiBusyActive, false, 'Free tier must NOT activate PRO Anti-Busy Shield');

  // Case B: Pro tier -> quest_enrollment_blocked_until skips unenrolled quests without calling /enroll, completes enrolled quest, renders .agy-qh-coolbar
  const futureIso = new Date(Date.now() + 3600 * 1000).toISOString();
  const qEnrolled = makeQuest('ab_enr', 'WATCH_VIDEO', 15, 'app-e', { enrolled: true });
  const qLocked = makeQuest('ab_lock', 'WATCH_VIDEO', 15, 'app-l', { enrolled: false });
  const hPro = createDiscordHarness({ initialQuests: [qLocked, qEnrolled] });
  hPro.window[Symbol.for('agy.ui.qhub.test_timings')] = {
    ...hPro.window[Symbol.for('agy.ui.qhub.test_timings')],
    antiBusyShield: true,
    antiBusyEnrollMs: 5,
    antiBusyWaveRestMs: 10,
  };
  hPro.window[Symbol.for('agy.ui.qhub.relay')] = {
    url: 'http://127.0.0.1:49999',
    token: 'tok',
    sec: { hwid: 'IDQH-0000-TEST-0000', pro: true, locked: false, strikes: 0, maxStrikes: 5, plan: 'PRO_LIFETIME', exp: 0, dailyCount: 0 },
  };
  let enrollCalls = 0;
  const origGet = hPro.api.get.bind(hPro.api);
  const origPost = hPro.api.post.bind(hPro.api);
  hPro.api.get = async (req) => {
    if (req.url === '/quests/@me') {
      const base = await origGet(req);
      return { ...base, body: { ...base.body, quest_enrollment_blocked_until: futureIso } };
    }
    return origGet(req);
  };
  hPro.api.post = async (req) => {
    if (req.url.includes('/enroll')) enrollCalls++;
    return origPost(req);
  };
  vm.runInContext(fs.readFileSync(HELPER_PATH, 'utf8'), hPro.context);
  const apiPro = hPro.document.documentElement[Symbol.for('agy.ui.qhub.v131')];
  t.after(() => apiPro.dispose());
  assert.equal(apiPro.getSecurityState().antiBusyActive, true, 'PRO tier with shield enabled must report antiBusyActive=true');

  apiPro.toggle();
  await apiPro.runAll();
  assert.equal(enrollCalls, 0, 'Must NOT call /enroll while Discord quest_enrollment_blocked_until is active');
  assert.ok(hPro.questMap.get('ab_enr')?.userStatus?.completedAt, 'Already-enrolled quest must still complete during cooldown');
  assert.ok(!hPro.questMap.get('ab_lock')?.userStatus?.completedAt, 'Unenrolled quest must wait until cooldown expires');
  assert.ok(apiPro.getSecurityState().discordCooldownUntil > Date.now(), 'discordCooldownUntil must be armed');
  const coolBar = hPro.document.getElementById('agy-qhub-panel').querySelector('.agy-qh-coolbar');
  assert.ok(coolBar && /Bạn bận rộn quá!/.test(coolBar.textContent), 'Cooldown warning banner must be rendered');
});

test('12. Free AdBreak loads CSP-safe loopback /ad/video blob, mounts <video>, and revokes objectURL on cleanup', async (t) => {
  const harness = createDiscordHarness({ initialQuests: [makeQuest('ad_vid', 'WATCH_VIDEO', 60)] });
  harness.window[Symbol.for('agy.ui.qhub.test_timings')] = {
    ...harness.window[Symbol.for('agy.ui.qhub.test_timings')],
    adBreakChance: 1.0,
    adBreakWaitMs: 120,
    adBreakCooldownMs: 5000,
    enableAdVideo: true,
  };
  harness.window[Symbol.for('agy.ui.qhub.relay')] = {
    url: 'http://127.0.0.1:49999',
    token: 'tok-vid',
    sec: { hwid: 'IDQH-0000-TEST-0000', pro: false, locked: false, strikes: 0, maxStrikes: 5, plan: 'FREE', exp: 0, dailyCount: 0 },
  };
  let createdUrls = 0;
  let revokedUrls = 0;
  let sawVideoEl = false;
  harness.context.URL = {
    createObjectURL() { createdUrls++; return 'blob:idqh-test-ad-1'; },
    revokeObjectURL(u) { if (u === 'blob:idqh-test-ad-1') revokedUrls++; },
  };
  harness.context.fetch = async (url, init) => {
    if (String(url).endsWith('/ad/video')) {
      assert.equal(init.headers['X-Agy-Relay-Token'], 'tok-vid');
      return { ok: true, status: 200, async blob() { return { size: 1024 }; } };
    }
    return { ok: true, status: 200, async json() { return { ok: true, hwid: 'IDQH-0000-TEST-0000', pro: false, locked: false, strikes: 0, maxStrikes: 5, plan: 'FREE', dailyCount: 0 }; } };
  };

  vm.runInContext(fs.readFileSync(HELPER_PATH, 'utf8'), harness.context);
  const api = harness.document.documentElement[Symbol.for('agy.ui.qhub.v131')];
  t.after(() => api.dispose());

  api.toggle();
  const runPromise = api.runAll();
  await new Promise((r) => setTimeout(r, 45));
  const panel = harness.document.getElementById('agy-qhub-panel');
  const vidEl = panel.querySelector('.agy-qh-ad-vid');
  if (vidEl) sawVideoEl = true;
  await runPromise;

  assert.equal(createdUrls, 1, 'Expected URL.createObjectURL called once for /ad/video blob');
  assert.equal(sawVideoEl, true, 'Expected .agy-qh-ad-vid <video> mounted during Free ad break');
  assert.equal(revokedUrls, 1, 'Expected URL.revokeObjectURL called on ad break completion');
});
