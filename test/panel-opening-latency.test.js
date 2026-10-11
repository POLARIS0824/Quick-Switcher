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
