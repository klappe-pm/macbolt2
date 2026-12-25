//! agents: every live Claude Code and Codex session and subagent across all projects, with hook-driven
//! status. `hooks.*` installs MacBolt's own hook forwarder into `~/.claude/settings.json` (previewed and
//! confirmed) that appends each event to `data_dir()/events/YYYY-MM-DD.jsonl`; `agents.*` reads those files
//! joined with `sessions::live_sessions`, `sessions.list` and `running::agent_processes`.
//!
//! Modules: `hooks` (the script and its registration), `events` (the JSONL files and their rows), `state`
//! (one record per session folded from a day's events, and the state rule; its header spells out the
//! precedence between running, waiting, idle and finished).
//!
//! # Commands and their JSON
//!
//! `hooks.status {}` → `{available, scriptInstalled, scriptCurrent, scriptPath, settingsPath, settingsExists,
//! settingsProblem, registeredEvents: [..], missingEvents: [..], otherForwarders: ["agent-flow", ..],
//! eventsDir, lastEventAt, eventsToday, unreadableLinesToday, codex: {path, exists, registered, note}, note}`.
//!
//! `hooks.install {confirm?}` and `hooks.uninstall {confirm?}`: a `preview` first (destructive), then
//! `{done, ok, message, added|removed, backup, scriptPath?}`. Already in place → `{done: true, message}`.
//!
//! `agents.events {session?|id?, day?, limit?}` → `{available, day, file, fileExists, session, rows: [..],
//! total, truncated, unreadableLines, bytes, partial, note}`; a row is `{id, receivedAt, day, event, sessionId,
//! agent, cwd, project, projectName, projectKnown, tool, detail, agentId, agentType, notificationType, ok,
//! durationMs}`.
//! `agent` is the agent row the event belongs to: the session id, or `<session>/<agentId>`.
//!
//! `agents.timeline {day?}` → the same, plus `byDay: [{day, count}]` (last 14 days), `byEvent: [{event, count}]`
//! and `days: [..]` (every day that has a file, newest first).
//!
//! `agents.list {}` → `{available, rows: [..], counts: {running, waiting, idle, finished, subagents}, hooks (the
//! `hooks.status` answer), notes: [..], readAt}`. A row is `{id, kind: "session"|"subagent", runtime, parent,
//! agentType, project, projectName, projectKnown, cwd, title, model, permissionMode, state, since, lastEventAt,
//! lastEvent, lastTool, toolCalls, failures, subagents, costToday, setup, pid, entrypoint, hooked, transcript,
//! tone, to, needsAnswer, suggested: ActionDef, stop: ActionDef|null, sources}`. `sources` says where project, cwd,
//! model, permissionMode, since and agentType were read, or null: `hook event <day>:<line>` (the `agents.events`
//! id), `process <pid>`, the transcript file `sessions.list` read, or `running.list`. Subagents are listed while they run
//! (SubagentStart without SubagentStop); finished ones appear only in `agents.get`. `hooked: false` means no hook
//! event was heard for the session, so its state is the process's own word (busy → running) or the sessions
//! screen's reading of the transcript: waiting on a question or a permission stays `waiting` however old, as it
//! does for a hooked session; the operator's turn and a quiet turn fall to `idle` after ten minutes. `suggested`
//! follows the sessions screen: Answer (needs an answer), Show (running), else Resume, which brings an open
//! session forward or starts a finished one again.
//!
//! `agents.get {id}` → `{available: true, row, events: [..] (today, oldest first, up to 2000), eventsTruncated, eventsTotal, tree:
//! {nodes, edges} (Flow, rooted at the session; finished subagents included), transcript (`~/…`), session (the
//! `sessions.list` row, or null), configuration (what `config.summary` answers: the whole runtime configuration,
//! which has no per-project scope; or null), files (the configuration files the runtime reads at start for the
//! session's folder, from `loaded`: `{available, runtime, folder, root, files: [{scope: "folder"|"repository"|
//! "user"|"managed", file, path (`~/…`), exists, opens, about}], note}`, or null without a folder; it lists files
//! that exist now, not what the session loaded), notes}`. An id that is neither live nor heard from today (a session
//! that ended, a stale link) is not an error: `{available: false, id, reason, sessionTo}`, where `sessionTo` is
//! `/sessions/<session id>` when the sessions index still has it, else null.
//!
//! `agents.event {id: "<day>:<line>", agent?}` → `{available: true, id, row (as `agents.events` sends it), raw (the
//! line as pretty JSON: `tool_response`, `last_assistant_message` and `attachments` replaced by a size marker,
//! a prompt cut to one line, values under keys that name a secret hidden, every string redacted and clipped),
//! leftOut: [..], cut: [..], file, line (1-based, null when only the tail of a huge file was read), partial}`.
//! A line that is gone, is not an event, or (with `agent`) belongs to another session → `{available: false, id,
//! reason}`.
//!
//! `agents.stop {pid, confirm?}` → preview `Stops the agent process <pid> (<title>).`, command `kill -TERM <pid>`,
//! destructive; the pid must belong to a session row listed right then.

mod events;
mod hooks;
mod loaded;
mod state;

