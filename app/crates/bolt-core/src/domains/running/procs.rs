//! running.*: local servers (programs of yours listening on a TCP port) and coding agents running now.
//! One `ps` snapshot plus two `lsof` calls per command; nothing is started per row.

use super::common::{self, basename, clip, ProjectIndex};
use crate::util::{self, Preview};
use anyhow::{anyhow, Result};
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::{BTreeSet, HashMap};

const PS: &str = "/bin/ps";
const LSOF: &str = "/usr/sbin/lsof";

/// Command names that are coding agents, and what to call them.
pub const AGENTS: [(&str, &str); 9] = [
    ("claude", "Claude Code"),
    ("codex", "Codex"),
    ("cursor-agent", "Cursor Agent"),
    ("aider", "Aider"),
    ("gemini", "Gemini CLI"),
    ("opencode", "OpenCode"),
    ("goose", "Goose"),
    ("amp", "Amp"),
    ("droid", "Droid"),
];

/// Programs that are part of the system or of apps, not something started while coding (from the Swift app).
const SYSTEM_LISTENERS: [&str; 24] = [
    "rapportd", "ControlCe", "ControlCenter", "sharingd", "AirPlayXPCHelper", "launchd", "mDNSResponder", "remoted",
    "identityservicesd", "WiFiAgent", "UserEventAgent", "netbiosd", "Spotify", "Dropbox", "Raycast", "figma_agent", "Adobe",
    "com.docker.backend", "Code Helper", "Cursor Helper", "Electron",
    // Browsers that tests and agents drive: their port is a remote control, not a page to open.
    "chrome-headless-shell", "Google Chrome for Testing", "chromedriver",
];

/// Programs that run a script: the script says more about what it is than the program does.
const INTERPRETERS: [&str; 12] = ["node", "bun", "deno", "python", "python3", "ruby", "php", "tsx", "ts-node", "java", "perl", "uv"];

#[derive(Debug, Clone, PartialEq)]
pub struct Ps {
    pub pid: u32,
    pub ppid: u32,
    pub uid: u32,
    pub cpu: f64,
    pub rss_kb: u64,
    pub up_secs: u64,
    pub tty: String,
    pub comm: String,
}

/// Parses `ps -axww -o pid=,ppid=,uid=,pcpu=,rss=,etime=,tty=,comm=`. The command comes last because it can hold spaces.
pub fn parse_ps(text: &str) -> Vec<Ps> {
    let mut out = Vec::new();
    for line in text.lines() {
        let mut rest = line;
        let mut fields: Vec<&str> = Vec::with_capacity(7);
        for _ in 0..7 {
            rest = rest.trim_start();
            let end = rest.find(char::is_whitespace).unwrap_or(rest.len());
            fields.push(&rest[..end]);
            rest = &rest[end..];
        }
        let comm = rest.trim();
        let (Ok(pid), Ok(ppid), Ok(uid)) = (fields[0].parse::<u32>(), fields[1].parse::<u32>(), fields[2].parse::<u32>()) else { continue };
        if comm.is_empty() {
            continue;
        }
        out.push(Ps {
            pid,
            ppid,
            uid,
            cpu: fields[3].replace(',', ".").parse().unwrap_or(0.0),
            rss_kb: fields[4].parse().unwrap_or(0),
            up_secs: parse_etime(fields[5]),
            tty: if fields[6] == "??" || fields[6] == "-" { String::new() } else { fields[6].to_string() },
            comm: comm.to_string(),
        });
    }
    out
}

/// `ps` prints elapsed time as `[[dd-]hh:]mm:ss`.
pub fn parse_etime(text: &str) -> u64 {
    let (days, clock) = match text.split_once('-') {
        Some((d, c)) => (d.parse::<u64>().unwrap_or(0), c),
        None => (0, text),
    };
    let mut secs = 0u64;
    for part in clock.split(':') {
        secs = secs * 60 + part.parse::<u64>().unwrap_or(0);
    }
    days * 86_400 + secs
}

