//! Saved commands: the operator's library in `commands.json`, shared with the SwiftUI app.
//!
//! The file is a tree. A node with `children` is a group (its top-level title is the category), a
//! node with `command` runs, a node titled `-` is a separator. A title that starts with the warning
//! sign marks a risky command. This app adds one optional key, `runsIn` (`"home"` or a project
//! folder); the SwiftUI app ignores keys it does not know. The file is always edited as a tree so
//! separators, symbols and nesting survive a save.

use super::template;
use crate::util::{self, arg, arg_opt, done, guard, Preview};
use anyhow::{anyhow, bail, Result};
use chrono::{DateTime, Days, Local, NaiveDate, SecondsFormat};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::{Path, PathBuf};

/// The commands MacBolt ships with, built into the app.
const DEFAULTS: &str = include_str!("../../../../../../Resources/commands.json");
const WARNING_SIGN: char = '\u{26A0}';
const DANGER_PREFIX: &str = "\u{26A0}\u{FE0E} ";
const HISTORY_CAP: usize = 200;
const CHART_DAYS: i64 = 30;

// MARK: - The file

enum Tree {
    Missing,
    Invalid(String),
    Ok(Vec<Value>),
}

fn commands_file(dir: &Path) -> PathBuf {
    dir.join("commands.json")
}

fn usage_file(dir: &Path) -> PathBuf {
    dir.join("command-usage.json")
}

fn read_tree(dir: &Path) -> Tree {
    let path = commands_file(dir);
    let Ok(text) = std::fs::read_to_string(&path) else {
        return if path.exists() { Tree::Invalid("commands.json could not be read".into()) } else { Tree::Missing };
    };
    match serde_json::from_str::<Value>(&text) {
        Ok(Value::Array(nodes)) => Tree::Ok(nodes),
        Ok(_) => Tree::Invalid("commands.json must be a list of groups and commands".into()),
        Err(e) => Tree::Invalid(format!("commands.json is not valid JSON: {e}")),
    }
}

/// The tree for a command that needs it to exist.
fn require_tree(dir: &Path) -> Result<Vec<Value>> {
    match read_tree(dir) {
        Tree::Ok(nodes) => Ok(nodes),
        Tree::Missing => bail!("There is no commands.json yet. Import the default commands first."),
        Tree::Invalid(why) => bail!("{why}. Open the file and fix it; MacBolt will not overwrite it."),
    }
}

fn write_tree(dir: &Path, nodes: &[Value]) -> Result<()> {
    let mut text = serde_json::to_string_pretty(nodes)?;
    text.push('\n');
    util::write_private(&commands_file(dir), text.as_bytes())
}

fn default_tree() -> Vec<Value> {
    serde_json::from_str(DEFAULTS).unwrap_or_default()
}

// MARK: - Reading the tree

/// One runnable command, flattened out of the tree.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Item {
    pub id: String,
    pub title: String,
    /// The top-level group, which the SwiftUI app shows as the category.
    pub category: String,
    /// Every group above the command, joined: "Git / Branch".
    pub category_path: String,
    pub command: String,
    pub danger: bool,
    /// Its output is saved as a report in the project (explicit in the file, else decided from the text).
    pub report: bool,
    /// Where `report` came from: "file" (a `report` key on the node) or "text" (decided from the command).
    pub report_from: &'static str,
    /// Blanks the person fills in before it runs.
    pub asks_for: Vec<String>,
    /// Why its blanks cannot be filled safely, when they cannot.
    pub blank_problem: Option<String>,
    /// "context", "home" or "project".
    pub runs_in: String,
    /// The fixed project folder, when `runs_in` is "project".
    pub project: Option<String>,
    pub project_name: Option<String>,
    /// Where the node sits in the tree: child indexes from the top.
    #[serde(skip)]
    pointer: Vec<usize>,
    #[serde(skip)]
    raw_title: String,
}

/// A title without the leading signs: "⚠︎ Force push" sorts and shows as "Force push".
fn sort_key(title: &str) -> String {
    title.trim_start_matches(|c: char| !c.is_alphanumeric()).to_string()
}

/// Commands that only print something: their output is worth keeping. Ported from the SwiftUI app.
fn is_report_command(command: &str) -> bool {
    let text = command.trim();
    let starts = [
        "git status", "git log", "git diff", "git branch -vv", "git branch -a", "git remote -v",
        "git rev-list", "git stash list", "git clean -n", "gh auth status",
    ];
    starts.iter().any(|s| text.starts_with(s)) || text.ends_with(" list") || text.ends_with(" ps")
}

fn collect(nodes: &[Value], category: &str, path: &[String], pointer: &[usize], items: &mut Vec<Item>) {
    for (index, node) in nodes.iter().enumerate() {
        let Some(title) = node.get("title").and_then(|t| t.as_str()) else { continue };
        if title == "-" {
            continue;
        }
        let mut here = pointer.to_vec();
        here.push(index);
        if let Some(kids) = node.get("children").and_then(|c| c.as_array()) {
            let top = if category.is_empty() { title } else { category };
            let mut deeper = path.to_vec();
            deeper.push(title.to_string());
            collect(kids, top, &deeper, &here, items);
        } else if let Some(command) = node.get("command").and_then(|c| c.as_str()) {
            let name = if category.is_empty() { "General" } else { category };
            let danger = title.chars().next() == Some(WARNING_SIGN);
            let (runs_in, project) = match node.get("runsIn").and_then(|r| r.as_str()).map(str::trim) {
                None | Some("") | Some("context") => ("context", None),
                Some("home") => ("home", None),
                Some(folder) => ("project", Some(util::expand(folder))),
            };
            items.push(Item {
                id: String::new(),
                title: if danger { sort_key(title) } else { title.to_string() },
                category: name.to_string(),
                category_path: if path.is_empty() { name.to_string() } else { path.join(" / ") },
                command: command.to_string(),
                danger,
                report: node.get("report").and_then(|r| r.as_bool()).unwrap_or_else(|| is_report_command(command)),
                report_from: if node.get("report").and_then(|r| r.as_bool()).is_some() { "file" } else { "text" },
                asks_for: template::placeholders(command),
                blank_problem: template::placeholder_problem(command),
                runs_in: runs_in.to_string(),
                project_name: project.as_ref().and_then(|p| p.file_name()).map(|n| n.to_string_lossy().to_string()),
                project: project.map(|p| p.to_string_lossy().to_string()),
                pointer: here,
                raw_title: title.to_string(),
            });
        }
    }
}

/// Every command in the tree, in file order. Ids come from the category and the title (not from the
/// position), so an id kept by the page still means the same command after the file changes.
pub fn flatten(nodes: &[Value]) -> Vec<Item> {
    let mut items = Vec::new();
    collect(nodes, "", &[], &[], &mut items);
    let mut seen: HashMap<String, usize> = HashMap::new();
    for item in &mut items {
        let base = id_base(&item.category, &item.title);
        let n = seen.entry(base.clone()).or_insert(0);
        *n += 1;
        item.id = if *n == 1 { base } else { format!("{base}~{n}") };
    }
    items
}

fn find<'a>(items: &'a [Item], id: &str) -> Result<&'a Item> {
    items.iter().find(|i| i.id == id).ok_or_else(|| anyhow!("No saved command has the id {id}. It may have been renamed or removed."))
}

fn node_at<'a>(nodes: &'a mut Vec<Value>, pointer: &[usize]) -> Option<&'a mut Value> {
    let (first, rest) = pointer.split_first()?;
    let mut node = nodes.get_mut(*first)?;
    for index in rest {
        node = node.get_mut("children")?.as_array_mut()?.get_mut(*index)?;
    }
    Some(node)
}

/// The list that holds the node at `pointer`.
fn siblings_at<'a>(nodes: &'a mut Vec<Value>, pointer: &[usize]) -> Option<&'a mut Vec<Value>> {
    match pointer.len() {
        0 => None,
        1 => Some(nodes),
        n => node_at(nodes, &pointer[..n - 1])?.get_mut("children")?.as_array_mut(),
    }
}

fn has_runnable(node: &Value) -> bool {
    match node.get("children").and_then(|c| c.as_array()) {
        Some(kids) => kids.iter().any(has_runnable),
        None => node.get("command").is_some(),
    }
}

