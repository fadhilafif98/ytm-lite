# Chrome Web Store Listing — YTM Lite — Don't Play Music Videos

> Last Updated: 2026-12-14

## Store Listing

**Extension Name** [REQUIRED]
YTM Lite — Don't Play Music Videos

**Short Description** [REQUIRED]
Automatically play audio-only / album versions of songs instead of music videos on YouTube Music.

**Detailed Description** [REQUIRED]
YTM Lite automatically switches music videos to official audio-only album tracks on YouTube Music, so you hear the studio mix without intros, skits, or video interruptions.

Key Features
- Plays official album audio instead of music videos automatically when browsing, searching, or playing queues
- Replaces 16:9 video thumbnails with crisp square album cover art across the player, mini-player, and OS media controls
- Hide video fallback: shows square album art when a track has no separate audio-only version
- Disable "Still watching?": prevents idle playback pauses during long listening sessions
- Respects manual Video button clicks whenever you want to watch a music video
- Remembers matched tracks locally for instant switching on repeat plays, with one-click cache clearing in the popup

How to Use
1. Install the extension and open YouTube Music (https://music.youtube.com).
2. Play any song or playlist — YTM Lite automatically selects the official album audio version.
3. Click the extension icon anytime to toggle audio switching, hide-video fallback, or "Still watching?" prevention, or to clear your local cache.

Privacy
YTM Lite runs exclusively on YouTube Music. Your settings and cached song mappings stay in your browser and are never sent to external developer servers or third-party analytics.

Support
Report bugs or request features at https://github.com/fadhilafif98/ytm-lite/issues

**Category** [REQUIRED]
Fun

**Single Purpose** [REQUIRED]
Automatically switches music videos on YouTube Music to their official audio-only album versions.

**Primary Language** [REQUIRED]
English

## Graphics & Assets

| Asset | Dimensions | Status | Filename |
|-------|-----------|--------|----------|
| Store Icon [REQUIRED] | 128×128 PNG | ✅ Ready | `public/icons/icon-128.png` |
| Screenshot 1 [REQUIRED] | 1280×800 or 640×400 | 🟡 Needs refresh (M3 popup UI) & resize/check | `assets/preview.png` |
| Screenshot 2 [RECOMMENDED] | 1280×800 or 640×400 | ⬜ Not created | |
| Screenshot 3 [RECOMMENDED] | 1280×800 or 640×400 | ⬜ Not created | |
| Small Promo Tile [RECOMMENDED] | 440×280 | ⬜ Not created | |
| Marquee Promo Tile | 1400×560 | ⬜ Not created | |

### Screenshot Notes
- Screenshot 1: Show YouTube Music player playing an official album audio track with square cover art and the updated Material Design 3 YTM Lite popup open (retake `assets/preview.png` to reflect the M3 popup UI).
- Verify `assets/preview.png` is exactly `1280×800` or `640×400` before uploading.

## Permissions Justification

| Permission | Type | Justification |
|------------|------|---------------|
| `storage` | permissions | Stores user toggle preferences ("Don't play music videos", "Hide video fallback", and "Disable 'Still watching?'") in `chrome.storage.sync` so settings persist across devices, and caches matched song IDs and album cover URLs locally in `chrome.storage.local` for instant switching. |
| `https://music.youtube.com/*` | content_scripts | Runs solely on YouTube Music to switch music videos to official album audio tracks, display square cover art, and optionally dismiss idle "Still watching?" prompts. |

## Privacy & Data Use

### Data Collection

**Does the extension collect user data?** No

- No personally identifiable information, browsing history, search queries, or listening activity are collected or transmitted to any developer or third-party server.
- All track lookups go directly from the user's browser tab to `https://music.youtube.com` using their existing YouTube Music session.

### Data Use Certification
- [x] Data is NOT sold to third parties
- [x] Data is NOT used for purposes unrelated to the extension's core functionality
- [x] Data is NOT used for creditworthiness or lending purposes

## Privacy Policy

**Privacy Policy URL** [REQUIRED]
https://github.com/fadhilafif98/ytm-lite/blob/main/PRIVACY.md

## Distribution

**Visibility**: Public
**Regions**: All regions

## Developer Info

**Publisher Name** [REQUIRED]
fadhilafif98

**Contact Email** [REQUIRED]
<!-- Fill in developer contact email before submitting -->

**Support URL / Email** [RECOMMENDED]
https://github.com/fadhilafif98/ytm-lite/issues

**Homepage URL** [RECOMMENDED]
https://github.com/fadhilafif98/ytm-lite

## Version History

| Version | Date | Changes | Status |
|---------|------|---------|--------|
| 1.2.3 | 2026-12-14 | Redesign popup UI to Material Design 3 and fix popup open transition/sizing glitch | Draft |
| 1.2.2 | 2026-12-11 | Fix cold `/player` `isAtv` state overwrite, fix Chrome Web Store ZIP root packaging, add `CHROMEWEBSTORE.md`, and refine `README.md` | Released |
| 1.2.1 | 2026-12-10 | Bug fixes for popup observer scoping, cross-tab cache merge, title quote parsing, hi-res cover fallback, and responsive popup width | Draft |

## Review Notes

### Known Issues / Limitations
- Only active on `https://music.youtube.com/*`.
- Tracks without an official audio-only album version on YouTube Music fall back to square cover art (if "Hide video fallback" is enabled) or play the original video.
- Exclude `.git/`, `node_modules/`, `CHROMEWEBSTORE.md`, and `PRIVACY.md` when uploading; use `npm run zip` which packages `dist/` with `manifest.json` at the ZIP root.
