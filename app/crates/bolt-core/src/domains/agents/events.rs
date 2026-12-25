//! The event files the forwarder writes: `data_dir()/events/<YYYY-MM-DD>.jsonl`, one line per hook event,
//! `{"receivedAt": "<UTC>", "event": {...}}` or `{"receivedAt": ..., "raw": "<stdin that was not JSON>"}`.
//! The day in the file name is the Mac's local day, the same `today()` uses.
//!
//! Lines are read into a small `Event` that keeps only what the screens show; a tool's response and a
//! prompt's body are skipped while parsing and never kept. Tool arguments are boiled down to one redacted
//! line (`detail`).

use crate::util;
use anyhow::{bail, Result};
use chrono::{Local, NaiveDate};
use serde::Deserialize;
use serde_json::{json, Value};
use std::io::{BufRead, Read, Seek};
use std::path::{Path, PathBuf};

/// Rows a day answers with at most; the rest are counted and `truncated` is set.
pub const MAX_ROWS: usize = 5000;
/// A file larger than this is read from its tail only, so a chatty day never stalls the screen.
const MAX_BYTES: u64 = 256 * 1024 * 1024;
const TAIL_BYTES: u64 = 64 * 1024 * 1024;
const DETAIL_CHARS: usize = 120;

/// One hook event, as much of it as the agent manager needs.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Event {
    pub received_at: String,
    /// The local day of the file it came from.
    pub day: String,
    /// Position in the file: the tiebreak when two events share a second.
    pub line: usize,
    /// `hook_event_name`, or "raw" for stdin that was not JSON.
    pub name: String,
    pub session_id: String,
    pub cwd: String,
    pub tool: Option<String>,
    pub detail: String,
    pub agent_id: Option<String>,
    pub agent_type: Option<String>,
    pub ok: bool,
    pub duration_ms: Option<u64>,
    pub transcript_path: Option<String>,
    pub model: Option<String>,
    pub permission_mode: Option<String>,
    pub notification_type: Option<String>,
    pub title: Option<String>,
}

/// One line as the forwarder wrote it. Fields not named here (`tool_response`, `last_assistant_message`,
/// `attachments`) are skipped by the parser.
#[derive(Deserialize, Default)]
#[serde(default)]
struct Line {
    #[serde(rename = "receivedAt")]
    received_at: String,
    event: Option<Raw>,
    raw: Option<String>,
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct Raw {
    hook_event_name: String,
    session_id: String,
    cwd: String,
    tool_name: Option<String>,
    tool_input: Option<Value>,
    agent_id: Option<String>,
    agent_type: Option<String>,
    duration_ms: Option<u64>,
    transcript_path: Option<String>,
    model: Option<String>,
    permission_mode: Option<String>,
    notification_type: Option<String>,
    session_title: Option<String>,
    message: Option<String>,
    prompt: Option<String>,
    source: Option<String>,
    reason: Option<String>,
    error: Option<String>,
    error_details: Option<String>,
    trigger: Option<String>,
    file_path: Option<String>,
    new_cwd: Option<String>,
    name: Option<String>,
    worktree_path: Option<String>,
    task_subject: Option<String>,
    teammate_name: Option<String>,
}

pub fn today() -> String {
    Local::now().format("%Y-%m-%d").to_string()
}

/// A day from the page, checked before it becomes part of a file name.
pub fn day_arg(args: &Value) -> Result<String> {
    match util::arg_opt::<String>(args, "day").filter(|d| !d.is_empty() && d != "today") {
        Some(d) => {
            NaiveDate::parse_from_str(&d, "%Y-%m-%d").map_err(|_| anyhow::anyhow!("day must look like 2026-12-24, not {d}"))?;
            Ok(d)
        }
        None => Ok(today()),
    }
}

pub fn day_file(dir: &Path, day: &str) -> PathBuf {
    dir.join(format!("{day}.jsonl"))
}

/// Hides keys, then cuts to one short line. Redaction first: a clipped key could be too short to recognise.
pub fn short(text: &str) -> String {
    let hidden = super::redact(text);
    let mut out = String::new();
    let mut space = false;
    let mut count = 0;
    for ch in hidden.trim().chars() {
        let ch = if ch.is_control() || ch.is_whitespace() { ' ' } else { ch };
        if ch == ' ' {
            if space {
                continue;
            }
            space = true;
        } else {
            space = false;
        }
        if count + 1 >= DETAIL_CHARS {
            out.push('…');
            return out;
        }
        out.push(ch);
        count += 1;
    }
    out
}

fn text<'a>(v: &'a Value, key: &str) -> Option<&'a str> {
    v.get(key).and_then(|x| x.as_str()).filter(|s| !s.is_empty())
}

fn secret_key(key: &str) -> bool {
    let k = key.to_ascii_lowercase();
    ["token", "secret", "password", "passwd", "auth", "credential", "apikey", "api_key", "key"].iter().any(|w| k.contains(w))
}

