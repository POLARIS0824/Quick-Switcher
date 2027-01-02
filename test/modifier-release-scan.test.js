'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const { createBackgroundHarness } = require('./helpers/background-harness');

const KEY_OBSERVER_CODE = fs.readFileSync(
  path.join(__dirname, '../content/key-observer.js'),
  'utf8'
);

function createTabs(count, windowId = 1) {
  return Array.from({ length: count }, (_, index) => ({
    id: index + 1,
    windowId,
    active: index === 0,
    status: 'complete',
    url: `https://example.com/tab-${index + 1}`
  }));
}

function createConnectedKeyObserver(initialTime, onSendMessage) {
  let currentTime = initialTime;
  const listeners = new Map();
  let runtimeMessageListener = null;

  const mockWindow = {
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const list = listeners.get(type) || [];
      const idx = list.indexOf(fn);
      if (idx !== -1) list.splice(idx, 1);
    }
  };

  const mockChrome = {
    runtime: {
      id: 'test-extension',
      onMessage: {
        addListener(fn) { runtimeMessageListener = fn; },
        removeListener(fn) { if (runtimeMessageListener === fn) runtimeMessageListener = null; }
      },
      sendMessage(message, callback) {
        onSendMessage(message);
        if (typeof callback === 'function') callback({ ok: true });
      }
    }
  };

  const ctx = vm.createContext({
    window: mockWindow,
    chrome: mockChrome,
    Date: { now: () => currentTime },
    Array, Set, Map, String, Number, Boolean, Object, URL, console
  });
  vm.runInContext(KEY_OBSERVER_CODE, ctx);

  return {
    setTime(t) { currentTime = t; },
    advanceTime(ms) { currentTime += ms; },
    dispatchKeydown(event) {
      (listeners.get('keydown') || []).forEach((fn) => fn(Object.assign({ isTrusted: true, repeat: false }, event)));
    },
    dispatchKeyup(event) {
      (listeners.get('keyup') || []).forEach((fn) => fn(Object.assign({ isTrusted: true }, event)));
    },
    receiveRuntimeMessage(request) {
      let resp = null;
      if (runtimeMessageListener) {
        runtimeMessageListener(request, {}, (r) => { resp = r; });
      }
      return resp;
    }
  };
}

