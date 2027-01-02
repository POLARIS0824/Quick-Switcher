'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createBackgroundHarness } = require('./helpers/background-harness');
const { setupPanelTestEnvironment } = require('./helpers/panel-harness');
const HOST_ID = '_quickswitch_tab_switcher_host_2026_unique_';
const active = { id: 10, windowId: 1, active: true, status: 'complete',
  url: 'https://example.com/a', title: 'A' };

function setup() {
  let page;
  const captureCallbacks = [];
  const h = createBackgroundHarness({ tabs: [active,
    { ...active, id: 20, active: false, url: 'https://example.com/b', title: 'B' }],
  configure(chrome, clock) {
    chrome.tabs.sendMessage = (_id, request, optionsOrCb, maybeCb) => {
      const cb = typeof optionsOrCb === 'function' ? optionsOrCb : maybeCb;
      const response = page.sandbox.window._quickswitch_handleTabSwitcherHostMessage_2026_unique_(request);
      cb(response);
    };
    chrome.tabs.captureVisibleTab = (windowId, _options, cb) => {
      clock.calls.captures.push(windowId);
      captureCallbacks.push(cb);
    };
    chrome.scripting.executeScript = (options, cb) => {
      if (options.files) for (const file of options.files) {
        vm.runInContext(fs.readFileSync(path.join(__dirname, '..', file), 'utf8'), page.sandbox);
      }
      let result;
      if (options.func) {
        page.sandbox.scriptArgs = options.args || [];
        result = vm.runInContext('(' + options.func.toString() + ')(...scriptArgs)', page.sandbox);
      }
      cb([{ result: result || { ok: true } }]);
    };
  }});
  page = setupPanelTestEnvironment((request, cb) => {
    h.chrome.runtime.onMessage.emit(request, { tab: active }, cb || (() => {}));
  }, { Date: h.context.Date, setTimeout: h.context.setTimeout, clearTimeout: h.context.clearTimeout });
  page.mockChrome.runtime.id = 'test-extension';
  return { h, captureCallbacks,
    getHost: () => page.rootEl.children.find(child => child.id === HOST_ID) };
}

test('a slow command screenshot does not hide an acknowledged panel or enter the thumbnail cache', async () => {
  const { h, captureCallbacks, getHost } = setup();
  await h.flush();
  h.chrome.commands.onCommand.emit('show-tab-switcher');
  await h.flush();
  const open = (await h.message({ action: 'getDebugLogs' })).logs.find(entry => entry.category === 'open');
  assert.equal(open.details.ok, true);
  assert.ok(getHost());
  await h.tick(200);
  assert.notEqual(getHost().style.getPropertyValue('visibility'), 'hidden');
  // Completing an interrupted screenshot must never publish pixels containing the panel.
  for (const callback of captureCallbacks) callback('data:image/jpeg;base64,PANEL_PIXELS');
  await h.flush();
  assert.equal(h.run('recentTabTracker.getThumbnail(10, "https://example.com/a")'), '');
});

test('opening a panel interrupts an earlier scheduled capture and preserves the valid cache', async () => {
  const { h, captureCallbacks, getHost } = setup();
  await h.flush();
  h.run('recentTabTracker.setThumbnail(10, "data:image/jpeg;base64,CACHED_A", Date.now(), { url: "https://example.com/a" })');
  const pending = h.run('captureSwitcherThumbnailForTab')(active, 'visible');
  await h.flush();
  assert.equal(captureCallbacks.length, 1);
  h.chrome.commands.onCommand.emit('show-tab-switcher');
  await h.flush();
  await h.tick(200);
  assert.notEqual(getHost().style.getPropertyValue('visibility'), 'hidden');
  captureCallbacks[0]('data:image/jpeg;base64,PANEL_PIXELS');
  assert.equal(await pending, false);
  assert.equal(h.run('recentTabTracker.getThumbnail(10, "https://example.com/a")'), 'data:image/jpeg;base64,CACHED_A');
});

test('a delayed command capture queued behind another capture never hides an open panel', async () => {
  const { h, captureCallbacks, getHost } = setup();
  await h.flush();
  const first = h.run('captureSwitcherThumbnailForTab')(active, 'visible');
  await h.flush();
  h.chrome.commands.onCommand.emit('show-tab-switcher');
  await h.flush();
  captureCallbacks[0]('data:image/jpeg;base64,EARLIER_CAPTURE');
  await first;
  await h.tick(650);
  assert.ok(getHost());
  assert.notEqual(getHost().style.getPropertyValue('visibility'), 'hidden');
  assert.equal(captureCallbacks.length, 1);
});

