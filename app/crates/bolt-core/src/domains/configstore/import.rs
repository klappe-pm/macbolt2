//! Import: reads the source tree (never writes it), maps each allowlisted file to rows, and writes them in
//! one transaction. Git is only ever run with `--no-optional-locks`, so it writes nothing either. Files are
//! classified by where they sit, never by name, so nothing here knows a real project, rule or hook.

use super::secrets::{self, pointer_token, Found};
use super::store::{self, Row, Tally};
use crate::domains::config::files::{valid_project_id, Ctx};
use crate::domains::config::matrix::{self, Snapshot};
use crate::util;
use anyhow::{anyhow, Result};
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Map, Value};
use std::collections::{BTreeMap, HashSet};
use std::path::{Path, PathBuf};

/// The largest file the import reads.
const FILE_LIMIT: u64 = 8 * 1024 * 1024;

/// What git (or a walk, outside a repository) says the tree holds.
#[derive(Debug, Clone, Default)]
pub struct Tree {
    pub git: bool,
    pub head: Option<String>,
    pub branch: Option<String>,
    pub dirty: Vec<String>,
    pub files: Vec<String>,
}

fn git(root: &Path, args: &[&str]) -> Option<String> {
    let mut all = vec!["--no-optional-locks"];
    all.extend_from_slice(args);
    let out = util::run("git", &all, Some(root), 60).ok()?;
    out.ok.then_some(out.stdout)
}

/// The tracked files (or every file, outside git), the head, the branch and the changed paths.
pub fn read_tree(root: &Path) -> Result<Tree> {
    let mut tree = Tree::default();
    if root.join(".git").exists() && util::has_tool("git") {
        let list = git(root, &["ls-files", "-z"]).ok_or_else(|| anyhow!("git could not list the files of the source tree"))?;
        tree.git = true;
        tree.files = list.split('\0').filter(|s| !s.is_empty()).map(String::from).collect();
        tree.head = git(root, &["rev-parse", "--verify", "-q", "HEAD"]).map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
        tree.branch = git(root, &["rev-parse", "--abbrev-ref", "HEAD"]).map(|s| s.trim().to_string()).filter(|s| !s.is_empty() && s != "HEAD");
        if let Some(status) = git(root, &["status", "--porcelain=v1", "-z", "--untracked-files=no"]) {
            let mut parts = status.split('\0').filter(|s| !s.is_empty());
            while let Some(entry) = parts.next() {
                if entry.len() > 3 {
                    tree.dirty.push(entry[3..].to_string());
                    if entry.starts_with('R') || entry.starts_with('C') {
                        parts.next();
                    }
                }
            }
        }
    } else {
        for e in walkdir::WalkDir::new(root).follow_links(false).into_iter().filter_entry(|e| {
            let n = e.file_name().to_string_lossy();
            !(e.depth() == 1 && (n == ".git" || n == "local"))
        }) {
            let Ok(e) = e else { continue };
            if e.file_type().is_file() || e.file_type().is_symlink() {
                if let Ok(rel) = e.path().strip_prefix(root) {
                    tree.files.push(rel.to_string_lossy().to_string());
                }
            }
        }
        tree.files.sort();
    }
    tree.dirty.sort();
    Ok(tree)
}

