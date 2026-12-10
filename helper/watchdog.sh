#!/bin/bash
set -u
SYS_DIR="/Library/Application Support/SocmedBlocker"
CONF="$SYS_DIR/watchdog.conf"
MARK="$SYS_DIR/applied"
PREFS="/Library/Managed Preferences"
STALE_SECONDS=90

[ -f "$CONF" ] || exit 0
STATE_DIR=""
BUNDLES=""
. "$CONF"
[ -n "$STATE_DIR" ] && [ -n "$BUNDLES" ] || exit 0

valid() { grep -E '^[a-z0-9.-]+$' "$1" 2>/dev/null || true; }

now=$(date +%s)
beat=$(stat -f %m "$STATE_DIR/heartbeat" 2>/dev/null || echo 0)

if [ $((now - beat)) -le $STALE_SECONDS ]; then
  [ -f "$MARK" ] || exit 0
  for b in $BUNDLES; do
    defaults delete "$PREFS/$b" URLBlocklist >/dev/null 2>&1
    defaults delete "$PREFS/$b" URLAllowlist >/dev/null 2>&1
  done
  rm -f "$MARK"
  exit 0
fi

block=$( { printf '%s\n' x.com twitter.com threads.com threads.net; valid "$STATE_DIR/block.txt"; } | sort -u)
allow=$(valid "$STATE_DIR/allow.txt" | sort -u)
sig=$(printf '%s|%s' "$block" "$allow" | shasum | cut -c1-40)

in_place=1
for b in $BUNDLES; do
  defaults read "$PREFS/$b" URLBlocklist >/dev/null 2>&1 || in_place=0
done
[ "$in_place" = 1 ] && [ -f "$MARK" ] && [ "$(cat "$MARK")" = "$sig" ] && exit 0

mkdir -p "$PREFS"
for b in $BUNDLES; do
  defaults write "$PREFS/$b" URLBlocklist -array $block
  if [ -n "$allow" ]; then
    defaults write "$PREFS/$b" URLAllowlist -array $allow
  else
    defaults delete "$PREFS/$b" URLAllowlist >/dev/null 2>&1
  fi
  chmod 644 "$PREFS/$b.plist"
done
echo "$sig" > "$MARK"
