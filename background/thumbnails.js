(function(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  root.QuickSwitchThumbnails = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function() {
  const CAPTURE_DELAY_MS = 220;
  const PRIORITY_CAPTURE_DELAY_MS = 90;
  const CAPTURE_HIDE_PAINT_WAIT_MS = 48;
  const CAPTURE_MIN_INTERVAL_MS = 650;
  const CAPTURE_PAGE_RESPONSE_TIMEOUT_MS = 400;
  const CAPTURE_JPEG_QUALITY = 42;
  const CAPTURE_REASON_COMMAND_IMMEDIATE = 'command-immediate';
  const THUMBNAIL_TARGET_WIDTH = 320;
  const THUMBNAIL_TARGET_HEIGHT = 180;
  // Guard against storing uncompressed multi-hundred-KB raw screenshots if
  // OffscreenCanvas conversion fails on high-DPI displays.
  const MAX_RAW_FALLBACK_DATA_URL_LENGTH = 180000;

  function waitForCapturePageResponse(promise, fallback, onLateResponse) {
    return new Promise(resolve => {
      let settled = false;
      const finish = value => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(value);
      };
      const timer = setTimeout(() => finish(fallback), CAPTURE_PAGE_RESPONSE_TIMEOUT_MS);
      Promise.resolve(promise).then(value => {
        if (settled) {
          if (onLateResponse) Promise.resolve().then(() => onLateResponse(value)).catch(() => {});
          return;
        }
        finish(value);
      }, () => finish(fallback));
    });
  }

  function arrayBufferToBase64(buffer) {
    let binary = '';
    const bytes = new Uint8Array(buffer);
    const chunkSize = 0x8000;
    for (let i = 0; i < bytes.length; i += chunkSize) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize));
    }
    return btoa(binary);
  }

  function safeFallbackDataUrl(source) {
    return source.length <= MAX_RAW_FALLBACK_DATA_URL_LENGTH ? source : '';
  }

  async function prepareSwitcherThumbnailDataUrl(dataUrl) {
    const source = typeof dataUrl === 'string' ? dataUrl : '';
    if (!source.startsWith('data:image/')) {
      return '';
    }
    if (typeof OffscreenCanvas !== 'function' ||
        typeof createImageBitmap !== 'function' ||
        typeof fetch !== 'function') {
      return safeFallbackDataUrl(source);
    }
    try {
      const response = await fetch(source);
      const blob = response && typeof response.blob === 'function' ? await response.blob() : null;
      if (!blob) {
        return safeFallbackDataUrl(source);
      }
      const bitmap = await createImageBitmap(blob);
      const sourceWidth = Math.max(1, bitmap.width || 1);
      const sourceHeight = Math.max(1, bitmap.height || 1);
      const targetRatio = THUMBNAIL_TARGET_WIDTH / THUMBNAIL_TARGET_HEIGHT;
      const sourceRatio = sourceWidth / sourceHeight;
      let cropX = 0;
      let cropY = 0;
      let cropWidth = sourceWidth;
      let cropHeight = sourceHeight;
      if (sourceRatio > targetRatio) {
        cropWidth = Math.max(1, Math.round(sourceHeight * targetRatio));
        cropX = Math.max(0, Math.round((sourceWidth - cropWidth) / 2));
      } else if (sourceRatio < targetRatio) {
        cropHeight = Math.max(1, Math.round(sourceWidth / targetRatio));
      }
      const canvas = new OffscreenCanvas(THUMBNAIL_TARGET_WIDTH, THUMBNAIL_TARGET_HEIGHT);
      const context = canvas.getContext('2d');
      if (!context) {
        if (typeof bitmap.close === 'function') {
          bitmap.close();
        }
        return safeFallbackDataUrl(source);
      }
      context.imageSmoothingEnabled = true;
      context.imageSmoothingQuality = 'high';
      context.drawImage(
        bitmap,
        cropX,
        cropY,
        cropWidth,
        cropHeight,
        0,
        0,
        THUMBNAIL_TARGET_WIDTH,
        THUMBNAIL_TARGET_HEIGHT
      );
      if (typeof bitmap.close === 'function') {
        bitmap.close();
      }
      const outputBlob = await canvas.convertToBlob({
        type: 'image/webp',
        quality: 0.68
      });
      const buffer = await outputBlob.arrayBuffer();
      return `data:${outputBlob.type || 'image/webp'};base64,${arrayBufferToBase64(buffer)}`;
    } catch (error) {
      return safeFallbackDataUrl(source);
    }
  }

  function getSwitcherThumbnailStatusForFailureReason(reason) {
    const text = String(reason || '').toLowerCase();
    if (text.includes('restricted') ||
        text.includes('permission') ||
        text.includes('not allowed') ||
        text.includes('not permitted') ||
        text.includes('cannot access') ||
        text.includes('chrome://') ||
        text.includes('web store') ||
        text.includes('unsupported-protocol') ||
        text.includes('untracked-tab')) {
      return 'restricted';
    }
    return 'failed';
  }

  function isSwitcherCommandCaptureReason(reason) {
    const requestReason = String(reason || '');
    return requestReason === CAPTURE_REASON_COMMAND_IMMEDIATE;
  }

  function createThumbnailPipeline(deps) {
    const options = deps && typeof deps === 'object' ? deps : {};
    const chromeApi = options.chromeApi || (typeof chrome !== 'undefined' ? chrome : null);
    const getTracker = typeof options.getTrackerForTab === 'function'
      ? options.getTrackerForTab
      : () => options.tracker || null;
    const getResolvedTabUrl = typeof options.getResolvedTabUrl === 'function'
      ? options.getResolvedTabUrl
      : () => '';
    const shouldTrackSwitcherTab = typeof options.shouldTrackSwitcherTab === 'function'
      ? options.shouldTrackSwitcherTab
      : () => false;
    const setTabSwitcherCaptureVisibility = typeof options.setTabSwitcherCaptureVisibility === 'function'
      ? options.setTabSwitcherCaptureVisibility
      : () => Promise.resolve(false);
    const getOpenTabSwitcherState = typeof options.getOpenTabSwitcherState === 'function'
      ? options.getOpenTabSwitcherState
      : () => Promise.resolve({ ok: false, open: false });
    const postTabSwitcherThumbnailUpdate = typeof options.postTabSwitcherThumbnailUpdate === 'function'
      ? options.postTabSwitcherThumbnailUpdate
      : () => Promise.resolve(false);
    const schedulePersistState = typeof options.schedulePersistState === 'function'
      ? options.schedulePersistState
      : () => {};
    const isTabSwitcherOpeningForCapture = typeof options.isTabSwitcherOpeningForCapture === 'function'
      ? options.isTabSwitcherOpeningForCapture
      : () => false;

    const getTabCaptureGeneration = typeof options.getTabCaptureGeneration === 'function'
      ? options.getTabCaptureGeneration : () => 0;
    const getWindowCaptureGeneration = typeof options.getWindowCaptureGeneration === 'function'
      ? options.getWindowCaptureGeneration : () => 0;
    const canCaptureTab = typeof options.canCaptureTab === 'function'
      ? options.canCaptureTab
      : null;

    const thumbnailTimersByTabId = new Map();
    const thumbnailPriorityByTabId = new Map();
    let thumbnailCaptureChain = Promise.resolve(false);
    let lastCaptureAt = 0;

    function resolveTracker(tab) {
      return getTracker(tab) || options.tracker || null;
    }

    function notifyPersistIfNonIncognito(tab) {
      if (!tab || tab.incognito !== true) {
        schedulePersistState();
      }
    }

    function getSwitcherThumbnailForTab(tabId, url, tab) {
      const tracker = resolveTracker(tab);
      if (!tracker || typeof tracker.getThumbnail !== 'function') {
        return '';
      }
      return tracker.getThumbnail(tabId, url);
    }

    function getSwitcherThumbnailStateForTab(tabId, url, tab) {
      const tracker = resolveTracker(tab);
      if (tracker && typeof tracker.getThumbnailState === 'function') {
        return tracker.getThumbnailState(tabId, url);
      }
      const dataUrl = getSwitcherThumbnailForTab(tabId, url, tab);
      return {
        status: dataUrl ? 'ok' : 'missing',
        reason: '',
        dataUrl,
        capturedAt: 0,
        updatedAt: 0
      };
    }

    function getSwitcherThumbnailStateForPayload(tab, url) {
      const status = typeof tab._xSwitcherThumbnailStatus === 'string' ? tab._xSwitcherThumbnailStatus : '';
      if (status) {
        return {
          status,
          reason: typeof tab._xSwitcherThumbnailReason === 'string' ? tab._xSwitcherThumbnailReason : '',
          dataUrl: typeof tab._xSwitcherThumbnail === 'string' ? tab._xSwitcherThumbnail : '',
          capturedAt: 0,
          updatedAt: 0
        };
      }
      return getSwitcherThumbnailStateForTab(tab.id, url, tab);
    }

    function isSwitcherThumbnailRefreshNeeded(state) {
      const status = String(state && state.status ? state.status : '').trim().toLowerCase();
      if (status === 'restricted' || status === 'pending') {
        return false;
      }
      if (status === 'missing' || status === 'stale' || status === 'failed') {
        return true;
      }
      if (status === 'ok') {
        return !(state && typeof state.dataUrl === 'string' && state.dataUrl.startsWith('data:image/'));
      }
      return !status;
    }

    function shouldPreCaptureActiveSwitcherThumbnailBeforePayload(tab) {
      const isActive = tab && tab.active === true;
      if (!isActive || tab.status === 'loading' || !canCaptureSwitcherThumbnail(tab)) {
        return false;
      }
      const state = getSwitcherThumbnailStateForPayload(tab, getResolvedTabUrl(tab));
      return isSwitcherThumbnailRefreshNeeded(state);
    }

    function findSwitcherTabById(tabList, tabId) {
      if (typeof tabId !== 'number') {
        return null;
      }
      return (Array.isArray(tabList) ? tabList : []).find((tab) =>
        tab && typeof tab.id === 'number' && tab.id === tabId
      ) || null;
    }

    function markSwitcherThumbnailPriorityForItems(items, tabList, reason) {
      if (!Array.isArray(items) || !items.length) {
        return;
      }
      items.forEach((item) => {
        if (!item || typeof item.id !== 'number') {
          return;
        }
        if (!isSwitcherThumbnailRefreshNeeded({
          status: item.thumbnailStatus,
          dataUrl: item.thumbnail
        })) {
          return;
        }
        const tab = findSwitcherTabById(tabList, item.id) || item;
        if (!canCaptureSwitcherThumbnail(tab)) {
          return;
        }
        thumbnailPriorityByTabId.set(item.id, {
          url: getResolvedTabUrl(tab) || item.url || '',
          status: item.thumbnailStatus || 'missing',
          reason: reason || '',
          markedAt: Date.now()
        });
      });
    }

    function clearSwitcherThumbnailPriority(tabId) {
      if (typeof tabId !== 'number') {
        return;
      }
      thumbnailPriorityByTabId.delete(tabId);
    }

    function consumeSwitcherThumbnailPriority(tab, reason) {
      const tabId = tab && typeof tab.id === 'number' ? tab.id : null;
      if (typeof tabId !== 'number') {
        return false;
      }
      const entry = thumbnailPriorityByTabId.get(tabId);
      if (!entry) {
        return false;
      }
      const url = getResolvedTabUrl(tab);
      if (entry.url && url && entry.url !== url) {
        clearSwitcherThumbnailPriority(tabId);
        return false;
      }
      const state = getSwitcherThumbnailStateForTab(tabId, url, tab);
      if (!isSwitcherThumbnailRefreshNeeded(state)) {
        clearSwitcherThumbnailPriority(tabId);
        return false;
      }
      clearSwitcherThumbnailPriority(tabId);
      return true;
    }

    function markSwitcherThumbnailStatus(tab, status, requestReason, failureReason) {
      const tracker = resolveTracker(tab);
      if (!tracker || typeof tracker.setThumbnailStatus !== 'function') {
        return false;
      }
      if (!tab || typeof tab.id !== 'number') {
        return false;
      }
      const didSet = tracker.setThumbnailStatus(tab.id, status, Date.now(), {
        url: getResolvedTabUrl(tab),
        reason: failureReason || requestReason || ''
      });
      if (didSet) {
        notifyPersistIfNonIncognito(tab);
      }
      return didSet;
    }

    function canCaptureSwitcherThumbnail(tab) {
      return getSwitcherThumbnailCaptureFailureReason(tab) === '';
    }

    function isRestrictedThumbnailUrl(url) {
      const lower = String(url || '').toLowerCase();
      if (lower.startsWith('chrome://') ||
          lower.startsWith('edge://') ||
          lower.startsWith('brave://') ||
          lower.startsWith('vivaldi://') ||
          lower.startsWith('opera://') ||
          lower.startsWith('devtools://') ||
          lower.startsWith('view-source:') ||
          lower.startsWith('chrome-search://') ||
          lower.startsWith('about:') ||
          lower.startsWith('data:') ||
          lower.startsWith('blob:')) {
        return true;
      }
      try {
        const parsed = new URL(url);
        const host = parsed.hostname.toLowerCase();
        const path = parsed.pathname.toLowerCase();
        return (host === 'chrome.google.com' && path.startsWith('/webstore')) ||
          host === 'chromewebstore.google.com' ||
          (host === 'microsoftedge.microsoft.com' && path.startsWith('/addons')) ||
          host === 'addons.opera.com';
      } catch (error) {
        return false;
      }
    }

    function getSwitcherThumbnailCaptureFailureReason(tab) {
      if (!tab || typeof tab.id !== 'number' || typeof tab.windowId !== 'number') {
        return 'invalid-tab';
      }
      if (!shouldTrackSwitcherTab(tab)) {
        return 'untracked-tab';
      }
      const url = getResolvedTabUrl(tab);
      if (isRestrictedThumbnailUrl(url)) {
        return 'restricted-url';
      }
      if (canCaptureTab && !canCaptureTab(tab)) {
        return 'restricted-url';
      }
      try {
        const parsed = new URL(url);
        const protocol = String(parsed.protocol || '').toLowerCase();
        if (!protocol || protocol === 'javascript:') {
          return 'unsupported-protocol';
        }
        return '';
      } catch (error) {
        return 'invalid-url';
      }
    }

    function isSwitcherThumbnailCaptureSkippedReason(reason) {
      const text = String(reason || '').toLowerCase();
      return text === 'capture-in-progress' ||
             text === 'capture-page-timeout' ||
             text === 'capture-interrupted' ||
             text === 'tab-changed-during-capture' ||
             text === 'tab-switcher-open' ||
             text === 'switcher-opening-guard' ||
             text.includes('opening-guard') ||
             text === 'tab-became-inactive' ||
             text === 'inactive-tab' ||
             text === 'deferred' ||
             text === 'skipped' ||
             text === 'capture-deferred' ||
             text === 'capture-skipped';
    }

    function handleSwitcherThumbnailCaptureSkipped(tab, skipReason, requestReason) {
      if (!tab || typeof tab.id !== 'number') {
        return;
      }
      const tracker = resolveTracker(tab);
      const url = getResolvedTabUrl(tab);
      const existingState = getSwitcherThumbnailStateForTab(tab.id, url, tab);
      if (existingState && existingState.status === 'ok' && existingState.dataUrl) {
        return;
      }
      if (existingState && existingState.dataUrl && existingState.dataUrl.startsWith('data:image/')) {
        if (tracker && typeof tracker.setThumbnail === 'function') {
          tracker.setThumbnail(tab.id, existingState.dataUrl, existingState.capturedAt || Date.now(), {
            url
          });
          notifyPersistIfNonIncognito(tab);
        }
        return;
      }
      if (existingState && existingState.status === 'pending') {
        if (tracker && typeof tracker.setThumbnail === 'function') {
          tracker.setThumbnail(tab.id, '', 0, { url });
          notifyPersistIfNonIncognito(tab);
        }
      }
    }

    function logSwitcherThumbnailCaptureFailure(tab, failureReason, requestReason) {
      if (isSwitcherThumbnailCaptureSkippedReason(failureReason)) {
        handleSwitcherThumbnailCaptureSkipped(tab, failureReason, requestReason);
        return;
      }
      markSwitcherThumbnailStatus(
        tab,
        getSwitcherThumbnailStatusForFailureReason(failureReason),
        requestReason,
        failureReason
      );
    }

    function waitForSwitcherThumbnailCaptureSlot() {
      const sinceLast = Date.now() - lastCaptureAt;
      const waitMs = Math.max(0, CAPTURE_MIN_INTERVAL_MS - sinceLast);
      if (waitMs <= 0) {
        return Promise.resolve();
      }
      return new Promise((resolve) => {
        setTimeout(resolve, waitMs);
      });
    }

    function waitForTabSwitcherCapturePaint() {
      return new Promise((resolve) => {
        setTimeout(resolve, CAPTURE_HIDE_PAINT_WAIT_MS);
      });
    }

    function clearScheduledSwitcherThumbnailCapture(tabId) {
      if (typeof tabId !== 'number') {
        return;
      }
      const timer = thumbnailTimersByTabId.get(tabId);
      if (timer !== undefined) {
        clearTimeout(timer);
        thumbnailTimersByTabId.delete(tabId);
      }
    }

    function shouldSkipSwitcherThumbnailCaptureForOpenSwitcher(tab, reason) {
      if (isSwitcherCommandCaptureReason(reason)) {
        return Promise.resolve('');
      }
      if (isTabSwitcherOpeningForCapture(tab)) {
        return Promise.resolve('switcher-opening-guard');
      }
      return waitForCapturePageResponse(getOpenTabSwitcherState(tab), null)
        .then((state) => (state === null ? 'capture-page-timeout' : state && state.open === true ? 'tab-switcher-open' : ''))
        .catch(() => '');
    }

    function enqueueSwitcherThumbnailCapture(tab, reason) {
      const url = getResolvedTabUrl(tab);
      const existingState = tab && typeof tab.id === 'number'
        ? getSwitcherThumbnailStateForTab(tab.id, url, tab)
        : null;
      if (!existingState || existingState.status !== 'ok' || !existingState.dataUrl) {
        markSwitcherThumbnailStatus(tab, 'pending', reason, '');
      }
      return captureSwitcherThumbnailForTab(tab, reason);
    }

    function verifyTabIsActiveInWindow(tabId, windowId) {
      return new Promise((resolve) => {
        if (!chromeApi || !chromeApi.tabs) {
          resolve(true);
          return;
        }
        if (typeof chromeApi.tabs.query === 'function') {
          chromeApi.tabs.query({ active: true, windowId }, (activeTabs) => {
            if (chromeApi.runtime && chromeApi.runtime.lastError) {
              resolve(false);
              return;
            }
            const isActive = Array.isArray(activeTabs) &&
              activeTabs.some((t) => t && t.id === tabId);
            resolve(isActive);
          });
          return;
        }
        if (typeof chromeApi.tabs.get === 'function') {
          chromeApi.tabs.get(tabId, (tab) => {
            if (chromeApi.runtime && chromeApi.runtime.lastError) {
              resolve(false);
              return;
            }
            resolve(Boolean(tab && tab.id === tabId && tab.active === true && tab.windowId === windowId));
          });
          return;
        }
        resolve(true);
      });
    }

    function verifyCapturedTabStillActive(tabId, resolvedTab, captureWindowId) {
      return new Promise((resolve) => {
        if (!chromeApi || !chromeApi.tabs || typeof chromeApi.tabs.get !== 'function') {
          if (resolvedTab &&
              resolvedTab.id === tabId &&
              resolvedTab.active === true &&
              (typeof captureWindowId !== 'number' || resolvedTab.windowId === captureWindowId)) {
            resolve(resolvedTab);
          } else {
            resolve(null);
          }
          return;
        }
        chromeApi.tabs.get(tabId, (freshTab) => {
          if (chromeApi.runtime && chromeApi.runtime.lastError) {
            resolve(null);
            return;
          }
          if (!freshTab ||
              typeof freshTab.id !== 'number' ||
              freshTab.id !== tabId ||
              freshTab.active !== true ||
              (typeof captureWindowId === 'number' && freshTab.windowId !== captureWindowId)) {
            resolve(null);
            return;
          }
          if (typeof chromeApi.tabs.query === 'function') {
            chromeApi.tabs.query({ active: true, windowId: captureWindowId }, (activeTabs) => {
              if (chromeApi.runtime && chromeApi.runtime.lastError) {
                resolve(null);
                return;
              }
              const isStillActiveInWindow = Array.isArray(activeTabs) &&
                activeTabs.some((t) => t && t.id === tabId);
              if (!isStillActiveInWindow) {
                resolve(null);
                return;
              }
              resolve(freshTab);
            });
            return;
          }
          resolve(freshTab);
        });
      });
    }

    let captureSequence = 0;
    async function captureSwitcherThumbnailNow(tab, reason) {
      const tabId = tab && tab.id;
      let resolvedTab = tab;
      let captureToken = '';
      let expiresAt = 0;
      const fail = failure => {
        logSwitcherThumbnailCaptureFailure(resolvedTab || tab, failure, reason);
        return false;
      };
      try {
        if (typeof tabId !== 'number') return fail('invalid-tab');
        if (!chromeApi || !chromeApi.tabs || typeof chromeApi.tabs.captureVisibleTab !== 'function') return fail('capture-api-unavailable');
        if (typeof chromeApi.tabs.get === 'function') {
          resolvedTab = await new Promise(resolve => chromeApi.tabs.get(tabId, fresh =>
            resolve(chromeApi.runtime && chromeApi.runtime.lastError ? null : fresh)));
          if (!resolvedTab) {
            return false;
          }
        }
        const failure = getSwitcherThumbnailCaptureFailureReason(resolvedTab);
        if (failure) return fail(failure);
        const tracker = resolveTracker(resolvedTab);
        const windowId = resolvedTab.windowId;
        const url = getResolvedTabUrl(resolvedTab);
        const generation = getTabCaptureGeneration(tabId);
        const windowGeneration = getWindowCaptureGeneration(windowId);
        const captureChanged = () => getTabCaptureGeneration(tabId) !== generation ||
          getWindowCaptureGeneration(windowId) !== windowGeneration;
        if (!resolvedTab.active || !await verifyTabIsActiveInWindow(tabId, windowId)) return fail('inactive-tab');
        const skip = await shouldSkipSwitcherThumbnailCaptureForOpenSwitcher(resolvedTab, reason);
        if (skip) return fail(skip);
        const token = `${Date.now()}-${++captureSequence}`;
        const timeout = { ok: false, reason: 'capture-page-timeout' };
        const guard = await waitForCapturePageResponse(
          setTabSwitcherCaptureVisibility(resolvedTab, true, token, true), timeout,
          lateGuard => {
            if (lateGuard && lateGuard.ok === true && !lateGuard.skipped) {
              return waitForCapturePageResponse(setTabSwitcherCaptureVisibility(resolvedTab, false, token, false), timeout);
            }
          });
        if (!guard || guard.ok !== true) return fail(guard && guard.reason || 'capture-guard-unavailable');
        if (guard.skipped) return fail(guard.reason || 'tab-switcher-open');
        captureToken = token;
        expiresAt = guard.expiresAt;
        if (!Number.isFinite(expiresAt)) return fail('capture-guard-unavailable');
        if (guard.hiddenExistingHost) await waitForTabSwitcherCapturePaint();
        if (Date.now() >= expiresAt) return fail('capture-guard-expired');
        const before = await verifyCapturedTabStillActive(tabId, resolvedTab, windowId);
        if (!before || getResolvedTabUrl(before) !== url || before.status === 'loading' || captureChanged()) return fail('tab-changed-during-capture');
        lastCaptureAt = Date.now();
        const image = await new Promise(resolve => {
          const timer = setTimeout(() => resolve({ ok: false, reason: 'capture-guard-expired' }), Math.max(0, expiresAt - Date.now()));
          try {
            chromeApi.tabs.captureVisibleTab(windowId, { format: 'jpeg', quality: CAPTURE_JPEG_QUALITY }, dataUrl => {
              const error = chromeApi.runtime && chromeApi.runtime.lastError;
              clearTimeout(timer);
              resolve(error ? { ok: false, reason: error.message || 'capture-visible-tab-failed' } : { ok: true, dataUrl });
            });
          } catch (error) { clearTimeout(timer); resolve({ ok: false, reason: 'capture-visible-tab-failed' }); }
        });
        const release = await waitForCapturePageResponse(
          setTabSwitcherCaptureVisibility(resolvedTab, false, captureToken, false), timeout);
        captureToken = '';
        if (!release || release.ok !== true) return fail(release && release.reason || 'capture-guard-unavailable');
        if (release.captureWasActive !== true) return fail('capture-interrupted');
        if (!image.ok) return fail(image.reason);
        const thumbnail = await prepareSwitcherThumbnailDataUrl(image.dataUrl);
        const fresh = await verifyCapturedTabStillActive(tabId, resolvedTab, windowId);
        if (Date.now() >= expiresAt) return fail('capture-guard-expired');
        if (!fresh || getResolvedTabUrl(fresh) !== url || fresh.status === 'loading' || captureChanged()) return fail('tab-changed-during-capture');
        if (!thumbnail || !tracker || typeof tracker.setThumbnail !== 'function') return fail('empty-thumbnail-data');
        const didSet = tracker.setThumbnail(tabId, thumbnail, Date.now(), { url });
        if (!didSet) return fail('thumbnail-cache-rejected');
        notifyPersistIfNonIncognito(fresh);
        if (isSwitcherCommandCaptureReason(reason)) {
          postTabSwitcherThumbnailUpdate(fresh, { tabId, url, thumbnail, thumbnailStatus: 'ok', thumbnailReason: '' }).catch(() => {});
        }
        return true;
      } catch (error) { return fail('capture-visible-tab-failed'); }
      finally {
        if (captureToken) {
          try {
            await waitForCapturePageResponse(setTabSwitcherCaptureVisibility(resolvedTab, false, captureToken, false), null);
          }
          catch (error) { /* The document-side expiry also restores visibility. */ }
        }
      }
    }

    function captureSwitcherThumbnailForTab(tab, reason) {
      clearScheduledSwitcherThumbnailCapture(tab && tab.id);
      const queued = thumbnailCaptureChain.catch(() => false)
        .then(() => waitForSwitcherThumbnailCaptureSlot())
        .then(() => captureSwitcherThumbnailNow(tab, reason));
      thumbnailCaptureChain = queued.catch(() => false);
      return queued;
    }

    function scheduleSwitcherThumbnailCapture(tab, reason) {
      if (!canCaptureSwitcherThumbnail(tab)) {
        logSwitcherThumbnailCaptureFailure(tab, getSwitcherThumbnailCaptureFailureReason(tab), reason);
        return;
      }
      if (!chromeApi || !chromeApi.tabs || typeof chromeApi.tabs.captureVisibleTab !== 'function') {
        logSwitcherThumbnailCaptureFailure(tab, 'capture-api-unavailable', reason);
        return;
      }
      const hasPriority = consumeSwitcherThumbnailPriority(tab, reason);
      const requestReason = hasPriority ? `priority-${reason || 'visible'}` : reason;
      clearScheduledSwitcherThumbnailCapture(tab.id);
      const url = getResolvedTabUrl(tab);
      const existingState = getSwitcherThumbnailStateForTab(tab.id, url, tab);
      if (!existingState || existingState.status !== 'ok' || !existingState.dataUrl) {
        markSwitcherThumbnailStatus(tab, 'pending', requestReason, '');
      }
      const delay = hasPriority ? PRIORITY_CAPTURE_DELAY_MS : CAPTURE_DELAY_MS;
      const request = {
        tabId: tab.id,
        windowId: tab.windowId,
        incognito: Boolean(tab.incognito),
        reason: requestReason || '',
        requestedAt: Date.now()
      };
      const timer = setTimeout(() => {
        thumbnailTimersByTabId.delete(tab.id);
        enqueueSwitcherThumbnailCapture({
          id: request.tabId,
          windowId: request.windowId,
          incognito: request.incognito
        }, request.reason).catch(() => {});
      }, delay);
      thumbnailTimersByTabId.set(tab.id, timer);
    }

    return Object.freeze({
      markSwitcherThumbnailPriorityForItems,
      captureSwitcherThumbnailForTab,
      scheduleSwitcherThumbnailCapture,
      clearScheduledSwitcherThumbnailCapture,
      clearSwitcherThumbnailPriority,
      getSwitcherThumbnailStateForTab,
      getSwitcherThumbnailStateForPayload,
      isSwitcherThumbnailRefreshNeeded,
      shouldPreCaptureActiveSwitcherThumbnailBeforePayload
    });
  }

  return Object.freeze({
    CAPTURE_REASON_COMMAND_IMMEDIATE,
    MAX_RAW_FALLBACK_DATA_URL_LENGTH,
    createThumbnailPipeline,
    prepareSwitcherThumbnailDataUrl
  });
});
