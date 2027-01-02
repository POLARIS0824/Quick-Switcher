#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { buildComparisonMarkdown } = require('./benchmark-stats');
const { runBrowserComparison } = require('./benchmark-browser');

const REPO_ROOT = path.resolve(__dirname, '..');
const WORKER_PATH = path.join(__dirname, 'benchmark-worker.js');

function parseArgs(argv) {
  const args = {
    base: '886fe13',
    head: 'HEAD',
    json: false,
    browser: false,
    chromePath: null,
    iterations: null,
    help: false
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--base' && argv[i + 1]) {
      args.base = argv[++i];
    } else if (arg === '--head' && argv[i + 1]) {
      args.head = argv[++i];
    } else if (arg === '--json') {
      args.json = true;
    } else if (arg === '--browser') {
      args.browser = true;
    } else if (arg === '--no-browser') {
      args.browser = false;
    } else if (arg === '--chrome' && argv[i + 1]) {
      args.chromePath = argv[++i];
      args.browser = true;
    } else if (arg === '--iterations' && argv[i + 1]) {
      const n = Number.parseInt(argv[++i], 10);
      if (Number.isFinite(n) && n > 0) {
        args.iterations = n;
      }
    } else if (arg === '--help' || arg === '-h') {
      args.help = true;
    }
  }

  return args;
}

function printHelp() {
  console.log([
    'Usage: node scripts/benchmark.js [options]',
    '',
    'Options:',
    '  --base <ref>         Baseline git ref (default: 886fe13)',
    '  --head <ref>         Target git ref (default: HEAD)',
    '  --json               Output structured JSON instead of Markdown',
    '  --iterations <n>     Override sample count per scenario',
    '  --browser            Also run real Chromium unpacked-extension benchmark',
    '  --chrome <path>      Explicit Chrome/Chromium binary path (implies --browser)',
    '  -h, --help           Show this help message'
  ].join('\n'));
}

function git(args, cwd = REPO_ROOT) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe']
  }).trim();
}

function resolveShortSha(ref) {
  return git(['rev-parse', '--short', ref]);
}

function createTempWorktree(ref, label) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `qs-bench-${label}-`));
  git(['worktree', 'add', '--detach', dir, ref]);
  return dir;
}

function removeTempWorktree(dir) {
  if (!dir) return;
  try {
    git(['worktree', 'remove', '--force', dir]);
  } catch {
    // fallback if worktree was already pruned
  }
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    // ignore
  }
}

function runWorkerInSubprocess(targetDir, workerOptions) {
  const output = execFileSync(
    process.execPath,
    [WORKER_PATH, targetDir, JSON.stringify(workerOptions)],
    {
      encoding: 'utf8',
      maxBuffer: 16 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe']
    }
  );
  return JSON.parse(output);
}

async function runBenchmarkSuite(args) {
  const baseShortSha = resolveShortSha(args.base);
  const headShortSha = resolveShortSha(args.head);

  const workerOptions = {};
  if (args.iterations) {
    workerOptions.realisticIterations = args.iterations;
    workerOptions.zeroIterations = args.iterations;
    workerOptions.discoveryIterations = args.iterations;
    workerOptions.recentTabsIterations = Math.max(args.iterations * 10, 20);
    workerOptions.switchToTabIterations = args.iterations;
    workerOptions.thumbnailQueueIterations = args.iterations;
    workerOptions.thumbnailRemovalIterations = Math.min(args.iterations, 3);
    workerOptions.domScanIterations = args.iterations;
    workerOptions.frameTargetingIterations = Math.min(args.iterations, 3);
    workerOptions.faviconBatchIterations = Math.min(args.iterations, 3);
  }

  let baseDir = null;
  let headDir = null;

  const cleanup = () => {
    removeTempWorktree(baseDir);
    removeTempWorktree(headDir);
    baseDir = null;
    headDir = null;
  };

  const onSignal = (sig) => {
    cleanup();
    process.exit(sig === 'SIGINT' ? 130 : 143);
  };
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);

  try {
    baseDir = createTempWorktree(args.base, 'base');
    headDir = createTempWorktree(args.head, 'head');

    const base = runWorkerInSubprocess(baseDir, workerOptions);
    const head = runWorkerInSubprocess(headDir, workerOptions);

    let browser = null;
    if (args.browser) {
      browser = await runBrowserComparison(baseDir, headDir, {
        chromePath: args.chromePath,
        coldIterations: args.iterations ? Math.min(args.iterations, 5) : 5,
        warmIterations: args.iterations ? Math.min(args.iterations, 7) : 7
      });
    }

    const report = {
      meta: {
        baseRef: args.base,
        baseShortSha,
        baseVersion: base.version,
        headRef: args.head,
        headShortSha,
        headVersion: head.version,
        nodeVersion: process.version,
        platform: process.platform,
        arch: process.arch,
        timestamp: new Date().toISOString()
      },
      base,
      head,
      browser
    };

    return report;
  } finally {
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
    cleanup();
  }
}

if (require.main === module) {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    printHelp();
    process.exit(0);
  }
  runBenchmarkSuite(args)
    .then((report) => {
      if (args.json) {
        process.stdout.write(JSON.stringify(report, null, 2) + '\n');
      } else {
        process.stdout.write(buildComparisonMarkdown(report) + '\n');
      }
    })
    .catch((err) => {
      console.error('Benchmark failed:', err && err.stack ? err.stack : String(err));
      process.exit(1);
    });
}

module.exports = {
  parseArgs,
  runBenchmarkSuite
};
