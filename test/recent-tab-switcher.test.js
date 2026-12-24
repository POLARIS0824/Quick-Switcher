'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const RECENT_TAB_SWITCHER = require('../background/recent-tab-switcher.js');

function makeTab(id, url, extra) {
  return Object.assign({
    id,
    windowId: 1,
    url,
    title: `Tab ${id}`,
    favIconUrl: '',
    lastAccessed: 1000 + id,
    incognito: false
  }, extra || {});
}

function permissiveShouldIncludeTab(tab) {
  return tab && typeof tab.id === 'number' && typeof tab.windowId === 'number' && Boolean(tab.url);
}

function createTracker(options) {
  return RECENT_TAB_SWITCHER.createRecentTabTracker(Object.assign({
    shouldIncludeTab: permissiveShouldIncludeTab
  }, options || {}));
}

test('stack keeps most-recent-first order', () => {
  const tracker = createTracker();
  tracker.recordTab(makeTab(1, 'https://a.example.com/1'));
  tracker.recordTab(makeTab(2, 'https://a.example.com/2'));
  tracker.recordTab(makeTab(3, 'https://a.example.com/3'));
  const recent = tracker.getRecentTabs([
    makeTab(1, 'https://a.example.com/1'),
    makeTab(2, 'https://a.example.com/2'),
    makeTab(3, 'https://a.example.com/3')
  ]);
  assert.deepEqual(recent.map((tab) => tab.id), [3, 2, 1]);
});

test('recording a tab again dedupes and moves it to the front', () => {
  const tracker = createTracker();
  tracker.recordTab(makeTab(1, 'https://a.example.com/1'));
  tracker.recordTab(makeTab(2, 'https://a.example.com/2'));
  tracker.recordTab(makeTab(1, 'https://a.example.com/1'));
  const recent = tracker.getRecentTabs([
    makeTab(1, 'https://a.example.com/1'),
    makeTab(2, 'https://a.example.com/2')
  ]);
  assert.deepEqual(recent.map((tab) => tab.id), [1, 2]);
});

test('stack is trimmed to limit * 4 entries', () => {
  const tracker = createTracker({ limit: 5 });
  const liveTabs = [];
  for (let id = 1; id <= 30; id += 1) {
    const tab = makeTab(id, `https://a.example.com/${id}`);
    liveTabs.push(tab);
    tracker.recordTab(tab);
  }
  const stack = tracker.getStackSnapshot();
  assert.equal(stack.length, 20);
  assert.equal(stack[0].id, 30);
  const recent = tracker.getRecentTabs(liveTabs, { limit: 5 });
  assert.deepEqual(recent.map((tab) => tab.id), [30, 29, 28, 27, 26]);
});

test('unknown tabs are filled in by lastAccessed order', () => {
  const tracker = createTracker();
  tracker.recordTab(makeTab(1, 'https://a.example.com/1', { lastAccessed: 500 }));
  const recent = tracker.getRecentTabs([
    makeTab(1, 'https://a.example.com/1', { lastAccessed: 500 }),
    makeTab(7, 'https://a.example.com/7', { lastAccessed: 900 }),
    makeTab(4, 'https://a.example.com/4', { lastAccessed: 700 })
  ], { limit: 3 });
  assert.deepEqual(recent.map((tab) => tab.id), [1, 7, 4]);
});

test('tabs excluded by shouldIncludeTab never enter the stack', () => {
  const tracker = RECENT_TAB_SWITCHER.createRecentTabTracker({ limit: 5 });
  tracker.recordTab(makeTab(1, 'https://a.example.com/1'));
  tracker.recordTab(makeTab(2, 'javascript:void(0)'));
  tracker.recordTab(makeTab(3, 'https://a.example.com/3', { incognito: true }));
  const recent = tracker.getRecentTabs([
    makeTab(1, 'https://a.example.com/1'),
    makeTab(2, 'javascript:void(0)')
  ]);
  assert.deepEqual(recent.map((tab) => tab.id), [1]);
});

test('removeTab drops both the stack entry and the thumbnail', () => {
  const tracker = createTracker();
  tracker.recordTab(makeTab(1, 'https://a.example.com/1'));
  tracker.setThumbnail(1, 'data:image/webp;base64,AAAA', Date.now(), { url: 'https://a.example.com/1' });
  assert.equal(tracker.removeTab(1), true);
  assert.equal(tracker.getStackSnapshot().length, 0);
  assert.equal(tracker.getThumbnail(1, 'https://a.example.com/1'), '');
});

