'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { setupPanelTestEnvironment } = require('./helpers/panel-harness');

// Test A: Session order freeze
test('Test A: Session order freeze: panel DOM card order stays unchanged even if background MRU changes', () => {
  const { sandbox, rootEl } = setupPanelTestEnvironment();

  const initialTabs = [
    { id: 101, title: 'Tab A', url: 'https://a.com' },
    { id: 102, title: 'Tab B', url: 'https://b.com' },
    { id: 103, title: 'Tab C', url: 'https://c.com' }
  ];

  const result = sandbox.window._quickswitch_toggleTabSwitcher_2026_unique_({
    tabs: initialTabs,
    selectedIndex: 0
  });
  assert.equal(result.ok, true);

  const host = rootEl.children.find((c) => c.id === '_quickswitch_tab_switcher_host_2026_unique_');
  assert.ok(host, 'Host element should exist');
  const shadow = host.shadowRoot;
  assert.ok(shadow, 'Shadow root should exist');

  let cards = shadow.querySelectorAll('.x-tab-switcher-card');
  assert.equal(cards.length, 3);
  assert.equal(cards[0].dataset.tabId, '101');
  assert.equal(cards[1].dataset.tabId, '102');
  assert.equal(cards[2].dataset.tabId, '103');

  // Background MRU is updated (e.g. C becomes most recent [103, 101, 102])
  const updatedMru = [
    { id: 103, title: 'Tab C', url: 'https://c.com' },
    { id: 101, title: 'Tab A', url: 'https://a.com' },
    { id: 102, title: 'Tab B', url: 'https://b.com' }
  ];

  // While currently open, cards in panel remain [101, 102, 103]
  cards = shadow.querySelectorAll('.x-tab-switcher-card');
  assert.equal(cards[0].dataset.tabId, '101');
  assert.equal(cards[1].dataset.tabId, '102');
  assert.equal(cards[2].dataset.tabId, '103');

  // Dismiss current session
  if (typeof host._quickswitchTabSwitcherCleanup === 'function') {
    host._quickswitchTabSwitcherCleanup();
  }
  host.remove();

  // Open a new session with updated MRU
  const nextResult = sandbox.window._quickswitch_toggleTabSwitcher_2026_unique_({
    tabs: updatedMru,
    selectedIndex: 0
  });
  assert.equal(nextResult.ok, true);

  const nextHost = rootEl.children.find((c) => c.id === '_quickswitch_tab_switcher_host_2026_unique_');
  const nextShadow = nextHost.shadowRoot;
  const nextCards = nextShadow.querySelectorAll('.x-tab-switcher-card');
  assert.equal(nextCards.length, 3);
  assert.equal(nextCards[0].dataset.tabId, '103');
  assert.equal(nextCards[1].dataset.tabId, '101');
  assert.equal(nextCards[2].dataset.tabId, '102');
});

// Test B: Commit timing
test('Test B: Commit timing: didStartClosing and close() execute synchronously before background switch response', () => {
  let switchResponseCallback = null;
  let switchToTabMessage = null;

  const { sandbox, rootEl } = setupPanelTestEnvironment((msg, cb) => {
    if (msg && msg.action === 'switchToTab') {
      switchToTabMessage = msg;
      switchResponseCallback = cb;
      // Do NOT call cb synchronously to simulate background async handling
    }
  });

  const tabs = [
    { id: 1, title: 'Tab 1' },
    { id: 2, title: 'Tab 2' }
  ];

  sandbox.window._quickswitch_toggleTabSwitcher_2026_unique_({
    tabs,
    selectedIndex: 1
  });

  const host = rootEl.children.find((c) => c.id === '_quickswitch_tab_switcher_host_2026_unique_');
  const panel = host.shadowRoot.children.find((c) => c.id === '_quickswitch_tab_switcher_panel_2026_unique_');

  // Trigger commit
  const commitResult = host._quickswitchTabSwitcherCommitFromShortcutRelease();
  assert.equal(commitResult, true);
  assert.ok(switchToTabMessage, 'switchToTab message should have been sent');
  assert.equal(switchToTabMessage.tabId, 2);

  // Synchronously BEFORE switchResponseCallback is invoked:
  // 1. Panel is marked closing and hidden
  assert.equal(panel.dataset.closing, 'true');
  assert.equal(panel.dataset.visible, 'false');

  // 2. Further advance attempts return false / suppressed
  const advanceResult = host._quickswitchTabSwitcherAdvance(1);
  assert.equal(advanceResult, false);

  // 3. Second commit call returns false (didRequestSwitch is true)
  const secondCommit = host._quickswitchTabSwitcherCommitFromShortcutRelease();
  assert.equal(secondCommit, false);

  // Now background response arrives
  assert.equal(typeof switchResponseCallback, 'function');
  switchResponseCallback({ ok: true });
});

