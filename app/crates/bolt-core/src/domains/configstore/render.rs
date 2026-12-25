//! Render: writes the store back as the files the engine reads, into a folder under the store, never into
//! the tree. `frame` writes each file's kept bytes; `rows` rebuilds every structured file from the kind
//! tables alone. The tree's rule text comes through `text_body`, the one reader of text the store keeps by
//! reference; the store's own rule text (shared-components/rules) is read by `rules::body`.

use super::import::{instructions_root, split_pointer};
use super::store;
use anyhow::{anyhow, Result};
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{Map, Value};
use std::collections::BTreeMap;
use std::path::Path;

/// Tables whose rows carry a node of their source file (`value_json` at `pointer`).
const VALUE_TABLES: &[&str] = &[
    "runtimes", "engine_settings", "permission_settings", "permission_entries", "hook_registrations", "components", "runtime_settings", "models", "model_aliases", "policies", "project_files",
];

#[derive(Debug, Clone, PartialEq)]
pub enum State {
    Written,
    Withheld,
    TextMoved,
    Derived,
}

#[derive(Debug, Clone)]
pub struct Entry {
    pub path: String,
    pub kind: String,
    pub scope: String,
    pub format: String,
    pub sha256: String,
    pub exec: bool,
    pub state: State,
    /// `rows` or `frame`: where the bytes came from.
    pub from: &'static str,
    pub bytes: Option<Vec<u8>>,
}

pub struct SourceRow {
    pub id: i64,
    pub origin: String,
    pub path: String,
    pub kind: String,
    pub scope: String,
    pub format: String,
    pub sha256: String,
    pub exec: bool,
    pub frame_sha: Option<String>,
    pub withheld: bool,
}

pub fn sources(conn: &Connection) -> Result<Vec<SourceRow>> {
    let mut st = conn.prepare("SELECT id, origin, path, kind, scope, format, sha256, exec, frame_sha, withheld FROM sources WHERE deleted_at IS NULL ORDER BY origin, path")?;
    let rows = st
        .query_map([], |r| {
            Ok(SourceRow {
                id: r.get(0)?,
                origin: r.get(1)?,
                path: r.get(2)?,
                kind: r.get(3)?,
                scope: r.get(4)?,
                format: r.get(5)?,
                sha256: r.get(6)?,
                exec: r.get::<_, i64>(7)? != 0,
                frame_sha: r.get(8)?,
                withheld: r.get::<_, i64>(9)? != 0,
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

/// What `text_body` found.
pub enum Body {
    Bytes(Vec<u8>),
    Moved,
}

/// The body of one text the store keeps by reference (a tree rule file, brief or instruction file, or a shared
/// instruction document), whichever way the rule text switch is set: read from where it lives and checked
/// against the hash taken at import (a mismatch is `Moved`, never a silent copy).
pub fn text_body(conn: &Connection, source: &SourceRow, tree_root: &Path) -> Result<Body> {
    let row: Option<String> = conn.query_row("SELECT text_sha FROM texts WHERE source_id = ?1 AND deleted_at IS NULL", params![source.id], |r| r.get(0)).optional()?;
    let text_sha = row.ok_or_else(|| anyhow!("no text row for {}", source.path))?;
    let base = if source.origin == "instructions" { instructions_root() } else { Some(tree_root.to_path_buf()) };
    let Some(base) = base else { return Ok(Body::Moved) };
    let path = base.join(&source.path);
    match std::fs::symlink_metadata(&path) {
        Ok(m) if m.is_file() => {}
        _ => return Ok(Body::Moved),
    }
    let bytes = std::fs::read(&path)?;
    Ok(if store::sha_hex(&bytes) == text_sha { Body::Bytes(bytes) } else { Body::Moved })
}

/// The value rows of every source, by source id, in source order.
fn value_rows(conn: &Connection) -> Result<BTreeMap<i64, Vec<(i64, String, Option<Value>)>>> {
    let mut out: BTreeMap<i64, Vec<(i64, String, Option<Value>)>> = BTreeMap::new();
    for t in VALUE_TABLES {
        let mut st = conn.prepare(&format!("SELECT source_id, ord, pointer, value_json FROM {t} WHERE deleted_at IS NULL AND source_id IS NOT NULL"))?;
        let rows = st.query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?, r.get::<_, Option<String>>(2)?, r.get::<_, Option<String>>(3)?)))?;
        for row in rows {
            let (sid, ord, pointer, value) = row?;
            let value = value.and_then(|v| serde_json::from_str(&v).ok());
            out.entry(sid).or_default().push((ord, pointer.unwrap_or_default(), value));
        }
    }
    for v in out.values_mut() {
        v.sort_by_key(|r| r.0);
    }
    Ok(out)
}

fn skeletons(conn: &Connection) -> Result<BTreeMap<i64, Value>> {
    let mut st = conn.prepare("SELECT source_id, value_json FROM documents WHERE deleted_at IS NULL AND source_id IS NOT NULL")?;
    let rows = st.query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, Option<String>>(1)?)))?;
    let mut out = BTreeMap::new();
    for row in rows {
        let (sid, v) = row?;
        if let Some(v) = v.and_then(|v| serde_json::from_str(&v).ok()) {
            out.insert(sid, v);
        }
    }
    Ok(out)
}

/// Blob of a file kept as part of a bundle or a hook, by source id.
fn file_blobs(conn: &Connection) -> Result<BTreeMap<i64, Option<String>>> {
    let mut out = BTreeMap::new();
    let mut st = conn.prepare("SELECT source_id, blob_sha FROM bundle_files WHERE deleted_at IS NULL AND source_id IS NOT NULL")?;
    for r in st.query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, Option<String>>(1)?)))? {
        let (sid, b) = r?;
        out.insert(sid, b);
    }
    Ok(out)
}

