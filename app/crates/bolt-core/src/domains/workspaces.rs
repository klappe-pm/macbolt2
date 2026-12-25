//! workspaces: saved arrangements of the MacBolt window itself (context, sidebar, split sizes, table columns,
//! the screen to open). Saved in `data_dir()/ui/workspaces.json`. Not the `spaces` domain (what opens for a
//! project) nor the SwiftUI app's `workspaces.json` (per-project plans), which this module never touches.
//!
//! The layout is the page's: kept as opaque JSON, checked only to be an object of a sane size, handed back whole.
//! `last` is the workspace saved most recently; nothing else records which one the window shows.
//!
//! Besides the layout a workspace can name what it is for and what to start: a work `context`, the `spaces` to
//! open, the session `setups` to start (each with an optional project) and the `screen` to show. Switching to a
//! workspace only applies the layout. `workspaces.open` is the separate, explicit step that launches: it previews
//! every part by asking `spaces.launch` and `sessions.new` for their own previews, and on confirm runs each through
//! that same guarded command, in order, reporting each result.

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
        "workspaces.open" => run(open),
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
    /// The work context opening sets: the page's `WorkContext` (`{kind, id, name, projects}`), or none.
    pub context: Option<Value>,
    /// Ids of the spaces to open, in order (`spaces.launch`).
    pub spaces: Vec<String>,
    /// The sessions to start, in order, after the spaces (`sessions.new`).
    pub setups: Vec<SetupRef>,
    /// The screen to show once opened (a path such as `/running`), or none.
    pub screen: Option<String>,
    pub created: String,
    pub updated: String,
}

/// One session a workspace starts: a saved setup, in a project when one is named. Without a project the setup's
/// own folder is used, then the workspace's context, as `sessions.new` decides.
#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct SetupRef {
    pub setup: String,
    pub project: Option<String>,
}

/// The most spaces or setups one workspace may name.
const LAUNCH_LIMIT: usize = 32;

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
struct Store {
    version: u32,
    workspaces: Vec<Workspace>,
    /// The workspace saved most recently; the one to open with.
    last: Option<String>,
}

/// The name of each space id, or `None` for one `spaces.launch` would refuse.
type SpaceNames = Box<dyn Fn(&[String]) -> Result<Vec<(String, Option<String>)>>>;
/// Every saved setup's id and name.
type SetupNames = Box<dyn Fn() -> Result<Vec<(String, String)>>>;
/// Runs another domain's command (`spaces.launch` or `sessions.new`) with the arguments given.
type Runner = Box<dyn Fn(&str, &Value) -> Result<Value>>;

/// Where the store lives, and how the other domains are reached. Tests build their own so they never touch the
/// real data folder, spaces, setups or terminals.
pub(crate) struct Env {
    dir: PathBuf,
    space_names: SpaceNames,
    setup_names: SetupNames,
    run: Runner,
}

/// The only commands `workspaces.open` runs.
const OPENS: [&str; 2] = ["spaces.launch", "sessions.new"];

