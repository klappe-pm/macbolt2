//! running: what is live on this Mac. One module, three command prefixes:
//! `running.` (local servers and agent processes), `containers.` (docker, podman, Apple container)
//! and `jobs.` (launchd background jobs). Ported from the SwiftUI app's System.swift and Discovery.swift.

use serde_json::Value;

mod common;
pub(crate) use common::redact as redact_secrets;
mod containers;
mod jobs;
mod procs;

/// The coding agents running now (the `agents` rows of `running.list`), for the agents domain to join with
/// its hook events. Empty when the process list could not be read.
pub fn agent_processes() -> Vec<Value> {
    procs::agent_rows().into_iter().filter_map(|p| serde_json::to_value(p).ok()).collect()
}

pub fn dispatch(cmd: &str, args: &Value) -> Option<anyhow::Result<Value>> {
    match cmd {
        "running.list" => Some(procs::list(args)),
        "running.get" => Some(procs::get(args)),
        "running.stop" => Some(procs::stop(args)),
        "running.open" => Some(procs::open(args)),
        "running.openFolder" => Some(procs::open_folder(args)),
        "running.openLog" => Some(procs::open_log(args)),

        "containers.list" => Some(containers::list(args)),
        "containers.get" => Some(containers::get(args)),
        "containers.logs" => Some(containers::logs(args)),
        "containers.start" => Some(containers::change(args, containers::Verb::Start)),
        "containers.stop" => Some(containers::change(args, containers::Verb::Stop)),
        "containers.restart" => Some(containers::change(args, containers::Verb::Restart)),
        "containers.open" => Some(containers::open(args)),
        "containers.startRuntime" => Some(containers::start_runtime(args)),

        "jobs.list" => Some(jobs::list(args)),
        "jobs.get" => Some(jobs::get(args)),
        "jobs.start" => Some(jobs::start(args)),
        "jobs.stop" => Some(jobs::stop(args)),
        "jobs.openLog" => Some(jobs::open_log(args)),
        "jobs.openFile" => Some(jobs::open_file(args)),
        "jobs.reveal" => Some(jobs::reveal(args)),
        _ => None,
    }
}