test('exportState / hydrateState round-trips the stack and thumbnails', () => {
  const tracker = createTracker();
  tracker.recordTab(makeTab(1, 'https://a.example.com/1'));
  tracker.recordTab(makeTab(2, 'https://a.example.com/2'));
  tracker.recordTab(makeTab(3, 'https://a.example.com/3'));
  tracker.setThumbnail(2, 'data:image/webp;base64,AAAA', Date.now(), { url: 'https://a.example.com/2' });
  const state = tracker.exportState();

  const restored = createTracker();
  assert.equal(restored.hydrateState(JSON.parse(JSON.stringify(state))), true);
  const recent = restored.getRecentTabs([
    makeTab(1, 'https://a.example.com/1'),
    makeTab(2, 'https://a.example.com/2'),
    makeTab(3, 'https://a.example.com/3')
  ]);
  assert.deepEqual(recent.map((tab) => tab.id), [3, 2, 1]);
  assert.equal(recent[1]._xSwitcherThumbnail, 'data:image/webp;base64,AAAA');
  assert.equal(recent[1]._xSwitcherThumbnailStatus, 'ok');
});

test('hydrateState merge keeps dirty entries ahead of the persisted stack', () => {
  const tracker = createTracker();
  tracker.recordTab(makeTab(1, 'https://a.example.com/1'));
  tracker.recordTab(makeTab(2, 'https://a.example.com/2'));
  const state = tracker.exportState();

  const dirty = createTracker();
  dirty.recordTab(makeTab(9, 'https://a.example.com/9'));
  dirty.recordTab(makeTab(2, 'https://a.example.com/2'));
  dirty.hydrateState(state, { merge: true });
  const stack = dirty.getStackSnapshot();
  assert.deepEqual(stack.map((item) => item.id), [2, 9, 1]);
});

test('hydrateState expires thumbnails past the TTL', () => {
  const tracker = createTracker();
  tracker.recordTab(makeTab(1, 'https://a.example.com/1'));
  const capturedAt = Date.now() - (3 * 60 * 60 * 1000);
  tracker.setThumbnail(1, 'data:image/webp;base64,AAAA', capturedAt, { url: 'https://a.example.com/1' });
  const state = tracker.exportState();

  const restored = createTracker();
  restored.hydrateState(state, {});
  assert.equal(restored.getThumbnailState(1, 'https://a.example.com/1').status, 'missing');
});

test('url changes invalidate the cached thumbnail', () => {
  const tracker = createTracker();
  tracker.recordTab(makeTab(1, 'https://a.example.com/one'));
  tracker.setThumbnail(1, 'data:image/webp;base64,AAAA', Date.now(), { url: 'https://a.example.com/one' });
  tracker.updateTab(makeTab(1, 'https://a.example.com/two'));
  const state = tracker.getThumbnailState(1, 'https://a.example.com/two');
  assert.equal(state.dataUrl, '');
});

test('re-recording a tab with an empty favicon keeps the previously seen one', () => {
  const tracker = createTracker();
  tracker.recordTab(makeTab(1, 'https://a.example.com/1', { favIconUrl: 'https://a.example.com/1/icon.png' }));
  // Activating a reloading tab reports favIconUrl '' and re-records the entry.
  tracker.recordTab(makeTab(1, 'https://a.example.com/1'));
  const recent = tracker.getRecentTabs([makeTab(1, 'https://a.example.com/1')]);
  assert.equal(recent[0].favIconUrl, 'https://a.example.com/1/icon.png');
});

test('updating a tab with an empty favicon keeps the previously seen one', () => {
  const tracker = createTracker();
  tracker.recordTab(makeTab(1, 'https://a.example.com/1', { favIconUrl: 'https://a.example.com/1/icon.png' }));
  tracker.updateTab(makeTab(1, 'https://a.example.com/1', { title: 'Tab 1 (loading)' }));
  const recent = tracker.getRecentTabs([makeTab(1, 'https://a.example.com/1')]);
  assert.equal(recent[0].favIconUrl, 'https://a.example.com/1/icon.png');
});

