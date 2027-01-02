'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const { createBackgroundHarness } = require('./helpers/background-harness');
const { setupPanelTestEnvironment } = require('./helpers/panel-harness');
const { createSessionCoordinator } = require('../background/session-coordinator');

const HOST_ID = '_quickswitch_tab_switcher_host_2026_unique_';

function createInstrumentedHarness(options = {}) {
  const defaultTabs = [
    {
      id: 10,
      windowId: 1,
      active: true,
      status: 'complete',
      url: 'https://example.com/a',
      title: 'Tab A',
      windowType: 'normal'
    },
    {
      id: 20,
      windowId: 1,
      active: false,
      status: 'complete',
      url: 'https://example.com/b',
      title: 'Tab B',
      windowType: 'normal'
    },
    {
      id: 30,
      windowId: 1,
      active: false,
      status: 'complete',
      url: 'https://example.com/c',
      title: 'Tab C',
      windowType: 'normal'
    }
  ];
  const initialTabs = options.tabs || defaultTabs;
  const active = initialTabs.find((t) => t.active) || initialTabs[0];
  let page;
  let ipcLog = [];
  let deferPanelInjection = Boolean(options.deferPanelInjection);
  const deferredInjections = [];
  let panelMounted = false;
  let failNextAdvanceMessage = false;

  const h = createBackgroundHarness({
    tabs: initialTabs,
    settings: options.settings,
    configure(chrome) {
      const origQuery = chrome.tabs.query;
      const origGetAll = chrome.commands.getAll;
      const origSyncGet = chrome.storage.sync.get;
      const origLocalGet = chrome.storage.local.get;
      const origSessionGet = chrome.storage.session.get;

      chrome.tabs.query = (query, cb) => {
        ipcLog.push({ api: 'tabs.query', query });
        const prevError = chrome.runtime.lastError;
        chrome.runtime.lastError = null;
        try {
          if (options.getCurrentWindowId && query && query.currentWindow === true) {
            const currentWindowId = options.getCurrentWindowId();
            origQuery({ ...query, windowId: currentWindowId }, cb);
            return;
          }
          origQuery(query, cb);
        } finally {
          chrome.runtime.lastError = prevError;
        }
      };

      chrome.commands.getAll = (cb) => {
        ipcLog.push({ api: 'commands.getAll' });
        const prevError = chrome.runtime.lastError;
        chrome.runtime.lastError = null;
        try {
          origGetAll(cb);
        } finally {
          chrome.runtime.lastError = prevError;
        }
      };

      chrome.storage.sync.get = (keys, cb) => {
        ipcLog.push({ api: 'storage.sync.get', keys });
        const prevError = chrome.runtime.lastError;
        chrome.runtime.lastError = null;
        try {
          origSyncGet(keys, cb);
        } finally {
          chrome.runtime.lastError = prevError;
        }
      };

      chrome.storage.local.get = (keys, cb) => {
        ipcLog.push({ api: 'storage.local.get', keys });
        const prevError = chrome.runtime.lastError;
        chrome.runtime.lastError = null;
        try {
          origLocalGet(keys, cb);
        } finally {
          chrome.runtime.lastError = prevError;
        }
      };

      chrome.storage.session.get = (keys, cb) => {
        ipcLog.push({ api: 'storage.session.get', keys });
        const prevError = chrome.runtime.lastError;
        chrome.runtime.lastError = null;
        try {
          origSessionGet(keys, cb);
        } finally {
          chrome.runtime.lastError = prevError;
        }
      };

      chrome.tabs.getZoom = (tabId, cb) => {
        ipcLog.push({ api: 'tabs.getZoom', tabId });
        const prevError = chrome.runtime.lastError;
        chrome.runtime.lastError = null;
        try {
          cb(1.25);
        } finally {
          chrome.runtime.lastError = prevError;
        }
      };

      chrome.tabs.sendMessage = (tabId, request, optionsOrCb, maybeCb) => {
        const cb = typeof optionsOrCb === 'function' ? optionsOrCb : maybeCb;
        ipcLog.push({ api: 'tabs.sendMessage', tabId, action: request && request.action });
        if (request && request.action === 'armTabSwitcherShortcutRelease') {
          cb({ ok: true });
          return;
        }
        if (failNextAdvanceMessage && request && request.action === 'advanceOpenTabSwitcherFromCommand') {
          failNextAdvanceMessage = false;
          chrome.runtime.lastError = { message: 'Could not establish connection. Receiving end does not exist.' };
          cb(undefined);
          chrome.runtime.lastError = null;
          return;
        }
        const handler = page.sandbox.window._quickswitch_handleTabSwitcherHostMessage_2026_unique_;
        if (!panelMounted || typeof handler !== 'function') {
          chrome.runtime.lastError = { message: 'Could not establish connection. Receiving end does not exist.' };
          cb(undefined);
          chrome.runtime.lastError = null;
          return;
        }
        const response = handler(request);
        cb(response);
      };

      chrome.scripting.executeScript = (scriptOpts, cb) => {
        ipcLog.push({
          api: 'scripting.executeScript',
          tabId: scriptOpts.target && scriptOpts.target.tabId,
          files: scriptOpts.files || null,
          hasFunc: Boolean(scriptOpts.func)
        });
        const run = () => {
          if (scriptOpts.files) {
            for (const file of scriptOpts.files) {
              vm.runInContext(
                fs.readFileSync(path.join(__dirname, '..', file), 'utf8'),
                page.sandbox
              );
            }
            if (scriptOpts.files.includes('content/panel.js')) {
              panelMounted = true;
            }
          }
          let result;
          if (scriptOpts.func) {
            page.sandbox.scriptArgs = scriptOpts.args || [];
            result = vm.runInContext(
              '(' + scriptOpts.func.toString() + ')(...scriptArgs)',
              page.sandbox
            );
          }
          cb([{ result: result || { ok: true } }]);
        };
        if (deferPanelInjection && scriptOpts.func) {
          deferredInjections.push(run);
          return;
        }
        run();
      };
    }
  });

  page = setupPanelTestEnvironment((request, cb) => {
    h.chrome.runtime.onMessage.emit(request, { tab: active }, cb || (() => {}));
  }, {
    Date: h.context.Date,
    setTimeout: h.context.setTimeout,
    clearTimeout: h.context.clearTimeout
  });
  page.mockChrome.runtime.id = 'test-extension';

  return {
    h,
    page,
    getHost: () => page.rootEl.children.find((child) => child.id === HOST_ID),
    getIpcLog: () => ipcLog.slice(),
    clearIpcLog: () => { ipcLog = []; },
    setDeferPanelInjection: (val) => { deferPanelInjection = Boolean(val); },
    setFailNextAdvanceMessage: (val) => { failNextAdvanceMessage = Boolean(val); },
    setPanelMounted: (val) => { panelMounted = Boolean(val); },
    flushDeferredInjections: () => {
      while (deferredInjections.length > 0) {
        deferredInjections.shift()();
      }
    }
  };
}

