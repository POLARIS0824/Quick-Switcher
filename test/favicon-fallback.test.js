'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createBackgroundHarness } = require('./helpers/background-harness');
const { setupPanelTestEnvironment } = require('./helpers/panel-harness');

test('manifest.json does not expose _favicon/* or static assets to <all_urls>', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, '../manifest.json'), 'utf8'));
  const warEntries = Array.isArray(manifest.web_accessible_resources) ? manifest.web_accessible_resources : [];
  for (const entry of warEntries) {
    const resources = Array.isArray(entry.resources) ? entry.resources : [];
    assert.equal(
      resources.some((res) => String(res).includes('_favicon')),
      false,
      '_favicon/* must never be web-accessible'
    );
    assert.equal(
      entry.use_dynamic_url,
      true,
      'any remaining web_accessible_resources entry must enable use_dynamic_url'
    );
  }
  assert.ok(Array.isArray(manifest.permissions) && manifest.permissions.includes('favicon'),
    'favicon permission remains enabled for the background service worker');
});

for (const incognito of [true, false]) {
  test(`a broken inline favicon falls back to the inline SVG placeholder (incognito=${incognito})`, () => {
    const tab = {
      id: 70, windowId: 7, incognito, active: true, status: 'complete',
      url: 'https://example.test/path?query=value', favIconUrl: 'data:image/png;base64,AAAA'
    };
    const other = { id: 71, windowId: 7, incognito, url: 'https://other.test/' };
    const background = createBackgroundHarness({ tabs: [tab, other] });
    const items = background.run('getRecentTabsForSwitcher')([tab, other], tab.id, incognito);
    assert.equal(items[0].faviconRetryUrl, '');

    const panel = setupPanelTestEnvironment();
    panel.mockChrome.runtime.getURL = background.chrome.runtime.getURL;
    assert.equal(panel.sandbox.window._quickswitch_toggleTabSwitcher_2026_unique_({
      tabs: items, currentTabId: tab.id, selectedIndex: 1
    }).ok, true);
    const host = panel.rootEl.children.find(el => el.id === '_quickswitch_tab_switcher_host_2026_unique_');
    const card = host.shadowRoot.querySelectorAll('.x-tab-switcher-card')
      .find(el => el.dataset.tabId === String(tab.id));
    const img = card.querySelector('.x-tab-switcher-favicon');
    assert.equal(img.src, tab.favIconUrl);

    img.dispatchEvent({ type: 'error' });

    assert.match(img.src, /^data:image\/svg\+xml,/, 'falls back directly to inline SVG data URI');
    assert.doesNotMatch(img.src, /_favicon|chrome-extension:/, 'never falls back to web-accessible extension URLs');
  });
}

