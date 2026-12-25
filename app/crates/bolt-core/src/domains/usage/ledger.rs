//! The Workbench's cost ledger: receipts the operator or coordinator recorded in
//! `~/agent-runtime-config/local/cost-attribution/` (dispatches.json, usage-events.jsonl, allocations.json).
//! Read-only. This ports the counting rules of the Workbench's `cost-attribution.mjs` `reconcile`:
//! - a repeated event id counts once (the first record is used);
//! - events sharing provider, account scope, request id, basis and resource count once;
//! - a charge comes from the event's own attribution, else from its dispatch, else it is unassigned;
//! - totals exist only per measurement basis, resource and unit, never across them;
//! - an unrecorded amount is counted as unrecorded, never valued as zero.
//! Corrections, parent and child inclusion and allocations are not applied here; the Workbench does that.

use crate::util;
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::{Path, PathBuf};

/// dispatches.json and allocations.json are read whole; the event log is read line by line, so it may be larger.
const FILE_LIMIT: u64 = 4 * 1024 * 1024;
const EVENTS_LIMIT: u64 = 64 * 1024 * 1024;
const COORDINATION_PROJECT: &str = "klappe-pm/agent-runtime-config";

pub fn default_dir() -> PathBuf {
    util::home().join("agent-runtime-config/local/cost-attribution")
}

/// A ledger file that is there but could not be read, said so instead of being counted as empty.
fn problem(path: &Path, reason: String) -> Value {
    json!({ "file": path.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default(), "path": util::tilde(path), "reason": reason })
}

fn mib(bytes: u64) -> String {
    format!("{:.1} MB", bytes as f64 / (1024.0 * 1024.0))
}

/// Opens a ledger file. `Ok(None)` when it does not exist (the Workbench writes each file only when it has one).
fn open(path: &Path, limit: u64) -> Result<Option<std::fs::File>, Value> {
    let meta = match std::fs::symlink_metadata(path) {
        Ok(m) => m,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(problem(path, format!("could not be read: {e}"))),
    };
    if !meta.is_file() {
        return Err(problem(path, "is not a regular file, so it was not read".into()));
    }
    if meta.len() > limit {
        return Err(problem(path, format!("is {}, over the {} MacBolt reads, so it was not counted", mib(meta.len()), mib(limit))));
    }
    std::fs::File::open(path).map(Some).map_err(|e| problem(path, format!("could not be read: {e}")))
}

/// A JSON list file (dispatches.json, allocations.json); a missing file is an empty list.
fn read_list(path: &Path, problems: &mut Vec<Value>) -> Vec<Value> {
    let file = match open(path, FILE_LIMIT) {
        Ok(Some(f)) => f,
        Ok(None) => return Vec::new(),
        Err(p) => {
            problems.push(p);
            return Vec::new();
        }
    };
    serde_json::from_reader::<_, Vec<Value>>(std::io::BufReader::new(file)).unwrap_or_else(|e| {
        problems.push(problem(path, format!("is not a JSON list ({e}), so it was not counted")));
        Vec::new()
    })
}

/// The event log, one JSON record per line. A line that is not JSON stays in as `null`, which `summarise`
/// counts as invalid, so a corrupt line is never dropped unseen.
fn read_events(path: &Path, problems: &mut Vec<Value>) -> Vec<Value> {
    use std::io::BufRead;
    let file = match open(path, EVENTS_LIMIT) {
        Ok(Some(f)) => f,
        Ok(None) => return Vec::new(),
        Err(p) => {
            problems.push(p);
            return Vec::new();
        }
    };
    let mut events = Vec::new();
    for line in std::io::BufReader::new(file).lines() {
        match line {
            Ok(l) if l.trim().is_empty() => {}
            Ok(l) => events.push(serde_json::from_str(&l).unwrap_or(Value::Null)),
            Err(e) => {
                problems.push(problem(path, format!("stopped being readable after {} lines: {e}", events.len())));
                break;
            }
        }
    }
    events
}

fn text(v: &Value, pointer: &str) -> String {
    v.pointer(pointer).and_then(|x| x.as_str()).unwrap_or("").to_string()
}

