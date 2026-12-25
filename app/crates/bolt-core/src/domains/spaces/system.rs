//! What spaces read from this Mac: Desktops, installed apps, what is running in a folder,
//! and whether the command-line sign-ins a space expects are in place.

use crate::util;
use once_cell::sync::Lazy;
use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};

// ---------- Desktops ----------

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Desktops {
    /// How many Desktops the main display has, when Mission Control's preferences say.
    pub count: Option<usize>,
    /// The Desktops whose "Switch to Desktop N" shortcut (Control and the number) is turned on.
    pub shortcuts: Vec<i64>,
}

impl Desktops {
    /// Why MacBolt cannot move to Desktop `n`, or `None` when it can try.
    pub fn blocked(&self, n: i64) -> Option<String> {
        if key_code(n).is_none() {
            return Some(format!("Desktop {n} has no keyboard shortcut, so this opens on the current Desktop"));
        }
        if let Some(count) = self.count {
            if n as usize > count {
                return Some(format!("There is no Desktop {n} (this Mac has {count}), so this opens on the current Desktop"));
            }
        }
        if !self.shortcuts.contains(&n) {
            return Some(format!(
                "The shortcut “Switch to Desktop {n}” is off in Keyboard Shortcuts, Mission Control, so this opens on the current Desktop"
            ));
        }
        None
    }
}

/// The key code of each number key, for Control-1 to Control-9 and Control-0.
pub fn key_code(desktop: i64) -> Option<u8> {
    Some(match desktop {
        1 => 18,
        2 => 19,
        3 => 20,
        4 => 21,
        5 => 23,
        6 => 22,
        7 => 26,
        8 => 28,
        9 => 25,
        10 => 29,
        _ => return None,
    })
}

pub fn desktop_count(spaces_plist: &[u8]) -> Option<usize> {
    let root = plist::Value::from_reader(std::io::Cursor::new(spaces_plist)).ok()?;
    let monitors = root
        .as_dictionary()?
        .get("SpacesDisplayConfiguration")?
        .as_dictionary()?
        .get("Management Data")?
        .as_dictionary()?
        .get("Monitors")?
        .as_array()?;
    for monitor in monitors {
        let Some(spaces) = monitor.as_dictionary().and_then(|m| m.get("Spaces")).and_then(|s| s.as_array()) else { continue };
        let desktops = spaces
            .iter()
            .filter(|s| s.as_dictionary().and_then(|d| d.get("type")).and_then(|t| t.as_signed_integer()).unwrap_or(0) == 0)
            .count();
        if desktops > 0 {
            return Some(desktops);
        }
    }
    None
}

/// Desktop 1 is hot key 118, Desktop 2 is 119, and so on.
pub fn enabled_shortcuts(hotkeys_plist: &[u8]) -> Vec<i64> {
    let Ok(root) = plist::Value::from_reader(std::io::Cursor::new(hotkeys_plist)) else { return vec![] };
    let Some(keys) = root.as_dictionary().and_then(|d| d.get("AppleSymbolicHotKeys")).and_then(|k| k.as_dictionary()) else { return vec![] };
    (1..=16)
        .filter(|n| {
            keys.get(&(117 + n).to_string())
                .and_then(|e| e.as_dictionary())
                .and_then(|e| e.get("enabled"))
                .map(|v| v.as_boolean() == Some(true) || v.as_signed_integer() == Some(1))
                .unwrap_or(false)
        })
        .collect()
}

pub fn desktops() -> Desktops {
    let (count, shortcuts) = rayon::join(
        || util::run("/usr/bin/defaults", &["export", "com.apple.spaces", "-"], None, 4).ok().and_then(|o| desktop_count(o.stdout.as_bytes())),
        || {
            util::run("/usr/bin/defaults", &["export", "com.apple.symbolichotkeys", "-"], None, 4)
                .map(|o| enabled_shortcuts(o.stdout.as_bytes()))
                .unwrap_or_default()
        },
    );
    Desktops { count, shortcuts }
}

