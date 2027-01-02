'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const { createBackgroundHarness } = require('./helpers/background-harness');
const { setupPanelTestEnvironment } = require('./helpers/panel-harness');
const SHORTCUT = require('../shared/shortcut.js');
const SETTINGS = require('../shared/settings.js');
const STATE_STORAGE = require('../background/state-storage.js');
const RECENT_TAB_SWITCHER = require('../background/recent-tab-switcher.js');
const THUMBNAILS = require('../background/thumbnails.js');

const HOST_ID = '_quickswitch_tab_switcher_host_2026_unique_';

// ============================================================================
// P0-1: Closing active host tab inside in-page panel must NOT destroy session
// ============================================================================
test('[P0-1] closing the active host tab defers tab removal until switch commit', async () => {
  const tabA = { id: 10, windowId: 1, active: true, status: 'complete', url: 'https://example.com/a', title: 'A' };
  const tabB = { id: 20, windowId: 1, active: false, status: 'complete', url: 'https://example.com/b', title: 'B' };
  const tabC = { id: 30, windowId: 1, active: false, status: 'complete', url: 'https://example.com/c', title: 'C' };

  let page;
  const removedTabIds = [];
  const h = createBackgroundHarness({
    tabs: [tabA, tabB, tabC],
    configure(chrome) {
      const origRemove = chrome.tabs.remove;
      chrome.tabs.remove = (ids, cb) => {
        const list = Array.isArray(ids) ? ids : [ids];
        list.forEach((id) => removedTabIds.push(id));
        origRemove(list[0], cb);
      };
      chrome.tabs.sendMessage = (_id, req, optionsOrCb, maybeCb) => {
        const cb = typeof optionsOrCb === 'function' ? optionsOrCb : maybeCb;
        cb(page.sandbox.window._quickswitch_handleTabSwitcherHostMessage_2026_unique_(req));
      };
    }
  });

  page = setupPanelTestEnvironment((req, cb) => {
    h.chrome.runtime.onMessage.emit(req, { tab: tabA, frameId: 0, documentId: 'panel-host' }, cb || (() => {}));
  }, { Date: h.context.Date, setTimeout: h.context.setTimeout, clearTimeout: h.context.clearTimeout });

  await h.flush();
  page.sandbox.window._quickswitch_toggleTabSwitcher_2026_unique_({
    tabs: [tabA, tabB, tabC],
    currentTabId: 10,
    selectedIndex: 1,
    showCloseButton: true
  });

  const host = page.rootEl.children.find((c) => c.id === HOST_ID);
  assert.ok(host, 'Panel host mounted on Tab A');

  // Close Card 0 (Tab A — the host tab itself!)
  const cardsBefore = host.shadowRoot.querySelectorAll('.x-tab-switcher-card:not([data-removing="true"])');
  assert.equal(cardsBefore.length, 3);
  const closeBtnA = cardsBefore[0].querySelector('.x-tab-switcher-close-btn');
  closeBtnA.dispatchEvent({
    type: 'click',
    isTrusted: true,
    preventDefault() {},
    stopPropagation() {},
    stopImmediatePropagation() {}
  });
  await h.flush();

  // Tab A must NOT be physically destroyed yet while panel is still open!
  assert.deepEqual(removedTabIds, [], 'Host tab must remain alive until panel exits');
  const cardsAfter = host.shadowRoot.querySelectorAll('.x-tab-switcher-card:not([data-removing="true"])');
  assert.equal(cardsAfter.length, 2, 'Card A smoothly removed from live panel');
  assert.equal(cardsAfter[0].dataset.tabId, '20');
  assert.equal(cardsAfter[0].dataset.active, 'true', 'Selection shifted cleanly to Tab B');

  // Commit switch -> activates Tab B FIRST, then removes deferred Tab A!
  host._quickswitchTabSwitcherCommitFromShortcutRelease();
  await h.flush();
  assert.deepEqual(h.calls.activations, [20], 'Activated selected Tab B');
  assert.deepEqual(removedTabIds, [10], 'Deferred host Tab A removed immediately after switch');
});

