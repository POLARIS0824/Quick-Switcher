'use strict';

[
  'shared/settings.js',
  'shared/shortcut.js',
  'background/recent-tab-switcher.js',
  'background/state-storage.js',
  'background/session-coordinator.js',
  'background/thumbnails.js',
  'content/capture-guard.js',
  'background/debug-logs.js'
].forEach((scriptPath) => {
  importScripts(chrome.runtime.getURL(scriptPath));
});

const SETTINGS_SCHEMA = globalThis.QuickSwitchSettings;
const SHORTCUT_CORE = globalThis.QuickSwitchShortcut;
const RECENT_TAB_SWITCHER = globalThis.LumnoRecentTabSwitcher;
const STATE_STORAGE = globalThis.QuickSwitchStateStorage;
const SESSION_COORDINATOR = globalThis.QuickSwitchSessionCoordinator;
const QUICK_SWITCH_THUMBNAILS = globalThis.QuickSwitchThumbnails;

const SHOW_TAB_SWITCHER_COMMAND_NAME = 'show-tab-switcher';
const FALLBACK_TAB_SWITCHER_SHORTCUT = SHORTCUT_CORE.DEFAULT_SHORTCUT;

const ENABLED_STORAGE_KEY = SETTINGS_SCHEMA.STORAGE_KEYS.ENABLED;
const SPECIAL_HOST_MODE_STORAGE_KEY = SETTINGS_SCHEMA.STORAGE_KEYS.SPECIAL_HOST_MODE;
const SPECIAL_HOST_MODE_POPUP = SETTINGS_SCHEMA.SPECIAL_HOST_MODES.POPUP;
const SPECIAL_HOST_MODE_BORROW = SETTINGS_SCHEMA.SPECIAL_HOST_MODES.BORROW;
const THUMBNAIL_LIMIT_STORAGE_KEY = SETTINGS_SCHEMA.STORAGE_KEYS.THUMBNAIL_LIMIT;
const THUMBNAIL_TTL_HOURS_STORAGE_KEY = SETTINGS_SCHEMA.STORAGE_KEYS.THUMBNAIL_TTL_HOURS;
const PANEL_TAB_COUNT_STORAGE_KEY = SETTINGS_SCHEMA.STORAGE_KEYS.PANEL_TAB_COUNT;
const PANEL_THEME_STORAGE_KEY = SETTINGS_SCHEMA.STORAGE_KEYS.PANEL_THEME;
const PANEL_ACCENT_STORAGE_KEY = SETTINGS_SCHEMA.STORAGE_KEYS.PANEL_ACCENT;
const SHOW_CLOSE_BUTTON_STORAGE_KEY = SETTINGS_SCHEMA.STORAGE_KEYS.SHOW_CLOSE_BUTTON;
const UI_LANGUAGE_STORAGE_KEY = SETTINGS_SCHEMA.STORAGE_KEYS.UI_LANGUAGE;

const TAB_SWITCHER_EXTENSION_PAGE_PORT_NAME = 'lumno-tab-switcher-extension-page';
const TAB_SWITCHER_EXTENSION_PAGE_PORT_WAIT_MS = 2000;
const TAB_SWITCHER_HOST_ID = '_quickswitch_tab_switcher_host_2026_unique_';

const SWITCHER_POPUP_HOST_URL = 'pages/switcher-host.html';
const SWITCHER_POPUP_WIDTH = 1096;
const SWITCHER_POPUP_HEIGHT = 216;
const SWITCHER_POPUP_TWO_ROW_HEIGHT = 388;
const SWITCHER_POPUP_READY_TIMEOUT_MS = 1000;

const KEY_OBSERVER_FILES = ['content/key-observer.js'];
const PANEL_FILES = ['shared/shortcut.js', 'content/capture-guard.js', 'content/panel.js'];

const TAB_SWITCHER_LIMIT = SETTINGS_SCHEMA.DEFAULTS.panelTabCount;
const TAB_SWITCHER_OPENING_GUARD_MS = 2000;
const TAB_SWITCHER_HOST_STATE_TIMEOUT_MS = 400;
const TAB_SWITCHER_HOST_DISCOVERY_CONCURRENCY = 4;
const TAB_SWITCHER_THUMBNAIL_LIMIT = SETTINGS_SCHEMA.DEFAULTS.thumbnailLimit;
const TAB_SWITCHER_THUMBNAIL_TTL_MS = SETTINGS_SCHEMA.DEFAULTS.thumbnailTtlHours * 60 * 60 * 1000;

let tabSwitcherEnabledCache = SETTINGS_SCHEMA.DEFAULTS.enabled;
let specialHostModeCache = SETTINGS_SCHEMA.DEFAULTS.specialHostMode;
let thumbnailLimitCache = TAB_SWITCHER_THUMBNAIL_LIMIT;
let thumbnailTtlHoursCache = SETTINGS_SCHEMA.DEFAULTS.thumbnailTtlHours;
let panelTabCountCache = TAB_SWITCHER_LIMIT;
let panelThemeCache = SETTINGS_SCHEMA.DEFAULTS.panelTheme;
let panelAccentCache = SETTINGS_SCHEMA.DEFAULTS.panelAccent;
let showCloseButtonCache = SETTINGS_SCHEMA.DEFAULTS.showCloseButton;
let uiLanguageCache = SETTINGS_SCHEMA.DEFAULTS.uiLanguage;
let switcherSettingsLoaded = false;

const sessionCoordinator = SESSION_COORDINATOR.createSessionCoordinator({
  openingGuardMs: TAB_SWITCHER_OPENING_GUARD_MS,
  getSessionStorage: () => chrome.storage && chrome.storage.session,
  getRuntimeError: () => chrome.runtime && chrome.runtime.lastError,
  isCurrentHost: isCurrentDeferredCloseHost
});
const tabSwitcherOpeningByWindowKey = sessionCoordinator.openingByWindowKey;
const tabSwitcherHostTabIdByWindowId = sessionCoordinator.hostTabIdByWindowId;

const tabSwitcherExtensionPagePortsByTabId = new Map();
const extensionPagePortWaitersByTabId = new Map();
const switcherPopupHostTabIds = new Set();
const switcherPopupEarlyReadyTabIds = new Set();
const switcherPopupReadyWaitersByTabId = new Map();
const closingSwitcherPopupTabIds = new Set();
const closingSwitcherPopupWindowIds = new Set();
const internalSwitcherHostActivationTabIds = new Set();
const internalSwitcherHostFocusTokenByWindowId = new Map();
let internalFocusSuppressionSeq = 0;
const tabCaptureGenerationByTabId = new Map();
const windowCaptureGenerationByWindowId = new Map();
let activeSwitcherPopupWindowId = null;
let activeSwitcherPopupTab = null;
let activeSwitcherPopupOriginWindowId = null;
let lastSwitcherPopupOriginWindowId = null;
const preparingSwitcherPopupWindowPromisesByWindowId = new Map();
let tabSwitcherExtensionPageRequestSeq = 0;
let panelOpenSessionSeq = 0;
const activePanelSessionByHostTabId = new Map();

function getResolvedTabUrl(tab) {
  if (!tab || typeof tab !== 'object') {
    return '';
  }
  const directUrl = typeof tab.url === 'string' ? String(tab.url).trim() : '';
  if (directUrl) {
    return directUrl;
  }
  const pendingUrl = typeof tab.pendingUrl === 'string' ? String(tab.pendingUrl).trim() : '';
  return pendingUrl;
}

function isBrowserExtensionProtocol(protocol) {
  const normalized = String(protocol || '').toLowerCase();
  return normalized === 'chrome-extension:' ||
    normalized === 'moz-extension:' ||
    normalized === 'ms-browser-extension:';
}

function isBrowserInternalUrl(url) {
  const lower = String(url || '').toLowerCase();
  return lower.startsWith('chrome://') ||
    lower.startsWith('edge://') ||
    lower.startsWith('brave://') ||
    lower.startsWith('vivaldi://') ||
    lower.startsWith('opera://') ||
    lower.startsWith('about:');
}

const CHROME_EXTENSION_URL_PREFIX = 'chrome-extension://';

function isOwnExtensionPageUrl(url) {
  if (!url || !chrome || !chrome.runtime || !chrome.runtime.id) {
    return false;
  }
  const normalizedUrl = typeof url === 'string' ? url.trim() : String(url).trim();
  if (!normalizedUrl ||
      normalizedUrl.slice(0, CHROME_EXTENSION_URL_PREFIX.length).toLowerCase() !== CHROME_EXTENSION_URL_PREFIX) {
    return false;
  }
  try {
    const parsed = new URL(normalizedUrl);
    return parsed.protocol === 'chrome-extension:' && parsed.hostname === chrome.runtime.id;
  } catch (error) {
    return false;
  }
}

function isSwitcherPopupHostUrl(url) {
  if (!isOwnExtensionPageUrl(url)) {
    return false;
  }
  try {
    const parsed = new URL(url);
    return parsed.pathname === '/' + SWITCHER_POPUP_HOST_URL;
  } catch (error) {
    return false;
  }
}

function isSwitcherPopupHostTab(tab) {
  if (!tab || typeof tab !== 'object') {
    return false;
  }
  if (typeof tab.id === 'number' && switcherPopupHostTabIds.has(tab.id)) {
    return true;
  }
  return isSwitcherPopupHostUrl(getResolvedTabUrl(tab));
}

function isLikelyPdfUrl(url) {
  if (!url) {
    return false;
  }
  try {
    const parsed = new URL(url);
    const protocol = String(parsed.protocol || '').toLowerCase();
    if (protocol !== 'http:' && protocol !== 'https:' && protocol !== 'file:') {
      return false;
    }
    return String(parsed.pathname || '').toLowerCase().endsWith('.pdf');
  } catch (error) {
    return false;
  }
}

function canOpenOverlayOnUrl(url) {
  if (!url) {
    return false;
  }
  if (isBrowserInternalUrl(url)) {
    return false;
  }
  try {
    const parsed = new URL(url);
    const protocol = String(parsed.protocol || '').toLowerCase();
    if (isBrowserExtensionProtocol(protocol)) {
      return false;
    }
    if (protocol === 'file:') {
      return true;
    }
    if (protocol !== 'http:' && protocol !== 'https:') {
      return false;
    }
    const host = parsed.hostname.toLowerCase();
    const path = parsed.pathname.toLowerCase();
    if ((host === 'chrome.google.com' && path.startsWith('/webstore')) ||
        host === 'chromewebstore.google.com' ||
        (host === 'microsoftedge.microsoft.com' && path.startsWith('/addons')) ||
        host === 'addons.opera.com') {
      return false;
    }
  } catch (error) {
    return false;
  }
  return true;
}

function isTrackableDestinationTab(tab) {
  if (!tab || typeof tab.id !== 'number' || typeof tab.windowId !== 'number') {
    return false;
  }
  if (tab.windowType && tab.windowType !== 'normal') {
    return false;
  }
  // Never track the transient switcher popup window as a destination tab, even
  // if Service Worker restarted or events arrived before windows.create resolved.
  if (isSwitcherPopupHostTab(tab)) {
    return false;
  }
  const url = getResolvedTabUrl(tab);
  if (!url) {
    return false;
  }
  if (isBrowserInternalUrl(url)) {
    return true;
  }
  try {
    const parsed = new URL(url);
    const protocol = String(parsed.protocol || '').toLowerCase();
    return Boolean(protocol) && protocol !== 'javascript:' && protocol !== 'devtools:';
  } catch (error) {
    return false;
  }
}

function shouldTrackNormalSwitcherTab(tab) {
  return Boolean(tab && tab.incognito !== true && isTrackableDestinationTab(tab));
}

function shouldTrackIncognitoSwitcherTab(tab) {
  return Boolean(tab && tab.incognito === true && isTrackableDestinationTab(tab));
}

function shouldTrackSwitcherTab(tab) {
  return isTrackableDestinationTab(tab);
}

function isTabSwitcherExtensionPageMessageTarget(tab) {
  if (!tab || typeof tab.id !== 'number') {
    return false;
  }
  if (isSwitcherPopupHostTab(tab)) {
    return true;
  }
  return isOwnExtensionPageUrl(getResolvedTabUrl(tab));
}

function canHostSwitcherSurface(tab) {
  if (!tab || typeof tab.id !== 'number' || typeof tab.windowId !== 'number') {
    return false;
  }
  if (isSwitcherPopupHostTab(tab)) {
    return true;
  }
  if (tab.discarded === true) {
    return false;
  }
  const url = getResolvedTabUrl(tab);
  if (isOwnExtensionPageUrl(url)) {
    return true;
  }
  if (isLikelyPdfUrl(url)) {
    return false;
  }
  if (tab.status === 'loading') {
    return false;
  }
  return canOpenOverlayOnUrl(url);
}

function canActiveTabRelayShortcutRelease(tab) {
  if (!tab || typeof tab !== 'object') {
    return false;
  }
  if (isSwitcherPopupHostTab(tab)) {
    return true;
  }
  const url = getResolvedTabUrl(tab);
  if (!url) {
    return false;
  }
  if (isOwnExtensionPageUrl(url)) {
    return true;
  }
  if (isBrowserInternalUrl(url) || isLikelyPdfUrl(url)) {
    return false;
  }
  return canOpenOverlayOnUrl(url);
}

const recentTabTracker = RECENT_TAB_SWITCHER.createRecentTabTracker({
  limit: TAB_SWITCHER_LIMIT,
  thumbnailLimit: TAB_SWITCHER_THUMBNAIL_LIMIT,
  thumbnailTtlMs: TAB_SWITCHER_THUMBNAIL_TTL_MS,
  shouldIncludeTab: shouldTrackNormalSwitcherTab
});

// Ephemeral in-memory tracker strictly isolated to incognito tabs; never persisted.
const incognitoRecentTabTracker = RECENT_TAB_SWITCHER.createRecentTabTracker({
  limit: TAB_SWITCHER_LIMIT,
  thumbnailLimit: TAB_SWITCHER_THUMBNAIL_LIMIT,
  thumbnailTtlMs: TAB_SWITCHER_THUMBNAIL_TTL_MS,
  shouldIncludeTab: shouldTrackIncognitoSwitcherTab
});

function getTrackerForTab(tab) {
  return tab && tab.incognito === true ? incognitoRecentTabTracker : recentTabTracker;
}

const sessionStateStorage = STATE_STORAGE.createSessionStateStorage({
  tracker: recentTabTracker,
  getStorageArea: () => (chrome && chrome.storage ? (chrome.storage.session || chrome.storage.local || null) : null),
  getRuntimeError: () => (chrome && chrome.runtime && chrome.runtime.lastError ? chrome.runtime.lastError : null),
  beforeHydrate: () => ensureSwitcherSettingsLoaded().then((ok) => {
    if (!ok && !switcherSettingsLoaded) {
      recentTabTracker.reconfigure({
        limit: Math.max(...SETTINGS_SCHEMA.PANEL_TAB_COUNT_CHOICES),
        thumbnailLimit: Math.max(...SETTINGS_SCHEMA.THUMBNAIL_LIMIT_CHOICES),
        thumbnailTtlMs: Math.max(...SETTINGS_SCHEMA.THUMBNAIL_TTL_HOUR_CHOICES) * 60 * 60 * 1000
      });
    }
    return ok;
  }),
  onStorageSnapshot: (rawItems, storageArea) => {
    if (chrome && chrome.storage && storageArea === chrome.storage.session) {
      sessionCoordinator.hydrateDeferredCloseIndex(rawItems);
    }
  }
});

function ensureTabSwitcherStateLoaded() {
  return Promise.all([
    sessionStateStorage.ensureLoaded(),
    ensurePendingKeyObserverTabIdsLoaded()
  ]).then(([stateOk]) => stateOk);
}

function applyTrackerSettings() {
  const trackerConfig = {
    limit: panelTabCountCache,
    thumbnailLimit: thumbnailLimitCache,
    thumbnailTtlMs: thumbnailTtlHoursCache * 60 * 60 * 1000
  };
  if (recentTabTracker.reconfigure(trackerConfig) && sessionStateStorage.isLoaded()) {
    sessionStateStorage.schedulePersistAll();
  }
  incognitoRecentTabTracker.reconfigure(trackerConfig);
}

function getPanelAccentRgbForPayload() {
  return SETTINGS_SCHEMA.getPanelAccentRgb(panelAccentCache);
}

let switcherSettingsLoadPromise = null;

function ensureSwitcherSettingsLoaded() {
  if (switcherSettingsLoadPromise) {
    return switcherSettingsLoadPromise;
  }
  const storageArea = chrome && chrome.storage && chrome.storage.sync
    ? chrome.storage.sync
    : null;
  if (!storageArea || typeof storageArea.get !== 'function') {
    switcherSettingsLoaded = true;
    return Promise.resolve(false);
  }
  switcherSettingsLoadPromise = new Promise((resolve) => {
    try {
      storageArea.get(SETTINGS_SCHEMA.ALL_SYNC_KEYS.slice(), (result) => {
        if (chrome.runtime && chrome.runtime.lastError) {
          resolve(false);
          return;
        }
        const normalized = SETTINGS_SCHEMA.normalizeSettings(result);
        tabSwitcherEnabledCache = normalized.enabled;
        specialHostModeCache = normalized.specialHostMode;
        thumbnailLimitCache = normalized.thumbnailLimit;
        thumbnailTtlHoursCache = normalized.thumbnailTtlHours;
        panelTabCountCache = normalized.panelTabCount;
        panelThemeCache = normalized.panelTheme;
        panelAccentCache = normalized.panelAccent;
        showCloseButtonCache = normalized.showCloseButton;
        uiLanguageCache = normalized.uiLanguage;
        switcherSettingsLoaded = true;
        applyTrackerSettings();
        resolve(true);
      });
    } catch (error) {
      resolve(false);
    }
  });
  const pending = switcherSettingsLoadPromise;
  pending.then((ok) => {
    if (!ok && switcherSettingsLoadPromise === pending) {
      switcherSettingsLoadPromise = null;
    }
  });
  return switcherSettingsLoadPromise;
}

if (chrome.storage && chrome.storage.onChanged) {
  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== 'sync' || !changes) {
      return;
    }
    let trackerNeedsUpdate = false;
    if (changes[ENABLED_STORAGE_KEY]) {
      tabSwitcherEnabledCache = SETTINGS_SCHEMA.normalizeEnabled(changes[ENABLED_STORAGE_KEY].newValue);
    }
    if (changes[SPECIAL_HOST_MODE_STORAGE_KEY]) {
      specialHostModeCache = SETTINGS_SCHEMA.normalizeSpecialHostMode(changes[SPECIAL_HOST_MODE_STORAGE_KEY].newValue);
    }
    if (changes[THUMBNAIL_LIMIT_STORAGE_KEY]) {
      thumbnailLimitCache = SETTINGS_SCHEMA.normalizeThumbnailLimitChoice(changes[THUMBNAIL_LIMIT_STORAGE_KEY].newValue);
      trackerNeedsUpdate = true;
    }
    if (changes[THUMBNAIL_TTL_HOURS_STORAGE_KEY]) {
      thumbnailTtlHoursCache = SETTINGS_SCHEMA.normalizeThumbnailTtlHoursChoice(changes[THUMBNAIL_TTL_HOURS_STORAGE_KEY].newValue);
      trackerNeedsUpdate = true;
    }
    if (changes[PANEL_TAB_COUNT_STORAGE_KEY]) {
      panelTabCountCache = SETTINGS_SCHEMA.normalizePanelTabCountChoice(changes[PANEL_TAB_COUNT_STORAGE_KEY].newValue);
      trackerNeedsUpdate = true;
    }
    if (changes[PANEL_THEME_STORAGE_KEY]) {
      panelThemeCache = SETTINGS_SCHEMA.normalizePanelThemeChoice(changes[PANEL_THEME_STORAGE_KEY].newValue);
    }
    if (changes[PANEL_ACCENT_STORAGE_KEY]) {
      panelAccentCache = SETTINGS_SCHEMA.normalizePanelAccentChoice(changes[PANEL_ACCENT_STORAGE_KEY].newValue);
    }
    if (changes[SHOW_CLOSE_BUTTON_STORAGE_KEY]) {
      showCloseButtonCache = SETTINGS_SCHEMA.normalizeShowCloseButton(changes[SHOW_CLOSE_BUTTON_STORAGE_KEY].newValue);
    }
    if (changes[UI_LANGUAGE_STORAGE_KEY]) {
      uiLanguageCache = SETTINGS_SCHEMA.normalizeUiLanguageChoice(changes[UI_LANGUAGE_STORAGE_KEY].newValue);
    }
    if (trackerNeedsUpdate) {
      applyTrackerSettings();
    }
  });
}

