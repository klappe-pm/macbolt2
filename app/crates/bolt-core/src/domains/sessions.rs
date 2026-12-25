//! sessions: every agent session on this Mac (Claude Code and Codex), the prompts typed into them,
//! and saved setups for starting new ones.
//!
//! Sources: `~/.claude/projects/<folder>/<id>.jsonl` (and `<id>/subagents/agent-*.jsonl` beside it),
//! `~/.claude/history.jsonl`, `~/.claude/sessions/<pid>.json`, `~/.codex/sessions/**/rollout-*.jsonl`,
//! `~/.codex/history.jsonl`, and MacBolt's own `setups.json` and `launches.jsonl` (one line per session
//! MacBolt started from a setup; the first session of that runtime to start in the launch's folder within
//! ten minutes is traced to it and bound to the line, see `setups::trace`).
//!
//! For other domains (the agent manager joins these with hook events):
//! - `live_sessions() -> Vec<LiveRow>`: every session with an agent process alive now: id, runtime, pid,
//!   cwd, state ("busy", "idle" or empty), entrypoint and when it started.
//! - `session_summary(id) -> Option<Value>`: the same row `sessions.list` gives for one session, or
//!   `None` when its transcript is not on this Mac.
//! - `titles() -> HashMap<id, title>`: the title of every indexed session.

mod claude;
mod codex;
mod detail;
mod index;
mod live;
mod model;
mod prompts;
mod setups;

use crate::util::{self, arg, arg_opt};
use anyhow::{anyhow, bail, Result};
use chrono::{Local, Utc};
use index::{Index, Indexed, Roots};
use live::Live;
use model::{clip, parse_time, redact, Parsed, Summary, CLAUDE, CODEX};
use serde::Serialize;
use serde_json::{json, Value};
use setups::Setup;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::{Path, PathBuf};

pub fn dispatch(cmd: &str, args: &Value) -> Option<Result<Value>> {
    let roots = Roots::real();
    match cmd {
        "sessions.list" => Some(list(&roots, args)),
        "sessions.get" => Some(get(&roots, args)),
        "sessions.agent" => Some(agent(&roots, args)),
        "sessions.resume" => Some(resume(&roots, args)),
        "sessions.show" => Some(show(&roots, args)),
        "sessions.open" => Some(open(&roots, args)),
        "sessions.new" => Some(new_session(&roots, args)),
        "prompts.list" => Some(prompts_list(&roots, args)),
        "prompts.get" => Some(prompts_get(&roots, args)),
        "prompts.reuse" => Some(prompts_reuse(&roots, args)),
        "setups.list" => Some(setups_list(&roots)),
        "setups.get" => Some(setups_get(&roots, args)),
        "setups.preview" => Some(setups_preview(&roots, args)),
        "setups.save" => Some(setups::save(&roots.data, args)),
        "setups.delete" => Some(setups::delete(&roots.data, args)),
        "setups.duplicate" => Some(setups::duplicate(&roots.data, args)),
        _ => None,
    }
}

// ---------- shared ----------

/// The operator's projects, longest path first, so a folder inside a project maps to that project.
fn repo_paths() -> Vec<String> {
    let mut repos: Vec<String> = util::find_repos().iter().map(|p| p.to_string_lossy().to_string()).collect();
    repos.sort_by(|a, b| b.len().cmp(&a.len()));
    repos
}

/// The project a folder belongs to (the folder itself when it is in none), and its display name.
fn project_of(cwd: &str, repos: &[String]) -> (String, String) {
    let project = repos.iter().find(|r| cwd == r.as_str() || cwd.starts_with(&format!("{r}/"))).cloned().unwrap_or_else(|| cwd.to_string());
    let name = Path::new(&project).file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
    (project, name)
}

fn program_for(runtime: &str) -> &'static str {
    if runtime == CODEX {
        "codex"
    } else {
        "claude"
    }
}

fn resume_args(s: &Summary) -> Vec<&str> {
    if s.runtime == CODEX {
        vec!["resume", s.id.as_str()]
    } else {
        vec!["--resume", s.id.as_str()]
    }
}

/// "running", "waiting" (the agent's turn is over and the operator has not answered) or "ended".
fn status(s: &Summary, live: Option<&Live>, now: chrono::DateTime<Utc>) -> &'static str {
    let Some(l) = live else { return "ended" };
    if l.state == "busy" {
        return "running";
    }
    let recent = s.last_active.as_deref().and_then(parse_time).map(|t| (now - t).num_hours() < 24).unwrap_or(false);
    // Without a state file (a resumed CLI session, Codex), the transcript says: the agent ended its turn, or
    // a tool call sits there with no result, which is the runtime waiting for approval.
    let quiet = l.state == "idle" || (l.state.is_empty() && (s.ended_turn || s.last_turn == model::PERMISSION));
    if quiet && recent {
        "waiting"
    } else {
        "running"
    }
}

/// Why a waiting session waits: "question" or "permission" (it needs an answer) or "turn-ended" (it is
/// the operator's turn). `None` unless the session is waiting.
fn waiting_for(s: &Summary, state: &str) -> Option<&'static str> {
    if state != "waiting" {
        return None;
    }
    Some(match s.last_turn.as_str() {
        model::QUESTION => model::QUESTION,
        model::PERMISSION => model::PERMISSION,
        _ => model::TURN_ENDED,
    })
}

/// True when the session is waiting on an answer rather than on the operator's next move.
fn needs_answer(why: Option<&str>) -> bool {
    matches!(why, Some(model::QUESTION) | Some(model::PERMISSION))
}

fn codex_pairs(index: &Index) -> Vec<(String, String)> {
    index.sessions.iter().filter(|s| s.summary.runtime == CODEX && s.summary.parent_id.is_none()).map(|s| (s.summary.id.clone(), s.summary.cwd.clone())).collect()
}

/// The setup each top-level session in the index was started from, by session id (see `setups::trace`).
fn traced(roots: &Roots, index: &Index) -> HashMap<String, String> {
    let started: Vec<setups::Started<'_>> = index
        .sessions
        .iter()
        .filter(|s| s.summary.parent_id.is_none())
        .map(|s| setups::Started { id: &s.summary.id, program: program_for(&s.summary.runtime), cwd: &s.summary.cwd, started: s.summary.started.as_deref() })
        .collect();
    setups::traced(&roots.data, &started)
}

/// One session as `sessions.list` shows it. `setup` is the setup it was traced to, when one was.
fn row(s: &Indexed, live: Option<&Live>, repos: &[String], setup: Option<&str>, now: chrono::DateTime<Utc>) -> Value {
    let m = &s.summary;
    let (project, project_name) = project_of(&m.cwd, repos);
    let project_known = repos.iter().any(|r| r == &project);
    let state = status(m, live, now);
    let why = waiting_for(m, state);
    let installed = util::has_tool(program_for(&m.runtime));
    let folder_ok = !m.cwd.is_empty() && Path::new(&m.cwd).is_dir();
    let note = if !installed {
        format!("{} is not installed.", m.runtime)
    } else if !folder_ok {
        "The folder this session ran in is gone.".to_string()
    } else {
        String::new()
    };
    json!({
        "id": m.id,
        "runtime": m.runtime,
        "project": if project.is_empty() { Value::Null } else { Value::String(project) },
        "projectName": project_name,
        "projectKnown": project_known,
        "cwd": m.cwd,
        "title": redact(&m.title),
        "started": m.started,
        "lastActive": m.last_active,
        "durationSecs": m.duration_secs,
        "activeSecs": m.active_secs,
        "turns": m.turns,
        "replies": m.replies,
        "models": m.models,
        "model": m.models.last().cloned().unwrap_or_default(),
        "tokensIn": m.tokens_in,
        "tokensCached": m.tokens_cached,
        "tokensOut": m.tokens_out,
        "branch": m.branch,
        "toolCalls": m.tool_calls,
        "filesTouched": m.files_touched,
        "subagents": m.subagents,
        "pullRequests": m.pull_requests,
        "permissionMode": m.permission_mode,
        "status": state,
        "waitingFor": why,
        "liveState": live.map(|l| l.state.clone()).filter(|x| !x.is_empty()),
        "pid": live.map(|l| l.pid),
        "openedIn": live.map(|l| l.entrypoint.clone()).filter(|x| !x.is_empty()),
        "suggested": if state == "running" { "Show" } else if needs_answer(why) { "Answer" } else { "Resume" },
        "canResume": installed && folder_ok,
        "resumeNote": note,
        "file": util::tilde(&s.file),
        "setup": setup,
    })
}

/// The files a session (or one of its agents) edited or wrote, relative to `project` when inside it.
fn file_rows(parsed: &Parsed, project: &str) -> Vec<Value> {
    parsed
        .files
        .iter()
        .map(|(path, f)| {
            let inside = !project.is_empty() && path.starts_with(&format!("{project}/"));
            json!({
                "path": if inside { path[project.len() + 1..].to_string() } else { util::tilde(Path::new(path)) },
                "full": path,
                "inProject": inside,
                "exists": Path::new(path).exists(),
                "edits": f.edits,
                "writes": f.writes,
                "first": f.first,
                "last": f.last,
            })
        })
        .collect()
}

/// The tools used, most used first.
fn tool_rows(parsed: &Parsed) -> Vec<Value> {
    let mut tools: Vec<Value> = parsed.tools.iter().map(|(name, (count, last))| json!({ "name": name, "count": count, "last": last })).collect();
    tools.sort_by(|a, b| b["count"].as_u64().cmp(&a["count"].as_u64()));
    tools
}

/// One live session, for other domains.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LiveRow {
    pub id: String,
    /// "Claude Code" or "Codex".
    pub runtime: String,
    pub pid: u32,
    pub cwd: String,
    /// "busy", "idle", or empty when the runtime does not say.
    pub state: String,
    pub entrypoint: String,
    pub started: Option<String>,
}

/// Every session with an agent process alive right now, lowest pid first.
pub fn live_sessions() -> Vec<LiveRow> {
    live_rows(&Roots::real())
}

fn live_rows(roots: &Roots) -> Vec<LiveRow> {
    let index = index::load(roots);
    let (live, _) = live::all(roots, &codex_pairs(&index));
    let mut out: Vec<LiveRow> = live
        .into_iter()
        .map(|(id, l)| {
            let s = index.find(&id).map(|s| &s.summary);
            let runtime = s.map(|s| s.runtime.clone()).unwrap_or_else(|| if l.entrypoint == "codex" { CODEX } else { CLAUDE }.to_string());
            // The index knows the transcript; until it is indexed, Claude Code's status file says where and when it started.
            let cwd = s.map(|s| s.cwd.clone()).filter(|c| !c.is_empty()).unwrap_or_else(|| l.cwd.clone());
            let started = s.and_then(|s| s.started.clone()).or_else(|| l.started.clone());
            LiveRow { id, runtime, pid: l.pid, cwd, state: l.state, entrypoint: l.entrypoint, started }
        })
        .collect();
    out.sort_by(|a, b| a.pid.cmp(&b.pid).then_with(|| a.id.cmp(&b.id)));
    out
}

