//! Hooks as three sources see them: the registry the source declares (`hooks/hooks.json`), what this Mac
//! registers (`~/.claude/settings.json`) and what a project adds (`<project>/.claude/settings*.json`), plus
//! what the hook pages in `docs/hooks/` say each one blocks and writes. Everything here reads names, events
//! and documented paths; a hook's command line is never sent to the page, because it can carry anything.

use once_cell::sync::Lazy;
use regex::Regex;
use serde_json::Value;
use std::collections::BTreeMap;
use std::path::Path;

/// One entry of a hooks registry (`hooks.json` or a settings file's `hooks` block).
#[derive(Debug, Clone, PartialEq)]
pub struct Entry {
    pub event: String,
    pub matcher: String,
    pub timeout: Option<u64>,
    /// The script or program the command runs, by file name. `None` for a command naming no file.
    pub name: Option<String>,
}

/// The script a hook command runs, by file name. `None` for an inline command.
pub fn hook_script(command: &str) -> Option<String> {
    command
        .split_whitespace()
        .map(|t| t.trim_matches(|c| c == '"' || c == '\''))
        .find(|t| [".sh", ".py", ".js", ".ts", ".mjs"].iter().any(|e| t.ends_with(e)))
        .and_then(|t| Path::new(t).file_name().map(|n| n.to_string_lossy().to_string()))
}

/// A safe short name for a hook command: the script's file name, else the file name of the first path in
/// it (`.../scripts/impeccable hook` is `impeccable`). Never the command text itself.
pub fn hook_name(command: &str) -> Option<String> {
    if let Some(s) = hook_script(command) {
        return Some(s);
    }
    let plain = |n: &str| !n.is_empty() && !n.starts_with('$') && n.chars().all(|c| c.is_ascii_alphanumeric() || "._-".contains(c));
    let by_path = command
        .split_whitespace()
        .map(|t| t.trim_matches(|c| c == '"' || c == '\'' || c == '[' || c == ']'))
        .find(|t| t.contains('/') && !t.starts_with('-'))
        .and_then(|t| Path::new(t).file_name().map(|n| n.to_string_lossy().to_string()))
        .filter(|n| plain(n));
    if by_path.is_some() {
        return by_path;
    }
    // A bare program (`roborev agent-hook run`) is named by its first word, so a hook that runs here is never
    // left off the list. A shell word or an interpreter with no file after it names nothing.
    let first = command.split_whitespace().next()?.trim_matches(|c| c == '"' || c == '\'');
    (plain(first) && !first.starts_with('-') && !SHELL_WORDS.contains(&first)).then(|| first.to_string())
}

/// Words that start a command without naming the program that matters.
const SHELL_WORDS: &[&str] = &["echo", "printf", "sh", "bash", "zsh", "env", "exec", "test", "true", "false", "cd", "exit", "node", "python", "python3", "bun", "deno", "npx", "uvx", "pnpm", "npm"];

/// Every entry of a registry shaped like `hooks.json`: `{ Event: [{ matcher?, hooks: [{ command, timeout? }] }] }`.
pub fn entries(registry: &Value) -> Vec<Entry> {
    let mut out = Vec::new();
    for (event, groups) in registry.as_object().into_iter().flatten() {
        for g in groups.as_array().into_iter().flatten() {
            let matcher = g.get("matcher").and_then(|m| m.as_str()).unwrap_or("").to_string();
            for h in g.get("hooks").and_then(|h| h.as_array()).into_iter().flatten() {
                let cmd = h.get("command").and_then(|c| c.as_str()).unwrap_or("");
                out.push(Entry { event: event.clone(), matcher: matcher.clone(), timeout: h.get("timeout").and_then(|t| t.as_u64()), name: hook_name(cmd) });
            }
        }
    }
    out
}

/// The entries a settings file registers (its `hooks` block), or `None` when the file is not there.
pub fn settings_entries(file: &Path) -> Option<Vec<Entry>> {
    let settings: Value = crate::util::read_json(file).ok()?;
    Some(settings.get("hooks").map(entries).unwrap_or_default())
}