// Test C: Closing ignores thumbnail update
test('Test C: Closing ignores thumbnail update: returns panel-closing and avoids updating DOM', () => {
  let switchResponseCallback = null;
  const { sandbox, rootEl } = setupPanelTestEnvironment((msg, cb) => {
    if (msg && msg.action === 'switchToTab') {
      switchResponseCallback = cb;
    }
  });

  const tabs = [{ id: 10, title: 'Tab 10' }];
  sandbox.window._quickswitch_toggleTabSwitcher_2026_unique_({
    tabs,
    selectedIndex: 0
  });

  const host = rootEl.children.find((c) => c.id === '_quickswitch_tab_switcher_host_2026_unique_');
  host._quickswitchTabSwitcherCommitFromShortcutRelease();

  // Now panel is in closing state
  const updateResult = host._quickswitchTabSwitcherUpdateThumbnail({
    tabId: 10,
    thumbnail: 'data:image/png;base64,sample'
  });

  assert.equal(updateResult.ok, false);
  assert.equal(updateResult.reason, 'panel-closing');
});

// Test D: Borrowed host activation suppressed from MRU; switching to host tab explicitly records MRU
const { createBackgroundHarness } = require('./helpers/background-harness');
test('production borrowed activation preserves MRU until explicit selection', async () => {
  const h = createBackgroundHarness({ tabs: [{ id: 10, windowId: 1, active: true, url: 'https://example.com/1' }, { id: 200, windowId: 1, url: 'https://example.com/host' }] });
  await h.flush();
  h.run('internalSwitcherHostActivationTabIds.add(200)');
  const before = h.run('recentTabTracker.exportState()');
  h.chrome.tabs.onActivated.emit({ tabId: 200, windowId: 1 });
  await h.flush();
  assert.equal(h.run('internalSwitcherHostActivationTabIds.has(200)'), false);
  assert.equal(JSON.stringify(h.run('recentTabTracker.exportState()')), JSON.stringify(before));
  await h.message({ action: 'switchToTab', tabId: 200, windowId: 1 });
  assert.equal(h.run('getRecentTabsForSwitcher')([...h.tabs.values()], 200)[0].id, 200);
});

// Test E: Close model/view synchronization
test('Test E: Close model/view synchronization: outer tabs and inner view both updated, switching chooses correct remaining tab', () => {
  let switchTargetTabId = null;
  let closeTabCallback = null;

  const { sandbox, rootEl } = setupPanelTestEnvironment((msg, cb) => {
    if (msg && msg.action === 'closeTab') {
      closeTabCallback = cb;
    }
    if (msg && msg.action === 'switchToTab') {
      switchTargetTabId = msg.tabId;
      if (cb) cb({ ok: true });
    }
  });

  const tabs = [
    { id: 10, title: 'Tab A' },
    { id: 20, title: 'Tab B' },
    { id: 30, title: 'Tab C' }
  ];

  sandbox.window._quickswitch_toggleTabSwitcher_2026_unique_({
    tabs,
    selectedIndex: 1 // Selected is Tab B (id: 20)
  });

  const host = rootEl.children.find((c) => c.id === '_quickswitch_tab_switcher_host_2026_unique_');
  const shadow = host.shadowRoot;
  const cards = shadow.querySelectorAll('.x-tab-switcher-card');
  assert.equal(cards.length, 3);

  // Close card index 1 (Tab B)
  const closeBtn = cards[1].querySelector('.x-tab-switcher-close-btn');
  assert.ok(closeBtn, 'Close button should exist on card 1');
  closeBtn.dispatchEvent({
    type: 'click',
    isTrusted: true,
    preventDefault() {},
    stopPropagation() {},
    stopImmediatePropagation() {}
  });

  // Background responds success to closeTab
  assert.equal(typeof closeTabCallback, 'function');
  closeTabCallback({ ok: true });

  // Now commit selection: selectedIndex after removal of index 1 (from length 3) is 1.
  // With outer `tabs` properly spliced, index 1 is Tab C (id: 30).
  // Without outer `tabs` spliced, index 1 would still be Tab B (id: 20)!
  host._quickswitchTabSwitcherCommitFromShortcutRelease();

  assert.equal(switchTargetTabId, 30, 'Selection must switch to Tab C (id: 30), not closed Tab B (id: 20)');
});

