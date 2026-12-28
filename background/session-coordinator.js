(function(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  root.QuickSwitchSessionCoordinator = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function() {
  'use strict';

  const DEFAULT_OPENING_GUARD_MS = 2000;
  const DEFERRED_CLOSE_KEY_PREFIX = 'switcher:deferred-close:';

  function createSessionCoordinator(options) {
    const opts = options && typeof options === 'object' ? options : {};
    const openingGuardMs = Number(opts.openingGuardMs) > 0
      ? Number(opts.openingGuardMs)
      : DEFAULT_OPENING_GUARD_MS;

    const openingByWindowKey = new Map();
    const hostTabIdByWindowId = new Map();
    const recentlySettledWindowIds = new Set();
    const armedTabIdsByWindowId = new Map();
    const deferredCloseOperationsByTabId = new Map();
    const activeDeferredCloseTabIds = new Set();
    let deferredCloseIndexHydrated = false;
    let deferredCloseHydrationPromise = null;
    const borrowedOriginByHostTabId = new Map();

    function getOpeningWindowKey(tab) {
      if (tab && typeof tab.windowId === 'number') {
        return `window:${tab.windowId}`;
      }
      if (tab && typeof tab.id === 'number') {
        return `tab:${tab.id}`;
      }
      return '';
    }

    function finishOpening(opening) {
      if (!opening || !opening.key) {
        return;
      }
      const current = openingByWindowKey.get(opening.key);
      if (current !== opening) {
        return;
      }
      if (opening.timer) {
        clearTimeout(opening.timer);
        opening.timer = null;
      }
      openingByWindowKey.delete(opening.key);
    }

    function beginOpening(tab, source) {
      const key = getOpeningWindowKey(tab);
      if (!key) {
        return null;
      }
      const now = Date.now();
      const existing = openingByWindowKey.get(key);
      if (existing) {
        if (existing.expiresAt > now) {
          existing.pendingAdvanceCount = (existing.pendingAdvanceCount || 0) + 1;
          return null;
        }
        finishOpening(existing);
      }
      const opening = {
        key,
        tabId: tab && typeof tab.id === 'number' ? tab.id : null,
        windowId: tab && typeof tab.windowId === 'number' ? tab.windowId : null,
        incognito: Boolean(tab && tab.incognito),
        source: source || '',
        startedAt: now,
        expiresAt: now + openingGuardMs,
        pendingAdvanceCount: 0,
        pendingCommitOnReady: false,
        timer: null
      };
      opening.timer = setTimeout(() => {
        finishOpening(opening);
      }, openingGuardMs);
      openingByWindowKey.set(key, opening);
      return opening;
    }

    function findActiveOpeningForWindowOrPopup(windowId, isPopupWindow, isIncognito) {
      const direct = openingByWindowKey.get(`window:${windowId}`);
      if (direct && direct.expiresAt > Date.now()) {
        if (typeof isIncognito !== 'boolean' || Boolean(direct.incognito) === isIncognito) {
          return direct;
        }
      }
      if (isPopupWindow) {
        const now = Date.now();
        for (const candidate of openingByWindowKey.values()) {
          if (candidate && candidate.expiresAt > now) {
            if (typeof isIncognito === 'boolean' && Boolean(candidate.incognito) !== isIncognito) {
              continue;
            }
            return candidate;
          }
        }
      }
      return null;
    }

    function createOpeningFinisher(opening) {
      let didFinish = false;
      return function finishOpeningOnce() {
        if (didFinish) {
          return;
        }
        didFinish = true;
        finishOpening(opening);
      };
    }

    function hasActiveOpeningForTab(tab) {
      const key = getOpeningWindowKey(tab);
      if (!key) {
        return false;
      }
      const opening = openingByWindowKey.get(key);
      return Boolean(opening && opening.expiresAt > Date.now());
    }

    function hasActiveOpening() {
      const now = Date.now();
      for (const opening of openingByWindowKey.values()) {
        if (opening && opening.expiresAt > now) {
          return true;
        }
      }
      return false;
    }

    function hasOpenHostOrActiveOpening() {
      return hostTabIdByWindowId.size > 0 || hasActiveOpening();
    }

    function isOpeningForCapture(tab) {
      return hasActiveOpeningForTab(tab);
    }

    function recordOpenHost(originWindowId, hostTab) {
      const hostTabId = hostTab && typeof hostTab.id === 'number' ? hostTab.id : null;
      if (typeof hostTabId !== 'number') {
        return;
      }
      if (typeof originWindowId === 'number') {
        hostTabIdByWindowId.set(originWindowId, hostTabId);
        recentlySettledWindowIds.delete(originWindowId);
      }
      if (hostTab && typeof hostTab.windowId === 'number') {
        hostTabIdByWindowId.set(hostTab.windowId, hostTabId);
        recentlySettledWindowIds.delete(hostTab.windowId);
      }
    }

    function recordWindowSettled(windowIds) {
      (Array.isArray(windowIds) ? windowIds : [windowIds]).forEach((winId) => {
        if (typeof winId === 'number') {
          recentlySettledWindowIds.add(winId);
        }
      });
    }

    function hasRecentlySettledWindow(windowId) {
      return typeof windowId === 'number' && recentlySettledWindowIds.has(windowId);
    }

    function clearHostForTabId(tabId) {
      const affectedWindowIds = [];
      Array.from(hostTabIdByWindowId.entries()).forEach(([winId, mappedTabId]) => {
        if (mappedTabId === tabId) {
          hostTabIdByWindowId.delete(winId);
          affectedWindowIds.push(winId);
        }
      });
      return affectedWindowIds;
    }

    function clearHostForWindow(windowId) {
      if (typeof windowId !== 'number') {
        return [];
      }
      const hostTabId = hostTabIdByWindowId.get(windowId);
      hostTabIdByWindowId.delete(windowId);
      if (typeof hostTabId === 'number') {
        return [windowId, ...clearHostForTabId(hostTabId)];
      }
      return [windowId];
    }

    function clearAllHosts() {
      hostTabIdByWindowId.clear();
    }

    function recordArmedTabs(windowIds, tabs) {
      const tabIds = (Array.isArray(tabs) ? tabs : [])
        .map((t) => (t && typeof t.id === 'number' ? t.id : null))
        .filter((id) => typeof id === 'number');
      if (!tabIds.length) {
        return;
      }
      (Array.isArray(windowIds) ? windowIds : [windowIds]).forEach((winId) => {
        if (typeof winId !== 'number') {
          return;
        }
        const set = armedTabIdsByWindowId.get(winId) || new Set();
        tabIds.forEach((id) => set.add(id));
        armedTabIdsByWindowId.set(winId, set);
      });
    }

    function consumeArmedTabIdsForWindows(windowIds) {
      const collected = new Set();
      (Array.isArray(windowIds) ? windowIds : [windowIds]).forEach((winId) => {
        if (typeof winId !== 'number') {
          return;
        }
        const set = armedTabIdsByWindowId.get(winId);
        if (set) {
          set.forEach((id) => collected.add(id));
          armedTabIdsByWindowId.delete(winId);
        }
      });
      // Remove consumed IDs from any linked window sets as well.
      if (collected.size > 0) {
        armedTabIdsByWindowId.forEach((set, winId) => {
          collected.forEach((id) => set.delete(id));
          if (set.size === 0) {
            armedTabIdsByWindowId.delete(winId);
          }
        });
      }
      return Array.from(collected);
    }

    function queueDeferredCloseOperation(tabId, operation, revoke = false) {
      const storage = opts.getSessionStorage();
      if (!storage) {
        return Promise.resolve(null);
      }
      const key = DEFERRED_CLOSE_KEY_PREFIX + tabId;
      const state = deferredCloseOperationsByTabId.get(tabId) || { pending: Promise.resolve(), revision: 0 };
      if (revoke) {
        // Invalidate an in-flight read or write before the queued deletion runs.
        state.revision += 1;
      }
      const revision = state.revision;
      const callStorage = (method, value) => new Promise((resolve, reject) => {
        storage[method](value, (result) => {
          const error = opts.getRuntimeError();
          if (error) {
            reject(error);
          } else {
            resolve(result);
          }
        });
      });
      const pending = state.pending.then(() => operation(
        key,
        callStorage,
        () => revision === state.revision,
        () => state.pending === pending
      ))
        .catch(() => null);
      state.pending = pending;
      deferredCloseOperationsByTabId.set(tabId, state);
      pending.then(() => {
        if (state.pending === pending) {
          deferredCloseOperationsByTabId.delete(tabId);
        }
      });
      return pending;
    }

    function hydrateDeferredCloseIndex(rawItems) {
      if (deferredCloseIndexHydrated) {
        return true;
      }
      if (!rawItems || typeof rawItems !== 'object') {
        return false;
      }
      Object.keys(rawItems).forEach((key) => {
        if (!key.startsWith(DEFERRED_CLOSE_KEY_PREFIX)) {
          return;
        }
        const suffix = key.slice(DEFERRED_CLOSE_KEY_PREFIX.length);
        const tabId = Number(suffix);
        if (!suffix || !Number.isInteger(tabId) || String(tabId) !== suffix) {
          return;
        }
        const value = rawItems[key];
        if (value !== null && value !== undefined) {
          activeDeferredCloseTabIds.add(tabId);
        }
      });
      deferredCloseIndexHydrated = true;
      return true;
    }

    function ensureDeferredCloseIndexHydrated() {
      if (deferredCloseIndexHydrated) {
        return Promise.resolve(true);
      }
      if (deferredCloseHydrationPromise) {
        return deferredCloseHydrationPromise;
      }
      const storage = opts.getSessionStorage();
      if (!storage || typeof storage.get !== 'function') {
        return Promise.resolve(false);
      }
      deferredCloseHydrationPromise = new Promise((resolve) => {
        try {
          storage.get(null, (result) => {
            const error = opts.getRuntimeError();
            if (error) {
              resolve(false);
              return;
            }
            resolve(hydrateDeferredCloseIndex(result && typeof result === 'object' ? result : {}));
          });
        } catch (error) {
          resolve(false);
        }
      }).finally(() => {
        deferredCloseHydrationPromise = null;
      });
      return deferredCloseHydrationPromise;
    }

    function isDeferredCloseHost(sender) {
      return sender && sender.tab && typeof sender.tab.id === 'number' &&
        sender.frameId === 0 && typeof sender.documentId === 'string' &&
        (!sender.documentLifecycle || sender.documentLifecycle === 'active');
    }

    function matchesDeferredClose(sender, record, deferredCloseId) {
      return record && record.id === deferredCloseId && record.documentId === sender.documentId &&
        record.incognito === Boolean(sender.tab.incognito);
    }

    function markDeferredHostClose(sender, fallbackTargetTabId) {
      if (!isDeferredCloseHost(sender)) {
        return Promise.resolve(null);
      }
      const tabId = sender.tab.id;
      if (opts.getSessionStorage()) {
        activeDeferredCloseTabIds.add(tabId);
      }
      const record = {
        id: crypto.randomUUID(),
        documentId: sender.documentId,
        incognito: Boolean(sender.tab.incognito),
        fallbackTargetTabId: typeof fallbackTargetTabId === 'number' ? fallbackTargetTabId : null
      };
      return queueDeferredCloseOperation(tabId, async (key, callStorage, isCurrent) => {
        if (!await opts.isCurrentHost(sender.tab) || !isCurrent()) {
          return null;
        }
        await callStorage('set', { [key]: record });
        return isCurrent() ? record.id : null;
      });
    }

    async function consumeDeferredHostClose(sender, deferredCloseId, beforeRemove) {
      if (!isDeferredCloseHost(sender) || typeof deferredCloseId !== 'string') {
        return false;
      }
      const tabId = sender.tab.id;
      if (beforeRemove) {
        const record = await queueDeferredCloseOperation(tabId, async (key, callStorage, isCurrent) => {
          const stored = (await callStorage('get', key))[key];
          return isCurrent() && matchesDeferredClose(sender, stored, deferredCloseId) ? stored : null;
        });
        if (!record) {
          return false;
        }
        await beforeRemove(record);
      }
      return queueDeferredCloseOperation(tabId, async (key, callStorage, isCurrent, isLatest) => {
        const record = (await callStorage('get', key))[key];
        if (!matchesDeferredClose(sender, record, deferredCloseId) ||
            !await opts.isCurrentHost(sender.tab) || !isCurrent()) {
          return false;
        }
        await callStorage('remove', key);
        if (isLatest()) {
          activeDeferredCloseTabIds.delete(tabId);
        }
        return isCurrent();
      });
    }

    function clearDeferredHostClose(tabId) {
      if (deferredCloseIndexHydrated &&
          !activeDeferredCloseTabIds.has(tabId) &&
          !deferredCloseOperationsByTabId.has(tabId)) {
        return Promise.resolve(null);
      }
      return queueDeferredCloseOperation(tabId, async (key, callStorage, _isCurrent, isLatest) => {
        if (!activeDeferredCloseTabIds.has(tabId)) {
          const hydrated = deferredCloseIndexHydrated || await ensureDeferredCloseIndexHydrated();
          if (hydrated && !activeDeferredCloseTabIds.has(tabId)) {
            return null;
          }
        }
        try {
          await callStorage('remove', key);
        } catch (error) {
          await callStorage('set', { [key]: null });
        }
        if (isLatest()) {
          activeDeferredCloseTabIds.delete(tabId);
        }
        return null;
      }, true);
    }

    function recordBorrowedOrigin(hostTabId, origin) {
      if (typeof hostTabId !== 'number' || !origin || typeof origin.tabId !== 'number') {
        return;
      }
      borrowedOriginByHostTabId.set(hostTabId, {
        tabId: origin.tabId,
        windowId: typeof origin.windowId === 'number' ? origin.windowId : null
      });
    }

    function consumeBorrowedOrigin(hostTabId) {
      if (typeof hostTabId !== 'number') {
        return null;
      }
      const origin = borrowedOriginByHostTabId.get(hostTabId) || null;
      borrowedOriginByHostTabId.delete(hostTabId);
      return origin;
    }

    function onTabRemoved(tabId) {
      clearHostForTabId(tabId);
      clearDeferredHostClose(tabId);
      borrowedOriginByHostTabId.delete(tabId);
      Array.from(borrowedOriginByHostTabId.entries()).forEach(([hostId, origin]) => {
        if (origin && origin.tabId === tabId) {
          borrowedOriginByHostTabId.delete(hostId);
        }
      });
      armedTabIdsByWindowId.forEach((set, winId) => {
        set.delete(tabId);
        if (set.size === 0) {
          armedTabIdsByWindowId.delete(winId);
        }
      });
    }

    function onWindowRemoved(windowId) {
      hostTabIdByWindowId.delete(windowId);
      recentlySettledWindowIds.delete(windowId);
      armedTabIdsByWindowId.delete(windowId);
      const opening = openingByWindowKey.get(`window:${windowId}`);
      if (opening) {
        finishOpening(opening);
      }
    }

    return Object.freeze({
      openingByWindowKey,
      hostTabIdByWindowId,
      recentlySettledWindowIds,
      armedTabIdsByWindowId,
      activeDeferredCloseTabIds,
      borrowedOriginByHostTabId,
      getOpeningWindowKey,
      beginOpening,
      finishOpening,
      findActiveOpeningForWindowOrPopup,
      createOpeningFinisher,
      hasActiveOpening,
      hasActiveOpeningForTab,
      hasOpenHostOrActiveOpening,
      isOpeningForCapture,
      recordOpenHost,
      recordWindowSettled,
      hasRecentlySettledWindow,
      clearHostForTabId,
      clearHostForWindow,
      clearAllHosts,
      recordArmedTabs,
      consumeArmedTabIdsForWindows,
      hydrateDeferredCloseIndex,
      isDeferredCloseIndexHydrated: () => deferredCloseIndexHydrated,
      markDeferredHostClose,
      consumeDeferredHostClose,
      clearDeferredHostClose,
      recordBorrowedOrigin,
      consumeBorrowedOrigin,
      onTabRemoved,
      onWindowRemoved
    });
  }

  return Object.freeze({
    createSessionCoordinator
  });
});