/// The two settings files a project can register hooks in, relative to its folder.
pub const PROJECT_SETTINGS: [&str; 2] = [".claude/settings.json", ".claude/settings.local.json"];

/// `PreToolUse` as the control plane writes it: `pre-tool-use`.
pub fn event_slug(event: &str) -> String {
    let mut out = String::new();
    for (i, c) in event.chars().enumerate() {
        if c.is_ascii_uppercase() {
            if i > 0 {
                out.push('-');
            }
            out.push(c.to_ascii_lowercase());
        } else {
            out.push(c);
        }
    }
    out
}

/// `PreToolUse` in words: `Pre tool use`.
pub fn event_words(event: &str) -> String {
    let mut s = event_slug(event).replace('-', " ");
    if let Some(first) = s.get_mut(0..1) {
        first.make_ascii_uppercase();
    }
    s
}

/// What `docs/hooks/README.md` says about one hook: whether it blocks, the words after yes or no, and its page.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Documented {
    pub blocks: Option<bool>,
    pub blocks_note: String,
    /// The page, relative to the source root (`docs/hooks/daily-drift.md`).
    pub doc: Option<String>,
}

static PAGE_LINK: Lazy<Regex> = Lazy::new(|| Regex::new(r"\]\(([^)#]+\.md)").unwrap());

/// The hook table of `docs/hooks/README.md`, keyed by script file name.
pub fn readme_table(text: &str) -> BTreeMap<String, Documented> {
    let mut out = BTreeMap::new();
    for line in text.lines() {
        let t = line.trim();
        if !t.starts_with("| `") {
            continue;
        }
        let cells: Vec<&str> = t.trim_matches('|').split('|').map(|c| c.trim()).collect();
        if cells.len() < 4 {
            continue;
        }
        let name = cells[0].trim_matches('`').to_string();
        let blocks_cell = cells[2];
        let lower = blocks_cell.to_lowercase();
        let blocks = if lower.starts_with("yes") {
            Some(true)
        } else if lower.starts_with("no") {
            Some(false)
        } else {
            None
        };
        let note = blocks_cell.splitn(2, ',').nth(1).map(|s| s.trim().to_string()).unwrap_or_default();
        let doc = PAGE_LINK.captures(cells[3]).map(|m| format!("docs/hooks/{}", m[1].trim_start_matches("./")));
        out.insert(name, Documented { blocks, blocks_note: note, doc });
    }
    out
}

static WRITE_VERB: Lazy<Regex> = Lazy::new(|| {
    Regex::new(
        r"(?i)\b(?:writes?|written|writing|appends?|appended|appending|logs?|logged|logging|saves?|saved|saving|caches?|cached|commits?|committed|rewrites?|creates?|created|creating|pushes|pushed|clones?|cloned|cloning|cop(?:y|ies|ied|ying)|resets?|resetting|fast[ -]forward(?:s|ed|ing)?|syncs?|synced|syncing|removes?|removed|removing|deletes?|deleted|deleting)\b",
    )
    .unwrap()
});
/// A sentence about what the hook refuses or leaves alone names paths it does not write.
static NOT_A_WRITE: Lazy<Regex> = Lazy::new(|| {
    // A sentence about refusing, or one whose write verb is negated ("never writes", "does not append", "without logging"), names no write.
    Regex::new(r"(?i)\b(?:(?:den(?:y|ies|ied|ial)|blocks?|blocked|refuses?|instead|covers?|earlier|stale)\b|(?:never|not|no longer|without)\s+(?:be\s+)?(?:writ|append|log|sav|creat|commit|push|rewrit|cach|clon|cop|reset|sync|remov|delet))").unwrap()
});
static TICKED: Lazy<Regex> = Lazy::new(|| Regex::new(r"`([^`\n]+)`").unwrap());
static BARE_PATH: Lazy<Regex> = Lazy::new(|| Regex::new(r#"(?:~|\$HOME|\$\{[A-Z_]+(?::-[^}]*)?\}|\$[A-Z_]+)/[^\s`'",;)]+"#).unwrap());
/// A sentence saying the hook takes or holds a lock on a named lock file inside a named folder: the lock
/// file is created there, so it is a write. "inside the repository's git folder" is kept as `<git dir>`.
static LOCK_TAKEN: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r"(?i)\b(?:takes?|taking|holds?|holding)\b.*?\block\b.*?`([^`/\s]+\.f?lock)`\s+inside\s+(?:`([^`\s]+)`|the (?:repository|checkout)'s git (?:folder|directory))").unwrap()
});
static FILE_EXT: Lazy<Regex> = Lazy::new(|| Regex::new(r"\.(?:jsonl?|md|log|toml|ya?ml|txt|lock|flock|csv)$").unwrap());
static CODE_EXT: Lazy<Regex> = Lazy::new(|| Regex::new(r"\.(?:sh|py|m?js|ts|toml)(?:\s|$)").unwrap());

