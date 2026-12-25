//! What is running for a project right now: programs listening on a port whose working folder is
//! inside the project. Ported from `Sources/Discovery.swift` (`parseListeners`, `parseWorkingFolders`).

use crate::util;
use serde::Serialize;
use std::collections::HashMap;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Listener {
    pub pid: u32,
    pub command: String,
    pub port: u16,
    /// Every address it listens on, such as "127.0.0.1" or "*".
    pub addresses: Vec<String>,
    /// The folder the program was started in.
    pub directory: Option<String>,
    /// True when other machines on the network can reach it: it listens on an address that is not
    /// loopback (every interface, or one LAN, VPN or Tailscale address).
    pub exposed: bool,
    pub url: String,
}

fn is_loopback(a: &str) -> bool {
    let a = a.trim_start_matches('[').trim_end_matches(']');
    a == "localhost" || a == "::1" || a.starts_with("127.") || a.starts_with("::ffff:127.")
}

fn is_wildcard(a: &str) -> bool {
    matches!(a, "*" | "0.0.0.0" | "[::]" | "::")
}

/// localhost answers when the program listens on loopback or everywhere. A program bound to one
/// other address answers only there.
fn url_of(port: u16, addresses: &[String]) -> String {
    if addresses.iter().any(|a| is_loopback(a) || is_wildcard(a)) {
        return format!("http://localhost:{port}/");
    }
    match addresses.first() {
        Some(host) => {
            let host = if host.contains(':') && !host.starts_with('[') { format!("[{host}]") } else { host.clone() };
            format!("http://{host}:{port}/")
        }
        None => format!("http://localhost:{port}/"),
    }
}

/// Parses `lsof -nP -iTCP -sTCP:LISTEN -F pcn`: "p" starts a process, "c" names it, "n" is `host:port`.
pub fn parse_listeners(text: &str) -> Vec<Listener> {
    let mut list: Vec<Listener> = Vec::new();
    let mut pid = 0u32;
    let mut command = String::new();
    for line in text.lines() {
        let Some(kind) = line.chars().next() else { continue };
        let value = &line[kind.len_utf8()..];
        match kind {
            'p' => pid = value.parse().unwrap_or(0),
            'c' => command = value.to_string(),
            'n' => {
                let Some((host, port)) = value.rsplit_once(':') else { continue };
                let Ok(port) = port.parse::<u16>() else { continue };
                let at = match list.iter().position(|l| l.pid == pid && l.port == port) {
                    Some(i) => i,
                    None => {
                        list.push(Listener { pid, command: command.clone(), port, addresses: Vec::new(), directory: None, exposed: false, url: format!("http://localhost:{port}/") });
                        list.len() - 1
                    }
                };
                if !list[at].addresses.iter().any(|a| a == host) {
                    list[at].addresses.push(host.to_string());
                }
            }
            _ => {}
        }
    }
    for l in &mut list {
        l.exposed = l.addresses.iter().any(|a| !is_loopback(a));
        l.url = url_of(l.port, &l.addresses);
    }
    list.sort_by_key(|l| l.port);
    list
}

/// Parses `lsof -a -d cwd -F pn`: each process and its working folder.
pub fn parse_working_folders(text: &str) -> HashMap<u32, String> {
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

/// Parses `ps -o pid=,comm= -p …`: each process and the program it runs (a full path or a bare name).
pub fn parse_programs(text: &str) -> HashMap<u32, String> {
    text.lines()
        .filter_map(|line| {
            let line = line.trim_start();
            let (pid, program) = line.split_once(char::is_whitespace)?;
            Some((pid.parse().ok()?, program.trim().to_string()))
        })
        .collect()
}

/// Parts of the system and of apps, and coding agents: they listen on a port, but they are not
/// something a project serves that you would open in a browser. (The first group is the SwiftUI app's list.)
const NOT_A_SERVER: [&str; 29] = [
    "rapportd", "ControlCe", "ControlCenter", "sharingd", "AirPlayXPCHelper", "launchd", "mDNSResponder", "remoted", "identityservicesd", "WiFiAgent",
    "UserEventAgent", "netbiosd", "Spotify", "Dropbox", "Raycast", "figma_agent", "Adobe", "com.docker.backend", "Code Helper", "Cursor Helper", "Electron",
    "claude", "codex", "cursor-agent", "opencode", "gemini",
    // Browsers that tests and agents drive: their port is a remote control, not a page.
    "chrome-headless-shell", "Google Chrome for Testing", "chromedriver",
];

/// True for a program that is not a project's own server. `name` is the last part of its path.
pub fn not_a_server(name: &str) -> bool {
    NOT_A_SERVER.iter().any(|skip| name.starts_with(skip))
}

/// Programs of yours listening on a TCP port, with the folder each was started in.
/// Empty when `lsof` cannot be run.
pub fn scan() -> Vec<Listener> {
    let Ok(out) = util::run("/usr/sbin/lsof", &["-nP", "-iTCP", "-sTCP:LISTEN", "-F", "pcn"], None, 6) else { return Vec::new() };
    let mut listeners = parse_listeners(&out.stdout);
    if listeners.is_empty() {
        return listeners;
    }
    let mut pids: Vec<String> = listeners.iter().map(|l| l.pid.to_string()).collect();
    pids.sort();
    pids.dedup();
    let pids = pids.join(",");
    // `lsof` shortens names and shows a version number for some tools; `ps` has the real program.
    if let Ok(ps) = util::run("/bin/ps", &["-o", "pid=,comm=", "-p", &pids], None, 6) {
        let programs = parse_programs(&ps.stdout);
        for l in &mut listeners {
            if let Some(name) = programs.get(&l.pid).and_then(|p| p.rsplit('/').next()).filter(|n| !n.is_empty()) {
                l.command = name.to_string();
            }
        }
    }
    listeners.retain(|l| !not_a_server(&l.command));
    if listeners.is_empty() {
        return listeners;
    }
    if let Ok(cwd) = util::run("/usr/sbin/lsof", &["-a", "-d", "cwd", "-p", &pids, "-F", "pn"], None, 6) {
        let folders = parse_working_folders(&cwd.stdout);
        for l in &mut listeners {
            l.directory = folders.get(&l.pid).cloned();
        }
    }
    listeners.retain(|l| l.directory.is_some());
    listeners
}

/// The project a folder belongs to: the deepest project that contains it.
pub fn owner_of<'a>(directory: &str, projects: &'a [PathBuf]) -> Option<&'a PathBuf> {
    let dir = Path::new(directory);
    projects.iter().filter(|p| dir.starts_with(p)).max_by_key(|p| p.components().count())
}

