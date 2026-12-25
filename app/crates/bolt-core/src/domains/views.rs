//! views: saved pages of panels, each panel a dataset (a core command) and a way to show it. Saved in `data_dir()/ui/views.json`. `views.export` writes a view as a dated Markdown report in a project's reports folder.
//!
//! Dataset ids are plain strings the page maps to its registry; the core does not check them beyond being non-empty.

use anyhow::{anyhow, bail, Result};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashSet;
use std::path::{Component, Path, PathBuf};

use crate::util::{self, arg, guard, Preview};

pub fn dispatch(cmd: &str, args: &Value) -> Option<anyhow::Result<Value>> {
    let dir = util::data_dir();
    match cmd {
        "views.list" => Some(list(&dir)),
        "views.get" => Some(arg::<String>(args, "id").and_then(|id| get(&dir, &id)).and_then(util::to_value)),
        "views.save" => Some(save(&dir, args)),
        "views.delete" => Some(delete(&dir, args)),
        "views.duplicate" => Some(duplicate(&dir, args)),
        "views.export" => Some(export(&dir, args, &util::is_known_project)),
        _ => None,
    }
}

pub const SHOWS: [&str; 5] = ["table", "count", "byDay", "share", "list"];

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Store {
    #[serde(default = "version_one")] version: u32,
    #[serde(default)] views: Vec<View>,
}

fn version_one() -> u32 { 1 }

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct View {
    #[serde(default)] pub id: String,
    #[serde(default)] pub name: String,
    #[serde(default)] pub about: String,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub context: Option<Value>,
    #[serde(default)] pub rows: Vec<Row>,
    #[serde(default)] pub created: String,
    #[serde(default)] pub updated: String,
    /// True for the four views that ship with MacBolt; they are not in the file until saved.
    #[serde(default)] pub built_in: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Row {
    #[serde(default)] pub id: String,
    /// `react-resizable-panels` sizes, `{[panelId]: number}`.
    #[serde(default)] pub layout: Value,
    #[serde(default)] pub panels: Vec<Panel>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Panel {
    #[serde(default)] pub id: String,
    #[serde(default)] pub dataset: String,
    #[serde(default)] pub show: String,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub fields: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub filter: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub group_by: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub limit: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub layout_id: Option<String>,
}

fn store_file(dir: &Path) -> PathBuf { dir.join("ui/views.json") }

fn load(dir: &Path) -> Result<Store> {
    let file = store_file(dir);
    if !file.exists() {
        return Ok(Store { version: 1, views: Vec::new() });
    }
    // Two different problems, told apart: text that is not JSON, and JSON that is not a views file.
    let value: Value = util::read_json(&file)?;
    serde_json::from_value(value).map_err(|e| anyhow!("{} is not a views file: {e}", file.display()))
}

/// An id the page can use as a layout key, a sortable id and a URL part: 1 to 80 of `A-Z a-z 0-9 . _ -`.
fn plain_id(id: &str) -> bool { (1..=80).contains(&id.len()) && id.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-')) }

/// `wanted`, or `wanted-2`, `wanted-3`… when it is already taken in this view. Row and panel ids share one set.
fn unique(seen: &mut HashSet<String>, wanted: String) -> String {
    let id = if seen.contains(&wanted) { (2..).map(|n| format!("{wanted}-{n}")).find(|c| !seen.contains(c)).expect("some number is free") } else { wanted };
    seen.insert(id.clone());
    id
}

/// A reports folder that stays inside the project however it is joined: no `..`, `.`, root or prefix parts.
fn plain_folder(folder: &str) -> bool { !folder.is_empty() && !folder.chars().any(|c| c.is_control()) && Path::new(folder).components().all(|c| matches!(c, Component::Normal(_))) }

fn write(dir: &Path, store: &Store) -> Result<()> { util::write_private(&store_file(dir), serde_json::to_string_pretty(store)?.as_bytes()) }

fn now() -> String { chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, true) }

/// The saved views, or the four built-in ones while nothing is saved. A broken file is a state, not an error.
fn list(dir: &Path) -> Result<Value> {
    let (views, problem) = match load(dir) {
        Ok(store) => (store.views, None),
        Err(e) => (Vec::new(), Some(e.to_string())),
    };
    let views = if views.is_empty() && problem.is_none() { defaults() } else { views };
    let mut out = json!({ "views": views, "path": util::tilde(&store_file(dir)) });
    if let Some(reason) = problem {
        out["available"] = json!(false);
        out["reason"] = json!(reason);
    }
    Ok(out)
}

