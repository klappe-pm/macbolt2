//! MacBolt's hook forwarder: a small POSIX sh script Claude Code runs on each hook event, which appends the
//! event to `data_dir()/events/<local day>.jsonl`, and its registration in `~/.claude/settings.json`.
//!
//! `hooks.status` reads; `hooks.install` and `hooks.uninstall` change the settings file after a preview and
//! the person's confirmation (both destructive: the file is overwritten, after a copy is saved beside it).
//! Nothing else in MacBolt writes that file.

use super::events;
use crate::util::{self, Preview};
use anyhow::{anyhow, bail, Result};
use serde_json::{json, Map, Value};
use std::path::{Path, PathBuf};

/// Every hook event the forwarder is registered for. Each one leaves a trail the agent manager reads.
/// `WorktreeCreate` and `WorktreeRemove` are left out on purpose: a command hook on `WorktreeCreate`
/// replaces Claude Code's own worktree creation and must print the new path, which a silent forwarder
/// cannot do, and `WorktreeRemove` only fires for worktrees such a hook made.
pub const EVENTS: [&str; 21] = [
    "SessionStart", "UserPromptSubmit", "PreToolUse", "PostToolUse", "PostToolUseFailure", "PermissionRequest", "PermissionDenied", "Notification",
    "SubagentStart", "SubagentStop", "Stop", "StopFailure", "Interrupt", "TaskCreated", "TaskCompleted", "TeammateIdle", "PreCompact", "PostCompact",
    "ConfigChange", "CwdChanged", "SessionEnd",
];

/// Seconds Claude Code waits for the script. It finishes in a few milliseconds.
const TIMEOUT_SECS: u64 = 2;

/// Where the files are. Tests point every one at a temp folder; nothing here reads a fixed path.
#[derive(Debug, Clone)]
pub struct Paths {
    pub data: PathBuf,
    pub settings: PathBuf,
    pub codex_hooks: PathBuf,
}

impl Paths {
    pub fn real() -> Paths {
        let home = util::home();
        Paths { data: util::data_dir(), settings: home.join(".claude/settings.json"), codex_hooks: home.join(".codex/hooks.json") }
    }
    pub fn script(&self) -> PathBuf {
        self.data.join("hooks/macbolt-hook.sh")
    }
    pub fn events_dir(&self) -> PathBuf {
        self.data.join("events")
    }
}

/// Quotes a path for a single-quoted sh word.
fn sh_single(path: &Path) -> String {
    format!("'{}'", path.to_string_lossy().replace('\'', "'\\''"))
}

/// The forwarder, with the events folder written in. POSIX sh, no other programs on the common path but
/// `cat`, `date`, `tr` and `mkdir`; `sed` and `awk` only when stdin was not JSON. It prints nothing and exits 0.
pub fn script_text(data: &Path) -> String {
    let dir = sh_single(&data.join("events"));
    format!(
        r#"#!/bin/sh
# MacBolt's hook forwarder. MacBolt writes this file (hooks.install) and overwrites it on the next install.
# It reads one Claude Code hook event on stdin and appends it as one line to MacBolt's events folder.
# It never prints anything, because Claude Code reads the stdout of some hooks, and it always exits 0.
exec >/dev/null 2>&1
umask 077
dir={dir}
input=$(cat)
stamp=$(date -u +%Y-%m-%dT%H:%M:%SZ)
day=$(date +%Y-%m-%d)
mkdir -p "$dir" || exit 0
case $input in
  "{{"*"}}")
    # JSON: valid JSON has no bare line breaks, so dropping them keeps it one line.
    event=$(printf '%s' "$input" | tr -d '\n\r')
    line="{{\"receivedAt\":\"$stamp\",\"event\":$event}}"
    ;;
  *)
    # Not JSON: kept whole as a string, so nothing is lost. awk joins the lines (BSD sed drops a lone last line).
    tab=$(printf '\t')
    raw=$(printf '%s' "$input" | tr -d '\000-\010\013-\037' | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g' -e "s/$tab/\\\\t/g" | awk 'NR>1{{printf "\\n"}} {{printf "%s", $0}}')
    line="{{\"receivedAt\":\"$stamp\",\"raw\":\"$raw\"}}"
    ;;
esac
printf '%s\n' "$line" >> "$dir/$day.jsonl"
exit 0
"#
    )
}

