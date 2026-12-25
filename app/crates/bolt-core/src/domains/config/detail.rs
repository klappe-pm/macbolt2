//! `config.get`: everything about one option: its fields, the loaded text beside the source text,
//! where it is delivered, the file an edit saves to, and its history.

use super::files::{self, Ctx, Scope};
use super::inventory::{self, Delivery, Opt, DRIFTED, IN_SYNC};
use super::matrix::MATRIX_FILE;
use crate::util;
use anyhow::{anyhow, bail, Result};
use serde_json::{json, Value};
use std::path::PathBuf;

pub fn find_opt(ctx: &Ctx, kind: &str, id: &str) -> Result<(Vec<Scope>, Opt)> {
    if !inventory::KINDS.contains(&kind) || kind == "permissions" || kind == "models" {
        bail!("{kind} options are not held in the delivery matrix.");
    }
    let snap = ctx.snapshot()?;
    let scopes = files::scopes(ctx, &snap);
    let opt = inventory::options(ctx, &snap, &scopes, kind).into_iter().find(|o| o.id == id).ok_or_else(|| anyhow!("There is no {} named {id}.", inventory::kind_label(kind).to_lowercase()))?;
    Ok((scopes, opt))
}

/// The source file an edit of this option is saved to, relative to the source root.
pub fn edit_rel(ctx: &Ctx, kind: &str, id: &str) -> Result<Option<String>> {
    Ok(match kind {
        "file" => Some(id.to_string()),
        "permissions" => Some("permissions.json".into()),
        "models" => {
            let provider = id.split('/').next().unwrap_or("");
            if provider.is_empty() || !provider.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
                bail!("{id} is not a model in the catalog.");
            }
            Some(format!("models/{provider}.json"))
        }
        "mcp" | "plugins" => Some("components.json".into()),
        "runtimes" => Some("stratarc.toml".into()),
        _ => {
            let opt = find_opt(ctx, kind, id)?.1;
            // A "project:" row stands for a group of per project files, not one file to edit.
            opt.source.filter(|_| !opt.option.starts_with("project:"))
        }
    })
}

fn edit_block(ctx: &Ctx, rel: Option<&str>) -> Value {
    let Some(rel) = rel else { return Value::Null };
    if !files::approved(rel) {
        return json!({ "rel": rel, "path": ctx.show(&ctx.rel(rel)), "text": null, "editable": false, "reason": "This path is not a configuration source MacBolt edits.", "language": files::language_of(rel) });
    }
    let path = ctx.rel(rel);
    let (text, note) = files::shown_text(&path);
    let reason = if files::protected(rel) {
        Some("A global safety source. It is protected from direct edits here; change it through its usual review.".to_string())
    } else if text.is_none() {
        Some(note.clone().unwrap_or_else(|| "The source file does not exist.".into()))
    } else {
        None
    };
    json!({
        "rel": rel,
        "path": ctx.show(&path),
        "text": text,
        "editable": reason.is_none(),
        "reason": reason,
        "language": files::language_of(rel),
        "lines": text.as_ref().map(|t| t.lines().count()),
        "modified": files::modified_iso(&path),
        // Sent back with a save, so the core can tell when the file changed on disk in between.
        "etag": text.as_ref().and(files::etag_of(&path)),
    })
}

fn loaded_text_path(kind: &str, d: &Delivery) -> Option<PathBuf> {
    let p = d.loaded.as_ref()?;
    match kind {
        "skills" => Some(p.join("SKILL.md")),
        "rules" | "hooks" | "agents" | "commands" | "instructions" => Some(p.clone()),
        _ => None,
    }
}

/// The source file one delivery is generated from. A project's own instruction file comes from its root.
fn source_for(ctx: &Ctx, opt: &Opt, d: &Delivery) -> Option<PathBuf> {
    if opt.option == "project:AGENTS.md" && d.scope != "global" {
        return Some(ctx.rel(&format!("projects/roots/{}/AGENTS.md", d.scope)));
    }
    opt.source.as_ref().map(|s| ctx.rel(s))
}

/// The digest section of one rule inside a rendered instruction file.
fn digest_section(text: &str, name: &str) -> Option<String> {
    let at = text.find(&format!("### {name}\n"))?;
    let rest = &text[at..];
    let end = rest[4..].find("\n### ").map(|e| e + 4).or_else(|| rest.find("\n<!-- END")).unwrap_or(rest.len());
    Some(rest[..end].trim().to_string())
}

