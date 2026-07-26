#!/usr/bin/env python3
"""Native messaging host for download-x-video.

Chrome launches this via stdin/stdout using the native-messaging protocol:
each message is a 4-byte little-endian unsigned int length followed by UTF-8
JSON (no trailing newline). We read ONE request, run yt-dlp as a subprocess,
stream progress messages back, then emit a terminal message and exit.

Request shapes:
    {"requestId","type":"download"|"reveal"(default download),
     "url":"https://x.com/.../status/123",
     "options":{"outdir","template","cookiesText","writeInfoJson",
                "format","mergeFormat"}}
    {"requestId","type":"reveal","filepath":"/abs/path.mp4"}

Response shapes (any number, then terminal):
    {"requestId","type":"start","cmd":[...]}
    {"requestId","type":"progress","percent":12.3,"speed":"1.2MiB/s","eta":"00:07","message":"retrying..."}
    {"requestId","type":"complete","exitCode":0,"filepath":"/abs/path.mp4","message":"..."}
    {"requestId","type":"error","message":"..."}
    {"requestId","type":"revealed","ok":true}

Progress is emitted by yt-dlp via `--progress-template` with a `DXVPROG|`
prefix so we get machine-parseable fields even when stdout is a pipe. ERROR
lines are accumulated and reported together at completion (no mid-stream
error messages that would flip UI state back and forth). Transient failures
("No video could be found", rate-limit, auth) are retried with exponential
backoff up to 3 times.
"""
import json
import os
import re
import shutil
import struct
import subprocess
import sys
import tempfile
import time
import traceback

# Resolve yt-dlp once, in priority order:
#   1) explicit $YT_DLP override
#   2) anything on PATH (portable across machines)
#   3) the known absolute install on this developer machine (last-resort fallback)
YT_DLP = (
    os.environ.get("YT_DLP")
    or shutil.which("yt-dlp")
    or "/Users/share/.local/bin/yt-dlp"
)

PROGRESS_PREFIX = "DXVPROG|"
# yt-dlp prints one such line per progress tick (forced even on non-TTY pipes).
PROGRESS_TEMPLATE = (
    PROGRESS_PREFIX
    + "%(progress._percent_str)s|%(progress._speed_str)s|%(progress._eta_str)s"
)
PROGRESS_MIN_INTERVAL = 0.2  # seconds between emitted progress messages

# Diagnostic log: append to /tmp/dxv_host.log so we can tell whether Chrome
# actually launched the host, and what request it received. Safe to delete.
LOG_PATH = "/tmp/dxv_host.log"

def log(msg):
    import time as _t
    try:
        with open(LOG_PATH, "a") as _f:
            _f.write(f"{_t.strftime('%Y-%m-%d %H:%M:%S')} {msg}\n")
    except Exception:
        pass

# Matches an absolute filepath printed by `--print after_move:filepath`:
# POSIX (/foo/bar), UNC (//server/share), or Windows drive letter (C:\...).
PATH_RE = re.compile(r"^(?:[A-Za-z]:[\\/]|/|\\\\)")

MAX_RETRIES = 3
# Substrings that mark an error as worth retrying (transient failures).
RETRYABLE_ERROR_MARKERS = (
    "No video could be found",
    "Rate limit",
    "Could not authenticate",
    "Temporary",
    "timed out",
    "Connection",
)


def read_msg():
    """Read one length-prefixed JSON message from stdin. Return None on EOF."""
    raw = sys.stdin.buffer.read(4)
    if len(raw) < 4:
        return None
    (n,) = struct.unpack("<I", raw)
    if n <= 0:
        return None
    if n > 16 * 1024 * 1024:  # sanity guard against a hostile/buggy length
        return None
    data = b""
    while len(data) < n:
        chunk = sys.stdin.buffer.read(n - len(data))
        if not chunk:
            break
        data += chunk
    return json.loads(data.decode("utf-8"))


def send(obj):
    """Write one length-prefixed JSON message to stdout and flush."""
    data = json.dumps(obj, ensure_ascii=False).encode("utf-8")
    sys.stdout.buffer.write(struct.pack("<I", len(data)))
    sys.stdout.buffer.write(data)
    sys.stdout.buffer.flush()


