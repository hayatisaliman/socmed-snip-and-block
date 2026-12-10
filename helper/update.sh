#!/bin/bash
set -euo pipefail

EXT_ID="pmfjadcnnoebhjljlmcjhocicndgbcgd"
REPO="hayatisaliman/socmed-snip-and-block"

if [ "$(id -u)" -eq 0 ]; then
  echo "Run this without sudo."
  exit 1
fi

# loaded_path — the folder a browser profile loads the extension from
loaded_path() {
  osascript -l JavaScript - "$1" "$EXT_ID" <<'JS' 2>/dev/null || true
function run(argv) {
  ObjC.import('Foundation');
  var text = $.NSString.stringWithContentsOfFileEncodingError(argv[0], $.NSUTF8StringEncoding, null);
  if (text.isNil()) return '';
  var s = ((JSON.parse(text.js).extensions || {}).settings || {})[argv[1]];
  return s && s.path ? s.path : '';
}
JS
}

roots=()
add_root() {
  local ext="$1"
  [ -f "$ext/manifest.json" ] && grep -q '"Socmed Snip & Block"' "$ext/manifest.json" || return 0
  local root
  root="$(cd "$ext/.." && pwd)"
  for r in "${roots[@]+"${roots[@]}"}"; do [ "$r" = "$root" ] && return 0; done
  roots+=("$root")
}

for dir in "BraveSoftware/Brave-Browser" "Google/Chrome"; do
  for prefs in "$HOME/Library/Application Support/$dir"/*/"Secure Preferences" "$HOME/Library/Application Support/$dir"/*/Preferences; do
    [ -f "$prefs" ] || continue
    p="$(loaded_path "$prefs")"
    [ -n "$p" ] && add_root "$p"
  done
done
[ ${#roots[@]} -gt 0 ] || add_root "$PWD/extension"

if [ ${#roots[@]} -eq 0 ]; then
  echo "Couldn't find the Socmed Snip & Block folder."
  echo "Type cd and a space, drag the Socmed Snip & Block folder into this window, press Enter, then paste the update command again."
  exit 1
fi

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
echo "Downloading the latest version…"
curl -fsSL "https://codeload.github.com/$REPO/tar.gz/refs/heads/main" | tar -xz -C "$tmp"
src="$(find "$tmp" -mindepth 1 -maxdepth 1 -type d | head -n 1)"
[ -f "$src/extension/manifest.json" ] || { echo "The download looks incomplete. Try again in a minute."; exit 1; }
version="$(grep -m1 '"version"' "$src/extension/manifest.json" | sed 's/.*"version": *"\([^"]*\)".*/\1/')"

updated=0
for root in "${roots[@]}"; do
  if [ -d "$root/.git" ]; then
    echo "Skipping $root: it's a git checkout. Run git pull there instead."
    continue
  fi
  echo "Updating $root"
  rsync -a --exclude extension --exclude helper "$src/" "$root/"
  rsync -a --delete "$src/helper/" "$root/helper/"
  rsync -a --delete --exclude manifest.json "$src/extension/" "$root/extension/"
  cp "$src/extension/manifest.json" "$root/extension/manifest.json"
  updated=$((updated + 1))
done

[ "$updated" -gt 0 ] || exit 1
echo "Done. Socmed Snip & Block $version is ready. The extension restarts by itself within a minute."
