'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const TOKENS_CSS = fs.readFileSync(path.join(ROOT, 'pages/theme-tokens.css'), 'utf8');
const FOCUS_CSS = fs.readFileSync(path.join(ROOT, 'pages/focus.css'), 'utf8');
const POPUP_HTML = fs.readFileSync(path.join(ROOT, 'pages/popup.html'), 'utf8');
const ONBOARDING_CSS = fs.readFileSync(path.join(ROOT, 'pages/onboarding.css'), 'utf8');
const PANEL_JS = fs.readFileSync(path.join(ROOT, 'content/panel.js'), 'utf8');
const { PANEL_ACCENT_RGB_CHOICES } = require(path.join(ROOT, 'shared/settings.js'));

function extractMediaBlock(cssText, mediaQueryRegex) {
  const match = cssText.match(mediaQueryRegex);
  if (!match) return null;
  const openBraceIndex = match.index + match[0].length - 1;
  let depth = 0;
  for (let i = openBraceIndex; i < cssText.length; i += 1) {
    if (cssText[i] === '{') depth += 1;
    else if (cssText[i] === '}') {
      depth -= 1;
      if (depth === 0) {
        return {
          start: match.index,
          end: i + 1,
          body: cssText.slice(openBraceIndex + 1, i)
        };
      }
    }
  }
  return null;
}