test('[P0-1] closing host tab then pressing Escape still closes host tab and activates fallback', async () => {
  const tabA = { id: 10, windowId: 1, active: true, status: 'complete', url: 'https://example.com/a', title: 'A' };
  const tabB = { id: 20, windowId: 1, active: false, status: 'complete', url: 'https://example.com/b', title: 'B' };
  const removedTabIds = [];
  const h = createBackgroundHarness({
    tabs: [tabA, tabB],
    configure(chrome) {
      chrome.tabs.remove = (ids, cb) => {
        (Array.isArray(ids) ? ids : [ids]).forEach((id) => removedTabIds.push(id));
        if (cb) cb();
      };
    }
  });
  const page = setupPanelTestEnvironment((req, cb) => {
    h.chrome.runtime.onMessage.emit(req, { tab: tabA, frameId: 0, documentId: 'panel-host' }, cb || (() => {}));
  }, { Date: h.context.Date, setTimeout: h.context.setTimeout, clearTimeout: h.context.clearTimeout });

  await h.flush();
  page.sandbox.window._quickswitch_toggleTabSwitcher_2026_unique_({
    tabs: [tabA, tabB],
    currentTabId: 10,
    selectedIndex: 1,
    showCloseButton: true
  });
  const host = page.rootEl.children.find((c) => c.id === HOST_ID);
  const closeBtnA = host.shadowRoot.querySelectorAll('.x-tab-switcher-card')[0].querySelector('.x-tab-switcher-close-btn');
  closeBtnA.dispatchEvent({ type: 'click', isTrusted: true, preventDefault() {}, stopPropagation() {}, stopImmediatePropagation() {} });
  await h.flush();
  assert.deepEqual(removedTabIds, []);

  // Press Escape after closing Card 0
  page.mockWindow.dispatchWindowEvent({
    type: 'keydown',
    key: 'Escape',
    isTrusted: true,
    preventDefault() {},
    stopPropagation() {},
    stopImmediatePropagation() {}
  });
  await h.flush();
  assert.deepEqual(h.calls.activations, [20], 'Fallback Tab B activated');
  assert.deepEqual(removedTabIds, [10], 'Deferred host Tab A removed on Escape');
});

// ============================================================================
// P0-2: Re-opening switcher during 110ms exit fade-out must NOT be swallowed
// ============================================================================
test('[P0-2] pressing Alt+Q during 110ms exit fade-out replaces dying host instead of swallowing shortcut', async () => {
  let now = 1000;
  let seq = 0;
  const timers = new Map();
  const clock = {
    Date: { now: () => now },
    setTimeout(fn, ms) { const id = ++seq; timers.set(id, { fn, at: now + ms }); return id; },
    clearTimeout(id) { timers.delete(id); }
  };
  const page = setupPanelTestEnvironment(null, clock);
  const tabs = [
    { id: 1, title: 'One', url: 'https://example.com/1' },
    { id: 2, title: 'Two', url: 'https://example.com/2' }
  ];

  assert.equal(page.sandbox.window._quickswitch_toggleTabSwitcher_2026_unique_({
    tabs,
    selectedIndex: 1,
    advanceOnExisting: true
  }).ok, true);

  page.mockWindow.dispatchWindowEvent({
    type: 'keydown',
    key: 'Escape',
    isTrusted: true,
    preventDefault() {},
    stopPropagation() {},
    stopImmediatePropagation() {}
  });
  const dyingHost = page.rootEl.children.find((c) => c.id === HOST_ID);
  assert.ok(dyingHost);
  assert.equal(dyingHost.dataset.closing, 'true');

  now += 40;
  const reopenResult = page.sandbox.window._quickswitch_toggleTabSwitcher_2026_unique_({
    tabs,
    selectedIndex: 1,
    advanceOnExisting: true
  });
  assert.equal(reopenResult.ok, true);
  assert.notEqual(reopenResult.reason, 'already-open', 'Must not treat dying host as already-open');

  const freshHost = page.rootEl.children.find((c) => c.id === HOST_ID);
  assert.ok(freshHost, 'Fresh host must be mounted');
  assert.notEqual(freshHost, dyingHost, 'Fresh host must replace dying host');

  now += 100;
  for (const [id, t] of [...timers]) {
    if (t.at <= now) { timers.delete(id); t.fn(); }
  }
  assert.equal(page.rootEl.children.find((c) => c.id === HOST_ID), freshHost);
});

