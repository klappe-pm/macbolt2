//! containers.*: containers, images and compose projects from whichever runtime this Mac has
//! (Docker through OrbStack, Colima or Docker Desktop; Podman; Apple's `container`).
//! When none is installed or its engine is not running, the answer is `available: false` with the fix.

use super::common::{self, clip, DayCount, ProjectIndex};
use crate::util::{self, Preview};
use anyhow::{anyhow, Result};
use chrono::DateTime;
use serde::Serialize;
use serde_json::{json, Map, Value};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Engine {
    Docker,
    Podman,
    Apple,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Verb {
    Start,
    Stop,
    Restart,
}

#[derive(Debug, Clone)]
struct Runtime {
    engine: Engine,
    program: PathBuf,
    /// What the person calls it: "OrbStack", "Docker Desktop", "Podman", "Apple container".
    name: String,
    /// The command name as typed: "docker", "podman", "container".
    tool: &'static str,
    /// The fixed command that starts its engine.
    start_command: &'static str,
}

fn find_tool(name: &str) -> Option<PathBuf> {
    if let Some(p) = util::which(name) {
        return Some(p);
    }
    let home = util::home();
    [home.join(".docker/bin"), home.join(".orbstack/bin"), home.join(".rd/bin"), PathBuf::from("/Applications/Docker.app/Contents/Resources/bin")]
        .iter()
        .map(|dir| dir.join(name))
        .find(|p| p.is_file())
}

/// Every runtime installed here, in the order they are tried.
fn installed() -> Vec<Runtime> {
    let mut out = Vec::new();
    if let Some(program) = find_tool("docker") {
        let home = util::home();
        let (name, start_command) = if home.join(".orbstack").exists() || Path::new("/Applications/OrbStack.app").exists() {
            ("OrbStack", "open -a OrbStack")
        } else if util::has_tool("colima") {
            ("Colima", "colima start")
        } else if Path::new("/Applications/Docker.app").exists() {
            ("Docker Desktop", "open -a Docker")
        } else if home.join(".rd").exists() {
            ("Rancher Desktop", "open -a 'Rancher Desktop'")
        } else {
            ("Docker", "")
        };
        out.push(Runtime { engine: Engine::Docker, program, name: name.to_string(), tool: "docker", start_command });
    }
    if let Some(program) = find_tool("podman") {
        out.push(Runtime { engine: Engine::Podman, program, name: "Podman".to_string(), tool: "podman", start_command: "podman machine start" });
    }
    if let Some(program) = find_tool("container") {
        out.push(Runtime { engine: Engine::Apple, program, name: "Apple container".to_string(), tool: "container", start_command: "container system start" });
    }
    out
}

impl Runtime {
    fn run(&self, args: &[&str], timeout: u64) -> Result<util::Output> {
        util::run(&self.program.to_string_lossy(), args, None, timeout)
    }

    fn not_running(&self) -> (String, String) {
        let reason = match self.engine {
            Engine::Apple => "Apple container is installed, but its service is not started.".to_string(),
            Engine::Podman => "Podman is installed, but its machine is not running.".to_string(),
            Engine::Docker => format!("{} is installed, but its engine is not running.", self.name),
        };
        let fix = if self.start_command.is_empty() { "Start your Docker engine, then come back.".to_string() } else { self.start_command.to_string() };
        (reason, fix)
    }
}

#[derive(Debug, Clone, Serialize, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Container {
    /// The runtime's full id. Used in URLs and commands.
    pub id: String,
    pub short_id: String,
    pub name: String,
    pub image: String,
    /// "running", "exited", "paused", "created", "restarting", "dead" or "stopped".
    pub state: String,
    pub running: bool,
    /// The runtime's own words: "Up 2 hours", "Exited (1) 3 days ago".
    pub status: String,
    pub exit_code: Option<i64>,
    pub ports: String,
    pub host_ports: Vec<u16>,
    pub url: Option<String>,
    pub compose_project: Option<String>,
    pub compose_service: Option<String>,
    pub compose_dir: Option<String>,
    pub project: Option<String>,
    pub project_name: Option<String>,
    pub created: Option<String>,
    pub running_for: String,
    pub networks: String,
    pub size: String,
    pub engine: String,
}

fn text(v: Option<&Value>) -> String {
    match v {
        Some(Value::String(s)) => s.clone(),
        Some(Value::Array(a)) => a.iter().filter_map(|x| x.as_str()).collect::<Vec<_>>().join(","),
        Some(Value::Number(n)) => n.to_string(),
        Some(Value::Bool(b)) => b.to_string(),
        _ => String::new(),
    }
}

/// Docker prints labels as "a=1,b=2"; Podman as an object.
pub fn parse_labels(v: Option<&Value>) -> BTreeMap<String, String> {
    let mut map = BTreeMap::new();
    match v {
        Some(Value::String(s)) => {
            for pair in s.split(',') {
                if let Some((k, val)) = pair.split_once('=') {
                    map.insert(k.trim().to_string(), val.to_string());
                }
            }
        }
        Some(Value::Object(o)) => {
            for (k, val) in o {
                map.insert(k.clone(), val.as_str().map(|s| s.to_string()).unwrap_or_else(|| val.to_string()));
            }
        }
        _ => {}
    }
    map
}

