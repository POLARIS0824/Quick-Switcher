'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createBackgroundHarness } = require('./helpers/background-harness');
const active = { id: 10, windowId: 1, active: true, status: 'complete', url: 'https://example.com/one' };
for (const failure of ['lastError', 'throw']) test(`settings retry after ${failure}, then reuse successful load`, async () => {
  let reads = 0;
  const h = createBackgroundHarness({ configure(chrome) {
    chrome.storage.sync.get = (keys, cb) => {
      if (++reads === 1) {
        if (failure === 'throw') throw new Error('storage failure');
        chrome.runtime.lastError = { message: 'storage failure' }; cb(); chrome.runtime.lastError = null;
      } else cb({ enabled: false, panelTabCount: 7 });
    };
  }});
  await h.flush();
  assert.equal(await h.run('ensureSwitcherSettingsLoaded()'), true);
  assert.equal(h.run('tabSwitcherEnabledCache'), false);
  assert.equal(h.run('panelTabCountCache'), 7);
  await h.run('ensureSwitcherSettingsLoaded()');
  assert.equal(reads, 2);
});
test('concurrent settings loads share the production pending promise', async () => {
  let callback;
  let reads = 0;
  const h = createBackgroundHarness({ configure(chrome) {
    chrome.storage.sync.get = (keys, cb) => { reads++; callback = cb; };
  }});
  const first = h.run('ensureSwitcherSettingsLoaded()');
  const second = h.run('ensureSwitcherSettingsLoaded()');
  assert.equal(first, second);
  callback({ panelTabCount: 10 });
  assert.equal(await first, true);
  assert.equal(reads, 1);
});