test('service worker proxies _favicon/ and own extension icon into bounded cached data URIs asynchronously', async () => {
  const fetched = [];
  const faviconMessages = [];
  const mockFetch = async (url) => {
    const urlStr = String(url);
    fetched.push(urlStr);
    const bytes = urlStr.includes('assets/icon-32.png')
      ? Uint8Array.from([1, 2, 3, 4])
      : Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]);
    return {
      ok: true,
      headers: { get: (k) => (String(k).toLowerCase() === 'content-type' ? 'image/png' : null) },
      arrayBuffer: async () => bytes.buffer
    };
  };

  const tabA = { id: 1, windowId: 1, active: true, status: 'complete', url: 'https://example.test/a' };
  const tabExt = { id: 2, windowId: 1, active: false, status: 'complete', url: 'chrome-extension://test-extension/pages/onboarding.html' };
  const h = createBackgroundHarness({
    tabs: [tabA, tabExt],
    fetch: mockFetch,
    configure(chrome) {
      const origSendMessage = chrome.tabs.sendMessage;
      chrome.tabs.sendMessage = (tabId, payload, cb) => {
        if (payload && payload.action === 'updateTabSwitcherFavicons') {
          faviconMessages.push({ tabId, payload });
        }
        origSendMessage(tabId, payload, cb);
      };
    }
  });
  await h.flush();

  h.chrome.commands.onCommand.emit('show-tab-switcher');
  await h.flush();

  const toggleCall = h.calls.injections.find(
    (call) => Array.isArray(call.args) && call.args[0] && Array.isArray(call.args[0].tabs)
  );
  assert.ok(toggleCall, 'switcher payload was delivered via executeScript');
  const payloadTabs = toggleCall.args[0].tabs;
  const itemA = payloadTabs.find((t) => t.id === 1);
  const itemExt = payloadTabs.find((t) => t.id === 2);
  assert.equal(itemA.favIconUrl, '', 'cold open does not block waiting for uncached web favicon');
  assert.equal(itemExt.favIconUrl, '', 'cold open does not block waiting for uncached extension icon');
  assert.equal(itemA.faviconRetryUrl, '');
  assert.equal(itemExt.faviconRetryUrl, '');
  assert.equal(fetched.length, 2);

  const hydratedUpdates = faviconMessages.flatMap((entry) => entry.payload.updates || []);
  const hydratedA = hydratedUpdates.find((u) => u.tabId === 1);
  const hydratedExt = hydratedUpdates.find((u) => u.tabId === 2);
  assert.ok(hydratedA, 'normal web tab receives async hydrated favicon update');
  assert.ok(hydratedExt, 'own extension page receives async hydrated icon update');
  assert.match(hydratedA.favIconUrl, /^data:image\/png;base64,/, 'normal web tab receives proxied data URI');
  assert.match(hydratedExt.favIconUrl, /^data:image\/png;base64,/, 'own extension page receives proxied icon-32 data URI');

  // Second resolution should hit the in-memory cache immediately without re-fetching.
  const secondItems = h.run('getRecentTabsForSwitcher')([tabA, tabExt], 1, false);
  assert.match(secondItems.find((t) => t.id === 1).favIconUrl, /^data:image\/png;base64,/, 'cached web favicon is attached immediately');
  assert.match(secondItems.find((t) => t.id === 2).favIconUrl, /^data:image\/png;base64,/, 'cached extension icon is attached immediately');
  await h.run('resolveFaviconsForSwitcherItems')(secondItems, [tabA, tabExt], false);
  assert.equal(fetched.length, 2, 'cached favicons are reused without additional fetches');

  // Verify bounded LRU cache size limit.
  const maxEntries = h.run('FAVICON_CACHE_MAX_ENTRIES');
  for (let i = 0; i < maxEntries + 20; i += 1) {
    h.run('setCachedFaviconDataUrl')(`https://lru.test/${i}`, `data:image/png;base64,AA==`);
  }
  assert.equal(h.run('faviconDataUrlCache.size'), maxEntries, 'favicon cache size is strictly bounded');
});

test('transient fetch failures and timeouts fall back cleanly without blocking switcher open', async () => {
  const tabFail = { id: 10, windowId: 1, active: true, status: 'complete', url: 'https://fail.test/' };
  const tabSlow = { id: 11, windowId: 1, active: false, status: 'complete', url: 'https://slow.test/' };
  const h = createBackgroundHarness({
    tabs: [tabFail, tabSlow],
    fetch: (url) => {
      if (String(url).includes('fail.test')) {
        return Promise.reject(new Error('network error'));
      }
      // Never resolves to simulate a stalled fetch
      return new Promise(() => {});
    }
  });
  await h.flush();

  const items = h.run('getRecentTabsForSwitcher')([tabFail, tabSlow], 10, false);
  const resolvePromise = h.run('resolveFaviconsForSwitcherItems')(items, [tabFail, tabSlow], false, { timeoutMs: 50 });
  await h.tick(60);
  await resolvePromise;

  assert.equal(items[0].favIconUrl, '', 'failed fetch falls back to empty favIconUrl (panel renders inline placeholder)');
  assert.equal(items[1].favIconUrl, '', 'timed-out fetch does not block and falls back to empty favIconUrl');
});