/// Host ports from "0.0.0.0:5432->5432/tcp, [::]:5432->5432/tcp, 9000/tcp": only published ones count.
pub fn parse_host_ports(ports: &str) -> Vec<u16> {
    let mut out: Vec<u16> = Vec::new();
    for part in ports.split(',') {
        let Some((host, _)) = part.trim().split_once("->") else { continue };
        let Some(port) = host.rsplit(':').next() else { continue };
        let first = port.split('-').next().unwrap_or(port);
        if let Ok(p) = first.parse::<u16>() {
            if !out.contains(&p) {
                out.push(p);
            }
        }
    }
    out
}

/// "2026-12-20 10:11:12 +0100 CET" (docker) or RFC 3339 (podman) as an ISO time.
pub fn parse_created(text: &str) -> Option<String> {
    let text = text.trim();
    if let Ok(t) = DateTime::parse_from_rfc3339(text) {
        return Some(t.to_rfc3339_opts(chrono::SecondsFormat::Secs, false));
    }
    let head: Vec<&str> = text.split_whitespace().take(3).collect();
    if head.len() == 3 {
        if let Ok(t) = DateTime::parse_from_str(&head.join(" "), "%Y-%m-%d %H:%M:%S %z") {
            return Some(t.to_rfc3339_opts(chrono::SecondsFormat::Secs, false));
        }
    }
    None
}

/// "Exited (137) 2 hours ago" carries the exit code.
fn exit_code_of(status: &str) -> Option<i64> {
    let rest = status.strip_prefix("Exited (")?;
    rest.split(')').next()?.parse().ok()
}

fn state_of(state: &str, status: &str) -> String {
    let s = state.trim().to_lowercase();
    if !s.is_empty() {
        return s;
    }
    let lower = status.to_lowercase();
    if lower.starts_with("up") {
        if lower.contains("paused") { "paused" } else { "running" }.to_string()
    } else if lower.starts_with("exited") {
        "exited".to_string()
    } else if lower.starts_with("created") {
        "created".to_string()
    } else {
        "stopped".to_string()
    }
}

/// Parses `docker ps -a --no-trunc --format '{{json .}}'`: one JSON object per line.
/// Podman prints the same shape with a few fields as arrays or objects; both are accepted.
pub fn parse_docker_ps(text: &str, engine: &str, projects: &ProjectIndex) -> Vec<Container> {
    let mut out = Vec::new();
    for line in text.lines() {
        let Ok(v) = serde_json::from_str::<Value>(line.trim()) else { continue };
        let Some(o) = v.as_object() else { continue };
        let id = text_of(o, &["ID", "Id"]);
        if id.is_empty() {
            continue;
        }
        let labels = parse_labels(o.get("Labels"));
        let status = text_of(o, &["Status"]);
        let state = state_of(&text_of(o, &["State"]), &status);
        let ports = match o.get("Ports") {
            Some(Value::String(s)) => s.clone(),
            Some(Value::Array(a)) => a
                .iter()
                .filter_map(|p| {
                    let host = p.get("host_port").or_else(|| p.get("hostPort")).and_then(|x| x.as_u64())?;
                    let inner = p.get("container_port").or_else(|| p.get("containerPort")).and_then(|x| x.as_u64())?;
                    Some(format!("{host}->{inner}/{}", p.get("protocol").and_then(|x| x.as_str()).unwrap_or("tcp")))
                })
                .collect::<Vec<_>>()
                .join(", "),
            _ => String::new(),
        };
        let host_ports = parse_host_ports(&ports);
        let compose_dir = labels.get("com.docker.compose.project.working_dir").cloned();
        let project = compose_dir.as_deref().and_then(|d| projects.of(d));
        let running = state == "running";
        out.push(Container {
            short_id: id.chars().take(12).collect(),
            name: text_of(o, &["Names", "Name"]).split(',').next().unwrap_or("").trim_start_matches('/').to_string(),
            image: text_of(o, &["Image"]),
            running,
            exit_code: exit_code_of(&status),
            url: if running { host_ports.first().map(|p| format!("http://localhost:{p}")) } else { None },
            host_ports,
            ports,
            compose_project: labels.get("com.docker.compose.project").cloned(),
            compose_service: labels.get("com.docker.compose.service").cloned(),
            compose_dir,
            project_name: project.as_ref().map(|(_, n)| n.clone()),
            project: project.map(|(p, _)| p),
            created: parse_created(&text_of(o, &["CreatedAt", "Created"])),
            running_for: text_of(o, &["RunningFor"]),
            networks: text_of(o, &["Networks"]),
            size: text_of(o, &["Size"]),
            engine: engine.to_string(),
            state,
            status,
            id,
        });
    }
    out.sort_by(|a, b| (!a.running, a.name.to_lowercase()).cmp(&(!b.running, b.name.to_lowercase())));
    out
}

fn text_of(o: &Map<String, Value>, keys: &[&str]) -> String {
    keys.iter().map(|k| text(o.get(*k))).find(|s| !s.is_empty()).unwrap_or_default()
}

