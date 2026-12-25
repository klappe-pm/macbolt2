//! The SQLite file, its folder and their permissions, the schema, blobs, and the one upsert every kind
//! table goes through (which writes the revisions).

use crate::util;
use anyhow::{anyhow, Context, Result};
use once_cell::sync::Lazy;
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};

pub const SCHEMA_VERSION: i64 = 2;
const SCHEMA: &str = include_str!("schema.sql");

/// `data_dir()/config-store`: the store, its renders. Never in a repository.
pub fn dir() -> PathBuf {
    util::data_dir().join("config-store")
}

pub fn db_path() -> PathBuf {
    dir().join("store.sqlite3")
}

pub fn exists() -> bool {
    db_path().is_file()
}

pub fn now() -> String {
    chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, true)
}

pub fn sha_hex(bytes: &[u8]) -> String {
    Sha256::digest(bytes).iter().map(|b| format!("{b:02x}")).collect()
}

/// A folder only the owner can open, made if missing and tightened if it is not.
pub fn private_dir(path: &Path) -> Result<()> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::{DirBuilderExt, PermissionsExt};
        if !path.is_dir() {
            std::fs::DirBuilder::new().recursive(true).mode(0o700).create(path).with_context(|| format!("could not make {}", path.display()))?;
        }
        let mode = std::fs::metadata(path)?.permissions().mode() & 0o777;
        if mode != 0o700 {
            std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o700))?;
        }
    }
    #[cfg(not(unix))]
    std::fs::create_dir_all(path)?;
    Ok(())
}

/// Sets a file to 0600 when it exists and is not already.
fn private_file(path: &Path) -> Result<()> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if let Ok(meta) = std::fs::symlink_metadata(path) {
            if meta.is_file() && meta.permissions().mode() & 0o777 != 0o600 {
                std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600))?;
            }
        }
    }
    Ok(())
}

/// The database and its `-wal` and `-shm` files, which SQLite creates beside it.
pub fn db_files() -> [PathBuf; 3] {
    let db = db_path();
    let side = |s: &str| PathBuf::from(format!("{}{s}", db.display()));
    [db.clone(), side("-wal"), side("-shm")]
}

/// Opens the store. `create` makes the folder (0700) and an empty file (0600, before SQLite first opens
/// it) when there is none; without it a missing store is an error, so reading never creates one.
pub fn open(create: bool) -> Result<Connection> {
    let path = db_path();
    if !path.is_file() {
        if !create {
            return Err(anyhow!("The configuration store has not been made yet."));
        }
        private_dir(&dir())?;
        let mut options = std::fs::OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
        match options.open(&path) {
            Ok(_) => {}
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {}
            Err(e) => return Err(anyhow!("could not make {}: {e}", path.display())),
        }
    } else {
        private_dir(&dir())?;
    }
    let conn = Connection::open(&path).with_context(|| format!("could not open {}", path.display()))?;
    conn.busy_timeout(std::time::Duration::from_secs(5))?;
    conn.pragma_update(None, "journal_mode", "WAL")?;
    conn.pragma_update(None, "foreign_keys", "ON")?;
    // SQLite gives the sidecars the database's mode; this makes sure, as they are made on first use.
    migrate(&conn)?;
    fix_modes()?;
    Ok(conn)
}

/// Sets the database and its sidecars to 0600 (call while a connection is open: the sidecars go when it closes).
pub fn fix_modes() -> Result<()> {
    for f in db_files() {
        private_file(&f)?;
    }
    Ok(())
}

/// One kind table: its name and its own columns (`name TYPE`).
pub struct Kind {
    pub table: String,
    pub columns: Vec<(String, String)>,
}

pub static KINDS: Lazy<Vec<Kind>> = Lazy::new(|| {
    SCHEMA
        .lines()
        .filter_map(|l| l.strip_prefix("-- @kind "))
        .map(|l| {
            let (table, cols) = l.split_once(':').unwrap();
            let columns = cols
                .split(',')
                .map(|c| {
                    let mut p = c.split_whitespace();
                    (p.next().unwrap().to_string(), p.next().unwrap_or("TEXT").to_string())
                })
                .collect();
            Kind { table: table.trim().to_string(), columns }
        })
        .collect()
});

pub fn kind(table: &str) -> Option<&'static Kind> {
    KINDS.iter().find(|k| k.table == table)
}

