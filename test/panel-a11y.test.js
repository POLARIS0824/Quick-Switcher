'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { setupPanelTestEnvironment } = require('./helpers/panel-harness');

const HOST_ID = '_quickswitch_tab_switcher_host_2026_unique_';
const PANEL_ID = '_quickswitch_tab_switcher_panel_2026_unique_';

function trustedEvent(overrides) {
  let defaultPrevented = false;
  let propagationStopped = false;
  let immediatePropagationStopped = false;
  return Object.assign({
    isTrusted: true,
    preventDefault() { defaultPrevented = true; },
    stopPropagation() { propagationStopped = true; },
    stopImmediatePropagation() { immediatePropagationStopped = true; },
    get defaultPrevented() { return defaultPrevented; },
    get propagationStopped() { return propagationStopped; },
    get immediatePropagationStopped() { return immediatePropagationStopped; }
  }, overrides);
}

function createFocusAwareEnv(sendMessageMock) {
  const focusCalls = [];
  const shadowRoots = [];
  const page = setupPanelTestEnvironment(sendMessageMock);
  let activeShadowEl = null;

  const origCreate = page.mockDoc.createElement.bind(page.mockDoc);
  page.mockDoc.createElement = (tag) => {
    const el = origCreate(tag);
    el.focus = (opts) => {
      focusCalls.push({ el, opts });
      // Track document.activeElement for light-DOM elements and shadowRoot.activeElement for shadow-DOM elements
      let cursor = el;
      let insideShadow = null;
      while (cursor) {
        if (cursor.tagName === 'SHADOW-ROOT') {
          insideShadow = cursor;
          break;
        }
        cursor = cursor.parentNode;
      }
      if (insideShadow) {
        activeShadowEl = el;
        insideShadow.activeElement = el;
        page.mockDoc.activeElement = insideShadow.host || el;
      } else {
        page.mockDoc.activeElement = el;
      }
    };
    el.blur = () => {
      el.blurred = true;
    };
    const origAttachShadow = el.attachShadow.bind(el);
    el.attachShadow = (init) => {
      const sr = origAttachShadow(init);
      sr.mode = init && init.mode;
      sr.activeElement = null;
      shadowRoots.push(sr);
      return sr;
    };
    return el;
  };

  return {
    page,
    focusCalls,
    shadowRoots,
    getActiveShadowEl: () => activeShadowEl
  };
}

test('panel uses region/list/listitem semantics and decouples select & close into sibling native buttons', () => {
  const { page, shadowRoots } = createFocusAwareEnv();
  const res = page.sandbox.window._quickswitch_toggleTabSwitcher_2026_unique_({
    tabs: [
      { id: 1, title: 'Docs', url: 'https://docs.example.com/guide', favIconUrl: 'data:image/png;base64,AAA' },
      { id: 2, title: 'Repo', url: 'https://github.com/example/repo' }
    ],
    selectedIndex: 0,
    showCloseButton: true
  });
  assert.equal(res.ok, true);
  assert.equal(shadowRoots.length, 1);
  assert.equal(shadowRoots[0].mode, 'closed', 'Closed Shadow DOM isolation must remain intact');

  const host = page.rootEl.children.find((c) => c.id === HOST_ID);
  const shadow = host.shadowRoot;
  const panel = shadow.querySelector(`#${PANEL_ID}`);
  assert.ok(panel);
  assert.equal(panel.getAttribute('role'), 'region');
  assert.ok(panel.getAttribute('aria-label'), 'Panel region must have aria-label');
  assert.equal(panel.tabIndex, -1, 'Panel container must be programmatically focusable as fallback');

  const list = shadow.querySelector('.x-tab-switcher-list');
  assert.ok(list);
  assert.equal(list.getAttribute('role'), 'list');

  const cards = shadow.querySelectorAll('.x-tab-switcher-card');
  assert.equal(cards.length, 2);

  cards.forEach((card, idx) => {
    assert.equal(card.tagName, 'DIV', 'Card wrapper must be a non-interactive <div>');
    assert.equal(card.getAttribute('role'), 'listitem');
    assert.equal(card.dataset.active, idx === 0 ? 'true' : 'false');

    const selectBtn = card.querySelector('.x-tab-switcher-select-btn');
    const closeBtn = card.querySelector('.x-tab-switcher-close-btn');
    assert.ok(selectBtn, 'Card must contain .x-tab-switcher-select-btn');
    assert.ok(closeBtn, 'Card must contain .x-tab-switcher-close-btn');
    assert.equal(selectBtn.tagName, 'BUTTON');
    assert.equal(selectBtn.type, 'button');
    assert.equal(closeBtn.tagName, 'BUTTON');
    assert.equal(closeBtn.type, 'button');

    // Sibling check: both are direct children of card; closeBtn is NOT nested inside selectBtn or thumb
    assert.equal(selectBtn.parentNode, card);
    assert.equal(closeBtn.parentNode, card);
    assert.equal(selectBtn.querySelector('.x-tab-switcher-close-btn'), null, 'Close button must not be nested inside select button');

    // Select button wraps thumb and meta, has no title-only aria-label override
    assert.ok(selectBtn.querySelector('.x-tab-switcher-thumb'));
    assert.ok(selectBtn.querySelector('.x-tab-switcher-meta'));
    assert.equal(selectBtn.getAttribute('aria-label'), null, 'Select button must not override accessible name with title-only aria-label');
    assert.equal(selectBtn.tabIndex, idx === 0 ? 0 : -1);
    assert.equal(selectBtn.getAttribute('aria-current'), idx === 0 ? 'true' : null);

    // Close button accessibility attributes
    assert.ok(closeBtn.getAttribute('aria-label'), 'Close button must have aria-label');
    assert.equal(closeBtn.getAttribute('tabindex'), null, 'Close button must not have tabindex="-1"');
    assert.match(String(closeBtn.innerHTML), /<svg[^>]*aria-hidden="true"/, 'Close button SVG must have aria-hidden="true"');

    // Decorative favicons have empty alt=""
    const titleFavicon = selectBtn.querySelector('.x-tab-switcher-title-favicon');
    assert.ok(titleFavicon);
    assert.equal(titleFavicon.alt, '');
    assert.equal(titleFavicon.getAttribute('alt'), '');

    const fallbackFavicon = selectBtn.querySelector('.x-tab-switcher-favicon');
    assert.ok(fallbackFavicon);
    assert.equal(fallbackFavicon.alt, '');
    assert.equal(fallbackFavicon.getAttribute('alt'), '');
  });
});