/// Parses Apple's `container list --all --format json`: one JSON array.
pub fn parse_apple_list(text: &str) -> Option<Vec<Container>> {
    let list: Vec<Value> = serde_json::from_str(text.trim()).ok()?;
    let mut out = Vec::new();
    for entry in &list {
        let config = entry.get("configuration");
        let id = config.and_then(|c| c.get("id")).or_else(|| entry.get("id")).and_then(|x| x.as_str()).unwrap_or("").to_string();
        if id.is_empty() {
            continue;
        }
        let status = entry.get("status").and_then(|x| x.as_str()).unwrap_or("").to_string();
        let running = status == "running";
        out.push(Container {
            short_id: id.chars().take(12).collect(),
            name: id.clone(),
            image: config.and_then(|c| c.get("image")).and_then(|i| i.get("reference")).and_then(|x| x.as_str()).unwrap_or("").to_string(),
            state: if status.is_empty() { "stopped".to_string() } else { status.clone() },
            running,
            status,
            networks: entry
                .get("networks")
                .and_then(|n| n.as_array())
                .map(|a| a.iter().filter_map(|n| n.get("address").and_then(|x| x.as_str())).collect::<Vec<_>>().join(","))
                .unwrap_or_default(),
            engine: "Apple container".to_string(),
            id,
            ..Default::default()
        });
    }
    out.sort_by(|a, b| (!a.running, a.name.to_lowercase()).cmp(&(!b.running, b.name.to_lowercase())));
    Some(out)
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Image {
    pub id: String,
    pub repository: String,
    pub tag: String,
    pub size: String,
    pub created: Option<String>,
    pub created_since: String,
    /// How many containers above were made from it.
    pub used_by: usize,
}

/// Parses `docker images --format '{{json .}}'`.
pub fn parse_docker_images(text: &str, containers: &[Container]) -> Vec<Image> {
    let mut out = Vec::new();
    for line in text.lines() {
        let Ok(v) = serde_json::from_str::<Value>(line.trim()) else { continue };
        let Some(o) = v.as_object() else { continue };
        let repository = text_of(o, &["Repository", "repository"]);
        let tag = text_of(o, &["Tag", "tag"]);
        let id = text_of(o, &["ID", "Id"]);
        if id.is_empty() {
            continue;
        }
        let full = format!("{repository}:{tag}");
        let used_by = containers.iter().filter(|c| c.image == full || c.image == repository || (!c.image.is_empty() && id.contains(&c.image))).count();
        out.push(Image {
            repository,
            tag,
            size: text_of(o, &["Size"]),
            created: parse_created(&text_of(o, &["CreatedAt"])),
            created_since: text_of(o, &["CreatedSince"]),
            used_by,
            id,
        });
    }
    out.sort_by(|a, b| (a.repository.to_lowercase(), a.tag.clone()).cmp(&(b.repository.to_lowercase(), b.tag.clone())));
    out
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ComposeProject {
    pub name: String,
    pub working_dir: Option<String>,
    pub working_dir_display: Option<String>,
    pub project: Option<String>,
    pub project_name: Option<String>,
    pub containers: usize,
    pub running: usize,
    pub services: Vec<String>,
}

/// Compose projects, worked out from the labels compose puts on its containers.
pub fn compose_projects(containers: &[Container]) -> Vec<ComposeProject> {
    let mut map: BTreeMap<String, ComposeProject> = BTreeMap::new();
    for c in containers {
        let Some(name) = c.compose_project.clone() else { continue };
        let entry = map.entry(name.clone()).or_insert_with(|| ComposeProject {
            name,
            working_dir: c.compose_dir.clone(),
            working_dir_display: c.compose_dir.as_deref().map(|d| util::tilde(Path::new(d))),
            project: c.project.clone(),
            project_name: c.project_name.clone(),
            containers: 0,
            running: 0,
            services: Vec::new(),
        });
        entry.containers += 1;
        if c.running {
            entry.running += 1;
        }
        if let Some(s) = &c.compose_service {
            if !entry.services.contains(s) {
                entry.services.push(s.clone());
            }
        }
    }
    map.into_values().collect()
}

enum State {
    Ready(Runtime, Vec<Container>),
    Missing { reason: String, fix: String, runtime: Option<String>, start_command: Option<&'static str> },
}

fn read_state(projects: &ProjectIndex) -> State {
    let runtimes = installed();
    if runtimes.is_empty() {
        return State::Missing {
            reason: "No container runtime is installed on this Mac (looked for docker, podman and container).".to_string(),
            fix: "brew install --cask orbstack".to_string(),
            runtime: None,
            start_command: None,
        };
    }
    for rt in &runtimes {
        let rows = match rt.engine {
            Engine::Docker | Engine::Podman => rt
                .run(&["ps", "-a", "--no-trunc", "--format", "{{json .}}"], 6)
                .ok()
                .filter(|o| o.ok)
                .map(|o| parse_docker_ps(&o.stdout, &rt.name, projects)),
            Engine::Apple => rt.run(&["list", "--all", "--format", "json"], 6).ok().filter(|o| o.ok).and_then(|o| parse_apple_list(&o.stdout)),
        };
        if let Some(rows) = rows {
            return State::Ready(rt.clone(), rows);
        }
    }
    let first = &runtimes[0];
    let (reason, fix) = first.not_running();
    State::Missing { reason, fix, runtime: Some(first.name.clone()), start_command: Some(first.start_command).filter(|s| !s.is_empty()) }
}

pub fn list(_args: &Value) -> Result<Value> {
    let projects = ProjectIndex::load();
    match read_state(&projects) {
        State::Missing { reason, fix, runtime, start_command } => Ok(json!({
            "available": false,
            "reason": reason,
            "fix": fix,
            "runtime": runtime,
            "canStartRuntime": start_command.is_some(),
            "containers": [],
            "images": [],
            "composeProjects": [],
            "counts": { "containers": 0, "running": 0, "images": 0, "composeProjects": 0 },
        })),
        State::Ready(rt, containers) => {
            let images = match rt.engine {
                Engine::Docker | Engine::Podman => rt.run(&["images", "--format", "{{json .}}"], 6).map(|o| parse_docker_images(&o.stdout, &containers)).unwrap_or_default(),
                Engine::Apple => Vec::new(),
            };
            let compose = compose_projects(&containers);
            let running = containers.iter().filter(|c| c.running).count();
            Ok(json!({
                "available": true,
                "runtime": rt.name,
                "tool": rt.tool,
                "canRestart": rt.engine != Engine::Apple,
                "counts": { "containers": containers.len(), "running": running, "images": images.len(), "composeProjects": compose.len() },
                "containers": containers,
                "images": images,
                "composeProjects": compose,
                "source": format!("{} ps -a", rt.tool),
            }))
        }
    }
}

/// An id or name is only accepted when it is plain and is in the list just read from the runtime.
fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 128
        && !id.starts_with('-')
        && !id.starts_with('.')
        && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '.' || c == '-')
}

fn pick<'a>(id: &str, containers: &'a [Container]) -> Option<&'a Container> {
    if !valid_id(id) {
        return None;
    }
    containers.iter().find(|c| c.id == id || c.name == id || c.short_id == id)
}

