'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { setupPanelTestEnvironment, createMockElement } = require('./helpers/panel-harness');

const SHORTCUT_CODE = fs.readFileSync(path.join(__dirname, '../shared/shortcut.js'), 'utf8');
const CAPTURE_GUARD_CODE = fs.readFileSync(path.join(__dirname, '../content/capture-guard.js'), 'utf8');
const PANEL_CODE = fs.readFileSync(path.join(__dirname, '../content/panel.js'), 'utf8');

const HOST_ID = '_quickswitch_tab_switcher_host_2026_unique_';
const PANEL_ID = '_quickswitch_tab_switcher_panel_2026_unique_';
const THEME_QUERY_PATTERN = /ytd-app|ytm-app|theme-color|color-scheme/;

function createThemeTestEnv(options = {}) {
  const {
    hostname = 'example.com',
    prefersDark = false,
    bodyBg = 'rgba(0, 0, 0, 0)',
    docBg = 'rgba(0, 0, 0, 0)',
    docColorScheme = 'normal',
    includeHead = true
  } = options;

  const rootEl = createMockElement('html');
  const headEl = includeHead ? createMockElement('head') : null;
  const bodyEl = createMockElement('body');
  if (headEl) {
    rootEl.appendChild(headEl);
  }
  rootEl.appendChild(bodyEl);

  const state = {
    bodyBg,
    docBg,
    docColorScheme,
    prefersDark,
    themeQuerySelectors: [],
    allQuerySelectors: [],
    computedStyleCalls: [],
    mutationObservers: [],
    observeCalls: [],
    mediaAddCount: 0,
    mediaRemoveCount: 0,
    mediaListeners: [],
    rafCalls: 0,
    cancelRafCalls: 0,
    rafQueue: new Map(),
    nextRafId: 1
  };

  const mediaQueryList = {
    get matches() {
      return state.prefersDark;
    },
    addEventListener(type, listener) {
      if (type === 'change') {
        state.mediaAddCount += 1;
        state.mediaListeners.push(listener);
      }
    },
    removeEventListener(type, listener) {
      if (type === 'change') {
        state.mediaRemoveCount += 1;
        const idx = state.mediaListeners.indexOf(listener);
        if (idx !== -1) {
          state.mediaListeners.splice(idx, 1);
        }
      }
    }
  };

  const windowListeners = new Map();
  const mockWindow = {
    location: { hostname },
    focus() {},
    addEventListener(type, listener, useCapture) {
      if (!windowListeners.has(type)) {
        windowListeners.set(type, []);
      }
      windowListeners.get(type).push({ listener, useCapture });
    },
    removeEventListener(type, listener) {
      const list = windowListeners.get(type);
      if (list) {
        const idx = list.findIndex((item) => item.listener === listener);
        if (idx !== -1) list.splice(idx, 1);
      }
    },
    getComputedStyle(el) {
      state.computedStyleCalls.push(el);
      if (el === bodyEl) {
        return {
          backgroundColor: state.bodyBg,
          colorScheme: 'normal',
          getPropertyValue: () => ''
        };
      }
      if (el === rootEl) {
        return {
          backgroundColor: state.docBg,
          colorScheme: state.docColorScheme,
          getPropertyValue: () => ''
        };
      }
      return {
        backgroundColor: 'rgba(0, 0, 0, 0)',
        colorScheme: 'normal',
        getPropertyValue: () => ''
      };
    },
    matchMedia: () => mediaQueryList,
    setTimeout,
    clearTimeout
  };

  const mockDoc = {
    defaultView: mockWindow,
    hasFocus: () => true,
    fullscreenElement: null,
    activeElement: null,
    documentElement: rootEl,
    head: headEl,
    body: bodyEl,
    createElement: (tag) => createMockElement(tag),
    getElementById: (id) => rootEl.children.find((c) => c.id === id) || null,
    querySelector: (sel) => {
      state.allQuerySelectors.push(sel);
      if (THEME_QUERY_PATTERN.test(sel)) {
        state.themeQuerySelectors.push(sel);
      }
      return rootEl.querySelector(sel);
    },
    querySelectorAll: (sel) => rootEl.querySelectorAll(sel),
    addEventListener() {},
    removeEventListener() {}
  };

  class MockMutationObserver {
    constructor(callback) {
      this.callback = callback;
      this.targets = [];
      this.disconnected = false;
      state.mutationObservers.push(this);
    }
    observe(target, config) {
      this.targets.push({ target, config });
      state.observeCalls.push({ observer: this, target, config });
    }
    disconnect() {
      this.disconnected = true;
    }
  }

  const sandbox = {
    window: mockWindow,
    document: mockDoc,
    chrome: {
      runtime: {
        lastError: null,
        sendMessage: (_msg, cb) => { if (cb) cb({ ok: true }); }
      }
    },
    console,
    URL,
    MutationObserver: MockMutationObserver,
    requestAnimationFrame(cb) {
      state.rafCalls += 1;
      const id = state.nextRafId++;
      state.rafQueue.set(id, cb);
      return id;
    },
    cancelAnimationFrame(id) {
      state.cancelRafCalls += 1;
      state.rafQueue.delete(id);
    },
    setTimeout,
    clearTimeout,
    Date,
    Math,
    Number,
    String,
    Boolean,
    Array,
    Set,
    Map,
    Object
  };

  vm.createContext(sandbox);
  vm.runInContext(SHORTCUT_CODE, sandbox);
  vm.runInContext(CAPTURE_GUARD_CODE, sandbox);
  vm.runInContext(PANEL_CODE, sandbox);

  function openPanel(panelTheme = 'auto') {
    const res = sandbox.window._quickswitch_toggleTabSwitcher_2026_unique_({
      tabs: [
        { id: 1, title: 'Tab A', url: 'https://example.com/a' },
        { id: 2, title: 'Tab B', url: 'https://example.com/b' }
      ],
      selectedIndex: 0,
      panelTheme
    });
    assert.equal(res.ok, true);
    const host = rootEl.children.find((c) => c.id === HOST_ID);
    const panel = host.shadowRoot.querySelector(`#${PANEL_ID}`);
    return { host, panel };
  }

  function flushRaf() {
    const callbacks = Array.from(state.rafQueue.values());
    state.rafQueue.clear();
    for (const cb of callbacks) {
      cb();
    }
  }

  function triggerMutation() {
    for (const observer of state.mutationObservers) {
      if (!observer.disconnected) {
        observer.callback([]);
      }
    }
  }

  function triggerMediaChange(nextPrefersDark) {
    state.prefersDark = nextPrefersDark;
    for (const listener of state.mediaListeners.slice()) {
      listener({ matches: nextPrefersDark });
    }
  }

  return {
    rootEl,
    headEl,
    bodyEl,
    mockDoc,
    mockWindow,
    sandbox,
    state,
    openPanel,
    flushRaf,
    triggerMutation,
    triggerMediaChange
  };
}

