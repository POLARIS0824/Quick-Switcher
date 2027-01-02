'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const { createBackgroundHarness } = require('./helpers/background-harness');
const { setupPanelTestEnvironment, createMockElement } = require('./helpers/panel-harness');
const SHORTCUT = require('../shared/shortcut.js');
const STATE_STORAGE = require('../background/state-storage.js');
const RECENT_TAB_SWITCHER = require('../background/recent-tab-switcher.js');
const QUICK_SWITCH_THUMBNAILS = require('../background/thumbnails.js');

const ROOT = path.resolve(__dirname, '..');
const HOST_ID = '_quickswitch_tab_switcher_host_2026_unique_';
const trustedEvent = {
  isTrusted: true,
  preventDefault() {},
  stopPropagation() {},
  stopImmediatePropagation() {}
};

function createKeyObserverHarness(initialTime = 1000) {
  let now = initialTime;
  const listeners = new Map();
  const sentMessages = [];
  let runtimeListener = null;

  const windowObj = {
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const list = listeners.get(type) || [];
      const idx = list.indexOf(fn);
      if (idx !== -1) list.splice(idx, 1);
    },
    dispatchEvent(event) {
      const list = [...(listeners.get(event.type) || [])];
      list.forEach((fn) => fn(event));
    }
  };
  const chromeObj = {
    runtime: {
      id: 'test-ext',
      lastError: null,
      onMessage: { addListener(fn) { runtimeListener = fn; }, removeListener() {} },
      sendMessage(message, cb) {
        sentMessages.push(message);
        if (cb) cb({ ok: true });
      }
    }
  };
  const ctx = vm.createContext({
    window: windowObj,
    chrome: chromeObj,
    Date: { now: () => now },
    Set, Map, Array, Object, String, Number, Boolean
  });
  ctx.globalThis = ctx;
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'shared/shortcut.js'), 'utf8'), ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'content/key-observer.js'), 'utf8'), ctx);

  return {
    advance(ms) { now += ms; },
    keydown(evt) { windowObj.dispatchEvent(Object.assign({ type: 'keydown', isTrusted: true }, evt)); },
    keyup(evt) { windowObj.dispatchEvent(Object.assign({ type: 'keyup', isTrusted: true }, evt)); },
    blur(target = windowObj) { windowObj.dispatchEvent({ type: 'blur', target }); },
    arm(request) {
      let res;
      runtimeListener(request, {}, (r) => { res = r; });
      return res;
    },
    getReleaseMessages() {
      return sentMessages.filter((m) => m && m.action === 'notifyTabSwitcherShortcutModifierReleased');
    }
  };
}

