//! Parity, level 1: renders the store both ways into `config-store/render/<id>/` and compares each file
//! with the tree as it is now. Every difference has a scope, a runtime when one is known, a kind, a path,
//! a pointer when one is known, and a class. The engine (level 2) is not run here.

use super::import::{self, classify, parse, snapshot_json, Class};
use super::render::{self, Entry, State};
use super::rules;
use super::secrets;
use super::store;
use crate::domains::config::files::Ctx;
use crate::domains::config::matrix::{self, MATRIX_FILE};
use anyhow::{anyhow, Result};
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;

pub const CLASSES: &[&str] = &["same", "format", "changed", "missing", "extra", "withheld", "text-moved"];
const KEEP_RENDERS: usize = 3;
/// The last answer of a run, written beside its `frame` and `rows` folders.
pub const REPORT_FILE: &str = "report.json";

#[derive(Debug, Clone)]
pub struct Difference {
    pub mode: &'static str,
    pub scope: String,
    pub runtime: Option<String>,
    pub kind: String,
    pub path: String,
    pub pointer: Option<String>,
    pub class: &'static str,
    pub detail: String,
}

/// The first place two values differ, as a JSON pointer.
pub fn first_difference(a: &Value, b: &Value, at: &str) -> Option<String> {
    match (a, b) {
        (Value::Object(x), Value::Object(y)) => {
            for (k, v) in x {
                let p = format!("{at}/{}", secrets::pointer_token(k));
                match y.get(k) {
                    Some(w) => {
                        if let Some(d) = first_difference(v, w, &p) {
                            return Some(d);
                        }
                    }
                    None => return Some(p),
                }
            }
            y.keys().find(|k| !x.contains_key(*k)).map(|k| format!("{at}/{}", secrets::pointer_token(k)))
        }
        (Value::Array(x), Value::Array(y)) => {
            for i in 0..x.len().max(y.len()) {
                match (x.get(i), y.get(i)) {
                    (Some(v), Some(w)) => {
                        if let Some(d) = first_difference(v, w, &format!("{at}/{i}")) {
                            return Some(d);
                        }
                    }
                    _ => return Some(format!("{at}/{i}")),
                }
            }
            None
        }
        _ => (a != b).then(|| if at.is_empty() { "/".into() } else { at.to_string() }),
    }
}

/// The runtime a pointer belongs to, when the pointer says.
fn runtime_of(pointer: Option<&str>) -> Option<String> {
    let p = pointer?;
    for prefix in ["/runtimes/", "/runtime_settings/"] {
        if let Some(rest) = p.strip_prefix(prefix) {
            return rest.split('/').next().map(|s| s.replace("~1", "/").replace("~0", "~"));
        }
    }
    None
}

/// The tree file as the store would keep it: parsed, with credentials replaced, and its redacted bytes.
fn redacted_tree(path: &str, format: &str, bytes: &[u8]) -> (Option<Value>, Option<Vec<u8>>, bool) {
    match parse(format, bytes) {
        Some(mut doc) => {
            let found = secrets::scan_value("tree", path, &mut doc);
            let flagged = found.iter().any(|f| f.flagged);
            let red = secrets::redact_text(&String::from_utf8_lossy(bytes), &found).map(String::into_bytes);
            (Some(doc), red, flagged)
        }
        None => (None, None, false),
    }
}

/// A file's text as a screen may show it: credentials replaced by their references, or `None` when the
/// file is kept as a hash only, is not UTF-8, or a literal cannot be replaced where it is written.
pub(super) fn shown_text(path: &str, format: &str, bytes: &[u8]) -> Option<String> {
    if secrets::text_withheld(bytes) {
        return None;
    }
    let shown = match parse(format, bytes) {
        Some(_) => redacted_tree(path, format, bytes).1?,
        None => bytes.to_vec(),
    };
    String::from_utf8(shown).ok()
}

fn is_exec(path: &Path) -> bool {
    #[cfg(unix)]
    {
        std::fs::symlink_metadata(path).map(|m| std::os::unix::fs::PermissionsExt::mode(&m.permissions()) & 0o111 != 0).unwrap_or(false)
    }
    #[cfg(not(unix))]
    {
        let _ = path;
        false
    }
}

