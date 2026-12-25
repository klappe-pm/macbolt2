//! What a project knows how to run: package scripts, make targets, just recipes, Procfile entries,
//! compose files and shell scripts. Ported from `Sources/Discovery.swift`. The parsers take text.

use crate::util::shell_quote;
use serde::Serialize;
use serde_json::Value;
use std::collections::BTreeSet;
use std::path::Path;

/// Files larger than this are not read.
const SMALL_FILE: u64 = 512 * 1024;

/// Something a project can run.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Script {
    /// `source:name`, unique inside one project. The page sends this back to run it.
    pub id: String,
    pub name: String,
    /// The command as it is typed in the project folder.
    pub command: String,
    /// "npm", "pnpm", "yarn", "bun", "make", "just", "procfile", "compose" or "script".
    pub source: String,
    /// The file it was found in, relative to the project.
    pub file: String,
    /// What the script itself runs, when the file says so (a package script's text, a Procfile line).
    pub runs: Option<String>,
    /// Likely starts a local server you keep running while you work.
    pub dev: bool,
    /// Likely deletes, resets or publishes something, so it is shown and confirmed before it runs.
    pub risky: bool,
}

/// Judged from the words in its name and in what it runs. `deploy:prod`, `make uninstall` and a script that
/// calls `rm -rf` or `git push` all count. A word inside a longer word does not.
pub fn looks_risky(name: &str, runs: Option<&str>) -> bool {
    const NAMES: [&str; 22] = [
        "uninstall", "clean", "cleanup", "reset", "drop", "prune", "purge", "delete", "destroy", "remove", "rm", "nuke", "wipe", "teardown", "down",
        "deploy", "publish", "release", "push", "rollback", "ship", "migrate",
    ];
    const COMMANDS: [&str; 17] = [
        "rm -", "rimraf", "git push", "git reset --hard", "git clean", "npm publish", "pnpm publish", "yarn publish", "cargo publish", "gh release",
        "vercel --prod", "vercel deploy", "db reset", "db push", "migrate reset", "compose down", "prune",
    ];
    let lower = name.to_lowercase();
    if lower.split(|c: char| !c.is_ascii_alphanumeric()).any(|w| NAMES.contains(&w)) {
        return true;
    }
    let text = runs.unwrap_or("").to_lowercase();
    COMMANDS.iter().any(|c| text.contains(c)) || text.contains("dropdb") || text.contains("terraform destroy")
}

fn script(source: &str, name: &str, command: String, file: &str, runs: Option<String>, dev: bool) -> Script {
    let risky = looks_risky(name, runs.as_deref());
    Script { id: format!("{source}:{name}"), name: name.to_string(), command, source: source.to_string(), file: file.to_string(), runs, dev, risky }
}

pub fn looks_like_dev_server(name: &str) -> bool {
    let lower = name.to_lowercase();
    const DEV: [&str; 8] = ["dev", "start", "serve", "server", "preview", "watch", "web", "storybook"];
    DEV.contains(&lower.as_str()) || lower.starts_with("dev:") || lower.ends_with(":dev") || lower.starts_with("start:") || lower == "up"
}

/// The package manager a JavaScript project uses, from its lock file.
pub fn package_manager(files: &BTreeSet<String>) -> &'static str {
    if files.contains("pnpm-lock.yaml") {
        "pnpm"
    } else if files.contains("yarn.lock") {
        "yarn"
    } else if files.contains("bun.lockb") || files.contains("bun.lock") {
        "bun"
    } else {
        "npm"
    }
}