fn delivery_json(ctx: &Ctx, opt: &Opt, scopes: &[Scope], d: &Delivery) -> Value {
    let scope = scopes.iter().find(|s| s.id == d.scope);
    json!({
        "scope": d.scope,
        "name": scope.map(|s| s.name.clone()).unwrap_or_else(|| d.scope.clone()),
        "project": scope.and_then(|s| s.path.as_ref()).map(|p| p.to_string_lossy().to_string()),
        "status": scope.map(|s| s.status.clone()),
        "on": d.on,
        "state": d.state,
        "detail": d.detail,
        "differs": d.differs,
        "loaded": d.loaded.as_ref().map(|p| ctx.show(p)),
        "locked": d.locked,
        "driftId": matches!(d.state, "drifted" | "missing" | "unmanaged").then(|| inventory::delivery_drift_id(opt, d)),
    })
}

fn field(name: &str, value: impl Into<Value>, source: &str) -> Value {
    json!({ "field": name, "value": value.into(), "source": source })
}

fn option_detail(ctx: &Ctx, kind: &str, id: &str, want_scope: Option<String>) -> Result<Value> {
    let (scopes, opt) = find_opt(ctx, kind, id)?;
    let dates = files::last_changed(ctx);
    let base = inventory::opt_json(ctx, &opt, &dates);
    let rel = match kind {
        "mcp" | "plugins" if opt.managed => Some("components.json".to_string()),
        "runtimes" => Some("stratarc.toml".to_string()),
        _ => opt.source.clone().filter(|_| !opt.option.starts_with("project:")),
    };
    // Which scope's loaded copy to put beside the source.
    let has_text = |d: &&Delivery| loaded_text_path(kind, d).map(|p| p.is_file()).unwrap_or(false);
    let chosen = want_scope
        .as_deref()
        .and_then(|s| opt.delivery(s))
        .or_else(|| opt.deliveries.iter().find(|d| d.state == DRIFTED && has_text(d)))
        .or_else(|| opt.delivery("global").filter(has_text))
        .or_else(|| opt.deliveries.iter().find(|d| d.state == IN_SYNC && has_text(d)))
        .or_else(|| opt.deliveries.iter().find(has_text));
    let source_path = opt.source.as_ref().map(|s| ctx.rel(s));
    let chosen_source = chosen.and_then(|d| source_for(ctx, &opt, d));
    let mut diff = Value::Null;
    if let (Some(d), Some(src)) = (chosen, chosen_source.as_ref()) {
        let scope_name = scopes.iter().find(|s| s.id == d.scope).map(|s| s.name.clone()).unwrap_or_default();
        let digest = kind == "rules" && d.scope == "global" && d.loaded.as_ref().map(|p| p.ends_with("CLAUDE.md")).unwrap_or(false);
        let (left, left_note) = if digest {
            (d.loaded.as_ref().and_then(|p| files::read_text(p)).and_then(|t| digest_section(&t, &opt.name)), None)
        } else {
            loaded_text_path(kind, d).map(|p| files::shown_text(&p)).unwrap_or((None, None))
        };
        let (right, right_note) = if digest {
            (files::read_text(src).map(|t| format!("### {}\n\n{}", opt.name, inventory::rule_binding(&t))), None)
        } else if kind == "rules" {
            let (t, n) = files::shown_text(src);
            (t.map(|t| inventory::rule_head(&t)), n)
        } else {
            files::shown_text(src)
        };
        if left.is_some() || right.is_some() {
            diff = json!({
                "scope": d.scope,
                "left": left.unwrap_or_default(),
                "right": right.unwrap_or_default(),
                "leftLabel": format!("Loaded, {scope_name}: {}", loaded_text_path(kind, d).or(d.loaded.clone()).map(|p| ctx.show(&p)).unwrap_or_default()),
                "rightLabel": format!("Source: {}", ctx.show(src)),
                "language": files::language_of(opt.source.as_deref().unwrap_or("")),
                "note": left_note.or(right_note).or_else(|| digest.then(|| "A global rule reaches the runtime as its digest inside the instruction file, so the digest is compared with the rule's binding section.".to_string())).or_else(|| (kind == "rules").then(|| "A project receives a rule as its binding section plus a pointer to the full rule, so the source is shown up to the end of that section.".to_string())),
                "same": d.state == IN_SYNC,
            });
        }
    }
    // For options declared as an entry in a shared file, show the entry itself.
    let mut snippet = Value::Null;
    if matches!(kind, "mcp" | "plugins") && opt.managed {
        let comps: Value = util::read_json(&ctx.rel("components.json")).unwrap_or(json!({}));
        let list = if kind == "mcp" { "mcp_servers" } else { "plugins" };
        if let Some(e) = comps.get(list).and_then(|l| l.as_array()).and_then(|l| l.iter().find(|e| e.get("name").and_then(|n| n.as_str()).map(|n| n.eq_ignore_ascii_case(&opt.name)).unwrap_or(false))) {
            let text = serde_json::to_string_pretty(e).unwrap_or_default();
            if !files::looks_secret(&text) {
                snippet = json!({ "label": format!("Its entry in components.json ({list})"), "text": text, "language": "json" });
            }
        }
    }
    if kind == "runtimes" {
        if let Some(t) = std::fs::read_to_string(ctx.rel("stratarc.toml")).ok().and_then(|s| s.parse::<toml::Value>().ok()).and_then(|t| t.get("runtimes").and_then(|r| r.get(&opt.name)).cloned()) {
            snippet = json!({ "label": format!("[runtimes.{}] in stratarc.toml", opt.name), "text": toml::to_string(&t).unwrap_or_default(), "language": "text" });
        }
    }
    let history_path = match kind {
        "skills" => opt.source.as_ref().and_then(|s| s.rsplit_once('/').map(|(dir, _)| dir.to_string())),
        _ => opt.source.clone(),
    };
    // Options declared inside a shared file get that file's history.
    let history = match (&history_path, &rel, opt.managed) {
        (_, Some(shared), true) if matches!(kind, "mcp" | "plugins" | "runtimes") => files::history(&ctx.root, shared),
        (Some(p), _, true) => files::history(&ctx.root, p),
        _ => vec![],
    };
    let mut fields = vec![
        field("Kind", inventory::kind_label(kind), ""),
        field("State", opt.state(), ""),
        field("Source", opt.source.as_ref().map(|s| ctx.show(&ctx.rel(s))).unwrap_or_else(|| "Not in source".into()), opt.source.as_deref().unwrap_or("")),
    ];
    if opt.managed {
        fields.push(field("Delivery", format!("On in {} of {} scopes", opt.deliveries.iter().filter(|d| d.on).count(), opt.deliveries.len()), MATRIX_FILE));
    }
    // A hook's event comes from hooks.json below; its group would say the same thing twice.
    if !opt.group.is_empty() && kind != "hooks" {
        fields.push(field(match kind { "rules" => "Tier", "mcp" | "plugins" => "Owner", _ => "Group" }, opt.group.clone(), match kind { "rules" => "rules/tiers.json", "mcp" | "plugins" => "components.json", _ => MATRIX_FILE }));
    }
    for (k, v) in &opt.extra {
        let label = match k.as_str() {
            "files" => "Files",
            "model" => "Model",
            "tools" => "Tools",
            "argument_hint" => "Argument hint",
            "disable_model_invocation" => "Only when asked for",
            "matcher" => "Matches tools",
            "timeoutSeconds" => "Timeout, seconds",
            "event" => "Runs at",
            "registeredInSource" => "Registered in hooks.json",
            "registeredHere" => "Registered in ~/.claude/settings.json",
            "registeredInProjects" => "Registered by projects",
            "scriptDeployed" => "Script in ~/.claude/hooks",
            "deploymentLabel" => "Deployment",
            "blocks" => "Can block a tool call",
            "blocksNote" => "Blocks",
            "doc" => "Documented in",
            "writesCount" => "Writes, documented paths",
            "workerSkip" => "In beads worker sessions",
            "wanted" => "Wanted",
            "runtimes" => "Runtimes",
            "declared" => "Declared in components.json",
            "target" => "Renders into",
            "engineEnabled" => "Enabled in stratarc.toml",
            "command" => "Command",
            "installed" => "Command installed",
            "adapter" => "Source adapter",
            "retired" => "Retired",
            _ => continue,
        };
        if !v.is_null() && v.as_str() != Some("") {
            if k == "registeredInProjects" && v.as_array().map(|a| a.is_empty()).unwrap_or(false) {
                continue;
            }
            // A hook this Mac or a project registers outside the source has its facts in that settings file.
            let settings = opt.extra.get("settingsFile").and_then(|v| v.as_str()).unwrap_or("~/.claude/settings.json");
            let script_here = format!("~/.claude/hooks/{}", opt.source.as_deref().and_then(|s| s.rsplit('/').next()).unwrap_or(""));
            let source = match k.as_str() {
                "event" | "matcher" | "timeoutSeconds" | "deploymentLabel" if !opt.managed => settings,
                "event" | "matcher" | "timeoutSeconds" | "registeredInSource" => "hooks/hooks.json",
                "registeredHere" => "~/.claude/settings.json",
                // Each project's own .claude/settings*.json; no one file to open from here.
                "registeredInProjects" => "",
                // The deployed script is the source of a Yes; a No has no file to open.
                "scriptDeployed" => if v == &json!(true) { script_here.as_str() } else { "" },
                "deploymentLabel" => "hooks/hooks.json",
                "blocks" | "blocksNote" => "docs/hooks/README.md",
                "doc" => v.as_str().unwrap_or(""),
                "writesCount" => opt.extra.get("doc").and_then(|d| d.as_str()).or(opt.source.as_deref()).unwrap_or(""),
                // The script is where the skip is decided; the line is in the value, since a source opens the file only.
                "workerSkip" => opt.source.as_deref().unwrap_or(""),
                "wanted" | "runtimes" | "declared" => "components.json",
                "target" | "engineEnabled" => "stratarc.toml",
                _ => opt.source.as_deref().unwrap_or(""),
            };
            let shown = if k == "workerSkip" {
                let at = opt.extra.get("workerSkipAt").and_then(|a| a.as_str()).and_then(|a| a.rsplit(':').next()).map(|n| format!(" (line {n})")).unwrap_or_default();
                if v == &json!(true) {
                    json!(format!("Skipped when BEADS_WORKER is set in a linked worktree{at}"))
                } else {
                    json!("Runs: its script does not check BEADS_WORKER")
                }
            } else if k == "writesCount" {
                match (v.as_u64(), opt.extra.get("writesKnown").and_then(|w| w.as_bool())) {
                    // The page was read and no sentence with a writing word named a path; that is not proof it writes nothing.
                    (Some(0), Some(true)) => json!("No write found on its page"),
                    (_, Some(false)) => json!("Not documented"),
                    (Some(n), _) => json!(format!("{n} {}", if n == 1 { "path" } else { "paths" })),
                    _ => v.clone(),
                }
            } else {
                v.clone()
            };
            fields.push(field(label, shown, source));
        }
    }
    let files_list: Vec<Value> = if kind == "skills" {
        let src_dir = source_path.as_ref().and_then(|p| p.parent().map(|p| p.to_path_buf()));
        let loaded_dir = chosen.and_then(|d| d.loaded.clone());
        src_dir
            .map(|dir| {
                inventory::tree_files(&dir)
                    .into_iter()
                    .map(|f| {
                        let state = match &loaded_dir {
                            Some(l) if !l.join(&f).exists() => "missing",
                            Some(l) if std::fs::read(l.join(&f)).ok() == std::fs::read(dir.join(&f)).ok() => "in sync",
                            Some(_) => "drifted",
                            None => "not checked",
                        };
                        json!({ "path": f, "size": std::fs::metadata(dir.join(&f)).map(|m| m.len()).ok(), "state": state, "rel": format!("{}/{}", history_path.clone().unwrap_or_default(), f) })
                    })
                    .collect()
            })
            .unwrap_or_default()
    } else {
        vec![]
    };
    let mut out = base;
    let o = out.as_object_mut().unwrap();
    o.insert("available".into(), json!(true));
    o.insert("label".into(), json!(inventory::kind_label(kind)));
    o.insert("fields".into(), json!(fields));
    o.insert("diff".into(), diff);
    o.insert("snippet".into(), snippet);
    o.insert("edit".into(), edit_block(ctx, rel.as_deref()));
    o.insert("deliveries".into(), json!(opt.deliveries.iter().map(|d| delivery_json(ctx, &opt, &scopes, d)).collect::<Vec<_>>()));
    o.insert("files".into(), json!(files_list));
    o.insert("history".into(), files::history_json(&history));
    o.insert("matrixFile".into(), json!(ctx.show(&ctx.rel(MATRIX_FILE))));
    Ok(out)
}

