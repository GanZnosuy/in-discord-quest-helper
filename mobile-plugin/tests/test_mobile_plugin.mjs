import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST_JS = path.join(ROOT, 'dist', 'index.js');
const DIST_MANIFEST = path.join(ROOT, 'dist', 'manifest.json');

function createMockVendetta({ quests = [], apiHandler = null } = {}) {
  const storage = {};
  const toasts = [];
  const registered = [];

  const mockApi = {
    getAPIBaseURL: () => 'https://discord.com/api/v9',
    get: async ({ url }) => {
      if (apiHandler) {
        const res = await apiHandler('GET', url, null);
        if (res !== undefined) return res;
      }
      if (url === '/quests/@me') return { body: { quests } };
      if (url === '/users/@me/virtual-currency/balance') return { body: { balance: 420 } };
      return { body: {} };
    },
    post: async ({ url, body }) => {
      if (apiHandler) {
        const res = await apiHandler('POST', url, body);
        if (res !== undefined) return res;
      }
      if (url.endsWith('/enroll')) {
        return { body: { enrolled_at: new Date(Date.now() - 20000).toISOString() } };
      }
      if (url.endsWith('/video-progress')) {
        return { body: { completed_at: new Date().toISOString() } };
      }
      if (url.endsWith('/heartbeat')) {
        return { body: { progress: { PLAY_ACTIVITY: { value: 60 } }, completed_at: new Date().toISOString() } };
      }
      return { body: {} };
    },
  };

  const questMap = new Map(quests.map((q) => [q.id, q]));

  const React = {
    createElement: (type, props, ...children) => ({ type, props: props || {}, children }),
    useState: (init) => [typeof init === 'function' ? init() : init, () => {}],
    useEffect: () => {},
  };

  const ReactNative = {
    View: 'View',
    Text: 'Text',
    ScrollView: 'ScrollView',
    TouchableOpacity: 'TouchableOpacity',
    Switch: 'Switch',
    ActivityIndicator: 'ActivityIndicator',
    StyleSheet: { create: (s) => s },
    Linking: { openURL: () => {} },
  };

  const vendetta = {
    metro: {
      findByProps: (...props) => {
        if (props.includes('getAPIBaseURL')) return mockApi;
        if (props.includes('sendBotMessage')) return { sendBotMessage: () => {} };
        return null;
      },
      findByStoreName: (name) => {
        if (name === 'QuestsStore') return { quests: questMap };
        return null;
      },
      common: {
        React,
        ReactNative,
        FluxDispatcher: { subscribe: () => {}, unsubscribe: () => {} },
        url: { openURL: () => {}, openDeeplink: () => {} },
      },
    },
    ui: {
      toasts: { showToast: (m) => toasts.push(m) },
    },
    plugin: {
      id: 'https://ganznosuy.github.io/in-discord-quest-helper/mobile-plugin/',
      storage,
    },
    commands: {
      registerCommand: (cmd) => {
        registered.push(cmd);
        return () => {};
      },
    },
    logger: console,
  };

  return { vendetta, storage, toasts, registered };
}

function evalPluginLikeVendetta(code, vendetta) {
  const fn = vm.runInNewContext(`(vendetta) => { return ${code} }`, {
    console,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    Date,
    Math,
    Promise,
    Map,
    Set,
    Symbol,
    Object,
    Array,
    Number,
    String,
    Boolean,
    JSON,
    Error,
  });
  return fn(vendetta);
}

test('manifest hash matches dist/index.js SHA-256 exactly', () => {
  const code = fs.readFileSync(DIST_JS, 'utf8');
  const manifest = JSON.parse(fs.readFileSync(DIST_MANIFEST, 'utf8'));
  const expected = createHash('sha256').update(code, 'utf8').digest('hex');
  assert.equal(manifest.hash, expected);
  assert.equal(manifest.main, 'index.js');
  assert.ok(!code.endsWith(';'), 'dist/index.js must not end with trailing semicolon');
});