/// The row `sessions.list` gives for one session, or `None` when it is not on this Mac.
pub fn session_summary(id: &str) -> Option<Value> {
    summary_of(&Roots::real(), id)
}

fn summary_of(roots: &Roots, id: &str) -> Option<Value> {
    let index = index::load(roots);
    let found = index.find(id)?;
    let (live, _) = live::all(roots, &codex_pairs(&index));
    let setup = traced(roots, &index);
    Some(row(found, live.get(id), &repo_paths(), setup.get(id).map(String::as_str), Utc::now()))
}

fn local_day(iso_time: Option<&str>) -> Option<String> {
    iso_time.and_then(parse_time).map(|t| t.with_timezone(&Local).date_naive().to_string())
}

fn unavailable(roots: &Roots) -> Option<Value> {
    if roots.claude.join("projects").is_dir() || roots.codex.join("sessions").is_dir() {
        return None;
    }
    Some(json!({
        "available": false,
        "reason": "No Claude Code or Codex sessions were found on this Mac.",
        "fix": "Install Claude Code or Codex and start a session in a project. MacBolt reads ~/.claude/projects and ~/.codex/sessions.",
    }))
}

/// Codex can import Claude Code sessions. It writes every copy in the same second, so a copy has no real
/// times and repeats a session that is already listed. Returns the copies whose original is still here and
/// that nobody has worked in since.
fn codex_copies(roots: &Roots, index: &Index) -> HashSet<String> {
    let Ok(v) = util::read_json::<Value>(&roots.codex.join("external_agent_session_imports.json")) else { return HashSet::new() };
    let known: HashSet<&str> = index.sessions.iter().map(|s| s.summary.id.as_str()).collect();
    let untouched: HashSet<&str> = index.sessions.iter().filter(|s| s.summary.duration_secs < 300).map(|s| s.summary.id.as_str()).collect();
    v.get("records")
        .and_then(|r| r.as_array())
        .into_iter()
        .flatten()
        .filter_map(|r| {
            let copy = r.get("imported_thread_id")?.as_str()?;
            let original = Path::new(r.get("source_path")?.as_str()?).file_stem()?.to_str()?;
            (known.contains(original) && untouched.contains(copy)).then(|| copy.to_string())
        })
        .collect()
}

/// The title of every session in the saved index, by id. Other screens use it to name a session.
pub fn titles() -> HashMap<String, String> {
    index::load_saved(&Roots::real()).sessions.into_iter().filter(|s| !s.summary.title.is_empty()).map(|s| (s.summary.id, redact(&s.summary.title))).collect()
}

/// Every saved setup's id and name, as `setups.json` holds them. Other domains (workspaces) use it to check
/// the setups they name. A setups file that cannot be read is an error, not an empty list.
pub fn setup_names() -> Result<Vec<(String, String)>> {
    Ok(setups::read_all(&Roots::real().data)?.into_iter().map(|s| (s.id, s.name)).collect())
}

// ---------- sessions ----------

/// The most days a range may reach back: a hundred years, so a crafted address cannot overflow the clock.
const MAX_DAYS: i64 = 36_500;

/// `sessions.list {project?, days?}`: sessions active in the last `days` (default 30, 0 for all), newest first.
fn list(roots: &Roots, args: &Value) -> Result<Value> {
    let days: i64 = arg_opt::<i64>(args, "days").unwrap_or(30).clamp(0, MAX_DAYS);
    let only: Option<String> = arg_opt::<String>(args, "project").map(|p| util::expand(&p).to_string_lossy().to_string());
    if let Some(mut v) = unavailable(roots) {
        v["sessions"] = json!([]);
        v["byDay"] = json!([]);
        return Ok(v);
    }
    let index = index::load(roots);
    let (live, _) = live::all(roots, &codex_pairs(&index));
    let repos = repo_paths();
    let setup_of = traced(roots, &index);
    let now = Utc::now();
    let cutoff = if days > 0 { Some(now - chrono::Duration::days(days)) } else { None };

    let mut rows = Vec::new();
    let mut older = 0usize;
    let mut helpers = 0usize;
    let copies = codex_copies(roots, &index);
    let mut imported = 0usize;
    let (mut running, mut waiting, mut answers) = (0usize, 0usize, 0usize);
    let mut by_day: BTreeMap<String, (u32, u32)> = BTreeMap::new();
    let shown_from = cutoff.map(|c| c.with_timezone(&Local).date_naive().to_string());
    // In the list (live, or active in the range) but started before it, so in no bar of the chart.
    let mut started_before = 0usize;
    // A Codex session's helpers are threads of their own, counted the way the record lists them.
    let mut helpers_of: HashMap<&str, usize> = HashMap::new();
    for s in &index.sessions {
        if let Some(parent) = s.summary.parent_id.as_deref() {
            *helpers_of.entry(parent).or_default() += 1;
        }
    }
    for s in &index.sessions {
        if s.summary.parent_id.is_some() {
            helpers += 1;
            continue;
        }
        let is_live = live.get(&s.summary.id);
        if is_live.is_none() && copies.contains(&s.summary.id) {
            imported += 1;
            continue;
        }
        let in_window = match cutoff {
            Some(c) => is_live.is_some() || s.summary.last_active.as_deref().and_then(parse_time).map(|t| t >= c).unwrap_or(false),
            None => true,
        };
        if !in_window {
            older += 1;
            continue;
        }
        let mut r = row(s, is_live, &repos, setup_of.get(&s.summary.id).map(String::as_str), now);
        if s.summary.runtime == CODEX {
            r["subagents"] = json!(helpers_of.get(s.summary.id.as_str()).copied().unwrap_or(0));
        }
        if let Some(p) = &only {
            let project = r["project"].as_str().unwrap_or("");
            if project != p && !project.starts_with(&format!("{p}/")) {
                continue;
            }
        }
        match r["status"].as_str() {
            Some("running") => running += 1,
            Some("waiting") => {
                waiting += 1;
                if needs_answer(r["waitingFor"].as_str()) {
                    answers += 1;
                }
            }
            _ => {}
        }
        if let Some(day) = local_day(s.summary.started.as_deref()) {
            if shown_from.as_ref().map(|from| &day < from).unwrap_or(false) {
                started_before += 1;
            }
            let slot = by_day.entry(day).or_default();
            if s.summary.runtime == CODEX {
                slot.1 += 1;
            } else {
                slot.0 += 1;
            }
        }
        rows.push(r);
    }
    // Live sessions first (those needing an answer, then the operator's turn, then running), then newest.
    let rank = |r: &Value| match r["status"].as_str() {
        Some("waiting") if needs_answer(r["waitingFor"].as_str()) => 0,
        Some("waiting") => 1,
        Some("running") => 2,
        _ => 3,
    };
    rows.sort_by(|a, b| rank(a).cmp(&rank(b)).then_with(|| b["lastActive"].as_str().cmp(&a["lastActive"].as_str())));
    let by_day: Vec<Value> = by_day
        .into_iter()
        .filter(|(day, _)| shown_from.as_ref().map(|from| day >= from).unwrap_or(true))
        .map(|(day, (cc, cx))| json!({ "day": day, "claude": cc, "codex": cx }))
        .collect();
    Ok(json!({
        "available": true,
        "sessions": rows,
        "days": days,
        "counts": { "running": running, "waiting": waiting, "needsAnswer": answers, "older": older, "helperThreads": helpers, "imported": imported, "startedBefore": started_before, "all": index.sessions.len() - helpers - imported },
        "byDay": by_day,
        "sources": [
            { "runtime": CLAUDE, "folder": util::tilde(&roots.claude.join("projects")), "exists": roots.claude.join("projects").is_dir(), "transcripts": index.claude_files, "installed": util::has_tool("claude") },
            { "runtime": CODEX, "folder": util::tilde(&roots.codex.join("sessions")), "exists": roots.codex.join("sessions").is_dir(), "transcripts": index.codex_files, "installed": util::has_tool("codex") },
        ],
        "index": { "file": util::tilde(&roots.cache_file()), "exists": roots.cache_file().is_file(), "readNow": index.read_now, "tooLarge": index.too_large },
    }))
}

