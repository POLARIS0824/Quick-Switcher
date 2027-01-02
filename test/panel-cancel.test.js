'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createBackgroundHarness } = require('./helpers/background-harness');
const { setupPanelTestEnvironment } = require('./helpers/panel-harness');

function setup() {
  const active = { id: 10, windowId: 1, active: true, status: 'complete', url: 'https://example.com/a' };
  let page;
  const h = createBackgroundHarness({ tabs: [active,
    { ...active, id: 20, active: false, url: 'https://example.com/b' }],
    configure(chrome) {
      chrome.tabs.sendMessage = (_id, request, optionsOrCb, maybeCb) => {
        const cb = typeof optionsOrCb === 'function' ? optionsOrCb : maybeCb;
        cb(page.sandbox.window._quickswitch_handleTabSwitcherHostMessage_2026_unique_(request));
      };
    }
  });
  page = setupPanelTestEnvironment((request, cb) => {
    h.chrome.runtime.onMessage.emit(request, { tab: active }, cb || (() => {}));
  }, { Date: h.context.Date, setTimeout: h.context.setTimeout, clearTimeout: h.context.clearTimeout });
  page.mockChrome.runtime.id = 'test-extension';
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../content/key-observer.js'), 'utf8'), page.sandbox);
  page.sandbox.window._quickswitch_toggleTabSwitcher_2026_unique_({
    tabs: [...h.tabs.values()], currentTabId: 10, selectedIndex: 1, shortcut: 'Alt+Q'
  });
  h.run('tabSwitcherHostTabIdByWindowId.set(1, 10)');
  page.sandbox.window._quickswitch_shortcut_key_observer_2026_unique_.arm({
    action: 'armTabSwitcherShortcutRelease', keys: ['Alt'], commandStartedAt: h.context.Date.now()
  });
  const event = (type, key) => page.mockWindow.dispatchWindowEvent({
    type, key, code: key === 'Alt' ? 'AltLeft' : key, altKey: key !== 'Alt',
    isTrusted: true, preventDefault() {}, stopPropagation() {}, stopImmediatePropagation() {}
  });
  return { h, page, event };
}

test('Escape followed by Alt release during fade-out cannot switch tabs through the background', async () => {
  const { h, page, event } = setup();
  await h.flush();
  event('keydown', 'Escape');
  assert.ok(page.rootEl.children.some(child => child.id === '_quickswitch_tab_switcher_host_2026_unique_'));
  event('keyup', 'Alt');
  await h.flush();
  assert.deepEqual(h.calls.activations, []);
  await h.tick(110);
  assert.ok(!page.rootEl.children.some(child => child.id === '_quickswitch_tab_switcher_host_2026_unique_'));
});

test('Alt release without cancellation still switches the selected tab once', async () => {
  const { h, event } = setup();
  event('keyup', 'Alt');
  await h.flush();
  assert.deepEqual(h.calls.activations, [20]);
});