test('sessionCoordinator predicates report tracked hosts and non-expired openings accurately', () => {
  const coordinator = createSessionCoordinator({
    openingGuardMs: 2000,
    getSessionStorage: () => null,
    getRuntimeError: () => null,
    isCurrentHost: async () => false
  });
  const tab = { id: 10, windowId: 1 };

  assert.equal(coordinator.hasActiveOpening(), false);
  assert.equal(coordinator.hasActiveOpeningForTab(tab), false);
  assert.equal(coordinator.hasOpenHostOrActiveOpening(), false);

  const opening = coordinator.beginOpening(tab, 'test');
  assert.ok(opening);
  assert.equal(coordinator.hasActiveOpening(), true);
  assert.equal(coordinator.hasActiveOpeningForTab(tab), true);
  assert.equal(coordinator.hasActiveOpeningForTab({ id: 20, windowId: 2 }), false);
  assert.equal(coordinator.hasOpenHostOrActiveOpening(), true);

  // Expired opening should no longer be reported as active.
  opening.expiresAt = Date.now() - 1;
  assert.equal(coordinator.hasActiveOpening(), false);
  assert.equal(coordinator.hasActiveOpeningForTab(tab), false);
  assert.equal(coordinator.hasOpenHostOrActiveOpening(), false);
  coordinator.finishOpening(opening);

  // Tracked host should be reported and clearAllHosts clears it.
  coordinator.recordOpenHost(1, tab);
  assert.equal(coordinator.hasOpenHostOrActiveOpening(), true);
  coordinator.clearAllHosts();
  assert.equal(coordinator.hasOpenHostOrActiveOpening(), false);
});