function extractCustomProperties(cssText) {
  const cleaned = cssText.replace(/\/\*[\s\S]*?\*\//g, '');
  const darkBlock = extractMediaBlock(cleaned, /@media\s*\(\s*prefers-color-scheme\s*:\s*dark\s*\)\s*\{/);
  const forcedColorsBlock = extractMediaBlock(cleaned, /@media\s*\(\s*forced-colors\s*:\s*active\s*\)\s*\{/);

  const excludedRanges = [darkBlock, forcedColorsBlock]
    .filter(Boolean)
    .sort((a, b) => a.start - b.start);
  let lightSection = '';
  let cursor = 0;
  for (const range of excludedRanges) {
    lightSection += cleaned.slice(cursor, range.start);
    cursor = range.end;
  }
  lightSection += cleaned.slice(cursor);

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
  const dark = Object.assign({}, light, parseBlock(darkBlock ? darkBlock.body : ''));
  const forcedColors = parseBlock(forcedColorsBlock ? forcedColorsBlock.body : '');
  return { light, dark, forcedColors };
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

    for (const surfaceSpec of [
      '--color-bg-popup',
      '--color-bg-page',
      '--color-surface-card',
      '--color-surface-section',
      '--color-surface-control',
      ['--color-surface-card', '--color-accent-glow']
    ]) {
      const surface = resolveBackground(tokens, surfaceSpec);
      const surfaceLabel = Array.isArray(surfaceSpec) ? surfaceSpec.join(' + ') : surfaceSpec;
      const outerRatio = contrastRatio(outer, surface);
      assert.ok(
        outerRatio >= 3.0,
        `${mode} mode --focus-ring-outer vs ${surfaceLabel} must be >= 3.0:1, got ${outerRatio.toFixed(2)}:1`
      );
    }

    const innerVsOuter = contrastRatio(inner, outer);
    assert.ok(
      innerVsOuter >= 3.0,
      `${mode} mode --focus-ring-inner vs --focus-ring-outer must be >= 3.0:1, got ${innerVsOuter.toFixed(2)}:1`
    );

    for (const primaryToken of ['--color-primary-bg', '--color-primary-bg-hover']) {
      const innerVsPrimary = contrastRatio(inner, parseColor(tokens[primaryToken]));
      assert.ok(
        innerVsPrimary >= 3.0,
        `${mode} mode --focus-ring-inner vs ${primaryToken} must be >= 3.0:1, got ${innerVsPrimary.toFixed(2)}:1`
      );
    }
  }
});

test('popup #logs-count-badge does not use inline opacity to fade muted text', () => {
  const badgeMatch = POPUP_HTML.match(/<[^>]*id="logs-count-badge"[^>]*>/);
  assert.ok(badgeMatch, '#logs-count-badge element must exist in pages/popup.html');
  assert.doesNotMatch(badgeMatch[0], /opacity\s*:/i, '#logs-count-badge must not set inline opacity');
});

function mixSrgb(colorA, weightA, colorB) {
  const a = typeof colorA === 'string' ? parseColor(colorA) : colorA;
  const b = typeof colorB === 'string' ? parseColor(colorB) : colorB;
  const wA = weightA;
  const wB = 1 - wA;
  const alpha = a.a * wA + b.a * wB;
  if (alpha === 0) {
    return { r: 0, g: 0, b: 0, a: 0 };
  }
  return {
    r: (a.r * a.a * wA + b.r * b.a * wB) / alpha,
    g: (a.g * a.a * wA + b.g * b.a * wB) / alpha,
    b: (a.b * a.a * wA + b.b * b.a * wB) / alpha,
    a: alpha
  };
}

const NON_TEXT_CONTRAST_PAIRS = [
  // Interactive control borders
  { name: 'popup guide-btn border on popup bg', fg: '--color-accent-border', bg: '--color-bg-popup' },
  { name: 'popup guide-btn border on tinted button bg', fg: '--color-accent-border', bg: ['--color-bg-popup', '--color-accent-tint'] },
  { name: 'popup option border on section card', fg: '--color-control-border', bg: '--color-surface-section' },
  { name: 'popup option border on option card bg', fg: '--color-control-border', bg: '--color-surface-card' },
  { name: 'popup compact-select & log-btn border on section card', fg: '--color-control-border', bg: '--color-surface-section' },
  { name: 'popup compact-select & log-btn border on input surface', fg: '--color-control-border', bg: '--color-surface-input' },

  // Selected segmented pill boundary
  { name: 'popup selected segmented-btn border on segmented-control track', fg: '--color-selected-border', bg: '--color-surface-control' },
  { name: 'popup selected segmented-btn border on selected pill surface', fg: '--color-selected-border', bg: '--color-surface-selected' },

  // Switch track & thumb
  { name: 'popup unchecked switch track on section card', fg: '--color-switch-track', bg: '--color-surface-section' },
  { name: 'popup checked switch track on section card', fg: '--color-switch-track-checked', bg: '--color-surface-section' },
  { name: 'popup switch thumb on unchecked switch track', fg: '--color-switch-thumb', bg: '--color-switch-track' },
  { name: 'popup switch thumb on checked switch track', fg: '--color-switch-thumb', bg: '--color-switch-track-checked' },

  // Onboarding primary buttons
  { name: 'onboarding action-btn rest on accent glow over card bg', fg: '--color-primary-bg', bg: ['--color-surface-card', '--color-accent-glow'] },
  { name: 'onboarding action-btn hover on accent glow over card bg', fg: '--color-primary-bg-hover', bg: ['--color-surface-card', '--color-accent-glow'] },
  { name: 'onboarding lang-btn.active on card bg', fg: '--color-primary-bg', bg: '--color-surface-card' }
];

const ACCENT_SWATCH_TOKENS = [
  '--accent-blue',
  '--accent-violet',
  '--accent-teal',
  '--accent-orange',
  '--accent-pink'
];

for (const mode of ['light', 'dark']) {
  test(`WCAG 2.2 SC 1.4.11 (${mode} mode): popup and onboarding non-text control, button, pill, and switch tokens meet >= 3.0:1`, () => {
    const tokens = themeTokens[mode];
    for (const pair of NON_TEXT_CONTRAST_PAIRS) {
      const fgVal = tokens[pair.fg];
      assert.ok(fgVal, `Missing non-text foreground token ${pair.fg} in ${mode} mode`);
      const bg = resolveBackground(tokens, pair.bg);
      const fg = compositeOver(fgVal, bg);
      const ratio = contrastRatio(fg, bg);
      assert.ok(
        ratio >= 3.0,
        `${mode} mode "${pair.name}" (${pair.fg}=${fgVal}) failed 3.0:1: got ${ratio.toFixed(2)}:1`
      );
    }

    // Selected option border uses --color-primary-bg in light mode and --color-accent-text in dark mode
    const selectedOptionBorderToken = mode === 'dark' ? '--color-accent-text' : '--color-primary-bg';
    const selectedOptionBorder = parseColor(tokens[selectedOptionBorderToken]);
    const sectionBg = parseColor(tokens['--color-surface-section']);
    const selectedOptionRatio = contrastRatio(selectedOptionBorder, sectionBg);
    assert.ok(
      selectedOptionRatio >= 3.0,
      `${mode} mode selected .option border (${selectedOptionBorderToken}) vs --color-surface-section failed 3.0:1: got ${selectedOptionRatio.toFixed(2)}:1`
    );
  });

  test(`WCAG 2.2 SC 1.4.11 (${mode} mode): all five accent swatches and checkmarks meet >= 3.0:1`, () => {
    const tokens = themeTokens[mode];
    const sectionBg = parseColor(tokens['--color-surface-section']);
    const ringGap = parseColor(tokens['--color-swatch-ring-gap']);
    const checkmarkColor = parseColor('#ffffff');

    for (const swatchToken of ACCENT_SWATCH_TOKENS) {
      const swatchVal = tokens[swatchToken];
      assert.ok(swatchVal, `Missing swatch token ${swatchToken} in ${mode} mode`);
      const swatch = parseColor(swatchVal);

      const vsSection = contrastRatio(swatch, sectionBg);
      assert.ok(
        vsSection >= 3.0,
        `${mode} mode swatch ${swatchToken}=${swatchVal} vs --color-surface-section failed 3.0:1: got ${vsSection.toFixed(2)}:1`
      );

      const vsCheckmark = contrastRatio(checkmarkColor, swatch);
      assert.ok(
        vsCheckmark >= 3.0,
        `${mode} mode white checkmark on ${swatchToken}=${swatchVal} failed 3.0:1: got ${vsCheckmark.toFixed(2)}:1`
      );

      const vsRingGap = contrastRatio(swatch, ringGap);
      assert.ok(
        vsRingGap >= 3.0,
        `${mode} mode selected ring ${swatchToken}=${swatchVal} vs --color-swatch-ring-gap failed 3.0:1: got ${vsRingGap.toFixed(2)}:1`
      );
    }
  });
}

test('popup.html wires shared non-text contrast tokens to interactive controls', () => {
  assert.match(POPUP_HTML, /\.guide-btn\s*\{[^}]*border:\s*1px solid var\(--color-accent-border\);/);
  assert.match(POPUP_HTML, /\.slider:before\s*\{[^}]*background-color:\s*var\(--color-switch-thumb\);/);
  assert.match(POPUP_HTML, /\.segmented-btn\[data-selected="true"\]\s*\{[^}]*border-color:\s*var\(--color-selected-border\);/);
  assert.match(POPUP_HTML, /\.option\s*\{[^}]*border:\s*1px solid var\(--color-control-border\);/);
  assert.match(POPUP_HTML, /select\.compact-select\s*\{[^}]*border:\s*1px solid var\(--color-control-border\);/);
  assert.match(POPUP_HTML, /\.log-btn\s*\{[^}]*border:\s*1px solid var\(--color-control-border\);/);
  assert.doesNotMatch(POPUP_HTML, /:root\s*\{[^}]*--accent-blue\s*:/, 'popup.html should reuse swatch tokens from theme-tokens.css');
});

test('WCAG 2.2 SC 1.4.11: content/panel.js active card borders meet >= 3.0:1 for all five accents in light and dark modes', () => {
  const lightBlockMatch = PANEL_JS.match(/#\$\{PANEL_ID\}\s*\{([\s\S]*?)\n\s*\}/);
  const darkBlockMatch = PANEL_JS.match(/#\$\{PANEL_ID\}\[data-theme="dark"\]\s*\{([\s\S]*?)\n\s*\}/);
  assert.ok(lightBlockMatch, 'Could not locate light panel token block in content/panel.js');
  assert.ok(darkBlockMatch, 'Could not locate dark panel token block in content/panel.js');

  function parsePanelToken(block, name) {
    const match = block.match(new RegExp(`${name}\\s*:\\s*([^;]+);`));
    assert.ok(match, `Missing ${name} in content/panel.js`);
    return match[1].trim();
  }

  const defaultAccentHex = parsePanelToken(lightBlockMatch[1], '--x-tab-switcher-accent');
  const lightMixPct = parseFloat(parsePanelToken(lightBlockMatch[1], '--x-tab-switcher-active-border-mix')) / 100;
  const lightMixBase = parseColor(parsePanelToken(lightBlockMatch[1], '--x-tab-switcher-active-border-base'));
  const darkMixPct = parseFloat(parsePanelToken(darkBlockMatch[1], '--x-tab-switcher-active-border-mix')) / 100;
  const darkMixBase = parseColor(parsePanelToken(darkBlockMatch[1], '--x-tab-switcher-active-border-base'));

  // Verify active card rule consumes the calibrated tokens and no low-mix override remains
  assert.match(
    PANEL_JS,
    /\.x-tab-switcher-card\[data-active="true"\]\s*\{[^}]*border-color:\s*color-mix\(in srgb,\s*var\(--x-tab-switcher-card-accent,\s*var\(--x-tab-switcher-accent\)\)\s*var\(--x-tab-switcher-active-border-mix\),\s*var\(--x-tab-switcher-active-border-base\)\);/
  );
  assert.doesNotMatch(
    PANEL_JS,
    /#\$\{PANEL_ID\}\[data-theme="dark"\]\s*\.x-tab-switcher-card\[data-active="true"\]\s*\{[^}]*border-color:/,
    'Dark active card rule should inherit the calibrated border tokens instead of a low-opacity override'
  );

  function extractPanelGradientStops(block, label) {
    const backgroundMatch = block.match(/background\s*:\s*([\s\S]*?);/);
    assert.ok(backgroundMatch, `Could not locate ${label} background declaration in content/panel.js`);

    const radialMatch = backgroundMatch[1].match(/radial-gradient\(([\s\S]*?)\)\s*,/);
    const linearMatch = backgroundMatch[1].match(/linear-gradient\(([\s\S]*?)\)\s*$/);
    assert.ok(radialMatch, `Could not parse radial-gradient layer from ${label} background`);
    assert.ok(linearMatch, `Could not parse linear-gradient layer from ${label} background`);

    function parseStops(gradientArgs, layerLabel) {
      const stops = gradientArgs.match(/rgba?\([^)]+\)/gi) || [];
      assert.ok(stops.length > 0, `No color stops found in ${layerLabel}`);
      return stops.map((raw) => ({ raw, color: parseColor(raw) }));
    }

    return {
      radialStops: parseStops(radialMatch[1], `${label} radial-gradient`),
      linearStops: parseStops(linearMatch[1], `${label} linear-gradient`)
    };
  }

  function extractActiveCardFillStops(ruleRegex, label) {
    const ruleMatch = PANEL_JS.match(ruleRegex);
    assert.ok(ruleMatch, `Could not locate ${label} rule in content/panel.js`);
    const bgMatch = ruleMatch[1].match(/background\s*:\s*([\s\S]*?);/);
    assert.ok(bgMatch, `Could not locate background declaration in ${label} rule`);

    const stopRegex = /color-mix\(\s*in srgb\s*,\s*var\(--x-tab-switcher-card-accent,\s*var\(--x-tab-switcher-accent\)\)\s*([\d.]+)%\s*,\s*(rgba?\([^)]+\))\s*\)/gi;
    const stops = [];
    let match;
    while ((match = stopRegex.exec(bgMatch[1])) !== null) {
      stops.push({
        weight: parseFloat(match[1]) / 100,
        raw: match[2],
        base: parseColor(match[2])
      });
    }
    assert.ok(stops.length > 0, `No color-mix stops found in ${label} background`);
    return stops;
  }

  const lightGradients = extractPanelGradientStops(lightBlockMatch[1], 'light panel');
  const darkGradients = extractPanelGradientStops(darkBlockMatch[1], 'dark panel');
  const lightActiveCardStops = extractActiveCardFillStops(
    /(?:^|\n)\s*\.x-tab-switcher-card\[data-active="true"\]\s*\{([^}]*)\}/,
    'light active card'
  );
  const darkActiveCardStops = extractActiveCardFillStops(
    /(?:^|\n)\s*#\$\{PANEL_ID\}\[data-theme="dark"\]\s+\.x-tab-switcher-card\[data-active="true"\]\s*\{([^}]*)\}/,
    'dark active card'
  );

  const lightPanelSurface = parseColor('#f1f5f9');
  const lightWhite = parseColor('#ffffff');
  const darkPanelSurface = parseColor('#1e293b');
  const darkPanelLow = parseColor('#080d18');
  const pageBackdrops = ['#000000', '#0f172a', '#808080', '#ffffff'];

  for (const [accentName, rgb] of Object.entries(PANEL_ACCENT_RGB_CHOICES)) {
    const accentColor = rgb
      ? { r: rgb[0], g: rgb[1], b: rgb[2], a: 1 }
      : parseColor(defaultAccentHex);

    const lightBorder = mixSrgb(accentColor, lightMixPct, lightMixBase);
    const lightActiveCardBg = mixSrgb(accentColor, 0.16, lightWhite);
    const lightVsPanel = contrastRatio(lightBorder, lightPanelSurface);
    const lightVsCard = contrastRatio(lightBorder, lightActiveCardBg);
    assert.ok(
      lightVsPanel >= 3.0,
      `panel light active border (${accentName}) vs light panel surface failed 3.0:1: got ${lightVsPanel.toFixed(2)}:1`
    );
    assert.ok(
      lightVsCard >= 3.0,
      `panel light active border (${accentName}) vs active card bg failed 3.0:1: got ${lightVsCard.toFixed(2)}:1`
    );

    const darkBorder = mixSrgb(accentColor, darkMixPct, darkMixBase);
    const darkActiveCardBg = mixSrgb(accentColor, 0.18, darkPanelSurface);
    const darkVsPanel = contrastRatio(darkBorder, darkPanelSurface);
    const darkVsLow = contrastRatio(darkBorder, darkPanelLow);
    const darkVsCard = contrastRatio(darkBorder, darkActiveCardBg);
    assert.ok(
      darkVsPanel >= 3.0,
      `panel dark active border (${accentName}) vs dark panel surface failed 3.0:1: got ${darkVsPanel.toFixed(2)}:1`
    );
    assert.ok(
      darkVsLow >= 3.0,
      `panel dark active border (${accentName}) vs dark panel lower surface failed 3.0:1: got ${darkVsLow.toFixed(2)}:1`
    );
    assert.ok(
      darkVsCard >= 3.0,
      `panel dark active border (${accentName}) vs dark active card bg failed 3.0:1: got ${darkVsCard.toFixed(2)}:1`
    );

    for (const backdrop of pageBackdrops) {
      for (const linearStop of lightGradients.linearStops) {
        const afterLinear = compositeOver(linearStop.color, backdrop);
        for (const radialStop of lightGradients.radialStops) {
          const panelSurface = compositeOver(radialStop.color, afterLinear);
          const panelRatio = contrastRatio(lightBorder, panelSurface);
          assert.ok(
            panelRatio >= 3.0,
            `panel light active border (${accentName}) over ${backdrop} (linear=${linearStop.raw}, radial=${radialStop.raw}) failed 3.0:1: got ${panelRatio.toFixed(2)}:1`
          );

          for (const cardStop of lightActiveCardStops) {
            const cardFill = compositeOver(mixSrgb(accentColor, cardStop.weight, cardStop.base), panelSurface);
            const cardRatio = contrastRatio(lightBorder, cardFill);
            assert.ok(
              cardRatio >= 3.0,
              `panel light active border (${accentName}) vs composited active card fill (${cardStop.weight * 100}%/${cardStop.raw}) over ${backdrop} failed 3.0:1: got ${cardRatio.toFixed(2)}:1`
            );
          }
        }
      }

      for (const linearStop of darkGradients.linearStops) {
        const afterLinear = compositeOver(linearStop.color, backdrop);
        for (const radialStop of darkGradients.radialStops) {
          const panelSurface = compositeOver(radialStop.color, afterLinear);
          const panelRatio = contrastRatio(darkBorder, panelSurface);
          assert.ok(
            panelRatio >= 3.0,
            `panel dark active border (${accentName}) over ${backdrop} (linear=${linearStop.raw}, radial=${radialStop.raw}) failed 3.0:1: got ${panelRatio.toFixed(2)}:1`
          );

          for (const cardStop of darkActiveCardStops) {
            const cardFill = compositeOver(mixSrgb(accentColor, cardStop.weight, cardStop.base), panelSurface);
            const cardRatio = contrastRatio(darkBorder, cardFill);
            assert.ok(
              cardRatio >= 3.0,
              `panel dark active border (${accentName}) vs composited active card fill (${cardStop.weight * 100}%/${cardStop.raw}) over ${backdrop} failed 3.0:1: got ${cardRatio.toFixed(2)}:1`
            );
          }
        }
      }
    }
  }
});