/// The one argument that says what a tool call was about. Never the response.
fn tool_detail(tool: &str, input: &Value) -> String {
    let pick = |keys: &[&str]| keys.iter().find_map(|k| text(input, k)).unwrap_or("").to_string();
    match tool {
        "Bash" | "PowerShell" => pick(&["command"]),
        "Edit" | "Write" | "Read" | "MultiEdit" | "NotebookEdit" => pick(&["file_path", "notebook_path"]),
        "Grep" | "Glob" => pick(&["pattern"]),
        "WebFetch" | "WebSearch" => pick(&["url", "query"]),
        "Task" | "Agent" => pick(&["description", "prompt"]),
        "Skill" => pick(&["skill", "command"]),
        "TodoWrite" => String::new(),
        _ => {
            // An MCP or unknown tool: a naming argument first, else its first short text that is not a secret.
            let named = pick(&["path", "file_path", "url", "query", "name", "title", "description", "id"]);
            if !named.is_empty() {
                return named;
            }
            input
                .as_object()
                .and_then(|o| o.iter().find(|(k, v)| !secret_key(k) && v.as_str().is_some_and(|s| !s.is_empty() && s.len() <= 400)))
                .and_then(|(_, v)| v.as_str())
                .unwrap_or("")
                .to_string()
        }
    }
}

/// One line about an event, by its kind.
fn detail_of(r: &Raw) -> String {
    let input = r.tool_input.clone().unwrap_or(Value::Null);
    let t = |v: &Option<String>| v.clone().unwrap_or_default();
    let tool_arg = || r.tool_name.as_deref().map(|t| tool_detail(t, &input)).unwrap_or_default();
    let raw = match r.hook_event_name.as_str() {
        "PreToolUse" | "PostToolUse" | "PostToolUseFailure" | "PermissionRequest" => tool_arg(),
        "PermissionDenied" => match &r.reason {
            Some(why) if !why.is_empty() => format!("{} ({why})", tool_arg()),
            _ => tool_arg(),
        },
        "Notification" => t(&r.message),
        "UserPromptSubmit" => t(&r.prompt),
        "SessionStart" => t(&r.source),
        "SessionEnd" => t(&r.reason),
        "StopFailure" => match &r.error_details {
            Some(d) if !d.is_empty() => format!("{}: {d}", t(&r.error)),
            _ => t(&r.error),
        },
        "Interrupt" => format!("{} {}", t(&r.source), t(&r.reason)).trim().to_string(),
        "SubagentStart" | "SubagentStop" => t(&r.agent_type),
        "PreCompact" | "PostCompact" => t(&r.trigger),
        "ConfigChange" => r.file_path.clone().filter(|p| !p.is_empty()).unwrap_or_else(|| t(&r.source)),
        "CwdChanged" => t(&r.new_cwd),
        "WorktreeCreate" => t(&r.name),
        "WorktreeRemove" => t(&r.worktree_path),
        "TaskCreated" | "TaskCompleted" => t(&r.task_subject),
        "TeammateIdle" => t(&r.teammate_name),
        _ => String::new(),
    };
    short(&raw)
}

fn some(s: Option<String>) -> Option<String> {
    s.filter(|x| !x.is_empty())
}

/// Reads one line of an event file. `None` for a line that is not one of ours.
pub fn parse_line(line: &str, day: &str, at: usize) -> Option<Event> {
    let l: Line = serde_json::from_str(line.trim()).ok()?;
    if l.received_at.is_empty() {
        return None;
    }
    let mut ev = Event { received_at: l.received_at, day: day.to_string(), line: at, ok: true, ..Default::default() };
    let Some(r) = l.event else {
        ev.name = "raw".into();
        ev.detail = short(l.raw.as_deref().unwrap_or(""));
        return Some(ev);
    };
    let name = if r.hook_event_name.is_empty() { "unknown" } else { r.hook_event_name.as_str() };
    ev.name = name.to_string();
    ev.ok = !matches!(name, "PostToolUseFailure" | "PermissionDenied" | "StopFailure" | "Interrupt");
    ev.detail = detail_of(&r);
    ev.session_id = r.session_id;
    ev.cwd = r.cwd;
    ev.tool = some(r.tool_name);
    ev.agent_id = some(r.agent_id);
    ev.agent_type = some(r.agent_type);
    ev.duration_ms = r.duration_ms;
    ev.transcript_path = some(r.transcript_path);
    ev.model = some(r.model);
    ev.permission_mode = some(r.permission_mode);
    ev.notification_type = some(r.notification_type);
    ev.title = some(r.session_title).map(|t| short(&t));
    Some(ev)
}

/// Everything in one day's file, oldest first.
#[derive(Debug, Default)]
pub struct Day {
    pub day: String,
    pub events: Vec<Event>,
    /// Lines that were not an event (a torn line from two hooks writing at once).
    pub bad: usize,
    pub bytes: u64,
    /// True when only the end of a very large file was read.
    pub partial: bool,
}

#[cfg(test)]
pub fn parse_text(text: &str, day: &str) -> Day {
    let mut out = Day { day: day.to_string(), bytes: text.len() as u64, ..Default::default() };
    for (i, line) in text.lines().enumerate() {
        if line.trim().is_empty() {
            continue;
        }
        match parse_line(line, day, i) {
            Some(e) => out.events.push(e),
            None => out.bad += 1,
        }
    }
    out
}

/// A reader over a day's file, from the start, or from the last `TAIL_BYTES` (at a line start) when the file
/// is very large; with the file's size and whether only its tail is read. Line numbers count from where it starts.
fn open_day(path: &Path) -> Option<(std::io::BufReader<std::fs::File>, u64, bool)> {
    let meta = std::fs::metadata(path).ok()?;
    let mut file = std::fs::File::open(path).ok()?;
    let partial = meta.len() > MAX_BYTES;
    if partial {
        let _ = file.seek(std::io::SeekFrom::Start(meta.len() - TAIL_BYTES));
    }
    let mut reader = std::io::BufReader::with_capacity(1 << 20, file);
    if partial {
        let mut skip = Vec::new();
        let _ = reader.read_until(b'\n', &mut skip);
    }
    Some((reader, meta.len(), partial))
}

