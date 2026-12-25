//! What the events of a day say about each session and subagent, folded into one record per agent, and the
//! rule that turns the record and the process into a state word.
//!
//! State precedence (`state_of`), from the strongest signal down:
//! 1. `SessionEnd` seen → `finished`. No process with the session open → `finished`, after a grace of
//!    `GONE_GRACE_SECS`: Claude Code writes its status file a moment after `SessionStart` fires, so a session
//!    that just began may have spoken before `live_sessions` can see it. A crashed or killed session (no
//!    `SessionEnd`) reads as finished once the grace is over, whatever its last event was.
//! 2. Blocked → `waiting`, however long ago: the session's last state event is a `PermissionRequest` or a
//!    `Notification` of type `permission_prompt`, `agent_needs_input`, `elicitation_dialog` or
//!    `elicitation_url_dialog`; or one of its subagents sent such an event and nothing since. This outranks
//!    Claude Code's own status file, which says `busy` while a permission prompt is open. The cost: a long
//!    tool the person approved reads as waiting until its `PostToolUse` arrives.
//! 3. The status file says `busy` → `running`.
//! 4. The last state-bearing event of the session itself (subagents' events do not count):
//!    - `Stop`, `StopFailure`, `Interrupt`, or a `Notification` of type `idle_prompt` → `waiting` for ten
//!      minutes (the operator's turn), then `idle`.
//!    - Anything that shows the turn going on (`SessionStart`, `UserPromptSubmit`, `PreToolUse`, `PostToolUse`,
//!      `PostToolUseFailure`, `PermissionDenied`, `SubagentStart`, `SubagentStop`, `PreCompact`, `PostCompact`,
//!      `TaskCreated`, `TaskCompleted`) → `running` for ten minutes, then `idle`.
//!    - `ConfigChange`, `CwdChanged`, `TeammateIdle`, other notifications and raw lines move nothing.
//! 5. No state event at all → `idle`.
//!
//! Ten minutes counts from the last event of any kind, subagents included.
//!
//! An event carrying `agent_id` describes a subagent only when a `SubagentStart` for that id was seen (or the
//! event is that `SubagentStart`). Claude Code also sets `agent_id` for in-process teammates and tasks, which
//! no `SubagentStart` opens and no `SubagentStop` closes; those events are the session's own, so a teammate
//! never shows as a subagent that runs forever.

use super::events::Event;
use chrono::{DateTime, Utc};
use std::collections::BTreeMap;

pub const IDLE_AFTER_SECS: i64 = 10 * 60;
/// How long a session with no process is still believed alive after its last event (see the header).
pub const GONE_GRACE_SECS: i64 = 30;

/// One subagent a session started.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Sub {
    pub id: String,
    pub agent_type: Option<String>,
    pub started: Option<String>,
    /// The events (`<day>:<line>`, as `agents.events` names them) that gave the agent type and the start.
    pub agent_type_from: Option<String>,
    pub started_from: Option<String>,
    pub last_event_at: Option<String>,
    pub last_event: Option<String>,
    pub last_tool: Option<String>,
    pub tool_calls: u32,
    pub failures: u32,
    pub last_failed: bool,
    /// Its last event asked the person for something.
    pub blocked: bool,
    pub finished: bool,
}

/// One session, as its events describe it.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Fold {
    pub id: String,
    pub cwd: String,
    pub transcript: Option<String>,
    pub model: Option<String>,
    pub permission_mode: Option<String>,
    /// The events (`<day>:<line>`) that last gave the folder, the model and the permission mode, and the one
    /// `started` is from.
    pub cwd_from: Option<String>,
    pub model_from: Option<String>,
    pub permission_mode_from: Option<String>,
    pub started_from: Option<String>,
    pub title: Option<String>,
    pub first_prompt: Option<String>,
    /// When `SessionStart` arrived, else the first event heard.
    pub started: Option<String>,
    pub last_event_at: Option<String>,
    /// The last state-bearing event of the session itself.
    pub last_event: Option<String>,
    pub last_notification: Option<String>,
    pub last_tool: Option<String>,
    /// Today only, subagents included.
    pub tool_calls: u32,
    pub failures: u32,
    pub last_failed: bool,
    pub ended: bool,
    pub events_today: u32,
    /// A subagent whose last event asked the person for something.
    pub blocked_agent: Option<String>,
    pub subagents: BTreeMap<String, Sub>,
}

