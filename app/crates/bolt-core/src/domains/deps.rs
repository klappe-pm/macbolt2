//! deps: the dependency graph from the central cores (the agent-runtime-config source tree, the
//! `@klappe/design-system` package, the shared-components register) through their components to the
//! projects that use them, with what is out of date against the centre.
//!
//! Nothing here scans the disk on its own. The facts come from the owning domains through `dispatch`:
//! `config.inventory` (one call per kind) and `drift.list` for the source tree, `ds.status` for the design
//! system and its parts, `ds.componentControl` for the shared-components register. The only files read
//! here are each known project's `shared-components.json` (the project's own record of what it vendored)
//! and the source tree's `workbench/control-plane/data/observed-state.json` (when the runtimes last
//! synced). Pushing an update is the owning domain's command, previewed and confirmed there.
//!
//! Only three things count as a dependency: a matrix delivery that is on (`projects/roots/control-plane.md`),
//! a shared component switched on in the register or recorded in a project's `shared-components.json`, and
//! a design-system reference in a project's `package.json`. Prose and URLs never do.
//!
//! # Commands
//!
//! `deps.graph {context?: [project paths], kinds?: [kind]}` →
//! ```text
//! { available, readAt,
//!   nodes: [{ id, label, detail, tone, col, row, type: "core" | "component" | "project",
//!             to: route or null,
//!             // cores:       core ("source" | "ds" | "shared"), found; `to` is the owning domain's screen
//!             //              (/config, /components, /components/control): there is no core screen of its own yet
//!             // components:  kind, kindLabel, core, componentId, unresolved (true: loaded somewhere, not in the source)
//!             // projects:    project (full path, or "global" for the runtimes on this Mac, or "scope:<id>" for a
//!             //              control-plane project with no checkout here), known, outsideFilter, uses, outOfDate }],
//!   edges: [{ from, to, label, state, tone, driftTo }],
//!   cores: [{ id, label, path, found, detail, lastSync, latest, reason, fix, to, components }],
//!   counts: { components, componentsDrawn, projects, projectsDrawn, edges, uses,
//!             byState: { current, notChecked, behind, drifted, missing, unresolved } },
//!   hidden: { components, filtered, projects, byKind: { kind: n } },
//!   notes: [string] }
//! ```
//! `hidden.components` counts what the 60-cap left out, `hidden.filtered` what a `kinds` filter left out
//! (`byKind` is its breakdown); a page that wants everything not drawn adds the two.
//! Project paths are followed through symlinks and spelled the way Projects lists them, so `project:<path>`
//! and `/projects/<id>` match `projects.list` even when the matrix or the register names a link.
//! Columns: 0 the cores, 1 the components, 2 the projects. `from` and `to` on an edge are node ids (the
//! Flow contract); `driftTo` is the drift record (`/drift/<id>`) when the delivery is listed there.
//! Edge `state`: `current`, `notChecked` (nothing could be compared: the matrix says on but the project has
//! no checkout on this Mac, the project uses the design system without naming a version, or the centre
//! itself is not here), `behind` (an older version than the centre), `drifted` (the loaded copy differs),
//! `missing` (on at the centre, nothing in the project), `unresolved` (recorded by the project or loaded by
//! a runtime, not in the centre).
//! Shared components have two records that are compared: the register (`registry/projects.json`, centre side)
//! and each project's `shared-components.json` (project side). Both agree on a version → current; the project's
//! version is older → behind; register on, no project record → missing; project record, register off or no such
//! component → unresolved. Tone: current and notChecked → none; behind, drifted and a source-tree delivery that
//! is missing (switched on, not loaded yet: a sync delivers it) → warn; unresolved and a missing shared component
//! (nothing delivers it) → stop. A component or project node takes the worst tone of its uses; an unresolved
//! component is stop. Node ids: `core:<id>`, `component:<kind>/<id>`, `project:<path>`.
//! Component ids: `<kind>/<option id>` for the source tree (`skills/code-review`), `dsVersion`,
//! `dsParts/<part>`, `shared/<name>`. Kinds: skills, rules, hooks, mcp, agents, plugins, commands,
//! dsVersion, dsParts, shared.
//! A project outside `context` is still returned, with `outsideFilter: true`. When more than 60 components
//! have edges, the drawn set keeps every component with a non-current edge (or of a kind `kinds` asks for)
//! and the design-system version, fills up to 60 with current ones, and `hidden` says how many were left out; projects that only hidden
//! components reach are left out too and counted.
//!
//! `deps.project {project}` → `{ project, projectName, known, to, scope, counts, rows: [{ id, component, kind,
//! kindLabel, core, coreLabel, adopted, detail, latest, latestSource, changed, state, stateLabel, tone, since, source,
//! to, driftTo, push, pushNote, suggested }], pushAll, pushShared, notes }`. `latestSource` is where the centre's side was read
//! (the component's file or folder in its core: `<design system>/releases` for the design-system version), or null. `adopted` is short (a version, "3 of 9 files", a state word);
//! `detail` is the owning domain's sentence about it. `project` is a full path (tilde allowed; a relative path is
//! refused, a trailing slash or `..` is resolved), `global` for the runtimes on this Mac, or `scope:<id>`.
//! `latest` is the centre's version; it is null for source-tree components, which have no version: `changed`
//! carries the date their source last changed. `source` is the file that records the adoption: the control-plane
//! matrix for a managed delivery, the runtime file it was loaded from for an unmanaged one.
//! `push` is the owning domain's guarded command as an ActionDef: `config.syncProject {project: <scope id>}`
//! for a source-tree component (it syncs the whole project, so the label says "Sync project"),
//! `ds.upgrade {id, version}` for a design system that is behind, null with a `pushNote` for design-system parts
//! (they move with the version). A shared component that is behind in a project on this Mac is carried by Component
//! updates (`updates.*`): its push is `updates.prepare {project, component}` (a tested branch in a worktree beside the
//! project), `updates.publish {project, component}` once a prepared branch whose checks passed is on disk, or a link
//! to the pull request (`/pulls/<slug#n>`) once one was opened. A major keeps a `pushNote` that its pull request
//! waits for approval. When the component-updates command line is not on this Mac, or for any other shared case,
//! the push is null and the `pushNote` names the fix: copy the newer version in (behind, no command line), copy it in
//! or switch it off in Component control (missing), the checkout to clone (not checked), the register entry to add
//! (a project the register does not list), or the record to remove (unresolved). `deps.project` also answers
//! `pushShared`: `updates.prepare {project}` (every behind shared component at once) when any shared row can be
//! prepared, else null.
//!
//! `deps.component {id}` → `{ id, component, kind, kindLabel, core, coreLabel, source, latest, changed,
//! description, to, unresolved, usedBy: [{ project, projectName, known, adopted, detail, state, stateLabel, tone,
//! since, source, to, driftTo, push, pushNote }], notes }`. `id` with or without the `component:` prefix.
//!
//! # Honest states
//!
//! A core that is not on this Mac has a node with the detail "Not found at ~/…" (or "Not found on this Mac" when
//! no folder is set for it), tone stop, no edges and a `reason` and `fix` in `cores`. A shared component whose
//! centre folder has no component.json has `source: null` and says so in its description. When nothing at all is recorded, `notes` says so and why. Deliveries to
//! `~/.claude` and the other runtimes are drawn as one project node, "Runtimes on this Mac" (`global`).

use crate::domains::config;
use crate::util;
use anyhow::{anyhow, Result};
use rayon::prelude::*;
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};

const CAP: usize = 60;
const CONFIG_KINDS: &[&str] = &["skills", "rules", "hooks", "mcp", "agents", "plugins", "commands"];
const NO_EDGES: &str = "No dependencies are recorded. Only matrix deliveries, components.json entries and design-system references count.";
const SHARED_PUSH_NOTE: &str = "A shared component that is behind is updated by Component updates: Prepare makes and tests a branch in a worktree beside the project, and Publish opens its pull request. A missing or unknown one is fixed by hand.";
const SHARED_MAJOR_NOTE: &str = "A major release: Prepare makes and tests the branch, and its pull request waits for your approval. It never merges on its own.";
const SHARED_MISSING_NOTE: &str = "Nothing delivers a shared component into a project yet. Copy it into the project and record it in shared-components.json, or switch it off for this project in Component control.";
const SHARED_UNRESOLVED_NOTE: &str = "The centre has no component by this name. Remove it from the project's shared-components.json, or add it to shared-components.";
const PARTS_PUSH_NOTE: &str = "A part moves with the project's design-system version.";
const GLOBAL: &str = "global";
const GLOBAL_NAME: &str = "Runtimes on this Mac";
const SHARED_FILE: &str = "shared-components.json";
const OBSERVED_STATE: &str = "workbench/control-plane/data/observed-state.json";

pub fn dispatch(cmd: &str, args: &Value) -> Option<Result<Value>> {
    match cmd {
        "deps.graph" => Some(graph(args)),
        "deps.project" => Some(project(args)),
        "deps.component" => Some(component(args)),
        _ => None,
    }
}

// ---------------------------------------------------------------------------------------------
// States

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
enum State {
    Current,
    NotChecked,
    Behind,
    Drifted,
    Missing,
    Unresolved,
}

impl State {
    fn word(self) -> &'static str {
        match self {
            State::Current => "current",
            State::NotChecked => "notChecked",
            State::Behind => "behind",
            State::Drifted => "drifted",
            State::Missing => "missing",
            State::Unresolved => "unresolved",
        }
    }
    /// Plain words for a label or a cell.
    fn label(self) -> &'static str {
        match self {
            State::Current => "current",
            State::NotChecked => "not checked",
            State::Behind => "behind",
            State::Drifted => "drifted",
            State::Missing => "missing",
            State::Unresolved => "not in source",
        }
    }
    fn tone(self) -> &'static str {
        match self {
            State::Current | State::NotChecked => "none",
            State::Behind | State::Drifted => "warn",
            State::Missing | State::Unresolved => "stop",
        }
    }
    fn is_current(self) -> bool {
        matches!(self, State::Current | State::NotChecked)
    }
    /// How a delivery state from `config.inventory` reads here. `off` and unknown words are no edge.
    fn from_delivery(state: &str) -> Option<State> {
        match state {
            "in sync" => Some(State::Current),
            "not checked" => Some(State::NotChecked),
            "drifted" => Some(State::Drifted),
            "missing" => Some(State::Missing),
            "unmanaged" => Some(State::Unresolved),
            _ => None,
        }
    }
}

/// The worst of some tones: stop, then warn, then none.
fn worst_tone<'a>(tones: impl Iterator<Item = &'a str>) -> &'a str {
    tones.min_by_key(|t| tone_rank(t)).unwrap_or("none")
}

fn tone_rank(tone: &str) -> u8 {
    match tone {
        "stop" => 0,
        "warn" => 1,
        _ => 2,
    }
}

fn worst(states: impl Iterator<Item = State>) -> Option<State> {
    states.max()
}

// ---------------------------------------------------------------------------------------------
// Facts: everything the graph is built from, as plain data

#[derive(Clone, Debug)]
struct Core {
    id: &'static str,
    label: &'static str,
    /// Shown with `~`.
    path: Option<String>,
    found: bool,
    last_sync: Option<String>,
    latest: Option<String>,
    reason: Option<String>,
    fix: Option<String>,
}

#[derive(Clone, Debug)]
struct Component {
    /// `<kind>/<id>`, `dsVersion`, `dsParts/<part>` or `shared/<name>`.
    id: String,
    kind: String,
    name: String,
    core: &'static str,
    /// The file at the centre, shown with `~`.
    source: Option<String>,
    /// The centre's version, or the date its source last changed.
    latest: Option<String>,
    changed: Option<String>,
    description: String,
    to: String,
    /// Loaded somewhere, but not in the centre.
    unresolved: bool,
}

#[derive(Clone, Debug)]
struct Use {
    component: String,
    /// Full path, `global`, or `scope:<id>` for a control-plane project with no checkout here.
    project: String,
    project_name: String,
    /// The control-plane scope id, for `config.syncProject`.
    scope: Option<String>,
    /// The version, hash or state the project records: short, it labels an edge.
    adopted: String,
    /// One sentence on the state, when the owning domain gives one.
    detail: String,
    state: State,
    since: Option<String>,
    /// The file that records the adoption.
    source: Option<String>,
    /// The id Drift lists it under, when it does.
    drift_id: Option<String>,
    known: bool,
    /// Why there is no push and what to do instead, when the owning domain decides it per use (shared components).
    push_note: Option<String>,
    /// The push for a shared component, decided per use from Component updates' run logs.
    push: Option<Value>,
}

impl Use {
    /// The use's tone. A source-tree delivery that is switched on but not loaded yet is behind the source, and
    /// a sync delivers it: warn. Missing is stop only where nothing delivers it (a shared component the register
    /// switches on that the project does not record).
    fn tone(&self) -> &'static str {
        if self.state == State::Missing && self.scope.is_some() {
            "warn"
        } else {
            self.state.tone()
        }
    }
}

#[derive(Clone, Debug, Default)]
struct Facts {
    cores: Vec<Core>,
    components: Vec<Component>,
    uses: Vec<Use>,
    notes: Vec<String>,
    read_at: String,
}

