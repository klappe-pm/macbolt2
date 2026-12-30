#!/bin/bash
# Runs scripts/uninstall.sh against a temporary home. launchctl, security and pgrep are stand-ins that
# only touch that folder, so your own job, Keychain and apps are never reached.
set -euo pipefail
cd "$(dirname "$0")/.."
work="$(mktemp -d -t bolt-uninstall)"
trap 'rm -rf "$work"' EXIT
fail() { echo "FAIL $1"; exit 1; }

mkdir "$work/bin"
cat > "$work/bin/launchctl" <<'SH'
#!/bin/sh
echo "$*" >> "$HOME/launchctl.log"
SH
cat > "$work/bin/security" <<'SH'
#!/bin/sh
[ "$2 $3" = "-s dev.macbolt.operator" ] || exit 9
key=$(ls "$HOME/keys" | head -1)
[ -n "$key" ] || exit 44
if [ "$1" = delete-generic-password ]; then rm "$HOME/keys/$key"; fi
SH
cat > "$work/bin/pgrep" <<'SH'
#!/bin/sh
[ -e "$HOME/open" ]
SH
chmod +x "$work"/bin/*

app() {
  mkdir -p "$1/Contents"
  printf '<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>%s</string></dict></plist>' "$2" > "$1/Contents/Info.plist"
}
# A home with everything MacBolt 2 leaves. The quote in its name checks the quoting of the hook path.
setup() {
  home="$work/$1/o'home"; data="$home/Library/Application Support/MacBolt"; claude="$home/.claude/settings.json"
  mkdir -p "$home/keys" "$home/.claude" "$home/Library/LaunchAgents" "$home/Library/Caches/dev.macbolt.operator" \
    "$home/Library/WebKit/dev.macbolt.operator" "$home/Library/Application Support/dev.macbolt.operator" "$data/hooks" "$data/component-updates"
  app "$home/Apps/MacBolt 2.app" dev.macbolt.operator
  app "$home/Apps/MacBolt.app" com.someone.else
  app "$data/previous-app/MacBolt 2.app" dev.macbolt.operator
  touch "$home/keys/dns.a.token" "$home/keys/dns.b.token" "$data/settings.json" "$data/component-updates/auto-run.sh" "$data/component-updates/last-run.json"
  mkdir -p "$data/source/app/scripts"; touch "$data/source/app/scripts/install.sh"
  touch "$home/Library/LaunchAgents/dev.macbolt.component-updates.plist" "$home/Library/LaunchAgents/com.me.other.plist"
  /usr/bin/python3 - "$claude" "$data/hooks/macbolt-hook.sh" <<'PY'
import json, shlex, sys
path = sys.argv[2]
ours = "'" + path.replace("'", "'\\''") + "'"
hook = lambda c: {"type": "command", "command": c, "timeout": 2}
json.dump({"model": "caf\u00e9", "hooks": {
    "Stop": [{"hooks": [hook(ours)]}],
    "PreToolUse": [{"matcher": "Bash", "hooks": [hook("mine.sh"), hook(ours)]}, {"hooks": [hook("/x/wrap.sh " + ours)]}],
}, "last": True}, open(sys.argv[1], "w"), ensure_ascii=False)
PY
  chmod 600 "$claude"
}
run() {
  HOME="$home" PATH="$work/bin:$PATH" BOLT_APPS_DIRS="${apps:-}" BOLT_SKIP_DOCK=1 BOLT_SKIP_TCC=1 BOLT_SKIP_DEFAULTS=1 BOLT_SKIP_QUIT=1 \
    /bin/bash "$PWD/scripts/uninstall.sh" "$@" </dev/null > "$work/out" 2>&1
}
# BOLT_APPS_DIRS is split on blanks, so each home's apps are reached through a plain link.
use() { setup "$1"; apps="$work/$1-apps"; ln -s "$home/Apps" "$apps"; }

use keep
run --keep-settings || { cat "$work/out"; fail "--keep-settings did not finish"; }
[ ! -e "$home/Apps/MacBolt 2.app" ] || fail "MacBolt 2 is still there"
[ -d "$home/Apps/MacBolt.app" ] || fail "removed an app that is not MacBolt"
[ ! -e "$home/Library/LaunchAgents/dev.macbolt.component-updates.plist" ] || fail "the job file is still there"
[ -e "$home/Library/LaunchAgents/com.me.other.plist" ] || fail "removed another job"
[ "$(cat "$home/launchctl.log")" = "bootout gui/$(id -u)/dev.macbolt.component-updates" ] || fail "the job was not stopped"
[ ! -e "$data/component-updates/auto-run.sh" ] && [ -e "$data/component-updates/last-run.json" ] || fail "wrong job files removed"
[ ! -e "$home/Library/Caches/dev.macbolt.operator" ] && [ ! -e "$data/previous-app" ] || fail "cache or earlier version left"
[ ! -e "$data/source" ] || fail "the web installer's source is still there"
[ -e "$data/settings.json" ] && [ -d "$home/Library/WebKit/dev.macbolt.operator" ] || fail "settings were not kept"
[ "$(find "$home/keys" -type f | wc -l | tr -d ' ')" = 2 ] || fail "keys were not kept"
/usr/bin/python3 - "$claude" <<'PY' || fail "wrong hooks removed"
import glob, json, os, sys
now = json.load(open(sys.argv[1], encoding="utf-8"))
backups = glob.glob(glob.escape(sys.argv[1]) + ".macbolt-backup-*")
assert len(backups) == 1 and "Stop" in json.load(open(backups[0], encoding="utf-8"))["hooks"]
assert list(now) == ["model", "hooks", "last"] and now["model"] == "caf\u00e9"
assert list(now["hooks"]) == ["PreToolUse"]
first, wrapper = now["hooks"]["PreToolUse"]
assert first["matcher"] == "Bash" and [h["command"] for h in first["hooks"]] == ["mine.sh"]
assert wrapper["hooks"][0]["command"].startswith("/x/wrap.sh ")
assert all(os.stat(f).st_mode & 0o777 == 0o600 for f in [sys.argv[1], backups[0]])
assert len(os.listdir(os.path.dirname(sys.argv[1]))) == 2, "a temporary file was left"
PY

use ask
run || fail "the plain run did not finish"
[ -e "$data/settings.json" ] && [ -e "$home/keys/dns.a.token" ] || fail "deleted settings or keys with nobody there to say yes"

# Two questions, answered apart: yes to the settings, no to the keys. It needs a terminal, so one is made.
use answers
HOME="$home" PATH="$work/bin:$PATH" BOLT_APPS_DIRS="$apps" BOLT_SKIP_DOCK=1 BOLT_SKIP_TCC=1 BOLT_SKIP_DEFAULTS=1 BOLT_SKIP_QUIT=1 \
  /usr/bin/python3 - "$PWD/scripts/uninstall.sh" <<'PY' || fail "the questions did not work"
import os, pty, signal, sys
signal.alarm(30)
pid, fd = pty.fork()
if pid == 0:
    os.execv("/bin/bash", ["/bin/bash", sys.argv[1]])
seen, answers = b"", [b"y\n", b"n\n"]
while True:
    try:
        part = os.read(fd, 1024)
    except OSError:
        break
    if not part:
        break
    seen += part
    if answers and seen.count(b"[y/N]") > 2 - len(answers):
        os.write(fd, answers.pop(0))
assert os.waitpid(pid, 0)[1] == 0 and not answers, seen
PY
[ ! -e "$data" ] || fail "yes did not delete the settings"
[ -e "$home/keys/dns.a.token" ] || fail "no still deleted the keys"

use all
run --all || { cat "$work/out"; fail "--all did not finish"; }
[ ! -e "$data" ] && [ ! -e "$home/Library/WebKit/dev.macbolt.operator" ] && [ ! -e "$home/Library/Application Support/dev.macbolt.operator" ] || fail "--all left settings"
[ -z "$(ls "$home/keys")" ] || fail "--all left keys"
run --all || fail "a second run failed"

use broken
printf '{ "hooks": macbolt-hook.sh' > "$claude"
if run --all; then fail "said all was well with a settings file it could not read"; fi
[ "$(cat "$claude")" = '{ "hooks": macbolt-hook.sh' ] || fail "changed a settings file it could not read"

use linked
mv "$claude" "$home/real.json"; ln -s "$home/real.json" "$claude"; before="$(cat "$home/real.json")"
if run --keep-settings; then fail "said all was well with a linked settings file"; fi
[ -L "$claude" ] && [ "$(cat "$home/real.json")" = "$before" ] || fail "wrote through a link"

use open
touch "$home/open"
if run --all; then fail "went on while MacBolt 2 was open"; fi
[ -d "$home/Apps/MacBolt 2.app" ] && [ -e "$data/settings.json" ] && [ ! -e "$home/launchctl.log" ] || fail "removed something while MacBolt 2 was open"
echo "uninstall ok"
