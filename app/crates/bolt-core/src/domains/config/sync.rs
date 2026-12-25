//! Preview sync and Run sync: the real `stratarc` engine, called the way the Workbench's
//! `configuration-sync.mjs` calls it. The engine is not re-implemented here.

use super::files::{self, Ctx};
use crate::util::{self, Preview};
use anyhow::{anyhow, bail, Result};
use once_cell::sync::Lazy;
use regex::Regex;
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::hash::{Hash, Hasher};
use std::path::PathBuf;

/// How to start the engine on this Mac.
#[derive(Debug, Clone)]
pub struct Engine {
    program: String,
    prefix: Vec<String>,
    /// As it would be typed, for previews.
    pub display: String,
}

impl Engine {
    /// The installed `stratarc`, else its source checkout run with a Python new enough for it.
    pub fn find(ctx: &Ctx) -> Option<Engine> {
        if util::has_tool("stratarc") {
            return Some(Engine { program: "stratarc".into(), prefix: vec![], display: "stratarc".into() });
        }
        let source: PathBuf = util::settings().get("stratarcRoot").and_then(|v| v.as_str()).map(util::expand).unwrap_or_else(|| ctx.home.join("projects/active/stratarc"));
        if !source.join("stratarc/__init__.py").is_file() {
            return None;
        }
        let python = ["python3.14", "python3.13", "python3.12", "python3.11"].iter().find(|p| util::has_tool(p))?;
        let path = format!("PYTHONPATH={}", source.display());
        Some(Engine {
            program: "/usr/bin/env".into(),
            prefix: vec![path.clone(), python.to_string(), "-m".into(), "stratarc".into()],
            display: format!("{} {python} -m stratarc", util::shell_quote(&path)),
        })
    }

    fn args<'a>(&'a self, ctx: &'a Ctx, rest: &[&'a str]) -> Vec<String> {
        let mut v = self.prefix.clone();
        v.push("--root".into());
        v.push(ctx.root.to_string_lossy().to_string());
        v.extend(rest.iter().map(|s| s.to_string()));
        v
    }

    pub fn line(&self, ctx: &Ctx, rest: &[&str]) -> String {
        format!("{} --root {} {}", self.display, util::shell_quote(&ctx.root.to_string_lossy()), rest.join(" "))
    }

    fn run(&self, ctx: &Ctx, rest: &[&str], timeout: u64) -> Result<util::Output> {
        let args = self.args(ctx, rest);
        let refs: Vec<&str> = args.iter().map(|s| s.as_str()).collect();
        util::run(&self.program, &refs, Some(&ctx.root), timeout)
    }
}

pub fn engine_missing() -> Value {
    json!({
        "available": false,
        "reason": "The stratarc engine that renders the source into each runtime is not installed.",
        "fix": "pipx install stratarc, or clone it to ~/projects/active/stratarc and install Python 3.11 or newer.",
    })
}

static ACTION: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r"(?i)^\s+(?:would\s+)?(?:copy|write|mkdir|render|merge|translate|install|remove|delete|skip:?|create|collision|command|agent|hooks:|skills:|skill:|trust)\s+[\w./~(): >,-]+$").unwrap()
});
static SENSITIVE: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?i)(?:secret|token|password|credential|api[_-]?key|authorization|environment|\benv\b)").unwrap());
static QUOTED: Lazy<Regex> = Lazy::new(|| Regex::new(r#"([=:])\s*(?:"[^"\n]*"|'[^'\n]*')"#).unwrap());
static ERRORS: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?im)(?:^error\s|\b[1-9]\d* errors?\b)").unwrap());
static BLOCK: Lazy<Regex> = Lazy::new(|| Regex::new(r"^(sync|projects): ([\w.-]+)(?: \(([^)]*)\))? would:\s*$").unwrap());
static VERB: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?i)^\s+(?:would\s+)?([a-z]+):?\s").unwrap());

/// True when a line of engine output may be shown: no file contents, no values.
pub fn safe_line(line: &str) -> bool {
    if (line.starts_with('+') && !line.starts_with("+++")) || (line.starts_with('-') && !line.starts_with("---")) || line.starts_with("@@") {
        return false;
    }
    if line.starts_with(char::is_whitespace) {
        return ACTION.is_match(line);
    }
    !SENSITIVE.is_match(line)
}