function setupIntegratedFaviconHarness(tabs, fetchImpl) {
  const vm = require('node:vm');
  const HOST_ID = '_quickswitch_tab_switcher_host_2026_unique_';
  const sentMessages = [];
  let page;
  const activeTab = tabs.find((t) => t.active) || tabs[0];

  const h = createBackgroundHarness({
    tabs,
    fetch: fetchImpl,
    configure(chrome) {
      chrome.tabs.sendMessage = (tabId, request, cb) => {
        sentMessages.push({ tabId, request });
        const response = page.sandbox.window._quickswitch_handleTabSwitcherHostMessage_2026_unique_(request);
        cb(response);
      };
      chrome.scripting.executeScript = (options, cb) => {
        if (options.files) {
          for (const file of options.files) {
            vm.runInContext(fs.readFileSync(path.join(__dirname, '..', file), 'utf8'), page.sandbox);
          }
        }
        let result;
        if (options.func) {
          page.sandbox.scriptArgs = options.args || [];
          result = vm.runInContext('(' + options.func.toString() + ')(...scriptArgs)', page.sandbox);
        }
        cb([{ result: result || { ok: true } }]);
      };
    }
  });

  page = setupPanelTestEnvironment((request, cb) => {
    h.chrome.runtime.onMessage.emit(request, { tab: activeTab }, cb || (() => {}));
  }, { Date: h.context.Date, setTimeout: h.context.setTimeout, clearTimeout: h.context.clearTimeout });
  page.mockChrome.runtime.id = 'test-extension';

  const getHost = () => page.rootEl.children.find((child) => child.id === HOST_ID);
  const getCard = (tabId) => {
    const host = getHost();
    if (!host || !host.shadowRoot) return null;
    return host.shadowRoot.querySelectorAll('.x-tab-switcher-card')
      .find((el) => el.dataset.tabId === String(tabId)) || null;
  };

  return { h, page, sentMessages, getHost, getCard };
}

test('panel opens immediately without waiting for slow favicon fetches and hydrates asynchronously', async () => {
  const pendingFetches = new Map();
  const mockFetch = (url) => new Promise((resolve) => {
    pendingFetches.set(String(url), resolve);
  });

  const cachedTab = { id: 1, windowId: 1, active: true, status: 'complete', url: 'https://cached.test/page' };
  const slowTab = { id: 2, windowId: 1, active: false, status: 'complete', url: 'https://slow.test/page' };
  const { h, getHost, getCard } = setupIntegratedFaviconHarness([cachedTab, slowTab], mockFetch);
  await h.flush();

  const cachedDataUrl = 'data:image/png;base64,CACHED123';
  h.run('setCachedFaviconDataUrl')('https://cached.test/page', cachedDataUrl);

  // Trigger panel open while slow.test favicon fetch is still pending.
  h.chrome.commands.onCommand.emit('show-tab-switcher');
  await h.flush();

  assert.ok(getHost(), 'panel mounts immediately without awaiting slow favicon fetch');
  assert.equal(pendingFetches.size, 1, 'only uncached tab triggers a background favicon fetch');

  const cachedCard = getCard(1);
  const slowCard = getCard(2);
  assert.equal(cachedCard.querySelector('.x-tab-switcher-title-favicon').src, cachedDataUrl,
    'cached tab renders cached data URI immediately on open');
  assert.equal(cachedCard.querySelector('.x-tab-switcher-favicon').src, cachedDataUrl,
    'cached tab fallback renders cached data URI immediately on open');
  assert.match(slowCard.querySelector('.x-tab-switcher-title-favicon').src, /^data:image\/svg\+xml,/,
    'uncached tab renders inline SVG placeholder immediately on open');
  assert.match(slowCard.querySelector('.x-tab-switcher-favicon').src, /^data:image\/svg\+xml,/,
    'uncached tab fallback renders inline SVG placeholder immediately on open');

  // Resolve the slow fetch after the panel is already open.
  const pngBytes = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const [resolveSlowFetch] = pendingFetches.values();
  resolveSlowFetch({
    ok: true,
    headers: { get: (k) => (String(k).toLowerCase() === 'content-type' ? 'image/png' : null) },
    arrayBuffer: async () => pngBytes.buffer
  });
  await h.flush();

  assert.match(slowCard.querySelector('.x-tab-switcher-title-favicon').src, /^data:image\/png;base64,/,
    'title favicon hydrates asynchronously when background fetch resolves');
  assert.match(slowCard.querySelector('.x-tab-switcher-favicon').src, /^data:image\/png;base64,/,
    'fallback favicon hydrates asynchronously when background fetch resolves');
});

