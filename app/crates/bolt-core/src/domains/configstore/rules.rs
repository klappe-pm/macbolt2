//! Rules: shared-components/rules, the one source of rule text (decided 2026-12-25; docs/config-store.md). One
//! folder per area with its own `RULES.md`, indexed by `rules.json`. The import keeps every rule in the `rules`
//! table, keyed by rule id, with its `RULES.md` section as a blob (so a changed body is a revision), and keeps
//! the index and the area files as sources of origin `rules`. Parity compares each body with the tree's
//! `rules/<id>.md`. Nothing here knows a real rule, area or project.

use super::import::{read_file, Plan, Source};
use super::parity;
use super::secrets;
use super::store::{self, Row};
use crate::util;
use anyhow::Result;
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Map, Value};
use std::collections::{BTreeMap, BTreeSet};
use std::path::{Component, Path, PathBuf};

/// The unmerged worktree that holds the rules until `sc-rules/work` is merged, under the home folder.
pub const WORKTREE: &str = "projects/shared-components.worktrees/sc-rules";
pub const MERGE_FIX: &str = "Merge sc-rules/work in shared-components, or set Shared components in Settings to a checkout that has rules/rules.json.";
/// The name `rules.json` gives the source tree among a rule's sources.
pub const TREE_REPO: &str = "agent-runtime-config";
/// Classes of the rules comparison.
pub const CLASSES: &[&str] = &["same", "merged", "changed", "store-only", "tree-only", "withheld"];

/// Where shared-components/rules was found, and how.
#[derive(Debug, Clone, PartialEq)]
pub struct Located {
    /// The `rules` folder itself.
    pub root: PathBuf,
    /// `setting` (`sharedComponentsRoot`), `checkout` (`~/projects/shared-components`), `worktree` (the
    /// unmerged fallback) or `env` (`BOLT_RULES_SOURCE`, for tests and scratch runs).
    pub via: &'static str,
}

fn has_index(rules: &Path) -> bool {
    rules.join("rules.json").is_file()
}

/// The first place that has `rules/rules.json`: the setting, the usual checkout, then the worktree.
pub fn locate_in(setting: Option<&str>, home: &Path) -> Option<Located> {
    if let Some(set) = setting.map(str::trim).filter(|s| !s.is_empty()) {
        let p = util::expand(set).join("rules");
        if has_index(&p) {
            return Some(Located { root: p, via: "setting" });
        }
    }
    let usual = home.join("projects/shared-components/rules");
    if has_index(&usual) {
        return Some(Located { root: usual, via: "checkout" });
    }
    let tree = home.join(WORKTREE).join("rules");
    has_index(&tree).then_some(Located { root: tree, via: "worktree" })
}

/// `BOLT_RULES_SOURCE` (the rules folder; empty: none), else `locate_in` with the setting and the home folder.
pub fn locate() -> Option<Located> {
    if let Ok(p) = std::env::var("BOLT_RULES_SOURCE") {
        let p = PathBuf::from(p);
        return (!p.as_os_str().is_empty() && has_index(&p)).then_some(Located { root: p, via: "env" });
    }
    locate_in(util::settings().get("sharedComponentsRoot").and_then(|v| v.as_str()), &util::home())
}

pub fn via_note(l: &Located) -> Option<String> {
    (l.via == "worktree").then(|| format!("Rules are read from the unmerged worktree {}. Merge sc-rules/work in shared-components; this path goes away after that.", util::tilde(&l.root)))
}

/// Where the rules are read from, for `configstore.status`.
pub fn info() -> Value {
    match locate() {
        Some(l) => json!({ "available": true, "via": l.via, "path": util::tilde(&l.root), "viaNote": via_note(&l) }),
        None => json!({ "available": false, "via": null, "path": null, "reason": "shared-components/rules was not found: sc-rules/work is not merged yet.", "fix": MERGE_FIX }),
    }
}

/// A heading's anchor, as `@shared-components/rules` makes it: trimmed, lower case, only `a-z`, digits, spaces
/// and dashes kept, each space a dash.
pub fn slug(heading: &str) -> String {
    heading
        .trim()
        .to_lowercase()
        .chars()
        .filter(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || *c == ' ' || *c == '-')
        .map(|c| if c == ' ' { '-' } else { c })
        .collect()
}

