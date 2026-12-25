//! Every instruction file an agent reads on this Mac (CLAUDE.md, AGENTS.md, GEMINI.md and the like),
//! globally and per project, each checked against the source it is generated from.

use super::files::{self, Ctx, Scope};
use super::inventory::{urlencode, DRIFTED, IN_SYNC, MISSING, NOT_CHECKED, UNMANAGED};
use crate::util;
use anyhow::{anyhow, Result};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};

#[derive(Debug, Clone)]
pub struct AgentFile {
    pub path: PathBuf,
    pub name: String,
    pub scope: String,
    pub scope_name: String,
    pub project: Option<PathBuf>,
    pub read_by: &'static str,
    /// The file it is generated from, relative to the source root.
    pub source: Option<String>,
    pub state: &'static str,
    pub detail: String,
    pub managed: bool,
}

const GENERATED: &[&str] = &["AGENTS.md", "CLAUDE.md", "CODEX.md", "GEMINI.md"];
const OWN: &[&str] = &[".cursorrules", ".windsurfrules", ".github/copilot-instructions.md", "CLAUDE.local.md"];

fn read_by(name: &str) -> &'static str {
    match name {
        "CLAUDE.md" | "CLAUDE.local.md" => "Claude Code",
        "AGENTS.md" => "Codex, Cursor, OpenCode",
        "CODEX.md" => "Codex",
        "GEMINI.md" => "Antigravity, Gemini",
        ".cursorrules" => "Cursor",
        ".windsurfrules" | "global_rules.md" => "Windsurf",
        ".github/copilot-instructions.md" => "Copilot",
        _ => "Agents",
    }
}

fn same(a: &Path, b: &Path) -> bool {
    std::fs::read(a).ok().is_some_and(|x| std::fs::read(b).ok() == Some(x))
}

