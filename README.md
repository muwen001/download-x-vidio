# download-x-vidio

A Chrome extension that adds a one-click **Download** button to X (Twitter) video tweets. The actual download is done by the locally-installed [`yt-dlp`](https://github.com/yt-dlp/yt-dlp) through a small **native-messaging host**, so it handles HLS, muxing (via `ffmpeg`), format selection, login-gated videos (via your Chrome cookies), metadata, retries, and resume — the extension is just a thin UI + detection layer.

```
download-x-vidio/
├── PLAN.md                 # design doc
├── README.md               # this file
├── build.sh                # lint + icons + zip + host selftest (one-shot pipeline)
├── extension/              # the Chrome MV3 extension (load this folder as unpacked)
│   ├── manifest.json
│   ├── background.js       # service worker: state + native port
│   ├── content.js          # video detection + floating button + toast
│   ├── content.css
│   ├── popup.html / .css / .js
│   └── icons/              # 16/48/128 PNGs (+ make_icons.py to regenerate)
└── host/                   # native-messaging host (runs yt-dlp)
    ├── run_host.py         # the host logic
    ├── run_host.sh         # executable wrapper (referenced by the manifest)
    ├── install_host.sh     # one-time installer (needs your extension ID)
    ├── com.dl.xvidio.json.template
    └── test_host.sh        # selftest (mock yt-dlp, asserts) or real-url run
```

## Requirements

- macOS (the installer writes to `~/Library/Application Support/Google/Chrome/NativeMessagingHosts`; adapt for Linux/Windows if needed).
- Google Chrome (or any Chromium that supports MV3 + native messaging).
- `yt-dlp` on `PATH` (or at `/Users/share/.local/bin/yt-dlp`) and `ffmpeg` on `PATH`.

Check:

```sh
yt-dlp --version && ffmpeg -version | head -1
```

## One-time install

1. **Load the extension**
   - Open `chrome://extensions`
   - Toggle **Developer mode** (top-right)
   - **Load unpacked** → select `download-x-vidio/extension/`
   - Note the **32-character Extension ID** on the extension's card.

2. **Install the native host** (lets the extension talk to `yt-dlp`):

   ```sh
   cd download-x-vidio
   host/install_host.sh <paste-extension-id-here>
   ```

   This writes `~/Library/Application Support/Google/Chrome/NativeMessagingHosts/com.dl.xvidio.json`. (Re-run it if you move the project folder.)

3. **Verify the host without Chrome** (optional but recommended):

   ```sh
   host/test_host.sh
   # or with a real tweet: host/test_host.sh https://x.com/<user>/status/<id>
   ```

   You should see framed JSON messages: `start`, then `progress`/`error`, then `complete`.

## Usage

- Open any X tweet that contains a video (URL like `x.com/<user>/status/<id>`).
- A floating **⬇ Download** button appears bottom-right. Click it.
- A progress toast shows the percent/speed/ETA; the extension badge shows live percent, then **✓** on success (or **!** on error).
- Files land in `~/Downloads/x-videos/<uploader>_<id>.mp4` (plus a `<...>.info.json` sidecar by default).
- You can also trigger download from the extension's popup (toolbar icon) and adjust settings there (output folder, filename template, cookies, metadata, format, merge format).

## Auth: login-gated videos

By default the host passes `--cookies-from-browser chrome`, so `yt-dlp` reuses your Chrome X login — protected tweets you can see, and media requiring login, download without exporting cookies. **First run** may prompt macOS Keychain access (Chrome's cookie encryption) — click **Allow**. Turn this off in popup Settings if you only want public/guest downloads.

## Troubleshooting

| Symptom | Fix |
|---|---|
| Toast shows `Cannot connect to native host…` / **!** badge | Run `host/install_host.sh <extension-id>` and ensure the ID matches `chrome://extensions`. Reload the extension. |
| `yt-dlp: command not found` in toast | Put `yt-dlp` on `PATH`, or edit `host/run_host.py` `YT_DLP`. |
| Downloads fail / format errors | `yt-dlp` may be outdated; run `yt-dlp -U`. |
| Keychain prompt loops | Click **Always Allow**, or disable "Use Chrome cookies" in settings. |
| Button doesn't appear | The tweet URL must contain `/status/<id>` and a `<video>` must be present. Wait a moment; the page is re-scanned every 1.5s. |

## Notes

- The extension never downloads media itself; it forwards the tweet URL to the native host, which runs `yt-dlp`. State (per-tab progress) lives in the service worker + `chrome.storage.session`.
- If you move the project folder, both the extension (load unpacked path) and the host manifest (`path`) change — re-run `install_host.sh`.

## Development

```sh
./build.sh            # lint + (re)generate icons + zip into dist/ + host selftest
./build.sh --no-lint  # skip lint, just re-zip
./host/test_host.sh   # mock-yt-dlp selftest (no network, asserts protocol + state machine)
./host/test_host.sh https://x.com/<user>/status/<id>   # real run, print framed responses
```

`./build.sh` is the one-shot pipeline: it syntax-checks every shell/Python/JSON/JS file, regenerates `extension/icons/*.png` if missing, packages `extension/` and `host/` into `dist/download-x-video-<version>.zip` and `dist/download-x-video-host-<version>.zip`, then runs the host selftest. The selftest points `run_host.py` at a fake `yt-dlp` via the `YT_DLP` env var (no network), exercises both the happy path (`start → progress* → complete` exit 0 with the printed filepath) and the error path (`start → progress → complete` exit 1 with the accumulated `ERROR:` line as the message), and asserts the framed protocol — so `./build.sh` passing means the host layer is correct end-to-end without touching X.

Icons are produced by `extension/icons/make_icons.py` (PIL): `rm extension/icons/*.png && ./build.sh` regenerates them.
