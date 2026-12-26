//! Drift: every place where what a runtime loads differs from the source, with the Workbench's tiers
//! (warn, decide, block: from `drift-policy.json`, by how long an item has been drifting) and the three
//! ways to settle one: take the source, keep the local copy, or adopt it into the source.

use super::agentfiles;
use super::detail;
use super::drift_report::{self, Report, FINDING, PREFIX};
use super::files::{self, Ctx, Scope};
use super::inventory::{self, Opt, DRIFTED, MISSING, UNMANAGED};
use super::matrix::{self, MATRIX_FILE};
use super::sync;
use crate::util::{self, Preview};
use anyhow::{anyhow, bail, Result};
use once_cell::sync::Lazy;
use rayon::prelude::*;
use regex::Regex;
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

const KINDS: &[&str] = &["skills", "rules", "hooks", "agents", "commands", "mcp", "plugins", "runtimes"];

#[derive(Debug, Clone)]
pub struct Item {
    pub id: String,
    pub kind: String,
    pub opt_id: String,
    pub name: String,
    pub scope: String,
    pub scope_name: String,
    pub project: Option<PathBuf>,
    pub state: &'static str,
    pub differs: String,
    pub detail: String,
    pub source: Option<String>,
    pub loaded: Option<PathBuf>,
    pub managed: bool,
    pub resolutions: Vec<&'static str>,
}

/// Tier thresholds: how many days an item drifts before it moves up.
#[derive(Debug, Clone, PartialEq)]
pub struct Policy {
    pub tiers: [(&'static str, u64, f64); 3],
}

impl Default for Policy {
    fn default() -> Self {
        Policy { tiers: [("warn", 1, 0.0), ("decide", 3, 2.0), ("block", 6, 7.0)] }
    }
}

pub fn parse_policy(v: &Value) -> Policy {
    let mut p = Policy::default();
    for t in p.tiers.iter_mut() {
        if let Some(tier) = v.get("tiers").and_then(|x| x.get(t.0)) {
            t.1 = tier.get("minItems").and_then(|x| x.as_u64()).unwrap_or(t.1);
            t.2 = tier.get("minAgeDays").and_then(|x| x.as_f64()).unwrap_or(t.2);
        }
    }
    p
}

/// One item's tier: warn, then decide and block once it is old enough.
pub fn item_tier(age_days: f64, policy: &Policy) -> &'static str {
    let mut tier = "warn";
    for t in &policy.tiers[1..] {
        if age_days >= t.2 {
            tier = t.0;
        }
    }
    tier
}

/// The overall tier: the highest whose item count and age are both met.
pub fn overall_tier(ages: &[f64], policy: &Policy) -> &'static str {
    let mut tier = "ok";
    for t in &policy.tiers {
        if ages.iter().filter(|a| **a >= t.2).count() as u64 >= t.1.max(1) {
            tier = t.0;
        }
    }
    tier
}

fn resolutions(kind: &str, state: &str, managed: bool, opt: Option<&Opt>, scope_is_global: bool) -> Vec<&'static str> {
    match (state, managed) {
        (DRIFTED, _) => {
            // A delivered rule is a shortened copy, so saving it over the full rule would lose text.
            let _ = scope_is_global;
            let single = matches!(kind, "skills" | "hooks" | "agents" | "commands");
            let editable = opt.and_then(|o| o.source.as_deref()).map(|s| files::approved(s) && !files::protected(s)).unwrap_or(false);
            if single && editable {
                vec!["take-source", "keep-local"]
            } else {
                vec!["take-source"]
            }
        }
        (MISSING, _) => vec!["take-source"],
        (UNMANAGED, true) => vec!["adopt"],
        (UNMANAGED, false) => {
            if opt.map(|o| o.extra.contains_key("retired")).unwrap_or(false) {
                vec!["take-source"]
            } else if inventory::ADOPTABLE.contains(&kind) {
                vec!["adopt"]
            } else {
                vec![]
            }
        }
        _ => vec![],
    }
}