ensureSwitcherSettingsLoaded();

const DEBUG_LOGS_STORAGE_KEY = 'quickswitch_debug_logs';
const DEBUG_LOGS_MAX_ENTRIES = 100;
const DEBUG_LOGS_PERSIST_DELAY_MS = 5000;
const DEBUG_LOG_INCOGNITO_TAB_ID_KEYS = Object.freeze(['tabId', 'activeTabId', 'hostTabId', 'targetId']);
const DEBUG_LOG_ENTRY_KEYS = new Set(['time', 'timestamp', 'level', 'category', 'message', 'details']);
const debugLogsMemoryCache = [];
let debugLogsLoaded = false;
let debugLogsLoadPromise = null;
let debugLogsGeneration = 0;
let debugLogsDirty = false;
let debugLogsWriteSeq = 0;
let debugLogsPersistTimer = null;
let debugLogsStorageMutationChain = Promise.resolve(true);

function queueDebugLogsStorageMutation(mutation) {
  const pending = debugLogsStorageMutationChain.then(mutation).catch(() => false);
  debugLogsStorageMutationChain = pending;
  return pending;
}

function didSanitizeChangeDebugLogEntry(raw, sanitized) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return true;
  }
  const rawKeys = Object.keys(raw);
  for (let i = 0; i < rawKeys.length; i++) {
    if (!DEBUG_LOG_ENTRY_KEYS.has(rawKeys[i])) {
      return true;
    }
  }
  if (
    raw.time !== sanitized.time ||
    raw.timestamp !== sanitized.timestamp ||
    raw.level !== sanitized.level ||
    raw.category !== sanitized.category ||
    raw.message !== sanitized.message
  ) {
    return true;
  }
  if (sanitized.details === undefined) {
    return raw.details !== undefined;
  }
  if (!raw.details || typeof raw.details !== 'object' || Array.isArray(raw.details)) {
    return true;
  }
  const rawDetailKeys = Object.keys(raw.details);
  const sanitizedDetailKeys = Object.keys(sanitized.details);
  if (rawDetailKeys.length !== sanitizedDetailKeys.length) {
    return true;
  }
  for (let i = 0; i < sanitizedDetailKeys.length; i++) {
    const key = sanitizedDetailKeys[i];
    if (!Object.prototype.hasOwnProperty.call(raw.details, key) || raw.details[key] !== sanitized.details[key]) {
      return true;
    }
  }
  return false;
}

function isIncognitoDebugLogContext(details) {
  if (!details || typeof details !== 'object') {
    return false;
  }
  if (details.incognito === true) {
    return true;
  }
  let hasNumericTabId = false;
  for (let i = 0; i < DEBUG_LOG_INCOGNITO_TAB_ID_KEYS.length; i++) {
    if (typeof details[DEBUG_LOG_INCOGNITO_TAB_ID_KEYS[i]] === 'number') {
      hasNumericTabId = true;
      break;
    }
  }
  if (!hasNumericTabId) {
    return false;
  }
  const incognitoStack = incognitoRecentTabTracker.getStackSnapshot();
  if (!incognitoStack.length) {
    return false;
  }
  for (let i = 0; i < DEBUG_LOG_INCOGNITO_TAB_ID_KEYS.length; i++) {
    const tabId = details[DEBUG_LOG_INCOGNITO_TAB_ID_KEYS[i]];
    if (typeof tabId !== 'number') {
      continue;
    }
    for (let j = 0; j < incognitoStack.length; j++) {
      const item = incognitoStack[j];
      if (item && item.id === tabId) {
        return true;
      }
    }
  }
  return false;
}

function appendDebugLog(category, message, details, level = 'info') {
  if (isIncognitoDebugLogContext(details)) {
    return;
  }
  const now = Date.now();
  const entry = QuickSwitchDebugLogs.sanitizeEntry({ timestamp: now, category, message, details, level });
  debugLogsMemoryCache.push(entry);
  if (debugLogsMemoryCache.length > DEBUG_LOGS_MAX_ENTRIES) {
    debugLogsMemoryCache.splice(0, debugLogsMemoryCache.length - DEBUG_LOGS_MAX_ENTRIES);
  }
  debugLogsDirty = true;
  debugLogsWriteSeq++;
  ensureDebugLogsLoaded();
  schedulePersistDebugLogs();
}

function schedulePersistDebugLogs() {
  if (!debugLogsDirty) {
    return;
  }
  ensureDebugLogsLoaded();
  if (debugLogsPersistTimer) {
    clearTimeout(debugLogsPersistTimer);
    debugLogsPersistTimer = null;
  }
  const generation = debugLogsGeneration;
  debugLogsPersistTimer = setTimeout(() => {
    debugLogsPersistTimer = null;
    ensureDebugLogsLoaded().then(ok => {
      if (!ok || !debugLogsDirty || generation !== debugLogsGeneration || !chrome || !chrome.storage || !chrome.storage.local) return;
      queueDebugLogsStorageMutation(() => {
        if (!debugLogsDirty || generation !== debugLogsGeneration) return false;
        const writeSeq = debugLogsWriteSeq;
        const snapshot = debugLogsMemoryCache.slice();
        return new Promise(resolve => {
          try {
            chrome.storage.local.set({ [DEBUG_LOGS_STORAGE_KEY]: snapshot }, () => {
              const succeeded = !(chrome.runtime && chrome.runtime.lastError);
              if (succeeded && generation === debugLogsGeneration) {
                if (debugLogsWriteSeq === writeSeq) {
                  debugLogsDirty = false;
                } else if (!debugLogsPersistTimer) {
                  schedulePersistDebugLogs();
                }
              }
              resolve(succeeded);
            });
          } catch (error) { resolve(false); }
        });
      });
    });
  }, DEBUG_LOGS_PERSIST_DELAY_MS);
}

function loadInitialDebugLogs() {
  if (!chrome || !chrome.storage || !chrome.storage.local) {
    debugLogsLoaded = true;
    return Promise.resolve(true);
  }
  const loadGeneration = debugLogsGeneration;
  return new Promise((resolve) => {
    try {
      chrome.storage.local.get([DEBUG_LOGS_STORAGE_KEY], (res) => {
        if (loadGeneration !== debugLogsGeneration) {
          resolve(debugLogsLoaded);
          return;
        }
        if (chrome.runtime && chrome.runtime.lastError) {
          resolve(false);
          return;
        }
        const stored = res && Array.isArray(res[DEBUG_LOGS_STORAGE_KEY]) ? res[DEBUG_LOGS_STORAGE_KEY] : [];
        if (!debugLogsLoaded) {
          const hadBufferedEntries = debugLogsMemoryCache.length > 0;
          let sanitizationChanged = stored.length > DEBUG_LOGS_MAX_ENTRIES;
          const sanitizedStored = stored.map((entry) => {
            const sanitized = QuickSwitchDebugLogs.sanitizeEntry(entry);
            if (!sanitizationChanged && didSanitizeChangeDebugLogEntry(entry, sanitized)) {
              sanitizationChanged = true;
            }
            return sanitized;
          });
          const combined = sanitizedStored.concat(debugLogsMemoryCache);
          debugLogsMemoryCache.splice(0, debugLogsMemoryCache.length, ...combined.slice(-DEBUG_LOGS_MAX_ENTRIES));
          debugLogsLoaded = true;
          if (sanitizationChanged || hadBufferedEntries) {
            debugLogsDirty = true;
            debugLogsWriteSeq++;
            schedulePersistDebugLogs();
          }
        }
        resolve(true);
      });
    } catch (error) {
      resolve(false);
    }
  });
}

function ensureDebugLogsLoaded() {
  if (debugLogsLoaded) return Promise.resolve(true);
  if (debugLogsLoadPromise) return debugLogsLoadPromise;
  const pending = loadInitialDebugLogs();
  debugLogsLoadPromise = pending;
  pending.then(ok => {
    if (!ok && debugLogsLoadPromise === pending) debugLogsLoadPromise = null;
  });
  return pending;
}

function getPortSenderTabId(port) {
  const senderTab = port && port.sender && port.sender.tab ? port.sender.tab : null;
  return senderTab && typeof senderTab.id === 'number' ? senderTab.id : null;
}

function getPortMessageTabId(port, message) {
  if (message && typeof message.tabId === 'number') {
    return message.tabId;
  }
  return getPortSenderTabId(port);
}

function clearTabSwitcherExtensionPagePending(record, ok, reason) {
  if (!record || !record.pending || typeof record.pending.forEach !== 'function') {
    return;
  }
  record.pending.forEach((pending) => {
    if (!pending) {
      return;
    }
    if (pending.timer) {
      clearTimeout(pending.timer);
    }
    if (typeof pending.callback === 'function') {
      pending.callback(Boolean(ok), reason || '');
    }
  });
  record.pending.clear();
}

function deleteTabSwitcherExtensionPagePort(tabId, port) {
  if (typeof tabId !== 'number') {
    return;
  }
  const record = tabSwitcherExtensionPagePortsByTabId.get(tabId);
  if (!record || (port && record.port !== port)) {
    return;
  }
  clearTabSwitcherExtensionPagePending(record, false, 'disconnected');
  tabSwitcherExtensionPagePortsByTabId.delete(tabId);
}

function notifyExtensionPagePortWaiters(tabId, record) {
  const waiters = extensionPagePortWaitersByTabId.get(tabId);
  if (!waiters || !waiters.length) {
    return;
  }
  extensionPagePortWaitersByTabId.delete(tabId);
  waiters.forEach((waiter) => {
    if (waiter.timer) {
      clearTimeout(waiter.timer);
    }
    waiter.resolve(record);
  });
}

function registerTabSwitcherExtensionPagePort(port, message) {
  const tabId = getPortMessageTabId(port, message);
  if (typeof tabId !== 'number') {
    return null;
  }
  const previous = tabSwitcherExtensionPagePortsByTabId.get(tabId);
  if (previous && previous.port !== port) {
    clearTabSwitcherExtensionPagePending(previous, false, 'replaced');
  }
  const record = previous && previous.port === port
    ? previous
    : {
      port,
      tabId,
      pending: new Map()
    };
  record.url = message && typeof message.url === 'string' ? message.url : (record.url || '');
  record.title = message && typeof message.title === 'string' ? message.title : (record.title || '');
  if (isSwitcherPopupHostUrl(record.url)) {
    switcherPopupHostTabIds.add(tabId);
  }
  tabSwitcherExtensionPagePortsByTabId.set(tabId, record);
  notifyExtensionPagePortWaiters(tabId, record);
  resolveSwitcherPopupReadyWaiters(tabId);
  return record;
}

function handleTabSwitcherExtensionPagePortMessage(port, message) {
  if (!message || typeof message !== 'object') {
    return;
  }
  if (message.action === 'registerTabSwitcherExtensionPage') {
    registerTabSwitcherExtensionPagePort(port, message);
    return;
  }
  if (message.action !== 'tabSwitcherExtensionPageResponse') {
    return;
  }
  const tabId = getPortMessageTabId(port, message);
  if (typeof tabId !== 'number' || typeof message.requestId !== 'number') {
    return;
  }
  const record = tabSwitcherExtensionPagePortsByTabId.get(tabId);
  if (!record || record.port !== port || !record.pending) {
    return;
  }
  const pending = record.pending.get(message.requestId);
  if (!pending) {
    return;
  }
  record.pending.delete(message.requestId);
  if (pending.timer) {
    clearTimeout(pending.timer);
  }
  if (typeof pending.callback === 'function') {
    pending.callback(Boolean(message.ok), message.reason || '', message);
  }
}

function registerTabSwitcherExtensionPagePortConnection(port) {
  if (!port || port.name !== TAB_SWITCHER_EXTENSION_PAGE_PORT_NAME) {
    return;
  }
  registerTabSwitcherExtensionPagePort(port, {
    action: 'registerTabSwitcherExtensionPage',
    tabId: getPortSenderTabId(port),
    url: port.sender && typeof port.sender.url === 'string' ? port.sender.url : '',
    title: ''
  });
  port.onMessage.addListener((message) => {
    handleTabSwitcherExtensionPagePortMessage(port, message);
  });
  port.onDisconnect.addListener(() => {
    deleteTabSwitcherExtensionPagePort(getPortSenderTabId(port), port);
    Array.from(tabSwitcherExtensionPagePortsByTabId.entries()).forEach(([tabId, record]) => {
      if (record && record.port === port) {
        deleteTabSwitcherExtensionPagePort(tabId, port);
      }
    });
  });
}

function sendOverExtensionPageRecord(record, message, callback) {
  const requestId = ++tabSwitcherExtensionPageRequestSeq;
  const payload = {
    ...(message && typeof message === 'object' ? message : {}),
    requestId
  };
  const timer = setTimeout(() => {
    if (!record.pending || !record.pending.has(requestId)) {
      return;
    }
    record.pending.delete(requestId);
    if (typeof callback === 'function') {
      callback(false, 'extension-page-timeout');
    }
  }, 1000);
  record.pending.set(requestId, {
    callback,
    timer
  });
  try {
    record.port.postMessage(payload);
    return true;
  } catch (error) {
    clearTimeout(timer);
    record.pending.delete(requestId);
    if (typeof callback === 'function') {
      callback(false, error && error.message ? error.message : 'extension-page-post-failed');
    }
    return false;
  }
}

function postTabSwitcherMessageToExtensionPage(tab, message, callback) {
  if (!tab || typeof tab.id !== 'number' || !isTabSwitcherExtensionPageMessageTarget(tab)) {
    if (typeof callback === 'function') {
      callback(false, 'not-extension-page');
    }
    return false;
  }
  const immediate = tabSwitcherExtensionPagePortsByTabId.get(tab.id);
  if (immediate && immediate.port && typeof immediate.port.postMessage === 'function') {
    return sendOverExtensionPageRecord(immediate, message, callback);
  }
  const waiter = {
    timer: null,
    resolve: (record) => {
      if (!record || !record.port || typeof record.port.postMessage !== 'function') {
        if (typeof callback === 'function') {
          callback(false, 'extension-page-port-missing');
        }
        return;
      }
      sendOverExtensionPageRecord(record, message, callback);
    }
  };
  waiter.timer = setTimeout(() => {
    const list = extensionPagePortWaitersByTabId.get(tab.id);
    if (list) {
      const idx = list.indexOf(waiter);
      if (idx !== -1) list.splice(idx, 1);
      if (!list.length) extensionPagePortWaitersByTabId.delete(tab.id);
    }
    if (typeof callback === 'function') {
      callback(false, 'extension-page-port-missing');
    }
  }, TAB_SWITCHER_EXTENSION_PAGE_PORT_WAIT_MS);
  const existingWaiters = extensionPagePortWaitersByTabId.get(tab.id) || [];
  existingWaiters.push(waiter);
  extensionPagePortWaitersByTabId.set(tab.id, existingWaiters);
  return true;
}

function getOpenTabSwitcherStateInPage(_hostId) {
  const state = window._quickswitchTabSwitcherHostState_2026_unique_;
  const host = state && typeof state === 'object' ? state.activeHost : null;
  const owned = Boolean(
    host &&
    (!state.ownedHosts || typeof state.ownedHosts.has !== 'function' || state.ownedHosts.has(host))
  );
  const connected = Boolean(
    host &&
    (typeof host.isConnected === 'boolean' ? host.isConnected : Boolean(host.parentNode))
  );
  return {
    ok: true,
    open: Boolean(owned && connected && state.closing !== true)
  };
}

function updateTabSwitcherThumbnailInPage(update, _hostId) {
  const state = window._quickswitchTabSwitcherHostState_2026_unique_;
  const host = state && typeof state === 'object' ? state.activeHost : null;
  const owned = Boolean(
    host &&
    (!state.ownedHosts || typeof state.ownedHosts.has !== 'function' || state.ownedHosts.has(host))
  );
  const connected = Boolean(
    host &&
    (typeof host.isConnected === 'boolean' ? host.isConnected : Boolean(host.parentNode))
  );
  if (!owned || !connected || typeof host._quickswitchTabSwitcherUpdateThumbnail !== 'function') {
    return { ok: false, reason: 'tab_switcher_host_missing' };
  }
  return host._quickswitchTabSwitcherUpdateThumbnail(update) || { ok: true };
}

function updateTabSwitcherFaviconsInPage(payload, _hostId) {
  const state = window._quickswitchTabSwitcherHostState_2026_unique_;
  const host = state && typeof state === 'object' ? state.activeHost : null;
  const owned = Boolean(
    host &&
    (!state.ownedHosts || typeof state.ownedHosts.has !== 'function' || state.ownedHosts.has(host))
  );
  const connected = Boolean(
    host &&
    (typeof host.isConnected === 'boolean' ? host.isConnected : Boolean(host.parentNode))
  );
  if (!owned || !connected || typeof host._quickswitchTabSwitcherUpdateFavicons !== 'function') {
    return { ok: false, reason: 'tab_switcher_host_missing' };
  }
  return host._quickswitchTabSwitcherUpdateFavicons(payload) || { ok: true };
}

function commitOpenTabSwitcherFromShortcutReleaseInPage(_hostId) {
  const state = window._quickswitchTabSwitcherHostState_2026_unique_;
  const host = state && typeof state === 'object' ? state.activeHost : null;
  const owned = Boolean(
    host &&
    (!state.ownedHosts || typeof state.ownedHosts.has !== 'function' || state.ownedHosts.has(host))
  );
  const connected = Boolean(
    host &&
    (typeof host.isConnected === 'boolean' ? host.isConnected : Boolean(host.parentNode))
  );
  if (!owned || !connected || typeof host._quickswitchTabSwitcherCommitFromShortcutRelease !== 'function') {
    return { ok: false, committed: false };
  }
  return {
    ok: true,
    committed: host._quickswitchTabSwitcherCommitFromShortcutRelease() === true
  };
}

function getFailedOpenTabSwitcherState() {
  return { ok: false, open: false };
}

function normalizeTabSwitcherHostOkResponse(response) {
  return response && response.ok === true ? true : null;
}

function normalizeTabSwitcherCommitResponse(response) {
  if (!response || typeof response.committed !== 'boolean') {
    return null;
  }
  if (response.ok === true) {
    return response.committed === true;
  }
  if (response.ok === false && response.committed === false) {
    return false;
  }
  return null;
}

function normalizeOpenTabSwitcherStateResponse(response) {
  if (!response || response.ok !== true || typeof response.open !== 'boolean') {
    return null;
  }
  return {
    ok: true,
    open: response.open === true
  };
}

function normalizeTabSwitcherHostOkScriptResults(results) {
  return Array.isArray(results) &&
    results.some((item) => item && item.result && item.result.ok === true)
    ? true
    : null;
}

function normalizeTabSwitcherCommitScriptResults(results) {
  const result = Array.isArray(results)
    ? results.find((item) => (
      item &&
      item.result &&
      item.result.ok === true &&
      typeof item.result.committed === 'boolean'
    ))
    : null;
  return result && result.result ? result.result.committed === true : null;
}

function normalizeOpenTabSwitcherStateScriptResults(results) {
  const result = Array.isArray(results)
    ? results.find((item) => (
      item &&
      item.result &&
      item.result.ok === true &&
      typeof item.result.open === 'boolean'
    ))
    : null;
  return result && result.result
    ? {
      ok: true,
      open: result.result.open === true
    }
    : null;
}

function runTabSwitcherHostScript(tabId, scriptFunc, scriptArgs, normalizeResults, fallbackValue) {
  if (typeof tabId !== 'number' ||
      !chrome ||
      !chrome.scripting ||
      typeof chrome.scripting.executeScript !== 'function' ||
      typeof scriptFunc !== 'function') {
    return Promise.resolve(fallbackValue);
  }
  const normalize = typeof normalizeResults === 'function'
    ? normalizeResults
    : normalizeTabSwitcherHostOkScriptResults;
  return new Promise((resolve) => {
    try {
      chrome.scripting.executeScript({
        target: { tabId },
        func: scriptFunc,
        args: Array.isArray(scriptArgs) ? scriptArgs : []
      }, (results) => {
        if (chrome.runtime && chrome.runtime.lastError) {
          resolve(fallbackValue);
          return;
        }
        const normalized = normalize(results);
        resolve(normalized === null ? fallbackValue : normalized);
      });
    } catch (error) {
      resolve(fallbackValue);
    }
  });
}

