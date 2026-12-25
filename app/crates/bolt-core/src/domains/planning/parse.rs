//! Parsers for plan files, task files, code comments, changelogs and launchd schedules.
//! Text in, rows out, so the tests can feed them samples.

use chrono::{Datelike, Duration, NaiveDate, NaiveDateTime, NaiveTime};
use once_cell::sync::Lazy;
use regex::Regex;

/// How an item is written in its file.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    /// `- [ ] text`: the only kind MacBolt can tick.
    Checkbox,
    /// A row of a table that has a status, step or dependency column.
    Row,
    /// `1. text` in a file with no checkboxes and no plan table.
    Step,
}

impl Kind {
    pub fn word(self) -> &'static str {
        match self {
            Kind::Checkbox => "checkbox",
            Kind::Row => "table row",
            Kind::Step => "numbered step",
        }
    }
}

#[derive(Debug, Clone)]
pub struct Item {
    /// 1-based line in the file.
    pub line: usize,
    pub kind: Kind,
    pub text: String,
    pub done: bool,
    /// One of: open, in progress, blocked, done.
    pub status: &'static str,
    /// The status as written in the file (empty for checkboxes and steps).
    pub status_text: String,
    pub section: String,
    pub section_line: usize,
    /// Position within its section, from 1.
    pub order: usize,
    /// The item's own label when it has one: `WI-90`, `3`.
    pub label: Option<String>,
    /// Every id-like cell of its row (`LANE-1`, `PR-1`): a "depends on" cell may name any of them.
    pub refs: Vec<String>,
    pub owner: Option<String>,
    pub blocked_by: Option<String>,
    pub due: Option<String>,
    pub priority: Option<String>,
    pub note: Option<String>,
}

static HEADING: Lazy<Regex> = Lazy::new(|| Regex::new(r"^(#{1,6})\s+(.+?)\s*#*\s*$").unwrap());
static CHECKBOX: Lazy<Regex> = Lazy::new(|| Regex::new(r"^(\s*(?:[-*+]|\d+[.)])\s+\[)([ xX])(\]\s+)(.*)$").unwrap());
static STEP: Lazy<Regex> = Lazy::new(|| Regex::new(r"^(\d{1,3})[.)]\s+(\S.*)$").unwrap());
static TABLE_RULE: Lazy<Regex> = Lazy::new(|| Regex::new(r"^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$").unwrap());
static LINK: Lazy<Regex> = Lazy::new(|| Regex::new(r"!?\[([^\]]*)\]\([^)]*\)").unwrap());
static ISO_KEYED: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r"(?i)(?:\b(?:due|by|deadline|before|target(?:ed)?)\b|📅|@due\()\s*(?:date\b)?[:\s(]*(?:on\s+)?(\d{4}-\d{2}-\d{2})").unwrap()
});
static NATURAL: Lazy<Regex> = Lazy::new(|| {
    Regex::new(
        r"(?i)\b(?:due|by|deadline|before)\b[:\s]+(?:on\s+)?(?:(\d{1,2})(?:st|nd|rd|th)?\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*|(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s+(\d{1,2})(?:st|nd|rd|th)?)(?:,?\s+(\d{4}))?",
    )
    .unwrap()
});
static ISO_ANY: Lazy<Regex> = Lazy::new(|| Regex::new(r"\b(\d{4}-\d{2}-\d{2})\b").unwrap());
static BLOCKED: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r"(?i)\b(?:blocked\s+(?:by|on)|depends\s+on|waits?\s+(?:for|on)|waiting\s+(?:for|on))\b[:\s]+([^.;|(]+)").unwrap()
});
static PRIORITY: Lazy<Regex> = Lazy::new(|| Regex::new(r"\b[Pp]([0-3])\b").unwrap());
static URGENT: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?i)\burgent\b").unwrap());
static BANG: Lazy<Regex> = Lazy::new(|| Regex::new(r"(^|\s)!{1,3}(\s|$)|\(!\)|!!").unwrap());
static OWNER_AT: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?:^|[\s(])@([A-Za-z][\w-]{1,38})\b").unwrap());
static OWNER_KEYED: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?i)\b(?:(?:owner|assignee)\s*:\s*|assigned to\s+)@?([A-Za-z][\w-]{1,38})").unwrap());