use crate::util::{self, Preview};
use anyhow::{anyhow, bail, Result};
use chrono::{DateTime, Utc};
use events::{Day, Event, Projects};
use once_cell::sync::Lazy;
use regex::Regex;
use serde_json::{json, Value};
use state::Fold;
use std::collections::{BTreeMap, HashMap};

pub fn dispatch(cmd: &str, args: &Value) -> Option<Result<Value>> {
    let paths = hooks::Paths::real();
    if cmd.starts_with("agents.") {
        // Hook event files hold raw tool input: keep only the last KEEP_DAYS days on disk.
        events::prune(&paths.events_dir(), chrono::Local::now().date_naive());
    }
    match cmd {
        "hooks.status" => Some(hooks::status(&paths)),
        "hooks.install" => Some(hooks::install(&paths, args)),
        "hooks.uninstall" => Some(hooks::uninstall(&paths, args)),
        "agents.events" => Some(events::events(&paths.events_dir(), args, &Projects::load())),
        "agents.timeline" => Some(events::timeline(&paths.events_dir(), args, &Projects::load())),
        "agents.list" => Some(list(&paths)),
        "agents.get" => Some(get(&paths, args)),
        "agents.event" => Some(events::event(&paths.events_dir(), args, &Projects::load())),
        "agents.stop" => Some(stop(&paths, args)),
        _ => None,
    }
}

/// The same patterns the sessions domain hides in titles (its `redact` is private to it), plus the ones the
/// running domain hides in command lines.
static SECRET: Lazy<Regex> = Lazy::new(|| {
    Regex::new(
        r"(?x)
        sk-[A-Za-z0-9_\-]{16,}
        | gh[pousr]_[A-Za-z0-9]{20,}
        | github_pat_[A-Za-z0-9_]{20,}
        | xox[abprs]-[A-Za-z0-9\-]{10,}
        | AKIA[0-9A-Z]{16}
        | eyJ[A-Za-z0-9_\-]{16,}\.[A-Za-z0-9_\-]{10,}\.[A-Za-z0-9_\-]{10,}
        | (?i:bearer)\s+[A-Za-z0-9._\-]{20,}
        | (?i:(?:api[_-]?key|token|secret|password|passwd)\s*[=:]\s*)['\x22]?[A-Za-z0-9._/+\-]{12,}
        ",
    )
    .unwrap()
});

/// Hides anything that looks like a key before text leaves the core.
pub(crate) fn redact(text: &str) -> String {
    let step = super::running::redact_secrets(text);
    if SECRET.is_match(&step) { SECRET.replace_all(&step, "[hidden]").to_string() } else { step }
}

/// Encodes an id the way the page's `fmt.enc` (encodeURIComponent) does.
fn enc(s: &str) -> String {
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

/// How long `agents.list` waits for the usage index before answering without costs.
const COST_WAIT_MS: u64 = 1500;

/// Everything the list is built from, read once. Tests build one by hand.
struct Gathered {
    folds: BTreeMap<String, Fold>,
    today: Day,
    live: Vec<super::sessions::LiveRow>,
    /// `sessions.list` rows by id: title, model, permission mode, setup, status, transcript.
    known: HashMap<String, Value>,
    /// `running.list` agent rows by session id: the status file's name and folder.
    procs: HashMap<String, Value>,
    costs: Option<HashMap<String, Option<f64>>>,
    projects: Projects,
    now: DateTime<Utc>,
    notes: Vec<String>,
}

fn gather(paths: &hooks::Paths) -> Gathered {
    let dir = paths.events_dir();
    let today = events::today();
    let yesterday = (chrono::Local::now().date_naive() - chrono::Duration::days(1)).to_string();
    let (today_day, yesterday_day) = rayon::join(|| events::read_day(&dir, &today), || events::read_day(&dir, &yesterday));
    let mut all: Vec<Event> = yesterday_day.events;
    all.extend(today_day.events.iter().cloned());
    let folds = state::fold(&all, &today);

    let (live, (known, (procs, costs))) = rayon::join(
        super::sessions::live_sessions,
        || {
            rayon::join(
                || crate::dispatch("sessions.list", json!({ "days": 1 })).ok(),
                || rayon::join(super::running::agent_processes, costs_today),
            )
        },
    );
    let known: HashMap<String, Value> = known
        .and_then(|v| v.get("sessions").and_then(|s| s.as_array()).cloned())
        .unwrap_or_default()
        .into_iter()
        .filter_map(|r| r.get("id").and_then(|i| i.as_str()).map(|i| (i.to_string(), r.clone())))
        .collect();
    let procs: HashMap<String, Value> = procs.into_iter().filter_map(|p| p.pointer("/session/id").and_then(|i| i.as_str()).map(|i| (i.to_string(), p.clone()))).collect();
    let mut notes = Vec::new();
    let costs = match costs {
        Ok(c) => Some(c),
        Err(why) => {
            notes.push(why);
            None
        }
    };
    if today_day.bad > 0 {
        notes.push(format!("{} lines of today's event file could not be read.", today_day.bad));
    }
    Gathered { folds, today: today_day, live, known, procs, costs, projects: Projects::load(), now: Utc::now(), notes }
}

/// True while a usage index load started here is still running.
static COST_LOADING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// Today's cost per session from the usage index, when it answers in time. The index goes on loading on its
/// thread, so the next call is quick; only one such load runs at a time.
fn costs_today() -> std::result::Result<HashMap<String, Option<f64>>, String> {
    use std::sync::atomic::Ordering;
    if COST_LOADING.swap(true, Ordering::SeqCst) {
        return Err("Cost today is not shown: the usage index is still being read. Open the screen again in a moment.".to_string());
    }
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let answer = crate::dispatch("usage.sessions", json!({ "day": "today" }));
        COST_LOADING.store(false, Ordering::SeqCst);
        let _ = tx.send(answer);
    });
    match rx.recv_timeout(std::time::Duration::from_millis(COST_WAIT_MS)) {
        Ok(Ok(v)) => Ok(v
            .get("sessions")
            .and_then(|s| s.as_array())
            .into_iter()
            .flatten()
            .filter_map(|r| r.get("id").and_then(|i| i.as_str()).map(|i| (i.to_string(), r.get("cost").and_then(|c| c.as_f64()))))
            .collect()),
        Ok(Err(e)) => Err(format!("Cost today is not shown: the usage index could not be read ({e}).")),
        Err(_) => Err("Cost today is not shown: the usage index is still being read. Open the screen again in a moment.".to_string()),
    }
}

