'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const PANEL_SCRIPT_PATH = path.join(__dirname, '../content/panel.js');
const PANEL_CODE = fs.readFileSync(PANEL_SCRIPT_PATH, 'utf8');

function createMockElement(tagName) {
  const children = [];
  const el = {
    tagName: (tagName || 'div').toUpperCase(),
    style: {
      setProperty() {},
      removeProperty() {}
    },
    dataset: {},
    classList: {
      add() {},
      remove() {},
      contains: () => false
    },
    setAttribute() {},
    getAttribute: () => null,
    hasAttribute: () => false,
    removeAttribute() {},
    querySelector: () => null,
    querySelectorAll: () => [],
    appendChild(child) {
      children.push(child);
      child.parentNode = el;
      return child;
    },
    removeChild(child) {
      const idx = children.indexOf(child);
      if (idx !== -1) {
        children.splice(idx, 1);
        child.parentNode = null;
      }
      return child;
    },
    addEventListener() {},
    removeEventListener() {},
    children,
    parentNode: null
  };
  return el;
}

/**
 * 1. Test focus recovery & page-not-focused handling in content/panel.js
 */
test('content/panel.js: attempts window.focus() when document.hasFocus() is false', () => {
  let focusCalled = false;
  let hasFocusValue = false;

  const rootEl = createMockElement('html');
  const bodyEl = createMockElement('body');
  rootEl.appendChild(bodyEl);

  const mockWindow = {
    focus() {
      focusCalled = true;
      // Simulate that window.focus() restored document focus
      hasFocusValue = true;
    },
    addEventListener() {},
    removeEventListener() {},
    getComputedStyle() {
      return { getPropertyValue: () => '' };
    },
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    setTimeout: () => 1,
    clearTimeout: () => {}
  };

  const mockDoc = {
    hasFocus() {
      return hasFocusValue;
    },
    fullscreenElement: null,
    activeElement: null,
    documentElement: rootEl,
    body: bodyEl,
    createElement: (tag) => createMockElement(tag),
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener() {},
    removeEventListener() {}
  };

  const sandbox = {
    window: mockWindow,
    document: mockDoc,
    globalThis: {},
    console,
    setTimeout: () => 1,
    clearTimeout: () => {}
  };
  sandbox.globalThis = sandbox;

  vm.runInNewContext(PANEL_CODE, sandbox);

  assert.equal(typeof sandbox.window._quickswitch_toggleTabSwitcher_2026_unique_, 'function');

  // Trigger toggle
  const result = sandbox.window._quickswitch_toggleTabSwitcher_2026_unique_({
    tabs: [{ id: 1, title: 'Tab 1' }, { id: 2, title: 'Tab 2' }],
    activeTabId: 1
  });

  assert.equal(focusCalled, true, 'window.focus() should be called when document is not focused');
  assert.equal(result.ok, true, 'Should proceed to open panel when focus is restored');
});

test('content/panel.js: returns page-not-focused if document.hasFocus() remains false', () => {
  let focusCalled = false;

  const rootEl = createMockElement('html');
  const mockWindow = {
    focus() {
      focusCalled = true;
      // Focus could not be restored (e.g., Omnibox active)
    },
    addEventListener() {},
    removeEventListener() {}
  };

  const mockDoc = {
    hasFocus() {
      return false;
    },
    documentElement: rootEl
  };

  const sandbox = {
    window: mockWindow,
    document: mockDoc,
    globalThis: {},
    console
  };
  sandbox.globalThis = sandbox;

  vm.runInNewContext(PANEL_CODE, sandbox);

  const result = sandbox.window._quickswitch_toggleTabSwitcher_2026_unique_({});
  assert.equal(focusCalled, true);
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'page-not-focused');
});

test('content/panel.js: catches exception if window.focus() throws in restricted frame', () => {
  const rootEl = createMockElement('html');
  const mockWindow = {
    focus() {
      throw new Error('Blocked by security policy');
    }
  };

  const mockDoc = {
    hasFocus() {
      return false;
    },
    documentElement: rootEl
  };

  const sandbox = {
    window: mockWindow,
    document: mockDoc,
    globalThis: {},
    console
  };
  sandbox.globalThis = sandbox;

  vm.runInNewContext(PANEL_CODE, sandbox);

  // Should not throw, but cleanly return { ok: false, reason: 'page-not-focused' }
  const result = sandbox.window._quickswitch_toggleTabSwitcher_2026_unique_({});
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'page-not-focused');
});

/**
 * 2. Test fallback routing logic for 'page-not-focused'
 */
const { createBackgroundHarness } = require('./helpers/background-harness');
test('production command routes an unfocused page to a popup', async () => {
  const tabs = [{ id: 10, windowId: 1, active: true, url: 'https://example.com/1' }, { id: 20, windowId: 1, url: 'https://example.com/2' }];
  const h = createBackgroundHarness({ tabs, configure(chrome) {
    chrome.tabs.sendMessage = (id, request, optionsOrCb, maybeCb) => {
      const cb = typeof optionsOrCb === 'function' ? optionsOrCb : maybeCb;
      cb(request.action === 'openTabSwitcherFromCommand'
        ? { ok: false, reason: 'page-not-focused' } : { ok: true, advanced: false });
    };
    chrome.scripting.executeScript = (opts, cb) => cb([{ result: opts.target.tabId === 500 ? { ok: true } : { ok: false, reason: 'page-not-focused' } }]);
  }});
  await h.flush();
  h.chrome.commands.onCommand.emit('show-tab-switcher');
  await h.flush();
  assert.equal(h.calls.windows.length, 1);
  assert.equal(h.calls.activations.length, 0);
});
test('production blind switch reads tab query after settings dependency', async () => {
  const h = createBackgroundHarness({ tabs: [{ id: 10, windowId: 1, active: true, url: 'https://example.com/1' }, { id: 20, windowId: 1, url: 'https://example.com/2' }] });
  await h.flush();
  await h.run('blindSwitchToNextMostRecentTab')({ id: 10, windowId: 1 }, 'test');
  await h.flush();
  assert.deepEqual(h.calls.activations, [20]);
});
