'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { createRecentTabTracker } = require('../background/recent-tab-switcher.js');
const { createSessionStateStorage } = require('../background/state-storage.js');

function tab(id) {
  return { id, windowId: 1, url: `https://example.com/${id}`, title: `Tab ${id}` };
}

function makeLegacy() {
  const tracker = createRecentTabTracker();
  tracker.recordTab(tab(1));
  tracker.recordTab(tab(2));
  tracker.setThumbnail(1, 'data:image/webp;base64,' + 'A'.repeat(4096), Date.now(), { url: tab(1).url });
  tracker.setThumbnail(2, 'data:image/webp;base64,Ag==', Date.now(), { url: tab(2).url });
  return tracker.exportState();
}

function storageFixture(items) {
  const store = structuredClone(items);
  const writeAttempts = [];
  let lastError = null;
  const fixture = {
    store,
    writeAttempts,
    setError: null,
    removeError: null,
    quota: Infinity,
    onSet: null,
    start() {
      const tracker = createRecentTabTracker();
      const storage = createSessionStateStorage({
        tracker,
        getStorageArea: () => area,
        getRuntimeError: () => lastError
      });
      return { tracker, storage };
    }
  };
  const area = {
    get(_keys, callback) {
      callback(structuredClone(store));
    },
    set(payload, callback) {
      const finish = () => {
        const next = { ...store, ...payload };
        writeAttempts.push({ legacyWasIntact: Boolean(store.state) });
        lastError = fixture.setError;
        if (!lastError && Buffer.byteLength(JSON.stringify(next)) > fixture.quota) {
          lastError = new Error('Storage quota exceeded');
        }
        if (!lastError) {
          Object.assign(store, structuredClone(payload));
        }
        callback();
        lastError = null;
      };
      if (fixture.onSet) {
        fixture.onSet(finish);
      } else {
        finish();
      }
    },
    remove(keys, callback) {
      lastError = fixture.removeError;
      if (!lastError) {
        keys.forEach((key) => delete store[key]);
      }
      callback();
      lastError = null;
    }
  };
  return fixture;
}

function expectRestored(tracker, tabOrder) {
  assert.deepEqual(tracker.getStackSnapshot().map((entry) => entry.id), tabOrder);
  assert.match(tracker.getThumbnail(1, tab(1).url), /^data:image\/webp;/);
  assert.equal(tracker.getThumbnail(2, tab(2).url), 'data:image/webp;base64,Ag==');
}

test('failed migration writes preserve the complete legacy snapshot for restart and retry', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const legacy = makeLegacy();
  const fixture = storageFixture({ state: legacy });
  fixture.setError = new Error('Temporary storage failure');
  const first = fixture.start();
  assert.equal(await first.storage.ensureLoaded(), true);
  assert.equal(await first.storage.persistStackNow(), false);
  assert.equal(await first.storage.persistThumbnailsNow(), false);
  assert.ok(fixture.store.state, 'failed migration must leave the old snapshot intact');
  assert.deepEqual(fixture.store.state, legacy);

  const restarted = fixture.start();
  await restarted.storage.ensureLoaded();
  expectRestored(restarted.tracker, [2, 1]);

  fixture.setError = null;
  assert.equal(await restarted.storage.persistStackNow(), true);
  assert.equal(fixture.store.state, undefined);
  const migrated = fixture.start();
  await migrated.storage.ensureLoaded();
  expectRestored(migrated.tracker, [2, 1]);
});

test('a partial split snapshot from the old migration keeps its newer MRU and recovers legacy thumbnails', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const legacy = makeLegacy();
  const fixture = storageFixture({
    state: legacy,
    mru_stack: { version: 2, stack: [...legacy.stack].reverse(), savedAt: legacy.savedAt + 1 },
    'thumb:2': legacy.thumbnails.find((entry) => entry.tabId === 2)
  });
  const partial = fixture.start();
  await partial.storage.ensureLoaded();
  expectRestored(partial.tracker, [1, 2]);
  assert.equal(await partial.storage.persistStackNow(), true);
  assert.equal(fixture.store.state, undefined);

  const restarted = fixture.start();
  await restarted.storage.ensureLoaded();
  expectRestored(restarted.tracker, [1, 2]);
});

test('migration fits without room for two copies and survives legacy key cleanup failure', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const fixture = storageFixture({ state: makeLegacy() });
  fixture.quota = Buffer.byteLength(JSON.stringify(fixture.store)) + 256;
  fixture.removeError = new Error('Temporary cleanup failure');
  const first = fixture.start();
  await first.storage.ensureLoaded();
  assert.equal(await first.storage.persistStackNow(), true);
  assert.equal(fixture.writeAttempts[0].legacyWasIntact, true);

  const restarted = fixture.start();
  await restarted.storage.ensureLoaded();
  expectRestored(restarted.tracker, [2, 1]);
});

