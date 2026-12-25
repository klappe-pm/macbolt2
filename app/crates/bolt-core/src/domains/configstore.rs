//! configstore: MacBolt's own store of the agent runtime configuration (`docs/config-store.md`). The tree
//! (agent-runtime-config) is imported into a SQLite file in `data_dir()/config-store/`, rendered back into
//! files under that folder, and compared with the tree. Delivery does not use the store yet: the
//! configuration screens keep editing the tree and `config.syncRun` keeps running the engine on it.
//!
//! Modules: `store` (the file, its permissions, the schema in `schema.sql`, the upsert and revisions),
//! `import` (the tree's files, the allowlist, the mappers), `secrets` (references, flagged literals,
//! withheld files), `render` (`frame` and `rows`, and `text_body`, the one reader of the texts kept by
//! reference), `rules` (shared-components/rules: where it is, its import with full bodies, the rules
//! comparison and `rules::body`, the one reader of the store's own rule text) and `parity` (level 1, files,
//! and the rules comparison).
//!
//! # Commands and their JSON
//!
//! `configstore.status {}` → `{available, exists, path, schemaVersion, ruleTextOwner, tree: {path, branch,
//! head}, rules: {available, via, path, viaNote, reason?, fix?, inStore, areas}, lastImport: {id, at,
//! sourceHead, dirty} | null, counts: {table: n}, flaggedCredentials, withheld, unmapped: [{location, count,
//! reason}], treeMoved, parity: {id, at, importId, clean, totals} | null}`. Reads only; never makes the store.
//! `ruleTextOwner` is `rules` (shared-components/rules, the default) or `tree` (the tree's rule files, the old
//! behaviour, kept for parity during the switch). `rules.via` is `setting`, `checkout`, `worktree` or `env`.
//!
//! `configstore.import {confirm?}` → without `confirm`, `{preview, plan: {byKind, unmapped, credentials,
//! scopes, sources, notes}}`; confirmed, `{done, importId, sourceHead, dirty, added, changed, unchanged,
//! removed, byKind: {table: {added, changed, unchanged, removed}}, unmapped, credentials: {total, references,
//! flagged}, withheld, scopes, notes}`. Reads the tree only; writes only the store.
//!
//! `configstore.items {kind, q?, limit?}` → `{kind, total, items: [row]}`; a row is its columns plus
//! `source: {origin, path}`. `kind` is a kind table name (`configstore.status` lists them under `counts`).
//! A `rules` row is `{key (the rule id), title, area, tier, projects_json, opted_out_json, globs_json,
//! user_level, path, anchor, body_sha, size, withheld}`, from `rules.json` and the area's `RULES.md`.
//!
//! `configstore.item {kind, id}` → `{kind, item, value, extra, source: {origin, path, sha256, withheld},
//! revisions: [{id, at, actor, importId, op, reason}]}`; for `rules` also `rule: {body, sources: [{repo, path,
//! sha256, tree: "same" | "changed" | "missing" | null}]}` (the `RULES.md` section and the files it came from).
//!
//! `configstore.ruleTextOwner {owner: "rules" | "tree", confirm?}` → guarded, destructive; sets the switch
//! with a revision (actor `macbolt`). `rules` needs rules in the store; `tree` needs the tree's rule files.
//!
//! `configstore.parity {confirm?}` → without `confirm`, `{preview}`; confirmed, `{id, level: 1, importId,
//! out, clean, treeMoved, rendered, totals: {frame, rows}, summary: [{mode, scope, runtime, kind, same,
//! format, changed, missing, extra, withheld, text-moved}], differences: [{mode, scope, runtime, kind, path,
//! pointer, class, detail}], rules: {available, owner, clean, totals: {same, merged, changed, store-only,
//! tree-only, withheld}, items: [{id, area, tier, class, treePath, treeSha, detail, sources: [{repo, path,
//! sha256}], retired?}], moved: {available, via?, files, moved}}}`. Writes only `config-store/render/<id>/`.
//!
//! `configstore.revisions {kind?, id?, importId?, limit?}` → `{items: [{id, at, actor, importId, table,
//! scope, key, op, reason}]}`.
//!
//! `configstore.parityLast {}` → the newest parity answer again (kept as `render/<id>/report.json`), with
//! `at`; `{run: null, differences: [], summary: []}` when none has run or its render was pruned. Reads only.
//!
//! `configstore.diff {run, mode, path}` → `{run, mode, path, language, tree, store, note}`: the tree's file
//! and the run's render of it as text, for a diff. A side is `null` when it is not there, is kept as a hash
//! only, or is too large; credentials show as their references. A path the store neither keeps nor would map
//! is refused, and a side reached through a link out of its folder is `null`. Reads only. With `mode: "rules"`,
//! `path` is a rule id and the sides are the tree's rule file and the store's text (`treePath` names the file).
//!
//! `import`, `parity` and `diff` answer `{available: false, reason, fix}` when the tree is not on this Mac.
//!
//! Editing rules (`rule_edit`, `related`, `export`; docs/config-store.md, "Editing rules"). A global or common
//! rule applies unless a project rule reaching the same project names it in `overrides` with `override: true`.
//!
//! `configstore.rules.save {rule: {id, title, area, tier, projects?, body, overrides?: [{rule, override,
//! reason}]}, answers?, checkId?, checkSkipped?, reason?, create?, confirm?}` → guarded (destructive when it edits a rule or an override is on); the preview
//! adds `stopsApplying: [{rule, title, tier, projects}]` and `section`; confirmed, `{done, id, rowId,
//! stopsApplying}`. Refuses an override on a rule that is not a project rule, a target that is not a global or
//! common rule of the store, and `override: true` with no rule selected. Writes a revision (actor `macbolt`) and
//! marks the rule edited, so an import keeps it until shared-components/rules holds it as saved. A save that
//! changes what the related check reads needs the `checkId` of a check of that draft, every conflict and
//! needs-override answered override or keep, and, when the CLI could not be asked, `checkSkipped` with a
//! `reason` (recorded in the revision); see `rule_edit::enforce_check`.
//!
//! `configstore.rules.related {rule, confirm?}` → guarded (it sends rule text to the local Claude Code CLI);
//! the preview already holds `precheck`; confirmed, `{precheck, llm: {state: ok | missing | signed-out |
//! timeout | invalid | failed, message, items, dropped, ms}, excluded, sent, checkId}`; refuses a rule whose text
//! looks like it holds a credential before anything is sent; each item `{id, title, area,
//! tier, rowId, relation: overlap | conflict | needs-override | duplicate | depends, reason, confidence, from:
//! llm | precheck}`.
//!
//! `configstore.rules.export {ids?, confirm?}` → guarded, destructive; preview `{files, branch, path, rules}`;
//! confirmed, `{done, ok, branch, path, files, commit, tests: {ran, ok, command, output}, pushed: false}`.
//!
//! `configstore.rules.effective {project?}` → `{projects}`; with a project, `{project, known, effective:
//! [{id, title, area, tier, rowId, via}], overridden: [{..., by: [{id, title, rowId, reason, setAt}]}], notes}`.