test('theme precedence: html/body boolean attributes beat data attributes and classes', () => {
  const env = createThemeTestEnv();
  env.rootEl.setAttribute('data-theme', 'light');
  env.bodyEl.setAttribute('dark', '');
  const { panel } = env.openPanel('auto');
  assert.equal(panel.getAttribute('data-theme'), 'dark');
  assert.equal(panel.style.getPropertyValue('color-scheme'), 'dark');
  assert.equal(env.state.themeQuerySelectors.length, 0);
  assert.equal(env.state.computedStyleCalls.length, 0);
});

test('theme precedence: html/body theme attributes beat YouTube root and classes', () => {
  const env = createThemeTestEnv();
  env.rootEl.setAttribute('data-bs-theme', 'light');
  const ytd = createMockElement('ytd-app');
  ytd.setAttribute('dark', '');
  env.bodyEl.appendChild(ytd);
  env.bodyEl.className = 'dark-theme';

  const { panel } = env.openPanel('auto');
  assert.equal(panel.getAttribute('data-theme'), 'light');
  assert.equal(env.state.themeQuerySelectors.length, 0);
  assert.equal(env.state.computedStyleCalls.length, 0);
});

test('YouTube direct child ytd-app[dark] and ytm-app[dark] resolve dark without document.querySelector', () => {
  for (const tag of ['ytd-app', 'ytm-app']) {
    const env = createThemeTestEnv({ hostname: 'example.com' });
    const appEl = createMockElement(tag);
    appEl.setAttribute('dark', '');
    env.bodyEl.appendChild(appEl);
    env.rootEl.className = 'light';

    const { panel } = env.openPanel('auto');
    assert.equal(panel.getAttribute('data-theme'), 'dark', `${tag}[dark] direct child should resolve dark`);
    assert.equal(env.state.themeQuerySelectors.length, 0, `${tag}[dark] direct child must not call document.querySelector`);
  }
});

