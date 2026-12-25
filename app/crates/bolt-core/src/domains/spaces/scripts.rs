//! What a project knows how to run: package scripts, make targets, just recipes, Procfile entries,
//! compose files and shell scripts. Ported from the SwiftUI app's `discoverScripts`.
//! The parsers take text so the tests can feed them samples.

use crate::util::shell_quote;
use serde::Serialize;
use std::collections::BTreeSet;
use std::path::Path;

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Script {
    /// "source:name", for example "pnpm:dev". A space stores this, never the command text.
    pub id: String,
    pub name: String,
    pub command: String,
    /// "npm", "pnpm", "yarn", "bun", "make", "just", "script", "procfile" or "compose".
    pub source: String,
    /// The file it was read from, relative to the project.
    pub file: String,
    /// Likely starts a local server that keeps running.
    pub dev_server: bool,
    /// What the script itself runs, when the file says: the package.json script text or the Procfile line.
    /// Spaces use it to tell a step's own server from any other listener in the project. Not sent to the
    /// page: a script line can carry a secret.
    #[serde(skip)]
    pub body: Option<String>,
}

fn script(name: &str, command: String, source: &str, file: &str, dev_server: bool) -> Script {
    Script { id: format!("{source}:{name}"), name: name.to_string(), command, source: source.to_string(), file: file.to_string(), dev_server, body: None }
}

const DEV_NAMES: [&str; 8] = ["dev", "start", "serve", "server", "preview", "watch", "web", "storybook"];

pub fn looks_like_dev_server(name: &str) -> bool {
    let lower = name.to_lowercase();
    DEV_NAMES.contains(&lower.as_str()) || lower.starts_with("dev:") || lower.ends_with(":dev") || lower.starts_with("start:") || lower == "up"
}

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
    let Ok(v) = serde_json::from_str::<serde_json::Value>(json) else { return vec![] };
    let Some(scripts) = v.get("scripts").and_then(|s| s.as_object()) else { return vec![] };
    let mut names: Vec<&String> = scripts.keys().collect();
    names.sort();
    names
        .into_iter()
        .filter(|name| scripts[name.as_str()].is_string() && !name.starts_with('-'))
        .filter(|name| {
            // npm runs "prebuild" and "postbuild" around "build" by itself.
            !["pre", "post"].iter().any(|hook| {
                name.strip_prefix(*hook)
                    .map(|base| scripts.contains_key(base) || ["install", "publish", "pack"].contains(&base))
                    .unwrap_or(false)
            })
        })
        .map(|name| Script { body: scripts[name.as_str()].as_str().map(str::to_string), ..script(name, format!("{manager} run {}", shell_quote(name)), manager, "package.json", looks_like_dev_server(name)) })
        .collect()
}

/// Targets a person would type: not pattern rules, not variables, not dot targets.
pub fn make_targets(text: &str) -> Vec<String> {
    let mut names: Vec<String> = Vec::new();
    for line in text.lines() {
        if !line.chars().next().map(|c| c.is_alphanumeric()).unwrap_or(false) {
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
            if word.chars().all(|c| c.is_alphanumeric() || "-_./".contains(c)) && !names.iter().any(|n| n == word) {
                names.push(word.to_string());
            }
        }
    }
    names
}