/// A saved view by id, else a built-in one by its id (so a built-in can be duplicated or exported after others are saved).
fn get(dir: &Path, id: &str) -> Result<View> {
    if let Some(v) = load(dir)?.views.into_iter().find(|v| v.id == id) {
        return Ok(v);
    }
    defaults().into_iter().find(|v| v.id == id).ok_or_else(|| anyhow!("There is no view {id}."))
}

fn fresh_id(store: &Store, name: &str) -> String {
    let base = format!("v-{}", util::slug(name).chars().take(40).collect::<String>());
    let taken = |id: &str| store.views.iter().any(|v| v.id == id) || defaults().iter().any(|d| d.id == id);
    if !taken(&base) { return base }
    (2..).map(|n| format!("{base}-{n}")).find(|id| !taken(id)).expect("some number is free")
}

/// Checks a view the page sent and fills in what it left out: ids, times. `created` is kept from the saved copy.
fn clean(mut view: View, store: &Store) -> Result<View> {
    view.name = view.name.trim().to_string();
    view.about = view.about.trim().to_string();
    if view.name.is_empty() || view.name.chars().count() > 120 || view.name.chars().any(|c| c.is_control()) { bail!("Give the view a name of one line, at most 120 characters.") }
    let is_default = defaults().iter().any(|d| d.id == view.id);
    let existing = store.views.iter().find(|v| v.id == view.id);
    // An id the page did not give, one that is not plain, or a built-in's id that is not yet in the file: the view gets its own.
    if !plain_id(&view.id) || (is_default && existing.is_none()) {
        view.id = fresh_id(store, &view.name);
    }
    if store.views.iter().any(|v| v.id != view.id && v.name.eq_ignore_ascii_case(&view.name)) { bail!("There is already a view named {}. Pick another name.", view.name) }
    let mut seen = HashSet::new();
    for (r, row) in view.rows.iter_mut().enumerate() {
        let wanted = if plain_id(&row.id) { row.id.clone() } else { format!("row-{}", r + 1) };
        row.id = unique(&mut seen, wanted);
        if row.layout.is_null() { row.layout = json!({}) }
        for (p, panel) in row.panels.iter_mut().enumerate() {
            let wanted = if plain_id(&panel.id) { panel.id.clone() } else { format!("{}-panel-{}", row.id, p + 1) };
            panel.id = unique(&mut seen, wanted);
            if panel.dataset.trim().is_empty() { bail!("Panel {} in row {} names no dataset.", p + 1, r + 1) }
            if !SHOWS.contains(&panel.show.as_str()) { bail!("Panel {} in row {} has an unknown presentation {:?}. Use one of {}.", p + 1, r + 1, panel.show, SHOWS.join(", ")) }
        }
    }
    let when = now();
    view.created = existing.map(|v| v.created.clone()).filter(|c| !c.is_empty()).unwrap_or(when.clone());
    view.updated = when;
    view.built_in = false;
    Ok(view)
}

fn boltctl(cmd: &str, args: &Value) -> String { util::shell_line("boltctl", &[cmd, &args.to_string()]) }

fn save(dir: &Path, args: &Value) -> Result<Value> {
    let store = load(dir)?;
    let view = clean(arg::<View>(args, "view")?, &store)?;
    let preview = Preview { effect: format!("Saves the view {} to {}.", view.name, util::tilde(&store_file(dir))), command: boltctl("views.save", &json!({ "view": view })), cwd: None, destructive: false };
    if let Some(v) = guard(args, &preview) {
        return Ok(v);
    }
    let mut store = store;
    match store.views.iter_mut().find(|v| v.id == view.id) {
        Some(slot) => *slot = view.clone(),
        None => store.views.push(view.clone()),
    }
    write(dir, &store)?;
    Ok(json!({ "done": true, "ok": true, "id": view.id, "view": view, "message": format!("Saved the view {}.", view.name) }))
}

fn delete(dir: &Path, args: &Value) -> Result<Value> {
    let id: String = arg(args, "id")?;
    let mut store = load(dir)?;
    let Some(at) = store.views.iter().position(|v| v.id == id) else { bail!("There is no saved view {id}. Built-in views are not in the file, so there is nothing to delete.") };
    let name = store.views[at].name.clone();
    let preview = Preview { effect: format!("Deletes the view {name} from {}. Its panels are lost.", util::tilde(&store_file(dir))), command: boltctl("views.delete", &json!({ "id": id })), cwd: None, destructive: true };
    if let Some(v) = guard(args, &preview) {
        return Ok(v);
    }
    store.views.remove(at);
    write(dir, &store)?;
    Ok(json!({ "done": true, "ok": true, "message": format!("Deleted the view {name}.") }))
}