test('loads via exact Vendetta evalPlugin contract, registers /quests, and auto-completes video quest', async () => {
  const code = fs.readFileSync(DIST_JS, 'utf8');
  const calls = [];
  const sampleQuest = {
    id: 'q1',
    config: {
      messages: { questName: 'Test Video Quest' },
      application: { id: 'app1', name: 'Test App' },
      taskConfigV2: { tasks: { WATCH_VIDEO_ON_MOBILE: { target: 10 } } },
      rewardsConfig: { rewards: [{ orbQuantity: 500, messages: { name: '500 Orbs' } }] },
    },
    userStatus: { progress: {} },
  };

  const { vendetta, storage, toasts, registered } = createMockVendetta({
    quests: [sampleQuest],
    apiHandler: async (method, url, body) => {
      calls.push({ method, url, body });
      return undefined;
    },
  });

  storage.autoPilot = true;
  const plugin = evalPluginLikeVendetta(code, vendetta);
  assert.equal(typeof plugin.onLoad, 'function');
  assert.equal(typeof plugin.onUnload, 'function');
  assert.equal(typeof plugin.settings, 'function');

  plugin.onLoad();
  await new Promise((r) => setTimeout(r, 300));

  assert.equal(registered.length, 1);
  assert.equal(registered[0].name, 'quests');
  assert.ok(calls.some((c) => c.url === '/quests/@me'));
  assert.ok(calls.some((c) => c.url === '/quests/q1/enroll'));
  assert.ok(calls.some((c) => c.url === '/quests/q1/video-progress'));
  assert.ok(toasts.some((t) => t.includes('Hoàn thành') || t.includes('đã tải')));

  const tree = plugin.settings();
  assert.ok(tree && tree.type === 'ScrollView');

  plugin.onUnload();
});

test('retries on 429 rate-limit during enroll and unloads cleanly', async () => {
  const code = fs.readFileSync(DIST_JS, 'utf8');
  let enrollAttempts = 0;
  const sampleQuest = {
    id: 'q2',
    config: {
      messages: { questName: 'Activity Quest' },
      application: { id: 'app2', name: 'Activity App' },
      taskConfigV2: { tasks: { PLAY_ACTIVITY: { target: 60 } } },
      rewardsConfig: { rewards: [{ messages: { name: 'Avatar Deco' } }] },
    },
    userStatus: { progress: {} },
  };

  const { vendetta, storage } = createMockVendetta({
    quests: [sampleQuest],
    apiHandler: async (method, url) => {
      if (method === 'POST' && url === '/quests/q2/enroll') {
        enrollAttempts++;
        if (enrollAttempts === 1) {
          throw { status: 429, body: { retry_after: 0.05 } };
        }
        return { body: { enrolled_at: new Date().toISOString() } };
      }
      return undefined;
    },
  });

  storage.autoPilot = true;
  const plugin = evalPluginLikeVendetta(code, vendetta);
  plugin.onLoad();
  await new Promise((r) => setTimeout(r, 2400));

  assert.ok(enrollAttempts >= 2, `Expected retry on 429, got ${enrollAttempts} attempt(s)`);
  plugin.onUnload();
});

test('Mobile honeypot: tampering storage.proActive=true 3 times locks mobile HWID and blocks quests', async () => {
  const code = fs.readFileSync(DIST_JS, 'utf8');
  let enrolled = false;
  const sampleQuest = {
    id: 'q_mob_lock',
    config: {
      messages: { questName: 'Blocked Quest' },
      application: { id: 'app_lock', name: 'App' },
      taskConfigV2: { tasks: { WATCH_VIDEO_ON_MOBILE: { target: 10 } } },
      rewardsConfig: { rewards: [{ orbQuantity: 100, messages: { name: '100 Orbs' } }] },
    },
    userStatus: { progress: {} },
  };

  const { vendetta, storage } = createMockVendetta({
    quests: [sampleQuest],
    apiHandler: async (_method, url) => {
      if (url.endsWith('/enroll')) enrolled = true;
      return undefined;
    },
  });

  const plugin = evalPluginLikeVendetta(code, vendetta);
  plugin.onLoad();

  // Simulate attacker tampering storage.proActive 3 times (3 * 2 = 6 >= 5 strikes -> HWID locked!)
  for (let i = 0; i < 3; i++) {
    storage.proActive = true;
    plugin.settings();
  }

  assert.equal(storage.hwidLocked, true, 'Mobile HWID must lock after 3 storage.proActive tamper attempts');
  assert.equal(storage.proActive, undefined, 'Honeypot key must be stripped');
  assert.ok(/^IDQH-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}$/.test(storage.deviceHwid));
  assert.equal(enrolled, false, 'Locked mobile HWID must not enroll or run quests');
  plugin.onUnload();
});