// ============================================================================
// P0-3: Fallback keeps opening lock alive & switcher-host modifier checks
// ============================================================================
test('[P0-3] fullscreen fallback to popup preserves queued advances and early commit', async () => {
  const tabs = [
    { id: 10, windowId: 1, active: true, status: 'complete', url: 'https://example.com/video' },
    { id: 20, windowId: 1, active: false, status: 'complete', url: 'https://example.com/docs' },
    { id: 30, windowId: 1, active: false, status: 'complete', url: 'https://example.com/mail' }
  ];
  let finishPopupCreate;
  const popupAdvances = [];
  let popupCommitted = false;

  const h = createBackgroundHarness({
    tabs,
    configure(chrome, helpers) {
      chrome.windows.create = (opts, cb) => {
        h.calls.windows.push(opts);
        finishPopupCreate = () => {
          const popupTab = {
            id: 500,
            windowId: 100,
            windowType: 'popup',
            url: chrome.runtime.getURL((opts && opts.url) || 'pages/switcher-host.html')
          };
          helpers.connectExtensionPagePort(popupTab, (req) => {
            if (req.action === 'openTabSwitcherFromCommand') {
              return { ok: true };
            }
            if (req.action === 'advanceOpenTabSwitcherFromCommand') {
              popupAdvances.push(req.offset);
              return { ok: true, advanced: true };
            }
            if (req.action === 'commitOpenTabSwitcherFromShortcutRelease') {
              popupCommitted = true;
              return { ok: true, committed: true };
            }
            if (req.action === 'getOpenTabSwitcherState') {
              return { ok: true, open: true };
            }
            return { ok: true, open: true, advanced: false };
          });
          cb({ id: 100, tabs: [popupTab] });
        };
      };
      chrome.scripting.executeScript = (opts, cb) => {
        cb([{ result: opts.target.tabId === 500 ? { ok: true } : { ok: false, reason: 'page-fullscreen' } }]);
      };
      chrome.tabs.sendMessage = (id, req, optionsOrCb, maybeCb) => {
        const cb = typeof optionsOrCb === 'function' ? optionsOrCb : maybeCb;
        if (id === 10 && req.action === 'openTabSwitcherFromCommand') {
          cb({ ok: false, reason: 'page-fullscreen' });
          return;
        }
        cb({ ok: true, open: id === 500, advanced: false });
      };
    }
  });

  await h.flush();
  h.chrome.commands.onCommand.emit('show-tab-switcher');
  await h.flush();
  assert.equal(h.run('tabSwitcherOpeningByWindowKey.size'), 1, 'Opening guard must stay locked during popup fallback');

  // User taps Q again AND releases Alt while popup window is still creating!
  h.chrome.commands.onCommand.emit('show-tab-switcher');
  await h.flush();
  await h.message({ action: 'notifyTabSwitcherShortcutModifierReleased', key: 'Alt' }, { tab: tabs[0] });

  assert.equal(h.calls.windows.length, 1, 'Must not spawn duplicate popup windows');
  finishPopupCreate();
  await h.flush();

  assert.deepEqual(popupAdvances, [1], 'Queued advance replayed onto popup host');
  assert.equal(popupCommitted, true, 'Early Alt release committed popup host on ready');
});

