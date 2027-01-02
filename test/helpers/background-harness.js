'use strict';
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { webcrypto: crypto } = require('node:crypto');
const ROOT = path.resolve(__dirname, '../..');
function event() {
  const listeners = new Set();
  return { addListener: fn => listeners.add(fn), removeListener: fn => listeners.delete(fn),
    emit: (...args) => [...listeners].map(fn => fn(...args)) };
}
function createBackgroundHarness(options = {}) {
  let now = options.now ?? 10000;
  let sequence = 0;
  const timers = new Map();
  const setTimeoutMock = (fn, delay = 0) => { const id = ++sequence; timers.set(id, { fn, at: now + delay }); return id; };
  const tabs = new Map((options.tabs || []).map(tab => [tab.id, { ...tab }]));
  const writes = [];
  const calls = { injections: [], captures: [], activations: [], windows: [] };
  const data = { sync: { ...options.settings }, local: { ...options.local }, session: { ...options.session } };
  const storage = {};
  for (const area of ['sync', 'local', 'session']) storage[area] = {
    get: (keys, cb) => cb({ ...data[area] }),
    set: (values, cb) => { Object.assign(data[area], values); writes.push({ area, values }); if (cb) cb(); },
    remove: (key, cb) => { (Array.isArray(key) ? key : [key]).forEach(k => delete data[area][k]); if (cb) cb(); }
  };
  storage.onChanged = event();
  const chrome = {
    runtime: { id: 'test-extension', lastError: null, getURL: file => 'chrome-extension://test-extension/' + file,
      onMessage: event(), onConnect: event(), onInstalled: event(), onStartup: event() },
    storage,
    commands: { onCommand: event(), getAll: cb => cb([{ name: 'show-tab-switcher', shortcut: 'Alt+Q' }]) },
    scripting: { executeScript: (options, cb) => { calls.injections.push(options); cb([{ result: { ok: true, open: false, committed: false, expiresAt: now + 2000, hiddenExistingHost: false, captureWasActive: true } }]); } },
    tabs: {
      onActivated: event(), onUpdated: event(), onRemoved: event(),
      query: (query, cb) => cb([...tabs.values()].filter(tab =>
        (query.windowId === undefined || tab.windowId === query.windowId) &&
        (query.active === undefined || tab.active === query.active) &&
        (query.windowType === undefined || (tab.windowType || 'normal') === query.windowType))),
      get: (id, cb) => cb(tabs.get(id)),
      update: (id, values, cb) => { calls.activations.push(id); Object.assign(tabs.get(id) || {}, values); if (cb) cb(tabs.get(id)); },
      remove: (id, cb) => { tabs.delete(id); if (cb) cb(); },
      sendMessage: (id, payload, optionsOrCb, maybeCb) => {
        const cb = typeof optionsOrCb === 'function' ? optionsOrCb : maybeCb;
        if (typeof cb === 'function') {
          cb({ ok: true, open: false, committed: false, expiresAt: now + 2000, hiddenExistingHost: false, captureWasActive: true });
        }
      },
      captureVisibleTab: (id, opts, cb) => { calls.captures.push(id); cb('data:image/jpeg;base64,TEST'); }
    },
    windows: { WINDOW_ID_NONE: -1, onFocusChanged: event(), onRemoved: event(),
      update: (id, values, cb) => { if (cb) cb({ id }); },
      create: (opts, cb) => {
        calls.windows.push(opts);
        const popupTab = {
          id: 500,
          windowId: 100,
          windowType: 'popup',
          url: chrome.runtime.getURL((opts && opts.url) || 'pages/switcher-host.html')
        };
        connectExtensionPagePort(popupTab);
        cb({ id: 100, tabs: [popupTab] });
      },
      remove: (id, cb) => { if (cb) cb(); } }
  };
  function connectExtensionPagePort(tab, onRequest) {
    const portUrl = (tab && tab.url) || 'chrome-extension://test-extension/pages/switcher-host.html';
    const onMessage = event();
    const onDisconnect = event();
    const deliverResponse = (req, res) => {
      if (req && typeof req.requestId === 'number' && res && typeof res === 'object') {
        onMessage.emit({
          action: 'tabSwitcherExtensionPageResponse',
          requestId: req.requestId,
          tabId: tab.id,
          ok: Boolean(res.ok),
          reason: res.reason || '',
          advanced: typeof res.advanced === 'boolean' ? res.advanced : null,
          committed: typeof res.committed === 'boolean' ? res.committed : null,
          open: typeof res.open === 'boolean' ? res.open : null,
          suppressed: Boolean(res.suppressed),
          expiresAt: Number.isFinite(res.expiresAt) ? res.expiresAt : null,
          hiddenExistingHost: Boolean(res.hiddenExistingHost),
          captureWasActive: Boolean(res.captureWasActive),
          skipped: Boolean(res.skipped)
        });
      }
    };
    const port = {
      name: 'lumno-tab-switcher-extension-page',
      sender: { tab, url: portUrl },
      onMessage,
      onDisconnect,
      postMessage: (req) => {
        const res = onRequest ? onRequest(req) : { ok: true, open: false, advanced: false, committed: false };
        if (res && typeof res.then === 'function') {
          res.then((resolved) => deliverResponse(req, resolved));
        } else {
          deliverResponse(req, res);
        }
      },
      disconnect: () => onDisconnect.emit()
    };
    chrome.runtime.onConnect.emit(port);
    return port;
  }
  if (options.configure) options.configure(chrome, { setTimeout: setTimeoutMock, calls, tabs, connectExtensionPagePort });
  class ClockDate extends Date { constructor(...args) { super(...(args.length ? args : [now])); } static now() { return now; } }
  const vmGlobals = { chrome, console: { info() {}, warn() {}, error() {} }, URL, crypto, btoa,
    Date: ClockDate, setTimeout: setTimeoutMock, clearTimeout: id => timers.delete(id) };
  if (typeof options.fetch === 'function') {
    vmGlobals.fetch = options.fetch;
  }
  const context = vm.createContext(vmGlobals);
  context.importScripts = (...urls) => urls.forEach(url => {
    const file = url.replace('chrome-extension://test-extension/', '');
    vm.runInContext(fs.readFileSync(path.join(ROOT, file), 'utf8'), context, { filename: file });
  });
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'background/main.js'), 'utf8'), context, { filename: 'background/main.js' });
  const run = code => vm.runInContext(code, context);
  const flush = async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); };
  async function tick(ms) {
    await flush();
    const target = now + ms;
    while (true) {
      const next = [...timers.entries()].filter(([, t]) => t.at <= target).sort((a, b) => a[1].at - b[1].at)[0];
      if (!next) break;
      now = next[1].at; timers.delete(next[0]); next[1].fn(); await flush();
    }
    now = target; await flush();
  }
  function message(request, sender = {}) {
    return new Promise(resolve => chrome.runtime.onMessage.emit(request, sender, resolve));
  }
  return { chrome, context, run, flush, tick, message, connectExtensionPagePort, calls, tabs, data, writes, timers };
}
module.exports = { createBackgroundHarness };
