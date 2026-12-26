'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createBackgroundHarness } = require('./helpers/background-harness');
const DEBUG_LOGS_PERSIST_DELAY_MS = 5000;
test('production debug log buffer retains the latest 100 entries', async () => {
  const h = createBackgroundHarness();
  const append = h.run('appendDebugLog');
  for (let i = 1; i <= 120; i++) append('command', 'Shortcut triggered', { tabId: i });
  const { logs } = await h.message({ action: 'getDebugLogs' });
  assert.equal(logs.length, 100);
  assert.equal(logs[0].details.tabId, 21);
  assert.equal(logs[99].details.tabId, 120);
  await h.tick(DEBUG_LOGS_PERSIST_DELAY_MS);
  assert.equal(h.data.local.quickswitch_debug_logs.length, 100);
});

const { sanitizeEntry, formatLogsForExport, copyLogsToClipboard } = require('../background/debug-logs');
const secretLog = { timestamp: 10000, time: 'https://secret.example/secret', level: 'warn', category: 'command',
  message: 'secret page title https://secret.example/path', details: {
    tabId: 10, url: 'https://username:password@example.com/private?token=SECRET#fragment',
    targetUrl: 'https://other.example/private?token=SECRET', title: 'secret page title',
    reason: 'secret-page-title', nested: { url: 'https://secret.example/' }
  }};
