<div align="center">
  <img src="assets/logo.png" alt="YTM Lite logo" width="108" height="108">
  <h1>YTM Lite</h1>
  <p><b>Pure album audio on YouTube Music — no music videos.</b></p>
  <p>Automatically switches music videos to official album audio<br>with square cover art, no video flash, and a local song cache.</p>

  <p>
    <a href="https://github.com/fadhilafif98/ytm-lite/releases/latest">
      <img src="https://img.shields.io/badge/version-1.2.3-FF2E54?style=flat-square" alt="Version 1.2.3">
    </a>
    <img src="https://img.shields.io/badge/manifest-v3-1A1D27?style=flat-square&logo=googlechrome&logoColor=white" alt="Manifest V3">
    <img src="https://img.shields.io/badge/browsers-Chrome%20%7C%20Firefox%20%7C%20Edge%20%7C%20Brave-2A2E3B?style=flat-square" alt="Supported Browsers">
    <a href="PRIVACY.md">
      <img src="https://img.shields.io/badge/privacy-100%25%20local-22C55E?style=flat-square" alt="100% Local">
    </a>
    <a href="LICENSE">
      <img src="https://img.shields.io/badge/license-GPL--3.0-3B82F6?style=flat-square" alt="GPL-3.0 License">
    </a>
  </p>

  <p>
    <a href="#how-it-works">How it works</a> ·
    <a href="#what-you-get">Features</a> ·
    <a href="#install">Install</a> ·
    <a href="#privacy--permissions">Privacy</a> ·
    <a href="#project-structure">Architecture</a>
  </p>
</div>

> [!WARNING]
> <details>
>   <summary>YTM Lite is an unofficial browser extension that modifies YouTube Music's web playback requests.</summary>
>   <p>YTM Lite adjusts how YouTube Music selects audio and video tracks in your browser. It does <strong>not</strong> block ads, bypass YouTube Music Premium, or circumvent regional restrictions. Because YouTube Music updates may occasionally affect track matching or playback behavior, use it at your own risk.</p>
> </details>

<p align="center">
  <img src="assets/preview.png" alt="YTM Lite — Music videos out, album audio in" width="840">
</p>

## How it works

YouTube Music often plays music videos or user uploads inside mixes, playlists, and search results — even when an official album audio version exists. YTM Lite switches to the album audio before playback starts.

- **Instant switching.** Swaps known music videos to their official album audio before the video stream loads.
- **Smart matching.** Finds the matching album track while keeping remixes, live, acoustic, instrumental, slowed, and sped-up versions intact.
- **Local cache & fallback.** Saves matched songs and square album covers locally for 30 days for instant swaps. If no album audio exists, an optional fallback shows square cover art instead of the video while leaving ads untouched.

```
Music Video
  ├── Saved in Local Cache ──▶ Instant swap before playback
  ├── Album Pairing ─────────▶ Direct match with zero extra search
  ├── Smart Track Matcher ───▶ Official album audio + square cover art
  └── No Album Audio Exists ─▶ Optional square cover fallback (ads untouched)
```

## What you get

● enabled by default · ○ configurable in popup

| Feature | Behavior | Status |
| --- | --- | :---: |
| **Auto-switch to album audio** | Switches music videos to official album audio automatically before playback | ● |
| **Variant protection** | Keeps remixes, live sessions, acoustic, instrumental, slowed, and sped-up tracks intact | ● |
| **Square album art & clean info** | Replaces wide video thumbnails with square album covers and hides view/like counts | ● |
| **Hide video fallback** | Shows square cover art when no official audio version exists (never hides ads) | ○ |
| **Disable "Still watching?"** | Dismisses idle playback prompts automatically so music keeps playing | ○ |
| **Persistent local song cache** | Remembers up to 2,500 matched songs locally with a live size indicator and one-click clear | ● |
| **Adaptive Material Design 3 popup** | Follows your system theme with Light/Dark Material You tonal colors and a quick theme toggle | ● |

## Install

<div align="center">
  <p>Supports <b>Google Chrome (111+)</b>, <b>Firefox (140+)</b>, <b>Edge</b>, <b>Brave</b>, <b>Arc</b>, and <b>Vivaldi</b>.</p>
  <p>
    <a href="https://github.com/fadhilafif98/ytm-lite/releases/latest">
      <img src="https://img.shields.io/badge/Chrome_%2F_Chromium-ZIP-1A1D27?style=for-the-badge&logo=googlechrome&logoColor=white" alt="Download Chrome / Chromium ZIP">
    </a>&nbsp;
    <a href="https://github.com/fadhilafif98/ytm-lite/releases/latest">
      <img src="https://img.shields.io/badge/Firefox-ZIP-1A1D27?style=for-the-badge&logo=firefoxbrowser&logoColor=white" alt="Download Firefox ZIP">
    </a>&nbsp;
    <a href="https://github.com/fadhilafif98/ytm-lite/releases">
      <img src="https://img.shields.io/badge/GitHub-Releases-1A1D27?style=for-the-badge&logo=github&logoColor=white" alt="GitHub Releases">
    </a>
  </p>
</div>

### Option 1: Download Release `.zip` (Recommended)

