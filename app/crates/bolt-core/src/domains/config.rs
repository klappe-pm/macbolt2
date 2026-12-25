//! config and drift: the agent runtime configuration in `~/agent-runtime-config` and how it reaches
//! each runtime and project on this Mac. A port of the Product Workbench's configuration model:
//! options are delivered per scope (Global and each project) by the switches in
//! `projects/roots/control-plane.md`; the flow is edit, Preview sync, Run sync; drift is whatever a
//! runtime loads that differs from the source.

mod agentfiles;
mod create;
mod detail;
mod drift;
mod files;
mod inventory;
mod matrix;
mod sync;

use crate::util::{self, Preview};
use anyhow::{anyhow, bail, Result};
use files::Ctx;
use inventory::Opt;
use matrix::MATRIX_FILE;
use rayon::prelude::*;
use serde_json::{json, Value};

pub fn dispatch(cmd: &str, args: &Value) -> Option<anyhow::Result<Value>> {
    if !cmd.starts_with("config.") && !cmd.starts_with("drift.") {
        return None;
    }
    let known = [
        "config.summary", "config.inventory", "config.get", "config.toggle", "config.create", "config.save", "config.syncPreview", "config.syncRun",
        "config.syncProject", "config.agentFiles", "config.agentFile.get", "config.agentFile.save", "drift.list", "drift.get", "drift.resolve",
    ];
    if !known.contains(&cmd) {
        return None;
    }
    let Some(ctx) = Ctx::find() else { return Some(Ok(with_empty(cmd, files::unavailable()))) };
    Some(run(&ctx, cmd, args))
}

/// The unavailable answer, with the empty lists a screen expects beside it.
fn with_empty(cmd: &str, mut v: Value) -> Value {
    let o = v.as_object_mut().unwrap();
    match cmd {
        "config.inventory" => {
            o.insert("options".into(), json!([]));
            o.insert("scopes".into(), json!([]));
            o.insert("overrideScopes".into(), json!([]));
        }
        "config.summary" => {
            o.insert("kinds".into(), json!([]));
        }
        "config.agentFiles" => {
            o.insert("files".into(), json!([]));
        }
        "drift.list" => {
            o.insert("items".into(), json!([]));
            o.insert("summary".into(), json!([]));
        }
        "config.syncPreview" => {
            o.insert("targets".into(), json!([]));
        }
        _ => {}
    }
    v
}

fn run(ctx: &Ctx, cmd: &str, args: &Value) -> Result<Value> {
    match cmd {
        "config.summary" => summary(ctx),
        "config.inventory" => inventory::inventory(ctx, &util::arg::<String>(args, "kind")?),
        "config.get" => detail::get(ctx, args),
        "config.toggle" => toggle(ctx, args),
        "config.create" => create::create(ctx, args),
        "config.save" => save(ctx, args),
        "config.syncPreview" => sync::preview(ctx),
        "config.syncRun" => sync::run(ctx, args),
        "config.syncProject" => sync::run_project(ctx, args),
        "config.agentFiles" => agentfiles::list_json(ctx),
        "config.agentFile.get" => agentfiles::get(ctx, args),
        "config.agentFile.save" => agent_file_save(ctx, args),
        "drift.list" => drift::list(ctx),
        "drift.get" => drift::get(ctx, args),
        "drift.resolve" => drift::resolve(ctx, args),
        other => Err(anyhow!("unknown command: {other}")),
    }
}

