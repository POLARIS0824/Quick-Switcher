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

function createFocusAwareEnv(sendMessageMock, clock) {
  const focusCalls = [];
  const shadowRoots = [];
  const page = setupPanelTestEnvironment(sendMessageMock, clock);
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

test('panel uses dialog/list/listitem semantics, pre-mounts polite status region, and decouples select & close into sibling native buttons', () => {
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
  assert.equal(panel.getAttribute('role'), 'dialog');
  assert.equal(panel.getAttribute('aria-modal'), 'true');
  assert.ok(panel.getAttribute('aria-label'), 'Panel dialog must have aria-label');
  assert.equal(panel.tabIndex, -1, 'Panel container must be programmatically focusable as fallback');

  const statusEl = panel.querySelector('.x-tab-switcher-sr-only[role="status"]');
  assert.ok(statusEl, 'Panel dialog must pre-mount a visually hidden status live region');
  assert.equal(statusEl.getAttribute('role'), 'status');
  assert.equal(statusEl.getAttribute('aria-live'), 'polite');
  assert.equal(statusEl.getAttribute('aria-atomic'), 'true');
  assert.equal(statusEl.textContent, '', 'Pre-mounted status region must start empty');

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
    const expectedCloseLabel = idx === 0 ? 'Close tab: Docs' : 'Close tab: Repo';
    assert.equal(closeBtn.getAttribute('aria-label'), expectedCloseLabel, 'Close button must include tab title in aria-label');
    assert.equal(closeBtn.title, expectedCloseLabel, 'Close button title must match localized tab-specific label');
    assert.equal(closeBtn.tabIndex, idx === 0 ? 0 : -1, 'Close button must follow roving tabIndex');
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

test('Tab and Shift+Tab traverse select and close buttons in DOM order with roving tabIndex, and Enter/Space activate focused close buttons without scrolling', () => {
  const sent = [];
  const { page, focusCalls } = createFocusAwareEnv((msg, cb) => {
    sent.push(msg);
    if (cb) cb({ ok: true });
  });

  page.sandbox.window._quickswitch_toggleTabSwitcher_2026_unique_({
    tabs: [
      { id: 1, title: 'Alpha', url: 'https://alpha.example.com' },
      { id: 2, title: 'Beta', url: 'https://beta.example.com' },
      { id: 3, title: 'Gamma', url: 'https://gamma.example.com' }
    ],
    selectedIndex: 0,
    showCloseButton: true
  });

  const host = page.rootEl.children.find((c) => c.id === HOST_ID);
  const cards = host.shadowRoot.querySelectorAll('.x-tab-switcher-card');
  const selectBtns = cards.map((c) => c.querySelector('.x-tab-switcher-select-btn'));
  const closeBtns = cards.map((c) => c.querySelector('.x-tab-switcher-close-btn'));

  // Initial state: card 0 controls are tabbable, others are -1
  assert.equal(host.shadowRoot.activeElement, selectBtns[0]);
  assert.equal(selectBtns[0].tabIndex, 0);
  assert.equal(closeBtns[0].tabIndex, 0);
  assert.equal(selectBtns[1].tabIndex, -1);
  assert.equal(closeBtns[1].tabIndex, -1);

  // Forward Tab: selectBtn[0] -> closeBtn[0] -> selectBtn[1] -> closeBtn[1]
  const tab1 = trustedEvent({ type: 'keydown', key: 'Tab', shiftKey: false });
  page.mockWindow.dispatchWindowEvent(tab1);
  assert.equal(tab1.defaultPrevented, true);
  assert.equal(host.shadowRoot.activeElement, closeBtns[0]);
  assert.equal(closeBtns[0].tabIndex, 0);
  assert.equal(closeBtns[1].tabIndex, -1);

  page.mockWindow.dispatchWindowEvent(trustedEvent({ type: 'keydown', key: 'Tab', shiftKey: false }));
  assert.equal(host.shadowRoot.activeElement, selectBtns[1]);
  assert.equal(selectBtns[0].tabIndex, -1);
  assert.equal(closeBtns[0].tabIndex, -1);
  assert.equal(selectBtns[1].tabIndex, 0);
  assert.equal(closeBtns[1].tabIndex, 0);

  page.mockWindow.dispatchWindowEvent(trustedEvent({ type: 'keydown', key: 'Tab', shiftKey: false }));
  assert.equal(host.shadowRoot.activeElement, closeBtns[1]);

  // Backward Shift+Tab: closeBtn[1] -> selectBtn[1] -> closeBtn[0] -> selectBtn[0] -> closeBtn[2] (wraps)
  const shiftTab1 = trustedEvent({ type: 'keydown', key: 'Tab', shiftKey: true });
  page.mockWindow.dispatchWindowEvent(shiftTab1);
  assert.equal(shiftTab1.defaultPrevented, true);
  assert.equal(host.shadowRoot.activeElement, selectBtns[1]);
  assert.equal(closeBtns[1].tabIndex, 0);

  page.mockWindow.dispatchWindowEvent(trustedEvent({ type: 'keydown', key: 'Tab', shiftKey: true }));
  assert.equal(host.shadowRoot.activeElement, closeBtns[0]);
  assert.equal(selectBtns[0].tabIndex, 0);
  assert.equal(closeBtns[0].tabIndex, 0);
  assert.equal(selectBtns[1].tabIndex, -1);
  assert.equal(closeBtns[1].tabIndex, -1);

  page.mockWindow.dispatchWindowEvent(trustedEvent({ type: 'keydown', key: 'Tab', shiftKey: true }));
  assert.equal(host.shadowRoot.activeElement, selectBtns[0]);

  page.mockWindow.dispatchWindowEvent(trustedEvent({ type: 'keydown', key: 'Tab', shiftKey: true }));
  assert.equal(host.shadowRoot.activeElement, closeBtns[2]);
  assert.equal(closeBtns[2].tabIndex, 0);
  assert.equal(closeBtns[0].tabIndex, -1);

  // Activate focused closeBtn[2] via Enter: closes tab 3 without switching
  const enterEv = trustedEvent({ type: 'keydown', key: 'Enter' });
  page.mockWindow.dispatchWindowEvent(enterEv);
  assert.equal(enterEv.defaultPrevented, true);
  assert.equal(sent.filter((m) => m.action === 'closeTab').length, 1);
  assert.equal(sent.find((m) => m.action === 'closeTab').tabId, 3);
  assert.equal(sent.filter((m) => m.action === 'switchToTab').length, 0);
  assert.equal(cards[2].dataset.removing, 'true');
  assert.equal(closeBtns[2].tabIndex, -1);
  assert.equal(host.shadowRoot.activeElement, selectBtns[1]);

  // Tab to closeBtn[1] and activate via Space: closes tab 2 and prevents host-page scroll
  page.mockWindow.dispatchWindowEvent(trustedEvent({ type: 'keydown', key: 'Tab', shiftKey: false }));
  assert.equal(host.shadowRoot.activeElement, closeBtns[1]);

  const spaceEv = trustedEvent({ type: 'keydown', key: ' ', code: 'Space' });
  page.mockWindow.dispatchWindowEvent(spaceEv);
  assert.equal(spaceEv.defaultPrevented, true);
  assert.equal(spaceEv.propagationStopped, true);
  assert.equal(spaceEv.immediatePropagationStopped, true);
  const closeMsgs = sent.filter((m) => m.action === 'closeTab');
  assert.equal(closeMsgs.length, 2);
  assert.equal(closeMsgs[1].tabId, 2);
  assert.equal(sent.filter((m) => m.action === 'switchToTab').length, 0);
  assert.equal(host.shadowRoot.activeElement, selectBtns[0]);
  assert.equal(focusCalls[focusCalls.length - 1].opts && focusCalls[focusCalls.length - 1].opts.preventScroll, true);
});

test('Tab and Shift+Tab skip missing close buttons when showCloseButton is false and skip removing cards', () => {
  const { page } = createFocusAwareEnv();
  page.sandbox.window._quickswitch_toggleTabSwitcher_2026_unique_({
    tabs: [
      { id: 1, title: 'One', url: 'https://example.com/1' },
      { id: 2, title: 'Two', url: 'https://example.com/2' }
    ],
    selectedIndex: 0,
    showCloseButton: false
  });

  const host = page.rootEl.children.find((c) => c.id === HOST_ID);
  const cards = host.shadowRoot.querySelectorAll('.x-tab-switcher-card');
  const selectBtns = cards.map((c) => c.querySelector('.x-tab-switcher-select-btn'));
  assert.equal(cards[0].querySelector('.x-tab-switcher-close-btn'), null);
  assert.equal(host.shadowRoot.activeElement, selectBtns[0]);

  page.mockWindow.dispatchWindowEvent(trustedEvent({ type: 'keydown', key: 'Tab', shiftKey: false }));
  assert.equal(host.shadowRoot.activeElement, selectBtns[1]);

  page.mockWindow.dispatchWindowEvent(trustedEvent({ type: 'keydown', key: 'Tab', shiftKey: true }));
  assert.equal(host.shadowRoot.activeElement, selectBtns[0]);

  // Also verify removing card is skipped if data-removing="true"
  const { page: page2 } = createFocusAwareEnv();
  page2.sandbox.window._quickswitch_toggleTabSwitcher_2026_unique_({
    tabs: [
      { id: 10, title: 'First', url: 'https://example.com/10' },
      { id: 20, title: 'Second', url: 'https://example.com/20' }
    ],
    selectedIndex: 0,
    showCloseButton: true
  });
  const host2 = page2.rootEl.children.find((c) => c.id === HOST_ID);
  const cards2 = host2.shadowRoot.querySelectorAll('.x-tab-switcher-card');
  const selectBtns2 = cards2.map((c) => c.querySelector('.x-tab-switcher-select-btn'));
  cards2[0].dataset.removing = 'true';

  page2.mockWindow.dispatchWindowEvent(trustedEvent({ type: 'keydown', key: 'Tab', shiftKey: false }));
  assert.equal(host2.shadowRoot.activeElement, selectBtns2[1]);
});

test('close buttons use localized tab-specific aria-label and title for en and zh including untitled fallback', () => {
  const { page: enPage } = createFocusAwareEnv();
  enPage.sandbox.window._quickswitch_toggleTabSwitcher_2026_unique_({
    tabs: [
      { id: 1, title: 'Docs $& Guide', url: 'https://docs.example.com' },
      { id: 2, title: '', url: 'https://empty.example.com' }
    ],
    selectedIndex: 0,
    uiLanguage: 'en',
    showCloseButton: true
  });
  const enHost = enPage.rootEl.children.find((c) => c.id === HOST_ID);
  const enCloseBtns = enHost.shadowRoot.querySelectorAll('.x-tab-switcher-close-btn');
  assert.equal(enCloseBtns[0].getAttribute('aria-label'), 'Close tab: Docs $& Guide');
  assert.equal(enCloseBtns[0].title, 'Close tab: Docs $& Guide');
  assert.equal(enCloseBtns[1].getAttribute('aria-label'), 'Close tab: Untitled');
  assert.equal(enCloseBtns[1].title, 'Close tab: Untitled');

  const { page: zhPage } = createFocusAwareEnv();
  zhPage.sandbox.window._quickswitch_toggleTabSwitcher_2026_unique_({
    tabs: [
      { id: 1, title: '文档中心', url: 'https://docs.example.com' },
      { id: 2, title: '   ', url: 'https://empty.example.com' }
    ],
    selectedIndex: 0,
    uiLanguage: 'zh',
    showCloseButton: true
  });
  const zhHost = zhPage.rootEl.children.find((c) => c.id === HOST_ID);
  const zhCloseBtns = zhHost.shadowRoot.querySelectorAll('.x-tab-switcher-close-btn');
  assert.equal(zhCloseBtns[0].getAttribute('aria-label'), '关闭标签页：文档中心');
  assert.equal(zhCloseBtns[0].title, '关闭标签页：文档中心');
  assert.equal(zhCloseBtns[1].getAttribute('aria-label'), '关闭标签页：无标题');
  assert.equal(zhCloseBtns[1].title, '关闭标签页：无标题');
});

test('closing the last remaining tab restores host-page focus on close("empty") and handles disconnected targets safely', () => {
  // 1. Connected hostInput receives focus with preventScroll: true on close('empty')
  const { page, focusCalls } = createFocusAwareEnv((_msg, cb) => {
    if (cb) cb({ ok: true });
  });
  const hostInput = page.mockDoc.createElement('input');
  page.mockDoc.body.appendChild(hostInput);
  page.mockDoc.activeElement = hostInput;

  page.sandbox.window._quickswitch_toggleTabSwitcher_2026_unique_({
    tabs: [{ id: 1, title: 'Only Tab', url: 'https://only.example.com' }],
    selectedIndex: 0,
    showCloseButton: true
  });

  const host = page.rootEl.children.find((c) => c.id === HOST_ID);
  const closeBtn = host.shadowRoot.querySelector('.x-tab-switcher-close-btn');
  page.mockWindow.dispatchWindowEvent(trustedEvent({ type: 'keydown', key: 'Tab', shiftKey: false }));
  assert.equal(host.shadowRoot.activeElement, closeBtn);

  page.mockWindow.dispatchWindowEvent(trustedEvent({ type: 'keydown', key: 'Enter' }));
  assert.equal(page.mockDoc.activeElement, hostInput);
  assert.equal(focusCalls[focusCalls.length - 1].el, hostInput);
  assert.equal(focusCalls[focusCalls.length - 1].opts && focusCalls[focusCalls.length - 1].opts.preventScroll, true);

  // 2. Disconnected previousFocusedElement exits safely without throwing on close('empty')
  const { page: page2, focusCalls: focusCalls2 } = createFocusAwareEnv((_msg, cb) => {
    if (cb) cb({ ok: true });
  });
  const detachedInput = page2.mockDoc.createElement('input');
  page2.mockDoc.body.appendChild(detachedInput);
  page2.mockDoc.activeElement = detachedInput;

  page2.sandbox.window._quickswitch_toggleTabSwitcher_2026_unique_({
    tabs: [{ id: 2, title: 'Last Tab', url: 'https://last.example.com' }],
    selectedIndex: 0,
    showCloseButton: true
  });
  detachedInput.remove();
  const focusCountBeforeClose = focusCalls2.length;

  assert.doesNotThrow(() => {
    page2.mockWindow.dispatchWindowEvent(trustedEvent({ type: 'keydown', key: 'Delete' }));
  });
  assert.equal(focusCalls2.length, focusCountBeforeClose, 'Disconnected host element must not be focused');

  // 3. close('switch') does not restore focus to hostInput
  const { page: page3, focusCalls: focusCalls3 } = createFocusAwareEnv((_msg, cb) => {
    if (cb) cb({ ok: true });
  });
  const switchHostInput = page3.mockDoc.createElement('input');
  page3.mockDoc.body.appendChild(switchHostInput);
  page3.mockDoc.activeElement = switchHostInput;

  page3.sandbox.window._quickswitch_toggleTabSwitcher_2026_unique_({
    tabs: [{ id: 3, title: 'Switch Tab', url: 'https://switch.example.com' }],
    selectedIndex: 0,
    showCloseButton: true
  });
  const focusCountBeforeSwitch = focusCalls3.length;
  page3.mockWindow.dispatchWindowEvent(trustedEvent({ type: 'keydown', key: 'Enter' }));
  assert.equal(focusCalls3.length, focusCountBeforeSwitch, 'close("switch") must not call restorePreviousFocus');
});

test('panel zoom compensation stays >= 1 at 1.5x/2.0x browser or pinch zoom and scales up at 0.5x zoom-out', () => {
  function openWithZoom(tabZoomFactor, visualViewportScale = 1) {
    const vvListeners = new Map();
    const { page } = createFocusAwareEnv();
    page.mockWindow.visualViewport = {
      width: 1000,
      height: 600,
      offsetLeft: 0,
      offsetTop: 0,
      scale: visualViewportScale,
      addEventListener(type, fn) {
        if (!vvListeners.has(type)) vvListeners.set(type, []);
        vvListeners.get(type).push(fn);
      },
      removeEventListener(type, fn) {
        const list = vvListeners.get(type);
        if (list) {
          const idx = list.indexOf(fn);
          if (idx !== -1) list.splice(idx, 1);
        }
      }
    };
    const res = page.sandbox.window._quickswitch_toggleTabSwitcher_2026_unique_({
      tabs: [{ id: 1, title: 'Zoom Test', url: 'https://zoom.example.com' }],
      selectedIndex: 0,
      tabZoomFactor
    });
    assert.equal(res.ok, true);
    const host = page.rootEl.children.find((c) => c.id === HOST_ID);
    const panel = host.shadowRoot.querySelector(`#${PANEL_ID}`);
    return { page, panel, vvListeners };
  }

  // 1.5x browser zoom must not shrink panel below 1
  const zoom150 = openWithZoom(1.5, 1);
  const scale150 = Number(zoom150.panel.style.getPropertyValue('--x-tab-switcher-visible-scale'));
  assert.ok(scale150 >= 1, `Expected visible scale >= 1 at 1.5x zoom, got ${scale150}`);
  assert.equal(scale150, 1);

  // 2.0x browser zoom must not shrink panel below 1
  const zoom200 = openWithZoom(2.0, 1);
  const scale200 = Number(zoom200.panel.style.getPropertyValue('--x-tab-switcher-visible-scale'));
  assert.ok(scale200 >= 1, `Expected visible scale >= 1 at 2.0x zoom, got ${scale200}`);
  assert.equal(scale200, 1);

  // Pinch-zoom (visualViewport.scale > 1) and viewport resize events must keep scale >= 1
  zoom200.page.mockWindow.visualViewport.scale = 1.5;
  (zoom200.vvListeners.get('resize') || []).forEach((fn) => fn());
  const scalePinch = Number(zoom200.panel.style.getPropertyValue('--x-tab-switcher-visible-scale'));
  assert.ok(scalePinch >= 1, `Expected visible scale >= 1 under pinch-zoom, got ${scalePinch}`);
  assert.equal(scalePinch, 1);

  // 0.5x zoomed-out tab scales up to 2x so text stays legible
  const zoom50 = openWithZoom(0.5, 1);
  const scale50 = Number(zoom50.panel.style.getPropertyValue('--x-tab-switcher-visible-scale'));
  assert.equal(scale50, 2);

  // Extreme zoom-out caps at 4x
  const zoom20 = openWithZoom(0.2, 1);
  const scale20 = Number(zoom20.panel.style.getPropertyValue('--x-tab-switcher-visible-scale'));
  assert.equal(scale20, 4);
});

test('panel bounds zoomed height with scrolling, enables list pointer-events, clamps narrow card widths, and scrolls active card into view on keyboard navigation', () => {
  const scrollCalls = [];
  const { page } = createFocusAwareEnv();
  const origCreate = page.mockDoc.createElement.bind(page.mockDoc);
  page.mockDoc.createElement = (tag) => {
    const el = origCreate(tag);
    el.scrollIntoView = (opts) => {
      scrollCalls.push({ el, opts });
    };
    return el;
  };

  page.sandbox.window._quickswitch_toggleTabSwitcher_2026_unique_({
    tabs: [
      { id: 1, title: 'Tab 1', url: 'https://example.com/1' },
      { id: 2, title: 'Tab 2', url: 'https://example.com/2' },
      { id: 3, title: 'Tab 3', url: 'https://example.com/3' },
      { id: 4, title: 'Tab 4', url: 'https://example.com/4' },
      { id: 5, title: 'Tab 5', url: 'https://example.com/5' },
      { id: 6, title: 'Tab 6', url: 'https://example.com/6' }
    ],
    selectedIndex: 0,
    showCloseButton: true
  });

  const host = page.rootEl.children.find((c) => c.id === HOST_ID);
  const styleEl = host.shadowRoot.children.find((c) => c.tagName === 'STYLE');
  const css = styleEl.textContent;

  // Panel container bounds height and scrolls vertically without horizontal overflow
  const panelRuleMatch = css.match(new RegExp(`#${PANEL_ID}\\s*\\{([^}]*max-width:[^}]*)\\}`));
  assert.ok(panelRuleMatch, 'Must have main panel CSS rule');
  const panelRule = panelRuleMatch[1];
  assert.match(panelRule, /max-height:\s*calc\(100vh - 24px\);/);
  assert.match(panelRule, /overflow-y:\s*auto;/);
  assert.match(panelRule, /overflow-x:\s*hidden;/);

  // List allows pointer events so wheel/touch scrolling works when cards wrap
  assert.match(css, new RegExp(`#${PANEL_ID} \\.x-tab-switcher-list\\s*\\{[^}]*pointer-events:\\s*auto !important;`));

  // Narrow viewport clamps card width instead of crushing titles
  assert.match(
    css,
    /@media \(max-width: 860px\)\s*\{[\s\S]*--x-tab-switcher-card-width:\s*clamp\(112px,\s*calc\(\(100vw - 32px\) \/ 5\),\s*160px\);/
  );

  // Keyboard navigation scrolls the active card into view with nearest alignment
  const cards = host.shadowRoot.querySelectorAll('.x-tab-switcher-card');
  scrollCalls.length = 0;

  page.mockWindow.dispatchWindowEvent(trustedEvent({ type: 'keydown', key: 'ArrowRight' }));
  assert.equal(scrollCalls.length, 1);
  assert.equal(scrollCalls[0].el, cards[1]);
  assert.deepEqual({ ...scrollCalls[0].opts }, { block: 'nearest', inline: 'nearest' });

  page.mockWindow.dispatchWindowEvent(trustedEvent({ type: 'keydown', key: 'ArrowDown' }));
  assert.equal(scrollCalls.length, 2);
  assert.equal(scrollCalls[1].el, cards[5]);
  assert.deepEqual({ ...scrollCalls[1].opts }, { block: 'nearest', inline: 'nearest' });

  page.mockWindow.dispatchWindowEvent(trustedEvent({ type: 'keydown', key: 'Tab', shiftKey: false }));
  assert.equal(scrollCalls.length, 3);
  assert.equal(scrollCalls[2].el, cards[5]);
  assert.deepEqual({ ...scrollCalls[2].opts }, { block: 'nearest', inline: 'nearest' });
});

test('panel Shadow DOM anchors :host font-size to medium and uses em typography without fixed px font sizes', () => {
  const { page } = createFocusAwareEnv();
  page.sandbox.window._quickswitch_toggleTabSwitcher_2026_unique_({
    tabs: [
      { id: 1, title: 'Docs', url: 'https://docs.example.com' }
    ],
    selectedIndex: 0
  });

  const host = page.rootEl.children.find((c) => c.id === HOST_ID);
  const styleEl = host.shadowRoot.children.find((c) => c.tagName === 'STYLE');
  assert.ok(styleEl && typeof styleEl.textContent === 'string');
  const css = styleEl.textContent;

  // :host sets all: initial followed by font-size: medium to inherit browser default font size
  const hostRuleMatch = css.match(/:host\s*\{([^}]*)\}/s);
  assert.ok(hostRuleMatch, 'panel CSS must define a :host rule');
  const hostBody = hostRuleMatch[1];
  assert.match(hostBody, /all:\s*initial;\s*font-size:\s*medium;/s, ':host must declare font-size: medium after all: initial');

  // Zero fixed px font-size or font shorthand declarations anywhere in panel CSS
  const pxFontSizes = css.match(/font-size\s*:\s*[^;]*\bpx\b[^;]*;/gi) || [];
  assert.deepEqual(pxFontSizes, [], `panel CSS must not use fixed px font-size declarations: ${pxFontSizes.join(', ')}`);

  const pxFontShorthands = css.match(/(?:^|[;\s])font\s*:\s*[^;]*\bpx\b[^;]*;/gi) || [];
  assert.deepEqual(pxFontShorthands, [], `panel CSS must not use fixed px font shorthand declarations: ${pxFontShorthands.join(', ')}`);

  // .x-tab-switcher-name and .x-tab-switcher-host use em units matching 16px baseline
  assert.match(css, /\.x-tab-switcher-name\s*\{[^}]*font-size:\s*0\.71875em;/s);
  assert.match(css, /\.x-tab-switcher-host\s*\{[^}]*font-size:\s*0\.6875em;/s);
  assert.match(
    css,
    /@media \(max-width: 860px\)\s*\{[\s\S]*\.x-tab-switcher-name\s*\{[^}]*font-size:\s*0\.65625em;/s
  );
  assert.match(
    css,
    /@media \(max-width: 860px\)\s*\{[\s\S]*\.x-tab-switcher-host\s*\{[^}]*font-size:\s*0\.625em;/s
  );
});

test('narrow viewports keep .x-tab-switcher-host visible with ellipsis truncation, 2px meta gap, and hostLabel.title tooltips', () => {
  const { page } = createFocusAwareEnv();
  page.sandbox.window._quickswitch_toggleTabSwitcher_2026_unique_({
    tabs: [
      { id: 1, title: 'Docs', url: 'https://www.docs.example.com/guide' },
      { id: 2, title: 'Long Subdomain', url: 'https://very-long-subdomain.internal.example.org/path' },
      { id: 3, title: 'Fallback URL', url: 'about:blank' }
    ],
    selectedIndex: 0
  });

  const host = page.rootEl.children.find((c) => c.id === HOST_ID);
  const styleEl = host.shadowRoot.children.find((c) => c.tagName === 'STYLE');
  assert.ok(styleEl && typeof styleEl.textContent === 'string');
  const css = styleEl.textContent;

  // Base .x-tab-switcher-host preserves single-line ellipsis truncation
  const baseHostRuleMatch = css.match(/\.x-tab-switcher-host\s*\{([^}]*)\}/);
  assert.ok(baseHostRuleMatch, 'Panel CSS must define base .x-tab-switcher-host rule');
  const baseHostRule = baseHostRuleMatch[1];
  assert.match(baseHostRule, /min-width:\s*0;/);
  assert.match(baseHostRule, /overflow:\s*hidden;/);
  assert.match(baseHostRule, /text-overflow:\s*ellipsis;/);
  assert.match(baseHostRule, /white-space:\s*nowrap;/);

  // Extract @media (max-width: 860px) block via brace balancing
  const mediaStart = css.indexOf('@media (max-width: 860px)');
  assert.notEqual(mediaStart, -1, 'Panel CSS must define @media (max-width: 860px)');
  const openBrace = css.indexOf('{', mediaStart);
  let depth = 0;
  let mediaEnd = -1;
  for (let i = openBrace; i < css.length; i += 1) {
    if (css[i] === '{') depth += 1;
    else if (css[i] === '}') {
      depth -= 1;
      if (depth === 0) {
        mediaEnd = i;
        break;
      }
    }
  }
  assert.notEqual(mediaEnd, -1, '@media (max-width: 860px) block must be balanced');
  const narrowMediaCss = css.slice(openBrace + 1, mediaEnd);

  // .x-tab-switcher-meta uses compact 2px gap at narrow viewports
  const narrowMetaMatch = narrowMediaCss.match(/\.x-tab-switcher-meta\s*\{([^}]*)\}/);
  assert.ok(narrowMetaMatch, '@media (max-width: 860px) must style .x-tab-switcher-meta');
  assert.match(narrowMetaMatch[1], /gap:\s*2px;/);

  // .x-tab-switcher-host stays visible (no display: none) with compact relative em typography
  const narrowHostMatch = narrowMediaCss.match(/\.x-tab-switcher-host\s*\{([^}]*)\}/);
  assert.ok(narrowHostMatch, '@media (max-width: 860px) must style .x-tab-switcher-host');
  assert.doesNotMatch(narrowHostMatch[1], /display:\s*none\b/i, '.x-tab-switcher-host must not be hidden at max-width: 860px');
  assert.match(narrowHostMatch[1], /font-size:\s*0\.625em;/);
  assert.match(narrowHostMatch[1], /line-height:\s*1\.15;/);

  // Rendered cards expose resolved host text on both textContent and title
  const hostLabels = host.shadowRoot.querySelectorAll('.x-tab-switcher-host');
  assert.equal(hostLabels.length, 3);
  const expectedHosts = [
    'docs.example.com',
    'very-long-subdomain.internal.example.org',
    'about:blank'
  ];
  hostLabels.forEach((label, idx) => {
    assert.equal(label.textContent, expectedHosts[idx]);
    assert.equal(label.title, expectedHosts[idx]);
  });
});

test('panel CSS defines visually hidden .x-tab-switcher-sr-only rule for live status region', () => {
  const { page } = createFocusAwareEnv();
  page.sandbox.window._quickswitch_toggleTabSwitcher_2026_unique_({
    tabs: [{ id: 1, title: 'Docs', url: 'https://docs.example.com' }],
    selectedIndex: 0
  });

  const host = page.rootEl.children.find((c) => c.id === HOST_ID);
  const styleEl = host.shadowRoot.children.find((c) => c.tagName === 'STYLE');
  const css = styleEl.textContent;
  const srOnlyMatch = css.match(new RegExp(`#${PANEL_ID} \\.x-tab-switcher-sr-only\\s*\\{([^}]*)\\}`));
  assert.ok(srOnlyMatch, 'Panel CSS must define .x-tab-switcher-sr-only');
  const block = srOnlyMatch[1];
  assert.match(block, /position:\s*absolute;/);
  assert.match(block, /width:\s*1px;/);
  assert.match(block, /height:\s*1px;/);
  assert.match(block, /overflow:\s*hidden;/);
  assert.match(block, /clip:\s*rect\(0,\s*0,\s*0,\s*0\);/);
  assert.match(block, /white-space:\s*nowrap;/);
  assert.match(block, /border:\s*0;/);
});

test('closing tabs via Delete, Backspace, and close button announces localized EN and ZH status with singular/plural and untitled fallback', () => {
  // 1. English: plural -> singular -> 0 tabs, with $& title and untitled fallback
  const { page: enPage } = createFocusAwareEnv((_msg, cb) => {
    if (cb) cb({ ok: true });
  });
  enPage.sandbox.window._quickswitch_toggleTabSwitcher_2026_unique_({
    tabs: [
      { id: 1, title: 'Docs $& Guide', url: 'https://docs.example.com' },
      { id: 2, title: '', url: 'https://untitled.example.com' },
      { id: 3, title: 'Repo', url: 'https://github.com/example/repo' }
    ],
    selectedIndex: 0,
    uiLanguage: 'en',
    showCloseButton: true
  });

  const enHost = enPage.rootEl.children.find((c) => c.id === HOST_ID);
  const enStatus = enHost.shadowRoot.querySelector('.x-tab-switcher-sr-only[role="status"]');
  assert.equal(enStatus.textContent, '');

  // Delete closes index 0 ('Docs $& Guide') -> 2 tabs remaining (plural)
  enPage.mockWindow.dispatchWindowEvent(trustedEvent({ type: 'keydown', key: 'Delete' }));
  assert.equal(enStatus.textContent, 'Closed tab: Docs $& Guide. 2 tabs remaining.');

  // Backspace closes new index 0 ('') -> untitled fallback, 1 tab remaining (singular)
  enPage.mockWindow.dispatchWindowEvent(trustedEvent({ type: 'keydown', key: 'Backspace' }));
  assert.equal(enStatus.textContent, 'Closed tab: Untitled. 1 tab remaining.');

  // Close button click closes remaining tab ('Repo') -> 0 tabs remaining (plural)
  const enRemainingCloseBtn = enHost.shadowRoot
    .querySelectorAll('.x-tab-switcher-card:not([data-removing="true"])')[0]
    .querySelector('.x-tab-switcher-close-btn');
  enRemainingCloseBtn.dispatchEvent(trustedEvent({ type: 'click' }));
  assert.equal(enStatus.textContent, 'Closed tab: Repo. 0 tabs remaining.');

  // 2. Chinese: Delete, Backspace, close button, and whitespace-only untitled fallback
  const { page: zhPage } = createFocusAwareEnv((_msg, cb) => {
    if (cb) cb({ ok: true });
  });
  zhPage.sandbox.window._quickswitch_toggleTabSwitcher_2026_unique_({
    tabs: [
      { id: 10, title: '文档中心', url: 'https://docs.example.com' },
      { id: 20, title: '   ', url: 'https://empty.example.com' },
      { id: 30, title: '代码仓库', url: 'https://github.com/example/repo' }
    ],
    selectedIndex: 0,
    uiLanguage: 'zh',
    showCloseButton: true
  });

  const zhHost = zhPage.rootEl.children.find((c) => c.id === HOST_ID);
  const zhStatus = zhHost.shadowRoot.querySelector('.x-tab-switcher-sr-only[role="status"]');
  assert.equal(zhStatus.textContent, '');

  zhPage.mockWindow.dispatchWindowEvent(trustedEvent({ type: 'keydown', key: 'Delete' }));
  assert.equal(zhStatus.textContent, '已关闭标签页：文档中心。剩余 2 个标签页。');

  zhPage.mockWindow.dispatchWindowEvent(trustedEvent({ type: 'keydown', key: 'Backspace' }));
  assert.equal(zhStatus.textContent, '已关闭标签页：无标题。剩余 1 个标签页。');

  const zhRemainingCloseBtn = zhHost.shadowRoot
    .querySelectorAll('.x-tab-switcher-card:not([data-removing="true"])')[0]
    .querySelector('.x-tab-switcher-close-btn');
  zhRemainingCloseBtn.dispatchEvent(trustedEvent({ type: 'click' }));
  assert.equal(zhStatus.textContent, '已关闭标签页：代码仓库。剩余 0 个标签页。');

  // 3. Failed closeTab must not announce a tab closure
  const { page: failPage } = createFocusAwareEnv((_msg, cb) => {
    if (cb) cb({ ok: false, reason: 'failed' });
  });
  failPage.sandbox.window._quickswitch_toggleTabSwitcher_2026_unique_({
    tabs: [{ id: 99, title: 'Keep Me', url: 'https://keep.example.com' }],
    selectedIndex: 0,
    uiLanguage: 'en',
    showCloseButton: true
  });
  const failHost = failPage.rootEl.children.find((c) => c.id === HOST_ID);
  const failStatus = failHost.shadowRoot.querySelector('.x-tab-switcher-sr-only[role="status"]');
  failPage.mockWindow.dispatchWindowEvent(trustedEvent({ type: 'keydown', key: 'Delete' }));
  assert.equal(failStatus.textContent, '');
});

test('rapid closes cancel pending status clear timers and animation frames, and destroy cleans up all pending timers/frames', () => {
  let nextTimerId = 1;
  const activeTimers = new Map();
  const clearedTimers = [];
  const fakeClock = {
    Date,
    setTimeout(fn, ms) {
      const id = nextTimerId++;
      activeTimers.set(id, { fn, ms });
      return id;
    },
    clearTimeout(id) {
      clearedTimers.push(id);
      activeTimers.delete(id);
    }
  };

  const { page } = createFocusAwareEnv((_msg, cb) => {
    if (cb) cb({ ok: true });
  }, fakeClock);

  let nextFrameId = 1;
  const activeFrames = new Map();
  const canceledFrames = [];
  page.mockWindow.requestAnimationFrame = (cb) => {
    const id = nextFrameId++;
    activeFrames.set(id, cb);
    return id;
  };
  page.mockWindow.cancelAnimationFrame = (id) => {
    canceledFrames.push(id);
    activeFrames.delete(id);
  };

  page.sandbox.window._quickswitch_toggleTabSwitcher_2026_unique_({
    tabs: [
      { id: 1, title: 'Alpha', url: 'https://alpha.example.com' },
      { id: 2, title: 'Beta', url: 'https://beta.example.com' },
      { id: 3, title: 'Gamma', url: 'https://gamma.example.com' }
    ],
    selectedIndex: 0,
    uiLanguage: 'en',
    showCloseButton: true
  });

  const host = page.rootEl.children.find((c) => c.id === HOST_ID);
  const statusEl = host.shadowRoot.querySelector('.x-tab-switcher-sr-only[role="status"]');

  // First Delete sets status text and schedules a 1600ms clear timer
  page.mockWindow.dispatchWindowEvent(trustedEvent({ type: 'keydown', key: 'Delete' }));
  assert.equal(statusEl.textContent, 'Closed tab: Alpha. 2 tabs remaining.');
  const firstClearTimers = Array.from(activeTimers.entries()).filter(([, t]) => t.ms === 1600);
  assert.equal(firstClearTimers.length, 1);
  const firstClearTimerId = firstClearTimers[0][0];

  // Rapid second Delete cancels the first 1600ms clear timer and schedules a fresh one
  page.mockWindow.dispatchWindowEvent(trustedEvent({ type: 'keydown', key: 'Delete' }));
  assert.equal(statusEl.textContent, 'Closed tab: Beta. 1 tab remaining.');
  assert.ok(clearedTimers.includes(firstClearTimerId), 'Previous clear timer must be cancelled on rapid close');
  const secondClearTimers = Array.from(activeTimers.entries()).filter(([, t]) => t.ms === 1600);
  assert.equal(secondClearTimers.length, 1);
  const secondClearTimerId = secondClearTimers[0][0];

  // Simulate repeat-message frame scheduling (identical text already in statusEl) followed by destroy
  const repeatEnv = createFocusAwareEnv((_msg, cb) => {
    if (cb) cb({ ok: true });
  }, fakeClock);
  repeatEnv.page.mockWindow.requestAnimationFrame = page.mockWindow.requestAnimationFrame;
  repeatEnv.page.mockWindow.cancelAnimationFrame = page.mockWindow.cancelAnimationFrame;

  repeatEnv.page.sandbox.window._quickswitch_toggleTabSwitcher_2026_unique_({
    tabs: [
      { id: 10, title: 'Same', url: 'https://same.example.com/1' },
      { id: 20, title: 'Other', url: 'https://other.example.com/2' }
    ],
    selectedIndex: 0,
    uiLanguage: 'en',
    showCloseButton: true
  });
  const repeatHost = repeatEnv.page.rootEl.children.find((c) => c.id === HOST_ID);
  const repeatStatus = repeatHost.shadowRoot.querySelector('.x-tab-switcher-sr-only[role="status"]');
  // Pre-seed matching text so closing tab 10 triggers the repeat-message RAF path
  repeatStatus.textContent = 'Closed tab: Same. 1 tab remaining.';
  const framesBeforeRepeat = activeFrames.size;
  repeatEnv.page.mockWindow.dispatchWindowEvent(trustedEvent({ type: 'keydown', key: 'Delete' }));
  assert.equal(repeatStatus.textContent, '', 'Repeat message clears live region before next animation frame');
  assert.equal(activeFrames.size, framesBeforeRepeat + 1, 'Repeat message schedules an animation frame');
  const scheduledFrameId = Array.from(activeFrames.keys())[activeFrames.size - 1];

  // Escape + cleanup (destroy) cancels pending status clear timer and pending animation frame
  host._quickswitchTabSwitcherCleanup();
  assert.ok(clearedTimers.includes(secondClearTimerId), 'destroy() must cancel pending status clear timer');
  assert.equal(statusEl.textContent, '', 'destroy() must clear status live region text');

  repeatHost._quickswitchTabSwitcherCleanup();
  assert.ok(canceledFrames.includes(scheduledFrameId), 'destroy() must cancel pending status animation frame');
  assert.equal(repeatStatus.textContent, '');
});

test('panel delegates status announcements and cleanup to QuickSwitchPageA11y.createStatusAnnouncer when available', () => {
  const { page } = createFocusAwareEnv((_msg, cb) => {
    if (cb) cb({ ok: true });
  });

  const announcerEvents = [];
  let createdWithEl = null;
  page.sandbox.QuickSwitchPageA11y = {
    createStatusAnnouncer(opts) {
      createdWithEl = opts && opts.politeEl;
      return {
        announce(msg) {
          announcerEvents.push({ type: 'announce', msg });
          if (createdWithEl) createdWithEl.textContent = msg;
        },
        clear() {
          announcerEvents.push({ type: 'clear' });
          if (createdWithEl) createdWithEl.textContent = '';
        }
      };
    }
  };
  page.sandbox.window.QuickSwitchPageA11y = page.sandbox.QuickSwitchPageA11y;

  page.sandbox.window._quickswitch_toggleTabSwitcher_2026_unique_({
    tabs: [
      { id: 1, title: 'Docs', url: 'https://docs.example.com' },
      { id: 2, title: 'Repo', url: 'https://github.com/example/repo' }
    ],
    selectedIndex: 0,
    uiLanguage: 'en',
    showCloseButton: true
  });

  const host = page.rootEl.children.find((c) => c.id === HOST_ID);
  const statusEl = host.shadowRoot.querySelector('.x-tab-switcher-sr-only[role="status"]');
  assert.equal(createdWithEl, statusEl, 'createStatusAnnouncer must receive the pre-mounted status element');

  page.mockWindow.dispatchWindowEvent(trustedEvent({ type: 'keydown', key: 'Delete' }));
  assert.equal(announcerEvents.length, 1);
  assert.equal(announcerEvents[0].type, 'announce');
  assert.equal(announcerEvents[0].msg, 'Closed tab: Docs. 1 tab remaining.');
  assert.equal(statusEl.textContent, 'Closed tab: Docs. 1 tab remaining.');

  host._quickswitchTabSwitcherCleanup();
  assert.equal(announcerEvents.length, 2);
  assert.equal(announcerEvents[1].type, 'clear');
  assert.equal(statusEl.textContent, '');
});