/// What the owning domains answered, before it is read into facts. Tests build this by hand.
#[derive(Clone, Debug, Default)]
struct Inputs {
    source_root: Option<String>,
    last_sync: Option<String>,
    /// `(kind, config.inventory answer)`.
    inventories: Vec<(String, Value)>,
    drift: Value,
    ds: Value,
    control: Value,
    /// `(project path, shared-components.json)`.
    shared_files: Vec<(String, Value)>,
    /// Canonical path → the spelling `find_repos` lists it under, which is what `/projects/<id>` matches.
    known: BTreeMap<String, String>,
    /// Raw path → canonical path, for every project path the answers name that goes through a symlink.
    /// A path with no entry stands as it is.
    real: BTreeMap<String, String>,
    /// The component-updates command line is on this Mac, so a shared component that is behind can be prepared.
    updates_found: bool,
    /// Component updates' run logs (`updates::run_rows`), newest first.
    update_runs: Vec<Value>,
}

/// A project path as an answer names it → the spelling Projects lists it under, and whether it is one of
/// the person's projects. Unknown paths come back canonical, so two spellings of one folder merge.
fn resolve(inp: &Inputs, raw: &str) -> (String, bool) {
    let canonical = inp.real.get(raw).map(String::as_str).unwrap_or(raw);
    match inp.known.get(canonical) {
        Some(listed) => (listed.clone(), true),
        None => (canonical.to_string(), false),
    }
}

/// Every project path the answers name, before it is resolved.
fn paths_in(inp: &Inputs) -> BTreeSet<String> {
    let mut out: BTreeSet<String> = BTreeSet::new();
    for (_, inv) in &inp.inventories {
        out.extend(inv["scopes"].as_array().into_iter().flatten().filter_map(|s| str_of(s, "project")));
    }
    out.extend(inp.ds["projects"].as_array().into_iter().flatten().filter_map(|r| str_of(r, "project")));
    out.extend(inp.control["projects"].as_array().into_iter().flatten().filter_map(|p| str_of(p, "project").or_else(|| str_of(p, "path").map(|s| util::expand(&s).to_string_lossy().to_string()))));
    out.extend(inp.shared_files.iter().map(|(p, _)| p.clone()));
    out
}

/// A full path without its trailing slashes (the root keeps its one).
fn trim_slashes(p: &Path) -> PathBuf {
    let s = p.to_string_lossy();
    let t = s.trim_end_matches('/');
    PathBuf::from(if t.is_empty() { "/" } else { t })
}

/// A path the page gives: expanded, followed through symlinks (or just tidied when it does not exist), then
/// spelled the way Projects lists it, with whether Projects lists it. A relative path is refused: the page
/// always has the full one.
fn resolve_given(inp: &Inputs, given: &str) -> Result<(String, bool)> {
    let expanded = util::expand(given);
    if !expanded.is_absolute() {
        return Err(anyhow!("{given} is not a full path"));
    }
    let canonical = expanded.canonicalize().unwrap_or_else(|_| trim_slashes(&expanded));
    Ok(resolve(inp, &canonical.to_string_lossy()))
}

fn kind_label(kind: &str) -> &'static str {
    match kind {
        "skills" => "Skill",
        "rules" => "Rule",
        "hooks" => "Hook",
        "mcp" => "MCP server",
        "agents" => "Agent",
        "plugins" => "Plugin",
        "commands" => "Command",
        "runtimes" => "Runtime",
        "dsVersion" => "Design system",
        "dsParts" => "Design-system part",
        "shared" => "Shared component",
        _ => "Component",
    }
}

fn core_label(id: &str) -> &'static str {
    match id {
        "source" => "Source tree",
        "ds" => "Design system",
        "shared" => "Shared components",
        _ => "Core",
    }
}

