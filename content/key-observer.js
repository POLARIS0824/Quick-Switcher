(function() {
  const RUNTIME_KEY = '_quickswitch_shortcut_key_observer_2026_unique_';
  const RUNTIME_VERSION = 2;
  const chromeApi = typeof chrome !== 'undefined' ? chrome : null;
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
  const MODIFIER_NAMES = ['Alt', 'Control', 'Meta', 'Shift'];
  const recentKeydownAt = [0, 0, 0, 0];
  const recentReleaseAt = [0, 0, 0, 0];
  let pendingKeydownMask = 0;
  let armedModifierMask = 0;
  let armedModifierSlots = [];

  function resolveModifierSlotFromKey(key) {
    if (key === 'Alt') {
      return 0;
    }
    if (key === 'Control') {
      return 1;
    }
    if (key === 'Meta') {
      return 2;
    }
    if (key === 'Shift') {
      return 3;
    }
    return -1;
  }

  function resolveModifierSlotFromCode(code) {
    if (code === 'AltLeft' || code === 'AltRight') {
      return 0;
    }
    if (code === 'ControlLeft' || code === 'ControlRight') {
      return 1;
    }
    if (code === 'MetaLeft' || code === 'MetaRight') {
      return 2;
    }
    if (code === 'ShiftLeft' || code === 'ShiftRight') {
      return 3;
    }
    return -1;
  }

  function rememberTrustedShortcutKeydown(event) {
    if (!event || event.isTrusted !== true || event.isComposing || event.repeat) {
      return;
    }
    const keySlot = resolveModifierSlotFromKey(event.key);
    const codeSlot = resolveModifierSlotFromCode(event.code);
    let mask = 0;
    if (keySlot !== -1) {
      mask |= (1 << keySlot);
    }
    if (codeSlot !== -1) {
      mask |= (1 << codeSlot);
    }
    if (event.altKey) {
      mask |= 1;
    }
    if (event.ctrlKey) {
      mask |= 2;
    }
    if (event.metaKey) {
      mask |= 4;
    }
    if (event.shiftKey) {
      mask |= 8;
    }
    if (mask === 0) {
      return;
    }
    const pressedAt = Date.now();
    if (mask & 1) {
      recentKeydownAt[0] = pressedAt;
    }
    if (mask & 2) {
      recentKeydownAt[1] = pressedAt;
    }
    if (mask & 4) {
      recentKeydownAt[2] = pressedAt;
    }
    if (mask & 8) {
      recentKeydownAt[3] = pressedAt;
    }
    pendingKeydownMask |= mask;
  }

  function getReleasedShortcutKey(event, keySlot, codeSlot) {
    if (keySlot !== -1 && (armedModifierMask & (1 << keySlot))) {
      return MODIFIER_NAMES[keySlot];
    }
    if (codeSlot !== -1 && (armedModifierMask & (1 << codeSlot))) {
      return MODIFIER_NAMES[codeSlot];
    }
    if (event) {
      if (event.altKey === false && (armedModifierMask & 1)) {
        return 'Alt';
      }
      if (event.ctrlKey === false && (armedModifierMask & 2)) {
        return 'Control';
      }
      if (event.metaKey === false && (armedModifierMask & 4)) {
        return 'Meta';
      }
      if (event.shiftKey === false && (armedModifierMask & 8)) {
        return 'Shift';
      }
    }
    return '';
  }

  function recordDirectModifierRelease(slot, releasedAt) {
    const keydownAt = recentKeydownAt[slot];
    if (keydownAt > 0 && (releasedAt - keydownAt) > RELEASE_REPLAY_WINDOW_MS) {
      recentKeydownAt[slot] = 0;
    }
    recentReleaseAt[slot] = releasedAt;
    pendingKeydownMask &= ~(1 << slot);
  }

  function inferModifierRelease(slot, flagValue, releasedAt) {
    if (flagValue !== false) {
      return;
    }
    const keydownAt = recentKeydownAt[slot];
    const lastReleasedAt = recentReleaseAt[slot];
    if (keydownAt > 0) {
      if ((releasedAt - keydownAt) > RELEASE_REPLAY_WINDOW_MS) {
        recentKeydownAt[slot] = 0;
      } else if (keydownAt > lastReleasedAt) {
        recentReleaseAt[slot] = releasedAt;
      }
    }
    pendingKeydownMask &= ~(1 << slot);
  }

  function rememberTrustedShortcutRelease(event, keySlot, codeSlot) {
    if (keySlot === -1 && codeSlot === -1 && pendingKeydownMask === 0) {
      return;
    }
    const releasedAt = Date.now();
    if (keySlot !== -1) {
      recordDirectModifierRelease(keySlot, releasedAt);
    }
    if (codeSlot !== -1 && codeSlot !== keySlot) {
      recordDirectModifierRelease(codeSlot, releasedAt);
    }
    if (!event || pendingKeydownMask === 0) {
      return;
    }
    // Only infer a modifier release when its keydown is newer than its last recorded release
    // and still within the replay window.
    if (pendingKeydownMask & 1) {
      inferModifierRelease(0, event.altKey, releasedAt);
    }
    if (pendingKeydownMask & 2) {
      inferModifierRelease(1, event.ctrlKey, releasedAt);
    }
    if (pendingKeydownMask & 4) {
      inferModifierRelease(2, event.metaKey, releasedAt);
    }
    if (pendingKeydownMask & 8) {
      inferModifierRelease(3, event.shiftKey, releasedAt);
    }
  }

  function getBufferedReleasedShortcutKey(slots, commandStartedAt) {
    const startedAt = Number(commandStartedAt);
    if (!Number.isFinite(startedAt) || startedAt <= 0 || slots.length === 0) {
      return '';
    }
    const now = Date.now();
    for (let i = 0; i < slots.length; i += 1) {
      const slot = slots[i];
      const observedAt = recentReleaseAt[slot];
      if (observedAt <= 0 || (now - observedAt) > RELEASE_REPLAY_WINDOW_MS) {
        continue;
      }
      const keydownAt = recentKeydownAt[slot];
      if (observedAt >= startedAt) {
        if (keydownAt > 0 && keydownAt > observedAt) {
          continue;
        }
        return MODIFIER_NAMES[slot];
      }
      const isRecentDrift = (startedAt - observedAt) <= PRE_COMMAND_RELEASE_MAX_DRIFT_MS;
      if (!isRecentDrift) {
        continue;
      }
      if (keydownAt > 0) {
        if (keydownAt <= observedAt && (observedAt - keydownAt) <= RELEASE_REPLAY_WINDOW_MS) {
          return MODIFIER_NAMES[slot];
        }
        continue;
      }
      return MODIFIER_NAMES[slot];
    }
    return '';
  }

  function disarm() {
    armedModifierMask = 0;
    armedModifierSlots = [];
    return { ok: true };
  }

  function relayTabSwitcherShortcutRelease(key) {
    const slot = resolveModifierSlotFromKey(key);
    if (slot === -1) {
      return;
    }
    armedModifierMask = 0;
    armedModifierSlots = [];
    recentKeydownAt[slot] = 0;
    recentReleaseAt[slot] = 0;
    pendingKeydownMask &= ~(1 << slot);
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
    const rawKeys = Array.isArray(request.keys) ? request.keys : [request.key];
    const bufferedOnly = request.bufferedOnly === true;
    let nextMask = 0;
    const nextSlots = [];
    for (let i = 0; i < rawKeys.length; i += 1) {
      const rawKey = rawKeys[i];
      let slot = resolveModifierSlotFromKey(rawKey);
      if (slot === -1) {
        slot = resolveModifierSlotFromCode(rawKey);
      }
      if (slot !== -1 && !(nextMask & (1 << slot))) {
        nextMask |= (1 << slot);
        nextSlots.push(slot);
      }
    }
    if (bufferedOnly) {
      armedModifierMask = 0;
      armedModifierSlots = [];
    } else {
      armedModifierMask = nextMask;
      armedModifierSlots = nextSlots;
    }
    const bufferedKey = getBufferedReleasedShortcutKey(
      nextSlots,
      request.commandStartedAt
    );
    if (bufferedKey) {
      relayTabSwitcherShortcutRelease(bufferedKey);
    }
    return { ok: nextSlots.length > 0 || Boolean(bufferedKey) };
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
    const keySlot = resolveModifierSlotFromKey(event.key);
    const codeSlot = resolveModifierSlotFromCode(event.code);
    if (keySlot === -1 && codeSlot === -1 && armedModifierMask === 0 && pendingKeydownMask === 0) {
      return;
    }
    rememberTrustedShortcutRelease(event, keySlot, codeSlot);
    if (armedModifierMask === 0) {
      return;
    }
    const key = getReleasedShortcutKey(event, keySlot, codeSlot);
    if (!key) {
      return;
    }
    relayTabSwitcherShortcutRelease(key);
  }

  function handleWindowBlur(event) {
    if (event && event.target && event.target !== window) {
      return;
    }
    recentKeydownAt[0] = 0;
    recentKeydownAt[1] = 0;
    recentKeydownAt[2] = 0;
    recentKeydownAt[3] = 0;
    pendingKeydownMask = 0;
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
      armedModifierMask = 0;
      armedModifierSlots = [];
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