fn hook_blobs(conn: &Connection) -> Result<BTreeMap<String, Option<String>>> {
    let mut out = BTreeMap::new();
    let mut st = conn.prepare("SELECT script_path, script_blob, test_path, test_blob FROM hooks WHERE deleted_at IS NULL")?;
    for r in st.query_map([], |r| Ok((r.get::<_, Option<String>>(0)?, r.get::<_, Option<String>>(1)?, r.get::<_, Option<String>>(2)?, r.get::<_, Option<String>>(3)?)))? {
        let (sp, sb, tp, tb) = r?;
        if let Some(p) = sp {
            out.insert(p, sb);
        }
        if let Some(p) = tp {
            out.insert(p, tb);
        }
    }
    Ok(out)
}

/// Puts each row's node back into the skeleton: pushed onto an array, set on an object.
pub fn assemble(skeleton: Option<Value>, rows: &[(i64, String, Option<Value>)]) -> Value {
    if let Some((_, _, Some(v))) = rows.iter().find(|r| r.1.is_empty()) {
        return v.clone();
    }
    let mut doc = skeleton.unwrap_or(Value::Object(Map::new()));
    for (_, pointer, value) in rows {
        let Some(value) = value else { continue };
        let tokens = split_pointer(pointer);
        let Some((last, parent)) = tokens.split_last() else { continue };
        let Some(cur) = ensure_path(&mut doc, parent) else { continue };
        match cur {
            Value::Array(a) => a.push(value.clone()),
            Value::Object(m) => {
                m.insert(last.clone(), value.clone());
            }
            _ => {}
        }
    }
    doc
}

/// The node at `tokens`, making missing object members on the way.
fn ensure_path<'a>(doc: &'a mut Value, tokens: &[String]) -> Option<&'a mut Value> {
    let mut cur = doc;
    for t in tokens {
        if let Value::Object(m) = cur {
            if !m.contains_key(t) {
                m.insert(t.clone(), Value::Object(Map::new()));
            }
        }
        cur = match cur {
            Value::Object(m) => m.get_mut(t)?,
            Value::Array(a) => a.get_mut(t.parse::<usize>().ok()?)?,
            _ => return None,
        };
    }
    Some(cur)
}

pub fn serialize(format: &str, v: &Value) -> Option<Vec<u8>> {
    match format {
        "json" => serde_json::to_string_pretty(v).ok().map(|s| format!("{s}\n").into_bytes()),
        "toml" => {
            let t: toml::Value = serde_json::from_value(v.clone()).ok()?;
            toml::to_string(&t).ok().map(String::into_bytes)
        }
        _ => None,
    }
}

/// Renders every live tree source into `out` (made 0700, files 0600) and returns what each one became.
pub fn render(conn: &Connection, mode: &str, out: &Path, tree_root: &Path) -> Result<Vec<Entry>> {
    store::private_dir(out)?;
    let (values, skels, files, hooks) = if mode == "rows" {
        (value_rows(conn)?, skeletons(conn)?, file_blobs(conn)?, hook_blobs(conn)?)
    } else {
        Default::default()
    };
    let mut entries = Vec::new();
    for s in sources(conn)?.into_iter().filter(|s| s.origin == "tree") {
        let mut e = Entry {
            path: s.path.clone(),
            kind: s.kind.clone(),
            scope: s.scope.clone(),
            format: s.format.clone(),
            sha256: s.sha256.clone(),
            exec: s.exec,
            state: State::Written,
            from: "frame",
            bytes: None,
        };
        let is_text = conn.query_row("SELECT count(*) FROM texts WHERE source_id = ?1 AND deleted_at IS NULL AND kind != 'derived'", params![s.id], |r| r.get::<_, i64>(0))? > 0;
        if s.kind == "derived" {
            e.state = State::Derived;
        } else if is_text {
            match text_body(conn, &s, tree_root)? {
                Body::Bytes(b) => e.bytes = Some(b),
                Body::Moved => e.state = State::TextMoved,
            }
            e.from = "text";
        } else if s.withheld {
            e.state = State::Withheld;
        } else if mode == "rows" {
            if let Some(rows) = values.get(&s.id).filter(|r| r.iter().any(|x| x.2.is_some())) {
                let doc = assemble(skels.get(&s.id).cloned(), rows);
                if let Some(b) = serialize(&s.format, &doc) {
                    e.bytes = Some(b);
                    e.from = "rows";
                }
            } else if let Some(b) = files.get(&s.id).cloned().or_else(|| hooks.get(&s.path).cloned()) {
                e.bytes = b.and_then(|b| store::blob(conn, &b).ok().flatten());
                e.from = "rows";
            }
        }
        if e.state == State::Written && e.bytes.is_none() {
            e.bytes = s.frame_sha.as_deref().and_then(|b| store::blob(conn, b).ok().flatten());
            if e.bytes.is_none() {
                e.state = State::Withheld;
            }
        }
        if let Some(b) = &e.bytes {
            write_file(&out.join(&s.path), b)?;
        }
        entries.push(e);
    }
    Ok(entries)
}

pub(super) fn write_file(path: &Path, bytes: &[u8]) -> Result<()> {
    if let Some(parent) = path.parent() {
        store::private_dir(parent)?;
    }
    let _ = std::fs::remove_file(path);
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    let mut f = options.open(path)?;
    std::io::Write::write_all(&mut f, bytes)?;
    Ok(())
}
