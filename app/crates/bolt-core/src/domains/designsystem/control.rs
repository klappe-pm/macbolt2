//! The component picker: which shared components each project has switched on.
//!
//! Talks to `component-control/src/cli.mjs` in the shared-components checkout, which prints JSON marked
//! `component-control/1`. Reading never changes anything. A change is planned first, shown as a diff, and
//! then sent as a pull request from a temporary worktree: the checkout itself and `main` are never written.

use super::{clean, is_worktree, name_of};
use crate::util::{self, Output, Preview};
use anyhow::{anyhow, Result};
use serde_json::{json, Value};
use std::hash::{Hash, Hasher};
use std::path::{Path, PathBuf};

const SCHEMA: &str = "component-control/1";
const REGISTER: &str = "registry/projects.json";
const CLI_SECS: u64 = 20;

/// The `sharedComponentsRoot` setting wins, but only for a git checkout that holds the component-control command line,
/// since MacBolt runs that script: a typo must not point it at some other folder's code.
pub(super) fn checkout() -> Option<PathBuf> {
    if let Some(set) = util::settings().get("sharedComponentsRoot").and_then(|v| v.as_str()).map(str::trim).filter(|s| !s.is_empty()) {
        let p = util::expand(set);
        if p.join(".git").exists() && cli_of(&p).is_some() {
            return Some(p);
        }
    }
    util::find_repos().into_iter().find(|r| !is_worktree(r) && name_of(r) == "shared-components")
}

/// The command line inside `component-control/`.
fn cli_of(repo: &Path) -> Option<PathBuf> {
    command_of(repo, "component-control")
}

/// The command line of one component of the checkout: the `bin` of its package.json, when it stays inside its folder.
pub(super) fn command_of(repo: &Path, component: &str) -> Option<PathBuf> {
    let folder = repo.join(component);
    let pkg = util::read_json::<Value>(&folder.join("package.json")).ok()?;
    let bin = match pkg.get("bin")? {
        Value::String(s) => s.clone(),
        Value::Object(o) => o.values().find_map(|v| v.as_str())?.to_string(),
        _ => return None,
    };
    let path = clean(&folder.join(bin));
    (path.is_file() && path.starts_with(&folder)).then_some(path)
}

/// The checkout and its command line, or why there is none and what to do about it.
fn locate(checkout: Option<PathBuf>) -> std::result::Result<(PathBuf, PathBuf), (String, String)> {
    let missing = "component-control is not installed yet".to_string();
    let Some(repo) = checkout else {
        return Err((missing, "Clone klappe-pm/shared-components into a projects folder. MacBolt looks for its component-control folder.".into()));
    };
    let Some(cli) = cli_of(&repo) else {
        return Err((missing, "This shared-components checkout has no component-control command yet. Pull it to get the latest.".into()));
    };
    if !util::has_tool("node") {
        return Err(("Node is not installed".into(), "brew install node".into()));
    }
    Ok((repo, cli))
}

fn located() -> Result<(PathBuf, PathBuf)> {
    locate(checkout()).map_err(|(reason, fix)| anyhow!("{reason}. {fix}"))
}

fn last_line(out: &Output) -> String {
    // A wrong command line prints its message first and the usage after it.
    let text = out.stderr.trim();
    let line = if out.code == 2 { text.lines().next() } else { text.lines().last() };
    line.unwrap_or("it gave no message").to_string()
}

/// Runs the command and checks that the answer is the JSON this version of MacBolt knows.
fn ask(repo: &Path, cli: &Path, args: &[String]) -> Result<Value> {
    let cli = cli.to_string_lossy();
    let mut all: Vec<&str> = vec![&cli];
    all.extend(args.iter().map(|a| a.as_str()));
    let out = util::run("node", &all, Some(repo), CLI_SECS)?;
    if !out.ok {
        return Err(anyhow!("component-control {}: {}", args.first().map(|s| s.as_str()).unwrap_or(""), last_line(&out)));
    }
    let v: Value = serde_json::from_str(out.stdout.trim()).map_err(|_| anyhow!("component-control did not answer with JSON"))?;
    match v.get("schema").and_then(|s| s.as_str()) {
        Some(SCHEMA) => Ok(v),
        other => Err(anyhow!("component-control answered in the format {}, and this version of MacBolt reads {SCHEMA}", other.unwrap_or("(none)"))),
    }
}