/// `sessions.get {id, offset?, limit?}`: everything about one session, read from its transcript.
fn get(roots: &Roots, args: &Value) -> Result<Value> {
    let id: String = arg(args, "id")?;
    let offset: usize = arg_opt(args, "offset").unwrap_or(0);
    let limit: usize = arg_opt(args, "limit").unwrap_or(100);
    let role: Option<String> = arg_opt::<String>(args, "role").filter(|r| !r.is_empty());
    let q: Option<String> = arg_opt(args, "q");
    let from: Option<String> = arg_opt::<String>(args, "from").filter(|t| !t.is_empty());
    let to: Option<String> = arg_opt::<String>(args, "to").filter(|t| !t.is_empty());
    let tool: Option<String> = arg_opt::<String>(args, "tool").filter(|t| !t.is_empty());
    let index = index::load(roots);
    let Some(found) = index.find(&id) else {
        return Ok(json!({ "found": false, "reason": "There is no session with this id on this Mac. Its transcript may have been deleted." }));
    };
    let parsed = index::parse_file(&found.file)?;
    let (live, _) = live::all(roots, &codex_pairs(&index));
    let repos = repo_paths();
    let now = Utc::now();
    // Use the fresh read, not the cached summary, so the page and the transcript agree.
    let fresh = Indexed { file: found.file.clone(), size: found.size, summary: parsed.summary.clone() };
    let setup_of = traced(roots, &index);
    let mut session = row(&fresh, live.get(&id), &repos, setup_of.get(&id).map(String::as_str), now);
    let m = &parsed.summary;
    session["bytes"] = json!(found.size);
    session["firstPrompt"] = json!(redact(&m.first_prompt));
    session["lastReply"] = json!(redact(&parsed.last_reply));
    session["lastReplyTime"] = json!(parsed.last_reply_time);
    session["version"] = json!(m.version);
    session["endedTurn"] = json!(m.ended_turn);
    session["resumeCommand"] = json!(format!("cd {} && {}", util::shell_quote(&m.cwd), util::shell_line(program_for(&m.runtime), &resume_args(m))));
    let mode_ok = if m.runtime == CODEX { setups::CODEX_MODES.contains(&m.permission_mode.as_str()) } else { setups::CLAUDE_MODES.contains(&m.permission_mode.as_str()) };
    session["like"] = json!({
        "project": m.cwd,
        "runtime": program_for(&m.runtime),
        "model": m.models.last().cloned().unwrap_or_default(),
        "permissionMode": if mode_ok { m.permission_mode.as_str() } else { "" },
    });

    let agents = if m.runtime == CODEX {
        index
            .sessions
            .iter()
            .filter(|s| s.summary.parent_id.as_deref() == Some(id.as_str()))
            .map(|s| {
                json!({
                    "id": s.summary.id, "type": "Review", "description": format!("Approval review, {} checks", s.summary.replies.max(1)), "model": s.summary.models.last().cloned().unwrap_or_default(),
                    "finished": s.summary.ended_turn, "started": s.summary.started, "lastActive": s.summary.last_active, "bytes": s.size,
                    "file": util::tilde(&s.file), "startedBy": "This session",
                })
            })
            .collect()
    } else {
        detail::subagents(&parsed, detail::claude_subagent_files(&found.file))
    };
    let state = session["status"].as_str().unwrap_or("ended").to_string();
    let tone = match state.as_str() {
        "running" => "go",
        "waiting" if needs_answer(session["waitingFor"].as_str()) => "act",
        _ => "none",
    };
    let flow = detail::flow(&m.title, &format!("{} · {}", m.runtime, m.models.last().cloned().unwrap_or_default()), tone, &agents);

    let project = session["project"].as_str().unwrap_or("").to_string();
    let files = file_rows(&parsed, &project);
    let tools = tool_rows(&parsed);
    // Link each prompt to its line in the prompt history when the two can be matched by their opening words.
    let (history, _) = prompts::read_all(roots);
    let mut history: Vec<(String, String, bool)> = history.into_iter().filter(|h| h.session_id == id).map(|h| (h.id.clone(), clip(&h.display, 60), false)).collect();
    history.reverse();
    let prompts: Vec<Value> = parsed
        .prompts
        .iter()
        .enumerate()
        .map(|(i, p)| {
            let start = clip(&p.text, 60);
            let matched = history.iter_mut().find(|h| !h.2 && h.1 == start).map(|h| {
                h.2 = true;
                h.0.clone()
            });
            json!({ "n": i + 1, "time": p.time, "text": clip(&redact(&p.text), 200), "full": model::cap(&redact(&p.text), 4000), "words": prompts::words(&p.text), "historyId": matched, "reusable": p.text.chars().count() <= MAX_PROMPT })
        })
        .collect();
    let prs: Vec<Value> = parsed.prs.iter().map(|p| json!({ "url": p.url, "number": p.number, "repository": p.repository, "time": p.time })).collect();

    Ok(json!({
        "found": true,
        "session": session,
        "prompts": prompts,
        "tools": tools,
        "files": files,
        "subagents": agents,
        "flow": flow,
        "activity": detail::activity(&parsed.buckets),
        "pullRequests": prs,
        "timeline": detail::timeline(&parsed, offset, limit, &detail::Narrow { role: role.as_deref(), q: q.as_deref(), from: from.as_deref(), to: to.as_deref(), tool: tool.as_deref() }),
    }))
}

/// `sessions.agent {id, agent, offset?, limit?, role?, q?, from?, to?}`: one agent a Claude Code session
/// started, read from the agent's own transcript (`<session>/subagents/agent-<id>.jsonl`). A Codex helper
/// thread is a session of its own and is read with `sessions.get`.
fn agent(roots: &Roots, args: &Value) -> Result<Value> {
    let id: String = arg(args, "id")?;
    let agent_id: String = arg(args, "agent")?;
    let offset: usize = arg_opt(args, "offset").unwrap_or(0);
    let limit: usize = arg_opt(args, "limit").unwrap_or(100);
    let text = |k: &str| args.get(k).and_then(|v| v.as_str()).filter(|s| !s.is_empty());
    let index = index::load(roots);
    let Some(found) = index.find(&id) else {
        return Ok(json!({ "found": false, "reason": "There is no session with this id on this Mac. Its transcript may have been deleted." }));
    };
    let parent = index::parse_file(&found.file)?;
    let rows = detail::subagents(&parent, detail::claude_subagent_files(&found.file));
    let Some(meta) = rows.into_iter().find(|r| r["id"].as_str() == Some(agent_id.as_str())) else {
        return Ok(json!({ "found": false, "reason": "This session did not start an agent with that id, or the agent's log was removed." }));
    };
    let repos = repo_paths();
    let (project, project_name) = project_of(&parent.summary.cwd, &repos);
    let session = json!({
        "id": id,
        "title": redact(&parent.summary.title),
        "runtime": parent.summary.runtime,
        "cwd": parent.summary.cwd,
        "project": if project.is_empty() { Value::Null } else { Value::String(project.clone()) },
        "projectName": project_name,
        "projectKnown": repos.iter().any(|r| r == &project),
        "file": util::tilde(&found.file),
    });
    let Some(log) = meta["file"].as_str().map(util::expand) else {
        return Ok(json!({ "found": false, "reason": "This agent left no log on disk, so there is nothing to read.", "agent": meta, "session": session }));
    };
    let parsed = claude::parse_agent(&agent_id, &std::fs::read(&log)?);
    let m = &parsed.summary;
    Ok(json!({
        "found": true,
        "agent": meta,
        "session": session,
        "summary": {
            "turns": m.turns,
            "replies": m.replies,
            "models": m.models,
            "tokensIn": m.tokens_in,
            "tokensCached": m.tokens_cached,
            "tokensOut": m.tokens_out,
            "toolCalls": m.tool_calls,
            "filesTouched": m.files_touched,
            "durationSecs": m.duration_secs,
            "started": m.started,
            "lastActive": m.last_active,
            "endedTurn": m.ended_turn,
            "lastReply": redact(&parsed.last_reply),
            "lastReplyTime": parsed.last_reply_time,
            "firstPrompt": redact(&m.first_prompt),
        },
        "tools": tool_rows(&parsed),
        "files": file_rows(&parsed, &project),
        "activity": detail::activity(&parsed.buckets),
        "timeline": detail::timeline(&parsed, offset, limit, &detail::Narrow { role: text("role"), q: text("q"), from: text("from"), to: text("to"), tool: text("tool") }),
    }))
}

fn not_done(message: &str) -> Value {
    json!({ "done": true, "ok": false, "message": message, "stdout": null, "stderr": null })
}

/// `sessions.resume {id}`: opens a terminal in the session's folder and runs the runtime's resume command.
fn resume(roots: &Roots, args: &Value) -> Result<Value> {
    let id: String = arg(args, "id")?;
    if !index::SESSION_ID.is_match(&id) {
        bail!("that is not a session id");
    }
    let index = index::load(roots);
    let found = index.find(&id).ok_or_else(|| anyhow!("there is no session with the id {id} on this Mac"))?;
    let s = &found.summary;
    let cwd = PathBuf::from(&s.cwd);
    if s.cwd.is_empty() || !cwd.is_dir() {
        bail!("the folder this session ran in is gone: {}", if s.cwd.is_empty() { "unknown" } else { &s.cwd });
    }
    let program = program_for(&s.runtime);
    if !util::has_tool(program) {
        bail!("{} is not installed, so the session cannot be resumed", s.runtime);
    }
    let (live, procs) = live::all(roots, &codex_pairs(&index));
    if let Some(l) = live.get(&id) {
        // Still open: there is nothing to start, so bring its window forward instead.
        return bring_forward(args, s, l, &procs);
    }
    let command = util::shell_line(program, &resume_args(s));
    let preview = util::terminal_preview(&cwd, Some(&command));
    if let Some(v) = util::guard(args, &preview) {
        return Ok(v);
    }
    let label = format!("resume {}", clip(&s.title, 40));
    let out = util::open_in_terminal(&cwd, Some(&command), &label)?;
    Ok(util::done(&format!("Resumed “{}” in {}", clip(&s.title, 40), util::terminal_app()), Some(&out)))
}

/// `sessions.show {id}`: brings the window a live session runs in to the front. In Terminal and iTerm2
/// the tab on the session's tty is picked; other apps are only brought forward.
fn show(roots: &Roots, args: &Value) -> Result<Value> {
    let id: String = arg(args, "id")?;
    let index = index::load(roots);
    let found = index.find(&id).ok_or_else(|| anyhow!("there is no session with the id {id} on this Mac"))?;
    let (live, procs) = live::all(roots, &codex_pairs(&index));
    let Some(l) = live.get(&id) else {
        return Ok(not_done("This session is no longer open. Resume it instead."));
    };
    bring_forward(args, &found.summary, l, &procs)
}

/// The preview for bringing a live session forward, and what runs it. `tty` is the session's terminal
/// when one was found.
fn focus_plan(s: &Summary, l: &Live, procs: &[live::Proc], tty: Option<&str>) -> Option<(live::Focus, util::Preview)> {
    let app = live::owning_app(l.pid, procs)?;
    let focus = live::focus(&app, tty);
    // The AppleScript runs to many lines; the preview names it and shows the tty it gets.
    let shown: Vec<&str> = focus.args.iter().map(|a| if a.contains('\n') { "<AppleScript: pick the tab on the tty>" } else { a.as_str() }).collect();
    let preview = util::Preview {
        effect: format!("{} “{}” runs there as process {}.", focus.effect, clip(&s.title, 40), l.pid),
        command: util::shell_line(Path::new(&focus.program).file_name().and_then(|n| n.to_str()).unwrap_or(&focus.program), &shown),
        cwd: None,
        destructive: false,
    };
    Some((focus, preview))
}

fn bring_forward(args: &Value, s: &Summary, l: &Live, procs: &[live::Proc]) -> Result<Value> {
    let tty = live::find_tty(l.pid, procs);
    let Some((focus, preview)) = focus_plan(s, l, procs, tty.as_deref()) else {
        return Ok(not_done(&format!("MacBolt could not tell which window process {} runs in.", l.pid)));
    };
    if let Some(v) = util::guard(args, &preview) {
        return Ok(v);
    }
    let argv: Vec<&str> = focus.args.iter().map(|a| a.as_str()).collect();
    let out = util::run(&focus.program, &argv, None, 15)?;
    let name = Path::new(&focus.program).file_name().and_then(|n| n.to_str()).unwrap_or("");
    let message = if name == "osascript" && out.stdout.trim() == "picked" {
        "Picked the session's tab".to_string()
    } else if name == "osascript" && out.ok {
        "Brought the app to the front, but no tab is on that tty".to_string()
    } else {
        "Brought the app to the front".to_string()
    };
    Ok(util::done(&message, Some(&out)))
}

