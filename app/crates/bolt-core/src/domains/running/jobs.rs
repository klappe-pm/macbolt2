//! jobs.*: launchd background jobs. Reads the three LaunchAgents/LaunchDaemons folders, `launchctl list`
//! for what is loaded, and `launchctl print` for each job's state, run count and last exit.
//! Jobs loaded without a plist file (submitted with `launchctl submit`) are listed too.

use super::common::{self, clip, ProjectIndex};
use crate::util::{self, Preview};
use anyhow::{anyhow, Result};
use chrono::{Datelike, Local, NaiveDateTime, TimeZone, Timelike};
use rayon::prelude::*;
use serde::Serialize;
use serde_json::{json, Map, Value};
use std::collections::{BTreeSet, HashMap};
use std::path::{Path, PathBuf};

const LAUNCHCTL: &str = "/bin/launchctl";

/// `launchctl list` prints "PID  Status  Label"; PID is "-" when the job is not running.
pub fn parse_launchctl_list(text: &str) -> HashMap<String, (Option<u32>, Option<i64>)> {
    let mut map = HashMap::new();
    for line in text.lines().skip(1) {
        let parts: Vec<&str> = line.split('\t').collect();
        if parts.len() < 3 {
            continue;
        }
        let label = parts[2].trim();
        if label.is_empty() {
            continue;
        }
        map.insert(label.to_string(), (parts[0].trim().parse().ok(), parts[1].trim().parse().ok()));
    }
    map
}

/// What `launchctl print <domain>/<label>` says about one job.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct PrintInfo {
    pub state: String,
    pub kind: String,
    pub program: String,
    pub arguments: Vec<String>,
    pub stdout: String,
    pub stderr: String,
    pub working_dir: String,
    /// The plist it was loaded from, when it came from a file.
    pub path: String,
    /// The program that loaded it, when it came from no file ("Code", "launchctl").
    pub submitted_by: String,
    pub runs: Option<u64>,
    pub last_exit: Option<i64>,
    /// `last exit code = (never exited)`: launchd says it has not ended yet.
    pub never_exited: bool,
    /// `last exit reason`, such as JETSAM_REASON_MEMORY_IDLE_EXIT. Print writes no exit code for these.
    pub exit_reason: String,
    pub pid: Option<u32>,
    /// Variable names only. Values are dropped while parsing.
    pub env_names: Vec<String>,
}

pub fn parse_print(text: &str) -> PrintInfo {
    let mut info = PrintInfo::default();
    let mut depth = 0usize;
    let mut block = String::new();
    let mut env: BTreeSet<String> = BTreeSet::new();
    for raw in text.lines() {
        let line = raw.trim();
        if line.is_empty() {
            continue;
        }
        if line == "}" {
            depth = depth.saturating_sub(1);
            if depth <= 1 {
                block.clear();
            }
            continue;
        }
        if let Some(name) = line.strip_suffix("= {").or_else(|| line.strip_suffix("=> {")) {
            depth += 1;
            if depth == 2 {
                block = name.trim().to_string();
            }
            continue;
        }
        if depth == 2 && block == "arguments" {
            info.arguments.push(line.to_string());
            continue;
        }
        if depth == 2 && block.ends_with("environment") {
            if let Some((name, _)) = line.split_once("=>") {
                let name = name.trim();
                if !name.is_empty() && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') {
                    env.insert(name.to_string());
                }
            }
            continue;
        }
        if depth != 1 {
            continue;
        }
        let Some((key, value)) = line.split_once(" = ") else { continue };
        let value = value.trim();
        match key.trim() {
            "state" => info.state = value.to_string(),
            "type" => info.kind = value.to_string(),
            "program" => info.program = value.to_string(),
            "stdout path" => info.stdout = value.to_string(),
            "stderr path" => info.stderr = value.to_string(),
            "working directory" => info.working_dir = value.to_string(),
            "path" if value.starts_with('/') => info.path = value.to_string(),
            "path" => {
                if let Some(who) = value.strip_prefix("(submitted by ") {
                    info.submitted_by = who.split(['[', ')']).next().unwrap_or("").trim().to_string();
                }
            }
            "runs" => info.runs = value.parse().ok(),
            "pid" => info.pid = value.parse().ok(),
            "last exit code" => {
                info.never_exited = value.contains("never exited");
                info.last_exit = value.split(':').next().and_then(|n| n.trim().parse().ok());
            }
            // "Killed: 9" or a bare number: a signal, kept as a negative code like `launchctl list` does.
            "last terminating signal" if info.last_exit.is_none() => {
                info.last_exit = value.rsplit(':').next().and_then(|n| n.trim().parse::<i64>().ok()).map(|n| -n.abs());
            }
            "last exit reason" => info.exit_reason = value.to_string(),
            _ => {}
        }
    }
    info.env_names = env.into_iter().collect();
    info
}

/// Turns a property list value into JSON. Environment values are replaced by their names on the way.
fn plist_to_json(value: &plist::Value) -> Value {
    match value {
        plist::Value::Dictionary(d) => {
            let mut map = Map::new();
            for (k, v) in d.iter() {
                if k == "EnvironmentVariables" {
                    let names: Vec<Value> = v.as_dictionary().map(|e| e.keys().map(|n| Value::String(n.clone())).collect()).unwrap_or_default();
                    map.insert(k.clone(), Value::Array(names));
                } else {
                    map.insert(k.clone(), plist_to_json(v));
                }
            }
            Value::Object(map)
        }
        plist::Value::Array(a) => Value::Array(a.iter().map(plist_to_json).collect()),
        plist::Value::Boolean(b) => Value::Bool(*b),
        plist::Value::String(s) => Value::String(s.clone()),
        plist::Value::Integer(i) => i.as_signed().map(|n| json!(n)).or_else(|| i.as_unsigned().map(|n| json!(n))).unwrap_or(Value::Null),
        plist::Value::Real(r) => json!(r),
        plist::Value::Date(d) => {
            let t: std::time::SystemTime = d.to_owned().into();
            Value::String(chrono::DateTime::<Local>::from(t).to_rfc3339_opts(chrono::SecondsFormat::Secs, false))
        }
        plist::Value::Data(d) => Value::String(format!("({} bytes of data)", d.len())),
        _ => Value::Null,
    }
}