pub fn list(ctx: &Ctx) -> Result<Vec<AgentFile>> {
    let snap = ctx.snapshot()?;
    let scopes = files::scopes(ctx, &snap);
    let mut out = Vec::new();
    let root_source = ctx.rel("AGENTS.md");
    // Global: the three files the engine copies into ~/.claude are expected; the rest are listed when present.
    let global: &[(&str, &str, bool)] = &[
        (".claude/CLAUDE.md", "Claude Code", true),
        (".claude/AGENTS.md", "Claude Code", true),
        (".claude/CODEX.md", "Claude Code", true),
        (".codex/AGENTS.md", "Codex", false),
        (".gemini/GEMINI.md", "Antigravity", false),
        (".config/opencode/AGENTS.md", "OpenCode", false),
        (".codeium/windsurf/AGENTS.md", "Windsurf", false),
        (".codeium/windsurf/memories/global_rules.md", "Windsurf", false),
        (".factory/AGENTS.md", "Factory", false),
    ];
    for (rel, reader, expected) in global {
        let path = ctx.home.join(rel);
        let exists = path.is_file();
        if !exists && !expected {
            continue;
        }
        let (state, detail) = if !exists {
            (MISSING, "The source has it but it is not in ~/.claude. Run sync to deliver it.".to_string())
        } else if same(&path, &root_source) {
            (IN_SYNC, String::new())
        } else if *expected {
            (DRIFTED, "Differs from the source AGENTS.md.".to_string())
        } else {
            (NOT_CHECKED, "Written by a runtime adapter in its own form. Use Preview sync to compare.".to_string())
        };
        out.push(AgentFile {
            name: path.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default(),
            path,
            scope: "global".into(),
            scope_name: "Global".into(),
            project: None,
            read_by: reader,
            source: Some("AGENTS.md".into()),
            state,
            detail,
            managed: true,
        });
    }
    let delivers = |scope: &Scope| {
        snap.sections.iter().find(|s| s.id == "project-local-configuration").and_then(|s| s.rows.iter().find(|r| r.option == "project:AGENTS.md")).map(|r| r.on(&scope.id)).unwrap_or(false)
    };
    let mut managed_paths: Vec<PathBuf> = Vec::new();
    for scope in scopes.iter().filter(|s| !s.is_global()) {
        let Some(dir) = &scope.path else { continue };
        managed_paths.push(dir.clone());
        let source_rel = format!("projects/roots/{}/AGENTS.md", scope.id);
        let source = ctx.rel(&source_rel);
        let on = delivers(scope) && source.is_file();
        for name in GENERATED {
            let path = dir.join(name);
            let exists = path.is_file();
            if !exists && !on {
                continue;
            }
            let (state, detail) = match (on, exists) {
                (true, false) => (MISSING, "Switched on in source but not in the checkout. Run sync to deliver it.".to_string()),
                (true, true) if same(&path, &source) => (IN_SYNC, String::new()),
                (true, true) => (DRIFTED, format!("Differs from {source_rel}. The next sync overwrites it.")),
                (false, _) => (UNMANAGED, "The project keeps this file itself; the source does not deliver one.".to_string()),
            };
            out.push(AgentFile { path, name: name.to_string(), scope: scope.id.clone(), scope_name: scope.name.clone(), project: Some(dir.clone()), read_by: read_by(name), source: on.then(|| source_rel.clone()), state, detail, managed: on });
        }
        for name in OWN {
            let path = dir.join(name);
            if path.is_file() {
                out.push(AgentFile { path, name: name.to_string(), scope: scope.id.clone(), scope_name: scope.name.clone(), project: Some(dir.clone()), read_by: read_by(name), source: None, state: UNMANAGED, detail: "Kept by the project; not generated from source.".into(), managed: false });
            }
        }
    }
    // Projects the source does not manage: list the instruction files they keep themselves.
    if ctx.home == util::home() {
        for repo in util::find_repos() {
            if managed_paths.contains(&repo) || repo == ctx.root {
                continue;
            }
            let label = repo.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
            for name in GENERATED.iter().chain(OWN.iter()) {
                let path = repo.join(name);
                if path.is_file() {
                    out.push(AgentFile { path, name: name.to_string(), scope: label.clone(), scope_name: label.clone(), project: Some(repo.clone()), read_by: read_by(name), source: None, state: UNMANAGED, detail: "This project is not managed by the source, so the file is local only.".into(), managed: false });
                }
            }
        }
    }
    Ok(out)
}

fn row(ctx: &Ctx, f: &AgentFile) -> Value {
    let meta = std::fs::metadata(&f.path).ok();
    let lines = meta.as_ref().filter(|m| m.len() <= files::TEXT_LIMIT).and_then(|_| std::fs::read_to_string(&f.path).ok()).map(|t| t.lines().count());
    let id = f.path.to_string_lossy().to_string();
    let to = format!("/config/item/agentfile/{}", urlencode(&id));
    let suggested = match f.state {
        DRIFTED => json!({ "label": "Compare", "to": to, "tone": "primary" }),
        MISSING => json!({ "label": "Preview sync", "to": "/config/sync", "tone": "primary" }),
        _ if f.source.as_deref().map(files::protected).unwrap_or(false) => json!({ "label": "Open", "to": to, "tone": "plain" }),
        _ => json!({ "label": "Edit", "to": to, "tone": "plain" }),
    };
    json!({
        "id": id,
        "name": f.name,
        "scope": f.scope,
        "scopeName": f.scope_name,
        "project": f.project.as_ref().map(|p| p.to_string_lossy().to_string()),
        "projectName": f.project.as_ref().map(|_| f.scope_name.clone()),
        "readBy": f.read_by,
        "size": meta.as_ref().map(|m| m.len()),
        "lines": lines,
        "modified": files::modified_iso(&f.path),
        "state": f.state,
        "detail": f.detail,
        "path": ctx.show(&f.path),
        "source": f.source.as_ref().map(|s| ctx.show(&ctx.rel(s))),
        "sourceRel": f.source,
        "managed": f.managed,
        "suggested": suggested,
    })
}

