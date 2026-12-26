//! What `stratarc drift` finds, for the Drift screen. Stratarc owns its rules: nothing here decides what
//! drift is, it only runs the check, keeps the last answer and lays it beside MacBolt's own items.
//!
//! The check reads every project, so it can take a while. It runs on a background thread, the last answer is
//! served until it ends, and every state but `ok` says why there is nothing to show: a list without
//! Stratarc's findings must never look like a list with none.

use super::drift::Item;
use super::files::{self, Ctx, Scope};
use super::matrix::MATRIX_FILE;
use super::sync::{self, Engine};
use crate::util;
use once_cell::sync::Lazy;
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Condvar, Mutex};
use std::time::{Duration, Instant};

const SCHEMA: &str = "stratarc-drift/1";
const RULES_SCHEMA: &str = "stratarc-drift-rules/1";
/// The state of a row only Stratarc found.
pub const FINDING: &str = "finding";
/// The start of such a row's id.
pub const PREFIX: &str = "stratarc|";
/// The rules that compare a delivered file with its source, which MacBolt also does.
const DELIVERY_RULES: [&str; 2] = ["cp-missing", "cp-stale"];
/// How long an answer is served before the check runs again, and how long when there was none.
const TTL: Duration = Duration::from_secs(300);
const RETRY: Duration = Duration::from_secs(60);
/// How long a caller waits for a running check before it gets what there is.
const WAIT: Duration = Duration::from_millis(1500);
/// `boltctl` ends after one answer, so it waits longer.
const ONE_SHOT_WAIT: Duration = Duration::from_secs(12);

#[derive(Debug, Clone, PartialEq)]
pub struct Finding {
    pub id: String,
    pub rule: String,
    pub severity: String,
    /// Empty for the source itself.
    pub project: String,
    pub path: String,
    pub message: String,
    pub hint: String,
}

#[derive(Debug, Clone, Default)]
pub struct Report {
    /// `ok`, `checking` (no answer yet), `missing` (no engine), `old` (no such report) or `failed`.
    pub state: &'static str,
    pub reason: String,
    pub fix: String,
    pub version: String,
    pub at: String,
    pub findings: Vec<Finding>,
    /// Each with the waiver's reason and last day.
    pub waived: Vec<(Finding, String, String)>,
    /// What each rule means, in Stratarc's words.
    pub meanings: BTreeMap<String, String>,
    /// A newer check is running.
    pub refreshing: bool,
    /// MacBolt changed something after this answer.
    pub outdated: bool,
}

impl Report {
    fn not(state: &'static str, reason: &str, fix: &str) -> Report {
        Report { state, reason: reason.into(), fix: fix.into(), ..Report::default() }
    }

    pub fn ok(&self) -> bool {
        self.state == "ok"
    }

    pub fn to_json(&self) -> Value {
        json!({
            "state": self.state,
            "reason": self.reason,
            "fix": self.fix,
            "version": self.version,
            "checkedAt": self.at,
            "refreshing": self.refreshing,
            "found": self.findings.len(),
            "waived": self.waived.iter().map(|(f, reason, expires)| json!({ "id": f.id, "rule": f.rule, "project": f.project, "path": f.path, "message": f.message, "reason": reason, "expires": expires })).collect::<Vec<_>>(),
        })
    }
}

fn finding(v: &Value) -> Option<Finding> {
    let text = |k: &str| v.get(k).and_then(|x| x.as_str()).map(files::clean);
    Some(Finding { id: text("id")?, rule: text("rule")?, severity: text("severity")?, project: text("project")?, path: text("path")?, message: text("message")?, hint: text("hint")? })
}