function sendTabSwitcherHostMessage(tab, payload, optionsArg) {
  const tabId = tab && typeof tab.id === 'number' ? tab.id : null;
  const options = optionsArg && typeof optionsArg === 'object' ? optionsArg : {};
  const fallbackValue = Object.prototype.hasOwnProperty.call(options, 'fallbackValue')
    ? options.fallbackValue
    : false;
  const allowScriptFallback = options.allowScriptFallback !== false;
  if (typeof tabId !== 'number' || !payload || typeof payload !== 'object') {
    return Promise.resolve(fallbackValue);
  }
  const normalizeResponse = typeof options.normalizeResponse === 'function'
    ? options.normalizeResponse
    : normalizeTabSwitcherHostOkResponse;
  if (isTabSwitcherExtensionPageMessageTarget(tab)) {
    return new Promise((resolve) => {
      postTabSwitcherMessageToExtensionPage(tab, payload, (ok, _reason, response) => {
        if (ok) {
          const normalized = normalizeResponse(response || { ok: true });
          if (normalized !== null) {
            resolve(normalized);
            return;
          }
        }
        resolve(fallbackValue);
      });
    });
  }
  const runScriptFallback = () => (allowScriptFallback
    ? runTabSwitcherHostScript(
      tabId,
      options.scriptFunc,
      options.scriptArgs,
      options.normalizeScriptResults,
      fallbackValue
    )
    : Promise.resolve(fallbackValue));
  if (!chrome || !chrome.tabs || typeof chrome.tabs.sendMessage !== 'function') {
    return allowScriptFallback ? runScriptFallback() : Promise.resolve(fallbackValue);
  }
  if (allowScriptFallback && !panelInjectedTabIds.has(tabId)) {
    return runScriptFallback();
  }
  return new Promise((resolve) => {
    try {
      chrome.tabs.sendMessage(tabId, payload, { frameId: 0 }, (response) => {
        if (!(chrome.runtime && chrome.runtime.lastError)) {
          const normalized = normalizeResponse(response);
          if (normalized !== null) {
            resolve(normalized);
            return;
          }
        }
        if (!allowScriptFallback) {
          resolve(fallbackValue);
          return;
        }
        panelInjectedTabIds.delete(tabId);
        runScriptFallback().then(resolve).catch(() => resolve(fallbackValue));
      });
    } catch (error) {
      if (!allowScriptFallback) {
        resolve(fallbackValue);
        return;
      }
      panelInjectedTabIds.delete(tabId);
      runScriptFallback().then(resolve).catch(() => resolve(fallbackValue));
    }
  });
}

function setTabSwitcherCaptureVisibility(tab, hidden, captureToken, skipIfOpen) {
  return sendTabSwitcherHostMessage(tab, {
    action: 'setTabSwitcherCaptureVisibility', hidden: Boolean(hidden), captureToken, skipIfOpen: Boolean(skipIfOpen)
  }, {
    scriptFunc: globalThis.QuickSwitchCaptureGuard && globalThis.QuickSwitchCaptureGuard.setCaptureVisibilityInPage,
    scriptArgs: [Boolean(hidden), TAB_SWITCHER_HOST_ID, captureToken, Boolean(skipIfOpen)],
    normalizeResponse: response => response && response.ok === true ? response : null,
    normalizeScriptResults: results => {
      const match = Array.isArray(results) && results.find(item => item && item.result && item.result.ok === true);
      return match ? match.result : null;
    },
    fallbackValue: { ok: false, reason: 'capture-guard-unavailable' }
  });
}

function getOpenTabSwitcherState(tab, optionsArg) {
  const options = optionsArg && typeof optionsArg === 'object' ? optionsArg : {};
  const payload = {
    action: 'getOpenTabSwitcherState'
  };
  return sendTabSwitcherHostMessage(tab, payload, {
    scriptFunc: getOpenTabSwitcherStateInPage,
    scriptArgs: [TAB_SWITCHER_HOST_ID],
    normalizeResponse: normalizeOpenTabSwitcherStateResponse,
    normalizeScriptResults: normalizeOpenTabSwitcherStateScriptResults,
    fallbackValue: getFailedOpenTabSwitcherState(),
    allowScriptFallback: options.allowScriptFallback !== false
  });
}

function postTabSwitcherThumbnailUpdate(tab, update) {
  if (!update || typeof update !== 'object') {
    return Promise.resolve(false);
  }
  const payload = {
    action: 'updateTabSwitcherThumbnail',
    ...update
  };
  return sendTabSwitcherHostMessage(tab, payload, {
    scriptFunc: updateTabSwitcherThumbnailInPage,
    scriptArgs: [payload, TAB_SWITCHER_HOST_ID],
    fallbackValue: false
  });
}

function postTabSwitcherFaviconUpdates(tab, updates, sessionId) {
  if (!tab || typeof tab.id !== 'number' || tab.incognito === true || !Array.isArray(updates) || !updates.length) {
    return Promise.resolve(false);
  }
  const payload = {
    action: 'updateTabSwitcherFavicons',
    sessionId: typeof sessionId === 'number' ? sessionId : null,
    updates
  };
  return sendTabSwitcherHostMessage(tab, payload, {
    scriptFunc: updateTabSwitcherFaviconsInPage,
    scriptArgs: [payload, TAB_SWITCHER_HOST_ID],
    fallbackValue: false
  });
}

function commitOpenTabSwitcherFromShortcutReleaseOnTab(tab) {
  return sendTabSwitcherHostMessage(tab, {
    action: 'commitOpenTabSwitcherFromShortcutRelease'
  }, {
    scriptFunc: commitOpenTabSwitcherFromShortcutReleaseInPage,
    scriptArgs: [TAB_SWITCHER_HOST_ID],
    normalizeResponse: normalizeTabSwitcherCommitResponse,
    normalizeScriptResults: normalizeTabSwitcherCommitScriptResults,
    fallbackValue: false
  });
}

function beginTabSwitcherOpening(tab, source) {
  return sessionCoordinator.beginOpening(tab, source);
}

function isTabSwitcherOpeningForCapture(tab) {
  return sessionCoordinator.isOpeningForCapture(tab);
}

const thumbnailPipeline = QUICK_SWITCH_THUMBNAILS.createThumbnailPipeline({
  chromeApi: chrome,
  tracker: recentTabTracker,
  getTrackerForTab,
  getResolvedTabUrl,
  shouldTrackSwitcherTab,
  canCaptureTab: (tab) => {
    if (!tab || isSwitcherPopupHostTab(tab)) {
      return false;
    }
    const url = getResolvedTabUrl(tab);
    return isOwnExtensionPageUrl(url) || canOpenOverlayOnUrl(url);
  },
  setTabSwitcherCaptureVisibility,
  getOpenTabSwitcherState,
  postTabSwitcherThumbnailUpdate,
  schedulePersistState: () => sessionStateStorage.schedulePersistThumbnails(),
  isTabSwitcherOpeningForCapture,
  getTabCaptureGeneration: tabId => tabCaptureGenerationByTabId.get(tabId) || 0,
  getWindowCaptureGeneration: windowId => windowCaptureGenerationByWindowId.get(windowId) || 0
});

const markSwitcherThumbnailPriorityForItems = thumbnailPipeline.markSwitcherThumbnailPriorityForItems;
const captureSwitcherThumbnailForTab = thumbnailPipeline.captureSwitcherThumbnailForTab;
const scheduleSwitcherThumbnailCapture = thumbnailPipeline.scheduleSwitcherThumbnailCapture;
const clearScheduledSwitcherThumbnailCapture = thumbnailPipeline.clearScheduledSwitcherThumbnailCapture;
const clearPendingSwitcherThumbnailCapture = thumbnailPipeline.clearPendingSwitcherThumbnailCapture;
const clearSwitcherThumbnailPriority = thumbnailPipeline.clearSwitcherThumbnailPriority;
const getSwitcherThumbnailStateForPayload = thumbnailPipeline.getSwitcherThumbnailStateForPayload;
const shouldPreCaptureActiveSwitcherThumbnailBeforePayload = thumbnailPipeline.shouldPreCaptureActiveSwitcherThumbnailBeforePayload;

function recordRecentSwitcherTab(tab, at) {
  const tracker = getTrackerForTab(tab);
  if (!tracker || typeof tracker.recordTab !== 'function') {
    return null;
  }
  const snapshot = tracker.recordTab(tab, at);
  if (snapshot && (!tab || tab.incognito !== true)) {
    sessionStateStorage.schedulePersistStack();
  }
  return snapshot;
}

function updateRecentSwitcherTab(tab, at) {
  const tracker = getTrackerForTab(tab);
  if (!tracker || typeof tracker.updateTab !== 'function') {
    return null;
  }
  const previousUrl = (!tab || tab.incognito !== true)
    ? ((tracker.getStackSnapshot().find((item) => item && item.id === tab.id) || {}).url || '')
    : '';
  const snapshot = tracker.updateTab(tab, at);
  if (snapshot && (!tab || tab.incognito !== true)) {
    sessionStateStorage.schedulePersistStack();
    if (previousUrl && previousUrl !== snapshot.url) {
      sessionStateStorage.removeTabThumbnailFromStorage(tab.id);
    }
  }
  return snapshot;
}

function removeRecentSwitcherTab(tabId) {
  clearSwitcherThumbnailPriority(tabId);
  clearScheduledSwitcherThumbnailCapture(tabId);
  incognitoRecentTabTracker.removeTab(tabId);
  const removedFromNormal = recentTabTracker.removeTab(tabId);
  if (!sessionStateStorage.isLoaded()) {
    sessionStateStorage.onTabRemoved(tabId);
    return;
  }
  if (removedFromNormal) {
    sessionStateStorage.removeTabThumbnailFromStorage(tabId);
    sessionStateStorage.schedulePersistStack();
  }
}

const FAVICON_CACHE_MAX_ENTRIES = 128;
const FAVICON_NEGATIVE_CACHE_MAX_ENTRIES = 128;
const FAVICON_NEGATIVE_CACHE_TTL_MS = 5 * 60 * 1000;
const FAVICON_FETCH_TIMEOUT_MS = 120;
const FAVICON_IPC_BATCH_WINDOW_MS = 16;
const FAVICON_REMOTE_FETCH_TIMEOUT_MS = 3000;
const FAVICON_MAX_BYTES = 256 * 1024;
const OWN_EXTENSION_ICON_CACHE_KEY = '__quickswitch_own_extension_icon__';
const DEFAULT_FAVICON_PROBE_PAGE_URL = 'https://quickswitch-default-favicon-probe.invalid/';
const faviconDataUrlCache = new Map();
const faviconNegativeCache = new Map();
const faviconFetchInFlight = new Map();
let defaultServiceFaviconDataUrlPromise = null;

function getOwnFaviconServiceUrl(pageUrl) {
  const resolved = String(pageUrl || '').trim();
  if (!resolved || !chrome || !chrome.runtime || typeof chrome.runtime.getURL !== 'function') {
    return '';
  }
  try {
    const protocol = String(new URL(resolved).protocol || '').toLowerCase();
    if (protocol !== 'http:' && protocol !== 'https:') {
      return '';
    }
  } catch (error) {
    return '';
  }
  return `${chrome.runtime.getURL('_favicon/')}?pageUrl=${encodeURIComponent(resolved)}&size=32`;
}

function parseIpv4Octets(hostname) {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(hostname);
  if (!match) {
    return null;
  }
  const octets = [
    Number(match[1]),
    Number(match[2]),
    Number(match[3]),
    Number(match[4])
  ];
  for (let i = 0; i < octets.length; i += 1) {
    if (!Number.isInteger(octets[i]) || octets[i] < 0 || octets[i] > 255) {
      return null;
    }
  }
  return octets;
}

function isPrivateOrLoopbackIpv4(octets) {
  if (!octets || octets.length !== 4) {
    return true;
  }
  const [a, b] = octets;
  if (a === 0 || a === 10 || a === 127) {
    return true;
  }
  if (a === 169 && b === 254) {
    return true;
  }
  if (a === 172 && b >= 16 && b <= 31) {
    return true;
  }
  if (a === 192 && b === 168) {
    return true;
  }
  if (a === 100 && b >= 64 && b <= 127) {
    return true;
  }
  return false;
}

function parseIpv6Groups(rawAddress) {
  let addr = String(rawAddress || '').trim().toLowerCase();
  if (addr.startsWith('[') && addr.endsWith(']')) {
    addr = addr.slice(1, -1);
  }
  const zoneIdx = addr.indexOf('%');
  if (zoneIdx !== -1) {
    addr = addr.slice(0, zoneIdx);
  }
  if (!addr) {
    return null;
  }
  // Normalize embedded IPv4 tail (e.g. ::ffff:127.0.0.1) into two 16-bit hex groups.
  const lastColon = addr.lastIndexOf(':');
  if (lastColon !== -1 && addr.slice(lastColon + 1).includes('.')) {
    const ipv4 = parseIpv4Octets(addr.slice(lastColon + 1));
    if (!ipv4) {
      return null;
    }
    const hi = ((ipv4[0] << 8) | ipv4[1]).toString(16);
    const lo = ((ipv4[2] << 8) | ipv4[3]).toString(16);
    addr = `${addr.slice(0, lastColon + 1)}${hi}:${lo}`;
  }
  const parts = addr.split('::');
  if (parts.length > 2) {
    return null;
  }
  const parseSide = (side) => {
    if (!side) {
      return [];
    }
    const tokens = side.split(':');
    const out = [];
    for (let i = 0; i < tokens.length; i += 1) {
      if (!/^[0-9a-f]{1,4}$/.test(tokens[i])) {
        return null;
      }
      out.push(parseInt(tokens[i], 16));
    }
    return out;
  };
  const left = parseSide(parts[0]);
  const right = parts.length === 2 ? parseSide(parts[1]) : [];
  if (!left || !right) {
    return null;
  }
  if (parts.length === 1) {
    return left.length === 8 ? left : null;
  }
  const missing = 8 - (left.length + right.length);
  if (missing < 1) {
    return null;
  }
  return left.concat(new Array(missing).fill(0), right);
}

function isPrivateOrLoopbackIpv6(rawAddress) {
  const groups = parseIpv6Groups(rawAddress);
  if (!groups) {
    return true;
  }
  const isAllZeroPrefix5 = groups[0] === 0 && groups[1] === 0 && groups[2] === 0 && groups[3] === 0 && groups[4] === 0;
  // Unspecified (::) and loopback (::1)
  if (isAllZeroPrefix5 && groups[5] === 0 && groups[6] === 0 && (groups[7] === 0 || groups[7] === 1)) {
    return true;
  }
  // Unique local fc00::/7
  if ((groups[0] & 0xfe00) === 0xfc00) {
    return true;
  }
  // Link-local fe80::/10
  if ((groups[0] & 0xffc0) === 0xfe80) {
    return true;
  }
  // Reject all IPv4-mapped IPv6 literals (::ffff:0:0/96)
  if (isAllZeroPrefix5 && groups[5] === 0xffff) {
    return true;
  }
  // Deprecated IPv4-compatible IPv6 (::a.b.c.d)
  if (isAllZeroPrefix5 && groups[5] === 0) {
    const octets = [
      (groups[6] >> 8) & 0xff,
      groups[6] & 0xff,
      (groups[7] >> 8) & 0xff,
      groups[7] & 0xff
    ];
    if (isPrivateOrLoopbackIpv4(octets)) {
      return true;
    }
  }
  return false;
}

function isPrivateOrLoopbackHostname(hostname) {
  const normalized = String(hostname || '').trim().toLowerCase().replace(/\.+$/, '');
  if (!normalized) {
    return true;
  }
  if (normalized === 'localhost' || normalized.endsWith('.localhost')) {
    return true;
  }
  if ((normalized.startsWith('[') && normalized.endsWith(']')) || normalized.includes(':')) {
    return isPrivateOrLoopbackIpv6(normalized);
  }
  const ipv4 = parseIpv4Octets(normalized);
  if (ipv4) {
    return isPrivateOrLoopbackIpv4(ipv4);
  }
  return false;
}

function getRemoteFaviconFallbackUrl(tab, pageUrl) {
  if (!tab || tab.incognito === true || typeof tab.favIconUrl !== 'string') {
    return '';
  }
  const raw = tab.favIconUrl.trim();
  if (!raw || raw.startsWith('data:image/')) {
    return '';
  }
  const resolvedTabUrl = String(pageUrl || getResolvedTabUrl(tab) || '').trim();
  if (!resolvedTabUrl) {
    return '';
  }
  try {
    const tabParsed = new URL(resolvedTabUrl);
    const tabProtocol = String(tabParsed.protocol || '').toLowerCase();
    if ((tabProtocol !== 'http:' && tabProtocol !== 'https:') || !tabParsed.origin || tabParsed.origin === 'null') {
      return '';
    }
    const favParsed = new URL(raw);
    const favProtocol = String(favParsed.protocol || '').toLowerCase();
    if (favProtocol !== 'http:' && favProtocol !== 'https:') {
      return '';
    }
    if (favParsed.username || favParsed.password) {
      return '';
    }
    if (tabProtocol === 'https:' && favProtocol !== 'https:') {
      return '';
    }
    if (favParsed.origin !== tabParsed.origin) {
      return '';
    }
    if (isPrivateOrLoopbackHostname(favParsed.hostname)) {
      return '';
    }
    return favParsed.href;
  } catch (error) {
    return '';
  }
}

function normalizeHttpFaviconUrl(rawUrl) {
  if (typeof rawUrl !== 'string') {
    return '';
  }
  const raw = rawUrl.trim();
  if (!raw || raw.startsWith('data:image/')) {
    return '';
  }
  try {
    const parsed = new URL(raw);
    const protocol = String(parsed.protocol || '').toLowerCase();
    if (protocol !== 'http:' && protocol !== 'https:') {
      return '';
    }
    if (parsed.username || parsed.password) {
      return '';
    }
    return parsed.href;
  } catch (error) {
    return '';
  }
}

function getCachedFaviconDataUrl(cacheKey) {
  if (!cacheKey || !faviconDataUrlCache.has(cacheKey)) {
    return '';
  }
  const value = faviconDataUrlCache.get(cacheKey);
  faviconDataUrlCache.delete(cacheKey);
  faviconDataUrlCache.set(cacheKey, value);
  return value;
}

function setCachedFaviconDataUrl(cacheKey, dataUrl) {
  if (!cacheKey || typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/')) {
    return;
  }
  faviconNegativeCache.delete(cacheKey);
  if (faviconDataUrlCache.has(cacheKey)) {
    faviconDataUrlCache.delete(cacheKey);
  }
  while (faviconDataUrlCache.size >= FAVICON_CACHE_MAX_ENTRIES) {
    const oldestKey = faviconDataUrlCache.keys().next().value;
    if (oldestKey === undefined) {
      break;
    }
    faviconDataUrlCache.delete(oldestKey);
  }
  faviconDataUrlCache.set(cacheKey, dataUrl);
}

function hasFreshNegativeFaviconCacheEntry(cacheKey) {
  if (!cacheKey || !faviconNegativeCache.has(cacheKey)) {
    return false;
  }
  const expiresAt = faviconNegativeCache.get(cacheKey);
  if (!Number.isFinite(expiresAt) || Date.now() >= expiresAt) {
    faviconNegativeCache.delete(cacheKey);
    return false;
  }
  faviconNegativeCache.delete(cacheKey);
  faviconNegativeCache.set(cacheKey, expiresAt);
  return true;
}

function setNegativeFaviconCacheEntry(cacheKey) {
  if (!cacheKey) {
    return;
  }
  const expiresAt = Date.now() + FAVICON_NEGATIVE_CACHE_TTL_MS;
  if (faviconNegativeCache.has(cacheKey)) {
    faviconNegativeCache.delete(cacheKey);
  }
  while (faviconNegativeCache.size >= FAVICON_NEGATIVE_CACHE_MAX_ENTRIES) {
    const oldestKey = faviconNegativeCache.keys().next().value;
    if (oldestKey === undefined) {
      break;
    }
    faviconNegativeCache.delete(oldestKey);
  }
  faviconNegativeCache.set(cacheKey, expiresAt);
}

