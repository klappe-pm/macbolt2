//! The usage index: every model request found in Claude Code and Codex transcripts, kept in
//! `data_dir()/cache/usage-index.json` keyed by file path, size and modified time so that later
//! calls only read the transcripts that changed.
//!
//! Only token counts, model names, folders, session ids and times are read. Message text is never kept.

use crate::util;
use anyhow::Result;
use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Instant;

/// 2: each file entry records when it was read (`read_at`). An older saved index is read again in full.
pub const VERSION: u32 = 2;

/// One model request:
/// (request key, unix seconds, model index, folder index, input, output, cache write, cache read).
pub type Event = (u64, i64, u16, u16, u64, u64, u64, u64);

#[derive(Serialize, Deserialize, Clone, Default, Debug, PartialEq)]
pub struct FileEntry {
    pub size: u64,
    pub mtime: i64,
    /// "claude" or "codex".
    pub runtime: String,
    pub session: String,
    /// True when the file is a sub-agent's transcript; its requests count towards the parent session.
    pub agent: bool,
    pub models: Vec<String>,
    pub folders: Vec<String>,
    pub events: Vec<Event>,
    /// When this file was last read: the index's `built_at` of that refresh, so the files behind the last
    /// read are the ones whose `read_at` equals the index's `built_at`, whichever call did the reading. The
    /// stamp is to the second, so two refreshes within one second count as one read.
    #[serde(default)]
    pub read_at: String,
}

#[derive(Serialize, Deserialize, Clone, Default, Debug)]
pub struct Index {
    pub version: u32,
    pub built_at: String,
    pub files: BTreeMap<String, FileEntry>,
}

/// Where transcripts live.
#[derive(Clone, Debug)]
pub struct Roots {
    pub claude: PathBuf,
    pub codex: PathBuf,
}

impl Roots {
    pub fn real() -> Self {
        Roots { claude: util::home().join(".claude/projects"), codex: util::home().join(".codex/sessions") }
    }
    pub fn any_exists(&self) -> bool {
        self.claude.is_dir() || self.codex.is_dir()
    }
}

/// What one refresh did.
#[derive(Clone, Debug, Default)]
pub struct Refresh {
    pub parsed: usize,
    pub removed: usize,
    pub took_ms: u128,
}

pub fn index_path() -> PathBuf {
    util::data_dir().join("cache/usage-index.json")
}

/// Stable 64-bit FNV-1a, so keys in the saved index mean the same thing in every build.
pub fn fnv(text: &str) -> u64 {
    let mut h: u64 = 0xcbf29ce484222325;
    for b in text.as_bytes() {
        h ^= *b as u64;
        h = h.wrapping_mul(0x100000001b3);
    }
    h
}

/// What a parser found in one transcript.
#[derive(Default, Debug)]
pub struct Parsed {
    pub session: Option<String>,
    pub parent: Option<String>,
    pub models: Vec<String>,
    pub folders: Vec<String>,
    pub events: Vec<Event>,
}

struct Interner {
    list: Vec<String>,
    at: HashMap<String, u16>,
}

impl Interner {
    fn new() -> Self {
        Interner { list: Vec::new(), at: HashMap::new() }
    }
    fn id(&mut self, text: &str) -> u16 {
        if let Some(i) = self.at.get(text) {
            return *i;
        }
        let i = self.list.len().min(u16::MAX as usize) as u16;
        if (i as usize) == self.list.len() {
            self.list.push(text.to_string());
            self.at.insert(text.to_string(), i);
        }
        i
    }
}

fn seconds(timestamp: &str) -> Option<i64> {
    chrono::DateTime::parse_from_rfc3339(timestamp).ok().map(|t| t.timestamp())
}

#[derive(Deserialize)]
struct ClaudeUsage {
    #[serde(default)]
    input_tokens: Option<u64>,
    #[serde(default)]
    output_tokens: Option<u64>,
    #[serde(default)]
    cache_creation_input_tokens: Option<u64>,
    #[serde(default)]
    cache_read_input_tokens: Option<u64>,
}

#[derive(Deserialize)]
struct ClaudeMessage {
    #[serde(default)]
    id: Option<String>,
    #[serde(default)]
    model: Option<String>,
    #[serde(default)]
    usage: Option<ClaudeUsage>,
}

#[derive(Deserialize)]
struct ClaudeLine {
    #[serde(default, rename = "type")]
    kind: Option<String>,
    #[serde(default, rename = "requestId")]
    request_id: Option<String>,
    #[serde(default)]
    uuid: Option<String>,
    #[serde(default)]
    timestamp: Option<String>,
    #[serde(default)]
    cwd: Option<String>,
    #[serde(default)]
    message: Option<ClaudeMessage>,
}