/// The level of a Markdown heading line (`#` to `######` and a space), if it is one.
fn heading(line: &str) -> Option<(usize, &str)> {
    let t = line.trim_end_matches(['\n', '\r']);
    let n = t.chars().take_while(|c| *c == '#').count();
    (n > 0 && n <= 6 && t[n..].starts_with(' ')).then(|| (n, t[n..].trim()))
}

/// One rule's section of a `RULES.md`: from the `## ` heading whose anchor is `anchor` to the next heading of
/// level 1 or 2 (its `###` parts belong to it), outside code fences. Trailing blank lines are dropped.
pub fn section(text: &str, anchor: &str) -> Option<String> {
    let mut out = String::new();
    let mut inside = false;
    let mut fence: Option<&str> = None;
    for line in text.split_inclusive('\n') {
        let t = line.trim_start();
        if let Some(f) = fence {
            if t.starts_with(f) {
                fence = None;
            }
        } else if t.starts_with("```") || t.starts_with("~~~") {
            fence = Some(&t[..3]);
        } else if let Some((level, title)) = heading(line) {
            if level <= 2 {
                if inside {
                    break;
                }
                inside = level == 2 && slug(title) == anchor;
            }
        }
        if inside {
            out.push_str(line);
        }
    }
    if !inside && out.is_empty() {
        return None;
    }
    let trimmed = out.trim_end();
    (!trimmed.is_empty()).then(|| format!("{trimmed}\n"))
}

/// A path inside the rules folder: relative, no `..`, no root.
pub fn rel_ok(p: &str) -> bool {
    !p.is_empty() && p.len() <= 512 && Path::new(p).components().all(|c| matches!(c, Component::Normal(_)))
}

/// A rule id as an index may give it: letters, digits, `-`, `_`, `.`, not starting with a dot.
pub fn id_ok(id: &str) -> bool {
    !id.is_empty() && id.len() <= 128 && !id.starts_with('.') && id.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
}

/// One entry of `rules.json`.
#[derive(Debug, Clone)]
pub struct Rule {
    pub id: String,
    pub title: String,
    pub area: String,
    pub tier: String,
    pub path: String,
    pub anchor: String,
    pub entry: Value,
}

/// The index's entries (a list, or `{rules: [...]}`). An entry without an id, area, path or anchor, with a path
/// out of the folder, or repeating an id, is left out with a note.
pub fn parse_index(index: &Value, notes: &mut Vec<String>) -> Vec<Rule> {
    let list = index.as_array().or_else(|| index.get("rules").and_then(|r| r.as_array()));
    let Some(list) = list else {
        notes.push("rules.json holds no list of rules.".into());
        return Vec::new();
    };
    let mut seen = BTreeSet::new();
    let mut out = Vec::new();
    let mut skipped = 0;
    for e in list {
        let s = |k: &str| e.get(k).and_then(|v| v.as_str()).map(str::trim).unwrap_or("").to_string();
        let (id, area, path, anchor) = (s("id"), s("area"), s("path"), s("anchor"));
        if !id_ok(&id) || area.is_empty() || !rel_ok(&path) || anchor.is_empty() || !seen.insert(id.clone()) {
            skipped += 1;
            continue;
        }
        out.push(Rule { title: s("title"), tier: s("tier"), id, area, path, anchor, entry: e.clone() });
    }
    if skipped > 0 {
        notes.push(format!("rules.json: {skipped} entries left out (no id, area, path or anchor, a path out of the folder, or an id given twice)."));
    }
    out
}

fn push_source(plan: &mut Plan, path: &str, kind: &str, format: &'static str, bytes: Vec<u8>, withheld: bool) -> usize {
    let idx = plan.sources.len();
    let sha256 = store::sha_hex(&bytes);
    let size = bytes.len() as u64;
    plan.sources.push(Source { origin: "rules", path: path.into(), kind: kind.into(), scope: "global".into(), format, sha256, size, exec: false, frame: (!withheld).then_some(bytes), withheld });
    idx
}

