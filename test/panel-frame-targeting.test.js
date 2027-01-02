'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createBackgroundHarness } = require('./helpers/background-harness');

function recordSendMessageCalls(chrome, responder) {
  const calls = [];
  chrome.tabs.sendMessage = (tabId, payload, optionsOrCb, maybeCb) => {
    const hasOptions = typeof optionsOrCb !== 'function';
    const options = hasOptions ? optionsOrCb : undefined;
    const cb = hasOptions ? maybeCb : optionsOrCb;
    calls.push({
      tabId,
      action: payload && payload.action,
      payload,
      options: options ? { ...options } : undefined,
      argCount: hasOptions ? 4 : 3
    });
    if (typeof cb === 'function') {
      const response = responder ? responder(tabId, payload, options, chrome) : { ok: true };
      cb(response);
      chrome.runtime.lastError = null;
    }
  };
  return calls;
}

test('panel-only messages target { frameId: 0 } across all 7 actions', async () => {
  const active = { id: 10, windowId: 1, active: true, url: 'https://example.com/a', title: 'A' };
  const other = { id: 20, windowId: 1, active: false, url: 'https://example.com/b', title: 'B' };
  let calls;

  const h = createBackgroundHarness({
    tabs: [active, other],
    configure(chrome) {
      calls = recordSendMessageCalls(chrome, (_tabId, payload) => {
        switch (payload && payload.action) {
          case 'advanceOpenTabSwitcherFromCommand':
            return { ok: true, advanced: true };
          case 'openTabSwitcherFromCommand':
            return { ok: true };
          case 'getOpenTabSwitcherState':
            return { ok: true, open: true };
          case 'commitOpenTabSwitcherFromShortcutRelease':
            return { ok: true, committed: true };
          case 'setTabSwitcherCaptureVisibility':
            return { ok: true, expiresAt: 12000, hiddenExistingHost: false, captureWasActive: true };
          case 'updateTabSwitcherThumbnail':
          case 'updateTabSwitcherFavicons':
            return { ok: true };
          default:
            return { ok: true };
        }
      });
    }
  });
  await h.flush();

  // Mark tab 10 as panel-injected so sendTabSwitcherHostMessage and injectTabSwitcherOnTab use tabs.sendMessage.
  h.run('panelInjectedTabIds.add(10)');

  // 1. openTabSwitcherFromCommand (via injectTabSwitcherOnTab)
  await new Promise((resolve) => {
    h.run('injectTabSwitcherOnTab')(active, [active, other], {
      currentTabId: 10,
      tabZoomFactor: 1,
      onOpenComplete: resolve
    });
  });

  // 2. advanceOpenTabSwitcherFromCommand (via advanceExistingTabSwitcherOnTab)
  const advanced = await new Promise((resolve) => {
    h.run('advanceExistingTabSwitcherOnTab')(active, 'commands-tab-switcher', resolve);
  });
  assert.equal(advanced, true);

  // 3. updateTabSwitcherThumbnail (via postTabSwitcherThumbnailUpdate -> sendTabSwitcherHostMessage)
  const thumbUpdated = await h.run('postTabSwitcherThumbnailUpdate')(active, {
    tabId: 20,
    url: 'https://example.com/b',
    thumbnail: 'data:image/webp;base64,AAAA',
    thumbnailStatus: 'ok'
  });
  assert.equal(thumbUpdated, true);

  // 4. updateTabSwitcherFavicons (via postTabSwitcherFaviconUpdates -> sendTabSwitcherHostMessage)
  const faviconsUpdated = await h.run('postTabSwitcherFaviconUpdates')(active, [
    { tabId: 20, favIconUrl: 'data:image/png;base64,BBBB' }
  ], 1);
  assert.equal(faviconsUpdated, true);

  // 5. setTabSwitcherCaptureVisibility (via setTabSwitcherCaptureVisibility -> sendTabSwitcherHostMessage)
  const captureVis = await h.run('setTabSwitcherCaptureVisibility')(active, true, 'tok-1', true);
  assert.equal(captureVis.ok, true);

  // 6. getOpenTabSwitcherState (via getOpenTabSwitcherState -> sendTabSwitcherHostMessage)
  const state = await h.run('getOpenTabSwitcherState')(active);
  assert.equal(state.open, true);

  // 7. commitOpenTabSwitcherFromShortcutRelease (via commitOpenTabSwitcherFromShortcutReleaseOnTab -> sendTabSwitcherHostMessage)
  const committed = await h.run('commitOpenTabSwitcherFromShortcutReleaseOnTab')(active);
  assert.equal(committed, true);

  const expectedPanelActions = [
    'openTabSwitcherFromCommand',
    'advanceOpenTabSwitcherFromCommand',
    'updateTabSwitcherThumbnail',
    'updateTabSwitcherFavicons',
    'setTabSwitcherCaptureVisibility',
    'getOpenTabSwitcherState',
    'commitOpenTabSwitcherFromShortcutRelease'
  ];

  for (const action of expectedPanelActions) {
    const matching = calls.filter((c) => c.action === action);
    assert.ok(matching.length >= 1, `expected at least one ${action} call`);
    for (const call of matching) {
      assert.equal(call.argCount, 4, `${action} must pass options argument`);
      assert.deepEqual(call.options, { frameId: 0 }, `${action} must target { frameId: 0 }`);
    }
  }
});

