'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const SHORTCUT_CODE = fs.readFileSync(path.join(ROOT, 'shared/shortcut.js'), 'utf8');
const KEY_OBSERVER_CODE = fs.readFileSync(path.join(ROOT, 'content/key-observer.js'), 'utf8');

function createInstrumentedKeyObserver(initialTime = 10000) {
  let now = initialTime;
  const listeners = new Map();
  const sentMessages = [];
  let runtimeMessageListener = null;

  const counters = {
    dateNowCalls: 0,
    setAllocations: 0,
    mapAllocations: 0,
    normalizeModifierOrKeyCodeCalls: 0,
    regexTestCalls: 0
  };

  const mockWindow = {
    addEventListener(type, fn) {
      if (!listeners.has(type)) {
        listeners.set(type, []);
      }
      listeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const list = listeners.get(type) || [];
      const idx = list.indexOf(fn);
      if (idx !== -1) {
        list.splice(idx, 1);
      }
    }
  };

  const mockChrome = {
    runtime: {
      id: 'perf-test-ext',
      lastError: null,
      onMessage: {
        addListener(fn) {
          runtimeMessageListener = fn;
        },
        removeListener(fn) {
          if (runtimeMessageListener === fn) {
            runtimeMessageListener = null;
          }
        }
      },
      sendMessage(message, cb) {
        sentMessages.push({ message, at: now });
        if (typeof cb === 'function') {
          cb({ ok: true });
        }
      }
    }
  };

  class TrackedSet extends Set {
    constructor(...args) {
      counters.setAllocations += 1;
      super(...args);
    }
  }

  class TrackedMap extends Map {
    constructor(...args) {
      counters.mapAllocations += 1;
      super(...args);
    }
  }

  const ctx = vm.createContext({
    window: mockWindow,
    chrome: mockChrome,
    Date: {
      now: () => {
        counters.dateNowCalls += 1;
        return now;
      }
    },
    Set: TrackedSet,
    Map: TrackedMap,
    Array,
    Object,
    String,
    Number,
    Boolean,
    console,
    __onRegexTest: () => {
      counters.regexTestCalls += 1;
    }
  });
  ctx.globalThis = ctx;

  vm.runInContext(SHORTCUT_CODE, ctx);

  const originalNormalize = ctx.QuickSwitchShortcut.normalizeModifierOrKeyCode;
  ctx.QuickSwitchShortcut = Object.freeze(Object.assign({}, ctx.QuickSwitchShortcut, {
    normalizeModifierOrKeyCode(value) {
      counters.normalizeModifierOrKeyCodeCalls += 1;
      return originalNormalize(value);
    }
  }));

  vm.runInContext(KEY_OBSERVER_CODE, ctx);

  vm.runInContext(`
    (function() {
      const origTest = RegExp.prototype.test;
      RegExp.prototype.test = function(str) {
        __onRegexTest();
        return origTest.call(this, str);
      };
    })();
  `, ctx);

  return {
    counters,
    resetCounters() {
      counters.dateNowCalls = 0;
      counters.setAllocations = 0;
      counters.mapAllocations = 0;
      counters.normalizeModifierOrKeyCodeCalls = 0;
      counters.regexTestCalls = 0;
    },
    setTime(t) {
      now = t;
    },
    advance(ms) {
      now += ms;
    },
    keydown(evt) {
      const list = listeners.get('keydown') || [];
      list.forEach((fn) => fn(Object.assign({
        isTrusted: true,
        isComposing: false,
        repeat: false,
        altKey: false,
        ctrlKey: false,
        metaKey: false,
        shiftKey: false
      }, evt)));
    },
    keyup(evt) {
      const list = listeners.get('keyup') || [];
      list.forEach((fn) => fn(Object.assign({
        isTrusted: true,
        altKey: false,
        ctrlKey: false,
        metaKey: false,
        shiftKey: false
      }, evt)));
    },
    blur(target = mockWindow) {
      const list = listeners.get('blur') || [];
      list.forEach((fn) => fn({ target }));
    },
    arm(request) {
      let response = null;
      if (runtimeMessageListener) {
        runtimeMessageListener(request, {}, (r) => { response = r; });
      }
      return response;
    },
    getReleaseMessages() {
      return sentMessages.filter(
        (entry) => entry.message && entry.message.action === 'notifyTabSwitcherShortcutModifierReleased'
      );
    }
  };
}

