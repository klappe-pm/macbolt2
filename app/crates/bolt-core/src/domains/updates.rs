//! updates: the component update flow. Carries a new version of a shared component to every project that
//! uses it, through the `component-updates` command line in the shared-components checkout
//! (`component-updates/src/cli.mjs`, JSON marked `component-updates/1`).
//!
//! The command line does the work; this domain finds it, runs it with MacBolt's own folders, and reads its run
//! logs. `plan` only reads. `prepare` writes only in a new worktree beside the project (`<project>.worktrees/
//! sc-update-<component>-<version>`, branch `sc-update/<component>-<version>`) and commits there; nothing is
//! pushed. `publish` pushes that branch and opens a pull request. Auto-merge is turned on only for a patch or
//! minor release whose checks passed and whose project has required status checks on its default branch; a
//! major waits for approval. Every run is given `--state <data dir>/component-updates`, `--roots` and `--depth`
//! from MacBolt's settings, so its logs land where this domain reads them.
//!
//! Where the command line is found, in order: the `sharedComponentsRoot` setting, `~/projects/shared-components`,
//! a `shared-components` checkout under the project folders, and last the unmerged worktree
//! `~/projects/shared-components.worktrees/sc-updates`. A folder counts only when it is a git checkout whose
//! `component-updates/package.json` names a `bin` file inside that folder. `via` says which was used.
//!
//! # Commands
//!
//! `updates.status {}` → `{ available, via, cli, checkout, reason, fix, node, gh: { installed, signedIn },
//!   auto: { installed, loaded, plist, script, interval }, publish, lastRun: { at, exitCode, file, summary,
//!   published } | null, stateDir }`.
//! `updates.plan {}` → `{ available, reason?, fix?, via, cli, checkout, readAt, source, summary, roots, depth,
//!   updates: [{ id, project, projectPath, component, from, to, kind, bump, breaking, reason, changedFiles,
//!   filesChanged, editedFiles, missingFiles, checks, checksTone, run, worktree, worktreeExists, url, pullId,
//!   suggested }], projects, problems: [{ project, problem }] }`. `checks` is the last run's word: "Not run",
//!   "Passed", "No checks ran", "Failed", "Refused", "Error", "Worktree exists", "Nothing to change".
//!   `suggested` is an ActionDef: Prepare (`updates.prepare`), Publish (`updates.publish`, once a prepared
//!   branch whose checks passed is on disk), See why (to the run, when a prepare that did not pass left its
//!   worktree, so Prepare would only answer that it exists) or Open the pull request (to `/pulls/<slug#n>`).
//! `updates.runs {}` → `{ stateDir, runs: [row] }`, newest first. A row: `{ id, file, command, project,
//!   projectPath, component, from, to, kind, breaking, state, stateLabel, tone, passed, startedAt, finishedAt,
//!   branch, worktree, worktreeExists, commit, problem, url, pullId, checksRun, checksPassed, checksLabel }`.
//!   `command` is prepare or publish; a publish row's `state` is published or publish-failed.
//! `updates.run {id}` → one row plus `checks: [{ script, command, exitCode, signal, timedOut, ms, passed, output }]`,
//!   `install`, `files`, `notes`, `manager`, `lockfile`, `decision`, `done`, `logFile`. `id` is the log's file name.
//! `updates.prepare {project, component?}` → guarded (asks first: it runs the project's scripts). `project` is a
//!   full path or a register name. Without `component` every update the project is behind on is prepared.
//! `updates.publish {project, component}` → guarded, destructive: it pushes and opens a pull request. The preview
//!   is the command line's own dry-run text; a project with no prepared, passing branch is refused before it.
//! `updates.auto {on}` → guarded, destructive: installs or removes the launchd agent
//!   `~/Library/LaunchAgents/dev.macbolt.component-updates.plist`, which runs `component-updates run` every
//!   30 minutes through a script MacBolt writes (`<data dir>/component-updates/auto-run.sh`). The script reads
//!   `componentUpdatesPublish` from settings.json at each run and passes `--publish --yes` only when it is true.

use crate::util::{self, Output, Preview};
use anyhow::{anyhow, Result};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};

const SCHEMA: &str = "component-updates/1";
const RUN_SCHEMA: &str = "component-updates/run/1";
pub const LABEL: &str = "dev.macbolt.component-updates";
/// Where the command line was built, before it is merged. Used only when no checkout has it.
const WORKTREE: &str = "projects/shared-components.worktrees/sc-updates";
const STATE: &str = "component-updates";
const SCRIPT: &str = "auto-run.sh";
const INTERVAL_SECS: u64 = 1800;
const PLAN_SECS: u64 = 120;
const CHECK_SECS: u64 = 600;
/// prepare runs the install and up to five checks, each stopped after CHECK_SECS.
const PREPARE_SECS: u64 = 3600;
const PUBLISH_SECS: u64 = 300;
const MERGE_FIX: &str = "Merge sc-updates/work in shared-components and pull the checkout. MacBolt looks for component-updates/src/cli.mjs there.";
const PUBLISH_KEY: &str = "componentUpdatesPublish";

pub fn dispatch(cmd: &str, args: &Value) -> Option<Result<Value>> {
    match cmd {
        "updates.status" => Some(status(args)),
        "updates.plan" => Some(plan(args)),
        "updates.runs" => Some(runs(args)),
        "updates.run" => Some(run_detail(args)),
        "updates.prepare" => Some(prepare(args)),
        "updates.publish" => Some(publish(args)),
        "updates.auto" => Some(auto(args)),
        _ => None,
    }
}

// ---------------------------------------------------------------------------------------------
// Finding the command line

/// The command line and the checkout it lives in.
#[derive(Debug, Clone)]
pub struct Cli {
    pub repo: PathBuf,
    pub cli: PathBuf,
    /// "setting", "checkout" or "worktree" (the unmerged fallback).
    pub via: &'static str,
}

fn clean(path: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for c in path.components() {
        match c {
            std::path::Component::ParentDir => {
                out.pop();
            }
            std::path::Component::CurDir => {}
            other => out.push(other.as_os_str()),
        }
    }
    out
}

/// The `bin` of `component-updates/package.json`, when it is a file inside that folder.
fn cli_of(repo: &Path) -> Option<PathBuf> {
    if !repo.join(".git").exists() {
        return None;
    }
    let folder = repo.join("component-updates");
    let pkg = util::read_json::<Value>(&folder.join("package.json")).ok()?;
    let bin = match pkg.get("bin")? {
        Value::String(s) => s.clone(),
        Value::Object(o) => o.get("component-updates").or_else(|| o.values().next())?.as_str()?.to_string(),
        _ => return None,
    };
    let path = clean(&folder.join(bin));
    (path.is_file() && path.starts_with(&folder)).then_some(path)
}

fn is_linked(path: &Path) -> bool {
    path.join(".git").is_file() || path.to_string_lossy().contains(".worktrees/")
}

/// The first place that has the command line. `repos` is only asked for when the usual places do not have it.
fn locate_in(setting: Option<&str>, home: &Path, repos: &dyn Fn() -> Vec<PathBuf>) -> std::result::Result<Cli, (String, String)> {
    if let Some(set) = setting.map(str::trim).filter(|s| !s.is_empty()) {
        let p = util::expand(set);
        if let Some(cli) = cli_of(&p) {
            return Ok(Cli { repo: p, cli, via: "setting" });
        }
    }
    let usual = home.join("projects/shared-components");
    if let Some(cli) = cli_of(&usual) {
        return Ok(Cli { repo: usual, cli, via: "checkout" });
    }
    for r in repos() {
        if !is_linked(&r) && r.file_name().is_some_and(|n| n == "shared-components") {
            if let Some(cli) = cli_of(&r) {
                return Ok(Cli { repo: r, cli, via: "checkout" });
            }
        }
    }
    let tree = home.join(WORKTREE);
    if let Some(cli) = cli_of(&tree) {
        return Ok(Cli { repo: tree, cli, via: "worktree" });
    }
    Err(("component-updates is not in the shared-components checkout yet".into(), MERGE_FIX.into()))
}

