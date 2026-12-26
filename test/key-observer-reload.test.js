'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createBackgroundHarness } = require('./helpers/background-harness');

test('observer setup injects immediately into active loading web pages, defers inactive eligible tabs until activation, and skips restricted and PDF tabs', async () => {
  const h = createBackgroundHarness({
    tabs: [
      { id: 10, windowId: 1, active: true, status: 'loading', url: 'https://example.com/big' },
      { id: 20, windowId: 1, active: false, status: 'complete', url: 'https://example.com/done' },
      { id: 30, windowId: 1, active: false, status: 'complete', url: 'chrome://settings/' },
      { id: 40, windowId: 1, active: false, status: 'complete', url: 'https://example.com/paper.pdf' },
      { id: 50, windowId: 1, active: false, discarded: true, status: 'complete', url: 'https://example.com/discarded' }
    ]
  });
  await h.flush();
  h.run('prepareShortcutKeyObserversInOpenTabs')();
  await h.flush();

  const initialInjectedTabIds = h.calls.injections.map((call) => call.target && call.target.tabId);
  assert.deepEqual(initialInjectedTabIds, [10]);
  assert.equal(h.run('keyObserverInjectedTabIds.has(10)'), true);
  assert.equal(h.run('keyObserverInjectedTabIds.has(20)'), false);
  assert.deepEqual(Array.from(h.run('pendingKeyObserverTabIds')), [20]);

  // Activating the deferred eligible tab injects it lazily and clears pending state.
  h.tabs.get(10).active = false;
  h.tabs.get(20).active = true;
  h.chrome.tabs.onActivated.emit({ tabId: 20, windowId: 1 });
  await h.flush();

  const allInjectedTabIds = h.calls.injections.map((call) => call.target && call.target.tabId).sort((a, b) => a - b);
  assert.deepEqual(allInjectedTabIds, [10, 20]);
  assert.equal(h.run('keyObserverInjectedTabIds.has(20)'), true);
  assert.equal(h.run('pendingKeyObserverTabIds.has(20)'), false);
});

test('tab update URL change with a missing tab object does not throw', async () => {
  const h = createBackgroundHarness({
    tabs: [{ id: 10, windowId: 1, active: true, status: 'complete', url: 'https://example.com/a' }]
  });
  await h.flush();
  assert.doesNotThrow(() => {
    h.chrome.tabs.onUpdated.emit(999, { url: 'https://example.com/b' });
  });
});