#[derive(Debug, Clone, Serialize, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Mount {
    pub kind: String,
    pub source: String,
    pub source_display: String,
    pub destination: String,
    pub read_only: bool,
    pub project: Option<String>,
    pub project_name: Option<String>,
}

#[derive(Debug, Clone, Serialize, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Network {
    pub name: String,
    pub ip: String,
    pub gateway: String,
    pub aliases: String,
}

#[derive(Debug, Clone, Serialize, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PortMap {
    pub container: String,
    pub host_ip: String,
    pub host_port: String,
}

#[derive(Debug, Clone, Serialize, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Inspect {
    pub image_id: String,
    pub started_at: Option<String>,
    pub finished_at: Option<String>,
    pub exit_code: Option<i64>,
    pub error: String,
    /// "healthy", "unhealthy", "starting", or empty when the image has no health check.
    pub health: String,
    pub restart_policy: String,
    pub restart_count: i64,
    pub command: String,
    pub entrypoint: String,
    pub working_dir: String,
    pub user: String,
    pub log_driver: String,
    pub mounts: Vec<Mount>,
    /// Variable names only. Values are dropped while parsing.
    pub env_names: Vec<String>,
    pub networks: Vec<Network>,
    pub ports: Vec<PortMap>,
    pub compose_files: String,
}

fn s(v: &Value, path: &[&str]) -> String {
    let mut cur = v;
    for key in path {
        match cur.get(*key) {
            Some(next) => cur = next,
            None => return String::new(),
        }
    }
    match cur {
        Value::String(x) => x.clone(),
        Value::Array(a) => a.iter().map(|x| x.as_str().map(|s| util::shell_quote(s)).unwrap_or_else(|| x.to_string())).collect::<Vec<_>>().join(" "),
        Value::Null => String::new(),
        other => other.to_string(),
    }
}

/// Docker's "0001-01-01T00:00:00Z" means "never".
fn real_time(text: &str) -> Option<String> {
    if text.is_empty() || text.starts_with("0001-") {
        return None;
    }
    DateTime::parse_from_rfc3339(text).ok().map(|t| t.to_rfc3339_opts(chrono::SecondsFormat::Secs, false))
}

/// Parses `docker inspect <id>`: a JSON array with one object.
pub fn parse_inspect(text: &str, projects: &ProjectIndex) -> Option<Inspect> {
    let parsed: Value = serde_json::from_str(text.trim()).ok()?;
    let v = parsed.as_array().and_then(|a| a.first()).or(Some(&parsed)).filter(|x| x.is_object())?;
    let mounts = v
        .get("Mounts")
        .and_then(|m| m.as_array())
        .map(|a| {
            a.iter()
                .map(|m| {
                    let source = s(m, &["Source"]);
                    let project = projects.of(&source);
                    Mount {
                        kind: s(m, &["Type"]),
                        source_display: util::tilde(Path::new(&source)),
                        destination: s(m, &["Destination"]),
                        read_only: m.get("RW").and_then(|x| x.as_bool()).map(|rw| !rw).unwrap_or(false),
                        project_name: project.as_ref().map(|(_, n)| n.clone()),
                        project: project.map(|(p, _)| p),
                        source,
                    }
                })
                .collect()
        })
        .unwrap_or_default();
    let env_names = v
        .get("Config")
        .and_then(|c| c.get("Env"))
        .and_then(|e| e.as_array())
        .map(|a| common::names_of_pairs(a.iter().filter_map(|x| x.as_str())))
        .unwrap_or_default();
    let networks = v
        .get("NetworkSettings")
        .and_then(|n| n.get("Networks"))
        .and_then(|n| n.as_object())
        .map(|o| {
            o.iter()
                .map(|(name, n)| Network { name: name.clone(), ip: s(n, &["IPAddress"]), gateway: s(n, &["Gateway"]), aliases: s(n, &["Aliases"]) })
                .collect()
        })
        .unwrap_or_default();
    let mut ports = Vec::new();
    if let Some(o) = v.get("NetworkSettings").and_then(|n| n.get("Ports")).and_then(|p| p.as_object()) {
        for (inner, binds) in o {
            match binds.as_array() {
                Some(list) if !list.is_empty() => {
                    for b in list {
                        ports.push(PortMap { container: inner.clone(), host_ip: s(b, &["HostIp"]), host_port: s(b, &["HostPort"]) });
                    }
                }
                _ => ports.push(PortMap { container: inner.clone(), ..Default::default() }),
            }
        }
    }
    Some(Inspect {
        image_id: s(v, &["Image"]),
        started_at: real_time(&s(v, &["State", "StartedAt"])),
        finished_at: real_time(&s(v, &["State", "FinishedAt"])),
        exit_code: v.get("State").and_then(|x| x.get("ExitCode")).and_then(|x| x.as_i64()),
        error: s(v, &["State", "Error"]),
        health: s(v, &["State", "Health", "Status"]),
        restart_policy: s(v, &["HostConfig", "RestartPolicy", "Name"]),
        restart_count: v.get("RestartCount").and_then(|x| x.as_i64()).unwrap_or(0),
        command: common::redact(&s(v, &["Config", "Cmd"])),
        entrypoint: common::redact(&s(v, &["Config", "Entrypoint"])),
        working_dir: s(v, &["Config", "WorkingDir"]),
        user: s(v, &["Config", "User"]),
        log_driver: s(v, &["HostConfig", "LogConfig", "Type"]),
        mounts,
        env_names,
        networks,
        ports,
        compose_files: s(v, &["Config", "Labels", "com.docker.compose.project.config_files"]),
    })
}

