'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
function popup(clipboard, language = 'en', getClipboard, configureChrome) {
  const elements = new Map();
  function getElement(id) {
    if (!elements.has(id)) elements.set(id, {
      textContent: '', value: '', dataset: {}, listeners: new Map(),
      addEventListener(type, fn) { this.listeners.set(type, fn); },
      setAttribute(name, value) { this[name] = value; },
      removeAttribute(name) { delete this[name]; }
    });
    return elements.get(id);
  }
  const swatches = ['default', 'violet', 'teal', 'orange', 'pink'].map(value => {
    const element = getElement('swatch-' + value);
    const labelText = getElement('swatch-text-' + value);
    element.dataset.value = value;
    element.querySelector = selector => selector === '.swatch-label-text' ? labelText : null;
    return element;
  });
  const radios = ['default', 'violet', 'teal', 'orange', 'pink'].map(value => {
    const radio = getElement('radio-' + value);
    radio.value = value;
    return radio;
  });
  const navigator = { language, clipboard };
  if (getClipboard) Object.defineProperty(navigator, 'clipboard', { get: getClipboard });
  const chrome = { runtime: { getManifest: () => require('../manifest.json'), sendMessage: (request, cb) => cb({ ok: true, logs: [{ timestamp: 10000, category: 'command' }] }) },
    storage: { sync: { get: (keys, cb) => cb({}) } } };
  if (configureChrome) configureChrome(chrome);
  const context = vm.createContext({ navigator, URL, console, setTimeout: () => 1, clearTimeout() {},
    document: {
      getElementById: getElement,
      querySelectorAll: selector => selector.includes('color-swatch') ? swatches
        : selector.includes('panelAccent') ? radios : []
    },
    chrome
  });
  for (const file of ['background/debug-logs.js', 'pages/popup.js']) vm.runInContext(fs.readFileSync(path.join(__dirname, '..', file), 'utf8'), context);
  async function click(id) {
    getElement(id).listeners.get('click')();
    for (let i = 0; i < 20; i++) await Promise.resolve();
    return getElement('status').textContent;
  }
  return { getElement, swatches, radios, copy: () => click('copy-logs-btn'), clear: () => click('clear-logs-btn') };
}

for (const failure of ['response', 'missing-response', 'lastError', 'throw']) {
  test(`popup reports log clearing failure for ${failure}`, async () => {
    const p = popup(undefined, 'en', undefined, chrome => {
      const send = chrome.runtime.sendMessage;
      chrome.runtime.sendMessage = (request, cb) => {
        if (request.action !== 'clearDebugLogs') return send(request, cb);
        if (failure === 'throw') throw new Error('disconnected');
        if (failure === 'lastError') chrome.runtime.lastError = { message: 'disconnected' };
        cb(failure === 'missing-response' ? undefined : { ok: failure === 'lastError' });
        chrome.runtime.lastError = null;
      };
    });
    assert.equal(await p.clear(), 'Could not clear logs, please retry');
    assert.equal(p.getElement('logs-count-badge').textContent, '(1)');
    assert.equal(p.getElement('clear-logs-btn').disabled, false);
  });
}

test('popup shows log read errors instead of claiming there are no logs', async () => {
  const p = popup(undefined, 'en', undefined, chrome => {
    chrome.runtime.sendMessage = (_request, cb) => cb({ ok: false });
  });
  assert.equal(p.getElement('status').textContent, 'Could not load logs, please retry');
  assert.equal(await p.copy(), 'Could not load logs, please retry');
});

test('popup reports clear success only after the background acknowledges deletion', async () => {
  let done;
  const p = popup(undefined, 'en', undefined, chrome => {
    const send = chrome.runtime.sendMessage;
    chrome.runtime.sendMessage = (request, cb) => {
      if (request.action === 'clearDebugLogs') done = cb;
      else send(request, cb);
    };
  });
  assert.equal(await p.clear(), '');
  done({ ok: true });
  assert.equal(p.getElement('status').textContent, 'Logs cleared');
});
test('popup reports failure when clipboard is unavailable, throws, or rejects', async () => {
  for (const clipboard of [undefined, { writeText() { throw new Error('denied'); } }, { writeText: () => Promise.reject(new Error('denied')) }]) {
    assert.equal(await popup(clipboard).copy(), 'Copy failed, please retry');
  }
  assert.equal(await popup(undefined, 'en', () => { throw new Error('denied'); }).copy(), 'Copy failed, please retry');
});
test('popup reports success only after clipboard writing resolves', async () => {
  let done;
  const p = popup({ writeText: () => new Promise(resolve => { done = resolve; }) });
  assert.equal(await p.copy(), '');
  done();
  for (let i = 0; i < 20; i++) await Promise.resolve();
  assert.equal(p.getElement('status').textContent, 'Logs copied to clipboard (1)');
});
test('English popup provides translated guide and accessible swatch labels', () => {
  const p = popup(undefined);
  assert.equal(p.getElement('guide-btn').title, 'Guide');
  assert.equal(p.swatches[0].title, 'Default blue');
  assert.equal(p.swatches[0].querySelector('.swatch-label-text').textContent, 'Default blue');
  assert.equal(p.swatches[0]['aria-label'], undefined);
  assert.equal(p.radios[0]['aria-label'], 'Default blue');
  assert.ok(p.swatches.every((swatch, idx) =>
    swatch.title &&
    swatch.querySelector('.swatch-label-text').textContent === swatch.title &&
    swatch['aria-label'] === undefined &&
    p.radios[idx]['aria-label'] === swatch.title
  ));
});
