'use strict';

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { performance } = require('node:perf_hooks');
const { webcrypto: crypto } = require('node:crypto');
const { computeStats } = require('./benchmark-stats');

const HOST_ID = '_quickswitch_tab_switcher_host_2026_unique_';

function createEvent() {
  const listeners = new Set();
  return {
    addListener: (fn) => listeners.add(fn),
    removeListener: (fn) => listeners.delete(fn),
    emit: (...args) => [...listeners].map((fn) => fn(...args))
  };
}

function createMockElement(tagName) {
  const children = [];
  const listeners = new Map();
  const el = {
    tagName: (tagName || 'div').toUpperCase(),
    id: '',
    className: '',
    textContent: '',
    dataset: {},
    style: {
      getPropertyValue(prop) { return el.style[prop] || ''; },
      getPropertyPriority() { return ''; },
      setProperty(prop, val) { el.style[prop] = val; },
      removeProperty(prop) { delete el.style[prop]; }
    },
    classList: {
      add(cls) {
        const set = new Set(String(el.className || '').split(/\s+/).filter(Boolean));
        set.add(cls);
        el.className = Array.from(set).join(' ');
      },
      remove(cls) {
        const set = new Set(String(el.className || '').split(/\s+/).filter(Boolean));
        set.delete(cls);
        el.className = Array.from(set).join(' ');
      },
      contains(cls) {
        return String(el.className || '').split(/\s+/).includes(cls);
      }
    },
    setAttribute(k, v) { el[k] = v; },
    getAttribute(k) { return el[k] !== undefined ? el[k] : null; },
    hasAttribute(k) { return k in el; },
    removeAttribute(k) { delete el[k]; },
    get firstChild() { return children.length > 0 ? children[0] : null; },
    querySelector() { return null; },
    querySelectorAll() { return []; },
    appendChild(child) {
      if (child.parentNode && typeof child.parentNode.removeChild === 'function') {
        child.parentNode.removeChild(child);
      }
      children.push(child);
      child.parentNode = el;
      return child;
    },
    removeChild(child) {
      const idx = children.indexOf(child);
      if (idx !== -1) {
        children.splice(idx, 1);
        child.parentNode = null;
      }
      return child;
    },
    remove() {
      if (el.parentNode && typeof el.parentNode.removeChild === 'function') {
        el.parentNode.removeChild(el);
      }
    },
    get isConnected() {
      let curr = el;
      while (curr) {
        if (curr.tagName === 'HTML') return true;
        curr = curr.parentNode || curr.host;
      }
      return false;
    },
    attachShadow() {
      const shadowRoot = createMockElement('shadow-root');
      shadowRoot.host = el;
      shadowRoot.parentNode = el;
      el.shadowRoot = shadowRoot;
      return shadowRoot;
    },
    addEventListener(type, listener) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(listener);
    },
    removeEventListener(type, listener) {
      const list = listeners.get(type);
      if (list) {
        const idx = list.indexOf(listener);
        if (idx !== -1) list.splice(idx, 1);
      }
    },
    dispatchEvent(event) {
      const list = listeners.get(event && event.type);
      if (list) list.forEach((l) => l(event));
    },
    focus() {},
    getBoundingClientRect() { return { top: 0, left: 0, width: 200, height: 120, right: 200, bottom: 120 }; },
    children,
    parentNode: null
  };
  return el;
}

