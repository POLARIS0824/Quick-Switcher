'use strict';
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const PANEL_CODE = fs.readFileSync(path.join(__dirname, '../../content/panel.js'), 'utf8');

function createMockElement(tagName) {
  const children = [];
  const listeners = new Map();
  const el = {
    tagName: (tagName || 'div').toUpperCase(),
    style: {
      getPropertyValue(prop) { return el.style[prop] || ''; },
      getPropertyPriority() { return ''; },
      setProperty(prop, val) {
        el.style[prop] = val;
      },
      removeProperty(prop) {
        delete el.style[prop];
      }
    },
    dataset: {},
    classList: {
      add() {},
      remove() {},
      contains: () => false
    },
    setAttribute(k, v) {
      el[k] = v;
    },
    getAttribute(k) {
      return el[k] || null;
    },
    hasAttribute(k) {
      return k in el;
    },
    removeAttribute(k) {
      delete el[k];
    },
    querySelector(selector) {
      function search(node) {
        for (const child of (node.children || [])) {
          if (selector && selector.includes('x-tab-switcher-close-btn')) {
            if (child.className && child.className.includes('x-tab-switcher-close-btn')) {
              return child;
            }
          }
          const found = search(child);
          if (found) return found;
        }
        return null;
      }
      return search(el);
    },
    querySelectorAll(selector) {
      const results = [];
      function search(node) {
        for (const child of (node.children || [])) {
          if (selector && selector.includes('.x-tab-switcher-card')) {
            if (child.className && child.className.includes('x-tab-switcher-card')) {
              if (!selector.includes(':not([data-removing="true"])') || child.dataset.removing !== 'true') {
                results.push(child);
              }
            }
          }
          search(child);
        }
      }
      search(el);
      return results;
    },
    appendChild(child) {
      children.push(child);
      child.parentNode = el;
      return child;
    },
    removeChild(child) {
      const idx = children.indexOf(child);
      if (idx !== -1) {
        children.splice(idx, 1);
        child.parentNode = null;
      }
      return child;
    },
    remove() {
      if (el.parentNode && typeof el.parentNode.removeChild === 'function') {
        el.parentNode.removeChild(el);
      }
    },
    get isConnected() {
      let curr = el;
      while (curr) {
        if (curr.tagName === 'HTML') return true;
        curr = curr.parentNode || curr.host;
      }
      return false;
    },
    attachShadow() {
      const shadowRoot = createMockElement('shadow-root');
      shadowRoot.host = el;
      shadowRoot.parentNode = el;
      el.shadowRoot = shadowRoot;
      return shadowRoot;
    },
    addEventListener(type, listener) {
      if (!listeners.has(type)) {
        listeners.set(type, []);
      }
      listeners.get(type).push(listener);
    },
    removeEventListener(type, listener) {
      const list = listeners.get(type);
      if (list) {
        const idx = list.indexOf(listener);
        if (idx !== -1) list.splice(idx, 1);
      }
    },
    dispatchEvent(event) {
      const list = listeners.get(event && event.type);
      if (list) {
        list.forEach((l) => l(event));
      }
    },
    children,
    parentNode: null
  };
  return el;
}

function setupPanelTestEnvironment(sendMessageMock, clock = { Date, setTimeout, clearTimeout }) {
  const rootEl = createMockElement('html');
  const bodyEl = createMockElement('body');
  rootEl.appendChild(bodyEl);

  const windowListeners = new Map();
  const mockWindow = {
    focus() {},
    addEventListener(type, listener, useCapture) {
      if (!windowListeners.has(type)) {
        windowListeners.set(type, []);
      }
      windowListeners.get(type).push({ listener, useCapture });
    },
    removeEventListener(type, listener) {
      const list = windowListeners.get(type);
      if (list) {
        const idx = list.findIndex((item) => item.listener === listener);
        if (idx !== -1) list.splice(idx, 1);
      }
    },
    dispatchWindowEvent(event) {
      const list = windowListeners.get(event && event.type);
      if (list) {
        list.forEach(({ listener }) => listener(event));
      }
    },
    getComputedStyle() {
      return { getPropertyValue: () => '', colorScheme: 'light' };
    },
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    setTimeout: (fn, ms) => clock.setTimeout(fn, ms),
    clearTimeout: (id) => clock.clearTimeout(id)
  };

  const mockDoc = {
    hasFocus: () => true,
    fullscreenElement: null,
    activeElement: null,
    documentElement: rootEl,
    body: bodyEl,
    createElement: (tag) => createMockElement(tag),
    getElementById: (id) => rootEl.children.find((c) => c.id === id) || null,
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener() {},
    removeEventListener() {}
  };

  const mockChrome = {
    runtime: {
      lastError: null,
      sendMessage: sendMessageMock || ((msg, cb) => { if (cb) cb({ ok: true }); })
    }
  };

  const sandbox = {
    window: mockWindow,
    document: mockDoc,
    chrome: mockChrome,
    console,
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    Date: clock.Date,
    Math,
    Number,
    String,
    Boolean,
    Array,
    Set,
    Map
  };

  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../../content/capture-guard.js'), 'utf8'), sandbox);
  vm.runInContext(PANEL_CODE, sandbox);

  return { sandbox, rootEl, mockChrome, mockWindow };
}

module.exports = { setupPanelTestEnvironment };
