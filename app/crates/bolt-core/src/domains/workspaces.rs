//! workspaces: saved arrangements of the MacBolt window itself (context, sidebar, split sizes, table columns,
//! the screen to open). Saved in `data_dir()/ui/workspaces.json`. Not the `spaces` domain (what opens for a
//! project) nor the SwiftUI app's `workspaces.json` (per-project plans), which this module never touches.
//!
//! The layout is the page's: kept as opaque JSON, checked only to be an object of a sane size, handed back whole.
//! `last` is the workspace saved most recently; nothing else records which one the window shows.

use crate::util::{self, Preview};
use anyhow::{anyhow, bail, Result};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::PathBuf;

pub fn dispatch(cmd: &str, args: &Value) -> Option<Result<Value>> {
    let run = |f: fn(&Env, &Value) -> Result<Value>| Some(f(&Env::real(), args));
    match cmd {
        "workspaces.list" => run(list),
        "workspaces.get" => run(get),
        "workspaces.save" => run(save),
        "workspaces.rename" => run(rename),
        "workspaces.duplicate" => run(duplicate),
        "workspaces.delete" => run(delete),
        _ => None,
    }
}

// ---------- Model ----------

/// The most bytes a layout may take once serialised. A real one is a few hundred.
const LAYOUT_LIMIT: usize = 256 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Workspace {
    pub id: String,
    pub name: String,
    /// The page's `Layout`, kept as it was given.
    pub layout: Value,
    pub created: String,
    pub updated: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
struct Store {
    version: u32,
    workspaces: Vec<Workspace>,
    /// The workspace saved most recently; the one to open with.
    last: Option<String>,
}

/// Where the store lives. Tests build their own so they never touch the real data folder.
pub(crate) struct Env {
    dir: PathBuf,
}

impl Env {
    fn real() -> Env {
        Env { dir: util::data_dir() }
    }
    fn store_file(&self) -> PathBuf {
        self.dir.join("ui/workspaces.json")
    }
    fn load(&self) -> Result<Store> {
        let file = self.store_file();
        if !file.exists() {
            return Ok(Store { version: 1, ..Default::default() });
        }
        util::read_json(&file)
    }
    fn write(&self, store: &Store) -> Result<()> {
        util::write_private(&self.store_file(), serde_json::to_string_pretty(store)?.as_bytes())
    }
}

fn now() -> String {
    chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, true)
}

/// An id from the name, with a number when one like it is taken: `w-launch-week`, `w-launch-week-2`.
fn fresh_id(store: &Store, name: &str) -> String {
    let base = format!("w-{}", util::slug(name).chars().take(40).collect::<String>());
    let taken = |id: &str| store.workspaces.iter().any(|w| w.id == id);
    if !taken(&base) {
        return base;
    }
    (2..).map(|n| format!("{base}-{n}")).find(|id| !taken(id)).unwrap()
}

/// True when another workspace (not `same`) already has this name, case ignored.
fn taken(store: &Store, name: &str, same: Option<&str>) -> bool {
    store.workspaces.iter().any(|w| Some(w.id.as_str()) != same && w.name.eq_ignore_ascii_case(name))
}

/// A trimmed name that is not blank and not another workspace's.
fn clean_name(store: &Store, name: &str, same: Option<&str>) -> Result<String> {
    let name = name.trim();
    if name.is_empty() {
        bail!("A workspace needs a name.");
    }
    if taken(store, name, same) {
        bail!("There is already a workspace named “{name}”.");
    }
    Ok(name.to_string())
}

fn clean_layout(layout: Value) -> Result<Value> {
    if !layout.is_object() {
        bail!("The layout must be a JSON object.");
    }
    let size = serde_json::to_vec(&layout)?.len();
    if size > LAYOUT_LIMIT {
        bail!("The layout is too large to save ({size} bytes; the most is {LAYOUT_LIMIT}).");
    }
    Ok(layout)
}

fn find<'a>(store: &'a Store, id: &str) -> Result<&'a Workspace> {
    store.workspaces.iter().find(|w| w.id == id).ok_or_else(|| anyhow!("There is no workspace with the id {id}"))
}