test('[P0-3] switcher-host honors configured commitModifierKey and pointer modifier probe', () => {
  const SWITCHER_HOST_CODE = fs.readFileSync(path.join(__dirname, '../pages/switcher-host.js'), 'utf8');
  let now = 5000;
  let commits = 0;
  const listeners = new Map();
  const intervals = [];
  const panelHost = {
    dataset: { commitModifierKey: 'Control', commitModifierFlag: 'ctrlKey' },
    _quickswitchTabSwitcherCommitFromShortcutRelease() { commits += 1; return true; }
  };
  const win = {
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    setInterval(fn) { intervals.push(fn); return 1; },
    setTimeout() { return 1; },
    close() {}
  };
  const doc = {
    getElementById: (id) => (id === HOST_ID ? panelHost : null),
    hasFocus: () => true
  };
  const silenceConsole = { info() {}, warn() {}, error() {}, log() {} };
  const ctx = vm.createContext({ window: win, document: doc, Date: { now: () => now }, console: silenceConsole, Set });
  vm.runInContext(SWITCHER_HOST_CODE, ctx);
  intervals[0]();

  (listeners.get('keyup') || []).forEach((fn) => fn({ isTrusted: true, key: 'Alt' }));
  intervals[0]();
  assert.equal(commits, 0, 'Secondary modifier release must not commit');

  (listeners.get('pointermove') || []).forEach((fn) => fn({ isTrusted: true, ctrlKey: true }));
  assert.equal(commits, 0);

  (listeners.get('pointermove') || []).forEach((fn) => fn({ isTrusted: true, ctrlKey: false }));
  assert.equal(commits, 1);
});

// ============================================================================
// P1-1: Scoped arm + explicit disarm + no keydown-less modifier stamp + discarded skip
// ============================================================================
test('[P1-1] arm is scoped only to active/host tab and disarmed on switch', async () => {
  const tabs = [
    { id: 10, windowId: 1, active: true, status: 'complete', url: 'https://example.com/1' },
    { id: 20, windowId: 1, active: false, status: 'complete', url: 'https://example.com/2' },
    { id: 30, windowId: 1, active: false, status: 'complete', url: 'https://example.com/3', discarded: true }
  ];
  const armedTabs = [];
  const disarmedTabs = [];

  const h = createBackgroundHarness({
    tabs,
    configure(chrome) {
      chrome.tabs.sendMessage = (id, req, optionsOrCb, maybeCb) => {
        const cb = typeof optionsOrCb === 'function' ? optionsOrCb : maybeCb;
        if (req.action === 'armTabSwitcherShortcutRelease') armedTabs.push(id);
        if (req.action === 'disarmTabSwitcherShortcutRelease') disarmedTabs.push(id);
        if (req.action === 'openTabSwitcherFromCommand') { cb({ ok: true }); return; }
        cb({ ok: true, open: false, advanced: false });
      };
    }
  });

  await h.flush();
  assert.equal(await h.run('prepareShortcutKeyObserver')(tabs[2]), false);

  h.chrome.commands.onCommand.emit('show-tab-switcher');
  await h.flush();

  assert.deepEqual(armedTabs, [10], 'Only active host tab is armed, never inactive background tabs');

  await h.message({ action: 'switchToTab', tabId: 20, windowId: 1 }, { tab: tabs[0] });
  assert.deepEqual(disarmedTabs, [10], 'Armed tab is explicitly disarmed upon switch');
});