/// Reads shared-components/rules into the plan: the index, `retired.json` (a `policies` row), each area file,
/// and one `rules` row per rule with its section kept as a blob. Without the folder the plan says so and the
/// import leaves the store's rules as they are.
pub fn add_to_plan(plan: &mut Plan) {
    let Some(loc) = locate() else {
        plan.notes.push("shared-components/rules was not found, so the store's rules were left as they are. Merge sc-rules/work in shared-components.".into());
        return;
    };
    let index_bytes = match read_file(&loc.root.join("rules.json")) {
        Ok((b, _)) => b,
        Err(why) => {
            plan.notes.push(format!("rules.json could not be read ({why}), so the store's rules were left as they are."));
            return;
        }
    };
    let Some(index) = std::str::from_utf8(&index_bytes).ok().and_then(|t| serde_json::from_str::<Value>(t).ok()) else {
        plan.notes.push("rules.json is not JSON, so the store's rules were left as they are.".into());
        return;
    };
    let rules = parse_index(&index, &mut plan.notes);
    // An index with no usable rule, or an area file that cannot be read, would remove rules the store owns:
    // the import then reads nothing from the folder and leaves the store's rules as they are.
    if rules.is_empty() {
        plan.notes.push("rules.json names no rule the store can keep, so the store's rules were left as they are.".into());
        return;
    }
    let mut area_bytes: BTreeMap<String, Vec<u8>> = BTreeMap::new();
    for r in &rules {
        if area_bytes.contains_key(&r.path) {
            continue;
        }
        match read_file(&loc.root.join(&r.path)) {
            Ok((bytes, _)) => {
                area_bytes.insert(r.path.clone(), bytes);
            }
            Err(why) => {
                plan.notes.push(format!("An area file of shared-components/rules could not be read ({why}), so the store's rules were left as they are."));
                return;
            }
        }
    }
    plan.rules_via = Some(loc.via);
    let withheld = secrets::text_withheld(&index_bytes);
    push_source(plan, "rules.json", "rules-index", "json", index_bytes, withheld);
    if let Ok((bytes, _)) = read_file(&loc.root.join("retired.json")) {
        let doc = std::str::from_utf8(&bytes).ok().and_then(|t| serde_json::from_str::<Value>(t).ok());
        let withheld = secrets::text_withheld(&bytes);
        let idx = push_source(plan, "retired.json", "rules-retired", "json", bytes, withheld);
        let mut row = Row::new("policies", "global", "rules:retired.json").col("kind", "rules-retired").col("format", "json");
        row.value = doc.filter(|_| !withheld);
        row.source = Some(idx);
        row.pointer = Some(String::new());
        plan.rows.push(row);
    }
    // Each area file once: its source index and its text (`None` when withheld or not UTF-8).
    let mut areas: BTreeMap<String, (usize, Option<String>)> = BTreeMap::new();
    let mut no_text = 0;
    for (ord, r) in rules.iter().enumerate() {
        if let Some(bytes) = area_bytes.remove(&r.path) {
            let withheld = secrets::text_withheld(&bytes);
            let text = if withheld { None } else { String::from_utf8(bytes.clone()).ok() };
            areas.insert(r.path.clone(), (push_source(plan, &r.path, "rules-area", "md", bytes, withheld), text));
        }
        let (src, text) = areas[&r.path].clone();
        let area_withheld = plan.sources[src].withheld;
        let body = text.as_deref().and_then(|t| section(t, &r.anchor));
        if text.is_some() && body.is_none() {
            no_text += 1;
        }
        let withheld = area_withheld || body.as_deref().is_some_and(|b| secrets::text_withheld(b.as_bytes()));
        let body_sha = match (&body, withheld) {
            (Some(b), false) => {
                plan.bodies.push(b.clone().into_bytes());
                Some(store::sha_hex(b.as_bytes()))
            }
            _ => None,
        };
        let j = |k: &str| r.entry.get(k).map(|v| v.to_string());
        let mut row = Row::new("rules", "global", &r.id)
            .col("title", r.title.as_str())
            .col("area", r.area.as_str())
            .col("tier", r.tier.as_str())
            .col("projects_json", j("projects"))
            .col("opted_out_json", j("optedOut"))
            .col("globs_json", j("globs"))
            .col("user_level", r.entry.get("userLevel").and_then(|v| v.as_bool()).map(|b| b as i64))
            .col("path", r.path.as_str())
            .col("anchor", r.anchor.as_str())
            .col("body_sha", body_sha)
            .col("size", body.as_ref().filter(|_| !withheld).map(|b| b.len() as i64))
            .col("withheld", withheld as i64);
        row.value = Some(r.entry.clone());
        row.source = Some(src);
        row.pointer = Some(format!("#{}", r.anchor));
        row.ord = ord as i64;
        plan.rows.push(row);
    }
    if no_text > 0 {
        plan.notes.push(format!("{no_text} rules have no section under their anchor in their area file; they are kept without text."));
    }
}