function arrayBufferToBase64(buffer) {
  if (!buffer || !buffer.byteLength || typeof btoa !== 'function') {
    return '';
  }
  const bytes = ArrayBuffer.isView(buffer)
    ? new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength)
    : new Uint8Array(buffer);
  if (!bytes.length || bytes.length > FAVICON_MAX_BYTES) {
    return '';
  }
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    binary += String.fromCharCode.apply(null, chunk);
  }
  return btoa(binary);
}

function sniffFaviconMimeType(bytes, rawContentType) {
  if (!bytes || !bytes.length) {
    return '';
  }
  if (rawContentType && rawContentType.startsWith('image/')) {
    return rawContentType;
  }
  const isGenericOrEmptyType = !rawContentType ||
    rawContentType === 'application/octet-stream' ||
    rawContentType === 'binary/octet-stream' ||
    rawContentType === 'text/xml' ||
    rawContentType === 'application/xml';
  if (!isGenericOrEmptyType) {
    return '';
  }
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (bytes.length >= 4 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4E && bytes[3] === 0x47) {
    return 'image/png';
  }
  // ICO: 00 00 01 00
  if (bytes.length >= 4 && bytes[0] === 0x00 && bytes[1] === 0x00 && bytes[2] === 0x01 && bytes[3] === 0x00) {
    return 'image/x-icon';
  }
  // GIF: 47 49 46 38
  if (bytes.length >= 4 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) {
    return 'image/gif';
  }
  // JPEG: FF D8 FF
  if (bytes.length >= 3 && bytes[0] === 0xFF && bytes[1] === 0xD8 && bytes[2] === 0xFF) {
    return 'image/jpeg';
  }
  // WebP: RIFF....WEBP
  if (bytes.length >= 12 &&
      bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
      bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) {
    return 'image/webp';
  }
  // Inspect ASCII prefix for SVG or HTML/text error bodies.
  const probeLen = Math.min(bytes.length, 512);
  let textPrefix = '';
  for (let i = 0; i < probeLen; i += 1) {
    textPrefix += String.fromCharCode(bytes[i]);
  }
  const trimmed = textPrefix.replace(/^\uFEFF|^\xEF\xBB\xBF/, '').trimStart().toLowerCase();
  if (trimmed.startsWith('<svg') || (trimmed.startsWith('<?xml') && trimmed.includes('<svg'))) {
    return 'image/svg+xml';
  }
  if (rawContentType === 'text/xml' || rawContentType === 'application/xml') {
    return '';
  }
  if (trimmed.startsWith('<!doctype') || trimmed.startsWith('<html') || trimmed.startsWith('<head') || trimmed.startsWith('<body')) {
    return '';
  }
  return '';
}

async function readResponseBytesWithLimit(response, maxBytes, controller) {
  if (response.body && typeof response.body.getReader === 'function') {
    const reader = response.body.getReader();
    const chunks = [];
    let totalBytes = 0;
    try {
      while (true) {
        const step = await reader.read();
        if (!step || step.done) {
          break;
        }
        const value = step.value;
        if (!value) {
          continue;
        }
        const chunk = ArrayBuffer.isView(value)
          ? new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
          : new Uint8Array(value);
        if (!chunk.byteLength) {
          continue;
        }
        totalBytes += chunk.byteLength;
        if (totalBytes > maxBytes) {
          if (typeof reader.cancel === 'function') {
            try {
              await Promise.resolve(reader.cancel()).catch(() => {});
            } catch (cancelError) {
              // Ignore cancel errors.
            }
          }
          if (controller) {
            try {
              controller.abort();
            } catch (abortError) {
              // Ignore abort errors.
            }
          }
          return null;
        }
        chunks.push(chunk);
      }
    } finally {
      if (typeof reader.releaseLock === 'function') {
        try {
          reader.releaseLock();
        } catch (releaseError) {
          // Ignore releaseLock errors.
        }
      }
    }
    if (!totalBytes) {
      return null;
    }
    if (chunks.length === 1) {
      return chunks[0];
    }
    const combined = new Uint8Array(totalBytes);
    let offset = 0;
    for (let i = 0; i < chunks.length; i += 1) {
      combined.set(chunks[i], offset);
      offset += chunks[i].byteLength;
    }
    return combined;
  }
  if (typeof response.arrayBuffer === 'function') {
    const buffer = await response.arrayBuffer();
    if (!buffer || !buffer.byteLength || buffer.byteLength > maxBytes) {
      return null;
    }
    return new Uint8Array(buffer);
  }
  return null;
}

async function fetchFaviconResult(url, options) {
  if (!url || typeof fetch !== 'function') {
    return { dataUrl: '', rawContentType: '' };
  }
  const opts = options && typeof options === 'object' ? options : null;
  let controller = null;
  let timer = null;
  try {
    let fetchOptions;
    if (opts && opts.remote === true) {
      fetchOptions = { credentials: 'omit', redirect: 'error' };
      if (typeof AbortController === 'function') {
        controller = new AbortController();
        fetchOptions.signal = controller.signal;
        const timeoutMs = Number.isFinite(opts.timeoutMs) && opts.timeoutMs > 0
          ? opts.timeoutMs
          : FAVICON_REMOTE_FETCH_TIMEOUT_MS;
        timer = setTimeout(() => {
          try {
            controller.abort();
          } catch (abortError) {
            // Ignore abort errors.
          }
        }, timeoutMs);
      }
    }
    const response = fetchOptions ? await fetch(url, fetchOptions) : await fetch(url);
    const hasReadableBody = Boolean(response && response.body && typeof response.body.getReader === 'function');
    const hasArrayBuffer = Boolean(response && typeof response.arrayBuffer === 'function');
    if (!response || !response.ok || (!hasReadableBody && !hasArrayBuffer)) {
      return { dataUrl: '', rawContentType: '' };
    }
    const rawContentType = response.headers && typeof response.headers.get === 'function'
      ? String(response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase()
      : '';
    const rawContentLength = response.headers && typeof response.headers.get === 'function'
      ? String(response.headers.get('content-length') || '').trim()
      : '';
    if (rawContentLength) {
      const parsedLength = Number(rawContentLength);
      if (Number.isFinite(parsedLength) && parsedLength > FAVICON_MAX_BYTES) {
        if (response.body && typeof response.body.cancel === 'function') {
          try {
            Promise.resolve(response.body.cancel()).catch(() => {});
          } catch (cancelError) {
            // Ignore cancel errors.
          }
        }
        if (controller) {
          try {
            controller.abort();
          } catch (abortError) {
            // Ignore abort errors.
          }
        }
        return { dataUrl: '', rawContentType };
      }
    }
    const bytes = await readResponseBytesWithLimit(response, FAVICON_MAX_BYTES, controller);
    if (!bytes || !bytes.byteLength || bytes.byteLength > FAVICON_MAX_BYTES) {
      return { dataUrl: '', rawContentType };
    }
    const mimeType = sniffFaviconMimeType(bytes, rawContentType);
    if (!mimeType) {
      return { dataUrl: '', rawContentType };
    }
    const base64 = arrayBufferToBase64(bytes);
    if (!base64) {
      return { dataUrl: '', rawContentType };
    }
    return {
      dataUrl: `data:${mimeType};base64,${base64}`,
      rawContentType
    };
  } catch (error) {
    return { dataUrl: '', rawContentType: '' };
  } finally {
    if (timer !== null) {
      clearTimeout(timer);
    }
  }
}

async function fetchFaviconAsDataUrl(url, options) {
  const result = await fetchFaviconResult(url, options);
  return result.dataUrl;
}

function getDefaultServiceFaviconDataUrl() {
  if (!defaultServiceFaviconDataUrlPromise) {
    const probeUrl = getOwnFaviconServiceUrl(DEFAULT_FAVICON_PROBE_PAGE_URL);
    if (!probeUrl) {
      return Promise.resolve('');
    }
    defaultServiceFaviconDataUrlPromise = fetchFaviconAsDataUrl(probeUrl).catch(() => '');
  }
  return defaultServiceFaviconDataUrlPromise;
}

function fetchAndCacheFaviconDataUrl(cacheKey, fetchUrl, fallbackFetchUrl) {
  if (!cacheKey || (!fetchUrl && !fallbackFetchUrl)) {
    return Promise.resolve('');
  }
  const cached = getCachedFaviconDataUrl(cacheKey);
  if (cached) {
    return Promise.resolve(cached);
  }
  if (hasFreshNegativeFaviconCacheEntry(cacheKey)) {
    return Promise.resolve('');
  }
  if (faviconFetchInFlight.has(cacheKey)) {
    return faviconFetchInFlight.get(cacheKey);
  }
  const resolveDataUrl = async () => {
    let dataUrl = '';
    let shouldCachePositive = true;
    if (fetchUrl) {
      const primary = await fetchFaviconResult(fetchUrl);
      dataUrl = primary.dataUrl;
      // Chrome's _favicon/ service omits Content-Type and returns a generic
      // default globe PNG (HTTP 200) when a URL is absent from the History DB.
      // When a remote tab.favIconUrl fallback is available, detect and replace
      // that generic globe with the tab's real favicon. Otherwise, skip writing
      // the generic globe to faviconDataUrlCache so it cannot poison a shared
      // cross-origin tab.favIconUrl cache key.
      if (dataUrl && !primary.rawContentType && fetchUrl.includes('/_favicon/')) {
        const defaultGlobe = await getDefaultServiceFaviconDataUrl();
        if (defaultGlobe && dataUrl === defaultGlobe) {
          if (fallbackFetchUrl) {
            dataUrl = '';
          } else {
            shouldCachePositive = false;
          }
        }
      }
    }
    if (!dataUrl && fallbackFetchUrl) {
      dataUrl = await fetchFaviconAsDataUrl(fallbackFetchUrl, { remote: true });
    }
    if (dataUrl) {
      if (shouldCachePositive) {
        setCachedFaviconDataUrl(cacheKey, dataUrl);
      }
    } else {
      setNegativeFaviconCacheEntry(cacheKey);
    }
    return dataUrl;
  };
  const pending = resolveDataUrl()
    .catch(() => '')
    .finally(() => {
      if (faviconFetchInFlight.get(cacheKey) === pending) {
        faviconFetchInFlight.delete(cacheKey);
      }
    });
  faviconFetchInFlight.set(cacheKey, pending);
  return pending;
}

function getSwitcherFaviconFetchTarget(tab, url) {
  const resolved = String(url || getResolvedTabUrl(tab) || '').trim();
  if (!resolved || (tab && tab.incognito === true)) {
    return null;
  }
  if (isOwnExtensionPageUrl(resolved)) {
    if (chrome && chrome.runtime && typeof chrome.runtime.getURL === 'function') {
      return {
        cacheKey: OWN_EXTENSION_ICON_CACHE_KEY,
        fetchUrl: chrome.runtime.getURL('assets/icon-32.png'),
        fallbackFetchUrl: ''
      };
    }
    return null;
  }
  const serviceUrl = getOwnFaviconServiceUrl(resolved);
  const fallbackFetchUrl = getRemoteFaviconFallbackUrl(tab, resolved);
  if (!serviceUrl && !fallbackFetchUrl) {
    return null;
  }
  const normalizedFavIconUrl = normalizeHttpFaviconUrl(tab && tab.favIconUrl);
  return {
    cacheKey: fallbackFetchUrl || normalizedFavIconUrl || resolved,
    fetchUrl: serviceUrl,
    fallbackFetchUrl
  };
}

function buildSwitcherTabFavicon(tab, url) {
  const resolved = String(url || getResolvedTabUrl(tab) || '').trim();
  const direct = tab && typeof tab.favIconUrl === 'string' ? tab.favIconUrl.trim() : '';
  if (direct.startsWith('data:image/')) {
    return direct;
  }
  if (tab && tab.incognito === true) {
    return '';
  }
  const target = getSwitcherFaviconFetchTarget(tab, resolved);
  if (!target) {
    return '';
  }
  return getCachedFaviconDataUrl(target.cacheKey);
}

function resolveSwitcherTabFaviconDataUrl(tab, url) {
  const existing = buildSwitcherTabFavicon(tab, url);
  if (existing) {
    return Promise.resolve(existing);
  }
  if (tab && tab.incognito === true) {
    return Promise.resolve('');
  }
  const target = getSwitcherFaviconFetchTarget(tab, url);
  if (!target || typeof fetch !== 'function') {
    return Promise.resolve('');
  }
  return fetchAndCacheFaviconDataUrl(target.cacheKey, target.fetchUrl, target.fallbackFetchUrl);
}

async function resolveFaviconsForSwitcherItems(items, tabList, isIncognito, options) {
  const list = Array.isArray(items) ? items : [];
  if (!list.length || isIncognito === true || typeof fetch !== 'function') {
    return list;
  }
  const tabsById = new Map();
  (Array.isArray(tabList) ? tabList : []).forEach((tab) => {
    if (tab && typeof tab.id === 'number') {
      tabsById.set(tab.id, tab);
    }
  });
  const timeoutMs = options && Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
    ? options.timeoutMs
    : FAVICON_FETCH_TIMEOUT_MS;
  const targetsByCacheKey = new Map();
  list.forEach((item) => {
    if (!item || (typeof item.favIconUrl === 'string' && item.favIconUrl.startsWith('data:image/'))) {
      return;
    }
    const sourceTab = tabsById.get(item.id) || { id: item.id, url: item.url, incognito: false };
    if (sourceTab.incognito === true) {
      return;
    }
    const target = getSwitcherFaviconFetchTarget(sourceTab, item.url);
    if (!target || hasFreshNegativeFaviconCacheEntry(target.cacheKey)) {
      return;
    }
    let group = targetsByCacheKey.get(target.cacheKey);
    if (!group) {
      group = { target, items: [] };
      targetsByCacheKey.set(target.cacheKey, group);
    }
    group.items.push(item);
  });
  const tasks = [];
  targetsByCacheKey.forEach(({ target, items: groupItems }) => {
    tasks.push(
      fetchAndCacheFaviconDataUrl(target.cacheKey, target.fetchUrl, target.fallbackFetchUrl).then((dataUrl) => {
        if (dataUrl && dataUrl.startsWith('data:image/')) {
          groupItems.forEach((item) => {
            item.favIconUrl = dataUrl;
          });
        }
        return Boolean(dataUrl);
      })
    );
  });
  if (!tasks.length) {
    return list;
  }
  await raceWithTimeout(Promise.all(tasks), timeoutMs);
  return list;
}

function createAsyncFaviconHydration(items, tabList, isIncognito, sessionId) {
  const list = Array.isArray(items) ? items : [];
  if (!list.length || isIncognito === true || typeof fetch !== 'function') {
    return null;
  }
  const tabsById = new Map();
  (Array.isArray(tabList) ? tabList : []).forEach((tab) => {
    if (tab && typeof tab.id === 'number') {
      tabsById.set(tab.id, tab);
    }
  });
  const targetsByCacheKey = new Map();
  list.forEach((item) => {
    if (!item || (typeof item.favIconUrl === 'string' && item.favIconUrl.startsWith('data:image/'))) {
      return;
    }
    const sourceTab = tabsById.get(item.id) || { id: item.id, url: item.url, incognito: false };
    if (sourceTab.incognito === true) {
      return;
    }
    const target = getSwitcherFaviconFetchTarget(sourceTab, item.url);
    if (!target || hasFreshNegativeFaviconCacheEntry(target.cacheKey)) {
      return;
    }
    let group = targetsByCacheKey.get(target.cacheKey);
    if (!group) {
      group = { target, items: [] };
      targetsByCacheKey.set(target.cacheKey, group);
    }
    group.items.push(item);
  });
  if (!targetsByCacheKey.size) {
    return null;
  }

  let mountedHostTab = null;
  let cancelled = false;
  let remainingTargets = targetsByCacheKey.size;
  let flushTimerId = null;
  const readyUpdates = [];

  const clearFlushTimer = () => {
    if (flushTimerId !== null) {
      clearTimeout(flushTimerId);
      flushTimerId = null;
    }
  };

  const isSessionActiveForHost = (hostTab) => Boolean(
    !cancelled &&
    hostTab &&
    typeof hostTab.id === 'number' &&
    hostTab.incognito !== true &&
    activePanelSessionByHostTabId.get(hostTab.id) === sessionId
  );

  const flushReadyUpdates = () => {
    clearFlushTimer();
    if (!mountedHostTab || !isSessionActiveForHost(mountedHostTab)) {
      readyUpdates.length = 0;
      return;
    }
    if (readyUpdates.length > 0) {
      const batch = readyUpdates.splice(0, readyUpdates.length);
      postTabSwitcherFaviconUpdates(mountedHostTab, batch, sessionId);
    }
  };

  const scheduleFlush = () => {
    if (!mountedHostTab) {
      return;
    }
    if (!isSessionActiveForHost(mountedHostTab)) {
      clearFlushTimer();
      readyUpdates.length = 0;
      return;
    }
    if (!readyUpdates.length) {
      if (remainingTargets <= 0) {
        clearFlushTimer();
      }
      return;
    }
    if (remainingTargets <= 0) {
      flushReadyUpdates();
      return;
    }
    if (flushTimerId === null) {
      flushTimerId = setTimeout(() => {
        flushTimerId = null;
        flushReadyUpdates();
      }, FAVICON_IPC_BATCH_WINDOW_MS);
    }
  };

  targetsByCacheKey.forEach(({ target, items: groupItems }) => {
    fetchAndCacheFaviconDataUrl(target.cacheKey, target.fetchUrl, target.fallbackFetchUrl)
      .catch(() => '')
      .then((dataUrl) => {
        remainingTargets -= 1;
        if (cancelled) {
          clearFlushTimer();
          readyUpdates.length = 0;
          return;
        }
        if (mountedHostTab && !isSessionActiveForHost(mountedHostTab)) {
          clearFlushTimer();
          readyUpdates.length = 0;
          return;
        }
        if (dataUrl && dataUrl.startsWith('data:image/')) {
          const updates = groupItems.map((item) => ({
            tabId: item.id,
            url: item.url,
            favIconUrl: dataUrl
          }));
          readyUpdates.push(...updates);
        }
        scheduleFlush();
      });
  });

  return {
    attachHost(hostTab) {
      if (!isSessionActiveForHost(hostTab)) {
        clearFlushTimer();
        readyUpdates.length = 0;
        return;
      }
      mountedHostTab = hostTab;
      if (readyUpdates.length > 0) {
        flushReadyUpdates();
      }
    },
    cancel() {
      cancelled = true;
      mountedHostTab = null;
      clearFlushTimer();
      readyUpdates.length = 0;
    }
  };
}

function normalizeSwitcherTabForPayload(tab, currentTabId) {
  if (!tab || typeof tab.id !== 'number') {
    return null;
  }
  const url = getResolvedTabUrl(tab);
  if (!url) {
    return null;
  }
  const thumbnailState = getSwitcherThumbnailStateForPayload(tab, url);
  const favicon = buildSwitcherTabFavicon(tab, url);
  return {
    id: tab.id,
    windowId: typeof tab.windowId === 'number' ? tab.windowId : null,
    url,
    title: String(tab.title || '').replace(/\s+/g, ' ').trim() || url,
    favIconUrl: favicon,
    faviconRetryUrl: '',
    accentRgb: null,
    active: Boolean(tab.active),
    pinned: Boolean(tab.pinned),
    current: typeof currentTabId === 'number' && tab.id === currentTabId,
    thumbnail: thumbnailState.dataUrl,
    thumbnailStatus: thumbnailState.status,
    thumbnailReason: thumbnailState.reason
  };
}

function selectRecentTabsFallbackLazily(tabs, limit, shouldIncludeTab) {
  const requestedLimit = Number.isFinite(Number(limit)) && Number(limit) > 0
    ? Math.floor(Number(limit))
    : 0;
  if (!requestedLimit || !Array.isArray(tabs) || tabs.length === 0) {
    return [];
  }
  const heap = [];
  for (let index = 0; index < tabs.length; index += 1) {
    const tab = tabs[index];
    if (tab && typeof tab.id === 'number') {
      heap.push({
        tab,
        lastAccessed: Number(tab.lastAccessed) || 0,
        index
      });
    }
  }
  const isHigherPriority = (a, b) => (
    a.lastAccessed !== b.lastAccessed
      ? a.lastAccessed > b.lastAccessed
      : a.index < b.index
  );
  const siftDown = (startIndex) => {
    const length = heap.length;
    let index = startIndex;
    while (true) {
      const left = (index << 1) + 1;
      const right = left + 1;
      let best = index;
      if (left < length && isHigherPriority(heap[left], heap[best])) {
        best = left;
      }
      if (right < length && isHigherPriority(heap[right], heap[best])) {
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
  };
  for (let i = (heap.length >> 1) - 1; i >= 0; i -= 1) {
    siftDown(i);
  }
  const selected = [];
  while (selected.length < requestedLimit && heap.length > 0) {
    const top = heap[0];
    const last = heap.pop();
    if (heap.length > 0) {
      heap[0] = last;
      siftDown(0);
    }
    if (!shouldIncludeTab(top.tab)) {
      continue;
    }
    selected.push(top.tab);
  }
  return selected;
}

function getRecentTabsForSwitcher(tabList, currentTabId, isIncognito) {
  const targetIncognito = Boolean(isIncognito);
  const tabs = Array.isArray(tabList) ? tabList : [];
  const tracker = targetIncognito ? incognitoRecentTabTracker : recentTabTracker;
  if (tracker && typeof tracker.getRecentTabs === 'function') {
    return tracker
      .getRecentTabs(tabs, { limit: panelTabCountCache })
      .map((tab) => normalizeSwitcherTabForPayload(tab, currentTabId))
      .filter(Boolean);
  }
  const shouldIncludeTab = targetIncognito
    ? shouldTrackIncognitoSwitcherTab
    : shouldTrackNormalSwitcherTab;
  return selectRecentTabsFallbackLazily(tabs, panelTabCountCache, shouldIncludeTab)
    .map((tab) => normalizeSwitcherTabForPayload(tab, currentTabId))
    .filter(Boolean);
}

function getDefaultSwitcherSelectedIndex(items, currentTabId) {
  const list = Array.isArray(items) ? items : [];
  if (list.length <= 1 || typeof currentTabId !== 'number') {
    return 0;
  }
  const currentIndex = list.findIndex((item) => item && item.id === currentTabId);
  return currentIndex === 0 ? 1 : 0;
}

const PENDING_KEY_OBSERVER_TAB_IDS_STORAGE_KEY = 'key_observer_pending_tab_ids';

const keyObserverInjectedTabIds = new Set();
const keyObserverInFlightByTabId = new Map();
const pendingKeyObserverTabIds = new Set();
const pendingKeyObserverClearedBeforeLoad = new Set();
let pendingKeyObserverStateLoaded = false;
let pendingKeyObserverLoadPromise = null;
let pendingKeyObserverHasStoredValue = false;
let pendingKeyObserverAuthoritative = false;
const panelInjectedTabIds = new Set();

function getPendingKeyObserverStorageArea() {
  return chrome && chrome.storage && chrome.storage.session
    ? chrome.storage.session
    : null;
}

function persistPendingKeyObserverTabIds() {
  const storageArea = getPendingKeyObserverStorageArea();
  if (!storageArea) {
    return;
  }
  if (pendingKeyObserverTabIds.size === 0) {
    if (!pendingKeyObserverHasStoredValue) {
      return;
    }
    pendingKeyObserverHasStoredValue = false;
    try {
      if (typeof storageArea.remove === 'function') {
        storageArea.remove(PENDING_KEY_OBSERVER_TAB_IDS_STORAGE_KEY, () => {
          void (chrome.runtime && chrome.runtime.lastError);
        });
      } else if (typeof storageArea.set === 'function') {
        storageArea.set({ [PENDING_KEY_OBSERVER_TAB_IDS_STORAGE_KEY]: [] }, () => {
          void (chrome.runtime && chrome.runtime.lastError);
        });
      }
    } catch (error) {
      // Fall back to in-memory tracking if session storage throws.
    }
    return;
  }
  if (typeof storageArea.set !== 'function') {
    return;
  }
  pendingKeyObserverHasStoredValue = true;
  try {
    storageArea.set({
      [PENDING_KEY_OBSERVER_TAB_IDS_STORAGE_KEY]: Array.from(pendingKeyObserverTabIds)
    }, () => {
      void (chrome.runtime && chrome.runtime.lastError);
    });
  } catch (error) {
    // Fall back to in-memory tracking if session storage throws.
  }
}

function ensurePendingKeyObserverTabIdsLoaded() {
  if (pendingKeyObserverStateLoaded || pendingKeyObserverAuthoritative) {
    pendingKeyObserverStateLoaded = true;
    return Promise.resolve(true);
  }
  if (pendingKeyObserverLoadPromise) {
    return pendingKeyObserverLoadPromise;
  }
  const storageArea = getPendingKeyObserverStorageArea();
  if (!storageArea || typeof storageArea.get !== 'function') {
    pendingKeyObserverStateLoaded = true;
    return Promise.resolve(false);
  }
  pendingKeyObserverLoadPromise = new Promise((resolve) => {
    try {
      storageArea.get([PENDING_KEY_OBSERVER_TAB_IDS_STORAGE_KEY], (result) => {
        if (chrome.runtime && chrome.runtime.lastError) {
          resolve(false);
          return;
        }
        if (pendingKeyObserverAuthoritative) {
          pendingKeyObserverStateLoaded = true;
          pendingKeyObserverClearedBeforeLoad.clear();
          resolve(true);
          return;
        }
        const rawList = result && typeof result === 'object'
          ? result[PENDING_KEY_OBSERVER_TAB_IDS_STORAGE_KEY]
          : null;
        const hasStoredList = Array.isArray(rawList) && rawList.length > 0;
        let prunedAny = false;
        if (hasStoredList) {
          pendingKeyObserverHasStoredValue = true;
          rawList.forEach((id) => {
            if (!Number.isInteger(id) || id < 0) {
              prunedAny = true;
              return;
            }
            if (keyObserverInjectedTabIds.has(id) || pendingKeyObserverClearedBeforeLoad.has(id)) {
              prunedAny = true;
              return;
            }
            pendingKeyObserverTabIds.add(id);
          });
        }
        pendingKeyObserverClearedBeforeLoad.clear();
        pendingKeyObserverStateLoaded = true;
        if (prunedAny) {
          persistPendingKeyObserverTabIds();
        }
        resolve(true);
      });
    } catch (error) {
      pendingKeyObserverStateLoaded = true;
      resolve(false);
    }
  }).finally(() => {
    pendingKeyObserverLoadPromise = null;
  });
  return pendingKeyObserverLoadPromise;
}

function clearPendingKeyObserverTabId(tabId) {
  if (typeof tabId !== 'number') {
    return false;
  }
  if (!pendingKeyObserverStateLoaded) {
    pendingKeyObserverClearedBeforeLoad.add(tabId);
  }
  if (!pendingKeyObserverTabIds.delete(tabId)) {
    return false;
  }
  persistPendingKeyObserverTabIds();
  return true;
}

function setPendingKeyObserverTabIds(tabIds) {
  pendingKeyObserverAuthoritative = true;
  pendingKeyObserverStateLoaded = true;
  pendingKeyObserverClearedBeforeLoad.clear();
  const nextSet = new Set();
  if (Array.isArray(tabIds)) {
    tabIds.forEach((id) => {
      if (Number.isInteger(id) && id >= 0 && !keyObserverInjectedTabIds.has(id)) {
        nextSet.add(id);
      }
    });
  }
  let changed = nextSet.size !== pendingKeyObserverTabIds.size;
  if (!changed) {
    for (const id of nextSet) {
      if (!pendingKeyObserverTabIds.has(id)) {
        changed = true;
        break;
      }
    }
  }
  if (!changed && !(nextSet.size === 0 && pendingKeyObserverHasStoredValue)) {
    return false;
  }
  pendingKeyObserverTabIds.clear();
  nextSet.forEach((id) => pendingKeyObserverTabIds.add(id));
  persistPendingKeyObserverTabIds();
  return true;
}

function isEligibleKeyObserverTab(tab) {
  if (!tab || typeof tab.id !== 'number' || tab.discarded === true) {
    return false;
  }
  if (isTabSwitcherExtensionPageMessageTarget(tab)) {
    return false;
  }
  const url = getResolvedTabUrl(tab);
  if (!url || isBrowserInternalUrl(url) || isLikelyPdfUrl(url) || !canOpenOverlayOnUrl(url)) {
    return false;
  }
  return true;
}

function raceWithTimeout(promise, timeoutMs) {
  return new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        resolve(false);
      }
    }, timeoutMs);
    promise.then((result) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        resolve(result);
      }
    }).catch(() => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        resolve(false);
      }
    });
  });
}

