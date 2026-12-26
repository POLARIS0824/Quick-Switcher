'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { createBackgroundHarness } = require('./helpers/background-harness');
function createObserverManager(mockChrome) {
  const h = createBackgroundHarness({ configure(chrome, clock) {
    mockChrome.setTimeout = clock.setTimeout;
    Object.assign(chrome.scripting, mockChrome.scripting);
    Object.defineProperty(chrome.runtime, 'lastError', { get: () => mockChrome.runtime.lastError });
  }});
  // These are references to production functions and collections, not replicas.
  const manager = h.run('({ prepareShortcutKeyObserver, keyObserverInjectedTabIds, keyObserverInFlightByTabId })');
  manager.onTabRemoved = id => h.chrome.tabs.onRemoved.emit(id);
  manager.tick = h.tick;
  return manager;
}

test('executeScript taking 70ms times out at 50ms but records success in cache at 70ms', async () => {
  let executeScriptCallCount = 0;
  const mockChrome = {
    runtime: { lastError: null },
    scripting: {
      executeScript(options, callback) {
        executeScriptCallCount += 1;
        mockChrome.setTimeout(() => {
          callback();
        }, 70);
      }
    }
  };

  const manager = createObserverManager(mockChrome);
  const tab = { id: 10, windowId: 1, status: 'complete', url: 'https://example.com' };

  // 1. Initial prepare call should time out at 50ms and resolve false
  let initialResult;
  const initial = manager.prepareShortcutKeyObserver(tab).then(result => { initialResult = result; });
  await manager.tick(49);
  assert.equal(initialResult, undefined, 'The timeout must not fire before 50ms');
  await manager.tick(1);
  await initial;

  assert.equal(initialResult, false, 'First call must resolve false due to 50ms timeout');
  assert.equal(executeScriptCallCount, 1);

  // At 50ms, injected cache does not have tab 10 yet
  assert.equal(manager.keyObserverInjectedTabIds.has(10), false);
  assert.equal(manager.keyObserverInFlightByTabId.has(10), true, 'Still in flight at 50ms');

  // 2. Wait until after 70ms completes
  await manager.tick(20);

  // Now the 70ms callback should have completed and updated the cache
  assert.equal(manager.keyObserverInjectedTabIds.has(10), true, '70ms late callback must record success in cache');
  assert.equal(manager.keyObserverInFlightByTabId.has(10), false, 'In-flight promise should be cleared');

  // 3. Subsequent prepare call should resolve true immediately without calling executeScript again
  const secondResult = await manager.prepareShortcutKeyObserver(tab);
  assert.equal(secondResult, true, 'Subsequent call must resolve true immediately from cache');
  assert.equal(executeScriptCallCount, 1, 'executeScript must not be called again');
});

test('concurrent prepare calls for the same tab trigger executeScript only once', async () => {
  let executeScriptCallCount = 0;
  const mockChrome = {
    runtime: { lastError: null },
    scripting: {
      executeScript(options, callback) {
        executeScriptCallCount += 1;
        mockChrome.setTimeout(() => {
          callback();
        }, 20);
      }
    }
  };

  const manager = createObserverManager(mockChrome);
  const tab = { id: 20, windowId: 1, status: 'complete', url: 'https://example.com' };

  // Two concurrent calls
  const pending = Promise.all([
    manager.prepareShortcutKeyObserver(tab),
    manager.prepareShortcutKeyObserver(tab)
  ]);
  await manager.tick(20);
  const [res1, res2] = await pending;

  assert.equal(res1, true);
  assert.equal(res2, true);
  assert.equal(executeScriptCallCount, 1, 'Two concurrent calls must only trigger executeScript once');
  assert.equal(manager.keyObserverInjectedTabIds.has(20), true);
  assert.equal(manager.keyObserverInFlightByTabId.has(20), false);
});

test('executeScript failure is not cached in keyObserverInjectedTabIds', async () => {
  let executeScriptCallCount = 0;
  const mockChrome = {
    runtime: { lastError: null },
    scripting: {
      executeScript(options, callback) {
        executeScriptCallCount += 1;
        mockChrome.runtime.lastError = { message: 'Cannot access tab' };
        callback();
        mockChrome.runtime.lastError = null;
      }
    }
  };

  const manager = createObserverManager(mockChrome);
  const tab = { id: 30, windowId: 1, status: 'complete', url: 'https://example.com' };

  const result = await manager.prepareShortcutKeyObserver(tab);
  assert.equal(result, false, 'Failed executeScript must resolve false');
  assert.equal(manager.keyObserverInjectedTabIds.has(30), false, 'Failed injection must not be cached');
  assert.equal(manager.keyObserverInFlightByTabId.has(30), false, 'In-flight record must be cleaned up');
});

