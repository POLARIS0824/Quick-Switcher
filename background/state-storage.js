(function(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  root.QuickSwitchStateStorage = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function() {
  'use strict';

  const LEGACY_STATE_KEY = 'state';
  const MRU_STACK_KEY = 'mru_stack';
  const THUMBNAIL_KEY_PREFIX = 'thumb:';
  const STORAGE_FORMAT_VERSION = 2;
  const STACK_PERSIST_DEBOUNCE_MS = 120;
  const THUMBNAIL_PERSIST_DEBOUNCE_MS = 350;

  function isQuotaError(error) {
    const msg = String((error && error.message) || error || '').toLowerCase();
    return msg.includes('quota') || msg.includes('exceeded') || msg.includes('bytes');
  }

  function createSessionStateStorage(options) {
    const opts = options && typeof options === 'object' ? options : {};
    const getStorageArea = typeof opts.getStorageArea === 'function' ? opts.getStorageArea : () => null;
    const getRuntimeError = typeof opts.getRuntimeError === 'function' ? opts.getRuntimeError : () => null;
    const beforeHydrate = typeof opts.beforeHydrate === 'function' ? opts.beforeHydrate : null;
    const onStorageSnapshot = typeof opts.onStorageSnapshot === 'function' ? opts.onStorageSnapshot : null;
    const tracker = opts.tracker || null;

    let stateLoaded = false;
    let stateLoadPromise = null;
    let dirtyStackBeforeLoad = false;
    let dirtyThumbnailsBeforeLoad = false;
    let stackPersistTimer = null;
    let thumbPersistTimer = null;
    let legacyMigrationPending = false;
    let legacyMigrationWrite = null;
    const knownStoredThumbIds = new Set();
    const removedBeforeLoadTabIds = new Set();
    const removedThumbBeforeLoadTabIds = new Set();
    const activeWriteRemovedSets = new Set();
    const pendingRemoveThumbKeys = new Set();
    let pendingRemoveFlushScheduled = false;

    function storageGetAll(storageArea) {
      return new Promise((resolve) => {
        try {
          storageArea.get(null, (result) => {
            const error = getRuntimeError();
            if (error) {
              resolve({ ok: false, items: null, error });
              return;
            }
            resolve({
              ok: true,
              items: result && typeof result === 'object' ? result : {}
            });
          });
        } catch (error) {
          resolve({ ok: false, items: null, error });
        }
      });
    }

    function storageSet(storageArea, payload) {
      return new Promise((resolve) => {
        try {
          storageArea.set(payload, () => {
            const err = getRuntimeError();
            resolve({ ok: !err, error: err });
          });
        } catch (error) {
          resolve({ ok: false, error });
        }
      });
    }

    function storageRemove(storageArea, keys) {
      if (!keys || (Array.isArray(keys) && !keys.length) || typeof storageArea.remove !== 'function') {
        return Promise.resolve(true);
      }
      return new Promise((resolve) => {
        try {
          storageArea.remove(keys, () => {
            resolve(!getRuntimeError());
          });
        } catch (error) {
          resolve(false);
        }
      });
    }

    function parseHydrationSnapshot(rawItems) {
      if (!rawItems || typeof rawItems !== 'object') {
        return null;
      }
      const mruRecord = rawItems[MRU_STACK_KEY];
      const legacy = rawItems[LEGACY_STATE_KEY];
      const legacyThumbnails = legacy && Array.isArray(legacy.thumbnails) ? legacy.thumbnails : [];
      const thumbEntries = [];
      Object.keys(rawItems).forEach((key) => {
        if (key.startsWith(THUMBNAIL_KEY_PREFIX)) {
          const entry = rawItems[key];
          if (entry && typeof entry === 'object' && Number.isInteger(Number(entry.tabId))) {
            knownStoredThumbIds.add(Number(entry.tabId));
            thumbEntries.push(entry);
          }
        }
      });
      if (mruRecord && typeof mruRecord === 'object' && Array.isArray(mruRecord.stack)) {
        return {
          version: STORAGE_FORMAT_VERSION,
          savedAt: Number(mruRecord.savedAt) || Date.now(),
          stack: mruRecord.stack,
          thumbnails: legacyThumbnails.concat(thumbEntries)
        };
      }
      if (legacy && typeof legacy === 'object') {
        return { ...legacy, thumbnails: legacyThumbnails.concat(thumbEntries) };
      }
      if (thumbEntries.length > 0) {
        return {
          version: STORAGE_FORMAT_VERSION,
          savedAt: Date.now(),
          stack: [],
          thumbnails: thumbEntries
        };
      }
      return null;
    }

    function collectThumbState() {
      const exported = tracker.exportState();
      const thumbs = Array.isArray(exported.thumbnails) ? exported.thumbnails : [];
      const ids = new Set();
      thumbs.forEach((entry) => {
        if (entry && Number.isInteger(entry.tabId)) {
          ids.add(entry.tabId);
        }
      });
      return { thumbs, ids };
    }

    function supportsDirtyTracking() {
      return Boolean(
        tracker &&
        typeof tracker.getDirtyThumbnails === 'function' &&
        typeof tracker.hasLiveThumbnail === 'function' &&
        typeof tracker.markThumbnailsPersisted === 'function'
      );
    }

    async function writeWithThumbnailRemovalCheck(storageArea, batch, candidateIds) {
      if (pendingRemoveThumbKeys.size && candidateIds) {
        candidateIds.forEach((id) => {
          pendingRemoveThumbKeys.delete(THUMBNAIL_KEY_PREFIX + id);
        });
      }
      const removedDuringWrite = new Set();
      activeWriteRemovedSets.add(removedDuringWrite);
      let result;
      try {
        result = await storageSet(storageArea, batch);
      } finally {
        activeWriteRemovedSets.delete(removedDuringWrite);
      }
      if (result.ok) {
        const useLiveHelper = Boolean(tracker && typeof tracker.hasLiveThumbnail === 'function');
        const postWriteLive = useLiveHelper ? null : collectThumbState().ids;
        const cleanupKeys = [];
        candidateIds.forEach((id) => {
          const isLive = useLiveHelper ? tracker.hasLiveThumbnail(id) : postWriteLive.has(id);
          if (removedDuringWrite.has(id) || !isLive) {
            knownStoredThumbIds.delete(id);
            cleanupKeys.push(THUMBNAIL_KEY_PREFIX + id);
          } else {
            knownStoredThumbIds.add(id);
          }
        });
        if (cleanupKeys.length) {
          await storageRemove(storageArea, cleanupKeys);
        }
      }
      return result;
    }

    async function migrateLegacyState(storageArea) {
      if (typeof tracker.exportState !== 'function') {
        return false;
      }
      let thumbnailLimit = Infinity;
      while (true) {
        const { savedAt, stack, thumbnails } = tracker.exportState();
        const retained = thumbnails.length <= thumbnailLimit
          ? thumbnails
          : thumbnails.sort((a, b) => (b.updatedAt || b.capturedAt) - (a.updatedAt || a.capturedAt))
            .slice(0, thumbnailLimit);
        const batch = {
          // Reclaim the legacy bytes in the same write that stores the replacement.
          [LEGACY_STATE_KEY]: null,
          [MRU_STACK_KEY]: { version: STORAGE_FORMAT_VERSION, savedAt, stack }
        };
        const thumbnailIds = new Set();
        for (const entry of retained) {
          thumbnailIds.add(entry.tabId);
          batch[THUMBNAIL_KEY_PREFIX + entry.tabId] = entry;
        }
        const staleIds = [...knownStoredThumbIds].filter((id) => !thumbnailIds.has(id));
        const cleanupKeys = [LEGACY_STATE_KEY];
        for (const id of staleIds) {
          const key = THUMBNAIL_KEY_PREFIX + id;
          batch[key] = null;
          cleanupKeys.push(key);
        }
        const result = await writeWithThumbnailRemovalCheck(storageArea, batch, thumbnailIds);
        if (result.ok) {
          staleIds.forEach((id) => knownStoredThumbIds.delete(id));
          legacyMigrationPending = false;
          await storageRemove(storageArea, cleanupKeys);
          return true;
        }
        if (!isQuotaError(result.error) || !retained.length) {
          return false;
        }
        thumbnailLimit = Math.floor(retained.length / 2);
      }
    }

    async function persistLegacyMigration(storageArea) {
      while (legacyMigrationWrite) {
        await legacyMigrationWrite;
      }
      if (!legacyMigrationPending) {
        return null;
      }
      legacyMigrationWrite = migrateLegacyState(storageArea).finally(() => {
        legacyMigrationWrite = null;
      });
      return legacyMigrationWrite;
    }

    async function persistStackNow() {
      stackPersistTimer = null;
      if (!stateLoaded && stateLoadPromise) {
        const loaded = await stateLoadPromise;
        if (!loaded && !stateLoaded) {
          return false;
        }
      }
      const storageArea = getStorageArea();
      if (!storageArea || typeof storageArea.set !== 'function' || !tracker || typeof tracker.getStackSnapshot !== 'function') {
        return false;
      }
      if (legacyMigrationPending || legacyMigrationWrite) {
        const migrated = await persistLegacyMigration(storageArea);
        if (migrated !== null) {
          return migrated;
        }
      }
      const payload = {
        [MRU_STACK_KEY]: {
          version: STORAGE_FORMAT_VERSION,
          savedAt: Date.now(),
          stack: tracker.getStackSnapshot()
        }
      };
      let res = await storageSet(storageArea, payload);
      if (!res.ok && isQuotaError(res.error) && knownStoredThumbIds.size > 0) {
        const exported = typeof tracker.exportState === 'function' ? tracker.exportState() : { thumbnails: [] };
        const liveThumbs = Array.isArray(exported.thumbnails) ? exported.thumbnails : [];
        const liveThumbIds = new Set();
        liveThumbs.forEach((entry) => {
          if (entry && typeof entry.tabId === 'number') {
            liveThumbIds.add(entry.tabId);
          }
        });
        const orphanKeys = [];
        Array.from(knownStoredThumbIds).forEach((tabId) => {
          if (!liveThumbIds.has(tabId)) {
            knownStoredThumbIds.delete(tabId);
            orphanKeys.push(THUMBNAIL_KEY_PREFIX + tabId);
          }
        });
        if (orphanKeys.length) {
          await storageRemove(storageArea, orphanKeys);
          res = await storageSet(storageArea, payload);
        }
        if (!res.ok && isQuotaError(res.error) && liveThumbs.length > 0) {
          // Free space for the MRU retry by evicting the oldest live thumbnails.
          const sortedOldest = liveThumbs
            .slice()
            .sort((a, b) => (Number(a.updatedAt || a.capturedAt) || 0) - (Number(b.updatedAt || b.capturedAt) || 0));
          const evictCount = Math.max(1, Math.ceil(sortedOldest.length / 3));
          const evictKeys = [];
          sortedOldest.slice(0, evictCount).forEach((entry) => {
            if (entry && typeof entry.tabId === 'number') {
              if (typeof tracker.setThumbnail === 'function') {
                tracker.setThumbnail(entry.tabId, '', 0, {});
              }
              knownStoredThumbIds.delete(entry.tabId);
              evictKeys.push(THUMBNAIL_KEY_PREFIX + entry.tabId);
            }
          });
          if (evictKeys.length) {
            await storageRemove(storageArea, evictKeys);
            res = await storageSet(storageArea, payload);
          }
        }
      }
      return res.ok;
    }

    async function persistThumbnailsNow() {
      thumbPersistTimer = null;
      if (!stateLoaded && stateLoadPromise) {
        const loaded = await stateLoadPromise;
        if (!loaded && !stateLoaded) {
          return false;
        }
      }
      const storageArea = getStorageArea();
      const incremental = supportsDirtyTracking();
      if (!storageArea || typeof storageArea.set !== 'function' || !tracker || (!incremental && typeof tracker.exportState !== 'function')) {
        return false;
      }
      if (legacyMigrationPending || legacyMigrationWrite) {
        const migrated = await persistLegacyMigration(storageArea);
        if (migrated !== null) {
          return migrated;
        }
      }
      if (incremental) {
        const collectStaleKeys = () => {
          const keys = [];
          Array.from(knownStoredThumbIds).forEach((tabId) => {
            if (!tracker.hasLiveThumbnail(tabId)) {
              knownStoredThumbIds.delete(tabId);
              keys.push(THUMBNAIL_KEY_PREFIX + tabId);
            }
          });
          return keys;
        };
        let dirtyEntries = tracker.getDirtyThumbnails();
        for (let i = 0; i < 4; i += 1) {
          const staleKeys = collectStaleKeys();
          if (!staleKeys.length) {
            break;
          }
          await storageRemove(storageArea, staleKeys);
          dirtyEntries = tracker.getDirtyThumbnails();
        }

        const writeBatch = {};
        const writeIds = new Set();
        const writtenRevisions = new Map();
        dirtyEntries.forEach(({ tabId, revision, entry }) => {
          if (entry && Number.isInteger(tabId)) {
            writeBatch[THUMBNAIL_KEY_PREFIX + tabId] = entry;
            writeIds.add(tabId);
            writtenRevisions.set(tabId, revision);
          }
        });

        const writeKeys = Object.keys(writeBatch);
        if (!writeKeys.length) {
          return true;
        }

        let res = await writeWithThumbnailRemovalCheck(storageArea, writeBatch, writeIds);
        if (res.ok) {
          tracker.markThumbnailsPersisted(writtenRevisions);
          return true;
        }

        if (isQuotaError(res.error) && typeof tracker.exportState === 'function') {
          const liveThumbnails = collectThumbState().thumbs;
          if (liveThumbnails.length > 1) {
            // Evict oldest half of thumbnails and retry so fresh captures still persist.
            const sortedNewest = liveThumbnails
              .slice()
              .sort((a, b) => (Number(b.updatedAt || b.capturedAt) || 0) - (Number(a.updatedAt || a.capturedAt) || 0));
            const keepCount = Math.max(1, Math.floor(sortedNewest.length / 2));
            const dropEntries = sortedNewest.slice(keepCount);
            const dropKeys = [];
            dropEntries.forEach((entry) => {
              if (entry && typeof entry.tabId === 'number') {
                if (typeof tracker.setThumbnail === 'function') {
                  tracker.setThumbnail(entry.tabId, '', 0, {});
                }
                knownStoredThumbIds.delete(entry.tabId);
                dropKeys.push(THUMBNAIL_KEY_PREFIX + entry.tabId);
              }
            });
            if (dropKeys.length) {
              await storageRemove(storageArea, dropKeys);
            }
            const survivingDirty = tracker.getDirtyThumbnails();
            const retryBatch = {};
            const retryIds = new Set();
            const retryRevisions = new Map();
            survivingDirty.forEach(({ tabId, revision, entry }) => {
              if (entry && Number.isInteger(tabId)) {
                retryBatch[THUMBNAIL_KEY_PREFIX + tabId] = entry;
                retryIds.add(tabId);
                retryRevisions.set(tabId, revision);
              }
            });
            if (Object.keys(retryBatch).length) {
              res = await writeWithThumbnailRemovalCheck(storageArea, retryBatch, retryIds);
              if (res.ok) {
                tracker.markThumbnailsPersisted(retryRevisions);
              }
            }
          }
        }
        return res.ok;
      }
      const collectStaleKeys = (liveIds) => {
        const keys = [];
        Array.from(knownStoredThumbIds).forEach((tabId) => {
          if (!liveIds.has(tabId)) {
            knownStoredThumbIds.delete(tabId);
            keys.push(THUMBNAIL_KEY_PREFIX + tabId);
          }
        });
        return keys;
      };
      let snapshot = collectThumbState();
      for (let i = 0; i < 4; i += 1) {
        const staleKeys = collectStaleKeys(snapshot.ids);
        if (!staleKeys.length) {
          break;
        }
        await storageRemove(storageArea, staleKeys);
        snapshot = collectThumbState();
      }

      const liveThumbnails = snapshot.thumbs;
      const liveIds = snapshot.ids;
      const writeBatch = {};
      liveThumbnails.forEach((entry) => {
        if (entry && Number.isInteger(entry.tabId)) {
          writeBatch[THUMBNAIL_KEY_PREFIX + entry.tabId] = entry;
        }
      });

      const writeKeys = Object.keys(writeBatch);
      if (!writeKeys.length) {
        return true;
      }

      let res = await writeWithThumbnailRemovalCheck(storageArea, writeBatch, liveIds);
      if (res.ok) {
        return true;
      }

      if (isQuotaError(res.error) && liveThumbnails.length > 1) {
        // Evict oldest half of thumbnails and retry so fresh captures still persist.
        const sortedNewest = liveThumbnails
          .slice()
          .sort((a, b) => (Number(b.updatedAt || b.capturedAt) || 0) - (Number(a.updatedAt || a.capturedAt) || 0));
        const keepCount = Math.max(1, Math.floor(sortedNewest.length / 2));
        const keepEntries = sortedNewest.slice(0, keepCount);
        const dropEntries = sortedNewest.slice(keepCount);
        const dropKeys = [];
        dropEntries.forEach((entry) => {
          if (entry && typeof entry.tabId === 'number') {
            if (typeof tracker.setThumbnail === 'function') {
              tracker.setThumbnail(entry.tabId, '', 0, {});
            }
            knownStoredThumbIds.delete(entry.tabId);
            dropKeys.push(THUMBNAIL_KEY_PREFIX + entry.tabId);
          }
        });
        if (dropKeys.length) {
          await storageRemove(storageArea, dropKeys);
        }
        const postDropLive = collectThumbState().ids;
        const retryBatch = {};
        const retryIds = new Set();
        keepEntries.forEach((entry) => {
          if (entry && Number.isInteger(entry.tabId) && postDropLive.has(entry.tabId)) {
            retryBatch[THUMBNAIL_KEY_PREFIX + entry.tabId] = entry;
            retryIds.add(entry.tabId);
          }
        });
        if (Object.keys(retryBatch).length) {
          res = await writeWithThumbnailRemovalCheck(storageArea, retryBatch, retryIds);
        }
      }
      return res.ok;
    }

    function schedulePersistStack() {
      if (!tracker) {
        return;
      }
      if (!stateLoaded) {
        dirtyStackBeforeLoad = true;
        ensureLoaded().catch(() => {});
        return;
      }
      if (stackPersistTimer !== null) {
        clearTimeout(stackPersistTimer);
      }
      stackPersistTimer = setTimeout(() => {
        persistStackNow().catch(() => {});
      }, STACK_PERSIST_DEBOUNCE_MS);
    }

    function schedulePersistThumbnails() {
      if (!tracker) {
        return;
      }
      if (!stateLoaded) {
        dirtyThumbnailsBeforeLoad = true;
        ensureLoaded().catch(() => {});
        return;
      }
      if (thumbPersistTimer !== null) {
        clearTimeout(thumbPersistTimer);
      }
      thumbPersistTimer = setTimeout(() => {
        persistThumbnailsNow().catch(() => {});
      }, THUMBNAIL_PERSIST_DEBOUNCE_MS);
    }

    function schedulePersistAll() {
      schedulePersistStack();
      schedulePersistThumbnails();
    }

    function flushPendingThumbnailRemovals() {
      pendingRemoveFlushScheduled = false;
      if (!pendingRemoveThumbKeys.size) {
        return;
      }
      const keys = Array.from(pendingRemoveThumbKeys);
      pendingRemoveThumbKeys.clear();
      const storageArea = getStorageArea();
      if (storageArea && typeof storageArea.remove === 'function') {
        storageRemove(storageArea, keys).catch(() => {});
      }
    }

    function scheduleThumbnailRemovalFlush() {
      if (pendingRemoveFlushScheduled) {
        return;
      }
      pendingRemoveFlushScheduled = true;
      Promise.resolve().then(flushPendingThumbnailRemovals);
    }

    function removeTabThumbnailFromStorage(tabId) {
      if (typeof tabId !== 'number') {
        return;
      }
      activeWriteRemovedSets.forEach((set) => set.add(tabId));
      if (!stateLoaded) {
        removedThumbBeforeLoadTabIds.add(tabId);
        return;
      }
      if (!knownStoredThumbIds.delete(tabId)) {
        return;
      }
      pendingRemoveThumbKeys.add(THUMBNAIL_KEY_PREFIX + tabId);
      scheduleThumbnailRemovalFlush();
    }

    function onTabRemoved(tabId) {
      if (typeof tabId !== 'number') {
        return;
      }
      if (!stateLoaded) {
        removedBeforeLoadTabIds.add(tabId);
        dirtyStackBeforeLoad = true;
        ensureLoaded().catch(() => {});
        return;
      }
      removeTabThumbnailFromStorage(tabId);
    }

    function ensureLoaded() {
      if (!tracker || typeof tracker.hydrateState !== 'function') {
        stateLoaded = true;
        return Promise.resolve(false);
      }
      if (stateLoaded) {
        return Promise.resolve(true);
      }
      if (stateLoadPromise) {
        return stateLoadPromise;
      }
      const storageArea = getStorageArea();
      if (!storageArea || typeof storageArea.get !== 'function') {
        stateLoaded = true;
        return Promise.resolve(false);
      }
      let preHydrateReady = Promise.resolve(true);
      if (beforeHydrate) {
        try {
          preHydrateReady = Promise.resolve(beforeHydrate()).catch(() => false);
        } catch (error) {
          preHydrateReady = Promise.resolve(false);
        }
      }
      stateLoadPromise = Promise.all([preHydrateReady, storageGetAll(storageArea)])
        .then(([, readResult]) => {
          if (!readResult || !readResult.ok) {
            return false;
          }
          const rawItems = readResult.items;
          if (onStorageSnapshot) {
            try {
              onStorageSnapshot(rawItems, storageArea);
            } catch (error) {
              // Ignore snapshot observer errors so state hydration still completes.
            }
          }
          const snapshot = parseHydrationSnapshot(rawItems);
          const hadDirtyBeforeLoad = dirtyStackBeforeLoad || dirtyThumbnailsBeforeLoad;
          if (snapshot) {
            tracker.hydrateState(snapshot, {
              merge: hadDirtyBeforeLoad
            });
            const legacy = rawItems[LEGACY_STATE_KEY];
            legacyMigrationPending = Boolean(legacy && typeof legacy === 'object');
          }
          if (removedBeforeLoadTabIds.size > 0 || removedThumbBeforeLoadTabIds.size > 0) {
            const orphanThumbKeySet = new Set();
            if (removedBeforeLoadTabIds.size > 0) {
              removedBeforeLoadTabIds.forEach((removedId) => {
                if (typeof tracker.removeTab === 'function') {
                  tracker.removeTab(removedId);
                }
                knownStoredThumbIds.delete(removedId);
                const thumbKey = THUMBNAIL_KEY_PREFIX + removedId;
                if (rawItems && Object.prototype.hasOwnProperty.call(rawItems, thumbKey)) {
                  orphanThumbKeySet.add(thumbKey);
                }
              });
              removedBeforeLoadTabIds.clear();
              dirtyStackBeforeLoad = true;
            }
            if (removedThumbBeforeLoadTabIds.size > 0) {
              removedThumbBeforeLoadTabIds.forEach((removedThumbId) => {
                knownStoredThumbIds.delete(removedThumbId);
                const thumbKey = THUMBNAIL_KEY_PREFIX + removedThumbId;
                if (rawItems && Object.prototype.hasOwnProperty.call(rawItems, thumbKey)) {
                  orphanThumbKeySet.add(thumbKey);
                }
              });
              removedThumbBeforeLoadTabIds.clear();
            }
            if (orphanThumbKeySet.size > 0) {
              storageRemove(storageArea, Array.from(orphanThumbKeySet)).catch(() => {});
            }
          }
          stateLoaded = true;
          const needPersistStack = dirtyStackBeforeLoad || legacyMigrationPending;
          const needPersistThumbnails = dirtyThumbnailsBeforeLoad;
          dirtyStackBeforeLoad = false;
          dirtyThumbnailsBeforeLoad = false;
          if (needPersistStack) {
            schedulePersistStack();
          }
          if (needPersistThumbnails) {
            schedulePersistThumbnails();
          }
          return true;
        })
        .catch(() => false)
        .finally(() => {
          stateLoadPromise = null;
        });
      return stateLoadPromise;
    }

    return Object.freeze({
      MRU_STACK_KEY,
      THUMBNAIL_KEY_PREFIX,
      isLoaded: () => stateLoaded,
      ensureLoaded,
      persistStackNow,
      persistThumbnailsNow,
      schedulePersistStack,
      schedulePersistThumbnails,
      schedulePersistAll,
      removeTabThumbnailFromStorage,
      onTabRemoved
    });
  }

  return Object.freeze({
    MRU_STACK_KEY,
    THUMBNAIL_KEY_PREFIX,
    LEGACY_STATE_KEY,
    createSessionStateStorage
  });
});