test('shortcut-release observer messages omit frameId so all frames receive arm and disarm', async () => {
  const active = { id: 10, windowId: 1, active: true, status: 'complete', url: 'https://example.com/a', title: 'A' };
  let calls;
  let observerInjected = false;

  const h = createBackgroundHarness({
    tabs: [active],
    configure(chrome) {
      calls = recordSendMessageCalls(chrome, (_tabId, payload, _options, chromeApi) => {
        if (payload && payload.action === 'armTabSwitcherShortcutRelease' && !observerInjected) {
          chromeApi.runtime.lastError = { message: 'Could not establish connection. Receiving end does not exist.' };
          return undefined;
        }
        return { ok: true };
      });
      chrome.scripting.executeScript = (_opts, cb) => {
        observerInjected = true;
        const prevErr = chrome.runtime.lastError;
        chrome.runtime.lastError = null;
        cb([{ result: { ok: true } }]);
        chrome.runtime.lastError = prevErr;
      };
    }
  });
  await h.flush();

  // Trigger armTabSwitcherShortcutRelease (first attempt fails -> injects key-observer -> retries)
  h.run('armTabSwitcherShortcutReleaseObserverOnTab')(active, {
    action: 'armTabSwitcherShortcutRelease',
    keys: ['Alt'],
    commandStartedAt: 10000
  });
  await h.flush();
  // Clear any residual lastError from first failed attempt in mock
  h.chrome.runtime.lastError = null;

  // Trigger disarmTabSwitcherShortcutRelease via sendReleaseObserverControlMessageToTabId
  h.run('sendReleaseObserverControlMessageToTabId')(active.id, {
    action: 'disarmTabSwitcherShortcutRelease'
  });
  await h.flush();

  const armCalls = calls.filter((c) => c.action === 'armTabSwitcherShortcutRelease');
  assert.equal(armCalls.length, 2, 'expected initial arm call plus post-injection retry');
  for (const call of armCalls) {
    assert.equal(call.argCount, 3, 'armTabSwitcherShortcutRelease must omit options argument');
    assert.equal(call.options, undefined, 'armTabSwitcherShortcutRelease must not specify frameId');
  }

  const disarmCalls = calls.filter((c) => c.action === 'disarmTabSwitcherShortcutRelease');
  assert.equal(disarmCalls.length, 1, 'expected disarm call');
  assert.equal(disarmCalls[0].argCount, 3, 'disarmTabSwitcherShortcutRelease must omit options argument');
  assert.equal(disarmCalls[0].options, undefined, 'disarmTabSwitcherShortcutRelease must not specify frameId');
});

test('panel messages targeting frameId 0 still evict panelInjectedTabIds and fall back to executeScript on lastError', async () => {
  const active = { id: 10, windowId: 1, active: true, url: 'https://example.com/a', title: 'A' };
  let calls;

  const h = createBackgroundHarness({
    tabs: [active],
    configure(chrome) {
      calls = recordSendMessageCalls(chrome, (_tabId, _payload, _options, chromeApi) => {
        chromeApi.runtime.lastError = { message: 'Could not establish connection. Receiving end does not exist.' };
        return undefined;
      });
      const origExecuteScript = chrome.scripting.executeScript;
      chrome.scripting.executeScript = (opts, cb) => {
        const prevErr = chrome.runtime.lastError;
        chrome.runtime.lastError = null;
        origExecuteScript(opts, cb);
        chrome.runtime.lastError = prevErr;
      };
    }
  });
  await h.flush();

  h.run('panelInjectedTabIds.add(10)');
  const state = await h.run('getOpenTabSwitcherState')(active);
  assert.equal(state.ok, true);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].options, { frameId: 0 });
  assert.equal(h.run('panelInjectedTabIds.has(10)'), false, 'stale tab ID evicted after frame 0 sendMessage failure');
  assert.equal(h.calls.injections.length, 1, 'fell back to executeScript after frame 0 sendMessage failure');
});