test('[P1-1] typing normal letters without prior Alt keydown does not stamp false Alt release', () => {
  const KEY_OBSERVER_CODE = fs.readFileSync(path.join(__dirname, '../content/key-observer.js'), 'utf8');
  let now = 10000;
  const listeners = new Map();
  const sent = [];
  const win = {
    addEventListener(t, fn) { if (!listeners.has(t)) listeners.set(t, []); listeners.get(t).push(fn); },
    removeEventListener() {}
  };
  const chrome = {
    runtime: {
      id: 'ext',
      onMessage: { addListener() {}, removeListener() {} },
      sendMessage(msg) { sent.push(msg); }
    }
  };
  const ctx = vm.createContext({ window: win, chrome, QuickSwitchShortcut: SHORTCUT, Date: { now: () => now }, Map, Set, Array, String, Number, Boolean, Object, console });
  vm.runInContext(KEY_OBSERVER_CODE, ctx);

  listeners.get('keydown').forEach((fn) => fn({ isTrusted: true, key: 'a', code: 'KeyA', altKey: false }));
  now = 10020;
  listeners.get('keyup').forEach((fn) => fn({ isTrusted: true, key: 'a', code: 'KeyA', altKey: false }));

  now = 10050;
  win._quickswitch_shortcut_key_observer_2026_unique_.arm({
    action: 'armTabSwitcherShortcutRelease',
    keys: ['Alt'],
    commandStartedAt: 10050
  });

  assert.equal(sent.length, 0, 'Typing ordinary characters must never replay as an Alt release');
});

// ============================================================================
// P1-2: Split storage + quota LRU eviction + dynamic stackLimit + raw fallback cap
// ============================================================================
test('[P1-2] split session storage isolates MRU stack and evicts oldest thumbnails on quota error', async () => {
  const baseNow = Date.now();
  const tracker = RECENT_TAB_SWITCHER.createRecentTabTracker({
    limit: 5,
    thumbnailLimit: 12,
    shouldIncludeTab: () => true
  });
  assert.equal(tracker.reconfigure({ limit: 10 }), true);
  for (let i = 1; i <= 35; i += 1) {
    tracker.recordTab({ id: i, windowId: 1, url: `https://example.com/${i}`, title: `T${i}` }, baseNow + i);
  }
  assert.equal(tracker.getStackSnapshot().length, 35, 'Stack retains >20 entries when panelTabCount=10');

  tracker.setThumbnail(1, 'data:image/webp;base64,OLD', baseNow - 3000, { url: 'https://example.com/1' });
  tracker.setThumbnail(2, 'data:image/webp;base64,MID', baseNow - 2000, { url: 'https://example.com/2' });
  tracker.setThumbnail(3, 'data:image/webp;base64,NEW', baseNow - 1000, { url: 'https://example.com/3' });

  const store = {};
  let lastError = null;
  let failOnceWithQuota = true;
  const storageArea = {
    get(_keys, cb) { cb({ ...store }); },
    set(values, cb) {
      if (failOnceWithQuota && Object.keys(values).some((k) => k.startsWith('thumb:'))) {
        failOnceWithQuota = false;
        lastError = { message: 'QUOTA_BYTES quota exceeded' };
        cb();
        lastError = null;
        return;
      }
      Object.assign(store, values);
      cb();
    },
    remove(keys, cb) {
      (Array.isArray(keys) ? keys : [keys]).forEach((k) => delete store[k]);
      cb();
    }
  };

  const sessionStorage = STATE_STORAGE.createSessionStateStorage({
    tracker,
    getStorageArea: () => storageArea,
    getRuntimeError: () => lastError
  });

  assert.equal(await sessionStorage.persistStackNow(), true);
  assert.ok(store.mru_stack, 'MRU stack stored under dedicated lightweight key');
  assert.equal(await sessionStorage.persistThumbnailsNow(), true, 'Quota error triggers LRU eviction and succeeds on retry');
  assert.equal(store['thumb:1'], undefined, 'Oldest thumbnail evicted under quota pressure');
  assert.ok(store['thumb:3'], 'Newest thumbnail preserved');

  const hugeRaw = 'data:image/jpeg;base64,' + 'A'.repeat(200000);
  assert.equal(await THUMBNAILS.prepareSwitcherThumbnailDataUrl(hugeRaw), '');
});

