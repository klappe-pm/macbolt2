//! The Workbench project registry: the files in `~/agent-runtime-config` that say which projects are
//! active, their tier, sandbox, runtimes, priority and fixed port. Read here, and edited in place for
//! the fields that are safe to edit. Ported from the Workbench control plane
//! (`project-registry.mjs`, `priorities.mjs`, `project-source-lock.mjs`) and `scripts/private/project-records.py`.
//!
//! | Field | Source file |
//! |---|---|
//! | state | `projects/registry.json` |
//! | tier, sandbox, runtimes, record path | `projects/roots/<id>/project.md` (front matter) |
//! | priority | `workbench/control-plane/data/priorities.json` |
//! | fixed port, url | `workbench/control-plane/project-run-profiles.json` |
//! | global sandbox | `permissions.json` (`sandboxEnabled`) |

use crate::util;
use anyhow::{anyhow, bail, Context, Result};
use regex::Regex;
use serde_json::{json, Map, Value};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::{Path, PathBuf};

pub const STATES: [&str; 3] = ["active", "inactive", "archived"];
pub const SANDBOXES: [&str; 3] = ["inherit", "on", "off"];
pub const PRIORITIES: [&str; 3] = ["p0", "p1", "p2"];
const MAX_BYTES: u64 = 1024 * 1024;
const MAX_OPERATIONS: usize = 1000;

pub const REGISTRY_FILE: &str = "projects/registry.json";
pub const PRIORITIES_FILE: &str = "workbench/control-plane/data/priorities.json";
pub const PROFILES_FILE: &str = "workbench/control-plane/project-run-profiles.json";
pub const PERMISSIONS_FILE: &str = "permissions.json";
pub const CONTROL_PLANE_FILE: &str = "projects/roots/control-plane.md";
pub const RECORDS_SCRIPT: &str = "scripts/private/project-records.py";
const LOCK_DIR: &str = "projects/roots/.control-plane-write-lock";

pub fn record_file(id: &str) -> String {
    format!("projects/roots/{id}/project.md")
}