function createPageSandbox(sendMessageMock) {
  const rootEl = createMockElement('html');
  const bodyEl = createMockElement('body');
  rootEl.appendChild(bodyEl);

  const windowListeners = new Map();
  const mockWindow = {
    focus() {},
    addEventListener(type, listener, useCapture) {
      if (!windowListeners.has(type)) windowListeners.set(type, []);
      windowListeners.get(type).push({ listener, useCapture });
    },
    removeEventListener(type, listener) {
      const list = windowListeners.get(type);
      if (list) {
        const idx = list.findIndex((item) => item.listener === listener);
        if (idx !== -1) list.splice(idx, 1);
      }
    },
    dispatchWindowEvent(event) {
      const list = windowListeners.get(event && event.type);
      if (list) list.forEach(({ listener }) => listener(event));
    },
    getComputedStyle() {
      return { getPropertyValue: () => '', colorScheme: 'light' };
    },
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    requestAnimationFrame: (fn) => setTimeout(fn, 0),
    cancelAnimationFrame: (id) => clearTimeout(id),
    setTimeout,
    clearTimeout
  };

  const mockDoc = {
    defaultView: mockWindow,
    hasFocus: () => true,
    fullscreenElement: null,
    activeElement: null,
    documentElement: rootEl,
    body: bodyEl,
    createElement: (tag) => createMockElement(tag),
    getElementById: (id) => rootEl.children.find((c) => c.id === id) || null,
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener() {},
    removeEventListener() {}
  };

  const mockChrome = {
    runtime: {
      id: 'bench-extension',
      lastError: null,
      sendMessage: sendMessageMock || ((msg, cb) => { if (cb) cb({ ok: true }); })
    }
  };

  const sandbox = {
    window: mockWindow,
    document: mockDoc,
    chrome: mockChrome,
    console: { info() {}, warn() {}, error() {}, log() {} },
    URL,
    setTimeout,
    clearTimeout,
    Date,
    Math,
    Number,
    String,
    Boolean,
    Array,
    Set,
    Map,
    Object
  };
  vm.createContext(sandbox);
  return { sandbox, rootEl, mockWindow, mockDoc, mockChrome };
}

function generateTabs(count, options = {}) {
  const tabs = [];
  const restrictedActive = Boolean(options.restrictedActive);
  const now = Date.now();
  for (let i = 0; i < count; i += 1) {
    const id = i + 1;
    const isActive = i === 0;
    const url = (isActive && restrictedActive)
      ? 'chrome://settings/appearance'
      : `https://site-${i % 40}.example.com/section/${i}?tab=${id}&ref=bench`;
    tabs.push({
      id,
      windowId: 1,
      active: isActive,
      status: 'complete',
      pinned: i < 2,
      incognito: false,
      windowType: 'normal',
      url,
      title: `Page ${id} - Benchmark Site ${i % 40}`,
      favIconUrl: '',
      lastAccessed: now - i * 1000
    });
  }
  return tabs;
}

function createFakeFaviconPngBytes() {
  // Minimal valid 1x1 PNG bytes
  return Uint8Array.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
    0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
    0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41,
    0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
    0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00,
    0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
    0x42, 0x60, 0x82
  ]).buffer;
}