test('WCAG 2.2 SC 1.4.3 (light mode): content/panel.js inactive card text meets >= 4.5:1 over worst-case page backdrops', () => {
  const lightPanelMatch = PANEL_JS.match(/#\$\{PANEL_ID\}\s*\{([\s\S]*?)\n\s*\}/);
  assert.ok(lightPanelMatch, 'Could not locate light panel style block in content/panel.js');

  const backgroundMatch = lightPanelMatch[1].match(/background\s*:\s*([\s\S]*?);/);
  assert.ok(backgroundMatch, 'Could not locate light panel background declaration in content/panel.js');

  const radialMatch = backgroundMatch[1].match(/radial-gradient\(([\s\S]*?)\)\s*,/);
  const linearMatch = backgroundMatch[1].match(/linear-gradient\(([\s\S]*?)\)\s*$/);
  assert.ok(radialMatch, 'Could not parse radial-gradient layer from light panel background');
  assert.ok(linearMatch, 'Could not parse linear-gradient layer from light panel background');

  function extractLowestOpacityStop(gradientArgs, label) {
    const stops = gradientArgs.match(/rgba?\([^)]+\)/gi) || [];
    assert.ok(stops.length > 0, `No color stops found in ${label}`);
    return stops
      .map((stop) => parseColor(stop))
      .reduce((lowest, current) => (current.a < lowest.a ? current : lowest));
  }

  const lowestRadialStop = extractLowestOpacityStop(radialMatch[1], 'light panel radial-gradient');
  const lowestLinearStop = extractLowestOpacityStop(linearMatch[1], 'light panel linear-gradient');

  function extractLightRuleColor(selector) {
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const ruleMatch = PANEL_JS.match(new RegExp(`(?:^|\\n)\\s*${escaped}\\s*\\{([^}]*)\\}`));
    assert.ok(ruleMatch, `Could not locate light-mode ${selector} rule in content/panel.js`);
    const colorMatch = ruleMatch[1].match(/color\s*:\s*([^;]+);/);
    assert.ok(colorMatch, `Could not locate color property in ${selector} rule`);
    return parseColor(colorMatch[1].trim());
  }

  const nameColor = extractLightRuleColor('.x-tab-switcher-name');
  const hostColor = extractLightRuleColor('.x-tab-switcher-host');

  const pageBackdrops = ['#000000', '#0f172a', '#808080', '#ffffff'];
  for (const backdrop of pageBackdrops) {
    const afterLinear = compositeOver(lowestLinearStop, backdrop);
    const panelSurface = compositeOver(lowestRadialStop, afterLinear);

    for (const [label, textColor] of [
      ['.x-tab-switcher-name', nameColor],
      ['.x-tab-switcher-host', hostColor]
    ]) {
      const compositedText = compositeOver(textColor, panelSurface);
      const ratio = contrastRatio(compositedText, panelSurface);
      assert.ok(
        ratio >= 4.5,
        `light panel ${label} over ${backdrop} backdrop failed 4.5:1: got ${ratio.toFixed(2)}:1`
      );
    }
  }
});