/// Where the Workbench source lives: the `workbenchRoot` setting, else `~/agent-runtime-config`.
/// None when there is no registry there.
pub fn locate() -> Option<PathBuf> {
    let root = util::settings()
        .get("workbenchRoot")
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
        .map(util::expand)
        .unwrap_or_else(|| util::home().join("agent-runtime-config"));
    if root.join(REGISTRY_FILE).is_file() || root.join("projects/roots").is_dir() {
        Some(root)
    } else {
        None
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct RegProject {
    pub id: String,
    pub name: String,
    pub state: String,
    pub repository: Option<String>,
}

/// One `project.md` front matter.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Record {
    pub status: Option<String>,
    pub tier: Option<String>,
    pub origin: Option<String>,
    pub path: Option<String>,
    pub sandbox: Option<String>,
    pub runtimes: Vec<String>,
}

/// Splits a record into its front matter and body. Same rule as `project-records.py`.
pub fn split_record(text: &str) -> Option<(String, String)> {
    let re = Regex::new(r"(?s)^---\n(.*?)\n---\n?(.*)$").ok()?;
    let m = re.captures(text)?;
    Some((m[1].to_string(), m[2].to_string()))
}

pub fn parse_record(text: &str) -> Option<Record> {
    let (front, _) = split_record(text)?;
    let mut r = Record::default();
    for line in front.lines() {
        let Some((key, raw)) = line.split_once(':') else { continue };
        let raw = raw.trim().to_string();
        match key.trim() {
            "status" => r.status = Some(raw),
            "tier" => r.tier = Some(raw),
            "origin" => r.origin = Some(raw),
            "path" => r.path = Some(raw),
            "sandbox" => r.sandbox = Some(raw),
            "runtimes" => r.runtimes = raw.trim_matches(|c| c == '[' || c == ']').split(',').map(|p| p.trim().to_string()).filter(|p| !p.is_empty()).collect(),
            _ => {}
        }
    }
    Some(r)
}

/// Replaces one front matter key, keeping every other line and the body as they are.
pub fn set_record_key(text: &str, key: &str, value: &str) -> Result<String> {
    let (front, body) = split_record(text).ok_or_else(|| anyhow!("the record has no front matter"))?;
    let mut lines: Vec<String> = front.split('\n').map(|l| l.to_string()).collect();
    let new = format!("{key}: {value}");
    match lines.iter().position(|l| l.split(':').next().map(|k| k.trim()) == Some(key)) {
        Some(i) => lines[i] = new,
        None => lines.push(new),
    }
    let body = if body.starts_with('\n') { body } else { format!("\n{body}") };
    Ok(format!("---\n{}\n---\n{}", lines.join("\n"), body))
}

/// Changes the tier cell of one project's row in `control-plane.md`. None when the project has no row.
pub fn set_control_plane_tier(text: &str, id: &str, tier: &str) -> Option<String> {
    let re = Regex::new(&format!(r"(?m)^(\| {} \| (?:active|inactive|archived) \| )(\S+)( \| )", regex::escape(id))).ok()?;
    if !re.is_match(text) {
        return None;
    }
    Some(re.replace(text, |c: &regex::Captures| format!("{}{}{}", &c[1], tier, &c[3])).to_string())
}

/// Old priority words stay readable: the work schema's aliases.
pub fn normalize_priority(value: &str) -> String {
    match value.to_lowercase().as_str() {
        "critical" => "p0".into(),
        "high" => "p1".into(),
        "normal" | "low" => "p2".into(),
        other => other.to_string(),
    }
}

/// Everything read from the Workbench source, once per command.
#[derive(Debug, Clone, Default)]
pub struct Workbench {
    pub root: PathBuf,
    pub projects: Vec<RegProject>,
    pub revision: Option<i64>,
    pub records: BTreeMap<String, Record>,
    pub profiles: Map<String, Value>,
    pub default_priority: Option<String>,
    pub priority_overrides: Map<String, Value>,
    /// `permissions.json` `sandboxEnabled`. Left out there means on.
    pub sandbox_global: Option<bool>,
    /// Files that are there but could not be read, in plain words.
    pub problems: Vec<String>,
}

fn read_bounded(path: &Path) -> Option<String> {
    let meta = std::fs::symlink_metadata(path).ok()?;
    if !meta.is_file() || meta.len() > MAX_BYTES {
        return None;
    }
    std::fs::read_to_string(path).ok()
}

fn read_json_file(root: &Path, relative: &str, problems: &mut Vec<String>) -> Option<Value> {
    let path = root.join(relative);
    if !path.exists() {
        return None;
    }
    match read_bounded(&path).and_then(|t| serde_json::from_str::<Value>(&t).ok()) {
        Some(v) => Some(v),
        None => {
            problems.push(format!("{relative} could not be read as JSON"));
            None
        }
    }
}

pub fn parse_registry(value: &Value) -> Result<(i64, Vec<RegProject>)> {
    let invalid = || anyhow!("projects/registry.json is not a valid project registry");
    if value.get("schemaVersion").and_then(|v| v.as_i64()) != Some(1) {
        return Err(invalid());
    }
    let revision = value.get("revision").and_then(|v| v.as_i64()).filter(|r| *r >= 0).ok_or_else(invalid)?;
    let list = value.get("projects").and_then(|v| v.as_array()).ok_or_else(invalid)?;
    let id_re = Regex::new(r"^[a-z0-9]+(?:-[a-z0-9]+)*$").unwrap();
    let mut seen = HashSet::new();
    let mut projects = Vec::new();
    for p in list {
        let id = p.get("id").and_then(|v| v.as_str()).ok_or_else(invalid)?;
        let name = p.get("name").and_then(|v| v.as_str()).ok_or_else(invalid)?;
        let state = p.get("state").and_then(|v| v.as_str()).ok_or_else(invalid)?;
        if !id_re.is_match(id) || !STATES.contains(&state) || !seen.insert(id.to_string()) {
            return Err(invalid());
        }
        projects.push(RegProject { id: id.into(), name: name.into(), state: state.into(), repository: p.get("repository").and_then(|v| v.as_str()).map(String::from) });
    }
    Ok((revision, projects))
}

pub fn load(root: &Path) -> Workbench {
    let mut wb = Workbench { root: root.to_path_buf(), ..Default::default() };
    if let Some(v) = read_json_file(root, REGISTRY_FILE, &mut wb.problems) {
        match parse_registry(&v) {
            Ok((revision, projects)) => {
                wb.revision = Some(revision);
                wb.projects = projects;
            }
            Err(e) => wb.problems.push(e.to_string()),
        }
    }
    let name_re = Regex::new(r"^[a-z0-9][a-z0-9.-]*$").unwrap();
    if let Ok(rd) = std::fs::read_dir(root.join("projects/roots")) {
        for entry in rd.filter_map(|e| e.ok()).take(1000) {
            let name = entry.file_name().to_string_lossy().to_string();
            if !name_re.is_match(&name) {
                continue;
            }
            if let Some(record) = read_bounded(&entry.path().join("project.md")).and_then(|t| parse_record(&t)) {
                wb.records.insert(name, record);
            }
        }
    }
    if let Some(v) = read_json_file(root, PROFILES_FILE, &mut wb.problems) {
        if let Some(map) = v.get("projects").and_then(|p| p.as_object()) {
            wb.profiles = map.clone();
        }
    }
    if let Some(v) = read_json_file(root, PRIORITIES_FILE, &mut wb.problems) {
        wb.default_priority = v.get("defaultPriority").and_then(|p| p.as_str()).map(normalize_priority);
        if let Some(map) = v.get("overrides").and_then(|p| p.as_object()) {
            wb.priority_overrides = map.clone();
        }
    }
    if let Some(v) = read_json_file(root, PERMISSIONS_FILE, &mut wb.problems) {
        wb.sandbox_global = Some(v.get("sandboxEnabled").and_then(|b| b.as_bool()) != Some(false));
    }
    wb
}

/// A local checkout, as far as matching it to the registry needs.
pub struct Checkout<'a> {
    pub path: &'a Path,
    /// `owner/repo` of its remote.
    pub slug: Option<&'a str>,
    /// A linked worktree shares its remote with the main checkout, so it never matches by remote.
    pub worktree: bool,
}

impl Workbench {
    /// Every id the Workbench knows: the registry's, then records that the registry does not list.
    pub fn ids(&self) -> Vec<String> {
        let mut ids: Vec<String> = self.projects.iter().map(|p| p.id.clone()).collect();
        for name in self.records.keys() {
            if !ids.contains(name) {
                ids.push(name.clone());
            }
        }
        ids
    }

    fn repository_of(&self, id: &str) -> Option<String> {
        self.projects
            .iter()
            .find(|p| p.id == id)
            .and_then(|p| p.repository.clone())
            .or_else(|| self.records.get(id).and_then(|r| r.origin.clone()).filter(|o| o != "-"))
    }

