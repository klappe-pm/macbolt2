//! MacBolt's own settings (`settings.json`, shared with the SwiftUI app) and facts about this Mac.
//!
//! The file is always merged as a JSON object: keys this app does not know stay exactly as they are,
//! so the SwiftUI app's own settings (runtimes, the container launcher) survive every save.

use crate::util::{self, arg, done, guard, Preview};
use anyhow::{anyhow, bail, Result};
use chrono::{DateTime, Local, SecondsFormat};
use once_cell::sync::Lazy;
use rayon::prelude::*;
use regex::Regex;
use serde_json::{json, Map, Value};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

/// The app's version comes from the window's own config, read when the core is built.

const TERMINALS: &[&str] = &["Terminal", "iTerm", "Ghostty", "Warp", "kitty", "WezTerm"];
const EDITORS: &[&str] = &["BBEdit", "Cursor", "Nova", "Sublime Text", "Visual Studio Code", "Windsurf", "Xcode", "Zed"];
/// Folders the setup of the SwiftUI app offers when they exist.
const SUGGESTED_ROOTS: &[&str] = &["~/Developer", "~/Projects", "~/Code", "~/GitHub", "~/repos", "~/src", "~/projects"];
/// Keys this screen shows and edits. Everything else in the file is listed read-only.
const KNOWN_KEYS: &[&str] = &["repoRoots", "scanDepth", "shortcut", "sound", "alphabetize", "reportsFolder", "terminalApp", "editorApp"];

/// Tool, what MacBolt uses it for, and how to install it.
const TOOLS: &[(&str, &str, &str)] = &[
    ("git", "Reads every project", "xcode-select --install"),
    ("gh", "Pull requests and checks", "brew install gh"),
    ("node", "Runs project scripts", "brew install node"),
    ("pnpm", "Runs project scripts", "brew install pnpm"),
    ("cargo", "Builds Rust projects", "brew install rustup && rustup default stable"),
    ("docker", "Containers", "brew install --cask orbstack"),
    ("vercel", "Deployments and domains", "pnpm add -g vercel"),
    ("supabase", "Databases", "brew install supabase/tap/supabase"),
    ("claude", "Claude Code sessions", "npm install -g @anthropic-ai/claude-code"),
    ("codex", "Codex sessions", "npm install -g @openai/codex"),
];

/// The only things `settings.openDoc` opens: a fixed list, never an address from the page.
const LINKS: &[(&str, &str, &str)] = &[
    ("site", "Documentation", "https://macbolt.dev"),
    ("repository", "Source code", "https://github.com/klappe-pm/macbolt"),
    ("issues", "Report a problem", "https://github.com/klappe-pm/macbolt/issues"),
    ("privacy", "Privacy", "https://macbolt.dev/privacy"),
    ("security", "Security", "https://macbolt.dev/security"),
];

fn settings_file(dir: &Path) -> PathBuf {
    dir.join("settings.json")
}

// MARK: - Apps and tools on this Mac

/// Terminals and editors found on this Mac, by the name `open -a` takes.
struct Apps {
    terminals: Vec<(String, PathBuf)>,
    editors: Vec<(String, PathBuf)>,
}

fn installed_apps() -> Apps {
    let find = |names: &[&str]| names.iter().filter_map(|n| util::app_path(n).map(|p| (n.to_string(), p))).collect();
    Apps { terminals: find(TERMINALS), editors: find(EDITORS) }
}

static VERSION_RE: Lazy<Regex> = Lazy::new(|| Regex::new(r"\d+\.\d+(?:\.\d+)*(?:[-+][0-9A-Za-z][0-9A-Za-z.]*)?").unwrap());

/// The version number in what a tool prints for `--version`: "git version 2.47.1" gives "2.47.1".
fn parse_version(text: &str) -> Option<String> {
    text.lines().find_map(|line| VERSION_RE.find(line).map(|m| m.as_str().to_string()))
}

fn tools() -> Vec<Value> {
    TOOLS
        .par_iter()
        .map(|(name, used_for, install)| {
            let path = util::which(name);
            let version = path.as_ref().and_then(|p| {
                let out = util::run(&p.to_string_lossy(), &["--version"], None, 4).ok()?;
                parse_version(&out.stdout).or_else(|| parse_version(&out.stderr))
            });
            json!({
                "tool": name,
                "found": path.is_some(),
                "version": version,
                "path": path.as_ref().map(|p| util::tilde(p)),
                "usedFor": used_for,
                "install": install,
            })
        })
        .collect()
}

// MARK: - Reading

enum Stored {
    Missing,
    Invalid(String),
    Ok(Map<String, Value>),
}

fn read_stored(dir: &Path) -> Stored {
    let path = settings_file(dir);
    let Ok(text) = std::fs::read_to_string(&path) else {
        return if path.exists() { Stored::Invalid("settings.json could not be read".into()) } else { Stored::Missing };
    };
    match serde_json::from_str::<Value>(&text) {
        Ok(Value::Object(map)) => Stored::Ok(map),
        Ok(_) => Stored::Invalid("settings.json must be an object of settings".into()),
        Err(e) => Stored::Invalid(format!("settings.json is not valid JSON: {e}")),
    }
}

