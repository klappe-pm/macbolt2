//! calendar.*: every dated thing MacBolt can read: due dates, scheduled launchd jobs, GitHub milestones and dated releases.

use super::parse::{self, CalendarSpec, Kind};
use super::plan;
use super::source::{self, Want};
use super::todos;
use crate::util;
use anyhow::{anyhow, Result};
use chrono::{Duration, Local, NaiveDate};
use rayon::prelude::*;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};

/// How long the milestones answer from GitHub is reused.
const MILESTONES_TTL_SECS: i64 = 6 * 3600;

fn enc(id: &str) -> String {
    // The same characters JavaScript's encodeURIComponent leaves alone.
    let mut out = String::new();
    for b in id.bytes() {
        if b.is_ascii_alphanumeric() || b"-_.!~*'()".contains(&b) {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

fn in_window(day: &str, from: NaiveDate, to: NaiveDate) -> bool {
    NaiveDate::parse_from_str(day, "%Y-%m-%d").map(|d| d >= from && d <= to).unwrap_or(false)
}

fn launch_agents_dir() -> PathBuf {
    util::home().join("Library/LaunchAgents")
}

/// The job record on the Background jobs screen: `jobs.get` takes "user:<label>" for a job file of the person's own.
fn job_link(label: &str) -> String {
    format!("/jobs/{}", enc(&format!("user:{label}")))
}

/// The job file in `dir` whose Label (or file name) is `label`. Only files of that folder are ever returned.
fn job_file_in(dir: &Path, label: &str) -> Option<PathBuf> {
    let entries = std::fs::read_dir(dir).ok()?;
    let mut paths: Vec<PathBuf> = entries.filter_map(|e| e.ok()).map(|e| e.path()).filter(|p| p.extension().map(|x| x == "plist").unwrap_or(false)).collect();
    paths.sort();
    paths.into_iter().take(300).find(|path| {
        let stem = path.file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
        match plist::Value::from_file(path) {
            Ok(value) => job_schedule(&value, &stem).map(|(l, _)| l == label).unwrap_or(stem == label),
            Err(_) => stem == label,
        }
    })
}

fn spec_from(dict: &plist::Dictionary) -> CalendarSpec {
    let n = |key: &str| dict.get(key).and_then(|v| v.as_unsigned_integer().or_else(|| v.as_signed_integer().map(|i| i.max(0) as u64))).map(|v| v as u32);
    CalendarSpec { minute: n("Minute"), hour: n("Hour"), day: n("Day"), weekday: n("Weekday"), month: n("Month") }
}

/// The label and calendar schedule of one launchd job file. `None` when it has no `StartCalendarInterval`.
pub fn job_schedule(value: &plist::Value, fallback: &str) -> Option<(String, Vec<CalendarSpec>)> {
    let dict = value.as_dictionary()?;
    let label = dict.get("Label").and_then(|v| v.as_string()).unwrap_or(fallback).to_string();
    let specs: Vec<CalendarSpec> = match dict.get("StartCalendarInterval")? {
        plist::Value::Dictionary(d) => vec![spec_from(d)],
        plist::Value::Array(a) => a.iter().filter_map(|v| v.as_dictionary()).map(spec_from).collect(),
        _ => Vec::new(),
    };
    if specs.is_empty() { None } else { Some((label, specs)) }
}

/// Upcoming runs of the operator's own scheduled jobs, one row per job per day.
fn job_rows(to: NaiveDate) -> (Vec<Value>, Value) {
    let dir = launch_agents_dir();
    let now = Local::now().naive_local();
    let mut rows = Vec::new();
    let (mut files, mut scheduled) = (0, 0);
    if let Ok(entries) = std::fs::read_dir(&dir) {
        let mut paths: Vec<PathBuf> = entries.filter_map(|e| e.ok()).map(|e| e.path()).filter(|p| p.extension().map(|x| x == "plist").unwrap_or(false)).collect();
        paths.sort();
        for path in paths.into_iter().take(300) {
            files += 1;
            let Ok(value) = plist::Value::from_file(&path) else { continue };
            let stem = path.file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
            let Some((label, specs)) = job_schedule(&value, &stem) else { continue };
            scheduled += 1;
            let project = value
                .as_dictionary()
                .and_then(|d| d.get("WorkingDirectory"))
                .and_then(|v| v.as_string())
                .and_then(|w| source::project_of(Path::new(w)));
            for run in parse::run_days(&specs, now, to) {
                rows.push(json!({
                    "id": format!("job:{label}:{}", run.day),
                    "date": run.day.to_string(),
                    "time": run.first.format("%H:%M").to_string(),
                    "what": if run.runs > 1 { format!("{label} runs {} times", run.runs) } else { format!("{label} runs") },
                    "project": project.as_ref().map(|p| p.to_string_lossy().to_string()),
                    "projectName": project.as_ref().map(|p| source::name_of(p)),
                    "kind": "job",
                    "source": util::tilde(&path),
                    "to": job_link(&label),
                    "open": "Open job file",
                    "state": "scheduled",
                }));
            }
        }
    }
    let state = json!({
        "kind": "job",
        "label": "Scheduled jobs",
        "available": true,
        "count": rows.len(),
        "reads": util::tilde(&dir),
        "note": if files == 0 { format!("No job files in {}", util::tilde(&dir)) } else if scheduled == 0 { format!("{files} job files, none with a calendar schedule") } else { format!("{scheduled} of {files} job files have a calendar schedule") },
    });
    (rows, state)
}

fn release_rows(repos: &[PathBuf], from: NaiveDate, to: NaiveDate) -> (Vec<Value>, Value) {
    let today = source::today().to_string();
    let per_repo: Vec<(Vec<Value>, usize)> = repos
        .par_iter()
        .map(|repo| {
            let file = repo.join("CHANGELOG.md");
            let Ok(text) = std::fs::read_to_string(&file) else { return (Vec::new(), 0) };
            let rows = parse::parse_changelog(&text.chars().take(200_000).collect::<String>())
                .into_iter()
                .filter(|r| in_window(&r.date, from, to))
                .map(|r| {
                    json!({
                        "id": format!("release:{}:{}", file.display(), r.line),
                        "date": r.date,
                        "time": Value::Null,
                        "what": format!("{} {} {}", source::name_of(repo), r.version, if r.date.as_str() > today.as_str() { "is planned" } else { "was released" }),
                        "project": repo.to_string_lossy(),
                        "projectName": source::name_of(repo),
                        "kind": "release",
                        "source": format!("CHANGELOG.md:{}", r.line),
                        "to": format!("/projects/{}", enc(&repo.to_string_lossy())),
                        "open": "Open changelog",
                        "state": if r.date.as_str() > today.as_str() { "planned" } else { "released" },
                    })
                })
                .collect();
            (rows, 1)
        })
        .collect();
    let files: usize = per_repo.iter().map(|p| p.1).sum();
    let rows: Vec<Value> = per_repo.into_iter().flat_map(|p| p.0).collect();
    let state = json!({ "kind": "release", "label": "Releases", "available": true, "count": rows.len(), "reads": "CHANGELOG.md headings with a date", "note": format!("{files} changelogs read") });
    (rows, state)
}

/// The plan source's note: says how many plan files the capped read left out, so their dates are not missed silently.
fn plan_note(skipped: usize) -> String {
    match skipped {
        0 => "Dates written as due in plan items".to_string(),
        1 => "Dates written as due in plan items. 1 plan file was not read, so its dates are not here; open Plan to read every file".to_string(),
        n => format!("Dates written as due in plan items. {n} plan files were not read, so their dates are not here; open Plan to read every file"),
    }
}

/// Plan rows, to-do rows, and how many plan files the capped read left out.
fn due_rows(repos: &[PathBuf], from: NaiveDate, to: NaiveDate) -> (Vec<Value>, Vec<Value>, usize) {
    let today = source::today();
    let today_text = today.to_string();
    let state_of = |done: bool, due: &str| if done { "done" } else if due < today_text.as_str() { "overdue" } else { "due" };
    let (plan_files, skipped) = plan::read_all();
    let skipped: usize = skipped.iter().map(|s| s.1).sum();
    let mut plan_rows = Vec::new();
    for f in &plan_files {
        for item in &f.items {
            let Some(due) = &item.due else { continue };
            if !in_window(due, from, to) {
                continue;
            }
            let id = source::item_id(&f.file, item);
            plan_rows.push(json!({
                "id": format!("plan:{id}"),
                "date": due,
                "time": Value::Null,
                "what": item.text,
                "project": f.repo.to_string_lossy(),
                "projectName": source::name_of(&f.repo),
                "kind": "plan",
                "source": format!("{}:{}", f.file.strip_prefix(&f.repo).unwrap_or(&f.file).display(), item.line),
                "to": format!("/plan/{}", enc(&id)),
                "open": Value::Null,
                "state": state_of(item.done, due),
            }));
        }
    }
    let mut todo_rows: Vec<Value> = repos
        .par_iter()
        .flat_map(|repo| {
            let mut rows = Vec::new();
            for file in source::find_files(repo, Want::Tasks).files {
                let Ok(text) = std::fs::read_to_string(&file) else { continue };
                for item in parse::parse_plan(&text, today) {
                    let Some(due) = &item.due else { continue };
                    if item.kind != Kind::Checkbox || !in_window(due, from, to) {
                        continue;
                    }
                    let id = format!("task:{}", source::item_id(&file, &item));
                    rows.push(json!({
                        "id": format!("todo:{id}"),
                        "date": due,
                        "time": Value::Null,
                        "what": item.text,
                        "project": repo.to_string_lossy(),
                        "projectName": source::name_of(repo),
                        "kind": "todo",
                        "source": format!("{}:{}", file.strip_prefix(repo).unwrap_or(&file).display(), item.line),
                        "to": format!("/todos/{}", enc(&id)),
                        "open": Value::Null,
                        "state": state_of(item.done, due),
                    }));
                }
            }
            rows
        })
        .collect();
    // Issues are only read from the copy `todos.list` keeps, so the calendar never waits on GitHub.
    if let Ok(cached) = util::read_json::<Value>(&todos::cache_file()) {
        let remotes = todos::github_remotes(repos);
        for issue in cached["issues"].as_array().cloned().unwrap_or_default() {
            let Some(row) = todos::issue_json(&issue, &remotes) else { continue };
            let Some(due) = row["due"].as_str() else { continue };
            if !in_window(due, from, to) {
                continue;
            }
            let id = row["id"].as_str().unwrap_or("").to_string();
            todo_rows.push(json!({
                "id": format!("todo:{id}"),
                "date": due,
                "time": Value::Null,
                "what": row["text"],
                "project": row["project"],
                "projectName": row["projectName"],
                "kind": "todo",
                "source": row["source"],
                "to": format!("/todos/{}", enc(&id)),
                "open": Value::Null,
                "state": state_of(false, due),
            }));
        }
    }
    (plan_rows, todo_rows, skipped)
}

/// A stored UTC time as a clock on this Mac shows it.
fn clock(iso: &str) -> String {
    chrono::DateTime::parse_from_rfc3339(iso).map(|t| t.with_timezone(&chrono::Local).format("%H:%M on %-d %b").to_string()).unwrap_or_else(|_| "an unknown time".into())
}

fn milestones_cache() -> PathBuf {
    util::data_dir().join("cache/planning-github-milestones.json")
}

/// Open milestones with a due date, from the answer of the GraphQL query below.
pub fn milestone_rows(answer: &Value, remotes: &std::collections::HashMap<String, PathBuf>, from: NaiveDate, to: NaiveDate) -> Vec<Value> {
    let today = source::today().to_string();
    let mut rows = Vec::new();
    for repo in answer["data"]["viewer"]["repositories"]["nodes"].as_array().cloned().unwrap_or_default() {
        let Some(slug) = repo["nameWithOwner"].as_str() else { continue };
        let local = remotes.get(&slug.to_lowercase());
        for m in repo["milestones"]["nodes"].as_array().cloned().unwrap_or_default() {
            let Some(due) = m["dueOn"].as_str().map(|d| d.chars().take(10).collect::<String>()) else { continue };
            let Some(url) = m["url"].as_str().filter(|u| u.starts_with("https://github.com/")) else { continue };
            if !in_window(&due, from, to) {
                continue;
            }
            rows.push(json!({
                "id": format!("milestone:{url}"),
                "date": due,
                "time": Value::Null,
                "what": format!("Milestone {} is due", m["title"].as_str().unwrap_or("")),
                "project": local.map(|p| p.to_string_lossy().to_string()),
                "projectName": local.map(|p| source::name_of(p)).unwrap_or_else(|| slug.rsplit('/').next().unwrap_or(slug).to_string()),
                "kind": "milestone",
                "source": slug,
                "to": local.map(|p| format!("/projects/{}", enc(&p.to_string_lossy()))),
                "open": "Open on GitHub",
                "state": if due.as_str() < today.as_str() { "overdue" } else { "due" },
            }));
        }
    }
    rows
}

const MILESTONES_QUERY: &str = "query { viewer { repositories(first: 100, ownerAffiliations: OWNER, orderBy: {field: PUSHED_AT, direction: DESC}) { nodes { nameWithOwner milestones(first: 10, states: OPEN) { nodes { title dueOn url number } } } } } }";

/// Milestones from the saved answer, or from GitHub when `fetch` is set and the saved answer is old.
fn milestones(repos: &[PathBuf], from: NaiveDate, to: NaiveDate, fetch: bool, refresh: bool) -> (Vec<Value>, Value) {
    let state = |available: bool, count: usize, note: String, fix: Option<&str>| json!({ "kind": "milestone", "label": "GitHub milestones", "available": available, "count": count, "reads": "gh api graphql (open milestones of your repositories)", "note": note, "fix": fix });
    if !util::has_tool("gh") {
        return (Vec::new(), state(false, 0, "GitHub's gh tool is not installed".into(), Some("brew install gh")));
    }
    let remotes = todos::github_remotes(repos);
    let cached = util::read_json::<Value>(&milestones_cache()).ok();
    let age = cached.as_ref().and_then(|c| c["fetchedAt"].as_str()).and_then(|t| chrono::DateTime::parse_from_rfc3339(t).ok()).map(|t| (chrono::Utc::now() - t.with_timezone(&chrono::Utc)).num_seconds());
    let fresh = age.map(|a| a < MILESTONES_TTL_SECS).unwrap_or(false);
    if let Some(c) = cached.as_ref().filter(|_| fresh && !refresh || !fetch) {
        let rows = milestone_rows(&c["answer"], &remotes, from, to);
        let n = rows.len();
        return (rows, state(true, n, format!("Read from GitHub at {}", clock(c["fetchedAt"].as_str().unwrap_or(""))), None));
    }
    if !fetch {
        return (Vec::new(), state(true, 0, "Not read from GitHub yet".into(), None));
    }
    let query = format!("query={MILESTONES_QUERY}");
    match util::run("gh", &["api", "graphql", "-f", &query], None, 15) {
        Ok(out) if out.ok => {
            let answer: Value = serde_json::from_str(&out.stdout).unwrap_or(Value::Null);
            let fetched = chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, true);
            let _ = util::write_private(&milestones_cache(), json!({ "fetchedAt": fetched, "answer": answer }).to_string().as_bytes());
            let rows = milestone_rows(&answer, &remotes, from, to);
            let n = rows.len();
            (rows, state(true, n, format!("Read from GitHub at {}", clock(&fetched)), None))
        }
        Ok(out) => {
            let err = out.stderr.to_lowercase();
            if err.contains("gh auth login") || err.contains("not logged in") || err.contains("authentication") {
                (Vec::new(), state(false, 0, "gh is not signed in to GitHub".into(), Some("gh auth login")))
            } else {
                (Vec::new(), state(false, 0, format!("GitHub did not answer: {}", out.stderr.lines().next().unwrap_or("no message")), Some("Check the network, then reload")))
            }
        }
        Err(e) => (Vec::new(), state(false, 0, format!("GitHub did not answer: {e}"), Some("Check the network, then reload"))),
    }
}

fn window(args: &Value) -> (NaiveDate, NaiveDate, NaiveDate, i64) {
    let days = util::arg_opt::<i64>(args, "days").unwrap_or(30).clamp(1, 120);
    let today = source::today();
    (today - Duration::days(7), today + Duration::days(days), today, days)
}

fn sort_rows(rows: &mut [Value]) {
    rows.sort_by(|a, b| {
        let key = |v: &Value| (v["date"].as_str().unwrap_or("").to_string(), v["time"].as_str().unwrap_or("99:99").to_string(), v["what"].as_str().unwrap_or("").to_string());
        key(a).cmp(&key(b))
    });
}

/// What the to-do source can say about GitHub issues: they come from the copy `todos.list` kept, or not at all yet.
fn issues_note() -> String {
    match util::read_json::<Value>(&todos::cache_file()).ok().and_then(|c| c["fetchedAt"].as_str().map(|t| clock(t))) {
        Some(at) => format!("Assigned GitHub issues as read at {at}."),
        None => "GitHub issues not read yet: open To-dos to read them.".to_string(),
    }
}

pub fn list(args: &Value) -> Result<Value> {
    let (from, to, today, days) = window(args);
    let repos = source::repos();
    let ((plan_rows, todo_rows, plan_skipped), (release, release_state)) = rayon::join(|| due_rows(&repos, from, to), || release_rows(&repos, from, to));
    let (jobs, job_state) = job_rows(to);
    let (miles, mile_state) = milestones(&repos, from, to, false, false);
    let sources = vec![
        json!({ "kind": "plan", "label": "Plan due dates", "available": true, "count": plan_rows.len(), "reads": "plan files", "note": plan_note(plan_skipped) }),
        json!({ "kind": "todo", "label": "To-do due dates", "available": true, "count": todo_rows.len(), "reads": "task files and the kept GitHub answer", "note": format!("Dates written as due in task files. {}", issues_note()) }),
        job_state,
        mile_state,
        release_state,
    ];
    let mut items: Vec<Value> = Vec::new();
    items.extend(plan_rows);
    items.extend(todo_rows);
    items.extend(jobs);
    items.extend(miles);
    items.extend(release);
    sort_rows(&mut items);
    Ok(json!({ "from": from.to_string(), "to": to.to_string(), "today": today.to_string(), "days": days, "items": items, "sources": sources }))
}

/// Asks GitHub for milestones (slow, so it is its own command) and keeps the answer for `calendar.list`.
pub fn milestones_cmd(args: &Value) -> Result<Value> {
    let (from, to, today, days) = window(args);
    let repos = source::repos();
    let refresh = util::arg_opt::<bool>(args, "refresh").unwrap_or(false);
    let (mut items, state) = milestones(&repos, from, to, true, refresh);
    sort_rows(&mut items);
    Ok(json!({ "from": from.to_string(), "to": to.to_string(), "today": today.to_string(), "days": days, "items": items, "source": state }))
}

pub fn open(args: &Value) -> Result<Value> {
    let id: String = util::arg(args, "id")?;
    if let Some(url) = id.strip_prefix("milestone:") {
        let ok = url.starts_with("https://github.com/") && url.chars().all(|c| c.is_ascii_alphanumeric() || "/:._-%".contains(c));
        if !ok {
            return Err(anyhow!("that is not a GitHub milestone MacBolt listed"));
        }
        return source::open_page(args, url, "the milestone on GitHub");
    }
    if let Some(rest) = id.strip_prefix("job:") {
        // "job:<label>:<day>": the day is for the row; the file is found by its label, in the person's own LaunchAgents folder only.
        let (label, _day) = rest.rsplit_once(':').ok_or_else(|| anyhow!("that is not a scheduled job MacBolt listed"))?;
        let file = job_file_in(&launch_agents_dir(), label).ok_or_else(|| anyhow!("no job file in {} has the label {label}", util::tilde(&launch_agents_dir())))?;
        return util::open_in_editor(args, &file, None);
    }
    if let Some(rest) = id.strip_prefix("release:") {
        let (path, line) = rest.rsplit_once(':').ok_or_else(|| anyhow!("that is not a release MacBolt listed"))?;
        let file = Path::new(path);
        let repo = source::project_of(file).ok_or_else(|| anyhow!("{path} is not inside one of your projects"))?;
        let real = file.canonicalize()?;
        let line = line.parse::<usize>().ok().filter(|_| real == repo.join("CHANGELOG.md"));
        if line.is_none() {
            return Err(anyhow!("that is not a changelog MacBolt listed"));
        }
        return util::open_in_editor(args, &real, line);
    }
    Err(anyhow!("this calendar entry has no file or page to open"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_plan_source_says_how_many_files_were_left_out() {
        assert_eq!(plan_note(0), "Dates written as due in plan items");
        assert!(plan_note(1).contains("1 plan file was not read"));
        assert!(plan_note(314).contains("314 plan files were not read"));
    }

    #[test]
    fn reads_a_launchd_calendar_schedule() {
        let xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>dev.example.drift-report</string>
<key>StartCalendarInterval</key><array>
<dict><key>Hour</key><integer>6</integer><key>Minute</key><integer>0</integer></dict>
<dict><key>Weekday</key><integer>1</integer><key>Hour</key><integer>9</integer><key>Minute</key><integer>30</integer></dict>
</array></dict></plist>"#;
        let value = plist::Value::from_reader_xml(xml.as_bytes()).unwrap();
        let (label, specs) = job_schedule(&value, "file").unwrap();
        assert_eq!(label, "dev.example.drift-report");
        assert_eq!(specs.len(), 2);
        assert_eq!(specs[0], CalendarSpec { hour: Some(6), minute: Some(0), ..Default::default() });
        assert_eq!(specs[1].weekday, Some(1));
        let interval_only = plist::Value::from_reader_xml(r#"<plist version="1.0"><dict><key>StartInterval</key><integer>300</integer></dict></plist>"#.as_bytes()).unwrap();
        assert!(job_schedule(&interval_only, "file").is_none());
    }

    #[test]
    fn milestones_in_the_window_become_rows() {
        let today = source::today();
        let due = (today + Duration::days(5)).to_string();
        let answer = json!({ "data": { "viewer": { "repositories": { "nodes": [
            { "nameWithOwner": "Owner/app", "milestones": { "nodes": [
                { "title": "v2", "dueOn": format!("{due}T08:00:00Z"), "url": "https://github.com/Owner/app/milestone/3", "number": 3 },
                { "title": "someday", "dueOn": null, "url": "https://github.com/Owner/app/milestone/4", "number": 4 },
                { "title": "far", "dueOn": "2099-01-01T00:00:00Z", "url": "https://github.com/Owner/app/milestone/5", "number": 5 }
            ] } }
        ] } } } });
        let mut remotes = std::collections::HashMap::new();
        remotes.insert("owner/app".to_string(), PathBuf::from("/p/app"));
        let rows = milestone_rows(&answer, &remotes, today - Duration::days(7), today + Duration::days(30));
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0]["date"], due);
        assert_eq!(rows[0]["what"], "Milestone v2 is due");
        assert_eq!(rows[0]["to"], "/projects/%2Fp%2Fapp");
        assert_eq!(rows[0]["state"], "due");
    }

    #[test]
    fn a_job_row_leads_to_its_job_record_and_its_file_is_found_by_label() {
        assert_eq!(job_link("dev.example.drift-report"), "/jobs/user%3Adev.example.drift-report");
        let dir = tempfile::tempdir().unwrap();
        let xml = |label: &str| format!(r#"<plist version="1.0"><dict><key>Label</key><string>{label}</string><key>StartCalendarInterval</key><dict><key>Hour</key><integer>6</integer></dict></dict></plist>"#);
        std::fs::write(dir.path().join("a.plist"), xml("dev.example.one")).unwrap();
        std::fs::write(dir.path().join("dev.example.two.plist"), r#"<plist version="1.0"><dict><key>Label</key><string>other</string></dict></plist>"#).unwrap();
        std::fs::write(dir.path().join("notes.txt"), "dev.example.one").unwrap();
        assert_eq!(job_file_in(dir.path(), "dev.example.one"), Some(dir.path().join("a.plist")));
        assert_eq!(job_file_in(dir.path(), "dev.example.two"), Some(dir.path().join("dev.example.two.plist")));
        assert!(job_file_in(dir.path(), "dev.example.three").is_none());
    }

    #[test]
    fn ids_are_encoded_like_the_page_encodes_them() {
        assert_eq!(enc("/Users/me/my app/PLAN.md:3:0a1b2c3d"), "%2FUsers%2Fme%2Fmy%20app%2FPLAN.md%3A3%3A0a1b2c3d");
    }

    #[test]
    fn opening_refuses_ids_it_did_not_make() {
        assert!(open(&json!({ "id": "milestone:https://evil.example/x" })).is_err());
        assert!(open(&json!({ "id": "milestone:https://github.com/a/b/milestone/1 --args" })).is_err());
        // A job id without its day is refused before any folder is read; a label that names no file is covered on a tempdir above.
        assert!(open(&json!({ "id": "job:nocolon" })).is_err());
        let ok = open(&json!({ "id": "milestone:https://github.com/a/b/milestone/1" })).unwrap();
        assert_eq!(ok["preview"]["command"], "open https://github.com/a/b/milestone/1");
    }
}