/// Reads a Claude Code transcript. One API turn is written as several lines (one per content block) that
/// repeat the same request id and the same usage, so usage is counted once per request id. When a line has
/// no request id the message id, then the line's own id, stands in (the Workbench's usage import does the same).
pub fn parse_claude(text: &str) -> Parsed {
    let mut models = Interner::new();
    let mut folders = Interner::new();
    let mut seen: HashSet<u64> = HashSet::new();
    let mut events = Vec::new();
    for line in text.lines() {
        if !line.contains("\"usage\"") {
            continue;
        }
        let Ok(rec) = serde_json::from_str::<ClaudeLine>(line) else { continue };
        if rec.kind.as_deref() != Some("assistant") {
            continue;
        }
        let Some(message) = rec.message else { continue };
        let Some(usage) = message.usage else { continue };
        let t = [
            usage.input_tokens.unwrap_or(0),
            usage.output_tokens.unwrap_or(0),
            usage.cache_creation_input_tokens.unwrap_or(0),
            usage.cache_read_input_tokens.unwrap_or(0),
        ];
        if t.iter().sum::<u64>() == 0 {
            continue; // error placeholders ("<synthetic>") carry no tokens
        }
        let key = match (rec.request_id.as_deref(), message.id.as_deref(), rec.uuid.as_deref()) {
            (Some(r), _, _) if !r.is_empty() => fnv(&format!("request:{r}")),
            (_, Some(m), _) if !m.is_empty() => fnv(&format!("record:{m}")),
            (_, _, Some(u)) if !u.is_empty() => fnv(&format!("record:{u}")),
            _ => continue,
        };
        if !seen.insert(key) {
            continue;
        }
        let Some(ts) = rec.timestamp.as_deref().and_then(seconds) else { continue };
        let model = models.id(message.model.as_deref().filter(|m| !m.is_empty()).unwrap_or("unknown"));
        let folder = folders.id(rec.cwd.as_deref().unwrap_or(""));
        events.push((key, ts, model, folder, t[0], t[1], t[2], t[3]));
    }
    Parsed { session: None, parent: None, models: models.list, folders: folders.list, events }
}

fn num(v: &Value, key: &str) -> u64 {
    v.get(key).and_then(|n| n.as_u64()).unwrap_or(0)
}

/// Reads a Codex session file. Codex writes a `token_count` event after each model call with the usage of
/// that call (`last_token_usage`) and the running total. A repeated event (same running total) is skipped.
/// Codex counts cached input inside `input_tokens`, so the cached part is taken out of plain input.
pub fn parse_codex(text: &str) -> Parsed {
    let mut models = Interner::new();
    let mut folders = Interner::new();
    let mut out = Parsed::default();
    let mut model = "unknown".to_string();
    let mut folder = String::new();
    let mut last_total: Option<u64> = None;
    let mut n = 0u64;
    for line in text.lines() {
        let wanted = line.contains("\"token_count\"") || line.contains("\"turn_context\"") || line.contains("\"session_meta\"");
        if !wanted {
            continue;
        }
        let Ok(rec) = serde_json::from_str::<Value>(line) else { continue };
        let payload = rec.get("payload").cloned().unwrap_or(Value::Null);
        match rec.get("type").and_then(|t| t.as_str()) {
            Some("session_meta") => {
                if out.session.is_none() {
                    out.session = payload.get("id").and_then(|v| v.as_str()).map(String::from);
                    if payload.get("thread_source").and_then(|v| v.as_str()) == Some("subagent") {
                        out.parent = payload
                            .get("parent_thread_id")
                            .or_else(|| payload.get("forked_from_id"))
                            .and_then(|v| v.as_str())
                            .map(String::from);
                    }
                    if let Some(c) = payload.get("cwd").and_then(|v| v.as_str()) {
                        folder = c.to_string();
                    }
                }
            }
            Some("turn_context") => {
                if let Some(m) = payload.get("model").and_then(|v| v.as_str()) {
                    model = m.to_string();
                }
                if let Some(c) = payload.get("cwd").and_then(|v| v.as_str()) {
                    folder = c.to_string();
                }
            }
            Some("event_msg") if payload.get("type").and_then(|v| v.as_str()) == Some("token_count") => {
                let Some(info) = payload.get("info").filter(|i| i.is_object()) else { continue };
                let Some(last) = info.get("last_token_usage") else { continue };
                let total = info.get("total_token_usage").map(|t| num(t, "total_tokens"));
                if total.is_some() && total == last_total {
                    continue;
                }
                last_total = total;
                let cached = num(last, "cached_input_tokens");
                let t = [num(last, "input_tokens").saturating_sub(cached), num(last, "output_tokens"), num(last, "cache_write_input_tokens"), cached];
                if t.iter().sum::<u64>() == 0 {
                    continue;
                }
                let Some(ts) = rec.get("timestamp").and_then(|v| v.as_str()).and_then(seconds) else { continue };
                n += 1;
                let key = fnv(&format!("codex:{}:{n}", out.session.as_deref().unwrap_or("")));
                out.events.push((key, ts, models.id(&model), folders.id(&folder), t[0], t[1], t[2], t[3]));
            }
            _ => {}
        }
    }
    out.models = models.list;
    out.folders = folders.list;
    out
}