/// Reads the report. None when it is not one this version of MacBolt knows, or when any finding in it cannot
/// be read: leaving one out would show less drift than there is.
pub fn parse(text: &str) -> Option<Report> {
    let v: Value = serde_json::from_str(text).ok()?;
    if v.get("schema")?.as_str()? != SCHEMA {
        return None;
    }
    let waived = v.get("waived")?.as_array()?.iter().map(|w| Some((finding(w)?, files::clean(w["waiver"]["reason"].as_str()?), files::clean(w["waiver"]["expires"].as_str()?)))).collect::<Option<Vec<_>>>()?;
    Some(Report {
        state: "ok",
        version: v["stratarcVersion"].as_str().unwrap_or("").into(),
        at: v["generatedAt"].as_str().unwrap_or("").into(),
        findings: v.get("findings")?.as_array()?.iter().map(finding).collect::<Option<Vec<_>>>()?,
        waived,
        ..Report::default()
    })
}

fn old() -> Report {
    Report::not("old", "The stratarc on this Mac is too old to report drift to MacBolt, so its findings are not in this list.", "Update it with pipx upgrade stratarc. If no release has the report yet, set stratarcRoot in MacBolt's settings to a current checkout and uninstall the older one.")
}

fn failed(out: &util::Output) -> Report {
    let line = out.stderr.lines().map(str::trim).find(|l| !l.is_empty() && !l.starts_with("usage:")).unwrap_or("It gave no reason.");
    let why = files::clean(line.trim_start_matches("stratarc drift: "));
    Report::not("failed", &format!("Stratarc's drift check did not finish: {why}"), "Its findings are not in this list. Run stratarc drift in a terminal to see the whole message.")
}

/// Runs the check. `drift rules` goes first: it reads one file, so an engine too old for the report is found
/// before it starts the older and different `drift`.
fn read(ctx: &Ctx, engine: &Engine) -> Report {
    let run = |rest: &[&str], timeout| engine.run(ctx, rest, timeout);
    let rules = match run(&["drift", "--format", "json", "rules"], 30) {
        Ok(out) if out.ok => out,
        Ok(out) if out.stderr.contains("invalid choice") || out.stderr.contains("unrecognized arguments") => return old(),
        Ok(out) => return failed(&out),
        Err(e) => return Report::not("failed", &format!("Stratarc could not be run: {}", files::clean(&e.to_string())), "Its findings are not in this list."),
    };
    let listed: Value = serde_json::from_str(&rules.stdout).unwrap_or(Value::Null);
    if listed["schema"] != RULES_SCHEMA {
        return old();
    }
    match run(&["drift", "--format", "json"], 420) {
        // 6 is drift at error level, which is an answer.
        Ok(out) if out.ok || out.code == 6 => match parse(&out.stdout) {
            Some(mut report) => {
                report.meanings = listed["rules"].as_array().into_iter().flatten().filter_map(|r| Some((r["id"].as_str()?.to_string(), files::clean(r["meaning"].as_str()?)))).collect();
                report
            }
            None => old(),
        },
        Ok(out) => failed(&out),
        Err(e) => Report::not("failed", &format!("Stratarc could not be run: {}", files::clean(&e.to_string())), "Its findings are not in this list."),
    }
}

#[derive(Default)]
struct Memory {
    /// The source and definition the answer is for.
    key: String,
    last: Option<(Instant, u64, Report)>,
    /// Counts the changes MacBolt made, so a check that began before one is not taken as the answer after it.
    changes: u64,
    running: bool,
}

static MEMORY: Lazy<Mutex<Memory>> = Lazy::new(|| Mutex::new(Memory::default()));
static ENDED: Condvar = Condvar::new();

fn memory() -> std::sync::MutexGuard<'static, Memory> {
    MEMORY.lock().unwrap_or_else(|e| e.into_inner())
}

/// Where the source says what counts as drift: `drift.json`, or while there is none the older tiers file.
/// Stratarc reads the same one, so the tiers here and in CI agree.
pub fn definition_rel(ctx: &Ctx) -> String {
    let current = Path::new(MATRIX_FILE).with_file_name("drift.json");
    if ctx.root.join(&current).exists() {
        current.to_string_lossy().to_string()
    } else {
        "workbench/control-plane/drift-policy.json".into()
    }
}