/// Presses Control and the number, the shortcut macOS offers for "Switch to Desktop N".
/// Needs Accessibility permission. Returns false when macOS refused.
pub fn switch_to_desktop(n: i64) -> bool {
    let Some(code) = key_code(n) else { return false };
    let script = format!("tell application \"System Events\" to key code {code} using control down");
    let ok = util::run("/usr/bin/osascript", &["-e", &script], None, 6).map(|o| o.ok).unwrap_or(false);
    std::thread::sleep(Duration::from_millis(800));
    ok
}

pub fn switch_command(n: i64) -> String {
    match key_code(n) {
        Some(code) => util::shell_line("osascript", &["-e", &format!("tell application \"System Events\" to key code {code} using control down")]),
        None => String::new(),
    }
}

// ---------- Apps ----------

/// Names of the apps installed in the usual folders, without ".app".
pub fn installed_apps() -> Vec<String> {
    let dirs = [
        PathBuf::from("/Applications"),
        util::home().join("Applications"),
        PathBuf::from("/System/Applications"),
        PathBuf::from("/System/Applications/Utilities"),
        PathBuf::from("/Applications/Utilities"),
    ];
    let mut names = BTreeSet::new();
    names.insert("Finder".to_string());
    for dir in dirs {
        let Ok(rd) = std::fs::read_dir(&dir) else { continue };
        for entry in rd.filter_map(|e| e.ok()) {
            let name = entry.file_name().to_string_lossy().to_string();
            if let Some(app) = name.strip_suffix(".app") {
                if !app.starts_with('.') {
                    names.insert(app.to_string());
                }
            }
        }
    }
    names.into_iter().collect()
}

/// The editor a default space opens: the one in use everywhere else, chosen from `apps`.
pub fn editor(apps: &[String], settings: &Value) -> Option<String> {
    let chosen = settings.get("editorApp").and_then(|v| v.as_str()).and_then(|name| apps.iter().find(|a| a.eq_ignore_ascii_case(name)));
    util::pick_editor(chosen.map(String::as_str), &|name| apps.iter().any(|a| a == name))
}

// ---------- Git ----------

/// The web address of the "origin" remote in a git config file, for https and GitHub-style ssh remotes.
/// Addresses that carry a user name, password, query or fragment give `None` or lose that part.
pub fn web_url(git_config: &str) -> Option<String> {
    let mut in_origin = false;
    for raw in git_config.lines() {
        let line = raw.trim();
        if line.starts_with('[') {
            in_origin = line == "[remote \"origin\"]";
            continue;
        }
        if !in_origin || !line.starts_with("url") {
            continue;
        }
        let Some(eq) = line.find('=') else { continue };
        let mut u = line[eq + 1..].trim().to_string();
        if let Some(rest) = u.strip_prefix("ssh://git@") {
            u = format!("https://{rest}");
        } else if let Some(rest) = u.strip_prefix("git@") {
            u = format!("https://{}", rest.replacen(':', "/", 1));
        }
        if let Some(rest) = u.strip_suffix(".git") {
            u = rest.to_string();
        }
        let u = u.split(['?', '#']).next().unwrap_or("").to_string();
        if !is_web_address(&u) || u.contains('@') {
            return None;
        }
        return Some(u);
    }
    None
}

pub fn project_web_url(project: &Path) -> Option<String> {
    let config = project.join(".git/config");
    let meta = std::fs::metadata(&config).ok()?;
    if meta.len() > 256 * 1024 {
        return None;
    }
    web_url(&std::fs::read_to_string(config).ok()?)
}

/// Space links may be web addresses only, never file or app links.
pub fn is_web_address(text: &str) -> bool {
    static RE: Lazy<regex::Regex> = Lazy::new(|| regex::Regex::new(r"^https?://[A-Za-z0-9\[][^\s/]*(/\S*)?$").unwrap());
    RE.is_match(text)
}

// ---------- Running ----------

