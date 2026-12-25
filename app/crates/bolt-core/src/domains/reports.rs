//! reports: every dated report on this Mac, in one list. The command library's Markdown reports in each
//! project's reports folder, the daily drift reports and ledger, runtime drift work items, the session
//! sandbox and session-save logs, docs reads, product context receipts, the control plane's generated
//! state and receipts, and the hand-written documents in the source tree's `local/` folder.
//!
//! Nothing here is made up: a kind whose writer is not deployed shows with zero files and says so.
//! Nothing here follows a link out of a project or out of the source tree, and `get`, `open` and
//! `reveal` read only a path `list` would show.
//!
//! # Commands and their JSON
//!
//! `reports.list {kinds?: [string], days?: number}` →
//! ```json
//! { "reports": [Row], "sources": [Source], "total": 7, "notes": [{ "source", "problem", "fix" }] }
//! ```
//! `total` is the number of report files found before the `kinds` and `days` filters; `reports` is after
//! them, newest first. Past 2000 files only the 2000 most recently changed are read, `total` still counts
//! them all and a note says so. A `Row`:
//! ```json
//! { "id": "/Users/me/projects/shop/docs/reports/2026-12-24-shop-list-all-branches.md",
//!   "kind": "Command report", "title": "2026-12-24 shop list-all-branches",
//!   "project": "/Users/me/projects/shop", "projectName": "shop",
//!   "when": "2026-12-24T00:00:00-08:00", "size": 338, "path": "~/projects/shop/docs/reports/2026-…md",
//!   "format": "markdown", "producer": "MacBolt command library", "to": "/reports/%2FUsers%2Fme%2F…" }
//! ```
//! `id` is the file's real path (links resolved) and is what `get`, `open` and `reveal` take. `kind` is
//! one of the plain names in `KINDS`; `format` is `markdown`, `json`, `jsonl` or `text`; `project` is the
//! known project the file belongs to, else null; `when` is the front matter date (`date-created` or
//! `date`, at local midnight) else the file's modification time, RFC 3339 with this Mac's offset.
//!
//! A `Source`, one per kind, always present:
//! ```json
//! { "kind": "Sandbox log", "where": "~/.local/state/source-save/sessions.jsonl", "pattern": null, "also": null,
//!   "producer": "hooks/session-sandbox-log-session-end.sh", "files": 0, "state": "not deployed",
//!   "note": "The hook that writes this (session-sandbox-log-session-end.sh) is declared in hooks/hooks.json but not registered in ~/.claude/settings.json.",
//!   "fix": "Deliver the hook with a configuration sync (Configuration → Hooks), then start a session." }
//! ```
//! `where` is one folder (or the one file a hook writes), `pattern` the one glob read there (null when
//! `where` is the file), `also` a second folder read for the kind (only Local document: the source tree's
//! `local/`). `state` is `ok` (files > 0), `not deployed` (no files; the hook that writes it is declared in
//! the source tree's `hooks/hooks.json` and not registered in `~/.claude/settings.json`) or `empty` (no
//! files for any other reason, which `note` names: a folder that is a link and was not read comes first).
//! `note` and `fix` are null when the state is `ok`.
//!
//! `reports.get {path}` →
//! ```json
//! { "id", "path", "kind", "format", "title", "project", "projectName", "when", "size",
//!   "text": "…up to 512 KB…", "truncated": false, "lines": 12, "frontMatter": { "title": "…" }, "rows": [ … ] }
//! ```
//! `frontMatter` holds the `key: value` lines between the leading `---` fences, every value a string.
//! `rows` is only present for `jsonl`: the last 500 lines, each parsed as JSON (a line that is not JSON
//! is kept as a string).
//!
//! `reports.open {path}` opens the file in the editor (previewed through `util::open_in_editor`).
//! `reports.reveal {path}` shows it in Finder (previewed; `open -R`). Both refuse a path `list` would not show.

use crate::domains::config;
use crate::util::{self, arg, arg_opt, guard, Preview};
use anyhow::{bail, Result};
use chrono::{DateTime, Local, NaiveDate, SecondsFormat, TimeZone};
use rayon::prelude::*;
use serde::Serialize;
use serde_json::{json, Map, Value};
use std::collections::{BTreeMap, HashSet};
use std::io::{Read, Seek, SeekFrom};
use std::path::{Component, Path, PathBuf};
use std::time::SystemTime;

pub fn dispatch(cmd: &str, args: &Value) -> Option<anyhow::Result<Value>> {
    if !cmd.starts_with("reports.") {
        return None;
    }
    match cmd {
        "reports.list" => Some(list(&Env::read(), args)),
        "reports.get" => Some(get(&Env::read(), args)),
        "reports.open" => Some(open(&Env::read(), args)),
        "reports.reveal" => Some(reveal(&Env::read(), args)),
        _ => None,
    }
}

/// The most files one answer lists. Past it, the most recently changed files are kept and a note says how many were found.
const CAP: usize = 2000;
/// How much of a file is read for its title and front matter.
const HEAD: u64 = 8 * 1024;
/// How much text `get` returns.
const TEXT_MAX: usize = 512 * 1024;
/// How far from the end of a JSONL file `get` reads for its rows.
const TAIL: u64 = 1024 * 1024;
const ROWS_MAX: usize = 500;
/// Beyond this, lines are counted no further.
const COUNT_MAX: u64 = 64 * 1024 * 1024;

const REFUSED: &str = "MacBolt only reads reports it lists: files in a project's reports folder, in the agent-runtime-config tree's report folders, or the hook logs under ~/.local/state.";

// MARK: - What is read

/// Where the list is read from: filled once per command, handed to every function, built by hand in tests.
struct Env {
    home: PathBuf,
    /// The agent-runtime-config tree, when found.
    source: Option<PathBuf>,
    /// Every known project, as `find_repos` spells them.
    repos: Vec<PathBuf>,
    /// The `reportsFolder` setting, relative to a project (`docs/reports`).
    folder: String,
}

impl Env {
    fn read() -> Env {
        Env { home: util::home(), source: config::source_root(), repos: util::find_repos(), folder: util::Report::today("").folder }
    }

    /// A folder setting made only of plain names: `..`, `/x` or `~` would leave the project.
    fn folder_is_plain(&self) -> bool {
        !self.folder.is_empty() && !self.folder.chars().any(char::is_control) && Path::new(&self.folder).components().all(|c| matches!(c, Component::Normal(_)))
    }

    fn is_known(&self, path: &Path) -> bool {
        self.repos.iter().any(|r| r == path)
    }