for (const tabCount of [10, 50, 200]) {
  test(`normal Alt+Q hold-and-release across ${tabCount} tabs sends bufferedOnly: true, 0 release notifications, and 0 window scans`, async () => {
    const tabs = createTabs(tabCount);
    const armMessages = [];
    const releaseMessages = [];
    let stateProbeCount = 0;
    let windowScanQueryCount = 0;
    let countingReleasePhase = false;

    const observer = createConnectedKeyObserver(10000, (message) => {
      if (message && message.action === 'notifyTabSwitcherShortcutModifierReleased') {
        releaseMessages.push({ ...message });
      }
    });

    const h = createBackgroundHarness({
      now: 10000,
      tabs,
      configure(chrome) {
        const origQuery = chrome.tabs.query;
        chrome.tabs.query = (query, cb) => {
          if (countingReleasePhase && (query.windowId === 1 || query.windowType === 'popup')) {
            windowScanQueryCount += 1;
          }
          origQuery(query, cb);
        };
        chrome.tabs.sendMessage = (id, req, optionsOrCb, maybeCb) => {
          const cb = typeof optionsOrCb === 'function' ? optionsOrCb : maybeCb;
          if (req.action === 'armTabSwitcherShortcutRelease') {
            armMessages.push({ tabId: id, bufferedOnly: req.bufferedOnly });
            const resp = id === 1 ? observer.receiveRuntimeMessage(req) : { ok: true };
            cb(resp || { ok: true });
            return;
          }
          if (req.action === 'getOpenTabSwitcherState') {
            stateProbeCount += 1;
            cb({ ok: true, open: false });
            return;
          }
          if (req.action === 'openTabSwitcherFromCommand') {
            cb({ ok: true });
            return;
          }
          cb({ ok: true, open: false, advanced: false, committed: false });
        };
      }
    });

    await h.flush();
    h.run('panelInjectedTabIds.add(1)');

    // 1. User holds Alt+Q to open the switcher on activeTab (tab 1)
    observer.dispatchKeydown({ key: 'Alt', code: 'AltLeft', altKey: true });
    h.chrome.commands.onCommand.emit('show-tab-switcher');
    await h.flush();

    assert.equal(armMessages.length, 1, 'Only active host tab receives arm message');
    assert.equal(armMessages[0].tabId, 1);
    assert.equal(
      armMessages[0].bufferedOnly,
      true,
      'Active host tab must be armed with bufferedOnly: true (fails if bufferedOnly arming is reverted)'
    );

    // 2. User releases Alt 120ms later: key-observer sees keyup before panel.js
    const executeScriptsBeforeRelease = h.calls.injections.length;
    countingReleasePhase = true;
    observer.advanceTime(120);
    observer.dispatchKeyup({ key: 'Alt', code: 'AltLeft', altKey: false });

    assert.equal(
      releaseMessages.length,
      0,
      'Active host key-observer must NOT send notifyTabSwitcherShortcutModifierReleased on live keyup'
    );

    // 3. panel.js handles keyup and sends switchToTab
    const switchResult = await h.message({ action: 'switchToTab', tabId: 2, windowId: 1 }, { tab: tabs[0] });
    await h.flush();

    assert.equal(switchResult && switchResult.ok, true);
    assert.equal(stateProbeCount, 0, `Expected 0 getOpenTabSwitcherState probes across ${tabCount} tabs`);
    assert.equal(windowScanQueryCount, 0, 'Expected 0 findOpenTabSwitcherHostInWindow tabs.query calls');
    assert.equal(h.calls.injections.length, executeScriptsBeforeRelease, 'Expected 0 executeScript calls during release');
  });

  test(`stale modifier release after switchToTab or panel close (typical ordering) across ${tabCount} tabs performs 0 probes and 0 queries`, async () => {
    for (const closeAction of ['switchToTab', 'notifyTabSwitcherPanelClosed']) {
      const tabs = createTabs(tabCount);
      let stateProbeCount = 0;
      let windowScanQueryCount = 0;
      let countingReleasePhase = false;

      const h = createBackgroundHarness({
        now: 10000,
        tabs,
        configure(chrome) {
          const origQuery = chrome.tabs.query;
          chrome.tabs.query = (query, cb) => {
            if (countingReleasePhase && (query.windowId === 1 || query.windowType === 'popup')) {
              windowScanQueryCount += 1;
            }
            origQuery(query, cb);
          };
          chrome.tabs.sendMessage = (_id, req, optionsOrCb, maybeCb) => {
            const cb = typeof optionsOrCb === 'function' ? optionsOrCb : maybeCb;
            if (req.action === 'getOpenTabSwitcherState') {
              stateProbeCount += 1;
              cb({ ok: true, open: false });
              return;
            }
            if (req.action === 'openTabSwitcherFromCommand') {
              cb({ ok: true });
              return;
            }
            cb({ ok: true, open: false, advanced: false, committed: false });
          };
        }
      });

      await h.flush();
      h.run('panelInjectedTabIds.add(1)');
      h.chrome.commands.onCommand.emit('show-tab-switcher');
      await h.flush();

      // Close session first (typical ordering)
      if (closeAction === 'switchToTab') {
        await h.message({ action: 'switchToTab', tabId: 2, windowId: 1 }, { tab: tabs[0] });
      } else {
        await h.message({ action: 'notifyTabSwitcherPanelClosed', closeReason: 'escape' }, { tab: tabs[0] });
      }
      await h.flush();

      const executeScriptsBeforeRelease = h.calls.injections.length;
      countingReleasePhase = true;

      // Stale release arrives after session closed (fails if commitOpenTabSwitcherInWindow guard is reverted)
      const releaseRes = await h.message(
        { action: 'notifyTabSwitcherShortcutModifierReleased', key: 'Alt' },
        { tab: tabs[0] }
      );
      await h.flush();

      assert.equal(releaseRes && releaseRes.committed, false);
      assert.equal(
        stateProbeCount,
        0,
        `Expected 0 getOpenTabSwitcherState probes after ${closeAction} across ${tabCount} tabs`
      );
      assert.equal(windowScanQueryCount, 0, `Expected 0 tabs.query calls after ${closeAction}`);
      assert.equal(h.calls.injections.length, executeScriptsBeforeRelease, `Expected 0 executeScript calls after ${closeAction}`);
    }
  });

  test(`stale modifier release before switchToTab (alternate ordering, panel already detached) across ${tabCount} tabs performs 0 probes, 0 queries, and 0 executeScript`, async () => {
    const tabs = createTabs(tabCount);
    let stateProbeCount = 0;
    let windowScanQueryCount = 0;
    let countingReleasePhase = false;

    const h = createBackgroundHarness({
      now: 10000,
      tabs,
      configure(chrome) {
        const origQuery = chrome.tabs.query;
        chrome.tabs.query = (query, cb) => {
          if (countingReleasePhase && (query.windowId === 1 || query.windowType === 'popup')) {
            windowScanQueryCount += 1;
          }
          origQuery(query, cb);
        };
        chrome.tabs.sendMessage = (_id, req, optionsOrCb, maybeCb) => {
          const cb = typeof optionsOrCb === 'function' ? optionsOrCb : maybeCb;
          if (req.action === 'getOpenTabSwitcherState') {
            stateProbeCount += 1;
            cb({ ok: true, open: false });
            return;
          }
          if (req.action === 'commitOpenTabSwitcherFromShortcutRelease') {
            // Mirrors content/panel.js:511 when #x-tab-switcher-host is already detached
            cb({ ok: false, committed: false });
            return;
          }
          if (req.action === 'openTabSwitcherFromCommand') {
            cb({ ok: true });
            return;
          }
          cb({ ok: true, open: false, advanced: false, committed: false });
        };
      }
    });

    await h.flush();
    h.run('panelInjectedTabIds.add(1)');
    h.chrome.commands.onCommand.emit('show-tab-switcher');
    await h.flush();

    assert.equal(h.run('tabSwitcherHostTabIdByWindowId.get(1)'), 1);

    const executeScriptsBeforeRelease = h.calls.injections.length;
    countingReleasePhase = true;

    // Stale release arrives BEFORE switchToTab while knownHostTabId is still 1
    const releaseRes = await h.message(
      { action: 'notifyTabSwitcherShortcutModifierReleased', key: 'Alt' },
      { tab: tabs[0] }
    );
    await h.flush();

    assert.equal(releaseRes && releaseRes.committed, false);
    assert.equal(
      stateProbeCount,
      0,
      `Expected 0 getOpenTabSwitcherState probes in alternate ordering across ${tabCount} tabs`
    );
    assert.equal(windowScanQueryCount, 0, 'Expected 0 tabs.query calls in alternate ordering');
    assert.equal(h.calls.injections.length, executeScriptsBeforeRelease, 'Expected 0 executeScript calls in alternate ordering');

    // Follow-up switchToTab still succeeds cleanly
    const switchRes = await h.message({ action: 'switchToTab', tabId: 2, windowId: 1 }, { tab: tabs[0] });
    assert.equal(switchRes && switchRes.ok, true);
  });
}