// Test F: Close failure keeps [A, B, C] in both UI and model
test('Test F: Close failure keeps [A, B, C] in both UI and model', () => {
  let switchTargetTabId = null;
  let closeTabCallback = null;

  const { sandbox, rootEl } = setupPanelTestEnvironment((msg, cb) => {
    if (msg && msg.action === 'closeTab') {
      closeTabCallback = cb;
    }
    if (msg && msg.action === 'switchToTab') {
      switchTargetTabId = msg.tabId;
      if (cb) cb({ ok: true });
    }
  });

  const tabs = [
    { id: 10, title: 'Tab A' },
    { id: 20, title: 'Tab B' },
    { id: 30, title: 'Tab C' }
  ];

  sandbox.window._quickswitch_toggleTabSwitcher_2026_unique_({
    tabs,
    selectedIndex: 1
  });

  const host = rootEl.children.find((c) => c.id === '_quickswitch_tab_switcher_host_2026_unique_');
  const shadow = host.shadowRoot;
  const cards = shadow.querySelectorAll('.x-tab-switcher-card');

  // Close card 1
  const closeBtn = cards[1].querySelector('.x-tab-switcher-close-btn');
  closeBtn.dispatchEvent({
    type: 'click',
    isTrusted: true,
    preventDefault() {},
    stopPropagation() {},
    stopImmediatePropagation() {}
  });

  assert.equal(cards[1].dataset.closing, 'true');

  // Background responds failure
  closeTabCallback({ ok: false, reason: 'failed' });

  // Closing flag is reverted
  assert.equal(cards[1].dataset.closing, undefined);

  // Commit selection: still selects Tab B (id: 20)
  host._quickswitchTabSwitcherCommitFromShortcutRelease();
  assert.equal(switchTargetTabId, 20, 'Failed close must keep Tab B in model and UI');
});

test('production panel cancels capture hiding before DOM insertion', () => {
  const { sandbox, rootEl } = setupPanelTestEnvironment();
  const guard = sandbox.QuickSwitchCaptureGuard;
  const hostId = '_quickswitch_tab_switcher_host_2026_unique_';
  guard.setCaptureVisibilityInPage(true, hostId, 'test-capture', false);
  let visibleAtInsertion = null;
  const append = rootEl.appendChild.bind(rootEl);
  rootEl.appendChild = element => {
    if (element.id === hostId) visibleAtInsertion = element.style.visibility !== 'hidden';
    append(element);
  };
  sandbox.window._quickswitch_toggleTabSwitcher_2026_unique_({ tabs: [{ id: 10, title: 'A', url: 'https://example.com' }], selectedIndex: 0 });
  const host = sandbox.document.getElementById(hostId);
  assert.equal(visibleAtInsertion, true);
  assert.equal(guard.setCaptureVisibilityInPage(false, hostId, 'test-capture', false).captureWasActive, false);
  assert.equal(host.style.visibility, undefined);
  host._quickswitchTabSwitcherCleanup();
});

for (const fallback of [false, true]) test(`production capture ${fallback ? 'script fallback' : 'message handler'} discards pixels when a panel opens`, async () => {
  const { sandbox, rootEl } = setupPanelTestEnvironment();
  const tab = { id: 10, windowId: 1, active: true, url: 'https://example.com' };
  let injected = 0;
  let visibilityDuringCapture;
  const h = createBackgroundHarness({ tabs: [tab], configure(chrome) {
    chrome.tabs.sendMessage = (id, request, optionsOrCb, maybeCb) => {
      const cb = typeof optionsOrCb === 'function' ? optionsOrCb : maybeCb;
      cb(request.action === 'updateTabSwitcherThumbnail'
        ? { ok: true } : fallback ? undefined : sandbox.window._quickswitch_handleTabSwitcherHostMessage_2026_unique_(request));
    };
    chrome.scripting.executeScript = (opts, cb) => {
      injected++;
      const source = '(' + opts.func.toString() + ')(...' + JSON.stringify(opts.args) + ')';
      cb([{ result: vm.runInContext(source, sandbox) }]);
    };
    chrome.tabs.captureVisibleTab = (id, opts, cb) => {
      sandbox.window._quickswitch_toggleTabSwitcher_2026_unique_({ tabs: [{ id: 10, title: 'A', url: tab.url }], selectedIndex: 0 });
      visibilityDuringCapture = sandbox.document.getElementById('_quickswitch_tab_switcher_host_2026_unique_').style.visibility;
      cb('data:image/jpeg;base64,IMAGE');
    };
  }});
  sandbox.Date = h.context.Date;
  sandbox.window.setTimeout = h.context.setTimeout;
  sandbox.window.clearTimeout = h.context.clearTimeout;
  await h.flush();
  if (!fallback) h.run('panelInjectedTabIds.add(10)');
  assert.equal(await h.run('captureSwitcherThumbnailForTab')(tab, 'command-immediate'), false);
  assert.notEqual(visibilityDuringCapture, 'hidden');
  assert.equal(h.run('recentTabTracker.getThumbnail(10, "https://example.com")'), '');
  const host = sandbox.document.getElementById('_quickswitch_tab_switcher_host_2026_unique_');
  assert.equal(host.style.visibility, undefined);
  assert.equal(Boolean(injected), fallback);
  assert.equal(rootEl.dataset.quickswitchCaptureToken, undefined);
  host._quickswitchTabSwitcherCleanup();
});
