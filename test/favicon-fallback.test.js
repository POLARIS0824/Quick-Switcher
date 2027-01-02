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
  const openMessages = [];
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
      chrome.tabs.sendMessage = (tabId, payload, ...rest) => {
        if (payload && payload.action === 'updateTabSwitcherFavicons') {
          faviconMessages.push({ tabId, payload });
        }
        if (payload && payload.action === 'openTabSwitcherFromCommand') {
          openMessages.push({ tabId, payload });
        }
        origSendMessage(tabId, payload, ...rest);
      };
    }
  });
  await h.flush();

  h.chrome.commands.onCommand.emit('show-tab-switcher');
  await h.flush();

  const openPayload = openMessages[0] && openMessages[0].payload && openMessages[0].payload.context;
  const toggleCall = h.calls.injections.find(
    (call) => Array.isArray(call.args) && call.args[0] && Array.isArray(call.args[0].tabs)
  );
  const deliveredContext = openPayload || (toggleCall && toggleCall.args[0]);
  assert.ok(deliveredContext, 'switcher payload was delivered to host tab');
  const payloadTabs = deliveredContext.tabs;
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

function setupIntegratedFaviconHarness(tabs, fetchImpl, extraOptions = {}) {
  const vm = require('node:vm');
  const HOST_ID = '_quickswitch_tab_switcher_host_2026_unique_';
  const sentMessages = [];
  let page;
  const activeTab = tabs.find((t) => t.active) || tabs[0];

  const h = createBackgroundHarness({
    ...extraOptions,
    tabs,
    fetch: fetchImpl,
    configure(chrome) {
      chrome.tabs.sendMessage = (tabId, request, optionsOrCb, maybeCb) => {
        const cb = typeof optionsOrCb === 'function' ? optionsOrCb : maybeCb;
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
      chrome.tabs.sendMessage = (tabId, request, optionsOrCb, maybeCb) => {
        const cb = typeof optionsOrCb === 'function' ? optionsOrCb : maybeCb;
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

test('getRemoteFaviconFallbackUrl restricts remote fallback to same-origin public URLs and rejects loopback/private/link-local hosts', async () => {
  const h = createBackgroundHarness();
  await h.flush();
  const getRemote = h.run('getRemoteFaviconFallbackUrl');

  // Valid same-origin public URLs are allowed.
  assert.equal(
    getRemote({ url: 'https://public.example/app/page', favIconUrl: 'https://public.example/favicon.ico' }),
    'https://public.example/favicon.ico'
  );
  assert.equal(
    getRemote({ url: 'http://public.example/page', favIconUrl: 'http://public.example/icon.png' }),
    'http://public.example/icon.png'
  );
  assert.equal(
    getRemote({ url: 'https://172.15.0.1/page', favIconUrl: 'https://172.15.0.1/favicon.ico' }),
    'https://172.15.0.1/favicon.ico',
    'public IPv4 just outside 172.16.0.0/12 is allowed on same origin'
  );
  assert.equal(
    getRemote({ url: 'https://172.32.0.1/page', favIconUrl: 'https://172.32.0.1/favicon.ico' }),
    'https://172.32.0.1/favicon.ico',
    'public IPv4 just above 172.16.0.0/12 is allowed on same origin'
  );

  // Cross-origin, protocol downgrade, and embedded credentials are rejected.
  const rejectedCrossOriginCases = [
    { url: 'https://public.example/', favIconUrl: 'https://other.example/favicon.ico' },
    { url: 'https://public.example/', favIconUrl: 'https://cdn.public.example/favicon.ico' },
    { url: 'https://public.example/', favIconUrl: 'https://public.example:8443/favicon.ico' },
    { url: 'https://public.example/', favIconUrl: 'http://public.example/favicon.ico' },
    { url: 'https://public.example/', favIconUrl: 'https://user:pass@public.example/favicon.ico' },
    { url: 'https://public.example/', favIconUrl: 'javascript:alert(1)' },
    { url: 'https://public.example/', favIconUrl: 'file:///etc/passwd' },
    { url: 'https://public.example/', favIconUrl: 'data:image/png;base64,AAAA' },
    { url: 'https://public.example/', favIconUrl: 'https://public.example/favicon.ico', incognito: true }
  ];
  for (const tab of rejectedCrossOriginCases) {
    assert.equal(getRemote(tab), '', `expected rejected remote URL for ${tab.url} -> ${tab.favIconUrl}`);
  }

  // Loopback, RFC1918 private, link-local, unspecified, IPv6 local, and IPv4-mapped IPv6 hosts are rejected
  // both cross-origin and same-origin.
  const blockedHosts = [
    'http://localhost/favicon.ico',
    'http://localhost./favicon.ico',
    'http://admin.localhost:8080/favicon.ico',
    'http://127.0.0.1/favicon.ico',
    'http://127.255.255.254:9000/favicon.ico',
    'http://10.0.0.1/favicon.ico',
    'http://172.16.0.1/favicon.ico',
    'http://172.31.255.254/favicon.ico',
    'http://192.168.1.1/favicon.ico',
    'http://169.254.169.254/latest/meta-data/',
    'http://0.0.0.0/favicon.ico',
    'http://[::1]/favicon.ico',
    'http://[::]/favicon.ico',
    'http://[fc00::1]/favicon.ico',
    'http://[fd12:3456::1]/favicon.ico',
    'http://[fe80::1]/favicon.ico',
    'http://[::ffff:127.0.0.1]/favicon.ico',
    'http://[::ffff:169.254.169.254]/favicon.ico',
    'http://[::ffff:10.0.0.1]/favicon.ico',
    'http://[0:0:0:0:0:ffff:192.168.0.1]/favicon.ico'
  ];
  for (const blockedUrl of blockedHosts) {
    assert.equal(
      getRemote({ url: 'https://untrusted-site.test/', favIconUrl: blockedUrl }),
      '',
      `cross-origin blocked host rejected: ${blockedUrl}`
    );
    assert.equal(
      getRemote({ url: blockedUrl, favIconUrl: blockedUrl }),
      '',
      `same-origin private/loopback host rejected: ${blockedUrl}`
    );
  }
});

test('fetchFaviconResult sets redirect:error on remote fetches and enforces Content-Length and streaming 256 KiB caps', async () => {
  const seenInits = [];
  let contentLengthBodyRead = false;
  let contentLengthBodyCanceled = false;
  let streamChunksRead = 0;
  let streamCanceled = false;
  let abortCalled = false;

  const h = createBackgroundHarness({
    fetch: async (url, init) => {
      const urlStr = String(url);
      seenInits.push({ url: urlStr, init });
      if (init && init.signal) {
        init.signal.addEventListener('abort', () => {
          abortCalled = true;
        });
      }
      if (urlStr === 'https://cap.test/content-length-too-large') {
        return {
          ok: true,
          headers: {
            get: (k) => {
              const lower = String(k).toLowerCase();
              if (lower === 'content-type') return 'image/png';
              if (lower === 'content-length') return String(300 * 1024);
              return null;
            }
          },
          body: {
            cancel: () => { contentLengthBodyCanceled = true; return Promise.resolve(); },
            getReader: () => ({
              read: async () => {
                contentLengthBodyRead = true;
                return { done: true };
              }
            })
          },
          arrayBuffer: async () => {
            contentLengthBodyRead = true;
            return new ArrayBuffer(300 * 1024);
          }
        };
      }
      if (urlStr === 'https://cap.test/chunked-too-large') {
        // 8 chunks x 64 KiB = 512 KiB; limit is 256 KiB (4 chunks).
        // Reading must stop immediately on chunk 5 (320 KiB) without reading chunks 6..8.
        const chunk = new Uint8Array(64 * 1024);
        chunk.set([0x89, 0x50, 0x4E, 0x47], 0);
        return {
          ok: true,
          headers: {
            get: (k) => (String(k).toLowerCase() === 'content-type' ? 'image/png' : null)
          },
          body: {
            getReader: () => ({
              read: async () => {
                if (streamChunksRead >= 8) {
                  return { done: true };
                }
                streamChunksRead += 1;
                return { done: false, value: chunk };
              },
              cancel: () => {
                streamCanceled = true;
                return Promise.resolve();
              },
              releaseLock() {}
            })
          }
        };
      }
      if (urlStr === 'https://cap.test/chunked-valid') {
        const chunks = [
          Uint8Array.from([0x89, 0x50, 0x4E, 0x47]),
          Uint8Array.from([0x0D, 0x0A, 0x1A, 0x0A])
        ];
        let idx = 0;
        return {
          ok: true,
          headers: { get: () => null },
          body: {
            getReader: () => ({
              read: async () => (idx < chunks.length ? { done: false, value: chunks[idx++] } : { done: true }),
              cancel: () => Promise.resolve(),
              releaseLock() {}
            })
          }
        };
      }
      if (urlStr === 'https://cap.test/arraybuffer-too-large') {
        return {
          ok: true,
          headers: { get: (k) => (String(k).toLowerCase() === 'content-type' ? 'image/png' : null) },
          arrayBuffer: async () => new ArrayBuffer(256 * 1024 + 1)
        };
      }
      throw new Error('unexpected url: ' + urlStr);
    }
  });
  h.context.AbortController = AbortController;
  await h.flush();

  const fetchAsDataUrl = h.run('fetchFaviconAsDataUrl');

  // 1. Content-Length > 256 KiB rejected before reading body.
  assert.equal(await fetchAsDataUrl('https://cap.test/content-length-too-large', { remote: true }), '');
  assert.equal(contentLengthBodyRead, false, 'must not read body when Content-Length exceeds 256 KiB');
  assert.equal(contentLengthBodyCanceled, true, 'cancels body stream when Content-Length exceeds 256 KiB');
  assert.equal(seenInits[0].init.credentials, 'omit');
  assert.equal(seenInits[0].init.redirect, 'error');

  // 2. Chunked stream exceeding 256 KiB stops immediately, cancels reader, and aborts controller.
  abortCalled = false;
  assert.equal(await fetchAsDataUrl('https://cap.test/chunked-too-large', { remote: true }), '');
  assert.equal(streamChunksRead, 5, 'stops reading as soon as accumulated bytes exceed 256 KiB');
  assert.equal(streamCanceled, true, 'cancels stream reader when byte cap is exceeded');
  assert.equal(abortCalled, true, 'aborts fetch controller when byte cap is exceeded');

  // 3. Valid multi-chunk stream under cap succeeds and sniffs PNG magic bytes.
  assert.match(await fetchAsDataUrl('https://cap.test/chunked-valid', { remote: true }), /^data:image\/png;base64,/);

  // 4. Fallback path without response.body still enforces 256 KiB cap.
  assert.equal(await fetchAsDataUrl('https://cap.test/arraybuffer-too-large', { remote: true }), '');
});

test('sniffFaviconMimeType fails closed on unknown application/octet-stream and headerless plaintext bodies', async () => {
  const payloads = {
    'https://spoof.test/octet': {
      ct: 'application/octet-stream',
      bytes: Uint8Array.from(Buffer.from('internal secret plaintext response', 'utf8'))
    },
    'https://spoof.test/binary': {
      ct: 'binary/octet-stream',
      bytes: Uint8Array.from([0x11, 0x22, 0x33, 0x44, 0x55, 0x66])
    },
    'https://spoof.test/headerless': {
      ct: '',
      bytes: Uint8Array.from(Buffer.from('{"token":"secret"}', 'utf8'))
    }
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

  const fetchAsDataUrl = h.run('fetchFaviconAsDataUrl');
  assert.equal(await fetchAsDataUrl('https://spoof.test/octet', { remote: true }), '',
    'rejects plaintext application/octet-stream instead of spoofing image/png');
  assert.equal(await fetchAsDataUrl('https://spoof.test/binary', { remote: true }), '',
    'rejects unknown binary/octet-stream instead of spoofing image/png');
  assert.equal(await fetchAsDataUrl('https://spoof.test/headerless', { remote: true }), '',
    'rejects headerless non-image payload instead of spoofing image/png');
});

test('end-to-end loopback canary verification: blocks direct SSRF, 302 redirect SSRF, oversized streaming, and octet-stream spoofing', async () => {
  const http = require('node:http');
  const hits = {
    directCanary: 0,
    redirectHop: 0,
    redirectCanary: 0,
    oversized: 0,
    nonImage: 0
  };
  const server = http.createServer((req, res) => {
    if (req.url === '/ssrf-direct-canary') {
      hits.directCanary += 1;
      res.writeHead(200, { 'Content-Type': 'image/png' });
      res.end(Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]));
      return;
    }
    if (req.url === '/redirect-hop') {
      hits.redirectHop += 1;
      res.writeHead(302, { Location: '/ssrf-redirect-canary' });
      res.end();
      return;
    }
    if (req.url === '/ssrf-redirect-canary') {
      hits.redirectCanary += 1;
      res.writeHead(200, { 'Content-Type': 'image/png' });
      res.end(Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]));
      return;
    }
    if (req.url === '/oversized-body') {
      hits.oversized += 1;
      res.writeHead(200, { 'Content-Type': 'image/png' });
      const chunk = Buffer.alloc(64 * 1024, 0x41);
      chunk[0] = 0x89; chunk[1] = 0x50; chunk[2] = 0x4E; chunk[3] = 0x47;
      for (let i = 0; i < 8; i += 1) {
        res.write(chunk);
      }
      res.end();
      return;
    }
    if (req.url === '/non-image-octet-stream') {
      hits.nonImage += 1;
      res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
      res.end('TOP_SECRET_INTERNAL_RESPONSE');
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;

  try {
    const defaultGlobeBytes = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, 99, 99, 99, 99]);
    const tabs = [
      { id: 501, windowId: 1, active: true, status: 'complete', url: 'https://untrusted-site.test/?fresh=1', favIconUrl: `${base}/ssrf-direct-canary` },
      { id: 502, windowId: 1, active: false, status: 'complete', url: 'https://untrusted-site.test/?fresh=2', favIconUrl: `${base}/redirect-hop` },
      { id: 503, windowId: 1, active: false, status: 'complete', url: 'https://untrusted-site.test/?fresh=3', favIconUrl: `${base}/oversized-body` },
      { id: 504, windowId: 1, active: false, status: 'complete', url: 'https://untrusted-site.test/?fresh=4', favIconUrl: `${base}/non-image-octet-stream` }
    ];
    const hybridFetch = async (url, init) => {
      const urlStr = String(url);
      if (urlStr.includes('/_favicon/')) {
        return {
          ok: true,
          headers: { get: () => null },
          arrayBuffer: async () => defaultGlobeBytes.buffer
        };
      }
      return globalThis.fetch(url, init);
    };
    const { h, getCard } = setupIntegratedFaviconHarness(tabs, hybridFetch);
    h.context.AbortController = AbortController;
    await h.flush();

    h.chrome.commands.onCommand.emit('show-tab-switcher');
    await h.flush();
    await new Promise((resolve) => setTimeout(resolve, 50));
    await h.flush();

    // Cross-origin untrusted tabs never reach the local 127.0.0.1 server at all.
    assert.equal(hits.directCanary, 0, 'direct loopback SSRF canary receives 0 hits');
    assert.equal(hits.redirectHop, 0, 'cross-origin redirect hop receives 0 hits');
    assert.equal(hits.redirectCanary, 0, 'redirect loopback SSRF canary receives 0 hits');
    assert.equal(hits.oversized, 0, 'cross-origin oversized endpoint receives 0 hits');
    assert.equal(hits.nonImage, 0, 'cross-origin non-image endpoint receives 0 hits');

    // Also verify defense-in-depth directly on fetchFaviconAsDataUrl(..., { remote: true })
    // against the live HTTP server for redirects, oversized streaming, and octet-stream spoofing.
    const fetchAsDataUrl = h.run('fetchFaviconAsDataUrl');

    assert.equal(await fetchAsDataUrl(`${base}/redirect-hop`, { remote: true }), '',
      '302 redirect is rejected with redirect:error');
    assert.equal(hits.redirectCanary, 0, '302 redirect target is never fetched');

    assert.equal(await fetchAsDataUrl(`${base}/oversized-body`, { remote: true }), '',
      '512 KiB chunked response is rejected by streaming byte cap');

    assert.equal(await fetchAsDataUrl(`${base}/non-image-octet-stream`, { remote: true }), '',
      'plaintext application/octet-stream is not hydrated as data:image/png');

    const defaultGlobeDataUrl = `data:image/png;base64,${Buffer.from(defaultGlobeBytes).toString('base64')}`;
    const canaryPngDataUrl = `data:image/png;base64,${Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]).toString('base64')}`;
    for (const tab of tabs) {
      const card = getCard(tab.id);
      assert.ok(card, `card ${tab.id} rendered`);
      const src = card.querySelector('.x-tab-switcher-title-favicon').src;
      assert.notEqual(src, canaryPngDataUrl, `tab ${tab.id} must never hydrate loopback canary PNG`);
      assert.equal(src, defaultGlobeDataUrl, `tab ${tab.id} stays on local _favicon/ response without remote SSRF hydration`);
    }
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

test('negative cache suppresses repeated failing favicon fetches across Alt+Q opens and re-enables fetching after TTL expiry', async () => {
  const pngBytes = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, 5, 6, 7, 8]);
  let serviceFetches = 0;
  let remoteFetches = 0;
  let failingSitesRecovered = false;

  const mockFetch = async (url) => {
    const urlStr = String(url);
    if (urlStr.includes('/_favicon/')) {
      serviceFetches += 1;
      if (urlStr.includes(encodeURIComponent('https://healthy.test/')) || failingSitesRecovered) {
        return {
          ok: true,
          headers: { get: (k) => (String(k).toLowerCase() === 'content-type' ? 'image/png' : null) },
          arrayBuffer: async () => pngBytes.buffer
        };
      }
      return { ok: false, status: 404, headers: { get: () => null }, arrayBuffer: async () => new ArrayBuffer(0) };
    }
    remoteFetches += 1;
    if (failingSitesRecovered) {
      return {
        ok: true,
        headers: { get: (k) => (String(k).toLowerCase() === 'content-type' ? 'image/png' : null) },
        arrayBuffer: async () => pngBytes.buffer
      };
    }
    return { ok: false, status: 404, headers: { get: () => null }, arrayBuffer: async () => new ArrayBuffer(0) };
  };

  const tabs = [
    { id: 601, windowId: 1, active: true, status: 'complete', url: 'https://healthy.test/home', favIconUrl: 'https://healthy.test/favicon.ico' },
    { id: 602, windowId: 1, active: false, status: 'complete', url: 'https://broken-1.test/a', favIconUrl: 'https://broken-1.test/favicon.ico' },
    { id: 603, windowId: 1, active: false, status: 'complete', url: 'https://broken-2.test/b', favIconUrl: 'https://broken-2.test/favicon.ico' },
    { id: 604, windowId: 1, active: false, status: 'complete', url: 'https://broken-3.test/c', favIconUrl: 'https://broken-3.test/favicon.ico' },
    { id: 605, windowId: 1, active: false, status: 'complete', url: 'https://broken-4.test/d', favIconUrl: 'https://broken-4.test/favicon.ico' }
  ];

  const { h, page, getCard } = setupIntegratedFaviconHarness(tabs, mockFetch);
  await h.flush();

  const openAndCloseSwitcher = async () => {
    h.chrome.commands.onCommand.emit('show-tab-switcher');
    await h.flush();
    page.mockWindow.dispatchWindowEvent({
      type: 'keydown',
      key: 'Escape',
      isTrusted: true,
      preventDefault() {},
      stopPropagation() {}
    });
    await h.flush();
    await h.tick(200);
  };

  // 5 repeated Alt+Q opens: only the first open should fetch the 1 healthy + 4 failing tabs.
  for (let i = 0; i < 5; i += 1) {
    await openAndCloseSwitcher();
  }

  assert.equal(serviceFetches, 5, 'only 5 _favicon/ fetches across 5 Alt+Q opens');
  assert.equal(remoteFetches, 4, 'only 4 remote fallback fetches across 5 Alt+Q opens');
  assert.equal(h.run('faviconDataUrlCache.size'), 1, 'only healthy tab is stored in positive cache');
  assert.equal(h.run('faviconNegativeCache.size'), 4, '4 failing tabs are stored in negative cache');

  // Just before TTL expiry (5 minutes total; 1000ms already elapsed during 5 close ticks), fetches stay suppressed.
  const ttlMs = h.run('FAVICON_NEGATIVE_CACHE_TTL_MS');
  await h.tick(ttlMs - 2000);
  await openAndCloseSwitcher();
  assert.equal(serviceFetches, 5, 'negative cache still suppresses fetches before TTL expiry');
  assert.equal(remoteFetches, 4, 'remote fallback remains suppressed before TTL expiry');

  // After TTL expires, lazy deletion re-enables fetching and hydrates recovered icons.
  failingSitesRecovered = true;
  await h.tick(2000);
  h.chrome.commands.onCommand.emit('show-tab-switcher');
  await h.flush();

  assert.equal(serviceFetches, 9, 'expired negative entries re-enable _favicon/ fetches');
  assert.equal(h.run('faviconNegativeCache.size'), 0, 'expired entries are lazily deleted and replaced by positive entries');
  assert.equal(h.run('faviconDataUrlCache.size'), 5, 'recovered tabs are now cached positively');
  for (const tab of tabs) {
    assert.match(
      getCard(tab.id).querySelector('.x-tab-switcher-title-favicon').src,
      /^data:image\/png;base64,/,
      `tab ${tab.id} hydrates after TTL expiry and recovery`
    );
  }
});

test('canonical favIconUrl deduplicates fetches and cache entries across 10 same-origin tabs while hydrating all tabs', async () => {
  const pngBytes = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, 9, 8, 7, 6]);
  let serviceFetches = 0;
  let remoteFetches = 0;

  // Scenario B1: _favicon/ returns real icon; 10 same-origin tabs share one favIconUrl.
  const makeTabs = (prefix) => Array.from({ length: 10 }, (_, i) => ({
    id: 700 + i,
    windowId: 1,
    active: i === 0,
    status: 'complete',
    url: `https://${prefix}.test/repo/pull/${i + 1}`,
    favIconUrl: `https://${prefix}.test/favicon.ico`
  }));

  const tabsB1 = makeTabs('same-origin');
  const { h, getCard } = setupIntegratedFaviconHarness(tabsB1, async (url) => {
    const urlStr = String(url);
    if (urlStr.includes('/_favicon/')) {
      serviceFetches += 1;
      return {
        ok: true,
        headers: { get: (k) => (String(k).toLowerCase() === 'content-type' ? 'image/png' : null) },
        arrayBuffer: async () => pngBytes.buffer
      };
    }
    remoteFetches += 1;
    return { ok: false, status: 404, headers: { get: () => null }, arrayBuffer: async () => new ArrayBuffer(0) };
  }, { settings: { panelTabCount: 10 } });
  await h.flush();

  h.chrome.commands.onCommand.emit('show-tab-switcher');
  await h.flush();

  assert.equal(serviceFetches, 1, '10 same-origin tabs sharing one favIconUrl execute only 1 _favicon/ fetch');
  assert.equal(remoteFetches, 0, 'no remote fallback needed when _favicon/ succeeds');
  assert.equal(h.run('faviconDataUrlCache.size'), 1, 'only 1 entry is stored in faviconDataUrlCache');
  assert.ok(
    h.run('getCachedFaviconDataUrl')('https://same-origin.test/favicon.ico'),
    'cache entry is keyed by canonical favIconUrl'
  );
  for (const tab of tabsB1) {
    assert.match(
      getCard(tab.id).querySelector('.x-tab-switcher-title-favicon').src,
      /^data:image\/png;base64,/,
      `tab ${tab.id} receives hydrated favicon`
    );
  }

  // Scenario B2: resolveFaviconsForSwitcherItems with _favicon/ failing and remote fallback succeeding.
  let b2ServiceFetches = 0;
  let b2RemoteFetches = 0;
  const tabsB2 = makeTabs('fallback-origin');
  const h2 = createBackgroundHarness({
    tabs: tabsB2,
    settings: { panelTabCount: 10 },
    fetch: async (url) => {
      const urlStr = String(url);
      if (urlStr.includes('/_favicon/')) {
        b2ServiceFetches += 1;
        return { ok: false, status: 404, headers: { get: () => null }, arrayBuffer: async () => new ArrayBuffer(0) };
      }
      b2RemoteFetches += 1;
      return {
        ok: true,
        headers: { get: (k) => (String(k).toLowerCase() === 'content-type' ? 'image/png' : null) },
        arrayBuffer: async () => pngBytes.buffer
      };
    }
  });
  await h2.flush();

  const itemsB2 = h2.run('getRecentTabsForSwitcher')(tabsB2, tabsB2[0].id, false);
  await h2.run('resolveFaviconsForSwitcherItems')(itemsB2, tabsB2, false);

  assert.equal(b2ServiceFetches, 1, 'resolveFaviconsForSwitcherItems deduplicates _favicon/ fetches to 1');
  assert.equal(b2RemoteFetches, 1, 'resolveFaviconsForSwitcherItems deduplicates remote fallback fetches to 1');
  assert.equal(h2.run('faviconDataUrlCache.size'), 1, 'stores 1 canonical entry in faviconDataUrlCache');
  for (const item of itemsB2) {
    assert.match(item.favIconUrl, /^data:image\/png;base64,/, `item ${item.id} is populated with resolved favicon`);
  }

  // Verify fallback cache key when favIconUrl is absent or ineligible, and own extension icon key.
  const getTarget = h2.run('getSwitcherFaviconFetchTarget');
  assert.equal(
    getTarget({ id: 1, url: 'https://no-fav.test/path?q=1' }).cacheKey,
    'https://no-fav.test/path?q=1',
    'falls back to resolved page URL when favIconUrl is absent'
  );
  const crossOriginTarget = getTarget({
    id: 2,
    url: 'https://cross.test/page',
    favIconUrl: ' HTTPS://CDN.OTHER.TEST/icon.png '
  });
  assert.equal(
    crossOriginTarget.cacheKey,
    'https://cdn.other.test/icon.png',
    'uses normalized cross-origin HTTP(S) favIconUrl as cacheKey'
  );
  assert.equal(
    crossOriginTarget.fallbackFetchUrl,
    '',
    'keeps fallbackFetchUrl empty for cross-origin favIconUrl'
  );
  const credentialedTarget = getTarget({
    id: 4,
    url: 'https://cred.test/page',
    favIconUrl: 'https://user:pass@cdn.other.test/icon.png'
  });
  assert.equal(
    credentialedTarget.cacheKey,
    'https://cred.test/page',
    'falls back to resolved page URL when favIconUrl contains credentials'
  );
  assert.equal(credentialedTarget.fallbackFetchUrl, '', 'keeps fallbackFetchUrl empty for credentialed favIconUrl');
  const nonHttpTarget = getTarget({
    id: 5,
    url: 'https://nonhttp.test/page',
    favIconUrl: 'chrome://favicon/https://nonhttp.test/'
  });
  assert.equal(
    nonHttpTarget.cacheKey,
    'https://nonhttp.test/page',
    'falls back to resolved page URL when favIconUrl is non-HTTP(S)'
  );
  assert.equal(nonHttpTarget.fallbackFetchUrl, '', 'keeps fallbackFetchUrl empty for non-HTTP(S) favIconUrl');
  assert.equal(
    getTarget({ id: 3, url: 'chrome-extension://test-extension/pages/onboarding.html' }).cacheKey,
    h2.run('OWN_EXTENSION_ICON_CACHE_KEY'),
    'keeps OWN_EXTENSION_ICON_CACHE_KEY for own extension pages'
  );
});

test('negative cache is LRU-bounded separately and does not evict healthy icons from faviconDataUrlCache', async () => {
  const h = createBackgroundHarness({
    fetch: async () => ({ ok: false, status: 404, headers: { get: () => null }, arrayBuffer: async () => new ArrayBuffer(0) })
  });
  await h.flush();

  const maxPositive = h.run('FAVICON_CACHE_MAX_ENTRIES');
  const maxNegative = h.run('FAVICON_NEGATIVE_CACHE_MAX_ENTRIES');
  for (let i = 0; i < maxPositive; i += 1) {
    h.run('setCachedFaviconDataUrl')(`https://healthy-${i}.test/favicon.ico`, `data:image/png;base64,AA${i}`);
  }
  assert.equal(h.run('faviconDataUrlCache.size'), maxPositive);

  for (let i = 0; i < maxNegative + 25; i += 1) {
    await h.run('fetchAndCacheFaviconDataUrl')(
      `https://failing-${i}.test/favicon.ico`,
      `chrome-extension://test-extension/_favicon/?pageUrl=https%3A%2F%2Ffailing-${i}.test%2F&size=32`,
      ''
    );
  }

  assert.equal(h.run('faviconNegativeCache.size'), maxNegative, 'negative cache size is strictly bounded to 128');
  assert.equal(h.run('faviconDataUrlCache.size'), maxPositive, 'negative cache entries never evict positive cache entries');
  assert.equal(
    h.run('getCachedFaviconDataUrl')('https://healthy-0.test/favicon.ico'),
    'data:image/png;base64,AA0',
    'oldest healthy icon in positive cache remains intact'
  );
});

test('incognito tabs never read, write, or invalidate positive or negative favicon caches', async () => {
  let fetchCount = 0;
  const h = createBackgroundHarness({
    fetch: async () => {
      fetchCount += 1;
      return { ok: false, status: 404, headers: { get: () => null }, arrayBuffer: async () => new ArrayBuffer(0) };
    }
  });
  await h.flush();

  const sharedPageUrl = 'https://shared.test/page';
  const sharedFavIconUrl = 'https://shared.test/favicon.ico';
  h.run('setCachedFaviconDataUrl')(sharedFavIconUrl, 'data:image/png;base64,NORMAL');
  h.run('setNegativeFaviconCacheEntry')('https://neg.test/favicon.ico');

  const incTab = {
    id: 801,
    windowId: 2,
    incognito: true,
    active: true,
    status: 'complete',
    url: sharedPageUrl,
    favIconUrl: sharedFavIconUrl
  };
  assert.equal(h.run('buildSwitcherTabFavicon')(incTab, sharedPageUrl), '', 'incognito tab does not read positive cache');
  assert.equal(await h.run('resolveSwitcherTabFaviconDataUrl')(incTab, sharedPageUrl), '', 'incognito tab does not fetch');
  assert.equal(fetchCount, 0, 'no fetch invoked for incognito tab');

  // tabs.onUpdated on incognito tab must not invalidate normal positive or negative cache entries.
  h.chrome.tabs.onUpdated.emit(801, { favIconUrl: sharedFavIconUrl }, incTab);
  assert.equal(
    h.run('getCachedFaviconDataUrl')(sharedFavIconUrl),
    'data:image/png;base64,NORMAL',
    'incognito favIconUrl update does not invalidate positive cache'
  );
  h.chrome.tabs.onUpdated.emit(801, { url: 'https://neg.test/page' }, {
    ...incTab,
    url: 'https://neg.test/page',
    favIconUrl: 'https://neg.test/favicon.ico'
  });
  assert.equal(
    h.run('hasFreshNegativeFaviconCacheEntry')('https://neg.test/favicon.ico'),
    true,
    'incognito url update does not invalidate negative cache'
  );
});

test('tabs.onUpdated invalidates positive and negative caches appropriately for favIconUrl and url updates', async () => {
  let fetchCalls = 0;
  const pngBytes = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3, 4]);
  const h = createBackgroundHarness({
    fetch: async () => {
      fetchCalls += 1;
      return {
        ok: true,
        headers: { get: (k) => (String(k).toLowerCase() === 'content-type' ? 'image/png' : null) },
        arrayBuffer: async () => pngBytes.buffer
      };
    }
  });
  await h.flush();

  const tab = {
    id: 901,
    windowId: 1,
    incognito: false,
    active: true,
    status: 'complete',
    url: 'https://updates.test/page',
    favIconUrl: 'https://updates.test/icon.png'
  };

  // Seed both positive and negative entries for page URL and canonical favIconUrl.
  h.run('setCachedFaviconDataUrl')('https://updates.test/page', 'data:image/png;base64,PAGE');
  h.run('setCachedFaviconDataUrl')('https://updates.test/icon.png', 'data:image/png;base64,ICON');
  h.run('setNegativeFaviconCacheEntry')('https://updates.test/page');
  h.run('setNegativeFaviconCacheEntry')('https://updates.test/icon.png');

  // 1. Empty favIconUrl during reload must preserve existing positive entries.
  h.chrome.tabs.onUpdated.emit(901, { favIconUrl: '' }, tab);
  assert.equal(h.run('getCachedFaviconDataUrl')('https://updates.test/page'), 'data:image/png;base64,PAGE');
  assert.equal(h.run('getCachedFaviconDataUrl')('https://updates.test/icon.png'), 'data:image/png;base64,ICON');

  // 2. Non-empty favIconUrl clears BOTH positive and negative entries for resolved page URL and normalized favIconUrl.
  h.chrome.tabs.onUpdated.emit(901, { favIconUrl: ' HTTPS://UPDATES.TEST/icon.png ' }, tab);
  assert.equal(h.run('getCachedFaviconDataUrl')('https://updates.test/page'), '', 'positive entry for page URL cleared');
  assert.equal(h.run('getCachedFaviconDataUrl')('https://updates.test/icon.png'), '', 'positive entry for favIconUrl cleared');
  assert.equal(h.run('hasFreshNegativeFaviconCacheEntry')('https://updates.test/page'), false, 'negative entry for page URL cleared');
  assert.equal(h.run('hasFreshNegativeFaviconCacheEntry')('https://updates.test/icon.png'), false, 'negative entry for favIconUrl cleared');

  // 3. Changed changeInfo.url clears negative entries for new resolved URL and tab.favIconUrl so navigation retries immediately,
  // while keeping positive entries intact.
  const navTab = {
    id: 902,
    windowId: 1,
    incognito: false,
    active: true,
    status: 'loading',
    url: 'https://nav.test/new-page',
    favIconUrl: 'https://nav.test/favicon.ico'
  };
  h.run('setCachedFaviconDataUrl')('https://other-positive.test/favicon.ico', 'data:image/png;base64,KEEP');
  h.run('setNegativeFaviconCacheEntry')('https://nav.test/new-page');
  h.run('setNegativeFaviconCacheEntry')('https://nav.test/favicon.ico');

  h.chrome.tabs.onUpdated.emit(902, { url: 'https://nav.test/new-page' }, navTab);
  assert.equal(h.run('hasFreshNegativeFaviconCacheEntry')('https://nav.test/new-page'), false, 'negative entry for navigated page URL cleared');
  assert.equal(h.run('hasFreshNegativeFaviconCacheEntry')('https://nav.test/favicon.ico'), false, 'negative entry for navigated tab.favIconUrl cleared');
  assert.equal(h.run('getCachedFaviconDataUrl')('https://other-positive.test/favicon.ico'), 'data:image/png;base64,KEEP', 'unrelated positive entry preserved');

  // Verify navigation can retry immediately after negative entry was cleared.
  const dataUrl = await h.run('resolveSwitcherTabFaviconDataUrl')(navTab, navTab.url);
  assert.match(dataUrl, /^data:image\/png;base64,/, 'navigation retries and hydrates immediately after negative cache invalidation');
  assert.equal(fetchCalls, 1);
});

for (const tabCount of [5, 10]) {
  test(`cross-origin CDN favIconUrl deduplicates fetches, cache entries, and IPCs across ${tabCount} tabs and hits cache on new routes`, async () => {
    const pngBytes = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, 42, 42, 42, 42]);
    const cdnFavIconUrl = 'https://github.githubassets.com/favicons/favicon.svg';
    let serviceFetches = 0;
    let remoteFetches = 0;

    const initialTabs = Array.from({ length: tabCount }, (_, i) => ({
      id: 1000 + i,
      windowId: 1,
      active: i === 0,
      status: 'complete',
      url: `https://github.com/org/repo/pull/${i + 1}`,
      favIconUrl: cdnFavIconUrl
    }));

    const { h, page, sentMessages, getCard } = setupIntegratedFaviconHarness(initialTabs, async (url) => {
      const urlStr = String(url);
      if (urlStr.includes('/_favicon/')) {
        serviceFetches += 1;
        return {
          ok: true,
          headers: { get: (k) => (String(k).toLowerCase() === 'content-type' ? 'image/png' : null) },
          arrayBuffer: async () => pngBytes.buffer
        };
      }
      remoteFetches += 1;
      return { ok: false, status: 404, headers: { get: () => null }, arrayBuffer: async () => new ArrayBuffer(0) };
    }, { settings: { panelTabCount: tabCount } });
    await h.flush();

    h.chrome.commands.onCommand.emit('show-tab-switcher');
    await h.flush();
    await h.flush();

    const firstOpenFaviconIpcs = sentMessages.filter((m) => m.request && m.request.action === 'updateTabSwitcherFavicons');
    assert.equal(serviceFetches, 1, `first open executes 1 _favicon/ fetch for ${tabCount} shared CDN tabs`);
    assert.equal(remoteFetches, 0, 'cross-origin CDN favIconUrl never triggers remote network fetches');
    assert.equal(h.run('faviconDataUrlCache.size'), 1, 'stores exactly 1 cache entry for shared cross-origin CDN favIconUrl');
    assert.ok(h.run('getCachedFaviconDataUrl')(cdnFavIconUrl), 'cache entry is keyed by normalized cross-origin favIconUrl');
    assert.equal(firstOpenFaviconIpcs.length, 1, 'hydrates all shared CDN tabs in 1 batched IPC');
    assert.equal(firstOpenFaviconIpcs[0].request.updates.length, tabCount, 'batched IPC includes all tab updates');
    for (const tab of initialTabs) {
      assert.match(
        getCard(tab.id).querySelector('.x-tab-switcher-title-favicon').src,
        /^data:image\/png;base64,/,
        `tab ${tab.id} receives hydrated favicon on first open`
      );
    }

    // Close panel and replace tab URLs with brand-new routes on the same CDN-backed site.
    page.mockWindow.dispatchWindowEvent({
      type: 'keydown',
      key: 'Escape',
      isTrusted: true,
      preventDefault() {},
      stopPropagation() {}
    });
    await h.flush();
    await h.tick(200);
    const messagesBeforeSecondOpen = sentMessages.filter((m) => m.request && m.request.action === 'updateTabSwitcherFavicons').length;

    initialTabs.forEach((tab, i) => {
      const updated = {
        ...tab,
        url: `https://github.com/org/repo/issues/${i + 101}`,
        favIconUrl: cdnFavIconUrl
      };
      h.tabs.set(tab.id, updated);
    });

    h.chrome.commands.onCommand.emit('show-tab-switcher');
    await h.flush();
    await h.flush();

    const secondOpenFaviconIpcs = sentMessages.filter((m) => m.request && m.request.action === 'updateTabSwitcherFavicons').length - messagesBeforeSecondOpen;
    assert.equal(serviceFetches, 1, 'second open on new routes executes 0 additional _favicon/ fetches');
    assert.equal(remoteFetches, 0, 'second open executes 0 remote fetches');
    assert.equal(secondOpenFaviconIpcs, 0, 'second open sends 0 updateTabSwitcherFavicons IPCs (all cached immediately)');
    for (const tab of initialTabs) {
      assert.match(
        getCard(tab.id).querySelector('.x-tab-switcher-title-favicon').src,
        /^data:image\/png;base64,/,
        `tab ${tab.id} renders cached favicon immediately on second open`
      );
    }
  });
}