/// `config.agentFiles {}`
pub fn list_json(ctx: &Ctx) -> Result<Value> {
    let all = list(ctx)?;
    let n = |s: &str| all.iter().filter(|f| f.state == s).count();
    Ok(json!({
        "available": true,
        "files": all.iter().map(|f| row(ctx, f)).collect::<Vec<_>>(),
        "counts": { "total": all.len(), "inSync": n(IN_SYNC), "drifted": n(DRIFTED), "missing": n(MISSING), "unmanaged": n(UNMANAGED) },
        "pending": n(DRIFTED) + n(MISSING),
        "sourceRoot": ctx.show(&ctx.root),
    }))
}

/// The listed file a path from the page names. Anything else is refused.
pub fn find(ctx: &Ctx, path: &str) -> Result<AgentFile> {
    list(ctx)?.into_iter().find(|f| f.path.to_string_lossy() == path).ok_or_else(|| anyhow!("{path} is not one of the instruction files MacBolt lists."))
}

/// Where an edit of this file is saved: its source when it has one, else the file itself.
pub fn edit_target(f: &AgentFile) -> (&'static str, Option<String>) {
    match &f.source {
        Some(rel) if files::protected(rel) => ("source", Some(format!("{rel} is a global safety source. Edit it in the source tree through its usual review."))),
        Some(_) => ("source", None),
        None => ("loaded", None),
    }
}

/// `config.agentFile.get {path}`
pub fn get(ctx: &Ctx, args: &Value) -> Result<Value> {
    let path: String = util::arg(args, "path")?;
    let f = find(ctx, &path)?;
    let (loaded, loaded_note) = files::shown_text(&f.path);
    let source_path = f.source.as_ref().map(|s| ctx.rel(s));
    let (source, source_note) = source_path.as_ref().map(|p| files::shown_text(p)).unwrap_or((None, None));
    let (target, locked) = edit_target(&f);
    let history = match (&f.source, &f.project) {
        (Some(rel), _) => files::history(&ctx.root, rel),
        (None, Some(repo)) => files::history(repo, &f.name),
        _ => vec![],
    };
    let edit_text = if target == "source" { source.clone() } else { loaded.clone() };
    let edit_path = if target == "source" { source_path.clone() } else { Some(f.path.clone()) };
    let etag = edit_text.as_ref().and_then(|_| edit_path.as_deref().and_then(files::etag_of));
    let delta = match (&loaded, &source) {
        (Some(l), Some(s)) => {
            let (only_l, only_s) = files::line_delta(l, s);
            Some(format!("{only_l} lines only in the loaded file, {only_s} only in source"))
        }
        _ => None,
    };
    let mut r = row(ctx, &f);
    let o = r.as_object_mut().unwrap();
    o.insert("available".into(), json!(true));
    o.insert("loadedText".into(), json!(loaded));
    o.insert("loadedNote".into(), json!(loaded_note));
    o.insert("sourceText".into(), json!(source));
    o.insert("sourceNote".into(), json!(source_note));
    o.insert("delta".into(), json!(delta));
    o.insert(
        "edit".into(),
        json!({
            "target": target,
            "path": if target == "source" { f.source.as_ref().map(|s| ctx.show(&ctx.rel(s))) } else { Some(ctx.show(&f.path)) },
            "text": edit_text,
            "editable": locked.is_none() && edit_text.is_some(),
            "reason": locked.or_else(|| edit_text.is_none().then(|| "There is no text to edit here.".to_string())),
            "language": "markdown",
            "etag": etag,
        }),
    );
    o.insert("history".into(), files::history_json(&history));
    o.insert("historyOf".into(), json!(if f.source.is_some() { "source" } else { "file" }));
    Ok(r)
}
