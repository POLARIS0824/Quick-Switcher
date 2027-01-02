'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { createBackgroundHarness } = require('./helpers/background-harness');

function createSwitchHarness(tabsList, extraConfigure) {
  const ipcCalls = [];
  const h = createBackgroundHarness({
    tabs: tabsList,
    configure(chrome, ctx) {
      const origTabsGet = chrome.tabs.get;
      const origTabsUpdate = chrome.tabs.update;
      const origWindowsUpdate = chrome.windows.update;
      const origWindowsRemove = chrome.windows.remove;

      chrome.tabs.get = (id, cb) => {
        ipcCalls.push({ method: 'tabs.get', id });
        return origTabsGet(id, cb);
      };
      chrome.tabs.update = (id, values, cb) => {
        ipcCalls.push({ method: 'tabs.update', id, values });
        return origTabsUpdate(id, values, cb);
      };
      chrome.windows.update = (id, values, cb) => {
        ipcCalls.push({ method: 'windows.update', id, values });
        return origWindowsUpdate(id, values, cb);
      };
      chrome.windows.remove = (id, cb) => {
        ipcCalls.push({ method: 'windows.remove', id });
        return origWindowsRemove(id, cb);
      };
      if (typeof extraConfigure === 'function') {
        extraConfigure(chrome, ctx, ipcCalls);
      }
    }
  });
  return { h, ipcCalls };
}

test('same-window in-page switchToTab runs 1 IPC (tabs.update), skips windows.update and tabs.get, and records recency', async () => {
  const senderTab = { id: 10, windowId: 1, active: true, url: 'https://example.com/a' };
  const targetTab = { id: 20, windowId: 1, active: false, url: 'https://example.com/b', title: 'Target B' };
  const { h, ipcCalls } = createSwitchHarness([senderTab, targetTab]);
  await h.flush();
  ipcCalls.length = 0;

  const response = await h.message(
    { action: 'switchToTab', tabId: targetTab.id, windowId: targetTab.windowId },
    { tab: senderTab }
  );
  await h.flush();

  assert.deepEqual({ ...response }, { ok: true, tabId: targetTab.id, windowId: targetTab.windowId });
  assert.equal('tab' in response, false);
  assert.deepEqual(
    ipcCalls.map((c) => c.method),
    ['tabs.update']
  );
  assert.equal(ipcCalls[0].id, targetTab.id);

  const stack = h.run('recentTabTracker.getStackSnapshot()');
  assert.equal(stack[0] && stack[0].id, targetTab.id);
});

test('cross-window in-page switchToTab focuses target window before tabs.update and skips tabs.get', async () => {
  const senderTab = { id: 10, windowId: 1, active: true, url: 'https://example.com/a' };
  const targetTab = { id: 30, windowId: 2, active: false, url: 'https://example.com/c', title: 'Target C' };
  const { h, ipcCalls } = createSwitchHarness([senderTab, targetTab]);
  await h.flush();
  ipcCalls.length = 0;

  const response = await h.message(
    { action: 'switchToTab', tabId: targetTab.id, windowId: targetTab.windowId },
    { tab: senderTab }
  );
  await h.flush();

  assert.deepEqual({ ...response }, { ok: true, tabId: targetTab.id, windowId: targetTab.windowId });
  assert.equal('tab' in response, false);
  assert.deepEqual(
    ipcCalls.map((c) => c.method),
    ['windows.update', 'tabs.update']
  );
  assert.equal(ipcCalls[0].id, targetTab.windowId);
  assert.equal(ipcCalls[1].id, targetTab.id);

  const stack = h.run('recentTabTracker.getStackSnapshot()');
  assert.equal(stack[0] && stack[0].id, targetTab.id);
});