/// A path for display and for the file: `~/x`, and `~` for the home folder itself.
fn short(path: &Path) -> String {
    if path == util::home() {
        "~".to_string()
    } else {
        util::tilde(path)
    }
}

fn same_folder(a: &Path, b: &Path) -> bool {
    match (a.canonicalize(), b.canonicalize()) {
        (Ok(x), Ok(y)) => x == y,
        _ => a == b,
    }
}

/// The roots as written in the file, else the one MacBolt falls back to.
fn listed_roots(map: &Map<String, Value>) -> (Vec<String>, bool) {
    let listed: Vec<String> = map
        .get("repoRoots")
        .and_then(|r| r.as_array())
        .map(|list| list.iter().filter_map(|r| r.as_str()).map(String::from).collect())
        .unwrap_or_default();
    if listed.iter().any(|r| util::expand(r).is_dir()) {
        (listed, false)
    } else {
        (vec!["~/projects".to_string()], true)
    }
}

/// How many projects sit under each root. Roots can overlap (`~` and `~/projects`), so a project
/// is counted once, under the deepest root that holds it.
fn count_by_root(roots: &[PathBuf], repos: &[PathBuf]) -> Vec<usize> {
    let mut counts = vec![0; roots.len()];
    for repo in repos {
        let best = roots.iter().enumerate().filter(|(_, root)| repo.starts_with(root)).max_by_key(|(_, root)| root.components().count());
        if let Some((index, _)) = best {
            counts[index] += 1;
        }
    }
    counts
}

fn looks_secret(key: &str) -> bool {
    let k = key.to_lowercase();
    ["token", "secret", "password", "apikey", "api_key", "credential"].iter().any(|w| k.contains(w))
}

fn iso(time: std::time::SystemTime) -> String {
    DateTime::<Local>::from(time).to_rfc3339_opts(SecondsFormat::Secs, false)
}

/// Size and file count of a folder, without following links. Stops counting after 20,000 entries.
fn measure(path: &Path) -> (u64, u64) {
    let mut bytes = 0;
    let mut files = 0;
    for entry in walkdir::WalkDir::new(path).follow_links(false).into_iter().filter_map(|e| e.ok()).take(20_000) {
        if entry.file_type().is_file() {
            files += 1;
            bytes += entry.metadata().map(|m| m.len()).unwrap_or(0);
        }
    }
    (bytes, files)
}

fn what_is(name: &str) -> &'static str {
    match name {
        "settings.json" => "Settings",
        "commands.json" => "Your saved commands",
        "command-usage.json" => "When each command ran",
        "spaces.json" => "Saved spaces",
        "workspaces.json" => "Workspaces from MacBolt for Mac",
        "config-drift-first-seen.json" => "When each configuration drift was first seen",
        "cache" => "Indexes MacBolt rebuilds when needed",
        "run" => "Scripts handed to the terminal, removed as they run",
        "wallpapers" => "Desktop pictures for spaces",
        _ => "",
    }
}

/// Everything in the data folder, one row each.
fn data_files(dir: &Path) -> Vec<Value> {
    let Ok(entries) = std::fs::read_dir(dir) else { return Vec::new() };
    let mut rows: Vec<Value> = entries
        .filter_map(|e| e.ok())
        .filter_map(|entry| {
            let name = entry.file_name().to_string_lossy().to_string();
            if name.starts_with('.') || name.ends_with(".tmp-bolt") {
                return None;
            }
            let meta = entry.path().symlink_metadata().ok()?;
            let folder = meta.is_dir();
            let (bytes, files) = if folder { measure(&entry.path()) } else { (meta.len(), 1) };
            Some(json!({
                "name": name,
                "path": util::tilde(&entry.path()),
                "kind": if folder { "folder" } else { "file" },
                "holds": what_is(&name),
                "bytes": bytes,
                "files": files,
                "modified": meta.modified().ok().map(iso),
            }))
        })
        .collect();
    rows.sort_by(|a, b| a["name"].as_str().cmp(&b["name"].as_str()));
    rows
}

