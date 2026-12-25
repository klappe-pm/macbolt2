//! plan.*: plan items read from every project's plan files.

use super::parse::{self, Item, Kind};
use super::source::{self, Want};
use crate::util;
use anyhow::{anyhow, Result};
use rayon::prelude::*;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};

/// One plan file, read.
pub struct PlanFile {
    pub repo: PathBuf,
    pub file: PathBuf,
    pub modified: Option<String>,
    pub items: Vec<Item>,
}

/// Every plan file of every project, read in parallel. Also returns how many folder files each project left out.
pub fn read_all() -> (Vec<PlanFile>, Vec<(PathBuf, usize)>) {
    read_all_capped(source::FOLDER_CAP)
}

/// `read_all` with the per-folder cap chosen by the caller.
pub fn read_all_capped(cap: usize) -> (Vec<PlanFile>, Vec<(PathBuf, usize)>) {
    let today = source::today();
    let per_repo: Vec<(Vec<PlanFile>, (PathBuf, usize))> = source::repos()
        .par_iter()
        .map(|repo| {
            let found = source::find_files_capped(repo, Want::Plans, cap);
            let files = found
                .files
                .iter()
                .filter_map(|file| {
                    let text = std::fs::read_to_string(file).ok()?;
                    Some(PlanFile { repo: repo.clone(), file: file.clone(), modified: source::modified_iso(file), items: parse::parse_plan(&text, today) })
                })
                .collect();
            (files, (repo.clone(), found.skipped))
        })
        .collect();
    let mut files = Vec::new();
    let mut skipped = Vec::new();
    for (f, s) in per_repo {
        files.extend(f);
        if s.1 > 0 {
            skipped.push(s);
        }
    }
    (files, skipped)
}

fn rank(status: &str) -> u8 {
    match status {
        "in progress" => 0,
        "blocked" => 1,
        "open" => 2,
        _ => 3,
    }
}

/// What the row's one next step is: tick the box when there is one, otherwise open the file.
fn suggested(item: &Item) -> &'static str {
    if item.kind == Kind::Checkbox && !item.done {
        "markDone"
    } else {
        "openFile"
    }
}

fn row(repo: &Path, file: &Path, item: &Item, modified: Option<&str>) -> Value {
    let mut v = source::item_json(repo, file, item, modified);
    v["suggested"] = json!(suggested(item));
    v
}

/// A row for the long list: the same item with long words cut and the row's notes left for the detail screen.
fn list_row(repo: &Path, file: &Path, item: &Item, modified: Option<&str>) -> Value {
    let mut v = row(repo, file, item, modified);
    if item.text.chars().count() > 200 {
        v["text"] = json!(format!("{}…", item.text.chars().take(199).collect::<String>().trim_end()));
    }
    v["note"] = Value::Null;
    v
}