/// Takes the node at `pointer` out of the tree, then each group above it that this left with nothing to run.
/// Other groups, empty or not, stay as the person made them.
fn remove_at(nodes: &mut Vec<Value>, pointer: &[usize]) -> Option<()> {
    let mut here = pointer.to_vec();
    loop {
        let index = *here.last()?;
        let list = siblings_at(nodes, &here)?;
        if index >= list.len() {
            return None;
        }
        list.remove(index);
        here.pop();
        if here.is_empty() || has_runnable(node_at(nodes, &here)?) {
            return Some(());
        }
    }
}

/// The part of an id that comes from the names, before any `~2` that tells same-named commands apart.
fn id_base(category: &str, title: &str) -> String {
    format!("{}/{}", util::slug(category), util::slug(title))
}

// MARK: - Usage

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Usage {
    #[serde(default)]
    count: u64,
    #[serde(default)]
    last_used: Option<String>,
    #[serde(default)]
    history: Vec<Run>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Run {
    at: String,
    /// The id of the command that ran. Two saved commands can share a text, and usage is kept by text, so
    /// this says which of them it was. Runs recorded before this key existed have none.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    id: Option<String>,
    #[serde(default)]
    project: Option<String>,
    /// What ran, when blanks were filled in.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    text: Option<String>,
    /// The Markdown file a report command's output was saved to, inside the project.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    report: Option<String>,
}

/// Usage is keyed by the command text, as the SwiftUI app keys its "last used" list.
type UsageMap = BTreeMap<String, Usage>;

fn read_usage(dir: &Path) -> UsageMap {
    util::read_json::<UsageMap>(&usage_file(dir)).unwrap_or_default()
}

fn write_usage(dir: &Path, usage: &UsageMap) -> Result<()> {
    let mut text = serde_json::to_string_pretty(usage)?;
    text.push('\n');
    util::write_private(&usage_file(dir), text.as_bytes())
}

#[cfg(test)]
fn record_run(dir: &Path, command: &str, project: Option<&Path>, ran: &str, report: Option<&Path>, at: DateTime<Local>) -> Result<()> {
    record_run_of(dir, None, command, project, ran, report, at)
}

fn record_run_of(dir: &Path, id: Option<&str>, command: &str, project: Option<&Path>, ran: &str, report: Option<&Path>, at: DateTime<Local>) -> Result<()> {
    let mut usage = read_usage(dir);
    let entry = usage.entry(command.to_string()).or_default();
    let stamp = at.to_rfc3339_opts(SecondsFormat::Secs, false);
    entry.count += 1;
    entry.last_used = Some(stamp.clone());
    entry.history.push(Run {
        at: stamp,
        id: id.map(String::from),
        project: project.map(|p| p.to_string_lossy().to_string()),
        // What was typed into the blanks can be a key.
        text: if ran == command { None } else { Some(crate::domains::running::redact_secrets(ran)) },
        report: report.map(|p| p.to_string_lossy().to_string()),
    });
    if entry.history.len() > HISTORY_CAP {
        let extra = entry.history.len() - HISTORY_CAP;
        entry.history.drain(..extra);
    }
    write_usage(dir, &usage)
}

/// The report a run wrote, as a fact: the path is recorded when the terminal opens, before the command has
/// run, so it is named only once the file is there. A run still going, one that failed, or a report the
/// script refused to write (a linked folder) answers nothing.
fn report_written(r: &Run) -> Option<String> {
    r.report.clone().filter(|p| Path::new(p).is_file())
}

/// The command a run belongs to. Usage is kept by text, so when several commands share the text the run's
/// own id decides; a run with no id, or an id no command with that text has now (renamed), goes to the first
/// of them in file order, the only guess there is.
fn owner<'a>(items: &'a [Item], command: &str, run: &Run) -> Option<&'a Item> {
    let mut same = items.iter().filter(|i| i.command == command);
    let first = same.next()?;
    match run.id.as_deref() {
        Some(id) if first.id != id => Some(same.find(|i| i.id == id).unwrap_or(first)),
        _ => Some(first),
    }
}

/// The usage of one command. With a text of its own, the whole entry; with a text it shares, only the runs
/// that are its own, so two commands with the same text do not share one count.
fn usage_of(item: &Item, items: &[Item], usage: &UsageMap) -> Usage {
    let Some(entry) = usage.get(&item.command) else { return Usage::default() };
    if items.iter().filter(|i| i.command == item.command).count() < 2 {
        return entry.clone();
    }
    let history: Vec<Run> = entry.history.iter().filter(|r| owner(items, &item.command, r).map(|o| o.id == item.id).unwrap_or(false)).cloned().collect();
    Usage { count: history.len() as u64, last_used: history.last().map(|r| r.at.clone()), history }
}

fn row(item: &Item, items: &[Item], usage: &UsageMap) -> Value {
    let mut v = serde_json::to_value(item).unwrap_or_else(|_| json!({}));
    let used = usage_of(item, items, usage);
    v["lastUsed"] = json!(used.last_used);
    v["timesUsed"] = json!(used.count);
    v["lastProject"] = json!(used.history.last().and_then(|r| r.project.clone()));
    v
}

/// The last `CHART_DAYS` calendar days up to `today`, oldest first. Steps by days, not by 24 hours, so a
/// daylight saving change cannot skip or repeat a day.
fn chart_days(today: NaiveDate) -> Vec<String> {
    (0..CHART_DAYS as u64).rev().filter_map(|back| today.checked_sub_days(Days::new(back))).map(|d| d.format("%Y-%m-%d").to_string()).collect()
}

/// Newest first by the instant, not by the text: stamps carry the local offset of when they were made.
fn newest_first(a: &str, b: &str) -> std::cmp::Ordering {
    match (DateTime::parse_from_rfc3339(a), DateTime::parse_from_rfc3339(b)) {
        (Ok(x), Ok(y)) => y.cmp(&x),
        _ => b.cmp(a),
    }
}

// MARK: - Reading

pub fn list(_args: &Value) -> Result<Value> {
    Ok(list_in(&util::data_dir()))
}

fn list_in(dir: &Path) -> Value {
    let file = util::tilde(&commands_file(dir));
    let usage_path = util::tilde(&usage_file(dir));
    let defaults = flatten(&default_tree());
    let nodes = match read_tree(dir) {
        Tree::Ok(nodes) => nodes,
        Tree::Missing => {
            return json!({
                "available": false,
                "reason": "There is no commands.json yet.",
                "fix": format!("Import the {} default commands to start your library.", defaults.len()),
                "canImport": true,
                "file": file, "usageFile": usage_path, "commands": [], "categories": [],
                "defaultsMissing": defaults.len(), "counts": { "all": 0, "danger": 0, "used": 0, "blanks": 0 },
            })
        }
        Tree::Invalid(why) => {
            return json!({
                "available": false,
                "reason": why,
                "fix": format!("Open {file} and fix it. MacBolt will not overwrite it."),
                "canImport": false,
                "file": file, "usageFile": usage_path, "commands": [], "categories": [],
                "defaultsMissing": 0, "counts": { "all": 0, "danger": 0, "used": 0, "blanks": 0 },
            })
        }
    };
    let items = flatten(&nodes);
    let usage = read_usage(dir);
    let mut categories: Vec<(String, usize)> = Vec::new();
    for item in &items {
        match categories.iter_mut().find(|(name, _)| *name == item.category) {
            Some((_, n)) => *n += 1,
            None => categories.push((item.category.clone(), 1)),
        }
    }
    let missing = import_into(Some(nodes.clone()), &default_tree()).1;
    json!({
        "available": true,
        "file": file,
        "usageFile": usage_path,
        "commands": items.iter().map(|i| row(i, &items, &usage)).collect::<Vec<_>>(),
        "categories": categories.iter().map(|(name, count)| json!({ "name": name, "count": count })).collect::<Vec<_>>(),
        "defaultsMissing": missing,
        "counts": {
            "all": items.len(),
            "danger": items.iter().filter(|i| i.danger).count(),
            "used": items.iter().filter(|i| usage_of(i, &items, &usage).count > 0).count(),
            "blanks": items.iter().filter(|i| !i.asks_for.is_empty()).count(),
        },
    })
}

pub fn get(args: &Value) -> Result<Value> {
    let id: String = arg(args, "id")?;
    get_in(&util::data_dir(), &id, Local::now())
}