test('a newly reported favicon replaces the stored one', () => {
  const tracker = createTracker();
  tracker.recordTab(makeTab(1, 'https://a.example.com/1', { favIconUrl: 'https://a.example.com/1/old.png' }));
  tracker.updateTab(makeTab(1, 'https://a.example.com/1', { favIconUrl: 'https://a.example.com/1/new.png' }));
  assert.equal(tracker.getStackSnapshot()[0].favIconUrl, 'https://a.example.com/1/new.png');
});

test('navigating to a new url does not keep the old favicon', () => {
  const tracker = createTracker();
  tracker.recordTab(makeTab(1, 'https://a.example.com/one', { favIconUrl: 'https://a.example.com/one/icon.png' }));
  tracker.updateTab(makeTab(1, 'https://b.example.com/two'));
  assert.equal(tracker.getStackSnapshot()[0].favIconUrl, '');
});

test('reconfigure enforces the new thumbnail limit immediately', () => {
  const tracker = createTracker({ thumbnailLimit: 3, thumbnailTtlMs: 6 * 60 * 60 * 1000 });
  const now = Date.now();
  for (let id = 1; id <= 3; id += 1) {
    tracker.recordTab(makeTab(id, `https://a.example.com/${id}`));
    assert.equal(
      tracker.setThumbnail(id, 'data:image/webp;base64,AAAA', now + id, { url: `https://a.example.com/${id}` }),
      true
    );
  }
  assert.equal(tracker.exportState().thumbnails.length, 3);
  assert.equal(tracker.reconfigure({ thumbnailLimit: 1 }), true);
  const thumbnails = tracker.exportState().thumbnails;
  assert.equal(thumbnails.length, 1);
  assert.equal(thumbnails[0].tabId, 3);
  assert.equal(tracker.reconfigure({ thumbnailLimit: 1 }), false);
});

test('reconfigure applies the new thumbnail ttl on next read', () => {
  const tracker = createTracker({ thumbnailTtlMs: 6 * 60 * 60 * 1000 });
  tracker.recordTab(makeTab(1, 'https://a.example.com/1'));
  const threeHoursAgo = Date.now() - (3 * 60 * 60 * 1000);
  assert.equal(
    tracker.setThumbnail(1, 'data:image/webp;base64,AAAA', threeHoursAgo, { url: 'https://a.example.com/1' }),
    true
  );
  assert.equal(tracker.reconfigure({ thumbnailTtlMs: 30 * 60 * 1000 }), true);
  assert.equal(tracker.getThumbnailState(1, 'https://a.example.com/1').status, 'missing');
});

test('defaultShouldIncludeTab accepts only http/https pages', () => {
  assert.equal(RECENT_TAB_SWITCHER.defaultShouldIncludeTab(makeTab(1, 'https://a.example.com/')), true);
  assert.equal(RECENT_TAB_SWITCHER.defaultShouldIncludeTab(makeTab(2, 'http://b.example.com/')), true);
  assert.equal(RECENT_TAB_SWITCHER.defaultShouldIncludeTab(makeTab(3, 'chrome://settings/')), false);
  assert.equal(RECENT_TAB_SWITCHER.defaultShouldIncludeTab(makeTab(4, 'javascript:void(0)')), false);
  assert.equal(RECENT_TAB_SWITCHER.defaultShouldIncludeTab(makeTab(5, 'https://a.example.com/', { incognito: true })), false);
  assert.equal(RECENT_TAB_SWITCHER.defaultShouldIncludeTab(null), false);
});

test('focusWindowAndActivateTab validates input and reports tab-update failures', async () => {
  const invalid = await RECENT_TAB_SWITCHER.focusWindowAndActivateTab(
    { runtime: {}, tabs: {} },
    { tabId: 1, windowId: 2 }
  );
  assert.deepEqual(invalid, { ok: false, reason: 'invalid-tab' });

  const missingRequest = await RECENT_TAB_SWITCHER.focusWindowAndActivateTab(
    {
      runtime: {},
      tabs: { update: () => {} },
      windows: { update: (_windowId, _options, done) => done() }
    },
    null
  );
  assert.deepEqual(missingRequest, { ok: false, reason: 'invalid-tab' });

  const okChrome = {
    runtime: {},
    windows: { update: (_windowId, _options, done) => done() },
    tabs: {
      update: (tabId, _options, done) => done({ id: tabId, windowId: 3 })
    }
  };
  const okResult = await RECENT_TAB_SWITCHER.focusWindowAndActivateTab(okChrome, { tabId: 1, windowId: 2 });
  assert.deepEqual(okResult, { ok: true, tabId: 1, windowId: 2 });

  const failedChrome = {
    runtime: {},
    windows: { update: (_windowId, _options, done) => done() },
    tabs: {
      update: (_tabId, _options, done) => {
        failedChrome.runtime.lastError = { message: 'no tab' };
        done(undefined);
      }
    }
  };
  const failed = await RECENT_TAB_SWITCHER.focusWindowAndActivateTab(failedChrome, { tabId: 1, windowId: 2 });
  assert.equal(failed.ok, false);
  assert.equal(failed.reason, 'no tab');
});