/// Compares one rendered file with the tree's file.
fn compare(entry: &Entry, tree_root: &Path) -> (&'static str, Option<String>, String) {
    let tree_path = tree_root.join(&entry.path);
    let tree_bytes = match std::fs::symlink_metadata(&tree_path) {
        Ok(m) if m.is_file() => std::fs::read(&tree_path).ok(),
        _ => None,
    };
    let Some(tree_bytes) = tree_bytes else { return ("extra", None, "In the store, not in the tree.".into()) };
    match entry.state {
        State::Derived => {
            // Not rendered, so the only honest check is that the tree's file is still the one imported.
            return if store::sha_hex(&tree_bytes) == entry.sha256 {
                ("same", None, "Derived: built by the engine, not rendered; the tree's file is the one imported.".into())
            } else {
                ("changed", None, "Derived: built by the engine, not rendered; the tree's file changed since the import.".into())
            };
        }
        State::TextMoved => return ("text-moved", None, "The text changed where it lives since the import.".into()),
        State::Withheld => {
            return if store::sha_hex(&tree_bytes) == entry.sha256 {
                ("withheld", None, "Kept as a hash only; the tree's file is the one imported.".into())
            } else {
                ("changed", None, "Withheld, and the tree's file changed since the import.".into())
            };
        }
        State::Written => {}
    }
    let rendered = entry.bytes.clone().unwrap_or_default();
    let exec_differs = entry.exec != is_exec(&tree_path);
    if rendered == tree_bytes {
        return if exec_differs { ("changed", None, "The executable bit differs.".into()) } else { ("same", None, String::new()) };
    }
    let (tree_doc, tree_red, flagged) = redacted_tree(&entry.path, &entry.format, &tree_bytes);
    if tree_red.as_deref() == Some(rendered.as_slice()) {
        return ("withheld", None, "Same apart from credentials kept as references.".into());
    }
    if let (Some(td), Some(rd)) = (tree_doc, parse(&entry.format, &rendered)) {
        if td == rd {
            return if flagged { ("withheld", None, "Same apart from credentials kept as references.".into()) } else { ("format", None, "Same content, different bytes.".into()) };
        }
        let pointer = first_difference(&td, &rd, "");
        return ("changed", pointer, "The content differs.".into());
    }
    ("changed", None, "The bytes differ.".into())
}

/// The matrix rebuilt from `options` and `deliveries` alone, in the shape `snapshot_json` gives.
pub fn matrix_from_tables(conn: &Connection) -> Result<Value> {
    let mut deliveries: BTreeMap<String, Vec<(i64, String, bool)>> = BTreeMap::new();
    {
        let mut st = conn.prepare("SELECT option_key, scope_ref, enabled, ord FROM deliveries WHERE deleted_at IS NULL")?;
        for r in st.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, i64>(2)?, r.get::<_, i64>(3)?)))? {
            let (k, c, on, ord) = r?;
            deliveries.entry(k).or_default().push((ord, c, on != 0));
        }
    }
    for v in deliveries.values_mut() {
        v.sort_by_key(|x| x.0);
    }
    let mut sections: Vec<Value> = Vec::new();
    let mut projects: Vec<Value> = Vec::new();
    let mut st = conn.prepare("SELECT key, section, kind, name, tier, source_path, value_json FROM options WHERE deleted_at IS NULL ORDER BY ord")?;
    let rows = st.query_map([], |r| {
        Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?, r.get::<_, String>(3)?, r.get::<_, Option<String>>(4)?, r.get::<_, Option<String>>(5)?, r.get::<_, Option<String>>(6)?))
    })?;
    for r in rows {
        let (key, section, kind, name, tier, source, value) = r?;
        let value: Value = value.and_then(|v| serde_json::from_str(&v).ok()).unwrap_or(Value::Null);
        match kind.as_str() {
            "@section" => sections.push(json!({ "id": section, "columns": value.get("columns").cloned().unwrap_or(json!([])), "rows": [] })),
            "@project" => projects.push(json!({ "project": name, "status": value["status"], "origin": value["origin"] })),
            _ => {
                let values: Vec<Value> = deliveries.get(&key).into_iter().flatten().map(|(_, c, on)| json!([c, on])).collect();
                if let Some(sec) = sections.iter_mut().find(|s| s["id"] == json!(section)) {
                    sec["rows"].as_array_mut().unwrap().push(json!({ "option": value["option"], "source": source, "tier": tier.unwrap_or_default(), "values": values }));
                }
            }
        }
    }
    Ok(json!({ "sections": sections, "projects": projects }))
}