test('a quota-limited migration preserves the MRU and the newest thumbnail', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const legacy = makeLegacy();
  legacy.thumbnails.find((entry) => entry.tabId === 1).updatedAt -= 1000;
  const fixture = storageFixture({ state: legacy });
  fixture.quota = Buffer.byteLength(JSON.stringify(fixture.store));
  const first = fixture.start();
  await first.storage.ensureLoaded();
  assert.equal(await first.storage.persistStackNow(), true);

  const restarted = fixture.start();
  await restarted.storage.ensureLoaded();
  assert.deepEqual(restarted.tracker.getStackSnapshot().map((entry) => entry.id), [2, 1]);
  assert.equal(restarted.tracker.getThumbnail(1, tab(1).url), '');
  assert.equal(restarted.tracker.getThumbnail(2, tab(2).url), 'data:image/webp;base64,Ag==');
});

test('a write requested during migration persists the newer MRU without reviving a removed thumbnail', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const fixture = storageFixture({ state: makeLegacy() });
  const { tracker, storage } = fixture.start();
  await storage.ensureLoaded();

  let finishMigrationWrite;
  fixture.onSet = (finish) => {
    finishMigrationWrite = finish;
    fixture.onSet = null;
  };
  const migration = storage.persistThumbnailsNow();
  assert.equal(typeof finishMigrationWrite, 'function');

  tracker.removeTab(1);
  storage.removeTabThumbnailFromStorage(1);
  tracker.recordTab(tab(3));
  const stackWrite = storage.persistStackNow();
  assert.equal(fixture.writeAttempts.length, 0);
  finishMigrationWrite();
  assert.deepEqual(await Promise.all([migration, stackWrite]), [true, true]);

  const restarted = fixture.start();
  await restarted.storage.ensureLoaded();
  assert.deepEqual(restarted.tracker.getStackSnapshot().map((entry) => entry.id), [3, 2]);
  assert.equal(restarted.tracker.getThumbnail(1, tab(1).url), '');
  assert.equal(restarted.tracker.getThumbnail(2, tab(2).url), 'data:image/webp;base64,Ag==');
});

test('single-thumbnail update writes only 1 dirty key and invokes exportState 0 times', async () => {
  const tracker = createRecentTabTracker({ limit: 12, thumbnailLimit: 12 });
  let exportCalls = 0;
  const wrappedTracker = Object.assign({}, tracker, {
    exportState(...args) {
      exportCalls += 1;
      return tracker.exportState(...args);
    }
  });
  const store = {};
  const setBatches = [];
  const area = {
    get(_keys, cb) { cb(structuredClone(store)); },
    set(payload, cb) {
      setBatches.push(Object.keys(payload));
      Object.assign(store, structuredClone(payload));
      cb();
    },
    remove(keys, cb) {
      (Array.isArray(keys) ? keys : [keys]).forEach((k) => delete store[k]);
      cb();
    }
  };
  const storage = createSessionStateStorage({
    tracker: wrappedTracker,
    getStorageArea: () => area
  });
  await storage.ensureLoaded();

  const now = Date.now();
  for (let id = 1; id <= 12; id += 1) {
    wrappedTracker.recordTab(tab(id), now + id);
    wrappedTracker.setThumbnail(id, `data:image/webp;base64,INIT_${id}`, now + id, { url: tab(id).url });
  }
  assert.equal(await storage.persistThumbnailsNow(), true);
  assert.equal(setBatches[0].length, 12);

  exportCalls = 0;
  setBatches.length = 0;
  wrappedTracker.setThumbnail(5, 'data:image/webp;base64,UPDATED_5', now + 1000, { url: tab(5).url });
  assert.equal(await storage.persistThumbnailsNow(), true);
  assert.deepEqual(setBatches, [['thumb:5']]);
  assert.equal(exportCalls, 0);
  assert.equal(store['thumb:5'].dataUrl, 'data:image/webp;base64,UPDATED_5');
  assert.equal(store['thumb:1'].dataUrl, 'data:image/webp;base64,INIT_1');

  // Calling persistThumbnailsNow again with no changes performs no storageSet writes.
  setBatches.length = 0;
  assert.equal(await storage.persistThumbnailsNow(), true);
  assert.equal(setBatches.length, 0);
  assert.equal(exportCalls, 0);
});

