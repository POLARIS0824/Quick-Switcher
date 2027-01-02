'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { setupPanelTestEnvironment, createMockElement } = require('./helpers/panel-harness');
const { createBackgroundHarness } = require('./helpers/background-harness');

const HOST_ID = '_quickswitch_tab_switcher_host_2026_unique_';
const HOST_STATE_KEY = '_quickswitchTabSwitcherHostState_2026_unique_';

function createDecoyElement(page, parent) {
  const decoy = createMockElement('div');
  decoy.id = HOST_ID;
  decoy.style.setProperty('visibility', 'visible');
  let removeCalled = false;
  const origRemove = decoy.remove.bind(decoy);
  decoy.remove = () => {
    removeCalled = true;
    origRemove();
  };
  (parent || page.rootEl).appendChild(decoy);
  return {
    decoy,
    wasRemoved: () => removeCalled
  };
}

function runSerializedInPage(sandbox, fn, args) {
  const source = '(' + fn.toString() + ')(...' + JSON.stringify(args) + ')';
  return toPlain(vm.runInContext(source, sandbox));
}

function toPlain(value) {
  return value && typeof value === 'object' ? { ...value } : value;
}

test('decoy host element cannot block toggleTabSwitcher, spoof state, or be removed/mutated', () => {
  const page = setupPanelTestEnvironment();
  // Insert decoy first in rootEl so document.getElementById(HOST_ID) always returns the decoy!
  const { decoy, wasRemoved } = createDecoyElement(page, page.rootEl);
  assert.equal(page.mockDoc.getElementById(HOST_ID), decoy);

  // 1. getOpenTabSwitcherState must return open: false when only decoy exists
  const stateBefore = toPlain(page.sandbox.window._quickswitch_handleTabSwitcherHostMessage_2026_unique_({
    action: 'getOpenTabSwitcherState'
  }));
  assert.deepEqual(stateBefore, { ok: true, open: false });

  // 2. Serialized getOpenTabSwitcherStateInPage must return open: false
  const bg = createBackgroundHarness();
  const getOpenStateFn = bg.run('getOpenTabSwitcherStateInPage');
  const inPageBefore = runSerializedInPage(page.sandbox, getOpenStateFn, [HOST_ID]);
  assert.deepEqual(inPageBefore, { ok: true, open: false });

  // 3. Message actions targeting an open host must ignore the decoy
  assert.deepEqual(
    toPlain(page.sandbox.window._quickswitch_handleTabSwitcherHostMessage_2026_unique_({
      action: 'updateTabSwitcherThumbnail',
      tabId: 10,
      url: 'https://example.com/1',
      thumbnail: 'data:image/webp;base64,AAA'
    })),
    { ok: false, reason: 'tab_switcher_host_missing' }
  );
  assert.deepEqual(
    toPlain(page.sandbox.window._quickswitch_handleTabSwitcherHostMessage_2026_unique_({
      action: 'advanceOpenTabSwitcherFromCommand',
      offset: 1
    })),
    { ok: true, open: false, advanced: false, suppressed: false }
  );
  assert.deepEqual(
    toPlain(page.sandbox.window._quickswitch_handleTabSwitcherHostMessage_2026_unique_({
      action: 'commitOpenTabSwitcherFromShortcutRelease'
    })),
    { ok: false, committed: false }
  );

  // 4. toggleTabSwitcher must mount a real host instead of returning reason: 'already-open'
  const tabs = [
    { id: 10, title: 'Tab A', url: 'https://example.com/a' },
    { id: 20, title: 'Tab B', url: 'https://example.com/b' }
  ];
  const toggleRes = page.sandbox.window._quickswitch_toggleTabSwitcher_2026_unique_({
    tabs,
    selectedIndex: 1,
    shortcut: 'Alt+Q',
    advanceOnExisting: true
  });
  assert.equal(toggleRes.ok, true);
  assert.notEqual(toggleRes.reason, 'already-open');

  // Decoy must never have been removed or mutated
  assert.equal(wasRemoved(), false);
  assert.equal(decoy.isConnected, true);
  assert.equal(decoy.style.getPropertyValue('visibility'), 'visible');

  // Even though document.getElementById(HOST_ID) still returns the decoy (tree order!),
  // isolated-world state and messages must resolve the real extension-owned host.
  assert.equal(page.mockDoc.getElementById(HOST_ID), decoy);
  const stateOpen = toPlain(page.sandbox.window._quickswitch_handleTabSwitcherHostMessage_2026_unique_({
    action: 'getOpenTabSwitcherState'
  }));
  assert.deepEqual(stateOpen, { ok: true, open: true });
  assert.deepEqual(runSerializedInPage(page.sandbox, getOpenStateFn, [HOST_ID]), { ok: true, open: true });

  const realHost = page.sandbox.window[HOST_STATE_KEY].activeHost;
  assert.ok(realHost);
  assert.notEqual(realHost, decoy);

  // Page mutating dataset.closing on the real host must NOT spoof isolated-world closing state
  realHost.dataset.closing = 'true';
  assert.deepEqual(
    toPlain(page.sandbox.window._quickswitch_handleTabSwitcherHostMessage_2026_unique_({
      action: 'getOpenTabSwitcherState'
    })),
    { ok: true, open: true }
  );
  assert.deepEqual(runSerializedInPage(page.sandbox, getOpenStateFn, [HOST_ID]), { ok: true, open: true });
  const advRes = page.sandbox.window._quickswitch_handleTabSwitcherHostMessage_2026_unique_({
    action: 'advanceOpenTabSwitcherFromCommand',
    offset: 1
  });
  assert.equal(advRes.advanced, true);

  // Toggling again (without advanceOnExisting) closes and removes only the real host, clearing registry
  const closeToggleRes = toPlain(page.sandbox.window._quickswitch_toggleTabSwitcher_2026_unique_({
    tabs,
    selectedIndex: 1,
    shortcut: 'Alt+Q'
  }));
  assert.deepEqual(closeToggleRes, { ok: true, reason: 'already-open' });
  assert.equal(page.sandbox.window[HOST_STATE_KEY].activeHost, null);
  assert.equal(realHost.isConnected, false);
  assert.equal(wasRemoved(), false, 'Decoy must never be removed during cleanup');
  assert.equal(decoy.isConnected, true);
});