    /// Every folder that is read, with the one it must stay inside; a note for each folder that was not
    /// read because it is a link or leads out of its tree; and those refusals by area, for the source rows.
    fn roots(&self) -> (Vec<Root>, Vec<Value>, Vec<(Area, String)>) {
        let mut roots = Vec::new();
        let mut notes = Vec::new();
        let mut refused = Vec::new();
        if self.folder_is_plain() {
            for repo in &self.repos {
                match Root::inside(Area::ProjectReports, repo, &repo.join(&self.folder), 0, &["md"], Some(repo.clone())) {
                    Ok(Some(root)) => roots.push(root),
                    Ok(None) => {}
                    Err(problem) => {
                        notes.push(json!({ "source": util::tilde(repo), "problem": problem, "fix": format!("Make {} a real folder inside the project.", self.folder) }));
                        refused.push((Area::ProjectReports, problem));
                    }
                }
            }
        } else {
            notes.push(json!({ "source": "settings.json", "problem": format!("The reports folder setting ({}) is not a plain path inside a project, so no project's reports were read.", self.folder), "fix": "Set the reports folder in Settings to a plain path such as docs/reports." }));
        }
        if let Some(source) = &self.source {
            let project = self.is_known(source).then(|| source.clone());
            let under: [(Area, &str, usize, &'static [&'static str]); 5] = [
                (Area::DriftDaily, "local/drift/daily", 1, &["json", "jsonl", "md"]),
                (Area::RuntimeDrift, "local/maintenance/drift", 0, &["md"]),
                (Area::LocalDoc, "local", 0, &["md"]),
                (Area::ControlData, "workbench/control-plane/data", 1, &["json"]),
                (Area::ControlState, "workbench/control-plane/.state", 1, &["json", "jsonl", "log", "txt"]),
            ];
            for (area, rel, depth, exts) in under {
                match Root::inside(area, source, &source.join(rel), depth, exts, project.clone()) {
                    Ok(Some(root)) => roots.push(root),
                    Ok(None) => {}
                    Err(problem) => {
                        notes.push(json!({ "source": util::tilde(&source.join(rel)), "problem": problem, "fix": "Make it a real folder inside the agent-runtime-config tree." }));
                        refused.push((area, problem));
                    }
                }
            }
        }
        let state = self.home.join(".local/state");
        for (area, rel, exts) in [
            (Area::SourceSave, "source-save", &["jsonl", "log"] as &'static [&'static str]),
            (Area::DocsReads, "docs-reads", &["jsonl"]),
            (Area::ProductContext, "product-context", &["jsonl"]),
        ] {
            match Root::inside(area, &self.home, &state.join(rel), 0, exts, None) {
                Ok(Some(root)) => roots.push(root),
                Ok(None) => {}
                Err(problem) => {
                    notes.push(json!({ "source": util::tilde(&state.join(rel)), "problem": problem, "fix": "Make it a real folder under ~/.local/state." }));
                    refused.push((area, problem));
                }
            }
        }
        (roots, notes, refused)
    }
}

/// A group of files that share a kind and a writer.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Area {
    ProjectReports,
    DriftDaily,
    RuntimeDrift,
    LocalDoc,
    ControlData,
    ControlState,
    SourceSave,
    DocsReads,
    ProductContext,
}

impl Area {
    /// The kinds a folder of this area can hold.
    fn kinds(self) -> &'static [&'static str] {
        match self {
            Area::ProjectReports => &["Command report", "GitHub settings report", "Local document"],
            Area::DriftDaily => &["Daily drift report", "Drift ledger entry"],
            Area::RuntimeDrift => &["Runtime drift record"],
            Area::LocalDoc => &["Local document"],
            Area::ControlData => &["Control plane state"],
            Area::ControlState => &["Control plane receipt"],
            Area::SourceSave => &["Sandbox log", "Session-save log"],
            Area::DocsReads => &["Docs reads"],
            Area::ProductContext => &["Product context receipt"],
        }
    }
}

/// One folder that is read: its real path, how deep, which extensions, and the project its files belong to.
struct Root {
    area: Area,
    real: PathBuf,
    depth: usize,
    exts: &'static [&'static str],
    project: Option<PathBuf>,
}

impl Root {
    /// The root for `dir` when it is a real folder inside `parent`. `Ok(None)` when there is no such folder;
    /// `Err` with the problem when it is a link, or leads through one, to somewhere outside `parent`.
    fn inside(area: Area, parent: &Path, dir: &Path, depth: usize, exts: &'static [&'static str], project: Option<PathBuf>) -> std::result::Result<Option<Root>, String> {
        let Ok(meta) = dir.symlink_metadata() else { return Ok(None) };
        let shown = util::tilde(dir);
        if meta.file_type().is_symlink() {
            return Err(format!("{shown} is a link, so it was not read."));
        }
        if !meta.is_dir() {
            return Ok(None);
        }
        let (Ok(real), Ok(parent_real)) = (dir.canonicalize(), parent.canonicalize()) else { return Ok(None) };
        if !real.starts_with(&parent_real) {
            return Err(format!("{shown} leads outside {}, so it was not read.", util::tilde(parent)));
        }
        Ok(Some(Root { area, real, depth, exts, project }))
    }

    /// True when `real` (links resolved) is a file this root would list: inside it, no deeper than it
    /// reads, with an extension it reads.
    fn holds(&self, real: &Path) -> bool {
        let Ok(rel) = real.strip_prefix(&self.real) else { return false };
        let parts = rel.components().count();
        parts >= 1 && parts <= self.depth + 1 && has_ext(real, self.exts)
    }

    /// Every file under the root with its modification time: real paths, links passed by.
    fn files(&self) -> Vec<(PathBuf, SystemTime)> {
        let mut out = Vec::new();
        walk(&self.real, &self.real, self.depth, self.exts, &mut out);
        out
    }
}

fn has_ext(path: &Path, exts: &[&str]) -> bool {
    path.extension().and_then(|e| e.to_str()).is_some_and(|e| exts.contains(&e.to_ascii_lowercase().as_str()))
}

/// Reads a folder without following links: an entry's own type decides, and the path it resolves to must
/// still be under the root.
fn walk(root: &Path, dir: &Path, depth: usize, exts: &[&str], out: &mut Vec<(PathBuf, SystemTime)>) {
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    for entry in entries.flatten() {
        let Ok(kind) = entry.file_type() else { continue };
        if kind.is_symlink() {
            continue;
        }
        let path = entry.path();
        if kind.is_dir() {
            if depth > 0 {
                walk(root, &path, depth - 1, exts, out);
            }
        } else if kind.is_file() && has_ext(&path, exts) {
            if let Ok(real) = path.canonicalize() {
                if real.starts_with(root) {
                    let modified = entry.metadata().and_then(|m| m.modified()).unwrap_or(SystemTime::UNIX_EPOCH);
                    out.push((real, modified));
                }
            }
        }
    }
}

// MARK: - Kinds

/// A kind of report: its plain name, what writes it, and the hook script that writes it when one does.
struct Kind {
    name: &'static str,
    producer: &'static str,
    hook: Option<&'static str>,
}

const KINDS: &[Kind] = &[
    Kind { name: "Command report", producer: "MacBolt command library", hook: None },
    Kind { name: "Daily drift report", producer: "hooks/daily-drift-session-start.sh", hook: Some("daily-drift-session-start.sh") },
    Kind { name: "Drift ledger entry", producer: "hooks/daily-drift-session-start.sh", hook: Some("daily-drift-session-start.sh") },
    Kind { name: "Runtime drift record", producer: "hooks/runtime-drift-session-start.sh", hook: Some("runtime-drift-session-start.sh") },
    Kind { name: "Sandbox log", producer: "hooks/session-sandbox-log-session-end.sh", hook: Some("session-sandbox-log-session-end.sh") },
    Kind { name: "Session-save log", producer: "hooks/source-save-session-end.sh", hook: Some("source-save-session-end.sh") },
    Kind { name: "Docs reads", producer: "hooks/docs-read-post-tool-use.sh", hook: Some("docs-read-post-tool-use.sh") },
    Kind { name: "Product context receipt", producer: "hooks/product-context-session-start.sh", hook: Some("product-context-session-start.sh") },
    Kind { name: "Control plane state", producer: "Control plane generators", hook: None },
    Kind { name: "Control plane receipt", producer: "Product Workbench", hook: None },
    Kind { name: "GitHub settings report", producer: "scripts/github-settings.sh report", hook: None },
    Kind { name: "Local document", producer: "Written by hand", hook: None },
];