test('a cold-start command cannot open the switcher after disabled settings finish loading', async () => {
  let load;
  const messages = [];
  const h = createBackgroundHarness({ tabs: [active, { ...active, id: 20, active: false }], configure(chrome) {
    chrome.storage.sync.get = (_keys, cb) => { load = cb; };
    const send = chrome.tabs.sendMessage;
    chrome.tabs.sendMessage = (id, request, ...rest) => { messages.push(request.action); send(id, request, ...rest); };
  }});
  h.chrome.commands.onCommand.emit('show-tab-switcher');
  await h.flush();
  load({ enabled: false });
  await h.flush();
  assert.equal(h.run('tabSwitcherEnabledCache'), false);
  assert.ok(!messages.includes('openTabSwitcherFromCommand'));
  assert.equal(h.calls.windows.length, 0);
  assert.equal(h.run('tabSwitcherOpeningByWindowKey.size'), 0);
});
test('default selection chooses another tab regardless of current position', () => {
  const select = createBackgroundHarness().run('getDefaultSwitcherSelectedIndex');
  const items = [{ id: 10 }, { id: 20 }, { id: 30 }];
  assert.equal(select(items, 10), 1);
  assert.equal(select(items, 20), 0);
  assert.equal(select(items, 30), 0);
  assert.equal(select(items, 99), 0);
  assert.equal(select([], 10), 0);
  assert.equal(select([{ id: 10 }], 10), 0);
});
test('open host resolves before a hanging candidate and ignores its late response', async () => {
  let late;
  const h = createBackgroundHarness({ tabs: [active, { ...active, id: 20, active: false }], configure(chrome) {
    chrome.tabs.sendMessage = (id, request, optionsOrCb, maybeCb) => {
      const cb = typeof optionsOrCb === 'function' ? optionsOrCb : maybeCb;
      if (id === 10) late = cb;
      else cb({ ok: true, open: true });
    };
  }});
  let found;
  const pending = h.run('findOpenTabSwitcherHostInWindow(1)').then(tab => { found = tab; return tab; });
  await h.flush();
  assert.equal(found.id, 20);
  late({ ok: true, open: true });
  await h.tick(400);
  assert.equal((await pending).id, 20);
});
test('host discovery waits for all negative or timed-out candidates', async () => {
  const h = createBackgroundHarness({ tabs: [active], configure(chrome) { chrome.tabs.sendMessage = () => {}; } });
  let settled = false;
  const pending = h.run('findOpenTabSwitcherHostInWindow(1)').then(tab => { settled = true; return tab; });
  await h.tick(399);
  assert.equal(settled, false);
  await h.tick(1);
  assert.equal(await pending, null);
});
test('host discovery in a large window skips executeScript and bounds sendMessage fan-out', async () => {
  const tabs = Array.from({ length: 60 }, (_, index) => ({
    id: index + 1,
    windowId: 1,
    active: index === 0,
    status: 'complete',
    url: `https://example.com/tab-${index + 1}`
  }));
  const probedTabIds = [];
  const h = createBackgroundHarness({
    tabs,
    configure(chrome) {
      chrome.tabs.sendMessage = (id, request, optionsOrCb, maybeCb) => {
        const cb = typeof optionsOrCb === 'function' ? optionsOrCb : maybeCb;
        if (request.action === 'getOpenTabSwitcherState') {
          probedTabIds.push(id);
          if (id === 1) {
            cb({ ok: true, open: true });
            return;
          }
          chrome.runtime.lastError = { message: 'Could not establish connection. Receiving end does not exist.' };
          cb();
          chrome.runtime.lastError = null;
          return;
        }
        cb({ ok: true, open: false });
      };
    }
  });
  await h.flush();
  const host = await h.run('findOpenTabSwitcherHostInWindow(1)');
  assert.equal(host && host.id, 1);
  assert.equal(h.calls.injections.length, 0);
  assert.ok(probedTabIds.length <= 4, `expected <= 4 probes, got ${probedTabIds.length}`);
});
test('bounded host discovery continues past a hanging active tab without script injection', async () => {
  const tabs = Array.from({ length: 12 }, (_, index) => ({
    id: index + 1,
    windowId: 1,
    active: index === 0,
    status: 'complete',
    url: `https://example.com/tab-${index + 1}`
  }));
  let lateActiveCallback;
  const probedTabIds = [];
  const h = createBackgroundHarness({
    tabs,
    configure(chrome) {
      chrome.tabs.sendMessage = (id, request, optionsOrCb, maybeCb) => {
        const cb = typeof optionsOrCb === 'function' ? optionsOrCb : maybeCb;
        if (request.action === 'getOpenTabSwitcherState') {
          probedTabIds.push(id);
          if (id === 1) {
            lateActiveCallback = cb;
            return;
          }
          if (id === 6) {
            cb({ ok: true, open: true });
            return;
          }
          chrome.runtime.lastError = { message: 'Could not establish connection. Receiving end does not exist.' };
          cb();
          chrome.runtime.lastError = null;
          return;
        }
        cb({ ok: true, open: false });
      };
    }
  });
  await h.flush();
  let found;
  const pending = h.run('findOpenTabSwitcherHostInWindow(1)').then((tab) => { found = tab; return tab; });
  await h.flush();
  assert.equal(found && found.id, 6);
  assert.equal(h.calls.injections.length, 0);
  assert.ok(probedTabIds.length < tabs.length, `expected discovery to stop early, probed ${probedTabIds.length}/${tabs.length}`);
  lateActiveCallback({ ok: true, open: true });
  await h.tick(400);
  assert.equal((await pending).id, 6);
});
test('SPA URL updates debounce to one capture for the latest URL', async () => {
  const h = createBackgroundHarness({ tabs: [active] });
  await h.flush();
  for (const suffix of ['two', 'three', 'four']) {
    const tab = { ...active, url: 'https://example.com/' + suffix };
    h.tabs.set(tab.id, tab);
    h.chrome.tabs.onUpdated.emit(tab.id, { url: tab.url }, tab);
    await h.flush();
  }
  await h.tick(219);
  assert.equal(h.calls.captures.length, 0);
  await h.tick(1);
  assert.equal(h.calls.captures.length, 1);
  assert.ok(h.run('recentTabTracker.getThumbnail(10, "https://example.com/four")'));
});
test('combined URL and complete events schedule one capture; loading and inactive URLs do not', async () => {
  const h = createBackgroundHarness({ tabs: [active] });
  await h.flush();
  const loading = { ...active, status: 'loading', url: 'https://example.com/loading' };
  h.tabs.set(10, loading);
  h.chrome.tabs.onUpdated.emit(10, { url: loading.url, status: 'loading' }, loading);
  const inactive = { ...loading, active: false, status: 'complete' };
  h.tabs.set(10, inactive);
  h.chrome.tabs.onUpdated.emit(10, { url: inactive.url }, inactive);
  await h.tick(300);
  assert.equal(h.calls.captures.length, 0);
  const complete = { ...active, url: 'https://example.com/complete' };
  h.tabs.set(10, complete);
  h.chrome.tabs.onUpdated.emit(10, { url: complete.url, status: 'complete' }, complete);
  await h.tick(220);
  assert.equal(h.calls.captures.length, 1);
});
test('command captures and scheduled captures share the queue and 650ms limit', async () => {
  let callback;
  const h = createBackgroundHarness({ tabs: [active], configure(chrome, clock) {
    chrome.tabs.captureVisibleTab = (id, opts, cb) => { clock.calls.captures.push(id); callback = cb; };
  }});
  await h.flush();
  const capture = h.run('captureSwitcherThumbnailForTab');
  const first = capture(active, 'command-immediate');
  const second = capture(active, 'visible');
  await h.flush();
  assert.equal(h.calls.captures.length, 1);
  callback('data:image/jpeg;base64,FIRST');
  assert.equal(await first, true);
  await h.tick(649);
  assert.equal(h.calls.captures.length, 1);
  await h.tick(1);
  assert.equal(h.calls.captures.length, 2);
  callback('data:image/jpeg;base64,SECOND');
  assert.equal(await second, true);
});
test('expired capture is discarded, released, and cannot overwrite a newer result', async () => {
  let callback;
  const releases = [];
  const h = createBackgroundHarness({ tabs: [active], configure(chrome) {
    chrome.tabs.captureVisibleTab = (id, opts, cb) => { callback = cb; };
    chrome.tabs.sendMessage = (id, request, optionsOrCb, maybeCb) => {
      const cb = typeof optionsOrCb === 'function' ? optionsOrCb : maybeCb;
      if (request.action === 'setTabSwitcherCaptureVisibility' && !request.hidden) releases.push(request.captureToken);
      cb({ ok: true, open: false, expiresAt: 12000, hiddenExistingHost: false, captureWasActive: true });
    };
  }});
  await h.flush();
  h.run('panelInjectedTabIds.add(10)');
  const pending = h.run('captureSwitcherThumbnailForTab')(active, 'command-immediate');
  await h.flush();
  await h.tick(2000);
  assert.equal(await pending, false);
  assert.equal(releases.length, 1);
  callback('data:image/jpeg;base64,LATE');
  await h.flush();
  assert.equal(h.run('recentTabTracker.getThumbnail(10, "https://example.com/one")'), '');
});
test('navigation during capture discards pixels instead of attributing them to the new URL', async () => {
  const h = createBackgroundHarness({ tabs: [active], configure(chrome, clock) {
    chrome.tabs.captureVisibleTab = (id, opts, cb) => {
      clock.tabs.set(10, { ...active, url: 'https://example.com/two' });
      cb('data:image/jpeg;base64,OLD_PAGE');
    };
  }});
  await h.flush();
  assert.equal(await h.run('captureSwitcherThumbnailForTab')(active, 'command-immediate'), false);
  assert.equal(h.run('recentTabTracker.getThumbnail(10, "https://example.com/two")'), '');
});