/// The `command` registered in the settings: the script's full path, quoted for the shell Claude Code runs it in
/// (MacBolt's folder has a space in its name).
pub fn command_for(script: &Path) -> String {
    util::shell_quote(&script.to_string_lossy())
}

/// True when a registered command is our script and nothing else: the path as `command_for` quotes it, bare,
/// or in double quotes. A command that merely mentions the path (someone's wrapper) is not ours, so install
/// never skips it and uninstall never takes it out.
pub fn is_ours(command: &str, script: &Path) -> bool {
    let raw = script.to_string_lossy();
    let c = command.trim();
    c == command_for(script) || c == raw || c == format!("\"{raw}\"")
}

/// True when a text names our script anywhere: for a file MacBolt only reads.
fn mentions(text: &str, script: &Path) -> bool {
    text.contains(&*script.to_string_lossy())
}

/// A short name for another command hook: the folder of a generic script name (`agent-flow` for
/// `node ~/.claude/agent-flow/hook.js`), else the script's own name without its extension.
pub fn forwarder_name(command: &str) -> Option<String> {
    let words: Vec<String> = command.split_whitespace().map(|w| w.trim_matches(|c| c == '"' || c == '\'').to_string()).filter(|w| !w.is_empty()).collect();
    let script = words.iter().rev().find(|w| w.contains('/') && !w.starts_with('-')).or_else(|| words.first())?;
    let path = Path::new(script);
    let stem = path.file_stem().and_then(|s| s.to_str()).unwrap_or("").to_string();
    const GENERIC: [&str; 6] = ["hook", "hooks", "index", "main", "run", "forward"];
    if GENERIC.contains(&stem.as_str()) {
        if let Some(parent) = path.parent().and_then(|p| p.file_name()).and_then(|n| n.to_str()).filter(|n| !n.is_empty() && *n != ".claude") {
            return Some(parent.to_string());
        }
    }
    (!stem.is_empty()).then_some(stem)
}

/// What the settings file says about hook registrations.
#[derive(Debug, Default, PartialEq)]
pub struct Registration {
    pub registered: Vec<String>,
    pub missing: Vec<String>,
    pub others: Vec<String>,
}

/// The `hooks` object of a settings file, checked: an absent key is empty, anything but an object is an error,
/// and every event's value must be an array. Nothing is ever guessed about a file that does not fit, because
/// the merge writes it back.
fn hooks_of(settings: &Value) -> Result<Map<String, Value>> {
    let Some(obj) = settings.as_object() else { bail!("the settings file is not a JSON object") };
    let hooks = match obj.get("hooks") {
        None | Some(Value::Null) => Map::new(),
        Some(Value::Object(m)) => m.clone(),
        Some(_) => bail!("\"hooks\" in the settings file is not an object"),
    };
    for (event, groups) in &hooks {
        if !groups.is_array() {
            bail!("\"hooks\".\"{event}\" in the settings file is not an array");
        }
    }
    Ok(hooks)
}

fn commands_in(group: &Value) -> impl Iterator<Item = &str> {
    group.get("hooks").and_then(|h| h.as_array()).into_iter().flatten().filter(|h| h.get("type").and_then(|t| t.as_str()) == Some("command")).filter_map(|h| h.get("command").and_then(|c| c.as_str()))
}

pub fn inspect(settings: &Value, script: &Path) -> Result<Registration> {
    let hooks = hooks_of(settings)?;
    let mut reg = Registration::default();
    for event in EVENTS {
        let groups = hooks.get(event).and_then(|g| g.as_array());
        let ours = groups.into_iter().flatten().flat_map(commands_in).any(|c| is_ours(c, script));
        if ours {
            reg.registered.push(event.to_string());
        } else {
            reg.missing.push(event.to_string());
        }
    }
    for groups in hooks.values() {
        for c in groups.as_array().into_iter().flatten().flat_map(commands_in) {
            if !is_ours(c, script) {
                if let Some(name) = forwarder_name(c) {
                    if !reg.others.contains(&name) {
                        reg.others.push(name);
                    }
                }
            }
        }
    }
    Ok(reg)
}

