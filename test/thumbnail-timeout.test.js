'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createBackgroundHarness } = require('./helpers/background-harness');
const a = { id: 10, windowId: 1, active: true, status: 'complete', url: 'https://example.com/a' };
const b = { ...a, id: 20, windowId: 2, url: 'https://example.com/b' };

for (const transport of ['message', 'script']) for (const phase of ['acquire', 'release', 'cleanup']) {
  test(`a stalled ${transport} during capture ${phase} cannot block another window`, async () => {
    let late;
    let token;
    const releases = [];
    const h = createBackgroundHarness({ tabs: [a, b], configure(chrome, clock) {
      const send = chrome.tabs.sendMessage;
      const inject = chrome.scripting.executeScript;
      const shouldStall = request => {
        const visibility = request.action === 'setTabSwitcherCaptureVisibility';
        return (phase === 'acquire' && visibility && request.hidden) ||
          ((phase === 'release' || phase === 'cleanup') && visibility && !request.hidden);
      };
      chrome.scripting.executeScript = (options, cb) => {
        const request = options.func && options.func.name === 'getOpenTabSwitcherStateInPage'
          ? { action: 'getOpenTabSwitcherState' }
          : { action: 'setTabSwitcherCaptureVisibility', hidden: options.args[0], captureToken: options.args[2] };
        if (options.target.tabId === a.id) {
          const visibility = request.action === 'setTabSwitcherCaptureVisibility';
          if (visibility && !request.hidden) releases.push(request.captureToken);
          if (phase === 'cleanup' && visibility && request.hidden) clock.tabs.set(a.id, { ...a, active: false });
          if (transport === 'script' && shouldStall(request)) {
            late = response => cb([{ result: response }]);
            token = request.captureToken;
            return;
          }
        }
        inject(options, cb);
      };
      chrome.tabs.sendMessage = (id, request, optionsOrCb, maybeCb) => {
        const cb = typeof optionsOrCb === 'function' ? optionsOrCb : maybeCb;
        if (id === a.id) {
          const visibility = request.action === 'setTabSwitcherCaptureVisibility';
          if (visibility && !request.hidden) releases.push(request.captureToken);
          if (phase === 'cleanup' && visibility && request.hidden) clock.tabs.set(a.id, { ...a, active: false });
          if (shouldStall(request)) {
            if (transport === 'script') {
              chrome.runtime.lastError = { message: 'No receiver' };
              cb();
              chrome.runtime.lastError = null;
            } else {
              late = cb;
              token = request.captureToken;
            }
            return;
          }
        }
        if (typeof optionsOrCb === 'function') {
          send(id, request, optionsOrCb);
        } else {
          send(id, request, optionsOrCb, maybeCb);
        }
      };
    }});
    await h.flush();
    if (transport === 'message') h.run('panelInjectedTabIds.add(10)');
    const capture = h.run('captureSwitcherThumbnailForTab');
    let first, second;
    capture(a, 'visible').then(result => { first = result; });
    capture(b, 'command-immediate').then(result => { second = result; });
    await h.tick(10000);
    assert.equal(first, false, 'the stalled capture must settle');
    assert.equal(second, true, 'the healthy window must keep capturing');
    assert.ok(h.run('recentTabTracker.getThumbnail(20, "https://example.com/b")'));
    assert.equal(h.run('recentTabTracker.getThumbnail(10, "https://example.com/a")'), '');
    const captures = h.calls.captures.length;
    late({ ok: true, open: false, expiresAt: h.context.Date.now() + 2000,
      hiddenExistingHost: false, captureWasActive: true });
    await h.flush();
    assert.equal(h.calls.captures.length, captures, 'late responses must not restart an abandoned capture');
    assert.equal(h.run('recentTabTracker.getThumbnail(10, "https://example.com/a")'), '');
    if (phase === 'acquire') assert.ok(releases.includes(token), 'a late acquired lease must be released with its token');
  });
}
