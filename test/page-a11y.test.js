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
  const accentSwatches = ['default', 'violet', 'teal', 'orange', 'pink'].map((v) =>
    createMockElement({ dataset: { value: v } })
  );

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
  assert.equal(getEl('lang-btn-en').getAttribute('aria-pressed'), 'true');
  assert.equal(getEl('lang-btn-zh').getAttribute('aria-pressed'), 'false');

  // Switch to Chinese.
  getEl('lang-btn-zh').listeners.get('click')();
  assert.equal(doc.documentElement.lang, 'zh-CN');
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

  // Onboarding assertions
  assert.equal((onboardingHtml.match(/<main\b/g) || []).length, 1, 'onboarding must have exactly one <main> landmark');
  assert.doesNotMatch(onboardingHtml, /<span class="feature-title"/i, 'onboarding feature titles must use <h3>');
  assert.equal((onboardingHtml.match(/<h3 class="feature-title"/g) || []).length, 3);
  assert.match(onboardingHtml, /<h2[^>]*id="custom-title"/);
  assert.match(onboardingHtml, /id="shortcuts-copy-status"[^>]*role="status"[^>]*aria-live="polite"[^>]*aria-atomic="true"/);
  assert.match(onboardingHtml, /id="lang-btn-zh"[^>]*aria-pressed=/);
  assert.match(onboardingHtml, /id="lang-btn-en"[^>]*aria-pressed=/);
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