test('[High #3 & #4] popup Port routing on empty URL, SW-restart discovery, dying-popup Alt+Q, and switcher-host blur/reuse', { timeout: 5000 }, async () => {
  const newTab = { id: 10, windowId: 1, active: true, status: 'complete', url: 'chrome://newtab/' };
  const docTab = { id: 20, windowId: 1, active: false, status: 'complete', url: 'https://example.com/20' };
  let emptyUrlPortOpens = 0;

  const hEmptyUrl = createBackgroundHarness({
    tabs: [newTab, docTab],
    configure(chrome, helpers) {
      chrome.windows.create = (opts, cb) => {
        hEmptyUrl.calls.windows.push(opts);
        const popupTab = { id: 500, windowId: 100, windowType: 'popup', url: '' };
        helpers.connectExtensionPagePort(popupTab, (req) => {
          if (req.action === 'openTabSwitcherFromCommand') {
            emptyUrlPortOpens += 1;
            return { ok: true };
          }
          return { ok: true, open: false };
        });
        cb({ id: 100, tabs: [popupTab] });
      };
      chrome.tabs.sendMessage = (_id, _req, optionsOrCb, maybeCb) => {
        const cb = typeof optionsOrCb === 'function' ? optionsOrCb : maybeCb;
        cb({ ok: false, reason: 'no-receiver' });
      };
      chrome.scripting.executeScript = (opts, cb) => {
        hEmptyUrl.calls.injections.push(opts);
        cb([{ result: { ok: false, reason: 'no-receiver' } }]);
      };
    }
  });
  await hEmptyUrl.flush();
  hEmptyUrl.chrome.commands.onCommand.emit('show-tab-switcher');
  await hEmptyUrl.flush();
  assert.equal(emptyUrlPortOpens, 1, 'popup tab with empty URL must route via extension-page Port');
  assert.equal(
    hEmptyUrl.calls.injections.filter((call) => call.target && call.target.tabId === 500).length,
    0,
    'never execute content scripts against popup extension host'
  );

  const existingPopup = {
    id: 500,
    windowId: 100,
    windowType: 'popup',
    active: true,
    url: 'chrome-extension://test-extension/pages/switcher-host.html'
  };
  let restartPortOpens = 0;
  let restartPortCommits = 0;
  const hRestart = createBackgroundHarness({
    tabs: [newTab, docTab, existingPopup],
    configure(chrome, helpers) {
      chrome.tabs.sendMessage = (_id, _req, optionsOrCb, maybeCb) => {
        const cb = typeof optionsOrCb === 'function' ? optionsOrCb : maybeCb;
        cb({ ok: false, reason: 'restricted' });
      };
      chrome.scripting.executeScript = (_opts, cb) => cb([{ result: { ok: false, reason: 'restricted' } }]);
    }
  });
  hRestart.connectExtensionPagePort(existingPopup, (req) => {
    if (req.action === 'openTabSwitcherFromCommand') {
      restartPortOpens += 1;
      return { ok: true };
    }
    if (req.action === 'getOpenTabSwitcherState') {
      return { ok: true, open: true };
    }
    if (req.action === 'commitOpenTabSwitcherFromShortcutRelease') {
      restartPortCommits += 1;
      return { ok: true, committed: true };
    }
    return { ok: true, open: false, advanced: false };
  });
  await hRestart.flush();
  hRestart.chrome.commands.onCommand.emit('show-tab-switcher');
  await hRestart.flush();
  assert.equal(hRestart.calls.windows.length, 0, 'reuses pre-existing popup window surviving SW restart');
  assert.equal(restartPortOpens, 1, 'renders switcher inside existing popup after SW restart');

  hRestart.run('tabSwitcherHostTabIdByWindowId.delete(1)');
  await hRestart.message({ action: 'notifyTabSwitcherShortcutModifierReleased', key: 'Alt' }, { tab: newTab });
  assert.equal(restartPortCommits, 1, 'finds and commits open popup window across windowType after SW restart');

  const normalActive = { id: 10, windowId: 1, active: true, status: 'complete', url: 'https://example.com/10' };
  const normalOther = { id: 20, windowId: 1, active: false, status: 'complete', url: 'https://example.com/20' };
  const dyingPopup = {
    id: 500,
    windowId: 100,
    windowType: 'popup',
    active: true,
    url: 'chrome-extension://test-extension/pages/switcher-host.html'
  };
  let normalTabOpened = 0;
  const removedPopupWindows = [];
  const hDying = createBackgroundHarness({
    tabs: [normalActive, normalOther, dyingPopup],
    configure(chrome, helpers) {
      chrome.tabs.query = (query, cb) => {
        if (query && query.active === true && query.currentWindow === true) {
          cb([dyingPopup]);
          return;
        }
        cb([normalActive, normalOther, dyingPopup].filter((tab) =>
          (query.windowId === undefined || tab.windowId === query.windowId) &&
          (query.active === undefined || tab.active === query.active) &&
          (query.windowType === undefined || (tab.windowType || 'normal') === query.windowType)
        ));
      };
      chrome.windows.remove = (windowId, cb) => {
        removedPopupWindows.push(windowId);
        if (cb) cb();
      };
      chrome.scripting.executeScript = (opts, cb) => {
        if (opts && opts.target && opts.target.tabId === 10 && typeof opts.func === 'function') {
          normalTabOpened += 1;
        }
        cb([{ result: { ok: true } }]);
      };
      chrome.tabs.sendMessage = (id, req, optionsOrCb, maybeCb) => {
        const cb = typeof optionsOrCb === 'function' ? optionsOrCb : maybeCb;
        if (id === 10 && req.action === 'openTabSwitcherFromCommand') {
          normalTabOpened += 1;
          cb({ ok: true });
          return;
        }
        cb({ ok: true, open: false, advanced: false });
      };
    }
  });
  hDying.connectExtensionPagePort(dyingPopup, (req) => {
    if (req.action === 'advanceOpenTabSwitcherFromCommand') {
      return { ok: true, advanced: false };
    }
    return { ok: false, open: false };
  });
  await hDying.flush();
  hDying.chrome.commands.onCommand.emit('show-tab-switcher');
  await hDying.flush();
  assert.ok(removedPopupWindows.includes(100), 'dying popup window is closed instead of swallowing Alt+Q');
  assert.equal(normalTabOpened, 1, 'Alt+Q on a closing popup re-routes to underlying normal window active tab');

  let dyingRemoveCalls = 0;
  const restrictedActive = { id: 10, windowId: 1, active: true, status: 'complete', url: 'chrome://newtab/' };
  const pendingDyingPopup = {
    id: 500,
    windowId: 100,
    windowType: 'popup',
    active: true,
    url: 'chrome-extension://test-extension/pages/switcher-host.html'
  };
  const hDyingAsync = createBackgroundHarness({
    tabs: [restrictedActive, normalOther, pendingDyingPopup],
    configure(chrome) {
      chrome.tabs.query = (query, cb) => {
        if (query && query.active === true && query.currentWindow === true) {
          cb([pendingDyingPopup]);
          return;
        }
        cb([restrictedActive, normalOther, pendingDyingPopup].filter((tab) =>
          (query.windowId === undefined || tab.windowId === query.windowId) &&
          (query.active === undefined || tab.active === query.active) &&
          (query.windowType === undefined || (tab.windowType || 'normal') === query.windowType)
        ));
      };
      chrome.windows.remove = () => { dyingRemoveCalls += 1; };
      chrome.tabs.sendMessage = (_id, _req, optionsOrCb, maybeCb) => {
        const cb = typeof optionsOrCb === 'function' ? optionsOrCb : maybeCb;
        cb({ ok: false, reason: 'restricted' });
      };
      chrome.scripting.executeScript = (_opts, cb) => cb([{ result: { ok: false, reason: 'restricted' } }]);
    }
  });
  hDyingAsync.connectExtensionPagePort(pendingDyingPopup, (req) => {
    if (req.action === 'advanceOpenTabSwitcherFromCommand') return { ok: true, advanced: false };
    return { ok: true, open: false };
  });
  await hDyingAsync.flush();
  hDyingAsync.chrome.commands.onCommand.emit('show-tab-switcher');
  await hDyingAsync.flush();
  assert.equal(dyingRemoveCalls, 1);
  assert.equal(hDyingAsync.calls.windows.length, 1, 'async popup teardown never re-picks dying popup 500');

  const hostCode = fs.readFileSync(path.join(ROOT, 'pages/switcher-host.js'), 'utf8');
  let now = 1000;
  let seq = 0;
  let intervalId = 0;
  const timeouts = new Map();
  const intervals = new Map();
  const listeners = new Map();
  let hasFocus = true;
  let closed = false;
  let host2Commits = 0;
  const host1 = {
    dataset: { commitModifierKey: 'Alt', commitModifierFlag: 'altKey' },
    _quickswitchTabSwitcherCommitFromShortcutRelease() { return true; }
  };
  const host2 = {
    dataset: { commitModifierKey: 'Alt', commitModifierFlag: 'altKey' },
    _quickswitchTabSwitcherCommitFromShortcutRelease() { host2Commits += 1; return true; }
  };
  let activeHost = host1;
  const hostCtx = vm.createContext({
    window: {
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      setInterval(fn, ms) {
        const id = ++intervalId;
        intervals.set(id, { fn, ms, nextAt: now + ms });
        return id;
      },
      setTimeout(fn, ms) {
        const id = ++seq;
        timeouts.set(id, { fn, at: now + ms });
        return id;
      },
      clearTimeout(id) { timeouts.delete(id); },
      close() { closed = true; }
    },
    document: {
      getElementById: (id) => (id === HOST_ID ? activeHost : null),
      hasFocus: () => hasFocus
    },
    Date: { now: () => now },
    console: { info() {}, warn() {}, error() {} },
    Set, Map, Array, Object, String, Number, Boolean
  });
  vm.runInContext(hostCode, hostCtx);
  const advanceHost = (ms) => {
    now += ms;
    for (const [id, t] of [...timeouts]) {
      if (t.at <= now) { timeouts.delete(id); t.fn(); }
    }
    for (const r of intervals.values()) {
      while (r.nextAt <= now) { r.nextAt += r.ms; r.fn(); }
    }
  };
  const emitHost = (type, evt) => (listeners.get(type) || []).forEach((fn) => fn(evt));

  advanceHost(100);
  host1.dataset.closing = 'true';
  advanceHost(100);
  activeHost = host2;
  advanceHost(40);
  emitHost('keyup', { isTrusted: true, key: 'Alt' });
  advanceHost(60);
  assert.equal(host2Commits, 1, 'Alt release during popup host reuse commits the new panel instance');

  let host3Commits = 0;
  const host3 = {
    dataset: { commitModifierKey: 'Alt', commitModifierFlag: 'altKey' },
    _quickswitchTabSwitcherCommitFromShortcutRelease() { host3Commits += 1; return true; }
  };
  host2.dataset.closing = 'true';
  emitHost('keyup', { isTrusted: true, key: 'Alt' });
  activeHost = host3;
  advanceHost(100);
  assert.equal(host3Commits, 0, 'Alt release during closing before 100ms poll must not commit reused host3');

  hasFocus = false;
  emitHost('blur', {});
  advanceHost(40);
  hasFocus = true;
  emitHost('focus', {});
  advanceHost(60);
  hasFocus = false;
  emitHost('blur', {});
  advanceHost(40);
  assert.equal(closed, false, 'stale blur timer cancelled by focus must not close early on a second blur');
  advanceHost(100);
  assert.equal(closed, true, 'popup closes once full blur grace expires without focus return');
});