    /// Which checkout is which registered project. A record's `path` wins; then the source root itself;
    /// then the remote `owner/repo`, first checkout in order, for ids nothing has claimed yet.
    pub fn assign(&self, checkouts: &[Checkout]) -> HashMap<PathBuf, String> {
        let mut by_path: HashMap<PathBuf, String> = HashMap::new();
        let mut claimed: HashSet<String> = HashSet::new();
        let ids = self.ids();
        for c in checkouts {
            let hit = self.records.iter().find(|(_, r)| r.path.as_deref().map(|p| util::expand(p.trim_end_matches('/')) == c.path).unwrap_or(false)).map(|(n, _)| n.clone());
            let hit = hit.or_else(|| (c.path == self.root && ids.iter().any(|i| i == "agent-runtime-config")).then(|| "agent-runtime-config".to_string()));
            if let Some(id) = hit {
                if claimed.insert(id.clone()) {
                    by_path.insert(c.path.to_path_buf(), id);
                }
            }
        }
        for id in &ids {
            if claimed.contains(id) {
                continue;
            }
            let Some(repository) = self.repository_of(id) else { continue };
            if let Some(c) = checkouts.iter().find(|c| !c.worktree && !by_path.contains_key(c.path) && c.slug.map(|s| s.eq_ignore_ascii_case(&repository)).unwrap_or(false)) {
                claimed.insert(id.clone());
                by_path.insert(c.path.to_path_buf(), id.clone());
            }
        }
        by_path
    }

    /// The Workbench fields of one registered project, each with the file it comes from.
    pub fn entry(&self, id: &str) -> Value {
        let reg = self.projects.iter().find(|p| p.id == id);
        let record = self.records.get(id);
        let src = |relative: &str| util::tilde(&self.root.join(relative));
        let record_src = record.map(|_| src(&record_file(id)));

        let record_status = record.and_then(|r| r.status.clone());
        let (state, state_source) = match reg {
            Some(p) => (Some(p.state.clone()), Some(src(REGISTRY_FILE))),
            None => (record_status.clone().map(|s| if s == "public" { "active".to_string() } else { s }), record_src.clone()),
        };

        let sandbox = record.map(|r| r.sandbox.clone().unwrap_or_else(|| "inherit".into()));
        let (sandbox_effective, sandbox_source) = match sandbox.as_deref() {
            Some("on") => (Some("on"), record_src.clone()),
            Some("off") => (Some("off"), record_src.clone()),
            _ => match self.sandbox_global {
                Some(on) => (Some(if on { "on" } else { "off" }), Some(src(PERMISSIONS_FILE))),
                None => (None, None),
            },
        };

        let key = format!("project:{id}");
        let explicit = self.priority_overrides.get(&key).and_then(|v| v.as_str()).map(normalize_priority);
        let priority = explicit.clone().or_else(|| self.default_priority.clone());
        let priority_source = if priority.is_some() { Some(src(PRIORITIES_FILE)) } else { None };

        let profile = self.profiles.get(id);
        let fixed_port = profile.and_then(|p| p.get("fixedPort")).and_then(|v| v.as_u64());
        let url = profile.and_then(|p| p.get("url")).and_then(|v| v.as_str()).map(String::from).or_else(|| fixed_port.map(|p| format!("http://127.0.0.1:{p}/")));

        json!({
            "registryId": id,
            "displayName": reg.map(|p| p.name.clone()),
            "inRegistryFile": reg.is_some(),
            "state": state,
            "stateSource": state_source,
            "recordStatus": record_status,
            "repository": self.repository_of(id),
            "tier": record.and_then(|r| r.tier.clone()),
            "sandbox": sandbox,
            "sandboxEffective": sandbox_effective,
            "sandboxSource": sandbox_source,
            "sandboxGlobal": self.sandbox_global.map(|on| if on { "on" } else { "off" }),
            "runtimes": record.map(|r| r.runtimes.clone()).unwrap_or_default(),
            "recordPath": record.and_then(|r| r.path.clone()),
            "recordSource": record_src,
            "priority": priority,
            "priorityExplicit": explicit.is_some(),
            "priorityDefault": self.default_priority,
            "prioritySource": priority_source,
            "fixedPort": fixed_port,
            "url": url,
            "runProfile": profile,
            "runProfileSource": profile.map(|_| src(PROFILES_FILE)),
            "hasInstructionSource": self.root.join(format!("projects/roots/{id}/AGENTS.md")).is_file(),
        })
    }
}

// ---------------------------------------------------------------------------------------------
// Editing
// ---------------------------------------------------------------------------------------------

/// One file an edit writes.
#[derive(Debug, Clone, PartialEq)]
pub struct FileEdit {
    pub path: PathBuf,
    /// The text read when the edit was planned. None when the file does not exist yet.
    pub original: Option<String>,
    pub content: String,
}

/// What an edit would do, worked out without writing anything.
#[derive(Debug, Clone, PartialEq)]
pub struct Plan {
    pub field: String,
    pub before: String,
    pub after: String,
    pub edits: Vec<FileEdit>,
    /// One plain sentence.
    pub effect: String,
    /// The lines shown as "this will run".
    pub command: String,
    pub destructive: bool,
    /// Rebuild the Workbench's generated project list afterwards (`project-records.py build`).
    pub rebuild: bool,
}

impl Plan {
    pub fn unchanged(&self) -> bool {
        self.edits.is_empty()
    }
}

fn pretty(value: &Value) -> Result<String> {
    // Two-space indent and a final newline: the same text `JSON.stringify(value, null, 2) + "\n"` writes.
    Ok(format!("{}\n", serde_json::to_string_pretty(value)?))
}

fn read_source(root: &Path, relative: &str) -> Result<String> {
    let path = root.join(relative);
    read_bounded(&path).ok_or_else(|| anyhow!("{} could not be read", util::tilde(&path)))
}

/// Works out the edit for one field. `running` is true when something of the project is running now;
/// `now` is the time written into the registry's receipt.
pub fn plan(root: &Path, id: &str, field: &str, value: &str, running: bool, now: chrono::DateTime<chrono::Utc>) -> Result<Plan> {
    if !Regex::new(r"^[a-z0-9]+(?:-[a-z0-9]+)*$").unwrap().is_match(id) {
        bail!("that is not a registered project");
    }
    match field {
        "state" => plan_state(root, id, value, running, now),
        "priority" => plan_priority(root, id, value),
        "sandbox" => plan_record(root, id, "sandbox", value),
        "tier" => plan_record(root, id, "tier", value),
        other => bail!("{other} cannot be edited here. Editable fields: state, priority, tier, sandbox"),
    }
}

