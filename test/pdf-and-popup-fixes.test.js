'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createBackgroundHarness } = require('./helpers/background-harness');
const { setupPanelTestEnvironment } = require('./helpers/panel-harness');

const HOST_ID = '_quickswitch_tab_switcher_host_2026_unique_';
const POPUP_URL = 'chrome-extension://test-extension/pages/switcher-host.html';

test('panel reroutes PDF viewer documents to the popup host', () => {
  const contentTypePage = setupPanelTestEnvironment();
  contentTypePage.mockDoc.contentType = 'application/pdf';
  const contentTypeResult = contentTypePage.sandbox.window._quickswitch_toggleTabSwitcher_2026_unique_({
    tabs: [{ id: 1, title: 'Doc', url: 'https://example.com/doc.pdf' }],
    selectedIndex: 0,
    shortcut: 'Alt+Q'
  });
  assert.equal(contentTypeResult.ok, false);
  assert.equal(contentTypeResult.reason, 'page-mime-handler');
  assert.equal(contentTypePage.rootEl.children.some((child) => child.id === HOST_ID), false);

  const embedPage = setupPanelTestEnvironment();
  const embed = embedPage.mockDoc.createElement('embed');
  embed.setAttribute('type', 'application/pdf');
  embedPage.mockDoc.body.appendChild(embed);
  const embedResult = embedPage.sandbox.window._quickswitch_toggleTabSwitcher_2026_unique_({
    tabs: [{ id: 1, title: 'Doc', url: 'https://example.com/viewer' }],
    selectedIndex: 0,
    shortcut: 'Alt+Q'
  });
  assert.equal(embedResult.ok, false);
  assert.equal(embedResult.reason, 'page-mime-handler');
});

function setupLiveCollectionPanelEnv({ embeds = [], objects = [], dialogs = [] } = {}) {
  const env = setupPanelTestEnvironment();
  const querySelectorCalls = [];
  const originalQuerySelector = env.mockDoc.querySelector;
  const originalCreateElement = env.mockDoc.createElement;
  env.mockDoc.embeds = embeds;
  env.mockDoc.getElementsByTagName = (tag) => {
    const lower = String(tag || '').toLowerCase();
    if (lower === 'embed') return embeds;
    if (lower === 'object') return objects;
    if (lower === 'dialog') return dialogs;
    return [];
  };
  env.mockDoc.querySelector = (selector) => {
    querySelectorCalls.push(selector);
    return originalQuerySelector(selector);
  };
  env.mockDoc.createElement = (tag) => Object.assign(originalCreateElement(tag), {
    showPopover() {}
  });
  return { ...env, querySelectorCalls };
}

test('live collection checks detect PDF embeds and objects without calling document.querySelector', () => {
  const embedEl = { getAttribute: (name) => (name === 'type' ? 'APPLICATION/PDF' : null) };
  const embedEnv = setupLiveCollectionPanelEnv({ embeds: [embedEl] });
  const embedResult = embedEnv.sandbox.window._quickswitch_toggleTabSwitcher_2026_unique_({
    tabs: [{ id: 1, title: 'PDF', url: 'https://example.com/embed' }],
    selectedIndex: 0,
    shortcut: 'Alt+Q'
  });
  assert.equal(embedResult.ok, false);
  assert.equal(embedResult.reason, 'page-mime-handler');
  assert.deepEqual(embedEnv.querySelectorCalls, []);

  const objectEl = { type: 'application/pdf' };
  const objectEnv = setupLiveCollectionPanelEnv({ objects: [objectEl] });
  const objectResult = objectEnv.sandbox.window._quickswitch_toggleTabSwitcher_2026_unique_({
    tabs: [{ id: 1, title: 'PDF', url: 'https://example.com/object' }],
    selectedIndex: 0,
    shortcut: 'Alt+Q'
  });
  assert.equal(objectResult.ok, false);
  assert.equal(objectResult.reason, 'page-mime-handler');
  assert.deepEqual(objectEnv.querySelectorCalls, []);

  const nonPdfEmbed = { getAttribute: (name) => (name === 'type' ? 'application/x-shockwave-flash' : null) };
  const nonPdfObject = { getAttribute: (name) => (name === 'type' ? 'image/svg+xml' : null) };
  const htmlEnv = setupLiveCollectionPanelEnv({ embeds: [nonPdfEmbed], objects: [nonPdfObject] });
  const htmlResult = htmlEnv.sandbox.window._quickswitch_toggleTabSwitcher_2026_unique_({
    tabs: [{ id: 1, title: 'Page', url: 'https://example.com/page' }],
    selectedIndex: 0,
    shortcut: 'Alt+Q'
  });
  assert.equal(htmlResult.ok, true);
  assert.deepEqual(htmlEnv.querySelectorCalls, []);
});

