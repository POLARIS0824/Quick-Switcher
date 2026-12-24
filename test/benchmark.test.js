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
  benchGetRecentTabs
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
    getRecentTabs: { tabCount: 500, warmStack: stubLatency, coldStack: stubLatency }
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
  assert.match(md, /## Key Takeaways/);
});
