#!/usr/bin/env bash
# Test harness for the native-messaging host.
#
# Modes:
#   ./test_host.sh                 # selftest: mock yt-dlp, asserts protocol
#   ./test_host.sh --selftest      # same, explicit
#   ./test_host.sh <url>           # real run with the real yt-dlp
#
# The selftest builds a fake yt-dlp script and points run_host.py at it via
# the $YT_DLP env var. It exercises:
#   - happy path (cookiesText -> --cookies in cmd, progress, complete ok)
#   - error path (ERROR line accumulated, classified, no mid-stream error)
#   - reveal command (type:"reveal" -> revealed response)
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
HOST_PY="$HERE/run_host.py"

green() { printf '\033[32m%s\033[0m\n' "$*"; }
red()   { printf '\033[31m%s\033[0m\n' "$*"; }
bold()  { printf '\033[1m%s\033[0m\n' "$*"; }

# Run one framed request against run_host.py; print all framed responses as
# a JSON array. $1 = mock yt-dlp path (or "" for real). $2 = url. $3 =
# request type ("download" default, or "reveal"). $4 = filepath (for reveal).
run_host() {
  local mock="$1" url="$2" rtype="${3:-download}" filepath="${4:-}"
  python3 - "$HOST_PY" "$mock" "$url" "$rtype" "$filepath" <<'PYEOF'
import json, os, struct, subprocess, sys
host_py, mock, url, rtype, filepath = sys.argv[1:6]
req = {
    "requestId": "selftest",
    "type": rtype,
    "url": url,
    "filepath": filepath,
    "options": {
        "outdir": os.path.expanduser("~/Downloads/x-videos"),
        "template": "%(uploader)s_%(id)s",
        "cookiesText": "# Netscape HTTP Cookie File\n.x.com\tTRUE\t/\tTRUE\t0\tct0\ttest\n",
        "writeInfoJson": False,
        "format": "bv*+ba/b",
        "mergeFormat": "mp4",
    },
}
env = dict(os.environ)
if mock:
    env["YT_DLP"] = mock
p = subprocess.Popen(["python3", host_py], stdin=subprocess.PIPE,
                     stdout=subprocess.PIPE, env=env)
data = json.dumps(req).encode()
p.stdin.write(struct.pack("<I", len(data)))
p.stdin.write(data)
p.stdin.flush()
msgs = []
while True:
    raw = p.stdout.read(4)
    if len(raw) < 4:
        break
    n, = struct.unpack("<I", raw)
    body = b""
    while len(body) < n:
        c = p.stdout.read(n - len(body))
        if not c: break
        body += c
    msgs.append(json.loads(body.decode()))
    if msgs[-1].get("type") in ("complete", "error", "revealed"):
        break
p.wait()
print(json.dumps(msgs))
PYEOF
}

assert_happy() {
  python3 - "$1" <<'PYEOF'
import json, sys
msgs = json.loads(sys.argv[1])
assert msgs, "no messages received"
types = [m.get("type") for m in msgs]
assert types[0] == "start", f"expected start first, got {types[0]}"
# Verify --cookies is in the command (cookiesText was supplied).
cmd = msgs[0].get("cmd", [])
assert "--cookies" in cmd, f"--cookies missing from cmd: {cmd}"
assert "progress" in types, f"expected at least one progress, got {types}"
prog = [m for m in msgs if m["type"] == "progress"]
assert prog[-1]["percent"] >= 100.0, f"last progress not 100%: {prog[-1]}"
comp = [m for m in msgs if m["type"] == "complete"][0]
assert comp["exitCode"] == 0, f"expected exit 0, got {comp}"
assert comp["filepath"] == "/tmp/mock_output.mp4", f"bad filepath: {comp}"
assert "error" not in types, f"unexpected error message: {types}"
print("  ✓ happy-path assertions passed:", types, "(--cookies present)")
PYEOF
}