/// The part of `settings.get` that comes from the file and the data folder.
fn stored_view(dir: &Path, apps: &Apps, repos: &[PathBuf]) -> Value {
    let file = settings_file(dir);
    let (map, problem) = match read_stored(dir) {
        Stored::Ok(map) => (map, None),
        Stored::Missing => (Map::new(), None),
        Stored::Invalid(why) => (Map::new(), Some(why)),
    };
    let (roots, default_roots) = listed_roots(&map);
    let paths: Vec<PathBuf> = roots.iter().map(|r| util::expand(r)).collect();
    let counts = count_by_root(&paths, repos);
    let root_rows: Vec<Value> = roots
        .iter()
        .zip(&paths)
        .zip(&counts)
        .map(|((root, path), count)| json!({ "root": root, "path": path.to_string_lossy(), "exists": path.is_dir(), "projects": count }))
        .collect();
    let suggested: Vec<&str> = SUGGESTED_ROOTS
        .iter()
        .copied()
        .filter(|s| {
            let p = util::expand(s);
            p.is_dir() && !paths.iter().any(|have| same_folder(have, &p))
        })
        .collect();

    let text = |key: &str| map.get(key).and_then(|v| v.as_str()).unwrap_or_default().to_string();
    let chosen_terminal = text("terminalApp");
    let chosen_editor = text("editorApp");
    let terminal_in_use = if apps.terminals.iter().any(|(n, _)| *n == chosen_terminal) {
        chosen_terminal.clone()
    } else if apps.terminals.iter().any(|(n, _)| n == "Ghostty") {
        "Ghostty".to_string()
    } else {
        "Terminal".to_string()
    };
    let editor_in_use = util::pick_editor(Some(&chosen_editor), &|name| apps.editors.iter().any(|(n, _)| n == name));
    let app_rows = |list: &[(String, PathBuf)]| list.iter().map(|(name, path)| json!({ "name": name, "path": path.to_string_lossy() })).collect::<Vec<_>>();

    let other: Vec<Value> = map
        .iter()
        .filter(|(k, _)| !KNOWN_KEYS.contains(&k.as_str()))
        .map(|(k, v)| {
            let shown = if looks_secret(k) { "hidden".to_string() } else { serde_json::to_string(v).unwrap_or_default() };
            json!({ "key": k, "value": shown })
        })
        .collect();

    let cache = dir.join("cache");
    let (cache_bytes, cache_files) = if cache.is_dir() { measure(&cache) } else { (0, 0) };

    json!({
        "file": util::tilde(&file),
        "fileExists": file.exists(),
        "problem": problem,
        "roots": root_rows,
        "usingDefaultRoots": default_roots,
        "projectsFound": repos.len(),
        "suggestedRoots": suggested,
        "scanDepth": map.get("scanDepth").and_then(|v| v.as_u64()).unwrap_or(3).clamp(1, 6),
        "shortcut": text("shortcut"),
        "sound": map.get("sound").and_then(|v| v.as_bool()).unwrap_or(true),
        "alphabetize": map.get("alphabetize").and_then(|v| v.as_bool()).unwrap_or(true),
        "reportsFolder": map.get("reportsFolder").and_then(|v| v.as_str()).unwrap_or("docs/reports"),
        "terminalApp": chosen_terminal,
        "terminalInUse": terminal_in_use,
        "editorApp": chosen_editor,
        "editorInUse": editor_in_use,
        "terminals": app_rows(&apps.terminals),
        "editors": app_rows(&apps.editors),
        "other": other,
        "data": {
            "dir": util::tilde(dir),
            "files": data_files(dir),
            "cachePath": util::tilde(&cache),
            "cacheBytes": cache_bytes,
            "cacheFiles": cache_files,
        },
    })
}

pub fn get(_args: &Value) -> Result<Value> {
    let dir = util::data_dir();
    let (repos, (tool_rows, macos)) = rayon::join(util::find_repos, || {
        rayon::join(tools, || util::run("/usr/bin/sw_vers", &["-productVersion"], None, 4).ok().map(|o| o.stdout.trim().to_string()).filter(|s| !s.is_empty()))
    });
    let mut out = stored_view(&dir, &installed_apps(), &repos);
    out["mac"] = json!({
        "appVersion": util::app_version(),
        "coreVersion": env!("CARGO_PKG_VERSION"),
        "macos": macos,
        "home": util::home().to_string_lossy(),
        "dataDir": util::tilde(&dir),
    });
    out["tools"] = json!(tool_rows);
    out["docs"] = json!(LINKS.iter().map(|(which, label, target)| json!({ "which": which, "label": label, "target": target })).collect::<Vec<_>>());
    Ok(out)
}

// MARK: - Saving

/// What a fresh settings file starts with. Ported from `Settings.merged` in the SwiftUI app.
fn fresh() -> Map<String, Value> {
    let v = json!({
        "scanDepth": 3,
        "sound": true,
        "alphabetize": true,
        "reportsFolder": "docs/reports",
        "boxPath": "",
        "runtimes": [
            { "name": "Claude Code", "command": "claude" },
            { "name": "Codex", "command": "codex" },
            { "name": "Cursor", "command": "cursor-agent" },
        ],
    });
    v.as_object().cloned().unwrap_or_default()
}

fn clean_roots(value: &Value) -> Result<Vec<String>> {
    let list = value.as_array().ok_or_else(|| anyhow!("Project folders must be a list."))?;
    let mut kept: Vec<PathBuf> = Vec::new();
    for entry in list {
        let text = entry.as_str().map(str::trim).filter(|s| !s.is_empty()).ok_or_else(|| anyhow!("Each project folder must be a path."))?;
        let path = util::expand(text);
        if !path.is_absolute() {
            bail!("{text} is not a full path. Start it with / or ~/.");
        }
        if !path.is_dir() {
            bail!("{} is not a folder on this Mac.", short(&path));
        }
        if !kept.iter().any(|k| same_folder(k, &path)) {
            kept.push(path);
        }
    }
    if kept.is_empty() {
        bail!("Keep at least one project folder.");
    }
    Ok(kept.iter().map(|p| short(p)).collect())
}

