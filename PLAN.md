# PLAN — download-x-video (Chrome extension for downloading X/Twitter videos)

> Status: **Approved (defaults accepted)** — implementing.

## Summary
A Chrome MV3 extension that adds a one-click "Download" affordance on X (Twitter) video tweets, delegating the actual extraction/muxing to the locally-installed `yt-dlp` via a small **native-messaging host**. The extension is a thin UI/detection layer; `yt-dlp` is the authoritative download engine.

## Context (exploration findings)
- Empty greenfield directory; from-scratch build.
- `yt-dlp` v2026.06.20 at `/Users/share/.local/bin/yt-dlp`; its `twitter` extractor resolves `x.com` URLs and handles format selection, HLS fetch, muxing via ffmpeg, cookies, metadata, retries/resume.
- `ffmpeg` at `/opt/homebrew/bin/ffmpeg`.
- Sibling projects under `~/Downloads/pi/` use Python + `PLAN.md`/`README.md`.
- Target: Chrome MV3 (service worker, `chrome.*` APIs).

## System Impact
- **Source of truth for downloads** = `yt-dlp` (maintained extractor). The extension never re-implements HLS/X-API logic; it only detects a video tweet and forwards the permalink.
- **State ownership**: the **background service worker** owns download state (per `requestId`), mirrored to `chrome.storage.session` (keyed per tab) so it survives SW idle-out and popup reopens. Content toast + popup are *read-only views* of that state (no duplicated state).
- **Boundary**: extension = UI + detection + native-port management; native host = `yt-dlp` invocation + progress streaming + file writing. The host writes the file directly to disk; the extension never handles large media blobs (no `downloads` permission needed).
- **Lifecycle**: content script detects video → reports `VIDEO_STATUS` → user clicks Download (toast or popup) → background opens native port, sends one request → host streams `start → progress* → complete|error` → host exits, port disconnects, badge updates to ✓/!. An open native port keeps the SW alive for the download's duration.
- **Auth**: `--cookies-from-browser chrome` reuses the user's Chrome X login → login-gated (protected/followed) videos download with no manual cookie export. Disablable in settings.

## Approach
Native-messaging host that shells out to `yt-dlp`, streaming progress back as length-prefixed JSON messages. This is the smallest solution that stays robust against X changes (yt-dlp updates absorb them). The pure-browser alternative (JS HLS demuxer + X API reverse-engineering) is rejected as brittle/duplicated.

Progress mechanism: the host passes `--progress --newline --progress-template 'DXVPROG|%(progress._percent_str)s|%(progress._speed_str)s|%(progress._eta_str)s' --print after_move:filepath`. The `DXVPROG|` prefix makes progress lines machine-parseable and is **forced even on non-TTY pipes** by `--progress`.

**Critical gotcha (verified):** `--print` sets `forceprint=True`, which makes yt-dlp auto-set `quiet=True` → `noprogress=True` → `QuietMultilinePrinter`, suppressing ALL progress. The explicit `--progress` flag (`noprogress=False`) overrides this so the `--progress-template` lines stream. Without it, the host emits only `start`+`complete` and the extension's progress bar never updates.

Native messaging protocol (4-byte LE length-prefixed UTF-8 JSON):
- **Ext → host**: `{requestId, url, options:{outdir, template, cookiesFromBrowser, writeInfoJson, format, mergeFormat}}`
- **Host → ext** (stream): `{requestId, type:"start"|"progress"|"complete"|"error", ...}`. `progress` carries `percent/speed/eta`; `complete` carries `exitCode/filepath` (filepath via `--print after_move:filepath`). Progress is throttled to ≥0.2s between messages to avoid flooding the UI.

## Changes (file list)

### `host/` — native messaging host (the download engine)
- `host/run_host.py` — reads one request, expands `~` in outdir, builds the `yt-dlp` command (`--newline --no-colors --no-playlist -o <outtmpl> -f <fmt> --merge-output-format <fmt> --print after_move:filepath`, optional `--write-info-json`, optional `--cookies-from-browser chrome`), runs it as a subprocess, parses `[download] N% of X at Y ETA Z` lines into progress messages, captures the printed final filepath, and emits `complete`/`error`.
- `host/run_host.sh` — thin executable wrapper (`exec python3 run_host.py`); referenced by the host manifest so Chrome executes it on macOS.
- `host/install_host.sh` — takes `<extension-id>` as arg, writes `~/Library/Application Support/Google/Chrome/NativeMessagingHosts/com.dl.xvideo.json` with `path` = absolute `run_host.sh` and `allowed_origins` = `chrome-extension://<id>/`. Prints clear next-step instructions if no arg.
- `host/com.dl.xvideo.json.template` — reference copy of the manifest shape.
- `host/test_host.sh` — standalone protocol test: pipes a length-prefixed request to `run_host.py` and decodes the framed responses (used for backend verification without Chrome).

### `extension/` — the MV3 extension (UI + detection + port management)
- `extension/manifest.json` — MV3; `permissions:["nativeMessaging","storage","tabs","activeActive"]`; `host_permissions` for `x.com`/`twitter.com`; service worker `background.js`; content script `content.js`+`content.css` on x.com/twitter.com; action popup.
- `extension/background.js` — default settings on install; message router (`VIDEO_STATUS`, `GET_STATE`, `DOWNLOAD_START`, `GET_SETTINGS`, `SAVE_SETTINGS`); `startDownload()` opens `chrome.runtime.connectNative('com.dl.xvideo')`, posts the request, maps host messages → state (mirrored to `chrome.storage.session` per tab), updates badge, forwards `STATE` to content (via `chrome.tabs.sendMessage`) + popup (via `chrome.runtime.sendMessage`). Guards against `VIDEO_STATUS` clobbering an in-progress download.
- `extension/content.js` — SPA-aware video detection (MutationObserver + URL-change shim + 1.5s poll); injects a fixed bottom-right floating "⬇ Download" button + progress toast; reports `VIDEO_STATUS`; on click sends `DOWNLOAD_START`; renders `STATE` updates into the toast.
- `extension/content.css` — button + toast styling (high z-index, fixed position).
- `extension/popup.html` / `popup.css` / `popup.js` — shows current tab state + Download button + live progress bar; settings form (outdir, template, use-Chrome-cookies, save .info.json, format, merge format) persisted to `chrome.storage.local`; polls + listens for `STATE`.

### `README.md`
- Overview, one-time install steps (load unpacked → copy ID → `install_host.sh <id>`), usage, settings, troubleshooting (host not found / cookies keychain prompt / no video).

## Verification (all run ✅)
1. **Syntax/lint**: `bash -n` on all `.sh`; `python3 -m py_compile host/run_host.py`; `python3 -m json.tool` on `manifest.json` + host template — all pass.
2. **Host protocol smoke test (auto)**: `host/test_host.sh` (bogus URL) → framed `start` → `error` messages, clean exit. ✅
3. **Host real download (auto)**: real native X video tweet through `run_host.py` → `start` → **192 throttled progress messages** (first 0.8% … last 100%) → `complete` exit 0 + correct filepath; 80MB MP4 produced. ✅
4. **Extension load (manual, left to user)**: load unpacked extension → run `install_host.sh <id>` → open a public X video tweet (logged into X) → click floating Download → confirm `~/Downloads/x-videos/<author>_<id>.mp4` (+ `.info.json`) appears with live progress + ✓ badge.
5. **Edge cases**: tweet with no video → button hidden / "No video"; login-gated tweet → works with cookies-from-browser; invalid URL → `error` toast/! badge.