assert_error() {
  python3 - "$1" <<'PYEOF'
import json, sys
msgs = json.loads(sys.argv[1])
assert msgs, "no messages received"
types = [m.get("type") for m in msgs]
assert types[0] == "start", f"expected start first, got {types[0]}"
assert "error" not in types, f"unexpected mid-stream error: {types}"
comp = [m for m in msgs if m["type"] == "complete"][0]
assert comp["exitCode"] == 1, f"expected exit 1, got {comp}"
# ERROR line must be accumulated into complete.message, classified.
assert "No video found" in comp.get("message", ""), f"classified msg missing: {comp}"
print("  ✓ error-path assertions passed:", types, "(ERROR classified)")
PYEOF
}

assert_reveal_missing() {
  python3 - "$1" <<'PYEOF'
import json, sys
msgs = json.loads(sys.argv[1])
assert msgs, "no messages received"
assert msgs[0]["type"] == "revealed", f"expected revealed, got {msgs[0]}"
assert msgs[0]["ok"] is False, f"expected ok=false, got {msgs[0]}"
print("  ✓ reveal-missing assertions passed:", msgs[0])
PYEOF
}

selftest() {
  bold "==> Selftest (mock yt-dlp, no network)"
  local tmp
  tmp="$(mktemp -d)"
  trap 'rm -rf "${tmp:-}"' EXIT
  local mock_ytdlp="$tmp/yt-dlp"

  # ---- happy path: cookiesText -> --cookies, 0->100% + filepath + exit 0 ----
  cat >"$mock_ytdlp" <<'MOCK'
#!/usr/bin/env bash
printf 'DXVPROG|  0.5%%|  1.20MiB/s|00:10\n'
printf 'DXVPROG| 50.0%%|  1.50MiB/s|00:05\n'
printf 'DXVPROG|100.0%%|  1.50MiB/s|00:00\n'
printf '/tmp/mock_output.mp4\n'
exit 0
MOCK
  chmod +x "$mock_ytdlp"

  echo "  running host with mock (happy path)..."
  local out
  out=$(run_host "$mock_ytdlp" "https://x.com/mock/status/1")
  echo "  responses: $out"
  assert_happy "$out"

  # ---- error path: retryable ERROR -> classified, no mid-stream error ----
  bold "==> Selftest (error path: mock yt-dlp fails with retryable error)"
  cat >"$mock_ytdlp" <<'MOCK'
#!/usr/bin/env bash
printf 'DXVPROG| 10.0%%|  1.00MiB/s|00:30\n'
printf 'ERROR: [twitter] 123: No video could be found in this tweet\n'
exit 1
MOCK
  chmod +x "$mock_ytdlp"

  echo "  running host with mock (error path)..."
  out=$(run_host "$mock_ytdlp" "https://x.com/mock/status/2")
  echo "  responses: $out"
  assert_error "$out"

  # ---- reveal command: nonexistent file -> revealed ok=false ----
  bold "==> Selftest (reveal command, missing file)"
  echo "  running host with type=reveal..."
  out=$(run_host "$mock_ytdlp" "https://x.com/mock/status/3" "reveal" "/tmp/dxv_nonexistent_file.mp4")
  echo "  responses: $out"
  assert_reveal_missing "$out"

  green "selftest passed"
}

real_run() {
  local url="${1:-https://x.com/_nonexistent_/status/0}"
  bold "==> Real run with yt-dlp (url=$url)"
  local out
  out=$(run_host "" "$url")
  python3 - "$out" <<'PYEOF'
import json, sys
for m in json.loads(sys.argv[1]):
    print("<< " + json.dumps(m, ensure_ascii=False))
PYEOF
}

case "${1:-}" in
  ""|--selftest) selftest ;;
  -h|--help)
    cat <<EOF
Usage: $0 [--selftest|<url>]
  (no arg) / --selftest : mock-yt-dlp selftest with assertions (no network)
  <url>                  : run real yt-dlp on <url>, print framed responses
EOF
    ;;
  *) real_run "$1" ;;
esac