test('default globe from _favicon/ does not poison shared cross-origin favIconUrl cache key', async () => {
  const defaultGlobeBytes = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, 99, 99, 99, 99]);
  const realIconBytes = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, 7, 7, 7, 7]);
  const sharedCdnFavIconUrl = 'https://cdn.example.test/assets/favicon.png';
  let remoteFetches = 0;
  let serviceFetchesForSite = 0;

  const h = createBackgroundHarness({
    fetch: async (url) => {
      const urlStr = String(url);
      if (urlStr.includes('/_favicon/')) {
        if (urlStr.includes('quickswitch-default-favicon-probe.invalid')) {
          return {
            ok: true,
            headers: { get: () => null },
            arrayBuffer: async () => defaultGlobeBytes.buffer
          };
        }
        serviceFetchesForSite += 1;
        const isIndexed = urlStr.includes(encodeURIComponent('https://app.example.test/indexed'));
        return {
          ok: true,
          headers: { get: () => null },
          arrayBuffer: async () => (isIndexed ? realIconBytes : defaultGlobeBytes).buffer
        };
      }
      remoteFetches += 1;
      return { ok: false, status: 404, headers: { get: () => null }, arrayBuffer: async () => new ArrayBuffer(0) };
    }
  });
  await h.flush();

  const unindexedTab = {
    id: 1101,
    windowId: 1,
    active: true,
    status: 'complete',
    url: 'https://app.example.test/unindexed',
    favIconUrl: sharedCdnFavIconUrl
  };
  const indexedTab = {
    id: 1102,
    windowId: 1,
    active: false,
    status: 'complete',
    url: 'https://app.example.test/indexed',
    favIconUrl: sharedCdnFavIconUrl
  };
  const anotherRouteTab = {
    id: 1103,
    windowId: 1,
    active: false,
    status: 'complete',
    url: 'https://app.example.test/another-route',
    favIconUrl: sharedCdnFavIconUrl
  };

  const defaultGlobeDataUrl = `data:image/png;base64,${Buffer.from(defaultGlobeBytes).toString('base64')}`;
  const realIconDataUrl = `data:image/png;base64,${Buffer.from(realIconBytes).toString('base64')}`;

  // 1. Unindexed tab receives default globe from _favicon/, does not remote-fetch, and must not poison cache.
  const firstResult = await h.run('resolveSwitcherTabFaviconDataUrl')(unindexedTab, unindexedTab.url);
  assert.equal(firstResult, defaultGlobeDataUrl, 'unindexed tab still receives local _favicon/ response');
  assert.equal(remoteFetches, 0, 'cross-origin favIconUrl never triggers remote fallback fetch');
  assert.equal(h.run('getCachedFaviconDataUrl')(sharedCdnFavIconUrl), '', 'default globe must not be cached under shared cross-origin key');
  assert.equal(h.run('hasFreshNegativeFaviconCacheEntry')(sharedCdnFavIconUrl), false, 'default globe must not negative-cache shared cross-origin key');

  // 2. Indexed tab sharing the same cross-origin favIconUrl fetches the real icon and populates the shared cache key.
  const secondResult = await h.run('resolveSwitcherTabFaviconDataUrl')(indexedTab, indexedTab.url);
  assert.equal(secondResult, realIconDataUrl, 'indexed tab resolves real icon without being blocked by default globe');
  assert.equal(h.run('getCachedFaviconDataUrl')(sharedCdnFavIconUrl), realIconDataUrl, 'real icon is cached under shared cross-origin key');
  assert.equal(serviceFetchesForSite, 2);

  // 3. Subsequent route sharing the same cross-origin favIconUrl hits positive cache with zero fetches.
  const thirdResult = await h.run('resolveSwitcherTabFaviconDataUrl')(anotherRouteTab, anotherRouteTab.url);
  assert.equal(thirdResult, realIconDataUrl, 'subsequent route hits cached real icon immediately');
  assert.equal(serviceFetchesForSite, 2, 'cached real icon avoids any additional _favicon/ fetch');
  assert.equal(remoteFetches, 0, 'no remote fetches across all three tabs');
});