/// (class, project) an event is charged to.
fn charge(event: &Value, dispatches: &HashMap<String, &Value>) -> (String, Option<String>) {
    if let Some(a) = event.get("attribution").filter(|a| a.is_object()) {
        let class = text(a, "/class");
        if class == "shared-coordination" {
            return (class, Some(COORDINATION_PROJECT.to_string()));
        }
        return (class, a.get("project").and_then(|p| p.as_str()).map(String::from));
    }
    if let Some(d) = event.get("dispatchId").and_then(|d| d.as_str()).and_then(|id| dispatches.get(id)) {
        let class = text(d, "/attribution");
        if class == "unassigned" {
            return (class, None);
        }
        return (class, d.get("project").and_then(|p| p.as_str()).map(String::from));
    }
    ("unassigned".to_string(), None)
}

/// Counts the ledger. Takes the parsed records so tests can feed it samples.
pub fn summarise(dispatches: &[Value], events: &[Value], allocations: usize) -> Value {
    let mut by_id: HashMap<String, &Value> = HashMap::new();
    for d in dispatches {
        if let Some(id) = d.get("dispatchId").and_then(|v| v.as_str()) {
            by_id.entry(id.to_string()).or_insert(d);
        }
    }
    let mut seen_ids: HashSet<String> = HashSet::new();
    let mut seen_requests: HashSet<String> = HashSet::new();
    let mut duplicates = 0usize;
    let mut unrecorded = 0usize;
    let mut invalid = 0usize;
    // (class, project, basis, resource, unit) -> (value, events)
    let mut rows: BTreeMap<(String, String, String, String, String), (f64, usize)> = BTreeMap::new();
    let mut recorded = 0usize;
    for e in events {
        let id = text(e, "/eventId");
        let (basis, resource) = (text(e, "/basis"), text(e, "/resource"));
        if id.is_empty() || basis.is_empty() || resource.is_empty() || !e.get("amount").map(|a| a.is_object()).unwrap_or(false) {
            invalid += 1;
            continue;
        }
        if !seen_ids.insert(id) {
            duplicates += 1;
            continue;
        }
        if let Some(request) = e.get("requestId").and_then(|r| r.as_str()) {
            let identity = [text(e, "/source/provider"), text(e, "/source/accountScope"), request.to_string(), basis.clone(), resource.clone()].join("|");
            if !seen_requests.insert(identity) {
                duplicates += 1;
                continue;
            }
        }
        if text(e, "/amount/status") != "recorded" {
            unrecorded += 1;
            continue;
        }
        let Some(value) = e.pointer("/amount/value").and_then(|v| v.as_f64()) else {
            invalid += 1;
            continue;
        };
        let (class, project) = charge(e, &by_id);
        let row = rows.entry((class, project.unwrap_or_default(), basis, resource, text(e, "/amount/unit"))).or_insert((0.0, 0));
        row.0 += value;
        row.1 += 1;
        recorded += 1;
    }
    json!({
        "dispatches": dispatches.len(),
        // Every record in the log; `recorded`, `duplicates`, `unrecorded` and `invalid` add up to it.
        "events": events.len(),
        "recorded": recorded,
        "allocations": allocations,
        "duplicates": duplicates,
        "unrecorded": unrecorded,
        "invalid": invalid,
        "rows": rows.iter().map(|((class, project, basis, resource, unit), (value, events))| json!({
            "class": class, "chargedTo": if project.is_empty() { Value::Null } else { json!(project) },
            "basis": basis, "resource": resource, "unit": unit, "value": value, "events": events,
        })).collect::<Vec<_>>(),
    })
}