mod export;
mod import;
mod parity;
mod related;
mod render;
mod rule_edit;
mod rules;
mod secrets;
mod store;

#[cfg(test)]
mod tests;

use crate::domains::config::files::{self, Ctx};
use crate::util::{self, Preview};
use anyhow::{anyhow, bail, Result};
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Map, Value};

pub fn dispatch(cmd: &str, args: &Value) -> Option<Result<Value>> {
    if !cmd.starts_with("configstore.") {
        return None;
    }
    Some(match cmd {
        "configstore.status" => status(),
        "configstore.import" => import_cmd(args),
        "configstore.items" => items(args),
        "configstore.item" => item(args),
        "configstore.parity" => parity_cmd(args),
        "configstore.revisions" => revisions(args),
        "configstore.parityLast" => parity_last(),
        "configstore.diff" => diff(args),
        "configstore.ruleTextOwner" => rule_text_owner_cmd(args),
        "configstore.rules.save" => rule_edit::save(args),
        "configstore.rules.related" => related::related(args),
        "configstore.rules.export" => export::export(args),
        "configstore.rules.effective" => rule_edit::effective(args),
        _ => return None,
    })
}

fn not_made() -> Value {
    json!({ "available": true, "exists": false, "path": store::db_path().to_string_lossy(), "reason": "Nothing has been imported yet.", "fix": "Run Import to make the store from the source tree." })
}

