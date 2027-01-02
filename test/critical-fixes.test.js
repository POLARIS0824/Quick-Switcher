'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createBackgroundHarness } = require('./helpers/background-harness');

test('[Critical 1.1] cold SW hydration waits for storage.sync settings before pruning MRU stack and thumbnails', { timeout: 5000 }, async () => {
  const now = 100_000_000;
  const fourHoursAgo = now - 4 * 60 * 60 * 1000;
  const tabs = Array.from({ length: 35 }, (_, index) => ({
    id: index + 1,
    windowId: 1,
    active: index === 0,
    status: 'complete',
    url: `https://example.com/${index + 1}`,
    title: `Tab ${index + 1}`
  }));
  const seededSession = {
    mru_stack: {
      version: 2,
      savedAt: now - 1000,
      stack: tabs.map((tab, index) => ({
        id: tab.id,
        windowId: tab.windowId,
        url: tab.url,
        title: tab.title,
        visitedAt: now - (index + 1) * 1000
      }))
    }
  };
  for (let id = 1; id <= 20; id += 1) {
    seededSession[`thumb:${id}`] = {
      tabId: id,
      url: `https://example.com/${id}`,
      dataUrl: `data:image/webp;base64,THUMB_${id}`,
      capturedAt: fourHoursAgo,
      updatedAt: fourHoursAgo,
      status: 'ok',
      reason: 'test'
    };
  }

  const h = createBackgroundHarness({
    now,
    tabs,
    session: seededSession,
    configure(chrome, clock) {
      chrome.storage.session.get = (_keys, cb) => {
        clock.setTimeout(() => cb({ ...seededSession }), 1);
      };
      chrome.storage.sync.get = (_keys, cb) => {
        clock.setTimeout(() => cb({
          panelTabCount: 10,
          thumbnailLimit: 36,
          thumbnailTtlHours: 12
        }), 50);
      };
      clock.setTimeout(() => {
        chrome.tabs.onActivated.emit({ tabId: 2, windowId: 1 });
      }, 5);
    }
  });

  await h.tick(600);

  assert.equal(h.run('panelTabCountCache'), 10);
  assert.equal(h.run('recentTabTracker.getStackSnapshot().length'), 35);
  assert.equal(h.data.session.mru_stack.stack.length, 35);
  for (let id = 1; id <= 20; id += 1) {
    assert.ok(h.data.session[`thumb:${id}`], `thumb:${id} must not be evicted on cold wake-up`);
    assert.ok(
      h.run(`recentTabTracker.getThumbnail(${id}, "https://example.com/${id}")`),
      `in-memory thumbnail for tab ${id} must survive cold wake-up`
    );
  }
});