pub fn just_recipes(text: &str) -> Vec<String> {
    let mut names: Vec<String> = Vec::new();
    for line in text.lines() {
        if !line.chars().next().map(|c| c.is_alphabetic() || c == '_').unwrap_or(false) {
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
        let Some(name) = head.split(' ').next() else { continue };
        if name.is_empty() || !name.chars().all(|c| c.is_alphanumeric() || c == '-' || c == '_') {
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
        let Some(colon) = trimmed.find(':') else { continue };
        let name = &trimmed[..colon];
        let command = trimmed[colon + 1..].trim();
        if !name.is_empty() && !command.is_empty() && name.chars().all(|c| c.is_alphanumeric() || c == '_' || c == '-') {
            entries.push((name.to_string(), command.to_string()));
        }
    }
    entries
}

fn read_small(path: &Path) -> Option<String> {
    let meta = std::fs::metadata(path).ok()?;
    if !meta.is_file() || meta.len() > 512 * 1024 {
        return None;
    }
    std::fs::read_to_string(path).ok()
}

/// Everything runnable in a project folder, in a stable order.
pub fn discover(dir: &Path) -> Vec<Script> {
    let files: BTreeSet<String> = std::fs::read_dir(dir)
        .map(|rd| rd.filter_map(|e| e.ok()).map(|e| e.file_name().to_string_lossy().to_string()).collect())
        .unwrap_or_default();
    let mut out = Vec::new();
    if files.contains("package.json") {
        if let Some(text) = read_small(&dir.join("package.json")) {
            out.extend(package_scripts(&text, package_manager(&files)));
        }
    }
    if let Some(name) = ["Makefile", "makefile", "GNUmakefile"].iter().find(|n| files.contains(**n)) {
        if let Some(text) = read_small(&dir.join(name)) {
            out.extend(make_targets(&text).iter().map(|t| script(t, format!("make {}", shell_quote(t)), "make", name, looks_like_dev_server(t))));
        }
    }
    if let Some(name) = ["justfile", "Justfile", ".justfile"].iter().find(|n| files.contains(**n)) {
        if let Some(text) = read_small(&dir.join(name)) {
            out.extend(just_recipes(&text).iter().map(|t| script(t, format!("just {}", shell_quote(t)), "just", name, looks_like_dev_server(t))));
        }
    }
    if files.contains("Procfile") {
        if let Some(text) = read_small(&dir.join("Procfile")) {
            out.extend(procfile_entries(&text).into_iter().map(|(n, c)| Script { body: Some(c.clone()), ..script(&n, c, "procfile", "Procfile", n == "web") }));
        }
    }
    if let Some(compose) = ["compose.yaml", "compose.yml", "docker-compose.yml", "docker-compose.yaml"].iter().find(|n| files.contains(**n)) {
        let file = shell_quote(compose);
        out.push(script("up", format!("docker compose -f {file} up -d"), "compose", compose, true));
        out.push(script("down", format!("docker compose -f {file} down"), "compose", compose, false));
        out.push(script("logs", format!("docker compose -f {file} logs -f"), "compose", compose, false));
    }
    // Shell scripts at the top and in the usual script folders.
    for folder in ["", "scripts", "bin"] {
        let sub = if folder.is_empty() { dir.to_path_buf() } else { dir.join(folder) };
        // A linked "scripts" or "bin" folder could list, and then run, files from anywhere.
        if !folder.is_empty() && std::fs::symlink_metadata(&sub).map(|m| m.file_type().is_symlink()).unwrap_or(true) {
            continue;
        }
        let Ok(rd) = std::fs::read_dir(&sub) else { continue };
        let mut names: Vec<String> = rd.filter_map(|e| e.ok()).map(|e| e.file_name().to_string_lossy().to_string()).collect();
        names.sort();
        for name in names.iter().filter(|n| n.ends_with(".sh") && !n.starts_with('.')) {
            let Ok(meta) = std::fs::symlink_metadata(sub.join(name)) else { continue };
            if !meta.file_type().is_file() {
                continue;
            }
            let relative = if folder.is_empty() { name.clone() } else { format!("{folder}/{name}") };
            out.push(script(&relative, format!("sh {}", shell_quote(&format!("./{relative}"))), "script", &relative, false));
        }
    }
    out
}

/// Finds a stored script reference. Plans from the SwiftUI app store "source:name"; older ones only the name.
pub fn find<'a>(scripts: &'a [Script], reference: &str) -> Option<&'a Script> {
    scripts.iter().find(|s| s.id == reference).or_else(|| if reference.contains(':') { None } else { scripts.iter().find(|s| s.name == reference) })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn package_scripts_skip_hooks_and_mark_dev_servers() {
        let json = r#"{"scripts":{"dev":"vite","build":"tsc","prebuild":"rm -rf dist","postinstall":"x","test:e2e":"pw","-bad":"x","n":3}}"#;
        let found = package_scripts(json, "pnpm");
        let names: Vec<&str> = found.iter().map(|s| s.name.as_str()).collect();
        assert_eq!(names, ["build", "dev", "test:e2e"]);
        let dev = found.iter().find(|s| s.name == "dev").unwrap();
        assert_eq!(dev.id, "pnpm:dev");
        assert_eq!(dev.command, "pnpm run dev");
        assert_eq!(dev.body.as_deref(), Some("vite"));
        assert!(dev.dev_server);
        assert!(package_scripts("not json", "npm").is_empty());
    }

    #[test]
    fn make_targets_leave_out_variables_and_patterns() {
        let text = "CC := gcc\nbuild: main.o\n\tcc\n%.o: %.c\n.PHONY: build\ntest lint:\nX = 1\n";
        assert_eq!(make_targets(text), ["build", "test", "lint"]);
    }

    #[test]
    fn just_recipes_leave_out_settings_and_private_ones() {
        let text = "set shell := [\"zsh\"]\nalias b := build\nbuild target='x':\n  cargo build\n_hidden:\n  true\nserve:\n";
        assert_eq!(just_recipes(text), ["build", "serve"]);
    }

    #[test]
    fn procfile_entries_need_a_name_and_a_command() {
        let text = "# comment\nweb: node server.js\nworker:\nbad name: x\n";
        assert_eq!(procfile_entries(text), [("web".to_string(), "node server.js".to_string())]);
    }

    #[test]
    fn discover_reads_a_folder_and_find_accepts_old_references() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("package.json"), r#"{"scripts":{"dev":"vite"}}"#).unwrap();
        std::fs::write(dir.path().join("pnpm-lock.yaml"), "").unwrap();
        std::fs::create_dir(dir.path().join("scripts")).unwrap();
        std::fs::write(dir.path().join("scripts/seed.sh"), "echo").unwrap();
        let found = discover(dir.path());
        assert_eq!(found.iter().map(|s| s.id.as_str()).collect::<Vec<_>>(), ["pnpm:dev", "script:scripts/seed.sh"]);
        assert_eq!(found[1].command, "sh ./scripts/seed.sh");
        assert_eq!(find(&found, "dev").unwrap().id, "pnpm:dev");
        assert!(find(&found, "npm:dev").is_none());
    }
}