/// The session a Claude Code transcript belongs to, from its path: the file's own name, or for a sub-agent
/// file (`<session>/subagents/.../agent-x.jsonl`) the folder above `subagents`.
pub fn claude_session_of(path: &Path) -> (String, bool) {
    let parts: Vec<String> = path.components().map(|c| c.as_os_str().to_string_lossy().to_string()).collect();
    if let Some(i) = parts.iter().position(|p| p == "subagents") {
        if i > 0 {
            return (parts[i - 1].clone(), true);
        }
    }
    (path.file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_default(), false)
}

fn stat(path: &Path) -> Option<(u64, i64)> {
    let meta = std::fs::metadata(path).ok()?;
    let mtime = meta.modified().ok()?.duration_since(std::time::UNIX_EPOCH).ok()?.as_secs() as i64;
    Some((meta.len(), mtime))
}

fn read_file(path: &Path, runtime: &str, size: u64, mtime: i64) -> Option<FileEntry> {
    let bytes = std::fs::read(path).ok()?;
    let text = String::from_utf8_lossy(&bytes);
    let (parsed, session, agent) = if runtime == "codex" {
        let p = parse_codex(&text);
        let own = p.session.clone().unwrap_or_else(|| path.file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_default());
        let agent = p.parent.is_some();
        let session = p.parent.clone().unwrap_or(own);
        (p, session, agent)
    } else {
        let (session, agent) = claude_session_of(path);
        (parse_claude(&text), session, agent)
    };
    Some(FileEntry { size, mtime, runtime: runtime.to_string(), session, agent, models: parsed.models, folders: parsed.folders, events: parsed.events, read_at: String::new() })
}

fn transcripts(root: &Path) -> Vec<PathBuf> {
    if !root.is_dir() {
        return Vec::new();
    }
    walkdir::WalkDir::new(root)
        .max_depth(10)
        .follow_links(false)
        .into_iter()
        .filter_map(|e| e.ok())
        .filter(|e| e.file_type().is_file() && e.path().extension().map(|x| x == "jsonl").unwrap_or(false))
        .map(|e| e.into_path())
        .collect()
}

/// Brings `index` up to date with the transcripts on disk: reads new and changed files (in parallel),
/// forgets files that are gone. Returns what it did.
pub fn refresh(index: &mut Index, roots: &Roots) -> Refresh {
    let started = Instant::now();
    let mut wanted: Vec<(PathBuf, &str)> = transcripts(&roots.claude).into_iter().map(|p| (p, "claude")).collect();
    wanted.extend(transcripts(&roots.codex).into_iter().map(|p| (p, "codex")));

    let mut present: HashSet<String> = HashSet::new();
    let mut stale: Vec<(PathBuf, &str, u64, i64)> = Vec::new();
    for (path, runtime) in wanted {
        let Some((size, mtime)) = stat(&path) else { continue };
        let key = path.to_string_lossy().to_string();
        let fresh = index.files.get(&key).map(|f| f.size == size && f.mtime == mtime).unwrap_or(false);
        present.insert(key);
        if !fresh {
            stale.push((path, runtime, size, mtime));
        }
    }
    let parsed: Vec<(String, FileEntry)> = stale
        .par_iter()
        .filter_map(|(path, runtime, size, mtime)| read_file(path, runtime, *size, *mtime).map(|f| (path.to_string_lossy().to_string(), f)))
        .collect();
    let before = index.files.len();
    index.files.retain(|k, _| present.contains(k));
    let removed = before - index.files.len();
    let count = parsed.len();
    let now = chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, true);
    for (key, mut entry) in parsed {
        entry.read_at = now.clone();
        index.files.insert(key, entry);
    }
    if count > 0 || removed > 0 || index.built_at.is_empty() {
        index.built_at = now;
    }
    index.version = VERSION;
    Refresh { parsed: count, removed, took_ms: started.elapsed().as_millis() }
}