/// Reads a job's plist (XML or binary) as JSON. `None` when it is not a property list with a Label.
pub fn read_plist(bytes: &[u8]) -> Option<Map<String, Value>> {
    let value: plist::Value = plist::from_bytes(bytes).ok()?;
    match plist_to_json(&value) {
        Value::Object(map) if map.get("Label").and_then(|l| l.as_str()).is_some() => Some(map),
        _ => None,
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct Cal {
    pub minute: Option<u32>,
    pub hour: Option<u32>,
    pub day: Option<u32>,
    pub weekday: Option<u32>,
    pub month: Option<u32>,
}

/// `StartCalendarInterval` is one dictionary or a list of them. A key left out means "every".
pub fn calendar_entries(plist: &Map<String, Value>) -> Vec<Cal> {
    let one = |v: &Value| -> Option<Cal> {
        let o = v.as_object()?;
        let n = |k: &str| o.get(k).and_then(|x| x.as_u64()).map(|x| x as u32);
        Some(Cal { minute: n("Minute"), hour: n("Hour"), day: n("Day"), weekday: n("Weekday").map(|w| w % 7), month: n("Month") })
    };
    match plist.get("StartCalendarInterval") {
        Some(Value::Array(a)) => a.iter().filter_map(one).collect(),
        Some(v) => one(v).into_iter().collect(),
        None => Vec::new(),
    }
}

const WEEKDAYS: [&str; 7] = ["Sundays", "Mondays", "Tuesdays", "Wednesdays", "Thursdays", "Fridays", "Saturdays"];
const MONTHS: [&str; 12] = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

fn cal_words(c: &Cal) -> String {
    let time = match (c.hour, c.minute) {
        (Some(h), Some(m)) => format!("at {h:02}:{m:02}"),
        (Some(h), None) => format!("every minute from {h:02}:00 to {h:02}:59"),
        (None, Some(m)) => format!("every hour at :{m:02}"),
        (None, None) => "every minute".to_string(),
    };
    let mut days: Vec<String> = Vec::new();
    if let Some(w) = c.weekday {
        days.push(WEEKDAYS[(w % 7) as usize].to_string());
    }
    if let Some(d) = c.day {
        days.push(format!("day {d} of the month"));
    }
    let mut day = days.join(" and ");
    if let Some(m) = c.month.filter(|m| (1..=12).contains(m)) {
        day = if day.is_empty() { format!("in {}", MONTHS[(m - 1) as usize]) } else { format!("{day} in {}", MONTHS[(m - 1) as usize]) };
    }
    let text = if day.is_empty() {
        match (c.hour, c.minute) {
            (Some(_), _) => format!("daily {time}"),
            _ => time,
        }
    } else {
        format!("{day} {time}")
    };
    capitalise(&text)
}

fn capitalise(text: &str) -> String {
    let mut chars = text.chars();
    match chars.next() {
        Some(first) => first.to_uppercase().collect::<String>() + chars.as_str(),
        None => String::new(),
    }
}

fn interval_words(secs: u64) -> String {
    let unit = |n: u64, one: &str, many: &str| if n == 1 { format!("Every {one}") } else { format!("Every {n} {many}") };
    if secs == 0 {
        "On demand".to_string()
    } else if secs % 86_400 == 0 {
        unit(secs / 86_400, "day", "days")
    } else if secs % 3600 == 0 {
        unit(secs / 3600, "hour", "hours")
    } else if secs % 60 == 0 {
        unit(secs / 60, "minute", "minutes")
    } else {
        unit(secs, "second", "seconds")
    }
}

/// When a job runs, in plain words, and the kind of trigger.
pub fn schedule_words(plist: &Map<String, Value>) -> (String, &'static str) {
    let cal = calendar_entries(plist);
    if !cal.is_empty() {
        let mut words: Vec<String> = cal.iter().take(3).map(cal_words).collect();
        if cal.len() > 3 {
            words.push(format!("and {} more times", cal.len() - 3));
        }
        return (words.join("; "), "calendar");
    }
    if let Some(secs) = plist.get("StartInterval").and_then(|v| v.as_u64()).filter(|s| *s > 0) {
        return (interval_words(secs), "interval");
    }
    let keep_alive = match plist.get("KeepAlive") {
        Some(Value::Bool(b)) => *b,
        Some(Value::Object(_)) => true,
        _ => false,
    };
    if keep_alive {
        return ("Kept running".to_string(), "keepAlive");
    }
    if plist.contains_key("WatchPaths") || plist.contains_key("QueueDirectories") {
        return ("When a watched folder changes".to_string(), "watch");
    }
    if plist.get("RunAtLoad").and_then(|v| v.as_bool()).unwrap_or(false) {
        return ("At login".to_string(), "login");
    }
    ("On demand".to_string(), "demand")
}

fn cal_matches(c: &Cal, t: &NaiveDateTime) -> bool {
    if c.minute.is_some_and(|m| m != t.minute()) || c.hour.is_some_and(|h| h != t.hour()) || c.month.is_some_and(|m| m != t.month()) {
        return false;
    }
    let weekday = t.weekday().num_days_from_sunday();
    match (c.day, c.weekday) {
        // Like cron: when both are given, either one matching is enough.
        (Some(d), Some(w)) => d == t.day() || w == weekday,
        (Some(d), None) => d == t.day(),
        (None, Some(w)) => w == weekday,
        (None, None) => true,
    }
}

/// The next minute after `now` that any calendar entry matches, looking at most a year ahead.
pub fn next_run(cal: &[Cal], now: NaiveDateTime) -> Option<NaiveDateTime> {
    if cal.is_empty() {
        return None;
    }
    let mut t = now.with_second(0)?.with_nanosecond(0)? + chrono::Duration::minutes(1);
    for _ in 0..(366 * 24 * 60) {
        if cal.iter().any(|c| cal_matches(c, &t)) {
            return Some(t);
        }
        t += chrono::Duration::minutes(1);
    }
    None
}

fn local_iso(t: NaiveDateTime) -> Option<String> {
    local_iso_in(&Local, t)
}

/// A local time as RFC 3339. A time inside a clock-change gap (02:30 on the spring-forward day) does not
/// exist; launchd runs the job at the first real minute after it, so that is the time given.
fn local_iso_in<Tz: TimeZone>(zone: &Tz, t: NaiveDateTime) -> Option<String>
where
    Tz::Offset: std::fmt::Display,
{
    (0..=180).find_map(|m| zone.from_local_datetime(&(t + chrono::Duration::minutes(m))).earliest()).map(|d| d.to_rfc3339_opts(chrono::SecondsFormat::Secs, false))
}

/// One row of the Background jobs screen.
#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Job {
    /// "<scope>:<label>".
    pub id: String,
    pub label: String,
    /// "user", "all", "system" or "loaded" (loaded with no plist file).
    pub scope: String,
    pub scope_label: String,
    pub plist_path: Option<String>,
    pub plist_display: Option<String>,
    pub program: String,
    pub program_display: String,
    pub arguments: Vec<String>,
    pub command_line: String,
    pub working_dir: Option<String>,
    pub schedule: String,
    pub schedule_kind: String,
    pub run_at_load: bool,
    pub keep_alive: bool,
    pub disabled: bool,
    pub loaded: bool,
    pub pid: Option<u32>,
    /// "Running", "Waiting", "Failed", "Not loaded" or "Turned off".
    pub state: String,
    pub last_exit: Option<i64>,
    pub last_exit_text: String,
    /// Loaded, not running, and the last run ended in an error.
    pub failed: bool,
    pub runs: Option<u64>,
    pub stdout_path: Option<String>,
    pub stderr_path: Option<String>,
    pub project: Option<String>,
    pub project_name: Option<String>,
    /// True when MacBolt may start and stop it (your own jobs only).
    pub can_control: bool,
    pub next_run: Option<String>,
    /// Where the row's facts come from.
    pub source: String,
}

fn exit_text(code: Option<i64>, running: bool, runs: Option<u64>) -> String {
    match code {
        None if runs == Some(0) => "Never ran".to_string(),
        None => String::new(),
        Some(0) if running => String::new(),
        Some(0) => "0 (ok)".to_string(),
        Some(n) if n < 0 => format!("Stopped by signal {}", -n),
        Some(n) => format!("{n} (error)"),
    }
}

fn plain_label(label: &str) -> bool {
    !label.is_empty() && label.len() <= 200 && !label.starts_with('-') && label.chars().all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '_' || c == '-')
}