fn tree_info() -> (Value, Option<(std::path::PathBuf, import::Tree)>) {
    match Ctx::find() {
        Some(ctx) => {
            let tree = import::read_tree(&ctx.root).ok();
            let v = json!({
                "path": ctx.root.to_string_lossy(),
                "branch": tree.as_ref().and_then(|t| t.branch.clone()),
                "head": tree.as_ref().and_then(|t| t.head.clone()),
                "dirty": tree.as_ref().map(|t| t.dirty.len()),
            });
            (v, tree.map(|t| (ctx.root.clone(), t)))
        }
        None => (Value::Null, None),
    }
}

/// True when the tree is not what the last import read: another head, another set of changed paths, or a
/// changed path whose bytes differ from the import's (a second edit to a file that was already uncommitted).
fn tree_moved(conn: &Connection, root: &std::path::Path, tree: &import::Tree, head: Option<&str>, dirty: &[String]) -> bool {
    if tree.head.as_deref() != head || tree.dirty != dirty {
        return true;
    }
    tree.dirty.iter().any(|p| {
        let now = std::fs::read(root.join(p)).ok().map(|b| store::sha_hex(&b));
        let then: Option<String> = conn
            .query_row("SELECT sha256 FROM sources WHERE origin = 'tree' AND path = ?1 AND deleted_at IS NULL", params![p], |r| r.get(0))
            .optional()
            .ok()
            .flatten();
        match then {
            Some(then) => now.as_deref() != Some(then.as_str()),
            None => matches!(import::classify(p), import::Class::Map { .. }),
        }
    })
}

fn status() -> Result<Value> {
    let (tree, current) = tree_info();
    if !store::exists() {
        let mut v = not_made();
        v["tree"] = tree;
        v["rules"] = rules::info();
        return Ok(v);
    }
    let conn = store::open(false)?;
    let mut rules_info = rules::info();
    rules_info["inStore"] = json!(conn.query_row("SELECT count(*) FROM rules WHERE deleted_at IS NULL", [], |r| r.get::<_, i64>(0))?);
    rules_info["areas"] = json!(conn.query_row("SELECT count(DISTINCT area) FROM rules WHERE deleted_at IS NULL", [], |r| r.get::<_, i64>(0))?);
    let last: Option<(i64, String, Option<String>, Option<String>, Option<String>)> = conn
        .query_row("SELECT id, started_at, source_head, dirty_paths, unmapped_json FROM imports WHERE status = 'ok' ORDER BY id DESC LIMIT 1", [], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?))
        })
        .optional()?;
    let flagged: i64 = conn.query_row("SELECT count(*) FROM credentials WHERE deleted_at IS NULL AND flagged = 1", [], |r| r.get(0))?;
    let withheld: i64 = conn.query_row("SELECT count(*) FROM sources WHERE deleted_at IS NULL AND withheld = 1", [], |r| r.get(0))?;
    let parity: Option<Value> = conn
        .query_row("SELECT id, at, import_id, clean, totals_json FROM parity_runs ORDER BY at DESC, id DESC LIMIT 1", [], |r| {
            Ok(json!({
                "id": r.get::<_, String>(0)?, "at": r.get::<_, String>(1)?, "importId": r.get::<_, Option<i64>>(2)?, "clean": r.get::<_, i64>(3)? != 0,
                "totals": r.get::<_, String>(4).ok().and_then(|t| serde_json::from_str::<Value>(&t).ok()),
            }))
        })
        .optional()?;
    let (last_json, unmapped, tree_moved) = match &last {
        Some((id, at, head, dirty, unmapped)) => {
            let dirty_list = dirty.as_deref().and_then(|d| serde_json::from_str::<Vec<String>>(d).ok()).unwrap_or_default();
            let dirty_n = dirty_list.len();
            let moved = current.as_ref().is_some_and(|(root, t)| tree_moved(&conn, root, t, head.as_deref(), &dirty_list));
            (
                json!({ "id": id, "at": at, "sourceHead": head, "dirty": dirty_n }),
                unmapped.as_deref().and_then(|u| serde_json::from_str::<Value>(u).ok()).unwrap_or(json!([])),
                moved,
            )
        }
        None => (Value::Null, json!([]), false),
    };
    Ok(json!({
        "available": true,
        "exists": true,
        "path": store::db_path().to_string_lossy(),
        "schemaVersion": store::meta(&conn, "schema_version"),
        "ruleTextOwner": store::rule_text_owner(&conn),
        "tree": tree,
        "rules": rules_info,
        "lastImport": last_json,
        "counts": store::counts(&conn)?,
        "flaggedCredentials": flagged,
        "withheld": withheld,
        "unmapped": unmapped,
        "treeMoved": tree_moved,
        "parity": parity,
    }))
}

