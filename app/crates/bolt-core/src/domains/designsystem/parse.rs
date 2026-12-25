//! Text parsers for the design-system domain. Each takes text so tests can feed samples.

use once_cell::sync::Lazy;
use regex::Regex;
use serde::Serialize;
use std::collections::BTreeMap;

pub const TARBALL_PREFIX: &str = "klappe-design-system-";

/// "0.1.12" as numbers, so 0.1.9 sorts before 0.1.10.
pub fn parse_version(text: &str) -> Option<(u64, u64, u64)> {
    let mut parts = text.trim().split('.');
    let a = parts.next()?.parse().ok()?;
    let b = parts.next()?.parse().ok()?;
    let c = parts.next()?.parse().ok()?;
    if parts.next().is_some() {
        return None;
    }
    Some((a, b, c))
}

/// The version in a release file name: `klappe-design-system-0.1.12.tgz`.
pub fn tarball_version(name: &str) -> Option<String> {
    let v = name.strip_prefix(TARBALL_PREFIX)?.strip_suffix(".tgz")?;
    parse_version(v).map(|_| v.to_string())
}

/// The version a package.json dependency value points at: a `file:` tarball path or a plain version.
pub fn version_from_ref(spec: &str) -> Option<String> {
    let file = spec.rsplit('/').next().unwrap_or(spec);
    let file = file.strip_prefix("file:").unwrap_or(file);
    if let Some(v) = tarball_version(file) {
        return Some(v);
    }
    let plain = spec.trim_start_matches(['^', '~', '=', 'v']);
    parse_version(plain).map(|_| plain.to_string())
}

/// The tarball path inside a `file:` reference, as written.
pub fn file_ref_path(spec: &str) -> Option<&str> {
    let path = spec.strip_prefix("file:")?;
    if path.ends_with(".tgz") { Some(path) } else { None }
}

/// Newest first.
pub fn sort_versions_desc(versions: &mut Vec<String>) {
    versions.sort_by(|a, b| parse_version(b).cmp(&parse_version(a)));
    versions.dedup();
}

