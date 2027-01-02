'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createBackgroundHarness } = require('./helpers/background-harness');
const QUICK_SWITCH_THUMBNAILS = require('../background/thumbnails.js');
const RECENT_TAB_SWITCHER = require('../background/recent-tab-switcher.js');

function activateTab(h, tab) {
  for (const [id, candidate] of h.tabs) {
    if (candidate.windowId === tab.windowId) {
      h.tabs.set(id, { ...candidate, active: id === tab.id });
    }
  }
  h.chrome.tabs.onActivated.emit({ tabId: tab.id, windowId: tab.windowId });
}

function installMockOffscreenCanvas(context, options = {}) {
  let convertCalls = 0;
  let pendingResolvers = [];

  class MockOffscreenCanvas {
    constructor(width, height) {
      this.width = width;
      this.height = height;
    }
    getContext() {
      return {
        imageSmoothingEnabled: false,
        imageSmoothingQuality: 'low',
        drawImage() {}
      };
    }
    convertToBlob(opts) {
      convertCalls += 1;
      if (typeof options.onConvert === 'function') {
        options.onConvert(convertCalls, opts);
      }
      if (options.manualResolve) {
        return new Promise((resolve) => {
          pendingResolvers.push(() => resolve({
            type: 'image/webp',
            arrayBuffer: async () => Uint8Array.from([1, 2, 3, convertCalls]).buffer
          }));
        });
      }
      return Promise.resolve({
        type: 'image/webp',
        arrayBuffer: async () => Uint8Array.from([1, 2, 3, convertCalls]).buffer
      });
    }
  }

  context.OffscreenCanvas = MockOffscreenCanvas;
  context.fetch = async () => ({ blob: async () => ({}) });
  context.createImageBitmap = async () => ({ width: 1920, height: 1080, close() {} });

  return {
    getConvertCalls: () => convertCalls,
    resolveNext: () => {
      const next = pendingResolvers.shift();
      if (next) next();
    },
    pendingCount: () => pendingResolvers.length
  };
}

for (const staleCount of [1, 3, 5]) {
  test(`per-window timer coalescing: rapid onActivated across ${staleCount} intermediate tabs adds 0 wasted tabs.get IPCs and clears pending`, async () => {
    const tabs = Array.from({ length: staleCount + 1 }, (_, i) => ({
      id: 10 + i,
      windowId: 1,
      active: i === 0,
      status: 'complete',
      url: `https://example.com/tab-${i}`
    }));

    const tabsGetCalls = [];
    const h = createBackgroundHarness({
      tabs,
      configure(chrome) {
        const origGet = chrome.tabs.get;
        chrome.tabs.get = (id, cb) => {
          tabsGetCalls.push(id);
          return origGet(id, cb);
        };
      }
    });
    await h.flush();

    // Give tab 10 an existing valid thumbnail to verify skip-guard preserves 'ok'
    const existingThumb = 'data:image/webp;base64,EXISTING_OK_THUMB';
    h.run(`recentTabTracker.setThumbnail(10, "${existingThumb}", 10000, { url: "https://example.com/tab-0" })`);

    // Rapidly activate intermediate tabs 0..staleCount-1, then final active tab
    for (let i = 0; i <= staleCount; i += 1) {
      activateTab(h, tabs[i]);
      await h.tick(40);
    }

    // Reset tabsGetCalls after the onActivated listeners themselves have fetched tab metadata;
    // only the capture pipeline's tabs.get calls should happen when timers fire.
    tabsGetCalls.length = 0;

    await h.tick(300);

    const finalTab = tabs[staleCount];
    assert.deepEqual(tabsGetCalls, [finalTab.id], 'only the final active tab should trigger capture tabs.get');
    assert.equal(h.calls.captures.length, 1, 'only 1 captureVisibleTab call should occur');
    assert.ok(h.run(`recentTabTracker.getThumbnail(${finalTab.id}, "${finalTab.url}")`), 'final tab must have thumbnail');

    // Tab 10 kept its existing 'ok' thumbnail
    const state0 = h.run(`recentTabTracker.getThumbnailState(10, "https://example.com/tab-0")`);
    assert.equal(state0.status, 'ok');
    assert.equal(state0.dataUrl, existingThumb);

    // All other intermediate tabs must not be stuck in 'pending' or marked 'failed'
    for (let i = 1; i < staleCount; i += 1) {
      const st = h.run(`recentTabTracker.getThumbnailState(${tabs[i].id}, "${tabs[i].url}")`);
      assert.equal(st.status, 'missing', `intermediate tab ${tabs[i].id} must revert from pending to missing`);
    }
  });

  test(`latest-request-wins queue coalescing: direct-queue burst of ${staleCount} stale tabs + 1 active tab adds 0 wasted tabs.get IPCs`, async () => {
    const tabs = Array.from({ length: staleCount + 1 }, (_, i) => ({
      id: 100 + i,
      windowId: 1,
      active: i === staleCount,
      status: 'complete',
      url: `https://example.com/direct-${i}`
    }));

    const tabsGetCalls = [];
    const h = createBackgroundHarness({
      tabs,
      configure(chrome) {
        const origGet = chrome.tabs.get;
        chrome.tabs.get = (id, cb) => {
          tabsGetCalls.push(id);
          return origGet(id, cb);
        };
      }
    });
    await h.flush();
    tabsGetCalls.length = 0;

    // Mark stale tabs pending as enqueueSwitcherThumbnailCapture would
    for (let i = 0; i < staleCount; i += 1) {
      h.run(`recentTabTracker.setThumbnailStatus(${tabs[i].id}, "pending", 10000, { url: "${tabs[i].url}" })`);
    }

    const capture = h.run('captureSwitcherThumbnailForTab');
    const promises = tabs.map((tab) => capture(tab, 'visible'));

    // Superseded entries (all except the first awaiting microtask and the final active) resolve immediately
    await h.flush();
    const results = await Promise.all(promises);

    for (let i = 0; i < staleCount; i += 1) {
      assert.equal(results[i], false, `stale tab ${tabs[i].id} must resolve to false`);
      const st = h.run(`recentTabTracker.getThumbnailState(${tabs[i].id}, "${tabs[i].url}")`);
      assert.equal(st.status, 'missing', `stale tab ${tabs[i].id} must not remain stuck in pending`);
    }
    assert.equal(results[staleCount], true, 'final active tab must succeed');
    assert.deepEqual(tabsGetCalls, [tabs[staleCount].id], 'zero wasted tabs.get calls for stale tabs');
    assert.equal(h.calls.captures.length, 1);
  });
}