for (const tabCount of [5, 10]) {
  test(`post-mount async hydration batches distinct-site favicon updates into 1 IPC across ${tabCount} tabs`, async () => {
    const pendingFetches = [];
    const tabs = Array.from({ length: tabCount }, (_, i) => ({
      id: 1200 + i,
      windowId: 1,
      active: i === 0,
      status: 'complete',
      url: `https://site-${i}.test/page`,
      favIconUrl: `https://cdn-${i}.other.test/favicon.png`
    }));

    const { h, sentMessages, getCard } = setupIntegratedFaviconHarness(tabs, (url) => new Promise((resolve) => {
      pendingFetches.push({ url: String(url), resolve });
    }), { settings: { panelTabCount: tabCount } });
    await h.flush();

    h.chrome.commands.onCommand.emit('show-tab-switcher');
    await h.flush();

    assert.equal(pendingFetches.length, tabCount, `all ${tabCount} distinct sites start in-flight fetches`);
    assert.equal(
      sentMessages.filter((m) => m.request && m.request.action === 'updateTabSwitcherFavicons').length,
      0,
      'no favicon IPC sent before fetches resolve'
    );

    // Resolve all distinct-site fetches after host mount.
    pendingFetches.forEach((entry, i) => {
      const pngBytes = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, i + 1, i + 2, i + 3, i + 4]);
      entry.resolve({
        ok: true,
        headers: { get: (k) => (String(k).toLowerCase() === 'content-type' ? 'image/png' : null) },
        arrayBuffer: async () => pngBytes.buffer
      });
    });
    await h.flush();
    await h.flush();

    const faviconIpcs = sentMessages.filter((m) => m.request && m.request.action === 'updateTabSwitcherFavicons');
    assert.equal(faviconIpcs.length, 1, `all ${tabCount} distinct-site updates coalesce into 1 batched IPC`);
    assert.equal(faviconIpcs[0].request.updates.length, tabCount, `batched IPC carries all ${tabCount} updates`);
    for (const tab of tabs) {
      assert.match(
        getCard(tab.id).querySelector('.x-tab-switcher-title-favicon').src,
        /^data:image\/png;base64,/,
        `tab ${tab.id} card is hydrated from batched IPC`
      );
    }
  });
}