/// Every drifted, missing and unmanaged thing on this Mac.
pub fn items(ctx: &Ctx) -> Result<Vec<Item>> {
    let snap = ctx.snapshot()?;
    let scopes = files::scopes(ctx, &snap);
    let name_of = |id: &str| scopes.iter().find(|s| s.id == id).map(|s| s.name.clone()).unwrap_or_else(|| id.to_string());
    let path_of = |id: &str| scopes.iter().find(|s| s.id == id).and_then(|s| s.path.clone());
    let per_kind: Vec<Vec<Item>> = KINDS
        .par_iter()
        .map(|kind| {
            let mut out = Vec::new();
            for opt in inventory::options(ctx, &snap, &scopes, kind) {
                for d in &opt.deliveries {
                    if !matches!(d.state, DRIFTED | MISSING | UNMANAGED) {
                        continue;
                    }
                    out.push(Item {
                        id: inventory::drift_id(kind, &opt.id, &d.scope),
                        kind: kind.to_string(),
                        opt_id: opt.id.clone(),
                        name: opt.name.clone(),
                        scope: d.scope.clone(),
                        scope_name: name_of(&d.scope),
                        project: opt.extra.get("project").and_then(|p| p.as_str()).map(PathBuf::from).or_else(|| path_of(&d.scope)),
                        state: d.state,
                        differs: d.differs.clone(),
                        detail: d.detail.clone(),
                        source: opt.source.clone(),
                        loaded: d.loaded.clone(),
                        managed: opt.managed,
                        resolutions: resolutions(kind, d.state, opt.managed, Some(&opt), d.scope == "global"),
                    });
                }
            }
            out
        })
        .collect();
    let mut all: Vec<Item> = per_kind.into_iter().flatten().collect();
    for f in agentfiles::list(ctx)? {
        if !matches!(f.state, DRIFTED | MISSING) {
            continue;
        }
        let id = f.path.to_string_lossy().to_string();
        let keep = f.state == DRIFTED && f.source.as_deref().map(|s| !files::protected(s)).unwrap_or(false);
        all.push(Item {
            id: inventory::drift_id("agentfile", &id, &f.scope),
            kind: "agentfile".into(),
            opt_id: id,
            name: f.name.clone(),
            scope: f.scope.clone(),
            scope_name: f.scope_name.clone(),
            project: f.project.clone(),
            state: f.state,
            differs: if f.state == MISSING {
                "not loaded".into()
            } else {
                match (files::read_text(&f.path), f.source.as_ref().and_then(|s| files::read_text(&ctx.rel(s)))) {
                    (Some(l), Some(s)) => {
                        let (only_l, only_s) = files::line_delta(&l, &s);
                        format!("+{only_s} −{only_l} lines")
                    }
                    _ => "differs".into(),
                }
            },
            detail: f.detail.clone(),
            source: f.source.clone(),
            loaded: Some(f.path.clone()),
            managed: true,
            resolutions: if keep { vec!["take-source", "keep-local"] } else { vec!["take-source"] },
        });
    }
    if let Ok(perms) = inventory::permissions_inventory(ctx) {
        for (key, label) in [("allow", "Always allowed"), ("ask", "Asks first"), ("deny", "Always blocked")] {
            let rules: Vec<&Value> = perms["options"].as_array().into_iter().flatten().filter(|r| r["group"] == key).collect();
            let missing = rules.iter().filter(|r| r["state"] == MISSING).count();
            let total = rules.iter().filter(|r| r["managed"] == true).count();
            if missing > 0 {
                all.push(Item {
                    id: inventory::drift_id("permissions", key, "global"),
                    kind: "permissions".into(),
                    opt_id: key.into(),
                    name: format!("{label} rules"),
                    scope: "global".into(),
                    scope_name: "Global".into(),
                    project: None,
                    state: MISSING,
                    differs: format!("{missing} of {total} rules not loaded"),
                    detail: format!("{missing} of the {total} {} rules in permissions.json are not in ~/.claude/settings.json.", label.to_lowercase()),
                    source: Some("permissions.json".into()),
                    loaded: Some(ctx.home.join(".claude/settings.json")),
                    managed: true,
                    resolutions: vec!["take-source"],
                });
            }
        }
    }
    Ok(all)
}

/// Where MacBolt remembers when it first saw each item.
pub fn first_seen_file() -> std::path::PathBuf {
    util::data_dir().join("config-drift-first-seen.json")
}

/// Each id with the time it was first seen, dropping those that are gone. While Stratarc has no answer its
/// findings are not gone, only unknown, so `keep_findings` leaves their times as they are.
fn seen_next(old: &BTreeMap<String, String>, ids: &[String], stamp: &str, keep_findings: bool) -> BTreeMap<String, String> {
    let mut next: BTreeMap<String, String> = ids.iter().map(|id| (id.clone(), old.get(id).cloned().unwrap_or_else(|| stamp.to_string()))).collect();
    if keep_findings {
        for (id, at) in old.iter().filter(|(id, _)| id.starts_with(PREFIX)) {
            next.entry(id.clone()).or_insert_with(|| at.clone());
        }
    }
    next
}

/// Keeps the day each item was first seen. Returns id to first-seen time.
pub fn first_seen(ids: &[String], now: chrono::DateTime<chrono::Utc>, keep_findings: bool) -> BTreeMap<String, String> {
    let file = first_seen_file();
    let old: BTreeMap<String, String> = util::read_json(&file).unwrap_or_default();
    let stamp = now.to_rfc3339_opts(chrono::SecondsFormat::Secs, true);
    let next = seen_next(&old, ids, &stamp, keep_findings);
    if next != old {
        if let Ok(bytes) = serde_json::to_vec_pretty(&next) {
            let _ = util::write_private(&file, &bytes);
        }
    }
    next
}