test('superseded queued request in same window resolves immediately while in-flight capture holds lock, without affecting other windows', async () => {
  const tabW1A = { id: 10, windowId: 1, active: true, status: 'complete', url: 'https://example.com/w1-a' };
  const tabW1B = { id: 11, windowId: 1, active: false, status: 'complete', url: 'https://example.com/w1-b' };
  const tabW1C = { id: 12, windowId: 1, active: false, status: 'complete', url: 'https://example.com/w1-c' };
  const tabW2 = { id: 20, windowId: 2, active: true, status: 'complete', url: 'https://example.com/w2' };

  let completeFirstCapture = null;
  const tabsGetCalls = [];
  const h = createBackgroundHarness({
    tabs: [tabW1A, tabW1B, tabW1C, tabW2],
    configure(chrome, clock) {
      const origGet = chrome.tabs.get;
      chrome.tabs.get = (id, cb) => {
        tabsGetCalls.push(id);
        return origGet(id, cb);
      };
      const origCapture = chrome.tabs.captureVisibleTab;
      chrome.tabs.captureVisibleTab = (winId, opts, cb) => {
        if (!completeFirstCapture && winId === 1) {
          clock.calls.captures.push(winId);
          completeFirstCapture = cb;
          return;
        }
        return origCapture(winId, opts, cb);
      };
    }
  });
  await h.flush();
  tabsGetCalls.length = 0;

  const capture = h.run('captureSwitcherThumbnailForTab');
  const pW1A = capture(tabW1A, 'visible');
  await h.flush();
  assert.equal(typeof completeFirstCapture, 'function', 'tabW1A should hold capture lock');

  // Queue tabW2 (window 2) and tabW1B (window 1), then supersede tabW1B with tabW1C (window 1)
  h.run('recentTabTracker.setThumbnailStatus(11, "pending", 10000, { url: "https://example.com/w1-b" })');
  const pW2 = capture(tabW2, 'visible');
  const pW1B = capture(tabW1B, 'visible');

  let pW1BResolved = false;
  pW1B.then((val) => {
    assert.equal(val, false);
    pW1BResolved = true;
  });

  // Queue tabW1C (window 1) to supersede tabW1B while tabW1A is still in-flight
  const pW1C = capture(tabW1C, 'visible');
  await h.flush();

  assert.equal(pW1BResolved, true, 'superseded window-1 request must resolve to false immediately without waiting for lock/cooldown');
  assert.equal(h.run('recentTabTracker.getThumbnailState(11, "https://example.com/w1-b")').status, 'missing');

  // Finish tabW1A capture while tabW1A is still active
  completeFirstCapture('data:image/jpeg;base64,W1A');
  assert.equal(await pW1A, true);

  // Now switch active tab in window 1 to tabW1C before advancing cooldown
  h.tabs.set(10, { ...tabW1A, active: false });
  h.tabs.set(12, { ...tabW1C, active: true });

  // Advance cooldown so both window 2 and window 1 (tabW1C) complete
  await h.tick(1500);
  assert.equal(await pW2, true, 'independent window 2 capture must succeed');
  assert.equal(await pW1C, true, 'latest window 1 capture must succeed');
  assert.deepEqual(tabsGetCalls, [10, 20, 12], 'tab 11 must never incur a tabs.get IPC');
});

