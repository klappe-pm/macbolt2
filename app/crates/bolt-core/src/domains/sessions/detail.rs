//! Builds the detailed view of one session from its parsed transcript.

use super::model::{clip, iso_from_ms, Bucket, Parsed};
use crate::util;
use chrono::{Local, TimeZone};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::path::Path;

/// Activity for the chart: by hour for a session that fits in a day and a half, else by day.
pub fn activity(buckets: &BTreeMap<i64, Bucket>) -> Value {
    let (Some((&first, _)), Some((&last, _))) = (buckets.first_key_value(), buckets.last_key_value()) else {
        return json!({ "unit": "hour", "rows": [] });
    };
    let local = |hour: i64| Local.timestamp_opt(hour * 3600, 0).single();
    let row = |b: &Bucket| json!({ "prompts": b.prompts, "tools": b.tools, "tokensIn": b.tokens_in, "tokensOut": b.tokens_out });
    if last - first < 36 {
        let same_day = local(first).map(|t| t.date_naive()) == local(last).map(|t| t.date_naive());
        let rows: Vec<Value> = (first..=last)
            .filter_map(|h| {
                let t = local(h)?;
                let mut r = row(buckets.get(&h).unwrap_or(&Bucket::default()));
                r["hour"] = json!(t.format(if same_day { "%H:00" } else { "%d %b %H:00" }).to_string());
                r["from"] = json!(t.to_rfc3339());
                Some(r)
            })
            .collect();
        return json!({ "unit": "hour", "rows": rows });
    }
    let mut days: BTreeMap<chrono::NaiveDate, Bucket> = BTreeMap::new();
    for (h, b) in buckets {
        let Some(t) = local(*h) else { continue };
        let d = days.entry(t.date_naive()).or_default();
        d.prompts += b.prompts;
        d.tools += b.tools;
        d.tokens_in += b.tokens_in;
        d.tokens_out += b.tokens_out;
    }
    let (Some((&a, _)), Some((&z, _))) = (days.first_key_value(), days.last_key_value()) else {
        return json!({ "unit": "day", "rows": [] });
    };
    // Show quiet days too, unless the session spans so long the chart would be mostly gaps.
    let fill = (z - a).num_days() <= 60;
    let mut rows = Vec::new();
    let mut day = a;
    while day <= z {
        match days.get(&day) {
            Some(b) => {
                let mut r = row(b);
                r["day"] = json!(day.to_string());
                rows.push(r);
            }
            None if fill => {
                let mut r = row(&Bucket::default());
                r["day"] = json!(day.to_string());
                rows.push(r);
            }
            None => {}
        }
        day = day.succ_opt().unwrap_or(z + chrono::Duration::days(1));
    }
    json!({ "unit": "day", "rows": rows })
}

/// Subagents a Claude Code session started, from the small `.meta.json` files beside their transcripts.
/// Returns (tool use id, row).
pub fn claude_subagent_files(transcript: &Path) -> Vec<(String, Value)> {
    let dir = transcript.with_extension("").join("subagents");
    let Ok(files) = std::fs::read_dir(&dir) else { return Vec::new() };
    let mut out = Vec::new();
    for f in files.flatten().take(2000) {
        let path = f.path();
        let name = path.file_name().and_then(|n| n.to_str()).unwrap_or("").to_string();
        let Some(agent) = name.strip_suffix(".meta.json") else { continue };
        let Ok(meta) = util::read_json::<Value>(&path) else { continue };
        let text = |k: &str| meta.get(k).and_then(|v| v.as_str()).unwrap_or("").to_string();
        let log = dir.join(format!("{agent}.jsonl"));
        let stat = std::fs::metadata(&log).ok();
        let changed = stat
            .as_ref()
            .and_then(|m| m.modified().ok())
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .and_then(|d| iso_from_ms(d.as_millis() as i64));
        out.push((
            text("toolUseId"),
            json!({
                "id": agent.trim_start_matches("agent-"),
                "type": text("agentType"),
                "description": clip(&text("description"), 120),
                "model": text("model"),
                "finished": meta.get("finished").and_then(|v| v.as_bool()),
                "lastActive": changed,
                "bytes": stat.map(|m| m.len()),
                "file": if log.is_file() { Value::String(util::tilde(&log)) } else { Value::Null },
            }),
        ));
    }
    out
}

