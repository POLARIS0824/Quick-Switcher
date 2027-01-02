'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createBackgroundHarness } = require('./helpers/background-harness');
const { setupPanelTestEnvironment } = require('./helpers/panel-harness');

const HOST_ID = '_quickswitch_tab_switcher_host_2026_unique_';
const HOST = { id: 10, windowId: 1, active: true, status: 'complete', url: 'https://example.com/a' };
const FALLBACK = { id: 20, windowId: 1, active: false, status: 'complete', url: 'https://example.com/b' };
const SENDER = { tab: HOST, frameId: 0, documentId: 'host-document', documentLifecycle: 'active' };

const trustedEvent = {
  isTrusted: true,
  preventDefault() {},
  stopPropagation() {},
  stopImmediatePropagation() {}
};

function background(session, initialTabs = [HOST, FALLBACK]) {
  return createBackgroundHarness({
    tabs: initialTabs,
    session,
    configure(chrome, { tabs }) {
      chrome.tabs.remove = (ids, cb) => {
        [].concat(ids).forEach(id => tabs.delete(id));
        if (cb) cb();
      };
    }
  });
}

async function deferHostClose(initialWorker = background()) {
  let worker = initialWorker;
  let deferredCloseId;
  const page = setupPanelTestEnvironment((request, cb) => {
    worker.chrome.runtime.onMessage.emit(request, SENDER, response => {
      if (request.action === 'closeTab') {
        deferredCloseId = response.deferredCloseId;
      }
      cb(response);
    });
  }, {
    Date: worker.context.Date,
    setTimeout: worker.context.setTimeout,
    clearTimeout: worker.context.clearTimeout
  });
  await worker.flush();
  page.sandbox.window._quickswitch_toggleTabSwitcher_2026_unique_({
    tabs: [HOST, FALLBACK], currentTabId: HOST.id, selectedIndex: 1, showCloseButton: true
  });
  const host = page.rootEl.children.find(child => child.id === HOST_ID);
  const hostCard = host.shadowRoot.querySelectorAll('.x-tab-switcher-card')[0];
  hostCard.querySelector('.x-tab-switcher-close-btn').dispatchEvent({ ...trustedEvent, type: 'click' });
  await worker.flush();
  assert.ok(worker.tabs.has(HOST.id), 'The host remains open while its panel is visible');
  return {
    get worker() { return worker; },
    get deferredCloseId() { return deferredCloseId; },
    hostCard,
    restart() { worker = background(worker.data.session); },
    async press(key) {
      page.mockWindow.dispatchWindowEvent({ ...trustedEvent, type: 'keydown', key });
      await worker.flush();
    }
  };
}

test('a delayed switch cannot consume a later close request from the same document', async () => {
  const worker = background();
  const closeRequest = { action: 'closeTab', tabId: HOST.id, remainingCount: 1, fallbackTargetTabId: FALLBACK.id };
  const firstClose = await worker.message(closeRequest, SENDER);
  assert.equal(firstClose.ok, true);

  const update = worker.chrome.tabs.update;
  let completeActivation;
  worker.chrome.tabs.update = (tabId, values, callback) => {
    completeActivation = () => update(tabId, values, callback);
  };
  const firstSwitch = worker.message({
    action: 'switchToTab', tabId: FALLBACK.id, windowId: FALLBACK.windowId, deferredCloseId: firstClose.deferredCloseId
  }, SENDER);
  await worker.flush();
  assert.equal(typeof completeActivation, 'function');

  const secondClose = await worker.message(closeRequest, SENDER);
  assert.equal(secondClose.ok, true);
  assert.equal(typeof firstClose.deferredCloseId, 'string');
  assert.equal(typeof secondClose.deferredCloseId, 'string');
  assert.notEqual(firstClose.deferredCloseId, secondClose.deferredCloseId);
  worker.chrome.tabs.update = update;
  completeActivation();
  assert.equal((await firstSwitch).ok, true);
  assert.ok(worker.tabs.has(HOST.id), 'The first switch must leave the second request pending');

  await worker.message({
    action: 'notifyTabSwitcherPanelClosed', closeReason: 'visibilitychange', deferredCloseId: secondClose.deferredCloseId
  }, SENDER);
  assert.equal(worker.tabs.has(HOST.id), false, 'The second receipt can still close the host');
});