function loadBackgroundContext(repoDir, config = {}) {
  const fileCache = new Map();
  const readFile = (relPath) => {
    if (!fileCache.has(relPath)) {
      fileCache.set(relPath, fs.readFileSync(path.join(repoDir, relPath), 'utf8'));
    }
    return fileCache.get(relPath);
  };

  const tabs = new Map((config.tabs || []).map((t) => [t.id, { ...t }]));
  const data = {
    sync: { ...(config.settings || {}) },
    local: { ...(config.local || {}) },
    session: { ...(config.session || {}) }
  };

  const writes = [];
  const metrics = {
    executeScriptCalls: 0,
    sendMessageCalls: 0,
    fetchCalls: 0
  };

  const delays = config.delays || {};
  const schedule = (ms, fn) => {
    if (ms && ms > 0) {
      setTimeout(fn, ms);
    } else {
      queueMicrotask(fn);
    }
  };

  const storage = {};
  for (const area of ['sync', 'local', 'session']) {
    storage[area] = {
      get: (keys, cb) => {
        schedule(delays.storageGet || 0, () => cb({ ...data[area] }));
      },
      set: (values, cb) => {
        const bytes = Buffer.byteLength(JSON.stringify(values), 'utf8');
        const keysCount = Object.keys(values || {}).length;
        Object.assign(data[area], values);
        writes.push({ area, bytes, keysCount, keys: Object.keys(values || {}) });
        schedule(delays.storageSet || 0, () => { if (cb) cb(); });
      },
      remove: (key, cb) => {
        (Array.isArray(key) ? key : [key]).forEach((k) => delete data[area][k]);
        schedule(delays.storageRemove || 0, () => { if (cb) cb(); });
      }
    };
  }
  storage.onChanged = createEvent();

  let panelInjectedInActiveTab = false;
  let page = null;
  let onHostMounted = null;

  const chrome = {
    runtime: {
      id: 'bench-extension',
      lastError: null,
      getURL: (file) => 'chrome-extension://bench-extension/' + file,
      onMessage: createEvent(),
      onConnect: createEvent(),
      onInstalled: createEvent(),
      onStartup: createEvent()
    },
    storage,
    commands: {
      onCommand: createEvent(),
      getAll: (cb) => {
        schedule(delays.commandsGetAll || 0, () => cb([{ name: 'show-tab-switcher', shortcut: 'Alt+Q' }]));
      }
    },
    scripting: {
      executeScript: (options, cb) => {
        metrics.executeScriptCalls += 1;
        const isFiles = Array.isArray(options.files) && options.files.length > 0;
        const delay = isFiles ? (delays.executeScriptFiles || 0) : (delays.executeScriptFunc || 0);
        schedule(delay, () => {
          if (config.onExecuteScript) {
            config.onExecuteScript(options, cb, chrome);
            return;
          }
          if (page && isFiles) {
            for (const file of options.files) {
              vm.runInContext(readFile(file), page.sandbox, { filename: file });
            }
            if (options.files.includes('content/panel.js')) {
              panelInjectedInActiveTab = true;
            }
          }
          let result = { ok: true };
          if (page && options.func) {
            page.sandbox.scriptArgs = options.args || [];
            result = vm.runInContext('(' + options.func.toString() + ')(...scriptArgs)', page.sandbox);
          }
          if (onHostMounted && page && page.rootEl.children.some((c) => c.id === HOST_ID)) {
            const cbMount = onHostMounted;
            onHostMounted = null;
            cbMount();
          }
          cb([{ result: result || { ok: true } }]);
        });
      }
    },
    tabs: {
      onActivated: createEvent(),
      onUpdated: createEvent(),
      onRemoved: createEvent(),
      query: (query, cb) => {
        schedule(delays.tabsQuery || 0, () => {
          const result = [...tabs.values()].filter((tab) =>
            (query.windowId === undefined || tab.windowId === query.windowId) &&
            (query.active === undefined || tab.active === query.active) &&
            (query.windowType === undefined || (tab.windowType || 'normal') === query.windowType)
          );
          cb(result);
        });
      },
      get: (id, cb) => {
        schedule(delays.tabsGet || 0, () => cb(tabs.get(id)));
      },
      getZoom: (id, cb) => {
        schedule(delays.tabsGetZoom || 0, () => cb(1));
      },
      update: (id, values, cb) => {
        Object.assign(tabs.get(id) || {}, values);
        schedule(0, () => { if (cb) cb(tabs.get(id)); });
      },
      remove: (id, cb) => {
        tabs.delete(id);
        schedule(0, () => { if (cb) cb(); });
      },
      sendMessage: (tabId, request, optionsOrCb, maybeCb) => {
        const cb = typeof optionsOrCb === 'function' ? optionsOrCb : maybeCb;
        metrics.sendMessageCalls += 1;
        schedule(delays.tabsSendMessage || 0, () => {
          if (config.onSendMessage) {
            config.onSendMessage(tabId, request, cb, chrome);
            return;
          }
          if (!panelInjectedInActiveTab || !page || typeof page.sandbox.window._quickswitch_handleTabSwitcherHostMessage_2026_unique_ !== 'function') {
            chrome.runtime.lastError = { message: 'Could not establish connection. Receiving end does not exist.' };
            cb(undefined);
            chrome.runtime.lastError = null;
            return;
          }
          const response = page.sandbox.window._quickswitch_handleTabSwitcherHostMessage_2026_unique_(request);
          if (onHostMounted && page.rootEl.children.some((c) => c.id === HOST_ID)) {
            const cbMount = onHostMounted;
            onHostMounted = null;
            cbMount();
          }
          cb(response);
        });
      },
      captureVisibleTab: (_winId, _opts, cb) => {
        schedule(0, () => cb('data:image/jpeg;base64,TEST'));
      }
    },
    windows: {
      WINDOW_ID_NONE: -1,
      onFocusChanged: createEvent(),
      onRemoved: createEvent(),
      update: (id, _values, cb) => { if (cb) cb({ id }); },
      create: (_opts, cb) => { if (cb) cb({ id: 100, tabs: [] }); },
      remove: (_id, cb) => { if (cb) cb(); }
    }
  };

  const pngBytes = createFakeFaviconPngBytes();
  const mockFetch = async () => {
    metrics.fetchCalls += 1;
    const delay = delays.faviconFetch || 0;
    if (delay > 0) {
      await new Promise((r) => setTimeout(r, delay));
    }
    return {
      ok: true,
      headers: { get: (k) => (String(k).toLowerCase() === 'content-type' ? 'image/png' : null) },
      arrayBuffer: async () => pngBytes.slice(0)
    };
  };

  const vmGlobals = {
    chrome,
    console: { info() {}, warn() {}, error() {}, log() {} },
    URL,
    crypto,
    btoa,
    fetch: mockFetch,
    Date,
    setTimeout,
    clearTimeout
  };
  const context = vm.createContext(vmGlobals);
  context.importScripts = (...urls) => {
    for (const url of urls) {
      const file = url.replace('chrome-extension://bench-extension/', '');
      vm.runInContext(readFile(file), context, { filename: file });
    }
  };
  vm.runInContext(readFile('background/main.js'), context, { filename: 'background/main.js' });

  const activeTab = [...tabs.values()].find((t) => t.active) || [...tabs.values()][0];
  page = createPageSandbox((request, cb) => {
    chrome.runtime.onMessage.emit(request, { tab: activeTab }, cb || (() => {}));
  });

  const run = (code) => vm.runInContext(code, context);
  const waitForMount = () => new Promise((resolve, reject) => {
    if (page.rootEl.children.some((c) => c.id === HOST_ID)) {
      resolve();
      return;
    }
    const timer = setTimeout(() => reject(new Error('Timed out waiting for panel host mount')), 3000);
    onHostMounted = () => {
      clearTimeout(timer);
      resolve();
    };
  });

  const closePanel = async () => {
    if (!page.rootEl.children.some((c) => c.id === HOST_ID)) return;
    page.mockWindow.dispatchWindowEvent({
      type: 'keydown',
      key: 'Escape',
      isTrusted: true,
      preventDefault() {},
      stopPropagation() {}
    });
    // Force immediate removal of host element if fade-out timer is still pending
    await new Promise((r) => setTimeout(r, 25));
    const host = page.rootEl.children.find((c) => c.id === HOST_ID);
    if (host) host.remove();
    // Reset session coordinator host state cleanly if needed
    run('if (typeof sessionCoordinator !== "undefined" && sessionCoordinator.clearHostForWindow) sessionCoordinator.clearHostForWindow(1);');
    await new Promise((r) => setTimeout(r, 5));
  };

  const resetForCold = () => {
    panelInjectedInActiveTab = false;
    page = createPageSandbox((request, cb) => {
      chrome.runtime.onMessage.emit(request, { tab: activeTab }, cb || (() => {}));
    });
    run(`
      if (typeof panelInjectedTabIds !== 'undefined') panelInjectedTabIds.clear();
      if (typeof keyObserverInjectedTabIds !== 'undefined') keyObserverInjectedTabIds.clear();
      if (typeof faviconDataUrlCache !== 'undefined') faviconDataUrlCache.clear();
      if (typeof faviconFetchInFlight !== 'undefined') faviconFetchInFlight.clear();
      if (typeof sessionCoordinator !== 'undefined' && sessionCoordinator.clearHostForWindow) sessionCoordinator.clearHostForWindow(1);
    `);
  };

  return {
    chrome,
    context,
    page: () => page,
    run,
    writes,
    metrics,
    waitForMount,
    closePanel,
    resetForCold,
    readFile
  };
}

