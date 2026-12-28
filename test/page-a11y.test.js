'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const SETTINGS = require('../shared/settings.js');
const PAGE_A11Y = require('../shared/page-a11y.js');

function createMockElement(initial = {}) {
  const classes = new Set(initial.classes || []);
  const attrs = Object.assign({}, initial.attrs || {});
  const listeners = new Map();
  return {
    textContent: initial.textContent || '',
    value: initial.value || '',
    checked: Boolean(initial.checked),
    disabled: Boolean(initial.disabled),
    title: initial.title || '',
    dataset: Object.assign({}, initial.dataset || {}),
    listeners,
    attrs,
    classList: {
      toggle(name, force) {
        if (force === undefined) {
          if (classes.has(name)) {
            classes.delete(name);
            return false;
          }
          classes.add(name);
          return true;
        }
        if (force) {
          classes.add(name);
          return true;
        }
        classes.delete(name);
        return false;
      },
      contains(name) {
        return classes.has(name);
      }
    },
    setAttribute(name, value) {
      attrs[name] = String(value);
      this[name] = String(value);
    },
    getAttribute(name) {
      return Object.prototype.hasOwnProperty.call(attrs, name) ? attrs[name] : null;
    },
    removeAttribute(name) {
      delete attrs[name];
      delete this[name];
    },
    querySelector(selector) {
      if (initial.childrenBySelector && Object.prototype.hasOwnProperty.call(initial.childrenBySelector, selector)) {
        return initial.childrenBySelector[selector];
      }
      return null;
    },
    addEventListener(type, fn) {
      listeners.set(type, fn);
    }
  };
}

test('page-a11y resolves and applies document lang from uiLanguage and navigatorLanguage', () => {
  assert.equal(PAGE_A11Y.resolveDocumentLang('zh', 'en-US'), 'zh-CN');
  assert.equal(PAGE_A11Y.resolveDocumentLang('en', 'zh-CN'), 'en');
  assert.equal(PAGE_A11Y.resolveDocumentLang('auto', 'zh-TW'), 'zh-CN');
  assert.equal(PAGE_A11Y.resolveDocumentLang('auto', 'en-GB'), 'en');

  const doc = { documentElement: { lang: 'zh-CN' } };
  assert.equal(PAGE_A11Y.applyDocumentLang('auto', { document: doc, navigatorLanguage: 'en-US' }), 'en');
  assert.equal(doc.documentElement.lang, 'en');
  assert.equal(PAGE_A11Y.applyDocumentLang('zh', { document: doc, navigatorLanguage: 'en-US' }), 'zh-CN');
  assert.equal(doc.documentElement.lang, 'zh-CN');
});

test('page-a11y syncDocumentLang reads chrome.storage.sync and listens for uiLanguage changes', () => {
  const doc = { documentElement: { lang: 'zh-CN' } };
  let changeListener = null;
  let removedListener = null;
  const chromeApi = {
    runtime: { lastError: null },
    storage: {
      sync: {
        get: (keys, cb) => {
          assert.deepEqual(keys, ['uiLanguage']);
          cb({ uiLanguage: 'en' });
        }
      },
      onChanged: {
        addListener: (fn) => { changeListener = fn; },
        removeListener: (fn) => { removedListener = fn; }
      }
    }
  };

  const handle = PAGE_A11Y.syncDocumentLang({
    document: doc,
    navigatorLanguage: 'zh-CN',
    chromeApi
  });
  assert.equal(doc.documentElement.lang, 'en');
  assert.equal(typeof changeListener, 'function');

  // Non-sync area changes are ignored.
  changeListener({ uiLanguage: { newValue: 'zh' } }, 'local');
  assert.equal(doc.documentElement.lang, 'en');

  // Sync area change updates documentElement.lang.
  changeListener({ uiLanguage: { newValue: 'zh' } }, 'sync');
  assert.equal(doc.documentElement.lang, 'zh-CN');

  handle.disconnect();
  assert.equal(removedListener, changeListener);
});

test('page-a11y syncToggleGroup keeps .active class and aria-pressed in sync', () => {
  const btnZh = createMockElement();
  const btnEn = createMockElement();

  PAGE_A11Y.syncToggleGroup({ zh: btnZh, en: btnEn }, 'zh');
  assert.equal(btnZh.classList.contains('active'), true);
  assert.equal(btnZh.getAttribute('aria-pressed'), 'true');
  assert.equal(btnEn.classList.contains('active'), false);
  assert.equal(btnEn.getAttribute('aria-pressed'), 'false');

  PAGE_A11Y.syncToggleGroup({ zh: btnZh, en: btnEn }, 'en');
  assert.equal(btnZh.classList.contains('active'), false);
  assert.equal(btnZh.getAttribute('aria-pressed'), 'false');
  assert.equal(btnEn.classList.contains('active'), true);
  assert.equal(btnEn.getAttribute('aria-pressed'), 'true');
});

