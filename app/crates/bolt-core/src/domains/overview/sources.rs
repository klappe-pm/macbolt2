//! Reads the other domains for the overview screens: every source in parallel, each with a time
//! budget, each answer remembered for a few seconds (in memory, and on disk so a fresh start is warm). A source that is slow or broken is left out and named in `notes`.

use crate::util;
use chrono::{DateTime, Local};
use once_cell::sync::Lazy;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::mpsc::{channel, Receiver};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

/// How long an answer is served without asking again.
const TTL_SECS: u64 = 20;
/// The same for what a button on these screens changes. Short, so a row changes right after its button
/// did its work, and still long enough for the shell and the screen to share one read.
const LIVE_TTL_SECS: u64 = 4;
/// And for what changes rarely and asks other services: sign-ins, domains, the list of past pull requests.
const SLOW_TTL_SECS: u64 = 120;
/// And for what runs git in every project but is changed by nothing on these screens. Longer than the
/// shell's one-minute refresh, so an idle window does not keep the Mac busy.
const HEAVY_TTL_SECS: u64 = 90;
/// How long a read waits for a source. The read goes on in the background after that; the page asks
/// again shortly when `notes` says a source is still being read.
const BUDGET_MS: u64 = 2500;
/// `boltctl` ends after one answer, so nothing goes on in the background: it waits longer.
const ONE_SHOT_BUDGET_MS: u64 = 15_000;
/// For the same reason `boltctl` serves what it has for longer before it reads again.
const ONE_SHOT_TTL_SECS: u64 = 60;
/// How many days of commits, sessions and prompts the overview reads.
pub const WINDOW_DAYS: i64 = 30;

type Entry = (u64, Arc<Value>);

static MEM: Lazy<Mutex<HashMap<String, Entry>>> = Lazy::new(|| Mutex::new(HashMap::new()));
static IN_FLIGHT: Lazy<Mutex<HashSet<String>>> = Lazy::new(|| Mutex::new(HashSet::new()));
static ONE_SHOT: Lazy<bool> = Lazy::new(|| std::env::current_exe().ok().and_then(|p| p.file_stem().map(|n| n == "boltctl")).unwrap_or(false));

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

fn now_secs() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

/// The command behind each source and its arguments.
fn spec(key: &str) -> Option<(&'static str, Value)> {
    Some(match key {
        "projects" => ("projects.list", json!({})),
        "repos" => ("repos.list", json!({})),
        "running" => ("running.list", json!({})),
        "containers" => ("containers.list", json!({})),
        "jobs" => ("jobs.list", json!({})),
        "pullsYours" => ("pulls.list", json!({ "group": "yours" })),
        "pullsReview" => ("pulls.list", json!({ "group": "review" })),
        "sessions" => ("sessions.list", json!({ "days": WINDOW_DAYS })),
        "prompts" => ("prompts.list", json!({ "days": WINDOW_DAYS })),
        "setups" => ("setups.list", json!({})),
        "drift" => ("drift.list", json!({})),
        "spaces" => ("spaces.list", json!({})),
        "accounts" => ("accounts.list", json!({})),
        "domains" => ("dns.domains", json!({})),
        "plan" => ("plan.list", json!({})),
        "todos" => ("todos.list", json!({})),
        "ds" => ("ds.status", json!({})),
        "commands" => ("commands.list", json!({})),
        "usageToday" => ("usage.day", json!({ "day": "today" })),
        "commits" => ("git log", json!({})),
        "prHistory" => ("gh api graphql", json!({})),
        _ => return None,
    })
}

fn ttl(key: &str) -> u64 {
    if *ONE_SHOT {
        return ONE_SHOT_TTL_SECS;
    }
    match key {
        "repos" | "sessions" | "running" | "containers" | "jobs" | "spaces" | "setups" | "commands" | "drift" => LIVE_TTL_SECS,
        "prHistory" | "accounts" | "domains" | "ds" => SLOW_TTL_SECS,
        "projects" | "commits" => HEAVY_TTL_SECS,
        _ => TTL_SECS,
    }
}

/// The command a source key stands for, for the notes shown to the operator.
pub fn command_of(key: &str) -> String {
    spec(key).map(|(cmd, _)| cmd.to_string()).unwrap_or_else(|| key.to_string())
}

