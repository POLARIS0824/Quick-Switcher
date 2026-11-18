(function(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  root.QuickSwitchShortcut = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function() {
  'use strict';

  const DEFAULT_SHORTCUT = 'Alt+Q';

  const TRIGGER_KEY_ALIASES_LOWER = Object.freeze({
    comma: ',',
    period: '.',
    slash: '/',
    backslash: '\\',
    return: 'enter',
    esc: 'escape',
    space: ' ',
    spacebar: ' ',
    up: 'arrowup',
    down: 'arrowdown',
    left: 'arrowleft',
    right: 'arrowright',
    pageup: 'pageup',
    pagedown: 'pagedown',
    ins: 'insert',
    del: 'delete'
  });

  const TRIGGER_EVENT_KEY_CANONICAL = Object.freeze({
    comma: ',',
    period: '.',
    slash: '/',
    backslash: '\\',
    return: 'Enter',
    enter: 'Enter',
    esc: 'Escape',
    escape: 'Escape',
    space: ' ',
    spacebar: ' ',
    up: 'ArrowUp',
    arrowup: 'ArrowUp',
    down: 'ArrowDown',
    arrowdown: 'ArrowDown',
    left: 'ArrowLeft',
    arrowleft: 'ArrowLeft',
    right: 'ArrowRight',
    arrowright: 'ArrowRight',
    pageup: 'PageUp',
    pagedown: 'PageDown',
    home: 'Home',
    end: 'End',
    ins: 'Insert',
    insert: 'Insert',
    del: 'Delete',
    delete: 'Delete'
  });

  const PHYSICAL_CODE_ALIASES = Object.freeze({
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
    Slash: '/',
    Space: ' ',
    ArrowUp: 'arrowup',
    ArrowDown: 'arrowdown',
    ArrowLeft: 'arrowleft',
    ArrowRight: 'arrowright',
    PageUp: 'pageup',
    PageDown: 'pagedown',
    Home: 'home',
    End: 'end',
    Insert: 'insert',
    Delete: 'delete'
  });

  function mapModifierToken(token) {
    const lower = String(token || '').trim().toLowerCase();
    if (lower === 'alt' || lower === 'option' || token === '⌥') {
      return { eventKey: 'Alt', flag: 'altKey' };
    }
    if (lower === 'ctrl' || lower === 'control' || lower === 'macctrl' || token === '⌃') {
      return { eventKey: 'Control', flag: 'ctrlKey' };
    }
    if (lower === 'command' || lower === 'cmd' || lower === 'meta' || lower === 'super' || token === '⌘') {
      return { eventKey: 'Meta', flag: 'metaKey' };
    }
    if (lower === 'shift' || token === '⇧') {
      return { eventKey: 'Shift', flag: 'shiftKey' };
    }
    return null;
  }

  function normalizeTriggerKeyLower(value) {
    if (value === ' ') {
      return ' ';
    }
    const key = String(value || '').trim().toLowerCase();
    return TRIGGER_KEY_ALIASES_LOWER[key] || key;
  }

  function normalizeCodeToTriggerKeyLower(value) {
    const code = String(value || '');
    if (/^Key[A-Z]$/.test(code)) {
      return code.slice(3).toLowerCase();
    }
    if (/^Digit\d$/.test(code)) {
      return code.slice(5);
    }
    if (/^Numpad\d$/.test(code)) {
      return code.slice(6);
    }
    if (/^F\d{1,2}$/.test(code)) {
      return code.toLowerCase();
    }
    return PHYSICAL_CODE_ALIASES[code] || '';
  }

  function normalizeModifierOrKeyCode(value) {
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
    return normalizeCodeToTriggerKeyLower(code);
  }

  function tokenizeShortcut(rawShortcut, fallbackShortcut) {
    const shortcutText = String(rawShortcut || '').trim() || String(fallbackShortcut || '').trim();
    if (!shortcutText) {
      return { modifiers: [], rawTrigger: '' };
    }
    const hasSymbolModifiers = /[⌥⌃⌘⇧]/.test(shortcutText);
    if (hasSymbolModifiers) {
      const modifiers = Array.from(shortcutText).map(mapModifierToken).filter(Boolean);
      const rawTrigger = shortcutText.replace(/[⌥⌃⌘⇧]/g, '').replace(/^\++/, '').trim();
      return { modifiers, rawTrigger };
    }
    const parts = shortcutText
      .split('+')
      .map((part) => String(part || '').trim())
      .filter(Boolean);
    if (!parts.length) {
      return { modifiers: [], rawTrigger: '' };
    }
    const rawTrigger = parts[parts.length - 1] || '';
    const modifiers = parts.slice(0, -1).map(mapModifierToken).filter(Boolean);
    return { modifiers, rawTrigger };
  }

  function getShortcutCommitModifierEventKey(shortcut) {
    const { modifiers } = tokenizeShortcut(shortcut, '');
    if (!modifiers.length) {
      return '';
    }
    const primary = modifiers.find((mod) => mod.eventKey !== 'Shift') || modifiers[0];
    return primary ? primary.eventKey : '';
  }

  function getShortcutTriggerEventKey(shortcut) {
    const { rawTrigger } = tokenizeShortcut(shortcut, '');
    if (!rawTrigger) {
      return '';
    }
    const lower = rawTrigger.toLowerCase();
    if (TRIGGER_EVENT_KEY_CANONICAL[lower]) {
      return TRIGGER_EVENT_KEY_CANONICAL[lower];
    }
    if (/^f\d{1,2}$/.test(lower)) {
      return lower.toUpperCase();
    }
    return lower.length === 1 ? lower : rawTrigger;
  }

  function getShortcutReleaseEventKeys(shortcut) {
    const modifierKey = getShortcutCommitModifierEventKey(shortcut);
    return modifierKey ? [modifierKey] : [];
  }

  function parseTabSwitcherShortcut(value) {
    const { modifiers, rawTrigger } = tokenizeShortcut(value, DEFAULT_SHORTCUT);
    const triggerKey = normalizeTriggerKeyLower(rawTrigger || 'Q');
    const commitModifier = modifiers.find((mod) => mod.eventKey !== 'Shift') || modifiers[0] || null;
    return {
      triggerKey,
      commitModifierEventKey: commitModifier ? commitModifier.eventKey : '',
      commitModifierFlag: commitModifier ? commitModifier.flag : '',
      modifierEventKeys: modifiers.map((mod) => mod.eventKey)
    };
  }

  function isTabSwitcherShortcutTriggerEvent(shortcut, event) {
    if (!shortcut || !shortcut.triggerKey || !event) {
      return false;
    }
    const normalizedKey = normalizeTriggerKeyLower(event.key);
    if (normalizedKey && normalizedKey === shortcut.triggerKey) {
      return true;
    }
    // Only fall back to physical key code when event.key is missing, 'Dead'/'Unidentified',
    // or a non-ASCII Option/Alt-composed glyph (e.g. macOS Option+Q -> 'œ' or 'Å'),
    // avoiding false matches on remapped ASCII layouts such as AZERTY or Dvorak.
    const isRemappedAsciiAlphaNum = normalizedKey &&
      normalizedKey !== 'dead' &&
      normalizedKey !== 'unidentified' &&
      /^[a-z0-9]$/.test(normalizedKey);
    if (isRemappedAsciiAlphaNum) {
      return false;
    }
    const normalizedCode = normalizeCodeToTriggerKeyLower(event.code);
    return Boolean(normalizedCode && normalizedCode === shortcut.triggerKey);
  }

  function isTabSwitcherCommitModifierPressed(shortcut, event) {
    return Boolean(shortcut && shortcut.commitModifierFlag && event && event[shortcut.commitModifierFlag] === true);
  }

  return Object.freeze({
    DEFAULT_SHORTCUT,
    normalizeTriggerKeyLower,
    normalizeCodeToTriggerKeyLower,
    normalizeModifierOrKeyCode,
    getShortcutCommitModifierEventKey,
    getShortcutTriggerEventKey,
    getShortcutReleaseEventKeys,
    parseTabSwitcherShortcut,
    isTabSwitcherShortcutTriggerEvent,
    isTabSwitcherCommitModifierPressed
  });
});
