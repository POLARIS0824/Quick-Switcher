'use strict';
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const SHORTCUT_CODE = fs.readFileSync(path.join(__dirname, '../../shared/shortcut.js'), 'utf8');
const PANEL_CODE = fs.readFileSync(path.join(__dirname, '../../content/panel.js'), 'utf8');

function toCamelDatasetKey(attrName) {
  return attrName
    .slice(5)
    .replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
}

function getElementAttributeValue(node, attrName) {
  if (!node) return null;
  if (attrName.startsWith('data-')) {
    const dsKey = toCamelDatasetKey(attrName);
    if (node.dataset && Object.prototype.hasOwnProperty.call(node.dataset, dsKey)) {
      return String(node.dataset[dsKey]);
    }
  }
  if (typeof node.getAttribute === 'function') {
    const val = node.getAttribute(attrName);
    if (val !== null && val !== undefined) {
      return String(val);
    }
  }
  return null;
}

function matchesCompoundSelector(node, compound) {
  if (!node || !compound) return false;
  let rest = compound.trim();

  // Extract :not(...) clauses first
  const notClauses = [];
  rest = rest.replace(/:not\(([^)]+)\)/g, (_, inner) => {
    notClauses.push(inner.trim());
    return '';
  });
  for (const neg of notClauses) {
    if (matchesCompoundSelector(node, neg)) {
      return false;
    }
  }

  // Extract [attr] or [attr="val"] clauses
  const attrClauses = [];
  rest = rest.replace(/\[([a-zA-Z0-9_-]+)(?:=["']?([^"'\]]*)["']?)?\]/g, (_, name, value) => {
    attrClauses.push({ name, value });
    return '';
  });
  for (const attr of attrClauses) {
    const actual = getElementAttributeValue(node, attr.name);
    if (attr.value === undefined) {
      if (actual === null) return false;
    } else if (actual !== attr.value) {
      return false;
    }
  }

  // Extract #id
  const idMatches = rest.match(/#[a-zA-Z0-9_-]+/g) || [];
  rest = rest.replace(/#[a-zA-Z0-9_-]+/g, '');
  for (const idToken of idMatches) {
    if (node.id !== idToken.slice(1)) return false;
  }

  // Extract .class
  const classMatches = rest.match(/\.[a-zA-Z0-9_-]+/g) || [];
  rest = rest.replace(/\.[a-zA-Z0-9_-]+/g, '');
  if (classMatches.length > 0) {
    const classes = String(node.className || '').split(/\s+/).filter(Boolean);
    for (const clsToken of classMatches) {
      if (!classes.includes(clsToken.slice(1))) return false;
    }
  }

  // Remaining token is tagName (if any)
  const tag = rest.trim();
  if (tag && tag !== '*') {
    if (String(node.tagName || '').toUpperCase() !== tag.toUpperCase()) {
      return false;
    }
  }
  return true;
}

function matchesSelectorChain(node, rootBoundary, selectorText) {
  const groups = String(selectorText || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return groups.some((group) => {
    const parts = group.split(/\s+/).filter(Boolean);
    if (!parts.length) return false;
    if (!matchesCompoundSelector(node, parts[parts.length - 1])) {
      return false;
    }
    let cursor = node.parentNode;
    for (let i = parts.length - 2; i >= 0; i -= 1) {
      while (cursor && cursor !== rootBoundary && !matchesCompoundSelector(cursor, parts[i])) {
        cursor = cursor.parentNode;
      }
      if (!cursor || !matchesCompoundSelector(cursor, parts[i])) {
        return false;
      }
      cursor = cursor.parentNode;
    }
    return true;
  });
}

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
      add(cls) {
        const set = new Set(String(el.className || '').split(/\s+/).filter(Boolean));
        set.add(cls);
        el.className = Array.from(set).join(' ');
      },
      remove(cls) {
        const set = new Set(String(el.className || '').split(/\s+/).filter(Boolean));
        set.delete(cls);
        el.className = Array.from(set).join(' ');
      },
      contains(cls) {
        return String(el.className || '').split(/\s+/).includes(cls);
      }
    },
    setAttribute(k, v) {
      el[k] = v;
    },
    getAttribute(k) {
      return el[k] !== undefined ? el[k] : null;
    },
    hasAttribute(k) {
      return k in el;
    },
    removeAttribute(k) {
      delete el[k];
    },
    get firstChild() {
      return children.length > 0 ? children[0] : null;
    },
    querySelector(selector) {
      function search(node) {
        for (const child of (node.children || [])) {
          if (matchesSelectorChain(child, el, selector)) {
            return child;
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
          if (matchesSelectorChain(child, el, selector)) {
            results.push(child);
          }
          search(child);
        }
      }
      search(el);
      return results;
    },
    appendChild(child) {
      if (child.parentNode && typeof child.parentNode.removeChild === 'function') {
        child.parentNode.removeChild(child);
      }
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
    defaultView: mockWindow,
    hasFocus: () => true,
    fullscreenElement: null,
    activeElement: null,
    documentElement: rootEl,
    body: bodyEl,
    createElement: (tag) => createMockElement(tag),
    getElementById: (id) => rootEl.children.find((c) => c.id === id) || null,
    querySelector: (sel) => rootEl.querySelector(sel),
    querySelectorAll: (sel) => rootEl.querySelectorAll(sel),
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
    URL,
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    Date: clock.Date,
    Math,
    Number,
    String,
    Boolean,
    Array,
    Set,
    Map,
    Object
  };

  vm.createContext(sandbox);
  vm.runInContext(SHORTCUT_CODE, sandbox);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../../content/capture-guard.js'), 'utf8'), sandbox);
  vm.runInContext(PANEL_CODE, sandbox);

  return { sandbox, rootEl, mockChrome, mockWindow, mockDoc };
}

module.exports = { setupPanelTestEnvironment, createMockElement };
