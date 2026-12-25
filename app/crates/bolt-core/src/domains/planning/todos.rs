//! todos.*: unchecked boxes in task files, TODO/FIXME/HACK comments in tracked source, and GitHub issues assigned to the operator.

use super::parse::{self, CodeNote, Kind};
use super::plan;
use super::source::{self, Want};
use crate::util;
use anyhow::{anyhow, Context, Result};
use once_cell::sync::Lazy;
use rayon::prelude::*;
use regex::Regex;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::{Path, PathBuf};

/// Code comments kept per project. The rest are counted, not listed.
const CODE_CAP: usize = 40;
/// The cap when the person asks for every comment (`todos.list {allCode: true}`): still bounded.
const CODE_CAP_ALL: usize = 500;
/// What `gh search issues` is asked for.
const ISSUE_FIELDS: &str = "number,title,url,repository,labels,createdAt,updatedAt,assignees,author,commentsCount";

/// The per-project cap on code comments for a read.
fn code_cap(all_code: bool) -> usize {
    if all_code { CODE_CAP_ALL } else { CODE_CAP }
}
/// How long a GitHub answer is reused before asking again.
const ISSUES_TTL_SECS: i64 = 300;

static ISSUE_ID: Lazy<Regex> = Lazy::new(|| Regex::new(r"^issue:([A-Za-z0-9][\w.-]{0,99}/[A-Za-z0-9_.][\w.-]{0,99})#(\d{1,9})$").unwrap());
static LABEL_PRIORITY: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?i)\bpriority[\s:/_-]*(critical|urgent|high|medium|low|p[0-3])\b|\b(critical|urgent|high|medium|low)[\s:/_-]*priority\b").unwrap());
static REMOTE: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?m)^\s*url\s*=\s*\S*github\.com[:/]([^/\s]+/[^/\s]+?)(?:\.git)?/?\s*$").unwrap());

/// Source files searched for comments. Naming them keeps git from reading large data files.
const GREP_INCLUDES: &[&str] = &[
    "*.ts", "*.tsx", "*.js", "*.jsx", "*.mjs", "*.cjs", "*.py", "*.rs", "*.swift", "*.go", "*.rb", "*.sh", "*.zsh", "*.bash", "*.css", "*.scss", "*.sql",
    "*.java", "*.kt", "*.c", "*.h", "*.cc", "*.cpp", "*.m", "*.mm", "*.vue", "*.svelte", "*.astro", "*.php", "*.lua", "*.toml", "*.yml", "*.yaml",
];
/// Files where a TODO is not the operator's note to himself.
const GREP_EXCLUDES: &[&str] = &[":(exclude)*.min.js", ":(exclude)*.min.css", ":(exclude)*.lock", ":(exclude)*-lock.yaml", ":(exclude)*.generated.*", ":(exclude)*.d.ts"];
/// Folders of code the operator did not write: vendored, installed, built or generated.
const SKIP_FOLDERS: &[&str] = &["vendor", "vendored", "node_modules", "third_party", "third-party", "dist", "build", "out", "generated", "skills", "Pods"];

/// True for a path inside vendored, installed or generated code, or inside a hidden folder (agent tool installs live there).
pub fn skip_path(rel: &str) -> bool {
    let parts: Vec<&str> = rel.split('/').collect();
    parts[..parts.len().saturating_sub(1)].iter().any(|p| SKIP_FOLDERS.contains(p) || (p.starts_with('.') && *p != ".github"))
}

/// The GitHub repositories (`owner/name`, lower case) the local projects push to.
pub fn github_remotes(repos: &[PathBuf]) -> HashMap<String, PathBuf> {
    let mut map = HashMap::new();
    for repo in repos {
        if let Ok(text) = std::fs::read_to_string(repo.join(".git/config")) {
            for slug in remote_slugs(&text) {
                map.entry(slug).or_insert_with(|| repo.clone());
            }
        }
    }
    map
}

/// `owner/name` for each GitHub remote in a `.git/config`.
pub fn remote_slugs(config: &str) -> Vec<String> {
    REMOTE.captures_iter(config).map(|c| c[1].to_lowercase()).collect()
}

fn task_rows(repo: &Path) -> Vec<Value> {
    let today = source::today();
    let mut rows = Vec::new();
    for file in source::find_files(repo, Want::Tasks).files {
        let Ok(text) = std::fs::read_to_string(&file) else { continue };
        let modified = source::modified_iso(&file);
        for item in parse::parse_plan(&text, today) {
            if item.kind != Kind::Checkbox || item.done {
                continue;
            }
            let mut v = source::item_json(repo, &file, &item, modified.as_deref());
            v["id"] = json!(format!("task:{}", source::item_id(&file, &item)));
            v["kind"] = json!("task");
            v["suggested"] = json!("complete");
            v["url"] = Value::Null;
            v["age"] = modified.clone().map(Value::from).unwrap_or(Value::Null);
            rows.push(v);
        }
    }
    rows
}

fn code_id(file: &Path, note: &CodeNote) -> String {
    format!("code:{}:{}:{}", file.display(), note.line, parse::fingerprint(&note.text))
}