test('thumbnail updated during async storageSet stays dirty and persists on next save', async () => {
  const tracker = createRecentTabTracker({ limit: 5, thumbnailLimit: 12 });
  const store = {};
  let releaseFirstSet = null;
  const setPayloads = [];
  const area = {
    get(_keys, cb) { cb(structuredClone(store)); },
    set(payload, cb) {
      setPayloads.push(structuredClone(payload));
      const finish = () => {
        Object.assign(store, structuredClone(payload));
        cb();
      };
      if (setPayloads.length === 1) {
        releaseFirstSet = finish;
      } else {
        finish();
      }
    },
    remove(keys, cb) {
      (Array.isArray(keys) ? keys : [keys]).forEach((k) => delete store[k]);
      cb();
    }
  };
  const storage = createSessionStateStorage({
    tracker,
    getStorageArea: () => area
  });
  await storage.ensureLoaded();

  const now = Date.now();
  tracker.recordTab(tab(1), now);
  tracker.setThumbnail(1, 'data:image/webp;base64,V1', now, { url: tab(1).url });

  const firstSave = storage.persistThumbnailsNow();
  assert.equal(typeof releaseFirstSet, 'function');

  // Update tab 1 while V1 write is still in flight.
  tracker.setThumbnail(1, 'data:image/webp;base64,V2', now + 50, { url: tab(1).url });
  releaseFirstSet();
  assert.equal(await firstSave, true);
  assert.equal(store['thumb:1'].dataUrl, 'data:image/webp;base64,V1');
  assert.deepEqual(tracker.getDirtyThumbnails().map((item) => item.tabId), [1]);

  // Next save persists V2 and clears dirty state.
  assert.equal(await storage.persistThumbnailsNow(), true);
  assert.equal(store['thumb:1'].dataUrl, 'data:image/webp;base64,V2');
  assert.deepEqual(tracker.getDirtyThumbnails(), []);
});

test('tab removed during async storageSet is cleaned up and not revived, and quota retry writes only surviving dirty entries', async () => {
  const tracker = createRecentTabTracker({ limit: 5, thumbnailLimit: 12 });
  const store = {};
  let releaseSet = null;
  let lastError = null;
  let failNextWithQuota = false;
  const setBatches = [];
  const area = {
    get(_keys, cb) { cb(structuredClone(store)); },
    set(payload, cb) {
      setBatches.push(Object.keys(payload));
      const finish = () => {
        if (failNextWithQuota) {
          failNextWithQuota = false;
          lastError = { message: 'QUOTA_BYTES quota exceeded' };
          cb();
          lastError = null;
          return;
        }
        Object.assign(store, structuredClone(payload));
        cb();
      };
      if (releaseSet === 'hold') {
        releaseSet = finish;
      } else {
        finish();
      }
    },
    remove(keys, cb) {
      (Array.isArray(keys) ? keys : [keys]).forEach((k) => delete store[k]);
      cb();
    }
  };
  const storage = createSessionStateStorage({
    tracker,
    getStorageArea: () => area,
    getRuntimeError: () => lastError
  });
  await storage.ensureLoaded();

  const now = Date.now();
  tracker.recordTab(tab(1), now);
  tracker.recordTab(tab(2), now + 1);
  tracker.recordTab(tab(3), now + 2);
  tracker.setThumbnail(1, 'data:image/webp;base64,ONE', now, { url: tab(1).url });
  tracker.setThumbnail(2, 'data:image/webp;base64,TWO', now + 1, { url: tab(2).url });
  assert.equal(await storage.persistThumbnailsNow(), true);

  // Hold storageSet while writing tab 3 and remove tab 3 mid-flight.
  tracker.setThumbnail(3, 'data:image/webp;base64,THREE', now + 2, { url: tab(3).url });
  releaseSet = 'hold';
  const inflight = storage.persistThumbnailsNow();
  assert.equal(typeof releaseSet, 'function');
  tracker.removeTab(3);
  storage.removeTabThumbnailFromStorage(3);
  releaseSet();
  releaseSet = null;
  assert.equal(await inflight, true);
  assert.equal(store['thumb:3'], undefined);

  // Now add dirty tab 4 while tabs 1 and 2 are clean, and trigger a quota error.
  tracker.recordTab(tab(4), now + 10);
  tracker.setThumbnail(4, 'data:image/webp;base64,FOUR', now + 10, { url: tab(4).url });
  setBatches.length = 0;
  failNextWithQuota = true;
  assert.equal(await storage.persistThumbnailsNow(), true);
  // First attempt wrote only dirty thumb:4; quota retry evicted oldest half (1, 2) and retried only surviving dirty thumb:4.
  assert.deepEqual(setBatches, [['thumb:4'], ['thumb:4']]);
  assert.equal(store['thumb:1'], undefined);
  assert.equal(store['thumb:4'].dataUrl, 'data:image/webp;base64,FOUR');
});