test('old and new production logs are redacted in memory, persistence and export', async () => {
  const h = createBackgroundHarness({ local: { quickswitch_debug_logs: [secretLog] } });
  h.run('appendDebugLog')('command', secretLog.message, secretLog.details);
  const { logs } = await h.message({ action: 'getDebugLogs' });
  assert.equal(logs.length, 2);
  assert.equal(logs[0].details.hostname, 'example.com');
  assert.equal(logs[0].details.targetHostname, 'other.example');
  await h.tick(DEBUG_LOGS_PERSIST_DELAY_MS);
  for (const value of [JSON.stringify(logs), JSON.stringify(h.data.local.quickswitch_debug_logs), formatLogsForExport([secretLog])]) {
    assert.doesNotMatch(value, /username|password|private|SECRET|fragment|secret page title|secret\.example|https:\/\//);
  }
  const exported = formatLogsForExport(logs);
  assert.equal(exported.split('\n').length, 2);
  assert.match(exported, /\[WARN\] \[command\] Shortcut triggered/);
});
test('clear logs cannot be undone by a late initial-storage callback', async () => {
  let load;
  const h = createBackgroundHarness({ configure(chrome) { chrome.storage.local.get = (keys, cb) => { load = cb; }; } });
  h.run('ensureDebugLogsLoaded()');
  await h.message({ action: 'clearDebugLogs' });
  load({ quickswitch_debug_logs: [secretLog] });
  await h.tick(DEBUG_LOGS_PERSIST_DELAY_MS);
  assert.equal((await h.message({ action: 'getDebugLogs' })).logs.length, 0);
  assert.equal(h.data.local.quickswitch_debug_logs, undefined);
});

test('a cold-start log request waits for stored logs and merges new entries', async () => {
  let load;
  const h = createBackgroundHarness({ configure(chrome) { chrome.storage.local.get = (_keys, cb) => { load = cb; }; } });
  let response;
  const request = h.message({ action: 'getDebugLogs' }).then(value => { response = value; });
  h.run('appendDebugLog')('command', 'Shortcut triggered', { tabId: 20 });
  await h.flush();
  assert.equal(response, undefined, 'the popup must not see a premature empty cache');
  load({ quickswitch_debug_logs: [secretLog] });
  await request;
  assert.equal(response.ok, true);
  assert.equal(response.logs.length, 2);
  assert.equal(response.logs[1].details.tabId, 20);
});

test('log persistence waits for initialization instead of overwriting unread records', async () => {
  let load;
  const h = createBackgroundHarness({ local: { quickswitch_debug_logs: [secretLog] }, configure(chrome) {
    chrome.storage.local.get = (_keys, cb) => { load = cb; };
  }});
  h.run('appendDebugLog')('command', 'Shortcut triggered', { tabId: 20 });
  await h.tick(DEBUG_LOGS_PERSIST_DELAY_MS);
  assert.equal(h.writes.filter(write => write.area === 'local').length, 0);
  load({ quickswitch_debug_logs: [secretLog] });
  await h.tick(DEBUG_LOGS_PERSIST_DELAY_MS);
  assert.equal(h.data.local.quickswitch_debug_logs.length, 2);
});

test('clearing logs waits for an earlier storage write so it cannot resurrect deleted records', async () => {
  let finishWrite;
  const h = createBackgroundHarness({ local: { quickswitch_debug_logs: [secretLog] }, configure(chrome) {
    const set = chrome.storage.local.set;
    chrome.storage.local.set = (values, cb) => {
      const snapshot = structuredClone(values);
      finishWrite = () => set(snapshot, cb);
    };
  }});
  await h.message({ action: 'getDebugLogs' });
  await h.tick(DEBUG_LOGS_PERSIST_DELAY_MS);
  let response;
  const clear = h.message({ action: 'clearDebugLogs' }).then(value => { response = value; });
  await h.flush();
  assert.equal(response, undefined, 'deletion must wait for the previous write');
  finishWrite();
  await clear;
  assert.equal(response.ok, true);
  await h.tick(DEBUG_LOGS_PERSIST_DELAY_MS);
  assert.equal(h.data.local.quickswitch_debug_logs, undefined);
  assert.equal((await h.message({ action: 'getDebugLogs' })).logs.length, 0);
});

for (const failure of ['lastError', 'throw']) {
  test(`log initialization via ${failure} can be retried without reporting an empty cache`, async () => {
    let reads = 0;
    const h = createBackgroundHarness({ configure(chrome) {
      chrome.storage.local.get = (_keys, cb) => {
        if (++reads === 1) {
          if (failure === 'throw') throw new Error('storage failed');
          chrome.runtime.lastError = { message: 'storage failed' }; cb(); chrome.runtime.lastError = null;
        } else cb({ quickswitch_debug_logs: [secretLog] });
      };
    }});
    assert.equal((await h.message({ action: 'getDebugLogs' })).ok, false);
    const response = await h.message({ action: 'getDebugLogs' });
    assert.equal(response.ok, true);
    assert.equal(response.logs.length, 1);
    assert.equal(reads, 2);
  });
}

for (const failure of ['lastError', 'throw']) {
  test(`failed log clearing via ${failure} preserves memory and persistent records`, async () => {
    const h = createBackgroundHarness({ local: { quickswitch_debug_logs: [secretLog] }, configure(chrome) {
      chrome.storage.local.remove = (_key, cb) => {
        if (failure === 'throw') throw new Error('storage failed');
        chrome.runtime.lastError = { message: 'storage failed' };
        cb();
        chrome.runtime.lastError = null;
      };
    }});
    const response = await h.message({ action: 'clearDebugLogs' });
    assert.equal(response.ok, false);
    assert.equal((await h.message({ action: 'getDebugLogs' })).logs.length, 1);
    await h.tick(DEBUG_LOGS_PERSIST_DELAY_MS);
    assert.equal(h.data.local.quickswitch_debug_logs.length, 1);
  });
}

test('idle cold start performs zero debug log storage reads and writes', async () => {
  const cleanLogs = Array.from({ length: 100 }, (_, i) =>
    sanitizeEntry({ timestamp: 10000 + i, category: 'command', message: 'Shortcut triggered', details: { tabId: i + 1 } })
  );
  let debugLogGets = 0;
  let debugLogSets = 0;
  const h = createBackgroundHarness({
    local: { quickswitch_debug_logs: cleanLogs },
    configure(chrome) {
      const origGet = chrome.storage.local.get;
      const origSet = chrome.storage.local.set;
      chrome.storage.local.get = (keys, cb) => {
        if (Array.isArray(keys) ? keys.includes('quickswitch_debug_logs') : keys === 'quickswitch_debug_logs') {
          debugLogGets++;
        }
        return origGet(keys, cb);
      };
      chrome.storage.local.set = (values, cb) => {
        if (values && Object.prototype.hasOwnProperty.call(values, 'quickswitch_debug_logs')) {
          debugLogSets++;
        }
        return origSet(values, cb);
      };
    }
  });
  await h.tick(DEBUG_LOGS_PERSIST_DELAY_MS * 2);
  assert.equal(debugLogGets, 0);
  assert.equal(debugLogSets, 0);
});

test('getDebugLogs hydration of already-sanitized logs performs zero storage writebacks', async () => {
  const cleanLogs = [
    sanitizeEntry({ timestamp: 10000, category: 'command', message: 'Shortcut triggered', details: { tabId: 1, hostname: 'example.com' } }),
    sanitizeEntry({ timestamp: 10001, category: 'open', message: 'Open complete' })
  ];
  // Simulate JSON round-trip where undefined details property is omitted
  const persistedCleanLogs = JSON.parse(JSON.stringify(cleanLogs));
  let debugLogGets = 0;
  let debugLogSets = 0;
  const h = createBackgroundHarness({
    local: { quickswitch_debug_logs: persistedCleanLogs },
    configure(chrome) {
      const origGet = chrome.storage.local.get;
      const origSet = chrome.storage.local.set;
      chrome.storage.local.get = (keys, cb) => {
        if (Array.isArray(keys) ? keys.includes('quickswitch_debug_logs') : keys === 'quickswitch_debug_logs') {
          debugLogGets++;
        }
        return origGet(keys, cb);
      };
      chrome.storage.local.set = (values, cb) => {
        if (values && Object.prototype.hasOwnProperty.call(values, 'quickswitch_debug_logs')) {
          debugLogSets++;
        }
        return origSet(values, cb);
      };
    }
  });
  const res = await h.message({ action: 'getDebugLogs' });
  assert.equal(res.ok, true);
  assert.equal(res.logs.length, 2);
  await h.tick(DEBUG_LOGS_PERSIST_DELAY_MS * 2);
  assert.equal(debugLogGets, 1);
  assert.equal(debugLogSets, 0);
});

test('getDebugLogs hydration still writes back legacy unsanitized logs once', async () => {
  let debugLogSets = 0;
  const h = createBackgroundHarness({
    local: { quickswitch_debug_logs: [secretLog] },
    configure(chrome) {
      const origSet = chrome.storage.local.set;
      chrome.storage.local.set = (values, cb) => {
        if (values && Object.prototype.hasOwnProperty.call(values, 'quickswitch_debug_logs')) {
          debugLogSets++;
        }
        return origSet(values, cb);
      };
    }
  });
  await h.tick(DEBUG_LOGS_PERSIST_DELAY_MS * 2);
  assert.equal(debugLogSets, 0, 'idle startup must not hydrate or write back legacy logs');
  const res = await h.message({ action: 'getDebugLogs' });
  assert.equal(res.ok, true);
  assert.equal(res.logs.length, 1);
  await h.tick(DEBUG_LOGS_PERSIST_DELAY_MS);
  assert.equal(debugLogSets, 1);
  assert.doesNotMatch(JSON.stringify(h.data.local.quickswitch_debug_logs), /username|password|SECRET|secret\.example/);
});

test('350ms interactive switch coalesces all 6 debug log events into a single storage write', async () => {
  let debugLogSets = 0;
  const h = createBackgroundHarness({
    configure(chrome) {
      const origSet = chrome.storage.local.set;
      chrome.storage.local.set = (values, cb) => {
        if (values && Object.prototype.hasOwnProperty.call(values, 'quickswitch_debug_logs')) {
          debugLogSets++;
        }
        return origSet(values, cb);
      };
    }
  });
  const append = h.run('appendDebugLog');
  append('command', 'Shortcut triggered: show-tab-switcher', { tabId: 10, windowId: 1, hostname: 'example.com', incognito: false });
  await h.tick(40);
  append('open', 'Open complete', { ok: true, reason: '', hostTabId: 10, incognito: false });
  await h.tick(220);
  append('release', 'Modifier released notification received', { key: 'Alt', tabId: 10, incognito: false });
  await h.tick(20);
  append('release', 'Modifier release commit finished', { didCommit: true, incognito: false });
  await h.tick(30);
  append('switch', 'Switch to tab requested', { tabId: 20, windowId: 1, incognito: false });
  await h.tick(40);
  append('switch', 'Switch result', { tabId: 20, ok: true, incognito: false });

  await h.tick(DEBUG_LOGS_PERSIST_DELAY_MS - 1);
  assert.equal(debugLogSets, 0);
  await h.tick(1);
  assert.equal(debugLogSets, 1);
  assert.equal(h.data.local.quickswitch_debug_logs.length, 6);
});

test('appendDebugLog during an in-flight storage write schedules a follow-up write', async () => {
  const pendingWrites = [];
  const h = createBackgroundHarness({
    configure(chrome) {
      const origSet = chrome.storage.local.set;
      chrome.storage.local.set = (values, cb) => {
        const snapshot = structuredClone(values);
        pendingWrites.push(() => origSet(snapshot, cb));
      };
    }
  });
  const append = h.run('appendDebugLog');
  append('command', 'Shortcut triggered', { tabId: 1 });
  await h.tick(DEBUG_LOGS_PERSIST_DELAY_MS);
  assert.equal(pendingWrites.length, 1);

  append('switch', 'Switch result', { tabId: 2, ok: true });
  pendingWrites.shift()();
  await h.flush();
  assert.equal(h.data.local.quickswitch_debug_logs.length, 1);

  await h.tick(DEBUG_LOGS_PERSIST_DELAY_MS);
  assert.equal(pendingWrites.length, 1);
  pendingWrites.shift()();
  await h.flush();
  assert.equal(h.data.local.quickswitch_debug_logs.length, 2);
});

test('clipboard missing, synchronous failure and rejection are all failures', async () => {
  await assert.rejects(copyLogsToClipboard([secretLog], undefined), /clipboard-unavailable/);
  await assert.rejects(copyLogsToClipboard([secretLog], { writeText() { throw new Error('denied'); } }), /denied/);
  await assert.rejects(copyLogsToClipboard([secretLog], { writeText: () => Promise.reject(new Error('denied')) }), /denied/);
  let written;
  await copyLogsToClipboard([secretLog], { writeText(text) { written = text; return Promise.resolve(); } });
  assert.equal(written, formatLogsForExport([secretLog]));
});