fn duplicate(dir: &Path, args: &Value) -> Result<Value> {
    let id: String = arg(args, "id")?;
    let store = load(dir)?;
    let mut copy = get(dir, &id)?;
    let base = copy.name.clone();
    // "<name> copy", then "copy 3"…; a long name is cut so the whole stays within the 120 characters `clean` allows.
    let named = |n: u32| {
        let suffix = if n == 2 { " copy".to_string() } else { format!(" copy {n}") };
        let head: String = base.chars().take(120 - suffix.chars().count()).collect();
        format!("{}{suffix}", head.trim_end())
    };
    copy.name = (2..).map(named).find(|n| !store.views.iter().any(|v| v.name.eq_ignore_ascii_case(n))).expect("some name is free");
    copy.id = String::new();
    let copy = clean(copy, &store)?;
    let preview = Preview { effect: format!("Saves a copy of {base} as {}.", copy.name), command: boltctl("views.duplicate", &json!({ "id": id })), cwd: None, destructive: false };
    if let Some(v) = guard(args, &preview) {
        return Ok(v);
    }
    let mut store = store;
    store.views.push(copy.clone());
    write(dir, &store)?;
    Ok(json!({ "done": true, "ok": true, "id": copy.id, "view": copy, "message": format!("Saved {}.", copy.name) }))
}

/// The report file for `rel` under `root`, once the part of it that exists is resolved: a link planted at
/// docs/reports, or at the file, must not lead the write outside the project.
fn inside(root: &Path, rel: &str) -> Result<PathBuf> {
    let file = root.join(rel);
    let mut base = file.parent().ok_or_else(|| anyhow!("{rel} has no folder"))?.to_path_buf();
    while !base.exists() { base = base.parent().ok_or_else(|| anyhow!("{rel} has no folder"))?.to_path_buf() }
    let real = base.canonicalize()?;
    if !real.starts_with(root) || file.symlink_metadata().map(|m| m.file_type().is_symlink()).unwrap_or(false) {
        bail!("Not writing {rel}: it leads outside {}, or the file is a link.", util::tilde(root));
    }
    if file.exists() && !file.is_file() { bail!("{rel} is not a file.") }
    Ok(file)
}

fn export(dir: &Path, args: &Value, known: &dyn Fn(&Path) -> bool) -> Result<Value> {
    let id: String = arg(args, "id")?;
    let project: String = arg(args, "project")?;
    let markdown: String = arg(args, "markdown")?;
    if markdown.len() > 4_000_000 || markdown.contains('\0') { bail!("The report text is longer than 4 MB or not text.") }
    let view = get(dir, &id)?;
    let folder = util::expand(&project);
    if !folder.is_dir() || !known(&folder) { bail!("{} is not one of your projects.", util::tilde(&folder)) }
    let root = folder.canonicalize()?;
    let report = util::Report::today(&view.name);
    // A `..` after a part that does not exist yet would slip past `inside()`, which only resolves what exists; so the
    // folder setting is only accepted when every part of it is a plain name, the same rule settings.save applies.
    if !plain_folder(&report.folder) { bail!("Not writing under {}: the reports folder setting must be a plain path inside the project, such as docs/reports.", report.folder) }
    let rel = report.file(&root);
    let file = inside(&root, &rel)?;
    let exists = file.exists();
    let effect = format!("Writes a report of the view {} to {rel} in {}.{}", view.name, util::tilde(&root), if exists { " Replaces the file there." } else { "" });
    let command = boltctl("views.export", &json!({ "id": id, "project": root, "markdown": "…" }));
    let preview = Preview { effect, command, cwd: Some(root.to_string_lossy().to_string()), destructive: exists };
    if let Some(v) = guard(args, &preview) {
        return Ok(v);
    }
    let project_name = root.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
    let alias = view.name.replace('\\', "\\\\").replace('"', "\\\"");
    // Ids saved here are plain; one from a hand-edited file is kept to one line so it cannot add front matter.
    let view_id: String = view.id.chars().filter(|c| !c.is_control()).collect();
    let text = format!(
        "---\ntitle: {day} {project_name} {slug}\naliases: [\"{alias}\"]\ndate-created: {day}\nproject: {project_name}\nview: {view_id}\n---\n\n{body}\n",
        day = report.day,
        slug = util::slug(&view.name),
        body = markdown.trim_end()
    );
    let parent = file.parent().expect("checked in inside()");
    std::fs::create_dir_all(parent)?;
    // Look again now that the folder exists, as the report script does with `cd -P`: it must still be in the project.
    let real = parent.canonicalize()?;
    if !real.starts_with(&root) || file.symlink_metadata().map(|m| m.file_type().is_symlink()).unwrap_or(false) {
        bail!("Not writing {rel}: its folder leads outside {}, or the file is a link.", util::tilde(&root));
    }
    util::write_keeping_mode(&file, text.as_bytes())?;
    Ok(json!({ "done": true, "ok": true, "path": file, "message": format!("Saved {rel}.") }))
}