/// Output and error lines of `docker logs --timestamps`, put back in time order.
pub fn merge_logs(stdout: &str, stderr: &str) -> Vec<String> {
    let mut lines: Vec<&str> = stdout.lines().chain(stderr.lines()).filter(|l| !l.is_empty()).collect();
    let stamped = lines.iter().all(|l| l.len() > 20 && l.as_bytes()[4] == b'-' && l.as_bytes()[10] == b'T');
    if stamped {
        lines.sort_by_key(|l| l.split(' ').next().unwrap_or("").to_string());
    }
    lines.into_iter().map(|l| clip(&common::redact(l), 2000)).collect()
}

fn read_logs(rt: &Runtime, id: &str, tail: usize) -> (Vec<String>, Vec<DayCount>) {
    // Always read the last 2000 lines so the by-day counts cover more than the lines shown.
    let out = match rt.engine {
        Engine::Docker | Engine::Podman => rt.run(&["logs", "--timestamps", "--tail", "2000", id], 8),
        Engine::Apple => rt.run(&["logs", "-n", "2000", id], 8),
    };
    match out {
        Ok(o) => {
            let lines = merge_logs(&o.stdout, &o.stderr);
            let by_day = common::lines_by_day(&lines.join("\n"));
            let from = lines.len().saturating_sub(tail);
            (lines[from..].to_vec(), by_day)
        }
        Err(_) => (Vec::new(), Vec::new()),
    }
}

fn missing(reason: String, fix: String, runtime: Option<String>, can_start: bool) -> Value {
    json!({ "available": false, "found": false, "reason": reason, "fix": fix, "runtime": runtime, "canStartRuntime": can_start })
}

pub fn get(args: &Value) -> Result<Value> {
    let id: String = util::arg(args, "id")?;
    let projects = ProjectIndex::load();
    let (rt, containers) = match read_state(&projects) {
        State::Missing { reason, fix, runtime, start_command } => return Ok(missing(reason, fix, runtime, start_command.is_some())),
        State::Ready(rt, containers) => (rt, containers),
    };
    let Some(c) = pick(&id, &containers) else {
        return Ok(json!({ "available": true, "found": false, "id": id, "reason": "That container is not in the runtime's list any more." }));
    };
    let (inspect, (lines, by_day)) = rayon::join(
        || match rt.engine {
            Engine::Docker | Engine::Podman => rt.run(&["inspect", &c.id], 6).ok().and_then(|o| parse_inspect(&o.stdout, &projects)),
            Engine::Apple => None,
        },
        || read_logs(&rt, &c.id, 80),
    );
    let siblings: Vec<&Container> = containers.iter().filter(|o| o.id != c.id && c.compose_project.is_some() && o.compose_project == c.compose_project).collect();
    Ok(json!({
        "available": true,
        "found": true,
        "runtime": rt.name,
        "tool": rt.tool,
        "canRestart": rt.engine != Engine::Apple,
        "container": c,
        "inspect": inspect,
        "siblings": siblings,
        "logLines": lines,
        "logByDay": by_day,
        "sources": {
            "list": format!("{} ps -a", rt.tool),
            "inspect": format!("{} inspect {}", rt.tool, c.name),
            "logs": format!("{} logs --tail 80 {}", rt.tool, c.name),
        },
    }))
}

pub fn logs(args: &Value) -> Result<Value> {
    let id: String = util::arg(args, "id")?;
    let tail = util::arg_opt::<usize>(args, "tail").unwrap_or(200).clamp(10, 2000);
    let projects = ProjectIndex::load();
    let (rt, containers) = match read_state(&projects) {
        State::Missing { reason, fix, runtime, start_command } => return Ok(missing(reason, fix, runtime, start_command.is_some())),
        State::Ready(rt, containers) => (rt, containers),
    };
    let Some(c) = pick(&id, &containers) else {
        return Ok(json!({ "available": true, "found": false, "id": id, "lines": [], "byDay": [] }));
    };
    let (lines, by_day) = read_logs(&rt, &c.id, tail);
    Ok(json!({ "available": true, "found": true, "id": c.id, "name": c.name, "lines": lines, "byDay": by_day, "source": format!("{} logs --tail {tail} {}", rt.tool, c.name) }))
}

fn change_preview(tool: &str, verb: Verb, c: &Container) -> Preview {
    let place = c.compose_project.as_ref().map(|p| format!(" (compose project {p})")).unwrap_or_default();
    let (word, effect, destructive) = match verb {
        Verb::Start => ("start", format!("Starts the container {}{place}.", c.name), false),
        Verb::Stop => ("stop", format!("Stops the container {}{place}. Whatever it serves goes offline until it is started again.", c.name), true),
        Verb::Restart => ("restart", format!("Stops the container {}{place} and starts it again. It is offline for a moment.", c.name), true),
    };
    Preview { effect, command: util::shell_line(tool, &[word, &c.name]), cwd: None, destructive }
}