/// The source, and when what decides the answer there last changed: an edit in another program counts too.
fn key(ctx: &Ctx, engine: &Engine) -> String {
    let changed = |rel: PathBuf| std::fs::metadata(ctx.root.join(rel)).and_then(|m| m.modified()).ok();
    let beside = |name: &str| changed(Path::new(MATRIX_FILE).with_file_name(name));
    format!("{}|{}|{:?}|{:?}|{:?}", ctx.root.display(), engine.display, beside("drift.json"), beside("drift-waivers.json"), changed(MATRIX_FILE.into()))
}

/// Something MacBolt did may have settled a finding: the next read checks again.
pub fn changed() {
    memory().changes += 1;
}

/// The last answer, starting a new check when it is old. Waits a moment for one that is running.
pub fn latest(ctx: &Ctx) -> Report {
    let Some(engine) = Engine::find(ctx) else {
        let v = sync::engine_missing();
        return Report::not("missing", "The stratarc engine is not installed on this Mac, so its drift rules were not checked.", v["fix"].as_str().unwrap_or(""));
    };
    let key = key(ctx, &engine);
    let mut m = memory();
    if m.key != key {
        // Another source or another definition: what is remembered answers a different question.
        m.key = key.clone();
        m.last = None;
    }
    let due = m.last.as_ref().is_none_or(|(at, began, r)| *began != m.changes || at.elapsed() > if r.ok() { TTL } else { RETRY });
    if due && !m.running {
        m.running = true;
        let ctx = Ctx { root: ctx.root.clone(), home: ctx.home.clone() };
        let began = m.changes;
        std::thread::spawn(move || {
            let report = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| read(&ctx, &engine))).unwrap_or_else(|_| Report::not("failed", "Stratarc's report could not be read.", "Its findings are not in this list."));
            let mut m = memory();
            m.running = false;
            if m.key == key {
                m.last = Some((Instant::now(), began, report));
            }
            ENDED.notify_all();
        });
    }
    if due || m.running {
        let wait = if util::one_shot() { ONE_SHOT_WAIT } else { WAIT };
        m = ENDED.wait_timeout_while(m, wait, |m| m.running).unwrap_or_else(|e| e.into_inner()).0;
    }
    match &m.last {
        Some((_, began, r)) => Report { refreshing: m.running, outdated: *began != m.changes, ..r.clone() },
        None => Report { refreshing: true, ..Report::not("checking", "Stratarc is still checking, so its findings are not in this list yet.", "This takes up to a few minutes with many projects. The list fills in when it is done.") },
    }
}

/// The file a delivery finding is about. Its path is given in the project, or named in the message.
fn target(ctx: &Ctx, checkout: Option<&Path>, f: &Finding) -> Option<PathBuf> {
    if !DELIVERY_RULES.contains(&f.rule.as_str()) {
        return None;
    }
    if !f.path.is_empty() {
        return checkout.map(|c| c.join(&f.path));
    }
    if let Some(rest) = f.message.strip_prefix("skill ") {
        let path = [" is missing", " is changed from source", " is extra, not in source"].iter().find_map(|end| rest.strip_suffix(end))?;
        return checkout.map(|c| c.join(path));
    }
    let rest = f.message.strip_prefix("write ").or_else(|| f.message.strip_prefix("remove "))?;
    // `write ~/.claude.json projects.<checkout>.mcpServers`: the file, then the key inside it.
    let path = rest.split(" projects.").next()?;
    match path.strip_prefix("~/") {
        Some(p) => Some(ctx.home.join(p)),
        None => path.starts_with('/').then(|| PathBuf::from(path)),
    }
}

