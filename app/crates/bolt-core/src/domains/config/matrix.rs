//! The delivery matrix in `projects/roots/control-plane.md`: which option each scope (Global and every
//! project) receives. A port of the Workbench's `configuration-matrix.mjs` and its table parser.

use anyhow::{anyhow, bail, Result};
use once_cell::sync::Lazy;
use regex::Regex;

/// The file, relative to the source root, that records delivery.
pub const MATRIX_FILE: &str = "projects/roots/control-plane.md";

#[derive(Debug, Clone)]
pub struct Row {
    pub cells: Vec<String>,
    /// 1-based line number in the file.
    pub line: usize,
}

#[derive(Debug, Clone)]
pub struct Table {
    pub section: String,
    pub headers: Vec<String>,
    pub rows: Vec<Row>,
}

#[derive(Debug, Clone)]
pub struct OptionRow {
    /// The option as written, without the link: `skill:handoff`.
    pub option: String,
    /// The linked source file, relative to the source root.
    pub source: Option<String>,
    pub tier: String,
    /// One entry per column (Global first), in column order.
    pub values: Vec<(String, bool)>,
}

impl OptionRow {
    pub fn on(&self, column: &str) -> bool {
        self.values.iter().any(|(c, v)| c == column && *v)
    }
    /// The part after `kind:`, or the whole option when it has no prefix.
    pub fn name(&self) -> &str {
        self.option.split_once(':').map(|(_, n)| n).unwrap_or(&self.option)
    }
}

#[derive(Debug, Clone)]
pub struct Section {
    pub id: String,
    pub columns: Vec<String>,
    pub rows: Vec<OptionRow>,
}

#[derive(Debug, Clone, Default)]
pub struct ProjectRow {
    pub project: String,
    pub status: String,
    pub origin: String,
}

#[derive(Debug, Clone, Default)]
pub struct Snapshot {
    pub sections: Vec<Section>,
    pub projects: Vec<ProjectRow>,
}

static LINK: Lazy<Regex> = Lazy::new(|| Regex::new(r"\[([^\]]+)\]\([^)]+\)").unwrap());
static LINK_TARGET: Lazy<Regex> = Lazy::new(|| Regex::new(r"\]\(([^)#]+)(?:#[^)]*)?\)").unwrap());
static HEADING: Lazy<Regex> = Lazy::new(|| Regex::new(r"^#{1,6}\s+(.+)").unwrap());
static SEPARATOR: Lazy<Regex> = Lazy::new(|| Regex::new(r"^\s*\|?[\s:|\-]+\|\s*$").unwrap());

/// A cell as plain text: links become their label, emphasis marks go.
pub fn plain(value: &str) -> String {
    LINK.replace_all(value, "$1").chars().filter(|c| !matches!(c, '`' | '*' | '_')).collect::<String>().trim().to_string()
}

/// Splits a table line on `|`, leaving escaped `\|` inside a cell.
fn cells(line: &str) -> Vec<String> {
    let t = line.trim();
    let t = t.strip_prefix('|').unwrap_or(t);
    let t = t.strip_suffix('|').unwrap_or(t);
    let mut out = Vec::new();
    let mut cur = String::new();
    let mut prev = '\0';
    for c in t.chars() {
        if c == '|' && prev != '\\' {
            out.push(cur.trim().to_string());
            cur = String::new();
        } else {
            cur.push(c);
        }
        prev = c;
    }
    out.push(cur.trim().to_string());
    out
}

/// Every Markdown table in the text, with the heading it sits under.
pub fn tables(text: &str) -> Vec<Table> {
    let lines: Vec<&str> = text.split('\n').map(|l| l.strip_suffix('\r').unwrap_or(l)).collect();
    let mut out = Vec::new();
    let mut section = String::new();
    let mut i = 0;
    while i + 1 < lines.len() {
        if let Some(h) = HEADING.captures(lines[i]) {
            section = plain(&h[1]).to_lowercase();
        }
        if !lines[i].trim().starts_with('|') || !SEPARATOR.is_match(lines[i + 1]) {
            i += 1;
            continue;
        }
        let headers: Vec<String> = cells(lines[i]).iter().map(|c| plain(c).to_lowercase()).collect();
        let mut rows = Vec::new();
        i += 2;
        while i < lines.len() && lines[i].trim().starts_with('|') {
            rows.push(Row { cells: cells(lines[i]), line: i + 1 });
            i += 1;
        }
        out.push(Table { section: section.clone(), headers, rows });
    }
    out
}