function setupAsyncWaveHarness(options = {}) {
  const other = { ...active, id: 20, active: false, url: 'https://example.com/b', title: 'B' };
  let pendingWave = [];
  let panelInjectedInPage = false;
  let keyObserverLoadedInPage = options.keyObserverLoaded !== false;
  let forceNextOpenMessageFailure = false;
  let page;

  function enqueueIpc(name, fn) {
    pendingWave.push({ name, fn });
  }

  const h = createBackgroundHarness({
    tabs: [active, other],
    configure(chrome) {
      const origQuery = chrome.tabs.query;
      const origGetAll = chrome.commands.getAll;
      const origSyncGet = chrome.storage.sync.get;
      const origLocalGet = chrome.storage.local.get;
      const origSessionGet = chrome.storage.session.get;

      chrome.tabs.query = (query, cb) => {
        enqueueIpc(`tabs.query(${JSON.stringify(query)})`, () => origQuery(query, cb));
      };
      chrome.commands.getAll = (cb) => {
        enqueueIpc('commands.getAll', () => origGetAll(cb));
      };
      chrome.storage.sync.get = (keys, cb) => {
        enqueueIpc('storage.sync.get', () => origSyncGet(keys, cb));
      };
      chrome.storage.local.get = (keys, cb) => {
        enqueueIpc('storage.local.get', () => origLocalGet(keys, cb));
      };
      chrome.storage.session.get = (keys, cb) => {
        enqueueIpc('storage.session.get', () => origSessionGet(keys, cb));
      };
      chrome.tabs.getZoom = (tabId, cb) => {
        enqueueIpc(`tabs.getZoom(${tabId})`, () => cb(1.25));
      };
      chrome.tabs.sendMessage = (tabId, request, optionsOrCb, maybeCb) => {
        const cb = typeof optionsOrCb === 'function' ? optionsOrCb : maybeCb;
        enqueueIpc(`tabs.sendMessage(${tabId}, ${request.action})`, () => {
          if (request.action === 'armTabSwitcherShortcutRelease' ||
              request.action === 'disarmTabSwitcherShortcutRelease') {
            if (!keyObserverLoadedInPage) {
              chrome.runtime.lastError = { message: 'Could not establish connection. Receiving end does not exist.' };
              cb(undefined);
              chrome.runtime.lastError = null;
              return;
            }
            cb({ ok: true });
            return;
          }
          if (!panelInjectedInPage || (forceNextOpenMessageFailure && request.action === 'openTabSwitcherFromCommand')) {
            if (request.action === 'openTabSwitcherFromCommand') {
              forceNextOpenMessageFailure = false;
            }
            chrome.runtime.lastError = { message: 'Could not establish connection. Receiving end does not exist.' };
            cb(undefined);
            chrome.runtime.lastError = null;
            return;
          }
          const response = page.sandbox.window._quickswitch_handleTabSwitcherHostMessage_2026_unique_(request);
          cb(response);
        });
      };
      chrome.scripting.executeScript = (options, cb) => {
        const desc = options.files
          ? `scripting.executeScript(files:${options.files.join(',')})`
          : 'scripting.executeScript(func)';
        enqueueIpc(desc, () => {
          if (options.files) {
            for (const file of options.files) {
              vm.runInContext(fs.readFileSync(path.join(__dirname, '..', file), 'utf8'), page.sandbox);
            }
            if (options.files.includes('content/panel.js')) {
              panelInjectedInPage = true;
            }
            if (options.files.includes('content/key-observer.js')) {
              keyObserverLoadedInPage = true;
            }
          }
          let result;
          if (options.func) {
            page.sandbox.scriptArgs = options.args || [];
            result = vm.runInContext('(' + options.func.toString() + ')(...scriptArgs)', page.sandbox);
          }
          cb([{ result: result || { ok: true } }]);
        });
      };
    }
  });

  page = setupPanelTestEnvironment((request, cb) => {
    h.chrome.runtime.onMessage.emit(request, { tab: active }, cb || (() => {}));
  }, { Date: h.context.Date, setTimeout: h.context.setTimeout, clearTimeout: h.context.clearTimeout });
  page.mockChrome.runtime.id = 'test-extension';

  const getHost = () => page.rootEl.children.find(child => child.id === HOST_ID);

  async function drainWaves() {
    const waves = [];
    let renderWave = null;
    await h.flush();
    let waveNum = 0;
    while (pendingWave.length > 0) {
      waveNum += 1;
      const batch = pendingWave.splice(0, pendingWave.length);
      waves.push({ wave: waveNum, calls: batch.map(item => item.name) });
      for (const item of batch) {
        item.fn();
      }
      await h.flush();
      if (renderWave === null && getHost()) {
        renderWave = waveNum;
      }
    }
    return { waves, renderWave };
  }

  return {
    h,
    page,
    getHost,
    drainWaves,
    setForceNextOpenMessageFailure(val) { forceNextOpenMessageFailure = Boolean(val); }
  };
}