fn kind_sql(k: &Kind) -> String {
    let own: Vec<String> = k.columns.iter().map(|(n, t)| format!("{n} {t}")).collect();
    format!(
        "CREATE TABLE IF NOT EXISTS {t} (id INTEGER PRIMARY KEY, scope TEXT NOT NULL, key TEXT NOT NULL, \
         source_id INTEGER REFERENCES sources(id), pointer TEXT, sha256 TEXT NOT NULL, ord INTEGER NOT NULL, \
         {own}, value_json TEXT, extra_json TEXT, imported_at TEXT, updated_at TEXT, deleted_at TEXT, UNIQUE (scope, key));",
        t = k.table,
        own = own.join(", ")
    )
}

fn migrate(conn: &Connection) -> Result<()> {
    let version: Option<String> = conn
        .query_row("SELECT value FROM meta WHERE key = 'schema_version'", [], |r| r.get(0))
        .optional()
        .unwrap_or(None);
    if version.as_deref() == Some(&SCHEMA_VERSION.to_string()) {
        return Ok(());
    }
    let mut sql = SCHEMA.to_string();
    for k in KINDS.iter() {
        sql.push('\n');
        sql.push_str(&kind_sql(k));
    }
    conn.execute_batch(&format!("BEGIN;\n{sql}\nCOMMIT;"))?;
    let at = now();
    conn.execute("INSERT OR REPLACE INTO meta (key, value) VALUES ('schema_version', ?1)", params![SCHEMA_VERSION.to_string()])?;
    // Version 1 wrote `tree` as its default (nothing could set the switch then) and tests wrote `store`, which
    // is gone: from version 2 the default is `rules`, shared-components/rules (docs/config-store.md).
    if version.as_deref() == Some("1") {
        conn.execute("UPDATE meta SET value = 'rules' WHERE key = 'rule_text_owner' AND value IN ('tree', 'store')", [])?;
    }
    conn.execute("INSERT OR IGNORE INTO meta (key, value) VALUES ('rule_text_owner', 'rules')", [])?;
    conn.execute("INSERT OR IGNORE INTO meta (key, value) VALUES ('created_at', ?1)", params![at])?;
    Ok(())
}

pub fn meta(conn: &Connection, key: &str) -> Option<String> {
    conn.query_row("SELECT value FROM meta WHERE key = ?1", params![key], |r| r.get(0)).optional().ok().flatten()
}

/// Where rule text comes from: `rules` (the default: shared-components/rules, imported into the `rules` table
/// with full bodies) or `tree` (the old behaviour, kept for parity during the switch: the tree's rule files,
/// of which the store keeps a reference and a hash).
pub fn rule_text_owner(conn: &Connection) -> String {
    meta(conn, "rule_text_owner").filter(|v| v == "tree").unwrap_or_else(|| "rules".into())
}

/// Sets the switch, with a revision of `meta` (actor `macbolt`) in the same transaction.
pub fn set_rule_text_owner(conn: &Connection, owner: &str) -> Result<()> {
    let before = rule_text_owner(conn);
    let tx = conn.unchecked_transaction()?;
    tx.execute("INSERT OR REPLACE INTO meta (key, value) VALUES ('rule_text_owner', ?1)", params![owner])?;
    tx.execute(
        "INSERT INTO revisions (at, import_id, actor, table_name, scope, row_key, op, before_json, after_json, reason) VALUES (?1, NULL, 'macbolt', 'meta', 'global', 'rule_text_owner', 'update', ?2, ?3, 'The rule text switch was set.')",
        params![now(), json!(before).to_string(), json!(owner).to_string()],
    )?;
    tx.commit()?;
    Ok(())
}

pub fn put_blob(conn: &Connection, bytes: &[u8]) -> Result<String> {
    let sha = sha_hex(bytes);
    conn.execute("INSERT OR IGNORE INTO blobs (sha256, size, body) VALUES (?1, ?2, ?3)", params![sha, bytes.len() as i64, bytes])?;
    Ok(sha)
}

pub fn blob(conn: &Connection, sha: &str) -> Result<Option<Vec<u8>>> {
    Ok(conn.query_row("SELECT body FROM blobs WHERE sha256 = ?1", params![sha], |r| r.get(0)).optional()?)
}

/// A row a mapper made, before it is written.
#[derive(Debug, Clone)]
pub struct Row {
    pub table: &'static str,
    pub scope: String,
    pub key: String,
    /// Index into the import's source list.
    pub source: Option<usize>,
    pub pointer: Option<String>,
    pub ord: i64,
    /// The kind table's own columns, by name.
    pub cols: Map<String, Value>,
    pub value: Option<Value>,
    pub extra: Option<Value>,
}