test('live collection checks distinguish modal dialogs, non-modal dialogs, and shadow DOM modal dialogs without scanning document.querySelector', () => {
  const modalDialog = { open: true, matches: (selector) => selector === ':modal' };
  const modalEnv = setupLiveCollectionPanelEnv({ dialogs: [modalDialog] });
  const modalResult = modalEnv.sandbox.window._quickswitch_toggleTabSwitcher_2026_unique_({
    tabs: [{ id: 1, title: 'Page', url: 'https://example.com/modal' }],
    selectedIndex: 0,
    shortcut: 'Alt+Q'
  });
  assert.equal(modalResult.ok, false);
  assert.equal(modalResult.reason, 'page-top-layer-modal');
  assert.deepEqual(modalEnv.querySelectorCalls, []);

  const nonModalOpenDialog = { open: true, matches: () => false };
  const closedDialog = { open: false, matches: () => true };
  const nonModalEnv = setupLiveCollectionPanelEnv({ dialogs: [nonModalOpenDialog, closedDialog] });
  const nonModalResult = nonModalEnv.sandbox.window._quickswitch_toggleTabSwitcher_2026_unique_({
    tabs: [{ id: 1, title: 'Page', url: 'https://example.com/non-modal' }],
    selectedIndex: 0,
    shortcut: 'Alt+Q'
  });
  assert.equal(nonModalResult.ok, true);
  assert.deepEqual(nonModalEnv.querySelectorCalls, []);

  const shadowQueryCalls = [];
  const shadowModalEnv = setupLiveCollectionPanelEnv({ dialogs: [nonModalOpenDialog] });
  const shadowHost = shadowModalEnv.mockDoc.createElement('div');
  shadowHost.shadowRoot = {
    activeElement: null,
    querySelector: (selector) => {
      shadowQueryCalls.push(selector);
      return selector === 'dialog:modal' ? modalDialog : null;
    }
  };
  shadowModalEnv.mockDoc.activeElement = shadowHost;
  const shadowResult = shadowModalEnv.sandbox.window._quickswitch_toggleTabSwitcher_2026_unique_({
    tabs: [{ id: 1, title: 'Page', url: 'https://example.com/shadow-modal' }],
    selectedIndex: 0,
    shortcut: 'Alt+Q'
  });
  assert.equal(shadowResult.ok, false);
  assert.equal(shadowResult.reason, 'page-top-layer-modal');
  assert.deepEqual(shadowModalEnv.querySelectorCalls, []);
  assert.deepEqual(shadowQueryCalls, ['dialog:modal']);
});

test('PDF tabs route straight to a focused popup without in-page injection attempts', async () => {
  const pdfTab = {
    id: 10,
    windowId: 1,
    active: true,
    status: 'complete',
    url: 'https://example.com/files/paper.pdf',
    title: 'Paper'
  };
  const otherTab = { id: 20, windowId: 1, active: false, status: 'complete', url: 'https://example.com/other' };
  const popupOpens = [];
  const h = createBackgroundHarness({
    tabs: [pdfTab, otherTab],
    configure(chrome, helpers) {
      chrome.windows.create = (options, callback) => {
        h.calls.windows.push(options);
        const popupTab = { id: 500, windowId: 100, windowType: 'popup', url: POPUP_URL };
        helpers.connectExtensionPagePort(popupTab, (request) => {
          if (request.action === 'openTabSwitcherFromCommand') {
            popupOpens.push(request);
            return { ok: true };
          }
          return { ok: true, open: false, advanced: false, committed: false };
        });
        callback({ id: 100, tabs: [popupTab] });
      };
    }
  });
  await h.flush();
  h.chrome.commands.onCommand.emit('show-tab-switcher');
  await h.flush();
  assert.equal(h.calls.windows.length, 1);
  assert.equal(h.calls.windows[0].focused, true, 'pages without a key observer need immediate popup focus');
  assert.equal(popupOpens.length, 1);
  const overlayInjections = h.calls.injections.filter((call) =>
    !(call && call.func && (
      call.func.name === 'setCaptureVisibilityInPage' ||
      call.func.name === 'updateTabSwitcherThumbnailInPage'
    ))
  );
  assert.equal(overlayInjections.length, 0, 'PDF tabs must not be script-injected');
});