// Measure deterministic IPC wave count for a given open scenario (cold/warm)
async function measureIpcWaves(repoDir, tabCount, warm) {
  const tabs = generateTabs(tabCount);
  let pendingWave = [];
  const enqueue = (fn) => pendingWave.push(fn);

  const fileCache = new Map();
  const readFile = (relPath) => {
    if (!fileCache.has(relPath)) {
      fileCache.set(relPath, fs.readFileSync(path.join(repoDir, relPath), 'utf8'));
    }
    return fileCache.get(relPath);
  };

  const tabMap = new Map(tabs.map((t) => [t.id, { ...t }]));
  const data = { sync: {}, local: {}, session: {} };
  const storage = {};
  for (const area of ['sync', 'local', 'session']) {
    storage[area] = {
      get: (_keys, cb) => enqueue(() => cb({ ...data[area] })),
      set: (values, cb) => { Object.assign(data[area], values); if (cb) enqueue(() => cb()); },
      remove: (key, cb) => { (Array.isArray(key) ? key : [key]).forEach((k) => delete data[area][k]); if (cb) enqueue(() => cb()); }
    };
  }
  storage.onChanged = createEvent();

  let panelInjected = false;
  let page = null;

  const chrome = {
    runtime: {
      id: 'bench-extension',
      lastError: null,
      getURL: (file) => 'chrome-extension://bench-extension/' + file,
      onMessage: createEvent(),
      onConnect: createEvent(),
      onInstalled: createEvent(),
      onStartup: createEvent()
    },
    storage,
    commands: {
      onCommand: createEvent(),
      getAll: (cb) => enqueue(() => cb([{ name: 'show-tab-switcher', shortcut: 'Alt+Q' }]))
    },
    scripting: {
      executeScript: (options, cb) => enqueue(() => {
        if (options.files) {
          for (const file of options.files) {
            vm.runInContext(readFile(file), page.sandbox, { filename: file });
          }
          if (options.files.includes('content/panel.js')) panelInjected = true;
        }
        let result = { ok: true };
        if (options.func) {
          page.sandbox.scriptArgs = options.args || [];
          result = vm.runInContext('(' + options.func.toString() + ')(...scriptArgs)', page.sandbox);
        }
        cb([{ result: result || { ok: true } }]);
      })
    },
    tabs: {
      onActivated: createEvent(),
      onUpdated: createEvent(),
      onRemoved: createEvent(),
      query: (query, cb) => enqueue(() => cb([...tabMap.values()].filter((tab) =>
        (query.windowId === undefined || tab.windowId === query.windowId) &&
        (query.active === undefined || tab.active === query.active) &&
        (query.windowType === undefined || (tab.windowType || 'normal') === query.windowType)
      ))),
      get: (id, cb) => enqueue(() => cb(tabMap.get(id))),
      getZoom: (_id, cb) => enqueue(() => cb(1)),
      update: (id, values, cb) => { Object.assign(tabMap.get(id) || {}, values); if (cb) cb(tabMap.get(id)); },
      remove: (id, cb) => { tabMap.delete(id); if (cb) cb(); },
      sendMessage: (_id, request, optionsOrCb, maybeCb) => {
        const cb = typeof optionsOrCb === 'function' ? optionsOrCb : maybeCb;
        return enqueue(() => {
          if (!panelInjected || typeof page.sandbox.window._quickswitch_handleTabSwitcherHostMessage_2026_unique_ !== 'function') {
            chrome.runtime.lastError = { message: 'Could not establish connection. Receiving end does not exist.' };
            cb(undefined);
            chrome.runtime.lastError = null;
            return;
          }
          cb(page.sandbox.window._quickswitch_handleTabSwitcherHostMessage_2026_unique_(request));
        });
      },
      captureVisibleTab: (_id, _opts, cb) => cb('data:image/jpeg;base64,TEST')
    },
    windows: {
      WINDOW_ID_NONE: -1,
      onFocusChanged: createEvent(),
      onRemoved: createEvent(),
      update: (id, _v, cb) => { if (cb) cb({ id }); },
      create: (_o, cb) => { if (cb) cb({ id: 100, tabs: [] }); },
      remove: (_id, cb) => { if (cb) cb(); }
    }
  };

  const pngBytes = createFakeFaviconPngBytes();
  const mockFetch = async () => ({
    ok: true,
    headers: { get: () => 'image/png' },
    arrayBuffer: async () => pngBytes.slice(0)
  });

  const context = vm.createContext({
    chrome,
    console: { info() {}, warn() {}, error() {}, log() {} },
    URL,
    crypto,
    btoa,
    fetch: mockFetch,
    Date,
    setTimeout,
    clearTimeout
  });
  context.importScripts = (...urls) => {
    for (const url of urls) {
      const file = url.replace('chrome-extension://bench-extension/', '');
      vm.runInContext(readFile(file), context, { filename: file });
    }
  };
  vm.runInContext(readFile('background/main.js'), context, { filename: 'background/main.js' });

  const activeTab = tabs[0];
  page = createPageSandbox((request, cb) => {
    chrome.runtime.onMessage.emit(request, { tab: activeTab }, cb || (() => {}));
  });

  const flushMicrotasks = async () => {
    for (let i = 0; i < 40; i += 1) await Promise.resolve();
  };

  const drain = async () => {
    await flushMicrotasks();
    let wave = 0;
    let renderWave = null;
    while (pendingWave.length > 0) {
      wave += 1;
      const batch = pendingWave.splice(0, pendingWave.length);
      for (const fn of batch) fn();
      await flushMicrotasks();
      if (renderWave === null && page.rootEl.children.some((c) => c.id === HOST_ID)) {
        renderWave = wave;
      }
    }
    return renderWave || wave;
  };

  // Drain startup calls
  await drain();

  if (warm) {
    chrome.commands.onCommand.emit('show-tab-switcher');
    await drain();
    const host = page.rootEl.children.find((c) => c.id === HOST_ID);
    if (host) host.remove();
    vm.runInContext('if (typeof sessionCoordinator !== "undefined") sessionCoordinator.clearHostForWindow(1);', context);
    await drain();
  }

  chrome.commands.onCommand.emit('show-tab-switcher');
  return drain();
}

