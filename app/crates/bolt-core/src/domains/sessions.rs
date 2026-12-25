//! sessions: every agent session on this Mac (Claude Code and Codex), the prompts typed into them,
//! and saved setups for starting new ones.
//!
//! Sources: `~/.claude/projects/<folder>/<id>.jsonl`, `~/.claude/history.jsonl`, `~/.claude/sessions/<pid>.json`,
//! `~/.codex/sessions/**/rollout-*.jsonl`, `~/.codex/history.jsonl`, and MacBolt's own `setups.json`.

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
use model::{clip, parse_time, redact, Summary, CLAUDE, CODEX};
use serde_json::{json, Value};
use setups::Setup;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::{Path, PathBuf};

pub fn dispatch(cmd: &str, args: &Value) -> Option<Result<Value>> {
    let roots = Roots::real();
    match cmd {
        "sessions.list" => Some(list(&roots, args)),
        "sessions.get" => Some(get(&roots, args)),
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

/// "running", "waiting" (the agent finished its turn and the operator has not answered) or "ended".
fn status(s: &Summary, live: Option<&Live>, now: chrono::DateTime<Utc>) -> &'static str {
    let Some(l) = live else { return "ended" };
    if l.state == "busy" {
        return "running";
    }
    let recent = s.last_active.as_deref().and_then(parse_time).map(|t| (now - t).num_hours() < 24).unwrap_or(false);
    let quiet = l.state == "idle" || (l.state.is_empty() && s.ended_turn);
    if quiet && recent {
        "waiting"
    } else {
        "running"
    }
}

fn codex_pairs(index: &Index) -> Vec<(String, String)> {
    index.sessions.iter().filter(|s| s.summary.runtime == CODEX && s.summary.parent_id.is_none()).map(|s| (s.summary.id.clone(), s.summary.cwd.clone())).collect()
}

fn row(s: &Indexed, live: Option<&Live>, repos: &[String], now: chrono::DateTime<Utc>) -> Value {
    let m = &s.summary;
    let (project, project_name) = project_of(&m.cwd, repos);
    let project_known = repos.iter().any(|r| r == &project);
    let state = status(m, live, now);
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
        "liveState": live.map(|l| l.state.clone()).filter(|x| !x.is_empty()),
        "pid": live.map(|l| l.pid),
        "openedIn": live.map(|l| l.entrypoint.clone()).filter(|x| !x.is_empty()),
        "suggested": match state { "running" => "Show", "waiting" => "Answer", _ => "Resume" },
        "canResume": installed && folder_ok,
        "resumeNote": note,
        "file": util::tilde(&s.file),
    })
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

// ---------- sessions ----------