test('[Critical 1.2] slow session hydration and transient storage errors never overwrite or drop persisted state', { timeout: 5000 }, async () => {
  const now = 100_000_000;
  const thirtyTabs = Array.from({ length: 30 }, (_, index) => ({
    id: index + 1,
    windowId: 1,
    active: false,
    status: 'complete',
    url: `https://example.com/${index + 1}`,
    title: `Tab ${index + 1}`
  }));
  const tab99 = {
    id: 99,
    windowId: 1,
    active: true,
    status: 'complete',
    url: 'https://example.com/99',
    title: 'Tab 99'
  };
  const seededStack = {
    mru_stack: {
      version: 2,
      savedAt: now - 1000,
      stack: thirtyTabs.map((tab, index) => ({
        id: tab.id,
        windowId: tab.windowId,
        url: tab.url,
        title: tab.title,
        visitedAt: now - (index + 1) * 1000
      }))
    }
  };

  const hSlowSession = createBackgroundHarness({
    now,
    tabs: [tab99, ...thirtyTabs],
    session: seededStack,
    configure(chrome, clock) {
      chrome.storage.sync.get = (_keys, cb) => {
        clock.setTimeout(() => cb({ panelTabCount: 10 }), 5);
      };
      chrome.storage.session.get = (_keys, cb) => {
        clock.setTimeout(() => cb({ ...seededStack }), 250);
      };
      clock.setTimeout(() => {
        chrome.runtime.onMessage.emit({ action: 'reportTabVisible', at: now + 10 }, { tab: tab99 }, () => {});
      }, 10);
    }
  });

  await hSlowSession.tick(150);
  assert.equal(
    hSlowSession.writes.filter((w) => w.area === 'session').length,
    0,
    'must not overwrite session storage before initial hydration completes'
  );
  assert.equal(hSlowSession.data.session.mru_stack.stack.length, 30);

  await hSlowSession.tick(300);
  assert.equal(hSlowSession.data.session.mru_stack.stack.length, 31);
  assert.equal(hSlowSession.data.session.mru_stack.stack[0].id, 99);

  const fourHoursAgo = now - 4 * 60 * 60 * 1000;
  const thirtyFiveTabs = Array.from({ length: 35 }, (_, index) => ({
    id: index + 1,
    windowId: 1,
    active: index === 0,
    status: 'complete',
    url: `https://example.com/${index + 1}`,
    title: `Tab ${index + 1}`
  }));
  const largeSession = {
    mru_stack: {
      version: 2,
      savedAt: now - 1000,
      stack: thirtyFiveTabs.map((tab, index) => ({
        id: tab.id,
        windowId: tab.windowId,
        url: tab.url,
        title: tab.title,
        visitedAt: now - (index + 1) * 1000
      }))
    }
  };
  for (let id = 1; id <= 20; id += 1) {
    largeSession[`thumb:${id}`] = {
      tabId: id,
      url: `https://example.com/${id}`,
      dataUrl: `data:image/webp;base64,LARGE_${id}`,
      capturedAt: fourHoursAgo,
      updatedAt: fourHoursAgo,
      status: 'ok',
      reason: 'test'
    };
  }

  let syncReads = 0;
  let sessionReads = 0;
  const hErrorRetry = createBackgroundHarness({
    now,
    tabs: thirtyFiveTabs,
    session: largeSession,
    configure(chrome, clock) {
      chrome.storage.sync.get = (_keys, cb) => {
        syncReads += 1;
        if (syncReads === 1) {
          chrome.runtime.lastError = { message: 'sync unavailable' };
          cb();
          chrome.runtime.lastError = null;
          return;
        }
        cb({ panelTabCount: 10, thumbnailLimit: 36, thumbnailTtlHours: 12 });
      };
      chrome.storage.session.get = (_keys, cb) => {
        sessionReads += 1;
        if (sessionReads === 1) {
          chrome.runtime.lastError = { message: 'session read transient error' };
          cb();
          chrome.runtime.lastError = null;
          return;
        }
        clock.setTimeout(() => cb({ ...largeSession }), 1);
      };
    }
  });

  await hErrorRetry.tick(200);
  const retryLoadPromise = hErrorRetry.run('ensureTabSwitcherStateLoaded()');
  await hErrorRetry.tick(5);
  assert.equal(await retryLoadPromise, true);
  assert.equal(await hErrorRetry.run('ensureSwitcherSettingsLoaded()'), true);
  await hErrorRetry.tick(500);

  assert.equal(hErrorRetry.run('panelTabCountCache'), 10);
  assert.equal(hErrorRetry.run('recentTabTracker.getStackSnapshot().length'), 35);
  assert.equal(hErrorRetry.data.session.mru_stack.stack.length, 35);
  for (let id = 1; id <= 20; id += 1) {
    assert.ok(hErrorRetry.data.session[`thumb:${id}`], `thumb:${id} preserved across transient read errors`);
  }
});

