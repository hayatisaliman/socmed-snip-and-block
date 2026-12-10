#!/bin/bash
set -u
DIR="$HOME/Library/Application Support/SocmedBlocker"
CODE_TTL=3600
[ -d "$DIR" ] || mkdir -p "$DIR"

reply() {
  local n=${#1}
  printf "\\$(printf %03o $((n & 255)))\\$(printf %03o $((n >> 8 & 255)))\\000\\000"
  printf '%s' "$1"
}

status() {
  if [ -f "/Library/Application Support/SocmedBlocker/uninstall.sh" ]; then
    reply '{"ok":true,"uninstall":true,"v":3}'
  else
    reply '{"ok":true,"uninstall":false,"v":3}'
  fi
}

len=$(dd bs=4 count=1 2>/dev/null | od -An -tu4 | tr -d ' \n')
case "$len" in ''|*[!0-9]*) exit 0 ;; esac
[ "$len" -gt 0 ] && [ "$len" -lt 1048576 ] || exit 0

# empty ping — extension still on, lists unchanged
if [ "$len" -le 2 ]; then
  : > "$DIR/heartbeat"
  status
  exit 0
fi

msg="$DIR/.msg.$$"
dd bs=1 count="$len" of="$msg" 2>/dev/null

extract() {
  /usr/bin/plutil -extract "$1" raw -o - "$msg" 2>/dev/null | grep -E '^[a-z0-9.-]+$' || true
}

mint=$(extract mint)
extract block > "$DIR/.block.$$"
extract allow > "$DIR/.allow.$$"
if [ -s "$DIR/.block.$$" ]; then
  mv "$DIR/.block.$$" "$DIR/block.txt"
  mv "$DIR/.allow.$$" "$DIR/allow.txt"
fi
rm -f "$msg" "$DIR/.block.$$" "$DIR/.allow.$$"
: > "$DIR/heartbeat"

# mint — one-time uninstall code; only its hash is kept
if [ "$mint" = "1" ]; then
  code=$(LC_ALL=C tr -dc 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789' < /dev/urandom | head -c 8)
  code="${code:0:4}-${code:4:4}"
  expires=$(( $(date +%s) + CODE_TTL ))
  umask 077
  printf '%s %s\n' "$(printf '%s' "$code" | shasum -a 256 | cut -c1-64)" "$expires" > "$DIR/uninstall.code"
  reply "{\"ok\":true,\"code\":\"$code\",\"expires\":$expires}"
  exit 0
fi

status