/// Lays the findings beside MacBolt's own items: for each item the findings that name the same file in the
/// same project, and the findings nothing here covers. Stratarc names a missing file twice, as missing and as
/// one a sync would write: that is one row.
pub fn merge<'a>(ctx: &Ctx, items: &[Item], scopes: &[Scope], report: &'a Report) -> (Vec<Vec<&'a Finding>>, Vec<&'a Finding>) {
    let mut covered: Vec<Vec<&Finding>> = vec![Vec::new(); items.len()];
    let mut rest = Vec::new();
    let mut seen: HashSet<(&str, PathBuf)> = HashSet::new();
    let mut ids: HashSet<&str> = HashSet::new();
    // The findings that carry their path first: they say what is wrong with a file, the others what a sync
    // would do about it.
    let (named, planned): (Vec<&Finding>, Vec<&Finding>) = report.findings.iter().partition(|f| !f.path.is_empty());
    for f in named.into_iter().chain(planned) {
        let checkout = scopes.iter().find(|s| s.id == f.project).and_then(|s| s.path.as_deref());
        let target = target(ctx, checkout, f);
        if let Some(t) = &target {
            let mut found = false;
            for (i, item) in items.iter().enumerate() {
                // A skill is a folder here and a file there, so a file inside what was loaded counts.
                if item.scope == f.project && item.loaded.as_ref().is_some_and(|l| t.starts_with(l)) {
                    covered[i].push(f);
                    found = true;
                }
            }
            if found {
                continue;
            }
            // Settled here a moment ago: the item is gone and this answer is from before that.
            if report.outdated {
                continue;
            }
            if !seen.insert((&f.project, t.clone())) {
                continue;
            }
        }
        if ids.insert(&f.id) {
            rest.push(f);
        }
    }
    (covered, rest)
}