test('[Critical 2.1] incognito skips popup creation, isolates cross-profile reuse, and cleans up closed/failed popups', { timeout: 5000 }, async () => {
  const normalNewTab = { id: 10, windowId: 1, active: true, incognito: false, status: 'complete', url: 'chrome://newtab/' };
  const normalPublic = { id: 11, windowId: 1, active: false, incognito: false, status: 'complete', url: 'https://public.example/11', title: 'Public 11' };
  const incogNewTab = { id: 70, windowId: 9, active: true, incognito: true, status: 'complete', url: 'chrome://newtab/' };
  const incogPage = { id: 71, windowId: 9, active: false, incognito: true, status: 'complete', url: 'https://private.example/b', title: 'Secret B' };
  const incogVideo = { id: 72, windowId: 9, active: true, incognito: true, status: 'complete', url: 'https://private.example/video', title: 'Secret Video' };

  let activeCommandTab = normalNewTab;
  const popupPayloads = [];
  const removedWindows = [];

  const h = createBackgroundHarness({
    tabs: [normalNewTab, normalPublic, incogNewTab, incogPage],
    configure(chrome, helpers) {
      chrome.tabs.query = (query, cb) => {
        if (query && query.active === true && query.currentWindow === true) {
          cb(activeCommandTab ? [activeCommandTab] : []);
          return;
        }
        const list = [...hTabsSnapshot(chrome)];
        cb(list.filter((tab) =>
          (query.windowId === undefined || tab.windowId === query.windowId) &&
          (query.active === undefined || tab.active === query.active) &&
          (query.windowType === undefined || (tab.windowType || 'normal') === query.windowType)
        ));
      };
      function hTabsSnapshot() {
        return [normalNewTab, normalPublic, incogNewTab, incogPage];
      }
      chrome.windows.create = (opts, cb) => {
        h.calls.windows.push(opts);
        const popupTab = {
          id: 500,
          windowId: 100,
          windowType: 'popup',
          incognito: Boolean(opts.incognito),
          url: chrome.runtime.getURL((opts && opts.url) || 'pages/switcher-host.html')
        };
        helpers.connectExtensionPagePort(popupTab, (req) => {
          if (req.action === 'openTabSwitcherFromCommand') {
            popupPayloads.push(req.context);
            return { ok: true };
          }
          return { ok: true, open: false };
        });
        cb({ id: 100, tabs: [popupTab] });
      };
      chrome.windows.remove = (windowId, cb) => {
        removedWindows.push(windowId);
        if (cb) cb();
      };
      chrome.tabs.sendMessage = (_id, _req, optionsOrCb, maybeCb) => {
        const cb = typeof optionsOrCb === 'function' ? optionsOrCb : maybeCb;
        cb({ ok: true, open: false });
      };
    }
  });

  await h.flush();
  h.chrome.commands.onCommand.emit('show-tab-switcher');
  await h.flush();
  assert.equal(h.calls.windows.length, 1);
  assert.equal(popupPayloads.length, 1);
  assert.ok(popupPayloads[0].tabs.every((t) => t.id !== 70 && t.id !== 71));

  activeCommandTab = incogNewTab;
  h.chrome.commands.onCommand.emit('show-tab-switcher');
  await h.flush();

  assert.equal(h.calls.windows.length, 1, 'incognito must never spawn an incognito popup in spanning mode');
  assert.equal(popupPayloads.length, 1, 'incognito must never reuse a normal popup window');
  assert.ok(h.calls.activations.includes(71), 'incognito falls back to incognito borrowed host');

  const popupSenderTab = {
    id: 500,
    windowId: 100,
    incognito: false,
    url: 'chrome-extension://test-extension/pages/switcher-host.html'
  };
  await h.message({
    action: 'notifyTabSwitcherPanelClosed',
    deferredCloseTabIds: [],
    fallbackTargetTabId: null
  }, { tab: popupSenderTab });
  assert.ok(removedWindows.includes(100), 'closing popup via Escape/blur removes the popup window');
  assert.equal(h.run('activeSwitcherPopupTab'), null);

  const removedFailedWindows = [];
  const hFullscreenIncog = createBackgroundHarness({
    tabs: [incogVideo, incogPage],
    configure(chrome) {
      chrome.tabs.query = (query, cb) => {
        if (query && query.active === true && query.currentWindow === true) {
          cb([incogVideo]);
          return;
        }
        cb([incogVideo, incogPage].filter((tab) =>
          (query.windowId === undefined || tab.windowId === query.windowId) &&
          (query.active === undefined || tab.active === query.active)
        ));
      };
      chrome.tabs.sendMessage = (_id, req, optionsOrCb, maybeCb) => {
        const cb = typeof optionsOrCb === 'function' ? optionsOrCb : maybeCb;
        if (req.action === 'openTabSwitcherFromCommand') {
          cb({ ok: false, reason: 'page-fullscreen' });
          return;
        }
        cb({ ok: true, open: false });
      };
      chrome.scripting.executeScript = (_opts, cb) => {
        cb([{ result: { ok: false, reason: 'page-fullscreen' } }]);
      };
    }
  });
  await hFullscreenIncog.flush();
  hFullscreenIncog.chrome.commands.onCommand.emit('show-tab-switcher');
  await hFullscreenIncog.flush();
  assert.equal(hFullscreenIncog.calls.windows.length, 0, 'incognito fullscreen skips popup fallback');
  assert.ok(hFullscreenIncog.calls.activations.includes(71), 'incognito fullscreen blind-switches to incognito MRU tab');

  const hFailedPopup = createBackgroundHarness({
    tabs: [normalNewTab, normalPublic],
    configure(chrome, helpers) {
      chrome.windows.create = (opts, cb) => {
        hFailedPopup.calls.windows.push(opts);
        const popupTab = {
          id: 501,
          windowId: 200,
          windowType: 'popup',
          incognito: false,
          url: chrome.runtime.getURL((opts && opts.url) || 'pages/switcher-host.html')
        };
        helpers.connectExtensionPagePort(popupTab, () => ({ ok: false, reason: 'popup-mount-failed' }));
        cb({ id: 200, tabs: [popupTab] });
      };
      chrome.windows.remove = (windowId, cb) => {
        removedFailedWindows.push(windowId);
        if (cb) cb();
      };
      chrome.tabs.sendMessage = (_id, _req, optionsOrCb, maybeCb) => {
        const cb = typeof optionsOrCb === 'function' ? optionsOrCb : maybeCb;
        cb({ ok: false, reason: 'popup-mount-failed' });
      };
      chrome.scripting.executeScript = (opts, cb) => {
        cb([{ result: opts.target.tabId === 11 ? { ok: true } : { ok: false, reason: 'popup-mount-failed' } }]);
      };
    }
  });
  await hFailedPopup.flush();
  hFailedPopup.chrome.commands.onCommand.emit('show-tab-switcher');
  await hFailedPopup.flush();
  assert.ok(removedFailedWindows.includes(200), 'failed popup open must clean up its popup window');
  assert.equal(hFailedPopup.run('activeSwitcherPopupTab'), null);
});