fn plan_state(root: &Path, id: &str, state: &str, running: bool, now: chrono::DateTime<chrono::Utc>) -> Result<Plan> {
    if !STATES.contains(&state) {
        bail!("state must be one of active, inactive, archived");
    }
    let file = root.join(REGISTRY_FILE);
    let text = read_source(root, REGISTRY_FILE)?;
    let mut registry: Value = serde_json::from_str(&text).context("projects/registry.json is not valid JSON")?;
    let (revision, projects) = parse_registry(&registry)?;
    let index = projects.iter().position(|p| p.id == id).ok_or_else(|| anyhow!("{id} is not in projects/registry.json. Register it in the Workbench first."))?;
    let previous = projects[index].state.clone();
    let shown = util::tilde(&file);
    if previous == state {
        return Ok(Plan { field: "state".into(), before: previous.clone(), after: previous, edits: vec![], effect: format!("{id} is already {state}. Nothing changes."), command: format!("no change to {shown}"), destructive: false, rebuild: false });
    }
    // The Workbench's own rules for a state change.
    if previous == "archived" && state == "active" {
        bail!("Restore the archived project to inactive first.");
    }
    if state == "archived" && running {
        bail!("Something of {id} is still running. Stop it before archiving the project.");
    }
    let operations = registry.get("operations").and_then(|o| o.as_array()).map(|a| a.len()).unwrap_or(0);
    if operations >= MAX_OPERATIONS {
        bail!("The project registry has reached its audit capacity.");
    }
    let next_revision = revision + 1;
    let request_id = format!("macbolt-{}", now.format("%Y%m%dT%H%M%S%3fZ"));
    let digest = sha256_hex(serde_json::to_string(&json!([id, state, revision]))?.as_bytes());

    let obj = registry.as_object_mut().ok_or_else(|| anyhow!("projects/registry.json is not a valid project registry"))?;
    obj.insert("revision".into(), json!(next_revision));
    let project = {
        let entry = obj.get_mut("projects").and_then(|p| p.as_array_mut()).and_then(|a| a.get_mut(index)).and_then(|p| p.as_object_mut()).ok_or_else(|| anyhow!("projects/registry.json is not a valid project registry"))?;
        entry.insert("state".into(), json!(state));
        Value::Object(entry.clone())
    };
    let receipt = json!({ "requestId": request_id, "projectId": id, "from": previous, "to": state, "revision": next_revision, "at": now.format("%Y-%m-%dT%H:%M:%S%.3fZ").to_string(), "outcome": "committed" });
    let operation = json!({ "requestId": request_id, "digest": digest, "projectId": id, "state": state, "expectedRevision": revision, "revision": next_revision, "project": project, "receipt": receipt });
    match obj.get_mut("operations").and_then(|o| o.as_array_mut()) {
        Some(list) => list.push(operation),
        None => {
            obj.insert("operations".into(), json!([operation]));
        }
    }
    let content = pretty(&registry)?;
    if content.len() as u64 > MAX_BYTES {
        bail!("The project registry has reached its file capacity.");
    }
    let archive = state == "archived";
    Ok(Plan {
        field: "state".into(),
        before: previous.clone(),
        after: state.to_string(),
        effect: if archive {
            format!("Archives {id} in the Workbench registry. An archived project receives no agent configuration and must be restored to inactive before it can be active again.")
        } else {
            format!("Sets {id} to {state} in the Workbench registry (was {previous}).")
        },
        command: format!("edit {shown}\n  project {id}: \"state\": \"{previous}\" -> \"{state}\"\n  \"revision\": {revision} -> {next_revision}\n  adds one receipt to \"operations\""),
        edits: vec![FileEdit { path: file, original: Some(text), content }],
        destructive: archive,
        rebuild: false,
    })
}

fn plan_priority(root: &Path, id: &str, value: &str) -> Result<Plan> {
    let inherit = value == "inherit";
    let normalized = normalize_priority(value);
    if !inherit && !PRIORITIES.contains(&normalized.as_str()) {
        bail!("priority must be one of p0, p1, p2 or inherit");
    }
    // Only a project the Workbench knows can carry a priority.
    let registry: Value = serde_json::from_str(&read_source(root, REGISTRY_FILE)?).context("projects/registry.json is not valid JSON")?;
    let (_, projects) = parse_registry(&registry)?;
    if !projects.iter().any(|p| p.id == id) {
        bail!("{id} is not in projects/registry.json. Register it in the Workbench first.");
    }
    let file = root.join(PRIORITIES_FILE);
    let shown = util::tilde(&file);
    let original = if file.exists() { Some(read_source(root, PRIORITIES_FILE)?) } else { None };
    let mut config: Value = match &original {
        Some(text) => serde_json::from_str(text).context("priorities.json is not valid JSON")?,
        None => json!({ "schemaVersion": 1, "defaultPriority": "normal", "overrides": {} }),
    };
    let valid = config.get("schemaVersion").and_then(|v| v.as_i64()) == Some(1) && config.get("defaultPriority").map(|v| v.is_string()).unwrap_or(false) && config.get("overrides").map(|v| v.is_object()).unwrap_or(false);
    if !valid {
        bail!("{shown} is not a valid priority file");
    }
    let default = config.get("defaultPriority").and_then(|v| v.as_str()).map(normalize_priority).unwrap_or_default();
    let key = format!("project:{id}");
    let overrides = config.get_mut("overrides").and_then(|o| o.as_object_mut()).unwrap();
    let current = overrides.get(&key).and_then(|v| v.as_str()).map(normalize_priority);
    let before = current.clone().unwrap_or_else(|| format!("inherit ({default})"));
    let after = if inherit { format!("inherit ({default})") } else { normalized.clone() };
    let same = if inherit { current.is_none() } else { current.as_deref() == Some(normalized.as_str()) };
    if same {
        return Ok(Plan { field: "priority".into(), before: before.clone(), after: before, edits: vec![], effect: format!("{id} already has this priority. Nothing changes."), command: format!("no change to {shown}"), destructive: false, rebuild: false });
    }
    // null means inherit, the way the Workbench saves it.
    overrides.insert(key.clone(), if inherit { Value::Null } else { json!(normalized) });
    Ok(Plan {
        field: "priority".into(),
        effect: if inherit { format!("{id} goes back to the default priority ({default}).") } else { format!("Sets the priority of {id} to {normalized} (was {before}).") },
        command: format!("edit {shown}\n  \"overrides\": \"{key}\": {} -> {}", current.map(|c| format!("\"{c}\"")).unwrap_or_else(|| "not set".into()), if inherit { "null".to_string() } else { format!("\"{normalized}\"") }),
        before,
        after,
        edits: vec![FileEdit { path: file, original, content: pretty(&config)? }],
        destructive: false,
        rebuild: false,
    })
}