test('multi-iframe delivery simulation: 0 subframe deliveries for panel messages, all frames for arm/disarm', async () => {
  const active = { id: 10, windowId: 1, active: true, url: 'https://example.com/a', title: 'A' };
  const IFRAME_COUNT = 30;
  const deliveredByAction = new Map();

  const h = createBackgroundHarness({
    tabs: [active],
    configure(chrome) {
      chrome.tabs.sendMessage = (_tabId, payload, optionsOrCb, maybeCb) => {
        const hasOptions = typeof optionsOrCb !== 'function';
        const options = hasOptions ? optionsOrCb : undefined;
        const cb = hasOptions ? maybeCb : optionsOrCb;
        const action = payload && payload.action;
        const frameTargets = options && typeof options.frameId === 'number'
          ? [options.frameId]
          : Array.from({ length: IFRAME_COUNT + 1 }, (_, i) => i);
        const topDeliveries = frameTargets.filter((f) => f === 0).length;
        const subframeDeliveries = frameTargets.filter((f) => f !== 0).length;
        const prev = deliveredByAction.get(action) || { top: 0, subframes: 0 };
        deliveredByAction.set(action, {
          top: prev.top + topDeliveries,
          subframes: prev.subframes + subframeDeliveries
        });
        if (typeof cb === 'function') {
          cb({ ok: true, advanced: true, open: true, committed: true });
        }
      };
    }
  });
  await h.flush();
  h.run('panelInjectedTabIds.add(10)');

  await new Promise((r) => h.run('injectTabSwitcherOnTab')(active, [active], {
    currentTabId: 10,
    tabZoomFactor: 1,
    onOpenComplete: r
  }));
  await new Promise((r) => h.run('advanceExistingTabSwitcherOnTab')(active, 'commands-tab-switcher', r));
  await h.run('postTabSwitcherThumbnailUpdate')(active, { tabId: 20, url: 'https://example.com/b', thumbnail: 'data:image/webp;base64,AAAA', thumbnailStatus: 'ok' });
  await h.run('postTabSwitcherFaviconUpdates')(active, [{ tabId: 20, favIconUrl: 'data:image/png;base64,BBBB' }], 1);
  await h.run('setTabSwitcherCaptureVisibility')(active, true, 'tok', true);
  await h.run('getOpenTabSwitcherState')(active);
  await h.run('commitOpenTabSwitcherFromShortcutReleaseOnTab')(active);
  h.run('armTabSwitcherShortcutReleaseObserverOnTab')(active, { action: 'armTabSwitcherShortcutRelease', keys: ['Alt'], commandStartedAt: 10000 });
  h.run('sendReleaseObserverControlMessageToTabId')(active.id, { action: 'disarmTabSwitcherShortcutRelease' });
  await h.flush();

  for (const action of [
    'openTabSwitcherFromCommand',
    'advanceOpenTabSwitcherFromCommand',
    'updateTabSwitcherThumbnail',
    'updateTabSwitcherFavicons',
    'setTabSwitcherCaptureVisibility',
    'getOpenTabSwitcherState',
    'commitOpenTabSwitcherFromShortcutRelease'
  ]) {
    const counts = deliveredByAction.get(action);
    assert.deepEqual(counts, { top: 1, subframes: 0 }, `${action} must deliver only to top frame`);
  }

  assert.deepEqual(
    deliveredByAction.get('armTabSwitcherShortcutRelease'),
    { top: 1, subframes: IFRAME_COUNT },
    'armTabSwitcherShortcutRelease must deliver to top frame and all subframes'
  );
  assert.deepEqual(
    deliveredByAction.get('disarmTabSwitcherShortcutRelease'),
    { top: 1, subframes: IFRAME_COUNT },
    'disarmTabSwitcherShortcutRelease must deliver to top frame and all subframes'
  );
});
