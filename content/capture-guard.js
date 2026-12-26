(function(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.QuickSwitchCaptureGuard = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function() {
  // Self-contained because scripting.executeScript serializes this function.
  function setCaptureVisibilityInPage(hidden, _hostId, token, skipIfOpen, newHost) {
    const stateKey = '_quickswitch_capture_guard_2026_unique_';
    const hostStateKey = '_quickswitchTabSwitcherHostState_2026_unique_';
    const root = document.documentElement;
    if (!root || !root.dataset) return { ok: false, reason: 'capture-document-unavailable' };
    function isHostConnected(element) {
      if (!element || typeof element !== 'object') return false;
      if (typeof element.isConnected === 'boolean') return element.isConnected;
      return Boolean(element.parentNode);
    }
    function isOwnedHost(element) {
      if (!element || typeof element !== 'object') return false;
      const hostState = window[hostStateKey];
      if (!hostState || typeof hostState !== 'object') return false;
      if (hostState.ownedHosts && typeof hostState.ownedHosts.has === 'function') {
        return hostState.ownedHosts.has(element);
      }
      return hostState.activeHost === element;
    }
    function getOwnedHost() {
      const hostState = window[hostStateKey];
      const activeHost = hostState && typeof hostState === 'object' ? hostState.activeHost : null;
      if (!activeHost || !isOwnedHost(activeHost) || !isHostConnected(activeHost)) return null;
      return activeHost;
    }
    const host = newHost ? (isOwnedHost(newHost) ? newHost : null) : getOwnedHost();
    const now = Date.now();
    let state = window[stateKey];
    function restoreHost(element) {
      if (!element || !isOwnedHost(element) || element.dataset.quickswitchCaptureVisibilityHidden !== 'true') return;
      if (element.dataset.quickswitchCaptureHadVisibility === 'true') {
        element.style.setProperty('visibility', element.dataset.quickswitchCapturePreviousVisibility || '',
          element.dataset.quickswitchCapturePreviousVisibilityPriority || '');
      } else element.style.removeProperty('visibility');
      for (const key of ['quickswitchCaptureVisibilityHidden', 'quickswitchCaptureHadVisibility',
        'quickswitchCapturePreviousVisibility', 'quickswitchCapturePreviousVisibilityPriority']) delete element.dataset[key];
    }
    function hideHost(element) {
      if (!element || !isOwnedHost(element)) return;
      if (element.dataset.quickswitchCaptureVisibilityHidden !== 'true') {
        const value = element.style.getPropertyValue('visibility');
        element.dataset.quickswitchCaptureVisibilityHidden = 'true';
        element.dataset.quickswitchCaptureHadVisibility = value ? 'true' : 'false';
        element.dataset.quickswitchCapturePreviousVisibility = value || '';
        element.dataset.quickswitchCapturePreviousVisibilityPriority = element.style.getPropertyPriority('visibility') || '';
      }
      element.style.setProperty('visibility', 'hidden', 'important');
    }
    function release(expected) {
      if (!window[stateKey] || window[stateKey].token !== expected) return;
      const hiddenHost = window[stateKey].hiddenHost || null;
      window.clearTimeout(window[stateKey].timer);
      delete window[stateKey];
      delete root.dataset.quickswitchCaptureToken;
      const activeHost = getOwnedHost();
      restoreHost(activeHost);
      if (hiddenHost && hiddenHost !== activeHost) {
        restoreHost(hiddenHost);
      }
    }
    if (state && state.expiresAt <= now) { release(state.token); state = null; }
    if (hidden === 'cancel-for-panel') {
      if (state) release(state.token);
      restoreHost(host);
      return { ok: true };
    }
    if (!token) return { ok: false, reason: 'capture-token-missing' };
    if (!hidden) {
      const captureWasActive = Boolean(state && state.token === token);
      release(token);
      return { ok: true, captureWasActive };
    }
    if (skipIfOpen && host) return { ok: true, skipped: true, reason: 'tab-switcher-open' };
    if (state) return { ok: true, skipped: true, reason: 'capture-in-progress' };
    const expiresAt = now + 2000;
    state = { token, expiresAt, timer: null, hiddenHost: host || null };
    window[stateKey] = state;
    root.dataset.quickswitchCaptureToken = token;
    state.timer = window.setTimeout(() => release(token), 2000);
    hideHost(host);
    return { ok: true, expiresAt, hiddenExistingHost: Boolean(host) };
  }
  function prepareHostForDisplay(host) {
    // Opening the panel takes priority; the background must discard this capture.
    return setCaptureVisibilityInPage('cancel-for-panel', host.id, '', false, host);
  }
  return { setCaptureVisibilityInPage, prepareHostForDisplay };
});