#[derive(Debug, Clone, Serialize, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct Proc {
    pub pid: u32,
    pub command: String,
    /// "server" (listens on a port) or "agent" (a coding agent's command-line tool).
    pub kind: String,
    pub ports: Vec<u16>,
    pub cwd: String,
    /// The full command lines of this process and then its parents, nearest first. Only for matching a
    /// step to the program it started; never sent to the page, because a command line can carry a secret.
    #[serde(skip)]
    pub lineage: Vec<String>,
}

/// One row of `ps -axww -o pid=,ppid=,command=`.
#[derive(Debug, Clone, PartialEq)]
pub struct ProcRow {
    pub ppid: u32,
    pub args: String,
}

/// `ps -axww -o pid=,ppid=,command=`: pid to its parent and full command line.
pub fn parse_table(text: &str) -> BTreeMap<u32, ProcRow> {
    let mut out = BTreeMap::new();
    for line in text.lines() {
        let line = line.trim();
        let mut parts = line.split_whitespace();
        let (Some(pid), Some(ppid)) = (parts.next(), parts.next()) else { continue };
        let (Ok(pid_n), Ok(ppid_n)) = (pid.parse::<u32>(), ppid.parse::<u32>()) else { continue };
        let args = line[pid.len()..].trim_start()[ppid.len()..].trim().to_string();
        out.insert(pid_n, ProcRow { ppid: ppid_n, args });
    }
    out
}

/// The command lines of `pid` and its parents, nearest first, stopping at launchd or after a few steps.
pub fn lineage(pid: u32, table: &BTreeMap<u32, ProcRow>) -> Vec<String> {
    let mut out = Vec::new();
    let mut at = pid;
    while let Some(row) = table.get(&at) {
        out.push(row.args.clone());
        if row.ppid <= 1 || row.ppid == at || out.len() >= 8 {
            break;
        }
        at = row.ppid;
    }
    out
}

/// `lsof -nP -iTCP -sTCP:LISTEN -Fpcn`: pid to (command, ports).
pub fn parse_listeners(text: &str) -> BTreeMap<u32, (String, Vec<u16>)> {
    let mut out: BTreeMap<u32, (String, Vec<u16>)> = BTreeMap::new();
    let mut pid = 0u32;
    for line in text.lines() {
        let (Some(tag), Some(rest)) = (line.get(..1), line.get(1..)) else { continue };
        match tag {
            "p" => pid = rest.parse().unwrap_or(0),
            "c" if pid > 0 => out.entry(pid).or_default().0 = rest.to_string(),
            "n" if pid > 0 => {
                if let Some(port) = rest.rsplit(':').next().and_then(|p| p.parse::<u16>().ok()) {
                    let entry = out.entry(pid).or_default();
                    if !entry.1.contains(&port) {
                        entry.1.push(port);
                    }
                }
            }
            _ => {}
        }
    }
    out.retain(|_, v| !v.1.is_empty());
    out
}

/// `lsof -a -d cwd -Fpn -p 1,2`: pid to the folder it runs in.
pub fn parse_cwds(text: &str) -> BTreeMap<u32, String> {
    let mut out = BTreeMap::new();
    let mut pid = 0u32;
    for line in text.lines() {
        let (Some(tag), Some(rest)) = (line.get(..1), line.get(1..)) else { continue };
        match tag {
            "p" => pid = rest.parse().unwrap_or(0),
            "n" if pid > 0 && rest.starts_with('/') => {
                out.insert(pid, rest.to_string());
            }
            _ => {}
        }
    }
    out
}

/// `ps -axo pid=,comm=`: the coding agents among the processes.
pub fn parse_agents(text: &str, tools: &[String]) -> BTreeMap<u32, String> {
    let mut out = BTreeMap::new();
    for line in text.lines() {
        let line = line.trim();
        let Some((pid, comm)) = line.split_once(char::is_whitespace) else { continue };
        let base = comm.trim().rsplit('/').next().unwrap_or("");
        if let (Ok(pid), true) = (pid.parse::<u32>(), tools.iter().any(|t| t == base)) {
            out.insert(pid, base.to_string());
        }
    }
    out
}

