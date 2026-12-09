import { isSafeVideoId } from '../shared/constants';
import { isResolvableNonAtvType, findFirstWatchEndpoint } from '../core/matcher';
import {
  isEnabled,
  omvToAtvMap,
  atvToOmvMap,
  knownOmvMeta,
  noAtvSet
} from '../core/cache';
import {
  canAttemptResolve,
  resolveTrack,
  getBackoffRemainingMs
} from '../core/resolver';

const NEXT_PREFETCH_DELAY_MS = 350;
const HOVER_PREFETCH_DELAY_MS = 120;
const TRACK_ROW_SELECTOR =
  'ytmusic-responsive-list-item-renderer, ytmusic-two-row-item-renderer, ytmusic-player-queue-item';

export function createPrefetcher({
  getActiveTrackSeq
}: {
  getActiveTrackSeq: () => number;
}) {
  let activeQueueItems: YtmTrackMeta[] = [];
  let activeQueueSourceUrl = '';
  let activeQueueContext: unknown = undefined;
  let nextPrefetchTimer: ReturnType<typeof setTimeout> | null = null;
  let nextPrefetchAbortController: AbortController | null = null;
  let hoverPrefetchTimer: ReturnType<typeof setTimeout> | null = null;
  let lastHoveredVideoId = '';
  let pointerPrefetchBound = false;

  function cancelNextPrefetch(): void {
    if (nextPrefetchTimer !== null) {
      clearTimeout(nextPrefetchTimer);
      nextPrefetchTimer = null;
    }
    if (nextPrefetchAbortController) {
      try {
        nextPrefetchAbortController.abort();
      } catch {
        // Ignore abort errors
      }
      nextPrefetchAbortController = null;
    }
  }

  function updateActiveQueue(
    panelItems: YtmTrackMeta[],
    sourceUrl: string,
    context?: unknown
  ): void {
    if (!Array.isArray(panelItems) || panelItems.length === 0) return;
    activeQueueItems = panelItems;
    if (sourceUrl) activeQueueSourceUrl = sourceUrl;
    if (context) activeQueueContext = context;
  }

  function findNextUncachedQueueCandidates(
    items: YtmTrackMeta[],
    currentVid = '',
    maxCount = 2
  ): YtmTrackMeta[] {
    if (!Array.isArray(items) || items.length < 2) return [];
    let startIdx = -1;
    if (currentVid) {
      const mappedOmv = atvToOmvMap.get(currentVid) || '';
      const mappedAtv = omvToAtvMap.get(currentVid) || '';
      startIdx = items.findIndex(
        (item) =>
          item?.videoId === currentVid ||
          (Boolean(mappedOmv) && item?.videoId === mappedOmv) ||
          (Boolean(mappedAtv) && item?.videoId === mappedAtv)
      );
    }
    if (startIdx < 0) {
      startIdx = items.findIndex((item) => item?.selected);
    }
    if (startIdx < 0) {
      startIdx = 0;
    }
    const candidates: YtmTrackMeta[] = [];
    const maxLook = Math.min(items.length - 1, startIdx + 3);
    for (let i = startIdx + 1; i <= maxLook; i++) {
      const cand = items[i];
      if (
        cand?.videoId &&
        isResolvableNonAtvType(cand.musicVideoType, cand) &&
        canAttemptResolve(cand) &&
        !omvToAtvMap.has(cand.videoId) &&
        !noAtvSet.has(cand.videoId)
      ) {
        candidates.push(cand);
        if (candidates.length >= maxCount) break;
      }
    }
    return candidates;
  }

  function scheduleNextTrackPrefetch(
    panelItems: YtmTrackMeta[],
    sourceUrl: string,
    context?: unknown,
    currentVid = ''
  ): void {
    cancelNextPrefetch();
    if (!isEnabled() || !Array.isArray(panelItems) || panelItems.length < 2) return;
    if (typeof getBackoffRemainingMs === 'function' && getBackoffRemainingMs() > 0) return;

    const nextCandidates = findNextUncachedQueueCandidates(panelItems, currentVid, 2);
    if (nextCandidates.length === 0) return;

    const capturedSeq = getActiveTrackSeq();
    const effectiveUrl =
      sourceUrl ||
      activeQueueSourceUrl ||
      `${window.location.origin}/youtubei/v1/search?prettyPrint=false`;
    const effectiveContext = context || activeQueueContext;

    nextPrefetchTimer = setTimeout(() => {
      nextPrefetchTimer = null;
      if (!isEnabled() || capturedSeq !== getActiveTrackSeq()) return;
      if (typeof getBackoffRemainingMs === 'function' && getBackoffRemainingMs() > 0) return;

      const controller = typeof AbortController === 'function' ? new AbortController() : null;
      nextPrefetchAbortController = controller;
      void (async () => {
        try {
          for (const cand of nextCandidates) {
            if (!isEnabled() || capturedSeq !== getActiveTrackSeq()) break;
            if (controller?.signal.aborted) break;
            if (typeof getBackoffRemainingMs === 'function' && getBackoffRemainingMs() > 0) break;
            if (omvToAtvMap.has(cand.videoId) || noAtvSet.has(cand.videoId)) continue;
            await resolveTrack(cand, effectiveUrl, effectiveContext, {
              signal: controller?.signal || null
            });
          }
        } finally {
          if (nextPrefetchAbortController === controller) {
            nextPrefetchAbortController = null;
          }
        }
      })();
    }, NEXT_PREFETCH_DELAY_MS);
  }

  function scheduleQueuePrefetchForActiveTrack(currentVid: string): void {
    if (!currentVid || activeQueueItems.length < 2) return;
    scheduleNextTrackPrefetch(
      activeQueueItems,
      activeQueueSourceUrl,
      activeQueueContext,
      currentVid
    );
  }

  function extractVideoIdFromRowElement(itemEl: Element): string {
    if (typeof itemEl.querySelector === 'function') {
      const link = itemEl.querySelector('a[href*="watch?v="]');
      const href = link?.getAttribute?.('href') || '';
      const linkMatch = href.match(/[?&]v=([A-Za-z0-9_-]{11})\b/);
      if (linkMatch?.[1] && isSafeVideoId(linkMatch[1])) {
        return linkMatch[1];
      }

      const thumbImg = itemEl.querySelector('img[src*="ytimg.com/vi/"]');
      const thumbSrc = thumbImg?.getAttribute?.('src') || '';
      const thumbMatch = thumbSrc.match(/\/vi\/([A-Za-z0-9_-]{11})\//);
      if (thumbMatch?.[1] && isSafeVideoId(thumbMatch[1])) {
        return thumbMatch[1];
      }
    }

    try {
      const polymerEl = itemEl as Element & {
        data?: Record<string, unknown>;
        __data?: { data?: Record<string, unknown> };
      };
      const dataObj = polymerEl.data || polymerEl.__data?.data;
      if (dataObj && typeof dataObj === 'object') {
        const directId =
          (dataObj.videoId as string | undefined) ||
          ((dataObj.playlistItemData as { videoId?: string } | undefined)?.videoId) ||
          findFirstWatchEndpoint(dataObj)?.videoId ||
          '';
        if (isSafeVideoId(directId)) {
          return directId;
        }
      }
    } catch {
      // Ignore Polymer data read errors
    }

    return '';
  }

  function triggerRowPrefetch(vid: string): void {
    if (!isEnabled() || !vid || omvToAtvMap.has(vid) || noAtvSet.has(vid)) return;
    if (typeof getBackoffRemainingMs === 'function' && getBackoffRemainingMs() > 0) return;
    const meta = knownOmvMeta.get(vid);
    if (!meta || !canAttemptResolve(meta)) return;
    void resolveTrack(meta, `${window.location.origin}/youtubei/v1/search?prettyPrint=false`);
  }

  function installPointerPrefetch(): void {
    if (pointerPrefetchBound || typeof document?.addEventListener !== 'function') return;
    pointerPrefetchBound = true;

    document.addEventListener(
      'pointerover',
      (event: Event) => {
        if (!isEnabled()) return;
        const target = event.target as Element | null;
        if (!target || typeof target.closest !== 'function') return;
        const itemEl = target.closest(TRACK_ROW_SELECTOR);
        if (!itemEl) return;
        const vid = extractVideoIdFromRowElement(itemEl);
        if (!vid || vid === lastHoveredVideoId || omvToAtvMap.has(vid) || noAtvSet.has(vid)) {
          return;
        }
        lastHoveredVideoId = vid;
        if (hoverPrefetchTimer !== null) {
          clearTimeout(hoverPrefetchTimer);
        }
        hoverPrefetchTimer = setTimeout(() => {
          hoverPrefetchTimer = null;
          triggerRowPrefetch(vid);
        }, HOVER_PREFETCH_DELAY_MS);
      },
      true
    );

    document.addEventListener(
      'pointerdown',
      (event: Event) => {
        if (!isEnabled()) return;
        if (hoverPrefetchTimer !== null) {
          clearTimeout(hoverPrefetchTimer);
          hoverPrefetchTimer = null;
        }
        const target = event.target as Element | null;
        if (!target || typeof target.closest !== 'function') return;
        const itemEl = target.closest(TRACK_ROW_SELECTOR);
        if (!itemEl) return;
        const vid = extractVideoIdFromRowElement(itemEl);
        if (vid) {
          triggerRowPrefetch(vid);
        }
      },
      true
    );
  }

  function reset(): void {
    cancelNextPrefetch();
    if (hoverPrefetchTimer !== null) {
      clearTimeout(hoverPrefetchTimer);
      hoverPrefetchTimer = null;
    }
    lastHoveredVideoId = '';
    activeQueueItems = [];
  }

  return {
    cancelNextPrefetch,
    updateActiveQueue,
    scheduleNextTrackPrefetch,
    scheduleQueuePrefetchForActiveTrack,
    installPointerPrefetch,
    reset
  };
}