fn compute(key: &str) -> Result<Value, String> {
    let Some((cmd, args)) = spec(key) else { return Err(format!("unknown source {key}")) };
    if key == "commits" {
        return Ok(super::git::collect_value(WINDOW_DAYS));
    }
    if key == "prHistory" {
        return super::prs::collect_value(WINDOW_DAYS);
    }
    crate::dispatch(cmd, args).map_err(|e| format!("{e:#}"))
}

pub fn cache_dir() -> PathBuf {
    util::data_dir().join("cache").join("overview")
}

fn disk_file(key: &str) -> PathBuf {
    cache_dir().join(format!("{key}.json"))
}

fn remember(key: &str, value: &Arc<Value>) {
    let at = now_secs();
    lock(&MEM).insert(mem_key(key), (at, value.clone()));
    if let Ok(bytes) = serde_json::to_vec(&json!({ "at": at, "value": &**value })) {
        let _ = util::write_private(&disk_file(key), &bytes);
    }
}

/// Memory entries are kept per data folder so a test with its own `BOLT_DATA_DIR` never sees another's.
fn mem_key(key: &str) -> String {
    format!("{}|{key}", util::data_dir().display())
}

/// The newest remembered answer and its age in seconds.
fn lookup(key: &str) -> Option<(u64, Arc<Value>)> {
    let now = now_secs();
    if let Some((at, v)) = lock(&MEM).get(&mem_key(key)).cloned() {
        return Some((now.saturating_sub(at), v));
    }
    let file: Value = util::read_json(&disk_file(key)).ok()?;
    let at = file.get("at")?.as_u64()?;
    let value = Arc::new(file.get("value")?.clone());
    lock(&MEM).insert(mem_key(key), (at, value.clone()));
    Some((now.saturating_sub(at), value))
}

/// Starts reading a source on its own thread. `None` when a read of it is already under way.
fn start(key: &'static str) -> Option<Receiver<Result<Arc<Value>, String>>> {
    if !lock(&IN_FLIGHT).insert(mem_key(key)) {
        return None;
    }
    let (tx, rx) = channel();
    let flight = mem_key(key);
    std::thread::spawn(move || {
        // A source that panics must not stay "under way" for good.
        let result = std::panic::catch_unwind(|| compute(key)).unwrap_or_else(|_| Err("stopped unexpectedly".to_string())).map(Arc::new);
        if let Ok(v) = &result {
            remember(key, v);
        }
        lock(&IN_FLIGHT).remove(&flight);
        let _ = tx.send(result);
    });
    Some(rx)
}

/// What the overview commands read: one JSON answer per source, plus what could not be read.
#[derive(Default)]
pub struct Sources {
    map: HashMap<String, Arc<Value>>,
    /// `{source, command, problem, stale}` for every source that was left out or is older than asked.
    pub notes: Vec<Value>,
}

static NOTHING: Value = Value::Null;

impl Sources {
    /// The whole answer of a source, or null when it could not be read.
    pub fn get(&self, key: &str) -> &Value {
        self.map.get(key).map(|v| &**v).unwrap_or(&NOTHING)
    }
    /// One list inside a source's answer; empty when the source is missing.
    pub fn list(&self, key: &str, field: &str) -> &[Value] {
        rows(self.get(key), field)
    }
    pub fn has(&self, key: &str) -> bool {
        self.map.contains_key(key)
    }
    /// True when the source answered with something to count.
    pub fn answered(&self, key: &str) -> bool {
        self.has(key) && self.get(key).get("available").and_then(|a| a.as_bool()) != Some(false)
    }
    /// A signed-out or broken source answers with an empty list: say why, or it reads as "nothing to do".
    /// Containers, setups and commands are left out: not using them is no problem to report.
    pub fn note_unavailable(&mut self) {
        for key in ["pullsYours", "sessions", "spaces", "drift", "projects"] {
            if !self.has(key) || self.answered(key) {
                continue;
            }
            let (reason, fix) = (st(self.get(key), "reason"), st(self.get(key), "fix"));
            let reason = if reason.is_empty() { "could not be read" } else { reason };
            let problem = if fix.is_empty() { reason.to_string() } else { format!("{}. To fix it: {fix}", reason.trim_end_matches('.')) };
            self.notes.push(json!({ "source": key, "command": command_of(key), "problem": problem, "stale": false }));
        }
        if self.get("prHistory")["complete"] == json!(false) {
            self.notes.push(json!({ "source": "prHistory", "command": command_of("prHistory"), "problem": "there are more than GitHub lists in one go, so older days may count too few", "stale": true }));
        }
    }
    #[cfg(test)]
    pub fn of(pairs: Vec<(&str, Value)>) -> Sources {
        Sources { map: pairs.into_iter().map(|(k, v)| (k.to_string(), Arc::new(v))).collect(), notes: Vec::new() }
    }
}