fn text_of<'a>(v: Option<&'a Value>, key: &str) -> Option<&'a str> {
    v.and_then(|v| v.get(key)).and_then(|x| x.as_str()).filter(|s| !s.is_empty())
}

fn action(label: &str, kind: &str, cmd: &str, args: Value, tone: &str, project: Option<&str>, subject: &str) -> Value {
    json!({ "label": label, "kind": kind, "cmd": cmd, "args": args, "tone": tone, "project": project, "subject": subject })
}

/// The one next action, as the sessions screen words it: Answer and Show bring the window forward; Resume brings
/// an open session forward on the operator's turn, or starts a finished one again.
fn suggested_for(state: &str, needs_answer: bool, id: &str, project: Option<&str>, title: &str) -> Value {
    if needs_answer && state == "waiting" {
        return action("Answer", "launch", "sessions.show", json!({ "id": id }), "primary", project, title);
    }
    match state {
        "running" => action("Show", "launch", "sessions.show", json!({ "id": id }), "go", project, title),
        _ => action("Resume", "launch", "sessions.resume", json!({ "id": id }), "plain", project, title),
    }
}

fn rank(state: &str) -> u8 {
    match state {
        "waiting" => 0,
        "running" => 1,
        "idle" => 2,
        _ => 3,
    }
}