/// The `boltctl` line for a command. A layout is shown as `"…"`: the page's own is too long to read.
fn preview(cmd: &str, effect: String, args: Value, destructive: bool) -> Preview {
    let line = serde_json::to_string(&args).unwrap_or_default();
    Preview { effect, command: util::shell_line("boltctl", &[cmd, &line]), cwd: None, destructive }
}

fn finished(message: &str, workspace: &Workspace) -> Result<Value> {
    let mut v = util::done(message, None);
    v["workspace"] = util::to_value(workspace)?;
    Ok(v)
}

// ---------- Commands ----------

fn list(env: &Env, _args: &Value) -> Result<Value> {
    let store = env.load()?;
    Ok(json!({ "version": store.version, "workspaces": store.workspaces, "last": store.last }))
}

fn get(env: &Env, args: &Value) -> Result<Value> {
    let id: String = util::arg(args, "id")?;
    let store = env.load()?;
    Ok(json!({ "workspace": find(&store, &id)? }))
}

/// `{id?, name, layout}`. Without an id a new workspace is added; with one, that workspace is replaced.
fn save(env: &Env, args: &Value) -> Result<Value> {
    let id: Option<String> = util::arg_opt(args, "id");
    let raw: String = util::arg(args, "name")?;
    let layout = clean_layout(util::arg(args, "layout")?)?;
    let mut store = env.load()?;
    let name = clean_name(&store, &raw, id.as_deref())?;
    let existing = id.as_deref().map(|id| find(&store, id).cloned()).transpose()?;
    let stamp = now();
    let workspace = Workspace {
        id: existing.as_ref().map(|w| w.id.clone()).unwrap_or_else(|| fresh_id(&store, &name)),
        name: name.clone(),
        layout,
        created: existing.as_ref().map(|w| w.created.clone()).unwrap_or_else(|| stamp.clone()),
        updated: stamp,
    };
    // The shown line has the id only when it already exists: a new one is minted on save.
    let shown = match &id {
        Some(id) => json!({ "id": id, "name": name, "layout": "…" }),
        None => json!({ "name": name, "layout": "…" }),
    };
    let p = preview("workspaces.save", format!("Saves the workspace “{name}”."), shown, false);
    if let Some(mut v) = util::guard(args, &p) {
        v["workspace"] = util::to_value(&workspace)?;
        return Ok(v);
    }
    match store.workspaces.iter_mut().find(|w| w.id == workspace.id) {
        Some(slot) => *slot = workspace.clone(),
        None => store.workspaces.push(workspace.clone()),
    }
    store.last = Some(workspace.id.clone());
    env.write(&store)?;
    finished(&format!("Saved {name}"), &workspace)
}

fn rename(env: &Env, args: &Value) -> Result<Value> {
    let id: String = util::arg(args, "id")?;
    let raw: String = util::arg(args, "name")?;
    let mut store = env.load()?;
    let name = clean_name(&store, &raw, Some(&id))?;
    let mut workspace = find(&store, &id)?.clone();
    let old = workspace.name.clone();
    let p = preview("workspaces.rename", format!("Renames the workspace “{old}” to “{name}”."), json!({ "id": id, "name": name }), false);
    if let Some(v) = util::guard(args, &p) {
        return Ok(v);
    }
    workspace.name = name.clone();
    workspace.updated = now();
    *store.workspaces.iter_mut().find(|w| w.id == id).unwrap() = workspace.clone();
    env.write(&store)?;
    finished(&format!("Renamed to {name}"), &workspace)
}

/// Adds a copy named "<name> copy" (then "<name> copy 2" and so on).
fn duplicate(env: &Env, args: &Value) -> Result<Value> {
    let id: String = util::arg(args, "id")?;
    let mut store = env.load()?;
    let source = find(&store, &id)?.clone();
    let base = format!("{} copy", source.name);
    let name = if !taken(&store, &base, None) { base.clone() } else { (2..).map(|n| format!("{base} {n}")).find(|n| !taken(&store, n, None)).unwrap() };
    let stamp = now();
    let copy = Workspace { id: fresh_id(&store, &name), name: name.clone(), layout: source.layout.clone(), created: stamp.clone(), updated: stamp };
    let p = preview("workspaces.duplicate", format!("Adds the workspace “{name}” as a copy of “{}”.", source.name), json!({ "id": id }), false);
    if let Some(mut v) = util::guard(args, &p) {
        v["workspace"] = util::to_value(&copy)?;
        return Ok(v);
    }
    store.workspaces.push(copy.clone());
    env.write(&store)?;
    finished(&format!("Added {name}"), &copy)
}

