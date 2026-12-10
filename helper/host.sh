#!/bin/bash
set -u
DIR="$HOME/Library/Application Support/SocmedBlocker"
mkdir -p "$DIR"

len=$(dd bs=4 count=1 2>/dev/null | od -An -tu4 | tr -d ' \n')
case "$len" in ''|*[!0-9]*) exit 0 ;; esac
[ "$len" -gt 0 ] && [ "$len" -lt 1048576 ] || exit 0

msg="$DIR/.msg.$$"
dd bs=1 count="$len" of="$msg" 2>/dev/null

extract() {
  /usr/bin/plutil -extract "$1" raw -o - "$msg" 2>/dev/null | grep -E '^[a-z0-9.-]+$' || true
}

extract block > "$DIR/.block.$$"
extract allow > "$DIR/.allow.$$"
if [ -s "$DIR/.block.$$" ]; then
  mv "$DIR/.block.$$" "$DIR/block.txt"
  mv "$DIR/.allow.$$" "$DIR/allow.txt"
fi
rm -f "$msg" "$DIR/.block.$$" "$DIR/.allow.$$"
touch "$DIR/heartbeat"

if [ -f "/Library/Application Support/SocmedBlocker/uninstall.sh" ]; then
  printf '\034\000\000\000{"ok":true,"uninstall":true}'
else
  printf '\035\000\000\000{"ok":true,"uninstall":false}'
fi