fn file_detail(ctx: &Ctx, rel: &str) -> Result<Value> {
    let path = files::source_file(ctx, rel, false)?;
    let history = files::history(&ctx.root, rel);
    Ok(json!({
        "available": true, "kind": "file", "id": rel, "name": rel, "label": "Source file", "state": "in sync", "managed": true,
        "description": "A file of the source tree. Saving changes the source; nothing reaches a runtime until you sync.",
        "fields": [
            field("Kind", "Source file", ""),
            field("Path", ctx.show(&path), rel),
            // Null when the file is not on disk, so the page says so instead of showing 0 bytes.
            field("Size", std::fs::metadata(&path).map(|m| m.len()).ok(), rel),
            field("Changed", files::modified_iso(&path), rel),
        ],
        "diff": null, "snippet": null,
        "edit": edit_block(ctx, Some(rel)),
        "deliveries": [], "files": [],
        "history": files::history_json(&history),
        "source": ctx.show(&path), "sourceRel": rel,
    }))
}

fn pretty_lists(v: Option<&Value>) -> String {
    let list = |k: &str| v.and_then(|x| x.get(k)).cloned().filter(|x| x.is_array()).unwrap_or(json!([]));
    let clean = |x: Value| Value::Array(x.as_array().into_iter().flatten().filter_map(|s| s.as_str()).map(|s| json!(files::clean(s))).collect());
    serde_json::to_string_pretty(&json!({ "allow": clean(list("allow")), "ask": clean(list("ask")), "deny": clean(list("deny")) })).unwrap_or_default()
}