test('WCAG 2.2 SC 1.4.3 (dark mode): content/panel.js inactive and hovered card text meets >= 4.5:1 over worst-case page backdrops', () => {
  const darkPanelMatch = PANEL_JS.match(/#\$\{PANEL_ID\}\[data-theme="dark"\]\s*\{([\s\S]*?)\n\s*\}/);
  assert.ok(darkPanelMatch, 'Could not locate dark panel style block in content/panel.js');

  const backgroundMatch = darkPanelMatch[1].match(/background\s*:\s*([\s\S]*?);/);
  assert.ok(backgroundMatch, 'Could not locate dark panel background declaration in content/panel.js');

  const radialMatch = backgroundMatch[1].match(/radial-gradient\(([\s\S]*?)\)\s*,/);
  const linearMatch = backgroundMatch[1].match(/linear-gradient\(([\s\S]*?)\)\s*$/);
  assert.ok(radialMatch, 'Could not parse radial-gradient layer from dark panel background');
  assert.ok(linearMatch, 'Could not parse linear-gradient layer from dark panel background');

  function extractStops(gradientArgs, label) {
    const stops = gradientArgs.match(/rgba?\([^)]+\)/gi) || [];
    assert.ok(stops.length > 0, `No color stops found in ${label}`);
    return stops.map((stop) => ({ raw: stop, color: parseColor(stop) }));
  }

  const radialStops = extractStops(radialMatch[1], 'dark panel radial-gradient');
  const linearStops = extractStops(linearMatch[1], 'dark panel linear-gradient');

  function extractDarkRuleProperty(selector, property) {
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const ruleMatch = PANEL_JS.match(new RegExp(`(?:^|\\n)\\s*#\\$\\{PANEL_ID\\}\\[data-theme="dark"\\]\\s+${escaped}\\s*\\{([^}]*)\\}`));
    assert.ok(ruleMatch, `Could not locate dark-mode ${selector} rule in content/panel.js`);
    const propMatch = ruleMatch[1].match(new RegExp(`${property}\\s*:\\s*([^;]+);`));
    assert.ok(propMatch, `Could not locate ${property} property in dark-mode ${selector} rule`);
    return parseColor(propMatch[1].trim());
  }

  const nameColor = extractDarkRuleProperty('.x-tab-switcher-name', 'color');
  const hostColor = extractDarkRuleProperty('.x-tab-switcher-host', 'color');
  const hoverBg = extractDarkRuleProperty('.x-tab-switcher-card:not([data-active="true"]):hover', 'background');

  const pageBackdrops = ['#000000', '#1a1a1a', '#808080', '#ffffff'];
  for (const backdrop of pageBackdrops) {
    for (const linearStop of linearStops) {
      const afterLinear = compositeOver(linearStop.color, backdrop);
      for (const radialStop of radialStops) {
        const panelSurface = compositeOver(radialStop.color, afterLinear);
        const hoveredSurface = compositeOver(hoverBg, panelSurface);

        for (const [stateLabel, surface] of [
          ['inactive', panelSurface],
          ['hovered', hoveredSurface]
        ]) {
          for (const [label, textColor] of [
            ['.x-tab-switcher-name', nameColor],
            ['.x-tab-switcher-host', hostColor]
          ]) {
            const compositedText = compositeOver(textColor, surface);
            const ratio = contrastRatio(compositedText, surface);
            assert.ok(
              ratio >= 4.5,
              `dark panel ${stateLabel} ${label} over ${backdrop} (linear=${linearStop.raw}, radial=${radialStop.raw}) failed 4.5:1: got ${ratio.toFixed(2)}:1`
            );
          }
        }
      }
    }
  }
});

