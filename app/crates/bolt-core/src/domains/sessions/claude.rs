//! Reads a Claude Code transcript (`~/.claude/projects/<folder>/<session id>.jsonl`).
//!
//! Transcripts grow to 100 MB, most of it request records and tool output this app never shows. So lines
//! whose type is not needed are skipped before any JSON is parsed, and the rest are read into structs that
//! name only the fields used: everything else is passed over without being copied.

use super::model::{clean_prompt, clip, AgentCall, Parsed, PromptAt, PullRequest, Tail, CLAUDE};
use serde::de::{Deserializer, IgnoredAny, MapAccess, SeqAccess, Visitor};
use serde::Deserialize;
use std::collections::HashMap;
use std::fmt;

/// Only real GitHub pull request addresses are kept: the page offers to open them in the browser.
static PR_URL: once_cell::sync::Lazy<regex::Regex> = once_cell::sync::Lazy::new(|| regex::Regex::new(r"^https://github\.com/[\w.-]+/[\w.-]+/pull/\d+$").unwrap());

const WANTED: [&str; 8] = ["user", "assistant", "system", "ai-title", "custom-title", "pr-link", "permission-mode", "agent-name"];

/// Accepts any JSON value and keeps it only when it is a string. A field of an unexpected type then
/// reads as missing and the rest of the line is still used.
fn lenient<'de, D: Deserializer<'de>>(d: D) -> Result<Option<String>, D::Error> {
    struct V;
    impl<'de> Visitor<'de> for V {
        type Value = Option<String>;
        fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
            f.write_str("anything")
        }
        fn visit_str<E>(self, v: &str) -> Result<Self::Value, E> {
            Ok(Some(v.to_string()))
        }
        fn visit_string<E>(self, v: String) -> Result<Self::Value, E> {
            Ok(Some(v))
        }
        fn visit_bool<E>(self, _: bool) -> Result<Self::Value, E> {
            Ok(None)
        }
        fn visit_i64<E>(self, _: i64) -> Result<Self::Value, E> {
            Ok(None)
        }
        fn visit_u64<E>(self, _: u64) -> Result<Self::Value, E> {
            Ok(None)
        }
        fn visit_f64<E>(self, _: f64) -> Result<Self::Value, E> {
            Ok(None)
        }
        fn visit_unit<E>(self) -> Result<Self::Value, E> {
            Ok(None)
        }
        fn visit_none<E>(self) -> Result<Self::Value, E> {
            Ok(None)
        }
        fn visit_some<D2: Deserializer<'de>>(self, d: D2) -> Result<Self::Value, D2::Error> {
            d.deserialize_any(V)
        }
        fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Self::Value, A::Error> {
            while seq.next_element::<IgnoredAny>()?.is_some() {}
            Ok(None)
        }
        fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Self::Value, A::Error> {
            while map.next_entry::<IgnoredAny, IgnoredAny>()?.is_some() {}
            Ok(None)
        }
    }
    d.deserialize_any(V)
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
struct Line {
    #[serde(rename = "type", deserialize_with = "lenient")]
    kind: Option<String>,
    #[serde(deserialize_with = "lenient")]
    timestamp: Option<String>,
    #[serde(deserialize_with = "lenient")]
    cwd: Option<String>,
    #[serde(deserialize_with = "lenient")]
    git_branch: Option<String>,
    is_sidechain: Option<bool>,
    is_meta: Option<bool>,
    is_compact_summary: Option<bool>,
    message: Option<Msg>,
    #[serde(deserialize_with = "lenient")]
    ai_title: Option<String>,
    #[serde(deserialize_with = "lenient")]
    custom_title: Option<String>,
    #[serde(deserialize_with = "lenient")]
    agent_name: Option<String>,
    #[serde(deserialize_with = "lenient")]
    permission_mode: Option<String>,
    #[serde(deserialize_with = "lenient")]
    version: Option<String>,
    #[serde(deserialize_with = "lenient")]
    entrypoint: Option<String>,
    #[serde(deserialize_with = "lenient")]
    subtype: Option<String>,
    duration_ms: Option<f64>,
    #[serde(deserialize_with = "lenient")]
    pr_url: Option<String>,
    pr_number: Option<u64>,
    #[serde(deserialize_with = "lenient")]
    pr_repository: Option<String>,
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct Msg {
    #[serde(deserialize_with = "lenient")]
    id: Option<String>,
    #[serde(deserialize_with = "lenient")]
    model: Option<String>,
    #[serde(deserialize_with = "lenient")]
    stop_reason: Option<String>,
    content: Content,
    usage: Option<Usage>,
}

#[derive(Deserialize, Default, Clone, Copy)]
#[serde(default)]
struct Usage {
    input_tokens: Option<u64>,
    cache_creation_input_tokens: Option<u64>,
    cache_read_input_tokens: Option<u64>,
    output_tokens: Option<u64>,
}

#[derive(Default)]
enum Content {
    Text(String),
    Blocks(Vec<Block>),
    #[default]
    Nothing,
}

impl<'de> Deserialize<'de> for Content {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        struct V;
        impl<'de> Visitor<'de> for V {
            type Value = Content;
            fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
                f.write_str("text or a list of blocks")
            }
            fn visit_str<E>(self, v: &str) -> Result<Content, E> {
                Ok(Content::Text(v.to_string()))
            }
            fn visit_string<E>(self, v: String) -> Result<Content, E> {
                Ok(Content::Text(v))
            }
            fn visit_unit<E>(self) -> Result<Content, E> {
                Ok(Content::Nothing)
            }
            fn visit_none<E>(self) -> Result<Content, E> {
                Ok(Content::Nothing)
            }
            fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Content, A::Error> {
                let mut blocks = Vec::new();
                while let Some(b) = seq.next_element::<Block>()? {
                    blocks.push(b);
                }
                Ok(Content::Blocks(blocks))
            }
            fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Content, A::Error> {
                while map.next_entry::<IgnoredAny, IgnoredAny>()?.is_some() {}
                Ok(Content::Nothing)
            }
        }
        d.deserialize_any(V)
    }
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct Block {
    #[serde(rename = "type", deserialize_with = "lenient")]
    kind: Option<String>,
    #[serde(deserialize_with = "lenient")]
    text: Option<String>,
    #[serde(deserialize_with = "lenient")]
    name: Option<String>,
    #[serde(deserialize_with = "lenient")]
    id: Option<String>,
    input: Option<Input>,
}

