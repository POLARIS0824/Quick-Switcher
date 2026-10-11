(function() {
  'use strict';

  const ENABLED_STORAGE_KEY = 'enabled';
  const SHOW_CLOSE_BUTTON_STORAGE_KEY = 'showCloseButton';
  const SPECIAL_HOST_MODE_STORAGE_KEY = 'specialHostMode';
  const THUMBNAIL_LIMIT_STORAGE_KEY = 'thumbnailLimit';
  const THUMBNAIL_TTL_HOURS_STORAGE_KEY = 'thumbnailTtlHours';
  const PANEL_TAB_COUNT_STORAGE_KEY = 'panelTabCount';
  const PANEL_THEME_STORAGE_KEY = 'panelTheme';
  const PANEL_ACCENT_STORAGE_KEY = 'panelAccent';
  const PANEL_THEME_VALUES = ['auto', 'light', 'dark'];
  const PANEL_ACCENT_VALUES = ['default', 'violet', 'teal', 'orange', 'pink'];
  const DEFAULT_PANEL_THEME = 'auto';
  const DEFAULT_PANEL_ACCENT = 'default';
  const DEFAULT_SPECIAL_HOST_MODE = 'popup';
  const DEFAULT_THUMBNAIL_LIMIT = '12';
  const DEFAULT_THUMBNAIL_TTL_HOURS = '2';
  const DEFAULT_PANEL_TAB_COUNT = '5';
  const DEFAULT_SHOW_CLOSE_BUTTON = true;

  const isZh = String(navigator.language || '').toLowerCase().indexOf('zh') === 0;
  const strings = isZh ? {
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
  } : {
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
  };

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

  const versionEl = document.getElementById('version');
  if (chrome && chrome.runtime && typeof chrome.runtime.getManifest === 'function') {
    versionEl.textContent = `QuickSwitcher v${chrome.runtime.getManifest().version}`;
  } else {
    versionEl.textContent = 'QuickSwitcher';
  }

  const guideBtn = document.getElementById('guide-btn');
  if (guideBtn) {
    guideBtn.title = strings.guideBtnText;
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
  const panelTabCountSelect = document.getElementById('panelTabCount');
  const panelThemeSelect = document.getElementById('panelTheme');
  const panelAccentSelect = document.getElementById('panelAccent');
  const tabCountButtons = Array.from(document.querySelectorAll('#panel-tab-count-control .segmented-btn'));
  const themeButtons = Array.from(document.querySelectorAll('#panel-theme-control .segmented-btn'));
  const accentSwatches = Array.from(document.querySelectorAll('#accent-swatches .color-swatch'));
  accentSwatches.forEach(swatch => {
    const value = swatch.dataset.value;
    const label = strings['accent' + value.charAt(0).toUpperCase() + value.slice(1)];
    swatch.title = label;
    swatch.setAttribute('aria-label', label);
  });
  const logsCountBadge = document.getElementById('logs-count-badge');
  const copyLogsBtn = document.getElementById('copy-logs-btn');
  const clearLogsBtn = document.getElementById('clear-logs-btn');

  let statusTimer = null;

  function showStatus(text) {
    status.textContent = text;
    if (statusTimer) {
      clearTimeout(statusTimer);
    }
    statusTimer = setTimeout(() => {
      status.textContent = '';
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
    panelTabCountSelect.value = valueStr;
    tabCountButtons.forEach((btn) => {
      const isSelected = btn.dataset.value === valueStr;
      btn.dataset.selected = isSelected ? 'true' : 'false';
      btn.setAttribute('aria-checked', isSelected ? 'true' : 'false');
    });
  }

  function applyThemeUI(theme) {
    const validTheme = PANEL_THEME_VALUES.includes(theme) ? theme : DEFAULT_PANEL_THEME;
    panelThemeSelect.value = validTheme;
    themeButtons.forEach((btn) => {
      const isSelected = btn.dataset.value === validTheme;
      btn.dataset.selected = isSelected ? 'true' : 'false';
      btn.setAttribute('aria-checked', isSelected ? 'true' : 'false');
    });
  }

  function applyAccentUI(accent) {
    const validAccent = PANEL_ACCENT_VALUES.includes(accent) ? accent : DEFAULT_PANEL_ACCENT;
    panelAccentSelect.value = validAccent;
    accentSwatches.forEach((swatch) => {
      const isSelected = swatch.dataset.value === validAccent;
      swatch.dataset.selected = isSelected ? 'true' : 'false';
      swatch.setAttribute('aria-checked', isSelected ? 'true' : 'false');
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
    panelTabCountSelect.disabled = true;
    panelThemeSelect.disabled = true;
    panelAccentSelect.disabled = true;
    tabCountButtons.forEach((btn) => { btn.disabled = true; });
    themeButtons.forEach((btn) => { btn.disabled = true; });
    accentSwatches.forEach((btn) => { btn.disabled = true; });
    return;
  }

  storageArea.get([
    ENABLED_STORAGE_KEY,
    SHOW_CLOSE_BUTTON_STORAGE_KEY,
    SPECIAL_HOST_MODE_STORAGE_KEY,
    THUMBNAIL_LIMIT_STORAGE_KEY,
    THUMBNAIL_TTL_HOURS_STORAGE_KEY,
    PANEL_TAB_COUNT_STORAGE_KEY,
    PANEL_THEME_STORAGE_KEY,
    PANEL_ACCENT_STORAGE_KEY
  ], (result) => {
    if (chrome.runtime && chrome.runtime.lastError) {
      checkbox.checked = true;
      showCloseButtonCheckbox.checked = DEFAULT_SHOW_CLOSE_BUTTON;
      applyMode(DEFAULT_SPECIAL_HOST_MODE);
      thumbnailLimitSelect.value = DEFAULT_THUMBNAIL_LIMIT;
      thumbnailTtlSelect.value = DEFAULT_THUMBNAIL_TTL_HOURS;
      applyTabCountUI(DEFAULT_PANEL_TAB_COUNT);
      applyThemeUI(DEFAULT_PANEL_THEME);
      applyAccentUI(DEFAULT_PANEL_ACCENT);
      return;
    }
    checkbox.checked = !result || result[ENABLED_STORAGE_KEY] !== false;
    showCloseButtonCheckbox.checked = !result || result[SHOW_CLOSE_BUTTON_STORAGE_KEY] !== false;
    applyMode(result && result[SPECIAL_HOST_MODE_STORAGE_KEY] === 'borrow'
      ? 'borrow'
      : DEFAULT_SPECIAL_HOST_MODE);
    thumbnailLimitSelect.value = String(Number(result && result[THUMBNAIL_LIMIT_STORAGE_KEY]) || DEFAULT_THUMBNAIL_LIMIT);
    thumbnailTtlSelect.value = String(Number(result && result[THUMBNAIL_TTL_HOURS_STORAGE_KEY]) || DEFAULT_THUMBNAIL_TTL_HOURS);
    applyTabCountUI(String(Number(result && result[PANEL_TAB_COUNT_STORAGE_KEY]) || DEFAULT_PANEL_TAB_COUNT));
    applyThemeUI(result && result[PANEL_THEME_STORAGE_KEY]);
    applyAccentUI(result && result[PANEL_ACCENT_STORAGE_KEY]);
  });

  checkbox.addEventListener('change', () => {
    storageArea.set({ [ENABLED_STORAGE_KEY]: checkbox.checked }, () => {
      if (chrome.runtime && chrome.runtime.lastError) {
        showStatus(strings.saveFailedLabel);
        return;
      }
      showStatus(strings.savedLabel);
    });
  });

  showCloseButtonCheckbox.addEventListener('change', () => {
    storageArea.set({ [SHOW_CLOSE_BUTTON_STORAGE_KEY]: showCloseButtonCheckbox.checked }, () => {
      if (chrome.runtime && chrome.runtime.lastError) {
        showStatus(strings.saveFailedLabel);
        return;
      }
      showStatus(strings.savedLabel);
    });
  });

  radios.forEach((radio) => {
    radio.addEventListener('change', () => {
      if (!radio.checked) {
        return;
      }
      storageArea.set({ [SPECIAL_HOST_MODE_STORAGE_KEY]: radio.value }, () => {
        if (chrome.runtime && chrome.runtime.lastError) {
          showStatus(strings.saveFailedLabel);
          return;
        }
        applyMode(radio.value);
        showStatus(strings.savedLabel);
      });
    });
  });

  tabCountButtons.forEach((btn) => {
    btn.addEventListener('click', () => {
      const val = Number(btn.dataset.value);
      storageArea.set({ [PANEL_TAB_COUNT_STORAGE_KEY]: val }, () => {
        if (chrome.runtime && chrome.runtime.lastError) {
          showStatus(strings.saveFailedLabel);
          return;
        }
        applyTabCountUI(val);
        showStatus(strings.savedLabel);
      });
    });
  });

  themeButtons.forEach((btn) => {
    btn.addEventListener('click', () => {
      const val = btn.dataset.value;
      storageArea.set({ [PANEL_THEME_STORAGE_KEY]: val }, () => {
        if (chrome.runtime && chrome.runtime.lastError) {
          showStatus(strings.saveFailedLabel);
          return;
        }
        applyThemeUI(val);
        showStatus(strings.savedLabel);
      });
    });
  });

  accentSwatches.forEach((swatch) => {
    swatch.addEventListener('click', () => {
      const val = swatch.dataset.value;
      storageArea.set({ [PANEL_ACCENT_STORAGE_KEY]: val }, () => {
        if (chrome.runtime && chrome.runtime.lastError) {
          showStatus(strings.saveFailedLabel);
          return;
        }
        applyAccentUI(val);
        showStatus(strings.savedLabel);
      });
    });
  });

  [
    [thumbnailLimitSelect, THUMBNAIL_LIMIT_STORAGE_KEY],
    [thumbnailTtlSelect, THUMBNAIL_TTL_HOURS_STORAGE_KEY]
  ].forEach(([select, storageKey]) => {
    select.addEventListener('change', () => {
      storageArea.set({ [storageKey]: Number(select.value) }, () => {
        if (chrome.runtime && chrome.runtime.lastError) {
          showStatus(strings.saveFailedLabel);
          return;
        }
        showStatus(strings.savedLabel);
      });
    });
  });

  if (chrome.storage && chrome.storage.onChanged) {
    chrome.storage.onChanged.addListener((changes, areaName) => {
      if (areaName !== 'sync' || !changes) {
        return;
      }
      if (changes[ENABLED_STORAGE_KEY]) {
        checkbox.checked = changes[ENABLED_STORAGE_KEY].newValue !== false;
      }
      if (changes[SHOW_CLOSE_BUTTON_STORAGE_KEY]) {
        showCloseButtonCheckbox.checked = changes[SHOW_CLOSE_BUTTON_STORAGE_KEY].newValue !== false;
      }
      if (changes[SPECIAL_HOST_MODE_STORAGE_KEY]) {
        applyMode(changes[SPECIAL_HOST_MODE_STORAGE_KEY].newValue === 'borrow'
          ? 'borrow'
          : DEFAULT_SPECIAL_HOST_MODE);
      }
      if (changes[THUMBNAIL_LIMIT_STORAGE_KEY]) {
        thumbnailLimitSelect.value = String(Number(changes[THUMBNAIL_LIMIT_STORAGE_KEY].newValue) || DEFAULT_THUMBNAIL_LIMIT);
      }
      if (changes[THUMBNAIL_TTL_HOURS_STORAGE_KEY]) {
        thumbnailTtlSelect.value = String(Number(changes[THUMBNAIL_TTL_HOURS_STORAGE_KEY].newValue) || DEFAULT_THUMBNAIL_TTL_HOURS);
      }
      if (changes[PANEL_TAB_COUNT_STORAGE_KEY]) {
        applyTabCountUI(changes[PANEL_TAB_COUNT_STORAGE_KEY].newValue);
      }
      if (changes[PANEL_THEME_STORAGE_KEY]) {
        applyThemeUI(changes[PANEL_THEME_STORAGE_KEY].newValue);
      }
      if (changes[PANEL_ACCENT_STORAGE_KEY]) {
        applyAccentUI(changes[PANEL_ACCENT_STORAGE_KEY].newValue);
      }
    });
  }

  function refreshLogsBadge() {
    if (!chrome || !chrome.runtime || typeof chrome.runtime.sendMessage !== 'function') {
      return;
    }
    chrome.runtime.sendMessage({ action: 'getDebugLogs' }, (response) => {
      if (chrome.runtime.lastError || !response || response.ok !== true) {
        showStatus(strings.loadLogsFailedLabel);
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
          showStatus(strings.loadLogsFailedLabel);
          return;
        }
        const logs = response && Array.isArray(response.logs) ? response.logs : [];
        if (!logs.length) {
          showStatus(strings.noLogsLabel);
          return;
        }
        Promise.resolve().then(() => QuickSwitchDebugLogs.copyLogsToClipboard(logs, navigator.clipboard)).then(() => {
          showStatus(`${strings.logsCopiedLabel} (${logs.length})`);
        }).catch(() => showStatus(strings.copyFailedLabel));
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
            showStatus(strings.clearLogsFailedLabel);
            return;
          }
          showStatus(strings.logsClearedLabel);
          refreshLogsBadge();
        });
      } catch (error) {
        showStatus(strings.clearLogsFailedLabel);
      }
    });
  }

  refreshLogsBadge();
})();
