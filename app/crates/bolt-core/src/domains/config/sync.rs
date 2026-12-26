//! Preview sync and Run sync: the real `stratarc` engine, called the way the Workbench's
//! `configuration-sync.mjs` calls it. The engine is not re-implemented here.

use super::files::{self, Ctx};
use crate::util::{self, Preview};
use anyhow::{bail, Result};
use once_cell::sync::Lazy;
use regex::Regex;
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::hash::{Hash, Hasher};
use std::path::{Path, PathBuf};

/// How to start the engine on this Mac.
#[derive(Debug, Clone)]
pub struct Engine {
    program: String,
    prefix: Vec<String>,
    /// As it would be typed, for previews.
    pub display: String,
}

/// The engine's source checkout: the `stratarcRoot` setting, else `stratarc` in one of the project folders.
pub fn engine_checkout(home: &Path) -> Option<PathBuf> {
    let holds = |p: &Path| p.join("stratarc/__init__.py").is_file();
    match util::settings().get("stratarcRoot").and_then(|v| v.as_str()).map(str::trim).filter(|s| !s.is_empty()) {
        Some(set) => Some(util::expand(set)).filter(|p| holds(p)),
        None => util::find_checkout(home, "stratarc", holds),
    }
}

impl Engine {
    /// The installed `stratarc`, else its source checkout run with a Python new enough for it.
    pub fn find(ctx: &Ctx) -> Option<Engine> {
        if util::has_tool("stratarc") {
            return Some(Engine { program: "stratarc".into(), prefix: vec![], display: "stratarc".into() });
        }
        let source = engine_checkout(&ctx.home)?;
        let python = ["python3.14", "python3.13", "python3.12", "python3.11"].iter().find(|p| util::has_tool(p))?;
        let path = format!("PYTHONPATH={}", source.display());
        Some(Engine {
            program: "/usr/bin/env".into(),
            prefix: vec![path.clone(), "PYTHONDONTWRITEBYTECODE=1".into(), python.to_string(), "-m".into(), "stratarc".into()],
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

    /// A made-up engine for the tests.
    #[cfg(test)]
    pub(super) fn at(program: &Path) -> Engine {
        Engine { program: program.to_string_lossy().to_string(), prefix: vec![], display: "stratarc".into() }
    }

    pub(super) fn run(&self, ctx: &Ctx, rest: &[&str], timeout: u64) -> Result<util::Output> {
        let args = self.args(ctx, rest);
        let refs: Vec<&str> = args.iter().map(|s| s.as_str()).collect();
        util::run(&self.program, &refs, Some(&ctx.root), timeout)
    }
}

pub fn engine_missing() -> Value {
    json!({
        "available": false,
        "ok": false,
        "message": "Nothing ran: the stratarc engine is not installed on this Mac.",
        "reason": "The stratarc engine that renders the source into each runtime is not installed.",
        "fix": "pipx install stratarc, or clone it into one of your project folders, and install Python 3.11 or newer.",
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

/// A hash of what the engine plans, independent of the order it printed things in: the engine prints its
/// notes (collisions among them) in a different order on each run. Each planned step keeps its target's
/// header, so moving a step from one target to another still changes the hash.
pub fn fingerprint(raw: &str) -> String {
    let mut header = "";
    let mut lines: Vec<String> = raw
        .lines()
        .map(|l| {
            if BLOCK.is_match(l) {
                header = l;
                l.to_string()
            } else if l.starts_with(char::is_whitespace) && !l.trim().is_empty() {
                format!("{header}\u{1f}{l}")
            } else {
                header = "";
                l.to_string()
            }
        })
        .collect();
    lines.sort();
    let mut h = std::collections::hash_map::DefaultHasher::new();
    lines.hash(&mut h);
    format!("{:016x}", h.finish())
}

/// How many collision lines a preview sends. The count says how many there are in all.
const COLLISION_LINES: usize = 200;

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
    // Sorted, so the list and the first one named in the refusal are the same on every run.
    let mut shown: Vec<String> = collisions.iter().filter(|l| safe_line(l)).map(|l| l.trim().to_string()).collect();
    shown.sort();
    shown.dedup();
    let truncated = shown.len() > COLLISION_LINES || shown.len() < collisions.len();
    shown.truncate(COLLISION_LINES);
    json!({
        "targets": targets,
        "changes": targets.iter().map(|t| t["changes"].as_u64().unwrap_or(0)).sum::<u64>(),
        "notes": notes.iter().filter(|n| !n.to_lowercase().contains("collision")).collect::<Vec<_>>(),
        "collisions": collisions.len(),
        "collisionLines": shown,
        "collisionLinesTruncated": truncated,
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

/// Where the last full preview's verdict is kept, so Drift can say a full sync is refused without a minute
/// of `stratarc diff` first.
fn verdict_file() -> PathBuf {
    util::data_dir().join("cache/config-sync-verdict.json")
}

/// Keeps what the last full preview decided: why a sync is refused, or that it is not.
pub fn remember_verdict(blocked_reason: Option<&str>) {
    let record = json!({ "blockedReason": blocked_reason, "at": chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, true) });
    let _ = util::write_private(&verdict_file(), record.to_string().as_bytes());
}

/// Why the last full preview refused a sync, when it did.
pub fn remembered_refusal() -> Option<String> {
    let v: Value = util::read_json(&verdict_file()).ok()?;
    let why = v.get("blockedReason")?.as_str()?;
    let when = v
        .get("at")
        .and_then(|a| a.as_str())
        .and_then(|a| chrono::DateTime::parse_from_rfc3339(a).ok())
        .map(|t| format!(" ({})", t.with_timezone(&chrono::Local).format("%-d %b, %H:%M")))
        .unwrap_or_default();
    Some(format!("The last sync preview{when} refused a full sync: {why} Preview the sync again once that is settled."))
}

/// Why a full sync would be refused now, as far as can be told without running the engine: the source's
/// write lock is held, or the last preview refused it.
pub fn refusal(ctx: &Ctx) -> Option<String> {
    let lock = ctx.rel(LOCK);
    if lock.exists() {
        return Some(format!("The source is locked for writing ({}), so a sync would be refused. If nothing is saving to the source, remove that empty folder, then preview the sync.", ctx.show(&lock)));
    }
    remembered_refusal()
}

/// `config.syncPreview {}`: read-only. Runs `stratarc diff`.
pub fn preview(ctx: &Ctx) -> Result<Value> {
    let Some(engine) = Engine::find(ctx) else { return Ok(engine_missing()) };
    let started = std::time::Instant::now();
    let (mut parsed, _) = diff(ctx, &engine)?;
    let reason = blocked(&parsed);
    remember_verdict(reason.as_deref());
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
    let verdict = blocked(&parsed);
    remember_verdict(verdict.as_deref());
    if let Some(expected) = util::arg_opt::<String>(args, "fingerprint") {
        if parsed["fingerprint"].as_str() != Some(expected.as_str()) {
            bail!("What a sync would change is different from the preview you looked at. Preview again, then run it.");
        }
    }
    if let Some(why) = verdict {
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

/// Standard output and standard error together: the engine prints its collision notes and refusals on the second.
fn engine_text(out: &util::Output) -> String {
    format!("{}{}", out.stdout, if out.stderr.trim().is_empty() { String::new() } else { format!("\n{}", out.stderr) })
}

/// What `projects --only <project> --check` plans, or why delivering it must not go ahead: the same refusals
/// as Run sync. `lock` words the refusal for a held write lock.
pub fn project_check(project: &str, raw: &str, code: i32, lock: impl Fn(usize) -> String) -> Result<Value> {
    let (kept, refused) = without_lock_refusals(raw);
    if refused > 0 {
        bail!("Nothing was written for {project}. {}", lock(refused));
    }
    if ![0, 1, 6].contains(&code) || ERRORS.is_match(&kept) {
        bail!("The preview for {project} failed, so nothing was written.\n{}", safe_output(&kept).chars().take(1200).collect::<String>());
    }
    let parsed = parse_diff(&kept);
    if let Some(why) = blocked(&parsed) {
        bail!("Nothing was written for {project}. {why}");
    }
    Ok(parsed)
}

/// `config.syncProject {project}`: delivers one project's configuration into its checkout.
pub fn run_project(ctx: &Ctx, args: &Value) -> Result<Value> {
    let project: String = util::arg(args, "project")?;
    if !files::valid_project_id(&project) || !ctx.rel(&format!("projects/roots/{project}")).is_dir() {
        bail!("{project} has no managed configuration in projects/roots, so there is nothing to sync.");
    }
    let Some(engine) = Engine::find(ctx) else { return Ok(engine_missing()) };
    // The engine's own check, read the way the full preview is read, so this path refuses what Run sync
    // refuses (a held lock, collisions, steps whose values cannot be shown) and the preview lists the steps.
    let checked = || -> Result<Value> {
        let check = engine.run(ctx, &["projects", "--only", &project, "--check"], 120)?;
        project_check(&project, &engine_text(&check), check.code, |n| lock_reason(ctx, n))
    };
    let plan = checked()?;
    let changes = plan["changes"].as_u64().unwrap_or(0);
    let mut steps: Vec<String> = plan["targets"].as_array().into_iter().flatten().flat_map(|t| t["lines"].as_array().cloned().unwrap_or_default()).filter_map(|l| l.as_str().map(|s| format!("# {s}"))).collect();
    if changes as usize > 40 {
        steps.truncate(40);
        steps.push(format!("# and {} more", changes as usize - 40));
    }
    let preview = Preview {
        effect: if changes == 0 {
            format!("{project}'s checkout already matches its managed configuration, so nothing would be written. Runtimes and other projects are not touched.")
        } else {
            format!("Delivers {project}'s configuration into its checkout: {changes} {} ({}), overwriting the generated files there. Runtimes and other projects are not touched.", if changes == 1 { "change" } else { "changes" }, plan["targets"].as_array().into_iter().flatten().filter_map(|t| t["summary"].as_str()).collect::<Vec<_>>().join("; "))
        },
        command: if steps.is_empty() { engine.line(ctx, &["projects", "--only", &project]) } else { format!("{}\n\n# would:\n{}", engine.line(ctx, &["projects", "--only", &project]), steps.join("\n")) },
        cwd: Some(ctx.show(&ctx.root)),
        destructive: true,
    };
    if let Some(v) = util::guard(args, &preview) {
        return Ok(v);
    }
    // Checked again: the tree may have changed while the person read the preview.
    checked()?;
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

    const DIFF: &str = "validate: 0 findings, 0 errors, 0 warnings, 0 info\nsync: claude: mcp server verdict is not rendered: installed by verdict, which writes it\nsync: claude (~/.claude) would:\n  would copy ~/.claude/CLAUDE.md\n  would copy ~/.claude/hooks/a.sh\n  would merge hooks.json into ~/.claude/settings.json\nprojects: jobs would:\n  write ~/projects/main/jobs/AGENTS.md\n  remove ~/projects/main/jobs/.claude/rules/old.md\nsync: permissions (~/projects) would:\n  write ~/projects/main/jobs/.claude/settings.json\n";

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
        let raw = format!("{DIFF}projects: note: collision ~/projects/main/c/.claude/skills/x/SKILL.md: project file kept\n");
        let p = parse_diff(&raw);
        assert_eq!(p["collisions"], 1);
        assert!(blocked(&p).unwrap().contains("collide"));
        let raw = format!("{DIFF}sync: codex (~/.codex) would:\n  set api_key = \"abc\"\n");
        let p = parse_diff(&raw);
        assert_eq!(p["omittedActions"], 1);
        assert!(blocked(&p).is_some());
    }

    #[test]
    fn collisions_are_sorted_capped_and_fingerprinted_without_order() {
        let notes: Vec<String> = (0..250).map(|i| format!("projects: note: collision ~/p/c/.claude/skills/s{i:03}/SKILL.md: project file kept")).collect();
        let forward = format!("{DIFF}{}\n", notes.join("\n"));
        let mut reversed_notes = notes.clone();
        reversed_notes.reverse();
        let reversed = format!("{DIFF}{}\n", reversed_notes.join("\n"));
        let (a, b) = (parse_diff(&forward), parse_diff(&reversed));
        assert_eq!(a["collisions"], 250);
        assert_eq!(a["collisionLines"].as_array().unwrap().len(), 200);
        assert_eq!(a["collisionLinesTruncated"], true);
        assert_eq!(a["collisionLines"], b["collisionLines"]);
        assert!(a["collisionLines"][0].as_str().unwrap().contains("s000"));
        assert_eq!(blocked(&a), blocked(&b));
        assert_eq!(a["fingerprint"], b["fingerprint"]);
        // A changed plan changes the hash, and so does a step moved to another target.
        assert_ne!(parse_diff(&forward.replace("s001", "s999"))["fingerprint"], a["fingerprint"]);
        let moved = DIFF.replace("  would copy ~/.claude/hooks/a.sh\n", "").replace("  write ~/projects/main/jobs/AGENTS.md\n", "  write ~/projects/main/jobs/AGENTS.md\n  would copy ~/.claude/hooks/a.sh\n");
        assert_ne!(fingerprint(&moved), fingerprint(DIFF));
        assert_eq!(parse_diff(DIFF)["collisionLinesTruncated"], false);
    }

    #[test]
    fn a_project_sync_refuses_what_run_sync_refuses() {
        let lock = |n: usize| format!("locked {n}");
        let plan = "projects: jobs would:\n  write ~/p/jobs/AGENTS.md\n  remove ~/p/jobs/.claude/rules/old.md\n";
        let ok = project_check("jobs", plan, 1, lock).unwrap();
        assert_eq!(ok["changes"], 2);
        assert_eq!(ok["targets"][0]["lines"][0], "write ~/p/jobs/AGENTS.md");
        // Collision notes arrive on standard error, after the plan.
        let collide = format!("{plan}\nprojects: note: collision ~/p/jobs/.claude/skills/x/SKILL.md: project file kept\n");
        assert!(project_check("jobs", &collide, 1, lock).unwrap_err().to_string().contains("collide"));
        let hidden = "projects: jobs would:\n  set api_key = \"abc\"\n";
        assert!(project_check("jobs", hidden, 1, lock).unwrap_err().to_string().contains("cannot be shown"));
        let locked = "projects: jobs: project registry or source write lock refused delivery: /r/.control-plane-write-lock: source write lock unavailable\n";
        assert!(project_check("jobs", locked, 1, lock).unwrap_err().to_string().contains("locked 1"));
        assert!(project_check("jobs", "error: bad\n", 3, lock).unwrap_err().to_string().contains("failed"));
        assert_eq!(project_check("jobs", "projects: jobs: current\n", 0, lock).unwrap()["changes"], 0);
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
