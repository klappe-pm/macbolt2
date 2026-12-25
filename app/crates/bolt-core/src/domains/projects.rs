//! projects: every git project on this Mac, what each can run, what is running for it now, and its
//! place in the Workbench registry.
//!
//! | Command | Kind | Answers |
//! |---|---|---|
//! | `projects.list` | read | every project with its git, run and registry summary |
//! | `projects.get {id}` | read | everything about one project, each field with its source |
//! | `projects.commits {id, day?, author?}` | read | the commits behind one bar of the chart (a local day, all branches) or one contributor |
//! | `projects.run {id, script}` | launch | runs one of the project's own scripts in a terminal |
//! | `projects.open {id, target}` | launch | opens the project in a terminal, Finder, the editor, GitHub, its page, or one commit's page (`target: commit, sha`) |
//! | `projects.setField {id, field, value}` | change | edits a Workbench registry field in its source file |

mod git;
mod live;
mod registry;
mod scripts;

use crate::util::{self, arg, arg_opt, Preview};
use anyhow::{anyhow, bail, Result};
use chrono::{DateTime, Duration, Local};
use rayon::prelude::*;
use serde_json::{json, Value};
use std::collections::{BTreeSet, HashMap};
use std::path::{Path, PathBuf};

pub fn dispatch(cmd: &str, args: &Value) -> Option<Result<Value>> {
    match cmd {
        "projects.list" => Some(list()),
        "projects.get" => Some(get(args)),
        "projects.commits" => Some(commits(args)),
        "projects.run" => Some(run_script(args)),
        "projects.open" => Some(open(args)),
        "projects.setField" => Some(set_field(args)),
        _ => None,
    }
}

const ACTIVITY_DAYS: i64 = 60;
/// How many commits `projects.commits` returns at most.
const COMMITS_CAP: usize = 200;
/// Every commit of the project for the history reads: all branches, tags, remotes and a detached
/// HEAD, but not a stash. A stash is two or three internal commits (one with three parents, which
/// would count as a merge) by "git stash", and they have no page on GitHub.
const EVERY_REF: [&str; 2] = ["--exclude=refs/stash", "--all"];

/// A path as one URL segment, the way the page's `fmt.enc` does it.
fn enc(s: &str) -> String {
    s.bytes().map(|b| if b.is_ascii_alphanumeric() || b"-_.~".contains(&b) { (b as char).to_string() } else { format!("%{b:02X}") }).collect()
}

// ---------------------------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------------------------

/// What is read from one project folder for the list.
struct Core {
    path: PathBuf,
    status: Option<git::Status>,
    last: Option<git::Commit>,
    remote: Option<git::Remote>,
    unpushed: Option<u32>,
    scripts: Vec<scripts::Script>,
    package_manager: Option<&'static str>,
    worktree: bool,
}

fn read_core(path: &Path) -> Core {
    let status = git::status(path);
    let last = git::last_commit(path);
    let remote = git::remote(path);
    let unpushed = match &status {
        Some(s) if s.ahead.is_some() => s.ahead,
        // No upstream, or one that is gone: what is on no remote at all still needs a push.
        // No remote: there is nothing to push to.
        Some(s) if s.has_commits && git::has_remote(path) => git::unpushed_without_upstream(path),
        _ => None,
    };
    let files = scripts::top_level(path);
    Core {
        path: path.to_path_buf(),
        status,
        last,
        remote,
        unpushed,
        scripts: scripts::discover(path),
        package_manager: files.contains("package.json").then(|| scripts::package_manager(&files)),
        worktree: git::is_worktree(path),
    }
}

fn folder_name(path: &Path) -> String {
    path.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default()
}

/// The Workbench source, when this Mac has one.
fn workbench() -> Option<registry::Workbench> {
    registry::locate().map(|root| registry::load(&root))
}

fn registry_state(wb: &Option<registry::Workbench>) -> Value {
    match wb {
        Some(w) => json!({
            "available": true,
            "root": util::tilde(&w.root),
            "revision": w.revision,
            "problems": w.problems,
        }),
        None => json!({
            "available": false,
            "reason": "No Workbench project registry was found on this Mac.",
            "fix": "Clone agent-runtime-config to ~/agent-runtime-config, or set \"workbenchRoot\" in MacBolt's settings.json.",
        }),
    }
}

fn row(core: &Core, running: &[live::Listener], entry: Option<&Value>) -> Value {
    let id = core.path.to_string_lossy().to_string();
    let status = core.status.as_ref();
    let dev = scripts::dev_script(&core.scripts);
    let mut v = json!({
        "id": id,
        "project": id,
        "name": folder_name(&core.path),
        "projectName": entry.and_then(|e| e["displayName"].as_str()).map(String::from).unwrap_or_else(|| folder_name(&core.path)),
        "path": util::tilde(&core.path),
        "worktree": core.worktree,
        "worktreeOf": git::main_checkout(&core.path).map(|m| m.to_string_lossy().to_string()),
        "branch": status.and_then(|s| s.branch.clone()),
        "detached": status.map(|s| s.branch.is_none() && s.has_commits).unwrap_or(false),
        "upstream": status.and_then(|s| s.upstream.clone()),
        "dirty": status.map(|s| s.dirty),
        "conflicts": status.map(|s| s.conflicts).unwrap_or(0),
        "unpushed": core.unpushed,
        "behind": status.and_then(|s| s.behind),
        "lastCommit": core.last,
        "lastCommitAt": core.last.as_ref().map(|c| c.at.clone()),
        "remoteUrl": core.remote.as_ref().map(|r| r.url.clone()),
        "remoteWeb": core.remote.as_ref().map(|r| r.web.clone()),
        "github": core.remote.as_ref().filter(|r| r.is_github).map(|r| r.slug.clone()),
        "packageManager": core.package_manager,
        "canRun": core.scripts.len(),
        "devScript": dev.map(|s| json!({ "id": s.id, "name": s.name, "command": s.command })),
        "running": running,
        "isRunning": !running.is_empty(),
        "inRegistry": entry.is_some(),
    });
    let obj = v.as_object_mut().unwrap();
    const KEYS: [&str; 15] = ["registryId", "state", "recordStatus", "tier", "sandbox", "sandboxEffective", "sandboxSource", "sandboxGlobal", "runtimes", "priority", "priorityExplicit", "prioritySource", "fixedPort", "url", "repository"];
    for key in KEYS {
        obj.insert(key.to_string(), entry.map(|e| e[key].clone()).unwrap_or(Value::Null));
    }
    v
}

fn checkouts(cores: &[Core]) -> Vec<registry::Checkout<'_>> {
    cores.iter().map(|c| registry::Checkout { path: &c.path, slug: c.remote.as_ref().map(|r| r.slug.as_str()), worktree: c.worktree }).collect()
}

/// An empty list would read as "no projects"; the first run on a Mac with no folder set says what to do instead.
fn no_folder() -> Value {
    json!({
        "available": false,
        "reason": "No project folder is set",
        "fix": "Add one in Settings",
        "projects": [],
        "counts": { "all": 0, "active": 0, "inactive": 0, "archived": 0, "unregistered": 0 },
        "notOnThisMac": [],
        "registry": registry_state(&workbench()),
    })
}

fn list() -> Result<Value> {
    if util::repo_roots().is_empty() {
        return Ok(no_folder());
    }
    let repos = util::find_repos();
    let (listeners, cores) = rayon::join(live::scan, || repos.par_iter().map(|p| read_core(p)).collect::<Vec<Core>>());
    let by_project = live::by_project(&listeners, &repos);
    let wb = workbench();
    let assigned = wb.as_ref().map(|w| w.assign(&checkouts(&cores))).unwrap_or_default();

    let rows: Vec<Value> = cores
        .iter()
        .map(|core| {
            let entry = assigned.get(&core.path).and_then(|id| wb.as_ref().map(|w| w.entry(id)));
            row(core, by_project.get(&core.path).map(Vec::as_slice).unwrap_or(&[]), entry.as_ref())
        })
        .collect();

    // Registered projects with no checkout on this Mac: shown apart, since nothing can run from them.
    let not_here: Vec<Value> = wb
        .as_ref()
        .map(|w| {
            let here: BTreeSet<&String> = assigned.values().collect();
            w.ids()
                .iter()
                .filter(|id| !here.contains(id))
                .map(|id| {
                    let e = w.entry(id);
                    json!({ "registryId": id, "name": e["displayName"].as_str().unwrap_or(id), "state": e["state"], "repository": e["repository"], "path": e["recordPath"], "tier": e["tier"], "source": e["stateSource"] })
                })
                .collect()
        })
        .unwrap_or_default();

    let count = |state: &str| rows.iter().filter(|r| r["state"] == state).count();
    Ok(json!({
        "available": true,
        "projects": rows,
        "counts": {
            "all": rows.len(),
            "active": count("active"),
            "inactive": count("inactive"),
            "archived": count("archived"),
            "unregistered": rows.iter().filter(|r| r["inRegistry"] == false).count(),
        },
        "notOnThisMac": not_here,
        "registry": registry_state(&wb),
    }))
}

