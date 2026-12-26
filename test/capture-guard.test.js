'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const CODE = fs.readFileSync(path.join(__dirname, '../content/capture-guard.js'), 'utf8');
function setup() {
  let now = 10000;
  let host = null;
  let seq = 0;
  const timers = new Map();
  const root = { dataset: {} };
  const window = { setTimeout(fn, ms) { const id = ++seq; timers.set(id, { fn, at: now + ms }); return id; }, clearTimeout: id => timers.delete(id) };
  const context = vm.createContext({ window, document: { documentElement: root, getElementById: () => host }, Date: { now: () => now } });
  vm.runInContext(CODE, context);
  function newHost(visibility = '', priority = '') {
    const values = { visibility };
    const priorities = { visibility: priority };
    host = { id: 'panel', isConnected: true, dataset: {}, style: {
      getPropertyValue: key => values[key] || '', getPropertyPriority: key => priorities[key] || '',
      setProperty: (key, value, importance) => { values[key] = value; priorities[key] = importance || ''; },
      removeProperty: key => { delete values[key]; delete priorities[key]; }
    }};
    const stateKey = '_quickswitchTabSwitcherHostState_2026_unique_';
    const state = window[stateKey] || { activeHost: null, closing: false, ownedHosts: new WeakSet() };
    state.ownedHosts.add(host);
    state.activeHost = host;
    state.closing = false;
    window[stateKey] = state;
    return host;
  }
  function tick(ms) { now += ms; for (const [id, t] of [...timers]) if (t.at <= now) { timers.delete(id); t.fn(); } }
  return { guard: context.QuickSwitchCaptureGuard, root, newHost, tick };
}
test('opening and rebuilding a host cancel capture hiding and invalidate late pixels', () => {
  const h = setup();
  const lease = h.guard.setCaptureVisibilityInPage(true, 'panel', 'capture-1', true);
  assert.equal(lease.hiddenExistingHost, false);
  const first = h.newHost();
  h.guard.prepareHostForDisplay(first);
  assert.equal(first.style.getPropertyValue('visibility'), '');
  assert.equal(h.guard.setCaptureVisibilityInPage(false, 'panel', 'capture-1', false).captureWasActive, false);
  const rebuilt = h.newHost('visible', 'important');
  h.guard.setCaptureVisibilityInPage(true, 'panel', 'capture-2', false);
  assert.equal(rebuilt.style.getPropertyValue('visibility'), 'hidden');
  h.guard.prepareHostForDisplay(rebuilt);
  assert.equal(h.guard.setCaptureVisibilityInPage(false, 'panel', 'capture-2', false).captureWasActive, false);
  assert.equal(rebuilt.style.getPropertyValue('visibility'), 'visible');
  assert.equal(rebuilt.style.getPropertyPriority('visibility'), 'important');
  assert.equal(h.root.dataset.quickswitchCaptureToken, undefined);
});
test('normal capture atomically skips an open host and never hides it', () => {
  const h = setup();
  const host = h.newHost('visible');
  const response = h.guard.setCaptureVisibilityInPage(true, 'panel', 'normal', true);
  assert.equal(response.skipped, true);
  assert.equal(host.style.getPropertyValue('visibility'), 'visible');
  assert.equal(h.root.dataset.quickswitchCaptureToken, undefined);
});
test('capture fail-safe restores an existing host after 2 seconds', () => {
  const h = setup();
  const host = h.newHost();
  const lease = h.guard.setCaptureVisibilityInPage(true, 'panel', 'command', false);
  assert.equal(lease.hiddenExistingHost, true);
  h.tick(1999);
  assert.equal(host.style.getPropertyValue('visibility'), 'hidden');
  h.tick(1);
  assert.equal(host.style.getPropertyValue('visibility'), '');
  assert.equal(h.root.dataset.quickswitchCaptureToken, undefined);
  assert.equal(h.guard.setCaptureVisibilityInPage(false, 'panel', 'command', false).captureWasActive, false);
});
test('late releases cannot clear a newer capture lease', () => {
  const h = setup();
  const host = h.newHost();
  h.guard.setCaptureVisibilityInPage(true, 'panel', 'old', false);
  h.tick(2000);
  h.guard.setCaptureVisibilityInPage(true, 'panel', 'new', false);
  assert.equal(h.guard.setCaptureVisibilityInPage(false, 'panel', 'old', false).captureWasActive, false);
  assert.equal(host.style.getPropertyValue('visibility'), 'hidden');
  assert.equal(h.root.dataset.quickswitchCaptureToken, 'new');
  assert.equal(h.guard.setCaptureVisibilityInPage(false, 'panel', 'new', false).captureWasActive, true);
  assert.equal(host.style.getPropertyValue('visibility'), '');
});