test('hydrated closes and navigations without stored thumbnails invoke storage.session.remove 0 times', async () => {
  const tracker = createRecentTabTracker({ limit: 40, thumbnailLimit: 12 });
  const store = {};
  const removeCalls = [];
  const area = {
    get(_keys, cb) { cb(structuredClone(store)); },
    set(payload, cb) {
      Object.assign(store, structuredClone(payload));
      cb();
    },
    remove(keys, cb) {
      const list = Array.isArray(keys) ? keys.slice() : [keys];
      removeCalls.push(list);
      list.forEach((k) => delete store[k]);
      cb();
    }
  };
  const storage = createSessionStateStorage({
    tracker,
    getStorageArea: () => area
  });
  await storage.ensureLoaded();

  const now = Date.now();
  for (let id = 1; id <= 40; id += 1) {
    tracker.recordTab(tab(id), now + id);
  }
  for (let id = 1; id <= 20; id += 1) {
    storage.removeTabThumbnailFromStorage(id);
  }
  for (let id = 21; id <= 40; id += 1) {
    tracker.removeTab(id);
    storage.onTabRemoved(id);
  }
  await Promise.resolve();
  await Promise.resolve();

  assert.equal(removeCalls.length, 0);
});

test('burst closes with stored thumbnails coalesce into a single batched storage.session.remove call', async () => {
  const tracker = createRecentTabTracker({ limit: 40, thumbnailLimit: 12 });
  const now = Date.now();
  const store = {};
  for (let id = 1; id <= 12; id += 1) {
    store[`thumb:${id}`] = {
      tabId: id,
      url: tab(id).url,
      status: 'ok',
      dataUrl: `data:image/webp;base64,THUMB_${id}`,
      updatedAt: now + id
    };
  }
  const removeCalls = [];
  const area = {
    get(_keys, cb) { cb(structuredClone(store)); },
    set(payload, cb) {
      Object.assign(store, structuredClone(payload));
      cb();
    },
    remove(keys, cb) {
      const list = Array.isArray(keys) ? keys.slice() : [keys];
      removeCalls.push(list);
      list.forEach((k) => delete store[k]);
      cb();
    }
  };
  const storage = createSessionStateStorage({
    tracker,
    getStorageArea: () => area
  });
  await storage.ensureLoaded();

  for (let id = 1; id <= 40; id += 1) {
    tracker.recordTab(tab(id), now + id);
  }
  for (let id = 1; id <= 40; id += 1) {
    tracker.removeTab(id);
    storage.removeTabThumbnailFromStorage(id);
  }
  // Flush scheduled microtask batch.
  await Promise.resolve();
  await Promise.resolve();

  assert.equal(removeCalls.length, 1);
  assert.deepEqual(
    removeCalls[0].slice().sort(),
    Array.from({ length: 12 }, (_, idx) => `thumb:${idx + 1}`).sort()
  );
  for (let id = 1; id <= 12; id += 1) {
    assert.equal(store[`thumb:${id}`], undefined);
  }

  // Subsequent removals for already-cleared tabs remain no-ops.
  storage.removeTabThumbnailFromStorage(1);
  await Promise.resolve();
  assert.equal(removeCalls.length, 1);
});