/// Confirms an id from the page is one of the operator's projects and returns its folder.
fn known(id: &str, repos: &[PathBuf]) -> Result<PathBuf> {
    let wanted = util::expand(id);
    repos.iter().find(|r| **r == wanted).cloned().ok_or_else(|| anyhow!("{id} is not one of your projects"))
}

/// The registry id of one project, matched the same way the list matches it.
fn registry_id_of(wb: &registry::Workbench, dir: &Path, repos: &[PathBuf]) -> Option<String> {
    let remotes: Vec<(bool, Option<git::Remote>)> = repos.par_iter().map(|p| (git::is_worktree(p), git::remote(p))).collect();
    let checkouts: Vec<registry::Checkout> = repos.iter().zip(&remotes).map(|(p, (worktree, remote))| registry::Checkout { path: p, slug: remote.as_ref().map(|r| r.slug.as_str()), worktree: *worktree }).collect();
    wb.assign(&checkouts).remove(dir)
}

fn field(name: &str, value: impl Into<Value>, source: impl Into<Value>) -> Value {
    json!({ "field": name, "value": value.into(), "source": source.into() })
}

fn editable(mut row: Value, name: &str, current: &Value, options: &[(&str, &str)]) -> Value {
    row["edit"] = json!({
        "field": name,
        "value": current,
        "options": options.iter().map(|(value, label)| json!({ "value": value, "label": label })).collect::<Vec<_>>(),
    });
    row
}

fn modified(path: &Path) -> Option<String> {
    let time = std::fs::metadata(path).ok()?.modified().ok()?;
    Some(DateTime::<Local>::from(time).to_rfc3339_opts(chrono::SecondsFormat::Secs, false))
}

fn names_in(dir: &Path) -> Vec<String> {
    let mut names: Vec<String> = std::fs::read_dir(dir).map(|rd| rd.filter_map(|e| e.ok()).map(|e| e.file_name().to_string_lossy().to_string()).filter(|n| !n.starts_with('.')).collect()).unwrap_or_default();
    names.sort();
    names.truncate(200);
    names
}

/// The agent files in a project: instructions, settings, skills, rules, agents, commands, hooks and
/// MCP servers. Names and paths only; nothing inside them is returned.
fn agent_files(dir: &Path, wb: Option<(&registry::Workbench, &str)>) -> Vec<Value> {
    let mut out: Vec<Value> = Vec::new();
    let mut add = |kind: &str, name: &str, relative: &str, base: &Path, scope: &str| {
        let full = base.join(relative);
        out.push(json!({ "id": format!("{scope}:{kind}:{relative}:{name}"), "kind": kind, "name": name, "path": relative, "source": util::tilde(&full), "changed": modified(&full), "scope": scope }));
    };
    for file in ["CLAUDE.md", "CLAUDE.local.md", ".claude/CLAUDE.md", "AGENTS.md", "GEMINI.md", ".cursorrules", ".github/copilot-instructions.md"] {
        if dir.join(file).is_file() {
            add("Instructions", file, file, dir, "Project");
        }
    }
    for file in [".claude/settings.json", ".claude/settings.local.json", ".codex/config.toml", "opencode.json", ".claude/agent-runtime-config-delivered.json"] {
        if dir.join(file).is_file() {
            add(if file.ends_with("delivered.json") { "Delivery record" } else { "Settings" }, file, file, dir, "Project");
        }
    }
    for base in [".claude/skills", ".agents/skills"] {
        for name in names_in(&dir.join(base)) {
            let relative = format!("{base}/{name}/SKILL.md");
            if dir.join(&relative).is_file() {
                add("Skill", &name, &relative, dir, "Project");
            }
        }
    }
    for (kind, base) in [("Rule", ".claude/rules"), ("Rule", ".cursor/rules"), ("Agent", ".claude/agents"), ("Command", ".claude/commands"), ("Hook", ".claude/hooks")] {
        for name in names_in(&dir.join(base)) {
            let relative = format!("{base}/{name}");
            if dir.join(&relative).is_file() {
                let shown = if kind == "Hook" { name.clone() } else { name.rsplit_once('.').map(|(stem, _)| stem.to_string()).unwrap_or(name.clone()) };
                add(kind, &shown, &relative, dir, "Project");
            }
        }
    }
    // Hook events and MCP servers are named inside JSON files: only the names are read.
    for file in [".claude/settings.json", ".claude/settings.local.json"] {
        if let Ok(v) = util::read_json::<Value>(&dir.join(file)) {
            if let Some(hooks) = v.get("hooks").and_then(|h| h.as_object()) {
                for event in hooks.keys().take(50) {
                    add("Hook event", event, file, dir, "Project");
                }
            }
        }
    }
    if let Ok(v) = util::read_json::<Value>(&dir.join(".mcp.json")) {
        if let Some(servers) = v.get("mcpServers").and_then(|s| s.as_object()) {
            for name in servers.keys().take(100) {
                add("MCP server", name, ".mcp.json", dir, "Project");
            }
        }
    }
    if let Some((w, id)) = wb {
        for (kind, relative) in [("Instructions", format!("projects/roots/{id}/AGENTS.md")), ("Project record", registry::record_file(id)), ("MCP record", format!("projects/roots/{id}/mcp.json"))] {
            if w.root.join(&relative).is_file() {
                add(kind, relative.rsplit('/').next().unwrap_or(&relative), &relative, &w.root, "Workbench source");
            }
        }
    }
    out
}

/// The version in a dependency spec such as `file:vendor/klappe-design-system-0.1.12.tgz` or `^0.1.12`.
fn version_in(spec: &str) -> Option<String> {
    regex::Regex::new(r"(\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?)").ok()?.captures(spec).map(|c| c[1].trim_end_matches(".tgz").trim_end_matches('.').to_string())
}

/// `project_id = "x"` in `supabase/config.toml`.
fn supabase_project_id(text: &str) -> Option<String> {
    toml::from_str::<toml::Value>(text).ok()?.get("project_id")?.as_str().map(String::from)
}

/// The ref of the linked Supabase project, from `supabase/.temp/project-ref`: twenty lowercase letters.
fn supabase_ref(dir: &Path) -> Option<String> {
    let text = std::fs::read_to_string(dir.join("supabase/.temp/project-ref")).ok()?;
    let r = text.trim();
    (r.len() == 20 && r.bytes().all(|b| b.is_ascii_lowercase())).then(|| r.to_string())
}

