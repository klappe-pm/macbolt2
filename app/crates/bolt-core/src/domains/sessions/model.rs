//! What a transcript is boiled down to, plus small text helpers shared by the parsers.

use chrono::{DateTime, Utc};
use once_cell::sync::Lazy;
use regex::Regex;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

pub const CLAUDE: &str = "Claude Code";
pub const CODEX: &str = "Codex";

/// One row of the sessions index. Small enough to cache for every transcript on the Mac.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Summary {
    pub id: String,
    pub runtime: String,
    pub cwd: String,
    pub title: String,
    pub first_prompt: String,
    pub started: Option<String>,
    pub last_active: Option<String>,
    /// From the first entry to the last.
    pub duration_secs: i64,
    /// Time the agent spent working, as the runtime recorded it per turn.
    pub active_secs: i64,
    /// Prompts the operator sent.
    pub turns: u32,
    /// Messages the agent wrote back.
    pub replies: u32,
    pub models: Vec<String>,
    pub tokens_in: u64,
    pub tokens_cached: u64,
    pub tokens_out: u64,
    pub branch: String,
    pub tool_calls: u32,
    pub files_touched: u32,
    pub subagents: u32,
    /// True when the last thing in the transcript is the agent finishing its turn.
    pub ended_turn: bool,
    /// How the transcript ends, for a session whose process is idle: "question" (the agent's last text
    /// asks something, or it called AskUserQuestion), "permission" (a tool call has no result yet, so the
    /// runtime is waiting for approval) or "turn-ended" (it finished and said so). Empty when nothing was read.
    pub last_turn: String,
    pub permission_mode: String,
    pub version: String,
    pub entrypoint: String,
    /// Set for helper threads another session started (Codex reviews); they are not listed on their own.
    pub parent_id: Option<String>,
    pub pull_requests: u32,
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct PromptAt {
    pub time: String,
    pub text: String,
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct FileTouch {
    pub edits: u32,
    pub writes: u32,
    pub first: String,
    pub last: String,
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct AgentCall {
    pub tool_use_id: String,
    pub agent_type: String,
    pub description: String,
    pub time: String,
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct Bucket {
    pub prompts: u32,
    pub tools: u32,
    pub tokens_in: u64,
    pub tokens_out: u64,
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct Entry {
    /// "You", "Agent" or "Tool".
    pub role: &'static str,
    pub time: String,
    pub text: String,
    /// The line of the transcript it was read from, counted from 1. Lets the page open the file there.
    pub line: usize,
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct PullRequest {
    pub url: String,
    pub number: u64,
    pub repository: String,
    pub time: String,
}

/// Everything read from one transcript. The index keeps only `summary`.
#[derive(Debug, Default)]
pub struct Parsed {
    pub summary: Summary,
    pub prompts: Vec<PromptAt>,
    /// Tool name to (times used, last used).
    pub tools: BTreeMap<String, (u32, String)>,
    pub files: BTreeMap<String, FileTouch>,
    pub agents: Vec<AgentCall>,
    /// Hours since 1970 (UTC) to what happened in that hour.
    pub buckets: BTreeMap<i64, Bucket>,
    pub last_reply: String,
    pub last_reply_time: String,
    pub timeline: Vec<Entry>,
    pub prs: Vec<PullRequest>,
    /// The transcript line being read, counted from 1. The parsers set it; `say` records it.
    pub at_line: usize,
    first: Option<DateTime<Utc>>,
    last: Option<DateTime<Utc>>,
}

impl Parsed {
    /// Notes an entry's time and returns its hour bucket.
    pub fn see(&mut self, timestamp: Option<&str>) -> Option<i64> {
        let t = parse_time(timestamp?)?;
        if self.first.map(|f| t < f).unwrap_or(true) {
            self.first = Some(t);
        }
        if self.last.map(|l| t > l).unwrap_or(true) {
            self.last = Some(t);
        }
        Some(t.timestamp().div_euclid(3600))
    }

    pub fn bucket(&mut self, hour: Option<i64>) -> Option<&mut Bucket> {
        hour.map(|h| self.buckets.entry(h).or_default())
    }

    pub fn tool(&mut self, name: &str, time: &str) {
        let slot = self.tools.entry(name.to_string()).or_insert((0, String::new()));
        slot.0 += 1;
        slot.1 = time.to_string();
        self.summary.tool_calls += 1;
    }

    pub fn file(&mut self, path: &str, write: bool, time: &str) {
        let slot = self.files.entry(path.to_string()).or_default();
        if write {
            slot.writes += 1;
        } else {
            slot.edits += 1;
        }
        if slot.first.is_empty() {
            slot.first = time.to_string();
        }
        slot.last = time.to_string();
    }

    pub fn say(&mut self, role: &'static str, time: &str, text: &str) {
        self.timeline.push(Entry { role, time: time.to_string(), text: clip(&redact(text), 240), line: self.at_line });
    }

    /// Fills in the totals once every line has been read.
    pub fn finish(&mut self) {
        let s = &mut self.summary;
        s.started = self.first.map(iso);
        s.last_active = self.last.map(iso);
        s.duration_secs = match (self.first, self.last) {
            (Some(a), Some(b)) => (b - a).num_seconds().max(0),
            _ => 0,
        };
        s.files_touched = self.files.len() as u32;
        s.subagents = self.agents.len() as u32;
        s.pull_requests = self.prs.len() as u32;
        s.turns = self.prompts.len() as u32;
        if s.first_prompt.is_empty() {
            // A bare slash command ("/clear") says nothing about the session; prefer the first real prompt.
            let telling = self.prompts.iter().find(|p| !p.text.starts_with('/') || p.text.contains(' '));
            s.first_prompt = telling.or(self.prompts.first()).map(|p| clip(&p.text, 280)).unwrap_or_default();
        }
        if s.title.is_empty() {
            s.title = clip(&s.first_prompt, 100);
        }
        if s.title.is_empty() {
            s.title = format!("Session {}", s.id.chars().take(8).collect::<String>());
        }
    }

    /// False for a transcript nobody typed into and no agent answered in.
    pub fn has_content(&self) -> bool {
        self.summary.turns > 0 || self.summary.replies > 0
    }
}

pub const QUESTION: &str = "question";
pub const PERMISSION: &str = "permission";
pub const TURN_ENDED: &str = "turn-ended";
/// The tool Claude Code uses to put a question to the operator.
pub const ASK_TOOL: &str = "AskUserQuestion";

/// Tracks the tail of a transcript while it is read, to say what the agent is waiting on at the end.
#[derive(Debug, Default, Clone, PartialEq)]
pub struct Tail {
    /// The tool call with no result yet, by name.
    pub pending: Option<String>,
    /// The agent's last text block ends with a question mark.
    pub asked: bool,
}

impl Tail {
    pub fn text(&mut self, text: &str) {
        self.asked = ends_with_question(text);
    }
    pub fn tool_use(&mut self, name: &str) {
        self.pending = Some(name.to_string());
    }
    /// A tool result, an answer or an interruption: the runtime is no longer waiting on a tool.
    pub fn tool_done(&mut self) {
        self.pending = None;
    }
    /// The operator typed something: the agent's turn starts over.
    pub fn prompt(&mut self) {
        self.pending = None;
        self.asked = false;
    }
    pub fn last_turn(&self) -> &'static str {
        match self.pending.as_deref() {
            Some(ASK_TOOL) => QUESTION,
            Some(_) => PERMISSION,
            None if self.asked => QUESTION,
            None => TURN_ENDED,
        }
    }
}

/// True when a reply ends on a question, allowing closing markdown and quotes after the mark.
pub fn ends_with_question(text: &str) -> bool {
    let t = text.trim_end().trim_end_matches(|c: char| matches!(c, '*' | '_' | ')' | ']' | '"' | '\'' | '”' | '’' | '`') || c.is_whitespace());
    t.ends_with('?') || t.ends_with('？')
}

pub fn parse_time(text: &str) -> Option<DateTime<Utc>> {
    DateTime::parse_from_rfc3339(text).ok().map(|t| t.with_timezone(&Utc))
}

pub fn iso(t: DateTime<Utc>) -> String {
    t.to_rfc3339_opts(chrono::SecondsFormat::Secs, true)
}

pub fn iso_from_ms(ms: i64) -> Option<String> {
    DateTime::<Utc>::from_timestamp_millis(ms).map(iso)
}

/// One line of text, at most `limit` characters, control characters removed.
pub fn clip(text: &str, limit: usize) -> String {
    let mut out = String::with_capacity(text.len().min(limit * 4));
    let mut space = false;
    let mut count = 0;
    for ch in text.trim().chars() {
        let ch = if ch.is_control() || ch.is_whitespace() { ' ' } else { ch };
        if ch == ' ' {
            if space {
                continue;
            }
            space = true;
        } else {
            space = false;
        }
        if count + 1 >= limit && limit > 0 {
            out.push('…');
            return out;
        }
        out.push(ch);
        count += 1;
    }
    out
}

/// Keeps line breaks but caps the length. For text shown in full.
/// How much of a prompt a parse keeps: one past the most a launch passes on the command line, so
/// "Use again" can start a session with the prompt exactly as typed, and tell when it is too long.
pub const PROMPT_KEEP: usize = 60_001;

pub fn cap(text: &str, limit: usize) -> String {
    let trimmed = text.trim();
    if trimmed.chars().count() <= limit {
        return trimmed.to_string();
    }
    let mut out: String = trimmed.chars().take(limit).collect();
    out.push('…');
    out
}

static SECRET: Lazy<Regex> = Lazy::new(|| {
    Regex::new(
        r"(?x)
        sk-[A-Za-z0-9_\-]{16,}
        | gh[pousr]_[A-Za-z0-9]{20,}
        | github_pat_[A-Za-z0-9_]{20,}
        | xox[abprs]-[A-Za-z0-9\-]{10,}
        | AKIA[0-9A-Z]{16}
        | eyJ[A-Za-z0-9_\-]{16,}\.[A-Za-z0-9_\-]{10,}\.[A-Za-z0-9_\-]{10,}
        | (?i:bearer)\s+[A-Za-z0-9._\-]{20,}
        | (?i:(?:api[_-]?key|token|secret|password|passwd)\s*[=:]\s*)['\x22]?[A-Za-z0-9._/+\-]{12,}
        ",
    )
    .unwrap()
});

/// Hides anything that looks like a key or token before text leaves the core.
pub fn redact(text: &str) -> String {
    if SECRET.is_match(text) {
        SECRET.replace_all(text, "[hidden]").to_string()
    } else {
        text.to_string()
    }
}

static COMMAND_NAME: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?s)<command-name>\s*(.*?)\s*</command-name>").unwrap());
static COMMAND_ARGS: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?s)<command-args>\s*(.*?)\s*</command-args>").unwrap());

/// Turns a user entry into what the operator typed, or `None` for text the runtime wrote for itself
/// (reminders, command output, interruptions).
pub fn clean_prompt(text: &str) -> Option<String> {
    let t = text.trim();
    if t.is_empty() {
        return None;
    }
    if t.starts_with("<command-name>") || t.starts_with("<command-message>") {
        let name = COMMAND_NAME.captures(t).map(|c| c[1].to_string())?;
        let args = COMMAND_ARGS.captures(t).map(|c| c[1].to_string()).unwrap_or_default();
        let name = if name.starts_with('/') { name } else { format!("/{name}") };
        return Some(format!("{name} {args}").trim().to_string());
    }
    const OWN: [&str; 9] = [
        "<local-command",
        "<system-reminder",
        "<bash-",
        "<task-notification",
        "<user-prompt-submit-hook",
        "<environment_context",
        "<user_instructions",
        "<turn_aborted",
        "[Request interrupted",
    ];
    if OWN.iter().any(|p| t.starts_with(p)) || t.starts_with("Caveat: The messages below") || t.starts_with("# AGENTS.md instructions") {
        return None;
    }
    Some(t.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clip_makes_one_short_line() {
        assert_eq!(clip("  hello\n\n  world  ", 40), "hello world");
        assert_eq!(clip("abcdefghij", 5), "abcd…");
    }

    #[test]
    fn the_tail_says_what_the_agent_waits_on() {
        let mut t = Tail::default();
        assert_eq!(t.last_turn(), TURN_ENDED);
        t.text("Should I also update the docs?");
        assert_eq!(t.last_turn(), QUESTION);
        t.text("Which one: **the first or the second?**");
        assert_eq!(t.last_turn(), QUESTION, "markdown after the mark does not hide the question");
        t.text("Done.");
        assert_eq!(t.last_turn(), TURN_ENDED);
        t.tool_use("Bash");
        assert_eq!(t.last_turn(), PERMISSION, "a tool call with no result is waiting for approval");
        t.tool_done();
        assert_eq!(t.last_turn(), TURN_ENDED);
        t.tool_use(ASK_TOOL);
        assert_eq!(t.last_turn(), QUESTION);
        t.prompt();
        assert_eq!(t, Tail::default());
        assert!(ends_with_question("Ready to merge? "));
        assert!(!ends_with_question("A question? Not at the end."));
    }

    #[test]
    fn redact_hides_keys() {
        let out = redact("curl -H 'Authorization: Bearer abcdefghijklmnopqrstuvwxyz012345' x");
        assert!(!out.contains("abcdefghijklmnop"));
        assert!(out.contains("[hidden]"));
        assert_eq!(redact("git status"), "git status");
        assert!(!redact("export API_KEY=abcd1234efgh5678").contains("abcd1234efgh5678"));
    }

    #[test]
    fn clean_prompt_keeps_typed_text_and_slash_commands() {
        assert_eq!(clean_prompt(" fix the nav ").as_deref(), Some("fix the nav"));
        assert_eq!(
            clean_prompt("<command-message>review</command-message>\n<command-name>/review</command-name>\n<command-args>the diff</command-args>").as_deref(),
            Some("/review the diff")
        );
        assert_eq!(clean_prompt("<system-reminder>be nice</system-reminder>"), None);
        assert_eq!(clean_prompt("<local-command-stdout>ok</local-command-stdout>"), None);
        assert_eq!(clean_prompt("[Request interrupted by user]"), None);
    }
}