/// The store's text of one rule: the blob its row names, or `None` (withheld, or no section).
pub fn body(conn: &Connection, body_sha: Option<&str>) -> Option<Vec<u8>> {
    body_sha.and_then(|b| store::blob(conn, b).ok().flatten())
}

/// A rule's sources as `rules.json` lists them.
fn sources_of(value: &Value) -> Vec<Value> {
    value.get("sources").and_then(|s| s.as_array()).cloned().unwrap_or_default()
}

/// The tree's file of a rule: the path its `agent-runtime-config` source names, else `rules/<id>.md`, and the
/// hash `rules.json` recorded for it.
fn tree_source(id: &str, value: &Value) -> (String, Option<String>) {
    let src = sources_of(value).into_iter().find(|s| s.get("repo").and_then(|r| r.as_str()) == Some(TREE_REPO));
    let path = src.as_ref().and_then(|s| s.get("path")).and_then(|p| p.as_str()).filter(|p| rel_ok(p)).map(String::from).unwrap_or_else(|| format!("rules/{id}.md"));
    (path, src.and_then(|s| s.get("sha256").and_then(|h| h.as_str()).map(String::from)))
}

/// A regular file of the tree (never through a link out of it).
fn tree_file(root: &Path, rel: &str) -> Option<Vec<u8>> {
    if !rel_ok(rel) {
        return None;
    }
    read_file(&root.join(rel)).ok().map(|b| b.0)
}

/// For the item screen: the rule's text and each of its sources, with whether the tree's file still is the
/// one the merge read (`same`), has changed since (`changed`) or is gone (`missing`); other repositories are
/// not checked (`null`).
pub fn item_extra(conn: &Connection, row: &Value, value: Option<&Value>, tree_root: Option<&Path>) -> Value {
    let text = body(conn, row["body_sha"].as_str()).map(|b| String::from_utf8_lossy(&b).to_string());
    let sources: Vec<Value> = value
        .map(sources_of)
        .unwrap_or_default()
        .into_iter()
        .map(|s| {
            let in_tree = s.get("repo").and_then(|r| r.as_str()) == Some(TREE_REPO);
            let state = match (in_tree, tree_root, s.get("path").and_then(|p| p.as_str())) {
                (true, Some(root), Some(p)) => Some(match tree_file(root, p) {
                    Some(b) if Some(store::sha_hex(&b).as_str()) == s.get("sha256").and_then(|h| h.as_str()) => "same",
                    Some(_) => "changed",
                    None => "missing",
                }),
                _ => None,
            };
            json!({ "repo": s.get("repo"), "path": s.get("path"), "sha256": s.get("sha256"), "tree": state })
        })
        .collect();
    json!({ "body": text, "sources": sources })
}

/// Retired rule ids, from the `retired.json` the import kept.
fn retired(conn: &Connection) -> BTreeSet<String> {
    let doc: Option<String> = conn.query_row("SELECT value_json FROM policies WHERE scope = 'global' AND key = 'rules:retired.json' AND deleted_at IS NULL", [], |r| r.get(0)).optional().ok().flatten().flatten();
    let doc = doc.and_then(|d| serde_json::from_str::<Value>(&d).ok()).unwrap_or(Value::Null);
    let list = doc.get("retired").and_then(|r| r.as_array()).or_else(|| doc.as_array()).cloned().unwrap_or_default();
    list.iter().filter_map(|e| e.get("id").and_then(|i| i.as_str()).or_else(|| e.as_str()).map(String::from)).collect()
}