fn get_in(dir: &Path, id: &str, now: DateTime<Local>) -> Result<Value> {
    let nodes = require_tree(dir)?;
    let items = flatten(&nodes);
    let item = find(&items, id)?;
    let usage = read_usage(dir);
    let used = usage_of(item, &items, &usage);

    let history: Vec<Value> = used
        .history
        .iter()
        .rev()
        .map(|r| {
            json!({
                "at": r.at,
                "project": r.project,
                "projectName": r.project.as_ref().and_then(|p| Path::new(p).file_name()).map(|n| n.to_string_lossy().to_string()),
                "text": r.text.clone().unwrap_or_else(|| item.command.clone()),
                "report": report_written(r),
            })
        })
        .collect();

    // One bar per day for the last month, days without a run included, so gaps show.
    let mut per_day: BTreeMap<String, u64> = BTreeMap::new();
    for r in &used.history {
        if let Ok(at) = DateTime::parse_from_rfc3339(&r.at) {
            *per_day.entry(at.with_timezone(&Local).format("%Y-%m-%d").to_string()).or_insert(0) += 1;
        }
    }
    let by_day: Vec<Value> = chart_days(now.date_naive())
        .into_iter()
        .map(|day| {
            let runs = per_day.get(&day).copied().unwrap_or(0);
            json!({ "day": day, "runs": runs })
        })
        .collect();

    let default = flatten(&default_tree()).into_iter().find(|d| d.category.eq_ignore_ascii_case(&item.category) && d.title.eq_ignore_ascii_case(&item.title));
    let mut out = row(item, &items, &usage);
    out["file"] = json!(util::tilde(&commands_file(dir)));
    out["usageFile"] = json!(util::tilde(&usage_file(dir)));
    out["history"] = json!(history);
    out["byDay"] = json!(by_day);
    out["firstUsed"] = json!(used.history.first().map(|r| r.at.clone()));
    out["inDefaults"] = json!(default.is_some());
    out["defaultCommand"] = json!(default.map(|d| d.command));
    out["categories"] = json!(items.iter().fold(Vec::<String>::new(), |mut acc, i| {
        if !acc.contains(&i.category) {
            acc.push(i.category.clone());
        }
        acc
    }));
    out["siblings"] = json!(items.iter().filter(|i| i.category == item.category && i.id != item.id).map(|i| row(i, &items, &usage)).collect::<Vec<_>>());
    Ok(out)
}

/// `commands.runs`: every run recorded from this app, newest first, across all commands. A run is joined to
/// its command by text, so one whose command was renamed keeps its id and one whose command is gone has none.
pub fn runs(_args: &Value) -> Result<Value> {
    Ok(runs_in(&util::data_dir()))
}

fn runs_in(dir: &Path) -> Value {
    let usage_path = util::tilde(&usage_file(dir));
    let items = match read_tree(dir) {
        Tree::Ok(nodes) => flatten(&nodes),
        _ => Vec::new(),
    };
    let usage = read_usage(dir);
    let mut rows: Vec<Value> = usage
        .iter()
        .flat_map(|(command, used)| {
            let items = &items;
            used.history.iter().map(move |r| {
                let item = owner(items, command, r);
                json!({
                    "at": r.at,
                    "id": item.map(|i| i.id.clone()),
                    "title": item.map(|i| i.title.clone()),
                    "category": item.map(|i| i.category.clone()),
                    "command": command,
                    "text": r.text.clone().unwrap_or_else(|| command.clone()),
                    "project": r.project,
                    "projectName": r.project.as_ref().and_then(|p| Path::new(p).file_name()).map(|n| n.to_string_lossy().to_string()),
                    "report": report_written(r),
                    "danger": item.map(|i| i.danger).unwrap_or(false),
                })
            })
        })
        .collect();
    rows.sort_by(|a, b| newest_first(a["at"].as_str().unwrap_or_default(), b["at"].as_str().unwrap_or_default()));
    // No usage file yet is an empty log, not a missing tool.
    json!({ "available": true, "usageFile": usage_path, "runs": rows })
}

// MARK: - Running

/// The folder a command runs in: the `project` argument, else the command's own fixed folder, else
/// the first project of the context the launch guard added, else the home folder. Folders that
/// arrive from the page must be the home folder or one of the operator's projects.
fn run_folder(item: &Item, args: &Value, known: &dyn Fn(&Path) -> bool) -> Result<PathBuf> {
    let home = util::home();
    let check = |text: &str, what: &str| -> Result<PathBuf> {
        let path = util::expand(text);
        if path == home || known(&path) {
            Ok(path)
        } else {
            Err(anyhow!("{} is not one of your projects, so {what} cannot run there.", util::tilde(&path)))
        }
    };
    if let Some(project) = arg_opt::<String>(args, "project").filter(|p| !p.trim().is_empty()) {
        return check(&project, &item.title);
    }
    match item.runs_in.as_str() {
        "home" => return Ok(home.clone()),
        "project" => return check(item.project.as_deref().unwrap_or_default(), &item.title),
        _ => {}
    }
    let first = args.get("context").and_then(|c| c.get("projects")).and_then(|p| p.as_array()).and_then(|p| p.first()).and_then(|p| p.as_str());
    match first {
        Some(project) => check(project, &item.title),
        None => Ok(home.clone()),
    }
}

/// The text that will run, with the blanks filled in. Refuses unsafe templates and missing values.
fn filled_text(item: &Item, args: &Value) -> Result<String> {
    if let Some(problem) = &item.blank_problem {
        bail!("{problem}");
    }
    let values: HashMap<String, String> = arg_opt(args, "values").unwrap_or_default();
    for (name, value) in &values {
        if value.chars().count() > 500 || value.chars().any(|c| c.is_control()) {
            bail!("The value for {name} must be one line of at most 500 characters.");
        }
    }
    let missing: Vec<&str> = item.asks_for.iter().filter(|n| values.get(*n).map(|v| v.trim().is_empty()).unwrap_or(true)).map(|n| n.as_str()).collect();
    if !missing.is_empty() {
        bail!("Fill in {} before running {}.", missing.join(", "), item.title);
    }
    Ok(template::fill(&item.command, &values))
}

pub fn run(args: &Value) -> Result<Value> {
    let dir = util::data_dir();
    let id: String = arg(args, "id")?;
    let nodes = require_tree(&dir)?;
    let items = flatten(&nodes);
    let item = find(&items, &id)?;
    let text = filled_text(item, args)?;
    let folder = run_folder(item, args, &|p| util::is_known_project(p))?;
    if !folder.is_dir() {
        bail!("{} is not a folder.", util::tilde(&folder));
    }
    let report = report_for(item, &folder);
    let preview = run_preview(item, &folder, &text, report.as_ref());
    if let Some(v) = guard(args, &preview) {
        return Ok(v);
    }
    let out = util::open_in_terminal_saving(&folder, Some(&text), &item.title, report.as_ref())?;
    if out.ok {
        let saved = report.as_ref().map(|r| folder.join(r.file(&folder)));
        record_run_of(&dir, Some(&item.id), &item.command, project_of(&folder), &text, saved.as_deref(), Local::now())?;
    }
    Ok(done(&format!("Running {} in {}", item.title, util::tilde(&folder)), Some(&out)))
}

/// The project a run is recorded under. A run in the home folder belongs to no project.
fn project_of(folder: &Path) -> Option<&Path> {
    if folder == util::home() {
        None
    } else {
        Some(folder)
    }
}

/// A command marked as a report keeps its output inside the project it runs in. The home folder is no project.
fn report_for(item: &Item, folder: &Path) -> Option<util::Report> {
    project_of(folder).filter(|_| item.report).map(|_| util::Report::today(&item.title))
}

fn run_preview(item: &Item, folder: &Path, text: &str, report: Option<&util::Report>) -> Preview {
    let mut preview = util::terminal_preview(folder, Some(text));
    if let Some(r) = report {
        preview.effect = format!("{}. Saves what it prints to {}.", preview.effect.trim_end_matches('.'), r.file(folder));
    }
    if item.danger {
        preview.destructive = true;
        preview.effect = format!("Marked risky, so read it first. {}", preview.effect);
    }
    preview
}

// MARK: - Changing the library

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Draft {
    /// The command being edited. Left out: a new command.
    #[serde(default)]
    id: Option<String>,
    title: String,
    command: String,
    category: String,
    #[serde(default)]
    danger: Option<bool>,
    #[serde(default)]
    report: Option<bool>,
    /// "context", "home" or a project folder. Left out: unchanged.
    #[serde(default)]
    runs_in: Option<String>,
}

fn starts_well(title: &str) -> bool {
    title.chars().next().map(|c| c.is_alphanumeric()).unwrap_or(false)
}