fn change_in(args: &Value, verb: Verb, tool: &str, engine: Engine, containers: &[Container]) -> Result<Option<(Value, Option<String>)>> {
    let id: String = util::arg(args, "id")?;
    let Some(c) = pick(&id, containers) else {
        return Err(anyhow!("That container is not in the runtime's list, so nothing was changed."));
    };
    if verb == Verb::Restart && engine == Engine::Apple {
        return Err(anyhow!("Apple container has no restart. Stop it, then start it."));
    }
    let preview = change_preview(tool, verb, c);
    if let Some(v) = util::guard(args, &preview) {
        return Ok(Some((v, None)));
    }
    Ok(Some((Value::Null, Some(c.name.clone()))))
}

pub fn change(args: &Value, verb: Verb) -> Result<Value> {
    util::arg::<String>(args, "id")?;
    let projects = ProjectIndex::load();
    let (rt, containers) = match read_state(&projects) {
        State::Missing { reason, fix, .. } => return Err(anyhow!("{reason} To fix it: {fix}")),
        State::Ready(rt, containers) => (rt, containers),
    };
    match change_in(args, verb, rt.tool, rt.engine, &containers)? {
        Some((v, None)) => Ok(v),
        Some((_, Some(name))) => {
            let word = match verb {
                Verb::Start => "start",
                Verb::Stop => "stop",
                Verb::Restart => "restart",
            };
            let out = rt.run(&[word, &name], 60)?;
            let past = match verb {
                Verb::Start => "Started",
                Verb::Stop => "Stopped",
                Verb::Restart => "Restarted",
            };
            let message = if out.ok { format!("{past} {name}") } else { format!("Could not {word} {name}") };
            Ok(util::done(&message, Some(&out)))
        }
        None => Err(anyhow!("nothing to do")),
    }
}

fn open_in(args: &Value, containers: &[Container]) -> Result<Value> {
    let id: String = util::arg(args, "id")?;
    let Some(c) = pick(&id, containers) else {
        return Err(anyhow!("That container is not in the runtime's list any more."));
    };
    let port = match util::arg_opt::<u16>(args, "port") {
        Some(want) => *c.host_ports.iter().find(|p| **p == want).ok_or_else(|| anyhow!("{} does not publish port {want}.", c.name))?,
        None => *c.host_ports.first().ok_or_else(|| anyhow!("{} does not publish a port, so there is nothing to open.", c.name))?,
    };
    // The address is built here from the port the runtime reported, never taken from the page.
    let url = format!("http://localhost:{port}");
    let preview = Preview { effect: format!("Opens {url} in your browser."), command: util::shell_line("open", &[&url]), cwd: None, destructive: false };
    if let Some(v) = util::guard(args, &preview) {
        return Ok(v);
    }
    let out = util::open_with(&url, None)?;
    Ok(util::done(&format!("Opened {url}"), Some(&out)))
}

/// Opens a container's first published port in the browser.
pub fn open(args: &Value) -> Result<Value> {
    util::arg::<String>(args, "id")?;
    let projects = ProjectIndex::load();
    match read_state(&projects) {
        State::Missing { reason, fix, .. } => Err(anyhow!("{reason} To fix it: {fix}")),
        State::Ready(_, containers) => open_in(args, &containers),
    }
}

/// Opens a terminal that runs the runtime's own start command. Only the fixed commands above are ever used.
pub fn start_runtime(args: &Value) -> Result<Value> {
    let projects = ProjectIndex::load();
    let command = match read_state(&projects) {
        State::Ready(rt, _) => return Ok(json!({ "done": true, "ok": true, "message": format!("{} is already running", rt.name) })),
        State::Missing { start_command: Some(cmd), .. } => cmd,
        State::Missing { reason, fix, .. } => return Err(anyhow!("{reason} To fix it: {fix}")),
    };
    let home = util::home();
    let preview = util::terminal_preview(&home, Some(command));
    if let Some(v) = util::guard(args, &preview) {
        return Ok(v);
    }
    let out = util::open_in_terminal(&home, Some(command), "containers")?;
    Ok(util::done(&format!("Opened a terminal running: {command}"), Some(&out)))
}

#[cfg(test)]
mod tests {
    use super::*;

    const PS: &str = r#"{"Command":"\"docker-entrypoint.s…\"","CreatedAt":"2026-12-20 10:11:12 +0100 CET","ID":"3f1c2d9a7b6e5f4a3b2c1d0e9f8a7b6c5d4e3f2a1b0c9d8e7f6a5b4c3d2e1f0a","Image":"postgres:16","Labels":"com.docker.compose.project=speakr,com.docker.compose.service=db,com.docker.compose.project.working_dir=/p/speakr,com.docker.compose.project.config_files=/p/speakr/docker-compose.yml","LocalVolumes":"1","Mounts":"speakr_pgdata","Names":"speakr-db-1","Networks":"speakr_default","Ports":"0.0.0.0:5432->5432/tcp, [::]:5432->5432/tcp","RunningFor":"4 days ago","Size":"0B","State":"running","Status":"Up 27 hours"}
{"Command":"\"node server.js\"","CreatedAt":"2026-12-20 10:11:13 +0100 CET","ID":"aa11bb22cc33dd44ee55ff6677889900aa11bb22cc33dd44ee55ff6677889900","Image":"speakr-app","Labels":"com.docker.compose.project=speakr,com.docker.compose.service=app,com.docker.compose.project.working_dir=/p/speakr","Names":"speakr-app-1","Networks":"speakr_default","Ports":"0.0.0.0:8899->3000/tcp, 9229/tcp","RunningFor":"4 days ago","Size":"0B","State":"exited","Status":"Exited (137) 2 hours ago"}
not json
{"ID":"0123456789abcdef","Image":"redis:7","Labels":"","Names":"scratch","Ports":"","State":"created","Status":"Created"}
"#;