fn scope_label(scope: &str) -> &'static str {
    match scope {
        "user" => "Yours",
        "all" => "All users",
        "system" => "System",
        _ => "Loaded, no file",
    }
}

fn non_empty(text: &str) -> Option<String> {
    if text.is_empty() { None } else { Some(text.to_string()) }
}

/// Builds a row from a plist (when there is one), the `launchctl list` entry and `launchctl print`.
pub fn build_job(
    scope: &str,
    label: &str,
    plist_path: Option<&Path>,
    plist: Option<&Map<String, Value>>,
    listed: Option<(Option<u32>, Option<i64>)>,
    print: Option<&PrintInfo>,
    projects: &ProjectIndex,
    now: NaiveDateTime,
) -> Job {
    let empty = Map::new();
    let p = plist.unwrap_or(&empty);
    let text = |k: &str| p.get(k).and_then(|v| v.as_str()).unwrap_or("").to_string();
    let mut arguments: Vec<String> =
        p.get("ProgramArguments").and_then(|v| v.as_array()).map(|a| a.iter().filter_map(|x| x.as_str().map(|s| s.to_string())).collect()).unwrap_or_default();
    let mut program = text("Program");
    if program.is_empty() {
        program = arguments.first().cloned().unwrap_or_default();
    }
    if let Some(info) = print {
        if program.is_empty() {
            program = info.program.clone();
        }
        if arguments.is_empty() {
            arguments = info.arguments.clone();
        }
    }
    let working_dir = non_empty(&text("WorkingDirectory")).or_else(|| print.and_then(|i| non_empty(&i.working_dir)));
    let stdout_path = non_empty(&text("StandardOutPath")).or_else(|| print.and_then(|i| non_empty(&i.stdout)));
    let stderr_path = non_empty(&text("StandardErrorPath")).or_else(|| print.and_then(|i| non_empty(&i.stderr)));

    let loaded = listed.is_some() || print.is_some();
    let pid = listed.and_then(|l| l.0).or_else(|| print.and_then(|i| i.pid));
    let runs = print.and_then(|i| i.runs);
    // `launchctl print` knows "never exited"; `launchctl list` prints 0 for that, so prefer print.
    // A job that ended on a signal (crash, SIGKILL, jetsam) has no exit code in print, only in the list.
    let last_exit = match print {
        Some(info) if info.last_exit.is_some() || info.never_exited => info.last_exit,
        _ => listed.and_then(|l| l.1),
    };
    // launchd ends idle on-demand jobs to free memory; that is how they are meant to stop.
    let idle_exit = print.is_some_and(|i| i.exit_reason.contains("IDLE_EXIT"));
    let disabled = p.get("Disabled").and_then(|v| v.as_bool()).unwrap_or(false);
    let failed = loaded && pid.is_none() && last_exit.unwrap_or(0) != 0 && !idle_exit;
    let state = if pid.is_some() {
        "Running"
    } else if failed {
        "Failed"
    } else if loaded {
        "Waiting"
    } else if disabled {
        "Turned off"
    } else {
        "Not loaded"
    };

    let (schedule, schedule_kind) = if plist.is_some() {
        schedule_words(p)
    } else if print.map(|i| i.kind.as_str()) == Some("Submitted") {
        let who = print.map(|i| i.submitted_by.as_str()).filter(|w| !w.is_empty()).unwrap_or("a program");
        (format!("Loaded by {who}, no schedule file"), "submitted")
    } else {
        ("Not known (no plist file)".to_string(), "unknown")
    };
    let keep_alive = matches!(p.get("KeepAlive"), Some(Value::Bool(true)) | Some(Value::Object(_)));

    let mut places: Vec<&str> = Vec::new();
    if let Some(dir) = working_dir.as_deref() {
        places.push(dir);
    }
    places.push(&program);
    places.extend(arguments.iter().map(|a| a.as_str()));
    let project = places.iter().find_map(|path| projects.of(&util::expand(path).to_string_lossy()));

    // An app's own helper (an updater loaded by the app itself) is the app's to run, not MacBolt's.
    let app_owned = scope == "loaded" && program.contains(".app/Contents/");
    let can_control = (scope == "user" || scope == "loaded") && plain_label(label) && !app_owned;
    let next = if loaded || scope != "user" { next_run(&calendar_entries(p), now).and_then(local_iso) } else { None };
    let command_line = if arguments.is_empty() { program.clone() } else { arguments.iter().map(|a| util::shell_quote(a)).collect::<Vec<_>>().join(" ") };
    let command_line = common::redact(&command_line);
    let arguments = common::redact_args(&arguments);
    Job {
        id: format!("{scope}:{label}"),
        label: label.to_string(),
        scope: scope.to_string(),
        scope_label: scope_label(scope).to_string(),
        plist_path: plist_path.map(|p| p.to_string_lossy().to_string()),
        plist_display: plist_path.map(util::tilde),
        program_display: util::tilde(&util::expand(&program)),
        program,
        command_line: clip(&command_line, 2000),
        arguments,
        working_dir,
        schedule,
        schedule_kind: schedule_kind.to_string(),
        run_at_load: p.get("RunAtLoad").and_then(|v| v.as_bool()).unwrap_or(false),
        keep_alive,
        disabled,
        loaded,
        pid,
        state: state.to_string(),
        last_exit_text: if idle_exit && pid.is_none() { "Ended while idle (launchd freed its memory)".to_string() } else { exit_text(last_exit, pid.is_some(), runs) },
        last_exit,
        failed,
        runs,
        stdout_path,
        stderr_path,
        project_name: project.as_ref().map(|(_, n)| n.clone()),
        project: project.map(|(p, _)| p),
        can_control,
        next_run: next,
        source: match plist_path {
            Some(path) => util::tilde(path),
            None => "launchctl print".to_string(),
        },
    }
}

struct Read {
    jobs: Vec<Job>,
    plists: HashMap<String, Map<String, Value>>,
    prints: HashMap<String, PrintInfo>,
    uid: u32,
}

fn folders() -> Vec<(PathBuf, &'static str)> {
    vec![
        (util::home().join("Library/LaunchAgents"), "user"),
        (PathBuf::from("/Library/LaunchAgents"), "all"),
        (PathBuf::from("/Library/LaunchDaemons"), "system"),
    ]
}

fn print_target(scope: &str, uid: u32, label: &str) -> String {
    if scope == "system" { format!("system/{label}") } else { format!("gui/{uid}/{label}") }
}