/// `sessions.list {project?, days?}`: sessions active in the last `days` (default 30, 0 for all), newest first.
fn list(roots: &Roots, args: &Value) -> Result<Value> {
    let days: i64 = arg_opt(args, "days").unwrap_or(30);
    let only: Option<String> = arg_opt::<String>(args, "project").map(|p| util::expand(&p).to_string_lossy().to_string());
    if let Some(mut v) = unavailable(roots) {
        v["sessions"] = json!([]);
        v["byDay"] = json!([]);
        return Ok(v);
    }
    let index = index::load(roots);
    let (live, _) = live::all(roots, &codex_pairs(&index));
    let repos = repo_paths();
    let now = Utc::now();
    let cutoff = if days > 0 { Some(now - chrono::Duration::days(days)) } else { None };

    let mut rows = Vec::new();
    let mut older = 0usize;
    let mut helpers = 0usize;
    let copies = codex_copies(roots, &index);
    let mut imported = 0usize;
    let (mut running, mut waiting) = (0usize, 0usize);
    let mut by_day: BTreeMap<String, (u32, u32)> = BTreeMap::new();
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
        let r = row(s, is_live, &repos, now);
        if let Some(p) = &only {
            let project = r["project"].as_str().unwrap_or("");
            if project != p && !project.starts_with(&format!("{p}/")) {
                continue;
            }
        }
        match r["status"].as_str() {
            Some("running") => running += 1,
            Some("waiting") => waiting += 1,
            _ => {}
        }
        if let Some(day) = local_day(s.summary.started.as_deref()) {
            let slot = by_day.entry(day).or_default();
            if s.summary.runtime == CODEX {
                slot.1 += 1;
            } else {
                slot.0 += 1;
            }
        }
        rows.push(r);
    }
    // Live sessions first (waiting before running), then newest.
    let rank = |r: &Value| match r["status"].as_str() {
        Some("waiting") => 0,
        Some("running") => 1,
        _ => 2,
    };
    rows.sort_by(|a, b| rank(a).cmp(&rank(b)).then_with(|| b["lastActive"].as_str().cmp(&a["lastActive"].as_str())));
    let shown_from = cutoff.map(|c| c.with_timezone(&Local).date_naive().to_string());
    let by_day: Vec<Value> = by_day
        .into_iter()
        .filter(|(day, _)| shown_from.as_ref().map(|from| day >= from).unwrap_or(true))
        .map(|(day, (cc, cx))| json!({ "day": day, "claude": cc, "codex": cx }))
        .collect();
    Ok(json!({
        "available": true,
        "sessions": rows,
        "days": days,
        "counts": { "running": running, "waiting": waiting, "older": older, "helperThreads": helpers, "imported": imported, "all": index.sessions.len() - helpers - imported },
        "byDay": by_day,
        "sources": [
            { "runtime": CLAUDE, "folder": util::tilde(&roots.claude.join("projects")), "transcripts": index.claude_files, "installed": util::has_tool("claude") },
            { "runtime": CODEX, "folder": util::tilde(&roots.codex.join("sessions")), "transcripts": index.codex_files, "installed": util::has_tool("codex") },
        ],
        "index": { "file": util::tilde(&roots.cache_file()), "readNow": index.read_now, "tooLarge": index.too_large },
    }))
}

