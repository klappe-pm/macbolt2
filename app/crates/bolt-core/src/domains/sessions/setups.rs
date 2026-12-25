//! Session setups: saved ways to start a session, kept in `data_dir()/setups.json`.

use crate::util::{self, Preview};
use anyhow::{anyhow, bail, Result};
use once_cell::sync::Lazy;
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};

pub const CLAUDE_MODES: [&str; 6] = ["manual", "acceptEdits", "plan", "auto", "dontAsk", "bypassPermissions"];
pub const CODEX_MODES: [&str; 2] = ["on-request", "never"];
pub const EFFORTS: [&str; 5] = ["low", "medium", "high", "xhigh", "max"];
pub const CLAUDE_ALIASES: [&str; 3] = ["fable", "opus", "sonnet"];
/// Keys `setups.list` adds to each row for display.
pub const DERIVED: [&str; 7] = ["runtimeLabel", "command", "problems", "projectName", "projectPath", "projectKnown", "confirm"];

static ID: Lazy<Regex> = Lazy::new(|| Regex::new(r"^[A-Za-z0-9_-]{1,64}$").unwrap());
static MODEL: Lazy<Regex> = Lazy::new(|| Regex::new(r"^[A-Za-z0-9][A-Za-z0-9._:/\[\]-]{0,99}$").unwrap());

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Setup {
    pub id: String,
    /// The operator's own words for it.
    pub name: String,
    /// "claude" or "codex".
    pub runtime: String,
    pub model: String,
    pub effort: String,
    pub permission_mode: String,
    /// The folder it starts in when no project is given. May be empty.
    pub project: String,
    /// More folders the session may read and change (`--add-dir`).
    pub add_dirs: Vec<String>,
    /// Sent as the first message. May be empty.
    pub prompt: String,
    pub notes: String,
    pub created: String,
    pub updated: String,
    pub used: u64,
    pub last_used: Option<String>,
    /// Keys this version does not know are kept as they are.
    #[serde(flatten)]
    pub other: Map<String, Value>,
}

#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(default)]
struct Store {
    setups: Vec<Setup>,
    #[serde(flatten)]
    other: Map<String, Value>,
}

pub fn store_file(data: &Path) -> PathBuf {
    data.join("setups.json")
}

pub fn read_all(data: &Path) -> Result<Vec<Setup>> {
    let file = store_file(data);
    if !file.exists() {
        return Ok(Vec::new());
    }
    Ok(util::read_json::<Store>(&file)?.setups)
}

fn write_all(data: &Path, setups: Vec<Setup>) -> Result<()> {
    let file = store_file(data);
    let other = if file.exists() { util::read_json::<Store>(&file).map(|s| s.other).unwrap_or_default() } else { Map::new() };
    let text = serde_json::to_string_pretty(&Store { setups, other })?;
    util::write_private(&file, (text + "\n").as_bytes())
}

pub fn find(data: &Path, id: &str) -> Result<Setup> {
    if !ID.is_match(id) {
        bail!("that is not a setup id");
    }
    read_all(data)?.into_iter().find(|s| s.id == id).ok_or_else(|| anyhow!("there is no setup with the id {id}"))
}

/// The line (counted from 1) of each key of one setup in the setups file's text, so the page can name
/// `setups.json:12` as the source of a value. Reads the shape `write_all` writes (two spaces a level); a
/// hand-edited file in another shape gives what it can, and an id not found gives nothing.
pub fn field_lines(text: &str, id: &str) -> Map<String, Value> {
    let lines: Vec<&str> = text.lines().collect();
    let indent = |l: &str| l.len() - l.trim_start().len();
    let id_key = format!("\"id\": {}", serde_json::to_string(id).unwrap_or_default());
    let mut out = Map::new();
    let Some(at) = lines.iter().position(|l| l.trim_start().trim_end_matches(',') == id_key) else { return out };
    let key_indent = indent(lines[at]);
    // The object around the id: back to its opening brace, forward to the brace that closes it.
    let start = (0..at).rev().find(|&i| lines[i].trim() == "{" && indent(lines[i]) + 2 == key_indent).unwrap_or(at);
    let end = (at..lines.len()).find(|&i| lines[i].trim_start().starts_with('}') && indent(lines[i]) + 2 == key_indent).unwrap_or(lines.len());
    for (i, l) in lines.iter().enumerate().take(end).skip(start) {
        if indent(l) != key_indent {
            continue;
        }
        if let Some(key) = l.trim_start().strip_prefix('"').and_then(|r| r.split_once("\":")).map(|(k, _)| k.to_string()) {
            out.entry(key).or_insert(json!(i + 1));
        }
    }
    out
}

/// The line of a top-level key in a JSON file's text, counted from 1.
fn key_line(text: &str, key: &str) -> Option<usize> {
    let needle = format!("\"{key}\":");
    text.lines().position(|l| l.trim_start().starts_with(&needle)).map(|i| i + 1)
}