/// `locate` with the project folders already found, so a caller that has them does not scan again.
pub fn locate_with(repos: &[PathBuf]) -> std::result::Result<Cli, (String, String)> {
    let s = util::settings();
    locate_in(s.get("sharedComponentsRoot").and_then(|v| v.as_str()), &util::home(), &|| repos.to_vec())
}

pub fn locate() -> std::result::Result<Cli, (String, String)> {
    let s = util::settings();
    locate_in(s.get("sharedComponentsRoot").and_then(|v| v.as_str()), &util::home(), &util::find_repos)
}

fn via_note(c: &Cli) -> Option<String> {
    (c.via == "worktree").then(|| format!("The command line is read from the unmerged worktree {}. Merge sc-updates/work in shared-components; this path goes away after that.", util::tilde(&c.repo)))
}

fn state_dir() -> PathBuf {
    util::data_dir().join(STATE)
}

/// `--json --state <dir>` and the projects to look at: each project MacBolt found that holds a
/// shared-components.json, as its own `--roots` with `--depth 0`. MacBolt's own scan is used rather than the command
/// line's, because `util::find_repos` decides about Desktop, Documents and Downloads before opening them (a scan that
/// opens them makes macOS ask). The register's projects are read by the command line either way. A path with a comma
/// is left out: the command line splits `--roots` on commas.
fn common(state: &Path, repos: &[PathBuf]) -> Vec<String> {
    let mut out = vec!["--json".to_string(), "--state".into(), state.to_string_lossy().to_string()];
    let with_record: Vec<String> = repos.iter().filter(|r| r.join("shared-components.json").is_file()).map(|r| r.to_string_lossy().to_string()).filter(|r| !r.contains(',')).collect();
    if with_record.is_empty() {
        out.push("--no-scan".into());
    } else {
        for r in with_record {
            out.extend(["--roots".to_string(), r]);
        }
        out.extend(["--depth".to_string(), "0".into()]);
    }
    out
}

fn first_line(out: &Output) -> String {
    let text = if out.stderr.trim().is_empty() { out.stdout.trim() } else { out.stderr.trim() };
    // A wrong command line prints its message first and the usage after it; anything else ends with the reason.
    let line = if out.code == 2 { text.lines().next() } else { text.lines().rev().find(|l| !l.trim().is_empty()) };
    line.unwrap_or("it gave no message").trim().trim_start_matches("component-updates: ").to_string()
}

/// Runs the command line. Exit 1 still prints the reply (checks failed, refused): stdout is read first.
fn ask(c: &Cli, args: &[String], secs: u64) -> Result<(Value, Output)> {
    let cli = c.cli.to_string_lossy().to_string();
    let mut all: Vec<&str> = vec![&cli];
    all.extend(args.iter().map(String::as_str));
    let out = util::run("node", &all, Some(&c.repo), secs)?;
    match serde_json::from_str::<Value>(out.stdout.trim()) {
        Ok(v) if v.get("schema").and_then(|s| s.as_str()) == Some(SCHEMA) => Ok((v, out)),
        Ok(v) => Err(anyhow!("component-updates answered as {}, which this MacBolt does not read. Update MacBolt.", v.get("schema").and_then(|s| s.as_str()).unwrap_or("something unmarked"))),
        Err(_) => Err(anyhow!("component-updates {}: {}", args.first().map(String::as_str).unwrap_or(""), first_line(&out))),
    }
}

fn unavailable(reason: &str, fix: &str) -> Value {
    json!({ "available": false, "reason": reason, "fix": fix })
}

fn located() -> std::result::Result<Cli, Value> {
    let c = locate().map_err(|(r, f)| unavailable(&r, &f))?;
    if !util::has_tool("node") {
        return Err(unavailable("Node is not installed", "brew install node"));
    }
    Ok(c)
}

fn now_iso() -> String {
    chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, true)
}

fn s(v: &Value, key: &str) -> Option<String> {
    v.get(key).and_then(|x| x.as_str()).filter(|x| !x.is_empty()).map(String::from)
}

fn same_path(a: &str, b: &str) -> bool {
    if a == b {
        return true;
    }
    match (Path::new(a).canonicalize(), Path::new(b).canonicalize()) {
        (Ok(x), Ok(y)) => x == y,
        _ => false,
    }
}

// ---------------------------------------------------------------------------------------------
// Run logs

/// The folders a run log can be in: MacBolt's state folder, and each update worktree's `.component-updates/`
/// (where the command line writes when it is not given `--state`).
fn log_folders(state: &Path, repos: &[PathBuf]) -> Vec<PathBuf> {
    let mut out = vec![state.to_path_buf()];
    for r in repos {
        let Some(name) = r.file_name() else { continue };
        let trees = r.with_file_name(format!("{}.worktrees", name.to_string_lossy()));
        let Ok(entries) = std::fs::read_dir(&trees) else { continue };
        for e in entries.flatten() {
            if e.file_name().to_string_lossy().starts_with("sc-update-") {
                out.push(e.path().join(".component-updates"));
            }
        }
    }
    out
}

/// `https://github.com/o/r/pull/12` → `o/r#12`, the id the pull request screen takes.
fn pull_id(url: &str) -> Option<String> {
    let rest = url.strip_prefix("https://github.com/")?;
    let mut parts = rest.split('/');
    let (owner, repo, pull, n) = (parts.next()?, parts.next()?, parts.next()?, parts.next()?);
    (pull == "pull" && n.chars().all(|c| c.is_ascii_digit()) && !n.is_empty()).then(|| format!("{owner}/{repo}#{n}"))
}

fn state_words(state: &str, passed: bool, checks_run: usize) -> (&'static str, &'static str) {
    match state {
        "prepared" if checks_run == 0 => ("Prepared, no checks ran", "warn"),
        "prepared" if passed => ("Prepared, checks passed", "go"),
        "prepared" => ("Prepared", "go"),
        "checks-failed" => ("Checks failed", "stop"),
        "refused" => ("Refused", "stop"),
        "error" => ("Error", "stop"),
        "exists" => ("Worktree exists", "warn"),
        "nothing-to-change" => ("Nothing to change", "none"),
        "published" => ("Pull request opened", "go"),
        "publish-failed" => ("Publish failed", "stop"),
        _ => ("Unknown", "none"),
    }
}

/// One log as a row. Full detail (`checks` with their output) only when `full`.
fn row_of(name: &str, path: &Path, v: &Value, full: bool) -> Value {
    let command = s(v, "command").unwrap_or_default();
    let project = &v["project"];
    let checks = v["checks"].as_array().cloned().unwrap_or_default();
    let checks_run = checks.len();
    let checks_passed = checks.iter().filter(|c| c["passed"] == true).count();
    let url = s(v, "url");
    let problem = s(v, "problem");
    let state = if command == "publish" {
        if url.is_some() && problem.is_none() { "published".to_string() } else { "publish-failed".to_string() }
    } else {
        s(v, "state").unwrap_or_default()
    };
    let passed = v["passed"] == true;
    let (label, tone) = state_words(&state, passed, checks_run);
    let worktree = s(v, "worktree");
    let checks_label = if command == "publish" {
        String::new()
    } else if checks_run == 0 {
        if state == "prepared" { "No checks ran".into() } else { "None".into() }
    } else {
        format!("{checks_passed} of {checks_run} passed")
    };
    let mut row = json!({
        "id": name,
        "file": util::tilde(path),
        "command": command,
        "project": s(project, "name").or_else(|| project.as_str().map(String::from)),
        "projectPath": s(project, "path"),
        "component": s(v, "component"),
        "from": s(v, "from"),
        "to": s(v, "to"),
        "kind": s(v, "kind"),
        "breaking": v["breaking"] == true,
        "state": state,
        "stateLabel": label,
        "tone": tone,
        "passed": passed,
        "startedAt": s(v, "startedAt"),
        "finishedAt": s(v, "finishedAt"),
        "branch": s(v, "branch"),
        "worktree": worktree,
        "worktreeExists": worktree.as_deref().is_some_and(|w| Path::new(w).is_dir()),
        "commit": s(v, "commit"),
        "problem": problem,
        "url": url,
        "pullId": url.as_deref().and_then(pull_id),
        "checksRun": checks_run,
        "checksPassed": checks_passed,
        "checksLabel": checks_label,
    });
    if full {
        for key in ["checks", "install", "files", "notes", "manager", "lockfile", "decision", "done", "reason", "base", "source", "changes"] {
            row[key] = v.get(key).cloned().unwrap_or(Value::Null);
        }
        row["logFile"] = json!(util::tilde(path));
    }
    row
}