pub fn read(dir: &Path) -> Value {
    let shown = util::tilde(dir);
    if !dir.is_dir() {
        return json!({
            "available": false,
            "reason": "The Workbench has not recorded any cost receipts on this Mac.",
            "fix": format!("Receipts appear in {shown} once the Workbench records a dispatch."),
            "path": shown,
            "dispatches": 0, "events": 0, "recorded": 0, "allocations": 0, "duplicates": 0, "unrecorded": 0, "invalid": 0, "rows": [],
            "problems": [],
        });
    }
    let mut problems = Vec::new();
    let dispatches = read_list(&dir.join("dispatches.json"), &mut problems);
    let allocations = read_list(&dir.join("allocations.json"), &mut problems);
    let events = read_events(&dir.join("usage-events.jsonl"), &mut problems);
    let mut out = summarise(&dispatches, &events, allocations.len());
    out["available"] = json!(true);
    out["path"] = json!(shown);
    // A file that is there but was not read makes every count below it partial; the page names it.
    out["problems"] = json!(problems);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn event(id: &str, request: Option<&str>, value: Option<f64>) -> Value {
        json!({
            "eventId": id, "requestId": request, "basis": "provider-reported", "resource": "tokens",
            "source": {"provider": "anthropic"},
            "amount": match value { Some(v) => json!({"status": "recorded", "value": v, "unit": "tokens"}), None => json!({"status": "unrecorded", "reason": "not reported"}) },
        })
    }

    #[test]
    fn counts_each_request_once_and_charges_by_dispatch() {
        let dispatches = vec![json!({"dispatchId": "d1", "attribution": "project-direct", "project": "me/app"})];
        let mut a = event("e1", Some("r1"), Some(100.0));
        a["dispatchId"] = json!("d1");
        let mut same_request = event("e2", Some("r1"), Some(100.0));
        same_request["dispatchId"] = json!("d1");
        let repeated_id = a.clone();
        let mut shared = event("e3", Some("r3"), Some(7.0));
        shared["attribution"] = json!({"class": "shared-coordination"});
        let loose = event("e4", None, Some(5.0));
        let unknown = event("e5", Some("r5"), None);
        let broken = json!({"eventId": "e6"});
        let out = summarise(&dispatches, &[a, same_request, repeated_id, shared, loose, unknown, broken], 0);
        assert_eq!(out["duplicates"], 2);
        assert_eq!(out["unrecorded"], 1);
        assert_eq!(out["invalid"], 1);
        // `events` is every record; only `recorded` of them carry an amount that was counted.
        assert_eq!(out["events"], 7);
        assert_eq!(out["recorded"], 3);
        let rows = out["rows"].as_array().unwrap();
        assert_eq!(rows.len(), 3);
        let direct = rows.iter().find(|r| r["class"] == "project-direct").unwrap();
        assert_eq!(direct["chargedTo"], "me/app");
        assert_eq!(direct["value"], 100.0);
        assert_eq!(rows.iter().find(|r| r["class"] == "shared-coordination").unwrap()["chargedTo"], COORDINATION_PROJECT);
        assert_eq!(rows.iter().find(|r| r["class"] == "unassigned").unwrap()["value"], 5.0);
    }

    #[test]
    fn a_missing_ledger_is_a_state() {
        let dir = tempfile::tempdir().unwrap();
        let out = read(&dir.path().join("none"));
        assert_eq!(out["available"], false);
        assert!(out["rows"].as_array().unwrap().is_empty());

        std::fs::write(dir.path().join("usage-events.jsonl"), format!("{}\n\nnot json\n", event("e1", None, Some(3.0)))).unwrap();
        let out = read(dir.path());
        assert_eq!(out["available"], true);
        // The line that is not JSON is counted as invalid, never dropped unseen.
        assert_eq!(out["events"], 2);
        assert_eq!(out["recorded"], 1);
        assert_eq!(out["invalid"], 1);
        assert_eq!(out["rows"][0]["value"], 3.0);
        assert!(out["problems"].as_array().unwrap().is_empty());
    }

    #[test]
    fn a_ledger_file_that_was_not_read_is_named() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("dispatches.json"), "{broken").unwrap();
        // An event log over the limit is not counted as empty: it is named with its size.
        let big = std::fs::File::create(dir.path().join("usage-events.jsonl")).unwrap();
        big.set_len(EVENTS_LIMIT + 1).unwrap();
        let out = read(dir.path());
        let problems = out["problems"].as_array().unwrap();
        assert_eq!(problems.len(), 2);
        assert_eq!(problems[0]["file"], "dispatches.json");
        assert!(problems[0]["reason"].as_str().unwrap().contains("not a JSON list"));
        assert_eq!(problems[1]["file"], "usage-events.jsonl");
        assert!(problems[1]["reason"].as_str().unwrap().contains("64.0 MB"));
        assert_eq!(out["events"], 0);
    }

    #[test]
    fn a_large_event_log_is_read_line_by_line() {
        let dir = tempfile::tempdir().unwrap();
        // Past the 4 MB a list file may be, which the log once shared.
        let line = event("e", None, Some(1.0)).to_string();
        let n = (FILE_LIMIT as usize / line.len()) + 100;
        let text: String = (0..n).map(|i| format!("{}\n", event(&format!("e{i}"), None, Some(1.0)))).collect();
        assert!(text.len() as u64 > FILE_LIMIT);
        std::fs::write(dir.path().join("usage-events.jsonl"), text).unwrap();
        let out = read(dir.path());
        assert_eq!(out["events"], n);
        assert_eq!(out["recorded"], n);
        assert!(out["problems"].as_array().unwrap().is_empty());
    }
}