fn clean_draft(mut draft: Draft, known: &dyn Fn(&Path) -> bool) -> Result<Draft> {
    draft.title = draft.title.trim().to_string();
    draft.category = draft.category.trim().to_string();
    draft.command = draft.command.trim().to_string();
    if draft.title.is_empty() || draft.title.chars().count() > 120 || draft.title.chars().any(|c| c.is_control()) {
        bail!("Give the command a name of one line, at most 120 characters.");
    }
    // An edit may keep a name from the file that starts with a symbol; apply_save checks a renamed one.
    if draft.id.is_none() && !starts_well(&draft.title) {
        bail!("The name must start with a letter or a number.");
    }
    if draft.category.is_empty() || draft.category == "-" || draft.category.chars().count() > 60 || draft.category.chars().any(|c| c.is_control()) {
        bail!("Give the command a category of one line, at most 60 characters.");
    }
    if draft.command.is_empty() || draft.command.len() > 8000 || draft.command.contains('\0') {
        bail!("The command text is empty or longer than 8000 characters.");
    }
    draft.runs_in = match draft.runs_in.as_deref().map(str::trim) {
        None => None,
        Some("") | Some("context") => Some("context".into()),
        Some("home") => Some("home".into()),
        Some(folder) => {
            let path = util::expand(folder);
            if !known(&path) {
                bail!("{} is not one of your projects.", util::tilde(&path));
            }
            Some(util::tilde(&path))
        }
    };
    Ok(draft)
}

#[derive(Debug)]
struct Saved {
    id: String,
    /// The command text before the edit, when it changed.
    old_command: Option<String>,
    created: bool,
}

/// The list a command of this category goes into: the top-level group of that name, made when
/// missing. "General" with no such group means the top level itself, as the SwiftUI app reads it.
fn group_for<'a>(nodes: &'a mut Vec<Value>, category: &str) -> &'a mut Vec<Value> {
    let found = nodes.iter().position(|n| n.get("children").map(|c| c.is_array()).unwrap_or(false) && n.get("title").and_then(|t| t.as_str()) == Some(category));
    let index = match found {
        Some(i) => i,
        None if category == "General" => return nodes,
        None => {
            nodes.push(json!({ "title": category, "children": [] }));
            nodes.len() - 1
        }
    };
    nodes[index]["children"].as_array_mut().expect("checked above")
}

fn apply_save(nodes: &mut Vec<Value>, draft: &Draft) -> Result<Saved> {
    let items = flatten(nodes);
    let editing = match &draft.id {
        Some(id) => Some(find(&items, id)?.clone()),
        None => None,
    };
    let taken = items.iter().any(|i| {
        editing.as_ref().map(|e| e.id != i.id).unwrap_or(true) && i.category.eq_ignore_ascii_case(&draft.category) && i.title.eq_ignore_ascii_case(&draft.title)
    });
    if taken {
        bail!("{} already has a command named {}. Pick another name.", draft.category, draft.title);
    }
    if editing.as_ref().map(|e| e.title != draft.title).unwrap_or(true) && !starts_well(&draft.title) {
        bail!("The name must start with a letter or a number.");
    }
    // Ids come from the names. Two names that read the same in an id ("Status" and "status!", or two names
    // with no plain letters) would tell themselves apart only by their order, so removing one would hand its
    // id, and every link and pin to it, to the other.
    let base = id_base(&draft.category, &draft.title);
    let moved = editing.as_ref().map(|e| id_base(&e.category, &e.title) != base).unwrap_or(true);
    if moved {
        if let Some(other) = items.iter().find(|i| editing.as_ref().map(|e| e.id != i.id).unwrap_or(true) && id_base(&i.category, &i.title) == base) {
            bail!("The name {} is too close to {} in {}: both would be known as {base}. Pick a name that differs in its letters or numbers.", draft.title, other.title, other.category);
        }
    }
    let danger = draft.danger.unwrap_or(editing.as_ref().map(|e| e.danger).unwrap_or(false));
    // Keep the exact title when nothing about it changed, so a save leaves the file's own spelling alone.
    let raw_title = match &editing {
        Some(e) if e.title == draft.title && e.danger == danger => e.raw_title.clone(),
        _ if danger => format!("{DANGER_PREFIX}{}", draft.title),
        _ => draft.title.clone(),
    };

    let mut node = match &editing {
        Some(e) => node_at(nodes, &e.pointer).cloned().ok_or_else(|| anyhow!("The command moved while it was being saved. Try again."))?,
        None => json!({}),
    };
    let object = node.as_object_mut().ok_or_else(|| anyhow!("commands.json holds something that is not a command where {} should be", draft.title))?;
    object.insert("title".into(), json!(raw_title));
    object.insert("command".into(), json!(draft.command));
    if let Some(report) = draft.report {
        object.insert("report".into(), json!(report));
    }
    match draft.runs_in.as_deref() {
        Some("context") => {
            object.remove("runsIn");
        }
        Some(place) => {
            object.insert("runsIn".into(), json!(place));
        }
        None => {}
    }

    match &editing {
        Some(e) if e.category == draft.category => {
            *node_at(nodes, &e.pointer).expect("found above") = node;
        }
        Some(e) => {
            // Moved to another category: take it out of its group (and the groups that leaves empty), then add it to the new one.
            remove_at(nodes, &e.pointer).ok_or_else(|| anyhow!("The command moved while it was being saved. Try again."))?;
            group_for(nodes, &draft.category).push(node);
        }
        None => group_for(nodes, &draft.category).push(node),
    }

    let after = flatten(nodes);
    let saved = after
        .iter()
        .find(|i| i.category == draft.category && i.title == draft.title)
        .ok_or_else(|| anyhow!("The command could not be found after saving. Nothing was written."))?;
    Ok(Saved {
        id: saved.id.clone(),
        old_command: editing.as_ref().filter(|e| e.command != draft.command).map(|e| e.command.clone()),
        created: editing.is_none(),
    })
}

pub fn save(args: &Value) -> Result<Value> {
    let draft: Draft = arg(args, "command")?;
    save_in(&util::data_dir(), draft, args, &|p| util::is_known_project(p))
}

fn save_in(dir: &Path, draft: Draft, args: &Value, known: &dyn Fn(&Path) -> bool) -> Result<Value> {
    let draft = clean_draft(draft, known)?;
    let mut nodes = match read_tree(dir) {
        Tree::Ok(nodes) => nodes,
        // A first command starts the library when there is no file yet.
        Tree::Missing if draft.id.is_none() => Vec::new(),
        _ => require_tree(dir)?,
    };
    let saved = apply_save(&mut nodes, &draft)?;
    let file = commands_file(dir);
    let preview = Preview {
        effect: if saved.created {
            format!("Adds the command {} to {}.", draft.title, draft.category)
        } else {
            format!("Saves the command {} in {}.", draft.title, draft.category)
        },
        command: format!("write {}\n{} / {}\n{}", util::tilde(&file), draft.category, draft.title, draft.command),
        cwd: None,
        destructive: false,
    };
    if let Some(v) = guard(args, &preview) {
        return Ok(v);
    }
    write_tree(dir, &nodes)?;
    // Usage is kept by command text: carry it over when the text changed and nothing else uses the old text.
    if let Some(old) = &saved.old_command {
        let still_used = flatten(&nodes).iter().any(|i| &i.command == old);
        let mut usage = read_usage(dir);
        if !still_used && !usage.contains_key(&draft.command) {
            if let Some(entry) = usage.remove(old) {
                usage.insert(draft.command.clone(), entry);
                write_usage(dir, &usage)?;
            }
        }
    }
    let mut out = done(if saved.created { "Command added" } else { "Command saved" }, None);
    out["id"] = json!(saved.id);
    Ok(out)
}

/// Takes the command out of the tree, and its group too when that leaves the group empty.
fn apply_delete(nodes: &mut Vec<Value>, id: &str) -> Result<Item> {
    let items = flatten(nodes);
    let item = find(&items, id)?.clone();
    remove_at(nodes, &item.pointer).ok_or_else(|| anyhow!("The command moved while it was being removed. Try again."))?;
    Ok(item)
}

pub fn delete(args: &Value) -> Result<Value> {
    let id: String = arg(args, "id")?;
    delete_in(&util::data_dir(), &id, args)
}