/// Percent-encodes one URL segment the way the page's `fmt.enc` does.
fn urlencode(s: &str) -> String {
    let mut out = String::new();
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || b"-_.!~*'()".contains(&b) {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

/// Orders two dotted versions numerically ("0.1.10" after "0.1.9"). None when either is not a version;
/// an empty centre version counts as equal, since there is nothing to be behind.
fn version_order(a: &str, b: &str) -> Option<std::cmp::Ordering> {
    if a == b || b.is_empty() {
        return Some(std::cmp::Ordering::Equal);
    }
    let parse = |s: &str| -> Option<Vec<u64>> { s.trim().trim_start_matches('v').split('.').map(|p| p.split('-').next().unwrap_or("").parse::<u64>().ok()).collect() };
    let (x, y) = (parse(a)?, parse(b)?);
    let n = x.len().max(y.len());
    let at = |v: &Vec<u64>, i: usize| v.get(i).copied().unwrap_or(0);
    Some((0..n).map(|i| at(&x, i).cmp(&at(&y, i))).find(|o| o.is_ne()).unwrap_or(std::cmp::Ordering::Equal))
}

fn name_of(path: &str) -> String {
    Path::new(path).file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_else(|| path.to_string())
}

fn str_of(v: &Value, key: &str) -> Option<String> {
    v.get(key).and_then(|x| x.as_str()).filter(|s| !s.is_empty()).map(String::from)
}

fn now_iso() -> String {
    chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, true)
}

// ---------------------------------------------------------------------------------------------
// Gathering: the owning domains, through dispatch

fn ask(cmd: &str, args: Value) -> Value {
    crate::dispatch(cmd, args).unwrap_or_else(|e| json!({ "available": false, "reason": format!("{e:#}") }))
}

/// When the runtimes last synced from the source tree, from the control plane's observed state.
fn last_sync_in(root: &Path) -> Option<String> {
    let v = util::read_json::<Value>(&root.join(OBSERVED_STATE)).ok()?;
    v["runtimes"].as_array()?.iter().filter_map(|r| str_of(r, "lastSync")).max()
}

fn gather() -> Inputs {
    let repos = util::find_repos();
    let known: BTreeMap<String, String> = repos
        .iter()
        .map(|p| {
            let listed = p.to_string_lossy().to_string();
            (p.canonicalize().map(|c| c.to_string_lossy().to_string()).unwrap_or_else(|_| listed.clone()), listed)
        })
        .collect();
    let source_root = config::source_root();
    let (inventories, (drift, (ds, (control, shared_files)))) = rayon::join(
        || CONFIG_KINDS.par_iter().map(|k| (k.to_string(), ask("config.inventory", json!({ "kind": k })))).collect::<Vec<_>>(),
        || {
            rayon::join(
                || ask("drift.list", json!({})),
                || {
                    rayon::join(
                        || ask("ds.status", json!({})),
                        || {
                            rayon::join(
                                || ask("ds.componentControl", json!({})),
                                || {
                                    repos
                                        .par_iter()
                                        .filter_map(|r| util::read_json::<Value>(&r.join(SHARED_FILE)).ok().map(|v| (r.to_string_lossy().to_string(), v)))
                                        .collect::<Vec<_>>()
                                },
                            )
                        },
                    )
                },
            )
        },
    );
    let update_runs = crate::domains::updates::run_rows(&repos);
    let updates_found = crate::domains::updates::locate_with(&repos).is_ok();
    let mut inp = Inputs {
        updates_found,
        update_runs,
        last_sync: source_root.as_deref().and_then(last_sync_in),
        source_root: source_root.map(|p| util::tilde(&p)),
        inventories,
        drift,
        ds,
        control,
        shared_files,
        known,
        real: BTreeMap::new(),
    };
    inp.real = paths_in(&inp)
        .into_par_iter()
        .filter_map(|p| {
            let c = Path::new(&p).canonicalize().ok()?.to_string_lossy().to_string();
            (c != p).then_some((p, c))
        })
        .collect();
    inp
}

// ---------------------------------------------------------------------------------------------
// Reading the answers into facts (pure)

fn facts_from(inp: &Inputs) -> Facts {
    let mut f = Facts { read_at: now_iso(), ..Default::default() };
    source_facts(inp, &mut f);
    ds_facts(inp, &mut f);
    shared_facts(inp, &mut f);
    f
}

fn source_facts(inp: &Inputs, f: &mut Facts) {
    let unavailable = inp.inventories.iter().find(|(_, v)| v["available"] == false).map(|(_, v)| v.clone());
    let found = inp.source_root.is_some() && unavailable.is_none();
    f.cores.push(Core {
        id: "source",
        label: core_label("source"),
        path: inp.source_root.clone(),
        found,
        last_sync: inp.last_sync.clone(),
        latest: None,
        reason: unavailable.as_ref().and_then(|v| str_of(v, "reason")).or_else(|| (!found).then(|| "The agent-runtime-config source tree was not found".to_string())),
        fix: unavailable.as_ref().and_then(|v| str_of(v, "fix")).or_else(|| (!found).then(|| "Clone klappe-pm/agent-runtime-config to ~/agent-runtime-config, or set its folder in Settings.".to_string())),
    });
    if !found {
        return;
    }
    // Drift's first-seen date and short "what differs" words, by its id.
    let drift: BTreeMap<String, (String, String)> = inp.drift["items"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|i| Some((str_of(i, "id")?, (str_of(i, "since").unwrap_or_default(), str_of(i, "differs").unwrap_or_default()))))
        .collect();
    let mut no_checkout: BTreeSet<String> = BTreeSet::new();
    for (kind, inv) in &inp.inventories {
        let scopes: BTreeMap<String, (String, Option<String>)> = inv["scopes"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|s| Some((str_of(s, "id")?, (str_of(s, "name").unwrap_or_default(), str_of(s, "project")))))
            .collect();
        let matrix = str_of(inv, "matrixFile");
        for o in inv["options"].as_array().into_iter().flatten() {
            let Some(opt_id) = str_of(o, "id") else { continue };
            let id = format!("{kind}/{opt_id}");
            let managed = o["managed"].as_bool().unwrap_or(true);
            f.components.push(Component {
                id: id.clone(),
                kind: kind.clone(),
                name: str_of(o, "name").unwrap_or_else(|| opt_id.clone()),
                core: "source",
                source: str_of(o, "source"),
                latest: None,
                changed: str_of(o, "changed"),
                description: str_of(o, "description").unwrap_or_default(),
                to: format!("/config/item/{kind}/{}", urlencode(&opt_id)),
                unresolved: !managed,
            });
            // The matrix records a managed delivery; an unmanaged one is only in the runtime file it was loaded from.
            let recorded_in = if managed { matrix.clone() } else { str_of(o, "loaded").or_else(|| str_of(o, "source")) };
            let on = o["on"].as_object().cloned().unwrap_or_default();
            let states = o["states"].as_object().cloned().unwrap_or_default();
            let details = o["details"].as_object().cloned().unwrap_or_default();
            for (scope, state) in &states {
                let Some(state) = State::from_delivery(state.as_str().unwrap_or("")) else { continue };
                let is_on = on.get(scope).and_then(|b| b.as_bool()).unwrap_or(false);
                if !is_on && state.is_current() {
                    continue;
                }
                let (scope_name, path) = scopes.get(scope).cloned().unwrap_or_else(|| (scope.clone(), None));
                let (project, project_name, known) = if scope == GLOBAL {
                    (GLOBAL.to_string(), GLOBAL_NAME.to_string(), false)
                } else if let Some(p) = path {
                    let (p, known) = resolve(inp, &p);
                    (p, scope_name, known)
                } else {
                    no_checkout.insert(scope_name.clone());
                    (format!("scope:{scope}"), scope_name, false)
                };
                let drift_id = format!("{kind}|{opt_id}|{scope}");
                let listed = drift.get(&drift_id);
                let differs = listed.map(|(_, d)| d.clone()).unwrap_or_default();
                f.uses.push(Use {
                    component: id.clone(),
                    project,
                    project_name,
                    scope: Some(scope.clone()),
                    adopted: if differs.is_empty() { state.label().to_string() } else { differs },
                    detail: details.get(scope).and_then(|d| d.as_str()).unwrap_or("").to_string(),
                    state,
                    since: listed.map(|(s, _)| s.clone()).filter(|s| !s.is_empty()),
                    source: recorded_in.clone(),
                    drift_id: listed.map(|_| drift_id),
                    known,
                    push_note: None,
                    push: None,
                });
            }
        }
    }
    if !no_checkout.is_empty() {
        let list: Vec<&str> = no_checkout.iter().map(|s| s.as_str()).collect();
        f.notes.push(format!("{} in the control plane {} no checkout on this Mac, so {} deliveries are not checked.", list.join(", "), if list.len() == 1 { "has" } else { "have" }, if list.len() == 1 { "its" } else { "their" }));
    }
}

fn ds_facts(inp: &Inputs, f: &mut Facts) {
    let ds = &inp.ds;
    let found = ds["available"] == true;
    let latest = str_of(ds, "latest");
    let path = ds["system"].as_object().and_then(|s| s.get("path")).and_then(|p| p.as_str()).map(String::from);
    f.cores.push(Core {
        id: "ds",
        label: core_label("ds"),
        path: path.clone(),
        found,
        last_sync: None,
        latest: latest.clone(),
        reason: (!found).then(|| str_of(ds, "reason").unwrap_or_else(|| "The design system checkout was not found".to_string())),
        fix: (!found).then(|| str_of(ds, "fix").unwrap_or_default()).filter(|s| !s.is_empty()),
    });
    if !found {
        return;
    }
    let rows: Vec<&Value> = ds["projects"].as_array().into_iter().flatten().filter(|r| r["adopted"] == true && r["isSystem"] != true).collect();
    if rows.is_empty() {
        return;
    }
    f.components.push(Component {
        id: "dsVersion".into(),
        kind: "dsVersion".into(),
        name: "@klappe/design-system".into(),
        core: "ds",
        source: path.as_ref().map(|p| format!("{p}/releases")),
        latest: latest.clone(),
        changed: None,
        description: "The design-system package a project vendors and pins in package.json.".into(),
        to: latest.as_ref().map(|v| format!("/components/releases/{}", urlencode(v))).unwrap_or_else(|| "/components/releases".to_string()),
        unresolved: false,
    });
    let mut parts: BTreeSet<String> = BTreeSet::new();
    let mut seen: BTreeSet<(String, String)> = BTreeSet::new();
    for r in rows {
        let Some(project) = str_of(r, "project") else { continue };
        let (project, known) = resolve(inp, &project);
        let project_name = str_of(r, "projectName").unwrap_or_else(|| name_of(&project));
        let version = str_of(r, "version");
        let behind = r["behind"].as_u64().unwrap_or(0) > 0;
        let state = match (&version, behind) {
            (None, _) => State::NotChecked,
            (Some(_), true) => State::Behind,
            (Some(_), false) => State::Current,
        };
        let source = str_of(r, "dsRoot").map(|d| format!("{d}/package.json"));
        f.uses.push(Use {
            component: "dsVersion".into(),
            project: project.clone(),
            project_name: project_name.clone(),
            scope: None,
            adopted: version.clone().unwrap_or_else(|| "no version named".to_string()),
            detail: if version.is_none() { "The project uses the design system, but no package.json names a version to compare.".to_string() } else { String::new() },
            state,
            since: None,
            source: source.clone(),
            drift_id: None,
            known,
            push_note: None,
            push: None,
        });
        for u in r["partUsage"].as_array().into_iter().flatten() {
            let Some(part) = str_of(u, "part") else { continue };
            let id = format!("dsParts/{part}");
            if !seen.insert((id.clone(), project.clone())) {
                continue;
            }
            if parts.insert(part.clone()) {
                f.components.push(Component {
                    id: id.clone(),
                    kind: "dsParts".into(),
                    name: part.clone(),
                    core: "ds",
                    source: path.as_ref().map(|p| format!("{p}/src/parts/{part}.tsx")),
                    latest: latest.clone(),
                    changed: None,
                    description: String::new(),
                    to: format!("/components/parts/{}", urlencode(&part)),
                    unresolved: false,
                });
            }
            f.uses.push(Use {
                component: id,
                project: project.clone(),
                project_name: project_name.clone(),
                scope: None,
                adopted: version.clone().unwrap_or_else(|| "no version named".to_string()),
                detail: String::new(),
                state: match (&version, behind) {
                    (None, _) => State::NotChecked,
                    (Some(_), true) => State::Behind,
                    (Some(_), false) => State::Current,
                },
                since: None,
                source: source.clone(),
                drift_id: None,
                known,
                push_note: None,
                push: None,
            });
        }
    }
}

fn shared_facts(inp: &Inputs, f: &mut Facts) {
    let c = &inp.control;
    let found = c["available"] == true;
    let checkout = str_of(c, "checkout");
    f.cores.push(Core {
        id: "shared",
        label: core_label("shared"),
        path: checkout.clone(),
        found,
        last_sync: None,
        latest: None,
        reason: (!found).then(|| str_of(c, "reason").unwrap_or_else(|| "The shared-components checkout was not found".to_string())),
        fix: (!found).then(|| str_of(c, "fix").unwrap_or_default()).filter(|s| !s.is_empty()),
    });
    // The centre's components, with their versions.
    let mut versions: BTreeMap<String, String> = BTreeMap::new();
    // Each component's folder in the checkout, shown with `~`: where a newer copy is taken from.
    let mut folders: BTreeMap<String, String> = BTreeMap::new();
    if found {
        for comp in c["components"].as_array().into_iter().flatten() {
            let Some(name) = str_of(comp, "name") else { continue };
            let version = str_of(comp, "version").unwrap_or_default();
            versions.insert(name.clone(), version.clone());
            if let Some(ck) = &checkout {
                folders.insert(name.clone(), format!("{ck}/{}", str_of(comp, "path").unwrap_or_else(|| name.clone())));
            }
            // component-control says whether the folder has its component.json; without one there is no file to name.
            let manifest_missing = comp["manifest"] == "missing";
            let summary = str_of(comp, "summary").unwrap_or_default();
            f.components.push(Component {
                id: format!("shared/{name}"),
                kind: "shared".into(),
                name: name.clone(),
                core: "shared",
                source: if manifest_missing { None } else { checkout.as_ref().map(|ck| format!("{ck}/{}/component.json", str_of(comp, "path").unwrap_or_else(|| name.clone()))) },
                latest: (!version.is_empty()).then_some(version),
                changed: None,
                description: if manifest_missing { format!("{summary} The centre has no component.json for it.").trim().to_string() } else { summary },
                to: format!("/components/control/shared/{}", urlencode(&name)),
                unresolved: false,
            });
        }
    }
    // Two records: the register (centre side) and each project's shared-components.json (project side).
    let mut register: BTreeSet<(String, String)> = BTreeSet::new();
    let mut known_of: BTreeMap<String, bool> = BTreeMap::new();
    // The projects the register lists, with or without components switched on.
    let mut registered: BTreeSet<String> = BTreeSet::new();
    for p in c["projects"].as_array().into_iter().flatten() {
        let Some(path) = str_of(p, "project").or_else(|| str_of(p, "path").map(|s| util::expand(&s).to_string_lossy().to_string())) else { continue };
        let (path, known) = resolve(inp, &path);
        known_of.insert(path.clone(), known);
        registered.insert(path.clone());
        for name in p["components"].as_array().into_iter().flatten().filter_map(|n| n.as_str()) {
            register.insert((name.to_string(), path.clone()));
        }
    }
    let mut recorded: BTreeMap<(String, String), String> = BTreeMap::new();
    for (project, file) in &inp.shared_files {
        let (project, known) = resolve(inp, project);
        known_of.insert(project.clone(), known);
        for e in file["components"].as_array().into_iter().flatten() {
            let Some(name) = str_of(e, "name") else { continue };
            recorded.insert((name, project.clone()), str_of(e, "version").unwrap_or_default());
        }
    }
    let pairs: BTreeSet<(String, String)> = register.iter().cloned().chain(recorded.keys().cloned()).collect();
    let register_file = checkout.as_ref().map(|ck| format!("{ck}/registry/projects.json"));
    for (name, project) in pairs {
        let in_register = register.contains(&(name.clone(), project.clone()));
        let in_file = recorded.get(&(name.clone(), project.clone()));
        let centre = versions.get(&name);
        let id = format!("shared/{name}");
        if !f.components.iter().any(|cmp| cmp.id == id) {
            // Recorded by a project, but the centre has no such component (or the centre is not on this Mac).
            f.components.push(Component {
                id: id.clone(),
                kind: "shared".into(),
                name: name.clone(),
                core: "shared",
                source: None,
                latest: None,
                changed: None,
                description: String::new(),
                to: format!("/components/control/shared/{}", urlencode(&name)),
                unresolved: found,
            });
        }
        let register_note = if in_register { "" } else { " The register does not switch it on for this project." };
        let (state, adopted, detail) = match (in_file, centre) {
            (Some(v), None) if !found => (State::NotChecked, if v.is_empty() { "recorded".to_string() } else { v.clone() }, "The project records it; the shared-components checkout is not on this Mac to compare against.".to_string()),
            (Some(v), None) => (State::Unresolved, if v.is_empty() { "not in the register".to_string() } else { v.clone() }, format!("The project records it, but the centre has no such component.{register_note}")),
            (Some(v), Some(latest)) => match version_order(v, latest) {
                Some(std::cmp::Ordering::Less) => (State::Behind, v.clone(), format!("The project records {v}; the centre is at {latest}.{register_note}")),
                Some(std::cmp::Ordering::Greater) => (State::Current, v.clone(), format!("The project records {v}, newer than the centre's {latest}.{register_note}")),
                _ => (State::Current, if v.is_empty() { "recorded".to_string() } else { v.clone() }, register_note.trim().to_string()),
            },
            (None, _) => (State::Missing, "not recorded".to_string(), "The register switches it on, but the project's shared-components.json does not record it.".to_string()),
        };
        let known = known_of.get(&project).copied().unwrap_or(false);
        let (push, push_note) = match (state, in_file, centre) {
            (State::Behind, Some(from), Some(latest)) if known && inp.updates_found => {
                let (push, note) = shared_push(inp, &project, &name, from, latest);
                (Some(push), note)
            }
            _ => (
                None,
                Some(shared_push_note(SharedCase {
                    state,
                    name: &name,
                    latest: centre.map(String::as_str),
                    folder: folders.get(&name).map(String::as_str),
                    fix: if found { None } else { str_of(c, "fix") },
                    listed: registered.contains(&project),
                    switched_on: in_register,
                })),
            ),
        };
        f.uses.push(Use {
            component: id,
            project_name: name_of(&project),
            scope: None,
            adopted,
            detail,
            state,
            since: None,
            source: if in_file.is_some() { Some(format!("{}/{SHARED_FILE}", util::tilde(Path::new(&project)))) } else { register_file.clone() },
            drift_id: None,
            known,
            push_note,
            push,
            project,
        });
    }
}

/// True when moving from `from` to `to` is breaking under the caret rule Component updates uses: a new major,
/// a new minor in 0.x, any change in 0.0.x, and any prerelease.
fn breaking(from: &str, to: &str) -> bool {
    let parse = |s: &str| -> Option<(u64, u64, u64, bool)> {
        let s = s.trim().trim_start_matches('v');
        let (core, pre) = match s.split_once('-') {
            Some((c, _)) => (c, true),
            None => (s, false),
        };
        let mut p = core.split('.').map(|x| x.parse::<u64>().ok());
        Some((p.next()??, p.next().unwrap_or(Some(0))?, p.next().unwrap_or(Some(0))?, pre))
    };
    match (parse(from), parse(to)) {
        (Some(a), Some(b)) => b.3 || a.0 != b.0 || (a.0 == 0 && (a.1 != b.1 || (a.1 == 0 && a.2 != b.2))),
        _ => true,
    }
}

/// The push for a shared component that is behind in a project on this Mac, from Component updates' run logs:
/// the pull request when one was opened, Publish when a prepared branch whose checks passed is on disk, else
/// Prepare. A major also says that its pull request waits for approval.
fn shared_push(inp: &Inputs, project: &str, name: &str, from: &str, latest: &str) -> (Value, Option<String>) {
    let mine = |r: &&Value, command: &str| {
        r["command"] == command && r["state"] != "exists" && r["component"] == name && r["to"] == latest && r["projectPath"].as_str().is_some_and(|p| resolve(inp, p).0 == project)
    };
    let subject = format!("{name} {latest}");
    let major = breaking(from, latest).then(|| SHARED_MAJOR_NOTE.to_string());
    if let Some(id) = inp.update_runs.iter().find(|r| mine(r, "publish") && r["state"] == "published").and_then(|r| str_of(r, "pullId")) {
        return (json!({ "label": "Open the pull request", "kind": "nav", "to": format!("/pulls/{}", urlencode(&id)), "subject": subject }), Some("A pull request is open for this update.".into()));
    }
    let ready = inp.update_runs.iter().find(|r| mine(r, "prepare")).is_some_and(|r| r["state"] == "prepared" && r["passed"] == true && r["worktreeExists"] == true);
    let (label, cmd) = if ready { (format!("Publish {latest}"), "updates.publish") } else { (format!("Prepare {latest}"), "updates.prepare") };
    (json!({ "label": label, "kind": "change", "cmd": cmd, "args": { "project": project, "component": name }, "project": project, "tone": "primary", "subject": subject }), major)
}

/// What `shared_push_note` needs to know about one shared-component use.
struct SharedCase<'a> {
    state: State,
    name: &'a str,
    /// The centre's version.
    latest: Option<&'a str>,
    /// The component's folder in the checkout, with `~`.
    folder: Option<&'a str>,
    /// The core's fix when the checkout is not on this Mac.
    fix: Option<String>,
    /// The register lists the project.
    listed: bool,
    /// The register switches this component on for the project.
    switched_on: bool,
}