/// How one file is mapped.
#[derive(Debug, Clone, PartialEq)]
pub enum Handler {
    Engine,
    ProjectJson,
    Permissions,
    Components,
    HookRegistrations,
    HookScript { name: String, test: bool },
    ModelsIndex,
    ModelsProvider,
    Matrix,
    Text { kind: &'static str },
    Derived,
    Bundle { kind: &'static str, name: String, rel: String },
    Policy { kind: String },
    ProjectFile { kind: String },
}

#[derive(Debug, Clone)]
pub enum Class {
    Map { kind: &'static str, scope: String, handler: Handler },
    Unmapped { group: String, reason: &'static str },
}

fn stem(name: &str) -> String {
    let n = name.strip_suffix(".test.sh").unwrap_or(name);
    n.rsplit_once('.').map(|(s, _)| s).filter(|s| !s.is_empty()).unwrap_or(n).to_string()
}

fn top_group(path: &str) -> String {
    match path.split_once('/') {
        Some((top, _)) => format!("{top}/"),
        None => "(root files)".into(),
    }
}

/// Where a tree file goes. Only the allowlist is mapped; everything else is counted by its top folder.
pub fn classify(path: &str) -> Class {
    let parts: Vec<&str> = path.split('/').collect();
    let map = |kind: &'static str, scope: &str, handler: Handler| Class::Map { kind, scope: scope.into(), handler };
    let g = "global";
    let ext = path.rsplit_once('.').map(|(_, e)| e).unwrap_or("");
    match parts.as_slice() {
        ["stratarc.toml"] => map("engine", g, Handler::Engine),
        ["project.json"] => map("engine", g, Handler::ProjectJson),
        ["permissions.json"] => map("permissions", g, Handler::Permissions),
        ["components.json"] => map("components", g, Handler::Components),
        ["AGENTS.md"] => map("derived", g, Handler::Derived),
        [".pre-commit-config.yaml"] => map("enforcement", g, Handler::Policy { kind: "pre-commit".into() }),
        ["hooks", "hooks.json"] => map("hooks", g, Handler::HookRegistrations),
        ["hooks", f] if f.ends_with(".sh") => map("hooks", g, Handler::HookScript { name: stem(f), test: f.ends_with(".test.sh") }),
        ["hooks", _dir, ..] if parts.len() >= 3 => map("hooks", g, Handler::Policy { kind: "hook-settings".into() }),
        ["rules", f] if f.ends_with(".md") => map("rules", g, Handler::Text { kind: "rule" }),
        ["rules", f] if f.ends_with(".json") => map("rules", g, Handler::Policy { kind: "rule-tiers".into() }),
        ["models", "index.json"] => map("models", g, Handler::ModelsIndex),
        ["models", f] if f.ends_with(".json") => map("models", g, Handler::ModelsProvider),
        ["skills", name, rest @ ..] if !rest.is_empty() => map("skills", g, Handler::Bundle { kind: "skill", name: name.to_string(), rel: rest.join("/") }),
        ["agents", f] => map("agents", g, Handler::Bundle { kind: "agent", name: stem(f), rel: f.to_string() }),
        ["commands", f] => map("commands", g, Handler::Bundle { kind: "command", name: stem(f), rel: f.to_string() }),
        ["adapters", f] => map("adapters", g, Handler::Bundle { kind: "adapter", name: stem(f), rel: f.to_string() }),
        ["templates", name, rest @ ..] if !rest.is_empty() => map("templates", g, Handler::Bundle { kind: "template", name: name.to_string(), rel: rest.join("/") }),
        ["projects", "registry.json"] => map("projects", g, Handler::Policy { kind: "registry".into() }),
        ["projects", "roots", "control-plane.md"] => map("matrix", g, Handler::Matrix),
        ["projects", "roots", f] if ext == "json" || ext == "toml" => map("projects", g, Handler::Policy { kind: stem(f) }),
        ["projects", "roots", p, rest @ ..] if !rest.is_empty() && valid_project_id(p) => classify_project(p, rest),
        ["ci", f] if ext == "json" || ext == "txt" => map("enforcement", g, Handler::Policy { kind: format!("ci-{}", if ext == "txt" { "list" } else { "settings" }) }),
        ["ci", ..] => Class::Unmapped { group: "ci/".into(), reason: "Check code: run by the tree's own checks, not configuration." },
        ["workbench", "review-policy", ..] => map("governance", g, Handler::Policy { kind: "review-policy".into() }),
        ["workbench", ..] => Class::Unmapped { group: "workbench/".into(), reason: "The workbench app and its notes." },
        _ => Class::Unmapped { group: top_group(path), reason: "Not configuration a runtime receives (documents, scripts, scaffolding, notes)." },
    }
}

fn classify_project(p: &str, rest: &[&str]) -> Class {
    let map = |kind: &'static str, handler: Handler| Class::Map { kind, scope: p.into(), handler };
    let file = rest.join("/");
    let ext = file.rsplit_once('.').map(|(_, e)| e).unwrap_or("");
    match rest {
        ["project.md"] => map("project-texts", Handler::Text { kind: "brief" }),
        [f] if f.ends_with(".md") && f.chars().take_while(|c| *c != '.').all(|c| c.is_ascii_uppercase() || c == '_') => map("project-texts", Handler::Text { kind: "instructions" }),
        ["rules", ..] => map("project-texts", Handler::Text { kind: "rule" }),
        ["skills", name, more @ ..] if !more.is_empty() => map("project-skills", Handler::Bundle { kind: "skill", name: name.to_string(), rel: more.join("/") }),
        [dir @ ("agents" | "commands" | "hooks" | "scripts"), f] => {
            let kind = match *dir {
                "agents" => "agent",
                "commands" => "command",
                "hooks" => "hook",
                _ => "script",
            };
            map("project-bundles", Handler::Bundle { kind, name: stem(f), rel: f.to_string() })
        }
        _ => {
            let kind = match ext {
                "json" | "toml" => "settings",
                _ => "note",
            };
            map("project-files", Handler::ProjectFile { kind: kind.into() })
        }
    }
}

pub(super) fn format_of(path: &str) -> &'static str {
    match path.rsplit_once('.').map(|(_, e)| e.to_ascii_lowercase()).as_deref() {
        Some("json") => "json",
        Some("toml") => "toml",
        Some("yaml") | Some("yml") => "yaml",
        Some("md") => "md",
        _ => "text",
    }
}

/// One file as the store will keep it.
#[derive(Debug, Clone)]
pub struct Source {
    pub origin: &'static str,
    pub path: String,
    pub kind: String,
    pub scope: String,
    pub format: &'static str,
    pub sha256: String,
    pub size: u64,
    pub exec: bool,
    /// The bytes to keep, credentials replaced. `None` for texts kept by reference, derived and withheld files.
    pub frame: Option<Vec<u8>>,
    pub withheld: bool,
}

/// Everything one import would write.
#[derive(Debug, Default)]
pub struct Plan {
    pub root: PathBuf,
    pub tree: Tree,
    pub owner: String,
    pub sources: Vec<Source>,
    pub rows: Vec<Row>,
    pub unmapped: BTreeMap<String, (usize, String)>,
    pub notes: Vec<String>,
    pub scopes: Value,
    /// Rule bodies from shared-components/rules, kept as blobs.
    pub bodies: Vec<Vec<u8>>,
    /// Where shared-components/rules was read from (`setting`, `checkout`, `worktree`, `env`), when it was. When
    /// it was not, the import leaves the store's rules and their sources as they are.
    pub rules_via: Option<&'static str>,
}

impl Plan {
    fn unmapped(&mut self, group: &str, reason: &str) {
        let e = self.unmapped.entry(group.to_string()).or_insert((0, reason.to_string()));
        e.0 += 1;
    }

    fn push(&mut self, mut row: Row, src: usize, pointer: &str, ord: &mut i64) {
        row.source = Some(src);
        row.pointer = Some(pointer.to_string());
        row.ord = *ord;
        *ord += 1;
        self.rows.push(row);
    }

    pub fn by_kind(&self) -> BTreeMap<&'static str, usize> {
        let mut out = BTreeMap::new();
        for r in &self.rows {
            *out.entry(r.table).or_insert(0) += 1;
        }
        out
    }

    pub fn unmapped_json(&self) -> Value {
        Value::Array(self.unmapped.iter().map(|(loc, (n, why))| json!({ "location": loc, "count": n, "reason": why })).collect())
    }

    pub fn credential_counts(&self) -> Value {
        let creds: Vec<&Row> = self.rows.iter().filter(|r| r.table == "credentials").collect();
        let flagged = creds.iter().filter(|r| r.cols.get("flagged") == Some(&json!(1))).count();
        json!({ "total": creds.len(), "references": creds.len() - flagged, "flagged": flagged })
    }
}

/// Where the shared instruction documents (its Markdown files) are: `BOLT_INSTRUCTIONS_SOURCE` (empty: none), the
/// `sharedInstructions` setting, else the usual checkout.
pub fn instructions_root() -> Option<PathBuf> {
    if let Ok(p) = std::env::var("BOLT_INSTRUCTIONS_SOURCE") {
        return (!p.is_empty()).then(|| PathBuf::from(p)).filter(|p| p.is_dir());
    }
    if let Some(p) = util::settings().get("sharedInstructions").and_then(|v| v.as_str()) {
        return Some(util::expand(p)).filter(|p| p.is_dir());
    }
    Some(util::home().join("projects/shared-components/instructions")).filter(|p| p.is_dir())
}

/// Reads a regular file (never through a link) within the size limit.
pub(super) fn read_file(path: &Path) -> std::result::Result<(Vec<u8>, bool), &'static str> {
    let meta = std::fs::symlink_metadata(path).map_err(|_| "Tracked but missing from the working tree.")?;
    if meta.file_type().is_symlink() {
        return Err("A link: not followed.");
    }
    if !meta.is_file() {
        return Err("Not a regular file.");
    }
    if meta.len() > FILE_LIMIT {
        return Err("Larger than the import reads.");
    }
    #[cfg(unix)]
    let exec = std::os::unix::fs::PermissionsExt::mode(&meta.permissions()) & 0o111 != 0;
    #[cfg(not(unix))]
    let exec = false;
    std::fs::read(path).map(|b| (b, exec)).map_err(|_| "Could not be read.")
}

pub fn parse(format: &str, bytes: &[u8]) -> Option<Value> {
    let text = std::str::from_utf8(bytes).ok()?;
    match format {
        "json" => serde_json::from_str(text).ok(),
        "toml" => toml::from_str::<toml::Value>(text).ok().and_then(|v| serde_json::to_value(v).ok()),
        _ => None,
    }
}

/// Builds the plan: reads and maps every allowlisted file. Writes nothing.
pub fn plan(ctx: &Ctx, owner: &str) -> Result<Plan> {
    let tree = read_tree(&ctx.root)?;
    let mut plan = Plan { root: ctx.root.clone(), owner: owner.to_string(), ..Default::default() };
    let mut hook_parts: BTreeMap<String, (Option<usize>, Option<usize>)> = BTreeMap::new();
    let mut bundles: BTreeMap<(String, &'static str, String), usize> = BTreeMap::new();
    let mut folders: Vec<String> = Vec::new();
    let mut parsed_docs: BTreeMap<String, Value> = BTreeMap::new();
    let mut snapshot: Option<(usize, Snapshot)> = None;
    for path in tree.files.clone() {
        let (kind, scope, handler) = match classify(&path) {
            Class::Unmapped { group, reason } => {
                plan.unmapped(&group, reason);
                continue;
            }
            Class::Map { kind, scope, handler } => (kind, scope, handler),
        };
        let (bytes, exec) = match read_file(&ctx.root.join(&path)) {
            Ok(b) => b,
            Err(reason) => {
                plan.unmapped(&top_group(&path), reason);
                continue;
            }
        };
        if scope != "global" && !folders.contains(&scope) {
            folders.push(scope.clone());
        }
        let idx = add_source(&mut plan, "tree", &path, kind, &scope, &handler, bytes, exec, &mut parsed_docs);
        match &handler {
            Handler::HookScript { name, test } => {
                let e = hook_parts.entry(name.clone()).or_default();
                if *test { e.1 = Some(idx) } else { e.0 = Some(idx) }
            }
            Handler::Bundle { kind: bk, name, .. } => {
                bundles.entry((scope.clone(), bk, name.clone())).or_insert(idx);
            }
            Handler::Matrix => {
                if let Some(text) = plan.sources[idx].frame.as_ref().and_then(|b| String::from_utf8(b.clone()).ok()) {
                    match matrix::snapshot(&text) {
                        Ok(s) => snapshot = Some((idx, s)),
                        Err(e) => plan.notes.push(format!("The delivery matrix could not be read: {e}")),
                    }
                } else {
                    plan.notes.push("The delivery matrix is withheld, so its options are not mapped.".into());
                }
            }
            _ => {}
        }
        map_rows(&mut plan, idx, &handler, parsed_docs.get(&path).cloned());
    }
    // Hooks: one row per script, with its test beside it.
    for (name, (script, test)) in &hook_parts {
        let Some(src) = script.or(*test) else { continue };
        let blob_of = |i: Option<usize>, plan: &Plan| i.and_then(|i| plan.sources[i].frame.as_ref().map(|b| store::sha_hex(b)));
        let path_of = |i: Option<usize>, plan: &Plan| i.map(|i| plan.sources[i].path.clone());
        let row = Row::new("hooks", "global", name)
            .col("name", name.as_str())
            .col("script_blob", blob_of(*script, &plan))
            .col("test_blob", blob_of(*test, &plan))
            .col("script_path", path_of(*script, &plan))
            .col("test_path", path_of(*test, &plan));
        let mut ord = 0;
        plan.push(row, src, "", &mut ord);
    }
    for ((scope, kind, name), src) in &bundles {
        let mut ord = 0;
        let row = Row::new("bundles", scope, &format!("{kind}/{name}")).col("kind", *kind).col("name", name.as_str());
        plan.push(row, *src, "", &mut ord);
    }
    if let Some((idx, snap)) = &snapshot {
        map_matrix(&mut plan, *idx, snap);
    }
    map_scopes(&mut plan, &folders, &parsed_docs, snapshot.as_ref().map(|s| &s.1));
    if let Some(root) = instructions_root() {
        add_instructions(&mut plan, &root);
    }
    super::rules::add_to_plan(&mut plan);
    if plan.owner == "tree" {
        plan.notes.push("Rule text comes from the source tree's rule files (the switch is set to tree); shared-components/rules is imported for comparison.".into());
    }
    plan.tree = tree;
    Ok(plan)
}

#[allow(clippy::too_many_arguments)]
fn add_source(plan: &mut Plan, origin: &'static str, path: &str, kind: &str, scope: &str, handler: &Handler, bytes: Vec<u8>, exec: bool, parsed: &mut BTreeMap<String, Value>) -> usize {
    let format = format_of(path);
    let sha256 = store::sha_hex(&bytes);
    let size = bytes.len() as u64;
    let idx = plan.sources.len();
    let mut source = Source { origin, path: path.into(), kind: kind.into(), scope: scope.into(), format, sha256, size, exec, frame: None, withheld: false };
    let mut found: Vec<Found> = Vec::new();
    match handler {
        // The tree's rule text is kept as a reference and a hash: the store's own rule text comes from
        // shared-components/rules (`super::rules`).
        Handler::Text { .. } | Handler::Derived => {}
        _ => {
            let mut doc = if matches!(handler, Handler::Bundle { .. } | Handler::HookScript { .. } | Handler::Matrix) { None } else { parse(format, &bytes) };
            if let Some(d) = doc.as_mut() {
                found = secrets::scan_value(origin, path, d);
                let text = String::from_utf8_lossy(&bytes);
                match secrets::redact_text(&text, &found) {
                    // Still looks secret once every string literal is a reference (a number, a key that is
                    // not a string): the whole file is kept as a hash only, and none of its values is mapped.
                    Some(red) if secrets::residual_secret(&red) => {
                        source.withheld = true;
                        found.clear();
                        doc = None;
                    }
                    Some(red) => source.frame = Some(red.into_bytes()),
                    None => source.withheld = true,
                }
                if let Some(d) = doc.as_ref() {
                    parsed.insert(path.to_string(), d.clone());
                }
            } else if secrets::text_withheld(&bytes) {
                source.withheld = true;
            } else {
                source.frame = Some(bytes);
            }
        }
    }
    if source.withheld {
        source.frame = None;
        let id = secrets::cred_id(origin, path, "");
        let row = Row::new("credentials", scope, &id)
            .col("name", Value::Null)
            .col("form", "file")
            .col("reference", Value::Null)
            .col("table_name", "sources")
            .col("row_key", path)
            .col("flagged", 1)
            .col("reason", "The file's text looks like it holds a credential, so the store keeps its hash only.");
        let mut ord = 0;
        plan.sources.push(source);
        plan.push(row, idx, "", &mut ord);
        return idx;
    }
    plan.sources.push(source);
    let mut ord = 0;
    for f in found {
        let row = Row::new("credentials", scope, &f.id)
            .col("name", f.name.as_str())
            .col("form", f.form)
            .col("reference", f.reference.clone())
            .col("table_name", Value::Null)
            .col("row_key", path)
            .col("flagged", f.flagged as i64)
            .col("reason", f.reason.clone());
        plan.push(row, idx, &f.pointer, &mut ord);
    }
    idx
}

fn s(v: &Value, k: &str) -> Value {
    v.get(k).filter(|x| x.is_string()).cloned().unwrap_or(Value::Null)
}

/// A key not used yet in this table and scope: the natural key, with `#2`, `#3` when it repeats.
fn unique_key(plan: &Plan, table: &str, scope: &str, key: String) -> String {
    let taken = |k: &str| plan.rows.iter().any(|r| r.table == table && r.scope == scope && r.key == k);
    if !taken(&key) {
        return key;
    }
    (2..).map(|n| format!("{key}#{n}")).find(|k| !taken(k)).unwrap()
}

fn map_rows(plan: &mut Plan, idx: usize, handler: &Handler, doc: Option<Value>) {
    let src = plan.sources[idx].clone();
    let scope = src.scope.clone();
    let mut ord = 0i64;
    let mut mapped: Vec<String> = Vec::new();
    match (handler, doc) {
        (Handler::Engine, Some(Value::Object(d))) => {
            for (k, v) in &d {
                if k == "runtimes" && v.is_object() {
                    for (name, rt) in v.as_object().unwrap() {
                        let p = format!("/runtimes/{}", pointer_token(name));
                        let mut row = Row::new("runtimes", &scope, name)
                            .col("name", name.as_str())
                            .col("enabled", rt.get("enabled").and_then(|e| e.as_bool()).map(|b| b as i64))
                            .col("target", s(rt, "target"))
                            .col("adapter", s(rt, "adapter"))
                            .col("adapter_source_id", Value::Null);
                        row.value = Some(rt.clone());
                        plan.push(row, idx, &p, &mut ord);
                        mapped.push(p);
                    }
                } else {
                    let p = format!("/{}", pointer_token(k));
                    let mut row = Row::new("engine_settings", &scope, &format!("stratarc/{k}")).col("section", "stratarc").col("name", k.as_str());
                    row.value = Some(v.clone());
                    plan.push(row, idx, &p, &mut ord);
                    mapped.push(p);
                }
            }
        }
        (Handler::ProjectJson, Some(Value::Object(d))) => {
            for (k, v) in &d {
                let p = format!("/{}", pointer_token(k));
                let mut row = Row::new("engine_settings", &scope, &format!("project/{k}")).col("section", "project").col("name", k.as_str());
                row.value = Some(v.clone());
                plan.push(row, idx, &p, &mut ord);
                mapped.push(p);
            }
        }
        (Handler::Permissions, Some(Value::Object(d))) => {
            for (k, v) in &d {
                let entries = v.as_array().filter(|a| a.iter().all(|x| x.is_string()));
                match entries {
                    Some(list) => {
                        for (i, e) in list.iter().enumerate() {
                            let p = format!("/{}/{i}", pointer_token(k));
                            let key = unique_key(plan, "permission_entries", &scope, format!("{k}|{}", e.as_str().unwrap()));
                            let mut row = Row::new("permission_entries", &scope, &key).col("list", k.as_str()).col("entry", e.clone());
                            row.value = Some(e.clone());
                            plan.push(row, idx, &p, &mut ord);
                            mapped.push(p);
                        }
                    }
                    None => {
                        let p = format!("/{}", pointer_token(k));
                        let mut row = Row::new("permission_settings", &scope, k).col("name", k.as_str());
                        row.value = Some(v.clone());
                        plan.push(row, idx, &p, &mut ord);
                        mapped.push(p);
                    }
                }
            }
        }
        (Handler::Components, Some(Value::Object(d))) => {
            for (k, v) in &d {
                if k == "runtime_settings" {
                    for (rt, settings) in v.as_object().into_iter().flatten() {
                        for (name, value) in settings.as_object().into_iter().flatten() {
                            let p = format!("/runtime_settings/{}/{}", pointer_token(rt), pointer_token(name));
                            let mut row = Row::new("runtime_settings", &scope, &format!("{rt}/{name}")).col("runtime", rt.as_str()).col("name", name.as_str());
                            row.value = Some(value.clone());
                            plan.push(row, idx, &p, &mut ord);
                            mapped.push(p);
                        }
                    }
                } else if let Some(list) = v.as_array().filter(|a| !a.is_empty() && a.iter().all(|x| x.get("name").and_then(|n| n.as_str()).is_some())) {
                    for (i, item) in list.iter().enumerate() {
                        let name = item["name"].as_str().unwrap();
                        let p = format!("/{}/{i}", pointer_token(k));
                        let key = unique_key(plan, "components", &scope, format!("{k}/{name}"));
                        let mut row = Row::new("components", &scope, &key)
                            .col("kind", k.as_str())
                            .col("name", name)
                            .col("owner", s(item, "owner"))
                            .col("wanted", item.get("wanted").and_then(|w| w.as_bool()).map(|b| b as i64))
                            .col("runtimes_json", item.get("runtimes").map(|r| r.to_string()));
                        row.value = Some(item.clone());
                        plan.push(row, idx, &p, &mut ord);
                        mapped.push(p);
                    }
                }
            }
        }
        (Handler::HookRegistrations, Some(Value::Object(d))) => {
            for (event, groups) in &d {
                for (gi, group) in groups.as_array().into_iter().flatten().enumerate() {
                    let matcher = group.get("matcher").and_then(|m| m.as_str()).unwrap_or("");
                    for (hi, h) in group.get("hooks").and_then(|h| h.as_array()).into_iter().flatten().enumerate() {
                        let p = format!("/{}/{gi}/hooks/{hi}", pointer_token(event));
                        let command = h.get("command").and_then(|c| c.as_str()).unwrap_or("");
                        let key = unique_key(plan, "hook_registrations", &scope, format!("{event}|{matcher}|{command}"));
                        let mut row = Row::new("hook_registrations", &scope, &key)
                            .col("event", event.as_str())
                            .col("matcher", matcher)
                            .col("type", s(h, "type"))
                            .col("command", command)
                            .col("timeout", h.get("timeout").and_then(|t| t.as_i64()));
                        row.value = Some(h.clone());
                        plan.push(row, idx, &p, &mut ord);
                        mapped.push(p);
                    }
                }
            }
        }
        (Handler::ModelsProvider, Some(d)) => {
            let provider = d.get("provider").and_then(|p| p.as_str()).map(String::from).unwrap_or_else(|| stem(src.path.rsplit('/').next().unwrap_or("")));
            for (i, m) in d.get("models").and_then(|m| m.as_array()).into_iter().flatten().enumerate() {
                let id = ["model_id", "id", "name"].iter().find_map(|k| m.get(*k).and_then(|v| v.as_str())).unwrap_or("").to_string();
                let p = format!("/models/{i}");
                let key = unique_key(plan, "models", &scope, format!("{provider}/{id}"));
                let mut row = Row::new("models", &scope, &key).col("model_id", id.as_str()).col("provider", provider.as_str()).col("origin", "provider");
                row.value = Some(m.clone());
                plan.push(row, idx, &p, &mut ord);
                mapped.push(p);
            }
            map_whole_if_unmapped(plan, idx, &mapped, &d);
        }
        (Handler::ModelsIndex, Some(d)) => {
            for (k, m) in d.get("models").and_then(|m| m.as_object()).into_iter().flatten() {
                let p = format!("/models/{}", pointer_token(k));
                let mut row = Row::new("models", &scope, &format!("index:{k}"))
                    .col("model_id", s(m, "model_id"))
                    .col("provider", s(m, "provider"))
                    .col("origin", "index");
                row.value = Some(m.clone());
                plan.push(row, idx, &p, &mut ord);
                mapped.push(p);
            }
            for (alias, ids) in d.get("aliases").and_then(|m| m.as_object()).into_iter().flatten() {
                let p = format!("/aliases/{}", pointer_token(alias));
                let mut row = Row::new("model_aliases", &scope, alias).col("alias", alias.as_str()).col("model_ids_json", ids.to_string());
                row.value = Some(ids.clone());
                plan.push(row, idx, &p, &mut ord);
                mapped.push(p);
            }
        }
        (Handler::Text { .. } | Handler::Derived, _) if src.origin == "tree" => {
            let kind = match handler {
                Handler::Text { kind } => *kind,
                _ => "derived",
            };
            let row = Row::new("texts", &scope, &format!("tree:{}", src.path))
                .col("kind", kind)
                .col("origin", "tree")
                .col("path", src.path.as_str())
                .col("text_sha", src.sha256.as_str())
                .col("size", src.size as i64)
                .col("body_sha", Value::Null);
            plan.push(row, idx, "", &mut ord);
        }
        (Handler::Bundle { kind, name, rel }, _) => {
            let row = Row::new("bundle_files", &scope, &format!("{kind}/{name}/{rel}"))
                .col("bundle_key", format!("{kind}/{name}"))
                .col("rel_path", rel.as_str())
                .col("blob_sha", src.frame.as_ref().map(|b| store::sha_hex(b)))
                .col("exec", src.exec as i64)
                .col("withheld", src.withheld as i64);
            plan.push(row, idx, "", &mut ord);
        }
        (Handler::Policy { kind }, doc) => {
            let mut row = Row::new("policies", &scope, &src.path).col("kind", kind.as_str()).col("format", src.format);
            row.value = doc;
            plan.push(row, idx, "", &mut ord);
        }
        (Handler::ProjectFile { kind }, doc) => {
            let rel = src.path.splitn(4, '/').nth(3).unwrap_or(&src.path).to_string();
            let mut row = Row::new("project_files", &scope, &rel).col("rel_path", rel.as_str()).col("kind", kind.as_str()).col("format", src.format);
            row.value = doc;
            plan.push(row, idx, "", &mut ord);
        }
        (Handler::Engine | Handler::ProjectJson | Handler::Permissions | Handler::Components | Handler::HookRegistrations | Handler::ModelsIndex, None) => {
            plan.notes.push(format!("{} could not be parsed; it is kept as its frame only.", src.path));
            let row = Row::new("policies", &scope, &src.path).col("kind", "unparsed").col("format", src.format);
            plan.push(row, idx, "", &mut ord);
        }
        _ => {}
    }
    if !mapped.is_empty() {
        if let Some(doc) = parse_frame(&plan.sources[idx]) {
            let mut row = Row::new("documents", &scope, &src.path).col("format", src.format);
            row.value = Some(skeleton(&doc, &mapped));
            plan.push(row, idx, "", &mut ord);
        }
    }
}

/// A provider file whose models are not a list is kept whole.
fn map_whole_if_unmapped(plan: &mut Plan, idx: usize, mapped: &[String], d: &Value) {
    if mapped.is_empty() {
        let src = plan.sources[idx].clone();
        let mut row = Row::new("policies", &src.scope, &src.path).col("kind", "models").col("format", src.format);
        row.value = Some(d.clone());
        let mut ord = 0;
        plan.push(row, idx, "", &mut ord);
    }
}

/// The parsed frame (credentials already references).
fn parse_frame(src: &Source) -> Option<Value> {
    src.frame.as_ref().and_then(|b| parse(src.format, b))
}

pub fn split_pointer(p: &str) -> Vec<String> {
    p.split('/').skip(1).map(|t| t.replace("~1", "/").replace("~0", "~")).collect()
}

/// The document with every mapped node taken out: array elements removed, object members left as
/// `null` so the key order stays. The rows render fills it back.
pub fn skeleton(doc: &Value, mapped: &[String]) -> Value {
    let mut out = doc.clone();
    let mut removals: BTreeMap<Vec<String>, Vec<usize>> = BTreeMap::new();
    for p in mapped {
        let tokens = split_pointer(p);
        let Some((last, parent)) = tokens.split_last() else { continue };
        let Some(node) = navigate(&mut out, parent) else { continue };
        match node {
            Value::Array(_) => {
                if let Ok(i) = last.parse::<usize>() {
                    removals.entry(parent.to_vec()).or_default().push(i);
                }
            }
            Value::Object(m) => {
                if let Some(v) = m.get_mut(last) {
                    *v = Value::Null;
                }
            }
            _ => {}
        }
    }
    for (parent, mut idx) in removals {
        if let Some(Value::Array(a)) = navigate(&mut out, &parent) {
            idx.sort_unstable();
            for i in idx.into_iter().rev() {
                if i < a.len() {
                    a.remove(i);
                }
            }
        }
    }
    out
}

pub fn navigate<'a>(v: &'a mut Value, tokens: &[String]) -> Option<&'a mut Value> {
    let mut cur = v;
    for t in tokens {
        cur = match cur {
            Value::Object(m) => m.get_mut(t)?,
            Value::Array(a) => a.get_mut(t.parse::<usize>().ok()?)?,
            _ => return None,
        };
    }
    Some(cur)
}