test('same-URL navigation during capture invalidates the result even after loading completes', async () => {
  let h;
  h = createBackgroundHarness({ tabs: [active], configure(chrome) {
    chrome.tabs.captureVisibleTab = (id, opts, cb) => {
      chrome.tabs.onUpdated.emit(10, { status: 'loading' }, { ...active, status: 'loading' });
      chrome.tabs.onUpdated.emit(10, { status: 'complete' }, active);
      cb('data:image/jpeg;base64,OLD_DOCUMENT');
    };
  }});
  await h.flush();
  assert.equal(await h.run('captureSwitcherThumbnailForTab')(active, 'command-immediate'), false);
  assert.equal(h.run('recentTabTracker.getThumbnail(10, "https://example.com/one")'), '');
});
test('capture failure always releases its document lease', async () => {
  const releases = [];
  const h = createBackgroundHarness({ tabs: [active], configure(chrome) {
    chrome.tabs.captureVisibleTab = (id, opts, cb) => {
      chrome.runtime.lastError = { message: 'capture failed' }; cb(); chrome.runtime.lastError = null;
    };
    chrome.tabs.sendMessage = (id, request, optionsOrCb, maybeCb) => {
      const cb = typeof optionsOrCb === 'function' ? optionsOrCb : maybeCb;
      if (request.action === 'setTabSwitcherCaptureVisibility' && !request.hidden) releases.push(request.captureToken);
      cb({ ok: true, open: false, expiresAt: 12000, hiddenExistingHost: true, captureWasActive: true });
    };
  }});
  await h.flush();
  h.run('panelInjectedTabIds.add(10)');
  const pending = h.run('captureSwitcherThumbnailForTab')(active, 'command-immediate');
  await h.tick(48);
  assert.equal(await pending, false);
  assert.equal(releases.length, 1);
});