/// Joins the Agent tool calls in the transcript with the subagent files on disk.
pub fn subagents(p: &Parsed, files: Vec<(String, Value)>) -> Vec<Value> {
    let mut files: Vec<(String, Value, bool)> = files.into_iter().map(|(id, v)| (id, v, false)).collect();
    let mut out = Vec::new();
    for call in &p.agents {
        let found = files.iter_mut().find(|f| !f.2 && !f.0.is_empty() && f.0 == call.tool_use_id);
        let mut row = match found {
            Some(f) => {
                f.2 = true;
                f.1.clone()
            }
            None => json!({ "id": call.tool_use_id, "model": "", "finished": null, "lastActive": null, "bytes": null, "file": null }),
        };
        row["type"] = json!(call.agent_type);
        if !call.description.is_empty() {
            row["description"] = json!(call.description);
        }
        row["started"] = json!(call.time);
        row["startedBy"] = json!("This session");
        out.push(row);
    }
    // Agents with a file but no matching call were started by another agent or a workflow.
    let mut rest: Vec<Value> = files
        .into_iter()
        .filter(|f| !f.2)
        .map(|f| {
            let mut row = f.1;
            row["started"] = Value::Null;
            row["startedBy"] = json!("Another agent");
            row
        })
        .collect();
    rest.sort_by(|a, b| b["lastActive"].as_str().cmp(&a["lastActive"].as_str()));
    out.extend(rest);
    out
}

/// A map of the session and the agents it started, for the flowchart.
pub fn flow(title: &str, runtime_line: &str, tone: &str, agents: &[Value]) -> Value {
    const SHOWN: usize = 23;
    const PER_COLUMN: usize = 6;
    let mut nodes = vec![json!({ "id": "session", "label": clip(title, 30), "detail": runtime_line, "tone": tone, "col": 0, "row": 0 })];
    let mut edges = Vec::new();
    for (i, a) in agents.iter().take(SHOWN).enumerate() {
        let id = format!("agent-{i}");
        let done = a["finished"].as_bool();
        nodes.push(json!({
            "id": id,
            "label": clip(a["type"].as_str().filter(|t| !t.is_empty()).unwrap_or("Agent"), 26),
            "detail": clip(a["description"].as_str().unwrap_or(""), 34),
            "tone": if done == Some(false) && tone != "none" { "go" } else { "none" },
            "col": 1 + i / PER_COLUMN,
            "row": i % PER_COLUMN,
        }));
        edges.push(json!({ "from": "session", "to": id }));
    }
    if agents.len() > SHOWN {
        nodes.push(json!({
            "id": "more",
            "label": format!("{} more", agents.len() - SHOWN),
            "detail": "Listed in the table below",
            "tone": "none",
            "col": 1 + SHOWN / PER_COLUMN,
            "row": SHOWN % PER_COLUMN,
        }));
        edges.push(json!({ "from": "session", "to": "more" }));
    }
    json!({ "nodes": nodes, "edges": edges })
}