test('cold-tab and warm-tab Alt+Q stay within parallel IPC wave budgets', async () => {
  const { h, page, getHost, drainWaves } = setupAsyncWaveHarness();
  await drainWaves();

  // Cold tab: <= 4 waves before render (5 including shortcut-release arming)
  h.chrome.commands.onCommand.emit('show-tab-switcher');
  const cold = await drainWaves();
  assert.ok(getHost(), 'panel renders on cold tab');
  assert.equal(cold.renderWave, 4, `expected 4 waves before render on cold tab, got ${cold.renderWave}`);
  assert.equal(cold.waves.length, 5, `expected 5 total waves on cold tab, got ${cold.waves.length}`);
  assert.ok(cold.waves[0].calls.includes('commands.getAll'), 'shortcut query prefetched in wave 1');
  assert.ok(cold.waves[0].calls.includes('tabs.query({"windowType":"normal"})'), 'all-tabs query prefetched in wave 1');
  assert.ok(cold.waves[1].calls.includes('tabs.getZoom(10)'), 'tab zoom prefetched in wave 2');
  assert.equal(
    cold.waves.some(w => w.calls.includes('tabs.sendMessage(10, openTabSwitcherFromCommand)')),
    false,
    'cold tab must skip failing openTabSwitcherFromCommand probe'
  );
  assert.equal(h.run('panelInjectedTabIds.has(10)'), true);

  // Close panel via Escape and let fade-out finish
  page.mockWindow.dispatchWindowEvent({
    type: 'keydown',
    key: 'Escape',
    isTrusted: true,
    preventDefault() {},
    stopPropagation() {}
  });
  await h.tick(300);
  await drainWaves();
  assert.equal(getHost(), undefined);

  // Warm tab: <= 3 waves before render (4 including shortcut-release arming)
  h.chrome.commands.onCommand.emit('show-tab-switcher');
  const warm = await drainWaves();
  assert.ok(getHost(), 'panel renders on warm tab');
  assert.equal(warm.renderWave, 3, `expected 3 waves before render on warm tab, got ${warm.renderWave}`);
  assert.equal(warm.waves.length, 4, `expected 4 total waves on warm tab, got ${warm.waves.length}`);
  assert.ok(warm.waves[2].calls.includes('tabs.sendMessage(10, openTabSwitcherFromCommand)'));
  assert.equal(
    warm.waves.some(w => w.calls.some(c => c.startsWith('scripting.executeScript'))),
    false,
    'warm tab must not re-inject panel scripts'
  );
});