fn kind(name: &str) -> &'static Kind {
    KINDS.iter().find(|k| k.name == name).expect("every kind name used here is in KINDS")
}

/// The kind of a file in an area, from its name and front matter. `None` for a file the area does not list.
fn kind_of(area: Area, real: &Path, front: &Map<String, Value>) -> Option<&'static str> {
    let name = real.file_name().and_then(|n| n.to_str()).unwrap_or("");
    Some(match area {
        Area::ProjectReports if is_command_report(front) => {
            if front.get("title").and_then(Value::as_str).is_some_and(|t| t.contains("github-settings")) { "GitHub settings report" } else { "Command report" }
        }
        Area::ProjectReports | Area::LocalDoc => "Local document",
        Area::DriftDaily if name == "ledger.jsonl" => "Drift ledger entry",
        Area::DriftDaily => "Daily drift report",
        Area::RuntimeDrift => "Runtime drift record",
        Area::ControlData => "Control plane state",
        Area::ControlState => "Control plane receipt",
        Area::SourceSave if name == "sessions.jsonl" => "Sandbox log",
        Area::SourceSave if name == "session-end.log" => "Session-save log",
        Area::DocsReads if name == "reads.jsonl" => "Docs reads",
        Area::ProductContext if name == "receipts.jsonl" => "Product context receipt",
        Area::SourceSave | Area::DocsReads | Area::ProductContext => return None,
    })
}

/// True for the front matter `util::Report` writes: a dated title, the command's name as an alias, the project.
fn is_command_report(front: &Map<String, Value>) -> bool {
    // `get(..10)` is None when byte 10 is inside a character, so a title such as "Résumé — notes" is simply not dated.
    let dated = front.get("title").and_then(Value::as_str).is_some_and(|t| t.get(..10).is_some_and(|d| NaiveDate::parse_from_str(d, "%Y-%m-%d").is_ok()) && t.as_bytes().get(10) == Some(&b' '));
    dated && front.contains_key("aliases") && front.contains_key("project")
}

fn format_of(path: &Path) -> &'static str {
    match path.extension().and_then(|e| e.to_str()).map(|e| e.to_ascii_lowercase()).as_deref() {
        Some("md") => "markdown",
        Some("json") => "json",
        Some("jsonl") => "jsonl",
        _ => "text",
    }
}

// MARK: - Rows

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Row {
    id: String,
    kind: &'static str,
    title: String,
    project: Option<String>,
    project_name: Option<String>,
    when: String,
    size: u64,
    path: String,
    format: &'static str,
    producer: &'static str,
    to: String,
    #[serde(skip)]
    at: DateTime<Local>,
}

/// Reads the first bytes of a file as text.
fn read_head(path: &Path) -> String {
    let mut bytes = Vec::new();
    if let Ok(file) = std::fs::File::open(path) {
        let _ = file.take(HEAD).read_to_end(&mut bytes);
    }
    String::from_utf8_lossy(&bytes).to_string()
}

/// The `key: value` lines between the leading `---` fences, and the first `# ` heading after them.
/// Values lose their quotes; a list stays as written. No YAML library: these files are small and plain.
fn front_matter(text: &str) -> (Map<String, Value>, Option<String>) {
    let mut map = Map::new();
    let mut lines = text.lines().peekable();
    let mut fenced = lines.peek().is_some_and(|l| l.trim_end() == "---");
    if fenced {
        lines.next();
    }
    let mut heading = None;
    for line in lines {
        if fenced {
            if line.trim_end() == "---" {
                fenced = false;
                continue;
            }
            if line.starts_with(' ') || line.starts_with('\t') || line.starts_with('#') {
                continue;
            }
            if let Some((key, value)) = line.split_once(':') {
                let key = key.trim();
                if !key.is_empty() {
                    map.insert(key.to_string(), Value::String(unquote(value.trim())));
                }
            }
            continue;
        }
        if let Some(h) = line.strip_prefix("# ") {
            heading = Some(h.trim().to_string());
            break;
        }
    }
    (map, heading)
}

fn unquote(value: &str) -> String {
    let v = value.trim();
    if v.len() >= 2 && ((v.starts_with('"') && v.ends_with('"')) || (v.starts_with('\'') && v.ends_with('\''))) {
        v[1..v.len() - 1].to_string()
    } else {
        v.to_string()
    }
}

/// A front matter day as local midnight, so the page's `new Date(when)` lands on that day here.
fn day_at_midnight(text: &str) -> Option<DateTime<Local>> {
    let date = NaiveDate::parse_from_str(text.trim(), "%Y-%m-%d").ok()?;
    let naive = date.and_hms_opt(0, 0, 0)?;
    Local.from_local_datetime(&naive).single().or_else(|| Local.from_local_datetime(&naive).earliest())
}