fn is_option_table(t: &Table) -> bool {
    t.headers.first().map(|h| h == "option").unwrap_or(false) && t.headers.iter().any(|h| h == "global")
}

/// Resolves a link written in `projects/roots/control-plane.md` to a path relative to the source root.
fn resolve_link(link: &str) -> Option<String> {
    if link.starts_with('/') || link.contains(':') || link.contains('\\') {
        return None;
    }
    let mut parts: Vec<&str> = vec!["projects", "roots"];
    for p in link.split('/') {
        match p {
            "" | "." => {}
            ".." => {
                parts.pop()?;
            }
            other => parts.push(other),
        }
    }
    Some(parts.join("/"))
}

pub fn snapshot(text: &str) -> Result<Snapshot> {
    let all = tables(text);
    let projects = all
        .iter()
        .find(|t| t.section == "projects" && t.headers.iter().any(|h| h == "project"))
        .map(|t| {
            let col = |name: &str| t.headers.iter().position(|h| h == name);
            let get = |r: &Row, i: Option<usize>| i.and_then(|i| r.cells.get(i)).map(|c| plain(c)).unwrap_or_default();
            t.rows
                .iter()
                .map(|r| ProjectRow { project: get(r, col("project")), status: get(r, col("status")), origin: get(r, col("origin")) })
                .filter(|p| !p.project.is_empty())
                .collect()
        })
        .unwrap_or_default();
    let mut sections = Vec::new();
    for t in all.iter().filter(|t| is_option_table(t)) {
        let tier_col = t.headers.iter().position(|h| h == "tier");
        let columns: Vec<String> = t.headers.iter().filter(|h| *h != "option" && *h != "tier").cloned().collect();
        let rows = t
            .rows
            .iter()
            .map(|r| OptionRow {
                option: plain(r.cells.first().map(|s| s.as_str()).unwrap_or("")),
                source: r.cells.first().and_then(|c| LINK_TARGET.captures(c)).and_then(|m| resolve_link(&m[1])),
                tier: tier_col.and_then(|i| r.cells.get(i)).map(|c| plain(c)).unwrap_or_default(),
                values: t
                    .headers
                    .iter()
                    .enumerate()
                    .filter(|(_, h)| *h != "option" && *h != "tier")
                    .map(|(i, h)| (h.clone(), r.cells.get(i).map(|c| c.trim().eq_ignore_ascii_case("x")).unwrap_or(false)))
                    .collect(),
            })
            .collect();
        if sections.iter().any(|s: &Section| s.id == t.section) {
            bail!("The source configuration tables are ambiguous: two tables are named {}.", t.section);
        }
        sections.push(Section { id: t.section.clone(), columns, rows });
    }
    if sections.is_empty() {
        bail!("The source configuration tables are missing from {MATRIX_FILE}.");
    }
    Ok(Snapshot { sections, projects })
}

/// Why this cell may not be switched off, if it may not. The same rules the Workbench applies.
pub fn mandatory(section: &str, option: &str, tier: &str) -> Option<&'static str> {
    if tier == "global" {
        return Some("A global rule applies everywhere and cannot be switched off.");
    }
    if section == "instruction-file" && option == "AGENTS.md" {
        return Some("The shared instruction file is required everywhere.");
    }
    if section == "project-local-configuration" && option == "project:AGENTS.md" {
        return Some("A project's own instruction file is required.");
    }
    if section == "hooks-pre-tool-use" && option == "hook:guardline-pre-tool-use" {
        return Some("The guardline safety hook cannot be switched off.");
    }
    None
}

/// What one switch change does to the file.
#[derive(Debug, Clone)]
pub struct Change {
    pub line: usize,
    pub before: String,
    pub after: String,
    /// The whole file after the change (the same text when nothing changes).
    pub text: String,
    pub changed: bool,
}