/// True when the event says something about the agent's state.
fn moves_state(e: &Event) -> bool {
    match e.name.as_str() {
        "Notification" => matches!(e.notification_type.as_deref(), Some("permission_prompt" | "agent_needs_input" | "elicitation_dialog" | "elicitation_url_dialog" | "idle_prompt")),
        "ConfigChange" | "CwdChanged" | "TeammateIdle" | "raw" | "unknown" => false,
        _ => true,
    }
}

fn blocked(last_event: Option<&str>, last_notification: Option<&str>) -> bool {
    match last_event {
        Some("PermissionRequest") => true,
        Some("Notification") => matches!(last_notification, Some("permission_prompt" | "agent_needs_input" | "elicitation_dialog" | "elicitation_url_dialog")),
        _ => false,
    }
}

/// True when the event asks the person for something.
fn blocks(e: &Event) -> bool {
    blocked(Some(&e.name), e.notification_type.as_deref())
}

/// True when the session waits on an answer: its own prompt, or one inside a subagent.
pub fn needs_answer(f: &Fold) -> bool {
    blocked(f.last_event.as_deref(), f.last_notification.as_deref()) || f.blocked_agent.is_some()
}

/// True when the time is within the idle window.
pub fn recent(at: Option<&str>, now: DateTime<Utc>) -> bool {
    within(at, now, IDLE_AFTER_SECS)
}

fn within(at: Option<&str>, now: DateTime<Utc>, secs: i64) -> bool {
    at.and_then(|t| DateTime::parse_from_rfc3339(t).ok()).map(|t| (now - t.with_timezone(&Utc)).num_seconds() < secs).unwrap_or(false)
}

fn turn_over(last_event: Option<&str>, last_notification: Option<&str>) -> bool {
    match last_event {
        Some("Stop" | "StopFailure" | "Interrupt") => true,
        Some("Notification") => last_notification == Some("idle_prompt"),
        _ => false,
    }
}