test('cycling Alt+Q with an open panel fires 0 normal-tab queries, 0 commands.getAll, and 0 tabs.getZoom (2 total IPCs per tap)', async () => {
  const { h, getHost, getIpcLog, clearIpcLog } = createInstrumentedHarness();
  await h.flush();

  // First press opens the panel.
  h.chrome.commands.onCommand.emit('show-tab-switcher');
  await h.flush();
  assert.ok(getHost(), 'panel opens on first Alt+Q');

  // Cycle 4 times while panel is open.
  for (let i = 0; i < 4; i++) {
    clearIpcLog();
    h.chrome.commands.onCommand.emit('show-tab-switcher');
    await h.flush();

    const log = getIpcLog();
    assert.equal(log.length, 2, `tap ${i + 1}: expected exactly 2 IPC calls, got ${JSON.stringify(log)}`);
    assert.equal(
      log.filter((e) => e.api === 'tabs.query' && e.query && e.query.windowType === 'normal').length,
      0,
      'cycling must not query all normal tabs'
    );
    assert.equal(
      log.filter((e) => e.api === 'commands.getAll').length,
      0,
      'cycling must not query commands.getAll'
    );
    assert.equal(
      log.filter((e) => e.api === 'tabs.getZoom').length,
      0,
      'cycling must not query tabs.getZoom'
    );
    assert.equal(
      log.filter((e) => e.api === 'tabs.query' && e.query && e.query.active === true && e.query.currentWindow === true).length,
      1,
      'cycling must still query active tab in currentWindow'
    );
    assert.equal(
      log.filter((e) => e.api === 'tabs.sendMessage' && e.action === 'advanceOpenTabSwitcherFromCommand').length,
      1,
      'cycling must advance the open panel'
    );
  }
});

test('rapid double-tap during an in-flight open fires 0 wasted prefetch calls and increments pendingAdvanceCount', async () => {
  const { h, getHost, getIpcLog, clearIpcLog, flushDeferredInjections } = createInstrumentedHarness({
    deferPanelInjection: true
  });
  await h.flush();

  // First tap starts opening and pauses before injection completes.
  h.chrome.commands.onCommand.emit('show-tab-switcher');
  await h.flush();
  assert.equal(getHost(), undefined, 'panel is still opening');
  assert.equal(h.run('sessionCoordinator.hasActiveOpening()'), true);

  // Second tap arrives while opening is still in flight.
  clearIpcLog();
  h.chrome.commands.onCommand.emit('show-tab-switcher');
  await h.flush();

  const log = getIpcLog();
  assert.equal(log.length, 2, `in-flight double-tap should issue only 2 IPCs, got ${JSON.stringify(log)}`);
  assert.equal(
    log.filter((e) => e.api === 'tabs.query' && e.query && e.query.windowType === 'normal').length,
    0,
    'in-flight double-tap must not prefetch normal tabs'
  );
  assert.equal(
    log.filter((e) => e.api === 'commands.getAll').length,
    0,
    'in-flight double-tap must not prefetch commands.getAll'
  );
  assert.equal(
    log.filter((e) => e.api === 'tabs.getZoom').length,
    0,
    'in-flight double-tap must not prefetch tabs.getZoom'
  );
  assert.equal(
    h.run('Array.from(sessionCoordinator.openingByWindowKey.values())[0].pendingAdvanceCount'),
    1,
    'in-flight double-tap must queue pendingAdvanceCount'
  );

  // Finish the deferred injection and verify the queued advance is delivered.
  clearIpcLog();
  flushDeferredInjections();
  await h.flush();
  assert.ok(getHost(), 'panel finishes opening');
  assert.equal(
    getIpcLog().filter((e) => e.api === 'tabs.sendMessage' && e.action === 'advanceOpenTabSwitcherFromCommand').length,
    1,
    'queued pendingAdvanceCount must advance the panel once open completes'
  );
});

