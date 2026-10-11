'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createBackgroundHarness } = require('./helpers/background-harness');
test('production debug log buffer retains the latest 100 entries', async () => {
  const h = createBackgroundHarness();
  const append = h.run('appendDebugLog');
  for (let i = 1; i <= 120; i++) append('command', 'Shortcut triggered', { tabId: i });
  const { logs } = await h.message({ action: 'getDebugLogs' });
  assert.equal(logs.length, 100);
  assert.equal(logs[0].details.tabId, 21);
  assert.equal(logs[99].details.tabId, 120);
  await h.tick(200);
  assert.equal(h.data.local.quickswitch_debug_logs.length, 100);
});

const { formatLogsForExport, copyLogsToClipboard } = require('../background/debug-logs');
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
  await h.tick(200);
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
  await h.message({ action: 'clearDebugLogs' });
  load({ quickswitch_debug_logs: [secretLog] });
  await h.tick(200);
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
  await h.tick(200);
  assert.equal(h.writes.filter(write => write.area === 'local').length, 0);
  load({ quickswitch_debug_logs: [secretLog] });
  await h.tick(200);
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
  await h.tick(200);
  let response;
  const clear = h.message({ action: 'clearDebugLogs' }).then(value => { response = value; });
  await h.flush();
  assert.equal(response, undefined, 'deletion must wait for the previous write');
  finishWrite();
  await clear;
  assert.equal(response.ok, true);
  await h.tick(200);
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
    await h.tick(200);
    assert.equal(h.data.local.quickswitch_debug_logs.length, 1);
  });
}
test('clipboard missing, synchronous failure and rejection are all failures', async () => {
  await assert.rejects(copyLogsToClipboard([secretLog], undefined), /clipboard-unavailable/);
  await assert.rejects(copyLogsToClipboard([secretLog], { writeText() { throw new Error('denied'); } }), /denied/);
  await assert.rejects(copyLogsToClipboard([secretLog], { writeText: () => Promise.reject(new Error('denied')) }), /denied/);
  let written;
  await copyLogsToClipboard([secretLog], { writeText(text) { written = text; return Promise.resolve(); } });
  assert.equal(written, formatLogsForExport([secretLog]));
});