test('setCaptureVisibilityInPage ignores decoy host and never skips capture or mutates unowned elements', () => {
  const page = setupPanelTestEnvironment();
  const { decoy } = createDecoyElement(page, page.rootEl);
  const guard = page.sandbox.QuickSwitchCaptureGuard;

  // 1. skipIfOpen=true must NOT skip with reason: 'tab-switcher-open' on a decoy-only page
  const capRes = guard.setCaptureVisibilityInPage(true, HOST_ID, 'tok-1', true);
  assert.equal(capRes.ok, true);
  assert.notEqual(capRes.skipped, true);
  assert.notEqual(capRes.reason, 'tab-switcher-open');
  assert.equal(capRes.hiddenExistingHost, false);
  assert.equal(decoy.style.getPropertyValue('visibility'), 'visible');
  assert.equal(decoy.dataset.quickswitchCaptureVisibilityHidden, undefined);

  // Release tok-1
  const rel1 = guard.setCaptureVisibilityInPage(false, HOST_ID, 'tok-1', false);
  assert.equal(rel1.ok, true);
  assert.equal(rel1.captureWasActive, true);
  assert.equal(decoy.style.getPropertyValue('visibility'), 'visible');

  // 2. skipIfOpen=false must NOT hide or mutate the unowned decoy element
  const capRes2 = guard.setCaptureVisibilityInPage(true, HOST_ID, 'tok-2', false);
  assert.equal(capRes2.ok, true);
  assert.equal(capRes2.hiddenExistingHost, false);
  assert.equal(decoy.style.getPropertyValue('visibility'), 'visible');
  assert.equal(decoy.dataset.quickswitchCaptureVisibilityHidden, undefined);
  guard.setCaptureVisibilityInPage(false, HOST_ID, 'tok-2', false);

  // 3. Passing an unowned decoy as newHost to prepareHostForDisplay must not mutate it
  decoy.dataset.quickswitchCaptureVisibilityHidden = 'true';
  guard.prepareHostForDisplay(decoy);
  assert.equal(decoy.dataset.quickswitchCaptureVisibilityHidden, 'true');
  assert.equal(decoy.style.getPropertyValue('visibility'), 'visible');
  delete decoy.dataset.quickswitchCaptureVisibilityHidden;

  // 4. Serialized setCaptureVisibilityInPage (as invoked by chrome.scripting.executeScript)
  // must also ignore the decoy and acquire the lease cleanly
  const serializedRes = runSerializedInPage(
    page.sandbox,
    guard.setCaptureVisibilityInPage,
    [true, HOST_ID, 'tok-3', true]
  );
  assert.equal(serializedRes.ok, true);
  assert.notEqual(serializedRes.skipped, true);
  assert.equal(serializedRes.hiddenExistingHost, false);
  assert.equal(decoy.style.getPropertyValue('visibility'), 'visible');
  runSerializedInPage(page.sandbox, guard.setCaptureVisibilityInPage, [false, HOST_ID, 'tok-3', false]);
});