/// Where the terminal a launch opens in is decided: the `terminalApp` line of MacBolt's settings file when
/// that setting is what picked it, else the built-in rule.
pub fn terminal_source(chosen_text: Option<&str>, settings_file: &Path, picked: &str) -> String {
    let chosen = chosen_text.and_then(|t| serde_json::from_str::<Value>(t).ok()).and_then(|v| v.get("terminalApp").and_then(|a| a.as_str()).map(|s| s.to_string()));
    match chosen {
        Some(c) if c == picked => {
            let line = chosen_text.and_then(|t| key_line(t, "terminalApp"));
            match line {
                Some(n) => format!("{}:{n}", util::tilde(settings_file)),
                None => util::tilde(settings_file),
            }
        }
        _ => "MacBolt's default: Ghostty when installed, else Terminal".into(),
    }
}

pub fn program(runtime: &str) -> &'static str {
    if runtime == "codex" {
        "codex"
    } else {
        "claude"
    }
}

pub fn runtime_label(runtime: &str) -> &'static str {
    if runtime == "codex" {
        super::model::CODEX
    } else {
        super::model::CLAUDE
    }
}

/// Tidies a setup that came from the page and says what is wrong with it, if anything.
pub fn validate(mut s: Setup) -> Result<Setup> {
    // Values the list adds for display are not part of a setup and are never stored.
    for shown in DERIVED {
        s.other.remove(shown);
    }
    s.name = s.name.trim().to_string();
    s.model = s.model.trim().to_string();
    s.project = s.project.trim().to_string();
    let mut seen = std::collections::HashSet::new();
    s.add_dirs = s.add_dirs.iter().map(|d| d.trim().to_string()).filter(|d| !d.is_empty() && seen.insert(d.clone())).collect();
    if s.name.is_empty() {
        bail!("Give the setup a name");
    }
    if s.name.chars().count() > 80 {
        bail!("the name is longer than 80 characters");
    }
    if s.runtime.is_empty() {
        s.runtime = "claude".into();
    }
    if s.runtime != "claude" && s.runtime != "codex" {
        bail!("the runtime must be claude or codex");
    }
    if !s.model.is_empty() && !MODEL.is_match(&s.model) {
        bail!("the model name has characters a model name cannot have");
    }
    let modes: &[&str] = if s.runtime == "codex" { &CODEX_MODES } else { &CLAUDE_MODES };
    if !s.permission_mode.is_empty() && !modes.contains(&s.permission_mode.as_str()) {
        bail!("{} has no permission mode called {}", runtime_label(&s.runtime), s.permission_mode);
    }
    if !s.effort.is_empty() && !EFFORTS.contains(&s.effort.as_str()) {
        bail!("the effort must be one of: {}", EFFORTS.join(", "));
    }
    for dir in s.add_dirs.iter().chain(std::iter::once(&s.project)).filter(|d| !d.is_empty()) {
        if !util::expand(dir).is_dir() {
            bail!("{dir} is not a folder on this Mac");
        }
    }
    if s.prompt.chars().count() > 60_000 {
        bail!("the first prompt is longer than 60,000 characters");
    }
    Ok(s)
}

/// The exact program and arguments a setup starts. `prompt` replaces the setup's own first prompt.
pub fn command_args(s: &Setup, prompt: Option<&str>) -> Vec<String> {
    let mut a: Vec<String> = Vec::new();
    let mut flag = |name: &str, value: &str| {
        if !value.is_empty() {
            a.push(name.to_string());
            a.push(value.to_string());
        }
    };
    flag("--model", &s.model);
    if s.runtime == "codex" {
        flag("--ask-for-approval", &s.permission_mode);
    } else {
        flag("--effort", &s.effort);
        flag("--permission-mode", &s.permission_mode);
    }
    for dir in &s.add_dirs {
        flag("--add-dir", &util::expand(dir).to_string_lossy());
    }
    let first = prompt.unwrap_or(&s.prompt).trim();
    if !first.is_empty() {
        // "--" ends the options, so a prompt can never be read as a flag or as another folder.
        a.push("--".into());
        a.push(first.to_string());
    }
    a
}

pub fn command_line(s: &Setup, prompt: Option<&str>) -> String {
    let args = command_args(s, prompt);
    util::shell_line(program(&s.runtime), &args.iter().map(|x| x.as_str()).collect::<Vec<_>>())
}

fn now() -> String {
    super::model::iso(chrono::Utc::now())
}

fn new_id(name: &str, taken: &[Setup]) -> String {
    let slug: String = name.to_lowercase().chars().map(|c| if c.is_ascii_alphanumeric() { c } else { '-' }).collect();
    let slug = slug.split('-').filter(|p| !p.is_empty()).collect::<Vec<_>>().join("-");
    // "new" is the address of the empty editor, so no setup may have it as its id.
    let base = if slug.is_empty() || slug == "new" { "setup".to_string() } else { slug.chars().take(40).collect() };
    let mut id = base.clone();
    let mut n = 2;
    while taken.iter().any(|s| s.id == id) {
        id = format!("{base}-{n}");
        n += 1;
    }
    id
}