pub fn list(args: &Value) -> Result<Value> {
    // `{"allFiles": true}` lifts the per-folder cap (still bounded), so the files a count said were "not read" can be read.
    let all_files = util::arg_opt::<bool>(args, "allFiles").unwrap_or(false);
    let cap = if all_files { source::FOLDER_CAP_ALL } else { source::FOLDER_CAP };
    let (files, skipped) = read_all_capped(cap);
    let mut rows: Vec<(u8, std::cmp::Reverse<String>, String, usize, Value)> = Vec::new();
    let mut file_rows = Vec::new();
    let mut projects: Vec<Value> = Vec::new();
    let mut by_project: std::collections::BTreeMap<String, [usize; 5]> = Default::default();
    let today = source::today().to_string();
    let (mut open, mut done, mut blocked, mut due, mut overdue) = (0, 0, 0, 0, 0);
    for f in &files {
        let (mut f_open, mut f_done, mut f_blocked) = (0usize, 0usize, 0usize);
        for item in &f.items {
            match item.status {
                "done" => f_done += 1,
                "blocked" => {
                    f_blocked += 1;
                    f_open += 1;
                }
                _ => f_open += 1,
            }
            if !item.done {
                if let Some(d) = &item.due {
                    due += 1;
                    if d.as_str() < today.as_str() {
                        overdue += 1;
                    }
                }
            }
            rows.push((rank(item.status), std::cmp::Reverse(f.modified.clone().unwrap_or_default()), f.file.to_string_lossy().to_string(), item.line, list_row(&f.repo, &f.file, item, f.modified.as_deref())));
        }
        open += f_open;
        done += f_done;
        blocked += f_blocked;
        let p = by_project.entry(f.repo.to_string_lossy().to_string()).or_default();
        p[0] += f_open;
        p[1] += f_done;
        p[2] += f_blocked;
        p[3] += 1;
        let rel = f.file.strip_prefix(&f.repo).unwrap_or(&f.file).to_string_lossy().to_string();
        file_rows.push(json!({
            "path": f.file.to_string_lossy(),
            "file": util::tilde(&f.file),
            "rel": rel,
            "project": f.repo.to_string_lossy(),
            "projectName": source::name_of(&f.repo),
            "items": f.items.len(),
            "open": f_open,
            "done": f_done,
            "blocked": f_blocked,
            "modified": f.modified,
        }));
    }
    for (repo, n) in &skipped {
        by_project.entry(repo.to_string_lossy().to_string()).or_default()[4] = *n;
    }
    for (project, c) in &by_project {
        let newest = files.iter().filter(|f| f.repo.to_string_lossy() == project.as_str()).filter_map(|f| f.modified.clone()).max();
        projects.push(json!({
            "project": project,
            "projectName": source::name_of(Path::new(project)),
            "open": c[0],
            "done": c[1],
            "blocked": c[2],
            "files": c[3],
            "skippedFiles": c[4],
            "modified": newest,
        }));
    }
    // By status, then the file saved most recently: old plans sink.
    rows.sort_by(|a, b| (a.0, &a.1, &a.2, a.3).cmp(&(b.0, &b.1, &b.2, b.3)));
    let items: Vec<Value> = rows.into_iter().map(|r| r.4).collect();
    Ok(json!({
        "items": items,
        "files": file_rows,
        "projects": projects,
        "counts": { "items": open + done, "open": open, "done": done, "blocked": blocked, "due": due, "overdue": overdue, "files": files.len() },
        "reads": "PLAN.md, ROADMAP.md, *-plan.md, plans/**/*.md, docs/plans/**/*.md",
        "folderCap": cap,
        "allFiles": all_files,
    }))
}

/// Labels (`WI-85`, `Step 2`) named in a "blocked by" text that are other items of the same file.
fn blockers<'a>(items: &'a [Item], item: &Item) -> Vec<&'a Item> {
    let Some(waits) = &item.blocked_by else { return Vec::new() };
    let lower = waits.to_lowercase();
    let words: Vec<&str> = lower.split(|c: char| !(c.is_alphanumeric() || c == '-' || c == '_')).filter(|w| !w.is_empty()).collect();
    items
        .iter()
        .filter(|other| other.line != item.line)
        .filter(|other| {
            // "PR-3" names a row by its PR even when its label is its lane.
            let named = other.refs.iter().any(|r| words.contains(&r.to_lowercase().as_str()));
            named || match &other.label {
            Some(label) => {
                let l = label.to_lowercase();
                if l.chars().all(|c| c.is_ascii_digit()) {
                    // A bare number only counts after the word "step" and inside the same section.
                    other.section == item.section && words.windows(2).any(|w| (w[0] == "step" || w[0] == "steps" || w[0] == "and") && w[1] == l)
                } else {
                    words.contains(&l.as_str())
                }
            }
            None => false,
            }
        })
        .take(8)
        .collect()
}

pub fn get(args: &Value) -> Result<Value> {
    let id: String = util::arg(args, "id")?;
    let found = source::locate(&id, Want::Plans)?;
    let item = found.item();
    let modified = source::modified_iso(&found.file);
    let m = modified.as_deref();
    let siblings: Vec<Value> = found.items.iter().filter(|i| i.section == item.section && i.section_line == item.section_line).map(|i| row(&found.repo, &found.file, i, m)).collect();
    let waits_on: Vec<Value> = blockers(&found.items, item).into_iter().map(|i| row(&found.repo, &found.file, i, m)).collect();
    let blocks: Vec<Value> = found
        .items
        .iter()
        .filter(|other| other.line != item.line && !other.done && blockers(&found.items, other).iter().any(|b| b.line == item.line))
        .take(8)
        .map(|i| row(&found.repo, &found.file, i, m))
        .collect();
    let in_file = found.items.len();
    let done_in_file = found.items.iter().filter(|i| i.done).count();
    Ok(json!({
        "item": row(&found.repo, &found.file, item, m),
        "siblings": siblings,
        "waitsOn": waits_on,
        "blocks": blocks,
        "context": source::section_text(&found.text, item),
        "history": source::file_history(&found.repo, &found.file),
        "lineChange": source::line_blame(&found.repo, &found.file, item.line),
        "fileCounts": { "items": in_file, "done": done_in_file, "open": in_file - done_in_file },
    }))
}