/// How many known releases are newer than `current`, up to and including `latest`.
pub fn behind(versions: &[String], current: &str, latest: &str) -> Option<usize> {
    let cur = parse_version(current)?;
    let top = parse_version(latest)?;
    if cur >= top {
        return Some(0);
    }
    let n = versions.iter().filter_map(|v| parse_version(v)).filter(|v| *v > cur && *v <= top).count();
    Some(n.max(1))
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct ChangelogEntry {
    pub version: String,
    pub text: String,
}

/// Splits CHANGELOG.md into one entry per `## x.y.z` heading.
pub fn parse_changelog(text: &str) -> Vec<ChangelogEntry> {
    let mut out: Vec<ChangelogEntry> = Vec::new();
    for line in text.lines() {
        if let Some(rest) = line.strip_prefix("## ") {
            let version = rest.trim().trim_start_matches(['[', 'v']).split([' ', ']']).next().unwrap_or("").to_string();
            if parse_version(&version).is_some() {
                out.push(ChangelogEntry { version, text: String::new() });
                continue;
            }
        }
        if let Some(last) = out.last_mut() {
            last.text.push_str(line);
            last.text.push('\n');
        }
    }
    for e in &mut out {
        e.text = e.text.trim().to_string();
    }
    out
}

/// From `git log --format='DATE %aI' -p -- CHANGELOG.md`: the date each version heading first appeared.
pub fn changelog_dates(log: &str) -> BTreeMap<String, String> {
    // Newest commit first, so later (older) commits overwrite: the oldest one that added the heading wins.
    let mut out = BTreeMap::new();
    let mut date = String::new();
    for line in log.lines() {
        if let Some(d) = line.strip_prefix("DATE ") {
            date = d.trim().to_string();
        } else if let Some(rest) = line.strip_prefix("+## ") {
            let version = rest.trim().trim_start_matches(['[', 'v']).split([' ', ']']).next().unwrap_or("");
            if parse_version(version).is_some() && !date.is_empty() {
                out.insert(version.to_string(), date.clone());
            }
        }
    }
    out
}

/// Counts lines that are ISO days: `git log --format=%ad --date=short` into (day, commits), oldest first.
pub fn commits_by_day(log: &str) -> Vec<(String, u64)> {
    let mut days: BTreeMap<String, u64> = BTreeMap::new();
    for line in log.lines() {
        let d = line.trim();
        if d.len() == 10 && d.as_bytes()[4] == b'-' && d.as_bytes()[7] == b'-' {
            *days.entry(d.to_string()).or_insert(0) += 1;
        }
    }
    days.into_iter().collect()
}

/// The same days with the quiet ones between them as zeros, so a chart's axis is true to time: the `max` days up to
/// `today` (or the last commit, when its date is later), from the first commit in that window. Nothing when no
/// commit falls inside it, so "the last 90 days" never shows older work as recent.
pub fn fill_days(days: Vec<(String, u64)>, max: i64, today: chrono::NaiveDate) -> Vec<(String, u64)> {
    let parse = |d: &str| chrono::NaiveDate::parse_from_str(d, "%Y-%m-%d").ok();
    let Some(last) = days.last().and_then(|d| parse(&d.0)) else { return days };
    let end = today.max(last);
    let window = end - chrono::Duration::days(max - 1);
    let Some(first) = days.iter().filter_map(|d| parse(&d.0)).find(|d| *d >= window) else { return Vec::new() };
    let counts: BTreeMap<String, u64> = days.into_iter().collect();
    first
        .iter_days()
        .take_while(|d| *d <= end)
        .map(|d| d.format("%Y-%m-%d").to_string())
        .map(|d| {
            let n = counts.get(&d).copied().unwrap_or(0);
            (d, n)
        })
        .collect()
}

#[derive(Debug, Clone, Default, Serialize, PartialEq)]
pub struct CheckResult {
    /// "current", "stale" or "errors".
    pub state: String,
    pub stale: Vec<String>,
    pub warnings: Vec<String>,
    pub errors: Vec<String>,
}

/// Reads what `ds check` or `ds diff` printed.
pub fn parse_check(stdout: &str, stderr: &str, code: i32) -> CheckResult {
    let mut r = CheckResult::default();
    for line in stdout.lines().chain(stderr.lines()) {
        let line = line.trim();
        if let Some(w) = line.strip_prefix("warning: ") {
            r.warnings.push(w.to_string());
        } else if let Some(e) = line.strip_prefix("error: ") {
            r.errors.push(e.to_string());
        } else if let Some(s) = line.strip_prefix("stale: ") {
            r.stale.extend(s.split(',').map(|f| f.trim().to_string()).filter(|f| !f.is_empty()));
        } else if line.starts_with("ds check:") || line.starts_with("ds diff:") {
            r.errors.push(line.to_string());
        }
    }
    r.state = if !r.errors.is_empty() {
        "errors"
    } else if !r.stale.is_empty() {
        "stale"
    } else if code != 0 {
        r.errors.push(format!("ds stopped with exit code {code}"));
        "errors"
    } else {
        "current"
    }
    .to_string();
    r
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Finding {
    pub file: String,
    pub line: u32,
    /// "color" or "copy".
    pub kind: String,
    pub text: String,
}

static LINT_LINE: Lazy<Regex> = Lazy::new(|| Regex::new(r"^(.+?):(\d+)  hardcoded (\w+): (.*)$").unwrap());

/// Reads what `ds lint` printed: one finding per line, then a summary sentence.
pub fn parse_lint(stdout: &str) -> (Vec<Finding>, Option<String>) {
    let mut findings = Vec::new();
    let mut summary = None;
    for line in stdout.lines() {
        if let Some(c) = LINT_LINE.captures(line) {
            findings.push(Finding { file: c[1].to_string(), line: c[2].parse().unwrap_or(0), kind: c[3].to_string(), text: c[4].to_string() });
        } else if line.contains(" finding") {
            summary = Some(line.split(". ").next().unwrap_or(line).trim_end_matches('.').to_string());
        }
    }
    (findings, summary)
}

/// The YAML between the first two `---` lines, when the file starts with one.
pub fn frontmatter(text: &str) -> Option<&str> {
    let rest = text.strip_prefix("---\n").or_else(|| text.strip_prefix("---\r\n"))?;
    let end = rest.find("\n---")?;
    Some(&rest[..end])
}

/// A top-level `key: value` in the frontmatter (unindented), without quotes.
pub fn frontmatter_scalar(fm: &str, key: &str) -> Option<String> {
    let prefix = format!("{key}:");
    fm.lines().find_map(|line| {
        let v = line.strip_prefix(&prefix)?.trim();
        let v = v.split(" #").next().unwrap_or(v).trim().trim_matches(['"', '\'']);
        if v.is_empty() { None } else { Some(v.to_string()) }
    })
}

static ROLE_REF: Lazy<Regex> = Lazy::new(|| Regex::new(r#"^\s+["']?([\w-]+)["']?:\s*["']?\{colors\.([\w-]+)!?\}["']?"#).unwrap());

/// For a top-level section (`roles`, `rolesDark`): which named colour each entry points at.
pub fn role_sources(fm: &str, section: &str) -> BTreeMap<String, String> {
    let mut out = BTreeMap::new();
    let mut inside = false;
    for line in fm.lines() {
        if !line.starts_with([' ', '\t']) && !line.trim().is_empty() {
            inside = line.trim_end() == format!("{section}:");
            continue;
        }
        if inside {
            if let Some(c) = ROLE_REF.captures(line) {
                out.insert(c[1].to_string(), c[2].to_string());
            }
        }
    }
    out
}

#[derive(Debug, Clone, Default, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PartSource {
    /// Material UI components this file renders: "Button", "TableCell".
    pub materials: Vec<String>,
    pub exports: Vec<String>,
    /// What its renderers read from the part: props, label, variant, children.
    pub reads: Vec<String>,
    pub variants: Vec<String>,
    pub imports: Vec<String>,
    pub summary: String,
}

static MATERIAL: Lazy<Regex> = Lazy::new(|| Regex::new(r#"material:\s*['"](\w+)['"]|controlRenderer\(\s*['"](\w+)['"]"#).unwrap());
static EXPORT: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?m)^export\s+(?:const|function|type|interface|class)\s+(\w+)").unwrap());
static RENDER_ARGS: Lazy<Regex> = Lazy::new(|| Regex::new(r"render:\s*\(\{([^}]*)\}\)").unwrap());
static VARIANTS: Lazy<Regex> = Lazy::new(|| Regex::new(r"variant as ([^)]+)\)").unwrap());
static QUOTED: Lazy<Regex> = Lazy::new(|| Regex::new(r#"['"]([\w-]+)['"]"#).unwrap());
static IMPORT_FROM: Lazy<Regex> = Lazy::new(|| Regex::new(r#"(?m)^import\s[^\n]*?from\s+['"]([^'"]+)['"]"#).unwrap());

fn push_unique(list: &mut Vec<String>, value: &str) {
    if !value.is_empty() && !list.iter().any(|v| v == value) {
        list.push(value.to_string());
    }
}

/// What can be read cheaply from a part's source file.
pub fn parse_part(text: &str) -> PartSource {
    let mut p = PartSource::default();
    for c in MATERIAL.captures_iter(text) {
        // `material: string` in a type is not a renderer; only quoted names count.
        if let Some(m) = c.get(1).or_else(|| c.get(2)) {
            // `material: 'Switch' | 'Checkbox'` is a parameter type, not something this file renders.
            let after = text[c.get(0).map(|g| g.end()).unwrap_or(0)..].trim_start();
            if !after.starts_with('|') {
                push_unique(&mut p.materials, m.as_str());
            }
        }
    }
    for c in EXPORT.captures_iter(text) {
        push_unique(&mut p.exports, &c[1]);
    }
    for c in RENDER_ARGS.captures_iter(text) {
        for name in c[1].split(',') {
            push_unique(&mut p.reads, name.trim().split(':').next().unwrap_or("").trim());
        }
    }
    for c in VARIANTS.captures_iter(text) {
        for q in QUOTED.captures_iter(&c[1]) {
            push_unique(&mut p.variants, &q[1]);
        }
    }
    for c in IMPORT_FROM.captures_iter(text) {
        push_unique(&mut p.imports, &c[1]);
    }
    p.summary = text
        .lines()
        .filter_map(|l| l.trim().strip_prefix("// "))
        .take(1)
        .collect::<Vec<_>>()
        .join(" ")
        .split(". ")
        .next()
        .unwrap_or("")
        .trim_end_matches('.')
        .to_string();
    p
}

/// What one source file says about parts.
#[derive(Debug, Default, PartialEq)]
pub struct FileUses {
    /// DESIGN.md component names used through `<Part name>`, `data-part`, `useParts` or `partSx`.
    pub named: Vec<String>,
    /// Part files imported directly: `@klappe/design-system/parts/button` gives "button".
    pub part_imports: Vec<String>,
    /// Material UI tags written in a file that imports Material UI: "Button", "TableCell".
    pub mui_tags: Vec<String>,
    /// True when the file imports the design system at all.
    pub imports_package: bool,
}

static PART_NAME: Lazy<Regex> = Lazy::new(|| Regex::new(r#"<Part\b[^>]*?\bname=\{?["']([\w-]+)["']"#).unwrap());
static DATA_PART: Lazy<Regex> = Lazy::new(|| Regex::new(r#"data-part~?=\{?["']([\w -]+)["']"#).unwrap());
static USE_PARTS: Lazy<Regex> = Lazy::new(|| Regex::new(r"useParts\(\s*\[([^\]]*)\]").unwrap());
static PART_SX: Lazy<Regex> = Lazy::new(|| Regex::new(r#"partSx\([^,)]*,\s*["']([\w-]+)["']"#).unwrap());
static PART_IMPORT: Lazy<Regex> = Lazy::new(|| Regex::new(r#"@klappe/design-system/parts/([\w-]+)"#).unwrap());
static TAG: Lazy<Regex> = Lazy::new(|| Regex::new(r"<([A-Z][A-Za-z]+)[\s/>]").unwrap());

pub fn file_uses(text: &str) -> FileUses {
    let mut u = FileUses { imports_package: text.contains("@klappe/design-system"), ..Default::default() };
    for c in PART_NAME.captures_iter(text) {
        u.named.push(c[1].to_string());
    }
    for c in DATA_PART.captures_iter(text) {
        u.named.extend(c[1].split_whitespace().map(|s| s.to_string()));
    }
    for c in USE_PARTS.captures_iter(text) {
        for q in QUOTED.captures_iter(&c[1]) {
            u.named.push(q[1].to_string());
        }
    }
    for c in PART_SX.captures_iter(text) {
        u.named.push(c[1].to_string());
    }
    for c in PART_IMPORT.captures_iter(text) {
        u.part_imports.push(c[1].to_string());
    }
    if text.contains("@mui/material") {
        for c in TAG.captures_iter(text) {
            u.mui_tags.push(c[1].to_string());
        }
    }
    u
}

/// "Button:contained" gives ("Button", Some("contained")).
pub fn split_material(material: &str) -> (&str, Option<&str>) {
    if material.eq_ignore_ascii_case("none") {
        return ("", None);
    }
    match material.split_once(':') {
        Some((m, v)) => (m, Some(v)),
        None => (material, None),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn versions_compare_as_numbers() {
        let mut v = vec!["0.1.9".to_string(), "0.1.12".to_string(), "0.1.10".to_string(), "0.1.10".to_string()];
        sort_versions_desc(&mut v);
        assert_eq!(v, ["0.1.12", "0.1.10", "0.1.9"]);
        assert_eq!(behind(&v, "0.1.9", "0.1.12"), Some(2));
        assert_eq!(behind(&v, "0.1.12", "0.1.12"), Some(0));
        // A version the changelog does not list is still at least one behind.
        assert_eq!(behind(&[], "0.1.5", "0.1.12"), Some(1));
        assert_eq!(behind(&v, "next", "0.1.12"), None);
    }

    #[test]
    fn reads_versions_from_names_and_references() {
        assert_eq!(tarball_version("klappe-design-system-0.1.12.tgz").as_deref(), Some("0.1.12"));
        assert_eq!(tarball_version("other-0.1.12.tgz"), None);
        assert_eq!(version_from_ref("file:../../vendor/klappe-design-system-0.1.5.tgz").as_deref(), Some("0.1.5"));
        assert_eq!(version_from_ref("^0.1.3").as_deref(), Some("0.1.3"));
        assert_eq!(version_from_ref("*"), None);
        assert_eq!(file_ref_path("file:vendor/klappe-design-system-0.1.5.tgz"), Some("vendor/klappe-design-system-0.1.5.tgz"));
        assert_eq!(file_ref_path("*"), None);
    }

    #[test]
    fn splits_the_changelog_by_version() {
        let text = "# Changelog\n\n## 0.1.12\n\n### Fixed\n\n- Checkboxes.\n\n## 0.1.11\n\n- Presets.\n";
        let entries = parse_changelog(text);
        assert_eq!(entries.len(), 2);
        assert_eq!(entries[0].version, "0.1.12");
        assert_eq!(entries[0].text, "### Fixed\n\n- Checkboxes.");
        assert_eq!(entries[1].text, "- Presets.");
    }

    #[test]
    fn dates_a_version_by_the_first_commit_that_added_its_heading() {
        let log = "DATE 2026-11-18T08:00:00-08:00\n@@ -3 +3,15 @@\n+## 0.1.12\n+text\nDATE 2026-11-05T10:00:00Z\n@@ -2,0 +3 @@\n+## 0.1.11\nDATE 2026-11-04T10:00:00Z\n+## 0.1.11\n+## 0.1.10\n";
        let d = changelog_dates(log);
        assert_eq!(d["0.1.12"], "2026-11-18T08:00:00-08:00");
        assert_eq!(d["0.1.11"], "2026-11-04T10:00:00Z");
    }

    #[test]
    fn counts_commits_per_day() {
        let day = |d: &str| chrono::NaiveDate::parse_from_str(d, "%Y-%m-%d").unwrap();
        let filled = fill_days(vec![("2026-11-15".into(), 2), ("2026-11-18".into(), 1)], 90, day("2026-11-18"));
        assert_eq!(filled.iter().map(|d| d.1).collect::<Vec<_>>(), vec![2, 0, 0, 1]);
        assert_eq!(fill_days(filled, 2, day("2026-11-18")), vec![("2026-11-17".to_string(), 0), ("2026-11-18".to_string(), 1)]);
        // The series runs to today, with the quiet days since the last commit as zeros.
        let to_today = fill_days(vec![("2026-11-15".into(), 2), ("2026-11-18".into(), 1)], 90, day("2026-11-20"));
        assert_eq!(to_today.last().unwrap(), &("2026-11-20".to_string(), 0));
        assert_eq!(to_today.len(), 6);
        // A commit older than the window is left out, and the window counts back from today, not from it.
        let window = fill_days(vec![("2026-01-01".into(), 4), ("2026-12-20".into(), 1)], 90, day("2026-12-24"));
        assert_eq!(window.first().unwrap(), &("2026-12-20".to_string(), 1));
        assert_eq!(window.len(), 5);
        // Nothing inside the last 90 days: nothing to chart.
        assert!(fill_days(vec![("2026-06-01".into(), 3)], 90, day("2026-12-24")).is_empty());
        assert_eq!(commits_by_day("2026-11-18\n2026-11-15\n2026-11-15\nnoise\n"), vec![("2026-11-15".to_string(), 2), ("2026-11-18".to_string(), 1)]);
    }

    #[test]
    fn reads_check_output() {
        assert_eq!(parse_check("outputs are current\n", "", 0).state, "current");
        let stale = parse_check("warning: var(--x) resolved\nstale: design/spec.json, design/ds.css\nRun ds sync and commit the result.\n", "", 1);
        assert_eq!(stale.state, "stale");
        assert_eq!(stale.stale, ["design/spec.json", "design/ds.css"]);
        assert_eq!(stale.warnings.len(), 1);
        let bad = parse_check("", "error: roles.primary is not a color\n", 1);
        assert_eq!(bad.state, "errors");
        assert_eq!(bad.errors, ["roles.primary is not a color"]);
        assert_eq!(parse_check("", "", 3).state, "errors");
    }

    #[test]
    fn reads_lint_output() {
        let out = "src/index.css:77  hardcoded color: #7a5af8\nsrc/lib/actions.tsx:229  hardcoded copy: placeholder=\"Find a space\"\n2 findings (1 colors, 1 copy). Colors belong in DESIGN.md; copy belongs elsewhere.\n";
        let (findings, summary) = parse_lint(out);
        assert_eq!(findings.len(), 2);
        assert_eq!(findings[0], Finding { file: "src/index.css".into(), line: 77, kind: "color".into(), text: "#7a5af8".into() });
        assert_eq!(findings[1].kind, "copy");
        assert_eq!(summary.as_deref(), Some("2 findings (1 colors, 1 copy)"));
    }

    #[test]
    fn reads_frontmatter() {
        let text = "---\nname: \"MacBolt\"\ncolors:\n  blue: \"#1456f0\"\nroles:\n  primary: \"{colors.blue}\"\n  on-primary: \"#ffffff\"\nrolesDark:\n  primary: \"{colors.blue!}\"\npreset: 'intent'\n---\n# Body\n";
        let fm = frontmatter(text).unwrap();
        assert_eq!(frontmatter_scalar(fm, "name").as_deref(), Some("MacBolt"));
        assert_eq!(frontmatter_scalar(fm, "preset").as_deref(), Some("intent"));
        assert_eq!(frontmatter_scalar(fm, "colors"), None);
        let roles = role_sources(fm, "roles");
        assert_eq!(roles.get("primary").map(String::as_str), Some("blue"));
        assert!(!roles.contains_key("on-primary"));
        assert_eq!(role_sources(fm, "rolesDark").len(), 1);
        assert!(frontmatter("# No frontmatter\n").is_none());
    }

    #[test]
    fn reads_a_part_file() {
        let text = "'use client'\n// Part renderer for Button. Import only what an app renders.\nimport Button from '@mui/material/Button'\nimport { createPart, type PartRenderer } from './core.js'\nexport const button: PartRenderer = {\n  material: 'Button',\n  render: ({ props, label, variant }) => <Button variant={(variant as 'contained' | 'outlined' | 'text') ?? 'contained'} {...props}>{label}</Button>,\n}\nexport const ButtonPart = createPart([button])\n";
        let p = parse_part(text);
        assert_eq!(p.materials, ["Button"]);
        assert_eq!(p.exports, ["button", "ButtonPart"]);
        assert_eq!(p.reads, ["props", "label", "variant"]);
        assert_eq!(p.variants, ["contained", "outlined", "text"]);
        assert_eq!(p.imports, ["@mui/material/Button", "./core.js"]);
        assert_eq!(p.summary, "Part renderer for Button");
        assert_eq!(parse_part("export const switchControl = controlRenderer('Switch', Switch)").materials, ["Switch"]);
        assert!(parse_part("export interface PartRenderer {\n  material: string\n}").materials.is_empty());
        assert!(parse_part("export function controlRenderer(material: 'Switch' | 'Checkbox', Control: any) {}").materials.is_empty());
    }

    #[test]
    fn finds_part_uses_in_a_source_file() {
        let text = "import { Part } from '@klappe/design-system'\nimport { button } from '@klappe/design-system/parts/button'\nimport { Button } from '@mui/material'\nconst a = <Part name=\"badge\" />\nconst b = <div data-part=\"card card-quiet\" />\nconst c = useParts(['button-primary', 'button-small'])\nconst d = partSx(spec, 'chip')\nconst e = <Button>x</Button>\n";
        let u = file_uses(text);
        assert!(u.imports_package);
        assert_eq!(u.named, ["badge", "card", "card-quiet", "button-primary", "button-small", "chip"]);
        assert_eq!(u.part_imports, ["button"]);
        assert!(u.mui_tags.contains(&"Button".to_string()));
        // Tags only count in files that import Material UI.
        assert!(file_uses("const x = <Button />").mui_tags.is_empty());
    }

    #[test]
    fn splits_material_and_variant() {
        assert_eq!(split_material("Button:contained"), ("Button", Some("contained")));
        assert_eq!(split_material("Chip"), ("Chip", None));
        // DESIGN.md writes `material: none` for a part that renders plain markup.
        assert_eq!(split_material("none"), ("", None));
    }
}