fn delete_in(dir: &Path, id: &str, args: &Value) -> Result<Value> {
    let mut nodes = require_tree(dir)?;
    let item = apply_delete(&mut nodes, id)?;
    let file = commands_file(dir);
    let preview = Preview {
        effect: format!("Removes the command {} from {}. The command text is gone for good unless it is one of the defaults.", item.title, item.category),
        command: format!("write {}\nremove {} / {}\n{}", util::tilde(&file), item.category, item.title, item.command),
        cwd: None,
        destructive: true,
    };
    if let Some(v) = guard(args, &preview) {
        return Ok(v);
    }
    write_tree(dir, &nodes)?;
    Ok(done(&format!("Removed {}", item.title), None))
}

fn key(title: &str) -> String {
    sort_key(title).to_lowercase()
}

/// Adds the default commands the tree does not have yet and returns how many it added. A default
/// counts as present when its group already holds a command with the same name, or any group holds
/// one with the same text (the person may have moved it). Nothing the operator has is changed or removed.
fn import_into(existing: Option<Vec<Value>>, defaults: &[Value]) -> (Vec<Value>, usize) {
    let Some(nodes) = existing else {
        return (defaults.to_vec(), flatten(defaults).len());
    };
    let have: HashSet<String> = flatten(&nodes).into_iter().map(|i| i.command).collect();
    merge_defaults(nodes, defaults, &have)
}

fn merge_defaults(mut nodes: Vec<Value>, defaults: &[Value], have: &HashSet<String>) -> (Vec<Value>, usize) {
    let mut added = 0;
    for default in defaults {
        let Some(title) = default.get("title").and_then(|t| t.as_str()) else { continue };
        if title == "-" {
            continue;
        }
        match default.get("children").and_then(|c| c.as_array()) {
            Some(kids) => {
                let place = nodes.iter().position(|n| n.get("children").map(|c| c.is_array()).unwrap_or(false) && n.get("title").and_then(|t| t.as_str()) == Some(title));
                match place {
                    None => {
                        let (fresh, n) = merge_defaults(Vec::new(), kids, have);
                        if n == flatten(std::slice::from_ref(default)).len() {
                            // All of it is new: the group as shipped, separators included.
                            nodes.push(default.clone());
                        } else if n > 0 {
                            let mut group = default.clone();
                            group["children"] = Value::Array(fresh);
                            nodes.push(group);
                        }
                        added += n;
                    }
                    Some(index) => {
                        let kept = nodes[index]["children"].as_array().cloned().unwrap_or_default();
                        let (merged, n) = merge_defaults(kept, kids, have);
                        nodes[index]["children"] = Value::Array(merged);
                        added += n;
                    }
                }
            }
            None => {
                let Some(command) = default.get("command").and_then(|c| c.as_str()) else { continue };
                let present = have.contains(command)
                    || nodes.iter().any(|n| n.get("children").is_none() && (n.get("title").and_then(|t| t.as_str()).map(key) == Some(key(title)) || n.get("command").and_then(|c| c.as_str()) == Some(command)));
                if !present {
                    nodes.push(default.clone());
                    added += 1;
                }
            }
        }
    }
    (nodes, added)
}

pub fn import(args: &Value) -> Result<Value> {
    import_in(&util::data_dir(), args)
}