/// The settings with our script added to every event that lacks it. Returns how many events were added.
pub fn merged(settings: &Value, script: &Path) -> Result<(Value, usize)> {
    let mut hooks = hooks_of(settings)?;
    let command = command_for(script);
    let mut added = 0;
    for event in EVENTS {
        let groups = hooks.entry(event).or_insert_with(|| json!([]));
        let arr = groups.as_array_mut().expect("checked by hooks_of");
        if arr.iter().flat_map(commands_in).any(|c| is_ours(c, script)) {
            continue;
        }
        arr.push(json!({ "hooks": [{ "type": "command", "command": command, "timeout": TIMEOUT_SECS }] }));
        added += 1;
    }
    let mut out = settings.clone();
    out["hooks"] = Value::Object(hooks);
    Ok((out, added))
}

/// The settings with every hook that runs our script taken out, and nothing else. A group left without hooks
/// goes too, as does an event left without groups. Returns how many events were changed.
pub fn removed(settings: &Value, script: &Path) -> Result<(Value, usize)> {
    let mut hooks = hooks_of(settings)?;
    let mut changed = 0;
    let mut emptied: Vec<String> = Vec::new();
    for (event, groups) in hooks.iter_mut() {
        let arr = groups.as_array_mut().expect("checked by hooks_of");
        let mut touched = false;
        let mut keep = Vec::with_capacity(arr.len());
        for mut group in arr.drain(..) {
            let had_ours = commands_in(&group).any(|c| is_ours(c, script));
            if had_ours {
                touched = true;
                if let Some(list) = group.get_mut("hooks").and_then(|h| h.as_array_mut()) {
                    list.retain(|h| !h.get("command").and_then(|c| c.as_str()).is_some_and(|c| is_ours(c, script)));
                }
                // A group that held only our hook goes with it; one that still has others stays.
                if group.get("hooks").and_then(|h| h.as_array()).is_some_and(|l| l.is_empty()) {
                    continue;
                }
            }
            keep.push(group);
        }
        *arr = keep;
        if touched {
            changed += 1;
            if arr.is_empty() {
                emptied.push(event.clone());
            }
        }
    }
    for event in emptied {
        hooks.remove(&event);
    }
    let mut out = settings.clone();
    if hooks.is_empty() {
        out.as_object_mut().map(|o| o.remove("hooks"));
    } else {
        out["hooks"] = Value::Object(hooks);
    }
    Ok((out, changed))
}

fn read_settings(path: &Path) -> Result<Value> {
    if !path.exists() {
        return Ok(json!({}));
    }
    util::read_json(path)
}

/// Writes a file that must run: created with its mode from the first byte, then moved into place.
pub fn write_executable(path: &Path, text: &str) -> Result<()> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let tmp = path.with_extension(format!("{}.{}.tmp-bolt", std::process::id(), std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0)));
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o700);
    let mut file = options.open(&tmp)?;
    std::io::Write::write_all(&mut file, text.as_bytes()).inspect_err(|_| {
        let _ = std::fs::remove_file(&tmp);
    })?;
    drop(file);
    std::fs::rename(&tmp, path).inspect_err(|_| {
        let _ = std::fs::remove_file(&tmp);
    })?;
    Ok(())
}

/// A link is refused before anything else happens: the write would otherwise land wherever it points.
fn refuse_link(path: &Path) -> Result<()> {
    if std::fs::symlink_metadata(path).is_ok_and(|m| m.file_type().is_symlink()) {
        bail!("{} is a link, so MacBolt does not write it", util::tilde(path));
    }
    Ok(())
}

/// Saves the settings file beside itself and writes the new text in its place.
fn write_settings(path: &Path, value: &Value) -> Result<Option<PathBuf>> {
    refuse_link(path)?;
    let meta = std::fs::symlink_metadata(path).ok();
    let backup = match meta {
        Some(_) => {
            let stamp = chrono::Local::now().format("%Y%m%d-%H%M%S");
            let to = (0..100)
                .map(|n| path.with_file_name(if n == 0 { format!("settings.json.macbolt-backup-{stamp}") } else { format!("settings.json.macbolt-backup-{stamp}-{n}") }))
                .find(|p| !p.exists())
                .ok_or_else(|| anyhow!("too many copies of the settings file were made this second"))?;
            let bytes = std::fs::read(path).map_err(|e| anyhow!("could not read {}: {e}", util::tilde(path)))?;
            // Created new, so a copy made the same second is never written over; with the file's own mode, so a
            // settings file the person keeps private stays private in its copy.
            let mut options = std::fs::OpenOptions::new();
            options.write(true).create_new(true);
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                let mode = std::fs::metadata(path).map(|m| m.permissions().mode() & 0o777).unwrap_or(0o600);
                std::os::unix::fs::OpenOptionsExt::mode(&mut options, mode);
            }
            let mut file = options.open(&to).map_err(|e| anyhow!("could not save a copy of {}: {e}", util::tilde(path)))?;
            std::io::Write::write_all(&mut file, &bytes)?;
            Some(to)
        }
        None => {
            if let Some(parent) = path.parent() {
                std::fs::create_dir_all(parent)?;
            }
            None
        }
    };
    let text = serde_json::to_string_pretty(value)? + "\n";
    if path.exists() {
        util::write_keeping_mode(path, text.as_bytes())?;
    } else {
        util::write_private(path, text.as_bytes())?;
    }
    Ok(backup)
}