const MONTHS: [&str; 12] = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/// Removes the markdown that only decorates: links keep their words, emphasis and code marks go.
pub fn plain(text: &str) -> String {
    let t = LINK.replace_all(text, "$1");
    let t = t.replace("**", "").replace("__", "").replace('`', "");
    t.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn clip(text: &str, max: usize) -> String {
    if text.chars().count() <= max {
        text.to_string()
    } else {
        let cut: String = text.chars().take(max.saturating_sub(1)).collect();
        format!("{}…", cut.trim_end())
    }
}

fn valid_day(text: &str) -> Option<NaiveDate> {
    NaiveDate::parse_from_str(text, "%Y-%m-%d").ok()
}

/// The due date written in `text`, as `YYYY-MM-DD`.
/// A date counts when a word marks it ("due 2027-01-04", "by 26 Dec", "deadline: ...").
/// For an open item a bare ISO date also counts when it is after today, because a date that is
/// today or earlier is nearly always a note about when something happened.
pub fn due_date(text: &str, open: bool, today: NaiveDate) -> Option<String> {
    if let Some(c) = ISO_KEYED.captures(text) {
        if let Some(d) = valid_day(&c[1]) {
            return Some(d.to_string());
        }
    }
    if let Some(c) = NATURAL.captures(text) {
        let (day, month) = match (c.get(1), c.get(2), c.get(3), c.get(4)) {
            (Some(d), Some(m), _, _) => (d.as_str(), m.as_str()),
            (_, _, Some(m), Some(d)) => (d.as_str(), m.as_str()),
            _ => ("", ""),
        };
        let month_no = MONTHS.iter().position(|m| month.to_lowercase().starts_with(m)).map(|i| i as u32 + 1);
        if let (Ok(day), Some(month_no)) = (day.parse::<u32>(), month_no) {
            if let Some(year) = c.get(5).and_then(|y| y.as_str().parse::<i32>().ok()) {
                if let Some(d) = NaiveDate::from_ymd_opt(year, month_no, day) {
                    return Some(d.to_string());
                }
            } else if let Some(d) = NaiveDate::from_ymd_opt(today.year(), month_no, day) {
                // No year written: this year, or next year when that day is long gone.
                let d = if (today - d).num_days() > 180 { NaiveDate::from_ymd_opt(today.year() + 1, month_no, day).unwrap_or(d) } else { d };
                return Some(d.to_string());
            }
        }
    }
    if open {
        let mut future: Vec<NaiveDate> = ISO_ANY.captures_iter(text).filter_map(|c| valid_day(&c[1])).filter(|d| *d > today).collect();
        future.sort();
        if let Some(d) = future.first() {
            return Some(d.to_string());
        }
    }
    None
}

/// What the text says it waits on: "blocked by X", "depends on X", "waits for X".
pub fn blocked_by(text: &str) -> Option<String> {
    let c = BLOCKED.captures(text)?;
    let what = plain(c[1].trim().trim_end_matches([')', ',', ':']));
    if what.is_empty() { None } else { Some(clip(&what, 120)) }
}

/// A marked priority: P0 to P3, "Urgent", or "High" for an exclamation mark.
pub fn priority(text: &str) -> Option<String> {
    if let Some(c) = PRIORITY.captures(text) {
        return Some(format!("P{}", &c[1]));
    }
    if URGENT.is_match(text) {
        return Some("Urgent".to_string());
    }
    if BANG.is_match(text) {
        return Some("High".to_string());
    }
    None
}

/// Who the text names: `@name` or "owner: name".
pub fn owner(text: &str) -> Option<String> {
    if let Some(c) = OWNER_KEYED.captures(text) {
        return Some(c[1].to_string());
    }
    // A scoped package (`@types/node`) or anything in backticks is code, not a person.
    OWNER_AT
        .captures_iter(text)
        .filter_map(|c| c.get(1))
        .find(|m| !text[m.end()..].starts_with('/') && text[..m.start()].matches('`').count() % 2 == 0 && !m.as_str().eq_ignore_ascii_case("due"))
        .map(|m| m.as_str().to_string())
}

/// How many `"` in `text` open or close a string: a quote after an odd run of backslashes is escaped.
fn unescaped_quotes(text: &str) -> usize {
    let mut count = 0;
    let mut slashes = 0;
    for ch in text.chars() {
        match ch {
            '\\' => slashes += 1,
            '"' => {
                if slashes % 2 == 0 {
                    count += 1;
                }
                slashes = 0;
            }
            _ => slashes = 0,
        }
    }
    count
}

/// Turns a status as written ("INPRG", "done; not tested", "BLOCKED") into one of four words.
pub fn normalize_status(raw: &str) -> &'static str {
    let s = plain(raw).to_lowercase();
    // A box drawn inside a table cell: "[x] Done", "[ ] Not started".
    if s.starts_with("[x]") {
        return "done";
    }
    let s = s.trim_start_matches("[ ]");
    let s = s.trim_start_matches(|c: char| !c.is_alphanumeric() && c != '✅');
    if s.is_empty() {
        return "open";
    }
    // "Done when ..." is an acceptance sentence, not a status.
    if ["done when", "done once", "done if", "done after"].iter().any(|p| s.starts_with(p)) {
        return "open";
    }
    let starts = |words: &[&str]| {
        words.iter().any(|w| {
            s.starts_with(w) && s[w.len()..].chars().next().map(|c| !c.is_alphanumeric()).unwrap_or(true)
        })
    };
    if starts(&["done", "complete", "completed", "shipped", "merged", "closed", "finished", "delivered", "released", "landed", "retired", "cancelled", "canceled", "dropped", "superseded", "passed", "pass", "verified", "resolved", "fixed", "✅"]) {
        return "done";
    }
    if starts(&["blocked", "waiting", "on hold", "paused", "parked", "stuck", "deferred"]) {
        return "blocked";
    }
    if starts(&["inprg", "in progress", "in-progress", "wip", "started", "doing", "active", "ongoing", "partial", "partly", "built", "in review", "in_review", "ready for review", "ready_for_review", "review"]) {
        return "in progress";
    }
    "open"
}

