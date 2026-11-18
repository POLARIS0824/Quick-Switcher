(function() {
  const RUNTIME_KEY = '_quickswitch_shortcut_key_observer_2026_unique_';
  const RUNTIME_VERSION = 2;
  const chromeApi = typeof chrome !== 'undefined' ? chrome : null;
  const sharedShortcut = typeof globalThis !== 'undefined' && globalThis.QuickSwitchShortcut
    ? globalThis.QuickSwitchShortcut
    : null;
  const previousRuntime = window[RUNTIME_KEY];
  try {
    if (previousRuntime && previousRuntime.version === RUNTIME_VERSION && previousRuntime.isAlive()) return;
  } catch (error) {
    // Probe the old closure: a new context must not validate stale listeners.
  }
  let disposed = false;
  if (previousRuntime && typeof previousRuntime.cleanup === 'function') {
    try {
      previousRuntime.cleanup();
    } catch (error) {
      // A listener from the previous extension context may already be invalid.
    }
  }
  const RELEASE_REPLAY_WINDOW_MS = 5000;
  const PRE_COMMAND_RELEASE_MAX_DRIFT_MS = 80;
  let armedReleaseKeys = [];
  const recentTrustedKeydownAtByKey = new Map();
  const recentTrustedReleaseAtByKey = new Map();

  function normalizeReleaseKey(value) {
    const key = String(value || '');
    return key.length === 1 ? key.toLowerCase() : key;
  }

  function normalizeReleaseCode(value) {
    if (sharedShortcut && typeof sharedShortcut.normalizeModifierOrKeyCode === 'function') {
      return sharedShortcut.normalizeModifierOrKeyCode(value);
    }
    const code = String(value || '');
    if (code === 'AltLeft' || code === 'AltRight') {
      return 'Alt';
    }
    if (code === 'ControlLeft' || code === 'ControlRight') {
      return 'Control';
    }
    if (code === 'MetaLeft' || code === 'MetaRight') {
      return 'Meta';
    }
    if (code === 'ShiftLeft' || code === 'ShiftRight') {
      return 'Shift';
    }
    if (/^Key[A-Z]$/.test(code)) {
      return code.slice(3).toLowerCase();
    }
    if (/^Digit\d$/.test(code)) {
      return code.slice(5);
    }
    const aliases = {
      Backquote: '`',
      Backslash: '\\',
      BracketLeft: '[',
      BracketRight: ']',
      Comma: ',',
      Equal: '=',
      Minus: '-',
      Period: '.',
      Quote: "'",
      Semicolon: ';',
      Slash: '/'
    };
    return aliases[code] || '';
  }

  function getShortcutReleaseCandidates(event) {
    return Array.from(new Set([
      normalizeReleaseKey(event && event.key),
      normalizeReleaseCode(event && event.code)
    ].filter(Boolean)));
  }

  function getShortcutKeydownCandidates(event) {
    const candidates = getShortcutReleaseCandidates(event);
    if (event && event.altKey) {
      candidates.push('Alt');
    }
    if (event && event.ctrlKey) {
      candidates.push('Control');
    }
    if (event && event.metaKey) {
      candidates.push('Meta');
    }
    if (event && event.shiftKey) {
      candidates.push('Shift');
    }
    return Array.from(new Set(candidates));
  }

  function pruneTrustedShortcutEvents(now) {
    [recentTrustedKeydownAtByKey, recentTrustedReleaseAtByKey].forEach((eventsByKey) => {
      eventsByKey.forEach((observedAt, key) => {
        if ((now - observedAt) > RELEASE_REPLAY_WINDOW_MS) {
          eventsByKey.delete(key);
        }
      });
    });
  }

  function rememberTrustedShortcutKeydown(event) {
    if (!event || event.isTrusted !== true || event.isComposing || event.repeat) {
      return;
    }
    const pressedAt = Date.now();
    pruneTrustedShortcutEvents(pressedAt);
    getShortcutKeydownCandidates(event).forEach((key) => {
      recentTrustedKeydownAtByKey.set(key, pressedAt);
    });
  }

  function getReleasedShortcutKey(event) {
    const directKey = getShortcutReleaseCandidates(event)
      .find((key) => armedReleaseKeys.includes(key));
    if (directKey) {
      return directKey;
    }
    if (event && event.altKey === false && armedReleaseKeys.includes('Alt')) {
      return 'Alt';
    }
    if (event && event.ctrlKey === false && armedReleaseKeys.includes('Control')) {
      return 'Control';
    }
    if (event && event.metaKey === false && armedReleaseKeys.includes('Meta')) {
      return 'Meta';
    }
    if (event && event.shiftKey === false && armedReleaseKeys.includes('Shift')) {
      return 'Shift';
    }
    return '';
  }

  const RELEASE_MODIFIER_FLAGS = [
    ['Alt', 'altKey'],
    ['Control', 'ctrlKey'],
    ['Meta', 'metaKey'],
    ['Shift', 'shiftKey']
  ];

  function rememberTrustedShortcutRelease(event) {
    const releasedAt = Date.now();
    pruneTrustedShortcutEvents(releasedAt);
    getShortcutReleaseCandidates(event).forEach((key) => {
      recentTrustedReleaseAtByKey.set(key, releasedAt);
    });
    if (!event) {
      return;
    }
    // Only infer a modifier release when its keydown is newer than its last recorded release.
    RELEASE_MODIFIER_FLAGS.forEach(([modifier, flag]) => {
      if (event[flag] !== false) {
        return;
      }
      const keydownAt = recentTrustedKeydownAtByKey.get(modifier);
      const lastReleasedAt = recentTrustedReleaseAtByKey.get(modifier) || 0;
      if (Number.isFinite(keydownAt) && keydownAt > lastReleasedAt) {
        recentTrustedReleaseAtByKey.set(modifier, releasedAt);
      }
    });
  }

  function getBufferedReleasedShortcutKey(keys, commandStartedAt) {
    const startedAt = Number(commandStartedAt);
    if (!Number.isFinite(startedAt) || startedAt <= 0) {
      return '';
    }
    const now = Date.now();
    return keys.find((key) => {
      const observedAt = recentTrustedReleaseAtByKey.get(key);
      if (!Number.isFinite(observedAt) ||
          (now - observedAt) > RELEASE_REPLAY_WINDOW_MS) {
        return false;
      }
      if (observedAt >= startedAt) {
        const keydownAt = recentTrustedKeydownAtByKey.get(key);
        if (Number.isFinite(keydownAt) && keydownAt > observedAt) {
          return false;
        }
        return true;
      }
      const isRecentDrift = (startedAt - observedAt) <= PRE_COMMAND_RELEASE_MAX_DRIFT_MS;
      if (!isRecentDrift) {
        return false;
      }
      const keydownAt = recentTrustedKeydownAtByKey.get(key);
      if (Number.isFinite(keydownAt)) {
        return keydownAt <= observedAt && (observedAt - keydownAt) <= RELEASE_REPLAY_WINDOW_MS;
      }
      return true;
    }) || '';
  }

  function disarm() {
    armedReleaseKeys = [];
    return { ok: true };
  }

  function relayTabSwitcherShortcutRelease(key) {
    if (!key) {
      return;
    }
    armedReleaseKeys = [];
    recentTrustedKeydownAtByKey.delete(key);
    recentTrustedReleaseAtByKey.delete(key);
    try {
      chromeApi.runtime.sendMessage({
        action: 'notifyTabSwitcherShortcutModifierReleased',
        key
      }, () => {
        void (chromeApi.runtime && chromeApi.runtime.lastError);
      });
    } catch (error) {
      // Ignore stale extension contexts while a tab or the extension reloads.
    }
  }

  function arm(request) {
    if (!request || request.action !== 'armTabSwitcherShortcutRelease') {
      return;
    }
    armedReleaseKeys = (Array.isArray(request.keys) ? request.keys : [request.key])
      .map(normalizeReleaseKey)
      .filter(Boolean);
    const bufferedKey = getBufferedReleasedShortcutKey(
      armedReleaseKeys,
      request.commandStartedAt
    );
    if (bufferedKey) {
      relayTabSwitcherShortcutRelease(bufferedKey);
    }
    return { ok: armedReleaseKeys.length > 0 || Boolean(bufferedKey) };
  }

  const runtimeMessageListener = (request, _sender, sendResponse) => {
    if (request && request.action === 'disarmTabSwitcherShortcutRelease') {
      sendResponse(disarm());
      return;
    }
    const response = arm(request);
    if (response) sendResponse(response);
  };

  if (chromeApi && chromeApi.runtime && chromeApi.runtime.onMessage) {
    chromeApi.runtime.onMessage.addListener(runtimeMessageListener);
  }

  function notifyTabSwitcherShortcutModifierReleased(event) {
    if (!event || event.isTrusted !== true) {
      return;
    }
    rememberTrustedShortcutRelease(event);
    const key = getReleasedShortcutKey(event);
    if (!key) {
      return;
    }
    relayTabSwitcherShortcutRelease(key);
  }

  function handleWindowBlur(event) {
    if (event && event.target && event.target !== window) {
      return;
    }
    recentTrustedKeydownAtByKey.clear();
  }

  window.addEventListener('keydown', rememberTrustedShortcutKeydown, true);
  window.addEventListener('keyup', notifyTabSwitcherShortcutModifierReleased, true);
  window.addEventListener('blur', handleWindowBlur, false);
  window[RUNTIME_KEY] = Object.freeze({
    version: RUNTIME_VERSION,
    arm,
    disarm,
    isAlive() {
      try { return !disposed && Boolean(chromeApi && chromeApi.runtime && chromeApi.runtime.id); }
      catch (error) { return false; }
    },
    cleanup() {
      disposed = true;
      armedReleaseKeys = [];
      window.removeEventListener('keydown', rememberTrustedShortcutKeydown, true);
      window.removeEventListener('keyup', notifyTabSwitcherShortcutModifierReleased, true);
      window.removeEventListener('blur', handleWindowBlur, false);
      if (chromeApi && chromeApi.runtime && chromeApi.runtime.onMessage &&
          typeof chromeApi.runtime.onMessage.removeListener === 'function') {
        try {
          chromeApi.runtime.onMessage.removeListener(runtimeMessageListener);
        } catch (error) {
          // Ignore a listener that belongs to an invalidated extension context.
        }
      }
    }
  });
})();