pub fn read_day(dir: &Path, day: &str) -> Day {
    let path = day_file(dir, day);
    let Some((mut reader, bytes, partial)) = open_day(&path) else { return Day { day: day.to_string(), ..Default::default() } };
    let mut out = Day { day: day.to_string(), bytes, partial, ..Default::default() };
    let mut line = Vec::new();
    let mut at = 0usize;
    while let Ok(n) = reader.read_until(b'\n', &mut line) {
        if n == 0 {
            break;
        }
        let text = String::from_utf8_lossy(&line);
        if !text.trim().is_empty() {
            match parse_line(&text, day, at) {
                Some(e) => out.events.push(e),
                None => out.bad += 1,
            }
        }
        at += 1;
        line.clear();
    }
    out
}

/// Lines in a file (events), and how many of them do not look like one: for `hooks.status`, without parsing.
pub fn count_lines(path: &Path) -> (usize, usize) {
    let Ok(file) = std::fs::File::open(path) else { return (0, 0) };
    let mut lines = 0;
    let mut bad = 0;
    let mut reader = std::io::BufReader::with_capacity(1 << 20, file);
    let mut line = Vec::new();
    while let Ok(n) = reader.read_until(b'\n', &mut line) {
        if n == 0 {
            break;
        }
        let t = line.trim_ascii();
        if !t.is_empty() {
            lines += 1;
            if !(t.starts_with(b"{") && t.ends_with(b"}")) {
                bad += 1;
            }
        }
        line.clear();
    }
    (lines, bad)
}

/// How many days of hook events are kept. The hook writes each event as Claude Code sends it, tool input
/// included, so the files are private (0600) and pruned: MacBolt redacts what it shows, not what is on disk.
pub const KEEP_DAYS: i64 = 30;

/// Deletes day files older than `KEEP_DAYS` before `today`. Only MacBolt's own event files (YYYY-MM-DD.jsonl in
/// its events folder) are touched; nothing is removed under BOLT_DRY_RUN. Returns the days removed.
pub fn prune(dir: &Path, today: NaiveDate) -> Vec<String> {
    if std::env::var("BOLT_DRY_RUN").map(|v| v == "1").unwrap_or(false) {
        return Vec::new();
    }
    let cutoff = today - chrono::Duration::days(KEEP_DAYS);
    let mut gone = Vec::new();
    for day in days(dir) {
        let Ok(date) = NaiveDate::parse_from_str(&day, "%Y-%m-%d") else { continue };
        if date < cutoff && std::fs::remove_file(day_file(dir, &day)).is_ok() {
            gone.push(day);
        }
    }
    gone
}

/// Every day that has a file, newest first.
pub fn days(dir: &Path) -> Vec<String> {
    let Ok(entries) = std::fs::read_dir(dir) else { return Vec::new() };
    let mut out: Vec<String> = entries
        .flatten()
        .filter_map(|e| e.file_name().to_str().and_then(|n| n.strip_suffix(".jsonl")).map(str::to_string))
        .filter(|d| NaiveDate::parse_from_str(d, "%Y-%m-%d").is_ok())
        .collect();
    out.sort();
    out.reverse();
    out
}

/// The last `bytes` of a file, without reading the rest. `whole` is true when that was the entire file; when it
/// is not, the first line of the text is a fragment and must not be read as an event.
fn tail_text(path: &Path, bytes: u64) -> Option<(String, bool)> {
    let mut file = std::fs::File::open(path).ok()?;
    let len = file.metadata().ok()?.len();
    let whole = len <= bytes;
    if !whole {
        file.seek(std::io::SeekFrom::Start(len - bytes)).ok()?;
    }
    let mut buf = Vec::new();
    file.read_to_end(&mut buf).ok()?;
    Some((String::from_utf8_lossy(&buf).to_string(), whole))
}

/// The newest event in one file, read from its tail. The window starts small and grows while the tail holds
/// no whole line (a `PostToolUse` carrying a big tool response can be many megabytes); past the largest
/// window the file is read whole.
fn last_event_in(path: &Path, day: &str) -> Option<Event> {
    const WINDOWS: [u64; 4] = [64 * 1024, 1024 * 1024, 16 * 1024 * 1024, 64 * 1024 * 1024];
    for bytes in WINDOWS {
        let (text, whole) = tail_text(path, bytes)?;
        let mut lines: Vec<&str> = text.lines().collect();
        if !whole {
            // The cut landed inside a line: the first piece is not one of ours.
            lines.remove(0);
        }
        if let Some(e) = lines.iter().rev().filter(|l| !l.trim().is_empty()).find_map(|l| parse_line(l, day, 0)) {
            return Some(e);
        }
        if whole {
            return None;
        }
    }
    read_day(path.parent()?, day).events.pop()
}

/// When the newest event arrived, from the end of the newest file that has one.
pub fn last_event_at(dir: &Path) -> Option<String> {
    days(dir).into_iter().find_map(|day| last_event_in(&day_file(dir, &day), &day).map(|e| e.received_at))
}

/// Events per day for the last `n` local days, oldest first, quiet days included.
pub fn by_day(dir: &Path, n: i64) -> Vec<Value> {
    let today = Local::now().date_naive();
    (0..n)
        .rev()
        .map(|back| {
            let day = (today - chrono::Duration::days(back)).to_string();
            let (count, _) = count_lines(&day_file(dir, &day));
            json!({ "day": day, "count": count })
        })
        .collect()
}