impl Row {
    pub fn new(table: &'static str, scope: &str, key: &str) -> Row {
        Row { table, scope: scope.into(), key: key.into(), source: None, pointer: None, ord: 0, cols: Map::new(), value: None, extra: None }
    }
    pub fn col(mut self, name: &str, v: impl Into<Value>) -> Row {
        self.cols.insert(name.into(), v.into());
        self
    }
    /// The row as one canonical JSON object: what its hash and its revisions hold.
    pub fn canonical(&self, source_path: Option<&str>) -> Value {
        json!({
            "scope": self.scope, "key": self.key, "source": source_path, "pointer": self.pointer, "ord": self.ord,
            "cols": self.cols, "value": self.value, "extra": self.extra,
        })
    }
}

pub fn to_sql(v: &Value) -> rusqlite::types::Value {
    use rusqlite::types::Value as S;
    match v {
        Value::Null => S::Null,
        Value::Bool(b) => S::Integer(*b as i64),
        Value::Number(n) => n.as_i64().map(S::Integer).unwrap_or_else(|| S::Real(n.as_f64().unwrap_or(0.0))),
        Value::String(s) => S::Text(s.clone()),
        other => S::Text(other.to_string()),
    }
}

pub fn from_sql(v: rusqlite::types::ValueRef) -> Value {
    use rusqlite::types::ValueRef as S;
    match v {
        S::Null => Value::Null,
        S::Integer(i) => json!(i),
        S::Real(f) => json!(f),
        S::Text(t) => Value::String(String::from_utf8_lossy(t).to_string()),
        S::Blob(b) => json!({ "bytes": b.len() }),
    }
}

#[derive(Debug, Default, Clone, Copy, serde::Serialize)]
pub struct Tally {
    pub added: usize,
    pub changed: usize,
    pub unchanged: usize,
    pub removed: usize,
}

/// Writes one row: untouched when its hash is the same, else an insert or update with its revision.
pub fn upsert(conn: &Connection, row: &Row, source_id: Option<i64>, source_path: Option<&str>, import_id: i64, at: &str, tally: &mut Tally) -> Result<()> {
    upsert_as(conn, row, source_id, source_path, Some(import_id), "import", None, at, tally)
}