test('[High #5 & Medium #11] deferred host close respects closeReason and pendingClose, and borrow mode isolates MRU and restores on Escape', { timeout: 5000 }, async () => {
  const panelSender = tab => ({ tab, frameId: 0, documentId: `document-${tab.id}` });
  function mountHostScenario() {
    const tabA = { id: 10, windowId: 1, active: true, status: 'complete', url: 'https://example.com/a', title: 'A' };
    const tabB = { id: 20, windowId: 1, active: false, status: 'complete', url: 'https://example.com/b', title: 'B' };
    const tabC = { id: 30, windowId: 1, active: false, status: 'complete', url: 'https://example.com/c', title: 'C' };
    const removedTabIds = [];
    let windowUpdateCalls = 0;
    const h = createBackgroundHarness({
      tabs: [tabA, tabB, tabC],
      configure(chrome) {
        chrome.windows.update = (_id, _vals, cb) => { windowUpdateCalls += 1; if (cb) cb({ id: 1 }); };
        chrome.tabs.remove = (ids, cb) => {
          (Array.isArray(ids) ? ids : [ids]).forEach((id) => removedTabIds.push(id));
          if (cb) cb();
        };
      }
    });
    const docListeners = new Map();
    const page = setupPanelTestEnvironment((req, cb) => {
      h.chrome.runtime.onMessage.emit(req, panelSender(tabA), cb || (() => {}));
    }, { Date: h.context.Date, setTimeout: h.context.setTimeout, clearTimeout: h.context.clearTimeout });
    page.mockDoc.addEventListener = (type, fn) => {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
    };
    return { tabA, tabB, h, page, docListeners, removedTabIds, getWindowUpdates: () => windowUpdateCalls };
  }

  const sVis = mountHostScenario();
  await sVis.h.flush();
  sVis.page.sandbox.window._quickswitch_toggleTabSwitcher_2026_unique_({
    tabs: [sVis.tabA, sVis.tabB], currentTabId: 10, selectedIndex: 1, showCloseButton: true
  });
  const hostVis = sVis.page.rootEl.children.find((c) => c.id === HOST_ID);
  hostVis.shadowRoot.querySelectorAll('.x-tab-switcher-card')[0].querySelector('.x-tab-switcher-close-btn')
    .dispatchEvent(Object.assign({ type: 'click' }, trustedEvent));
  await sVis.h.flush();
  sVis.page.mockDoc.visibilityState = 'hidden';
  (sVis.docListeners.get('visibilitychange') || []).forEach((fn) => fn({ type: 'visibilitychange' }));
  await sVis.h.flush();
  assert.deepEqual(sVis.removedTabIds, [10], 'visibilitychange still flushes deferred close of Tab 10');
  assert.deepEqual(sVis.h.calls.activations, [], 'visibilitychange must not override user-selected native tab');

  const sBlur = mountHostScenario();
  await sBlur.h.flush();
  sBlur.page.sandbox.window._quickswitch_toggleTabSwitcher_2026_unique_({
    tabs: [sBlur.tabA, sBlur.tabB], currentTabId: 10, selectedIndex: 1, showCloseButton: true
  });
  const hostBlur = sBlur.page.rootEl.children.find((c) => c.id === HOST_ID);
  hostBlur.shadowRoot.querySelectorAll('.x-tab-switcher-card')[0].querySelector('.x-tab-switcher-close-btn')
    .dispatchEvent(Object.assign({ type: 'click' }, trustedEvent));
  await sBlur.h.flush();
  sBlur.page.mockDoc.hasFocus = () => false;
  sBlur.page.mockWindow.dispatchWindowEvent({ type: 'blur', target: sBlur.page.mockWindow });
  await sBlur.h.flush();
  assert.deepEqual(sBlur.removedTabIds, [10], 'blur still flushes deferred close of Tab 10');
  assert.deepEqual(sBlur.h.calls.activations, [20], 'blur promotes fallback tab within window');
  assert.equal(sBlur.getWindowUpdates(), 0, 'blur must not steal OS focus back via windows.update');

  const sStaleFallback = mountHostScenario();
  await sStaleFallback.h.flush();
  const staleFallbackClose = await sStaleFallback.h.message({
    action: 'closeTab', tabId: 10, remainingCount: 2, fallbackTargetTabId: 20
  }, panelSender(sStaleFallback.tabA));
  await sStaleFallback.h.message({ action: 'closeTab', tabId: 20, remainingCount: 1 }, panelSender(sStaleFallback.tabA));
  sStaleFallback.h.chrome.tabs.onRemoved.emit(20);
  await sStaleFallback.h.message({
    action: 'notifyTabSwitcherPanelClosed', fallbackTargetTabId: 30,
    closeReason: 'escape', deferredCloseId: staleFallbackClose.deferredCloseId
  }, panelSender(sStaleFallback.tabA));
  await sStaleFallback.h.flush();
  assert.deepEqual(sStaleFallback.removedTabIds, [20, 10]);
  assert.deepEqual(sStaleFallback.h.calls.activations, [30], 'prefers fresh fallbackTargetTabId after intermediate tab removal');

  const sSwitchReason = mountHostScenario();
  await sSwitchReason.h.flush();
  const switchReasonClose = await sSwitchReason.h.message({
    action: 'closeTab', tabId: 10, remainingCount: 1, fallbackTargetTabId: 20
  }, panelSender(sSwitchReason.tabA));
  await sSwitchReason.h.message({
    action: 'notifyTabSwitcherPanelClosed', fallbackTargetTabId: 20,
    closeReason: 'switch', deferredCloseId: switchReasonClose.deferredCloseId
  }, panelSender(sSwitchReason.tabA));
  await sSwitchReason.h.flush();
  assert.deepEqual(sSwitchReason.removedTabIds, [10]);
  assert.deepEqual(sSwitchReason.h.calls.activations, [], 'switch closeReason must not trigger fallback activation');

  const sent = [];
  const pendingPage = setupPanelTestEnvironment((msg, cb) => {
    sent.push(msg);
    if (msg.action !== 'closeTab' && cb) cb({ ok: true });
  }, { Date, setTimeout: () => 1, clearTimeout() {} });
  pendingPage.sandbox.window._quickswitch_toggleTabSwitcher_2026_unique_({
    tabs: [
      { id: 10, windowId: 1, url: 'https://example.com/10', title: '10' },
      { id: 20, windowId: 1, url: 'https://example.com/20', title: '20' },
      { id: 30, windowId: 1, url: 'https://example.com/30', title: '30' }
    ],
    currentTabId: 10,
    selectedIndex: 1
  });
  pendingPage.mockWindow.dispatchWindowEvent(Object.assign({ type: 'keydown', key: 'Delete' }, trustedEvent));
  pendingPage.mockWindow.dispatchWindowEvent(Object.assign({ type: 'keydown', key: 'Enter' }, trustedEvent));
  const switchMsg = sent.find((m) => m && m.action === 'switchToTab');
  assert.ok(switchMsg && switchMsg.tabId !== 20, 'switchToSelected must skip tabs in pendingCloseTabIds');

  const restrictedOrigin = { id: 10, windowId: 1, active: true, status: 'complete', url: 'chrome://settings' };
  const borrowedOtherWin = { id: 20, windowId: 2, active: true, status: 'complete', url: 'https://example.com/20', lastAccessed: 100 };
  let borrowedTab20TouchedBefore;
  const hBorrow = createBackgroundHarness({
    settings: { specialHostMode: 'borrow' },
    tabs: [restrictedOrigin, borrowedOtherWin],
    configure(chrome) {
      chrome.windows.update = (winId, _vals, cb) => {
        chrome.windows.onFocusChanged.emit(winId);
        if (cb) cb({ id: winId });
      };
      chrome.tabs.sendMessage = (_id, _req, optionsOrCb, maybeCb) => {
        const cb = typeof optionsOrCb === 'function' ? optionsOrCb : maybeCb;
        cb({ ok: true });
      };
    }
  });
  await hBorrow.flush();
  hBorrow.run('recordRecentSwitcherTab')({ ...borrowedOtherWin }, 5000);
  borrowedTab20TouchedBefore = hBorrow.run('recentTabTracker.getStackSnapshot()').find((t) => t.id === 20).lastTouchedAt;
  hBorrow.chrome.commands.onCommand.emit('show-tab-switcher');
  await hBorrow.flush();
  assert.equal(hBorrow.run('internalSwitcherHostActivationTabIds.size'), 0, 'does not leak activation token for already-active borrowed tab');
  const touchedAfterBorrow = hBorrow.run('recentTabTracker.getStackSnapshot()').find((t) => t.id === 20).lastTouchedAt;
  assert.equal(touchedAfterBorrow, borrowedTab20TouchedBefore, 'window focus during cross-window borrow must not record host tab in MRU');
  await hBorrow.message({ action: 'notifyTabSwitcherPanelClosed', closeReason: 'escape' }, panelSender(borrowedOtherWin));
  assert.equal(hBorrow.calls.activations[hBorrow.calls.activations.length - 1], 10, 'Escape from borrowed host restores origin tab');

  const tab30 = { id: 30, windowId: 1, active: false, status: 'complete', url: 'https://example.com/30' };
  const hBorrowDef = createBackgroundHarness({
    settings: { specialHostMode: 'borrow' },
    tabs: [restrictedOrigin, borrowedOtherWin, tab30],
    configure(chrome) {
      chrome.tabs.sendMessage = (_id, _req, optionsOrCb, maybeCb) => {
        const cb = typeof optionsOrCb === 'function' ? optionsOrCb : maybeCb;
        cb({ ok: true });
      };
    }
  });
  await hBorrowDef.flush();
  hBorrowDef.chrome.commands.onCommand.emit('show-tab-switcher');
  await hBorrowDef.flush();
  const actBefore = hBorrowDef.calls.activations.length;
  const borrowedDeferredClose = await hBorrowDef.message({
    action: 'closeTab', tabId: 20, remainingCount: 2, fallbackTargetTabId: 30
  }, panelSender(borrowedOtherWin));
  await hBorrowDef.message({
    action: 'notifyTabSwitcherPanelClosed', fallbackTargetTabId: 30,
    closeReason: 'escape', deferredCloseId: borrowedDeferredClose.deferredCloseId
  }, panelSender(borrowedOtherWin));
  await hBorrowDef.flush();
  assert.equal(hBorrowDef.tabs.has(borrowedOtherWin.id), false);
  assert.deepEqual(
    hBorrowDef.calls.activations.slice(actBefore),
    [10],
    'Escape from deferred-closed borrowed host restores origin tab without competing fallback focus'
  );
});

