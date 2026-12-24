(function() {
  'use strict';

  const TAB_SWITCHER_HOST_ID = '_quickswitch_tab_switcher_host_2026_unique_';
  const PANEL_OPEN_GRACE_MS = 3000;
  const BLUR_CLOSE_DELAY_MS = 120;
  const POLL_INTERVAL_MS = 100;
  const COMMIT_MODIFIER_KEYS = { Alt: true, Control: true, Meta: true, Shift: true };

  const loadedAt = Date.now();
  if (typeof globalThis !== 'undefined' &&
      globalThis.QuickSwitchPageA11y &&
      typeof globalThis.QuickSwitchPageA11y.syncDocumentLang === 'function') {
    globalThis.QuickSwitchPageA11y.syncDocumentLang({
      document: typeof document !== 'undefined' ? document : null,
      navigatorLanguage: typeof navigator !== 'undefined' ? navigator.language : '',
      chromeApi: typeof chrome !== 'undefined' ? chrome : null
    });
  }
  let focusedAt = Date.now();
  let sawTrustedKeyEvent = false;
  let sawTrustedKeydown = false;
  let sawPanelOpen = false;
  let lastPanelHost = null;
  let lastPanelClosedAt = 0;
  let blurCloseTimer = null;
  const pendingReleasedModifiers = new Map();
  let didCloseWindow = false;
  let didAttemptLostReleaseCommit = false;

  function clearBlurCloseTimer() {
    if (blurCloseTimer !== null) {
      if (typeof window.clearTimeout === 'function') {
        window.clearTimeout(blurCloseTimer);
      }
      blurCloseTimer = null;
    }
  }

  function logHostState(reason) {
    try {
      console.info('QuickSwitcher host:', reason, {
        focusedAt,
        sawTrustedKeyEvent,
        sawTrustedKeydown,
        sawPanelOpen,
        pendingModifierRelease: pendingReleasedModifiers.size > 0,
        hasFocus: document.hasFocus()
      });
    } catch (error) {
      // Diagnostics must never break the commit flow.
    }
  }

  function closePopupWindow() {
    if (didCloseWindow) {
      return;
    }
    didCloseWindow = true;
    logHostState('popup closing');
    try {
      window.close();
    } catch (error) {
      // The background also removes this window after a switchToTab commit.
    }
  }

  function getPanelHost() {
    return document.getElementById(TAB_SWITCHER_HOST_ID);
  }

  function getExpectedCommitModifierKey(panelHost) {
    const dataset = panelHost && panelHost.dataset ? panelHost.dataset : null;
    const configured = dataset && typeof dataset.commitModifierKey === 'string'
      ? dataset.commitModifierKey.trim()
      : '';
    return configured || '';
  }

  function getExpectedCommitModifierFlag(panelHost) {
    const dataset = panelHost && panelHost.dataset ? panelHost.dataset : null;
    const configured = dataset && typeof dataset.commitModifierFlag === 'string'
      ? dataset.commitModifierFlag.trim()
      : '';
    return configured || '';
  }

  function hasMatchingBufferedRelease(panelHost) {
    if (pendingReleasedModifiers.size === 0) {
      return false;
    }
    const expectedKey = getExpectedCommitModifierKey(panelHost);
    if (!expectedKey) {
      // Fallback when host dataset is absent (e.g. standalone unit tests):
      // accept standard primary command modifiers.
      return pendingReleasedModifiers.has('Alt') ||
        pendingReleasedModifiers.has('Control') ||
        pendingReleasedModifiers.has('Meta');
    }
    return pendingReleasedModifiers.has(expectedKey);
  }

  function commitOpenPanel(reason) {
    if (didAttemptLostReleaseCommit) {
      return;
    }
    const panelHost = getPanelHost();
    if (!panelHost ||
        (panelHost.dataset && panelHost.dataset.closing === 'true') ||
        typeof panelHost._quickswitchTabSwitcherCommitFromShortcutRelease !== 'function') {
      return;
    }
    didAttemptLostReleaseCommit = true;
    pendingReleasedModifiers.clear();
    logHostState(reason);
    panelHost._quickswitchTabSwitcherCommitFromShortcutRelease();
  }

  function syncPanelLifecycle(panelHost) {
    if (panelHost && panelHost !== lastPanelHost) {
      if (lastPanelHost !== null) {
        didAttemptLostReleaseCommit = false;
        const now = Date.now();
        pendingReleasedModifiers.forEach((releasedAt, key) => {
          if (releasedAt <= lastPanelClosedAt || (now - releasedAt) > PANEL_OPEN_GRACE_MS) {
            pendingReleasedModifiers.delete(key);
          }
        });
      }
      lastPanelHost = panelHost;
      lastPanelClosedAt = 0;
      clearBlurCloseTimer();
      if (!sawPanelOpen) {
        sawPanelOpen = true;
        logHostState('panel open');
      }
    }
  }

  window.addEventListener('keydown', (event) => {
    if (event && event.isTrusted === true) {
      if (!sawTrustedKeyEvent) {
        sawTrustedKeyEvent = true;
        logHostState('first trusted key event');
      }
      sawTrustedKeydown = true;
      if (COMMIT_MODIFIER_KEYS[event.key] === true) {
        pendingReleasedModifiers.delete(event.key);
      }
    }
  }, true);

  window.addEventListener('keyup', (event) => {
    if (event && event.isTrusted === true) {
      if (!sawTrustedKeyEvent) {
        sawTrustedKeyEvent = true;
        logHostState('first trusted key event');
      }
      if (COMMIT_MODIFIER_KEYS[event.key] === true) {
        const releasedAt = Date.now();
        pendingReleasedModifiers.set(event.key, releasedAt);
        logHostState('modifier release observed');
        const panelHost = getPanelHost();
        if (panelHost) {
          if (panelHost.dataset && panelHost.dataset.closing === 'true') {
            if (lastPanelClosedAt === 0) {
              lastPanelClosedAt = releasedAt;
            }
          } else {
            syncPanelLifecycle(panelHost);
            if (hasMatchingBufferedRelease(panelHost)) {
              commitOpenPanel('keyup commit');
            }
          }
        }
      }
    }
  }, true);

  // When a quick flick on a restricted page (e.g. chrome://newtab) released the
  // modifier before the OS finished creating/focusing this popup window, no
  // keyup reaches the page. Any trusted pointer activity inside the focused
  // popup exposes live OS hardware modifier state without relying on a blind timer.
  function handleTrustedPointerModifierProbe(event) {
    if (!event || event.isTrusted !== true || didCloseWindow || didAttemptLostReleaseCommit) {
      return;
    }
    const panelHost = getPanelHost();
    if (!panelHost || (panelHost.dataset && panelHost.dataset.closing === 'true')) {
      return;
    }
    if (typeof document.hasFocus === 'function' && !document.hasFocus()) {
      return;
    }
    const flag = getExpectedCommitModifierFlag(panelHost);
    if (flag && event[flag] === false) {
      commitOpenPanel('pointer-modifier-up commit');
    }
  }

  window.addEventListener('pointermove', handleTrustedPointerModifierProbe, true);
  window.addEventListener('mousemove', handleTrustedPointerModifierProbe, true);

  window.addEventListener('focus', () => {
    focusedAt = Date.now();
    clearBlurCloseTimer();
    logHostState('focus');
  });

  window.addEventListener('blur', () => {
    clearBlurCloseTimer();
    blurCloseTimer = window.setTimeout(() => {
      blurCloseTimer = null;
      if (!document.hasFocus()) {
        closePopupWindow();
      }
    }, BLUR_CLOSE_DELAY_MS);
  });

  window.setInterval(() => {
    if (didCloseWindow) {
      return;
    }
    const panelHost = getPanelHost();
    if (panelHost) {
      if (panelHost.dataset && panelHost.dataset.closing === 'true') {
        if (lastPanelClosedAt === 0) {
          lastPanelClosedAt = Date.now();
        }
        return;
      }
      syncPanelLifecycle(panelHost);
    } else {
      if (lastPanelHost && lastPanelClosedAt === 0) {
        lastPanelClosedAt = Date.now();
      }
      if (sawPanelOpen) {
        closePopupWindow();
        return;
      }
      if (Date.now() - loadedAt > PANEL_OPEN_GRACE_MS) {
        closePopupWindow();
        return;
      }
    }
    if (!panelHost || didAttemptLostReleaseCommit) {
      return;
    }
    if (hasMatchingBufferedRelease(panelHost)) {
      commitOpenPanel('buffered-release commit');
    }
  }, POLL_INTERVAL_MS);
})();
