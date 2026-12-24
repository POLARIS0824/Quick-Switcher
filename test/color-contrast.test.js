'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const TOKENS_CSS = fs.readFileSync(path.join(ROOT, 'pages/theme-tokens.css'), 'utf8');
const FOCUS_CSS = fs.readFileSync(path.join(ROOT, 'pages/focus.css'), 'utf8');
const POPUP_HTML = fs.readFileSync(path.join(ROOT, 'pages/popup.html'), 'utf8');

function extractCustomProperties(cssText) {
  const cleaned = cssText.replace(/\/\*[\s\S]*?\*\//g, '');
  const darkMatch = cleaned.match(/@media\s*\(\s*prefers-color-scheme\s*:\s*dark\s*\)\s*\{([\s\S]*)\}\s*$/);
  const darkSection = darkMatch ? darkMatch[1] : '';
  const lightSection = darkMatch ? cleaned.slice(0, darkMatch.index) : cleaned;

  function parseBlock(section) {
    const vars = {};
    const regex = /(--[a-z0-9-]+)\s*:\s*([^;]+);/gi;
    let match;
    while ((match = regex.exec(section)) !== null) {
      vars[match[1].trim()] = match[2].trim();
    }
    return vars;
  }

  const light = parseBlock(lightSection);
  const dark = Object.assign({}, light, parseBlock(darkSection));
  return { light, dark };
}

function parseColor(value) {
  const hexMatch = value.match(/^#([0-9a-f]{6})$/i);
  if (hexMatch) {
    const hex = hexMatch[1];
    return {
      r: parseInt(hex.slice(0, 2), 16),
      g: parseInt(hex.slice(2, 4), 16),
      b: parseInt(hex.slice(4, 6), 16),
      a: 1
    };
  }
  const rgbaMatch = value.match(/^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/i);
  if (rgbaMatch) {
    return {
      r: Number(rgbaMatch[1]),
      g: Number(rgbaMatch[2]),
      b: Number(rgbaMatch[3]),
      a: rgbaMatch[4] === undefined ? 1 : Number(rgbaMatch[4])
    };
  }
  throw new Error(`Unsupported color format: ${value}`);
}

function compositeOver(foreground, background) {
  const fg = typeof foreground === 'string' ? parseColor(foreground) : foreground;
  const bg = typeof background === 'string' ? parseColor(background) : background;
  const alpha = fg.a;
  return {
    r: fg.r * alpha + bg.r * (1 - alpha),
    g: fg.g * alpha + bg.g * (1 - alpha),
    b: fg.b * alpha + bg.b * (1 - alpha),
    a: 1
  };
}

function relativeLuminance(color) {
  const c = typeof color === 'string' ? parseColor(color) : color;
  const channels = [c.r, c.g, c.b].map((channel) => {
    const srgb = channel / 255;
    return srgb <= 0.03928 ? srgb / 12.92 : Math.pow((srgb + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
}

function contrastRatio(fgColor, bgColor) {
  const l1 = relativeLuminance(fgColor);
  const l2 = relativeLuminance(bgColor);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

const themeTokens = extractCustomProperties(TOKENS_CSS);
const focusTokens = extractCustomProperties(FOCUS_CSS);

function resolveBackground(tokens, bgSpec) {
  if (Array.isArray(bgSpec)) {
    return bgSpec.reduce((acc, tokenName) => {
      const val = tokens[tokenName];
      assert.ok(val, `Missing background token ${tokenName}`);
      return acc ? compositeOver(val, acc) : parseColor(val);
    }, null);
  }
  const val = tokens[bgSpec];
  assert.ok(val, `Missing background token ${bgSpec}`);
  return parseColor(val);
}

const TEXT_CONTRAST_PAIRS = [
  // Popup light & dark text pairs
  { name: 'popup primary text on popup bg', fg: '--color-text-primary', bg: '--color-bg-popup' },
  { name: 'popup muted subtitle/footer on popup bg', fg: '--color-text-muted', bg: '--color-bg-popup' },
  { name: 'popup muted section-title / logs-count-badge on section card', fg: '--color-text-muted', bg: '--color-surface-section' },
  { name: 'popup secondary setting label on section card', fg: '--color-text-secondary', bg: '--color-surface-section' },
  { name: 'popup unselected segmented-btn on segmented-control', fg: '--color-text-muted', bg: '--color-surface-control' },
  { name: 'popup selected segmented-btn on selected pill', fg: '--color-text-primary', bg: '--color-surface-selected' },
  { name: 'popup selected option description on tinted section', fg: '--color-text-muted', bg: ['--color-surface-section', '--color-accent-tint-subtle'] },
  { name: 'popup guide-btn text on accent tint over popup bg', fg: '--color-accent-text', bg: ['--color-bg-popup', '--color-accent-tint'] },
  { name: 'popup guide-btn text on accent tint hover over popup bg', fg: '--color-accent-text', bg: ['--color-bg-popup', '--color-accent-tint-hover'] },
  { name: 'popup status / footer link on popup bg', fg: '--color-accent-text', bg: '--color-bg-popup' },
  { name: 'popup log-btn on input surface', fg: '--color-text-secondary', bg: '--color-surface-input' },
  { name: 'popup log-btn-secondary on input surface', fg: '--color-text-muted', bg: '--color-surface-input' },
  { name: 'popup log-btn hover on accent tint over section', fg: '--color-accent-text', bg: ['--color-surface-section', '--color-accent-tint'] },

  // Onboarding light & dark text pairs
  { name: 'onboarding primary text on page bg', fg: '--color-text-primary', bg: '--color-bg-page' },
  { name: 'onboarding muted subtitle/footer on page bg', fg: '--color-text-muted', bg: '--color-bg-page' },
  { name: 'onboarding primary text on card bg', fg: '--color-text-primary', bg: '--color-surface-card' },
  { name: 'onboarding muted text on card bg', fg: '--color-text-muted', bg: '--color-surface-card' },
  { name: 'onboarding version-badge on accent glow over page bg', fg: '--color-accent-text', bg: ['--color-bg-page', '--color-accent-glow'] },
  { name: 'onboarding custom-desc on accent glow over card bg', fg: '--color-text-muted', bg: ['--color-surface-card', '--color-accent-glow'] },
  { name: 'onboarding custom-title on accent glow over card bg', fg: '--color-text-primary', bg: ['--color-surface-card', '--color-accent-glow'] },
  { name: 'onboarding lang-btn.active & action-btn on primary bg', fg: '--color-on-primary', bg: '--color-primary-bg' },
  { name: 'onboarding action-btn hover on primary hover bg', fg: '--color-on-primary', bg: '--color-primary-bg-hover' },
  { name: 'onboarding action-btn-secondary hover on page bg', fg: '--color-accent-text', bg: '--color-bg-page' },
  { name: 'onboarding footer link on page bg', fg: '--color-accent-text', bg: '--color-bg-page' }
];

for (const mode of ['light', 'dark']) {
  test(`WCAG 2.2 SC 1.4.3 (${mode} mode): all semantic text/background token pairs meet >= 4.5:1`, () => {
    const tokens = themeTokens[mode];
    for (const pair of TEXT_CONTRAST_PAIRS) {
      const fgVal = tokens[pair.fg];
      assert.ok(fgVal, `Missing foreground token ${pair.fg} in ${mode} mode`);
      const bg = resolveBackground(tokens, pair.bg);
      const fg = compositeOver(fgVal, bg);
      const ratio = contrastRatio(fg, bg);
      assert.ok(
        ratio >= 4.5,
        `${mode} mode "${pair.name}" (${pair.fg}=${fgVal}) failed 4.5:1: got ${ratio.toFixed(2)}:1`
      );
    }
  });
}

test('WCAG 2.2 SC 1.4.11: focus ring tokens meet >= 3.0:1 contrast in light and dark modes', () => {
  for (const mode of ['light', 'dark']) {
    const tokens = themeTokens[mode];
    const focus = focusTokens[mode];
    const outer = parseColor(focus['--focus-ring-outer']);
    const inner = parseColor(focus['--focus-ring-inner']);

    for (const surfaceToken of ['--color-bg-popup', '--color-bg-page', '--color-surface-card', '--color-surface-section', '--color-surface-control']) {
      const surface = parseColor(tokens[surfaceToken]);
      const outerRatio = contrastRatio(outer, surface);
      assert.ok(
        outerRatio >= 3.0,
        `${mode} mode --focus-ring-outer vs ${surfaceToken} must be >= 3.0:1, got ${outerRatio.toFixed(2)}:1`
      );
    }

    const innerVsOuter = contrastRatio(inner, outer);
    assert.ok(
      innerVsOuter >= 3.0,
      `${mode} mode --focus-ring-inner vs --focus-ring-outer must be >= 3.0:1, got ${innerVsOuter.toFixed(2)}:1`
    );

    const innerVsPrimary = contrastRatio(inner, parseColor(tokens['--color-primary-bg']));
    assert.ok(
      innerVsPrimary >= 3.0,
      `${mode} mode --focus-ring-inner vs --color-primary-bg must be >= 3.0:1, got ${innerVsPrimary.toFixed(2)}:1`
    );
  }
});

test('popup #logs-count-badge does not use inline opacity to fade muted text', () => {
  const badgeMatch = POPUP_HTML.match(/<[^>]*id="logs-count-badge"[^>]*>/);
  assert.ok(badgeMatch, '#logs-count-badge element must exist in pages/popup.html');
  assert.doesNotMatch(badgeMatch[0], /opacity\s*:/i, '#logs-count-badge must not set inline opacity');
});
