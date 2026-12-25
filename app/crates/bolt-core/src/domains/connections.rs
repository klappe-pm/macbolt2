//! connections: the accounts this Mac is signed in to, and the services its projects ship to.
//! Owns the prefixes `accounts.`, `vercel.`, `supabase.` and `dns.`.
//!
//! Everything here is honest about sign-in state and never returns a secret: keys live in the
//! Keychain, provider answers are cut down to a fixed list of fields before they are cached or returned.

mod accounts;
mod dns;
mod http;
mod links;
mod providers;
mod supabase;
mod vercel;

use crate::util;
use serde_json::{json, Value};

pub fn dispatch(cmd: &str, args: &Value) -> Option<anyhow::Result<Value>> {
    match cmd.split('.').next().unwrap_or("") {
        "accounts" => accounts::dispatch(cmd, args),
        "vercel" => vercel::dispatch(cmd, args),
        "supabase" => supabase::dispatch(cmd, args),
        "dns" => dns::dispatch(cmd, args),
        _ => None,
    }
}

/// How long a provider answer is reused before it is read again.
pub(crate) const CACHE_SECS: i64 = 300;

fn cache_path(name: &str) -> std::path::PathBuf {
    util::data_dir().join("cache").join(format!("{name}.json"))
}

/// A cached answer no older than `max_age_secs`, with `cachedAt` set to when it was read.
pub(crate) fn cache_read(name: &str, max_age_secs: i64) -> Option<Value> {
    let v: Value = util::read_json(&cache_path(name)).ok()?;
    let saved = chrono::DateTime::parse_from_rfc3339(v.get("savedAt")?.as_str()?).ok()?;
    let age = chrono::Utc::now().signed_duration_since(saved.with_timezone(&chrono::Utc)).num_seconds();
    if !(0..=max_age_secs).contains(&age) {
        return None;
    }
    let mut data = v.get("data")?.clone();
    if let Some(obj) = data.as_object_mut() {
        obj.insert("cachedAt".into(), json!(saved.to_rfc3339_opts(chrono::SecondsFormat::Secs, true)));
    }
    Some(data)
}

/// Saves an answer that has already been cut down to safe fields. Never pass a raw provider response.
pub(crate) fn cache_write(name: &str, data: &Value) {
    let body = json!({ "savedAt": now_iso(), "data": data });
    if let Ok(bytes) = serde_json::to_vec(&body) {
        let _ = util::write_private(&cache_path(name), &bytes);
    }
}

pub(crate) fn cache_clear(name: &str) {
    let _ = std::fs::remove_file(cache_path(name));
}

pub(crate) fn now_iso() -> String {
    chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, true)
}

/// Milliseconds since 1970 (what Vercel sends) as an ISO date.
pub(crate) fn ms_to_iso(ms: i64) -> Option<String> {
    chrono::DateTime::from_timestamp_millis(ms).map(|d| d.to_rfc3339_opts(chrono::SecondsFormat::Secs, true))
}

pub(crate) fn iso_of(v: Option<&Value>) -> Option<String> {
    match v? {
        Value::Number(n) => ms_to_iso(n.as_i64()?),
        Value::String(s) if !s.is_empty() => Some(s.clone()),
        _ => None,
    }
}

pub(crate) fn str_of(v: &Value, key: &str) -> Option<String> {
    v.get(key).and_then(|x| x.as_str()).filter(|s| !s.is_empty()).map(|s| s.to_string())
}

/// The last non-empty lines a tool printed, without update notices, for an error message.
pub(crate) fn tool_message(out: &util::Output) -> String {
    let text = if out.stderr.trim().is_empty() { &out.stdout } else { &out.stderr };
    let lines: Vec<&str> = text
        .lines()
        .map(|l| l.trim())
        .filter(|l| !l.is_empty() && !l.starts_with('<') && !l.contains("new version of") && !l.contains("recommend updating"))
        .collect();
    let tail = lines.iter().rev().take(2).rev().cloned().collect::<Vec<_>>().join(" ");
    tail.chars().take(300).collect()
}

/// `{"available": false, ...}`: the tool is missing or signed out. A state, not an error.
pub(crate) fn unavailable(reason: &str, fix: &str) -> Value {
    json!({ "available": false, "reason": reason, "fix": fix })
}

pub(crate) fn name_of(path: &std::path::Path) -> String {
    path.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default()
}


#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cache_round_trips_and_expires() {
        let _g = crate::util::test_lock();
        let dir = tempfile::tempdir().unwrap();
        std::env::set_var("BOLT_DATA_DIR", dir.path());
        cache_write("t", &json!({ "rows": [1, 2] }));
        let got = cache_read("t", 60).unwrap();
        assert_eq!(got["rows"][1], 2);
        assert!(got["cachedAt"].is_string());
        assert!(cache_read("t", -1).is_none());
        cache_clear("t");
        assert!(cache_read("t", 60).is_none());
        std::env::remove_var("BOLT_DATA_DIR");
    }

    #[test]
    fn converts_vercel_times() {
        assert_eq!(ms_to_iso(1_700_000_000_000).unwrap(), "2023-11-14T22:13:20Z");
    }

    #[test]
    fn dispatch_ignores_other_domains() {
        assert!(dispatch("projects.list", &json!({})).is_none());
        assert!(dispatch("accounts.nope", &json!({})).is_none());
    }
}