/// The agent rows: live sessions, sessions with events today, and their subagents. Sessions first by state,
/// newest activity first, each followed by its subagents.
fn assemble(g: &Gathered) -> Vec<Value> {
    let mut ids: Vec<&str> = g.live.iter().map(|l| l.id.as_str()).collect();
    ids.extend(g.folds.values().filter(|f| f.events_today > 0).map(|f| f.id.as_str()));
    ids.sort();
    ids.dedup();

    let mut sessions: Vec<(u8, String, Value, Vec<Value>)> = Vec::new();
    for id in ids {
        let fold = g.folds.get(id);
        let live = g.live.iter().find(|l| l.id == id);
        let known = g.known.get(id);
        let proc_row = g.procs.get(id);
        let cwd = [fold.map(|f| f.cwd.as_str()), live.map(|l| l.cwd.as_str()), text_of(known, "cwd"), text_of(proc_row, "cwd")].into_iter().flatten().find(|c| !c.is_empty()).unwrap_or("").to_string();
        let (project, project_name, project_known) = g.projects.of(&cwd);
        let runtime = live.map(|l| l.runtime.clone()).or_else(|| text_of(known, "runtime").map(str::to_string)).unwrap_or_else(|| "Claude Code".into());
        let title = text_of(known, "title")
            .map(str::to_string)
            .or_else(|| fold.and_then(|f| f.title.clone()))
            .or_else(|| proc_row.and_then(|p| p.pointer("/session/name")).and_then(|n| n.as_str()).map(str::to_string))
            .or_else(|| fold.and_then(|f| f.first_prompt.clone()))
            .map(|t| redact(&t))
            .unwrap_or_default();
        let live_state = live.map(|l| l.state.as_str());
        let hooked = fold.is_some();
        let last_active = text_of(known, "lastActive");
        let (state, needs_answer): (&str, bool) = match fold {
            Some(f) => (state::state_of(f, live_state, g.now), state::needs_answer(f)),
            // No events heard: the process's own word, and the sessions screen's reading of the transcript. A
            // question or a permission prompt waits however long ago it was asked (as for a hooked session);
            // the rest falls to idle after ten minutes.
            None => match (live_state, text_of(known, "status"), text_of(known, "waitingFor")) {
                (Some("busy"), _, _) => ("running", false),
                (Some(_), Some("waiting"), Some("question" | "permission")) => ("waiting", true),
                (Some(_), Some("waiting"), _) if state::recent(last_active, g.now) => ("waiting", false),
                (Some(_), Some("running"), _) if state::recent(last_active, g.now) => ("running", false),
                (Some(_), _, _) => ("idle", false),
                (None, _, _) => ("finished", false),
            },
        };
        let tone = state::tone_of(state, fold.is_some_and(|f| f.last_failed), fold.and_then(|f| f.last_event.as_deref()));
        let since = fold.and_then(|f| f.started.clone()).or_else(|| live.and_then(|l| l.started.clone())).or_else(|| text_of(known, "started").map(str::to_string));
        let last_event_at = fold.and_then(|f| f.last_event_at.clone()).or_else(|| last_active.map(str::to_string));
        let pid = live.map(|l| l.pid);
        // Where each value came from, in the order it was looked for: a hook event (`<day>:<line>`), the
        // running process, the transcript `sessions.list` read, the status file `running.list` read.
        let hook = |from: &Option<String>| from.as_ref().map(|at| format!("hook event {at}"));
        let process = live.map(|l| format!("process {}", l.pid));
        let transcript_file = text_of(known, "file").map(str::to_string);
        let cwd_source = if fold.is_some_and(|f| !f.cwd.is_empty()) {
            fold.and_then(|f| hook(&f.cwd_from))
        } else if live.is_some_and(|l| !l.cwd.is_empty()) {
            process.clone()
        } else if text_of(known, "cwd").is_some() {
            transcript_file.clone()
        } else if text_of(proc_row, "cwd").is_some() {
            Some("running.list".to_string())
        } else {
            None
        };
        let from_fold_or_transcript = |in_fold: bool, from: &Option<String>, key: &str| if in_fold { hook(from) } else if text_of(known, key).is_some() { transcript_file.clone() } else { None };
        let since_source = if fold.is_some_and(|f| f.started.is_some()) {
            fold.and_then(|f| hook(&f.started_from))
        } else if live.is_some_and(|l| l.started.is_some()) {
            process.clone()
        } else if text_of(known, "started").is_some() {
            transcript_file.clone()
        } else {
            None
        };
        let sources = json!({
            "project": cwd_source,
            "cwd": cwd_source,
            "model": from_fold_or_transcript(fold.is_some_and(|f| f.model.is_some()), &fold.and_then(|f| f.model_from.clone()), "model"),
            "permissionMode": from_fold_or_transcript(fold.is_some_and(|f| f.permission_mode.is_some()), &fold.and_then(|f| f.permission_mode_from.clone()), "permissionMode"),
            "since": since_source,
            "agentType": Value::Null,
        });
        let stop_action = pid.map(|p| json!({ "label": "Stop", "kind": "change", "cmd": "agents.stop", "args": { "pid": p }, "tone": "stop", "subject": title }));
        let row = json!({
            "id": id,
            "kind": "session",
            "runtime": runtime,
            "parent": Value::Null,
            "agentType": Value::Null,
            "project": project,
            "projectName": project_name,
            "projectKnown": project_known,
            "cwd": cwd,
            "title": title,
            "model": fold.and_then(|f| f.model.clone()).or_else(|| text_of(known, "model").map(str::to_string)),
            "permissionMode": fold.and_then(|f| f.permission_mode.clone()).or_else(|| text_of(known, "permissionMode").map(str::to_string)),
            "state": state,
            "since": since,
            "lastEventAt": last_event_at,
            "lastEvent": fold.and_then(|f| f.last_event.clone()),
            "lastTool": fold.and_then(|f| f.last_tool.clone()),
            "toolCalls": fold.map(|f| f.tool_calls).unwrap_or(0),
            "failures": fold.map(|f| f.failures).unwrap_or(0),
            "subagents": fold.map(|f| f.subagents.len()).unwrap_or(0),
            "costToday": g.costs.as_ref().and_then(|c| c.get(id).copied().flatten()),
            "setup": known.and_then(|k| k.get("setup")).cloned().unwrap_or(Value::Null),
            "pid": pid,
            "entrypoint": live.map(|l| l.entrypoint.clone()).filter(|e| !e.is_empty()),
            "hooked": hooked,
            "transcript": fold.and_then(|f| f.transcript.as_deref().map(|t| util::tilde(std::path::Path::new(t)))).or_else(|| text_of(known, "file").map(str::to_string)),
            "tone": tone,
            "to": format!("/agents/{}", enc(id)),
            "needsAnswer": needs_answer,
            "suggested": suggested_for(state, needs_answer, id, project.as_deref(), &title),
            "stop": if state == "finished" { Value::Null } else { stop_action.unwrap_or(Value::Null) },
            "sources": sources,
        });
        let mut subs = Vec::new();
        if let Some(f) = fold {
            for s in f.subagents.values() {
                let sub_state = state::sub_state_of(s, state, g.now);
                let sub_id = format!("{id}/{}", s.id);
                let label = s.agent_type.clone().unwrap_or_else(|| "Agent".into());
                subs.push(json!({
                    "id": sub_id,
                    "kind": "subagent",
                    "runtime": runtime,
                    "parent": id,
                    "agentType": s.agent_type,
                    "project": project,
                    "projectName": project_name,
                    "projectKnown": project_known,
                    "cwd": cwd,
                    "title": label,
                    "model": row["model"],
                    "permissionMode": row["permissionMode"],
                    "state": sub_state,
                    "since": s.started,
                    "lastEventAt": s.last_event_at,
                    "lastEvent": s.last_event,
                    "lastTool": s.last_tool,
                    "toolCalls": s.tool_calls,
                    "failures": s.failures,
                    "subagents": 0,
                    "costToday": Value::Null,
                    "setup": Value::Null,
                    "pid": Value::Null,
                    "entrypoint": Value::Null,
                    "hooked": true,
                    "transcript": Value::Null,
                    "tone": state::tone_of(sub_state, s.last_failed, s.last_event.as_deref()),
                    "to": format!("/agents/{}", enc(&sub_id)),
                    "needsAnswer": s.blocked,
                    "suggested": suggested_for(sub_state, s.blocked, id, project.as_deref(), &label),
                    "stop": Value::Null,
                    "sources": {
                        "project": row["sources"]["project"],
                        "cwd": row["sources"]["cwd"],
                        "model": row["sources"]["model"],
                        "permissionMode": row["sources"]["permissionMode"],
                        "since": s.started_from.as_ref().map(|at| format!("hook event {at}")),
                        "agentType": s.agent_type_from.as_ref().map(|at| format!("hook event {at}")),
                    },
                }));
            }
        }
        sessions.push((rank(state), last_event_at.unwrap_or_default(), row, subs));
    }
    sessions.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| b.1.cmp(&a.1)));
    let mut out = Vec::new();
    for (_, _, row, subs) in sessions {
        out.push(row);
        out.extend(subs);
    }
    out
}

