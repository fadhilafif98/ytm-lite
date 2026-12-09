import { debugLog } from '../shared/constants';
import {
  SKIP_WALK_KEYS,
  isResolvableNonAtvType,
  isLikelyLabelChannel,
  extractVariantTags,
  hasResidualQualifierConflict,
  normalizeTitle,
  normalizeArtist,
  parseTitleParts,
  extractResponsiveItems,
  matchArtistsScore,
  pickBestCandidateWithDiag,
  getMusicVideoType
} from './matcher';
import {
  omvToAtvMap,
  noAtvSet,
  trimMap,
  rememberMapping,
  markNoAtv,
  onCacheClear
} from './cache';

const SONGS_SEARCH_PARAMS = 'EgWKAQIIAWoKEAMQBBAJEAoQBQ%3D%3D';
  const MIN_MATCH_SCORE = 125;
  const MAX_RESOLVE_DURATION_SEC = 1200;
  const RATE_LIMIT_COOLDOWN_MS = 45_000;
  const SERVER_ERROR_COOLDOWN_MS = 10_000;
  const FORWARDED_HEADER_KEYS = [
    'authorization',
    'x-goog-authuser',
    'x-goog-visitor-id',
    'x-origin',
    'x-youtube-client-name',
    'x-youtube-client-version'
  ] as const;

  let rawFetch: typeof window.fetch = window.fetch;
  let capturedAuthHeaders: Record<string, string> = {};
  let backoffUntil = 0;
  const vlCache = new Map<string, Promise<{ ok: boolean; aborted?: boolean; items: YtmTrackMeta[] }>>();
  const artistSongsCache = new Map<string, Promise<{ ok: boolean; aborted?: boolean; items: YtmTrackMeta[] }>>();
  const searchCache = new Map<string, Promise<boolean>>();

  function getBackoffRemainingMs(): number {
    return Math.max(0, backoffUntil - Date.now());
  }

  function isBackingOff(): boolean {
    return Date.now() < backoffUntil;
  }

  function triggerBackoff(status: number, endpoint: string): void {
    if (status !== 429 && status < 500) return;
    const durationMs = status === 429 ? RATE_LIMIT_COOLDOWN_MS : SERVER_ERROR_COOLDOWN_MS;
    backoffUntil = Math.max(backoffUntil, Date.now() + durationMs);
    debugLog('resolver', `HTTP ${status} on ${endpoint}; backing off for ${durationMs}ms`);
  }

  onCacheClear(() => {
    vlCache.clear();
    artistSongsCache.clear();
    searchCache.clear();
    backoffUntil = 0;
  });

  function init({ originalFetch }: { originalFetch?: typeof window.fetch }): void {
    if (typeof originalFetch === 'function') {
      rawFetch = originalFetch;
    }
  }

  function setAuthHeaders(headers: Record<string, string>): void {
    if (!headers || typeof headers !== 'object') return;
    const next: Record<string, string> = { ...capturedAuthHeaders };
    for (const key of FORWARDED_HEADER_KEYS) {
      const val = headers[key];
      if (typeof val === 'string' && val) {
        next[key] = val;
      }
    }
    capturedAuthHeaders = next;
  }

  function buildRequestHeaders(): Record<string, string> {
    return {
      ...capturedAuthHeaders,
      'content-type': 'application/json'
    };
  }

  function getInnertubeContext(context?: unknown): unknown {
    if (context) return context;
    try {
      const cfgCtx = window.ytcfg?.get?.('INNERTUBE_CONTEXT');
      if (cfgCtx && typeof cfgCtx === 'object') return cfgCtx;
    } catch {
      // Ignore ytcfg access errors
    }
    // Last-resort fallback used only when window.ytcfg is unavailable; refresh periodically if InnerTube rejects older clientVersion values.
    return {
      client: {
        clientName: 'WEB_REMIX',
        clientVersion: '1.20261120.01.00'
      }
    };
  }

  function buildYoutubeiUrl(sourceUrl: string, endpoint: string): string {
    if (sourceUrl && sourceUrl.includes('/youtubei/v1/')) {
      return sourceUrl.replace(/\/youtubei\/v1\/[^?]+/, `/youtubei/v1/${endpoint}`);
    }
    return `${window.location.origin}/youtubei/v1/${endpoint}?prettyPrint=false`;
  }

  function collectCounterpartMappings(root: unknown): void {
    function walk(node: unknown): void {
      if (!node || typeof node !== 'object') return;
      if (Array.isArray(node)) {
        for (let i = 0; i < node.length; i++) walk(node[i]);
        return;
      }
      const rec = node as Record<string, unknown>;
      if (rec.playlistPanelVideoWrapperRenderer) {
        const wrapper = rec.playlistPanelVideoWrapperRenderer as YtmPlaylistPanelVideoWrapperRenderer;
        const primary = wrapper.primaryRenderer?.playlistPanelVideoRenderer;
        const counterparts = wrapper.counterpart;
        if (primary && Array.isArray(counterparts)) {
          const primaryType = getMusicVideoType(
            primary?.navigationEndpoint?.watchEndpoint
          );
          if (primaryType !== 'MUSIC_VIDEO_TYPE_ATV') {
            const atvEntry = counterparts.find((entry) => {
              const r = entry?.counterpartRenderer?.playlistPanelVideoRenderer;
              return (
                r &&
                getMusicVideoType(r?.navigationEndpoint?.watchEndpoint) ===
                  'MUSIC_VIDEO_TYPE_ATV'
              );
            });
            const atvRenderer =
              atvEntry?.counterpartRenderer?.playlistPanelVideoRenderer;
            if (
              primary.videoId &&
              atvRenderer?.videoId &&
              primary.videoId !== atvRenderer.videoId
            ) {
              debugLog('resolver', 'matched ATV', {
                source: 'counterpart',
                omvId: primary.videoId,
                atvId: atvRenderer.videoId
              });
              rememberMapping(
                primary.videoId,
                atvRenderer.videoId,
                atvRenderer?.thumbnail?.thumbnails
              );
            }
          }
        }
      }
      const keys = Object.keys(rec);
      for (let i = 0; i < keys.length; i++) {
        const key = keys[i];
        if (!SKIP_WALK_KEYS.has(key)) walk(rec[key]);
      }
    }
    walk(root);
  }

  function fetchBrowseAtvTracks(
    browseId: string,
    cacheMap: Map<string, Promise<{ ok: boolean; aborted?: boolean; items: YtmTrackMeta[] }>>,
    label: string,
    sourceUrl: string,
    context?: unknown,
    signal?: AbortSignal | null
  ): Promise<{ ok: boolean; aborted?: boolean; items: YtmTrackMeta[] }> {
    if (isBackingOff()) {
      return Promise.resolve({ ok: false, items: [] });
    }
    const cached = cacheMap.get(browseId);
    if (cached) {
      return cached;
    }

    const browseUrl = buildYoutubeiUrl(sourceUrl, 'browse');
    const promise = (async () => {
      try {
        const fetchOpts: RequestInit = {
          method: 'POST',
          credentials: 'include',
          headers: buildRequestHeaders(),
          body: JSON.stringify({
            context: getInnertubeContext(context),
            browseId
          })
        };
        if (signal) fetchOpts.signal = signal;
        const res = await rawFetch.call(window, browseUrl, fetchOpts);
        if (!res.ok) {
          triggerBackoff(res.status, label);
          cacheMap.delete(browseId);
          return { ok: false, items: [] };
        }
        const json: unknown = await res.json();
        return {
          ok: true,
          items: extractResponsiveItems(json).filter(
            (item) => item.musicVideoType === 'MUSIC_VIDEO_TYPE_ATV'
          )
        };
      } catch (err) {
        cacheMap.delete(browseId);
        const aborted = err instanceof Error && err.name === 'AbortError';
        return { ok: false, aborted, items: [] };
      }
    })();

    cacheMap.set(browseId, promise);
    trimMap(cacheMap, 300);
    return promise;
  }

  async function fetchVlAlbumTracks(
    playlistId: string,
    sourceUrl: string,
    context?: unknown
  ): Promise<YtmTrackMeta[]> {
    if (!playlistId || !playlistId.startsWith('OLAK5uy_')) {
      return [];
    }
    const res = await fetchBrowseAtvTracks(
      `VL${playlistId}`,
      vlCache,
      'browse/VL',
      sourceUrl,
      context
    );
    return res.items;
  }

  function getVariantSignature(title: string): string {
    const tags = extractVariantTags(title);
    return tags.size > 0 ? Array.from(tags).sort().join(',') : '';
  }

  function isVlPairSafe(src: YtmTrackMeta, cand: YtmTrackMeta): boolean {
    if (!src.title || !cand.title) return false;
    if (normalizeTitle(src.title) !== normalizeTitle(cand.title)) return false;
    if (getVariantSignature(src.title) !== getVariantSignature(cand.title)) return false;
    if (hasResidualQualifierConflict(src.title, cand.title)) return false;

    const srcArtist = normalizeArtist(src.artist);
    const candArtist = normalizeArtist(cand.artist);
    if (
      src.artistBrowseId &&
      cand.artistBrowseId &&
      src.artistBrowseId !== cand.artistBrowseId &&
      srcArtist &&
      candArtist &&
      matchArtistsScore(src.artist, cand.artist, '') < 45
    ) {
      return false;
    }
    if (
      srcArtist &&
      candArtist &&
      !isLikelyLabelChannel(src.artist) &&
      matchArtistsScore(src.artist, cand.artist, '') < 45
    ) {
      return false;
    }

    const srcDur = Number(src.durationSec) || 0;
    const candDur = Number(cand.durationSec) || 0;
    if (srcDur > 0 && candDur > 0) {
      if (candDur < 45 && srcDur >= 90) return false;
      if (srcDur >= 90 && candDur < srcDur * 0.5) return false;
      if (candDur - srcDur > 45 || candDur - srcDur < -120) return false;
    }
    return true;
  }

  function pairAndRememberTracks(
    sourceTracks: YtmTrackMeta[],
    vlAtvTracks: YtmTrackMeta[]
  ): void {
    if (!sourceTracks.length || !vlAtvTracks.length) return;

    const sameLength = sourceTracks.length === vlAtvTracks.length;
    const vlByKey = new Map<string, YtmTrackMeta[]>();
    for (const v of vlAtvTracks) {
      const norm = normalizeTitle(v.title);
      if (!norm) continue;
      const key = `${norm}||${getVariantSignature(v.title)}`;
      const list = vlByKey.get(key);
      if (list) {
        list.push(v);
      } else {
        vlByKey.set(key, [v]);
      }
    }

    for (let i = 0; i < sourceTracks.length; i++) {
      const src = sourceTracks[i];
      if (
        !src.videoId ||
        !src.title ||
        src.musicVideoType === 'MUSIC_VIDEO_TYPE_ATV' ||
        !isResolvableNonAtvType(src.musicVideoType || 'MUSIC_VIDEO_TYPE_OMV', src)
      ) {
        continue;
      }

      let match: YtmTrackMeta | null = null;
      if (sameLength) {
        const byIndex = vlAtvTracks[i];
        if (byIndex && isVlPairSafe(src, byIndex)) {
          match = byIndex;
        }
      }
      if (!match) {
        const key = `${normalizeTitle(src.title)}||${getVariantSignature(src.title)}`;
        const candidates = vlByKey.get(key) || [];
        match = candidates.find((c) => isVlPairSafe(src, c)) || null;
      }

      if (match?.videoId && match.videoId !== src.videoId) {
        debugLog('resolver', 'matched ATV', {
          source: 'vl',
          omvId: src.videoId,
          atvId: match.videoId,
          title: src.title,
          matchedTitle: match.title
        });
        rememberMapping(src.videoId, match.videoId, match.thumbnails);
      }
    }
  }

  function fetchArtistTopSongs(
    artistBrowseId: string,
    sourceUrl: string,
    context?: unknown,
    signal?: AbortSignal | null
  ): Promise<{ ok: boolean; aborted?: boolean; items: YtmTrackMeta[] }> {
    if (!artistBrowseId || !artistBrowseId.startsWith('UC')) {
      return Promise.resolve({ ok: true, items: [] });
    }
    return fetchBrowseAtvTracks(
      artistBrowseId,
      artistSongsCache,
      'browse/artist',
      sourceUrl,
      context,
      signal
    );
  }

  function getTrackResolveQueryParts(track: Partial<YtmTrackMeta>): {
    cleaned: string;
    artistFromTitle: string;
    titleWithoutArtist: string;
    queryArtist: string;
  } {
    const { cleaned, artistFromTitle, titleWithoutArtist } = parseTitleParts(
      track.title || '',
      track.artist || ''
    );
    const artist = (track.artist || '').trim();
    const queryArtist =
      artist && !isLikelyLabelChannel(artist)
        ? artist
        : artistFromTitle || artist;
    return { cleaned, artistFromTitle, titleWithoutArtist, queryArtist };
  }

  function canAttemptResolve(track: Partial<YtmTrackMeta> | null | undefined): boolean {
    if (!track?.videoId || !track.title) return false;
    if (!isResolvableNonAtvType(track.musicVideoType || 'MUSIC_VIDEO_TYPE_OMV', track)) {
      return false;
    }
    const dur = Number(track.durationSec) || 0;
    if (dur > MAX_RESOLVE_DURATION_SEC) {
      return false;
    }
    const { cleaned, artistFromTitle, queryArtist } = getTrackResolveQueryParts(track);
    if (!cleaned) return false;
    if (track.lowConfidenceAuthor && !artistFromTitle) return false;
    const hasVerifiableArtist = Boolean(
      (track.artistBrowseId && String(track.artistBrowseId).startsWith('UC')) ||
        normalizeArtist(queryArtist)
    );
    return hasVerifiableArtist;
  }

  function resolveTrack(
    track: YtmTrackMeta,
    sourceUrl: string,
    context?: unknown,
    { signal = null }: { signal?: AbortSignal | null } = {}
  ): Promise<boolean> {
    const omvId = track?.videoId;
    if (
      !omvId ||
      omvToAtvMap.has(omvId) ||
      noAtvSet.has(omvId) ||
      !isResolvableNonAtvType(track.musicVideoType || 'MUSIC_VIDEO_TYPE_OMV', track)
    ) {
      return Promise.resolve(omvToAtvMap.has(omvId));
    }

    if (signal?.aborted) {
      return Promise.resolve(false);
    }

    const existing = searchCache.get(omvId);
    if (existing) {
      return existing;
    }

    if (!canAttemptResolve(track)) {
      debugLog('resolver', 'refused resolve pre-flight', {
        omvId,
        reason: track.lowConfidenceAuthor ? 'low_confidence_author' : 'missing_artist_or_duration',
        title: track.title,
        artist: track.artist,
        durationSec: track.durationSec || 0
      });
      return Promise.resolve(false);
    }

    if (isBackingOff()) {
      debugLog('resolver', 'skipping search during backoff', {
        omvId,
        remainingMs: getBackoffRemainingMs()
      });
      return Promise.resolve(false);
    }

    const { cleaned, artistFromTitle, titleWithoutArtist, queryArtist } =
      getTrackResolveQueryParts(track);
    const queryTitle = titleWithoutArtist || cleaned;
    const baseQueryTitle = normalizeTitle(queryTitle) || queryTitle;
    const primaryQuery = `${queryTitle} ${queryArtist}`;
    const fallbackTitle =
      baseQueryTitle && baseQueryTitle !== queryTitle.toLowerCase()
        ? baseQueryTitle
        : queryTitle;
    const fallbackQuery = `${queryArtist} ${fallbackTitle}`;
    const searchUrl = buildYoutubeiUrl(sourceUrl, 'search');
    const reqContext = getInnertubeContext(context);
    let discoveredArtistBrowseId = track.artistBrowseId || '';
    let hadTransientError = false;
    let lastRejectionReason = '';
    let matchedSource = '';
    let matchedScore = 0;
    const activeSignal = signal || undefined;

    async function runSearch(
      query: string,
      useSongsFilter: boolean,
      stageLabel: string
    ): Promise<YtmTrackMeta | null> {
      const payload: Record<string, unknown> = { context: reqContext, query };
      if (useSongsFilter) payload.params = SONGS_SEARCH_PARAMS;
      const fetchOpts: RequestInit = {
        method: 'POST',
        credentials: 'include',
        headers: buildRequestHeaders(),
        body: JSON.stringify(payload)
      };
      if (activeSignal) fetchOpts.signal = activeSignal;

      const res = await rawFetch.call(window, searchUrl, fetchOpts);
      if (!res.ok) {
        hadTransientError = true;
        triggerBackoff(res.status, 'search');
        return null;
      }

      const json: unknown = await res.json();
      const allItems = extractResponsiveItems(json);

      if (!discoveredArtistBrowseId && queryArtist) {
        const artistHit = allItems.find(
          (item) =>
            item.artistBrowseId &&
            matchArtistsScore(queryArtist, item.artist, '') >= 50
        );
        if (artistHit?.artistBrowseId) {
          discoveredArtistBrowseId = artistHit.artistBrowseId;
        }
      }

      const diag = pickBestCandidateWithDiag(track, allItems, omvId, MIN_MATCH_SCORE);
      if (diag.best) {
        matchedSource = stageLabel;
        matchedScore = diag.score;
      } else if (diag.rejectionReason) {
        lastRejectionReason = diag.rejectionReason;
      }
      return diag.best;
    }

    let promise!: Promise<boolean>;
    promise = (async () => {
      try {
        let best = await runSearch(primaryQuery, true, 'search_songs');

        if (!best && !isBackingOff() && !activeSignal?.aborted) {
          if (discoveredArtistBrowseId) {
            const [fallbackBest, artistResult] = await Promise.all([
              runSearch(fallbackQuery, false, 'search_fallback'),
              fetchArtistTopSongs(
                discoveredArtistBrowseId,
                searchUrl,
                reqContext,
                activeSignal
              )
            ]);
            if (fallbackBest) {
              best = fallbackBest;
            } else if (!artistResult.ok) {
              hadTransientError = true;
            } else {
              const artistDiag = pickBestCandidateWithDiag(
                track,
                artistResult.items,
                omvId,
                MIN_MATCH_SCORE
              );
              if (artistDiag.best) {
                best = artistDiag.best;
                matchedSource = 'artist_catalog';
                matchedScore = artistDiag.score;
              } else if (artistDiag.rejectionReason) {
                lastRejectionReason = artistDiag.rejectionReason;
              }
            }
          } else {
            best = await runSearch(fallbackQuery, false, 'search_fallback');
            if (!best && !isBackingOff() && !activeSignal?.aborted && discoveredArtistBrowseId) {
              const artistResult = await fetchArtistTopSongs(
                discoveredArtistBrowseId,
                searchUrl,
                reqContext,
                activeSignal
              );
              if (!artistResult.ok) {
                hadTransientError = true;
              } else {
                const artistDiag = pickBestCandidateWithDiag(
                  track,
                  artistResult.items,
                  omvId,
                  MIN_MATCH_SCORE
                );
                if (artistDiag.best) {
                  best = artistDiag.best;
                  matchedSource = 'artist_catalog';
                  matchedScore = artistDiag.score;
                } else if (artistDiag.rejectionReason) {
                  lastRejectionReason = artistDiag.rejectionReason;
                }
              }
            }
          }
        }

        if (best?.videoId) {
          debugLog('resolver', 'matched ATV', {
            source: matchedSource,
            score: matchedScore,
            omvId,
            atvId: best.videoId,
            title: track.title,
            matchedTitle: best.title
          });
          rememberMapping(omvId, best.videoId, best.thumbnails);
          return true;
        }

        if (!hadTransientError && !track.lowConfidenceAuthor && !activeSignal?.aborted) {
          debugLog('resolver', 'no safe ATV found; marking noAtv', {
            omvId,
            reason: lastRejectionReason || 'no_match',
            title: track.title,
            artist: track.artist
          });
          markNoAtv(omvId);
        } else {
          debugLog('resolver', 'unresolved without marking noAtv', {
            omvId,
            reason: lastRejectionReason || 'transient_or_aborted',
            hadTransientError,
            lowConfidenceAuthor: Boolean(track.lowConfidenceAuthor)
          });
        }
        return false;
      } catch (err) {
        if (!(err instanceof Error && err.name === 'AbortError')) {
          debugLog('resolver', 'resolveTrack error', omvId, err);
        }
        return false;
      } finally {
        if (searchCache.get(omvId) === promise) {
          searchCache.delete(omvId);
        }
      }
    })();

    if (activeSignal) {
      activeSignal.addEventListener(
        'abort',
        () => {
          if (searchCache.get(omvId) === promise) {
            searchCache.delete(omvId);
          }
        },
        { once: true }
      );
    }

    searchCache.set(omvId, promise);
    return promise;
  }

  async function waitForResolve(
    promise: Promise<unknown> | null | undefined,
    timeoutMs: number
  ): Promise<ResolveWaitResult> {
    if (!promise || !timeoutMs || timeoutMs <= 0) {
      try {
        const resolved = await promise;
        return { resolved: Boolean(resolved), timedOut: false };
      } catch {
        return { resolved: false, timedOut: false };
      }
    }
    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      const timeoutPromise = new Promise<ResolveWaitResult>((resolve) => {
        timer = setTimeout(() => {
          timer = null;
          resolve({ resolved: false, timedOut: true });
        }, timeoutMs);
      });
      const resolvePromise = (async (): Promise<ResolveWaitResult> => {
        try {
          const val = await promise;
          return { resolved: Boolean(val), timedOut: false };
        } catch {
          return { resolved: false, timedOut: false };
        }
      })();
      return await Promise.race([resolvePromise, timeoutPromise]);
    } finally {
      if (timer !== null) {
        clearTimeout(timer);
      }
    }
  }

export {
  init,
  setAuthHeaders,
  getInnertubeContext,
  buildYoutubeiUrl,
  collectCounterpartMappings,
  fetchVlAlbumTracks,
  pairAndRememberTracks,
  canAttemptResolve,
  resolveTrack,
  waitForResolve,
  getBackoffRemainingMs
};