/// `sessions.open {id, what, value?, agent?}`: shows something that belongs to a session. `what` is
/// "transcript", "folder", "file" (a file the session touched, or one of its agents touched when `agent`
/// names it) or "agent" (a subagent's log), all shown in Finder, or "pr" (a pull request it linked, opened
/// in the browser). The value is only ever matched against the session's own data. Files are shown, never
/// opened: a file an agent wrote could be a script that runs when opened.
fn open(roots: &Roots, args: &Value) -> Result<Value> {
    let id: String = arg(args, "id")?;
    let what: String = arg(args, "what")?;
    let value: String = arg_opt(args, "value").unwrap_or_default();
    let agent_id: String = arg_opt(args, "agent").unwrap_or_default();
    let index = index::load(roots);
    let found = index.find(&id).ok_or_else(|| anyhow!("there is no session with the id {id} on this Mac"))?;
    // (what to open, reveal it in Finder instead of opening it, words for the person)
    let (target, reveal, words): (String, bool, String) = match what.as_str() {
        "transcript" => (found.file.to_string_lossy().to_string(), true, "the transcript in Finder".into()),
        "folder" => {
            if !Path::new(&found.summary.cwd).is_dir() {
                bail!("the folder this session ran in is gone");
            }
            (found.summary.cwd.clone(), false, format!("{} in Finder", util::tilde(Path::new(&found.summary.cwd))))
        }
        "file" => {
            let parsed = index::parse_file(&found.file)?;
            // An agent's edits are in its own log, not the session's transcript.
            let (parsed, who) = if agent_id.is_empty() {
                (parsed, "this session")
            } else {
                let rows = detail::subagents(&parsed, detail::claude_subagent_files(&found.file));
                let log = rows
                    .iter()
                    .find(|r| r["id"].as_str() == Some(agent_id.as_str()))
                    .and_then(|r| r["file"].as_str().map(util::expand))
                    .ok_or_else(|| anyhow!("this session did not start an agent with that id, or the agent's log is gone"))?;
                (claude::parse_agent(&agent_id, &std::fs::read(&log)?), "this agent")
            };
            if !parsed.files.contains_key(&value) {
                bail!("{who} did not touch that file");
            }
            if !Path::new(&value).exists() {
                bail!("{} no longer exists", util::tilde(Path::new(&value)));
            }
            (value.clone(), true, format!("{} in Finder", util::tilde(Path::new(&value))))
        }
        "agent" => {
            let files = detail::claude_subagent_files(&found.file);
            let log = files.iter().find(|(_, row)| row["id"].as_str() == Some(value.as_str())).and_then(|(_, row)| row["file"].as_str().map(|f| util::expand(f)));
            let log = log.ok_or_else(|| anyhow!("this subagent left no log on disk"))?;
            (log.to_string_lossy().to_string(), true, "the subagent's log in Finder".into())
        }
        "pr" => {
            let parsed = index::parse_file(&found.file)?;
            if !parsed.prs.iter().any(|p| p.url == value) {
                bail!("this session did not link that pull request");
            }
            (value.clone(), false, value.clone())
        }
        other => bail!("cannot open “{other}”"),
    };
    // The folder and the address come from a transcript, which an agent wrote.
    if !reveal {
        util::check_open(&target)?;
    }
    let open_args: Vec<&str> = if reveal { vec!["-R", target.as_str()] } else { vec![target.as_str()] };
    let preview = util::Preview { effect: format!("Opens {words}."), command: util::shell_line("open", &open_args), cwd: None, destructive: false };
    if let Some(v) = util::guard(args, &preview) {
        return Ok(v);
    }
    let out = util::run("/usr/bin/open", &open_args, None, 15)?;
    Ok(util::done(&format!("Opened {words}"), Some(&out)))
}

/// A folder from the page is used only when it is one of the operator's projects or a folder a
/// session already ran in.
fn known_folder(path: &Path, index: &Index) -> bool {
    if !path.is_dir() {
        return false;
    }
    if util::is_known_project(path) {
        return true;
    }
    let text = path.to_string_lossy();
    index.sessions.iter().any(|s| s.summary.cwd == text)
}

/// Starts a session from a setup in a folder, after the guard.
fn launch(roots: &Roots, args: &Value, setup: &Setup, folder: &Path, prompt: Option<&str>, shown_prompt: Option<&str>) -> Result<Value> {
    let index = index::load(roots);
    if !known_folder(folder, &index) {
        bail!("{} is not one of your projects or a folder a session ran in", util::tilde(folder));
    }
    let program = setups::program(&setup.runtime);
    if !util::has_tool(program) {
        bail!("{} is not installed", setups::runtime_label(&setup.runtime));
    }
    let command = setups::command_line(setup, prompt);
    // The preview is shown and logged, so a key typed into an old prompt is hidden there.
    let preview = util::terminal_preview(folder, Some(&setups::command_line(setup, shown_prompt.or(prompt))));
    if let Some(v) = util::guard(args, &preview) {
        return Ok(v);
    }
    let name = folder.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
    let out = util::open_in_terminal(folder, Some(&command), &format!("{} in {name}", setups::runtime_label(&setup.runtime)))?;
    if !setup.id.is_empty() {
        setups::mark_used(&roots.data, &setup.id);
        setups::record_launch(&roots.data, &setup.id, program, folder);
    }
    Ok(util::done(&format!("Started {} in {name}", setups::runtime_label(&setup.runtime)), Some(&out)))
}

/// The setup named in the arguments, or one made from `runtime`, `model`, `effort` and `permissionMode`.
fn setup_from(roots: &Roots, args: &Value) -> Result<Setup> {
    if let Some(id) = arg_opt::<String>(args, "setup").filter(|s| !s.is_empty()) {
        return setups::find(&roots.data, &id);
    }
    let text = |k: &str| arg_opt::<String>(args, k).unwrap_or_default();
    let runtime = match text("runtime").as_str() {
        "codex" | "Codex" => "codex",
        _ => "claude",
    };
    setups::validate(Setup { name: "New session".into(), runtime: runtime.into(), model: text("model"), effort: text("effort"), permission_mode: text("permissionMode"), ..Default::default() })
}

/// The first project of the context the launch guard attached, for a launch that names no folder.
fn context_project(args: &Value) -> Option<String> {
    args.pointer("/context/projects/0").and_then(|p| p.as_str()).filter(|p| !p.is_empty()).map(|p| p.to_string())
}

/// The longest prompt a launch passes on the command line.
const MAX_PROMPT: usize = 60_000;

/// Prompt `n` (from 1) of a session, as typed: the page shows a capped copy with keys hidden, so
/// "Use again" names the prompt and the text is read here.
fn session_prompt(roots: &Roots, id: &str, n: usize) -> Result<String> {
    let index = index::load(roots);
    let found = index.find(id).ok_or_else(|| anyhow!("there is no session with the id {id} on this Mac"))?;
    let parsed = index::parse_file(&found.file)?;
    let p = n.checked_sub(1).and_then(|i| parsed.prompts.get(i)).ok_or_else(|| anyhow!("this session has no prompt {n}"))?;
    Ok(p.text.clone())
}

/// `sessions.new {project, setup?, prompt? | fromSession + promptN, runtime?, model?, effort?, permissionMode?}`.
fn new_session(roots: &Roots, args: &Value) -> Result<Value> {
    let setup = setup_from(roots, args)?;
    let project = arg_opt::<String>(args, "project")
        .filter(|p| !p.is_empty())
        .or_else(|| Some(setup.project.clone()).filter(|p| !p.is_empty()))
        .or_else(|| context_project(args));
    let Some(project) = project else { bail!("pick the project to start the session in") };
    let from = arg_opt::<String>(args, "fromSession").filter(|s| !s.is_empty());
    let prompt = match &from {
        Some(id) => Some(session_prompt(roots, id, arg(args, "promptN")?)?),
        None => arg_opt::<String>(args, "prompt"),
    }
    .filter(|p| !p.trim().is_empty());
    if prompt.as_deref().map(|p| p.chars().count() > MAX_PROMPT).unwrap_or(false) {
        bail!("the prompt is longer than 60,000 characters");
    }
    // A prompt read from a transcript may hold a key: the preview, which is shown and logged, hides it.
    let shown = prompt.as_deref().filter(|_| from.is_some()).map(redact);
    launch(roots, args, &setup, &util::expand(&project), prompt.as_deref(), shown.as_deref())
}

// ---------- prompts ----------

fn prompt_rows(roots: &Roots) -> (Vec<(prompts::Prompt, Value)>, Vec<Value>) {
    let (all, sources) = prompts::read_all(roots);
    let index = index::load_saved(roots);
    let by_id: HashMap<&str, &Summary> = index.sessions.iter().map(|s| (s.summary.id.as_str(), &s.summary)).collect();
    let repos = repo_paths();
    let mut is_dir: HashMap<String, bool> = HashMap::new();
    let rows = all
        .into_iter()
        .map(|p| {
            let session = by_id.get(p.session_id.as_str());
            let folder = if p.project.is_empty() { session.map(|s| s.cwd.clone()).unwrap_or_default() } else { p.project.clone() };
            let (project, name) = project_of(&folder, &repos);
            let mut r = prompts::row(&p);
            r["project"] = if project.is_empty() { Value::Null } else { json!(project) };
            r["projectName"] = json!(name);
            r["projectKnown"] = json!(repos.iter().any(|x| x == r["project"].as_str().unwrap_or("")));
            r["folderExists"] = json!(*is_dir.entry(folder.clone()).or_insert_with(|| !folder.is_empty() && Path::new(&folder).is_dir()));
            r["folder"] = json!(folder);
            r["sessionTitle"] = json!(session.map(|s| redact(&s.title)));
            r["sessionKnown"] = json!(session.is_some());
            (p, r)
        })
        .collect();
    (rows, sources)
}