test('panelInjectedTabIds clears on navigation/removal, falls back on stale message failure, and still advances after SW restart', async () => {
  const { h, page, getHost, drainWaves, setForceNextOpenMessageFailure } = setupAsyncWaveHarness();
  await drainWaves();

  // Open on cold tab -> tracked in panelInjectedTabIds
  h.chrome.commands.onCommand.emit('show-tab-switcher');
  await drainWaves();
  assert.ok(getHost());
  assert.equal(h.run('panelInjectedTabIds.has(10)'), true);

  // Simulate service worker restart clearing in-memory panelInjectedTabIds while panel is open
  h.run('panelInjectedTabIds.clear()');
  h.chrome.commands.onCommand.emit('show-tab-switcher');
  const advanceTrace = await drainWaves();
  assert.ok(
    advanceTrace.waves.some(w => w.calls.includes('tabs.sendMessage(10, advanceOpenTabSwitcherFromCommand)')),
    'already open panel must still advance when panelInjectedTabIds is empty'
  );
  assert.equal(
    advanceTrace.waves.some(w => w.calls.some(c => c.startsWith('scripting.executeScript'))),
    false,
    'advancing an open panel must not re-inject'
  );

  // Close panel, then test stale panelInjectedTabIds fallback to executeScript
  page.mockWindow.dispatchWindowEvent({
    type: 'keydown',
    key: 'Escape',
    isTrusted: true,
    preventDefault() {},
    stopPropagation() {}
  });
  await h.tick(300);
  await drainWaves();

  h.run('panelInjectedTabIds.add(10)');
  setForceNextOpenMessageFailure(true);
  h.chrome.commands.onCommand.emit('show-tab-switcher');
  const fallbackTrace = await drainWaves();
  assert.ok(getHost(), 'stale warm tab falls back to dynamic script injection');
  assert.ok(fallbackTrace.waves.some(w => w.calls.includes('tabs.sendMessage(10, openTabSwitcherFromCommand)')));
  assert.ok(fallbackTrace.waves.some(w => w.calls.some(c => c.includes('content/panel.js'))));
  assert.equal(h.run('panelInjectedTabIds.has(10)'), true);

  // Navigation (loading) and tab removal clear panelInjectedTabIds
  h.chrome.tabs.onUpdated.emit(10, { status: 'loading' }, active);
  assert.equal(h.run('panelInjectedTabIds.has(10)'), false);
  h.run('panelInjectedTabIds.add(10)');
  h.chrome.tabs.onRemoved.emit(10);
  assert.equal(h.run('panelInjectedTabIds.has(10)'), false);
});

test('post-idle Alt+Q on a live tab runs 0 executeScript calls and opens via openTabSwitcherFromCommand', async () => {
  const { h, page, getHost, drainWaves } = setupAsyncWaveHarness();
  await drainWaves();

  // First open loads panel.js into the tab, then close it via Escape.
  h.chrome.commands.onCommand.emit('show-tab-switcher');
  await drainWaves();
  assert.ok(getHost(), 'panel renders on initial cold open');

  page.mockWindow.dispatchWindowEvent({
    type: 'keydown',
    key: 'Escape',
    isTrusted: true,
    preventDefault() {},
    stopPropagation() {}
  });
  await h.tick(300);
  await drainWaves();
  assert.equal(getHost(), undefined);

  // Simulate MV3 service worker idle restart clearing volatile in-memory Sets.
  h.run('panelInjectedTabIds.clear(); keyObserverInjectedTabIds.clear();');
  assert.equal(h.run('panelInjectedTabIds.has(10)'), false);
  assert.equal(h.run('keyObserverInjectedTabIds.has(10)'), false);

  h.chrome.commands.onCommand.emit('show-tab-switcher');
  const postIdle = await drainWaves();

  assert.ok(getHost(), 'panel renders after worker restart');
  assert.equal(postIdle.renderWave, 3, `expected 3 waves before render post-idle, got ${postIdle.renderWave}`);
  assert.equal(postIdle.waves.length, 4, `expected 4 total waves post-idle, got ${postIdle.waves.length}`);
  assert.ok(
    postIdle.waves.some(w => w.calls.includes('tabs.sendMessage(10, openTabSwitcherFromCommand)')),
    'post-idle open must use openTabSwitcherFromCommand'
  );
  assert.equal(
    postIdle.waves.some(w => w.calls.some(c => c.startsWith('scripting.executeScript'))),
    false,
    'post-idle open on a live tab must run 0 executeScript calls'
  );
  assert.equal(h.run('panelInjectedTabIds.has(10)'), true, 'advance reply re-populates panelInjectedTabIds');
  assert.equal(h.run('keyObserverInjectedTabIds.has(10)'), true, 'arm reply re-populates keyObserverInjectedTabIds');
});