/// The operator's projects, longest path first, so a folder inside a project maps to that project.
pub struct Projects(Vec<String>);

impl Projects {
    pub fn load() -> Projects {
        let mut repos: Vec<String> = util::find_repos().iter().map(|p| p.to_string_lossy().to_string()).collect();
        repos.sort_by_key(|r| std::cmp::Reverse(r.len()));
        Projects(repos)
    }
    #[cfg(test)]
    pub fn from(list: &[&str]) -> Projects {
        let mut repos: Vec<String> = list.iter().map(|s| s.to_string()).collect();
        repos.sort_by_key(|r| std::cmp::Reverse(r.len()));
        Projects(repos)
    }
    /// (project path, display name, known). The folder itself when it is in no project; `None` when there is no folder.
    pub fn of(&self, cwd: &str) -> (Option<String>, String, bool) {
        if cwd.is_empty() {
            return (None, String::new(), false);
        }
        let found = self.0.iter().find(|r| cwd == r.as_str() || cwd.starts_with(&format!("{r}/")));
        let project = found.cloned().unwrap_or_else(|| cwd.to_string());
        let name = Path::new(&project).file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
        (Some(project), name, found.is_some())
    }
}

/// The id of the agent row an event belongs to: the session, or `<session>/<agentId>` inside a subagent.
pub fn agent_row_id(e: &Event) -> String {
    match &e.agent_id {
        Some(a) if !e.session_id.is_empty() => format!("{}/{}", e.session_id, a),
        _ => e.session_id.clone(),
    }
}

pub fn row(e: &Event, projects: &Projects) -> Value {
    let (project, project_name, known) = projects.of(&e.cwd);
    json!({
        "id": format!("{}:{}", e.day, e.line),
        "receivedAt": e.received_at,
        "day": e.day,
        "event": e.name,
        "sessionId": e.session_id,
        "agent": agent_row_id(e),
        "cwd": e.cwd,
        "project": project,
        "projectName": project_name,
        "projectKnown": known,
        "tool": e.tool,
        "detail": e.detail,
        "agentId": e.agent_id,
        "agentType": e.agent_type,
        "notificationType": e.notification_type,
        "ok": e.ok,
        "durationMs": e.duration_ms,
    })
}

/// Newest first; the file order breaks ties within a second.
pub fn newest_first(events: &mut [&Event]) {
    events.sort_by(|a, b| b.received_at.cmp(&a.received_at).then_with(|| b.line.cmp(&a.line)));
}

fn session_arg(args: &Value) -> Result<Option<String>> {
    let wanted = util::arg_opt::<String>(args, "session").or_else(|| util::arg_opt::<String>(args, "id")).filter(|s| !s.is_empty());
    if wanted.as_deref().is_some_and(|w| w.chars().any(|c| c.is_control() || c.is_whitespace())) {
        bail!("that is not a session id");
    }
    Ok(wanted)
}

/// The `agents.events` answer for a day that was already read.
fn events_from(dir: &Path, read: &Day, args: &Value, projects: &Projects) -> Result<Value> {
    let limit = util::arg_opt::<usize>(args, "limit").unwrap_or(MAX_ROWS).min(MAX_ROWS);
    let wanted = session_arg(args)?;
    let mut picked: Vec<&Event> = read.events.iter().filter(|e| wanted.as_deref().is_none_or(|w| agent_row_id(e) == w || e.session_id == w)).collect();
    newest_first(&mut picked);
    let total = picked.len();
    let rows: Vec<Value> = picked.iter().take(limit).map(|e| row(e, projects)).collect();
    let file = day_file(dir, &read.day);
    Ok(json!({
        "available": true,
        "day": read.day,
        "file": util::tilde(&file),
        "fileExists": file.is_file(),
        "session": wanted,
        "rows": rows,
        "total": total,
        "truncated": total > rows.len(),
        "unreadableLines": read.bad,
        "bytes": read.bytes,
        "partial": read.partial,
        "note": if read.events.is_empty() { "No hook events for this day. Register MacBolt's hook forwarder to see live status." } else { "" },
    }))
}

/// `agents.events {session?|id?, day?, limit?}`: one day's events, newest first. `session` may also be a
/// subagent row id (`<session>/<agentId>`), which narrows to that agent's own events.
pub fn events(dir: &Path, args: &Value, projects: &Projects) -> Result<Value> {
    let day = day_arg(args)?;
    events_from(dir, &read_day(dir, &day), args, projects)
}

/// `agents.timeline {day?}`: the same rows plus counts by day (last 14) and by event kind.
pub fn timeline(dir: &Path, args: &Value, projects: &Projects) -> Result<Value> {
    let day = day_arg(args)?;
    let read = read_day(dir, &day);
    let mut out = events_from(dir, &read, args, projects)?;
    let mut by_event: std::collections::BTreeMap<&str, usize> = std::collections::BTreeMap::new();
    for e in &read.events {
        *by_event.entry(&e.name).or_default() += 1;
    }
    let mut by_event: Vec<Value> = by_event.into_iter().map(|(event, count)| json!({ "event": event, "count": count })).collect();
    by_event.sort_by(|a, b| b["count"].as_u64().cmp(&a["count"].as_u64()));
    out["byDay"] = json!(by_day(dir, 14));
    out["byEvent"] = json!(by_event);
    out["days"] = json!(days(dir));
    Ok(out)
}