/// The few tool arguments worth showing. A file's new contents and a subagent's prompt are never read.
#[derive(Deserialize, Default)]
#[serde(default)]
struct Input {
    #[serde(deserialize_with = "lenient")]
    file_path: Option<String>,
    #[serde(deserialize_with = "lenient")]
    notebook_path: Option<String>,
    #[serde(deserialize_with = "lenient")]
    description: Option<String>,
    #[serde(deserialize_with = "lenient")]
    subagent_type: Option<String>,
    #[serde(deserialize_with = "lenient")]
    command: Option<String>,
    #[serde(deserialize_with = "lenient")]
    pattern: Option<String>,
    #[serde(deserialize_with = "lenient")]
    url: Option<String>,
    #[serde(deserialize_with = "lenient")]
    query: Option<String>,
    #[serde(deserialize_with = "lenient")]
    skill: Option<String>,
}

fn leading_type(raw: &[u8]) -> Option<&str> {
    let rest = raw.strip_prefix(b"{\"type\":\"")?;
    let end = rest.iter().position(|b| *b == b'"')?;
    std::str::from_utf8(&rest[..end]).ok()
}

/// What the operator typed in a user entry, and whether the entry is really a tool's result.
fn user_text(content: &Content) -> (String, bool) {
    match content {
        Content::Text(t) => (t.clone(), false),
        Content::Blocks(blocks) => {
            let mut parts = Vec::new();
            let mut result = false;
            for b in blocks {
                match b.kind.as_deref() {
                    Some("tool_result") => result = true,
                    Some("text") => {
                        if let Some(t) = b.text.as_deref().filter(|t| !t.trim_start().starts_with("<system-reminder")) {
                            parts.push(t);
                        }
                    }
                    _ => {}
                }
            }
            (parts.join("\n"), result)
        }
        Content::Nothing => (String::new(), false),
    }
}

/// A short line saying what a tool call was about.
fn describe(name: &str, input: Option<&Input>) -> String {
    let Some(i) = input else { return name.to_string() };
    let about = i
        .file_path
        .as_deref()
        .or(i.notebook_path.as_deref())
        .or(i.description.as_deref())
        .or(i.command.as_deref())
        .or(i.pattern.as_deref())
        .or(i.url.as_deref())
        .or(i.query.as_deref())
        .or(i.skill.as_deref());
    match about {
        Some(a) => format!("{name}: {}", clip(a, 160)),
        None => name.to_string(),
    }
}