async function benchPanelOpen(repoDir, options) {
  const tabCounts = [20, 100, 500];
  const realisticIters = options.realisticIterations || 7;
  const zeroIters = options.zeroIterations || 25;

  const baseRealisticDelays = {
    tabsQuery: 4,
    commandsGetAll: 2,
    storageGet: 2,
    tabsGetZoom: 2,
    tabsSendMessage: 4,
    executeScriptFiles: 12,
    executeScriptFunc: 5
  };

  const realistic = {
    warm: {},
    coldTypicalFavicon: {},
    coldSlowFavicon: {}
  };
  const zeroLatency = {
    warm: {},
    cold: {}
  };

  for (const tabCount of tabCounts) {
    const warmWaves = await measureIpcWaves(repoDir, tabCount, true);
    const coldWaves = await measureIpcWaves(repoDir, tabCount, false);

    // 1. Realistic Warm
    {
      const h = loadBackgroundContext(repoDir, {
        tabs: generateTabs(tabCount),
        delays: { ...baseRealisticDelays, faviconFetch: 40 }
      });
      // Initial warmup open (populates panel + favicon cache)
      const mountP = h.waitForMount();
      h.chrome.commands.onCommand.emit('show-tab-switcher');
      await mountP;
      await h.closePanel();

      const samples = [];
      for (let i = 0; i < realisticIters; i += 1) {
        const p = h.waitForMount();
        const t0 = performance.now();
        h.chrome.commands.onCommand.emit('show-tab-switcher');
        await p;
        samples.push(performance.now() - t0);
        await h.closePanel();
      }
      realistic.warm[String(tabCount)] = { latency: computeStats(samples), waves: warmWaves };
    }

    // 2. Realistic Cold (40ms typical favicon fetch)
    {
      const h = loadBackgroundContext(repoDir, {
        tabs: generateTabs(tabCount),
        delays: { ...baseRealisticDelays, faviconFetch: 40 }
      });
      await new Promise((r) => setTimeout(r, 20));
      const samples = [];
      for (let i = 0; i < realisticIters; i += 1) {
        h.resetForCold();
        const p = h.waitForMount();
        const t0 = performance.now();
        h.chrome.commands.onCommand.emit('show-tab-switcher');
        await p;
        samples.push(performance.now() - t0);
        await h.closePanel();
      }
      realistic.coldTypicalFavicon[String(tabCount)] = { latency: computeStats(samples), waves: coldWaves };
    }

    // 3. Realistic Cold (150ms slow favicon fetch -> hits 120ms timeout in HEAD)
    {
      const h = loadBackgroundContext(repoDir, {
        tabs: generateTabs(tabCount),
        delays: { ...baseRealisticDelays, faviconFetch: 150 }
      });
      await new Promise((r) => setTimeout(r, 20));
      const samples = [];
      const slowIters = Math.min(realisticIters, 5);
      for (let i = 0; i < slowIters; i += 1) {
        h.resetForCold();
        const p = h.waitForMount();
        const t0 = performance.now();
        h.chrome.commands.onCommand.emit('show-tab-switcher');
        await p;
        samples.push(performance.now() - t0);
        await h.closePanel();
      }
      realistic.coldSlowFavicon[String(tabCount)] = { latency: computeStats(samples), waves: coldWaves };
    }

    // 4. Zero-latency Warm & Cold
    {
      const h = loadBackgroundContext(repoDir, {
        tabs: generateTabs(tabCount),
        delays: {}
      });
      await new Promise((r) => setTimeout(r, 10));

      // Warmup
      const initP = h.waitForMount();
      h.chrome.commands.onCommand.emit('show-tab-switcher');
      await initP;
      await h.closePanel();

      const warmSamples = [];
      for (let i = 0; i < zeroIters; i += 1) {
        const p = h.waitForMount();
        const t0 = performance.now();
        h.chrome.commands.onCommand.emit('show-tab-switcher');
        await p;
        warmSamples.push(performance.now() - t0);
        await h.closePanel();
      }
      zeroLatency.warm[String(tabCount)] = { latency: computeStats(warmSamples), waves: warmWaves };

      const coldSamples = [];
      for (let i = 0; i < zeroIters; i += 1) {
        h.resetForCold();
        const p = h.waitForMount();
        const t0 = performance.now();
        h.chrome.commands.onCommand.emit('show-tab-switcher');
        await p;
        coldSamples.push(performance.now() - t0);
        await h.closePanel();
      }
      zeroLatency.cold[String(tabCount)] = { latency: computeStats(coldSamples), waves: coldWaves };
    }
  }

  return { realistic, zeroLatency };
}