fn words(list: &[&str]) -> Vec<String> {
    list.iter().map(|s| s.to_string()).collect()
}

/// The projects in the register, with the folder resolved so a row can link to the project screen.
/// A checkout from before the `projects` command existed is read from its file instead.
fn register(repo: &Path, cli: &Path) -> Result<Vec<Value>> {
    let doc = ask(repo, cli, &words(&["projects"])).or_else(|_| util::read_json::<Value>(&repo.join(REGISTER)))?;
    let list = doc.get("projects").and_then(|p| p.as_array()).ok_or_else(|| anyhow!("{REGISTER} has no projects list"))?;
    Ok(list
        .iter()
        .filter_map(|p| {
            let name = p.get("name")?.as_str()?;
            let path = p.get("path").and_then(|v| v.as_str()).unwrap_or("");
            let folder = util::expand(path);
            Some(json!({
                "name": name,
                "path": path,
                "project": if !path.is_empty() && folder.is_dir() { json!(folder.to_string_lossy()) } else { Value::Null },
                "github": p.get("github").filter(|g| g.as_str() != Some("")).cloned().unwrap_or(Value::Null),
                "components": p.get("components").cloned().unwrap_or_else(|| json!([])),
            }))
        })
        .collect())
}

/// ds.componentControl: every shared component, the registered projects and the new-project template.
pub(super) fn overview(_args: &Value) -> Result<Value> {
    Ok(overview_in(checkout()))
}

pub(super) fn overview_in(checkout: Option<PathBuf>) -> Value {
    let path = checkout.as_deref().map(util::tilde);
    let project = checkout.as_ref().map(|c| c.to_string_lossy().to_string());
    let none = |reason: String, fix: String| json!({ "available": false, "reason": reason, "fix": fix, "checkout": path, "project": project, "components": [], "projects": [] });
    let (repo, cli) = match locate(checkout.clone()) {
        Ok(found) => found,
        Err((reason, fix)) => return none(reason, fix),
    };
    let read = || -> Result<Value> {
        let (list, template) = std::thread::scope(|s| {
            let list = s.spawn(|| ask(&repo, &cli, &words(&["list"])));
            let template = ask(&repo, &cli, &words(&["template"]));
            (list.join().unwrap_or_else(|_| Err(anyhow!("component-control stopped"))), template)
        });
        let projects = register(&repo, &cli)?;
        Ok(json!({
            "available": true,
            "checkout": path,
            "project": project,
            "components": with_users(list?["components"].take(), &projects),
            "projects": projects,
            // A register with a broken template still has a list worth showing.
            "template": template.ok(),
        }))
    };
    read().unwrap_or_else(|e| none(e.to_string(), "Pull shared-components, then read again.".into()))
}

/// Each component with `usedBy` (`{name, project}` per registered project that has it on) and `projects`,
/// their count, so the page and the dependencies domain need not work it out from the register.
fn with_users(mut components: Value, projects: &[Value]) -> Value {
    if let Some(list) = components.as_array_mut() {
        for c in list.iter_mut() {
            let name = c["name"].as_str().unwrap_or("").to_string();
            let used: Vec<Value> = projects
                .iter()
                .filter(|p| p["components"].as_array().is_some_and(|a| a.iter().any(|x| x.as_str() == Some(name.as_str()))))
                .map(|p| json!({ "name": p["name"], "project": p["project"] }))
                .collect();
            c["projects"] = json!(used.len());
            c["usedBy"] = Value::Array(used);
        }
    }
    components
}

/// ds.controlProject { name }: what is on and off for one registered project.
pub(super) fn project(args: &Value) -> Result<Value> {
    let name: String = util::arg(args, "name")?;
    let (repo, cli) = located()?;
    project_in(&repo, &cli, &name)
}

/// A name the register does not hold is a state with a way back, not a failure.
fn project_in(repo: &Path, cli: &Path, name: &str) -> Result<Value> {
    let Some(entry) = register(repo, cli)?.into_iter().find(|p| p["name"] == json!(name)) else {
        return Ok(json!({
            "available": false,
            "project": name,
            "reason": format!("{name} is not in the register"),
            "fix": format!("Pick a project from the component picker. The register is {REGISTER} in shared-components."),
        }));
    };
    let mut v = ask(repo, cli, &[words(&["show"]), vec![format!("--project={name}")]].concat())?;
    v["available"] = json!(true);
    v["entry"] = entry;
    Ok(v)
}

