#!/bin/zsh
# Builds MacBolt 2 on this Mac and puts it in /Applications, beside MacBolt 1.x.
#   scripts/install.sh             build, test and install
#   scripts/install.sh --update    get the latest code first
#   scripts/install.sh --rollback  put back the version the last install replaced
#   scripts/install.sh --uninstall remove the app (your data stays)
set -euo pipefail
cd -- "${0:A:h}/.."
export PATH="/opt/homebrew/opt/rustup/bin:$HOME/.cargo/bin:/opt/homebrew/bin:$PATH"

dest="${MACBOLT_DEST:-/Applications}/MacBolt 2.app"
keep="$HOME/Library/Application Support/MacBolt/previous-app/MacBolt 2.app"
# A copy installed somewhere else keeps its own earlier version, so it never replaces the main one.
[[ -z "${MACBOLT_DEST:-}" ]] || keep="$MACBOLT_DEST/.previous-app/MacBolt 2.app"
id="dev.macbolt.operator"
built="target/release/bundle/macos/MacBolt 2.app"

fail() { print -u2 -r -- "$1"; exit 1; }
# Only ever replaces or removes this app: the bundle id must match.
is_ours() { [[ "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$1/Contents/Info.plist" 2>/dev/null)" == "$id" ]]; }
quit_app() {
  pgrep -f "$dest/Contents/MacOS/" >/dev/null || return 0
  osascript -e "tell application id \"$id\" to quit" >/dev/null 2>&1 || true
  for _ in {1..20}; do pgrep -f "$dest/Contents/MacOS/" >/dev/null || return 0; sleep 0.25; done
  fail "MacBolt 2 is still open. Quit it, then run this again."
}
[[ ! -e $dest ]] || is_ours "$dest" || fail "$dest is a different app. Nothing was changed."

case "${1:-}" in
  --uninstall)
    [[ -e $dest ]] || fail "MacBolt 2 is not installed."
    quit_app; rm -rf -- "$dest" "$keep"
    print "Removed MacBolt 2. Your data is still in ~/Library/Application Support/MacBolt."
    exit 0 ;;
  --rollback)
    [[ -e $keep ]] && is_ours "$keep" || fail "There is no earlier version to go back to."
    quit_app; rm -rf -- "$dest"; ditto "$keep" "$dest"
    print "Put back the earlier version."; [[ -n "${MACBOLT_NO_OPEN:-}" ]] || open "$dest"; exit 0 ;;
  --update)
    [[ -z "$(git status --porcelain -- .)" ]] || fail "The app folder has unsaved changes. Commit or stash them first."
    git pull --ff-only ;;
  "") ;;
  *) fail "Unknown option: $1" ;;
esac

command -v cargo >/dev/null || fail "Rust is missing. Run: brew install rustup && rustup default stable"
command -v pnpm >/dev/null || fail "pnpm is missing. Run: brew install pnpm"
pnpm install --frozen-lockfile
cargo test --locked -p bolt-core
pnpm test
pnpm tauri build --bundles app
is_ours "$built" || fail "The build did not produce MacBolt 2."
codesign --verify --deep --strict "$built"

quit_app
if [[ -e $dest ]]; then rm -rf -- "$keep"; mkdir -p -- "${keep:h}"; ditto "$dest" "$keep"; rm -rf -- "$dest"; fi
ditto "$built" "$dest"
print "Installed $dest"
[[ -n "${MACBOLT_NO_OPEN:-}" ]] || open "$dest"
