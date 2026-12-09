import {
  SKIP_WALK_KEYS,
  getMusicVideoType,
  setMusicVideoTypeAtv,
  findFirstWatchEndpoint,
  stripViewsAndLikesFromByline
} from '../core/matcher';
import {
  isDisableStillWatchingEnabled,
  omvToAtvMap,
  videoThumbMap,
  rememberMapping
} from '../core/cache';

export function stripYouThereFromPlayerData(data: unknown): boolean {
  if (!data || typeof data !== 'object') return false;
  const rec = data as { messages?: unknown };
  if (!Array.isArray(rec.messages) || rec.messages.length === 0) return false;
  const filtered = rec.messages.filter(
    (item) => !(item && typeof item === 'object' && 'youThereRenderer' in item)
  );
  if (filtered.length === rec.messages.length) return false;
  rec.messages = filtered;
  return true;
}

export async function stripYouThereFromPlayerResponse(response: Response): Promise<Response> {
  if (!isDisableStillWatchingEnabled() || !response.ok) return response;
  try {
    const data: unknown = await response.clone().json();
    if (!stripYouThereFromPlayerData(data)) return response;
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
}

export function rewritePayloadToAtv(root: unknown): {
  modified: boolean;
  activeSwap: ActiveSwapInfo | null;
} {
  let modified = false;
  let activeSwap: ActiveSwapInfo | null = null;

  function walk(node: unknown): void {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (let i = 0; i < node.length; i++) walk(node[i]);
      return;
    }
    const rec = node as Record<string, unknown>;

    // 1. Swap official YouTube Premium/wrapper counterpart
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

          if (atvEntry?.counterpartRenderer?.playlistPanelVideoRenderer) {
            const atvRenderer = atvEntry.counterpartRenderer.playlistPanelVideoRenderer;
            const omvId = primary.videoId;
            const atvId = atvRenderer.videoId;

            if (omvId && atvId && omvId !== atvId) {
              rememberMapping(omvId, atvId, atvRenderer?.thumbnail?.thumbnails);
              if (primary.selected) {
                atvRenderer.selected = true;
                primary.selected = false;
                activeSwap = {
                  omvId,
                  atvId,
                  playlistId:
                    atvRenderer?.navigationEndpoint?.watchEndpoint?.playlistId ||
                    primary?.navigationEndpoint?.watchEndpoint?.playlistId ||
                    ''
                };
              }
              wrapper.primaryRenderer = {
                playlistPanelVideoRenderer: atvRenderer
              };
              atvEntry.counterpartRenderer = {
                playlistPanelVideoRenderer: primary
              };
              modified = true;
              // Walk only primaryRenderer so counterpartRenderer keeps its original OMV videoId for the Video toggle
              walk(wrapper.primaryRenderer);
              return;
            }
          }
        }
      }
    }

    // 2. Rewrite plain playlistPanelVideoRenderer using omvToAtvMap + square cover + clean byline
    const panelRenderer = rec.playlistPanelVideoRenderer as YtmPlaylistPanelVideoRenderer | undefined;
    if (panelRenderer?.videoId) {
      const origId = panelRenderer.videoId;
      const mappedAtv = omvToAtvMap.get(origId);
      if (mappedAtv) {
        panelRenderer.videoId = mappedAtv;
        if (panelRenderer.navigationEndpoint?.watchEndpoint) {
          panelRenderer.navigationEndpoint.watchEndpoint.videoId = mappedAtv;
          setMusicVideoTypeAtv(panelRenderer.navigationEndpoint.watchEndpoint);
        }
        stripViewsAndLikesFromByline(panelRenderer.longBylineText);
        stripViewsAndLikesFromByline(panelRenderer.shortBylineText);
        if (panelRenderer.selected) {
          activeSwap = {
            omvId: origId,
            atvId: mappedAtv,
            playlistId: panelRenderer.navigationEndpoint?.watchEndpoint?.playlistId || ''
          };
        }
        modified = true;
      }
      const squareThumbs =
        videoThumbMap.get(panelRenderer.videoId) || videoThumbMap.get(origId);
      if (squareThumbs && panelRenderer.thumbnail) {
        panelRenderer.thumbnail.thumbnails = squareThumbs.map((t) => ({ ...t }));
        modified = true;
      }
    }

    // 2b. Rewrite musicResponsiveListItemRenderer thumbnail (Playlist / Search / Home rows)
    if (rec.musicResponsiveListItemRenderer) {
      const r = rec.musicResponsiveListItemRenderer as YtmResponsiveListItemRenderer;
      const rowVid =
        r?.playlistItemData?.videoId || findFirstWatchEndpoint(r)?.videoId || '';
      const mappedAtv = omvToAtvMap.get(rowVid);
      const squareThumbs =
        videoThumbMap.get(mappedAtv || rowVid) || videoThumbMap.get(rowVid);
      if (squareThumbs && r?.thumbnail?.musicThumbnailRenderer?.thumbnail) {
        r.thumbnail.musicThumbnailRenderer.thumbnail.thumbnails = squareThumbs.map(
          (t) => ({ ...t })
        );
        modified = true;
      }
    }

    // 2c. Rewrite musicTwoRowItemRenderer thumbnail (Home / Explore / Quick picks cards)
    if (rec.musicTwoRowItemRenderer) {
      const r = rec.musicTwoRowItemRenderer as YtmTwoRowItemRenderer;
      const cardWe = r?.navigationEndpoint?.watchEndpoint || findFirstWatchEndpoint(r);
      const cardVid = cardWe?.videoId || '';
      if (cardVid) {
        const mappedAtv = omvToAtvMap.get(cardVid);
        const squareThumbs =
          videoThumbMap.get(mappedAtv || cardVid) || videoThumbMap.get(cardVid);
        if (squareThumbs && r?.thumbnailRenderer?.musicThumbnailRenderer?.thumbnail) {
          r.thumbnailRenderer.musicThumbnailRenderer.thumbnail.thumbnails = squareThumbs.map(
            (t) => ({ ...t })
          );
          modified = true;
        }
      }
    }

    // 3. Rewrite any watchEndpoint pointing to a mapped OMV
    const watchEndpoint = rec.watchEndpoint as YtmWatchEndpoint | undefined;
    if (watchEndpoint?.videoId) {
      const mappedAtv = omvToAtvMap.get(watchEndpoint.videoId);
      if (mappedAtv) {
        watchEndpoint.videoId = mappedAtv;
        setMusicVideoTypeAtv(watchEndpoint);
        modified = true;
      }
    }

    // 4. Rewrite playlistItemData.videoId
    const playlistItemData = rec.playlistItemData as { videoId?: string } | undefined;
    if (playlistItemData?.videoId) {
      const mappedAtv = omvToAtvMap.get(playlistItemData.videoId);
      if (mappedAtv) {
        playlistItemData.videoId = mappedAtv;
        modified = true;
      }
    }

    // 5. Rewrite queueAddEndpoint.queueTarget.videoId
    const queueTarget = rec.queueTarget as { videoId?: string } | undefined;
    if (queueTarget?.videoId) {
      const mappedAtv = omvToAtvMap.get(queueTarget.videoId);
      if (mappedAtv) {
        queueTarget.videoId = mappedAtv;
        modified = true;
      }
    }

    const keys = Object.keys(rec);
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i];
      if (!SKIP_WALK_KEYS.has(key)) walk(rec[key]);
    }
  }

  walk(root);
  return { modified, activeSwap };
}
