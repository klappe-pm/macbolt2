//! `configstore.rules.export {ids?, confirm?}`: writes rules edited in MacBolt into a new branch of
//! shared-components, in a new worktree beside the others (`<repo>.worktrees/sc-rules-edit-<date>-<n>`, branch
//! `sc-rules-edit/<date>-<n>`), from the commit the rules folder is on. Each rule's section of its area's
//! `RULES.md` is replaced (or added), the rest of the file kept byte for byte, and its `rules.json` entry is
//! written as the store holds it. The rules folder's tests run there; only when they pass is the change
//! committed, locally. Nothing is pushed, and the checkout the rules are read from is not written.

use super::rule_edit::{self, Live};
use super::rules::{self, Located};
use super::store;
use crate::util::{self, Preview};
use anyhow::{anyhow, bail, Result};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};

fn git(dir: &Path, args: &[&str]) -> Result<String> {
    let out = util::run("git", args, Some(dir), 60)?;
    if !out.ok {
        bail!("git {} failed: {}", args.join(" "), out.stderr.trim());
    }
    Ok(out.stdout.trim().to_string())
}

/// Where the export goes: the repository the rules folder is in, the folder's place in it, the main checkout
/// (whose `.worktrees` folder gets the new worktree) and the commit to start from.
pub struct Target {
    pub top: PathBuf,
    pub rel: PathBuf,
    pub main: PathBuf,
    pub base: String,
    pub base_branch: Option<String>,
    pub uncommitted: usize,
}

pub fn target(loc: &Located) -> Result<Target> {
    let top = PathBuf::from(git(&loc.root, &["rev-parse", "--show-toplevel"])?);
    let root = std::fs::canonicalize(&loc.root)?;
    let top_c = std::fs::canonicalize(&top)?;
    let rel = root.strip_prefix(&top_c).map_err(|_| anyhow!("the rules folder is not inside its repository"))?.to_path_buf();
    let common = PathBuf::from(git(&top, &["rev-parse", "--path-format=absolute", "--git-common-dir"])?);
    let main = if common.file_name().is_some_and(|n| n == ".git") { common.parent().map(Path::to_path_buf).unwrap_or(top.clone()) } else { top.clone() };
    let base = git(&top, &["rev-parse", "HEAD"])?;
    let base_branch = git(&top, &["branch", "--show-current"]).ok().filter(|b| !b.is_empty());
    let rel_s = rel.to_string_lossy().to_string();
    let status = git(&top, &["status", "--porcelain", "--", if rel_s.is_empty() { "." } else { &rel_s }])?;
    Ok(Target { top, rel, main, base, base_branch, uncommitted: status.lines().filter(|l| !l.trim().is_empty()).count() })
}

/// The first free `<date>-<n>`: neither the branch nor the folder exists.
fn free_name(t: &Target, parent: &Path) -> Result<(String, PathBuf)> {
    let date = chrono::Local::now().format("%Y-%m-%d").to_string();
    for n in 1..1000 {
        let branch = format!("sc-rules-edit/{date}-{n}");
        let folder = parent.join(format!("sc-rules-edit-{date}-{n}"));
        let exists = util::run("git", &["rev-parse", "--verify", "--quiet", &format!("refs/heads/{branch}")], Some(&t.top), 30)?.ok;
        if !exists && !folder.exists() {
            return Ok((branch, folder));
        }
    }
    bail!("no free name for the export branch")
}

fn worktrees_parent(main: &Path) -> PathBuf {
    let name = main.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_else(|| "repo".into());
    main.parent().unwrap_or(main).join(format!("{name}.worktrees"))
}

/// Replaces (or adds) one rule's section in an area file's text. `old_anchor` is where it is now, if anywhere.
pub fn put_section(text: &str, old_anchor: Option<&str>, section: &str) -> String {
    let body = section.trim_end();
    if let Some((start, end)) = old_anchor.and_then(|a| rules::section_range(text, a)) {
        let old = &text[start..end];
        let trailing = &old[old.trim_end().len()..];
        let trailing = if trailing.is_empty() && end < text.len() { "\n\n" } else if trailing.is_empty() { "\n" } else { trailing };
        return format!("{}{}{}{}", &text[..start], body, trailing, &text[end..]);
    }
    let mut out = text.trim_end().to_string();
    out.push_str("\n\n");
    out.push_str(body);
    out.push('\n');
    out
}