/// The services a project is connected to, from the files that say so.
fn connected(dir: &Path, core: &Core) -> Vec<Value> {
    let id = core.path.to_string_lossy().to_string();
    let mut out = Vec::new();
    let mut add = |service: &str, value: String, detail: Option<String>, file: &str, to: Option<String>| {
        out.push(json!({ "service": service, "value": value, "detail": detail, "source": util::tilde(&dir.join(file)), "to": to }));
    };
    if let Some(r) = &core.remote {
        // In a linked worktree .git is a file: the remote is in the main checkout's git folder. An
        // absolute path replaces the folder when `add` joins it.
        let config = git::common_dir(dir).map(|c| c.join("config")).unwrap_or_else(|| dir.join(".git/config"));
        add(if r.is_github { "GitHub" } else { "Git remote" }, r.slug.clone(), Some(r.url.clone()), &config.to_string_lossy(), Some(format!("/repos/{}", enc(&id))));
    }
    if let Ok(v) = util::read_json::<Value>(&dir.join(".vercel/project.json")) {
        let name = v.get("projectName").and_then(|n| n.as_str()).unwrap_or("linked").to_string();
        let project_id = v.get("projectId").and_then(|n| n.as_str()).filter(|p| !p.is_empty());
        // The Vercel screen is keyed by the project id; without one the list is the nearest record.
        let to = project_id.map(|p| format!("/vercel/{}", enc(p))).unwrap_or_else(|| "/vercel".into());
        add("Vercel", name, project_id.map(|p| format!("project {p}")), ".vercel/project.json", Some(to));
    }
    if dir.join("supabase/config.toml").is_file() {
        let project = std::fs::read_to_string(dir.join("supabase/config.toml")).ok().and_then(|t| supabase_project_id(&t));
        // `project_id` in config.toml is only the local name. The Supabase screen is keyed by the linked
        // project's ref, which `supabase link` writes to .temp/project-ref; only that reaches the record.
        let project_ref = supabase_ref(dir);
        let to = project_ref.as_deref().map(|r| format!("/supabase/{}", enc(r))).unwrap_or_else(|| "/supabase".into());
        add("Supabase", project.unwrap_or_else(|| "configured".into()), project_ref.map(|r| format!("linked to {r}")), "supabase/config.toml", Some(to));
    } else if dir.join("supabase").is_dir() {
        add("Supabase", "folder only".into(), Some("supabase/ has no config.toml".into()), "supabase", Some("/supabase".into()));
    }
    let package = util::read_json::<Value>(&dir.join("package.json")).ok();
    let ds_spec = package.as_ref().and_then(|p| ["dependencies", "devDependencies"].iter().find_map(|k| p.get(k).and_then(|d| d.get("@klappe/design-system")).and_then(|s| s.as_str()).map(String::from)));
    let has_design = dir.join("DESIGN.md").is_file();
    if has_design || ds_spec.is_some() || dir.join("ds.config.json").is_file() {
        let version = ds_spec.as_deref().and_then(version_in);
        let value = match (&version, &ds_spec) {
            (Some(v), _) => v.clone(),
            (None, Some(spec)) => spec.clone(),
            (None, None) => if has_design { "DESIGN.md, no package".into() } else { "ds.config.json, no package".into() },
        };
        let mut parts = Vec::new();
        if has_design {
            parts.push("DESIGN.md");
        }
        if dir.join("ds.config.json").is_file() {
            parts.push("ds.config.json");
        }
        if dir.join("design/spec.json").is_file() {
            parts.push("design/spec.json");
        }
        let file = if ds_spec.is_some() { "package.json" } else if has_design { "DESIGN.md" } else { "ds.config.json" };
        add("Design system", value, (!parts.is_empty()).then(|| parts.join(", ")), file, Some(format!("/components/projects/{}", enc(&id))));
    }
    if let Some(compose) = ["compose.yaml", "compose.yml", "docker-compose.yml", "docker-compose.yaml"].iter().find(|f| dir.join(f).is_file()) {
        add("Containers", compose.to_string(), None, compose, Some("/containers".into()));
    }
    let workflows = names_in(&dir.join(".github/workflows")).into_iter().filter(|n| n.ends_with(".yml") || n.ends_with(".yaml")).count();
    if workflows > 0 {
        // MacBolt has no screen for workflows; the row's source opens the folder instead.
        add("GitHub Actions", format!("{workflows} workflow{}", if workflows == 1 { "" } else { "s" }), None, ".github/workflows", None);
    }
    // Environment files: that they exist, never what is in them.
    let envs: Vec<String> = scripts::top_level(dir).into_iter().filter(|n| n == ".env" || n.starts_with(".env.")).collect();
    if !envs.is_empty() {
        add("Environment files", envs.join(", "), Some("names only, contents are not read".into()), &envs[0], None);
    }
    out
}

/// Editors found on this Mac, the one in use first.
fn editors() -> Vec<String> {
    let chosen = util::editor_app();
    let others = util::EDITORS.iter().map(|n| n.to_string()).filter(|n| Some(n) != chosen.as_ref() && util::app_path(n).is_some());
    chosen.clone().into_iter().chain(others).collect()
}