/// The arguments `plan` and `apply` share. `--flag=value` keeps a value from being read as a flag.
fn change_args(args: &Value) -> Result<(String, Vec<String>)> {
    let text = |key: &str| util::arg_opt::<String>(args, key).filter(|s| !s.trim().is_empty());
    let mut out = vec![];
    let name = match (text("name"), text("newName")) {
        (Some(name), None) => {
            out.push(format!("--project={name}"));
            name
        }
        (None, Some(name)) => {
            out.push(format!("--new={name}"));
            let path = text("path").ok_or_else(|| anyhow!("Choose the folder of the new project."))?;
            out.push(format!("--path={path}"));
            for key in ["github", "template"] {
                if let Some(v) = text(key) {
                    out.push(format!("--{key}={v}"));
                }
            }
            name
        }
        _ => return Err(anyhow!("Give either a registered project or a new one.")),
    };
    let ok = name.starts_with(|c: char| c.is_ascii_lowercase()) && name.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-');
    if !ok {
        return Err(anyhow!("A project name uses lower case letters, digits and single hyphens."));
    }
    for key in ["on", "off", "set"] {
        for v in util::arg_opt::<Vec<String>>(args, key).unwrap_or_default() {
            out.push(format!("--{key}={v}"));
        }
    }
    Ok((name, out))
}

/// ds.controlPlan: what a change would do. Writes nothing.
pub(super) fn plan(args: &Value) -> Result<Value> {
    let (_, change) = change_args(args)?;
    let (repo, cli) = located()?;
    ask(&repo, &cli, &[words(&["plan"]), change].concat())
}

/// The same change always gets the same branch, so it cannot be sent twice by accident.
fn branch_for(name: &str, diff: &str) -> String {
    let mut h = std::collections::hash_map::DefaultHasher::new();
    diff.hash(&mut h);
    format!("component-control/{name}-{:08x}", h.finish() as u32)
}

/// ds.controlApply: opens a pull request with the change. Needs the `diff` the person reviewed.
pub(super) fn apply(args: &Value) -> Result<Value> {
    let (repo, _) = located()?;
    apply_in(&repo, args, "gh")
}