/// The matrix as one canonical value: sections with their columns and option rows, and the project table.
pub fn snapshot_json(snap: &Snapshot) -> Value {
    json!({
        "sections": snap.sections.iter().map(|s| json!({
            "id": s.id, "columns": s.columns,
            "rows": s.rows.iter().map(|r| json!({ "option": r.option, "source": r.source, "tier": r.tier, "values": r.values })).collect::<Vec<_>>(),
        })).collect::<Vec<_>>(),
        "projects": snap.projects.iter().map(|p| json!({ "project": p.project, "status": p.status, "origin": p.origin })).collect::<Vec<_>>(),
    })
}

/// Section headers and the project table are `options` rows of kind `@section` and `@project`: an `@` never
/// starts an option's own kind (the part before its colon).
fn map_matrix(plan: &mut Plan, idx: usize, snap: &Snapshot) {
    let mut ord = 0i64;
    for s in &snap.sections {
        let mut row = Row::new("options", "global", &format!("section:{}", s.id)).col("section", s.id.as_str()).col("kind", "@section").col("name", s.id.as_str());
        row.value = Some(json!({ "columns": s.columns }));
        plan.push(row, idx, &format!("matrix:{}", s.id), &mut ord);
        for r in &s.rows {
            let key = unique_key(plan, "options", "global", format!("{}|{}", s.id, r.option));
            let kind = r.option.split_once(':').map(|(k, _)| k).unwrap_or("");
            let row = Row::new("options", "global", &key)
                .col("section", s.id.as_str())
                .col("kind", kind)
                .col("name", r.name())
                .col("tier", r.tier.as_str())
                .col("source_path", r.source.clone());
            let mut row = row;
            row.value = Some(json!({ "option": r.option }));
            plan.push(row, idx, &format!("matrix:{}", s.id), &mut ord);
            for (column, on) in &r.values {
                let row = Row::new("deliveries", "global", &format!("{key}|{column}")).col("option_key", key.as_str()).col("scope_ref", column.as_str()).col("enabled", *on as i64);
                plan.push(row, idx, &format!("matrix:{}", s.id), &mut ord);
            }
        }
    }
    for p in &snap.projects {
        let mut row = Row::new("options", "global", &format!("project:{}", p.project)).col("section", "@projects").col("kind", "@project").col("name", p.project.as_str());
        row.value = Some(json!({ "status": p.status, "origin": p.origin }));
        plan.push(row, idx, "matrix:projects", &mut ord);
    }
}