fn age_days(since: &str, now: chrono::DateTime<chrono::Utc>) -> f64 {
    chrono::DateTime::parse_from_rfc3339(since).map(|t| ((now - t.with_timezone(&chrono::Utc)).num_seconds().max(0) as f64 / 8640.0).round() / 10.0).unwrap_or(0.0)
}

/// True when taking the source for this item runs the full sync of every runtime and project, not one
/// project's delivery. `resolve` and the refusal shown beside the button both ask this.
fn needs_full_sync(ctx: &Ctx, item: &Item) -> bool {
    !(item.scope != "global" && item.kind != "permissions" && ctx.rel(&format!("projects/roots/{}", item.scope)).is_dir())
}

/// `refused`: why the full sync would be refused now, for an item whose take-source runs it.
fn resolution_json(how: &str, item: &Item, refused: Option<&str>) -> Value {
    let (label, destructive, explains) = match (how, item.state, item.managed) {
        ("take-source", MISSING, _) => ("Restore from source", true, "Runs the sync that delivers it."),
        ("take-source", UNMANAGED, _) => ("Sync to remove", true, "Runs the sync, which removes retired files."),
        ("take-source", _, _) => ("Sync from source", true, "Overwrites the loaded copy with the source."),
        ("keep-local", _, _) => ("Save to source", true, "Overwrites the source file with the loaded copy."),
        ("adopt", _, true) => ("Switch on in source", false, "Marks it as delivered to this scope in the control plane."),
        _ => ("Adopt into source", false, "Adds it to the source so it is managed from now on."),
    };
    json!({ "how": how, "label": label, "destructive": destructive, "explains": explains, "refused": if how == "take-source" { refused } else { None } })
}

fn item_json(ctx: &Ctx, item: &Item, since: &str, now: chrono::DateTime<chrono::Utc>, policy: &Policy, sync_refused: Option<&str>) -> Value {
    let age = age_days(since, now);
    let refused = sync_refused.filter(|_| needs_full_sync(ctx, item));
    let to = format!("/drift/{}", inventory::urlencode(&item.id));
    let suggested = match (item.state, item.resolutions.first()) {
        (DRIFTED, _) => json!({ "label": "Compare", "to": to, "tone": "primary" }),
        (_, Some(how)) => {
            let r = resolution_json(how, item, refused);
            json!({ "label": r["label"], "how": how, "tone": "primary" })
        }
        _ => json!({ "label": "Review", "to": to, "tone": "plain" }),
    };
    json!({
        "id": item.id,
        "name": item.name,
        "kind": item.kind,
        "kindLabel": inventory::kind_label(&item.kind),
        "scope": item.scope,
        "scopeName": item.scope_name,
        "project": item.project.as_ref().map(|p| p.to_string_lossy().to_string()),
        "projectName": item.project.as_ref().map(|p| if item.scope == "global" { p.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_else(|| item.scope_name.clone()) } else { item.scope_name.clone() }),
        "state": item.state,
        "tier": item_tier(age, policy),
        "since": since,
        "ageDays": age,
        "differs": item.differs,
        "detail": item.detail,
        "source": item.source.as_ref().map(|s| ctx.show(&ctx.rel(s))),
        "sourceRel": item.source,
        "loaded": item.loaded.as_ref().map(|p| ctx.show(p)),
        "managed": item.managed,
        "suggested": suggested,
        "resolutions": item.resolutions.iter().map(|h| resolution_json(h, item, refused)).collect::<Vec<_>>(),
    })
}

fn policy(ctx: &Ctx) -> Policy {
    util::read_json::<Value>(&ctx.rel(&drift_report::definition_rel(ctx))).map(|v| parse_policy(&v)).unwrap_or_default()
}

/// The rows of the list: MacBolt's own items, each with the rules Stratarc found it by, then what only
/// Stratarc found.
struct Listing {
    items: Vec<Item>,
    rows: Vec<Value>,
}

/// A note from Stratarc is on the list and never moves up a tier: it says what could be tidied, not that
/// something is wrong.
fn is_note(row: &Value) -> bool {
    row["state"] == FINDING && row["severity"] == "info"
}

fn listing(ctx: &Ctx, report: &Report, now: chrono::DateTime<chrono::Utc>, policy: &Policy) -> Result<Listing> {
    let items = items(ctx)?;
    let scopes = files::scopes(ctx, &ctx.snapshot()?);
    let (covered, rest) = drift_report::merge(ctx, &items, &scopes, report);
    let ids: Vec<String> = items.iter().map(|i| i.id.clone()).chain(rest.iter().map(|f| format!("{PREFIX}{}", f.id))).collect();
    let seen = first_seen(&ids, now, !report.ok() || report.outdated);
    let since = |id: &str| seen.get(id).map(|s| s.as_str()).unwrap_or("");
    let refused = sync::refusal(ctx);
    let mut rows: Vec<Value> = Vec::with_capacity(ids.len());
    for (item, found) in items.iter().zip(&covered) {
        let mut row = item_json(ctx, item, since(&item.id), now, policy, refused.as_deref());
        if let Some(first) = found.first() {
            let mut rules: Vec<&str> = found.iter().map(|f| f.rule.as_str()).collect();
            rules.sort();
            rules.dedup();
            row["rules"] = json!(rules);
            row["severity"] = json!(first.severity);
            row["hint"] = json!(first.hint);
        }
        rows.push(row);
    }
    for f in rest {
        let since = since(&format!("{PREFIX}{}", f.id));
        let age = age_days(since, now);
        let tier = if f.severity == "info" { "warn" } else { item_tier(age, policy) };
        rows.push(drift_report::row(ctx, &scopes, f, since, age, tier, report));
    }
    Ok(Listing { items, rows })
}