/// Merges a patch into the settings object and says what changed, one line per key.
/// Keys the patch does not mention keep whatever the file says.
fn apply_patch(existing: Option<Map<String, Value>>, patch: &Map<String, Value>, apps: &Apps) -> Result<(Map<String, Value>, Vec<String>)> {
    let mut object = existing.filter(|m| !m.is_empty()).unwrap_or_else(fresh);
    let mut changes = Vec::new();
    if patch.is_empty() {
        bail!("There is nothing to save.");
    }
    for (key, value) in patch {
        let cleaned: Option<Value> = match key.as_str() {
            "repoRoots" => Some(json!(clean_roots(value)?)),
            "scanDepth" => {
                let n = value.as_u64().filter(|n| (1..=6).contains(n)).ok_or_else(|| anyhow!("Scan depth must be a whole number from 1 to 6."))?;
                Some(json!(n))
            }
            "shortcut" => {
                let s = value.as_str().map(str::trim).ok_or_else(|| anyhow!("The shortcut must be text."))?;
                if s.chars().count() > 40 || s.chars().any(|c| c.is_control()) {
                    bail!("The shortcut must be one short line, such as == or option+space.");
                }
                Some(json!(s))
            }
            "sound" | "alphabetize" => Some(json!(value.as_bool().ok_or_else(|| anyhow!("{key} must be on or off."))?)),
            "reportsFolder" => {
                let s = value.as_str().map(str::trim).ok_or_else(|| anyhow!("The reports folder must be text."))?;
                let inside = !s.is_empty() && s.len() <= 200 && !s.starts_with('/') && !s.starts_with('~') && !s.chars().any(|c| c.is_control()) && Path::new(s).components().all(|c| matches!(c, std::path::Component::Normal(_)));
                if !inside {
                    bail!("The reports folder must be a folder inside each project, such as docs/reports.");
                }
                Some(json!(s))
            }
            "terminalApp" | "editorApp" => {
                let list = if key == "terminalApp" { &apps.terminals } else { &apps.editors };
                match value.as_str().map(str::trim) {
                    None if value.is_null() => None,
                    Some("") => None,
                    Some(name) if list.iter().any(|(n, _)| n == name) => Some(json!(name)),
                    Some(name) => bail!("{name} is not installed on this Mac."),
                    None => bail!("{key} must be the name of an app."),
                }
            }
            other => bail!("MacBolt has no setting named {other}."),
        };
        let before = object.get(key).cloned();
        if before == cleaned {
            continue;
        }
        match cleaned {
            Some(v) => {
                changes.push(format!("{key} = {}", serde_json::to_string(&v)?));
                object.insert(key.clone(), v);
            }
            None => {
                changes.push(format!("{key}: back to automatic"));
                object.remove(key);
            }
        }
    }
    // The SwiftUI app writes its keys sorted; do the same so the two never reshuffle the file.
    let sorted: BTreeMap<String, Value> = object.into_iter().collect();
    Ok((sorted.into_iter().collect(), changes))
}

fn write_settings(dir: &Path, object: &Map<String, Value>) -> Result<()> {
    let mut text = serde_json::to_string_pretty(object)?;
    text.push('\n');
    util::write_private(&settings_file(dir), text.as_bytes())
}

fn save_in(dir: &Path, patch: &Map<String, Value>, args: &Value, apps: &Apps, effect: Option<String>, asks_first: bool) -> Result<Value> {
    let existing = match read_stored(dir) {
        Stored::Ok(map) => Some(map),
        Stored::Missing => None,
        Stored::Invalid(why) => bail!("{why}. Open the file and fix it; MacBolt will not overwrite it."),
    };
    let (object, changes) = apply_patch(existing, patch, apps)?;
    if changes.is_empty() {
        return Ok(done("Already set that way", None));
    }
    let file = settings_file(dir);
    let preview = Preview {
        effect: effect.unwrap_or_else(|| format!("Saves {} in MacBolt's settings.", if changes.len() == 1 { "one setting".to_string() } else { format!("{} settings", changes.len()) })),
        command: format!("write {}\n{}", util::tilde(&file), changes.join("\n")),
        cwd: None,
        destructive: asks_first,
    };
    if let Some(v) = guard(args, &preview) {
        return Ok(v);
    }
    write_settings(dir, &object)?;
    Ok(done("Settings saved", None))
}

pub fn save(args: &Value) -> Result<Value> {
    let patch: Map<String, Value> = arg(args, "patch")?;
    save_in(&util::data_dir(), &patch, args, &installed_apps(), None, false)
}

fn current_roots(dir: &Path) -> Vec<String> {
    match read_stored(dir) {
        Stored::Ok(map) => listed_roots(&map).0,
        _ => listed_roots(&Map::new()).0,
    }
}

pub fn add_root(args: &Value) -> Result<Value> {
    let path: String = arg(args, "path")?;
    add_root_in(&util::data_dir(), &path, args)
}

