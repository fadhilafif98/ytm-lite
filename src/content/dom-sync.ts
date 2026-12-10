import {
  isAllowedThumbUrl,
  isGoogleThumbUrl,
  isSameGoogleThumbBase,
  upgradeSquareThumbUrl,
  clearForcedAtvAttribute
} from '../shared/constants';
import { isVideoStatText } from '../core/matcher';
import {
  isEnabled,
  atvToOmvMap,
  videoThumbMap,
  knownAtvSet
} from '../core/cache';

export interface DomSyncDeps {
  getActiveTrackSeq: () => number;
  getLatestRequestedAtv: () => string;
  isManualVideoActiveFor: (videoId: string, altVideoId?: string) => boolean;
}

export function createDomSync({
  getActiveTrackSeq,
  getLatestRequestedAtv,
  isManualVideoActiveFor
}: DomSyncDeps) {
  let boundSyncVideoEl: HTMLVideoElement | null = null;
  let observedPlayerEl: Element | null = null;
  let playerModeObserver: MutationObserver | null = null;
  let observedPlayerPageEl: Element | null = null;
  let playerPageObserver: MutationObserver | null = null;
  let observedBylineEl: Element | null = null;
  let bylineObserver: MutationObserver | null = null;
  let observedSongImgEl: Element | null = null;
  let songImgObserver: MutationObserver | null = null;
  let coverSyncTimer: ReturnType<typeof setTimeout> | null = null;

  function getCurrentMoviePlayerVideoId(): string {
    try {
      const moviePlayer = document.getElementById('movie_player') as YtmMoviePlayer | null;
      return typeof moviePlayer?.getVideoData === 'function'
        ? moviePlayer.getVideoData()?.video_id || ''
        : '';
    } catch {
      return '';
    }
  }

  function getPlayerBarBylineContainer(): Element | null {
    return (
      document.querySelector('ytmusic-player-bar yt-formatted-string.byline') ||
      document.querySelector('ytmusic-player-bar .byline yt-formatted-string') ||
      document.querySelector('ytmusic-player-bar .byline')
    );
  }

  function syncDomPlayerBarByline(isSwappedAtv: boolean): void {
    try {
      const bylineEl = getPlayerBarBylineContainer();
      if (!bylineEl || !bylineEl.children) return;
      const children = Array.from(bylineEl.children) as HTMLElement[];
      for (const child of children) {
        if (child?.dataset?.ytmLiteHiddenStat) {
          delete child.dataset.ytmLiteHiddenStat;
        }
      }
      if (!isSwappedAtv) return;
      for (let i = 0; i < children.length; i++) {
        const child = children[i];
        if (!child || child.tagName === 'A') continue;
        const text = (child.textContent || '').trim();
        if (!text || !isVideoStatText(text)) continue;
        child.dataset.ytmLiteHiddenStat = '1';
        for (let j = i - 1; j >= 0; j--) {
          const prev = children[j];
          if (!prev || prev.dataset?.ytmLiteHiddenStat === '1') continue;
          const prevText = (prev.textContent || '').trim();
          if (/^[•·|-]+$/.test(prevText)) {
            prev.dataset.ytmLiteHiddenStat = '1';
          }
          break;
        }
      }
      for (let i = children.length - 1; i >= 0; i--) {
        const child = children[i];
        if (!child || child.dataset?.ytmLiteHiddenStat === '1') continue;
        const text = (child.textContent || '').trim();
        if (/^[•·|-]+$/.test(text)) {
          child.dataset.ytmLiteHiddenStat = '1';
          continue;
        }
        break;
      }
    } catch {
      // Ignore DOM byline errors
    }
  }

  function syncMediaSessionArtwork(hiResUrl: string): void {
    try {
      if (!isGoogleThumbUrl(hiResUrl)) return;
      const ms = (typeof navigator !== 'undefined' ? navigator.mediaSession : null) as
        | { metadata?: { title?: string; artist?: string; album?: string; artwork?: Array<{ src: string; sizes?: string; type?: string }> } | null }
        | null;
      if (!ms?.metadata) return;
      const curArt = ms.metadata.artwork;
      if (Array.isArray(curArt) && curArt.some((a) => a?.src === hiResUrl)) {
        return;
      }
      ms.metadata.artwork = [{ src: hiResUrl, sizes: '544x544', type: 'image/jpeg' }];
    } catch {
      // Ignore MediaSession errors in restricted environments
    }
  }

  function getPlayerResponseSquareThumb(videoId: string): string {
    try {
      const moviePlayer = document.getElementById('movie_player') as YtmMoviePlayer | null;
      const resp =
        typeof moviePlayer?.getPlayerResponse === 'function'
          ? moviePlayer.getPlayerResponse()
          : undefined;
      if (!resp?.videoDetails || resp.videoDetails.videoId !== videoId) return '';
      const thumbs = resp.videoDetails.thumbnail?.thumbnails;
      if (!Array.isArray(thumbs) || thumbs.length === 0) return '';
      const validGoogle = thumbs.filter(
        (t) => isAllowedThumbUrl(t?.url) && isGoogleThumbUrl(t.url)
      );
      if (validGoogle.length === 0) return '';
      const best = validGoogle[validGoogle.length - 1];
      const url = upgradeSquareThumbUrl(best.url);
      if (!videoThumbMap.has(videoId)) {
        videoThumbMap.set(videoId, [{ url, width: 544, height: 544 }]);
      }
      return url;
    } catch {
      return '';
    }
  }

  function applyNativeAtvPlayerMode(
    playerEl: Element | null,
    playerPageEl: Element | null
  ): boolean {
    if (!playerEl) return false;
    if (playerEl.hasAttribute('is-advertisement-playing')) {
      clearForcedAtvAttribute(playerEl);
      return false;
    }
    let changed = false;
    if (playerEl.getAttribute('playback-mode') !== 'ATV_PREFERRED') {
      playerEl.setAttribute('playback-mode', 'ATV_PREFERRED');
      changed = true;
    }
    if (playerEl.hasAttribute('video-mode')) {
      playerEl.removeAttribute('video-mode');
      changed = true;
    }
    if (playerEl.getAttribute('data-ytm-lite-atv') !== '1') {
      playerEl.setAttribute('data-ytm-lite-atv', '1');
      changed = true;
    }
    try {
      const styled = playerEl as HTMLElement;
      if (styled.style?.setProperty) {
        if (styled.style.getPropertyValue?.('--ytmusic-player-aspect-ratio') !== '1') {
          styled.style.setProperty('--ytmusic-player-aspect-ratio', '1');
          changed = true;
        }
      }
    } catch {
      // Ignore style errors
    }
    try {
      const polymerPlayer = playerEl as Element & { videoMode?: boolean };
      if (polymerPlayer.videoMode === true) {
        polymerPlayer.videoMode = false;
      }
    } catch {
      // Ignore read-only Polymer property
    }
    if (playerPageEl?.hasAttribute('video-mode')) {
      playerPageEl.removeAttribute('video-mode');
      changed = true;
    }
    return changed;
  }

  function getBestHiResThumb(videoId: string): string {
    const thumbs = videoThumbMap.get(videoId);
    const rawCachedThumb = thumbs?.[thumbs.length - 1]?.url || '';
    return (
      (isGoogleThumbUrl(rawCachedThumb) ? rawCachedThumb : '') ||
      getPlayerResponseSquareThumb(videoId) ||
      rawCachedThumb
    );
  }

  function syncDomCoverArt(videoId: string): boolean {
    if (!isEnabled() || !videoId) return true;
    bindReactiveCoverSync();
    const curVidImmediate = getCurrentMoviePlayerVideoId();
    if (curVidImmediate && curVidImmediate !== videoId) {
      return false;
    }
    const hiResUrl = getBestHiResThumb(videoId);

    const apply = (): void => {
      if (!isEnabled()) return;
      const playerEl = document.querySelector('ytmusic-player');
      const playerPageEl = document.querySelector('ytmusic-player-page');
      const curVid = getCurrentMoviePlayerVideoId();
      const latestAtv = getLatestRequestedAtv();

      if (curVid && curVid !== videoId) return;
      if (!curVid && latestAtv && videoId !== latestAtv) return;
      if (isManualVideoActiveFor(videoId, curVid)) {
        clearForcedAtvAttribute(playerEl);
        return;
      }

      const isKnownAtv = atvToOmvMap.has(videoId) || knownAtvSet.has(videoId);
      if (isKnownAtv) {
        applyNativeAtvPlayerMode(playerEl, playerPageEl);
      } else {
        clearForcedAtvAttribute(playerEl);
      }

      syncDomPlayerBarByline(atvToOmvMap.has(videoId));

      if (!hiResUrl) return;
      const isGoogleArt = isGoogleThumbUrl(hiResUrl);
      if (isGoogleArt) {
        syncMediaSessionArtwork(hiResUrl);
      }
      const targets = [
        document.querySelector('ytmusic-player #song-image #img') ||
          document.querySelector('ytmusic-player #song-image img'),
        document.querySelector('ytmusic-player-bar img.image'),
        document.querySelector('ytmusic-player-queue-item[selected] img')
      ];
      for (const img of targets) {
        if (!img) continue;
        const src = img.getAttribute('src') || '';
        if (src === hiResUrl) continue;
        const sameArtAlreadyHiRes =
          isGoogleArt && isSameGoogleThumbBase(src, hiResUrl) && /w544-h544/.test(src);
        if (sameArtAlreadyHiRes) continue;
        const shouldReplace =
          !src ||
          src.startsWith('data:') ||
          src.includes('ytimg.com') ||
          isGoogleArt;
        if (shouldReplace) {
          img.setAttribute('src', hiResUrl);
        }
      }
    };

    if (typeof requestAnimationFrame === 'function' && !document.hidden) {
      requestAnimationFrame(apply);
    } else {
      apply();
    }
    return Boolean(
      curVidImmediate === videoId || (!curVidImmediate && videoId === getLatestRequestedAtv())
    );
  }

  function scheduleCoverSync(videoId: string, delayMs = 120, attempt = 0): void {
    if (coverSyncTimer !== null) {
      clearTimeout(coverSyncTimer);
      coverSyncTimer = null;
    }
    const capturedSeq = getActiveTrackSeq();
    coverSyncTimer = setTimeout(() => {
      coverSyncTimer = null;
      if (capturedSeq !== getActiveTrackSeq() || !isEnabled()) return;
      const synced = syncDomCoverArt(videoId);
      if (!synced && attempt < 4) {
        scheduleCoverSync(videoId, 220, attempt + 1);
      }
    }, delayMs);
  }

  function enforceAtvPlayerMode(playerEl: Element | null): void {
    if (!isEnabled() || !playerEl) return;
    if (playerEl.hasAttribute('is-advertisement-playing')) {
      clearForcedAtvAttribute(playerEl);
      return;
    }
    const curVid = getCurrentMoviePlayerVideoId() || getLatestRequestedAtv();
    if (!curVid || isManualVideoActiveFor(curVid)) {
      clearForcedAtvAttribute(playerEl);
      return;
    }
    const isKnownAtv = atvToOmvMap.has(curVid) || knownAtvSet.has(curVid);
    if (!isKnownAtv) {
      clearForcedAtvAttribute(playerEl);
      return;
    }
    const playerPageEl = document.querySelector('ytmusic-player-page');
    const changed = applyNativeAtvPlayerMode(playerEl, playerPageEl);
    if (changed) {
      syncDomCoverArt(curVid);
    } else if (atvToOmvMap.has(curVid)) {
      syncDomPlayerBarByline(true);
    }
  }

  function attachPlayerDomGuard(): void {
    if (typeof MutationObserver !== 'function') return;
    const playerEl = document.querySelector('ytmusic-player');
    if (playerEl && playerEl !== observedPlayerEl) {
      if (playerModeObserver) {
        playerModeObserver.disconnect();
        playerModeObserver = null;
      }
      observedPlayerEl = playerEl;
      playerModeObserver = new MutationObserver(() => {
        enforceAtvPlayerMode(playerEl);
      });
      playerModeObserver.observe(playerEl, {
        attributes: true,
        attributeFilter: ['video-mode', 'playback-mode', 'player-ui-state', 'is-advertisement-playing']
      });
      enforceAtvPlayerMode(playerEl);
    }

    const playerPageEl = document.querySelector('ytmusic-player-page');
    if (playerPageEl && playerPageEl !== observedPlayerPageEl) {
      if (playerPageObserver) {
        playerPageObserver.disconnect();
        playerPageObserver = null;
      }
      observedPlayerPageEl = playerPageEl;
      playerPageObserver = new MutationObserver(() => {
        enforceAtvPlayerMode(document.querySelector('ytmusic-player'));
      });
      playerPageObserver.observe(playerPageEl, {
        attributes: true,
        attributeFilter: ['video-mode']
      });
      enforceAtvPlayerMode(playerEl);
    }

    const bylineEl = getPlayerBarBylineContainer();
    if (bylineEl && bylineEl !== observedBylineEl) {
      if (bylineObserver) {
        bylineObserver.disconnect();
        bylineObserver = null;
      }
      observedBylineEl = bylineEl;
      bylineObserver = new MutationObserver(() => {
        if (!isEnabled()) return;
        const curVid = getCurrentMoviePlayerVideoId() || getLatestRequestedAtv();
        if (!curVid || isManualVideoActiveFor(curVid)) return;
        syncDomPlayerBarByline(atvToOmvMap.has(curVid));
      });
      bylineObserver.observe(bylineEl, {
        childList: true,
        subtree: true,
        characterData: true
      });
    }

    const songImgEl =
      document.querySelector('ytmusic-player #song-image #img') ||
      document.querySelector('ytmusic-player #song-image img');
    if (songImgEl && songImgEl !== observedSongImgEl) {
      if (songImgObserver) {
        songImgObserver.disconnect();
        songImgObserver = null;
      }
      observedSongImgEl = songImgEl;
      songImgObserver = new MutationObserver(() => {
        if (!isEnabled()) return;
        const curVid = getCurrentMoviePlayerVideoId() || getLatestRequestedAtv();
        if (!curVid || isManualVideoActiveFor(curVid)) return;
        if (!atvToOmvMap.has(curVid) && !knownAtvSet.has(curVid)) return;
        const src = songImgEl.getAttribute('src') || '';
        const hiResUrl = getBestHiResThumb(curVid);
        if (
          hiResUrl &&
          src !== hiResUrl &&
          (!src || src.startsWith('data:') || src.includes('ytimg.com'))
        ) {
          songImgEl.setAttribute('src', hiResUrl);
        }
      });
      songImgObserver.observe(songImgEl, {
        attributes: true,
        attributeFilter: ['src']
      });
    }
  }

  function bindReactiveCoverSync(): void {
    attachPlayerDomGuard();
    if (boundSyncVideoEl && boundSyncVideoEl.isConnected) return;
    const videoEl = document.querySelector<HTMLVideoElement>('ytmusic-player video');
    if (!videoEl) return;
    boundSyncVideoEl = videoEl;
    if (videoEl.dataset.ytmLiteSyncBound === '1') return;

    videoEl.dataset.ytmLiteSyncBound = '1';
    const onVideoActive = (): void => {
      if (!isEnabled()) return;
      attachPlayerDomGuard();
      const curVid = getCurrentMoviePlayerVideoId();
      if (!curVid) return;
      if (atvToOmvMap.has(curVid) || knownAtvSet.has(curVid) || videoThumbMap.has(curVid)) {
        syncDomCoverArt(curVid);
        scheduleCoverSync(curVid, 180);
      }
    };
    videoEl.addEventListener('loadedmetadata', onVideoActive);
    videoEl.addEventListener('canplay', onVideoActive);
    videoEl.addEventListener('durationchange', onVideoActive);
    videoEl.addEventListener('play', onVideoActive);
    videoEl.addEventListener('playing', onVideoActive);
  }

  function reset(): void {
    if (coverSyncTimer !== null) {
      clearTimeout(coverSyncTimer);
      coverSyncTimer = null;
    }
    clearForcedAtvAttribute(document.querySelector('ytmusic-player'));
    syncDomPlayerBarByline(false);
  }

  return {
    getCurrentMoviePlayerVideoId,
    syncDomPlayerBarByline,
    syncDomCoverArt,
    scheduleCoverSync,
    bindReactiveCoverSync,
    reset
  };
}