/// Servers listening on a port and coding agents, each with the folder it runs in.
pub fn running(agent_tools: &[String]) -> Vec<Proc> {
    let (listen, (ps, table)) = rayon::join(
        || util::run("/usr/sbin/lsof", &["-nP", "-iTCP", "-sTCP:LISTEN", "-Fpcn"], None, 5).map(|o| parse_listeners(&o.stdout)).unwrap_or_default(),
        || {
            rayon::join(
                || util::run("/bin/ps", &["-axo", "pid=,comm="], None, 5).map(|o| parse_agents(&o.stdout, agent_tools)).unwrap_or_default(),
                || util::run("/bin/ps", &["-axww", "-o", "pid=,ppid=,command="], None, 5).map(|o| parse_table(&o.stdout)).unwrap_or_default(),
            )
        },
    );
    let mut pids: Vec<u32> = listen.keys().chain(ps.keys()).copied().collect();
    pids.sort();
    pids.dedup();
    if pids.is_empty() {
        return vec![];
    }
    let list = pids.iter().map(|p| p.to_string()).collect::<Vec<_>>().join(",");
    let cwds = util::run("/usr/sbin/lsof", &["-a", "-d", "cwd", "-Fpn", "-p", &list], None, 5).map(|o| parse_cwds(&o.stdout)).unwrap_or_default();
    pids.into_iter()
        .filter_map(|pid| {
            let cwd = cwds.get(&pid)?.clone();
            let lineage = lineage(pid, &table);
            Some(match listen.get(&pid) {
                // An agent tool that also listens on a port is still an agent.
                Some((command, ports)) => Proc { pid, command: ps.get(&pid).unwrap_or(command).clone(), kind: if ps.contains_key(&pid) { "agent" } else { "server" }.into(), ports: ports.clone(), cwd, lineage },
                None => Proc { pid, command: ps.get(&pid).cloned().unwrap_or_default(), kind: "agent".into(), ports: vec![], cwd, lineage },
            })
        })
        .collect()
}

pub fn inside(path: &str, folder: &str) -> bool {
    path == folder || path.starts_with(&format!("{}/", folder.trim_end_matches('/')))
}

// ---------- Sign-ins ----------

pub const SIGNINS: [&str; 3] = ["gh", "vercel", "supabase"];

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Signin {
    pub name: String,
    pub label: String,
    /// "signedIn", "signedOut", "notInstalled" or "unknown" (the check did not finish).
    pub state: String,
    /// The account name when the tool says it. Never a token.
    pub account: Option<String>,
    /// The exact command that was run to check.
    pub check: String,
    /// What to type to fix it.
    pub fix: Option<String>,
}

pub fn signin_label(name: &str) -> &'static str {
    match name {
        "gh" => "GitHub",
        "vercel" => "Vercel",
        "supabase" => "Supabase",
        _ => "Unknown",
    }
}

fn signin_check(name: &str) -> (&'static [&'static str], &'static str, &'static str) {
    match name {
        "gh" => (&["auth", "status"], "gh auth login", "brew install gh"),
        "vercel" => (&["whoami"], "vercel login", "pnpm add -g vercel"),
        _ => (&["projects", "list"], "supabase login", "brew install supabase/tap/supabase"),
    }
}

/// The account name in `gh auth status` output. The token line is never read.
pub fn gh_account(text: &str) -> Option<String> {
    static RE: Lazy<regex::Regex> = Lazy::new(|| regex::Regex::new(r"Logged in to \S+ (?:account|as) ([A-Za-z0-9-]+)").unwrap());
    RE.captures(text).map(|c| c[1].to_string())
}

/// The user name `vercel whoami` prints: the last line that is one plain word.
pub fn vercel_account(text: &str) -> Option<String> {
    static RE: Lazy<regex::Regex> = Lazy::new(|| regex::Regex::new(r"^[A-Za-z0-9][A-Za-z0-9_.-]{0,60}$").unwrap());
    text.lines().rev().map(|l| l.trim()).find(|l| RE.is_match(l)).map(|l| l.to_string())
}