/// Every run log in the folders, newest first, each file once.
fn read_logs(folders: &[PathBuf], full_id: Option<&str>) -> Vec<Value> {
    let mut seen = std::collections::BTreeSet::new();
    let mut out = Vec::new();
    for folder in folders {
        let Ok(entries) = std::fs::read_dir(folder) else { continue };
        for e in entries.flatten() {
            let name = e.file_name().to_string_lossy().to_string();
            if !name.ends_with(".json") || name.starts_with("last-run") || full_id.is_some_and(|id| id != name) || !seen.insert(name.clone()) {
                continue;
            }
            let path = e.path();
            // The entry's own type: a link planted in the folder is not followed.
            if !e.file_type().is_ok_and(|t| t.is_file()) {
                continue;
            }
            let Ok(v) = util::read_json::<Value>(&path) else { continue };
            if v.get("schema").and_then(|x| x.as_str()) != Some(RUN_SCHEMA) {
                continue;
            }
            out.push(row_of(&name, &path, &v, full_id.is_some()));
        }
    }
    out.sort_by(|a, b| b["startedAt"].as_str().unwrap_or("").cmp(a["startedAt"].as_str().unwrap_or("")));
    out
}

/// Every run log MacBolt can see, newest first. Cheap: it reads files only. Dependencies uses it.
pub fn run_rows(repos: &[PathBuf]) -> Vec<Value> {
    read_logs(&log_folders(&state_dir(), repos), None)
}

fn runs(_args: &Value) -> Result<Value> {
    let state = state_dir();
    Ok(json!({ "stateDir": util::tilde(&state), "runs": read_logs(&log_folders(&state, &util::find_repos()), None) }))
}

fn run_detail(args: &Value) -> Result<Value> {
    let id: String = util::arg(args, "id")?;
    if id.contains('/') || id.contains('\\') || id.starts_with('.') || !id.ends_with(".json") {
        return Err(anyhow!("{id} is not the name of a run log"));
    }
    let state = state_dir();
    read_logs(&log_folders(&state, &util::find_repos()), Some(&id)).into_iter().next().ok_or_else(|| anyhow!("No run log is named {id}. It may have been cleaned up with its worktree."))
}

// ---------------------------------------------------------------------------------------------
// The plan

/// The newest prepare and publish logs for one update.
fn latest_for<'a>(runs: &'a [Value], path: &str, name: &str, component: &str, to: &str) -> (Option<&'a Value>, Option<&'a Value>) {
    let matches = |r: &&Value, command: &str| {
        r["command"] == command
            && r["state"] != "exists"
            && r["component"] == component
            && r["to"] == to
            && (r["projectPath"].as_str().is_some_and(|p| same_path(p, path)) || (r["projectPath"].is_null() && r["project"] == name))
    };
    // The newest publish that opened a pull request: a later publish that failed (gh answering that one is already
    // open) does not hide it.
    (runs.iter().find(|r| matches(r, "prepare")), runs.iter().find(|r| matches(r, "publish") && r["state"] == "published"))
}

/// The plan's updates, each with its last run and the next step.
fn update_rows(plan: &Value, runs: &[Value]) -> Vec<Value> {
    let projects = plan["projects"].as_array().cloned().unwrap_or_default();
    plan["updates"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|u| {
            let name = s(u, "project").unwrap_or_default();
            let component = s(u, "component").unwrap_or_default();
            let to = s(u, "to").unwrap_or_default();
            let path = projects.iter().find(|p| p["name"] == name.as_str()).and_then(|p| s(p, "path")).unwrap_or_else(|| name.clone());
            let (prepared, published) = latest_for(runs, &path, &name, &component, &to);
            let published_ok = published.filter(|p| p["state"] == "published");
            let url = published_ok.and_then(|p| s(p, "url"));
            let pull = url.as_deref().and_then(pull_id);
            let (checks, tone) = match prepared {
                None => ("Not run".to_string(), "none"),
                Some(r) => {
                    let state = r["state"].as_str().unwrap_or("");
                    match state {
                        "prepared" if r["worktreeExists"] != true => ("Passed, worktree removed".into(), "none"),
                        "prepared" if r["checksRun"] == 0 => ("No checks ran".into(), "warn"),
                        "prepared" => ("Passed".into(), "go"),
                        "checks-failed" => ("Failed".into(), "stop"),
                        "refused" => ("Refused".into(), "stop"),
                        "error" => ("Error".into(), "stop"),
                        "exists" => ("Worktree exists".into(), "warn"),
                        "nothing-to-change" => ("Nothing to change".into(), "none"),
                        other => (other.to_string(), "none"),
                    }
                }
            };
            let ready = prepared.is_some_and(|r| r["state"] == "prepared" && r["passed"] == true && r["worktreeExists"] == true);
            let subject = format!("{component} {to} in {name}");
            let suggested = if let Some(id) = &pull {
                json!({ "label": "Open the pull request", "kind": "nav", "to": format!("/pulls/{}", urlencode(id)), "subject": subject })
            } else if ready {
                json!({ "label": "Publish", "kind": "change", "cmd": "updates.publish", "args": { "project": path, "component": component }, "project": path, "tone": "primary", "subject": subject, "refresh": ["updates", "deps"] })
            } else if let Some(r) = prepared.filter(|r| r["worktreeExists"] == true) {
                // Its worktree is still there, so Prepare would only answer that it exists: show why it stopped.
                json!({ "label": "See why", "kind": "nav", "to": format!("/updates/runs/{}", urlencode(r["id"].as_str().unwrap_or(""))), "subject": subject })
            } else {
                json!({ "label": "Prepare", "kind": "change", "cmd": "updates.prepare", "args": { "project": path, "component": component }, "project": path, "tone": "primary", "subject": subject, "refresh": ["updates", "deps"] })
            };
            let changed = u["changedFiles"].as_array().cloned().unwrap_or_default();
            json!({
                "id": format!("{name}/{component}/{to}"),
                "project": name,
                "projectPath": path,
                "component": component,
                "from": s(u, "from"),
                "to": to,
                "kind": s(u, "kind"),
                "bump": s(u, "bump"),
                "breaking": u["breaking"] == true,
                "reason": s(u, "reason"),
                "changedFiles": changed,
                "filesChanged": changed.len(),
                "editedFiles": u["editedFiles"].clone(),
                "missingFiles": u["missingFiles"].clone(),
                "checks": checks,
                "checksTone": tone,
                "run": prepared.map(|r| r["id"].clone()),
                "worktree": prepared.and_then(|r| s(r, "worktree")),
                "worktreeExists": prepared.is_some_and(|r| r["worktreeExists"] == true),
                "url": url,
                "pullId": pull,
                "suggested": suggested,
            })
        })
        .collect()
}