fn import_cmd(args: &Value) -> Result<Value> {
    let Some(ctx) = Ctx::find() else { return Ok(files::unavailable()) };
    let owner = if store::exists() { store::rule_text_owner(&store::open(false)?) } else { "rules".to_string() };
    let plan = import::plan(&ctx, &owner)?;
    let by_kind: Map<String, Value> = plan.by_kind().into_iter().map(|(k, n)| (k.to_string(), json!(n))).collect();
    let withheld = plan.sources.iter().filter(|s| s.withheld).count();
    let summary = json!({
        "byKind": by_kind,
        "unmapped": plan.unmapped_json(),
        "credentials": plan.credential_counts(),
        "withheld": withheld,
        "scopes": plan.scopes,
        "sources": plan.sources.len(),
        "notes": plan.notes,
        "rules": rules_summary(&plan),
    });
    let preview = Preview {
        effect: format!(
            "Reads {} files of the source tree{} and writes {} rows to MacBolt's configuration store. Neither is changed.",
            plan.sources.iter().filter(|s| s.origin != "rules").count(),
            if plan.rules_via.is_some() { " and shared-components/rules" } else { "" },
            plan.rows.len()
        ),
        command: "configstore.import".into(),
        cwd: Some(util::tilde(&ctx.root)),
        destructive: false,
    };
    if let Some(mut v) = util::guard(args, &preview) {
        v["plan"] = summary;
        return Ok(v);
    }
    let mut conn = store::open(true)?;
    let applied = import::apply(&mut conn, &plan)?;
    store::fix_modes()?;
    let by_kind: Map<String, Value> = applied.by_kind.iter().map(|(k, t)| (k.clone(), json!(t))).collect();
    let mut rules_answer = summary["rules"].clone();
    rules_answer["keptEdits"] = json!(applied.kept_edits);
    Ok(json!({
        "done": true,
        "ok": true,
        "message": format!("Imported: {} added, {} changed, {} removed, {} unchanged.", applied.totals.added, applied.totals.changed, applied.totals.removed, applied.totals.unchanged),
        "importId": applied.import_id,
        "sourceHead": plan.tree.head,
        "dirty": plan.tree.dirty.len(),
        "added": applied.totals.added,
        "changed": applied.totals.changed,
        "unchanged": applied.totals.unchanged,
        "removed": applied.totals.removed,
        "byKind": by_kind,
        "unmapped": summary["unmapped"],
        "credentials": summary["credentials"],
        "withheld": withheld,
        "scopes": summary["scopes"],
        "notes": summary["notes"],
        "rules": rules_answer,
    }))
}

/// What an import read from shared-components/rules: where from, how many rules, areas and kept bodies.
fn rules_summary(plan: &import::Plan) -> Value {
    let rows: Vec<&store::Row> = plan.rows.iter().filter(|r| r.table == "rules").collect();
    let areas: std::collections::BTreeSet<&str> = rows.iter().filter_map(|r| r.cols.get("area").and_then(|a| a.as_str())).collect();
    let withheld = rows.iter().filter(|r| r.cols.get("withheld") == Some(&json!(1))).count();
    let no_text = rows.iter().filter(|r| r.cols.get("body_sha").is_none_or(|b| b.is_null())).count() - withheld;
    json!({ "via": plan.rules_via, "rules": rows.len(), "areas": areas.len(), "withheld": withheld, "noText": no_text })
}