/// Sets one cell to `x` or blank. Refuses mandatory cells, cells that hold other text, and rows it cannot rewrite safely.
pub fn render_change(text: &str, section: &str, option: &str, column: &str, enabled: bool) -> Result<Change> {
    let found: Vec<Table> = tables(text).into_iter().filter(|t| t.section == section && is_option_table(t)).collect();
    if found.len() != 1 {
        bail!("The configuration table {section} is missing or ambiguous in {MATRIX_FILE}.");
    }
    let table = &found[0];
    if column == "option" || column == "tier" {
        bail!("Choose Global or a project.");
    }
    let col = table.headers.iter().position(|h| h == column).ok_or_else(|| anyhow!("{column} is not a column of the {section} table."))?;
    let rows: Vec<&Row> = table.rows.iter().filter(|r| r.cells.first().map(|c| plain(c)).as_deref() == Some(option)).collect();
    if rows.len() != 1 {
        bail!("The option {option} is missing or listed twice in the {section} table.");
    }
    let row = rows[0];
    let tier = table.headers.iter().position(|h| h == "tier").and_then(|i| row.cells.get(i)).map(|c| plain(c)).unwrap_or_default();
    if !enabled {
        if let Some(why) = mandatory(section, option, &tier) {
            bail!("{why}");
        }
    }
    let current = row.cells.get(col).map(|c| c.trim().to_lowercase()).unwrap_or_default();
    if !current.is_empty() && current != "x" {
        bail!("This cell holds “{current}”, which is not a plain switch. Edit {MATRIX_FILE} by hand.");
    }
    let mut lines: Vec<String> = text.split('\n').map(|s| s.to_string()).collect();
    let line = lines.get(row.line - 1).cloned().ok_or_else(|| anyhow!("The row moved while reading. Try again."))?;
    if (current == "x") == enabled {
        return Ok(Change { line: row.line, before: line.clone(), after: line, text: text.to_string(), changed: false });
    }
    if line.contains("\\|") {
        bail!("This row uses escaped separators and needs a hand edit in {MATRIX_FILE}.");
    }
    let mut parts: Vec<String> = line.split('|').map(|s| s.to_string()).collect();
    if parts.len() != table.headers.len() + 2 {
        bail!("The row for {option} has a layout that cannot be rewritten safely. Edit {MATRIX_FILE} by hand.");
    }
    parts[col + 1] = if enabled { " x ".to_string() } else { "  ".to_string() };
    let after = parts.join("|");
    lines[row.line - 1] = after.clone();
    Ok(Change { line: row.line, before: line, after, text: lines.join("\n"), changed: true })
}

/// Adds a row for a new option at the end of a section's table, on for Global only.
pub fn render_new_row(text: &str, section: &str, label: &str, link: &str) -> Result<Change> {
    let found: Vec<Table> = tables(text).into_iter().filter(|t| t.section == section && is_option_table(t)).collect();
    if found.len() != 1 {
        bail!("The configuration table {section} is missing or ambiguous in {MATRIX_FILE}.");
    }
    let table = &found[0];
    if table.rows.iter().any(|r| r.cells.first().map(|c| plain(c)).as_deref() == Some(label)) {
        bail!("{label} is already listed in the {section} table.");
    }
    let cells: Vec<String> = table
        .headers
        .iter()
        .map(|h| match h.as_str() {
            "option" => format!("[{label}]({link})"),
            "tier" => "project".to_string(),
            "global" => "x".to_string(),
            _ => String::new(),
        })
        .collect();
    let row = format!("| {} |", cells.join(" | "));
    let mut lines: Vec<String> = text.split('\n').map(|s| s.to_string()).collect();
    // After the last row, or after the separator line when the table is still empty.
    let at = match table.rows.last() {
        Some(last) => last.line,
        None => {
            let header = lines
                .iter()
                .enumerate()
                .position(|(i, l)| {
                    l.trim().starts_with("| option") && i + 1 < lines.len() && SEPARATOR.is_match(&lines[i + 1]) && section_of(&lines, i) == section
                })
                .ok_or_else(|| anyhow!("The {section} table could not be located."))?;
            header + 2
        }
    };
    lines.insert(at, row.clone());
    Ok(Change { line: at + 1, before: String::new(), after: row, text: lines.join("\n"), changed: true })
}

fn section_of(lines: &[String], index: usize) -> String {
    lines[..index].iter().rev().find_map(|l| HEADING.captures(l).map(|h| plain(&h[1]).to_lowercase())).unwrap_or_default()
}