test('WCAG 2.2 SC 1.4.11 (forced-colors): pages/theme-tokens.css defines shared --fc-* semantic tokens without polluting dark mode', () => {
  const expectedTokens = {
    '--fc-surface': 'Canvas',
    '--fc-text': 'CanvasText',
    '--fc-border': 'CanvasText',
    '--fc-button-bg': 'ButtonFace',
    '--fc-button-fg': 'ButtonText',
    '--fc-selected-bg': 'Highlight',
    '--fc-selected-fg': 'HighlightText',
    '--fc-focus': 'Highlight'
  };

  for (const [token, value] of Object.entries(expectedTokens)) {
    assert.equal(
      themeTokens.forcedColors[token],
      value,
      `Expected ${token}: ${value} inside @media (forced-colors: active) in pages/theme-tokens.css`
    );
    assert.equal(
      themeTokens.dark[token],
      undefined,
      `${token} must not leak into dark-mode custom properties`
    );
  }
});

test('WCAG 2.2 SC 1.4.11 (forced-colors): pages/popup.html wires shared --fc-* tokens to toggles, segmented buttons, swatches, and options', () => {
  const darkBlock = extractMediaBlock(POPUP_HTML, /@media\s*\(\s*prefers-color-scheme\s*:\s*dark\s*\)\s*\{/);
  const forcedBlock = extractMediaBlock(POPUP_HTML, /@media\s*\(\s*forced-colors\s*:\s*active\s*\)\s*\{/);
  assert.ok(forcedBlock, 'pages/popup.html must define @media (forced-colors: active)');
  assert.ok(
    !darkBlock || forcedBlock.start > darkBlock.end,
    'pages/popup.html @media (forced-colors: active) must appear after @media (prefers-color-scheme: dark)'
  );

  const css = forcedBlock.body;
  assert.match(css, /\.slider\s*\{[^}]*border:\s*1px solid var\(--fc-border\);/);
  assert.match(css, /\.slider:before\s*\{[^}]*var\(--fc-border\)/);
  assert.match(css, /input:checked\s*\+\s*\.slider\s*\{[^}]*background-color:\s*var\(--fc-selected-bg\);/);
  assert.match(css, /input:checked\s*\+\s*\.slider:before\s*\{[^}]*background-color:\s*var\(--fc-selected-fg\);/);
  assert.match(css, /\.segmented-btn\s*\{[^}]*border-color:\s*transparent;[^}]*color:\s*var\(--fc-text\);/);
  assert.match(css, /\.segmented-btn\[data-selected="true"\]\s*\{[^}]*background-color:\s*var\(--fc-selected-bg\);[^}]*color:\s*var\(--fc-selected-fg\);[^}]*border-color:\s*var\(--fc-selected-bg\);/);
  assert.match(css, /\.color-swatch\s*\{[^}]*forced-color-adjust:\s*none;[^}]*border:\s*1px solid var\(--fc-border\);/);
  assert.match(css, /\.color-swatch\[data-selected="true"\]\s*\{[^}]*outline:\s*2px solid var\(--fc-focus\);[^}]*outline-offset:\s*2px;/);
  assert.match(css, /\.color-swatch:focus-visible\s*\{[^}]*outline:\s*[3-9]px solid var\(--fc-focus\);[^}]*outline-offset:\s*[3-9]px;/);
  assert.match(css, /\.option\[data-selected="true"\]\s*\{[^}]*border:\s*2px solid var\(--fc-focus\);/);
});