/// `drift.list {}`
pub fn list(ctx: &Ctx) -> Result<Value> {
    let now = chrono::Utc::now();
    let policy = policy(ctx);
    let report = drift_report::latest(ctx);
    let Listing { rows, .. } = listing(ctx, &report, now, &policy)?;
    let ages: Vec<f64> = rows.iter().filter(|r| !is_note(r)).map(|r| r["ageDays"].as_f64().unwrap_or(0.0)).collect();
    let text = |r: &Value, k: &str| r[k].as_str().unwrap_or("").to_string();
    let n = |s: &str| rows.iter().filter(|r| r["state"] == s).count();
    let mut summary: BTreeMap<(String, String), (String, usize)> = BTreeMap::new();
    let mut by_scope: BTreeMap<String, (String, Option<String>, [usize; 4])> = BTreeMap::new();
    for r in &rows {
        summary.entry((text(r, "kind"), text(r, "state"))).or_insert_with(|| (text(r, "kindLabel"), 0)).1 += 1;
        let e = by_scope.entry(text(r, "scope")).or_insert_with(|| (text(r, "scopeName"), None, [0; 4]));
        if e.1.is_none() {
            e.1 = r["project"].as_str().map(str::to_string);
        }
        e.2[match r["state"].as_str() {
            Some(DRIFTED) => 0,
            Some(MISSING) => 1,
            Some(FINDING) => 3,
            _ => 2,
        }] += 1;
    }
    let definition = drift_report::definition_rel(ctx);
    Ok(json!({
        "available": true,
        "generatedAt": now.to_rfc3339_opts(chrono::SecondsFormat::Secs, true),
        "tier": overall_tier(&ages, &policy),
        "policy": policy.tiers.iter().map(|t| json!({ "tier": t.0, "minItems": t.1, "minAgeDays": t.2 })).collect::<Vec<_>>(),
        "policySource": ctx.show(&ctx.rel(&definition)),
        "policyRel": definition,
        "counts": { "total": rows.len(), "drifted": n(DRIFTED), "missing": n(MISSING), "unmanaged": n(UNMANAGED), "findings": n(FINDING) },
        "summary": summary.iter().map(|((kind, state), (label, count))| json!({ "id": format!("{kind}|{state}"), "kind": kind, "kindLabel": label, "state": state, "count": count })).collect::<Vec<_>>(),
        "byScope": by_scope.iter().map(|(id, (name, project, [d, m, u, f]))| json!({ "scope": id, "scopeName": name, "project": project, "drifted": d, "missing": m, "unmanaged": u, "findings": f, "total": d + m + u + f })).collect::<Vec<_>>(),
        "items": rows,
        "firstSeenFile": util::tilde(&first_seen_file()),
        "engineAvailable": sync::Engine::find(ctx).is_some(),
        "stratarc": report.to_json(),
    }))
}

fn find_item(ctx: &Ctx, id: &str) -> Result<Item> {
    items(ctx)?.into_iter().find(|i| i.id == id).ok_or_else(|| anyhow!("That item is no longer drifting. Refresh the list."))
}

fn opt_of(ctx: &Ctx, item: &Item) -> Result<(Vec<Scope>, Opt)> {
    detail::find_opt(ctx, &item.kind, &item.opt_id)
}