fn get(args: &Value) -> Result<Value> {
    let id: String = arg(args, "id")?;
    let repos = util::find_repos();
    let dir = known(&id, &repos)?;

    // Every git read runs side by side.
    let since = (Local::now() - Duration::days(ACTIVITY_DAYS)).format("--since=%Y-%m-%dT00:00:00").to_string();
    let log_format = format!("--format=%H{0}%cI{0}%s{0}%an", git::SEP);
    let author_format = format!("--format=%an{}%cI", git::SEP);
    let tasks: Vec<(&str, Vec<&str>)> = vec![
        ("activity", [&["log"][..], &EVERY_REF, &[since.as_str(), "--format=%cI %P"]].concat()),
        ("recent", vec!["log", "-25", &log_format]),
        ("authors", [&["log"][..], &EVERY_REF, &["-5000", author_format.as_str()]].concat()),
        ("total", vec!["rev-list", "--count", "HEAD"]),
        ("branches", vec!["for-each-ref", "--format=%(refname:short)", "refs/heads"]),
        ("default", vec!["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"]),
        ("stashes", vec!["stash", "list", "--format=%gd"]),
        ("worktrees", vec!["worktree", "list", "--porcelain"]),
    ];
    let ((core, listeners), read): ((Core, Vec<live::Listener>), HashMap<&str, Option<String>>) = rayon::join(
        || rayon::join(|| read_core(&dir), live::scan),
        || tasks.par_iter().map(|(key, a)| (*key, git::git(&dir, a, 15))).collect(),
    );
    let text = |key: &str| read.get(key).cloned().flatten();
    let lines = |key: &str| text(key).map(|t| t.lines().filter(|l| !l.trim().is_empty()).count());

    let running = live::by_project(&listeners, &repos).remove(&dir).unwrap_or_default();
    let wb = workbench();
    let registry_id = wb.as_ref().and_then(|w| registry_id_of(w, &dir, &repos));
    let entry = registry_id.as_ref().and_then(|rid| wb.as_ref().map(|w| w.entry(rid)));
    let project = row(&core, &running, entry.as_ref());
    let shown = util::tilde(&dir);

    // Details: one row per field, with the file it comes from and how to edit it.
    let mut details = vec![field("Folder", shown.clone(), "git project found in your code folders")];
    if let Some(e) = &entry {
        let text_of = |key: &str| e[key].as_str().map(String::from);
        details.push(field("Workbench name", e["displayName"].clone(), e["stateSource"].clone()));
        details.push(field("Workbench id", e["registryId"].clone(), e["stateSource"].clone()));
        if e["inRegistryFile"] == true {
            let state = editable(field("State", e["state"].clone(), e["stateSource"].clone()), "state", &e["state"], &[("active", "Active"), ("inactive", "Inactive"), ("archived", "Archived")]);
            details.push(state);
            let current = if e["priorityExplicit"] == true { e["priority"].clone() } else { json!("inherit") };
            let inherit = format!("Default ({})", text_of("priorityDefault").unwrap_or_else(|| "none".into()).to_uppercase());
            details.push(editable(field("Priority", e["priority"].clone(), e["prioritySource"].clone()), "priority", &current, &[("inherit", inherit.as_str()), ("p0", "P0, do it now"), ("p1", "P1, this cycle"), ("p2", "P2, when there is room")]));
        } else {
            details.push(field("State", e["state"].clone(), e["stateSource"].clone()));
        }
        if !e["recordSource"].is_null() {
            if e["recordStatus"] != e["state"] {
                details.push(field("Record status", e["recordStatus"].clone(), e["recordSource"].clone()));
            }
            let tier = text_of("tier").unwrap_or_default();
            let mut tiers: Vec<(&str, &str)> = vec![("normal", "normal"), ("-", "- (none)")];
            if !tiers.iter().any(|(v, _)| *v == tier) && !tier.is_empty() {
                tiers.insert(0, (tier.as_str(), tier.as_str()));
            }
            details.push(editable(field("Tier", e["tier"].clone(), e["recordSource"].clone()), "tier", &e["tier"], &tiers));
            let global = format!("Inherit ({})", text_of("sandboxGlobal").unwrap_or_else(|| "not set".into()));
            details.push(editable(field("Sandbox", e["sandbox"].clone(), e["recordSource"].clone()), "sandbox", &e["sandbox"], &[("inherit", global.as_str()), ("on", "On"), ("off", "Off")]));
            details.push(field("Sandbox in effect", e["sandboxEffective"].clone(), e["sandboxSource"].clone()));
            details.push(field("Runtimes", e["runtimes"].as_array().map(|a| a.iter().filter_map(|r| r.as_str()).collect::<Vec<_>>().join(", ")).unwrap_or_default(), e["recordSource"].clone()));
            details.push(field("Record path", e["recordPath"].clone(), e["recordSource"].clone()));
        }
        details.push(field("Registered repository", e["repository"].clone(), e["stateSource"].clone()));
    } else {
        let reason = if wb.is_some() { "Not in the Workbench registry" } else { "No Workbench registry on this Mac" };
        details.push(field("State", reason, wb.as_ref().map(|w| util::tilde(&w.root.join(registry::REGISTRY_FILE)))));
    }
    if let Some(pm) = core.package_manager {
        let lock = match pm {
            "pnpm" => "pnpm-lock.yaml",
            "yarn" => "yarn.lock",
            "bun" => "bun.lock",
            _ => "package.json",
        };
        details.push(field("Package manager", pm, format!("{shown}/{lock}")));
    }
    if core.worktree {
        details.push(field("Kind", "Linked worktree", format!("{shown}/.git")));
    }

    // Git summary. When `git status` failed or ran out of time, its rows are unknown, not "no commits
    // yet" and zero changes: they are sent blank and the answer says why.
    let read = core.status.is_some();
    let git_problem = (!read).then(|| format!("git status could not be read in {shown}: it failed or took longer than 10 seconds. Branch, changes and upstream are not known."));
    let status = core.status.clone().unwrap_or_default();
    let known = |v: Value| if read { v } else { Value::Null };
    let unread = "git status could not be read";
    let from_status = |s: &'static str| if read { s } else { unread };
    let mut git_rows = vec![
        field("Branch", known(json!(status.branch.clone().unwrap_or_else(|| if status.has_commits { "detached HEAD".into() } else { "no commits yet".into() }))), from_status("git status")),
        field("Upstream", known(json!(status.upstream.clone())), from_status("git status")),
        field("Changed files", known(json!(status.dirty)), from_status("git status")),
        field("Untracked files", known(json!(status.untracked)), from_status("git status")),
        field("Unpushed commits", core.unpushed, if status.ahead.is_some() { "git status" } else { "git rev-list HEAD --not --remotes" }),
        field("Behind upstream", known(json!(status.behind)), from_status("git status (as of the last fetch)")),
    ];
    if status.conflicts > 0 {
        git_rows.push(field("Conflicts", status.conflicts, "git status"));
    }
    if let Some(c) = &core.last {
        // `sha` and `author` are their own values; `detail` stays for anything that still reads it.
        git_rows.push(json!({ "field": "Last commit", "value": c.subject, "at": c.at, "sha": c.sha, "author": c.author, "detail": format!("{} · {}", c.sha, c.author), "source": "git log -1" }));
    }
    git_rows.push(field("Commits", text("total").and_then(|t| t.trim().parse::<u64>().ok()), "git rev-list --count HEAD"));
    git_rows.push(field("Local branches", lines("branches"), "git for-each-ref refs/heads"));
    git_rows.push(field("Default branch", text("default").map(|t| t.trim().trim_start_matches("origin/").to_string()), "git symbolic-ref refs/remotes/origin/HEAD"));
    git_rows.push(field("Stashes", lines("stashes"), "git stash list"));
    git_rows.push(field("Worktrees", text("worktrees").map(|t| t.lines().filter(|l| l.starts_with("worktree ")).count()), "git worktree list"));
    git_rows.push(field("Remote", core.remote.as_ref().map(|r| r.url.clone()), format!("{}/config", git::common_dir(&dir).map(|c| util::tilde(&c)).unwrap_or_else(|| format!("{shown}/.git")))));

    // Launch settings.
    let dev = scripts::dev_script(&core.scripts);
    let mut launch = vec![
        field("Dev script", dev.map(|s| s.command.clone()), dev.map(|s| format!("{shown}/{}", s.file))),
        field("Terminal", util::terminal_app(), "MacBolt settings"),
        field("Editor", editors().into_iter().next(), "MacBolt settings"),
    ];
    if let Some(e) = &entry {
        if let Some(profile) = e["runProfile"].as_object() {
            let src = e["runProfileSource"].clone();
            launch.push(field("Fixed port", e["fixedPort"].clone(), src.clone()));
            launch.push(field("Page", e["url"].clone(), src.clone()));
            if let Some(compose) = profile.get("compose") {
                let services = compose.get("services").and_then(|s| s.as_array()).map(|a| a.iter().filter_map(|s| s.as_str()).collect::<Vec<_>>().join(", ")).filter(|s| !s.is_empty());
                launch.push(field("Compose file", compose.get("file").cloned(), src.clone()));
                launch.push(field("Compose services", services.unwrap_or_else(|| "all".into()), src.clone()));
                if profile.get("composeIsApp").and_then(|b| b.as_bool()) == Some(true) {
                    launch.push(field("App runs in", "the compose stack", src.clone()));
                }
            }
            if let Some(script) = profile.get("script").and_then(|s| s.as_str()) {
                // One value per row: the script, then the package file it is in.
                launch.push(field("Start script", script, src.clone()));
                launch.push(field("Package file", profile.get("packagePath").and_then(|p| p.as_str()).unwrap_or("package.json"), src.clone()));
            }
        }
    }

    let today = Local::now().date_naive();
    let by_day = git::commits_by_day(&text("activity").unwrap_or_default(), today, ACTIVITY_DAYS);
    let commits_in_window: u32 = by_day.iter().map(|d| d.commits).sum();
    let wb_pair = match (&wb, &registry_id) {
        (Some(w), Some(rid)) => Some((w, rid.as_str())),
        _ => None,
    };

    Ok(json!({
        "project": project,
        "details": details,
        "git": git_rows,
        "gitProblem": git_problem,
        "scripts": core.scripts,
        "running": running,
        "launch": launch,
        "agentFiles": agent_files(&dir, wb_pair),
        "connected": connected(&dir, &core),
        "commitsByDay": by_day,
        "commitsInWindow": commits_in_window,
        "activityDays": ACTIVITY_DAYS,
        "recentCommits": git::parse_log(&text("recent").unwrap_or_default()),
        "contributors": git::contributors(&text("authors").unwrap_or_default()),
        "editors": editors(),
        "terminal": util::terminal_app(),
        "registry": registry_state(&wb),
    }))
}

/// `projects.commits {id, day?, author?}`: the commits behind one bar of the chart (one local day,
/// all branches, the way `commits_by_day` counts them) or behind one contributor's count. Newest
/// first, at most `COMMITS_CAP`; `truncated` says when there were more. With neither filter it is
/// the newest commits on all branches.
fn commits(args: &Value) -> Result<Value> {
    let id: String = arg(args, "id")?;
    let day: Option<String> = arg_opt(args, "day");
    let author: Option<String> = arg_opt(args, "author");
    let dir = known(&id, &util::find_repos())?;
    commits_in(&dir, day.as_deref(), author.as_deref())
}

/// Narrows in git first (the day's window, the name as a substring), then exactly in Rust, and caps
/// only after that, so the rows behind a count are never cut off before they are picked.
fn commits_in(dir: &Path, day: Option<&str>, author: Option<&str>) -> Result<Value> {
    let date = day.map(|d| chrono::NaiveDate::parse_from_str(d, "%Y-%m-%d").map_err(|_| anyhow!("{d} is not a day (YYYY-MM-DD)"))).transpose()?;
    // Written back in full ("2026-1-5" is read, but only "2026-01-05" matches a bar).
    let day = date.map(|d| d.format("%Y-%m-%d").to_string());
    let format = format!("--format=%H{0}%cI{0}%s{0}%an", git::SEP);
    // --date-order: newest first, but never a parent before its child, so commits made in the same second keep their order.
    let mut a: Vec<String> = std::iter::once("log").chain(["--date-order"]).chain(EVERY_REF).map(String::from).chain([format]).collect();
    if let Some(date) = date {
        // git reads a time without a zone as local time, the zone `local_day` buckets in; the exact
        // edges are decided in Rust below.
        a.push(format!("--since={}T00:00:00", date));
        a.push(format!("--until={}T00:00:00", date + Duration::days(1)));
    }
    match author {
        // `--author` matches a part of the name ("T" also brings "Tim"), so git is not asked to cut
        // the list: the whole name is matched below and the cap applied after.
        Some(name) => {
            a.push("--fixed-strings".into());
            a.push(format!("--author={name}"));
        }
        None => a.push(format!("-{}", COMMITS_CAP + 1)),
    }
    let refs: Vec<&str> = a.iter().map(String::as_str).collect();
    let text = git::git(dir, &refs, 15).ok_or_else(|| anyhow!("git log could not be read in {}", util::tilde(dir)))?;
    let mut found = git::parse_log(&text);
    if let Some(d) = &day {
        found = git::commits_on_day(found, d);
    }
    if let Some(name) = author {
        found = git::commits_by_author(found, name);
    }
    let truncated = found.len() > COMMITS_CAP;
    found.truncate(COMMITS_CAP);
    Ok(json!({ "project": dir.to_string_lossy(), "day": day, "author": author, "cap": COMMITS_CAP, "truncated": truncated, "commits": found }))
}