pub fn safe_output(raw: &str) -> String {
    let kept: Vec<String> = raw.lines().filter(|l| safe_line(l)).map(|l| QUOTED.replace_all(l, "$1 [value omitted]").to_string()).collect();
    let text = kept.join("\n").trim().to_string();
    if text.is_empty() {
        "Detailed values are omitted from this preview.".into()
    } else {
        text
    }
}

fn fingerprint(raw: &str) -> String {
    let mut h = std::collections::hash_map::DefaultHasher::new();
    raw.hash(&mut h);
    format!("{:016x}", h.finish())
}

/// What a sync would change, read from `stratarc diff` output.
pub fn parse_diff(raw: &str) -> Value {
    let mut targets: Vec<Value> = Vec::new();
    let mut notes: Vec<String> = Vec::new();
    let mut current: Option<(String, String, String, Vec<String>, BTreeMap<String, u64>, u64)> = None;
    let mut omitted = 0u64;
    let flush = |c: Option<(String, String, String, Vec<String>, BTreeMap<String, u64>, u64)>, out: &mut Vec<Value>| {
        if let Some((group, name, path, lines, verbs, total)) = c {
            let kind = if group == "projects" { "project" } else if name == "permissions" { "permissions" } else { "runtime" };
            out.push(json!({
                "id": format!("{kind}:{name}"),
                "kind": kind,
                "name": name,
                "path": path,
                "changes": total,
                "verbs": verbs,
                "summary": verbs.iter().map(|(v, n)| format!("{n} {v}")).collect::<Vec<_>>().join(", "),
                "lines": lines,
                "linesTruncated": total as usize > 300,
            }));
        }
    };
    for line in raw.lines() {
        if let Some(m) = BLOCK.captures(line) {
            flush(current.take(), &mut targets);
            current = Some((m[1].to_string(), m[2].to_string(), m.get(3).map(|p| p.as_str().to_string()).unwrap_or_default(), Vec::new(), BTreeMap::new(), 0));
            continue;
        }
        let indented = line.starts_with(char::is_whitespace) && !line.trim().is_empty();
        if indented {
            if !safe_line(line) {
                omitted += 1;
                continue;
            }
            if let Some(c) = current.as_mut() {
                c.5 += 1;
                if let Some(v) = VERB.captures(line) {
                    *c.4.entry(v[1].to_lowercase()).or_default() += 1;
                }
                if c.3.len() < 300 {
                    c.3.push(line.trim().trim_start_matches("would ").to_string());
                }
            }
            continue;
        }
        flush(current.take(), &mut targets);
        if !line.trim().is_empty() && safe_line(line) && notes.len() < 300 {
            notes.push(QUOTED.replace_all(line, "$1 [value omitted]").to_string());
        }
    }
    flush(current.take(), &mut targets);
    let collisions: Vec<&str> = raw.lines().filter(|l| l.to_lowercase().contains("collision")).collect();
    json!({
        "targets": targets,
        "changes": targets.iter().map(|t| t["changes"].as_u64().unwrap_or(0)).sum::<u64>(),
        "notes": notes.iter().filter(|n| !n.to_lowercase().contains("collision")).collect::<Vec<_>>(),
        "collisions": collisions.len(),
        "collisionLines": collisions.iter().take(200).filter(|l| safe_line(l)).map(|l| l.trim().to_string()).collect::<Vec<_>>(),
        "omittedActions": omitted,
        "fingerprint": fingerprint(raw),
    })
}

/// Why a sync must not run after this preview, when it must not. The Workbench's refusals.
pub fn blocked(preview: &Value) -> Option<String> {
    let n = |k: &str| preview.get(k).and_then(|v| v.as_u64()).unwrap_or(0);
    if let Some(why) = preview.get("lockReason").and_then(|v| v.as_str()) {
        return Some(why.to_string());
    }
    if n("collisions") > 0 {
        let first = preview.get("collisionLines").and_then(|l| l.get(0)).and_then(|l| l.as_str()).unwrap_or("");
        return Some(format!("{} files in project checkouts collide with what the source would write, so the sync is refused until they are resolved. First: {first}", n("collisions")));
    }
    if n("omittedActions") > 0 {
        return Some(format!("{} planned actions carry details that cannot be shown here. Inspect the full preview in a terminal before syncing.", n("omittedActions")));
    }
    None
}