fn setup_arg(args: &Value) -> Result<Setup> {
    let raw = args.get("setup").ok_or_else(|| anyhow!("missing argument: setup"))?;
    Ok(serde_json::from_value(raw.clone()).map_err(|e| anyhow!("the setup is not in the expected form: {e}"))?)
}

/// `setups.save {setup}`: adds a setup, or replaces the one with the same id.
pub fn save(data: &Path, args: &Value) -> Result<Value> {
    let incoming = validate(setup_arg(args)?)?;
    let mut all = read_all(data)?;
    let existing = if incoming.id.is_empty() { None } else { Some(find(data, &incoming.id)?) };
    let file = util::tilde(&store_file(data));
    let preview = Preview {
        effect: match &existing {
            Some(old) => format!("Saves your changes to the setup “{}” in {file}.", old.name),
            None => format!("Adds the setup “{}” to {file}.", incoming.name),
        },
        command: format!("write {file}  # {}: {}", incoming.name, command_line(&incoming, None)),
        cwd: None,
        destructive: false,
    };
    if let Some(v) = util::guard(args, &preview) {
        return Ok(v);
    }
    let mut saved = incoming;
    saved.updated = now();
    match existing {
        Some(old) => {
            saved.created = old.created;
            saved.used = old.used;
            saved.last_used = old.last_used;
            for (k, v) in old.other {
                saved.other.entry(k).or_insert(v);
            }
            let slot = all.iter_mut().find(|s| s.id == saved.id).ok_or_else(|| anyhow!("the setup disappeared while saving"))?;
            *slot = saved.clone();
        }
        None => {
            saved.id = new_id(&saved.name, &all);
            saved.created = saved.updated.clone();
            all.push(saved.clone());
        }
    }
    write_all(data, all)?;
    let mut out = util::done(&format!("Saved the setup “{}”", saved.name), None);
    out["id"] = json!(saved.id);
    Ok(out)
}

/// `setups.delete {id}`.
pub fn delete(data: &Path, args: &Value) -> Result<Value> {
    let id: String = util::arg(args, "id")?;
    let setup = find(data, &id)?;
    let file = util::tilde(&store_file(data));
    let preview = Preview {
        effect: format!("Deletes the setup “{}”. Sessions it started are not touched.", setup.name),
        command: format!("remove the setup {id} from {file}"),
        cwd: None,
        destructive: true,
    };
    if let Some(v) = util::guard(args, &preview) {
        return Ok(v);
    }
    let all: Vec<Setup> = read_all(data)?.into_iter().filter(|s| s.id != id).collect();
    write_all(data, all)?;
    Ok(util::done(&format!("Deleted the setup “{}”", setup.name), None))
}

/// `setups.duplicate {id}`.
pub fn duplicate(data: &Path, args: &Value) -> Result<Value> {
    let id: String = util::arg(args, "id")?;
    let setup = find(data, &id)?;
    let mut all = read_all(data)?;
    let mut copy = setup.clone();
    copy.name = format!("{} copy", setup.name);
    copy.id = new_id(&copy.name, &all);
    let file = util::tilde(&store_file(data));
    let preview = Preview {
        effect: format!("Adds “{}”, a copy of “{}”, to {file}.", copy.name, setup.name),
        command: format!("write {file}  # {}: {}", copy.name, command_line(&copy, None)),
        cwd: None,
        destructive: false,
    };
    if let Some(v) = util::guard(args, &preview) {
        return Ok(v);
    }
    copy.created = now();
    copy.updated = copy.created.clone();
    copy.used = 0;
    copy.last_used = None;
    all.push(copy.clone());
    write_all(data, all)?;
    let mut out = util::done(&format!("Added “{}”", copy.name), None);
    out["id"] = json!(copy.id);
    Ok(out)
}

/// Notes that a setup started a session. Never fails a launch.
pub fn mark_used(data: &Path, id: &str) {
    let Ok(mut all) = read_all(data) else { return };
    if let Some(s) = all.iter_mut().find(|s| s.id == id) {
        s.used += 1;
        s.last_used = Some(now());
        let _ = write_all(data, all);
    }
}

/// One session start MacBolt made from a setup, kept in `data_dir()/launches.jsonl` so a session can be
/// traced back to the setup that started it. The runtime writes its own transcript later; the first
/// session of that runtime to start in the launch's folder within ten minutes is taken to be the one, and
/// its id is written back here (`session`) so no other session can claim the same launch (`trace`).
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Launch {
    pub setup: String,
    /// "claude" or "codex".
    pub runtime: String,
    pub cwd: String,
    pub time: String,
    /// The session this launch was traced to, once one was seen. A bound launch matches nothing else.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub session: Option<String>,
}

pub fn launches_file(data: &Path) -> PathBuf {
    data.join("launches.jsonl")
}