/// `prompts.list {q?, project?, days?}`: prompt history, newest first.
fn prompts_list(roots: &Roots, args: &Value) -> Result<Value> {
    let q = arg_opt::<String>(args, "q").unwrap_or_default().trim().to_lowercase();
    let only: Option<String> = arg_opt::<String>(args, "project").map(|p| util::expand(&p).to_string_lossy().to_string());
    let days: i64 = arg_opt::<i64>(args, "days").unwrap_or(0).clamp(0, MAX_DAYS);
    let (rows, sources) = prompt_rows(roots);
    if !sources.iter().any(|s| s["exists"] == true) {
        return Ok(json!({
            "available": false,
            "reason": "No prompt history was found on this Mac.",
            "fix": "Send a prompt in Claude Code or Codex. MacBolt reads ~/.claude/history.jsonl and ~/.codex/history.jsonl.",
            "prompts": [], "byDay": [], "sources": sources,
        }));
    }
    let total = rows.len();
    let cutoff = if days > 0 { Some((Utc::now() - chrono::Duration::days(days)).timestamp_millis()) } else { None };
    let mut by_day: BTreeMap<String, u32> = BTreeMap::new();
    let mut out = Vec::new();
    for (p, r) in rows {
        if cutoff.map(|c| p.ms < c).unwrap_or(false) {
            continue;
        }
        if let Some(only) = &only {
            let project = r["project"].as_str().unwrap_or("");
            if project != only && !project.starts_with(&format!("{only}/")) {
                continue;
            }
        }
        if !q.is_empty() {
            let hay = format!("{} {} {}", p.display, r["projectName"].as_str().unwrap_or(""), r["sessionTitle"].as_str().unwrap_or("")).to_lowercase();
            if !q.split_whitespace().all(|word| hay.contains(word)) {
                continue;
            }
        }
        if let Some(day) = local_day(r["time"].as_str()) {
            *by_day.entry(day).or_default() += 1;
        }
        out.push(r);
    }
    let by_day: Vec<Value> = by_day.into_iter().map(|(day, n)| json!({ "day": day, "prompts": n })).collect();
    Ok(json!({ "available": true, "prompts": out, "total": total, "byDay": by_day, "sources": sources }))
}

/// At most `each` rows either side of the one `is_it` picks (the first `2 * each + 1` when none does), and
/// how many were left out.
fn around<T>(rows: Vec<T>, is_it: impl Fn(&T) -> bool, each: usize) -> (Vec<T>, usize) {
    let total = rows.len();
    let at = rows.iter().position(is_it).unwrap_or(0);
    let start = at.saturating_sub(each);
    let end = (at + each + 1).max(start + 2 * each + 1).min(total);
    let start = end.saturating_sub(2 * each + 1).min(start);
    let kept: Vec<T> = rows.into_iter().skip(start).take(end - start).collect();
    let left = total - kept.len();
    (kept, left)
}

/// `prompts.get {id}`: one prompt in full, the session it was typed into, and the prompts around it.
fn prompts_get(roots: &Roots, args: &Value) -> Result<Value> {
    let id: String = arg(args, "id")?;
    let (rows, _) = prompt_rows(roots);
    let Some((p, r)) = rows.iter().find(|(p, _)| p.id == id) else {
        return Ok(json!({ "found": false, "reason": "This prompt is no longer in the history file." }));
    };
    let mut prompt = r.clone();
    prompt["fullText"] = json!(model::cap(&redact(&p.full()), 100_000));
    prompt["source"] = json!(util::tilde(&if p.runtime == CODEX { roots.codex.join("history.jsonl") } else { roots.claude.join("history.jsonl") }));
    let mut same: Vec<Value> = rows.iter().filter(|(o, _)| !p.session_id.is_empty() && o.session_id == p.session_id).map(|(_, r)| r.clone()).collect();
    same.reverse(); // oldest first: the order they were typed
    let (same, same_left_out) = around(same, |r| r["id"].as_str() == Some(id.as_str()), 100);
    let session = if r["sessionKnown"] == true {
        let index = index::load(roots);
        let (live, _) = live::all(roots, &codex_pairs(&index));
        let setup_of = traced(roots, &index);
        index.find(&p.session_id).map(|s| row(s, live.get(&p.session_id), &repo_paths(), setup_of.get(&p.session_id).map(String::as_str), Utc::now()))
    } else {
        None
    };
    Ok(json!({ "found": true, "prompt": prompt, "session": session, "sameSession": same, "sameSessionLeftOut": same_left_out }))
}

/// `prompts.reuse {id, project?, setup?}`: starts a new session with that prompt as its first message.
fn prompts_reuse(roots: &Roots, args: &Value) -> Result<Value> {
    let id: String = arg(args, "id")?;
    let (rows, _) = prompt_rows(roots);
    let (p, r) = rows.iter().find(|(p, _)| p.id == id).ok_or_else(|| anyhow!("this prompt is no longer in the history file"))?;
    let mut with_runtime = args.clone();
    if args.get("runtime").is_none() {
        with_runtime["runtime"] = json!(if p.runtime == CODEX { "codex" } else { "claude" });
    }
    let setup = setup_from(roots, &with_runtime)?;
    let in_context = arg_opt::<bool>(args, "inContext").unwrap_or(false);
    let folder = arg_opt::<String>(args, "project")
        .filter(|x| !x.is_empty())
        .or_else(|| if in_context { context_project(args) } else { None })
        .unwrap_or_else(|| r["folder"].as_str().unwrap_or("").to_string());
    if folder.is_empty() {
        bail!("pick the project to start the session in");
    }
    let full = p.full();
    if full.chars().count() > 60_000 {
        bail!("this prompt is longer than 60,000 characters and cannot be passed on the command line");
    }
    let shown = redact(&full);
    launch(roots, args, &setup, &util::expand(&folder), Some(&full), Some(&shown))
}

// ---------- setups ----------

/// `describe` checks only that the folder is there; a launch also needs it to be one of the operator's
/// projects or a folder a session ran in (`known_folder`), so say so before Start is offered.
fn folder_problem(described: &mut Value, folder: Option<&Path>, index: &Index) {
    let Some(folder) = folder else { return };
    if folder.is_dir() && !known_folder(folder, index) {
        let problem = format!("{} is not one of your projects or a folder a session ran in, so a session cannot start there. Add it as a project first, or pick a project.", util::tilde(folder));
        if let Some(list) = described["problems"].as_array_mut() {
            list.push(json!(problem));
        }
    }
}

/// The folder a setup starts in: the one asked for, else its own, else none (the context's project).
fn setup_folder(s: &Setup, project: Option<&Path>) -> Option<PathBuf> {
    project.map(Path::to_path_buf).or_else(|| Some(util::expand(&s.project)).filter(|_| !s.project.is_empty()))
}

fn setup_row(s: &Setup, repos: &[String], index: &Index) -> Value {
    let mut v = serde_json::to_value(s).unwrap_or_else(|_| json!({}));
    let mut described = setups::describe(s, None, None);
    folder_problem(&mut described, setup_folder(s, None).as_deref(), index);
    let folder = if s.project.is_empty() { String::new() } else { util::expand(&s.project).to_string_lossy().to_string() };
    let (project, name) = project_of(&folder, repos);
    v["runtimeLabel"] = json!(setups::runtime_label(&s.runtime));
    v["command"] = described["run"].clone();
    v["problems"] = described["problems"].clone();
    v["projectKnown"] = json!(repos.iter().any(|r| r == &project));
    v["projectPath"] = if project.is_empty() { Value::Null } else { json!(project) };
    v["projectName"] = json!(name);
    v
}

/// Model names to offer: the runtime's aliases, then the models sessions on this Mac actually used.
fn model_options(roots: &Roots) -> Value {
    let index = index::load_saved(roots);
    let mut used: HashMap<(&str, &str), u32> = HashMap::new();
    for s in index.sessions.iter().filter(|s| s.summary.parent_id.is_none()) {
        for m in &s.summary.models {
            *used.entry((s.summary.runtime.as_str(), m.as_str())).or_default() += 1;
        }
    }
    let ranked = |runtime: &str| {
        let mut list: Vec<(&str, u32)> = used.iter().filter(|((r, _), _)| *r == runtime).map(|((_, m), n)| (*m, *n)).collect();
        list.sort_by(|a, b| b.1.cmp(&a.1).then(a.0.cmp(b.0)));
        list.into_iter().map(|(m, _)| m.to_string()).take(12).collect::<Vec<_>>()
    };
    let mut claude: Vec<String> = setups::CLAUDE_ALIASES.iter().map(|s| s.to_string()).collect();
    claude.extend(ranked(CLAUDE));
    json!({ "claude": claude, "codex": ranked(CODEX) })
}

fn setup_options(roots: &Roots) -> Value {
    json!({
        "runtimes": [
            { "id": "claude", "label": CLAUDE, "installed": util::has_tool("claude") },
            { "id": "codex", "label": CODEX, "installed": util::has_tool("codex") },
        ],
        "models": model_options(roots),
        "efforts": setups::EFFORTS,
        "permissionModes": { "claude": setups::CLAUDE_MODES, "codex": setups::CODEX_MODES },
    })
}

/// `setups.list`: every saved setup, with the command each would run.
fn setups_list(roots: &Roots) -> Result<Value> {
    let all = setups::read_all(&roots.data)?;
    let repos = repo_paths();
    let index = index::load_saved(roots);
    let rows: Vec<Value> = all.iter().map(|s| setup_row(s, &repos, &index)).collect();
    Ok(json!({ "setups": rows, "file": util::tilde(&setups::store_file(&roots.data)), "options": setup_options(roots) }))
}

/// `setups.get {id}`.
fn setups_get(roots: &Roots, args: &Value) -> Result<Value> {
    let id: String = arg(args, "id")?;
    let file = util::tilde(&setups::store_file(&roots.data));
    let options = setup_options(roots);
    // A setups file that cannot be read is not the same as a setup that is not there: say which.
    if let Err(e) = setups::read_all(&roots.data) {
        return Ok(json!({ "found": false, "storeError": true, "reason": e.to_string(), "file": file, "options": options }));
    }
    match setups::find(&roots.data, &id) {
        Ok(s) => {
            // The same full read a launch makes, so Start is not held back by a folder a new session ran in.
            let index = index::load(roots);
            let mut preview = setups::describe(&s, None, None);
            folder_problem(&mut preview, setup_folder(&s, None).as_deref(), &index);
            // The line of each saved value, so the page can name `setups.json:12` as its source.
            let lines = std::fs::read_to_string(setups::store_file(&roots.data)).map(|t| setups::field_lines(&t, &s.id)).unwrap_or_default();
            Ok(json!({ "found": true, "setup": setup_row(&s, &repo_paths(), &index), "preview": preview, "file": file, "lines": lines, "options": options }))
        }
        Err(e) => Ok(json!({ "found": false, "reason": e.to_string(), "file": file, "options": options })),
    }
}