/// Groups listeners by the project that owns each one.
pub fn by_project(listeners: &[Listener], projects: &[PathBuf]) -> HashMap<PathBuf, Vec<Listener>> {
    let mut map: HashMap<PathBuf, Vec<Listener>> = HashMap::new();
    for l in listeners {
        if let Some(owner) = l.directory.as_deref().and_then(|d| owner_of(d, projects)) {
            map.entry(owner.clone()).or_default().push(l.clone());
        }
    }
    map
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_listeners_and_merges_addresses() {
        let text = "p604\ncrapportd\nf10\nn*:60593\nf11\nn*:60593\np72557\ncnode\nf21\nn127.0.0.1:3330\nf22\nn[::1]:3330\nf23\nn127.0.0.1:9229\n";
        let list = parse_listeners(text);
        assert_eq!(list.len(), 3);
        assert_eq!((list[0].pid, list[0].port, list[0].command.as_str()), (72557, 3330, "node"));
        assert_eq!(list[0].addresses, ["127.0.0.1", "[::1]"]);
        assert!(!list[0].exposed);
        assert_eq!(list[0].url, "http://localhost:3330/");
        assert!(list[2].exposed);
    }

    #[test]
    fn a_server_bound_to_a_network_address_is_exposed_and_opens_there() {
        let list = parse_listeners("p9\ncnode\nn192.168.1.20:3000\np10\ncnode\nn100.64.0.2:5000\nn127.0.0.1:5000\np11\ncnode\nn[fd7a:115c::1]:4000\np12\ncnode\nn[::1]:6000\nn127.0.0.1:6000\n");
        let by_port = |p: u16| list.iter().find(|l| l.port == p).unwrap();
        assert!(by_port(3000).exposed, "a LAN address is reachable from the network");
        assert_eq!(by_port(3000).url, "http://192.168.1.20:3000/");
        assert!(by_port(5000).exposed, "a Tailscale address beside loopback is still reachable");
        assert_eq!(by_port(5000).url, "http://localhost:5000/");
        assert!(by_port(4000).exposed);
        assert_eq!(by_port(4000).url, "http://[fd7a:115c::1]:4000/");
        assert!(!by_port(6000).exposed, "loopback only, in both families");
        assert_eq!(by_port(6000).url, "http://localhost:6000/");
    }

    #[test]
    fn reads_working_folders() {
        let map = parse_working_folders("p72557\nfcwd\nn/Users/k/projects/active/jobbing\np1\nfcwd\nn/\n");
        assert_eq!(map[&72557], "/Users/k/projects/active/jobbing");
        assert_eq!(map[&1], "/");
    }

    #[test]
    fn agents_and_system_programs_are_not_servers() {
        let programs = parse_programs("92111 node\n86415 /Users/k/.local/share/claude/versions/2.1.355\n  604 /usr/libexec/rapportd\n44616 claude\n");
        assert_eq!(programs[&92111], "node");
        assert_eq!(programs[&604], "/usr/libexec/rapportd");
        for name in ["claude", "codex", "rapportd", "ControlCenter", "Code Helper (Plugin)", "chrome-headless-shell"] {
            assert!(not_a_server(name), "{name}");
        }
        for name in ["node", "python3.12", "next-server", "ruby", "bun"] {
            assert!(!not_a_server(name), "{name}");
        }
    }

    #[test]
    fn a_listener_belongs_to_the_deepest_project_that_contains_it() {
        let projects = vec![PathBuf::from("/p/shop"), PathBuf::from("/p/shop/packages/api"), PathBuf::from("/p/shop-admin")];
        assert_eq!(owner_of("/p/shop/packages/api/src", &projects), Some(&projects[1]));
        assert_eq!(owner_of("/p/shop/web", &projects), Some(&projects[0]));
        assert_eq!(owner_of("/p/shop-admin", &projects), Some(&projects[2]));
        assert_eq!(owner_of("/p/other", &projects), None);
        let mut l = parse_listeners("p9\ncnode\nn127.0.0.1:3000\n");
        l[0].directory = Some("/p/shop/web".into());
        assert_eq!(by_project(&l, &projects)[&projects[0]].len(), 1);
    }
}