fn diff(ctx: &Ctx, engine: &Engine) -> Result<(Value, String)> {
    // Long, because stopping the engine part way leaves its write lock behind in the source.
    let out = engine.run(ctx, &["diff"], 420)?;
    let raw = format!("{}{}", out.stdout, if out.stderr.trim().is_empty() { String::new() } else { format!("\n{}", out.stderr) });
    let (kept, refused) = without_lock_refusals(&raw);
    if refused > 0 && !ERRORS.is_match(&kept) {
        // The runtimes were compared and only the projects were refused, so show what there is.
        let mut parsed = parse_diff(&kept);
        parsed["lockedProjects"] = json!(refused);
        parsed["lockReason"] = json!(lock_reason(ctx, refused));
        return Ok((parsed, kept));
    }
    if !out.ok || ERRORS.is_match(&raw) {
        // What went wrong is on standard error; the planned copies before it only bury it.
        let why = if out.stderr.trim().is_empty() { &raw } else { &out.stderr };
        bail!("The sync preview failed.\n{}", safe_output(why).chars().take(1200).collect::<String>());
    }
    Ok((parse_diff(&raw), raw))
}

const LOCK: &str = "projects/roots/.control-plane-write-lock";

/// The engine's output without its "source write lock refused" lines, and how many projects those named.
pub fn without_lock_refusals(raw: &str) -> (String, usize) {
    let (refused, kept): (Vec<&str>, Vec<&str>) = raw.lines().partition(|l| l.contains("source write lock"));
    (kept.join("\n"), refused.len())
}

fn lock_reason(ctx: &Ctx, refused: usize) -> String {
    let path = ctx.rel(LOCK);
    let since = std::fs::metadata(&path)
        .and_then(|m| m.modified())
        .map(|t| format!(" since {}", chrono::DateTime::<chrono::Local>::from(t).format("%-d %b, %H:%M")))
        .unwrap_or_default();
    format!(
        "The source has been locked for writing{since}, so {refused} projects could not be compared and the sync is refused. Either another program is saving to the source now, or one was stopped before it could unlock it. If nothing is saving, remove the empty folder {} and preview again.",
        ctx.show(&path)
    )
}

/// `config.syncPreview {}`: read-only. Runs `stratarc diff`.
pub fn preview(ctx: &Ctx) -> Result<Value> {
    let Some(engine) = Engine::find(ctx) else { return Ok(engine_missing()) };
    let started = std::time::Instant::now();
    let (mut parsed, _) = diff(ctx, &engine)?;
    let reason = blocked(&parsed);
    let o = parsed.as_object_mut().unwrap();
    o.insert("available".into(), json!(true));
    o.insert("command".into(), json!(engine.line(ctx, &["diff"])));
    o.insert("runCommand".into(), json!(engine.line(ctx, &["sync", "--verify"])));
    o.insert("cwd".into(), json!(ctx.show(&ctx.root)));
    o.insert("seconds".into(), json!((started.elapsed().as_millis() as f64 / 100.0).round() / 10.0));
    o.insert("canRun".into(), json!(reason.is_none()));
    o.insert("blockedReason".into(), json!(reason));
    o.insert("generatedAt".into(), json!(chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, true)));
    Ok(parsed)
}

/// Reads the `sync: verify:` report the engine prints after `sync --verify`.
pub fn verification(output: &str, exit: i32) -> Value {
    static RESULT: Lazy<Regex> = Lazy::new(|| Regex::new(r"^\s*result:\s*(\w+)\s*\((\d+) verified, (\d+) drift, (\d+) skipped\)").unwrap());
    let lines: Vec<&str> = output.lines().filter_map(|l| l.strip_prefix("sync: verify:")).collect();
    let (mut verified, mut drift, mut skipped, mut summaries) = (0u64, 0u64, 0u64, 0);
    for m in lines.iter().filter_map(|l| RESULT.captures(l)) {
        summaries += 1;
        verified += m[2].parse::<u64>().unwrap_or(0);
        drift += m[3].parse::<u64>().unwrap_or(0);
        skipped += m[4].parse::<u64>().unwrap_or(0);
    }
    let checked = verified + drift;
    let (state, reason) = if exit == 2 {
        ("unavailable", "Files were written, but the engine could not run its check afterwards.".to_string())
    } else if summaries == 0 {
        ("pending", "The engine did not report a check after writing. Check drift before relying on this sync.".to_string())
    } else if drift > 0 || exit == 6 {
        ("drift", format!("{drift} delivered files differ from what the source renders. Some writes may have been applied. Nothing was rolled back."))
    } else if checked == 0 {
        ("no-targets", "The check looked at no delivered files, so this is not a verified sync.".to_string())
    } else if skipped > 0 {
        ("incomplete", format!("{skipped} targets were skipped and remain unchecked."))
    } else {
        ("verified", format!("{verified} delivered files match the rendered source byte for byte."))
    };
    json!({ "state": state, "reason": reason, "verified": verified, "drift": drift, "skipped": skipped })
}