test('rapid Alt+Q tap released before panel mounts still replays via bufferedOnly and commits the switch', async () => {
  const tabs = createTabs(10);
  let committedOnHost = 0;
  let stateProbeCount = 0;
  let h;

  const observer = createConnectedKeyObserver(10000, (message) => {
    if (message && message.action === 'notifyTabSwitcherShortcutModifierReleased') {
      h.chrome.runtime.onMessage.emit(message, { tab: tabs[0] }, () => {});
    }
  });

  h = createBackgroundHarness({
    now: 10000,
    tabs,
    configure(chrome) {
      chrome.tabs.sendMessage = (id, req, optionsOrCb, maybeCb) => {
        const cb = typeof optionsOrCb === 'function' ? optionsOrCb : maybeCb;
        if (req.action === 'openTabSwitcherFromCommand') {
          // User released Alt while panel was opening (before panel registered keyup)
          observer.advanceTime(15);
          observer.dispatchKeyup({ key: 'Alt', code: 'AltLeft', altKey: false });
          cb({ ok: true });
          return;
        }
        if (req.action === 'armTabSwitcherShortcutRelease') {
          assert.equal(req.bufferedOnly, true);
          cb(observer.receiveRuntimeMessage(req) || { ok: true });
          return;
        }
        if (req.action === 'commitOpenTabSwitcherFromShortcutRelease') {
          committedOnHost += 1;
          cb({ ok: true, committed: true });
          return;
        }
        if (req.action === 'getOpenTabSwitcherState') {
          stateProbeCount += 1;
          cb({ ok: true, open: false });
          return;
        }
        cb({ ok: true, open: false, advanced: false });
      };
    }
  });

  await h.flush();
  h.run('panelInjectedTabIds.add(1)');
  observer.dispatchKeydown({ key: 'Alt', code: 'AltLeft', altKey: true });

  h.chrome.commands.onCommand.emit('show-tab-switcher');
  await h.flush();

  assert.equal(committedOnHost, 1, 'Pre-mount Alt release must replay through bufferedOnly and commit on host');
  assert.equal(stateProbeCount, 0, 'Rapid tap commit must target known host directly with 0 scans');
});