test('Escape leaves the host open when the close acknowledgement arrived after the panel timeout', async () => {
  const worker = background();
  await worker.flush();
  worker.run('recordRecentSwitcherTab')(HOST);
  await worker.tick(400);
  const set = worker.chrome.storage.session.set;
  let completeWrite;
  worker.chrome.storage.session.set = (value, callback) => {
    completeWrite = () => {
      worker.chrome.storage.session.set = set;
      set(value, callback);
    };
  };
  const scenario = await deferHostClose(worker);
  assert.equal(typeof completeWrite, 'function');
  assert.equal(scenario.hostCard.dataset.closing, 'true');

  await worker.tick(5000);
  assert.equal(scenario.hostCard.dataset.closing, undefined, 'The panel restored the host card');
  completeWrite();
  await worker.flush();
  assert.equal(typeof scenario.deferredCloseId, 'string', 'The background eventually acknowledged the close');
  await scenario.press('Escape');
  assert.ok(worker.tabs.has(HOST.id), 'Escape must leave the restored tab open');
  assert.ok(worker.run('recentTabTracker.getStackSnapshot()').some(tab => tab.id === HOST.id));
  assert.deepEqual(worker.calls.activations, []);
});

test('selecting a tab finishes the panel’s acknowledged close of its host', async () => {
  const scenario = await deferHostClose();
  await scenario.press('Enter');
  assert.equal(scenario.worker.tabs.has(HOST.id), false);
  assert.deepEqual(scenario.worker.calls.activations, [FALLBACK.id]);
});

test('a panel from before a same-URL reload cannot close its host tab', async () => {
  const scenario = await deferHostClose();
  scenario.worker.chrome.tabs.onUpdated.emit(HOST.id, { status: 'loading' }, { ...HOST, status: 'loading' });
  await scenario.press('Escape');
  assert.ok(scenario.worker.tabs.has(HOST.id), 'Escape left the reloading tab open');
  assert.deepEqual(scenario.worker.calls.activations, []);
});

test('an unchanged document can finish deferred close after a worker restart', async () => {
  const scenario = await deferHostClose();
  scenario.restart();
  await scenario.press('Escape');
  assert.equal(scenario.worker.tabs.has(HOST.id), false);
  assert.deepEqual(scenario.worker.calls.activations, [FALLBACK.id]);
});

test('a reload observed by a restarted worker still revokes deferred close', async () => {
  const scenario = await deferHostClose();
  scenario.restart();
  scenario.worker.chrome.tabs.onUpdated.emit(HOST.id, { status: 'loading' }, { ...HOST, status: 'loading' });
  await scenario.press('Escape');
  assert.ok(scenario.worker.tabs.has(HOST.id));
  assert.deepEqual(scenario.worker.calls.activations, []);
});

test('another document in the same tab cannot finish a deferred close', async () => {
  const scenario = await deferHostClose();
  await scenario.worker.message({
    action: 'notifyTabSwitcherPanelClosed',
    closeReason: 'escape',
    fallbackTargetTabId: FALLBACK.id,
    deferredCloseId: scenario.deferredCloseId
  }, { ...SENDER, documentId: 'replacement-document' });
  await scenario.worker.flush();
  assert.ok(scenario.worker.tabs.has(HOST.id), 'A replacement document cannot close the tab');
  await scenario.press('Escape');
  assert.equal(scenario.worker.tabs.has(HOST.id), false, 'The original document can still close it');
});