test('[High #6 & Low #15] manifest enables subframes, panel reclaims/restores iframe focus cleanly, and crossfade leaves exiting image opaque', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));
  assert.equal(manifest.content_scripts[0].all_frames, true);
  assert.equal(manifest.content_scripts[0].match_about_blank, true);
  assert.equal(manifest.content_scripts[0].match_origin_as_fallback, true);

  const iframeEl = {
    tagName: 'IFRAME',
    isConnected: true,
    blurred: false,
    focusArgs: null,
    blur() { this.blurred = true; },
    focus(opts) { this.focusArgs = opts || true; }
  };
  let hostFocusArgs = null;
  let capturedStyleText = '';
  const page = setupPanelTestEnvironment(null);
  const origCreate = page.mockDoc.createElement.bind(page.mockDoc);
  page.mockDoc.createElement = (tag) => {
    const el = origCreate(tag);
    if (tag === 'div') {
      el.focus = (opts) => { if (el.id === HOST_ID) hostFocusArgs = opts || true; };
    }
    if (tag === 'style') {
      Object.defineProperty(el, 'textContent', {
        get() { return capturedStyleText; },
        set(v) { capturedStyleText = String(v); }
      });
    }
    return el;
  };
  page.mockDoc.activeElement = iframeEl;

  const res = page.sandbox.window._quickswitch_toggleTabSwitcher_2026_unique_({
    tabs: [
      { id: 1, title: 'One', url: 'https://example.com/1' },
      { id: 2, title: 'Two', url: 'https://example.com/2' }
    ],
    selectedIndex: 0
  });
  assert.equal(res.ok, true);
  assert.equal(iframeEl.blurred, true, 'child iframe must be blurred when switcher opens');
  assert.ok(hostFocusArgs && hostFocusArgs.preventScroll === true, 'top-frame host claims focus with preventScroll');
  assert.ok(page.rootEl.children.some((c) => c.id === HOST_ID), 'panel stays open after reclaiming focus from iframe');
  assert.doesNotMatch(
    capturedStyleText,
    /\[data-exiting="true"\]\s*\{[^}]*opacity:\s*0/,
    'exiting thumbnail remains opaque under entering thumbnail during crossfade'
  );

  page.mockWindow.dispatchWindowEvent(Object.assign({ type: 'keydown', key: 'Escape' }, trustedEvent));
  assert.ok(iframeEl.focusArgs, 'Escape restores focus to previously active iframe');
});