/// Parses `ps -axww -o pid=,args=`: each process and its full command line.
pub fn parse_args(text: &str) -> HashMap<u32, String> {
    let mut map = HashMap::new();
    for line in text.lines() {
        let line = line.trim_start();
        let Some((pid, args)) = line.split_once(char::is_whitespace) else { continue };
        if let Ok(pid) = pid.parse::<u32>() {
            map.insert(pid, args.trim().to_string());
        }
    }
    map
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Port {
    pub port: u16,
    /// Every address it listens on, such as "127.0.0.1" or "*".
    pub addresses: Vec<String>,
    /// Listening on any address that is not loopback (all interfaces, a LAN, VPN or Tailscale
    /// address): other machines can reach it.
    pub exposed: bool,
    pub url: String,
}

fn is_loopback(a: &str) -> bool {
    let a = a.trim_start_matches('[').trim_end_matches(']');
    a == "localhost" || a == "::1" || a.starts_with("127.") || a.starts_with("::ffff:127.")
}

fn is_wildcard(a: &str) -> bool {
    a == "*" || a == "0.0.0.0" || a == "[::]" || a == "::"
}

fn is_exposed(addresses: &[String]) -> bool {
    addresses.iter().any(|a| !is_loopback(a))
}

/// localhost answers when it listens on loopback or everywhere; a bind to one address only answers there.
fn url_of(port: u16, addresses: &[String]) -> String {
    match addresses.iter().find(|a| !is_loopback(a) && !is_wildcard(a)) {
        Some(host) if !addresses.iter().any(|a| is_loopback(a) || is_wildcard(a)) => {
            let host = if host.contains(':') && !host.starts_with('[') { format!("[{host}]") } else { host.clone() };
            format!("http://{host}:{port}")
        }
        _ => format!("http://localhost:{port}"),
    }
}

/// Parses `lsof -nP -iTCP -sTCP:LISTEN -F pcn`: "p" starts a process, "c" names it, "n" gives "host:port".
/// Returns each process's ports, lowest first.
pub fn parse_listeners(text: &str) -> HashMap<u32, Vec<Port>> {
    let mut map: HashMap<u32, Vec<Port>> = HashMap::new();
    let mut pid = 0u32;
    for line in text.lines() {
        let Some(kind) = line.chars().next() else { continue };
        let value = &line[kind.len_utf8()..];
        match kind {
            'p' => pid = value.parse().unwrap_or(0),
            'n' if pid != 0 => {
                let Some((host, port)) = value.rsplit_once(':') else { continue };
                let Ok(port) = port.parse::<u16>() else { continue };
                let ports = map.entry(pid).or_default();
                match ports.iter_mut().find(|p| p.port == port) {
                    Some(p) => {
                        if !p.addresses.iter().any(|a| a == host) {
                            p.addresses.push(host.to_string());
                        }
                    }
                    None => ports.push(Port { port, addresses: vec![host.to_string()], exposed: false, url: format!("http://localhost:{port}") }),
                }
            }
            _ => {}
        }
    }
    for ports in map.values_mut() {
        ports.sort_by_key(|p| p.port);
        for p in ports.iter_mut() {
            p.exposed = is_exposed(&p.addresses);
            p.url = url_of(p.port, &p.addresses);
        }
    }
    map
}

/// Parses `lsof -a -d cwd -F pn`: each process and its working folder.
pub fn parse_cwds(text: &str) -> HashMap<u32, String> {
    let mut map = HashMap::new();
    let mut pid = 0u32;
    for line in text.lines() {
        let Some(kind) = line.chars().next() else { continue };
        let value = &line[kind.len_utf8()..];
        if kind == 'p' {
            pid = value.parse().unwrap_or(0);
        } else if kind == 'n' && pid != 0 {
            map.insert(pid, value.to_string());
        }
    }
    map
}

fn words(args: &str) -> Vec<&str> {
    args.split_whitespace().collect()
}

/// The agent a process is, if it is one: by its program name, or by the script an interpreter runs.
pub fn agent_of(comm: &str, args: &str) -> Option<(&'static str, &'static str)> {
    let find = |name: &str| {
        let name = name.trim_start_matches('-');
        let name = name.strip_suffix(".js").or_else(|| name.strip_suffix(".mjs")).unwrap_or(name);
        AGENTS.iter().find(|(k, _)| *k == name).copied()
    };
    if let Some(found) = find(basename(comm)) {
        return Some(found);
    }
    let argv = words(args);
    let first = argv.first().map(|a| basename(a)).unwrap_or("");
    if let Some(found) = find(first) {
        // `claude` started by name while `comm` shows a version folder.
        return Some(found);
    }
    if INTERPRETERS.contains(&first) {
        if let Some(script) = argv.iter().skip(1).find(|a| !a.starts_with('-')) {
            return find(basename(script));
        }
    }
    None
}

/// A short name for a process: `node vite.js` says more than `node`.
pub fn display_name(comm: &str, args: &str) -> String {
    let base = basename(comm).trim_start_matches('-');
    let argv = words(args);
    let first = argv.first().map(|a| basename(a).trim_start_matches('-')).unwrap_or("");
    if INTERPRETERS.contains(&first) {
        if let Some(script) = argv.iter().skip(1).find(|a| !a.starts_with('-')) {
            return clip(&format!("{first} {}", basename(script)), 60);
        }
    }
    if !first.is_empty() && first != base && !args.starts_with('/') && !args.starts_with('-') {
        // A program that renamed itself, such as "next-server (v16)".
        return clip(first.trim_end_matches(':'), 60);
    }
    clip(base, 60)
}

/// Programs that listen on a port but do not serve web pages, so there is no address worth opening.
const NOT_WEB: [&str; 9] = ["postgres", "mysqld", "mariadbd", "redis-server", "mongod", "memcached", "valkey-server", "clickhouse-server", "sshd"];

/// `name` is the short name of the row: "node start-db.mjs" is a database, whatever runs it.
fn serves_pages(comm: &str, name: &str) -> bool {
    let database = name.split(|c: char| !c.is_ascii_alphanumeric()).any(|w| matches!(w, "db" | "database" | "pglite" | "postgres" | "redis"));
    !NOT_WEB.contains(&basename(comm)) && !database
}

fn is_system_listener(comm: &str) -> bool {
    let base = basename(comm);
    SYSTEM_LISTENERS.iter().any(|s| base.starts_with(s))
        || ["/System/", "/usr/libexec/", "/usr/sbin/", "/Applications/", "/Library/"].iter().any(|p| comm.starts_with(p))
        || comm.contains(".app/Contents/Frameworks/")
}

/// One row of the Running screen.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Proc {
    /// The pid as text. Stable while the process lives.
    pub id: String,
    pub pid: u32,
    pub ppid: u32,
    /// "server", "agent" or "process" (anything else, seen only on a detail screen).
    pub kind: String,
    pub name: String,
    pub command: String,
    pub command_line: String,
    pub cwd: Option<String>,
    pub cwd_display: Option<String>,
    pub project: Option<String>,
    pub project_name: Option<String>,
    pub port: Option<u16>,
    pub ports: Vec<Port>,
    pub url: Option<String>,
    pub exposed: bool,
    /// "This Mac only" or "Your network".
    pub reach: Option<String>,
    pub started: String,
    pub up_seconds: u64,
    pub cpu: f64,
    pub memory_bytes: u64,
    pub tty: Option<String>,
    /// The agent whose process started this one, if any (a dev server an agent launched, a sub-agent).
    pub parent_agent_pid: Option<u32>,
    pub parent_agent_name: Option<String>,
    /// The session an agent has open: its id on the Sessions screen, its title, and "busy" or "idle".
    pub session: Option<AgentSession>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentSession {
    pub id: String,
    pub name: Option<String>,
    pub status: Option<String>,
}

/// Reads one of Claude Code's own status files (`~/.claude/sessions/<pid>.json`).
fn parse_session(v: &Value) -> Option<(u32, AgentSession)> {
    let text = |k: &str| v.get(k).and_then(|x| x.as_str()).map(str::trim).filter(|s| !s.is_empty()).map(str::to_string);
    let pid = u32::try_from(v.get("pid")?.as_u64()?).ok()?;
    Some((pid, AgentSession { id: text("sessionId")?, name: text("name").map(|n| clip(&n, 120)), status: text("status") }))
}

fn agent_sessions(claude_dir: &std::path::Path) -> HashMap<u32, AgentSession> {
    let Ok(files) = std::fs::read_dir(claude_dir.join("sessions")) else { return HashMap::new() };
    files
        .flatten()
        .map(|f| f.path())
        // Only the small status files. The `.key` files beside them are never opened.
        .filter(|p| p.extension().map(|e| e == "json").unwrap_or(false))
        .filter_map(|p| util::read_json::<Value>(&p).ok())
        .filter_map(|v| parse_session(&v))
        .collect()
}

pub struct Snapshot {
    pub ps: HashMap<u32, Ps>,
    pub args: HashMap<u32, String>,
    pub listeners: HashMap<u32, Vec<Port>>,
    pub cwds: HashMap<u32, String>,
    pub sessions: HashMap<u32, AgentSession>,
    pub uid: u32,
    pub home: String,
    /// False when the working-folder read failed: servers are then kept without a folder instead of dropped.
    pub cwd_read: bool,
    /// Reads that did not finish, in plain words. The page shows them beside the lists; an empty list is
    /// not called empty while one of its sources is missing.
    pub problems: Vec<String>,
}

/// Where each fact in a `running.*` answer comes from. The page shows these as the source of each field.
pub fn sources() -> Value {
    json!({
        "ports": "lsof -nP -iTCP -sTCP:LISTEN",
        "processes": "ps -axww",
        "folders": "lsof -a -d cwd",
        "sessions": "~/.claude/sessions/<pid>.json",
        "projects": "the working folder, matched to your project folders",
        "env": "ps -E (names only, values are never read into MacBolt)",
        "files": "lsof -nP -p <pid>",
    })
}

impl Snapshot {
    /// Reads this Mac: all processes, their command lines, who listens on what, and working folders
    /// for the processes that matter (plus `extra`).
    pub fn read(extra: &[u32]) -> Result<Self> {
        let (ps_out, (args_out, lsof_out)) = rayon::join(
            || util::run(PS, &["-axww", "-o", "pid=,ppid=,uid=,pcpu=,rss=,etime=,tty=,comm="], None, 8),
            || {
                rayon::join(
                    || util::run(PS, &["-axww", "-o", "pid=,args="], None, 8),
                    || util::run(LSOF, &["+c", "0", "-nP", "-iTCP", "-sTCP:LISTEN", "-F", "pcn"], None, 8),
                )
            },
        );
        let ps: HashMap<u32, Ps> = parse_ps(&ps_out?.stdout).into_iter().map(|p| (p.pid, p)).collect();
        let args = parse_args(&args_out?.stdout);
        let mut problems = Vec::new();
        // lsof exits 1 when nothing listens; that is an empty list, not a failure. Not finishing is.
        let listeners = match lsof_out {
            Ok(o) => parse_listeners(&o.stdout),
            Err(e) => {
                problems.push(format!("Listening ports could not be read ({e}), so no server is shown. Try again in a moment."));
                HashMap::new()
            }
        };
        let uid = common::my_uid();
        let mut snap = Snapshot {
            ps,
            args,
            listeners,
            cwds: HashMap::new(),
            sessions: agent_sessions(&util::home().join(".claude")),
            uid,
            home: util::home().to_string_lossy().to_string(),
            cwd_read: true,
            problems,
        };
        let mut wanted: BTreeSet<u32> = snap.listeners.keys().copied().filter(|pid| snap.mine(*pid)).collect();
        wanted.extend(snap.ps.values().filter(|p| p.uid == uid && snap.agent(p.pid).is_some()).map(|p| p.pid));
        wanted.extend(extra.iter().copied().filter(|pid| snap.mine(*pid)));
        if !wanted.is_empty() {
            let list = wanted.iter().map(|p| p.to_string()).collect::<Vec<_>>().join(",");
            // lsof exits 1 when one of the pids has ended since `ps` ran; what it printed for the rest still counts.
            match util::run(LSOF, &["-a", "-d", "cwd", "-p", &list, "-F", "pn"], None, 8) {
                Ok(out) => snap.cwds = parse_cwds(&out.stdout),
                Err(e) => {
                    snap.cwd_read = false;
                    snap.problems.push(format!("Working folders could not be read ({e}), so every listening program of yours is shown as a server, without its folder or project."));
                }
            }
        }
        Ok(snap)
    }

    fn mine(&self, pid: u32) -> bool {
        self.ps.get(&pid).map(|p| p.uid == self.uid).unwrap_or(false)
    }

    fn args_of(&self, pid: u32) -> &str {
        self.args.get(&pid).map(|s| s.as_str()).unwrap_or("")
    }

    fn agent(&self, pid: u32) -> Option<(&'static str, &'static str)> {
        let p = self.ps.get(&pid)?;
        agent_of(&p.comm, self.args_of(pid))
    }

    /// "server", "agent" or "process", by the same rules the list uses.
    pub fn kind_of(&self, pid: u32) -> &'static str {
        let Some(p) = self.ps.get(&pid) else { return "process" };
        if p.uid != self.uid {
            return "process";
        }
        if self.agent(pid).is_some() {
            return "agent";
        }
        if self.listeners.contains_key(&pid) && !is_system_listener(&p.comm) {
            // A program started from the home folder or the root is usually an app, not a project's server.
            match self.cwds.get(&pid).map(|s| s.as_str()) {
                Some(cwd) if cwd != "/" && cwd != self.home => return "server",
                // The folders could not be read at all: better a server without a folder than no server.
                None if !self.cwd_read => return "server",
                _ => {}
            }
        }
        "process"
    }

    fn parent_agent(&self, pid: u32) -> Option<u32> {
        let mut current = self.ps.get(&pid)?.ppid;
        for _ in 0..30 {
            if current <= 1 {
                return None;
            }
            if self.agent(current).is_some() {
                return Some(current);
            }
            current = self.ps.get(&current)?.ppid;
        }
        None
    }

    pub fn row(&self, pid: u32, projects: &ProjectIndex) -> Option<Proc> {
        let p = self.ps.get(&pid)?;
        let args = self.args_of(pid);
        let kind = self.kind_of(pid);
        let agent = self.agent(pid);
        let ports = if p.uid == self.uid { self.listeners.get(&pid).cloned().unwrap_or_default() } else { Vec::new() };
        let cwd = self.cwds.get(&pid).cloned();
        // The folder it runs in says whose it is; failing that, where its program or script lives.
        let project = cwd
            .as_deref()
            .and_then(|c| projects.of(c))
            .or_else(|| projects.of(&p.comm))
            .or_else(|| words(args).iter().skip(1).filter(|a| a.starts_with('/')).take(3).find_map(|a| projects.of(a)));
        let exposed = ports.iter().any(|p| p.exposed);
        let parent_agent = if p.uid == self.uid { self.parent_agent(pid) } else { None };
        Some(Proc {
            id: pid.to_string(),
            pid,
            ppid: p.ppid,
            kind: kind.to_string(),
            name: match agent {
                Some((_, label)) => label.to_string(),
                None => display_name(&p.comm, args),
            },
            command: basename(&p.comm).trim_start_matches('-').to_string(),
            command_line: clip(&common::redact(if args.is_empty() { &p.comm } else { args }), 4000),
            cwd_display: cwd.as_deref().map(|c| util::tilde(std::path::Path::new(c))),
            cwd,
            project_name: project.as_ref().map(|(_, n)| n.clone()),
            project: project.map(|(p, _)| p),
            port: ports.first().map(|p| p.port),
            url: if kind == "server" && serves_pages(&p.comm, &display_name(&p.comm, args)) { ports.first().map(|p| p.url.clone()) } else { None },
            reach: if ports.is_empty() { None } else { Some(if exposed { "Your network" } else { "This Mac only" }.to_string()) },
            exposed,
            ports,
            started: common::started_iso(p.up_secs),
            up_seconds: p.up_secs,
            cpu: p.cpu,
            memory_bytes: p.rss_kb * 1024,
            tty: if p.tty.is_empty() { None } else { Some(p.tty.clone()) },
            parent_agent_pid: parent_agent,
            parent_agent_name: parent_agent.and_then(|a| self.agent(a)).map(|(_, label)| label.to_string()),
            // A status file can outlive its process, so it only counts for a process that is Claude Code.
            session: agent.filter(|(name, _)| *name == "claude").and_then(|_| self.sessions.get(&pid).cloned()),
        })
    }

    /// Every server and agent, servers by port and agents by project then age.
    pub fn rows(&self, projects: &ProjectIndex) -> (Vec<Proc>, Vec<Proc>) {
        let mut servers = Vec::new();
        let mut agents = Vec::new();
        for pid in self.ps.keys().copied() {
            match self.kind_of(pid) {
                "server" => servers.extend(self.row(pid, projects)),
                "agent" => agents.extend(self.row(pid, projects)),
                _ => {}
            }
        }
        servers.sort_by_key(|p| (p.port.unwrap_or(0), p.pid));
        agents.sort_by(|a, b| {
            (a.project_name.is_none(), a.project_name.clone().unwrap_or_default().to_lowercase(), a.up_seconds, a.pid).cmp(&(
                b.project_name.is_none(),
                b.project_name.clone().unwrap_or_default().to_lowercase(),
                b.up_seconds,
                b.pid,
            ))
        });
        (servers, agents)
    }
}