1. Download the latest `ytm-lite-v*.zip` (Chrome/Chromium) or `ytm-lite-firefox-v*.zip` (Firefox) from [GitHub Releases](https://github.com/fadhilafif98/ytm-lite/releases/latest) and extract it.
2. **Chrome / Edge / Brave:** Open `chrome://extensions` (`edge://extensions` or `brave://extensions`), enable **Developer mode**, click **Load unpacked**, and select the extracted folder.
3. **Firefox:** Open `about:debugging`, select **This Firefox**, click **Load Temporary Add-on**, and select `manifest.json` inside the extracted folder.
4. Open [YouTube Music](https://music.youtube.com) — audio-only mode is active immediately.

### Option 2: Build from Source

```bash
git clone https://github.com/fadhilafif98/ytm-lite.git
cd ytm-lite
npm install
npm run build
```

Then load the generated `dist/` folder via **Load unpacked** in `chrome://extensions` (or run `npm run build:firefox` and load `dist-firefox/manifest.json` in `about:debugging`).

> [!NOTE]
> Built with TypeScript and bundled into `dist/` with zero runtime dependencies.

## Privacy & Permissions

YTM Lite runs **with zero tracking** inside your browser. There are no external developer servers, no analytics, and no telemetry; only your three toggle settings sync with your browser profile, while your song cache stays 100% local. Read the full disclosure in [PRIVACY.md](PRIVACY.md).

| Permission / Scope | Why it is needed |
| --- | --- |
| `storage` | Saves your toggle preferences and keeps your matched song cache locally on your device. |
| `https://music.youtube.com/*` | Runs exclusively on YouTube Music to switch music videos to album audio and show square cover art. |

## Project Structure

<details>
<summary>View files and module responsibilities</summary>

```text
ytm-lite/
├── public/                 # Static extension assets copied into dist/
│   ├── manifest.json       # Chrome Extension Manifest V3 definition
│   ├── icons/              # Extension SVG master & 16 / 48 / 128 px PNG icons
│   ├── popup/
│   │   ├── popup.html      # Extension popup layout
│   │   └── popup.css       # Material Design 3 tonal design tokens & component styles
│   └── styles/
│       └── content.css     # Audio-only 1:1 cover layout for fallback mode (preserves ads)
├── src/                    # Strict TypeScript source code compiled to dist/
│   ├── types.d.ts          # Shared TypeScript interfaces for YouTube Music & extension APIs
│   ├── shared/
│   │   └── constants.ts    # Storage keys, defaults, cache limits & shared URL/DOM helpers
│   ├── core/
│   │   ├── matcher.ts      # Title/artist/duration/variant scoring & payload extraction
│   │   ├── cache.ts        # Session & memory mapping store with cross-tab hydration
│   │   └── resolver.ts     # 3-stage on-demand ATV resolver & album VL pairing
│   ├── content/
│   │   ├── inject.ts       # MAIN-world fetch/XHR & YTMUSIC_INITIAL_DATA interceptor
│   │   ├── dom-sync.ts     # MAIN-world player aspect-ratio, cover-art & MediaSession sync
│   │   ├── payload-rewriter.ts # InnerTube /player and /next payload ATV rewriter
│   │   ├── prefetch.ts     # Queue, hover, and pointerdown background ATV prefetcher
│   │   └── content.ts      # Isolated-world settings bridge, cache sync & Song toggle watcher
│   └── popup/
│       ├── popup.ts        # Popup controls, theme toggle, live cache usage & storage listeners
│       └── theme-init.ts   # Synchronous color-scheme hydration (FOUC prevention, MV3 CSP safe)
├── scripts/
│   ├── build.mjs           # Compiles TypeScript to dist/ (or dist-firefox/) and copies public/ assets
│   └── qa.mjs              # Pre-push QA gate (typecheck, build, MV3, CSP, icons & unit tests)
├── tests/                  # node:test regression suites running against built dist/ modules
├── assets/                 # High-res logo & README showcase preview
├── .github/                # CI validation, auto-release zip workflow & bug report form
├── tsconfig.json           # Strict TypeScript compiler configuration
├── package.json            # Dev dependencies and build/typecheck/test scripts
├── PRIVACY.md              # Storage and privacy disclosure
└── LICENSE                 # GNU General Public License v3.0
```

</details>

## Contributing

Bug reports, matching edge-case fixes, and pull requests are welcome.

- **Found a mismatched track?** [Open an issue](https://github.com/fadhilafif98/ytm-lite/issues/new?template=bug_report.yml) with the original track URL and expected audio track so we can refine the scoring rules in `src/core/matcher.ts`.
- **Developing locally?** Run `npm run build`, load `dist/` in `chrome://extensions` (or click reload after rebuilding), then refresh YouTube Music. Run typecheck and unit tests anytime with:
  ```bash
  npm run typecheck && npm test
  ```

## License

Licensed under the [GNU General Public License v3.0](LICENSE).

<br>

> [!WARNING]
> <h2>Legal disclaimer</h2>
> <p>This project is not affiliated with, funded, authorized or endorsed by YouTube, YouTube Music, Google LLC, or their affiliates and subsidiaries.</p>
>
> <p>All trademarks, service marks, and intellectual property rights referenced in this project belong to their respective owners.</p>

<br/>