/// Splits one table line into its cells. `\|` stays inside a cell.
pub fn table_cells(line: &str) -> Vec<String> {
    let t = line.trim();
    let t = t.strip_prefix('|').unwrap_or(t);
    let mut cells = Vec::new();
    let mut cur = String::new();
    let mut chars = t.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\\' && chars.peek() == Some(&'|') {
            cur.push('|');
            chars.next();
        } else if c == '|' {
            cells.push(cur.trim().to_string());
            cur.clear();
        } else {
            cur.push(c);
        }
    }
    if !cur.trim().is_empty() {
        cells.push(cur.trim().to_string());
    }
    cells
}

/// Which column of a plan table holds what. `None` when the table is not a list of plan items.
#[derive(Debug, Default, Clone)]
struct Columns {
    text: usize,
    label: Option<usize>,
    refs: Vec<usize>,
    status: Option<usize>,
    waits: Option<usize>,
    owner: Option<usize>,
    due: Option<usize>,
    note: Option<usize>,
}

fn plan_columns(header: &[String]) -> Option<Columns> {
    let names: Vec<String> = header.iter().map(|h| plain(h).to_lowercase()).collect();
    let find = |test: &dyn Fn(&str) -> bool| names.iter().position(|n| test(n.as_str()));
    let first_of = |wanted: &[&str]| wanted.iter().find_map(|w| names.iter().position(|n| n == w));
    // "Exit state" describes where a lane should end up; it is not a status.
    let status = find(&|n| {
        n == "status" || n == "state" || n.starts_with("status ") || n.starts_with("state ") || n.ends_with(" status") || n == "current state" || n.ends_with("and state")
    });
    let waits = first_of(&["depends on", "waits for", "blocked by", "blocker", "blockers", "dependencies", "waiting on", "blocks on"]);
    // A table is a list of plan items when it tracks status or order, or names its rows as work.
    // A table of a step's tests names the step on every row, but its rows are results, not work.
    if names.iter().any(|n| n == "plan test" || n == "proven by") {
        return None;
    }
    let plan_like = first_of(&["item", "task", "work", "step", "deliverable", "objective", "epic", "phase", "goal"]);
    if status.is_none() && waits.is_none() && plan_like.is_none() {
        return None;
    }
    let label = first_of(&["id", "#", "work item", "lane", "pr", "order", "rank", "step"]);
    let named = first_of(&["item", "task", "work", "title", "objective", "deliverable", "goal", "epic", "phase", "name", "case", "step"]);
    let text = match named {
        Some(t) => t,
        // A column of file paths or owners does not say what the work is: then the lane's own name does.
        None => (0..names.len()).find(|c| Some(*c) != label && Some(*c) != status && Some(*c) != waits && !["path", "file", "owner", "ownership"].iter().any(|w| names[*c].contains(w))).or(label)?,
    };
    Some(Columns {
        text,
        label: label.filter(|l| *l != text),
        refs: names.iter().enumerate().filter(|(_, n)| ["id", "work item", "lane", "pr", "step"].contains(&n.as_str())).map(|(k, _)| k).collect(),
        status,
        waits,
        owner: first_of(&["owner", "assignee", "who", "accountable owner", "ownership"]),
        due: first_of(&["due", "deadline", "target", "target date", "due date"]),
        note: find(&|n| n.starts_with("evidence") || n.starts_with("acceptance") || n == "notes" || n == "note"),
    })
}

fn empty_cell(text: &str) -> bool {
    let t = text.trim().to_lowercase();
    t.is_empty() || ["-", "–", "—", "none", "nothing", "n/a", "na"].contains(&t.as_str())
}

