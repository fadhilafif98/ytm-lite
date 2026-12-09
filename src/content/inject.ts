import { debugLog, clearForcedAtvAttribute } from '../shared/constants';
import {
  extractTrackFromPlayerData,
  extractResponsiveItems,
  extractPlaylistPanelItems
} from '../core/matcher';
import {
  isEnabled,
  isDisableStillWatchingEnabled,
  omvToAtvMap,
  atvToOmvMap,
  videoThumbMap,
  knownOmvMeta,
  knownAtvSet,
  noAtvSet,
  pendingPlayerSwaps,
  registerTracksMetadata,
  markPlayerRequest,
  wasRecentlyLoadedAsAtv
} from '../core/cache';
import {
  init as initResolver,
  setAuthHeaders,
  collectCounterpartMappings,
  fetchVlAlbumTracks,
  pairAndRememberTracks,
  canAttemptResolve,
  resolveTrack,
  waitForResolve
} from '../core/resolver';
import {
  rewritePayloadToAtv,
  stripYouThereFromPlayerResponse
} from './payload-rewriter';
import { createDomSync } from './dom-sync';
import { createPrefetcher } from './prefetch';

(() => {
  if (window.__ytmLiteInjected) return;
  window.__ytmLiteInjected = true;

  const originalFetch = window.fetch;
  initResolver({ originalFetch });

  const PLAYER_RESOLVE_TIMEOUT_MS = 1100;
  const COLD_PLAYER_RESOLVE_TIMEOUT_MS = 900;
  const NEXT_RESOLVE_TIMEOUT_MS = 450;
  const BROWSE_VL_WAIT_MS = 120;
  const LATE_REDIRECT_MAX_PLAYED_SEC = 4.0;
  const LACT_REFRESH_INTERVAL_MS = 60_000;

  let lactTimer: ReturnType<typeof setInterval> | null = null;
  let lastRedirectedOmv = '';
  let lastRedirectTime = 0;
  let activeTrackSeq = 0;
  let latestRequestedOmv = '';
  let latestRequestedAtv = '';
  let manualVideoId = '';
  let activePlayerAbortController: AbortController | null = null;
  let activePlayerAbortVideoId = '';

  function isCurrentTrack(seq: number): boolean {
    return seq === activeTrackSeq;
  }

  function isManualVideoActiveFor(videoId: string, altVideoId = ''): boolean {
    if (!manualVideoId) return false;
    return (
      manualVideoId === videoId ||
      (Boolean(altVideoId) && manualVideoId === altVideoId) ||
      atvToOmvMap.get(videoId) === manualVideoId ||
      omvToAtvMap.get(videoId) === manualVideoId
    );
  }

  const domSync = createDomSync({
    getActiveTrackSeq: () => activeTrackSeq,
    getLatestRequestedAtv: () => latestRequestedAtv,
    isManualVideoActiveFor
  });

  const prefetcher = createPrefetcher({
    getActiveTrackSeq: () => activeTrackSeq
  });

  function refreshLact(): void {
    try {
      window._lact = Date.now();
    } catch {
      // Ignore _lact errors
    }
  }

  function syncLactHeartbeat(active: boolean): void {
    if (active) {
      refreshLact();
      if (lactTimer === null && typeof setInterval === 'function') {
        lactTimer = setInterval(refreshLact, LACT_REFRESH_INTERVAL_MS);
      }
    } else if (lactTimer !== null) {
      if (typeof clearInterval === 'function') {
        clearInterval(lactTimer);
      }
      lactTimer = null;
    }
  }

  function beginActiveTrack(origVideoId: string): { seq: number; signal?: AbortSignal } {
    prefetcher.cancelNextPrefetch();
    const seq = ++activeTrackSeq;
    if (
      activePlayerAbortController &&
      activePlayerAbortVideoId &&
      activePlayerAbortVideoId !== origVideoId
    ) {
      try {
        activePlayerAbortController.abort();
      } catch {
        // Ignore abort errors
      }
      activePlayerAbortController = null;
      activePlayerAbortVideoId = '';
    }
    if (lastRedirectedOmv && lastRedirectedOmv !== origVideoId) {
      lastRedirectedOmv = '';
      lastRedirectTime = 0;
    }
    if (
      manualVideoId &&
      manualVideoId !== origVideoId &&
      omvToAtvMap.get(origVideoId) !== manualVideoId &&
      atvToOmvMap.get(origVideoId) !== manualVideoId
    ) {
      manualVideoId = '';
    }
    latestRequestedOmv = origVideoId;
    if (typeof AbortController === 'function') {
      activePlayerAbortController = new AbortController();
      activePlayerAbortVideoId = origVideoId;
      return { seq, signal: activePlayerAbortController.signal };
    }
    return { seq };
  }

  async function scheduleLateRedirect(
    resolvePromise: Promise<boolean>,
    omvId: string,
    expectedSeq: number
  ): Promise<void> {
    try {
      const found = await resolvePromise;
      if (!found || !isCurrentTrack(expectedSeq)) return;
      const lateAtv = omvToAtvMap.get(omvId);
      if (!lateAtv) return;
      const moviePlayer = document.getElementById('movie_player') as YtmMoviePlayer | null;
      const rawTime =
        typeof moviePlayer?.getCurrentTime === 'function'
          ? Number(moviePlayer.getCurrentTime())
          : 0;
      const isActivelyPlaying =
        typeof moviePlayer?.getPlayerState === 'function' &&
        moviePlayer.getPlayerState() === 1;
      if (isActivelyPlaying && Number.isFinite(rawTime) && rawTime > LATE_REDIRECT_MAX_PLAYED_SEC) {
        debugLog('inject', 'skipping late mid-song redirect; cached for next play', {
          omvId,
          atvId: lateAtv,
          rawTime
        });
        domSync.syncDomCoverArt(omvId);
        return;
      }
      redirectPlayerToAtv({
        omvId,
        atvId: lateAtv,
        expectedSeq
      });
    } catch {
      // Ignore late resolve errors
    }
  }

  async function pairVlInBackground(
    vlPromise: Promise<YtmTrackMeta[]>,
    tracks: YtmTrackMeta[]
  ): Promise<void> {
    try {
      const vlTracks = await vlPromise;
      pairAndRememberTracks(tracks, vlTracks);
    } catch {
      // Ignore background pairing errors
    }
  }

  interface YoutubeiRequestBody {
    videoId?: string;
    playlistId?: string;
    browseId?: string;
    continuation?: string;
    context?: unknown;
    [key: string]: unknown;
  }

  function emitSwapState(
    pending: boolean,
    videoId = '',
    isAtv?: boolean,
    noAtv?: boolean
  ): void {
    try {
      const vid = String(videoId || '');
      const resolvedIsAtv =
        typeof isAtv === 'boolean'
          ? isAtv
          : Boolean(!pending && vid && (atvToOmvMap.has(vid) || knownAtvSet.has(vid)));
      const resolvedNoAtv =
        typeof noAtv === 'boolean'
          ? noAtv
          : Boolean(!pending && vid && !resolvedIsAtv && noAtvSet.has(vid));
      window.dispatchEvent(
        new CustomEvent('ytm-lite-swap-state', {
          detail: {
            pending: Boolean(pending),
            videoId: vid,
            isAtv: resolvedIsAtv,
            noAtv: resolvedNoAtv
          }
        })
      );
    } catch {
      // Ignore event errors
    }
  }

  function redirectPlayerToAtv({
    omvId,
    atvId,
    expectedSeq = 0
  }: {
    omvId: string;
    atvId: string;
    expectedSeq?: number;
  }): void {
    if (!isEnabled() || !atvId) return;
    if (expectedSeq && expectedSeq !== activeTrackSeq) return;
    if (isManualVideoActiveFor(omvId, atvId)) return;

    const moviePlayer = document.getElementById('movie_player') as YtmMoviePlayer | null;
    const currentVideoId = domSync.getCurrentMoviePlayerVideoId();

    if (currentVideoId === atvId) {
      domSync.syncDomCoverArt(atvId);
      return;
    }
    if (wasRecentlyLoadedAsAtv(omvId, atvId)) {
      domSync.syncDomCoverArt(atvId);
      return;
    }
    if (!currentVideoId) {
      if (!omvId || omvId !== latestRequestedOmv) return;
    } else if (omvId && currentVideoId !== omvId) {
      return;
    }

    const now = Date.now();
    if (omvId === lastRedirectedOmv && now - lastRedirectTime < 2500) {
      return;
    }

    lastRedirectedOmv = omvId;
    lastRedirectTime = now;
    latestRequestedAtv = atvId;

    const avToggle = document.querySelector('ytmusic-av-toggle');
    if (
      avToggle &&
      !avToggle.hasAttribute('toggle-disabled') &&
      avToggle.getAttribute('playback-mode') === 'OMV_PREFERRED'
    ) {
      const songBtn = avToggle.querySelector<HTMLElement>('.song-button');
      if (
        songBtn &&
        !songBtn.hasAttribute('disabled') &&
        songBtn.getAttribute('aria-disabled') !== 'true'
      ) {
        songBtn.click();
        return;
      }
    }

    if (moviePlayer && typeof moviePlayer.loadVideoById === 'function') {
      try {
        const rawTime =
          typeof moviePlayer.getCurrentTime === 'function'
            ? Number(moviePlayer.getCurrentTime())
            : 0;
        const startSeconds =
          Number.isFinite(rawTime) && rawTime > 0.25 && rawTime < 60
            ? Math.round(rawTime * 10) / 10
            : 0;
        const isPaused =
          typeof moviePlayer.getPlayerState === 'function' &&
          moviePlayer.getPlayerState() === 2;
        const loadFn =
          isPaused && typeof moviePlayer.cueVideoById === 'function'
            ? moviePlayer.cueVideoById
            : moviePlayer.loadVideoById;
        markPlayerRequest(atvId, omvId);
        if (startSeconds > 0) {
          loadFn.call(moviePlayer, { videoId: atvId, startSeconds });
        } else {
          loadFn.call(moviePlayer, atvId);
        }
        emitSwapState(false, atvId);
        domSync.scheduleCoverSync(atvId, 150);
      } catch {
        // Ignore
      }
    }
  }

  function getRequestUrl(input: RequestInfo | URL): string {
    if (typeof input === 'string') return input;
    if (input instanceof URL) return input.href;
    if (input && typeof input.url === 'string') return input.url;
    return '';
  }

  async function decodeBytesToText(bytes: Uint8Array): Promise<string> {
    if (!bytes || bytes.byteLength === 0) return '';
    if (
      bytes.byteLength >= 2 &&
      bytes[0] === 0x1f &&
      bytes[1] === 0x8b &&
      typeof DecompressionStream === 'function'
    ) {
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      const ds = new Blob([copy]).stream().pipeThrough(new DecompressionStream('gzip'));
      return new Response(ds).text();
    }
    return new TextDecoder().decode(bytes);
  }

  async function readRequestBodyObj(
    input: RequestInfo | URL,
    init?: RequestInit
  ): Promise<YoutubeiRequestBody | null> {
    try {
      let bodyText: string | null = null;
      if (init && typeof init.body === 'string') {
        bodyText = init.body;
      } else if (init && init.body instanceof ArrayBuffer) {
        bodyText = await decodeBytesToText(new Uint8Array(init.body));
      } else if (init && ArrayBuffer.isView(init.body)) {
        bodyText = await decodeBytesToText(
          new Uint8Array(init.body.buffer, init.body.byteOffset, init.body.byteLength)
        );
      } else if (init && init.body instanceof Blob) {
        bodyText = await decodeBytesToText(new Uint8Array(await init.body.arrayBuffer()));
      } else if (input instanceof Request) {
        const buf = await input.clone().arrayBuffer();
        bodyText = await decodeBytesToText(new Uint8Array(buf));
      }
      return bodyText ? (JSON.parse(bodyText) as YoutubeiRequestBody) : null;
    } catch {
      return null;
    }
  }

  function replaceRequestBody(
    input: RequestInfo | URL,
    init: RequestInit | undefined,
    bodyObj: YoutubeiRequestBody
  ): { input: RequestInfo | URL; init: RequestInit | undefined } {
    const newBody = JSON.stringify(bodyObj);
    if (init && init.body !== undefined) {
      const headers = new Headers(
        init.headers || (input instanceof Request ? input.headers : undefined)
      );
      headers.delete('content-encoding');
      headers.delete('content-length');
      return { input, init: { ...init, headers, body: newBody } };
    }
    if (input instanceof Request) {
      const headers = new Headers(input.headers);
      if (init?.headers) {
        new Headers(init.headers).forEach((val, key) => headers.set(key, val));
      }
      headers.delete('content-encoding');
      headers.delete('content-length');
      const nextInit: RequestInit = init ? { ...init, headers } : { headers };
      return { input: new Request(input, { ...nextInit, body: newBody }), init: undefined };
    }
    return { input, init };
  }

  function captureAuthHeadersFromFetch(
    input: RequestInfo | URL,
    init?: RequestInit
  ): void {
    try {
      const merged: Record<string, string> = {};
      const sources: Array<HeadersInit | null> = [
        input instanceof Request ? input.headers : null,
        init?.headers || null
      ];
      for (const src of sources) {
        if (!src) continue;
        if (src instanceof Headers) {
          src.forEach((val, key) => {
            merged[key.toLowerCase()] = val;
          });
        } else if (Array.isArray(src)) {
          for (const pair of src) {
            if (Array.isArray(pair) && pair[0] && pair[1]) {
              merged[String(pair[0]).toLowerCase()] = String(pair[1]);
            }
          }
        } else if (typeof src === 'object') {
          for (const [k, v] of Object.entries(src)) {
            if (typeof v === 'string' && v) {
              merged[k.toLowerCase()] = v;
            }
          }
        }
      }
      setAuthHeaders?.(merged);
    } catch {
      // Ignore header read errors
    }
  }

  async function resolvePreWaitPlayerSwap(
    origVid: string,
    knownMeta: YtmTrackMeta,
    sourceUrl: string,
    context: unknown,
    signal: AbortSignal | undefined,
    reqSeq: number
  ): Promise<{ mappedAtv: string; preWaitTimedOut: boolean }> {
    let mappedAtv = '';
    let preWaitTimedOut = false;
    pendingPlayerSwaps.add(origVid);
    emitSwapState(true, origVid);
    try {
      const resolvePromise = resolveTrack(knownMeta, sourceUrl, context, {
        signal: signal || null
      });
      const { timedOut } = await waitForResolve(resolvePromise, PLAYER_RESOLVE_TIMEOUT_MS);
      mappedAtv = omvToAtvMap.get(origVid) || '';
      if (timedOut && !mappedAtv && isCurrentTrack(reqSeq)) {
        preWaitTimedOut = true;
        void scheduleLateRedirect(resolvePromise, origVid, reqSeq);
      }
    } finally {
      pendingPlayerSwaps.delete(origVid);
      if (isCurrentTrack(reqSeq)) {
        emitSwapState(false, mappedAtv || origVid);
      }
    }
    return { mappedAtv, preWaitTimedOut };
  }

  async function resolveColdPlayerResponse(
    playerData: YtmPlayerData | null | undefined,
    origVid: string,
    sourceUrl: string,
    context: unknown,
    signal: AbortSignal | undefined,
    reqSeq: number
  ): Promise<{ resolvedAtv: string; timedOut: boolean; isAtv: boolean; noAtv: boolean }> {
    const parsedPlayerTrack = extractTrackFromPlayerData(playerData, origVid);
    if (parsedPlayerTrack?.musicVideoType === 'MUSIC_VIDEO_TYPE_ATV') {
      registerTracksMetadata([parsedPlayerTrack]);
      if (isCurrentTrack(reqSeq)) {
        latestRequestedAtv = origVid;
        domSync.scheduleCoverSync(origVid, 120);
      }
      return { resolvedAtv: '', timedOut: false, isAtv: true, noAtv: false };
    }
    const knownMeta = knownOmvMeta.get(origVid);
    const resolvedTrackInput =
      knownMeta?.artistBrowseId && parsedPlayerTrack
        ? {
            ...parsedPlayerTrack,
            artist: knownMeta.artist || parsedPlayerTrack.artist,
            artistBrowseId: knownMeta.artistBrowseId,
            lowConfidenceAuthor: false
          }
        : parsedPlayerTrack;
    if (!isCurrentTrack(reqSeq)) {
      return { resolvedAtv: '', timedOut: false, isAtv: false, noAtv: false };
    }
    if (!resolvedTrackInput || !canAttemptResolve(resolvedTrackInput)) {
      return { resolvedAtv: '', timedOut: false, isAtv: false, noAtv: true };
    }
    const resolvePromise = resolveTrack(
      resolvedTrackInput,
      sourceUrl,
      context,
      { signal: signal || null }
    );
    const { timedOut } = await waitForResolve(
      resolvePromise,
      COLD_PLAYER_RESOLVE_TIMEOUT_MS
    );
    if (!isCurrentTrack(reqSeq)) {
      return { resolvedAtv: '', timedOut: false, isAtv: false, noAtv: false };
    }
    const resolvedAtv = omvToAtvMap.get(origVid) || '';
    if (!resolvedAtv && timedOut) {
      void scheduleLateRedirect(resolvePromise, origVid, reqSeq);
    }
    return {
      resolvedAtv,
      timedOut,
      isAtv: false,
      noAtv: !resolvedAtv && !timedOut
    };
  }

  window.fetch = async function ytmLiteFetch(
    this: Window,
    input: RequestInfo | URL,
    init?: RequestInit
  ): Promise<Response> {
    const url = getRequestUrl(input);
    const isPlayerReq = url.includes('/youtubei/v1/player');

    if (!isEnabled()) {
      if (isDisableStillWatchingEnabled() && isPlayerReq) {
        const res = await originalFetch.call(this, input, init);
        return stripYouThereFromPlayerResponse(res);
      }
      return originalFetch.call(this, input, init);
    }

    const isNextReq =
      url.includes('/youtubei/v1/next') ||
      url.includes('/youtubei/v1/music/get_queue');
    const isBrowseReq = url.includes('/youtubei/v1/browse');
    const isSearchReq = url.includes('/youtubei/v1/search');

    if (!isPlayerReq && !isNextReq && !isBrowseReq && !isSearchReq) {
      return originalFetch.call(this, input, init);
    }

    captureAuthHeadersFromFetch(input, init);

    if (isSearchReq) {
      const searchRes = await originalFetch.call(this, input, init);
      if (searchRes.ok) {
        (async () => {
          try {
            const searchJson: unknown = await searchRes.clone().json();
            registerTracksMetadata(extractResponsiveItems(searchJson));
          } catch {
            // Ignore parse errors
          }
        })();
      }
      return searchRes;
    }

    let nextInput = input;
    let nextInit = init;
    const reqBody = await readRequestBodyObj(input, init);
    const origPlayerVideoId = isPlayerReq ? reqBody?.videoId || '' : '';
    let playerRetryInput: RequestInfo | URL | null = null;
    let playerReqSeq = 0;
    let playerAbortSignal: AbortSignal | undefined;
    let preWaitTimedOut = false;

    if (isPlayerReq && origPlayerVideoId) {
      domSync.bindReactiveCoverSync();
      const trackCtx = beginActiveTrack(origPlayerVideoId);
      playerReqSeq = trackCtx.seq;
      playerAbortSignal = trackCtx.signal;

      if (isManualVideoActiveFor(origPlayerVideoId)) {
        latestRequestedAtv = '';
        markPlayerRequest(origPlayerVideoId, '');
        emitSwapState(false, origPlayerVideoId);
        const manualRes = await originalFetch.call(this, nextInput, nextInit);
        return stripYouThereFromPlayerResponse(manualRes);
      }

      let mappedAtv = omvToAtvMap.get(origPlayerVideoId) || '';
      const knownMeta = knownOmvMeta.get(origPlayerVideoId);
      const knownUnresolvable = Boolean(
        !mappedAtv &&
          knownMeta &&
          !knownAtvSet.has(origPlayerVideoId) &&
          !canAttemptResolve(knownMeta)
      );
      if (
        !mappedAtv &&
        !noAtvSet.has(origPlayerVideoId) &&
        knownMeta &&
        canAttemptResolve(knownMeta)
      ) {
        const preWait = await resolvePreWaitPlayerSwap(
          origPlayerVideoId,
          knownMeta,
          url,
          reqBody?.context,
          playerAbortSignal,
          playerReqSeq
        );
        mappedAtv = preWait.mappedAtv;
        preWaitTimedOut = preWait.preWaitTimedOut;
      }

      if (!isCurrentTrack(playerReqSeq)) {
        return originalFetch.call(this, nextInput, nextInit);
      }

      if (mappedAtv) {
        latestRequestedAtv = mappedAtv;
        if (reqBody) {
          reqBody.videoId = mappedAtv;
          const replaced = replaceRequestBody(nextInput, nextInit, reqBody);
          nextInput = replaced.input;
          nextInit = replaced.init;
        }
        markPlayerRequest(mappedAtv, origPlayerVideoId);
        emitSwapState(false, mappedAtv);
        domSync.scheduleCoverSync(mappedAtv, 120);
        prefetcher.scheduleQueuePrefetchForActiveTrack(origPlayerVideoId);
      } else {
        latestRequestedAtv = knownAtvSet.has(origPlayerVideoId) ? origPlayerVideoId : '';
        markPlayerRequest(origPlayerVideoId, '');
        if (knownUnresolvable) {
          emitSwapState(false, origPlayerVideoId, false, true);
        } else if (
          !preWaitTimedOut &&
          !noAtvSet.has(origPlayerVideoId) &&
          !knownAtvSet.has(origPlayerVideoId)
        ) {
          pendingPlayerSwaps.add(origPlayerVideoId);
          emitSwapState(true, origPlayerVideoId);
          playerRetryInput = input instanceof Request ? input.clone() : input;
        } else {
          emitSwapState(false, origPlayerVideoId);
        }
      }
    }

    if (isNextReq && reqBody?.videoId && reqBody?.playlistId) {
      const originalOmv = atvToOmvMap.get(reqBody.videoId);
      if (originalOmv) {
        reqBody.videoId = originalOmv;
        const replaced = replaceRequestBody(nextInput, nextInit, reqBody);
        nextInput = replaced.input;
        nextInit = replaced.init;
      }
    }

    let response: Response;
    try {
      response = await originalFetch.call(this, nextInput, nextInit);
    } catch (err) {
      if (origPlayerVideoId) {
        pendingPlayerSwaps.delete(origPlayerVideoId);
        if (isCurrentTrack(playerReqSeq)) {
          emitSwapState(false, origPlayerVideoId);
        }
      }
      throw err;
    }

    if (!response.ok) {
      if (origPlayerVideoId) {
        pendingPlayerSwaps.delete(origPlayerVideoId);
        if (isCurrentTrack(playerReqSeq)) {
          emitSwapState(false, origPlayerVideoId);
        }
      }
      return response;
    }

    if (isPlayerReq) {
      let coldIsAtv: boolean | undefined;
      let coldNoAtv: boolean | undefined;
      try {
        if (
          playerRetryInput &&
          origPlayerVideoId &&
          isCurrentTrack(playerReqSeq) &&
          !omvToAtvMap.has(origPlayerVideoId)
        ) {
          const playerData = (await response.clone().json()) as YtmPlayerData;
          const coldResult = await resolveColdPlayerResponse(
            playerData,
            origPlayerVideoId,
            url,
            reqBody?.context,
            playerAbortSignal,
            playerReqSeq
          );
          coldIsAtv = coldResult.isAtv;
          coldNoAtv = coldResult.noAtv;
          if (!isCurrentTrack(playerReqSeq)) {
            return response;
          }
          if (coldResult.resolvedAtv && reqBody) {
            const retryBody: YoutubeiRequestBody = {
              ...reqBody,
              videoId: coldResult.resolvedAtv
            };
            const replaced = replaceRequestBody(playerRetryInput, init, retryBody);
            const atvResponse = await originalFetch.call(
              this,
              replaced.input,
              replaced.init
            );
            if (atvResponse.ok && isCurrentTrack(playerReqSeq)) {
              latestRequestedAtv = coldResult.resolvedAtv;
              markPlayerRequest(coldResult.resolvedAtv, origPlayerVideoId);
              emitSwapState(false, coldResult.resolvedAtv, true, false);
              domSync.scheduleCoverSync(coldResult.resolvedAtv, 120);
              prefetcher.scheduleQueuePrefetchForActiveTrack(origPlayerVideoId);
              return stripYouThereFromPlayerResponse(atvResponse);
            }
          }
        }
      } catch (err) {
        debugLog('inject', '/player intercept error; falling back', origPlayerVideoId, err);
      } finally {
        if (origPlayerVideoId) {
          pendingPlayerSwaps.delete(origPlayerVideoId);
          if (isCurrentTrack(playerReqSeq)) {
            emitSwapState(
              false,
              omvToAtvMap.get(origPlayerVideoId) || origPlayerVideoId,
              coldIsAtv,
              coldNoAtv
            );
            prefetcher.scheduleQueuePrefetchForActiveTrack(origPlayerVideoId);
          }
        }
      }

      return stripYouThereFromPlayerResponse(response);
    }

    try {
      const data: unknown = await response.clone().json();

      if (isBrowseReq) {
        const browseId = reqBody?.browseId || '';
        if (!browseId.startsWith('VLOLAK5uy_')) {
          const items = extractResponsiveItems(data);
          registerTracksMetadata(items);
          const olakTrack = items.find(
            (t) =>
              Boolean(t.playlistId?.startsWith('OLAK5uy_')) &&
              t.musicVideoType !== 'MUSIC_VIDEO_TYPE_ATV'
          );
          if (olakTrack?.playlistId) {
            const vlPromise = fetchVlAlbumTracks(
              olakTrack.playlistId,
              url,
              reqBody?.context
            );
            const vlWait = await waitForResolve(vlPromise, BROWSE_VL_WAIT_MS);
            if (!vlWait.timedOut) {
              pairAndRememberTracks(items, await vlPromise);
            } else {
              void pairVlInBackground(vlPromise, items);
            }
          }
        }
        if (omvToAtvMap.size === 0 && videoThumbMap.size === 0) {
          return response;
        }
      }

      const nextReqSeq = activeTrackSeq;
      if (isNextReq) {
        collectCounterpartMappings(data);

        const panelItems = extractPlaylistPanelItems(data);
        registerTracksMetadata(panelItems);
        prefetcher.updateActiveQueue(panelItems, url, reqBody?.context);

        const olakPlaylistId =
          (typeof reqBody?.playlistId === 'string' &&
          reqBody.playlistId.startsWith('OLAK5uy_')
            ? reqBody.playlistId
            : panelItems.find((t) => t.playlistId?.startsWith('OLAK5uy_'))
                ?.playlistId) || '';

        const nextDeadline = Date.now() + NEXT_RESOLVE_TIMEOUT_MS;

        if (
          olakPlaylistId &&
          panelItems.some((t) => t.musicVideoType !== 'MUSIC_VIDEO_TYPE_ATV')
        ) {
          const vlPromise = fetchVlAlbumTracks(
            olakPlaylistId,
            url,
            reqBody?.context
          );
          const vlWait = await waitForResolve(
            vlPromise,
            Math.max(0, nextDeadline - Date.now())
          );
          if (!vlWait.timedOut) {
            pairAndRememberTracks(panelItems, await vlPromise);
          } else {
            void pairVlInBackground(vlPromise, panelItems);
          }
        }

        const selectedItem = panelItems.find((t) => t.selected) || panelItems[0];
        if (selectedItem?.videoId) {
          if (
            isCurrentTrack(nextReqSeq) &&
            !isManualVideoActiveFor(selectedItem.videoId) &&
            canAttemptResolve(selectedItem) &&
            !omvToAtvMap.has(selectedItem.videoId) &&
            !noAtvSet.has(selectedItem.videoId)
          ) {
            const selectedPromise = resolveTrack(selectedItem, url, reqBody?.context);
            const remainingMs = Math.max(0, nextDeadline - Date.now());
            const selectedWait =
              remainingMs > 0
                ? await waitForResolve(selectedPromise, remainingMs)
                : { resolved: false, timedOut: true };
            if (selectedWait.timedOut && !omvToAtvMap.has(selectedItem.videoId)) {
              void scheduleLateRedirect(selectedPromise, selectedItem.videoId, nextReqSeq);
            }
          }
        }

        if (isCurrentTrack(nextReqSeq)) {
          prefetcher.scheduleNextTrackPrefetch(
            panelItems,
            url,
            reqBody?.context,
            selectedItem?.videoId || ''
          );
        }
      }

      const { modified, activeSwap } = rewritePayloadToAtv(data);

      if (isNextReq && isCurrentTrack(nextReqSeq)) {
        if (activeSwap) {
          const swap = activeSwap;
          if (wasRecentlyLoadedAsAtv(swap.omvId, swap.atvId)) {
            domSync.scheduleCoverSync(swap.atvId, 120);
          } else {
            setTimeout(
              () =>
                redirectPlayerToAtv({
                  ...swap,
                  expectedSeq: nextReqSeq
                }),
              0
            );
          }
        } else {
          const currentVid = new URLSearchParams(window.location.search).get('v');
          if (currentVid && videoThumbMap.has(currentVid)) {
            domSync.scheduleCoverSync(currentVid, 120);
          }
        }
      }

      if (!modified) {
        return response;
      }

      const headers = new Headers(response.headers);
      headers.delete('content-length');
      headers.delete('content-encoding');

      return new Response(JSON.stringify(data), {
        status: response.status,
        statusText: response.statusText,
        headers
      });
    } catch {
      return response;
    }
  };

  const originalXhrOpen = XMLHttpRequest.prototype.open;
  const originalXhrSetRequestHeader = XMLHttpRequest.prototype.setRequestHeader;
  const originalXhrSend = XMLHttpRequest.prototype.send;

  XMLHttpRequest.prototype.open = function ytmLiteXhrOpen(
    this: XMLHttpRequest,
    method: string,
    url: string | URL,
    asyncFlag?: boolean,
    username?: string | null,
    password?: string | null
  ): void {
    try {
      const urlStr = typeof url === 'string' ? url : String(url || '');
      this.__ytmSeq = (this.__ytmSeq || 0) + 1;
      this.__ytmLite = {
        method: String(method || '').toUpperCase(),
        url: urlStr,
        async: asyncFlag !== false,
        seq: this.__ytmSeq,
        headers: {}
      };
    } catch {
      this.__ytmLite = null;
    }
    Reflect.apply(originalXhrOpen, this, arguments);
  };

  XMLHttpRequest.prototype.setRequestHeader = function ytmLiteXhrSetHeader(
    this: XMLHttpRequest,
    name: string,
    value: string
  ): void {
    try {
      if (this.__ytmLite?.headers && name && typeof value === 'string') {
        this.__ytmLite.headers[String(name).toLowerCase()] = value;
      }
    } catch {
      // Ignore header tracking errors
    }
    originalXhrSetRequestHeader.call(this, name, value);
  };

  XMLHttpRequest.prototype.send = function ytmLiteXhrSend(
    this: XMLHttpRequest,
    body?: Document | XMLHttpRequestBodyInit | null
  ): void {
    const meta = this.__ytmLite;
    if (!isEnabled() || !meta || !meta.async || typeof body !== 'string') {
      originalXhrSend.call(this, body);
      return;
    }

    const url = meta.url;
    const isPlayerReq = url.includes('/youtubei/v1/player');
    const isNextReq =
      url.includes('/youtubei/v1/next') ||
      url.includes('/youtubei/v1/music/get_queue');

    if (!isPlayerReq && !isNextReq) {
      originalXhrSend.call(this, body);
      return;
    }

    if (meta.headers) {
      setAuthHeaders?.(meta.headers);
    }

    let reqBody: YoutubeiRequestBody | null = null;
    try {
      reqBody = JSON.parse(body) as YoutubeiRequestBody;
    } catch {
      originalXhrSend.call(this, body);
      return;
    }

    if (isPlayerReq && reqBody?.videoId) {
      domSync.bindReactiveCoverSync();
      const origVid = reqBody.videoId;
      const trackCtx = beginActiveTrack(origVid);
      const xhrReqSeq = trackCtx.seq;
      const xhrAbortSignal = trackCtx.signal;
      const absUrl = url.startsWith('http')
        ? url
        : `${window.location.origin}${url.startsWith('/') ? '' : '/'}${url}`;

      if (isManualVideoActiveFor(origVid)) {
        latestRequestedAtv = '';
        markPlayerRequest(origVid, '');
        emitSwapState(false, origVid);
        originalXhrSend.call(this, body);
        return;
      }

      const mappedAtv = omvToAtvMap.get(origVid);
      if (mappedAtv) {
        latestRequestedAtv = mappedAtv;
        reqBody.videoId = mappedAtv;
        markPlayerRequest(mappedAtv, origVid);
        emitSwapState(false, mappedAtv);
        domSync.scheduleCoverSync(mappedAtv, 120);
        prefetcher.scheduleQueuePrefetchForActiveTrack(origVid);
        originalXhrSend.call(this, JSON.stringify(reqBody));
        return;
      }

      const knownMeta = knownOmvMeta.get(origVid);
      const knownUnresolvable = Boolean(
        knownMeta && !knownAtvSet.has(origVid) && !canAttemptResolve(knownMeta)
      );
      if (!noAtvSet.has(origVid) && canAttemptResolve(knownMeta) && knownMeta) {
        const xhr = this;
        const seq = meta.seq;
        (async () => {
          try {
            const { mappedAtv: resolvedAtv, preWaitTimedOut } =
              await resolvePreWaitPlayerSwap(
                origVid,
                knownMeta,
                absUrl,
                reqBody?.context,
                xhrAbortSignal,
                xhrReqSeq
              );
            if (xhr.__ytmSeq !== seq || xhr.readyState !== XMLHttpRequest.OPENED) return;
            if (resolvedAtv && reqBody && isCurrentTrack(xhrReqSeq)) {
              latestRequestedAtv = resolvedAtv;
              reqBody.videoId = resolvedAtv;
              markPlayerRequest(resolvedAtv, origVid);
              domSync.scheduleCoverSync(resolvedAtv, 120);
              prefetcher.scheduleQueuePrefetchForActiveTrack(origVid);
              originalXhrSend.call(xhr, JSON.stringify(reqBody));
            } else {
              markPlayerRequest(origVid, '');
              originalXhrSend.call(xhr, body);
              if (preWaitTimedOut && isCurrentTrack(xhrReqSeq)) {
                // Late redirect already scheduled inside resolvePreWaitPlayerSwap
              }
            }
          } catch {
            if (xhr.__ytmSeq === seq && xhr.readyState === XMLHttpRequest.OPENED) {
              markPlayerRequest(origVid, '');
              originalXhrSend.call(xhr, body);
            }
          }
        })();
        return;
      }

      latestRequestedAtv = knownAtvSet.has(origVid) ? origVid : '';
      markPlayerRequest(origVid, '');

      if (knownUnresolvable) {
        emitSwapState(false, origVid, false, true);
      } else if (!noAtvSet.has(origVid) && !knownAtvSet.has(origVid)) {
        const xhr = this;
        let coldDone = false;
        const finishColdSwap = (
          finalVid: string,
          isAtv?: boolean,
          noAtv?: boolean
        ): void => {
          if (coldDone) return;
          coldDone = true;
          pendingPlayerSwaps.delete(origVid);
          if (isCurrentTrack(xhrReqSeq)) {
            emitSwapState(false, finalVid || origVid, isAtv, noAtv);
          }
        };
        pendingPlayerSwaps.add(origVid);
        emitSwapState(true, origVid);
        xhr.addEventListener('error', () => finishColdSwap(origVid), { once: true });
        xhr.addEventListener('abort', () => finishColdSwap(origVid), { once: true });
        xhr.addEventListener('load', async () => {
          if (!isEnabled() || !isCurrentTrack(xhrReqSeq)) {
            finishColdSwap(origVid);
            return;
          }
          let finalVid = origVid;
          let coldIsAtv: boolean | undefined;
          let coldNoAtv: boolean | undefined;
          try {
            const text =
              xhr.responseType === '' || xhr.responseType === 'text'
                ? xhr.responseText
                : '';
            const playerData = (
              xhr.responseType === 'json'
                ? xhr.response
                : text
                  ? JSON.parse(text)
                  : null
            ) as YtmPlayerData | null;
            const coldResult = await resolveColdPlayerResponse(
              playerData,
              origVid,
              absUrl,
              reqBody?.context,
              xhrAbortSignal,
              xhrReqSeq
            );
            coldIsAtv = coldResult.isAtv;
            coldNoAtv = coldResult.noAtv;
            if (coldResult.resolvedAtv && isCurrentTrack(xhrReqSeq)) {
              finalVid = coldResult.resolvedAtv;
              coldIsAtv = true;
              coldNoAtv = false;
              redirectPlayerToAtv({
                omvId: origVid,
                atvId: coldResult.resolvedAtv,
                expectedSeq: xhrReqSeq
              });
            }
            if (isCurrentTrack(xhrReqSeq)) {
              prefetcher.scheduleQueuePrefetchForActiveTrack(origVid);
            }
          } catch (err) {
            debugLog('inject', 'cold XHR /player parse error', origVid, err);
          } finally {
            finishColdSwap(finalVid, coldIsAtv, coldNoAtv);
          }
        });
      } else {
        emitSwapState(false, origVid);
      }

      originalXhrSend.call(this, body);
      return;
    }

    if (isNextReq && reqBody?.videoId && reqBody?.playlistId) {
      const originalOmv = atvToOmvMap.get(reqBody.videoId);
      if (originalOmv) {
        reqBody.videoId = originalOmv;
        originalXhrSend.call(this, JSON.stringify(reqBody));
        return;
      }
    }

    originalXhrSend.call(this, body);
  };

  const processedInitialEntries = new WeakSet<object>();

  interface InitialDataEntry {
    path?: unknown;
    data?: unknown;
  }

  function processInitialDataEntry(entry: unknown): unknown {
    if (!isEnabled() || !entry || typeof entry !== 'object') return entry;
    if (processedInitialEntries.has(entry)) return entry;
    processedInitialEntries.add(entry);

    const typedEntry = entry as InitialDataEntry;
    const path = String(typedEntry.path || '');
    if (!path.includes('/browse') && !path.includes('/next')) return entry;

    try {
      const isString = typeof typedEntry.data === 'string';
      const parsed: unknown = isString
        ? JSON.parse(typedEntry.data as string)
        : typedEntry.data;
      if (!parsed || typeof parsed !== 'object') return entry;

      collectCounterpartMappings(parsed);
      const responsiveItems = extractResponsiveItems(parsed);
      const panelItems = extractPlaylistPanelItems(parsed);
      const allItems = [...responsiveItems, ...panelItems];
      registerTracksMetadata(allItems);
      if (panelItems.length > 0) {
        prefetcher.updateActiveQueue(
          panelItems,
          `${window.location.origin}/youtubei/v1/search?prettyPrint=false`
        );
      }

      const { modified } = rewritePayloadToAtv(parsed);
      if (modified && isString) {
        typedEntry.data = JSON.stringify(parsed);
      }
    } catch {
      // Ignore parse errors
    }
    return entry;
  }

  function processInitialDataList(list: unknown): void {
    if (!Array.isArray(list)) return;
    for (let i = 0; i < list.length; i++) {
      processInitialDataEntry(list[i]);
    }
  }

  function installInitialDataHook(): void {
    function wrapYtcfgSet(cfg: YtmCfg | undefined): void {
      if (!cfg || typeof cfg !== 'object' || cfg.__ytmLiteSetHooked) return;
      cfg.__ytmLiteSetHooked = true;

      const prevSetDesc = Object.getOwnPropertyDescriptor(cfg, 'set');
      const prevSetGet = prevSetDesc?.get;
      const prevSetSet = prevSetDesc?.set;
      let origSet = typeof cfg.set === 'function' ? cfg.set : undefined;
      function wrappedSet(this: unknown, ...args: unknown[]): unknown {
        try {
          const first = args[0] as { YTMUSIC_INITIAL_DATA?: unknown } | string | undefined;
          if (first && typeof first === 'object' && Array.isArray(first.YTMUSIC_INITIAL_DATA)) {
            processInitialDataList(first.YTMUSIC_INITIAL_DATA);
          } else if (first === 'YTMUSIC_INITIAL_DATA' && Array.isArray(args[1])) {
            processInitialDataList(args[1]);
          }
        } catch {
          // Ignore
        }
        const currentOrig = prevSetGet
          ? (prevSetGet.call(cfg) as ((...a: unknown[]) => unknown) | undefined)
          : origSet;
        const targetFn =
          typeof currentOrig === 'function' && currentOrig !== wrappedSet
            ? currentOrig
            : origSet;
        return targetFn ? targetFn.apply(this, args) : undefined;
      }

      if (!prevSetDesc || prevSetDesc.configurable !== false) {
        try {
          Object.defineProperty(cfg, 'set', {
            configurable: true,
            enumerable: true,
            get() {
              const cur = prevSetGet ? prevSetGet.call(cfg) : origSet;
              return typeof cur === 'function' ? wrappedSet : undefined;
            },
            set(fn: unknown) {
              if (fn === wrappedSet) return;
              if (prevSetSet) {
                prevSetSet.call(cfg, fn);
              }
              origSet = typeof fn === 'function' ? (fn as (...args: unknown[]) => unknown) : undefined;
            }
          });
        } catch {
          if (origSet) cfg.set = wrappedSet;
        }
      } else if (origSet && prevSetDesc.writable) {
        cfg.set = wrappedSet;
      }

      try {
        const existing = cfg.get?.('YTMUSIC_INITIAL_DATA');
        if (Array.isArray(existing)) processInitialDataList(existing);
      } catch {
        // Ignore
      }
    }

    const prevYtcfgDesc = Object.getOwnPropertyDescriptor(window, 'ytcfg');
    const prevYtcfgGet = prevYtcfgDesc?.get;
    const prevYtcfgSet = prevYtcfgDesc?.set;
    let backingYtcfg = window.ytcfg;
    if (backingYtcfg && typeof backingYtcfg === 'object') {
      wrapYtcfgSet(backingYtcfg);
    }

    if (!prevYtcfgDesc || prevYtcfgDesc.configurable !== false) {
      try {
        Object.defineProperty(window, 'ytcfg', {
          configurable: true,
          enumerable: true,
          get() {
            return prevYtcfgGet
              ? (prevYtcfgGet.call(window) as YtmCfg | undefined)
              : backingYtcfg;
          },
          set(val: YtmCfg | undefined) {
            if (prevYtcfgSet) {
              prevYtcfgSet.call(window, val);
            }
            backingYtcfg = val;
            const resolved = prevYtcfgGet
              ? (prevYtcfgGet.call(window) as YtmCfg | undefined)
              : val;
            if (resolved && typeof resolved === 'object') {
              wrapYtcfgSet(resolved);
            }
          }
        });
      } catch {
        // Fall through to DOMContentLoaded scan
      }
    }

    window.addEventListener(
      'DOMContentLoaded',
      () => {
        domSync.bindReactiveCoverSync();
        try {
          const list = window.ytcfg?.get?.('YTMUSIC_INITIAL_DATA');
          if (Array.isArray(list)) processInitialDataList(list);
        } catch {
          // Ignore
        }
      },
      { once: true }
    );
    window.addEventListener('yt-navigate-finish', () => {
      domSync.bindReactiveCoverSync();
    });
  }

  installInitialDataHook();
  prefetcher.installPointerPrefetch();
  syncLactHeartbeat(isDisableStillWatchingEnabled());

  window.addEventListener('ytm-lite-settings', (event: Event) => {
    const customEvent = event as CustomEvent<Partial<YtmLiteSettings> | undefined>;
    if (customEvent?.detail && typeof customEvent.detail.disableStillWatching === 'boolean') {
      syncLactHeartbeat(customEvent.detail.disableStillWatching);
    }
    if (customEvent?.detail && customEvent.detail.enabled === false) {
      prefetcher.reset();
      if (activePlayerAbortController) {
        try {
          activePlayerAbortController.abort();
        } catch {
          // Ignore abort errors
        }
        activePlayerAbortController = null;
        activePlayerAbortVideoId = '';
      }
      activeTrackSeq += 1;
      lastRedirectedOmv = '';
      latestRequestedOmv = '';
      latestRequestedAtv = '';
      manualVideoId = '';
      domSync.reset();
    }
  });

  window.addEventListener('ytm-lite-manual-video', (event: Event) => {
    const detail = (event as CustomEvent<{ videoId?: unknown } | undefined>)?.detail;
    manualVideoId = typeof detail?.videoId === 'string' ? detail.videoId : '';
    if (manualVideoId) {
      clearForcedAtvAttribute(document.querySelector('ytmusic-player'));
    }
  });
})();
