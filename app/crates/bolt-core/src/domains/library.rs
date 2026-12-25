//! library: the operator's saved commands (`commands.*`) and MacBolt's own settings (`settings.*`).
//!
//! Both read and write the files the SwiftUI app uses, in `util::data_dir()`:
//! `commands.json` (a tree of groups and commands) and `settings.json`. Usage counts live in
//! `command-usage.json`, which only this app writes.

mod commands;
mod settings;
mod template;

use serde_json::Value;

pub fn dispatch(cmd: &str, args: &Value) -> Option<anyhow::Result<Value>> {
    match cmd {
        "commands.list" => Some(commands::list(args)),
        "commands.get" => Some(commands::get(args)),
        "commands.runs" => Some(commands::runs(args)),
        "commands.run" => Some(commands::run(args)),
        "commands.save" => Some(commands::save(args)),
        "commands.delete" => Some(commands::delete(args)),
        "commands.import" => Some(commands::import(args)),
        "settings.get" => Some(settings::get(args)),
        "settings.tools" => Some(settings::tools_list(args)),
        "settings.save" => Some(settings::save(args)),
        "settings.addRoot" => Some(settings::add_root(args)),
        "settings.removeRoot" => Some(settings::remove_root(args)),
        "settings.clearCache" => Some(settings::clear_cache(args)),
        "settings.openDoc" => Some(settings::open_doc(args)),
        "settings.tool" => Some(settings::tool(args)),
        "settings.app" => Some(settings::app(args)),
        "settings.update" => Some(settings::update(args)),
        "settings.runUpdate" => Some(settings::run_update(args)),
        _ => None,
    }
}
