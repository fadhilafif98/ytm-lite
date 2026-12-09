'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function makePopupEl(id, extra = {}) {
  const classes = new Set();
  const listeners = new Map();
  return {
    id,
    textContent: '',
    checked: false,
    disabled: false,
    value: 0,
    max: 0,
    dataset: {},
    classList: {
      toggle(cls, force) {
        if (force) classes.add(cls);
        else classes.delete(cls);
      },
      contains: (cls) => classes.has(cls)
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    async dispatchEvent(type) {
      for (const fn of listeners.get(type) || []) {
        await fn({ type, target: this });
      }
    },
    ...extra
  };
}

function makePopupSandbox(elements, { localStore = {}, syncStore = {} } = {}) {
  return {
    document: {
      body: { dataset: { loading: 'true' } },
      getElementById: (id) => elements[id] || null,
      querySelector: () => ({ content: 'light dark' })
    },
    window: {
      matchMedia: () => ({ matches: false }),
      addEventListener: () => {}
    },
    chrome: {
      runtime: { getManifest: () => ({ version: '1.2.0' }) },
      storage: {
        sync: {
          get: async (d) => ({ ...d, ...syncStore }),
          set: async (patch) => {
            Object.assign(syncStore, patch);
          }
        },
        local: {
          get: async (k) => ({ [k]: localStore[k] }),
          remove: async (k) => {
            delete localStore[k];
          }
        },
        onChanged: { addListener: () => {} }
      }
    },
    TextEncoder,
    setTimeout,
    clearTimeout,
    Promise,
    Object,
    Number,
    Boolean,
    JSON,
    console
  };
}

function makeElements() {
  return {
    enabledToggle: makePopupEl('enabledToggle'),
    fallbackToggle: makePopupEl('fallbackToggle'),
    fallbackRow: makePopupEl('fallbackRow'),
    stillWatchingToggle: makePopupEl('stillWatchingToggle'),
    statusBadge: makePopupEl('statusBadge'),
    statusText: makePopupEl('statusText'),
    themeToggleBtn: makePopupEl('themeToggleBtn'),
    cacheSummary: makePopupEl('cacheSummary'),
    clearCacheBtn: makePopupEl('clearCacheBtn'),
    clearCacheLabel: makePopupEl('clearCacheLabel'),
    extVersion: makePopupEl('extVersion')
  };
}

test('popup.js cleans legacy caches and calculates byte size fallback on Firefox without getBytesInUse', async () => {
  const distDir = path.join(__dirname, '..', 'dist-firefox');
  const elements = makeElements();
  const localStore = {
    ytmLiteCacheV1: { old1: { a: 'atv1', u: '', t: 1 } },
    ytmLiteCacheV2: { old2: { a: 'atv2', u: '', t: 2 } },
    ytmLiteCacheV3: {
      omv_ff_0001: {
        a: 'atv_ff_0001',
        u: 'https://lh3.googleusercontent.com/art=w544-h544',
        t: Date.now()
      },
      omv_ff_0002: { a: 'atv_ff_0002', u: '', t: Date.now() }
    }
  };

  const sandbox = makePopupSandbox(elements, { localStore });
  const code = fs.readFileSync(path.join(distDir, 'popup/popup.js'), 'utf8');
  vm.runInNewContext(code, sandbox, { filename: 'dist-firefox/popup/popup.js' });
  await new Promise((r) => setTimeout(r, 20));

  assert.equal('ytmLiteCacheV1' in localStore, false);
  assert.equal('ytmLiteCacheV2' in localStore, false);
  assert.equal(elements.extVersion.textContent, 'v1.2.0');
  assert.match(elements.cacheSummary.textContent, /^Cache: 2 \(/);
  assert.equal(elements.cacheSummary.textContent.includes('(0 B)'), false);
  assert.equal(elements.clearCacheBtn.disabled, false);
});

test('popup.js keeps stillWatchingToggle independent when enabledToggle is off', async () => {
  const distDir = path.join(__dirname, '..', 'dist');
  const elements = makeElements();
  const syncStore = {
    enabled: false,
    hideVideoFallback: true,
    disableStillWatching: false
  };

  const sandbox = makePopupSandbox(elements, { syncStore });
  const code = fs.readFileSync(path.join(distDir, 'popup/popup.js'), 'utf8');
  vm.runInNewContext(code, sandbox, { filename: 'dist/popup/popup.js' });
  await new Promise((r) => setTimeout(r, 20));

  assert.equal(elements.enabledToggle.checked, false);
  assert.equal(elements.fallbackToggle.disabled, true);
  assert.equal(elements.stillWatchingToggle.disabled, false);
  assert.equal(elements.statusBadge.classList.contains('is-off'), true);
  assert.equal(elements.statusText.textContent, 'Off');

  elements.stillWatchingToggle.checked = true;
  await elements.stillWatchingToggle.dispatchEvent('change');

  assert.equal(syncStore.disableStillWatching, true);
  assert.equal(elements.statusBadge.classList.contains('is-off'), false);
  assert.equal(elements.statusText.textContent, 'Active');
});