/// `config.summary {}`: counts for the tabs and the "not synced" banner, and the state of the source tree.
fn summary(ctx: &Ctx) -> Result<Value> {
    let snap = ctx.snapshot()?;
    let scopes = files::scopes(ctx, &snap);
    let kinds = ["skills", "rules", "hooks", "mcp", "agents", "plugins", "runtimes", "commands"];
    let mut rows: Vec<Value> = kinds
        .par_iter()
        .map(|kind| {
            let opts = inventory::options(ctx, &snap, &scopes, kind);
            let pending: usize = opts.iter().map(|o| o.deliveries.iter().filter(|d| d.state == inventory::DRIFTED || d.state == inventory::MISSING).count()).sum();
            json!({
                "kind": kind,
                "label": inventory::kind_label(kind),
                "total": opts.iter().filter(|o| o.managed).count(),
                "unmanaged": opts.iter().filter(|o| !o.managed).count(),
                "pending": pending,
            })
        })
        .collect();
    let agent_files = agentfiles::list(ctx)?;
    rows.push(json!({
        "kind": "agentfiles", "label": "Agent file", "total": agent_files.len(),
        "unmanaged": agent_files.iter().filter(|f| f.state == inventory::UNMANAGED).count(),
        "pending": agent_files.iter().filter(|f| f.state == inventory::DRIFTED || f.state == inventory::MISSING).count(),
    }));
    if let Ok(p) = inventory::permissions_inventory(ctx) {
        rows.push(json!({ "kind": "permissions", "label": "Permission", "total": p["options"].as_array().map(|a| a.len()).unwrap_or(0), "unmanaged": 0, "pending": p["pending"] }));
    }
    if let Ok(m) = inventory::models_inventory(ctx) {
        rows.push(json!({ "kind": "models", "label": "Model", "total": m["options"].as_array().map(|a| a.len()).unwrap_or(0), "unmanaged": 0, "pending": 0 }));
    }
    let pending: u64 = rows.iter().map(|r| r["pending"].as_u64().unwrap_or(0)).sum();
    // The source tree itself: edits made here that are not committed yet.
    let (mut branch, mut uncommitted, mut dirty) = (Value::Null, Vec::new(), 0usize);
    if ctx.root.join(".git").exists() && util::has_tool("git") {
        if let Ok(o) = util::run("git", &["status", "--porcelain", "--branch", "--ignore-submodules=dirty"], Some(&ctx.root), 10) {
            for line in o.stdout.lines() {
                if let Some(b) = line.strip_prefix("## ") {
                    branch = json!(b.split("...").next().unwrap_or(b));
                } else if line.len() > 3 {
                    dirty += 1;
                    if uncommitted.len() < 50 {
                        uncommitted.push(json!({ "status": line[..2].trim(), "path": line[3..].to_string() }));
                    }
                }
            }
        }
    }
    let engine = sync::Engine::find(ctx);
    Ok(json!({
        "available": true,
        "sourceRoot": ctx.show(&ctx.root),
        "matrixFile": ctx.show(&ctx.rel(MATRIX_FILE)),
        "kinds": rows,
        "pending": pending,
        "scopes": scopes.len() - 1,
        "checkouts": scopes.iter().filter(|s| s.path.is_some()).count(),
        "branch": branch,
        "uncommitted": dirty,
        "uncommittedFiles": uncommitted,
        "engineAvailable": engine.is_some(),
        "engine": engine.as_ref().map(|e| e.display.clone()),
        "engineFix": if engine.is_none() { sync::engine_missing()["fix"].clone() } else { Value::Null },
    }))
}

/// Switches one option on or off for one scope by editing its cell in the control plane, the way the
/// Workbench does. Shared by `config.toggle` and by adopting a switched-off item from Drift.
pub(crate) fn toggle_cell(ctx: &Ctx, opt: &Opt, scope: &str, on: bool, args: &Value) -> Result<Value> {
    if !opt.managed || opt.section.is_empty() {
        bail!("{} is not in the source, so there is nothing to switch. Adopt it from Drift first.", opt.name);
    }
    let delivery = opt.delivery(scope).ok_or_else(|| anyhow!("{scope} is not a column of the {} table.", opt.section))?;
    if opt.kind == "runtimes" && scope != "global" {
        bail!("The engine reads runtime rows in the Global column only.");
    }
    if !on {
        if let Some(why) = &delivery.locked {
            bail!("{why}");
        }
    }
    let file = ctx.rel(MATRIX_FILE);
    let text = ctx.matrix_text()?;
    let change = matrix::render_change(&text, &opt.section, &opt.option, scope, on)?;
    let scope_name = if scope == "global" { "Global".to_string() } else { scope.to_string() };
    let word = if on { "on" } else { "off" };
    let preview = Preview {
        effect: if change.changed {
            format!("Switches {} {word} for {scope_name} in the source. It reaches {scope_name} at the next sync.", opt.name)
        } else {
            format!("{} is already {word} for {scope_name}. Nothing changes.", opt.name)
        },
        command: format!(
            "edit {} line {}, row {}, column {scope}: {} -> {}",
            ctx.show(&file),
            change.line,
            opt.option,
            if on { "blank" } else { "x" },
            if on { "x" } else { "blank" }
        ),
        cwd: Some(ctx.show(&ctx.root)),
        destructive: false,
    };
    if let Some(mut v) = util::guard(args, &preview) {
        v["before"] = json!(change.before);
        v["after"] = json!(change.after);
        v["file"] = json!(ctx.show(&file));
        return Ok(v);
    }
    if change.changed {
        // Refuse when the file moved under us between reading and writing.
        if ctx.matrix_text()? != text {
            bail!("The control plane changed while saving. Try again.");
        }
        util::write_keeping_mode(&file, change.text.as_bytes())?;
    }
    Ok(util::done(&format!("{} is {word} for {scope_name} in the source. Sync to deliver it.", opt.name), None))
}

