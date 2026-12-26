'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createBackgroundHarness } = require('./helpers/background-harness');

function makeTabs(count, options = {}) {
  const windowCount = options.windowCount || 1;
  const activePerWindow = options.activePerWindow !== false;
  const tabs = [];
  for (let i = 0; i < count; i += 1) {
    const windowId = (i % windowCount) + 1;
    const isFirstInWindow = i < windowCount;
    tabs.push({
      id: i + 1,
      windowId,
      active: activePerWindow ? isFirstInWindow : false,
      status: 'complete',
      url: `https://example.com/tab-${i + 1}`
    });
  }
  return tabs;
}

test('onStartup with 100 open non-discarded normal tabs dispatches 0 executeScript calls', async () => {
  const h = createBackgroundHarness({
    tabs: makeTabs(100)
  });
  await h.flush();

  h.chrome.runtime.onStartup.emit();
  await h.flush();

  assert.equal(h.calls.injections.length, 0, 'onStartup must not broadcast executeScript');
  assert.equal(h.run('pendingKeyObserverTabIds.size'), 0);
});

test('onInstalled with 100 tabs dispatches O(1) immediate injection for active tab and records 99 pending tabs', async () => {
  let inFlight = 0;
  let peakInFlight = 0;
  const h = createBackgroundHarness({
    tabs: makeTabs(100),
    configure(chrome, clock) {
      chrome.scripting.executeScript = (options, cb) => {
        clock.calls.injections.push(options);
        inFlight += 1;
        if (inFlight > peakInFlight) {
          peakInFlight = inFlight;
        }
        clock.setTimeout(() => {
          inFlight -= 1;
          cb([{ result: { ok: true } }]);
        }, 10);
      };
    }
  });
  await h.flush();

  h.chrome.runtime.onInstalled.emit({ reason: 'update' });
  await h.tick(20);

  assert.equal(h.calls.injections.length, 1, 'only the active tab is injected immediately');
  assert.equal(peakInFlight, 1, 'peak in-flight executeScript concurrency must be O(1)');
  assert.equal(h.calls.injections[0].target.tabId, 1);
  assert.equal(h.run('keyObserverInjectedTabIds.has(1)'), true);
  assert.equal(h.run('pendingKeyObserverTabIds.size'), 99);
  assert.equal(h.run('pendingKeyObserverTabIds.has(1)'), false);

  const persisted = h.data.session.key_observer_pending_tab_ids;
  assert.ok(Array.isArray(persisted), 'pending tab IDs are persisted to chrome.storage.session');
  assert.equal(persisted.length, 99);
  assert.equal(persisted.includes(1), false);
  assert.equal(persisted.includes(50), true);
  assert.equal(persisted.includes(100), true);
});

test('onInstalled across multiple normal windows injects only the active eligible tab per window', async () => {
  const h = createBackgroundHarness({
    tabs: makeTabs(10, { windowCount: 2 })
  });
  await h.flush();

  h.chrome.runtime.onInstalled.emit({ reason: 'update' });
  await h.flush();

  const injectedIds = h.calls.injections.map((call) => call.target.tabId).sort((a, b) => a - b);
  assert.deepEqual(injectedIds, [1, 2]);
  assert.equal(h.run('pendingKeyObserverTabIds.size'), 8);
});