/// Folds a day's events (oldest first) into one record per session. Counters count only events of `today`.
pub fn fold(events: &[Event], today: &str) -> BTreeMap<String, Fold> {
    let mut out: BTreeMap<String, Fold> = BTreeMap::new();
    for e in events {
        if e.session_id.is_empty() {
            continue;
        }
        let f = out.entry(e.session_id.clone()).or_insert_with(|| Fold { id: e.session_id.clone(), ..Default::default() });
        let is_today = e.day == today;
        if is_today {
            f.events_today += 1;
        }
        let at = format!("{}:{}", e.day, e.line);
        if !e.cwd.is_empty() {
            f.cwd = e.cwd.clone();
            f.cwd_from = Some(at.clone());
        }
        if e.transcript_path.is_some() {
            f.transcript = e.transcript_path.clone();
        }
        if e.model.is_some() {
            f.model = e.model.clone();
            f.model_from = Some(at.clone());
        }
        if e.permission_mode.is_some() {
            f.permission_mode = e.permission_mode.clone();
            f.permission_mode_from = Some(at.clone());
        }
        if e.title.is_some() {
            f.title = e.title.clone();
        }
        if f.started.is_none() || e.name == "SessionStart" {
            f.started = Some(e.received_at.clone());
            f.started_from = Some(at.clone());
        }
        f.last_event_at = Some(e.received_at.clone());
        if e.name == "UserPromptSubmit" && f.first_prompt.is_none() && !e.detail.is_empty() {
            f.first_prompt = Some(e.detail.clone());
        }
        // A subagent's own events describe the subagent; SubagentStart and SubagentStop describe both. An
        // agent_id no SubagentStart opened (a teammate, a task) is the session's own.
        let starts_or_stops = matches!(e.name.as_str(), "SubagentStart" | "SubagentStop");
        let sub_agent = e.agent_id.as_ref().filter(|a| e.name == "SubagentStart" || f.subagents.contains_key(a.as_str()));
        if let Some(agent) = sub_agent {
            let s = f.subagents.entry(agent.clone()).or_insert_with(|| Sub { id: agent.clone(), ..Default::default() });
            if e.agent_type.is_some() {
                s.agent_type = e.agent_type.clone();
                s.agent_type_from = Some(at.clone());
            }
            if s.started.is_none() || e.name == "SubagentStart" {
                s.started = Some(e.received_at.clone());
                s.started_from = Some(at.clone());
            }
            s.last_event_at = Some(e.received_at.clone());
            if moves_state(e) {
                s.last_event = Some(e.name.clone());
            }
            if blocks(e) {
                s.blocked = true;
                f.blocked_agent = Some(agent.clone());
            } else {
                s.blocked = false;
                if f.blocked_agent.as_deref() == Some(agent.as_str()) {
                    f.blocked_agent = None;
                }
            }
            match e.name.as_str() {
                "SubagentStop" => s.finished = true,
                "PreToolUse" => {
                    s.last_tool = e.tool.clone();
                    if is_today {
                        s.tool_calls += 1;
                        f.tool_calls += 1;
                    }
                }
                "PostToolUse" => s.last_failed = false,
                "PostToolUseFailure" => {
                    s.last_failed = true;
                    if is_today {
                        s.failures += 1;
                        f.failures += 1;
                    }
                }
                _ => {}
            }
            if !starts_or_stops {
                continue;
            }
        }
        if moves_state(e) {
            f.last_event = Some(e.name.clone());
            f.last_notification = if e.name == "Notification" { e.notification_type.clone() } else { None };
        }
        match e.name.as_str() {
            "SessionStart" => f.ended = false,
            "SessionEnd" => f.ended = true,
            "PreToolUse" => {
                f.last_tool = e.tool.clone();
                if is_today {
                    f.tool_calls += 1;
                }
            }
            "PostToolUse" => f.last_failed = false,
            "PostToolUseFailure" => {
                f.last_failed = true;
                if is_today {
                    f.failures += 1;
                }
            }
            "StopFailure" if is_today => f.failures += 1,
            _ => {}
        }
    }
    out
}

/// The state word for a hooked session. `live` is Claude Code's own status ("busy", "idle" or "") when a
/// process has the session open, `None` when none does.
pub fn state_of(f: &Fold, live: Option<&str>, now: DateTime<Utc>) -> &'static str {
    let fresh = recent(f.last_event_at.as_deref(), now);
    if f.ended || (live.is_none() && !within(f.last_event_at.as_deref(), now, GONE_GRACE_SECS)) {
        return "finished";
    }
    if needs_answer(f) {
        return "waiting";
    }
    if live == Some("busy") {
        return "running";
    }
    let last = f.last_event.as_deref();
    let notice = f.last_notification.as_deref();
    if last.is_none() {
        return "idle";
    }
    if !fresh {
        return "idle";
    }
    if turn_over(last, notice) {
        "waiting"
    } else {
        "running"
    }
}

/// The state of a subagent: finished when it stopped or its session has, waiting when it asked for something,
/// else running while fresh.
pub fn sub_state_of(s: &Sub, parent_state: &str, now: DateTime<Utc>) -> &'static str {
    if s.finished || parent_state == "finished" {
        "finished"
    } else if s.blocked {
        "waiting"
    } else if recent(s.last_event_at.as_deref(), now) || parent_state == "running" {
        "running"
    } else {
        "idle"
    }
}