fn plan_record(root: &Path, id: &str, key: &str, value: &str) -> Result<Plan> {
    match key {
        "sandbox" if !SANDBOXES.contains(&value) => bail!("sandbox must be one of inherit, on, off"),
        "tier" if !Regex::new(r"^(?:-|[A-Za-z0-9][A-Za-z0-9-]{0,30})$").unwrap().is_match(value) => bail!("tier must be a short word (letters, digits, dashes) or -"),
        _ => {}
    }
    let relative = record_file(id);
    let file = root.join(&relative);
    if !file.is_file() {
        bail!("{id} has no project record ({}). Its {key} cannot be set.", util::tilde(&file));
    }
    let shown = util::tilde(&file);
    let text = read_source(root, &relative)?;
    let record = parse_record(&text).ok_or_else(|| anyhow!("{shown} has no front matter"))?;
    let before = match key {
        "sandbox" => record.sandbox.clone().unwrap_or_else(|| "inherit".into()),
        _ => record.tier.clone().unwrap_or_default(),
    };
    if before == value {
        return Ok(Plan { field: key.into(), before: before.clone(), after: before, edits: vec![], effect: format!("{id} already has this {key}. Nothing changes."), command: format!("no change to {shown}"), destructive: false, rebuild: false });
    }
    let mut edits = vec![FileEdit { path: file, content: set_record_key(&text, key, value)?, original: Some(text) }];
    let mut command = format!("edit {shown}\n  {key}: {before} -> {value}");
    if key == "tier" {
        // The hand-kept table repeats the tier; `project-records.py check` compares the two.
        let table = root.join(CONTROL_PLANE_FILE);
        if let Some(table_text) = read_bounded(&table) {
            if let Some(next) = set_control_plane_tier(&table_text, id, value) {
                if next != table_text {
                    command.push_str(&format!("\nedit {}\n  row {id}: tier {before} -> {value}", util::tilde(&table)));
                    edits.push(FileEdit { path: table, original: Some(table_text), content: next });
                }
            }
        }
    }
    let rebuild = root.join(RECORDS_SCRIPT).is_file() && util::has_tool("python3");
    if rebuild {
        command.push_str(&format!("\npython3 {} build", util::shell_quote(&root.join(RECORDS_SCRIPT).to_string_lossy())));
    }
    let effect = match key {
        "sandbox" => format!("Sets the sandbox for {id} to {value} (was {before}) in its project record.{}", if rebuild { " Then rebuilds the Workbench project list." } else { "" }),
        _ => format!(
            "Sets the tier of {id} to {value} (was {before}) in its project record{}.{}",
            if edits.len() > 1 { " and the control plane table" } else { "" },
            if rebuild { " Then rebuilds the Workbench project list." } else { "" }
        ),
    };
    Ok(Plan { field: key.into(), before, after: value.to_string(), edits, effect, command, destructive: false, rebuild })
}

/// Writes a planned edit. Takes the Workbench's own write lock, refuses when a file changed since the
/// plan was made, and replaces each file in one step keeping its permissions.
pub fn apply(root: &Path, plan: &Plan) -> Result<()> {
    if plan.edits.is_empty() {
        return Ok(());
    }
    let real_root = root.canonicalize().with_context(|| format!("{} is not available", root.display()))?;
    for edit in &plan.edits {
        // Never write outside the source root, and never through a link.
        let parent = edit.path.parent().ok_or_else(|| anyhow!("bad path"))?.canonicalize()?;
        if !parent.starts_with(&real_root) {
            bail!("{} is outside the Workbench source", edit.path.display());
        }
        if let Ok(meta) = std::fs::symlink_metadata(&edit.path) {
            if !meta.is_file() {
                bail!("{} is not a regular file", util::tilde(&edit.path));
            }
        }
    }
    let lock = root.join(LOCK_DIR);
    if let Err(e) = std::fs::create_dir(&lock) {
        if e.kind() == std::io::ErrorKind::AlreadyExists {
            bail!("Another source update is in progress. Retry after it finishes. If a previous process stopped, review {} before removing it.", util::tilde(&lock));
        }
        return Err(e).with_context(|| format!("could not take the write lock {}", util::tilde(&lock)));
    }
    let result = (|| -> Result<()> {
        for edit in &plan.edits {
            let current = std::fs::read_to_string(&edit.path).ok();
            if current != edit.original {
                bail!("{} changed since it was read. Reload and try again.", util::tilde(&edit.path));
            }
        }
        for edit in &plan.edits {
            write_in_place(&edit.path, &edit.content)?;
        }
        Ok(())
    })();
    let _ = std::fs::remove_dir(&lock);
    result
}