test('page-a11y applyElementLang sets BCP 47 lang on arbitrary elements', () => {
  const panelEl = createMockElement();
  assert.equal(PAGE_A11Y.applyElementLang(panelEl, 'zh', { navigatorLanguage: 'en-US' }), 'zh-CN');
  assert.equal(panelEl.getAttribute('lang'), 'zh-CN');

  assert.equal(PAGE_A11Y.applyElementLang(panelEl, 'en', { navigatorLanguage: 'zh-CN' }), 'en');
  assert.equal(panelEl.getAttribute('lang'), 'en');

  assert.equal(PAGE_A11Y.applyElementLang(panelEl, 'zh-CN', { navigatorLanguage: 'en-US' }), 'zh-CN');
  assert.equal(panelEl.getAttribute('lang'), 'zh-CN');

  assert.equal(PAGE_A11Y.applyElementLang(panelEl, 'auto', { navigatorLanguage: 'en-GB' }), 'en');
  assert.equal(panelEl.getAttribute('lang'), 'en');

  const plainTarget = { lang: '' };
  assert.equal(PAGE_A11Y.applyElementLang(plainTarget, 'zh'), 'zh-CN');
  assert.equal(plainTarget.lang, 'zh-CN');
});

test('page-a11y syncLanguageSwitchGroup syncs aria-pressed, .active, per-button lang, and group aria-label', () => {
  const groupEl = createMockElement();
  const btnZh = createMockElement();
  const btnEn = createMockElement();

  const zhResult = PAGE_A11Y.syncLanguageSwitchGroup({
    groupEl,
    buttonsByLang: { zh: btnZh, en: btnEn },
    activeLang: 'zh',
    groupLabel: '语言切换'
  });
  assert.equal(zhResult.activeLocale, 'zh');
  assert.equal(zhResult.lang, 'zh-CN');
  assert.equal(groupEl.getAttribute('aria-label'), '语言切换');
  assert.equal(btnZh.getAttribute('lang'), 'zh-CN');
  assert.equal(btnEn.getAttribute('lang'), 'en');
  assert.equal(btnZh.classList.contains('active'), true);
  assert.equal(btnZh.getAttribute('aria-pressed'), 'true');
  assert.equal(btnEn.classList.contains('active'), false);
  assert.equal(btnEn.getAttribute('aria-pressed'), 'false');

  const enResult = PAGE_A11Y.syncLanguageSwitchGroup({
    groupEl,
    buttonsByLang: { zh: btnZh, en: btnEn },
    activeLang: 'en'
  });
  assert.equal(enResult.activeLocale, 'en');
  assert.equal(enResult.lang, 'en');
  assert.equal(groupEl.getAttribute('aria-label'), 'Language Selector');
  assert.equal(btnZh.getAttribute('lang'), 'zh-CN');
  assert.equal(btnEn.getAttribute('lang'), 'en');
  assert.equal(btnZh.classList.contains('active'), false);
  assert.equal(btnZh.getAttribute('aria-pressed'), 'false');
  assert.equal(btnEn.classList.contains('active'), true);
  assert.equal(btnEn.getAttribute('aria-pressed'), 'true');
});

test('page-a11y syncColorSwatchLabels updates swatch text and title, strips aria-label from label, and labels radios', () => {
  const labelTextDefault = createMockElement({ textContent: '默认蓝' });
  const swatchDefault = createMockElement({
    dataset: { value: 'default' },
    attrs: { 'aria-label': 'Stale label' },
    childrenBySelector: { '.swatch-label-text': labelTextDefault }
  });
  const radioDefault = createMockElement({ value: 'default' });

  PAGE_A11Y.syncColorSwatchLabels({
    swatches: [swatchDefault],
    radios: [radioDefault],
    labels: { default: 'Default blue' }
  });

  assert.equal(swatchDefault.title, 'Default blue');
  assert.equal(labelTextDefault.textContent, 'Default blue');
  assert.equal(swatchDefault.getAttribute('aria-label'), null, '<label class="color-swatch"> must not carry aria-label');
  assert.equal(radioDefault.getAttribute('aria-label'), 'Default blue');
});

