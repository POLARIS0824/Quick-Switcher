'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const {
  computeStats,
  formatMs,
  formatBytes,
  formatPctChange,
  buildComparisonMarkdown
} = require('../scripts/benchmark-stats');
const { parseArgs } = require('../scripts/benchmark');
const {
  benchThumbnailWriteAmplification,
  benchFallbackHostDiscovery,
  benchGetRecentTabs,
  benchSwitchToTab,
  benchThumbnailQueueCoalescing,
  benchThumbnailRemovalBatching,
  benchPanelPreOpenDomScan,
  benchFrameTargetedMessaging,
  benchFaviconPostMountIpc
} = require('../scripts/benchmark-worker');

const REPO_ROOT = path.resolve(__dirname, '..');

test('computeStats calculates min, p50, p95, max, and mean accurately', () => {
  const stats = computeStats([10, 20, 30, 40, 50]);
  assert.equal(stats.count, 5);
  assert.equal(stats.min, 10);
  assert.equal(stats.p50, 30);
  assert.equal(stats.max, 50);
  assert.equal(stats.mean, 30);
  assert.ok(stats.p95 >= 40 && stats.p95 <= 50);

  const empty = computeStats([]);
  assert.equal(empty.count, 0);
  assert.equal(empty.p50, 0);
});

test('formatting helpers format ms, bytes, and percentage deltas cleanly', () => {
  assert.equal(formatMs(1.2346), '1.235 ms');
  assert.equal(formatMs(24.567), '24.57 ms');
  assert.equal(formatMs(150.25), '150.3 ms');
  assert.equal(formatBytes(512), '512 B');
  assert.equal(formatBytes(2048), '2.0 KB');
  assert.equal(formatBytes(2 * 1024 * 1024), '2.00 MB');
  assert.equal(formatPctChange(100, 75), '-25.0%');
  assert.equal(formatPctChange(100, 150), '+50.0%');
  assert.equal(formatPctChange(0, 0), '0.0%');
});

test('parseArgs parses default and custom CLI flags', () => {
  const defaults = parseArgs([]);
  assert.equal(defaults.base, '886fe13');
  assert.equal(defaults.head, 'HEAD');
  assert.equal(defaults.json, false);
  assert.equal(defaults.browser, false);

  const custom = parseArgs(['--base', 'v1.5.5', '--head', 'main', '--json', '--iterations', '5', '--browser']);
  assert.equal(custom.base, 'v1.5.5');
  assert.equal(custom.head, 'main');
  assert.equal(custom.json, true);
  assert.equal(custom.iterations, 5);
  assert.equal(custom.browser, true);
});

test('benchmark worker measures thumbnail write amplification, host discovery, and getRecentTabs on HEAD', async () => {
  const thumb = await benchThumbnailWriteAmplification(REPO_ROOT);
  assert.equal(thumb['20'].keysWritten, 1);
  assert.equal(thumb['50'].keysWritten, 1);
  assert.ok(thumb['20'].totalBytes > 20 * 1024 && thumb['20'].totalBytes < 40 * 1024);

  const discovery = await benchFallbackHostDiscovery(REPO_ROOT, { discoveryIterations: 2 });
  assert.equal(discovery.tabCount, 50);
  assert.equal(discovery.executeScriptCalls, 0);
  assert.equal(discovery.sendMessageCalls, 49);
  assert.equal(discovery.latency.count, 2);

  const recent = benchGetRecentTabs(REPO_ROOT, { recentTabsIterations: 10 });
  assert.equal(recent.tabCount, 500);
  assert.equal(recent.warmStack.count, 10);
  assert.equal(recent.coldStack.count, 10);
});

test('benchmark worker covers switchToTab, thumbnail queue, removal batching, DOM scan, frame targeting, and favicon batching', async () => {
  const switchResult = await benchSwitchToTab(REPO_ROOT, { switchToTabIterations: 2 });
  assert.equal(switchResult.sameWindow.windowsUpdateCalls, 0);
  assert.equal(switchResult.sameWindow.tabsUpdateCalls, 1);
  assert.equal(switchResult.sameWindow.tabsGetCalls, 0);
  assert.equal(switchResult.sameWindow.totalIpcCalls, 1);
  assert.equal(switchResult.sameWindow.responseOk, true);
  assert.equal(switchResult.crossWindow.windowsUpdateCalls, 1);
  assert.equal(switchResult.crossWindow.tabsGetCalls, 0);
  assert.equal(switchResult.crossWindow.totalIpcCalls, 2);
  assert.equal(switchResult.sameWindow.latency.count, 2);

  const queue = await benchThumbnailQueueCoalescing(REPO_ROOT, { thumbnailQueueIterations: 1, thumbnailBurstSize: 5 });
  assert.equal(queue.burstSize, 5);
  assert.ok(queue.tabsGetCalls <= 2, `expected coalesced tabs.get calls, got ${queue.tabsGetCalls}`);
  assert.equal(queue.captureVisibleTabCalls, 1);
  assert.equal(queue.latency.count, 1);

  const removal = await benchThumbnailRemovalBatching(REPO_ROOT, { thumbnailRemovalIterations: 1 });
  assert.equal(removal.storedCount, 20);
  assert.equal(removal.burstSize, 24);
  assert.equal(removal.removeCalls, 1);
  assert.equal(removal.removeKeys, 20);

  const dom = benchPanelPreOpenDomScan(REPO_ROOT, { domNodes: 2000, domScanIterations: 2 });
  assert.equal(dom.nodeCount, 2000);
  assert.equal(dom.selectorScans, 0);
  assert.equal(dom.nodesVisited, 0);
  assert.equal(dom.ok, true);
  assert.equal(dom.latency.count, 2);

  const frames = await benchFrameTargetedMessaging(REPO_ROOT, { frameTargetingIterations: 1 });
  assert.equal(frames.simulatedFrames, 5);
  assert.ok(frames.messagesSent > 0);
  assert.ok(frames.targetedMessages > 0);
  assert.ok(frames.frameDeliveries < frames.messagesSent * frames.simulatedFrames);

  const favicon = await benchFaviconPostMountIpc(REPO_ROOT, { faviconBatchIterations: 1 });
  assert.equal(favicon.supported, true);
  assert.equal(favicon.itemCount, 10);
  assert.equal(favicon.updatesDelivered, 10);
  assert.ok(favicon.messagesSent >= 1 && favicon.messagesSent <= 2, `expected batched favicon messages, got ${favicon.messagesSent}`);
});