fn import_in(dir: &Path, args: &Value) -> Result<Value> {
    let existing = match read_tree(dir) {
        Tree::Ok(nodes) => Some(nodes),
        Tree::Missing => None,
        Tree::Invalid(_) => Some(require_tree(dir)?),
    };
    let fresh = existing.is_none();
    let (nodes, added) = import_into(existing, &default_tree());
    if added == 0 {
        return Ok(done("Your library already has every default command", None));
    }
    let what = if added == 1 { "1 default command".to_string() } else { format!("{added} default commands") };
    let file = commands_file(dir);
    let preview = Preview {
        effect: if fresh {
            format!("Starts your command library with {what}.")
        } else {
            format!("Adds {what} your library does not have. Everything already in it stays as it is.")
        },
        command: format!("write {}\nadd {what}", util::tilde(&file)),
        cwd: None,
        destructive: false,
    };
    if let Some(v) = guard(args, &preview) {
        return Ok(v);
    }
    write_tree(dir, &nodes)?;
    Ok(done(&format!("Added {what}"), None))
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::{Duration, TimeZone};

    fn sample() -> Vec<Value> {
        serde_json::from_value(json!([
            { "title": "Git", "symbol": "arrow.triangle.branch", "children": [
                { "title": "Status", "command": "git status" },
                { "title": "-" },
                { "title": "New branch", "command": "git switch -c <branch>" },
                { "title": "⚠︎ Discard all local changes", "command": "git reset --hard" },
                { "title": "More", "children": [ { "title": "Graph", "command": "git log --graph", "report": false } ] }
            ] },
            { "title": "Dev", "children": [
                { "title": "Status", "command": "docker ps" },
                { "title": "Disk", "command": "df -h", "runsIn": "home" }
            ] },
            { "title": "Loose", "command": "uptime" }
        ]))
        .unwrap()
    }

    fn write_sample(dir: &Path) {
        write_tree(dir, &sample()).unwrap();
    }

    fn known(_: &Path) -> bool {
        false
    }

    #[test]
    fn flattens_the_tree_like_the_mac_app() {
        let items = flatten(&sample());
        let ids: Vec<&str> = items.iter().map(|i| i.id.as_str()).collect();
        assert_eq!(ids, ["git/status", "git/new-branch", "git/discard-all-local-changes", "git/graph", "dev/status", "dev/disk", "general/loose"]);
        let risky = &items[2];
        assert!(risky.danger);
        assert_eq!(risky.title, "Discard all local changes");
        let graph = &items[3];
        assert_eq!(graph.category, "Git");
        assert_eq!(graph.category_path, "Git / More");
        assert!(!graph.report, "an explicit report value wins");
        assert_eq!(graph.report_from, "file");
        assert!(items[0].report, "git status only prints, so it is a report");
        assert_eq!(items[0].report_from, "text");
        assert_eq!(items[1].asks_for, ["branch"]);
        assert_eq!(items[5].runs_in, "home");
        assert_eq!(items[6].category, "General");
    }

    #[test]
    fn duplicate_names_get_their_own_ids() {
        let nodes: Vec<Value> = serde_json::from_value(json!([
            { "title": "Git", "children": [ { "title": "Status", "command": "a" }, { "title": "status!", "command": "b" } ] }
        ]))
        .unwrap();
        let ids: Vec<String> = flatten(&nodes).into_iter().map(|i| i.id).collect();
        assert_eq!(ids, ["git/status", "git/status~2"]);
    }

    #[test]
    fn list_says_when_the_file_is_missing_or_broken_and_creates_nothing() {
        let tmp = tempfile::tempdir().unwrap();
        let v = list_in(tmp.path());
        assert_eq!(v["available"], false);
        assert_eq!(v["canImport"], true);
        assert!(v["defaultsMissing"].as_u64().unwrap() > 50);
        assert_eq!(std::fs::read_dir(tmp.path()).unwrap().count(), 0, "reading must not create files");

        std::fs::write(commands_file(tmp.path()), "{ not json").unwrap();
        let v = list_in(tmp.path());
        assert_eq!(v["available"], false);
        assert_eq!(v["canImport"], false);
        assert!(v["reason"].as_str().unwrap().contains("not valid JSON"));
    }

    #[test]
    fn list_and_get_carry_usage() {
        let tmp = tempfile::tempdir().unwrap();
        write_sample(tmp.path());
        let now = Local.with_ymd_and_hms(2026, 12, 24, 9, 30, 0).unwrap();
        // A real project folder with a real report file: only a written report is named.
        let blog = tmp.path().join("blog");
        std::fs::create_dir_all(blog.join("docs/reports")).unwrap();
        let written = blog.join("docs/reports/2026-12-24-blog-status.md");
        std::fs::write(&written, "# report\n").unwrap();
        record_run(tmp.path(), "git status", Some(Path::new("/code/shop")), "git status", None, now - Duration::days(2)).unwrap();
        record_run(tmp.path(), "git status", Some(&blog), "git status", Some(&written), now).unwrap();

        let v = list_in(tmp.path());
        assert_eq!(v["available"], true);
        assert_eq!(v["counts"]["all"], 7);
        assert_eq!(v["counts"]["danger"], 1);
        assert_eq!(v["counts"]["used"], 1);
        assert_eq!(v["categories"][0], json!({ "name": "Git", "count": 4 }));
        let status = &v["commands"][0];
        assert_eq!(status["timesUsed"], 2);
        assert_eq!(status["lastProject"], blog.to_string_lossy().to_string());
        assert_eq!(v["commands"][1]["timesUsed"], 0);
        assert!(v["commands"][1]["lastUsed"].is_null());

        let d = get_in(tmp.path(), "git/status", now).unwrap();
        assert_eq!(d["history"].as_array().unwrap().len(), 2);
        assert_eq!(d["history"][0]["projectName"], "blog", "newest first");
        assert_eq!(d["history"][0]["report"], written.to_string_lossy().to_string(), "a report run names the file it wrote");
        assert!(d["history"][1]["report"].is_null());
        assert_eq!(d["reportFrom"], "text");

        // Every run across every command, newest first, joined to its command by text.
        let all = runs_in(tmp.path());
        assert_eq!(all["available"], true);
        let runs = all["runs"].as_array().unwrap();
        assert_eq!(runs.len(), 2);
        assert_eq!(runs[0]["id"], "git/status");
        assert_eq!(runs[0]["title"], "Status");
        assert_eq!(runs[0]["projectName"], "blog");
        assert_eq!(runs[0]["report"], written.to_string_lossy().to_string());
        assert_eq!(runs[1]["project"], "/code/shop");
        let days = d["byDay"].as_array().unwrap();
        assert_eq!(days.len(), 30);
        assert_eq!(days[29], json!({ "day": "2026-12-24", "runs": 1 }));
        assert_eq!(days[27], json!({ "day": "2026-12-22", "runs": 1 }));
        assert_eq!(days[28]["runs"], 0);
        assert_eq!(d["siblings"].as_array().unwrap().len(), 3);
        assert!(get_in(tmp.path(), "git/nope", now).is_err());
    }

    #[test]
    fn a_report_that_was_never_written_is_not_named() {
        let tmp = tempfile::tempdir().unwrap();
        write_sample(tmp.path());
        let now = Local.with_ymd_and_hms(2026, 12, 24, 9, 30, 0).unwrap();
        let blog = tmp.path().join("blog");
        std::fs::create_dir_all(&blog).unwrap();
        // Recorded when the terminal opened; the command failed or is still going, so there is no file.
        let expected = blog.join("docs/reports/2026-12-24-blog-status.md");
        record_run(tmp.path(), "git status", Some(&blog), "git status", Some(&expected), now).unwrap();
        let d = get_in(tmp.path(), "git/status", now).unwrap();
        assert!(d["history"][0]["report"].is_null(), "a path to nothing is not a report");
        assert!(runs_in(tmp.path())["runs"][0]["report"].is_null());
        // Once the file is there, the same run names it.
        std::fs::create_dir_all(expected.parent().unwrap()).unwrap();
        std::fs::write(&expected, "# report\n").unwrap();
        assert_eq!(get_in(tmp.path(), "git/status", now).unwrap()["history"][0]["report"], expected.to_string_lossy().to_string());
    }

    #[test]
    fn runs_of_a_command_that_is_gone_keep_their_text_and_no_id() {
        let tmp = tempfile::tempdir().unwrap();
        write_sample(tmp.path());
        record_run(tmp.path(), "make it so", None, "make it so", None, Local::now()).unwrap();
        let all = runs_in(tmp.path());
        assert_eq!(all["runs"][0]["command"], "make it so");
        assert!(all["runs"][0]["id"].is_null());
        assert!(all["runs"][0]["project"].is_null());
        // No usage file yet: an empty log, not a missing tool.
        let empty = tempfile::tempdir().unwrap();
        let none = runs_in(empty.path());
        assert_eq!(none["available"], true);
        assert_eq!(none["runs"].as_array().unwrap().len(), 0);
    }

    #[test]
    fn history_is_capped() {
        let tmp = tempfile::tempdir().unwrap();
        let now = Local::now();
        for _ in 0..(HISTORY_CAP + 5) {
            record_run(tmp.path(), "x", None, "x", None, now).unwrap();
        }
        let usage = read_usage(tmp.path());
        assert_eq!(usage["x"].count as usize, HISTORY_CAP + 5);
        assert_eq!(usage["x"].history.len(), HISTORY_CAP);
    }

    #[test]
    fn a_run_needs_its_blanks_and_a_safe_template() {
        let items = flatten(&sample());
        let branch = &items[1];
        assert!(filled_text(branch, &json!({})).unwrap_err().to_string().contains("Fill in branch"));
        assert_eq!(filled_text(branch, &json!({ "values": { "branch": "fix/a b" } })).unwrap(), "git switch -c 'fix/a b'");
        assert!(filled_text(branch, &json!({ "values": { "branch": "a\nb" } })).is_err());

        let unsafe_nodes: Vec<Value> = serde_json::from_value(json!([{ "title": "Bad", "command": "echo $(git log <n>)" }])).unwrap();
        let bad = &flatten(&unsafe_nodes)[0];
        assert!(filled_text(bad, &json!({ "values": { "n": "1" } })).is_err());
    }

    #[test]
    fn a_run_goes_to_the_asked_project_then_the_fixed_folder_then_the_context_then_home() {
        let items = flatten(&sample());
        let status = &items[0];
        let disk = &items[5];
        let home = util::home();
        let mine = |p: &Path| p == Path::new("/code/shop") || p == Path::new("/code/blog");

        assert_eq!(run_folder(status, &json!({}), &mine).unwrap(), home);
        let ctx = json!({ "context": { "kind": "space", "id": "s", "name": "S", "projects": ["/code/shop", "/code/blog"] } });
        assert_eq!(run_folder(status, &ctx, &mine).unwrap(), PathBuf::from("/code/shop"));
        assert_eq!(run_folder(disk, &ctx, &mine).unwrap(), home, "a fixed folder beats the context");
        let asked = json!({ "project": "/code/blog", "context": ctx["context"] });
        assert_eq!(run_folder(disk, &asked, &mine).unwrap(), PathBuf::from("/code/blog"));
        // A folder the page made up is refused, whichever way it arrives.
        assert!(run_folder(status, &json!({ "project": "/etc" }), &mine).is_err());
        assert!(run_folder(status, &json!({ "context": { "projects": ["/etc"] } }), &mine).is_err());
    }

    #[test]
    fn a_run_in_the_home_folder_is_recorded_without_a_project() {
        assert_eq!(project_of(&util::home()), None);
        assert_eq!(project_of(Path::new("/code/shop")), Some(Path::new("/code/shop")));
        let tmp = tempfile::tempdir().unwrap();
        write_sample(tmp.path());
        let now = Local::now();
        record_run(tmp.path(), "git status", project_of(&util::home()), "git status", None, now).unwrap();
        let d = get_in(tmp.path(), "git/status", now).unwrap();
        assert!(d["history"][0]["project"].is_null());
        assert!(d["history"][0]["projectName"].is_null());
        assert!(d["lastProject"].is_null());
    }

    #[test]
    fn a_risky_command_is_previewed_as_destructive() {
        let items = flatten(&sample());
        let folder = Path::new("/code/shop");
        let safe = run_preview(&items[0], folder, "git status", None);
        assert!(!safe.destructive);
        assert!(items[0].report && report_for(&items[0], &util::home()).is_none(), "the home folder is no project");
        let report = util::Report { title: items[0].title.clone(), folder: "docs/reports".into(), day: "2026-12-24".into() };
        let kept = run_preview(&items[0], folder, "git status", Some(&report));
        assert!(kept.effect.contains("Saves what it prints to docs/reports/2026-12-24-shop-"), "{}", kept.effect);
        let risky = run_preview(&items[2], folder, "git reset --hard", None);
        assert!(risky.destructive);
        assert!(risky.command.ends_with("git reset --hard"));
        assert!(risky.effect.starts_with("Marked risky"));
        // Unconfirmed, the guard only answers with the preview.
        let v = guard(&json!({}), &risky).unwrap();
        assert_eq!(v["preview"]["destructive"], true);
    }

    fn draft(v: Value) -> Draft {
        serde_json::from_value(v).unwrap()
    }

    #[test]
    fn save_previews_first_and_writes_only_when_confirmed() {
        let _lock = crate::util::test_lock();
        let tmp = tempfile::tempdir().unwrap();
        write_sample(tmp.path());
        let before = std::fs::read_to_string(commands_file(tmp.path())).unwrap();
        let d = draft(json!({ "id": "git/status", "title": "Status", "category": "Git", "command": "git status -sb" }));

        let v = save_in(tmp.path(), d.clone(), &json!({}), &known).unwrap();
        assert_eq!(v["preview"]["destructive"], false);
        assert!(v["preview"]["command"].as_str().unwrap().contains("git status -sb"));
        assert_eq!(std::fs::read_to_string(commands_file(tmp.path())).unwrap(), before, "a preview changes nothing");

        record_run(tmp.path(), "git status", None, "git status", None, Local::now()).unwrap();
        // A key typed into a blank is not kept.
        record_run(tmp.path(), "deploy {{args}}", None, "deploy --token abc123secret", None, Local::now()).unwrap();
        assert!(!serde_json::to_string(&read_usage(tmp.path())).unwrap().contains("abc123secret"));
        let v = save_in(tmp.path(), d, &json!({ "confirm": true }), &known).unwrap();
        if std::env::var("BOLT_DRY_RUN").map(|v| v == "1").unwrap_or(false) {
            assert_eq!(v["dryRun"], true);
            return;
        }
        assert_eq!(v["done"], true);
        assert_eq!(v["id"], "git/status");
        let nodes = require_tree(tmp.path()).unwrap();
        assert_eq!(nodes[0]["children"][0]["command"], "git status -sb");
        assert_eq!(nodes[0]["symbol"], "arrow.triangle.branch", "keys this app does not know stay");
        assert_eq!(nodes[0]["children"][1]["title"], "-", "separators stay");
        let usage = read_usage(tmp.path());
        assert_eq!(usage["git status -sb"].count, 1, "usage follows the new text");
        assert!(!usage.contains_key("git status"));
    }

    #[test]
    fn save_edits_in_place_and_keeps_the_rest_of_the_node() {
        let mut nodes = sample();
        let d = clean_draft(draft(json!({ "id": "git/graph", "title": "Graph", "category": "Git", "command": "git log --graph --oneline", "runsIn": "home" })), &known).unwrap();
        let saved = apply_save(&mut nodes, &d).unwrap();
        assert_eq!(saved.id, "git/graph");
        assert_eq!(saved.old_command.as_deref(), Some("git log --graph"));
        let node = &nodes[0]["children"][4]["children"][0];
        assert_eq!(node["command"], "git log --graph --oneline");
        assert_eq!(node["report"], false, "an untouched key stays");
        assert_eq!(node["runsIn"], "home");
    }

    #[test]
    fn save_marks_and_unmarks_risk_in_the_title() {
        let mut nodes = sample();
        let d = clean_draft(draft(json!({ "id": "git/status", "title": "Status", "category": "Git", "command": "git status", "danger": true })), &known).unwrap();
        apply_save(&mut nodes, &d).unwrap();
        assert_eq!(nodes[0]["children"][0]["title"], "⚠︎ Status");
        assert!(flatten(&nodes)[0].danger);

        let d = clean_draft(draft(json!({ "id": "git/discard-all-local-changes", "title": "Discard all local changes", "category": "Git", "command": "git reset --hard", "danger": false })), &known).unwrap();
        apply_save(&mut nodes, &d).unwrap();
        assert_eq!(nodes[0]["children"][3]["title"], "Discard all local changes");
    }

    #[test]
    fn save_adds_moves_and_refuses_duplicates() {
        let mut nodes = sample();
        let add = clean_draft(draft(json!({ "title": "Prune", "category": "Cleanup", "command": "git remote prune origin" })), &known).unwrap();
        let saved = apply_save(&mut nodes, &add).unwrap();
        assert!(saved.created);
        assert_eq!(saved.id, "cleanup/prune");
        assert_eq!(nodes[3]["title"], "Cleanup");

        // Moving the only command out of a group removes the empty group.
        let mv = clean_draft(draft(json!({ "id": "cleanup/prune", "title": "Prune", "category": "Git", "command": "git remote prune origin" })), &known).unwrap();
        let saved = apply_save(&mut nodes, &mv).unwrap();
        assert_eq!(saved.id, "git/prune");
        assert!(nodes.iter().all(|n| n["title"] != "Cleanup"));

        // A command with no group is in "General"; a new one there goes to the top level too.
        let general = clean_draft(draft(json!({ "title": "Who", "category": "General", "command": "whoami" })), &known).unwrap();
        apply_save(&mut nodes, &general).unwrap();
        assert_eq!(nodes.last().unwrap()["title"], "Who");

        let dup = clean_draft(draft(json!({ "title": "status", "category": "Git", "command": "x" })), &known).unwrap();
        assert!(apply_save(&mut nodes, &dup).unwrap_err().to_string().contains("already has a command named"));
    }

    #[test]
    fn drafts_are_checked() {
        let ok = json!({ "title": " Tidy ", "category": "Git", "command": " git gc " });
        let d = clean_draft(draft(ok), &known).unwrap();
        assert_eq!((d.title.as_str(), d.command.as_str()), ("Tidy", "git gc"));
        assert!(clean_draft(draft(json!({ "title": "", "category": "Git", "command": "x" })), &known).is_err());
        assert!(clean_draft(draft(json!({ "title": "⚠ sneaky", "category": "Git", "command": "x" })), &known).is_err());
        assert!(clean_draft(draft(json!({ "title": "A", "category": "-", "command": "x" })), &known).is_err());
        assert!(clean_draft(draft(json!({ "title": "A", "category": "Git", "command": "  " })), &known).is_err());
        // A fixed folder must be one of the operator's projects.
        assert!(clean_draft(draft(json!({ "title": "A", "category": "Git", "command": "x", "runsIn": "/etc" })), &known).is_err());
        let yes = |_: &Path| true;
        assert!(clean_draft(draft(json!({ "title": "A", "category": "Git", "command": "x", "runsIn": "/code/shop" })), &yes).is_ok());
    }

    #[test]
    fn delete_is_destructive_and_waits_for_a_yes() {
        let tmp = tempfile::tempdir().unwrap();
        write_sample(tmp.path());
        let before = std::fs::read_to_string(commands_file(tmp.path())).unwrap();
        let v = delete_in(tmp.path(), "dev/disk", &json!({})).unwrap();
        assert_eq!(v["preview"]["destructive"], true);
        assert!(v["preview"]["command"].as_str().unwrap().contains("remove Dev / Disk"));
        assert_eq!(std::fs::read_to_string(commands_file(tmp.path())).unwrap(), before);
        assert!(delete_in(tmp.path(), "dev/nope", &json!({})).is_err());
    }

    #[test]
    fn delete_takes_the_command_and_an_emptied_group() {
        let mut nodes = sample();
        apply_delete(&mut nodes, "dev/status").unwrap();
        assert_eq!(nodes[1]["children"].as_array().unwrap().len(), 1);
        apply_delete(&mut nodes, "dev/disk").unwrap();
        assert!(nodes.iter().all(|n| n["title"] != "Dev"));
        assert_eq!(flatten(&nodes).len(), 5);
    }

    #[test]
    fn import_adds_only_what_is_missing() {
        let defaults: Vec<Value> = serde_json::from_value(json!([
            { "title": "Git", "children": [
                { "title": "Status", "command": "git status" },
                { "title": "Renamed here", "command": "git reset --hard" },
                { "title": "Fetch", "command": "git fetch" }
            ] },
            { "title": "Agents", "children": [ { "title": "Claude", "command": "claude" }, { "title": "-" }, { "title": "Codex", "command": "codex" } ] }
        ]))
        .unwrap();
        let (nodes, added) = import_into(Some(sample()), &defaults);
        assert_eq!(added, 3, "Fetch plus the two agents; same name or same text counts as present");
        assert_eq!(nodes[0]["children"].as_array().unwrap().last().unwrap()["title"], "Fetch");
        assert_eq!(nodes.last().unwrap()["title"], "Agents");
        let (_, again) = import_into(Some(nodes), &defaults);
        assert_eq!(again, 0);

        let (fresh, n) = import_into(None, &defaults);
        assert_eq!((fresh.len(), n), (2, 5));
    }

    #[test]
    fn import_previews_and_never_overwrites_a_broken_file() {
        let _lock = crate::util::test_lock();
        let tmp = tempfile::tempdir().unwrap();
        let v = import_in(tmp.path(), &json!({})).unwrap();
        assert_eq!(v["preview"]["destructive"], false);
        assert!(!commands_file(tmp.path()).exists(), "a preview writes nothing");

        std::fs::write(commands_file(tmp.path()), "[ broken").unwrap();
        assert!(import_in(tmp.path(), &json!({ "confirm": true })).is_err());
        assert_eq!(std::fs::read_to_string(commands_file(tmp.path())).unwrap(), "[ broken");
    }

    #[test]
    fn commands_that_share_a_text_keep_their_own_runs() {
        let tmp = tempfile::tempdir().unwrap();
        let nodes: Vec<Value> = serde_json::from_value(json!([
            { "title": "Box", "children": [ { "title": "Open here", "command": "box ." } ] },
            { "title": "Containers", "children": [ { "title": "Launch here", "command": "box ." } ] }
        ]))
        .unwrap();
        write_tree(tmp.path(), &nodes).unwrap();
        let now = Local.with_ymd_and_hms(2026, 12, 24, 9, 30, 0).unwrap();
        record_run_of(tmp.path(), Some("containers/launch-here"), "box .", None, "box .", None, now).unwrap();
        let v = list_in(tmp.path());
        assert_eq!(v["commands"][0]["timesUsed"], 0, "a run of the other command is not this one's");
        assert_eq!(v["commands"][1]["timesUsed"], 1);
        assert_eq!(v["counts"]["used"], 1);
        assert_eq!(get_in(tmp.path(), "box/open-here", now).unwrap()["history"].as_array().unwrap().len(), 0);
        assert_eq!(get_in(tmp.path(), "containers/launch-here", now).unwrap()["history"].as_array().unwrap().len(), 1);
        let runs = runs_in(tmp.path());
        assert_eq!(runs["runs"][0]["id"], "containers/launch-here");
        assert_eq!(runs["runs"][0]["title"], "Launch here");
        // A run from before ids were kept, or of a command since renamed, goes to the first with the text.
        record_run(tmp.path(), "box .", None, "box .", None, now).unwrap();
        record_run_of(tmp.path(), Some("box/old-name"), "box .", None, "box .", None, now).unwrap();
        let v = list_in(tmp.path());
        assert_eq!(v["commands"][0]["timesUsed"], 2);
        assert_eq!(v["commands"][1]["timesUsed"], 1);
    }

    #[test]
    fn the_chart_counts_calendar_days() {
        // Around a daylight saving change, stepping back 24 hours from just after midnight skips a day.
        let days = chart_days(NaiveDate::from_ymd_opt(2026, 3, 20).unwrap());
        assert_eq!(days.len(), CHART_DAYS as usize);
        assert_eq!(days.first().unwrap(), "2026-02-19");
        assert_eq!(days.last().unwrap(), "2026-03-20");
        assert!(days.iter().any(|d| d == "2026-03-08"));
        let dates: Vec<NaiveDate> = days.iter().map(|d| NaiveDate::parse_from_str(d, "%Y-%m-%d").unwrap()).collect();
        assert!(dates.windows(2).all(|w| w[1] - w[0] == chrono::TimeDelta::days(1)), "one bar per day, none skipped");
    }

    #[test]
    fn runs_sort_by_the_moment_not_the_text() {
        let tmp = tempfile::tempdir().unwrap();
        // The clocks went back: 01:30-06:00 is 07:30 UTC, 40 minutes before 01:10-07:00 (08:10 UTC).
        let usage = json!({ "uptime": { "count": 2, "history": [
            { "at": "2026-11-01T01:30:00-06:00" },
            { "at": "2026-11-01T01:10:00-07:00" }
        ] } });
        std::fs::write(usage_file(tmp.path()), usage.to_string()).unwrap();
        let runs = runs_in(tmp.path());
        assert_eq!(runs["runs"][0]["at"], "2026-11-01T01:10:00-07:00", "the later moment comes first");
    }

    #[test]
    fn a_default_moved_to_another_group_is_not_missing() {
        let defaults: Vec<Value> = serde_json::from_value(json!([
            { "title": "Local Dev", "children": [ { "title": "List dot files", "command": "ls -lAdt ~/.[^.]*" }, { "title": "Disk", "command": "df -h" } ] },
            { "title": "Fresh", "children": [ { "title": "Up", "command": "uptime" }, { "title": "Who", "command": "whoami" } ] }
        ]))
        .unwrap();
        let mine: Vec<Value> = serde_json::from_value(json!([
            { "title": "Local Dev", "children": [ { "title": "Disk", "command": "df -h" } ] },
            { "title": "Dot files", "children": [ { "title": "Newest dot files", "command": "ls -lAdt ~/.[^.]*" } ] },
            { "title": "Misc", "children": [ { "title": "Uptime", "command": "uptime" } ] }
        ]))
        .unwrap();
        let (nodes, added) = import_into(Some(mine), &defaults);
        assert_eq!(added, 1, "only Who is new; the moved commands are already here");
        let fresh = nodes.iter().find(|n| n["title"] == "Fresh").unwrap();
        assert_eq!(fresh["children"].as_array().unwrap().len(), 1);
        assert_eq!(import_into(Some(nodes), &defaults).1, 0);
    }

    #[test]
    fn removing_a_command_leaves_other_groups_alone() {
        let mut nodes: Vec<Value> = serde_json::from_value(json!([
            { "title": "Later", "children": [] },
            { "title": "Notes", "children": [ { "title": "-" } ] },
            { "title": "Git", "children": [
                { "title": "A", "command": "a" },
                { "title": "B", "command": "b" },
                { "title": "More", "children": [ { "title": "C", "command": "c" } ] }
            ] }
        ]))
        .unwrap();
        apply_delete(&mut nodes, "git/a").unwrap();
        assert_eq!(nodes[0]["title"], "Later", "an empty group the person made stays");
        assert_eq!(nodes[1]["title"], "Notes");
        // A nested group the removal emptied goes with it.
        apply_delete(&mut nodes, "git/c").unwrap();
        assert_eq!(nodes[2]["children"].as_array().unwrap().len(), 1);
        // Moving the last command out takes its group, and only that group.
        let mv = clean_draft(draft(json!({ "id": "git/b", "title": "B", "category": "Later", "command": "b" })), &known).unwrap();
        apply_save(&mut nodes, &mv).unwrap();
        let titles: Vec<&str> = nodes.iter().map(|n| n["title"].as_str().unwrap()).collect();
        assert_eq!(titles, ["Later", "Notes"]);
        assert_eq!(nodes[0]["children"][0]["command"], "b");
    }

    #[test]
    fn a_name_from_the_file_that_starts_with_a_symbol_can_be_kept() {
        let mut nodes: Vec<Value> = serde_json::from_value(json!([{ "title": "Dev", "children": [ { "title": "🐳 Docker ps", "command": "docker ps" } ] }])).unwrap();
        let id = flatten(&nodes)[0].id.clone();
        let keep = clean_draft(draft(json!({ "id": id, "title": "🐳 Docker ps", "category": "Dev", "command": "docker ps -a" })), &known).unwrap();
        apply_save(&mut nodes, &keep).unwrap();
        assert_eq!(nodes[0]["children"][0]["command"], "docker ps -a");
        let renamed = clean_draft(draft(json!({ "id": id, "title": "🐋 Docker", "category": "Dev", "command": "docker ps" })), &known).unwrap();
        assert!(apply_save(&mut nodes, &renamed).unwrap_err().to_string().contains("must start with"));
        assert!(clean_draft(draft(json!({ "title": "🐳 New", "category": "Dev", "command": "x" })), &known).is_err());
    }

    #[test]
    fn a_name_that_would_share_an_id_is_refused() {
        let mut nodes = sample();
        let close = clean_draft(draft(json!({ "title": "Status!", "category": "Git", "command": "git status -s" })), &known).unwrap();
        assert!(apply_save(&mut nodes, &close).unwrap_err().to_string().contains("too close to Status"));
        let moved = clean_draft(draft(json!({ "id": "dev/status", "title": "Status", "category": "Git", "command": "docker ps" })), &known).unwrap();
        assert!(apply_save(&mut nodes, &moved).is_err());
        // A file that already has such names can still be edited.
        let mut dup: Vec<Value> = serde_json::from_value(json!([
            { "title": "Git", "children": [ { "title": "Status", "command": "a" }, { "title": "status!", "command": "b" } ] }
        ]))
        .unwrap();
        let edit = clean_draft(draft(json!({ "id": "git/status~2", "title": "status!", "category": "Git", "command": "bb" })), &known).unwrap();
        assert_eq!(apply_save(&mut dup, &edit).unwrap().id, "git/status~2");
    }

    #[test]
    fn the_built_in_defaults_parse() {
        let items = flatten(&default_tree());
        assert!(items.len() > 50);
        assert!(items.iter().any(|i| i.danger));
        assert!(items.iter().all(|i| !i.id.is_empty()));
    }
}