/// The row's tint: red when the last tool failed and nothing has worked since, else by state.
pub fn tone_of(state: &str, last_failed: bool, last_event: Option<&str>) -> &'static str {
    if state != "finished" && (last_failed || last_event == Some("StopFailure")) {
        return "stop";
    }
    match state {
        "running" => "go",
        "waiting" => "act",
        _ => "none",
    }
}

#[cfg(test)]
mod tests {
    use super::super::events::{parse_text, sample::*};
    use super::*;

    const DAY: &str = "2026-12-24";

    fn at(hhmmss: &str) -> String {
        format!("{DAY}T{hhmmss}Z")
    }
    fn now(hhmmss: &str) -> DateTime<Utc> {
        DateTime::parse_from_rfc3339(&at(hhmmss)).unwrap().with_timezone(&Utc)
    }
    fn folded(text: &str) -> Fold {
        fold(&parse_text(text, DAY).events, DAY).remove(SESSION).unwrap()
    }

    #[test]
    fn a_tool_in_flight_is_running_and_a_permission_prompt_waits_however_old() {
        let text = start(&at("10:00:00"), SESSION) + &prompt(&at("10:00:05"), SESSION, "Fix it") + &pre_bash(&at("10:00:10"), SESSION, "pnpm test");
        let f = folded(&text);
        assert_eq!(f.title.as_deref(), Some("Checkout form"));
        assert_eq!(f.first_prompt.as_deref(), Some("Fix it"));
        assert_eq!(f.last_tool.as_deref(), Some("Bash"));
        assert_eq!(f.tool_calls, 1);
        assert_eq!(f.started.as_deref(), Some(at("10:00:00").as_str()));
        assert_eq!(state_of(&f, Some("idle"), now("10:01:00")), "running", "the events win over a stale status file");
        assert_eq!(state_of(&f, Some(""), now("10:20:00")), "idle", "nothing heard for ten minutes");
        assert_eq!(state_of(&f, Some("busy"), now("10:20:00")), "running", "but a busy process is running");
        assert_eq!(state_of(&f, None, now("10:20:00")), "finished", "no process and nothing heard");
        assert_eq!(state_of(&f, None, now("10:00:20")), "running", "no process found yet, but the hook spoke within the grace");
        assert_eq!(state_of(&f, None, now("10:01:00")), "finished", "no process and the grace is over: killed or crashed");

        let waiting = folded(&(text.clone() + &notification(&at("10:00:12"), SESSION, "permission_prompt")));
        assert_eq!(state_of(&waiting, Some("idle"), now("13:00:00")), "waiting", "blocked stays waiting");
        assert_eq!(state_of(&waiting, Some("busy"), now("10:01:00")), "waiting", "the status file says busy at a permission prompt");
        assert!(needs_answer(&waiting));
        let approved = folded(&(text.clone() + &notification(&at("10:00:12"), SESSION, "permission_prompt") + &post_bash(&at("10:00:40"), SESSION, "pnpm test")));
        assert_eq!(state_of(&approved, Some("busy"), now("10:01:00")), "running", "the next event clears it");
        assert!(!needs_answer(&approved));
        assert_eq!(tone_of("waiting", false, Some("Notification")), "act");
        let denied = folded(&(text.clone() + &notification(&at("10:00:12"), SESSION, "auth_success")));
        assert_eq!(denied.last_event.as_deref(), Some("PreToolUse"), "other notifications move nothing");
    }

