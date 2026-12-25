(function() {
  'use strict';

  const SHARED = typeof globalThis !== 'undefined' && globalThis.QuickSwitchSettings
    ? globalThis.QuickSwitchSettings
    : null;
  const PAGE_A11Y = typeof globalThis !== 'undefined' && globalThis.QuickSwitchPageA11y
    ? globalThis.QuickSwitchPageA11y
    : null;
  const KEYS = SHARED ? SHARED.STORAGE_KEYS : {
    ENABLED: 'enabled',
    SHOW_CLOSE_BUTTON: 'showCloseButton',
    SPECIAL_HOST_MODE: 'specialHostMode',
    THUMBNAIL_LIMIT: 'thumbnailLimit',
    THUMBNAIL_TTL_HOURS: 'thumbnailTtlHours',
    PANEL_TAB_COUNT: 'panelTabCount',
    PANEL_THEME: 'panelTheme',
    PANEL_ACCENT: 'panelAccent',
    UI_LANGUAGE: 'uiLanguage'
  };
  const DEFAULTS = SHARED ? SHARED.DEFAULTS : {
    enabled: true,
    showCloseButton: true,
    specialHostMode: 'popup',
    thumbnailLimit: 12,
    thumbnailTtlHours: 2,
    panelTabCount: 5,
    panelTheme: 'auto',
    panelAccent: 'default',
    uiLanguage: 'auto'
  };
  const PANEL_THEME_VALUES = SHARED ? SHARED.PANEL_THEME_CHOICES : ['auto', 'light', 'dark'];
  const PANEL_ACCENT_VALUES = SHARED ? SHARED.PANEL_ACCENT_CHOICES : ['default', 'violet', 'teal', 'orange', 'pink'];

  const I18N = {
    zh: {
      subtitle: '按 Alt+Q 弹出最近标签切换器，松开 Alt 提交切换。',
      enabledLabel: '启用 Alt+Q 标签切换器',
      showCloseButtonLabel: '显示卡片关闭按钮 (❌)',
      showCloseButtonDesc: '鼠标悬停卡片显现 ❌，左键点击直接关闭标签',
      guideBtnText: '使用指南',
      modeLabel: '特殊页面（chrome://、新标签页等）切换方案',
      popupTitle: '弹窗面板',
      popupDesc: '原页面保持不动，面板在迷你弹窗中打开，Esc 取消后回到原页面',
      borrowTitle: '借用相邻标签',
      borrowDesc: '切到相邻的最近标签，面板显示在那里（与 Lumno 行为一致）',
      thumbnailLabel: '缩略图缓存',
      thumbnailLimitLabel: '缓存数量上限',
      thumbnailTtlLabel: '保留时长',
      panelLabel: '面板外观',
      panelCountLabel: '卡片数量',
      panelThemeLabel: '主题外观',
      themeAuto: '💻 自动',
      themeLight: '☀️ 浅色',
      themeDark: '🌙 深色',
      panelAccentLabel: '强调色',
      accentDefault: '默认蓝',
      accentViolet: '紫色',
      accentTeal: '青色',
      accentOrange: '橙色',
      accentPink: '粉色',
      logsLabel: '运行日志',
      copyLogsBtn: '复制日志',
      clearLogsBtn: '清空日志',
      copyFailedLabel: '复制失败，请重试',
      logsCopiedLabel: '已复制日志到剪贴板',
      logsClearedLabel: '已清空运行日志',
      clearLogsFailedLabel: '清空日志失败，请重试',
      loadLogsFailedLabel: '读取日志失败，请重试',
      noLogsLabel: '暂无日志记录',
      savedLabel: '已保存',
      saveFailedLabel: '保存失败，请重试'
    },
    en: {
      subtitle: 'Press Alt+Q for recent tab switcher; release Alt to commit.',
      enabledLabel: 'Enable Alt+Q tab switcher',
      showCloseButtonLabel: 'Show card close button (❌)',
      showCloseButtonDesc: 'Hover card to reveal ❌; left-click to close tab',
      guideBtnText: 'Guide',
      modeLabel: 'Switcher on special pages (chrome://, new tab, …)',
      popupTitle: 'Popup window',
      popupDesc: 'Original tab stays put; the panel opens in a mini popup, Esc returns to page',
      borrowTitle: 'Borrow neighbor tab',
      borrowDesc: 'Focus nearest recent tab and show the panel there (Lumno-style)',
      thumbnailLabel: 'Thumbnails Cache',
      thumbnailLimitLabel: 'Cache limit',
      thumbnailTtlLabel: 'Keep for',
      panelLabel: 'Panel Appearance',
      panelCountLabel: 'Cards',
      panelThemeLabel: 'Theme',
      themeAuto: '💻 Auto',
      themeLight: '☀️ Light',
      themeDark: '🌙 Dark',
      panelAccentLabel: 'Accent color',
      accentDefault: 'Default blue',
      accentViolet: 'Violet',
      accentTeal: 'Teal',
      accentOrange: 'Orange',
      accentPink: 'Pink',
      logsLabel: 'Runtime Logs',
      copyLogsBtn: 'Copy Logs',
      clearLogsBtn: 'Clear Logs',
      copyFailedLabel: 'Copy failed, please retry',
      logsCopiedLabel: 'Logs copied to clipboard',
      logsClearedLabel: 'Logs cleared',
      clearLogsFailedLabel: 'Could not clear logs, please retry',
      loadLogsFailedLabel: 'Could not load logs, please retry',
      noLogsLabel: 'No logs recorded yet',
      savedLabel: 'Saved',
      saveFailedLabel: 'Save failed, please retry'
    }
  };

  function resolveLocale(uiLanguage) {
    if (uiLanguage === 'zh' || uiLanguage === 'en') {
      return uiLanguage;
    }
    return String(navigator.language || '').toLowerCase().indexOf('zh') === 0 ? 'zh' : 'en';
  }

  let currentLocale = resolveLocale('auto');
  let strings = I18N[currentLocale];

  const guideBtn = document.getElementById('guide-btn');
  const accentSwatches = Array.from(document.querySelectorAll('#accent-swatches .color-swatch'));
  const accentRadios = Array.from(document.querySelectorAll('input[name="panelAccent"]'));

  function renderLocalizedText(uiLanguage) {
    currentLocale = resolveLocale(uiLanguage);
    strings = I18N[currentLocale];
    if (PAGE_A11Y && typeof PAGE_A11Y.applyDocumentLang === 'function') {
      PAGE_A11Y.applyDocumentLang(uiLanguage);
    } else if (document.documentElement) {
      document.documentElement.lang = currentLocale === 'zh' ? 'zh-CN' : 'en';
    }
    document.getElementById('subtitle').textContent = strings.subtitle;
    document.getElementById('enabled-label').textContent = strings.enabledLabel;
    document.getElementById('show-close-button-label').textContent = strings.showCloseButtonLabel;
    document.getElementById('show-close-button-desc').textContent = strings.showCloseButtonDesc;
    document.getElementById('guide-btn-text').textContent = strings.guideBtnText;
    document.getElementById('mode-label').textContent = strings.modeLabel;
    document.getElementById('popup-title').textContent = strings.popupTitle;
    document.getElementById('popup-desc').textContent = strings.popupDesc;
    document.getElementById('borrow-title').textContent = strings.borrowTitle;
    document.getElementById('borrow-desc').textContent = strings.borrowDesc;
    document.getElementById('thumbnail-label').textContent = strings.thumbnailLabel;
    document.getElementById('thumbnail-limit-label').textContent = strings.thumbnailLimitLabel;
    document.getElementById('thumbnail-ttl-label').textContent = strings.thumbnailTtlLabel;
    document.getElementById('panel-label').textContent = strings.panelLabel;
    document.getElementById('panel-count-label').textContent = strings.panelCountLabel;
    document.getElementById('panel-theme-label').textContent = strings.panelThemeLabel;
    document.getElementById('panel-accent-label').textContent = strings.panelAccentLabel;
    document.getElementById('logs-label').textContent = strings.logsLabel;
    document.getElementById('copy-logs-btn').textContent = strings.copyLogsBtn;
    document.getElementById('clear-logs-btn').textContent = strings.clearLogsBtn;
    document.getElementById('theme-btn-auto').textContent = strings.themeAuto;
    document.getElementById('theme-btn-light').textContent = strings.themeLight;
    document.getElementById('theme-btn-dark').textContent = strings.themeDark;
    if (guideBtn) {
      guideBtn.title = strings.guideBtnText;
    }
    const getAccentLabel = (value) => (
      value ? strings['accent' + value.charAt(0).toUpperCase() + value.slice(1)] : ''
    );
    if (PAGE_A11Y && typeof PAGE_A11Y.syncColorSwatchLabels === 'function') {
      PAGE_A11Y.syncColorSwatchLabels({
        swatches: accentSwatches,
        radios: accentRadios,
        getLabel: getAccentLabel
      });
    } else {
      accentSwatches.forEach((swatch) => {
        const label = getAccentLabel(swatch.dataset.value);
        if (label) {
          swatch.title = label;
          if (typeof swatch.querySelector === 'function') {
            const labelText = swatch.querySelector('.swatch-label-text');
            if (labelText) {
              labelText.textContent = label;
            }
          }
        }
        if (typeof swatch.removeAttribute === 'function') {
          swatch.removeAttribute('aria-label');
        }
      });
      accentRadios.forEach((radio) => {
        const label = getAccentLabel(radio.value);
        if (label) {
          radio.setAttribute('aria-label', label);
        }
      });
    }
  }

  renderLocalizedText('auto');

  const versionEl = document.getElementById('version');
  if (chrome && chrome.runtime && typeof chrome.runtime.getManifest === 'function') {
    versionEl.textContent = `QuickSwitcher v${chrome.runtime.getManifest().version}`;
  } else {
    versionEl.textContent = 'QuickSwitcher';
  }

  if (guideBtn) {
    guideBtn.addEventListener('click', () => {
      if (chrome && chrome.tabs && typeof chrome.tabs.create === 'function') {
        chrome.tabs.create({ url: chrome.runtime.getURL('pages/onboarding.html') });
      }
    });
  }

  const checkbox = document.getElementById('enabled');
  const showCloseButtonCheckbox = document.getElementById('showCloseButton');
  const status = document.getElementById('status');
  const radios = Array.from(document.querySelectorAll('input[name="specialHostMode"]'));
  const optionCards = {
    popup: document.getElementById('option-popup'),
    borrow: document.getElementById('option-borrow')
  };
  const thumbnailLimitSelect = document.getElementById('thumbnailLimit');
  const thumbnailTtlSelect = document.getElementById('thumbnailTtlHours');
  const tabCountRadios = Array.from(document.querySelectorAll('input[name="panelTabCount"]'));
  const themeRadios = Array.from(document.querySelectorAll('input[name="panelTheme"]'));
  const tabCountButtons = Array.from(document.querySelectorAll('#panel-tab-count-control .segmented-btn'));
  const themeButtons = Array.from(document.querySelectorAll('#panel-theme-control .segmented-btn'));
  const logsCountBadge = document.getElementById('logs-count-badge');
  const copyLogsBtn = document.getElementById('copy-logs-btn');
  const clearLogsBtn = document.getElementById('clear-logs-btn');

  const statusAnnouncer = PAGE_A11Y && typeof PAGE_A11Y.createStatusAnnouncer === 'function'
    ? PAGE_A11Y.createStatusAnnouncer({ politeEl: status, clearDelayMs: 1600 })
    : null;
  let statusTimer = null;

  function showStatus(text, options) {
    const assertive = Boolean(options && (options.assertive || options.priority === 'assertive'));
    if (statusAnnouncer) {
      if (assertive) {
        statusAnnouncer.announceError(text);
      } else {
        statusAnnouncer.announce(text);
      }
      return;
    }
    if (status && typeof status.setAttribute === 'function') {
      status.setAttribute('role', assertive ? 'alert' : 'status');
      status.setAttribute('aria-live', assertive ? 'assertive' : 'polite');
      status.setAttribute('aria-atomic', 'true');
    }
    status.textContent = text;
    if (statusTimer) {
      clearTimeout(statusTimer);
    }
    statusTimer = setTimeout(() => {
      status.textContent = '';
      if (status && typeof status.setAttribute === 'function') {
        status.setAttribute('role', 'status');
        status.setAttribute('aria-live', 'polite');
      }
      statusTimer = null;
    }, 1600);
  }

  function applyMode(mode) {
    radios.forEach((radio) => {
      radio.checked = radio.value === mode;
    });
    Object.keys(optionCards).forEach((mode2) => {
      if (optionCards[mode2]) {
        optionCards[mode2].dataset.selected = mode2 === mode ? 'true' : 'false';
      }
    });
  }

  function applyTabCountUI(count) {
    const valueStr = String(count);
    tabCountRadios.forEach((radio) => {
      radio.checked = radio.value === valueStr;
    });
    tabCountButtons.forEach((btn) => {
      const isSelected = btn.dataset.value === valueStr;
      btn.dataset.selected = isSelected ? 'true' : 'false';
    });
  }

  function applyThemeUI(theme) {
    const validTheme = PANEL_THEME_VALUES.includes(theme) ? theme : DEFAULTS.panelTheme;
    themeRadios.forEach((radio) => {
      radio.checked = radio.value === validTheme;
    });
    themeButtons.forEach((btn) => {
      const isSelected = btn.dataset.value === validTheme;
      btn.dataset.selected = isSelected ? 'true' : 'false';
    });
  }

  function applyAccentUI(accent) {
    const validAccent = PANEL_ACCENT_VALUES.includes(accent) ? accent : DEFAULTS.panelAccent;
    accentRadios.forEach((radio) => {
      radio.checked = radio.value === validAccent;
    });
    accentSwatches.forEach((swatch) => {
      const isSelected = swatch.dataset.value === validAccent;
      swatch.dataset.selected = isSelected ? 'true' : 'false';
    });
  }

  const storageArea = chrome && chrome.storage && chrome.storage.sync
    ? chrome.storage.sync
    : null;

  if (!storageArea || typeof storageArea.get !== 'function') {
    checkbox.disabled = true;
    showCloseButtonCheckbox.disabled = true;
    radios.forEach((radio) => {
      radio.disabled = true;
    });
    thumbnailLimitSelect.disabled = true;
    thumbnailTtlSelect.disabled = true;
    tabCountRadios.forEach((radio) => { radio.disabled = true; });
    themeRadios.forEach((radio) => { radio.disabled = true; });
    accentRadios.forEach((radio) => { radio.disabled = true; });
    return;
  }

  const savedState = { ...DEFAULTS };

  function normalizeSettingsValues(raw) {
    if (SHARED && typeof SHARED.normalizeSettings === 'function') {
      return SHARED.normalizeSettings(raw);
    }
    const source = raw && typeof raw === 'object' ? raw : {};
    const thumbLimit = Number(source[KEYS.THUMBNAIL_LIMIT]);
    const thumbTtl = Number(source[KEYS.THUMBNAIL_TTL_HOURS]);
    const tabCount = Number(source[KEYS.PANEL_TAB_COUNT]);
    return {
      enabled: source[KEYS.ENABLED] !== false,
      showCloseButton: source[KEYS.SHOW_CLOSE_BUTTON] !== false,
      specialHostMode: source[KEYS.SPECIAL_HOST_MODE] === 'borrow' ? 'borrow' : DEFAULTS.specialHostMode,
      thumbnailLimit: [12, 20, 24, 36].includes(thumbLimit) ? thumbLimit : DEFAULTS.thumbnailLimit,
      thumbnailTtlHours: [2, 6, 12].includes(thumbTtl) ? thumbTtl : DEFAULTS.thumbnailTtlHours,
      panelTabCount: [5, 7, 10].includes(tabCount) ? tabCount : DEFAULTS.panelTabCount,
      panelTheme: PANEL_THEME_VALUES.includes(source[KEYS.PANEL_THEME]) ? source[KEYS.PANEL_THEME] : DEFAULTS.panelTheme,
      panelAccent: PANEL_ACCENT_VALUES.includes(source[KEYS.PANEL_ACCENT]) ? source[KEYS.PANEL_ACCENT] : DEFAULTS.panelAccent,
      uiLanguage: source[KEYS.UI_LANGUAGE] === 'zh' || source[KEYS.UI_LANGUAGE] === 'en' ? source[KEYS.UI_LANGUAGE] : DEFAULTS.uiLanguage
    };
  }

  function applySettingsToUi(state) {
    renderLocalizedText(state.uiLanguage);
    checkbox.checked = state.enabled;
    showCloseButtonCheckbox.checked = state.showCloseButton;
    applyMode(state.specialHostMode);
    thumbnailLimitSelect.value = String(state.thumbnailLimit);
    thumbnailTtlSelect.value = String(state.thumbnailTtlHours);
    applyTabCountUI(String(state.panelTabCount));
    applyThemeUI(state.panelTheme);
    applyAccentUI(state.panelAccent);
  }

  function persistSetting(storageKey, field, nextValue, revertUi) {
    storageArea.set({ [storageKey]: nextValue }, () => {
      if (chrome.runtime && chrome.runtime.lastError) {
        if (typeof revertUi === 'function') {
          revertUi();
        }
        showStatus(strings.saveFailedLabel, { assertive: true });
        return;
      }
      savedState[field] = nextValue;
      showStatus(strings.savedLabel);
    });
  }

  storageArea.get(Object.values(KEYS), (result) => {
    if (chrome.runtime && chrome.runtime.lastError) {
      Object.assign(savedState, DEFAULTS);
      applySettingsToUi(savedState);
      return;
    }
    Object.assign(savedState, normalizeSettingsValues(result));
    applySettingsToUi(savedState);
  });

  checkbox.addEventListener('change', () => {
    persistSetting(KEYS.ENABLED, 'enabled', checkbox.checked, () => {
      checkbox.checked = savedState.enabled;
    });
  });

  showCloseButtonCheckbox.addEventListener('change', () => {
    persistSetting(KEYS.SHOW_CLOSE_BUTTON, 'showCloseButton', showCloseButtonCheckbox.checked, () => {
      showCloseButtonCheckbox.checked = savedState.showCloseButton;
    });
  });

  radios.forEach((radio) => {
    radio.addEventListener('change', () => {
      if (!radio.checked) {
        return;
      }
      applyMode(radio.value);
      persistSetting(KEYS.SPECIAL_HOST_MODE, 'specialHostMode', radio.value, () => {
        applyMode(savedState.specialHostMode);
      });
    });
  });

  tabCountRadios.forEach((radio) => {
    radio.addEventListener('change', () => {
      if (!radio.checked) {
        return;
      }
      const val = Number(radio.value);
      applyTabCountUI(val);
      persistSetting(KEYS.PANEL_TAB_COUNT, 'panelTabCount', val, () => {
        applyTabCountUI(savedState.panelTabCount);
      });
    });
  });

  themeRadios.forEach((radio) => {
    radio.addEventListener('change', () => {
      if (!radio.checked) {
        return;
      }
      const val = radio.value;
      applyThemeUI(val);
      persistSetting(KEYS.PANEL_THEME, 'panelTheme', val, () => {
        applyThemeUI(savedState.panelTheme);
      });
    });
  });

  accentRadios.forEach((radio) => {
    radio.addEventListener('change', () => {
      if (!radio.checked) {
        return;
      }
      const val = radio.value;
      applyAccentUI(val);
      persistSetting(KEYS.PANEL_ACCENT, 'panelAccent', val, () => {
        applyAccentUI(savedState.panelAccent);
      });
    });
  });

  [
    [thumbnailLimitSelect, KEYS.THUMBNAIL_LIMIT, 'thumbnailLimit'],
    [thumbnailTtlSelect, KEYS.THUMBNAIL_TTL_HOURS, 'thumbnailTtlHours']
  ].forEach(([select, storageKey, field]) => {
    select.addEventListener('change', () => {
      persistSetting(storageKey, field, Number(select.value), () => {
        select.value = String(savedState[field]);
      });
    });
  });

  if (chrome.storage && chrome.storage.onChanged) {
    chrome.storage.onChanged.addListener((changes, areaName) => {
      if (areaName !== 'sync' || !changes) {
        return;
      }
      const nextRaw = {};
      Object.values(KEYS).forEach((key) => {
        if (changes[key]) {
          nextRaw[key] = changes[key].newValue;
        }
      });
      const normalized = normalizeSettingsValues(nextRaw);
      if (changes[KEYS.UI_LANGUAGE]) {
        savedState.uiLanguage = normalized.uiLanguage;
        renderLocalizedText(savedState.uiLanguage);
      }
      if (changes[KEYS.ENABLED]) {
        savedState.enabled = normalized.enabled;
        checkbox.checked = savedState.enabled;
      }
      if (changes[KEYS.SHOW_CLOSE_BUTTON]) {
        savedState.showCloseButton = normalized.showCloseButton;
        showCloseButtonCheckbox.checked = savedState.showCloseButton;
      }
      if (changes[KEYS.SPECIAL_HOST_MODE]) {
        savedState.specialHostMode = normalized.specialHostMode;
        applyMode(savedState.specialHostMode);
      }
      if (changes[KEYS.THUMBNAIL_LIMIT]) {
        savedState.thumbnailLimit = normalized.thumbnailLimit;
        thumbnailLimitSelect.value = String(savedState.thumbnailLimit);
      }
      if (changes[KEYS.THUMBNAIL_TTL_HOURS]) {
        savedState.thumbnailTtlHours = normalized.thumbnailTtlHours;
        thumbnailTtlSelect.value = String(savedState.thumbnailTtlHours);
      }
      if (changes[KEYS.PANEL_TAB_COUNT]) {
        savedState.panelTabCount = normalized.panelTabCount;
        applyTabCountUI(savedState.panelTabCount);
      }
      if (changes[KEYS.PANEL_THEME]) {
        savedState.panelTheme = normalized.panelTheme;
        applyThemeUI(savedState.panelTheme);
      }
      if (changes[KEYS.PANEL_ACCENT]) {
        savedState.panelAccent = normalized.panelAccent;
        applyAccentUI(savedState.panelAccent);
      }
    });
  }

  function refreshLogsBadge() {
    if (!chrome || !chrome.runtime || typeof chrome.runtime.sendMessage !== 'function') {
      return;
    }
    chrome.runtime.sendMessage({ action: 'getDebugLogs' }, (response) => {
      if (chrome.runtime.lastError || !response || response.ok !== true) {
        showStatus(strings.loadLogsFailedLabel, { assertive: true });
        return;
      }
      const logs = response && Array.isArray(response.logs) ? response.logs : [];
      const count = logs.length;
      if (logsCountBadge) {
        logsCountBadge.textContent = `(${count})`;
      }
      if (clearLogsBtn) {
        clearLogsBtn.disabled = count === 0;
      }
    });
  }

  if (copyLogsBtn) {
    copyLogsBtn.addEventListener('click', () => {
      if (!chrome || !chrome.runtime || typeof chrome.runtime.sendMessage !== 'function') {
        return;
      }
      chrome.runtime.sendMessage({ action: 'getDebugLogs' }, (response) => {
        if (chrome.runtime.lastError || !response || response.ok !== true) {
          showStatus(strings.loadLogsFailedLabel, { assertive: true });
          return;
        }
        const logs = response && Array.isArray(response.logs) ? response.logs : [];
        if (!logs.length) {
          showStatus(strings.noLogsLabel);
          return;
        }
        Promise.resolve().then(() => QuickSwitchDebugLogs.copyLogsToClipboard(logs, navigator.clipboard)).then(() => {
          showStatus(`${strings.logsCopiedLabel} (${logs.length})`);
        }).catch(() => showStatus(strings.copyFailedLabel, { assertive: true }));
      });
    });
  }

  if (clearLogsBtn) {
    clearLogsBtn.addEventListener('click', () => {
      if (!chrome || !chrome.runtime || typeof chrome.runtime.sendMessage !== 'function') {
        return;
      }
      try {
        chrome.runtime.sendMessage({ action: 'clearDebugLogs' }, response => {
          if (chrome.runtime.lastError || !response || response.ok !== true) {
            showStatus(strings.clearLogsFailedLabel, { assertive: true });
            return;
          }
          showStatus(strings.logsClearedLabel);
          refreshLogsBadge();
        });
      } catch (error) {
        showStatus(strings.clearLogsFailedLabel, { assertive: true });
      }
    });
  }

  refreshLogsBadge();
})();