test('[Critical 2.2] incognito navigation, switches, and fallbacks never leak into debug logs or storage.local', { timeout: 5000 }, async () => {
  const incogA = { id: 70, windowId: 9, active: true, incognito: true, status: 'complete', url: 'https://secret-incognito.example/page', title: 'Secret A' };
  const incogB = { id: 71, windowId: 9, active: false, incognito: true, status: 'complete', url: 'https://secret-incognito.example/other', title: 'Secret B' };
  const normalA = { id: 10, windowId: 1, active: false, incognito: false, status: 'complete', url: 'https://public.example/home', title: 'Public' };
  let activeCommandTab = incogA;

  const h = createBackgroundHarness({
    tabs: [incogA, incogB, normalA],
    configure(chrome) {
      chrome.tabs.query = (query, cb) => {
        if (query && query.active === true && query.currentWindow === true) {
          cb([activeCommandTab]);
          return;
        }
        cb([incogA, incogB, normalA].filter((tab) =>
          (query.windowId === undefined || tab.windowId === query.windowId) &&
          (query.active === undefined || tab.active === query.active)
        ));
      };
    }
  });

  await h.flush();
  h.chrome.commands.onCommand.emit('show-tab-switcher');
  await h.flush();
  await h.message({ action: 'notifyTabSwitcherShortcutModifierReleased', key: 'Alt' }, { tab: incogA });
  await h.message({ action: 'switchToTab', tabId: 71, windowId: 9 }, { tab: incogA });
  await h.run('blindSwitchToNextMostRecentTab')(incogA, 'test');
  await h.tick(5000);

  const emptyLogs = await h.message({ action: 'getDebugLogs' });
  assert.equal(emptyLogs.ok, true);
  assert.equal(emptyLogs.logs.length, 0);
  assert.equal(h.data.local.quickswitch_debug_logs, undefined);

  activeCommandTab = { ...normalA, active: true };
  h.chrome.commands.onCommand.emit('show-tab-switcher');
  await h.tick(5000);

  const afterNormal = await h.message({ action: 'getDebugLogs' });
  assert.ok(afterNormal.logs.length > 0);
  const persisted = JSON.stringify(h.data.local);
  assert.match(persisted, /public\.example/);
  assert.doesNotMatch(persisted, /secret-incognito\.example/);
  assert.doesNotMatch(persisted, /\b70\b|\b71\b/);
});