fn urlencode(text: &str) -> String {
    let mut out = String::new();
    for b in text.bytes() {
        if b.is_ascii_alphanumeric() || b"-_.~".contains(&b) {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

fn plan(_args: &Value) -> Result<Value> {
    let c = match located() {
        Ok(c) => c,
        Err(v) => return Ok(v),
    };
    let state = state_dir();
    let repos = util::find_repos();
    let mut a = vec!["plan".to_string()];
    a.extend(common(&state, &repos));
    let (reply, _) = match ask(&c, &a, PLAN_SECS) {
        Ok(r) => r,
        Err(e) => return Ok(json!({ "available": false, "reason": format!("{e:#}"), "fix": "Run the command again in Terminal to see the whole message.", "via": c.via, "cli": util::tilde(&c.cli) })),
    };
    let runs = read_logs(&log_folders(&state, &repos), None);
    let problems: Vec<Value> = reply["projects"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|p| s(p, "problem").map(|problem| json!({ "project": p["name"], "path": p["path"], "problem": problem })))
        .collect();
    Ok(json!({
        "available": true,
        "via": c.via,
        "viaNote": via_note(&c),
        "cli": util::tilde(&c.cli),
        "checkout": util::tilde(&c.repo),
        "readAt": now_iso(),
        "source": reply["source"],
        "roots": reply["roots"],
        "depth": reply["depth"],
        "summary": reply["summary"],
        "updates": update_rows(&reply, &runs),
        "projects": reply["projects"],
        "problems": problems,
    }))
}

// ---------------------------------------------------------------------------------------------
// prepare and publish

fn project_arg(args: &Value) -> Result<String> {
    let p: String = util::arg(args, "project")?;
    let p = p.trim().to_string();
    if p.is_empty() || p.len() > 400 || p.chars().any(char::is_control) || p.starts_with('-') {
        return Err(anyhow!("Name a project: its folder or its name in the register."));
    }
    let path_like = p.starts_with('/') || p.starts_with('~');
    if path_like && !util::is_known_project(&util::expand(&p)) {
        return Err(anyhow!("{p} is not one of your projects."));
    }
    // A name is a register name or a folder name; anything with a slash is a full path or nothing.
    if !path_like && (p.contains('/') || p.contains("..")) {
        return Err(anyhow!("Give the project's full path or its name, not {p}."));
    }
    Ok(p)
}

fn component_arg(args: &Value) -> Result<Option<String>> {
    match util::arg_opt::<String>(args, "component").map(|c| c.trim().to_string()).filter(|c| !c.is_empty()) {
        None => Ok(None),
        Some(c) if c.len() <= 100 && !c.starts_with('-') && c.chars().all(|ch| ch.is_ascii_alphanumeric() || "-_.".contains(ch)) => Ok(Some(c)),
        Some(c) => Err(anyhow!("{c} is not a component name.")),
    }
}

fn shown(project: &str) -> String {
    Path::new(project).file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_else(|| project.to_string())
}

fn command_line(c: &Cli, args: &[String]) -> String {
    let cli = c.cli.to_string_lossy().to_string();
    let mut all: Vec<&str> = vec![&cli];
    all.extend(args.iter().map(String::as_str));
    util::shell_line("node", &all)
}

fn prepare(args: &Value) -> Result<Value> {
    let project = project_arg(args)?;
    let component = component_arg(args)?;
    let c = match located() {
        Ok(c) => c,
        Err(v) => return Ok(v),
    };
    let mut a = vec!["prepare".to_string(), project.clone()];
    if let Some(comp) = &component {
        a.extend(["--component".to_string(), comp.clone()]);
    }
    a.extend(["--timeout".to_string(), CHECK_SECS.to_string()]);
    a.extend(common(&state_dir(), &util::find_repos()));
    let what = component.as_ref().map(|c| format!("the newer {c}")).unwrap_or_else(|| "every shared component it is behind on".to_string());
    let name = shown(&project);
    let preview = Preview {
        effect: format!(
            "Makes a new worktree beside {name} on an sc-update/ branch from origin's default branch, copies {what} into it, records the new version, runs the project's install and checks (each stopped after {} minutes) and commits there. Nothing is pushed, and {name}'s own checkout is not touched.{}",
            CHECK_SECS / 60,
            via_note(&c).map(|n| format!(" {n}")).unwrap_or_default()
        ),
        command: command_line(&c, &a),
        cwd: Some(util::tilde(&c.repo)),
        // It runs the project's own scripts and can take minutes: the person says yes first.
        destructive: true,
    };
    if let Some(v) = util::guard(args, &preview) {
        return Ok(v);
    }
    let (reply, out) = ask(&c, &a, PREPARE_SECS)?;
    let results: Vec<Value> = reply["results"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|r| json!({ "component": r["component"], "from": r["from"], "to": r["to"], "state": r["state"], "passed": r["passed"], "worktree": r["worktree"], "branch": r["branch"], "problem": r["problem"], "logFile": r["logFile"] }))
        .collect();
    let lines: Vec<String> = results
        .iter()
        .map(|r| {
            let label = format!("{} {}", r["component"].as_str().unwrap_or(""), r["to"].as_str().unwrap_or(""));
            match r["state"].as_str().unwrap_or("") {
                "prepared" => format!("{label}: prepared, checks passed"),
                "checks-failed" => format!("{label}: checks failed"),
                "exists" => format!("{label}: already prepared; publish it or clean it up"),
                "nothing-to-change" => format!("{label}: nothing to change"),
                other => format!("{label}: {other}{}", r["problem"].as_str().map(|p| format!(" ({p})")).unwrap_or_default()),
            }
        })
        .collect();
    let message = match (s(&reply, "problem"), lines.is_empty()) {
        (Some(p), _) => format!("{name}: {p}"),
        (None, true) => format!("{name} has nothing to update"),
        (None, false) => format!("{name}: {}", lines.join("; ")),
    };
    Ok(json!({ "done": true, "ok": out.ok, "message": message, "results": results, "stderr": (!out.stderr.trim().is_empty()).then(|| out.stderr.clone()) }))
}

fn gh_state() -> (bool, bool) {
    if !util::has_tool("gh") {
        return (false, false);
    }
    (true, util::run("gh", &["auth", "status"], None, 15).map(|o| o.ok).unwrap_or(false))
}

fn publish(args: &Value) -> Result<Value> {
    let project = project_arg(args)?;
    let component = component_arg(args)?.ok_or_else(|| anyhow!("Name the component to publish."))?;
    let c = match located() {
        Ok(c) => c,
        Err(v) => return Ok(v),
    };
    let name = shown(&project);
    let state = state_dir();
    let mut base = vec!["publish".to_string(), project.clone(), "--component".into(), component.clone()];
    base.extend(common(&state, &util::find_repos()));
    // The preview is the command line's own dry run, in its own words. It changes nothing (it may read
    // branch protection with gh api). A project with nothing prepared is refused here, before any question.
    let dry: Vec<String> = base.iter().filter(|x| x.as_str() != "--json").cloned().collect();
    let cli = c.cli.to_string_lossy().to_string();
    let mut all: Vec<&str> = vec![&cli];
    all.extend(dry.iter().map(String::as_str));
    let out = util::run("node", &all, Some(&c.repo), PUBLISH_SECS)?;
    if !out.ok {
        return Ok(json!({ "ok": false, "message": format!("Nothing to publish for {component} in {name}: {}", first_line(&out)), "fix": "Prepare it first; only a prepared branch whose checks passed is published." }));
    }
    let text = out.stdout.trim().lines().filter(|l| !l.trim_start().starts_with("dry run:")).collect::<Vec<_>>().join("\n");
    let mut yes = base.clone();
    yes.push("--yes".into());
    let preview = Preview {
        effect: format!(
            "Pushes the prepared sc-update/ branch of {component} in {name} to GitHub and opens a pull request. Auto-merge is turned on only for a patch or minor release whose checks passed (a project with no check scripts counts as passed), on a default branch with required checks; a major waits for your approval. What the command line says it will do:{}",
            via_note(&c).map(|n| format!(" ({n})")).unwrap_or_default()
        ),
        command: format!("{}\n\n{text}", command_line(&c, &yes)),
        cwd: Some(util::tilde(&c.repo)),
        destructive: true, // it publishes
    };
    if let Some(v) = util::guard(args, &preview) {
        return Ok(v);
    }
    let (gh, signed_in) = gh_state();
    if !gh {
        return Ok(json!({ "ok": false, "message": "gh is not installed, so no pull request can be opened. Nothing was sent", "fix": "brew install gh" }));
    }
    if !signed_in {
        return Ok(json!({ "ok": false, "message": "gh is not signed in to GitHub, so no pull request can be opened. Nothing was sent", "fix": "gh auth login" }));
    }
    let (reply, out) = ask(&c, &yes, PUBLISH_SECS)?;
    let url = s(&reply, "url");
    let problem = s(&reply, "problem");
    let decision = s(&reply["decision"], "reason").unwrap_or_default();
    let auto = reply["decision"]["autoMerge"] == true;
    let message = match (&url, &problem) {
        (_, Some(p)) => format!("Publishing {component} in {name} did not finish: {p}"),
        (Some(u), None) => format!("Opened {u}. {}", if auto { format!("Auto-merge is on: it {decision}.") } else { format!("It stays open: {decision}.") }),
        (None, None) => format!("Published {component} in {name}, but no pull request address came back."),
    };
    Ok(json!({ "done": true, "ok": out.ok && problem.is_none(), "message": message, "url": url, "pullId": url.as_deref().and_then(pull_id), "autoMerge": auto, "decision": reply["decision"], "logFile": reply["logFile"] }))
}

// ---------------------------------------------------------------------------------------------
// Automatic runs (launchd)

fn agents_dir() -> PathBuf {
    util::home().join("Library/LaunchAgents")
}

fn plist_path(agents: &Path) -> PathBuf {
    agents.join(format!("{LABEL}.plist"))
}

fn xml(text: &str) -> String {
    text.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;")
}

fn plist_text(script: &Path, log: &Path) -> String {
    format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>Label</key>
	<string>{LABEL}</string>
	<key>ProgramArguments</key>
	<array>
		<string>/bin/sh</string>
		<string>{script}</string>
	</array>
	<key>StartInterval</key>
	<integer>{INTERVAL_SECS}</integer>
	<key>ProcessType</key>
	<string>Background</string>
	<key>LowPriorityIO</key>
	<true/>
	<key>StandardOutPath</key>
	<string>{log}</string>
	<key>StandardErrorPath</key>
	<string>{log}</string>
</dict>
</plist>
"#,
        script = xml(&script.to_string_lossy()),
        log = xml(&log.to_string_lossy()),
    )
}

/// The script the agent runs. It reads the publish setting at every run, so turning publishing on or off
/// needs no reinstall. Its reply goes to `last-run.json`, its exit code and time to `last-run.status`.
fn script_text(c: &Cli, node: &Path, data: &Path, common_args: &[String]) -> String {
    let q = |p: &Path| util::shell_quote(&p.to_string_lossy());
    let state = data.join(STATE);
    let read = format!("try{{const s=JSON.parse(require('fs').readFileSync(process.argv[1],'utf8'));process.stdout.write(s.{PUBLISH_KEY}===true?'yes':'no')}}catch(e){{process.stdout.write('no')}}");
    let args: Vec<String> = common_args.iter().map(|a| util::shell_quote(a)).collect();
    format!(
        "#!/bin/sh\n\
# Written by MacBolt (Component updates, automatic runs). Turn automatic runs off in MacBolt to remove it.\n\
export PATH={path}\n\
STATE={state}\n\
mkdir -p \"$STATE\"\n\
PUBLISH=$({node} -e {read} {settings})\n\
set -- run {args} --timeout {CHECK_SECS}\n\
if [ \"$PUBLISH\" = yes ]; then set -- \"$@\" --publish --yes; fi\n\
cd {repo} || exit 1\n\
# The source is read at origin/main: fetch it so a new release is seen. A failed fetch plans with the last one.\n\
git fetch --quiet origin 2> \"$STATE/fetch.err\" || true\n\
{node} {cli} \"$@\" > \"$STATE/last-run.json.tmp\" 2> \"$STATE/last-run.err\"\n\
code=$?\n\
mv -f \"$STATE/last-run.json.tmp\" \"$STATE/last-run.json\"\n\
echo \"$code $(date -u +%Y-%m-%dT%H:%M:%SZ)\" > \"$STATE/last-run.status\"\n\
exit $code\n",
        path = util::shell_quote(&util::search_path()),
        state = q(&state),
        node = q(node),
        read = util::shell_quote(&read),
        settings = q(&data.join("settings.json")),
        args = args.join(" "),
        repo = q(&c.repo),
        cli = q(&c.cli),
    )
}

fn uid() -> String {
    util::run("/usr/bin/id", &["-u"], None, 5).map(|o| o.stdout.trim().to_string()).ok().filter(|s| !s.is_empty()).unwrap_or_else(|| "501".into())
}

type Launch<'a> = &'a dyn Fn(&[&str]) -> Result<Output>;

fn launchctl(args: &[&str]) -> Result<Output> {
    util::run("/bin/launchctl", args, None, 30)
}

fn auto(args: &Value) -> Result<Value> {
    let on: bool = util::arg(args, "on")?;
    let cli = if on {
        match located() {
            Ok(c) => Some(c),
            Err(v) => return Ok(v),
        }
    } else {
        None
    };
    let node = util::which("node");
    auto_in(args, on, &agents_dir(), &util::data_dir(), cli.as_ref(), node.as_deref(), &uid(), &launchctl)
}

#[allow(clippy::too_many_arguments)]
fn auto_in(args: &Value, on: bool, agents: &Path, data: &Path, cli: Option<&Cli>, node: Option<&Path>, uid: &str, launch: Launch) -> Result<Value> {
    let plist = plist_path(agents);
    let state = data.join(STATE);
    let script = state.join(SCRIPT);
    let target = format!("gui/{uid}");
    let service = format!("{target}/{LABEL}");
    if !on {
        if !plist.exists() && !script.exists() {
            return Ok(util::done("Automatic runs are already off", None));
        }
        let preview = Preview {
            effect: "Stops the automatic component update runs and removes their background job. Worktrees and branches already prepared stay as they are.".into(),
            command: [util::shell_line("launchctl", &["bootout", &service]), util::shell_line("rm", &["-f", &plist.to_string_lossy(), &script.to_string_lossy()])].join("\n"),
            cwd: None,
            destructive: true,
        };
        if let Some(v) = util::guard(args, &preview) {
            return Ok(v);
        }
        // Not loaded is fine: the file is what keeps it coming back.
        let _ = launch(&["bootout", &service]);
        for f in [&plist, &script] {
            if f.exists() {
                std::fs::remove_file(f).map_err(|e| anyhow!("could not remove {}: {e}", util::tilde(f)))?;
            }
        }
        return Ok(util::done("Automatic runs are off", None));
    }
    let c = cli.ok_or_else(|| anyhow!("{MERGE_FIX}"))?;
    let node = node.ok_or_else(|| anyhow!("Node is not installed. brew install node"))?;
    let publishing = util::read_json::<Value>(&data.join("settings.json")).ok().and_then(|v| v.get(PUBLISH_KEY).and_then(|b| b.as_bool())).unwrap_or(false);
    let mut common_args = common(&state, &util::find_repos());
    common_args.retain(|a| a != "--json");
    common_args.insert(0, "--json".into());
    let script_body = script_text(c, node, data, &common_args);
    let plist_body = plist_text(&script, &state.join("agent.log"));
    let preview = Preview {
        effect: format!(
            "Installs a background job that every 30 minutes fetches shared-components and each project's origin, prepares new component updates in worktrees beside the projects and runs their checks. It publishes only while Publish automatically is on (it is {} now), and then auto-merges only a passing patch or minor on a branch with required checks; majors wait for you.{}",
            if publishing { "on" } else { "off" },
            via_note(c).map(|n| format!(" {n} Turn automatic runs off and on again after the merge.")).unwrap_or_default()
        ),
        command: [
            format!("write {}", util::tilde(&plist)),
            format!("write {} (runs: {})", util::tilde(&script), command_line(c, &[vec!["run".to_string()], common_args.clone()].concat())),
            util::shell_line("launchctl", &["bootstrap", &target, &plist.to_string_lossy()]),
        ]
        .join("\n"),
        cwd: None,
        destructive: true,
    };
    if let Some(v) = util::guard(args, &preview) {
        return Ok(v);
    }
    std::fs::create_dir_all(&state)?;
    util::write_private(&script, script_body.as_bytes())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o700))?;
    }
    util::write_private(&plist, plist_body.as_bytes())?;
    // A job loaded before keeps its old settings until it is taken out.
    let _ = launch(&["bootout", &service]);
    let out = launch(&["bootstrap", &target, &plist.to_string_lossy()])?;
    if !out.ok {
        return Ok(util::ran("Automatic runs are on", &out));
    }
    Ok(util::done("Automatic runs are on: every 30 minutes", Some(&out)))
}