/// Why a shared-component row has no push, and the fix for its own case. Nothing delivers a shared component
/// into a project yet: `ds.controlApply` changes only the register, so it cannot move a project's copy.
fn shared_push_note(s: SharedCase) -> String {
    let register = if !s.listed {
        " The register does not list this project: add it in Component control."
    } else if !s.switched_on {
        " Switch it on for this project in Component control so the register records it."
    } else {
        ""
    };
    let base = match s.state {
        State::NotChecked => {
            let fix = s.fix.filter(|f| !f.trim().is_empty()).map(|f| format!(" {f}")).unwrap_or_default();
            return format!("The shared-components checkout is not on this Mac, so nothing can be compared or changed.{fix}");
        }
        State::Unresolved => return SHARED_UNRESOLVED_NOTE.to_string(),
        State::Missing => return SHARED_MISSING_NOTE.to_string(),
        State::Behind => {
            let latest = s.latest.unwrap_or("the newer version");
            let from = s.folder.map(|f| format!(" from {f}")).unwrap_or_default();
            format!("Component updates is not on this Mac (merge sc-updates/work in shared-components), or the project is not. Until then, copy {} {latest}{from} into the project and record {latest} in its {SHARED_FILE}.", s.name)
        }
        _ => "Up to date.".to_string(),
    };
    format!("{base}{register}")
}

// ---------------------------------------------------------------------------------------------
// The graph (pure)

fn in_context(project: &str, context: &[String]) -> bool {
    context.is_empty() || project == GLOBAL || context.iter().any(|c| project == c || project.starts_with(&format!("{c}/")))
}

fn project_node_id(project: &str) -> String {
    format!("project:{project}")
}

fn project_to(project: &str, known: bool) -> Value {
    if project == GLOBAL {
        json!("/config")
    } else if known {
        json!(format!("/projects/{}", urlencode(project)))
    } else {
        Value::Null
    }
}

/// Where a core is shown: the owning domain's screen. There is no core screen of its own yet.
/// The screen that manages a core: syncs the source tree, upgrades the design system, pushes shared components.
fn manage_to(id: &str) -> &'static str {
    match id {
        "source" => "/config",
        "ds" => "/components",
        "shared" => "/components/control",
        _ => "/dependencies",
    }
}

/// Each core has its own screen in Dependencies, which links on to the screen that manages it.
fn core_to(id: &str) -> String {
    format!("/dependencies/core/{id}")
}

fn core_json(c: &Core, components: usize) -> Value {
    json!({
        "id": c.id,
        "label": c.label,
        "path": c.path,
        "found": c.found,
        "detail": core_detail(c),
        "lastSync": c.last_sync,
        "latest": c.latest,
        "reason": c.reason,
        "fix": c.fix,
        "to": core_to(c.id),
        "manageTo": manage_to(c.id),
        "components": components,
    })
}

fn core_detail(c: &Core) -> String {
    let path = c.path.clone().unwrap_or_default();
    if !c.found {
        return match &c.path {
            Some(p) => format!("Not found at {p}"),
            None => "Not found on this Mac".to_string(),
        };
    }
    match (&c.latest, &c.last_sync) {
        (Some(v), _) => format!("{path} · latest {v}"),
        (None, Some(t)) => format!("{path} · synced {}", t.get(..10).unwrap_or(t)),
        _ => path,
    }
}

fn graph_value(f: &Facts, context: &[String], kinds: &[String]) -> Value {
    let mut notes = f.notes.clone();
    for c in f.cores.iter().filter(|c| !c.found) {
        notes.push(format!("{}: {}{}", c.label, c.reason.clone().unwrap_or_else(|| "not found".to_string()), c.fix.as_ref().map(|x| format!(" {x}")).unwrap_or_default()));
    }
    if f.uses.is_empty() {
        notes.push(NO_EDGES.to_string());
    }

    // Each component's uses, worst state first.
    let mut uses_by: BTreeMap<&str, Vec<&Use>> = BTreeMap::new();
    for u in &f.uses {
        uses_by.entry(u.component.as_str()).or_default().push(u);
    }
    let mut hidden_by_kind: BTreeMap<String, usize> = BTreeMap::new();
    let mut candidates: Vec<(&Component, Vec<&Use>)> = Vec::new();
    for c in &f.components {
        if !kinds.is_empty() && !kinds.contains(&c.kind) {
            *hidden_by_kind.entry(c.kind.clone()).or_default() += 1;
            continue;
        }
        let mut uses = uses_by.get(c.id.as_str()).cloned().unwrap_or_default();
        uses.sort_by(|a, b| b.state.cmp(&a.state).then_with(|| a.project_name.cmp(&b.project_name)));
        candidates.push((c, uses));
    }
    // Keep what is out of date (or asked for), then fill with current ones, worst and busiest first.
    let rank = |c: &Component, uses: &[&Use]| {
        let non_current_in = uses.iter().any(|u| !u.state.is_current() && in_context(&u.project, context));
        let non_current = uses.iter().any(|u| !u.state.is_current());
        let asked = kinds.contains(&c.kind);
        (!(non_current_in || c.unresolved), !(non_current || asked), std::cmp::Reverse(uses.len()), c.name.to_lowercase())
    };
    candidates.sort_by_key(|a| rank(a.0, &a.1));
    let total_components = candidates.len();
    let drawn: Vec<(&Component, Vec<&Use>)> = if candidates.len() > CAP {
        let mut kept: Vec<(&Component, Vec<&Use>)> = candidates.iter().filter(|(c, uses)| c.unresolved || c.kind == "dsVersion" || uses.iter().any(|u| !u.state.is_current()) || kinds.contains(&c.kind)).cloned().collect();
        for cand in &candidates {
            if kept.len() >= CAP {
                break;
            }
            if !kept.iter().any(|(k, _)| k.id == cand.0.id) {
                kept.push(cand.clone());
            }
        }
        kept
    } else {
        candidates.clone()
    };
    let hidden_components = total_components - drawn.len();
    if hidden_components > 0 {
        let out_of_date = drawn.iter().filter(|(c, uses)| c.unresolved || uses.iter().any(|u| !u.state.is_current())).count();
        notes.push(if drawn.len() > CAP {
            format!("{hidden_components} of {total_components} components are not drawn: the graph keeps the {out_of_date} that are out of date. Filter by kind to see fewer at once.")
        } else {
            format!("{hidden_components} of {total_components} components are not drawn: the graph keeps the ones that are out of date and fills up to {CAP}. Filter by kind to see the rest.")
        });
    }

    // Project nodes: every project a drawn component reaches.
    struct Proj<'a> {
        project: &'a str,
        name: &'a str,
        known: bool,
        states: Vec<State>,
        tones: Vec<&'static str>,
    }
    let mut projects: BTreeMap<&str, Proj> = BTreeMap::new();
    for (_, uses) in &drawn {
        for u in uses {
            let p = projects.entry(u.project.as_str()).or_insert(Proj { project: &u.project, name: &u.project_name, known: u.known, states: Vec::new(), tones: Vec::new() });
            p.states.push(u.state);
            p.tones.push(u.tone());
        }
    }
    let all_projects: BTreeSet<&str> = f.uses.iter().map(|u| u.project.as_str()).collect();
    let hidden_projects = all_projects.len() - projects.len();

    // Nodes, with rows sorted worst first (outside the context last).
    let mut nodes: Vec<Value> = Vec::new();
    let core_components = |id: &str| f.components.iter().filter(|c| c.core == id && !c.unresolved).count();
    for (row, c) in f.cores.iter().enumerate() {
        nodes.push(json!({
            "id": format!("core:{}", c.id),
            "label": c.label,
            "detail": core_detail(c),
            "tone": if c.found { "none" } else { "warn" }, // a missing core is a state with its fix, not an error
            "col": 0,
            "row": row,
            "type": "core",
            "core": c.id,
            "found": c.found,
            "to": core_to(c.id),
        }));
    }
    let mut comp_nodes: Vec<(u8, String, Value, Option<State>)> = drawn
        .iter()
        .map(|(c, uses)| {
            let w = worst(uses.iter().map(|u| u.state));
            let tone = if c.unresolved { "stop" } else { worst_tone(uses.iter().map(|u| u.tone())) };
            let detail = if c.unresolved {
                "Not in source".to_string()
            } else {
                match uses.len() {
                    0 => format!("{} · not delivered", kind_label(&c.kind)),
                    1 => format!("{} · 1 project", kind_label(&c.kind)),
                    n => format!("{} · {n} projects", kind_label(&c.kind)),
                }
            };
            let v = json!({
                "id": format!("component:{}", c.id),
                "label": c.name,
                "detail": detail,
                "tone": tone,
                "col": 1,
                "type": "component",
                "kind": c.kind,
                "kindLabel": kind_label(&c.kind),
                "core": c.core,
                "componentId": c.id,
                "unresolved": c.unresolved,
                "uses": uses.len(),
                "to": c.to,
            });
            (tone_rank(tone), c.name.to_lowercase(), v, w)
        })
        .collect();
    comp_nodes.sort_by(|a, b| (a.0, &a.1).cmp(&(b.0, &b.1)));
    for (row, (_, _, mut v, _)) in comp_nodes.into_iter().enumerate() {
        v["row"] = json!(row);
        nodes.push(v);
    }
    let mut proj_nodes: Vec<(bool, u8, String, Value)> = projects
        .values()
        .map(|p| {
            let tone = worst_tone(p.tones.iter().copied());
            let out_of_date = p.states.iter().filter(|s| !s.is_current()).count();
            let outside = !in_context(p.project, context);
            let detail = if p.project == GLOBAL {
                "~/.claude and the other runtimes".to_string()
            } else if out_of_date > 0 {
                format!("{out_of_date} of {} out of date", p.states.len())
            } else {
                format!("{} current", p.states.len())
            };
            let v = json!({
                "id": project_node_id(p.project),
                "label": p.name,
                "detail": if outside { format!("{detail} · outside the current context") } else { detail },
                "tone": if outside { "none" } else { tone },
                "col": 2,
                "type": "project",
                "project": p.project,
                "known": p.known,
                "outsideFilter": outside,
                "uses": p.states.len(),
                "outOfDate": out_of_date,
                "to": project_to(p.project, p.known),
            });
            (outside, tone_rank(tone), p.name.to_lowercase(), v)
        })
        .collect();
    proj_nodes.sort_by(|a, b| (a.0, a.1, &a.2).cmp(&(b.0, b.1, &b.2)));
    let projects_drawn = proj_nodes.len();
    for (row, (_, _, _, mut v)) in proj_nodes.into_iter().enumerate() {
        v["row"] = json!(row);
        nodes.push(v);
    }

    // Edges: one per pair.
    let mut edges: Vec<Value> = Vec::new();
    let mut seen: BTreeSet<(String, String)> = BTreeSet::new();
    for (c, uses) in &drawn {
        if !c.unresolved {
            if let Some(core) = f.cores.iter().find(|k| k.id == c.core && k.found) {
                let pair = (format!("core:{}", core.id), format!("component:{}", c.id));
                if seen.insert(pair.clone()) {
                    edges.push(json!({ "from": pair.0, "to": pair.1, "label": kind_label(&c.kind), "state": Value::Null, "tone": "none", "driftTo": Value::Null }));
                }
            }
        }
        for u in uses {
            let pair = (format!("component:{}", c.id), project_node_id(&u.project));
            if !seen.insert(pair.clone()) {
                continue;
            }
            edges.push(json!({
                "from": pair.0,
                "to": pair.1,
                "label": u.adopted,
                "state": u.state.word(),
                "tone": u.tone(),
                "driftTo": u.drift_id.as_ref().map(|d| format!("/drift/{}", urlencode(d))),
            }));
        }
    }

    let mut by_state: BTreeMap<&str, usize> = [State::Current, State::NotChecked, State::Behind, State::Drifted, State::Missing, State::Unresolved].iter().map(|s| (s.word(), 0)).collect();
    for u in &f.uses {
        *by_state.entry(u.state.word()).or_default() += 1;
    }
    json!({
        "available": true,
        "readAt": f.read_at,
        "nodes": nodes,
        "edges": edges,
        "cores": f.cores.iter().map(|c| core_json(c, core_components(c.id))).collect::<Vec<_>>(),
        "counts": {
            "components": f.components.len(),
            "componentsDrawn": drawn.len(),
            "projects": all_projects.len(),
            "projectsDrawn": projects_drawn,
            "edges": edges.len(),
            "uses": f.uses.len(),
            "byState": by_state,
        },
        "hidden": { "components": hidden_components, "filtered": hidden_by_kind.values().sum::<usize>(), "projects": hidden_projects, "byKind": hidden_by_kind },
        "notes": notes,
    })
}

// ---------------------------------------------------------------------------------------------
// Detail views (pure)