test('tab removal cleans up injected cache and in-flight map', () => {
  const mockChrome = { runtime: {}, scripting: {} };
  const manager = createObserverManager(mockChrome);

  manager.keyObserverInjectedTabIds.add(40);
  manager.keyObserverInFlightByTabId.set(40, Promise.resolve(true));

  assert.equal(manager.keyObserverInjectedTabIds.has(40), true);
  assert.equal(manager.keyObserverInFlightByTabId.has(40), true);

  manager.onTabRemoved(40);

  assert.equal(manager.keyObserverInjectedTabIds.has(40), false);
  assert.equal(manager.keyObserverInFlightByTabId.has(40), false);
});

test('armTabSwitcherShortcutReleaseObserverOnTab records static observer success without executeScript', async () => {
  const sentMessages = [];
  const h = createBackgroundHarness({
    configure(chrome) {
      chrome.tabs.sendMessage = (tabId, message, cb) => {
        sentMessages.push({ tabId, action: message.action });
        cb({ ok: true });
      };
    }
  });
  await h.flush();

  const tab = { id: 50, windowId: 1, status: 'complete', url: 'https://example.com' };
  h.run('armTabSwitcherShortcutReleaseObserverOnTab')(tab, {
    action: 'armTabSwitcherShortcutRelease',
    keys: ['Alt'],
    commandStartedAt: 10000
  });
  await h.flush();

  assert.equal(sentMessages.length, 1);
  assert.equal(h.calls.injections.length, 0, 'static observer hit must not call executeScript');
  assert.equal(h.run('keyObserverInjectedTabIds.has(50)'), true);
});

test('armTabSwitcherShortcutReleaseObserverOnTab lazily injects KEY_OBSERVER_FILES and re-arms on failure', async () => {
  let observerInjected = false;
  const armAttempts = [];
  const h = createBackgroundHarness({
    configure(chrome, clock) {
      chrome.tabs.sendMessage = (tabId, message, cb) => {
        armAttempts.push({ tabId, action: message.action, injected: observerInjected });
        if (!observerInjected) {
          chrome.runtime.lastError = { message: 'Could not establish connection. Receiving end does not exist.' };
          cb(undefined);
          chrome.runtime.lastError = null;
          return;
        }
        cb({ ok: true });
      };
      chrome.scripting.executeScript = (options, cb) => {
        h.calls.injections.push(options);
        clock.setTimeout(() => {
          if (Array.isArray(options.files) && options.files.includes('content/key-observer.js')) {
            observerInjected = true;
          }
          cb([{ result: { ok: true } }]);
        }, 0);
      };
    }
  });
  await h.flush();

  const tab = { id: 60, windowId: 1, status: 'complete', url: 'https://example.com/pre-install' };
  h.run('armTabSwitcherShortcutReleaseObserverOnTab')(tab, {
    action: 'armTabSwitcherShortcutRelease',
    keys: ['Alt'],
    commandStartedAt: 10000
  });
  await h.tick(0);

  assert.equal(h.calls.injections.length, 1, 'missing observer triggers lazy KEY_OBSERVER_FILES injection');
  assert.equal(h.calls.injections[0].target.tabId, 60);
  assert.equal(h.calls.injections[0].target.allFrames, true);
  assert.deepEqual(armAttempts, [
    { tabId: 60, action: 'armTabSwitcherShortcutRelease', injected: false },
    { tabId: 60, action: 'armTabSwitcherShortcutRelease', injected: true }
  ], 're-sends armTabSwitcherShortcutRelease once injection succeeds');
  assert.equal(h.run('keyObserverInjectedTabIds.has(60)'), true);
});

test('armTabSwitcherShortcutReleaseObserverOnTab skips lazy injection for discarded, loading, restricted, and extension-page tabs', async () => {
  const h = createBackgroundHarness({
    configure(chrome) {
      chrome.tabs.sendMessage = (_tabId, _message, cb) => {
        chrome.runtime.lastError = { message: 'Receiving end does not exist.' };
        cb(undefined);
        chrome.runtime.lastError = null;
      };
    }
  });
  await h.flush();

  const arm = h.run('armTabSwitcherShortcutReleaseObserverOnTab');
  const message = { action: 'armTabSwitcherShortcutRelease', keys: ['Alt'], commandStartedAt: 10000 };
  arm({ id: 70, windowId: 1, status: 'complete', discarded: true, url: 'https://example.com' }, message);
  arm({ id: 71, windowId: 1, status: 'loading', url: 'https://example.com' }, message);
  arm({ id: 72, windowId: 1, status: 'complete', url: 'chrome://settings/' }, message);
  arm({ id: 73, windowId: 1, status: 'complete', url: 'chrome-extension://test-extension/pages/onboarding.html' }, message);
  await h.flush();

  assert.equal(h.calls.injections.length, 0, 'guarded tabs must never trigger lazy executeScript injection');
});