test('loading web pages keep focus on the tab, focus the popup after early-ready, and commit an early Alt release', async () => {
  const loadingTab = {
    id: 10,
    windowId: 1,
    active: true,
    status: 'loading',
    url: 'https://www.ruanyifeng.com/blog/2024/08/weekly-issue-315.html',
    title: 'Weekly'
  };
  const otherTab = { id: 20, windowId: 1, active: false, status: 'complete', url: 'https://example.com/other' };
  const popupTab = { id: 500, windowId: 100, windowType: 'popup', url: POPUP_URL };
  const popupRequests = [];
  const focusUpdates = [];
  let popupPortConnected = false;
  let harness;
  harness = createBackgroundHarness({
    tabs: [loadingTab, otherTab],
    configure(chrome, helpers) {
      chrome.windows.create = (options, callback) => {
        harness.calls.windows.push(options);
        callback({ id: 100, tabs: [popupTab] });
      };
      chrome.windows.update = (windowId, values, callback) => {
        focusUpdates.push({ windowId, values });
        if (values && values.focused === true && !popupPortConnected) {
          popupPortConnected = true;
          helpers.connectExtensionPagePort(popupTab, (request) => {
            popupRequests.push(request);
            if (request.action === 'openTabSwitcherFromCommand') return { ok: true };
            if (request.action === 'commitOpenTabSwitcherFromShortcutRelease') return { ok: true, committed: true };
            if (request.action === 'getOpenTabSwitcherState') return { ok: true, open: true };
            return { ok: true, open: false, advanced: false, committed: false };
          });
        }
        if (callback) callback({ id: windowId, focused: true });
      };
    }
  });
  await harness.flush();
  harness.chrome.commands.onCommand.emit('show-tab-switcher');
  await harness.flush();
  assert.equal(harness.calls.windows.length, 1);
  assert.equal(harness.calls.windows[0].focused, false, 'relay-capable page keeps focus while popup loads');
  assert.equal(focusUpdates.length, 0, 'popup must wait for its early key listener before taking focus');
  assert.equal(popupRequests.length, 0, 'panel is not opened before the popup is focused');

  await harness.message({
    action: 'notifyTabSwitcherShortcutModifierReleased',
    key: 'Alt'
  }, { tab: loadingTab });
  await harness.flush();
  assert.equal(harness.calls.activations.length, 0, 'nothing switches before the panel is ready');

  await harness.message({ action: 'switcherPopupEarlyReady' }, { tab: popupTab });
  await harness.flush();
  assert.ok(focusUpdates.some((call) => call.windowId === 100 && call.values && call.values.focused === true),
    'popup window is focused once its early key listener is ready');
  assert.ok(popupRequests.some((request) => request.action === 'openTabSwitcherFromCommand'));
  assert.equal(
    popupRequests.filter((request) => request.action === 'commitOpenTabSwitcherFromShortcutRelease').length,
    1,
    'early Alt release commits as soon as the panel opens'
  );
});