fn counts(rows: &[Value]) -> Value {
    let n = |state: &str| rows.iter().filter(|r| r["kind"] == "session" && r["state"] == state).count();
    json!({
        "running": n("running"),
        "waiting": n("waiting"),
        "idle": n("idle"),
        "finished": n("finished"),
        "subagents": rows.iter().filter(|r| r["kind"] == "subagent").count(),
    })
}

/// `agents.list {}`.
fn list(paths: &hooks::Paths) -> Result<Value> {
    let (g, hooks_status) = rayon::join(|| gather(paths), || hooks::status(paths));
    let mut rows = assemble(&g);
    // A subagent is listed while it runs; finished ones stay in its session's detail.
    rows.retain(|r| !(r["kind"] == "subagent" && r["state"] == "finished"));
    let mut notes = g.notes.clone();
    if rows.iter().any(|r| r["hooked"] == false) {
        notes.push("Status is guessed from each process until MacBolt's hook is installed. Sessions it has heard from are marked hooked.".into());
    }
    Ok(json!({
        "available": true,
        "rows": rows,
        "counts": counts(&rows),
        "hooks": hooks_status?,
        "notes": notes,
        "readAt": g.now.to_rfc3339_opts(chrono::SecondsFormat::Secs, true),
    }))
}

/// The session → subagents map for the detail's `Flow`.
fn tree(row: &Value, subs: &[&Value]) -> Value {
    const SHOWN: usize = 23;
    const PER_COLUMN: usize = 6;
    let clip = |s: &str, n: usize| -> String {
        let mut out: String = s.chars().take(n).collect();
        if s.chars().count() > n {
            out.push('…');
        }
        out
    };
    let title = row["title"].as_str().filter(|t| !t.is_empty()).unwrap_or("Session");
    let detail = format!("{} · {}", row["runtime"].as_str().unwrap_or(""), row["state"].as_str().unwrap_or(""));
    let mut nodes = vec![json!({ "id": row["id"], "label": clip(title, 30), "detail": detail, "tone": row["tone"], "col": 0, "row": 0 })];
    let mut edges = Vec::new();
    for (i, s) in subs.iter().take(SHOWN).enumerate() {
        let detail = match s["lastTool"].as_str() {
            Some(t) => format!("{} · {t}", s["state"].as_str().unwrap_or("")),
            None => s["state"].as_str().unwrap_or("").to_string(),
        };
        nodes.push(json!({ "id": s["id"], "label": clip(s["title"].as_str().unwrap_or("Agent"), 26), "detail": detail, "tone": s["tone"], "col": 1 + i / PER_COLUMN, "row": i % PER_COLUMN }));
        edges.push(json!({ "from": row["id"], "to": s["id"] }));
    }
    if subs.len() > SHOWN {
        nodes.push(json!({ "id": "more", "label": format!("{} more", subs.len() - SHOWN), "detail": "Listed in the table", "tone": "none", "col": 1 + SHOWN / PER_COLUMN, "row": SHOWN % PER_COLUMN }));
        edges.push(json!({ "from": row["id"], "to": "more" }));
    }
    json!({ "nodes": nodes, "edges": edges })
}

/// What `agents.get` answers for an id that is neither live nor heard from today: a session that ended, or a
/// stale link. Not an error: the page says so plainly, and links the session when `sessions` still has it.
fn gone(id: &str, session_id: &str, session_known: bool) -> Value {
    json!({
        "available": false,
        "id": id,
        "reason": format!("No agent with the id {id} is live or was heard from today."),
        "sessionTo": if session_known { Value::String(format!("/sessions/{}", enc(session_id))) } else { Value::Null },
    })
}