/// The projects, from the four places that list them, side by side. Disagreement is a report, not an error.
fn map_scopes(plan: &mut Plan, folders: &[String], docs: &BTreeMap<String, Value>, snap: Option<&Snapshot>) {
    let registry: Vec<(String, Value, Value)> = docs
        .get("projects/registry.json")
        .and_then(|d| d.get("projects"))
        .and_then(|p| p.as_array())
        .into_iter()
        .flatten()
        .filter_map(|p| Some((p.get("id")?.as_str()?.to_string(), s(p, "name"), s(p, "state"))))
        .collect();
    let remotes: Vec<String> = docs.get("projects/roots/remotes.json").and_then(|d| d.as_object()).map(|m| m.keys().cloned().collect()).unwrap_or_default();
    let mut matrix_ids: Vec<String> = Vec::new();
    if let Some(snap) = snap {
        for sec in &snap.sections {
            for c in &sec.columns {
                if c != "global" && !matrix_ids.contains(c) {
                    matrix_ids.push(c.clone());
                }
            }
        }
        for p in &snap.projects {
            if !matrix_ids.contains(&p.project) {
                matrix_ids.push(p.project.clone());
            }
        }
    }
    let mut all: Vec<String> = Vec::new();
    for id in folders.iter().chain(registry.iter().map(|r| &r.0)).chain(remotes.iter()).chain(matrix_ids.iter()) {
        if !all.contains(id) {
            all.push(id.clone());
        }
    }
    let mut in_all = 0;
    for (i, id) in all.iter().enumerate() {
        let reg = registry.iter().find(|r| &r.0 == id);
        let row_m = snap.and_then(|s| s.projects.iter().find(|p| &p.project == id));
        let (f, r, m, x) = (folders.contains(id), reg.is_some(), remotes.contains(id), matrix_ids.contains(id));
        in_all += (f && r && m && x) as usize;
        let mut row = Row::new("scopes", "global", id)
            .col("name", reg.map(|r| r.1.clone()).unwrap_or(Value::Null))
            .col("status", row_m.map(|p| p.status.clone()))
            .col("origin", row_m.map(|p| p.origin.clone()))
            .col("in_matrix", x as i64)
            .col("in_registry", r as i64)
            .col("in_remotes", m as i64)
            .col("has_folder", f as i64)
            .col("registry_state", reg.map(|r| r.2.clone()).unwrap_or(Value::Null));
        row.ord = i as i64;
        plan.rows.push(row);
    }
    plan.scopes = json!({
        "total": all.len(), "folders": folders.len(), "registry": registry.len(), "remotes": remotes.len(), "matrix": matrix_ids.len(),
        "inAllFour": in_all, "mismatched": all.len() - in_all,
    });
}