test('CAPTURE_REASON_COMMAND_IMMEDIATE supersedes older delayed timer in the same window', async () => {
  const tabA = { id: 10, windowId: 1, active: false, status: 'complete', url: 'https://example.com/a' };
  const tabB = { id: 11, windowId: 1, active: true, status: 'complete', url: 'https://example.com/b' };

  const tabsGetCalls = [];
  const h = createBackgroundHarness({
    tabs: [tabA, tabB],
    configure(chrome) {
      const origGet = chrome.tabs.get;
      chrome.tabs.get = (id, cb) => {
        tabsGetCalls.push(id);
        return origGet(id, cb);
      };
    }
  });
  await h.flush();
  tabsGetCalls.length = 0;

  h.run('scheduleSwitcherThumbnailCapture')(tabA, 'activated');
  assert.equal(h.run('recentTabTracker.getThumbnailState(10, "https://example.com/a")').status, 'pending');

  const ok = await h.run('captureSwitcherThumbnailForTab')(tabB, QUICK_SWITCH_THUMBNAILS.CAPTURE_REASON_COMMAND_IMMEDIATE);
  assert.equal(ok, true);
  assert.equal(h.run('recentTabTracker.getThumbnailState(10, "https://example.com/a")').status, 'missing',
    'superseded delayed tab must revert from pending to missing');

  await h.tick(300);
  assert.deepEqual(tabsGetCalls, [11], 'cancelled delayed timer for tabA must not fire');
});

test('pre-cooldown generation check drops stale entries before cooldown wait and before tabs.get', async () => {
  let tabGen = 1;
  let winGen = 1;
  let getCalls = 0;
  let captureCalls = 0;

  const tracker = RECENT_TAB_SWITCHER.createRecentTabTracker({ shouldIncludeTab: () => true });
  const tab1 = { id: 10, windowId: 1, active: true, url: 'https://example.com/1' };
  const tab2 = { id: 20, windowId: 2, active: true, url: 'https://example.com/2' };
  tracker.recordTab(tab1);
  tracker.recordTab(tab2);

  let releaseFirstCapture = null;
  const chromeApi = {
    runtime: { lastError: null },
    tabs: {
      get(id, cb) {
        getCalls += 1;
        cb(id === 10 ? { ...tab1 } : { ...tab2 });
      },
      query(q, cb) {
        cb([q.windowId === 1 ? { ...tab1 } : { ...tab2 }]);
      },
      captureVisibleTab(winId, _opts, cb) {
        captureCalls += 1;
        if (winId === 2) {
          releaseFirstCapture = () => cb('data:image/jpeg;base64,TAB2');
          return;
        }
        cb('data:image/jpeg;base64,TAB1');
      }
    }
  };

  const pipeline = QUICK_SWITCH_THUMBNAILS.createThumbnailPipeline({
    chromeApi,
    tracker,
    getResolvedTabUrl: (t) => (t && t.url) || '',
    shouldTrackSwitcherTab: (t) => Boolean(t && typeof t.id === 'number' && t.url),
    setTabSwitcherCaptureVisibility: () => Promise.resolve({
      ok: true,
      expiresAt: Date.now() + 2000,
      hiddenExistingHost: false,
      captureWasActive: true
    }),
    postTabSwitcherThumbnailUpdate: () => Promise.resolve(false),
    schedulePersistState: () => {},
    isTabSwitcherOpeningForCapture: () => false,
    getTabCaptureGeneration: (id) => (id === 10 ? tabGen : 1),
    getWindowCaptureGeneration: (winId) => (winId === 1 ? winGen : 1)
  });

  // Occupy capture lock with window 2
  const p2 = pipeline.captureSwitcherThumbnailForTab(tab2, 'visible');
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(typeof releaseFirstCapture, 'function');

  // Enqueue window 1 tab 10 (marked pending), then bump tab generation before window 2 releases lock
  tracker.setThumbnailStatus(10, 'pending', Date.now(), { url: tab1.url });
  const p1 = pipeline.captureSwitcherThumbnailForTab(tab1, 'visible');
  tabGen += 1;

  releaseFirstCapture();
  assert.equal(await p2, true);
  assert.equal(await p1, false, 'stale entry must be dropped before cooldown wait');
  assert.equal(getCalls, 1, 'only tab 20 should call tabs.get; stale tab 10 must incur 0 tabs.get IPCs');
  assert.equal(captureCalls, 1);
  assert.equal(tracker.getThumbnailState(10, tab1.url).status, 'missing');
});

