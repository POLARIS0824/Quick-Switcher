(function() {
  'use strict';

  const RUNTIME_KEY = '_quickswitch_early_key_capture_2026_unique_';
  if (window[RUNTIME_KEY]) {
    return;
  }
  const chromeApi = typeof chrome !== 'undefined' ? chrome : null;

  function parseShortcut(rawShortcut) {
    const text = String(rawShortcut || '').trim() || 'Alt+Q';
    const hasSymbolModifiers = /[⌥⌃⌘⇧]/.test(text);
    const modifiers = [];
    let trigger = '';
    if (hasSymbolModifiers) {
      Array.from(text).forEach((token) => {
        if (token === '⌥') modifiers.push('Alt');
        else if (token === '⌃') modifiers.push('Control');
        else if (token === '⌘') modifiers.push('Meta');
        else if (token === '⇧') modifiers.push('Shift');
      });
      trigger = text.replace(/[⌥⌃⌘⇧]/g, '').replace(/^\++/, '').trim();
    } else {
      const parts = text.split('+').map((part) => part.trim()).filter(Boolean);
      trigger = parts.length ? parts[parts.length - 1] : '';
      parts.slice(0, -1).forEach((part) => {
        const lower = part.toLowerCase();
        if (lower === 'alt' || lower === 'option') modifiers.push('Alt');
        else if (lower === 'ctrl' || lower === 'control' || lower === 'macctrl') modifiers.push('Control');
        else if (lower === 'command' || lower === 'cmd' || lower === 'meta' || lower === 'super') modifiers.push('Meta');
        else if (lower === 'shift') modifiers.push('Shift');
      });
    }
    const commitModifier = modifiers.find((modifier) => modifier !== 'Shift') || modifiers[0] || 'Alt';
    const modifierFlag = commitModifier === 'Control'
      ? 'ctrlKey'
      : commitModifier === 'Meta'
        ? 'metaKey'
        : commitModifier === 'Shift'
          ? 'shiftKey'
          : 'altKey';
    return {
      releaseKey: commitModifier,
      modifierFlag,
      triggerKey: String(trigger || 'q').trim().toLowerCase()
    };
  }

  let shortcut = parseShortcut('Alt+Q');

  function refreshShortcut() {
    if (!chromeApi || !chromeApi.commands || typeof chromeApi.commands.getAll !== 'function') {
      return;
    }
    try {
      chromeApi.commands.getAll((commands) => {
        void (chromeApi.runtime && chromeApi.runtime.lastError);
        const items = Array.isArray(commands) ? commands : [];
        const command = items.find((item) => item && item.name === 'show-tab-switcher');
        const value = command && typeof command.shortcut === 'string' ? command.shortcut : '';
        if (value) {
          shortcut = parseShortcut(value);
        }
      });
    } catch (error) {
      // Keep the default Alt+Q mapping when the commands API is unavailable.
    }
  }

  function sendMessage(message) {
    if (!chromeApi || !chromeApi.runtime || typeof chromeApi.runtime.sendMessage !== 'function') {
      return;
    }
    try {
      chromeApi.runtime.sendMessage(message, () => {
        void (chromeApi.runtime && chromeApi.runtime.lastError);
      });
    } catch (error) {
      // Ignore stale extension contexts while the popup window is closing.
    }
  }

  function isTriggerKeyup(event) {
    const key = String((event && event.key) || '').trim().toLowerCase();
    if (key && key === shortcut.triggerKey) {
      return true;
    }
    if (key && key !== 'dead' && key !== 'unidentified' && /^[a-z0-9]$/.test(key)) {
      return false;
    }
    const code = String((event && event.code) || '');
    const match = /^Key([A-Z])$/.exec(code) || /^Digit(\d)$/.exec(code);
    return Boolean(match && match[1].toLowerCase() === shortcut.triggerKey);
  }

  function handleKeyup(event) {
    if (!event || event.isTrusted !== true) {
      return;
    }
    const key = String(event.key || '');
    if (key === shortcut.releaseKey) {
      sendMessage({ action: 'notifyTabSwitcherShortcutModifierReleased', key: shortcut.releaseKey });
      return;
    }
    if (isTriggerKeyup(event) && event[shortcut.modifierFlag] === false) {
      sendMessage({ action: 'notifyTabSwitcherShortcutModifierReleased', key: shortcut.releaseKey });
    }
  }

  window.addEventListener('keyup', handleKeyup, true);
  window[RUNTIME_KEY] = Object.freeze({ handleKeyup });
  refreshShortcut();
  sendMessage({ action: 'switcherPopupEarlyReady' });
})();