/// The newest launches are kept; older ones fall off the end of the file.
const LAUNCHES_KEPT: usize = 2000;

pub fn read_launches(data: &Path) -> Vec<Launch> {
    let Ok(text) = std::fs::read_to_string(launches_file(data)) else { return Vec::new() };
    text.lines().filter_map(|l| serde_json::from_str(l).ok()).collect()
}

/// Writes the launches back, one line each. Never fails a read or a launch.
fn write_launches(data: &Path, all: &[Launch]) {
    let mut text = String::new();
    for l in all {
        if let Ok(line) = serde_json::to_string(l) {
            text.push_str(&line);
            text.push('\n');
        }
    }
    let _ = util::write_private(&launches_file(data), text.as_bytes());
}

/// Appends a launch. Never fails a launch: a record that cannot be written is simply not kept.
pub fn record_launch(data: &Path, setup: &str, runtime: &str, cwd: &Path) {
    let mut all = read_launches(data);
    all.push(Launch { setup: setup.to_string(), runtime: runtime.to_string(), cwd: cwd.to_string_lossy().to_string(), time: now(), session: None });
    if all.len() > LAUNCHES_KEPT {
        all.drain(..all.len() - LAUNCHES_KEPT);
    }
    write_launches(data, &all);
}

/// How long after a launch its session may start: the terminal has to open and the runtime has to load.
const LAUNCH_WINDOW_SECS: i64 = 10 * 60;

/// A session as `trace` sees it. `program` is "claude" or "codex", like `Launch::runtime`.
#[derive(Debug, Clone, PartialEq)]
pub struct Started<'a> {
    pub id: &'a str,
    pub program: &'a str,
    pub cwd: &'a str,
    pub started: Option<&'a str>,
}

/// A folder as it is compared: trailing slashes dropped, and symlinks followed when it is on this Mac.
pub fn folder_key(path: &str) -> String {
    let trimmed = path.trim_end_matches('/');
    let trimmed = if trimmed.is_empty() { path } else { trimmed };
    std::fs::canonicalize(trimmed).map(|p| p.to_string_lossy().to_string()).unwrap_or_else(|_| trimmed.to_string())
}

/// Traces each launch to the one session it started, and gives session id → setup id.
///
/// A launch already bound to a session keeps it. An unbound launch takes the first session of its runtime
/// to start in its folder within ten minutes of it (a minute of clock skew is allowed) that no earlier
/// launch has claimed, and is bound to it. Nothing else inherits the launch: a session the operator started
/// by hand in the same folder a little later is left alone. The second value says whether a launch was
/// newly bound, so the caller can write the launches back.
pub fn trace(launches: &mut [Launch], sessions: &[Started]) -> (HashMap<String, String>, bool) {
    let mut out: HashMap<String, String> = HashMap::new();
    if launches.is_empty() {
        return (out, false);
    }
    let present: HashSet<&str> = sessions.iter().map(|s| s.id).collect();
    let mut claimed: HashSet<String> = HashSet::new();
    for l in launches.iter() {
        if let Some(id) = &l.session {
            claimed.insert(id.clone());
            if present.contains(id.as_str()) {
                out.insert(id.clone(), l.setup.clone());
            }
        }
    }
    // Launches still looking for their session, oldest first, so an earlier launch gets the earlier session.
    let mut open: Vec<(chrono::DateTime<chrono::Utc>, usize)> =
        launches.iter().enumerate().filter(|(_, l)| l.session.is_none()).filter_map(|(i, l)| Some((super::model::parse_time(&l.time)?, i))).collect();
    if open.is_empty() {
        return (out, false);
    }
    open.sort();
    // Sessions with a start time, oldest first. A folder is resolved only when a launch has a session in its
    // window of time, so a long list of old launches costs no disk reads.
    let mut timed: Vec<(chrono::DateTime<chrono::Utc>, &Started)> = sessions.iter().filter_map(|s| Some((super::model::parse_time(s.started?)?, s))).collect();
    timed.sort_by_key(|(t, _)| *t);
    let mut keys: HashMap<&str, String> = HashMap::new();
    let mut changed = false;
    for (at, i) in open {
        let (runtime, cwd, setup) = (launches[i].runtime.clone(), launches[i].cwd.clone(), launches[i].setup.clone());
        let near: Vec<&Started> = timed
            .iter()
            .filter(|(t, s)| !claimed.contains(s.id) && s.program == runtime && (-60..=LAUNCH_WINDOW_SECS).contains(&(*t - at).num_seconds()))
            .map(|(_, s)| *s)
            .collect();
        if near.is_empty() {
            continue;
        }
        let key = folder_key(&cwd);
        let hit = near.into_iter().find(|s| *keys.entry(s.cwd).or_insert_with(|| folder_key(s.cwd)) == key);
        if let Some(s) = hit {
            claimed.insert(s.id.to_string());
            out.insert(s.id.to_string(), setup);
            launches[i].session = Some(s.id.to_string());
            changed = true;
        }
    }
    (out, changed)
}