test('WCAG 2.2 SC 1.4.11 (forced-colors): pages/onboarding.css styles .lang-btn and .lang-btn.active with shared --fc-* tokens', () => {
  const forcedBlock = extractMediaBlock(ONBOARDING_CSS, /@media\s*\(\s*forced-colors\s*:\s*active\s*\)\s*\{/);
  assert.ok(forcedBlock, 'pages/onboarding.css must define @media (forced-colors: active)');

  const css = forcedBlock.body;
  assert.match(css, /\.lang-btn\s*\{[^}]*border:\s*1px solid transparent;/);
  assert.match(css, /\.lang-btn\.active\s*\{[^}]*background-color:\s*var\(--fc-selected-bg\);[^}]*color:\s*var\(--fc-selected-fg\);[^}]*border-color:\s*var\(--fc-selected-bg\);/);
});

test('WCAG 2.2 SC 1.4.11 (forced-colors): content/panel.js mirrors forced-colors tokens and rules after dark-theme selectors', () => {
  const darkThemeIndex = PANEL_JS.indexOf('#${PANEL_ID}[data-theme="dark"] .x-tab-switcher-thumb');
  const forcedBlock = extractMediaBlock(PANEL_JS, /@media\s*\(\s*forced-colors\s*:\s*active\s*\)\s*\{/);
  assert.ok(darkThemeIndex !== -1, 'Could not locate dark-theme rules in content/panel.js');
  assert.ok(forcedBlock, 'content/panel.js must define @media (forced-colors: active)');
  assert.ok(
    forcedBlock.start > darkThemeIndex,
    'content/panel.js @media (forced-colors: active) must appear after dark-theme selectors'
  );

  const css = forcedBlock.body;
  for (const [token, value] of Object.entries({
    '--fc-surface': 'Canvas',
    '--fc-text': 'CanvasText',
    '--fc-border': 'CanvasText',
    '--fc-button-bg': 'ButtonFace',
    '--fc-button-fg': 'ButtonText',
    '--fc-selected-bg': 'Highlight',
    '--fc-selected-fg': 'HighlightText',
    '--fc-focus': 'Highlight'
  })) {
    assert.match(css, new RegExp(`${token}\\s*:\\s*${value};`), `Missing mirrored ${token}: ${value} in content/panel.js`);
  }

  assert.match(css, /#\$\{PANEL_ID\}\[data-theme="dark"\]\s*\{[^}]*background:\s*var\(--fc-surface\);[^}]*color:\s*var\(--fc-text\);[^}]*border:\s*2px solid var\(--fc-border\);[^}]*backdrop-filter:\s*none;[^}]*box-shadow:\s*none;/);
  assert.match(css, /\.x-tab-switcher-card\s*\{[^}]*border:\s*1px solid transparent;[^}]*background:\s*var\(--fc-surface\);/);
  assert.match(css, /\.x-tab-switcher-card\[data-active="true"\]\s*\{[^}]*border:\s*2px solid var\(--fc-selected-bg\);[^}]*background:\s*var\(--fc-selected-bg\);[^}]*color:\s*var\(--fc-selected-fg\);/);
  assert.match(css, /\.x-tab-switcher-card\[data-active="true"\]\s+\.x-tab-switcher-host\s*\{[^}]*color:\s*inherit;/);
  assert.match(css, /\.x-tab-switcher-close-btn\s*\{[^}]*border:\s*1px solid var\(--fc-button-fg\);[^}]*background:\s*var\(--fc-button-bg\);[^}]*color:\s*var\(--fc-button-fg\);/);
  assert.match(css, /\.x-tab-switcher-close-btn:focus-visible\s*\{[^}]*background:\s*var\(--fc-selected-bg\)\s*!important;[^}]*color:\s*var\(--fc-selected-fg\)\s*!important;/);
});