/// Reads a plan or task file: headings become sections, and checkboxes, plan-table rows and
/// (when a file has neither) top-level numbered steps become items.
pub fn parse_plan(text: &str, today: NaiveDate) -> Vec<Item> {
    let lines: Vec<&str> = text.lines().collect();
    let mut items: Vec<Item> = Vec::new();
    let mut steps: Vec<Item> = Vec::new();
    let mut section = String::new();
    let mut section_line = 0usize;
    let mut order = 0usize;
    let mut step_order = 0usize;
    let mut fence: Option<&str> = None;
    let mut i = 0usize;
    // Front matter is settings, not plan text.
    if lines.first().map(|l| l.trim_end() == "---").unwrap_or(false) {
        if let Some(end) = lines.iter().skip(1).position(|l| l.trim_end() == "---") {
            i = end + 2;
        }
    }
    while i < lines.len() {
        let line = lines[i];
        let trimmed = line.trim_start();
        if let Some(mark) = fence {
            if trimmed.starts_with(mark) {
                fence = None;
            }
            i += 1;
            continue;
        }
        if trimmed.starts_with("```") {
            fence = Some("```");
            i += 1;
            continue;
        }
        if trimmed.starts_with("~~~") {
            fence = Some("~~~");
            i += 1;
            continue;
        }
        if let Some(c) = HEADING.captures(line) {
            section = plain(&c[2]);
            section_line = i + 1;
            order = 0;
            step_order = 0;
            i += 1;
            continue;
        }
        if let Some(c) = CHECKBOX.captures(line) {
            let done = &c[2] != " ";
            let raw = c[4].trim();
            order += 1;
            items.push(Item {
                line: i + 1,
                kind: Kind::Checkbox,
                text: plain(raw),
                done,
                status: if done { "done" } else if blocked_by(raw).is_some() { "blocked" } else { "open" },
                status_text: String::new(),
                section: section.clone(),
                section_line,
                order,
                label: None,
                refs: Vec::new(),
                owner: owner(raw),
                blocked_by: if done { None } else { blocked_by(raw) },
                due: due_date(raw, !done, today),
                priority: priority(raw),
                note: None,
            });
            i += 1;
            continue;
        }
        // A table: a header line followed by a rule line.
        if trimmed.starts_with('|') && i + 1 < lines.len() && TABLE_RULE.is_match(lines[i + 1]) && lines[i + 1].contains('-') {
            let header = table_cells(line);
            let columns = plan_columns(&header);
            let mut j = i + 2;
            while j < lines.len() && lines[j].trim_start().starts_with('|') {
                if let Some(cols) = &columns {
                    let cells = table_cells(lines[j]);
                    let cell = |idx: Option<usize>| idx.and_then(|k| cells.get(k)).map(|s| s.as_str()).unwrap_or("");
                    let raw = cell(Some(cols.text));
                    if !empty_cell(raw) {
                        let status_text = plain(cell(cols.status));
                        let waits = cell(cols.waits);
                        let whole = cells.join(" ");
                        let mut status = normalize_status(&status_text);
                        let waiting = if !empty_cell(waits) { Some(clip(&plain(waits), 120)) } else { None };
                        let done = status == "done";
                        let blocked = if done { None } else { waiting.or_else(|| if status == "blocked" { blocked_by(&whole) } else { blocked_by(raw) }) };
                        if status == "open" && blocked.is_some() && cols.status.is_none() {
                            status = "blocked";
                        }
                        let due_cell = cell(cols.due);
                        let due = ISO_ANY
                            .captures(due_cell)
                            .and_then(|c| valid_day(&c[1]))
                            .map(|d| d.to_string())
                            .or_else(|| due_date(raw, !done, today));
                        order += 1;
                        items.push(Item {
                            line: j + 1,
                            kind: Kind::Row,
                            text: plain(raw),
                            done,
                            status,
                            status_text: clip(&status_text, 80),
                            section: section.clone(),
                            section_line,
                            order,
                            label: Some(plain(cell(cols.label))).filter(|l| !l.is_empty() && l.chars().count() <= 24),
                            refs: cols.refs.iter().map(|k| plain(cell(Some(*k)))).filter(|l| l.chars().any(|c| c.is_ascii_digit()) && l.chars().any(|c| c.is_alphabetic()) && l.chars().count() <= 24).collect(),
                            owner: Some(plain(cell(cols.owner))).filter(|o| !empty_cell(o)).map(|o| clip(&o, 40)),
                            blocked_by: blocked,
                            due,
                            priority: priority(raw),
                            note: Some(plain(cell(cols.note))).filter(|n| !n.is_empty()).map(|n| clip(&n, 400)),
                        });
                    }
                }
                j += 1;
            }
            i = j;
            continue;
        }
        if let Some(c) = STEP.captures(line) {
            let raw = c[2].trim();
            step_order += 1;
            let waits = blocked_by(raw);
            steps.push(Item {
                line: i + 1,
                kind: Kind::Step,
                text: plain(raw),
                done: false,
                status: if waits.is_some() { "blocked" } else { "open" },
                status_text: String::new(),
                section: section.clone(),
                section_line,
                order: step_order,
                label: Some(c[1].to_string()),
                refs: Vec::new(),
                owner: owner(raw),
                blocked_by: waits,
                due: due_date(raw, true, today),
                priority: priority(raw),
                note: None,
            });
        }
        i += 1;
    }
    for item in items.iter_mut().filter(|i| i.kind == Kind::Row && is_bare_id(&i.text)) {
        item.text = name_for(&item.text, &item.status_text, &lines);
    }
    if items.is_empty() {
        steps
    } else {
        items
    }
}

/// `sc-36a`: an id that says nothing about the work.
fn is_bare_id(text: &str) -> bool {
    text.chars().count() <= 24 && !text.contains(char::is_whitespace) && text.chars().any(|c| c.is_ascii_digit())
}