test('pre-encode staleness verification skips OffscreenCanvas.convertToBlob when tab becomes stale during captureVisibleTab', async () => {
  const tabA = { id: 10, windowId: 1, active: true, status: 'complete', url: 'https://example.com/a' };
  const tabB = { id: 11, windowId: 1, active: false, status: 'complete', url: 'https://example.com/b' };

  let completeCapture = null;
  const h = createBackgroundHarness({
    tabs: [tabA, tabB],
    configure(chrome) {
      chrome.tabs.captureVisibleTab = (_winId, _opts, cb) => {
        completeCapture = cb;
      };
    }
  });
  const canvasMock = installMockOffscreenCanvas(h.context);
  await h.flush();

  const pending = h.run('captureSwitcherThumbnailForTab')(tabA, 'visible');
  await h.flush();
  assert.equal(typeof completeCapture, 'function');

  // Switch away during captureVisibleTab
  activateTab(h, tabB);
  completeCapture('data:image/jpeg;base64,STALE_RAW_FRAME');

  assert.equal(await pending, false);
  assert.equal(canvasMock.getConvertCalls(), 0, 'stale capture must trigger 0 OffscreenCanvas.convertToBlob runs');
  assert.equal(h.run('recentTabTracker.getThumbnail(10, "https://example.com/a")'), '');
});

test('two-stage lock split releases capture lock before WebP encoding and guards out-of-order writes with 0 extra IPC', async () => {
  const tabW1 = { id: 10, windowId: 1, active: true, status: 'complete', url: 'https://example.com/w1' };
  const tabW2 = { id: 20, windowId: 2, active: true, status: 'complete', url: 'https://example.com/w2' };

  let tabsQueryCount = 0;
  let tabsGetCount = 0;
  const h = createBackgroundHarness({
    tabs: [tabW1, tabW2],
    configure(chrome) {
      const origQuery = chrome.tabs.query;
      const origGet = chrome.tabs.get;
      chrome.tabs.query = (q, cb) => {
        tabsQueryCount += 1;
        return origQuery(q, cb);
      };
      chrome.tabs.get = (id, cb) => {
        tabsGetCount += 1;
        return origGet(id, cb);
      };
    }
  });
  const canvasMock = installMockOffscreenCanvas(h.context, { manualResolve: true });
  await h.flush();
  tabsQueryCount = 0;
  tabsGetCount = 0;

  const capture = h.run('captureSwitcherThumbnailForTab');

  // Start window 1 capture; Stage 1 finishes and pauses inside off-lock OffscreenCanvas.convertToBlob
  let w1Resolved = null;
  const p1 = capture(tabW1, 'visible').then((res) => { w1Resolved = res; return res; });
  await h.flush();

  assert.equal(h.calls.captures.length, 1, 'window 1 captureVisibleTab should have completed');
  assert.equal(canvasMock.pendingCount(), 1, 'window 1 should be paused in off-lock WebP encoding');
  assert.equal(w1Resolved, null, 'p1 must not resolve until off-lock encoding and setThumbnail finish');
  assert.equal(tabsQueryCount, 2, 'Stage 1 uses 2 tabs.query calls');
  assert.equal(tabsGetCount, 1, 'Stage 1 uses 1 tabs.get call');

  // While window 1 WebP encoding is STILL blocked, advance cooldown and start window 2 capture!
  await h.tick(650);
  const p2 = capture(tabW2, 'visible');
  await h.flush();

  assert.equal(h.calls.captures.length, 2, 'window 2 captureVisibleTab must proceed while window 1 WebP encode is still pending');
  assert.equal(canvasMock.pendingCount(), 2, 'both captures are now in off-lock WebP encoding');
  assert.equal(w1Resolved, null, 'window 1 promise still awaits its own WebP encode');

  // Resolve window 1 encode first -> succeeds with 0 extra IPC
  const queryBeforeEncodeDone = tabsQueryCount;
  const getBeforeEncodeDone = tabsGetCount;
  canvasMock.resolveNext();
  assert.equal(await p1, true);
  assert.equal(tabsQueryCount, queryBeforeEncodeDone, 'Stage 2 must add 0 tabs.query IPCs');
  assert.equal(tabsGetCount, getBeforeEncodeDone, 'Stage 2 must add 0 tabs.get IPCs');
  assert.ok(h.run('recentTabTracker.getThumbnail(10, "https://example.com/w1")').startsWith('data:image/webp;base64,'));

  // Bump window 2 generation while window 2 WebP encode is still running -> must discard without writing
  h.run('windowCaptureGenerationByWindowId.set(2, (windowCaptureGenerationByWindowId.get(2) || 0) + 1)');
  canvasMock.resolveNext();
  assert.equal(await p2, false, 'generation bump during off-lock encode must discard stale thumbnail');
  assert.equal(h.run('recentTabTracker.getThumbnail(20, "https://example.com/w2")'), '');
  assert.equal(tabsQueryCount, queryBeforeEncodeDone, 'Stage 2 stale check must add 0 tabs.query IPCs');
  assert.equal(tabsGetCount, getBeforeEncodeDone, 'Stage 2 stale check must add 0 tabs.get IPCs');
});