test('a URL-only navigation revokes the pending close', async () => {
  const scenario = await deferHostClose();
  const url = 'https://example.com/a#another-section';
  scenario.worker.chrome.tabs.onUpdated.emit(HOST.id, { url }, { ...HOST, url });
  await scenario.press('Escape');
  assert.ok(scenario.worker.tabs.has(HOST.id));
  assert.deepEqual(scenario.worker.calls.activations, []);
});

test('an in-flight storage write cannot restore a revoked close after restart', async () => {
  const worker = background();
  await worker.flush();
  const set = worker.chrome.storage.session.set;
  let completeWrite;
  let attemptedCloseId;
  worker.chrome.storage.session.set = (value, callback) => {
    attemptedCloseId = value['switcher:deferred-close:' + HOST.id].id;
    completeWrite = () => set(value, callback);
  };
  const close = worker.message({ action: 'closeTab', tabId: HOST.id, remainingCount: 1 }, SENDER);
  await worker.flush();
  assert.equal(typeof completeWrite, 'function');
  worker.chrome.tabs.onUpdated.emit(HOST.id, { status: 'loading' }, { ...HOST, status: 'loading' });
  completeWrite();
  const response = await close;
  assert.equal(response.ok, false);
  assert.equal(response.deferredCloseId, undefined);
  await worker.flush();

  const restarted = background(worker.data.session);
  await restarted.message({
    action: 'notifyTabSwitcherPanelClosed', closeReason: 'escape', deferredCloseId: attemptedCloseId
  }, SENDER);
  assert.ok(restarted.tabs.has(HOST.id));
});

test('navigation during fallback activation leaves the host tab open', async () => {
  const scenario = await deferHostClose();
  const update = scenario.worker.chrome.tabs.update;
  let completeActivation;
  scenario.worker.chrome.tabs.update = (tabId, values, callback) => {
    completeActivation = () => update(tabId, values, callback);
  };
  await scenario.press('Escape');
  assert.equal(typeof completeActivation, 'function');
  scenario.worker.chrome.tabs.onUpdated.emit(HOST.id, { status: 'loading' }, { ...HOST, status: 'loading' });
  completeActivation();
  await scenario.worker.flush();
  assert.ok(scenario.worker.tabs.has(HOST.id));
});

test('another profile cannot consume the stored deferred close', async () => {
  const scenario = await deferHostClose();
  scenario.restart();
  await scenario.worker.message({
    action: 'notifyTabSwitcherPanelClosed', closeReason: 'escape', deferredCloseId: scenario.deferredCloseId
  }, {
    ...SENDER, tab: { ...HOST, incognito: true }
  });
  assert.ok(scenario.worker.tabs.has(HOST.id));
  assert.deepEqual(scenario.worker.calls.activations, []);
  await scenario.press('Escape');
  assert.equal(scenario.worker.tabs.has(HOST.id), false);
});

test('an incognito host can finish deferred close after a worker restart', async () => {
  const tab = { ...HOST, incognito: true };
  const tabs = [tab, { ...FALLBACK, incognito: true }];
  const sender = { ...SENDER, tab };
  const worker = background(undefined, tabs);
  const marked = await worker.message({
    action: 'closeTab', tabId: HOST.id, remainingCount: 1, fallbackTargetTabId: FALLBACK.id
  }, sender);
  assert.equal(marked.ok, true);

  const restarted = background(worker.data.session, tabs);
  await restarted.message({
    action: 'notifyTabSwitcherPanelClosed', closeReason: 'escape', deferredCloseId: marked.deferredCloseId
  }, sender);
  assert.equal(restarted.tabs.has(HOST.id), false);
  assert.deepEqual(restarted.calls.activations, [FALLBACK.id]);
  assert.deepEqual(worker.data.local, {});
});

test('a late close request cannot reauthorize a tab with a provisional navigation', async () => {
  const worker = background();
  const liveTab = worker.tabs.get(HOST.id);
  liveTab.status = 'loading';
  liveTab.pendingUrl = HOST.url;
  worker.chrome.tabs.onUpdated.emit(HOST.id, { status: 'loading' }, liveTab);
  await worker.flush();

  const close = await worker.message({ action: 'closeTab', tabId: HOST.id, remainingCount: 1 }, SENDER);
  assert.equal(close.ok, false);
  await worker.message({ action: 'notifyTabSwitcherPanelClosed', closeReason: 'escape' }, SENDER);
  assert.ok(worker.tabs.has(HOST.id));
});