/// `setups.preview {id? | setup?, project?, prompt?}`: what would load and the exact command, without starting anything.
fn setups_preview(roots: &Roots, args: &Value) -> Result<Value> {
    let setup = match args.get("setup").filter(|v| v.is_object()) {
        Some(raw) => {
            let mut parsed: Setup = serde_json::from_value(raw.clone()).map_err(|e| anyhow!("the setup is not in the expected form: {e}"))?;
            // The command does not depend on the name, so show it before there is one. Saving still asks for it.
            if parsed.name.trim().is_empty() {
                parsed.name = "New setup".into();
            }
            match setups::validate(parsed) {
                Ok(s) => s,
                Err(e) => return Ok(json!({ "valid": false, "problems": [e.to_string()], "notes": [], "command": "", "run": "", "flags": [], "loads": [] })),
            }
        }
        None => setups::find(&roots.data, &arg::<String>(args, "id")?)?,
    };
    let project = arg_opt::<String>(args, "project").filter(|p| !p.is_empty()).map(|p| util::expand(&p));
    let prompt = arg_opt::<String>(args, "prompt").filter(|p| !p.trim().is_empty());
    let mut v = setups::describe(&setup, project.as_deref(), prompt.as_deref());
    folder_problem(&mut v, setup_folder(&setup, project.as_deref()).as_deref(), &index::load_saved(roots));
    v["valid"] = json!(true);
    Ok(v)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn roots() -> (tempfile::TempDir, Roots, String, String) {
        let dir = tempfile::tempdir().unwrap();
        let roots = index::test_roots(dir.path());
        let (cc, cx) = index::write_samples(&roots);
        std::fs::write(roots.claude.join("history.jsonl"), prompts::CLAUDE_HISTORY).unwrap();
        (dir, roots, cc, cx)
    }

    #[test]
    fn maps_a_folder_to_its_project() {
        let repos = vec!["/Users/me/projects/active/jobbing".to_string(), "/Users/me/projects".to_string()];
        assert_eq!(project_of("/Users/me/projects/active/jobbing/.claude/worktrees/x", &repos).1, "jobbing");
        assert_eq!(project_of("/Users/me/projects/active/jobbing-two", &repos).0, "/Users/me/projects");
        assert_eq!(project_of("/tmp/scratch", &repos), ("/tmp/scratch".to_string(), "scratch".to_string()));
    }

    #[test]
    fn status_follows_the_process() {
        let now = parse_time("2026-12-23T18:00:00Z").unwrap();
        let s = Summary { last_active: Some("2026-12-23T17:42:00Z".into()), ended_turn: true, ..Default::default() };
        let live = |state: &str| Live { pid: 1, state: state.into(), ..Default::default() };
        assert_eq!(status(&s, None, now), "ended");
        assert_eq!(status(&s, Some(&live("busy")), now), "running");
        assert_eq!(status(&s, Some(&live("idle")), now), "waiting");
        assert_eq!(status(&s, Some(&live("")), now), "waiting", "no state file, but the agent ended its turn");
        let mid = Summary { ended_turn: false, ..s.clone() };
        assert_eq!(status(&mid, Some(&live("")), now), "running");
        let old = Summary { last_active: Some("2026-12-20T17:42:00Z".into()), ..s.clone() };
        assert_eq!(status(&old, Some(&live("idle")), now), "running", "open but quiet for days is not waiting on an answer");
        // No state file and the turn did not end, but a tool call waits for approval: that is waiting too.
        let approval = Summary { ended_turn: false, last_turn: "permission".into(), ..s.clone() };
        assert_eq!(status(&approval, Some(&live("")), now), "waiting");
        assert_eq!(status(&approval, Some(&live("busy")), now), "running", "the runtime says it is working");
    }

    #[test]
    fn says_why_a_session_waits() {
        let s = |last_turn: &str| Summary { last_turn: last_turn.into(), ..Default::default() };
        assert_eq!(waiting_for(&s("question"), "waiting"), Some("question"));
        assert_eq!(waiting_for(&s("permission"), "waiting"), Some("permission"));
        assert_eq!(waiting_for(&s("turn-ended"), "waiting"), Some("turn-ended"));
        assert_eq!(waiting_for(&s(""), "waiting"), Some("turn-ended"), "an old index entry reads as the operator's turn");
        assert_eq!(waiting_for(&s("question"), "running"), None);
        assert_eq!(waiting_for(&s("question"), "ended"), None);
        assert!(needs_answer(Some("question")) && needs_answer(Some("permission")));
        assert!(!needs_answer(Some("turn-ended")) && !needs_answer(None));
    }

    #[test]
    fn rows_carry_the_reason_and_the_matching_action() {
        let now = parse_time("2026-12-23T18:00:00Z").unwrap();
        let repos = vec!["/Users/me/projects/jobbing".to_string()];
        let mut summary = claude::parse("11111111-2222-3333-4444-555555555555", claude::SAMPLE.as_bytes()).summary;
        let indexed = |summary: &Summary| Indexed { file: PathBuf::from("/x.jsonl"), size: 1, summary: summary.clone() };
        let idle = Live { pid: 7, state: "idle".into(), entrypoint: "cli".into(), ..Default::default() };
        let ended = row(&indexed(&summary), None, &repos, None, now);
        assert_eq!((ended["status"].as_str(), ended["waitingFor"].is_null(), ended["suggested"].as_str()), (Some("ended"), true, Some("Resume")));
        let turn = row(&indexed(&summary), Some(&idle), &repos, None, now);
        assert_eq!((turn["status"].as_str(), turn["waitingFor"].as_str(), turn["suggested"].as_str()), (Some("waiting"), Some("turn-ended"), Some("Resume")));
        summary.last_turn = "question".into();
        let asked = row(&indexed(&summary), Some(&idle), &repos, None, now);
        assert_eq!((asked["waitingFor"].as_str(), asked["suggested"].as_str()), (Some("question"), Some("Answer")));
        summary.last_turn = "permission".into();
        let approval = row(&indexed(&summary), Some(&idle), &repos, None, now);
        assert_eq!((approval["waitingFor"].as_str(), approval["suggested"].as_str()), (Some("permission"), Some("Answer")));
        let busy = Live { state: "busy".into(), ..idle.clone() };
        let working = row(&indexed(&summary), Some(&busy), &repos, None, now);
        assert_eq!((working["status"].as_str(), working["waitingFor"].is_null(), working["suggested"].as_str()), (Some("running"), true, Some("Show")));
    }

    #[test]
    fn show_previews_how_the_window_is_picked() {
        let procs = live::parse_ps(
            "    1     0 /sbin/launchd
  500     1 /System/Applications/Utilities/Terminal.app/Contents/MacOS/Terminal
  510   500 /usr/bin/login -fp me
  511   510 -zsh
  600   511 claude --resume 11111111-2222-3333-4444-555555555555
  700     1 /Applications/Ghostty.app/Contents/MacOS/ghostty
  710   700 -zsh
  720   710 codex
",
        );
        let s = Summary { title: "Saved-search filters".into(), ..Default::default() };
        let in_terminal = Live { pid: 600, state: "idle".into(), entrypoint: "cli".into(), ..Default::default() };
        let (focus, preview) = focus_plan(&s, &in_terminal, &procs, Some("/dev/ttys003")).unwrap();
        assert_eq!(focus.program, "/usr/bin/osascript");
        assert_eq!(preview.effect, "Brings Terminal to the front and picks the tab on /dev/ttys003. “Saved-search filters” runs there as process 600.");
        assert_eq!(preview.command, "osascript -e '<AppleScript: pick the tab on the tty>' /dev/ttys003");
        assert!(!preview.destructive);
        let in_ghostty = Live { pid: 720, state: String::new(), entrypoint: "codex".into(), ..Default::default() };
        let (focus, preview) = focus_plan(&s, &in_ghostty, &procs, Some("/dev/ttys005")).unwrap();
        assert_eq!(focus.program, "/usr/bin/open");
        assert_eq!(preview.command, "open -a /Applications/Ghostty.app");
        assert!(preview.effect.starts_with("Brings Ghostty to the front. Ghostty cannot pick a tab"), "{}", preview.effect);
        let (_, no_tty) = focus_plan(&s, &in_terminal, &procs, None).unwrap();
        assert_eq!(no_tty.command, "open -a /System/Applications/Utilities/Terminal.app");
        assert!(focus_plan(&s, &Live { pid: 1, ..Default::default() }, &procs, None).is_none(), "launchd is in no app");
    }

    #[test]
    fn copies_codex_imported_are_not_listed_twice() {
        let (_dir, roots, cc, cx) = roots();
        let index = index::load(&roots);
        assert!(codex_copies(&roots, &index).is_empty());
        let import = |thread: &str, source: &str| json!({ "records": [{ "imported_thread_id": thread, "source_path": format!("/x/{source}.jsonl") }] }).to_string();
        let file = roots.codex.join("external_agent_session_imports.json");
        std::fs::write(&file, import(&cx, &cc)).unwrap();
        assert!(codex_copies(&roots, &index).contains(&cx));
        std::fs::write(&file, import(&cx, "gone")).unwrap();
        assert!(codex_copies(&roots, &index).is_empty(), "the copy is all that is left, so it stays listed");
    }

    #[test]
    fn lists_sessions_from_both_runtimes() {
        let (_dir, roots, cc, cx) = roots();
        let v = list(&roots, &json!({ "days": 0 })).unwrap();
        assert_eq!(v["available"], true);
        let rows = v["sessions"].as_array().unwrap();
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0]["id"], cc.as_str());
        assert_eq!(rows[0]["title"], "Saved-search filters");
        assert_eq!(rows[0]["projectName"], "jobbing");
        assert_eq!(rows[0]["status"], "ended");
        assert_eq!(rows[0]["suggested"], "Resume");
        assert_eq!(rows[0]["canResume"], false, "the sample folder does not exist here");
        assert_eq!(rows[1]["id"], cx.as_str());
        assert_eq!(rows[1]["runtime"], "Codex");
        assert_eq!(v["byDay"].as_array().unwrap().len(), 2);
        // The samples are from 2026; a one-day window from now leaves them out but counts them.
        let recent = list(&roots, &json!({ "days": 1 })).unwrap();
        if recent["sessions"].as_array().unwrap().is_empty() {
            assert_eq!(recent["counts"]["older"], 2);
        }
        let other = list(&roots, &json!({ "days": 0, "project": "/Users/me/projects/casework" })).unwrap();
        assert_eq!(other["sessions"].as_array().unwrap().len(), 1);
    }

    #[test]
    fn the_agents_domain_gets_the_same_row_and_the_live_list() {
        let (_dir, roots, cc, _cx) = roots();
        // `session_summary` is the row `sessions.list` gives, field for field.
        let listed = list(&roots, &json!({ "days": 0 })).unwrap();
        let from_list = listed["sessions"].as_array().unwrap().iter().find(|r| r["id"] == cc.as_str()).unwrap().clone();
        let one = summary_of(&roots, &cc).unwrap();
        assert_eq!(one, from_list);
        assert_eq!(one["setup"], Value::Null, "no launch was recorded for the sample");
        assert!(summary_of(&roots, "not-a-session").is_none());
        // No status file and no process in the sample roots: nothing is live.
        let live = live_rows(&roots);
        assert!(live.is_empty(), "{live:?}");
        assert_eq!(serde_json::to_value(LiveRow { id: "x".into(), runtime: CLAUDE.into(), pid: 7, cwd: "/p".into(), state: "idle".into(), entrypoint: "cli".into(), started: None }).unwrap()["cwd"], "/p");
        // A crafted range cannot overflow the clock: it is clamped, not a panic.
        let far = list(&roots, &json!({ "days": 99_999_999_999i64 })).unwrap();
        assert_eq!(far["days"], MAX_DAYS);
        assert_eq!(far["sessions"].as_array().unwrap().len(), 2);
        assert!(prompts_list(&roots, &json!({ "days": -5 })).is_ok());
        // Each source says whether its folder is on this Mac, so the page can disable "Show folder" honestly.
        assert_eq!(listed["sources"][0]["exists"], true, "the sample's Claude Code folder");
        assert_eq!(listed["index"]["exists"], true);
    }

    #[test]
    fn says_so_when_no_runtime_has_sessions() {
        let dir = tempfile::tempdir().unwrap();
        let v = list(&index::test_roots(dir.path()), &json!({})).unwrap();
        assert_eq!(v["available"], false);
        assert!(v["sessions"].as_array().unwrap().is_empty());
        let p = prompts_list(&index::test_roots(dir.path()), &json!({})).unwrap();
        assert_eq!(p["available"], false);
    }

    #[test]
    fn gets_one_session_in_detail() {
        let (_dir, roots, cc, _) = roots();
        let v = get(&roots, &json!({ "id": cc, "limit": 3 })).unwrap();
        assert_eq!(v["found"], true);
        assert_eq!(v["session"]["turns"], 2);
        assert_eq!(v["session"]["resumeCommand"], format!("cd /Users/me/projects/jobbing && claude --resume {cc}"));
        assert_eq!(v["session"]["like"]["permissionMode"], "plan");
        assert_eq!(v["prompts"].as_array().unwrap().len(), 2);
        assert_eq!(v["tools"][0]["count"], 1);
        assert_eq!(v["files"][0]["path"], "src/filters.ts", "shown relative to the project");
        assert_eq!(v["subagents"].as_array().unwrap().len(), 1);
        assert_eq!(v["flow"]["nodes"].as_array().unwrap().len(), 2);
        assert_eq!(v["pullRequests"][0]["number"], 58);
        assert_eq!(v["timeline"]["entries"].as_array().unwrap().len(), 3);
        assert_eq!(v["timeline"]["entries"][0]["line"], 11, "each entry knows its transcript line");
        assert_eq!(v["session"]["setup"], Value::Null, "nothing recorded a launch for it");
        assert_eq!(get(&roots, &json!({ "id": "nope" })).unwrap()["found"], false);
        // The hour behind a bar of the activity chart narrows the timeline.
        let hour = get(&roots, &json!({ "id": cc, "from": "2026-12-23T16:00:00Z", "to": "2026-12-23T17:00:00Z" })).unwrap();
        assert_eq!(hour["timeline"]["total"], 3, "the prompt, the reply and the Edit in the 16:00 hour");
        assert_eq!(hour["timeline"]["all"], v["timeline"]["all"]);
    }

    #[test]
    fn reads_one_agent_from_its_own_log() {
        let (_dir, roots, cc, _) = roots();
        let sub = roots.claude.join(format!("projects/-Users-me-projects-jobbing/{cc}/subagents"));
        std::fs::create_dir_all(&sub).unwrap();
        std::fs::write(sub.join("agent-a1.meta.json"), r#"{"agentType":"Explore","description":"Find the query builder","toolUseId":"toolu_2","model":"claude-haiku","finished":true}"#).unwrap();
        // A subagent's lines are all sidechain lines; they are read here, not skipped.
        let log = claude::SAMPLE.replace("\"isSidechain\":false", "\"isSidechain\":true");
        std::fs::write(sub.join("agent-a1.jsonl"), &log).unwrap();
        let v = agent(&roots, &json!({ "id": cc, "agent": "a1", "limit": 5 })).unwrap();
        assert_eq!(v["found"], true);
        assert_eq!(v["agent"]["type"], "Explore");
        assert_eq!(v["agent"]["startedBy"], "This session");
        assert_eq!(v["session"]["title"], "Saved-search filters");
        assert_eq!(v["session"]["projectName"], "jobbing");
        assert!(v["session"]["file"].as_str().unwrap().ends_with(&format!("{cc}.jsonl")), "the parent transcript, for the record's sources");
        assert_eq!(v["summary"]["turns"], 2);
        assert_eq!(v["summary"]["toolCalls"], 4);
        assert_eq!(v["files"][0]["path"], "src/filters.ts");
        assert_eq!(v["tools"][0]["count"], 1);
        assert_eq!(v["timeline"]["entries"].as_array().unwrap().len(), 5);
        assert_eq!(agent(&roots, &json!({ "id": cc, "agent": "zz" })).unwrap()["found"], false);
        assert_eq!(agent(&roots, &json!({ "id": "nope", "agent": "a1" })).unwrap()["found"], false);
        // A file the agent touched is checked against the agent's own log, not the session's transcript.
        let touched = v["files"][0]["full"].as_str().unwrap().to_string();
        let shown = open(&roots, &json!({ "id": cc, "what": "file", "value": touched, "agent": "a1" }));
        match shown {
            Ok(p) => assert!(p["preview"]["command"].as_str().unwrap().starts_with("open -R "), "{p}"),
            Err(e) => assert!(e.to_string().contains("no longer exists"), "the sample file is not on this Mac: {e}"),
        }
        let wrong = open(&roots, &json!({ "id": cc, "what": "file", "value": "/etc/passwd", "agent": "a1" })).unwrap_err().to_string();
        assert!(wrong.contains("this agent did not touch that file"), "{wrong}");
        let none = open(&roots, &json!({ "id": cc, "what": "file", "value": "/x", "agent": "zz" })).unwrap_err().to_string();
        assert!(none.contains("did not start an agent"), "{none}");

        // An agent whose log names a file that is on this Mac: showing it is previewed with the exact command.
        let work = _dir.path().join("work");
        std::fs::create_dir_all(work.join("src")).unwrap();
        std::fs::write(work.join("src/filters.ts"), "export {}").unwrap();
        let work_text = work.to_string_lossy().to_string();
        std::fs::write(sub.join("agent-b2.meta.json"), r#"{"agentType":"general-purpose","description":"Edit the filters","toolUseId":"toolu_other","finished":true}"#).unwrap();
        std::fs::write(sub.join("agent-b2.jsonl"), log.replace("/Users/me/projects/jobbing", &work_text)).unwrap();
        let b2 = agent(&roots, &json!({ "id": cc, "agent": "b2" })).unwrap();
        assert_eq!(b2["agent"]["startedBy"], "Another agent", "no Agent call in the session names it");
        let real = work.join("src/filters.ts").to_string_lossy().to_string();
        assert!(b2["files"].as_array().unwrap().iter().any(|f| f["full"] == real.as_str() && f["exists"] == true), "{}", b2["files"]);
        let p = open(&roots, &json!({ "id": cc, "what": "file", "value": real, "agent": "b2" })).unwrap();
        assert_eq!(p["preview"]["command"], util::shell_line("open", &["-R", &real]));
        assert_eq!(p["preview"]["destructive"], false);
        assert!(p.get("done").is_none(), "not confirmed, so nothing was opened");
        // The session's own transcript never touched that file, so without `agent` it is refused.
        assert!(open(&roots, &json!({ "id": cc, "what": "file", "value": real })).unwrap_err().to_string().contains("this session did not touch"));
    }

    #[test]
    fn a_session_is_traced_to_the_setup_that_started_it() {
        // Listing writes the binding unless BOLT_DRY_RUN is set, which other tests do while holding this.
        let _lock = crate::util::test_lock();
        let (_dir, roots, cc, cx) = roots();
        std::fs::create_dir_all(&roots.data).unwrap();
        // Recorded a minute before the sample's first entry, in its folder: that is the setup.
        std::fs::write(
            setups::launches_file(&roots.data),
            "{\"setup\":\"careful-review\",\"runtime\":\"claude\",\"cwd\":\"/Users/me/projects/jobbing\",\"time\":\"2026-12-23T16:29:00Z\"}\n",
        )
        .unwrap();
        let v = list(&roots, &json!({ "days": 0 })).unwrap();
        let by_id = |id: &str| v["sessions"].as_array().unwrap().iter().find(|r| r["id"] == id).unwrap().clone();
        assert_eq!(by_id(&cc)["setup"], "careful-review");
        assert_eq!(by_id(&cx)["setup"], Value::Null, "another runtime and folder");
        // Listing bound the launch to the session it found, so no later session in that folder can claim it.
        let bound = setups::read_launches(&roots.data);
        let dry = std::env::var("BOLT_DRY_RUN").map(|v| v == "1").unwrap_or(false);
        assert_eq!(bound[0].session.as_deref(), if dry { None } else { Some(cc.as_str()) });
        let one = summary_of(&roots, &cc).unwrap();
        assert_eq!(one["id"], cc.as_str());
        assert_eq!(one["setup"], "careful-review");
        assert_eq!(one["title"], "Saved-search filters");
        assert_eq!(get(&roots, &json!({ "id": cc, "limit": 1 })).unwrap()["session"]["setup"], "careful-review", "the record agrees with the list");
        assert!(summary_of(&roots, "nope").is_none());
        // No agent process on this machine is one of the samples.
        assert!(live_rows(&roots).iter().all(|l| l.id != cc && l.id != cx));
    }

    #[test]
    fn resume_checks_the_id_before_anything_else() {
        let (_dir, roots, cc, _) = roots();
        assert!(resume(&roots, &json!({ "id": "x; rm -rf ~", "confirm": true })).is_err());
        assert!(resume(&roots, &json!({ "id": "99999999-0000-0000-0000-000000000000", "confirm": true })).is_err(), "not in the index");
        let gone = resume(&roots, &json!({ "id": cc, "confirm": true })).unwrap_err().to_string();
        assert!(gone.contains("is gone"), "the sample's folder does not exist: {gone}");
    }

    #[test]
    fn launches_preview_the_exact_command_and_start_nothing() {
        let dir = tempfile::tempdir().unwrap();
        let roots = index::test_roots(dir.path());
        let work = dir.path().join("work");
        std::fs::create_dir_all(&work).unwrap();
        let cc = "11111111-2222-3333-4444-555555555555";
        let folder = roots.claude.join("projects/-work");
        std::fs::create_dir_all(&folder).unwrap();
        std::fs::write(folder.join(format!("{cc}.jsonl")), claude::SAMPLE.replace("/Users/me/projects/jobbing", &work.to_string_lossy())).unwrap();
        let quoted = util::shell_quote(&work.to_string_lossy());

        // Without "confirm" a launch only answers with what it would run. (Where the runtime is not
        // installed it refuses instead, which is also nothing started.)
        match resume(&roots, &json!({ "id": cc })) {
            Ok(v) => {
                assert_eq!(v["preview"]["command"], format!("cd {quoted} && claude --resume {cc}"));
                assert_eq!(v["preview"]["destructive"], false);
                assert!(v.get("done").is_none());
            }
            Err(e) => assert!(e.to_string().contains("not installed"), "{e}"),
        }
        // A folder a session ran in is accepted for a new session; the prompt is one quoted word after "--".
        match new_session(&roots, &json!({ "project": work.to_string_lossy(), "model": "opus", "prompt": "it's time; rm -rf ~" })) {
            Ok(v) => assert_eq!(v["preview"]["command"], format!("cd {quoted} && claude --model opus -- 'it'\\''s time; rm -rf ~'")),
            Err(e) => assert!(e.to_string().contains("not installed"), "{e}"),
        }
        // With no folder named, the first project of the launch context is used.
        let context = json!({ "context": { "kind": "project", "id": work.to_string_lossy(), "name": "work", "projects": [work.to_string_lossy()] } });
        match new_session(&roots, &context) {
            Ok(v) => assert_eq!(v["preview"]["command"], format!("cd {quoted} && claude")),
            Err(e) => assert!(e.to_string().contains("not installed"), "{e}"),
        }
        assert!(!roots.data.join("run").exists(), "no launch script was written");
    }

    #[test]
    fn new_session_refuses_unknown_folders_and_bad_flags() {
        let (dir, roots, _, _) = roots();
        let stray = dir.path().join("stray");
        std::fs::create_dir_all(&stray).unwrap();
        let err = new_session(&roots, &json!({ "project": stray.to_string_lossy(), "confirm": true })).unwrap_err().to_string();
        assert!(err.contains("not one of your projects"), "{err}");
        assert!(new_session(&roots, &json!({ "project": stray.to_string_lossy(), "model": "x; reboot" })).is_err());
        assert!(new_session(&roots, &json!({})).is_err(), "no project");
    }

    #[test]
    fn use_again_reads_the_whole_prompt_from_the_transcript() {
        let dir = tempfile::tempdir().unwrap();
        let roots = index::test_roots(dir.path());
        let work = dir.path().join("work");
        std::fs::create_dir_all(&work).unwrap();
        let cc = "11111111-2222-3333-4444-555555555555";
        let folder = roots.claude.join("projects/-work");
        std::fs::create_dir_all(&folder).unwrap();
        let long = format!("{}the end", "word ".repeat(1200));
        let text = claude::SAMPLE.replace("/Users/me/projects/jobbing", &work.to_string_lossy()).replace("fix the saved search filters", &long);
        std::fs::write(folder.join(format!("{cc}.jsonl")), text).unwrap();
        // The page gets a capped copy to read, and a note that it can be used again.
        let v = get(&roots, &json!({ "id": cc })).unwrap();
        assert!(v["prompts"][0]["full"].as_str().unwrap().ends_with('…'));
        assert!(v["prompts"][0]["full"].as_str().unwrap().chars().count() <= 4001);
        assert_eq!(v["prompts"][0]["reusable"], true);
        // "Use again" names the prompt, and the core reads it whole.
        assert_eq!(session_prompt(&roots, cc, 1).unwrap(), long);
        assert!(session_prompt(&roots, cc, 99).is_err());
        assert!(session_prompt(&roots, cc, 0).is_err());
        match new_session(&roots, &json!({ "project": work.to_string_lossy(), "fromSession": cc, "promptN": 1 })) {
            Ok(v) => assert!(v["preview"]["command"].as_str().unwrap().ends_with("the end'"), "{}", v["preview"]["command"]),
            Err(e) => assert!(e.to_string().contains("not installed"), "{e}"),
        }
    }

    #[test]
    fn a_setup_in_a_folder_it_cannot_start_in_says_so() {
        let (dir, roots, _, _) = roots();
        let stray = dir.path().join("stray");
        std::fs::create_dir_all(&stray).unwrap();
        let v = setups_preview(&roots, &json!({ "setup": { "name": "x", "runtime": "claude", "project": stray.to_string_lossy() } })).unwrap();
        let problems = v["problems"].as_array().unwrap();
        assert!(problems.iter().any(|p| p.as_str().unwrap().contains("not one of your projects")), "{problems:?}");
        // No folder set: it starts in the context's project, which the launch checks then.
        let none = setups_preview(&roots, &json!({ "setup": { "name": "x", "runtime": "claude" } })).unwrap();
        assert!(!none["problems"].as_array().unwrap().iter().any(|p| p.as_str().unwrap().contains("not one of your projects")));
    }

    #[test]
    fn a_broken_setups_file_is_not_a_missing_setup() {
        let (_dir, roots, _, _) = roots();
        std::fs::create_dir_all(&roots.data).unwrap();
        std::fs::write(setups::store_file(&roots.data), "{\"setups\": [").unwrap();
        let v = setups_get(&roots, &json!({ "id": "review" })).unwrap();
        assert_eq!(v["found"], false);
        assert_eq!(v["storeError"], true);
        std::fs::remove_file(setups::store_file(&roots.data)).unwrap();
        let v = setups_get(&roots, &json!({ "id": "review" })).unwrap();
        assert_eq!(v["found"], false);
        assert!(v.get("storeError").is_none(), "no file yet is not an error");
    }

    #[test]
    fn same_session_prompts_are_a_window_around_the_one_shown() {
        let rows: Vec<usize> = (0..300).collect();
        let (kept, left) = around(rows.clone(), |r| *r == 250, 100);
        assert!(kept.contains(&250));
        assert_eq!((kept.len(), left), (201, 99));
        assert_eq!(*kept.last().unwrap(), 299);
        let (kept, left) = around(rows.clone(), |r| *r == 150, 100);
        assert_eq!((kept[0], *kept.last().unwrap(), left), (50, 250, 99));
        let (kept, left) = around(rows[..20].to_vec(), |r| *r == 3, 100);
        assert_eq!((kept.len(), left), (20, 0));
    }

    #[test]
    fn lists_and_searches_prompts() {
        let (_dir, roots, cc, _) = roots();
        let v = prompts_list(&roots, &json!({})).unwrap();
        let rows = v["prompts"].as_array().unwrap();
        assert_eq!(rows.len(), 3);
        let filters = rows.iter().find(|r| r["text"] == "fix the saved search filters").unwrap();
        assert_eq!(filters["sessionId"], cc.as_str());
        assert_eq!(filters["sessionKnown"], true);
        assert_eq!(filters["sessionTitle"], "Saved-search filters");
        assert_eq!(filters["projectName"], "jobbing");
        let clear = rows.iter().find(|r| r["text"] == "/clear").unwrap();
        assert_eq!(clear["sessionKnown"], false, "no link is offered to a session that is not on disk");
        let found = prompts_list(&roots, &json!({ "q": "LOG fix" })).unwrap();
        assert_eq!(found["prompts"].as_array().unwrap().len(), 1);
        assert_eq!(found["total"], 3);
        let site = prompts_list(&roots, &json!({ "project": "/Users/me/projects/site" })).unwrap();
        assert_eq!(site["prompts"].as_array().unwrap().len(), 1);

        let one = prompts_get(&roots, &json!({ "id": "c1798043500000" })).unwrap();
        assert_eq!(one["prompt"]["fullText"], "use this log line one\nline two and fix it");
        assert_eq!(one["session"]["id"], cc.as_str());
        assert_eq!(one["sameSession"].as_array().unwrap().len(), 2);
        assert_eq!(one["sameSession"][0]["text"], "fix the saved search filters", "oldest first");
        assert_eq!(prompts_get(&roots, &json!({ "id": "c1" })).unwrap()["found"], false);
        assert!(prompts_reuse(&roots, &json!({ "id": "c1", "confirm": true })).is_err());
    }

    #[test]
    fn setup_commands_use_the_data_folder() {
        let _lock = crate::util::test_lock();
        let (_dir, roots, _, _) = roots();
        assert!(setups_list(&roots).unwrap()["setups"].as_array().unwrap().is_empty());
        let setup = json!({ "name": "Site writing", "runtime": "claude", "model": "sonnet", "permissionMode": "plan" });
        let saved = setups::save(&roots.data, &json!({ "setup": setup, "confirm": true })).unwrap();
        if saved.get("dryRun").is_some() {
            return;
        }
        let v = setups_list(&roots).unwrap();
        assert_eq!(v["setups"][0]["command"], "claude --model sonnet --permission-mode plan");
        assert_eq!(v["setups"][0]["runtimeLabel"], "Claude Code");
        assert!(v["options"]["models"]["claude"].as_array().unwrap().iter().any(|m| m == "claude-opus-5-6"), "models seen in sessions are offered");
        let got = setups_get(&roots, &json!({ "id": "site-writing" })).unwrap();
        assert_eq!(got["found"], true);
        assert_eq!(got["preview"]["run"], "claude --model sonnet --permission-mode plan");
        // Each saved value's line in the setups file, so the page can name it as the source.
        let text = std::fs::read_to_string(setups::store_file(&roots.data)).unwrap();
        let model_line = got["lines"]["model"].as_u64().expect("a line for the model") as usize;
        assert_eq!(text.lines().nth(model_line - 1).unwrap().trim(), "\"model\": \"sonnet\",");
        assert!(got["preview"]["terminalFrom"].as_str().is_some_and(|t| !t.is_empty()));
        assert_eq!(setups_get(&roots, &json!({ "id": "missing" })).unwrap()["found"], false);
        // The live preview of an unsaved form reports a bad value as a problem, not an error.
        let bad = setups_preview(&roots, &json!({ "setup": { "name": "x", "runtime": "claude", "permissionMode": "never" } })).unwrap();
        assert_eq!(bad["valid"], false);
        let good = setups_preview(&roots, &json!({ "setup": { "name": "x", "runtime": "codex", "permissionMode": "never" }, "prompt": "hello there" })).unwrap();
        assert_eq!(good["run"], "codex --ask-for-approval never -- 'hello there'");
        // Display-only keys sent back by the page are not stored.
        let round = setups::save(&roots.data, &json!({ "setup": v["setups"][0], "confirm": true })).unwrap();
        assert_eq!(round["id"], "site-writing");
        let text = std::fs::read_to_string(setups::store_file(&roots.data)).unwrap();
        assert!(!text.contains("runtimeLabel") && !text.contains("\"command\""));
    }
}