test('page-a11y createStatusAnnouncer handles polite/assertive roles, timer cancellation, and repeated messages', () => {
  const politeEl = createMockElement();
  let nextTimerId = 1;
  const timers = new Map();
  let nextFrameId = 1;
  const frames = new Map();

  const announcer = PAGE_A11Y.createStatusAnnouncer({
    politeEl,
    clearDelayMs: 1600,
    setTimeout: (fn, delay) => {
      const id = nextTimerId++;
      timers.set(id, { fn, delay });
      return id;
    },
    clearTimeout: (id) => {
      timers.delete(id);
    },
    requestAnimationFrame: (fn) => {
      const id = nextFrameId++;
      frames.set(id, fn);
      return id;
    },
    cancelAnimationFrame: (id) => {
      frames.delete(id);
    }
  });

  assert.equal(politeEl.getAttribute('role'), 'status');
  assert.equal(politeEl.getAttribute('aria-live'), 'polite');
  assert.equal(politeEl.getAttribute('aria-atomic'), 'true');

  // First polite announcement appears immediately.
  announcer.announce('Saved');
  assert.equal(politeEl.textContent, 'Saved');
  assert.equal(politeEl.getAttribute('role'), 'status');
  assert.equal(politeEl.getAttribute('aria-live'), 'polite');
  assert.equal(timers.size, 1);
  const firstTimerId = Array.from(timers.keys())[0];
  assert.equal(timers.get(firstTimerId).delay, 1600);

  // Repeated identical message clears first and re-inserts on next animation frame.
  announcer.announce('Saved');
  assert.equal(timers.has(firstTimerId), false, 'previous clear timer must be cancelled');
  assert.equal(politeEl.textContent, '', 'identical message clears first so screen readers re-announce');
  assert.equal(frames.size, 1);
  const [frameCb] = Array.from(frames.values());
  frames.clear();
  frameCb();
  assert.equal(politeEl.textContent, 'Saved');

  // Assertive error switches to role="alert" and aria-live="assertive".
  announcer.announceError('Save failed, please retry');
  assert.equal(politeEl.getAttribute('role'), 'alert');
  assert.equal(politeEl.getAttribute('aria-live'), 'assertive');
  assert.equal(politeEl.textContent, 'Save failed, please retry');

  // Firing clear timer resets text and restores polite role.
  const [lastTimer] = Array.from(timers.values());
  timers.clear();
  lastTimer.fn();
  assert.equal(politeEl.textContent, '');
  assert.equal(politeEl.getAttribute('role'), 'status');
  assert.equal(politeEl.getAttribute('aria-live'), 'polite');
});