/// `drift.get {id}`: the item with both sides for a side by side view.
pub fn get(ctx: &Ctx, args: &Value) -> Result<Value> {
    let id: String = util::arg(args, "id")?;
    let now = chrono::Utc::now();
    let report = drift_report::latest(ctx);
    let Listing { items: all, rows } = listing(ctx, &report, now, &policy(ctx))?;
    let Some(row) = rows.into_iter().find(|r| r["id"] == id.as_str()) else {
        if id.starts_with(PREFIX) && !report.ok() {
            // Not settled: nobody has looked.
            return Ok(json!({ "available": false, "id": id, "reason": report.reason, "fix": report.fix, "resolutions": [], "stratarc": report.to_json() }));
        }
        // Settled (or never drifting): a state, so a screen that just settled it shows that instead of the old record.
        return Ok(json!({
            "available": false,
            "settled": true,
            "id": id,
            "reason": "This item is no longer drifting.",
            "fix": "It was settled, or its loaded copy now matches the source. The Drift list shows what is left.",
            "resolutions": [],
        }));
    };
    let mut out = row;
    let Some(item) = all.into_iter().find(|i| i.id == id) else {
        let o = out.as_object_mut().unwrap();
        for (k, v) in [("available", json!(true)), ("left", Value::Null), ("right", Value::Null), ("language", json!("text")), ("note", Value::Null), ("files", json!([])), ("history", files::history_json(&[])), ("optionTo", Value::Null)] {
            o.insert(k.into(), v);
        }
        o.insert("firstSeenFile".into(), json!(util::tilde(&first_seen_file())));
        o.insert("stratarc".into(), report.to_json());
        return Ok(out);
    };
    let (mut left, mut right, mut note) = (None, None, None);
    let mut file_rows: Vec<Value> = Vec::new();
    let mut language = files::language_of(item.source.as_deref().unwrap_or(".md"));
    let mut history = vec![];
    match item.kind.as_str() {
        "agentfile" => {
            let (l, ln) = item.loaded.as_ref().map(|p| files::shown_text(p)).unwrap_or((None, None));
            let (r, rn) = item.source.as_ref().map(|s| files::shown_text(&ctx.rel(s))).unwrap_or((None, None));
            left = l;
            right = r;
            note = ln.or(rn);
            if let Some(s) = &item.source {
                history = files::history(&ctx.root, s);
            }
        }
        "permissions" => {
            let inv = inventory::permissions_inventory(ctx)?;
            let lines = |state: Option<&str>| inv["options"].as_array().into_iter().flatten().filter(|r| r["group"] == item.opt_id.as_str() && state.map(|s| r["state"] == s).unwrap_or(r["managed"] == true)).filter_map(|r| r["rule"].as_str()).collect::<Vec<_>>().join("\n");
            left = Some(lines(Some("in sync")));
            right = Some(lines(None));
            language = "text";
            note = Some("One rule per line. Left: the source rules Claude Code has loaded. Right: every rule in permissions.json.".to_string());
            history = files::history(&ctx.root, "permissions.json");
        }
        kind => {
            let (_, opt) = opt_of(ctx, &item)?;
            if let Some(d) = opt.delivery(&item.scope) {
                let (l, r, n) = detail::sides(ctx, kind, &opt, d);
                left = l;
                right = r;
                note = n;
                if kind == "skills" {
                    if let (Some(src), Some(loaded)) = (opt.source.as_ref().and_then(|s| ctx.rel(s).parent().map(|p| p.to_path_buf())), d.loaded.as_ref()) {
                        for f in inventory::tree_files(&src) {
                            let state = if !loaded.join(&f).exists() { "missing" } else if std::fs::read(loaded.join(&f)).ok() == std::fs::read(src.join(&f)).ok() { "in sync" } else { "drifted" };
                            let rel = src.join(&f).strip_prefix(&ctx.root).ok().map(|r| r.to_string_lossy().to_string());
                            file_rows.push(json!({ "path": f, "rel": rel, "state": state, "size": std::fs::metadata(src.join(&f)).map(|m| m.len()).ok() }));
                        }
                    }
                    if !opt.managed {
                        if let Some(loaded) = d.loaded.as_ref() {
                            for f in inventory::tree_files(loaded) {
                                file_rows.push(json!({ "path": f, "rel": Value::Null, "loaded": util::tilde(&loaded.join(&f)), "state": "unmanaged", "size": std::fs::metadata(loaded.join(&f)).map(|m| m.len()).ok() }));
                            }
                            left = files::shown_text(&loaded.join("SKILL.md")).0;
                        }
                    }
                } else if !opt.managed && matches!(kind, "rules" | "agents" | "commands") {
                    left = d.loaded.as_ref().and_then(|p| files::shown_text(p).0);
                }
            }
            if let Some(s) = opt.source.as_ref().filter(|_| opt.managed && !matches!(kind, "mcp" | "plugins" | "runtimes")) {
                let path = if kind == "skills" { s.rsplit_once('/').map(|(d, _)| d.to_string()).unwrap_or_else(|| s.clone()) } else { s.clone() };
                history = files::history(&ctx.root, &path);
            }
            if matches!(kind, "mcp" | "plugins" | "hooks" | "runtimes") && left.is_none() && right.is_none() {
                note = Some("Runtimes register these by name in files that can hold credentials, so MacBolt compares names only and shows no text.".to_string());
            }
        }
    }
    let o = out.as_object_mut().unwrap();
    o.insert("available".into(), json!(true));
    o.insert("left".into(), json!(left));
    o.insert("right".into(), json!(right));
    o.insert("language".into(), json!(language));
    o.insert("note".into(), json!(note));
    o.insert("files".into(), json!(file_rows));
    o.insert("firstSeenFile".into(), json!(util::tilde(&first_seen_file())));
    // The record carries the flag so the screen need not run the whole list to learn it.
    o.insert("engineAvailable".into(), json!(sync::Engine::find(ctx).is_some()));
    o.insert("history".into(), files::history_json(&history));
    o.insert("optionTo".into(), json!(match item.kind.as_str() {
        "agentfile" => Some(format!("/config/item/agentfile/{}", inventory::urlencode(&item.opt_id))),
        "permissions" => Some("/config/permissions".to_string()),
        k if item.managed => Some(format!("/config/item/{k}/{}", inventory::urlencode(&item.opt_id))),
        _ => None,
    }));
    Ok(out)
}