test('unarmed normal typing skips normalizeModifierOrKeyCode, regexes, Set/Map allocations, and Date.now while preserving 80ms early-release replay', () => {
  const h = createInstrumentedKeyObserver(10000);
  h.resetCounters();

  const keys = [
    { key: 'a', code: 'KeyA' },
    { key: 'q', code: 'KeyQ' },
    { key: '5', code: 'Digit5' },
    { key: ' ', code: 'Space' },
    { key: ',', code: 'Comma' },
    { key: 'Enter', code: 'Enter' }
  ];

  for (let i = 0; i < 100; i += 1) {
    const k = keys[i % keys.length];
    h.keydown(k);
    h.keyup(k);
  }

  assert.equal(h.counters.normalizeModifierOrKeyCodeCalls, 0, 'unarmed typing must not call normalizeModifierOrKeyCode');
  assert.equal(h.counters.regexTestCalls, 0, 'unarmed typing must not run RegExp.prototype.test');
  assert.equal(h.counters.setAllocations, 0, 'unarmed typing must not allocate Sets');
  assert.equal(h.counters.mapAllocations, 0, 'unarmed typing must not allocate Maps');
  assert.equal(h.counters.dateNowCalls, 0, 'unarmed non-modifier typing must not call Date.now()');

  // Now verify early modifier release within the 80ms pre-command drift window still replays on arm.
  h.setTime(20000);
  h.keydown({ key: 'Alt', code: 'AltLeft', altKey: true });
  h.advance(30);
  h.keyup({ key: 'Alt', code: 'AltLeft', altKey: false });
  h.advance(50); // drift = 50ms <= 80ms
  const armResult = h.arm({
    action: 'armTabSwitcherShortcutRelease',
    keys: ['Alt'],
    commandStartedAt: 20080
  });

  assert.equal(armResult.ok, true);
  const releases = h.getReleaseMessages();
  assert.equal(releases.length, 1, 'early Alt release within 80ms drift must replay on arm');
  assert.equal(releases[0].message.key, 'Alt');
});

test('expired modifier keydown older than 5000ms does not infer a fresh release on a later character keyup', () => {
  const h = createInstrumentedKeyObserver(10000);

  // User presses Alt at T = 10000, but no Alt keyup is ever observed in this frame.
  h.keydown({ key: 'Alt', code: 'AltLeft', altKey: true });

  // 5001ms later (> RELEASE_REPLAY_WINDOW_MS), user releases a normal character with altKey: false.
  h.advance(5001);
  h.keyup({ key: 'a', code: 'KeyA', altKey: false });

  // 20ms later, arm arrives within 80ms drift of the character keyup.
  h.advance(20);
  h.arm({
    action: 'armTabSwitcherShortcutRelease',
    keys: ['Alt'],
    commandStartedAt: 15021
  });

  assert.equal(
    h.getReleaseMessages().length,
    0,
    'expired modifier keydown (> 5000ms) must not infer a fresh release on later character keyup'
  );
});

test('inferred modifier release within 5000ms replays on arm and clears pending bit for subsequent typing', () => {
  const h = createInstrumentedKeyObserver(10000);

  h.keydown({ key: 'Alt', code: 'AltLeft', altKey: true });
  h.advance(40);
  // Alt release was missed by DOM, inferred from Q keyup with altKey: false within 5000ms.
  h.keyup({ key: 'q', code: 'KeyQ', altKey: false });

  // Pending bit should now be cleared, so further unarmed typing does not call Date.now().
  h.resetCounters();
  h.keydown({ key: 'b', code: 'KeyB' });
  h.keyup({ key: 'b', code: 'KeyB' });
  assert.equal(h.counters.dateNowCalls, 0, 'cleared pending bit restores O(1) Date.now-free fast path');

  h.advance(30); // drift = 30ms <= 80ms from inferred Alt release at 10040
  h.arm({
    action: 'armTabSwitcherShortcutRelease',
    keys: ['Alt'],
    commandStartedAt: 10070
  });

  const releases = h.getReleaseMessages();
  assert.equal(releases.length, 1, 'inferred Alt release within 5000ms must replay on arm');
  assert.equal(releases[0].message.key, 'Alt');
});

test('direct modifier release after >5000ms hold still buffers and replays within 80ms drift', () => {
  const h = createInstrumentedKeyObserver(10000);

  h.keydown({ key: 'Alt', code: 'AltLeft', altKey: true });
  h.advance(6000);
  h.keyup({ key: 'Alt', code: 'AltLeft', altKey: false });
  h.advance(40);
  h.arm({
    action: 'armTabSwitcherShortcutRelease',
    keys: ['Alt'],
    commandStartedAt: 16040
  });

  const releases = h.getReleaseMessages();
  assert.equal(releases.length, 1, 'direct Alt release after long hold must still replay within 80ms drift');
  assert.equal(releases[0].message.key, 'Alt');
});
