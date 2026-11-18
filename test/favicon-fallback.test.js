'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createBackgroundHarness } = require('./helpers/background-harness');
const { setupPanelTestEnvironment } = require('./helpers/panel-harness');

for (const incognito of [true, false]) {
  test(`a broken inline favicon uses the correct fallback (incognito=${incognito})`, () => {
    const tab = {
      id: 70, windowId: 7, incognito, active: true, status: 'complete',
      url: 'https://example.test/path?query=value', favIconUrl: 'data:image/png;base64,AAAA'
    };
    const other = { id: 71, windowId: 7, incognito, url: 'https://other.test/' };
    const background = createBackgroundHarness({ tabs: [tab, other] });
    const items = background.run('getRecentTabsForSwitcher')([tab, other], tab.id, incognito);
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

    const src = new URL(img.src);
    if (incognito) {
      assert.equal(src.pathname, '/assets/placeholder.svg');
      assert.equal(src.search, '');
    } else {
      assert.equal(src.pathname, '/_favicon/');
      assert.equal(src.searchParams.get('pageUrl'), tab.url);
    }
  });
}