// ---------- Built-in views ----------

fn panel(id: &str, dataset: &str, show: &str) -> Panel { Panel { id: id.into(), dataset: dataset.into(), show: show.into(), ..Default::default() } }

fn built_in(id: &str, name: &str, about: &str, rows: Vec<Vec<Panel>>) -> View {
    let rows = rows.into_iter().enumerate().map(|(i, panels)| Row { id: format!("row-{}", i + 1), layout: json!({}), panels }).collect();
    View { id: id.into(), name: name.into(), about: about.into(), rows, built_in: true, ..Default::default() }
}

/// The views MacBolt ships with. Not in the file: the page saves a copy, which gets an id of its own.
pub fn defaults() -> Vec<View> {
    vec![
        built_in("default-agents", "Agents at a glance", "Every live agent session, and the day's hook events.", vec![vec![panel("live", "agents.live", "table")], vec![panel("events", "agents.events", "byDay")]]),
        built_in("default-costs", "Costs", "Spend by day, by model and by project.", vec![vec![panel("by-day", "usage.byDay", "byDay"), panel("by-model", "usage.byModel", "share")], vec![panel("by-project", "usage.byProject", "table")]]),
        built_in("default-drift", "Drift and health", "What has drifted from the center and what is failing.", vec![vec![panel("drift", "config.drift", "table")], vec![panel("jobs", "running.failedJobs", "table"), panel("pulls", "changes.pulls.yours", "table")], vec![panel("ds", "designsystem.projects", "table")]]),
        built_in("default-running", "Running", "Servers, containers and jobs on this Mac.", vec![vec![panel("servers", "running.servers", "table")], vec![panel("containers", "running.containers", "table"), panel("jobs", "running.jobs", "table")]]),
    ]
}

#[cfg(test)]
mod tests {
    use super::*;

    fn a_view(name: &str) -> Value {
        json!({ "id": "", "name": name, "rows": [{ "layout": { "a": 50, "b": 50 }, "panels": [{ "dataset": "usage.byDay", "show": "byDay" }, { "id": "b", "dataset": "running.servers", "show": "table", "limit": 5 }] }] })
    }

