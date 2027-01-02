(function(root, factory) {
  let sharedShortcut = root && root.QuickSwitchShortcut ? root.QuickSwitchShortcut : null;
  if (!sharedShortcut && typeof require === 'function') {
    try {
      sharedShortcut = require('../shared/shortcut.js');
    } catch (error) {
      sharedShortcut = null;
    }
  }
  const api = factory(sharedShortcut);
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  root.LumnoRecentTabSwitcher = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function(sharedShortcut) {
  const DEFAULT_LIMIT = 5;
  const STACK_BUFFER_MULTIPLIER = 4;
  const DEFAULT_THUMBNAIL_LIMIT = 10;
  const DEFAULT_THUMBNAIL_TTL_MS = 1000 * 60 * 60 * 2;
  const STATE_VERSION = 1;

  function toPositiveInteger(value, fallback) {
    const parsed = Number.parseInt(value, 10);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
  }

  function getResolvedTabUrl(tab) {
    if (!tab || typeof tab !== 'object') {
      return '';
    }
    const directUrl = typeof tab.url === 'string' ? tab.url.trim() : '';
    if (directUrl) {
      return directUrl;
    }
    return typeof tab.pendingUrl === 'string' ? tab.pendingUrl.trim() : '';
  }

  function defaultShouldIncludeTab(tab) {
    if (!tab || typeof tab.id !== 'number' || typeof tab.windowId !== 'number' || tab.incognito === true) {
      return false;
    }
    const url = getResolvedTabUrl(tab);
    if (!url) {
      return false;
    }
    try {
      const parsed = new URL(url);
      return parsed.protocol === 'http:' || parsed.protocol === 'https:';
    } catch (error) {
      return false;
    }
  }

  const getShortcutCommitModifierEventKey = sharedShortcut && typeof sharedShortcut.getShortcutCommitModifierEventKey === 'function'
    ? sharedShortcut.getShortcutCommitModifierEventKey
    : function fallbackCommitModifier(shortcut) {
      const text = String(shortcut || '').trim();
      const parts = text.split('+').map((p) => p.trim().toLowerCase()).filter(Boolean);
      const mods = parts.slice(0, -1);
      if (mods.includes('alt') || mods.includes('option')) return 'Alt';
      if (mods.includes('ctrl') || mods.includes('control') || mods.includes('macctrl')) return 'Control';
      if (mods.includes('command') || mods.includes('cmd') || mods.includes('meta')) return 'Meta';
      if (mods.includes('shift')) return 'Shift';
      return '';
    };

  const getShortcutTriggerEventKey = sharedShortcut && typeof sharedShortcut.getShortcutTriggerEventKey === 'function'
    ? sharedShortcut.getShortcutTriggerEventKey
    : function fallbackTriggerKey(shortcut) {
      const parts = String(shortcut || '').trim().split('+').map((p) => p.trim()).filter(Boolean);
      const token = (parts[parts.length - 1] || '').toLowerCase();
      return token.length === 1 ? token : (parts[parts.length - 1] || '');
    };

  const getShortcutReleaseEventKeys = sharedShortcut && typeof sharedShortcut.getShortcutReleaseEventKeys === 'function'
    ? sharedShortcut.getShortcutReleaseEventKeys
    : function fallbackReleaseKeys(shortcut) {
      const key = getShortcutCommitModifierEventKey(shortcut);
      return key ? [key] : [];
    };

  function sanitizeText(value) {
    return String(value || '').replace(/\s+/g, ' ').trim();
  }

  function normalizeUrl(value) {
    return String(value || '').trim();
  }

  function normalizeThumbnailStatus(value, fallback) {
    const status = String(value || '').trim().toLowerCase();
    if (status === 'ok' ||
        status === 'pending' ||
        status === 'failed' ||
        status === 'restricted') {
      return status;
    }
    return fallback || 'missing';
  }

  function normalizeThumbnailEntry(tabId, raw, options) {
    const opts = options && typeof options === 'object' ? options : {};
    const now = Number.isFinite(Number(opts.now)) ? Number(opts.now) : Date.now();
    const ttlMs = Number.isFinite(Number(opts.ttlMs)) ? Math.max(0, Number(opts.ttlMs)) : DEFAULT_THUMBNAIL_TTL_MS;
    if (typeof tabId !== 'number' || !raw || typeof raw !== 'object') {
      return null;
    }
    const dataUrl = typeof raw.dataUrl === 'string' ? raw.dataUrl : '';
    const hasImage = dataUrl.startsWith('data:image/');
    const status = normalizeThumbnailStatus(raw.status, hasImage ? 'ok' : 'missing');
    if (status === 'missing' || (status === 'ok' && !hasImage)) {
      return null;
    }
    const capturedAt = Number(raw.capturedAt) || (hasImage ? now : 0);
    const updatedAt = Number(raw.updatedAt) || capturedAt || now;
    if (ttlMs > 0 && (now - updatedAt) > ttlMs) {
      return null;
    }
    return {
      tabId,
      url: normalizeUrl(raw.url),
      dataUrl: hasImage ? dataUrl : '',
      capturedAt,
      updatedAt,
      status,
      reason: sanitizeText(raw.reason)
    };
  }

  function normalizeTabSnapshot(tab, visitedAt, shouldIncludeTab) {
    if (!shouldIncludeTab(tab)) {
      return null;
    }
    const now = Number.isFinite(Number(visitedAt)) ? Number(visitedAt) : Date.now();
    return {
      id: tab.id,
      windowId: tab.windowId,
      url: getResolvedTabUrl(tab),
      title: sanitizeText(tab.title),
      favIconUrl: typeof tab.favIconUrl === 'string' ? tab.favIconUrl : '',
      lastAccessed: Number(tab.lastAccessed) || now,
      visitedAt: now
    };
  }

  function createRecentTabTracker(options) {
    const settings = options && typeof options === 'object' ? options : {};
    let limit = toPositiveInteger(settings.limit, DEFAULT_LIMIT);
    let stackLimit = Math.max(limit, limit * STACK_BUFFER_MULTIPLIER);
    let thumbnailLimit = toPositiveInteger(settings.thumbnailLimit, DEFAULT_THUMBNAIL_LIMIT);
    let thumbnailTtlMs = Math.max(0, Number(settings.thumbnailTtlMs) || DEFAULT_THUMBNAIL_TTL_MS);
    const shouldIncludeTab = typeof settings.shouldIncludeTab === 'function'
      ? settings.shouldIncludeTab
      : defaultShouldIncludeTab;
    const recentStack = [];
    const thumbnailByTabId = new Map();
    const dirtyThumbnailRevisions = new Map();
    let thumbnailRevisionCounter = 0;

    function markThumbnailDirty(tabId) {
      thumbnailRevisionCounter += 1;
      dirtyThumbnailRevisions.set(tabId, thumbnailRevisionCounter);
      return thumbnailRevisionCounter;
    }

    function trimStack() {
      if (recentStack.length > stackLimit) {
        recentStack.splice(stackLimit);
      }
    }

    function pruneThumbnails(now) {
      const referenceNow = Number.isFinite(Number(now)) ? Number(now) : Date.now();
      for (const [tabId, entry] of thumbnailByTabId) {
        const normalized = normalizeThumbnailEntry(tabId, entry, {
          now: referenceNow,
          ttlMs: thumbnailTtlMs
        });
        if (!normalized) {
          thumbnailByTabId.delete(tabId);
          dirtyThumbnailRevisions.delete(tabId);
        }
      }
      if (thumbnailByTabId.size <= thumbnailLimit) {
        return;
      }
      const sortedEntries = Array.from(thumbnailByTabId.entries())
        .sort((a, b) => {
          const timeA = Number(a[1] && (a[1].updatedAt || a[1].capturedAt)) || 0;
          const timeB = Number(b[1] && (b[1].updatedAt || b[1].capturedAt)) || 0;
          return timeB - timeA;
        });
      for (let index = thumbnailLimit; index < sortedEntries.length; index += 1) {
        const tabId = sortedEntries[index][0];
        thumbnailByTabId.delete(tabId);
        dirtyThumbnailRevisions.delete(tabId);
      }
    }

    function removeStackEntry(tabId) {
      if (typeof tabId !== 'number') {
        return false;
      }
      const before = recentStack.length;
      for (let index = recentStack.length - 1; index >= 0; index -= 1) {
        if (recentStack[index] && recentStack[index].id === tabId) {
          recentStack.splice(index, 1);
        }
      }
      return recentStack.length !== before;
    }

    function removeTab(tabId) {
      if (typeof tabId !== 'number') {
        return false;
      }
      const didRemoveStackEntry = removeStackEntry(tabId);
      const didRemoveThumbnail = thumbnailByTabId.delete(tabId);
      dirtyThumbnailRevisions.delete(tabId);
      return didRemoveStackEntry || didRemoveThumbnail;
    }

    function recordTab(tab, visitedAt) {
      const snapshot = normalizeTabSnapshot(tab, visitedAt, shouldIncludeTab);
      if (!snapshot) {
        if (tab && typeof tab.id === 'number') {
          removeTab(tab.id);
        }
        return null;
      }
      const existingIndex = recentStack.findIndex((item) => item && item.id === snapshot.id);
      const previous = existingIndex >= 0 ? recentStack[existingIndex] : null;
      // A tab being (re)loaded or navigated can report favIconUrl '' for a
      // while; keep the favicon already seen for the same URL.
      if (previous &&
          !normalizeUrl(snapshot.favIconUrl) &&
          normalizeUrl(previous.url) === normalizeUrl(snapshot.url)) {
        snapshot.favIconUrl = previous.favIconUrl;
      }
      removeStackEntry(snapshot.id);
      recentStack.unshift(snapshot);
      trimStack();
      return snapshot;
    }

    function updateTab(tab, visitedAt) {
      if (!tab || typeof tab.id !== 'number') {
        return null;
      }
      const existingIndex = recentStack.findIndex((item) => item && item.id === tab.id);
      if (existingIndex < 0) {
        return null;
      }
      const previous = recentStack[existingIndex];
      const snapshot = normalizeTabSnapshot(tab, visitedAt || previous.visitedAt, shouldIncludeTab);
      if (!snapshot) {
        removeTab(tab.id);
        return null;
      }
      const sameUrl = normalizeUrl(previous.url) === normalizeUrl(snapshot.url);
      if (!sameUrl) {
        thumbnailByTabId.delete(tab.id);
        dirtyThumbnailRevisions.delete(tab.id);
      }
      recentStack[existingIndex] = {
        ...previous,
        ...snapshot,
        // Chrome reports favIconUrl '' while a page loads; an empty value must
        // not wipe the favicon already recorded for the same URL.
        favIconUrl: snapshot.favIconUrl || (sameUrl ? previous.favIconUrl : ''),
        visitedAt: previous.visitedAt
      };
      return recentStack[existingIndex];
    }

    function isHigherPriorityColdFillCandidate(a, b) {
      if (a.lastAccessed !== b.lastAccessed) {
        return a.lastAccessed > b.lastAccessed;
      }
      return a.index < b.index;
    }

    function siftDownColdFillHeap(heap, startIndex) {
      const length = heap.length;
      let index = startIndex;
      while (true) {
        const left = (index << 1) + 1;
        const right = left + 1;
        let best = index;
        if (left < length && isHigherPriorityColdFillCandidate(heap[left], heap[best])) {
          best = left;
        }
        if (right < length && isHigherPriorityColdFillCandidate(heap[right], heap[best])) {
          best = right;
        }
        if (best === index) {
          break;
        }
        const tmp = heap[index];
        heap[index] = heap[best];
        heap[best] = tmp;
        index = best;
      }
    }

    function popMaxColdFillCandidate(heap) {
      if (heap.length === 0) {
        return null;
      }
      const top = heap[0];
      const last = heap.pop();
      if (heap.length > 0) {
        heap[0] = last;
        siftDownColdFillHeap(heap, 0);
      }
      return top;
    }

    function getRecentTabs(tabs, requestOptions) {
      const request = requestOptions && typeof requestOptions === 'object' ? requestOptions : {};
      const requestedLimit = toPositiveInteger(request.limit, limit);
      const tabList = Array.isArray(tabs) ? tabs : [];

      const results = [];
      const seenIds = new Set();

      if (recentStack.length > 0 && tabList.length > 0) {
        const tabById = new Map();
        for (let i = 0; i < tabList.length; i += 1) {
          const tab = tabList[i];
          if (tab && typeof tab.id === 'number') {
            tabById.set(tab.id, tab);
          }
        }

        for (let i = 0; i < recentStack.length && results.length < requestedLimit; i += 1) {
          const snapshot = recentStack[i];
          if (!snapshot || seenIds.has(snapshot.id)) {
            continue;
          }
          const liveTab = tabById.get(snapshot.id);
          if (!liveTab) {
            continue;
          }
          if (!shouldIncludeTab(liveTab)) {
            seenIds.add(snapshot.id);
            continue;
          }
          seenIds.add(snapshot.id);
          const resolvedUrl = getResolvedTabUrl(liveTab) || snapshot.url;
          const thumbnailState = getThumbnailState(snapshot.id, resolvedUrl);
          results.push({
            ...snapshot,
            ...liveTab,
            url: resolvedUrl,
            title: sanitizeText(liveTab.title) || snapshot.title,
            favIconUrl: liveTab.favIconUrl || snapshot.favIconUrl || '',
            _xSwitcherVisitedAt: snapshot.visitedAt,
            _xSwitcherThumbnail: thumbnailState.dataUrl,
            _xSwitcherThumbnailStatus: thumbnailState.status,
            _xSwitcherThumbnailReason: thumbnailState.reason
          });
        }
      }

      if (results.length < requestedLimit && tabList.length > 0) {
        const heap = [];
        for (let index = 0; index < tabList.length; index += 1) {
          const tab = tabList[index];
          if (tab && typeof tab.id === 'number' && !seenIds.has(tab.id)) {
            heap.push({
              tab,
              lastAccessed: Number(tab.lastAccessed) || 0,
              index
            });
          }
        }
        for (let i = (heap.length >> 1) - 1; i >= 0; i -= 1) {
          siftDownColdFillHeap(heap, i);
        }
        while (results.length < requestedLimit && heap.length > 0) {
          const candidate = popMaxColdFillCandidate(heap);
          const tab = candidate.tab;
          if (seenIds.has(tab.id)) {
            continue;
          }
          if (!shouldIncludeTab(tab)) {
            continue;
          }
          seenIds.add(tab.id);
          const resolvedUrl = getResolvedTabUrl(tab);
          const thumbnailState = getThumbnailState(tab.id, resolvedUrl);
          results.push({
            ...tab,
            url: resolvedUrl,
            title: sanitizeText(tab.title),
            favIconUrl: tab.favIconUrl || '',
            _xSwitcherVisitedAt: candidate.lastAccessed,
            _xSwitcherThumbnail: thumbnailState.dataUrl,
            _xSwitcherThumbnailStatus: thumbnailState.status,
            _xSwitcherThumbnailReason: thumbnailState.reason
          });
        }
      }

      return results;
    }

    function setThumbnail(tabId, dataUrl, capturedAt, metadata) {
      if (typeof tabId !== 'number') {
        return false;
      }
      const value = typeof dataUrl === 'string' ? dataUrl : '';
      if (!value || !value.startsWith('data:image/')) {
        thumbnailByTabId.delete(tabId);
        dirtyThumbnailRevisions.delete(tabId);
        return false;
      }
      const meta = metadata && typeof metadata === 'object' ? metadata : {};
      const entry = normalizeThumbnailEntry(tabId, {
        dataUrl: value,
        url: normalizeUrl(meta.url),
        capturedAt: Number(capturedAt) || Date.now(),
        updatedAt: Number(capturedAt) || Date.now(),
        status: 'ok',
        reason: ''
      }, {
        ttlMs: thumbnailTtlMs
      });
      if (!entry) {
        thumbnailByTabId.delete(tabId);
        dirtyThumbnailRevisions.delete(tabId);
        return false;
      }
      thumbnailByTabId.set(tabId, entry);
      markThumbnailDirty(tabId);
      pruneThumbnails(entry.capturedAt);
      return true;
    }

    function setThumbnailStatus(tabId, status, updatedAt, metadata) {
      if (typeof tabId !== 'number') {
        return false;
      }
      const normalizedStatus = normalizeThumbnailStatus(status, '');
      if (!normalizedStatus || normalizedStatus === 'missing' || normalizedStatus === 'ok') {
        return false;
      }
      const meta = metadata && typeof metadata === 'object' ? metadata : {};
      const url = normalizeUrl(meta.url);
      const existing = normalizeThumbnailEntry(tabId, thumbnailByTabId.get(tabId), {
        ttlMs: thumbnailTtlMs
      });
      const canKeepImage = existing &&
        existing.dataUrl &&
        (!url || !existing.url || existing.url === url);
      const entry = normalizeThumbnailEntry(tabId, {
        dataUrl: canKeepImage ? existing.dataUrl : '',
        url: url || (existing ? existing.url : ''),
        capturedAt: canKeepImage ? existing.capturedAt : 0,
        updatedAt: Number(updatedAt) || Date.now(),
        status: normalizedStatus,
        reason: sanitizeText(meta.reason)
      }, {
        ttlMs: thumbnailTtlMs
      });
      if (!entry) {
        thumbnailByTabId.delete(tabId);
        dirtyThumbnailRevisions.delete(tabId);
        return false;
      }
      thumbnailByTabId.set(tabId, entry);
      markThumbnailDirty(tabId);
      pruneThumbnails(entry.updatedAt);
      return true;
    }

    function getThumbnailState(tabId, expectedUrl) {
      const entry = thumbnailByTabId.get(tabId);
      const normalized = normalizeThumbnailEntry(tabId, entry, {
        ttlMs: thumbnailTtlMs
      });
      if (!normalized) {
        thumbnailByTabId.delete(tabId);
        dirtyThumbnailRevisions.delete(tabId);
        return {
          status: 'missing',
          reason: '',
          dataUrl: '',
          capturedAt: 0,
          updatedAt: 0
        };
      }
      const url = normalizeUrl(expectedUrl);
      if (url && normalized.url && normalized.url !== url) {
        return {
          status: 'stale',
          reason: 'url-mismatch',
          dataUrl: '',
          capturedAt: normalized.capturedAt || 0,
          updatedAt: normalized.updatedAt || normalized.capturedAt || 0
        };
      }
      return {
        status: normalized.status || (normalized.dataUrl ? 'ok' : 'missing'),
        reason: normalized.reason || '',
        dataUrl: normalized.dataUrl || '',
        capturedAt: normalized.capturedAt || 0,
        updatedAt: normalized.updatedAt || normalized.capturedAt || 0
      };
    }

    function getThumbnail(tabId, expectedUrl) {
      return getThumbnailState(tabId, expectedUrl).dataUrl || '';
    }

    function getStackSnapshot() {
      return recentStack.map((item) => ({ ...item }));
    }

    function mergeThumbnailEntries(tabId, baseEntry, overlayEntry, now) {
      const base = normalizeThumbnailEntry(tabId, baseEntry, {
        now,
        ttlMs: thumbnailTtlMs
      });
      const overlay = normalizeThumbnailEntry(tabId, overlayEntry, {
        now,
        ttlMs: thumbnailTtlMs
      });
      if (!base) {
        return overlay;
      }
      if (!overlay) {
        return base;
      }
      const sameTarget = !base.url || !overlay.url || base.url === overlay.url;
      if (!sameTarget || overlay.dataUrl) {
        return overlay;
      }
      if (!base.dataUrl) {
        return overlay;
      }
      return normalizeThumbnailEntry(tabId, {
        ...overlay,
        url: overlay.url || base.url,
        dataUrl: base.dataUrl,
        capturedAt: base.capturedAt,
        updatedAt: Math.max(Number(base.updatedAt) || 0, Number(overlay.updatedAt) || 0)
      }, {
        now,
        ttlMs: thumbnailTtlMs
      });
    }

    function getDirtyThumbnails(optionsArg) {
      const opts = optionsArg && typeof optionsArg === 'object' ? optionsArg : {};
      const now = Number.isFinite(Number(opts.now)) ? Number(opts.now) : Date.now();
      pruneThumbnails(now);
      const dirty = [];
      for (const [tabId, revision] of dirtyThumbnailRevisions) {
        const entry = thumbnailByTabId.get(tabId);
        if (!entry) {
          dirtyThumbnailRevisions.delete(tabId);
          continue;
        }
        dirty.push({
          tabId,
          revision,
          entry: { ...entry }
        });
      }
      return dirty;
    }

    function hasLiveThumbnail(tabId) {
      return typeof tabId === 'number' && thumbnailByTabId.has(tabId);
    }

    function markThumbnailsPersisted(revisions) {
      if (!revisions) {
        return;
      }
      const entries = revisions instanceof Map
        ? revisions.entries()
        : (Array.isArray(revisions) ? revisions : []);
      for (const item of entries) {
        const tabId = Array.isArray(item) ? item[0] : (item && item.tabId);
        const revision = Array.isArray(item) ? item[1] : (item && item.revision);
        if (typeof tabId === 'number' && dirtyThumbnailRevisions.get(tabId) === revision) {
          dirtyThumbnailRevisions.delete(tabId);
        }
      }
    }

    function exportState(optionsArg) {
      const opts = optionsArg && typeof optionsArg === 'object' ? optionsArg : {};
      const now = Number.isFinite(Number(opts.now)) ? Number(opts.now) : Date.now();
      pruneThumbnails(now);
      return {
        version: STATE_VERSION,
        savedAt: now,
        stack: getStackSnapshot(),
        thumbnails: Array.from(thumbnailByTabId.values()).map((entry) => ({ ...entry }))
      };
    }

    function reconfigure(optionsArg) {
      const opts = optionsArg && typeof optionsArg === 'object' ? optionsArg : {};
      const nextCardLimit = toPositiveInteger(opts.limit, limit);
      const nextStackLimit = Math.max(nextCardLimit, nextCardLimit * STACK_BUFFER_MULTIPLIER);
      const nextLimit = toPositiveInteger(opts.thumbnailLimit, thumbnailLimit);
      const nextTtlMs = Math.max(0, Number(opts.thumbnailTtlMs) || thumbnailTtlMs);
      const stackChanged = nextCardLimit !== limit || nextStackLimit !== stackLimit;
      const thumbChanged = nextLimit !== thumbnailLimit || nextTtlMs !== thumbnailTtlMs;
      limit = nextCardLimit;
      stackLimit = nextStackLimit;
      thumbnailLimit = nextLimit;
      thumbnailTtlMs = nextTtlMs;
      if (stackChanged) {
        trimStack();
      }
      if (thumbChanged) {
        pruneThumbnails(Date.now());
      }
      return stackChanged || thumbChanged;
    }

    function hydrateState(state, optionsArg) {
      const opts = optionsArg && typeof optionsArg === 'object' ? optionsArg : {};
      const now = Number.isFinite(Number(opts.now)) ? Number(opts.now) : Date.now();
      const shouldMerge = opts.merge === true;
      if (!state || typeof state !== 'object') {
        return false;
      }
      const pendingStack = shouldMerge ? getStackSnapshot() : [];
      const pendingThumbnails = shouldMerge
        ? Array.from(thumbnailByTabId.entries()).map(([tabId, entry]) => [tabId, { ...entry }])
        : [];
      recentStack.splice(0, recentStack.length);
      thumbnailByTabId.clear();
      dirtyThumbnailRevisions.clear();
      const stack = Array.isArray(state.stack) ? state.stack : [];
      const stackItems = shouldMerge ? pendingStack.concat(stack) : stack;
      stackItems.forEach((item) => {
        const snapshot = normalizeTabSnapshot(item, item && item.visitedAt, shouldIncludeTab);
        if (!snapshot) {
          return;
        }
        if (recentStack.some((existing) => existing && existing.id === snapshot.id)) {
          return;
        }
        recentStack.push(snapshot);
      });
      trimStack();
      const thumbnails = Array.isArray(state.thumbnails) ? state.thumbnails : [];
      thumbnails.forEach((item) => {
        const tabId = Number(item && item.tabId);
        if (!Number.isInteger(tabId)) {
          return;
        }
        const entry = normalizeThumbnailEntry(tabId, item, {
          now,
          ttlMs: thumbnailTtlMs
        });
        if (entry) {
          thumbnailByTabId.set(tabId, entry);
        }
      });
      pendingThumbnails.forEach(([tabId, item]) => {
        const entry = mergeThumbnailEntries(tabId, thumbnailByTabId.get(tabId), item, now);
        if (entry) {
          thumbnailByTabId.set(tabId, entry);
          markThumbnailDirty(tabId);
        }
      });
      pruneThumbnails(now);
      return true;
    }

    return Object.freeze({
      recordTab,
      updateTab,
      removeTab,
      getRecentTabs,
      setThumbnail,
      setThumbnailStatus,
      getThumbnailState,
      getThumbnail,
      getDirtyThumbnails,
      hasLiveThumbnail,
      markThumbnailsPersisted,
      getStackSnapshot,
      exportState,
      hydrateState,
      reconfigure
    });
  }

  function callChromeCallback(fn) {
    return new Promise((resolve) => {
      try {
        fn((value) => resolve(value || null));
      } catch (error) {
        resolve(null);
      }
    });
  }

  function getRuntimeError(chromeApi) {
    return chromeApi && chromeApi.runtime && chromeApi.runtime.lastError
      ? chromeApi.runtime.lastError
      : null;
  }

  async function focusWindowAndActivateTab(chromeApi, request) {
    const api = chromeApi || {};
    const tabId = request && typeof request.tabId === 'number' ? request.tabId : null;
    const windowId = request && typeof request.windowId === 'number' ? request.windowId : null;
    const skipWindowFocus = Boolean(request && request.skipWindowFocus);
    const includeTab = Boolean(request && request.includeTab);
    if (typeof tabId !== 'number' || !api.tabs || typeof api.tabs.update !== 'function') {
      return { ok: false, reason: 'invalid-tab' };
    }

    if (!skipWindowFocus && typeof windowId === 'number' && api.windows && typeof api.windows.update === 'function') {
      await callChromeCallback((done) => {
        api.windows.update(windowId, { focused: true }, done);
      });
    }

    const tab = await callChromeCallback((done) => {
      api.tabs.update(tabId, { active: true }, done);
    });
    const error = getRuntimeError(api);
    if (error) {
      return {
        ok: false,
        tabId,
        windowId,
        reason: error.message || 'tab-update-failed'
      };
    }

    const result = {
      ok: Boolean(tab),
      tabId,
      windowId: typeof windowId === 'number'
        ? windowId
        : (tab && typeof tab.windowId === 'number' ? tab.windowId : null)
    };
    if (includeTab && tab) {
      result.tab = tab;
    }
    return result;
  }

  return Object.freeze({
    DEFAULT_LIMIT,
    createRecentTabTracker,
    defaultShouldIncludeTab,
    getShortcutCommitModifierEventKey,
    getShortcutTriggerEventKey,
    getShortcutReleaseEventKeys,
    focusWindowAndActivateTab
  });
});