test('popup.js wires native radio change listeners with rollback and assertive error announcements', () => {
  const elements = new Map();
  function getEl(id) {
    if (!elements.has(id)) {
      elements.set(id, createMockElement());
    }
    return elements.get(id);
  }

  const tabCountRadios = ['5', '7', '10'].map((v) => createMockElement({ value: v }));
  const themeRadios = ['auto', 'light', 'dark'].map((v) => createMockElement({ value: v }));
  const accentRadios = ['default', 'violet', 'teal', 'orange', 'pink'].map((v) => createMockElement({ value: v }));
  const modeRadios = ['popup', 'borrow'].map((v) => createMockElement({ value: v }));
  const accentSwatchTexts = new Map();
  const accentSwatches = ['default', 'violet', 'teal', 'orange', 'pink'].map((v) => {
    const labelText = createMockElement();
    accentSwatchTexts.set(v, labelText);
    return createMockElement({
      dataset: { value: v },
      attrs: { 'aria-label': 'stale' },
      childrenBySelector: { '.swatch-label-text': labelText }
    });
  });

  let failNextSet = false;
  const setCalls = [];
  const chrome = {
    runtime: {
      lastError: null,
      getManifest: () => require('../manifest.json'),
      sendMessage: (_req, cb) => cb({ ok: true, logs: [] })
    },
    storage: {
      sync: {
        get: (_keys, cb) => cb({ panelTabCount: 5, panelTheme: 'auto', panelAccent: 'default', specialHostMode: 'popup' }),
        set: (payload, cb) => {
          setCalls.push(payload);
          if (failNextSet) {
            chrome.runtime.lastError = { message: 'quota' };
          }
          cb();
          chrome.runtime.lastError = null;
        }
      }
    }
  };

  const doc = {
    documentElement: { lang: 'zh-CN' },
    getElementById: getEl,
    querySelectorAll: (sel) => {
      if (sel.includes('panelTabCount')) return tabCountRadios;
      if (sel.includes('panelTheme')) return themeRadios;
      if (sel.includes('panelAccent')) return accentRadios;
      if (sel.includes('specialHostMode')) return modeRadios;
      if (sel.includes('color-swatch')) return accentSwatches;
      return [];
    }
  };

  const ctx = vm.createContext({
    navigator: { language: 'en-US' },
    URL,
    console,
    setTimeout: () => 1,
    clearTimeout() {},
    document: doc,
    chrome
  });
  ctx.globalThis = ctx;
  for (const file of ['shared/settings.js', 'shared/page-a11y.js', 'background/debug-logs.js', 'pages/popup.js']) {
    vm.runInContext(fs.readFileSync(path.join(ROOT, file), 'utf8'), ctx);
  }

  assert.equal(doc.documentElement.lang, 'en');
  assert.equal(tabCountRadios[0].checked, true);
  assert.equal(themeRadios[0].checked, true);
  assert.equal(accentRadios[0].checked, true);

  // Color swatch labels update .swatch-label-text and title, strip aria-label from <label>, and label radios.
  assert.equal(accentSwatches[0].title, 'Default blue');
  assert.equal(accentSwatchTexts.get('default').textContent, 'Default blue');
  accentSwatches.forEach((swatch) => {
    assert.equal(swatch.getAttribute('aria-label'), null, 'popup.js must not leave aria-label on <label class="color-swatch">');
  });
  assert.equal(accentRadios[0].getAttribute('aria-label'), 'Default blue');
  assert.equal(accentRadios[1].getAttribute('aria-label'), 'Violet');

  // Successful radio change persists and announces politely.
  tabCountRadios[0].checked = false;
  tabCountRadios[1].checked = true;
  tabCountRadios[1].listeners.get('change')();
  assert.deepEqual({ ...setCalls[0] }, { panelTabCount: 7 });
  assert.equal(getEl('status').textContent, 'Saved');
  assert.equal(getEl('status').getAttribute('role'), 'status');
  assert.equal(getEl('status').getAttribute('aria-live'), 'polite');

  // Failed radio change rolls back to savedState and announces assertively.
  failNextSet = true;
  accentRadios[0].checked = false;
  accentRadios[2].checked = true;
  accentRadios[2].listeners.get('change')();
  assert.equal(accentRadios[0].checked, true, 'accent radio must revert on lastError');
  assert.equal(accentRadios[2].checked, false);
  assert.equal(getEl('status').textContent, 'Save failed, please retry');
  assert.equal(getEl('status').getAttribute('role'), 'alert');
  assert.equal(getEl('status').getAttribute('aria-live'), 'assertive');
});

test('onboarding.js syncs aria-pressed and announces fallbackCopy via polite live region', async () => {
  const elements = new Map();
  function getEl(id) {
    if (!elements.has(id)) {
      elements.set(id, createMockElement());
    }
    return elements.get(id);
  }

  const doc = {
    documentElement: { lang: 'zh-CN' },
    title: '',
    getElementById: getEl
  };

  let copiedText = '';
  const ctx = vm.createContext({
    navigator: {
      language: 'en-US',
      clipboard: {
        writeText: (text) => {
          copiedText = text;
          return Promise.resolve();
        }
      }
    },
    localStorage: {
      getItem: () => null,
      setItem() {}
    },
    console,
    setTimeout: () => 1,
    clearTimeout() {},
    document: doc,
    chrome: {
      runtime: { getManifest: () => require('../manifest.json'), lastError: null },
      storage: { sync: { get: (_k, cb) => cb({}), set: (_v, cb) => cb && cb() } }
    }
  });
  ctx.globalThis = ctx;
  for (const file of ['shared/settings.js', 'shared/page-a11y.js', 'pages/onboarding.js']) {
    vm.runInContext(fs.readFileSync(path.join(ROOT, file), 'utf8'), ctx);
  }

  assert.equal(doc.documentElement.lang, 'en');
  assert.equal(getEl('lang-switch').getAttribute('aria-label'), 'Language Selector');
  assert.equal(getEl('lang-btn-zh').getAttribute('lang'), 'zh-CN');
  assert.equal(getEl('lang-btn-en').getAttribute('lang'), 'en');
  assert.equal(getEl('lang-btn-en').getAttribute('aria-pressed'), 'true');
  assert.equal(getEl('lang-btn-zh').getAttribute('aria-pressed'), 'false');

  // Switch to Chinese.
  getEl('lang-btn-zh').listeners.get('click')();
  assert.equal(doc.documentElement.lang, 'zh-CN');
  assert.equal(getEl('lang-switch').getAttribute('aria-label'), '语言切换');
  assert.equal(getEl('lang-btn-zh').getAttribute('lang'), 'zh-CN');
  assert.equal(getEl('lang-btn-en').getAttribute('lang'), 'en');
  assert.equal(getEl('lang-btn-zh').getAttribute('aria-pressed'), 'true');
  assert.equal(getEl('lang-btn-en').getAttribute('aria-pressed'), 'false');

  // Trigger fallbackCopy (chrome.tabs.create is absent).
  getEl('open-shortcuts-btn').listeners.get('click')();
  for (let i = 0; i < 10; i++) await Promise.resolve();
  assert.equal(copiedText, 'chrome://extensions/shortcuts');
  assert.equal(getEl('shortcuts-copy-status').textContent, '已复制网址到剪贴板');
  assert.equal(getEl('shortcuts-copy-status').getAttribute('role'), 'status');
  assert.equal(getEl('shortcuts-copy-status').getAttribute('aria-live'), 'polite');
});

