#!/bin/bash
set -u

HOST_NAME="com.socmedblocker.helper"
LABEL="com.socmedblocker.watchdog"
USER_DIR="$HOME/Library/Application Support/SocmedBlocker"
SYS_DIR="/Library/Application Support/SocmedBlocker"
DAEMON="/Library/LaunchDaemons/$LABEL.plist"
PREFS="/Library/Managed Preferences"

if [ "$(id -u)" -eq 0 ]; then
  echo "Run this without sudo. It asks for your password when it needs it."
  exit 1
fi

echo "Removing the Device Lock. macOS will ask for your password."
BUNDLES=""
[ -f "$SYS_DIR/watchdog.conf" ] && . "$SYS_DIR/watchdog.conf"
[ -n "$BUNDLES" ] || BUNDLES="com.brave.Browser com.google.Chrome"

sudo launchctl bootout "system/$LABEL" >/dev/null 2>&1 || true
sudo rm -f "$DAEMON"
if [ -f "$SYS_DIR/applied" ]; then
  for b in $BUNDLES; do
    sudo defaults delete "$PREFS/$b" URLBlocklist >/dev/null 2>&1 || true
    sudo defaults delete "$PREFS/$b" URLAllowlist >/dev/null 2>&1 || true
  done
fi
sudo rm -rf "$SYS_DIR"

for dir in "BraveSoftware/Brave-Browser" "Google/Chrome"; do
  rm -f "$HOME/Library/Application Support/$dir/NativeMessagingHosts/$HOST_NAME.json"
done
rm -rf "$USER_DIR"

echo "Done. The Device Lock is removed. Restart the browser."