fn code_json(repo: &Path, note: &CodeNote) -> Value {
    let file = repo.join(&note.file);
    json!({
        "id": code_id(&file, note),
        "text": note.text,
        "kind": "code",
        "marker": note.marker,
        "done": false,
        "status": "open",
        "project": repo.to_string_lossy(),
        "projectName": source::name_of(repo),
        "path": file.to_string_lossy(),
        "file": util::tilde(&file),
        "rel": note.file,
        "line": note.line,
        "source": format!("{}:{}", note.file, note.line),
        "section": note.marker,
        "priority": parse::priority(&note.text).or_else(|| if note.marker == "FIXME" { Some("High".to_string()) } else { None }),
        "due": parse::due_date(&note.text, true, source::today()),
        "owner": note.owner,
        "blockedBy": parse::blocked_by(&note.text),
        "suggested": "open",
        "url": Value::Null,
        "age": Value::Null,
    })
}

/// TODO, FIXME and HACK comments in the files git tracks. Returns the notes kept (at most `cap`) and how many more there are.
fn code_notes(repo: &Path, cap: usize) -> (Vec<CodeNote>, usize) {
    // `-w` (whole words) because the Mac's git does not understand `\b` in a pattern.
    let mut argv: Vec<&str> = vec!["-c", "core.quotepath=off", "grep", "-n", "-I", "-w", "-E", "-e", "TODO|FIXME|HACK", "--"];
    argv.extend(GREP_INCLUDES);
    argv.extend(GREP_EXCLUDES);
    let Ok(out) = util::run("git", &argv, Some(repo), 4) else { return (Vec::new(), 0) };
    let all: Vec<CodeNote> = out.stdout.lines().filter_map(parse::parse_code_note).filter(|n| !skip_path(&n.file)).collect();
    let more = all.len().saturating_sub(cap);
    (all.into_iter().take(cap).collect(), more)
}

/// True when `rel` is a file `code_notes` searches in `repo`: git tracks it, it matches the searched types,
/// and no skipped folder holds it.
fn listable_source(repo: &Path, rel: &str) -> bool {
    if rel.is_empty() || skip_path(rel) {
        return false;
    }
    let mut argv: Vec<&str> = vec!["-c", "core.quotepath=off", "ls-files", "-z", "--"];
    argv.extend(GREP_INCLUDES);
    argv.extend(GREP_EXCLUDES);
    let Ok(out) = util::run("git", &argv, Some(repo), 4) else { return false };
    out.ok && out.stdout.split('\0').any(|f| f == rel)
}

/// Where the last GitHub answer is kept. The calendar reads it too, so it never waits on GitHub.
pub(super) fn cache_file() -> PathBuf {
    util::data_dir().join("cache/planning-github-issues.json")
}

/// Open issues assigned to the signed-in GitHub account, as `(state, issues)`.
/// `state` is `{available, reason?, fix?, fetchedAt?}`.
pub fn assigned_issues(refresh: bool) -> (Value, Vec<Value>) {
    if !util::has_tool("gh") {
        return (json!({ "available": false, "reason": "GitHub's gh tool is not installed", "fix": "brew install gh" }), Vec::new());
    }
    if !refresh {
        if let Ok(cached) = util::read_json::<Value>(&cache_file()) {
            let fresh = cached["fetchedAt"].as_str().and_then(|t| chrono::DateTime::parse_from_rfc3339(t).ok()).map(|t| (chrono::Utc::now() - t.with_timezone(&chrono::Utc)).num_seconds() < ISSUES_TTL_SECS).unwrap_or(false);
            if fresh {
                if let Some(list) = cached["issues"].as_array() {
                    return (json!({ "available": true, "fetchedAt": cached["fetchedAt"], "cached": true }), list.clone());
                }
            }
        }
    }
    let out = match util::run("gh", &issue_search_args(), None, 12) {
        Ok(o) => o,
        Err(e) => return (json!({ "available": false, "reason": format!("GitHub did not answer: {e}"), "fix": "Check the network, then reload" }), Vec::new()),
    };
    if !out.ok {
        let err = out.stderr.to_lowercase();
        let signed_out = err.contains("gh auth login") || err.contains("not logged in") || err.contains("authentication");
        return (
            if signed_out {
                json!({ "available": false, "reason": "gh is not signed in to GitHub", "fix": "gh auth login" })
            } else {
                json!({ "available": false, "reason": format!("gh search issues failed: {}", out.stderr.lines().next().unwrap_or("no message")), "fix": "Check the network, then reload" })
            },
            Vec::new(),
        );
    }
    let list: Vec<Value> = serde_json::from_str(&out.stdout).unwrap_or_default();
    let fetched = chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, true);
    let _ = util::write_private(&cache_file(), json!({ "fetchedAt": fetched, "issues": list }).to_string().as_bytes());
    (json!({ "available": true, "fetchedAt": fetched, "cached": false }), list)
}