test('switcher-host.js syncs document.documentElement.lang from chrome.storage.sync', () => {
  const doc = {
    documentElement: { lang: 'zh-CN' },
    getElementById: () => null,
    hasFocus: () => true
  };
  const chrome = {
    runtime: { lastError: null },
    storage: {
      sync: { get: (_keys, cb) => cb({ uiLanguage: 'en' }) },
      onChanged: { addListener() {}, removeListener() {} }
    }
  };
  const ctx = vm.createContext({
    window: {
      addEventListener() {},
      setTimeout: () => 1,
      clearTimeout() {},
      setInterval: () => 1,
      close() {}
    },
    document: doc,
    navigator: { language: 'zh-CN' },
    chrome,
    console,
    Date
  });
  ctx.globalThis = ctx;
  for (const file of ['shared/settings.js', 'shared/page-a11y.js', 'pages/switcher-host.js']) {
    vm.runInContext(fs.readFileSync(path.join(ROOT, file), 'utf8'), ctx);
  }
  assert.equal(doc.documentElement.lang, 'en');
});

test('HTML pages enforce landmarks, heading hierarchy, native radios, target sizing, and script order', () => {
  const popupHtml = fs.readFileSync(path.join(ROOT, 'pages/popup.html'), 'utf8');
  const onboardingHtml = fs.readFileSync(path.join(ROOT, 'pages/onboarding.html'), 'utf8');
  const switcherHostHtml = fs.readFileSync(path.join(ROOT, 'pages/switcher-host.html'), 'utf8');

  // Popup assertions
  assert.doesNotMatch(popupHtml, /<select[^>]*visually-hidden/i, 'popup must not have visually-hidden <select> elements');
  assert.doesNotMatch(popupHtml, /<div class="section-title"/i, 'popup must use <h2> instead of <div class="section-title">');
  assert.equal((popupHtml.match(/<main\b/g) || []).length, 1, 'popup must have exactly one <main> landmark');
  assert.equal((popupHtml.match(/<fieldset\b/g) || []).length, 4, 'popup must wrap all 4 radio groups in <fieldset>');
  assert.equal((popupHtml.match(/<legend\b/g) || []).length, 4, 'popup must provide <legend> for all 4 radio groups');
  for (const name of ['panelTabCount', 'panelTheme', 'panelAccent', 'specialHostMode']) {
    assert.match(popupHtml, new RegExp(`<input[^>]*type="radio"[^>]*name="${name}"`), `popup must have native radio group ${name}`);
  }
  assert.match(popupHtml, /id="status"[^>]*role="status"[^>]*aria-live="polite"[^>]*aria-atomic="true"/);
  assert.match(popupHtml, /<link rel="stylesheet" href="theme-tokens\.css">/);
  assert.match(popupHtml, /<link rel="stylesheet" href="focus\.css">/);
  assert.match(popupHtml, /\.segmented-btn\s*\{[^}]*min-width:\s*24px;[^}]*min-height:\s*24px;/s);
  assert.match(popupHtml, /\.color-swatch\s*\{[^}]*width:\s*24px;[^}]*height:\s*24px;/s);
  assert.doesNotMatch(popupHtml, /\.color-swatch\s*\{[^}]*outline:\s*none;/s);
  assert.match(popupHtml, /\.color-swatches\s*\{[^}]*gap:\s*6px;/s);
  assert.doesNotMatch(popupHtml, /<label\s+class="switch"/i, 'popup switches must not wrap checkboxes in a duplicate <label class="switch">');
  assert.equal((popupHtml.match(/<span\s+class="switch">/g) || []).length, 2, 'popup must wrap both toggle switches in <span class="switch">');
  assert.equal((popupHtml.match(/<label\b[^>]*\bfor="enabled"/g) || []).length, 1, '#enabled must have exactly one associated <label>');
  assert.equal((popupHtml.match(/<label\b[^>]*\bfor="showCloseButton"/g) || []).length, 1, '#showCloseButton must have exactly one associated <label>');
  assert.match(popupHtml, /<input[^>]*id="showCloseButton"[^>]*aria-describedby="show-close-button-desc"/, '#showCloseButton must reference helper text via aria-describedby');
  assert.match(
    popupHtml,
    /\.switch input\s*\{[^}]*inset:\s*0;[^}]*width:\s*100%;[^}]*height:\s*100%;[^}]*margin:\s*0;[^}]*z-index:\s*1;[^}]*cursor:\s*pointer;/s,
    '.switch input must cover the full toggle track so mouse/touch clicks still toggle the checkbox'
  );
  assert.doesNotMatch(popupHtml, /<label[^>]*class="color-swatch"[^>]*aria-label=/i, '<label class="color-swatch"> must not carry prohibited aria-label');
  assert.match(popupHtml, /\bbody\s*\{[^}]*width:\s*328px;[^}]*max-width:\s*100%;/s, 'popup body must keep 328px width and cap at max-width: 100% for 320px reflow');
  assert.match(popupHtml, /\bheader\s*\{[^}]*flex-wrap:\s*wrap;/s, 'popup header must wrap on narrow viewports');
  assert.match(popupHtml, /\bheader\s*\{[^}]*gap:\s*6px;/s, 'popup header must define gap: 6px when wrapping');
  assert.match(popupHtml, /\.setting-row\s*\{[^}]*flex-wrap:\s*wrap;/s, 'popup .setting-row must wrap on narrow viewports');
  assert.match(popupHtml, /\.log-row\s*\{[^}]*flex-wrap:\s*wrap;/s, 'popup .log-row must wrap on narrow viewports');
  assert.match(popupHtml, /\bfooter\s*\{[^}]*flex-wrap:\s*wrap;/s, 'popup footer must wrap on narrow viewports');
  assert.match(popupHtml, /\.switch-text-col\s*\{[^}]*min-width:\s*0;/s, 'popup .switch-text-col must set min-width: 0 so labels wrap cleanly');

  // Onboarding assertions
  assert.equal((onboardingHtml.match(/<main\b/g) || []).length, 1, 'onboarding must have exactly one <main> landmark');
  assert.doesNotMatch(onboardingHtml, /<span class="feature-title"/i, 'onboarding feature titles must use <h3>');
  assert.equal((onboardingHtml.match(/<h3 class="feature-title"/g) || []).length, 3);
  assert.match(onboardingHtml, /<h2[^>]*id="custom-title"/);
  assert.match(onboardingHtml, /id="shortcuts-copy-status"[^>]*role="status"[^>]*aria-live="polite"[^>]*aria-atomic="true"/);
  assert.match(onboardingHtml, /<div[^>]*class="lang-switch"[^>]*id="lang-switch"[^>]*role="group"[^>]*aria-label=/);
  assert.match(onboardingHtml, /id="lang-btn-zh"[^>]*lang="zh-CN"[^>]*aria-pressed=/);
  assert.match(onboardingHtml, /id="lang-btn-en"[^>]*lang="en"[^>]*aria-pressed=/);
  assert.match(onboardingHtml, /<link rel="stylesheet" href="theme-tokens\.css">/);
  assert.match(onboardingHtml, /<link rel="stylesheet" href="focus\.css">/);

  // Switcher-host assertions
  assert.equal((switcherHostHtml.match(/<main\b/g) || []).length, 1, 'switcher-host must have exactly one <main> landmark');
  assert.match(switcherHostHtml, /<h1 class="visually-hidden">QuickSwitcher<\/h1>/);
  const scripts = Array.from(switcherHostHtml.matchAll(/<script src="([^"]+)"><\/script>/g), (m) => m[1]);
  assert.equal(scripts[0], 'switcher-early.js', 'switcher-early.js must remain the very first script in switcher-host.html');
  assert.equal(scripts[1], '../shared/settings.js');
  assert.equal(scripts[2], '../shared/page-a11y.js');
});

