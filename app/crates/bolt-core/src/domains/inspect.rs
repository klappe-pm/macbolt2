//! inspect: provenance helpers for the page. `inspect.open` opens a source file in the editor and
//! `inspect.reveal` shows it in Finder, each after checking the path is under a known project, MacBolt's
//! data folder, ~/.claude, ~/.codex, the agent-runtime-config tree or is a launchd job's plist (the Jobs
//! screen's sources). `inspect.describe` says what the
//! core knows about a command name without running it.

use crate::domains::config;
use crate::util::{self, Preview};
use anyhow::{bail, Result};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};

pub fn dispatch(cmd: &str, args: &Value) -> Option<anyhow::Result<Value>> {
    match cmd {
        "inspect.open" => Some(open(args)),
        "inspect.reveal" => Some(reveal(args)),
        "inspect.describe" => Some(describe(args)),
        _ => None,
    }
}

const REFUSED: &str = "MacBolt only opens files inside your projects, its own data folder, ~/.claude, ~/.codex, the agent-runtime-config tree or a launchd job's plist.";

/// Command prefixes the core answers, and the module that owns each. Only prefixes a dispatcher matches
/// belong here (a bare module name such as `planning` is not a command prefix). `describe` reads this;
/// nothing runs. A new prefix needs one line here.
const DOMAINS: &[(&str, &str)] = &[
    ("projects", "projects"), ("repos", "changes"), ("running", "running"), ("containers", "running"), ("jobs", "running"),
    ("pulls", "changes"), ("sessions", "sessions"), ("prompts", "sessions"), ("setups", "sessions"), ("config", "config"),
    ("drift", "config"), ("usage", "usage"), ("spaces", "spaces"), ("accounts", "connections"), ("dns", "connections"),
    ("vercel", "connections"), ("supabase", "connections"), ("plan", "planning"), ("todos", "planning"), ("calendar", "planning"),
    ("ds", "designsystem"), ("commands", "library"), ("settings", "library"), ("overview", "overview"), ("workspaces", "workspaces"),
    ("views", "views"), ("agents", "agents"), ("hooks", "agents"), ("reports", "reports"), ("deps", "deps"), ("inspect", "inspect"),
];

/// Folders a path may be under besides a known project: MacBolt's data, the agent homes and the config tree.
fn allowed_roots() -> Vec<PathBuf> {
    let home = util::home();
    let mut roots = vec![util::data_dir(), home.join(".claude"), home.join(".codex")];
    roots.extend(config::source_root());
    roots.extend(config::engine_root().filter(|p| p.is_dir()));
    roots
}

/// The nearest folder at or above `real` that holds a `.git`: the project the path belongs to, if any.
fn project_root(real: &Path) -> Option<&Path> {
    let mut cur = Some(real);
    while let Some(p) = cur {
        if p.join(".git").exists() {
            return Some(p);
        }
        cur = p.parent();
    }
    None
}

/// Folders whose `.plist` files may be opened: the launchd jobs the Jobs screen lists, with each job's
/// plist as its source.
fn launchd_folders() -> Vec<PathBuf> {
    let mut dirs = vec![util::home().join("Library/LaunchAgents")];
    dirs.extend(["/Library/LaunchAgents", "/Library/LaunchDaemons"].map(PathBuf::from));
    dirs
}

/// True when `real` is a launchd job's plist file, directly inside one of `folders`.
fn is_launchd_plist(real: &Path, folders: &[PathBuf]) -> bool {
    real.extension().is_some_and(|e| e == "plist")
        && real.is_file()
        && real.parent().is_some_and(|parent| folders.iter().any(|f| f.canonicalize().is_ok_and(|fc| fc == parent)))
}

/// True when `real` (a path with links resolved) is under one of the allowed roots, inside a known
/// project, or a launchd job's plist.
fn allowed(real: &Path) -> bool {
    let under_root = allowed_roots().iter().any(|r| r.canonicalize().map(|rc| real.starts_with(rc)).unwrap_or(false));
    under_root || is_launchd_plist(real, &launchd_folders()) || project_root(real).is_some_and(util::is_known_project)
}

