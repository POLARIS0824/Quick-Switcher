'use strict';

const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawn, execFileSync } = require('node:child_process');
const { performance } = require('node:perf_hooks');
const { computeStats } = require('./benchmark-stats');

const HOST_ID = '_quickswitch_tab_switcher_host_2026_unique_';

function findChromeBinary(explicitPath) {
  const candidates = [];
  if (explicitPath) candidates.push(explicitPath);
  if (process.env.CHROME_PATH) candidates.push(process.env.CHROME_PATH);

  // Check Playwright cache first (often newer Chromium with full --load-extension support)
  const home = os.homedir();
  const pwRoots = [
    path.join(home, '.cache', 'ms-playwright'),
    '/opt/ms-playwright'
  ];
  for (const root of pwRoots) {
    try {
      if (!fs.existsSync(root)) continue;
      const entries = fs.readdirSync(root).filter((d) => d.startsWith('chromium-')).sort().reverse();
      for (const entry of entries) {
        candidates.push(path.join(root, entry, 'chrome-linux64', 'chrome'));
        candidates.push(path.join(root, entry, 'chrome-linux', 'chrome'));
        candidates.push(path.join(root, entry, 'chrome-mac', 'Chromium.app', 'Contents', 'MacOS', 'Chromium'));
      }
    } catch {
      // ignore
    }
  }

  candidates.push(
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
  );

  for (const bin of candidates) {
    if (bin && fs.existsSync(bin)) {
      return bin;
    }
  }
  return null;
}

function getChromeVersion(chromePath) {
  try {
    return execFileSync(chromePath, ['--version'], { encoding: 'utf8', timeout: 5000 }).trim();
  } catch {
    return chromePath;
  }
}

class CdpClient {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.nextId = 1;
    this.pending = new Map();
    this.ws = null;
  }

  connect() {
    return new Promise((resolve, reject) => {
      if (typeof WebSocket !== 'function') {
        reject(new Error('Global WebSocket is unavailable (requires Node.js 22+)'));
        return;
      }
      const ws = new WebSocket(this.wsUrl);
      this.ws = ws;
      ws.addEventListener('open', () => resolve());
      ws.addEventListener('error', (err) => reject(new Error(err.message || 'CDP WebSocket error')));
      ws.addEventListener('message', (event) => {
        try {
          const msg = JSON.parse(String(event.data));
          if (msg.id && this.pending.has(msg.id)) {
            const { resolve: res, reject: rej } = this.pending.get(msg.id);
            this.pending.delete(msg.id);
            if (msg.error) {
              rej(new Error(msg.error.message || JSON.stringify(msg.error)));
            } else {
              res(msg.result);
            }
          }
        } catch {
          // ignore malformed messages
        }
      });
      ws.addEventListener('close', () => {
        for (const { reject: rej } of this.pending.values()) {
          rej(new Error('CDP WebSocket closed'));
        }
        this.pending.clear();
      });
    });
  }

  send(method, params = {}, timeoutMs = 15000) {
    return new Promise((resolve, reject) => {
      const id = this.nextId++;
      const timer = setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error(`CDP method ${method} timed out after ${timeoutMs}ms`));
        }
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (val) => { clearTimeout(timer); resolve(val); },
        reject: (err) => { clearTimeout(timer); reject(err); }
      });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async evaluate(expression, awaitPromise = true) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise,
      returnByValue: true
    });
    if (res && res.exceptionDetails) {
      const text = res.exceptionDetails.exception
        ? (res.exceptionDetails.exception.description || res.exceptionDetails.exception.value)
        : res.exceptionDetails.text;
      throw new Error(`CDP eval error: ${text}`);
    }
    return res && res.result ? res.result.value : undefined;
  }

  close() {
    try {
      if (this.ws) this.ws.close();
    } catch {
      // ignore
    }
  }
}

function startLocalTestServer() {
  const pngBytes = Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
    0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
    0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41,
    0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
    0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00,
    0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
    0x42, 0x60, 0x82
  ]);

  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      if (req.url && req.url.startsWith('/favicon.ico')) {
        res.writeHead(200, {
          'Content-Type': 'image/png',
          'Cache-Control': 'no-store',
          Connection: 'close'
        });
        res.end(pngBytes);
        return;
      }
      const id = (req.url || '/').replace(/[^a-zA-Z0-9_-]/g, '') || 'home';
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        Connection: 'close'
      });
      res.end(
        `<!doctype html><html><head><title>Bench Page ${id}</title>` +
        `<link rel="icon" href="/favicon.ico?p=${id}"></head>` +
        `<body style="background:#fff;color:#111;font-family:sans-serif"><h1>Bench Page ${id}</h1></body></html>`
      );
    });
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        port: addr.port,
        baseUrl: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise((r) => {
          server.close(() => r());
          if (typeof server.closeAllConnections === 'function') {
            server.closeAllConnections();
          }
        })
      });
    });
  });
}