fn apply_in(repo: &Path, args: &Value, gh: &str) -> Result<Value> {
    let (name, change) = change_args(args)?;
    let diff: String = util::arg(args, "diff")?;
    if diff.trim().is_empty() {
        return Err(anyhow!("There is no change to send."));
    }
    let branch = branch_for(&name, &diff);
    let tree = util::data_dir().join("worktrees").join(branch.replace('/', "-"));
    let tree_s = tree.to_string_lossy().to_string();
    let title = format!("Choose shared components for {name}");
    let body = "Changes which shared components the project has switched on. Only the register changes; nothing is installed in the project.";
    let apply_args = [words(&["component-control/src/cli.mjs", "apply"]), change, words(&["--apply"])].concat();
    let line = |program: &str, a: &[&str]| util::shell_line(program, a);
    let apply_refs: Vec<&str> = apply_args.iter().map(|s| s.as_str()).collect();
    let pr = ["pr", "create", "--base", "main", "--head", &branch, "--title", &title, "--body", body];
    let preview = Preview {
        effect: format!("Pushes the branch {branch} to GitHub and opens a pull request that changes {REGISTER} for {name}. Your checkout and main stay as they are."),
        command: [
            line("git", &["fetch", "origin", "main"]),
            line("git", &["worktree", "add", "-b", &branch, &tree_s, "origin/main"]),
            format!("cd {}", util::shell_quote(&tree_s)),
            line("node", &apply_refs),
            line("git", &["commit", "-m", &title, "--", REGISTER]),
            line("git", &["push", "-u", "origin", &branch]),
            line("gh", &pr),
        ]
        .join("\n"),
        cwd: Some(util::tilde(repo)),
        destructive: true, // it publishes, so the person confirms first
    };
    if let Some(v) = util::guard(args, &preview) {
        return Ok(v);
    }

    // gh opens the pull request after the push, so it is checked first: a branch on GitHub with no pull request
    // would otherwise be left behind, and the same change refused from then on.
    if !util::has_tool(gh) {
        return Ok(not_ready("gh is not installed, so no pull request can be opened. Nothing was sent", "brew install gh"));
    }
    if !util::run(gh, &["auth", "status"], Some(repo), 30).map(|o| o.ok).unwrap_or(false) {
        return Ok(not_ready("gh is not signed in to GitHub, so no pull request can be opened. Nothing was sent", "gh auth login"));
    }

    let step = |program: &str, a: &[&str], cwd: &Path, secs: u64, what: &str| -> Result<Output> {
        let out = util::run(program, a, Some(cwd), secs)?;
        if out.ok { Ok(out) } else { Err(anyhow!("{what}: {}", last_line(&out))) }
    };
    step("git", &["fetch", "origin", "main"], repo, 60, "GitHub could not be read")?;
    let exists = util::run("git", &["ls-remote", "--exit-code", "--heads", "origin", &branch], Some(repo), 30)?;
    if exists.ok {
        // Sent before: say where its pull request is, or that it has none yet and how to open one.
        let listed = step(gh, &["pr", "list", "--head", &branch, "--state", "all", "--json", "url", "--jq", ".[0].url"], repo, 60, "gh")?;
        let url = listed.stdout.lines().map(str::trim).find(|l| l.starts_with("https://")).map(String::from);
        return match url {
            Some(url) => {
                let mut v = util::done(&format!("This change was already sent: {url}"), None);
                v["url"] = json!(url);
                v["branch"] = json!(branch);
                Ok(v)
            }
            None => {
                // A state with its fix: the exact command, kept whole (an error's text is cut short on screen).
                let mut v = not_ready(&format!("The branch {branch} is on GitHub but has no pull request"), &format!("cd {} && {}", util::shell_quote(&repo.to_string_lossy()), line("gh", &pr)));
                v["message"] = json!(format!("{branch} is on GitHub but has no pull request yet"));
                v["branch"] = json!(branch);
                Ok(v)
            }
        };
    }
    std::fs::create_dir_all(tree.parent().unwrap_or(&tree))?;
    step("git", &["worktree", "add", "-b", &branch, &tree_s, "origin/main"], repo, 60, "A temporary copy could not be made")?;

    // `Some` holds the change as it is on main now, when that is not the one the person reviewed.
    let sent = (|| -> Result<Option<String>> {
        let cli = cli_of(&tree).ok_or_else(|| anyhow!("main on GitHub has no component-control command"))?;
        // Same tool, but the one on main, pointed at the copy.
        let made = ask(&tree, &cli, &apply_args[1..])?;
        if made["applied"] != json!(true) {
            return Err(anyhow!("main on GitHub already has this change, so there is nothing to send. Pull shared-components to see it."));
        }
        let now = made["diff"].as_str().ok_or_else(|| anyhow!("component-control gave no diff, so nothing was sent"))?;
        if now != diff {
            return Ok(Some(now.to_string()));
        }
        step("git", &["commit", "-m", &title, "--", REGISTER], &tree, 60, "The change could not be committed")?;
        step("git", &["push", "-u", "origin", &branch], &tree, 120, "The branch could not be pushed")?;
        Ok(None)
    })();
    let opened = sent.map(|moved| match moved {
        Some(now) => Err(now),
        None => Ok(step(gh, &pr, &tree, 60, "gh")),
    });

    // The copy and the local branch were made above, so they are ours to remove.
    let _ = util::run("git", &["worktree", "remove", "--force", &tree_s], Some(repo), 30);
    let _ = util::run("git", &["branch", "-D", &branch], Some(repo), 30);

    let opened = match opened? {
        Ok(opened) => opened,
        Err(now) => {
            let mut v = util::done("The register changed on GitHub, so nothing was sent. Check the new change, then send it.", None);
            v["ok"] = json!(false);
            v["diff"] = json!(now);
            return Ok(v);
        }
    };
    match opened {
        Ok(out) => {
            let url = out.stdout.lines().rev().find(|l| l.starts_with("https://")).map(|l| l.trim().to_string());
            let mut v = util::done(&format!("Pull request opened for {name}"), Some(&out));
            v["url"] = json!(url);
            v["branch"] = json!(branch);
            Ok(v)
        }
        Err(e) => Err(anyhow!("The branch {branch} is on GitHub, but the pull request was not opened ({e}). Open it from that branch.")),
    }
}