test('late favicon responses are safely ignored after panel close or session change', async () => {
  const pendingFetches = [];
  const mockFetch = (url) => new Promise((resolve) => {
    pendingFetches.push({ url: String(url), resolve });
  });

  const tab1 = { id: 10, windowId: 1, active: true, status: 'complete', url: 'https://first.test/' };
  const tab2 = { id: 20, windowId: 1, active: false, status: 'complete', url: 'https://second.test/' };
  const { h, page, sentMessages, getHost, getCard } = setupIntegratedFaviconHarness([tab1, tab2], mockFetch);
  await h.flush();

  // Open session 1.
  h.chrome.commands.onCommand.emit('show-tab-switcher');
  await h.flush();
  assert.ok(getHost(), 'session 1 panel opened');
  assert.equal(pendingFetches.length, 2, 'session 1 started background fetches');

  // Close panel via Escape before fetches resolve.
  page.mockWindow.dispatchWindowEvent({
    type: 'keydown',
    key: 'Escape',
    isTrusted: true,
    preventDefault() {},
    stopPropagation() {}
  });
  await h.flush();

  const messagesBeforeLateResolve = sentMessages.filter((m) => m.request && m.request.action === 'updateTabSwitcherFavicons').length;

  // Now resolve the first fetch while panel is closing/closed.
  const pngBytes = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]);
  pendingFetches[0].resolve({
    ok: true,
    headers: { get: (k) => (String(k).toLowerCase() === 'content-type' ? 'image/png' : null) },
    arrayBuffer: async () => pngBytes.buffer
  });
  await h.flush();

  const messagesAfterCloseResolve = sentMessages.filter((m) => m.request && m.request.action === 'updateTabSwitcherFavicons').length;
  assert.equal(messagesAfterCloseResolve, messagesBeforeLateResolve,
    'background does not push late favicon updates after panel closes');

  // Finish fade-out so host is removed, then open session 2.
  await h.tick(200);
  assert.equal(getHost(), undefined, 'session 1 host removed after fade-out');

  h.chrome.commands.onCommand.emit('show-tab-switcher');
  await h.flush();
  const session2Host = getHost();
  assert.ok(session2Host, 'session 2 panel opened');

  // Direct stale-session message delivered to panel host is rejected cleanly.
  const staleRes = page.sandbox.window._quickswitch_handleTabSwitcherHostMessage_2026_unique_({
    action: 'updateTabSwitcherFavicons',
    sessionId: 1,
    updates: [{ tabId: 20, url: 'https://second.test/', favIconUrl: 'data:image/png;base64,STALE' }]
  });
  assert.equal(staleRes.ok, false);
  assert.equal(staleRes.reason, 'session-mismatch');
  assert.match(getCard(20).querySelector('.x-tab-switcher-title-favicon').src, /^data:image\/svg\+xml,/,
    'stale session update does not mutate session 2 card');

  // Non-data:image/* URL is rejected even with matching session.
  const unsafeRes = page.sandbox.window._quickswitch_handleTabSwitcherHostMessage_2026_unique_({
    action: 'updateTabSwitcherFavicons',
    updates: [{ tabId: 20, url: 'https://second.test/', favIconUrl: 'chrome-extension://test-extension/_favicon/?pageUrl=https://second.test/' }]
  });
  assert.equal(unsafeRes.ok, true);
  assert.equal(unsafeRes.updatedCount, 0);
  assert.match(getCard(20).querySelector('.x-tab-switcher-title-favicon').src, /^data:image\/svg\+xml,/,
    'non-data:image/* favicon URL is ignored by panel');
});

test('incognito tabs never fetch or receive async favicons', async () => {
  const fetched = [];
  const mockFetch = async (url) => {
    fetched.push(String(url));
    return {
      ok: true,
      headers: { get: () => 'image/png' },
      arrayBuffer: async () => Uint8Array.from([137, 80, 78, 71]).buffer
    };
  };

  const incTab1 = { id: 30, windowId: 2, incognito: true, active: true, status: 'complete', url: 'https://secret-one.test/' };
  const incTab2 = { id: 31, windowId: 2, incognito: true, active: false, status: 'complete', url: 'https://secret-two.test/' };
  const { h, sentMessages, getHost, getCard } = setupIntegratedFaviconHarness([incTab1, incTab2], mockFetch);
  await h.flush();

  h.chrome.commands.onCommand.emit('show-tab-switcher');
  await h.flush();

  assert.ok(getHost(), 'incognito panel opened');
  assert.equal(fetched.length, 0, 'incognito panel must never call fetch for favicons');
  assert.equal(
    sentMessages.some((m) => m.request && m.request.action === 'updateTabSwitcherFavicons'),
    false,
    'incognito panel must never receive updateTabSwitcherFavicons messages'
  );
  assert.match(getCard(30).querySelector('.x-tab-switcher-title-favicon').src, /^data:image\/svg\+xml,/);
  assert.match(getCard(31).querySelector('.x-tab-switcher-title-favicon').src, /^data:image\/svg\+xml,/);
});
