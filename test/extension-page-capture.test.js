'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createBackgroundHarness } = require('./helpers/background-harness');
const HOST_ID = '_quickswitch_tab_switcher_host_2026_unique_';

function event() {
  const listeners = new Set();
  return { addListener: fn => listeners.add(fn), removeListener: fn => listeners.delete(fn),
    emit: (...args) => [...listeners].forEach(fn => fn(...args)) };
}

function extensionPage(existingHost = false, openDuringStateQuery = false) {
  const tab = { id: 10, windowId: 1, active: true, status: 'complete',
    url: 'chrome-extension://test-extension/pages/onboarding.html' };
  const h = createBackgroundHarness({ tabs: [tab] });
  const replies = [];
  const requests = new Map();
  const root = { dataset: {} };
  const window = { location: { href: tab.url }, addEventListener() {},
    setTimeout: h.context.setTimeout, clearTimeout: h.context.clearTimeout };
  let host = null;
  function createHost() {
    let visibility = 'visible';
    let priority = 'important';
    host = { id: HOST_ID, isConnected: true, dataset: {}, style: {
      getPropertyValue: () => visibility, getPropertyPriority: () => priority,
      setProperty: (_key, value, importance) => { visibility = value; priority = importance || ''; },
      removeProperty: () => { visibility = ''; priority = ''; }
    }};
    const stateKey = '_quickswitchTabSwitcherHostState_2026_unique_';
    const state = window[stateKey] || { activeHost: null, closing: false, ownedHosts: new WeakSet() };
    state.ownedHosts.add(host);
    state.activeHost = host;
    state.closing = false;
    window[stateKey] = state;
  }
  if (existingHost) createHost();
  const pagePort = { onMessage: event(), onDisconnect: event() };
  const backgroundPort = { name: 'lumno-tab-switcher-extension-page', sender: { tab, url: tab.url },
    onMessage: event(), onDisconnect: event() };
  backgroundPort.postMessage = request => {
    requests.set(request.requestId, request);
    if (openDuringStateQuery && request.action === 'setTabSwitcherCaptureVisibility' && request.hidden) createHost();
    pagePort.onMessage.emit(request);
  };
  pagePort.postMessage = response => {
    replies.push(response);
    backgroundPort.onMessage.emit(response);
  };
  const document = { documentElement: root, title: 'Guide',
    getElementById: id => id === HOST_ID ? host : null };
  const chrome = { runtime: { id: 'test-extension', onMessage: event(), connect() {
    h.chrome.runtime.onConnect.emit(backgroundPort);
    return pagePort;
  } }, tabs: { getCurrent: cb => cb(tab) } };
  const page = vm.createContext({ window, document, chrome, URL, Date: h.context.Date });
  for (const file of ['content/capture-guard.js', 'content/panel.js', 'pages/page-bridge.js']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '..', file), 'utf8'), page, { filename: file });
  }
  function getReleaseReply() {
    return replies.find(reply => {
      const request = requests.get(reply.requestId);
      return request && request.action === 'setTabSwitcherCaptureVisibility' && request.hidden === false;
    });
  }
  return { h, tab, replies, root, getReleaseReply, getHost: () => host, openPanel() {
    createHost();
    page.QuickSwitchCaptureGuard.prepareHostForDisplay(host);
  } };
}

test('extension-page capture preserves its lease and completion validity', async () => {
  const { h, tab, replies, root, getReleaseReply } = extensionPage();
  await h.flush();
  const pending = h.run('captureSwitcherThumbnailForTab')(tab, 'command-immediate');
  await h.flush();
  assert.equal(await pending, true);
  assert.equal(h.calls.captures.length, 1);
  assert.equal(h.run('recentTabTracker.getThumbnailState(10)').status, 'ok');
  const leaseReply = replies.find(reply => Number.isFinite(reply.expiresAt));
  assert.ok(leaseReply);
  assert.equal(leaseReply.hiddenExistingHost, false);
  assert.equal(getReleaseReply().captureWasActive, true);
  assert.equal(root.dataset.quickswitchCaptureToken, undefined);
});

test('a command capture atomically skips an already open extension-page panel', async () => {
  const { h, tab, replies, root, getHost } = extensionPage(true);
  await h.flush();
  assert.equal(await h.run('captureSwitcherThumbnailForTab')(tab, 'command-immediate'), false);
  assert.equal(h.calls.captures.length, 0);
  assert.ok(replies.some(reply => reply.skipped && reply.reason === 'tab-switcher-open'));
  assert.equal(getHost().style.getPropertyValue('visibility'), 'visible');
  assert.equal(getHost().style.getPropertyPriority('visibility'), 'important');
  assert.equal(root.dataset.quickswitchCaptureToken, undefined);
});

test('the extension-page bridge reports an interrupted lease and preserves the cached image', async () => {
  const { h, tab, root, getReleaseReply, getHost, openPanel } = extensionPage();
  await h.flush();
  h.run('recentTabTracker.setThumbnail')(tab.id, 'data:image/jpeg;base64,CACHED_GUIDE', h.context.Date.now(), { url: tab.url });
  let complete;
  h.chrome.tabs.captureVisibleTab = (_id, _options, callback) => { complete = callback; };
  const pending = h.run('captureSwitcherThumbnailForTab')(tab, 'command-immediate');
  await h.flush();
  assert.equal(typeof complete, 'function');
  openPanel();
  assert.equal(getHost().style.getPropertyValue('visibility'), 'visible');
  complete('data:image/jpeg;base64,PANEL_PIXELS');
  assert.equal(await pending, false);
  const release = getReleaseReply();
  assert.equal(release.ok, true);
  assert.equal(release.captureWasActive, false);
  assert.equal(release.expiresAt, null);
  assert.equal(release.skipped, false);
  assert.equal(h.run('recentTabTracker.getThumbnail')(tab.id, tab.url), 'data:image/jpeg;base64,CACHED_GUIDE');
  assert.equal(root.dataset.quickswitchCaptureToken, undefined);
});

test('extension-page capture preserves an atomic skip when a panel opens during the state query', async () => {
  const { h, tab, replies, root, getHost } = extensionPage(false, true);
  await h.flush();
  assert.equal(await h.run('captureSwitcherThumbnailForTab')(tab, 'visible'), false);
  assert.equal(h.calls.captures.length, 0);
  const skippedReply = replies.find(reply => reply.reason === 'tab-switcher-open');
  assert.ok(skippedReply);
  assert.equal(skippedReply.skipped, true);
  assert.equal(h.run('recentTabTracker.getThumbnailState(10)').status, 'missing');
  assert.equal(getHost().style.getPropertyValue('visibility'), 'visible');
  assert.equal(root.dataset.quickswitchCaptureToken, undefined);
});