    fn projects() -> ProjectIndex {
        ProjectIndex::from_paths(&["/p/speakr"])
    }

    #[test]
    fn parses_docker_ps_lines() {
        let rows = parse_docker_ps(PS, "OrbStack", &projects());
        assert_eq!(rows.len(), 3);
        let db = &rows[0];
        assert_eq!(db.name, "speakr-db-1");
        assert!(db.running);
        assert_eq!(db.short_id, "3f1c2d9a7b6e");
        assert_eq!(db.host_ports, vec![5432]);
        assert_eq!(db.url.as_deref(), Some("http://localhost:5432"));
        assert_eq!(db.compose_project.as_deref(), Some("speakr"));
        assert_eq!(db.compose_service.as_deref(), Some("db"));
        assert_eq!(db.project.as_deref(), Some("/p/speakr"));
        assert_eq!(db.project_name.as_deref(), Some("speakr"));
        assert_eq!(db.created.as_deref(), Some("2026-12-20T10:11:12+01:00"));
        let app = rows.iter().find(|c| c.name == "speakr-app-1").unwrap();
        assert_eq!(app.state, "exited");
        assert_eq!(app.exit_code, Some(137));
        assert_eq!(app.host_ports, vec![8899]);
        assert_eq!(app.url, None);
        let scratch = rows.iter().find(|c| c.name == "scratch").unwrap();
        assert_eq!(scratch.project, None);
        assert_eq!(scratch.compose_project, None);
    }

    #[test]
    fn accepts_podman_shapes() {
        let line = r#"{"Id":"abc123def456abc123","Image":"docker.io/library/nginx:latest","Names":["web"],"Labels":{"com.docker.compose.project":"site"},"Ports":[{"host_ip":"","container_port":80,"host_port":8080,"range":1,"protocol":"tcp"}],"State":"running","Status":"Up 2 minutes","CreatedAt":"2026-12-24T09:00:00+01:00"}"#;
        let rows = parse_docker_ps(line, "Podman", &projects());
        assert_eq!(rows[0].name, "web");
        assert_eq!(rows[0].host_ports, vec![8080]);
        assert_eq!(rows[0].compose_project.as_deref(), Some("site"));
        assert_eq!(rows[0].created.as_deref(), Some("2026-12-24T09:00:00+01:00"));
    }

    #[test]
    fn parses_host_ports() {
        assert_eq!(parse_host_ports("0.0.0.0:5432->5432/tcp, :::5432->5432/tcp"), vec![5432]);
        assert_eq!(parse_host_ports("127.0.0.1:8000-8001->8000-8001/tcp, 9000/tcp"), vec![8000]);
        assert!(parse_host_ports("5432/tcp").is_empty());
        assert!(parse_host_ports("").is_empty());
    }

    #[test]
    fn groups_compose_projects_and_counts_image_use() {
        let rows = parse_docker_ps(PS, "OrbStack", &projects());
        let compose = compose_projects(&rows);
        assert_eq!(compose.len(), 1);
        assert_eq!(compose[0].name, "speakr");
        assert_eq!((compose[0].containers, compose[0].running), (2, 1));
        assert_eq!(compose[0].project.as_deref(), Some("/p/speakr"));
        let images = parse_docker_images(
            "{\"CreatedAt\":\"2026-11-01 08:00:00 +0000 UTC\",\"CreatedSince\":\"7 weeks ago\",\"ID\":\"sha256:111\",\"Repository\":\"postgres\",\"Size\":\"438MB\",\"Tag\":\"16\"}\n{\"ID\":\"sha256:222\",\"Repository\":\"busybox\",\"Size\":\"4MB\",\"Tag\":\"latest\",\"CreatedSince\":\"2 years ago\"}\n",
            &rows,
        );
        assert_eq!(images.len(), 2);
        assert_eq!(images[1].repository, "postgres");
        assert_eq!(images[1].used_by, 1);
        assert_eq!(images[0].used_by, 0);
        assert_eq!(images[1].created.as_deref(), Some("2026-11-01T08:00:00+00:00"));
    }

    #[test]
    fn parses_apple_container_list() {
        let text = r#"[{"status":"running","configuration":{"id":"web","image":{"reference":"docker.io/library/nginx:latest"}},"networks":[{"address":"192.168.64.3/24"}]},{"status":"stopped","configuration":{"id":"db","image":{"reference":"postgres:16"}}}]"#;
        let rows = parse_apple_list(text).unwrap();
        assert_eq!(rows.iter().map(|c| (c.name.as_str(), c.running)).collect::<Vec<_>>(), vec![("web", true), ("db", false)]);
        assert_eq!(rows[0].networks, "192.168.64.3/24");
        assert!(parse_apple_list("Error: XPC connection error").is_none());
        assert_eq!(parse_apple_list("[]").unwrap().len(), 0);
    }