function injectShortcutKeyObserverFiles(tab) {
  if (!tab || typeof tab.id !== 'number') {
    return Promise.resolve(false);
  }
  if (!chrome || !chrome.scripting || typeof chrome.scripting.executeScript !== 'function') {
    return Promise.resolve(false);
  }
  const inFlightPromise = keyObserverInFlightByTabId.get(tab.id);
  if (inFlightPromise) {
    return inFlightPromise;
  }
  const injectionPromise = new Promise((resolveInjection) => {
    try {
      chrome.scripting.executeScript({
        target: {
          tabId: tab.id,
          allFrames: true
        },
        files: KEY_OBSERVER_FILES
      }, () => {
        const error = chrome.runtime && chrome.runtime.lastError
          ? chrome.runtime.lastError.message || 'unknown'
          : '';
        if (!error) {
          keyObserverInjectedTabIds.add(tab.id);
          clearPendingKeyObserverTabId(tab.id);
          resolveInjection(true);
        } else {
          resolveInjection(false);
        }
      });
    } catch (error) {
      resolveInjection(false);
    }
  }).finally(() => {
    if (keyObserverInFlightByTabId.get(tab.id) === injectionPromise) {
      keyObserverInFlightByTabId.delete(tab.id);
    }
  });
  keyObserverInFlightByTabId.set(tab.id, injectionPromise);
  return injectionPromise;
}

function prepareShortcutKeyObserver(tab) {
  if (!tab || typeof tab.id !== 'number') {
    return Promise.resolve(false);
  }
  if (tab.discarded === true || tab.status === 'loading' || !canHostSwitcherSurface(tab)) {
    return Promise.resolve(false);
  }
  if (isTabSwitcherExtensionPageMessageTarget(tab)) {
    return Promise.resolve(true);
  }
  if (keyObserverInjectedTabIds.has(tab.id)) {
    return Promise.resolve(true);
  }
  if (!chrome || !chrome.scripting || typeof chrome.scripting.executeScript !== 'function') {
    return Promise.resolve(false);
  }
  return raceWithTimeout(injectShortcutKeyObserverFiles(tab), 50);
}

function prepareShortcutKeyObserversInOpenTabs() {
  if (!chrome || !chrome.tabs || typeof chrome.tabs.query !== 'function') {
    return;
  }
  chrome.tabs.query({ windowType: 'normal' }, (tabs) => {
    if (chrome.runtime && chrome.runtime.lastError) {
      return;
    }
    const pendingIds = [];
    (Array.isArray(tabs) ? tabs : []).forEach((tab) => {
      if (!isEligibleKeyObserverTab(tab)) {
        return;
      }
      if (keyObserverInjectedTabIds.has(tab.id)) {
        return;
      }
      if (tab.active === true) {
        // Inject immediately into active tabs (including still-loading pages):
        // after an extension reload the previous context's observer is dead,
        // and the new manifest script only runs at document_start of future navigations.
        injectShortcutKeyObserverFiles(tab).catch(() => false);
      } else {
        pendingIds.push(tab.id);
      }
    });
    setPendingKeyObserverTabIds(pendingIds);
  });
}

function maybeInjectPendingShortcutKeyObserver(tab) {
  if (!tab || typeof tab.id !== 'number' || !pendingKeyObserverTabIds.has(tab.id)) {
    return;
  }
  if (!isEligibleKeyObserverTab(tab) || keyObserverInjectedTabIds.has(tab.id)) {
    clearPendingKeyObserverTabId(tab.id);
    return;
  }
  injectShortcutKeyObserverFiles(tab).catch(() => false);
}

function advanceExistingTabSwitcherOnTab(tab, source, callback) {
  if (!tab || typeof tab.id !== 'number' || !canHostSwitcherSurface(tab)) {
    if (typeof callback === 'function') {
      callback(false);
    }
    return;
  }

  const finish = (didAdvance) => {
    if (typeof callback === 'function') {
      callback(Boolean(didAdvance));
    }
  };

  if (isTabSwitcherExtensionPageMessageTarget(tab)) {
    postTabSwitcherMessageToExtensionPage(tab, {
      action: 'advanceOpenTabSwitcherFromCommand',
      offset: 1
    }, (ok, _reason, response) => {
      finish(Boolean(ok && response && response.advanced === true));
    });
    return;
  }

  if (!chrome || !chrome.tabs || typeof chrome.tabs.sendMessage !== 'function') {
    finish(false);
    return;
  }
  try {
    chrome.tabs.sendMessage(tab.id, {
      action: 'advanceOpenTabSwitcherFromCommand',
      offset: 1
    }, { frameId: 0 }, (response) => {
      const hasLiveListener = !(chrome.runtime && chrome.runtime.lastError) &&
        Boolean(response && response.ok === true);
      if (hasLiveListener) {
        panelInjectedTabIds.add(tab.id);
      }
      const didAdvance = Boolean(hasLiveListener && response.advanced === true);
      finish(didAdvance);
    });
  } catch (error) {
    finish(false);
  }
}

function isClosingPopupHostTab(tab) {
  if (!tab || typeof tab !== 'object') {
    return false;
  }
  if (typeof tab.id === 'number' && closingSwitcherPopupTabIds.has(tab.id)) {
    return true;
  }
  return typeof tab.windowId === 'number' && closingSwitcherPopupWindowIds.has(tab.windowId);
}

function queryOpenSwitcherPopupTabs() {
  return new Promise((resolve) => {
    if (!chrome || !chrome.tabs || typeof chrome.tabs.query !== 'function') {
      resolve([]);
      return;
    }
    try {
      chrome.tabs.query({ windowType: 'popup' }, (tabs) => {
        if (chrome.runtime && chrome.runtime.lastError) {
          resolve([]);
          return;
        }
        resolve((Array.isArray(tabs) ? tabs : []).filter((tab) =>
          tab &&
          typeof tab.id === 'number' &&
          tab.incognito !== true &&
          !isClosingPopupHostTab(tab) &&
          isSwitcherPopupHostTab(tab)
        ));
      });
    } catch (error) {
      resolve([]);
    }
  });
}

function findOpenTabSwitcherHostInWindow(windowId) {
  if (typeof windowId !== 'number' || !chrome || !chrome.tabs || typeof chrome.tabs.query !== 'function') {
    return Promise.resolve(null);
  }
  const readStateWithTimeout = (tab) => new Promise((resolve) => {
    let settled = false;
    const finish = (open) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      resolve({ tab, open: open === true });
    };
    const timer = setTimeout(() => finish(false), TAB_SWITCHER_HOST_STATE_TIMEOUT_MS);
    getOpenTabSwitcherState(tab, { allowScriptFallback: false })
      .then((state) => finish(Boolean(state && state.open === true)))
      .catch(() => finish(false));
  });
  return new Promise((resolve) => {
    chrome.tabs.query({ windowId }, (tabs) => {
      if (chrome.runtime && chrome.runtime.lastError) {
        resolve(null);
        return;
      }
      const windowTabs = Array.isArray(tabs) ? tabs : [];
      const isIncognitoWindow = windowTabs.some((tab) => tab && tab.incognito === true);
      const popupReady = isIncognitoWindow ? Promise.resolve([]) : queryOpenSwitcherPopupTabs();
      popupReady.then((popupTabs) => {
        const merged = [];
        const seenIds = new Set();
        [...windowTabs, ...popupTabs].forEach((tab) => {
          if (tab && typeof tab.id === 'number' && !seenIds.has(tab.id)) {
            seenIds.add(tab.id);
            merged.push(tab);
          }
        });
        const knownHostTabId = tabSwitcherHostTabIdByWindowId.get(windowId);
        const candidates = merged
          .filter((tab) => tab.discarded !== true && canHostSwitcherSurface(tab))
          .sort((left, right) => {
            const leftPriority = left.id === knownHostTabId ? 2 : Number(left.active === true || isSwitcherPopupHostTab(left));
            const rightPriority = right.id === knownHostTabId ? 2 : Number(right.active === true || isSwitcherPopupHostTab(right));
            return rightPriority - leftPriority;
          });
        if (!candidates.length) {
          resolve(null);
          return;
        }
        let nextIndex = 0;
        let inFlight = 0;
        let settled = false;
        const launchNext = () => {
          while (!settled && inFlight < TAB_SWITCHER_HOST_DISCOVERY_CONCURRENCY && nextIndex < candidates.length) {
            const candidate = candidates[nextIndex++];
            inFlight++;
            readStateWithTimeout(candidate).then((state) => {
              inFlight--;
              if (settled) {
                return;
              }
              if (state.open) {
                settled = true;
                resolve(state.tab);
                return;
              }
              if (nextIndex < candidates.length) {
                launchNext();
              } else if (inFlight === 0) {
                settled = true;
                resolve(null);
              }
            });
          }
        };
        launchNext();
      });
    });
  });
}

function getTabForTabSwitcherCommit(tabId) {
  if (typeof tabId !== 'number' || !chrome || !chrome.tabs || typeof chrome.tabs.get !== 'function') {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    chrome.tabs.get(tabId, (tab) => {
      if (chrome.runtime && chrome.runtime.lastError) {
        resolve(activeSwitcherPopupTab && activeSwitcherPopupTab.id === tabId ? activeSwitcherPopupTab : null);
        return;
      }
      if (tab && typeof tab.id === 'number') {
        resolve(tab);
        return;
      }
      resolve(activeSwitcherPopupTab && activeSwitcherPopupTab.id === tabId ? activeSwitcherPopupTab : null);
    });
  });
}

function sendReleaseObserverControlMessageToTabId(tabId, message) {
  if (typeof tabId !== 'number') {
    return;
  }
  const extRecord = tabSwitcherExtensionPagePortsByTabId.get(tabId);
  if (extRecord && extRecord.port) {
    sendOverExtensionPageRecord(extRecord, message, () => {});
    return;
  }
  if (!chrome || !chrome.tabs || typeof chrome.tabs.sendMessage !== 'function') {
    return;
  }
  try {
    chrome.tabs.sendMessage(tabId, message, () => {
      void (chrome.runtime && chrome.runtime.lastError);
    });
  } catch (error) {
    // Restricted or closed tabs can be safely ignored.
  }
}

function disarmShortcutReleaseObserversForWindows(windowIds) {
  const armedTabIds = sessionCoordinator.consumeArmedTabIdsForWindows(windowIds);
  if (!armedTabIds.length) {
    return;
  }
  const message = { action: 'disarmTabSwitcherShortcutRelease' };
  armedTabIds.forEach((tabId) => {
    sendReleaseObserverControlMessageToTabId(tabId, message);
  });
}

function commitOpenTabSwitcherInWindow(windowId, source) {
  const finishCommit = (hostTab) => {
    if (!hostTab) {
      return Promise.resolve(false);
    }
    return commitOpenTabSwitcherFromShortcutReleaseOnTab(hostTab).then((didCommit) => {
      if (didCommit === true) {
        activePanelSessionByHostTabId.delete(hostTab.id);
        const clearedWinIds = sessionCoordinator.clearHostForTabId(hostTab.id);
        sessionCoordinator.recordWindowSettled([windowId, hostTab.windowId, ...clearedWinIds]);
        disarmShortcutReleaseObserversForWindows([windowId, hostTab.windowId, ...clearedWinIds]);
      }
      return didCommit === true;
    });
  };
  const findAndCommit = () => findOpenTabSwitcherHostInWindow(windowId)
    .then((hostTab) => finishCommit(hostTab));
  const knownHostTabId = tabSwitcherHostTabIdByWindowId.get(windowId);
  if (typeof knownHostTabId !== 'number') {
    if (sessionCoordinator.hasRecentlySettledWindow(windowId)) {
      return Promise.resolve(false);
    }
    return findAndCommit().catch(() => false);
  }
  return getTabForTabSwitcherCommit(knownHostTabId)
    .then((hostTab) => finishCommit(hostTab).then((didCommit) => ({ hostTab, didCommit })))
    .then(({ hostTab, didCommit }) => {
      if (didCommit === true) {
        return true;
      }
      const clearedWinIds = sessionCoordinator.clearHostForTabId(knownHostTabId);
      if (tabSwitcherHostTabIdByWindowId.get(windowId) === knownHostTabId) {
        tabSwitcherHostTabIdByWindowId.delete(windowId);
      }
      sessionCoordinator.recordWindowSettled([
        windowId,
        hostTab && hostTab.windowId,
        ...clearedWinIds
      ]);
      return false;
    })
    .catch(() => false);
}