async function benchThumbnailWriteAmplification(repoDir) {
  const result = {};
  const payloadDataUrl = 'data:image/webp;base64,' + 'A'.repeat(25 * 1024);

  for (const cacheSize of [20, 50]) {
    const tabs = generateTabs(cacheSize + 2);
    const h = loadBackgroundContext(repoDir, {
      tabs,
      settings: { thumbnailLimit: Math.max(cacheSize + 5, 60) }
    });
    await new Promise((r) => setTimeout(r, 15));

    // Ensure state loaded and tracker configured with enough thumbnail capacity
    await h.run(`(async () => {
      await sessionStateStorage.ensureLoaded();
      recentTabTracker.reconfigure({ thumbnailLimit: ${Math.max(cacheSize + 5, 60)} });
    })()`);

    const now = Date.now();
    for (let i = 1; i <= cacheSize; i += 1) {
      h.run(`recentTabTracker.setThumbnail(${i}, ${JSON.stringify(payloadDataUrl)}, ${now - (cacheSize - i) * 1000}, { url: ${JSON.stringify(tabs[i - 1].url)} })`);
    }
    await h.run('sessionStateStorage.persistThumbnailsNow()');

    // Clear write log, then update a SINGLE thumbnail and persist
    h.writes.length = 0;
    const updatedDataUrl = 'data:image/webp;base64,' + 'B'.repeat(25 * 1024);
    h.run(`recentTabTracker.setThumbnail(1, ${JSON.stringify(updatedDataUrl)}, ${now + 5000}, { url: ${JSON.stringify(tabs[0].url)} })`);
    await h.run('sessionStateStorage.persistThumbnailsNow()');

    const sessionWrites = h.writes.filter((w) => w.area === 'session');
    const totalBytes = sessionWrites.reduce((sum, w) => sum + w.bytes, 0);
    const keysWritten = sessionWrites.reduce((sum, w) => sum + w.keysCount, 0);

    result[String(cacheSize)] = {
      cacheSize,
      writeCalls: sessionWrites.length,
      keysWritten,
      totalBytes
    };
  }

  return result;
}