test('popup fallback is not reused across different origin windows', async () => {
  const tabWindow1 = { id: 10, windowId: 1, active: true, status: 'complete', url: 'chrome://settings/' };
  const tabWindow2 = { id: 20, windowId: 2, active: true, status: 'complete', url: 'chrome://extensions/' };
  const popupTabs = [];
  let activeCommandTab = tabWindow1;
  let popupSeq = 0;
  const h = createBackgroundHarness({
    tabs: [tabWindow1, tabWindow2],
    configure(chrome, helpers) {
      chrome.tabs.query = (query, callback) => {
        if (query && query.active === true && query.currentWindow === true) {
          callback([activeCommandTab]);
          return;
        }
        const all = [tabWindow1, tabWindow2, ...popupTabs];
        callback(all.filter((tab) => (
          (query.windowId === undefined || tab.windowId === query.windowId) &&
          (query.active === undefined || tab.active === query.active) &&
          (query.windowType === undefined || (tab.windowType || 'normal') === query.windowType)
        )));
      };
      chrome.windows.create = (options, callback) => {
        h.calls.windows.push(options);
        popupSeq += 1;
        const popupTab = {
          id: 500 + popupSeq,
          windowId: 100 + popupSeq,
          windowType: 'popup',
          active: true,
          url: POPUP_URL
        };
        popupTabs.push(popupTab);
        helpers.connectExtensionPagePort(popupTab, (request) => (
          request.action === 'openTabSwitcherFromCommand'
            ? { ok: true }
            : { ok: true, open: false, advanced: false, committed: false }
        ));
        callback({ id: popupTab.windowId, tabs: [popupTab] });
      };
    }
  });
  await h.flush();
  h.chrome.commands.onCommand.emit('show-tab-switcher');
  await h.flush();
  assert.equal(h.calls.windows.length, 1);
  activeCommandTab = tabWindow2;
  h.chrome.commands.onCommand.emit('show-tab-switcher');
  await h.flush();
  assert.equal(h.calls.windows.length, 2, 'second window must get its own popup host');
  assert.equal(h.calls.windows.every((options) => options.focused === true), true);
});

test('switcher-early captures modifier releases and announces readiness', () => {
  const listeners = {};
  const messages = [];
  let commandsCallback = null;
  const windowObj = {
    addEventListener(type, listener) {
      listeners[type] = listener;
    }
  };
  const chromeObj = {
    runtime: {
      lastError: null,
      sendMessage(message, callback) {
        messages.push(message);
        if (callback) callback({ ok: true });
      }
    },
    commands: {
      getAll(callback) {
        commandsCallback = callback;
      }
    }
  };
  const context = vm.createContext({ window: windowObj, chrome: chromeObj });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../pages/switcher-early.js'), 'utf8'), context);
  assert.ok(messages.some((message) => message.action === 'switcherPopupEarlyReady'));
  const releases = () => messages.filter((message) => message.action === 'notifyTabSwitcherShortcutModifierReleased');

  listeners.keyup({ isTrusted: true, key: 'Alt', code: 'AltLeft', altKey: false });
  assert.equal(releases().length, 1);
  assert.equal(releases()[0].key, 'Alt');

  listeners.keyup({ isTrusted: false, key: 'Alt', code: 'AltLeft', altKey: false });
  listeners.keyup({ isTrusted: true, key: 'Shift', code: 'ShiftLeft', shiftKey: false });
  listeners.keyup({ isTrusted: true, key: 'q', code: 'KeyQ', altKey: true });
  assert.equal(releases().length, 1, 'untrusted, unrelated, and still-held releases are ignored');

  listeners.keyup({ isTrusted: true, key: 'q', code: 'KeyQ', altKey: false });
  assert.equal(releases().length, 2);
  assert.equal(releases()[1].key, 'Alt');

  commandsCallback([{ name: 'show-tab-switcher', shortcut: 'Ctrl+Shift+K' }]);
  listeners.keyup({ isTrusted: true, key: 'Control', code: 'ControlLeft', ctrlKey: false });
  assert.equal(releases().length, 3);
  assert.equal(releases()[2].key, 'Control');
  listeners.keyup({ isTrusted: true, key: 'Shift', code: 'ShiftLeft', shiftKey: false });
  assert.equal(releases().length, 3, 'secondary Shift modifier is not the commit modifier');
  listeners.keyup({ isTrusted: true, key: 'k', code: 'KeyK', ctrlKey: false });
  assert.equal(releases().length, 4);
  assert.equal(releases()[3].key, 'Control');
});
