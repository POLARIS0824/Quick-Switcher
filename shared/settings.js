(function(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  root.QuickSwitchSettings = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function() {
  'use strict';

  const STORAGE_KEYS = Object.freeze({
    ENABLED: 'enabled',
    SHOW_CLOSE_BUTTON: 'showCloseButton',
    SPECIAL_HOST_MODE: 'specialHostMode',
    THUMBNAIL_LIMIT: 'thumbnailLimit',
    THUMBNAIL_TTL_HOURS: 'thumbnailTtlHours',
    PANEL_TAB_COUNT: 'panelTabCount',
    PANEL_THEME: 'panelTheme',
    PANEL_ACCENT: 'panelAccent',
    UI_LANGUAGE: 'uiLanguage'
  });

  const SPECIAL_HOST_MODES = Object.freeze({
    POPUP: 'popup',
    BORROW: 'borrow'
  });

  const THUMBNAIL_LIMIT_CHOICES = Object.freeze([12, 20, 24, 36]);
  const THUMBNAIL_TTL_HOUR_CHOICES = Object.freeze([2, 6, 12]);
  const PANEL_TAB_COUNT_CHOICES = Object.freeze([5, 7, 10]);
  const PANEL_THEME_CHOICES = Object.freeze(['auto', 'light', 'dark']);
  const UI_LANGUAGE_CHOICES = Object.freeze(['auto', 'zh', 'en']);

  // `default` keeps the built-in blue by emitting no override at all.
  const PANEL_ACCENT_RGB_CHOICES = Object.freeze({
    default: null,
    violet: Object.freeze([124, 58, 237]),
    teal: Object.freeze([13, 148, 136]),
    orange: Object.freeze([234, 88, 12]),
    pink: Object.freeze([219, 39, 119])
  });

  const PANEL_ACCENT_CHOICES = Object.freeze(Object.keys(PANEL_ACCENT_RGB_CHOICES));

  const DEFAULTS = Object.freeze({
    enabled: true,
    showCloseButton: true,
    specialHostMode: SPECIAL_HOST_MODES.POPUP,
    thumbnailLimit: 12,
    thumbnailTtlHours: 2,
    panelTabCount: 5,
    panelTheme: 'auto',
    panelAccent: 'default',
    uiLanguage: 'auto'
  });

  const ALL_SYNC_KEYS = Object.freeze(Object.values(STORAGE_KEYS));

  function normalizeEnabled(value) {
    return value !== false;
  }

  function normalizeShowCloseButton(value) {
    return value !== false;
  }

  function normalizeSpecialHostMode(value) {
    return value === SPECIAL_HOST_MODES.BORROW
      ? SPECIAL_HOST_MODES.BORROW
      : SPECIAL_HOST_MODES.POPUP;
  }

  function normalizeThumbnailLimitChoice(value) {
    const limit = Number(value);
    return THUMBNAIL_LIMIT_CHOICES.includes(limit) ? limit : DEFAULTS.thumbnailLimit;
  }

  function normalizeThumbnailTtlHoursChoice(value) {
    const hours = Number(value);
    return THUMBNAIL_TTL_HOUR_CHOICES.includes(hours) ? hours : DEFAULTS.thumbnailTtlHours;
  }

  function normalizePanelTabCountChoice(value) {
    const count = Number(value);
    return PANEL_TAB_COUNT_CHOICES.includes(count) ? count : DEFAULTS.panelTabCount;
  }

  function normalizePanelThemeChoice(value) {
    return PANEL_THEME_CHOICES.includes(value) ? value : DEFAULTS.panelTheme;
  }

  function normalizePanelAccentChoice(value) {
    return Object.prototype.hasOwnProperty.call(PANEL_ACCENT_RGB_CHOICES, value)
      ? value
      : DEFAULTS.panelAccent;
  }

  function normalizeUiLanguageChoice(value) {
    return UI_LANGUAGE_CHOICES.includes(value) ? value : DEFAULTS.uiLanguage;
  }

  function resolveEffectiveLocale(uiLanguage, navigatorLanguage) {
    const preferred = normalizeUiLanguageChoice(uiLanguage);
    if (preferred === 'zh' || preferred === 'en') {
      return preferred;
    }
    const browserLang = String(navigatorLanguage || '').trim().toLowerCase();
    return browserLang.startsWith('zh') ? 'zh' : 'en';
  }

  function getPanelAccentRgb(accent) {
    const normalized = normalizePanelAccentChoice(accent);
    const rgb = PANEL_ACCENT_RGB_CHOICES[normalized];
    return rgb ? Array.from(rgb) : null;
  }

  function normalizeSettings(raw) {
    const source = raw && typeof raw === 'object' ? raw : {};
    return {
      enabled: normalizeEnabled(source[STORAGE_KEYS.ENABLED]),
      showCloseButton: normalizeShowCloseButton(source[STORAGE_KEYS.SHOW_CLOSE_BUTTON]),
      specialHostMode: normalizeSpecialHostMode(source[STORAGE_KEYS.SPECIAL_HOST_MODE]),
      thumbnailLimit: normalizeThumbnailLimitChoice(source[STORAGE_KEYS.THUMBNAIL_LIMIT]),
      thumbnailTtlHours: normalizeThumbnailTtlHoursChoice(source[STORAGE_KEYS.THUMBNAIL_TTL_HOURS]),
      panelTabCount: normalizePanelTabCountChoice(source[STORAGE_KEYS.PANEL_TAB_COUNT]),
      panelTheme: normalizePanelThemeChoice(source[STORAGE_KEYS.PANEL_THEME]),
      panelAccent: normalizePanelAccentChoice(source[STORAGE_KEYS.PANEL_ACCENT]),
      uiLanguage: normalizeUiLanguageChoice(source[STORAGE_KEYS.UI_LANGUAGE])
    };
  }

  return Object.freeze({
    STORAGE_KEYS,
    SPECIAL_HOST_MODES,
    THUMBNAIL_LIMIT_CHOICES,
    THUMBNAIL_TTL_HOUR_CHOICES,
    PANEL_TAB_COUNT_CHOICES,
    PANEL_THEME_CHOICES,
    UI_LANGUAGE_CHOICES,
    PANEL_ACCENT_RGB_CHOICES,
    PANEL_ACCENT_CHOICES,
    DEFAULTS,
    ALL_SYNC_KEYS,
    normalizeEnabled,
    normalizeShowCloseButton,
    normalizeSpecialHostMode,
    normalizeThumbnailLimitChoice,
    normalizeThumbnailTtlHoursChoice,
    normalizePanelTabCountChoice,
    normalizePanelThemeChoice,
    normalizePanelAccentChoice,
    normalizeUiLanguageChoice,
    resolveEffectiveLocale,
    getPanelAccentRgb,
    normalizeSettings
  });
});
