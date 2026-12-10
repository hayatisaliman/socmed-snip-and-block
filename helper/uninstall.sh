#!/bin/bash
set -u

HOST_NAME="com.socmedblocker.helper"
LABEL="com.socmedblocker.watchdog"
USER_DIR="$HOME/Library/Application Support/SocmedBlocker"
SYS_DIR="/Library/Application Support/SocmedBlocker"
DAEMON="/Library/LaunchDaemons/$LABEL.plist"
PREFS="/Library/Managed Preferences"
CODE_FILE="$USER_DIR/uninstall.code"
WAIT_FILE="$SYS_DIR/uninstall.wait"
WAIT_SECONDS=86400

if [ "$(id -u)" -eq 0 ]; then
  echo "Run this without sudo. It asks for your password when it needs it."
  exit 1
fi

now=$(date +%s)
when() { date -r "$1" "+%a %-d %b, %-I:%M %p"; }

# check code — one-time code from Settings → Device Lock, or the 24-hour wait without one
if [ $# -gt 0 ]; then
  code=$(printf '%s' "$*" | tr '[:lower:]' '[:upper:]' | tr -dc 'A-Z0-9')
  code="${code:0:4}-${code:4}"
  read -r want expires < "$CODE_FILE" 2>/dev/null || { want=""; expires=0; }
  got=$(printf '%s' "$code" | shasum -a 256 | cut -c1-64)
  if [ -z "$want" ] || [ "$got" != "$want" ] || [ "$now" -ge "${expires:-0}" ]; then
    echo "That code is wrong, already used or expired."
    echo "Get a new one in the side panel: Settings → Device Lock → Uninstall."
    exit 1
  fi
else
  started=$(cat "$WAIT_FILE" 2>/dev/null || true)
  case "$started" in ''|*[!0-9]*) started="" ;; esac
  if [ -z "$started" ]; then
    echo "No code given, so removing the Device Lock needs a 24-hour wait."
    echo "macOS will ask for your password to start the wait."
    printf '%s\n' "$now" | sudo tee "$WAIT_FILE" >/dev/null || exit 1
    echo "Wait started. Run this same command again after $(when $((now + WAIT_SECONDS)))."
    exit 0
  fi
  if [ $((now - started)) -lt $WAIT_SECONDS ]; then
    echo "Still waiting. Run this same command again after $(when $((started + WAIT_SECONDS)))."
    exit 1
  fi
fi

echo "Removing the Device Lock. macOS will ask for your password."
BUNDLES=""
[ -f "$SYS_DIR/watchdog.conf" ] && . "$SYS_DIR/watchdog.conf"
[ -n "$BUNDLES" ] || BUNDLES="com.brave.Browser com.google.Chrome"

sudo launchctl bootout "system/$LABEL" >/dev/null 2>&1 || true
sudo rm -f "$DAEMON"
if [ -f "$SYS_DIR/applied" ]; then
  for b in $BUNDLES; do
    f="$PREFS/$b.plist"
    [ -f "$f" ] || continue
    sudo /usr/bin/plutil -remove URLBlocklist "$f" >/dev/null 2>&1 || true
    sudo /usr/bin/plutil -remove URLAllowlist "$f" >/dev/null 2>&1 || true
    [ "$(/usr/bin/plutil -convert json -o - "$f" 2>/dev/null)" = "{}" ] && sudo rm -f "$f"
  done
fi
sudo killall cfprefsd >/dev/null 2>&1 || true
sudo rm -rf "$SYS_DIR"

for dir in "BraveSoftware/Brave-Browser" "Google/Chrome"; do
  rm -f "$HOME/Library/Application Support/$dir/NativeMessagingHosts/$HOST_NAME.json"
done
rm -rf "$USER_DIR"

echo "Done. The Device Lock is removed. Restart the browser."