fn write_in_place(path: &Path, content: &str) -> Result<()> {
    let name = path.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
    let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
    let tmp = path.with_file_name(format!(".{name}.macbolt-{stamp}.tmp"));
    std::fs::write(&tmp, content).with_context(|| format!("could not write beside {}", util::tilde(path)))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = std::fs::metadata(path).map(|m| m.permissions().mode() & 0o777).unwrap_or(0o600);
        let _ = std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(mode));
    }
    if let Err(e) = std::fs::rename(&tmp, path) {
        let _ = std::fs::remove_file(&tmp);
        return Err(e).with_context(|| format!("could not replace {}", util::tilde(path)));
    }
    Ok(())
}

// ---------------------------------------------------------------------------------------------
// SHA-256, for the digest the Workbench keeps with each registry change. No crate for it is available.
// ---------------------------------------------------------------------------------------------

pub fn sha256_hex(data: &[u8]) -> String {
    const K: [u32; 64] = [
        0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe,
        0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7,
        0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
        0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
        0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
    ];
    let mut h: [u32; 8] = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
    let mut msg = data.to_vec();
    let bits = (data.len() as u64).wrapping_mul(8);
    msg.push(0x80);
    while msg.len() % 64 != 56 {
        msg.push(0);
    }
    msg.extend_from_slice(&bits.to_be_bytes());
    for chunk in msg.chunks(64) {
        let mut w = [0u32; 64];
        for (i, word) in chunk.chunks(4).enumerate() {
            w[i] = u32::from_be_bytes([word[0], word[1], word[2], word[3]]);
        }
        for i in 16..64 {
            let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
            let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
            w[i] = w[i - 16].wrapping_add(s0).wrapping_add(w[i - 7]).wrapping_add(s1);
        }
        let mut v = h;
        for i in 0..64 {
            let s1 = v[4].rotate_right(6) ^ v[4].rotate_right(11) ^ v[4].rotate_right(25);
            let ch = (v[4] & v[5]) ^ (!v[4] & v[6]);
            let t1 = v[7].wrapping_add(s1).wrapping_add(ch).wrapping_add(K[i]).wrapping_add(w[i]);
            let s0 = v[0].rotate_right(2) ^ v[0].rotate_right(13) ^ v[0].rotate_right(22);
            let maj = (v[0] & v[1]) ^ (v[0] & v[2]) ^ (v[1] & v[2]);
            let t2 = s0.wrapping_add(maj);
            v = [t1.wrapping_add(t2), v[0], v[1], v[2], v[3].wrapping_add(t1), v[4], v[5], v[6]];
        }
        for i in 0..8 {
            h[i] = h[i].wrapping_add(v[i]);
        }
    }
    h.iter().map(|x| format!("{x:08x}")).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::TimeZone;

    const RECORD: &str = "---\nname: jobbing\nstatus: active\ntier: normal\norigin: klappe-pm/jobbing\npath: ~/projects/active/jobbing\nsandbox: inherit\nruntimes: [claude, codex, cursor]\n---\n\n# jobbing\n\nProject instruction source for `jobbing`.\n";
    const REGISTRY: &str = "{\n  \"schemaVersion\": 1,\n  \"revision\": 12,\n  \"projects\": [\n    {\n      \"id\": \"jobbing\",\n      \"name\": \"Jobbing\",\n      \"state\": \"active\",\n      \"repository\": \"klappe-pm/jobbing\"\n    },\n    {\n      \"id\": \"old-thing\",\n      \"name\": \"Old thing\",\n      \"state\": \"archived\",\n      \"repository\": null\n    }\n  ]\n}\n";
    const TABLE: &str = "# control-plane\n\n| project | status | tier | root | origin |\n|---|---|---|---|---|\n| jobbing | active | normal | [jobbing/](jobbing/AGENTS.md) | klappe-pm/jobbing |\n| jobbing-kevin | active | normal | [x/](x/AGENTS.md) | - |\n";

    fn when() -> chrono::DateTime<chrono::Utc> {
        chrono::Utc.with_ymd_and_hms(2026, 12, 24, 9, 30, 0).unwrap()
    }

    /// A small copy of the Workbench source in a temp folder.
    fn source() -> tempfile::TempDir {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        std::fs::create_dir_all(root.join("projects/roots/jobbing")).unwrap();
        std::fs::create_dir_all(root.join("workbench/control-plane/data")).unwrap();
        std::fs::write(root.join(REGISTRY_FILE), REGISTRY).unwrap();
        std::fs::write(root.join("projects/roots/jobbing/project.md"), RECORD).unwrap();
        std::fs::write(root.join(CONTROL_PLANE_FILE), TABLE).unwrap();
        std::fs::write(root.join(PRIORITIES_FILE), "{\n  \"schemaVersion\": 1,\n  \"defaultPriority\": \"p0\",\n  \"overrides\": {}\n}\n").unwrap();
        std::fs::write(root.join(PROFILES_FILE), r#"{"schemaVersion":1,"projects":{"jobbing":{"fixedPort":3330}}}"#).unwrap();
        std::fs::write(root.join(PERMISSIONS_FILE), r#"{"sandboxEnabled":false,"allow":[]}"#).unwrap();
        dir
    }

    #[test]
    fn sha256_matches_known_answers() {
        assert_eq!(sha256_hex(b""), "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
        assert_eq!(sha256_hex(b"abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
        assert_eq!(sha256_hex(b"abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq"), "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1");
        // node -e 'crypto.createHash("sha256").update(JSON.stringify(["jobbing","inactive",12])).digest("hex")'
        assert_eq!(sha256_hex(br#"["jobbing","inactive",12]"#), DIGEST_JOBBING_INACTIVE_12);
    }
    const DIGEST_JOBBING_INACTIVE_12: &str = "01ba3a24e4109f102501ae3b666a6b96c3c69d3303319deb82f898f055593652";

    #[test]
    fn reads_a_record_and_sets_one_key_without_touching_the_rest() {
        let r = parse_record(RECORD).unwrap();
        assert_eq!(r.status.as_deref(), Some("active"));
        assert_eq!(r.path.as_deref(), Some("~/projects/active/jobbing"));
        assert_eq!(r.runtimes, ["claude", "codex", "cursor"]);
        let next = set_record_key(RECORD, "sandbox", "on").unwrap();
        assert_eq!(next, RECORD.replace("sandbox: inherit", "sandbox: on"));
        // A key that is not there yet is added at the end of the front matter.
        let without = RECORD.replace("sandbox: inherit\n", "");
        assert!(set_record_key(&without, "sandbox", "off").unwrap().contains("runtimes: [claude, codex, cursor]\nsandbox: off\n---\n\n# jobbing"));
        assert!(set_record_key("no front matter", "sandbox", "on").is_err());
    }

    #[test]
    fn changes_only_the_named_row_of_the_table() {
        let next = set_control_plane_tier(TABLE, "jobbing", "high").unwrap();
        assert!(next.contains("| jobbing | active | high | [jobbing/]"));
        assert!(next.contains("| jobbing-kevin | active | normal |"));
        assert!(set_control_plane_tier(TABLE, "missing", "high").is_none());
    }

    #[test]
    fn loads_every_field_with_its_source() {
        let dir = source();
        let wb = load(dir.path());
        assert!(wb.problems.is_empty(), "{:?}", wb.problems);
        assert_eq!(wb.revision, Some(12));
        let e = wb.entry("jobbing");
        assert_eq!(e["state"], "active");
        assert_eq!(e["displayName"], "Jobbing");
        assert_eq!(e["tier"], "normal");
        assert_eq!(e["sandbox"], "inherit");
        assert_eq!(e["sandboxEffective"], "off");
        assert!(e["sandboxSource"].as_str().unwrap().ends_with("permissions.json"));
        assert_eq!(e["priority"], "p0");
        assert_eq!(e["priorityExplicit"], false);
        assert_eq!(e["fixedPort"], 3330);
        assert_eq!(e["url"], "http://127.0.0.1:3330/");
        assert!(e["stateSource"].as_str().unwrap().ends_with("projects/registry.json"));
        // A project with no record has no tier or sandbox of its own.
        let old = wb.entry("old-thing");
        assert_eq!(old["state"], "archived");
        assert!(old["tier"].is_null());
        assert!(old["sandbox"].is_null());
    }

    #[test]
    fn matches_checkouts_by_record_path_then_by_remote() {
        let dir = source();
        let mut wb = load(dir.path());
        wb.projects.push(RegProject { id: "lynter".into(), name: "Lynter".into(), state: "active".into(), repository: Some("klappe-pm/Lynter".into()) });
        let jobbing = util::expand("~/projects/active/jobbing");
        let fork = PathBuf::from("/elsewhere/jobbing-copy");
        let lynter = PathBuf::from("/elsewhere/lynter");
        let tree = PathBuf::from("/elsewhere/lynter.worktrees/x");
        let found = wb.assign(&[
            Checkout { path: &fork, slug: Some("klappe-pm/jobbing"), worktree: false },
            Checkout { path: &jobbing, slug: None, worktree: false },
            Checkout { path: &tree, slug: Some("klappe-pm/lynter"), worktree: true },
            Checkout { path: &lynter, slug: Some("klappe-pm/lynter"), worktree: false },
        ]);
        assert_eq!(found.get(&jobbing).map(String::as_str), Some("jobbing"));
        assert_eq!(found.get(&lynter).map(String::as_str), Some("lynter"));
        assert!(!found.contains_key(&fork), "the record path wins over a second clone");
        assert!(!found.contains_key(&tree), "a worktree never matches by remote");
    }

    #[test]
    fn a_state_change_keeps_the_file_format_and_adds_a_receipt() {
        let dir = source();
        let p = plan(dir.path(), "jobbing", "state", "inactive", false, when()).unwrap();
        assert_eq!((p.before.as_str(), p.after.as_str(), p.destructive), ("active", "inactive", false));
        assert!(p.command.contains("\"state\": \"active\" -> \"inactive\""));
        assert!(p.command.contains("\"revision\": 12 -> 13"));
        let content = &p.edits[0].content;
        // Everything the change does not touch is byte for byte the same.
        assert!(content.starts_with(&REGISTRY[..REGISTRY.find("\"state\": \"active\"").unwrap()].replace("\"revision\": 12", "\"revision\": 13")));
        assert!(content.ends_with("}\n"));
        let v: Value = serde_json::from_str(content).unwrap();
        assert_eq!(v["revision"], 13);
        assert_eq!(v["projects"][0]["state"], "inactive");
        assert_eq!(v["projects"][1]["state"], "archived");
        let op = &v["operations"][0];
        assert_eq!(op["digest"], DIGEST_JOBBING_INACTIVE_12);
        assert_eq!(op["expectedRevision"], 12);
        assert_eq!(op["revision"], 13);
        assert_eq!(op["project"]["id"], "jobbing");
        assert_eq!(op["project"]["state"], "inactive");
        assert_eq!(op["receipt"]["requestId"], op["requestId"]);
        assert_eq!(op["receipt"]["from"], "active");
        assert_eq!(op["receipt"]["outcome"], "committed");
        assert_eq!(op["receipt"]["at"], "2026-12-24T09:30:00.000Z");
        // Planning writes nothing.
        assert_eq!(std::fs::read_to_string(dir.path().join(REGISTRY_FILE)).unwrap(), REGISTRY);
    }

    #[test]
    fn the_workbench_rules_for_state_are_kept() {
        let dir = source();
        let err = plan(dir.path(), "old-thing", "state", "active", false, when()).unwrap_err();
        assert!(err.to_string().contains("inactive first"));
        let err = plan(dir.path(), "jobbing", "state", "archived", true, when()).unwrap_err();
        assert!(err.to_string().contains("still running"));
        let archive = plan(dir.path(), "jobbing", "state", "archived", false, when()).unwrap();
        assert!(archive.destructive);
        assert!(plan(dir.path(), "jobbing", "state", "active", false, when()).unwrap().unchanged());
        assert!(plan(dir.path(), "jobbing", "state", "deleted", false, when()).is_err());
        assert!(plan(dir.path(), "nobody", "state", "inactive", false, when()).is_err());
        assert!(plan(dir.path(), "../x", "state", "inactive", false, when()).is_err());
        assert!(plan(dir.path(), "jobbing", "repository", "a/b", false, when()).is_err());
    }

    #[test]
    fn priority_is_saved_as_an_override_and_null_means_inherit() {
        let dir = source();
        let p = plan(dir.path(), "jobbing", "priority", "p1", false, when()).unwrap();
        assert_eq!((p.before.as_str(), p.after.as_str()), ("inherit (p0)", "p1"));
        assert_eq!(p.edits[0].content, "{\n  \"schemaVersion\": 1,\n  \"defaultPriority\": \"p0\",\n  \"overrides\": {\n    \"project:jobbing\": \"p1\"\n  }\n}\n");
        apply(dir.path(), &p).unwrap();
        assert_eq!(load(dir.path()).entry("jobbing")["priority"], "p1");
        assert!(plan(dir.path(), "jobbing", "priority", "high", false, when()).unwrap().unchanged(), "high is the old word for p1");
        let back = plan(dir.path(), "jobbing", "priority", "inherit", false, when()).unwrap();
        assert!(back.edits[0].content.contains("\"project:jobbing\": null"));
        apply(dir.path(), &back).unwrap();
        let e = load(dir.path()).entry("jobbing");
        assert_eq!((e["priority"].as_str(), e["priorityExplicit"].as_bool()), (Some("p0"), Some(false)));
        assert!(plan(dir.path(), "jobbing", "priority", "urgent", false, when()).is_err());
        assert!(plan(dir.path(), "nobody", "priority", "p1", false, when()).is_err());
    }

    #[test]
    fn sandbox_and_tier_edit_the_record_and_tier_also_the_table() {
        let dir = source();
        let s = plan(dir.path(), "jobbing", "sandbox", "on", false, when()).unwrap();
        assert_eq!(s.edits.len(), 1);
        assert_eq!(s.edits[0].content, RECORD.replace("sandbox: inherit", "sandbox: on"));
        apply(dir.path(), &s).unwrap();
        let e = load(dir.path()).entry("jobbing");
        assert_eq!((e["sandbox"].as_str(), e["sandboxEffective"].as_str()), (Some("on"), Some("on")));
        assert!(e["sandboxSource"].as_str().unwrap().ends_with("project.md"));

        let t = plan(dir.path(), "jobbing", "tier", "high", false, when()).unwrap();
        assert_eq!(t.edits.len(), 2);
        assert!(t.command.contains("control-plane.md"));
        apply(dir.path(), &t).unwrap();
        assert!(std::fs::read_to_string(dir.path().join(CONTROL_PLANE_FILE)).unwrap().contains("| jobbing | active | high |"));
        assert_eq!(load(dir.path()).entry("jobbing")["tier"], "high");

        assert!(plan(dir.path(), "jobbing", "sandbox", "maybe", false, when()).is_err());
        assert!(plan(dir.path(), "jobbing", "tier", "a | b", false, when()).is_err());
        assert!(plan(dir.path(), "old-thing", "sandbox", "on", false, when()).is_err(), "no record, nothing to edit");
    }

    #[test]
    fn apply_refuses_when_locked_or_when_the_file_changed() {
        let dir = source();
        let p = plan(dir.path(), "jobbing", "state", "inactive", false, when()).unwrap();
        std::fs::create_dir(dir.path().join(LOCK_DIR)).unwrap();
        assert!(apply(dir.path(), &p).unwrap_err().to_string().contains("in progress"));
        std::fs::remove_dir(dir.path().join(LOCK_DIR)).unwrap();

        std::fs::write(dir.path().join(REGISTRY_FILE), REGISTRY.replace("\"revision\": 12", "\"revision\": 40")).unwrap();
        assert!(apply(dir.path(), &p).unwrap_err().to_string().contains("changed since"));
        assert!(!dir.path().join(LOCK_DIR).exists(), "the lock is released after a refusal");

        std::fs::write(dir.path().join(REGISTRY_FILE), REGISTRY).unwrap();
        apply(dir.path(), &p).unwrap();
        let wb = load(dir.path());
        assert_eq!(wb.revision, Some(13));
        assert_eq!(wb.entry("jobbing")["state"], "inactive");
        assert!(!dir.path().join(LOCK_DIR).exists());
        // No temp files are left beside the registry.
        let left: Vec<String> = std::fs::read_dir(dir.path().join("projects")).unwrap().filter_map(|e| e.ok()).map(|e| e.file_name().to_string_lossy().to_string()).filter(|n| n.contains("macbolt")).collect();
        assert!(left.is_empty(), "{left:?}");
    }
}