test('activating a pending tab or focusing its window injects once and clears it from pending state', async () => {
  const h = createBackgroundHarness({
    tabs: [
      { id: 1, windowId: 1, active: true, status: 'complete', url: 'https://example.com/1' },
      { id: 2, windowId: 1, active: false, status: 'complete', url: 'https://example.com/2' },
      { id: 3, windowId: 2, active: false, status: 'complete', url: 'https://example.com/3' },
      { id: 4, windowId: 2, active: true, status: 'complete', url: 'https://example.com/4' }
    ]
  });
  await h.flush();

  h.chrome.runtime.onInstalled.emit({ reason: 'update' });
  await h.flush();

  assert.deepEqual(h.calls.injections.map((c) => c.target.tabId).sort((a, b) => a - b), [1, 4]);
  assert.deepEqual(Array.from(h.run('pendingKeyObserverTabIds')).sort((a, b) => a - b), [2, 3]);

  // Activate tab 2 in window 1
  h.tabs.get(1).active = false;
  h.tabs.get(2).active = true;
  h.chrome.tabs.onActivated.emit({ tabId: 2, windowId: 1 });
  await h.flush();

  assert.equal(h.calls.injections.filter((c) => c.target.tabId === 2).length, 1);
  assert.equal(h.run('keyObserverInjectedTabIds.has(2)'), true);
  assert.equal(h.run('pendingKeyObserverTabIds.has(2)'), false);
  assert.deepEqual(Array.from(h.data.session.key_observer_pending_tab_ids), [3]);

  // Make tab 3 active in window 2 and focus window 2
  h.tabs.get(4).active = false;
  h.tabs.get(3).active = true;
  h.chrome.windows.onFocusChanged.emit(2);
  await h.flush();

  assert.equal(h.calls.injections.filter((c) => c.target.tabId === 3).length, 1);
  assert.equal(h.run('keyObserverInjectedTabIds.has(3)'), true);
  assert.equal(h.run('pendingKeyObserverTabIds.size'), 0);
  assert.equal(h.data.session.key_observer_pending_tab_ids, undefined, 'empty pending key is removed from session storage');
});

test('service worker restart preserves pending tab IDs in chrome.storage.session and injects on activation', async () => {
  const initialTabs = [
    { id: 10, windowId: 1, active: true, status: 'complete', url: 'https://example.com/a' },
    { id: 20, windowId: 1, active: false, status: 'complete', url: 'https://example.com/b' },
    { id: 30, windowId: 1, active: false, status: 'complete', url: 'https://example.com/c' }
  ];

  // Worker 1: extension updates, injects active tab 10, persists [20, 30].
  const worker1 = createBackgroundHarness({ tabs: initialTabs });
  await worker1.flush();
  worker1.chrome.runtime.onInstalled.emit({ reason: 'update' });
  await worker1.flush();
  assert.deepEqual(Array.from(worker1.data.session.key_observer_pending_tab_ids).sort((a, b) => a - b), [20, 30]);

  // Worker 2: fresh SW instance initialized with persisted session storage.
  const worker2 = createBackgroundHarness({
    tabs: initialTabs.map((t) => ({ ...t })),
    session: { ...worker1.data.session }
  });
  await worker2.flush();

  assert.equal(worker2.calls.injections.length, 0, 'restart does not eagerly inject');
  assert.deepEqual(Array.from(worker2.run('pendingKeyObserverTabIds')).sort((a, b) => a - b), [20, 30]);

  // Activate tab 20 after SW restart.
  worker2.tabs.get(10).active = false;
  worker2.tabs.get(20).active = true;
  worker2.chrome.tabs.onActivated.emit({ tabId: 20, windowId: 1 });
  await worker2.flush();

  assert.deepEqual(worker2.calls.injections.map((c) => c.target.tabId), [20]);
  assert.equal(worker2.run('keyObserverInjectedTabIds.has(20)'), true);
  assert.deepEqual(Array.from(worker2.run('pendingKeyObserverTabIds')), [30]);
  assert.deepEqual(Array.from(worker2.data.session.key_observer_pending_tab_ids), [30]);
});

test('navigating (status: loading) or closing a pending tab removes it without calling executeScript', async () => {
  const h = createBackgroundHarness({
    tabs: [
      { id: 10, windowId: 1, active: true, status: 'complete', url: 'https://example.com/10' },
      { id: 20, windowId: 1, active: false, status: 'complete', url: 'https://example.com/20' },
      { id: 30, windowId: 1, active: false, status: 'complete', url: 'https://example.com/30' }
    ]
  });
  await h.flush();

  h.chrome.runtime.onInstalled.emit({ reason: 'update' });
  await h.flush();
  assert.equal(h.calls.injections.length, 1);

  // Tab 20 starts navigating -> static content_scripts will inject automatically.
  h.chrome.tabs.onUpdated.emit(20, { status: 'loading' }, h.tabs.get(20));
  await h.flush();
  assert.equal(h.run('pendingKeyObserverTabIds.has(20)'), false);
  assert.equal(h.calls.injections.length, 1);

  // Activating tab 20 later must not trigger executeScript.
  h.tabs.get(10).active = false;
  h.tabs.get(20).active = true;
  h.chrome.tabs.onActivated.emit({ tabId: 20, windowId: 1 });
  await h.flush();
  assert.equal(h.calls.injections.length, 1);

  // Tab 30 closes -> cleared from pending set without executeScript.
  h.chrome.tabs.onRemoved.emit(30);
  await h.flush();
  assert.equal(h.run('pendingKeyObserverTabIds.has(30)'), false);
  assert.equal(h.data.session.key_observer_pending_tab_ids, undefined);
  assert.equal(h.calls.injections.length, 1);
});