/// `agents.get {id}`.
fn get(paths: &hooks::Paths, args: &Value) -> Result<Value> {
    let id: String = util::arg(args, "id")?;
    if id.is_empty() || id.chars().any(|c| c.is_control() || c.is_whitespace()) {
        bail!("that is not an agent id");
    }
    let session_id = id.split('/').next().unwrap_or(&id).to_string();
    let g = gather(paths);
    let rows = assemble(&g);
    let Some(row) = rows.iter().find(|r| r["id"] == id).cloned() else {
        return Ok(gone(&id, &session_id, super::sessions::session_summary(&session_id).is_some()));
    };
    let session_row = rows.iter().find(|r| r["id"] == session_id).cloned().unwrap_or_else(|| row.clone());
    let subs: Vec<&Value> = rows.iter().filter(|r| r["parent"] == session_id).collect();
    let mine: Vec<&Event> = g.today.events.iter().filter(|e| if id == session_id { e.session_id == session_id } else { events::agent_row_id(e) == id }).collect();
    let total = mine.len();
    let shown: Vec<Value> = mine.iter().skip(total.saturating_sub(2000)).map(|e| events::row(e, &g.projects)).collect();
    let session = super::sessions::session_summary(&session_id);
    let cwd = row["cwd"].as_str().unwrap_or("").to_string();
    let mut notes = g.notes.clone();
    let files = if cwd.is_empty() {
        Value::Null
    } else {
        let runtime = row["runtime"].as_str().unwrap_or("Claude Code");
        loaded::files(std::path::Path::new(&cwd), &util::home(), runtime, &|dir| util::is_known_project(dir))
    };
    let configuration = if cwd.is_empty() {
        Value::Null
    } else {
        match crate::dispatch("config.summary", json!({ "project": cwd })) {
            Ok(v) => v,
            Err(e) => {
                notes.push(format!("The loaded configuration could not be read: {e}"));
                Value::Null
            }
        }
    };
    Ok(json!({
        "available": true,
        "row": row,
        "events": shown,
        "eventsTruncated": total > 2000,
        "eventsTotal": total,
        "tree": tree(&session_row, &subs),
        "transcript": session_row["transcript"].as_str().map(str::to_string).or_else(|| session.as_ref().and_then(|s| s.get("file")).and_then(|f| f.as_str()).map(str::to_string)),
        "session": session,
        "configuration": configuration,
        "files": files,
        "notes": notes,
    }))
}

/// The session row whose process is `pid`, and the preview of stopping it. Only a pid listed right now can be
/// stopped: never pid 1, never a process that is not an agent's.
fn stop_plan(rows: &[Value], pid: u32) -> Result<(&Value, Preview)> {
    if pid <= 1 {
        bail!("that is not an agent process");
    }
    let row = rows.iter().find(|r| r["kind"] == "session" && r["pid"].as_u64() == Some(pid as u64)).ok_or_else(|| anyhow!("Process {pid} is not an agent in the list any more."))?;
    let title = row["title"].as_str().filter(|t| !t.is_empty()).unwrap_or("untitled session");
    let preview = Preview { effect: format!("Stops the agent process {pid} ({title})."), command: format!("kill -TERM {pid}"), cwd: None, destructive: true };
    Ok((row, preview))
}

/// `agents.stop {pid, confirm?}`: the pid is checked against the rows listed right now.
fn stop(paths: &hooks::Paths, args: &Value) -> Result<Value> {
    let pid: u32 = util::arg(args, "pid")?;
    if pid <= 1 {
        bail!("that is not an agent process");
    }
    let g = gather(paths);
    let rows = assemble(&g);
    let (row, preview) = stop_plan(&rows, pid)?;
    if let Some(v) = util::guard(args, &preview) {
        return Ok(v);
    }
    let title = row["title"].as_str().filter(|t| !t.is_empty()).unwrap_or("untitled session");
    let out = util::run("/bin/kill", &["-TERM", &pid.to_string()], None, 5)?;
    let message = if out.ok { format!("Stopped {title}") } else { format!("{title} could not be stopped") };
    Ok(util::done(&message, Some(&out)))
}

#[cfg(test)]
mod tests {
    use super::events::sample::*;
    use super::*;

    const DAY: &str = "2026-12-24";

    fn gathered(text: &str, live: Vec<super::super::sessions::LiveRow>, now: &str) -> Gathered {
        let today = events::parse_text(text, DAY);
        let folds = state::fold(&today.events, DAY);
        Gathered {
            folds,
            today,
            live,
            known: HashMap::new(),
            procs: HashMap::new(),
            costs: Some(HashMap::from([(SESSION.to_string(), Some(1.25))])),
            projects: Projects::from(&["/Users/me/projects/shop"]),
            now: DateTime::parse_from_rfc3339(now).unwrap().with_timezone(&Utc),
            notes: vec![],
        }
    }

    fn live(id: &str, pid: u32, state: &str) -> super::super::sessions::LiveRow {
        super::super::sessions::LiveRow { id: id.into(), runtime: "Claude Code".into(), pid, cwd: String::new(), state: state.into(), entrypoint: "cli".into(), started: None }
    }