    #[test]
    fn save_list_get_and_delete_with_confirm() {
        let _lock = util::test_lock();
        std::env::remove_var("BOLT_DRY_RUN");
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path();
        let ids: Vec<String> = list(dir).unwrap()["views"].as_array().unwrap().iter().map(|v| v["id"].as_str().unwrap().into()).collect();
        assert_eq!(ids, ["default-agents", "default-costs", "default-drift", "default-running"]);
        assert!(!store_file(dir).exists(), "listing writes nothing");

        let v = save(dir, &json!({ "view": a_view("Mine") })).unwrap();
        assert_eq!(v["preview"]["destructive"], false);
        assert!(!store_file(dir).exists(), "a preview writes nothing");
        let v = save(dir, &json!({ "view": a_view("Mine"), "confirm": true })).unwrap();
        assert_eq!((v["done"].as_bool(), v["id"].as_str()), (Some(true), Some("v-mine")));
        let saved = get(dir, "v-mine").unwrap();
        assert_eq!((saved.rows[0].id.as_str(), saved.rows[0].panels[0].id.as_str(), saved.rows[0].panels[1].id.as_str(), &saved.rows[0].layout["a"]), ("row-1", "row-1-panel-1", "b", &json!(50)));
        assert!(!saved.built_in && !saved.created.is_empty());
        assert_eq!(list(dir).unwrap()["views"].as_array().unwrap().len(), 1, "saved views replace the built-in set");
        assert_eq!(get(dir, "default-costs").unwrap().name, "Costs", "built-ins stay reachable by id");

        let err = save(dir, &json!({ "view": json!({ "name": "MINE", "rows": [] }), "confirm": true })).unwrap_err().to_string();
        assert!(err.contains("already a view named"), "{err}");
        let err = save(dir, &json!({ "view": json!({ "name": "Other", "rows": [{ "panels": [{ "dataset": "x", "show": "tiles" }] }] }), "confirm": true })).unwrap_err().to_string();
        assert!(err.contains("unknown presentation"), "{err}");
        assert!(save(dir, &json!({ "view": json!({ "name": "Other", "rows": [{ "panels": [{ "dataset": " ", "show": "table" }] }] }), "confirm": true })).is_err());
        assert!(save(dir, &json!({ "view": json!({ "name": "  " }), "confirm": true })).is_err());
        // A panel with no `show` at all gets the plain message, not a serde one.
        let err = save(dir, &json!({ "view": json!({ "name": "NoShow", "rows": [{ "panels": [{ "dataset": "x" }] }] }), "confirm": true })).unwrap_err().to_string();
        assert!(err.contains("unknown presentation"), "{err}");

        // Odd ids are replaced; given row and panel ids that collide, or collide with generated ones, are made unique.
        let v = save(dir, &json!({ "view": json!({ "id": "../x\nview: injected", "name": "Odd", "rows": [
            { "id": "row-2", "panels": [{ "id": "row-1-panel-1", "dataset": "x", "show": "table" }, { "id": "row-1-panel-1", "dataset": "x", "show": "table" }] },
            { "panels": [{ "dataset": "x", "show": "table" }] }
        ] }), "confirm": true })).unwrap();
        assert_eq!(v["id"], "v-odd");
        let odd = get(dir, "v-odd").unwrap();
        let ids: Vec<&str> = odd.rows.iter().flat_map(|r| std::iter::once(r.id.as_str()).chain(r.panels.iter().map(|p| p.id.as_str()))).collect();
        assert_eq!(ids, ["row-2", "row-1-panel-1", "row-1-panel-1-2", "row-2-2", "row-2-2-panel-1"]);
        assert_eq!(delete(dir, &json!({ "id": "v-odd", "confirm": true })).unwrap()["done"], true);

        let v = duplicate(dir, &json!({ "id": "default-costs", "confirm": true })).unwrap();
        assert_eq!((v["view"]["name"].as_str(), v["view"]["builtIn"].as_bool()), (Some("Costs copy"), Some(false)));
        assert_eq!(list(dir).unwrap()["views"].as_array().unwrap().len(), 2);

        // A copy of a view with a name near the limit still fits in 120 characters.
        let long = "L".repeat(118);
        let id = save(dir, &json!({ "view": json!({ "name": long, "rows": [] }), "confirm": true })).unwrap()["id"].as_str().unwrap().to_string();
        let copy = duplicate(dir, &json!({ "id": id, "confirm": true })).unwrap();
        let name = copy["view"]["name"].as_str().unwrap();
        assert!(name.chars().count() == 120 && name.ends_with(" copy"), "{name}");
        for id in [id, copy["id"].as_str().unwrap().to_string()] { delete(dir, &json!({ "id": id, "confirm": true })).unwrap(); }

        // A file with no version, or a stored panel with no show, is still a views file.
        std::fs::write(store_file(dir), r#"{ "views": [{ "id": "v-a", "name": "A", "rows": [{ "panels": [{ "dataset": "x" }] }] }] }"#).unwrap();
        let l = list(dir).unwrap();
        assert!(l.get("available").is_none() && l["views"][0]["id"] == "v-a", "{l}");
        std::fs::write(store_file(dir), r#"{ "views": "no" }"#).unwrap();
        let l = list(dir).unwrap();
        assert!(l["available"] == false && l["reason"].as_str().unwrap().contains("not a views file"), "{l}");
        std::fs::remove_file(store_file(dir)).unwrap();
        save(dir, &json!({ "view": a_view("Mine"), "confirm": true })).unwrap();
        duplicate(dir, &json!({ "id": "default-costs", "confirm": true })).unwrap();

        assert_eq!(delete(dir, &json!({ "id": "v-mine" })).unwrap()["preview"]["destructive"], true);
        assert!(get(dir, "v-mine").is_ok(), "a preview deletes nothing");
        assert_eq!(delete(dir, &json!({ "id": "v-mine", "confirm": true })).unwrap()["done"], true);
        assert!(get(dir, "v-mine").is_err());
        assert!(delete(dir, &json!({ "id": "default-costs", "confirm": true })).is_err(), "built-ins are not in the file");

        std::fs::write(store_file(dir), "{ not json").unwrap();
        assert_eq!(list(dir).unwrap()["available"], false);
        assert!(save(dir, &json!({ "view": a_view("New"), "confirm": true })).is_err(), "a broken file is never overwritten");
    }

    #[test]
    fn export_refuses_unknown_projects_and_paths_outside_them() {
        let _lock = util::test_lock();
        let tmp = tempfile::tempdir().unwrap();
        let data = tmp.path().join("data");
        let project = tmp.path().join("shop");
        std::fs::create_dir_all(project.join("docs")).unwrap();
        std::env::set_var("BOLT_DATA_DIR", &data);
        std::env::set_var("BOLT_DRY_RUN", "1");
        let known = |p: &Path| p.starts_with(&project);
        let args = |p: &Path, extra: Value| {
            let mut a = json!({ "id": "default-costs", "project": p, "markdown": "# Costs\n\n| day | usd |\n|---|---|\n| 2026-12-24 | 1.20 |" });
            a.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
            a
        };

        let err = export(&data, &args(tmp.path(), json!({})), &known).unwrap_err().to_string();
        assert!(err.contains("not one of your projects"), "{err}");

        let v = export(&data, &args(&project, json!({})), &known).unwrap();
        let p = &v["preview"];
        assert_eq!(p["destructive"], false);
        assert!(p["effect"].as_str().unwrap().contains("docs/reports/") && p["effect"].as_str().unwrap().contains("-shop-costs.md"), "{p}");
        assert!(p["command"].as_str().unwrap().starts_with("boltctl views.export "));
        assert_eq!(export(&data, &args(&project, json!({ "confirm": true })), &known).unwrap()["dryRun"], true, "BOLT_DRY_RUN keeps the file unwritten");
        assert!(!project.join("docs/reports").exists());

        // docs/reports pointing out of the project is refused before any preview.
        std::os::unix::fs::symlink(tmp.path(), project.join("docs/reports")).unwrap();
        let err = export(&data, &args(&project, json!({})), &known).unwrap_err().to_string();
        assert!(err.contains("leads outside"), "{err}");
        std::fs::remove_file(project.join("docs/reports")).unwrap();

        // So is a reports folder setting that climbs out of the project, however the `..` is placed.
        util::write_private(&data.join("settings.json"), br#"{ "reportsFolder": "../elsewhere" }"#).unwrap();
        let err = export(&data, &args(&project, json!({})), &known).unwrap_err().to_string();
        assert!(err.contains("inside the project"), "{err}");
        std::env::remove_var("BOLT_DRY_RUN");
        util::write_private(&data.join("settings.json"), br#"{ "reportsFolder": "nope/../../escaped" }"#).unwrap();
        let err = export(&data, &args(&project, json!({ "confirm": true })), &known).unwrap_err().to_string();
        assert!(err.contains("inside the project"), "{err}");
        assert!(!tmp.path().join("escaped").exists() && !project.join("nope").exists(), "nothing is made outside the project");

        // With a plain setting the report is written, with its front matter, inside the project.
        util::write_private(&data.join("settings.json"), br#"{ "reportsFolder": "notes/reports" }"#).unwrap();
        let v = export(&data, &args(&project, json!({ "confirm": true })), &known).unwrap();
        assert_eq!(v["done"], true);
        let written = PathBuf::from(v["path"].as_str().unwrap());
        assert!(written.starts_with(project.canonicalize().unwrap().join("notes/reports")) && written.extension().is_some_and(|e| e == "md"), "{}", written.display());
        let text = std::fs::read_to_string(&written).unwrap();
        assert!(text.starts_with("---\ntitle: ") && text.contains("\nview: default-costs\n") && text.contains("\nproject: shop\n") && text.ends_with("| 2026-12-24 | 1.20 |\n"), "{text}");
        assert_eq!(export(&data, &args(&project, json!({})), &known).unwrap()["preview"]["destructive"], true, "a second export replaces the file");

        std::env::remove_var("BOLT_DATA_DIR");
    }
}