/// The rules comparison of a parity run: each rule's body against the tree's `rules/<id>.md`.
///
/// `same`: equal bytes. `merged`: they differ, and the tree's file is still the one `rules.json` records as a
/// source (the merge changed the text; expected). `changed`: they differ and the tree's file is not the one
/// recorded (it changed after the merge, or none was recorded). `store-only`: a rule the tree has no file for.
/// `tree-only`: a tree rule file no rule names (a retired one says so and does not make the check unclean).
/// `withheld`: the store keeps no body for it.
pub fn compare(conn: &Connection, tree_root: &Path, tree_files: &[String]) -> Result<Value> {
    let rows: Vec<(String, String, String, Option<String>, Option<String>)> = {
        let mut st = conn.prepare("SELECT key, area, tier, body_sha, value_json FROM rules WHERE deleted_at IS NULL ORDER BY source_id, ord")?;
        let v = st
            .query_map([], |r| Ok((r.get(0)?, r.get::<_, Option<String>>(1)?.unwrap_or_default(), r.get::<_, Option<String>>(2)?.unwrap_or_default(), r.get(3)?, r.get(4)?)))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        v
    };
    let mut totals: BTreeMap<&'static str, usize> = CLASSES.iter().map(|c| (*c, 0)).collect();
    if rows.is_empty() {
        return Ok(json!({ "available": false, "reason": "The store holds no rules: shared-components/rules has not been imported.", "fix": MERGE_FIX, "totals": totals, "items": [], "clean": true }));
    }
    let mut items: Vec<Value> = Vec::new();
    let mut used: BTreeSet<String> = BTreeSet::new();
    for (id, area, tier, body_sha, value) in &rows {
        let value: Value = value.as_deref().and_then(|v| serde_json::from_str(v).ok()).unwrap_or(Value::Null);
        let (tree_path, recorded) = tree_source(id, &value);
        used.insert(tree_path.clone());
        // Every tree file a rule was merged from is accounted for, not only the one it is compared with.
        used.extend(sources_of(&value).iter().filter(|s| s.get("repo").and_then(|r| r.as_str()) == Some(TREE_REPO)).filter_map(|s| s.get("path").and_then(|p| p.as_str()).map(String::from)));
        let tree_bytes = tree_file(tree_root, &tree_path);
        let tree_sha = tree_bytes.as_deref().map(store::sha_hex);
        let store_body = body(conn, body_sha.as_deref());
        let (class, detail): (&'static str, String) = match (&tree_bytes, &store_body) {
            (None, _) => ("store-only", if recorded.is_some() { "The tree's file this rule was merged from is gone.".into() } else { "In shared-components/rules, not in the tree.".into() }),
            (Some(_), None) => ("withheld", "The store keeps no text for this rule (it looks like it holds a credential, or has no section).".into()),
            (Some(t), Some(b)) if t == b => ("same", String::new()),
            (Some(_), Some(_)) if recorded.is_some() && recorded == tree_sha => ("merged", "The text was changed in the merge; the tree's file is still the one the merge read.".into()),
            (Some(_), Some(_)) if recorded.is_some() => ("changed", "The tree's file changed after the merge read it: carry the change into shared-components/rules, or import again.".into()),
            (Some(_), Some(_)) => ("changed", "The text differs, and rules.json records no source in the tree.".into()),
        };
        *totals.get_mut(class).unwrap() += 1;
        let sources: Vec<Value> = sources_of(&value).into_iter().map(|s| json!({ "repo": s.get("repo"), "path": s.get("path"), "sha256": s.get("sha256") })).collect();
        items.push(json!({ "id": id, "area": area, "tier": tier, "class": class, "treePath": tree_path, "treeSha": tree_sha, "detail": detail, "sources": sources }));
    }
    let retired = retired(conn);
    let mut unclean_tree_only = 0;
    for p in tree_files.iter().filter(|p| p.starts_with("rules/") && p.ends_with(".md") && p.matches('/').count() == 1 && !used.contains(*p)) {
        let id = p.trim_start_matches("rules/").trim_end_matches(".md").to_string();
        let is_retired = retired.contains(&id);
        unclean_tree_only += !is_retired as usize;
        *totals.get_mut("tree-only").unwrap() += 1;
        let detail = if is_retired { "Retired in shared-components/rules (retired.json)." } else { "In the tree, not in shared-components/rules." };
        items.push(json!({ "id": id, "area": null, "tier": null, "class": "tree-only", "treePath": p, "treeSha": tree_file(tree_root, p).map(|b| store::sha_hex(&b)), "detail": detail, "sources": [], "retired": is_retired }));
    }
    // The area files and the index as they are now, against the import.
    let moved = match locate() {
        Some(l) => {
            let mut st = conn.prepare("SELECT path, sha256 FROM sources WHERE origin = 'rules' AND deleted_at IS NULL")?;
            let kept = st.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?.collect::<rusqlite::Result<Vec<_>>>()?;
            let files = kept.iter().filter(|(p, sha)| rel_ok(p) && read_file(&l.root.join(p)).ok().map(|b| store::sha_hex(&b.0)).as_deref() != Some(sha.as_str())).count();
            json!({ "available": true, "via": l.via, "files": files, "moved": files > 0 })
        }
        None => json!({ "available": false, "files": 0, "moved": false }),
    };
    let clean = totals["changed"] == 0 && unclean_tree_only == 0;
    Ok(json!({ "available": true, "owner": store::rule_text_owner(conn), "totals": totals, "items": items, "clean": clean, "moved": moved }))
}