fn permission_detail(ctx: &Ctx, id: &str) -> Result<Value> {
    let inv = inventory::permissions_inventory(ctx)?;
    let rule = inv["options"].as_array().into_iter().flatten().find(|r| r["id"] == id).cloned().ok_or_else(|| anyhow!("That permission rule is not in permissions.json or in ~/.claude/settings.json."))?;
    let source: Value = util::read_json(&ctx.rel("permissions.json"))?;
    let reg = inventory::registered(ctx, "permissions");
    let history = files::history(&ctx.root, "permissions.json");
    let (left, right) = (pretty_lists(reg.permissions.as_ref()), pretty_lists(Some(&source)));
    Ok(json!({
        "available": true, "kind": "permissions", "id": id, "name": rule["rule"], "label": "Permission",
        "state": rule["state"], "managed": rule["managed"],
        "description": format!("{}: {}.", rule["action"].as_str().unwrap_or(""), rule["does"].as_str().unwrap_or("").to_lowercase()),
        "fields": [
            field("Rule", rule["rule"].clone(), "permissions.json"),
            field("Action", rule["action"].clone(), "permissions.json"),
            field("Does", rule["does"].clone(), ""),
            field("Tool", rule["tool"].clone(), ""),
            field("Scope", "Global", ""),
            field("State", rule["state"].clone(), "~/.claude/settings.json"),
            field("Declared in", rule["source"].clone(), ""),
        ],
        "diff": {
            "scope": "global",
            "same": left == right,
            "left": left,
            "right": right,
            "leftLabel": "Loaded: ~/.claude/settings.json (permissions)",
            "rightLabel": format!("Source: {}", ctx.show(&ctx.rel("permissions.json"))),
            "language": "json",
            "note": if reg.permissions.is_none() { Some("Claude Code has no permissions block loaded, so every source rule is missing until you sync.") } else { None },
        },
        "snippet": null,
        "edit": edit_block(ctx, Some("permissions.json")),
        "editNote": if rule["managed"] == false {
            "This rule is loaded from ~/.claude/settings.json and is not in permissions.json. MacBolt has no step that adopts a permission rule: add it to the Always Blocked or Asks First list here if it belongs in the source, or remove it from the settings file by hand."
        } else {
            "Here you can only add Always Blocked and Asks First entries. Existing protections and settings must stay as they are."
        },
        "deliveries": [], "files": [],
        "history": files::history_json(&history),
        "source": ctx.show(&ctx.rel("permissions.json")), "sourceRel": "permissions.json",
        "suggested": rule["suggested"],
    }))
}