/// Reads the folders and asks launchd. When `launchctl list` itself fails, this is an error: without it
/// every job would look unloaded and "Load" would be offered for jobs that are running.
/// What `launchctl list` said, or why it must not be trusted. An empty map would make every job look
/// unloaded and offer to load it again, so a failed read is an error, not an empty list.
fn listed_jobs(out: &util::Output) -> Result<HashMap<String, (Option<u32>, Option<i64>)>> {
    if !out.ok {
        return Err(anyhow!("launchctl list did not answer (exit {}): {}", out.code, out.stderr.trim()));
    }
    Ok(parse_launchctl_list(&out.stdout))
}

fn read_all() -> Result<Read> {
    let uid = common::my_uid();
    let (projects, listed) = rayon::join(ProjectIndex::load, || listed_jobs(&util::run(LAUNCHCTL, &["list"], None, 8)?));
    let listed = listed?;
    // (scope, label, plist path, plist)
    let mut found: Vec<(&'static str, String, Option<PathBuf>, Option<Map<String, Value>>)> = Vec::new();
    for (folder, scope) in folders() {
        let Ok(entries) = std::fs::read_dir(&folder) else { continue };
        let mut names: Vec<PathBuf> = entries.filter_map(|e| e.ok()).map(|e| e.path()).filter(|p| p.extension().map(|x| x == "plist").unwrap_or(false)).collect();
        names.sort();
        for path in names.into_iter().take(400) {
            let Some(plist) = std::fs::read(&path).ok().and_then(|bytes| read_plist(&bytes)) else { continue };
            let label = plist.get("Label").and_then(|l| l.as_str()).unwrap_or("").to_string();
            found.push((scope, label, Some(path), Some(plist)));
        }
    }
    let known: BTreeSet<String> = found.iter().map(|f| f.1.clone()).collect();
    let mut extra: Vec<&String> = listed
        .keys()
        .filter(|label| !known.contains(*label) && !label.starts_with("com.apple.") && !label.starts_with("application.") && plain_label(label))
        .collect();
    extra.sort();
    for label in extra.into_iter().take(100) {
        found.push(("loaded", label.clone(), None, None));
    }
    let prints: Vec<Option<PrintInfo>> = found
        .par_iter()
        .map(|(scope, label, _, _)| {
            if !plain_label(label) {
                return None;
            }
            // A plist that is not loaded has nothing to print: skip the call for your own unloaded jobs.
            if *scope != "system" && !listed.contains_key(label) {
                return None;
            }
            util::run(LAUNCHCTL, &["print", &print_target(scope, uid, label)], None, 5).ok().filter(|o| o.ok).map(|o| parse_print(&o.stdout))
        })
        .collect();
    let now = Local::now().naive_local();
    let mut jobs = Vec::new();
    let mut plist_map = HashMap::new();
    let mut print_map = HashMap::new();
    for ((scope, label, path, plist), print) in found.into_iter().zip(prints) {
        if scope == "loaded" {
            // Loaded with no file of yours: keep it only when launchd can describe it and it is not Apple's.
            let Some(info) = &print else { continue };
            if info.path.starts_with("/System/") || info.program.starts_with("/System/") {
                continue;
            }
        }
        let job = build_job(scope, &label, path.as_deref(), plist.as_ref(), listed.get(&label).copied(), print.as_ref(), &projects, now);
        if let Some(plist) = plist {
            plist_map.insert(job.id.clone(), plist);
        }
        if let Some(print) = print {
            print_map.insert(job.id.clone(), print);
        }
        jobs.push(job);
    }
    jobs.sort_by(|a, b| {
        let rank = |j: &Job| (!j.failed, j.pid.is_none(), !j.can_control, j.label.to_lowercase());
        rank(a).cmp(&rank(b))
    });
    Ok(Read { jobs, plists: plist_map, prints: print_map, uid })
}

pub fn list(_args: &Value) -> Result<Value> {
    let read = read_all()?;
    let jobs = &read.jobs;
    Ok(json!({
        "counts": {
            "total": jobs.len(),
            "running": jobs.iter().filter(|j| j.pid.is_some()).count(),
            "failed": jobs.iter().filter(|j| j.failed).count(),
            "yours": jobs.iter().filter(|j| j.can_control).count(),
        },
        "jobs": jobs,
        "folders": folders().iter().map(|(p, scope)| json!({ "path": util::tilde(p), "scope": scope, "scopeLabel": scope_label(scope) })).collect::<Vec<_>>(),
        "sources": { "state": "launchctl list", "detail": "launchctl print" },
    }))
}

/// A plist value as one line of text for the field table.
fn show(value: &Value) -> String {
    match value {
        Value::String(s) => s.clone(),
        Value::Bool(b) => if *b { "Yes" } else { "No" }.to_string(),
        Value::Number(n) => n.to_string(),
        Value::Array(a) if a.iter().all(|x| x.is_string()) => a.iter().filter_map(|x| x.as_str()).map(util::shell_quote).collect::<Vec<_>>().join(" "),
        Value::Null => String::new(),
        other => other.to_string(),
    }
}

fn plist_fields(plist: &Map<String, Value>, source: &str) -> Vec<Value> {
    plist
        .iter()
        .map(|(key, value)| {
            let text = if key == "EnvironmentVariables" {
                let names = value.as_array().map(|a| a.iter().filter_map(|x| x.as_str()).collect::<Vec<_>>().join(", ")).unwrap_or_default();
                format!("{names} (names only)")
            } else {
                clip(&common::redact(&show(value)), 2000)
            };
            json!({ "key": key, "value": text, "source": source })
        })
        .collect()
}

pub fn get(args: &Value) -> Result<Value> {
    // Takes the row's id ("user:com.me.job") or just the label.
    let id: String = util::arg_opt(args, "id").or_else(|| util::arg_opt(args, "label")).ok_or_else(|| anyhow!("missing argument: id"))?;
    let read = read_all()?;
    let Some(job) = read.jobs.iter().find(|j| j.id == id || j.label == id) else {
        return Ok(json!({ "found": false, "id": id, "reason": "That job is not loaded and has no plist file any more." }));
    };
    let plist = read.plists.get(&job.id);
    let print = read.prints.get(&job.id);
    let fields = match (plist, job.plist_display.as_deref()) {
        (Some(p), Some(source)) => plist_fields(p, source),
        _ => Vec::new(),
    };
    let mut env: BTreeSet<String> = print.map(|i| i.env_names.iter().cloned().collect()).unwrap_or_default();
    if let Some(names) = plist.and_then(|p| p.get("EnvironmentVariables")).and_then(|v| v.as_array()) {
        env.extend(names.iter().filter_map(|x| x.as_str().map(|s| s.to_string())));
    }
    let mut logs = Vec::new();
    let mut seen: Vec<&str> = Vec::new();
    let mut all_days: Vec<Vec<common::DayCount>> = Vec::new();
    for (kind, path) in [("Output", job.stdout_path.as_deref()), ("Errors", job.stderr_path.as_deref())] {
        let Some(path) = path else { continue };
        if seen.contains(&path) {
            continue;
        }
        seen.push(path);
        let (tail, days) = common::read_log(path, 40);
        // Each log carries its own counts, so a day is never said to be "further back" in a log that has no line on it.
        logs.push(json!({ "kind": kind, "which": if kind == "Output" { "out" } else { "err" }, "log": tail, "byDay": days }));
        all_days.push(days);
    }
    let by_day = merge_days(&all_days);
    let target = print_target(&job.scope, read.uid, &job.label);
    Ok(json!({
        "found": true,
        "job": job,
        "fields": fields,
        "launchd": print.map(|i| json!({
            "state": i.state,
            "type": i.kind,
            "runs": i.runs,
            "lastExit": i.last_exit,
            "pid": i.pid,
            "program": i.program,
            "arguments": common::redact_args(&i.arguments),
            "source": format!("launchctl print {target}"),
        })),
        "envNames": env,
        "logs": logs,
        "logByDay": by_day,
        "target": target,
    }))
}

/// The lines of several logs added up per day, oldest day first.
fn merge_days(logs: &[Vec<common::DayCount>]) -> Vec<common::DayCount> {
    let mut sum: std::collections::BTreeMap<&str, u64> = std::collections::BTreeMap::new();
    for d in logs.iter().flatten() {
        *sum.entry(d.day.as_str()).or_default() += d.lines;
    }
    sum.into_iter().map(|(day, lines)| common::DayCount { day: day.to_string(), lines }).collect()
}

fn find_controllable<'a>(args: &Value, jobs: &'a [Job]) -> Result<&'a Job> {
    let id: String = util::arg(args, "id")?;
    let job = jobs.iter().find(|j| j.id == id).ok_or_else(|| anyhow!("That job is not in the Background jobs list, so nothing was changed."))?;
    if !job.can_control {
        let owner = match job.scope.as_str() {
            "system" => "the system",
            "all" => "all users",
            _ => "an app that loaded it itself",
        };
        return Err(anyhow!("{} belongs to {owner}. MacBolt only starts and stops your own jobs.", job.label));
    }
    Ok(job)
}

