(function(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.QuickSwitchDebugLogs = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function() {
  const MESSAGES = Object.freeze({
    command: 'Shortcut triggered', 'blind-switch': 'Blind switch', open: 'Open complete',
    fallback: 'In-page overlay unavailable', switch: 'Tab switch', release: 'Shortcut modifier release'
  });
  const REASONS = new Set(['page-not-focused', 'page-fullscreen', 'page-select-popup', 'page-top-layer-modal', 'page-mime-handler', 'invalid-tab',
    'scripting-unavailable', 'tab-query-failed', 'blind-switch-exception', 'tab_switcher_missing', 'tab_switcher_host_missing', 'extension-page-timeout',
    'extension-page-post-failed', 'tabs-update-failed', 'window-update-failed']);
  const SAFE_MESSAGES = new Set(['Switch to tab requested', 'Switch result',
    'Modifier released notification received', 'Modifier release commit finished',
    'Blind switch skipped: no recent items', 'Blind switch skipped: invalid target',
    'Executing blind switch', 'Blind switch failed', 'Blind switch exception']);
  function timestampText(timestamp) {
    const d = new Date(timestamp);
    const pad = (n, length = 2) => String(n).padStart(length, '0');
    return `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(),3)}`;
  }
  function hostname(value) {
    try {
      const url = new URL(value);
      return ['http:', 'https:'].includes(url.protocol) ? url.hostname : '';
    } catch (error) { return ''; }
  }
  function sanitizeDetails(details) {
    if (!details || typeof details !== 'object') return undefined;
    const safe = {};
    for (const key of ['tabId', 'windowId', 'targetId', 'hostTabId', 'activeTabId']) {
      if (Number.isSafeInteger(details[key])) safe[key] = details[key];
    }
    for (const key of ['ok', 'didCommit']) if (typeof details[key] === 'boolean') safe[key] = details[key];
    if (['Alt', 'Control', 'Meta', 'Shift'].includes(details.key)) safe.key = details.key;
    if (REASONS.has(details.reason)) safe.reason = details.reason;
    for (const [urlKey, hostKey] of [['url', 'hostname'], ['targetUrl', 'targetHostname']]) {
      const value = hostname(details[urlKey] || (typeof details[hostKey] === 'string' ? `https://${details[hostKey]}/` : ''));
      if (value) safe[hostKey] = value;
    }
    return Object.keys(safe).length ? safe : undefined;
  }
  function sanitizeEntry(entry) {
    entry = entry && typeof entry === 'object' ? entry : {};
    const timestamp = Number.isFinite(entry.timestamp) && Math.abs(entry.timestamp) < 8640000000000000 ? entry.timestamp : 0;
    const category = Object.prototype.hasOwnProperty.call(MESSAGES, entry.category) ? entry.category : 'unknown';
    return { time: timestampText(timestamp), timestamp,
      level: ['info', 'warn', 'error', 'debug'].includes(entry.level) ? entry.level : 'info', category,
      message: SAFE_MESSAGES.has(entry.message) ? entry.message : MESSAGES[category] || 'Diagnostic event',
      details: sanitizeDetails(entry.details) };
  }
  function formatLogsForExport(logs) {
    if (!Array.isArray(logs)) return '';
    return logs.map(sanitizeEntry).map(entry => {
      const details = entry.details ? ` ${JSON.stringify(entry.details)}` : '';
      return `${entry.time} [${entry.level.toUpperCase()}] [${entry.category}] ${entry.message}${details}`;
    }).join('\n');
  }
  async function copyLogsToClipboard(logs, clipboard) {
    if (!clipboard || typeof clipboard.writeText !== 'function') throw new Error('clipboard-unavailable');
    await clipboard.writeText(formatLogsForExport(logs));
  }
  return { getHostname: hostname, sanitizeEntry, sanitizeDetails, formatLogsForExport, copyLogsToClipboard };
});
