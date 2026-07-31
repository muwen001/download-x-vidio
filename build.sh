#!/usr/bin/env bash
# Build script: lint everything, (re)generate icons if missing, then zip the
# extension into dist/ for distribution / "Load unpacked" alternatives.
#
# Usage:
#   ./build.sh           # lint + icons + zip + unit tests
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
  python3 -m json.tool extension/manifest.json >/dev/null && green "  json ok: manifest.json" || fail "json: manifest.json"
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

# ---------- 4. Unit tests (pure functions, no network) ----------
bold "==> Unit tests"
if node test/unit.test.mjs >/tmp/dxv_unit.log 2>&1; then
  green "  unit tests passed"
else
  cat /tmp/dxv_unit.log
  fail "unit tests (see log above)"
fi

bold "==> Done"
echo "  version : $VERSION"
echo "  extension: $EXT_ZIP"