test('onboarding.css supports 320px reflow without horizontal overflow', () => {
  const onboardingCss = fs.readFileSync(path.join(ROOT, 'pages/onboarding.css'), 'utf8');

  // Clamped grid track minimums
  assert.match(
    onboardingCss,
    /\.shortcuts-grid\s*\{[^}]*grid-template-columns:\s*repeat\(auto-fit,\s*minmax\(min\(320px,\s*100%\),\s*1fr\)\);/s,
    '.shortcuts-grid must clamp track minimum with min(320px, 100%)'
  );
  assert.match(
    onboardingCss,
    /\.features-grid\s*\{[^}]*grid-template-columns:\s*repeat\(auto-fit,\s*minmax\(min\(210px,\s*100%\),\s*1fr\)\);/s,
    '.features-grid must clamp track minimum with min(210px, 100%)'
  );

  // Responsive flex wrapping and min-width: 0 for text containers
  assert.match(onboardingCss, /\.shortcut-item\s*\{[^}]*flex-wrap:\s*wrap;/s);
  assert.match(onboardingCss, /\.keys\s*\{[^}]*flex-wrap:\s*wrap;/s);
  assert.match(onboardingCss, /\.custom-shortcut-box\s*\{[^}]*flex-wrap:\s*wrap;/s);
  assert.match(onboardingCss, /\.footer-links\s*\{[^}]*flex-wrap:\s*wrap;/s);
  assert.match(onboardingCss, /\.footer-links\s*\{[^}]*justify-content:\s*center;/s);
  assert.match(onboardingCss, /\.shortcut-desc\s*\{[^}]*min-width:\s*0;/s);
  assert.match(onboardingCss, /\.custom-shortcut-info\s*\{[^}]*min-width:\s*0;/s);

  // Individual kbd chips keep white-space: nowrap so key caps do not split mid-label
  assert.match(onboardingCss, /\bkbd\s*\{[^}]*white-space:\s*nowrap;/s);

  // Narrow-viewport media query reduces horizontal padding at <=480px
  const mediaMatch = onboardingCss.match(/@media\s*\(max-width:\s*480px\)\s*\{([\s\S]*)\}\s*$/);
  assert.ok(mediaMatch, 'onboarding.css must include a @media (max-width: 480px) block');
  const mediaBody = mediaMatch[1];
  assert.match(mediaBody, /\bbody\s*\{[^}]*padding:\s*40px\s+12px\s+80px;/s);
  assert.match(mediaBody, /\.card\s*\{[^}]*padding:\s*16px;/s);
  assert.match(mediaBody, /\.shortcut-item\s*\{[^}]*padding:/s);
  assert.match(mediaBody, /\.custom-shortcut-box\s*\{[^}]*padding:/s);
});