/// `config.syncRun {fingerprint?}`: a destructive change. Runs `stratarc sync --verify` after a fresh preview.
pub fn run(ctx: &Ctx, args: &Value) -> Result<Value> {
    let Some(engine) = Engine::find(ctx) else { return Ok(engine_missing()) };
    let preview = Preview {
        effect: "Renders the source into every enabled runtime and managed project, overwriting the generated files there, then checks each written file.".into(),
        command: engine.line(ctx, &["sync", "--verify"]),
        cwd: Some(ctx.show(&ctx.root)),
        destructive: true,
    };
    if let Some(v) = util::guard(args, &preview) {
        return Ok(v);
    }
    let (parsed, _) = diff(ctx, &engine)?;
    if let Some(expected) = util::arg_opt::<String>(args, "fingerprint") {
        if parsed["fingerprint"].as_str() != Some(expected.as_str()) {
            bail!("What a sync would change is different from the preview you looked at. Preview again, then run it.");
        }
    }
    if let Some(why) = blocked(&parsed) {
        bail!("{why}");
    }
    let out = engine.run(ctx, &["sync", "--verify"], 300)?;
    let raw = format!("{}\n{}", out.stdout, out.stderr);
    let non_verify: String = raw.lines().filter(|l| !l.starts_with("sync: verify:")).collect::<Vec<_>>().join("\n");
    if (!out.ok && out.code != 6 && out.code != 2) || ERRORS.is_match(&non_verify) {
        bail!("The sync failed and may have changed some files. Check drift.\n{}", safe_output(&raw).chars().take(3000).collect::<String>());
    }
    let check = verification(&raw, out.code);
    let ok = check["state"] == "verified";
    Ok(json!({
        "done": true,
        "ok": ok,
        "message": if ok { format!("Synced. {}", check["reason"].as_str().unwrap_or("")) } else { format!("Synced, not verified. {}", check["reason"].as_str().unwrap_or("")) },
        "stdout": safe_output(&raw).chars().take(20000).collect::<String>(),
        "stderr": Value::Null,
        "verification": check,
    }))
}