async function benchFallbackHostDiscovery(repoDir, options) {
  const iterations = options.discoveryIterations || 7;
  const tabs = generateTabs(50, { restrictedActive: true });

  const h = loadBackgroundContext(repoDir, {
    tabs,
    delays: {
      tabsQuery: 2,
      tabsSendMessage: 3,
      executeScriptFunc: 10
    },
    onSendMessage(_tabId, _request, cb, chrome) {
      // Simulate normal tabs where panel content script is NOT injected
      chrome.runtime.lastError = { message: 'Could not establish connection. Receiving end does not exist.' };
      cb(undefined);
      chrome.runtime.lastError = null;
    },
    onExecuteScript(_options, cb) {
      // Simulate script probe returning { open: false }
      cb([{ result: { open: false } }]);
    }
  });
  await new Promise((r) => setTimeout(r, 15));

  const samples = [];
  let executeScriptCalls = 0;
  let sendMessageCalls = 0;

  for (let i = 0; i < iterations; i += 1) {
    h.metrics.executeScriptCalls = 0;
    h.metrics.sendMessageCalls = 0;
    const t0 = performance.now();
    await h.run('findOpenTabSwitcherHostInWindow(1)');
    samples.push(performance.now() - t0);
    if (i === 0) {
      executeScriptCalls = h.metrics.executeScriptCalls;
      sendMessageCalls = h.metrics.sendMessageCalls;
    }
  }

  return {
    tabCount: 50,
    executeScriptCalls,
    sendMessageCalls,
    latency: computeStats(samples)
  };
}