/// One issue from `gh search issues --json ...` as a to-do row.
pub fn issue_json(issue: &Value, remotes: &HashMap<String, PathBuf>) -> Option<Value> {
    let slug = issue["repository"]["nameWithOwner"].as_str()?;
    let number = issue["number"].as_u64()?;
    let title = issue["title"].as_str().unwrap_or("").to_string();
    let labels: Vec<String> = issue["labels"].as_array().map(|l| l.iter().filter_map(|x| x["name"].as_str().map(String::from)).collect()).unwrap_or_default();
    let local = remotes.get(&slug.to_lowercase());
    let priority = issue_priority(&labels, &title);
    Some(json!({
        "id": format!("issue:{slug}#{number}"),
        "text": title,
        "kind": "issue",
        "done": false,
        "status": "open",
        "project": local.map(|p| p.to_string_lossy().to_string()),
        "projectName": local.map(|p| source::name_of(p)).unwrap_or_else(|| slug.rsplit('/').next().unwrap_or(slug).to_string()),
        "repo": slug,
        "number": number,
        "path": Value::Null,
        "file": Value::Null,
        "rel": Value::Null,
        "line": Value::Null,
        "source": format!("{slug}#{number}"),
        "section": labels.join(", "),
        "priority": priority,
        "due": issue_due(&title),
        "owner": issue["assignees"].as_array().and_then(|a| a.first()).and_then(|a| a["login"].as_str()),
        "blockedBy": parse::blocked_by(&title),
        "suggested": "open",
        "url": issue["url"],
        "age": issue["createdAt"],
        "modified": issue["updatedAt"],
        "comments": issue["commentsCount"],
    }))
}

/// An issue's priority: from a label (`priority:high`, `Priority: P1`, `high priority`, `urgent`), else from the title.
/// Shared by the list and the detail, so both say the same.
fn issue_priority(labels: &[String], title: &str) -> Option<String> {
    labels
        .iter()
        .find_map(|l| {
            let c = LABEL_PRIORITY.captures(l)?;
            let word = c.get(1).or_else(|| c.get(2))?.as_str().to_lowercase();
            Some(match word.as_str() {
                "critical" | "urgent" => "Urgent".to_string(),
                "high" => "High".to_string(),
                "medium" => "P2".to_string(),
                "low" => "P3".to_string(),
                p => p.to_uppercase(),
            })
        })
        .or_else(|| labels.iter().find_map(|l| parse::priority(l)))
        .or_else(|| parse::priority(title))
}

/// An issue's due date. Only the title can carry one: `gh search issues` cannot return the milestone,
/// so the detail does not use it either, or the list, the calendar and the detail would disagree.
fn issue_due(title: &str) -> Option<String> {
    parse::due_date(title, true, source::today())
}

/// The local day (`YYYY-MM-DD`) of a GitHub timestamp, which is in UTC.
fn local_day<Tz: chrono::TimeZone>(stamp: &str, tz: &Tz) -> Option<String>
where
    Tz::Offset: std::fmt::Display,
{
    chrono::DateTime::parse_from_rfc3339(stamp).ok().map(|t| t.with_timezone(tz).format("%Y-%m-%d").to_string())
}

fn issue_search_args() -> [&'static str; 8] {
    ["search", "issues", "--assignee=@me", "--state=open", "--limit", "100", "--json", ISSUE_FIELDS]
}

fn priority_rank(v: &Value) -> u8 {
    match v["priority"].as_str() {
        Some("P0") | Some("Urgent") => 0,
        Some("P1") | Some("High") => 1,
        Some("P2") => 2,
        Some("P3") => 3,
        _ => 4,
    }
}

pub fn list(args: &Value) -> Result<Value> {
    let refresh = util::arg_opt::<bool>(args, "refresh").unwrap_or(false);
    // `"github": false` leaves GitHub out (the tests use it, and so can a caller that must not wait on the network).
    let with_github = util::arg_opt::<bool>(args, "github").unwrap_or(true);
    // `"allCode": true` lifts the per-project cap on code comments (still bounded), so a "not listed" count can be opened.
    let all_code = util::arg_opt::<bool>(args, "allCode").unwrap_or(false);
    let cap = code_cap(all_code);
    let repos = source::repos();
    let (github, local) = rayon::join(
        || if with_github { assigned_issues(refresh) } else { (json!({ "available": false, "reason": "GitHub was left out of this read", "fix": "Reload to include it" }), Vec::new()) },
        || {
            repos
                .par_iter()
                .map(|repo| {
                    let (notes, more) = code_notes(repo, cap);
                    let mut rows = task_rows(repo);
                    rows.extend(notes.iter().map(|n| code_json(repo, n)));
                    (rows, (repo.clone(), more))
                })
                .collect::<Vec<_>>()
        },
    );
    let (state, issues) = github;
    let remotes = github_remotes(&repos);
    let mut items: Vec<Value> = Vec::new();
    let mut not_listed = Vec::new();
    for (rows, (repo, more)) in local {
        items.extend(rows);
        if more > 0 {
            not_listed.push(json!({ "project": repo.to_string_lossy(), "projectName": source::name_of(&repo), "codeComments": more }));
        }
    }
    items.extend(issues.iter().filter_map(|i| issue_json(i, &remotes)));
    let kind_rank = |v: &Value| match v["kind"].as_str() {
        Some("issue") => 0u8,
        Some("task") => 1,
        _ => 2,
    };
    items.sort_by(|a, b| {
        let key = |v: &Value| (v["due"].is_null(), v["due"].as_str().unwrap_or("").to_string(), priority_rank(v), kind_rank(v), v["projectName"].as_str().unwrap_or("").to_lowercase(), v["source"].as_str().unwrap_or("").to_string());
        key(a).cmp(&key(b))
    });
    let count = |kind: &str| items.iter().filter(|v| v["kind"] == kind).count();
    let today = source::today().to_string();
    let due = items.iter().filter(|v| v["due"].is_string()).count();
    let overdue = items.iter().filter(|v| v["due"].as_str().map(|d| d < today.as_str()).unwrap_or(false)).count();
    let projects: Vec<Value> = repos.iter().map(|r| json!({ "project": r.to_string_lossy(), "projectName": source::name_of(r) })).collect();
    Ok(json!({
        "counts": { "all": items.len(), "task": count("task"), "code": count("code"), "issue": count("issue"), "due": due, "overdue": overdue },
        "items": items,
        "github": state,
        "notListed": not_listed,
        "codeCap": cap,
        "allCode": all_code,
        "projects": projects,
        "reads": "TODO.md, TASKS.md, tasks/*.md; TODO, FIXME and HACK comments in tracked source; open GitHub issues assigned to you",
    }))
}