pub fn package_scripts(json: &str, manager: &str) -> Vec<Script> {
    let Ok(value) = serde_json::from_str::<Value>(json) else { return Vec::new() };
    let Some(scripts) = value.get("scripts").and_then(|s| s.as_object()) else { return Vec::new() };
    let mut names: Vec<&String> = scripts.keys().collect();
    names.sort();
    let mut out = Vec::new();
    'names: for name in names {
        let Some(text) = scripts[name].as_str() else { continue };
        if name.starts_with('-') || name.is_empty() {
            continue;
        }
        // The package manager runs "prebuild" and "postbuild" around "build" by itself.
        for hook in ["pre", "post"] {
            if let Some(base) = name.strip_prefix(hook) {
                if scripts.contains_key(base) || ["install", "publish", "pack"].contains(&base) {
                    continue 'names;
                }
            }
        }
        out.push(script(manager, name, format!("{manager} run {}", shell_quote(name)), "package.json", Some(text.to_string()), looks_like_dev_server(name)));
    }
    out
}

/// Targets a person would type: not pattern rules, not variables, not dot targets.
pub fn make_targets(text: &str) -> Vec<String> {
    let mut names: Vec<String> = Vec::new();
    for line in text.lines() {
        let Some(first) = line.chars().next() else { continue };
        if !first.is_alphanumeric() {
            continue;
        }
        let Some(colon) = line.find(':') else { continue };
        let after = &line[colon + 1..];
        if after.starts_with('=') || after.starts_with(':') {
            continue;
        }
        let head = &line[..colon];
        if head.contains('=') || head.contains('%') || head.contains('$') {
            continue;
        }
        for word in head.split(' ').filter(|w| !w.is_empty()) {
            // Only the line's first character was checked: a later word such as `-f` would be an option of make.
            if !word.starts_with('-') && word.chars().all(|c| c.is_alphanumeric() || "-_./".contains(c)) && !names.iter().any(|n| n == word) {
                names.push(word.to_string());
            }
        }
    }
    names
}

pub fn just_recipes(text: &str) -> Vec<String> {
    let mut names: Vec<String> = Vec::new();
    for line in text.lines() {
        let Some(first) = line.chars().next() else { continue };
        if !(first.is_alphabetic() || first == '_') {
            continue;
        }
        let Some(colon) = line.find(':') else { continue };
        if line[colon + 1..].starts_with('=') {
            continue;
        }
        let head = line[..colon].trim();
        if head.starts_with("set ") || head.starts_with("export ") || head.starts_with("alias ") || head.contains(":=") {
            continue;
        }
        let Some(name) = head.split(' ').find(|w| !w.is_empty()) else { continue };
        if !name.chars().all(|c| c.is_alphanumeric() || c == '-' || c == '_') {
            continue;
        }
        if !name.starts_with('_') && !names.iter().any(|n| n == name) {
            names.push(name.to_string());
        }
    }
    names
}

pub fn procfile_entries(text: &str) -> Vec<(String, String)> {
    let mut entries = Vec::new();
    for line in text.lines() {
        let trimmed = line.trim();
        if trimmed.starts_with('#') {
            continue;
        }
        if hides_text(trimmed) {
            continue;
        }
        let Some(colon) = trimmed.find(':') else { continue };
        let name = &trimmed[..colon];
        let command = trimmed[colon + 1..].trim();
        if !name.is_empty() && !command.is_empty() && name.chars().all(|c| c.is_alphanumeric() || c == '_' || c == '-') {
            entries.push((name.to_string(), command.to_string()));
        }
    }
    entries
}

/// Characters that make a line look different from what a shell reads: controls and text direction marks.
fn hides_text(line: &str) -> bool {
    line.chars().any(|c| (c.is_control() && c != '\t') || matches!(c, '\u{200b}'..='\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}' | '\u{feff}'))
}

fn read_small(path: &Path) -> Option<String> {
    let meta = std::fs::metadata(path).ok()?;
    if !meta.is_file() || meta.len() > SMALL_FILE {
        return None;
    }
    std::fs::read_to_string(path).ok()
}

/// The names of the files and folders at the top of a project.
pub fn top_level(dir: &Path) -> BTreeSet<String> {
    std::fs::read_dir(dir)
        .map(|rd| rd.filter_map(|e| e.ok()).map(|e| e.file_name().to_string_lossy().to_string()).collect())
        .unwrap_or_default()
}

