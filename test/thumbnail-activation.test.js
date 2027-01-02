'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createBackgroundHarness } = require('./helpers/background-harness');
const active = { id: 10, windowId: 1, active: true, status: 'complete', url: 'https://a.example/' };
const other = { ...active, id: 20, active: false, url: 'https://b.example/' };

function activate(h, tab) {
  for (const [id, candidate] of h.tabs) {
    if (candidate.windowId === tab.windowId) h.tabs.set(id, { ...candidate, active: id === tab.id });
  }
  h.chrome.tabs.onActivated.emit({ tabId: tab.id, windowId: tab.windowId });
}

test('A to B to A during capture discards B pixels instead of caching them for A', async () => {
  let completeCapture;
  const releases = [];
  const h = createBackgroundHarness({ tabs: [active, other], configure(chrome) {
    chrome.tabs.captureVisibleTab = (_windowId, _options, cb) => { completeCapture = cb; };
    chrome.tabs.sendMessage = (_id, request, optionsOrCb, maybeCb) => {
      const cb = typeof optionsOrCb === 'function' ? optionsOrCb : maybeCb;
      if (request.action === 'setTabSwitcherCaptureVisibility' && !request.hidden) releases.push(request.captureToken);
      cb({ ok: true, open: false, expiresAt: 12000, hiddenExistingHost: false, captureWasActive: true });
    };
  }});
  await h.flush();
  h.run('panelInjectedTabIds.add(10)');
  const pending = h.run('captureSwitcherThumbnailForTab')(active, 'command-immediate');
  await h.flush();
  assert.equal(typeof completeCapture, 'function');
  activate(h, other);
  activate(h, active);
  await h.flush();
  completeCapture('data:image/jpeg;base64,TAB_B_PIXELS');
  assert.equal(await pending, false);
  assert.equal(h.run('recentTabTracker.getThumbnail(10, "https://a.example/")'), '');
  assert.equal(releases.length, 1);
  h.chrome.tabs.sendMessage = (_id, _request, optionsOrCb, maybeCb) => {
    const cb = typeof optionsOrCb === 'function' ? optionsOrCb : maybeCb;
    cb({ ok: true, skipped: true, reason: 'tab-switcher-open' });
  };
  await h.tick(1000);
  assert.equal(h.run('recentTabTracker.getThumbnail(10, "https://a.example/")'), '');
});

test('A to B to A while acquiring the capture lease aborts before taking a screenshot', async () => {
  let h;
  h = createBackgroundHarness({ tabs: [active, other], configure(chrome) {
    chrome.tabs.sendMessage = (_id, request, optionsOrCb, maybeCb) => {
      const cb = typeof optionsOrCb === 'function' ? optionsOrCb : maybeCb;
      if (request.action === 'setTabSwitcherCaptureVisibility' && request.hidden) {
        activate(h, other);
        activate(h, active);
      }
      cb({ ok: true, open: false, expiresAt: 12000, hiddenExistingHost: false, captureWasActive: true });
    };
  }});
  await h.flush();
  h.run('panelInjectedTabIds.add(10)');
  assert.equal(await h.run('captureSwitcherThumbnailForTab')(active, 'command-immediate'), false);
  assert.equal(h.calls.captures.length, 0);
  assert.equal(h.run('recentTabTracker.getThumbnail(10, "https://a.example/")'), '');
});

test('borrowed-host activation invalidates a capture even when MRU recording is suppressed', async () => {
  let completeCapture;
  const h = createBackgroundHarness({ tabs: [active, other], configure(chrome) {
    chrome.tabs.captureVisibleTab = (_windowId, _options, cb) => { completeCapture = cb; };
  }});
  await h.flush();
  const pending = h.run('captureSwitcherThumbnailForTab')(active, 'command-immediate');
  await h.flush();
  h.run('internalSwitcherHostActivationTabIds.add(20)');
  activate(h, other);
  // The browser can return A as active before its return-activation event arrives.
  h.tabs.set(10, { ...active });
  h.tabs.set(20, { ...other });
  completeCapture('data:image/jpeg;base64,BORROWED_HOST_PIXELS');
  assert.equal(await pending, false);
  assert.equal(h.run('recentTabTracker.getThumbnail(10, "https://a.example/")'), '');
});

test('switching tabs in another window keeps a valid capture in the original window', async () => {
  let completeCapture;
  const otherWindowTab = { ...other, windowId: 2 };
  const h = createBackgroundHarness({ tabs: [active, otherWindowTab], configure(chrome) {
    chrome.tabs.captureVisibleTab = (_windowId, _options, cb) => { completeCapture = cb; };
  }});
  await h.flush();
  const pending = h.run('captureSwitcherThumbnailForTab')(active, 'command-immediate');
  await h.flush();
  activate(h, otherWindowTab);
  completeCapture('data:image/jpeg;base64,TAB_A_PIXELS');
  assert.equal(await pending, true);
  assert.equal(h.run('recentTabTracker.getThumbnail(10, "https://a.example/")'), 'data:image/jpeg;base64,TAB_A_PIXELS');
});