/// Asks GitHub again for the assigned issues, whatever the age of the kept answer. Previewed, not destructive:
/// it only rewrites MacBolt's own cache file.
pub fn refresh(args: &Value) -> Result<Value> {
    if !util::has_tool("gh") {
        return Err(anyhow!("GitHub's gh tool is not installed. To fix it: brew install gh"));
    }
    if let Some(v) = util::guard(args, &refresh_preview()) {
        return Ok(v);
    }
    let (state, issues) = assigned_issues(true);
    if state["available"].as_bool().unwrap_or(false) {
        Ok(util::done(&format!("Read {} assigned {} from GitHub", issues.len(), if issues.len() == 1 { "issue" } else { "issues" }), None))
    } else {
        Ok(json!({ "done": true, "ok": false, "message": state["reason"], "stderr": state["fix"] }))
    }
}

/// What `todos.refresh` shows before it runs: the exact `gh` line, and that nothing of the person's is touched.
fn refresh_preview() -> util::Preview {
    util::Preview {
        effect: "Asks GitHub again for the open issues assigned to you and keeps the answer for five minutes.".into(),
        command: util::shell_line("gh", &issue_search_args()),
        cwd: None,
        destructive: false,
    }
}

/// A code comment found again in its file.
fn locate_code(id: &str) -> Result<(PathBuf, PathBuf, String, CodeNote)> {
    let (file, line, mark) = source::split_id(id)?;
    let (repo, repo_real) = source::project_of_listed(&file).ok_or_else(|| anyhow!("{} is not inside one of your projects", util::tilde(&file)))?;
    let real = file.canonicalize().with_context(|| format!("{} is gone", util::tilde(&file)))?;
    let not_read = || anyhow!("{} is not a source file MacBolt reads", util::tilde(&file));
    let rel = real.strip_prefix(&repo_real).map_err(|_| not_read())?.to_string_lossy().to_string();
    // Only a file the list can name: tracked, of a searched type, outside vendored and hidden folders.
    // Anything else (an untracked `.env`, a key file) is never read, so its text never reaches the page.
    if !listable_source(&repo, &rel) {
        return Err(not_read());
    }
    let meta = std::fs::metadata(&real)?;
    if !meta.is_file() || meta.len() > 2_000_000 {
        return Err(not_read());
    }
    let text = std::fs::read_to_string(&real).with_context(|| format!("could not read {}", util::tilde(&file)))?;
    // The file as the list names it, under the project path `repos()` gives.
    let real = repo.join(&rel);
    let notes: Vec<CodeNote> = text.lines().enumerate().filter_map(|(i, l)| parse::parse_code_note(&format!("{rel}:{}:{l}", i + 1))).collect();
    let same = |n: &CodeNote| parse::fingerprint(&n.text) == mark;
    let note = notes.iter().find(|n| n.line == line && same(n)).or_else(|| {
        let moved: Vec<&CodeNote> = notes.iter().filter(|n| same(n)).collect();
        if moved.len() == 1 { Some(moved[0]) } else { None }
    });
    match note {
        Some(n) => Ok((repo, real, text, n.clone())),
        None => Err(anyhow!("{} changed since it was read: line {line} no longer holds this comment. Reload and try again.", util::tilde(&real))),
    }
}

fn issue_parts(id: &str) -> Result<(String, String)> {
    let c = ISSUE_ID.captures(id).ok_or_else(|| anyhow!("that is not an issue MacBolt listed: {id}"))?;
    Ok((c[1].to_string(), c[2].to_string()))
}