/// Reads one transcript. `id` is the session id (the file's name).
pub fn parse(id: &str, bytes: &[u8]) -> Parsed {
    parse_with(id, bytes, false)
}

/// Reads a subagent's transcript (`<session>/subagents/agent-<id>.jsonl`). Every line of one is marked
/// as a sidechain, so those lines are kept here where `parse` leaves them out.
pub fn parse_agent(id: &str, bytes: &[u8]) -> Parsed {
    parse_with(id, bytes, true)
}

fn parse_with(id: &str, bytes: &[u8], sidechain: bool) -> Parsed {
    let mut p = Parsed::default();
    p.summary.id = id.to_string();
    p.summary.runtime = CLAUDE.to_string();
    // The same reply is written once per block, each time with its token count. Count each reply once.
    let mut usage: HashMap<String, (Option<i64>, Usage)> = HashMap::new();
    let mut unnamed = 0u64;
    let (mut custom, mut generated, mut named) = (String::new(), String::new(), String::new());
    let mut active_ms = 0f64;
    let mut tail = Tail::default();

    for (n, raw) in bytes.split(|b| *b == b'\n').enumerate() {
        p.at_line = n + 1;
        if raw.len() < 2 {
            continue;
        }
        if let Some(kind) = leading_type(raw) {
            if !WANTED.contains(&kind) {
                continue;
            }
        }
        let Ok(line) = serde_json::from_slice::<Line>(raw) else { continue };
        let Some(kind) = line.kind.as_deref() else { continue };
        match kind {
            "custom-title" => custom = line.custom_title.unwrap_or(custom),
            "ai-title" => generated = line.ai_title.unwrap_or(generated),
            "agent-name" => named = line.agent_name.unwrap_or(named),
            "permission-mode" => p.summary.permission_mode = line.permission_mode.unwrap_or_default(),
            "pr-link" => {
                if let Some(url) = line.pr_url.filter(|u| PR_URL.is_match(u)) {
                    if !p.prs.iter().any(|x| x.url == url) {
                        p.prs.push(PullRequest {
                            url,
                            number: line.pr_number.unwrap_or(0),
                            repository: line.pr_repository.unwrap_or_default(),
                            time: line.timestamp.unwrap_or_default(),
                        });
                    }
                }
            }
            "system" => {
                if line.is_sidechain == Some(true) && !sidechain {
                    continue;
                }
                p.see(line.timestamp.as_deref());
                if line.subtype.as_deref() == Some("turn_duration") {
                    active_ms += line.duration_ms.unwrap_or(0.0);
                }
            }
            "user" | "assistant" => {
                if line.is_sidechain == Some(true) && !sidechain {
                    continue; // an older transcript's subagent lines: not this session's own turns
                }
                let hour = p.see(line.timestamp.as_deref());
                let time = line.timestamp.clone().unwrap_or_default();
                if let Some(cwd) = line.cwd.filter(|c| c.starts_with('/')) {
                    if p.summary.cwd.is_empty() {
                        p.summary.cwd = cwd;
                    }
                }
                if let Some(b) = line.git_branch.filter(|b| !b.is_empty() && b != "HEAD") {
                    p.summary.branch = b;
                }
                if let Some(v) = line.version {
                    p.summary.version = v;
                }
                if let Some(e) = line.entrypoint {
                    p.summary.entrypoint = e;
                }
                let Some(msg) = line.message else { continue };
                if kind == "user" {
                    let (text, is_result) = user_text(&msg.content);
                    if line.is_meta == Some(true) || line.is_compact_summary == Some(true) {
                        continue;
                    }
                    // A tool's result, or the operator cutting in, means no tool call is still waiting.
                    tail.tool_done();
                    if is_result && text.trim().is_empty() {
                        continue;
                    }
                    let Some(prompt) = clean_prompt(&text) else { continue };
                    tail.prompt();
                    p.say("You", &time, &prompt);
                    p.prompts.push(PromptAt { time, text: super::model::cap(&prompt, super::model::PROMPT_KEEP) });
                    if let Some(b) = p.bucket(hour) {
                        b.prompts += 1;
                    }
                    p.summary.ended_turn = false;
                } else {
                    if let Some(m) = msg.model.filter(|m| !m.is_empty() && !m.starts_with('<')) {
                        if !p.summary.models.contains(&m) {
                            p.summary.models.push(m);
                        }
                    }
                    if let Some(u) = msg.usage {
                        let key = msg.id.clone().unwrap_or_else(|| {
                            unnamed += 1;
                            format!("#{unnamed}")
                        });
                        usage.insert(key, (hour, u));
                    }
                    p.summary.replies += 1;
                    p.summary.ended_turn = matches!(msg.stop_reason.as_deref(), Some("end_turn") | Some("stop_sequence"));
                    if let Content::Blocks(blocks) = &msg.content {
                        for b in blocks {
                            match b.kind.as_deref() {
                                Some("text") => {
                                    let Some(t) = b.text.as_deref().filter(|t| !t.trim().is_empty()) else { continue };
                                    tail.text(t);
                                    p.say("Agent", &time, t);
                                    p.last_reply = super::model::cap(t, 6000);
                                    p.last_reply_time = time.clone();
                                }
                                Some("tool_use") => {
                                    let name = b.name.as_deref().unwrap_or("tool");
                                    tail.tool_use(name);
                                    p.tool(name, &time);
                                    if let Some(bk) = p.bucket(hour) {
                                        bk.tools += 1;
                                    }
                                    p.say("Tool", &time, &describe(name, b.input.as_ref()));
                                    let Some(input) = b.input.as_ref() else { continue };
                                    match name {
                                        "Edit" | "MultiEdit" | "Write" | "NotebookEdit" => {
                                            if let Some(path) = input.file_path.as_deref().or(input.notebook_path.as_deref()) {
                                                p.file(path, name == "Write", &time);
                                            }
                                        }
                                        "Agent" | "Task" => p.agents.push(AgentCall {
                                            tool_use_id: b.id.clone().unwrap_or_default(),
                                            agent_type: input.subagent_type.clone().unwrap_or_else(|| "general-purpose".into()),
                                            description: clip(input.description.as_deref().unwrap_or(""), 120),
                                            time: time.clone(),
                                        }),
                                        _ => {}
                                    }
                                }
                                _ => {}
                            }
                        }
                    }
                }
            }
            _ => {}
        }
    }

    for (hour, u) in usage.into_values() {
        let fresh = u.input_tokens.unwrap_or(0) + u.cache_creation_input_tokens.unwrap_or(0);
        p.summary.tokens_in += fresh;
        p.summary.tokens_cached += u.cache_read_input_tokens.unwrap_or(0);
        p.summary.tokens_out += u.output_tokens.unwrap_or(0);
        if let Some(b) = p.bucket(hour) {
            b.tokens_in += fresh;
            b.tokens_out += u.output_tokens.unwrap_or(0);
        }
    }
    p.summary.active_secs = (active_ms / 1000.0).round() as i64;
    if p.summary.replies > 0 {
        p.summary.last_turn = tail.last_turn().to_string();
    }
    let title = [custom, generated, named].into_iter().find(|t| !t.trim().is_empty()).unwrap_or_default();
    p.summary.title = clip(&title, 100);
    p.finish();
    p
}