fn codex_status(paths: &Paths) -> Value {
    let path = &paths.codex_hooks;
    let exists = path.is_file();
    let registered = exists && std::fs::read_to_string(path).map(|t| mentions(&t, &paths.script())).unwrap_or(false);
    json!({
        "path": util::tilde(path),
        "exists": exists,
        "registered": registered,
        "note": if exists { "Codex has a hooks file. MacBolt does not write it yet, so Codex sessions are shown from their processes alone." } else { "Codex has no hooks file on this Mac." },
    })
}

/// `hooks.status {}`: the script, the registration, other forwarders, and when the last event arrived.
pub fn status(paths: &Paths) -> Result<Value> {
    let script = paths.script();
    let installed = script.is_file();
    let current = installed && std::fs::read_to_string(&script).map(|t| t == script_text(&paths.data)).unwrap_or(false);
    let settings_exists = paths.settings.exists();
    let (reg, problem) = match read_settings(&paths.settings).and_then(|s| inspect(&s, &script)) {
        Ok(r) => (r, Value::Null),
        Err(e) => (Registration { registered: vec![], missing: EVENTS.iter().map(|e| e.to_string()).collect(), others: vec![] }, json!(e.to_string())),
    };
    let dir = paths.events_dir();
    let today = events::today();
    let (count, bad) = events::count_lines(&dir.join(format!("{today}.jsonl")));
    let note = if !installed || !reg.missing.is_empty() {
        "Status is guessed from each process until MacBolt's hook is installed and registered."
    } else if count == 0 {
        "The hook is registered. Events appear here as sessions run."
    } else {
        ""
    };
    Ok(json!({
        "available": true,
        "scriptInstalled": installed,
        "scriptCurrent": current,
        "scriptPath": util::tilde(&script),
        "settingsPath": util::tilde(&paths.settings),
        "settingsExists": settings_exists,
        "settingsProblem": problem,
        "registeredEvents": reg.registered,
        "missingEvents": reg.missing,
        "otherForwarders": reg.others,
        "eventsDir": util::tilde(&dir),
        "lastEventAt": events::last_event_at(&dir),
        "eventsToday": count,
        "unreadableLinesToday": bad,
        "codex": codex_status(paths),
        "note": note,
    }))
}

/// `hooks.install {confirm?}`: writes the script and adds it to the settings for every event it is missing from.
pub fn install(paths: &Paths, args: &Value) -> Result<Value> {
    refuse_link(&paths.settings)?;
    let script = paths.script();
    let settings = read_settings(&paths.settings)?;
    let (new_settings, added) = merged(&settings, &script)?;
    let script_ok = script.is_file() && std::fs::read_to_string(&script).map(|t| t == script_text(&paths.data)).unwrap_or(false);
    if added == 0 && script_ok {
        return Ok(util::done(&format!("MacBolt's hook is already registered for all {} events. Nothing to do.", EVENTS.len()), None));
    }
    let shown = util::tilde(&paths.settings);
    let effect = if added == 0 {
        format!("Rewrites MacBolt's hook script at {}. The registration in {shown} is already complete.", util::tilde(&script))
    } else {
        let after = format!("Hooks registered by others stay as they are; nothing is removed. Each event is appended as one line to {}.", util::tilde(&paths.events_dir()));
        if paths.settings.exists() {
            format!("Adds MacBolt's hook to {shown} for {added} events, after saving a copy of the file. {after}")
        } else {
            format!("Creates {shown} with MacBolt's hook for {added} events. {after}")
        }
    };
    let preview = Preview {
        effect,
        command: format!("write {} and register it in {shown} for {} events (no shell is run)", util::tilde(&script), added),
        cwd: None,
        destructive: true,
    };
    if let Some(v) = util::guard(args, &preview) {
        return Ok(v);
    }
    write_executable(&script, &script_text(&paths.data))?;
    std::fs::create_dir_all(paths.events_dir())?;
    let backup = if added > 0 { write_settings(&paths.settings, &new_settings)? } else { None };
    let mut out = util::done(&format!("Registered MacBolt's hook for {added} events."), None);
    out["added"] = json!(added);
    out["backup"] = json!(backup.map(|b| util::tilde(&b)));
    out["scriptPath"] = json!(util::tilde(&script));
    Ok(out)
}