test('pending tab that becomes ineligible before activation is cleared without executeScript', async () => {
  const h = createBackgroundHarness({
    tabs: [
      { id: 10, windowId: 1, active: true, status: 'complete', url: 'https://example.com/10' },
      { id: 20, windowId: 1, active: false, status: 'complete', url: 'https://example.com/20' }
    ]
  });
  await h.flush();

  h.chrome.runtime.onInstalled.emit({ reason: 'update' });
  await h.flush();
  assert.deepEqual(Array.from(h.run('pendingKeyObserverTabIds')), [20]);

  // Tab 20 becomes a PDF before activation.
  h.tabs.get(20).url = 'https://example.com/doc.pdf';
  h.tabs.get(10).active = false;
  h.tabs.get(20).active = true;
  h.chrome.tabs.onActivated.emit({ tabId: 20, windowId: 1 });
  await h.flush();

  assert.equal(h.calls.injections.length, 1, 'ineligible tab must not be injected');
  assert.equal(h.run('pendingKeyObserverTabIds.has(20)'), false, 'ineligible tab must be cleared from pending set');
});

test('session storage writes are bounded to actual changes and unavailable session storage falls back in-memory', async () => {
  const h = createBackgroundHarness({
    tabs: [
      { id: 10, windowId: 1, active: true, status: 'complete', url: 'https://example.com/10' },
      { id: 20, windowId: 1, active: false, status: 'complete', url: 'https://example.com/20' }
    ]
  });
  await h.flush();

  const countPendingWrites = () => h.writes.filter(
    (w) => w.area === 'session' && Object.prototype.hasOwnProperty.call(w.values, 'key_observer_pending_tab_ids')
  ).length;

  // Non-pending tab events perform 0 writes to the pending key.
  h.chrome.tabs.onUpdated.emit(10, { status: 'loading' }, h.tabs.get(10));
  h.chrome.tabs.onRemoved.emit(999);
  h.chrome.tabs.onActivated.emit({ tabId: 10, windowId: 1 });
  await h.flush();
  assert.equal(countPendingWrites(), 0, 'unrelated events must not write pending key');

  // Unavailable chrome.storage.session falls back to in-memory tracking cleanly.
  const hNoSession = createBackgroundHarness({
    tabs: [
      { id: 1, windowId: 1, active: true, status: 'complete', url: 'https://example.com/1' },
      { id: 2, windowId: 1, active: false, status: 'complete', url: 'https://example.com/2' }
    ],
    configure(chrome) {
      chrome.storage.session = undefined;
    }
  });
  await hNoSession.flush();

  hNoSession.chrome.runtime.onInstalled.emit({ reason: 'update' });
  await hNoSession.flush();
  assert.deepEqual(hNoSession.calls.injections.map((c) => c.target.tabId), [1]);
  assert.deepEqual(Array.from(hNoSession.run('pendingKeyObserverTabIds')), [2]);

  hNoSession.tabs.get(1).active = false;
  hNoSession.tabs.get(2).active = true;
  hNoSession.chrome.tabs.onActivated.emit({ tabId: 2, windowId: 1 });
  await hNoSession.flush();
  assert.deepEqual(hNoSession.calls.injections.map((c) => c.target.tabId), [1, 2]);
  assert.equal(hNoSession.run('pendingKeyObserverTabIds.size'), 0);
});