impl Env {
    fn real() -> Env {
        Env {
            dir: util::data_dir(),
            space_names: Box::new(super::spaces::space_names),
            setup_names: Box::new(super::sessions::setup_names),
            run: Box::new(|cmd, args| {
                if !OPENS.contains(&cmd) {
                    bail!("a workspace does not run {cmd}");
                }
                crate::dispatch(cmd, args.clone())
            }),
        }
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

/// A work context as the page's `WorkContext` has it, with only its known keys, or none for `null`.
fn clean_context(raw: &Value) -> Result<Option<Value>> {
    if raw.is_null() {
        return Ok(None);
    }
    let text = |k: &str| raw.get(k).and_then(|v| v.as_str()).map(str::trim).filter(|s| !s.is_empty());
    let (Some(kind), Some(id), Some(name)) = (text("kind"), text("id"), text("name")) else {
        bail!("The context must name its kind, id and name.");
    };
    if kind != "space" && kind != "project" {
        bail!("The context must be a space or a project, not “{kind}”.");
    }
    let projects: Vec<String> = match raw.get("projects") {
        None | Some(Value::Null) => vec![],
        Some(Value::Array(a)) if a.iter().all(|p| p.as_str().map(|p| p.starts_with('/')).unwrap_or(false)) => a.iter().filter_map(|p| p.as_str().map(String::from)).collect(),
        Some(_) => bail!("The context's projects must be a list of full folder paths."),
    };
    if projects.len() > 64 {
        bail!("The context names too many projects ({}; the most is 64).", projects.len());
    }
    Ok(Some(json!({ "kind": kind, "id": id, "name": name, "projects": projects })))
}

/// A screen path such as `/running?tab=ports`, or none for `null` or blank.
fn clean_screen(raw: &Value) -> Result<Option<String>> {
    let screen = match raw {
        Value::Null => return Ok(None),
        Value::String(s) if s.trim().is_empty() => return Ok(None),
        Value::String(s) => s.trim().to_string(),
        _ => bail!("The screen must be a path such as /running."),
    };
    if !screen.starts_with('/') || screen.starts_with("//") || screen.len() > 2000 || screen.chars().any(char::is_control) {
        bail!("The screen must be a path in MacBolt such as /running, not “{screen}”.");
    }
    Ok(Some(screen))
}

/// The spaces to open: known ids only, each once, in the order given. An unknown id is refused by name.
fn clean_spaces(env: &Env, raw: &Value) -> Result<Vec<String>> {
    let ids: Vec<String> = match raw {
        Value::Null => vec![],
        Value::Array(a) if a.iter().all(|v| v.is_string()) => a.iter().filter_map(|v| v.as_str()).map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).collect(),
        _ => bail!("The spaces must be a list of space ids."),
    };
    let mut seen = std::collections::HashSet::new();
    let ids: Vec<String> = ids.into_iter().filter(|id| seen.insert(id.clone())).collect();
    if ids.len() > LAUNCH_LIMIT {
        bail!("A workspace can open at most {LAUNCH_LIMIT} spaces.");
    }
    if ids.is_empty() {
        return Ok(ids);
    }
    let unknown: Vec<String> = (env.space_names)(&ids)?.into_iter().filter(|(_, name)| name.is_none()).map(|(id, _)| id).collect();
    if !unknown.is_empty() {
        bail!("{} not known: {}. Pick the spaces again from the Spaces list.", if unknown.len() == 1 { "This space is" } else { "These spaces are" }, unknown.join(", "));
    }
    Ok(ids)
}

/// The sessions to start: saved setups only, each in a full folder path when one is named.
fn clean_setups(env: &Env, raw: &Value) -> Result<Vec<SetupRef>> {
    let refs: Vec<SetupRef> = match raw {
        Value::Null => vec![],
        Value::Array(_) => serde_json::from_value(raw.clone()).map_err(|e| anyhow!("The setups must be a list of {{setup, project?}}: {e}"))?,
        _ => bail!("The setups must be a list of {{setup, project?}}."),
    };
    let refs: Vec<SetupRef> = refs
        .into_iter()
        .map(|r| SetupRef { setup: r.setup.trim().to_string(), project: r.project.map(|p| p.trim().to_string()).filter(|p| !p.is_empty()) })
        .collect();
    if refs.len() > LAUNCH_LIMIT {
        bail!("A workspace can start at most {LAUNCH_LIMIT} sessions.");
    }
    if let Some(r) = refs.iter().find(|r| r.setup.is_empty()) {
        bail!("Each session needs a setup{}.", r.project.as_deref().map(|p| format!(" (the one in {p} has none)")).unwrap_or_default());
    }
    if let Some(p) = refs.iter().filter_map(|r| r.project.as_deref()).find(|p| !p.starts_with('/') && !p.starts_with("~/")) {
        bail!("A session's project must be a full folder path, not “{p}”.");
    }
    if refs.is_empty() {
        return Ok(refs);
    }
    let known = (env.setup_names)().map_err(|e| anyhow!("The saved setups could not be read ({e:#}), so the workspace's sessions could not be checked."))?;
    let mut unknown: Vec<&str> = refs.iter().map(|r| r.setup.as_str()).filter(|id| !known.iter().any(|(k, _)| k == id)).collect();
    unknown.dedup();
    if !unknown.is_empty() {
        bail!("{} not known: {}. Pick the setups again from Sessions → Setups.", if unknown.len() == 1 { "This setup is" } else { "These setups are" }, unknown.join(", "));
    }
    Ok(refs)
}

/// "2 spaces and 1 session", or "nothing to open".
fn launch_words(spaces: usize, setups: usize) -> String {
    let plural = |n: usize, one: &str, many: &str| format!("{n} {}", if n == 1 { one } else { many });
    match (spaces, setups) {
        (0, 0) => "nothing to open".into(),
        (s, 0) => plural(s, "space", "spaces"),
        (0, k) => plural(k, "session", "sessions"),
        (s, k) => format!("{} and {}", plural(s, "space", "spaces"), plural(k, "session", "sessions")),
    }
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

/// `{id?, name, layout?, context?, spaces?, setups?, screen?}`. Without an id a new workspace is added (a layout is
/// then needed); with one, that workspace is updated: a key left out keeps what it holds, so saving the layout
/// alone keeps what the workspace opens, and editing what it opens keeps the layout. Spaces and setups are checked
/// against the ones that exist, and unknown ids are refused by name.
fn save(env: &Env, args: &Value) -> Result<Value> {
    let id: Option<String> = util::arg_opt(args, "id");
    let raw: String = util::arg(args, "name")?;
    // A key that is there, even as null (which clears it), is given; a key left out is not.
    let given = |k: &str| args.get(k);
    let mut store = env.load()?;
    let name = clean_name(&store, &raw, id.as_deref())?;
    let existing = id.as_deref().map(|id| find(&store, id).cloned()).transpose()?;
    let layout = match (given("layout").filter(|v| !v.is_null()), &existing) {
        (Some(v), _) => clean_layout(v.clone())?,
        (None, Some(w)) => w.layout.clone(),
        (None, None) => bail!("A new workspace needs a layout."),
    };
    let base = existing.clone().unwrap_or_default();
    let context = match given("context") {
        Some(v) => clean_context(v)?,
        None => base.context,
    };
    let screen = match given("screen") {
        Some(v) => clean_screen(v)?,
        None => base.screen,
    };
    let spaces = match given("spaces") {
        Some(v) => clean_spaces(env, v)?,
        None => base.spaces,
    };
    let setups = match given("setups") {
        Some(v) => clean_setups(env, v)?,
        None => base.setups,
    };
    let stamp = now();
    let workspace = Workspace {
        id: existing.as_ref().map(|w| w.id.clone()).unwrap_or_else(|| fresh_id(&store, &name)),
        name: name.clone(),
        layout,
        context,
        spaces,
        setups,
        screen,
        created: existing.as_ref().map(|w| w.created.clone()).unwrap_or_else(|| stamp.clone()),
        updated: stamp,
    };
    // The shown line has the id only when it already exists: a new one is minted on save. The layout is shown only
    // when it is sent, and what the workspace opens only when that is.
    let mut shown = serde_json::Map::new();
    if let Some(id) = &id {
        shown.insert("id".into(), json!(id));
    }
    shown.insert("name".into(), json!(name));
    if given("layout").is_some() {
        shown.insert("layout".into(), json!("…"));
    }
    if given("context").is_some() {
        shown.insert("context".into(), json!(workspace.context.as_ref().and_then(|c| c["name"].as_str())));
    }
    if given("spaces").is_some() {
        shown.insert("spaces".into(), json!(workspace.spaces));
    }
    if given("setups").is_some() {
        shown.insert("setups".into(), json!(workspace.setups));
    }
    if given("screen").is_some() {
        shown.insert("screen".into(), json!(workspace.screen));
    }
    let launches = ["context", "spaces", "setups", "screen"].iter().any(|k| given(k).is_some());
    let effect = if launches {
        format!("Saves the workspace “{name}”. Opening it: {}.", launch_words(workspace.spaces.len(), workspace.setups.len()))
    } else {
        format!("Saves the workspace “{name}”.")
    };
    let p = preview("workspaces.save", effect, Value::Object(shown), false);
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
    // The copy opens the same things as the original.
    let copy = Workspace { id: fresh_id(&store, &name), name: name.clone(), created: stamp.clone(), updated: stamp, ..source.clone() };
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

/// One part of opening a workspace: the command that does it, and what that command's own preview said.
struct Part {
    kind: &'static str,
    id: String,
    name: String,
    cmd: &'static str,
    args: Value,
    preview: Value,
    /// What the part's preview said it would start (`spaces.launch`), sent back when it is confirmed.
    expect: Value,
    problem: Option<String>,
}

impl Part {
    fn summary(&self, n: usize) -> Value {
        json!({
            "n": n,
            "kind": self.kind,
            "id": self.id,
            "name": self.name,
            "cmd": self.cmd,
            "effect": self.preview["effect"],
            "command": self.preview["command"],
            "cwd": self.preview["cwd"],
            "destructive": self.preview["destructive"] == true,
            "problem": self.problem,
        })
    }
}

/// The context opening uses: the workspace's own, else the one its layout holds (files saved before a workspace
/// had its own context).
fn context_of(ws: &Workspace) -> Option<Value> {
    ws.context.clone().or_else(|| ws.layout.get("context").and_then(|c| clean_context(c).ok().flatten()))
}

/// The screen to show once opened: the workspace's own, else the layout's.
fn screen_of(ws: &Workspace) -> Option<String> {
    ws.screen.clone().or_else(|| ws.layout.get("screen").and_then(|s| clean_screen(s).ok().flatten()))
}

/// Every part, in order (the spaces, then the sessions), each with the preview its own command gives now. A part
/// that cannot be previewed keeps the reason, and is skipped rather than failing the whole workspace.
fn parts(env: &Env, ws: &Workspace, context: Option<&Value>) -> Vec<Part> {
    let space_names: Vec<(String, Option<String>)> = (env.space_names)(&ws.spaces).unwrap_or_default();
    let setup_names: Vec<(String, String)> = (env.setup_names)().unwrap_or_default();
    let mut out = Vec::new();
    for id in &ws.spaces {
        let name = space_names.iter().find(|(s, _)| s == id).and_then(|(_, n)| n.clone()).unwrap_or_else(|| id.clone());
        out.push(Part { kind: "space", id: id.clone(), name, cmd: "spaces.launch", args: json!({ "id": id }), preview: Value::Null, expect: Value::Null, problem: None });
    }
    for r in &ws.setups {
        let name = setup_names.iter().find(|(s, _)| s == &r.setup).map(|(_, n)| n.clone()).unwrap_or_else(|| r.setup.clone());
        let mut args = json!({ "setup": r.setup });
        if let Some(p) = &r.project {
            args["project"] = json!(p);
        }
        // `sessions.new` starts in the named project, else the setup's own folder, else the context's first project.
        if let Some(c) = context {
            args["context"] = c.clone();
        }
        out.push(Part { kind: "session", id: r.setup.clone(), name, cmd: "sessions.new", args, preview: Value::Null, expect: Value::Null, problem: None });
    }
    for part in &mut out {
        match (env.run)(part.cmd, &part.args) {
            Ok(v) if v["preview"].is_object() => {
                part.preview = v["preview"].clone();
                part.expect = v["expect"].clone();
            }
            Ok(_) => part.problem = Some(format!("{} did not answer with a preview", part.cmd)),
            Err(e) => part.problem = Some(format!("{e:#}")),
        }
    }
    out
}

/// `workspaces.open {id, confirm?}`: opens the workspace's spaces and starts its sessions, in that order. The
/// preview lists every part with the exact preview its own command gives (`spaces.launch`, `sessions.new`), and
/// is destructive when any part's is. Confirmed, each part runs through that same guarded command, and the answer
/// reports each one: a part that fails or cannot start is named, and the others still run. The answer also holds
/// the `context` and `screen` the page applies afterwards; switching to a workspace never launches anything.
fn open(env: &Env, args: &Value) -> Result<Value> {
    let id: String = util::arg(args, "id")?;
    let ws = find(&env.load()?, &id)?.clone();
    if ws.spaces.is_empty() && ws.setups.is_empty() {
        bail!("The workspace “{}” opens nothing yet: choose its spaces or session setups in Edit workspace.", ws.name);
    }
    let context = context_of(&ws);
    let screen = screen_of(&ws);
    let parts = parts(env, &ws, context.as_ref());
    let blocked = parts.iter().filter(|p| p.problem.is_some()).count();
    let destructive = parts.iter().any(|p| p.problem.is_none() && p.preview["destructive"] == true);

    let mut lines = Vec::new();
    for (n, p) in parts.iter().enumerate() {
        let what = if p.kind == "space" { format!("Space “{}”", p.name) } else { format!("Session “{}”", p.name) };
        match &p.problem {
            Some(why) => lines.push(format!("{}. {what}: skipped, {why}", n + 1)),
            None => {
                lines.push(format!("{}. {what}: {}", n + 1, p.preview["effect"].as_str().unwrap_or("")));
                for l in p.preview["command"].as_str().unwrap_or("").lines() {
                    lines.push(format!("   {l}"));
                }
            }
        }
    }
    let mut effect = String::new();
    if destructive {
        effect.push_str("One of these may delete, reset or publish something, so read them first. ");
    }
    let spaces = parts.iter().filter(|p| p.kind == "space" && p.problem.is_none()).count();
    let sessions = parts.iter().filter(|p| p.kind == "session" && p.problem.is_none()).count();
    effect.push_str(&format!("Opens the workspace “{}”: {}, in this order.", ws.name, launch_words(spaces, sessions)));
    if blocked > 0 {
        effect.push_str(&format!(" {blocked} cannot start and will be skipped."));
    }
    if let Some(name) = context.as_ref().and_then(|c| c["name"].as_str()) {
        effect.push_str(&format!(" Then the window's context becomes {name}"));
        effect.push_str(&match &screen {
            Some(s) => format!(" and it shows {s}."),
            None => ".".into(),
        });
    } else if let Some(s) = &screen {
        effect.push_str(&format!(" Then the window shows {s}."));
    }
    let p = Preview { effect, command: lines.join("\n"), cwd: None, destructive };
    let items: Vec<Value> = parts.iter().enumerate().map(|(n, p)| p.summary(n + 1)).collect();
    // The page sends back the command list it showed (`expect`). Confirming recomputes every part's preview, so when
    // the workspace, a space or a setup changed since, what would run is not what was read: refuse, never run it.
    if args["confirm"] == true {
        if let Some(expect) = args.get("expect").and_then(|v| v.as_str()) {
            if expect != p.command {
                bail!("What opening “{}” does has changed since its preview, so nothing was started. Look at the new preview and open it again.", ws.name);
            }
        }
    }
    if let Some(mut v) = util::guard(args, &p) {
        v["items"] = json!(items);
        v["context"] = json!(context);
        v["screen"] = json!(screen);
        return Ok(v);
    }

    let mut results = Vec::new();
    for (n, part) in parts.iter().enumerate() {
        let mut r = json!({ "n": n + 1, "kind": part.kind, "id": part.id, "name": part.name, "cmd": part.cmd });
        if let Some(why) = &part.problem {
            // Never run what was not previewed: a part that could not be previewed is reported, not tried.
            r["ok"] = json!(false);
            r["skipped"] = json!(true);
            r["message"] = json!(why);
            results.push(r);
            continue;
        }
        let mut confirmed = part.args.clone();
        confirmed["confirm"] = json!(true);
        if !part.expect.is_null() {
            confirmed["expect"] = part.expect.clone();
        }
        match (env.run)(part.cmd, &confirmed) {
            Ok(v) if v["dryRun"] == true => {
                r["ok"] = json!(true);
                r["skipped"] = json!(true);
                r["message"] = json!("Preview only: nothing was started");
            }
            Ok(v) => {
                let ok = v["done"] == true && v["ok"] != false;
                r["ok"] = json!(ok);
                r["skipped"] = json!(false);
                let said = v["message"].as_str().filter(|m| !m.is_empty()).map(String::from);
                let err = v["stderr"].as_str().map(str::trim).filter(|m| !m.is_empty()).map(String::from);
                r["message"] = json!(if ok { said.unwrap_or_else(|| "Done".into()) } else { err.or(said).unwrap_or_else(|| "It did not start".into()) });
                if v.get("steps").is_some() {
                    r["steps"] = v["steps"].clone();
                }
            }
            Err(e) => {
                r["ok"] = json!(false);
                r["skipped"] = json!(false);
                r["message"] = json!(format!("{e:#}"));
            }
        }
        results.push(r);
    }
    let failed = results.iter().filter(|r| r["ok"] == false).count();
    let total = results.len();
    let message = if failed == 0 { format!("Opened {}: {}", ws.name, launch_words(spaces, sessions)) } else { format!("Opened {} of {total} parts of {}", total - failed, ws.name) };
    let problems: Vec<String> = results.iter().filter(|r| r["ok"] == false).map(|r| format!("{}: {}", r["name"].as_str().unwrap_or(""), r["message"].as_str().unwrap_or(""))).collect();
    Ok(json!({
        "done": true,
        "ok": failed < total,
        "message": message,
        "stdout": null,
        "stderr": if problems.is_empty() { Value::Null } else { json!(problems.join("\n")) },
        "items": results,
        "context": context,
        "screen": screen,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A temporary data folder and no dry run, so a confirmed write lands in it and nowhere else.
    fn fixture() -> (tempfile::TempDir, Env, std::sync::MutexGuard<'static, ()>) {
        let guard = util::test_lock();
        std::env::remove_var("BOLT_DRY_RUN");
        let data = tempfile::tempdir().unwrap();
        let env = fake_env(data.path(), Calls::default());
        (data, env, guard)
    }

    /// Every call a workspace made to another domain: the command and its arguments.
    pub(super) type Calls = std::rc::Rc<std::cell::RefCell<Vec<(String, Value)>>>;

    /// An `Env` whose spaces, setups and launches are stand-ins: nothing real is read, opened or started.
    ///
    /// - Spaces `s-good`, `s-risky` and `s-broken` exist; `s-gone` was deleted after it was saved.
    /// - `s-risky` previews as destructive; `s-broken` previews but fails when run.
    /// - Setups `review` and `codex` exist; `codex` previews but its runtime is missing when run.
    /// - `sessions.new` needs a folder: the `project` given, else the context's first project, as the real one.
    pub(super) fn fake_env(dir: &std::path::Path, calls: Calls) -> Env {
        let space_names: SpaceNames = Box::new(|ids: &[String]| {
            Ok(ids
                .iter()
                .map(|id| {
                    let name = match id.as_str() {
                        "s-good" => Some("Good"),
                        "s-risky" => Some("Risky"),
                        "s-broken" => Some("Broken"),
                        _ => None,
                    };
                    (id.clone(), name.map(String::from))
                })
                .collect())
        });
        let setup_names: SetupNames = Box::new(|| Ok(vec![("review".into(), "Review".into()), ("codex".into(), "Codex run".into())]));
        let run: Runner = Box::new(move |cmd: &str, args: &Value| {
            calls.borrow_mut().push((cmd.to_string(), args.clone()));
            let confirmed = args["confirm"] == true;
            match cmd {
                "spaces.launch" => {
                    let id = args["id"].as_str().unwrap_or("");
                    let destructive = id == "s-risky";
                    match (id, confirmed) {
                        ("s-gone", _) => bail!("There is no space with the id s-gone"),
                        (_, false) => Ok(json!({ "preview": { "effect": format!("Opens 2 things for {id} in Ghostty."), "command": "1. cd /p && npm run dev\n2. open https://example.test", "cwd": null, "destructive": destructive }, "expect": [id] })),
                        ("s-broken", true) => Ok(json!({ "done": true, "ok": false, "message": "Opened 0 of 1 things for Broken", "stderr": "dev: port 5173 is taken" })),
                        (_, true) => Ok(json!({ "done": true, "ok": true, "message": format!("Opened {id}: 2 things"), "steps": [{ "id": "dev", "ok": true }] })),
                    }
                }
                "sessions.new" => {
                    let folder = args["project"].as_str().or_else(|| args.pointer("/context/projects/0").and_then(|p| p.as_str()));
                    let Some(folder) = folder else { bail!("pick the project to start the session in") };
                    match (args["setup"].as_str(), confirmed) {
                        (_, false) => Ok(json!({ "preview": { "effect": format!("Opens Ghostty in {folder} and runs: claude"), "command": format!("cd {folder} && claude"), "cwd": folder, "destructive": false } })),
                        (Some("codex"), true) => bail!("Codex is not installed"),
                        (_, true) => Ok(json!({ "done": true, "ok": true, "message": format!("Started Claude Code in {folder}") })),
                    }
                }
                _ => bail!("not a command a workspace runs: {cmd}"),
            }
        });
        Env { dir: dir.to_path_buf(), space_names, setup_names, run }
    }

    /// Writes a workspace straight into the store, as a hand edit or an older save would leave it.
    pub(super) fn put(env: &Env, ws: Workspace) {
        let mut store = env.load().unwrap();
        store.workspaces.retain(|w| w.id != ws.id);
        store.workspaces.push(ws);
        env.write(&store).unwrap();
    }

    pub(super) fn context() -> Value {
        json!({ "kind": "space", "id": "s-good", "name": "Good", "projects": ["/ctx/one", "/ctx/two"] })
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

#[cfg(test)]
mod launch_tests {
    use super::tests_support::*;
    use super::*;

    #[test]
    fn save_checks_what_a_workspace_opens_and_names_what_is_unknown() {
        let (_data, env, _calls, _lock) = setup();
        let new = |extra: Value| {
            let mut a = json!({ "name": "Launch week", "layout": { "sidebarWidth": 220 } });
            for (k, v) in extra.as_object().unwrap() {
                a[k] = v.clone();
            }
            save(&env, &a)
        };
        let err = |extra: Value| new(extra).unwrap_err().to_string();
        assert!(err(json!({ "spaces": ["s-good", "s-nope", "s-gone"] })).contains("These spaces are not known: s-nope, s-gone"));
        assert!(err(json!({ "setups": [{ "setup": "review" }, { "setup": "ghost" }] })).contains("This setup is not known: ghost"));
        assert!(err(json!({ "setups": [{ "setup": "" }] })).contains("needs a setup"));
        assert!(err(json!({ "setups": [{ "setup": "review", "project": "relative/folder" }] })).contains("full folder path"));
        assert!(err(json!({ "spaces": "s-good" })).contains("list of space ids"));
        assert!(err(json!({ "context": { "kind": "team", "id": "x", "name": "X" } })).contains("space or a project"));
        assert!(err(json!({ "context": { "kind": "project", "id": "/p" } })).contains("kind, id and name"));
        assert!(err(json!({ "context": { "kind": "project", "id": "/p", "name": "p", "projects": ["p"] } })).contains("full folder paths"));
        assert!(err(json!({ "screen": "javascript:alert(1)" })).contains("path in MacBolt"));
        assert!(err(json!({ "screen": "//evil.test" })).contains("path in MacBolt"));
        assert!(env.load().unwrap().workspaces.is_empty(), "nothing refused was written");

        let extra = json!({
            "context": context(),
            "spaces": ["s-good", "s-good", " s-risky "],
            "setups": [{ "setup": "review" }, { "setup": "codex", "project": " /p/site " }],
            "screen": "/running?tab=ports",
        });
        let out = new(extra.clone()).unwrap();
        assert_eq!(out["preview"]["effect"], "Saves the workspace “Launch week”. Opening it: 2 spaces and 2 sessions.");
        let command = out["preview"]["command"].as_str().unwrap();
        assert!(command.contains(r#""context":"Good","spaces":["s-good","s-risky"]"#), "{command}");
        let mut confirmed = extra;
        confirmed["confirm"] = json!(true);
        let ws = new(confirmed).unwrap()["workspace"].clone();
        assert_eq!(ws["spaces"], json!(["s-good", "s-risky"]), "each space once, in order, trimmed");
        assert_eq!(ws["setups"], json!([{ "setup": "review", "project": null }, { "setup": "codex", "project": "/p/site" }]));
        assert_eq!(ws["context"]["projects"], json!(["/ctx/one", "/ctx/two"]));
        assert_eq!(ws["screen"], "/running?tab=ports");

        // The header's Save sends the layout only: what the workspace opens is kept, and the line is as before.
        let out = save(&env, &json!({ "id": "w-launch-week", "name": "Launch week", "layout": { "sidebarWidth": 300 } })).unwrap();
        assert_eq!(out["preview"]["effect"], "Saves the workspace “Launch week”.");
        assert_eq!(out["preview"]["command"], r#"boltctl workspaces.save '{"id":"w-launch-week","name":"Launch week","layout":"…"}'"#);
        save(&env, &json!({ "id": "w-launch-week", "name": "Launch week", "layout": { "sidebarWidth": 300 }, "confirm": true })).unwrap();
        let kept = env.load().unwrap().workspaces[0].clone();
        assert_eq!(kept.spaces, vec!["s-good", "s-risky"]);
        assert_eq!(kept.setups.len(), 2);
        assert_eq!(kept.layout, json!({ "sidebarWidth": 300 }));

        // Edit workspace sends what it opens and no layout: the layout is kept. Null clears the context.
        save(&env, &json!({ "id": "w-launch-week", "name": "Launch week", "spaces": [], "context": null, "confirm": true })).unwrap();
        let kept = env.load().unwrap().workspaces[0].clone();
        assert!(kept.spaces.is_empty() && kept.context.is_none());
        assert_eq!(kept.setups.len(), 2);
        assert_eq!(kept.layout, json!({ "sidebarWidth": 300 }));
        assert!(save(&env, &json!({ "name": "No layout" })).unwrap_err().to_string().contains("needs a layout"));

        // A copy opens the same things.
        let copy = duplicate(&env, &json!({ "id": "w-launch-week", "confirm": true })).unwrap();
        assert_eq!(copy["workspace"]["setups"], json!([{ "setup": "review", "project": null }, { "setup": "codex", "project": "/p/site" }]));
        assert_eq!(copy["workspace"]["screen"], "/running?tab=ports");
    }

    #[test]
    fn an_old_file_without_launch_items_still_reads() {
        let (_data, env, _calls, _lock) = setup();
        std::fs::create_dir_all(env.dir.join("ui")).unwrap();
        std::fs::write(env.store_file(), r#"{"version":1,"workspaces":[{"id":"w-old","name":"Old","layout":{"sidebarWidth":200}}],"last":"w-old"}"#).unwrap();
        let ws = &env.load().unwrap().workspaces[0];
        assert!(ws.spaces.is_empty() && ws.setups.is_empty() && ws.context.is_none() && ws.screen.is_none());
        assert!(open(&env, &json!({ "id": "w-old" })).unwrap_err().to_string().contains("opens nothing yet"));
    }

    #[test]
    fn open_previews_every_part_from_its_own_command_and_starts_nothing() {
        let (_data, env, calls, _lock) = setup();
        put(&env, workspace(vec!["s-good", "s-gone"], vec![("review", None), ("review", Some("/p/site"))], Some(context())));
        let out = open(&env, &json!({ "id": "w-day" })).unwrap();
        assert!(out.get("done").is_none());
        let p = &out["preview"];
        assert_eq!(p["destructive"], false);
        let effect = p["effect"].as_str().unwrap();
        assert!(effect.starts_with("Opens the workspace “Day”: 1 space and 2 sessions, in this order. 1 cannot start and will be skipped."), "{effect}");
        assert!(effect.ends_with("Then the window's context becomes Good and it shows /running."), "{effect}");
        let command = p["command"].as_str().unwrap();
        assert!(command.starts_with("1. Space “Good”: Opens 2 things for s-good in Ghostty.\n   1. cd /p && npm run dev\n"), "{command}");
        assert!(command.contains("2. Space “s-gone”: skipped, There is no space with the id s-gone"), "{command}");
        assert!(command.contains("3. Session “Review”: Opens Ghostty in /ctx/one and runs: claude\n   cd /ctx/one && claude"), "{command}");
        assert!(command.contains("4. Session “Review”: Opens Ghostty in /p/site"), "{command}");
        let items = out["items"].as_array().unwrap();
        assert_eq!(items.len(), 4);
        assert_eq!(items[2]["cwd"], "/ctx/one");
        assert_eq!(items[1]["problem"], "There is no space with the id s-gone");
        assert_eq!(out["context"]["name"], "Good");
        assert_eq!(out["screen"], "/running");
        // Each part was asked for its preview once, with the workspace's context for the sessions, and never confirmed.
        let calls = calls.borrow();
        assert_eq!(calls.len(), 4);
        assert!(calls.iter().all(|(_, a)| a.get("confirm").is_none()));
        assert_eq!(calls[2].1, json!({ "setup": "review", "context": context() }));
        assert_eq!(calls[3].1["project"], "/p/site");
    }

    #[test]
    fn open_confirmed_runs_each_part_in_order_and_reports_each_one() {
        let (_data, env, calls, _lock) = setup();
        put(&env, workspace(vec!["s-good", "s-gone", "s-broken"], vec![("review", None), ("codex", Some("/p/site"))], Some(context())));
        let out = open(&env, &json!({ "id": "w-day", "confirm": true })).unwrap();
        assert_eq!(out["done"], true);
        assert_eq!(out["ok"], true, "some parts opened");
        assert_eq!(out["message"], "Opened 2 of 5 parts of Day");
        let items = out["items"].as_array().unwrap();
        let summary: Vec<(&str, bool, bool)> = items.iter().map(|r| (r["id"].as_str().unwrap(), r["ok"] == true, r["skipped"] == true)).collect();
        assert_eq!(summary, vec![("s-good", true, false), ("s-gone", false, true), ("s-broken", false, false), ("review", true, false), ("codex", false, false)]);
        assert_eq!(items[0]["steps"], json!([{ "id": "dev", "ok": true }]));
        assert_eq!(items[2]["message"], "dev: port 5173 is taken");
        assert_eq!(items[4]["message"], "Codex is not installed");
        let stderr = out["stderr"].as_str().unwrap();
        assert!(stderr.contains("s-gone: There is no space") && stderr.contains("Broken: dev: port 5173 is taken") && stderr.contains("Codex run: Codex is not installed"), "{stderr}");
        // Confirmed runs went through the parts' own commands, in order; the part that could not be previewed was not tried.
        let ran: Vec<(String, String)> = calls
            .borrow()
            .iter()
            .filter(|(_, a)| a["confirm"] == true)
            .map(|(c, a)| (c.clone(), a["id"].as_str().or(a["setup"].as_str()).unwrap().to_string()))
            .collect();
        let want: Vec<(String, String)> = [("spaces.launch", "s-good"), ("spaces.launch", "s-broken"), ("sessions.new", "review"), ("sessions.new", "codex")].iter().map(|(a, b)| (a.to_string(), b.to_string())).collect();
        assert_eq!(ran, want);
    }

    #[test]
    fn open_fails_only_when_every_part_failed_and_is_destructive_when_a_part_is() {
        let (_data, env, _calls, _lock) = setup();
        put(&env, workspace(vec!["s-broken"], vec![("review", None)], None));
        let out = open(&env, &json!({ "id": "w-day", "confirm": true })).unwrap();
        assert_eq!(out["ok"], false);
        assert_eq!(out["items"][1]["message"], "pick the project to start the session in", "no project and no context: said, not hidden");

        put(&env, workspace(vec!["s-good", "s-risky"], vec![], None));
        let out = open(&env, &json!({ "id": "w-day" })).unwrap();
        assert_eq!(out["preview"]["destructive"], true);
        assert!(out["preview"]["effect"].as_str().unwrap().starts_with("One of these may delete"));
        assert_eq!(out["screen"], "/running");
    }

    #[test]
    fn open_uses_the_layouts_context_and_screen_when_the_workspace_has_none() {
        let (_data, env, calls, _lock) = setup();
        let mut ws = workspace(vec![], vec![("review", None)], None);
        ws.screen = None;
        ws.layout = json!({ "context": context(), "screen": "/today" });
        put(&env, ws);
        let out = open(&env, &json!({ "id": "w-day" })).unwrap();
        assert_eq!(out["screen"], "/today");
        assert_eq!(calls.borrow()[0].1["context"]["name"], "Good");
    }

    #[test]
    fn dry_run_previews_and_starts_nothing() {
        let (_data, env, calls, _lock) = setup();
        put(&env, workspace(vec!["s-good"], vec![("review", Some("/p/site"))], None));
        std::env::set_var("BOLT_DRY_RUN", "1");
        let out = open(&env, &json!({ "id": "w-day", "confirm": true }));
        std::env::remove_var("BOLT_DRY_RUN");
        let out = out.unwrap();
        assert_eq!(out["dryRun"], true);
        assert!(calls.borrow().iter().all(|(_, a)| a.get("confirm").is_none()), "no part was confirmed");
        assert!(open(&env, &json!({ "id": "w-nope" })).is_err());
    }

    #[test]
    fn confirming_refuses_when_what_runs_differs_from_the_preview_shown() {
        let (_data, env, calls, _lock) = setup();
        put(&env, workspace(vec!["s-good"], vec![("review", Some("/p/site"))], None));
        let shown = open(&env, &json!({ "id": "w-day" })).unwrap()["preview"]["command"].as_str().unwrap().to_string();
        // Edited elsewhere after the preview was read: a destructive space now opens first.
        put(&env, workspace(vec!["s-risky", "s-good"], vec![("review", Some("/p/site"))], None));
        calls.borrow_mut().clear();
        let err = open(&env, &json!({ "id": "w-day", "confirm": true, "expect": shown })).unwrap_err().to_string();
        assert!(err.contains("changed since its preview"), "{err}");
        assert!(calls.borrow().iter().all(|(_, a)| a.get("confirm").is_none()), "nothing was confirmed");
        // The preview as it is now is accepted.
        let now = open(&env, &json!({ "id": "w-day" })).unwrap()["preview"]["command"].as_str().unwrap().to_string();
        let out = open(&env, &json!({ "id": "w-day", "confirm": true, "expect": now })).unwrap();
        assert_eq!(out["done"], true);
        // Each space gets back what its own preview said it would start, so it can refuse too.
        let calls = calls.borrow();
        let sent: Vec<&Value> = calls.iter().filter(|(c, a)| c == "spaces.launch" && a["confirm"] == true).map(|(_, a)| &a["expect"]).collect();
        assert_eq!(sent, [&json!(["s-risky"]), &json!(["s-good"])]);
        assert!(calls.iter().filter(|(c, _)| c == "sessions.new").all(|(_, a)| a.get("expect").is_none()));
    }
}

#[cfg(test)]
mod tests_support {
    pub(super) use super::tests::{context, fake_env, put, Calls};
    use super::*;

    pub(super) fn setup() -> (tempfile::TempDir, Env, Calls, std::sync::MutexGuard<'static, ()>) {
        let guard = util::test_lock();
        std::env::remove_var("BOLT_DRY_RUN");
        let data = tempfile::tempdir().unwrap();
        let calls = Calls::default();
        let env = fake_env(data.path(), calls.clone());
        (data, env, calls, guard)
    }

    pub(super) fn workspace(spaces: Vec<&str>, setups: Vec<(&str, Option<&str>)>, context: Option<Value>) -> Workspace {
        Workspace {
            id: "w-day".into(),
            name: "Day".into(),
            layout: json!({}),
            context,
            spaces: spaces.into_iter().map(String::from).collect(),
            setups: setups.into_iter().map(|(s, p)| SetupRef { setup: s.into(), project: p.map(String::from) }).collect(),
            screen: Some("/running".into()),
            created: "2026-12-25T00:00:00Z".into(),
            updated: "2026-12-25T00:00:00Z".into(),
        }
    }
}
