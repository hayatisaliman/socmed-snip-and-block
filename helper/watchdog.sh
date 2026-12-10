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
json_list() { printf '%s\n' "$@" | sed '/^$/d; s/.*/"&"/' | paste -sd, - | sed 's/^/[/; s/$/]/'; }

# clear_policy
clear_policy() {
  local f="$PREFS/$1.plist"
  [ -f "$f" ] || return 0
  /usr/bin/plutil -remove URLBlocklist "$f" >/dev/null 2>&1
  /usr/bin/plutil -remove URLAllowlist "$f" >/dev/null 2>&1
  [ "$(/usr/bin/plutil -convert json -o - "$f" 2>/dev/null)" = "{}" ] && rm -f "$f"
}

# write_policy — plutil on the file; defaults write doesn't land on macOS 26
write_policy() {
  local f="$PREFS/$1.plist"
  [ -f "$f" ] || printf '<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0">\n<dict/>\n</plist>\n' > "$f"
  /usr/bin/plutil -replace URLBlocklist -json "$block_json" "$f" || return 1
  if [ -n "$allow" ]; then
    /usr/bin/plutil -replace URLAllowlist -json "$allow_json" "$f" || return 1
  else
    /usr/bin/plutil -remove URLAllowlist "$f" >/dev/null 2>&1
  fi
  chown root:wheel "$f"
  chmod 644 "$f"
}

has_policy() { /usr/bin/plutil -extract URLBlocklist json -o /dev/null "$PREFS/$1.plist" >/dev/null 2>&1; }

now=$(date +%s)
beat=$(stat -f %m "$STATE_DIR/heartbeat" 2>/dev/null || echo 0)

if [ $((now - beat)) -le $STALE_SECONDS ]; then
  [ -f "$MARK" ] || exit 0
  for b in $BUNDLES; do clear_policy "$b"; done
  rm -f "$MARK"
  killall cfprefsd >/dev/null 2>&1
  exit 0
fi

block=$( { printf '%s\n' x.com twitter.com threads.com threads.net; valid "$STATE_DIR/block.txt"; } | sort -u)
allow=$(valid "$STATE_DIR/allow.txt" | sort -u)
sig=$(printf '%s|%s' "$block" "$allow" | shasum | cut -c1-40)

in_place=1
for b in $BUNDLES; do has_policy "$b" || in_place=0; done
[ "$in_place" = 1 ] && [ -f "$MARK" ] && [ "$(cat "$MARK")" = "$sig" ] && exit 0

block_json=$(json_list $block)
allow_json=$(json_list $allow)
mkdir -p "$PREFS"
ok=1
for b in $BUNDLES; do write_policy "$b" && has_policy "$b" || ok=0; done
[ "$ok" = 1 ] || exit 0
killall cfprefsd >/dev/null 2>&1
echo "$sig" > "$MARK"