/// One finding as a row of the drift list, in the shape MacBolt's own items have.
pub fn row(ctx: &Ctx, scopes: &[Scope], f: &Finding, since: &str, age: f64, tier: &str, report: &Report) -> Value {
    let scope = scopes.iter().find(|s| s.id == f.project);
    let checkout = scope.and_then(|s| s.path.as_deref());
    let in_source = f.project.is_empty();
    let id = format!("{PREFIX}{}", f.id);
    // What a sync would write or remove is named only in the message.
    let path = match (f.path.is_empty(), checkout, target(ctx, checkout, f)) {
        (true, Some(c), Some(t)) => t.strip_prefix(c).map(|p| p.to_string_lossy().to_string()).unwrap_or_default(),
        _ => f.path.clone(),
    };
    let full = (!path.is_empty()).then(|| if in_source { Some(ctx.root.join(&path)) } else { checkout.map(|c| c.join(&path)) }).flatten().filter(|p| p.exists());
    let shown = full.as_ref().map(|p| ctx.show(p));
    let scope_name = if in_source { "Source".to_string() } else { scope.map(|s| s.name.clone()).unwrap_or_else(|| f.project.clone()) };
    json!({
        "id": id,
        "name": if path.is_empty() { &f.message } else { &path },
        "kind": f.rule,
        "kindLabel": f.rule,
        "scope": if in_source { "source" } else { f.project.as_str() },
        "scopeName": scope_name,
        "project": checkout.map(|p| p.to_string_lossy().to_string()),
        "projectName": checkout.map(|_| scope_name.clone()),
        "state": FINDING,
        "tier": tier,
        "since": since,
        "ageDays": age,
        "differs": f.message,
        "detail": f.message,
        "source": if in_source { shown.clone() } else { None },
        "sourceRel": if in_source && full.is_some() { Some(&path) } else { None },
        "loaded": if in_source { None } else { shown },
        "managed": false,
        "suggested": { "label": "Review", "to": format!("/drift/{}", super::inventory::urlencode(&id)), "tone": "plain" },
        "resolutions": [],
        "rules": [f.rule],
        "severity": f.severity,
        "path": path,
        "hint": f.hint,
        "meaning": report.meanings.get(&f.rule),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ctx(root: &Path) -> Ctx {
        Ctx { root: root.join("source"), home: root.to_path_buf() }
    }

    fn f(id: &str, rule: &str, project: &str, path: &str, message: &str) -> Finding {
        Finding { id: id.into(), rule: rule.into(), severity: "error".into(), project: project.into(), path: path.into(), message: message.into(), hint: "run stratarc sync".into() }
    }

    fn item(id: &str, scope: &str, loaded: PathBuf) -> Item {
        Item { id: id.into(), kind: "skills".into(), opt_id: id.into(), name: id.into(), scope: scope.into(), scope_name: scope.into(), project: None, state: "drifted", differs: String::new(), detail: String::new(), source: None, loaded: Some(loaded), managed: true, resolutions: vec!["take-source"] }
    }

    fn scopes(root: &Path) -> Vec<Scope> {
        vec![Scope { id: "alpha".into(), name: "Alpha".into(), status: "active".into(), path: Some(root.join("p/alpha")) }]
    }

    fn report(findings: Vec<Finding>) -> Report {
        Report { state: "ok", findings, ..Report::default() }
    }

    #[test]
    fn reads_only_a_whole_report_of_the_known_version() {
        let one = json!({ "id": "0dd9305bffc31024", "rule": "lv-dead-reference", "severity": "warn", "project": "alpha", "path": "AGENTS.md", "message": "docs/x.md does not exist", "hint": "fix the link", "waived": false });
        let mut waived = one.clone();
        waived["waiver"] = json!({ "reason": "Until the move", "expires": "2027-01-31" });
        let v = json!({ "schema": SCHEMA, "generatedAt": "2026-12-26T08:24:48+00:00", "stratarcVersion": "0.7.0", "definition": {}, "counts": {}, "findings": [one], "waived": [waived], "added later": 1 });
        let r = parse(&v.to_string()).unwrap();
        assert_eq!((r.findings.len(), r.findings[0].hint.as_str(), r.waived[0].2.as_str()), (1, "fix the link", "2027-01-31"));
        let mut broken = v.clone();
        broken["findings"][0].as_object_mut().unwrap().remove("rule");
        assert!(parse(&broken.to_string()).is_none(), "a finding that cannot be read is never left out quietly");
        // 0.6.0 prints findings with no schema.
        assert!(parse(r#"{"findings": []}"#).is_none());
        let mut next = v;
        next["schema"] = json!("stratarc-drift/2");
        assert!(parse(&next.to_string()).is_none());
    }

    #[test]
    fn what_both_find_is_one_row_and_the_rest_is_kept() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let items = [item("skill", "alpha", root.join("p/alpha/.claude/skills/tdd")), item("agents", "alpha", root.join("p/alpha/AGENTS.md")), item("other", "beta", root.join("p/alpha/CLAUDE.md"))];
        let r = report(vec![
            f("1", "cp-stale", "alpha", "", "skill .claude/skills/tdd/SKILL.md is changed from source"),
            f("2", "cp-stale", "alpha", "AGENTS.md", "AGENTS.md diverges from the master"),
            f("3", "cp-stale", "alpha", "", "write ~/p/alpha/AGENTS.md"),
            // The same file, but another problem.
            f("4", "lv-dead-reference", "alpha", "AGENTS.md", "docs/x.md does not exist"),
            // Another project's item does not cover it, and the two that say the same are one.
            f("6", "cp-stale", "alpha", "", "write ~/p/alpha/CLAUDE.md"),
            f("5", "cp-missing", "alpha", "CLAUDE.md", "CLAUDE.md is missing"),
            f("8", "cp-stale", "alpha", "", "write ~/p/alpha/.claude/rules/a.md"),
            f("7", "in-dangling", "", "rules/a.md", "unreferenced"),
        ]);
        let (covered, rest) = merge(&ctx(root), &items, &scopes(root), &r);
        assert_eq!(covered.iter().map(|c| c.iter().map(|f| f.id.as_str()).collect::<Vec<_>>()).collect::<Vec<_>>(), vec![vec!["1"], vec!["2", "3"], vec![]]);
        assert_eq!(rest.iter().map(|f| f.id.as_str()).collect::<Vec<_>>(), ["4", "5", "7", "8"]);
        assert_eq!(row(&ctx(root), &scopes(root), rest[3], "", 0.0, "warn", &r)["name"], ".claude/rules/a.md");
        // In an answer from before the last change, a file that was just settled does not come back as a finding.
        let before = Report { outdated: true, ..r };
        let (_, rest) = merge(&ctx(root), &items, &scopes(root), &before);
        assert_eq!(rest.iter().map(|f| f.id.as_str()).collect::<Vec<_>>(), ["4", "7"]);
    }

    #[test]
    fn a_row_names_its_rule_project_path_and_hint() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        std::fs::create_dir_all(root.join("p/alpha")).unwrap();
        std::fs::write(root.join("p/alpha/AGENTS.md"), "x").unwrap();
        let mut r = report(vec![f("4", "lv-dead-reference", "alpha", "AGENTS.md", "docs/x.md does not exist")]);
        r.meanings.insert("lv-dead-reference".into(), "a link that does not resolve".into());
        let v = row(&ctx(root), &scopes(root), &r.findings[0], "2026-12-26T00:00:00Z", 0.0, "warn", &r);
        assert_eq!((v["id"].as_str(), v["kind"].as_str(), v["scopeName"].as_str()), (Some("stratarc|4"), Some("lv-dead-reference"), Some("Alpha")));
        assert_eq!((v["path"].as_str(), v["hint"].as_str(), v["meaning"].as_str()), (Some("AGENTS.md"), Some("run stratarc sync"), Some("a link that does not resolve")));
        assert_eq!(v["loaded"], "~/p/alpha/AGENTS.md");
        assert_eq!(v["resolutions"], json!([]));
    }

    /// A stand-in for the engine: a shell script that answers by its arguments and notes each run.
    #[cfg(unix)]
    fn engine(dir: &Path, script: &str) -> Engine {
        use std::os::unix::fs::PermissionsExt;
        let file = dir.join("engine.sh");
        std::fs::write(&file, format!("#!/bin/sh\necho \"$*\" >> '{}'\n{script}\n", dir.join("runs").display())).unwrap();
        std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o755)).unwrap();
        Engine::at(&file)
    }

    #[cfg(unix)]
    #[test]
    fn an_engine_too_old_a_refused_definition_and_an_answer_are_told_apart() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        std::fs::create_dir_all(root.join("source")).unwrap();
        let ctx = ctx(root);
        let r = read(&ctx, &engine(root, "echo \"usage: x\" >&2; echo \"error msg-1014  argument mode: invalid choice: 'rules' (choose from 'explain')\" >&2; exit 2"));
        assert_eq!(r.state, "old");
        assert!(!r.fix.is_empty());
        assert_eq!(std::fs::read_to_string(root.join("runs")).unwrap().lines().count(), 1, "the older drift is never started");
        let r = read(&ctx, &engine(root, "echo 'stratarc drift: drift.json cannot be used: rules.nope is not a drift rule' >&2; exit 2"));
        assert_eq!(r.state, "failed");
        assert!(r.reason.contains("rules.nope is not a drift rule"), "{}", r.reason);
        let answer = "case \"$*\" in *rules) echo '{\"schema\":\"stratarc-drift-rules/1\",\"rules\":[{\"id\":\"cp-stale\",\"meaning\":\"differs\"}]}';; *) echo '{\"schema\":\"stratarc-drift/1\",\"findings\":[{\"id\":\"1\",\"rule\":\"cp-stale\",\"severity\":\"error\",\"project\":\"\",\"path\":\"\",\"message\":\"m\",\"hint\":\"h\"}],\"waived\":[]}'; exit 6;; esac";
        let r = read(&ctx, &engine(root, answer));
        assert_eq!((r.state, r.findings.len(), r.meanings["cp-stale"].as_str()), ("ok", 1, "differs"));
    }

    #[test]
    fn the_definition_replaces_the_older_tiers_file() {
        let dir = tempfile::tempdir().unwrap();
        let ctx = ctx(dir.path());
        assert_eq!(definition_rel(&ctx), "workbench/control-plane/drift-policy.json");
        std::fs::create_dir_all(ctx.root.join("projects/roots")).unwrap();
        std::fs::write(ctx.root.join("projects/roots/drift.json"), "{}").unwrap();
        assert_eq!(definition_rel(&ctx), "projects/roots/drift.json");
    }
}