fn dry_run() -> bool {
    std::env::var("BOLT_DRY_RUN").map(|v| v == "1").unwrap_or(false)
}

/// The setup each session was started from, by session id, from the launches on this Mac.
///
/// A launch that finds its session for the first time is bound to it in the file, so the answer holds from
/// then on (a read writes this once per launch). The file is read again just before writing and only the
/// new bindings are copied in, so a launch recorded meanwhile is kept. With `BOLT_DRY_RUN=1` nothing is
/// written; the answer is the same.
pub fn traced(data: &Path, sessions: &[Started]) -> HashMap<String, String> {
    let mut launches = read_launches(data);
    if launches.is_empty() {
        return HashMap::new();
    }
    let (map, changed) = trace(&mut launches, sessions);
    if changed && !dry_run() {
        let mut fresh = read_launches(data);
        for f in fresh.iter_mut().filter(|f| f.session.is_none()) {
            let bound = launches.iter().find(|b| b.session.is_some() && b.setup == f.setup && b.runtime == f.runtime && b.cwd == f.cwd && b.time == f.time);
            if let Some(b) = bound {
                f.session = b.session.clone();
            }
        }
        write_launches(data, &fresh);
    }
    map
}

fn file_row(what: &str, path: &Path, scope: &str) -> Value {
    let meta = std::fs::metadata(path).ok().filter(|m| m.is_file());
    json!({
        "what": what,
        "path": util::tilde(path),
        "scope": scope,
        "exists": meta.is_some(),
        "bytes": meta.as_ref().map(|m| m.len()),
        "changed": meta.and_then(|m| m.modified().ok()).and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).and_then(|d| super::model::iso_from_ms(d.as_millis() as i64)),
    })
}

