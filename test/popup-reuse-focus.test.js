'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { createBackgroundHarness } = require('./helpers/background-harness');
const { setupPanelTestEnvironment } = require('./helpers/panel-harness');

const WINDOW_BOUNDS = { left: 0, top: 0, width: 1200, height: 800 };
const POPUP_URL = 'chrome-extension://test-extension/pages/switcher-host.html';
const POPUP_TAB = { id: 500, windowId: 100, windowType: 'popup', url: POPUP_URL };
const DESTINATION = { id: 20, windowId: 1, url: 'https://example.com/next' };
const OPEN = 'openTabSwitcherFromCommand';
const HOST_ID = '_quickswitch_tab_switcher_host_2026_unique_';

function createPanel(t) {
  const panel = setupPanelTestEnvironment();
  panel.request = panel.mockWindow._quickswitch_handleTabSwitcherHostMessage_2026_unique_;
  panel.close = () => {
    const host = panel.mockDoc.getElementById(HOST_ID);
    if (host) {
      host._quickswitchTabSwitcherCleanup();
      host.remove();
    }
  };
  t.after(panel.close);
  return panel;
}

function createPopupScenario(t, { discovered = false, focusFailure, createFailure = false } = {}) {
  const popup = createPanel(t);
  const replacement = createPanel(t);
  const borrowed = createPanel(t);
  const popupOpens = [];
  const closedWindows = [];
  let focusPending = false;
  let popupFocused = true;
  popup.mockDoc.hasFocus = () => popupFocused;
  const handlePopup = (id, panel) => (request) => {
    const result = panel.request(request);
    if (request.action === OPEN) {
      popupOpens.push({ id, ...result });
    }
    return result || { ok: true };
  };
  const h = createBackgroundHarness({
    tabs: [
      { id: 10, windowId: 1, active: true, url: 'chrome://settings/' },
      DESTINATION,
      POPUP_TAB
    ],
    configure(chrome, { calls, tabs, setTimeout, connectExtensionPagePort }) {
      const query = chrome.tabs.query;
      if (discovered) {
        chrome.tabs.query = (info, callback) => query(info, (results) =>
          callback(info.windowType === 'normal' && !info.active && tabs.has(POPUP_TAB.id)
            ? [...results, POPUP_TAB]
            : results));
      }
      chrome.windows.get = (_id, callback) => {
        if (focusPending) setTimeout(() => callback(WINDOW_BOUNDS), 10);
        else callback(WINDOW_BOUNDS);
      };
      const update = chrome.windows.update;
      chrome.windows.update = (id, options, callback) => {
        if (id !== POPUP_TAB.windowId || !focusPending) {
          update(id, options, callback);
          return;
        }
        setTimeout(() => {
          if (focusFailure === 'lastError') {
            chrome.runtime.lastError = { message: 'No window with id: 100.' };
            callback();
            chrome.runtime.lastError = null;
          } else {
            popupFocused = !focusFailure;
            callback({ id, focused: focusFailure !== 'not-focused' });
          }
        }, 10);
      };
      chrome.windows.remove = (id, callback) => {
        closedWindows.push(id);
        tabs.delete(POPUP_TAB.id);
        chrome.windows.onRemoved.emit(id);
        callback();
      };
      chrome.windows.create = (options, callback) => {
        calls.windows.push(options);
        if (createFailure) {
          chrome.runtime.lastError = { message: 'Popup unavailable.' };
          callback();
          chrome.runtime.lastError = null;
          return;
        }
        const replacementTab = { ...POPUP_TAB, id: 501, windowId: 101 };
        connectExtensionPagePort(replacementTab, handlePopup(replacementTab.id, replacement));
        callback({ id: replacementTab.windowId, tabs: [replacementTab] });
      };
      chrome.tabs.sendMessage = (id, request, optionsOrCb, maybeCb) => {
        const callback = typeof optionsOrCb === 'function' ? optionsOrCb : maybeCb;
        callback((id === DESTINATION.id && borrowed.request(request)) || { ok: true });
      };
    }
  });
  h.connectExtensionPagePort(POPUP_TAB, handlePopup(POPUP_TAB.id, popup));
  h.run(`panelInjectedTabIds.add(${DESTINATION.id})`);

  return {
    h, popup, borrowed, popupOpens, closedWindows,
    command: () => h.chrome.commands.onCommand.emit('show-tab-switcher'),
    delayFocus() {
      focusPending = true;
      popupFocused = false;
    }
  };
}