fn looks_like_path(token: &str) -> bool {
    let t = token.trim();
    if t.is_empty() || t.contains(' ') || t.starts_with('-') || t.starts_with("http") || CODE_EXT.is_match(t) {
        return false;
    }
    // The source tree itself (hooks, docs, rules, skills, ci, scripts, workbench) is what the page describes, not what the hook writes.
    for prefix in ["hooks/", "docs/", "rules/", "skills/", "ci/", "scripts/", "workbench/", "origin/"] {
        if t.starts_with(prefix) {
            return false;
        }
    }
    // A lock named by where it sits (`<mirror>.lock`) is a path; a bare `index.lock` says nothing about where.
    if !t.contains('/') && t.starts_with('<') && (t.ends_with(".lock") || t.ends_with(".flock")) {
        return true;
    }
    // A bare folder name (`local/`) says nothing on its own, and a bare file name (a lock file) says nothing about where.
    if !t.contains('/') || (t.ends_with('/') && t.matches('/').count() == 1) {
        return false;
    }
    (t.contains('/') && !t.starts_with("--")) || FILE_EXT.is_match(t)
}

/// Paths a hook page says the hook writes: every path-shaped token in a sentence that uses a writing word,
/// outside the registration, tests and known-gaps sections, tables and sentences about what the hook refuses or never does. Paths it
/// only reads are left out because their sentences say so. Capped at twelve, in order of mention.
pub fn writes_in(text: &str) -> Vec<String> {
    let body = text.strip_prefix("---\n").and_then(|r| r.find("\n---").map(|e| &r[e + 4..])).unwrap_or(text);
    let mut out: Vec<String> = Vec::new();
    let mut skip_section = false;
    for line in body.lines() {
        if let Some(h) = line.strip_prefix("## ") {
            let h = h.to_lowercase();
            // Registration and tests describe the hook's own files; known gaps describe what goes wrong, not what it writes.
            skip_section = h.contains("registration") || h.contains("test") || h.contains("gap");
            continue;
        }
        if skip_section || line.trim_start().starts_with('|') {
            continue;
        }
        for sentence in line.split(". ") {
            if NOT_A_WRITE.is_match(sentence) {
                continue;
            }
            // A lock file the hook takes inside a folder: named with where it sits, since the bare name says nothing about where.
            if let Some(m) = LOCK_TAKEN.captures(sentence) {
                let folder = m.get(2).map(|f| f.as_str().trim_end_matches('/').to_string()).unwrap_or_else(|| "<git dir>".into());
                let p = format!("{folder}/{}", &m[1]);
                if !out.contains(&p) && out.len() < 12 {
                    out.push(p);
                }
            }
            if !WRITE_VERB.is_match(sentence) {
                continue;
            }
            let mut found: Vec<String> = TICKED.captures_iter(sentence).map(|m| m[1].trim().to_string()).filter(|t| looks_like_path(t)).collect();
            found.extend(BARE_PATH.find_iter(sentence).map(|m| m.as_str().trim_end_matches(|c: char| ".,:;".contains(c)).to_string()));
            for p in found {
                if !out.contains(&p) && out.len() < 12 {
                    out.push(p);
                }
            }
        }
    }
    out
}