/// What a session started from this setup would load and run. Reads nothing but file names and sizes.
pub fn describe(s: &Setup, project: Option<&Path>, prompt: Option<&str>) -> Value {
    let home = util::home();
    let start = project.map(|p| p.to_path_buf()).or_else(|| Some(util::expand(&s.project)).filter(|_| !s.project.is_empty()));
    let codex = s.runtime == "codex";
    let mut flags = Vec::new();
    let mut flag = |name: &str, value: &str, meaning: &str| {
        flags.push(json!({ "flag": name, "value": value, "meaning": meaning, "set": !value.is_empty() }));
    };
    flag("--model", &s.model, "The model that answers. Left empty, the runtime's own default is used.");
    if codex {
        flag("--ask-for-approval", &s.permission_mode, "When the agent must ask before it runs a command.");
    } else {
        flag("--effort", &s.effort, "How hard the model thinks before it answers.");
        flag("--permission-mode", &s.permission_mode, "What the agent may do without asking.");
    }
    for dir in &s.add_dirs {
        flag("--add-dir", &util::tilde(&util::expand(dir)), "One more folder the session may read and change.");
    }
    let first = prompt.unwrap_or(&s.prompt).trim();
    if !first.is_empty() {
        flag("first prompt", &super::model::clip(first, 200), "Sent as the first message when the session opens.");
    }

    let mut loads = Vec::new();
    if codex {
        loads.push(file_row("Your Codex settings", &home.join(".codex/config.toml"), "This Mac"));
        loads.push(file_row("Your instructions for every project", &home.join(".codex/AGENTS.md"), "This Mac"));
    } else {
        loads.push(file_row("Your Claude Code settings", &home.join(".claude/settings.json"), "This Mac"));
        loads.push(file_row("Your instructions for every project", &home.join(".claude/CLAUDE.md"), "This Mac"));
    }
    if let Some(dir) = &start {
        if codex {
            loads.push(file_row("The project's instructions", &dir.join("AGENTS.md"), "Project"));
        } else {
            loads.push(file_row("The project's instructions", &dir.join("CLAUDE.md"), "Project"));
            loads.push(file_row("The project's settings", &dir.join(".claude/settings.json"), "Project"));
            loads.push(file_row("Your settings for this project", &dir.join(".claude/settings.local.json"), "Project"));
            loads.push(file_row("The project's MCP servers", &dir.join(".mcp.json"), "Project"));
        }
    }

    let mut problems: Vec<String> = Vec::new();
    let mut notes: Vec<String> = Vec::new();
    if !util::has_tool(program(&s.runtime)) {
        problems.push(format!("{} is not installed, so this setup cannot start.", runtime_label(&s.runtime)));
    }
    match &start {
        None => notes.push("No folder is set, so it starts in the project of the context you launch it in.".into()),
        Some(dir) if !dir.is_dir() => problems.push(format!("{} is not a folder on this Mac.", util::tilde(dir))),
        _ => {}
    }
    for dir in &s.add_dirs {
        if !util::expand(dir).is_dir() {
            problems.push(format!("{dir} is not a folder on this Mac."));
        }
    }
    if s.permission_mode == "bypassPermissions" || (codex && s.permission_mode == "never") {
        problems.push("This permission mode lets the agent run commands without asking.".into());
    }
    let line = command_line(s, prompt);
    let settings_file = util::data_dir().join("settings.json");
    // Read once, so the terminal named and the source named for it cannot disagree.
    let terminal = util::terminal_app();
    let terminal_from = terminal_source(std::fs::read_to_string(&settings_file).ok().as_deref(), &settings_file, &terminal);
    json!({
        "runtime": runtime_label(&s.runtime),
        "command": match &start { Some(dir) => format!("cd {} && {line}", util::shell_quote(&dir.to_string_lossy())), None => line.clone() },
        "run": line,
        "cwd": start.as_ref().map(|d| util::tilde(d)),
        "terminal": terminal,
        "terminalFrom": terminal_from,
        "flags": flags,
        "loads": loads,
        "problems": problems,
        "notes": notes,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample() -> Setup {
        Setup { name: "Product build".into(), runtime: "claude".into(), model: "opus".into(), effort: "high".into(), permission_mode: "acceptEdits".into(), ..Default::default() }
    }

    #[test]
    fn builds_the_exact_command() {
        let mut s = sample();
        s.add_dirs = vec!["/tmp/a b".into(), "/tmp/c".into()];
        s.prompt = "-- it's a prompt\nwith two lines".into();
        assert_eq!(
            command_line(&s, None),
            "claude --model opus --effort high --permission-mode acceptEdits --add-dir '/tmp/a b' --add-dir /tmp/c -- '-- it'\\''s a prompt\nwith two lines'"
        );
        assert_eq!(command_line(&sample(), Some("fix it")), "claude --model opus --effort high --permission-mode acceptEdits -- 'fix it'");
        let codex = Setup { runtime: "codex".into(), model: "gpt-6-sol".into(), permission_mode: "on-request".into(), effort: "high".into(), ..Default::default() };
        assert_eq!(command_line(&codex, None), "codex --model gpt-6-sol --ask-for-approval on-request");
        assert_eq!(command_line(&Setup::default(), None), "claude");
    }

    #[test]
    fn refuses_bad_setups() {
        assert!(validate(Setup::default()).is_err(), "no name");
        let mut s = sample();
        s.model = "opus; rm -rf ~".into();
        assert!(validate(s).is_err(), "a model name cannot hold a command");
        let mut s = sample();
        s.permission_mode = "never".into();
        assert!(validate(s).is_err(), "a Codex mode on a Claude Code setup");
        let mut s = sample();
        s.add_dirs = vec!["/no/such/folder/anywhere".into()];
        assert!(validate(s).is_err());
        let mut s = sample();
        s.runtime = "bash".into();
        assert!(validate(s).is_err());
        assert_eq!(validate(sample()).unwrap().name, "Product build");
        // Blank and repeated extra folders are dropped, so each --add-dir is one folder once.
        let mut s = sample();
        s.add_dirs = vec!["/tmp".into(), "".into(), " /tmp ".into()];
        assert_eq!(validate(s).unwrap().add_dirs, vec!["/tmp".to_string()]);
    }

    #[test]
    fn save_previews_first_and_writes_only_when_confirmed() {
        let _lock = crate::util::test_lock();
        let dir = tempfile::tempdir().unwrap();
        let setup = serde_json::to_value(sample()).unwrap();
        let preview = save(dir.path(), &json!({ "setup": setup })).unwrap();
        assert_eq!(preview["preview"]["destructive"], false);
        assert!(preview["preview"]["command"].as_str().unwrap().contains("claude --model opus"));
        assert!(!store_file(dir.path()).exists(), "a preview writes nothing");

        let done = save(dir.path(), &json!({ "setup": setup, "confirm": true })).unwrap();
        if done.get("dryRun").is_some() {
            assert!(!store_file(dir.path()).exists(), "a dry run writes nothing");
            return;
        }
        assert_eq!(done["id"], "product-build");
        assert_eq!(new_id("New", &[]), "setup");
        let all = read_all(dir.path()).unwrap();
        assert_eq!(all.len(), 1);
        assert_eq!(all[0].model, "opus");
        assert!(!all[0].created.is_empty());

        // Saving again with the id replaces it and keeps when it was made.
        let mut edited = all[0].clone();
        edited.model = "sonnet".into();
        edited.created = String::new();
        save(dir.path(), &json!({ "setup": edited, "confirm": true })).unwrap();
        let all2 = read_all(dir.path()).unwrap();
        assert_eq!(all2.len(), 1);
        assert_eq!(all2[0].model, "sonnet");
        assert_eq!(all2[0].created, all[0].created);

        // Duplicate gets its own id; delete asks first because it is destructive.
        let copy = duplicate(dir.path(), &json!({ "id": "product-build", "confirm": true })).unwrap();
        assert_eq!(copy["id"], "product-build-copy");
        let ask = delete(dir.path(), &json!({ "id": "product-build" })).unwrap();
        assert_eq!(ask["preview"]["destructive"], true);
        assert_eq!(read_all(dir.path()).unwrap().len(), 2, "still there until confirmed");
        delete(dir.path(), &json!({ "id": "product-build", "confirm": true })).unwrap();
        let left = read_all(dir.path()).unwrap();
        assert_eq!(left.len(), 1);
        assert_eq!(left[0].name, "Product build copy");
        assert!(delete(dir.path(), &json!({ "id": "../etc", "confirm": true })).is_err());
    }

    #[test]
    fn launches_are_recorded_and_traced_to_their_session() {
        let dir = tempfile::tempdir().unwrap();
        assert!(read_launches(dir.path()).is_empty());
        record_launch(dir.path(), "careful-review", "claude", Path::new("/Users/me/projects/jobbing"));
        let all = read_launches(dir.path());
        assert_eq!(all.len(), 1);
        assert_eq!(all[0].setup, "careful-review");
        assert_eq!(all[0].session, None);
        assert!(!std::fs::read_to_string(launches_file(dir.path())).unwrap().contains("session"), "an unbound launch has no session key");

        let launch = |setup: &str, runtime: &str, cwd: &str, time: &str| Launch { setup: setup.into(), runtime: runtime.into(), cwd: cwd.into(), time: time.into(), session: None };
        let mut launches = vec![
            launch("a", "claude", "/p/shop/", "2026-12-23T16:28:00Z"),
            launch("b", "claude", "/p/shop", "2026-12-23T09:00:00Z"),
            launch("c", "codex", "/p/shop", "2026-12-23T16:29:00Z"),
        ];
        let s = |id: &'static str, program: &'static str, cwd: &'static str, started: &'static str| Started { id, program, cwd, started: Some(started) };
        let sessions = [
            s("first", "claude", "/p/shop", "2026-12-23T16:30:00Z"),
            s("second", "claude", "/p/shop", "2026-12-23T16:35:00Z"),
            s("blog", "claude", "/p/blog", "2026-12-23T16:30:00Z"),
            s("noon", "claude", "/p/shop", "2026-12-23T12:00:00Z"),
            Started { id: "timeless", program: "claude", cwd: "/p/shop", started: None },
        ];
        let (map, changed) = trace(&mut launches, &sessions);
        assert!(changed);
        assert_eq!(map.get("first").map(String::as_str), Some("a"), "the first session after the launch, in the same folder and runtime; a trailing slash does not matter");
        assert_eq!(map.get("second"), None, "a second session in the same folder a few minutes later is not the launch's");
        assert_eq!(map.get("blog"), None, "another folder");
        assert_eq!(map.get("noon"), None, "hours after the launch");
        assert_eq!(map.get("timeless"), None);
        assert_eq!(launches[0].session.as_deref(), Some("first"), "the launch is bound to its session");
        assert_eq!(launches[1].session, None);
        assert_eq!(launches[2].session, None, "no Codex session started");

        // Bound, the launch stays with its session even when an earlier one appears, and is not traced again.
        let early = [s("earlier", "claude", "/p/shop", "2026-12-23T16:29:30Z"), sessions[0].clone()];
        let (again, changed) = trace(&mut launches, &early);
        assert!(!changed);
        assert_eq!(again.get("first").map(String::as_str), Some("a"));
        assert_eq!(again.get("earlier"), None);
        // A bound launch whose session's transcript is gone matches nothing else.
        let (gone, _) = trace(&mut launches, &[sessions[1].clone()]);
        assert!(gone.is_empty());
        assert_eq!(trace(&mut [], &sessions).0.len(), 0);
    }

    #[test]
    fn a_launch_finds_its_session_through_a_symlinked_folder_and_is_written_back() {
        // Whether the binding is written depends on BOLT_DRY_RUN, which other tests set while holding this.
        let _lock = crate::util::test_lock();
        let dir = tempfile::tempdir().unwrap();
        let real = dir.path().join("real");
        std::fs::create_dir_all(&real).unwrap();
        let link = dir.path().join("link");
        std::os::unix::fs::symlink(&real, &link).unwrap();
        assert_eq!(folder_key(&link.to_string_lossy()), folder_key(&format!("{}/", real.to_string_lossy())));
        assert_eq!(folder_key("/no/such/folder/"), "/no/such/folder");
        assert_eq!(folder_key("/"), "/");

        let data = dir.path().join("data");
        std::fs::create_dir_all(&data).unwrap();
        record_launch(&data, "nightly", "claude", &link);
        let launched = read_launches(&data)[0].time.clone();
        let real_text = real.to_string_lossy().to_string();
        let sessions = [Started { id: "s1", program: "claude", cwd: &real_text, started: Some(&launched) }];

        // Under a dry run the answer is the same and the file is not touched.
        std::env::set_var("BOLT_DRY_RUN", "1");
        let before = std::fs::read_to_string(launches_file(&data)).unwrap();
        assert_eq!(traced(&data, &sessions).get("s1").map(String::as_str), Some("nightly"));
        assert_eq!(std::fs::read_to_string(launches_file(&data)).unwrap(), before, "a dry run writes nothing");
        std::env::remove_var("BOLT_DRY_RUN");

        let map = traced(&data, &sessions);
        assert_eq!(map.get("s1").map(String::as_str), Some("nightly"));
        let saved = read_launches(&data);
        assert_eq!(saved[0].session.as_deref(), Some("s1"), "the binding is kept in the file");
        assert!(std::fs::read_to_string(launches_file(&data)).unwrap().contains("\"session\":\"s1\""));
        // Read again: nothing changes and nothing else can take the launch.
        let other = [Started { id: "s2", program: "claude", cwd: &real_text, started: Some(&launched) }];
        assert!(traced(&data, &other).is_empty());
        assert_eq!(read_launches(&data)[0].session.as_deref(), Some("s1"));
        // Writing a new binding keeps every other launch as it is, bound or not.
        record_launch(&data, "second", "claude", &real);
        let second = read_launches(&data)[1].time.clone();
        record_launch(&data, "third", "codex", &real);
        let s3 = [Started { id: "s3", program: "claude", cwd: &real_text, started: Some(&second) }];
        assert_eq!(traced(&data, &s3).get("s3").map(String::as_str), Some("second"));
        let kept = read_launches(&data);
        assert_eq!(kept.iter().map(|l| l.setup.as_str()).collect::<Vec<_>>(), ["nightly", "second", "third"]);
        assert_eq!(kept[1].session.as_deref(), Some("s3"));
    }

    #[test]
    fn keeps_keys_it_does_not_know() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(store_file(dir.path()), r#"{"note":"mine","setups":[{"id":"a","name":"A","runtime":"claude","sandbox":true}]}"#).unwrap();
        let all = read_all(dir.path()).unwrap();
        assert_eq!(all[0].other["sandbox"], true);
        write_all(dir.path(), all).unwrap();
        let text = std::fs::read_to_string(store_file(dir.path())).unwrap();
        assert!(text.contains("\"note\": \"mine\"") && text.contains("\"sandbox\": true"));
    }

    #[test]
    fn finds_the_line_of_each_key_of_one_setup() {
        let a = Setup { id: "a".into(), name: "A".into(), runtime: "claude".into(), model: "opus".into(), ..Default::default() };
        let b = Setup { id: "b".into(), name: "B".into(), runtime: "claude".into(), model: "sonnet".into(), add_dirs: vec!["/x".into()], ..Default::default() };
        let text = serde_json::to_string_pretty(&Store { setups: vec![a, b], other: Map::new() }).unwrap();
        let lines: Vec<&str> = text.lines().collect();
        let got = field_lines(&text, "b");
        let model = got["model"].as_u64().unwrap() as usize;
        assert_eq!(lines[model - 1].trim(), "\"model\": \"sonnet\",");
        assert!(lines[got["id"].as_u64().unwrap() as usize - 1].contains("\"b\""));
        assert!(lines[got["addDirs"].as_u64().unwrap() as usize - 1].contains("addDirs"));
        assert!(got["model"].as_u64() > field_lines(&text, "a")["model"].as_u64(), "the second setup's lines, not the first's");
        assert!(field_lines(&text, "gone").is_empty());
    }

    #[test]
    fn names_where_the_terminal_was_chosen() {
        let file = Path::new("/tmp/MacBolt/settings.json");
        let text = "{\n  \"editorApp\": \"Zed\",\n  \"terminalApp\": \"iTerm\"\n}\n";
        assert_eq!(terminal_source(Some(text), file, "iTerm"), "/tmp/MacBolt/settings.json:3");
        // A chosen app that is not installed is passed over, so the setting is not the source.
        assert!(terminal_source(Some(text), file, "Ghostty").starts_with("MacBolt's default"));
        assert!(terminal_source(None, file, "Terminal").starts_with("MacBolt's default"));
    }

    #[test]
    fn describe_lists_flags_and_problems() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("CLAUDE.md"), "rules").unwrap();
        let mut s = sample();
        s.permission_mode = "bypassPermissions".into();
        let d = describe(&s, Some(dir.path()), Some("go"));
        assert!(d["command"].as_str().unwrap().starts_with("cd "));
        assert!(d["run"].as_str().unwrap().ends_with("-- go"));
        let loads = d["loads"].as_array().unwrap();
        assert!(loads.iter().any(|l| l["what"] == "The project's instructions" && l["exists"] == true));
        assert!(loads.iter().any(|l| l["what"] == "The project's MCP servers" && l["exists"] == false));
        assert!(d["problems"].as_array().unwrap().iter().any(|p| p.as_str().unwrap().contains("without asking")));
        let none = describe(&sample(), None, None);
        assert!(none["notes"].as_array().unwrap().iter().any(|p| p.as_str().unwrap().contains("No folder is set")));
    }
}
