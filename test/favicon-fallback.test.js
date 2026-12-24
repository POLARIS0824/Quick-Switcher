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

test('service worker proxies _favicon/ and own extension icon into bounded cached data URIs', async () => {
  const fetched = [];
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
    fetch: mockFetch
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
  assert.match(itemA.favIconUrl, /^data:image\/png;base64,/, 'normal web tab receives proxied data URI');
  assert.match(itemExt.favIconUrl, /^data:image\/png;base64,/, 'own extension page receives proxied icon-32 data URI');
  assert.equal(itemA.faviconRetryUrl, '');
  assert.equal(itemExt.faviconRetryUrl, '');
  assert.equal(fetched.length, 2);

  // Second resolution should hit the in-memory cache without re-fetching.
  const secondItems = h.run('getRecentTabsForSwitcher')([tabA, tabExt], 1, false);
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