fn read_saved(path: &Path) -> Index {
    match util::read_json::<Index>(path) {
        Ok(i) if i.version == VERSION => i,
        _ => Index::default(),
    }
}

pub fn save(index: &Index, path: &Path) -> Result<()> {
    util::write_private(path, &serde_json::to_vec(index)?)
}

static MEMO: Mutex<Option<(PathBuf, Index)>> = Mutex::new(None);

/// The up-to-date index. `rebuild` throws the saved one away first. The saved file is MacBolt's own cache;
/// transcripts are only ever read.
pub fn load(roots: &Roots, rebuild: bool) -> Result<(Index, Refresh)> {
    let path = index_path();
    let mut memo = MEMO.lock().unwrap_or_else(|e| e.into_inner());
    let mut index = if rebuild {
        Index::default()
    } else {
        match memo.take() {
            Some((p, i)) if p == path => i,
            _ => read_saved(&path),
        }
    };
    let what = refresh(&mut index, roots);
    if what.parsed > 0 || what.removed > 0 || rebuild || !path.is_file() {
        save(&index, &path)?;
    }
    *memo = Some((path, index.clone()));
    Ok((index, what))
}

#[cfg(test)]
mod tests {
    use super::*;

    pub fn claude_line(request: &str, model: &str, ts: &str, cwd: &str, t: [u64; 4]) -> String {
        serde_json::json!({
            "type": "assistant", "requestId": request, "uuid": format!("u-{request}"), "timestamp": ts, "cwd": cwd,
            "sessionId": "s1",
            "message": { "id": format!("msg-{request}"), "model": model, "content": [{"type": "text", "text": "hidden"}],
                "usage": { "input_tokens": t[0], "output_tokens": t[1], "cache_creation_input_tokens": t[2], "cache_read_input_tokens": t[3], "service_tier": "standard" } }
        })
        .to_string()
    }

    #[test]
    fn claude_usage_counts_once_per_request() {
        let text = [
            claude_line("r1", "model-a", "2026-03-01T12:00:00.000Z", "/w/app", [10, 20, 30, 40]),
            claude_line("r1", "model-a", "2026-03-01T12:00:01.000Z", "/w/app", [10, 20, 30, 40]),
            claude_line("r2", "model-b", "2026-03-01T12:05:00.000Z", "/w/other", [1, 2, 3, 4]),
            "{\"type\":\"user\",\"message\":{\"usage\":{\"input_tokens\":999}}}".to_string(),
            "not json with \"usage\"".to_string(),
        ]
        .join("\n");
        let p = parse_claude(&text);
        assert_eq!(p.events.len(), 2);
        assert_eq!(p.models, vec!["model-a", "model-b"]);
        assert_eq!(p.folders, vec!["/w/app", "/w/other"]);
        let e = p.events[0];
        assert_eq!((e.4, e.5, e.6, e.7), (10, 20, 30, 40));
        assert_eq!(e.0, fnv("request:r1"));
    }

    #[test]
    fn claude_lines_without_tokens_or_time_are_left_out() {
        let synthetic = claude_line("r1", "<synthetic>", "2026-03-01T12:00:00Z", "/w", [0, 0, 0, 0]);
        let no_time = claude_line("r2", "model-a", "not a time", "/w", [1, 1, 1, 1]);
        assert!(parse_claude(&[synthetic, no_time].join("\n")).events.is_empty());
    }

    #[test]
    fn claude_falls_back_to_the_message_id() {
        let line = serde_json::json!({"type": "assistant", "timestamp": "2026-03-01T12:00:00Z",
            "message": {"id": "m9", "model": "model-a", "usage": {"input_tokens": 5, "output_tokens": 1}}})
        .to_string();
        let p = parse_claude(&line);
        assert_eq!(p.events[0].0, fnv("record:m9"));
        assert_eq!(p.folders, vec![""]);
    }