/// `configstore.ruleTextOwner`: sets where rule text comes from. Delivery does not read the store yet, so this
/// changes what the store reports and what a later delivery would use, not what any runtime receives today.
fn rule_text_owner_cmd(args: &Value) -> Result<Value> {
    let owner = util::arg::<String>(args, "owner")?;
    if owner != "rules" && owner != "tree" {
        bail!("owner is rules or tree, not {owner}");
    }
    if !store::exists() {
        return Ok(not_made());
    }
    let conn = store::open(false)?;
    let current = store::rule_text_owner(&conn);
    if current == owner {
        return Ok(json!({ "done": true, "ok": true, "message": format!("Rule text already comes from {}.", owner_words(&owner)), "ruleTextOwner": owner }));
    }
    let (needed, fix) = if owner == "rules" {
        ("SELECT count(*) FROM rules WHERE deleted_at IS NULL", "Import with shared-components/rules on this Mac first (merge sc-rules/work in shared-components).")
    } else {
        ("SELECT count(*) FROM texts WHERE deleted_at IS NULL AND origin = 'tree' AND kind = 'rule'", "Import from the source tree first.")
    };
    if conn.query_row(needed, [], |r| r.get::<_, i64>(0))? == 0 {
        return Ok(json!({ "available": false, "reason": format!("The store holds no rule text from {}.", owner_words(&owner)), "fix": fix }));
    }
    let preview = Preview {
        effect: format!("Makes {} the source of rule text in MacBolt's configuration store, in place of {}. No runtime receives anything different until delivery reads the store.", owner_words(&owner), owner_words(&current)),
        command: format!("configstore.ruleTextOwner {owner}"),
        cwd: None,
        destructive: true,
    };
    if let Some(v) = util::guard(args, &preview) {
        return Ok(v);
    }
    store::set_rule_text_owner(&conn, &owner)?;
    Ok(json!({ "done": true, "ok": true, "message": format!("Rule text now comes from {}.", owner_words(&owner)), "ruleTextOwner": owner }))
}

fn owner_words(owner: &str) -> &'static str {
    if owner == "tree" {
        "the source tree's rule files"
    } else {
        "shared-components/rules"
    }
}

fn kind_arg(args: &Value) -> Result<&'static store::Kind> {
    let kind = util::arg::<String>(args, "kind")?;
    store::kind(&kind).ok_or_else(|| anyhow!("unknown kind: {kind}"))
}

/// Rows of one kind table as JSON objects, each with its source.
fn select(conn: &Connection, table: &str, where_sql: &str, params: &[&dyn rusqlite::ToSql], limit: i64) -> Result<Vec<Value>> {
    let sql = format!(
        "SELECT t.*, s.origin AS source_origin, s.path AS source_path FROM {table} t LEFT JOIN sources s ON s.id = t.source_id WHERE t.deleted_at IS NULL {where_sql} ORDER BY t.scope, t.source_id, t.ord LIMIT {limit}"
    );
    let mut st = conn.prepare(&sql)?;
    let names: Vec<String> = st.column_names().map(|s| s.to_string()).collect();
    let rows = st.query_map(params, |r| {
        let mut m = Map::new();
        for (i, n) in names.iter().enumerate() {
            if n == "value_json" || n == "extra_json" {
                continue;
            }
            m.insert(n.clone(), store::from_sql(r.get_ref(i)?));
        }
        let origin = m.remove("source_origin").unwrap_or(Value::Null);
        let path = m.remove("source_path").unwrap_or(Value::Null);
        m.insert("source".into(), if path.is_null() { Value::Null } else { json!({ "origin": origin, "path": path }) });
        Ok(Value::Object(m))
    })?;
    Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
}