function getConfiguredTabSwitcherShortcut(callback) {
  if (!chrome || !chrome.commands || typeof chrome.commands.getAll !== 'function') {
    callback(FALLBACK_TAB_SWITCHER_SHORTCUT);
    return;
  }
  chrome.commands.getAll((commands) => {
    if (chrome.runtime && chrome.runtime.lastError) {
      callback(FALLBACK_TAB_SWITCHER_SHORTCUT);
      return;
    }
    const items = Array.isArray(commands) ? commands : [];
    const command = items.find((item) => item && item.name === SHOW_TAB_SWITCHER_COMMAND_NAME);
    const shortcut = command && typeof command.shortcut === 'string'
      ? String(command.shortcut).trim()
      : '';
    callback(shortcut || FALLBACK_TAB_SWITCHER_SHORTCUT);
  });
}

function handleTabSwitcherShortcutModifierReleased(senderTab, releasedKey, callback) {
  const finish = typeof callback === 'function' ? callback : () => {};
  if (!senderTab || typeof senderTab.windowId !== 'number') {
    finish(false);
    return;
  }
  const key = String(releasedKey || '');
  getConfiguredTabSwitcherShortcut((shortcut) => {
    const expectedKeys = SHORTCUT_CORE.getShortcutReleaseEventKeys(shortcut);
    if (!expectedKeys.includes(key)) {
      finish(false);
      return;
    }
    const markOpeningPendingCommit = () => {
      const opening = sessionCoordinator.findActiveOpeningForWindowOrPopup(
        senderTab.windowId,
        isSwitcherPopupHostTab(senderTab),
        Boolean(senderTab.incognito)
      );
      if (opening) {
        opening.pendingCommitOnReady = true;
      }
      return Boolean(opening);
    };
    // Mark the in-flight opening before attempting commit so a host that is
    // still mounting (or a popup window that is still focusing) cannot lose
    // the release to a commit/opening-finalize race.
    markOpeningPendingCommit();
    commitOpenTabSwitcherInWindow(senderTab.windowId, 'keyup')
      .then((didCommit) => {
        if (didCommit === true) {
          finish(true);
          return;
        }
        markOpeningPendingCommit();
        finish(false);
      })
      .catch(() => finish(false));
  });
}

function armTabSwitcherShortcutReleaseObserverOnTab(tab, message) {
  if (!tab || typeof tab.id !== 'number') {
    return;
  }
  if (isTabSwitcherExtensionPageMessageTarget(tab)) {
    postTabSwitcherMessageToExtensionPage(tab, message, () => {});
    return;
  }
  if (!chrome || !chrome.tabs || typeof chrome.tabs.sendMessage !== 'function') {
    return;
  }
  try {
    chrome.tabs.sendMessage(tab.id, message, (response) => {
      const armed = !(chrome.runtime && chrome.runtime.lastError) &&
        Boolean(response && response.ok === true);
      if (armed) {
        keyObserverInjectedTabIds.add(tab.id);
        clearPendingKeyObserverTabId(tab.id);
        return;
      }
      if (tab.discarded === true ||
          tab.status === 'loading' ||
          !canHostSwitcherSurface(tab) ||
          isTabSwitcherExtensionPageMessageTarget(tab)) {
        return;
      }
      injectShortcutKeyObserverFiles(tab).then((injected) => {
        if (!injected) {
          return;
        }
        try {
          chrome.tabs.sendMessage(tab.id, message, (retryResponse) => {
            const retryArmed = !(chrome.runtime && chrome.runtime.lastError) &&
              Boolean(retryResponse && retryResponse.ok === true);
            if (retryArmed) {
              keyObserverInjectedTabIds.add(tab.id);
              clearPendingKeyObserverTabId(tab.id);
            }
          });
        } catch (error) {
          // Ignore tabs that closed or navigated while injecting.
        }
      }).catch(() => {});
    });
  } catch (error) {
    // Restricted tabs simply cannot participate in the release relay.
  }
}

function armTabSwitcherShortcutReleaseObservers(activeTab, shortcut, commandStartedAt, hostTab) {
  const keys = SHORTCUT_CORE.getShortcutReleaseEventKeys(shortcut);
  if (!keys.length) {
    return;
  }
  const baseMessage = {
    action: 'armTabSwitcherShortcutRelease',
    keys,
    commandStartedAt: Number(commandStartedAt) || 0
  };
  const isActiveHost = Boolean(
    activeTab &&
    hostTab &&
    typeof activeTab.id === 'number' &&
    typeof hostTab.id === 'number' &&
    activeTab.id === hostTab.id
  );
  const uniqueTargets = [];
  const seenIds = new Set();
  [activeTab, hostTab].forEach((candidate) => {
    if (candidate && typeof candidate.id === 'number' && !seenIds.has(candidate.id)) {
      seenIds.add(candidate.id);
      uniqueTargets.push(candidate);
    }
  });
  const windowIds = [
    activeTab && activeTab.windowId,
    hostTab && hostTab.windowId
  ].filter((id) => typeof id === 'number');
  sessionCoordinator.recordArmedTabs(windowIds, uniqueTargets);
  uniqueTargets.forEach((target) => {
    const bufferedOnly = isActiveHost && target.id === hostTab.id;
    armTabSwitcherShortcutReleaseObserverOnTab(target, {
      ...baseMessage,
      bufferedOnly
    });
  });
}

function focusWindowAndActivateTab(tabId, windowId, callback, options) {
  const requestOptions = options && typeof options === 'object' ? options : null;
  const run = (resolvedWindowId) => {
    const request = {
      tabId,
      windowId: typeof resolvedWindowId === 'number' ? resolvedWindowId : null
    };
    if (requestOptions && requestOptions.skipWindowFocus) {
      request.skipWindowFocus = true;
    }
    if (requestOptions && requestOptions.includeTab) {
      request.includeTab = true;
    }
    RECENT_TAB_SWITCHER.focusWindowAndActivateTab(chrome, request)
      .then((result) => {
        if (typeof callback === 'function') {
          callback(result || { ok: false });
        }
      })
      .catch((error) => {
        if (typeof callback === 'function') {
          callback({
            ok: false,
            tabId,
            windowId: typeof resolvedWindowId === 'number' ? resolvedWindowId : null,
            reason: error && error.message ? error.message : 'switch-failed'
          });
        }
      });
  };
  if (typeof windowId === 'number' ||
      !chrome ||
      !chrome.tabs ||
      typeof chrome.tabs.get !== 'function') {
    run(windowId);
    return;
  }
  chrome.tabs.get(tabId, (tab) => {
    if (chrome.runtime && chrome.runtime.lastError) {
      run(null);
      return;
    }
    run(tab && typeof tab.windowId === 'number' ? tab.windowId : null);
  });
}

function queryAllTabs() {
  return new Promise((resolve) => {
    if (!chrome || !chrome.tabs || typeof chrome.tabs.query !== 'function') {
      resolve({ error: 'tabs-api-unavailable', tabs: [] });
      return;
    }
    chrome.tabs.query({ windowType: 'normal' }, (tabs) => {
      const error = chrome.runtime && chrome.runtime.lastError
        ? chrome.runtime.lastError.message || 'unknown'
        : '';
      resolve({
        error,
        tabs: Array.isArray(tabs) ? tabs : []
      });
    });
  });
}

function getSwitcherPopupSize(tabCount) {
  return {
    width: SWITCHER_POPUP_WIDTH,
    height: tabCount > 5 ? SWITCHER_POPUP_TWO_ROW_HEIGHT : SWITCHER_POPUP_HEIGHT
  };
}

function computeSwitcherPopupBounds(baseWindow, tabCount) {
  const size = getSwitcherPopupSize(tabCount);
  const fallback = { left: 120, top: 160, width: size.width, height: size.height };
  const baseLeft = Number(baseWindow && baseWindow.left);
  const baseTop = Number(baseWindow && baseWindow.top);
  const baseWidth = Number(baseWindow && baseWindow.width);
  const baseHeight = Number(baseWindow && baseWindow.height);
  if (!Number.isFinite(baseLeft) || !Number.isFinite(baseTop) ||
      !Number.isFinite(baseWidth) || !Number.isFinite(baseHeight) || baseWidth <= 0) {
    return fallback;
  }
  const left = Math.round(baseLeft + Math.max(0, (baseWidth - size.width) / 2));
  const top = Math.round(baseTop + Math.max(0, (baseHeight - size.height) / 2) + 44);
  return { left, top, width: size.width, height: size.height };
}

function getSwitcherPopupBounds(activeTab, tabCount) {
  if (!activeTab || typeof activeTab.windowId !== 'number' || typeof chrome.windows.get !== 'function') {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    chrome.windows.get(activeTab.windowId, (baseWindow) => {
      resolve(chrome.runtime && chrome.runtime.lastError
        ? null
        : computeSwitcherPopupBounds(baseWindow, tabCount));
    });
  });
}

function focusExistingSwitcherPopupWindow(popupTab, bounds) {
  if (typeof chrome.windows.update !== 'function') {
    return Promise.resolve(false);
  }
  return new Promise((resolve) => {
    chrome.windows.update(popupTab.windowId, { ...bounds, focused: true }, (popupWindow) => {
      resolve(!(chrome.runtime && chrome.runtime.lastError) && popupWindow?.focused !== false);
    });
  });
}

function closeSwitcherPopupWindow(senderTab) {
  if (!senderTab || typeof senderTab.id !== 'number' || !isSwitcherPopupHostTab(senderTab)) {
    return;
  }
  const targetWindowId = typeof senderTab.windowId === 'number' ? senderTab.windowId : null;
  if ((typeof targetWindowId === 'number' && targetWindowId === activeSwitcherPopupWindowId) ||
      (activeSwitcherPopupTab && activeSwitcherPopupTab.id === senderTab.id)) {
    activeSwitcherPopupWindowId = null;
    activeSwitcherPopupTab = null;
    activeSwitcherPopupOriginWindowId = null;
  }
  switcherPopupHostTabIds.delete(senderTab.id);
  closingSwitcherPopupTabIds.add(senderTab.id);
  if (typeof targetWindowId !== 'number' ||
      !chrome || !chrome.windows || typeof chrome.windows.remove !== 'function') {
    return;
  }
  closingSwitcherPopupWindowIds.add(targetWindowId);
  chrome.windows.remove(targetWindowId, () => {
    void (chrome.runtime && chrome.runtime.lastError);
    closingSwitcherPopupTabIds.delete(senderTab.id);
    closingSwitcherPopupWindowIds.delete(targetWindowId);
  });
}

function focusSwitcherPopupWindow(popupTab) {
  return new Promise((resolve) => {
    if (!popupTab || typeof popupTab.windowId !== 'number' ||
        !chrome || !chrome.windows || typeof chrome.windows.update !== 'function') {
      resolve(false);
      return;
    }
    try {
      chrome.windows.update(popupTab.windowId, { focused: true }, (popupWindow) => {
        resolve(!(chrome.runtime && chrome.runtime.lastError) && popupWindow?.focused !== false);
      });
    } catch (error) {
      resolve(false);
    }
  });
}

function resolveSwitcherPopupReadyWaiters(tabId) {
  const waiters = switcherPopupReadyWaitersByTabId.get(tabId);
  if (!waiters || !waiters.length) {
    return;
  }
  switcherPopupReadyWaitersByTabId.delete(tabId);
  waiters.forEach((waiter) => {
    if (waiter.timer) {
      clearTimeout(waiter.timer);
    }
    waiter.resolve(true);
  });
}

function notifySwitcherPopupReady(tabId) {
  if (typeof tabId !== 'number') {
    return;
  }
  switcherPopupEarlyReadyTabIds.add(tabId);
  resolveSwitcherPopupReadyWaiters(tabId);
}

function cancelSwitcherPopupReadyWaiters(tabId) {
  const waiters = switcherPopupReadyWaitersByTabId.get(tabId);
  if (!waiters || !waiters.length) {
    return;
  }
  switcherPopupReadyWaitersByTabId.delete(tabId);
  waiters.forEach((waiter) => {
    if (waiter.timer) {
      clearTimeout(waiter.timer);
    }
    waiter.resolve(false);
  });
}

function waitForSwitcherPopupReady(tabId, timeoutMs) {
  if (typeof tabId !== 'number') {
    return Promise.resolve(false);
  }
  if (switcherPopupEarlyReadyTabIds.has(tabId) ||
      tabSwitcherExtensionPagePortsByTabId.has(tabId)) {
    return Promise.resolve(true);
  }
  return new Promise((resolve) => {
    const waiter = { resolve, timer: null };
    waiter.timer = setTimeout(() => {
      const list = switcherPopupReadyWaitersByTabId.get(tabId);
      if (list) {
        const idx = list.indexOf(waiter);
        if (idx !== -1) {
          list.splice(idx, 1);
        }
        if (!list.length) {
          switcherPopupReadyWaitersByTabId.delete(tabId);
        }
      }
      resolve(false);
    }, timeoutMs);
    const list = switcherPopupReadyWaitersByTabId.get(tabId) || [];
    list.push(waiter);
    switcherPopupReadyWaitersByTabId.set(tabId, list);
  });
}

async function prepareSwitcherPopupTab(activeTab, tabList, tabCount, optionsArg) {
  const options = optionsArg && typeof optionsArg === 'object' ? optionsArg : {};
  const focusImmediately = options.focusImmediately !== false;
  const originWindowId = activeTab && typeof activeTab.windowId === 'number'
    ? activeTab.windowId
    : null;
  const isReusable = (tab) => tab &&
    typeof tab.id === 'number' &&
    typeof tab.windowId === 'number' &&
    tab.incognito !== true &&
    !isClosingPopupHostTab(tab) &&
    isSwitcherPopupHostTab(tab) &&
    (originWindowId === null ||
      activeSwitcherPopupOriginWindowId === null ||
      activeSwitcherPopupOriginWindowId === originWindowId);
  const existingPopupTab =
    (isReusable(activeSwitcherPopupTab) ? activeSwitcherPopupTab : null) ||
    (Array.isArray(tabList) ? tabList.find(isReusable) : null) ||
    (await queryOpenSwitcherPopupTabs()).find(isReusable);
  const bounds = await getSwitcherPopupBounds(activeTab, tabCount);

  if (existingPopupTab && !isClosingPopupHostTab(existingPopupTab)) {
    const focused = await focusExistingSwitcherPopupWindow(existingPopupTab, bounds);
    if (!isClosingPopupHostTab(existingPopupTab)) {
      if (focused) {
        activeSwitcherPopupTab = existingPopupTab;
        activeSwitcherPopupWindowId = existingPopupTab.windowId;
        activeSwitcherPopupOriginWindowId = originWindowId;
        switcherPopupHostTabIds.add(existingPopupTab.id);
        return existingPopupTab;
      }
      closeSwitcherPopupWindow(existingPopupTab);
    }
  }

  return new Promise((resolve) => {
    chrome.windows.create({
      ...(bounds || computeSwitcherPopupBounds(null, tabCount)),
      type: 'popup',
      focused: focusImmediately,
      url: SWITCHER_POPUP_HOST_URL
    }, (createdWindow) => {
      if (chrome.runtime && chrome.runtime.lastError) {
        resolve(null);
        return;
      }
      const popupTab = createdWindow && Array.isArray(createdWindow.tabs) &&
        createdWindow.tabs[0] && typeof createdWindow.tabs[0].id === 'number'
        ? createdWindow.tabs[0]
        : null;
      if (!popupTab) {
        if (createdWindow && typeof createdWindow.id === 'number' && chrome.windows.remove) {
          chrome.windows.remove(createdWindow.id, () => {
            void (chrome.runtime && chrome.runtime.lastError);
          });
        }
        resolve(null);
        return;
      }
      activeSwitcherPopupWindowId = createdWindow.id;
      activeSwitcherPopupTab = popupTab;
      activeSwitcherPopupOriginWindowId = originWindowId;
      closingSwitcherPopupTabIds.delete(popupTab.id);
      closingSwitcherPopupWindowIds.delete(createdWindow.id);
      switcherPopupHostTabIds.add(popupTab.id);
      if (focusImmediately) {
        resolve(popupTab);
        return;
      }
      // Keep keyboard focus on the original tab while the popup page loads.
      // That lets its key-observer relay an early Alt release, and once the
      // popup's early key listener is attached we focus the window before any
      // keyup can fall into the gap between focus and listener registration.
      waitForSwitcherPopupReady(popupTab.id, SWITCHER_POPUP_READY_TIMEOUT_MS)
        .then(() => focusSwitcherPopupWindow(popupTab))
        .then(() => resolve(popupTab), () => resolve(popupTab));
    });
  });
}

function openSwitcherInPopupWindow(activeTab, tabList, items, context, optionsArg) {
  const options = optionsArg && typeof optionsArg === 'object' ? optionsArg : {};
  const onUnavailable = () => {
    if (context && typeof context.onUnavailable === 'function') {
      context.onUnavailable();
    }
  };
  if (!chrome || !chrome.windows || typeof chrome.windows.create !== 'function') {
    onUnavailable();
    return;
  }
  if (activeTab && activeTab.incognito === true) {
    onUnavailable();
    return;
  }
  if (activeTab && typeof activeTab.windowId === 'number') {
    lastSwitcherPopupOriginWindowId = activeTab.windowId;
  }
  const tabCount = Array.isArray(items)
    ? Math.max(1, Math.min(10, items.filter((item) => item && typeof item.id === 'number').length))
    : 1;

  const originKey = activeTab && typeof activeTab.windowId === 'number'
    ? activeTab.windowId
    : 'global';
  let preparing = preparingSwitcherPopupWindowPromisesByWindowId.get(originKey);
  if (!preparing) {
    preparing = prepareSwitcherPopupTab(activeTab, tabList, tabCount, options)
      .catch(() => null)
      .finally(() => {
        if (preparingSwitcherPopupWindowPromisesByWindowId.get(originKey) === preparing) {
          preparingSwitcherPopupWindowPromisesByWindowId.delete(originKey);
        }
      });
    preparingSwitcherPopupWindowPromisesByWindowId.set(originKey, preparing);
  }
  preparing.then((popupTab) => {
    if (popupTab) {
      context.onHostReady(popupTab);
    } else {
      onUnavailable();
    }
  });
}

function blindSwitchToNextMostRecentTab(tab, source) {
  Promise.all([
    ensureTabSwitcherStateLoaded().catch(() => null),
    ensureSwitcherSettingsLoaded().catch(() => null),
    queryAllTabs()
  ]).then((results) => {
    const tabQuery = results[2] || { error: 'unknown', tabs: [] };
    if (tabQuery.error) {
      appendDebugLog('blind-switch', 'Blind switch failed', {
        tabId: tab && tab.id,
        reason: 'tab-query-failed',
        incognito: Boolean(tab && tab.incognito)
      }, 'warn');
      return;
    }
    const tabList = tabQuery.tabs;
    const activeTab = tabList.find((item) => item && item.id === tab.id) || tab;
    if (shouldTrackSwitcherTab(activeTab)) {
      recordRecentSwitcherTab(activeTab);
    }
    const items = getRecentTabsForSwitcher(tabList, activeTab.id, activeTab.incognito);
    if (!items.length) {
      appendDebugLog('blind-switch', 'Blind switch skipped: no recent items', {
        tabId: activeTab.id,
        incognito: Boolean((activeTab && activeTab.incognito) || (tab && tab.incognito))
      }, 'warn');
      return;
    }
    const target = items[getDefaultSwitcherSelectedIndex(items, activeTab.id)];
    if (!target || typeof target.id !== 'number' || target.id === activeTab.id) {
      appendDebugLog('blind-switch', 'Blind switch skipped: invalid target', {
        targetId: target && target.id,
        incognito: Boolean((activeTab && activeTab.incognito) || (tab && tab.incognito) || (target && target.incognito))
      }, 'warn');
      return;
    }
    appendDebugLog('blind-switch', 'Executing blind switch', {
      targetId: target.id,
      targetHostname: QuickSwitchDebugLogs.getHostname(target.url),
      incognito: Boolean((activeTab && activeTab.incognito) || (tab && tab.incognito) || (target && target.incognito))
    });
    focusWindowAndActivateTab(target.id, target.windowId, () => {});
  }).catch(() => {
    appendDebugLog('blind-switch', 'Blind switch exception', {
      reason: 'blind-switch-exception',
      incognito: Boolean(tab && tab.incognito)
    }, 'error');
  });
}