/// Line `at` of a day's file, counted as `read_day` counts (every line, blank and unreadable ones too), and
/// whether only the file's tail was read.
fn line_at(path: &Path, at: usize) -> Option<(String, bool)> {
    let (mut reader, _, partial) = open_day(path)?;
    let mut line = Vec::new();
    let mut n = 0usize;
    while let Ok(read) = reader.read_until(b'\n', &mut line) {
        if read == 0 {
            return None;
        }
        if n == at {
            return Some((String::from_utf8_lossy(&line).to_string(), partial));
        }
        n += 1;
        line.clear();
    }
    None
}

/// Fields of an event that are never shown: what a tool answered, what the agent replied, and attachments.
const NEVER_SHOWN: [&str; 3] = ["tool_response", "last_assistant_message", "attachments"];
/// Fields shown cut to one short line, as the trail shows them.
const CUT: [&str; 1] = ["prompt"];
/// A string in the raw view longer than this is clipped.
const RAW_CHARS: usize = 2000;

fn clip(text: &str) -> String {
    let n = text.chars().count();
    if n <= RAW_CHARS {
        return text.to_string();
    }
    let mut out: String = text.chars().take(RAW_CHARS).collect();
    out.push_str(&format!("… ({} more characters)", n - RAW_CHARS));
    out
}

/// The event with what the core never keeps taken out, and every string redacted: the response and reply
/// fields become a marker with their size, a prompt is cut to one line, a value under a key that names a
/// secret is hidden, and any other string is redacted and clipped.
fn scrub(v: &Value, left_out: &mut Vec<String>, cut: &mut Vec<String>) -> Value {
    scrub_in(v, false, left_out, cut)
}

/// `hide`: the value sits under a key that names a secret, so every leaf in it is hidden.
fn scrub_in(v: &Value, hide: bool, left_out: &mut Vec<String>, cut: &mut Vec<String>) -> Value {
    match v {
        Value::Object(map) => Value::Object(
            map.iter()
                .map(|(k, x)| {
                    let out = if NEVER_SHOWN.contains(&k.as_str()) {
                        left_out.push(k.clone());
                        json!(format!("[left out: {} characters]", x.to_string().chars().count()))
                    } else if CUT.contains(&k.as_str()) && x.is_string() {
                        cut.push(k.clone());
                        json!(short(x.as_str().unwrap_or("")))
                    } else {
                        scrub_in(x, hide || secret_key(k), left_out, cut)
                    };
                    (k.clone(), out)
                })
                .collect(),
        ),
        Value::Array(items) => Value::Array(items.iter().map(|x| scrub_in(x, hide, left_out, cut)).collect()),
        Value::Null => Value::Null,
        _ if hide => json!("[hidden]"),
        Value::String(s) => json!(clip(&super::redact(s))),
        other => other.clone(),
    }
}

/// The line as the page may show it: pretty JSON, scrubbed; with the fields left out and the fields cut.
pub fn raw_view(text: &str) -> (String, Vec<String>, Vec<String>) {
    let mut left_out = Vec::new();
    let mut cut = Vec::new();
    let Ok(v) = serde_json::from_str::<Value>(text.trim()) else { return (clip(&super::redact(text.trim())), left_out, cut) };
    let clean = scrub(&v, &mut left_out, &mut cut);
    left_out.sort();
    left_out.dedup();
    cut.sort();
    cut.dedup();
    (serde_json::to_string_pretty(&clean).unwrap_or_default(), left_out, cut)
}

fn no_event(id: &str, reason: &str) -> Value {
    json!({ "available": false, "id": id, "reason": reason })
}

/// `agents.event {id: "<day>:<line>", agent?}`: one event of the trail, as its row and as the line the hook
/// wrote, scrubbed (`raw_view`). With `agent`, the event must belong to that agent's session. A line that is
/// gone or is not an event is an answer, not an error.
pub fn event(dir: &Path, args: &Value, projects: &Projects) -> Result<Value> {
    let id: String = util::arg(args, "id")?;
    let Some((day, line)) = id.rsplit_once(':') else { bail!("an event id looks like 2026-12-24:12, not {id}") };
    let day = day_arg(&json!({ "day": day }))?;
    let at: usize = line.parse().map_err(|_| anyhow::anyhow!("an event id looks like 2026-12-24:12, not {id}"))?;
    let agent = session_arg(&json!({ "session": util::arg_opt::<String>(args, "agent") }))?;
    let path = day_file(dir, &day);
    if !path.is_file() {
        return Ok(no_event(&id, &format!("No hook events were recorded on {day}: {} does not exist.", util::tilde(&path))));
    }
    let Some((text, partial)) = line_at(&path, at) else {
        return Ok(no_event(&id, &format!("{} has no line {} now.", util::tilde(&path), at + 1)));
    };
    let Some(ev) = parse_line(&text, &day, at) else {
        return Ok(no_event(&id, &format!("Line {} of {} is not a hook event MacBolt can read.", at + 1, util::tilde(&path))));
    };
    if let Some(a) = agent.as_deref() {
        let session = a.split('/').next().unwrap_or(a);
        if ev.session_id != session {
            return Ok(no_event(&id, "This event belongs to another session."));
        }
    }
    let (raw, left_out, cut) = raw_view(&text);
    Ok(json!({
        "available": true,
        "id": id,
        "row": row(&ev, projects),
        "raw": raw,
        "leftOut": left_out,
        "cut": cut,
        "file": util::tilde(&path),
        "line": if partial { Value::Null } else { json!(at + 1) },
        "partial": partial,
    }))
}