fn items(args: &Value) -> Result<Value> {
    let k = kind_arg(args)?;
    if !store::exists() {
        let mut v = not_made();
        v["items"] = json!([]);
        return Ok(v);
    }
    let conn = store::open(false)?;
    let limit = util::arg_opt::<i64>(args, "limit").unwrap_or(500).clamp(1, 5000);
    let q = util::arg_opt::<String>(args, "q").filter(|q| !q.trim().is_empty()).map(|q| format!("%{}%", q.trim()));
    let total: i64 = conn.query_row(&format!("SELECT count(*) FROM {} WHERE deleted_at IS NULL", k.table), [], |r| r.get(0))?;
    let rows = match &q {
        Some(q) => select(&conn, &k.table, "AND (t.key LIKE ?1 OR t.scope LIKE ?1)", &[q], limit)?,
        None => select(&conn, &k.table, "", &[], limit)?,
    };
    Ok(json!({ "available": true, "exists": true, "kind": k.table, "total": total, "items": rows }))
}

fn item(args: &Value) -> Result<Value> {
    let k = kind_arg(args)?;
    let id = util::arg::<i64>(args, "id")?;
    if !store::exists() {
        return Ok(not_made());
    }
    let conn = store::open(false)?;
    let row = store::select_row(&conn, &k.table, id)?.ok_or_else(|| anyhow!("no {} row {id}", k.table))?;
    let parse = |v: &Value| v.as_str().and_then(|s| serde_json::from_str::<Value>(s).ok());
    let value = parse(&row["value_json"]);
    let extra = parse(&row["extra_json"]);
    let mut item = row.clone();
    if let Some(o) = item.as_object_mut() {
        o.remove("value_json");
        o.remove("extra_json");
    }
    let source = match row["source_id"].as_i64() {
        Some(sid) => conn
            .query_row("SELECT origin, path, sha256, withheld, kind, format FROM sources WHERE id = ?1", params![sid], |r| {
                Ok(json!({ "origin": r.get::<_, String>(0)?, "path": r.get::<_, String>(1)?, "sha256": r.get::<_, String>(2)?, "withheld": r.get::<_, i64>(3)? != 0, "kind": r.get::<_, String>(4)?, "format": r.get::<_, String>(5)? }))
            })
            .optional()?
            .unwrap_or(Value::Null),
        None => Value::Null,
    };
    let revs = revision_rows(&conn, Some(&k.table), row["scope"].as_str(), row["key"].as_str(), None, 100)?;
    let mut out = json!({ "available": true, "kind": k.table, "item": item, "value": value, "extra": extra, "source": source, "revisions": revs });
    if k.table == "rules" {
        out["rule"] = rules::item_extra(&conn, &row, value.as_ref(), Ctx::find().map(|c| c.root).as_deref());
        if let Some(key) = row["key"].as_str() {
            for (k, v) in rule_edit::item_more(&conn, key)? {
                out["rule"][k] = v;
            }
        }
    }
    Ok(out)
}

fn revision_rows(conn: &Connection, table: Option<&str>, scope: Option<&str>, key: Option<&str>, import_id: Option<i64>, limit: i64) -> Result<Vec<Value>> {
    let mut clauses = Vec::new();
    let mut values: Vec<rusqlite::types::Value> = Vec::new();
    if let Some(t) = table {
        values.push(t.to_string().into());
        clauses.push(format!("table_name = ?{}", values.len()));
    }
    if let Some(s) = scope {
        values.push(s.to_string().into());
        clauses.push(format!("scope = ?{}", values.len()));
    }
    if let Some(k) = key {
        values.push(k.to_string().into());
        clauses.push(format!("row_key = ?{}", values.len()));
    }
    if let Some(i) = import_id {
        values.push(i.into());
        clauses.push(format!("import_id = ?{}", values.len()));
    }
    let where_sql = if clauses.is_empty() { String::new() } else { format!("WHERE {}", clauses.join(" AND ")) };
    let mut st = conn.prepare(&format!("SELECT id, at, actor, import_id, table_name, scope, row_key, op, reason FROM revisions {where_sql} ORDER BY id DESC LIMIT {limit}"))?;
    let rows = st.query_map(rusqlite::params_from_iter(values), |r| {
        Ok(json!({
            "id": r.get::<_, i64>(0)?, "at": r.get::<_, String>(1)?, "actor": r.get::<_, String>(2)?, "importId": r.get::<_, Option<i64>>(3)?,
            "table": r.get::<_, String>(4)?, "scope": r.get::<_, String>(5)?, "key": r.get::<_, String>(6)?, "op": r.get::<_, String>(7)?, "reason": r.get::<_, Option<String>>(8)?,
        }))
    })?;
    Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
}

