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

test('service worker falls back to tab.favIconUrl with credentials:omit when _favicon/ fails', async () => {
  const fetchCalls = [];
  const pngBytes = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3, 4]);
  const mockFetch = async (url, init) => {
    const urlStr = String(url);
    fetchCalls.push({ url: urlStr, init });
    if (urlStr.includes('/_favicon/')) {
      return { ok: false, status: 404, headers: { get: () => null }, arrayBuffer: async () => new ArrayBuffer(0) };
    }
    if (urlStr === 'https://site.test/assets/logo.png') {
      return {
        ok: true,
        headers: { get: (k) => (String(k).toLowerCase() === 'content-type' ? 'image/png' : null) },
        arrayBuffer: async () => pngBytes.buffer
      };
    }
    throw new Error('unexpected url: ' + urlStr);
  };

  const tabA = {
    id: 101,
    windowId: 1,
    active: true,
    status: 'complete',
    url: 'https://site.test/dashboard',
    favIconUrl: 'https://site.test/assets/logo.png'
  };
  const tabB = {
    id: 102,
    windowId: 1,
    active: false,
    status: 'complete',
    url: 'https://no-icon.test/',
    favIconUrl: 'javascript:alert(1)'
  };
  const { h, getCard } = setupIntegratedFaviconHarness([tabA, tabB], mockFetch);
  await h.flush();

  h.chrome.commands.onCommand.emit('show-tab-switcher');
  await h.flush();

  const remoteCall = fetchCalls.find((c) => c.url === 'https://site.test/assets/logo.png');
  assert.ok(remoteCall, 'falls back to fetching tab.favIconUrl when _favicon/ returns 404');
  assert.equal(remoteCall.init && remoteCall.init.credentials, 'omit', 'remote fallback fetch omits credentials');
  assert.equal(
    fetchCalls.some((c) => c.url.startsWith('javascript:')),
    false,
    'non-http(s) tab.favIconUrl is never fetched'
  );

  const cardA = getCard(101);
  const cardB = getCard(102);
  assert.match(cardA.querySelector('.x-tab-switcher-title-favicon').src, /^data:image\/png;base64,/,
    'tab with remote fallback renders its real favicon in title row');
  assert.match(cardA.querySelector('.x-tab-switcher-favicon').src, /^data:image\/png;base64,/,
    'tab with remote fallback renders its real favicon in thumb fallback');
  assert.match(cardB.querySelector('.x-tab-switcher-title-favicon').src, /^data:image\/svg\+xml,/,
    'tab with genuinely unavailable favicon remains on inline SVG placeholder');
});

test('service worker detects Chrome default globe from un-typed _favicon/ response and replaces it with tab.favIconUrl', async () => {
  const defaultGlobeBytes = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, 99, 99, 99, 99]);
  const realServiceBytes = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, 7, 7, 7, 7]);
  const realSvgText = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><circle cx="8" cy="8" r="6"/></svg>';
  const realSvgBytes = Uint8Array.from(Buffer.from(realSvgText, 'utf8'));
  const fetchCalls = [];

  const mockFetch = async (url, init) => {
    const urlStr = String(url);
    fetchCalls.push({ url: urlStr, init });
    if (urlStr.includes('/_favicon/')) {
      // Simulate real Chrome _favicon/: Content-Type header is omitted (null).
      const isIndexed = urlStr.includes(encodeURIComponent('https://indexed.test/'));
      const bytes = isIndexed ? realServiceBytes : defaultGlobeBytes;
      return {
        ok: true,
        headers: { get: () => null },
        arrayBuffer: async () => bytes.buffer
      };
    }
    if (urlStr === 'https://spa.test/icon.svg') {
      return {
        ok: true,
        headers: { get: (k) => (String(k).toLowerCase() === 'content-type' ? 'text/xml; charset=utf-8' : null) },
        arrayBuffer: async () => realSvgBytes.buffer
      };
    }
    return { ok: false, status: 404, headers: { get: () => null }, arrayBuffer: async () => new ArrayBuffer(0) };
  };

  const tabSpa = {
    id: 201,
    windowId: 1,
    active: true,
    status: 'complete',
    url: 'https://spa.test/unindexed-route',
    favIconUrl: 'https://spa.test/icon.svg'
  };
  const tabIndexed = {
    id: 202,
    windowId: 1,
    active: false,
    status: 'complete',
    url: 'https://indexed.test/',
    favIconUrl: 'https://indexed.test/should-not-need-remote.png'
  };
  const { h, getCard } = setupIntegratedFaviconHarness([tabSpa, tabIndexed], mockFetch);
  await h.flush();

  h.chrome.commands.onCommand.emit('show-tab-switcher');
  await h.flush();
  await h.flush();

  // Unindexed SPA tab received default globe from _favicon/, detected it, and fell back to tab.favIconUrl SVG.
  assert.match(getCard(201).querySelector('.x-tab-switcher-title-favicon').src, /^data:image\/svg\+xml;base64,/,
    'replaces default globe with real SVG tab.favIconUrl (properly sniffed from text/xml)');
  // Indexed tab got its real icon from _favicon/ and never needed a remote fetch.
  assert.match(getCard(202).querySelector('.x-tab-switcher-title-favicon').src, /^data:image\/png;base64,/,
    'keeps real _favicon/ PNG when it does not match default globe');
  assert.equal(
    fetchCalls.some((c) => c.url === 'https://indexed.test/should-not-need-remote.png'),
    false,
    'does not make unnecessary remote fetch when _favicon/ returned a real icon'
  );
});