test('close button mousedown/click stop propagation and never trigger tab selection, while select button switches tab', () => {
  const sent = [];
  const { page } = createFocusAwareEnv((msg, cb) => {
    sent.push(msg);
    if (cb) cb({ ok: true });
  });

  page.sandbox.window._quickswitch_toggleTabSwitcher_2026_unique_({
    tabs: [
      { id: 10, title: 'Tab A', url: 'https://a.example.com' },
      { id: 20, title: 'Tab B', url: 'https://b.example.com' }
    ],
    selectedIndex: 0,
    showCloseButton: true
  });

  const host = page.rootEl.children.find((c) => c.id === HOST_ID);
  const cards = host.shadowRoot.querySelectorAll('.x-tab-switcher-card');
  const closeBtn0 = cards[0].querySelector('.x-tab-switcher-close-btn');

  const mdEv = trustedEvent({ type: 'mousedown' });
  closeBtn0.dispatchEvent(mdEv);
  assert.equal(mdEv.defaultPrevented, true);
  assert.equal(mdEv.propagationStopped, true);
  assert.equal(mdEv.immediatePropagationStopped, true);

  const clickCloseEv = trustedEvent({ type: 'click' });
  closeBtn0.dispatchEvent(clickCloseEv);
  assert.equal(clickCloseEv.defaultPrevented, true);
  assert.equal(clickCloseEv.propagationStopped, true);
  assert.equal(clickCloseEv.immediatePropagationStopped, true);

  assert.equal(sent.filter((m) => m.action === 'closeTab').length, 1);
  assert.equal(sent.filter((m) => m.action === 'switchToTab').length, 0);

  // Now click the remaining tab's select button
  const remainingSelectBtn = host.shadowRoot.querySelectorAll('.x-tab-switcher-card:not([data-removing="true"])')[0]
    .querySelector('.x-tab-switcher-select-btn');
  remainingSelectBtn.dispatchEvent(trustedEvent({ type: 'click' }));

  const switchMsg = sent.find((m) => m.action === 'switchToTab');
  assert.ok(switchMsg);
  assert.equal(switchMsg.tabId, 20);
});