/// The words for a bare id: the file's own heading for it, else what its status says.
fn name_for(id: &str, status: &str, lines: &[&str]) -> String {
    let heading = lines.iter().filter_map(|l| HEADING.captures(l)).map(|c| plain(&c[2])).find(|h| h.len() > id.len() + 2 && h.split(|c: char| !(c.is_alphanumeric() || c == '-' || c == '_')).any(|w| w == id));
    match heading {
        Some(h) if h.starts_with(id) => h,
        Some(h) => format!("{id}: {h}"),
        None if status.contains(' ') => format!("{id}: {status}"),
        None => id.to_string(),
    }
}

/// A checkbox line with its box ticked or cleared. `None` when the line is not a checkbox.
pub fn set_checkbox(line: &str, done: bool) -> Option<String> {
    let c = CHECKBOX.captures(line)?;
    Some(format!("{}{}{}{}", &c[1], if done { "x" } else { " " }, &c[3], &c[4]))
}

/// A short, stable fingerprint of an item's words. It lets an id survive a line number moving
/// and lets a change refuse to touch a line that no longer says the same thing.
pub fn fingerprint(text: &str) -> String {
    let mut hash: u32 = 0x811c9dc5;
    for b in text.as_bytes() {
        hash ^= *b as u32;
        hash = hash.wrapping_mul(0x01000193);
    }
    format!("{hash:08x}")
}

/// A TODO, FIXME or HACK comment found in source.
#[derive(Debug, Clone, PartialEq)]
pub struct CodeNote {
    pub file: String,
    pub line: usize,
    pub marker: String,
    pub text: String,
    pub owner: Option<String>,
}

static GREP_LINE: Lazy<Regex> = Lazy::new(|| Regex::new(r"^(.+?):(\d+):(.*)$").unwrap());
static NOTE: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r"(?:^|\s)(?://+|#+|/\*+|<!--|--|;+|\*|%+|\{/\*)\s*@?(TODO|FIXME|HACK)\b(?:\(([^)]{1,40})\))?[:\s-]*(.*)$").unwrap()
});

/// One line of `git grep -n` output, when it is a real comment (`// TODO: text`, `# FIXME(kevin) text`).
pub fn parse_code_note(grep_line: &str) -> Option<CodeNote> {
    let g = GREP_LINE.captures(grep_line)?;
    let content = &g[3];
    if content.len() > 600 {
        return None; // generated or minified
    }
    let c = NOTE.captures(content)?;
    // An odd number of quotes before the marker means it sits inside a string (a test fixture, a message).
    let before = &content[..c.get(1)?.start()];
    if unescaped_quotes(before) % 2 == 1 || before.matches('`').count() % 2 == 1 {
        return None;
    }
    // "TODO, FIXME and HACK ..." or "TODO/FIXME" is prose about the markers, not a note.
    if content[c.get(1)?.end()..].starts_with([',', '/']) {
        return None;
    }
    let mut text = c[3].trim().to_string();
    for end in ["*/}", "*/", "-->"] {
        if let Some(t) = text.strip_suffix(end) {
            text = t.trim().to_string();
        }
    }
    let marker = c[1].to_string();
    let named = c.get(2).map(|m| m.as_str().trim().to_string()).filter(|s| !s.is_empty());
    Some(CodeNote {
        file: g[1].to_string(),
        line: g[2].parse().ok()?,
        text: if text.is_empty() { format!("{marker} with no text") } else { clip(&text, 300) },
        marker,
        owner: named,
    })
}

/// A dated release heading in a changelog: `## [1.2.0] - 2027-01-04`, `## 1.2.0 (2027-01-04)`.
#[derive(Debug, Clone, PartialEq)]
pub struct Release {
    pub line: usize,
    pub version: String,
    pub date: String,
}

static RELEASE: Lazy<Regex> = Lazy::new(|| Regex::new(r"^#{1,3}\s*\[?v?([0-9][\w.+-]*|[Uu]nreleased)\]?[^0-9\n]*?(\d{4}-\d{2}-\d{2})").unwrap());

pub fn parse_changelog(text: &str) -> Vec<Release> {
    text.lines()
        .enumerate()
        .filter_map(|(i, l)| {
            let c = RELEASE.captures(l)?;
            let date = valid_day(&c[2])?;
            Some(Release { line: i + 1, version: c[1].to_string(), date: date.to_string() })
        })
        .collect()
}

/// One `StartCalendarInterval` entry of a launchd job. A missing field matches every value.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct CalendarSpec {
    pub minute: Option<u32>,
    pub hour: Option<u32>,
    pub day: Option<u32>,
    pub weekday: Option<u32>,
    pub month: Option<u32>,
}

/// A day on which a job runs: its first run that day and how many times it runs.
#[derive(Debug, Clone, PartialEq)]
pub struct RunDay {
    pub day: NaiveDate,
    pub first: NaiveTime,
    pub runs: u32,
}