fn get_issue(id: &str) -> Result<Value> {
    let (slug, number) = issue_parts(id)?;
    if !util::has_tool("gh") {
        return Ok(json!({ "available": false, "reason": "GitHub's gh tool is not installed", "fix": "brew install gh" }));
    }
    let fields = "number,title,body,state,url,labels,assignees,author,createdAt,updatedAt,closedAt,milestone,comments";
    let out = util::run("gh", &["issue", "view", &number, "-R", &slug, "--json", fields], None, 12)?;
    if !out.ok {
        return Ok(json!({ "available": false, "reason": format!("GitHub did not return {slug}#{number}: {}", out.stderr.lines().next().unwrap_or("no message")), "fix": "gh auth status" }));
    }
    let v: Value = serde_json::from_str(&out.stdout).context("gh issue view did not print JSON")?;
    let repos = source::repos();
    let remotes = github_remotes(&repos);
    let local = remotes.get(&slug.to_lowercase());
    let title = v["title"].as_str().unwrap_or("").to_string();
    let labels: Vec<String> = v["labels"].as_array().map(|l| l.iter().filter_map(|x| x["name"].as_str().map(String::from)).collect()).unwrap_or_default();
    let mut per_day: std::collections::BTreeMap<String, u32> = Default::default();
    let mut comments = Vec::new();
    if let Some(day) = v["createdAt"].as_str().and_then(|d| local_day(d, &chrono::Local)) {
        *per_day.entry(day).or_default() += 1;
    }
    for c in v["comments"].as_array().cloned().unwrap_or_default() {
        if let Some(day) = c["createdAt"].as_str().and_then(|d| local_day(d, &chrono::Local)) {
            *per_day.entry(day).or_default() += 1;
        }
        let body = c["body"].as_str().unwrap_or("");
        comments.push(json!({
            "author": c["author"]["login"],
            "when": c["createdAt"],
            "text": parse::plain(body.lines().find(|l| !l.trim().is_empty()).unwrap_or("")).chars().take(240).collect::<String>(),
            "url": c["url"],
        }));
    }
    let item = json!({
        "id": id,
        "text": title,
        "kind": "issue",
        "done": v["state"].as_str().map(|s| s != "OPEN").unwrap_or(false),
        "status": v["state"].as_str().unwrap_or("OPEN").to_lowercase(),
        "project": local.map(|p| p.to_string_lossy().to_string()),
        "projectName": local.map(|p| source::name_of(p)).unwrap_or_else(|| slug.rsplit('/').next().unwrap_or(&slug).to_string()),
        "repo": slug,
        "number": v["number"],
        "path": Value::Null,
        "file": Value::Null,
        "rel": Value::Null,
        "line": Value::Null,
        "source": format!("{slug}#{number}"),
        "section": labels.join(", "),
        "priority": issue_priority(&labels, &title),
        "due": issue_due(&title),
        "owner": v["assignees"].as_array().and_then(|a| a.first()).and_then(|a| a["login"].as_str()),
        "author": v["author"]["login"],
        "milestone": v["milestone"]["title"],
        "blockedBy": parse::blocked_by(&title),
        "suggested": "open",
        "url": v["url"],
        "age": v["createdAt"],
        "modified": v["updatedAt"],
    });
    let body: String = v["body"].as_str().unwrap_or("").chars().take(20_000).collect();
    Ok(json!({
        "available": true,
        "item": item,
        "context": { "text": body, "startLine": 1, "endLine": body.lines().count(), "truncated": false, "totalLines": body.lines().count() },
        "comments": comments,
        "siblings": [],
        "history": { "tracked": true, "commits": [], "days": per_day.into_iter().map(|(day, n)| json!({ "day": day, "events": n })).collect::<Vec<_>>(), "command": format!("gh issue view {number} -R {slug}") },
        "lineChange": Value::Null,
    }))
}

pub fn get(args: &Value) -> Result<Value> {
    let id: String = util::arg(args, "id")?;
    if id.starts_with("issue:") {
        return get_issue(&id);
    }
    if let Some(rest) = id.strip_prefix("task:") {
        let found = source::locate(rest, Want::Tasks)?;
        let item = found.item();
        let modified = source::modified_iso(&found.file);
        let as_row = |i: &parse::Item| {
            let mut v = source::item_json(&found.repo, &found.file, i, modified.as_deref());
            v["id"] = json!(format!("task:{}", source::item_id(&found.file, i)));
            v["kind"] = json!("task");
            v["suggested"] = json!(if i.kind == Kind::Checkbox && !i.done { "complete" } else { "open" });
            v
        };
        let siblings: Vec<Value> = found.items.iter().filter(|i| i.kind == Kind::Checkbox && i.section == item.section && i.section_line == item.section_line).map(&as_row).collect();
        let blame = source::line_blame(&found.repo, &found.file, item.line);
        let mut row = as_row(item);
        row["age"] = blame["when"].clone();
        return Ok(json!({
            "available": true,
            "item": row,
            "siblings": siblings,
            "comments": [],
            "context": source::section_text(&found.text, item),
            "history": source::file_history(&found.repo, &found.file),
            "lineChange": blame,
        }));
    }
    if let Some(rest) = id.strip_prefix("code:") {
        let (repo, file, text, note) = locate_code(rest)?;
        let lines: Vec<&str> = text.lines().collect();
        let rel = file.strip_prefix(&repo).unwrap_or(&file).to_string_lossy().to_string();
        let siblings: Vec<Value> = lines.iter().enumerate().filter_map(|(i, l)| parse::parse_code_note(&format!("{rel}:{}:{l}", i + 1))).map(|n| code_json(&repo, &n)).collect();
        let blame = source::line_blame(&repo, &file, note.line);
        let mut row = code_json(&repo, &note);
        row["age"] = blame["when"].clone();
        row["modified"] = source::modified_iso(&file).map(Value::from).unwrap_or(Value::Null);
        return Ok(json!({
            "available": true,
            "item": row,
            "siblings": siblings,
            "comments": [],
            "context": source::window(&lines, note.line.saturating_sub(20).max(1), note.line + 20, note.line, 60, 300),
            "history": source::file_history(&repo, &file),
            "lineChange": blame,
        }));
    }
    Err(anyhow!("that is not a to-do MacBolt listed: {id}"))
}

