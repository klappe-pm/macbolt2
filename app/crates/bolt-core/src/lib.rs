//! MacBolt core. Every screen asks for data with one call: `dispatch("domain.command", args)`.
//! Domains live in `domains/`; each owns its commands. Nothing here depends on the UI.

pub mod domains;
pub mod util;

use serde_json::Value;

/// Runs one command and returns JSON. Unknown commands are an error, never a silent empty result.
pub fn dispatch(cmd: &str, args: Value) -> anyhow::Result<Value> {
    #[cfg(not(test))]
    util::secure_data_dir();
    for handler in domains::HANDLERS {
        if let Some(result) = handler(cmd, &args) {
            return result;
        }
    }
    anyhow::bail!("unknown command: {cmd}")
}