test('pressing Alt+Q with enabled: false after settings load fires 0 browser IPC calls and clears stale tracked hosts', async () => {
  const { h, getIpcLog, clearIpcLog } = createInstrumentedHarness({
    settings: { enabled: false }
  });
  await h.flush();
  assert.equal(h.run('switcherSettingsLoaded'), true);
  assert.equal(h.run('tabSwitcherEnabledCache'), false);

  // Seed stale tracked hosts to confirm they are cleared in memory.
  h.run('sessionCoordinator.recordOpenHost(1, { id: 10, windowId: 1 }); activePanelSessionByHostTabId.set(10, 99);');
  clearIpcLog();

  h.chrome.commands.onCommand.emit('show-tab-switcher');
  await h.flush();

  assert.deepEqual(getIpcLog(), [], 'disabled command press must fire 0 browser IPC calls');
  assert.equal(h.run('tabSwitcherHostTabIdByWindowId.size'), 0, 'stale hostTabIdByWindowId entries must be cleared');
  assert.equal(h.run('activePanelSessionByHostTabId.size'), 0, 'stale activePanelSessionByHostTabId entries must be cleared');
});

test('stale tracked host fallback lazily fetches tabs, shortcut, and zoom and opens the panel', async () => {
  const { h, getHost, getIpcLog, clearIpcLog, setFailNextAdvanceMessage, setPanelMounted } = createInstrumentedHarness();
  await h.flush();

  // Simulate a tracked host whose panel disappeared silently without clearing session maps.
  h.run('sessionCoordinator.recordOpenHost(1, { id: 10, windowId: 1 }); activePanelSessionByHostTabId.set(10, 42);');
  setPanelMounted(false);
  setFailNextAdvanceMessage(true);
  clearIpcLog();

  h.chrome.commands.onCommand.emit('show-tab-switcher');
  await h.flush();

  assert.ok(getHost(), 'panel must open via lazy fallback when stale host advance fails');
  const log = getIpcLog();
  const advanceIdx = log.findIndex((e) => e.api === 'tabs.sendMessage' && e.action === 'advanceOpenTabSwitcherFromCommand');
  const normalTabsIdx = log.findIndex((e) => e.api === 'tabs.query' && e.query && e.query.windowType === 'normal');
  const commandsIdx = log.findIndex((e) => e.api === 'commands.getAll');
  const zoomIdx = log.findIndex((e) => e.api === 'tabs.getZoom' && e.tabId === 10);

  assert.ok(advanceIdx >= 0, 'must still attempt advance first');
  assert.ok(normalTabsIdx > advanceIdx, 'normal-tabs query must run lazily after failed advance');
  assert.ok(commandsIdx > advanceIdx, 'commands.getAll must run lazily after failed advance');
  assert.ok(zoomIdx > advanceIdx, 'tabs.getZoom must run lazily after failed advance');
});

test('multi-window focus remains exact when another window has a tracked open panel', async () => {
  let focusedWindowId = 1;
  const tabs = [
    { id: 10, windowId: 1, active: true, status: 'complete', url: 'https://example.com/w1', title: 'W1', windowType: 'normal' },
    { id: 20, windowId: 2, active: true, status: 'complete', url: 'https://example.com/w2', title: 'W2', windowType: 'normal' }
  ];
  const { h, getHost, getIpcLog, clearIpcLog } = createInstrumentedHarness({
    tabs,
    getCurrentWindowId: () => focusedWindowId
  });
  await h.flush();

  // Window 1 has a tracked open host, then user focuses window 2 and presses Alt+Q.
  h.run('sessionCoordinator.recordOpenHost(1, { id: 10, windowId: 1 });');
  focusedWindowId = 2;
  clearIpcLog();

  h.chrome.commands.onCommand.emit('show-tab-switcher');
  await h.flush();

  assert.ok(getHost(), 'panel opens on focused window 2 active tab');
  const log = getIpcLog();
  assert.ok(
    log.some((e) => e.api === 'tabs.query' && e.query && e.query.active === true && e.query.currentWindow === true),
    'must query active tab in currentWindow'
  );
  assert.ok(
    log.some((e) => e.api === 'tabs.getZoom' && e.tabId === 20),
    'must query zoom for window 2 active tab'
  );
  assert.equal(h.run('tabSwitcherHostTabIdByWindowId.get(2)'), 20, 'window 2 records tab 20 as host');
});