async function launchChromeWithExtension(chromePath, extDir) {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qs-bench-chrome-'));
  const args = [
    '--headless=new',
    '--no-sandbox',
    '--disable-gpu',
    '--disable-dev-shm-usage',
    '--no-first-run',
    '--no-default-browser-check',
    '--remote-debugging-port=0',
    `--user-data-dir=${userDataDir}`,
    `--disable-extensions-except=${extDir}`,
    `--load-extension=${extDir}`,
    'about:blank'
  ];

  const proc = spawn(chromePath, args, { stdio: ['ignore', 'pipe', 'pipe'] });

  const port = await new Promise((resolve, reject) => {
    let stderr = '';
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        reject(new Error(`Timed out waiting for Chrome DevTools port. stderr: ${stderr.slice(-400)}`));
      }
    }, 15000);

    proc.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
      const match = stderr.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//);
      if (match && !settled) {
        settled = true;
        clearTimeout(timer);
        resolve(Number(match[1]));
      }
    });

    proc.on('exit', (code) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        reject(new Error(`Chrome exited prematurely with code ${code}. stderr: ${stderr.slice(-400)}`));
      }
    });
  });

  const cleanup = () => {
    try { proc.kill('SIGKILL'); } catch { /* ignore */ }
    try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch { /* ignore */ }
  };

  return { proc, port, userDataDir, cleanup };
}

async function waitForTargets(port, predicate, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      const found = predicate(list);
      if (found) return found;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error('Timed out waiting for Chrome CDP target');
}

