//! `config.create`: a new skill, rule, agent definition or hook in the source tree, with its row in the control
//! plane. Nothing is overwritten and nothing reaches a runtime until the next sync.

use super::{drift, files, matrix, Ctx, MATRIX_FILE};
use crate::util::{self, Preview};
use anyhow::{anyhow, bail, Result};
use once_cell::sync::Lazy;
use regex::Regex;
use serde_json::{json, Value};

static NAME: Lazy<Regex> = Lazy::new(|| Regex::new(r"^[a-z0-9]+(-[a-z0-9]+)*$").unwrap());

/// Hook events the control plane has a table for: the name in hooks.json and the one in the table's heading.
const EVENTS: [(&str, &str); 4] = [("SessionStart", "session-start"), ("SessionEnd", "session-end"), ("PreToolUse", "pre-tool-use"), ("PostToolUse", "post-tool-use")];

/// `config.create {kind, name, description, scope?, event?, matcher?}`
pub fn create(ctx: &Ctx, args: &Value) -> Result<Value> {
    let kind: String = util::arg(args, "kind")?;
    let name = util::arg::<String>(args, "name")?.trim().to_string();
    let description = util::arg::<String>(args, "description")?.split_whitespace().collect::<Vec<_>>().join(" ");
    let scope = util::arg_opt::<String>(args, "scope").unwrap_or_else(|| "global".into());
    if name.len() > 64 || !NAME.is_match(&name) {
        bail!("Use a short name of lowercase words joined by dashes, such as release-notes.");
    }
    if description.is_empty() || description.len() > 1000 {
        bail!("Say in a sentence or two what it is for. Agents read this to decide when to use it.");
    }
    if files::looks_secret(&description) {
        bail!("The description looks like it holds a credential, so nothing was written.");
    }
    if scope != "global" && !files::valid_project_id(&scope) {
        bail!("{scope} is not a scope.");
    }
    let quoted = serde_json::to_string(&description)?; // A JSON string is also a valid YAML one.
    let mut extra: Option<(&str, String)> = None;
    let (section, id, rel, text) = match kind.as_str() {
        "skills" => ("skills".to_string(), name.clone(), format!("skills/{name}/SKILL.md"), format!("---\nname: {name}\ndescription: {quoted}\n---\n\n# {name}\n\n{description}\n\n## steps\n\n1. \n")),
        "agents" => ("agents".to_string(), name.clone(), format!("agents/{name}.md"), format!("---\nname: {name}\ndescription: {quoted}\ntools: Read, Grep, Glob\n---\n\n# {name}\n\n{description}\n")),
        "rules" => {
            // The tier file decides which rules are rendered, so a rule missing there would never be delivered.
            if ctx.rel("rules/tiers.json").is_file() {
                let before = std::fs::read_to_string(files::source_file(ctx, "rules/tiers.json", false)?)?;
                extra = Some(("rules/tiers.json", drift::insert_component(&before, "project", &json!(format!("{name}.md")))?));
            }
            ("rules".to_string(), name.clone(), format!("rules/{name}.md"), format!("# {name}\n\n## binding\n\n{description}\n"))
        }
        "hooks" => {
            let event: String = util::arg(args, "event")?;
            let (event, slug) = EVENTS.into_iter().find(|(e, _)| *e == event).ok_or_else(|| anyhow!("{event} is not a hook event MacBolt can add."))?;
            if scope != "global" {
                bail!("A hook is registered for every project. Add it as Global.");
            }
            let id = format!("{name}-{slug}");
            let before = std::fs::read_to_string(files::source_file(ctx, "hooks/hooks.json", false)?)?;
            let mut doc: Value = serde_json::from_str(&before).map_err(|e| anyhow!("hooks.json is not valid JSON: {e}"))?;
            let mut group = json!({ "hooks": [{ "type": "command", "command": format!("$HOME/.claude/hooks/{id}.sh"), "timeout": 10 }] });
            if event.ends_with("ToolUse") {
                let matcher = util::arg_opt::<String>(args, "matcher").map(|m| m.trim().to_string()).filter(|m| !m.is_empty()).unwrap_or_else(|| "*".into());
                group = json!({ "matcher": matcher, "hooks": group["hooks"] });
            }
            let root = doc.as_object_mut().ok_or_else(|| anyhow!("hooks.json does not hold a list of events."))?;
            root.entry(event).or_insert(json!([])).as_array_mut().ok_or_else(|| anyhow!("{event} in hooks.json is not a list."))?.push(group);
            let after = format!("{}\n", serde_json::to_string_pretty(&doc)?);
            files::protect_config("hooks/hooks.json", &before, &after)?;
            extra = Some(("hooks/hooks.json", after));
            (format!("hooks-{slug}"), id.clone(), format!("hooks/{id}.sh"), format!("#!/bin/sh\n# {description}\n# Runs at {event}. The event arrives as JSON on standard input. Exit 0 to let the session go on.\nset -eu\n\nexit 0\n"))
        }
        other => bail!("MacBolt cannot create a new {other} item."),
    };
    if !files::approved(&rel) {
        bail!("{name} is not a name the source tree can hold.");
    }
    let dest = ctx.rel(&rel);
    let taken = if kind == "skills" { ctx.rel(&format!("skills/{name}")) } else { dest.clone() };
    if std::fs::symlink_metadata(&taken).is_ok() {
        bail!("{rel} already exists in the source. Choose another name or edit that one.");
    }
    let label = format!("{}:{id}", kind.trim_end_matches('s'));
    let before = ctx.matrix_text()?;
    let mut change = matrix::render_new_row(&before, &section, &label, &format!("../../{rel}"))?;
    if scope != "global" {
        change = matrix::render_change(&change.text, &section, &label, &scope, true)?;
        change = matrix::render_change(&change.text, &section, &label, "global", false)?;
    }
    let place = if scope == "global" { "every project".to_string() } else { scope.clone() };
    let mut command = format!("write {}\nadd row to {MATRIX_FILE}: {label}, on for {scope}", ctx.show(&dest));
    if let Some((file, _)) = &extra {
        command.push_str(&format!("\nadd one entry to {file}"));
    }
    let preview = Preview {
        effect: format!("Creates {rel} in the source, switched on for {place}. Nothing is replaced, and nothing reaches a session until you sync."),
        command,
        cwd: Some(ctx.show(&ctx.root)),
        destructive: false,
    };
    if let Some(v) = util::guard(args, &preview) {
        return Ok(v);
    }
    std::fs::create_dir_all(dest.parent().ok_or_else(|| anyhow!("{rel} has no folder."))?)?;
    std::fs::write(&dest, text)?;
    if kind == "hooks" {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&dest, std::fs::Permissions::from_mode(0o755))?;
    }
    if let Some((file, next)) = &extra {
        util::write_keeping_mode(&ctx.rel(file), next.as_bytes())?;
    }
    util::write_keeping_mode(&ctx.rel(MATRIX_FILE), change.text.as_bytes())?;
    let mut out = util::done(&format!("Created {id} in the source. Write its text, then sync."), None);
    out["kind"] = json!(kind);
    out["id"] = json!(id);
    Ok(out)
}