#[cfg(test)]
pub(crate) const SAMPLE: &str = "# control-plane\n\n## projects\n\n| project | status | tier | root | origin |\n|---|---|---|---|---|\n| alpha | active | normal | [alpha/](alpha/AGENTS.md) | me/alpha |\n| beta | inactive | - | [beta/](beta/AGENTS.md) | me/beta |\n\n## rules\n\n| option | tier | global | alpha | beta |\n|---|---|---|---|---|\n| [rule:secrets](../../rules/secrets.md) | global | x | x | x |\n| [rule:shell](../../rules/shell.md) | project |  | x |  |\n\n## skills\n\n| option | global | alpha | beta |\n|---|---|---|---|\n| [skill:handoff](../../skills/handoff/SKILL.md) | x |  | x |\n| [skill:tdd](../../skills/tdd/SKILL.md) |  | x |  |\n\n## commands\n\n| option | global | alpha | beta |\n|---|---|---|---|\n\n## hooks-pre-tool-use\n\n| option | global | alpha | beta |\n|---|---|---|---|\n| [hook:guardline-pre-tool-use](../../hooks/guardline-pre-tool-use.sh) | x | x | x |\n\n## project-local-configuration\n\n| option | global | alpha | beta |\n|---|---|---|---|\n| [project:AGENTS.md](alpha/AGENTS.md) |  | x | x |\n";

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_sections_projects_and_cells() {
        let s = snapshot(SAMPLE).unwrap();
        assert_eq!(s.projects.len(), 2);
        assert_eq!(s.projects[0].project, "alpha");
        assert_eq!(s.projects[1].status, "inactive");
        let rules = s.sections.iter().find(|x| x.id == "rules").unwrap();
        assert_eq!(rules.columns, vec!["global", "alpha", "beta"]);
        assert_eq!(rules.rows[0].option, "rule:secrets");
        assert_eq!(rules.rows[0].tier, "global");
        assert_eq!(rules.rows[0].source.as_deref(), Some("rules/secrets.md"));
        assert!(rules.rows[1].on("alpha") && !rules.rows[1].on("global"));
        let skills = s.sections.iter().find(|x| x.id == "skills").unwrap();
        assert_eq!(skills.rows[0].name(), "handoff");
        assert_eq!(skills.rows[0].source.as_deref(), Some("skills/handoff/SKILL.md"));
    }

    #[test]
    fn switches_one_cell_and_leaves_the_rest() {
        let c = render_change(SAMPLE, "skills", "skill:tdd", "beta", true).unwrap();
        assert!(c.changed);
        assert!(c.after.ends_with("|  | x | x |"));
        assert_eq!(c.text.lines().count(), SAMPLE.lines().count());
        assert!(snapshot(&c.text).unwrap().sections.iter().find(|s| s.id == "skills").unwrap().rows[1].on("beta"));
        let off = render_change(&c.text, "skills", "skill:tdd", "beta", false).unwrap();
        assert_eq!(off.text, SAMPLE);
    }

    #[test]
    fn no_change_when_already_set() {
        let c = render_change(SAMPLE, "skills", "skill:handoff", "global", true).unwrap();
        assert!(!c.changed);
        assert_eq!(c.text, SAMPLE);
    }

    #[test]
    fn refuses_mandatory_cells_and_unknown_columns() {
        assert!(render_change(SAMPLE, "rules", "rule:secrets", "alpha", false).unwrap_err().to_string().contains("global rule"));
        assert!(render_change(SAMPLE, "hooks-pre-tool-use", "hook:guardline-pre-tool-use", "alpha", false).is_err());
        assert!(render_change(SAMPLE, "skills", "skill:tdd", "gamma", true).is_err());
        assert!(render_change(SAMPLE, "skills", "skill:nope", "alpha", true).is_err());
        assert!(render_change(SAMPLE, "skills", "skill:tdd", "tier", true).is_err());
    }

    #[test]
    fn adds_a_row_to_a_filled_and_an_empty_table() {
        let c = render_new_row(SAMPLE, "skills", "skill:new-one", "../../skills/new-one/SKILL.md").unwrap();
        let s = snapshot(&c.text).unwrap();
        let skills = s.sections.iter().find(|x| x.id == "skills").unwrap();
        assert_eq!(skills.rows.len(), 3);
        assert!(skills.rows[2].on("global") && !skills.rows[2].on("alpha"));
        let c = render_new_row(SAMPLE, "commands", "command:go", "../../commands/go.md").unwrap();
        let s = snapshot(&c.text).unwrap();
        assert_eq!(s.sections.iter().find(|x| x.id == "commands").unwrap().rows.len(), 1);
        assert!(render_new_row(SAMPLE, "skills", "skill:tdd", "x").is_err());
    }

    #[test]
    fn rejects_links_that_leave_the_tree() {
        assert_eq!(resolve_link("../../../../etc/passwd"), None);
        assert_eq!(resolve_link("/etc/passwd"), None);
        assert_eq!(resolve_link("jobs/AGENTS.md").as_deref(), Some("projects/roots/jobs/AGENTS.md"));
    }
}