test('findOpenTabSwitcherHostInWindow skips tab with decoy element and resolves tab with real open switcher', async () => {
  const decoyPage = setupPanelTestEnvironment();
  createDecoyElement(decoyPage, decoyPage.rootEl);

  const realPage = setupPanelTestEnvironment();
  realPage.sandbox.window._quickswitch_toggleTabSwitcher_2026_unique_({
    tabs: [
      { id: 10, title: 'Decoy Page', url: 'https://evil.example/' },
      { id: 20, title: 'Real Host', url: 'https://good.example/' }
    ],
    selectedIndex: 0,
    shortcut: 'Alt+Q'
  });

  const pagesByTabId = new Map([
    [10, decoyPage],
    [20, realPage]
  ]);

  const tabs = [
    { id: 10, windowId: 1, active: true, status: 'complete', url: 'https://evil.example/' },
    { id: 20, windowId: 1, active: false, status: 'complete', url: 'https://good.example/' }
  ];

  const h = createBackgroundHarness({
    tabs,
    configure(chrome) {
      chrome.tabs.sendMessage = (tabId, request, optionsOrCb, maybeCb) => {
        const cb = typeof optionsOrCb === 'function' ? optionsOrCb : maybeCb;
        const targetPage = pagesByTabId.get(tabId);
        if (!targetPage) {
          chrome.runtime.lastError = { message: 'Receiving end does not exist.' };
          cb(undefined);
          chrome.runtime.lastError = null;
          return;
        }
        cb(targetPage.sandbox.window._quickswitch_handleTabSwitcherHostMessage_2026_unique_(request));
      };
    }
  });
  await h.flush();

  const foundTab = await h.run('findOpenTabSwitcherHostInWindow(1)');
  assert.ok(foundTab, 'Expected to find the real open switcher host tab');
  assert.equal(foundTab.id, 20, 'Must skip active decoy tab 10 and resolve real open host tab 20');

  realPage.sandbox.window[HOST_STATE_KEY].activeHost._quickswitchTabSwitcherCleanup();
});

