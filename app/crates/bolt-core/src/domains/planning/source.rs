//! Where plan and task files live, how an item is named, and the one way a file is edited.

use super::parse::{self, Item, Kind};
use crate::util;
use anyhow::{anyhow, Context, Result};
use chrono::{DateTime, Local, NaiveDate, Utc};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

/// Folder names never searched for plan or task files.
const SKIP_DIRS: &[&str] = &[
    "node_modules", "target", "dist", "build", "vendor", "archive", "_archive", "archived", "out", "coverage", "third_party", "Pods", "venv", "__pycache__",
];
/// The newest files kept from a `plans/` or `tasks/` folder of one project.
pub const FOLDER_CAP: usize = 25;
/// The cap when the person asks for every file of a folder (`plan.list {allFiles: true}`): still bounded.
pub const FOLDER_CAP_ALL: usize = 400;
/// Files larger than this are not plan files a person reads.
const MAX_BYTES: u64 = 600_000;

pub fn today() -> NaiveDate {
    Local::now().date_naive()
}

pub fn name_of(path: &Path) -> String {
    path.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default()
}

/// The operator's projects, without the extra checkouts (linked worktrees) of a project:
/// those repeat the same plan files once per branch.
pub fn repos() -> Vec<PathBuf> {
    util::find_repos().into_iter().filter(|p| p.join(".git").is_dir()).collect()
}

/// The project a path from the page belongs to, when it is one of the operator's.
/// The path is canonical.
pub fn project_of(path: &Path) -> Option<PathBuf> {
    project_of_listed(path).map(|(_, real)| real)
}