    #[test]
    fn stop_is_the_operators_turn_then_idle_and_end_is_finished() {
        let text = start(&at("10:00:00"), SESSION) + &pre_bash(&at("10:00:10"), SESSION, "ls") + &post_bash(&at("10:00:11"), SESSION, "ls") + &stop(&at("10:00:30"), SESSION);
        let f = folded(&text);
        assert_eq!(state_of(&f, Some("idle"), now("10:05:00")), "waiting");
        assert_eq!(state_of(&f, Some("idle"), now("10:30:00")), "idle");
        let typed = folded(&(text.clone() + &prompt(&at("10:31:00"), SESSION, "Next")));
        assert_eq!(state_of(&typed, Some("idle"), now("10:31:05")), "running", "a prompt after Stop is running again");
        let idle_prompt = folded(&(text.clone() + &notification(&at("10:01:30"), SESSION, "idle_prompt")));
        assert_eq!(state_of(&idle_prompt, Some("idle"), now("10:02:00")), "waiting");
        assert_eq!(state_of(&f, None, now("10:05:00")), "finished", "Stop with no process is finished, not the operator's turn");
        let ended = folded(&(text + &end(&at("10:40:00"), SESSION)));
        assert_eq!(state_of(&ended, Some("idle"), now("10:40:05")), "finished");
        assert!(ended.ended);
        assert_eq!(tone_of("finished", true, None), "none");
    }

    #[test]
    fn failures_tint_until_a_tool_works_again() {
        let base = start(&at("10:00:00"), SESSION) + &pre_bash(&at("10:00:10"), SESSION, "pnpm test") + &failed(&at("10:00:14"), SESSION);
        let f = folded(&base);
        assert_eq!(f.failures, 1);
        assert!(f.last_failed);
        assert_eq!(state_of(&f, Some(""), now("10:00:20")), "running", "the model goes on after a failed tool");
        assert_eq!(tone_of("running", f.last_failed, f.last_event.as_deref()), "stop");
        let fixed = folded(&(base + &pre_bash(&at("10:00:20"), SESSION, "pnpm test") + &post_bash(&at("10:00:25"), SESSION, "pnpm test")));
        assert!(!fixed.last_failed);
        assert_eq!(fixed.tool_calls, 2);
        assert_eq!(tone_of("running", fixed.last_failed, fixed.last_event.as_deref()), "go");
    }

    #[test]
    fn subagents_are_their_own_rows_and_only_todays_calls_count() {
        let yesterday = "2026-12-23";
        let old = parse_text(&(start("2026-12-23T23:50:00Z", SESSION) + &pre_bash("2026-12-23T23:55:00Z", SESSION, "ls")), yesterday).events;
        let today_text = subagent(&at("00:01:00"), SESSION, "SubagentStart", "agent-7")
            + &agent_tool(&at("00:01:05"), SESSION, "agent-7", "/p/a.md")
            + &agent_tool(&at("00:01:06"), SESSION, "agent-7", "/p/b.md")
            + &subagent(&at("00:02:00"), SESSION, "SubagentStart", "agent-8");
        let mut all = old;
        all.extend(parse_text(&today_text, DAY).events);
        let folds = fold(&all, DAY);
        let f = &folds[SESSION];
        assert_eq!(f.tool_calls, 2, "yesterday's call is not counted, the subagent's two are");
        assert_eq!(f.events_today, 4);
        assert_eq!(f.started.as_deref(), Some("2026-12-23T23:50:00Z"));
        assert_eq!(f.last_event.as_deref(), Some("SubagentStart"));
        assert_eq!(f.last_tool.as_deref(), Some("Bash"), "a subagent's tool is not the session's");
        assert_eq!(f.subagents.len(), 2);
        let seven = &f.subagents["agent-7"];
        assert_eq!(seven.tool_calls, 2);
        assert_eq!(seven.last_tool.as_deref(), Some("Read"));
        assert_eq!(seven.agent_type.as_deref(), Some("Explore"));
        let state = state_of(f, Some(""), now("00:03:00"));
        assert_eq!(state, "running");
        assert_eq!(sub_state_of(seven, state, now("00:03:00")), "running");
        assert_eq!(sub_state_of(seven, "finished", now("00:03:00")), "finished");

        let asked = fold(&parse_text(&(today_text.clone() + &agent_permission(&at("00:02:30"), SESSION, "agent-7")), DAY).events, DAY);
        let f = &asked[SESSION];
        assert_eq!(f.blocked_agent.as_deref(), Some("agent-7"));
        assert_eq!(state_of(f, Some("busy"), now("00:03:00")), "waiting", "a prompt inside a subagent reaches the session");
        assert!(needs_answer(f));
        assert_eq!(sub_state_of(&f.subagents["agent-7"], "waiting", now("00:03:00")), "waiting");
        let answered = fold(&parse_text(&(today_text.clone() + &agent_permission(&at("00:02:30"), SESSION, "agent-7") + &agent_tool(&at("00:02:40"), SESSION, "agent-7", "/p/c.md")), DAY).events, DAY);
        assert_eq!(answered[SESSION].blocked_agent, None);
        assert_eq!(state_of(&answered[SESSION], Some("busy"), now("00:03:00")), "running");

        let stopped = fold(&parse_text(&(today_text + &subagent(&at("00:05:00"), SESSION, "SubagentStop", "agent-7")), DAY).events, DAY);
        let seven = &stopped[SESSION].subagents["agent-7"];
        assert!(seven.finished);
        assert_eq!(sub_state_of(seven, "running", now("00:05:10")), "finished");
        assert_eq!(sub_state_of(&stopped[SESSION].subagents["agent-8"], "idle", now("00:30:00")), "idle");
    }