/// An action that could not start because a tool is missing or signed out: a state with its fix, and nothing done.
fn not_ready(reason: &str, fix: &str) -> Value {
    json!({ "available": false, "ok": false, "reason": reason, "fix": fix, "message": format!("{reason}. {fix}") })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    const CLI: &str = r#"
import { readFileSync, writeFileSync } from 'node:fs'
const [cmd, ...rest] = process.argv.slice(2)
if (rest.includes('--json')) { console.error("Unknown option '--json'\nUsage: x"); process.exit(2) }
const say = (o) => console.log(JSON.stringify({ schema: 'component-control/1', command: cmd, ...o }))
const file = new URL('../../registry/projects.json', import.meta.url)
const text = readFileSync(file, 'utf8')
if (cmd === 'list') say({ components: [{ name: 'waitlist', version: '0.1.0', summary: 'A list', requires: [], options: {} }] })
else if (cmd === 'template') say({ template: 'default', on: [], offered: ['waitlist'] })
else if (cmd === 'show') { if (!rest.includes('--project=shop')) { console.error('no project named that'); process.exit(1) } say({ project: 'shop', components: [{ name: 'waitlist', state: 'off' }] }) }
else if (cmd === 'plan' || cmd === 'apply') {
  const next = text.replace('"components":[]', '"components":["waitlist"]')
  if (rest.includes('--apply')) writeFileSync(file, next)
  say({ ok: true, applied: rest.includes('--apply'), changed: next !== text, diff: '+waitlist ' + text.length })
} else { console.error('unknown command: ' + cmd); process.exit(2) }
"#;

    fn git(cwd: &Path, a: &[&str]) -> String {
        let out = util::run("git", a, Some(cwd), 30).unwrap();
        assert!(out.ok, "git {a:?}: {}", out.stderr);
        out.stdout.trim().to_string()
    }

    /// A checkout with the picker in it, and a bare repository standing in for GitHub.
    fn repo(dir: &Path) -> PathBuf {
        let repo = dir.join("shared-components");
        for (file, text) in [
            ("component-control/package.json", r#"{"type":"module","bin":{"component-control":"./src/cli.mjs"}}"#),
            ("component-control/src/cli.mjs", CLI),
            (REGISTER, r#"{"projects":[{"name":"shop","path":"/nowhere/shop","components":[]}]}"#),
        ] {
            let p = repo.join(file);
            fs::create_dir_all(p.parent().unwrap()).unwrap();
            fs::write(p, text).unwrap();
        }
        let bare = dir.join("origin.git");
        git(dir, &["init", "-q", "--bare", "-b", "main", &bare.to_string_lossy()]);
        git(&repo, &["init", "-q", "-b", "main"]);
        git(&repo, &["config", "user.email", "test@example.com"]);
        git(&repo, &["config", "user.name", "Test"]);
        git(&repo, &["config", "commit.gpgsign", "false"]);
        git(&repo, &["add", "."]);
        git(&repo, &["commit", "-qm", "start"]);
        git(&repo, &["remote", "add", "origin", &bare.to_string_lossy()]);
        git(&repo, &["push", "-q", "origin", "main"]);
        repo
    }

    fn fake_gh(dir: &Path, text: &str) -> String {
        use std::os::unix::fs::PermissionsExt;
        let p = dir.join("fake-gh");
        fs::write(&p, format!("#!/bin/sh\n{text}\n")).unwrap();
        fs::set_permissions(&p, fs::Permissions::from_mode(0o755)).unwrap();
        p.to_string_lossy().to_string()
    }

    /// Runs `f` with changes allowed and MacBolt's own folder in `dir`, then puts the environment back.
    fn live<T>(dir: &Path, f: impl FnOnce() -> T) -> T {
        let _lock = util::test_lock();
        let old: Vec<(&str, Option<String>)> = ["BOLT_DRY_RUN", "BOLT_DATA_DIR"].iter().map(|k| (*k, std::env::var(k).ok())).collect();
        std::env::remove_var("BOLT_DRY_RUN");
        std::env::set_var("BOLT_DATA_DIR", dir.join("data"));
        let out = std::panic::catch_unwind(std::panic::AssertUnwindSafe(f));
        for (k, v) in old {
            match v {
                Some(v) => std::env::set_var(k, v),
                None => std::env::remove_var(k),
            }
        }
        out.unwrap_or_else(|e| std::panic::resume_unwind(e))
    }

    #[test]
    fn says_what_is_missing() {
        assert_eq!(overview_in(None)["available"], false);
        let dir = tempfile::tempdir().unwrap();
        let v = overview_in(Some(dir.path().to_path_buf()));
        assert_eq!(v["available"], false);
        assert!(v["fix"].as_str().unwrap().contains("Pull"));
    }

    #[test]
    fn lists_components_and_registered_projects() {
        let dir = tempfile::tempdir().unwrap();
        let v = overview_in(Some(repo(dir.path())));
        assert_eq!(v["available"], true, "{v}");
        assert_eq!(v["components"][0]["name"], "waitlist");
        assert_eq!(v["projects"][0]["name"], "shop");
        assert_eq!(v["projects"][0]["project"], Value::Null);
        assert_eq!(v["template"]["template"], "default");
    }

    #[test]
    fn counts_the_projects_that_have_each_component_on() {
        let dir = tempfile::tempdir().unwrap();
        let v = overview_in(Some(repo(dir.path())));
        assert_eq!(v["components"][0]["projects"], 0);
        let projects = vec![json!({ "name": "shop", "project": "/p/shop", "components": ["waitlist"] }), json!({ "name": "blog", "project": null, "components": [] })];
        let c = with_users(json!([{ "name": "waitlist" }, { "name": "billing" }]), &projects);
        assert_eq!(c[0]["projects"], 1);
        assert_eq!(c[0]["usedBy"][0]["project"], "/p/shop");
        assert_eq!(c[1]["projects"], 0);
        assert_eq!(c[1]["usedBy"], json!([]));
    }

    #[test]
    fn another_format_is_refused() {
        let dir = tempfile::tempdir().unwrap();
        let repo = repo(dir.path());
        let cli = repo.join("component-control/src/cli.mjs");
        fs::write(&cli, "console.log(JSON.stringify({schema:'component-control/2'}))").unwrap();
        assert!(ask(&repo, &cli, &words(&["list"])).unwrap_err().to_string().contains("component-control/2"));
    }

    #[test]
    fn change_arguments_cannot_become_flags() {
        let (name, a) = change_args(&json!({ "name": "shop", "on": ["--apply"], "set": ["billing.mode=live"] })).unwrap();
        assert_eq!(name, "shop");
        assert_eq!(a, ["--project=shop", "--on=--apply", "--set=billing.mode=live"]);
        assert!(change_args(&json!({ "name": "../up" })).is_err());
        assert!(change_args(&json!({ "name": "a", "newName": "b" })).is_err());
        assert!(change_args(&json!({ "newName": "b" })).unwrap_err().to_string().contains("folder"));
    }

    #[test]
    fn unconfirmed_changes_nothing() {
        let dir = tempfile::tempdir().unwrap();
        let repo = repo(dir.path());
        live(dir.path(), || {
            let v = apply_in(&repo, &json!({ "name": "shop", "on": ["waitlist"], "diff": "x" }), "false").unwrap();
            assert_eq!(v["preview"]["destructive"], true);
            assert!(v["preview"]["command"].as_str().unwrap().contains("gh pr create --base main"));
        });
        assert_eq!(git(&repo, &["branch", "--list"]), "* main");
    }

    #[test]
    fn sends_a_pull_request_and_leaves_the_checkout_alone() {
        let dir = tempfile::tempdir().unwrap();
        let repo = repo(dir.path());
        let gh = fake_gh(dir.path(), "echo https://example.com/pull/1");
        let before = fs::read_to_string(repo.join(REGISTER)).unwrap();
        let diff = format!("+waitlist {}", before.len());
        let args = json!({ "name": "shop", "on": ["waitlist"], "diff": diff, "confirm": true });
        live(dir.path(), || {
            let v = apply_in(&repo, &args, &gh).unwrap();
            assert_eq!(v["url"], "https://example.com/pull/1");
            // The same change again is recognised, and its pull request named.
            let again = apply_in(&repo, &args, &gh).unwrap();
            assert!(again["message"].as_str().unwrap().contains("already sent"), "{again}");
            assert_eq!(again["url"], "https://example.com/pull/1");
        });
        let branch = branch_for("shop", &diff);
        let origin = dir.path().join("origin.git");
        assert!(git(&origin, &["show", &format!("{branch}:{REGISTER}")]).contains(r#"["waitlist"]"#));
        assert!(!git(&origin, &["show", &format!("main:{REGISTER}")]).contains("waitlist"));
        assert_eq!(fs::read_to_string(repo.join(REGISTER)).unwrap(), before);
        assert_eq!(git(&repo, &["branch", "--list"]), "* main");
        assert_eq!(git(&repo, &["worktree", "list"]).lines().count(), 1);
    }

    #[test]
    fn shows_the_new_change_when_main_moved_and_sends_it_after_a_second_yes() {
        let dir = tempfile::tempdir().unwrap();
        let repo = repo(dir.path());
        let gh = fake_gh(dir.path(), "echo https://example.com/pull/2");
        let send = |diff: &str| apply_in(&repo, &json!({ "name": "shop", "on": ["waitlist"], "diff": diff, "confirm": true }), &gh).unwrap();
        live(dir.path(), || {
            let v = send("+reviewed before main moved");
            assert_eq!(v["ok"], false);
            assert_eq!(v["url"], Value::Null);
            assert_eq!(git(&dir.path().join("origin.git"), &["branch", "--list"]), "* main", "nothing was pushed");
            assert_eq!(git(&repo, &["worktree", "list"]).lines().count(), 1);
            assert_eq!(send(v["diff"].as_str().unwrap())["url"], "https://example.com/pull/2");
        });
    }

    #[test]
    fn reads_projects_from_the_command_when_it_has_one() {
        let dir = tempfile::tempdir().unwrap();
        let repo = repo(dir.path());
        let cli = repo.join("component-control/src/cli.mjs");
        fs::write(&cli, "console.log(JSON.stringify({schema:'component-control/1',projects:[{name:'asked',displayName:'',path:'~/x',github:'',components:[]}]}))").unwrap();
        let v = register(&repo, &cli).unwrap();
        assert_eq!(v[0]["name"], "asked");
        assert_eq!(v[0]["github"], Value::Null);
    }

    #[test]
    fn says_where_the_branch_is_when_the_pull_request_fails() {
        let dir = tempfile::tempdir().unwrap();
        let repo = repo(dir.path());
        // Signed in, lists no pull request, and fails to create one.
        let gh = fake_gh(dir.path(), r#"case "$1 $2" in "auth status"|"pr list") exit 0;; esac; echo could not create >&2; exit 1"#);
        let diff = format!("+waitlist {}", fs::read_to_string(repo.join(REGISTER)).unwrap().len());
        let args = json!({ "name": "shop", "on": ["waitlist"], "diff": diff, "confirm": true });
        live(dir.path(), || {
            let e = apply_in(&repo, &args, &gh).unwrap_err().to_string();
            assert!(e.contains("is on GitHub") && e.contains("could not create"), "{e}");
            // Sending it again says the branch has no pull request and how to open one, not "look for it".
            let again = apply_in(&repo, &args, &gh).unwrap();
            assert_eq!(again["ok"], false);
            assert!(again["reason"].as_str().unwrap().contains("has no pull request"), "{again}");
            assert!(again["fix"].as_str().unwrap().contains("gh pr create --base main"), "{again}");
        });
    }

    #[test]
    fn checks_gh_before_pushing_anything() {
        let dir = tempfile::tempdir().unwrap();
        let repo = repo(dir.path());
        let diff = format!("+waitlist {}", fs::read_to_string(repo.join(REGISTER)).unwrap().len());
        let args = json!({ "name": "shop", "on": ["waitlist"], "diff": diff, "confirm": true });
        let signed_out = fake_gh(dir.path(), "echo not logged in >&2; exit 1");
        live(dir.path(), || {
            let v = apply_in(&repo, &args, &signed_out).unwrap();
            assert_eq!(v["available"], false);
            assert_eq!(v["fix"], "gh auth login");
            let v = apply_in(&repo, &args, &dir.path().join("no-gh").to_string_lossy()).unwrap();
            assert_eq!(v["fix"], "brew install gh");
        });
        assert_eq!(git(&dir.path().join("origin.git"), &["branch", "--list"]), "* main", "nothing was pushed");
    }

    #[test]
    fn a_name_not_in_the_register_is_a_state() {
        let dir = tempfile::tempdir().unwrap();
        let repo = repo(dir.path());
        let cli = repo.join("component-control/src/cli.mjs");
        let v = project_in(&repo, &cli, "nope").unwrap();
        assert_eq!(v["available"], false);
        assert_eq!(v["reason"], "nope is not in the register");
        let shop = project_in(&repo, &cli, "shop").unwrap();
        assert_eq!(shop["available"], true);
        assert_eq!(shop["entry"]["name"], "shop");
    }
}