static NAME: Lazy<Regex> = Lazy::new(|| Regex::new(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$").unwrap());

fn copy_plan(ctx: &Ctx, from: &Path, to_rel: &str) -> Result<Vec<(PathBuf, String)>> {
    let mut plan = Vec::new();
    if from.is_dir() {
        for f in inventory::tree_files(from) {
            plan.push((from.join(&f), format!("{to_rel}/{f}")));
        }
    } else {
        plan.push((from.to_path_buf(), to_rel.to_string()));
    }
    if plan.is_empty() || plan.len() > 300 {
        bail!("{} has {} files; that is not something to adopt from here.", ctx.show(from), plan.len());
    }
    for (src, rel) in &plan {
        let meta = std::fs::symlink_metadata(src)?;
        if meta.file_type().is_symlink() {
            bail!("{} is a link, so it is not copied into the source.", ctx.show(src));
        }
        if !files::approved(rel) {
            bail!("{rel} is not a kind of file the source tree holds. Copy it by hand if you mean to keep it.");
        }
        if meta.len() > 4 * 1024 * 1024 {
            bail!("{} is too large to adopt from here.", ctx.show(src));
        }
        if std::fs::read_to_string(src).map(|t| files::looks_secret(&t)).unwrap_or(false) {
            bail!("{} may hold a credential, so it is not copied into the source.", ctx.show(src));
        }
    }
    Ok(plan)
}

/// Adds an entry to one list of `components.json` without rewriting the rest of the file.
pub fn insert_component(text: &str, list: &str, entry: &Value) -> Result<String> {
    let before: Value = serde_json::from_str(text).map_err(|e| anyhow!("components.json is not valid JSON: {e}"))?;
    let key = Regex::new(&format!(r#""{}"\s*:\s*\["#, regex::escape(list))).unwrap();
    let m = key.find(text).ok_or_else(|| anyhow!("components.json has no {list} list."))?;
    let open = m.end() - 1;
    let bytes = text.as_bytes();
    let (mut depth, mut in_string, mut escaped, mut close) = (0i32, false, false, None);
    for (i, b) in bytes.iter().enumerate().skip(open) {
        if in_string {
            if escaped {
                escaped = false;
            } else if *b == b'\\' {
                escaped = true;
            } else if *b == b'"' {
                in_string = false;
            }
            continue;
        }
        match b {
            b'"' => in_string = true,
            b'[' | b'{' => depth += 1,
            b']' | b'}' => {
                depth -= 1;
                if depth == 0 {
                    close = Some(i);
                    break;
                }
            }
            _ => {}
        }
    }
    let close = close.ok_or_else(|| anyhow!("The {list} list in components.json is not closed."))?;
    let inner = &text[open + 1..close];
    let indent: String = inner.split('\n').find(|l| !l.trim().is_empty() && l.starts_with(char::is_whitespace)).map(|l| l.chars().take_while(|c| c.is_whitespace()).collect()).unwrap_or_else(|| "    ".into());
    let entry_text = serde_json::to_string(entry)?;
    let last = inner.trim_end().len();
    let next = if inner.trim().is_empty() {
        format!("{}\n{indent}{entry_text}\n{}", &text[..open + 1], &text[close..])
    } else {
        format!("{},\n{indent}{entry_text}{}{}", &text[..open + 1 + last], &inner[last..], &text[close..])
    };
    let after: Value = serde_json::from_str(&next).map_err(|e| anyhow!("The edit would break components.json: {e}"))?;
    let (old_list, new_list) = (before[list].as_array().cloned().unwrap_or_default(), after[list].as_array().cloned().unwrap_or_default());
    let others_same = before.as_object().into_iter().flatten().all(|(k, v)| k == list || after.get(k) == Some(v));
    if new_list.len() != old_list.len() + 1 || new_list[..old_list.len()] != old_list[..] || !others_same {
        bail!("The edit would change more of components.json than one new entry, so nothing was written.");
    }
    Ok(next)
}

fn adopt(ctx: &Ctx, item: &Item, args: &Value) -> Result<Value> {
    if item.managed {
        let (_, opt) = opt_of(ctx, item)?;
        return super::toggle_cell(ctx, &opt, &item.scope, true, args);
    }
    let loaded = item.loaded.clone().ok_or_else(|| anyhow!("There is nothing loaded to adopt."))?;
    let matrix_path = ctx.rel(MATRIX_FILE);
    let matrix_text = ctx.matrix_text()?;
    match item.kind.as_str() {
        "skills" | "rules" | "agents" | "commands" => {
            let file_name = loaded.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
            if !NAME.is_match(&file_name) {
                bail!("{file_name} is not a name the source tree can hold.");
            }
            let stem = file_name.trim_end_matches(".md").to_string();
            let (dir, section, label, to_rel, link) = match item.kind.as_str() {
                "skills" => ("skills", "skills", format!("skill:{file_name}"), format!("skills/{file_name}"), format!("../../skills/{file_name}/SKILL.md")),
                "rules" => ("rules", "rules", format!("rule:{stem}"), format!("rules/{file_name}"), format!("../../rules/{file_name}")),
                "agents" => ("agents", "agents", format!("agent:{stem}"), format!("agents/{file_name}"), format!("../../agents/{file_name}")),
                _ => ("commands", "commands", format!("command:{stem}"), format!("commands/{file_name}"), format!("../../commands/{file_name}")),
            };
            if item.kind == "commands" {
                bail!("The source tree has no shared commands folder. Keep this command in its project root under projects/roots/<project>/commands/.");
            }
            if ctx.rel(&to_rel).exists() {
                bail!("{to_rel} already exists in the source. Compare the two by hand.");
            }
            if item.kind == "skills" && !loaded.join("SKILL.md").is_file() {
                bail!("{} has no SKILL.md, so it is not a skill.", ctx.show(&loaded));
            }
            let plan = copy_plan(ctx, &loaded, &to_rel)?;
            let mut change = matrix::render_new_row(&matrix_text, section, &label, &link)?;
            if item.scope != "global" {
                change = matrix::render_change(&change.text, section, &label, &item.scope, true)?;
                change = matrix::render_change(&change.text, section, &label, "global", false)?;
            }
            let copy = if loaded.is_dir() { "cp -R" } else { "cp" };
            let preview = Preview {
                effect: format!("Copies {} ({} {}) into the source as {to_rel} and adds a row for {label} to the {section} table, switched on for {}. Nothing is removed.", ctx.show(&loaded), plan.len(), if plan.len() == 1 { "file" } else { "files" }, item.scope_name),
                command: format!("{copy} {} {}\nadd row to {MATRIX_FILE}: | [{label}]({link}) | on for {} |", util::shell_quote(&loaded.to_string_lossy()), util::shell_quote(&ctx.rel(&to_rel).to_string_lossy()), item.scope),
                cwd: Some(ctx.show(&ctx.root)),
                destructive: false,
            };
            if let Some(v) = util::guard(args, &preview) {
                return Ok(v);
            }
            let _ = dir;
            for (src, rel) in &plan {
                let dest = ctx.rel(rel);
                if let Some(parent) = dest.parent() {
                    std::fs::create_dir_all(parent)?;
                }
                std::fs::copy(src, &dest)?;
            }
            util::write_keeping_mode(&matrix_path, change.text.as_bytes())?;
            Ok(util::done(&format!("Adopted {} into the source. Commit it there, then sync.", item.name), None))
        }
        "mcp" | "plugins" => {
            let list = if item.kind == "mcp" { "mcp_servers" } else { "plugins" };
            let name = item.name.split(" (").next().unwrap_or(&item.name).to_string();
            let runtime = if item.loaded.as_ref().map(|p| p.to_string_lossy().contains(".codex")).unwrap_or(false) { "codex" } else { "claude" };
            let entry = json!({
                "name": name,
                "runtimes": [runtime],
                "owner": "operator",
                "wanted": true,
                "description": format!("Adopted {} from {} by MacBolt: it was registered there with no entry here. Installed by its own installer, not rendered by the engine.", chrono::Local::now().format("%Y-%m-%d"), ctx.show(&loaded)),
            });
            let path = files::source_file(ctx, "components.json", false)?;
            let text = std::fs::read_to_string(&path)?;
            let next = insert_component(&text, list, &entry)?;
            let preview = Preview {
                effect: format!("Adds an entry for {name} to the {list} list of components.json, marked wanted. Nothing else in the file changes and nothing is installed or removed."),
                command: format!("append to {list} in {}:\n{}", ctx.show(&path), serde_json::to_string_pretty(&entry)?),
                cwd: Some(ctx.show(&ctx.root)),
                destructive: false,
            };
            if let Some(v) = util::guard(args, &preview) {
                return Ok(v);
            }
            util::write_keeping_mode(&path, next.as_bytes())?;
            Ok(util::done(&format!("Declared {name} in components.json. Commit it there."), None))
        }
        other => bail!("{} items cannot be adopted from here.", inventory::kind_label(other)),
    }
}

/// `drift.resolve {id, how}`: take-source, keep-local or adopt.
pub fn resolve(ctx: &Ctx, args: &Value) -> Result<Value> {
    let id: String = util::arg(args, "id")?;
    let how: String = util::arg(args, "how")?;
    if id.starts_with(PREFIX) {
        bail!("Only Stratarc found this one, so it is settled by hand: its record says what to do.");
    }
    let item = find_item(ctx, &id)?;
    if !item.resolutions.contains(&how.as_str()) {
        bail!("{} cannot be settled that way. Choose one of: {}.", item.name, if item.resolutions.is_empty() { "none (settle it by hand)".to_string() } else { item.resolutions.join(", ") });
    }
    match how.as_str() {
        "take-source" => {
            // The engine is what renders source into a runtime, so taking the source means running it.
            if !needs_full_sync(ctx, &item) {
                let mut a = args.clone();
                a["project"] = json!(item.scope);
                sync::run_project(ctx, &a)
            } else {
                sync::run(ctx, args)
            }
        }
        "keep-local" => {
            let (rel, loaded) = match item.kind.as_str() {
                "agentfile" => (item.source.clone(), item.loaded.clone()),
                kind => {
                    let (_, opt) = opt_of(ctx, &item)?;
                    let d = opt.delivery(&item.scope).ok_or_else(|| anyhow!("That scope no longer holds it."))?;
                    (opt.source.clone(), detail::loaded_file(kind, d))
                }
            };
            let rel = rel.ok_or_else(|| anyhow!("{} has no source file to save to.", item.name))?;
            let loaded = loaded.ok_or_else(|| anyhow!("{} has no loaded file to save.", item.name))?;
            let text = files::read_text(&loaded).ok_or_else(|| anyhow!("{} could not be read as text.", ctx.show(&loaded)))?;
            let extra = if item.kind == "skills" { " Only SKILL.md is saved; the skill's other files stay as they are in source." } else { "" };
            super::save_source(ctx, &rel, &text, args, &format!("Takes the copy loaded from {} and", ctx.show(&loaded)), extra)
        }
        "adopt" => adopt(ctx, &item, args),
        other => bail!("{other} is not a way to settle drift. Use take-source, keep-local or adopt."),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tiers_follow_age_and_count() {
        let p = parse_policy(&json!({"tiers": {"warn": {"minItems": 1, "minAgeDays": 0}, "decide": {"minItems": 3, "minAgeDays": 2}, "block": {"minItems": 6, "minAgeDays": 7}}}));
        assert_eq!(p, Policy::default());
        assert_eq!(item_tier(0.0, &p), "warn");
        assert_eq!(item_tier(2.5, &p), "decide");
        assert_eq!(item_tier(9.0, &p), "block");
        assert_eq!(overall_tier(&[], &p), "ok");
        assert_eq!(overall_tier(&[0.1], &p), "warn");
        assert_eq!(overall_tier(&[3.0, 3.0], &p), "warn");
        assert_eq!(overall_tier(&[3.0, 3.0, 4.0], &p), "decide");
        assert_eq!(overall_tier(&[8.0; 6], &p), "block");
    }

    #[test]
    fn adds_one_component_and_keeps_the_rest_byte_for_byte() {
        let text = "{\n  \"version\": 1,\n  \"mcp_servers\": [\n    {\"name\": \"a\", \"note\": \"has ] and } inside\"},\n    {\"name\": \"b\"}\n  ],\n  \"plugins\": []\n}\n";
        let next = insert_component(text, "mcp_servers", &json!({"name": "c"})).unwrap();
        assert!(next.starts_with("{\n  \"version\": 1,\n  \"mcp_servers\": [\n    {\"name\": \"a\", \"note\": \"has ] and } inside\"},\n    {\"name\": \"b\"},\n    {\"name\":\"c\"}\n  ],"));
        assert!(next.ends_with("\"plugins\": []\n}\n"));
        let next = insert_component(text, "plugins", &json!({"name": "p"})).unwrap();
        let v: Value = serde_json::from_str(&next).unwrap();
        assert_eq!(v["plugins"][0]["name"], "p");
        assert_eq!(v["mcp_servers"].as_array().unwrap().len(), 2);
        assert!(insert_component(text, "nope", &json!({})).is_err());
    }

    #[test]
    fn a_finding_keeps_its_first_day_while_stratarc_has_no_answer() {
        let old: BTreeMap<String, String> = [("rules|a|global", "d1"), ("stratarc|1", "d2")].map(|(k, v)| (k.to_string(), v.to_string())).into();
        let next = seen_next(&old, &["rules|b|global".into()], "now", true);
        assert_eq!(next.iter().map(|(k, v)| (k.as_str(), v.as_str())).collect::<Vec<_>>(), [("rules|b|global", "now"), ("stratarc|1", "d2")]);
        assert_eq!(seen_next(&old, &["stratarc|1".into()], "now", false).len(), 1);
        assert!(seen_next(&old, &[], "now", false).is_empty());
    }

    #[test]
    fn age_is_counted_in_days() {
        let now = chrono::DateTime::parse_from_rfc3339("2026-12-24T12:00:00Z").unwrap().with_timezone(&chrono::Utc);
        assert_eq!(age_days("2026-12-22T12:00:00Z", now), 2.0);
        assert_eq!(age_days("2026-12-24T06:00:00Z", now), 0.3);
        assert_eq!(age_days("", now), 0.0);
    }
}
