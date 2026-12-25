//! Session setups: saved ways to start a session, kept in `data_dir()/setups.json`.

use crate::util::{self, Preview};
use anyhow::{anyhow, bail, Result};
use once_cell::sync::Lazy;
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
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
    s.add_dirs = s.add_dirs.iter().map(|d| d.trim().to_string()).filter(|d| !d.is_empty()).collect();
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
    json!({
        "runtime": runtime_label(&s.runtime),
        "command": match &start { Some(dir) => format!("cd {} && {line}", util::shell_quote(&dir.to_string_lossy())), None => line.clone() },
        "run": line,
        "cwd": start.as_ref().map(|d| util::tilde(d)),
        "terminal": util::terminal_app(),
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