def parse_progress(line):
    """Parse a 'DXVPROG|pct|speed|eta' line into (percent, speed, eta)."""
    parts = line.split("|")
    try:
        pct = float(parts[1].strip().rstrip("%")) if len(parts) > 1 else 0.0
    except ValueError:
        pct = 0.0
    speed = parts[2].strip() if len(parts) > 2 else ""
    eta = parts[3].strip() if len(parts) > 3 else ""
    if speed in ("Unknown", "NA"):
        speed = ""
    if eta in ("Unknown", "NA"):
        eta = ""
    return pct, speed, eta


def classify_error(text):
    """Map a raw yt-dlp ERROR line to a friendlier, actionable message."""
    t = text or ""
    lower = t.lower()
    if "yt-dlp is outdated" in lower or "update yt-dlp" in lower:
        return "yt-dlp is outdated. Run: yt-dlp -U"
    if "no video could be found" in lower:
        return "No video found (tweet may be deleted, has no video, or needs login)"
    if "could not authenticate" in lower or "sign in" in lower or "login" in lower:
        return "Login required — enable 'Use browser session' in popup settings"
    if "rate limit" in lower or "429" in t:
        return "X rate limit reached, retry later"
    if "private" in lower or "protected" in lower:
        return "Tweet is private/protected — must be following the author"
    return t


def is_retryable(error_text):
    t = (error_text or "").lower()
    return any(m.lower() in t for m in RETRYABLE_ERROR_MARKERS)


def build_cmd(req, cookies_path=None):
    """Build the yt-dlp command line. Returns (cmd, rid) or (None, rid, msg)."""
    rid = req.get("requestId", "")
    url = req.get("url", "")
    opt = req.get("options", {}) or {}
    if not url:
        return None, rid, "No URL provided"
    outdir = os.path.expanduser(opt.get("outdir") or "~/Downloads/x-videos")
    # Organise downloads into date-based sub-folders (YYYY-MM-DD).
    outdir = os.path.join(outdir, time.strftime("%Y-%m-%d"))
    template = opt.get("template") or "%(uploader)s_%(id)s"
    try:
        os.makedirs(outdir, exist_ok=True)
    except Exception as e:  # noqa: BLE001
        return None, rid, f"Cannot create outdir {outdir}: {e}"
    outtmpl = os.path.join(outdir, template + ".%(ext)s")
    fmt = opt.get("format") or "bv*+ba/b"
    merge = opt.get("mergeFormat") or "mp4"
    # NOTE: --print sets forceprint=True -> yt-dlp auto-sets quiet=noprogress=True,
    # which would use QuietMultilinePrinter and suppress ALL progress. --progress
    # forces noprogress=False explicitly so --progress-template lines stream.
    cmd = [
        YT_DLP, "--newline", "--no-colors", "--no-playlist", "--progress",
        "-o", outtmpl, "-f", fmt, "--merge-output-format", merge,
        "--progress-template", PROGRESS_TEMPLATE,
        "--print", "after_move:filepath",
    ]
    if opt.get("writeInfoJson"):
        cmd.append("--write-info-json")
    # Cookies: the extension serializes x.com/twitter.com session cookies
    # (incl. httpOnly) to Netscape format; we write them to a temp file and
    # pass --cookies <path>. This replaces the brittle --cookies-from-browser
    # chrome path (which fails when Chrome is running / triggers Keychain).
    if cookies_path:
        cmd += ["--cookies", cookies_path]
    cmd.append(url)
    return cmd, rid, None


def run_ytdlp_once(cmd, rid):
    """Run yt-dlp once. Returns (exit_code, filepath, errors) where errors is
    a list of accumulated ERROR lines. Streams progress to the extension."""
    try:
        proc = subprocess.Popen(
            cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
            text=True, bufsize=1)
    except Exception as e:  # noqa: BLE001
        send({"requestId": rid, "type": "error",
              "message": f"Failed to launch yt-dlp: {e}"})
        return 1, "", [f"Failed to launch yt-dlp: {e}"]
    filepath = ""
    errors = []
    last_send = 0.0
    sent_any = False
    for line in proc.stdout:
        line = line.rstrip("\n")
        if not line:
            continue
        if line.startswith(PROGRESS_PREFIX):
            pct, speed, eta = parse_progress(line)
            now = time.monotonic()
            final = pct >= 100.0
            if (not sent_any) or final or (now - last_send) >= PROGRESS_MIN_INTERVAL:
                send({"requestId": rid, "type": "progress",
                      "percent": pct, "speed": speed, "eta": eta})
                last_send = now
                sent_any = True
            continue
        if line.startswith("ERROR"):
            errors.append(line)
            continue
        # `--print after_move:filepath` emits a plain absolute path with no
        # bracket/prefix. Use a regex to avoid mistaking random log lines
        # (which often contain '/' mid-sentence) for the filepath.
        if not filepath and PATH_RE.match(line):
            filepath = line.strip()
    rc = proc.wait()
    return rc, filepath, errors


