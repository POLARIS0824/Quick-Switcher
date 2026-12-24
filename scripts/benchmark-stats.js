'use strict';

function computeStats(samples) {
  const valid = (Array.isArray(samples) ? samples : [])
    .map(Number)
    .filter((n) => Number.isFinite(n))
    .sort((a, b) => a - b);

  if (valid.length === 0) {
    return { count: 0, min: 0, p50: 0, p95: 0, max: 0, mean: 0 };
  }

  const percentile = (p) => {
    if (valid.length === 1) return valid[0];
    const idx = (p / 100) * (valid.length - 1);
    const lo = Math.floor(idx);
    const hi = Math.ceil(idx);
    if (lo === hi) return valid[lo];
    return valid[lo] + (valid[hi] - valid[lo]) * (idx - lo);
  };

  const sum = valid.reduce((acc, v) => acc + v, 0);
  return {
    count: valid.length,
    min: valid[0],
    p50: percentile(50),
    p95: percentile(95),
    max: valid[valid.length - 1],
    mean: sum / valid.length
  };
}

function formatMs(val) {
  if (!Number.isFinite(val)) return 'N/A';
  if (Math.abs(val) >= 100) return `${val.toFixed(1)} ms`;
  if (Math.abs(val) >= 10) return `${val.toFixed(2)} ms`;
  return `${val.toFixed(3)} ms`;
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes)) return 'N/A';
  const abs = Math.abs(bytes);
  if (abs >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  if (abs >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${Math.round(bytes)} B`;
}

function formatDeltaMs(base, head) {
  if (!Number.isFinite(base) || !Number.isFinite(head)) return 'N/A';
  const diff = head - base;
  const sign = diff > 0 ? '+' : '';
  return `${sign}${formatMs(diff)}`;
}

function formatDeltaBytes(base, head) {
  if (!Number.isFinite(base) || !Number.isFinite(head)) return 'N/A';
  const diff = head - base;
  const sign = diff > 0 ? '+' : '';
  return `${sign}${formatBytes(diff)}`;
}

function formatDeltaInt(base, head) {
  if (!Number.isFinite(base) || !Number.isFinite(head)) return 'N/A';
  const diff = Math.round(head - base);
  const sign = diff > 0 ? '+' : '';
  return `${sign}${diff}`;
}

function formatPctChange(base, head) {
  if (!Number.isFinite(base) || !Number.isFinite(head)) return 'N/A';
  if (base === 0) {
    if (head === 0) return '0.0%';
    return head > 0 ? '+∞%' : '-∞%';
  }
  const pct = ((head - base) / Math.abs(base)) * 100;
  const sign = pct > 0 ? '+' : '';
  return `${sign}${pct.toFixed(1)}%`;
}

function renderMarkdownTable(headers, rows) {
  const sep = headers.map((_, i) => (i === 0 ? ':---' : '---:'));
  const lines = [
    `| ${headers.join(' | ')} |`,
    `| ${sep.join(' | ')} |`
  ];
  for (const row of rows) {
    lines.push(`| ${row.join(' | ')} |`);
  }
  return lines.join('\n');
}

function buildComparisonMarkdown(report) {
  const { meta, base, head, browser } = report;
  const baseLabel = `${meta.baseRef} (${meta.baseShortSha})`;
  const headLabel = `${meta.headRef} (${meta.headShortSha})`;
  const lines = [];

  lines.push(`# QuickSwitcher Comparative Performance Benchmark`);
  lines.push('');
  lines.push(`- **Baseline**: \`${baseLabel}\`${meta.baseVersion ? ` (v${meta.baseVersion})` : ''}`);
  lines.push(`- **Target**: \`${headLabel}\`${meta.headVersion ? ` (v${meta.headVersion})` : ''}`);
  lines.push(`- **Node.js**: \`${meta.nodeVersion}\` on \`${meta.platform} ${meta.arch}\``);
  lines.push(`- **Timestamp**: \`${meta.timestamp}\``);
  lines.push('');

  // 1. Panel-opening latency (Realistic IPC/network latency)
  lines.push(`## 1. End-to-End Panel-Opening Latency`);
  lines.push('');
  lines.push(`### 1a. Realistic Simulated IPC & Favicon Fetch Latencies`);
  lines.push('');
  lines.push(
    `_Simulated latencies: \`tabs.query\` 4ms, \`commands.getAll\` 2ms, \`storage.*.get\` 2ms, ` +
    `\`tabs.getZoom\` 2ms, \`tabs.sendMessage\` 4ms, \`executeScript(files)\` 12ms, \`executeScript(func)\` 5ms; ` +
    `cold favicon fetch: 40ms (typical) / 150ms (slow, hits 120ms timeout)._`
  );
  lines.push('');

  const realisticRows = [];
  for (const scenario of ['warm', 'coldTypicalFavicon', 'coldSlowFavicon']) {
    const scenarioName = scenario === 'warm'
      ? 'Warm (cached favicons + warm tab)'
      : scenario === 'coldTypicalFavicon'
        ? 'Cold (40ms favicon fetch + cold tab)'
        : 'Cold (150ms slow favicon / 120ms timeout)';
    for (const tabCount of [20, 100, 500]) {
      const b = base.panelOpen.realistic[scenario][String(tabCount)];
      const h = head.panelOpen.realistic[scenario][String(tabCount)];
      realisticRows.push([
        `${scenarioName} — ${tabCount} tabs`,
        `${formatMs(b.latency.p50)} / ${formatMs(b.latency.p95)} / ${formatMs(b.latency.max)} (${b.waves}w)`,
        `${formatMs(h.latency.p50)} / ${formatMs(h.latency.p95)} / ${formatMs(h.latency.max)} (${h.waves}w)`,
        formatDeltaMs(b.latency.p50, h.latency.p50),
        formatPctChange(b.latency.p50, h.latency.p50)
      ]);
    }
  }
  lines.push(renderMarkdownTable(
    ['Scenario', `${meta.baseRef} P50 / P95 / Max (waves)`, `${meta.headRef} P50 / P95 / Max (waves)`, 'P50 Delta', 'P50 %'],
    realisticRows
  ));
  lines.push('');

  // 1b. Zero-latency CPU/overhead baseline
  lines.push(`### 1b. Zero-Latency Overhead Baseline (Pure JS / Mock DOM)`);
  lines.push('');
  const zeroRows = [];
  for (const scenario of ['warm', 'cold']) {
    const scenarioName = scenario === 'warm' ? 'Warm (0ms IPC)' : 'Cold (0ms IPC)';
    for (const tabCount of [20, 100, 500]) {
      const b = base.panelOpen.zeroLatency[scenario][String(tabCount)];
      const h = head.panelOpen.zeroLatency[scenario][String(tabCount)];
      zeroRows.push([
        `${scenarioName} — ${tabCount} tabs`,
        `${formatMs(b.latency.p50)} / ${formatMs(b.latency.p95)} / ${formatMs(b.latency.max)}`,
        `${formatMs(h.latency.p50)} / ${formatMs(h.latency.p95)} / ${formatMs(h.latency.max)}`,
        formatDeltaMs(b.latency.p50, h.latency.p50),
        formatPctChange(b.latency.p50, h.latency.p50)
      ]);
    }
  }
  lines.push(renderMarkdownTable(
    ['Scenario', `${meta.baseRef} P50 / P95 / Max`, `${meta.headRef} P50 / P95 / Max`, 'P50 Delta', 'P50 %'],
    zeroRows
  ));
  lines.push('');

  // 2. Thumbnail storage write amplification
  lines.push(`## 2. Thumbnail Storage Write Amplification (Single-Thumbnail Update)`);
  lines.push('');
  const thumbRows = [];
  for (const cacheSize of [20, 50]) {
    const b = base.thumbnailWriteAmp[String(cacheSize)];
    const h = head.thumbnailWriteAmp[String(cacheSize)];
    thumbRows.push([
      `Cache size ${cacheSize} (~25 KB/thumb) — Payload bytes`,
      formatBytes(b.totalBytes),
      formatBytes(h.totalBytes),
      formatDeltaBytes(b.totalBytes, h.totalBytes),
      formatPctChange(b.totalBytes, h.totalBytes)
    ]);
    thumbRows.push([
      `Cache size ${cacheSize} — Keys written / storage.set calls`,
      `${b.keysWritten} keys / ${b.writeCalls} calls`,
      `${h.keysWritten} keys / ${h.writeCalls} calls`,
      `${formatDeltaInt(b.keysWritten, h.keysWritten)} keys`,
      formatPctChange(b.keysWritten, h.keysWritten)
    ]);
  }
  lines.push(renderMarkdownTable(
    ['Metric', meta.baseRef, meta.headRef, 'Delta', '% Change'],
    thumbRows
  ));
  lines.push('');

  // 3. Fallback host discovery
  lines.push(`## 3. Fallback Host Discovery (50-Tab Window, Active Tab Restricted \`chrome://\`)`);
  lines.push('');
  const bDisc = base.fallbackDiscovery;
  const hDisc = head.fallbackDiscovery;
  const discRows = [
    [
      '`chrome.scripting.executeScript` calls',
      String(bDisc.executeScriptCalls),
      String(hDisc.executeScriptCalls),
      formatDeltaInt(bDisc.executeScriptCalls, hDisc.executeScriptCalls),
      formatPctChange(bDisc.executeScriptCalls, hDisc.executeScriptCalls)
    ],
    [
      '`chrome.tabs.sendMessage` calls',
      String(bDisc.sendMessageCalls),
      String(hDisc.sendMessageCalls),
      formatDeltaInt(bDisc.sendMessageCalls, hDisc.sendMessageCalls),
      formatPctChange(bDisc.sendMessageCalls, hDisc.sendMessageCalls)
    ],
    [
      'Wall-clock latency (P50 / P95 / Max)',
      `${formatMs(bDisc.latency.p50)} / ${formatMs(bDisc.latency.p95)} / ${formatMs(bDisc.latency.max)}`,
      `${formatMs(hDisc.latency.p50)} / ${formatMs(hDisc.latency.p95)} / ${formatMs(hDisc.latency.max)}`,
      formatDeltaMs(bDisc.latency.p50, hDisc.latency.p50),
      formatPctChange(bDisc.latency.p50, hDisc.latency.p50)
    ]
  ];
  lines.push(renderMarkdownTable(
    ['Metric', meta.baseRef, meta.headRef, 'Delta', '% Change'],
    discRows
  ));
  lines.push('');

  // 4. getRecentTabs() URL parsing & execution time
  lines.push(`## 4. \`getRecentTabs()\` URL Parsing & Execution Time (500 Tabs)`);
  lines.push('');
  const recentRows = [];
  for (const mode of ['warmStack', 'coldStack']) {
    const label = mode === 'warmStack'
      ? '500 tabs (warm MRU stack, 1 pass)'
      : '500 tabs (empty MRU stack, fallback filter + sort)';
    const b = base.getRecentTabs[mode];
    const h = head.getRecentTabs[mode];
    recentRows.push([
      label,
      `${formatMs(b.p50)} / ${formatMs(b.p95)} / ${formatMs(b.max)}`,
      `${formatMs(h.p50)} / ${formatMs(h.p95)} / ${formatMs(h.max)}`,
      formatDeltaMs(b.p50, h.p50),
      formatPctChange(b.p50, h.p50)
    ]);
  }
  lines.push(renderMarkdownTable(
    ['Scenario', `${meta.baseRef} P50 / P95 / Max`, `${meta.headRef} P50 / P95 / Max`, 'P50 Delta', 'P50 %'],
    recentRows
  ));
  lines.push('');

  // 5. Optional Real Chromium Extension Benchmark
  if (browser && browser.ran) {
    lines.push(`## 5. Real Chromium Unpacked-Extension Panel-Open Latency`);
    lines.push('');
    lines.push(`_Measured in headless Chromium (\`${browser.chromeVersion || browser.chromePath}\`) with ${browser.tabCount} real local HTTP tabs._`);
    lines.push('');
    const browserRows = [];
    for (const mode of ['cold', 'warm']) {
      const label = mode === 'cold' ? 'Real Chromium — Cold open (first Alt+Q on tab)' : 'Real Chromium — Warm open (subsequent Alt+Q on tab)';
      const b = browser.base[mode];
      const h = browser.head[mode];
      browserRows.push([
        label,
        `${formatMs(b.p50)} / ${formatMs(b.p95)} / ${formatMs(b.max)}`,
        `${formatMs(h.p50)} / ${formatMs(h.p95)} / ${formatMs(h.max)}`,
        formatDeltaMs(b.p50, h.p50),
        formatPctChange(b.p50, h.p50)
      ]);
    }
    lines.push(renderMarkdownTable(
      ['Scenario', `${meta.baseRef} P50 / P95 / Max`, `${meta.headRef} P50 / P95 / Max`, 'P50 Delta', 'P50 %'],
      browserRows
    ));
    lines.push('');
  } else if (browser && browser.skippedReason) {
    lines.push(`## 5. Real Chromium Unpacked-Extension Benchmark`);
    lines.push('');
    lines.push(`_Skipped: ${browser.skippedReason}_`);
    lines.push('');
  }

  // Takeaways
  lines.push(`## Key Takeaways`);
  lines.push('');
  const warm100B = base.panelOpen.realistic.warm['100'].latency.p50;
  const warm100H = head.panelOpen.realistic.warm['100'].latency.p50;
  const coldTyp100B = base.panelOpen.realistic.coldTypicalFavicon['100'].latency.p50;
  const coldTyp100H = head.panelOpen.realistic.coldTypicalFavicon['100'].latency.p50;
  const coldSlow100B = base.panelOpen.realistic.coldSlowFavicon['100'].latency.p50;
  const coldSlow100H = head.panelOpen.realistic.coldSlowFavicon['100'].latency.p50;
  const thumb50B = base.thumbnailWriteAmp['50'].totalBytes;
  const thumb50H = head.thumbnailWriteAmp['50'].totalBytes;

  lines.push(
    `- **Warm panel open (100 tabs, realistic IPC)**: ${formatMs(warm100B)} → ${formatMs(warm100H)} ` +
    `(${formatDeltaMs(warm100B, warm100H)}, ${formatPctChange(warm100B, warm100H)}). ` +
    `PR #3's parallelized IPC waves and \`panelInjectedTabIds\` tracking reduce round-trips when favicons are cached.`
  );
  lines.push(
    `- **Cold panel open trade-off (100 tabs, realistic IPC)**: ` +
    `Typical 40ms favicon fetch: ${formatMs(coldTyp100B)} → ${formatMs(coldTyp100H)} (${formatDeltaMs(coldTyp100B, coldTyp100H)}, ${formatPctChange(coldTyp100B, coldTyp100H)}); ` +
    `slow 150ms favicon fetch: ${formatMs(coldSlow100B)} → ${formatMs(coldSlow100H)} (${formatDeltaMs(coldSlow100B, coldSlow100H)}, ${formatPctChange(coldSlow100B, coldSlow100H)}). ` +
    `${coldSlow100H > coldSlow100B ? '**Regression**: ' : ''}PR #5's \`await resolveFaviconsForSwitcherItems(...)\` (120ms timeout) sits on the critical path before panel injection, offsetting or outweighing PR #3's IPC savings when favicons are uncached.`
  );
  lines.push(
    `- **Thumbnail storage write amplification (50-thumbnail cache)**: ${formatBytes(thumb50B)} → ${formatBytes(thumb50H)} ` +
    `(${formatPctChange(thumb50B, thumb50H)}), keys written ${base.thumbnailWriteAmp['50'].keysWritten} → ${head.thumbnailWriteAmp['50'].keysWritten}. ` +
    `PR #1's dirty-thumbnail tracking eliminates full-cache rewrites on single-thumbnail updates.`
  );
  lines.push(
    `- **Fallback host discovery (50-tab window, restricted active tab)**: \`executeScript\` injections ${bDisc.executeScriptCalls} → ${hDisc.executeScriptCalls} ` +
    `(${formatPctChange(bDisc.executeScriptCalls, hDisc.executeScriptCalls)}), wall-clock P50 ${formatMs(bDisc.latency.p50)} → ${formatMs(hDisc.latency.p50)} ` +
    `(${formatDeltaMs(bDisc.latency.p50, hDisc.latency.p50)}, ${formatPctChange(bDisc.latency.p50, hDisc.latency.p50)}). ` +
    `PR #2 eliminates all speculative script injections via message-only probing with concurrency=4 (note: when no host is open across 49 tabs, bounded concurrency serializes message batches across ~13 waves rather than firing all 49 in parallel).`
  );
  lines.push(
    `- **\`getRecentTabs()\` on 500 tabs**: Warm stack P50 ${formatMs(base.getRecentTabs.warmStack.p50)} → ${formatMs(head.getRecentTabs.warmStack.p50)} ` +
    `(${formatPctChange(base.getRecentTabs.warmStack.p50, head.getRecentTabs.warmStack.p50)}); ` +
    `cold stack P50 ${formatMs(base.getRecentTabs.coldStack.p50)} → ${formatMs(head.getRecentTabs.coldStack.p50)} ` +
    `(${formatPctChange(base.getRecentTabs.coldStack.p50, head.getRecentTabs.coldStack.p50)}). ` +
    `\`shouldIncludeTab()\` still constructs \`new URL()\` per tab on every call.`
  );
  if (browser && browser.ran) {
    lines.push(
      `- **Real Chromium unpacked extension (${browser.tabCount} tabs)**: ` +
      `Cold open P50 ${formatMs(browser.base.cold.p50)} → ${formatMs(browser.head.cold.p50)} (${formatDeltaMs(browser.base.cold.p50, browser.head.cold.p50)}, ${formatPctChange(browser.base.cold.p50, browser.head.cold.p50)}); ` +
      `warm open P50 ${formatMs(browser.base.warm.p50)} → ${formatMs(browser.head.warm.p50)} (${formatDeltaMs(browser.base.warm.p50, browser.head.warm.p50)}, ${formatPctChange(browser.base.warm.p50, browser.head.warm.p50)}).`
    );
  }

  return lines.join('\n');
}

module.exports = {
  computeStats,
  formatMs,
  formatBytes,
  formatDeltaMs,
  formatDeltaBytes,
  formatDeltaInt,
  formatPctChange,
  renderMarkdownTable,
  buildComparisonMarkdown
};
