//! What the operator has put aside: a notice dismissed for good or snoozed until a time. Kept by
//! notice id in `ui/dismissed.json`, so the same thing does not come back on the next read.

use crate::util::{self, Preview};
use anyhow::{anyhow, bail, Result};
use chrono::{DateTime, Duration, Local};
use serde_json::{json, Map, Value};
use std::collections::HashMap;
use std::path::PathBuf;

/// A snooze may be this long at most: a year, in hours.
const MAX_HOURS: i64 = 24 * 366;

/// One put-aside notice.
#[derive(Clone, Debug, PartialEq)]
pub struct Entry {
    /// When it was put aside, ISO 8601.
    pub at: String,
    /// When it comes back, ISO 8601; `None` means for good.
    pub until: Option<String>,
}

pub fn file() -> PathBuf {
    util::data_dir().join("ui").join("dismissed.json")
}

fn read() -> Map<String, Value> {
    util::read_json::<Value>(&file()).ok().and_then(|v| v.as_object().cloned()).unwrap_or_default()
}

fn write(map: &Map<String, Value>) -> Result<()> {
    let mut text = serde_json::to_string_pretty(map)?;
    text.push('\n');
    util::write_private(&file(), text.as_bytes())
}

fn entry_of(v: &Value) -> Option<Entry> {
    let at = v.get("at")?.as_str()?.to_string();
    let until = v.get("until").and_then(|u| u.as_str()).map(str::to_string);
    Some(Entry { at, until })
}

fn still_holds(e: &Entry, now: DateTime<Local>) -> bool {
    match &e.until {
        None => true,
        Some(until) => DateTime::parse_from_rfc3339(until).map(|u| u.with_timezone(&Local) > now).unwrap_or(false),
    }
}

/// Everything put aside that still holds now: dismissed for good, or snoozed until a time still ahead.
pub fn active(now: DateTime<Local>) -> HashMap<String, Entry> {
    read().iter().filter_map(|(id, v)| entry_of(v).filter(|e| still_holds(e, now)).map(|e| (id.clone(), e))).collect()
}

fn id_arg(args: &Value) -> Result<String> {
    let id: String = util::arg(args, "id")?;
    let id = id.trim().to_string();
    if id.is_empty() || id.chars().count() > 400 || id.chars().any(|c| c.is_control()) {
        bail!("id must name one notice, such as pull:owner/repo#12.");
    }
    Ok(id)
}

fn iso(t: DateTime<Local>) -> String {
    t.to_rfc3339_opts(chrono::SecondsFormat::Secs, true)
}

/// `overview.dismiss { id, hours? }`: hides a notice for good, or until `hours` from now.
pub fn dismiss(args: &Value) -> Result<Value> {
    let id = id_arg(args)?;
    let hours = match args.get("hours") {
        None | Some(Value::Null) => None,
        Some(v) => {
            let h = v.as_f64().filter(|h| h.is_finite() && *h >= 1.0 && *h <= MAX_HOURS as f64).ok_or_else(|| anyhow!("hours must be a number from 1 to {MAX_HOURS}."))?;
            Some(h)
        }
    };
    let now = Local::now();
    let until = hours.map(|h| now + Duration::minutes((h * 60.0).round() as i64));
    let effect = match until {
        Some(u) => format!("Hides \"{id}\" from Needs you until {}. It comes back by itself; nothing else is touched.", u.format("%-d %b %H:%M")),
        None => format!("Hides \"{id}\" from Needs you for good. It stays on the Dismissed tab, where it can be brought back; nothing else is touched."),
    };
    let preview = Preview { effect, command: format!("write {}", util::tilde(&file())), cwd: None, destructive: false };
    if let Some(answer) = util::guard(args, &preview) {
        return Ok(answer);
    }
    let mut map = read();
    // Snoozes that have run out are not worth keeping.
    map.retain(|_, v| entry_of(v).map(|e| still_holds(&e, now)).unwrap_or(false));
    map.insert(id.clone(), json!({ "at": iso(now), "until": until.map(iso) }));
    write(&map)?;
    Ok(util::done(&match until { Some(u) => format!("Snoozed until {}", u.format("%-d %b %H:%M")), None => "Dismissed".to_string() }, None))
}