fn add_root_in(dir: &Path, path: &str, args: &Value) -> Result<Value> {
    let text = path.trim();
    if text.is_empty() {
        bail!("Type the folder that holds your projects, such as ~/Developer.");
    }
    let folder = util::expand(text);
    let mut roots: Vec<String> = current_roots(dir).into_iter().filter(|r| util::expand(r).is_dir()).collect();
    if roots.iter().any(|r| same_folder(&util::expand(r), &folder)) {
        bail!("{} is already one of your project folders.", short(&folder));
    }
    roots.push(text.to_string());
    let mut patch = Map::new();
    patch.insert("repoRoots".into(), json!(roots));
    let effect = format!("Adds {} to the folders MacBolt searches for git projects.", short(&folder));
    save_in(dir, &patch, args, &Apps { terminals: vec![], editors: vec![] }, Some(effect), false)
}

pub fn remove_root(args: &Value) -> Result<Value> {
    let path: String = arg(args, "path")?;
    remove_root_in(&util::data_dir(), &path, args)
}

fn remove_root_in(dir: &Path, path: &str, args: &Value) -> Result<Value> {
    let folder = util::expand(path.trim());
    let roots = current_roots(dir);
    let kept: Vec<String> = roots.iter().filter(|r| !same_folder(&util::expand(r), &folder)).cloned().collect();
    if kept.len() == roots.len() {
        bail!("{} is not one of your project folders.", short(&folder));
    }
    // Folders that no longer exist are dropped along the way; the rest must leave something to search.
    let kept: Vec<String> = kept.into_iter().filter(|r| util::expand(r).is_dir()).collect();
    if kept.is_empty() {
        bail!("Add another project folder first. MacBolt needs at least one to search.");
    }
    let mut patch = Map::new();
    patch.insert("repoRoots".into(), json!(kept));
    let effect = format!("Stops searching {} for git projects. No files are touched.", short(&folder));
    save_in(dir, &patch, args, &Apps { terminals: vec![], editors: vec![] }, Some(effect), true)
}

fn plain_size(bytes: u64) -> String {
    match bytes {
        b if b >= 1_048_576 => format!("{:.1} MB", b as f64 / 1_048_576.0),
        b if b >= 1024 => format!("{} KB", b / 1024),
        b => format!("{b} bytes"),
    }
}

pub fn clear_cache(args: &Value) -> Result<Value> {
    clear_cache_in(&util::data_dir(), args)
}

/// Deletes `<data folder>/cache` and nothing else. The path is built here, never taken from the page.
fn clear_cache_in(dir: &Path, args: &Value) -> Result<Value> {
    let cache = dir.join("cache");
    let Ok(meta) = cache.symlink_metadata() else {
        return Ok(done("The cache is already empty", None));
    };
    if meta.file_type().is_symlink() || !meta.is_dir() {
        bail!("{} is not a plain folder, so MacBolt will not delete it.", util::tilde(&cache));
    }
    let (bytes, files) = measure(&cache);
    if files == 0 {
        return Ok(done("The cache is already empty", None));
    }
    let preview = Preview {
        effect: format!("Deletes {files} cached files ({}). MacBolt rebuilds them the next time it reads sessions and usage, which makes those screens slower once.", plain_size(bytes)),
        command: util::shell_line("rm", &["-rf", &cache.to_string_lossy()]),
        cwd: None,
        destructive: true,
    };
    if let Some(v) = guard(args, &preview) {
        return Ok(v);
    }
    std::fs::remove_dir_all(&cache)?;
    Ok(done(&format!("Cleared {files} cached files ({})", plain_size(bytes)), None))
}

/// What `which` opens: a fixed web address, or one of MacBolt's own files.
fn doc_target(which: &str, dir: &Path) -> Option<(String, String)> {
    if let Some((_, label, url)) = LINKS.iter().find(|(key, _, _)| *key == which) {
        return Some((label.to_string(), url.to_string()));
    }
    let local = match which {
        "dataFolder" => dir.to_path_buf(),
        "settingsFile" => settings_file(dir),
        "commandsFile" => dir.join("commands.json"),
        "usageFile" => dir.join("command-usage.json"),
        _ => return None,
    };
    Some((util::tilde(&local), local.to_string_lossy().to_string()))
}

pub fn open_doc(args: &Value) -> Result<Value> {
    let which: String = arg(args, "which")?;
    let dir = util::data_dir();
    let (label, target) = doc_target(&which, &dir).ok_or_else(|| anyhow!("MacBolt has nothing to open named {which}."))?;
    let web = target.starts_with("https://");
    if !web && !Path::new(&target).exists() {
        bail!("{label} does not exist yet.");
    }
    // Files open as text; a web address or a folder opens the Mac's own way.
    let argv: Vec<&str> = if !web && Path::new(&target).is_file() { vec!["-t", &target] } else { vec![&target] };
    let preview = Preview {
        effect: if web { format!("Opens {label} ({target}) in your browser.") } else { format!("Opens {label}.") },
        command: util::shell_line("open", &argv),
        cwd: None,
        destructive: false,
    };
    if let Some(v) = guard(args, &preview) {
        return Ok(v);
    }
    let out = util::run("/usr/bin/open", &argv, None, 15)?;
    Ok(done(&format!("Opened {label}"), Some(&out)))
}

