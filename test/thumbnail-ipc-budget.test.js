'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createBackgroundHarness } = require('./helpers/background-harness');
const QUICK_SWITCH_THUMBNAILS = require('../background/thumbnails.js');
const RECENT_TAB_SWITCHER = require('../background/recent-tab-switcher.js');

function createInstrumentedHarness(tabs, extraConfigure) {
  const counts = {
    tabsGet: 0,
    tabsQuery: 0,
    tabsSendMessage: 0,
    executeScript: 0,
    captureVisibleTab: 0
  };
  const resetCounts = () => {
    for (const key of Object.keys(counts)) counts[key] = 0;
  };
  const totalIpc = () =>
    counts.tabsGet +
    counts.tabsQuery +
    counts.tabsSendMessage +
    counts.executeScript +
    counts.captureVisibleTab;

  const h = createBackgroundHarness({
    tabs,
    configure(chrome, helpers) {
      const origGet = chrome.tabs.get;
      const origQuery = chrome.tabs.query;
      const origSendMessage = chrome.tabs.sendMessage;
      const origExecuteScript = chrome.scripting.executeScript;
      const origCapture = chrome.tabs.captureVisibleTab;

      chrome.tabs.get = (id, cb) => {
        counts.tabsGet += 1;
        return origGet(id, cb);
      };
      chrome.tabs.query = (query, cb) => {
        counts.tabsQuery += 1;
        return origQuery(query, cb);
      };
      chrome.tabs.sendMessage = (id, payload, ...rest) => {
        counts.tabsSendMessage += 1;
        return origSendMessage(id, payload, ...rest);
      };
      chrome.scripting.executeScript = (options, cb) => {
        counts.executeScript += 1;
        return origExecuteScript(options, cb);
      };
      chrome.tabs.captureVisibleTab = (winId, opts, cb) => {
        counts.captureVisibleTab += 1;
        return origCapture(winId, opts, cb);
      };

      if (typeof extraConfigure === 'function') {
        extraConfigure(chrome, helpers, counts);
      }
    }
  });

  return { h, counts, resetCounts, totalIpc };
}

test('normal-tab thumbnail capture stays within <= 6 IPC calls with 0 sendMessage misses', async () => {
  const tab = { id: 10, windowId: 1, active: true, status: 'complete', url: 'https://example.com/normal' };
  const { h, counts, resetCounts, totalIpc } = createInstrumentedHarness([tab]);
  await h.flush();
  resetCounts();

  assert.equal(h.run('panelInjectedTabIds.has(10)'), false);
  const ok = await h.run('captureSwitcherThumbnailForTab')(tab, 'visible');
  assert.equal(ok, true);
  assert.ok(h.run('recentTabTracker.getThumbnail(10, "https://example.com/normal")'));

  assert.equal(counts.tabsGet, 1, 'expected 1 tabs.get call');
  assert.equal(counts.executeScript, 2, 'expected 2 scripting.executeScript calls (acquire + release)');
  assert.equal(counts.tabsQuery, 2, 'expected 2 tabs.query calls (before + after capture)');
  assert.equal(counts.captureVisibleTab, 1, 'expected 1 tabs.captureVisibleTab call');
  assert.equal(counts.tabsSendMessage, 0, 'expected 0 tabs.sendMessage calls on uninjected tab');
  assert.ok(totalIpc() <= 6, `expected <= 6 total IPC calls, got ${totalIpc()}`);
});

test('panel-injected tab thumbnail capture stays within <= 6 IPC calls with 0 executeScript calls', async () => {
  const tab = { id: 10, windowId: 1, active: true, status: 'complete', url: 'https://example.com/injected' };
  const { h, counts, resetCounts, totalIpc } = createInstrumentedHarness([tab]);
  await h.flush();
  h.run('panelInjectedTabIds.add(10)');
  resetCounts();

  const ok = await h.run('captureSwitcherThumbnailForTab')(tab, 'visible');
  assert.equal(ok, true);
  assert.ok(h.run('recentTabTracker.getThumbnail(10, "https://example.com/injected")'));

  assert.equal(counts.tabsGet, 1, 'expected 1 tabs.get call');
  assert.equal(counts.tabsSendMessage, 2, 'expected 2 tabs.sendMessage calls (acquire + release)');
  assert.equal(counts.tabsQuery, 2, 'expected 2 tabs.query calls (before + after capture)');
  assert.equal(counts.captureVisibleTab, 1, 'expected 1 tabs.captureVisibleTab call');
  assert.equal(counts.executeScript, 0, 'expected 0 scripting.executeScript calls on panel-injected tab');
  assert.ok(totalIpc() <= 6, `expected <= 6 total IPC calls, got ${totalIpc()}`);
});