/// The same encoding as the page's `encodeURIComponent`, so `to` paths match the routes.
fn enc(id: &str) -> String {
    let mut out = String::with_capacity(id.len() + 8);
    for b in id.bytes() {
        if b.is_ascii_alphanumeric() || b"-_.!~*'()".contains(&b) {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

/// The row for one real path under a root. `None` for a file the root does not list or that cannot be read.
fn row(root: &Root, real: &Path) -> Option<Row> {
    let meta = std::fs::metadata(real).ok()?;
    if !meta.is_file() {
        return None;
    }
    let format = format_of(real);
    let head = if format == "markdown" { read_head(real) } else { String::new() };
    let (front, heading) = front_matter(&head);
    let kind_name = kind_of(root.area, real, &front)?;
    let file_name = real.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
    let title = front.get("title").and_then(Value::as_str).map(str::trim).filter(|t| !t.is_empty()).map(String::from).or(heading).unwrap_or_else(|| file_name.clone());
    let at = ["date-created", "date"]
        .iter()
        .find_map(|k| front.get(*k).and_then(Value::as_str).and_then(day_at_midnight))
        .or_else(|| meta.modified().ok().map(DateTime::<Local>::from))
        .unwrap_or_else(Local::now);
    let id = real.to_string_lossy().to_string();
    Some(Row {
        to: format!("/reports/{}", enc(&id)),
        id,
        kind: kind_name,
        title,
        project: root.project.as_ref().map(|p| p.to_string_lossy().to_string()),
        project_name: root.project.as_ref().and_then(|p| p.file_name()).map(|n| n.to_string_lossy().to_string()),
        when: at.to_rfc3339_opts(SecondsFormat::Secs, false),
        size: meta.len(),
        path: util::tilde(real),
        format,
        producer: kind(kind_name).producer,
        at,
    })
}

// MARK: - Sources

/// Hook scripts by name: those the source tree declares in `hooks/hooks.json`, and those registered with
/// Claude Code in `~/.claude/settings.json`. Names only; the command lines never leave this function.
struct Hooks {
    declared: HashSet<String>,
    registered: HashSet<String>,
}

impl Hooks {
    fn read(env: &Env) -> Hooks {
        let declared = env.source.as_ref().and_then(|s| util::read_json::<Value>(&s.join("hooks/hooks.json")).ok()).map(|v| script_names(&v)).unwrap_or_default();
        let registered = util::read_json::<Value>(&env.home.join(".claude/settings.json")).ok().and_then(|v| v.get("hooks").cloned()).map(|v| script_names(&v)).unwrap_or_default();
        Hooks { declared, registered }
    }
}

/// The file names in every hook command of a `{event: [{hooks: [{command}]}]}` object.
fn script_names(hooks: &Value) -> HashSet<String> {
    let mut names = HashSet::new();
    let Some(events) = hooks.as_object() else { return names };
    for groups in events.values().filter_map(Value::as_array) {
        for hook in groups.iter().filter_map(|g| g.get("hooks")).filter_map(Value::as_array).flatten() {
            let Some(command) = hook.get("command").and_then(Value::as_str) else { continue };
            for word in command.split_whitespace() {
                if let Some(name) = Path::new(word.trim_matches('"').trim_matches('\'')).file_name().and_then(|n| n.to_str()) {
                    names.insert(name.to_string());
                }
            }
        }
    }
    names
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Source {
    kind: &'static str,
    /// The one folder the files are in (or the file itself for a hook log).
    #[serde(rename = "where")]
    location: String,
    /// What is read there, one glob; null when `where` is the file itself.
    pattern: Option<&'static str>,
    /// A second folder that is also read for this kind, when there is one.
    also: Option<String>,
    producer: &'static str,
    files: usize,
    state: &'static str,
    note: Option<String>,
    fix: Option<String>,
}

/// One row per kind, whether or not anything was found, with the honest state of its writer. A folder that
/// was refused (a link, or leading out of its tree) is the reason given when its kind has no files.
fn sources(env: &Env, counts: &BTreeMap<&'static str, usize>, hooks: &Hooks, refused: &[(Area, String)]) -> Vec<Source> {
    let source = env.source.as_ref().map(|s| util::tilde(s));
    let in_source = |rel: &str| source.as_ref().map(|s| format!("{s}/{rel}")).unwrap_or_else(|| format!("<agent-runtime-config>/{rel}"));
    let state_dir = util::tilde(&env.home.join(".local/state"));
    let no_source = (Some("The agent-runtime-config tree was not found on this Mac.".to_string()), Some("Set the Agent configuration folder in Settings.".to_string()));
    KINDS
        .iter()
        .map(|k| {
            let files = counts.get(k.name).copied().unwrap_or(0);
            let mut also = None;
            let (location, pattern) = match k.name {
                "Command report" | "GitHub settings report" => (format!("<project>/{}", env.folder), Some("*.md")),
                "Daily drift report" => (in_source("local/drift/daily"), Some("<cycle>/*.{json,jsonl,md}")),
                "Drift ledger entry" => (in_source("local/drift/daily/ledger.jsonl"), None),
                "Runtime drift record" => (in_source("local/maintenance/drift"), Some("*.md")),
                "Sandbox log" => (format!("{state_dir}/source-save/sessions.jsonl"), None),
                "Session-save log" => (format!("{state_dir}/source-save/session-end.log"), None),
                "Docs reads" => (format!("{state_dir}/docs-reads/reads.jsonl"), None),
                "Product context receipt" => (format!("{state_dir}/product-context/receipts.jsonl"), None),
                "Control plane state" => (in_source("workbench/control-plane/data"), Some("**/*.json")),
                "Control plane receipt" => (in_source("workbench/control-plane/.state"), Some("**/*.{json,jsonl,log,txt}")),
                _ => {
                    also = Some(in_source("local"));
                    (format!("<project>/{}", env.folder), Some("*.md"))
                }
            };
            let refusal = refused.iter().find(|(area, _)| area.kinds().contains(&k.name)).map(|(_, problem)| problem.clone());
            let (state, note, fix): (&'static str, Option<String>, Option<String>) = if files > 0 {
                ("ok", None, None)
            } else if let Some(problem) = refusal {
                ("empty", Some(problem), Some("Make it a real folder, then look again.".into()))
            } else if let Some(script) = k.hook {
                if hooks.registered.contains(script) {
                    ("empty", Some(format!("{script} is registered in ~/.claude/settings.json; nothing has been written yet.")), Some("Start a session in a managed project; the file appears when it ends.".into()))
                } else if hooks.declared.contains(script) {
                    ("not deployed", Some(format!("The hook that writes this ({script}) is declared in hooks/hooks.json but not registered in ~/.claude/settings.json.")), Some("Deliver the hook with a configuration sync (Configuration → Hooks), then start a session.".into()))
                } else if env.source.is_none() {
                    ("empty", no_source.0.clone(), no_source.1.clone())
                } else {
                    ("empty", Some(format!("{script} is neither declared in hooks/hooks.json nor registered in ~/.claude/settings.json.")), Some("Add the hook to hooks/hooks.json in the agent-runtime-config tree and deliver it.".into()))
                }
            } else {
                match k.name {
                    "Command report" => ("empty", Some("No command has been run with its report switch on.".into()), Some("Run a command marked as a report from the command library, inside a project.".into())),
                    "GitHub settings report" => ("empty", Some("Nothing is written until scripts/github-settings.sh report runs as a command marked as a report.".into()), Some("Add scripts/github-settings.sh report to the command library marked as a report and run it in the agent-runtime-config project.".into())),
                    "Control plane state" | "Control plane receipt" if env.source.is_none() => ("empty", no_source.0.clone(), no_source.1.clone()),
                    "Control plane state" => ("empty", Some("No generated state under workbench/control-plane/data.".into()), Some("Run the control plane generators in the agent-runtime-config checkout.".into())),
                    "Control plane receipt" => ("empty", Some("No receipt or launch log under workbench/control-plane/.state.".into()), Some("Create or launch a project from the Product Workbench; its receipt appears here.".into())),
                    _ => ("empty", Some("No hand-written document in a reports folder or in the source tree's local folder.".into()), None),
                }
            };
            Source { kind: k.name, location, pattern, also, producer: k.producer, files, state, note, fix }
        })
        .collect()
}

// MARK: - Commands

/// `reports.list {kinds?, days?}`: every report file, newest first, with one source row per kind.
fn list(env: &Env, args: &Value) -> Result<Value> {
    let kinds: Option<Vec<String>> = arg_opt(args, "kinds");
    let days: Option<i64> = arg_opt::<i64>(args, "days").filter(|d| *d > 0);
    let (roots, mut notes, refused) = env.roots();
    let mut found: Vec<(usize, PathBuf, SystemTime)> = roots.par_iter().enumerate().flat_map_iter(|(i, root)| root.files().into_iter().map(move |(p, t)| (i, p, t))).collect();
    // The same real path reached from two roots (the source tree is also a project) counts once.
    found.sort_by(|a, b| a.1.cmp(&b.1));
    found.dedup_by(|a, b| a.1 == b.1);
    // Past the cap, only the most recently changed files are read; the note says how many there were.
    let overflow = found.len().saturating_sub(CAP);
    if overflow > 0 {
        found.sort_by(|a, b| b.2.cmp(&a.2).then_with(|| a.1.cmp(&b.1)));
        found.truncate(CAP);
        notes.push(json!({ "source": "reports", "problem": format!("{} report files were found; only the {CAP} most recently changed are listed.", found.len() + overflow), "fix": "Narrow the list with the days or kinds filter, or move old reports out of the reports folders." }));
    }
    let mut rows: Vec<Row> = found.par_iter().filter_map(|(i, real, _)| row(&roots[*i], real)).collect();
    rows.sort_by(|a, b| b.at.cmp(&a.at).then_with(|| a.id.cmp(&b.id)));
    let mut counts: BTreeMap<&'static str, usize> = BTreeMap::new();
    for r in &rows {
        *counts.entry(r.kind).or_insert(0) += 1;
    }
    let total = rows.len() + overflow;
    let hooks = Hooks::read(env);
    let sources = sources(env, &counts, &hooks, &refused);
    let cutoff = days.map(|d| Local::now() - chrono::Duration::days(d));
    let reports: Vec<&Row> = rows
        .iter()
        .filter(|r| kinds.as_ref().is_none_or(|ks| ks.iter().any(|k| k == r.kind)))
        .filter(|r| cutoff.is_none_or(|c| r.at >= c))
        .collect();
    Ok(json!({ "reports": reports, "sources": sources, "total": total, "notes": notes }))
}

/// Resolves a path from the page and refuses anything `list` would not show. Returns the root it is under
/// and its row.
fn checked(env: &Env, raw: &str) -> Result<(Root, Row)> {
    if raw.is_empty() || raw.chars().any(char::is_control) {
        bail!("That is not a path MacBolt can read.");
    }
    let path = util::expand(raw);
    if !path.is_absolute() {
        bail!("MacBolt needs the full path of a report, not {raw}.");
    }
    let Ok(real) = path.canonicalize() else { bail!("{REFUSED}") };
    let (roots, _, _) = env.roots();
    let Some(root) = roots.into_iter().find(|r| r.holds(&real)) else { bail!("{REFUSED}") };
    let Some(row) = row(&root, &real) else { bail!("{REFUSED}") };
    Ok((root, row))
}

/// Up to `TEXT_MAX` bytes of a file as text, cut between characters, and whether more was left.
fn read_text(path: &Path) -> Result<(String, bool)> {
    let mut bytes = Vec::new();
    std::fs::File::open(path)?.take(TEXT_MAX as u64 + 1).read_to_end(&mut bytes)?;
    let truncated = bytes.len() > TEXT_MAX;
    if truncated {
        // Step back over UTF-8 continuation bytes (10xxxxxx) so the cut does not split a character; at most 3.
        let mut end = TEXT_MAX;
        while end > TEXT_MAX - 4 && bytes[end] & 0b1100_0000 == 0b1000_0000 {
            end -= 1;
        }
        bytes.truncate(end);
    }
    Ok((String::from_utf8_lossy(&bytes).to_string(), truncated))
}

/// Lines in a file, counted through the first `COUNT_MAX` bytes.
fn count_lines(path: &Path) -> Result<usize> {
    let mut file = std::fs::File::open(path)?.take(COUNT_MAX);
    let mut buf = [0u8; 64 * 1024];
    let (mut lines, mut last, mut any) = (0usize, 0u8, false);
    loop {
        let n = file.read(&mut buf)?;
        if n == 0 {
            break;
        }
        any = true;
        lines += buf[..n].iter().filter(|b| **b == b'\n').count();
        last = buf[n - 1];
    }
    Ok(lines + usize::from(any && last != b'\n'))
}

/// The last `ROWS_MAX` lines of a JSONL file, each parsed; a line that is not JSON stays a string.
fn tail_rows(path: &Path) -> Result<Vec<Value>> {
    let mut file = std::fs::File::open(path)?;
    let len = file.metadata()?.len();
    let start = len.saturating_sub(TAIL);
    file.seek(SeekFrom::Start(start))?;
    let mut bytes = Vec::new();
    file.read_to_end(&mut bytes)?;
    let text = String::from_utf8_lossy(&bytes);
    let mut lines: Vec<&str> = text.lines().filter(|l| !l.trim().is_empty()).collect();
    if start > 0 && !lines.is_empty() {
        // The first line may have been cut.
        lines.remove(0);
    }
    let skip = lines.len().saturating_sub(ROWS_MAX);
    Ok(lines.into_iter().skip(skip).map(|l| serde_json::from_str::<Value>(l).unwrap_or_else(|_| Value::String(l.to_string()))).collect())
}

/// `reports.get {path}`: the report's text and what was read from it.
fn get(env: &Env, args: &Value) -> Result<Value> {
    let (_, row) = checked(env, &arg::<String>(args, "path")?)?;
    let real = PathBuf::from(&row.id);
    let (text, truncated) = read_text(&real)?;
    let lines = count_lines(&real)?;
    let (front, _) = if row.format == "markdown" { front_matter(&text) } else { (Map::new(), None) };
    let mut out = json!({
        "id": row.id,
        "path": row.path,
        "kind": row.kind,
        "format": row.format,
        "title": row.title,
        "project": row.project,
        "projectName": row.project_name,
        "when": row.when,
        "size": row.size,
        "producer": row.producer,
        "text": text,
        "truncated": truncated,
        "lines": lines,
        "frontMatter": front,
    });
    if row.format == "jsonl" {
        out["rows"] = json!(tail_rows(&real)?);
    }
    Ok(out)
}

/// `reports.open {path}`: opens the report in the editor. Previewed.
fn open(env: &Env, args: &Value) -> Result<Value> {
    let (_, row) = checked(env, &arg::<String>(args, "path")?)?;
    util::open_in_editor(args, Path::new(&row.id), None)
}

/// `reports.reveal {path}`: shows the report in Finder. Previewed.
fn reveal(env: &Env, args: &Value) -> Result<Value> {
    let (_, row) = checked(env, &arg::<String>(args, "path")?)?;
    let preview = Preview {
        effect: format!("Shows {} in Finder.", row.path),
        command: util::shell_line("open", &["-R", &row.id]),
        cwd: None,
        destructive: false,
    };
    if let Some(v) = guard(args, &preview) {
        return Ok(v);
    }
    let out = util::run("/usr/bin/open", &["-R", &row.id], None, 15)?;
    Ok(util::done(&format!("Showed {} in Finder", row.path), Some(&out)))
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Vars(Vec<(&'static str, Option<String>)>);
    impl Vars {
        fn set(pairs: &[(&'static str, &str)]) -> Vars {
            Vars(pairs.iter().map(|(k, v)| {
                let old = std::env::var(k).ok();
                std::env::set_var(k, v);
                (*k, old)
            }).collect())
        }
    }
    impl Drop for Vars {
        fn drop(&mut self) {
            for (k, old) in &self.0 {
                match old {
                    Some(v) => std::env::set_var(k, v),
                    None => std::env::remove_var(k),
                }
            }
        }
    }

    const COMMAND_REPORT: &str = "---\ntitle: 2026-12-03 alpha list-all-branches\naliases: [\"List all branches\"]\ndate-created: 2026-12-03\nproject: alpha\n---\n\n# List all branches\n\nProject alpha, branch main, 2026-12-03 11:08.\n\n```sh\ngit branch -a\n```\n\n```text\n* main\n```\n";

    fn write(path: &Path, text: &str) {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, text).unwrap();
    }

    /// A home folder with two projects, a source tree and the hook logs, as this Mac would have them.
    fn fixture() -> (tempfile::TempDir, Env) {
        let tmp = tempfile::tempdir().unwrap();
        let home = tmp.path().join("home");
        let alpha = home.join("projects/alpha");
        let beta = home.join("projects/beta");
        let source = home.join("agent-runtime-config");
        for p in [&alpha, &beta, &source] {
            std::fs::create_dir_all(p.join(".git")).unwrap();
        }
        write(&alpha.join("docs/reports/2026-12-03-alpha-list-all-branches.md"), COMMAND_REPORT);
        write(&alpha.join("docs/reports/sweep-2026-12-07.md"), "# sweep-2026-12-07\n\nNotes.\n");
        write(&alpha.join("docs/reports/plain.md"), "no heading, no front matter\n");
        write(&alpha.join("docs/reports/board.html"), "<html></html>");
        write(&alpha.join("docs/reports/deeper/inner.md"), "# too deep\n");
        // Beta's reports folder is a link to a folder outside the project.
        let outside = tmp.path().join("outside");
        write(&outside.join("secret.md"), "# not yours\n");
        std::fs::create_dir_all(beta.join("docs")).unwrap();
        std::os::unix::fs::symlink(&outside, beta.join("docs/reports")).unwrap();
        // The source tree: hooks declared, a hand-written document, control plane state, no drift yet.
        write(&source.join("hooks/hooks.json"), r#"{
            "SessionStart": [{ "hooks": [{ "type": "command", "command": "$HOME/.claude/hooks/daily-drift-session-start.sh", "timeout": 10 }] },
                             { "hooks": [{ "type": "command", "command": "$HOME/.claude/hooks/runtime-drift-session-start.sh" }] },
                             { "hooks": [{ "type": "command", "command": "$HOME/.claude/hooks/product-context-session-start.sh" }] }],
            "SessionEnd": [{ "hooks": [{ "type": "command", "command": "$HOME/.claude/hooks/session-sandbox-log-session-end.sh" }] },
                           { "hooks": [{ "type": "command", "command": "$HOME/.claude/hooks/source-save-session-end.sh" }] }],
            "PostToolUse": [{ "matcher": "Read", "hooks": [{ "type": "command", "command": "$HOME/.claude/hooks/docs-read-post-tool-use.sh" }] }]
        }"#);
        write(&source.join("local/handoff.md"), "---\ntitle: handoff\ndate-created: 2026-12-01\n---\n\n# handoff\n");
        write(&source.join("workbench/control-plane/data/drift-state.json"), r#"{ "schema": 1, "tier": "warn" }"#);
        write(&source.join("workbench/control-plane/data/cost-attribution/usage-event.schema.json"), "{}");
        write(&source.join("workbench/control-plane/.state/project-creation/abc.json"), "{}");
        write(&source.join("workbench/control-plane/.state/native-feedback/.workspace-lease.sqlite"), "SQLite");
        // Claude Code has two of the hooks registered; one has written, one has not.
        write(&home.join(".claude/settings.json"), r#"{ "model": "x", "hooks": {
            "PostToolUse": [{ "matcher": "Read|Grep", "hooks": [{ "type": "command", "command": "\"/opt/homebrew/bin/node\" \"/Users/me/.claude/agent-flow/hook.js\"" }, { "type": "command", "command": "/Users/me/.claude/hooks/docs-read-post-tool-use.sh" }] }],
            "SessionStart": [{ "hooks": [{ "type": "command", "command": "/Users/me/.claude/hooks/product-context-session-start.sh" }] }]
        } }"#);
        write(&home.join(".local/state/docs-reads/reads.jsonl"), "{\"time\":\"2026-12-04T12:00:00Z\",\"file\":\"a.md\"}\nnot json\n{\"time\":\"2026-12-04T12:01:00Z\",\"file\":\"b.md\"}\n");
        write(&home.join(".local/state/docs-reads/codex-cursor.json"), "{}");
        let env = Env { home: home.clone(), source: Some(source.clone()), repos: vec![alpha, beta, source], folder: "docs/reports".into() };
        (tmp, env)
    }

    fn rows_of<'a>(v: &'a Value, kind: &str) -> Vec<&'a Value> {
        v["reports"].as_array().unwrap().iter().filter(|r| r["kind"] == kind).collect()
    }

    fn source_of<'a>(v: &'a Value, kind: &str) -> &'a Value {
        v["sources"].as_array().unwrap().iter().find(|s| s["kind"] == kind).unwrap()
    }

    #[test]
    fn lists_every_kind_with_its_honest_state() {
        let (_tmp, env) = fixture();
        let v = list(&env, &json!({})).unwrap();
        let kinds: Vec<&str> = v["sources"].as_array().unwrap().iter().map(|s| s["kind"].as_str().unwrap()).collect();
        assert_eq!(kinds.len(), KINDS.len(), "one source row per kind, always");

        // Alpha: the command report and two documents; the html and the deeper file are not reports.
        let command = rows_of(&v, "Command report");
        assert_eq!(command.len(), 1);
        let r = command[0];
        assert_eq!(r["title"], "2026-12-03 alpha list-all-branches");
        assert_eq!(r["projectName"], "alpha");
        assert_eq!(r["format"], "markdown");
        assert_eq!(r["producer"], "MacBolt command library");
        assert!(r["when"].as_str().unwrap().starts_with("2026-12-03T00:00:00"), "front matter day at local midnight: {}", r["when"]);
        assert!(r["path"].as_str().unwrap().ends_with("docs/reports/2026-12-03-alpha-list-all-branches.md"));
        assert_eq!(r["to"], format!("/reports/{}", enc(r["id"].as_str().unwrap())));
        let docs = rows_of(&v, "Local document");
        let titles: Vec<&str> = docs.iter().map(|d| d["title"].as_str().unwrap()).collect();
        assert!(titles.contains(&"sweep-2026-12-07") && titles.contains(&"plain.md") && titles.contains(&"handoff"), "{titles:?}");
        assert_eq!(docs.len(), 3);
        assert!(!v["reports"].as_array().unwrap().iter().any(|r| r["id"].as_str().unwrap().contains("inner.md") || r["id"].as_str().unwrap().ends_with(".html")));
        assert_eq!(source_of(&v, "Command report")["state"], "ok");

        // Beta's linked folder was refused and said so; nothing from outside is listed.
        assert!(!v["reports"].as_array().unwrap().iter().any(|r| r["id"].as_str().unwrap().contains("secret.md")));
        let notes = v["notes"].as_array().unwrap();
        assert!(notes.iter().any(|n| n["problem"].as_str().unwrap().contains("docs/reports is a link")), "{notes:?}");

        // The source tree is a known project, so its rows carry it.
        let state = rows_of(&v, "Control plane state");
        assert_eq!(state.len(), 2, "data/*.json and data/cost-attribution/*.json");
        assert_eq!(state[0]["projectName"], "agent-runtime-config");
        assert_eq!(rows_of(&v, "Control plane receipt").len(), 1, "the sqlite file is not a report");

        // Zero-file kinds: declared but not registered is "not deployed"; registered with nothing written is "empty".
        let sandbox = source_of(&v, "Sandbox log");
        assert_eq!(sandbox["state"], "not deployed");
        assert!(sandbox["note"].as_str().unwrap().contains("session-sandbox-log-session-end.sh") && sandbox["note"].as_str().unwrap().contains("not registered"), "{sandbox}");
        assert!(sandbox["files"] == 0 && sandbox["fix"].as_str().is_some());
        assert_eq!(source_of(&v, "Daily drift report")["state"], "not deployed");
        assert_eq!(source_of(&v, "Drift ledger entry")["state"], "not deployed");
        assert_eq!(source_of(&v, "Runtime drift record")["state"], "not deployed");
        assert_eq!(source_of(&v, "Session-save log")["state"], "not deployed");
        let receipts = source_of(&v, "Product context receipt");
        assert_eq!(receipts["state"], "empty");
        assert!(receipts["note"].as_str().unwrap().contains("registered"), "{receipts}");
        let reads = source_of(&v, "Docs reads");
        assert_eq!((reads["state"].as_str(), reads["files"].as_u64()), (Some("ok"), Some(1)));
        assert!(reads["note"].is_null() && reads["fix"].is_null());
        assert_eq!(source_of(&v, "GitHub settings report")["state"], "empty");
        assert!(source_of(&v, "Sandbox log")["where"].as_str().unwrap().ends_with("/.local/state/source-save/sessions.jsonl"));

        // Newest first, and the filters.
        let whens: Vec<&str> = v["reports"].as_array().unwrap().iter().map(|r| r["when"].as_str().unwrap()).collect();
        let mut sorted = whens.clone();
        sorted.sort_by(|a, b| b.cmp(a));
        assert_eq!(whens, sorted);
        assert_eq!(v["total"], v["reports"].as_array().unwrap().len());
        let only = list(&env, &json!({ "kinds": ["Command report", "Docs reads"] })).unwrap();
        assert_eq!(only["reports"].as_array().unwrap().len(), 2);
        assert_eq!(only["total"], v["total"], "total counts rows before the filter");
        let recent = list(&env, &json!({ "days": 1 })).unwrap();
        assert!(recent["reports"].as_array().unwrap().iter().all(|r| !r["when"].as_str().unwrap().starts_with("2026-12-0")), "the dated files are older than a day");
    }

    #[test]
    fn without_a_source_tree_or_a_plain_folder_setting_the_list_still_answers() {
        let (_tmp, mut env) = fixture();
        env.source = None;
        let v = list(&env, &json!({})).unwrap();
        assert_eq!(v["sources"].as_array().unwrap().len(), KINDS.len());
        let drift = source_of(&v, "Daily drift report");
        assert_eq!(drift["state"], "empty");
        assert!(drift["note"].as_str().unwrap().contains("not found"), "{drift}");
        assert!(rows_of(&v, "Control plane state").is_empty());
        assert_eq!(rows_of(&v, "Command report").len(), 1, "projects are still read");

        env.folder = "../elsewhere".into();
        let v = list(&env, &json!({})).unwrap();
        assert!(rows_of(&v, "Command report").is_empty());
        assert!(v["notes"][0]["problem"].as_str().unwrap().contains("not a plain path"), "{}", v["notes"]);
    }

    #[test]
    fn get_reads_only_what_is_listed() {
        let (tmp, env) = fixture();
        let home = tmp.path().join("home");
        let report = home.join("projects/alpha/docs/reports/2026-12-03-alpha-list-all-branches.md");
        let v = get(&env, &json!({ "path": report.to_string_lossy() })).unwrap();
        assert_eq!(v["kind"], "Command report");
        assert_eq!(v["frontMatter"]["aliases"], "[\"List all branches\"]");
        assert_eq!(v["frontMatter"]["project"], "alpha");
        assert_eq!(v["text"], COMMAND_REPORT);
        assert_eq!(v["truncated"], false);
        assert_eq!(v["lines"], COMMAND_REPORT.lines().count());
        assert!(v.get("rows").is_none());
        // Through `..` and `~` the same file is still the same file.
        let dotted = home.join("projects/alpha/docs/../docs/reports/2026-12-03-alpha-list-all-branches.md");
        assert_eq!(get(&env, &json!({ "path": dotted.to_string_lossy() })).unwrap()["id"], v["id"]);

        let reads = home.join(".local/state/docs-reads/reads.jsonl");
        let v = get(&env, &json!({ "path": reads.to_string_lossy() })).unwrap();
        assert_eq!(v["kind"], "Docs reads");
        let rows = v["rows"].as_array().unwrap();
        assert_eq!(rows.len(), 3);
        assert_eq!(rows[0]["file"], "a.md");
        assert_eq!(rows[1], "not json");
        assert_eq!(v["frontMatter"], json!({}));
        assert_eq!(v["lines"], 3);

        // Refused: a file outside, a linked folder, a file type that is not a report, a sibling that is not
        // one of the hook logs, a relative path, and a path that is not there.
        let refused = [
            home.join("../outside/secret.md"),
            home.join("projects/beta/docs/reports/secret.md"),
            home.join("projects/alpha/docs/reports/board.html"),
            home.join("projects/alpha/docs/reports/deeper/inner.md"),
            home.join(".claude/settings.json"),
            home.join(".local/state/docs-reads/codex-cursor.json"),
            home.join("projects/alpha/docs/reports/missing.md"),
            PathBuf::from("/etc/passwd"),
        ];
        for p in refused {
            let err = get(&env, &json!({ "path": p.to_string_lossy() })).unwrap_err().to_string();
            assert_eq!(err, REFUSED, "{}", p.display());
        }
        assert!(get(&env, &json!({ "path": "docs/reports/x.md" })).unwrap_err().to_string().contains("full path"));
        assert!(get(&env, &json!({ "path": "" })).is_err());
        // A link planted inside the reports folder is passed by in the list and refused by get.
        std::os::unix::fs::symlink(home.join(".claude/settings.json"), home.join("projects/alpha/docs/reports/link.md")).unwrap();
        assert!(!list(&env, &json!({})).unwrap()["reports"].as_array().unwrap().iter().any(|r| r["id"].as_str().unwrap().ends_with("link.md")));
        assert_eq!(get(&env, &json!({ "path": home.join("projects/alpha/docs/reports/link.md").to_string_lossy() })).unwrap_err().to_string(), REFUSED);
    }

    #[test]
    fn long_files_are_cut_and_jsonl_tails_are_bounded() {
        let (tmp, env) = fixture();
        let home = tmp.path().join("home");
        let big = home.join("projects/alpha/docs/reports/big.md");
        let line = "é".repeat(100) + "\n";
        write(&big, &line.repeat(6000));
        let v = get(&env, &json!({ "path": big.to_string_lossy() })).unwrap();
        assert_eq!(v["truncated"], true);
        let text = v["text"].as_str().unwrap();
        assert!(text.len() <= TEXT_MAX && text.len() >= TEXT_MAX - 4, "cut between characters, not at the last ASCII one: {}", text.len());
        assert!(!text.contains('\u{FFFD}'));
        assert_eq!(v["lines"], 6000);
        // A file with no single-byte character at all is cut the same way.
        let cjk = home.join("projects/alpha/docs/reports/cjk.md");
        write(&cjk, &format!("# 大\n{}", "日".repeat(200_000)));
        let v = get(&env, &json!({ "path": cjk.to_string_lossy() })).unwrap();
        let text = v["text"].as_str().unwrap();
        assert!(v["truncated"] == true && text.len() >= TEXT_MAX - 4 && text.chars().count() > 170_000, "{}", text.len());
        let log = home.join(".local/state/source-save/sessions.jsonl");
        let mut text = String::new();
        for i in 0..700 {
            text.push_str(&format!("{{\"at\":\"2026-12-24T00:00:{:02}Z\",\"n\":{i}}}\n", i % 60));
        }
        write(&log, &text);
        let v = get(&env, &json!({ "path": log.to_string_lossy() })).unwrap();
        assert_eq!(v["kind"], "Sandbox log");
        let rows = v["rows"].as_array().unwrap();
        assert_eq!(rows.len(), ROWS_MAX);
        assert_eq!(rows[ROWS_MAX - 1]["n"], 699);
        assert_eq!(v["lines"], 700);
        let l = list(&env, &json!({})).unwrap();
        assert_eq!(source_of(&l, "Sandbox log")["state"], "ok");
    }

    #[test]
    fn open_and_reveal_preview_first_and_refuse_the_rest() {
        let _lock = util::test_lock();
        let (tmp, env) = fixture();
        let data = tmp.path().join("data");
        let _vars = Vars::set(&[("BOLT_DATA_DIR", data.to_str().unwrap()), ("BOLT_DRY_RUN", "1")]);
        let home = tmp.path().join("home");
        let report = home.join("projects/alpha/docs/reports/2026-12-03-alpha-list-all-branches.md");
        let path = report.to_string_lossy().to_string();
        let v = open(&env, &json!({ "path": path })).unwrap();
        assert!(v["preview"]["effect"].as_str().unwrap().starts_with("Opens "), "{v}");
        assert_eq!(v["preview"]["destructive"], false);
        assert_eq!(open(&env, &json!({ "path": path, "confirm": true })).unwrap()["dryRun"], true);
        let v = reveal(&env, &json!({ "path": path })).unwrap();
        assert!(v["preview"]["command"].as_str().unwrap().starts_with("open -R "), "{v}");
        assert_eq!(v["preview"]["destructive"], false);
        assert_eq!(reveal(&env, &json!({ "path": path, "confirm": true })).unwrap()["dryRun"], true);
        let outside = tmp.path().join("outside/secret.md").to_string_lossy().to_string();
        assert_eq!(open(&env, &json!({ "path": outside, "confirm": true })).unwrap_err().to_string(), REFUSED);
        assert_eq!(reveal(&env, &json!({ "path": outside, "confirm": true })).unwrap_err().to_string(), REFUSED);
    }

    #[test]
    fn a_title_with_multibyte_characters_is_listed_and_read() {
        let (tmp, env) = fixture();
        let home = tmp.path().join("home");
        let dir = home.join("projects/alpha/docs/reports");
        write(&dir.join("resume.md"), "---\ntitle: Résumé — notes on hiring\naliases: [x]\nproject: alpha\n---\n\n# Résumé\n");
        write(&dir.join("jp.md"), "---\ntitle: 日本語版\n---\n");
        write(&dir.join("short.md"), "---\ntitle: 2026-12-03\naliases: [x]\nproject: alpha\n---\n");
        write(&dir.join("dated-nonascii.md"), "---\ntitle: 2026-12-03 ünïcode command\naliases: [x]\nproject: alpha\n---\n");
        let v = list(&env, &json!({})).unwrap();
        let titles: Vec<&str> = rows_of(&v, "Local document").iter().map(|d| d["title"].as_str().unwrap()).collect();
        assert!(titles.contains(&"Résumé — notes on hiring") && titles.contains(&"日本語版") && titles.contains(&"2026-12-03"), "{titles:?}");
        let command: Vec<&str> = rows_of(&v, "Command report").iter().map(|d| d["title"].as_str().unwrap()).collect();
        assert!(command.contains(&"2026-12-03 ünïcode command"), "{command:?}");
        let v = get(&env, &json!({ "path": dir.join("resume.md").to_string_lossy() })).unwrap();
        assert_eq!(v["frontMatter"]["title"], "Résumé — notes on hiring");
        assert_eq!(v["kind"], "Local document");
    }

    #[test]
    fn past_the_cap_the_newest_files_are_kept_and_the_total_is_honest() {
        let (tmp, env) = fixture();
        let home = tmp.path().join("home");
        let dir = home.join("projects/alpha/docs/reports");
        let before = list(&env, &json!({})).unwrap()["total"].as_u64().unwrap() as usize;
        let extra = CAP + 3;
        for i in 0..extra {
            write(&dir.join(format!("n{i:05}.md")), "# n\n");
        }
        // One file is much older than the rest; it is the one that falls past the cap.
        let old = dir.join("n00007.md");
        std::fs::File::options().write(true).open(&old).unwrap().set_modified(SystemTime::UNIX_EPOCH + std::time::Duration::from_secs(1_000_000_000)).unwrap();
        let v = list(&env, &json!({})).unwrap();
        let reports = v["reports"].as_array().unwrap();
        assert_eq!(reports.len(), CAP);
        assert_eq!(v["total"], before + extra, "total counts the files past the cap too");
        assert!(!reports.iter().any(|r| r["id"].as_str().unwrap().ends_with("n00007.md")), "the oldest file is the one left out");
        let notes = v["notes"].as_array().unwrap();
        let note = notes.iter().find(|n| n["source"] == "reports").expect("a note says the list was cut");
        assert!(note["problem"].as_str().unwrap().starts_with(&format!("{} report files were found", before + extra)), "{note}");
    }

    #[test]
    fn a_linked_hook_log_folder_is_noted_and_named_in_its_source_row() {
        let (tmp, env) = fixture();
        let home = tmp.path().join("home");
        let outside = tmp.path().join("elsewhere");
        write(&outside.join("receipts.jsonl"), "{}\n");
        std::os::unix::fs::symlink(&outside, home.join(".local/state/product-context")).unwrap();
        let v = list(&env, &json!({})).unwrap();
        assert!(rows_of(&v, "Product context receipt").is_empty());
        assert!(v["notes"].as_array().unwrap().iter().any(|n| n["problem"].as_str().unwrap().contains("product-context is a link")), "{}", v["notes"]);
        let receipts = source_of(&v, "Product context receipt");
        assert_eq!(receipts["state"], "empty");
        assert!(receipts["note"].as_str().unwrap().contains("is a link"), "{receipts}");
        assert_eq!(get(&env, &json!({ "path": home.join(".local/state/product-context/receipts.jsonl").to_string_lossy() })).unwrap_err().to_string(), REFUSED);
        // Every source row's `where` is one place; the glob, when there is one, is its own value.
        for s in v["sources"].as_array().unwrap() {
            let w = s["where"].as_str().unwrap();
            assert!(!w.contains(", ") && !w.contains(" and ") && !w.contains('*'), "{w}");
        }
        assert_eq!(source_of(&v, "Daily drift report")["pattern"], "<cycle>/*.{json,jsonl,md}");
        assert!(source_of(&v, "Local document")["also"].as_str().unwrap().ends_with("agent-runtime-config/local"));
        assert!(source_of(&v, "Sandbox log")["pattern"].is_null());
    }

    #[test]
    fn front_matter_is_plain_key_values() {
        let (fm, heading) = front_matter("---\ntitle: \"Quoted\"\ndate-created: 2026-12-01\nlist:\n  - a\n# comment: no\nempty:\n---\n\ntext\n\n# The heading\n");
        assert_eq!(fm["title"], "Quoted");
        assert_eq!(fm["date-created"], "2026-12-01");
        assert_eq!(fm["list"], "");
        assert!(!fm.contains_key("# comment"));
        assert_eq!(heading.as_deref(), Some("The heading"));
        let (fm, heading) = front_matter("# Just a heading\n\n---\nnot: front matter\n");
        assert!(fm.is_empty() && heading.as_deref() == Some("Just a heading"));
        assert!(is_command_report(&front_matter(COMMAND_REPORT).0));
        assert!(!is_command_report(&front_matter("---\ntitle: handoff\ndate-created: 2026-12-01\n---\n").0));
        assert!(script_names(&json!({ "A": [{ "hooks": [{ "command": "\"/opt/x/node\" \"/Users/me/.claude/agent-flow/hook.js\"" }] }] })).contains("hook.js"));
        assert_eq!(enc("/Users/me/a b.md"), "%2FUsers%2Fme%2Fa%20b.md");
    }
}