fn revisions(args: &Value) -> Result<Value> {
    if !store::exists() {
        let mut v = not_made();
        v["items"] = json!([]);
        return Ok(v);
    }
    let conn = store::open(false)?;
    let table = match util::arg_opt::<String>(args, "kind") {
        Some(k) => Some(store::kind(&k).map(|k| k.table.clone()).ok_or_else(|| anyhow!("unknown kind: {k}"))?),
        None => None,
    };
    let (mut scope, mut key) = (None, None);
    if let Some(id) = util::arg_opt::<i64>(args, "id") {
        let Some(t) = &table else { bail!("id needs kind") };
        let row = store::select_row(&conn, t, id)?.ok_or_else(|| anyhow!("no {t} row {id}"))?;
        scope = row["scope"].as_str().map(String::from);
        key = row["key"].as_str().map(String::from);
    }
    let limit = util::arg_opt::<i64>(args, "limit").unwrap_or(200).clamp(1, 5000);
    let items = revision_rows(&conn, table.as_deref(), scope.as_deref(), key.as_deref(), util::arg_opt::<i64>(args, "importId"), limit)?;
    Ok(json!({ "available": true, "items": items }))
}

fn parity_cmd(args: &Value) -> Result<Value> {
    let Some(ctx) = Ctx::find() else { return Ok(files::unavailable()) };
    if !store::exists() {
        return Ok(json!({ "available": false, "reason": "Nothing has been imported yet.", "fix": "Run Import first." }));
    }
    let preview = Preview {
        effect: "Renders the store into a scratch folder inside MacBolt's configuration store and compares it with the source tree. The tree is not changed.".into(),
        command: "configstore.parity".into(),
        cwd: Some(util::tilde(&ctx.root)),
        destructive: false,
    };
    if let Some(v) = util::guard(args, &preview) {
        return Ok(v);
    }
    let conn = store::open(false)?;
    let out = parity::run(&conn, &ctx)?;
    store::fix_modes()?;
    Ok(out)
}

fn no_parity(note: Option<&str>) -> Value {
    json!({ "available": true, "exists": true, "run": null, "differences": [], "summary": [], "note": note })
}

fn parity_last() -> Result<Value> {
    if !store::exists() {
        let mut v = not_made();
        v["run"] = Value::Null;
        v["differences"] = json!([]);
        v["summary"] = json!([]);
        return Ok(v);
    }
    let conn = store::open(false)?;
    let last: Option<(String, String)> = conn.query_row("SELECT id, at FROM parity_runs ORDER BY at DESC, id DESC LIMIT 1", [], |r| Ok((r.get(0)?, r.get(1)?))).optional()?;
    let Some((id, at)) = last else { return Ok(no_parity(None)) };
    if !run_id_ok(&id) {
        return Ok(no_parity(None));
    }
    let report = std::fs::read(store::dir().join("render").join(&id).join(parity::REPORT_FILE)).ok().and_then(|b| serde_json::from_slice::<Value>(&b).ok());
    Ok(match report {
        Some(mut r) if r.is_object() => {
            r["exists"] = json!(true);
            r["run"] = json!(id);
            r["at"] = json!(at);
            r
        }
        _ => no_parity(Some("The report of the newest check is gone. Check parity again.")),
    })
}

/// A parity run id as `parity::new_id` makes it: digits, dashes.
fn run_id_ok(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.chars().all(|c| c.is_ascii_digit() || c == '-')
}

const DIFF_LIMIT: u64 = 1024 * 1024;