async function benchmarkExtensionInChrome(chromePath, extDir, serverBaseUrl, options = {}) {
  const tabCount = options.tabCount || 12;
  const coldIterations = options.coldIterations || 5;
  const warmIterations = options.warmIterations || 7;

  const chrome = await launchChromeWithExtension(chromePath, extDir);
  let swClient = null;

  try {
    const swTarget = await waitForTargets(
      chrome.port,
      (list) => list.find((t) => t.type === 'service_worker' && t.url && t.url.endsWith('/background/main.js'))
    );

    swClient = new CdpClient(swTarget.webSocketDebuggerUrl);
    await swClient.connect();

    // Open test tabs and wait for them to finish loading
    await swClient.evaluate(`(async () => {
      const urls = [];
      for (let i = 1; i <= ${tabCount}; i++) {
        urls.push(${JSON.stringify(serverBaseUrl)} + '/page/' + i);
      }
      const created = [];
      for (let i = 0; i < urls.length; i++) {
        const tab = await chrome.tabs.create({ url: urls[i], active: i === urls.length - 1 });
        created.push(tab);
      }
      // Wait for all tabs to reach complete status
      const deadline = Date.now() + 10000;
      while (Date.now() < deadline) {
        const all = await chrome.tabs.query({});
        const pending = all.filter(t => created.some(c => c.id === t.id) && t.status !== 'complete');
        if (pending.length === 0) break;
        await new Promise(r => setTimeout(r, 50));
      }
      // Close onboarding / about:blank tabs so only our test pages remain
      const allTabs = await chrome.tabs.query({});
      for (const t of allTabs) {
        if (!t.url || !t.url.startsWith(${JSON.stringify(serverBaseUrl)})) {
          try { await chrome.tabs.remove(t.id); } catch {}
        }
      }
      return created.map(t => ({ id: t.id, url: t.url }));
    })()`);

    // Allow initial MRU/tab-update events to settle
    await new Promise((r) => setTimeout(r, 400));

    // Helper: trigger switcher using each version's exact command path and wait until panel host mounts in active tab
    const triggerAndMeasureOnActiveTab = async (tabUrl) => {
      const pageTarget = await waitForTargets(
        chrome.port,
        (list) => list.find((t) => t.type === 'page' && t.url === tabUrl),
        5000
      );
      const pageClient = new CdpClient(pageTarget.webSocketDebuggerUrl);
      await pageClient.connect();
      try {
        // Arm a MutationObserver in the page before triggering command
        const waitPromise = pageClient.evaluate(`new Promise((resolve, reject) => {
          const id = ${JSON.stringify(HOST_ID)};
          if (document.getElementById(id)) {
            resolve(performance.now());
            return;
          }
          const timer = setTimeout(() => {
            obs.disconnect();
            reject(new Error('Panel host did not mount within 4000ms'));
          }, 4000);
          const obs = new MutationObserver(() => {
            if (document.getElementById(id)) {
              clearTimeout(timer);
              obs.disconnect();
              resolve(performance.now());
            }
          });
          obs.observe(document.documentElement, { childList: true });
        })`);

        const t0 = performance.now();
        await swClient.evaluate(`(() => {
          const commandObservedAt = Date.now();
          const source = 'commands-tab-switcher';
          const supportsPrefetch = typeof triggerTabSwitcherForTab === 'function' && triggerTabSwitcherForTab.length >= 4;
          const prefetched = supportsPrefetch ? {
            startupStateReady: ensureTabSwitcherStateLoaded().catch(() => {}),
            settingsReady: ensureSwitcherSettingsLoaded().catch(() => {}),
            shortcutReady: new Promise((resolve) => getConfiguredTabSwitcherShortcut(resolve)),
            tabQueryReady: queryAllTabs()
          } : undefined;
          chrome.tabs.query({ active: true, currentWindow: true }, (activeTabs) => {
            const tab = activeTabs && activeTabs[0] ? activeTabs[0] : null;
            if (tab) {
              triggerTabSwitcherForTab(tab, source, commandObservedAt, prefetched);
            }
          });
          return true;
        })()`, false);

        await waitPromise;
        const elapsed = performance.now() - t0;

        // Close panel cleanly via Escape
        await pageClient.evaluate(`(async () => {
          window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
          const id = ${JSON.stringify(HOST_ID)};
          const deadline = Date.now() + 800;
          while (Date.now() < deadline && document.getElementById(id)) {
            await new Promise(r => setTimeout(r, 20));
          }
          const leftover = document.getElementById(id);
          if (leftover) leftover.remove();
        })()`);

        await swClient.evaluate(`(() => {
          if (typeof sessionCoordinator !== 'undefined' && sessionCoordinator.clearHostForWindow) {
            chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
              if (tabs && tabs[0]) sessionCoordinator.clearHostForWindow(tabs[0].windowId);
            });
          }
        })()`, false);
        await new Promise((r) => setTimeout(r, 80));

        return elapsed;
      } finally {
        pageClient.close();
      }
    };

    // Cold samples: use a distinct un-injected tab per sample + clear favicon cache
    const coldSamples = [];
    for (let i = 0; i < coldIterations; i += 1) {
      const url = `${serverBaseUrl}/page/cold-${i + 1}`;
      await swClient.evaluate(`(async () => {
        if (typeof faviconDataUrlCache !== 'undefined') faviconDataUrlCache.clear();
        if (typeof faviconFetchInFlight !== 'undefined') faviconFetchInFlight.clear();
        const tab = await chrome.tabs.create({ url: ${JSON.stringify(url)}, active: true });
        const deadline = Date.now() + 5000;
        while (Date.now() < deadline) {
          const cur = await chrome.tabs.get(tab.id);
          if (cur && cur.status === 'complete') break;
          await new Promise(r => setTimeout(r, 30));
        }
        return tab.id;
      })()`);
      await new Promise((r) => setTimeout(r, 100));
      const ms = await triggerAndMeasureOnActiveTab(url);
      coldSamples.push(ms);
    }

    // Warm samples: reuse the last active tab (already has panel injected & favicons cached)
    const warmUrl = `${serverBaseUrl}/page/cold-${coldIterations}`;
    const warmSamples = [];
    for (let i = 0; i < warmIterations; i += 1) {
      const ms = await triggerAndMeasureOnActiveTab(warmUrl);
      warmSamples.push(ms);
    }

    return {
      tabCount: tabCount + coldIterations,
      cold: computeStats(coldSamples),
      warm: computeStats(warmSamples)
    };
  } finally {
    if (swClient) swClient.close();
    chrome.cleanup();
  }
}

async function runBrowserComparison(baseDir, headDir, options = {}) {
  const chromePath = findChromeBinary(options.chromePath);
  if (!chromePath) {
    return {
      ran: false,
      skippedReason: 'No Chrome/Chromium binary found (set CHROME_PATH or pass --chrome <path>)'
    };
  }
  if (typeof WebSocket !== 'function') {
    return {
      ran: false,
      skippedReason: 'Node.js global WebSocket unavailable (requires Node.js 22+)'
    };
  }

  const chromeVersion = getChromeVersion(chromePath);
  const server = await startLocalTestServer();
  try {
    const base = await benchmarkExtensionInChrome(chromePath, baseDir, server.baseUrl, options);
    const head = await benchmarkExtensionInChrome(chromePath, headDir, server.baseUrl, options);
    return {
      ran: true,
      chromePath,
      chromeVersion,
      tabCount: base.tabCount,
      base,
      head
    };
  } finally {
    await server.close();
  }
}

module.exports = {
  findChromeBinary,
  runBrowserComparison,
  benchmarkExtensionInChrome
};
