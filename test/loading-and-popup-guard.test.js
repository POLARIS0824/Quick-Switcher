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

const { createBackgroundHarness } = require('./helpers/background-harness');
test('production observer preparation skips loading and restricted tabs', async () => {
  const h = createBackgroundHarness();
  const prepare = h.run('prepareShortcutKeyObserver');
  assert.equal(await prepare({ id: 1, windowId: 1, status: 'loading', url: 'https://example.com' }), false);
  assert.equal(await prepare({ id: 2, windowId: 1, url: 'chrome://settings' }), false);
  assert.equal(h.calls.injections.length, 0);
  assert.equal(await prepare({ id: 3, windowId: 1, url: 'https://example.com' }), true);
  assert.equal(h.calls.injections.length, 1);
});
test('production observer preparation times out without cancelling the injection', async () => {
  const h = createBackgroundHarness({ configure(chrome) { chrome.scripting.executeScript = () => {}; } });
  const result = h.run('prepareShortcutKeyObserver')({ id: 10, windowId: 1, url: 'https://example.com' });
  await h.tick(50);
  assert.equal(await result, false);
});
test('production popup creation is shared and reused', async () => {
  let count = 0;
  const h = createBackgroundHarness({ configure(chrome, clock) {
    chrome.windows.create = (opts, cb) => { count++; clock.setTimeout(() => cb({ id: 100, tabs: [{ id: 500, windowId: 100 }] }), 20); };
  }});
  const open = h.run('openSwitcherInPopupWindow');
  const request = () => new Promise(resolve => open({ id: 1, windowId: 1 }, [], [], { onHostReady: resolve }));
  const pending = [request(), request(), request()];
  await h.tick(20);
  const results = await Promise.all(pending);
  assert.equal(count, 1);
  assert.ok(results.every(tab => tab.id === 500));
  assert.equal((await request()).id, 500);
  assert.equal(count, 1);
});
test('production opening guard queues advances', () => {
  const h = createBackgroundHarness();
  const begin = h.run('beginTabSwitcherOpening');
  const tab = { id: 10, windowId: 1 };
  const opening = begin(tab, 'cmd');
  assert.equal(begin(tab, 'cmd'), null);
  assert.equal(begin(tab, 'cmd'), null);
  assert.equal(opening.pendingAdvanceCount, 2);
});

test('content/panel.js: does not reject with page-not-focused when isBorrowedHost is true', () => {
  let focusCalled = false;

  const rootEl = createMockElement('html');
  const bodyEl = createMockElement('body');
  rootEl.appendChild(bodyEl);

  const mockWindow = {
    focus() {
      focusCalled = true;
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
      // Return false to simulate newly activated borrowed tab that hasn't received focus yet
      return false;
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
    console
  };
  sandbox.globalThis = sandbox;

  vm.runInNewContext(PANEL_CODE, sandbox);

  // When isBorrowedHost is true, it should attempt focus and proceed to open, NOT return page-not-focused
  const result = sandbox.window._quickswitch_toggleTabSwitcher_2026_unique_({
    tabs: [{ id: 1, title: 'Tab 1' }, { id: 2, title: 'Tab 2' }],
    activeTabId: 1,
    isBorrowedHost: true
  });

  assert.equal(focusCalled, true, 'window.focus() should still be called');
  assert.notEqual(result.reason, 'page-not-focused', 'Should NOT reject with page-not-focused on borrowed host');
  assert.equal(result.ok, true, 'Should successfully open panel on borrowed host');
});