/// Shows an installed tool in the Finder, or installs a missing one in a terminal after a yes.
/// Only the commands in `TOOLS` are ever run.
pub fn tool(args: &Value) -> Result<Value> {
    let wanted: String = arg(args, "tool")?;
    let (name, _, install) = TOOLS.iter().find(|t| t.0 == wanted).ok_or_else(|| anyhow!("MacBolt does not use a tool named {wanted}."))?;
    if let Some(path) = util::which(name) {
        let path = path.to_string_lossy().to_string();
        let preview = Preview { effect: format!("Shows {name} in the Finder."), command: util::shell_line("open", &["-R", &path]), cwd: None, destructive: false };
        if let Some(v) = guard(args, &preview) {
            return Ok(v);
        }
        let out = util::run("/usr/bin/open", &["-R", &path], None, 15)?;
        return Ok(done(&format!("Showed {name}"), Some(&out)));
    }
    let home = util::home();
    let mut preview = util::terminal_preview(&home, Some(install));
    // Installing software is worth a yes even though nothing is lost.
    preview.destructive = true;
    if let Some(v) = guard(args, &preview) {
        return Ok(v);
    }
    let out = util::open_in_terminal(&home, Some(install), &format!("Install {name}"))?;
    Ok(done(&format!("Opened a terminal that installs {name}"), Some(&out)))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn apps() -> Apps {
        Apps {
            terminals: vec![("Terminal".into(), "/System/Applications/Utilities/Terminal.app".into()), ("Ghostty".into(), "/Applications/Ghostty.app".into())],
            editors: vec![("Zed".into(), "/Applications/Zed.app".into())],
        }
    }

    fn patch(v: Value) -> Map<String, Value> {
        v.as_object().cloned().unwrap()
    }

    #[test]
    fn reads_versions_out_of_what_tools_print() {
        assert_eq!(parse_version("git version 2.47.1 (Apple Git-154)").as_deref(), Some("2.47.1"));
        assert_eq!(parse_version("Docker version 27.3.1, build ce12230").as_deref(), Some("27.3.1"));
        assert_eq!(parse_version("v22.11.0").as_deref(), Some("22.11.0"));
        assert_eq!(parse_version("cargo 1.83.0 (5ffbef321 2024-10-29)").as_deref(), Some("1.83.0"));
        assert_eq!(parse_version("Vercel CLI 39.1.0\n39.1.0").as_deref(), Some("39.1.0"));
        assert_eq!(parse_version("2.1.0 (Claude Code)").as_deref(), Some("2.1.0"));
        assert_eq!(parse_version("codex-cli 0.80.0-alpha.2").as_deref(), Some("0.80.0-alpha.2"));
        assert_eq!(parse_version("gh version 2.63.2 (2024-12-05)").as_deref(), Some("2.63.2"));
        assert_eq!(parse_version("no numbers here"), None);
    }

    #[test]
    fn counts_each_project_once_under_its_deepest_root() {
        let roots = [PathBuf::from("/u/me"), PathBuf::from("/u/me/projects"), PathBuf::from("/u/me/projects/active")];
        let repos = [
            PathBuf::from("/u/me/dotfiles"),
            PathBuf::from("/u/me/projects/bolt"),
            PathBuf::from("/u/me/projects/active/shop"),
            PathBuf::from("/u/me/projects/active/blog"),
            PathBuf::from("/elsewhere/x"),
        ];
        assert_eq!(count_by_root(&roots, &repos), vec![1, 1, 2]);
    }

    #[test]
    fn the_app_version_comes_from_the_window_config() {
        let v = util::app_version();
        assert!(VERSION_RE.is_match(&v), "{v}");
    }

    #[test]
    fn a_first_save_starts_from_the_mac_apps_defaults() {
        let (object, changes) = apply_patch(None, &patch(json!({ "scanDepth": 4 })), &apps()).unwrap();
        assert_eq!(object["scanDepth"], 4);
        assert_eq!(object["reportsFolder"], "docs/reports");
        assert_eq!(object["runtimes"][0]["command"], "claude");
        assert_eq!(changes, ["scanDepth = 4"]);
        let keys: Vec<&String> = object.keys().collect();
        let mut sorted = keys.clone();
        sorted.sort();
        assert_eq!(keys, sorted, "keys are written sorted, as the Mac app writes them");
    }

    #[test]
    fn a_save_keeps_keys_it_does_not_know() {
        let existing = patch(json!({ "scanDepth": 3, "boxPath": "/usr/local/bin/box", "somethingNew": { "a": [1, 2] }, "sound": true }));
        let (object, changes) = apply_patch(Some(existing), &patch(json!({ "sound": false, "terminalApp": "Ghostty", "scanDepth": 3 })), &apps()).unwrap();
        assert_eq!(object["boxPath"], "/usr/local/bin/box");
        assert_eq!(object["somethingNew"]["a"][1], 2);
        assert_eq!(object["sound"], false);
        assert_eq!(object["terminalApp"], "Ghostty");
        assert_eq!(changes.len(), 2, "an unchanged value is not a change: {changes:?}");
    }

    #[test]
    fn a_save_refuses_what_it_cannot_trust() {
        let a = apps();
        assert!(apply_patch(None, &patch(json!({ "scanDepth": 9 })), &a).is_err());
        assert!(apply_patch(None, &patch(json!({ "scanDepth": "3" })), &a).is_err());
        assert!(apply_patch(None, &patch(json!({ "terminalApp": "Calculator" })), &a).is_err());
        assert!(apply_patch(None, &patch(json!({ "editorApp": "/bin/sh" })), &a).is_err());
        assert!(apply_patch(None, &patch(json!({ "reportsFolder": "../../etc" })), &a).is_err());
        assert!(apply_patch(None, &patch(json!({ "reportsFolder": "/tmp" })), &a).is_err());
        assert!(apply_patch(None, &patch(json!({ "repoRoots": ["/no/such/folder/anywhere"] })), &a).is_err());
        assert!(apply_patch(None, &patch(json!({ "repoRoots": [] })), &a).is_err());
        assert!(apply_patch(None, &patch(json!({ "madeUp": true })), &a).is_err());
        assert!(apply_patch(None, &patch(json!({})), &a).is_err());
        assert!(apply_patch(None, &patch(json!({ "reportsFolder": "docs/out" })), &a).is_ok());
    }

    #[test]
    fn clearing_an_app_choice_removes_the_key() {
        let existing = patch(json!({ "editorApp": "Zed", "sound": true }));
        let (object, changes) = apply_patch(Some(existing), &patch(json!({ "editorApp": "" })), &apps()).unwrap();
        assert!(!object.contains_key("editorApp"));
        assert_eq!(changes, ["editorApp: back to automatic"]);
    }

    #[test]
    fn save_previews_first_and_never_overwrites_a_broken_file() {
        let _lock = crate::util::test_lock();
        let tmp = tempfile::tempdir().unwrap();
        std::fs::write(settings_file(tmp.path()), r#"{"sound":true,"mine":1}"#).unwrap();
        let v = save_in(tmp.path(), &patch(json!({ "sound": false })), &json!({}), &apps(), None, false).unwrap();
        assert_eq!(v["preview"]["destructive"], false);
        assert!(v["preview"]["command"].as_str().unwrap().contains("sound = false"));
        assert_eq!(std::fs::read_to_string(settings_file(tmp.path())).unwrap(), r#"{"sound":true,"mine":1}"#, "a preview changes nothing");

        let same = save_in(tmp.path(), &patch(json!({ "sound": true })), &json!({}), &apps(), None, false).unwrap();
        assert_eq!(same["done"], true, "nothing to change, nothing to confirm");

        std::fs::write(settings_file(tmp.path()), "{ broken").unwrap();
        assert!(save_in(tmp.path(), &patch(json!({ "sound": false })), &json!({ "confirm": true }), &apps(), None, false).is_err());
        assert_eq!(std::fs::read_to_string(settings_file(tmp.path())).unwrap(), "{ broken");
    }

    #[test]
    fn roots_are_added_and_removed_through_a_preview() {
        let tmp = tempfile::tempdir().unwrap();
        let data = tmp.path().join("data");
        let one = tmp.path().join("one");
        let two = tmp.path().join("two");
        for d in [&data, &one, &two] {
            std::fs::create_dir_all(d).unwrap();
        }
        std::fs::write(settings_file(&data), json!({ "repoRoots": [one.to_string_lossy()], "mine": 1 }).to_string()).unwrap();

        let v = add_root_in(&data, &two.to_string_lossy(), &json!({})).unwrap();
        assert!(v["preview"]["effect"].as_str().unwrap().starts_with("Adds "));
        assert!(v["preview"]["command"].as_str().unwrap().contains("two"));
        assert!(add_root_in(&data, &one.to_string_lossy(), &json!({})).unwrap_err().to_string().contains("already"));
        assert!(add_root_in(&data, "/no/such/folder/anywhere", &json!({})).is_err());

        assert!(remove_root_in(&data, &two.to_string_lossy(), &json!({})).unwrap_err().to_string().contains("not one of"));
        assert!(remove_root_in(&data, &one.to_string_lossy(), &json!({})).unwrap_err().to_string().contains("Add another"));

        std::fs::write(settings_file(&data), json!({ "repoRoots": [one.to_string_lossy(), two.to_string_lossy()] }).to_string()).unwrap();
        let v = remove_root_in(&data, &one.to_string_lossy(), &json!({})).unwrap();
        assert_eq!(v["preview"]["destructive"], true, "removing a folder asks first");
        assert!(v["preview"]["effect"].as_str().unwrap().contains("No files are touched"));
    }

    #[test]
    fn clear_cache_is_destructive_and_touches_only_the_cache() {
        let _lock = crate::util::test_lock();
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path();
        assert_eq!(clear_cache_in(dir, &json!({ "confirm": true })).unwrap()["message"], "The cache is already empty");

        std::fs::create_dir_all(dir.join("cache/deep")).unwrap();
        std::fs::write(dir.join("cache/a.json"), "12345").unwrap();
        std::fs::write(dir.join("cache/deep/b.json"), "123").unwrap();
        std::fs::write(dir.join("settings.json"), "{}").unwrap();

        let v = clear_cache_in(dir, &json!({})).unwrap();
        assert_eq!(v["preview"]["destructive"], true);
        assert!(v["preview"]["command"].as_str().unwrap().starts_with("rm -rf "));
        assert!(v["preview"]["command"].as_str().unwrap().ends_with("/cache"));
        assert!(v["preview"]["effect"].as_str().unwrap().contains("2 cached files"));
        assert!(dir.join("cache/a.json").exists(), "a preview deletes nothing");

        let v = clear_cache_in(dir, &json!({ "confirm": true })).unwrap();
        if v["dryRun"] == true {
            assert!(dir.join("cache/a.json").exists());
            return;
        }
        assert!(!dir.join("cache").exists());
        assert!(dir.join("settings.json").exists(), "only the cache goes");
    }

    #[cfg(unix)]
    #[test]
    fn clear_cache_refuses_a_link() {
        let _lock = crate::util::test_lock();
        let tmp = tempfile::tempdir().unwrap();
        let elsewhere = tmp.path().join("precious");
        std::fs::create_dir_all(&elsewhere).unwrap();
        std::fs::write(elsewhere.join("keep.txt"), "x").unwrap();
        let data = tmp.path().join("data");
        std::fs::create_dir_all(&data).unwrap();
        std::os::unix::fs::symlink(&elsewhere, data.join("cache")).unwrap();
        assert!(clear_cache_in(&data, &json!({ "confirm": true })).is_err());
        assert!(elsewhere.join("keep.txt").exists());
    }

    #[test]
    fn only_listed_things_open() {
        let dir = Path::new("/data");
        assert_eq!(doc_target("repository", dir).unwrap().1, "https://github.com/klappe-pm/macbolt");
        assert_eq!(doc_target("settingsFile", dir).unwrap().1, "/data/settings.json");
        assert!(doc_target("https://example.com", dir).is_none());
        assert!(doc_target("../../etc/passwd", dir).is_none());
    }

    #[test]
    fn the_stored_view_keeps_unknown_keys_visible_and_secrets_hidden() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path();
        let root = dir.join("code");
        std::fs::create_dir_all(root.join("shop")).unwrap();
        std::fs::create_dir_all(dir.join("cache")).unwrap();
        std::fs::write(dir.join("cache/index.json"), "0123456789").unwrap();
        std::fs::write(
            settings_file(dir),
            json!({ "repoRoots": [root.to_string_lossy(), "/no/such/folder/anywhere"], "scanDepth": 2, "editorApp": "Zed", "boxPath": "", "apiToken": "do-not-show" }).to_string(),
        )
        .unwrap();
        let v = stored_view(dir, &apps(), &[root.join("shop")]);
        assert_eq!(v["scanDepth"], 2);
        assert_eq!(v["roots"][0]["projects"], 1);
        assert_eq!(v["roots"][0]["exists"], true);
        assert_eq!(v["roots"][1]["exists"], false);
        assert_eq!(v["usingDefaultRoots"], false);
        assert_eq!(v["editorInUse"], "Zed");
        assert_eq!(v["terminalApp"], "");
        assert_eq!(v["terminalInUse"], "Ghostty");
        assert_eq!(v["sound"], true, "a missing key reads as its default");
        let other = v["other"].as_array().unwrap();
        assert!(other.iter().any(|o| o["key"] == "boxPath" && o["value"] == "\"\""));
        assert!(other.iter().any(|o| o["key"] == "apiToken" && o["value"] == "hidden"));
        assert!(!v.to_string().contains("do-not-show"));
        assert_eq!(v["data"]["cacheBytes"], 10);
        assert_eq!(v["data"]["cacheFiles"], 1);
        assert!(v["data"]["files"].as_array().unwrap().iter().any(|f| f["name"] == "settings.json" && f["kind"] == "file"));
    }

    #[test]
    fn a_missing_file_reads_as_defaults_and_creates_nothing() {
        let tmp = tempfile::tempdir().unwrap();
        let v = stored_view(tmp.path(), &apps(), &[]);
        assert_eq!(v["fileExists"], false);
        assert_eq!(v["usingDefaultRoots"], true);
        assert_eq!(v["scanDepth"], 3);
        assert!(v["problem"].is_null());
        assert_eq!(std::fs::read_dir(tmp.path()).unwrap().count(), 0);
    }

    #[test]
    fn a_tool_action_runs_only_what_is_listed() {
        assert!(tool(&json!({ "tool": "rm" })).unwrap_err().to_string().contains("does not use"));
        // git is on every Mac this runs on, so it is shown, not installed. A preview changes nothing.
        let v = tool(&json!({ "tool": "git", "dryRun": true })).unwrap();
        assert_eq!(v["preview"]["destructive"], false);
        assert!(v["preview"]["command"].as_str().unwrap().contains("-R"));
    }
}