fn diff(args: &Value) -> Result<Value> {
    let Some(ctx) = Ctx::find() else { return Ok(files::unavailable()) };
    if !store::exists() {
        return Ok(not_made());
    }
    let run = util::arg::<String>(args, "run")?;
    let mode = util::arg::<String>(args, "mode")?;
    let path = util::arg::<String>(args, "path")?;
    if !run_id_ok(&run) {
        bail!("not a parity run: {run}");
    }
    if mode == "rules" {
        if !rules::id_ok(&path) {
            bail!("not a rule id: {path}");
        }
        let conn = store::open(false)?;
        let known: i64 = conn.query_row("SELECT count(*) FROM parity_runs WHERE id = ?1", params![run], |r| r.get(0))?;
        if known == 0 {
            bail!("no parity run {run}");
        }
        let mut out = json!({ "available": true, "run": run, "mode": mode, "path": path, "language": "markdown" });
        for (k, v) in rules::diff(&conn, &ctx.root, &path)? {
            out[k] = v;
        }
        return Ok(out);
    }
    if mode != "frame" && mode != "rows" {
        bail!("mode is frame, rows or rules, not {mode}");
    }
    let rel = std::path::Path::new(&path);
    if path.is_empty() || path.len() > 1024 || rel.is_absolute() || !rel.components().all(|c| matches!(c, std::path::Component::Normal(_))) {
        bail!("not a path in the source tree: {path}");
    }
    let conn = store::open(false)?;
    let known: i64 = conn.query_row("SELECT count(*) FROM parity_runs WHERE id = ?1", params![run], |r| r.get(0))?;
    if known == 0 {
        bail!("no parity run {run}");
    }
    let source: Option<(String, i64)> = conn
        .query_row("SELECT format, withheld FROM sources WHERE origin = 'tree' AND path = ?1 AND deleted_at IS NULL", params![path], |r| Ok((r.get(0)?, r.get(1)?)))
        .optional()?;
    let format = source.as_ref().map(|s| s.0.clone()).unwrap_or_else(|| import::format_of(&path).to_string());
    let language = match format.as_str() {
        "json" => "json",
        "md" | "markdown" => "markdown",
        _ if path.ends_with(".md") => "markdown",
        _ => "text",
    };
    let mut out = json!({ "available": true, "run": run, "mode": mode, "path": path, "language": language, "tree": null, "store": null, "note": null });
    if path.starts_with("instructions:") {
        out["note"] = json!("Shared instruction documents are checked by hash only; there is no render to compare.");
        return Ok(out);
    }
    // Only a file the store imported, or one the import would map (a `missing` difference), is shown: never
    // `.git/`, `local/` or another file outside the allowlist.
    if source.is_none() && !matches!(import::classify(&path), import::Class::Map { .. }) {
        bail!("not a file the configuration store keeps: {path}");
    }
    if source.as_ref().is_some_and(|s| s.1 != 0) {
        out["note"] = json!("Kept as a hash only, so neither side is shown here.");
        return Ok(out);
    }
    let mut notes: Vec<&str> = Vec::new();
    // The tree's side is checked for credentials; the render's side is the store's own output, where
    // credentials are already references (a reference beside its name can look secret to the check).
    let read = |base: std::path::PathBuf, tree_side: bool, notes: &mut Vec<&str>| -> Option<String> {
        // A folder on the way that is a link must not lead out of the tree or the render.
        let p = base.join(&path);
        let inside = std::fs::canonicalize(&p).ok().zip(std::fs::canonicalize(&base).ok()).is_some_and(|(p, b)| p.starts_with(b));
        if !inside {
            return None;
        }
        let meta = std::fs::symlink_metadata(&p).ok().filter(|m| m.is_file())?;
        if meta.len() > DIFF_LIMIT {
            notes.push("A side is larger than 1 MB and is not shown.");
            return None;
        }
        let bytes = std::fs::read(&p).ok()?;
        let shown = if tree_side { parity::shown_text(&path, &format, &bytes) } else { String::from_utf8(bytes).ok() };
        if shown.is_none() {
            notes.push(if tree_side { "The tree's file holds what looks like a credential, or is not text, so it is not shown." } else { "The render is not text, so it is not shown." });
        }
        shown
    };
    out["tree"] = json!(read(ctx.root.clone(), true, &mut notes));
    out["store"] = json!(read(store::dir().join("render").join(&run).join(&mode), false, &mut notes));
    if !notes.is_empty() {
        notes.dedup();
        out["note"] = json!(notes.join(" "));
    }
    Ok(out)
}