fn check_signin(name: &str) -> Signin {
    let (args, login, install) = signin_check(name);
    let check = util::shell_line(name, args);
    let label = signin_label(name).to_string();
    if !util::has_tool(name) {
        return Signin { name: name.into(), label, state: "notInstalled".into(), account: None, check, fix: Some(install.into()) };
    }
    match util::run(name, args, Some(&util::home()), 6) {
        Ok(out) if out.ok => {
            let account = match name {
                "gh" => gh_account(&format!("{}\n{}", out.stdout, out.stderr)),
                "vercel" => vercel_account(&out.stdout),
                _ => None,
            };
            Signin { name: name.into(), label, state: "signedIn".into(), account, check, fix: None }
        }
        Ok(_) => Signin { name: name.into(), label, state: "signedOut".into(), account: None, check, fix: Some(login.into()) },
        Err(_) => Signin { name: name.into(), label, state: "unknown".into(), account: None, check, fix: Some(login.into()) },
    }
}

static SIGNIN_CACHE: Lazy<Mutex<Option<(Instant, Vec<Signin>)>>> = Lazy::new(|| Mutex::new(None));

/// Checks every sign-in at once (each with a short timeout). Kept for a minute inside the running app.
pub fn signins(fresh: bool) -> Vec<Signin> {
    if !fresh {
        if let Some((at, list)) = SIGNIN_CACHE.lock().unwrap().as_ref() {
            if at.elapsed() < Duration::from_secs(60) {
                return list.clone();
            }
        }
    }
    let list: Vec<Signin> = SIGNINS.par_iter().map(|n| check_signin(n)).collect();
    *SIGNIN_CACHE.lock().unwrap() = Some((Instant::now(), list.clone()));
    list
}

// ---------- Saved commands, setups, runtimes ----------

/// MacBolt's saved commands (`commands.json`, a tree of groups) as (group, title, command).
pub fn saved_commands(tree: &Value) -> Vec<(String, String, String)> {
    fn walk(node: &Value, group: &str, out: &mut Vec<(String, String, String)>) {
        let Some(list) = node.as_array() else { return };
        for item in list {
            let title = item.get("title").and_then(|t| t.as_str()).unwrap_or("");
            if let Some(children) = item.get("children") {
                walk(children, title, out);
            } else if let Some(command) = item.get("command").and_then(|c| c.as_str()) {
                if !title.is_empty() && !command.trim().is_empty() {
                    out.push((group.to_string(), title.to_string(), command.to_string()));
                }
            }
        }
    }
    let mut out = Vec::new();
    walk(tree, "", &mut out);
    out
}

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Setup {
    pub id: String,
    pub name: String,
    /// "claude" or "codex", as the sessions screens store it.
    pub runtime: Option<String>,
    pub model: Option<String>,
    pub effort: Option<String>,
    pub permission_mode: Option<String>,
    pub add_dirs: Vec<String>,
    /// The first message of a new session. Left out of JSON: it can be long and is not needed to pick a setup.
    #[serde(skip)]
    pub prompt: Option<String>,
}

impl Setup {
    /// The name of the agent tool this setup starts, as settings call it.
    pub fn runtime_name(&self) -> Option<&'static str> {
        match self.runtime.as_deref() {
            Some("codex") => Some("Codex"),
            Some("claude") => Some("Claude Code"),
            _ => None,
        }
    }
}

/// Session setups (`setups.json`, written by the Sessions screens): `{"setups": [...]}` or a plain list.
/// Only the fields a space needs are read.
pub fn setups(file: &Value) -> Vec<Setup> {
    let list = file.as_array().or_else(|| file.get("setups").and_then(|s| s.as_array()));
    let text = |v: &Value, key: &str| v.get(key).and_then(|x| x.as_str()).map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
    list.map(|l| {
        l.iter()
            .filter_map(|s| {
                let name = text(s, "name").or_else(|| text(s, "title")).or_else(|| text(s, "id"))?;
                Some(Setup {
                    id: text(s, "id").unwrap_or_else(|| name.clone()),
                    name,
                    runtime: text(s, "runtime"),
                    model: text(s, "model"),
                    effort: text(s, "effort"),
                    permission_mode: text(s, "permissionMode"),
                    add_dirs: s.get("addDirs").and_then(|d| d.as_array()).map(|d| d.iter().filter_map(|x| x.as_str()).map(|x| x.to_string()).collect()).unwrap_or_default(),
                    prompt: text(s, "prompt"),
                })
            })
            .collect()
    })
    .unwrap_or_default()
}

