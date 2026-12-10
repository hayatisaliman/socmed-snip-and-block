#!/bin/bash
set -euo pipefail

EXT_ID="pmfjadcnnoebhjljlmcjhocicndgbcgd"
HOST_NAME="com.socmedblocker.helper"
LABEL="com.socmedblocker.watchdog"
HERE="$(cd "$(dirname "$0")" && pwd)"
USER_DIR="$HOME/Library/Application Support/SocmedBlocker"
SYS_DIR="/Library/Application Support/SocmedBlocker"
DAEMON="/Library/LaunchDaemons/$LABEL.plist"

if [ "$(id -u)" -eq 0 ]; then
  echo "Run this without sudo. It asks for your password when it needs it."
  exit 1
fi

browsers=(
  "Brave|BraveSoftware/Brave-Browser|com.brave.Browser"
  "Chrome|Google/Chrome|com.google.Chrome"
)

mkdir -p "$USER_DIR"
install -m 755 "$HERE/host.sh" "$USER_DIR/host.sh"

json_path=$(printf '%s' "$USER_DIR/host.sh" | sed 's/\\/\\\\/g; s/"/\\"/g')
bundles=""
for entry in "${browsers[@]}"; do
  IFS='|' read -r name dir bundle <<< "$entry"
  base="$HOME/Library/Application Support/$dir"
  [ -d "$base" ] || continue
  if [ -f "/Library/Managed Preferences/$bundle.plist" ] && defaults read "/Library/Managed Preferences/$bundle" URLBlocklist >/dev/null 2>&1 \
     && [ ! -f "$SYS_DIR/applied" ]; then
    echo "Skipping $name: it already has a URL blocklist set by your organization."
    continue
  fi
  mkdir -p "$base/NativeMessagingHosts"
  cat > "$base/NativeMessagingHosts/$HOST_NAME.json" <<EOF
{
  "name": "$HOST_NAME",
  "description": "Socmed Snip & Block helper",
  "path": "$json_path",
  "type": "stdio",
  "allowed_origins": ["chrome-extension://$EXT_ID/"]
}
EOF
  bundles="$bundles $bundle"
  echo "Connected $name."
done

bundles="${bundles# }"
if [ -z "$bundles" ]; then
  echo "No Brave or Chrome profile found. Open the browser once, then run this again."
  exit 1
fi

echo "Installing the background watchdog. macOS will ask for your password."
sudo mkdir -p "$SYS_DIR"
sudo install -m 755 -o root -g wheel "$HERE/watchdog.sh" "$SYS_DIR/watchdog.sh"
sudo install -m 755 -o root -g wheel "$HERE/uninstall.sh" "$SYS_DIR/uninstall.sh"
printf 'STATE_DIR=%q\nBUNDLES=%q\n' "$USER_DIR" "$bundles" | sudo tee "$SYS_DIR/watchdog.conf" >/dev/null
sudo chmod 644 "$SYS_DIR/watchdog.conf"

sudo tee "$DAEMON" >/dev/null <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array>
    <string>/bin/bash</string>
    <string>$SYS_DIR/watchdog.sh</string>
  </array>
  <key>StartInterval</key><integer>60</integer>
  <key>RunAtLoad</key><true/>
</dict>
</plist>
EOF
sudo chown root:wheel "$DAEMON"
sudo chmod 644 "$DAEMON"
sudo launchctl bootout "system/$LABEL" >/dev/null 2>&1 || true
sudo launchctl bootstrap system "$DAEMON"

echo "Done. Restart the browser, then open the Socmed Snip & Block side panel → Settings → Device Lock."