// ---------------------------------------------------------------------------------------------
// Status

fn last_run(state: &Path) -> Value {
    let Ok(status) = std::fs::read_to_string(state.join("last-run.status")) else { return Value::Null };
    let mut parts = status.split_whitespace();
    let code = parts.next().and_then(|c| c.parse::<i64>().ok());
    let at = parts.next().map(String::from);
    let reply = util::read_json::<Value>(&state.join("last-run.json")).ok();
    let err = std::fs::read_to_string(state.join("last-run.err")).ok().and_then(|t| t.lines().rev().find(|l| !l.trim().is_empty()).map(|l| l.trim().to_string()));
    json!({
        "at": at,
        "exitCode": code,
        "ok": code == Some(0),
        "file": util::tilde(&state.join("last-run.json")),
        "summary": reply.as_ref().map(|r| r["summary"].clone()),
        "published": reply.as_ref().map(|r| r["published"] == true).unwrap_or(false),
        "problem": if code == Some(0) { None } else { err },
    })
}

fn status_in(agents: &Path, data: &Path, loc: std::result::Result<Cli, (String, String)>, node: bool, gh: (bool, bool), loaded: Option<bool>) -> Value {
    let plist = plist_path(agents);
    let state = data.join(STATE);
    let publishing = util::read_json::<Value>(&data.join("settings.json")).ok().and_then(|v| v.get(PUBLISH_KEY).and_then(|b| b.as_bool())).unwrap_or(false);
    let (available, via, cli, checkout, reason, fix, note) = match &loc {
        Ok(c) => (true, Some(c.via), Some(util::tilde(&c.cli)), Some(util::tilde(&c.repo)), None, None, via_note(c)),
        Err((r, f)) => (false, None, None, None, Some(r.clone()), Some(f.clone()), None),
    };
    json!({
        "available": available,
        "via": via,
        "viaNote": note,
        "cli": cli,
        "checkout": checkout,
        "reason": reason,
        "fix": fix,
        "node": node,
        "gh": { "installed": gh.0, "signedIn": gh.1 },
        "auto": {
            "installed": plist.exists(),
            "loaded": loaded,
            "plist": util::tilde(&plist),
            "script": util::tilde(&state.join(SCRIPT)),
            "intervalMinutes": INTERVAL_SECS / 60,
        },
        "publish": publishing,
        "lastRun": last_run(&state),
        "stateDir": util::tilde(&state),
    })
}