test('post-mount batch window flushes ready updates after 16ms while slow fetch is still pending, and cancel() clears timer with 0 IPCs', async () => {
  const pendingFetches = [];
  const tabs = [
    { id: 1301, windowId: 1, active: true, status: 'complete', url: 'https://fast-a.test/page' },
    { id: 1302, windowId: 1, active: false, status: 'complete', url: 'https://fast-b.test/page' },
    { id: 1303, windowId: 1, active: false, status: 'complete', url: 'https://slow-c.test/page' }
  ];

  const { h, sentMessages, getCard } = setupIntegratedFaviconHarness(tabs, (url) => new Promise((resolve) => {
    pendingFetches.push({ url: String(url), resolve });
  }), { settings: { panelTabCount: 5 } });
  await h.flush();

  h.chrome.commands.onCommand.emit('show-tab-switcher');
  await h.flush();

  const pngBytes = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3, 4]);
  const fastEntries = pendingFetches.filter((p) => !p.url.includes('slow-c.test'));
  const slowEntry = pendingFetches.find((p) => p.url.includes('slow-c.test'));

  // Resolve the 2 fast targets while slow-c stays pending.
  fastEntries.forEach((entry) => entry.resolve({
    ok: true,
    headers: { get: (k) => (String(k).toLowerCase() === 'content-type' ? 'image/png' : null) },
    arrayBuffer: async () => pngBytes.buffer
  }));
  await h.flush();

  // Before the 16ms batch window elapses, no IPC has fired yet because slow-c is still in-flight.
  assert.equal(
    sentMessages.filter((m) => m.request && m.request.action === 'updateTabSwitcherFavicons').length,
    0,
    'ready updates wait for the short batch window while another target is still in-flight'
  );

  // Advancing 16ms flushes both fast targets in 1 batched IPC without waiting for slow-c.
  await h.tick(16);
  let faviconIpcs = sentMessages.filter((m) => m.request && m.request.action === 'updateTabSwitcherFavicons');
  assert.equal(faviconIpcs.length, 1, '16ms batch window flushes ready updates in 1 batched IPC');
  assert.equal(faviconIpcs[0].request.updates.length, 2, 'batched IPC contains both fast updates');
  assert.match(getCard(1301).querySelector('.x-tab-switcher-title-favicon').src, /^data:image\/png;base64,/);
  assert.match(getCard(1302).querySelector('.x-tab-switcher-title-favicon').src, /^data:image\/png;base64,/);
  assert.match(getCard(1303).querySelector('.x-tab-switcher-title-favicon').src, /^data:image\/svg\+xml,/);

  // When slow-c finally settles, remainingTargets hits 0 and flushes immediately.
  slowEntry.resolve({
    ok: true,
    headers: { get: (k) => (String(k).toLowerCase() === 'content-type' ? 'image/png' : null) },
    arrayBuffer: async () => pngBytes.buffer
  });
  await h.flush();
  faviconIpcs = sentMessages.filter((m) => m.request && m.request.action === 'updateTabSwitcherFavicons');
  assert.equal(faviconIpcs.length, 2, 'slow target flushes immediately upon settling as final target');
  assert.equal(faviconIpcs[1].request.updates.length, 1);
  assert.match(getCard(1303).querySelector('.x-tab-switcher-title-favicon').src, /^data:image\/png;base64,/);

  // Now verify cancel() clears any pending flush timer and emits 0 IPCs with no leaked timers.
  const cancelPending = [];
  const cancelIpcs = [];
  const hCancel = createBackgroundHarness({
    tabs: [
      { id: 1401, windowId: 1, active: true, status: 'complete', url: 'https://cancel-a.test/page' },
      { id: 1402, windowId: 1, active: false, status: 'complete', url: 'https://cancel-b.test/page' }
    ],
    fetch: (url) => new Promise((resolve) => {
      cancelPending.push({ url: String(url), resolve });
    }),
    configure(chrome) {
      const origSendMessage = chrome.tabs.sendMessage;
      chrome.tabs.sendMessage = (tabId, payload, cb) => {
        if (payload && payload.action === 'updateTabSwitcherFavicons') {
          cancelIpcs.push({ tabId, payload });
        }
        origSendMessage(tabId, payload, cb);
      };
    }
  });
  await hCancel.flush();

  const cancelTabs = Array.from(hCancel.tabs.values());
  const cancelItems = hCancel.run('getRecentTabsForSwitcher')(cancelTabs, 1401, false);
  const sessionId = 4242;
  hCancel.run(`activePanelSessionByHostTabId.set(1401, ${sessionId})`);
  const hydration = hCancel.run('createAsyncFaviconHydration')(cancelItems, cancelTabs, false, sessionId);
  assert.ok(hydration, 'hydration handle created');
  hydration.attachHost(cancelTabs[0]);

  const timersBeforeResolve = hCancel.timers.size;
  // Resolve first target only so the 16ms batch timer is scheduled.
  cancelPending[0].resolve({
    ok: true,
    headers: { get: (k) => (String(k).toLowerCase() === 'content-type' ? 'image/png' : null) },
    arrayBuffer: async () => pngBytes.buffer
  });
  await hCancel.flush();
  assert.equal(hCancel.timers.size, timersBeforeResolve + 1, 'scheduled flush timer is active before cancel()');
  assert.equal(cancelIpcs.length, 0, 'no IPC sent before scheduled flush');

  // Cancel before the 16ms timer fires.
  hydration.cancel();
  assert.equal(hCancel.timers.size, timersBeforeResolve, 'cancel() clears the pending flush timer immediately');

  // Resolve the remaining target and advance past the batch window: still 0 IPCs and no leaked timers.
  cancelPending[1].resolve({
    ok: true,
    headers: { get: (k) => (String(k).toLowerCase() === 'content-type' ? 'image/png' : null) },
    arrayBuffer: async () => pngBytes.buffer
  });
  await hCancel.tick(50);
  assert.equal(cancelIpcs.length, 0, 'cancelled hydration emits 0 updateTabSwitcherFavicons IPCs');
  assert.equal(hCancel.timers.size, timersBeforeResolve, 'no leaked timers remain after cancel()');

  // Also verify stale session (isSessionActiveForHost === false) before scheduled flush emits 0 IPCs.
  const stalePending = [];
  const staleIpcs = [];
  const hStale = createBackgroundHarness({
    tabs: [
      { id: 1501, windowId: 1, active: true, status: 'complete', url: 'https://stale-a.test/page' },
      { id: 1502, windowId: 1, active: false, status: 'complete', url: 'https://stale-b.test/page' }
    ],
    fetch: (url) => new Promise((resolve) => {
      stalePending.push({ url: String(url), resolve });
    }),
    configure(chrome) {
      const origSendMessage = chrome.tabs.sendMessage;
      chrome.tabs.sendMessage = (tabId, payload, cb) => {
        if (payload && payload.action === 'updateTabSwitcherFavicons') {
          staleIpcs.push({ tabId, payload });
        }
        origSendMessage(tabId, payload, cb);
      };
    }
  });
  await hStale.flush();

  const staleTabs = Array.from(hStale.tabs.values());
  const staleItems = hStale.run('getRecentTabsForSwitcher')(staleTabs, 1501, false);
  hStale.run('activePanelSessionByHostTabId.set(1501, 5151)');
  const staleHydration = hStale.run('createAsyncFaviconHydration')(staleItems, staleTabs, false, 5151);
  staleHydration.attachHost(staleTabs[0]);

  const staleTimersBefore = hStale.timers.size;
  stalePending[0].resolve({
    ok: true,
    headers: { get: (k) => (String(k).toLowerCase() === 'content-type' ? 'image/png' : null) },
    arrayBuffer: async () => pngBytes.buffer
  });
  await hStale.flush();
  assert.equal(hStale.timers.size, staleTimersBefore + 1, 'flush timer scheduled while session is active');

  // Replace the active session before the 16ms flush fires.
  hStale.run('activePanelSessionByHostTabId.set(1501, 5152)');
  await hStale.tick(50);
  assert.equal(staleIpcs.length, 0, 'stale session emits 0 IPCs when flush timer fires');
  assert.equal(hStale.timers.size, staleTimersBefore, 'no leaked timers remain after stale session flush');
});