test('revocation survives a transient session storage removal failure', async () => {
  const scenario = await deferHostClose();
  const remove = scenario.worker.chrome.storage.session.remove;
  scenario.worker.chrome.storage.session.remove = (key, callback) => {
    scenario.worker.chrome.storage.session.remove = remove;
    scenario.worker.chrome.runtime.lastError = { message: 'transient session storage error' };
    callback();
    scenario.worker.chrome.runtime.lastError = null;
  };
  scenario.worker.chrome.tabs.onUpdated.emit(HOST.id, { status: 'loading' }, { ...HOST, status: 'loading' });
  await scenario.worker.flush();
  scenario.restart();
  await scenario.press('Escape');
  assert.ok(scenario.worker.tabs.has(HOST.id));
});

test('a host close clicked before the open acknowledgement still takes effect', async () => {
  const worker = background();
  const page = setupPanelTestEnvironment((request, cb) => {
    worker.chrome.runtime.onMessage.emit(request, SENDER, cb);
  }, {
    Date: worker.context.Date,
    setTimeout: worker.context.setTimeout,
    clearTimeout: worker.context.clearTimeout
  });
  const sendMessage = worker.chrome.tabs.sendMessage;
  let acknowledgeOpen;
  worker.chrome.tabs.sendMessage = (tabId, request, optionsOrCb, maybeCb) => {
    const callback = typeof optionsOrCb === 'function' ? optionsOrCb : maybeCb;
    if (request.action === 'openTabSwitcherFromCommand') {
      page.sandbox.window._quickswitch_toggleTabSwitcher_2026_unique_(request.context);
      acknowledgeOpen = () => callback({ ok: true });
    } else if (typeof optionsOrCb === 'function') {
      sendMessage(tabId, request, optionsOrCb);
    } else {
      sendMessage(tabId, request, optionsOrCb, maybeCb);
    }
  };
  await worker.flush();
  worker.run('panelInjectedTabIds.add(10)');
  worker.chrome.commands.onCommand.emit('show-tab-switcher');
  await worker.flush();
  assert.equal(typeof acknowledgeOpen, 'function');
  const host = page.rootEl.children.find(child => child.id === HOST_ID);
  host.shadowRoot.querySelectorAll('[data-tab-id="10"]')[0].querySelector('.x-tab-switcher-close-btn')
    .dispatchEvent({ ...trustedEvent, type: 'click' });
  await worker.flush();
  assert.ok(worker.tabs.has(HOST.id));
  acknowledgeOpen();
  await worker.flush();
  page.mockWindow.dispatchWindowEvent({ ...trustedEvent, type: 'keydown', key: 'Escape' });
  await worker.flush();
  assert.equal(worker.tabs.has(HOST.id), false);
});

