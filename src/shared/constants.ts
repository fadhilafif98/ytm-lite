export const DEFAULTS: Readonly<YtmLiteSettings> = Object.freeze({
  enabled: true,
  hideVideoFallback: true,
  disableStillWatching: false
});

export const ENABLED_STORAGE_KEY = 'ytm_lite_enabled_v1';
export const DISABLE_STILL_WATCHING_STORAGE_KEY = 'ytm_lite_disable_still_watching_v1';
export const LOCAL_CACHE_KEY = 'ytmLiteCacheV3';
export const LEGACY_LOCAL_CACHE_KEYS = ['ytmLiteCacheV1', 'ytmLiteCacheV2'] as const;
export const SESSION_CACHE_KEYS = {
  OMV_TO_ATV: 'ytm_lite_omv_to_atv_v6',
  THUMBS: 'ytm_lite_thumbs_v3',
  NO_ATV: 'ytm_lite_no_atv_v2',
  LEGACY: [
    'ytm_lite_omv_to_atv_v4',
    'ytm_lite_omv_to_atv_v5',
    'ytm_lite_thumbs_v2',
    'ytm_lite_no_atv_v1'
  ] as const
} as const;
export const DEBUG_STORAGE_KEY = 'ytmLiteDebug';
export const CACHE_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const MAX_PERSISTENT_ENTRIES = 2500;
export const VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;
export const FORBIDDEN_CACHE_KEYS: ReadonlySet<string> = new Set([
  'constructor',
  '__proto__',
  'prototype'
]);
export const ALLOWED_THUMB_RE =
  /^https:\/\/([a-z0-9-]+\.)*(googleusercontent\.com|ytimg\.com)\//i;

export function isSafeVideoId(id: unknown): id is string {
  return typeof id === 'string' && VIDEO_ID_RE.test(id) && !FORBIDDEN_CACHE_KEYS.has(id);
}

export function isAllowedThumbUrl(url: unknown): url is string {
  return typeof url === 'string' && ALLOWED_THUMB_RE.test(url);
}

export function sanitizeThumbUrl(url: unknown): string {
  return isAllowedThumbUrl(url) ? url : '';
}

export function isGoogleThumbUrl(url: string): boolean {
  return /^https:\/\/([a-z0-9-]+\.)*googleusercontent\.com\//i.test(url);
}

export function getGoogleThumbBase(url: string): string {
  if (!isGoogleThumbUrl(url)) return '';
  return url.replace(/=[^/?#]+$/, '');
}

export function isSameGoogleThumbBase(urlA: string, urlB: string): boolean {
  const baseA = getGoogleThumbBase(urlA);
  return Boolean(baseA && baseA === getGoogleThumbBase(urlB));
}

export function upgradeSquareThumbUrl(url: string): string {
  if (isGoogleThumbUrl(url) && /w\d+-h\d+/.test(url)) {
    return url.replace(/w\d+-h\d+/, 'w544-h544');
  }
  return url;
}

export function clearForcedAtvAttribute(playerEl: Element | null): void {
  if (!playerEl) return;
  if (playerEl.hasAttribute('data-ytm-lite-atv')) {
    playerEl.removeAttribute('data-ytm-lite-atv');
  }
  try {
    const styled = playerEl as HTMLElement;
    if (styled.style?.getPropertyValue?.('--ytmusic-player-aspect-ratio') === '1') {
      styled.style.removeProperty('--ytmusic-player-aspect-ratio');
    }
  } catch {
    // Ignore style errors
  }
}

export function isDebugEnabled(): boolean {
  try {
    return (
      typeof localStorage !== 'undefined' &&
      localStorage.getItem(DEBUG_STORAGE_KEY) === '1'
    );
  } catch {
    return false;
  }
}

export function debugLog(scope: string, ...args: unknown[]): void {
  if (!isDebugEnabled()) return;
  try {
    console.debug(`[YTM Lite:${scope}]`, ...args);
  } catch {
    // Ignore console errors
  }
}