/// `overview.undismiss { id }`: brings a notice back.
pub fn undismiss(args: &Value) -> Result<Value> {
    let id = id_arg(args)?;
    let preview = Preview {
        effect: format!("Brings \"{id}\" back to Needs you. Nothing else is touched."),
        command: format!("write {}", util::tilde(&file())),
        cwd: None,
        destructive: false,
    };
    if let Some(answer) = util::guard(args, &preview) {
        return Ok(answer);
    }
    let mut map = read();
    if map.remove(&id).is_none() {
        return Ok(util::done("It was not dismissed", None));
    }
    write(&map)?;
    Ok(util::done("Brought back", None))
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Env {
        data: Option<String>,
        dry: Option<String>,
        _dir: tempfile::TempDir,
    }

    impl Env {
        fn new() -> Env {
            let dir = tempfile::tempdir().unwrap();
            let data = std::env::var("BOLT_DATA_DIR").ok();
            let dry = std::env::var("BOLT_DRY_RUN").ok();
            std::env::set_var("BOLT_DATA_DIR", dir.path());
            std::env::remove_var("BOLT_DRY_RUN");
            Env { data, dry, _dir: dir }
        }
    }

    impl Drop for Env {
        fn drop(&mut self) {
            match &self.data {
                Some(v) => std::env::set_var("BOLT_DATA_DIR", v),
                None => std::env::remove_var("BOLT_DATA_DIR"),
            }
            if let Some(v) = &self.dry {
                std::env::set_var("BOLT_DRY_RUN", v);
            }
        }
    }

    #[test]
    fn dismiss_previews_then_writes_and_a_snooze_runs_out() {
        let _lock = util::test_lock();
        let _env = Env::new();
        let now = Local::now();

        let v = dismiss(&json!({ "id": "repo-behind:/p/a" })).unwrap();
        assert_eq!(v["preview"]["destructive"], false);
        assert!(v["preview"]["effect"].as_str().unwrap().contains("for good"));
        assert!(!file().exists(), "a preview writes nothing");

        assert_eq!(dismiss(&json!({ "id": "repo-behind:/p/a", "confirm": true })).unwrap()["done"], true);
        let v = dismiss(&json!({ "id": "pull:o/r#1", "hours": 24, "confirm": true })).unwrap();
        assert_eq!(v["done"], true);
        let active = active(now);
        assert_eq!(active.len(), 2, "{active:?}");
        assert_eq!(active["repo-behind:/p/a"].until, None);
        assert!(active["pull:o/r#1"].until.is_some());

        // Two days on, the snooze has run out and the dismissal still holds.
        let later = active_at(now + Duration::days(2));
        assert_eq!(later.keys().collect::<Vec<_>>(), vec!["repo-behind:/p/a"]);

        // Bringing one back removes it; a second time is not an error.
        assert_eq!(undismiss(&json!({ "id": "repo-behind:/p/a" })).unwrap()["preview"]["destructive"], false);
        assert_eq!(undismiss(&json!({ "id": "repo-behind:/p/a", "confirm": true })).unwrap()["done"], true);
        assert!(!active_at(now).contains_key("repo-behind:/p/a"));
        assert_eq!(undismiss(&json!({ "id": "repo-behind:/p/a", "confirm": true })).unwrap()["done"], true);

        // A dry run changes nothing.
        std::env::set_var("BOLT_DRY_RUN", "1");
        assert_eq!(dismiss(&json!({ "id": "x:1", "confirm": true })).unwrap()["dryRun"], true);
        std::env::remove_var("BOLT_DRY_RUN");
        assert!(!active_at(now).contains_key("x:1"));
    }

    fn active_at(now: DateTime<Local>) -> HashMap<String, Entry> {
        active(now)
    }

    #[test]
    fn arguments_are_checked() {
        let _lock = util::test_lock();
        let _env = Env::new();
        assert!(dismiss(&json!({})).is_err());
        assert!(dismiss(&json!({ "id": "  " })).is_err());
        assert!(dismiss(&json!({ "id": "a:1", "hours": 0 })).is_err());
        assert!(dismiss(&json!({ "id": "a:1", "hours": "soon" })).is_err());
        assert!(dismiss(&json!({ "id": "a:1", "hours": 24.0 * 1000.0 })).is_err());
        assert!(undismiss(&json!({ "id": "" })).is_err());
        // Without a file there is nothing active, and that is not an error.
        assert!(active(Local::now()).is_empty());
    }
}