/// `config.toggle {kind, id, scope, on}`
fn toggle(ctx: &Ctx, args: &Value) -> Result<Value> {
    let kind: String = util::arg(args, "kind")?;
    let id: String = util::arg(args, "id")?;
    let scope: String = util::arg(args, "scope")?;
    let on: bool = util::arg(args, "on")?;
    if scope != "global" && !files::valid_project_id(&scope) {
        bail!("{scope} is not a scope.");
    }
    let (_, opt) = detail::find_opt(ctx, &kind, &id)?;
    toggle_cell(ctx, &opt, &scope, on, args)
}

/// Overwrites one source file after the Workbench's checks. Shared by every save into the source tree.
pub(crate) fn save_source(ctx: &Ctx, rel: &str, text: &str, args: &Value, lead: &str, tail: &str) -> Result<Value> {
    if files::protected(rel) {
        bail!("{rel} is a global safety source and is protected from direct edits here.");
    }
    let file = files::source_file(ctx, rel, false)?;
    if text.contains('\0') || text.len() as u64 > files::TEXT_LIMIT {
        bail!("The text must be plain text of at most 256 KB.");
    }
    if files::looks_secret(text) {
        bail!("This text looks like it holds a credential, so it was not saved. Keep secrets in the Keychain and refer to them by name.");
    }
    let before = files::read_text(&file).ok_or_else(|| anyhow!("{rel} could not be read as text."))?;
    files::protect_config(rel, &before, text)?;
    let (removed, added) = files::line_delta(&before, text);
    let preview = Preview {
        effect: format!(
            "{} overwrites {} in the source tree (+{added} −{removed} lines). Nothing reaches a runtime until you sync.{tail}",
            if lead.is_empty() { "Saves your edit and" } else { lead },
            ctx.show(&file)
        ),
        command: format!("write {} ({} bytes, +{added} −{removed} lines)", util::shell_quote(&file.to_string_lossy()), text.len()),
        cwd: Some(ctx.show(&ctx.root)),
        destructive: true,
    };
    if let Some(v) = util::guard(args, &preview) {
        return Ok(v);
    }
    if before == text {
        return Ok(util::done("Nothing to save: the text is the same as the source.", None));
    }
    util::write_keeping_mode(&file, text.as_bytes())?;
    Ok(util::done(&format!("Saved {rel}. Sync to deliver it."), None))
}

/// `config.save {kind, id, text, target: "source"}`
fn save(ctx: &Ctx, args: &Value) -> Result<Value> {
    let kind: String = util::arg(args, "kind")?;
    let id: String = util::arg(args, "id")?;
    let text: String = util::arg(args, "text")?;
    let target = util::arg_opt::<String>(args, "target").unwrap_or_else(|| "source".into());
    if target != "source" {
        bail!("Options are saved to their source. A loaded copy is replaced by the next sync.");
    }
    let rel = detail::edit_rel(ctx, &kind, &id)?.ok_or_else(|| anyhow!("{id} has no source file to save to."))?;
    save_source(ctx, &rel, &text, args, "", "")
}