test('panel opening does not block on a slow 60ms allFrames key-observer injection', async () => {
  let keyObserverInjectionCount = 0;
  let panelOpenedAt = null;
  const h = createBackgroundHarness({
    tabs: [
      active,
      { ...active, id: 20, active: false, url: 'https://example.com/b', title: 'B' }
    ],
    configure(chrome, clock) {
      chrome.tabs.sendMessage = (_tabId, request, optionsOrCb, maybeCb) => {
        const cb = typeof optionsOrCb === 'function' ? optionsOrCb : maybeCb;
        if (request.action === 'advanceOpenTabSwitcherFromCommand') {
          chrome.runtime.lastError = { message: 'Receiving end does not exist.' };
          cb(undefined);
          chrome.runtime.lastError = null;
          return;
        }
        if (request.action === 'armTabSwitcherShortcutRelease') {
          cb({ ok: true });
          return;
        }
        cb({ ok: true });
      };
      chrome.scripting.executeScript = (options, cb) => {
        if (Array.isArray(options.files) && options.files.includes('content/key-observer.js')) {
          keyObserverInjectionCount += 1;
          clock.setTimeout(() => cb([{ result: { ok: true } }]), 60);
          return;
        }
        if (options.func) {
          panelOpenedAt = h.context.Date.now();
        }
        cb([{ result: { ok: true } }]);
      };
    }
  });
  await h.flush();

  const startedAt = h.context.Date.now();
  h.chrome.commands.onCommand.emit('show-tab-switcher');
  await h.flush();

  assert.equal(keyObserverInjectionCount, 0, 'newly navigated tab must not eagerly inject KEY_OBSERVER_FILES');
  assert.equal(panelOpenedAt, startedAt, 'panel opening must start at 0ms without waiting 50ms');
});

test('borrowed host tab after worker restart opens via openTabSwitcherFromCommand and falls back to executeScript when listener is absent', async () => {
  const restrictedActive = {
    id: 10,
    windowId: 1,
    active: true,
    status: 'complete',
    url: 'chrome://settings/',
    title: 'Settings'
  };
  const hostTab = {
    id: 20,
    windowId: 1,
    active: false,
    status: 'complete',
    url: 'https://example.com/host',
    title: 'Host'
  };
  let hostHasLivePanelListener = true;
  const openMessages = [];
  const panelFileInjections = [];

  const h = createBackgroundHarness({
    tabs: [restrictedActive, hostTab],
    settings: { specialHostMode: 'borrow' },
    configure(chrome, clock) {
      chrome.tabs.sendMessage = (tabId, request, optionsOrCb, maybeCb) => {
        const cb = typeof optionsOrCb === 'function' ? optionsOrCb : maybeCb;
        if (request.action === 'openTabSwitcherFromCommand') {
          openMessages.push(tabId);
          if (tabId === hostTab.id && hostHasLivePanelListener) {
            cb({ ok: true });
            return;
          }
          chrome.runtime.lastError = { message: 'Could not establish connection. Receiving end does not exist.' };
          cb(undefined);
          chrome.runtime.lastError = null;
          return;
        }
        if (request.action === 'armTabSwitcherShortcutRelease') {
          cb({ ok: true });
          return;
        }
        cb({ ok: true, open: false, advanced: false });
      };
      chrome.scripting.executeScript = (options, cb) => {
        if (Array.isArray(options.files) && options.files.includes('content/panel.js')) {
          panelFileInjections.push(options.target.tabId);
        }
        clock.setTimeout(() => cb([{ result: { ok: true } }]), 0);
      };
    }
  });
  await h.flush();
  h.run('recordRecentSwitcherTab({ id: 20, windowId: 1, url: "https://example.com/host", title: "Host" })');

  // 1. After SW restart (panelInjectedTabIds empty), live borrowed host opens via message without re-injecting PANEL_FILES.
  h.run('panelInjectedTabIds.clear()');
  h.chrome.commands.onCommand.emit('show-tab-switcher');
  await h.tick(0);

  assert.deepEqual(openMessages, [20], 'borrowed host tries openTabSwitcherFromCommand first');
  assert.deepEqual(panelFileInjections, [], 'live borrowed host must not re-inject PANEL_FILES');
  assert.equal(h.run('panelInjectedTabIds.has(20)'), true, 'borrowed host is recorded in panelInjectedTabIds on success');

  // 2. When listener is absent on borrowed host, it falls back to executeScript.
  hostHasLivePanelListener = false;
  h.tabs.get(10).active = true;
  h.tabs.get(20).active = false;
  h.run('panelInjectedTabIds.clear(); sessionCoordinator.clearHostForWindow(1);');
  h.chrome.commands.onCommand.emit('show-tab-switcher');
  await h.tick(0);

  assert.deepEqual(openMessages, [20, 20], 'borrowed host still attempts openTabSwitcherFromCommand first');
  assert.deepEqual(panelFileInjections, [20], 'borrowed host falls back to executeScript when listener is absent');
  assert.equal(h.run('panelInjectedTabIds.has(20)'), true, 'fallback injection records borrowed host in panelInjectedTabIds');
});