function benchGetRecentTabs(repoDir, options) {
  const iterations = options.recentTabsIterations || 150;
  const switcherMod = require(path.join(repoDir, 'background/recent-tab-switcher.js'));
  const tabs = generateTabs(500);
  // Mix in some chrome:// and extension URLs for realism
  for (let i = 0; i < tabs.length; i += 25) {
    tabs[i].url = `chrome://extensions/?id=${i}`;
  }

  // Case 1: Warm MRU stack (20 items recorded -> satisfies limit=10 in first pass)
  const warmTracker = switcherMod.createRecentTabTracker({ limit: 10 });
  for (let i = 0; i < 20; i += 1) {
    warmTracker.recordTab(tabs[i + 1], Date.now() - i * 500);
  }
  // Warmup JIT
  for (let i = 0; i < 20; i += 1) warmTracker.getRecentTabs(tabs, { limit: 10 });

  const warmSamples = [];
  for (let i = 0; i < iterations; i += 1) {
    const t0 = performance.now();
    warmTracker.getRecentTabs(tabs, { limit: 10 });
    warmSamples.push(performance.now() - t0);
  }

  // Case 2: Cold/empty MRU stack (forces fallback filter + sort over all 500 tabs)
  const coldTracker = switcherMod.createRecentTabTracker({ limit: 10 });
  for (let i = 0; i < 20; i += 1) coldTracker.getRecentTabs(tabs, { limit: 10 });

  const coldSamples = [];
  for (let i = 0; i < iterations; i += 1) {
    const t0 = performance.now();
    coldTracker.getRecentTabs(tabs, { limit: 10 });
    coldSamples.push(performance.now() - t0);
  }

  return {
    tabCount: 500,
    warmStack: computeStats(warmSamples),
    coldStack: computeStats(coldSamples)
  };
}

async function runWorkerBenchmarks(repoDir, options = {}) {
  const manifestPath = path.join(repoDir, 'manifest.json');
  const version = fs.existsSync(manifestPath)
    ? JSON.parse(fs.readFileSync(manifestPath, 'utf8')).version
    : null;

  const panelOpen = await benchPanelOpen(repoDir, options);
  const thumbnailWriteAmp = await benchThumbnailWriteAmplification(repoDir);
  const fallbackDiscovery = await benchFallbackHostDiscovery(repoDir, options);
  const getRecentTabs = benchGetRecentTabs(repoDir, options);

  return {
    version,
    panelOpen,
    thumbnailWriteAmp,
    fallbackDiscovery,
    getRecentTabs
  };
}

if (require.main === module) {
  const repoDir = process.argv[2];
  const options = process.argv[3] ? JSON.parse(process.argv[3]) : {};
  if (!repoDir) {
    console.error('Usage: node scripts/benchmark-worker.js <repoDir> [optionsJson]');
    process.exit(1);
  }
  runWorkerBenchmarks(path.resolve(repoDir), options)
    .then((res) => {
      process.stdout.write(JSON.stringify(res));
    })
    .catch((err) => {
      console.error(err && err.stack ? err.stack : String(err));
      process.exit(1);
    });
}

module.exports = {
  runWorkerBenchmarks,
  benchPanelOpen,
  benchThumbnailWriteAmplification,
  benchFallbackHostDiscovery,
  benchGetRecentTabs
};