test('popup fallback on fullscreen page keeps activeTab live-armed (bufferedOnly: false) and commits popup on Alt release', async () => {
  const tabs = createTabs(10);
  const armByTabId = new Map();
  let popupCommitted = 0;

  const h = createBackgroundHarness({
    now: 10000,
    tabs,
    configure(chrome, helpers) {
      chrome.windows.create = (opts, cb) => {
        helpers.calls.windows.push(opts);
        const popupTab = {
          id: 500,
          windowId: 100,
          windowType: 'popup',
          url: chrome.runtime.getURL('pages/switcher-host.html')
        };
        helpers.connectExtensionPagePort(popupTab, (req) => {
          if (req.action === 'armTabSwitcherShortcutRelease') {
            armByTabId.set(500, req.bufferedOnly);
            return { ok: true };
          }
          if (req.action === 'commitOpenTabSwitcherFromShortcutRelease') {
            popupCommitted += 1;
            return { ok: true, committed: true };
          }
          return { ok: true, open: true, advanced: false };
        });
        cb({ id: 100, tabs: [popupTab] });
      };
      chrome.tabs.sendMessage = (id, req, optionsOrCb, maybeCb) => {
        const cb = typeof optionsOrCb === 'function' ? optionsOrCb : maybeCb;
        if (id === 1 && req.action === 'openTabSwitcherFromCommand') {
          cb({ ok: false, reason: 'page-fullscreen' });
          return;
        }
        if (req.action === 'armTabSwitcherShortcutRelease') {
          armByTabId.set(id, req.bufferedOnly);
          cb({ ok: true });
          return;
        }
        cb({ ok: true, open: false, advanced: false });
      };
      chrome.scripting.executeScript = (opts, cb) => {
        cb([{ result: { ok: false, reason: 'page-fullscreen' } }]);
      };
    }
  });

  await h.flush();
  h.run('panelInjectedTabIds.add(1)');
  h.chrome.commands.onCommand.emit('show-tab-switcher');
  await h.flush();

  assert.equal(armByTabId.get(1), false, 'activeTab must stay live-armed (bufferedOnly: false) during popup fallback');
  assert.equal(armByTabId.get(500), false, 'popup host must stay live-armed (bufferedOnly: false) when distinct from activeTab');

  const releaseRes = await h.message(
    { action: 'notifyTabSwitcherShortcutModifierReleased', key: 'Alt' },
    { tab: tabs[0] }
  );
  await h.flush();
  assert.equal(releaseRes && releaseRes.committed, true);
  assert.equal(popupCommitted, 1);
});

test('popup fallback on chrome:// page commits popup cleanly on Alt release', async () => {
  const chromeTab = { id: 1, windowId: 1, active: true, status: 'complete', url: 'chrome://newtab/' };
  const webTab = { id: 2, windowId: 1, active: false, status: 'complete', url: 'https://example.com/2' };
  let popupCommitted = 0;
  let popupTabRef = null;

  const h = createBackgroundHarness({
    now: 10000,
    tabs: [chromeTab, webTab],
    configure(chrome, helpers) {
      chrome.windows.create = (opts, cb) => {
        helpers.calls.windows.push(opts);
        popupTabRef = {
          id: 500,
          windowId: 100,
          windowType: 'popup',
          url: chrome.runtime.getURL('pages/switcher-host.html')
        };
        helpers.connectExtensionPagePort(popupTabRef, (req) => {
          if (req.action === 'commitOpenTabSwitcherFromShortcutRelease') {
            popupCommitted += 1;
            return { ok: true, committed: true };
          }
          return { ok: true, open: true, advanced: false };
        });
        cb({ id: 100, tabs: [popupTabRef] });
      };
    }
  });

  await h.flush();
  h.chrome.commands.onCommand.emit('show-tab-switcher');
  await h.flush();

  const releaseRes = await h.message(
    { action: 'notifyTabSwitcherShortcutModifierReleased', key: 'Alt' },
    { tab: popupTabRef }
  );
  await h.flush();
  assert.equal(releaseRes && releaseRes.committed, true);
  assert.equal(popupCommitted, 1);
});