test('onboarding.css uses rem font-size units without fixed px font sizes and avoids fixed kbd height clipping', () => {
  const onboardingCss = fs.readFileSync(path.join(ROOT, 'pages/onboarding.css'), 'utf8');

  // No fixed px font-size declarations anywhere in onboarding.css
  const pxFontSizes = onboardingCss.match(/font-size\s*:\s*[^;]*\bpx\b[^;]*;/gi) || [];
  assert.deepEqual(pxFontSizes, [], `onboarding.css must not use fixed px font-size declarations: ${pxFontSizes.join(', ')}`);

  // All font-size declarations use rem units
  const allFontSizes = onboardingCss.match(/font-size\s*:\s*([^;]+);/gi) || [];
  assert.ok(allFontSizes.length > 0, 'onboarding.css must define rem font-size declarations');
  for (const decl of allFontSizes) {
    assert.match(decl, /font-size\s*:\s*[\d.]+rem;/i, `Expected rem unit in "${decl}"`);
  }

  // kbd uses min-height in rem with vertical padding instead of fixed height: 26px
  const kbdMatch = onboardingCss.match(/\bkbd\s*\{([^}]*)\}/s);
  assert.ok(kbdMatch, 'onboarding.css must define a kbd rule');
  const kbdBody = kbdMatch[1];
  assert.doesNotMatch(kbdBody, /(?:^|[;\s])height\s*:\s*26px;/, 'kbd must not use fixed height: 26px');
  assert.match(kbdBody, /min-height:\s*1\.625rem;/, 'kbd must use min-height: 1.625rem');
  assert.match(kbdBody, /padding:\s*0\.125rem\s+0\.375rem;/, 'kbd must include vertical padding');

  // Wrapping containers remain intact for 200% text resize
  assert.match(onboardingCss, /\.shortcut-item\s*\{[^}]*flex-wrap:\s*wrap;/s);
  assert.match(onboardingCss, /\.custom-shortcut-box\s*\{[^}]*flex-wrap:\s*wrap;/s);
});