/// `config.syncProject {project}`: delivers one project's configuration into its checkout.
pub fn run_project(ctx: &Ctx, args: &Value) -> Result<Value> {
    let project: String = util::arg(args, "project")?;
    if !files::valid_project_id(&project) || !ctx.rel(&format!("projects/roots/{project}")).is_dir() {
        bail!("{project} has no managed configuration in projects/roots, so there is nothing to sync.");
    }
    let Some(engine) = Engine::find(ctx) else { return Ok(engine_missing()) };
    let preview = Preview {
        effect: format!("Delivers {project}'s configuration into its checkout, overwriting the generated files there. Runtimes and other projects are not touched."),
        command: engine.line(ctx, &["projects", "--only", &project]),
        cwd: Some(ctx.show(&ctx.root)),
        destructive: true,
    };
    if let Some(v) = util::guard(args, &preview) {
        return Ok(v);
    }
    let check = engine.run(ctx, &["projects", "--only", &project, "--check"], 120)?;
    if ![0, 1, 6].contains(&check.code) || ERRORS.is_match(&check.stdout) {
        return Err(anyhow!("The preview for {project} failed, so nothing was written.\n{}", safe_output(&check.stdout)));
    }
    let delivered = engine.run(ctx, &["projects", "--only", &project], 120)?;
    if !delivered.ok || ERRORS.is_match(&delivered.stdout) {
        bail!("Syncing {project} failed and may have changed some files.\n{}", safe_output(&delivered.stdout));
    }
    let verified = engine.run(ctx, &["projects", "--only", &project, "--verify"], 120)?;
    Ok(json!({
        "done": true,
        "ok": verified.ok,
        "message": if verified.ok { format!("{project} matches its managed configuration.") } else { format!("{project} was written, but the check found files that differ. Look at Drift.") },
        "stdout": safe_output(&format!("{}\n{}", delivered.stdout, verified.stdout)).chars().take(20000).collect::<String>(),
        "stderr": Value::Null,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    const DIFF: &str = "validate: 0 findings, 0 errors, 0 warnings, 0 info\nsync: claude: mcp server verdict is not rendered: installed by verdict, which writes it\nsync: claude (~/.claude) would:\n  would copy ~/.claude/CLAUDE.md\n  would copy ~/.claude/hooks/a.sh\n  would merge hooks.json into ~/.claude/settings.json\nprojects: jobs would:\n  write ~/projects/active/jobs/AGENTS.md\n  remove ~/projects/active/jobs/.claude/rules/old.md\nsync: permissions (~/projects) would:\n  write ~/projects/active/jobs/.claude/settings.json\n";

    #[test]
    fn groups_planned_changes_by_target() {
        let p = parse_diff(DIFF);
        assert_eq!(p["targets"].as_array().unwrap().len(), 3);
        assert_eq!(p["targets"][0]["id"], "runtime:claude");
        assert_eq!(p["targets"][0]["path"], "~/.claude");
        assert_eq!(p["targets"][0]["changes"], 3);
        assert_eq!(p["targets"][0]["verbs"]["copy"], 2);
        assert_eq!(p["targets"][1]["kind"], "project");
        assert_eq!(p["targets"][1]["verbs"]["remove"], 1);
        assert_eq!(p["targets"][2]["kind"], "permissions");
        assert_eq!(p["changes"], 6);
        assert_eq!(p["collisions"], 0);
        assert_eq!(p["omittedActions"], 0);
        assert!(blocked(&p).is_none());
        assert_eq!(p["fingerprint"], parse_diff(DIFF)["fingerprint"]);
    }

    #[test]
    fn refuses_on_collisions_and_hidden_actions() {
        let raw = format!("{DIFF}projects: note: collision ~/projects/active/c/.claude/skills/x/SKILL.md: project file kept\n");
        let p = parse_diff(&raw);
        assert_eq!(p["collisions"], 1);
        assert!(blocked(&p).unwrap().contains("collide"));
        let raw = format!("{DIFF}sync: codex (~/.codex) would:\n  set api_key = \"abc\"\n");
        let p = parse_diff(&raw);
        assert_eq!(p["omittedActions"], 1);
        assert!(blocked(&p).is_some());
    }

    #[test]
    fn hides_file_contents_and_values() {
        assert!(!safe_line("+a new line of a file"));
        assert!(!safe_line("-an old line"));
        assert!(!safe_line("@@ -1,2 +1,2 @@"));
        assert!(safe_line("  would copy ~/.claude/CLAUDE.md"));
        assert!(!safe_line("  token abc"));
        assert!(!safe_line("sync: env FOO would be set"));
        assert_eq!(safe_output("name = \"x\"\n+secret"), "name = [value omitted]");
    }

    #[test]
    fn a_held_lock_keeps_the_rest_of_the_preview() {
        let raw = "sync: claude (~/.claude) would:\n  would copy ~/.claude/skills/a/SKILL.md\nprojects: verdict: project registry or source write lock refused delivery: /r/.control-plane-write-lock: source write lock unavailable ([Errno 17] File exists)\n";
        let (kept, refused) = without_lock_refusals(raw);
        assert_eq!(refused, 1);
        let mut p = parse_diff(&kept);
        assert_eq!(p["targets"].as_array().unwrap().len(), 1);
        assert_eq!(blocked(&p), None);
        p["lockReason"] = json!("locked");
        assert_eq!(blocked(&p).as_deref(), Some("locked"));
    }

    #[test]
    fn reads_the_check_after_a_sync() {
        let v = verification("sync: verify: result: ok (12 verified, 0 drift, 0 skipped)\n", 0);
        assert_eq!(v["state"], "verified");
        let v = verification("sync: verify: result: drift (10 verified, 2 drift, 0 skipped)\n", 6);
        assert_eq!(v["state"], "drift");
        assert_eq!(verification("done\n", 0)["state"], "pending");
        assert_eq!(verification("sync: verify: result: ok (3 verified, 0 drift, 1 skipped)\n", 0)["state"], "incomplete");
    }
}