for (const source of ['cached', 'discovered', 'recovered']) {
  test(`production command waits for ${source} popup focus before opening the panel`, async (t) => {
    const scenario = createPopupScenario(t, { discovered: source === 'discovered' });
    const { h, popup, popupOpens, closedWindows, command, delayFocus } = scenario;
    if (source === 'cached') {
      command();
      await h.flush();
      assert.equal(popupOpens.length, 1);
      popup.close();
      popupOpens.length = 0;
    }

    delayFocus();
    command();
    await h.tick(19);
    assert.deepEqual(popupOpens, [], 'opening before focus reaches the panel with page-not-focused');

    await h.tick(1);
    assert.deepEqual(popupOpens, [{ id: POPUP_TAB.id, ok: true }]);
    assert.deepEqual(closedWindows, []);
    assert.deepEqual(h.calls.activations, []);
    assert.equal(h.calls.windows.length, 0);
  });
}

test('a missing popup window falls back to a newly created popup', async (t) => {
  const { h, popupOpens, closedWindows, command, delayFocus } = createPopupScenario(t, { focusFailure: 'lastError' });
  delayFocus();
  command();
  await h.tick(40);
  assert.deepEqual(popupOpens, [{ id: 501, ok: true }]);
  assert.deepEqual(closedWindows, [POPUP_TAB.windowId]);
  assert.equal(h.calls.windows.length, 1);
  assert.deepEqual(h.calls.activations, []);
});

test('a popup that stays unfocused falls back to a borrowed tab when popup creation fails', async (t) => {
  const { h, borrowed, popupOpens, command, delayFocus } = createPopupScenario(t, {
    focusFailure: 'not-focused',
    createFailure: true
  });
  delayFocus();
  command();
  await h.tick(40);
  assert.deepEqual(popupOpens, []);
  assert.equal(h.calls.windows.length, 1);
  assert.deepEqual(h.calls.activations, [DESTINATION.id]);
  assert.equal(borrowed.request({ action: 'getOpenTabSwitcherState' }).open, true);
});

test('a popup whose panel rejects the open still falls back to a borrowed tab', async (t) => {
  const { h, borrowed, popupOpens, closedWindows, command, delayFocus } = createPopupScenario(t, {
    focusFailure: 'renderer-not-focused'
  });
  delayFocus();
  command();
  await h.tick(30);
  assert.deepEqual(popupOpens, [{ id: POPUP_TAB.id, ok: false, reason: 'page-not-focused' }]);
  assert.deepEqual(closedWindows, [POPUP_TAB.windowId]);
  assert.equal(h.calls.windows.length, 0);
  assert.equal(borrowed.request({ action: 'getOpenTabSwitcherState' }).open, true);
});

for (const surface of ['modal dialog', 'shadow DOM modal dialog', 'non-modal popover']) {
  const modal = surface !== 'non-modal popover';
  test(`production command chooses the correct host for a ${surface}`, async (t) => {
    const page = createPanel(t);
    const element = page.mockDoc.createElement(modal ? 'dialog' : 'div');
    const querySelector = page.mockDoc.querySelector;
    page.mockDoc.querySelector = (selector) => {
      if (selector === 'dialog:modal') return surface === 'modal dialog' ? element : null;
      if (selector === '[popover]:popover-open') return modal ? null : element;
      return querySelector(selector);
    };
    if (surface === 'shadow DOM modal dialog') {
      const shadowHost = page.mockDoc.createElement('div');
      page.mockDoc.activeElement = shadowHost;
      page.mockChrome.dom = {
        openOrClosedShadowRoot: (host) => host === shadowHost ? {
          activeElement: element,
          querySelector: (selector) => selector === 'dialog:modal' ? element : null
        } : null
      };
    }
    let popoversShown = 0;
    const createElement = page.mockDoc.createElement;
    page.mockDoc.createElement = (tag) => Object.assign(createElement(tag), {
      showPopover() { popoversShown += 1; }
    });
    const h = createBackgroundHarness({
      tabs: [
        { id: 10, windowId: 1, active: true, url: 'https://example.com/current' },
        DESTINATION
      ],
      configure(chrome) {
        chrome.tabs.sendMessage = (_id, req, optionsOrCb, maybeCb) => {
          const callback = typeof optionsOrCb === 'function' ? optionsOrCb : maybeCb;
          callback(page.request(req) || { ok: true });
        };
        chrome.scripting.executeScript = (options, callback) => {
          callback([{ result: options.args ? page.request({ action: OPEN, context: options.args[0] }) : null }]);
        };
      }
    });

    h.chrome.commands.onCommand.emit('show-tab-switcher');
    await h.flush();
    assert.equal(h.calls.windows.length, modal ? 1 : 0);
    assert.equal(popoversShown, modal ? 0 : 1);
    assert.equal(page.request({ action: 'getOpenTabSwitcherState' }).open, !modal);
    assert.deepEqual(h.calls.activations, []);
  });
}
