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
  worker.chrome.tabs.sendMessage = (tabId, request, callback) => {
    if (request.action === 'openTabSwitcherFromCommand') {
      page.sandbox.window._quickswitch_toggleTabSwitcher_2026_unique_(request.context);
      acknowledgeOpen = () => callback({ ok: true });
    } else {
      sendMessage(tabId, request, callback);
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