test('pre-load close and navigation reconcile orphan thumbnails once and preserve navigated MRU entry', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const now = Date.now();
  const store = {
    mru_stack: {
      version: 2,
      savedAt: now,
      stack: [
        { id: 1, windowId: 1, url: tab(1).url, title: tab(1).title, visitedAt: now + 1 },
        { id: 2, windowId: 1, url: tab(2).url, title: tab(2).title, visitedAt: now + 2 },
        { id: 3, windowId: 1, url: tab(3).url, title: tab(3).title, visitedAt: now + 3 },
        { id: 4, windowId: 1, url: tab(4).url, title: tab(4).title, visitedAt: now + 4 }
      ]
    },
    'thumb:1': { tabId: 1, url: tab(1).url, status: 'ok', dataUrl: 'data:image/webp;base64,ONE', updatedAt: now + 1 },
    'thumb:2': { tabId: 2, url: tab(2).url, status: 'ok', dataUrl: 'data:image/webp;base64,TWO', updatedAt: now + 2 },
    'thumb:3': { tabId: 3, url: tab(3).url, status: 'ok', dataUrl: 'data:image/webp;base64,THREE', updatedAt: now + 3 }
  };
  let releaseGet = null;
  const removeCalls = [];
  const area = {
    get(_keys, cb) {
      releaseGet = () => cb(structuredClone(store));
    },
    set(payload, cb) {
      Object.assign(store, structuredClone(payload));
      cb();
    },
    remove(keys, cb) {
      const list = Array.isArray(keys) ? keys.slice() : [keys];
      removeCalls.push(list);
      list.forEach((k) => delete store[k]);
      cb();
    }
  };
  const tracker = createRecentTabTracker({ limit: 10, thumbnailLimit: 12 });
  const storage = createSessionStateStorage({
    tracker,
    getStorageArea: () => area
  });

  // Tab 1 closes before hydration.
  storage.onTabRemoved(1);
  // Tab 2 navigates to a new URL before hydration (thumbnail invalidated, tab remains open).
  storage.removeTabThumbnailFromStorage(2);
  // Tab 3 navigates AND then closes before hydration (must be deduplicated).
  storage.removeTabThumbnailFromStorage(3);
  storage.onTabRemoved(3);
  // Tab 4 closes before hydration without a stored thumbnail.
  storage.onTabRemoved(4);

  assert.equal(removeCalls.length, 0, 'pre-load removals must not call storage.session.remove before hydration');
  assert.equal(typeof releaseGet, 'function');

  const loadPromise = storage.ensureLoaded();
  releaseGet();
  assert.equal(await loadPromise, true);
  await Promise.resolve();

  assert.equal(removeCalls.length, 1);
  assert.deepEqual(removeCalls[0].slice().sort(), ['thumb:1', 'thumb:2', 'thumb:3']);
  assert.equal(store['thumb:1'], undefined);
  assert.equal(store['thumb:2'], undefined);
  assert.equal(store['thumb:3'], undefined);

  // Only closed tabs (1, 3, 4) are removed from the MRU stack; navigated tab 2 stays in MRU.
  assert.deepEqual(tracker.getStackSnapshot().map((entry) => entry.id), [2]);
});

test('same-tick write cancels a queued microtask removal and in-flight write still purges mid-write removals', async () => {
  const tracker = createRecentTabTracker({ limit: 10, thumbnailLimit: 12 });
  const now = Date.now();
  const store = {
    'thumb:1': { tabId: 1, url: tab(1).url, status: 'ok', dataUrl: 'data:image/webp;base64,OLD_1', updatedAt: now }
  };
  let releaseSet = null;
  const removeCalls = [];
  const area = {
    get(_keys, cb) { cb(structuredClone(store)); },
    set(payload, cb) {
      const finish = () => {
        Object.assign(store, structuredClone(payload));
        cb();
      };
      if (releaseSet === 'hold') {
        releaseSet = finish;
      } else {
        finish();
      }
    },
    remove(keys, cb) {
      const list = Array.isArray(keys) ? keys.slice() : [keys];
      removeCalls.push(list);
      list.forEach((k) => delete store[k]);
      cb();
    }
  };
  const storage = createSessionStateStorage({
    tracker,
    getStorageArea: () => area
  });
  await storage.ensureLoaded();

  // Queue removal for tab 1, then immediately write a fresh thumbnail on the same tick.
  tracker.recordTab(tab(1), now + 1);
  storage.removeTabThumbnailFromStorage(1);
  tracker.setThumbnail(1, 'data:image/webp;base64,NEW_1', now + 2, { url: tab(1).url });
  assert.equal(await storage.persistThumbnailsNow(), true);
  await Promise.resolve();
  await Promise.resolve();

  assert.equal(removeCalls.length, 0, 'same-tick write must cancel the queued microtask removal');
  assert.equal(store['thumb:1'].dataUrl, 'data:image/webp;base64,NEW_1');

  // Now hold an in-flight write for tab 2 (not yet in knownStoredThumbIds) and remove it mid-flight.
  tracker.recordTab(tab(2), now + 3);
  tracker.setThumbnail(2, 'data:image/webp;base64,TWO', now + 3, { url: tab(2).url });
  releaseSet = 'hold';
  const inflight = storage.persistThumbnailsNow();
  assert.equal(typeof releaseSet, 'function');

  tracker.removeTab(2);
  storage.removeTabThumbnailFromStorage(2);
  assert.equal(removeCalls.length, 0, 'mid-write removal for unknown key must wait for activeWriteRemovedSets cleanup');

  releaseSet();
  releaseSet = null;
  assert.equal(await inflight, true);
  assert.deepEqual(removeCalls, [['thumb:2']]);
  assert.equal(store['thumb:2'], undefined);
});


