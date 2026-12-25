//! Prompt history: every prompt the operator typed, from `~/.claude/history.jsonl` and `~/.codex/history.jsonl`.

use super::model::{cap, clip, iso_from_ms, redact, CLAUDE, CODEX};
use once_cell::sync::Lazy;
use regex::Regex;
use serde_json::Value;
use std::collections::HashMap;

#[derive(Debug, Clone, Default, PartialEq)]
pub struct Prompt {
    pub id: String,
    pub ms: i64,
    /// As typed, with pasted blocks shown as the runtime shows them: "[Pasted text #1 +20 lines]".
    pub display: String,
    /// Pasted blocks by number.
    pub pasted: Vec<(String, String)>,
    pub project: String,
    pub session_id: String,
    pub runtime: &'static str,
}

static PASTE: Lazy<Regex> = Lazy::new(|| Regex::new(r"\[Pasted text #(\d+)[^\]]*\]").unwrap());

impl Prompt {
    /// The whole prompt, with what was pasted put back in place.
    pub fn full(&self) -> String {
        if self.pasted.is_empty() {
            return self.display.clone();
        }
        PASTE
            .replace_all(&self.display, |c: &regex::Captures| {
                self.pasted.iter().find(|(n, _)| n == &c[1]).map(|(_, text)| text.clone()).unwrap_or_else(|| c[0].to_string())
            })
            .to_string()
    }
}

/// Ids stay the same as the file grows: the time typed, plus a counter when two share a millisecond.
fn assign_ids(prefix: &str, list: &mut [Prompt]) {
    let mut seen: HashMap<i64, u32> = HashMap::new();
    for p in list.iter_mut() {
        let n = seen.entry(p.ms).or_insert(0);
        p.id = if *n == 0 { format!("{prefix}{}", p.ms) } else { format!("{prefix}{}.{n}", p.ms) };
        *n += 1;
    }
}

/// Parses Claude Code's `history.jsonl`.
pub fn parse_claude(text: &str) -> Vec<Prompt> {
    let mut out: Vec<Prompt> = text
        .lines()
        .filter_map(|l| {
            let v: Value = serde_json::from_str(l).ok()?;
            let display = v.get("display")?.as_str()?.to_string();
            if display.trim().is_empty() {
                return None;
            }
            let pasted = v
                .get("pastedContents")
                .and_then(|p| p.as_object())
                .map(|m| m.iter().filter_map(|(k, x)| Some((k.clone(), x.get("content")?.as_str()?.to_string()))).collect())
                .unwrap_or_default();
            Some(Prompt {
                ms: v.get("timestamp")?.as_i64()?,
                display,
                pasted,
                project: v.get("project").and_then(|p| p.as_str()).unwrap_or("").to_string(),
                session_id: v.get("sessionId").and_then(|p| p.as_str()).unwrap_or("").to_string(),
                runtime: CLAUDE,
                ..Default::default()
            })
        })
        .collect();
    assign_ids("c", &mut out);
    out
}

/// Parses Codex's `history.jsonl` (`session_id`, `ts` in seconds, `text`).
pub fn parse_codex(text: &str) -> Vec<Prompt> {
    let mut out: Vec<Prompt> = text
        .lines()
        .filter_map(|l| {
            let v: Value = serde_json::from_str(l).ok()?;
            let display = v.get("text")?.as_str()?.to_string();
            if display.trim().is_empty() {
                return None;
            }
            Some(Prompt {
                ms: v.get("ts")?.as_i64()? * 1000,
                display,
                session_id: v.get("session_id").and_then(|p| p.as_str()).unwrap_or("").to_string(),
                runtime: CODEX,
                ..Default::default()
            })
        })
        .collect();
    assign_ids("x", &mut out);
    out
}

/// Both histories, newest first.
pub fn read_all(roots: &super::index::Roots) -> (Vec<Prompt>, Vec<Value>) {
    let mut all = Vec::new();
    let mut sources = Vec::new();
    for (file, runtime, parse) in [
        (roots.claude.join("history.jsonl"), CLAUDE, parse_claude as fn(&str) -> Vec<Prompt>),
        (roots.codex.join("history.jsonl"), CODEX, parse_codex as fn(&str) -> Vec<Prompt>),
    ] {
        let text = std::fs::read_to_string(&file).ok();
        let list = text.as_deref().map(parse).unwrap_or_default();
        sources.push(serde_json::json!({ "runtime": runtime, "file": crate::util::tilde(&file), "exists": text.is_some(), "prompts": list.len() }));
        all.extend(list);
    }
    all.sort_by(|a, b| b.ms.cmp(&a.ms));
    (all, sources)
}

pub fn words(text: &str) -> usize {
    text.split_whitespace().count()
}

/// The fields of a prompt every screen shows.
pub fn row(p: &Prompt) -> Value {
    serde_json::json!({
        "id": p.id,
        "time": iso_from_ms(p.ms),
        "text": clip(&redact(&p.display), 200),
        "full": cap(&redact(&p.display), 4000),
        "words": words(&p.display),
        "pastes": p.pasted.len(),
        "runtime": p.runtime,
        "sessionId": if p.session_id.is_empty() { Value::Null } else { Value::String(p.session_id.clone()) },
    })
}

#[cfg(test)]
pub(crate) const CLAUDE_HISTORY: &str = r#"{"display":"fix the saved search filters","pastedContents":{},"timestamp":1798043400000,"project":"/Users/me/projects/jobbing","sessionId":"11111111-2222-3333-4444-555555555555"}
{"display":"use this log [Pasted text #1 +2 lines] and fix it","pastedContents":{"1":{"id":1,"type":"text","content":"line one\nline two"}},"timestamp":1798043500000,"project":"/Users/me/projects/jobbing","sessionId":"11111111-2222-3333-4444-555555555555"}
{"display":"/clear","pastedContents":{},"timestamp":1798043500000,"project":"/Users/me/projects/site","sessionId":"99999999-2222-3333-4444-555555555555"}
not json
{"display":"   ","pastedContents":{},"timestamp":1798043600000,"project":"/x","sessionId":"s"}
"#;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_claude_history() {
        let list = parse_claude(CLAUDE_HISTORY);
        assert_eq!(list.len(), 3, "the broken line and the blank prompt are left out");
        assert_eq!(list[0].id, "c1798043400000");
        assert_eq!(list[1].id, "c1798043500000");
        assert_eq!(list[2].id, "c1798043500000.1", "two prompts in the same millisecond get different ids");
        assert_eq!(list[0].project, "/Users/me/projects/jobbing");
        assert_eq!(list[1].full(), "use this log line one\nline two and fix it");
        assert_eq!(list[0].full(), "fix the saved search filters");
    }

    #[test]
    fn reads_codex_history() {
        let list = parse_codex("{\"session_id\":\"01a299b9-f7e0-7623-87c1-4768f20cb8f0\",\"ts\":1798043400,\"text\":\"make the notes editor autosave\"}\n");
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].ms, 1798043400000);
        assert_eq!(list[0].id, "x1798043400000");
        assert_eq!(list[0].runtime, "Codex");
    }

    #[test]
    fn rows_are_short_and_hide_keys() {
        let mut p = parse_claude(CLAUDE_HISTORY).remove(0);
        p.display = format!("deploy with token=abcdefgh12345678 {}", "word ".repeat(100));
        let r = row(&p);
        assert!(r["text"].as_str().unwrap().chars().count() <= 200);
        assert!(!r["full"].as_str().unwrap().contains("abcdefgh12345678"));
        assert_eq!(r["words"], 103);
    }
}