/// Removes one rule's section (when it moved to another area).
pub fn drop_section(text: &str, anchor: &str) -> String {
    match rules::section_range(text, anchor) {
        Some((start, end)) => {
            let mut out = format!("{}{}", &text[..start], &text[end..]);
            if !out.ends_with('\n') {
                out.push('\n');
            }
            out
        }
        None => text.to_string(),
    }
}

/// The rules to export: those named, else every rule edited in MacBolt.
fn chosen<'a>(all: &'a [Live], ids: Option<&[String]>) -> Result<Vec<&'a Live>> {
    match ids {
        Some(ids) if !ids.is_empty() => ids
            .iter()
            .map(|id| all.iter().find(|r| &r.id == id).ok_or_else(|| anyhow!("No rule {id} in the store.")))
            .collect::<Result<Vec<_>>>(),
        _ => Ok(all.iter().filter(|r| r.edited.is_some()).collect()),
    }
}

/// A file of the rules folder as the commit the export starts from holds it (never the working copy, whose
/// uncommitted changes the export does not carry).
fn at_base(t: &Target, rel_file: &str) -> Option<String> {
    let rel = t.rel.to_string_lossy();
    let path = if rel.is_empty() { rel_file.to_string() } else { format!("{rel}/{rel_file}") };
    let out = util::run("git", &["show", &format!("{}:{path}", t.base)], Some(&t.top), 30).ok()?;
    out.ok.then_some(out.stdout)
}

/// The new text of each file the export changes, relative to the rules folder: `rules.json` and each area file.
/// `read` gives a file as the base commit holds it.
pub fn plan_files(conn: &rusqlite::Connection, read: &dyn Fn(&str) -> Option<String>, picked: &[&Live]) -> Result<BTreeMap<String, String>> {
    let index_text = read("rules.json").ok_or_else(|| anyhow!("rules.json is not in the commit the rules folder is on"))?;
    let mut index: Value = serde_json::from_str(&index_text)?;
    let list = match index.as_array_mut() {
        Some(l) => l,
        None => index.get_mut("rules").and_then(|r| r.as_array_mut()).ok_or_else(|| anyhow!("rules.json holds no list of rules"))?,
    };
    let mut areas: BTreeMap<String, String> = BTreeMap::new();
    let read_area = |areas: &mut BTreeMap<String, String>, path: &str| -> Result<()> {
        if !areas.contains_key(path) {
            if !rules::rel_ok(path) {
                bail!("not a path in the rules folder: {path}");
            }
            let text = read(path).ok_or_else(|| anyhow!("{path} is not in the rules folder's commit: a rule's area must already have its RULES.md"))?;
            areas.insert(path.to_string(), text);
        }
        Ok(())
    };
    for r in picked {
        if r.withheld {
            bail!("The store keeps no text for {}, so it cannot be exported.", r.id);
        }
        let section = rule_edit::body_text(conn, r).ok_or_else(|| anyhow!("The store keeps no text for {}.", r.id))?;
        let new_path = format!("{}/RULES.md", r.area);
        let new_anchor = rules::slug(&r.title);
        let pos = list.iter().position(|e| e.get("id").and_then(|i| i.as_str()) == Some(r.id.as_str()));
        let old = pos.map(|i| list[i].clone());
        let old_path = old.as_ref().and_then(|o| o.get("path")).and_then(|p| p.as_str()).map(String::from);
        let old_anchor = old.as_ref().and_then(|o| o.get("anchor")).and_then(|p| p.as_str()).map(String::from);
        read_area(&mut areas, &new_path)?;
        match (&old_path, &old_anchor) {
            (Some(op), Some(oa)) if *op != new_path => {
                read_area(&mut areas, op)?;
                let t = drop_section(&areas[op.as_str()], oa);
                areas.insert(op.clone(), t);
                let t = put_section(&areas[&new_path], None, &section);
                areas.insert(new_path.clone(), t);
            }
            _ => {
                let t = put_section(&areas[&new_path], old_anchor.as_deref().or(Some(new_anchor.as_str())), &section);
                areas.insert(new_path.clone(), t);
            }
        }
        match pos {
            Some(i) => list[i] = r.value.clone(),
            None => list.push(r.value.clone()),
        }
    }
    let mut out: BTreeMap<String, String> = BTreeMap::new();
    let mut new_index = serde_json::to_string_pretty(&index)?;
    if index_text.ends_with('\n') {
        new_index.push('\n');
    }
    if new_index != index_text {
        out.insert("rules.json".into(), new_index);
    }
    for (path, text) in areas {
        if read(&path).as_deref() != Some(text.as_str()) {
            out.insert(path, text);
        }
    }
    Ok(out)
}