test('YouTube nested ytd-app[dark] falls back to document.querySelector only on YouTube domains', () => {
  const youtubeHosts = [
    'youtube.com',
    'www.youtube.com',
    'm.youtube.com',
    'music.youtube.com',
    'youtube-nocookie.com',
    'www.youtube-nocookie.com'
  ];
  for (const host of youtubeHosts) {
    const env = createThemeTestEnv({ hostname: host });
    const wrapper = createMockElement('div');
    const ytd = createMockElement('ytd-app');
    ytd.setAttribute('dark', '');
    wrapper.appendChild(ytd);
    env.bodyEl.appendChild(wrapper);

    const { panel } = env.openPanel('auto');
    assert.equal(panel.getAttribute('data-theme'), 'dark', `nested ytd-app[dark] should resolve dark on ${host}`);
    assert.equal(env.state.themeQuerySelectors.length, 1, `should run 1 fallback querySelector on ${host}`);
  }

  const nonYouTubeHosts = ['example.com', 'notyoutube.com', 'evil-youtube-nocookie.com', 'youtube.com.evil.test'];
  for (const host of nonYouTubeHosts) {
    const env = createThemeTestEnv({ hostname: host, prefersDark: false });
    const wrapper = createMockElement('div');
    const ytd = createMockElement('ytd-app');
    ytd.setAttribute('dark', '');
    wrapper.appendChild(ytd);
    env.bodyEl.appendChild(wrapper);

    const { panel } = env.openPanel('auto');
    assert.equal(panel.getAttribute('data-theme'), 'light', `nested ytd-app[dark] must not be queried on ${host}`);
    assert.equal(env.state.themeQuerySelectors.length, 0, `must not call theme document.querySelector on ${host}`);
  }
});

test('theme precedence: html/body classes beat computed backgrounds', () => {
  const env = createThemeTestEnv({ bodyBg: 'rgb(255, 255, 255)' });
  env.bodyEl.className = 'app-shell theme-dark';
  const { panel } = env.openPanel('auto');
  assert.equal(panel.getAttribute('data-theme'), 'dark');
  assert.equal(env.state.computedStyleCalls.length, 0);
  assert.equal(env.state.themeQuerySelectors.length, 0);
});

test('opaque body background resolves in 1 getComputedStyle call without querying documentElement', () => {
  const env = createThemeTestEnv({
    bodyBg: 'rgb(18, 18, 20)',
    docBg: 'rgb(255, 255, 255)'
  });
  const { panel } = env.openPanel('auto');
  assert.equal(panel.getAttribute('data-theme'), 'dark');
  assert.equal(env.state.computedStyleCalls.length, 1);
  assert.equal(env.state.computedStyleCalls[0], env.bodyEl);
  assert.equal(env.state.themeQuerySelectors.length, 0);
  assert.equal(env.state.rafCalls, 0);
});

test('transparent body falls back to html background in at most 2 getComputedStyle calls', () => {
  const env = createThemeTestEnv({
    bodyBg: 'rgba(0, 0, 0, 0)',
    docBg: 'rgb(245, 245, 245)'
  });
  const { panel } = env.openPanel('auto');
  assert.equal(panel.getAttribute('data-theme'), 'light');
  assert.equal(env.state.computedStyleCalls.length, 2);
  assert.equal(env.state.computedStyleCalls[0], env.bodyEl);
  assert.equal(env.state.computedStyleCalls[1], env.rootEl);
  assert.equal(env.state.themeQuerySelectors.length, 0);
});

test('head-scoped meta[name="theme-color"] beats meta[name="color-scheme"] with 0 document.querySelector calls', () => {
  const env = createThemeTestEnv();
  const themeColorMeta = createMockElement('meta');
  themeColorMeta.setAttribute('name', 'theme-color');
  themeColorMeta.setAttribute('content', '#111111');
  const colorSchemeMeta = createMockElement('meta');
  colorSchemeMeta.setAttribute('name', 'color-scheme');
  colorSchemeMeta.setAttribute('content', 'light');
  env.headEl.appendChild(colorSchemeMeta);
  env.headEl.appendChild(themeColorMeta);

  const { panel } = env.openPanel('auto');
  assert.equal(panel.getAttribute('data-theme'), 'dark');
  assert.equal(env.state.themeQuerySelectors.length, 0);
  assert.equal(env.state.computedStyleCalls.length, 2);
});