    #[test]
    fn codex_takes_each_call_once_and_splits_cached_input() {
        let count = |ts: &str, total: u64, input: u64, cached: u64, output: u64| {
            serde_json::json!({"timestamp": ts, "type": "event_msg", "payload": {"type": "token_count", "info": {
                "total_token_usage": {"total_tokens": total},
                "last_token_usage": {"input_tokens": input, "cached_input_tokens": cached, "cache_write_input_tokens": 0, "output_tokens": output}}}})
            .to_string()
        };
        let text = [
            serde_json::json!({"timestamp": "2026-03-02T10:00:00Z", "type": "session_meta", "payload": {"id": "cx1", "cwd": "/w/app"}}).to_string(),
            serde_json::json!({"timestamp": "2026-03-02T10:00:00Z", "type": "turn_context", "payload": {"model": "gpt-x", "cwd": "/w/app"}}).to_string(),
            count("2026-03-02T10:00:05Z", 110, 100, 60, 10),
            count("2026-03-02T10:00:06Z", 110, 100, 60, 10),
            serde_json::json!({"timestamp": "2026-03-02T10:00:07Z", "type": "event_msg", "payload": {"type": "token_count", "info": null}}).to_string(),
            count("2026-03-02T10:01:00Z", 330, 200, 150, 20),
        ]
        .join("\n");
        let p = parse_codex(&text);
        assert_eq!(p.session.as_deref(), Some("cx1"));
        assert_eq!(p.parent, None);
        assert_eq!(p.events.len(), 2);
        let e = p.events[0];
        assert_eq!((e.4, e.5, e.6, e.7), (40, 10, 0, 60));
        assert_eq!(p.models, vec!["gpt-x"]);
    }

    #[test]
    fn codex_sub_agents_point_at_their_parent() {
        let text = serde_json::json!({"type": "session_meta", "payload": {"id": "child", "thread_source": "subagent", "parent_thread_id": "parent", "cwd": "/w"}}).to_string();
        assert_eq!(parse_codex(&text).parent.as_deref(), Some("parent"));
    }

    #[test]
    fn session_comes_from_the_path() {
        assert_eq!(claude_session_of(Path::new("/r/-w-app/abc.jsonl")), ("abc".to_string(), false));
        assert_eq!(claude_session_of(Path::new("/r/-w-app/abc/subagents/agent-1.jsonl")), ("abc".to_string(), true));
        assert_eq!(claude_session_of(Path::new("/r/-w-app/abc/subagents/workflows/w1/agent-2.jsonl")), ("abc".to_string(), true));
    }

    #[test]
    fn refresh_reads_only_what_changed() {
        let dir = tempfile::tempdir().unwrap();
        let claude = dir.path().join("claude");
        std::fs::create_dir_all(claude.join("-w-app/s1/subagents")).unwrap();
        let main = claude.join("-w-app/s1.jsonl");
        let sub = claude.join("-w-app/s1/subagents/agent-a.jsonl");
        std::fs::write(&main, claude_line("r1", "model-a", "2026-03-01T12:00:00Z", "/w/app", [1, 2, 3, 4])).unwrap();
        std::fs::write(&sub, claude_line("r2", "model-b", "2026-03-01T12:01:00Z", "/w/app", [5, 6, 7, 8])).unwrap();
        let roots = Roots { claude, codex: dir.path().join("missing") };
        let mut index = Index::default();
        let first = refresh(&mut index, &roots);
        assert_eq!((first.parsed, first.removed), (2, 0));
        let entry = &index.files[&sub.to_string_lossy().to_string()];
        assert!(entry.agent);
        assert_eq!(entry.session, "s1");
        // Each file remembers the refresh that read it, as the index's own time stamp.
        assert!(!index.built_at.is_empty());
        assert!(index.files.values().all(|f| f.read_at == index.built_at));

        let built = index.built_at.clone();
        let again = refresh(&mut index, &roots);
        assert_eq!((again.parsed, again.removed), (0, 0));
        assert_eq!(index.built_at, built, "a refresh that reads nothing leaves the time stamp alone");

        // A longer file is read again; a deleted one is forgotten.
        let more = [claude_line("r1", "model-a", "2026-03-01T12:00:00Z", "/w/app", [1, 2, 3, 4]), claude_line("r3", "model-a", "2026-03-01T12:02:00Z", "/w/app", [1, 1, 1, 1])].join("\n");
        std::fs::write(&main, more).unwrap();
        std::fs::remove_file(&sub).unwrap();
        let third = refresh(&mut index, &roots);
        assert_eq!((third.parsed, third.removed), (1, 1));
        assert_eq!(index.files[&main.to_string_lossy().to_string()].events.len(), 2);
        assert_eq!(index.files[&main.to_string_lossy().to_string()].read_at, index.built_at);

        // The index survives a round trip through its file.
        let file = dir.path().join("cache/usage-index.json");
        save(&index, &file).unwrap();
        assert_eq!(read_saved(&file).files, index.files);
    }
}