test('pruneThumbnails skips array sorting when thumbnail count is within thumbnailLimit', () => {
  const tracker = createTracker({ thumbnailLimit: 3, thumbnailTtlMs: 6 * 60 * 60 * 1000 });
  const now = Date.now();
  const originalSort = Array.prototype.sort;
  let sortCalls = 0;
  Array.prototype.sort = function trackedSort(...args) {
    sortCalls += 1;
    return originalSort.apply(this, args);
  };
  try {
    for (let id = 1; id <= 3; id += 1) {
      tracker.setThumbnail(id, 'data:image/webp;base64,AAAA', now + id, { url: `https://a.example.com/${id}` });
    }
    tracker.setThumbnailStatus(2, 'failed', now + 10, { url: 'https://a.example.com/2', reason: 'retry' });
    tracker.exportState({ now: now + 20 });
    assert.equal(sortCalls, 0, 'pruneThumbnails must not sort when size <= thumbnailLimit');

    tracker.setThumbnail(4, 'data:image/webp;base64,BBBB', now + 30, { url: 'https://a.example.com/4' });
    assert.equal(sortCalls, 1, 'pruneThumbnails sorts when size exceeds thumbnailLimit');
    assert.equal(tracker.hasLiveThumbnail(1), false, 'oldest thumbnail is evicted when exceeding thumbnailLimit');
    assert.equal(tracker.hasLiveThumbnail(4), true);
  } finally {
    Array.prototype.sort = originalSort;
  }
});

test('dirty thumbnail revision tracking handles setThumbnail, setThumbnailStatus, merged hydrateState, and ack', () => {
  const tracker = createTracker({ thumbnailLimit: 6, thumbnailTtlMs: 6 * 60 * 60 * 1000 });
  const now = Date.now();
  tracker.setThumbnail(1, 'data:image/webp;base64,ONE', now, { url: 'https://a.example.com/1' });
  tracker.setThumbnailStatus(2, 'pending', now + 1, { url: 'https://a.example.com/2' });

  const initialDirty = tracker.getDirtyThumbnails({ now: now + 2 });
  assert.deepEqual(initialDirty.map((item) => item.tabId).sort((a, b) => a - b), [1, 2]);

  const rev1 = initialDirty.find((item) => item.tabId === 1).revision;
  const rev2 = initialDirty.find((item) => item.tabId === 2).revision;

  // Updating tab 1 bumps its revision; acknowledging the old revision must keep tab 1 dirty.
  tracker.setThumbnail(1, 'data:image/webp;base64,ONE_V2', now + 3, { url: 'https://a.example.com/1' });
  tracker.markThumbnailsPersisted(new Map([[1, rev1], [2, rev2]]));
  const remainingDirty = tracker.getDirtyThumbnails({ now: now + 4 });
  assert.deepEqual(remainingDirty.map((item) => item.tabId), [1]);

  // Merging persisted state keeps pending local thumbnails dirty while leaving persisted-only ones clean.
  const persisted = tracker.exportState({ now: now + 5 });
  const coldTracker = createTracker({ thumbnailLimit: 6, thumbnailTtlMs: 6 * 60 * 60 * 1000 });
  coldTracker.setThumbnail(3, 'data:image/webp;base64,THREE', now + 6, { url: 'https://a.example.com/3' });
  coldTracker.hydrateState(persisted, { merge: true, now: now + 7 });
  assert.deepEqual(coldTracker.getDirtyThumbnails({ now: now + 8 }).map((item) => item.tabId), [3]);
  assert.equal(coldTracker.hasLiveThumbnail(1), true);
  assert.equal(coldTracker.hasLiveThumbnail(2), true);
  assert.equal(coldTracker.hasLiveThumbnail(3), true);
});