    #[test]
    fn an_agent_id_without_a_subagent_start_is_the_sessions_own() {
        // A teammate or task: every event carries agent_id, nothing ever sends SubagentStart or SubagentStop.
        let text = agent_event(&at("10:00:00"), SESSION, "agent-main", "SessionStart")
            + &agent_event(&at("10:00:05"), SESSION, "agent-main", "UserPromptSubmit")
            + &agent_tool(&at("10:00:10"), SESSION, "agent-main", "/p/a.md")
            + &agent_event(&at("10:00:20"), SESSION, "agent-main", "SessionEnd");
        let f = folded(&text);
        assert!(f.subagents.is_empty(), "no SubagentStart, so no subagent row");
        assert!(f.ended);
        assert_eq!(f.last_event.as_deref(), Some("SessionEnd"));
        assert_eq!(f.last_tool.as_deref(), Some("Read"));
        assert_eq!(f.tool_calls, 1);
        assert_eq!(state_of(&f, Some("idle"), now("10:00:25")), "finished");
        // Once SubagentStart opened the id, its events are the subagent's.
        let started = folded(&(start(&at("10:00:00"), SESSION) + &subagent(&at("10:00:01"), SESSION, "SubagentStart", "agent-7") + &agent_tool(&at("10:00:02"), SESSION, "agent-7", "/p/a.md")));
        assert_eq!(started.subagents.len(), 1);
        assert_eq!(started.last_tool, None, "the subagent's tool is not the session's");
        assert_eq!(started.subagents["agent-7"].last_tool.as_deref(), Some("Read"));
    }

    #[test]
    fn each_value_names_the_event_it_came_from() {
        let text = start(&at("10:00:00"), SESSION) + &prompt(&at("10:00:05"), SESSION, "Go") + &subagent(&at("10:00:09"), SESSION, "SubagentStart", "agent-7");
        let f = folded(&text);
        assert_eq!(f.started_from.as_deref(), Some(format!("{DAY}:0").as_str()), "the SessionStart line");
        assert_eq!(f.cwd_from.as_deref(), Some(format!("{DAY}:2").as_str()));
        assert_eq!(f.model_from.as_deref(), Some(format!("{DAY}:2").as_str()), "the last event that named a model");
        assert_eq!(f.permission_mode_from.as_deref(), Some(format!("{DAY}:2").as_str()));
        assert_eq!(f.subagents["agent-7"].agent_type_from.as_deref(), Some(format!("{DAY}:2").as_str()));
        assert_eq!(f.subagents["agent-7"].started_from.as_deref(), Some(format!("{DAY}:2").as_str()));
    }
}