test('tabs.onUpdated, tabs.onRemoved, and injectOnHost issue 0 deferred-close session removals when no record exists', async () => {
  const initialTabs = Array.from({ length: 22 }, (_, i) => ({
    id: 100 + i,
    windowId: 1,
    active: i === 0,
    status: 'complete',
    url: `https://example.com/page-${i}`,
    title: `Page ${i}`
  }));
  const removedKeys = [];
  let sessionGetCount = 0;
  const worker = createBackgroundHarness({
    tabs: initialTabs,
    configure(chrome) {
      const origRemove = chrome.storage.session.remove;
      const origGet = chrome.storage.session.get;
      chrome.storage.session.remove = (keys, cb) => {
        removedKeys.push(...[].concat(keys));
        origRemove(keys, cb);
      };
      chrome.storage.session.get = (keys, cb) => {
        sessionGetCount += 1;
        origGet(keys, cb);
      };
    }
  });
  await worker.flush();
  assert.equal(worker.run('sessionCoordinator.isDeferredCloseIndexHydrated()'), true);
  assert.equal(worker.run('sessionCoordinator.activeDeferredCloseTabIds.size'), 0);

  const sessionGetsAfterStartup = sessionGetCount;
  removedKeys.length = 0;

  // 50 tabs.onUpdated events
  for (let i = 0; i < 50; i++) {
    const tab = initialTabs[i % initialTabs.length];
    worker.chrome.tabs.onUpdated.emit(tab.id, { status: 'loading' }, { ...tab, status: 'loading' });
  }
  await worker.flush();
  assert.deepEqual(removedKeys, [], 'tabs.onUpdated must issue 0 chrome.storage.session.remove calls');

  // 20 tabs.onRemoved events
  for (let i = 2; i < 22; i++) {
    worker.chrome.tabs.onRemoved.emit(initialTabs[i].id, { windowId: 1, isWindowClosing: false });
  }
  await worker.flush();
  const deferredCloseRemovals = removedKeys.filter(k => String(k).startsWith('switcher:deferred-close:'));
  assert.deepEqual(deferredCloseRemovals, [], 'tabs.onRemoved must issue 0 deferred-close removals');

  // injectOnHost via show-tab-switcher
  removedKeys.length = 0;
  worker.chrome.commands.onCommand.emit('show-tab-switcher');
  await worker.flush();
  assert.deepEqual(
    removedKeys.filter(k => String(k).startsWith('switcher:deferred-close:')),
    [],
    'injectOnHost must issue 0 deferred-close removals'
  );
  assert.equal(
    sessionGetCount,
    sessionGetsAfterStartup,
    'panel open after startup hydration must add 0 extra chrome.storage.session.get calls'
  );
});

test('pre-restart deferred-close record is hydrated and revoked on tabs.onUpdated before ensureLoaded completes', async () => {
  const scenario = await deferHostClose();
  let resumeSyncGet;
  let fallbackGetCount = 0;
  const restarted = createBackgroundHarness({
    tabs: [HOST, FALLBACK],
    session: scenario.worker.data.session,
    configure(chrome, { tabs }) {
      chrome.tabs.remove = (ids, cb) => {
        [].concat(ids).forEach(id => tabs.delete(id));
        if (cb) cb();
      };
      const origSyncGet = chrome.storage.sync.get;
      chrome.storage.sync.get = (keys, cb) => {
        resumeSyncGet = () => origSyncGet(keys, cb);
      };
      const origSessionGet = chrome.storage.session.get;
      let pendingFallbackCallbacks = [];
      let startupGetDone = false;
      chrome.storage.session.get = (keys, cb) => {
        if (keys === null && !startupGetDone) {
          startupGetDone = true;
          origSessionGet(keys, cb);
          return;
        }
        if (keys === null) {
          fallbackGetCount += 1;
          pendingFallbackCallbacks.push(() => origSessionGet(keys, cb));
          return;
        }
        origSessionGet(keys, cb);
      };
      chrome._flushFallbackGets = () => {
        const list = pendingFallbackCallbacks.splice(0, pendingFallbackCallbacks.length);
        list.forEach(fn => fn());
      };
    }
  });

  await restarted.flush();
  assert.equal(restarted.run('sessionStateStorage.isLoaded()'), false, 'ensureLoaded is still blocked on beforeHydrate');
  assert.equal(restarted.run('sessionCoordinator.isDeferredCloseIndexHydrated()'), false);

  // Fire concurrent tabs.onUpdated events before ensureLoaded completes
  restarted.chrome.tabs.onUpdated.emit(HOST.id, { status: 'loading' }, { ...HOST, status: 'loading' });
  restarted.chrome.tabs.onUpdated.emit(FALLBACK.id, { status: 'loading' }, { ...FALLBACK, status: 'loading' });
  await restarted.flush();
  assert.equal(fallbackGetCount, 1, 'fallback chrome.storage.session.get(null) must be deduplicated across tabs');

  restarted.chrome._flushFallbackGets();
  await restarted.flush();
  assert.equal(restarted.run('sessionCoordinator.isDeferredCloseIndexHydrated()'), true);
  assert.equal(restarted.data.session['switcher:deferred-close:' + HOST.id], undefined, 'pre-restart record was revoked');

  await restarted.message({
    action: 'notifyTabSwitcherPanelClosed',
    closeReason: 'escape',
    fallbackTargetTabId: FALLBACK.id,
    deferredCloseId: scenario.deferredCloseId
  }, SENDER);
  assert.ok(restarted.tabs.has(HOST.id), 'revoked pre-restart record must not close the tab');
  assert.deepEqual(restarted.calls.activations, []);

  // Unblocking ensureLoaded afterward must not re-populate the revoked tab ID
  resumeSyncGet();
  await restarted.flush();
  assert.equal(restarted.run('sessionStateStorage.isLoaded()'), true);
  assert.equal(restarted.run('sessionCoordinator.activeDeferredCloseTabIds.has(10)'), false);
});