test('opening panel transfers focus with preventScroll, keyboard navigation syncs roving focus, Delete preserves focus, and Escape restores host-page focus', () => {
  const { page, focusCalls } = createFocusAwareEnv((_msg, cb) => {
    if (cb) cb({ ok: true });
  });

  const hostInput = page.mockDoc.createElement('input');
  page.mockDoc.body.appendChild(hostInput);
  page.mockDoc.activeElement = hostInput;

  page.sandbox.window._quickswitch_toggleTabSwitcher_2026_unique_({
    tabs: [
      { id: 1, title: 'One', url: 'https://example.com/1' },
      { id: 2, title: 'Two', url: 'https://example.com/2' },
      { id: 3, title: 'Three', url: 'https://example.com/3' }
    ],
    selectedIndex: 1,
    showCloseButton: true
  });

  const host = page.rootEl.children.find((c) => c.id === HOST_ID);
  const cards = host.shadowRoot.querySelectorAll('.x-tab-switcher-card');
  const selectBtns = cards.map((c) => c.querySelector('.x-tab-switcher-select-btn'));

  // 1. Open moved focus to active select button (index 1) with preventScroll: true
  assert.equal(host.shadowRoot.activeElement, selectBtns[1]);
  assert.equal(focusCalls[focusCalls.length - 1].opts && focusCalls[focusCalls.length - 1].opts.preventScroll, true);
  assert.equal(selectBtns[1].tabIndex, 0);
  assert.equal(selectBtns[1].getAttribute('aria-current'), 'true');
  assert.equal(selectBtns[0].tabIndex, -1);
  assert.equal(selectBtns[0].getAttribute('aria-current'), null);

  // 2. ArrowRight moves selection and focus to index 2
  page.mockWindow.dispatchWindowEvent(trustedEvent({ type: 'keydown', key: 'ArrowRight' }));
  assert.equal(host.shadowRoot.activeElement, selectBtns[2]);
  assert.equal(focusCalls[focusCalls.length - 1].opts && focusCalls[focusCalls.length - 1].opts.preventScroll, true);
  assert.equal(selectBtns[2].tabIndex, 0);
  assert.equal(selectBtns[2].getAttribute('aria-current'), 'true');
  assert.equal(selectBtns[1].tabIndex, -1);
  assert.equal(selectBtns[1].getAttribute('aria-current'), null);

  // 3. Delete closes active tab (index 2 -> Tab 3) and preserves focus on next valid select button (index 1 -> Tab 2)
  page.mockWindow.dispatchWindowEvent(trustedEvent({ type: 'keydown', key: 'Delete' }));
  assert.equal(cards[2].dataset.removing, 'true');
  assert.equal(selectBtns[2].tabIndex, -1, 'Removing card select button must not remain tabbable');
  assert.equal(host.shadowRoot.activeElement, selectBtns[1], 'Focus must move to next valid select button before removal finishes');
  assert.equal(focusCalls[focusCalls.length - 1].opts && focusCalls[focusCalls.length - 1].opts.preventScroll, true);
  assert.equal(selectBtns[1].tabIndex, 0);
  assert.equal(selectBtns[1].getAttribute('aria-current'), 'true');

  // 4. Backspace closes active tab (index 1 -> Tab 2) and keeps focus on remaining select button (index 0 -> Tab 1)
  page.mockWindow.dispatchWindowEvent(trustedEvent({ type: 'keydown', key: 'Backspace' }));
  assert.equal(cards[1].dataset.removing, 'true');
  assert.equal(host.shadowRoot.activeElement, selectBtns[0]);
  assert.equal(focusCalls[focusCalls.length - 1].opts && focusCalls[focusCalls.length - 1].opts.preventScroll, true);

  // 5. Escape restores focus to previously focused host-page input with preventScroll: true
  page.mockWindow.dispatchWindowEvent(trustedEvent({ type: 'keydown', key: 'Escape' }));
  assert.equal(page.mockDoc.activeElement, hostInput);
  assert.equal(focusCalls[focusCalls.length - 1].el, hostInput);
  assert.equal(focusCalls[focusCalls.length - 1].opts && focusCalls[focusCalls.length - 1].opts.preventScroll, true);
});

