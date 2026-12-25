//! The configuration files a runtime reads when it starts in a folder: the folder's own, its repository
//! root's, the operator's and the Mac's managed ones. This lists which of those files exist for a session's
//! folder. It does not know what the session actually loaded: a file added after it started, an import
//! inside a CLAUDE.md, or a setting passed on the command line are not seen here. Files are never read, only
//! checked for existence, and git is not run: the repository root is the nearest folder above with a `.git`.

use serde_json::{json, Value};
use std::path::{Path, PathBuf};

/// The managed settings folder Claude Code reads on macOS, above every other setting.
const MANAGED: &str = "/Library/Application Support/ClaudeCode";

/// `~/x` for a path under `home`, as `util::tilde` does for the real home; tests pass their own.
fn tilde(path: &Path, home: &Path) -> String {
    match path.strip_prefix(home) {
        Ok(rest) if rest.as_os_str().is_empty() => "~".to_string(),
        Ok(rest) => format!("~/{}", rest.display()),
        Err(_) => path.display().to_string(),
    }
}

/// The nearest folder at or above `dir` that holds a `.git` (a folder, or a file in a worktree).
pub fn git_root(dir: &Path) -> Option<PathBuf> {
    dir.ancestors().find(|p| p.join(".git").exists()).map(Path::to_path_buf)
}

/// One file the runtime would look for.
struct Want {
    file: &'static str,
    about: &'static str,
}

const CLAUDE_FOLDER: &[Want] = &[
    Want { file: "CLAUDE.md", about: "Project instructions" },
    Want { file: ".claude/CLAUDE.md", about: "Project instructions, kept in .claude" },
    Want { file: "CLAUDE.local.md", about: "Your own project instructions, not committed" },
    Want { file: "AGENTS.md", about: "Read in place of CLAUDE.md when no CLAUDE.md or CLAUDE.local.md is here or above, unless a setting or an import says otherwise" },
    Want { file: ".claude/AGENTS.md", about: "Read as AGENTS.md is, kept in .claude" },
    Want { file: ".claude/settings.json", about: "Project settings: permissions, hooks, model" },
    Want { file: ".claude/settings.local.json", about: "Your own project settings, not committed" },
    Want { file: ".mcp.json", about: "Project MCP servers" },
];

const CODEX_FOLDER: &[Want] = &[Want { file: "AGENTS.md", about: "Project instructions" }];

/// What a file means where it sits. The settings files are read from different places when a session starts
/// below its repository root: the shared `.claude/settings.json` from the working folder only, the local one at
/// the root (and in the folder too, where an earlier Claude Code wrote it). `below_root`: this is the working
/// folder and the root is above it.
fn about_in(scope: &str, w: &Want, below_root: bool) -> &'static str {
    match (scope, w.file) {
        ("repository", ".claude/settings.json") => "Not read for this session: Claude Code reads the shared settings from the folder it starts in",
        ("repository", ".claude/settings.local.json") => "Your own project settings, not committed: read at the repository root even when the session starts below it",
        ("folder", ".claude/settings.local.json") if below_root => "Your own settings, read here too when an earlier Claude Code wrote them here; new ones go to the repository root",
        _ => w.about,
    }
}