#[cfg(test)]
#[path = "sample.rs"]
pub mod sample;

#[cfg(test)]
mod tests {

    #[test]
    fn prune_removes_only_day_files_older_than_the_keep_window() {
        let _lock = util::test_lock();
        std::env::remove_var("BOLT_DRY_RUN");
        let dir = tempfile::tempdir().unwrap();
        let today = NaiveDate::from_ymd_opt(2026, 12, 25).unwrap();
        for name in ["2026-11-24.jsonl", "2026-11-25.jsonl", "2026-12-25.jsonl", "notes.jsonl", "2026-01-01.txt"] {
            std::fs::write(dir.path().join(name), "{}\n").unwrap();
        }
        assert_eq!(prune(dir.path(), today), vec!["2026-11-24".to_string()]);
        assert!(dir.path().join("2026-11-25.jsonl").exists(), "the 30th day back is kept");
        assert!(dir.path().join("notes.jsonl").exists() && dir.path().join("2026-01-01.txt").exists(), "other files are not ours to remove");
        std::env::set_var("BOLT_DRY_RUN", "1");
        std::fs::write(dir.path().join("2026-10-01.jsonl"), "{}\n").unwrap();
        assert!(prune(dir.path(), today).is_empty());
        assert!(dir.path().join("2026-10-01.jsonl").exists());
        std::env::remove_var("BOLT_DRY_RUN");
    }

    use super::sample::*;
    use super::*;

    #[test]
    fn reads_events_and_keeps_only_a_short_redacted_detail() {
        let mut text = String::new();
        text += &start("2026-12-24T10:00:00Z", SESSION);
        text += &prompt("2026-12-24T10:00:05Z", SESSION, "Please fix the checkout form validation and run the tests after that so we know it works end to end");
        text += &pre_bash("2026-12-24T10:00:10Z", SESSION, "curl -H 'Authorization: Bearer abcdefghijklmnopqrstuvwxyz012345' https://x");
        text += &post_bash("2026-12-24T10:00:11Z", SESSION, "ls");
        text += "garbage line\n";
        text += "{\"receivedAt\":\"2026-12-24T10:00:12Z\",\"raw\":\"not json\"}\n";
        text += &failed("2026-12-24T10:00:13Z", SESSION);
        text += "{\"event\":{\"hook_event_name\":\"Stop\"}}\n";
        let day = parse_text(&text, "2026-12-24");
        assert_eq!(day.bad, 2, "no receivedAt is not one of ours");
        assert_eq!(day.events.len(), 6);
        assert_eq!(day.events[0].title.as_deref(), Some("Checkout form"));
        assert_eq!(day.events[0].model.as_deref(), Some("claude-opus-5-6"));
        assert!(day.events[1].detail.starts_with("Please fix the checkout form"));
        let bash = &day.events[2];
        assert_eq!(bash.tool.as_deref(), Some("Bash"));
        assert!(!bash.detail.contains("abcdefghijklmnopqrstuvwxyz012345"), "{}", bash.detail);
        assert!(bash.detail.contains("curl"));
        let post = &day.events[3];
        assert_eq!(post.duration_ms, Some(812));
        assert!(!format!("{post:?}").contains("SECRET_OUTPUT"), "the response is never kept");
        assert_eq!(day.events[4].name, "raw");
        assert_eq!(day.events[4].detail, "not json");
        assert!(!day.events[5].ok);
        let long = short(&"x".repeat(500));
        assert_eq!(long.chars().count(), DETAIL_CHARS);
        assert!(long.ends_with('…'));
    }