/// The days a launchd job runs on between `from` and `until`, both included.
/// Like cron, when both a day of the month and a weekday are given, either one matching is enough.
pub fn run_days(specs: &[CalendarSpec], from: NaiveDateTime, until: NaiveDate) -> Vec<RunDay> {
    let mut out: Vec<RunDay> = Vec::new();
    let mut day = from.date();
    while day <= until {
        let mut first: Option<NaiveTime> = None;
        let mut runs = 0u32;
        for spec in specs {
            if spec.month.map(|m| m != day.month()).unwrap_or(false) {
                continue;
            }
            let weekday = day.weekday().num_days_from_sunday();
            let day_ok = spec.day.map(|d| d == day.day());
            let weekday_ok = spec.weekday.map(|w| w % 7 == weekday);
            let matches = match (day_ok, weekday_ok) {
                (Some(a), Some(b)) => a || b,
                (Some(a), None) => a,
                (None, Some(b)) => b,
                (None, None) => true,
            };
            if !matches {
                continue;
            }
            let hours: Vec<u32> = spec.hour.map(|h| vec![h]).unwrap_or_else(|| (0..24).collect());
            let minutes: Vec<u32> = spec.minute.map(|m| vec![m]).unwrap_or_else(|| (0..60).collect());
            for h in &hours {
                for m in &minutes {
                    let Some(t) = NaiveTime::from_hms_opt(*h, *m, 0) else { continue };
                    if day == from.date() && t < from.time() {
                        continue;
                    }
                    runs += 1;
                    if first.map(|f| t < f).unwrap_or(true) {
                        first = Some(t);
                    }
                }
            }
        }
        if let Some(first) = first {
            out.push(RunDay { day, first, runs });
        }
        day += Duration::days(1);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn today() -> NaiveDate {
        NaiveDate::from_ymd_opt(2026, 12, 24).unwrap()
    }

    #[test]
    fn reads_checkboxes_under_their_headings() {
        let text = "# Plan\n\n## Build\n\n- [x] Parse the files\n- [ ] Draw the table, due 2027-01-04\n  - [ ] Nested step, blocked by the table\n\n## Ship\n\n* [X] Tag it\n";
        let items = parse_plan(text, today());
        assert_eq!(items.len(), 4);
        assert_eq!(items[0].section, "Build");
        assert!(items[0].done);
        assert_eq!(items[0].line, 5);
        assert_eq!(items[1].due.as_deref(), Some("2027-01-04"));
        assert_eq!(items[1].order, 2);
        assert_eq!(items[2].blocked_by.as_deref(), Some("the table"));
        assert_eq!(items[2].status, "blocked");
        assert_eq!(items[3].section, "Ship");
        assert_eq!(items[3].order, 1);
        assert!(items[3].done);
    }

    #[test]
    fn reads_rows_of_a_status_table_and_skips_other_tables() {
        let text = "---\nstatus: INPRG\n---\n## work-items\n\n| id | item | owner | status | evidence or blocker |\n|---|---|---|---|---|\n| WI-1 | Ship the **gate** | lead | DONE | merged |\n| WI-2 | Add [tiers](x.md) | lead | BLOCKED | Blocked on WI-1 (delivered). More text. |\n| WI-3 | Trial a score | kevin | READY | Done when recorded. |\n\n## notes\n\n| Topic | Decision |\n|---|---|\n| Colour | Blue |\n";
        let items = parse_plan(text, today());
        assert_eq!(items.len(), 3);
        assert_eq!(items[0].label.as_deref(), Some("WI-1"));
        assert_eq!(items[0].text, "Ship the gate");
        assert_eq!(items[0].status, "done");
        assert!(items[0].done);
        assert_eq!(items[1].text, "Add tiers");
        assert_eq!(items[1].status, "blocked");
        assert_eq!(items[1].blocked_by.as_deref(), Some("WI-1"));
        assert_eq!(items[2].status, "open");
        assert_eq!(items[2].status_text, "READY");
        assert_eq!(items[2].owner.as_deref(), Some("kevin"));
        assert_eq!(items[2].line, 10);
    }

    #[test]
    fn a_waits_for_column_makes_a_step_blocked() {
        let text = "| Step | Work | Waits for |\n| --- | --- | --- |\n| 1 | Schema | |\n| 2 | Sender | Step 1 |\n";
        let items = parse_plan(text, today());
        assert_eq!(items.len(), 2);
        assert_eq!(items[0].status, "open");
        assert_eq!(items[1].status, "blocked");
        assert_eq!(items[1].blocked_by.as_deref(), Some("Step 1"));
        assert_eq!(items[1].label.as_deref(), Some("2"));
    }

    #[test]
    fn picks_the_words_column_and_the_label_column() {
        let lanes = "| Lane | Title | Exit state | Depends on |\n|---|---|---|---|\n| PR-01 | Measure it | merged and recorded | |\n| PR-02 | Decide | decided | PR-01 |\n";
        let items = parse_plan(lanes, today());
        assert_eq!(items[0].text, "Measure it");
        assert_eq!(items[0].label.as_deref(), Some("PR-01"));
        assert_eq!(items[0].status, "open");
        assert_eq!(items[1].status, "blocked");
        let steps = "| ID | Step | Blocks | If skipped |\n|---|---|---|---|\n| D2.03 | File the form | launch | fines |\n";
        let items = parse_plan(steps, today());
        assert_eq!(items[0].text, "File the form");
        assert_eq!(items[0].label.as_deref(), Some("D2.03"));
        let facts = "| Fact | Value | How It Is Known |\n|---|---|---|\n| a | b | c |\n";
        assert!(parse_plan(facts, today()).is_empty());
    }

    #[test]
    fn numbered_steps_count_only_when_nothing_else_does() {
        let only_steps = "## goal\n\n1. Ship the framework.\n2. Migrate the config.\n";
        let items = parse_plan(only_steps, today());
        assert_eq!(items.len(), 2);
        assert_eq!(items[1].kind, Kind::Step);
        assert_eq!(items[1].label.as_deref(), Some("2"));
        let mixed = "1. A goal\n\n- [ ] A real item\n";
        assert_eq!(parse_plan(mixed, today()).len(), 1);
    }

    #[test]
    fn code_fences_are_not_plan_text() {
        let text = "```md\n- [ ] not an item\n```\n- [ ] an item\n";
        let items = parse_plan(text, today());
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].line, 4);
    }

    #[test]
    fn due_dates_need_a_marking_word_unless_they_are_ahead() {
        assert_eq!(due_date("Sent to the reviewer 2026-12-11", true, today()), None);
        assert_eq!(due_date("Ship it 2027-01-10", true, today()).as_deref(), Some("2027-01-10"));
        assert_eq!(due_date("Ship it 2027-01-10", false, today()), None);
        assert_eq!(due_date("Due: 2026-12-01", false, today()).as_deref(), Some("2026-12-01"));
        assert_eq!(due_date("Finish by 26 Dec", true, today()).as_deref(), Some("2026-12-26"));
        assert_eq!(due_date("Finish by Jan 5", true, today()).as_deref(), Some("2027-01-05"));
        assert_eq!(due_date("deadline March 3, 2027", true, today()).as_deref(), Some("2027-03-03"));
        assert_eq!(due_date("Stand by for more", true, today()), None);
        assert_eq!(due_date("Bring it here (done, 2026-12-24)", true, today()), None);
        assert_eq!(due_date("Until 2026-08-05 this was shared", true, today()), None);
    }

    #[test]
    fn statuses_become_four_words() {
        assert_eq!(normalize_status("DONE"), "done");
        assert_eq!(normalize_status("done; runtime runs not exercised"), "done");
        assert_eq!(normalize_status("Done when each gate reports"), "open");
        assert_eq!(normalize_status("`INPRG`"), "in progress");
        assert_eq!(normalize_status("built, untested"), "in progress");
        assert_eq!(normalize_status("BLOCKED"), "blocked");
        assert_eq!(normalize_status("READY"), "open");
        assert_eq!(normalize_status("parked"), "blocked");
        assert_eq!(normalize_status("[x] Done"), "done");
        assert_eq!(normalize_status("[ ] In progress"), "in progress");
        assert_eq!(normalize_status("ready_for_review"), "in progress");
        assert_eq!(normalize_status("passed before repair"), "done");
        assert_eq!(normalize_status("donezo"), "open");
        assert_eq!(normalize_status(""), "open");
    }

    #[test]
    fn priorities_and_owners() {
        assert_eq!(priority("P1 fix the build").as_deref(), Some("P1"));
        assert_eq!(priority("urgent: renew the domain").as_deref(), Some("Urgent"));
        assert_eq!(priority("Call the bank !").as_deref(), Some("High"));
        assert_eq!(priority("Nothing marked"), None);
        assert_eq!(owner("Review the mocks @kevin").as_deref(), Some("kevin"));
        assert_eq!(owner("Owner: lead").as_deref(), Some("lead"));
        assert_eq!(owner("mail a@b.co"), None);
        assert_eq!(owner("Upgrade @types/node to 22"), None);
        assert_eq!(owner("Upgrade @types/node to 22 @kevin").as_deref(), Some("kevin"));
        assert_eq!(owner("Run `npx @scope` first"), None);
    }

    #[test]
    fn ticks_and_clears_a_box_without_touching_the_rest() {
        assert_eq!(set_checkbox("  - [ ] Draw **it**", true).as_deref(), Some("  - [x] Draw **it**"));
        assert_eq!(set_checkbox("1. [X] Done thing", false).as_deref(), Some("1. [ ] Done thing"));
        assert_eq!(set_checkbox("- plain bullet", true), None);
    }

    #[test]
    fn code_notes_are_comments_only() {
        let n = parse_code_note("src/lib/a.ts:42:  // TODO(kevin): handle the empty case").unwrap();
        assert_eq!((n.file.as_str(), n.line, n.marker.as_str()), ("src/lib/a.ts", 42, "TODO"));
        assert_eq!(n.text, "handle the empty case");
        assert_eq!(n.owner.as_deref(), Some("kevin"));
        let n = parse_code_note("a.py:7:# FIXME retry on timeout").unwrap();
        assert_eq!(n.text, "retry on timeout");
        let n = parse_code_note("a.css:3:/* HACK: keep the gutter */").unwrap();
        assert_eq!(n.text, "keep the gutter");
        assert!(parse_code_note("a.ts:9:const label = \"TODO list\";").is_none());
        assert!(parse_code_note("a.ts:9:const re = /TODO|FIXME/;").is_none());
        assert!(parse_code_note("t.py:29:    text = \"Intro. // TODO rewrite this\\nNext line.\"").is_none());
        assert!(parse_code_note("a.ts:3:call(\"x\"); // TODO check the answer").is_some());
        // An escaped quote does not close the string around the marker.
        assert!(parse_code_note("p.rs:7:    x(\"t.py:29: text = \\\"Intro. // TODO rewrite\\\"\")").is_none());
        assert!(parse_code_note("a.rs:1:let s = \"a \\\\\"; // TODO after an escaped backslash").is_some());
        // Prose about the markers is not a note.
        assert!(parse_code_note("todos.rs:119:/// TODO, FIXME and HACK comments in the files git tracks.").is_none());
        assert!(parse_code_note("a.rs:4:// TODO/FIXME scanner").is_none());
    }

    #[test]
    fn changelog_headings_with_dates() {
        let text = "# Changelog\n\n## [1.2.0] - 2027-01-04\n\n## 1.1.0 (2026-12-20)\n\n## unreleased\n\n## 1.0.0\n";
        let r = parse_changelog(text);
        assert_eq!(r.len(), 2);
        assert_eq!(r[0], Release { line: 3, version: "1.2.0".into(), date: "2027-01-04".into() });
        assert_eq!(r[1].version, "1.1.0");
    }

    #[test]
    fn launchd_schedules_become_run_days() {
        let from = NaiveDate::from_ymd_opt(2026, 12, 24).unwrap().and_hms_opt(7, 0, 0).unwrap(); // a Thursday
        let until = NaiveDate::from_ymd_opt(2026, 12, 31).unwrap();
        // Every day at 06:00: today's run has passed.
        let daily = run_days(&[CalendarSpec { hour: Some(6), minute: Some(0), ..Default::default() }], from, until);
        assert_eq!(daily.len(), 7);
        assert_eq!(daily[0].day, NaiveDate::from_ymd_opt(2026, 12, 25).unwrap());
        assert_eq!(daily[0].first, NaiveTime::from_hms_opt(6, 0, 0).unwrap());
        // Mondays at 09:30.
        let weekly = run_days(&[CalendarSpec { weekday: Some(1), hour: Some(9), minute: Some(30), ..Default::default() }], from, until);
        assert_eq!(weekly.len(), 1);
        assert_eq!(weekly[0].day, NaiveDate::from_ymd_opt(2026, 12, 28).unwrap());
        // Three times a day.
        let thrice = run_days(
            &[8, 12, 15].map(|h| CalendarSpec { hour: Some(h), minute: Some(0), ..Default::default() }),
            from,
            NaiveDate::from_ymd_opt(2026, 12, 24).unwrap(),
        );
        assert_eq!(thrice[0].runs, 3);
        assert_eq!(thrice[0].first, NaiveTime::from_hms_opt(8, 0, 0).unwrap());
        // Weekday 7 is Sunday too.
        let sunday = run_days(&[CalendarSpec { weekday: Some(7), hour: Some(1), minute: Some(0), ..Default::default() }], from, until);
        assert_eq!(sunday[0].day, NaiveDate::from_ymd_opt(2026, 12, 27).unwrap());
    }

    #[test]
    fn a_row_keeps_every_id_it_has_and_paths_are_not_its_name() {
        let today = NaiveDate::from_ymd_opt(2026, 3, 10).unwrap();
        let both = parse_plan("| PR | Lane | Title | State | Dependencies |\n|---|---|---|---|---|\n| `PR-1` | `LANE-1` | Parser | done | None |\n| `PR-2` | `LANE-2` | Table | active | PR-1 |\n", today);
        assert_eq!(both[0].refs, vec!["PR-1", "LANE-1"]);
        assert_eq!(both[1].blocked_by.as_deref(), Some("PR-1"));
        let paths = parse_plan("| Lane | Owned paths | Current state |\n|---|---|---|\n| Product graph | `server/a.mjs` | INPRG |\n", today);
        assert_eq!(paths[0].text, "Product graph");
        let bare = parse_plan("| Step | State |\n|---|---|\n| `sc-1a` | Built. The cases |\n| `sc-1b` | Built |\n\n## sc-1b The Webhook\n", today);
        assert_eq!(bare[0].text, "sc-1a: Built. The cases");
        assert_eq!(bare[1].text, "sc-1b The Webhook");
        assert!(parse_plan("| Step | Plan Test | Proven By | Result |\n|---|---|---|---|\n| `sc-1a` | Reads a file | a.test | Passed |\n", today).is_empty());
    }
}