// ============================================================================
// P1-3: Popup URL exclusion, Incognito isolation, and service-worker proxied favicons
// ============================================================================
test('[P1-3] switcher-host URL and devtools are excluded; incognito is isolated in memory; favicons are proxied as data URIs', async () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, '../manifest.json'), 'utf8'));
  const warEntries = Array.isArray(manifest.web_accessible_resources) ? manifest.web_accessible_resources : [];
  const exposesFavicon = warEntries.some((entry) =>
    Array.isArray(entry.resources) && entry.resources.some((res) => String(res).includes('_favicon'))
  );
  assert.equal(exposesFavicon, false, 'manifest.json must not expose _favicon/* in web_accessible_resources');

  const popupHostTab = {
    id: 500,
    windowId: 100,
    active: true,
    url: 'chrome-extension://test-extension/pages/switcher-host.html'
  };
  const devtoolsTab = {
    id: 600,
    windowId: 200,
    active: true,
    url: 'devtools://devtools/bundled/inspector.html'
  };
  const normalA = {
    id: 10,
    windowId: 1,
    active: true,
    url: 'https://github.com/repo',
    favIconUrl: 'https://github.com/fluidicon.png'
  };
  const incogA = {
    id: 70,
    windowId: 9,
    active: true,
    incognito: true,
    url: 'https://private.example/a'
  };
  const incogB = {
    id: 71,
    windowId: 9,
    active: false,
    incognito: true,
    url: 'https://private.example/b'
  };

  const fetchedUrls = [];
  const mockFetch = async (url) => {
    fetchedUrls.push(String(url));
    const bytes = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]);
    return {
      ok: true,
      headers: { get: (k) => (String(k).toLowerCase() === 'content-type' ? 'image/png' : null) },
      arrayBuffer: async () => bytes.buffer
    };
  };

  const h = createBackgroundHarness({
    tabs: [popupHostTab, devtoolsTab, normalA, incogA, incogB],
    fetch: mockFetch
  });
  await h.flush();

  assert.equal(h.run('shouldTrackSwitcherTab')(popupHostTab), false, 'Popup host excluded by URL even before Set registration');
  assert.equal(h.run('shouldTrackSwitcherTab')(devtoolsTab), false, 'DevTools excluded');

  h.run('recordRecentSwitcherTab')(normalA);
  h.run('recordRecentSwitcherTab')(incogB);
  h.run('recordRecentSwitcherTab')(incogA);

  const normalItems = Array.from(h.run('getRecentTabsForSwitcher')([...h.tabs.values()], 10, false));
  assert.deepEqual(normalItems.map((t) => t.id), [10], 'Normal switcher never sees incognito, devtools, or popup-host tabs');
  assert.equal(normalItems[0].favIconUrl, '', 'Uncached normal tab does not leak raw _favicon/ URL before proxy resolution');
  assert.equal(normalItems[0].faviconRetryUrl, '', 'Payload never exposes raw _favicon/ retry URL');

  await h.run('resolveFaviconsForSwitcherItems')(normalItems, [...h.tabs.values()], false);
  assert.match(normalItems[0].favIconUrl, /^data:image\/png;base64,/, 'Proxies local _favicon service into safe data:image/ URI');
  assert.equal(fetchedUrls.length, 1);
  assert.match(fetchedUrls[0], /^chrome-extension:\/\/test-extension\/_favicon\//);

  const incogItems = Array.from(h.run('getRecentTabsForSwitcher')([...h.tabs.values()], 70, true));
  await h.run('resolveFaviconsForSwitcherItems')(incogItems, [...h.tabs.values()], true);
  assert.deepEqual(incogItems.map((t) => t.id), [70, 71], 'Incognito switcher works cleanly across incognito tabs');
  assert.equal(fetchedUrls.length, 1, 'Incognito tabs never trigger _favicon/ fetches');

  await h.tick(300);
  const persistedJson = JSON.stringify(h.data.session);
  assert.doesNotMatch(persistedJson, /private\.example/, 'Incognito tabs never touch storage.session');
});