/// `upsert` for a change made in MacBolt rather than by an import: the revision names `actor` and `reason`
/// and has no import.
#[allow(clippy::too_many_arguments)]
pub fn upsert_as(conn: &Connection, row: &Row, source_id: Option<i64>, source_path: Option<&str>, import_id: Option<i64>, actor: &str, reason: Option<&str>, at: &str, tally: &mut Tally) -> Result<()> {
    let k = kind(row.table).ok_or_else(|| anyhow!("no kind table {}", row.table))?;
    let canonical = row.canonical(source_path);
    let sha = sha_hex(canonical.to_string().as_bytes());
    let existing: Option<(i64, String, Option<String>, Option<String>)> = conn
        .query_row(
            &format!("SELECT id, sha256, deleted_at, value_json FROM {} WHERE scope = ?1 AND key = ?2", k.table),
            params![row.scope, row.key],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .optional()?;
    let mut values: Vec<rusqlite::types::Value> = vec![
        row.scope.clone().into(),
        row.key.clone().into(),
        source_id.map(rusqlite::types::Value::Integer).unwrap_or(rusqlite::types::Value::Null),
        to_sql(&row.pointer.clone().map(Value::String).unwrap_or(Value::Null)),
        sha.clone().into(),
        row.ord.into(),
    ];
    for (name, _) in &k.columns {
        values.push(to_sql(row.cols.get(name).unwrap_or(&Value::Null)));
    }
    values.push(to_sql(&row.value.as_ref().map(|v| Value::String(v.to_string())).unwrap_or(Value::Null)));
    values.push(to_sql(&row.extra.as_ref().map(|v| Value::String(v.to_string())).unwrap_or(Value::Null)));
    let own: Vec<&str> = k.columns.iter().map(|(n, _)| n.as_str()).collect();
    let all = ["scope", "key", "source_id", "pointer", "sha256", "ord"].iter().copied().chain(own.iter().copied()).chain(["value_json", "extra_json"]).collect::<Vec<_>>();
    match existing {
        Some((_, old_sha, None, _)) if old_sha == sha => {
            tally.unchanged += 1;
        }
        Some((id, _, deleted, _)) => {
            let before = revision_body(conn, k, id)?;
            let sets: Vec<String> = all.iter().enumerate().map(|(i, c)| format!("{c} = ?{}", i + 1)).collect();
            values.push(at.to_string().into());
            values.push(id.into());
            conn.execute(
                &format!("UPDATE {} SET {}, updated_at = ?{}, deleted_at = NULL WHERE id = ?{}", k.table, sets.join(", "), all.len() + 1, all.len() + 2),
                rusqlite::params_from_iter(values),
            )?;
            let op = if deleted.is_some() { "insert" } else { "update" };
            if deleted.is_some() { tally.added += 1 } else { tally.changed += 1 }
            revision_by(conn, import_id, actor, at, &k.table, &row.scope, &row.key, op, before, Some(canonical.to_string()), reason)?;
        }
        None => {
            let marks: Vec<String> = (1..=all.len() + 2).map(|i| format!("?{i}")).collect();
            values.push(at.to_string().into());
            values.push(at.to_string().into());
            conn.execute(
                &format!("INSERT INTO {} ({}, imported_at, updated_at) VALUES ({})", k.table, all.join(", "), marks.join(", ")),
                rusqlite::params_from_iter(values),
            )?;
            tally.added += 1;
            revision_by(conn, import_id, actor, at, &k.table, &row.scope, &row.key, "insert", None, Some(canonical.to_string()), reason)?;
        }
    }
    Ok(())
}

/// The row as stored, for a revision's `before`.
fn revision_body(conn: &Connection, k: &Kind, id: i64) -> Result<Option<String>> {
    let row = select_row(conn, &k.table, id)?;
    Ok(row.map(|v| v.to_string()))
}

/// One row of a kind table as JSON, by id.
pub fn select_row(conn: &Connection, table: &str, id: i64) -> Result<Option<Value>> {
    let mut stmt = conn.prepare(&format!("SELECT * FROM {table} WHERE id = ?1"))?;
    let names: Vec<String> = stmt.column_names().map(|s| s.to_string()).collect();
    let row = stmt
        .query_row(params![id], |r| {
            let mut m = Map::new();
            for (i, n) in names.iter().enumerate() {
                m.insert(n.clone(), from_sql(r.get_ref(i)?));
            }
            Ok(Value::Object(m))
        })
        .optional()?;
    Ok(row)
}

/// Soft-deletes the rows of a table that this import did not see, each with a `delete` revision.
pub fn remove_unseen(conn: &Connection, table: &str, seen: &std::collections::HashSet<(String, String)>, import_id: i64, at: &str, tally: &mut Tally) -> Result<()> {
    let live: Vec<(i64, String, String)> = {
        let mut stmt = conn.prepare(&format!("SELECT id, scope, key FROM {table} WHERE deleted_at IS NULL"))?;
        let rows = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?.collect::<rusqlite::Result<Vec<_>>>()?;
        rows
    };
    let k = kind(table).ok_or_else(|| anyhow!("no kind table {table}"))?;
    for (id, scope, key) in live {
        if seen.contains(&(scope.clone(), key.clone())) {
            continue;
        }
        let before = revision_body(conn, k, id)?;
        conn.execute(&format!("UPDATE {table} SET deleted_at = ?1, updated_at = ?1 WHERE id = ?2"), params![at, id])?;
        revision(conn, import_id, at, table, &scope, &key, "delete", before, None, Some("no longer in the source"))?;
        tally.removed += 1;
    }
    Ok(())
}

#[allow(clippy::too_many_arguments)]
fn revision(conn: &Connection, import_id: i64, at: &str, table: &str, scope: &str, key: &str, op: &str, before: Option<String>, after: Option<String>, reason: Option<&str>) -> Result<()> {
    revision_by(conn, Some(import_id), "import", at, table, scope, key, op, before, after, reason)
}

#[allow(clippy::too_many_arguments)]
fn revision_by(conn: &Connection, import_id: Option<i64>, actor: &str, at: &str, table: &str, scope: &str, key: &str, op: &str, before: Option<String>, after: Option<String>, reason: Option<&str>) -> Result<()> {
    conn.execute(
        "INSERT INTO revisions (at, import_id, actor, table_name, scope, row_key, op, before_json, after_json, reason) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
        params![at, import_id, actor, table, scope, key, op, before, after, reason],
    )?;
    Ok(())
}

/// Live rows per kind table.
pub fn counts(conn: &Connection) -> Result<Map<String, Value>> {
    let mut out = Map::new();
    for k in KINDS.iter() {
        let n: i64 = conn.query_row(&format!("SELECT count(*) FROM {} WHERE deleted_at IS NULL", k.table), [], |r| r.get(0))?;
        out.insert(k.table.clone(), json!(n));
    }
    Ok(out)
}
