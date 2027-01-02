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
  root.QuickSwitchPanelCore = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function(sharedShortcut) {
  function clampSelectedIndex(index, length) {
    if (length <= 0) {
      return 0;
    }
    const normalized = Number.isFinite(Number(index)) ? Number(index) : 0;
    return ((normalized % length) + length) % length;
  }

  function calculateNextRowIndex(currentIndex, direction, length, columns) {
    const count = Math.trunc(Number(length));
    const current = Math.trunc(Number(currentIndex));
    const dir = Math.trunc(Number(direction));
    const cols = Math.max(1, Math.trunc(Number(columns)) || 5);
    if (!Number.isFinite(count) || count <= 0 || !Number.isFinite(current) || current < 0 || current >= count) {
      return 0;
    }
    if (dir === 0) {
      return current;
    }
    const totalRows = Math.ceil(count / cols);
    if (totalRows <= 1) {
      return current;
    }
    const currentRow = Math.floor(current / cols);
    const targetRow = currentRow + (dir > 0 ? 1 : -1);
    if (targetRow < 0 || targetRow >= totalRows) {
      return current;
    }
    const targetStart = targetRow * cols;
    const targetEnd = Math.min(count - 1, (targetRow + 1) * cols - 1);
    const targetCount = targetEnd - targetStart + 1;

    const currentStart = currentRow * cols;
    const currentEnd = Math.min(count - 1, (currentRow + 1) * cols - 1);
    const currentCount = currentEnd - currentStart + 1;

    const colInCurrentRow = current - currentStart;
    const currentX = colInCurrentRow + (cols - currentCount) / 2;
    const centerMid = (cols - 1) / 2;

    let bestIndex = targetStart;
    let minDiff = Infinity;
    for (let k = 0; k < targetCount; k += 1) {
      const candidateIndex = targetStart + k;
      const candidateX = k + (cols - targetCount) / 2;
      const diff = Math.abs(candidateX - currentX);
      const isCloser = currentX > centerMid ? diff <= minDiff : diff < minDiff;
      if (isCloser) {
        minDiff = diff;
        bestIndex = candidateIndex;
      }
    }
    return bestIndex;
  }

  function nextSelectedIndexAfterRemoval(removedIndex, selectedIndex, length) {
    if (length <= 0) {
      return 0;
    }
    const removed = Math.trunc(Number(removedIndex));
    const selected = Math.trunc(Number(selectedIndex));
    if (!Number.isFinite(removed) || !Number.isFinite(selected)) {
      return clampSelectedIndex(selected, length);
    }
    if (removed < selected) {
      return clampSelectedIndex(selected - 1, length);
    }
    if (removed === selected) {
      return Math.max(0, Math.min(selected, length - 1));
    }
    return clampSelectedIndex(selected, length);
  }

  function normalizeAdvanceOffset(value) {
    const offset = Math.trunc(Number(value));
    return Number.isFinite(offset) && offset !== 0 ? offset : 1;
  }

  function fallbackNormalizeTriggerKey(value) {
    const key = String(value || '').trim().toLowerCase();
    const aliases = {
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
      right: 'arrowright'
    };
    return aliases[key] || key;
  }

  function fallbackNormalizeCode(value) {
    const code = String(value || '');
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

  function fallbackGetModifier(value) {
    const token = String(value || '').trim().toLowerCase();
    if (token === 'alt' || token === 'option') {
      return { eventKey: 'Alt', flag: 'altKey' };
    }
    if (token === 'ctrl' || token === 'control' || token === 'macctrl') {
      return { eventKey: 'Control', flag: 'ctrlKey' };
    }
    if (token === 'command' || token === 'cmd' || token === 'meta' || token === 'super') {
      return { eventKey: 'Meta', flag: 'metaKey' };
    }
    if (token === 'shift') {
      return { eventKey: 'Shift', flag: 'shiftKey' };
    }
    return null;
  }

  function fallbackParseShortcut(value) {
    const shortcutText = String(value || 'Alt+Q').trim();
    const parts = shortcutText
      .split('+')
      .map((part) => String(part || '').trim())
      .filter(Boolean);
    const hasSymbolModifiers = /[⌥⌃⌘⇧]/.test(shortcutText);
    const symbolTrigger = hasSymbolModifiers
      ? shortcutText.replace(/[⌥⌃⌘⇧]/g, '').replace(/^\++/, '').trim()
      : '';
    const triggerKey = fallbackNormalizeTriggerKey(symbolTrigger || parts.pop() || 'Q');
    const modifiers = hasSymbolModifiers
      ? Array.from(shortcutText).map((token) => {
        if (token === '⌥') return { eventKey: 'Alt', flag: 'altKey' };
        if (token === '⌃') return { eventKey: 'Control', flag: 'ctrlKey' };
        if (token === '⌘') return { eventKey: 'Meta', flag: 'metaKey' };
        if (token === '⇧') return { eventKey: 'Shift', flag: 'shiftKey' };
        return null;
      }).filter(Boolean)
      : parts.map(fallbackGetModifier).filter(Boolean);
    const commitModifier = modifiers.find((modifier) => modifier.eventKey !== 'Shift') || modifiers[0] || null;
    return {
      triggerKey,
      commitModifierEventKey: commitModifier ? commitModifier.eventKey : '',
      commitModifierFlag: commitModifier ? commitModifier.flag : ''
    };
  }

  const normalizeTabSwitcherShortcutKey = sharedShortcut && typeof sharedShortcut.normalizeTriggerKeyLower === 'function'
    ? sharedShortcut.normalizeTriggerKeyLower
    : fallbackNormalizeTriggerKey;

  const normalizeTabSwitcherShortcutCode = sharedShortcut && typeof sharedShortcut.normalizeCodeToTriggerKeyLower === 'function'
    ? sharedShortcut.normalizeCodeToTriggerKeyLower
    : fallbackNormalizeCode;

  const parseTabSwitcherShortcut = sharedShortcut && typeof sharedShortcut.parseTabSwitcherShortcut === 'function'
    ? (value) => {
      const parsed = sharedShortcut.parseTabSwitcherShortcut(value);
      return {
        triggerKey: parsed.triggerKey,
        commitModifierEventKey: parsed.commitModifierEventKey,
        commitModifierFlag: parsed.commitModifierFlag
      };
    }
    : fallbackParseShortcut;

  const isTabSwitcherShortcutTriggerEvent = sharedShortcut && typeof sharedShortcut.isTabSwitcherShortcutTriggerEvent === 'function'
    ? sharedShortcut.isTabSwitcherShortcutTriggerEvent
    : function fallbackIsTrigger(shortcut, event) {
      if (!shortcut || !shortcut.triggerKey || !event) return false;
      const normKey = normalizeTabSwitcherShortcutKey(event.key);
      if (normKey && normKey === shortcut.triggerKey) return true;
      if (normKey && normKey !== 'dead' && normKey !== 'unidentified' && /^[a-z0-9]$/.test(normKey)) {
        return false;
      }
      const normCode = normalizeTabSwitcherShortcutCode(event.code);
      return Boolean(normCode && normCode === shortcut.triggerKey);
    };

  const isTabSwitcherCommitModifierPressed = sharedShortcut && typeof sharedShortcut.isTabSwitcherCommitModifierPressed === 'function'
    ? sharedShortcut.isTabSwitcherCommitModifierPressed
    : function fallbackIsModifierPressed(shortcut, event) {
      return Boolean(shortcut && shortcut.commitModifierFlag && event && event[shortcut.commitModifierFlag] === true);
    };

  function createShortcutSuppressor(shortcut, initiallySuppressed) {
    let suppressed = initiallySuppressed === true;
    return Object.freeze({
      get suppressed() {
        return suppressed;
      },
      shouldSwallowTriggerKeydown(event) {
        return suppressed === true && isTabSwitcherCommitModifierPressed(shortcut, event);
      },
      markTriggerKeyup() {
        suppressed = false;
      },
      markTriggerAdvanced() {
        suppressed = false;
      },
      markExternalAdvance() {
        suppressed = false;
      }
    });
  }

  return Object.freeze({
    clampSelectedIndex,
    calculateNextRowIndex,
    nextSelectedIndexAfterRemoval,
    normalizeAdvanceOffset,
    normalizeTabSwitcherShortcutKey,
    normalizeTabSwitcherShortcutCode,
    parseTabSwitcherShortcut,
    isTabSwitcherShortcutTriggerEvent,
    isTabSwitcherCommitModifierPressed,
    createShortcutSuppressor
  });
});

