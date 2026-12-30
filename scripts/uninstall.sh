#!/bin/bash
# Removes MacBolt and MacBolt 2: the apps, their Dock tiles, preferences and permissions,
# and MacBolt 2's Claude Code hook and background update job.
#
#   ./scripts/uninstall.sh                 asks before deleting your settings and saved DNS keys
#   ./scripts/uninstall.sh --all           deletes your settings and saved DNS keys without asking
#   ./scripts/uninstall.sh --keep-settings keeps your settings and saved DNS keys
#
# Only things that carry MacBolt's own identifiers are removed.
set -euo pipefail

v2="dev.macbolt.operator"
job="dev.macbolt.component-updates"
ids=("dev.macbolt.MacBolt" "com.local.bolt" "$v2")
config="$HOME/Library/Application Support/MacBolt"
mode="ask"
for arg in "$@"; do
  case "$arg" in
    --all) mode="all" ;;
    --keep-settings) mode="keep" ;;
    -h|--help) sed -n '2,9p' "$0"; exit 0 ;;
    *) echo "Unknown option: $arg" >&2; exit 2 ;;
  esac
done

is_bolt() {
  local id
  id="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$1/Contents/Info.plist" 2>/dev/null || true)"
  for known in "${ids[@]}"; do [ "$id" = "$known" ] && return 0; done
  return 1
}

# True when the person says yes. Without a terminal (curl | bash) nobody can answer, so it is no.
confirmed() {
  local answer
  case "$mode" in all) return 0 ;; keep) return 1 ;; esac
  [ -t 0 ] || return 1
  read -r -p "$1 [y/N] " answer || return 1
  [[ "$answer" =~ ^[Yy] ]]
}

left=0
warn() { echo "$1" >&2; left=1; }

# Quit it, asking by bundle identifier so no other app is touched.
if [ -z "${BOLT_SKIP_QUIT:-}" ]; then
  for id in "${ids[@]}"; do osascript -e "tell application id \"$id\" to quit" >/dev/null 2>&1 || true; done
fi

# MacBolt 2 writes its files again while it is open, so it must be closed before anything is removed.
for dir in ${BOLT_APPS_DIRS:-/Applications "$HOME/Applications"}; do
  for _ in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20; do
    pgrep -f "^$dir/MacBolt 2.app/Contents/MacOS/" >/dev/null 2>&1 || continue 2
    sleep 0.25
  done
  echo "MacBolt 2 is still open. Quit it, then run this again. Nothing was removed." >&2
  exit 1
done

# MacBolt 2's background update job.
plist="$HOME/Library/LaunchAgents/$job.plist"
if [ -e "$plist" ] || [ -L "$plist" ]; then
  launchctl bootout "gui/$(id -u)/$job" >/dev/null 2>&1 || true
  rm -f "$plist" && echo "Removed the background update job."
fi
rm -f "$config/component-updates/auto-run.sh"

# MacBolt 2's entries in Claude Code's settings. Only a hook that runs exactly MacBolt's script is taken out,
# and a copy of the file is saved first. This follows removed() in app/crates/bolt-core/src/domains/agents/hooks.rs.
claude="$HOME/.claude/settings.json"
hook="$config/hooks/macbolt-hook.sh"
if [ -f "$claude" ] && grep -q 'macbolt-hook\.sh' "$claude"; then
  if [ -L "$claude" ]; then
    warn "Left $claude alone: it is a link. Take out the hooks that run $hook yourself."
  else
    new="$(mktemp "$claude.XXXXXX")"
    count="$(osascript -l JavaScript - "$claude" "$new" "$hook" 2>/dev/null <<'JS' || true
function run(argv) {
  ObjC.import("Foundation");
  const text = ObjC.unwrap($.NSString.stringWithContentsOfFileEncodingError(argv[0], $.NSUTF8StringEncoding, null));
  const settings = JSON.parse(text);
  const path = argv[2];
  const forms = [path, '"' + path + '"', "'" + path.split("'").join("'\\''") + "'"];
  const ours = (h) => h && h.type === "command" && typeof h.command === "string" && forms.includes(h.command.trim());
  let changed = 0;
  for (const event of Object.keys(settings.hooks || {})) {
    const groups = settings.hooks[event];
    if (!Array.isArray(groups)) continue;
    let touched = false;
    const keep = groups.filter((g) => {
      if (!g || !Array.isArray(g.hooks) || !g.hooks.some(ours)) return true;
      touched = true;
      g.hooks = g.hooks.filter((h) => !ours(h));
      return g.hooks.length > 0;
    });
    if (!touched) continue;
    changed++;
    if (keep.length) settings.hooks[event] = keep; else delete settings.hooks[event];
  }
  if (!changed) return "0";
  if (!Object.keys(settings.hooks).length) delete settings.hooks;
  const out = $(JSON.stringify(settings, null, 2) + "\n");
  return out.writeToFileAtomicallyEncodingError(argv[1], false, $.NSUTF8StringEncoding, null) ? String(changed) : "failed";
}
JS
)"
    case "$count" in
      0) ;;
      ''|*[!0-9]*) warn "Could not change $claude. Take out the hooks that run $hook yourself." ;;
      *)
        stamp="$(date +%Y%m%d-%H%M%S)"; backup="$claude.macbolt-backup-$stamp"; n=0
        while [ -e "$backup" ]; do n=$((n + 1)); backup="$claude.macbolt-backup-$stamp-$n"; done
        cp -p "$claude" "$backup"
        chmod "$(stat -f %Lp "$claude")" "$new"
        mv -f "$new" "$claude"
        echo "Removed MacBolt's hook from $claude. The earlier file is $backup" ;;
    esac
    rm -f "$new"
  fi