/// The task file a new to-do goes into: the project's `TODO.md` (any letter case), else a new `TODO.md`.
pub fn todo_file(repo: &Path) -> (PathBuf, bool) {
    if let Ok(entries) = std::fs::read_dir(repo) {
        let mut names: Vec<String> = entries.filter_map(|e| e.ok()).map(|e| e.file_name().to_string_lossy().to_string()).filter(|n| n.eq_ignore_ascii_case("todo.md")).collect();
        names.sort();
        if let Some(n) = names.first() {
            return (repo.join(n), true);
        }
    }
    (repo.join("TODO.md"), false)
}

/// The file's text with one more unchecked box at the end.
pub fn with_todo(existing: Option<&str>, text: &str) -> String {
    match existing {
        None => format!("# To-do\n\n- [ ] {text}\n"),
        Some(old) if old.trim().is_empty() => format!("# To-do\n\n- [ ] {text}\n"),
        Some(old) => format!("{}{}- [ ] {text}\n", old, if old.ends_with('\n') { "" } else { "\n" }),
    }
}

/// True for a real file, or for nothing there yet.
fn plain_or_new(file: &Path) -> bool {
    std::fs::symlink_metadata(file).map(|m| m.is_file()).unwrap_or(true)
}

pub fn add(args: &Value) -> Result<Value> {
    let project: String = util::arg(args, "project")?;
    let text: String = util::arg(args, "text")?;
    let text = text.trim().to_string();
    if text.is_empty() {
        return Err(anyhow!("Write what needs doing first."));
    }
    if text.contains('\n') || text.contains('\r') || text.chars().count() > 300 {
        return Err(anyhow!("A to-do is one line of at most 300 characters."));
    }
    let wanted = util::expand(&project).canonicalize().map_err(|_| anyhow!("{project} is not a folder"))?;
    let repo = source::repos().into_iter().find(|r| r.canonicalize().map(|c| c == wanted).unwrap_or(false)).ok_or_else(|| anyhow!("{project} is not one of your projects"))?;
    let (file, exists) = todo_file(&repo);
    // A link could lead to a file elsewhere, whose text would then be copied into this project.
    if !plain_or_new(&file) {
        return Err(anyhow!("{} is a link or a folder, so MacBolt does not write to it.", util::tilde(&file)));
    }
    let shown = util::tilde(&file);
    let line = format!("- [ ] {text}");
    let preview = util::Preview {
        effect: if exists { format!("Adds one line to the end of {shown}. Nothing is committed.") } else { format!("Creates {shown} with this to-do in it. Nothing is committed.") },
        command: format!("printf '%s\\n' {} >> {}", util::shell_quote(&line), util::shell_quote(&file.to_string_lossy())),
        cwd: Some(util::tilde(&repo)),
        destructive: false,
    };
    if let Some(v) = util::guard(args, &preview) {
        return Ok(v);
    }
    let old = if exists { Some(std::fs::read_to_string(&file).with_context(|| format!("could not read {shown}"))?) } else { None };
    let new = with_todo(old.as_deref(), &text);
    util::write_keeping_mode(&file, new.as_bytes())?;
    Ok(util::done(&format!("Added to {shown}"), None))
}

pub fn complete(args: &Value) -> Result<Value> {
    let id: String = util::arg(args, "id")?;
    if let Some(rest) = id.strip_prefix("task:") {
        return plan::set_box(args, rest, true, Want::Tasks);
    }
    if id.starts_with("code:") {
        return Err(anyhow!("A code comment is done when the comment is removed from the code. Open the file to do that."));
    }
    let (slug, number) = issue_parts(&id)?;
    let argv = ["issue", "close", number.as_str(), "-R", slug.as_str()];
    let preview = util::Preview {
        effect: format!("Closes issue #{number} in {slug} on GitHub, for everyone who can see it."),
        command: util::shell_line("gh", &argv),
        cwd: None,
        destructive: true,
    };
    if let Some(v) = util::guard(args, &preview) {
        return Ok(v);
    }
    let out = util::run("gh", &argv, None, 30)?;
    let _ = std::fs::remove_file(cache_file());
    Ok(util::done(&if out.ok { format!("Closed {slug}#{number}") } else { format!("GitHub did not close {slug}#{number}") }, Some(&out)))
}

/// The address of one comment on the issue, when `url` is one `todos.get` listed for it: the issue's own page
/// with a `#issuecomment-<digits>` anchor. Anything else is refused.
fn comment_url(slug: &str, number: &str, url: &str) -> Option<String> {
    let base = format!("https://github.com/{slug}/issues/{number}#issuecomment-");
    let anchor = url.strip_prefix(base.as_str())?;
    (!anchor.is_empty() && anchor.chars().all(|c| c.is_ascii_digit())).then(|| url.to_string())
}