    #[test]
    fn joins_events_processes_and_costs_into_rows() {
        let text = start("2026-12-24T10:00:00Z", SESSION)
            + &prompt("2026-12-24T10:00:05Z", SESSION, "Fix the form")
            + &pre_bash("2026-12-24T10:00:10Z", SESSION, "pnpm test")
            + &subagent("2026-12-24T10:00:20Z", SESSION, "SubagentStart", "agent-7")
            + &notification("2026-12-24T10:00:30Z", SESSION, "permission_prompt")
            + &start("2026-12-24T09:00:00Z", OTHER)
            + &end("2026-12-24T09:30:00Z", OTHER);
        let g = gathered(&text, vec![live(SESSION, 600, "idle"), live("cccccccc-0000-4000-8000-000000000003", 700, "busy")], "2026-12-24T10:01:00Z");
        let rows = assemble(&g);
        assert_eq!(rows.len(), 4);
        let main = &rows[0];
        assert_eq!(main["state"], "waiting", "waiting rows come first");
        assert_eq!(main["tone"], "act");
        assert_eq!(main["title"], "Checkout form");
        assert_eq!(main["project"], "/Users/me/projects/shop");
        assert_eq!(main["projectName"], "shop");
        assert_eq!(main["projectKnown"], true);
        assert_eq!(main["model"], "claude-opus-5-6");
        assert_eq!(main["pid"], 600);
        assert_eq!(main["hooked"], true);
        assert_eq!(main["toolCalls"], 1);
        assert_eq!(main["subagents"], 1);
        assert_eq!(main["costToday"], 1.25);
        assert_eq!(main["lastTool"], "Bash");
        assert_eq!(main["suggested"]["label"], "Answer");
        assert_eq!(main["suggested"]["cmd"], "sessions.show");
        assert_eq!(main["suggested"]["args"]["id"], SESSION);
        assert_eq!(main["suggested"]["project"], "/Users/me/projects/shop");
        assert_eq!(main["stop"]["cmd"], "agents.stop");
        assert_eq!(main["stop"]["args"]["pid"], 600);
        assert_eq!(main["to"], format!("/agents/{SESSION}"));
        assert_eq!(main["sources"]["since"], "hook event 2026-12-24:0", "the SessionStart line");
        assert_eq!(main["sources"]["model"], "hook event 2026-12-24:4", "the last event that named the model");
        assert_eq!(main["sources"]["project"], "hook event 2026-12-24:4");

        let sub = &rows[1];
        assert_eq!(sub["kind"], "subagent");
        assert_eq!(sub["id"], format!("{SESSION}/agent-7"));
        assert_eq!(sub["parent"], SESSION);
        assert_eq!(sub["title"], "Explore");
        assert_eq!(sub["state"], "running");
        assert_eq!(sub["to"], format!("/agents/{SESSION}%2Fagent-7"));
        assert_eq!(sub["stop"], Value::Null);
        assert_eq!(sub["suggested"]["label"], "Show");
        assert_eq!(sub["suggested"]["args"]["id"], SESSION, "a subagent's next action shows its session");
        assert_eq!(sub["sources"]["agentType"], "hook event 2026-12-24:3", "its SubagentStart");
        assert_eq!(sub["sources"]["since"], "hook event 2026-12-24:3");
        assert_eq!(sub["sources"]["model"], main["sources"]["model"], "a subagent runs on its session's model");

        let unhooked = &rows[2];
        assert_eq!(unhooked["hooked"], false);
        assert_eq!(unhooked["state"], "running", "a busy process with no events is running");
        assert_eq!(unhooked["costToday"], Value::Null);
        assert_eq!(unhooked["sources"]["model"], Value::Null, "no event and no transcript named one");

        let gone = &rows[3];
        assert_eq!(gone["id"], OTHER);
        assert_eq!(gone["state"], "finished");
        assert_eq!(gone["suggested"]["label"], "Resume");
        assert_eq!(gone["suggested"]["cmd"], "sessions.resume");
        assert_eq!(gone["stop"], Value::Null);
        assert_eq!(gone["pid"], Value::Null);

        let c = counts(&rows);
        assert_eq!((&c["waiting"], &c["running"], &c["finished"], &c["subagents"]), (&json!(1), &json!(1), &json!(1), &json!(1)));

        assert!(main["transcript"].as_str().unwrap().ends_with(&format!("/-Users-me-projects-shop/{SESSION}.jsonl")));
        let subs: Vec<&Value> = rows.iter().filter(|r| r["parent"] == SESSION).collect();
        let t = tree(main, &subs);
        assert_eq!(t["nodes"].as_array().unwrap().len(), 2);
        assert_eq!(t["nodes"][0]["tone"], "act");
        assert_eq!(t["nodes"][1]["label"], "Explore");
        assert_eq!(t["edges"][0]["to"], format!("{SESSION}/agent-7"));
    }