/// The agent tools from settings (`runtimes`), else the three MacBolt knows: (name, command).
pub fn runtimes(settings: &Value) -> Vec<(String, String)> {
    let from_settings: Vec<(String, String)> = settings
        .get("runtimes")
        .and_then(|r| r.as_array())
        .map(|l| {
            l.iter()
                .filter_map(|r| Some((r.get("name")?.as_str()?.to_string(), r.get("command")?.as_str()?.to_string())))
                .filter(|(n, c)| !n.is_empty() && !c.trim().is_empty())
                .collect()
        })
        .unwrap_or_default();
    if !from_settings.is_empty() {
        return from_settings;
    }
    vec![("Claude Code".into(), "claude".into()), ("Codex".into(), "codex".into()), ("Cursor".into(), "cursor-agent".into())]
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn listeners_and_folders_are_read_from_lsof() {
        let listen = "p604\ncrapportd\nf10\nn*:60593\nf11\nn*:60593\np4242\ncnode\nf20\nn127.0.0.1:3330\nf21\nn[::1]:3330\np9\ncidle\n";
        let found = parse_listeners(listen);
        assert_eq!(found[&604], ("rapportd".to_string(), vec![60593]));
        assert_eq!(found[&4242], ("node".to_string(), vec![3330]));
        assert!(!found.contains_key(&9));
        let cwds = parse_cwds("p4242\nfcwd\nn/Users/me/projects/jobbing\np604\nfcwd\nn/\n");
        assert_eq!(cwds[&4242], "/Users/me/projects/jobbing");
        let agents = parse_agents("  12 /sbin/launchd\n 77 /Users/me/.local/bin/claude\n 78 codex\n", &["claude".to_string(), "codex".to_string()]);
        assert_eq!(agents.len(), 2);
        assert_eq!(agents[&77], "claude");
        assert!(inside("/a/b/c", "/a/b") && inside("/a/b", "/a/b") && !inside("/a/bc", "/a/b"));
    }

    #[test]
    fn a_process_knows_the_command_lines_of_its_parents() {
        let table = parse_table("    1     0 /sbin/launchd\n  500     1 login -pf me\n  501   500 -zsh\n  600   501 node /opt/homebrew/lib/node_modules/pnpm/bin/pnpm.cjs run dev\n  601   600 node /Users/me/p/node_modules/vite/bin/vite.js --port 1420\n  700     1 next-server (v16.4.6)\nbad line\n");
        assert_eq!(table[&601], ProcRow { ppid: 600, args: "node /Users/me/p/node_modules/vite/bin/vite.js --port 1420".into() });
        assert_eq!(table[&1].args, "/sbin/launchd");
        assert_eq!(table.len(), 6);
        let chain = lineage(601, &table);
        assert_eq!(chain.len(), 4, "{chain:?}");
        assert!(chain[0].starts_with("node /Users/me/p") && chain[1].ends_with("pnpm.cjs run dev") && chain[3] == "login -pf me");
        assert_eq!(lineage(700, &table), vec!["next-server (v16.4.6)".to_string()]);
        assert!(lineage(9999, &table).is_empty());
    }

    #[test]
    fn desktops_are_counted_and_shortcuts_found() {
        let spaces = br#"<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>SpacesDisplayConfiguration</key><dict><key>Management Data</key><dict><key>Monitors</key><array><dict><key>Spaces</key><array><dict><key>type</key><integer>0</integer></dict><dict><key>type</key><integer>4</integer></dict><dict><key>ManagedSpaceID</key><integer>3</integer></dict></array></dict></array></dict></dict></dict></plist>"#;
        assert_eq!(desktop_count(spaces), Some(2));
        let keys = br#"<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>AppleSymbolicHotKeys</key><dict><key>118</key><dict><key>enabled</key><true/></dict><key>119</key><dict><key>enabled</key><false/></dict><key>120</key><dict><key>enabled</key><integer>1</integer></dict></dict></dict></plist>"#;
        assert_eq!(enabled_shortcuts(keys), vec![1, 3]);
        let d = Desktops { count: Some(2), shortcuts: vec![1, 3] };
        assert!(d.blocked(1).is_none());
        assert!(d.blocked(2).unwrap().contains("is off"));
        assert!(d.blocked(3).unwrap().contains("no Desktop 3"));
        assert!(d.blocked(12).is_some());
        assert_eq!(key_code(5), Some(23));
    }

    #[test]
    fn web_addresses_come_from_the_origin_remote_without_secrets() {
        let config = "[core]\n\tbare = false\n[remote \"origin\"]\n\turl = git@github.com:me/app.git\n[remote \"fork\"]\n\turl = https://x.test/y\n";
        assert_eq!(web_url(config).as_deref(), Some("https://github.com/me/app"));
        assert_eq!(web_url("[remote \"origin\"]\nurl = https://user:tok@github.com/me/app.git"), None);
        assert_eq!(web_url("[remote \"origin\"]\nurl = https://github.com/me/app?access_token=abc").as_deref(), Some("https://github.com/me/app"));
        assert!(is_web_address("http://localhost:3330/x"));
        assert!(!is_web_address("file:///etc/passwd") && !is_web_address("-a Calculator") && !is_web_address("https://a b"));
    }

    #[test]
    fn accounts_are_read_without_tokens() {
        let gh = "github.com\n  ✓ Logged in to github.com account octo-cat (keyring)\n  - Token: gho_************\n";
        assert_eq!(gh_account(gh).as_deref(), Some("octo-cat"));
        assert_eq!(vercel_account("Vercel CLI 39\n> note\nocto\n").as_deref(), Some("octo"));
    }

    #[test]
    fn saved_commands_setups_and_runtimes_are_read() {
        let tree = json!([{ "title": "Pull", "children": [{ "title": "Pull", "command": "git pull" }, { "title": "-" }] }, { "title": "Top", "command": "ls" }]);
        assert_eq!(saved_commands(&tree), [("Pull".to_string(), "Pull".to_string(), "git pull".to_string()), ("".to_string(), "Top".to_string(), "ls".to_string())]);
        let s = setups(&json!({ "setups": [{ "id": "a", "name": "Build", "runtime": "claude", "model": "x", "permissionMode": "plan", "addDirs": ["~/notes"], "prompt": "hi" }, { "nope": 1 }] }));
        assert_eq!(s.len(), 1);
        assert_eq!(s[0].name, "Build");
        assert_eq!(s[0].runtime_name(), Some("Claude Code"));
        assert_eq!((s[0].permission_mode.as_deref(), s[0].add_dirs.len(), s[0].prompt.as_deref()), (Some("plan"), 1, Some("hi")));
        assert!(!serde_json::to_string(&s[0]).unwrap().contains("prompt"));
        assert_eq!(setups(&json!([{ "name": "Only name" }]))[0].id, "Only name");
        assert_eq!(runtimes(&json!({}))[0], ("Claude Code".to_string(), "claude".to_string()));
        assert_eq!(runtimes(&json!({ "runtimes": [{ "name": "X", "command": "x --y" }] })), [("X".to_string(), "x --y".to_string())]);
        assert_eq!(editor(&["Zed".to_string(), "Cursor".to_string()], &json!({})).as_deref(), Some("Cursor"));
        assert_eq!(editor(&["Zed".to_string(), "Cursor".to_string()], &json!({ "editorApp": "zed" })).as_deref(), Some("Zed"));
    }
}