/// The line (counted from 1) where a hook script steps aside in a beads worker session: an `if` on
/// `BEADS_WORKER` in code, not a comment, in a script that also checks for a linked worktree
/// (`git-common-dir`), which is the worker profile of decision record 048. `None` for a hook that runs
/// in every session, as the safety guards do.
pub fn worker_skip_line(script: &str) -> Option<usize> {
    if !script.contains("git-common-dir") {
        return None;
    }
    script.lines().position(|l| {
        let t = l.trim_start();
        !t.starts_with('#') && t.starts_with("if ") && t.contains("BEADS_WORKER:-")
    }).map(|i| i + 1)
}

/// The leading comment block of a shell script, as one text, for hooks with no page of their own.
pub fn header_comment(script: &str) -> String {
    script.lines().skip(1).take_while(|l| l.starts_with('#')).map(|l| l.trim_start_matches('#').trim()).collect::<Vec<_>>().join(" ")
}

/// Where a hook stands between the source and this Mac, in one tag the page colours. `declared` is a
/// hooks.json entry; `deployed` is a registration on this Mac with the script in place.
pub fn deployment(declared: bool, deployed: bool, foreign_wanted: bool) -> (&'static str, &'static str) {
    match (declared, deployed, foreign_wanted) {
        (true, true, _) => ("declared-deployed", "Declared and deployed"),
        (true, false, _) => ("declared-not-deployed", "Declared, not deployed"),
        (false, true, true) => ("declared-foreign", "Deployed, declared foreign"),
        (false, true, false) => ("deployed-not-declared", "Deployed, not declared"),
        // A control-plane row with no hooks.json entry: nothing registers it anywhere.
        (false, false, _) => ("not-registered", "Not in hooks.json"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn names_the_script_or_program_of_a_hook_command_and_never_the_command() {
        assert_eq!(hook_script("$HOME/.claude/hooks/guardline-pre-tool-use.sh").as_deref(), Some("guardline-pre-tool-use.sh"));
        assert_eq!(hook_script("node \"/x/y/hook.js\" --flag").as_deref(), Some("hook.js"));
        assert_eq!(hook_script("echo hi"), None);
        let impeccable = "[ ! -f \"${CLAUDE_PROJECT_DIR}/.claude/skills/impeccable/scripts/impeccable\" ] || \"${CLAUDE_PROJECT_DIR}/.claude/skills/impeccable/scripts/impeccable\" hook";
        assert_eq!(hook_name(impeccable).as_deref(), Some("impeccable"));
        assert_eq!(hook_name("\"/opt/homebrew/bin/node\" \"/Users/me/.claude/agent-flow/hook.js\"").as_deref(), Some("hook.js"));
        assert_eq!(hook_name("echo SENTINEL_TOKEN=abc"), None);
        assert_eq!(hook_name("roborev agent-hook run").as_deref(), Some("roborev"));
        assert_eq!(hook_name("FOO=bar roborev run"), None);
        assert_eq!(hook_name("node --version"), None);
    }

    #[test]
    fn finds_the_lock_and_the_copied_file_on_the_source_update_page() {
        // An excerpt of docs/hooks/source-update-session-start.md, as written there.
        let doc = "# source-update-session-start\n\n## behavior\n\n### where it looks\n\nThe mirror is `STRATARC_MIRROR`, defaulting to `$HOME/.local/share/stratarc/mirror`. Nobody edits it.\n\n### one run at a time\n\nSeveral sessions can start together. The hook takes a lock by creating `<mirror>.lock` with `mkdir`, because `flock` is absent on macOS. The lock is removed on exit.\n\n### mirror update\n\n1. If the mirror is absent, clone origin into it. A failed clone leaves no partial mirror, prints one line and stops.\n3. Fast forward the mirror to `origin/main`. The hook never merges. If the mirror is dirty, off `main` or diverged, it is reset hard to `origin/main` (tracked content is restored; untracked files, `local/` included, are left in place), and the line it prints says so.\n\n### machine-local state\n\n`<mirror>/local/` holds machine-local state such as `local/project-locations.json`, which `stratarc` reads for project to checkout bindings. It is ignored by git and never committed. The hook resets a dirty or diverged mirror with `git reset --hard` only and never runs `git clean`, so `local/` survives. When the mirror lacks `local/project-locations.json` and the working root has a regular one, the hook copies that single file in once; it never overwrites an existing mirror copy, copies nothing else and does not follow a symlinked `local/`.\n\n## known gaps\n\n- A private sync stopped at the time limit can leave a stale `index.lock` in `.private.git`.\n\n## registration\n\n`stratarc sync` copies the script into each runtime that supports session start hooks.\n";
        assert_eq!(writes_in(doc), vec!["<mirror>.lock", "local/project-locations.json"]);
        // The mirror folder itself is named in a sentence with no writing word, so it is honestly not found.
        assert!(!writes_in(doc).iter().any(|w| w.contains("stratarc/mirror")));
    }

    #[test]
    fn reads_registry_entries_from_both_shapes() {
        let reg = json!({
            "PreToolUse": [{ "matcher": "*", "hooks": [{ "type": "command", "command": "$HOME/.claude/hooks/a.sh" }] }],
            "SessionStart": [{ "hooks": [{ "type": "command", "command": "\"/opt/homebrew/bin/node\" \"/u/.claude/agent-flow/hook.js\"", "timeout": 2 }] }],
        });
        let e = entries(&reg);
        assert_eq!(e.len(), 2);
        assert_eq!(e[0], Entry { event: "PreToolUse".into(), matcher: "*".into(), timeout: None, name: Some("a.sh".into()) });
        assert_eq!(e[1].name.as_deref(), Some("hook.js"));
        assert_eq!(e[1].timeout, Some(2));
        assert_eq!(event_slug("PreToolUse"), "pre-tool-use");
        assert_eq!(event_slug("SessionEnd"), "session-end");
        assert_eq!(event_words("PostToolUseFailure"), "Post tool use failure");
    }

    #[test]
    fn reads_blocks_and_pages_from_the_readme_table() {
        let readme = "| Hook | Event | Blocks | Page |\n|---|---|---|---|\n| `guardline-pre-tool-use.sh` | PreToolUse, every tool | yes, attribution, env dumps, tokens | [guardline-pre-tool-use](guardline-pre-tool-use.md) |\n| `daily-drift-session-end.sh` | SessionEnd | no, report only, prints nothing | [daily-drift](daily-drift.md) |\n";
        let t = readme_table(readme);
        assert_eq!(t["guardline-pre-tool-use.sh"], Documented { blocks: Some(true), blocks_note: "attribution, env dumps, tokens".into(), doc: Some("docs/hooks/guardline-pre-tool-use.md".into()) });
        assert_eq!(t["daily-drift-session-end.sh"].blocks, Some(false));
        assert_eq!(t["daily-drift-session-end.sh"].doc.as_deref(), Some("docs/hooks/daily-drift.md"));
        assert!(!t.contains_key("docs-read-post-tool-use.sh"));
    }

    #[test]
    fn finds_documented_writes_and_leaves_reads_alone() {
        let doc = "---\ntitle: x\n---\n\n# x\n\n`hooks/runtime-drift-session-start.sh` is a SessionStart hook.\n\nThe hook reads `hooks/runtime-drift/calibration.json` from the source root. The result is cached in `~/.cache/agent-runtime-config/runtime-versions.json`, keyed on the binary.\n\n## registration\n\nRegistered in `hooks/hooks.json`; `stratarc sync` writes the script to `~/.claude/hooks/x.sh`.\n\n## behavior again\n\nA denial writes nothing and prints `docs/security.md: write .docs/kernel/security.md instead`.\n\nWhen a version differs the hook writes one work item record, `local/maintenance/drift/<runtime>-<version>.md` in the source root, and prints one line.\n\nIt appends one JSON line to ${XDG_STATE_HOME:-$HOME/.local/state}/docs-reads/reads.jsonl per hit.\nRun `python3 scripts/private/daily-drift.py verify` to check.\n";
        assert_eq!(
            writes_in(doc),
            vec!["~/.cache/agent-runtime-config/runtime-versions.json", "local/maintenance/drift/<runtime>-<version>.md", "${XDG_STATE_HOME:-$HOME/.local/state}/docs-reads/reads.jsonl"]
        );
        assert!(writes_in("The hook reads `a/b.json` and prints a line.").is_empty());
        assert_eq!(header_comment("#!/bin/sh\n# Appends a line to ~/.local/state/x/log.jsonl.\n# Never blocks.\nset -e\n"), "Appends a line to ~/.local/state/x/log.jsonl. Never blocks.");
        assert_eq!(writes_in(&header_comment("#!/bin/sh\n# Appends a line to ~/.local/state/x/log.jsonl.\n")), vec!["~/.local/state/x/log.jsonl"]);
    }

    #[test]
    fn lists_the_save_lock_with_the_folder_it_sits_in() {
        // Sentences from docs/hooks/source-save-session-end.md, as written there.
        let doc = "# source-save-session-end\n\n## behavior\n\nThe hook holds the lock on `source-save-session-end.flock` inside `.private.git` while it runs, so a second session closing at the same time stands down. A held lock is logged.\n\n### one save at a time\n\nSessions can close together. The hook takes an exclusive `flock(2)` lock on `source-save-session-end.flock` inside the repository's git folder before it reads anything it will change, and holds it until the save is done. The earlier lock was a directory made with `mkdir`. A `source-save-session-end.lock` directory left by that version is ignored.\n";
        assert_eq!(writes_in(doc), vec![".private.git/source-save-session-end.flock", "<git dir>/source-save-session-end.flock"]);
        // A lock named with no folder still says nothing about where it is.
        assert!(writes_in("The hook takes a lock on `x.flock` while it runs.").is_empty());
    }

    #[test]
    fn finds_the_beads_worker_skip_in_code_and_not_in_a_safety_guard() {
        let skipping = "#!/usr/bin/env bash\n# A beads worker session skips this hook. BEADS_WORKER alone is not enough.\nset -u\nif [ -n \"${BEADS_WORKER:-}\" ]; then\n  beads_common=$(git rev-parse --git-common-dir)\n  exit 0\nfi\n";
        assert_eq!(worker_skip_line(skipping), Some(4));
        // Only a comment about it, or a check without the worktree test, is not the worker profile.
        assert_eq!(worker_skip_line("#!/bin/sh\n# BEADS_WORKER:- is not read here; git-common-dir\nexit 0\n"), None);
        assert_eq!(worker_skip_line("#!/bin/sh\nif [ -n \"${BEADS_WORKER:-}\" ]; then exit 0; fi\n"), None);
        assert_eq!(worker_skip_line("#!/bin/sh\nguardline check \"$@\"\n"), None);
    }

    #[test]
    fn tags_deployment_in_plain_words() {
        assert_eq!(deployment(true, true, false).1, "Declared and deployed");
        assert_eq!(deployment(true, false, false).0, "declared-not-deployed");
        assert_eq!(deployment(false, true, false).1, "Deployed, not declared");
        assert_eq!(deployment(false, true, true).0, "declared-foreign");
        assert_eq!(deployment(false, false, false).1, "Not in hooks.json");
    }
}