/// `sessions.get {id, offset?, limit?}`: everything about one session, read from its transcript.
fn get(roots: &Roots, args: &Value) -> Result<Value> {
    let id: String = arg(args, "id")?;
    let offset: usize = arg_opt(args, "offset").unwrap_or(0);
    let limit: usize = arg_opt(args, "limit").unwrap_or(100);
    let role: Option<String> = arg_opt::<String>(args, "role").filter(|r| !r.is_empty());
    let q: Option<String> = arg_opt(args, "q");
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
    let mut session = row(&fresh, live.get(&id), &repos, now);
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
        "waiting" => "act",
        _ => "none",
    };
    let flow = detail::flow(&m.title, &format!("{} · {}", m.runtime, m.models.last().cloned().unwrap_or_default()), tone, &agents);

    let project = session["project"].as_str().unwrap_or("").to_string();
    let files: Vec<Value> = parsed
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
        .collect();
    let mut tools: Vec<Value> = parsed.tools.iter().map(|(name, (count, last))| json!({ "name": name, "count": count, "last": last })).collect();
    tools.sort_by(|a, b| b["count"].as_u64().cmp(&a["count"].as_u64()));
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
            json!({ "n": i + 1, "time": p.time, "text": clip(&redact(&p.text), 200), "full": redact(&p.text), "words": prompts::words(&p.text), "historyId": matched })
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
        "timeline": detail::timeline(&parsed, offset, limit, role.as_deref(), q.as_deref()),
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
    let (live, _) = live::all(roots, &codex_pairs(&index));
    if let Some(l) = live.get(&id) {
        return Ok(not_done(&format!("This session is already open (process {}). Use Show to bring it forward.", l.pid)));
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

/// `sessions.show {id}`: brings the app a live session runs in to the front.
fn show(roots: &Roots, args: &Value) -> Result<Value> {
    let id: String = arg(args, "id")?;
    let index = index::load(roots);
    let found = index.find(&id).ok_or_else(|| anyhow!("there is no session with the id {id} on this Mac"))?;
    let (live, procs) = live::all(roots, &codex_pairs(&index));
    let Some(l) = live.get(&id) else {
        return Ok(not_done("This session is no longer open. Resume it instead."));
    };
    let Some(app) = live::owning_app(l.pid, &procs) else {
        return Ok(not_done(&format!("MacBolt could not tell which window process {} runs in.", l.pid)));
    };
    let name = Path::new(&app).file_stem().map(|n| n.to_string_lossy().to_string()).unwrap_or_else(|| app.clone());
    let preview = util::Preview {
        effect: format!("Brings {name} to the front. “{}” runs there as process {}.", clip(&found.summary.title, 40), l.pid),
        command: util::shell_line("open", &["-a", &app]),
        cwd: None,
        destructive: false,
    };
    if let Some(v) = util::guard(args, &preview) {
        return Ok(v);
    }
    let out = util::run("/usr/bin/open", &["-a", &app], None, 15)?;
    Ok(util::done(&format!("Brought {name} to the front"), Some(&out)))
}

/// `sessions.open {id, what, value?}`: shows something that belongs to a session. `what` is "transcript",
/// "folder", "file" (a file the session touched) or "agent" (a subagent's log), all shown in Finder, or "pr"
/// (a pull request it linked, opened in the browser). The value is only ever matched against the session's
/// own data. Files are shown, never opened: a file an agent wrote could be a script that runs when opened.
fn open(roots: &Roots, args: &Value) -> Result<Value> {
    let id: String = arg(args, "id")?;
    let what: String = arg(args, "what")?;
    let value: String = arg_opt(args, "value").unwrap_or_default();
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
            if !parsed.files.contains_key(&value) {
                bail!("this session did not touch that file");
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

/// `sessions.new {project, setup?, prompt?, runtime?, model?, effort?, permissionMode?}`.
fn new_session(roots: &Roots, args: &Value) -> Result<Value> {
    let setup = setup_from(roots, args)?;
    let project = arg_opt::<String>(args, "project")
        .filter(|p| !p.is_empty())
        .or_else(|| Some(setup.project.clone()).filter(|p| !p.is_empty()))
        .or_else(|| context_project(args));
    let Some(project) = project else { bail!("pick the project to start the session in") };
    let prompt = arg_opt::<String>(args, "prompt").filter(|p| !p.trim().is_empty());
    if prompt.as_deref().map(|p| p.chars().count() > 60_000).unwrap_or(false) {
        bail!("the prompt is longer than 60,000 characters");
    }
    launch(roots, args, &setup, &util::expand(&project), prompt.as_deref(), None)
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
    let days: i64 = arg_opt(args, "days").unwrap_or(0);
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
    same.truncate(200);
    let session = if r["sessionKnown"] == true {
        let index = index::load(roots);
        let (live, _) = live::all(roots, &codex_pairs(&index));
        index.find(&p.session_id).map(|s| row(s, live.get(&p.session_id), &repo_paths(), Utc::now()))
    } else {
        None
    };
    Ok(json!({ "found": true, "prompt": prompt, "session": session, "sameSession": same }))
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

fn setup_row(s: &Setup, repos: &[String]) -> Value {
    let mut v = serde_json::to_value(s).unwrap_or_else(|_| json!({}));
    let described = setups::describe(s, None, None);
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
    let rows: Vec<Value> = all.iter().map(|s| setup_row(s, &repos)).collect();
    Ok(json!({ "setups": rows, "file": util::tilde(&setups::store_file(&roots.data)), "options": setup_options(roots) }))
}

/// `setups.get {id}`.
fn setups_get(roots: &Roots, args: &Value) -> Result<Value> {
    let id: String = arg(args, "id")?;
    let file = util::tilde(&setups::store_file(&roots.data));
    let options = setup_options(roots);
    match setups::find(&roots.data, &id) {
        Ok(s) => Ok(json!({ "found": true, "setup": setup_row(&s, &repo_paths()), "preview": setups::describe(&s, None, None), "file": file, "options": options })),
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
        let live = |state: &str| Live { pid: 1, state: state.into(), entrypoint: String::new() };
        assert_eq!(status(&s, None, now), "ended");
        assert_eq!(status(&s, Some(&live("busy")), now), "running");
        assert_eq!(status(&s, Some(&live("idle")), now), "waiting");
        assert_eq!(status(&s, Some(&live("")), now), "waiting", "no state file, but the agent ended its turn");
        let mid = Summary { ended_turn: false, ..s.clone() };
        assert_eq!(status(&mid, Some(&live("")), now), "running");
        let old = Summary { last_active: Some("2026-12-20T17:42:00Z".into()), ..s };
        assert_eq!(status(&old, Some(&live("idle")), now), "running", "open but quiet for days is not waiting on an answer");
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
        assert_eq!(get(&roots, &json!({ "id": "nope" })).unwrap()["found"], false);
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