fn delete(env: &Env, args: &Value) -> Result<Value> {
    let id: String = util::arg(args, "id")?;
    let mut store = env.load()?;
    let workspace = find(&store, &id)?.clone();
    let p = preview("workspaces.delete", format!("Deletes the workspace “{}”. The window keeps its current arrangement.", workspace.name), json!({ "id": id }), true);
    if let Some(v) = util::guard(args, &p) {
        return Ok(v);
    }
    store.workspaces.retain(|w| w.id != id);
    if store.last.as_deref() == Some(id.as_str()) {
        store.last = None;
    }
    env.write(&store)?;
    finished(&format!("Deleted {}", workspace.name), &workspace)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A temporary data folder and no dry run, so a confirmed write lands in it and nowhere else.
    fn fixture() -> (tempfile::TempDir, Env, std::sync::MutexGuard<'static, ()>) {
        let guard = util::test_lock();
        std::env::remove_var("BOLT_DRY_RUN");
        let data = tempfile::tempdir().unwrap();
        let env = Env { dir: data.path().to_path_buf() };
        (data, env, guard)
    }
    fn layout() -> Value {
        json!({ "context": "/Users/me/projects/bolt", "sidebarWidth": 220, "screen": "/running" })
    }
    fn saved(env: &Env, name: &str) -> Value {
        save(env, &json!({ "name": name, "layout": layout(), "confirm": true })).unwrap()
    }
    fn command(out: &Value) -> &str {
        out["preview"]["command"].as_str().unwrap()
    }

    #[test]
    fn save_previews_then_writes_and_list_returns_it_whole() {
        let (_data, env, _lock) = fixture();
        assert_eq!(list(&env, &json!({})).unwrap()["workspaces"], json!([]));
        let out = save(&env, &json!({ "name": " Launch week ", "layout": layout() })).unwrap();
        assert_eq!(out["preview"]["effect"], "Saves the workspace “Launch week”.");
        assert_eq!(out["preview"]["destructive"], false);
        assert_eq!(command(&out), r#"boltctl workspaces.save '{"name":"Launch week","layout":"…"}'"#);
        assert_eq!(out["workspace"]["id"], "w-launch-week");
        assert!(!env.store_file().exists());

        assert_eq!(saved(&env, "Launch week")["done"], true);
        let listed = list(&env, &json!({})).unwrap();
        assert_eq!(listed["workspaces"].as_array().unwrap().len(), 1);
        assert_eq!(listed["workspaces"][0]["layout"], layout());
        assert_eq!(listed["last"], "w-launch-week");
        assert_eq!(get(&env, &json!({ "id": "w-launch-week" })).unwrap()["workspace"]["name"], "Launch week");

        // Saving over the same id keeps its id and creation time, and the shown line names the id.
        let args = json!({ "id": "w-launch-week", "name": "Launch Week", "layout": { "sidebarWidth": 300 } });
        assert!(command(&save(&env, &args).unwrap()).contains(r#"{"id":"w-launch-week","name":"Launch Week""#));
        let mut confirmed = args.clone();
        confirmed["confirm"] = json!(true);
        let out = save(&env, &confirmed).unwrap();
        assert_eq!(out["workspace"]["id"], "w-launch-week");
        assert_eq!(out["workspace"]["created"], listed["workspaces"][0]["created"]);
        assert_eq!(env.load().unwrap().workspaces.len(), 1);
    }

    #[test]
    fn dry_run_returns_the_preview_and_writes_nothing() {
        let (_data, env, _lock) = fixture();
        std::env::set_var("BOLT_DRY_RUN", "1");
        let out = save(&env, &json!({ "name": "Costs", "layout": layout(), "confirm": true })).unwrap();
        std::env::remove_var("BOLT_DRY_RUN");
        assert_eq!(out["dryRun"], true);
        assert_eq!(out["preview"]["effect"], "Saves the workspace “Costs”.");
        assert!(!env.store_file().exists());
    }

    #[test]
    fn bad_names_and_layouts_are_refused_before_any_preview() {
        let (_data, env, _lock) = fixture();
        saved(&env, "Costs");
        let err = |args: Value| save(&env, &args).unwrap_err().to_string();
        assert!(err(json!({ "name": "  ", "layout": layout() })).contains("needs a name"));
        assert!(err(json!({ "name": "costs", "layout": layout() })).contains("already a workspace"));
        assert!(err(json!({ "name": "Rows", "layout": [1, 2] })).contains("JSON object"));
        assert!(err(json!({ "name": "Rows", "layout": { "big": "x".repeat(LAYOUT_LIMIT) } })).contains("too large"));
        assert!(err(json!({ "id": "w-nope", "name": "Rows", "layout": layout() })).contains("no workspace"));
        assert!(rename(&env, &json!({ "id": "w-costs", "name": "" })).is_err());
        assert!(get(&env, &json!({ "id": "w-nope" })).is_err());
    }

    #[test]
    fn rename_and_duplicate_preview_first() {
        let (_data, env, _lock) = fixture();
        saved(&env, "Costs");
        let out = rename(&env, &json!({ "id": "w-costs", "name": "Spend" })).unwrap();
        assert_eq!(out["preview"]["effect"], "Renames the workspace “Costs” to “Spend”.");
        assert_eq!(command(&out), r#"boltctl workspaces.rename '{"id":"w-costs","name":"Spend"}'"#);
        assert_eq!(env.load().unwrap().workspaces[0].name, "Costs");
        // The same name with other casing is allowed for the same workspace.
        let out = rename(&env, &json!({ "id": "w-costs", "name": "COSTS", "confirm": true })).unwrap();
        assert_eq!(out["workspace"]["name"], "COSTS");

        let out = duplicate(&env, &json!({ "id": "w-costs" })).unwrap();
        assert_eq!(out["preview"]["destructive"], false);
        assert_eq!(command(&out), r#"boltctl workspaces.duplicate '{"id":"w-costs"}'"#);
        assert_eq!(out["workspace"]["name"], "COSTS copy");
        assert_eq!(env.load().unwrap().workspaces.len(), 1);
        duplicate(&env, &json!({ "id": "w-costs", "confirm": true })).unwrap();
        let out = duplicate(&env, &json!({ "id": "w-costs", "confirm": true })).unwrap();
        assert_eq!(out["workspace"]["name"], "COSTS copy 2");
        assert_eq!(out["workspace"]["id"], "w-costs-copy-2");
        assert_eq!(out["workspace"]["layout"], layout());
        assert_eq!(env.load().unwrap().last.as_deref(), Some("w-costs")); // a copy does not become the current one

        // A long name copies too; its id is cut to a readable length and numbered.
        let long = "x".repeat(80);
        saved(&env, &long);
        let out = duplicate(&env, &json!({ "id": format!("w-{}", "x".repeat(40)), "confirm": true })).unwrap();
        assert_eq!(out["workspace"]["name"], format!("{long} copy"));
        assert_eq!(out["workspace"]["id"], format!("w-{}-2", "x".repeat(40)));
    }

    #[test]
    fn delete_is_destructive_and_waits_for_a_yes() {
        let (_data, env, _lock) = fixture();
        saved(&env, "Costs");
        let before = std::fs::read_to_string(env.store_file()).unwrap();
        let out = delete(&env, &json!({ "id": "w-costs" })).unwrap();
        assert_eq!(out["preview"]["destructive"], true);
        assert_eq!(command(&out), r#"boltctl workspaces.delete '{"id":"w-costs"}'"#);
        assert!(out.get("done").is_none());
        assert_eq!(std::fs::read_to_string(env.store_file()).unwrap(), before);
        let out = delete(&env, &json!({ "id": "w-costs", "confirm": true })).unwrap();
        assert_eq!(out["done"], true);
        let listed = list(&env, &json!({})).unwrap();
        assert_eq!(listed["workspaces"], json!([]));
        assert_eq!(listed["last"], Value::Null);
        assert!(delete(&env, &json!({ "id": "w-costs", "confirm": true })).is_err());
    }
}