fn model_detail(ctx: &Ctx, id: &str) -> Result<Value> {
    let index: Value = util::read_json(&ctx.rel("models/index.json"))?;
    let m = index.get("models").and_then(|m| m.get(id)).ok_or_else(|| anyhow!("{id} is not in models/index.json."))?;
    let rel = edit_rel(ctx, "models", id)?.unwrap_or_default();
    let s = |k: &str| m.get(k).cloned().unwrap_or(Value::Null);
    let join = |k: &str| m.get(k).and_then(|v| v.as_array()).map(|a| a.iter().filter_map(|x| x.as_str()).collect::<Vec<_>>().join(", ")).unwrap_or_default();
    let history = files::history(&ctx.root, &rel);
    let fields: Vec<Value> = vec![
        field("Kind", "Model", ""),
        field("Provider", s("provider"), &rel),
        field("Model id", s("model_id"), &rel),
        field("Family", s("family"), &rel),
        field("Status", s("status"), &rel),
        field("Context window", s("context_window"), &rel),
        field("Most output", s("max_output_tokens"), &rel),
        field("Input, USD per million tokens", m.pointer("/pricing/input_per_mtok_usd").cloned().unwrap_or(Value::Null), &rel),
        field("Output, USD per million tokens", m.pointer("/pricing/output_per_mtok_usd").cloned().unwrap_or(Value::Null), &rel),
        field("Effort levels", m.pointer("/reasoning/efforts").and_then(|e| e.as_array()).map(|a| a.iter().filter_map(|x| x.as_str()).collect::<Vec<_>>().join(", ")).unwrap_or_default(), &rel),
        field("Good for", join("task_types"), &rel),
        field("Runs in", join("runtimes"), &rel),
        field("Strengths", s("strengths"), &rel),
        field("Weaknesses", s("weaknesses"), &rel),
        field("Last verified", s("last_verified"), &rel),
        field("Aliases", join("aliases"), "models/index.json"),
    ]
    .into_iter()
    .filter(|f| !f["value"].is_null() && f["value"].as_str() != Some(""))
    .collect();
    // The agents whose frontmatter names this model, one row each on the record, so a count on the list drills down to them.
    let used_by: Vec<Value> = inventory::agents_using(&inventory::agent_models(ctx), s("family").as_str().unwrap_or(""), s("model_id").as_str().unwrap_or(""))
        .into_iter()
        .map(|a| json!({ "name": a, "rel": format!("agents/{a}.md") }))
        .collect();
    Ok(json!({
        "available": true, "kind": "models", "id": id, "name": s("display_name"), "label": "Model", "state": "in sync", "managed": true,
        "description": s("strengths"),
        "fields": fields,
        "usedByAgents": used_by,
        "diff": null,
        "snippet": { "label": "Its entry in models/index.json", "text": serde_json::to_string_pretty(m).unwrap_or_default(), "language": "json" },
        "edit": edit_block(ctx, Some(&rel)),
        "deliveries": [], "files": [],
        "history": files::history_json(&history),
        "source": ctx.show(&ctx.rel(&rel)), "sourceRel": rel,
    }))
}