test('popup-host switchToTab focuses target window before tabs.update, closes popup window, and skips tabs.get', async () => {
  const popupTab = {
    id: 500,
    windowId: 100,
    windowType: 'popup',
    active: true,
    url: 'chrome-extension://test-extension/pages/switcher-host.html'
  };
  const targetTab = { id: 20, windowId: 1, active: false, url: 'https://example.com/b', title: 'Target B' };
  const { h, ipcCalls } = createSwitchHarness([popupTab, targetTab]);
  await h.flush();
  ipcCalls.length = 0;

  const response = await h.message(
    { action: 'switchToTab', tabId: targetTab.id, windowId: targetTab.windowId },
    { tab: popupTab }
  );
  await h.flush();

  assert.deepEqual({ ...response }, { ok: true, tabId: targetTab.id, windowId: targetTab.windowId });
  assert.equal('tab' in response, false);
  assert.deepEqual(
    ipcCalls.map((c) => c.method),
    ['windows.update', 'tabs.update', 'windows.remove']
  );
  assert.equal(ipcCalls[0].id, targetTab.windowId);
  assert.equal(ipcCalls[1].id, targetTab.id);
  assert.equal(ipcCalls[2].id, popupTab.windowId);

  const stack = h.run('recentTabTracker.getStackSnapshot()');
  assert.equal(stack[0] && stack[0].id, targetTab.id);
});

test('switchToTab without senderTab still calls windows.update before tabs.update', async () => {
  const targetTab = { id: 20, windowId: 1, active: false, url: 'https://example.com/b' };
  const { h, ipcCalls } = createSwitchHarness([targetTab]);
  await h.flush();
  ipcCalls.length = 0;

  const response = await h.message(
    { action: 'switchToTab', tabId: targetTab.id, windowId: targetTab.windowId },
    {}
  );
  await h.flush();

  assert.deepEqual({ ...response }, { ok: true, tabId: targetTab.id, windowId: targetTab.windowId });
  assert.deepEqual(
    ipcCalls.map((c) => c.method),
    ['windows.update', 'tabs.update']
  );
});

test('switchToTab propagates tabs.update runtime.lastError without tab property or tabs.get', async () => {
  const senderTab = { id: 10, windowId: 1, active: true, url: 'https://example.com/a' };
  const targetTab = { id: 20, windowId: 1, active: false, url: 'https://example.com/b' };
  const { h, ipcCalls } = createSwitchHarness([senderTab, targetTab], (chrome) => {
    chrome.tabs.update = (id, values, cb) => {
      ipcCalls.push({ method: 'tabs.update', id, values });
      chrome.runtime.lastError = { message: 'No tab with id: 20.' };
      cb(undefined);
    };
  });
  await h.flush();
  ipcCalls.length = 0;

  const response = await h.message(
    { action: 'switchToTab', tabId: targetTab.id, windowId: targetTab.windowId },
    { tab: senderTab }
  );
  await h.flush();
  h.chrome.runtime.lastError = null;

  assert.deepEqual({ ...response }, {
    ok: false,
    tabId: targetTab.id,
    windowId: targetTab.windowId,
    reason: 'No tab with id: 20.'
  });
  assert.equal('tab' in response, false);
  assert.deepEqual(
    ipcCalls.map((c) => c.method),
    ['tabs.update']
  );
});

test('switchToTab falls back to chrome.tabs.get when focusWindowAndActivateTab resolves without tab', async () => {
  const senderTab = { id: 10, windowId: 1, active: true, url: 'https://example.com/a' };
  const targetTab = { id: 20, windowId: 1, active: false, url: 'https://example.com/b' };
  const { h, ipcCalls } = createSwitchHarness([senderTab, targetTab]);
  await h.flush();
  h.run(`
    const originalWrapper = focusWindowAndActivateTab;
    focusWindowAndActivateTab = (tabId, windowId, callback, options) => {
      return originalWrapper(tabId, windowId, callback, { ...(options || {}), includeTab: false });
    };
  `);
  ipcCalls.length = 0;

  const response = await h.message(
    { action: 'switchToTab', tabId: targetTab.id, windowId: targetTab.windowId },
    { tab: senderTab }
  );
  await h.flush();

  assert.deepEqual({ ...response }, { ok: true, tabId: targetTab.id, windowId: targetTab.windowId });
  assert.deepEqual(
    ipcCalls.map((c) => c.method),
    ['tabs.update', 'tabs.get']
  );
  const stack = h.run('recentTabTracker.getStackSnapshot()');
  assert.equal(stack[0] && stack[0].id, targetTab.id);
});
