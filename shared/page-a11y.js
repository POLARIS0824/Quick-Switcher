(function(root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  root.QuickSwitchPageA11y = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function(root) {
  'use strict';

  function resolveEffectiveLocale(uiLanguage, navigatorLanguage) {
    const settings = root && root.QuickSwitchSettings ? root.QuickSwitchSettings : null;
    if (settings && typeof settings.resolveEffectiveLocale === 'function') {
      return settings.resolveEffectiveLocale(uiLanguage, navigatorLanguage);
    }
    if (uiLanguage === 'zh' || uiLanguage === 'en') {
      return uiLanguage;
    }
    const browserLang = String(navigatorLanguage || '').trim().toLowerCase();
    return browserLang.startsWith('zh') ? 'zh' : 'en';
  }

  function resolveDocumentLang(uiLanguage, navigatorLanguage) {
    return resolveEffectiveLocale(uiLanguage, navigatorLanguage) === 'zh' ? 'zh-CN' : 'en';
  }

  function applyDocumentLang(uiLanguage, options) {
    const opts = options && typeof options === 'object' ? options : {};
    const doc = opts.document || (root && root.document ? root.document : null);
    const navLang = typeof opts.navigatorLanguage === 'string'
      ? opts.navigatorLanguage
      : (root && root.navigator && typeof root.navigator.language === 'string' ? root.navigator.language : '');
    const lang = resolveDocumentLang(uiLanguage, navLang);
    if (doc && doc.documentElement) {
      doc.documentElement.lang = lang;
    }
    return lang;
  }

  function syncDocumentLang(options) {
    const opts = options && typeof options === 'object' ? options : {};
    const doc = opts.document || (root && root.document ? root.document : null);
    const navLang = typeof opts.navigatorLanguage === 'string'
      ? opts.navigatorLanguage
      : (root && root.navigator && typeof root.navigator.language === 'string' ? root.navigator.language : '');
    const chromeApi = opts.chromeApi !== undefined
      ? opts.chromeApi
      : (root && root.chrome ? root.chrome : null);
    const settings = root && root.QuickSwitchSettings ? root.QuickSwitchSettings : null;
    const storageKey = opts.storageKey ||
      (settings && settings.STORAGE_KEYS && settings.STORAGE_KEYS.UI_LANGUAGE) ||
      'uiLanguage';
    const onLocaleChange = typeof opts.onLocaleChange === 'function' ? opts.onLocaleChange : null;

    function apply(uiLanguage) {
      const lang = applyDocumentLang(uiLanguage, { document: doc, navigatorLanguage: navLang });
      if (onLocaleChange) {
        onLocaleChange(lang, resolveEffectiveLocale(uiLanguage, navLang));
      }
      return lang;
    }

    apply('auto');

    const storageArea = chromeApi && chromeApi.storage && chromeApi.storage.sync
      ? chromeApi.storage.sync
      : null;

    if (storageArea && typeof storageArea.get === 'function') {
      try {
        storageArea.get([storageKey], (result) => {
          if (chromeApi.runtime && chromeApi.runtime.lastError) {
            return;
          }
          const uiLanguage = result && typeof result === 'object' ? result[storageKey] : 'auto';
          apply(uiLanguage);
        });
      } catch (error) {
        // Keep browser-locale fallback if storage is unavailable.
      }
    }

    let changeListener = null;
    if (chromeApi && chromeApi.storage && chromeApi.storage.onChanged &&
        typeof chromeApi.storage.onChanged.addListener === 'function') {
      changeListener = (changes, areaName) => {
        if (areaName !== 'sync' || !changes || !changes[storageKey]) {
          return;
        }
        apply(changes[storageKey].newValue);
      };
      chromeApi.storage.onChanged.addListener(changeListener);
    }

    function disconnect() {
      if (changeListener && chromeApi && chromeApi.storage && chromeApi.storage.onChanged &&
          typeof chromeApi.storage.onChanged.removeListener === 'function') {
        chromeApi.storage.onChanged.removeListener(changeListener);
      }
      changeListener = null;
    }

    return { apply, disconnect };
  }

  function setToggleButtonPressed(button, isPressed) {
    if (!button) {
      return;
    }
    const active = Boolean(isPressed);
    if (button.classList && typeof button.classList.toggle === 'function') {
      button.classList.toggle('active', active);
    }
    if (typeof button.setAttribute === 'function') {
      button.setAttribute('aria-pressed', active ? 'true' : 'false');
    }
  }

  function syncToggleGroup(buttonsByValue, activeValue) {
    if (!buttonsByValue || typeof buttonsByValue !== 'object') {
      return;
    }
    const entries = buttonsByValue instanceof Map
      ? Array.from(buttonsByValue.entries())
      : Object.entries(buttonsByValue);
    entries.forEach(([value, button]) => {
      setToggleButtonPressed(button, value === activeValue);
    });
  }

  function setLiveAttributes(el, role, politeness) {
    if (!el || typeof el.setAttribute !== 'function') {
      return;
    }
    el.setAttribute('role', role);
    el.setAttribute('aria-live', politeness);
    el.setAttribute('aria-atomic', 'true');
  }

  function createStatusAnnouncer(options) {
    const opts = options && typeof options === 'object' ? options : {};
    const politeEl = opts.politeEl || null;
    const assertiveEl = opts.assertiveEl || null;
    const defaultDelayMs = typeof opts.clearDelayMs === 'number' ? opts.clearDelayMs : 1600;
    const setTimer = typeof opts.setTimeout === 'function'
      ? opts.setTimeout
      : (typeof setTimeout === 'function' ? setTimeout : null);
    const clearTimer = typeof opts.clearTimeout === 'function'
      ? opts.clearTimeout
      : (typeof clearTimeout === 'function' ? clearTimeout : null);
    const scheduleFrame = typeof opts.requestAnimationFrame === 'function'
      ? opts.requestAnimationFrame
      : (root && typeof root.requestAnimationFrame === 'function'
        ? (cb) => root.requestAnimationFrame(cb)
        : (setTimer ? (cb) => setTimer(cb, 0) : null));
    const cancelFrame = typeof opts.cancelAnimationFrame === 'function'
      ? opts.cancelAnimationFrame
      : (root && typeof root.cancelAnimationFrame === 'function'
        ? (id) => root.cancelAnimationFrame(id)
        : (clearTimer ? (id) => clearTimer(id) : null));

    if (politeEl) {
      setLiveAttributes(politeEl, 'status', 'polite');
    }
    if (assertiveEl) {
      setLiveAttributes(assertiveEl, 'alert', 'assertive');
    }

    let clearTimerId = null;
    let frameId = null;

    function cancelPending() {
      if (clearTimerId !== null && clearTimer) {
        clearTimer(clearTimerId);
        clearTimerId = null;
      }
      if (frameId !== null && cancelFrame) {
        cancelFrame(frameId);
        frameId = null;
      }
    }

    function clear() {
      cancelPending();
      if (politeEl) {
        politeEl.textContent = '';
        setLiveAttributes(politeEl, 'status', 'polite');
      }
      if (assertiveEl) {
        assertiveEl.textContent = '';
      }
    }

    function announce(message, announceOptions) {
      const aOpts = announceOptions && typeof announceOptions === 'object' ? announceOptions : {};
      const assertive = Boolean(aOpts.assertive || aOpts.priority === 'assertive');
      const clearDelayMs = typeof aOpts.clearDelayMs === 'number' ? aOpts.clearDelayMs : defaultDelayMs;
      const text = message === null || message === undefined ? '' : String(message);

      cancelPending();

      if (!text) {
        clear();
        return;
      }

      const targetEl = assertive && assertiveEl ? assertiveEl : politeEl;
      if (!targetEl) {
        return;
      }

      if (assertiveEl && politeEl) {
        if (assertive) {
          politeEl.textContent = '';
        } else {
          assertiveEl.textContent = '';
        }
      } else {
        setLiveAttributes(targetEl, assertive ? 'alert' : 'status', assertive ? 'assertive' : 'polite');
      }

      if (targetEl.textContent === text && scheduleFrame) {
        targetEl.textContent = '';
        frameId = scheduleFrame(() => {
          frameId = null;
          targetEl.textContent = text;
        });
      } else {
        targetEl.textContent = text;
      }

      if (clearDelayMs > 0 && setTimer) {
        clearTimerId = setTimer(() => {
          clearTimerId = null;
          clear();
        }, clearDelayMs);
      }
    }

    function announceError(message, announceOptions) {
      const aOpts = announceOptions && typeof announceOptions === 'object' ? announceOptions : {};
      announce(message, Object.assign({}, aOpts, { assertive: true }));
    }

    return {
      announce,
      announceError,
      clear
    };
  }

  return Object.freeze({
    resolveEffectiveLocale,
    resolveDocumentLang,
    applyDocumentLang,
    syncDocumentLang,
    setToggleButtonPressed,
    syncToggleGroup,
    createStatusAnnouncer
  });
});