fn new_id() -> String {
    static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    format!("{}-{}", chrono::Utc::now().format("%Y%m%d-%H%M%S"), NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed))
}

/// Removes all but the newest renders.
fn prune(base: &Path) {
    let Ok(read) = std::fs::read_dir(base) else { return };
    let mut dirs: Vec<_> = read.filter_map(|e| e.ok()).filter(|e| e.file_type().map(|t| t.is_dir()).unwrap_or(false)).map(|e| e.path()).collect();
    dirs.sort();
    while dirs.len() > KEEP_RENDERS {
        let d = dirs.remove(0);
        let _ = std::fs::remove_dir_all(d);
    }
}

/// Runs level 1 and records the result.
pub fn run(conn: &Connection, ctx: &Ctx) -> Result<Value> {
    let last: Option<(i64, Option<String>, Option<String>)> = conn
        .query_row("SELECT id, source_head, dirty_paths FROM imports WHERE status = 'ok' ORDER BY id DESC LIMIT 1", [], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
        .optional()?;
    let (import_id, head, dirty) = last.ok_or_else(|| anyhow!("Nothing has been imported yet. Run configstore.import first."))?;
    let id = new_id();
    let base = store::dir().join("render");
    store::private_dir(&base)?;
    let out = base.join(&id);
    let tree = import::read_tree(&ctx.root)?;
    let head_changed = tree.head != head;
    let dirty_changed = serde_json::to_string(&tree.dirty)? != dirty.unwrap_or_else(|| "[]".into());
    let current: BTreeMap<String, (String, String)> = tree
        .files
        .iter()
        .filter_map(|p| match classify(p) {
            Class::Map { kind, scope, .. } => Some((p.clone(), (kind.to_string(), scope))),
            Class::Unmapped { .. } => None,
        })
        .collect();
    let mut differences: Vec<Difference> = Vec::new();
    let mut counts: BTreeMap<(&'static str, String, String, String), BTreeMap<&'static str, usize>> = BTreeMap::new();
    let mut add = |d: Difference, differences: &mut Vec<Difference>| {
        let runtime = d.runtime.clone().unwrap_or_else(|| "all".into());
        *counts.entry((d.mode, d.scope.clone(), runtime, d.kind.clone())).or_default().entry(d.class).or_insert(0) += 1;
        if d.class != "same" {
            differences.push(d);
        }
    };
    let mut files_moved = 0usize;
    let mut rendered_counts: BTreeMap<&'static str, usize> = BTreeMap::new();
    for mode in ["frame", "rows"] {
        let entries = render::render(conn, mode, &out.join(mode), &ctx.root)?;
        let mut seen: BTreeSet<String> = BTreeSet::new();
        for e in &entries {
            seen.insert(e.path.clone());
            if e.from == "rows" {
                *rendered_counts.entry("fromRows").or_insert(0) += (mode == "rows") as usize;
            } else if e.from == "frame" && mode == "rows" && e.state == State::Written {
                *rendered_counts.entry("frameOnly").or_insert(0) += 1;
            }
            let (mut class, mut pointer, mut detail) = compare(e, &ctx.root);
            if mode == "frame" && class != "same" && class != "withheld" && current.contains_key(&e.path) {
                if let Ok(b) = std::fs::read(ctx.root.join(&e.path)) {
                    files_moved += (store::sha_hex(&b) != e.sha256) as usize;
                }
            }
            if mode == "rows" && e.path == MATRIX_FILE && class != "extra" {
                let tree_snap = std::fs::read_to_string(ctx.root.join(MATRIX_FILE)).ok().and_then(|t| matrix::snapshot(&t).ok()).map(|s| snapshot_json(&s));
                let from_tables = matrix_from_tables(conn)?;
                (class, pointer, detail) = match tree_snap {
                    Some(t) if t == from_tables => ("same", None, String::new()),
                    Some(t) => ("changed", first_difference(&t, &from_tables, ""), "The delivery matrix rebuilt from the tables differs.".into()),
                    None => ("changed", None, "The tree's delivery matrix could not be read.".into()),
                };
            }
            let runtime = runtime_of(pointer.as_deref());
            add(Difference { mode, scope: e.scope.clone(), runtime, kind: e.kind.clone(), path: e.path.clone(), pointer, class, detail }, &mut differences);
        }
        for (path, (kind, scope)) in &current {
            if !seen.contains(path) {
                add(Difference { mode, scope: scope.clone(), runtime: None, kind: kind.clone(), path: path.clone(), pointer: None, class: "missing", detail: "In the tree, not in the store.".into() }, &mut differences);
            }
        }
    }
    // Shared instruction documents: a hash check only; they are not part of the tree's files.
    for s in render::sources(conn)?.into_iter().filter(|s| s.origin == "instructions") {
        let (class, detail) = match render::text_body(conn, &s, &ctx.root)? {
            render::Body::Bytes(_) => ("same", String::new()),
            render::Body::Moved => ("text-moved", "The instruction document changed where it lives since the import.".to_string()),
        };
        add(Difference { mode: "frame", scope: "global".into(), runtime: None, kind: "instructions".into(), path: format!("instructions:{}", s.path), pointer: None, class, detail }, &mut differences);
    }
    let summary: Vec<Value> = counts
        .iter()
        .map(|((mode, scope, runtime, kind), c)| {
            let mut o = json!({ "mode": mode, "scope": scope, "runtime": runtime, "kind": kind });
            for cl in CLASSES {
                o[*cl] = json!(c.get(cl).copied().unwrap_or(0));
            }
            o
        })
        .collect();
    let mut totals = json!({});
    for mode in ["frame", "rows"] {
        let mut t = json!({});
        for cl in CLASSES {
            t[*cl] = json!(counts.iter().filter(|(k, _)| k.0 == mode).map(|(_, c)| c.get(cl).copied().unwrap_or(0)).sum::<usize>());
        }
        totals[mode] = t;
    }
    let clean = ["frame", "rows"].iter().all(|m| ["changed", "missing", "extra", "text-moved"].iter().all(|c| totals[*m][*c] == json!(0)));
    let tree_moved = json!({ "moved": head_changed || dirty_changed || files_moved > 0, "headChanged": head_changed, "dirtyChanged": dirty_changed, "files": files_moved });
    // Rules: the store's text from shared-components/rules against the tree's rule files. Kept apart from the
    // file totals: `merged` is expected, and `clean` above stays about the files.
    let rules_report = rules::compare(conn, &ctx.root, &tree.files)?;
    conn.execute(
        "INSERT INTO parity_runs (id, at, import_id, level, out, totals_json, clean) VALUES (?1, ?2, ?3, 1, ?4, ?5, ?6)",
        params![
            id,
            store::now(),
            import_id,
            out.to_string_lossy(),
            json!({ "totals": totals, "treeMoved": tree_moved, "rendered": rendered_counts, "rules": { "totals": rules_report["totals"], "clean": rules_report["clean"] } }).to_string(),
            clean as i64
        ],
    )?;
    prune(&base);
    let report = json!({
        "available": true,
        "id": id,
        "level": 1,
        "importId": import_id,
        "out": out.to_string_lossy(),
        "clean": clean,
        "treeMoved": tree_moved,
        "rendered": rendered_counts,
        "totals": totals,
        "summary": summary,
        "differences": differences.iter().map(|d| json!({
            "mode": d.mode, "scope": d.scope, "runtime": d.runtime, "kind": d.kind, "path": d.path, "pointer": d.pointer, "class": d.class, "detail": d.detail,
        })).collect::<Vec<_>>(),
        "rules": rules_report,
        "note": "Level 1 only: files. The engine comparison (level 2) is not run here.",
    });
    // The answer is kept beside the render (0600, pruned with it), so `configstore.parityLast` can show it again.
    render::write_file(&out.join(REPORT_FILE), report.to_string().as_bytes())?;
    Ok(report)
}