test('head-scoped meta[name="color-scheme"] resolves theme and ignores metas outside document.head', () => {
  const env = createThemeTestEnv({ prefersDark: false });
  // Meta placed inside body must not be scanned via document.querySelector
  const strayMeta = createMockElement('meta');
  strayMeta.setAttribute('name', 'theme-color');
  strayMeta.setAttribute('content', '#ffffff');
  env.bodyEl.appendChild(strayMeta);

  const colorSchemeMeta = createMockElement('meta');
  colorSchemeMeta.setAttribute('name', 'color-scheme');
  colorSchemeMeta.setAttribute('content', 'dark');
  env.headEl.appendChild(colorSchemeMeta);

  const { panel } = env.openPanel('auto');
  assert.equal(panel.getAttribute('data-theme'), 'dark');
  assert.equal(env.state.themeQuerySelectors.length, 0);
});

test('head meta lookup falls back to document.head.querySelector when head.children is unavailable', () => {
  const env = createThemeTestEnv({ includeHead: false });
  const colorSchemeMeta = createMockElement('meta');
  colorSchemeMeta.setAttribute('name', 'color-scheme');
  colorSchemeMeta.setAttribute('content', 'dark');

  let headQueryCalls = 0;
  env.mockDoc.head = {
    querySelector(sel) {
      headQueryCalls += 1;
      if (sel === 'meta[name="color-scheme"]') {
        return colorSchemeMeta;
      }
      return null;
    }
  };

  const { panel } = env.openPanel('auto');
  assert.equal(panel.getAttribute('data-theme'), 'dark');
  assert.equal(headQueryCalls, 2);
  assert.equal(env.state.themeQuerySelectors.length, 0);
});

test('html computed colorScheme reuses docStyle (at most 2 getComputedStyle calls) and falls back to prefers-color-scheme', () => {
  const env1 = createThemeTestEnv({ docColorScheme: 'dark', prefersDark: false });
  const { panel: panel1 } = env1.openPanel('auto');
  assert.equal(panel1.getAttribute('data-theme'), 'dark');
  assert.equal(env1.state.computedStyleCalls.length, 2);
  assert.equal(env1.state.themeQuerySelectors.length, 0);

  const env2 = createThemeTestEnv({ docColorScheme: 'light dark', prefersDark: true });
  const { panel: panel2 } = env2.openPanel('auto');
  assert.equal(panel2.getAttribute('data-theme'), 'dark');
  assert.equal(env2.state.computedStyleCalls.length, 2);
  assert.equal(env2.state.themeQuerySelectors.length, 0);
});

test('auto mode updates on dynamic DOM mutations and media changes, and skips redundant panel writes', () => {
  const env = createThemeTestEnv({ prefersDark: false });
  const { panel } = env.openPanel('auto');

  assert.equal(panel.getAttribute('data-theme'), 'light');
  assert.equal(panel.style.getPropertyValue('color-scheme'), 'light');
  assert.equal(env.state.rafCalls, 0, 'start() must not schedule an initial rAF without mutations');
  assert.equal(env.state.mutationObservers.length, 1);
  assert.equal(env.state.observeCalls.length, 3);
  assert.equal(env.state.mediaAddCount, 1);

  let setAttrCalls = 0;
  let setPropCalls = 0;
  const origSetAttr = panel.setAttribute.bind(panel);
  panel.setAttribute = (k, v) => {
    if (k === 'data-theme') setAttrCalls += 1;
    return origSetAttr(k, v);
  };
  const origSetProp = panel.style.setProperty.bind(panel.style);
  panel.style.setProperty = (k, v) => {
    if (k === 'color-scheme') setPropCalls += 1;
    return origSetProp(k, v);
  };

  // Mutation that does NOT change resolved theme -> coalesced rAF runs, but 0 redundant writes
  env.triggerMutation();
  env.triggerMutation();
  assert.equal(env.state.rafCalls, 1, 'multiple mutations before paint coalesce into 1 rAF');
  env.flushRaf();
  assert.equal(setAttrCalls, 0, 'unchanged theme must not call setAttribute(data-theme)');
  assert.equal(setPropCalls, 0, 'unchanged theme must not call style.setProperty(color-scheme)');

  // Mutation that flips page theme to dark -> updates panel once
  env.rootEl.setAttribute('data-theme', 'dark');
  env.triggerMutation();
  assert.equal(env.state.rafCalls, 2);
  env.flushRaf();
  assert.equal(panel.getAttribute('data-theme'), 'dark');
  assert.equal(panel.style.getPropertyValue('color-scheme'), 'dark');
  assert.equal(setAttrCalls, 1);
  assert.equal(setPropCalls, 1);

  // Remove attribute and flip OS prefers-color-scheme -> media listener updates theme
  env.rootEl.removeAttribute('data-theme');
  env.triggerMediaChange(false);
  assert.equal(panel.getAttribute('data-theme'), 'light');
  assert.equal(panel.style.getPropertyValue('color-scheme'), 'light');
  assert.equal(setAttrCalls, 2);
  assert.equal(setPropCalls, 2);

  // Repeating same media state must not write again
  env.triggerMediaChange(false);
  assert.equal(setAttrCalls, 2);
  assert.equal(setPropCalls, 2);
});