/// The launchctl arguments that start a job: `kickstart` when it is loaded, `bootstrap` when it is not.
fn start_command(job: &Job, uid: u32) -> Result<Vec<String>> {
    if job.loaded {
        Ok(vec!["kickstart".into(), format!("gui/{uid}/{}", job.label)])
    } else if let Some(plist) = &job.plist_path {
        Ok(vec!["bootstrap".into(), format!("gui/{uid}"), plist.clone()])
    } else {
        Err(anyhow!("{} is not loaded and has no plist file, so there is nothing to start.", job.label))
    }
}

fn start_in(args: &Value, jobs: &[Job], uid: u32) -> Result<Option<(Value, Vec<String>, String)>> {
    let job = find_controllable(args, jobs)?;
    let command = start_command(job, uid)?;
    let refs: Vec<&str> = command.iter().map(|s| s.as_str()).collect();
    let effect = if job.loaded {
        format!("Asks launchd to run {} now.", job.label)
    } else {
        format!("Loads {} into launchd. It then runs on its schedule ({}).", job.label, job.schedule.to_lowercase())
    };
    let preview = Preview { effect, command: util::shell_line("launchctl", &refs), cwd: None, destructive: false };
    if let Some(v) = util::guard(args, &preview) {
        return Ok(Some((v, Vec::new(), String::new())));
    }
    Ok(Some((Value::Null, command, job.label.clone())))
}

pub fn start(args: &Value) -> Result<Value> {
    util::arg::<String>(args, "id")?;
    let read = read_all()?;
    match start_in(args, &read.jobs, read.uid)? {
        Some((_, command, label)) if !command.is_empty() => {
            let refs: Vec<&str> = command.iter().map(|s| s.as_str()).collect();
            let out = util::run(LAUNCHCTL, &refs, None, 15)?;
            let message = if out.ok { format!("Started {label}") } else { format!("launchd would not start {label}") };
            Ok(util::done(&message, Some(&out)))
        }
        Some((v, _, _)) => Ok(v),
        None => Err(anyhow!("nothing to do")),
    }
}

fn stop_in(args: &Value, jobs: &[Job], uid: u32) -> Result<Option<(Value, Vec<String>, String)>> {
    let job = find_controllable(args, jobs)?;
    if job.pid.is_none() {
        return Err(anyhow!("{} is not running, so there is nothing to stop.", job.label));
    }
    let command = vec!["kill".to_string(), "SIGTERM".to_string(), format!("gui/{uid}/{}", job.label)];
    let refs: Vec<&str> = command.iter().map(|s| s.as_str()).collect();
    let note = if job.keep_alive {
        " It is set to keep running, so launchd may start it again."
    } else if job.scope == "loaded" {
        " It was loaded without a file, so whatever loaded it may start it again."
    } else {
        ""
    };
    let preview = Preview {
        effect: format!("Asks launchd to stop {} until it next starts.{note}", job.label),
        command: util::shell_line("launchctl", &refs),
        cwd: None,
        destructive: true,
    };
    if let Some(v) = util::guard(args, &preview) {
        return Ok(Some((v, Vec::new(), String::new())));
    }
    Ok(Some((Value::Null, command, job.label.clone())))
}

pub fn stop(args: &Value) -> Result<Value> {
    util::arg::<String>(args, "id")?;
    let read = read_all()?;
    match stop_in(args, &read.jobs, read.uid)? {
        Some((_, command, label)) if !command.is_empty() => {
            let refs: Vec<&str> = command.iter().map(|s| s.as_str()).collect();
            let out = util::run(LAUNCHCTL, &refs, None, 15)?;
            let message = if out.ok { format!("Stopped {label}") } else { format!("launchd would not stop {label}") };
            Ok(util::done(&message, Some(&out)))
        }
        Some((v, _, _)) => Ok(v),
        None => Err(anyhow!("nothing to do")),
    }
}

/// Opens one of the job's own log files with the Mac's default app. The path comes from the job, never from the page.
pub fn open_log(args: &Value) -> Result<Value> {
    let id: String = util::arg(args, "id")?;
    let which = util::arg_opt::<String>(args, "which").unwrap_or_else(|| "out".to_string());
    let read = read_all()?;
    let job = read.jobs.iter().find(|j| j.id == id).ok_or_else(|| anyhow!("That job is not in the Background jobs list."))?;
    let path = match which.as_str() {
        "err" => job.stderr_path.as_ref().or(job.stdout_path.as_ref()),
        _ => job.stdout_path.as_ref().or(job.stderr_path.as_ref()),
    }
    .ok_or_else(|| anyhow!("{} does not write a log file.", job.label))?;
    let full = util::expand(path);
    if !full.is_absolute() || !full.is_file() {
        return Err(anyhow!("The log file {} does not exist yet.", util::tilde(&full)));
    }
    let target = full.to_string_lossy().to_string();
    // A plist can name any file as its log, also one that runs when opened.
    util::check_open(&target)?;
    let preview = Preview { effect: format!("Opens the log of {}.", job.label), command: util::shell_line("open", &[&target]), cwd: None, destructive: false };
    if let Some(v) = util::guard(args, &preview) {
        return Ok(v);
    }
    let out = util::open_with(&target, None)?;
    Ok(util::done(&format!("Opened {}", util::tilde(&full)), Some(&out)))
}