function queryTabZoomFactor(tabId) {
  return new Promise((resolve) => {
    if (typeof tabId !== 'number' || !chrome || !chrome.tabs || typeof chrome.tabs.getZoom !== 'function') {
      resolve(1);
      return;
    }
    try {
      chrome.tabs.getZoom(tabId, (zoomFactor) => {
        if (chrome.runtime && chrome.runtime.lastError) {
          resolve(1);
          return;
        }
        const zoom = Number.isFinite(Number(zoomFactor)) && Number(zoomFactor) > 0
          ? Number(zoomFactor)
          : 1;
        resolve(zoom);
      });
    } catch (error) {
      resolve(1);
    }
  });
}

function injectTabSwitcherOnTab(hostTab, items, context) {
  const finishOpen = (ok, reason) => {
    if (context && typeof context.onOpenComplete === 'function') {
      context.onOpenComplete(Boolean(ok), reason || '');
    }
  };
  if (!hostTab || typeof hostTab.id !== 'number') {
    finishOpen(false, 'invalid-host-tab');
    return;
  }
  const tabItems = Array.isArray(items) ? items : [];
  if (!tabItems.length) {
    finishOpen(false, 'empty');
    return;
  }
  const buildSwitcherContext = (tabZoomFactor) => ({
    tabs: tabItems,
    currentTabId: context && typeof context.currentTabId === 'number' ? context.currentTabId : hostTab.id,
    selectedIndex: context && typeof context.selectedIndex === 'number' ? context.selectedIndex : 0,
    tabZoomFactor,
    advanceOnExisting: true,
    suppressInitialShortcutAdvance: context && context.source === 'commands-tab-switcher',
    shortcut: context && typeof context.shortcut === 'string' ? context.shortcut : FALLBACK_TAB_SWITCHER_SHORTCUT,
    source: context && context.source ? context.source : '',
    isBorrowedHost: Boolean(context && context.isBorrowedHost),
    panelTheme: panelThemeCache,
    panelAccentRgb: getPanelAccentRgbForPayload(),
    showCloseButton: showCloseButtonCache,
    uiLanguage: uiLanguageCache,
    sessionId: context && typeof context.sessionId === 'number' ? context.sessionId : null
  });
  if (isTabSwitcherExtensionPageMessageTarget(hostTab)) {
    postTabSwitcherMessageToExtensionPage(hostTab, {
      action: 'openTabSwitcherFromCommand',
      context: buildSwitcherContext(1)
    }, (ok, reason) => {
      if (!ok) {
        finishOpen(false, reason || 'extension-page-open-failed');
        return;
      }
      finishOpen(true, 'extension-page-port');
    });
    return;
  }
  const runDynamicSwitcherScript = (switcherContext) => {
    if (!chrome || !chrome.scripting || typeof chrome.scripting.executeScript !== 'function') {
      finishOpen(false, 'scripting-unavailable');
      return;
    }
    chrome.scripting.executeScript({
      target: { tabId: hostTab.id },
      files: PANEL_FILES
    }, () => {
      if (chrome.runtime && chrome.runtime.lastError) {
        const errorMessage = chrome.runtime.lastError.message || 'unknown';
        finishOpen(false, errorMessage);
        return;
      }
      panelInjectedTabIds.add(hostTab.id);
      chrome.scripting.executeScript({
        target: { tabId: hostTab.id },
        func: (switcherContextArg) => {
          const toggle = window._quickswitch_toggleTabSwitcher_2026_unique_;
          if (typeof toggle !== 'function') {
            return { ok: false, reason: 'tab_switcher_missing' };
          }
          const result = toggle(switcherContextArg);
          return result && typeof result === 'object'
            ? result
            : { ok: true };
        },
        args: [switcherContext]
      }, (results) => {
        if (chrome.runtime && chrome.runtime.lastError) {
          const errorMessage = chrome.runtime.lastError.message || 'unknown';
          finishOpen(false, errorMessage);
          return;
        }
        const result = Array.isArray(results) && results[0] ? results[0].result : null;
        if (result && result.ok === false) {
          finishOpen(false, result.reason || 'run-failed');
          return;
        }
        finishOpen(true, 'executeScript');
      });
    });
  };
  const runSwitcherScript = (tabZoomFactor) => {
    const switcherContext = buildSwitcherContext(tabZoomFactor);
    const isBorrowedHostTarget = Boolean(context && context.isBorrowedHost) ||
      Boolean(context && typeof context.currentTabId === 'number' && context.currentTabId !== hostTab.id);
    if ((!panelInjectedTabIds.has(hostTab.id) && !isBorrowedHostTarget) ||
        !chrome ||
        !chrome.tabs ||
        typeof chrome.tabs.sendMessage !== 'function') {
      runDynamicSwitcherScript(switcherContext);
      return;
    }
    try {
      chrome.tabs.sendMessage(hostTab.id, {
        action: 'openTabSwitcherFromCommand',
        context: switcherContext
      }, { frameId: 0 }, (response) => {
        const didOpen = !(chrome.runtime && chrome.runtime.lastError) &&
          response &&
          response.ok === true;
        if (!didOpen) {
          panelInjectedTabIds.delete(hostTab.id);
          runDynamicSwitcherScript(switcherContext);
          return;
        }
        panelInjectedTabIds.add(hostTab.id);
        finishOpen(true, 'runtime-message');
      });
    } catch (error) {
      panelInjectedTabIds.delete(hostTab.id);
      runDynamicSwitcherScript(switcherContext);
    }
  };
  const prefetchedZoom = context ? Number(context.tabZoomFactor) : NaN;
  if (Number.isFinite(prefetchedZoom) && prefetchedZoom > 0) {
    runSwitcherScript(prefetchedZoom);
    return;
  }
  if (chrome.tabs && typeof chrome.tabs.getZoom === 'function') {
    chrome.tabs.getZoom(hostTab.id, (zoomFactor) => {
      const zoom = !(chrome.runtime && chrome.runtime.lastError) &&
        Number.isFinite(Number(zoomFactor)) && Number(zoomFactor) > 0
        ? Number(zoomFactor)
        : 1;
      runSwitcherScript(zoom);
    });
    return;
  }
  runSwitcherScript(1);
}

async function isCurrentDeferredCloseHost(senderTab) {
  const tab = await getTabForTabSwitcherCommit(senderTab.id);
  return Boolean(tab && Boolean(tab.incognito) === Boolean(senderTab.incognito) &&
    !tab.pendingUrl && (!senderTab.url || tab.url === senderTab.url) &&
    (tab.status !== 'loading' || senderTab.status === 'loading'));
}

async function flushDeferredHostClose(sender, deferredCloseId, excludeTabId, fallbackMode, preferredFallbackTabId) {
  const beforeRemove = fallbackMode === 'none' ? null : async (record) => {
    const fallbackTab = await getTabForTabSwitcherCommit(
      typeof preferredFallbackTabId === 'number' ? preferredFallbackTabId : record.fallbackTargetTabId
    );
    if (!fallbackTab || fallbackTab.id === sender.tab.id || Boolean(fallbackTab.incognito) !== record.incognito) {
      return;
    }
    await new Promise((resolve) => {
      if (fallbackMode === 'focus') {
        focusWindowAndActivateTab(fallbackTab.id, fallbackTab.windowId, resolve);
      } else {
        chrome.tabs.update(fallbackTab.id, { active: true }, () => {
          void (chrome.runtime && chrome.runtime.lastError);
          resolve();
        });
      }
    });
  };
  if (await sessionCoordinator.consumeDeferredHostClose(sender, deferredCloseId, beforeRemove) && sender.tab.id !== excludeTabId) {
    chrome.tabs.remove(sender.tab.id, () => {
      void (chrome.runtime && chrome.runtime.lastError);
    });
  }
}

function hasKnownOpenPanelOrOpening() {
  return sessionCoordinator.hasOpenHostOrActiveOpening() ||
    activePanelSessionByHostTabId.size > 0;
}

function isLikelyOpenOrOpeningForTab(tab) {
  if (!tab || typeof tab !== 'object') {
    return false;
  }
  if (isSwitcherPopupHostTab(tab)) {
    return true;
  }
  if (typeof tab.id === 'number' && activePanelSessionByHostTabId.has(tab.id)) {
    return true;
  }
  if (typeof tab.windowId === 'number' &&
      typeof tab.id === 'number' &&
      tabSwitcherHostTabIdByWindowId.get(tab.windowId) === tab.id) {
    return true;
  }
  return sessionCoordinator.hasActiveOpeningForTab(tab);
}

function triggerTabSwitcherForTab(tab, source, commandObservedAt, prefetched) {
  const observedAt = Number(commandObservedAt);
  const commandStartedAt = Number.isFinite(observedAt) && observedAt > 0
    ? observedAt
    : Date.now();
  if (!tabSwitcherEnabledCache) {
    if (tab && typeof tab.windowId === 'number') {
      sessionCoordinator.clearHostForWindow(tab.windowId);
    }
    return;
  }
  if (!tab || typeof tab.id !== 'number') {
    return;
  }
  const shouldQueryActiveTabZoom = canHostSwitcherSurface(tab) &&
    !isTabSwitcherExtensionPageMessageTarget(tab);
  const prefetchedActiveTabZoomReady = (shouldQueryActiveTabZoom && !isLikelyOpenOrOpeningForTab(tab))
    ? queryTabZoomFactor(tab.id)
    : null;
  clearScheduledSwitcherThumbnailCapture(tab.id);
  advanceExistingTabSwitcherOnTab(tab, source, (didAdvance) => {
    if (didAdvance) {
      sessionCoordinator.recordOpenHost(tab.windowId, tab);
      return;
    }
    // If the user pressed Q again while a newly spawned switcher popup window
    // took OS focus before its panel finished rendering, queue the advance on
    // the originating opening guard instead of treating the popup as a tab.
    if (isSwitcherPopupHostTab(tab)) {
      const existingOpening = sessionCoordinator.findActiveOpeningForWindowOrPopup(
        tab.windowId,
        true,
        Boolean(tab.incognito)
      );
      if (existingOpening) {
        existingOpening.pendingAdvanceCount = (existingOpening.pendingAdvanceCount || 0) + 1;
        return;
      }
      closeSwitcherPopupWindow(tab);
      if (chrome && chrome.tabs && typeof chrome.tabs.query === 'function') {
        chrome.tabs.query({ active: true, windowType: 'normal' }, (activeTabs) => {
          if (chrome.runtime && chrome.runtime.lastError) {
            return;
          }
          const candidates = (Array.isArray(activeTabs) ? activeTabs : []).filter((candidate) =>
            candidate &&
            typeof candidate.id === 'number' &&
            candidate.incognito !== true &&
            !isSwitcherPopupHostTab(candidate)
          );
          const preferred = (typeof lastSwitcherPopupOriginWindowId === 'number'
            ? candidates.find((candidate) => candidate.windowId === lastSwitcherPopupOriginWindowId)
            : null) || candidates[0] || null;
          if (preferred) {
            triggerTabSwitcherForTab(preferred, source, commandStartedAt);
          }
        });
      }
      return;
    }
    const opening = beginTabSwitcherOpening(tab, source);
    if (!opening) {
      return;
    }
    let openingHostTabId = tab.id;
    let openingHostTab = null;
    let didSettleOpening = false;
    let didTryPopupFallback = false;
    let didTryBorrowedFallback = false;
    let faviconHydration = null;
    const openSessionId = ++panelOpenSessionSeq;
    const finishOpeningGuard = sessionCoordinator.createOpeningFinisher(opening);

    const startupStateReady = (prefetched && prefetched.startupStateReady) ||
      ensureTabSwitcherStateLoaded().catch(() => {});
    const settingsReady = (prefetched && prefetched.settingsReady) ||
      ensureSwitcherSettingsLoaded().catch(() => {});
    const shortcutReady = (prefetched && prefetched.shortcutReady) ||
      new Promise((resolve) => {
        getConfiguredTabSwitcherShortcut(resolve);
      });
    const tabQueryReady = (prefetched && prefetched.tabQueryReady) ||
      queryAllTabs();
    const activeTabZoomReady = prefetchedActiveTabZoomReady || (
      shouldQueryActiveTabZoom
        ? queryTabZoomFactor(tab.id)
        : Promise.resolve(null)
    );

    Promise.all([startupStateReady, tabQueryReady, shortcutReady, settingsReady, activeTabZoomReady]).then(async (results) => {
      if (!tabSwitcherEnabledCache) {
        sessionCoordinator.clearHostForWindow(tab.windowId);
        finishOpeningGuard();
        return;
      }
      const tabQuery = results[1] || { error: 'unknown', tabs: [] };
      const shortcut = typeof results[2] === 'string' && results[2]
        ? results[2]
        : FALLBACK_TAB_SWITCHER_SHORTCUT;
      const prefetchedActiveTabZoom = Number(results[4]);
      if (tabQuery.error) {
        finishOpeningGuard();
        return;
      }
      const tabList = tabQuery.tabs;
      const activeTab = tabList.find((item) => item && item.id === tab.id) || tab;
      const canActiveTabRelayByUrl = canActiveTabRelayShortcutRelease(activeTab);
      const canActiveTabRelayRelease = canActiveTabRelayByUrl && (
        activeTab.status === 'loading' ||
        keyObserverInjectedTabIds.has(activeTab.id) ||
        isOwnExtensionPageUrl(getResolvedTabUrl(activeTab))
      );
      const shouldFocusPopupImmediately = (reason) => {
        if (!canActiveTabRelayByUrl ||
            reason === 'page-not-focused' ||
            reason === 'page-select-popup' ||
            reason === 'page-mime-handler') {
          return true;
        }
        if (canActiveTabRelayRelease) {
          return false;
        }
        // page-fullscreen and page-top-layer-modal are only reported after the
        // page's script context ran, so the page is scriptable and its manifest
        // key-observer can relay a release while the popup loads.
        return !(reason === 'page-fullscreen' || reason === 'page-top-layer-modal');
      };

      const finalizeOpeningLifecycle = (ok) => {
        if (didSettleOpening) {
          return;
        }
        didSettleOpening = true;
        const wasPendingCommit = Boolean(opening && opening.pendingCommitOnReady === true);
        const pendingAdvances = (opening && typeof opening.pendingAdvanceCount === 'number')
          ? opening.pendingAdvanceCount
          : 0;
        finishOpeningGuard();
        if (ok === true) {
          if (openingHostTab && typeof openingHostTab.id === 'number') {
            if (openingHostTab.id !== activeTab.id && !isSwitcherPopupHostTab(openingHostTab)) {
              sessionCoordinator.recordBorrowedOrigin(openingHostTab.id, {
                tabId: activeTab.id,
                windowId: activeTab.windowId
              });
            }
          }
          sessionCoordinator.recordOpenHost(activeTab.windowId, openingHostTab || { id: openingHostTabId, windowId: activeTab.windowId });
          const resolvedHostTab = openingHostTab || { id: openingHostTabId, windowId: activeTab.windowId, incognito: Boolean(activeTab.incognito) };
          if (wasPendingCommit) {
            if (faviconHydration) {
              faviconHydration.cancel();
            }
          } else {
            if (typeof resolvedHostTab.id === 'number') {
              activePanelSessionByHostTabId.set(resolvedHostTab.id, openSessionId);
            }
            if (faviconHydration) {
              faviconHydration.attachHost(resolvedHostTab);
            }
          }
          armTabSwitcherShortcutReleaseObservers(
            activeTab,
            shortcut,
            commandStartedAt,
            openingHostTab
          );
          if (pendingAdvances > 0 && openingHostTab) {
            for (let i = 0; i < pendingAdvances; i++) {
              advanceExistingTabSwitcherOnTab(openingHostTab, 'command-queue', () => {});
            }
          }
          if (wasPendingCommit) {
            const targetWindowId = openingHostTab && typeof openingHostTab.windowId === 'number'
              ? openingHostTab.windowId
              : activeTab.windowId;
            commitOpenTabSwitcherInWindow(targetWindowId, 'early-release');
          }
        } else {
          if (faviconHydration) {
            faviconHydration.cancel();
          }
          if (tabSwitcherHostTabIdByWindowId.get(activeTab.windowId) === openingHostTabId) {
            tabSwitcherHostTabIdByWindowId.delete(activeTab.windowId);
          }
        }
      };

      clearScheduledSwitcherThumbnailCapture(activeTab.id);
      const canHostOnActiveTab = canHostSwitcherSurface(activeTab);
      if (shouldTrackSwitcherTab(activeTab)) {
        recordRecentSwitcherTab(activeTab);
        // Only pre-capture activeTab when we are NOT about to immediately mount
        // the overlay onto activeTab itself (which would cancel the capture lease
        // and waste the 650ms capture cooldown slot).
        if (!canHostOnActiveTab && shouldPreCaptureActiveSwitcherThumbnailBeforePayload(activeTab)) {
          captureSwitcherThumbnailForTab(
            activeTab,
            QUICK_SWITCH_THUMBNAILS.CAPTURE_REASON_COMMAND_IMMEDIATE
          ).catch(() => false);
        }
      }
      const items = getRecentTabsForSwitcher(tabList, activeTab.id, activeTab.incognito);
      markSwitcherThumbnailPriorityForItems(items, tabList, 'command-payload');
      if (!items.length) {
        finalizeOpeningLifecycle(false);
        return;
      }

      // Kick off cold favicon fetches asynchronously in the background so panel
      // open never blocks on _favicon/ or icon reads. Cached data URIs are
      // already attached synchronously by getRecentTabsForSwitcher().
      faviconHydration = createAsyncFaviconHydration(items, tabList, activeTab.incognito, openSessionId);

      const selectedIndex = getDefaultSwitcherSelectedIndex(items, activeTab.id);

      const injectOnHost = (hostTab, isBorrowedHost) => {
        sessionCoordinator.clearDeferredHostClose(hostTab.id);
        const hasPrefetchedZoom = !isBorrowedHost &&
          hostTab &&
          hostTab.id === tab.id &&
          Number.isFinite(prefetchedActiveTabZoom) &&
          prefetchedActiveTabZoom > 0;
        injectTabSwitcherOnTab(hostTab, items, {
          currentTabId: activeTab.id,
          selectedIndex,
          shortcut,
          source,
          isBorrowedHost: Boolean(isBorrowedHost),
          tabZoomFactor: hasPrefetchedZoom ? prefetchedActiveTabZoom : null,
          sessionId: openSessionId,
          onOpenComplete: handleOpenComplete
        });
      };

      const openSwitcherOnBorrowedHost = () => {
        if (didTryBorrowedFallback) {
          finalizeOpeningLifecycle(false);
          blindSwitchToNextMostRecentTab(tab, source);
          return;
        }
        didTryBorrowedFallback = true;
        const hostItem = items.find((item) => {
          if (!item || item.id === activeTab.id) {
            return false;
          }
          const candidate = tabList.find((tabItem) => tabItem && tabItem.id === item.id) || item;
          return canHostSwitcherSurface(candidate);
        });
        const hostTab = hostItem
          ? (tabList.find((tabItem) => tabItem && tabItem.id === hostItem.id) || null)
          : null;
        if (!hostTab || typeof hostTab.id !== 'number') {
          finalizeOpeningLifecycle(false);
          blindSwitchToNextMostRecentTab(tab, source);
          return;
        }
        openingHostTabId = hostTab.id;
        openingHostTab = hostTab;
        if (hostTab.active !== true) {
          internalSwitcherHostActivationTabIds.add(hostTab.id);
        }
        const isCrossWindowBorrow = activeTab && typeof activeTab.windowId === 'number' &&
          typeof hostTab.windowId === 'number' && hostTab.windowId !== activeTab.windowId;
        const focusToken = isCrossWindowBorrow ? ++internalFocusSuppressionSeq : 0;
        if (isCrossWindowBorrow) {
          internalSwitcherHostFocusTokenByWindowId.set(hostTab.windowId, focusToken);
          setTimeout(() => {
            if (internalSwitcherHostFocusTokenByWindowId.get(hostTab.windowId) === focusToken) {
              internalSwitcherHostFocusTokenByWindowId.delete(hostTab.windowId);
            }
          }, 500);
        }
        focusWindowAndActivateTab(hostTab.id, hostTab.windowId, (result) => {
          if (!result || result.ok === false) {
            internalSwitcherHostActivationTabIds.delete(hostTab.id);
            if (isCrossWindowBorrow && internalSwitcherHostFocusTokenByWindowId.get(hostTab.windowId) === focusToken) {
              internalSwitcherHostFocusTokenByWindowId.delete(hostTab.windowId);
            }
            finalizeOpeningLifecycle(false);
            return;
          }
          injectOnHost(hostTab, true);
        });
      };

      const tryPopupFallback = (rerouteReason) => {
        if (didTryPopupFallback) {
          openSwitcherOnBorrowedHost();
          return;
        }
        didTryPopupFallback = true;
        openSwitcherInPopupWindow(activeTab, tabList, items, {
          onHostReady: (popupTab) => {
            openingHostTabId = popupTab.id;
            openingHostTab = popupTab;
            injectOnHost(popupTab);
          },
          onUnavailable: openSwitcherOnBorrowedHost
        }, {
          focusImmediately: shouldFocusPopupImmediately(rerouteReason)
        });
      };

      function handleOpenComplete(ok, reason) {
        appendDebugLog('open', 'Open complete', {
          ok,
          reason,
          hostTabId: openingHostTabId,
          incognito: Boolean((activeTab && activeTab.incognito) || (openingHostTab && openingHostTab.incognito))
        });
        if (ok === true) {
          finalizeOpeningLifecycle(true);
          return;
        }
        if (openingHostTab && isSwitcherPopupHostTab(openingHostTab)) {
          closeSwitcherPopupWindow(openingHostTab);
          openSwitcherOnBorrowedHost();
          return;
        }
        const isSurfaceRerouteReason = reason === 'page-fullscreen' ||
          reason === 'page-select-popup' ||
          reason === 'page-not-focused' ||
          reason === 'page-top-layer-modal' ||
          reason === 'page-mime-handler';
        if (isSurfaceRerouteReason) {
          if (specialHostModeCache === SPECIAL_HOST_MODE_BORROW ||
              (activeTab && activeTab.incognito === true) ||
              openingHostTabId !== activeTab.id) {
            finalizeOpeningLifecycle(false);
            blindSwitchToNextMostRecentTab(tab, source);
            return;
          }
          appendDebugLog('fallback', `In-page overlay unavailable (${reason}), opening switcher popup window`, {
            activeTabId: activeTab.id,
            reason,
            incognito: Boolean((activeTab && activeTab.incognito) || (openingHostTab && openingHostTab.incognito))
          });
          // Keep opening lock alive while creating and injecting into the popup host!
          tryPopupFallback(reason);
          return;
        }
        if (openingHostTabId === activeTab.id) {
          if (specialHostModeCache === SPECIAL_HOST_MODE_BORROW) {
            openSwitcherOnBorrowedHost();
            return;
          }
          tryPopupFallback(reason);
          return;
        }
        finalizeOpeningLifecycle(false);
        blindSwitchToNextMostRecentTab(tab, source);
      }

      if (canHostOnActiveTab) {
        openingHostTabId = activeTab.id;
        openingHostTab = activeTab;
        injectOnHost(activeTab);
        return;
      }
      if (specialHostModeCache === SPECIAL_HOST_MODE_BORROW) {
        openSwitcherOnBorrowedHost();
        return;
      }
      tryPopupFallback('');
    }).catch(() => {
      finishOpeningGuard();
    });
  });
}

