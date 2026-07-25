#!/usr/bin/env bash
# Installs the download-x-vidio native messaging host manifest for Chrome (macOS).
set -euo pipefail

HOST_NAME="com.dl.xvidio"
PROJECT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
HOST_BIN="$PROJECT_DIR/host/run_host.sh"

if [ "$#" -lt 1 ]; then
  cat <<EOF
Usage: $0 <extension-id>

1) Load the unpacked extension:
     Chrome -> chrome://extensions -> enable Developer mode
     -> "Load unpacked" -> select: $PROJECT_DIR/extension
2) Copy the 32-character Extension ID shown on the extension's card.
3) Re-run this script with that ID:

     $0 <extension-id>

EOF
  exit 1
fi

EXT_ID="$1"
DEST_DIR="$HOME/Library/Application Support/Google/Chrome/NativeMessagingHosts"
DEST="$DEST_DIR/$HOST_NAME.json"

chmod +x "$HOST_BIN" 2>/dev/null || true
mkdir -p "$DEST_DIR"

cat > "$DEST" <<EOF
{
  "name": "$HOST_NAME",
  "description": "download-x-vidio native host (runs yt-dlp)",
  "path": "$HOST_BIN",
  "type": "stdio",
  "allowed_origins": ["chrome-extension://$EXT_ID/"]
}
EOF

echo "Installed native host manifest:"
echo "  $DEST"
echo "  allowed origin: chrome-extension://$EXT_ID/"
echo "  host script:    $HOST_BIN"
echo "Done. (If you move the project folder, re-run this script.)"