fn add_instructions(plan: &mut Plan, root: &Path) {
    let mut files: Vec<PathBuf> = walkdir::WalkDir::new(root)
        .follow_links(false)
        .into_iter()
        .filter_entry(|e| e.depth() == 0 || !(e.file_name().to_string_lossy().starts_with('.') || e.file_name() == "node_modules"))
        .filter_map(|e| e.ok())
        .filter(|e| e.file_type().is_file() && e.path().extension().is_some_and(|x| x.eq_ignore_ascii_case("md")))
        .map(|e| e.into_path())
        .collect();
    files.sort();
    for f in files {
        let Ok(rel) = f.strip_prefix(root) else { continue };
        let rel = rel.to_string_lossy().to_string();
        let Ok((bytes, exec)) = read_file(&f) else {
            plan.unmapped("instructions/", "Could not be read.");
            continue;
        };
        let idx = plan.sources.len();
        let sha = store::sha_hex(&bytes);
        plan.sources.push(Source { origin: "instructions", path: rel.clone(), kind: "instructions".into(), scope: "global".into(), format: format_of(&rel), sha256: sha.clone(), size: bytes.len() as u64, exec, frame: None, withheld: false });
        let row = Row::new("texts", "global", &format!("instructions:{rel}"))
            .col("kind", "instructions")
            .col("origin", "instructions")
            .col("path", rel.as_str())
            .col("text_sha", sha.as_str())
            .col("size", bytes.len() as i64)
            .col("body_sha", Value::Null);
        let mut ord = 0;
        plan.push(row, idx, "", &mut ord);
    }
}