/// Opens the job's plist file in the editor. The path is the one the folder read gave, never one from the page.
/// The job the page names and its plist file: the only file `jobs.openFile` and `jobs.reveal` ever touch.
/// The path comes from the list, never from the page.
fn plist_of<'a>(args: &Value, jobs: &'a [Job]) -> Result<(&'a Job, &'a str)> {
    let id: String = util::arg(args, "id")?;
    let job = jobs.iter().find(|j| j.id == id).ok_or_else(|| anyhow!("That job is not in the Background jobs list."))?;
    let path = job.plist_path.as_deref().ok_or_else(|| anyhow!("{} has no plist file: it was loaded with launchctl.", job.label))?;
    Ok((job, path))
}

/// Opens the job's plist file in the editor (previewed and guarded by `open_in_editor`).
pub fn open_file(args: &Value) -> Result<Value> {
    let read = read_all()?;
    let (_, path) = plist_of(args, &read.jobs)?;
    util::open_in_editor(args, Path::new(path), None)
}

/// Shows the job's plist file in Finder.
pub fn reveal(args: &Value) -> Result<Value> {
    let read = read_all()?;
    let (job, path) = plist_of(args, &read.jobs)?;
    let preview = Preview { effect: format!("Shows {} in Finder.", job.plist_display.clone().unwrap_or_default()), command: util::shell_line("open", &["-R", path]), cwd: None, destructive: false };
    if let Some(v) = util::guard(args, &preview) {
        return Ok(v);
    }
    let out = util::run("/usr/bin/open", &["-R", path], None, 15)?;
    Ok(util::done("Shown in Finder", Some(&out)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::NaiveDate;

    const PLIST: &str = r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>com.me.drift-report</string>
  <key>ProgramArguments</key><array><string>/bin/sh</string><string>/p/config/scripts/drift report.sh</string></array>
  <key>StartCalendarInterval</key><dict><key>Hour</key><integer>6</integer><key>Minute</key><integer>0</integer></dict>
  <key>RunAtLoad</key><false/>
  <key>StandardOutPath</key><string>/tmp/drift.log</string>
  <key>StandardErrorPath</key><string>/tmp/drift.err</string>
  <key>EnvironmentVariables</key><dict><key>API_TOKEN</key><string>sk-secret-value</string><key>PATH</key><string>/usr/bin</string></dict>
</dict></plist>"#;

    fn now() -> NaiveDateTime {
        // A Thursday.
        NaiveDate::from_ymd_opt(2026, 12, 24).unwrap().and_hms_opt(14, 30, 20).unwrap()
    }

    #[test]
    fn parses_launchctl_list() {
        let map = parse_launchctl_list("PID\tStatus\tLabel\n-\t0\tus.zoom.updater\n82552\t0\tlocal.reviews\n-\t78\tcom.me.drift-report\n-\t-15\tcom.me.killed\nbad line\n");
        assert_eq!(map["us.zoom.updater"], (None, Some(0)));
        assert_eq!(map["local.reviews"], (Some(82552), Some(0)));
        assert_eq!(map["com.me.drift-report"], (None, Some(78)));
        assert_eq!(map["com.me.killed"], (None, Some(-15)));
        assert_eq!(map.len(), 4);
    }

    const PRINT: &str = "gui/501/local.reviews = {\n\tactive count = 1\n\tpath = (submitted by launchctl[82551])\n\ttype = Submitted\n\tstate = running\n\n\tprogram = /usr/bin/python3\n\targuments = {\n\t\t/usr/bin/python3\n\t\t/private/tmp/x/watch.py\n\t}\n\n\tstdout path = /private/tmp/x/log\n\tstderr path = /private/tmp/x/errors\n\tinherited environment = {\n\t\tSSH_AUTH_SOCK => /var/run/secret-socket\n\t}\n\n\tdefault environment = {\n\t\tPATH => /usr/bin:/bin\n\t}\n\n\tenvironment = {\n\t\tAPI_TOKEN => sk-secret-value\n\t}\n\n\tdomain = gui/501 [100023]\n\truns = 3\n\tpid = 82552\n\tlast exit code = (never exited)\n\n\tresource coalition = {\n\t\tID = 9496\n\t\tstate = active\n\t\tname = local.reviews\n\t}\n}\n";

    #[test]
    fn parses_launchctl_print_without_env_values() {
        let info = parse_print(PRINT);
        assert_eq!(info.state, "running");
        assert_eq!(info.kind, "Submitted");
        assert_eq!(info.program, "/usr/bin/python3");
        assert_eq!(info.arguments, vec!["/usr/bin/python3", "/private/tmp/x/watch.py"]);
        assert_eq!(info.stdout, "/private/tmp/x/log");
        assert_eq!(info.path, "");
        assert_eq!(info.submitted_by, "launchctl");
        assert_eq!((info.runs, info.pid, info.last_exit), (Some(3), Some(82552), None));
        assert_eq!(info.env_names, vec!["API_TOKEN", "PATH", "SSH_AUTH_SOCK"]);
        assert!(!format!("{info:?}").contains("sk-secret"));
        let failed = parse_print("gui/501/x = {\n\tpath = /Users/me/Library/LaunchAgents/x.plist\n\tstate = not running\n\truns = 12\n\tlast exit code = 78: EX_CONFIG\n}\n");
        assert_eq!(failed.last_exit, Some(78));
        assert_eq!(failed.path, "/Users/me/Library/LaunchAgents/x.plist");
        assert_eq!(failed.pid, None);
    }

    #[test]
    fn reads_a_plist_and_keeps_env_names_only() {
        let plist = read_plist(PLIST.as_bytes()).unwrap();
        assert_eq!(plist["Label"], "com.me.drift-report");
        assert_eq!(plist["EnvironmentVariables"], json!(["API_TOKEN", "PATH"]));
        assert!(!serde_json::to_string(&plist).unwrap().contains("sk-secret"));
        let fields = plist_fields(&plist, "~/Library/LaunchAgents/x.plist");
        let args = fields.iter().find(|f| f["key"] == "ProgramArguments").unwrap();
        assert_eq!(args["value"], "/bin/sh '/p/config/scripts/drift report.sh'");
        let env = fields.iter().find(|f| f["key"] == "EnvironmentVariables").unwrap();
        assert_eq!(env["value"], "API_TOKEN, PATH (names only)");
        assert!(read_plist(b"not a plist").is_none());
        assert!(read_plist(b"<plist version=\"1.0\"><dict><key>Program</key><string>/bin/true</string></dict></plist>").is_none());
    }

    fn plist_with(body: &str) -> Map<String, Value> {
        read_plist(format!("<plist version=\"1.0\"><dict><key>Label</key><string>x</string>{body}</dict></plist>").as_bytes()).unwrap()
    }

    #[test]
    fn says_schedules_in_plain_words() {
        assert_eq!(schedule_words(&read_plist(PLIST.as_bytes()).unwrap()), ("Daily at 06:00".to_string(), "calendar"));
        let weekly = plist_with("<key>StartCalendarInterval</key><array><dict><key>Weekday</key><integer>1</integer><key>Hour</key><integer>9</integer><key>Minute</key><integer>30</integer></dict><dict><key>Minute</key><integer>15</integer></dict></array>");
        assert_eq!(schedule_words(&weekly).0, "Mondays at 09:30; Every hour at :15");
        let monthly = plist_with("<key>StartCalendarInterval</key><dict><key>Day</key><integer>1</integer><key>Hour</key><integer>6</integer><key>Minute</key><integer>5</integer></dict>");
        assert_eq!(schedule_words(&monthly).0, "Day 1 of the month at 06:05");
        assert_eq!(schedule_words(&plist_with("<key>StartInterval</key><integer>300</integer>")), ("Every 5 minutes".to_string(), "interval"));
        assert_eq!(schedule_words(&plist_with("<key>StartInterval</key><integer>3600</integer>")).0, "Every hour");
        assert_eq!(schedule_words(&plist_with("<key>StartInterval</key><integer>90</integer>")).0, "Every 90 seconds");
        assert_eq!(schedule_words(&plist_with("<key>KeepAlive</key><true/>")), ("Kept running".to_string(), "keepAlive"));
        assert_eq!(schedule_words(&plist_with("<key>RunAtLoad</key><true/>")), ("At login".to_string(), "login"));
        assert_eq!(schedule_words(&plist_with("")), ("On demand".to_string(), "demand"));
    }

    #[test]
    fn works_out_the_next_run() {
        let daily = [Cal { hour: Some(6), minute: Some(0), ..Default::default() }];
        assert_eq!(next_run(&daily, now()).unwrap().to_string(), "2026-12-25 06:00:00");
        let later_today = [Cal { hour: Some(18), minute: Some(45), ..Default::default() }];
        assert_eq!(next_run(&later_today, now()).unwrap().to_string(), "2026-12-24 18:45:00");
        let mondays = [Cal { weekday: Some(1), hour: Some(9), minute: Some(30), ..Default::default() }];
        assert_eq!(next_run(&mondays, now()).unwrap().to_string(), "2026-12-28 09:30:00");
        let hourly = [Cal { minute: Some(15), ..Default::default() }];
        assert_eq!(next_run(&hourly, now()).unwrap().to_string(), "2026-12-24 15:15:00");
        let first = [Cal { day: Some(1), hour: Some(0), minute: Some(0), ..Default::default() }];
        assert_eq!(next_run(&first, now()).unwrap().to_string(), "2027-01-01 00:00:00");
        let never = [Cal { month: Some(2), day: Some(31), hour: Some(0), minute: Some(0), ..Default::default() }];
        assert_eq!(next_run(&never, now()), None);
        assert_eq!(next_run(&[], now()), None);
    }

    fn sample_jobs() -> Vec<Job> {
        let projects = ProjectIndex::from_paths(&["/p/config"]);
        let plist = read_plist(PLIST.as_bytes()).unwrap();
        let path = PathBuf::from("/Users/me/Library/LaunchAgents/com.me.drift-report.plist");
        let failed = build_job("user", "com.me.drift-report", Some(path.as_path()), Some(&plist), Some((None, Some(1))), None, &projects, now());
        let unloaded = build_job("user", "com.me.backup", Some(Path::new("/Users/me/Library/LaunchAgents/com.me.backup.plist")), Some(&plist_with("<key>StartInterval</key><integer>600</integer>")), None, None, &projects, now());
        let print = parse_print(PRINT);
        let submitted = build_job("loaded", "local.reviews", None, None, Some((Some(82552), Some(0))), Some(&print), &projects, now());
        let system = build_job("system", "us.zoom.ZoomDaemon", Some(Path::new("/Library/LaunchDaemons/us.zoom.ZoomDaemon.plist")), Some(&plist_with("<key>Program</key><string>/Library/zoom</string>")), None, None, &projects, now());
        let mut app_print = parse_print(PRINT);
        app_print.program = "/Applications/Code.app/Contents/Frameworks/Squirrel.framework/Resources/ShipIt".into();
        app_print.arguments.clear();
        let updater = build_job("loaded", "com.example.ShipIt", None, None, Some((None, Some(0))), Some(&app_print), &projects, now());
        vec![failed, unloaded, submitted, system, updater]
    }

    #[test]
    fn builds_rows_with_state_project_and_next_run() {
        let jobs = sample_jobs();
        let failed = &jobs[0];
        assert_eq!(failed.id, "user:com.me.drift-report");
        assert!(failed.failed && failed.loaded);
        assert_eq!(failed.state, "Failed");
        assert_eq!(failed.last_exit_text, "1 (error)");
        assert_eq!(failed.program, "/bin/sh");
        assert_eq!(failed.project.as_deref(), Some("/p/config"));
        assert_eq!(failed.schedule, "Daily at 06:00");
        assert!(failed.next_run.as_deref().unwrap().starts_with("2026-12-25T06:00:00"));
        assert_eq!(failed.stdout_path.as_deref(), Some("/tmp/drift.log"));
        assert!(failed.can_control);
        assert_eq!(jobs[1].state, "Not loaded");
        assert_eq!(jobs[1].next_run, None);
        let submitted = &jobs[2];
        assert_eq!(submitted.state, "Running");
        assert_eq!(submitted.program, "/usr/bin/python3");
        assert_eq!(submitted.stdout_path.as_deref(), Some("/private/tmp/x/log"));
        assert_eq!(submitted.schedule_kind, "submitted");
        assert_eq!(submitted.last_exit, None);
        assert_eq!(submitted.source, "launchctl print");
        assert_eq!(submitted.schedule, "Loaded by launchctl, no schedule file");
        assert!(submitted.can_control && !submitted.keep_alive);
        assert!(!jobs[3].can_control);
        // An updater an app loaded for itself is listed but not MacBolt's to start or stop.
        assert!(!jobs[4].can_control);
    }

    #[test]
    fn a_job_ended_by_a_signal_is_failed_unless_launchd_ended_it_while_idle() {
        let projects = ProjectIndex::from_paths(&[]);
        // Print writes no `last exit code` for a signal; the list's -9 is the answer.
        let jetsam = parse_print("gui/501/com.me.crashy = {\n\truns = 4\n\tlast exit reason = JETSAM_REASON_MEMORY_PERPROCESSLIMIT\n}\n");
        assert_eq!((jetsam.last_exit, jetsam.never_exited), (None, false));
        let crashed = build_job("loaded", "com.me.crashy", None, None, Some((None, Some(-9))), Some(&jetsam), &projects, now());
        assert_eq!((crashed.state.as_str(), crashed.failed, crashed.last_exit), ("Failed", true, Some(-9)));
        assert_eq!(crashed.last_exit_text, "Stopped by signal 9");
        let segv = build_job("loaded", "com.me.segv", None, None, Some((None, Some(-11))), Some(&parse_print("x = {\n\truns = 1\n}\n")), &projects, now());
        assert!(segv.failed);
        // A terminating signal print does give is read too.
        assert_eq!(parse_print("x = {\n\tlast terminating signal = Killed: 9\n}\n").last_exit, Some(-9));
        // launchd freeing an idle on-demand job is how it is meant to stop.
        let idle = parse_print("x = {\n\truns = 1\n\tlast exit reason = JETSAM_REASON_MEMORY_IDLE_EXIT\n}\n");
        let idle = build_job("loaded", "com.me.idle", None, None, Some((None, Some(-9))), Some(&idle), &projects, now());
        assert!(!idle.failed);
        assert_eq!(idle.state, "Waiting");
        assert!(idle.last_exit_text.contains("idle"));
        // "(never exited)" still wins over the list's 0.
        let print = parse_print(PRINT);
        assert!(print.never_exited);
        let never = build_job("loaded", "local.reviews", None, None, Some((None, Some(0))), Some(&print), &projects, now());
        assert_eq!(never.last_exit, None);
    }

    /// A zone at UTC-8 that skips 02:00-02:59 on 14 Mar 2027 and is UTC-7 after it.
    #[derive(Clone)]
    struct SpringForward;
    impl TimeZone for SpringForward {
        type Offset = chrono::FixedOffset;
        fn from_offset(_: &chrono::FixedOffset) -> Self {
            SpringForward
        }
        fn offset_from_local_date(&self, _: &chrono::NaiveDate) -> chrono::LocalResult<chrono::FixedOffset> {
            chrono::LocalResult::Single(chrono::FixedOffset::west_opt(8 * 3600).unwrap())
        }
        fn offset_from_local_datetime(&self, t: &NaiveDateTime) -> chrono::LocalResult<chrono::FixedOffset> {
            let gap = NaiveDate::from_ymd_opt(2027, 3, 14).unwrap().and_hms_opt(2, 0, 0).unwrap();
            if *t >= gap && *t < gap + chrono::Duration::hours(1) {
                chrono::LocalResult::None
            } else {
                chrono::LocalResult::Single(chrono::FixedOffset::west_opt(if *t < gap { 8 } else { 7 } * 3600).unwrap())
            }
        }
        fn offset_from_utc_date(&self, _: &chrono::NaiveDate) -> chrono::FixedOffset {
            chrono::FixedOffset::west_opt(8 * 3600).unwrap()
        }
        fn offset_from_utc_datetime(&self, t: &NaiveDateTime) -> chrono::FixedOffset {
            let change = NaiveDate::from_ymd_opt(2027, 3, 14).unwrap().and_hms_opt(10, 0, 0).unwrap();
            chrono::FixedOffset::west_opt(if *t < change { 8 } else { 7 } * 3600).unwrap()
        }
    }

    #[test]
    fn a_run_time_in_the_spring_forward_gap_moves_to_the_first_real_minute() {
        let at = NaiveDate::from_ymd_opt(2027, 3, 14).unwrap().and_hms_opt(2, 30, 0).unwrap();
        assert_eq!(local_iso_in(&SpringForward, at).as_deref(), Some("2027-03-14T03:00:00-07:00"));
        let before = NaiveDate::from_ymd_opt(2027, 3, 13).unwrap().and_hms_opt(2, 30, 0).unwrap();
        assert_eq!(local_iso_in(&SpringForward, before).as_deref(), Some("2027-03-13T02:30:00-08:00"));
    }

    #[test]
    fn day_counts_of_several_logs_add_up() {
        let d = |day: &str, lines| common::DayCount { day: day.into(), lines };
        let merged = merge_days(&[vec![d("2026-12-24", 519)], vec![d("2026-12-23", 2), d("2026-12-24", 1)]]);
        assert_eq!(merged, vec![d("2026-12-23", 2), d("2026-12-24", 520)]);
    }

    #[test]
    fn start_and_stop_preview_first_and_refuse_what_is_not_yours() {
        let jobs = sample_jobs();
        // Loaded: run it now.
        let (v, run, _) = start_in(&json!({ "id": "user:com.me.drift-report" }), &jobs, 501).unwrap().unwrap();
        assert!(run.is_empty());
        assert_eq!(v["preview"]["command"], "launchctl kickstart gui/501/com.me.drift-report");
        assert_eq!(v["preview"]["destructive"], false);
        // Not loaded: load its plist.
        let (v, _, _) = start_in(&json!({ "id": "user:com.me.backup" }), &jobs, 501).unwrap().unwrap();
        assert_eq!(v["preview"]["command"], "launchctl bootstrap gui/501 /Users/me/Library/LaunchAgents/com.me.backup.plist");
        // Stop is destructive and says the exact command.
        let (v, run, _) = stop_in(&json!({ "id": "loaded:local.reviews" }), &jobs, 501).unwrap().unwrap();
        assert!(run.is_empty());
        assert_eq!(v["preview"]["command"], "launchctl kill SIGTERM gui/501/local.reviews");
        assert_eq!(v["preview"]["destructive"], true);
        assert!(v["preview"]["effect"].as_str().unwrap().contains("may start it again"));
        // Not running, not yours, or not in the list: refused.
        assert!(stop_in(&json!({ "id": "user:com.me.drift-report" }), &jobs, 501).is_err());
        assert!(stop_in(&json!({ "id": "system:us.zoom.ZoomDaemon" }), &jobs, 501).is_err());
        assert!(start_in(&json!({ "id": "system:us.zoom.ZoomDaemon" }), &jobs, 501).is_err());
        assert!(start_in(&json!({ "id": "loaded:com.example.ShipIt" }), &jobs, 501).is_err());
        assert!(start_in(&json!({ "id": "user:com.apple.something" }), &jobs, 501).is_err());
        assert!(start_in(&json!({}), &jobs, 501).is_err());
    }

    #[test]
    fn a_failed_launchctl_list_is_an_error_not_an_empty_list() {
        let ok = util::Output { ok: true, code: 0, stdout: "PID\tStatus\tLabel\n-\t0\tcom.me.backup\n".into(), stderr: String::new() };
        assert!(listed_jobs(&ok).unwrap().contains_key("com.me.backup"));
        let failed = util::Output { ok: false, code: 1, stdout: String::new(), stderr: "Could not find service".into() };
        let err = listed_jobs(&failed).unwrap_err().to_string();
        assert!(err.contains("launchctl list did not answer (exit 1)"), "{err}");
        assert!(err.contains("Could not find service"));
    }

    #[test]
    fn open_file_and_reveal_use_the_plist_from_the_list_only() {
        let jobs = sample_jobs();
        let (job, path) = plist_of(&json!({ "id": "user:com.me.drift-report" }), &jobs).unwrap();
        assert_eq!(job.label, "com.me.drift-report");
        assert_eq!(path, "/Users/me/Library/LaunchAgents/com.me.drift-report.plist");
        // Loaded without a file, unknown, or no id: refused before anything is opened.
        assert!(plist_of(&json!({ "id": "loaded:local.reviews" }), &jobs).unwrap_err().to_string().contains("no plist file"));
        assert!(plist_of(&json!({ "id": "user:com.nobody.here" }), &jobs).is_err());
        assert!(plist_of(&json!({ "path": "/etc/passwd" }), &jobs).is_err());
    }
}
