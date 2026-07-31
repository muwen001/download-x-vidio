# PLAN — download-x-video (Chrome extension for downloading X/Twitter videos)

> Status: **v1.0.0 implemented (pure frontend, native host removed)** — see README.md and CHANGELOG.md for the current architecture.

## Summary (v1.0.0)
A Chrome MV3 extension that adds a one-click "Download" button on X (Twitter) video tweets. **Pure client-side**: the extension authenticates with the user's X session (`chrome.cookies`), resolves the best MP4 via X's own APIs, and saves it with `chrome.downloads`. No native host, no yt-dlp, no install, no manifest, no restart.

## Context
- v0.x used a native-messaging host running `yt-dlp`. Field failures proved the chain fragile: manifest absolute path breaks on folder move; Chrome caches manifests at startup; Chrome spawns hosts with a minimal PATH (missing python3/ffmpeg); MV3 SW suspension tears down the native port mid-download → misleading `Native host has exited`.
- GitHub research (2026-07): [Teylersf/x-video-downloader](https://github.com/Teylersf/x-video-downloader) (pure frontend: Bearer + cookies + v1.1/GraphQL + downloads API), [mkubicek/xTap](https://github.com/mkubicek/xTap) (HTTP daemon + one-shot native bootstrap), [jdb8/twitter-video-dl-extension](https://github.com/jdb8/twitter-video-dl-extension) (client-side + ffmpeg.wasm), [proprietary/twitter-video-downloader](https://github.com/proprietary/twitter-video-downloader) (API with cookies).
- Chosen: pure-frontend architecture (zero-install, no fragile host chain), with a logged-out syndication fallback.

## Architecture (v1.0.0)

```
content.js ──► background.js (SW) ──► X API (v1.1 → GraphQL → Syndication)
                    │                        │
                    │                        ▼
             chrome.storage.session    best video/mp4 CDN URL
             (per-tab state)                 │
                    │                        ▼
                    ▼                  chrome.downloads.download
              popup.js / content toast ◄── downloads.onChanged (progress)
```

- **Auth**: `chrome.cookies` (ct0 + Cookie header) + X public Bearer token (page-bundle extraction preferred, public token fallback).
- **Lookup layers** (in order): v1.1 `statuses/show.json` (login) → GraphQL `TweetResultByRestId` (login, several known query IDs) → Syndication API (public, no login).
- **Download**: highest-bitrate `video/mp4` variant → `chrome.downloads` (browser download manager — immune to SW suspension).
- **Progress**: `chrome.downloads.onChanged` → percent/speed/ETA into tab state; `chrome.downloads.show()` for Finder reveal.
- **State ownership**: background service worker owns per-tab state in `chrome.storage.session`; content toast + popup are read-only views.

## Key decisions
- Pure functions live in `extension/core.js` (unit-tested by `test/unit.test.mjs`); `background.js` imports them as an ES module (`"type": "module"` in manifest).
- `.info.json` sidecar uses a `data:` URL (MV3 SW blob URLs are unreliable with `chrome.downloads`).
- Content-script button injection marks video-less articles `novideo` so lazy-loaded/guest-wall videos can be picked up on a later scan.
- Known limitations: HLS-only tweets are unsupported (clear error surfaced); logged-out users can only download public tweets (syndication fallback).

## Verification
- `./build.sh`: lint (JSON/JS syntax) + icons + zip to `dist/download-x-video-<version>.zip` + unit tests.
- E2E via agent-browser (Chrome for Testing, unpacked load): real tweet (PixelAigc status 2083042862204367085) downloaded → MP4 (1.46 MB, valid ISO MP4) + `.info.json` sidecar landed in `~/Downloads/x-videos/YYYY-MM-DD/`; state machine reached `done` with percent 100.