chrome.commands.onCommand.addListener(function(command) {
  if (command !== SHOW_TAB_SWITCHER_COMMAND_NAME) {
    return;
  }
  if (switcherSettingsLoaded && !tabSwitcherEnabledCache) {
    sessionCoordinator.clearAllHosts();
    activePanelSessionByHostTabId.clear();
    return;
  }
  const commandObservedAt = Date.now();
  const source = 'commands-tab-switcher';
  const prefetched = hasKnownOpenPanelOrOpening()
    ? null
    : {
      startupStateReady: ensureTabSwitcherStateLoaded().catch(() => {}),
      settingsReady: ensureSwitcherSettingsLoaded().catch(() => {}),
      shortcutReady: new Promise((resolve) => {
        getConfiguredTabSwitcherShortcut(resolve);
      }),
      tabQueryReady: queryAllTabs()
    };
  chrome.tabs.query({ active: true, currentWindow: true }, function(activeTabs) {
    const tab = activeTabs && activeTabs[0] ? activeTabs[0] : null;
    appendDebugLog('command', `Shortcut triggered: ${command}`, {
      tabId: tab && tab.id,
      windowId: tab && tab.windowId,
      hostname: QuickSwitchDebugLogs.getHostname(tab && tab.url),
      incognito: Boolean(tab && tab.incognito)
    });
    triggerTabSwitcherForTab(tab, source, commandObservedAt, prefetched);
  });
});

if (chrome && chrome.runtime && chrome.runtime.onConnect) {
  chrome.runtime.onConnect.addListener(registerTabSwitcherExtensionPagePortConnection);
}

if (chrome && chrome.windows && chrome.windows.onRemoved) {
  chrome.windows.onRemoved.addListener(function(windowId) {
    windowCaptureGenerationByWindowId.delete(windowId);
    internalSwitcherHostFocusTokenByWindowId.delete(windowId);
    closingSwitcherPopupWindowIds.delete(windowId);
    sessionCoordinator.onWindowRemoved(windowId);
    if (windowId === activeSwitcherPopupWindowId) {
      activeSwitcherPopupWindowId = null;
      activeSwitcherPopupTab = null;
      activeSwitcherPopupOriginWindowId = null;
    }
  });
}

chrome.runtime.onMessage.addListener(function(request, sender, sendResponse) {
  if (!request || typeof request.action !== 'string') {
    return;
  }
  switch (request.action) {
    case 'switcherPopupEarlyReady': {
      const senderTab = sender && sender.tab ? sender.tab : null;
      if (senderTab && typeof senderTab.id === 'number') {
        notifySwitcherPopupReady(senderTab.id);
      }
      sendResponse({ ok: true });
      return;
    }
    case 'getDebugLogs': {
      ensureDebugLogsLoaded().then(ok => {
        sendResponse(ok
          ? { ok: true, logs: debugLogsMemoryCache.map(QuickSwitchDebugLogs.sanitizeEntry) }
          : { ok: false, reason: 'debug-logs-load-failed' });
      });
      return true;
    }
    case 'clearDebugLogs': {
      const finishClear = () => {
        debugLogsGeneration++;
        debugLogsLoaded = true;
        debugLogsDirty = false;
        clearTimeout(debugLogsPersistTimer);
        debugLogsPersistTimer = null;
        debugLogsMemoryCache.length = 0;
        sendResponse({ ok: true });
      };
      if (chrome && chrome.storage && chrome.storage.local) {
        queueDebugLogsStorageMutation(() => new Promise(resolve => {
          try {
            chrome.storage.local.remove(DEBUG_LOGS_STORAGE_KEY, () => {
              if (chrome.runtime && chrome.runtime.lastError) { resolve(false); return; }
              finishClear();
              resolve(true);
            });
          } catch (error) { resolve(false); }
        })).then(ok => {
          if (!ok) sendResponse({ ok: false, reason: 'debug-logs-clear-failed' });
        });
        return true;
      }
      finishClear();
      return;
    }
    case 'switchToTab': {
      if (typeof request.tabId !== 'number') {
        sendResponse({ ok: false, reason: 'invalid-tab' });
        return;
      }
      const senderTab = sender && sender.tab ? sender.tab : null;
      if (senderTab && typeof senderTab.windowId === 'number') {
        const clearedWinIds = sessionCoordinator.clearHostForWindow(senderTab.windowId);
        sessionCoordinator.recordWindowSettled([senderTab.windowId, ...clearedWinIds]);
        disarmShortcutReleaseObserversForWindows([senderTab.windowId, request.windowId, ...clearedWinIds]);
      }
      if (senderTab && typeof senderTab.id === 'number') {
        activePanelSessionByHostTabId.delete(senderTab.id);
        sessionCoordinator.consumeBorrowedOrigin(senderTab.id);
      }
      appendDebugLog('switch', 'Switch to tab requested', {
        tabId: request.tabId,
        windowId: request.windowId,
        incognito: Boolean(senderTab && senderTab.incognito)
      });
      const targetWindowId = typeof request.windowId === 'number' ? request.windowId : null;
      const skipWindowFocus = Boolean(
        senderTab &&
        typeof senderTab.windowId === 'number' &&
        typeof targetWindowId === 'number' &&
        senderTab.windowId === targetWindowId &&
        !isSwitcherPopupHostTab(senderTab)
      );
      focusWindowAndActivateTab(
        request.tabId,
        targetWindowId,
        (result) => {
          const activatedTab = result && result.tab ? result.tab : null;
          let response = { ok: false };
          if (result && typeof result === 'object') {
            const { tab: _omittedTab, ...rest } = result;
            response = rest;
          }
          appendDebugLog('switch', 'Switch result', {
            tabId: request.tabId,
            ok: response && response.ok,
            incognito: Boolean(senderTab && senderTab.incognito)
          });
          console.info('QuickSwitcher: switchToTab', request.tabId, response);
          closeSwitcherPopupWindow(senderTab);
          flushDeferredHostClose(sender, request.deferredCloseId, request.tabId, 'none').then(() => {
            sendResponse(response);
          });
          if (response && response.ok) {
            if (activatedTab) {
              recordRecentSwitcherTab(activatedTab);
            } else if (chrome.tabs && typeof chrome.tabs.get === 'function') {
              chrome.tabs.get(request.tabId, (targetTab) => {
                if (!chrome.runtime || !chrome.runtime.lastError) {
                  if (targetTab) {
                    recordRecentSwitcherTab(targetTab);
                  }
                }
              });
            }
          }
        },
        { skipWindowFocus, includeTab: true }
      );
      return true;
    }
    case 'closeTab': {
      if (typeof request.tabId !== 'number') {
        sendResponse({ ok: false, reason: 'invalid-tab' });
        return;
      }
      const senderTab = sender && sender.tab ? sender.tab : null;
      const remainingCount = Number(request.remainingCount);
      const isClosingActiveInPageHost = Boolean(
        senderTab &&
        typeof senderTab.id === 'number' &&
        senderTab.id === request.tabId &&
        !isSwitcherPopupHostTab(senderTab) &&
        Number.isFinite(remainingCount) &&
        remainingCount > 0
      );
      if (isClosingActiveInPageHost) {
        sessionCoordinator.markDeferredHostClose(sender, request.fallbackTargetTabId).then((deferredCloseId) => {
          if (!deferredCloseId) {
            sendResponse({ ok: false, reason: 'deferred-close-unavailable' });
            return;
          }
          sendResponse({ ok: true, deferredCloseId });
        });
        return true;
      }
      chrome.tabs.remove(request.tabId, () => {
        if (chrome.runtime && chrome.runtime.lastError) {
          sendResponse({
            ok: false,
            reason: chrome.runtime.lastError.message || 'tabs-remove-failed'
          });
          return;
        }
        sendResponse({ ok: true });
      });
      return true;
    }
    case 'notifyTabSwitcherPanelClosed': {
      const senderTab = sender && sender.tab ? sender.tab : null;
      const closeReason = typeof request.closeReason === 'string' ? request.closeReason : '';
      let borrowedOrigin = null;
      if (senderTab && typeof senderTab.id === 'number') {
        activePanelSessionByHostTabId.delete(senderTab.id);
        const clearedWinIds = sessionCoordinator.clearHostForTabId(senderTab.id);
        sessionCoordinator.recordWindowSettled([senderTab.windowId, ...clearedWinIds]);
        disarmShortcutReleaseObserversForWindows([senderTab.windowId, ...clearedWinIds]);
        borrowedOrigin = sessionCoordinator.consumeBorrowedOrigin(senderTab.id);
      }
      const fallbackMode = (closeReason === 'visibilitychange' || closeReason === 'switch')
        ? 'none'
        : closeReason === 'blur'
          ? 'tab-only'
          : 'focus';
      const finish = async (excludeTabId, mode) => {
        await flushDeferredHostClose(sender, request.deferredCloseId, excludeTabId, mode, request.fallbackTargetTabId);
        closeSwitcherPopupWindow(senderTab);
        sendResponse({ ok: true });
      };
      if (borrowedOrigin && (closeReason === 'escape' || closeReason === '')) {
        focusWindowAndActivateTab(borrowedOrigin.tabId, borrowedOrigin.windowId, () => {
          finish(borrowedOrigin.tabId, 'none');
        });
      } else {
        finish(null, fallbackMode);
      }
      return true;
    }
    case 'reportTabVisible': {
      const senderTab = sender && sender.tab ? sender.tab : null;
      if (senderTab && typeof senderTab.id === 'number') {
        const at = Number(request && request.at);
        const reportedAt = Number.isFinite(at) ? at : Date.now();
        if (!request || request.reason !== 'panel') {
          recordRecentSwitcherTab(senderTab, reportedAt);
          scheduleSwitcherThumbnailCapture(senderTab, 'visible');
        }
      }
      sendResponse({ ok: true });
      return;
    }
    case 'notifyTabSwitcherShortcutModifierReleased': {
      const senderTab = sender && sender.tab ? sender.tab : null;
      appendDebugLog('release', 'Modifier released notification received', {
        key: request && request.key,
        tabId: senderTab && senderTab.id,
        incognito: Boolean(senderTab && senderTab.incognito)
      });
      handleTabSwitcherShortcutModifierReleased(senderTab, request && request.key, (didCommit) => {
        appendDebugLog('release', 'Modifier release commit finished', {
          didCommit,
          incognito: Boolean(senderTab && senderTab.incognito)
        });
        sendResponse({ ok: true, committed: didCommit === true });
      });
      return true;
    }
    default:
      return;
  }
});

if (chrome && chrome.tabs && chrome.tabs.onActivated) {
  chrome.tabs.onActivated.addListener((activeInfo) => {
    if (!activeInfo || typeof activeInfo.tabId !== 'number') {
      return;
    }
    if (typeof activeInfo.windowId === 'number') {
      windowCaptureGenerationByWindowId.set(activeInfo.windowId,
        (windowCaptureGenerationByWindowId.get(activeInfo.windowId) || 0) + 1);
    }
    if (internalSwitcherHostActivationTabIds.delete(activeInfo.tabId)) {
      return;
    }
    if (chrome.tabs && typeof chrome.tabs.get === 'function') {
      chrome.tabs.get(activeInfo.tabId, (tab) => {
        if (chrome.runtime && chrome.runtime.lastError || !tab || isSwitcherPopupHostTab(tab)) {
          return;
        }
        ensureTabSwitcherStateLoaded().catch(() => {}).finally(() => {
          maybeInjectPendingShortcutKeyObserver(tab);
          recordRecentSwitcherTab(tab);
          scheduleSwitcherThumbnailCapture(tab, 'activated');
        });
      });
    }
  });
}

if (chrome && chrome.windows && chrome.windows.onFocusChanged) {
  chrome.windows.onFocusChanged.addListener((windowId) => {
    if (typeof windowId !== 'number' ||
        windowId === chrome.windows.WINDOW_ID_NONE ||
        windowId === activeSwitcherPopupWindowId ||
        internalSwitcherHostFocusTokenByWindowId.delete(windowId) ||
        !chrome.tabs ||
        typeof chrome.tabs.query !== 'function') {
      return;
    }
    chrome.tabs.query({ active: true, windowId }, (tabs) => {
      if (chrome.runtime && chrome.runtime.lastError) {
        return;
      }
      const tab = Array.isArray(tabs) && tabs.length > 0 ? tabs[0] : null;
      if (!tab || typeof tab.id !== 'number' || isSwitcherPopupHostTab(tab)) {
        return;
      }
      ensureTabSwitcherStateLoaded().catch(() => {}).finally(() => {
        maybeInjectPendingShortcutKeyObserver(tab);
        recordRecentSwitcherTab(tab);
        scheduleSwitcherThumbnailCapture(tab, 'window-focus');
      });
    });
  });
}

if (chrome && chrome.tabs && chrome.tabs.onRemoved) {
  chrome.tabs.onRemoved.addListener((tabId) => {
    switcherPopupHostTabIds.delete(tabId);
    switcherPopupEarlyReadyTabIds.delete(tabId);
    cancelSwitcherPopupReadyWaiters(tabId);
    closingSwitcherPopupTabIds.delete(tabId);
    internalSwitcherHostActivationTabIds.delete(tabId);
    keyObserverInjectedTabIds.delete(tabId);
    clearPendingKeyObserverTabId(tabId);
    panelInjectedTabIds.delete(tabId);
    activePanelSessionByHostTabId.delete(tabId);
    tabCaptureGenerationByTabId.delete(tabId);
    clearPendingSwitcherThumbnailCapture(tabId);
    keyObserverInFlightByTabId.delete(tabId);
    extensionPagePortWaitersByTabId.delete(tabId);
    sessionCoordinator.onTabRemoved(tabId);
    removeRecentSwitcherTab(tabId);
  });
}

if (chrome && chrome.tabs && chrome.tabs.onUpdated) {
  chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
    if (!changeInfo) {
      return;
    }
    if (tab && isSwitcherPopupHostTab(tab)) {
      if (!isClosingPopupHostTab(tab)) {
        switcherPopupHostTabIds.add(tabId);
      }
      return;
    }
    if (typeof changeInfo.url === 'string' || changeInfo.status === 'loading') {
      tabCaptureGenerationByTabId.set(tabId, (tabCaptureGenerationByTabId.get(tabId) || 0) + 1);
      sessionCoordinator.clearDeferredHostClose(tabId);
    }
    if (changeInfo.status === 'loading') {
      keyObserverInjectedTabIds.delete(tabId);
      clearPendingKeyObserverTabId(tabId);
      panelInjectedTabIds.delete(tabId);
      activePanelSessionByHostTabId.delete(tabId);
    }
    if (typeof changeInfo.url === 'string') {
      clearSwitcherThumbnailPriority(tabId);
      if (tab) {
        updateRecentSwitcherTab(tab);
        if (tab.incognito !== true) {
          const nextResolvedUrl = getResolvedTabUrl(tab);
          if (nextResolvedUrl) {
            faviconNegativeCache.delete(nextResolvedUrl);
          }
          const changedUrl = changeInfo.url.trim();
          if (changedUrl && changedUrl !== nextResolvedUrl) {
            faviconNegativeCache.delete(changedUrl);
          }
          const normalizedTabFavIconUrl = normalizeHttpFaviconUrl(tab.favIconUrl);
          if (normalizedTabFavIconUrl) {
            faviconNegativeCache.delete(normalizedTabFavIconUrl);
          }
        }
      }
    }
    if (typeof changeInfo.favIconUrl === 'string' && changeInfo.favIconUrl.trim() && tab && tab.incognito !== true) {
      const updatedUrl = getResolvedTabUrl(tab);
      if (updatedUrl) {
        faviconDataUrlCache.delete(updatedUrl);
        faviconNegativeCache.delete(updatedUrl);
      }
      const normalizedFavIconUrl = normalizeHttpFaviconUrl(changeInfo.favIconUrl);
      if (normalizedFavIconUrl) {
        faviconDataUrlCache.delete(normalizedFavIconUrl);
        faviconNegativeCache.delete(normalizedFavIconUrl);
      }
    }
    if (tab && tab.active === true && (typeof changeInfo.title === 'string' || typeof changeInfo.favIconUrl === 'string')) {
      updateRecentSwitcherTab(tab);
    }
    const urlChanged = typeof changeInfo.url === 'string';
    if (tab && tab.active === true && tab.status !== 'loading' && (changeInfo.status === 'complete' || urlChanged)) {
      ensureTabSwitcherStateLoaded().catch(() => {}).finally(() => {
        recordRecentSwitcherTab(tab);
        scheduleSwitcherThumbnailCapture(tab, changeInfo.status === 'complete' ? 'updated-complete' : 'updated-url');
      });
    }
  });
}

if (chrome && chrome.runtime && chrome.runtime.onInstalled) {
  chrome.runtime.onInstalled.addListener((details) => {
    prepareShortcutKeyObserversInOpenTabs();
    if (details && details.reason === 'install') {
      if (chrome.tabs && typeof chrome.tabs.create === 'function') {
        chrome.tabs.create({ url: chrome.runtime.getURL('pages/onboarding.html') });
      }
    }
  });
}

ensureTabSwitcherStateLoaded().catch(() => {});