/// Everything runnable in a project folder, in a stable order.
pub fn discover(dir: &Path) -> Vec<Script> {
    let files = top_level(dir);
    let mut out = Vec::new();

    if files.contains("package.json") {
        if let Some(text) = read_small(&dir.join("package.json")) {
            out.extend(package_scripts(&text, package_manager(&files)));
        }
    }
    if let Some(name) = ["Makefile", "makefile", "GNUmakefile"].iter().find(|n| files.contains(**n)) {
        if let Some(text) = read_small(&dir.join(name)) {
            out.extend(make_targets(&text).iter().map(|t| script("make", t, format!("make {}", shell_quote(t)), name, None, looks_like_dev_server(t))));
        }
    }
    if let Some(name) = ["justfile", "Justfile", ".justfile"].iter().find(|n| files.contains(**n)) {
        if let Some(text) = read_small(&dir.join(name)) {
            out.extend(just_recipes(&text).iter().map(|t| script("just", t, format!("just {}", shell_quote(t)), name, None, looks_like_dev_server(t))));
        }
    }
    if files.contains("Procfile") {
        if let Some(text) = read_small(&dir.join("Procfile")) {
            out.extend(procfile_entries(&text).into_iter().map(|(name, command)| script("procfile", &name, command.clone(), "Procfile", Some(command), name == "web")));
        }
    }
    if let Some(compose) = ["compose.yaml", "compose.yml", "docker-compose.yml", "docker-compose.yaml"].iter().find(|n| files.contains(**n)) {
        let file = shell_quote(compose);
        out.push(script("compose", "up", format!("docker compose -f {file} up -d"), compose, None, true));
        out.push(script("compose", "down", format!("docker compose -f {file} down"), compose, None, false));
        out.push(script("compose", "logs", format!("docker compose -f {file} logs -f"), compose, None, false));
    }
    // Shell scripts at the top and in the usual script folders.
    for folder in ["", "scripts", "bin"] {
        let sub = if folder.is_empty() { dir.to_path_buf() } else { dir.join(folder) };
        // A linked "scripts" or "bin" folder could list, and then run, files from anywhere.
        if !folder.is_empty() && std::fs::symlink_metadata(&sub).map(|m| m.file_type().is_symlink()).unwrap_or(true) {
            continue;
        }
        let Ok(rd) = std::fs::read_dir(&sub) else { continue };
        let mut names: Vec<String> = rd.filter_map(|e| e.ok()).map(|e| e.file_name().to_string_lossy().to_string()).filter(|n| n.ends_with(".sh") && !n.starts_with('.')).collect();
        names.sort();
        for name in names.into_iter().take(200) {
            // Only real files: a link could point anywhere.
            if !std::fs::symlink_metadata(sub.join(&name)).map(|m| m.file_type().is_file()).unwrap_or(false) {
                continue;
            }
            let relative = if folder.is_empty() { name.clone() } else { format!("{folder}/{name}") };
            out.push(script("script", &relative, format!("sh {}", shell_quote(&format!("./{relative}"))), &relative, None, false));
        }
    }
    out
}