fi

# The apps.
for dir in ${BOLT_APPS_DIRS:-/Applications "$HOME/Applications"}; do
  for name in MacBolt.app "MacBolt 2.app" Bolt.app; do
    app="$dir/$name"
    if [ -d "$app" ]; then
      if is_bolt "$app"; then rm -rf "$app" && echo "Removed $app"; else echo "Left $app alone: it is not MacBolt."; fi
    fi
  done
done

# Its Dock tile, matched by bundle identifier; every other tile is untouched.
if [ -z "${BOLT_SKIP_DOCK:-}" ]; then
  plist="$(mktemp -t bolt-dock).plist"
  if defaults export com.apple.dock "$plist" 2>/dev/null; then
    count="$(/usr/libexec/PlistBuddy -c 'Print :persistent-apps' "$plist" 2>/dev/null | grep -c '^    Dict {' || true)"
    changed=0
    for ((i = count - 1; i >= 0; i--)); do
      id="$(/usr/libexec/PlistBuddy -c "Print :persistent-apps:$i:tile-data:bundle-identifier" "$plist" 2>/dev/null || true)"
      url="$(/usr/libexec/PlistBuddy -c "Print :persistent-apps:$i:tile-data:file-data:_CFURLString" "$plist" 2>/dev/null || true)"
      for known in "${ids[@]}"; do
        # A tile the installer just added may not carry an identifier yet; match its exact path.
        ours=0
        [ "$id" = "$known" ] && ours=1
        if [ -z "$id" ]; then
          for name in MacBolt.app MacBolt%202.app; do
            if [ "$url" = "file:///Applications/$name/" ] || [ "$url" = "file://${HOME// /%20}/Applications/$name/" ]; then ours=1; fi
          done
        fi
        if [ "$ours" = 1 ]; then
          /usr/libexec/PlistBuddy -c "Delete :persistent-apps:$i" "$plist" && changed=1
          break
        fi
      done
    done
    if [ "$changed" = 1 ]; then
      defaults import com.apple.dock "$plist"
      killall Dock 2>/dev/null || true
      echo "Removed MacBolt from the Dock."
    fi
  fi
  rm -f "$plist"
fi

# Preferences and the permissions macOS granted it.
for id in "${ids[@]}"; do
  [ -z "${BOLT_SKIP_DEFAULTS:-}" ] && { defaults delete "$id" >/dev/null 2>&1 || true; }
  if [ -z "${BOLT_SKIP_TCC:-}" ]; then
    tccutil reset Accessibility "$id" >/dev/null 2>&1 || true
    tccutil reset AppleEvents "$id" >/dev/null 2>&1 || true
  fi
done
rm -rf "${config:?}/run" "${config:?}/wallpapers" "$HOME/Library/Caches/$v2"
previous="$config/previous-app/MacBolt 2.app"
if [ -d "$previous" ] && is_bolt "$previous"; then rm -rf "$previous"; rmdir "$config/previous-app" 2>/dev/null || true; fi
# The source the web installer keeps, with everything built from it.
if [ -f "$config/source/app/scripts/install.sh" ]; then rm -rf "$config/source" && echo "Removed the MacBolt source."; fi

# Your commands and settings, with MacBolt 2's window state and action history.
data=()
for dir in "$config" "$HOME/Library/Application Support/$v2" "$HOME/Library/WebKit/$v2"; do
  [ -d "$dir" ] && data+=("$dir")
done
if [ "${#data[@]}" -gt 0 ]; then
  if confirmed "Also delete your commands, settings, workspaces and history in $config?"; then
    for dir in "${data[@]}"; do rm -rf "$dir" && echo "Deleted $dir"; done
  else
    for dir in "${data[@]}"; do echo "Kept $dir"; done
  fi
fi

# DNS provider keys MacBolt 2 saved. Found by its own service name; the values are never read.
has_key() { security find-generic-password -s "$v2" >/dev/null 2>&1; }
if has_key; then
  if confirmed "Also delete the DNS provider keys MacBolt 2 saved in your Keychain?"; then
    for ((i = 0; i < 50; i++)); do
      security delete-generic-password -s "$v2" >/dev/null 2>&1 || break
    done
    if has_key; then warn "The Keychain did not remove every key. Delete the \"$v2\" items in Keychain Access."; else echo "Deleted the saved DNS keys."; fi
  else
    echo "Kept the saved DNS keys (\"$v2\" in Keychain Access)."
  fi
fi

if [ "$left" = 1 ]; then echo "MacBolt is uninstalled, except for what is listed above." >&2; exit 1; fi
echo "MacBolt is uninstalled."