test('panel CSS defines two-color focus-visible rings for light/dark themes, removes outline: 0, and enforces 24px close-button target size', () => {
  const { page } = createFocusAwareEnv();
  page.sandbox.window._quickswitch_toggleTabSwitcher_2026_unique_({
    tabs: [
      { id: 1, title: 'One', url: 'https://example.com/1' }
    ],
    selectedIndex: 0,
    showCloseButton: true
  });

  const host = page.rootEl.children.find((c) => c.id === HOST_ID);
  const styleEl = host.shadowRoot.children.find((c) => c.tagName === 'STYLE');
  assert.ok(styleEl && typeof styleEl.textContent === 'string');
  const css = styleEl.textContent;

  // Two-color focus ring tokens for light and dark themes
  assert.match(css, /--x-tab-switcher-focus-ring-inner:\s*#ffffff;/);
  assert.match(css, /--x-tab-switcher-focus-ring-outer:\s*#1d4ed8;/);
  assert.match(css, /--x-tab-switcher-focus-ring-inner:\s*#0f172a;/);
  assert.match(css, /--x-tab-switcher-focus-ring-outer:\s*#93c5fd;/);

  // :focus-visible rules exist for select button, close button, and panel
  assert.match(css, /\.x-tab-switcher-select-btn:focus-visible\s*\{[^}]*outline:\s*2px solid var\(--x-tab-switcher-focus-ring-outer\)/);
  assert.match(css, /\.x-tab-switcher-close-btn:focus-visible\s*\{[^}]*outline:\s*2px solid var\(--x-tab-switcher-focus-ring-outer\)/);
  assert.match(css, new RegExp(`#${PANEL_ID}:focus-visible\\s*\\{[^}]*outline:\\s*2px solid var\\(--x-tab-switcher-focus-ring-outer\\)`));

  // No unconditional outline: 0 on .x-tab-switcher-card
  assert.doesNotMatch(css, /\.x-tab-switcher-card\s*\{[^}]*outline:\s*0/);

  // .x-tab-switcher-card uses position: relative for anchoring .x-tab-switcher-close-btn
  assert.match(css, /\.x-tab-switcher-card\s*\{[^}]*position:\s*relative;/);

  // .x-tab-switcher-close-btn has >= 24x24px target sizing and no rest-state scale(0.85) shrink
  const closeBtnBlockMatch = css.match(new RegExp(`#${PANEL_ID} \\.x-tab-switcher-close-btn\\s*\\{([^}]*)\\}`));
  assert.ok(closeBtnBlockMatch, 'Must have .x-tab-switcher-close-btn rule');
  const closeBtnBlock = closeBtnBlockMatch[1];
  assert.match(closeBtnBlock, /min-width:\s*24px;/);
  assert.match(closeBtnBlock, /min-height:\s*24px;/);
  assert.match(closeBtnBlock, /width:\s*24px;/);
  assert.match(closeBtnBlock, /height:\s*24px;/);
  assert.doesNotMatch(closeBtnBlock, /scale\(0\.85\)/);

  // Revealed on :hover, :focus-within, and :focus-visible
  assert.match(css, /\.x-tab-switcher-card:hover \.x-tab-switcher-close-btn/);
  assert.match(css, /\.x-tab-switcher-card:focus-within \.x-tab-switcher-close-btn/);
  assert.match(css, /\.x-tab-switcher-close-btn:focus-visible/);
});

test('panel root sets BCP 47 lang attribute in both fallback mode and with QuickSwitchPageA11y', () => {
  // 1. Host-page fallback (without shared/page-a11y.js loaded): zh -> zh-CN, en -> en
  const { page: zhPage } = createFocusAwareEnv();
  const zhRes = zhPage.sandbox.window._quickswitch_toggleTabSwitcher_2026_unique_({
    tabs: [{ id: 1, title: 'Docs', url: 'https://docs.example.com' }],
    selectedIndex: 0,
    uiLanguage: 'zh'
  });
  assert.equal(zhRes.ok, true);
  const zhHost = zhPage.rootEl.children.find((c) => c.id === HOST_ID);
  const zhPanel = zhHost.shadowRoot.querySelector(`#${PANEL_ID}`);
  assert.equal(zhPanel.getAttribute('lang'), 'zh-CN');

  const { page: enPage } = createFocusAwareEnv();
  const enRes = enPage.sandbox.window._quickswitch_toggleTabSwitcher_2026_unique_({
    tabs: [{ id: 1, title: 'Docs', url: 'https://docs.example.com' }],
    selectedIndex: 0,
    uiLanguage: 'en'
  });
  assert.equal(enRes.ok, true);
  const enHost = enPage.rootEl.children.find((c) => c.id === HOST_ID);
  const enPanel = enHost.shadowRoot.querySelector(`#${PANEL_ID}`);
  assert.equal(enPanel.getAttribute('lang'), 'en');

  // 2. Extension-page mode (with QuickSwitchPageA11y present): delegates to applyElementLang
  const { page: helperPage } = createFocusAwareEnv();
  const helperCalls = [];
  helperPage.sandbox.QuickSwitchPageA11y = {
    applyElementLang(el, lang) {
      helperCalls.push({ id: el && el.id, lang });
      const resolved = lang === 'zh' ? 'zh-CN' : 'en';
      el.setAttribute('lang', resolved);
      return resolved;
    }
  };
  helperPage.sandbox.window.QuickSwitchPageA11y = helperPage.sandbox.QuickSwitchPageA11y;

  const helperRes = helperPage.sandbox.window._quickswitch_toggleTabSwitcher_2026_unique_({
    tabs: [{ id: 1, title: 'Docs', url: 'https://docs.example.com' }],
    selectedIndex: 0,
    uiLanguage: 'zh'
  });
  assert.equal(helperRes.ok, true);
  const helperHost = helperPage.rootEl.children.find((c) => c.id === HOST_ID);
  const helperPanel = helperHost.shadowRoot.querySelector(`#${PANEL_ID}`);
  assert.equal(helperCalls.length, 1);
  assert.equal(helperCalls[0].id, PANEL_ID);
  assert.equal(helperCalls[0].lang, 'zh');
  assert.equal(helperPanel.getAttribute('lang'), 'zh-CN');
});