/// Reads the named sources, all at once. Never fails: what cannot be read in time is noted and left out.
pub fn load(keys: &[&'static str]) -> Sources {
    load_with(keys, false)
}

/// Like `load`, but whatever is remembered is served at once and read again in the background: for a
/// search box, where an answer now beats a perfect one later.
pub fn load_quick(keys: &[&'static str]) -> Sources {
    load_with(keys, !*ONE_SHOT)
}

fn load_with(keys: &[&'static str], quick: bool) -> Sources {
    let mut out = Sources::default();
    let mut waiting = Vec::new();
    for &key in keys {
        let cached = lookup(key);
        if let Some((age, v)) = &cached {
            if *age <= ttl(key) {
                out.map.insert(key.to_string(), v.clone());
                continue;
            }
        }
        let reading = start(key);
        if let (true, Some((_, v))) = (quick, &cached) {
            out.map.insert(key.to_string(), v.clone());
            continue;
        }
        waiting.push((key, cached, reading));
    }
    let deadline = Instant::now() + Duration::from_millis(if *ONE_SHOT { ONE_SHOT_BUDGET_MS } else { BUDGET_MS });
    for (key, cached, rx) in waiting {
        let got: Result<Arc<Value>, String> = match rx {
            Some(rx) => match rx.recv_timeout(deadline.saturating_duration_since(Instant::now())) {
                Ok(result) => result,
                Err(_) => Err("still reading".to_string()),
            },
            None => loop {
                // Another read of this source is under way: take its answer when it lands.
                let running = lock(&IN_FLIGHT).contains(&mem_key(key));
                if let Some((age, v)) = lookup(key) {
                    if age <= ttl(key) {
                        break Ok(v);
                    }
                }
                if !running {
                    break Err("could not be read just now".to_string());
                }
                if Instant::now() >= deadline {
                    break Err("still reading".to_string());
                }
                std::thread::sleep(Duration::from_millis(40));
            },
        };
        match (got, cached) {
            (Ok(v), _) => {
                out.map.insert(key.to_string(), v);
            }
            (Err(problem), Some((age, v))) => {
                out.map.insert(key.to_string(), v);
                out.notes.push(json!({ "source": key, "command": command_of(key), "problem": problem, "stale": true, "ageSeconds": age }));
            }
            (Err(problem), None) => {
                out.notes.push(json!({ "source": key, "command": command_of(key), "problem": problem, "stale": false }));
            }
        }
    }
    out.note_unavailable();
    out
}

/// Forgets everything remembered for the current data folder, in memory and in `cache/overview`.
pub fn forget() -> std::io::Result<()> {
    let prefix = format!("{}|", util::data_dir().display());
    lock(&MEM).retain(|k, _| !k.starts_with(&prefix));
    match std::fs::remove_dir_all(cache_dir()) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e),
        _ => Ok(()),
    }
}

// ---------- small readers for other domains' JSON ----------

pub fn st<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(|x| x.as_str()).unwrap_or("")
}

pub fn num(v: &Value, key: &str) -> i64 {
    v.get(key).and_then(|x| x.as_i64()).unwrap_or(0)
}

pub fn flag(v: &Value, key: &str) -> bool {
    v.get(key).and_then(|x| x.as_bool()).unwrap_or(false)
}

pub fn rows<'a>(v: &'a Value, key: &str) -> &'a [Value] {
    v.get(key).and_then(|x| x.as_array()).map(|a| a.as_slice()).unwrap_or(&[])
}

/// A string field as JSON: null when empty, so the page shows a dash.
pub fn opt(text: &str) -> Value {
    if text.is_empty() { Value::Null } else { json!(text) }
}

/// Reads an ISO 8601 time into this Mac's time zone.
pub fn when(text: &str) -> Option<DateTime<Local>> {
    DateTime::parse_from_rfc3339(text).ok().map(|d| d.with_timezone(&Local))
}