// ---------------------------------------------------------------------------------------------
// Launching
// ---------------------------------------------------------------------------------------------

fn run_script(args: &Value) -> Result<Value> {
    let id: String = arg(args, "id")?;
    let wanted: String = arg(args, "script")?;
    let dir = known(&id, &util::find_repos())?;
    run_script_in(&dir, &wanted, args)
}

/// Runs one of the project's own scripts. `wanted` must be the id of a script found in the folder:
/// the command that runs comes from that list, never from the page.
/// True when a command to be run in `dir` is one of its scripts marked risky, or reads like one.
pub(crate) fn command_is_risky(dir: &Path, command: &str) -> bool {
    scripts::looks_risky(command, Some(command)) || scripts::discover(dir).iter().any(|s| s.risky && command.contains(&s.command))
}

fn run_script_in(dir: &Path, wanted: &str, args: &Value) -> Result<Value> {
    let found = scripts::discover(dir);
    let script = found.iter().find(|s| s.id == wanted).ok_or_else(|| anyhow!("{wanted} is not one of this project's scripts"))?;
    let mut preview = util::terminal_preview(dir, Some(&script.command));
    if script.risky {
        preview.destructive = true;
        preview.effect = format!("This may delete, reset or publish something, so read it first. {}", preview.effect);
        if let Some(runs) = &script.runs {
            preview.command = format!("{}\n# which runs: {runs}", preview.command);
        }
    }
    if let Some(v) = util::guard(args, &preview) {
        return Ok(v);
    }
    let name = folder_name(dir);
    let out = util::open_in_terminal(dir, Some(&script.command), &format!("{name}: {}", script.name))?;
    Ok(util::done(&format!("Started {} in {}", script.name, name), Some(&out)))
}

fn open_preview(effect: String, target: &str, app: Option<&str>) -> Preview {
    let command = match app {
        Some(a) => util::shell_line("open", &["-a", a, target]),
        None => util::shell_line("open", &[target]),
    };
    Preview { effect, command, cwd: None, destructive: false }
}

/// The web page of one commit. Only GitHub's address shape is known; the sha must be hex, 7 to 40 long,
/// so nothing from the page can change the address beyond that one segment.
fn commit_url(remote: &git::Remote, sha: &str) -> Result<String> {
    if !(7..=40).contains(&sha.len()) || !sha.bytes().all(|b| b.is_ascii_hexdigit()) {
        bail!("{sha} is not a commit id");
    }
    if !remote.is_github {
        bail!("Only GitHub commit pages are known; this remote is on {}", remote.host);
    }
    Ok(format!("{}/commit/{}", remote.web.trim_end_matches('/'), sha.to_ascii_lowercase()))
}

/// A local page address MacBolt may open: this Mac only, http, a port.
fn is_local_url(url: &str) -> bool {
    regex::Regex::new(r"^http://(?:127\.0\.0\.1|localhost):\d{1,5}(?:/[A-Za-z0-9._~/-]*)?$").map(|re| re.is_match(url)).unwrap_or(false)
}

/// A folder inside the project, from a relative path sent by the page.
fn inside(dir: &Path, relative: &str) -> Result<PathBuf> {
    let rel = Path::new(relative);
    if relative.is_empty() || rel.is_absolute() || rel.components().any(|c| !matches!(c, std::path::Component::Normal(_))) {
        bail!("{relative} is not a path inside this project");
    }
    let root = dir.canonicalize()?;
    let full = dir.join(rel).canonicalize().map_err(|_| anyhow!("{relative} does not exist in this project"))?;
    if !full.starts_with(&root) {
        bail!("{relative} leads outside this project");
    }
    Ok(full)
}

/// The GitHub page of a registered project that has no folder on this Mac.
fn open_registered(registry_id: &str, args: &Value) -> Result<Value> {
    let wb = workbench().ok_or_else(|| anyhow!("No Workbench project registry was found on this Mac."))?;
    if !wb.ids().iter().any(|i| i == registry_id) {
        bail!("{registry_id} is not in the Workbench registry");
    }
    let repository = wb.entry(registry_id)["repository"].as_str().map(String::from).ok_or_else(|| anyhow!("No repository is registered for {registry_id}"))?;
    open_repository(&repository, args)
}

fn open_repository(repository: &str, args: &Value) -> Result<Value> {
    // Same shape the Workbench accepts: owner/repo, nothing that could change the address.
    if !regex::Regex::new(r"^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}/[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$").unwrap().is_match(repository) {
        bail!("{repository} is not a repository name");
    }
    let url = format!("https://github.com/{repository}");
    if let Some(v) = util::guard(args, &open_preview(format!("Opens {url} in your browser."), &url, None)) {
        return Ok(v);
    }
    let out = util::open_with(&url, None)?;
    Ok(util::done(&format!("Opened {repository}"), Some(&out)))
}

fn open(args: &Value) -> Result<Value> {
    let target: String = arg(args, "target")?;
    if args.get("id").map(|v| v.is_null()).unwrap_or(true) {
        let registry_id: String = arg(args, "registryId").map_err(|_| anyhow!("missing argument: id"))?;
        if target != "github" {
            bail!("{registry_id} has no folder on this Mac, so only its GitHub page can be opened");
        }
        return open_registered(&registry_id, args);
    }
    let id: String = arg(args, "id")?;
    let repos = util::find_repos();
    let dir = known(&id, &repos)?;
    let name = folder_name(&dir);
    let shown = util::tilde(&dir);
    let dir_text = dir.to_string_lossy().to_string();

    match target.as_str() {
        "terminal" => {
            let preview = util::terminal_preview(&dir, None);
            if let Some(v) = util::guard(args, &preview) {
                return Ok(v);
            }
            let out = util::open_in_terminal(&dir, None, &name)?;
            Ok(util::done(&format!("Opened a terminal in {name}"), Some(&out)))
        }
        "finder" => {
            util::check_open(&dir_text)?;
            if let Some(v) = util::guard(args, &open_preview(format!("Shows {shown} in Finder."), &dir_text, None)) {
                return Ok(v);
            }
            let out = util::open_with(&dir_text, None)?;
            Ok(util::done(&format!("Opened {name} in Finder"), Some(&out)))
        }
        "editor" => {
            let wanted: Option<String> = arg_opt(args, "app");
            let installed = editors();
            let app = match wanted {
                Some(w) => installed.iter().find(|e| **e == w).cloned().ok_or_else(|| anyhow!("{w} is not installed"))?,
                None => installed.first().cloned().ok_or_else(|| anyhow!("No editor was found. Install Visual Studio Code or Cursor in Applications."))?,
            };
            if let Some(v) = util::guard(args, &open_preview(format!("Opens {shown} in {app}."), &dir_text, Some(&app))) {
                return Ok(v);
            }
            let out = util::open_with(&dir_text, Some(&app))?;
            Ok(util::done(&format!("Opened {name} in {app}"), Some(&out)))
        }
        "github" => {
            let remote = git::remote(&dir).ok_or_else(|| anyhow!("{name} has no remote to open"))?;
            if let Some(v) = util::guard(args, &open_preview(format!("Opens {} in your browser.", remote.web), &remote.web, None)) {
                return Ok(v);
            }
            let out = util::open_with(&remote.web, None)?;
            Ok(util::done(&format!("Opened {}", remote.slug), Some(&out)))
        }
        "commit" => {
            let sha: String = arg(args, "sha")?;
            let remote = git::remote(&dir).ok_or_else(|| anyhow!("{name} has no remote, so its commits have no web page"))?;
            let url = commit_url(&remote, &sha)?;
            if let Some(v) = util::guard(args, &open_preview(format!("Opens commit {} of {} in your browser.", &sha[..sha.len().min(12)], remote.slug), &url, None)) {
                return Ok(v);
            }
            let out = util::open_with(&url, None)?;
            Ok(util::done(&format!("Opened commit {}", &sha[..sha.len().min(12)]), Some(&out)))
        }
        "web" => {
            // The page of something that is running for this project now, else its fixed address.
            let port: Option<u16> = arg_opt(args, "port");
            let mine = live::by_project(&live::scan(), &repos).remove(&dir).unwrap_or_default();
            let url = match port {
                Some(p) => mine.iter().find(|l| l.port == p).map(|l| l.url.clone()).ok_or_else(|| anyhow!("Nothing of {name} is listening on port {p}"))?,
                None => match mine.first() {
                    Some(l) => l.url.clone(),
                    None => workbench()
                        .and_then(|w| registry_id_of(&w, &dir, &repos).map(|rid| w.entry(&rid)))
                        .and_then(|e| e["url"].as_str().map(String::from))
                        .ok_or_else(|| anyhow!("Nothing of {name} is running, and it has no fixed page. Start its dev script first."))?,
                },
            };
            if !is_local_url(&url) {
                bail!("{url} is not a local page");
            }
            if let Some(v) = util::guard(args, &open_preview(format!("Opens {url} in your browser."), &url, None)) {
                return Ok(v);
            }
            let out = util::open_with(&url, None)?;
            Ok(util::done(&format!("Opened {url}"), Some(&out)))
        }
        other => {
            // A folder inside the project: `{"target": "folder", "path": "docs"}` or the path as the target.
            let relative: String = if other == "folder" { arg(args, "path")? } else { other.to_string() };
            let full = inside(&dir, &relative)?;
            let full_text = full.to_string_lossy().to_string();
            // A repository can hold a script or an app that would run when opened.
            util::check_open(&full_text)?;
            if let Some(v) = util::guard(args, &open_preview(format!("Opens {} with its default app.", util::tilde(&full)), &full_text, None)) {
                return Ok(v);
            }
            let out = util::open_with(&full_text, None)?;
            Ok(util::done(&format!("Opened {relative}"), Some(&out)))
        }
    }
}