/// `configstore.diff` for a rule: the tree's file beside the store's text. The tree's side passes the same
/// credential check as every shown file.
pub fn diff(conn: &Connection, tree_root: &Path, id: &str) -> Result<Map<String, Value>> {
    let row: Option<(Option<String>, Option<String>)> = conn
        .query_row("SELECT body_sha, value_json FROM rules WHERE scope = 'global' AND key = ?1 AND deleted_at IS NULL", params![id], |r| Ok((r.get(0)?, r.get(1)?)))
        .optional()?;
    let value: Value = row.as_ref().and_then(|r| r.1.as_deref()).and_then(|v| serde_json::from_str(v).ok()).unwrap_or(Value::Null);
    let (tree_path, _) = tree_source(id, &value);
    let mut notes: Vec<&str> = Vec::new();
    let tree = tree_file(tree_root, &tree_path).and_then(|b| {
        let shown = parity::shown_text(&tree_path, "md", &b);
        if shown.is_none() {
            notes.push("The tree's file holds what looks like a credential, or is not text, so it is not shown.");
        }
        shown
    });
    let store_text = match &row {
        Some((sha, _)) => body(conn, sha.as_deref()).map(|b| String::from_utf8_lossy(&b).to_string()),
        None => None,
    };
    if row.is_none() {
        notes.push("Not a rule in the store.");
    } else if store_text.is_none() {
        notes.push("The store keeps no text for this rule.");
    }
    let mut out = Map::new();
    out.insert("treePath".into(), json!(tree_path));
    out.insert("tree".into(), json!(tree));
    out.insert("store".into(), json!(store_text));
    out.insert("note".into(), if notes.is_empty() { Value::Null } else { json!(notes.join(" ")) });
    Ok(out)
}

/// The rule ids saved in MacBolt (a live `rules` row whose `extra_json` holds `edit`), which an import keeps
/// until shared-components/rules holds them as saved.
pub fn edited_keys(conn: &Connection) -> Result<BTreeSet<String>> {
    let mut st = conn.prepare("SELECT key FROM rules WHERE deleted_at IS NULL AND extra_json IS NOT NULL AND json_extract(extra_json, '$.edit') IS NOT NULL")?;
    let keys = st.query_map([], |r| r.get::<_, String>(0))?.collect::<rusqlite::Result<BTreeSet<_>>>()?;
    Ok(keys)
}

/// True when the import's row for an edited rule holds what MacBolt saved (same entry, same text): the edit
/// has reached shared-components/rules, and the import may take the row over (which clears the mark).
pub fn import_matches_edit(conn: &Connection, row: &Row) -> Result<bool> {
    let stored: Option<(Option<String>, Option<String>)> = conn
        .query_row("SELECT body_sha, value_json FROM rules WHERE scope = ?1 AND key = ?2 AND deleted_at IS NULL", params![row.scope, row.key], |r| Ok((r.get(0)?, r.get(1)?)))
        .optional()?;
    let Some((body_sha, value)) = stored else { return Ok(true) };
    let value: Option<Value> = value.as_deref().and_then(|v| serde_json::from_str(v).ok());
    let same_body = row.cols.get("body_sha").and_then(|v| v.as_str()) == body_sha.as_deref();
    Ok(same_body && row.value == value)
}

/// The byte range of one rule's section in an area file (as `section` cuts it, before trailing blank lines are
/// dropped): from its `## ` heading to the next heading of level 1 or 2 outside code fences, or the end.
pub fn section_range(text: &str, anchor: &str) -> Option<(usize, usize)> {
    let mut start: Option<usize> = None;
    let mut fence: Option<&str> = None;
    let mut at = 0;
    for line in text.split_inclusive('\n') {
        let t = line.trim_start();
        if let Some(f) = fence {
            if t.starts_with(f) {
                fence = None;
            }
        } else if t.starts_with("```") || t.starts_with("~~~") {
            fence = Some(&t[..3]);
        } else if let Some((level, title)) = heading(line) {
            if level <= 2 {
                if let Some(s) = start {
                    return Some((s, at));
                }
                if level == 2 && slug(title) == anchor {
                    start = Some(at);
                }
            }
        }
        at += line.len();
    }
    start.map(|s| (s, text.len()))
}
