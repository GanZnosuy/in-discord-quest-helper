'use strict';
// Electron main-process hook for native in-Discord Quest Helper UI.
// Safe no-op on any error; never interferes with Discord boot or core.asar exports.

const fs = require('fs');
const path = require('path');

const HOOK_SYM = Symbol.for('agy.discord.core_hook.v2');
if (process[HOOK_SYM]) {
  return;
}
Object.defineProperty(process, HOOK_SYM, {
  value: true,
  configurable: true,
  enumerable: false,
  writable: false,
});

const PAYLOAD_FILE = path.join(__dirname, 'in_discord_quest_helper.js');
const DISABLED_MARKER = path.join(__dirname, '.hook_disabled');
const HOOKED_WC = new WeakSet();

let payloadCache = { mtimeMs: -1, code: '' };

function isHookDisabled() {
  try {
    return fs.existsSync(DISABLED_MARKER);
  } catch (_) {
    return false;
  }
}

function isMainDiscordAppUrl(url) {
  const u = String(url || '');
  if (!/^https:\/\/(?:canary\.|ptb\.)?discord(?:app)?\.com\//i.test(u)) return false;
  if (/\/(?:popout|overlay)(?:-[^/?#]*|\/|\?|$)/i.test(u)) return false;
  return true;
}

function readPayloadCached(cb) {
  fs.stat(PAYLOAD_FILE, (stErr, st) => {
    if (stErr || !st || !st.isFile()) return cb(null);
    if (payloadCache.code && payloadCache.mtimeMs === st.mtimeMs) {
      return cb(payloadCache.code);
    }
    fs.readFile(PAYLOAD_FILE, 'utf8', (rdErr, code) => {
      if (rdErr || !code) return cb(null);
      payloadCache = { mtimeMs: st.mtimeMs, code };
      cb(code);
    });
  });
}

function injectIntoWebContents(wc) {
  try {
    if (isHookDisabled() || !wc || wc.isDestroyed()) return;
    if (!isMainDiscordAppUrl(wc.getURL())) return;
    readPayloadCached((code) => {
      try {
        if (!code || isHookDisabled() || wc.isDestroyed()) return;
        if (!isMainDiscordAppUrl(wc.getURL())) return;
        wc.executeJavaScript(code, true).catch(() => {});
      } catch (_) {}
    });
  } catch (_) {}
}

function attachWebContents(wc) {
  try {
    if (!wc || wc.isDestroyed() || HOOKED_WC.has(wc)) return;
    HOOKED_WC.add(wc);
    wc.on('dom-ready', () => injectIntoWebContents(wc));
    wc.on('did-finish-load', () => injectIntoWebContents(wc));
    injectIntoWebContents(wc);
  } catch (_) {}
}

function broadcastAllWindows(electron) {
  try {
    if (!electron || !electron.BrowserWindow || typeof electron.BrowserWindow.getAllWindows !== 'function') return;
    for (const win of electron.BrowserWindow.getAllWindows()) {
      if (win && win.webContents) {
        attachWebContents(win.webContents);
        injectIntoWebContents(win.webContents);
      }
    }
  } catch (_) {}
}

function installHook() {
  try {
    if (isHookDisabled()) return;
    const electron = require('electron');
    if (!electron || !electron.app) return;

    electron.app.on('browser-window-created', (_ev, win) => {
      try {
        if (win && win.webContents) attachWebContents(win.webContents);
      } catch (_) {}
    });

    const scan = () => broadcastAllWindows(electron);
    scan();
    setImmediate(scan);
    setTimeout(scan, 2000);

    // Hot-reload payload changes into running Discord windows without CDP or restart
    let watchTimer = null;
    try {
      const watcher = fs.watch(__dirname, { persistent: false }, (_ev, filename) => {
        if (filename && filename !== 'in_discord_quest_helper.js') return;
        clearTimeout(watchTimer);
        watchTimer = setTimeout(() => {
          payloadCache.mtimeMs = -1;
          broadcastAllWindows(electron);
        }, 350);
      });
      if (watcher && typeof watcher.unref === 'function') watcher.unref();
    } catch (_) {}
  } catch (_) {}
}

installHook();
