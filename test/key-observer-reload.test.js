'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createBackgroundHarness } = require('./helpers/background-harness');

test('observer setup injects into loading web pages but skips restricted and PDF tabs', async () => {
  const h = createBackgroundHarness({
    tabs: [
      { id: 10, windowId: 1, status: 'loading', url: 'https://example.com/big' },
      { id: 20, windowId: 1, status: 'complete', url: 'https://example.com/done' },
      { id: 30, windowId: 1, status: 'complete', url: 'chrome://settings/' },
      { id: 40, windowId: 1, status: 'complete', url: 'https://example.com/paper.pdf' }
    ]
  });
  await h.flush();
  h.run('prepareShortcutKeyObserversInOpenTabs')();
  await h.flush();
  const injectedTabIds = h.calls.injections.map((call) => call.target && call.target.tabId).sort((a, b) => a - b);
  assert.deepEqual(injectedTabIds, [10, 20]);
  assert.equal(h.run('keyObserverInjectedTabIds.has(10)'), true);
  assert.equal(h.run('keyObserverInjectedTabIds.has(20)'), true);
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