/// `hooks.uninstall {confirm?}`: takes our hook out of the settings. The script and the events stay.
pub fn uninstall(paths: &Paths, args: &Value) -> Result<Value> {
    refuse_link(&paths.settings)?;
    let script = paths.script();
    let settings = read_settings(&paths.settings)?;
    let (new_settings, changed) = removed(&settings, &script)?;
    if changed == 0 {
        return Ok(util::done("MacBolt's hook is not registered. Nothing to do.", None));
    }
    let shown = util::tilde(&paths.settings);
    let preview = Preview {
        effect: format!("Removes MacBolt's hook from {shown} for {changed} events, after saving a copy of the file. Other hooks stay."),
        command: format!("remove MacBolt's entries from {shown} (no shell is run)"),
        cwd: None,
        destructive: true,
    };
    if let Some(v) = util::guard(args, &preview) {
        return Ok(v);
    }
    let backup = write_settings(&paths.settings, &new_settings)?;
    let mut out = util::done(&format!("Removed MacBolt's hook from {changed} events."), None);
    out["removed"] = json!(changed);
    out["backup"] = json!(backup.map(|b| util::tilde(&b)));
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    const AGENT_FLOW: &str = "\"/opt/homebrew/bin/node\" \"/Users/me/.claude/agent-flow/hook.js\"";

    fn settings_with_agent_flow() -> Value {
        json!({
            "model": "opus",
            "hooks": {
                "SessionStart": [{ "hooks": [{ "type": "command", "command": AGENT_FLOW, "timeout": 2 }] }],
                "PreToolUse": [{ "matcher": "Bash", "hooks": [{ "type": "command", "command": "/x/guard.sh" }] }],
                "Stop": [{ "hooks": [{ "type": "command", "command": AGENT_FLOW, "timeout": 2 }] }]
            }
        })
    }

    #[test]
    fn merge_adds_once_and_keeps_other_hooks() {
        let script = Path::new("/Users/me/Library/Application Support/MacBolt/hooks/macbolt-hook.sh");
        let (once, added) = merged(&settings_with_agent_flow(), script).unwrap();
        assert_eq!(added, EVENTS.len());
        assert_eq!(once["model"], "opus", "other settings stay");
        let start = once["hooks"]["SessionStart"].as_array().unwrap();
        assert_eq!(start.len(), 2);
        assert_eq!(start[0]["hooks"][0]["command"], AGENT_FLOW, "agent-flow stays first");
        assert_eq!(start[1]["hooks"][0]["command"], "'/Users/me/Library/Application Support/MacBolt/hooks/macbolt-hook.sh'", "quoted for the shell");
        assert_eq!(start[1]["hooks"][0]["timeout"], 2);
        assert_eq!(once["hooks"]["PreToolUse"][0]["matcher"], "Bash");
        assert!(once["hooks"].get("WorktreeCreate").is_none(), "never registered: it would replace worktree creation");

        let (twice, again) = merged(&once, script).unwrap();
        assert_eq!(again, 0);
        assert_eq!(twice, once, "idempotent");

        let reg = inspect(&once, script).unwrap();
        assert_eq!(reg.registered.len(), EVENTS.len());
        assert!(reg.missing.is_empty());
        assert_eq!(reg.others, vec!["agent-flow", "guard"]);

        let (back, removed_n) = removed(&once, script).unwrap();
        assert_eq!(removed_n, EVENTS.len());
        assert_eq!(back, settings_with_agent_flow(), "removal leaves exactly what was there");
        let (same, none) = removed(&back, script).unwrap();
        assert_eq!(none, 0);
        assert_eq!(same, back);
        // A file with only our hooks loses the key entirely.
        let (ours_only, _) = merged(&json!({}), script).unwrap();
        let (cleared, _) = removed(&ours_only, script).unwrap();
        assert_eq!(cleared, json!({}));
        // Someone else's empty group or event is not ours to tidy.
        let odd = json!({ "hooks": { "Stop": [{ "hooks": [] }], "Setup": [] } });
        let (with_ours, _) = merged(&odd, script).unwrap();
        let (back_to_odd, _) = removed(&with_ours, script).unwrap();
        assert_eq!(back_to_odd, odd);
    }

    #[test]
    fn ours_is_the_script_alone_however_the_path_is_spelled() {
        let script = Path::new("/Users/me/Library/Application Support/Mac'Bolt/hooks/macbolt-hook.sh");
        assert!(is_ours(&command_for(script), script));
        assert!(is_ours("/Users/me/Library/Application Support/Mac'Bolt/hooks/macbolt-hook.sh", script));
        assert!(is_ours("\"/Users/me/Library/Application Support/Mac'Bolt/hooks/macbolt-hook.sh\"", script));
        assert!(!is_ours("/x/wrap.sh '/Users/me/Library/Application Support/Mac'\\''Bolt/hooks/macbolt-hook.sh'", script), "a wrapper that mentions the path is not ours");
        assert!(!is_ours("/Users/me/Library/Application Support/Mac'Bolt/hooks/macbolt-hook.sh --verbose", script));
        // A data folder with a quote in its name still installs once and reads back as registered.
        let (once, added) = merged(&json!({}), script).unwrap();
        assert_eq!(added, EVENTS.len());
        let (twice, again) = merged(&once, script).unwrap();
        assert_eq!((again, &twice), (0, &once));
        let reg = inspect(&once, script).unwrap();
        assert_eq!(reg.registered.len(), EVENTS.len());
        assert!(reg.others.is_empty(), "{:?}", reg.others);
        let wrapped = json!({ "hooks": { "Stop": [{ "hooks": [{ "type": "command", "command": format!("/x/wrap.sh {}", command_for(script)) }] }] } });
        let reg = inspect(&wrapped, script).unwrap();
        assert!(reg.registered.is_empty());
        assert_eq!(reg.others.len(), 1, "listed as somebody else's hook: {:?}", reg.others);
        let (same, n) = removed(&wrapped, script).unwrap();
        assert_eq!((n, &same), (0, &wrapped), "uninstall leaves the wrapper alone");
    }

    #[test]
    fn a_settings_file_that_does_not_fit_is_never_rewritten() {
        let script = Path::new("/d/hooks/macbolt-hook.sh");
        assert!(merged(&json!([]), script).is_err());
        assert!(merged(&json!({ "hooks": "yes" }), script).is_err());
        assert!(merged(&json!({ "hooks": { "Stop": {} } }), script).is_err());
        assert!(inspect(&json!({ "hooks": null }), script).is_ok(), "a null hooks key is the same as none");
    }

    #[test]
    fn names_other_forwarders() {
        assert_eq!(forwarder_name(AGENT_FLOW).as_deref(), Some("agent-flow"));
        assert_eq!(forwarder_name("/x/guardline/run.sh --strict").as_deref(), Some("guardline"));
        assert_eq!(forwarder_name("~/bin/docs-location.sh").as_deref(), Some("docs-location"));
        assert_eq!(forwarder_name("python3 /opt/tools/notify.py").as_deref(), Some("notify"));
        assert_eq!(forwarder_name(""), None);
    }

    #[test]
    fn the_script_parses_appends_and_prints_nothing() {
        let _lock = util::test_lock();
        let dir = tempfile::tempdir().unwrap();
        // A folder with a space and a quote in its name, like the real Application Support folder but worse.
        let data = dir.path().join("Application Support/Mac'Bolt");
        let script = data.join("hooks/macbolt-hook.sh");
        write_executable(&script, &script_text(&data)).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(std::fs::metadata(&script).unwrap().permissions().mode() & 0o777, 0o700);
        }
        let path = script.to_string_lossy().to_string();
        let check = util::run("/bin/sh", &["-n", &path], None, 5).unwrap();
        assert!(check.ok, "sh -n: {}", check.stderr);

        // Run it the way Claude Code does: through a shell, with the registered command string.
        let command = command_for(&script);
        let event = r#"{"session_id":"s1","hook_event_name":"PreToolUse","tool_name":"Bash","tool_input":{"command":"ls"}}"#;
        let started = std::time::Instant::now();
        let out = util::run_with_input("/bin/sh", &["-c", &command], None, 5, Some(event)).unwrap();
        // Claude Code waits for the hook; well under its timeout even while the whole suite runs in parallel.
        assert!(started.elapsed() < std::time::Duration::from_secs(5));
        assert!(out.ok && out.stdout.is_empty() && out.stderr.is_empty(), "{out:?}");
        let out = util::run_with_input("/bin/sh", &["-c", &command], None, 5, Some("not json\n\"quoted\" \\ back\ttab")).unwrap();
        assert!(out.ok && out.stdout.is_empty());
        // Pretty-printed JSON is still one line in the file.
        util::run_with_input("/bin/sh", &["-c", &command], None, 5, Some("{\n  \"hook_event_name\": \"Stop\",\n  \"session_id\": \"s1\"\n}\n")).unwrap();
        // One line that is not JSON, and nothing at all.
        util::run_with_input("/bin/sh", &["-c", &command], None, 5, Some("plain words")).unwrap();
        util::run_with_input("/bin/sh", &["-c", &command], None, 5, Some("")).unwrap();
        // A tool response of a few megabytes, within the time Claude Code allows.
        let big = format!("{{\"hook_event_name\":\"PostToolUse\",\"session_id\":\"s1\",\"tool_response\":\"{}\"}}", "x".repeat(3 * 1024 * 1024));
        let started = std::time::Instant::now();
        let out = util::run_with_input("/bin/sh", &["-c", &command], None, 5, Some(&big)).unwrap();
        assert!(out.ok && started.elapsed() < std::time::Duration::from_secs(5), "{:?}", started.elapsed());

        let day = chrono::Local::now().format("%Y-%m-%d").to_string();
        let file = data.join(format!("events/{day}.jsonl"));
        let text = std::fs::read_to_string(&file).unwrap();
        let lines: Vec<&str> = text.lines().collect();
        assert_eq!(lines.len(), 6, "{}", text.len());
        let plain: Value = serde_json::from_str(lines[3]).unwrap();
        assert_eq!(plain["raw"], "plain words");
        let nothing: Value = serde_json::from_str(lines[4]).unwrap();
        assert_eq!(nothing["raw"], "");
        let big_line: Value = serde_json::from_str(lines[5]).unwrap();
        assert_eq!(big_line["event"]["hook_event_name"], "PostToolUse");
        let first: Value = serde_json::from_str(lines[0]).unwrap();
        assert_eq!(first["event"]["tool_input"]["command"], "ls");
        assert!(first["receivedAt"].as_str().unwrap().ends_with('Z'));
        let second: Value = serde_json::from_str(lines[1]).unwrap();
        assert_eq!(second["raw"], "not json\n\"quoted\" \\ back\ttab");
        let third: Value = serde_json::from_str(lines[2]).unwrap();
        assert_eq!(third["event"]["hook_event_name"], "Stop");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(std::fs::metadata(&file).unwrap().permissions().mode() & 0o077, 0, "events are private");
        }
    }

    #[test]
    fn install_previews_backs_up_and_is_idempotent() {
        let _lock = util::test_lock();
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths { data: dir.path().join("data"), settings: dir.path().join("claude/settings.json"), codex_hooks: dir.path().join("codex/hooks.json") };
        std::fs::create_dir_all(dir.path().join("claude")).unwrap();
        std::fs::write(&paths.settings, serde_json::to_string_pretty(&settings_with_agent_flow()).unwrap()).unwrap();
        #[cfg(unix)]
        std::fs::set_permissions(&paths.settings, std::os::unix::fs::PermissionsExt::from_mode(0o600)).unwrap();

        let before = status(&paths).unwrap();
        assert_eq!(before["scriptInstalled"], false);
        assert_eq!(before["missingEvents"].as_array().unwrap().len(), EVENTS.len());
        assert_eq!(before["otherForwarders"], json!(["agent-flow", "guard"]));
        assert_eq!(before["codex"]["exists"], false);

        let preview = install(&paths, &json!({})).unwrap();
        assert_eq!(preview["preview"]["destructive"], true);
        assert!(preview["preview"]["effect"].as_str().unwrap().starts_with("Adds MacBolt's hook to"), "{preview}");
        assert!(preview["preview"]["effect"].as_str().unwrap().contains("Hooks registered by others stay as they are; nothing is removed."), "the preview carries what the tab no longer spells out: {preview}");
        assert!(!paths.script().exists(), "a preview writes nothing");
        assert_eq!(std::fs::read_dir(dir.path().join("claude")).unwrap().count(), 1, "no backup before confirm");

        std::env::set_var("BOLT_DRY_RUN", "1");
        let dry = install(&paths, &json!({ "confirm": true })).unwrap();
        std::env::remove_var("BOLT_DRY_RUN");
        assert_eq!(dry["dryRun"], true);
        assert!(!paths.script().exists());

        let done = install(&paths, &json!({ "confirm": true })).unwrap();
        assert_eq!(done["done"], true);
        assert_eq!(done["added"], EVENTS.len());
        assert!(paths.script().is_file());
        let backups: Vec<_> = std::fs::read_dir(dir.path().join("claude")).unwrap().flatten().filter(|e| e.file_name().to_string_lossy().contains("macbolt-backup-")).collect();
        assert_eq!(backups.len(), 1);
        assert_eq!(std::fs::read_to_string(backups[0].path()).unwrap(), serde_json::to_string_pretty(&settings_with_agent_flow()).unwrap(), "the copy is the file as it was");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(std::fs::metadata(backups[0].path()).unwrap().permissions().mode() & 0o777, 0o600, "the copy keeps the file's own mode");
            assert_eq!(std::fs::metadata(&paths.settings).unwrap().permissions().mode() & 0o777, 0o600);
        }
        let written: Value = util::read_json(&paths.settings).unwrap();
        assert_eq!(written["hooks"]["SessionStart"][0]["hooks"][0]["command"], AGENT_FLOW);
        assert!(is_ours(written["hooks"]["UserPromptSubmit"][0]["hooks"][0]["command"].as_str().unwrap(), &paths.script()));

        let after = status(&paths).unwrap();
        assert_eq!(after["scriptInstalled"], true);
        assert_eq!(after["scriptCurrent"], true);
        assert_eq!(after["missingEvents"], json!([]));
        assert_eq!(after["eventsToday"], 0);

        let again = install(&paths, &json!({})).unwrap();
        assert_eq!(again["done"], true);
        assert!(again["message"].as_str().unwrap().contains("already registered"));

        let un = uninstall(&paths, &json!({})).unwrap();
        assert_eq!(un["preview"]["destructive"], true);
        let un = uninstall(&paths, &json!({ "confirm": true })).unwrap();
        assert_eq!(un["removed"], EVENTS.len());
        let restored: Value = util::read_json(&paths.settings).unwrap();
        assert_eq!(restored, settings_with_agent_flow());
        assert_eq!(uninstall(&paths, &json!({})).unwrap()["done"], true);
    }

    #[test]
    fn a_missing_settings_file_is_created_without_a_backup() {
        let _lock = util::test_lock();
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths { data: dir.path().join("data"), settings: dir.path().join("claude/settings.json"), codex_hooks: dir.path().join("none") };
        let preview = install(&paths, &json!({})).unwrap();
        assert!(preview["preview"]["effect"].as_str().unwrap().starts_with("Creates"));
        let done = install(&paths, &json!({ "confirm": true })).unwrap();
        assert_eq!(done["backup"], Value::Null);
        let written: Value = util::read_json(&paths.settings).unwrap();
        assert_eq!(written["hooks"].as_object().unwrap().len(), EVENTS.len());
    }

    #[cfg(unix)]
    #[test]
    fn a_linked_settings_file_is_refused() {
        let _lock = util::test_lock();
        let dir = tempfile::tempdir().unwrap();
        let real = dir.path().join("real.json");
        std::fs::write(&real, "{}").unwrap();
        let link = dir.path().join("settings.json");
        std::os::unix::fs::symlink(&real, &link).unwrap();
        let paths = Paths { data: dir.path().join("data"), settings: link, codex_hooks: dir.path().join("none") };
        let err = install(&paths, &json!({ "confirm": true })).unwrap_err();
        assert!(err.to_string().contains("is a link"));
        assert_eq!(std::fs::read_to_string(&real).unwrap(), "{}");
    }
}
