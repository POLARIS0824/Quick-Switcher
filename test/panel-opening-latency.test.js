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
    chrome.tabs.sendMessage = (_id, request, cb) => {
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

function setupAsyncWaveHarness() {
  const other = { ...active, id: 20, active: false, url: 'https://example.com/b', title: 'B' };
  let pendingWave = [];
  let panelInjectedInPage = false;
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
      chrome.tabs.sendMessage = (tabId, request, cb) => {
        enqueueIpc(`tabs.sendMessage(${tabId}, ${request.action})`, () => {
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