// ---------------------------------------------------------------------------------------------
// Editing the registry
// ---------------------------------------------------------------------------------------------

fn set_field(args: &Value) -> Result<Value> {
    let id: String = arg(args, "id")?;
    let repos = util::find_repos();
    let dir = known(&id, &repos)?;
    let root = registry::locate().ok_or_else(|| anyhow!("No Workbench project registry was found on this Mac, so there is nothing to edit."))?;
    let wb = registry::load(&root);
    let registry_id = registry_id_of(&wb, &dir, &repos).ok_or_else(|| anyhow!("{} is not in the Workbench registry. Register it in the Workbench first.", folder_name(&dir)))?;
    // Archiving is refused while something of the project runs, so only then is it worth looking.
    let archiving = args.get("field").and_then(|f| f.as_str()) == Some("state") && args.get("value").and_then(|f| f.as_str()) == Some("archived");
    let running = archiving && !live::by_project(&live::scan(), &repos).remove(&dir).unwrap_or_default().is_empty();
    set_field_in(&root, &registry_id, running, args)
}

/// Plans the edit, shows it, and only writes once it is confirmed.
fn set_field_in(root: &Path, registry_id: &str, running: bool, args: &Value) -> Result<Value> {
    let field: String = arg(args, "field")?;
    let value: String = arg(args, "value")?;
    let plan = registry::plan(root, registry_id, &field, &value, running, chrono::Utc::now())?;
    if plan.unchanged() {
        return Ok(util::done(&plan.effect, None));
    }
    let preview = Preview { effect: plan.effect.clone(), command: plan.command.clone(), cwd: Some(util::tilde(root)), destructive: plan.destructive };
    if let Some(mut v) = util::guard(args, &preview) {
        v["before"] = json!(plan.before);
        v["after"] = json!(plan.after);
        v["files"] = json!(plan.edits.iter().map(|e| util::tilde(&e.path)).collect::<Vec<_>>());
        return Ok(v);
    }
    registry::apply(root, &plan)?;
    let mut message = format!("Saved {field}: {} to {}", plan.before, plan.after);
    let mut result = util::done(&message, None);
    if plan.rebuild {
        // The Workbench reads a generated list of the records; its own script rebuilds it.
        let script = root.join(registry::RECORDS_SCRIPT);
        match util::run("python3", &[&script.to_string_lossy(), "build"], Some(root), 30) {
            Ok(out) if out.ok => message.push_str(". Rebuilt the Workbench project list."),
            Ok(out) => {
                message.push_str(". The record is saved, but the Workbench project list could not be rebuilt.");
                result["stderr"] = json!(out.stderr);
            }
            Err(e) => {
                message.push_str(". The record is saved, but the Workbench project list could not be rebuilt.");
                result["stderr"] = json!(e.to_string());
            }
        }
        result["message"] = json!(message);
    }
    result["before"] = json!(plan.before);
    result["after"] = json!(plan.after);
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn workbench_copy() -> tempfile::TempDir {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        std::fs::create_dir_all(root.join("projects/roots/jobbing")).unwrap();
        std::fs::write(root.join(registry::REGISTRY_FILE), "{\n  \"schemaVersion\": 1,\n  \"revision\": 3,\n  \"projects\": [\n    {\n      \"id\": \"jobbing\",\n      \"name\": \"Jobbing\",\n      \"state\": \"active\",\n      \"repository\": \"klappe-pm/jobbing\"\n    }\n  ]\n}\n").unwrap();
        std::fs::write(root.join("projects/roots/jobbing/project.md"), "---\nname: jobbing\nstatus: active\ntier: normal\nsandbox: inherit\n---\n\n# jobbing\n").unwrap();
        dir
    }

    #[test]
    fn no_project_folder_is_a_state_not_an_empty_list() {
        // `list()` answers with this when `util::repo_roots()` is empty. The shape is checked here
        // without moving HOME, which every other test thread would see.
        let v = no_folder();
        assert_eq!(v["available"], false);
        assert_eq!(v["reason"], "No project folder is set");
        assert_eq!(v["fix"], "Add one in Settings");
        assert_eq!(v["projects"], json!([]));
        assert_eq!(v["counts"]["all"], 0);
        assert_eq!(v["notOnThisMac"], json!([]));
        assert!(v["registry"].is_object(), "the page reads registry.available");
    }

    /// A repository with five commits by "T" at noon UTC on one day, then 205 by "Tim" at noon UTC on
    /// the next, written in one go with fast-import. Returns the two local days.
    fn repo_with_two_days(repo: &Path) -> (String, String) {
        let ok = |args: &[&str], input: Option<&str>| {
            let mut cmd = std::process::Command::new("git");
            cmd.args(args).current_dir(repo).stdin(if input.is_some() { std::process::Stdio::piped() } else { std::process::Stdio::null() }).stdout(std::process::Stdio::null()).stderr(std::process::Stdio::piped());
            let mut child = cmd.spawn().unwrap();
            if let Some(text) = input {
                use std::io::Write;
                child.stdin.take().unwrap().write_all(text.as_bytes()).unwrap();
            }
            let out = child.wait_with_output().unwrap();
            assert!(out.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&out.stderr));
        };
        ok(&["init", "-q"], None);
        let a = chrono::DateTime::parse_from_rfc3339("2026-12-01T12:00:00+00:00").unwrap();
        let b = a + Duration::days(1);
        let mut stream = String::new();
        let mut commit = |name: &str, stamp: i64, n: usize| {
            let msg = format!("{name} {n}");
            stream.push_str(&format!("commit refs/heads/main\ncommitter {name} <{}@example.com> {stamp} +0000\ndata {}\n{msg}\n", name.to_lowercase(), msg.len()));
        };
        for n in 0..5 {
            commit("T", a.timestamp() + n as i64, n);
        }
        for n in 0..205 {
            commit("Tim", b.timestamp() + n as i64, n);
        }
        ok(&["fast-import", "--quiet"], Some(&stream));
        (git::local_day(&a.to_rfc3339()).unwrap(), git::local_day(&b.to_rfc3339()).unwrap())
    }

    #[test]
    fn commits_behind_a_count_are_picked_before_they_are_capped() {
        let dir = tempfile::tempdir().unwrap();
        let (day_a, day_b) = repo_with_two_days(dir.path());
        let names = |v: &Value| v["commits"].as_array().unwrap().iter().map(|c| c["author"].as_str().unwrap().to_string()).collect::<BTreeSet<_>>();

        // The five by "T" sit behind 205 newer ones: a cap in git would have lost them.
        let on_a = commits_in(dir.path(), Some(&day_a), None).unwrap();
        assert_eq!(on_a["commits"].as_array().unwrap().len(), 5, "{on_a}");
        assert_eq!(on_a["truncated"], false);
        assert_eq!(on_a["day"], day_a);
        let by_t = commits_in(dir.path(), None, Some("T")).unwrap();
        assert_eq!(by_t["commits"].as_array().unwrap().len(), 5, "whole name only, not Tim");
        assert_eq!(names(&by_t), BTreeSet::from(["T".to_string()]));
        assert_eq!(by_t["truncated"], false);

        // More than the cap: the newest are listed and the answer says so.
        let by_tim = commits_in(dir.path(), None, Some("Tim")).unwrap();
        assert_eq!(by_tim["commits"].as_array().unwrap().len(), COMMITS_CAP);
        assert_eq!(by_tim["truncated"], true);
        assert_eq!(by_tim["commits"][0]["subject"], "Tim 204");
        let on_b = commits_in(dir.path(), Some(&day_b), None).unwrap();
        assert_eq!((on_b["commits"].as_array().unwrap().len(), on_b["truncated"].as_bool()), (COMMITS_CAP, Some(true)));
        let all = commits_in(dir.path(), None, None).unwrap();
        assert_eq!((all["commits"].as_array().unwrap().len(), all["truncated"].as_bool()), (COMMITS_CAP, Some(true)));
        assert_eq!(names(&on_b), BTreeSet::from(["Tim".to_string()]));

        // A day is read loosely and answered in full; what is not a day is refused.
        let loose = commits_in(dir.path(), Some("2026-1-5"), None).unwrap();
        assert_eq!(loose["day"], "2026-01-05");
        assert_eq!(loose["commits"], json!([]));
        assert!(commits_in(dir.path(), Some("yesterday"), None).is_err());

        // Not a repository: a problem, not an empty day.
        let plain = tempfile::tempdir().unwrap();
        assert!(commits_in(plain.path(), Some(&day_a), None).is_err());
    }

    #[test]
    fn set_field_only_previews_until_it_is_confirmed_and_never_writes_in_a_dry_run() {
        let _env = crate::util::test_lock();
        let dir = workbench_copy();
        let file = dir.path().join(registry::REGISTRY_FILE);
        let before = std::fs::read_to_string(&file).unwrap();

        let v = set_field_in(dir.path(), "jobbing", false, &json!({ "field": "state", "value": "inactive" })).unwrap();
        assert_eq!(v["preview"]["destructive"], false);
        assert!(v["preview"]["command"].as_str().unwrap().contains("\"state\": \"active\" -> \"inactive\""));
        assert_eq!((v["before"].as_str(), v["after"].as_str()), (Some("active"), Some("inactive")));
        assert!(v["files"][0].as_str().unwrap().ends_with("projects/registry.json"));
        assert_eq!(std::fs::read_to_string(&file).unwrap(), before, "a preview writes nothing");

        // Archiving is the destructive one: the page asks before it confirms.
        let archive = set_field_in(dir.path(), "jobbing", false, &json!({ "field": "state", "value": "archived" })).unwrap();
        assert_eq!(archive["preview"]["destructive"], true);
        assert!(set_field_in(dir.path(), "jobbing", true, &json!({ "field": "state", "value": "archived" })).is_err(), "not while it runs");

        // Tests share the environment: this is only ever set, never cleared, so no test can write for real.
        std::env::set_var("BOLT_DRY_RUN", "1");
        let dry = set_field_in(dir.path(), "jobbing", false, &json!({ "field": "state", "value": "inactive", "confirm": true })).unwrap();
        assert_eq!(dry["dryRun"], true);
        assert_eq!(std::fs::read_to_string(&file).unwrap(), before, "a dry run writes nothing");

        // The same value again is not a change at all.
        let same = set_field_in(dir.path(), "jobbing", false, &json!({ "field": "state", "value": "active" })).unwrap();
        assert_eq!(same["done"], true);
        assert!(same.get("preview").is_none());

        assert!(set_field_in(dir.path(), "jobbing", false, &json!({ "field": "repository", "value": "x/y" })).is_err());
        assert!(set_field_in(dir.path(), "jobbing", false, &json!({ "field": "state" })).is_err());
    }

    #[test]
    fn run_only_accepts_a_script_the_project_has() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("package.json"), r#"{"scripts":{"dev":"vite"}}"#).unwrap();
        let v = run_script_in(dir.path(), "npm:dev", &json!({})).unwrap();
        assert!(v["preview"]["command"].as_str().unwrap().ends_with("&& npm run dev"));
        assert_eq!(v["preview"]["destructive"], false);
        for free_text in ["npm:build", "rm -rf ~", "npm run dev", ""] {
            assert!(run_script_in(dir.path(), free_text, &json!({ "confirm": true })).is_err(), "{free_text}");
        }
    }

    #[test]
    fn only_known_projects_and_paths_inside_them_are_accepted() {
        let repos = vec![PathBuf::from("/p/shop"), PathBuf::from("/p/blog")];
        assert_eq!(known("/p/shop", &repos).unwrap(), repos[0]);
        assert!(known("/p/shop/../../etc", &repos).is_err());
        assert!(known("/p", &repos).is_err());
        assert!(known("/p/shop/src", &repos).is_err());

        let dir = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        std::fs::create_dir(dir.path().join("docs")).unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(outside.path(), dir.path().join("link")).unwrap();
        assert!(inside(dir.path(), "docs").is_ok());
        for bad in ["../x", "/etc", "docs/../..", "", "missing", "link"] {
            assert!(inside(dir.path(), bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn only_local_pages_are_opened() {
        assert!(is_local_url("http://127.0.0.1:3330/"));
        assert!(is_local_url("http://localhost:4596/docs/x"));
        for bad in ["https://example.com", "http://127.0.0.1.evil.com:80/", "http://localhost:3000/?a=b", "file:///etc/passwd", "http://localhost/"] {
            assert!(!is_local_url(bad), "{bad}");
        }
    }

    #[test]
    fn a_registered_repository_opens_only_as_owner_and_name() {
        let v = open_repository("klappe-pm/jobbing", &json!({})).unwrap();
        assert_eq!(v["preview"]["command"], "open https://github.com/klappe-pm/jobbing");
        for bad in ["-", "klappe-pm", "a/b/c", "a/b?x=1", "../x", "a/b c", "evil.com@a/b"] {
            assert!(open_repository(bad, &json!({ "confirm": true })).is_err(), "{bad}");
        }
    }

    #[test]
    fn a_commit_page_opens_only_for_a_real_sha_on_github() {
        let gh = git::parse_remote("git@github.com:klappe-pm/jobbing.git").unwrap();
        assert_eq!(commit_url(&gh, "0A1B2C3D4E5F").unwrap(), "https://github.com/klappe-pm/jobbing/commit/0a1b2c3d4e5f");
        for bad in ["", "0a1b2c", "0a1b2c3d4e5f/../settings", "0a1b2c3d4e5f?x=1", "main", "0a1b2c3d4e5f0a1b2c3d4e5f0a1b2c3d4e5f0a1b2c3d4e5f"] {
            assert!(commit_url(&gh, bad).is_err(), "{bad}");
        }
        let other = git::parse_remote("https://gitlab.com/o/r.git").unwrap();
        assert!(commit_url(&other, "0a1b2c3d4e5f").is_err());
    }

    /// Runs git in `dir` as a fixed person, so a test needs no git identity on the machine.
    fn git_in(dir: &Path, args: &[&str]) -> String {
        let out = std::process::Command::new("git")
            .args(args)
            .current_dir(dir)
            .env("GIT_AUTHOR_NAME", "T")
            .env("GIT_AUTHOR_EMAIL", "t@example.com")
            .env("GIT_COMMITTER_NAME", "T")
            .env("GIT_COMMITTER_EMAIL", "t@example.com")
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .output()
            .unwrap();
        assert!(out.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&out.stderr));
        String::from_utf8_lossy(&out.stdout).to_string()
    }

    #[test]
    fn history_leaves_out_a_stash_and_keeps_a_detached_head() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path();
        git_in(p, &["init", "-q", "-b", "main"]);
        std::fs::write(p.join("a.txt"), "one\n").unwrap();
        git_in(p, &["add", "a.txt"]);
        git_in(p, &["commit", "-q", "-m", "one"]);
        // A stash with an untracked file: three internal commits, the first with three parents.
        std::fs::write(p.join("a.txt"), "two\n").unwrap();
        std::fs::write(p.join("new.txt"), "x\n").unwrap();
        git_in(p, &["stash", "push", "-q", "--include-untracked"]);
        git_in(p, &["checkout", "-q", "--detach"]);
        git_in(p, &["commit", "-q", "--allow-empty", "-m", "on a detached head"]);

        let subjects: Vec<String> = commits_in(p, None, None).unwrap()["commits"].as_array().unwrap().iter().map(|c| c["subject"].as_str().unwrap().to_string()).collect();
        assert_eq!(subjects, ["on a detached head", "one"]);

        // The same refs feed the chart: no stash commit, so no false merge.
        let mut a = vec!["log"];
        a.extend(EVERY_REF);
        a.push("--format=%cI %P");
        let text = git::git(p, &a, 15).unwrap();
        let by_day = git::commits_by_day(&text, Local::now().date_naive(), ACTIVITY_DAYS);
        assert_eq!(by_day.iter().map(|d| d.commits).sum::<u32>(), 2);
        assert_eq!(by_day.iter().map(|d| d.merges).sum::<u32>(), 0);
    }

    #[test]
    fn a_linked_worktree_points_its_remote_row_at_the_real_git_config() {
        let dir = tempfile::tempdir().unwrap();
        let main = dir.path().join("shop");
        std::fs::create_dir_all(&main).unwrap();
        git_in(&main, &["init", "-q", "-b", "main"]);
        git_in(&main, &["commit", "-q", "--allow-empty", "-m", "one"]);
        git_in(&main, &["remote", "add", "origin", "https://github.com/t/shop.git"]);
        let linked = dir.path().join("shop-review");
        git_in(&main, &["worktree", "add", "-q", "--detach", linked.to_str().unwrap()]);
        assert!(linked.join(".git").is_file(), "a linked worktree has a .git file");

        let remote = git::parse_remote("https://github.com/t/shop.git");
        let core = Core { path: linked.clone(), status: None, last: None, remote, unpushed: None, scripts: vec![], package_manager: None, worktree: true };
        let rows = connected(&linked, &core);
        let github = rows.iter().find(|r| r["service"] == "GitHub").unwrap();
        let source = github["source"].as_str().unwrap();
        let full = source.strip_prefix("~/").map(|rest| util::home().join(rest)).unwrap_or_else(|| PathBuf::from(source));
        assert!(full.is_file(), "{source} should be the main checkout's git config");
    }

    #[test]
    fn connected_rows_lead_to_the_record_screens_they_have() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path();
        std::fs::create_dir_all(p.join(".vercel")).unwrap();
        std::fs::create_dir_all(p.join("supabase/.temp")).unwrap();
        std::fs::create_dir_all(p.join(".github/workflows")).unwrap();
        std::fs::write(p.join(".vercel/project.json"), r#"{"projectId":"prj_1","projectName":"shop-site"}"#).unwrap();
        std::fs::write(p.join("supabase/config.toml"), "project_id = \"shop-local\"\n").unwrap();
        std::fs::write(p.join("supabase/.temp/project-ref"), "abcdefghijklmnopqrst\n").unwrap();
        std::fs::write(p.join("package.json"), r#"{"dependencies":{"@klappe/design-system":"^0.1.12"}}"#).unwrap();
        std::fs::write(p.join(".github/workflows/ci.yml"), "on: push\n").unwrap();
        let core = Core { path: p.to_path_buf(), status: None, last: None, remote: None, unpushed: None, scripts: vec![], package_manager: None, worktree: false };
        let rows = connected(p, &core);
        let to = |service: &str| rows.iter().find(|r| r["service"] == service).map(|r| r["to"].clone()).unwrap_or(Value::Null);
        assert_eq!(to("Vercel"), "/vercel/prj_1");
        assert_eq!(to("Supabase"), "/supabase/abcdefghijklmnopqrst");
        assert_eq!(to("Design system"), format!("/components/projects/{}", enc(&p.to_string_lossy())));
        assert!(to("GitHub Actions").is_null(), "no screen for workflows: the source opens the folder");
        let supabase = rows.iter().find(|r| r["service"] == "Supabase").unwrap();
        assert_eq!(supabase["value"], "shop-local");
        assert_eq!(supabase["detail"], "linked to abcdefghijklmnopqrst");

        // Without a ref or a project id the list screen is the nearest record, and a bad ref is not a ref.
        std::fs::write(p.join("supabase/.temp/project-ref"), "Not-A-Ref\n").unwrap();
        std::fs::write(p.join(".vercel/project.json"), r#"{"projectName":"shop-site"}"#).unwrap();
        let rows = connected(p, &core);
        let to = |service: &str| rows.iter().find(|r| r["service"] == service).map(|r| r["to"].clone()).unwrap_or(Value::Null);
        assert_eq!(to("Vercel"), "/vercel");
        assert_eq!(to("Supabase"), "/supabase");
    }

    #[test]
    fn reads_versions_and_supabase_ids() {
        assert_eq!(version_in("file:vendor/klappe-design-system-0.1.12.tgz").as_deref(), Some("0.1.12"));
        assert_eq!(version_in("^1.4.0-beta.2").as_deref(), Some("1.4.0-beta.2"));
        assert_eq!(version_in("workspace:*"), None);
        assert_eq!(supabase_project_id("# comment\nproject_id = \"jobbing-prod\"\n[api]\nport = 54321\n").as_deref(), Some("jobbing-prod"));
        assert_eq!(supabase_project_id("[api]\nport = 1\n"), None);
    }

    #[test]
    fn a_row_carries_what_the_header_and_the_table_need() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("package.json"), r#"{"scripts":{"dev":"vite","build":"vite build"}}"#).unwrap();
        std::fs::write(dir.path().join("pnpm-lock.yaml"), "").unwrap();
        let core = Core {
            path: dir.path().to_path_buf(),
            status: Some(git::parse_status("# branch.oid abc\n# branch.head main\n# branch.upstream origin/main\n# branch.ab +2 -0\n1 .M a\n")),
            last: None,
            remote: git::parse_remote("git@github.com:klappe-pm/jobbing.git"),
            unpushed: Some(2),
            scripts: scripts::discover(dir.path()),
            package_manager: Some("pnpm"),
            worktree: false,
        };
        let listeners = live::parse_listeners("p9\ncnode\nn127.0.0.1:3330\n");
        let v = row(&core, &listeners, None);
        assert_eq!(v["id"], dir.path().to_string_lossy().as_ref());
        assert_eq!(v["project"], v["id"]);
        assert_eq!(v["name"], folder_name(dir.path()));
        assert!(v["path"].is_string());
        assert_eq!((v["branch"].as_str(), v["dirty"].as_u64(), v["unpushed"].as_u64()), (Some("main"), Some(1), Some(2)));
        assert_eq!(v["github"], "klappe-pm/jobbing");
        assert_eq!(v["canRun"], 2);
        assert_eq!(v["devScript"]["id"], "pnpm:dev");
        assert_eq!(v["running"][0]["port"], 3330);
        assert_eq!(v["isRunning"], true);
        assert_eq!(v["inRegistry"], false);
        assert!(v["state"].is_null());
    }

    #[test]
    fn lists_agent_files_by_name_without_their_contents() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path();
        std::fs::create_dir_all(p.join(".claude/skills/release")).unwrap();
        std::fs::create_dir_all(p.join(".claude/rules")).unwrap();
        std::fs::write(p.join("CLAUDE.md"), "secret instructions").unwrap();
        std::fs::write(p.join(".claude/skills/release/SKILL.md"), "x").unwrap();
        std::fs::write(p.join(".claude/rules/style.md"), "x").unwrap();
        std::fs::write(p.join(".claude/settings.json"), r#"{"hooks":{"PreToolUse":[{"command":"echo TOKEN=abc"}]},"env":{"KEY":"sk-secret"}}"#).unwrap();
        std::fs::write(p.join(".mcp.json"), r#"{"mcpServers":{"supabase":{"env":{"SUPABASE_ACCESS_TOKEN":"sbp_secret"}}}}"#).unwrap();
        let files = agent_files(p, None);
        let pairs: Vec<(String, String)> = files.iter().map(|f| (f["kind"].as_str().unwrap().to_string(), f["name"].as_str().unwrap().to_string())).collect();
        for want in [("Instructions", "CLAUDE.md"), ("Settings", ".claude/settings.json"), ("Skill", "release"), ("Rule", "style"), ("Hook event", "PreToolUse"), ("MCP server", "supabase")] {
            assert!(pairs.contains(&(want.0.to_string(), want.1.to_string())), "{want:?} in {pairs:?}");
        }
        let text = serde_json::to_string(&files).unwrap();
        assert!(!text.contains("secret") && !text.contains("TOKEN"), "{text}");
    }
}