// ============================================================================
// P2: Real DOM thumbnail crossfade during card removal & AZERTY/arrow shortcuts
// ============================================================================
test('[P2] updateThumbnail updates DOM, preserves close button, and survives earlier card removal mid-crossfade', () => {
  let now = 1000;
  let seq = 0;
  const timers = new Map();
  const clock = {
    Date: { now: () => now },
    setTimeout(fn, ms) { const id = ++seq; timers.set(id, { fn, at: now + ms }); return id; },
    clearTimeout(id) { timers.delete(id); }
  };
  const page = setupPanelTestEnvironment((_msg, cb) => { if (cb) cb({ ok: true }); }, clock);
  page.sandbox.window._quickswitch_toggleTabSwitcher_2026_unique_({
    tabs: [
      { id: 10, title: 'Tab 10', url: 'https://example.com/10', thumbnail: 'data:image/webp;base64,OLD10' },
      { id: 20, title: 'Tab 20', url: 'https://example.com/20', thumbnail: 'data:image/webp;base64,OLD20' }
    ],
    selectedIndex: 1,
    showCloseButton: true
  });

  const host = page.rootEl.children.find((c) => c.id === HOST_ID);
  const res = host._quickswitchTabSwitcherUpdateThumbnail({
    tabId: 20,
    url: 'https://example.com/20',
    thumbnail: 'data:image/webp;base64,NEW20'
  });
  assert.equal(res.ok, true);

  const card0Close = host.shadowRoot.querySelectorAll('.x-tab-switcher-card')[0].querySelector('.x-tab-switcher-close-btn');
  card0Close.dispatchEvent({ type: 'click', isTrusted: true, preventDefault() {}, stopPropagation() {}, stopImmediatePropagation() {} });

  for (const step of [10, 300]) {
    now += step;
    for (const [id, t] of [...timers]) {
      if (t.at <= now) { timers.delete(id); t.fn(); }
    }
  }

  const remainingCards = host.shadowRoot.querySelectorAll('.x-tab-switcher-card:not([data-removing="true"])');
  assert.equal(remainingCards.length, 1);
  const card20 = remainingCards[0];
  assert.ok(card20.querySelector('.x-tab-switcher-close-btn'), 'Close button preserved after thumbnail update');
  const imgs = card20.querySelectorAll('img[data-kind="thumbnail"]');
  assert.equal(imgs.length, 1, 'Exiting thumbnail cleaned up even after index shifted');
  assert.equal(imgs[0].src, 'data:image/webp;base64,NEW20');
  assert.equal(imgs[0].dataset.entering, undefined, 'Entering attribute cleared so image is visible (opacity: 1)');
});

test('[P2] shared shortcut handles AZERTY layout remapping and arrow aliases', () => {
  const altQ = SHORTCUT.parseTabSwitcherShortcut('Alt+Q');
  assert.equal(SHORTCUT.isTabSwitcherShortcutTriggerEvent(altQ, { key: 'a', code: 'KeyQ', altKey: true }), false);
  assert.equal(SHORTCUT.isTabSwitcherShortcutTriggerEvent(altQ, { key: 'œ', code: 'KeyQ', altKey: true }), true);
  assert.equal(SHORTCUT.getShortcutTriggerEventKey('Alt+Up'), 'ArrowUp');
  const altUp = SHORTCUT.parseTabSwitcherShortcut('Alt+Up');
  assert.equal(SHORTCUT.isTabSwitcherShortcutTriggerEvent(altUp, { key: 'ArrowUp', code: 'ArrowUp', altKey: true }), true);
  assert.equal(SETTINGS.resolveEffectiveLocale('zh', 'en-US'), 'zh');
  assert.equal(SETTINGS.resolveEffectiveLocale('auto', 'en-US'), 'en');
});
