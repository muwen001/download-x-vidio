# download-x-video

A Chrome extension that adds a one-click **Download** button to X (Twitter) video tweets. **Pure client-side**: it uses your logged-in X browser session and X's own public APIs to resolve the highest-quality MP4, then saves it via Chrome's download manager. No native host, no yt-dlp, no install steps, no third-party servers.

```
download-x-video/
├── README.md               # this file
├── build.sh                # lint + icons + zip + unit tests (one-shot pipeline)
├── extension/              # the Chrome MV3 extension (load this folder as unpacked)
│   ├── manifest.json
│   ├── background.js       # service worker: auth + X API lookup + downloads
│   ├── core.js             # pure helpers (filename, variant selection) — unit-tested
│   ├── content.js          # video detection + per-tweet button + progress toast
│   ├── content.css
│   ├── popup.html / .css / .js
│   └── icons/              # 16/48/128 PNGs (+ make_icons.py to regenerate)
└── test/
    └── unit.test.mjs       # unit tests for core.js (no network, no browser)
```

## Why this architecture (v1.0.0)

v0.x used a native-messaging host that launched `yt-dlp`. That chain was fragile:
the host manifest baked in an absolute path (breaking when the folder moved), Chrome
cached the manifest at startup (needing a full restart after fixes), Chrome spawned
the host with a minimal PATH (missing python3/ffmpeg), and MV3 service-worker
suspension tore down the native port mid-download — producing the misleading
`Native host has exited` error.

v1.0.0 removes the host entirely. The extension:

1. Reads your x.com session via the `chrome.cookies` API (CSRF `ct0` + cookie header),
   and uses X's public app Bearer token (extracted from the page bundle, with a
   known public fallback).
2. Resolves the video through three layers, in order:
   - **X v1.1 REST API** (`statuses/show.json`) — needs login; richest metadata.
   - **GraphQL** `TweetResultByRestId` — needs login; several known query IDs tried.
   - **Syndication API** (public, no login) — works for public tweets even logged out.
3. Picks the **highest-bitrate `video/mp4` variant** and saves it via
   `chrome.downloads` — the browser's own download manager, which is immune to
   service-worker suspension and needs no external tooling.
4. Tracks progress from `chrome.downloads.onChanged` (percent + speed + ETA).

No install. No manifest. No restart. Move the folder, switch browsers/profiles —
it just works.

## Install

1. Open `chrome://extensions`
2. Toggle **Developer mode** (top-right)
3. **Load unpacked** → select `download-x-video/extension/`

That's it. (The extension ID is stable thanks to the `key` in `manifest.json`.)

## Usage

- Open any X tweet that contains a video (`x.com/<user>/status/<id>`).
- Click the **⬇** button in the tweet's action bar (or the extension's toolbar
  popup → Download).
- A progress toast shows percent/speed/ETA; the extension badge shows the live
  percent, then **✓** on success (or **!** on error).
- Files land in `~/Downloads/x-videos/YYYY-MM-DD/<uploader>_<id>.mp4` plus a
  `<...>.info.json` metadata sidecar (toggleable).
- After a successful download, the toast offers **Show in Finder** (reveals the
  file via `chrome.downloads.show`).

## Auth: login-gated / private tweets

- **Logged in to X** (the normal case): v1.1/GraphQL resolve the tweet with your
  session — protected and login-gated videos download exactly as you see them.
- **Logged out**: public tweets still work via the syndication fallback;
  login-gated ones fail with a clear error.
- First run on a fresh tab may briefly show `Starting…` while the Bearer token
  is extracted.

## Settings (popup)

| Setting | Default | Meaning |
|---|---|---|
| Output folder | `~/Downloads/x-videos` | Where files go (a date subfolder is appended) |
| Filename template | `%(uploader)s_%(id)s` | Supports `%(uploader)s`, `%(id)s`, `%(title)s` |
| Use browser session | on | Use x.com session cookies for API calls |
| Save .info.json | on | Write the tweet JSON sidecar |

## Troubleshooting

| Symptom | Fix |
|---|---|
| `✗ X API error 403` on a logged-out tab | Log in to X, or it's a protected/deleted tweet |
| `✗ No MP4 variant…` | The tweet is HLS-only (rare) — not supported by this client-side design |
| Button doesn't appear | Tweet must have a `/status/<id>` URL and a `<video>`; X hides the action bar on the logged-out wall — log in |
| Downloads to wrong folder | Check the popup "Output folder" setting |
| Progress stuck at 0% | The CDN URL is being resolved; large files show the first bytes only after a few seconds |

## Development

```sh
./build.sh            # lint + (re)generate icons + zip into dist/ + unit tests
./build.sh --no-lint  # skip lint, just re-zip
node test/unit.test.mjs   # unit tests for core.js (no network)
```

`./build.sh` is the one-shot pipeline: it syntax-checks every JSON/JS file,
regenerates `extension/icons/*.png` if missing, packages `extension/` into
`dist/download-x-video-<version>.zip`, then runs the unit tests.

Icons are produced by `extension/icons/make_icons.py` (PIL):
`rm extension/icons/*.png && ./build.sh` regenerates them.