(function() {
  'use strict';

  if (typeof window === 'undefined' || typeof document === 'undefined' || !document.documentElement) {
    return;
  }

  const HOST_ID = '_quickswitch_tab_switcher_host_2026_unique_';
  const HOST_STATE_KEY = '_quickswitchTabSwitcherHostState_2026_unique_';
  const PANEL_ID = '_quickswitch_tab_switcher_panel_2026_unique_';
  const PANEL_CORE = globalThis.QuickSwitchPanelCore || {};
  const clampSelectedIndex = PANEL_CORE.clampSelectedIndex || ((index, length) => (length <= 0 ? 0 : Math.max(0, Math.min(length - 1, Number(index) || 0))));
  const calculateNextRowIndex = PANEL_CORE.calculateNextRowIndex || ((current) => current);
  const nextSelectedIndexAfterRemoval = PANEL_CORE.nextSelectedIndexAfterRemoval ||
    ((removedIndex, selectedIndex, length) => {
      if (length <= 0) return 0;
      if (removedIndex < selectedIndex) return clampSelectedIndex(selectedIndex - 1, length);
      if (removedIndex === selectedIndex) return Math.max(0, Math.min(selectedIndex, length - 1));
      return clampSelectedIndex(selectedIndex, length);
    });
  const normalizeAdvanceOffset = PANEL_CORE.normalizeAdvanceOffset || (() => 1);
  const parseTabSwitcherShortcut = PANEL_CORE.parseTabSwitcherShortcut || (() => ({ triggerKey: 'q', commitModifierEventKey: 'Alt', commitModifierFlag: 'altKey' }));
  const isTabSwitcherShortcutTriggerEvent = PANEL_CORE.isTabSwitcherShortcutTriggerEvent || (() => false);
  const isTabSwitcherCommitModifierPressed = PANEL_CORE.isTabSwitcherCommitModifierPressed || (() => false);
  const createShortcutSuppressor = PANEL_CORE.createShortcutSuppressor || null;
  const chromeApi = typeof chrome !== 'undefined' ? chrome : null;

  const PANEL_MESSAGES = Object.freeze({
    en: Object.freeze({
      tab_switcher_title: 'Recent tabs',
      tab_switcher_untitled: 'Untitled',
      tab_switcher_favicon_alt: 'Site icon',
      tab_switcher_close_tab: 'Close tab',
      tab_switcher_close_tab_named: 'Close tab: {title}',
      tab_switcher_tab_closed_singular: 'Closed tab: {title}. {count} tab remaining.',
      tab_switcher_tab_closed_plural: 'Closed tab: {title}. {count} tabs remaining.'
    }),
    zh: Object.freeze({
      tab_switcher_title: '最近使用的标签页',
      tab_switcher_untitled: '无标题',
      tab_switcher_favicon_alt: '站点图标',
      tab_switcher_close_tab: '关闭标签页',
      tab_switcher_close_tab_named: '关闭标签页：{title}',
      tab_switcher_tab_closed_singular: '已关闭标签页：{title}。剩余 {count} 个标签页。',
      tab_switcher_tab_closed_plural: '已关闭标签页：{title}。剩余 {count} 个标签页。'
    })
  });
  const INLINE_PLACEHOLDER_ICON_SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96">'
    + '<circle cx="48" cy="48" r="40" fill="#ea4335"/>'
    + '<path d="M48 48 L82.64 28 A40 40 0 0 1 48 88 Z" fill="#fbbc05"/>'
    + '<path d="M48 48 L48 88 A40 40 0 0 1 13.36 28 Z" fill="#34a853"/>'
    + '<path d="M48 48 L82.64 28 M48 48 L48 88 M48 48 L13.36 28" stroke="#ffffff" stroke-width="4.5"/>'
    + '<circle cx="48" cy="48" r="15" fill="#ffffff"/>'
    + '<circle cx="48" cy="48" r="11" fill="#4285f4"/>'
    + '</svg>';

  const INLINE_PLACEHOLDER_ICON_DATA_URL = 'data:image/svg+xml,' + encodeURIComponent(INLINE_PLACEHOLDER_ICON_SVG);

  function getFaviconPlaceholderUrl() {
    return INLINE_PLACEHOLDER_ICON_DATA_URL;
  }

  function applyFaviconImageFallback(img) {
    const stage = Number(img.dataset.faviconFallbackStage || '0');
    if (stage < 1) {
      img.dataset.faviconFallbackStage = '1';
      img.src = getFaviconPlaceholderUrl();
      return;
    }
    img.dataset.broken = 'true';
    img.removeAttribute('src');
  }

  function resolvePanelLocale(uiLanguage) {
    if (uiLanguage === 'zh' || uiLanguage === 'en') {
      return uiLanguage;
    }
    const language = String((typeof navigator !== 'undefined' && navigator.language) || '').toLowerCase();
    return language.indexOf('zh') === 0 ? 'zh' : 'en';
  }

  const switcherThemeMediaQuery = typeof window.matchMedia === 'function'
    ? window.matchMedia('(prefers-color-scheme: dark)')
    : null;

  function sanitizeText(value, fallback) {
    const text = String(value || '').replace(/\s+/g, ' ').trim();
    return text || fallback || '';
  }

  function getHostLabel(url) {
    try {
      return new URL(url).hostname.replace(/^www\./i, '');
    } catch (error) {
      return '';
    }
  }

  function getHostRegistry() {
    const state = window[HOST_STATE_KEY];
    return state && typeof state === 'object' ? state : null;
  }

  function getOrCreateHostRegistry() {
    let state = getHostRegistry();
    if (!state) {
      state = {
        activeHost: null,
        closing: false,
        ownedHosts: typeof WeakSet === 'function' ? new WeakSet() : null
      };
      window[HOST_STATE_KEY] = state;
    } else if (!state.ownedHosts && typeof WeakSet === 'function') {
      state.ownedHosts = new WeakSet();
    }
    return state;
  }

  function isOwnedHost(element) {
    if (!element || typeof element !== 'object') {
      return false;
    }
    const state = getHostRegistry();
    if (!state) {
      return false;
    }
    if (state.ownedHosts && typeof state.ownedHosts.has === 'function') {
      return state.ownedHosts.has(element);
    }
    return state.activeHost === element;
  }

  function isHostConnected(host) {
    if (!host || typeof host !== 'object') {
      return false;
    }
    if (typeof host.isConnected === 'boolean') {
      return host.isConnected;
    }
    return Boolean(host.parentNode);
  }

  function registerOwnedHost(host) {
    const state = getOrCreateHostRegistry();
    if (state.ownedHosts && typeof state.ownedHosts.add === 'function') {
      state.ownedHosts.add(host);
    }
    state.activeHost = host;
    state.closing = false;
  }

  function markOwnedHostClosing(host) {
    const state = getHostRegistry();
    if (state && state.activeHost === host) {
      state.closing = true;
    }
  }

  function clearOwnedHost(host) {
    const state = getHostRegistry();
    if (state && (!host || state.activeHost === host)) {
      state.activeHost = null;
      state.closing = false;
    }
  }

  function getActiveOwnedHostInfo() {
    const state = getHostRegistry();
    if (!state || !state.activeHost || !isOwnedHost(state.activeHost)) {
      return { host: null, closing: false };
    }
    return {
      host: state.activeHost,
      closing: state.closing === true
    };
  }

  function getConnectedOwnedHostInfo() {
    const info = getActiveOwnedHostInfo();
    if (!info.host || !isHostConnected(info.host)) {
      return { host: null, closing: false };
    }
    return info;
  }

  function cleanupAndRemoveExistingHost(existingHost) {
    if (!existingHost || !isOwnedHost(existingHost)) {
      return;
    }
    clearOwnedHost(existingHost);
    const cleanup = existingHost._quickswitchTabSwitcherCleanup;
    if (typeof cleanup === 'function') {
      cleanup();
    }
    existingHost.remove();
  }

  function handleExistingSwitcher(context) {
    const { host: existingHost, closing } = getActiveOwnedHostInfo();
    if (!existingHost) {
      return false;
    }
    if (!isHostConnected(existingHost)) {
      cleanupAndRemoveExistingHost(existingHost);
      return false;
    }
    // Never swallow a fresh open command into a dying host that is mid-fade-out!
    if (closing) {
      cleanupAndRemoveExistingHost(existingHost);
      return false;
    }
    if (context && context.advanceOnExisting === true && typeof existingHost._quickswitchTabSwitcherAdvance === 'function') {
      if (existingHost._quickswitchTabSwitcherAdvance() === true) {
        return true;
      }
      cleanupAndRemoveExistingHost(existingHost);
      return false;
    }
    cleanupAndRemoveExistingHost(existingHost);
    return true;
  }

  function updateOpenSwitcherThumbnailFromMessage(request) {
    const { host } = getConnectedOwnedHostInfo();
    if (!host || typeof host._quickswitchTabSwitcherUpdateThumbnail !== 'function') {
      return { ok: false, reason: 'tab_switcher_host_missing' };
    }
    return host._quickswitchTabSwitcherUpdateThumbnail(request) || { ok: true };
  }

  function updateOpenSwitcherFaviconsFromMessage(request) {
    const { host } = getConnectedOwnedHostInfo();
    if (!host || typeof host._quickswitchTabSwitcherUpdateFavicons !== 'function') {
      return { ok: false, reason: 'tab_switcher_host_missing' };
    }
    return host._quickswitchTabSwitcherUpdateFavicons(request) || { ok: true };
  }

  function advanceOpenSwitcherFromMessage(request) {
    const { host, closing } = getConnectedOwnedHostInfo();
    if (!host || closing || typeof host._quickswitchTabSwitcherAdvance !== 'function') {
      return {
        ok: true,
        open: false,
        advanced: false,
        suppressed: false
      };
    }
    const didAdvance = host._quickswitchTabSwitcherAdvance(request && request.offset);
    return {
      ok: true,
      open: didAdvance === true,
      advanced: didAdvance === true,
      suppressed: didAdvance === false
    };
  }

  function commitOpenSwitcherFromShortcutReleaseMessage() {
    const { host } = getConnectedOwnedHostInfo();
    if (!host || typeof host._quickswitchTabSwitcherCommitFromShortcutRelease !== 'function') {
      return { ok: false, committed: false };
    }
    return {
      ok: true,
      committed: host._quickswitchTabSwitcherCommitFromShortcutRelease() === true
    };
  }

  function openSwitcherFromMessage(request) {
    const toggle = window._quickswitch_toggleTabSwitcher_2026_unique_;
    if (typeof toggle !== 'function') {
      return { ok: false, reason: 'tab_switcher_missing' };
    }
    const result = toggle(request && request.context);
    return result && typeof result === 'object'
      ? result
      : { ok: true };
  }

  function handleTabSwitcherHostMessage(request) {
    if (!request) return null;
    switch (request.action) {
      case 'updateTabSwitcherThumbnail': return updateOpenSwitcherThumbnailFromMessage(request);
      case 'updateTabSwitcherFavicons': return updateOpenSwitcherFaviconsFromMessage(request);
      case 'advanceOpenTabSwitcherFromCommand': return advanceOpenSwitcherFromMessage(request);
      case 'commitOpenTabSwitcherFromShortcutRelease': return commitOpenSwitcherFromShortcutReleaseMessage();
      case 'openTabSwitcherFromCommand': return openSwitcherFromMessage(request);
      case 'getOpenTabSwitcherState': {
        const { host, closing } = getConnectedOwnedHostInfo();
        return { ok: true, open: Boolean(host && !closing) };
      }
      case 'setTabSwitcherCaptureVisibility': {
        const guard = globalThis.QuickSwitchCaptureGuard;
        return guard ? guard.setCaptureVisibilityInPage(Boolean(request.hidden), HOST_ID,
          request.captureToken, Boolean(request.skipIfOpen)) : { ok: false, reason: 'capture-guard-unavailable' };
      }
      default: return null;
    }
  }
  window._quickswitch_handleTabSwitcherHostMessage_2026_unique_ = handleTabSwitcherHostMessage;

  if (chromeApi && chromeApi.runtime && chromeApi.runtime.onMessage) {
    const previousRuntimeMessageListener =
      window._quickswitch_tab_switcher_runtime_message_listener_2026_unique_;
    if (typeof previousRuntimeMessageListener === 'function' &&
        typeof chromeApi.runtime.onMessage.removeListener === 'function') {
      try {
        chromeApi.runtime.onMessage.removeListener(previousRuntimeMessageListener);
      } catch (error) {
        // The previous extension context may have been invalidated after a reload.
      }
    }
    const runtimeMessageListener = (request, _sender, sendResponse) => {
      const response = handleTabSwitcherHostMessage(request);
      if (response) sendResponse(response);
    };
    window._quickswitch_tab_switcher_runtime_message_listener_2026_unique_ =
      runtimeMessageListener;
    chromeApi.runtime.onMessage.addListener(runtimeMessageListener);
  }

  function getThumbnailStatus(tab, thumbnail) {
    const status = String(tab && tab.thumbnailStatus ? tab.thumbnailStatus : '').trim().toLowerCase();
    if (status === 'ok' ||
        status === 'pending' ||
        status === 'failed' ||
        status === 'restricted' ||
        status === 'stale') {
      return status;
    }
    return thumbnail && thumbnail.startsWith('data:image/') ? 'ok' : 'missing';
  }

  function normalizeAccentCss(value) {
    if (!Array.isArray(value) || value.length !== 3) {
      return '';
    }
    const rgb = value.map((channel) => Math.round(Number(channel)));
    if (!rgb.every((channel) => Number.isFinite(channel) && channel >= 0 && channel <= 255)) {
      return '';
    }
    return `rgb(${rgb[0]}, ${rgb[1]}, ${rgb[2]})`;
  }

  function parseSwitcherCssColor(color) {
    if (!color || typeof color !== 'string') {
      return null;
    }
    const trimmed = color.trim().toLowerCase();
    if (!trimmed || trimmed === 'transparent') {
      return null;
    }
    if (trimmed.startsWith('#')) {
      const hex = trimmed.slice(1);
      if (hex.length === 3) {
        const channels = hex.split('').map((value) => parseInt(value + value, 16));
        return channels.every((value) => Number.isFinite(value)) ? channels : null;
      }
      if (hex.length === 6) {
        const channels = [hex.slice(0, 2), hex.slice(2, 4), hex.slice(4, 6)]
          .map((value) => parseInt(value, 16));
        return channels.every((value) => Number.isFinite(value)) ? channels : null;
      }
      return null;
    }
    const functionMatch = trimmed.match(/^rgba?\(([\s\S]+)\)$/);
    if (!functionMatch) {
      return null;
    }
    const parts = functionMatch[1]
      .replace(/\//g, ' ')
      .replace(/,/g, ' ')
      .split(/\s+/)
      .filter(Boolean);
    if (parts.length < 3) {
      return null;
    }
    const channels = parts.slice(0, 3).map((part) => {
      if (part.endsWith('%')) {
        return Math.round(Number(part.slice(0, -1)) * 2.55);
      }
      return Math.round(Number(part));
    });
    const alpha = parts.length >= 4 ? Number(parts[3]) : 1;
    if (!channels.every((value) => Number.isFinite(value)) ||
        !Number.isFinite(alpha) ||
        alpha <= 0) {
      return null;
    }
    return channels.map((value) => Math.max(0, Math.min(255, value)));
  }

  function getSwitcherLuminance(rgb) {
    const [red, green, blue] = rgb.map((value) => {
      const channel = value / 255;
      return channel <= 0.03928 ? channel / 12.92 : Math.pow((channel + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
  }

  function getSystemSwitcherTheme() {
    return switcherThemeMediaQuery && switcherThemeMediaQuery.matches ? 'dark' : 'light';
  }

  function themeFromSwitcherColor(color) {
    const rgb = parseSwitcherCssColor(color);
    if (!rgb || rgb.length !== 3) {
      return null;
    }
    return getSwitcherLuminance(rgb) < 0.42 ? 'dark' : 'light';
  }

  function isYouTubeDomain() {
    const hostname = String(
      (window && window.location && window.location.hostname) || ''
    ).trim().toLowerCase().replace(/\.+$/, '');
    return hostname === 'youtube.com' ||
      hostname.endsWith('.youtube.com') ||
      hostname === 'youtube-nocookie.com' ||
      hostname.endsWith('.youtube-nocookie.com');
  }

  function hasYouTubeDarkRoot(body) {
    const bodyChildren = body && body.children;
    if (bodyChildren && typeof bodyChildren.length === 'number') {
      for (let i = 0; i < bodyChildren.length; i += 1) {
        const child = bodyChildren[i];
        const tagName = child && child.tagName ? String(child.tagName).toUpperCase() : '';
        if ((tagName === 'YTD-APP' || tagName === 'YTM-APP') &&
            typeof child.hasAttribute === 'function' &&
            child.hasAttribute('dark')) {
          return true;
        }
      }
    }
    if (isYouTubeDomain() && typeof document.querySelector === 'function') {
      return Boolean(document.querySelector('ytd-app[dark], ytm-app[dark]'));
    }
    return false;
  }

  function findHeadThemeMetas() {
    const head = document.head;
    if (!head) {
      return { themeColorMeta: null, colorSchemeMeta: null };
    }
    let themeColorMeta = null;
    let colorSchemeMeta = null;
    const headChildren = head.children;
    if (headChildren && typeof headChildren.length === 'number') {
      for (let i = 0; i < headChildren.length; i += 1) {
        const child = headChildren[i];
        if (!child || String(child.tagName || '').toUpperCase() !== 'META') {
          continue;
        }
        const name = typeof child.getAttribute === 'function'
          ? String(child.getAttribute('name') || '').trim().toLowerCase()
          : '';
        if (!themeColorMeta && name === 'theme-color') {
          themeColorMeta = child;
        } else if (!colorSchemeMeta && name === 'color-scheme') {
          colorSchemeMeta = child;
        }
        if (themeColorMeta && colorSchemeMeta) {
          break;
        }
      }
      return { themeColorMeta, colorSchemeMeta };
    }
    if (typeof head.querySelector === 'function') {
      themeColorMeta = head.querySelector('meta[name="theme-color"]');
      colorSchemeMeta = head.querySelector('meta[name="color-scheme"]');
    }
    return { themeColorMeta, colorSchemeMeta };
  }

  function detectSwitcherPageTheme() {
    const docEl = document.documentElement;
    const body = document.body;
    if (!docEl) {
      return null;
    }
    if (docEl.hasAttribute('dark') || (body && body.hasAttribute('dark'))) {
      return 'dark';
    }
    if (docEl.hasAttribute('light') || (body && body.hasAttribute('light'))) {
      return 'light';
    }
    const attrCandidates = [
      docEl.getAttribute('data-theme'),
      docEl.getAttribute('data-color-scheme'),
      docEl.getAttribute('data-color-mode'),
      docEl.getAttribute('data-mode'),
      docEl.getAttribute('data-appearance'),
      docEl.getAttribute('color-scheme'),
      docEl.getAttribute('theme'),
      docEl.getAttribute('data-bs-theme'),
      body ? body.getAttribute('data-theme') : null,
      body ? body.getAttribute('data-color-scheme') : null,
      body ? body.getAttribute('data-color-mode') : null,
      body ? body.getAttribute('data-mode') : null,
      body ? body.getAttribute('data-appearance') : null,
      body ? body.getAttribute('color-scheme') : null,
      body ? body.getAttribute('theme') : null,
      body ? body.getAttribute('data-bs-theme') : null
    ];
    for (let i = 0; i < attrCandidates.length; i += 1) {
      const value = String(attrCandidates[i] || '').toLowerCase();
      if (!value) {
        continue;
      }
      if (value.includes('dark') ||
          value.includes('night') ||
          value === '1' ||
          value === 'true' ||
          value === 'on') {
        return 'dark';
      }
      if (value.includes('light') ||
          value.includes('day') ||
          value === '0' ||
          value === 'false' ||
          value === 'off') {
        return 'light';
      }
    }
    if (hasYouTubeDarkRoot(body)) {
      return 'dark';
    }
    const classTokens = [
      docEl.className || '',
      body ? body.className || '' : ''
    ];
    for (let i = 0; i < classTokens.length; i += 1) {
      const classText = String(classTokens[i] || '').toLowerCase();
      const tokenList = classText.split(/\s+/);
      if (tokenList.includes('dark')) {
        return 'dark';
      }
      if (tokenList.includes('light')) {
        return 'light';
      }
      if (/(^|[\s_-])(dark|darkmode|dark-theme|theme-dark|night)([\s_-]|$)/.test(classText)) {
        return 'dark';
      }
      if (/(^|[\s_-])(light|lightmode|light-theme|theme-light|day)([\s_-]|$)/.test(classText)) {
        return 'light';
      }
    }
    if (body) {
      const bodyStyle = window.getComputedStyle(body);
      const bodyTheme = bodyStyle ? themeFromSwitcherColor(bodyStyle.backgroundColor) : null;
      if (bodyTheme) {
        return bodyTheme;
      }
    }
    const docStyle = window.getComputedStyle(docEl);
    const docBgTheme = docStyle ? themeFromSwitcherColor(docStyle.backgroundColor) : null;
    if (docBgTheme) {
      return docBgTheme;
    }
    const { themeColorMeta, colorSchemeMeta } = findHeadThemeMetas();
    if (themeColorMeta) {
      const themeColor = String(themeColorMeta.getAttribute('content') || '').trim();
      const theme = themeFromSwitcherColor(themeColor);
      if (theme) {
        return theme;
      }
    }
    if (colorSchemeMeta) {
      const metaContent = String(colorSchemeMeta.getAttribute('content') || '').toLowerCase();
      if (metaContent.includes('dark') && !metaContent.includes('light')) {
        return 'dark';
      }
      if (metaContent.includes('light') && !metaContent.includes('dark')) {
        return 'light';
      }
    }
    const schemeValue = (docStyle && docStyle.colorScheme ? docStyle.colorScheme : '').toLowerCase();
    if (schemeValue.includes('dark') && !schemeValue.includes('light')) {
      return 'dark';
    }
    if (schemeValue.includes('light') && !schemeValue.includes('dark')) {
      return 'light';
    }
    return null;
  }

  function normalizeSwitcherPanelTheme(value) {
    const theme = String(value || '').trim().toLowerCase();
    return theme === 'light' || theme === 'dark' ? theme : 'auto';
  }

  function resolveSwitcherTheme(themeOverride) {
    if (themeOverride === 'light' || themeOverride === 'dark') {
      return themeOverride;
    }
    const pageTheme = detectSwitcherPageTheme();
    if (pageTheme) {
      return pageTheme;
    }
    return getSystemSwitcherTheme();
  }

  function applySwitcherTheme(panel, themeOverride) {
    if (!panel) {
      return;
    }
    const resolved = resolveSwitcherTheme(themeOverride);
    if (panel.getAttribute('data-theme') !== resolved) {
      panel.setAttribute('data-theme', resolved);
    }
    if (panel.style && typeof panel.style.getPropertyValue === 'function') {
      if (String(panel.style.getPropertyValue('color-scheme') || '').trim().toLowerCase() !== resolved) {
        panel.style.setProperty('color-scheme', resolved);
      }
    } else if (panel.style && typeof panel.style.setProperty === 'function') {
      panel.style.setProperty('color-scheme', resolved);
    }
  }

  function createSwitcherThemeController(panel, themeOverride) {
    const themeAttrFilter = [
      'class',
      'style',
      'data-theme',
      'data-color-scheme',
      'data-color-mode',
      'data-mode',
      'data-appearance',
      'theme',
      'color-scheme',
      'dark',
      'light',
      'data-bs-theme'
    ];
    let themeMediaListener = null;
    let pageThemeObserver = null;
    let pageThemeSyncRaf = null;
    let destroyed = false;
    let started = false;

    function refreshSwitcherTheme() {
      if (!destroyed) {
        applySwitcherTheme(panel, themeOverride);
      }
    }

    function schedulePageThemeSync() {
      if (pageThemeSyncRaf !== null) {
        return;
      }
      pageThemeSyncRaf = requestAnimationFrame(() => {
        pageThemeSyncRaf = null;
        if (destroyed || !panel || !panel.isConnected) {
          return;
        }
        refreshSwitcherTheme();
      });
    }

    function stopPageThemeObserver() {
      if (pageThemeSyncRaf !== null) {
        cancelAnimationFrame(pageThemeSyncRaf);
        pageThemeSyncRaf = null;
      }
      if (pageThemeObserver) {
        pageThemeObserver.disconnect();
        pageThemeObserver = null;
      }
    }

    function startPageThemeObserver() {
      if (pageThemeObserver || typeof MutationObserver !== 'function') {
        return;
      }
      pageThemeObserver = new MutationObserver(() => {
        schedulePageThemeSync();
      });
      const docEl = document.documentElement;
      if (docEl) {
        pageThemeObserver.observe(docEl, {
          attributes: true,
          attributeFilter: themeAttrFilter
        });
      }
      const body = document.body;
      if (body) {
        pageThemeObserver.observe(body, {
          attributes: true,
          attributeFilter: themeAttrFilter
        });
      }
      const head = document.head;
      if (head) {
        pageThemeObserver.observe(head, {
          childList: true,
          subtree: true,
          attributes: true,
          attributeFilter: ['name', 'content', 'media']
        });
      }
    }

    function removeThemeMediaListener() {
      if (!themeMediaListener || !switcherThemeMediaQuery) {
        return;
      }
      if (typeof switcherThemeMediaQuery.removeEventListener === 'function') {
        switcherThemeMediaQuery.removeEventListener('change', themeMediaListener);
      } else if (typeof switcherThemeMediaQuery.removeListener === 'function') {
        switcherThemeMediaQuery.removeListener(themeMediaListener);
      }
      themeMediaListener = null;
    }

    function installThemeMediaListener() {
      if (!switcherThemeMediaQuery || themeMediaListener) {
        return;
      }
      themeMediaListener = () => {
        refreshSwitcherTheme();
      };
      if (typeof switcherThemeMediaQuery.addEventListener === 'function') {
        switcherThemeMediaQuery.addEventListener('change', themeMediaListener);
      } else if (typeof switcherThemeMediaQuery.addListener === 'function') {
        switcherThemeMediaQuery.addListener(themeMediaListener);
      }
    }

    function start() {
      if (started) {
        return;
      }
      started = true;
      destroyed = false;
      refreshSwitcherTheme();
      if (themeOverride !== 'light' && themeOverride !== 'dark') {
        startPageThemeObserver();
        installThemeMediaListener();
      }
    }

    function destroy() {
      destroyed = true;
      started = false;
      removeThemeMediaListener();
      stopPageThemeObserver();
    }

    return {
      start,
      destroy,
      refresh: refreshSwitcherTheme
    };
  }

  function formatSwitcherScale(value) {
    const rounded = Math.round(value * 1000) / 1000;
    return String(rounded);
  }

  function getSwitcherVisualViewportScale(win) {
    const visualViewport = win && win.visualViewport ? win.visualViewport : null;
    const scale = visualViewport && Number.isFinite(Number(visualViewport.scale))
      ? Number(visualViewport.scale)
      : 1;
    return scale > 0 ? scale : 1;
  }

  function getSwitcherViewportComfortScale(win) {
    const visualViewport = win && win.visualViewport ? win.visualViewport : null;
    const width = visualViewport && Number.isFinite(Number(visualViewport.width))
      ? Number(visualViewport.width)
      : (win && Number.isFinite(Number(win.innerWidth)) ? Number(win.innerWidth) : 0);
    const height = visualViewport && Number.isFinite(Number(visualViewport.height))
      ? Number(visualViewport.height)
      : (win && Number.isFinite(Number(win.innerHeight)) ? Number(win.innerHeight) : 0);
    if (width >= 1440 && height >= 820) {
      return 1.08;
    }
    if (width >= 1180 && height >= 700) {
      return 1.045;
    }
    return 1;
  }

  function applySwitcherViewportPlacement(panel, win) {
    if (!panel || !panel.style) {
      return;
    }
    const targetWindow = win || window;
    const visualViewport = targetWindow && targetWindow.visualViewport
      ? targetWindow.visualViewport
      : null;
    const viewportWidth = visualViewport && Number.isFinite(Number(visualViewport.width))
      ? Math.max(0, Number(visualViewport.width))
      : Math.max(0, Number(targetWindow && targetWindow.innerWidth) || 0);
    const viewportHeight = visualViewport && Number.isFinite(Number(visualViewport.height))
      ? Math.max(0, Number(visualViewport.height))
      : Math.max(0, Number(targetWindow && targetWindow.innerHeight) || 0);
    const offsetLeft = visualViewport && Number.isFinite(Number(visualViewport.offsetLeft))
      ? Math.max(0, Number(visualViewport.offsetLeft))
      : 0;
    const offsetTop = visualViewport && Number.isFinite(Number(visualViewport.offsetTop))
      ? Math.max(0, Number(visualViewport.offsetTop))
      : 0;
    panel.style.setProperty(
      '--x-tab-switcher-center-left',
      `${Math.round(offsetLeft + (viewportWidth / 2))}px`
    );
    panel.style.setProperty(
      '--x-tab-switcher-center-top',
      `${Math.round(offsetTop + (viewportHeight / 2))}px`
    );
  }

  function applySwitcherZoomCompensation(panel, tabZoomFactor, visualViewportScale) {
    if (!panel) {
      return;
    }
    const zoomRaw = Number(tabZoomFactor);
    const visualScale = Number.isFinite(Number(visualViewportScale)) && Number(visualViewportScale) > 0
      ? Number(visualViewportScale)
      : 1;
    const combinedScale = zoomRaw * visualScale;
    const baseVisibleScale = Number.isFinite(combinedScale) && combinedScale > 0 && combinedScale < 1
      ? Math.min(4, 1 / combinedScale)
      : 1;
    const viewportComfortScale = getSwitcherViewportComfortScale(window);
    const visibleScale = Math.max(1, Math.min(4, baseVisibleScale * viewportComfortScale));
    panel.style.setProperty('--x-tab-switcher-visible-scale', formatSwitcherScale(visibleScale));
  }

  function hasOpenTopLayerElement(selector, root = document) {
    try {
      return Boolean(root.querySelector(selector));
    } catch (error) {
      return false;
    }
  }

  function hasOpenModalDialogInRoot(root) {
    if (!root) {
      return false;
    }
    if (typeof root.getElementsByTagName === 'function') {
      try {
        const dialogs = root.getElementsByTagName('dialog');
        if (dialogs && typeof dialogs.length === 'number') {
          for (let i = 0; i < dialogs.length; i += 1) {
            const dialog = dialogs[i];
            if (dialog && dialog.open === true && typeof dialog.matches === 'function' && dialog.matches(':modal')) {
              return true;
            }
          }
        }
        return false;
      } catch (error) {
        return false;
      }
    }
    return hasOpenTopLayerElement('dialog:modal', root);
  }

  function hasOpenModalDialog() {
    let root = document;
    while (root) {
      if (hasOpenModalDialogInRoot(root)) {
        return true;
      }
      const focused = root.activeElement;
      root = focused && (focused.shadowRoot || chromeApi?.dom?.openOrClosedShadowRoot?.(focused));
    }
    return false;
  }

  function isPdfPluginElement(element) {
    if (!element) {
      return false;
    }
    const attrType = typeof element.getAttribute === 'function'
      ? element.getAttribute('type')
      : null;
    const normalizedType = String(attrType || element.type || '').trim().toLowerCase();
    return normalizedType === 'application/pdf';
  }

  function hasPdfPluginInCollection(collection) {
    if (!collection || typeof collection.length !== 'number') {
      return false;
    }
    for (let i = 0; i < collection.length; i += 1) {
      if (isPdfPluginElement(collection[i])) {
        return true;
      }
    }
    return false;
  }

  function isPdfViewerDocument() {
    try {
      const contentType = String(document.contentType || '').trim().toLowerCase();
      if (contentType === 'application/pdf') {
        return true;
      }
    } catch (error) {
      // Ignore restricted document access.
    }
    try {
      const hasEmbedsCollection = Boolean(document.embeds && typeof document.embeds.length === 'number');
      const hasGetElementsByTagName = typeof document.getElementsByTagName === 'function';
      if (hasEmbedsCollection || hasGetElementsByTagName) {
        if (hasEmbedsCollection) {
          if (hasPdfPluginInCollection(document.embeds)) {
            return true;
          }
        } else if (hasPdfPluginInCollection(document.getElementsByTagName('embed'))) {
          return true;
        }
        if (hasGetElementsByTagName && hasPdfPluginInCollection(document.getElementsByTagName('object'))) {
          return true;
        }
        return false;
      }
      if (typeof document.querySelector === 'function' &&
          document.querySelector('embed[type="application/pdf"], object[type="application/pdf"]')) {
        return true;
      }
    } catch (error) {
      // Ignore selector failures in synthetic documents.
    }
    return false;
  }

  function buildStyles() {
    return `
      :host {
        all: initial;
        font-size: medium;
      }
      #${PANEL_ID},
      #${PANEL_ID} * {
        box-sizing: border-box;
        font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
        letter-spacing: 0;
        pointer-events: none !important;
        user-select: none !important;
        -webkit-user-select: none !important;
      }
      #${PANEL_ID} img {
        -webkit-user-drag: none !important;
        user-drag: none !important;
      }
      #${PANEL_ID} .x-tab-switcher-list {
        pointer-events: auto !important;
      }
      #${PANEL_ID} .x-tab-switcher-card {
        pointer-events: auto !important;
      }
      #${PANEL_ID} .x-tab-switcher-select-btn {
        pointer-events: auto !important;
        cursor: pointer;
      }
      #${PANEL_ID} .x-tab-switcher-card:not([data-active="true"]):hover {
        border-color: rgba(15, 23, 42, 0.14);
        background: rgba(255, 255, 255, 0.55);
      }
      #${PANEL_ID}[data-theme="dark"] .x-tab-switcher-card:not([data-active="true"]):hover {
        border-color: rgba(148, 163, 184, 0.32);
        background: rgba(51, 65, 85, 0.45);
      }
      #${PANEL_ID} {
        all: unset;
        box-sizing: border-box;
        --x-tab-switcher-accent: #2563eb;
        --x-tab-switcher-active-border-mix: 80%;
        --x-tab-switcher-active-border-base: #0f172a;
        --x-tab-switcher-card-width: clamp(136px, calc((100vw - 68px) / var(--x-tab-count, 5)), 204px);
        --x-tab-switcher-gap: 6px;
        --x-tab-switcher-padding-panel: 10px;
        --x-tab-switcher-padding-card: 7px;
        --x-tab-switcher-border-card: 1px;
        --x-tab-switcher-radius-panel: 30px;
        --x-tab-switcher-radius-card: calc(var(--x-tab-switcher-radius-panel) - var(--x-tab-switcher-padding-panel));
        --x-tab-switcher-radius-thumb: calc(var(--x-tab-switcher-radius-card) - var(--x-tab-switcher-padding-card) - var(--x-tab-switcher-border-card));
        --x-tab-switcher-radius-icon: 9px;
        --x-tab-switcher-radius-title-icon: 4px;
        --x-tab-switcher-meta-inline-padding: 3px;
        --x-tab-switcher-visible-scale: 1;
        --x-tab-switcher-motion-card: 180ms cubic-bezier(0.22, 1, 0.36, 1);
        --x-tab-switcher-motion-cover: 220ms cubic-bezier(0.22, 1, 0.36, 1);
        --x-tab-switcher-motion-panel: 160ms cubic-bezier(0.22, 1, 0.36, 1);
        --x-tab-switcher-thumb-stroke-inset: -0.5px;
        --x-tab-switcher-thumb-stroke-radius-offset: 0.5px;
        --x-tab-switcher-thumb-stroke-color: rgba(15, 23, 42, 0.2);
        --x-tab-switcher-title-icon-size: 16px;
        --x-tab-switcher-title-icon-gap: 5px;
        --x-tab-switcher-focus-ring-inner: #ffffff;
        --x-tab-switcher-focus-ring-outer: #1d4ed8;
        color-scheme: light;
        position: fixed;
        left: var(--x-tab-switcher-center-left, 50%);
        top: var(--x-tab-switcher-center-top, 50%);
        transform-origin: center center;
        z-index: 2147483647;
        width: fit-content;
        max-width: calc(100vw - 24px);
        max-height: calc(100vh - 24px);
        overflow-y: auto;
        overflow-x: hidden;
        color: #172033;
        background:
          radial-gradient(120% 160% at 12% -24%, rgba(255, 255, 255, 0.92) 0%, rgba(255, 255, 255, 0.72) 38%, rgba(241, 245, 249, 0.50) 100%),
          linear-gradient(135deg, rgba(255, 255, 255, 0.88), rgba(226, 232, 240, 0.80));
        border: 0;
        border-radius: var(--x-tab-switcher-radius-panel);
        box-shadow:
          0 26px 82px rgba(15, 23, 42, 0.22),
          0 5px 18px rgba(15, 23, 42, 0.08),
          inset 0 1px 0 rgba(255, 255, 255, 0.86),
          inset 0 -18px 44px rgba(255, 255, 255, 0.22),
          inset 0 0 0 1px rgba(255, 255, 255, 0.3);
        backdrop-filter: blur(56px) saturate(210%);
        -webkit-backdrop-filter: blur(56px) saturate(210%);
        padding: var(--x-tab-switcher-padding-panel);
        pointer-events: none;
        opacity: 0;
        transform: translate3d(-50%, -50%, 0) scale(calc(var(--x-tab-switcher-visible-scale) * 0.96));
        transition:
          opacity var(--x-tab-switcher-motion-panel),
          transform var(--x-tab-switcher-motion-panel);
        will-change: opacity, transform;
      }
      #${PANEL_ID}[data-visible="true"] {
        opacity: 1;
        transform: translate3d(-50%, -50%, 0) scale(var(--x-tab-switcher-visible-scale));
      }
      #${PANEL_ID}[data-closing="true"] {
        transition-duration: 110ms;
        transition-timing-function: ease;
      }
      #${PANEL_ID}:focus-visible {
        outline: 2px solid var(--x-tab-switcher-focus-ring-outer);
        outline-offset: 2px;
        box-shadow:
          0 0 0 2px var(--x-tab-switcher-focus-ring-inner),
          0 26px 82px rgba(15, 23, 42, 0.22),
          0 5px 18px rgba(15, 23, 42, 0.08);
      }
      .x-tab-switcher-list {
        display: flex;
        flex-wrap: wrap;
        justify-content: center;
        gap: var(--x-tab-switcher-gap);
        width: calc(
          var(--x-tab-count, 5) * var(--x-tab-switcher-card-width) +
          (var(--x-tab-count, 5) - 1) * var(--x-tab-switcher-gap)
        );
        max-width: 100%;
        transition: width var(--x-tab-switcher-motion-panel);
      }
      .x-tab-switcher-card {
        position: relative;
        box-sizing: border-box;
        width: var(--x-tab-switcher-card-width);
        min-width: var(--x-tab-switcher-card-width);
        max-width: var(--x-tab-switcher-card-width);
        display: flex;
        flex-direction: column;
        border-radius: var(--x-tab-switcher-radius-card);
        border: var(--x-tab-switcher-border-card) solid transparent;
        background: transparent;
        padding: var(--x-tab-switcher-padding-card);
        color: #172033;
        box-shadow: none;
        transition: opacity 120ms ease, border-color 140ms ease, background 140ms ease, box-shadow var(--x-tab-switcher-motion-card);
      }
      .x-tab-switcher-select-btn {
        all: unset;
        box-sizing: border-box;
        display: flex;
        flex-direction: column;
        gap: 7px;
        width: 100%;
        min-width: 0;
        color: inherit;
        border-radius: var(--x-tab-switcher-radius-thumb);
      }
      #${PANEL_ID} .x-tab-switcher-select-btn:focus-visible {
        outline: 2px solid var(--x-tab-switcher-focus-ring-outer);
        outline-offset: 2px;
        box-shadow: 0 0 0 2px var(--x-tab-switcher-focus-ring-inner);
      }
      .x-tab-switcher-card[data-closing="true"] {
        opacity: 0.55;
        pointer-events: none !important;
      }
      #${PANEL_ID} .x-tab-switcher-card[data-closing="true"] .x-tab-switcher-select-btn,
      #${PANEL_ID} .x-tab-switcher-card[data-closing="true"] .x-tab-switcher-close-btn,
      #${PANEL_ID} .x-tab-switcher-card[data-removing="true"] .x-tab-switcher-select-btn,
      #${PANEL_ID} .x-tab-switcher-card[data-removing="true"] .x-tab-switcher-close-btn {
        pointer-events: none !important;
      }
      .x-tab-switcher-card[data-active="true"] {
        transform: none;
        animation: x-tab-switcher-card-pop var(--x-tab-switcher-motion-card);
        border-color: color-mix(in srgb, var(--x-tab-switcher-card-accent, var(--x-tab-switcher-accent)) var(--x-tab-switcher-active-border-mix), var(--x-tab-switcher-active-border-base));
        background:
          linear-gradient(
            180deg,
            color-mix(in srgb, var(--x-tab-switcher-card-accent, var(--x-tab-switcher-accent)) 16%, rgba(255, 255, 255, 0.88)),
            color-mix(in srgb, var(--x-tab-switcher-card-accent, var(--x-tab-switcher-accent)) 8%, rgba(255, 255, 255, 0.78))
          );
        box-shadow:
          0 0 16px color-mix(in srgb, var(--x-tab-switcher-card-accent, var(--x-tab-switcher-accent)) 7%, transparent),
          0 4px 10px color-mix(in srgb, var(--x-tab-switcher-card-accent, var(--x-tab-switcher-accent)) 3%, transparent),
          inset 0 1px 0 rgba(255, 255, 255, 0.84),
          inset 0 0 0 1px color-mix(in srgb, var(--x-tab-switcher-card-accent, var(--x-tab-switcher-accent)) 12%, rgba(255, 255, 255, 0.72));
      }
      .x-tab-switcher-card[data-removing="true"] {
        opacity: 0 !important;
        transform: scale(0.8) !important;
        max-width: 0 !important;
        min-width: 0 !important;
        width: 0 !important;
        padding-left: 0 !important;
        padding-right: 0 !important;
        margin-left: 0 !important;
        margin-right: calc(-1 * var(--x-tab-switcher-gap)) !important;
        border-width: 0 !important;
        overflow: hidden !important;
        pointer-events: none !important;
        transition:
          opacity 130ms ease,
          transform 130ms ease,
          width 150ms cubic-bezier(0.2, 0, 0, 1),
          max-width 150ms cubic-bezier(0.2, 0, 0, 1),
          min-width 150ms cubic-bezier(0.2, 0, 0, 1),
          padding 150ms cubic-bezier(0.2, 0, 0, 1),
          margin 150ms cubic-bezier(0.2, 0, 0, 1) !important;
      }
      @keyframes x-tab-switcher-card-pop {
        0% {
          transform: scale(0.97);
        }
        55% {
          transform: scale(1.02);
        }
        100% {
          transform: scale(1);
        }
      }
      .x-tab-switcher-thumb {
        position: relative;
        width: 100%;
        aspect-ratio: 16 / 9;
        overflow: hidden;
        border-radius: var(--x-tab-switcher-radius-thumb);
        background: color-mix(in srgb, var(--x-tab-switcher-card-accent, var(--x-tab-switcher-accent)) 14%, rgba(248, 250, 252, 0.94));
      }
      #${PANEL_ID} .x-tab-switcher-close-btn {
        position: absolute;
        top: calc(var(--x-tab-switcher-padding-card) + 5px);
        right: calc(var(--x-tab-switcher-padding-card) + 5px);
        z-index: 5;
        min-width: 24px;
        min-height: 24px;
        width: 24px;
        height: 24px;
        padding: 0;
        margin: 0;
        border: 0;
        border-radius: 50%;
        display: flex;
        align-items: center;
        justify-content: center;
        background: rgba(15, 23, 42, 0.68);
        color: #ffffff;
        backdrop-filter: blur(8px);
        -webkit-backdrop-filter: blur(8px);
        box-shadow: 0 1px 4px rgba(0, 0, 0, 0.28);
        cursor: pointer !important;
        pointer-events: auto !important;
        opacity: 0;
        transition: opacity 120ms ease, transform 120ms ease, background-color 100ms ease;
      }
      #${PANEL_ID} .x-tab-switcher-close-btn * {
        pointer-events: none !important;
      }
      #${PANEL_ID} .x-tab-switcher-card:hover .x-tab-switcher-close-btn,
      #${PANEL_ID} .x-tab-switcher-card:focus-within .x-tab-switcher-close-btn,
      #${PANEL_ID} .x-tab-switcher-close-btn:focus-visible {
        opacity: 1;
      }
      #${PANEL_ID} .x-tab-switcher-close-btn:focus-visible {
        outline: 2px solid var(--x-tab-switcher-focus-ring-outer);
        outline-offset: 2px;
        box-shadow: 0 0 0 2px var(--x-tab-switcher-focus-ring-inner), 0 1px 4px rgba(0, 0, 0, 0.28);
      }
      #${PANEL_ID} .x-tab-switcher-close-btn:hover {
        background: #ef4444 !important;
        color: #ffffff !important;
        transform: scale(1.15);
      }
      #${PANEL_ID}[data-theme="dark"] .x-tab-switcher-close-btn {
        background: rgba(30, 41, 59, 0.85);
        box-shadow: 0 1px 4px rgba(0, 0, 0, 0.45);
      }
      #${PANEL_ID}[data-theme="dark"] .x-tab-switcher-close-btn:hover {
        background: #ef4444 !important;
      }
      .x-tab-switcher-thumb::after {
        content: "";
        position: absolute;
        inset: var(--x-tab-switcher-thumb-stroke-inset);
        z-index: 2;
        border-radius: calc(var(--x-tab-switcher-radius-thumb) + var(--x-tab-switcher-thumb-stroke-radius-offset));
        box-sizing: border-box;
        border: 1px solid var(--x-tab-switcher-thumb-stroke-color);
        box-shadow: none;
        pointer-events: none;
      }
      .x-tab-switcher-thumb img[data-kind="thumbnail"] {
        position: absolute;
        inset: 0;
        width: 100%;
        height: 100%;
        display: block;
        object-fit: cover;
        object-position: top center;
        opacity: 1;
        transition: opacity var(--x-tab-switcher-motion-cover);
        will-change: opacity;
      }
      .x-tab-switcher-thumb img[data-kind="thumbnail"][data-entering="true"] {
        opacity: 0;
      }
      .x-tab-switcher-thumb img[data-broken="true"] {
        display: none;
      }
      .x-tab-switcher-fallback {
        position: absolute;
        inset: 0;
        display: flex;
        align-items: center;
        justify-content: center;
      }
      .x-tab-switcher-favicon {
        width: 38px;
        height: 38px;
        border-radius: var(--x-tab-switcher-radius-icon);
      }
      .x-tab-switcher-favicon[data-broken="true"],
      .x-tab-switcher-title-favicon[data-broken="true"] {
        visibility: hidden;
      }
      .x-tab-switcher-meta {
        min-width: 0;
        display: grid;
        gap: 3px;
        padding: 0 var(--x-tab-switcher-meta-inline-padding);
      }
      .x-tab-switcher-name-row {
        min-width: 0;
        display: grid;
        grid-template-columns: var(--x-tab-switcher-title-icon-size) minmax(0, 1fr);
        align-items: center;
        gap: var(--x-tab-switcher-title-icon-gap);
      }
      .x-tab-switcher-title-favicon {
        width: var(--x-tab-switcher-title-icon-size);
        height: var(--x-tab-switcher-title-icon-size);
        min-width: 0;
        border-radius: var(--x-tab-switcher-radius-title-icon);
        object-fit: cover;
        opacity: 1;
      }
      .x-tab-switcher-name {
        min-width: 0;
        display: block;
        color: #172033;
        font-size: 0.71875em;
        font-weight: 500;
        line-height: 1.16;
        letter-spacing: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .x-tab-switcher-host {
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        color: rgba(23, 32, 51, 0.82);
        font-size: 0.6875em;
        font-weight: 560;
        line-height: 1.18;
      }
      @supports (corner-shape: superellipse(1.25)) {
        #${PANEL_ID},
        .x-tab-switcher-card,
        .x-tab-switcher-thumb,
        .x-tab-switcher-thumb::after,
        .x-tab-switcher-favicon,
        .x-tab-switcher-title-favicon {
          corner-shape: superellipse(1.25);
        }
      }
      @media (max-width: 860px) {
        #${PANEL_ID} {
          --x-tab-switcher-card-width: clamp(112px, calc((100vw - 32px) / 5), 160px);
          --x-tab-switcher-gap: 3px;
          --x-tab-switcher-padding-panel: 5px;
          --x-tab-switcher-padding-card: 5px;
          --x-tab-switcher-radius-panel: 24px;
          --x-tab-switcher-radius-icon: 9px;
          --x-tab-switcher-radius-title-icon: 4px;
          --x-tab-switcher-meta-inline-padding: 2px;
          --x-tab-switcher-title-icon-size: 13px;
          --x-tab-switcher-title-icon-gap: 4px;
          max-width: calc(100vw - 10px);
          padding: var(--x-tab-switcher-padding-panel);
        }
        .x-tab-switcher-card {
          padding: var(--x-tab-switcher-padding-card);
        }
        .x-tab-switcher-select-btn {
          gap: 4px;
        }
        .x-tab-switcher-meta {
          gap: 2px;
        }
        .x-tab-switcher-name {
          font-size: 0.65625em;
          line-height: 1.14;
        }
        .x-tab-switcher-host {
          font-size: 0.625em;
          line-height: 1.15;
        }
      }
      #${PANEL_ID}[data-theme="dark"] {
        --x-tab-switcher-active-border-mix: 60%;
        --x-tab-switcher-active-border-base: #ffffff;
        --x-tab-switcher-thumb-stroke-color: rgba(255, 255, 255, 0.24);
        --x-tab-switcher-focus-ring-inner: #0f172a;
        --x-tab-switcher-focus-ring-outer: #93c5fd;
        color-scheme: dark;
        color: #f8fafc;
        background:
          radial-gradient(120% 150% at 12% -22%, rgba(71, 85, 105, 0.50) 0%, rgba(30, 41, 59, 0.72) 40%, rgba(8, 13, 24, 0.82) 100%),
          linear-gradient(135deg, rgba(30, 41, 59, 0.88), rgba(8, 13, 24, 0.82));
        box-shadow:
          0 26px 82px rgba(0, 0, 0, 0.38),
          0 5px 18px rgba(0, 0, 0, 0.18),
          inset 0 1px 0 rgba(255, 255, 255, 0.16),
          inset 0 -18px 42px rgba(255, 255, 255, 0.04),
          inset 0 0 0 1px rgba(255, 255, 255, 0.05);
      }
      #${PANEL_ID}[data-theme="dark"] .x-tab-switcher-card {
        color: #f8fafc;
        background: transparent;
        box-shadow: none;
      }
      #${PANEL_ID}[data-theme="dark"] .x-tab-switcher-card[data-active="true"] {
        background:
          linear-gradient(
            180deg,
            color-mix(in srgb, var(--x-tab-switcher-card-accent, var(--x-tab-switcher-accent)) 18%, rgba(30, 41, 59, 0.72)),
            color-mix(in srgb, var(--x-tab-switcher-card-accent, var(--x-tab-switcher-accent)) 10%, rgba(8, 13, 24, 0.72))
          );
        box-shadow:
          0 0 18px color-mix(in srgb, var(--x-tab-switcher-card-accent, var(--x-tab-switcher-accent)) 10%, transparent),
          0 4px 10px color-mix(in srgb, var(--x-tab-switcher-card-accent, var(--x-tab-switcher-accent)) 5%, transparent),
          inset 0 1px 0 rgba(255, 255, 255, 0.13),
          inset 0 0 0 1px color-mix(in srgb, var(--x-tab-switcher-card-accent, var(--x-tab-switcher-accent)) 12%, rgba(255, 255, 255, 0.08));
      }
      #${PANEL_ID}[data-theme="dark"] .x-tab-switcher-name {
        color: #f8fafc;
      }
      #${PANEL_ID}[data-theme="dark"] .x-tab-switcher-host {
        color: rgba(248, 250, 252, 0.82);
      }
      #${PANEL_ID}[data-theme="dark"] .x-tab-switcher-thumb {
        background: color-mix(in srgb, var(--x-tab-switcher-card-accent, var(--x-tab-switcher-accent)) 18%, rgba(15, 23, 42, 0.92));
      }
      #${PANEL_ID} .x-tab-switcher-sr-only {
        position: absolute;
        width: 1px;
        height: 1px;
        padding: 0;
        margin: -1px;
        overflow: hidden;
        clip: rect(0, 0, 0, 0);
        white-space: nowrap;
        border: 0;
      }
      @media (forced-colors: active) {
        #${PANEL_ID},
        #${PANEL_ID}[data-theme="dark"] {
          --fc-surface: Canvas;
          --fc-text: CanvasText;
          --fc-border: CanvasText;
          --fc-button-bg: ButtonFace;
          --fc-button-fg: ButtonText;
          --fc-selected-bg: Highlight;
          --fc-selected-fg: HighlightText;
          --fc-focus: Highlight;
          --x-tab-switcher-focus-ring-inner: Canvas;
          --x-tab-switcher-focus-ring-outer: Highlight;
          background: var(--fc-surface);
          color: var(--fc-text);
          border: 2px solid var(--fc-border);
          backdrop-filter: none;
          -webkit-backdrop-filter: none;
          box-shadow: none;
        }
        #${PANEL_ID} .x-tab-switcher-card,
        #${PANEL_ID}[data-theme="dark"] .x-tab-switcher-card {
          border: 1px solid transparent;
          background: var(--fc-surface);
          color: var(--fc-text);
          box-shadow: none;
        }
        #${PANEL_ID} .x-tab-switcher-card[data-active="true"],
        #${PANEL_ID}[data-theme="dark"] .x-tab-switcher-card[data-active="true"] {
          border: 2px solid var(--fc-selected-bg);
          background: var(--fc-selected-bg);
          color: var(--fc-selected-fg);
          box-shadow: none;
        }
        #${PANEL_ID} .x-tab-switcher-card[data-active="true"] .x-tab-switcher-name,
        #${PANEL_ID} .x-tab-switcher-card[data-active="true"] .x-tab-switcher-host,
        #${PANEL_ID}[data-theme="dark"] .x-tab-switcher-card[data-active="true"] .x-tab-switcher-name,
        #${PANEL_ID}[data-theme="dark"] .x-tab-switcher-card[data-active="true"] .x-tab-switcher-host {
          color: inherit;
        }
        #${PANEL_ID} .x-tab-switcher-card[data-active="true"] .x-tab-switcher-select-btn:focus-visible,
        #${PANEL_ID}[data-theme="dark"] .x-tab-switcher-card[data-active="true"] .x-tab-switcher-select-btn:focus-visible {
          outline: 2px solid var(--fc-selected-fg);
          outline-offset: 2px;
        }
        #${PANEL_ID} .x-tab-switcher-close-btn,
        #${PANEL_ID}[data-theme="dark"] .x-tab-switcher-close-btn {
          border: 1px solid var(--fc-button-fg);
          background: var(--fc-button-bg);
          color: var(--fc-button-fg);
          backdrop-filter: none;
          -webkit-backdrop-filter: none;
          box-shadow: none;
        }
        #${PANEL_ID} .x-tab-switcher-close-btn:hover,
        #${PANEL_ID} .x-tab-switcher-close-btn:focus-visible,
        #${PANEL_ID}[data-theme="dark"] .x-tab-switcher-close-btn:hover,
        #${PANEL_ID}[data-theme="dark"] .x-tab-switcher-close-btn:focus-visible {
          border-color: var(--fc-selected-bg);
          background: var(--fc-selected-bg) !important;
          color: var(--fc-selected-fg) !important;
        }
      }
      @media (prefers-reduced-motion: reduce) {
        #${PANEL_ID},
        #${PANEL_ID}[data-closing="true"] {
          transition: none;
        }
        .x-tab-switcher-card[data-active="true"] {
          animation: none;
        }
        .x-tab-switcher-card[data-removing="true"] {
          transition: none !important;
        }
        .x-tab-switcher-close-btn {
          transition: none !important;
        }
        .x-tab-switcher-thumb img[data-kind="thumbnail"] {
          transition: none;
        }
      }
    `;
  }

  function isImageDataUrl(value) {
    return String(value || '').startsWith('data:image/');
  }

  function createTabSwitcherView(options) {
    const doc = options.document || document;
    const win = doc.defaultView || window;
    const tabs = (Array.isArray(options.tabs) ? options.tabs : [])
      .filter((tab) => tab && Number.isInteger(tab.id))
      .slice(0, 10)
      .map((tab) => ({ ...tab }));
    let selectedIndex = Number(options.selectedIndex) || 0;
    let panel = null;
    let listEl = null;
    let statusEl = null;
    let statusAnnouncer = null;
    let destroyed = false;
    const timers = new Set();
    const requestFrame = typeof win.requestAnimationFrame === 'function'
      ? (callback) => win.requestAnimationFrame(callback)
      : (callback) => win.setTimeout(() => callback(Date.now()), 0);
    const hasNativeRaf = typeof win.requestAnimationFrame === 'function' && typeof win.cancelAnimationFrame === 'function';
    const scheduleStatusFrame = hasNativeRaf
      ? (callback) => win.requestAnimationFrame(callback)
      : (typeof win.setTimeout === 'function' ? (callback) => win.setTimeout(callback, 0) : null);
    const cancelStatusFrame = hasNativeRaf
      ? (id) => win.cancelAnimationFrame(id)
      : (typeof win.clearTimeout === 'function' ? (id) => win.clearTimeout(id) : null);

    function createInlineStatusAnnouncer(politeEl) {
      const defaultDelayMs = 1600;
      const setTimer = typeof win.setTimeout === 'function' ? (fn, ms) => win.setTimeout(fn, ms) : null;
      const clearTimer = typeof win.clearTimeout === 'function' ? (id) => win.clearTimeout(id) : null;
      let clearTimerId = null;
      let frameId = null;

      function cancelPending() {
        if (clearTimerId !== null && clearTimer) {
          clearTimer(clearTimerId);
          clearTimerId = null;
        }
        if (frameId !== null && cancelStatusFrame) {
          cancelStatusFrame(frameId);
          frameId = null;
        }
      }

      function clear() {
        cancelPending();
        if (politeEl) {
          politeEl.textContent = '';
          politeEl.setAttribute('role', 'status');
          politeEl.setAttribute('aria-live', 'polite');
          politeEl.setAttribute('aria-atomic', 'true');
        }
      }

      function announce(message, announceOptions) {
        const aOpts = announceOptions && typeof announceOptions === 'object' ? announceOptions : {};
        const clearDelayMs = typeof aOpts.clearDelayMs === 'number' ? aOpts.clearDelayMs : defaultDelayMs;
        const text = message === null || message === undefined ? '' : String(message);

        cancelPending();

        if (!text) {
          clear();
          return;
        }
        if (!politeEl) {
          return;
        }

        politeEl.setAttribute('role', 'status');
        politeEl.setAttribute('aria-live', 'polite');
        politeEl.setAttribute('aria-atomic', 'true');

        if (politeEl.textContent === text && scheduleStatusFrame) {
          politeEl.textContent = '';
          frameId = scheduleStatusFrame(() => {
            frameId = null;
            if (!destroyed && politeEl) {
              politeEl.textContent = text;
            }
          });
        } else {
          politeEl.textContent = text;
        }

        if (clearDelayMs > 0 && setTimer) {
          clearTimerId = setTimer(() => {
            clearTimerId = null;
            clear();
          }, clearDelayMs);
        }
      }

      return { announce, clear };
    }

    function createImage(className, src, alt, kind, entering, exiting, usePlaceholder) {
      const img = doc.createElement('img');
      if (className) {
        img.className = className;
      }
      img.src = src;
      img.alt = alt || '';
      if (typeof img.setAttribute === 'function') {
        img.setAttribute('alt', alt || '');
      }
      img.decoding = 'async';
      img.loading = 'eager';
      img.referrerPolicy = 'no-referrer';
      if (kind) {
        img.dataset.kind = kind;
      }
      if (entering) {
        img.dataset.entering = 'true';
      }
      if (exiting) {
        img.dataset.exiting = 'true';
      }
      img.addEventListener('error', () => {
        if (usePlaceholder === true) {
          applyFaviconImageFallback(img);
          return;
        }
        img.dataset.broken = 'true';
        img.removeAttribute('src');
      });
      return img;
    }

    function createPlaceholderImage(className, alt) {
      const img = createImage(className, getFaviconPlaceholderUrl(), alt, '', false, false, true);
      img.dataset.faviconFallbackStage = '1';
      return img;
    }

    function createFaviconImage(className, tab) {
      const favicon = String(tab.favIconUrl || '');
      return favicon
        ? createImage(className, favicon, '', '', false, false, true)
        : createPlaceholderImage(className, '');
    }

    function buildThumbChildren(thumbEl, tab, previousThumbnail, entering) {
      while (thumbEl.firstChild) {
        thumbEl.removeChild(thumbEl.firstChild);
      }
      if (isImageDataUrl(previousThumbnail)) {
        thumbEl.appendChild(createImage('', previousThumbnail, '', 'thumbnail', false, true));
      }
      const thumbnail = String(tab.thumbnail || '');
      if (isImageDataUrl(thumbnail)) {
        thumbEl.appendChild(createImage('', thumbnail, '', 'thumbnail', Boolean(entering), false));
      } else {
        const fallback = doc.createElement('div');
        fallback.className = 'x-tab-switcher-fallback';
        fallback.appendChild(createFaviconImage('x-tab-switcher-favicon', tab));
        thumbEl.appendChild(fallback);
      }
    }

    function getSelectButton(card) {
      if (!card) {
        return null;
      }
      const found = typeof card.querySelector === 'function'
        ? card.querySelector('.x-tab-switcher-select-btn')
        : null;
      if (found) {
        return found;
      }
      return Array.from(card.children || []).find(
        (child) => child && child.className && String(child.className).includes('x-tab-switcher-select-btn')
      ) || null;
    }

    function getCloseButton(card) {
      if (!card) {
        return null;
      }
      const found = typeof card.querySelector === 'function'
        ? card.querySelector('.x-tab-switcher-close-btn')
        : null;
      if (found) {
        return found;
      }
      return Array.from(card.children || []).find(
        (child) => child && child.className && String(child.className).includes('x-tab-switcher-close-btn')
      ) || null;
    }

    function focusElementSafely(element) {
      if (!element || typeof element.focus !== 'function') {
        return false;
      }
      try {
        element.focus({ preventScroll: true });
        return true;
      } catch (focusError) {
        try {
          element.focus();
          return true;
        } catch {
          return false;
        }
      }
    }

    function buildCard(tab, index) {
      const title = options.sanitizeText(
        tab.title,
        options.getMessage('tab_switcher_untitled', 'Untitled')
      );
      const url = String(tab.url || '');
      const thumbnailStatus = options.getThumbnailStatus(tab, String(tab.thumbnail || ''));
      const isActive = index === selectedIndex;
      const card = doc.createElement('div');
      card.className = 'x-tab-switcher-card';
      card.setAttribute('role', 'listitem');
      card.dataset.tabId = String(tab.id);
      card.dataset.thumbnailStatus = thumbnailStatus;
      card.dataset.active = isActive ? 'true' : 'false';
      const accent = options.normalizeAccentCss(tab.accentRgb);
      if (accent) {
        card.style.setProperty('--x-tab-switcher-card-accent', accent);
      }

      const selectBtn = doc.createElement('button');
      selectBtn.type = 'button';
      selectBtn.className = 'x-tab-switcher-select-btn';
      selectBtn.tabIndex = isActive ? 0 : -1;
      if (isActive) {
        selectBtn.setAttribute('aria-current', 'true');
      }
      if (typeof options.onCardSelect === 'function') {
        selectBtn.addEventListener('click', (event) => {
          if (!event || event.isTrusted !== true) {
            return;
          }
          event.preventDefault();
          if (typeof event.stopImmediatePropagation === 'function') {
            event.stopImmediatePropagation();
          }
          event.stopPropagation();
          const currentButtons = getButtons();
          const targetIndex = currentButtons.indexOf(card);
          if (targetIndex !== -1) {
            options.onCardSelect(targetIndex);
          }
        });
      }
      if (typeof options.onCardClose === 'function') {
        selectBtn.addEventListener('contextmenu', (event) => {
          if (!event || event.isTrusted !== true) {
            return;
          }
          event.preventDefault();
          if (typeof event.stopImmediatePropagation === 'function') {
            event.stopImmediatePropagation();
          }
          event.stopPropagation();
          const currentButtons = getButtons();
          const targetIndex = currentButtons.indexOf(card);
          if (targetIndex !== -1) {
            options.onCardClose(targetIndex);
          }
        });
      }

      const thumb = doc.createElement('div');
      thumb.className = 'x-tab-switcher-thumb';
      thumb.dataset.tabId = String(tab.id);
      thumb.dataset.thumbnailStatus = thumbnailStatus;
      const thumbnailReason = options.sanitizeText(tab.thumbnailReason, '');
      if (thumbnailReason) {
        thumb.dataset.thumbnailReason = thumbnailReason;
      }
      buildThumbChildren(thumb, tab, '', false);

      const meta = doc.createElement('div');
      meta.className = 'x-tab-switcher-meta';
      const nameRow = doc.createElement('div');
      nameRow.className = 'x-tab-switcher-name-row';
      nameRow.appendChild(createFaviconImage('x-tab-switcher-title-favicon', tab));
      const name = doc.createElement('div');
      name.className = 'x-tab-switcher-name';
      name.title = title;
      name.textContent = title;
      nameRow.appendChild(name);
      const hostText = options.getHostLabel(url) || url;
      const hostLabel = doc.createElement('div');
      hostLabel.className = 'x-tab-switcher-host';
      hostLabel.title = hostText;
      hostLabel.textContent = hostText;
      meta.appendChild(nameRow);
      meta.appendChild(hostLabel);
      selectBtn.appendChild(thumb);
      selectBtn.appendChild(meta);
      card.appendChild(selectBtn);

      if (options.showCloseButton !== false && typeof options.onCardClose === 'function') {
        const closeBtn = doc.createElement('button');
        closeBtn.type = 'button';
        closeBtn.className = 'x-tab-switcher-close-btn';
        closeBtn.tabIndex = isActive ? 0 : -1;
        const closeTemplate = options.getMessage('tab_switcher_close_tab_named', 'Close tab: {title}');
        const closeLabel = closeTemplate.includes('{title}')
          ? closeTemplate.replace('{title}', () => title)
          : `${closeTemplate}: ${title}`;
        closeBtn.setAttribute('aria-label', closeLabel);
        closeBtn.title = closeLabel;
        closeBtn.innerHTML = '<svg aria-hidden="true" viewBox="0 0 16 16" width="10" height="10" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" fill="none"><line x1="3.5" y1="3.5" x2="12.5" y2="12.5"></line><line x1="12.5" y1="3.5" x2="3.5" y2="12.5"></line></svg>';
        closeBtn.addEventListener('mousedown', (event) => {
          if (!event || event.isTrusted !== true) {
            return;
          }
          event.preventDefault();
          if (typeof event.stopImmediatePropagation === 'function') {
            event.stopImmediatePropagation();
          }
          event.stopPropagation();
        });
        closeBtn.addEventListener('click', (event) => {
          if (!event || event.isTrusted !== true) {
            return;
          }
          event.preventDefault();
          if (typeof event.stopImmediatePropagation === 'function') {
            event.stopImmediatePropagation();
          }
          event.stopPropagation();
          const currentButtons = getButtons();
          const targetIndex = currentButtons.indexOf(card);
          if (targetIndex !== -1) {
            options.onCardClose(targetIndex);
          }
        });
        card.appendChild(closeBtn);
      }

      return card;
    }

    function getButtons() {
      return panel
        ? Array.from(panel.querySelectorAll('.x-tab-switcher-card:not([data-removing="true"])'))
        : [];
    }

    function renderCards() {
      if (!panel || !listEl || destroyed) {
        return;
      }
      panel.style.setProperty('--x-tab-count', String(Math.max(1, Math.min(5, tabs.length))));
      while (listEl.firstChild) {
        listEl.removeChild(listEl.firstChild);
      }
      tabs.forEach((tab, index) => {
        listEl.appendChild(buildCard(tab, index));
      });
    }

    function applySelection() {
      getButtons().forEach((card, index) => {
        const active = index === selectedIndex;
        card.dataset.active = active ? 'true' : 'false';
        const selectBtn = getSelectButton(card);
        if (selectBtn) {
          selectBtn.tabIndex = active ? 0 : -1;
          if (active) {
            selectBtn.setAttribute('aria-current', 'true');
          } else {
            selectBtn.removeAttribute('aria-current');
          }
        }
        const closeBtn = getCloseButton(card);
        if (closeBtn) {
          closeBtn.tabIndex = active ? 0 : -1;
        }
      });
    }

    function scrollCardIntoView(card) {
      if (!card || typeof card.scrollIntoView !== 'function') {
        return;
      }
      try {
        card.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      } catch (scrollError) {
        try {
          card.scrollIntoView();
        } catch {
          // Ignore scroll failures in synthetic or detached documents.
        }
      }
    }

    const controller = {
      get panel() {
        return panel;
      },
      get buttons() {
        return getButtons();
      },
      updateSelection(index) {
        selectedIndex = Number(index) || 0;
        applySelection();
      },
      focusActiveTarget() {
        if (destroyed || !panel) {
          return false;
        }
        const cards = getButtons();
        const activeCard = cards[selectedIndex] || cards[0] || null;
        const selectBtn = getSelectButton(activeCard);
        if (selectBtn && focusElementSafely(selectBtn)) {
          scrollCardIntoView(activeCard);
          return true;
        }
        return focusElementSafely(panel);
      },
      focusActiveCloseButton() {
        if (destroyed || !panel) {
          return false;
        }
        const cards = getButtons();
        const activeCard = cards[selectedIndex] || cards[0] || null;
        if (!activeCard || (activeCard.dataset && activeCard.dataset.removing === 'true')) {
          return false;
        }
        const closeBtn = getCloseButton(activeCard);
        if (closeBtn && focusElementSafely(closeBtn)) {
          scrollCardIntoView(activeCard);
          return true;
        }
        return false;
      },
      reveal() {
        if (destroyed || !panel) {
          return;
        }
        void panel.offsetWidth;
        panel.dataset.visible = 'true';
      },
      removeTabAt(index) {
        const position = Math.trunc(Number(index));
        const currentButtons = getButtons();
        if (!Number.isInteger(position) || position < 0 || position >= tabs.length) {
          return false;
        }
        const targetCard = currentButtons[position] || null;
        tabs.splice(position, 1);
        if (!targetCard) {
          renderCards();
          return true;
        }
        targetCard.dataset.removing = 'true';
        const removingSelectBtn = getSelectButton(targetCard);
        if (removingSelectBtn) {
          removingSelectBtn.tabIndex = -1;
          removingSelectBtn.removeAttribute('aria-current');
        }
        const removingCloseBtn = getCloseButton(targetCard);
        if (removingCloseBtn) {
          removingCloseBtn.tabIndex = -1;
        }
        panel.style.setProperty('--x-tab-count', String(Math.max(1, Math.min(5, tabs.length))));
        const removeTimer = win.setTimeout(() => {
          timers.delete(removeTimer);
          if (targetCard.parentNode) {
            targetCard.parentNode.removeChild(targetCard);
          }
        }, 160);
        timers.add(removeTimer);
        return true;
      },
      updateThumbnail(update) {
        const tabId = Number(update && update.tabId);
        const index = tabs.findIndex((tab) => tab && tab.id === tabId);
        if (!Number.isInteger(tabId) || index < 0) {
          return { ok: false, reason: 'tab-not-visible' };
        }
        const thumbnail = String((update && update.thumbnail) || '');
        if (!isImageDataUrl(thumbnail)) {
          return { ok: false, reason: 'invalid-thumbnail' };
        }
        const tab = tabs[index];
        const updateUrl = String((update && update.url) || '');
        if (updateUrl && tab.url && updateUrl !== tab.url) {
          return { ok: false, reason: 'tab-url-mismatch' };
        }
        if (tab.thumbnail === thumbnail) {
          return { ok: true };
        }
        const previousThumbnail = isImageDataUrl(tab.thumbnail) ? String(tab.thumbnail) : '';
        tabs[index] = {
          ...tab,
          thumbnail,
          thumbnailStatus: (update && update.thumbnailStatus) || 'ok',
          thumbnailReason: (update && update.thumbnailReason) || ''
        };
        const cardEl = getButtons()[index] || null;
        if (cardEl) {
          const thumbEl = cardEl.querySelector('.x-tab-switcher-thumb');
          if (thumbEl) {
            const status = options.getThumbnailStatus(tabs[index], thumbnail);
            cardEl.dataset.thumbnailStatus = status;
            thumbEl.dataset.thumbnailStatus = status;
            const thumbnailReason = options.sanitizeText(tabs[index].thumbnailReason, '');
            if (thumbnailReason) {
              thumbEl.dataset.thumbnailReason = thumbnailReason;
            } else {
              delete thumbEl.dataset.thumbnailReason;
            }
            buildThumbChildren(thumbEl, tabs[index], previousThumbnail, true);
          }
        }
        requestFrame(() => {
          if (destroyed) {
            return;
          }
          // Re-resolve index dynamically in case an earlier card was closed mid-frame!
          const liveIndex = tabs.findIndex((item) => item && item.id === tabId);
          if (liveIndex < 0) {
            return;
          }
          const enteringCard = getButtons()[liveIndex] || null;
          const enteringImg = enteringCard
            ? enteringCard.querySelector('img[data-kind="thumbnail"][data-entering="true"]')
            : null;
          if (enteringImg) {
            delete enteringImg.dataset.entering;
          }
          const timer = win.setTimeout(() => {
            timers.delete(timer);
            if (destroyed) {
              return;
            }
            const settledIndex = tabs.findIndex((item) => item && item.id === tabId);
            if (settledIndex < 0) {
              return;
            }
            const settledCard = getButtons()[settledIndex] || null;
            const exitingImg = settledCard
              ? settledCard.querySelector('img[data-kind="thumbnail"][data-exiting="true"]')
              : null;
            if (exitingImg) {
              exitingImg.remove();
            }
          }, 260);
          timers.add(timer);
        });
        return { ok: true };
      },
      updateFavicons(request) {
        if (destroyed) {
          return { ok: false, reason: 'panel-destroyed' };
        }
        const rawUpdates = request && Array.isArray(request.updates)
          ? request.updates
          : (request && typeof request === 'object' ? [request] : []);
        if (!rawUpdates.length) {
          return { ok: true, updatedCount: 0 };
        }
        const cards = getButtons();
        let updatedCount = 0;
        rawUpdates.forEach((update) => {
          const tabId = Number(update && update.tabId);
          if (!Number.isInteger(tabId)) {
            return;
          }
          const favIconUrl = String((update && update.favIconUrl) || '');
          if (!isImageDataUrl(favIconUrl)) {
            return;
          }
          const index = tabs.findIndex((tab) => tab && tab.id === tabId);
          if (index < 0) {
            return;
          }
          const tab = tabs[index];
          const updateUrl = String((update && update.url) || '');
          if (updateUrl && tab.url && updateUrl !== tab.url) {
            return;
          }
          if (tab.favIconUrl === favIconUrl) {
            return;
          }
          tabs[index] = {
            ...tab,
            favIconUrl
          };
          const cardEl = cards[index] || null;
          if (cardEl && typeof cardEl.querySelector === 'function') {
            const titleFavicon = cardEl.querySelector('.x-tab-switcher-title-favicon');
            const fallbackFavicon = cardEl.querySelector('.x-tab-switcher-favicon');
            [titleFavicon, fallbackFavicon].forEach((img) => {
              if (!img) {
                return;
              }
              if (img.dataset) {
                delete img.dataset.broken;
                img.dataset.faviconFallbackStage = '0';
              }
              img.src = favIconUrl;
            });
          }
          updatedCount += 1;
        });
        return { ok: true, updatedCount };
      },
      announceStatus(message, announceOptions) {
        if (destroyed || !statusAnnouncer || typeof statusAnnouncer.announce !== 'function') {
          return;
        }
        statusAnnouncer.announce(message, announceOptions);
      },
      destroy() {
        if (destroyed) {
          return;
        }
        destroyed = true;
        if (statusAnnouncer && typeof statusAnnouncer.clear === 'function') {
          statusAnnouncer.clear();
        }
        statusAnnouncer = null;
        timers.forEach((timer) => win.clearTimeout(timer));
        timers.clear();
        if (panel && panel.parentNode) {
          panel.parentNode.removeChild(panel);
        }
        panel = null;
        listEl = null;
        statusEl = null;
      }
    };

    const pageA11y = typeof globalThis !== 'undefined' && globalThis.QuickSwitchPageA11y
      ? globalThis.QuickSwitchPageA11y
      : (win && win.QuickSwitchPageA11y ? win.QuickSwitchPageA11y : null);

    panel = doc.createElement('div');
    panel.id = options.panelId;
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-modal', 'true');
    panel.setAttribute('aria-label', options.ariaLabel);
    if (options.lang) {
      if (pageA11y && typeof pageA11y.applyElementLang === 'function') {
        pageA11y.applyElementLang(panel, options.lang);
      } else {
        const panelLang = options.lang === 'zh' || options.lang === 'zh-CN' ? 'zh-CN' : 'en';
        panel.setAttribute('lang', panelLang);
      }
    }
    panel.tabIndex = -1;
    panel.dataset.visible = 'false';
    panel.style.setProperty('--x-tab-count', String(Math.max(1, Math.min(5, tabs.length))));
    listEl = doc.createElement('div');
    listEl.className = 'x-tab-switcher-list';
    listEl.setAttribute('role', 'list');
    panel.appendChild(listEl);
    statusEl = doc.createElement('div');
    statusEl.className = 'x-tab-switcher-sr-only';
    statusEl.setAttribute('role', 'status');
    statusEl.setAttribute('aria-live', 'polite');
    statusEl.setAttribute('aria-atomic', 'true');
    statusEl.textContent = '';
    panel.appendChild(statusEl);
    statusAnnouncer = pageA11y && typeof pageA11y.createStatusAnnouncer === 'function'
      ? pageA11y.createStatusAnnouncer({
        politeEl: statusEl,
        setTimeout: typeof win.setTimeout === 'function' ? (fn, ms) => win.setTimeout(fn, ms) : undefined,
        clearTimeout: typeof win.clearTimeout === 'function' ? (id) => win.clearTimeout(id) : undefined,
        requestAnimationFrame: scheduleStatusFrame || undefined,
        cancelAnimationFrame: cancelStatusFrame || undefined
      })
      : createInlineStatusAnnouncer(statusEl);
    (options.root || doc.body).appendChild(panel);
    renderCards();
    return controller;
  }

  window._quickswitch_toggleTabSwitcher_2026_unique_ = function(rawContext) {
    const context = rawContext && typeof rawContext === 'object' ? rawContext : {};
    if (!context.isBorrowedHost) {
      if (!document.hasFocus()) {
        try {
          window.focus();
        } catch (error) {
          // Ignore focus attempts blocked by browser security
        }
      }
      if (!document.hasFocus()) {
        return { ok: false, reason: 'page-not-focused' };
      }
    } else {
      try {
        window.focus();
      } catch (error) {
        // Ignore focus attempts blocked by browser security
      }
    }
    if (isPdfViewerDocument()) {
      return { ok: false, reason: 'page-mime-handler' };
    }
    if (document.fullscreenElement) {
      return { ok: false, reason: 'page-fullscreen' };
    }
    const focusedElement = document.activeElement;
    if (focusedElement && focusedElement.tagName === 'SELECT') {
      return { ok: false, reason: 'page-select-popup' };
    }
    if (hasOpenModalDialog()) {
      return { ok: false, reason: 'page-top-layer-modal' };
    }
    const previousFocusedElement = focusedElement &&
      !isOwnedHost(focusedElement) &&
      typeof focusedElement.focus === 'function'
      ? focusedElement
      : null;
    const previousFocusedFrame = previousFocusedElement &&
      (previousFocusedElement.tagName === 'IFRAME' || previousFocusedElement.tagName === 'FRAME')
      ? previousFocusedElement
      : null;
    if (handleExistingSwitcher(context)) {
      return { ok: true, reason: 'already-open' };
    }
    const tabs = Array.isArray(context.tabs)
      ? context.tabs.filter((tab) => tab && Number.isInteger(tab.id)).slice(0, 10)
      : [];
    if (!tabs.length) {
      return { ok: false, reason: 'empty' };
    }
    const locale = resolvePanelLocale(context.uiLanguage);
    const getMessage = (key, fallback) => {
      const bundle = PANEL_MESSAGES[locale] || PANEL_MESSAGES.en;
      return bundle[key] || PANEL_MESSAGES.en[key] || fallback;
    };

    const shortcut = parseTabSwitcherShortcut(context.shortcut);
    const shortcutSuppressor = typeof createShortcutSuppressor === 'function'
      ? createShortcutSuppressor(shortcut, context.suppressInitialShortcutAdvance === true)
      : null;

    const host = document.createElement('div');
    const canElevateWithPopover = typeof host.showPopover === 'function';
    if (!canElevateWithPopover && hasOpenTopLayerElement('[popover]:popover-open')) {
      return { ok: false, reason: 'page-top-layer-modal' };
    }

    host.id = HOST_ID;
    host.setAttribute('tabindex', '-1');
    host.tabIndex = -1;
    if (shortcut.commitModifierEventKey) {
      host.dataset.commitModifierKey = shortcut.commitModifierEventKey;
    }
    if (shortcut.commitModifierFlag) {
      host.dataset.commitModifierFlag = shortcut.commitModifierFlag;
    }
    host.style.cssText = [
      'all: initial !important',
      'position: fixed !important',
      'inset: 0 !important',
      'width: 100vw !important',
      'height: 100vh !important',
      'max-width: none !important',
      'max-height: none !important',
      'margin: 0 !important',
      'padding: 0 !important',
      'border: 0 !important',
      'outline: none !important',
      'background: transparent !important',
      'overflow: visible !important',
      'z-index: 2147483647 !important',
      'pointer-events: none !important',
      'contain: layout style paint !important'
    ].join(';');
    if (canElevateWithPopover) {
      host.setAttribute('popover', 'manual');
    }
    const shadow = typeof host.attachShadow === 'function' ? host.attachShadow({ mode: 'closed' }) : host;
    const style = document.createElement('style');
    style.textContent = buildStyles();
    shadow.appendChild(style);

    const panelSessionId = typeof context.sessionId === 'number' ? context.sessionId : null;
    let didRequestSwitch = false;
    let deferredCloseId = null;
    let didStartClosing = false;
    const SWITCHER_EXIT_FADE_MS = 110;

    let selectedIndex = clampSelectedIndex(context.selectedIndex, tabs.length);
    const tabSwitcherView = createTabSwitcherView({
      document,
      root: shadow,
      panelId: PANEL_ID,
      tabs,
      selectedIndex,
      showCloseButton: context.showCloseButton !== false,
      lang: locale,
      ariaLabel: getMessage('tab_switcher_title', 'Recent tabs'),
      sanitizeText,
      getHostLabel,
      getMessage,
      normalizeAccentCss,
      getThumbnailStatus,
      onCardSelect: (index) => {
        if (didStartClosing || didRequestSwitch) {
          return;
        }
        selectedIndex = clampSelectedIndex(index, tabs.length);
        renderSelection();
        switchToSelected();
      },
      onCardClose: (index) => {
        if (didStartClosing || didRequestSwitch) {
          return;
        }
        closeTabAtIndex(index);
      }
    });
    const panel = tabSwitcherView.panel;
    if (!panel) {
      host.remove();
      return { ok: false, reason: 'panel-view-unavailable' };
    }
    const themeOverride = normalizeSwitcherPanelTheme(context.panelTheme);
    const panelAccent = normalizeAccentCss(context.panelAccentRgb);
    if (panelAccent) {
      panel.style.setProperty('--x-tab-switcher-accent', panelAccent);
    }
    applySwitcherViewportPlacement(panel, window);
    applySwitcherZoomCompensation(panel, context.tabZoomFactor, getSwitcherVisualViewportScale(window));
    tabSwitcherView.reveal();

    function syncSwitcherZoomCompensation() {
      applySwitcherViewportPlacement(panel, window);
      applySwitcherZoomCompensation(panel, context.tabZoomFactor, getSwitcherVisualViewportScale(window));
    }

    const switcherThemeController = createSwitcherThemeController(panel, themeOverride);
    switcherThemeController.start();

    function renderSelection(focusOptions) {
      tabSwitcherView.updateSelection(selectedIndex);
      if (focusOptions && focusOptions.focus === true) {
        if (focusOptions.target === 'close' && tabSwitcherView.focusActiveCloseButton()) {
          return;
        }
        tabSwitcherView.focusActiveTarget();
      }
    }

    function reportTabVisibleToBackground() {
      if (!chromeApi || !chromeApi.runtime || typeof chromeApi.runtime.sendMessage !== 'function') {
        return;
      }
      try {
        chromeApi.runtime.sendMessage({
          action: 'reportTabVisible',
          at: Date.now(),
          reason: 'panel'
        }, () => {
          void (chromeApi.runtime && chromeApi.runtime.lastError);
        });
      } catch (error) {
        // Ignore stale extension contexts while a tab or the extension reloads.
      }
    }

    function disarmLocalKeyObserver() {
      const localObserver = window._quickswitch_shortcut_key_observer_2026_unique_;
      if (localObserver && typeof localObserver.disarm === 'function') {
        try {
          localObserver.disarm();
        } catch (error) {
          // Ignore stale observer context.
        }
      }
    }

    function notifyBackgroundPanelClosed(closeReason) {
      if (didRequestSwitch || !chromeApi || !chromeApi.runtime || typeof chromeApi.runtime.sendMessage !== 'function') {
        return;
      }
      const fallbackSelected = tabs[selectedIndex];
      const payload = {
        action: 'notifyTabSwitcherPanelClosed',
        closeReason: typeof closeReason === 'string' ? closeReason : '',
        fallbackTargetTabId: fallbackSelected && typeof fallbackSelected.id === 'number' ? fallbackSelected.id : null,
        deferredCloseId
      };
      try {
        chromeApi.runtime.sendMessage(payload, () => {
          void (chromeApi.runtime && chromeApi.runtime.lastError);
        });
      } catch (error) {
        // Ignore stale extension context.
      }
    }

    function restorePreviousFocus() {
      if (!previousFocusedElement ||
          previousFocusedElement.isConnected === false ||
          typeof previousFocusedElement.focus !== 'function') {
        return;
      }
      try {
        previousFocusedElement.focus({ preventScroll: true });
      } catch (focusError) {
        try {
          previousFocusedElement.focus();
        } catch {}
      }
    }

    function removeHostNow() {
      clearOwnedHost(host);
      const cleanup = host._quickswitchTabSwitcherCleanup;
      if (typeof cleanup === 'function') {
        cleanup();
      }
      host.remove();
    }

    function close(closeReason) {
      if (didStartClosing) {
        return;
      }
      didStartClosing = true;
      markOwnedHostClosing(host);
      host.dataset.closing = 'true';
      disarmLocalKeyObserver();
      detachSwitcherEventListeners();
      if (closeReason === 'escape' || closeReason === 'empty') {
        restorePreviousFocus();
      }
      notifyBackgroundPanelClosed(closeReason);
      if (!panel || !panel.isConnected) {
        removeHostNow();
        return;
      }
      panel.dataset.closing = 'true';
      panel.dataset.visible = 'false';
      if (closeReason === 'switch' || closeReason === 'visibilitychange') {
        // The tab is switching away (or already hidden). Detach the overlay
        // synchronously so Chrome's own tab-hover thumbnail capture cannot
        // include the fading switcher panel.
        if (canElevateWithPopover && typeof host.hidePopover === 'function') {
          try {
            host.hidePopover();
          } catch (error) {
            // Ignore if already hidden or detached.
          }
        }
        host.remove();
      }
      window.setTimeout(() => {
        removeHostNow();
      }, SWITCHER_EXIT_FADE_MS);
    }

    function switchToSelected() {
      if (didStartClosing || didRequestSwitch) {
        return false;
      }
      let selected = tabs[selectedIndex];
      if (selected && pendingCloseTabIds.has(selected.id)) {
        let replacementIndex = -1;
        for (let i = selectedIndex + 1; i < tabs.length; i += 1) {
          if (tabs[i] && !pendingCloseTabIds.has(tabs[i].id)) {
            replacementIndex = i;
            break;
          }
        }
        if (replacementIndex === -1) {
          for (let i = selectedIndex - 1; i >= 0; i -= 1) {
            if (tabs[i] && !pendingCloseTabIds.has(tabs[i].id)) {
              replacementIndex = i;
              break;
            }
          }
        }
        if (replacementIndex === -1) {
          close('empty');
          return false;
        }
        selectedIndex = replacementIndex;
        selected = tabs[selectedIndex];
      }
      if (!selected || typeof selected.id !== 'number') {
        close('empty');
        return false;
      }
      didRequestSwitch = true;
      close('switch');
      if (!chromeApi || !chromeApi.runtime || typeof chromeApi.runtime.sendMessage !== 'function') {
        return true;
      }
      try {
        chromeApi.runtime.sendMessage({
          action: 'switchToTab',
          tabId: selected.id,
          windowId: typeof selected.windowId === 'number' ? selected.windowId : null,
          deferredCloseId
        }, () => {
          void (chromeApi.runtime && chromeApi.runtime.lastError);
        });
      } catch (error) {
        // Stale extension context.
      }
      return true;
    }

    function selectByOffset(offset, focusTarget) {
      if (didStartClosing || didRequestSwitch) {
        return;
      }
      selectedIndex = clampSelectedIndex(selectedIndex + offset, tabs.length);
      renderSelection({ focus: true, target: focusTarget || 'select' });
    }

    function selectByRow(direction) {
      if (didStartClosing || didRequestSwitch) {
        return;
      }
      const nextIndex = calculateNextRowIndex(selectedIndex, direction, tabs.length, 5);
      if (nextIndex !== selectedIndex) {
        selectedIndex = nextIndex;
        renderSelection({ focus: true });
      }
    }

    const pendingCloseTabIds = new Set();

    function closeTabAtIndex(index) {
      if (didRequestSwitch || didStartClosing) {
        return false;
      }
      const position = Math.trunc(Number(index));
      if (!Number.isInteger(position) || position < 0 || position >= tabs.length) {
        return false;
      }
      const target = tabs[position];
      if (!target || typeof target.id !== 'number') {
        return false;
      }
      if (pendingCloseTabIds.has(target.id)) {
        return false;
      }
      pendingCloseTabIds.add(target.id);
      const currentButtons = tabSwitcherView.buttons;
      const targetCard = currentButtons ? currentButtons[position] : null;
      if (targetCard) {
        targetCard.dataset.closing = 'true';
      }

      function revertClosing() {
        pendingCloseTabIds.delete(target.id);
        const curIdx = tabs.findIndex((t) => t && t.id === target.id);
        if (curIdx >= 0) {
          const btns = tabSwitcherView.buttons;
          const card = btns ? btns[curIdx] : null;
          if (card) {
            delete card.dataset.closing;
          }
        }
      }

      function formatClosedTabAnnouncement(closedTab, remainingCount) {
        const closedTitle = sanitizeText(
          closedTab && closedTab.title,
          getMessage('tab_switcher_untitled', 'Untitled')
        );
        const templateKey = remainingCount === 1
          ? 'tab_switcher_tab_closed_singular'
          : 'tab_switcher_tab_closed_plural';
        const fallbackTemplate = remainingCount === 1
          ? 'Closed tab: {title}. {count} tab remaining.'
          : 'Closed tab: {title}. {count} tabs remaining.';
        const template = getMessage(templateKey, fallbackTemplate);
        return template
          .replace('{title}', () => closedTitle)
          .replace('{count}', () => String(remainingCount));
      }

      function finalizeClosing() {
        pendingCloseTabIds.delete(target.id);
        const curIdx = tabs.findIndex((t) => t && t.id === target.id);
        if (curIdx < 0) {
          return;
        }
        tabs.splice(curIdx, 1);
        tabSwitcherView.removeTabAt(curIdx);
        tabSwitcherView.announceStatus(formatClosedTabAnnouncement(target, tabs.length));
        selectedIndex = nextSelectedIndexAfterRemoval(curIdx, selectedIndex, tabs.length);
        if (!tabs.length) {
          close('empty');
          return;
        }
        renderSelection({ focus: true });
      }

      if (!chromeApi || !chromeApi.runtime || typeof chromeApi.runtime.sendMessage !== 'function') {
        finalizeClosing(false);
        return true;
      }

      const remainingAfterClose = tabs.length - 1;
      const nextSelectedIdx = nextSelectedIndexAfterRemoval(position, selectedIndex, remainingAfterClose);
      const remainingCandidates = tabs.filter((_, idx) => idx !== position);
      const fallbackCandidate = remainingCandidates[nextSelectedIdx] || remainingCandidates[0] || null;

      let settled = false;
      const safetyTimer = window.setTimeout(() => {
        if (!settled) {
          settled = true;
          revertClosing();
        }
      }, 5000);

      try {
        chromeApi.runtime.sendMessage({
          action: 'closeTab',
          tabId: target.id,
          remainingCount: remainingAfterClose,
          fallbackTargetTabId: fallbackCandidate && typeof fallbackCandidate.id === 'number' ? fallbackCandidate.id : null
        }, (response) => {
          if (settled) {
            return;
          }
          settled = true;
          window.clearTimeout(safetyTimer);
          const error = chromeApi.runtime && chromeApi.runtime.lastError;
          const reason = String((response && response.reason) || (error && error.message) || '').toLowerCase();
          if ((response && response.ok === true) || reason.includes('no tab with id')) {
            if (response && response.ok === true && typeof response.deferredCloseId === 'string') {
              deferredCloseId = response.deferredCloseId;
            }
            finalizeClosing();
          } else {
            revertClosing();
          }
        });
      } catch (error) {
        if (!settled) {
          settled = true;
          window.clearTimeout(safetyTimer);
          revertClosing();
        }
      }
      return true;
    }

    function advanceSelectionFromShortcut(offset) {
      if (didStartClosing || didRequestSwitch) {
        return false;
      }
      if (shortcutSuppressor) {
        shortcutSuppressor.markExternalAdvance();
      }
      selectByOffset(offset);
      return true;
    }

    host._quickswitchTabSwitcherAdvance = function(offset) {
      return advanceSelectionFromShortcut(normalizeAdvanceOffset(offset));
    };
    host._quickswitchTabSwitcherCommitFromShortcutRelease = function() {
      return switchToSelected();
    };
    host._quickswitchTabSwitcherUpdateThumbnail = function(update) {
      if (didStartClosing) {
        return { ok: false, reason: 'panel-closing' };
      }
      return tabSwitcherView.updateThumbnail(update);
    };
    host._quickswitchTabSwitcherUpdateFavicons = function(request) {
      if (didStartClosing) {
        return { ok: false, reason: 'panel-closing' };
      }
      if (request &&
          typeof request.sessionId === 'number' &&
          panelSessionId !== null &&
          request.sessionId !== panelSessionId) {
        return { ok: false, reason: 'session-mismatch' };
      }
      return tabSwitcherView.updateFavicons(request);
    };

    function stopHandledKeyEvent(event) {
      if (!event) {
        return;
      }
      event.preventDefault();
      if (typeof event.stopImmediatePropagation === 'function') {
        event.stopImmediatePropagation();
      }
      event.stopPropagation();
    }

    function hasElementClass(element, className) {
      if (!element) {
        return false;
      }
      if (element.classList && typeof element.classList.contains === 'function') {
        return element.classList.contains(className);
      }
      return Boolean(element.className && String(element.className).split(/\s+/).includes(className));
    }

    function handleKeydown(event) {
      if (!event || event.isTrusted !== true) {
        return;
      }
      if (event.key === 'Tab') {
        stopHandledKeyEvent(event);
        if (didStartClosing || didRequestSwitch) {
          return;
        }
        const activeShadowEl = shadow && shadow.activeElement ? shadow.activeElement : null;
        const focusedCard = activeShadowEl ? activeShadowEl.parentNode : null;
        const isFocusedCardRemoving = Boolean(
          focusedCard && focusedCard.dataset && focusedCard.dataset.removing === 'true'
        );
        if (event.shiftKey) {
          if (hasElementClass(activeShadowEl, 'x-tab-switcher-close-btn') && !isFocusedCardRemoving) {
            tabSwitcherView.focusActiveTarget();
            return;
          }
          selectByOffset(-1, 'close');
          return;
        }
        if (hasElementClass(activeShadowEl, 'x-tab-switcher-select-btn') &&
            !isFocusedCardRemoving &&
            tabSwitcherView.focusActiveCloseButton()) {
          return;
        }
        selectByOffset(1);
        return;
      }
      if (isTabSwitcherShortcutTriggerEvent(shortcut, event)) {
        stopHandledKeyEvent(event);
        if (shortcutSuppressor && shortcutSuppressor.shouldSwallowTriggerKeydown(event)) {
          return;
        }
        if (shortcutSuppressor) {
          shortcutSuppressor.markTriggerAdvanced();
        }
        selectByOffset(1);
        return;
      }
      if (event.key === 'ArrowRight') {
        stopHandledKeyEvent(event);
        selectByOffset(1);
        return;
      }
      if (event.key === 'ArrowLeft') {
        stopHandledKeyEvent(event);
        selectByOffset(-1);
        return;
      }
      if (event.key === 'ArrowDown') {
        stopHandledKeyEvent(event);
        selectByRow(1);
        return;
      }
      if (event.key === 'ArrowUp') {
        stopHandledKeyEvent(event);
        selectByRow(-1);
        return;
      }
      if (event.key === 'Enter') {
        stopHandledKeyEvent(event);
        const activeShadowEl = shadow && shadow.activeElement ? shadow.activeElement : null;
        if (hasElementClass(activeShadowEl, 'x-tab-switcher-close-btn')) {
          const targetIndex = tabSwitcherView.buttons.indexOf(activeShadowEl.parentNode);
          if (targetIndex !== -1) {
            closeTabAtIndex(targetIndex);
          }
          return;
        }
        switchToSelected();
        return;
      }
      if (event.key === ' ' || event.key === 'Spacebar') {
        const activeShadowEl = shadow && shadow.activeElement ? shadow.activeElement : null;
        if (hasElementClass(activeShadowEl, 'x-tab-switcher-close-btn')) {
          stopHandledKeyEvent(event);
          const targetIndex = tabSwitcherView.buttons.indexOf(activeShadowEl.parentNode);
          if (targetIndex !== -1) {
            closeTabAtIndex(targetIndex);
          }
          return;
        }
      }
      if (event.key === 'Delete' || event.key === 'Backspace') {
        stopHandledKeyEvent(event);
        closeTabAtIndex(selectedIndex);
        return;
      }
      if (event.key === 'Escape') {
        stopHandledKeyEvent(event);
        close('escape');
      }
    }

    function handleKeyup(event) {
      if (!event || event.isTrusted !== true) {
        return;
      }
      if (isTabSwitcherShortcutTriggerEvent(shortcut, event)) {
        if (shortcutSuppressor) {
          shortcutSuppressor.markTriggerKeyup();
        }
        stopHandledKeyEvent(event);
        if (shortcut.commitModifierFlag && !isTabSwitcherCommitModifierPressed(shortcut, event)) {
          switchToSelected();
        }
        return;
      }
      if (shortcut.commitModifierEventKey &&
          event.key === shortcut.commitModifierEventKey) {
        if (shortcutSuppressor) {
          shortcutSuppressor.markTriggerKeyup();
        }
        stopHandledKeyEvent(event);
        switchToSelected();
      }
    }

    function handleDocumentVisibilityChange() {
      if (document.visibilityState === 'hidden') {
        close('visibilitychange');
      }
    }

    function handleWindowBlur(event) {
      if (event && event.target && event.target !== window && event.target !== document) {
        return;
      }
      if (typeof document.hasFocus === 'function' && document.hasFocus()) {
        return;
      }
      if (!didRequestSwitch) {
        close('blur');
      }
    }

    const switcherVisualViewport = window.visualViewport && typeof window.visualViewport.addEventListener === 'function'
      ? window.visualViewport
      : null;
    function detachSwitcherEventListeners() {
      window.removeEventListener('keydown', handleKeydown, true);
      window.removeEventListener('keyup', handleKeyup, true);
      window.removeEventListener('blur', handleWindowBlur, false);
      if (switcherVisualViewport && typeof switcherVisualViewport.removeEventListener === 'function') {
        switcherVisualViewport.removeEventListener('resize', syncSwitcherZoomCompensation);
        switcherVisualViewport.removeEventListener('scroll', syncSwitcherZoomCompensation);
      }
      document.removeEventListener('visibilitychange', handleDocumentVisibilityChange, true);
      switcherThemeController.destroy();
    }

    host._quickswitchTabSwitcherCleanup = function() {
      clearOwnedHost(host);
      detachSwitcherEventListeners();
      if (canElevateWithPopover && typeof host.hidePopover === 'function') {
        try {
          host.hidePopover();
        } catch (error) {
          // Ignore if already hidden or detached.
        }
      }
      tabSwitcherView.destroy();
      delete host._quickswitchTabSwitcherAdvance;
      delete host._quickswitchTabSwitcherUpdateThumbnail;
      delete host._quickswitchTabSwitcherCommitFromShortcutRelease;
    };
    registerOwnedHost(host);
    if (globalThis.QuickSwitchCaptureGuard) globalThis.QuickSwitchCaptureGuard.prepareHostForDisplay(host);
    document.documentElement.appendChild(host);
    if (canElevateWithPopover) {
      try {
        host.showPopover();
      } catch (error) {
        // Continues normally via z-index if showPopover is rejected.
      }
    }
    if (previousFocusedFrame) {
      try {
        if (typeof previousFocusedFrame.blur === 'function') {
          previousFocusedFrame.blur();
        }
        window.focus();
        if (typeof host.focus === 'function') {
          try {
            host.focus({ preventScroll: true });
          } catch (focusError) {
            host.focus();
          }
        }
      } catch {}
    }
    window.addEventListener('keydown', handleKeydown, true);
    window.addEventListener('keyup', handleKeyup, true);
    window.addEventListener('blur', handleWindowBlur, false);
    document.addEventListener('visibilitychange', handleDocumentVisibilityChange, true);
    if (switcherVisualViewport) {
      switcherVisualViewport.addEventListener('resize', syncSwitcherZoomCompensation, { passive: true });
      switcherVisualViewport.addEventListener('scroll', syncSwitcherZoomCompensation, { passive: true });
    }

    renderSelection({ focus: true });
    reportTabVisibleToBackground();
    return { ok: true };
  };
})();