/// `config.get {kind, id, scope?}`
pub fn get(ctx: &Ctx, args: &Value) -> Result<Value> {
    let kind: String = util::arg(args, "kind")?;
    let id: String = util::arg(args, "id")?;
    match kind.as_str() {
        "file" => file_detail(ctx, &id),
        "permissions" => permission_detail(ctx, &id),
        "models" => model_detail(ctx, &id),
        _ => option_detail(ctx, &kind, &id, util::arg_opt(args, "scope")),
    }
}

/// The loaded and source text of one delivery, for the drift screen.
pub fn sides(ctx: &Ctx, kind: &str, opt: &Opt, d: &Delivery) -> (Option<String>, Option<String>, Option<String>) {
    let source = source_for(ctx, opt, d);
    let digest = kind == "rules" && d.scope == "global" && d.loaded.as_ref().map(|p| p.ends_with("CLAUDE.md")).unwrap_or(false);
    if digest {
        let left = d.loaded.as_ref().and_then(|p| files::read_text(p)).and_then(|t| digest_section(&t, &opt.name));
        let right = source.as_ref().and_then(|p| files::read_text(p)).map(|t| format!("### {}\n\n{}", opt.name, inventory::rule_binding(&t)));
        return (left, right, None);
    }
    let (left, ln) = loaded_text_path(kind, d).map(|p| files::shown_text(&p)).unwrap_or((None, None));
    let (right, rn) = source.as_ref().map(|p| files::shown_text(p)).unwrap_or((None, None));
    let right = if kind == "rules" { right.map(|t| inventory::rule_head(&t)) } else { right };
    (left, right, ln.or(rn))
}

pub fn loaded_file(kind: &str, d: &Delivery) -> Option<PathBuf> {
    loaded_text_path(kind, d)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_one_rule_inside_a_digest() {
        let text = "# A\n\n### auto-merge\n\nTier: global.\n\nMerge it.\n\n### other\n\nx\n";
        assert_eq!(digest_section(text, "auto-merge").unwrap(), "### auto-merge\n\nTier: global.\n\nMerge it.");
        assert_eq!(digest_section(text, "other").unwrap(), "### other\n\nx");
        assert!(digest_section(text, "nope").is_none());
    }
}