/// The import's answer and what it wrote.
pub struct Applied {
    pub import_id: i64,
    pub totals: Tally,
    pub by_kind: BTreeMap<String, Tally>,
    /// Rules edited in MacBolt and not yet in shared-components/rules, which the import kept as they are.
    pub kept_edits: usize,
}

/// Writes the plan in one transaction: sources, blobs, rows (with revisions), deletions, the import record.
pub fn apply(conn: &mut Connection, plan: &Plan) -> Result<Applied> {
    let at = store::now();
    let tx = conn.transaction()?;
    tx.execute(
        "INSERT INTO imports (started_at, source_root, source_head, dirty_paths, status) VALUES (?1, ?2, ?3, ?4, 'running')",
        params![at, plan.root.to_string_lossy(), plan.tree.head, serde_json::to_string(&plan.tree.dirty)?],
    )?;
    let import_id = tx.last_insert_rowid();
    let mut ids: Vec<i64> = Vec::with_capacity(plan.sources.len());
    let mut seen_sources: HashSet<(String, String)> = HashSet::new();
    for s in &plan.sources {
        let frame_sha = match &s.frame {
            Some(b) => Some(store::put_blob(&tx, b)?),
            None => None,
        };
        let existing: Option<i64> = tx.query_row("SELECT id FROM sources WHERE origin = ?1 AND path = ?2", params![s.origin, s.path], |r| r.get(0)).optional()?;
        let id = match existing {
            Some(id) => {
                tx.execute(
                    "UPDATE sources SET kind = ?1, scope = ?2, format = ?3, sha256 = ?4, size = ?5, exec = ?6, frame_sha = ?7, withheld = ?8, last_import_id = ?9, deleted_at = NULL WHERE id = ?10",
                    params![s.kind, s.scope, s.format, s.sha256, s.size as i64, s.exec as i64, frame_sha, s.withheld as i64, import_id, id],
                )?;
                id
            }
            None => {
                tx.execute(
                    "INSERT INTO sources (origin, path, kind, scope, format, sha256, size, exec, frame_sha, withheld, last_import_id) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
                    params![s.origin, s.path, s.kind, s.scope, s.format, s.sha256, s.size as i64, s.exec as i64, frame_sha, s.withheld as i64, import_id],
                )?;
                tx.last_insert_rowid()
            }
        };
        seen_sources.insert((s.origin.to_string(), s.path.clone()));
        ids.push(id);
    }
    for body in &plan.bodies {
        store::put_blob(&tx, body)?;
    }
    {
        let live: Vec<(i64, String, String)> = {
            let mut st = tx.prepare("SELECT id, origin, path FROM sources WHERE deleted_at IS NULL")?;
            let v = st.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?.collect::<rusqlite::Result<Vec<_>>>()?;
            v
        };
        for (id, origin, path) in live {
            // Rules not read this time (shared-components/rules not found) stay as they are.
            if origin == "rules" && plan.rules_via.is_none() {
                continue;
            }
            if !seen_sources.contains(&(origin, path)) {
                tx.execute("UPDATE sources SET deleted_at = ?1 WHERE id = ?2", params![at, id])?;
            }
        }
    }
    let mut by_kind: BTreeMap<String, Tally> = BTreeMap::new();
    let mut seen: BTreeMap<&str, HashSet<(String, String)>> = BTreeMap::new();
    // A rule saved in MacBolt and not yet in shared-components/rules as it is saved stays as it is: the store
    // owns rule text, and an import must not undo an edit (docs/config-store.md, "Editing rules").
    let edited = super::rules::edited_keys(&tx)?;
    let mut kept_edits = 0;
    for row in &plan.rows {
        if row.table == "rules" && edited.contains(&row.key) && !super::rules::import_matches_edit(&tx, row)? {
            kept_edits += 1;
            seen.entry(row.table).or_default().insert((row.scope.clone(), row.key.clone()));
            continue;
        }
        let (sid, spath) = match row.source {
            Some(i) => (Some(ids[i]), Some(format!("{}:{}", plan.sources[i].origin, plan.sources[i].path))),
            None => (None, None),
        };
        let tally = by_kind.entry(row.table.to_string()).or_default();
        store::upsert(&tx, row, sid, spath.as_deref(), import_id, &at, tally)?;
        seen.entry(row.table).or_default().insert((row.scope.clone(), row.key.clone()));
    }
    for key in &edited {
        let mine = seen.entry("rules").or_default();
        if !mine.contains(&("global".to_string(), key.clone())) {
            mine.insert(("global".to_string(), key.clone()));
            kept_edits += 1;
        }
    }
    if plan.rules_via.is_none() {
        // The rules' own `policies` row (retired.json) stays too.
        let mut st = tx.prepare("SELECT scope, key FROM policies WHERE deleted_at IS NULL AND key LIKE 'rules:%'")?;
        let kept = st.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?.collect::<rusqlite::Result<Vec<_>>>()?;
        seen.entry("policies").or_default().extend(kept);
    }
    for k in store::KINDS.iter() {
        if k.table == "rules" && plan.rules_via.is_none() {
            by_kind.entry(k.table.clone()).or_default();
            continue;
        }
        let empty = HashSet::new();
        let tally = by_kind.entry(k.table.clone()).or_default();
        store::remove_unseen(&tx, &k.table, seen.get(k.table.as_str()).unwrap_or(&empty), import_id, &at, tally)?;
    }
    for (loc, (n, why)) in &plan.unmapped {
        tx.execute("INSERT INTO unmapped (import_id, location, count, reason) VALUES (?1, ?2, ?3, ?4)", params![import_id, loc, *n as i64, why])?;
    }
    let mut totals = Tally::default();
    for t in by_kind.values() {
        totals.added += t.added;
        totals.changed += t.changed;
        totals.unchanged += t.unchanged;
        totals.removed += t.removed;
    }
    let counts: Map<String, Value> = by_kind.iter().map(|(k, t)| (k.clone(), json!(t))).collect();
    tx.execute(
        "UPDATE imports SET finished_at = ?1, counts_json = ?2, unmapped_json = ?3, status = 'ok' WHERE id = ?4",
        params![store::now(), Value::Object(counts).to_string(), plan.unmapped_json().to_string(), import_id],
    )?;
    tx.commit()?;
    Ok(Applied { import_id, totals, by_kind, kept_edits })
}