test('borrowed-host fallback keeps bufferedOnly: false when activeTab differs from openingHostTab and commits cleanly', async () => {
  const chromeTab = { id: 1, windowId: 1, active: true, status: 'complete', url: 'chrome://settings/' };
  const borrowedTab = { id: 2, windowId: 1, active: false, status: 'complete', url: 'https://example.com/borrowed' };
  const armByTabId = new Map();
  let borrowedCommits = 0;

  const h = createBackgroundHarness({
    now: 10000,
    settings: { specialHostMode: 'borrow' },
    tabs: [chromeTab, borrowedTab],
    configure(chrome) {
      chrome.tabs.sendMessage = (id, req, optionsOrCb, maybeCb) => {
        const cb = typeof optionsOrCb === 'function' ? optionsOrCb : maybeCb;
        if (req.action === 'armTabSwitcherShortcutRelease') {
          armByTabId.set(id, req.bufferedOnly);
          cb({ ok: true });
          return;
        }
        if (id === 2 && req.action === 'openTabSwitcherFromCommand') {
          cb({ ok: true });
          return;
        }
        if (id === 2 && req.action === 'commitOpenTabSwitcherFromShortcutRelease') {
          borrowedCommits += 1;
          cb({ ok: true, committed: true });
          return;
        }
        cb({ ok: true, open: false, advanced: false });
      };
    }
  });

  await h.flush();
  h.run('panelInjectedTabIds.add(2)');
  h.chrome.commands.onCommand.emit('show-tab-switcher');
  await h.flush();

  assert.equal(armByTabId.get(2), false, 'borrowed host differs from activeTab and must use bufferedOnly: false');

  const releaseRes = await h.message(
    { action: 'notifyTabSwitcherShortcutModifierReleased', key: 'Alt' },
    { tab: borrowedTab }
  );
  await h.flush();
  assert.equal(releaseRes && releaseRes.committed, true);
  assert.equal(borrowedCommits, 1);
});

test('service worker restart mid-session preserves findOpenTabSwitcherHostInWindow fallback when no recent close occurred', async () => {
  const tabs = createTabs(10);
  let stateProbeCount = 0;
  let committedOnTab = null;

  const h = createBackgroundHarness({
    now: 10000,
    tabs,
    configure(chrome) {
      chrome.tabs.sendMessage = (id, req, optionsOrCb, maybeCb) => {
        const cb = typeof optionsOrCb === 'function' ? optionsOrCb : maybeCb;
        if (req.action === 'getOpenTabSwitcherState') {
          stateProbeCount += 1;
          cb({ ok: true, open: id === 3 });
          return;
        }
        if (req.action === 'commitOpenTabSwitcherFromShortcutRelease') {
          committedOnTab = id;
          cb({ ok: true, committed: id === 3 });
          return;
        }
        cb({ ok: true, open: false, advanced: false });
      };
    }
  });

  await h.flush();
  // Simulate SW restart: knownHostTabId is empty and window 1 has never settled in this worker lifetime
  h.run('panelInjectedTabIds.add(3)');
  const res = await h.message(
    { action: 'notifyTabSwitcherShortcutModifierReleased', key: 'Alt' },
    { tab: tabs[0] }
  );
  await h.flush();

  assert.equal(res && res.committed, true);
  assert.equal(committedOnTab, 3);
  assert.ok(stateProbeCount > 0, 'SW restart without prior close must preserve host discovery fallback');

  // After that commit settles window 1, a subsequent stale release must NOT scan again
  const probesBeforeStale = stateProbeCount;
  const staleRes = await h.message(
    { action: 'notifyTabSwitcherShortcutModifierReleased', key: 'Alt' },
    { tab: tabs[0] }
  );
  await h.flush();
  assert.equal(staleRes && staleRes.committed, false);
  assert.equal(stateProbeCount, probesBeforeStale, 'Stale release after commit must not rescan window');
});