test('fixed light and dark modes attach 0 MutationObservers, 0 media listeners, 0 rAFs, and 0 getComputedStyle calls', () => {
  for (const mode of ['light', 'dark']) {
    const env = createThemeTestEnv({ prefersDark: mode === 'light' });
    const { panel } = env.openPanel(mode);
    assert.equal(panel.getAttribute('data-theme'), mode);
    assert.equal(panel.style.getPropertyValue('color-scheme'), mode);
    assert.equal(env.state.mutationObservers.length, 0, `${mode} mode must create 0 MutationObservers`);
    assert.equal(env.state.observeCalls.length, 0, `${mode} mode must make 0 observe() calls`);
    assert.equal(env.state.mediaAddCount, 0, `${mode} mode must install 0 matchMedia listeners`);
    assert.equal(env.state.rafCalls, 0, `${mode} mode must schedule 0 rAF callbacks`);
    assert.equal(env.state.computedStyleCalls.length, 0, `${mode} mode must make 0 getComputedStyle calls`);
    assert.equal(env.state.themeQuerySelectors.length, 0, `${mode} mode must make 0 theme querySelector calls`);
  }
});

test('10,000-node non-YouTube DOM regression: 0 theme document.querySelector calls and <= 2 getComputedStyle calls on open', () => {
  const page = setupPanelTestEnvironment();
  const headEl = createMockElement('head');
  for (let i = 0; i < 10; i += 1) {
    headEl.appendChild(createMockElement('link'));
  }
  page.rootEl.appendChild(headEl);
  page.mockDoc.head = headEl;
  page.mockWindow.location = { hostname: 'example.com' };

  for (let i = 0; i < 10; i += 1) {
    const section = createMockElement('section');
    for (let j = 0; j < 999; j += 1) {
      section.appendChild(createMockElement('div'));
    }
    page.mockDoc.body.appendChild(section);
  }

  let themeQuerySelectorCalls = 0;
  let getComputedStyleCalls = 0;
  let rafCalls = 0;
  const origQuerySelector = page.mockDoc.querySelector;
  page.mockDoc.querySelector = (sel) => {
    if (THEME_QUERY_PATTERN.test(sel)) {
      themeQuerySelectorCalls += 1;
    }
    return origQuerySelector(sel);
  };
  page.mockWindow.getComputedStyle = () => {
    getComputedStyleCalls += 1;
    return {
      backgroundColor: 'rgba(0, 0, 0, 0)',
      colorScheme: 'normal',
      getPropertyValue: () => ''
    };
  };
  page.sandbox.MutationObserver = class {
    observe() {}
    disconnect() {}
  };
  page.sandbox.requestAnimationFrame = () => {
    rafCalls += 1;
    return rafCalls;
  };
  page.sandbox.cancelAnimationFrame = () => {};

  const res = page.sandbox.window._quickswitch_toggleTabSwitcher_2026_unique_({
    tabs: [
      { id: 1, title: 'A', url: 'https://example.com/a' },
      { id: 2, title: 'B', url: 'https://example.com/b' }
    ],
    selectedIndex: 0,
    panelTheme: 'auto'
  });

  assert.equal(res.ok, true);
  assert.equal(themeQuerySelectorCalls, 0);
  assert.equal(getComputedStyleCalls, 2);
  assert.equal(rafCalls, 0);
});