test('fetchFaviconAsDataUrl sniffs ICO/SVG/WebP/JPEG/GIF MIME types and rejects HTML error bodies', async () => {
  const payloads = {
    'https://mime.test/ico': { ct: 'application/octet-stream', bytes: Uint8Array.from([0x00, 0x00, 0x01, 0x00, 0x01, 0x00]) },
    'https://mime.test/svg': { ct: 'application/octet-stream', bytes: Uint8Array.from(Buffer.from('  <?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg"></svg>', 'utf8')) },
    'https://mime.test/webp': { ct: '', bytes: Uint8Array.from([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]) },
    'https://mime.test/jpg': { ct: 'binary/octet-stream', bytes: Uint8Array.from([0xFF, 0xD8, 0xFF, 0xE0]) },
    'https://mime.test/gif': { ct: '', bytes: Uint8Array.from([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]) },
    'https://mime.test/html': { ct: '', bytes: Uint8Array.from(Buffer.from('<!DOCTYPE html><html><body>404</body></html>', 'utf8')) },
    'https://mime.test/xml-non-svg': { ct: 'application/xml', bytes: Uint8Array.from(Buffer.from('<?xml version="1.0"?><error>nope</error>', 'utf8')) }
  };
  const h = createBackgroundHarness({
    fetch: async (url) => {
      const entry = payloads[String(url)];
      return {
        ok: true,
        headers: { get: (k) => (String(k).toLowerCase() === 'content-type' ? entry.ct : null) },
        arrayBuffer: async () => entry.bytes.buffer
      };
    }
  });
  await h.flush();

  assert.match(await h.run('fetchFaviconAsDataUrl')('https://mime.test/ico'), /^data:image\/x-icon;base64,/);
  assert.match(await h.run('fetchFaviconAsDataUrl')('https://mime.test/svg'), /^data:image\/svg\+xml;base64,/);
  assert.match(await h.run('fetchFaviconAsDataUrl')('https://mime.test/webp'), /^data:image\/webp;base64,/);
  assert.match(await h.run('fetchFaviconAsDataUrl')('https://mime.test/jpg'), /^data:image\/jpeg;base64,/);
  assert.match(await h.run('fetchFaviconAsDataUrl')('https://mime.test/gif'), /^data:image\/gif;base64,/);
  assert.equal(await h.run('fetchFaviconAsDataUrl')('https://mime.test/html'), '', 'rejects HTML error page even without content-type');
  assert.equal(await h.run('fetchFaviconAsDataUrl')('https://mime.test/xml-non-svg'), '', 'rejects non-SVG XML payload');
});

