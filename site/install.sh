#!/bin/bash
# MacBolt web installer: https://macbolt.dev/install.sh
# Downloads the MacBolt 2 source from GitHub, tests and builds it on your Mac, and installs it
# in Applications. Read it before you run it; it is short.
#
#   curl -fsSL https://macbolt.dev/install.sh | bash
#
# Run it again to update. The source stays on your Mac, in
# ~/Library/Application Support/MacBolt/source, so the app can tell you when newer code is
# there and build it for you.
#
# Needs the Xcode Command Line Tools, Rust and pnpm. It installs none of them for you, and
# asks for no administrator password.
# Everything is inside main, so a download cut short runs nothing.
set -euo pipefail

main() {
  local repo="https://github.com/klappe-pm/macbolt2.git"
  local branch="${MACBOLT_REF:-main}"
  local folder="$HOME/Library/Application Support/MacBolt"
  local source="$folder/source"
  local missing=0

  if [ "$(uname -s)" != "Darwin" ]; then echo "MacBolt runs on macOS only." >&2; exit 1; fi

  # Where Homebrew and rustup put their tools, in case this shell does not look there.
  export PATH="$PATH:/opt/homebrew/bin:/opt/homebrew/opt/rustup/bin:/usr/local/bin:/usr/local/opt/rustup/bin:$HOME/.cargo/bin"
  need() { echo "$1 missing. Run: $2" >&2; missing=1; }
  xcode-select -p >/dev/null 2>&1 || need "The Command Line Tools are" "xcode-select --install"
  command -v cargo >/dev/null 2>&1 || need "Rust is" "brew install rustup && rustup default stable"
  command -v pnpm >/dev/null 2>&1 || need "pnpm is" "brew install pnpm"
  if [ "$missing" = 1 ]; then
    echo "MacBolt is built on your Mac, which needs these. Then run this installer again. Nothing was installed." >&2
    exit 1
  fi
  if [ ! -w "${MACBOLT_DEST:-/Applications}" ]; then
    echo "You cannot write to ${MACBOLT_DEST:-/Applications}. Run this from an account that can. Nothing was installed." >&2
    exit 1
  fi

  if [ -d "$source/.git" ]; then
    if [ "$(git -C "$source" config --get remote.origin.url)" != "$repo" ]; then
      echo "$source is not a copy of $repo. Move it aside, then run this again." >&2
      exit 1
    fi
    echo "Getting the latest MacBolt..."
    zsh "$source/app/scripts/install.sh" --update </dev/null
    return
  fi

  if [ -e "$source" ]; then echo "$source is in the way. Move it aside, then run this again." >&2; exit 1; fi
  echo "Downloading MacBolt..."
  mkdir -p "$folder"
  chmod 700 "$folder"
  # Into a temporary folder first, so a download that stops halfway leaves nothing behind.
  # Global, not local: the EXIT trap runs after main returns.
  work="$(mktemp -d "$folder/.download.XXXXXX")"
  trap 'rm -rf "$work"' EXIT
  GIT_TERMINAL_PROMPT=0 git clone --quiet --single-branch --branch "$branch" "$repo" "$work/source"
  mv "$work/source" "$source"
  echo "Testing and building commit $(git -C "$source" rev-parse --short HEAD). This can take up to ten minutes."
  zsh "$source/app/scripts/install.sh" </dev/null
}

main "$@"