    #[test]
    fn unhooked_rows_follow_the_process_and_the_ten_minute_rule() {
        let mut g = gathered("", vec![live(SESSION, 600, "idle"), live(OTHER, 700, "idle")], "2026-12-24T10:30:00Z");
        g.known.insert(SESSION.into(), json!({ "id": SESSION, "status": "waiting", "waitingFor": "question", "lastActive": "2026-12-24T10:25:00Z", "title": "Ask me", "cwd": "/Users/me/projects/shop", "setup": "deep-work" }));
        g.known.insert(OTHER.into(), json!({ "id": OTHER, "status": "waiting", "waitingFor": "turn-ended", "lastActive": "2026-12-24T08:00:00Z", "title": "Quiet" }));
        let rows = assemble(&g);
        assert_eq!(rows[0]["id"], SESSION);
        assert_eq!(rows[0]["state"], "waiting");
        assert_eq!(rows[0]["needsAnswer"], true);
        assert_eq!(rows[0]["suggested"]["label"], "Answer");
        assert_eq!(rows[0]["setup"], "deep-work");
        assert_eq!(rows[0]["hooked"], false);
        assert_eq!(rows[1]["state"], "idle", "quiet for hours");
        assert_eq!(rows[1]["suggested"]["label"], "Resume");
        assert_eq!(rows[1]["suggested"]["cmd"], "sessions.resume");
        assert_eq!(rows[1]["tone"], "none");

        // A permission prompt asked an hour ago still waits on the person: the sessions screen says so, and a
        // hooked session would read the same.
        let mut g = gathered("", vec![live(SESSION, 600, "idle"), live(OTHER, 700, "")], "2026-12-24T10:30:00Z");
        g.known.insert(SESSION.into(), json!({ "id": SESSION, "status": "waiting", "waitingFor": "permission", "lastActive": "2026-12-24T09:30:00Z", "title": "Approve rm" }));
        g.known.insert(OTHER.into(), json!({ "id": OTHER, "status": "running", "lastActive": "2026-12-24T10:00:00Z", "title": "Mid-turn, quiet" }));
        let rows = assemble(&g);
        assert_eq!((rows[0]["id"].as_str(), rows[0]["state"].as_str(), rows[0]["needsAnswer"].as_bool()), (Some(SESSION), Some("waiting"), Some(true)));
        assert_eq!(rows[0]["suggested"]["label"], "Answer");
        assert_eq!(rows[0]["tone"], "act");
        assert_eq!(rows[1]["state"], "idle", "a turn the transcript says is open, but quiet for half an hour");
        let fresh = gathered("", vec![live(OTHER, 700, "")], "2026-12-24T10:05:00Z");
        let mut fresh = fresh;
        fresh.known.insert(OTHER.into(), json!({ "id": OTHER, "status": "running", "lastActive": "2026-12-24T10:00:00Z" }));
        assert_eq!(assemble(&fresh)[0]["state"], "running");
    }

    #[test]
    fn titles_and_details_are_redacted() {
        assert_eq!(redact("deploy with sk-test-abcdefghijklmnopqrstuvwxyz now"), "deploy with [hidden] now");
        assert_eq!(redact("git status"), "git status");
        assert_eq!(enc("a b/c"), "a%20b%2Fc");
    }

    #[test]
    fn an_unknown_id_is_an_answer_not_an_error() {
        let sub = format!("{SESSION}/agent-7");
        let v = gone(&sub, SESSION, true);
        assert_eq!(v["available"], false);
        assert_eq!(v["id"], sub.as_str());
        assert!(v["reason"].as_str().unwrap().contains("is live or was heard from today"));
        assert_eq!(v["sessionTo"], format!("/sessions/{SESSION}"));
        assert_eq!(gone(SESSION, SESSION, false)["sessionTo"], Value::Null, "no link to a session the index does not have");
    }

    #[test]
    fn stop_wants_a_listed_pid() {
        let text = start("2026-12-24T10:00:00Z", SESSION) + &pre_bash("2026-12-24T10:00:10Z", SESSION, "pnpm test") + &start("2026-12-24T09:00:00Z", OTHER) + &end("2026-12-24T09:30:00Z", OTHER);
        let g = gathered(&text, vec![live(SESSION, 600, "busy"), live("cccccccc-0000-4000-8000-000000000003", 700, "busy")], "2026-12-24T10:01:00Z");
        let rows = assemble(&g);
        let (row, preview) = stop_plan(&rows, 600).unwrap();
        assert_eq!(row["id"], SESSION);
        assert_eq!(preview.effect, "Stops the agent process 600 (Checkout form).");
        assert_eq!(preview.command, "kill -TERM 600");
        assert!(preview.destructive);
        let (_, untitled) = stop_plan(&rows, 700).unwrap();
        assert_eq!(untitled.effect, "Stops the agent process 700 (untitled session).");
        assert!(stop_plan(&rows, 601).unwrap_err().to_string().contains("not an agent in the list"), "a pid no row has is refused");
        assert!(stop_plan(&rows, 1).is_err());
        assert!(stop_plan(&rows, 0).is_err());

        // Through the command: the pid gate comes before anything is gathered.
        let _lock = util::test_lock();
        std::env::set_var("BOLT_DRY_RUN", "1");
        let dir = tempfile::tempdir().unwrap();
        let paths = hooks::Paths { data: dir.path().join("data"), settings: dir.path().join("settings.json"), codex_hooks: dir.path().join("hooks.json") };
        assert!(super::stop(&paths, &json!({ "pid": 1 })).is_err());
        std::env::remove_var("BOLT_DRY_RUN");
    }
}