test('serialized background in-page helpers ignore decoy elements and operate on real owned host', () => {
  const page = setupPanelTestEnvironment();
  const { decoy } = createDecoyElement(page, page.rootEl);

  const bg = createBackgroundHarness();
  const updateThumbFn = bg.run('updateTabSwitcherThumbnailInPage');
  const updateFaviconsFn = bg.run('updateTabSwitcherFaviconsInPage');
  const commitFn = bg.run('commitOpenTabSwitcherFromShortcutReleaseInPage');
  const getStateFn = bg.run('getOpenTabSwitcherStateInPage');

  // Attach fake methods on the decoy to prove serialized helpers never invoke them
  let decoyInvoked = false;
  decoy._quickswitchTabSwitcherUpdateThumbnail = () => { decoyInvoked = true; return { ok: true }; };
  decoy._quickswitchTabSwitcherUpdateFavicons = () => { decoyInvoked = true; return { ok: true }; };
  decoy._quickswitchTabSwitcherCommitFromShortcutRelease = () => { decoyInvoked = true; return true; };

  assert.deepEqual(
    runSerializedInPage(page.sandbox, updateThumbFn, [{ tabId: 20, url: 'https://example.com/2', thumbnail: 'data:image/webp;base64,X' }, HOST_ID]),
    { ok: false, reason: 'tab_switcher_host_missing' }
  );
  assert.deepEqual(
    runSerializedInPage(page.sandbox, updateFaviconsFn, [{ updates: [{ tabId: 20, favicon: 'https://example.com/f.ico' }] }, HOST_ID]),
    { ok: false, reason: 'tab_switcher_host_missing' }
  );
  assert.deepEqual(
    runSerializedInPage(page.sandbox, commitFn, [HOST_ID]),
    { ok: false, committed: false }
  );
  assert.equal(decoyInvoked, false);

  // Mount real host even while decoy remains first in document
  page.sandbox.window._quickswitch_toggleTabSwitcher_2026_unique_({
    tabs: [
      { id: 10, title: 'A', url: 'https://example.com/1' },
      { id: 20, title: 'B', url: 'https://example.com/2' }
    ],
    selectedIndex: 1,
    shortcut: 'Alt+Q'
  });

  assert.deepEqual(runSerializedInPage(page.sandbox, getStateFn, [HOST_ID]), { ok: true, open: true });
  const thumbRes = runSerializedInPage(
    page.sandbox,
    updateThumbFn,
    [{ tabId: 20, url: 'https://example.com/2', thumbnail: 'data:image/webp;base64,NEW' }, HOST_ID]
  );
  assert.equal(thumbRes.ok, true);
  assert.equal(decoyInvoked, false);

  const commitRes = runSerializedInPage(page.sandbox, commitFn, [HOST_ID]);
  assert.deepEqual(commitRes, { ok: true, committed: true });
  assert.equal(decoyInvoked, false);
  assert.deepEqual(runSerializedInPage(page.sandbox, getStateFn, [HOST_ID]), { ok: true, open: false });
});

test('detaching the real host externally reports open: false and allows mounting a fresh host', () => {
  const page = setupPanelTestEnvironment();
  const bg = createBackgroundHarness();
  const getStateFn = bg.run('getOpenTabSwitcherStateInPage');

  const tabs = [
    { id: 10, title: 'A', url: 'https://example.com/1' },
    { id: 20, title: 'B', url: 'https://example.com/2' }
  ];
  assert.equal(page.sandbox.window._quickswitch_toggleTabSwitcher_2026_unique_({ tabs, selectedIndex: 1 }).ok, true);
  const firstHost = page.sandbox.window[HOST_STATE_KEY].activeHost;
  assert.equal(firstHost.isConnected, true);

  // Untrusted page removes our host from the DOM
  firstHost.remove();
  assert.equal(firstHost.isConnected, false);

  // State checks must report open: false because host.isConnected is false
  assert.deepEqual(
    toPlain(page.sandbox.window._quickswitch_handleTabSwitcherHostMessage_2026_unique_({ action: 'getOpenTabSwitcherState' })),
    { ok: true, open: false }
  );
  assert.deepEqual(runSerializedInPage(page.sandbox, getStateFn, [HOST_ID]), { ok: true, open: false });

  // Pressing Alt+Q again must mount a fresh host rather than returning already-open
  const reopenRes = page.sandbox.window._quickswitch_toggleTabSwitcher_2026_unique_({
    tabs,
    selectedIndex: 1,
    advanceOnExisting: true
  });
  assert.equal(reopenRes.ok, true);
  assert.notEqual(reopenRes.reason, 'already-open');
  const secondHost = page.sandbox.window[HOST_STATE_KEY].activeHost;
  assert.ok(secondHost);
  assert.notEqual(secondHost, firstHost);
  assert.equal(secondHost.isConnected, true);

  secondHost._quickswitchTabSwitcherCleanup();
  assert.equal(page.sandbox.window[HOST_STATE_KEY].activeHost, null);
});
