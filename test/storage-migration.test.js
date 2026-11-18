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