/// Ticks or clears one checkbox. Shared with `todos.complete`.
pub fn set_box(args: &Value, id: &str, done: bool, want: Want) -> Result<Value> {
    let found = source::locate(id, want)?;
    let item = found.item();
    if item.kind != Kind::Checkbox {
        return Err(anyhow!("This item is a {} in {}, not a checkbox. Open the file to change its status.", item.kind.word(), util::tilde(&found.file)));
    }
    let before = source::line_of(&found.text, item.line).ok_or_else(|| anyhow!("line {} is gone from {}", item.line, util::tilde(&found.file)))?.to_string();
    let after = parse::set_checkbox(&before, done).ok_or_else(|| anyhow!("line {} of {} is no longer a checkbox", item.line, util::tilde(&found.file)))?;
    let place = format!("{}:{}", util::tilde(&found.file), item.line);
    if before == after {
        return Ok(json!({ "done": true, "ok": true, "message": format!("Already {} at {place}", if done { "ticked" } else { "open" }) }));
    }
    let preview = util::Preview {
        effect: format!("{} the box at {place}. Nothing is committed.", if done { "Ticks" } else { "Clears" }),
        command: format!("edit {place}\n- {}\n+ {}", before.trim_end(), after.trim_end()),
        cwd: Some(util::tilde(&found.repo)),
        destructive: false,
    };
    if let Some(v) = util::guard(args, &preview) {
        return Ok(v);
    }
    source::replace_line(&found.file, item.line, &before, &after)?;
    Ok(util::done(&format!("{} at {place}", if done { "Marked done" } else { "Marked open" }), None))
}

pub fn set_done(args: &Value) -> Result<Value> {
    let id: String = util::arg(args, "id")?;
    let done: bool = util::arg(args, "done")?;
    set_box(args, &id, done, Want::Plans)
}

pub fn open(args: &Value) -> Result<Value> {
    let id: String = util::arg(args, "id")?;
    let found = source::locate(&id, Want::Plans)?;
    util::open_in_editor(args, &found.file, Some(found.item().line))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn items(text: &str) -> Vec<Item> {
        parse::parse_plan(text, source::today())
    }

    #[test]
    fn finds_the_items_a_blocked_item_waits_on() {
        let text = "| id | item | status | evidence |\n|---|---|---|---|\n| WI-1 | Gate | INPRG | x |\n| WI-2 | Tiers | READY | x |\n| WI-3 | Rollout | BLOCKED | Blocked on WI-1 and WI-2 (see notes). |\n";
        let all = items(text);
        let waits = blockers(&all, &all[2]);
        assert_eq!(waits.iter().map(|i| i.label.clone().unwrap()).collect::<Vec<_>>(), vec!["WI-1", "WI-2"]);
        assert!(blockers(&all, &all[0]).is_empty());
    }

    #[test]
    fn step_numbers_only_count_after_the_word_step() {
        let text = "| Step | Work | Waits for |\n|---|---|---|\n| 1 | Schema | |\n| 2 | Sender | Step 1 |\n| 3 | Preview | 2 reviewers |\n";
        let all = items(text);
        assert_eq!(blockers(&all, &all[1]).len(), 1);
        assert!(blockers(&all, &all[2]).is_empty());
    }

    #[test]
    fn open_checkboxes_suggest_ticking_and_everything_else_the_file() {
        let all = items("- [ ] a\n- [x] b\n");
        assert_eq!(suggested(&all[0]), "markDone");
        assert_eq!(suggested(&all[1]), "openFile");
        let rows = items("| item | status |\n|---|---|\n| a | READY |\n");
        assert_eq!(suggested(&rows[0]), "openFile");
    }
}