test('chrome.tabs.onRemoved clears both armed scheduled timers and queued pending entries with 0 wasted tabs.get IPCs', async () => {
  const tabA = { id: 10, windowId: 1, active: true, status: 'complete', url: 'https://example.com/a' };
  const tabB = { id: 20, windowId: 2, active: true, status: 'complete', url: 'https://example.com/b' };
  const tabC = { id: 30, windowId: 3, active: true, status: 'complete', url: 'https://example.com/c' };

  let completeCaptureA = null;
  const tabsGetCalls = [];
  const h = createBackgroundHarness({
    tabs: [tabA, tabB, tabC],
    configure(chrome, clock) {
      const origGet = chrome.tabs.get;
      chrome.tabs.get = (id, cb) => {
        tabsGetCalls.push(id);
        return origGet(id, cb);
      };
      const origCapture = chrome.tabs.captureVisibleTab;
      chrome.tabs.captureVisibleTab = (winId, opts, cb) => {
        if (winId === 1 && !completeCaptureA) {
          clock.calls.captures.push(winId);
          completeCaptureA = cb;
          return;
        }
        return origCapture(winId, opts, cb);
      };
    }
  });
  await h.flush();
  tabsGetCalls.length = 0;

  // 1. Arm a scheduled timer for tabC (window 3)
  h.run('scheduleSwitcherThumbnailCapture')(tabC, 'activated');

  // 2. Occupy capture lock with tabA (window 1) and enqueue tabB (window 2) into pendingCaptureByWindowId
  const capture = h.run('captureSwitcherThumbnailForTab');
  const pA = capture(tabA, 'visible');
  await h.flush();
  assert.equal(typeof completeCaptureA, 'function');

  const pB = capture(tabB, 'visible');
  let pBResolved = false;
  pB.then((res) => {
    assert.equal(res, false);
    pBResolved = true;
  });

  // Remove tabB (queued) and tabC (scheduled timer)
  h.tabs.delete(20);
  h.tabs.delete(30);
  h.chrome.tabs.onRemoved.emit(20, { windowId: 2, isWindowClosing: false });
  h.chrome.tabs.onRemoved.emit(30, { windowId: 3, isWindowClosing: false });
  await h.flush();

  assert.equal(pBResolved, true, 'queued capture for removed tabB must resolve to false immediately');

  // Complete tabA and advance timers well past 220ms and 650ms
  completeCaptureA('data:image/jpeg;base64,TABA');
  assert.equal(await pA, true);
  await h.tick(1000);

  assert.deepEqual(tabsGetCalls, [10], 'removed tabs B and C must never trigger tabs.get IPCs');
  assert.equal(h.calls.captures.length, 1);
});