/// The project a path belongs to, as `(listed, canonical)`: the path `repos()` gives it, which the lists use
/// in ids and links, and its canonical form, for checking that a path is inside it.
pub fn project_of_listed(path: &Path) -> Option<(PathBuf, PathBuf)> {
    let real = path.canonicalize().ok()?;
    let mut best: Option<(PathBuf, PathBuf)> = None;
    for repo in repos() {
        let Ok(rc) = repo.canonicalize() else { continue };
        if real.starts_with(&rc) && best.as_ref().map(|b| rc.components().count() > b.1.components().count()).unwrap_or(true) {
            best = Some((repo, rc));
        }
    }
    best
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Want {
    Plans,
    Tasks,
}

fn is_plan_name(lower: &str) -> bool {
    lower == "plan.md" || lower == "roadmap.md" || (lower.ends_with("-plan.md") && lower.len() > "-plan.md".len())
}

fn is_task_name(lower: &str) -> bool {
    lower == "todo.md" || lower == "todos.md" || lower == "tasks.md"
}

/// What the search of one project found.
#[derive(Debug, Default, Clone)]
pub struct Found {
    pub files: Vec<PathBuf>,
    /// Files in a plans or tasks folder left out because the folder holds more than the cap.
    pub skipped: usize,
}

/// Plan files (`PLAN.md`, `ROADMAP.md`, `*-plan.md`, `plans/**/*.md`, `docs/plans/**/*.md`) or task files
/// (`TODO.md`, `TASKS.md`, `tasks/*.md`) of one project, at most three folders deep.
pub fn find_files(repo: &Path, want: Want) -> Found {
    find_files_capped(repo, want, FOLDER_CAP)
}

/// `find_files` with the folder cap chosen by the caller: the newest `cap` files of a plans or tasks folder are kept.
pub fn find_files_capped(repo: &Path, want: Want, cap: usize) -> Found {
    let folder = match want {
        Want::Plans => "plans",
        Want::Tasks => "tasks",
    };
    let mut named: Vec<PathBuf> = Vec::new();
    let mut in_folder: Vec<(std::time::SystemTime, PathBuf)> = Vec::new();
    let mut it = walkdir::WalkDir::new(repo).max_depth(6).follow_links(false).into_iter();
    while let Some(entry) = it.next() {
        let Ok(entry) = entry else { continue };
        let name = entry.file_name().to_string_lossy().to_string();
        let inside = entry.path().strip_prefix(repo).ok().map(|rel| rel.components().any(|c| c.as_os_str() == folder)).unwrap_or(false);
        if entry.file_type().is_dir() {
            if entry.depth() == 0 {
                continue;
            }
            let too_deep = !inside && entry.depth() >= 3;
            let nested_repo = entry.path().join(".git").exists();
            if name.starts_with('.') || SKIP_DIRS.contains(&name.as_str()) || too_deep || nested_repo {
                it.skip_current_dir();
            }
            continue;
        }
        if !entry.file_type().is_file() {
            continue;
        }
        let lower = name.to_lowercase();
        if !lower.ends_with(".md") {
            continue;
        }
        let Ok(meta) = entry.metadata() else { continue };
        if meta.len() > MAX_BYTES || meta.len() == 0 {
            continue;
        }
        let by_name = match want {
            Want::Plans => is_plan_name(&lower),
            Want::Tasks => is_task_name(&lower),
        };
        if by_name {
            if named.len() < 60 {
                named.push(entry.path().to_path_buf());
            }
        } else if inside {
            in_folder.push((meta.modified().unwrap_or(std::time::UNIX_EPOCH), entry.path().to_path_buf()));
        }
    }
    in_folder.sort_by(|a, b| b.0.cmp(&a.0).then(a.1.cmp(&b.1)));
    let skipped = in_folder.len().saturating_sub(cap);
    named.extend(in_folder.into_iter().take(cap).map(|(_, p)| p));
    named.sort();
    named.dedup();
    Found { files: named, skipped }
}

pub fn modified_iso(path: &Path) -> Option<String> {
    let t = std::fs::metadata(path).ok()?.modified().ok()?;
    Some(DateTime::<Utc>::from(t).to_rfc3339_opts(chrono::SecondsFormat::Secs, true))
}

/// `<file>:<line>:<fingerprint>`. The fingerprint is of the item's words.
pub fn item_id(file: &Path, item: &Item) -> String {
    format!("{}:{}:{}", file.display(), item.line, parse::fingerprint(&item.text))
}

/// The parts of an id made by `item_id`.
pub fn split_id(id: &str) -> Result<(PathBuf, usize, String)> {
    let mut parts = id.rsplitn(3, ':');
    let mark = parts.next().unwrap_or("");
    let line = parts.next().and_then(|l| l.parse::<usize>().ok());
    let file = parts.next().unwrap_or("");
    match line {
        Some(line) if line > 0 && file.starts_with('/') && mark.len() == 8 && mark.chars().all(|c| c.is_ascii_hexdigit()) => {
            Ok((PathBuf::from(file), line, mark.to_string()))
        }
        _ => Err(anyhow!("that is not an item MacBolt listed: {id}")),
    }
}

/// An item found again in its file, with the project it belongs to.
pub struct Located {
    pub repo: PathBuf,
    pub file: PathBuf,
    pub text: String,
    pub items: Vec<Item>,
    /// Index into `items`.
    pub at: usize,
}

impl Located {
    pub fn item(&self) -> &Item {
        &self.items[self.at]
    }
}

/// The widest cap a list can be asked for: `plan.list {allFiles: true}` lifts the plan cap, and every row
/// it lists must resolve; no list shows task files past the usual cap, so a task id reaches no further.
pub fn listable_cap(want: Want) -> usize {
    match want {
        Want::Plans => FOLDER_CAP_ALL,
        Want::Tasks => FOLDER_CAP,
    }
}

/// Finds the item an id names. The file must be a plan or task file of one of the operator's projects
/// (one a list can show), and the line must still say what it said when it was listed (or have moved,
/// unchanged, to one other line).
pub fn locate(id: &str, want: Want) -> Result<Located> {
    let (file, line, mark) = split_id(id)?;
    let (repo, _) = project_of_listed(&file).ok_or_else(|| anyhow!("{} is not inside one of your projects", util::tilde(&file)))?;
    let real = file.canonicalize().with_context(|| format!("{} is gone", util::tilde(&file)))?;
    // The file as the list names it (under the project path `repos()` gives), so ids and links agree with the row.
    let Some(listed) = find_files_capped(&repo, want, listable_cap(want)).files.into_iter().find(|f| f.canonicalize().map(|c| c == real).unwrap_or(false)) else {
        return Err(anyhow!("{} is not a {} file MacBolt reads", util::tilde(&file), if want == Want::Plans { "plan" } else { "task" }));
    };
    let text = std::fs::read_to_string(&real).with_context(|| format!("could not read {}", util::tilde(&real)))?;
    let items = parse::parse_plan(&text, today());
    let same = |i: &Item| parse::fingerprint(&i.text) == mark;
    let at = match items.iter().position(|i| i.line == line && same(i)) {
        Some(at) => at,
        None => {
            let moved: Vec<usize> = items.iter().enumerate().filter(|(_, i)| same(i)).map(|(k, _)| k).collect();
            if moved.len() == 1 {
                moved[0]
            } else {
                return Err(anyhow!("{} changed since it was read: line {line} no longer holds this item. Reload and try again.", util::tilde(&real)));
            }
        }
    };
    Ok(Located { repo, file: listed, text, items, at })
}

/// Replaces one line of a file, only if it still reads exactly `expect`. Keeps the file's line endings
/// and permissions, and swaps the file in one step.
pub fn replace_line(path: &Path, line: usize, expect: &str, new: &str) -> Result<()> {
    let text = std::fs::read_to_string(path).with_context(|| format!("could not read {}", path.display()))?;
    let mut out = String::with_capacity(text.len() + 8);
    let mut found = false;
    for (i, raw) in text.split_inclusive('\n').enumerate() {
        if i + 1 == line {
            let body = raw.trim_end_matches('\n').trim_end_matches('\r');
            if body != expect {
                return Err(anyhow!("line {line} of {} changed since it was read; nothing was written", path.display()));
            }
            out.push_str(new);
            out.push_str(&raw[body.len()..]);
            found = true;
        } else {
            out.push_str(raw);
        }
    }
    if !found {
        return Err(anyhow!("{} has no line {line}; nothing was written", path.display()));
    }
    util::write_keeping_mode(path, out.as_bytes())
}

/// The raw line `line` (1-based) of `text`, without its line ending.
pub fn line_of(text: &str, line: usize) -> Option<&str> {
    text.lines().nth(line.checked_sub(1)?)
}

/// The markdown around an item: its whole section, or a window when the section is long.
pub fn section_text(text: &str, item: &Item) -> Value {
    let lines: Vec<&str> = text.lines().collect();
    let start = item.section_line.max(1);
    let level = lines.get(start - 1).map(|l| l.chars().take_while(|c| *c == '#').count()).filter(|n| *n > 0).unwrap_or(1);
    let mut end = lines.len();
    if item.section_line > 0 {
        let mut fenced = false;
        for (i, l) in lines.iter().enumerate().skip(start) {
            if l.trim_start().starts_with("```") {
                fenced = !fenced;
            }
            let hashes = l.chars().take_while(|c| *c == '#').count();
            if !fenced && hashes > 0 && hashes <= level && l.chars().nth(hashes) == Some(' ') {
                end = i;
                break;
            }
        }
    }
    window(&lines, start, end, item.line, 150, 400)
}

/// Lines `from..=to` around `line`, clipped to `max` lines; each line clipped to `width` characters.
pub fn window(lines: &[&str], start: usize, end: usize, line: usize, max: usize, width: usize) -> Value {
    let (mut a, mut b) = (start.max(1), end.min(lines.len()));
    let whole = b + 1 - a.min(b + 1);
    let truncated = whole > max;
    if truncated {
        a = a.max(line.saturating_sub(max / 2));
        b = b.min(a + max - 1);
    }
    let body: Vec<String> = lines
        .iter()
        .skip(a - 1)
        .take(b + 1 - a.min(b + 1))
        .map(|l| if l.chars().count() > width { format!("{}…", l.chars().take(width).collect::<String>()) } else { l.to_string() })
        .collect();
    json!({ "text": body.join("\n"), "startLine": a, "endLine": b, "truncated": truncated, "totalLines": lines.len() })
}

/// The file's commits (newest first) and how many landed on each day (oldest first), from `git log`.
pub fn file_history(repo: &Path, file: &Path) -> Value {
    let rel = file.strip_prefix(repo).unwrap_or(file).to_string_lossy().to_string();
    let out = util::run("git", &["log", "--follow", "-n", "300", "--date=short", "--format=%h%x09%ad%x09%an%x09%s", "--", &rel], Some(repo), 6);
    let Ok(out) = out else { return json!({ "tracked": false, "commits": [], "days": [] }) };
    let (commits, days) = parse_log(&out.stdout);
    json!({ "tracked": !commits.is_empty(), "commits": commits, "days": days, "command": format!("git log --follow -- {}", util::shell_quote(&rel)) })
}

/// Parses `git log --date=short --format=%h<tab>%ad<tab>%an<tab>%s`.
pub fn parse_log(stdout: &str) -> (Vec<Value>, Vec<Value>) {
    let mut commits = Vec::new();
    let mut per_day: BTreeMap<String, u32> = BTreeMap::new();
    for l in stdout.lines() {
        let p: Vec<&str> = l.splitn(4, '\t').collect();
        if p.len() < 4 || NaiveDate::parse_from_str(p[1], "%Y-%m-%d").is_err() {
            continue;
        }
        *per_day.entry(p[1].to_string()).or_default() += 1;
        commits.push(json!({ "hash": p[0], "day": p[1], "author": p[2], "subject": p[3] }));
    }
    let days = per_day.into_iter().map(|(day, n)| json!({ "day": day, "commits": n })).collect();
    (commits, days)
}

/// Who last changed one line and when, from `git blame`. `null` when the file is not tracked.
pub fn line_blame(repo: &Path, file: &Path, line: usize) -> Value {
    let rel = file.strip_prefix(repo).unwrap_or(file).to_string_lossy().to_string();
    let range = format!("{line},{line}");
    match util::run("git", &["blame", "--no-textconv", "-L", &range, "--porcelain", "--", &rel], Some(repo), 5) {
        Ok(out) if out.ok => parse_blame(&out.stdout),
        _ => Value::Null,
    }
}

/// Parses the porcelain output of `git blame` for one line.
pub fn parse_blame(stdout: &str) -> Value {
    let mut hash = "";
    let mut author = "";
    let mut time: Option<i64> = None;
    let mut summary = "";
    for (i, l) in stdout.lines().enumerate() {
        if i == 0 {
            hash = l.split(' ').next().unwrap_or("");
        } else if let Some(v) = l.strip_prefix("author ") {
            author = v;
        } else if let Some(v) = l.strip_prefix("author-time ") {
            time = v.trim().parse().ok();
        } else if let Some(v) = l.strip_prefix("summary ") {
            summary = v;
        }
    }
    if hash.is_empty() {
        return Value::Null;
    }
    if hash.chars().all(|c| c == '0') {
        return json!({ "committed": false, "author": "Not committed yet", "when": Value::Null, "hash": Value::Null, "subject": "This line is a change that is not committed" });
    }
    let when = time.and_then(|t| DateTime::<Utc>::from_timestamp(t, 0)).map(|d| d.to_rfc3339_opts(chrono::SecondsFormat::Secs, true));
    json!({ "committed": true, "author": author, "when": when, "hash": hash.chars().take(8).collect::<String>(), "subject": summary })
}

/// Opens a web address in the browser after the usual preview. `what` names it in the sentence.
pub fn open_page(args: &Value, url: &str, what: &str) -> Result<Value> {
    let preview = util::Preview { effect: format!("Opens {what} in your browser."), command: util::shell_line("open", &[url]), cwd: None, destructive: false };
    if let Some(v) = util::guard(args, &preview) {
        return Ok(v);
    }
    let out = util::open_with(url, None)?;
    Ok(util::done(&format!("Opened {what}"), Some(&out)))
}

/// The JSON every plan or task item shares. `project` is the full folder path.
pub fn item_json(repo: &Path, file: &Path, item: &Item, modified: Option<&str>) -> Value {
    let rel = file.strip_prefix(repo).unwrap_or(file).to_string_lossy().to_string();
    json!({
        "id": item_id(file, item),
        "text": item.text,
        "done": item.done,
        "status": item.status,
        "statusText": item.status_text,
        "written": item.kind.word(),
        "canTick": item.kind == Kind::Checkbox,
        "section": item.section,
        "project": repo.to_string_lossy(),
        "projectName": name_of(repo),
        "path": file.to_string_lossy(),
        "file": util::tilde(file),
        "rel": rel,
        "line": item.line,
        "source": format!("{rel}:{}", item.line),
        "order": item.order,
        "label": item.label,
        "owner": item.owner,
        "due": item.due,
        "blockedBy": item.blocked_by,
        "priority": item.priority,
        "note": item.note,
        "modified": modified,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ids_split_back_into_their_parts() {
        let (file, line, mark) = split_id("/Users/me/p/PLAN.md:12:0a1b2c3d").unwrap();
        assert_eq!(file, PathBuf::from("/Users/me/p/PLAN.md"));
        assert_eq!(line, 12);
        assert_eq!(mark, "0a1b2c3d");
        assert!(split_id("PLAN.md:12:0a1b2c3d").is_err());
        assert!(split_id("/p/PLAN.md:0:0a1b2c3d").is_err());
        assert!(split_id("/p/PLAN.md:3:nothex!!").is_err());
        assert!(split_id("/etc/passwd").is_err());
    }

    #[test]
    fn finds_plan_and_task_files_and_caps_folders() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        for f in ["PLAN.md", "docs/release-plan.md", "pkg/ROADMAP.md", "node_modules/x/PLAN.md", "TODO.md", "tasks/week.md", "docs/plans/a.md", "plans/deep/b.md", "README.md", ".hidden/PLAN.md"] {
            let p = root.join(f);
            std::fs::create_dir_all(p.parent().unwrap()).unwrap();
            std::fs::write(&p, "- [ ] x\n").unwrap();
        }
        let rel = |found: &Found| -> Vec<String> { found.files.iter().map(|f| f.strip_prefix(root).unwrap().to_string_lossy().to_string()).collect() };
        let plans = find_files(root, Want::Plans);
        assert_eq!(rel(&plans), vec!["PLAN.md", "docs/plans/a.md", "docs/release-plan.md", "pkg/ROADMAP.md", "plans/deep/b.md"]);
        let tasks = find_files(root, Want::Tasks);
        assert_eq!(rel(&tasks), vec!["TODO.md", "tasks/week.md"]);
        for n in 0..(FOLDER_CAP + 4) {
            std::fs::write(root.join(format!("plans/p{n}.md")), "1. step\n").unwrap();
        }
        let many = find_files(root, Want::Plans);
        assert_eq!(many.skipped, 6);
        let every = find_files_capped(root, Want::Plans, FOLDER_CAP_ALL);
        assert_eq!(every.skipped, 0);
        assert_eq!(every.files.len(), many.files.len() + 6);
    }

    #[test]
    fn replaces_one_line_only_when_it_still_matches() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("PLAN.md");
        std::fs::write(&file, "# Plan\r\n- [ ] One\r\n- [ ] Two\r\n").unwrap();
        replace_line(&file, 2, "- [ ] One", "- [x] One").unwrap();
        assert_eq!(std::fs::read_to_string(&file).unwrap(), "# Plan\r\n- [x] One\r\n- [ ] Two\r\n");
        assert!(replace_line(&file, 3, "- [ ] Changed", "- [x] Changed").is_err());
        assert!(replace_line(&file, 9, "x", "y").is_err());
        assert_eq!(std::fs::read_to_string(&file).unwrap(), "# Plan\r\n- [x] One\r\n- [ ] Two\r\n");
    }

    #[test]
    fn section_text_stops_at_the_next_heading_of_the_same_level() {
        let text = "# Plan\n## One\n- [ ] a\n### Sub\n- [ ] b\n## Two\n- [ ] c\n";
        let items = parse::parse_plan(text, today());
        let v = section_text(text, &items[0]);
        assert_eq!(v["startLine"], 2);
        assert_eq!(v["endLine"], 5);
        assert_eq!(v["text"], "## One\n- [ ] a\n### Sub\n- [ ] b");
    }

    #[test]
    fn reads_git_log_and_blame_output() {
        let (commits, days) = parse_log("abc1234\t2026-12-20\tKevin\tPlan: add steps\ndef5678\t2026-12-20\tKevin\tFix\n0123abc\t2026-12-18\tKevin\tStart\nnoise\n");
        assert_eq!(commits.len(), 3);
        assert_eq!(days, vec![json!({"day": "2026-12-18", "commits": 1}), json!({"day": "2026-12-20", "commits": 2})]);
        let b = parse_blame("abcdef0123456789 3 3 1\nauthor Kevin\nauthor-time 1766500000\nsummary Plan: add steps\n\t- [ ] x\n");
        assert_eq!(b["hash"], "abcdef01");
        assert_eq!(b["author"], "Kevin");
        assert_eq!(b["committed"], true);
        let fresh = parse_blame("0000000000000000000000000000000000000000 3 3 1\nauthor Not Committed Yet\n");
        assert_eq!(fresh["committed"], false);
    }
}
