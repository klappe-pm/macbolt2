//! One module per domain. Each exposes `dispatch(cmd, args) -> Option<Result<Value>>` and returns
//! `None` for commands it does not own. This file is owned by the foundation.

pub mod projects;
pub mod running;
pub mod changes;
pub mod sessions;
pub mod config;
pub mod usage;
pub mod spaces;
pub mod connections;
pub mod planning;
pub mod designsystem;
pub mod library;
pub mod overview;
pub mod workspaces;
pub mod views;
pub mod agents;
pub mod reports;
pub mod deps;
pub mod inspect;
pub mod updates;
pub mod configstore;

use serde_json::Value;

/// The folder a source setting resolves to right now, blank or not. Settings shows it beside the field.
pub fn source_in_use(key: &str) -> Option<std::path::PathBuf> {
    match key {
        "agentRuntimeConfig" => config::source_root(),
        "stratarcRoot" => config::engine_root(),
        "modelPricesDir" => Some(usage::prices_dir()),
        _ => None,
    }
}

pub type Handler = fn(&str, &Value) -> Option<anyhow::Result<Value>>;

pub const HANDLERS: &[Handler] = &[
    projects::dispatch,
    running::dispatch,
    changes::dispatch,
    sessions::dispatch,
    config::dispatch,
    usage::dispatch,
    spaces::dispatch,
    connections::dispatch,
    planning::dispatch,
    designsystem::dispatch,
    library::dispatch,
    overview::dispatch,
    workspaces::dispatch,
    views::dispatch,
    agents::dispatch,
    reports::dispatch,
    deps::dispatch,
    inspect::dispatch,
    updates::dispatch,
    configstore::dispatch,
];