/// The real path of the nearest existing ancestor of a path that does not exist, so a missing file is
/// judged by the folder it would live in rather than by its spelling (`root/../x` is not under `root`).
fn nearest_real_ancestor(path: &Path) -> Option<PathBuf> {
    path.ancestors().skip(1).find_map(|p| p.canonicalize().ok())
}

/// Expands `~`, resolves links and refuses anything outside the places MacBolt may open. A missing path
/// is reported as missing only when it would have been allowed; otherwise it is refused like any other,
/// so the command does not say whether files elsewhere exist.
fn checked_path(raw: &str) -> Result<PathBuf> {
    if raw.is_empty() || raw.chars().any(char::is_control) {
        bail!("that is not a path MacBolt can open");
    }
    let path = util::expand(raw);
    if !path.is_absolute() {
        bail!("MacBolt needs the full path of a file, not {raw}");
    }
    let real = match path.canonicalize() {
        Ok(real) => real,
        Err(_) if nearest_real_ancestor(&path).is_some_and(|p| allowed(&p)) => bail!("{} does not exist", util::tilde(&path)),
        Err(_) => bail!("{REFUSED}"),
    };
    if allowed(&real) {
        Ok(real)
    } else {
        bail!("{REFUSED}")
    }
}

/// `inspect.open {path, line?}`: opens the file in the editor, at the line when there is one. Previewed.
fn open(args: &Value) -> Result<Value> {
    let path = checked_path(&util::arg::<String>(args, "path")?)?;
    util::open_in_editor(args, &path, util::arg_opt::<usize>(args, "line").filter(|n| *n > 0))
}

/// `inspect.reveal {path}`: shows the file in Finder. Previewed.
fn reveal(args: &Value) -> Result<Value> {
    let path = checked_path(&util::arg::<String>(args, "path")?)?;
    let shown = path.to_string_lossy().to_string();
    let preview = Preview {
        effect: format!("Shows {} in Finder.", util::tilde(&path)),
        command: util::shell_line("open", &["-R", &shown]),
        cwd: None,
        destructive: false,
    };
    if let Some(v) = util::guard(args, &preview) {
        return Ok(v);
    }
    let out = util::run("/usr/bin/open", &["-R", &shown], None, 15)?;
    Ok(util::ran(&format!("Showed {} in Finder", util::tilde(&path)), &out))
}