def handle_download(req):
    rid = req.get("requestId", "")
    opt = req.get("options", {}) or {}

    # If the extension supplied session cookies, write them to a temp file.
    cookies_text = opt.get("cookiesText", "")
    cookies_path = ""
    if cookies_text:
        fd, cookies_path = tempfile.mkstemp(suffix=".txt", prefix="dxv_cookies_")
        try:
            with os.fdopen(fd, "w") as f:
                f.write(cookies_text)
            os.chmod(cookies_path, 0o600)
        except Exception:
            try: os.unlink(cookies_path)
            except Exception: pass
            cookies_path = ""

    try:
        cmd, rid2, err = build_cmd(req, cookies_path=cookies_path)
        if cmd is None:
            send({"requestId": rid2, "type": "error", "message": err})
            return
        rid = rid2
        send({"requestId": rid, "type": "start", "cmd": cmd})

        attempt = 0
        while True:
            attempt += 1
            rc, filepath, errors = run_ytdlp_once(cmd, rid)
            if rc == 0:
                send({"requestId": rid, "type": "complete",
                      "exitCode": 0, "filepath": filepath, "message": ""})
                return
            # Failure: combine ERROR lines into one message.
            raw_err = "\n".join(errors).strip() or f"yt-dlp exit {rc}"
            retryable = is_retryable(raw_err) and attempt <= MAX_RETRIES
            if retryable:
                wait = 2 ** (attempt - 1)  # 1s, 2s, 4s
                send({"requestId": rid, "type": "progress",
                      "percent": 0, "speed": "", "eta": "",
                      "message": f"Retrying ({attempt}/{MAX_RETRIES}) in {wait}s..."})
                time.sleep(wait)
                continue
            # Not retryable or retries exhausted: report classified error.
            friendly = classify_error(raw_err)
            send({"requestId": rid, "type": "complete",
                  "exitCode": rc, "filepath": filepath, "message": friendly})
            return
    finally:
        if cookies_path and os.path.exists(cookies_path):
            try: os.unlink(cookies_path)
            except Exception: pass


def handle_reveal(req):
    rid = req.get("requestId", "")
    filepath = req.get("filepath", "")
    if not filepath:
        send({"requestId": rid, "type": "revealed", "ok": False,
              "error": "no filepath"})
        return
    if not os.path.exists(filepath):
        send({"requestId": rid, "type": "revealed", "ok": False,
              "error": "file not found"})
        return
    # macOS: `open -R <file>` reveals the file in Finder.
    # Linux/Windows would use xdg-open / explorer.exe respectively; we keep
    # macOS-only per project scope.
    try:
        subprocess.run(["open", "-R", filepath], check=False)
        send({"requestId": rid, "type": "revealed", "ok": True})
    except Exception as e:  # noqa: BLE001
        send({"requestId": rid, "type": "revealed", "ok": False,
              "error": str(e)})


def main():
    log("host launched (pid=%d)" % os.getpid())
    req = read_msg()
    if not req:
        log("host: no request (EOF on stdin), exiting")
        return
    msg_type = req.get("type", "download")
    log("host: request type=%s url=%s" % (msg_type, req.get("url", req.get("filepath", ""))))
    if msg_type == "reveal":
        handle_reveal(req)
    else:
        handle_download(req)
    log("host: done, exiting (pid=%d)" % os.getpid())


if __name__ == "__main__":
    try:
        main()
    except Exception as e:  # noqa: BLE001
        log("host CRASH: %s" % e)
        try:
            send({"requestId": "", "type": "error",
                  "message": f"Host crash: {e}\n{traceback.format_exc()}"})
        except Exception:
            pass
        sys.exit(1)