/// Fails when a path (relative to `root`), or a folder on the way to it from `root`, is a symbolic link. `root`
/// itself is not checked (a temporary folder may sit under one); a path that does not exist yet is fine.
pub fn refuse_links(root: &Path, rel_paths: &[String]) -> Result<()> {
    for rel in rel_paths {
        let mut at = root.to_path_buf();
        for part in Path::new(rel).components() {
            match part {
                std::path::Component::Normal(p) => at.push(p),
                _ => bail!("not a path inside the worktree: {rel}"),
            }
            match std::fs::symlink_metadata(&at) {
                Ok(m) if m.file_type().is_symlink() => bail!("{} is a symbolic link, so the export does not write through it.", at.strip_prefix(root).unwrap_or(&at).display()),
                Ok(_) => {}
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => break,
                Err(e) => return Err(e.into()),
            }
        }
    }
    Ok(())
}

/// The rules folder's tests (`node --test test/*.test.mjs`), the glob expanded here.
fn run_tests(folder: &Path) -> Value {
    let tests: Vec<String> = std::fs::read_dir(folder.join("test"))
        .map(|d| d.filter_map(|e| e.ok()).map(|e| e.file_name().to_string_lossy().to_string()).filter(|n| n.ends_with(".test.mjs")).collect())
        .unwrap_or_default();
    let mut tests = tests;
    tests.sort();
    if tests.is_empty() {
        return json!({ "ran": false, "ok": false, "command": null, "output": "The rules folder has no test/*.test.mjs." });
    }
    if !util::has_tool("node") {
        return json!({ "ran": false, "ok": false, "command": null, "output": "node is not installed, so the rules folder's tests could not run." });
    }
    let paths: Vec<String> = tests.iter().map(|t| format!("test/{t}")).collect();
    let mut args: Vec<&str> = vec!["--test"];
    args.extend(paths.iter().map(String::as_str));
    let command = util::shell_line("node", &args);
    match util::run("node", &args, Some(folder), 300) {
        Ok(o) => {
            let text = format!("{}{}", o.stdout, o.stderr);
            let n = text.chars().count();
            json!({ "ran": true, "ok": o.ok, "command": command, "output": text.chars().skip(n.saturating_sub(4000)).collect::<String>() })
        }
        Err(e) => json!({ "ran": false, "ok": false, "command": command, "output": e.to_string() }),
    }
}