/// `inspect.describe {cmd}`: the command's domain prefix, whether the core answers that prefix, and the
/// module that owns it. Nothing runs.
fn describe(args: &Value) -> Result<Value> {
    let cmd: String = util::arg(args, "cmd")?;
    let domain = cmd.split('.').next().unwrap_or("").to_string();
    let module = DOMAINS.iter().find(|(prefix, _)| *prefix == domain).map(|(_, m)| *m);
    // Known needs a name after the dot: `inspect.` is not a command.
    let named = cmd.split_once('.').is_some_and(|(_, name)| !name.is_empty());
    Ok(json!({
        "cmd": cmd,
        "domain": domain,
        "known": module.is_some() && named,
        "module": module,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Env(Vec<(&'static str, Option<String>)>);
    impl Env {
        fn set(pairs: &[(&'static str, &str)]) -> Env {
            let saved = pairs.iter().map(|(k, v)| {
                let old = std::env::var(k).ok();
                std::env::set_var(k, v);
                (*k, old)
            }).collect();
            Env(saved)
        }
    }
    impl Drop for Env {
        fn drop(&mut self) {
            for (k, old) in &self.0 {
                match old { Some(v) => std::env::set_var(k, v), None => std::env::remove_var(k) }
            }
        }
    }

    #[test]
    fn refuses_a_path_outside_the_allowed_places() {
        let _lock = util::test_lock();
        let data = tempfile::tempdir().unwrap();
        let _env = Env::set(&[("BOLT_DATA_DIR", data.path().to_str().unwrap()), ("BOLT_DRY_RUN", "1")]);
        let elsewhere = tempfile::tempdir().unwrap();
        let file = elsewhere.path().join("notes.md");
        std::fs::write(&file, "x").unwrap();
        let err = open(&json!({ "path": file.to_string_lossy() })).unwrap_err().to_string();
        assert_eq!(err, REFUSED);
        let err = reveal(&json!({ "path": file.to_string_lossy(), "confirm": true })).unwrap_err().to_string();
        assert_eq!(err, REFUSED);
        let err = open(&json!({ "path": "relative/notes.md" })).unwrap_err().to_string();
        assert!(err.contains("full path"), "{err}");
        // A link inside the data folder that points outside is still outside.
        let link = data.path().join("escape.md");
        std::os::unix::fs::symlink(&file, &link).unwrap();
        assert_eq!(open(&json!({ "path": link.to_string_lossy() })).unwrap_err().to_string(), REFUSED);
    }

    #[test]
    fn opens_and_reveals_a_file_in_the_data_folder_after_a_preview() {
        let _lock = util::test_lock();
        let data = tempfile::tempdir().unwrap();
        let _env = Env::set(&[("BOLT_DATA_DIR", data.path().to_str().unwrap()), ("BOLT_DRY_RUN", "1")]);
        let file = data.path().join("ui").join("views.json");
        std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        std::fs::write(&file, "{}").unwrap();
        let path = file.to_string_lossy().to_string();

        let v = open(&json!({ "path": path, "line": 3 })).unwrap();
        assert!(v["preview"]["effect"].as_str().unwrap().contains("views.json (line 3)"), "{v}");
        assert_eq!(v["preview"]["destructive"], false);
        let v = open(&json!({ "path": path, "confirm": true })).unwrap();
        assert_eq!(v["dryRun"], true);

        let v = reveal(&json!({ "path": path })).unwrap();
        assert_eq!(v["preview"]["effect"], format!("Shows {} in Finder.", util::tilde(&file.canonicalize().unwrap())));
        assert!(v["preview"]["command"].as_str().unwrap().starts_with("open -R "));
        let v = reveal(&json!({ "path": path, "confirm": true })).unwrap();
        assert_eq!(v["dryRun"], true);

        let err = open(&json!({ "path": data.path().join("missing.md").to_string_lossy() })).unwrap_err().to_string();
        assert!(err.ends_with("does not exist"), "{err}");
        // A missing path somewhere MacBolt would not open anyway is refused, not reported as missing.
        let elsewhere = tempfile::tempdir().unwrap();
        let err = open(&json!({ "path": elsewhere.path().join("missing.md").to_string_lossy() })).unwrap_err().to_string();
        assert_eq!(err, REFUSED);
        // `..` does not make a missing path count as inside the data folder.
        let err = open(&json!({ "path": data.path().join("..").join("nope.md").to_string_lossy() })).unwrap_err().to_string();
        assert_eq!(err, REFUSED);
    }

    #[test]
    fn opens_a_file_inside_a_known_project_and_nothing_beside_it() {
        let _lock = util::test_lock();
        let data = tempfile::tempdir().unwrap();
        let _env = Env::set(&[("BOLT_DATA_DIR", data.path().to_str().unwrap()), ("BOLT_DRY_RUN", "1")]);
        let root = tempfile::tempdir().unwrap();
        let roots = root.path().join("roots");
        let proj = roots.join("proj");
        std::fs::create_dir_all(proj.join(".git")).unwrap();
        std::fs::write(data.path().join("settings.json"), json!({ "repoRoots": [roots] }).to_string()).unwrap();
        let inside = proj.join("docs").join("a.md");
        std::fs::create_dir_all(inside.parent().unwrap()).unwrap();
        std::fs::write(&inside, "a").unwrap();

        let v = open(&json!({ "path": inside.to_string_lossy() })).unwrap();
        assert!(v["preview"]["effect"].as_str().unwrap().contains("a.md"), "{v}");

        // A sibling folder that shares a prefix with the root is not inside it.
        let sibling = root.path().join("rootsx").join("proj").join("c.md");
        std::fs::create_dir_all(sibling.parent().unwrap()).unwrap();
        std::fs::write(&sibling, "c").unwrap();
        assert_eq!(open(&json!({ "path": sibling.to_string_lossy() })).unwrap_err().to_string(), REFUSED);

        // A folder under the root without a .git is not a project.
        let loose = roots.join("loose.md");
        std::fs::write(&loose, "l").unwrap();
        assert_eq!(open(&json!({ "path": loose.to_string_lossy() })).unwrap_err().to_string(), REFUSED);

        // A link inside the project that points outside is still outside.
        let outside = tempfile::tempdir().unwrap();
        let target = outside.path().join("o.md");
        std::fs::write(&target, "o").unwrap();
        let link = proj.join("link.md");
        std::os::unix::fs::symlink(&target, &link).unwrap();
        assert_eq!(open(&json!({ "path": link.to_string_lossy() })).unwrap_err().to_string(), REFUSED);

        // A missing file inside the project is reported as missing.
        let err = open(&json!({ "path": proj.join("gone.md").to_string_lossy() })).unwrap_err().to_string();
        assert!(err.ends_with("does not exist"), "{err}");
    }

    #[test]
    fn a_launchd_plist_can_be_opened_and_nothing_else_beside_it() {
        let tmp = tempfile::tempdir().unwrap();
        let agents = tmp.path().join("LaunchAgents");
        std::fs::create_dir_all(agents.join("sub")).unwrap();
        for f in ["job.plist", "notes.md", "sub/deeper.plist"] {
            std::fs::write(agents.join(f), "x").unwrap();
        }
        let folders = vec![agents.clone()];
        let real = |f: &str| agents.join(f).canonicalize().unwrap();
        assert!(is_launchd_plist(&real("job.plist"), &folders));
        assert!(!is_launchd_plist(&real("notes.md"), &folders));
        assert!(!is_launchd_plist(&real("sub/deeper.plist"), &folders), "only directly inside the folder");
        assert!(!is_launchd_plist(&real("sub"), &folders));
        // The real folders are on the list, so the Jobs screen's sources open.
        assert!(launchd_folders().contains(&PathBuf::from("/Library/LaunchDaemons")));
        if let Some(plist) = std::fs::read_dir("/Library/LaunchAgents").ok().and_then(|d| d.flatten().map(|e| e.path()).find(|p| p.extension().is_some_and(|e| e == "plist"))) {
            let _lock = util::test_lock();
            let _env = Env::set(&[("BOLT_DRY_RUN", "1")]);
            let v = open(&json!({ "path": plist.to_string_lossy() })).unwrap();
            assert!(v["preview"]["effect"].as_str().unwrap().contains(".plist"), "{v}");
        }
    }

    #[test]
    fn describes_a_command_without_running_it() {
        let v = describe(&json!({ "cmd": "drift.resolve" })).unwrap();
        assert_eq!(v, json!({ "cmd": "drift.resolve", "domain": "drift", "known": true, "module": "config" }));
        let v = describe(&json!({ "cmd": "nothing.here" })).unwrap();
        assert_eq!(v["known"], false);
        assert_eq!(v["module"], Value::Null);
        assert_eq!(describe(&json!({ "cmd": "inspect" })).unwrap()["known"], false);
        assert_eq!(describe(&json!({ "cmd": "inspect." })).unwrap()["known"], false);
        assert_eq!(describe(&json!({ "cmd": "setups.list" })).unwrap()["module"], "sessions");
        // Module names are not command prefixes: no dispatcher answers `planning.*`.
        for cmd in ["planning.list", "changes.list", "connections.list", "library.list", "designsystem.list"] {
            assert_eq!(describe(&json!({ "cmd": cmd })).unwrap()["known"], false, "{cmd}");
        }
        assert!(dispatch("inspect.describe", &json!({ "cmd": "repos.list" })).is_some());
        assert!(dispatch("repos.list", &json!({})).is_none());
    }
}