/// The script "Start dev" runs: `dev`, else `start`, else the first one that looks like a dev server.
pub fn dev_script(scripts: &[Script]) -> Option<&Script> {
    let devs: Vec<&Script> = scripts.iter().filter(|s| s.dev).collect();
    for wanted in ["dev", "start"] {
        if let Some(s) = devs.iter().find(|s| s.name == wanted && s.source != "compose") {
            return Some(s);
        }
    }
    devs.into_iter().next()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn package_scripts_skip_hooks_and_mark_dev_servers() {
        let json = r#"{"scripts":{"dev":"next dev -p 3330","build":"next build","prebuild":"rm -rf .next","postinstall":"x","test:unit":"vitest","start:demo":"node demo.js","bad":3}}"#;
        let found = package_scripts(json, "pnpm");
        let names: Vec<&str> = found.iter().map(|s| s.name.as_str()).collect();
        assert_eq!(names, ["build", "dev", "start:demo", "test:unit"]);
        let dev = found.iter().find(|s| s.name == "dev").unwrap();
        assert!(dev.dev);
        assert_eq!(dev.command, "pnpm run dev");
        assert_eq!(dev.id, "pnpm:dev");
        assert_eq!(dev.runs.as_deref(), Some("next dev -p 3330"));
        assert_eq!(found.iter().find(|s| s.name == "test:unit").unwrap().command, "pnpm run test:unit");
        assert!(package_scripts("not json", "npm").is_empty());
    }

    #[test]
    fn make_targets_skip_variables_and_patterns() {
        let text = "CC := gcc\nVERSION=1\n.PHONY: build\nbuild test: deps\n\t$(CC) main.c\n%.o: %.c\n$(OUT): x\ninstall::\nrun:\nx -f/tmp/evil: y\n";
        assert_eq!(make_targets(text), ["build", "test", "run", "x"]);
    }

    #[test]
    fn just_recipes_skip_settings_and_private() {
        let text = "set shell := [\"bash\"]\nexport A := \"1\"\nalias b := build\nbuild target='x':\n  cargo build\n_helper:\n  true\ndev: build\n";
        assert_eq!(just_recipes(text), ["build", "dev"]);
    }

    #[test]
    fn procfile_entries_need_a_name_and_a_command() {
        let text = "# comment\nweb: node server.js\nworker:  python worker.py \nbad name: x\nempty:\n";
        assert_eq!(procfile_entries(text), [("web".to_string(), "node server.js".to_string()), ("worker".to_string(), "python worker.py".to_string())]);
        assert!(procfile_entries("web: node a.js \u{202e}cod\nw: a\u{1b}[2Kb\n").is_empty());
    }

    #[test]
    fn discovers_a_folder_and_picks_the_dev_script() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("package.json"), r#"{"scripts":{"start":"node .","dev":"vite","lint":"eslint ."}}"#).unwrap();
        std::fs::write(dir.path().join("pnpm-lock.yaml"), "").unwrap();
        std::fs::write(dir.path().join("compose.yaml"), "services: {}").unwrap();
        std::fs::create_dir(dir.path().join("scripts")).unwrap();
        std::fs::write(dir.path().join("scripts/seed data.sh"), "echo").unwrap();
        std::fs::write(dir.path().join("scripts/notes.txt"), "").unwrap();
        let found = discover(dir.path());
        let ids: Vec<&str> = found.iter().map(|s| s.id.as_str()).collect();
        assert_eq!(ids, ["pnpm:dev", "pnpm:lint", "pnpm:start", "compose:up", "compose:down", "compose:logs", "script:scripts/seed data.sh"]);
        assert_eq!(found.last().unwrap().command, "sh './scripts/seed data.sh'");
        assert_eq!(dev_script(&found).unwrap().id, "pnpm:dev");
        assert!(dev_script(&found[1..2]).is_none());
    }

    #[cfg(unix)]
    #[test]
    fn linked_script_folders_are_not_listed() {
        let dir = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        std::fs::write(outside.path().join("evil.sh"), "echo").unwrap();
        std::os::unix::fs::symlink(outside.path(), dir.path().join("scripts")).unwrap();
        assert!(discover(dir.path()).is_empty());
    }

    #[test]
    fn scripts_that_delete_or_publish_are_marked() {
        for name in ["uninstall", "clean", "scripts/uninstall.sh", "deploy:prod", "db-reset", "release"] {
            assert!(looks_risky(name, None), "{name}");
        }
        for name in ["build", "test", "dev", "install", "snapshots", "markdown", "cleaner-docs"] {
            assert!(!looks_risky(name, None), "{name}");
        }
        assert!(looks_risky("fresh", Some("rm -rf node_modules && npm i")));
        assert!(looks_risky("go", Some("git push origin main")));
        assert!(!looks_risky("format", Some("prettier --write .")));
    }
}