    #[test]
    fn details_follow_the_event_kind() {
        let e = |body: &str| parse_line(&line("2026-12-24T10:00:00Z", body), "2026-12-24", 0).unwrap();
        assert_eq!(e(r#"{"hook_event_name":"PreToolUse","tool_name":"Edit","tool_input":{"file_path":"/p/a.ts","old_string":"secret stuff"}}"#).detail, "/p/a.ts");
        assert_eq!(e(r#"{"hook_event_name":"PreToolUse","tool_name":"mcp__linear__CreateIssue","tool_input":{"body":"long","title":"Fix it"}}"#).detail, "Fix it");
        assert_eq!(e(r#"{"hook_event_name":"PreToolUse","tool_name":"mcp__x__login","tool_input":{"token":"abcdef0123456789","account":"me"}}"#).detail, "me", "a bare secret is never the detail");
        assert_eq!(e(r#"{"hook_event_name":"PermissionDenied","tool_name":"Bash","tool_input":{"command":"rm -rf x"},"reason":"denied by rule"}"#).detail, "rm -rf x (denied by rule)");
        assert_eq!(e(r#"{"hook_event_name":"Notification","notification_type":"idle_prompt","message":"Waiting for your input"}"#).detail, "Waiting for your input");
        assert_eq!(e(r#"{"hook_event_name":"StopFailure","error":"rate_limit","error_details":"try later"}"#).detail, "rate_limit: try later");
        assert_eq!(e(r#"{"hook_event_name":"Interrupt","source":"user","reason":"stop"}"#).detail, "user stop");
        assert_eq!(e(r#"{"hook_event_name":"CwdChanged","old_cwd":"/a","new_cwd":"/b"}"#).detail, "/b");
        assert_eq!(e(r#"{"hook_event_name":"SessionEnd","reason":"clear"}"#).detail, "clear");
        assert_eq!(e(r#"{"hook_event_name":"Stop","last_assistant_message":"the whole answer"}"#).detail, "", "a reply is content, not a detail");
    }

    #[test]
    fn the_events_command_is_newest_first_and_capped() {
        let dir = tempfile::tempdir().unwrap();
        let events_dir = dir.path().join("events");
        std::fs::create_dir_all(&events_dir).unwrap();
        let projects = Projects::from(&["/Users/me/projects/shop"]);
        let mut text = String::new();
        for i in 0..(MAX_ROWS + 10) {
            let at = format!("2026-12-24T10:{:02}:{:02}Z", (i / 60) % 60, i % 60);
            text += &pre_bash(&at, if i % 2 == 0 { SESSION } else { OTHER }, &format!("step {i}"));
        }
        text += &subagent("2026-12-24T12:00:00Z", SESSION, "SubagentStart", "agent-7");
        text += &agent_tool("2026-12-24T12:00:01Z", SESSION, "agent-7", "/p/notes.md");
        std::fs::write(day_file(&events_dir, "2026-12-24"), text).unwrap();
        std::fs::write(day_file(&events_dir, "2026-12-23"), start("2026-12-23T09:00:00Z", OTHER)).unwrap();

        let all = events(&events_dir, &json!({ "day": "2026-12-24" }), &projects).unwrap();
        assert_eq!(all["truncated"], true);
        assert_eq!(all["total"], MAX_ROWS + 12);
        let rows = all["rows"].as_array().unwrap();
        assert_eq!(rows.len(), MAX_ROWS);
        assert_eq!(rows[0]["receivedAt"], "2026-12-24T12:00:01Z", "newest first");
        assert_eq!(rows[0]["agent"], format!("{SESSION}/agent-7"));
        assert_eq!(rows[0]["tool"], "Read");
        assert_eq!(rows[0]["detail"], "/p/notes.md");
        assert_eq!(rows[0]["projectName"], "shop");

        let one = events(&events_dir, &json!({ "day": "2026-12-24", "session": SESSION, "limit": 10 }), &projects).unwrap();
        assert_eq!(one["rows"].as_array().unwrap().len(), 10);
        assert_eq!(one["total"], (MAX_ROWS + 10) / 2 + 2);
        let agent = events(&events_dir, &json!({ "day": "2026-12-24", "id": format!("{SESSION}/agent-7") }), &projects).unwrap();
        assert_eq!(agent["total"], 2, "its start and its own tool call");

        assert!(events(&events_dir, &json!({ "day": "../settings" }), &projects).is_err(), "a day is checked before it names a file");
        let empty = events(&events_dir, &json!({ "day": "2026-01-01" }), &projects).unwrap();
        assert_eq!(empty["fileExists"], false);
        assert!(empty["note"].as_str().unwrap().contains("No hook events"));

        let tl = timeline(&events_dir, &json!({ "day": "2026-12-24" }), &projects).unwrap();
        assert_eq!(tl["byEvent"][0]["event"], "PreToolUse");
        assert_eq!(tl["byEvent"][0]["count"], MAX_ROWS + 11);
        assert_eq!(tl["byDay"].as_array().unwrap().len(), 14);
        assert_eq!(tl["days"], json!(["2026-12-24", "2026-12-23"]));
        assert_eq!(last_event_at(&events_dir).as_deref(), Some("2026-12-24T12:00:01Z"));
        assert_eq!(count_lines(&day_file(&events_dir, "2026-12-23")), (1, 0));
    }

    #[test]
    fn the_last_event_is_found_behind_a_line_bigger_than_the_tail_window() {
        let dir = tempfile::tempdir().unwrap();
        let events_dir = dir.path().join("events");
        std::fs::create_dir_all(&events_dir).unwrap();
        let big = format!(
            "{{\"receivedAt\":\"2026-12-24T09:59:59Z\",\"event\":{{{},\"hook_event_name\":\"PostToolUse\",\"tool_name\":\"Read\",\"tool_input\":{{\"file_path\":\"/p/big.log\"}},\"tool_response\":\"{}\"}}}}\n",
            common(SESSION),
            "x".repeat(80 * 1024)
        );
        let text = start("2026-12-24T09:00:00Z", SESSION) + &big;
        std::fs::write(day_file(&events_dir, "2026-12-24"), &text).unwrap();
        assert_eq!(last_event_at(&events_dir).as_deref(), Some("2026-12-24T09:59:59Z"), "an 80 KB last line is still read");
        // A torn last line (a hook still writing) is skipped for the whole one before it.
        std::fs::write(day_file(&events_dir, "2026-12-24"), text.clone() + "{\"receivedAt\":\"2026-12-24T10:30:00Z\",\"event\":{\"hook_ev").unwrap();
        assert_eq!(last_event_at(&events_dir).as_deref(), Some("2026-12-24T09:59:59Z"));
        // A file with nothing readable yields to the day before.
        std::fs::write(day_file(&events_dir, "2026-12-25"), "garbage\n").unwrap();
        assert_eq!(last_event_at(&events_dir).as_deref(), Some("2026-12-24T09:59:59Z"));
        std::fs::write(day_file(&events_dir, "2026-12-25"), "").unwrap();
        assert_eq!(last_event_at(&events_dir).as_deref(), Some("2026-12-24T09:59:59Z"));
        assert_eq!(last_event_at(dir.path()), None, "no files at all");
    }

    #[test]
    fn one_event_is_found_by_its_line_and_shown_scrubbed() {
        let dir = tempfile::tempdir().unwrap();
        let events_dir = dir.path().join("events");
        std::fs::create_dir_all(&events_dir).unwrap();
        let projects = Projects::from(&["/Users/me/projects/shop"]);
        let login = line("2026-12-24T10:00:03Z", &format!(r#"{{{},"hook_event_name":"PreToolUse","tool_name":"mcp__x__login","tool_input":{{"token":"abcdef0123456789","account":"me","env":{{"API_KEY":"zzzzzzzzzzzzzzzzzzzz"}},"tokens":["abcdef0123456789"],"credentials":{{"pass":"hunter2hunter2"}}}}}}"#, common(SESSION)));
        let text = start("2026-12-24T10:00:00Z", SESSION)
            + "\n"
            + "garbage line\n"
            + &post_bash("2026-12-24T10:00:01Z", SESSION, "curl -H 'Authorization: Bearer abcdefghijklmnopqrstuvwxyz012345' https://x")
            + &prompt("2026-12-24T10:00:02Z", SESSION, &"long prompt ".repeat(40))
            + &login
            + &stop("2026-12-24T10:00:04Z", SESSION);
        std::fs::write(day_file(&events_dir, "2026-12-24"), &text).unwrap();
        // The ids are the ones the trail sends: read_day counts blank and bad lines too.
        let ids: Vec<String> = events(&events_dir, &json!({ "day": "2026-12-24" }), &projects).unwrap()["rows"].as_array().unwrap().iter().map(|r| r["id"].as_str().unwrap().to_string()).collect();
        assert_eq!(ids, ["2026-12-24:6", "2026-12-24:5", "2026-12-24:4", "2026-12-24:3", "2026-12-24:0"]);

        let post = event(&events_dir, &json!({ "id": "2026-12-24:3", "agent": SESSION }), &projects).unwrap();
        assert_eq!(post["available"], true);
        assert_eq!(post["row"]["event"], "PostToolUse");
        assert_eq!(post["row"]["durationMs"], 812);
        assert_eq!(post["line"], 4);
        let raw = post["raw"].as_str().unwrap();
        assert!(!raw.contains("SECRET_OUTPUT") && !raw.contains("sk-test-abcdefghijklmnopqrstuvwxyz"), "the response is never shown: {raw}");
        assert!(raw.contains("[left out: "), "{raw}");
        assert!(!raw.contains("abcdefghijklmnopqrstuvwxyz012345"), "{raw}");
        assert!(raw.contains("\"hook_event_name\": \"PostToolUse\""));
        assert_eq!(post["leftOut"], json!(["tool_response"]));
        serde_json::from_str::<Value>(raw).expect("the raw view is JSON");

        let asked = event(&events_dir, &json!({ "id": "2026-12-24:4", "agent": format!("{SESSION}/agent-7") }), &projects).unwrap();
        assert_eq!(asked["cut"], json!(["prompt"]));
        let prompt: Value = serde_json::from_str(asked["raw"].as_str().unwrap()).unwrap();
        assert_eq!(prompt["event"]["prompt"].as_str().unwrap().chars().count(), DETAIL_CHARS, "a prompt is cut as the trail cuts it");

        let login = event(&events_dir, &json!({ "id": "2026-12-24:5" }), &projects).unwrap();
        let v: Value = serde_json::from_str(login["raw"].as_str().unwrap()).unwrap();
        assert_eq!(v["event"]["tool_input"]["token"], "[hidden]");
        assert_eq!(v["event"]["tool_input"]["env"]["API_KEY"], "[hidden]");
        assert_eq!(v["event"]["tool_input"]["account"], "me");
        assert_eq!(v["event"]["tool_input"]["tokens"], json!(["[hidden]"]), "a list under a secret key is hidden too");
        assert_eq!(v["event"]["tool_input"]["credentials"]["pass"], "[hidden]");

        let reply = event(&events_dir, &json!({ "id": "2026-12-24:6" }), &projects).unwrap();
        assert!(!reply["raw"].as_str().unwrap().contains("Done."), "the agent's reply is not shown");

        assert_eq!(event(&events_dir, &json!({ "id": "2026-12-24:3", "agent": OTHER }), &projects).unwrap()["reason"], "This event belongs to another session.");
        assert_eq!(event(&events_dir, &json!({ "id": "2026-12-24:2" }), &projects).unwrap()["available"], false, "a bad line is not an event");
        assert_eq!(event(&events_dir, &json!({ "id": "2026-12-24:99" }), &projects).unwrap()["available"], false);
        assert_eq!(event(&events_dir, &json!({ "id": "2026-01-01:0" }), &projects).unwrap()["available"], false, "no file that day");
        assert!(event(&events_dir, &json!({ "id": "../x:1" }), &projects).is_err(), "the day is checked before it names a file");
        assert!(event(&events_dir, &json!({ "id": "2026-12-24" }), &projects).is_err());
        assert!(event(&events_dir, &json!({ "id": "2026-12-24:x" }), &projects).is_err());
        assert!(raw_view("not json sk-test-abcdefghijklmnopqrstuvwxyz").0.contains("[hidden]"));
    }

    #[test]
    fn folders_map_to_projects() {
        let p = Projects::from(&["/Users/me/projects/shop", "/Users/me/projects/shop/apps"]);
        assert_eq!(p.of("/Users/me/projects/shop/apps/web"), (Some("/Users/me/projects/shop/apps".into()), "apps".into(), true));
        assert_eq!(p.of("/Users/me/projects/shopping"), (Some("/Users/me/projects/shopping".into()), "shopping".into(), false));
        assert_eq!(p.of(""), (None, String::new(), false));
    }
}