/// The same encoding as the page's `encodeURIComponent`, so `to` paths match the routes.
pub fn enc(id: &str) -> String {
    let mut out = String::with_capacity(id.len() + 8);
    for b in id.bytes() {
        if b.is_ascii_alphanumeric() || b"-_.!~*'()".contains(&b) {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

pub fn plural(n: i64, one: &str) -> String {
    if n == 1 { format!("1 {one}") } else { format!("{n} {one}s") }
}

/// Cuts long text for a table cell or a notification line.
pub fn clip(text: &str, max: usize) -> String {
    let one_line = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if one_line.chars().count() <= max {
        return one_line;
    }
    let cut: String = one_line.chars().take(max.saturating_sub(1)).collect();
    format!("{}…", cut.trim_end())
}

// ---------- actions, shaped like the page's ActionDef ----------

pub fn nav(label: &str, to: &str) -> Value {
    json!({ "label": label, "kind": "nav", "to": to })
}

fn act(kind: &str, label: &str, cmd: &str, args: Value, project: &str, tone: &str) -> Value {
    let mut a = json!({ "label": label, "kind": kind, "cmd": cmd, "args": args });
    if !project.is_empty() {
        a["project"] = json!(project);
    }
    if !tone.is_empty() {
        a["tone"] = json!(tone);
    }
    a
}

/// Starts or opens something. The page asks for a context first when none is set.
pub fn launch(label: &str, cmd: &str, args: Value, project: &str, tone: &str) -> Value {
    act("launch", label, cmd, args, project, tone)
}

/// Alters something. The owning command previews it and asks before anything destructive.
pub fn change(label: &str, cmd: &str, args: Value, project: &str, tone: &str) -> Value {
    act("change", label, cmd, args, project, tone)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encodes_like_the_page() {
        assert_eq!(enc("/Users/me/my app"), "%2FUsers%2Fme%2Fmy%20app");
        assert_eq!(enc("owner/repo#12"), "owner%2Frepo%2312");
        assert_eq!(enc("skills|ask|global"), "skills%7Cask%7Cglobal");
        assert_eq!(enc("a-b_c.d~e"), "a-b_c.d~e");
    }

    #[test]
    fn clips_and_counts() {
        assert_eq!(clip("one\n two   three", 40), "one two three");
        assert_eq!(clip("abcdefghij", 5), "abcd…");
        assert_eq!(plural(1, "commit"), "1 commit");
        assert_eq!(plural(3, "commit"), "3 commits");
    }

    #[test]
    fn missing_sources_read_as_empty() {
        let s = Sources::of(vec![("repos", json!({ "repos": [{ "id": "/p/a" }] }))]);
        assert_eq!(s.list("repos", "repos").len(), 1);
        assert!(s.list("sessions", "sessions").is_empty());
        assert!(s.get("sessions").is_null());
        assert!(!s.has("sessions"));
    }

    #[test]
    fn a_signed_out_source_says_so() {
        let mut s = Sources::of(vec![
            ("pullsYours", json!({ "available": false, "reason": "GitHub is not signed in.", "fix": "gh auth login", "yours": [] })),
            ("containers", json!({ "available": false, "reason": "Docker is not installed" })),
            ("sessions", json!({ "available": true, "sessions": [] })),
            ("prHistory", json!({ "pulls": [], "complete": true })),
        ]);
        s.note_unavailable();
        assert_eq!(s.notes.len(), 1, "{:?}", s.notes);
        assert_eq!(s.notes[0]["problem"], "GitHub is not signed in. To fix it: gh auth login");
        assert!(!s.answered("pullsYours") && s.answered("sessions") && !s.answered("repos"));
    }

    #[test]
    fn actions_carry_what_the_page_needs() {
        let a = launch("Answer", "sessions.show", json!({ "id": "s1" }), "/p/a", "primary");
        assert_eq!(a, json!({ "label": "Answer", "kind": "launch", "cmd": "sessions.show", "args": { "id": "s1" }, "project": "/p/a", "tone": "primary" }));
        assert_eq!(nav("Open", "/drift"), json!({ "label": "Open", "kind": "nav", "to": "/drift" }));
        assert!(change("Push", "repos.push", json!({}), "", "").get("project").is_none());
    }
}
