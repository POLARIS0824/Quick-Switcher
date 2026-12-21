'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { setupPanelTestEnvironment } = require('./helpers/panel-harness');

const HOST_ID = '_quickswitch_tab_switcher_host_2026_unique_';
const TRUSTED = {
  isTrusted: true,
  preventDefault() {},
  stopPropagation() {},
  stopImmediatePropagation() {}
};

function createMockClock(initialNow = 1000) {
  let now = initialNow;
  let seq = 0;
  const timers = new Map();
  return {
    Date: { now: () => now },
    setTimeout(fn, ms) {
      const id = ++seq;
      timers.set(id, { fn, at: now + ms });
      return id;
    },
    clearTimeout(id) {
      timers.delete(id);
    },
    advance(ms) {
      now += ms;
      for (const [id, timer] of [...timers]) {
        if (timer.at <= now) {
          timers.delete(id);
          timer.fn();
        }
      }
    }
  };
}

test('switching removes the in-page panel synchronously before switchToTab (Chrome thumbnail guard)', () => {
  const clock = createMockClock();
  let hostPresentWhenSwitchSent = null;
  let page;
  page = setupPanelTestEnvironment((message, callback) => {
    if (message.action === 'switchToTab') {
      hostPresentWhenSwitchSent = page.rootEl.children.some((child) => child.id === HOST_ID);
    }
    if (callback) callback({ ok: true });
  }, clock);
  page.sandbox.window._quickswitch_toggleTabSwitcher_2026_unique_({
    tabs: [
      { id: 1, title: 'One', url: 'https://example.com/1' },
      { id: 2, title: 'Two', url: 'https://example.com/2' }
    ],
    selectedIndex: 1,
    shortcut: 'Alt+Q'
  });
  assert.ok(page.rootEl.children.some((child) => child.id === HOST_ID));
  page.mockWindow.dispatchWindowEvent({
    ...TRUSTED,
    type: 'keyup',
    key: 'Alt',
    code: 'AltLeft',
    altKey: false
  });
  assert.equal(hostPresentWhenSwitchSent, false, 'host must be detached before switchToTab is sent');
  assert.equal(page.rootEl.children.some((child) => child.id === HOST_ID), false);
  clock.advance(110);
});

test('Escape keeps the fade-out host and visibilitychange detaches it synchronously', () => {
  const clock = createMockClock();
  const escapePage = setupPanelTestEnvironment(null, clock);
  escapePage.sandbox.window._quickswitch_toggleTabSwitcher_2026_unique_({
    tabs: [{ id: 1, title: 'One', url: 'https://example.com/1' }, { id: 2, title: 'Two', url: 'https://example.com/2' }],
    selectedIndex: 1,
    shortcut: 'Alt+Q'
  });
  escapePage.mockWindow.dispatchWindowEvent({ ...TRUSTED, type: 'keydown', key: 'Escape' });
  assert.ok(escapePage.rootEl.children.some((child) => child.id === HOST_ID), 'Escape fade-out keeps host briefly');
  clock.advance(110);
  assert.equal(escapePage.rootEl.children.some((child) => child.id === HOST_ID), false);

  const docListeners = new Map();
  const visibilityPage = setupPanelTestEnvironment(null, clock);
  visibilityPage.mockDoc.addEventListener = (type, listener) => {
    if (!docListeners.has(type)) docListeners.set(type, []);
    docListeners.get(type).push(listener);
  };
  visibilityPage.mockDoc.removeEventListener = () => {};
  visibilityPage.sandbox.window._quickswitch_toggleTabSwitcher_2026_unique_({
    tabs: [{ id: 1, title: 'One', url: 'https://example.com/1' }, { id: 2, title: 'Two', url: 'https://example.com/2' }],
    selectedIndex: 1,
    shortcut: 'Alt+Q'
  });
  visibilityPage.mockDoc.visibilityState = 'hidden';
  (docListeners.get('visibilitychange') || []).forEach((listener) => listener({ type: 'visibilitychange' }));
  assert.equal(visibilityPage.rootEl.children.some((child) => child.id === HOST_ID), false,
    'hidden tab must detach the panel immediately');
  clock.advance(110);
});