pub fn export(args: &Value) -> Result<Value> {
    if !store::exists() {
        return Ok(json!({ "available": false, "reason": "Nothing has been imported yet.", "fix": "Import first." }));
    }
    let Some(loc) = rules::locate() else {
        return Ok(json!({ "available": false, "reason": "shared-components/rules was not found, so there is nowhere to export to.", "fix": rules::MERGE_FIX }));
    };
    let conn = store::open(false)?;
    let all = rule_edit::live_rules(&conn)?;
    let ids = util::arg_opt::<Vec<String>>(args, "ids");
    let picked = chosen(&all, ids.as_deref())?;
    if picked.is_empty() {
        return Ok(json!({ "available": false, "reason": "No rule is edited in MacBolt, so there is nothing to export.", "fix": "Save a rule first, or name the rules to export." }));
    }
    let t = target(&loc).map_err(|e| anyhow!("The rules folder is not in a git repository MacBolt can branch: {e}"))?;
    let files = plan_files(&conn, &|f| at_base(&t, f), &picked)?;
    let parent = worktrees_parent(&t.main);
    let (branch, folder) = free_name(&t, &parent)?;
    let rel = t.rel.to_string_lossy().to_string();
    let in_repo = |f: &str| if rel.is_empty() { f.to_string() } else { format!("{rel}/{f}") };
    let listed: Vec<String> = files.keys().map(|f| in_repo(f)).collect();
    let preview = Preview {
        effect: format!(
            "Makes the branch {branch} from {}{} in a new worktree {}, writes {} ({} rules: {}), runs the rules folder's tests there and, only if they pass, commits locally. Nothing is pushed, and {} is not changed.{}",
            &t.base[..t.base.len().min(7)],
            t.base_branch.as_deref().map(|b| format!(" ({b})")).unwrap_or_default(),
            util::tilde(&folder),
            if listed.is_empty() { "no file (the folder already holds these rules as saved)".to_string() } else { listed.join(", ") },
            picked.len(),
            picked.iter().map(|r| r.id.as_str()).collect::<Vec<_>>().join(", "),
            util::tilde(&t.top),
            if t.uncommitted > 0 { format!(" The rules folder has {} uncommitted changes; the export starts from the commit, without them.", t.uncommitted) } else { String::new() }
        ),
        command: format!("git worktree add -b {branch} {} {}", util::tilde(&folder), &t.base[..t.base.len().min(12)]),
        cwd: Some(util::tilde(&t.top)),
        destructive: true,
    };
    if let Some(mut v) = util::guard(args, &preview) {
        v["files"] = json!(listed);
        v["branch"] = json!(branch);
        v["path"] = json!(util::tilde(&folder));
        v["rules"] = json!(picked.iter().map(|r| r.id.clone()).collect::<Vec<_>>());
        return Ok(v);
    }
    if files.is_empty() {
        return Ok(json!({ "done": true, "ok": true, "message": "The rules folder already holds these rules as saved: nothing to export.", "files": [] }));
    }
    let folder_s = folder.to_string_lossy().to_string();
    git(&t.top, &["worktree", "add", "-q", "-b", &branch, &folder_s, &t.base])?;
    let rules_in_wt = folder.join(&t.rel);
    // Nothing is written through a symbolic link: every target and each folder above it inside the worktree is
    // checked before any file is written.
    let targets: Vec<String> = files.keys().map(|f| in_repo(f)).collect();
    if let Err(e) = refuse_links(&folder, &targets) {
        bail!("{e} Nothing was written. The worktree {} on {branch} was made and holds no change.", util::tilde(&folder));
    }
    for (f, text) in &files {
        let p = rules_in_wt.join(f);
        if let Some(dir) = p.parent() {
            std::fs::create_dir_all(dir)?;
        }
        std::fs::write(&p, text)?;
    }
    let tests = run_tests(&rules_in_wt);
    // A commit that fails (a hook, a signing setting) still answers with where the change is.
    let mut commit_error: Option<String> = None;
    let committed = if tests["ok"] == true {
        let mut add: Vec<&str> = vec!["add", "--"];
        add.extend(listed.iter().map(String::as_str));
        let ids: BTreeSet<&str> = picked.iter().map(|r| r.id.as_str()).collect();
        let msg = format!("feat(rules): {} edited in MacBolt\n\nRules: {}.", if ids.len() == 1 { "one rule".to_string() } else { format!("{} rules", ids.len()) }, ids.into_iter().collect::<Vec<_>>().join(", "));
        let done = git(&folder, &add).and_then(|_| git(&folder, &["commit", "-q", "-m", &msg])).and_then(|_| git(&folder, &["rev-parse", "HEAD"]));
        match done {
            Ok(c) => Some(c),
            Err(e) => {
                commit_error = Some(e.to_string());
                None
            }
        }
    } else {
        None
    };
    let message = match (&committed, &commit_error) {
        (Some(c), _) => format!("Committed {} on {branch} in {}. Not pushed.", &c[..c.len().min(7)], util::tilde(&folder)),
        (None, Some(e)) => format!("The tests passed, but the commit failed ({}). The changes are in {} on {branch}.", e.chars().take(300).collect::<String>(), util::tilde(&folder)),
        (None, None) if tests["ran"] == true => format!("The rules folder's tests failed, so nothing was committed. The changes are in {} on {branch}.", util::tilde(&folder)),
        (None, None) => format!("The rules folder's tests could not run, so nothing was committed. The changes are in {} on {branch}.", util::tilde(&folder)),
    };
    Ok(json!({
        "done": true,
        "ok": committed.is_some(),
        "message": message,
        "branch": branch,
        "path": util::tilde(&folder),
        "files": listed,
        "commit": committed,
        "commitError": commit_error,
        "tests": tests,
        "pushed": false,
    }))
}