pub fn list(_args: &Value) -> Result<Value> {
    let (snap, projects) = rayon::join(|| Snapshot::read(&[]), ProjectIndex::load);
    let snap = snap?;
    let (servers, agents) = snap.rows(&projects);
    let exposed = servers.iter().filter(|s| s.exposed).count();
    Ok(json!({
        "servers": servers,
        "agents": agents,
        "counts": { "servers": servers.len(), "agents": agents.len(), "exposed": exposed },
        "readAt": common::started_iso(0),
        "sources": sources(),
        "problems": snap.problems,
    }))
}

/// The coding agents running now, as `running.list` lists them. For the agents domain, which joins them
/// with hook events. Empty when `ps` could not be read: that domain says so from its own sources.
pub fn agent_rows() -> Vec<Proc> {
    let (snap, projects) = rayon::join(|| Snapshot::read(&[]), ProjectIndex::load);
    match snap {
        Ok(snap) => snap.rows(&projects).1,
        Err(_) => Vec::new(),
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Relative {
    id: String,
    pid: u32,
    ppid: u32,
    name: String,
    command_line: String,
    kind: String,
    /// False for processes of the system or another user (launchd, loginwindow).
    own: bool,
    depth: u32,
    cpu: f64,
    memory_bytes: u64,
    up_seconds: u64,
    ports: Vec<u16>,
}

impl Snapshot {
    fn relative(&self, pid: u32, depth: u32) -> Option<Relative> {
        let p = self.ps.get(&pid)?;
        let args = self.args_of(pid);
        Some(Relative {
            id: pid.to_string(),
            pid,
            ppid: p.ppid,
            name: match self.agent(pid) {
                Some((_, label)) => label.to_string(),
                None => display_name(&p.comm, args),
            },
            command_line: clip(&common::redact(if args.is_empty() { &p.comm } else { args }), 400),
            kind: self.kind_of(pid).to_string(),
            own: p.uid == self.uid,
            depth,
            cpu: p.cpu,
            memory_bytes: p.rss_kb * 1024,
            up_seconds: p.up_secs,
            ports: if p.uid == self.uid { self.listeners.get(&pid).map(|l| l.iter().map(|p| p.port).collect()).unwrap_or_default() } else { Vec::new() },
        })
    }

    /// The chain of parents, nearest first, up to launchd.
    fn parents(&self, pid: u32) -> Vec<Relative> {
        let mut out = Vec::new();
        let mut current = self.ps.get(&pid).map(|p| p.ppid).unwrap_or(0);
        while current >= 1 && out.len() < 30 {
            let Some(r) = self.relative(current, out.len() as u32 + 1) else { break };
            let next = r.ppid;
            out.push(r);
            if current == 1 || next == current {
                break;
            }
            current = next;
        }
        out
    }

    /// Everything this process started, directly or not. Capped at 200.
    fn children(&self, pid: u32) -> Vec<Relative> {
        let mut by_parent: HashMap<u32, Vec<u32>> = HashMap::new();
        for p in self.ps.values() {
            by_parent.entry(p.ppid).or_default().push(p.pid);
        }
        let mut out = Vec::new();
        let mut stack: Vec<(u32, u32)> = vec![(pid, 0)];
        while let Some((current, depth)) = stack.pop() {
            let mut kids = by_parent.get(&current).cloned().unwrap_or_default();
            kids.sort_unstable_by(|a, b| b.cmp(a));
            for kid in kids {
                if kid == pid || out.len() >= 200 {
                    continue;
                }
                stack.push((kid, depth + 1));
            }
            // `ps` puts a finished process its parent has not cleared yet in brackets: "(node)".
            if current != pid && !self.ps.get(&current).map(|p| p.comm.starts_with('(')).unwrap_or(false) {
                out.extend(self.relative(current, depth));
            }
        }
        out
    }
}

/// Variable names from `ps -E -o command=` output: the command line, then `NAME=value` pairs.
/// Only names are returned; values are never kept.
pub fn env_names(with_env: &str, args: &str) -> Vec<String> {
    let args = args.trim();
    let Some(rest) = with_env.trim().strip_prefix(args) else { return Vec::new() };
    let mut names: Vec<String> = rest
        .split_whitespace()
        .filter_map(|word| word.split_once('=').map(|(name, _)| name))
        .filter(|name| common::is_env_name(name))
        .map(|s| s.to_string())
        .collect();
    names.sort();
    names.dedup();
    names
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenFile {
    /// "Output", "Errors" or "Log file".
    pub label: String,
    pub path: String,
    pub display: String,
    pub source: String,
}

/// Parses `lsof -nP -p <pid> -F ftn`: where output goes (file descriptors 1 and 2) and open log files.
pub fn parse_log_hints(text: &str) -> Vec<OpenFile> {
    let mut out: Vec<OpenFile> = Vec::new();
    let (mut fd, mut kind) = (String::new(), String::new());
    for line in text.lines() {
        let Some(tag) = line.chars().next() else { continue };
        let value = &line[tag.len_utf8()..];
        match tag {
            'f' => {
                fd = value.to_string();
                kind.clear();
            }
            't' => kind = value.to_string(),
            'n' => {
                let lower = value.to_lowercase();
                let is_std = fd == "1" || fd == "2";
                let is_log = kind == "REG" && (lower.ends_with(".log") || lower.ends_with(".out") || lower.ends_with(".err") || lower.contains("/logs/"));
                if !(is_std || is_log) || !value.starts_with('/') {
                    continue;
                }
                let label = if kind == "REG" && !is_std { "Log file" } else if fd == "1" { "Output" } else if fd == "2" { "Errors" } else { "Log file" };
                if out.iter().any(|o| o.path == value && (o.label == label || label == "Log file")) {
                    continue;
                }
                out.push(OpenFile {
                    label: label.to_string(),
                    path: value.to_string(),
                    display: util::tilde(std::path::Path::new(value)),
                    source: format!("lsof -p (fd {fd})"),
                });
            }
            _ => {}
        }
    }
    out.truncate(20);
    out
}

fn pid_arg(args: &Value) -> Result<u32> {
    let raw = args.get("pid").or_else(|| args.get("id")).ok_or_else(|| anyhow!("missing argument: pid"))?;
    let pid = match raw {
        Value::Number(n) => n.as_u64(),
        Value::String(s) if !s.is_empty() && s.chars().all(|c| c.is_ascii_digit()) => s.parse::<u64>().ok(),
        _ => None,
    };
    match pid {
        // Reading pid 1 (launchd) is fine; stopping is only ever allowed for pids in the Running list.
        Some(p) if p >= 1 && p < 10_000_000 => Ok(p as u32),
        _ => Err(anyhow!("that is not a process id")),
    }
}

pub fn get(args: &Value) -> Result<Value> {
    let pid = pid_arg(args)?;
    let (snap, projects) = rayon::join(|| Snapshot::read(&[pid]), ProjectIndex::load);
    let snap = snap?;
    let Some(proc_) = snap.row(pid, &projects) else {
        return Ok(json!({ "found": false, "id": pid.to_string(), "reason": format!("Process {pid} is no longer running.") }));
    };
    let own = snap.mine(pid);
    let pid_text = pid.to_string();
    let (env_out, files_out) = if own {
        rayon::join(
            || util::run(PS, &["-E", "-ww", "-o", "command=", "-p", &pid_text], None, 5).ok(),
            || util::run(LSOF, &["-nP", "-p", &pid_text, "-F", "ftn"], None, 5).ok(),
        )
    } else {
        (None, None)
    };
    let env = env_out.map(|o| env_names(&o.stdout, snap.args_of(pid))).unwrap_or_default();
    let mut log_hints = files_out.map(|o| parse_log_hints(&o.stdout)).unwrap_or_default();
    // A terminal device is not a file to read: say which terminal instead.
    for hint in log_hints.iter_mut() {
        if hint.path.starts_with("/dev/tty") {
            hint.display = format!("Terminal {}", hint.path.trim_start_matches("/dev/"));
        }
    }
    let can_stop = proc_.kind == "server" || proc_.kind == "agent";
    Ok(json!({
        "found": true,
        "process": proc_,
        "own": own,
        "canStop": can_stop,
        "parents": snap.parents(pid),
        "children": snap.children(pid),
        "envNames": env,
        "envSource": "ps -E (names only, values are never read into MacBolt)",
        "logHints": log_hints,
        "readAt": common::started_iso(0),
        "sources": sources(),
        "problems": snap.problems,
    }))
}

/// Opens a terminal in the folder a process runs in. The folder comes from `lsof`, never from the page.
/// Any process of yours that has a folder qualifies, a plain child or parent included: the detail screen offers it.
fn open_folder_in(args: &Value, p: &Proc) -> Result<Value> {
    let Some(cwd) = p.cwd.as_deref() else {
        return Err(anyhow!("The folder {} runs in is not known, so there is nothing to open.", p.name));
    };
    let dir = std::path::Path::new(cwd);
    let preview = util::terminal_preview(dir, None);
    if let Some(v) = util::guard(args, &preview) {
        return Ok(v);
    }
    let out = util::open_in_terminal(dir, None, "running")?;
    Ok(util::done(&format!("Opened a terminal in {}", util::tilde(dir)), Some(&out)))
}

pub fn open_folder(args: &Value) -> Result<Value> {
    let pid = pid_arg(args)?;
    // `extra` makes sure this pid's folder is read even when it is neither a server nor an agent.
    let (snap, projects) = rayon::join(|| Snapshot::read(&[pid]), ProjectIndex::load);
    let snap = snap?;
    let Some(p) = snap.row(pid, &projects) else {
        return Err(anyhow!("Process {pid} is no longer running."));
    };
    if !snap.mine(pid) {
        return Err(anyhow!("{} belongs to the system, so its folder is not opened.", p.name));
    }
    open_folder_in(args, &p)
}

/// Opens one of the files a process writes to, with the Mac's default app. Only a path `lsof` just listed
/// for that process is accepted, and a terminal device is not a file to open.
fn open_log_in(args: &Value, p: &Proc, hints: &[OpenFile]) -> Result<Value> {
    let want: String = util::arg(args, "path")?;
    let Some(hint) = hints.iter().find(|h| h.path == want && !h.path.starts_with("/dev/")) else {
        return Err(anyhow!("{} is not writing to {want} any more, so it was not opened.", p.name));
    };
    util::check_open(&hint.path)?;
    let preview = Preview { effect: format!("Opens {} of {}.", hint.label.to_lowercase(), p.name), command: util::shell_line("open", &[&hint.path]), cwd: None, destructive: false };
    if let Some(v) = util::guard(args, &preview) {
        return Ok(v);
    }
    let out = util::open_with(&hint.path, None)?;
    Ok(util::done(&format!("Opened {}", hint.display), Some(&out)))
}

pub fn open_log(args: &Value) -> Result<Value> {
    let pid = pid_arg(args)?;
    let (snap, projects) = rayon::join(|| Snapshot::read(&[pid]), ProjectIndex::load);
    let snap = snap?;
    let Some(p) = snap.row(pid, &projects) else {
        return Err(anyhow!("Process {pid} is no longer running."));
    };
    if !snap.mine(pid) {
        return Err(anyhow!("{} belongs to the system, so its files cannot be read.", p.name));
    }
    let pid_text = pid.to_string();
    let out = util::run(LSOF, &["-nP", "-p", &pid_text, "-F", "ftn"], None, 5)?;
    open_log_in(args, &p, &parse_log_hints(&out.stdout))
}

fn stop_preview(p: &Proc) -> Preview {
    let what = match (p.kind.as_str(), p.port) {
        ("server", Some(port)) => format!("{} on port {port}", p.name),
        _ => p.name.clone(),
    };
    let place = p.project_name.clone().or(p.cwd_display.clone()).map(|s| format!(" in {s}")).unwrap_or_default();
    let note = if p.kind == "agent" {
        "It stops where it is, in the middle of a task if it is working on one. Changes it already made to files stay."
    } else {
        "It gets the normal quit signal. Anything it has not saved may be lost."
    };
    Preview { effect: format!("Stops {what}{place}. {note}"), command: format!("kill {}", p.pid), cwd: None, destructive: true }
}

/// Stops one process from `rows` (the current Running list). Anything not in that list is refused.
fn stop_in(args: &Value, rows: &[Proc]) -> Result<Value> {
    let pid = pid_arg(args)?;
    let Some(p) = rows.iter().find(|p| p.pid == pid) else {
        return Err(anyhow!("Process {pid} is not in the Running list any more, so nothing was stopped."));
    };
    let preview = stop_preview(p);
    if let Some(v) = util::guard(args, &preview) {
        return Ok(v);
    }
    let out = util::run("/bin/kill", &["-TERM", &pid.to_string()], None, 5)?;
    let message = if out.ok { format!("Stopped {}", p.name) } else { format!("{} could not be stopped", p.name) };
    Ok(util::done(&message, Some(&out)))
}

pub fn stop(args: &Value) -> Result<Value> {
    pid_arg(args)?;
    // The page's list can be a minute old: read again and only stop what is still a server or agent.
    let (snap, projects) = rayon::join(|| Snapshot::read(&[]), ProjectIndex::load);
    let (mut rows, agents) = snap?.rows(&projects);
    rows.extend(agents);
    stop_in(args, &rows)
}

fn open_in(args: &Value, rows: &[Proc]) -> Result<Value> {
    let pid = pid_arg(args)?;
    let Some(p) = rows.iter().find(|p| p.pid == pid) else {
        return Err(anyhow!("Process {pid} is not in the Running list any more."));
    };
    if p.url.is_none() {
        return Err(anyhow!("{} does not serve web pages, so there is nothing to open in a browser.", p.name));
    }
    let port = match util::arg_opt::<u16>(args, "port") {
        Some(want) => p.ports.iter().find(|x| x.port == want).ok_or_else(|| anyhow!("{} does not listen on port {want}.", p.name))?,
        None => p.ports.first().ok_or_else(|| anyhow!("{} does not listen on a port, so there is nothing to open.", p.name))?,
    };
    // The address is built here from what lsof reported, never taken from the page.
    let url = port.url.clone();
    let preview = Preview { effect: format!("Opens {url} in your browser."), command: util::shell_line("open", &[&url]), cwd: None, destructive: false };
    if let Some(v) = util::guard(args, &preview) {
        return Ok(v);
    }
    let out = util::open_with(&url, None)?;
    Ok(util::done(&format!("Opened {url}"), Some(&out)))
}

pub fn open(args: &Value) -> Result<Value> {
    pid_arg(args)?;
    let (snap, projects) = rayon::join(|| Snapshot::read(&[]), ProjectIndex::load);
    let (mut rows, agents) = snap?.rows(&projects);
    rows.extend(agents);
    open_in(args, &rows)
}

#[cfg(test)]
mod tests {
    use super::*;

    const PS_SAMPLE: &str = "\
    1     0     0   1.7  21872 07-19:09:36 ??       /sbin/launchd
76672 76649   501   1,3 235104       09:35 ttys003  node
92111 92096   501   0.0 284336    01:06:53 ??       /Users/me/Library/Application Support/Claude/claude.app/Contents/MacOS/claude
  604     1   501   0.0   9000    02:00:00 ??       /usr/libexec/rapportd
garbage line
";

    #[test]
    fn parses_ps_rows_with_spaces_in_the_command() {
        let rows = parse_ps(PS_SAMPLE);
        assert_eq!(rows.len(), 4);
        assert_eq!(rows[0].up_secs, 7 * 86_400 + 19 * 3600 + 9 * 60 + 36);
        assert_eq!(rows[1], Ps { pid: 76672, ppid: 76649, uid: 501, cpu: 1.3, rss_kb: 235104, up_secs: 575, tty: "ttys003".into(), comm: "node".into() });
        assert!(rows[2].comm.ends_with("Application Support/Claude/claude.app/Contents/MacOS/claude"));
        assert_eq!(rows[2].tty, "");
    }

    #[test]
    fn parses_elapsed_time() {
        assert_eq!(parse_etime("00:07"), 7);
        assert_eq!(parse_etime("05:28:08"), 5 * 3600 + 28 * 60 + 8);
        assert_eq!(parse_etime("03-01:11:23"), 3 * 86_400 + 3600 + 11 * 60 + 23);
    }

    #[test]
    fn parses_listeners_and_merges_addresses() {
        let text = "p604\ncrapportd\nf10\nn*:60593\nf11\nn*:60593\np76672\ncnode\nf12\nn*:3350\nf13\nn127.0.0.1:9229\np92111\ncnode\nf26\nn[::1]:1420\nf27\nn127.0.0.1:1420\n";
        let map = parse_listeners(text);
        assert_eq!(map[&604].len(), 1);
        let node = &map[&76672];
        assert_eq!(node.iter().map(|p| p.port).collect::<Vec<_>>(), vec![3350, 9229]);
        assert!(node[0].exposed && !node[1].exposed);
        assert_eq!(map[&92111][0].addresses, vec!["[::1]", "127.0.0.1"]);
        assert_eq!(map[&92111][0].url, "http://localhost:1420");
    }

    #[test]
    fn a_bind_to_one_lan_address_is_reachable_and_opens_at_that_address() {
        let map = parse_listeners("p500\ncnode\nn192.168.1.154:3000\np501\ncnode\nn[fd7a:115c::1]:4000\np502\ncnode\nn100.64.0.2:5000\nn127.0.0.1:5000\n");
        assert!(map[&500][0].exposed);
        assert_eq!(map[&500][0].url, "http://192.168.1.154:3000");
        assert!(map[&501][0].exposed);
        assert_eq!(map[&501][0].url, "http://[fd7a:115c::1]:4000");
        // Also on loopback: localhost answers, and it is still reachable from the network.
        assert!(map[&502][0].exposed);
        assert_eq!(map[&502][0].url, "http://localhost:5000");
    }

    #[test]
    fn parses_working_folders() {
        let map = parse_cwds("p12\nfcwd\nn/Users/me/projects/a\np13\nfcwd\nn/\n");
        assert_eq!(map[&12], "/Users/me/projects/a");
        assert_eq!(map[&13], "/");
    }

    #[test]
    fn recognises_agents_by_name_or_script() {
        assert_eq!(agent_of("claude", "claude --resume").unwrap().1, "Claude Code");
        assert_eq!(agent_of("/Users/me/.codex/bin/codex", "/Users/me/.codex/bin/codex app-server").unwrap().1, "Codex");
        assert_eq!(agent_of("/Users/me/.local/share/claude/versions/2.1.355", "claude").unwrap().0, "claude");
        assert_eq!(agent_of("node", "node /opt/homebrew/bin/opencode.js run").unwrap().1, "OpenCode");
        assert_eq!(agent_of("cursor-agent", "cursor-agent").unwrap().1, "Cursor Agent");
        assert!(agent_of("/Applications/Claude.app/Contents/MacOS/Claude", "/Applications/Claude.app/Contents/MacOS/Claude").is_none());
        assert!(agent_of("node", "node /p/app/node_modules/vite/bin/vite.js").is_none());
    }

    #[test]
    fn names_say_what_runs() {
        assert_eq!(display_name("node", "node /p/app/node_modules/vite/bin/vite.js --port 1420"), "node vite.js");
        assert_eq!(display_name("node", "next-server (v16.5.3)"), "next-server");
        assert_eq!(display_name("/opt/pg/bin/postgres", "/opt/pg/bin/postgres -D /tmp/data -p 5744"), "postgres");
        assert_eq!(display_name("/usr/bin/python3", "/usr/bin/python3 -m http.server 8000"), "python3 http.server");
    }

    fn snapshot() -> Snapshot {
        let ps = parse_ps(
            "    1     0     0 0.0 100 10-00:00:00 ?? /sbin/launchd
  500     1   501 0.0 100 05:00:00 ttys001 -/bin/zsh
  501   500   501 2.0 2048 04:00:00 ttys001 claude
  502   501   501 0.0 100 00:10 ?? /bin/zsh
  503   502   501 5.0 4096 00:09 ?? node
  504   501   501 0.0 100 00:08 ?? claude
  600     1   501 0.0 100 02:00 ?? /Applications/Spotify.app/Contents/MacOS/Spotify
  601     1   501 0.0 100 02:00 ?? node
  602     1     0 0.0 100 02:00 ?? /usr/sbin/httpd
  603     1   501 0.0 100 02:00 ?? /p/web/node_modules/pg/bin/postgres
  604   501   501 0.0 100 00:05 ?? /cache/ms-playwright/chrome-headless-shell
  605   501   501 0.0 0 00:01 ?? (node)
",
        );
        let args = parse_args("  501 claude --resume\n  503 node /p/web/node_modules/vite/bin/vite.js\n  504 claude --print\n  601 node server.js\n  603 /p/web/node_modules/pg/bin/postgres -D /tmp/data\n");
        let listeners = parse_listeners("p501\ncclaude\nn127.0.0.1:50594\np503\ncnode\nn*:5173\np600\ncSpotify\nn*:57621\np601\ncnode\nn127.0.0.1:8080\np602\nchttpd\nn*:80\np603\ncpostgres\nn127.0.0.1:5744\np604\ncchrome-headless-shell\nn127.0.0.1:55372\n");
        let cwds = parse_cwds("p501\nn/p/web\np503\nn/p/web/apps/site\np504\nn/p/web\np600\nn/\np601\nn/Users/me\np603\nn/tmp/data\np604\nn/p/web\n");
        Snapshot {
            ps: ps.into_iter().map(|p| (p.pid, p)).collect(),
            args,
            listeners,
            cwds,
            sessions: HashMap::from([(501, AgentSession { id: "s-1".into(), name: Some("Fix the cart".into()), status: Some("busy".into()) }), (503, AgentSession { id: "stale".into(), name: None, status: None })]),
            uid: 501,
            home: "/Users/me".into(),
            cwd_read: true,
            problems: Vec::new(),
        }
    }

    #[test]
    fn keeps_servers_when_the_folder_read_failed() {
        let mut snap = snapshot();
        snap.cwds.clear();
        // Folders read fine but came back empty: a listener with no folder is an app, not a project's server.
        assert_eq!(snap.rows(&ProjectIndex::from_paths(&["/p/web"])).0.len(), 0);
        snap.cwd_read = false;
        snap.problems.push("Working folders could not be read".into());
        let (servers, _) = snap.rows(&ProjectIndex::from_paths(&["/p/web"]));
        // The read failed: the servers stay, without a folder, and the database still finds its project from its program path.
        // 601 (a listener started from the home folder) is shown too: without folders there is no telling it from a project's server.
        assert_eq!(servers.iter().map(|s| s.pid).collect::<Vec<_>>(), vec![503, 603, 601]);
        assert_eq!(servers[0].cwd, None);
        assert_eq!(servers[1].project.as_deref(), Some("/p/web"));
    }

    #[test]
    fn sorts_processes_into_servers_and_agents() {
        let snap = snapshot();
        let (servers, agents) = snap.rows(&ProjectIndex::from_paths(&["/p/web"]));
        // Spotify is an app, 601 runs from the home folder, 602 belongs to root, 604 is a browser a test drives: none is a project's server.
        assert_eq!(servers.iter().map(|s| s.pid).collect::<Vec<_>>(), vec![503, 603]);
        // A database is a server but not a page to open; its project comes from where its program lives.
        assert_eq!(servers[1].url, None);
        assert_eq!(servers[1].port, Some(5744));
        assert_eq!(servers[1].project.as_deref(), Some("/p/web"));
        assert_eq!(servers[0].name, "node vite.js");
        assert_eq!(servers[0].url.as_deref(), Some("http://localhost:5173"));
        assert_eq!(servers[0].reach.as_deref(), Some("Your network"));
        assert_eq!(servers[0].project.as_deref(), Some("/p/web"));
        assert_eq!(servers[0].up_seconds, 9);
        assert_eq!(servers[0].memory_bytes, 4096 * 1024);
        // An agent that also listens on a port is listed once, as an agent.
        assert_eq!(agents.iter().map(|a| a.pid).collect::<Vec<_>>(), vec![504, 501]);
        assert_eq!(agents[1].port, Some(50594));
        assert_eq!(agents[1].url, None);
        assert_eq!(agents[1].tty.as_deref(), Some("ttys001"));
        // Two agents in one folder are told apart by the session each has open.
        assert_eq!(agents[1].session.as_ref().and_then(|s| s.name.as_deref()), Some("Fix the cart"));
        assert_eq!((&agents[0].session, &servers[0].session), (&None, &None));
        assert_eq!(agents[0].parent_agent_pid, Some(501));
        assert_eq!(servers[0].parent_agent_pid, Some(501));
        assert_eq!(servers[0].parent_agent_name.as_deref(), Some("Claude Code"));
        assert_eq!(servers[1].parent_agent_pid, None);
        assert_eq!(agents[1].parent_agent_pid, None);
    }

    #[test]
    fn a_database_has_no_page_to_open() {
        assert!(serves_pages("node", "node vite.js"));
        assert!(serves_pages("node", "node dashboard.js"));
        assert!(!serves_pages("node", "node start-db.mjs"));
        assert!(!serves_pages("/opt/bin/postgres", "postgres"));
    }

    #[test]
    fn reads_only_status_files_for_sessions() {
        let dir = tempfile::tempdir().unwrap();
        let sessions = dir.path().join("sessions");
        std::fs::create_dir_all(&sessions).unwrap();
        std::fs::write(sessions.join("7.json"), r#"{"pid":7,"sessionId":"abc","name":" Tidy up ","status":"idle"}"#).unwrap();
        std::fs::write(sessions.join("8.json"), r#"{"pid":8}"#).unwrap();
        std::fs::write(sessions.join("7.x.key"), "not for reading").unwrap();
        let map = agent_sessions(dir.path());
        assert_eq!(map.len(), 1);
        assert_eq!(map[&7], AgentSession { id: "abc".into(), name: Some("Tidy up".into()), status: Some("idle".into()) });
    }

    #[test]
    fn walks_parents_and_children() {
        let snap = snapshot();
        let parents = snap.parents(503);
        assert_eq!(parents.iter().map(|p| p.pid).collect::<Vec<_>>(), vec![502, 501, 500, 1]);
        assert!(!parents[3].own);
        let children = snap.children(501);
        assert_eq!(children.iter().map(|c| (c.pid, c.depth)).collect::<Vec<_>>(), vec![(502, 1), (503, 2), (504, 1), (604, 1)], "a finished process is left out");
        assert_eq!(children[1].ports, vec![5173]);
    }

    #[test]
    fn env_names_never_carry_values() {
        let args = "node server.js --flag=1";
        let with_env = "node server.js --flag=1 PATH=/usr/bin:/bin API_TOKEN=sk-live-abc123 AUTH=Basic dXNlcjpwYXNz= NOTE=a b=c npm_config_registry=https://r.example HOME=/Users/me";
        let names = env_names(with_env, args);
        assert_eq!(names, vec!["API_TOKEN", "AUTH", "HOME", "NOTE", "PATH", "npm_config_registry"]);
        let json = serde_json::to_string(&names).unwrap();
        assert!(!json.contains("sk-live") && !json.contains("dXNl") && !json.contains("/usr/bin"));
        // When the command line changed between the two reads, show nothing rather than guess.
        assert!(env_names("other thing A=1", args).is_empty());
    }

    #[test]
    fn finds_where_output_goes() {
        let text = "p77\nfcwd\ntDIR\nn/p/web\nf0\ntCHR\nn/dev/null\nf1\ntREG\nn/p/web/logs/dev.log\nf2\ntREG\nn/p/web/logs/dev.log\nf9\ntREG\nn/p/web/server.log\nf10\ntREG\nn/p/web/data.db\nf11\ntIPv4\nn127.0.0.1:80\n";
        let hints = parse_log_hints(text);
        assert_eq!(hints.iter().map(|h| (h.label.as_str(), h.path.as_str())).collect::<Vec<_>>(), vec![
            ("Output", "/p/web/logs/dev.log"),
            ("Errors", "/p/web/logs/dev.log"),
            ("Log file", "/p/web/server.log"),
        ]);
    }

    fn fake_rows() -> Vec<Proc> {
        let snap = snapshot();
        let (mut servers, agents) = snap.rows(&ProjectIndex::from_paths(&["/p/web"]));
        // A pid no Mac can have, so a mistake in this test could never signal a real process.
        servers[0].pid = 9_999_999;
        servers[0].id = "9999999".into();
        servers.extend(agents);
        servers
    }

    #[test]
    fn stop_previews_first_and_refuses_unknown_pids() {
        let rows = fake_rows();
        let v = stop_in(&json!({ "pid": 9_999_999 }), &rows).unwrap();
        assert_eq!(v["preview"]["command"], "kill 9999999");
        assert_eq!(v["preview"]["destructive"], true);
        assert!(v["preview"]["effect"].as_str().unwrap().contains("node vite.js on port 5173 in web"));
        assert!(v.get("done").is_none());
        // Not in the list: refused before any preview.
        assert!(stop_in(&json!({ "pid": 4242 }), &rows).is_err());
        assert!(stop_in(&json!({ "pid": 1 }), &rows).is_err());
        assert!(stop_in(&json!({ "pid": "12; rm -rf /" }), &rows).is_err());
        assert!(stop_in(&json!({}), &rows).is_err());
    }

    #[test]
    fn open_builds_the_address_itself() {
        let rows = fake_rows();
        let v = open_in(&json!({ "id": "9999999", "context": { "id": "/p/web" } }), &rows).unwrap();
        assert_eq!(v["preview"]["command"], "open http://localhost:5173");
        assert_eq!(v["preview"]["destructive"], false);
        assert!(open_in(&json!({ "id": "9999999", "port": 22 }), &rows).is_err());
        assert!(open_in(&json!({ "id": "777" }), &rows).is_err());
    }

    #[test]
    fn open_folder_uses_the_folder_lsof_saw() {
        let rows = fake_rows();
        let v = open_folder_in(&json!({ "pid": 9_999_999 }), &rows[0]).unwrap();
        assert_eq!(v["preview"]["command"], "cd /p/web/apps/site");
        assert_eq!(v["preview"]["destructive"], false);
        // A plain process (a child reached from the detail screen) with a folder opens too: it need not be a server.
        let mut child = rows[0].clone();
        child.pid = 777;
        child.kind = "process".into();
        child.ports.clear();
        child.port = None;
        child.cwd = Some("/p/web".into());
        let v = open_folder_in(&json!({ "pid": 777 }), &child).unwrap();
        assert_eq!(v["preview"]["command"], "cd /p/web");
        // No folder known: refused before any preview.
        let mut no_cwd = rows[0].clone();
        no_cwd.cwd = None;
        assert!(open_folder_in(&json!({ "pid": 9_999_999 }), &no_cwd).is_err());
    }

    #[test]
    fn open_log_accepts_only_files_the_process_has_open() {
        let dir = tempfile::tempdir().unwrap();
        let log = dir.path().join("dev.log");
        std::fs::write(&log, "hello\n").unwrap();
        let log_text = log.to_string_lossy().to_string();
        let rows = fake_rows();
        let hints = parse_log_hints(&format!("p77\nf1\ntREG\nn{log_text}\nf2\ntCHR\nn/dev/ttys003\nf9\ntREG\nn/p/web/server.log\n"));
        assert_eq!(hints.len(), 3);
        let v = open_log_in(&json!({ "id": "9999999", "path": log_text }), &rows[0], &hints).unwrap();
        assert_eq!(v["preview"]["command"], format!("open {}", util::shell_quote(&log_text)));
        assert_eq!(v["preview"]["destructive"], false);
        // A terminal device, a file the process does not have open, and a log that no longer exists are all refused.
        assert!(open_log_in(&json!({ "path": "/dev/ttys003" }), &rows[0], &hints).is_err());
        assert!(open_log_in(&json!({ "path": "/etc/passwd" }), &rows[0], &hints).is_err());
        assert!(open_log_in(&json!({ "path": "/p/web/server.log" }), &rows[0], &hints).is_err());
        assert!(open_log_in(&json!({}), &rows[0], &hints).is_err());
    }
}