/// One page of the timeline, newest first. `role` ("You", "Agent", "Tool") and `q` (text to find) narrow it.
pub fn timeline(p: &Parsed, offset: usize, limit: usize, role: Option<&str>, q: Option<&str>) -> Value {
    let limit = limit.clamp(1, 300);
    let needle = q.map(|x| x.trim().to_lowercase()).filter(|x| !x.is_empty());
    let keep = |e: &&super::model::Entry| role.map(|r| e.role == r).unwrap_or(true) && needle.as_ref().map(|n| e.text.to_lowercase().contains(n)).unwrap_or(true);
    let total = p.timeline.iter().filter(keep).count();
    let entries: Vec<Value> = p
        .timeline
        .iter()
        .enumerate()
        .rev()
        .filter(|(_, e)| keep(e))
        .skip(offset)
        .take(limit)
        .map(|(i, e)| json!({ "n": i + 1, "role": e.role, "time": e.time, "text": e.text }))
        .collect();
    json!({ "offset": offset, "limit": limit, "total": total, "all": p.timeline.len(), "entries": entries })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domains::sessions::claude;

    #[test]
    fn activity_is_hourly_for_a_short_session() {
        let p = claude::parse("s1", claude::SAMPLE.as_bytes());
        let a = activity(&p.buckets);
        assert_eq!(a["unit"], "hour");
        let rows = a["rows"].as_array().unwrap();
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0]["prompts"], 1);
        assert_eq!(rows[0]["tools"], 1);
        assert_eq!(rows[1]["tools"], 3);
        assert_eq!(rows.iter().map(|r| r["tokensOut"].as_u64().unwrap()).sum::<u64>(), 69);
    }

    #[test]
    fn activity_is_daily_for_a_long_session_and_fills_quiet_days() {
        let mut b = BTreeMap::new();
        b.insert(1000, Bucket { prompts: 2, ..Default::default() });
        b.insert(1000 + 24 * 4, Bucket { prompts: 1, tools: 5, ..Default::default() });
        let a = activity(&b);
        assert_eq!(a["unit"], "day");
        let rows = a["rows"].as_array().unwrap();
        assert_eq!(rows.len(), 5);
        assert_eq!(rows[0]["prompts"], 2);
        assert_eq!(rows[2]["prompts"], 0);
        assert_eq!(rows[4]["tools"], 5);
        assert_eq!(activity(&BTreeMap::new())["rows"].as_array().unwrap().len(), 0);
    }

    #[test]
    fn joins_agent_calls_with_their_files() {
        let dir = tempfile::tempdir().unwrap();
        let transcript = dir.path().join("11111111-2222-3333-4444-555555555555.jsonl");
        let sub = dir.path().join("11111111-2222-3333-4444-555555555555/subagents");
        std::fs::create_dir_all(&sub).unwrap();
        std::fs::write(sub.join("agent-a1.meta.json"), r#"{"agentType":"Explore","description":"Find the query builder","toolUseId":"toolu_2","model":"haiku","finished":true}"#).unwrap();
        std::fs::write(sub.join("agent-a1.jsonl"), "{}").unwrap();
        std::fs::write(sub.join("agent-b2.meta.json"), r#"{"agentType":"general-purpose","description":"Nested helper","toolUseId":"toolu_other","finished":false}"#).unwrap();
        let p = claude::parse("s1", claude::SAMPLE.as_bytes());
        let rows = subagents(&p, claude_subagent_files(&transcript));
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0]["id"], "a1");
        assert_eq!(rows[0]["model"], "haiku");
        assert_eq!(rows[0]["finished"], true);
        assert_eq!(rows[0]["startedBy"], "This session");
        assert_eq!(rows[1]["startedBy"], "Another agent");

        let f = flow("Saved-search filters", "Claude Code", "go", &rows);
        assert_eq!(f["nodes"].as_array().unwrap().len(), 3);
        assert_eq!(f["edges"].as_array().unwrap().len(), 2);
        assert_eq!(f["nodes"][2]["tone"], "go", "still working");
    }

    #[test]
    fn timeline_pages_newest_first() {
        let p = claude::parse("s1", claude::SAMPLE.as_bytes());
        let total = p.timeline.len();
        let page = timeline(&p, 0, 2, None, None);
        assert_eq!(page["total"], total);
        assert_eq!(page["entries"].as_array().unwrap().len(), 2);
        assert_eq!(page["entries"][0]["text"], "Done. The empty state is in.");
        assert_eq!(page["entries"][0]["n"], total);
        let rest = timeline(&p, total - 1, 50, None, None);
        assert_eq!(rest["entries"][0]["text"], "fix the saved search filters");
        let tools = timeline(&p, 0, 50, Some("Tool"), Some("WRITE"));
        assert_eq!(tools["total"], 1);
        assert_eq!(tools["all"], total);
        assert!(tools["entries"][0]["text"].as_str().unwrap().starts_with("Write: "));
    }
}