test('null tombstones are ignored during hydration and transient hydration failure falls through to remove', async () => {
  // Part 1: null tombstone is ignored during hydration
  const removedInTombstoneRun = [];
  const tombstoneWorker = createBackgroundHarness({
    tabs: [HOST, FALLBACK],
    session: { ['switcher:deferred-close:' + HOST.id]: null },
    configure(chrome) {
      const origRemove = chrome.storage.session.remove;
      chrome.storage.session.remove = (keys, cb) => {
        removedInTombstoneRun.push(...[].concat(keys));
        origRemove(keys, cb);
      };
    }
  });
  await tombstoneWorker.flush();
  assert.equal(tombstoneWorker.run('sessionCoordinator.isDeferredCloseIndexHydrated()'), true);
  assert.equal(tombstoneWorker.run('sessionCoordinator.activeDeferredCloseTabIds.has(10)'), false);
  tombstoneWorker.chrome.tabs.onUpdated.emit(HOST.id, { status: 'loading' }, { ...HOST, status: 'loading' });
  await tombstoneWorker.flush();
  assert.deepEqual(removedInTombstoneRun, [], 'tombstone null entry must not trigger storage removal');

  // Part 2: transient hydration failure leaves index unhydrated and falls through to remove
  const record = { id: 'pre-restart-id', documentId: SENDER.documentId, incognito: false, fallbackTargetTabId: FALLBACK.id };
  const removedOnFailure = [];
  const failingWorker = createBackgroundHarness({
    tabs: [HOST, FALLBACK],
    session: { ['switcher:deferred-close:' + HOST.id]: record },
    configure(chrome) {
      const origRemove = chrome.storage.session.remove;
      chrome.storage.session.get = (keys, cb) => {
        if (keys === null) {
          chrome.runtime.lastError = { message: 'transient get failure' };
          cb(undefined);
          chrome.runtime.lastError = null;
          return;
        }
        cb({ ['switcher:deferred-close:' + HOST.id]: record });
      };
      chrome.storage.session.remove = (keys, cb) => {
        removedOnFailure.push(...[].concat(keys));
        origRemove(keys, cb);
      };
    }
  });
  await failingWorker.flush();
  assert.equal(failingWorker.run('sessionCoordinator.isDeferredCloseIndexHydrated()'), false);
  failingWorker.chrome.tabs.onUpdated.emit(HOST.id, { status: 'loading' }, { ...HOST, status: 'loading' });
  await failingWorker.flush();
  assert.equal(failingWorker.run('sessionCoordinator.isDeferredCloseIndexHydrated()'), false);
  assert.ok(
    removedOnFailure.includes('switcher:deferred-close:' + HOST.id),
    'transient hydration failure must fall through to chrome.storage.session.remove'
  );
  assert.equal(failingWorker.data.session['switcher:deferred-close:' + HOST.id], undefined);
});

