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

  // 5. switchToTab IPC cost
  lines.push(`## 5. \`switchToTab\` IPC Cost (Realistic Simulated IPC Latencies)`);
  lines.push('');
  lines.push('_Simulated latencies: `tabs.update` 5ms, `windows.update` 5ms, `tabs.get` 4ms._');
  lines.push('');
  const switchRows = [];
  for (const scenario of ['sameWindow', 'crossWindow']) {
    const label = scenario === 'sameWindow'
      ? 'Same-window in-page switch'
      : 'Cross-window in-page switch';
    const b = base.switchToTab[scenario];
    const h = head.switchToTab[scenario];
    switchRows.push([
      label,
      `${formatMs(b.latency.p50)} / ${formatMs(b.latency.p95)} / ${formatMs(b.latency.max)}`,
      `${formatMs(h.latency.p50)} / ${formatMs(h.latency.p95)} / ${formatMs(h.latency.max)}`,
      formatDeltaMs(b.latency.p50, h.latency.p50),
      formatPctChange(b.latency.p50, h.latency.p50),
      `${b.totalIpcCalls} (win ${b.windowsUpdateCalls}, tab ${b.tabsUpdateCalls}, get ${b.tabsGetCalls}) → ` +
        `${h.totalIpcCalls} (win ${h.windowsUpdateCalls}, tab ${h.tabsUpdateCalls}, get ${h.tabsGetCalls})`
    ]);
  }
  lines.push(renderMarkdownTable(
    ['Scenario', `${meta.baseRef} P50 / P95 / Max`, `${meta.headRef} P50 / P95 / Max`, 'P50 Delta', 'P50 %', 'IPC calls (base → head)'],
    switchRows
  ));
  lines.push('');

  // 6. Thumbnail capture queue coalescing
  const bQueue = base.thumbnailQueue;
  const hQueue = head.thumbnailQueue;
  lines.push(`## 6. Thumbnail Capture Queue Coalescing (Burst of ${hQueue.burstSize} Rapid Activations)`);
  lines.push('');
  const queueRows = [
    [
      '`tabs.get` calls',
      String(bQueue.tabsGetCalls),
      String(hQueue.tabsGetCalls),
      formatDeltaInt(bQueue.tabsGetCalls, hQueue.tabsGetCalls),
      formatPctChange(bQueue.tabsGetCalls, hQueue.tabsGetCalls)
    ],
    [
      '`executeScript` capture-guard calls',
      String(bQueue.executeScriptCalls),
      String(hQueue.executeScriptCalls),
      formatDeltaInt(bQueue.executeScriptCalls, hQueue.executeScriptCalls),
      formatPctChange(bQueue.executeScriptCalls, hQueue.executeScriptCalls)
    ],
    [
      '`captureVisibleTab` calls',
      String(bQueue.captureVisibleTabCalls),
      String(hQueue.captureVisibleTabCalls),
      formatDeltaInt(bQueue.captureVisibleTabCalls, hQueue.captureVisibleTabCalls),
      formatPctChange(bQueue.captureVisibleTabCalls, hQueue.captureVisibleTabCalls)
    ],
    [
      'Wall-clock latency (P50 / P95 / Max)',
      `${formatMs(bQueue.latency.p50)} / ${formatMs(bQueue.latency.p95)} / ${formatMs(bQueue.latency.max)}`,
      `${formatMs(hQueue.latency.p50)} / ${formatMs(hQueue.latency.p95)} / ${formatMs(hQueue.latency.max)}`,
      formatDeltaMs(bQueue.latency.p50, hQueue.latency.p50),
      formatPctChange(bQueue.latency.p50, hQueue.latency.p50)
    ]
  ];
  lines.push(renderMarkdownTable(
    ['Metric', meta.baseRef, meta.headRef, 'Delta', '% Change'],
    queueRows
  ));
  lines.push('');

  // 7. Thumbnail removal batching
  const bRemoval = base.thumbnailRemoval;
  const hRemoval = head.thumbnailRemoval;
  lines.push(`## 7. Thumbnail Removal Batching (Burst Close of ${hRemoval.burstSize} Tabs, ${hRemoval.storedCount} Stored)`);
  lines.push('');
  const keysPerCall = (entry) => (entry.removeCalls > 0 ? (entry.removeKeys / entry.removeCalls) : 0);
  const removalRows = [
    [
      '`storage.session.remove` calls',
      String(bRemoval.removeCalls),
      String(hRemoval.removeCalls),
      formatDeltaInt(bRemoval.removeCalls, hRemoval.removeCalls),
      formatPctChange(bRemoval.removeCalls, hRemoval.removeCalls)
    ],
    [
      'Keys removed per call',
      keysPerCall(bRemoval).toFixed(1),
      keysPerCall(hRemoval).toFixed(1),
      formatDeltaInt(keysPerCall(bRemoval), keysPerCall(hRemoval)),
      formatPctChange(keysPerCall(bRemoval), keysPerCall(hRemoval))
    ],
    [
      'Total keys removed',
      String(bRemoval.removeKeys),
      String(hRemoval.removeKeys),
      formatDeltaInt(bRemoval.removeKeys, hRemoval.removeKeys),
      formatPctChange(bRemoval.removeKeys, hRemoval.removeKeys)
    ]
  ];
  lines.push(renderMarkdownTable(
    ['Metric', meta.baseRef, meta.headRef, 'Delta', '% Change'],
    removalRows
  ));
  lines.push('');

  // 8. Panel pre-open DOM scan
  const bDom = base.panelPreOpen;
  const hDom = head.panelPreOpen;
  lines.push(`## 8. Panel Pre-Open DOM Scan (${hDom.nodeCount}-Node Synthetic Page)`);
  lines.push('');
  const domRows = [
    [
      'Pre-open `querySelector` scans',
      String(bDom.selectorScans),
      String(hDom.selectorScans),
      formatDeltaInt(bDom.selectorScans, hDom.selectorScans),
      formatPctChange(bDom.selectorScans, hDom.selectorScans)
    ],
    [
      'Document nodes visited',
      String(bDom.nodesVisited),
      String(hDom.nodesVisited),
      formatDeltaInt(bDom.nodesVisited, hDom.nodesVisited),
      formatPctChange(bDom.nodesVisited, hDom.nodesVisited)
    ],
    [
      'Toggle latency (P50 / P95 / Max)',
      `${formatMs(bDom.latency.p50)} / ${formatMs(bDom.latency.p95)} / ${formatMs(bDom.latency.max)}`,
      `${formatMs(hDom.latency.p50)} / ${formatMs(hDom.latency.p95)} / ${formatMs(hDom.latency.max)}`,
      formatDeltaMs(bDom.latency.p50, hDom.latency.p50),
      formatPctChange(bDom.latency.p50, hDom.latency.p50)
    ]
  ];
  lines.push(renderMarkdownTable(
    ['Metric', meta.baseRef, meta.headRef, 'Delta', '% Change'],
    domRows
  ));
  lines.push('');

  // 9. Frame-targeted messaging
  const bFrame = base.frameTargeting;
  const hFrame = head.frameTargeting;
  lines.push(`## 9. Panel Message Frame Targeting (1 Top Frame + ${hFrame.simulatedFrames - 1} Subframes)`);
  lines.push('');
  const frameRows = [
    [
      '`tabs.sendMessage` calls',
      String(bFrame.messagesSent),
      String(hFrame.messagesSent),
      formatDeltaInt(bFrame.messagesSent, hFrame.messagesSent),
      formatPctChange(bFrame.messagesSent, hFrame.messagesSent)
    ],
    [
      'Frame deliveries',
      String(bFrame.frameDeliveries),
      String(hFrame.frameDeliveries),
      formatDeltaInt(bFrame.frameDeliveries, hFrame.frameDeliveries),
      formatPctChange(bFrame.frameDeliveries, hFrame.frameDeliveries)
    ],
    [
      'Explicit `frameId` targeted messages',
      String(bFrame.targetedMessages),
      String(hFrame.targetedMessages),
      formatDeltaInt(bFrame.targetedMessages, hFrame.targetedMessages),
      formatPctChange(bFrame.targetedMessages, hFrame.targetedMessages)
    ],
    [
      'Broadcast (all-frame) messages',
      String(bFrame.broadcastMessages),
      String(hFrame.broadcastMessages),
      formatDeltaInt(bFrame.broadcastMessages, hFrame.broadcastMessages),
      formatPctChange(bFrame.broadcastMessages, hFrame.broadcastMessages)
    ]
  ];
  lines.push(renderMarkdownTable(
    ['Metric', meta.baseRef, meta.headRef, 'Delta', '% Change'],
    frameRows
  ));
  lines.push('');

  // 10. Favicon post-mount IPC batching
  const bFav = base.faviconBatching;
  const hFav = head.faviconBatching;
  lines.push(`## 10. Favicon Post-Mount IPC Batching (${hFav.itemCount} Post-Mount Fetches)`);
  lines.push('');
  if (bFav.supported && hFav.supported) {
    const faviconRows = [
      [
        'Favicon update messages',
        String(bFav.messagesSent),
        String(hFav.messagesSent),
        formatDeltaInt(bFav.messagesSent, hFav.messagesSent),
        formatPctChange(bFav.messagesSent, hFav.messagesSent)
      ],
      [
        'Favicon updates delivered',
        String(bFav.updatesDelivered),
        String(hFav.updatesDelivered),
        formatDeltaInt(bFav.updatesDelivered, hFav.updatesDelivered),
        formatPctChange(bFav.updatesDelivered, hFav.updatesDelivered)
      ],
      [
        'Updates per message',
        (bFav.messagesSent ? (bFav.updatesDelivered / bFav.messagesSent).toFixed(1) : '0.0'),
        (hFav.messagesSent ? (hFav.updatesDelivered / hFav.messagesSent).toFixed(1) : '0.0'),
        formatDeltaInt(
          bFav.messagesSent ? (bFav.updatesDelivered / bFav.messagesSent) : 0,
          hFav.messagesSent ? (hFav.updatesDelivered / hFav.messagesSent) : 0
        ),
        formatPctChange(
          bFav.messagesSent ? (bFav.updatesDelivered / bFav.messagesSent) : 0,
          hFav.messagesSent ? (hFav.updatesDelivered / hFav.messagesSent) : 0
        )
      ]
    ];
    lines.push(renderMarkdownTable(
      ['Metric', meta.baseRef, meta.headRef, 'Delta', '% Change'],
      faviconRows
    ));
  } else {
    lines.push('_Skipped: `createAsyncFaviconHydration` is not present in both refs._');
  }
  lines.push('');

  // 11. Optional Real Chromium Extension Benchmark
  if (browser && browser.ran) {
    lines.push(`## 11. Real Chromium Unpacked-Extension Panel-Open Latency`);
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
    lines.push(`## 11. Real Chromium Unpacked-Extension Benchmark`);
    lines.push('');
    lines.push(`_Skipped: ${browser.skippedReason}_`);
    lines.push('');
  }

  // Takeaways (derived from measured data; no hardcoded PR references)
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
  const bSw = base.switchToTab.sameWindow;
  const hSw = head.switchToTab.sameWindow;
  const bSwCross = base.switchToTab.crossWindow;
  const hSwCross = head.switchToTab.crossWindow;

  lines.push(
    `- **Panel open (100 tabs, realistic IPC)**: Warm P50 ${formatMs(warm100B)} → ${formatMs(warm100H)} ` +
    `(${formatDeltaMs(warm100B, warm100H)}, ${formatPctChange(warm100B, warm100H)}); ` +
    `cold typical favicon ${formatMs(coldTyp100B)} → ${formatMs(coldTyp100H)} ` +
    `(${formatDeltaMs(coldTyp100B, coldTyp100H)}, ${formatPctChange(coldTyp100B, coldTyp100H)}); ` +
    `cold slow favicon ${formatMs(coldSlow100B)} → ${formatMs(coldSlow100H)} ` +
    `(${formatDeltaMs(coldSlow100B, coldSlow100H)}, ${formatPctChange(coldSlow100B, coldSlow100H)}).`
  );
  lines.push(
    `- **\`switchToTab\` IPC cost**: Same-window switch P50 ${formatMs(bSw.latency.p50)} → ${formatMs(hSw.latency.p50)} ` +
    `(${formatDeltaMs(bSw.latency.p50, hSw.latency.p50)}, ${formatPctChange(bSw.latency.p50, hSw.latency.p50)}), ` +
    `IPC calls ${bSw.totalIpcCalls} → ${hSw.totalIpcCalls} (windows.update ${bSw.windowsUpdateCalls} → ${hSw.windowsUpdateCalls}, ` +
    `tabs.update ${bSw.tabsUpdateCalls} → ${hSw.tabsUpdateCalls}, tabs.get ${bSw.tabsGetCalls} → ${hSw.tabsGetCalls}); ` +
    `cross-window P50 ${formatMs(bSwCross.latency.p50)} → ${formatMs(hSwCross.latency.p50)} ` +
    `(${formatPctChange(bSwCross.latency.p50, hSwCross.latency.p50)}), IPC calls ${bSwCross.totalIpcCalls} → ${hSwCross.totalIpcCalls}.`
  );
  lines.push(
    `- **Thumbnail capture queue coalescing (${hQueue.burstSize}-activation burst)**: \`tabs.get\` calls ${bQueue.tabsGetCalls} → ${hQueue.tabsGetCalls} ` +
    `(${formatPctChange(bQueue.tabsGetCalls, hQueue.tabsGetCalls)}), capture-guard \`executeScript\` calls ${bQueue.executeScriptCalls} → ${hQueue.executeScriptCalls}, ` +
    `\`captureVisibleTab\` calls ${bQueue.captureVisibleTabCalls} → ${hQueue.captureVisibleTabCalls}, ` +
    `wall-clock P50 ${formatMs(bQueue.latency.p50)} → ${formatMs(hQueue.latency.p50)} ` +
    `(${formatDeltaMs(bQueue.latency.p50, hQueue.latency.p50)}, ${formatPctChange(bQueue.latency.p50, hQueue.latency.p50)}).`
  );
  lines.push(
    `- **Thumbnail removal batching (${hRemoval.burstSize}-tab close burst, ${hRemoval.storedCount} stored)**: ` +
    `\`storage.session.remove\` calls ${bRemoval.removeCalls} → ${hRemoval.removeCalls} ` +
    `(${formatPctChange(bRemoval.removeCalls, hRemoval.removeCalls)}), total keys removed ${bRemoval.removeKeys} → ${hRemoval.removeKeys}.`
  );
  lines.push(
    `- **Panel pre-open DOM scan (${hDom.nodeCount} synthetic nodes)**: pre-open \`querySelector\` scans ${bDom.selectorScans} → ${hDom.selectorScans}, ` +
    `nodes visited ${bDom.nodesVisited} → ${hDom.nodesVisited} (${formatPctChange(bDom.nodesVisited, hDom.nodesVisited)}), ` +
    `toggle P50 ${formatMs(bDom.latency.p50)} → ${formatMs(hDom.latency.p50)} ` +
    `(${formatDeltaMs(bDom.latency.p50, hDom.latency.p50)}, ${formatPctChange(bDom.latency.p50, hDom.latency.p50)}).`
  );
  lines.push(
    `- **Panel message frame targeting (${hFrame.simulatedFrames} frames)**: frame deliveries ${bFrame.frameDeliveries} → ${hFrame.frameDeliveries} ` +
    `(${formatPctChange(bFrame.frameDeliveries, hFrame.frameDeliveries)}) across ${bFrame.messagesSent} → ${hFrame.messagesSent} \`tabs.sendMessage\` calls; ` +
    `explicit \`frameId\` targeted messages ${bFrame.targetedMessages} → ${hFrame.targetedMessages}, broadcasts ${bFrame.broadcastMessages} → ${hFrame.broadcastMessages}.`
  );
  if (bFav.supported && hFav.supported) {
    lines.push(
      `- **Favicon post-mount IPC batching (${hFav.itemCount} updates)**: favicon update messages ${bFav.messagesSent} → ${hFav.messagesSent} ` +
      `(${formatPctChange(bFav.messagesSent, hFav.messagesSent)}) while delivering ${hFav.updatesDelivered} updates.`
    );
  }
  lines.push(
    `- **Thumbnail storage write amplification (50-thumbnail cache)**: ${formatBytes(thumb50B)} → ${formatBytes(thumb50H)} ` +
    `(${formatPctChange(thumb50B, thumb50H)}), keys written ${base.thumbnailWriteAmp['50'].keysWritten} → ${head.thumbnailWriteAmp['50'].keysWritten}.`
  );
  lines.push(
    `- **Fallback host discovery (50-tab window, restricted active tab)**: \`executeScript\` injections ${bDisc.executeScriptCalls} → ${hDisc.executeScriptCalls} ` +
    `(${formatPctChange(bDisc.executeScriptCalls, hDisc.executeScriptCalls)}), \`tabs.sendMessage\` calls ${bDisc.sendMessageCalls} → ${hDisc.sendMessageCalls}, ` +
    `wall-clock P50 ${formatMs(bDisc.latency.p50)} → ${formatMs(hDisc.latency.p50)} ` +
    `(${formatDeltaMs(bDisc.latency.p50, hDisc.latency.p50)}, ${formatPctChange(bDisc.latency.p50, hDisc.latency.p50)}).`
  );
  lines.push(
    `- **\`getRecentTabs()\` on 500 tabs**: Warm stack P50 ${formatMs(base.getRecentTabs.warmStack.p50)} → ${formatMs(head.getRecentTabs.warmStack.p50)} ` +
    `(${formatPctChange(base.getRecentTabs.warmStack.p50, head.getRecentTabs.warmStack.p50)}); ` +
    `cold stack P50 ${formatMs(base.getRecentTabs.coldStack.p50)} → ${formatMs(head.getRecentTabs.coldStack.p50)} ` +
    `(${formatPctChange(base.getRecentTabs.coldStack.p50, head.getRecentTabs.coldStack.p50)}).`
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
