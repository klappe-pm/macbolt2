//! Which sessions have an agent process alive right now.
//!
//! Claude Code writes `~/.claude/sessions/<pid>.json` for every open session (process id, session id,
//! busy or idle). That file is trusted only while `ps` still shows that process. Sessions started with
//! `--resume <id>` and Codex processes are matched from `ps` as well.

use super::index::{Roots, SESSION_ID};
use crate::util;
use serde_json::Value;
use std::collections::HashMap;
use std::path::Path;

#[derive(Debug, Clone, PartialEq)]
pub struct Proc {
    pub pid: u32,
    pub ppid: u32,
    pub command: String,
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct Live {
    pub pid: u32,
    /// "busy", "idle", or empty when the runtime does not say.
    pub state: String,
    pub entrypoint: String,
}

/// Parses `ps -axo pid=,ppid=,command=`.
pub fn parse_ps(text: &str) -> Vec<Proc> {
    text.lines()
        .filter_map(|l| {
            let l = l.trim_start();
            let (pid, rest) = l.split_once(char::is_whitespace)?;
            let rest = rest.trim_start();
            let (ppid, command) = rest.split_once(char::is_whitespace)?;
            Some(Proc { pid: pid.parse().ok()?, ppid: ppid.parse().ok()?, command: command.trim().to_string() })
        })
        .collect()
}

pub fn processes() -> Vec<Proc> {
    util::run("/bin/ps", &["-axo", "pid=,ppid=,command="], None, 5).map(|o| parse_ps(&o.stdout)).unwrap_or_default()
}

/// The program a command line starts, without its folder: "claude", "codex", "node".
fn program(command: &str) -> &str {
    // The path may hold spaces ("Application Support"); the program ends at the first " -" or the end.
    let head = command.split(" -").next().unwrap_or(command);
    let head = head.split(".app/Contents/MacOS/").last().unwrap_or(head);
    let name = head.rsplit('/').next().unwrap_or(head);
    name.split_whitespace().next().unwrap_or(name)
}

fn is_claude(command: &str) -> bool {
    program(command) == "claude"
}

fn is_codex_session(command: &str) -> bool {
    program(command) == "codex" && !command.contains("app-server") && !command.contains("exec-server")
}

/// The session id a command line names after `--resume`, `-r`, `--session-id` or `resume`.
pub fn resumed_id(command: &str) -> Option<String> {
    let words: Vec<&str> = command.split_whitespace().collect();
    for (i, w) in words.iter().enumerate() {
        let next = words.get(i + 1).copied().unwrap_or("");
        let value = match *w {
            "--resume" | "-r" | "--session-id" | "resume" => next,
            _ => w.strip_prefix("--resume=").or_else(|| w.strip_prefix("--session-id=")).unwrap_or(""),
        };
        if SESSION_ID.is_match(value) {
            return Some(value.to_string());
        }
    }
    None
}

/// Live Claude Code sessions from the runtime's own session files, checked against the process list.
pub fn claude_live(claude_dir: &Path, procs: &[Proc]) -> HashMap<String, Live> {
    let mut out = HashMap::new();
    if let Ok(files) = std::fs::read_dir(claude_dir.join("sessions")) {
        for f in files.flatten() {
            let path = f.path();
            // Only the small status files. The `.key` files beside them are never opened.
            if path.extension().map(|e| e != "json").unwrap_or(true) {
                continue;
            }
            let Ok(v) = util::read_json::<Value>(&path) else { continue };
            let (Some(pid), Some(id)) = (v.get("pid").and_then(|p| p.as_u64()), v.get("sessionId").and_then(|s| s.as_str())) else { continue };
            let alive = procs.iter().any(|p| p.pid as u64 == pid && is_claude(&p.command));
            if !alive {
                continue;
            }
            let text = |k: &str| v.get(k).and_then(|x| x.as_str()).unwrap_or("").to_string();
            out.insert(id.to_string(), Live { pid: pid as u32, state: text("status"), entrypoint: text("entrypoint") });
        }
    }
    for p in procs.iter().filter(|p| is_claude(&p.command)) {
        if let Some(id) = resumed_id(&p.command) {
            out.entry(id).or_insert(Live { pid: p.pid, state: String::new(), entrypoint: "cli".into() });
        }
    }
    out
}

/// Parses `lsof -a -d cwd -Fpn -p <pids>` into process id to folder.
pub fn parse_lsof_cwd(text: &str) -> HashMap<u32, String> {
    let mut out = HashMap::new();
    let mut pid = None;
    for line in text.lines() {
        if let Some(p) = line.strip_prefix('p') {
            pid = p.parse::<u32>().ok();
        } else if let (Some(n), Some(p)) = (line.strip_prefix('n'), pid) {
            out.insert(p, n.to_string());
        }
    }
    out
}

/// Live Codex sessions: by the id on the command line, else the newest session in the folder the
/// process runs in. `sessions` is (id, folder), newest first.
pub fn codex_live(procs: &[Proc], cwd_of: &HashMap<u32, String>, sessions: &[(String, String)]) -> HashMap<String, Live> {
    let mut out = HashMap::new();
    for p in procs.iter().filter(|p| is_codex_session(&p.command)) {
        let by_id = resumed_id(&p.command).filter(|id| sessions.iter().any(|s| &s.0 == id));
        let id = by_id.or_else(|| {
            let cwd = cwd_of.get(&p.pid)?;
            sessions.iter().find(|s| &s.1 == cwd && !out.contains_key(&s.0)).map(|s| s.0.clone())
        });
        if let Some(id) = id {
            out.insert(id, Live { pid: p.pid, state: String::new(), entrypoint: "codex".into() });
        }
    }
    out
}

/// Every live session by id. `codex_sessions` is (id, folder), newest first.
pub fn all(roots: &Roots, codex_sessions: &[(String, String)]) -> (HashMap<String, Live>, Vec<Proc>) {
    let procs = processes();
    let mut live = claude_live(&roots.claude, &procs);
    let codex_pids: Vec<String> = procs.iter().filter(|p| is_codex_session(&p.command)).map(|p| p.pid.to_string()).collect();
    if !codex_pids.is_empty() && !codex_sessions.is_empty() {
        let cwd_of = util::run("/usr/sbin/lsof", &["-a", "-d", "cwd", "-Fpn", "-p", &codex_pids.join(",")], None, 5)
            .map(|o| parse_lsof_cwd(&o.stdout))
            .unwrap_or_default();
        live.extend(codex_live(&procs, &cwd_of, codex_sessions));
    }
    (live, procs)
}

/// The Mac app a process runs inside: the nearest ancestor that lives in an `.app` under an
/// Applications folder (Ghostty, Terminal, Claude). Returns the app's path.
pub fn owning_app(pid: u32, procs: &[Proc]) -> Option<String> {
    let mut current = procs.iter().find(|p| p.pid == pid)?;
    for _ in 0..24 {
        current = procs.iter().find(|p| p.pid == current.ppid)?;
        if let Some(end) = current.command.find(".app/") {
            let app = &current.command[..end + 4];
            let in_apps = app.starts_with("/Applications/") || app.starts_with("/System/Applications/") || app.contains("/Applications/");
            // Take the outermost bundle: "/Applications/Claude.app", not a helper nested inside it.
            if in_apps {
                return Some(app.to_string());
            }
        }
        if current.ppid <= 1 {
            break;
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    const PS: &str = "    1     0 /sbin/launchd
  500     1 /Applications/Ghostty.app/Contents/MacOS/ghostty
  510   500 /usr/bin/login -flp me /bin/zsh
  511   510 -zsh
  600   511 claude --resume 11111111-2222-3333-4444-555555555555
 2883     1 /Applications/Claude.app/Contents/Helpers/disclaimer --pgroup -- /Users/me/Library/Application Support/Claude/claude-code/claude.app/Contents/MacOS/claude
 2884  2883 /Users/me/Library/Application Support/Claude/claude-code/claude.app/Contents/MacOS/claude --args-from-env
 3000     1 /Users/me/.codex/packages/app-server-daemon/bin/codex app-server --listen unix://
 3100   511 /Users/me/.local/bin/codex --model gpt-6-sol
 3200   511 node /Users/me/projects/claude-helper/server.js
";

    #[test]
    fn reads_the_process_list() {
        let procs = parse_ps(PS);
        assert_eq!(procs.len(), 10);
        assert_eq!(procs[4], Proc { pid: 600, ppid: 511, command: "claude --resume 11111111-2222-3333-4444-555555555555".into() });
        assert!(is_claude(&procs[6].command), "a path with spaces is still claude");
        assert!(!is_claude(&procs[5].command), "the desktop app's helper is not the session");
        assert!(!is_claude(&procs[9].command), "a project with claude in its name is not claude");
        assert!(!is_codex_session(&procs[7].command), "the background server is not a session");
        assert!(is_codex_session(&procs[8].command));
    }

    #[test]
    fn a_status_file_counts_only_while_its_process_is_alive() {
        let dir = tempfile::tempdir().unwrap();
        let sessions = dir.path().join("sessions");
        std::fs::create_dir_all(&sessions).unwrap();
        std::fs::write(sessions.join("2884.json"), r#"{"pid":2884,"sessionId":"aaaaaaaa-0000-0000-0000-000000000001","status":"idle","entrypoint":"claude-desktop"}"#).unwrap();
        std::fs::write(sessions.join("9999.json"), r#"{"pid":9999,"sessionId":"aaaaaaaa-0000-0000-0000-000000000002","status":"busy"}"#).unwrap();
        std::fs::write(sessions.join("2884.abc.key"), "never read").unwrap();
        let live = claude_live(dir.path(), &parse_ps(PS));
        assert_eq!(live.len(), 2);
        assert_eq!(live["aaaaaaaa-0000-0000-0000-000000000001"], Live { pid: 2884, state: "idle".into(), entrypoint: "claude-desktop".into() });
        assert_eq!(live["11111111-2222-3333-4444-555555555555"].pid, 600, "found from --resume on the command line");
        assert!(!live.contains_key("aaaaaaaa-0000-0000-0000-000000000002"), "its process is gone");
    }

    #[test]
    fn matches_codex_by_folder() {
        let procs = parse_ps(PS);
        let cwd = parse_lsof_cwd("p3100\nfcwd\nn/Users/me/projects/casework\n");
        let sessions = vec![("new".to_string(), "/Users/me/projects/casework".to_string()), ("old".to_string(), "/Users/me/projects/casework".to_string())];
        let live = codex_live(&procs, &cwd, &sessions);
        assert_eq!(live.len(), 1);
        assert_eq!(live["new"].pid, 3100);
    }

    #[test]
    fn finds_the_app_a_session_runs_in() {
        let procs = parse_ps(PS);
        assert_eq!(owning_app(600, &procs).as_deref(), Some("/Applications/Ghostty.app"));
        assert_eq!(owning_app(2884, &procs).as_deref(), Some("/Applications/Claude.app"));
        assert_eq!(owning_app(3000, &procs), None);
    }
}