test('buildComparisonMarkdown renders all required benchmark sections and takeaways', () => {
  const stubLatency = { count: 3, min: 10, p50: 15, p95: 20, max: 22, mean: 16 };
  const stubPanel = {
    realistic: {
      warm: { '20': { latency: stubLatency, waves: 3 }, '100': { latency: stubLatency, waves: 3 }, '500': { latency: stubLatency, waves: 3 } },
      coldTypicalFavicon: { '20': { latency: stubLatency, waves: 4 }, '100': { latency: stubLatency, waves: 4 }, '500': { latency: stubLatency, waves: 4 } },
      coldSlowFavicon: { '20': { latency: stubLatency, waves: 4 }, '100': { latency: stubLatency, waves: 4 }, '500': { latency: stubLatency, waves: 4 } }
    },
    zeroLatency: {
      warm: { '20': { latency: stubLatency, waves: 3 }, '100': { latency: stubLatency, waves: 3 }, '500': { latency: stubLatency, waves: 3 } },
      cold: { '20': { latency: stubLatency, waves: 4 }, '100': { latency: stubLatency, waves: 4 }, '500': { latency: stubLatency, waves: 4 } }
    }
  };
  const stubResult = {
    version: '1.6.1',
    panelOpen: stubPanel,
    thumbnailWriteAmp: {
      '20': { cacheSize: 20, writeCalls: 1, keysWritten: 1, totalBytes: 25000 },
      '50': { cacheSize: 50, writeCalls: 1, keysWritten: 1, totalBytes: 25000 }
    },
    fallbackDiscovery: { tabCount: 50, executeScriptCalls: 0, sendMessageCalls: 49, latency: stubLatency },
    getRecentTabs: { tabCount: 500, warmStack: stubLatency, coldStack: stubLatency },
    switchToTab: {
      sameWindow: { latency: stubLatency, windowsUpdateCalls: 1, tabsUpdateCalls: 1, tabsGetCalls: 1, totalIpcCalls: 3, responseOk: true },
      crossWindow: { latency: stubLatency, windowsUpdateCalls: 1, tabsUpdateCalls: 1, tabsGetCalls: 1, totalIpcCalls: 3, responseOk: true }
    },
    thumbnailQueue: {
      burstSize: 8,
      latency: stubLatency,
      tabsGetCalls: 8,
      executeScriptCalls: 2,
      captureVisibleTabCalls: 1,
      tabsQueryCalls: 2
    },
    thumbnailRemoval: { storedCount: 20, burstSize: 24, removeCalls: 24, removeKeys: 24 },
    panelPreOpen: { nodeCount: 100000, latency: stubLatency, selectorScans: 2, nodesVisited: 200000, ok: true },
    frameTargeting: { simulatedFrames: 5, messagesSent: 4, frameDeliveries: 20, targetedMessages: 0, broadcastMessages: 4 },
    faviconBatching: { supported: true, itemCount: 10, messagesSent: 10, updatesDelivered: 10, batches: 10 }
  };

  const md = buildComparisonMarkdown({
    meta: {
      baseRef: '886fe13',
      baseShortSha: '886fe13',
      baseVersion: '1.5.5',
      headRef: 'HEAD',
      headShortSha: '6be97ec',
      headVersion: '1.6.1',
      nodeVersion: process.version,
      platform: process.platform,
      arch: process.arch,
      timestamp: '2026-12-24T00:00:00.000Z'
    },
    base: stubResult,
    head: stubResult,
    browser: null
  });

  assert.match(md, /1\. End-to-End Panel-Opening Latency/);
  assert.match(md, /2\. Thumbnail Storage Write Amplification/);
  assert.match(md, /3\. Fallback Host Discovery/);
  assert.match(md, /4\. `getRecentTabs\(\)` URL Parsing & Execution Time/);
  assert.match(md, /5\. `switchToTab` IPC Cost/);
  assert.match(md, /6\. Thumbnail Capture Queue Coalescing/);
  assert.match(md, /7\. Thumbnail Removal Batching/);
  assert.match(md, /8\. Panel Pre-Open DOM Scan/);
  assert.match(md, /9\. Panel Message Frame Targeting/);
  assert.match(md, /10\. Favicon Post-Mount IPC Batching/);
  assert.match(md, /## Key Takeaways/);
  assert.doesNotMatch(md, /PR #\d/);
});