test('theme-tokens.css defines shared rem typography tokens and popup.html supports 200% text-only zoom without fixed px fonts', () => {
  const themeTokensCss = fs.readFileSync(path.join(ROOT, 'pages/theme-tokens.css'), 'utf8');
  const popupHtml = fs.readFileSync(path.join(ROOT, 'pages/popup.html'), 'utf8');

  // Shared rem typography tokens exist under :root
  const rootMatch = themeTokensCss.match(/:root\s*\{([^}]*)\}/s);
  assert.ok(rootMatch, 'theme-tokens.css must define a :root block');
  const rootBody = rootMatch[1];
  const expectedTokens = {
    '--font-size-xs': '0.6875rem',
    '--font-size-sm': '0.71875rem',
    '--font-size-md': '0.75rem',
    '--font-size-label': '0.78125rem',
    '--font-size-body': '0.8125rem',
    '--font-size-title': '0.9375rem'
  };
  for (const [token, value] of Object.entries(expectedTokens)) {
    const escapedToken = token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const escapedValue = value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    assert.match(
      rootBody,
      new RegExp(`${escapedToken}\\s*:\\s*${escapedValue};`),
      `theme-tokens.css :root must define ${token}: ${value};`
    );
  }

  // Extract inline <style> block from popup.html
  const styleMatch = popupHtml.match(/<style>([\s\S]*?)<\/style>/i);
  assert.ok(styleMatch, 'popup.html must contain a <style> block');
  const popupCss = styleMatch[1];

  // Zero fixed px font-size or font shorthand declarations
  const pxFontSizes = popupCss.match(/font-size\s*:\s*[^;]*\bpx\b[^;]*;/gi) || [];
  assert.deepEqual(pxFontSizes, [], `popup.html must not use fixed px font-size declarations: ${pxFontSizes.join(', ')}`);

  const pxFontShorthands = popupCss.match(/(?:^|[;\s])font\s*:\s*[^;]*\bpx\b[^;]*;/gi) || [];
  assert.deepEqual(pxFontShorthands, [], `popup.html must not use fixed px font shorthand declarations: ${pxFontShorthands.join(', ')}`);

  // All font-size declarations reference shared --font-size-* tokens
  const allFontSizes = popupCss.match(/font-size\s*:\s*([^;]+);/gi) || [];
  assert.equal(allFontSizes.length, 15, 'popup.html must declare all 15 font sizes using shared tokens');
  for (const decl of allFontSizes) {
    assert.match(decl, /font-size\s*:\s*var\(--font-size-[a-z-]+\);/i, `Expected shared typography token in "${decl}"`);
  }

  // Verify key popup elements and text-based form controls use shared tokens
  assert.match(popupCss, /\bbody\s*\{[^}]*font-size:\s*var\(--font-size-body\);/s);
  assert.match(popupCss, /\bh1\s*\{[^}]*font-size:\s*var\(--font-size-title\);/s);
  assert.match(popupCss, /\.segmented-btn\s*\{[^}]*font-size:\s*var\(--font-size-sm\);/s);
  assert.match(popupCss, /select\.compact-select\s*\{[^}]*font-size:\s*var\(--font-size-md\);/s);

  // .segmented-control allows wrapping to prevent clipping/overflow at 200% text-only zoom
  const segmentedControlMatch = popupCss.match(/\.segmented-control\s*\{([^}]*)\}/s);
  assert.ok(segmentedControlMatch, 'popup.html must define .segmented-control');
  const segmentedControlBody = segmentedControlMatch[1];
  assert.match(segmentedControlBody, /flex-wrap:\s*wrap;/, '.segmented-control must allow wrapping');
  assert.match(segmentedControlBody, /max-width:\s*100%;/, '.segmented-control must cap max-width at 100%');
  assert.match(segmentedControlBody, /flex-shrink:\s*1;/, '.segmented-control must set flex-shrink: 1');
  assert.doesNotMatch(segmentedControlBody, /flex-shrink:\s*0;/, '.segmented-control must not disable flex shrinking');
});