    const INSPECT: &str = r#"[{"Id":"3f1c","Created":"2026-12-20T09:11:12.123456789Z","Image":"sha256:abcd","RestartCount":2,
      "State":{"Status":"running","Running":true,"ExitCode":0,"Error":"","StartedAt":"2026-12-23T08:00:00.5Z","FinishedAt":"0001-01-01T00:00:00Z","Health":{"Status":"healthy"}},
      "HostConfig":{"RestartPolicy":{"Name":"unless-stopped","MaximumRetryCount":0},"LogConfig":{"Type":"json-file"}},
      "Mounts":[{"Type":"bind","Source":"/p/speakr/data","Destination":"/data","RW":true},{"Type":"volume","Name":"pg","Source":"/var/lib/docker/volumes/pg/_data","Destination":"/var/lib/postgresql/data","RW":false}],
      "Config":{"User":"postgres","Env":["POSTGRES_PASSWORD=hunter2","PATH=/usr/local/bin:/usr/bin","PGDATA=/var/lib/postgresql/data"],"Cmd":["postgres","-c","max_connections=200"],"Entrypoint":["docker-entrypoint.sh"],"WorkingDir":"/","Labels":{"com.docker.compose.project.config_files":"/p/speakr/docker-compose.yml"}},
      "NetworkSettings":{"Ports":{"5432/tcp":[{"HostIp":"0.0.0.0","HostPort":"5432"}],"9000/tcp":null},"Networks":{"speakr_default":{"IPAddress":"172.18.0.2","Gateway":"172.18.0.1","Aliases":["db","speakr-db-1"]}}}}]"#;

    #[test]
    fn parses_inspect_without_env_values() {
        let d = parse_inspect(INSPECT, &projects()).unwrap();
        assert_eq!(d.env_names, vec!["PATH", "PGDATA", "POSTGRES_PASSWORD"]);
        let json = serde_json::to_string(&d).unwrap();
        assert!(!json.contains("hunter2"));
        assert_eq!(d.health, "healthy");
        assert_eq!(d.restart_policy, "unless-stopped");
        assert_eq!(d.restart_count, 2);
        assert_eq!(d.started_at.as_deref(), Some("2026-12-23T08:00:00+00:00"));
        assert_eq!(d.finished_at, None);
        assert_eq!(d.command, "postgres -c max_connections=200");
        assert_eq!(d.mounts.len(), 2);
        assert_eq!(d.mounts[0].project.as_deref(), Some("/p/speakr"));
        assert!(d.mounts[1].read_only);
        assert_eq!(d.networks[0], Network { name: "speakr_default".into(), ip: "172.18.0.2".into(), gateway: "172.18.0.1".into(), aliases: "db speakr-db-1".into() });
        assert_eq!(d.ports.len(), 2);
        assert_eq!(d.ports[0], PortMap { container: "5432/tcp".into(), host_ip: "0.0.0.0".into(), host_port: "5432".into() });
        assert_eq!(d.compose_files, "/p/speakr/docker-compose.yml");
        assert!(parse_inspect("Error: No such object", &projects()).is_none());
    }

    #[test]
    fn puts_log_streams_back_in_order() {
        let lines = merge_logs("2026-12-24T10:00:00.000000001Z ready\n2026-12-24T10:00:02.000000001Z request\n", "2026-12-24T10:00:01.000000001Z warning\n");
        assert_eq!(lines.iter().map(|l| l.split(' ').nth(1).unwrap()).collect::<Vec<_>>(), vec!["ready", "warning", "request"]);
        assert_eq!(common::lines_by_day(&lines.join("\n")), vec![DayCount { day: "2026-12-24".into(), lines: 3 }]);
        // Lines without a time stay in the order they came.
        assert_eq!(merge_logs("b\na\n", "c\n"), vec!["b", "a", "c"]);
        assert_eq!(merge_logs("db postgres://me:hunter2@db/x\n", ""), vec!["db postgres://me:(hidden)@db/x"]);
    }

    #[test]
    fn changes_preview_first_and_only_touch_listed_containers() {
        let rows = parse_docker_ps(PS, "OrbStack", &projects());
        let (v, run) = change_in(&json!({ "id": "speakr-db-1" }), Verb::Stop, "docker", Engine::Docker, &rows).unwrap().unwrap();
        assert!(run.is_none());
        assert_eq!(v["preview"]["command"], "docker stop speakr-db-1");
        assert_eq!(v["preview"]["destructive"], true);
        let (v, _) = change_in(&json!({ "id": "aa11bb22cc33" }), Verb::Start, "docker", Engine::Docker, &rows).unwrap().unwrap();
        assert_eq!(v["preview"]["command"], "docker start speakr-app-1");
        assert_eq!(v["preview"]["destructive"], false);
        assert!(change_in(&json!({ "id": "unknown" }), Verb::Stop, "docker", Engine::Docker, &rows).is_err());
        assert!(change_in(&json!({ "id": "--all" }), Verb::Stop, "docker", Engine::Docker, &rows).is_err());
        assert!(change_in(&json!({ "id": "speakr-db-1; rm -rf /" }), Verb::Stop, "docker", Engine::Docker, &rows).is_err());
        assert!(change_in(&json!({ "id": "speakr-db-1" }), Verb::Restart, "container", Engine::Apple, &rows).is_err());
        let v = open_in(&json!({ "id": "speakr-db-1", "context": {} }), &rows).unwrap();
        assert_eq!(v["preview"]["command"], "open http://localhost:5432");
        assert!(open_in(&json!({ "id": "scratch" }), &rows).is_err());
        assert!(open_in(&json!({ "id": "speakr-db-1", "port": 22 }), &rows).is_err());
    }
}
