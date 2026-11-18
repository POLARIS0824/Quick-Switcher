(function() {
  if (window._quickswitch_tab_switcher_page_bridge_2026_unique_) {
    return;
  }
  window._quickswitch_tab_switcher_page_bridge_2026_unique_ = true;

  const TAB_SWITCHER_EXTENSION_PAGE_PORT_NAME = 'lumno-tab-switcher-extension-page';
  const chromeApi = typeof chrome !== 'undefined' ? chrome : null;
  let extensionPagePort = null;
  let extensionPagePortReconnectTimer = null;
  let extensionPagePortClosed = false;
  let reconnectWhenVisible = false;
  let extensionPageTabId = null;

  function handleTabSwitcherCommandMessage(request) {
    if (!request || typeof request !== 'object') return null;
    if (request.action === 'armTabSwitcherShortcutRelease') {
      const observer = window._quickswitch_shortcut_key_observer_2026_unique_;
      return observer && observer.arm(request) || { ok: false };
    }
    if (request.action === 'disarmTabSwitcherShortcutRelease') {
      const observer = window._quickswitch_shortcut_key_observer_2026_unique_;
      return observer && typeof observer.disarm === 'function' ? observer.disarm() : { ok: true };
    }
    const handle = window._quickswitch_handleTabSwitcherHostMessage_2026_unique_;
    return typeof handle === 'function' ? handle(request) : null;
  }

  function isOwnExtensionPage() {
    if (!chromeApi || !chromeApi.runtime || !chromeApi.runtime.id) {
      return false;
    }
    try {
      const parsed = new URL(window.location.href);
      return parsed.protocol === 'chrome-extension:' && parsed.hostname === chromeApi.runtime.id;
    } catch (error) {
      return false;
    }
  }

  function postExtensionPagePortMessage(message) {
    if (!extensionPagePort || !message) {
      return;
    }
    try {
      extensionPagePort.postMessage(message);
    } catch (error) {
      // The disconnect listener will reconnect if the page is still alive.
    }
  }

  function registerTabSwitcherExtensionPage(tab) {
    const tabId = tab && typeof tab.id === 'number' ? tab.id : null;
    extensionPageTabId = tabId;
    postExtensionPagePortMessage({
      action: 'registerTabSwitcherExtensionPage',
      tabId,
      url: window.location && window.location.href ? window.location.href : '',
      title: document && document.title ? document.title : ''
    });
  }

  function respondToExtensionPageRequest(request, response) {
    if (!request || typeof request.requestId !== 'number') {
      return;
    }
    postExtensionPagePortMessage({
      action: 'tabSwitcherExtensionPageResponse',
      requestId: request.requestId,
      tabId: extensionPageTabId,
      ok: Boolean(response && response.ok),
      reason: response && response.reason ? String(response.reason) : '',
      advanced: response && typeof response.advanced === 'boolean' ? response.advanced : null,
      committed: response && typeof response.committed === 'boolean' ? response.committed : null,
      open: response && typeof response.open === 'boolean' ? response.open : null,
      suppressed: Boolean(response && response.suppressed),
      // Capture callers need the lease deadline, skip decision and completion validity.
      expiresAt: response && Number.isFinite(response.expiresAt) ? response.expiresAt : null,
      hiddenExistingHost: Boolean(response && response.hiddenExistingHost),
      captureWasActive: Boolean(response && response.captureWasActive),
      skipped: Boolean(response && response.skipped)
    });
  }

  function scheduleExtensionPagePortReconnect() {
    if (extensionPagePortClosed || extensionPagePortReconnectTimer) {
      return;
    }
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
      reconnectWhenVisible = true;
      return;
    }
    reconnectWhenVisible = false;
    extensionPagePortReconnectTimer = window.setTimeout(() => {
      extensionPagePortReconnectTimer = null;
      connectExtensionPagePort();
    }, 1000);
  }

  function handleDocumentVisibilityForPort() {
    if (!extensionPagePortClosed &&
        reconnectWhenVisible &&
        !extensionPagePort &&
        typeof document !== 'undefined' &&
        document.visibilityState !== 'hidden') {
      reconnectWhenVisible = false;
      connectExtensionPagePort();
    }
  }

  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    document.addEventListener('visibilitychange', handleDocumentVisibilityForPort, true);
  }

  function connectExtensionPagePort() {
    if (!isOwnExtensionPage() ||
        !chromeApi.runtime ||
        typeof chromeApi.runtime.connect !== 'function') {
      return;
    }
    if (extensionPagePort) {
      return;
    }
    try {
      extensionPagePort = chromeApi.runtime.connect({ name: TAB_SWITCHER_EXTENSION_PAGE_PORT_NAME });
    } catch (error) {
      return;
    }
    extensionPagePort.onMessage.addListener((request) => {
      const response = handleTabSwitcherCommandMessage(request);
      if (response) {
        respondToExtensionPageRequest(request, response);
      }
    });
    extensionPagePort.onDisconnect.addListener(() => {
      extensionPagePort = null;
      scheduleExtensionPagePortReconnect();
    });
    if (chromeApi.tabs && typeof chromeApi.tabs.getCurrent === 'function') {
      chromeApi.tabs.getCurrent((tab) => {
        registerTabSwitcherExtensionPage(tab);
      });
    } else {
      registerTabSwitcherExtensionPage(null);
    }
  }

  window.addEventListener('pagehide', () => {
    extensionPagePortClosed = true;
    reconnectWhenVisible = false;
    if (extensionPagePortReconnectTimer) {
      window.clearTimeout(extensionPagePortReconnectTimer);
      extensionPagePortReconnectTimer = null;
    }
    if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
      document.removeEventListener('visibilitychange', handleDocumentVisibilityForPort, true);
    }
  }, true);

  connectExtensionPagePort();
})();