pub fn open(args: &Value) -> Result<Value> {
    let id: String = util::arg(args, "id")?;
    if id.starts_with("issue:") {
        let (slug, number) = issue_parts(&id)?;
        if let Some(url) = util::arg_opt::<String>(args, "url") {
            let url = comment_url(&slug, &number, &url).ok_or_else(|| anyhow!("that is not a comment on {slug}#{number} MacBolt listed"))?;
            return source::open_page(args, &url, &format!("the comment on {slug}#{number}"));
        }
        return source::open_page(args, &format!("https://github.com/{slug}/issues/{number}"), &format!("{slug}#{number}"));
    }
    if let Some(rest) = id.strip_prefix("task:") {
        let found = source::locate(rest, Want::Tasks)?;
        return util::open_in_editor(args, &found.file, Some(found.item().line));
    }
    if let Some(rest) = id.strip_prefix("code:") {
        let (_, file, _, note) = locate_code(rest)?;
        return util::open_in_editor(args, &file, Some(note.line));
    }
    Err(anyhow!("that is not a to-do MacBolt listed: {id}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_github_remotes_from_git_config() {
        let config = "[remote \"origin\"]\n\turl = https://github.com/Owner/My-Repo.git\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n[remote \"up\"]\n\turl = git@github.com:other/thing\n[remote \"x\"]\n\turl = https://gitlab.com/a/b.git\n";
        assert_eq!(remote_slugs(config), vec!["owner/my-repo", "other/thing"]);
    }

    #[test]
    fn code_the_operator_did_not_write_is_skipped() {
        assert!(skip_path("tools/graph-view/vendor/codemirror/codemirror.js"));
        assert!(skip_path(".cursor/skills/impeccable/scripts/live.js"));
        assert!(skip_path("skills/impeccable/scripts/live.js"));
        assert!(!skip_path("src/main/agent-messaging.ts"));
        assert!(!skip_path(".github/workflows/ci.yml"));
        assert!(!skip_path("build.rs"));
    }

    #[test]
    fn issues_become_rows_tied_to_the_local_project() {
        let issue = json!({
            "number": 15, "title": "P1 Index the components by 2027-01-10", "url": "https://github.com/owner/design-system/issues/15",
            "repository": { "name": "design-system", "nameWithOwner": "Owner/design-system" },
            "labels": [{ "name": "bug" }], "createdAt": "2026-11-15T16:08:24Z", "updatedAt": "2026-11-16T10:00:00Z",
            "assignees": [{ "login": "owner" }], "commentsCount": 2
        });
        let mut remotes = HashMap::new();
        remotes.insert("owner/design-system".to_string(), PathBuf::from("/p/design-system"));
        let row = issue_json(&issue, &remotes).unwrap();
        assert_eq!(row["id"], "issue:Owner/design-system#15");
        assert_eq!(row["project"], "/p/design-system");
        assert_eq!(row["priority"], "P1");
        assert_eq!(row["due"], "2027-01-10");
        assert_eq!(row["owner"], "owner");
        let elsewhere = issue_json(&issue, &HashMap::new()).unwrap();
        assert!(elsewhere["project"].is_null());
        assert_eq!(elsewhere["projectName"], "design-system");
    }

    #[test]
    fn issue_priority_comes_from_labels_as_written() {
        let l = |xs: &[&str]| xs.iter().map(|x| x.to_string()).collect::<Vec<_>>();
        assert_eq!(issue_priority(&l(&["audit:maturity", "priority:high"]), "x").as_deref(), Some("High"));
        assert_eq!(issue_priority(&l(&["priority:medium"]), "x").as_deref(), Some("P2"));
        assert_eq!(issue_priority(&l(&["Priority: Low"]), "x").as_deref(), Some("P3"));
        assert_eq!(issue_priority(&l(&["priority/critical"]), "x").as_deref(), Some("Urgent"));
        assert_eq!(issue_priority(&l(&["priority:p1"]), "x").as_deref(), Some("P1"));
        assert_eq!(issue_priority(&l(&["high priority"]), "x").as_deref(), Some("High"));
        assert_eq!(issue_priority(&l(&["P0"]), "x").as_deref(), Some("P0"));
        assert_eq!(issue_priority(&l(&["highlight"]), "x"), None);
        assert_eq!(issue_priority(&l(&["bug"]), "P1 fix it").as_deref(), Some("P1"));
        let issue = json!({ "number": 1, "title": "t", "repository": { "nameWithOwner": "o/r" }, "labels": [{ "name": "priority:high" }] });
        assert_eq!(issue_json(&issue, &HashMap::new()).unwrap()["priority"], "High");
    }

    #[test]
    fn only_tracked_source_files_can_be_read_by_id() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let git = |args: &[&str]| assert!(util::run("git", args, Some(root), 10).unwrap().ok, "git {args:?}");
        git(&["init", "-q"]);
        std::fs::create_dir_all(root.join("src")).unwrap();
        std::fs::create_dir_all(root.join("vendor")).unwrap();
        std::fs::write(root.join("src/a.rs"), "// TODO tracked\n").unwrap();
        std::fs::write(root.join("vendor/b.rs"), "// TODO vendored\n").unwrap();
        std::fs::write(root.join("notes.txt"), "# TODO not a searched type\n").unwrap();
        std::fs::write(root.join("src/c.rs"), "// TODO untracked\n").unwrap();
        std::fs::write(root.join(".env"), "# TODO rotate\nAPI_KEY=x\n").unwrap();
        git(&["add", "src/a.rs", "vendor/b.rs", "notes.txt"]);
        assert!(listable_source(root, "src/a.rs"));
        assert!(!listable_source(root, "vendor/b.rs"));
        assert!(!listable_source(root, "notes.txt"));
        assert!(!listable_source(root, "src/c.rs"));
        assert!(!listable_source(root, ".env"));
        assert!(!listable_source(root, ""));
    }

    #[test]
    fn issue_activity_falls_on_the_local_day() {
        let mst = chrono::FixedOffset::west_opt(7 * 3600).unwrap();
        assert_eq!(local_day("2026-12-25T05:00:00Z", &mst).as_deref(), Some("2026-12-24"));
        assert_eq!(local_day("2026-12-25T08:00:00Z", &mst).as_deref(), Some("2026-12-25"));
        assert_eq!(local_day("not a time", &mst), None);
    }

    #[test]
    fn issue_ids_are_checked_before_gh_sees_them() {
        assert_eq!(issue_parts("issue:klappe/repo.name#42").unwrap(), ("klappe/repo.name".to_string(), "42".to_string()));
        assert!(issue_parts("issue:klappe/repo#42 --delete").is_err());
        assert!(issue_parts("issue:-R/evil#1").is_err());
        assert!(issue_parts("issue:a/b/c#1").is_err());
    }

    #[test]
    fn a_linked_to_do_file_is_not_written() {
        let dir = tempfile::tempdir().unwrap();
        let (real, link) = (dir.path().join("TODO.md"), dir.path().join("link.md"));
        std::fs::write(&real, "x").unwrap();
        std::os::unix::fs::symlink(&real, &link).unwrap();
        assert!(plain_or_new(&real) && plain_or_new(&dir.path().join("new.md")) && !plain_or_new(&link));
    }

    #[test]
    fn a_new_to_do_is_appended_or_starts_the_file() {
        assert_eq!(with_todo(None, "Call the bank"), "# To-do\n\n- [ ] Call the bank\n");
        assert_eq!(with_todo(Some("# To-do\n\n- [x] Old"), "New"), "# To-do\n\n- [x] Old\n- [ ] New\n");
        assert_eq!(with_todo(Some("- [ ] Old\n"), "New"), "- [ ] Old\n- [ ] New\n");
    }

    #[test]
    fn completing_a_code_comment_is_refused_with_the_reason() {
        let e = complete(&json!({ "id": "code:/x/a.rs:3:00000000", "confirm": true })).unwrap_err();
        assert!(e.to_string().contains("removed from the code"));
    }

    #[test]
    fn the_code_comment_cap_is_lifted_only_on_request_and_stays_bounded() {
        assert_eq!(code_cap(false), CODE_CAP);
        assert_eq!(code_cap(true), CODE_CAP_ALL);
        assert!(CODE_CAP_ALL > CODE_CAP && CODE_CAP_ALL <= 1000);
    }

    #[test]
    fn a_comment_opens_only_at_its_own_issue() {
        assert_eq!(comment_url("o/r", "7", "https://github.com/o/r/issues/7#issuecomment-123").as_deref(), Some("https://github.com/o/r/issues/7#issuecomment-123"));
        assert!(comment_url("o/r", "7", "https://github.com/o/r/issues/8#issuecomment-123").is_none());
        assert!(comment_url("o/r", "7", "https://github.com/o/r/issues/7#issuecomment-").is_none());
        assert!(comment_url("o/r", "7", "https://evil.example/o/r/issues/7#issuecomment-1").is_none());
        let ok = open(&json!({ "id": "issue:o/r#7", "url": "https://github.com/o/r/issues/7#issuecomment-123" })).unwrap();
        assert_eq!(ok["preview"]["command"], "open 'https://github.com/o/r/issues/7#issuecomment-123'");
        assert!(open(&json!({ "id": "issue:o/r#7", "url": "https://github.com/o/r/issues/7#x" })).is_err());
    }

    #[test]
    fn refreshing_issues_previews_the_gh_command_and_is_not_destructive() {
        let p = refresh_preview();
        assert!(!p.destructive);
        assert!(p.command.starts_with("gh search issues --assignee=@me --state=open --limit 100 --json "));
        assert!(p.cwd.is_none());
        // Without confirmation the command is only shown; without the tool, the answer says how to get it.
        match refresh(&json!({})) {
            Ok(v) => {
                assert_eq!(v["preview"]["command"], p.command);
                assert!(v.get("done").is_none());
            }
            Err(e) => assert!(e.to_string().contains("brew install gh")),
        }
    }

    #[test]
    fn closing_an_issue_previews_as_destructive_and_runs_nothing_unconfirmed() {
        let v = complete(&json!({ "id": "issue:owner/repo#7" })).unwrap();
        assert_eq!(v["preview"]["destructive"], true);
        assert_eq!(v["preview"]["command"], "gh issue close 7 -R owner/repo");
        assert!(v.get("done").is_none());
    }
}