/// The files for one session: `cwd` its folder, `home` the operator's home, `runtime` its runtime's label,
/// `opens` whether `inspect.open` would open a file in that project folder.
pub fn files(cwd: &Path, home: &Path, runtime: &str, opens: &dyn Fn(&Path) -> bool) -> Value {
    let codex = runtime.eq_ignore_ascii_case("codex");
    let root = git_root(cwd);
    let mut folders: Vec<(&str, PathBuf)> = vec![("folder", cwd.to_path_buf())];
    if let Some(r) = root.as_ref().filter(|r| r.as_path() != cwd) {
        folders.push(("repository", r.clone()));
    }
    let mut rows = Vec::new();
    let mut row = |scope: &str, path: PathBuf, about: &str, can_open: bool| {
        let exists = path.is_file();
        rows.push(json!({
            "scope": scope,
            "file": path.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default(),
            "path": tilde(&path, home),
            "exists": exists,
            "opens": exists && can_open,
            "about": about,
        }));
    };
    for (scope, dir) in &folders {
        let can_open = opens(dir);
        for w in if codex { CODEX_FOLDER } else { CLAUDE_FOLDER } {
            row(scope, dir.join(w.file), about_in(scope, w, root.is_some() && *scope == "folder" && folders.len() > 1), can_open);
        }
    }
    // A user file opens when it really lives in its agent home, or (a link into a repository) in a known project.
    // A link anywhere else would be refused by `inspect.open`, so it is not offered.
    let user_opens = |path: &Path, agent_home: &str| {
        let Ok(real) = path.canonicalize() else { return false };
        home.join(agent_home).canonicalize().is_ok_and(|h| real.starts_with(h)) || real.parent().is_some_and(|p| opens(p))
    };
    if codex {
        let (a, c) = (home.join(".codex/AGENTS.md"), home.join(".codex/config.toml"));
        let (ao, co) = (user_opens(&a, ".codex"), user_opens(&c, ".codex"));
        row("user", a, "Your instructions for every project", ao);
        row("user", c, "Your settings: model, approvals, MCP servers", co);
    } else {
        let (m, st) = (home.join(".claude/CLAUDE.md"), home.join(".claude/settings.json"));
        let (mo, so) = (user_opens(&m, ".claude"), user_opens(&st, ".claude"));
        row("user", m, "Your instructions for every project", mo);
        row("user", st, "Your settings: permissions, hooks, model", so);
        row("managed", Path::new(MANAGED).join("managed-settings.json"), "Settings set for this Mac by an administrator", false);
        row("managed", Path::new(MANAGED).join("CLAUDE.md"), "Instructions set for this Mac by an administrator", false);
    }
    let runtime_word = if codex { "Codex" } else { "Claude Code" };
    json!({
        "available": true,
        "runtime": runtime_word,
        "folder": tilde(cwd, home),
        "root": root.as_deref().map(|r| tilde(r, home)),
        "files": rows,
        "note": format!("The files {runtime_word} looks for at start in the session's folder, its repository root and your home, and which of them exist now. Not what this session actually loaded: folders above the root, imports, settings that turn files off, and files changed after it started are not seen here."),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lists_the_folder_the_repository_and_the_user_files_and_marks_which_exist() {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path().join("home");
        let repo = dir.path().join("work/shop");
        let cwd = repo.join("apps/web");
        std::fs::create_dir_all(cwd.join(".claude")).unwrap();
        std::fs::create_dir_all(repo.join(".git")).unwrap();
        std::fs::create_dir_all(home.join(".claude")).unwrap();
        std::fs::write(repo.join("CLAUDE.md"), "# shop").unwrap();
        std::fs::write(repo.join(".mcp.json"), "{}").unwrap();
        std::fs::write(cwd.join(".claude/settings.json"), "{}").unwrap();
        std::fs::write(home.join(".claude/settings.json"), "{}").unwrap();

        let v = files(&cwd, &home, "Claude Code", &|p| p == repo.as_path());
        assert_eq!(v["runtime"], "Claude Code");
        assert_eq!(v["root"], repo.to_string_lossy().as_ref());
        let rows = v["files"].as_array().unwrap();
        let find = |scope: &str, file: &str| rows.iter().find(|r| r["scope"] == scope && r["path"].as_str().unwrap().ends_with(file)).unwrap_or_else(|| panic!("{scope} {file}"));
        assert_eq!(rows.iter().filter(|r| r["scope"] == "folder").count(), 8);
        assert_eq!(rows.iter().filter(|r| r["scope"] == "repository").count(), 8);
        assert!(find("repository", "/shop/.claude/settings.json")["about"].as_str().unwrap().starts_with("Not read for this session"), "the shared settings are read from the working folder only");
        assert!(find("folder", "/web/.claude/settings.json")["about"].as_str().unwrap().starts_with("Project settings"));
        assert!(find("repository", "settings.local.json")["about"].as_str().unwrap().contains("read at the repository root"));
        assert!(find("folder", ".claude/AGENTS.md")["file"] == "AGENTS.md");
        assert_eq!(find("folder", ".claude/settings.json")["exists"], true);
        assert_eq!(find("folder", ".claude/settings.json")["opens"], false, "the folder is not a known project");
        assert_eq!(find("folder", "/apps/web/CLAUDE.md")["exists"], false);
        assert_eq!(find("folder", "/apps/web/.claude/CLAUDE.md")["file"], "CLAUDE.md");
        assert_eq!(find("repository", "/shop/CLAUDE.md")["exists"], true);
        assert_eq!(find("repository", "/shop/CLAUDE.md")["opens"], true);
        assert_eq!(find("repository", ".mcp.json")["exists"], true);
        assert_eq!(find("repository", "AGENTS.md")["exists"], false);
        assert_eq!(find("user", ".claude/settings.json")["path"], "~/.claude/settings.json");
        assert_eq!(find("user", ".claude/settings.json")["exists"], true);
        assert_eq!(find("user", ".claude/settings.json")["opens"], true);
        assert_eq!(find("user", ".claude/CLAUDE.md")["exists"], false);
        assert_eq!(find("user", ".claude/CLAUDE.md")["opens"], false, "a missing file is never opened");
        assert!(rows.iter().any(|r| r["scope"] == "managed"));
        assert!(v["note"].as_str().unwrap().contains("Not what this session actually loaded"));
    }

    #[test]
    fn a_folder_that_is_its_own_root_is_listed_once_and_codex_has_its_own_files() {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path().join("home");
        let repo = dir.path().join("shop");
        std::fs::create_dir_all(repo.join(".git")).unwrap();
        std::fs::write(repo.join("AGENTS.md"), "x").unwrap();
        let v = files(&repo, &home, "Claude Code", &|_| true);
        assert!(v["files"].as_array().unwrap().iter().all(|r| r["scope"] != "repository"));
        let local = v["files"].as_array().unwrap().iter().find(|r| r["path"].as_str().unwrap().ends_with("settings.local.json")).unwrap();
        assert_eq!(local["about"], "Your own project settings, not committed", "at the root itself there is only one place");

        let v = files(&repo, &home, "Codex", &|_| true);
        let rows = v["files"].as_array().unwrap();
        assert_eq!(v["runtime"], "Codex");
        assert_eq!(rows.len(), 3);
        assert_eq!(rows[0]["file"], "AGENTS.md");
        assert_eq!(rows[0]["exists"], true);
        assert_eq!(rows[1]["path"], "~/.codex/AGENTS.md");
        assert_eq!(rows[2]["path"], "~/.codex/config.toml");

        // A user file linked to a folder MacBolt may not open is listed, but not as a link.
        #[cfg(unix)]
        {
            let elsewhere = dir.path().join("dotfiles");
            std::fs::create_dir_all(&elsewhere).unwrap();
            std::fs::write(elsewhere.join("settings.json"), "{}").unwrap();
            std::fs::create_dir_all(home.join(".claude")).unwrap();
            std::os::unix::fs::symlink(elsewhere.join("settings.json"), home.join(".claude/settings.json")).unwrap();
            let v = files(&repo, &home, "Claude Code", &|p| p.starts_with(&repo));
            let s = v["files"].as_array().unwrap().iter().find(|r| r["path"] == "~/.claude/settings.json").unwrap().clone();
            assert_eq!(s["exists"], true);
            assert_eq!(s["opens"], false, "inspect.open refuses a link out of ~/.claude");
        }

        let none = files(&dir.path().join("nowhere"), &home, "Claude Code", &|_| true);
        assert_eq!(none["root"], Value::Null);
    }
}