/// `config.agentFile.save {path, text, target}`: to the file's source, or to the file itself when it has none.
fn agent_file_save(ctx: &Ctx, args: &Value) -> Result<Value> {
    let path: String = util::arg(args, "path")?;
    let text: String = util::arg(args, "text")?;
    let f = agentfiles::find(ctx, &path)?;
    let (default_target, locked) = agentfiles::edit_target(&f);
    let target = util::arg_opt::<String>(args, "target").unwrap_or_else(|| default_target.to_string());
    if target == "source" {
        if let Some(why) = locked {
            bail!("{why}");
        }
        let rel = f.source.clone().ok_or_else(|| anyhow!("{} has no source; it is kept by its project. Save it to the file itself.", f.name))?;
        return save_source(ctx, &rel, &text, args, "", " Every instruction file generated from it changes at the next sync.");
    }
    if target != "loaded" {
        bail!("target must be source or loaded.");
    }
    if f.source.is_some() {
        bail!("{} is generated from the source, so an edit here would be overwritten by the next sync. Save it to source instead.", f.name);
    }
    let project = f.project.as_ref().ok_or_else(|| anyhow!("Global instruction files are generated; edit their source."))?;
    if !util::is_known_project(project) || !f.path.starts_with(project) {
        bail!("{} is not inside one of your projects.", ctx.show(&f.path));
    }
    if std::fs::symlink_metadata(&f.path).map(|m| m.file_type().is_symlink()).unwrap_or(true) {
        bail!("{} is a link or is missing, so it is not written here.", ctx.show(&f.path));
    }
    if text.contains('\0') || text.len() as u64 > files::TEXT_LIMIT || files::looks_secret(&text) {
        bail!("The text must be plain text of at most 256 KB with no credentials in it.");
    }
    let before = files::read_text(&f.path).unwrap_or_default();
    let (removed, added) = files::line_delta(&before, &text);
    let preview = Preview {
        effect: format!("Overwrites {} (+{added} −{removed} lines). The project keeps this file itself, so commit it there.", ctx.show(&f.path)),
        command: format!("write {} ({} bytes, +{added} −{removed} lines)", util::shell_quote(&f.path.to_string_lossy()), text.len()),
        cwd: Some(ctx.show(project)),
        destructive: true,
    };
    if let Some(v) = util::guard(args, &preview) {
        return Ok(v);
    }
    util::write_keeping_mode(&f.path, text.as_bytes())?;
    Ok(util::done(&format!("Saved {}.", f.name), None))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::Path;

    
    fn write(path: &Path, text: &str) {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, text).unwrap();
    }

    /// A small source tree and a home with one checkout, all in temp folders.
    fn fixture() -> (tempfile::TempDir, Ctx) {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("source");
        let home = tmp.path().join("home");
        write(&root.join(MATRIX_FILE), matrix::SAMPLE);
        write(&root.join("rules/secrets.md"), "# secrets\n\n## binding\n\nNever print a secret.\n\n## more\n\ndetail\n");
        write(&root.join("rules/shell.md"), "# shell\n\n## binding\n\nQuote paths.\n");
        write(&root.join("skills/handoff/SKILL.md"), "---\nname: handoff\ndescription: Write a handoff note.\n---\n\nBody.\n");
        write(&root.join("skills/handoff/extra.md"), "extra\n");
        write(&root.join("skills/tdd/SKILL.md"), "---\nname: tdd\ndescription: Test first.\n---\n\nRed, green.\n");
        write(&root.join("hooks/guardline-pre-tool-use.sh"), "#!/bin/sh\n# Checks each tool call.\nexit 0\n");
        write(&root.join("hooks/hooks.json"), r#"{"PreToolUse":[{"matcher":"*","hooks":[{"type":"command","command":"$HOME/.claude/hooks/guardline-pre-tool-use.sh"}]}]}"#);
        write(&root.join("permissions.json"), r#"{"defaultMode":"auto","allow":["Read(~/projects/**)"],"deny":["Bash(sudo *)"],"ask":[]}"#);
        write(&root.join("components.json"), "{\n  \"mcp_servers\": [],\n  \"plugins\": []\n}\n");
        write(&root.join("AGENTS.md"), "# Shared\n");
        write(&root.join("projects/roots/alpha/AGENTS.md"), "# Alpha\n");
        // Home: handoff is loaded globally but SKILL.md was edited there; a stray skill is loaded too.
        write(&home.join(".claude/skills/handoff/SKILL.md"), "---\nname: handoff\ndescription: Write a handoff note.\n---\n\nBody, edited locally.\n");
        write(&home.join(".claude/skills/handoff/extra.md"), "extra\n");
        write(&home.join(".claude/skills/stray/SKILL.md"), "---\nname: stray\n---\n\nNot from source.\n");
        // Alpha's checkout: tdd in sync, the shell rule in sync, the secrets rule missing.
        let alpha = home.join("projects/active/alpha");
        write(&alpha.join(".claude/skills/tdd/SKILL.md"), "---\nname: tdd\ndescription: Test first.\n---\n\nRed, green.\n");
        write(&alpha.join(".claude/rules/shell.md"), "# shell\n\n## binding\n\nQuote paths.\n");
        write(&alpha.join("AGENTS.md"), "# Alpha, edited in the checkout\n");
        (tmp, Ctx { root, home })
    }

    #[test]
    fn inventory_reports_state_per_scope() {
        let (_tmp, ctx) = fixture();
        let inv = inventory::inventory(&ctx, "skills").unwrap();
        assert_eq!(inv["available"], true);
        let scopes: Vec<&str> = inv["scopes"].as_array().unwrap().iter().map(|s| s["id"].as_str().unwrap()).collect();
        assert_eq!(scopes, vec!["global", "alpha", "beta"]);
        let opt = |id: &str| inv["options"].as_array().unwrap().iter().find(|o| o["id"] == id).unwrap().clone();
        let handoff = opt("handoff");
        assert_eq!(handoff["description"], "Write a handoff note.");
        assert_eq!(handoff["on"]["global"], true);
        assert_eq!(handoff["states"]["global"], "drifted");
        assert_eq!(handoff["states"]["alpha"], "off");
        assert_eq!(handoff["states"]["beta"], "not checked");
        assert_eq!(handoff["state"], "drifted");
        assert_eq!(handoff["suggested"]["label"], "Compare");
        let tdd = opt("tdd");
        assert_eq!(tdd["states"]["alpha"], "in sync");
        assert_eq!(tdd["state"], "in sync");
        let stray = opt("unmanaged:global:stray");
        assert_eq!(stray["managed"], false);
        assert_eq!(stray["state"], "unmanaged");
        assert_eq!(inv["overrideScopes"], json!(["alpha", "beta"]), "both have a skill switched on");
        assert_eq!(inv["pending"], 1);

        let rules = inventory::inventory(&ctx, "rules").unwrap();
        let secrets = rules["options"].as_array().unwrap().iter().find(|o| o["id"] == "secrets").unwrap();
        assert_eq!(secrets["states"]["alpha"], "missing");
        assert_eq!(secrets["states"]["global"], "missing");
        assert!(secrets["locked"]["alpha"].as_str().unwrap().contains("global rule"));
        let shell = rules["options"].as_array().unwrap().iter().find(|o| o["id"] == "shell").unwrap();
        assert_eq!(shell["states"]["alpha"], "in sync");

        let perms = inventory::inventory(&ctx, "permissions").unwrap();
        assert_eq!(perms["counts"]["deny"], 1);
        assert_eq!(perms["options"][0]["action"], "Always allowed");
        assert_eq!(perms["options"][0]["state"], "missing");
        assert!(inventory::inventory(&ctx, "nonsense").is_err());
    }

    #[test]
    fn creates_each_kind_and_never_replaces_one() {
        let _guard = crate::util::test_lock();
        let (_tmp, ctx) = fixture();
        write(&ctx.rel("rules/tiers.json"), "{\n  \"global\": [\n    \"secrets.md\"\n  ],\n  \"project\": [\n    \"shell.md\"\n  ]\n}\n");
        let skill = json!({ "kind": "skills", "name": "notes", "description": "Write \"release\" notes: short.", "scope": "alpha" });
        assert!(create::create(&ctx, &skill).unwrap()["preview"].is_object());
        assert!(!ctx.rel("skills/notes").exists());
        let go = |v: &Value| { let mut v = v.clone(); v["confirm"] = json!(true); create::create(&ctx, &v) };
        assert_eq!(go(&skill).unwrap()["id"], "notes");
        let inv = inventory::inventory(&ctx, "skills").unwrap();
        let o = inv["options"].as_array().unwrap().iter().find(|o| o["id"] == "notes").unwrap().clone();
        assert_eq!((o["on"]["alpha"].clone(), o["on"]["global"].clone()), (json!(true), json!(false)));
        assert!(go(&skill).unwrap_err().to_string().contains("already exists"));

        go(&json!({ "kind": "rules", "name": "plain-words", "description": "Use plain words." })).unwrap();
        assert!(std::fs::read_to_string(ctx.rel("rules/tiers.json")).unwrap().contains("\"shell.md\",\n    \"plain-words.md\""));

        let hook = json!({ "kind": "hooks", "name": "check", "description": "Checks a call.", "event": "PreToolUse", "matcher": "Bash" });
        assert_eq!(go(&hook).unwrap()["id"], "check-pre-tool-use");
        let doc: Value = serde_json::from_str(&std::fs::read_to_string(ctx.rel("hooks/hooks.json")).unwrap()).unwrap();
        assert_eq!(doc["PreToolUse"].as_array().unwrap().len(), 2);
        assert_eq!(doc["PreToolUse"][1]["matcher"], "Bash");
        for bad in ["../x", "Has Space", "a/b", ""] {
            assert!(go(&json!({ "kind": "skills", "name": bad, "description": "x" })).is_err(), "{bad}");
        }
    }

    #[test]
    fn toggle_previews_then_edits_only_when_confirmed() {
        let _guard = crate::util::test_lock();
        let (_tmp, ctx) = fixture();
        let file = ctx.rel(MATRIX_FILE);
        let args = json!({ "kind": "skills", "id": "tdd", "scope": "beta", "on": true });
        // No confirm: a preview with the exact edit, and the file is untouched.
        let v = toggle(&ctx, &args).unwrap();
        assert_eq!(v["preview"]["destructive"], false);
        assert!(v["preview"]["command"].as_str().unwrap().contains("row skill:tdd, column beta: blank -> x"));
        assert!(v["after"].as_str().unwrap().ends_with("|  | x | x |"));
        assert_eq!(std::fs::read_to_string(&file).unwrap(), matrix::SAMPLE);
        // Confirmed under BOLT_DRY_RUN: still only a preview.
        std::env::set_var("BOLT_DRY_RUN", "1");
        let mut confirmed = args.clone();
        confirmed["confirm"] = json!(true);
        let v = toggle(&ctx, &confirmed).unwrap();
        assert_eq!(v["dryRun"], true);
        assert_eq!(std::fs::read_to_string(&file).unwrap(), matrix::SAMPLE);
        std::env::remove_var("BOLT_DRY_RUN");
        // Confirmed for real, against the temp tree: one cell changes.
        let v = toggle(&ctx, &confirmed).unwrap();
        assert_eq!(v["done"], true);
        let after = std::fs::read_to_string(&file).unwrap();
        assert_ne!(after, matrix::SAMPLE);
        assert!(matrix::snapshot(&after).unwrap().sections.iter().find(|s| s.id == "skills").unwrap().rows[1].on("beta"));
        // Mandatory and unknown switches are refused before any preview.
        assert!(toggle(&ctx, &json!({ "kind": "rules", "id": "secrets", "scope": "alpha", "on": false })).is_err());
        assert!(toggle(&ctx, &json!({ "kind": "skills", "id": "tdd", "scope": "../x", "on": true })).is_err());
        assert!(toggle(&ctx, &json!({ "kind": "skills", "id": "unmanaged:global:stray", "scope": "global", "on": true })).is_err());
    }

    #[test]
    fn save_is_destructive_validated_and_guarded() {
        let _guard = crate::util::test_lock();
        std::env::remove_var("BOLT_DRY_RUN");
        let (_tmp, ctx) = fixture();
        let file = ctx.rel("skills/tdd/SKILL.md");
        let before = std::fs::read_to_string(&file).unwrap();
        let args = json!({ "kind": "skills", "id": "tdd", "text": "---\nname: tdd\n---\n\nNew body.\n", "target": "source" });
        let v = save(&ctx, &args).unwrap();
        assert_eq!(v["preview"]["destructive"], true);
        assert!(v["preview"]["command"].as_str().unwrap().starts_with("write "));
        assert_eq!(std::fs::read_to_string(&file).unwrap(), before);
        let mut confirmed = args.clone();
        confirmed["confirm"] = json!(true);
        assert_eq!(save(&ctx, &confirmed).unwrap()["done"], true);
        assert!(std::fs::read_to_string(&file).unwrap().contains("New body."));
        // Paths outside the source, protected files, credentials and weakened permissions are refused.
        assert!(save(&ctx, &json!({ "kind": "file", "id": "../outside.md", "text": "x", "confirm": true })).is_err());
        assert!(save(&ctx, &json!({ "kind": "file", "id": "AGENTS.md", "text": "x", "confirm": true })).is_err());
        assert!(save(&ctx, &json!({ "kind": "file", "id": "rules/shell.md", "text": "token = \"abcdefghijklmnop1234\"", "confirm": true })).is_err());
        assert!(save(&ctx, &json!({ "kind": "permissions", "id": "deny:Bash(sudo *)", "text": r#"{"defaultMode":"auto","allow":["Read(~/projects/**)"],"deny":[],"ask":[]}"#, "confirm": true })).is_err());
        assert!(save(&ctx, &json!({ "kind": "skills", "id": "tdd", "text": "x", "target": "loaded", "confirm": true })).is_err());
        assert_eq!(std::fs::read_to_string(ctx.rel("AGENTS.md")).unwrap(), "# Shared\n");
    }

    #[test]
    fn drift_lists_and_settles_items() {
        let _guard = crate::util::test_lock();
        std::env::remove_var("BOLT_DRY_RUN");
        let (tmp, ctx) = fixture();
        std::env::set_var("BOLT_DATA_DIR", tmp.path().join("data"));
        let list = drift::list(&ctx).unwrap();
        let ids: Vec<&str> = list["items"].as_array().unwrap().iter().map(|i| i["id"].as_str().unwrap()).collect();
        assert!(ids.contains(&"skills|handoff|global"));
        assert!(ids.contains(&"skills|unmanaged:global:stray|global"));
        assert!(ids.contains(&"rules|secrets|alpha"));
        assert!(ids.contains(&"permissions|deny|global"));
        assert!(ids.iter().any(|i| i.starts_with("agentfile|") && i.ends_with("AGENTS.md|alpha")));
        assert_eq!(list["tier"], "warn");
        // Every row that offers to compare leads to an item Drift lists.
        for kind in inventory::KINDS {
            // The fixture has no model catalog.
            let Ok(rows) = run(&ctx, "config.inventory", &json!({ "kind": kind })) else { continue };
            for to in rows["options"].as_array().into_iter().flatten().filter_map(|o| o["suggested"]["to"].as_str()).filter_map(|t| t.strip_prefix("/drift/")) {
                assert!(ids.iter().any(|i| inventory::urlencode(i) == to), "{kind}: {to}");
            }
        }
        let item = |id: &str| list["items"].as_array().unwrap().iter().find(|i| i["id"] == id).unwrap().clone();
        assert_eq!(item("skills|handoff|global")["state"], "drifted");
        assert_eq!(item("skills|handoff|global")["differs"], "1 of 2 files");
        assert_eq!(item("skills|handoff|global")["tier"], "warn");
        assert_eq!(item("rules|secrets|alpha")["resolutions"][0]["how"], "take-source");
        assert!(tmp.path().join("data/config-drift-first-seen.json").is_file());

        let got = drift::get(&ctx, &json!({ "id": "skills|handoff|global" })).unwrap();
        assert!(got["left"].as_str().unwrap().contains("edited locally"));
        assert!(got["right"].as_str().unwrap().ends_with("Body.\n"));
        assert_eq!(got["files"].as_array().unwrap().len(), 2);

        // keep-local overwrites the source: preview first, write only when confirmed.
        let keep = json!({ "id": "skills|handoff|global", "how": "keep-local" });
        let v = drift::resolve(&ctx, &keep).unwrap();
        assert_eq!(v["preview"]["destructive"], true);
        assert!(std::fs::read_to_string(ctx.rel("skills/handoff/SKILL.md")).unwrap().ends_with("Body.\n"));
        let mut confirmed = keep.clone();
        confirmed["confirm"] = json!(true);
        assert_eq!(drift::resolve(&ctx, &confirmed).unwrap()["done"], true);
        assert!(std::fs::read_to_string(ctx.rel("skills/handoff/SKILL.md")).unwrap().contains("edited locally"));

        // adopt copies the stray skill into the source and adds its row.
        let adopt = json!({ "id": "skills|unmanaged:global:stray|global", "how": "adopt" });
        let v = drift::resolve(&ctx, &adopt).unwrap();
        assert_eq!(v["preview"]["destructive"], false);
        assert!(!ctx.rel("skills/stray").exists());
        let mut confirmed = adopt.clone();
        confirmed["confirm"] = json!(true);
        assert_eq!(drift::resolve(&ctx, &confirmed).unwrap()["done"], true);
        assert!(ctx.rel("skills/stray/SKILL.md").is_file());
        let snap = ctx.snapshot().unwrap();
        assert!(snap.sections.iter().find(|s| s.id == "skills").unwrap().rows.iter().any(|r| r.option == "skill:stray" && r.on("global")));

        // A way an item does not offer, and an unknown id, are refused.
        assert!(drift::resolve(&ctx, &json!({ "id": "rules|secrets|alpha", "how": "keep-local", "confirm": true })).is_err());
        assert!(drift::resolve(&ctx, &json!({ "id": "skills|nope|global", "how": "adopt", "confirm": true })).is_err());
        std::env::remove_var("BOLT_DATA_DIR");
    }

    #[test]
    fn agent_files_are_listed_and_saved_to_their_source() {
        let _guard = crate::util::test_lock();
        std::env::remove_var("BOLT_DRY_RUN");
        let (_tmp, ctx) = fixture();
        let list = agentfiles::list_json(&ctx).unwrap();
        let rows = list["files"].as_array().unwrap();
        let alpha = rows.iter().find(|f| f["scope"] == "alpha" && f["name"] == "AGENTS.md").unwrap();
        assert_eq!(alpha["state"], "drifted");
        assert_eq!(alpha["sourceRel"], "projects/roots/alpha/AGENTS.md");
        assert!(rows.iter().any(|f| f["scope"] == "alpha" && f["name"] == "CLAUDE.md" && f["state"] == "missing"));
        assert!(rows.iter().any(|f| f["scope"] == "global" && f["name"] == "CLAUDE.md" && f["state"] == "missing"));
        let path = alpha["id"].as_str().unwrap().to_string();
        let got = agentfiles::get(&ctx, &json!({ "path": path })).unwrap();
        assert_eq!(got["edit"]["target"], "source");
        assert_eq!(got["sourceText"], "# Alpha\n");
        assert!(got["loadedText"].as_str().unwrap().contains("edited in the checkout"));
        let v = agent_file_save(&ctx, &json!({ "path": path, "text": "# Alpha, new\n" })).unwrap();
        assert_eq!(v["preview"]["destructive"], true);
        assert_eq!(std::fs::read_to_string(ctx.rel("projects/roots/alpha/AGENTS.md")).unwrap(), "# Alpha\n");
        // A generated file cannot be saved in place, and an unlisted path is refused.
        assert!(agent_file_save(&ctx, &json!({ "path": path, "text": "x", "target": "loaded", "confirm": true })).is_err());
        assert!(agent_file_save(&ctx, &json!({ "path": "/etc/hosts", "text": "x", "confirm": true })).is_err());
        assert!(agentfiles::get(&ctx, &json!({ "path": "/etc/hosts" })).is_err());
    }

    #[test]
    fn detail_gives_both_texts_and_where_it_is_delivered() {
        let (_tmp, ctx) = fixture();
        let d = detail::get(&ctx, &json!({ "kind": "skills", "id": "handoff" })).unwrap();
        assert_eq!(d["diff"]["scope"], "global");
        assert!(d["diff"]["left"].as_str().unwrap().contains("edited locally"));
        assert_eq!(d["edit"]["rel"], "skills/handoff/SKILL.md");
        assert_eq!(d["edit"]["editable"], true);
        assert_eq!(d["deliveries"].as_array().unwrap().len(), 3);
        assert_eq!(d["files"].as_array().unwrap().len(), 2);
        let f = detail::get(&ctx, &json!({ "kind": "file", "id": "AGENTS.md" })).unwrap();
        assert_eq!(f["edit"]["editable"], false);
        assert!(detail::get(&ctx, &json!({ "kind": "file", "id": "../x" })).is_err());
        let p = detail::get(&ctx, &json!({ "kind": "permissions", "id": "deny:Bash(sudo *)" })).unwrap();
        assert_eq!(p["fields"][1]["value"], "Always blocked");
    }

    #[test]
    fn unknown_commands_are_not_ours() {
        assert!(dispatch("running.list", &json!({})).is_none());
        assert!(dispatch("config.nope", &json!({})).is_none());
    }
}
