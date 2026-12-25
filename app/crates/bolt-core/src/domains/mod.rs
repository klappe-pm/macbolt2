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

use serde_json::Value;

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
];