/// The owning domain's guarded command for one adoption, or nothing and why.
fn push_for(c: &Component, u: &Use) -> (Value, Option<String>) {
    match c.kind.as_str() {
        "dsVersion" => match (u.state, &c.latest) {
            (State::Behind, Some(latest)) if u.known => (
                json!({ "label": format!("Upgrade to {latest}"), "kind": "change", "cmd": "ds.upgrade", "args": { "id": u.project, "version": latest }, "project": u.project, "tone": "primary" }),
                None,
            ),
            (State::Behind, _) => (Value::Null, Some("The project is not on this Mac, so it cannot be upgraded from here.".into())),
            (State::NotChecked, _) => (Value::Null, Some("package.json names no version, so there is nothing to upgrade to.".into())),
            _ => (Value::Null, Some("Up to date.".into())),
        },
        "dsParts" => (Value::Null, Some(PARTS_PUSH_NOTE.into())),
        // Component updates carries a shared component that is behind; the push was decided per use.
        "shared" => match &u.push {
            Some(push) => (push.clone(), u.push_note.clone()),
            None => (Value::Null, Some(u.push_note.clone().unwrap_or_else(|| SHARED_PUSH_NOTE.into()))),
        },
        _ => {
            if c.unresolved {
                return (Value::Null, Some("Not in the source tree. Adopt it from Drift first.".into()));
            }
            match u.scope.as_deref() {
                Some(GLOBAL) => (
                    json!({ "label": "Sync everything", "kind": "change", "cmd": "config.syncRun", "args": {}, "tone": if u.state.is_current() { "plain" } else { "primary" } }),
                    None,
                ),
                Some(_) if u.project.starts_with("scope:") => (Value::Null, Some("The project has no checkout on this Mac, so there is nothing to sync into.".into())),
                Some(scope) => (
                    json!({ "label": "Sync project", "kind": "change", "cmd": "config.syncProject", "args": { "project": scope }, "project": u.project, "tone": if u.state.is_current() { "plain" } else { "primary" } }),
                    None,
                ),
                None => (Value::Null, Some("No control-plane scope records this delivery.".into())),
            }
        }
    }
}

/// Where a use's project is shown: the design-system screen for design-system rows, else the project.
fn use_project_to(c: &Component, u: &Use) -> Value {
    if matches!(c.kind.as_str(), "dsVersion" | "dsParts") && u.known {
        json!(format!("/components/projects/{}", urlencode(&u.project)))
    } else {
        project_to(&u.project, u.known)
    }
}

fn row_json(c: &Component, u: &Use) -> Value {
    let (push, note) = push_for(c, u);
    let drift_to = u.drift_id.as_ref().map(|d| format!("/drift/{}", urlencode(d)));
    let suggested = if !u.state.is_current() && !push.is_null() {
        push.clone()
    } else if let Some(d) = &drift_to {
        json!({ "label": "Compare", "kind": "nav", "to": d, "tone": "plain" })
    } else {
        json!({ "label": "Open", "kind": "nav", "to": c.to, "tone": "plain" })
    };
    json!({
        "id": c.id,
        "component": c.name,
        "kind": c.kind,
        "kindLabel": kind_label(&c.kind),
        "core": c.core,
        "coreLabel": core_label(c.core),
        "adopted": u.adopted,
        "detail": u.detail,
        "latest": c.latest,
        "latestSource": c.source,
        "changed": c.changed,
        "state": u.state.word(),
        "stateLabel": u.state.label(),
        "tone": u.tone(),
        "since": u.since,
        "source": u.source,
        "to": c.to,
        "projectTo": use_project_to(c, u),
        "driftTo": drift_to,
        "push": push,
        "pushNote": note,
        "suggested": suggested,
    })
}

fn project_value(f: &Facts, project: &str) -> Value {
    let mut rows: Vec<(&Component, &Use)> = f
        .uses
        .iter()
        .filter(|u| u.project == project)
        .filter_map(|u| f.components.iter().find(|c| c.id == u.component).map(|c| (c, u)))
        .collect();
    // Worst first: by tone (a missing shared component before a delivery a sync makes), then by state.
    rows.sort_by(|a, b| tone_rank(a.1.tone()).cmp(&tone_rank(b.1.tone())).then_with(|| b.1.state.cmp(&a.1.state)).then_with(|| a.0.kind.cmp(&b.0.kind)).then_with(|| a.0.name.to_lowercase().cmp(&b.0.name.to_lowercase())));
    let first = rows.first().map(|(_, u)| *u);
    let known = first.map(|u| u.known).unwrap_or(false);
    let name = first.map(|u| u.project_name.clone()).unwrap_or_else(|| if project == GLOBAL { GLOBAL_NAME.to_string() } else { name_of(project) });
    let scope = rows.iter().find_map(|(c, u)| (c.core == "source").then(|| u.scope.clone()).flatten());
    let push_all = match scope.as_deref() {
        Some(GLOBAL) => json!({ "label": "Sync everything", "kind": "change", "cmd": "config.syncRun", "args": {}, "tone": "primary" }),
        Some(_) if project.starts_with("scope:") => Value::Null,
        Some(s) => json!({ "label": "Sync project", "kind": "change", "cmd": "config.syncProject", "args": { "project": s }, "project": project, "tone": "primary" }),
        None => Value::Null,
    };
    // Every shared component that is behind, prepared at once: Component updates without --component.
    let push_shared = if rows.iter().any(|(c, u)| c.kind == "shared" && u.push.as_ref().is_some_and(|p| p["cmd"] == "updates.prepare")) {
        json!({ "label": "Update shared components", "kind": "change", "cmd": "updates.prepare", "args": { "project": project }, "project": project, "tone": "primary" })
    } else {
        Value::Null
    };
    let mut by_state: BTreeMap<&str, usize> = BTreeMap::new();
    for (_, u) in &rows {
        *by_state.entry(u.state.word()).or_default() += 1;
    }
    let mut notes = Vec::new();
    if rows.is_empty() {
        notes.push(NO_EDGES.to_string());
    }
    if rows.iter().any(|(c, _)| c.kind == "shared") {
        notes.push(SHARED_PUSH_NOTE.to_string());
    }
    json!({
        "available": true,
        "readAt": f.read_at,
        "project": project,
        "projectName": name,
        "known": known,
        "to": project_to(project, known),
        "scope": scope,
        "counts": { "rows": rows.len(), "outOfDate": rows.iter().filter(|(_, u)| !u.state.is_current()).count(), "byState": by_state },
        "rows": rows.iter().map(|(c, u)| row_json(c, u)).collect::<Vec<_>>(),
        "pushAll": push_all,
        "pushShared": push_shared,
        "notes": notes,
    })
}

fn component_value(f: &Facts, id: &str) -> Result<Value> {
    let id = id.strip_prefix("component:").unwrap_or(id);
    let c = f.components.iter().find(|c| c.id == id).ok_or_else(|| anyhow!("{id} is not a component the centre or a project records. Read the graph again."))?;
    let mut uses: Vec<&Use> = f.uses.iter().filter(|u| u.component == c.id).collect();
    uses.sort_by(|a, b| tone_rank(a.tone()).cmp(&tone_rank(b.tone())).then_with(|| b.state.cmp(&a.state)).then_with(|| a.project_name.to_lowercase().cmp(&b.project_name.to_lowercase())));
    let core = f.cores.iter().find(|k| k.id == c.core);
    let mut notes = Vec::new();
    if c.unresolved {
        notes.push("Not in the source: a project or runtime has it, the centre does not.".to_string());
    }
    if uses.is_empty() {
        notes.push("No project uses it.".to_string());
    }
    if c.kind == "shared" {
        notes.push(SHARED_PUSH_NOTE.to_string());
    }
    Ok(json!({
        "available": true,
        "readAt": f.read_at,
        "id": c.id,
        "component": c.name,
        "kind": c.kind,
        "kindLabel": kind_label(&c.kind),
        "core": c.core,
        "coreLabel": core_label(c.core),
        "coreFound": core.map(|k| k.found).unwrap_or(false),
        "coreTo": core_to(c.core),
        "source": c.source,
        "latest": c.latest,
        "changed": c.changed,
        "description": c.description,
        "to": c.to,
        "unresolved": c.unresolved,
        "counts": { "usedBy": uses.len(), "outOfDate": uses.iter().filter(|u| !u.state.is_current()).count() },
        "usedBy": uses
            .iter()
            .map(|u| {
                let (push, note) = push_for(c, u);
                json!({
                    "project": u.project,
                    "projectName": u.project_name,
                    "known": u.known,
                    "adopted": u.adopted,
                    "detail": u.detail,
                    "state": u.state.word(),
                    "stateLabel": u.state.label(),
                    "tone": u.tone(),
                    "since": u.since,
                    "source": u.source,
                    "to": use_project_to(c, u),
                    "driftTo": u.drift_id.as_ref().map(|d| format!("/drift/{}", urlencode(d))),
                    "push": push,
                    "pushNote": note,
                })
            })
            .collect::<Vec<_>>(),
        "notes": notes,
    }))
}

// ---------------------------------------------------------------------------------------------
// Commands

fn string_list(args: &Value, key: &str) -> Vec<String> {
    match args.get(key) {
        Some(Value::Array(a)) => a.iter().filter_map(|v| v.as_str()).filter(|s| !s.is_empty()).map(String::from).collect(),
        Some(Value::String(s)) if !s.is_empty() => vec![s.clone()],
        _ => Vec::new(),
    }
}

fn graph(args: &Value) -> Result<Value> {
    let inp = gather();
    // A context entry that is not a path cannot match a project; it is dropped rather than failing the graph.
    let context: Vec<String> = string_list(args, "context").iter().filter_map(|p| resolve_given(&inp, p).ok().map(|(p, _)| p)).collect();
    let kinds = string_list(args, "kinds");
    let facts = facts_from(&inp);
    Ok(graph_value(&facts, &context, &kinds))
}

fn project(args: &Value) -> Result<Value> {
    let given: String = util::arg(args, "project")?;
    let inp = gather();
    let is_path = given != GLOBAL && !given.starts_with("scope:");
    let (project, listed) = if is_path { resolve_given(&inp, &given)? } else { (given.clone(), false) };
    let facts = facts_from(&inp);
    // A path from the page is answered only when Projects lists it (the same exact match `projects.get` makes) or
    // the centre records it; a scope id only when the control plane records it.
    let recorded = facts.uses.iter().any(|u| u.project == project);
    if project != GLOBAL && !recorded && !listed {
        return Err(anyhow!(if is_path { format!("{given} is not one of your projects") } else { format!("{given} is not a project the control plane records") }));
    }
    let mut v = project_value(&facts, &project);
    if listed && !recorded {
        // Nothing is recorded for it, but it is one of the person's projects, so the view still leads to it.
        v["known"] = json!(true);
        v["to"] = project_to(&project, true);
    }
    Ok(v)
}