#[cfg(test)]
pub(crate) const SAMPLE: &str = r#"{"type":"permission-mode","permissionMode":"plan","sessionId":"s1"}
{"type":"api-request","sessionId":"s1","params":{"model":"never-read"},"this is not even valid json
{"parentUuid":null,"isSidechain":false,"type":"user","message":{"role":"user","content":"fix the saved search filters"},"timestamp":"2026-12-23T16:30:00.000Z","cwd":"/Users/me/projects/jobbing","gitBranch":"feat/filters","version":"2.4.1","entrypoint":"cli","sessionId":"s1"}
{"parentUuid":"a","isSidechain":false,"type":"assistant","message":{"id":"msg_1","model":"claude-opus-5-6","role":"assistant","stop_reason":"tool_use","content":[{"type":"text","text":"Reading the filter code."}],"usage":{"input_tokens":10,"cache_creation_input_tokens":100,"cache_read_input_tokens":1000,"output_tokens":5}},"timestamp":"2026-12-23T16:30:05.000Z","cwd":"/Users/me/projects/jobbing","gitBranch":"feat/filters"}
{"parentUuid":"b","isSidechain":false,"type":"assistant","message":{"id":"msg_1","model":"claude-opus-5-6","role":"assistant","stop_reason":"tool_use","content":[{"type":"tool_use","id":"toolu_1","name":"Edit","input":{"file_path":"/Users/me/projects/jobbing/src/filters.ts","old_string":"a","new_string":"b"}}],"usage":{"input_tokens":10,"cache_creation_input_tokens":100,"cache_read_input_tokens":1000,"output_tokens":40}},"timestamp":"2026-12-23T16:30:06.000Z"}
{"parentUuid":"c","isSidechain":false,"type":"user","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"toolu_1","content":"a very long result that is never copied"}]},"timestamp":"2026-12-23T16:30:07.000Z","toolUseResult":{"filePath":"x"}}
{"parentUuid":"d","isSidechain":false,"type":"assistant","message":{"id":"msg_2","model":"claude-opus-5-6","role":"assistant","stop_reason":"tool_use","content":[{"type":"tool_use","id":"toolu_2","name":"Agent","input":{"description":"Find the query builder","subagent_type":"Explore","prompt":"long"}},{"type":"tool_use","id":"toolu_3","name":"Write","input":{"file_path":"/Users/me/projects/jobbing/src/new.ts","content":"x"}},{"type":"tool_use","id":"toolu_4","name":"mcp__db__run","input":{"query":{"not":"a string"},"description":7}}],"usage":{"input_tokens":1,"output_tokens":20}},"timestamp":"2026-12-23T17:10:00.000Z"}
{"parentUuid":"e","isSidechain":true,"type":"assistant","message":{"id":"msg_side","model":"claude-haiku","role":"assistant","content":[{"type":"text","text":"sidechain"}],"usage":{"input_tokens":999,"output_tokens":999}},"timestamp":"2026-12-23T17:10:01.000Z"}
{"parentUuid":"f","isSidechain":false,"type":"user","isMeta":true,"message":{"role":"user","content":"<system-reminder>ignore</system-reminder>"},"timestamp":"2026-12-23T17:11:00.000Z"}
{"parentUuid":"g","isSidechain":false,"type":"user","message":{"role":"user","content":[{"type":"text","text":"<system-reminder>context</system-reminder>"},{"type":"text","text":"now add the empty state"}]},"timestamp":"2026-12-23T17:12:00.000Z"}
{"parentUuid":"h","isSidechain":false,"type":"assistant","message":{"id":"msg_3","model":"claude-opus-5-6","role":"assistant","stop_reason":"end_turn","content":[{"type":"text","text":"Done. The empty state is in."}],"usage":{"input_tokens":2,"output_tokens":9}},"timestamp":"2026-12-23T17:42:00.000Z"}
{"parentUuid":"i","isSidechain":false,"type":"system","subtype":"turn_duration","durationMs":90000,"timestamp":"2026-12-23T17:42:01.000Z"}
{"type":"ai-title","aiTitle":"Saved-search filters","sessionId":"s1"}
{"type":"pr-link","sessionId":"s1","prNumber":58,"prUrl":"https://github.com/me/jobbing/pull/58","prRepository":"me/jobbing","timestamp":"2026-12-23T17:43:00.000Z"}
"#;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_a_transcript() {
        let p = parse("s1", SAMPLE.as_bytes());
        let s = &p.summary;
        assert_eq!(s.title, "Saved-search filters");
        assert_eq!(s.cwd, "/Users/me/projects/jobbing");
        assert_eq!(s.branch, "feat/filters");
        assert_eq!(s.turns, 2, "the reminder and the tool result are not prompts");
        assert_eq!(p.prompts[1].text, "now add the empty state");
        assert_eq!(s.models, vec!["claude-opus-5-6"]);
        assert_eq!(s.permission_mode, "plan");
        assert_eq!(s.started.as_deref(), Some("2026-12-23T16:30:00Z"));
        assert_eq!(s.last_active.as_deref(), Some("2026-12-23T17:42:01Z"));
        assert_eq!(s.active_secs, 90);
        assert!(s.ended_turn);
        assert_eq!(p.last_reply, "Done. The empty state is in.");
    }

    #[test]
    fn counts_each_reply_once_and_skips_sidechains() {
        let p = parse("s1", SAMPLE.as_bytes());
        // msg_1 appears twice; its last line wins: 10 + 100 in, 40 out.
        assert_eq!(p.summary.tokens_in, 110 + 1 + 2);
        assert_eq!(p.summary.tokens_cached, 1000);
        assert_eq!(p.summary.tokens_out, 40 + 20 + 9);
        assert!(!p.summary.models.iter().any(|m| m == "claude-haiku"));
    }

    #[test]
    fn collects_tools_files_and_subagents() {
        let p = parse("s1", SAMPLE.as_bytes());
        assert_eq!(p.tools["Edit"].0, 1);
        assert_eq!(p.tools["mcp__db__run"].0, 1, "an argument of an unexpected type does not lose the line");
        assert_eq!(p.summary.tool_calls, 4);
        assert_eq!(p.files["/Users/me/projects/jobbing/src/filters.ts"].edits, 1);
        assert_eq!(p.files["/Users/me/projects/jobbing/src/new.ts"].writes, 1);
        assert_eq!(p.agents.len(), 1);
        assert_eq!(p.agents[0].agent_type, "Explore");
        assert_eq!(p.agents[0].tool_use_id, "toolu_2");
        assert_eq!(p.prs[0].number, 58);
        let odd = parse("s3", br#"{"type":"pr-link","sessionId":"s3","prNumber":1,"prUrl":"https://example.com/x?y=github.com/a/b/pull/1"}"#);
        assert!(odd.prs.is_empty(), "only GitHub pull request addresses are kept");
        assert_eq!(p.buckets.len(), 2, "two different hours");
        assert!(p.timeline.iter().any(|e| e.role == "Tool" && e.text.starts_with("Edit: /Users/me")));
    }

    /// A short transcript: one prompt, then the assistant lines given.
    fn tail_of(assistant_lines: &[&str]) -> String {
        let mut text = String::from(r#"{"type":"user","message":{"role":"user","content":"go on"},"timestamp":"2026-12-23T16:30:00.000Z","cwd":"/Users/me/projects/jobbing"}"#);
        text.push('\n');
        for l in assistant_lines {
            text.push_str(l);
            text.push('\n');
        }
        text
    }

    #[test]
    fn says_how_the_transcript_ends() {
        let said = |stop: &str, text: &str| format!(r#"{{"type":"assistant","message":{{"id":"m","model":"claude-opus-5-6","stop_reason":"{stop}","content":[{{"type":"text","text":"{text}"}}]}},"timestamp":"2026-12-23T16:31:00.000Z"}}"#);
        let used = |name: &str| format!(r#"{{"type":"assistant","message":{{"id":"m2","model":"claude-opus-5-6","stop_reason":"tool_use","content":[{{"type":"tool_use","id":"t1","name":"{name}","input":{{}}}}]}},"timestamp":"2026-12-23T16:32:00.000Z"}}"#);
        let result = r#"{"type":"user","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"t1","content":"ok"}]},"timestamp":"2026-12-23T16:33:00.000Z"}"#;
        let reminder = r#"{"type":"user","isMeta":true,"message":{"role":"user","content":"<system-reminder>x</system-reminder>"},"timestamp":"2026-12-23T16:33:30.000Z"}"#;
        let interrupted = r#"{"type":"user","message":{"role":"user","content":[{"type":"text","text":"[Request interrupted by user for tool use]"}]},"timestamp":"2026-12-23T16:34:00.000Z"}"#;

        assert_eq!(parse("s", SAMPLE.as_bytes()).summary.last_turn, "turn-ended");
        assert_eq!(parse("s", tail_of(&[&said("end_turn", "Should I push it?")]).as_bytes()).summary.last_turn, "question");
        assert_eq!(parse("s", tail_of(&[&said("end_turn", "Pushed. **Shall I open the PR?**")]).as_bytes()).summary.last_turn, "question");
        assert_eq!(parse("s", tail_of(&[&said("end_turn", "Pushed.")]).as_bytes()).summary.last_turn, "turn-ended");
        let waiting = tail_of(&[&said("tool_use", "Running the tests."), &used("Bash")]);
        assert_eq!(parse("s", waiting.as_bytes()).summary.last_turn, "permission", "a tool call with no result yet");
        let answered = tail_of(&[&said("tool_use", "Running the tests."), &used("Bash"), reminder, result, &said("end_turn", "All green.")]);
        assert_eq!(parse("s", answered.as_bytes()).summary.last_turn, "turn-ended");
        let asked = tail_of(&[&said("tool_use", "One thing first."), &used("AskUserQuestion")]);
        assert_eq!(parse("s", asked.as_bytes()).summary.last_turn, "question");
        let cut = tail_of(&[&said("tool_use", "Running the tests."), &used("Bash"), interrupted]);
        assert_eq!(parse("s", cut.as_bytes()).summary.last_turn, "turn-ended", "the operator cut in, so nothing waits for approval");
        assert_eq!(parse("s", tail_of(&[]).as_bytes()).summary.last_turn, "", "no reply yet, nothing to say");
    }

    #[test]
    fn an_empty_transcript_has_no_content() {
        let p = parse("s2", b"{\"type\":\"mode\",\"mode\":\"x\"}\n");
        assert!(!p.has_content());
        assert_eq!(p.summary.title, "Session s2");
    }
}