test('[Medium #8, #9, #10, #12 & Low #13, #14] key-observer, storage races, thumbnails, Alt+Space, incognito favicons, and page rollback/reconnect', { timeout: 5000 }, async () => {
  const ko = createKeyObserverHarness(1000);
  ko.keydown({ key: 'Alt', code: 'AltLeft', altKey: true });
  ko.advance(50);
  ko.keyup({ key: 'Alt', code: 'AltLeft', altKey: false });
  ko.advance(2950);
  ko.keyup({ key: 'a', code: 'KeyA', altKey: false });
  ko.advance(50);
  ko.arm({ action: 'armTabSwitcherShortcutRelease', keys: ['Alt'], commandStartedAt: 4050 });
  assert.equal(ko.getReleaseMessages().length, 0, 'unrelated letter keyup must not stamp a fresh Alt release');

  const ko2 = createKeyObserverHarness(1000);
  ko2.keydown({ key: 'Alt', code: 'AltLeft', altKey: true });
  ko2.blur();
  ko2.advance(50);
  ko2.keyup({ key: 'q', code: 'KeyQ', altKey: false });
  ko2.advance(20);
  ko2.arm({ action: 'armTabSwitcherShortcutRelease', keys: ['Alt'], commandStartedAt: 1070 });
  assert.equal(ko2.getReleaseMessages().length, 0, 'window blur must clear stale Alt keydown state');

  const thumbNow = Date.now();
  const tracker1 = RECENT_TAB_SWITCHER.createRecentTabTracker({ limit: 5, thumbnailLimit: 12, thumbnailTtlMs: 3600000 });
  const backing1 = {
    'thumb:10': { tabId: 10, url: 'https://example.com/10', status: 'ok', dataUrl: 'data:image/webp;base64,TEN', updatedAt: thumbNow },
    'thumb:20': { tabId: 20, url: 'https://example.com/20', status: 'ok', dataUrl: 'data:image/webp;base64,TWENTY', updatedAt: thumbNow }
  };
  let triggerRemoveDone;
  const mockArea1 = {
    get: (_k, cb) => cb({ ...backing1 }),
    set: (vals, cb) => { Object.assign(backing1, vals); if (cb) cb(); },
    remove: (keys, cb) => {
      const list = Array.isArray(keys) ? keys : [keys];
      list.forEach((k) => { delete backing1[k]; });
      if (list.includes('thumb:10') && !triggerRemoveDone) {
        triggerRemoveDone = () => { if (cb) cb(); };
        return;
      }
      if (cb) cb();
    }
  };
  const ss1 = STATE_STORAGE.createSessionStateStorage({ tracker: tracker1, getStorageArea: () => mockArea1 });
  await ss1.ensureLoaded();
  tracker1.removeTab(10);
  const persistPromise = ss1.persistThumbnailsNow();
  await Promise.resolve();
  assert.equal(typeof triggerRemoveDone, 'function', 'stale-key storageRemove started');
  tracker1.removeTab(20);
  ss1.removeTabThumbnailFromStorage(20);
  triggerRemoveDone();
  await persistPromise;
  assert.equal(backing1['thumb:20'], undefined, 'thumbnail deleted during stale-key removal must not be resurrected');

  const tracker2 = RECENT_TAB_SWITCHER.createRecentTabTracker({ limit: 5, thumbnailLimit: 12, thumbnailTtlMs: 3600000 });
  const backing2 = {
    'thumb:10': { tabId: 10, url: 'https://example.com/10', status: 'ok', dataUrl: 'data:image/webp;base64,TEN', updatedAt: thumbNow },
    'thumb:30': { tabId: 30, url: 'https://example.com/30', status: 'ok', dataUrl: 'data:image/webp;base64,THIRTY', updatedAt: thumbNow }
  };
  let releaseSet = null;
  const mockArea2 = {
    get: (_k, cb) => cb({ ...backing2 }),
    set: (vals, cb) => {
      Object.assign(backing2, vals);
      releaseSet = () => cb();
    },
    remove: (keys, cb) => {
      const list = Array.isArray(keys) ? keys : [keys];
      list.forEach((k) => { delete backing2[k]; });
      cb();
    }
  };
  const ss2 = STATE_STORAGE.createSessionStateStorage({ tracker: tracker2, getStorageArea: () => mockArea2 });
  await ss2.ensureLoaded();
  tracker2.removeTab(10);
  tracker2.setThumbnail(30, 'data:image/webp;base64,THIRTY_V2', thumbNow + 1, { url: 'https://example.com/30' });
  const persist2 = ss2.persistThumbnailsNow();
  for (let i = 0; i < 5 && !releaseSet; i += 1) {
    await Promise.resolve();
  }
  assert.ok(releaseSet, 'storageSet started cleanly');
  tracker2.removeTab(30);
  ss2.removeTabThumbnailFromStorage(30);
  releaseSet();
  await persist2;
  assert.equal(backing2['thumb:30'], undefined, 'thumbnail deleted mid-storageSet must be purged instead of left stored');

  let releaseColdGet;
  const tab10 = { id: 10, windowId: 1, active: false, url: 'https://example.com/10', title: 'Ten', lastAccessed: 100 };
  const tab20 = { id: 20, windowId: 1, active: true, url: 'https://example.com/20', title: 'Twenty', lastAccessed: 200 };
  const hColdRemove = createBackgroundHarness({
    tabs: [tab20],
    session: {
      mru_stack: { version: 2, stack: [{ id: 10, windowId: 1, url: 'https://example.com/10', lastTouchedAt: 100 }, { id: 20, windowId: 1, url: 'https://example.com/20', lastTouchedAt: 200 }] },
      'thumb:10': { tabId: 10, url: 'https://example.com/10', status: 'ok', dataUrl: 'data:image/webp;base64,TEN', updatedAt: 100 }
    },
    configure(chrome) {
      const origGet = chrome.storage.session.get;
      chrome.storage.session.get = (keys, cb) => {
        if (keys === null && !releaseColdGet) {
          releaseColdGet = () => origGet(keys, cb);
          return;
        }
        origGet(keys, cb);
      };
    }
  });
  hColdRemove.chrome.tabs.onRemoved.emit(10);
  releaseColdGet();
  await hColdRemove.tick(400);
  assert.ok(!hColdRemove.run('recentTabTracker.getStackSnapshot()').some((t) => t.id === 10), 'tab closed before hydration must not be resurrected');
  assert.equal(hColdRemove.data.session['thumb:10'], undefined, 'thumbnail of tab closed before hydration must be deleted');

  const trackerQuota = RECENT_TAB_SWITCHER.createRecentTabTracker({ limit: 5, thumbnailLimit: 12, thumbnailTtlMs: 3600000 });
  const backingQuota = {
    'thumb:99': { tabId: 99, url: 'https://expired.example/', status: 'ok', dataUrl: 'data:image/webp;base64,OLD', updatedAt: 1 }
  };
  let quotaErr = null;
  let setCalls = 0;
  const mockAreaQuota = {
    get: (_k, cb) => cb({ ...backingQuota }),
    set: (vals, cb) => {
      setCalls += 1;
      if (setCalls === 1 && backingQuota['thumb:99']) {
        quotaErr = { message: 'QUOTA_BYTES quota exceeded' };
        cb();
        quotaErr = null;
        return;
      }
      Object.assign(backingQuota, vals);
      cb();
    },
    remove: (keys, cb) => {
      (Array.isArray(keys) ? keys : [keys]).forEach((k) => delete backingQuota[k]);
      cb();
    }
  };
  const ssQuota = STATE_STORAGE.createSessionStateStorage({
    tracker: trackerQuota,
    getStorageArea: () => mockAreaQuota,
    getRuntimeError: () => quotaErr
  });
  await ssQuota.ensureLoaded();
  trackerQuota.setThumbnail(99, '', 0, {});
  trackerQuota.recordTab({ id: 1, windowId: 1, url: 'https://fresh.example/' }, 1000);
  assert.equal(await ssQuota.persistStackNow(), true, 'persistStackNow must evict orphaned knownStoredThumbIds on quota error');
  assert.equal(backingQuota['thumb:99'], undefined);

  const thumbTracker = RECENT_TAB_SWITCHER.createRecentTabTracker({ shouldIncludeTab: () => true });
  let visibilityChecks = 0;
  const chromeThumbs = {
    runtime: { lastError: null },
    tabs: {
      get: (id, cb) => cb(id === 999 ? undefined : { id, windowId: 1, active: true, url: id === 11 ? 'https://chromewebstore.google.com/detail/x' : 'chrome://settings' }),
      query: (_q, cb) => cb([]),
      captureVisibleTab: (_w, _o, cb) => cb('data:image/jpeg;base64,NONE')
    }
  };
  const pipeline = QUICK_SWITCH_THUMBNAILS.createThumbnailPipeline({
    chromeApi: chromeThumbs,
    tracker: thumbTracker,
    getResolvedTabUrl: (t) => (t && t.url) || '',
    shouldTrackSwitcherTab: () => true,
    setTabSwitcherCaptureVisibility: () => { visibilityChecks += 1; return Promise.resolve({ ok: false }); },
    getOpenTabSwitcherState: () => Promise.resolve({ ok: true, open: false }),
    canCaptureTab: (t) => Boolean(t && t.url && !t.url.startsWith('chrome://') && !t.url.includes('chromewebstore.google.com'))
  });
  await pipeline.captureSwitcherThumbnailForTab({ id: 10, windowId: 1, active: true, url: 'chrome://settings' }, 'visible');
  await pipeline.captureSwitcherThumbnailForTab({ id: 11, windowId: 1, active: true, url: 'https://chromewebstore.google.com/detail/x' }, 'visible');
  assert.equal(visibilityChecks, 0, 'restricted URLs must be rejected upfront without capture-guard roundtrips');
  assert.equal(thumbTracker.getThumbnailState(10, 'chrome://settings').status, 'restricted');
  assert.equal(thumbTracker.getThumbnailState(11, 'https://chromewebstore.google.com/detail/x').status, 'restricted');
  assert.equal(await pipeline.captureSwitcherThumbnailForTab({ id: 999, windowId: 1, url: 'https://gone.example/' }, 'visible'), false);
  assert.equal(thumbTracker.getThumbnailState(999, 'https://gone.example/').status, 'missing', 'closed tab must not record failed thumbnail state');

  const altSpace = SHORTCUT.parseTabSwitcherShortcut('Alt+Space');
  assert.equal(SHORTCUT.isTabSwitcherShortcutTriggerEvent(altSpace, { key: ' ', code: 'Space', altKey: true }), true);

  const hFav = createBackgroundHarness({
    fetch: async () => ({
      ok: true,
      headers: { get: (k) => (String(k).toLowerCase() === 'content-type' ? 'image/png' : null) },
      arrayBuffer: async () => Uint8Array.from([137, 80, 78, 71]).buffer
    })
  });
  await hFav.flush();
  assert.equal(hFav.run('buildSwitcherTabFavicon')({ id: 70, incognito: true, url: 'https://secret.example/', favIconUrl: 'https://secret.example/icon.png' }), '', 'incognito tab never exposes _favicon or remote favicon');
  assert.equal(hFav.run('buildSwitcherTabFavicon')({ id: 10, incognito: false, url: 'chrome://settings/' }), '', 'chrome:// tab never generates broken _favicon URL');
  assert.equal(hFav.run('buildSwitcherTabFavicon')({ id: 11, incognito: false, url: 'https://public.example/' }), '', 'uncached normal tab never exposes raw _favicon URL');
  const resolvedFav = await hFav.run('resolveSwitcherTabFaviconDataUrl')({ id: 11, incognito: false, url: 'https://public.example/' });
  assert.match(resolvedFav, /^data:image\/png;base64,/, 'service worker proxies _favicon into data URI');
  assert.equal(hFav.run('buildSwitcherTabFavicon')({ id: 11, incognito: false, url: 'https://public.example/' }), resolvedFav, 'cached proxied favicon is returned synchronously');

  const elements = new Map();
  function getEl(id) {
    if (!elements.has(id)) {
      elements.set(id, {
        textContent: '', value: '', checked: false, dataset: {}, listeners: new Map(),
        addEventListener(t, fn) { this.listeners.set(t, fn); },
        setAttribute(k, v) { this[k] = v; }
      });
    }
    return elements.get(id);
  }
  const radioPopup = Object.assign(getEl('mode-popup-radio'), { value: 'popup', checked: true });
  const radioBorrow = Object.assign(getEl('mode-borrow-radio'), { value: 'borrow', checked: false });
  const swatches = ['default', 'violet', 'teal', 'orange', 'pink'].map((v) => Object.assign(getEl('swatch-' + v), { dataset: { value: v } }));
  const popupChrome = {
    runtime: { getManifest: () => require('../manifest.json'), lastError: null, sendMessage: (_r, cb) => cb({ ok: true, logs: [] }) },
    storage: {
      sync: {
        get: (_k, cb) => cb({ enabled: true, specialHostMode: 'popup' }),
        set: (_v, cb) => { popupChrome.runtime.lastError = { message: 'sync error' }; cb(); popupChrome.runtime.lastError = null; }
      }
    }
  };
  const popupCtx = vm.createContext({
    navigator: { language: 'en' },
    URL,
    console,
    setTimeout: () => 1,
    clearTimeout() {},
    document: {
      getElementById: getEl,
      querySelectorAll: (sel) => sel.includes('specialHostMode') ? [radioPopup, radioBorrow]
        : sel.includes('color-swatch') ? swatches : []
    },
    chrome: popupChrome
  });
  popupCtx.globalThis = popupCtx;
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'shared/settings.js'), 'utf8'), popupCtx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'background/debug-logs.js'), 'utf8'), popupCtx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'pages/popup.js'), 'utf8'), popupCtx);

  getEl('enabled').checked = false;
  getEl('enabled').listeners.get('change')();
  assert.equal(getEl('enabled').checked, true, 'failed sync.set reverts checkbox to persisted state');
  radioPopup.checked = false;
  radioBorrow.checked = true;
  radioBorrow.listeners.get('change')();
  assert.equal(radioPopup.checked, true, 'failed sync.set reverts radio choice');
  assert.equal(radioBorrow.checked, false);

  let connectCalls = 0;
  let disconnectCb = null;
  let docVisibility = 'hidden';
  const docBridgeListeners = new Map();
  let bridgeTime = 1000;
  const bridgeTimeouts = new Map();
  let bridgeSeq = 0;
  const bridgeCtx = vm.createContext({
    window: {
      location: { href: 'chrome-extension://ext/pages/onboarding.html' },
      addEventListener() {},
      setTimeout(fn, ms) { const id = ++bridgeSeq; bridgeTimeouts.set(id, { fn, at: bridgeTime + ms }); return id; },
      clearTimeout(id) { bridgeTimeouts.delete(id); }
    },
    document: {
      get visibilityState() { return docVisibility; },
      addEventListener(type, fn) {
        if (!docBridgeListeners.has(type)) docBridgeListeners.set(type, []);
        docBridgeListeners.get(type).push(fn);
      },
      removeEventListener() {}
    },
    chrome: {
      runtime: {
        id: 'ext',
        onMessage: { addListener() {} },
        connect() {
          connectCalls += 1;
          return {
            onMessage: { addListener() {} },
            onDisconnect: { addListener(fn) { disconnectCb = fn; } },
            postMessage() {}
          };
        }
      },
      tabs: { getCurrent(cb) { cb({ id: 1 }); } }
    },
    URL,
    Date: { now: () => bridgeTime }
  });
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'pages/page-bridge.js'), 'utf8'), bridgeCtx);
  assert.equal(connectCalls, 1);
  disconnectCb();
  bridgeTime += 2000;
  for (const [id, t] of [...bridgeTimeouts]) { if (t.at <= bridgeTime) { bridgeTimeouts.delete(id); t.fn(); } }
  assert.equal(connectCalls, 1, 'hidden page must not reconnect idle SW port');
  docVisibility = 'visible';
  (docBridgeListeners.get('visibilitychange') || []).forEach((fn) => fn());
  assert.equal(connectCalls, 2, 'page reconnects port immediately on returning visible');
});