fn component(args: &Value) -> Result<Value> {
    let id: String = util::arg(args, "id")?;
    let facts = facts_from(&gather());
    component_value(&facts, &id)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn inventory(kind: &str, options: Vec<Value>) -> Value {
        json!({
            "available": true,
            "kind": kind,
            "matrixFile": "~/agent-runtime-config/projects/roots/control-plane.md",
            "scopes": [
                { "id": "global", "name": "Global", "project": null },
                { "id": "alpha", "name": "alpha", "project": "/p/alpha" },
                { "id": "beta", "name": "beta", "project": "/p/beta" },
                { "id": "gamma", "name": "gamma", "project": null }
            ],
            "options": options,
        })
    }

    fn option(id: &str, kind: &str, managed: bool, on: Value, states: Value, details: Value) -> Value {
        json!({
            "id": id, "name": id, "kind": kind, "managed": managed, "description": "",
            "source": format!("~/agent-runtime-config/{kind}/{id}.md"), "changed": "2026-12-01",
            "on": on, "states": states, "details": details,
        })
    }

    fn inputs() -> Inputs {
        let mut known = BTreeMap::new();
        known.insert("/p/alpha".to_string(), "/p/alpha".to_string());
        known.insert("/p/beta".to_string(), "/p/beta".to_string());
        let mut stray = option("stray", "rules", false, json!({ "alpha": false }), json!({ "alpha": "unmanaged" }), json!({}));
        stray["source"] = Value::Null;
        stray["loaded"] = json!("~/.claude/rules/stray.md");
        Inputs {
            source_root: Some("~/agent-runtime-config".into()),
            last_sync: Some("2026-11-18T19:06:17+00:00".into()),
            inventories: vec![
                (
                    "skills".into(),
                    inventory(
                        "skills",
                        vec![option(
                            "tidy",
                            "skills",
                            true,
                            json!({ "global": false, "alpha": true, "beta": false, "gamma": true }),
                            json!({ "global": "off", "alpha": "in sync", "beta": "off", "gamma": "not checked" }),
                            json!({}),
                        )],
                    ),
                ),
                (
                    "rules".into(),
                    inventory(
                        "rules",
                        vec![
                            option("review", "rules", true, json!({ "global": true, "alpha": true }), json!({ "global": "missing", "alpha": "drifted" }), json!({ "alpha": "+4 −1 lines" })),
                            stray,
                        ],
                    ),
                ),
            ],
            drift: json!({ "items": [
                { "id": "rules|review|alpha", "since": "2026-12-20T10:00:00Z", "differs": "+4 −1 lines" },
                { "id": "rules|review|global", "since": "2026-12-21T10:00:00Z" }
            ] }),
            ds: json!({
                "available": true, "latest": "0.1.12",
                "system": { "path": "~/projects/active/design-system" },
                "projects": [
                    { "project": "/p/alpha", "projectName": "alpha", "adopted": true, "version": "0.1.10", "latest": "0.1.12", "behind": 2, "lastSync": "2026-12-01T18:00:00Z", "dsRoot": "~/p/alpha",
                      "partUsage": [{ "part": "button" }, { "part": "button" }, { "part": null }] },
                    { "project": "/p/beta", "projectName": "beta", "adopted": true, "version": "0.1.12", "latest": "0.1.12", "behind": 0, "dsRoot": "~/p/beta", "partUsage": [] },
                    { "project": "/p/novers", "projectName": "novers", "adopted": true, "version": null, "latest": "0.1.12", "behind": null, "dsRoot": "~/p/novers", "partUsage": [{ "part": "chip" }] },
                    { "project": "/p/none", "projectName": "none", "adopted": false, "version": null, "partUsage": [] }
                ]
            }),
            control: json!({
                "available": true, "checkout": "~/projects/shared-components",
                "components": [
                    { "name": "release-kit", "path": "release-kit", "version": "0.2.0", "summary": "Releases.", "manifest": "ok" },
                    { "name": "guardline", "path": "guardline", "version": "0.1.0", "manifest": "ok" },
                    { "name": "orphan", "path": "orphan", "version": "0.0.1", "summary": "Nobody's.", "manifest": "missing" }
                ],
                "projects": [
                    { "name": "alpha", "project": "/p/alpha", "components": ["release-kit", "guardline"] },
                    { "name": "delta", "path": "/p/delta", "components": ["guardline"] }
                ]
            }),
            shared_files: vec![
                ("/p/alpha".into(), json!({ "components": [{ "name": "release-kit", "version": "0.1.0" }, { "name": "guardline", "version": "0.1.0" }, { "name": "ghost", "version": "1.0.0" }] })),
                ("/p/beta".into(), json!({ "components": [{ "name": "release-kit", "version": "0.2.0" }, { "name": "guardline", "version": "0.0.9" }] })),
            ],
            known,
            real: BTreeMap::new(),
            ..Default::default()
        }
    }

    fn node<'a>(g: &'a Value, id: &str) -> &'a Value {
        g["nodes"].as_array().unwrap().iter().find(|n| n["id"] == id).unwrap_or_else(|| panic!("no node {id}"))
    }
    fn edge<'a>(g: &'a Value, from: &str, to: &str) -> &'a Value {
        g["edges"].as_array().unwrap().iter().find(|e| e["from"] == from && e["to"] == to).unwrap_or_else(|| panic!("no edge {from} -> {to}"))
    }

    #[test]
    fn builds_the_three_columns_with_states_and_tones() {
        let f = facts_from(&inputs());
        let g = graph_value(&f, &[], &[]);
        // Cores
        assert_eq!(node(&g, "core:source")["detail"], "~/agent-runtime-config · synced 2026-11-18");
        assert_eq!(node(&g, "core:ds")["detail"], "~/projects/active/design-system · latest 0.1.12");
        assert_eq!(node(&g, "core:shared")["tone"], "none");
        for c in g["cores"].as_array().unwrap() {
            assert_eq!(c["found"], true);
        }
        // A current skill: node none, edge current with the state word as its label.
        assert_eq!(node(&g, "component:skills/tidy")["tone"], "none");
        let e = edge(&g, "component:skills/tidy", "project:/p/alpha");
        assert_eq!(e["state"], "current");
        assert_eq!(e["label"], "current");
        assert!(e["driftTo"].is_null());
        // Delivered to a project with no checkout on this Mac: not checked, no link.
        let e = edge(&g, "component:skills/tidy", "project:scope:gamma");
        assert_eq!(e["state"], "notChecked");
        assert!(node(&g, "project:scope:gamma")["to"].is_null());
        assert_eq!(node(&g, "project:scope:gamma")["known"], false);
        assert!(g["notes"].as_array().unwrap().iter().any(|n| n.as_str().unwrap().contains("gamma")));
        // A drifted rule: warn, labelled with what differs, linked to its drift record.
        // Drifted at alpha, switched on but not loaded at global: both are a sync away, so warn, not stop.
        assert_eq!(node(&g, "component:rules/review")["tone"], "warn");
        let e = edge(&g, "component:rules/review", "project:/p/alpha");
        assert_eq!(e["state"], "drifted");
        assert_eq!(e["tone"], "warn");
        assert_eq!(e["label"], "+4 −1 lines");
        assert_eq!(e["driftTo"], "/drift/rules%7Creview%7Calpha");
        let e = edge(&g, "component:rules/review", "project:global");
        assert_eq!(e["state"], "missing");
        assert_eq!(e["tone"], "warn");
        assert_eq!(node(&g, "project:global")["to"], "/config");
        // Not in source: stop, no core edge.
        let stray = node(&g, "component:rules/stray");
        assert_eq!(stray["tone"], "stop");
        assert_eq!(stray["detail"], "Not in source");
        assert!(g["edges"].as_array().unwrap().iter().all(|e| e["to"] != "component:rules/stray"));
        // Design system behind: warn, labelled with the adopted version.
        assert_eq!(node(&g, "component:dsVersion")["tone"], "warn");
        let e = edge(&g, "component:dsVersion", "project:/p/alpha");
        assert_eq!(e["state"], "behind");
        assert_eq!(e["label"], "0.1.10");
        assert_eq!(edge(&g, "component:dsVersion", "project:/p/beta")["state"], "current");
        // No version named: nothing to compare, so not checked rather than a fault.
        let e = edge(&g, "component:dsVersion", "project:/p/novers");
        assert_eq!(e["state"], "notChecked");
        assert_eq!(e["label"], "no version named");
        assert_eq!(edge(&g, "component:dsParts/chip", "project:/p/novers")["state"], "notChecked");
        // Parts: one edge per pair even when used twice; they move with the version.
        assert_eq!(edge(&g, "component:dsParts/button", "project:/p/alpha")["state"], "behind");
        assert_eq!(g["edges"].as_array().unwrap().iter().filter(|e| e["from"] == "component:dsParts/button").count(), 1);
        // Shared components: register and project file compared.
        assert_eq!(edge(&g, "component:shared/release-kit", "project:/p/alpha")["state"], "behind");
        assert_eq!(edge(&g, "component:shared/guardline", "project:/p/alpha")["state"], "current");
        // A shared component the register switches on that the project does not record: nothing delivers it, so stop.
        let e = edge(&g, "component:shared/guardline", "project:/p/delta");
        assert_eq!(e["state"], "missing");
        assert_eq!(e["tone"], "stop");
        assert_eq!(node(&g, "project:/p/delta")["tone"], "stop");
        // A project file with no register entry still compares against the centre.
        assert_eq!(edge(&g, "component:shared/release-kit", "project:/p/beta")["state"], "current");
        assert_eq!(edge(&g, "component:shared/guardline", "project:/p/beta")["state"], "behind");
        let ghost = edge(&g, "component:shared/ghost", "project:/p/alpha");
        assert_eq!(ghost["state"], "unresolved");
        assert_eq!(node(&g, "component:shared/ghost")["unresolved"], true);
        // Project nodes: worst state, links only for known projects, every row leads somewhere it can.
        let alpha = node(&g, "project:/p/alpha");
        assert_eq!(alpha["tone"], "stop");
        assert_eq!(alpha["to"], "/projects/%2Fp%2Falpha");
        assert_eq!(alpha["outsideFilter"], false);
        assert!(node(&g, "project:/p/delta")["to"].is_null());
        // Core edges carry the kind.
        assert_eq!(edge(&g, "core:source", "component:skills/tidy")["label"], "Skill");
        assert_eq!(edge(&g, "core:ds", "component:dsVersion")["label"], "Design system");
        assert_eq!(g["counts"]["byState"]["drifted"], 1);
        assert_eq!(g["hidden"]["components"], 0);
        // The design-system version node survives the cap even when every project is current on it.
        let mut many = inputs();
        many.ds["projects"] = json!([{ "project": "/p/beta", "projectName": "beta", "adopted": true, "version": "0.1.12", "latest": "0.1.12", "behind": 0, "dsRoot": "~/p/beta", "partUsage": [] }]);
        let mut options = Vec::new();
        for i in 0..70 {
            options.push(option(&format!("late-{i:02}"), "skills", true, json!({ "alpha": true }), json!({ "alpha": "missing" }), json!({})));
        }
        many.inventories = vec![("skills".into(), inventory("skills", options))];
        let g2 = graph_value(&facts_from(&many), &[], &[]);
        assert_eq!(node(&g2, "component:dsVersion")["tone"], "none");
        // Columns and rows: cores 0..3, every node has a row, worst first in each column.
        let rows: Vec<u64> = g["nodes"].as_array().unwrap().iter().filter(|n| n["col"] == 1).map(|n| n["row"].as_u64().unwrap()).collect();
        assert_eq!(rows, (0..rows.len() as u64).collect::<Vec<_>>());
        assert_eq!(g["nodes"].as_array().unwrap().iter().find(|n| n["col"] == 2 && n["row"] == 0).unwrap()["tone"], "stop");
    }

    #[test]
    fn a_context_dims_projects_outside_it_without_hiding_them() {
        let f = facts_from(&inputs());
        let g = graph_value(&f, &["/p/beta".to_string()], &[]);
        let alpha = node(&g, "project:/p/alpha");
        assert_eq!(alpha["outsideFilter"], true);
        assert_eq!(alpha["tone"], "none");
        assert!(alpha["detail"].as_str().unwrap().ends_with("outside the current context"));
        assert_eq!(node(&g, "project:/p/beta")["outsideFilter"], false);
        assert_eq!(node(&g, "project:global")["outsideFilter"], false);
        // Outside projects sort after the ones in context.
        let last = g["nodes"].as_array().unwrap().iter().filter(|n| n["col"] == 2).max_by_key(|n| n["row"].as_u64()).unwrap();
        assert_eq!(last["outsideFilter"], true);
    }

    #[test]
    fn a_kind_filter_keeps_only_that_kind_and_counts_the_rest() {
        let f = facts_from(&inputs());
        let g = graph_value(&f, &[], &["dsVersion".to_string()]);
        let comps: Vec<&Value> = g["nodes"].as_array().unwrap().iter().filter(|n| n["type"] == "component").collect();
        assert_eq!(comps.len(), 1);
        assert_eq!(comps[0]["id"], "component:dsVersion");
        assert_eq!(g["hidden"]["byKind"]["skills"], 1);
        assert_eq!(g["hidden"]["byKind"]["rules"], 2);
        // Everything a kind filter leaves out is counted apart from what the cap hides.
        assert_eq!(g["hidden"]["filtered"], 1 + 2 + 2 + 4); // skills, rules, dsParts, shared
        assert_eq!(g["hidden"]["components"], 0);
        assert!(g["nodes"].as_array().unwrap().iter().all(|n| n["id"] != "project:/p/delta"));
        assert!(g["hidden"]["projects"].as_u64().unwrap() >= 1);
    }

    #[test]
    fn the_cap_keeps_what_is_out_of_date() {
        let mut inp = inputs();
        let mut options = Vec::new();
        for i in 0..70 {
            options.push(option(&format!("fine-{i:02}"), "skills", true, json!({ "alpha": true }), json!({ "alpha": "in sync" }), json!({})));
        }
        options.push(option("late", "skills", true, json!({ "beta": true }), json!({ "beta": "missing" }), json!({})));
        options.push(option("zz-drift", "skills", true, json!({ "alpha": true }), json!({ "alpha": "drifted" }), json!({})));
        inp.inventories = vec![("skills".into(), inventory("skills", options))];
        inp.ds = json!({ "available": false, "reason": "The design system checkout was not found", "fix": "Clone it." });
        inp.control = json!({ "available": false, "reason": "component-control is not installed yet", "fix": "Clone shared-components." });
        inp.shared_files = vec![];
        let f = facts_from(&inp);
        let g = graph_value(&f, &[], &[]);
        let comps: Vec<&Value> = g["nodes"].as_array().unwrap().iter().filter(|n| n["type"] == "component").collect();
        assert_eq!(comps.len(), CAP);
        assert_eq!(g["hidden"]["components"], 72 - CAP);
        assert_eq!(g["counts"]["components"], 72);
        assert!(comps.iter().any(|n| n["id"] == "component:skills/late"));
        assert!(comps.iter().any(|n| n["id"] == "component:skills/zz-drift"));
        // Worst first: both are warn, so the state orders them: the missing one is row 0, the drifted one row 1.
        assert_eq!(node(&g, "component:skills/late")["row"], 0);
        assert_eq!(node(&g, "component:skills/zz-drift")["row"], 1);
        assert!(g["notes"].as_array().unwrap().iter().any(|n| n.as_str().unwrap().starts_with("12 of 72 components are not drawn")));
        // The two cores that are not here say so, with nothing hanging off them.
        let ds = node(&g, "core:ds");
        assert_eq!(ds["tone"], "warn");
        assert_eq!(ds["detail"], "Not found on this Mac");
        assert!(g["edges"].as_array().unwrap().iter().all(|e| e["from"] != "core:ds" && e["from"] != "core:shared"));
        let cores = g["cores"].as_array().unwrap();
        assert_eq!(cores.iter().find(|c| c["id"] == "shared").unwrap()["fix"], "Clone shared-components.");
        assert_eq!(cores.iter().find(|c| c["id"] == "ds").unwrap()["components"], 0);
    }

    #[test]
    fn the_cap_never_hides_what_is_out_of_date_even_past_sixty() {
        let mut inp = inputs();
        let mut options = Vec::new();
        for i in 0..65 {
            options.push(option(&format!("late-{i:02}"), "skills", true, json!({ "alpha": true }), json!({ "alpha": "missing" }), json!({})));
        }
        for i in 0..10 {
            options.push(option(&format!("fine-{i:02}"), "skills", true, json!({ "alpha": true }), json!({ "alpha": "in sync" }), json!({})));
        }
        inp.inventories = vec![("skills".into(), inventory("skills", options))];
        inp.ds = json!({ "available": false });
        inp.control = json!({ "available": false });
        inp.shared_files = vec![];
        let g = graph_value(&facts_from(&inp), &[], &[]);
        assert_eq!(g["counts"]["components"], 75);
        assert_eq!(g["counts"]["componentsDrawn"], 65);
        assert_eq!(g["hidden"]["components"], 10);
        let comps: Vec<&Value> = g["nodes"].as_array().unwrap().iter().filter(|n| n["type"] == "component").collect();
        assert_eq!(comps.len(), 65);
        // Switched on but not loaded: out of date and kept, but warn (a sync delivers them), not stop.
        assert!(comps.iter().all(|n| n["tone"] == "warn"));
        assert!(g["edges"].as_array().unwrap().iter().filter(|e| e["state"] == "missing").all(|e| e["tone"] == "warn"));
        assert_eq!(node(&g, "project:/p/alpha")["tone"], "warn");
        assert!(g["notes"].as_array().unwrap().iter().any(|n| n == "10 of 75 components are not drawn: the graph keeps the 65 that are out of date. Filter by kind to see fewer at once."));
    }

    #[test]
    fn follows_a_symlink_to_the_spelling_projects_lists() {
        // The matrix and the design system name the project through a link; Projects lists the real folder.
        let mut inp = inputs();
        inp.real.insert("/p/link".into(), "/p/alpha".into());
        inp.ds["projects"][0]["project"] = json!("/p/link");
        inp.inventories[0].1["scopes"][1]["project"] = json!("/p/link");
        inp.control["projects"][0]["project"] = json!("/p/link");
        let f = facts_from(&inp);
        let g = graph_value(&f, &[], &[]);
        assert!(g["nodes"].as_array().unwrap().iter().all(|n| n["id"] != "project:/p/link"));
        let alpha = node(&g, "project:/p/alpha");
        assert_eq!(alpha["known"], true);
        assert_eq!(alpha["to"], "/projects/%2Fp%2Falpha");
        assert_eq!(edge(&g, "component:dsVersion", "project:/p/alpha")["state"], "behind");
        assert_eq!(edge(&g, "component:skills/tidy", "project:/p/alpha")["state"], "current");
        // The register names the link, the project's own file the real folder: still one pair, compared.
        assert_eq!(edge(&g, "component:shared/release-kit", "project:/p/alpha")["state"], "behind");
        assert_eq!(g["edges"].as_array().unwrap().iter().filter(|e| e["from"] == "component:shared/release-kit" && e["to"] == "project:/p/alpha").count(), 1);
        let p = project_value(&f, "/p/alpha");
        assert_eq!(p["known"], true);
        assert_eq!(p["rows"].as_array().unwrap().iter().filter(|r| r["id"] == "shared/release-kit").count(), 1);
        // A path nothing lists comes back canonical, so two spellings of one folder merge.
        inp.real.insert("/p/other-link".into(), "/p/other".into());
        assert_eq!(resolve(&inp, "/p/other-link"), ("/p/other".to_string(), false));
        assert_eq!(resolve(&inp, "/p/alpha"), ("/p/alpha".to_string(), true));
        let paths = paths_in(&inp);
        for want in ["/p/link", "/p/beta", "/p/novers", "/p/delta", "/p/alpha"] {
            assert!(paths.contains(want), "{want} not collected");
        }
    }

    #[test]
    fn a_path_from_the_page_is_resolved_before_it_is_matched() {
        let dir = tempfile::tempdir().unwrap();
        let real = dir.path().join("real");
        std::fs::create_dir(&real).unwrap();
        std::os::unix::fs::symlink(&real, dir.path().join("link")).unwrap();
        let canonical = real.canonicalize().unwrap().to_string_lossy().to_string();
        let listed = canonical.clone();
        let mut inp = inputs();
        inp.known.insert(canonical.clone(), listed.clone());
        let at = |s: &str| format!("{}/{s}", dir.path().display());
        assert_eq!(resolve_given(&inp, &at("real")).unwrap(), (listed.clone(), true));
        assert_eq!(resolve_given(&inp, &at("real/")).unwrap(), (listed.clone(), true));
        assert_eq!(resolve_given(&inp, &at("link")).unwrap(), (listed.clone(), true));
        assert_eq!(resolve_given(&inp, &at("link/../link/")).unwrap(), (listed.clone(), true));
        // A subfolder of a listed project is not the project. A folder that does not exist is only tidied; a
        // relative path is refused.
        assert_eq!(resolve_given(&inp, &at("real/sub")).unwrap().1, false);
        assert_eq!(resolve_given(&inp, "/p/nowhere//").unwrap(), ("/p/nowhere".to_string(), false));
        assert_eq!(resolve_given(&inp, "/").unwrap(), ("/".to_string(), false));
        assert!(resolve_given(&inp, ".").unwrap_err().to_string().contains("not a full path"));
        assert!(resolve_given(&inp, "app/../bolt").is_err());
        // The runtimes and a scope id are not paths; `project()` keeps them as given.
        assert_eq!(trim_slashes(Path::new("///")), PathBuf::from("/"));
    }

    #[test]
    fn says_so_when_nothing_is_recorded_and_when_the_source_tree_is_missing() {
        let inp = Inputs {
            source_root: None,
            inventories: vec![("skills".into(), json!({ "available": false, "reason": "The agent-runtime-config source tree was not found", "fix": "Clone it.", "options": [], "scopes": [] }))],
            ds: json!({ "available": false }),
            control: json!({ "available": false }),
            ..Default::default()
        };
        let f = facts_from(&inp);
        let g = graph_value(&f, &[], &[]);
        assert_eq!(g["nodes"].as_array().unwrap().len(), 3);
        assert_eq!(g["edges"].as_array().unwrap().len(), 0);
        assert_eq!(node(&g, "core:source")["detail"], "Not found on this Mac");
        assert_eq!(node(&g, "core:source")["tone"], "warn");
        // A core whose folder is known but gone names it.
        let mut inp2 = inp.clone();
        inp2.control = json!({ "available": false, "checkout": "~/projects/shared-components", "reason": "gone", "fix": "Clone it." });
        let g1 = graph_value(&facts_from(&inp2), &[], &[]);
        assert_eq!(node(&g1, "core:shared")["detail"], "Not found at ~/projects/shared-components");
        assert_eq!(node(&g1, "core:shared")["to"], "/dependencies/core/shared");
        let notes = g["notes"].as_array().unwrap();
        assert!(notes.iter().any(|n| n == NO_EDGES));
        assert!(notes.iter().any(|n| n.as_str().unwrap().contains("Clone it.")));
        // An unknown core on a component is handled: no edge, no panic.
        let mut f2 = f.clone();
        f2.components.push(Component { id: "x/y".into(), kind: "x".into(), name: "y".into(), core: "nowhere", source: None, latest: None, changed: None, description: String::new(), to: "/config".into(), unresolved: false });
        f2.uses.push(Use { component: "x/y".into(), project: "/p/q".into(), project_name: "q".into(), scope: None, adopted: "1".into(), detail: String::new(), state: State::Current, since: None, source: None, drift_id: None, known: false, push_note: None, push: None });
        let g2 = graph_value(&f2, &[], &[]);
        assert_eq!(g2["edges"].as_array().unwrap().len(), 1);
        assert_eq!(node(&g2, "component:x/y")["kindLabel"], "Component");
    }

    #[test]
    fn the_project_view_names_the_owning_domains_push() {
        let f = facts_from(&inputs());
        let p = project_value(&f, "/p/alpha");
        assert_eq!(p["projectName"], "alpha");
        assert_eq!(p["known"], true);
        assert_eq!(p["scope"], "alpha");
        assert_eq!(p["pushAll"]["cmd"], "config.syncProject");
        assert_eq!(p["pushAll"]["args"]["project"], "alpha");
        let rows = p["rows"].as_array().unwrap();
        // Worst first.
        assert_eq!(rows[0]["state"], "unresolved");
        let row = |id: &str| rows.iter().find(|r| r["id"] == id).unwrap();
        let rule = row("rules/review");
        assert_eq!(rule["push"]["cmd"], "config.syncProject");
        assert_eq!(rule["push"]["args"], json!({ "project": "alpha" }));
        assert_eq!(rule["push"]["label"], "Sync project");
        assert_eq!(rule["push"]["project"], "/p/alpha");
        assert_eq!(rule["suggested"]["cmd"], "config.syncProject");
        assert_eq!(rule["since"], "2026-12-20T10:00:00Z");
        assert_eq!(rule["adopted"], "+4 −1 lines");
        assert_eq!(rule["detail"], "+4 −1 lines");
        assert_eq!(rule["source"], "~/agent-runtime-config/projects/roots/control-plane.md");
        assert_eq!(rule["driftTo"], "/drift/rules%7Creview%7Calpha");
        let skill = row("skills/tidy");
        assert_eq!(skill["push"]["tone"], "plain");
        assert_eq!(skill["suggested"]["kind"], "nav");
        assert_eq!(skill["suggested"]["to"], "/config/item/skills/tidy");
        let ds = row("dsVersion");
        assert_eq!(ds["push"], json!({ "label": "Upgrade to 0.1.12", "kind": "change", "cmd": "ds.upgrade", "args": { "id": "/p/alpha", "version": "0.1.12" }, "project": "/p/alpha", "tone": "primary" }));
        assert_eq!(ds["adopted"], "0.1.10");
        assert_eq!(ds["latest"], "0.1.12");
        assert_eq!(ds["source"], "~/p/alpha/package.json");
        assert_eq!(ds["latestSource"], "~/projects/active/design-system/releases", "the latest version is read from the design system's releases");
        let part = row("dsParts/button");
        assert!(part["push"].is_null());
        assert_eq!(part["pushNote"], PARTS_PUSH_NOTE);
        let shared = row("shared/release-kit");
        // Without the component-updates command line on this Mac, a behind shared component has no push, and the note names the fix.
        assert!(shared["push"].is_null());
        assert_eq!(
            shared["pushNote"],
            "Component updates is not on this Mac (merge sc-updates/work in shared-components), or the project is not. Until then, copy release-kit 0.2.0 from ~/projects/shared-components/release-kit into the project and record 0.2.0 in its shared-components.json."
        );
        assert!(shared["suggested"]["kind"] == "nav", "no change is suggested for a shared component: {}", shared["suggested"]);
        assert_eq!(shared["adopted"], "0.1.0");
        assert_eq!(shared["latest"], "0.2.0");
        assert_eq!(shared["source"], "/p/alpha/shared-components.json");
        assert_eq!(shared["detail"], "The project records 0.1.0; the centre is at 0.2.0.");
        assert_eq!(ds["projectTo"], "/components/projects/%2Fp%2Falpha");
        assert_eq!(rule["projectTo"], "/projects/%2Fp%2Falpha");
        // A project with no checkout here gets no sync.
        let gamma = project_value(&f, "scope:gamma");
        assert!(gamma["pushAll"].is_null());
        let gamma_row = &gamma["rows"].as_array().unwrap()[0];
        assert!(gamma_row["push"].is_null());
        assert_eq!(gamma_row["pushNote"], "The project has no checkout on this Mac, so there is nothing to sync into.");
        let stray = row("rules/stray");
        assert!(stray["push"].is_null());
        // An unmanaged item is recorded by the runtime file it was loaded from, not by the matrix.
        assert_eq!(stray["source"], "~/.claude/rules/stray.md");
        // Source-tree components have no version: the date their source changed stands beside a null latest.
        assert!(rule["latest"].is_null());
        assert_eq!(rule["changed"], "2026-12-01");
        assert_eq!(p["counts"]["outOfDate"], 6);
        // Beta is current on the design system: no push, a note.
        let b = project_value(&f, "/p/beta");
        let ds = b["rows"].as_array().unwrap().iter().find(|r| r["id"] == "dsVersion").unwrap();
        assert!(ds["push"].is_null());
        assert_eq!(ds["pushNote"], "Up to date.");
        assert!(ds["since"].is_null());
        let beta_rk = b["rows"].as_array().unwrap().iter().find(|r| r["id"] == "shared/release-kit").unwrap();
        assert_eq!(beta_rk["state"], "current");
        assert_eq!(beta_rk["detail"], "The register does not switch it on for this project.");
        let n = project_value(&f, "/p/novers");
        let ds = n["rows"].as_array().unwrap().iter().find(|r| r["id"] == "dsVersion").unwrap();
        assert!(ds["push"].is_null());
        assert_eq!(ds["pushNote"], "package.json names no version, so there is nothing to upgrade to.");
        assert!(ds["detail"].as_str().unwrap().contains("no package.json names a version"));
        // The runtimes on this Mac.
        let g = project_value(&f, GLOBAL);
        assert_eq!(g["projectName"], GLOBAL_NAME);
        assert_eq!(g["to"], "/config");
        assert_eq!(g["pushAll"]["cmd"], "config.syncRun");
        let review = g["rows"].as_array().unwrap().iter().find(|r| r["id"] == "rules/review").unwrap();
        assert_eq!((review["state"].as_str(), review["tone"].as_str()), (Some("missing"), Some("warn")));
        // A project nothing records.
        let n = project_value(&f, "/p/nothing");
        assert_eq!(n["rows"].as_array().unwrap().len(), 0);
        assert!(n["notes"].as_array().unwrap().iter().any(|x| x == NO_EDGES));
    }

    #[test]
    fn worst_first_means_red_before_amber_even_within_one_state() {
        // alpha misses a shared component (nothing delivers it: stop) and a rule a sync delivers (warn). Both are
        // `missing`; the red one leads, though "rules" sorts before "shared".
        let mut inp = inputs();
        inp.control["projects"][0]["components"] = json!(["release-kit", "guardline", "orphan"]);
        let opts = inp.inventories[1].1["options"].as_array_mut().unwrap();
        opts.push(option("pending", "rules", true, json!({ "alpha": true }), json!({ "alpha": "missing" }), json!({})));
        let f = facts_from(&inp);
        let p = project_value(&f, "/p/alpha");
        let rows = p["rows"].as_array().unwrap();
        let at = |id: &str| rows.iter().position(|r| r["id"] == id).unwrap_or_else(|| panic!("no row {id}"));
        assert_eq!((rows[at("shared/orphan")]["state"].as_str(), rows[at("shared/orphan")]["tone"].as_str()), (Some("missing"), Some("stop")));
        assert_eq!((rows[at("rules/pending")]["state"].as_str(), rows[at("rules/pending")]["tone"].as_str()), (Some("missing"), Some("warn")));
        assert!(at("shared/orphan") < at("rules/pending"));
        assert!(rows.iter().skip_while(|r| r["tone"] == "stop").all(|r| r["tone"] != "stop"));
        // The graph: the shared node is red, the rule amber, and alpha red for the shared one.
        let g = graph_value(&f, &[], &[]);
        assert_eq!(node(&g, "component:shared/orphan")["tone"], "stop");
        assert_eq!(node(&g, "component:rules/pending")["tone"], "warn");
        assert_eq!(node(&g, "project:/p/alpha")["tone"], "stop");
    }

    #[test]
    fn the_component_view_lists_who_uses_it() {
        let f = facts_from(&inputs());
        let c = component_value(&f, "component:rules/review").unwrap();
        assert_eq!(c["component"], "review");
        assert_eq!(c["coreLabel"], "Source tree");
        assert_eq!(c["coreTo"], "/dependencies/core/source");
        assert_eq!(c["to"], "/config/item/rules/review");
        let used = c["usedBy"].as_array().unwrap();
        assert_eq!(used.len(), 2);
        assert_eq!(used[0]["project"], GLOBAL); // missing sorts before drifted
        assert_eq!(used[0]["push"]["cmd"], "config.syncRun");
        assert_eq!(used[0]["tone"], "warn"); // switched on, not loaded: a sync delivers it
        assert_eq!(used[1]["project"], "/p/alpha");
        assert_eq!(used[1]["to"], "/projects/%2Fp%2Falpha");
        assert_eq!(used[1]["driftTo"], "/drift/rules%7Creview%7Calpha");
        assert_eq!(c["counts"]["outOfDate"], 2);
        let s = component_value(&f, "shared/guardline").unwrap();
        assert_eq!(s["latest"], "0.1.0");
        assert_eq!(s["source"], "~/projects/shared-components/guardline/component.json");
        assert!(s["notes"].as_array().unwrap().iter().any(|n| n == SHARED_PUSH_NOTE));
        let delta = s["usedBy"].as_array().unwrap().iter().find(|u| u["project"] == "/p/delta").unwrap();
        assert_eq!(delta["state"], "missing");
        assert_eq!(delta["tone"], "stop"); // nothing delivers a shared component
        assert!(delta["to"].is_null());
        assert_eq!(s["coreTo"], "/dependencies/core/shared");
        // No component.json at the centre: no file is named, and the description says so.
        let o = component_value(&f, "shared/orphan").unwrap();
        assert!(o["source"].is_null());
        assert_eq!(o["description"], "Nobody's. The centre has no component.json for it.");
        assert_eq!(o["latest"], "0.0.1");
        assert!(component_value(&f, "skills/nothing").is_err());
    }

    #[test]
    fn a_project_record_is_not_checked_when_the_shared_core_is_not_here() {
        let mut inp = inputs();
        inp.control = json!({ "available": false, "reason": "component-control is not installed yet", "fix": "Clone shared-components." });
        let f = facts_from(&inp);
        let g = graph_value(&f, &[], &[]);
        let e = edge(&g, "component:shared/release-kit", "project:/p/alpha");
        assert_eq!(e["state"], "notChecked");
        assert_eq!(e["label"], "0.1.0");
        assert_eq!(node(&g, "component:shared/release-kit")["unresolved"], false);
        assert!(g["edges"].as_array().unwrap().iter().all(|e| e["from"] != "core:shared"));
    }

    #[test]
    fn encodes_ids_the_way_the_page_does() {
        assert_eq!(urlencode("a b/c|d"), "a%20b%2Fc%7Cd");
        use std::cmp::Ordering::*;
        assert_eq!(version_order("0.1.9", "0.1.10"), Some(Less));
        assert_eq!(version_order("0.2", "0.2.0"), Some(Equal));
        assert_eq!(version_order("1.0.0", "0.9.9"), Some(Greater));
        assert_eq!(version_order("0.1.0", ""), Some(Equal));
        assert_eq!(version_order("abc", "0.1.0"), None);
        assert_eq!(State::from_delivery("off"), None);
        assert_eq!(State::from_delivery("unmanaged"), Some(State::Unresolved));
        assert!(State::Missing > State::Drifted && State::Drifted > State::Current);
    }

    #[test]
    fn shared_rows_have_no_push_and_name_the_fix_for_their_case() {
        let f = facts_from(&inputs());
        let note = |component: &str, project: &str| -> Value {
            let c = component_value(&f, component).unwrap();
            let u = c["usedBy"].as_array().unwrap().iter().find(|u| u["project"] == project).cloned().unwrap_or_else(|| panic!("{project} does not use {component}"));
            assert!(u["push"].is_null(), "{component} in {project} has a push: {}", u["push"]);
            u["pushNote"].clone()
        };
        // Missing: the register switches it on, nothing delivers it.
        assert_eq!(note("shared/guardline", "/p/delta"), SHARED_MISSING_NOTE);
        // Unresolved: the centre has no such component.
        assert_eq!(note("shared/ghost", "/p/alpha"), SHARED_UNRESOLVED_NOTE);
        // Behind in a project the register does not list: the register fix comes after the copy fix.
        let beta = note("shared/guardline", "/p/beta");
        assert!(beta.as_str().unwrap().starts_with("Component updates is not on this Mac (merge sc-updates/work in shared-components), or the project is not. Until then, copy guardline 0.1.0 from ~/projects/shared-components/guardline"), "{beta}");
        assert!(beta.as_str().unwrap().ends_with("The register does not list this project: add it in Component control."), "{beta}");
        // Current, recorded by the project, but the register does not switch it on.
        assert_eq!(note("shared/release-kit", "/p/beta"), "Up to date. The register does not list this project: add it in Component control.");
        assert_eq!(note("shared/guardline", "/p/alpha"), "Up to date.");
        // The project view says once that nothing delivers shared components; no row offers a change for one.
        let p = project_value(&f, "/p/alpha");
        assert!(p["notes"].as_array().unwrap().iter().any(|n| n == SHARED_PUSH_NOTE));
        for r in p["rows"].as_array().unwrap().iter().filter(|r| r["kind"] == "shared") {
            assert!(r["push"].is_null() && r["suggested"]["kind"] == "nav", "{r}");
        }
        assert_ne!(p["pushAll"]["cmd"], "ds.controlApply");

        // The checkout is not on this Mac: the core's own fix is the note.
        let mut inp = inputs();
        inp.control = json!({ "available": false, "reason": "component-control is not installed yet", "fix": "Clone klappe-pm/shared-components into a projects folder." });
        let f = facts_from(&inp);
        let c = component_value(&f, "shared/release-kit").unwrap();
        let alpha = c["usedBy"].as_array().unwrap().iter().find(|u| u["project"] == "/p/alpha").unwrap();
        assert_eq!(alpha["state"], "notChecked");
        assert_eq!(alpha["pushNote"], "The shared-components checkout is not on this Mac, so nothing can be compared or changed. Clone klappe-pm/shared-components into a projects folder.");
    }

    #[test]
    fn a_shared_component_the_register_leaves_off_says_to_switch_it_on() {
        let s = shared_push_note(SharedCase { state: State::Behind, name: "kit", latest: Some("2.0.0"), folder: None, fix: None, listed: true, switched_on: false });
        assert_eq!(s, "Component updates is not on this Mac (merge sc-updates/work in shared-components), or the project is not. Until then, copy kit 2.0.0 into the project and record 2.0.0 in its shared-components.json. Switch it on for this project in Component control so the register records it.");
    }

    #[test]
    fn a_behind_shared_component_is_prepared_then_published_then_opened() {
        let mut inp = inputs();
        inp.updates_found = true;
        // beta is behind on guardline, and beta is one of the projects on this Mac.
        let push_of = |inp: &Inputs| -> (Value, Value) {
            let f = facts_from(inp);
            let c = component_value(&f, "shared/guardline").unwrap();
            let u = c["usedBy"].as_array().unwrap().iter().find(|u| u["project"] == "/p/beta").cloned().unwrap();
            (u["push"].clone(), u["pushNote"].clone())
        };
        let (push, note) = push_of(&inp);
        assert_eq!(push["cmd"], "updates.prepare");
        assert_eq!(push["args"], json!({ "project": "/p/beta", "component": "guardline" }));
        // 0.0.9 to 0.1.0 is a new minor in 0.x: breaking, so it says the pull request waits.
        assert_eq!(note, SHARED_MAJOR_NOTE);
        let p = project_value(&facts_from(&inp), "/p/beta");
        assert_eq!(p["pushShared"]["cmd"], "updates.prepare");
        assert_eq!(p["pushShared"]["args"], json!({ "project": "/p/beta" }));
        let row = p["rows"].as_array().unwrap().iter().find(|r| r["id"] == "shared/guardline").unwrap();
        assert_eq!(row["suggested"]["cmd"], "updates.prepare");
        // A prepared branch whose checks passed: Publish.
        inp.update_runs = vec![json!({ "command": "prepare", "component": "guardline", "to": "0.1.0", "projectPath": "/p/beta", "state": "prepared", "passed": true, "worktreeExists": true })];
        assert_eq!(push_of(&inp).0["cmd"], "updates.publish");
        assert!(project_value(&facts_from(&inp), "/p/beta")["pushShared"].is_null());
        // Checks that failed do not publish.
        inp.update_runs[0]["passed"] = json!(false);
        assert_eq!(push_of(&inp).0["cmd"], "updates.prepare");
        // A pull request was opened: the push leads to it.
        inp.update_runs.insert(0, json!({ "command": "publish", "component": "guardline", "to": "0.1.0", "projectPath": "/p/beta", "state": "published", "pullId": "o/beta#4" }));
        let (push, _) = push_of(&inp);
        assert_eq!(push["kind"], "nav");
        assert_eq!(push["to"], "/pulls/o%2Fbeta%234");
        // A later publish that failed (gh: the pull request is already open) does not hide it.
        inp.update_runs.insert(0, json!({ "command": "publish", "component": "guardline", "to": "0.1.0", "projectPath": "/p/beta", "state": "publish-failed" }));
        assert_eq!(push_of(&inp).0["to"], "/pulls/o%2Fbeta%234");
        // Missing and unresolved rows keep their notes: Component updates does not deliver a new component.
        let f = facts_from(&inp);
        let delta = component_value(&f, "shared/guardline").unwrap()["usedBy"].as_array().unwrap().iter().find(|u| u["project"] == "/p/delta").cloned().unwrap();
        assert!(delta["push"].is_null());
        assert_eq!(delta["pushNote"], SHARED_MISSING_NOTE);
    }

    #[test]
    fn majors_follow_the_caret_rule() {
        assert!(!breaking("0.2.0", "0.2.1"));
        assert!(breaking("0.2.0", "0.3.0"));
        assert!(breaking("0.0.1", "0.0.2"));
        assert!(breaking("1.4.0", "2.0.0"));
        assert!(!breaking("1.4.0", "1.5.0"));
        assert!(breaking("1.4.0", "1.4.1-rc.1"));
        assert!(breaking("x", "1.0.0"));
    }
}