test('async favicon hydration falls back to executeScript when chrome.tabs.sendMessage fails', async () => {
  const vm = require('node:vm');
  const HOST_ID = '_quickswitch_tab_switcher_host_2026_unique_';
  const pngBytes = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, 42, 42]);
  let page;
  let scriptFallbackCalls = 0;

  const tabA = { id: 301, windowId: 1, active: true, status: 'complete', url: 'https://fallback-msg.test/a' };
  const tabB = { id: 302, windowId: 1, active: false, status: 'complete', url: 'https://fallback-msg.test/b' };

  const h = createBackgroundHarness({
    tabs: [tabA, tabB],
    fetch: async () => ({
      ok: true,
      headers: { get: () => 'image/png' },
      arrayBuffer: async () => pngBytes.buffer
    }),
    configure(chrome) {
      chrome.tabs.sendMessage = (tabId, request, cb) => {
        if (request && request.action === 'updateTabSwitcherFavicons') {
          chrome.runtime.lastError = { message: 'Receiving end does not exist.' };
          cb(undefined);
          chrome.runtime.lastError = null;
          return;
        }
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
          if (options.args && options.args[0] && options.args[0].action === 'updateTabSwitcherFavicons') {
            scriptFallbackCalls += 1;
          }
          page.sandbox.scriptArgs = options.args || [];
          result = vm.runInContext('(' + options.func.toString() + ')(...scriptArgs)', page.sandbox);
        }
        cb([{ result: result || { ok: true } }]);
      };
    }
  });

  page = setupPanelTestEnvironment((request, cb) => {
    h.chrome.runtime.onMessage.emit(request, { tab: tabA }, cb || (() => {}));
  }, { Date: h.context.Date, setTimeout: h.context.setTimeout, clearTimeout: h.context.clearTimeout });
  page.mockChrome.runtime.id = 'test-extension';

  await h.flush();
  h.chrome.commands.onCommand.emit('show-tab-switcher');
  await h.flush();

  const host = page.rootEl.children.find((c) => c.id === HOST_ID);
  assert.ok(host, 'panel mounted');
  assert.ok(scriptFallbackCalls >= 1, 'fell back to executeScript when tabs.sendMessage failed');
  const cards = host.shadowRoot.querySelectorAll('.x-tab-switcher-card');
  const cardA = cards.find((c) => c.dataset.tabId === '301');
  const cardB = cards.find((c) => c.dataset.tabId === '302');
  assert.match(cardA.querySelector('.x-tab-switcher-title-favicon').src, /^data:image\/png;base64,/);
  assert.match(cardB.querySelector('.x-tab-switcher-title-favicon').src, /^data:image\/png;base64,/);
});

test('partial async favicon hydration updates resolved tabs while keeping failed tabs on placeholder and invalidates cache on favIconUrl update', async () => {
  const pending = new Map();
  const mockFetch = (url) => new Promise((resolve, reject) => {
    pending.set(String(url), { resolve, reject });
  });

  const tabGood = { id: 401, windowId: 1, active: true, status: 'complete', url: 'https://good.test/' };
  const tabMissing = { id: 402, windowId: 1, active: false, status: 'complete', url: 'https://missing.test/' };
  const { h, getCard } = setupIntegratedFaviconHarness([tabGood, tabMissing], mockFetch);
  await h.flush();

  h.chrome.commands.onCommand.emit('show-tab-switcher');
  await h.flush();

  assert.match(getCard(401).querySelector('.x-tab-switcher-title-favicon').src, /^data:image\/svg\+xml,/);
  assert.match(getCard(402).querySelector('.x-tab-switcher-title-favicon').src, /^data:image\/svg\+xml,/);

  // Resolve tabGood while tabMissing fails.
  const goodKey = [...pending.keys()].find((u) => u.includes('good.test'));
  const missingKey = [...pending.keys()].find((u) => u.includes('missing.test'));
  pending.get(goodKey).resolve({
    ok: true,
    headers: { get: () => 'image/png' },
    arrayBuffer: async () => Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]).buffer
  });
  pending.get(missingKey).reject(new Error('unavailable'));
  await h.flush();

  assert.match(getCard(401).querySelector('.x-tab-switcher-title-favicon').src, /^data:image\/png;base64,/,
    'resolved tab updates immediately in partial hydration');
  assert.match(getCard(402).querySelector('.x-tab-switcher-title-favicon').src, /^data:image\/svg\+xml,/,
    'genuinely unavailable tab remains on inline SVG placeholder');

  // Empty favIconUrl during reload must not wipe cached favicon; non-empty favIconUrl update invalidates cache.
  assert.ok(h.run('getCachedFaviconDataUrl')('https://good.test/'), 'good.test is cached');
  h.chrome.tabs.onUpdated.emit(401, { favIconUrl: '' }, tabGood);
  assert.ok(h.run('getCachedFaviconDataUrl')('https://good.test/'), 'empty favIconUrl preserves cache');
  h.chrome.tabs.onUpdated.emit(401, { favIconUrl: 'https://good.test/new-icon.png' }, tabGood);
  assert.equal(h.run('getCachedFaviconDataUrl')('https://good.test/'), '', 'non-empty favIconUrl invalidates stale cache entry');
});