test('stale panelInjectedTabIds entry evicts on sendMessage failure and avoids future misses', async () => {
  const tab = { id: 10, windowId: 1, active: true, status: 'complete', url: 'https://example.com/stale' };
  const { h, counts, resetCounts, totalIpc } = createInstrumentedHarness([tab], (chrome) => {
    const wrappedExecuteScript = chrome.scripting.executeScript;
    chrome.scripting.executeScript = (options, cb) => {
      const prevError = chrome.runtime.lastError;
      chrome.runtime.lastError = null;
      const result = wrappedExecuteScript(options, cb);
      chrome.runtime.lastError = prevError;
      return result;
    };
    chrome.tabs.sendMessage = (_id, _payload, optionsOrCb, maybeCb) => {
      const cb = typeof optionsOrCb === 'function' ? optionsOrCb : maybeCb;
      counts.tabsSendMessage += 1;
      chrome.runtime.lastError = { message: 'Could not establish connection. Receiving end does not exist.' };
      cb(undefined);
      chrome.runtime.lastError = null;
    };
  });
  await h.flush();
  h.run('panelInjectedTabIds.add(10)');
  resetCounts();

  const firstOk = await h.run('captureSwitcherThumbnailForTab')(tab, 'visible');
  assert.equal(firstOk, true);
  assert.equal(h.run('panelInjectedTabIds.has(10)'), false, 'failed sendMessage must evict stale tabId');
  assert.equal(counts.tabsSendMessage, 1, 'only the first acquire should attempt sendMessage before eviction');
  assert.equal(counts.executeScript, 2, 'acquire fallback and release should both use executeScript');

  await h.tick(700);
  resetCounts();
  const secondOk = await h.run('captureSwitcherThumbnailForTab')(tab, 'visible');
  assert.equal(secondOk, true);
  assert.equal(counts.tabsSendMessage, 0, 'subsequent capture must skip sendMessage after eviction');
  assert.equal(counts.executeScript, 2);
  assert.ok(totalIpc() <= 6, `expected <= 6 total IPC calls after eviction, got ${totalIpc()}`);
});

test('10 normal tab switches stay within <= 60 total capture IPC calls', async () => {
  const tabs = Array.from({ length: 10 }, (_, idx) => ({
    id: 10 + idx,
    windowId: 1,
    active: idx === 0,
    status: 'complete',
    url: `https://example.com/tab-${idx}`
  }));
  const { h, counts, resetCounts, totalIpc } = createInstrumentedHarness(tabs);
  await h.flush();
  resetCounts();

  for (let idx = 0; idx < tabs.length; idx += 1) {
    for (const candidate of tabs) {
      h.tabs.set(candidate.id, { ...candidate, active: candidate.id === tabs[idx].id });
    }
    const ok = await h.run('captureSwitcherThumbnailForTab')({ ...tabs[idx], active: true }, 'visible');
    assert.equal(ok, true, `tab ${tabs[idx].id} capture should succeed`);
    await h.tick(700);
  }

  assert.equal(counts.tabsGet, 10);
  assert.equal(counts.executeScript, 20);
  assert.equal(counts.tabsQuery, 20);
  assert.equal(counts.captureVisibleTab, 10);
  assert.equal(counts.tabsSendMessage, 0);
  assert.ok(totalIpc() <= 60, `expected <= 60 total IPC calls across 10 captures, got ${totalIpc()}`);
});

test('verifyCapturedTabStillActive falls back to tabs.get when tabs.query is unavailable', async () => {
  const tab = { id: 10, windowId: 1, active: true, status: 'complete', url: 'https://example.com/no-query' };
  const tracker = RECENT_TAB_SWITCHER.createRecentTabTracker({ shouldIncludeTab: () => true });
  tracker.recordTab(tab);

  let getCalls = 0;
  const chromeApi = {
    runtime: { lastError: null },
    tabs: {
      get(id, cb) {
        getCalls += 1;
        cb(id === 10 ? { ...tab } : undefined);
      },
      captureVisibleTab(_winId, _opts, cb) {
        cb('data:image/jpeg;base64,FALLBACK_IMAGE');
      }
    }
  };

  const pipeline = QUICK_SWITCH_THUMBNAILS.createThumbnailPipeline({
    chromeApi,
    tracker,
    getResolvedTabUrl: (t) => (t && t.url) || '',
    shouldTrackSwitcherTab: (t) => Boolean(t && typeof t.id === 'number' && t.url),
    setTabSwitcherCaptureVisibility: () => Promise.resolve({
      ok: true,
      expiresAt: Date.now() + 2000,
      hiddenExistingHost: false,
      captureWasActive: true
    }),
    postTabSwitcherThumbnailUpdate: () => Promise.resolve(false),
    schedulePersistState: () => {},
    isTabSwitcherOpeningForCapture: () => false
  });

  const ok = await pipeline.captureSwitcherThumbnailForTab(tab, 'visible');
  assert.equal(ok, true);
  assert.equal(getCalls, 3, 'initial get + before/after fallback gets when tabs.query is unavailable');
  assert.equal(tracker.getThumbnail(10, 'https://example.com/no-query'), 'data:image/jpeg;base64,FALLBACK_IMAGE');
});