fn status(_args: &Value) -> Result<Value> {
    let agents = agents_dir();
    let loaded = plist_path(&agents).exists().then(|| launchctl(&["print", &format!("gui/{}/{LABEL}", uid())]).map(|o| o.ok).unwrap_or(false));
    Ok(status_in(&agents, &util::data_dir(), locate(), util::has_tool("node"), gh_state(), loaded))
}

// ---------------------------------------------------------------------------------------------
// Tests

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;

    /// A shared-components checkout whose component-updates command line is a fixture: it records its
    /// arguments and answers with canned JSON.
    fn fixture(root: &Path) -> PathBuf {
        let repo = root.join("shared-components");
        let folder = repo.join("component-updates/src");
        std::fs::create_dir_all(&folder).unwrap();
        std::fs::create_dir_all(repo.join(".git")).unwrap();
        std::fs::write(repo.join("component-updates/package.json"), r#"{"name":"x","bin":{"component-updates":"./src/cli.mjs"}}"#).unwrap();
        let cli = r#"
import { appendFileSync } from 'node:fs'
const argv = process.argv.slice(2)
if (process.env.CU_ARGS) appendFileSync(process.env.CU_ARGS, JSON.stringify(argv) + '\n')
const cmd = argv[0]
const json = argv.includes('--json')
const out = (v) => process.stdout.write(JSON.stringify({ schema: 'component-updates/1', command: cmd, ...v }))
if (cmd === 'plan') out({ source: { name: 'shared', commit: 'abc' }, roots: [], depth: 3,
  summary: { projects: 1, patch: 1, major: 1 },
  updates: [
    { project: 'shop', component: 'safe-files', from: '0.2.0', to: '0.2.1', kind: 'patch', bump: 'patch', breaking: false, reason: 'a patch release', changedFiles: ['a.mjs'], editedFiles: [], missingFiles: [] },
    { project: 'shop', component: 'kit', from: '1.0.0', to: '2.0.0', kind: 'major', bump: 'major', breaking: true, reason: 'a major release', changedFiles: ['k.mjs', 'l.mjs'], editedFiles: [], missingFiles: [] },
  ],
  projects: [{ name: 'shop', path: process.env.CU_SHOP ?? '/p/shop', components: [] }, { name: 'gone', path: '/p/gone', problem: 'no folder', components: [] }] })
else if (cmd === 'publish' && !argv.includes('--yes')) {
  if (argv[1].endsWith('empty')) { process.stderr.write('component-updates: empty has no prepared update of kit; run prepare first\n'); process.exit(1) }
  if (json) out({ dryRun: true }); else process.stdout.write('shop: would publish kit\n  would run:\n    git push\n  dry run: nothing was pushed or opened. Pass --yes to publish\n')
} else if (cmd === 'prepare') { out({ project: argv[1], problem: null, results: [{ component: 'safe-files', to: '0.2.1', state: 'checks-failed', passed: false }] }); process.exit(1) }
else { process.stdout.write('not json'); process.exit(2) }
"#;
        std::fs::write(folder.join("cli.mjs"), cli).unwrap();
        repo
    }

    #[test]
    fn finds_the_command_line_in_order_and_says_where() {
        let tmp = tempfile::tempdir().unwrap();
        let home = tmp.path().join("home");
        std::fs::create_dir_all(&home).unwrap();
        // Nowhere: the fix names the merge.
        let none = locate_in(None, &home, &Vec::new).unwrap_err();
        assert!(none.1.contains("sc-updates/work"));
        // A checkout with only the folder's notes does not count.
        let notes = home.join("projects/shared-components");
        std::fs::create_dir_all(notes.join("component-updates")).unwrap();
        std::fs::create_dir_all(notes.join(".git")).unwrap();
        std::fs::write(notes.join("component-updates/PLAN.md"), "plan").unwrap();
        assert!(locate_in(None, &home, &Vec::new).is_err());
        // The unmerged worktree is the last resort, and says so.
        let tree = fixture(&home.join("projects/shared-components.worktrees")).parent().unwrap().join("sc-updates");
        std::fs::rename(home.join("projects/shared-components.worktrees/shared-components"), &tree).unwrap();
        let c = locate_in(None, &home, &Vec::new).unwrap();
        assert_eq!(c.via, "worktree");
        assert!(via_note(&c).unwrap().contains("unmerged worktree"));
        // The setting wins.
        let set = fixture(&tmp.path().join("elsewhere"));
        let c = locate_in(Some(&set.to_string_lossy()), &home, &Vec::new).unwrap();
        assert_eq!((c.via, c.repo.clone()), ("setting", set.clone()));
        // A bin that leads out of the folder is refused.
        std::fs::write(set.join("component-updates/package.json"), r#"{"bin":"../../x.mjs"}"#).unwrap();
        assert_eq!(locate_in(Some(&set.to_string_lossy()), &home, &Vec::new).unwrap().via, "worktree");
    }

    #[test]
    fn plan_rows_carry_the_last_run_and_the_next_step() {
        let plan = json!({
            "updates": [
                { "project": "shop", "component": "safe-files", "from": "0.2.0", "to": "0.2.1", "kind": "patch", "changedFiles": ["a"] },
                { "project": "shop", "component": "kit", "from": "1.0.0", "to": "2.0.0", "kind": "major", "breaking": true, "changedFiles": [] },
                { "project": "shop", "component": "box", "from": "1.0.0", "to": "1.1.0", "kind": "minor", "changedFiles": [] },
                { "project": "shop", "component": "dry", "from": "1.0.0", "to": "1.0.1", "kind": "patch", "changedFiles": [] },
            ],
            "projects": [{ "name": "shop", "path": "/p/shop" }],
        });
        let runs = vec![
            json!({ "id": "1.json", "command": "prepare", "project": "shop", "projectPath": "/p/shop", "component": "safe-files", "to": "0.2.1", "state": "prepared", "passed": true, "checksRun": 3, "worktreeExists": true, "worktree": "/p/shop.worktrees/sc-update-safe-files-0.2.1" }),
            json!({ "id": "2.json", "command": "prepare", "project": "shop", "projectPath": "/p/shop", "component": "kit", "to": "2.0.0", "state": "checks-failed", "passed": false, "checksRun": 2, "worktreeExists": true }),
            json!({ "id": "3.json", "command": "publish", "project": "shop", "projectPath": "/p/shop", "component": "box", "to": "1.1.0", "state": "published", "url": "https://github.com/o/shop/pull/7" }),
            json!({ "id": "4.json", "command": "prepare", "project": "shop", "projectPath": "/p/shop", "component": "dry", "to": "1.0.1", "state": "prepared", "passed": true, "checksRun": 0, "worktreeExists": true }),
            // A later prepare that found the worktree there says nothing new: the prepared one still counts.
            json!({ "id": "0.json", "command": "prepare", "project": "shop", "projectPath": "/p/shop", "component": "safe-files", "to": "0.2.1", "state": "exists", "worktreeExists": true }),
        ];
        let rows = update_rows(&plan, &runs);
        let by = |c: &str| rows.iter().find(|r| r["component"] == c).unwrap().clone();
        assert_eq!(by("safe-files")["suggested"]["cmd"], "updates.publish");
        assert_eq!(by("safe-files")["suggested"]["args"]["project"], "/p/shop");
        assert_eq!(by("safe-files")["checks"], "Passed");
        // Failed with its worktree still there: Prepare would answer "exists", so the step is to see why.
        assert_eq!(by("kit")["suggested"]["to"], "/updates/runs/2.json");
        assert_eq!(by("kit")["checks"], "Failed");
        assert_eq!(by("box")["suggested"]["to"], "/pulls/o%2Fshop%237");
        assert_eq!(by("box")["checks"], "Not run");
        // A prepared branch that was cleaned up: its checks passed once, and Prepare is the step again.
        let gone = update_rows(&plan, &[json!({ "id": "5.json", "command": "prepare", "projectPath": "/p/shop", "component": "safe-files", "to": "0.2.1", "state": "prepared", "passed": true, "checksRun": 3, "worktreeExists": false })]);
        assert_eq!(gone[0]["checks"], "Passed, worktree removed");
        assert_eq!(gone[0]["suggested"]["cmd"], "updates.prepare");
        // A later publish that failed (the pull request was already open) does not hide the one that opened it.
        let mut again = runs.clone();
        again.insert(0, json!({ "id": "6.json", "command": "publish", "project": "shop", "projectPath": "/p/shop", "component": "box", "to": "1.1.0", "state": "publish-failed", "problem": "open the pull request failed" }));
        let rows2 = update_rows(&plan, &again);
        assert_eq!(rows2.iter().find(|r| r["component"] == "box").unwrap()["suggested"]["to"], "/pulls/o%2Fshop%237");
        // Passed with nothing checked is not green.
        assert_eq!(by("dry")["checks"], "No checks ran");
        assert_eq!(by("dry")["checksTone"], "warn");
    }

    #[test]
    fn reads_run_logs_of_both_shapes_and_refuses_odd_ids() {
        let tmp = tempfile::tempdir().unwrap();
        let state = tmp.path().join("state");
        std::fs::create_dir_all(&state).unwrap();
        let prepare = json!({ "schema": RUN_SCHEMA, "command": "prepare", "startedAt": "2026-12-25T10:00:00Z", "project": { "name": "shop", "path": "/p/shop" }, "component": "kit", "from": "1.0.0", "to": "1.0.1", "state": "prepared", "passed": true,
            "checks": [{ "script": "test", "passed": true, "output": "ok" }, { "script": "build", "passed": true, "output": "ok" }] });
        let publish = json!({ "schema": RUN_SCHEMA, "command": "publish", "startedAt": "2026-12-25T11:00:00Z", "project": { "name": "shop", "path": "/p/shop" }, "component": "kit", "to": "1.0.1", "url": "https://github.com/o/shop/pull/9", "problem": null, "decision": { "autoMerge": false } });
        std::fs::write(state.join("a.json"), prepare.to_string()).unwrap();
        std::fs::write(state.join("b.json"), publish.to_string()).unwrap();
        std::fs::write(state.join("last-run.json"), json!({ "schema": "component-updates/1" }).to_string()).unwrap();
        std::fs::write(state.join("other.json"), "{}").unwrap();
        // A log in a project's update worktree is found too.
        let repo = tmp.path().join("p/shop");
        let local = tmp.path().join("p/shop.worktrees/sc-update-kit-1.0.1/.component-updates");
        std::fs::create_dir_all(&local).unwrap();
        std::fs::create_dir_all(&repo).unwrap();
        std::fs::write(local.join("c.json"), json!({ "schema": RUN_SCHEMA, "command": "prepare", "startedAt": "2026-12-24T10:00:00Z", "project": { "name": "shop" }, "state": "refused", "problem": "hand edits" }).to_string()).unwrap();
        let rows = read_logs(&log_folders(&state, &[repo]), None);
        assert_eq!(rows.len(), 3);
        assert_eq!(rows[0]["state"], "published");
        assert_eq!(rows[0]["pullId"], "o/shop#9");
        assert_eq!(rows[1]["checksLabel"], "2 of 2 passed");
        assert!(rows[1].get("checks").is_none());
        assert_eq!(rows[2]["stateLabel"], "Refused");
        let full = read_logs(&log_folders(&state, &[]), Some("a.json"));
        assert_eq!(full[0]["checks"][0]["output"], "ok");
        for id in ["../a.json", "a", ".a.json"] {
            assert!(run_detail(&json!({ "id": id })).is_err(), "{id}");
        }
    }

    #[test]
    fn runs_the_fixture_command_line_with_macbolts_folders() {
        if !util::has_tool("node") {
            return;
        }
        let _lock = util::test_lock();
        let tmp = tempfile::tempdir().unwrap();
        let data = tmp.path().join("data");
        let repo = fixture(tmp.path());
        let roots = tmp.path().join("roots");
        std::fs::create_dir_all(&roots).unwrap();
        std::fs::create_dir_all(&data).unwrap();
        std::fs::write(data.join("settings.json"), json!({ "sharedComponentsRoot": repo, "repoRoots": [roots], "scanDepth": 2 }).to_string()).unwrap();
        let args_file = tmp.path().join("args.txt");
        std::env::set_var("BOLT_DATA_DIR", &data);
        std::env::set_var("CU_ARGS", &args_file);
        let p = plan(&json!({})).unwrap();
        assert_eq!(p["available"], true, "{p}");
        assert_eq!(p["via"], "setting");
        assert_eq!(p["updates"].as_array().unwrap().len(), 2);
        assert_eq!(p["problems"][0]["project"], "gone");
        let seen = std::fs::read_to_string(&args_file).unwrap();
        assert!(seen.contains("\"--state\"") && seen.contains(&data.join("component-updates").to_string_lossy().to_string()), "{seen}");
        // No project under the roots holds a record, so the command line is told not to scan.
        assert!(seen.contains("\"--no-scan\"") && !seen.contains("\"--depth\""), "{seen}");

        // prepare and publish preview first, and BOLT_DRY_RUN stops them even when confirmed.
        let pv = prepare(&json!({ "project": "shop", "component": "kit" })).unwrap();
        assert_eq!(pv["preview"]["destructive"], true);
        assert!(pv["preview"]["command"].as_str().unwrap().contains("prepare shop --component kit --timeout 600"));
        std::env::set_var("BOLT_DRY_RUN", "1");
        let dry = prepare(&json!({ "project": "shop", "confirm": true })).unwrap();
        assert_eq!(dry["dryRun"], true);
        let pb = publish(&json!({ "project": "shop", "component": "kit", "confirm": true })).unwrap();
        assert_eq!(pb["dryRun"], true);
        assert_eq!(pb["preview"]["destructive"], true);
        let cmd = pb["preview"]["command"].as_str().unwrap();
        assert!(cmd.contains("would publish kit") && cmd.contains("--yes") && !cmd.contains("dry run:"), "{cmd}");
        // Nothing prepared: refused before any question.
        let empty = publish(&json!({ "project": "empty", "component": "kit" })).unwrap();
        assert_eq!(empty["ok"], false);
        assert!(empty["message"].as_str().unwrap().contains("run prepare first"));
        // A path that is not one of the projects is refused.
        assert!(prepare(&json!({ "project": "/etc" })).is_err());
        assert!(prepare(&json!({ "project": "shop", "component": "--yes" })).is_err());
        assert!(prepare(&json!({ "project": "../shop" })).is_err());
        assert!(prepare(&json!({ "project": "a/b" })).is_err());
        std::env::remove_var("BOLT_DRY_RUN");
        // A reply on exit 1 is still read.
        let ran = prepare(&json!({ "project": "shop", "confirm": true })).unwrap();
        assert_eq!(ran["ok"], false);
        assert!(ran["message"].as_str().unwrap().contains("checks failed"), "{ran}");
        std::env::remove_var("CU_ARGS");
        std::env::remove_var("BOLT_DATA_DIR");
    }

    #[test]
    fn automatic_runs_install_and_remove_their_job() {
        let _lock = util::test_lock();
        let tmp = tempfile::tempdir().unwrap();
        let agents = tmp.path().join("LaunchAgents");
        let data = tmp.path().join("data");
        std::fs::create_dir_all(&data).unwrap();
        let repo = fixture(tmp.path());
        let c = Cli { cli: repo.join("component-updates/src/cli.mjs"), repo, via: "worktree" };
        let node = PathBuf::from("/opt/homebrew/bin/node");
        let calls = RefCell::new(Vec::<String>::new());
        let launch = |a: &[&str]| -> Result<Output> {
            calls.borrow_mut().push(a.join(" "));
            Ok(Output { ok: true, code: 0, stdout: String::new(), stderr: String::new() })
        };
        // Preview first: nothing written, nothing loaded.
        let pv = auto_in(&json!({}), true, &agents, &data, Some(&c), Some(&node), "501", &launch).unwrap();
        assert_eq!(pv["preview"]["destructive"], true);
        assert!(pv["preview"]["effect"].as_str().unwrap().contains("unmerged worktree"));
        assert!(pv["preview"]["effect"].as_str().unwrap().contains("it is off now"));
        assert!(!plist_path(&agents).exists() && calls.borrow().is_empty());
        let on = auto_in(&json!({ "confirm": true }), true, &agents, &data, Some(&c), Some(&node), "501", &launch).unwrap();
        assert_eq!(on["ok"], true, "{on}");
        let plist = std::fs::read_to_string(plist_path(&agents)).unwrap();
        assert!(plist.contains("<integer>1800</integer>") && plist.contains(LABEL) && !plist.contains("RunAtLoad"));
        let script = std::fs::read_to_string(data.join("component-updates/auto-run.sh")).unwrap();
        assert!(script.contains("componentUpdatesPublish===true"), "{script}");
        assert!(script.contains("--publish --yes"), "{script}");
        assert!(script.contains("set -- run --json --state"), "{script}");
        // The source is fetched before each run, so a new release is seen.
        assert!(script.contains("git fetch --quiet origin"), "{script}");
        assert!(calls.borrow().iter().any(|c| c == &format!("bootstrap gui/501 {}", plist_path(&agents).display())));
        // The script reads the setting when it runs, and the status says what is installed.
        let st = status_in(&agents, &data, Ok(c.clone()), true, (true, false), Some(true));
        assert_eq!(st["auto"]["installed"], true);
        assert_eq!(st["publish"], false);
        assert!(st["lastRun"].is_null());
        std::fs::write(data.join("settings.json"), json!({ PUBLISH_KEY: true }).to_string()).unwrap();
        std::fs::write(data.join("component-updates/last-run.status"), "1 2026-12-25T10:00:00Z\n").unwrap();
        std::fs::write(data.join("component-updates/last-run.err"), "component-updates: gh is not signed in\n").unwrap();
        let st = status_in(&agents, &data, Ok(c.clone()), true, (true, true), Some(true));
        assert_eq!(st["publish"], true);
        assert_eq!(st["lastRun"]["exitCode"], 1);
        assert_eq!(st["lastRun"]["problem"], "component-updates: gh is not signed in");
        // Off removes both files and takes the job out.
        let off = auto_in(&json!({ "confirm": true }), false, &agents, &data, None, None, "501", &launch).unwrap();
        assert_eq!(off["ok"], true);
        assert!(!plist_path(&agents).exists() && !data.join("component-updates/auto-run.sh").exists());
        assert!(calls.borrow().iter().any(|c| c == &format!("bootout gui/501/{LABEL}")));
        let again = auto_in(&json!({}), false, &agents, &data, None, None, "501", &launch).unwrap();
        assert_eq!(again["message"], "Automatic runs are already off");
    }

    #[test]
    fn the_agent_script_runs_with_the_setting_it_finds() {
        if !util::has_tool("node") || !Path::new("/bin/sh").exists() {
            return;
        }
        let _lock = util::test_lock();
        let tmp = tempfile::tempdir().unwrap();
        let data = tmp.path().join("data");
        std::fs::create_dir_all(data.join(STATE)).unwrap();
        let repo = fixture(tmp.path());
        let c = Cli { cli: repo.join("component-updates/src/cli.mjs"), repo, via: "setting" };
        let node = util::which("node").unwrap();
        let args_file = tmp.path().join("args.txt");
        let body = script_text(&c, &node, &data, &["--json".into(), "--no-scan".into()]).replace("export PATH=", &format!("export CU_ARGS={}\nexport PATH=", util::shell_quote(&args_file.to_string_lossy())));
        let script = data.join(STATE).join(SCRIPT);
        std::fs::write(&script, body).unwrap();
        let run_it = || util::run("/bin/sh", &[&script.to_string_lossy()], None, 30).unwrap();
        run_it();
        std::fs::write(data.join("settings.json"), json!({ PUBLISH_KEY: true }).to_string()).unwrap();
        run_it();
        let seen: Vec<String> = std::fs::read_to_string(&args_file).unwrap().lines().map(String::from).collect();
        assert_eq!(seen.len(), 2);
        assert!(seen[0].starts_with("[\"run\"") && !seen[0].contains("--publish"), "{}", seen[0]);
        assert!(seen[1].contains("\"--publish\",\"--yes\""), "{}", seen[1]);
        assert!(std::fs::read_to_string(data.join(STATE).join("last-run.status")).unwrap().starts_with("2 "));
    }
}

#[cfg(test)]
mod roots_tests {
    use super::*;

    #[test]
    fn only_projects_with_a_record_are_passed_as_roots() {
        let tmp = tempfile::tempdir().unwrap();
        let a = tmp.path().join("a");
        let b = tmp.path().join("b,c");
        let d = tmp.path().join("d");
        for p in [&a, &b, &d] {
            std::fs::create_dir_all(p).unwrap();
        }
        std::fs::write(a.join("shared-components.json"), "{}").unwrap();
        std::fs::write(b.join("shared-components.json"), "{}").unwrap();
        let args = common(Path::new("/s"), &[a.clone(), b, d]);
        assert_eq!(args, vec!["--json", "--state", "/s", "--roots", &a.to_string_lossy(), "--depth", "0"]);
        assert_eq!(common(Path::new("/s"), &[]), vec!["--json", "--state", "/s", "--no-scan"]);
    }
}
