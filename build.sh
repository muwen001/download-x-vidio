#!/usr/bin/env bash
# Build script: lint everything, (re)generate icons if missing, then zip the
# extension into dist/ for distribution / "Load unpacked" alternatives.
#
# Usage:
#   ./build.sh           # lint + icons + zip
#   ./build.sh --no-lint # skip lint step (faster, for repeat zips)
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT"

DO_LINT=1
[[ "${1:-}" == "--no-lint" ]] && DO_LINT=0

red()   { printf '\033[31m%s\033[0m\n' "$*"; }
green() { printf '\033[32m%s\033[0m\n' "$*"; }
bold()  { printf '\033[1m%s\033[0m\n' "$*"; }

fail() { red "FAIL: $*"; exit 1; }

# ---------- 1. Lint ----------
if [[ "$DO_LINT" == "1" ]]; then
  bold "==> Lint"
  bash -n host/*.sh        && green "  shell syntax ok"   || fail "shell syntax"
  python3 -m py_compile host/run_host.py && green "  py compile ok"  || fail "py compile"
  for j in extension/manifest.json host/com.dl.xvidio.json.template; do
    python3 -m json.tool "$j" >/dev/null && green "  json ok: $j" || fail "json: $j"
  done
  for f in extension/*.js; do
    node --check "$f" >/dev/null && green "  js ok: $f" || fail "js: $f"
  done
fi

# ---------- 2. Icons ----------
bold "==> Icons"
if [[ ! -f extension/icons/icon16.png || ! -f extension/icons/icon48.png || ! -f extension/icons/icon128.png ]]; then
  python3 extension/icons/make_icons.py
else
  green "  icons already present (run 'rm extension/icons/*.png' to regenerate)"
fi

# ---------- 3. Version ----------
VERSION="$(python3 -c 'import json,sys; print(json.load(open("extension/manifest.json"))["version"])')"
NAME="download-x-video"
EXT_ZIP="dist/${NAME}-${VERSION}.zip"

bold "==> Package"
rm -rf dist
mkdir -p dist
# Zip the extension folder's *contents* (so unzipping gives a flat folder
# you can "Load unpacked"). Exclude the icon generator script and caches.
( cd extension && zip -qrX "$ROOT/$EXT_ZIP" . \
    -x 'icons/make_icons.py' -x '*.pyc' -x '__pycache__/*' )
green "  wrote $EXT_ZIP"

# Also ship the host as a separate zip (the native installer + scripts).
HOST_ZIP="dist/${NAME}-host-${VERSION}.zip"
( cd host && zip -qrX "$ROOT/$HOST_ZIP" . -x '*.pyc' -x '__pycache__/*' )
green "  wrote $HOST_ZIP"

# ---------- 4. Host selftest (no network) ----------
bold "==> Host selftest"
if "$ROOT/host/test_host.sh" --selftest >/tmp/dxv_selftest.log 2>&1; then
  green "  host selftest passed"
else
  cat /tmp/dxv_selftest.log
  fail "host selftest (see log above)"
fi

bold "==> Done"
echo "  version : $VERSION"
echo "  extension: $EXT_ZIP"
echo "  host     : $HOST_ZIP"
