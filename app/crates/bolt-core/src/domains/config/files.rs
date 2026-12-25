//! Where the source tree is, which checkouts it delivers to, and safe reading and writing of its files.
//! The path and content rules are a port of the Workbench's `configuration-source.mjs`.

use super::matrix::{self, Snapshot, MATRIX_FILE};
use crate::util;
use anyhow::{anyhow, bail, Context, Result};
use once_cell::sync::Lazy;
use regex::Regex;
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

/// The largest text this domain reads or writes for display.
pub const TEXT_LIMIT: u64 = 256 * 1024;

/// The source tree and the home its runtimes hang under. Tests build one over temp folders.
#[derive(Debug, Clone)]
pub struct Ctx {
    pub root: PathBuf,
    pub home: PathBuf,
}

impl Ctx {
    /// Finds agent-runtime-config: the `agentRuntimeConfig` setting, else the home folder, else the project folders.
    pub fn find() -> Option<Ctx> {
        let home = util::home();
        let mut candidates: Vec<PathBuf> = Vec::new();
        if let Ok(p) = std::env::var("BOLT_CONFIG_SOURCE") {
            candidates.push(PathBuf::from(p));
        }
        if let Some(p) = util::settings().get("agentRuntimeConfig").and_then(|v| v.as_str()) {
            candidates.push(util::expand(p));
        }
        candidates.push(home.join("agent-runtime-config"));
        let holds = |p: &Path| p.join(MATRIX_FILE).is_file();
        candidates.into_iter().find(|p| holds(p)).or_else(|| util::find_checkout(&home, "agent-runtime-config", holds)).map(|root| Ctx { root: root.canonicalize().unwrap_or(root), home })
    }

    pub fn rel(&self, relative: &str) -> PathBuf {
        self.root.join(relative)
    }

    /// A path for display: `~/x` under the home, else as is.
    pub fn show(&self, path: &Path) -> String {
        match path.strip_prefix(&self.home) {
            Ok(rest) => format!("~/{}", rest.display()),
            Err(_) => path.display().to_string(),
        }
    }

    pub fn matrix_text(&self) -> Result<String> {
        let file = self.rel(MATRIX_FILE);
        let meta = std::fs::symlink_metadata(&file).with_context(|| format!("could not read {}", file.display()))?;
        if !meta.is_file() || meta.len() > 1024 * 1024 {
            bail!("The source inventory {MATRIX_FILE} is not a regular file or is too large.");
        }
        Ok(std::fs::read_to_string(&file)?)
    }

    pub fn snapshot(&self) -> Result<Snapshot> {
        matrix::snapshot(&self.matrix_text()?)
    }
}

/// The answer when the source tree is not on this Mac.
pub fn unavailable() -> Value {
    json!({
        "available": false,
        "reason": "The agent-runtime-config source tree was not found on this Mac.",
        "fix": "Clone it to ~/agent-runtime-config, or set agentRuntimeConfig in MacBolt's settings to its folder.",
    })
}

/// One column of the matrix: Global or a project.
#[derive(Debug, Clone)]
pub struct Scope {
    pub id: String,
    pub name: String,
    pub status: String,
    /// The project's checkout on this Mac, when it has one.
    pub path: Option<PathBuf>,
}

impl Scope {
    pub fn is_global(&self) -> bool {
        self.id == "global"
    }
    pub fn to_json(&self) -> Value {
        json!({
            "id": self.id,
            "name": self.name,
            "status": self.status,
            "project": self.path.as_ref().map(|p| p.to_string_lossy().to_string()),
            "hasCheckout": self.is_global() || self.path.is_some(),
        })
    }
}

static PROJECT_ID: Lazy<Regex> = Lazy::new(|| Regex::new(r"^[a-z0-9][a-z0-9._-]{0,99}$").unwrap());

pub fn valid_project_id(id: &str) -> bool {
    PROJECT_ID.is_match(id) && !id.contains("..")
}

/// Global first, then every project column of the matrix, each with its checkout when one is found.
pub fn scopes(ctx: &Ctx, snap: &Snapshot) -> Vec<Scope> {
    let mut ids: Vec<String> = Vec::new();
    for s in &snap.sections {
        for c in &s.columns {
            if c != "global" && !ids.contains(c) && valid_project_id(c) {
                ids.push(c.clone());
            }
        }
    }
    let names: BTreeMap<String, String> = util::read_json::<Value>(&ctx.rel("projects/registry.json"))
        .ok()
        .and_then(|v| v.get("projects").and_then(|p| p.as_array()).cloned())
        .unwrap_or_default()
        .iter()
        .filter_map(|p| Some((p.get("id")?.as_str()?.to_string(), p.get("name")?.as_str()?.to_string())))
        .collect();
    let bindings: BTreeMap<String, PathBuf> = util::read_json::<Value>(&ctx.rel("local/project-locations.json"))
        .ok()
        .and_then(|v| v.get("checkouts").and_then(|p| p.as_array()).cloned())
        .unwrap_or_default()
        .iter()
        .filter(|c| c.get("primary").and_then(|v| v.as_bool()).unwrap_or(false))
        .filter_map(|c| Some((c.get("projectId")?.as_str()?.to_string(), PathBuf::from(c.get("path")?.as_str()?))))
        .collect();
    let mut out = vec![Scope { id: "global".into(), name: "Global".into(), status: "active".into(), path: None }];
    let mut unresolved = false;
    for id in ids {
        let row = snap.projects.iter().find(|p| p.project == id);
        let mut path = bindings.get(&id).filter(|p| p.is_dir()).cloned();
        if path.is_none() {
            path = ["active", "inactive"].iter().map(|s| ctx.home.join("projects").join(s).join(&id)).find(|p| p.is_dir());
        }
        unresolved |= path.is_none();
        out.push(Scope {
            name: names.get(&id).cloned().unwrap_or_else(|| id.clone()),
            status: row.map(|r| r.status.clone()).unwrap_or_default(),
            id,
            path,
        });
    }
    // A checkout whose folder name differs from its id is found by its git origin. Only on the real home.
    if unresolved && ctx.home == util::home() {
        let repos: Vec<(PathBuf, String)> = util::find_repos().into_iter().filter_map(|r| origin_of(&r).map(|o| (r, o))).collect();
        for scope in out.iter_mut().filter(|s| s.path.is_none() && !s.is_global()) {
            let origin = snap.projects.iter().find(|p| p.project == scope.id).map(|p| p.origin.to_lowercase()).unwrap_or_default();
            if origin.is_empty() {
                continue;
            }
            scope.path = repos.iter().find(|(_, o)| *o == origin).map(|(p, _)| p.clone());
        }
    }
    out
}

static ORIGIN: Lazy<Regex> = Lazy::new(|| Regex::new(r#"(?m)^\s*url\s*=\s*\S*?[:/]([A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+?)(?:\.git)?\s*$"#).unwrap());

/// `owner/name` of a checkout's origin, lower case, read from `.git/config` (no git process).
fn origin_of(repo: &Path) -> Option<String> {
    let text = std::fs::read_to_string(repo.join(".git/config")).ok()?;
    let at = text.find("[remote \"origin\"]")?;
    ORIGIN.captures(&text[at..]).map(|m| m[1].to_lowercase())
}

/// Reads a text file for display. `None` when it is missing, not a regular file, too large or not text.
pub fn read_text(path: &Path) -> Option<String> {
    let meta = std::fs::metadata(path).ok()?;
    if !meta.is_file() || meta.len() > TEXT_LIMIT {
        return None;
    }
    String::from_utf8(std::fs::read(path).ok()?).ok()
}

static SENSITIVE: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r#"(?i)(?:-----BEGIN (?:[A-Z ]*PRIVATE KEY|OPENSSH PRIVATE KEY)-----|\b(?:ghp|gho|ghu|ghs|github_pat)_[A-Za-z0-9_\-]{16,}|\bsk-(?:proj-)?[A-Za-z0-9_\-]{16,}|\bAKIA[0-9A-Z]{16}\b|\b(?:password|secret|token|api[_-]?key)["']?\s*[:=]\s*["']?[A-Za-z0-9_/+.\-]{16,})"#).unwrap()
});
static LITERAL: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r#"(?im)(?:^|[{,])\s*["']?(?:password|secret|token|(?:[a-z0-9]+_)*api[_-]?key|access[_-]?token|refresh[_-]?token|credential|authorization)["']?\s*[:=]\s*(\S.*)$"#).unwrap()
});
static ENV_REF: Lazy<Regex> = Lazy::new(|| Regex::new(r"^\$\{[A-Z_][A-Z0-9_]*\}$").unwrap());

/// True when the text looks like it holds a credential. Such text is never shown or saved here.
pub fn looks_secret(text: &str) -> bool {
    if SENSITIVE.is_match(text) {
        return true;
    }
    LITERAL.captures_iter(text).any(|m| {
        let v = m[1].trim();
        for q in ['"', '\''] {
            if let Some(rest) = v.strip_prefix(q) {
                let inner = rest.split(q).next().unwrap_or("");
                return !(inner.is_empty() || inner.starts_with("secret://") || ENV_REF.is_match(inner));
            }
        }
        !(v.starts_with("secret://") || v.starts_with("${") || v.starts_with(|c: char| "#,'\"{}[]".contains(c)))
    })
}

/// The version tag of a source file the editor opened: the SHA-256 of its bytes, in hex. A save sends it
/// back so the core can tell when the file changed on disk in between. `None` when it cannot be read.
pub fn etag_of(path: &Path) -> Option<String> {
    let meta = std::fs::metadata(path).ok()?;
    if !meta.is_file() || meta.len() > TEXT_LIMIT {
        return None;
    }
    Some(sha256_hex(&std::fs::read(path).ok()?))
}

/// SHA-256 as lower-case hex. Written out here because no hashing crate is in the dependency tree, and
/// `projects::registry` keeps its own copy private.
pub fn sha256_hex(data: &[u8]) -> String {
    const K: [u32; 64] = [
        0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe,
        0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7,
        0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
        0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
        0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
    ];
    let mut h: [u32; 8] = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
    let mut msg = data.to_vec();
    let bits = (data.len() as u64).wrapping_mul(8);
    msg.push(0x80);
    while msg.len() % 64 != 56 {
        msg.push(0);
    }
    msg.extend_from_slice(&bits.to_be_bytes());
    for chunk in msg.chunks(64) {
        let mut w = [0u32; 64];
        for (i, word) in chunk.chunks(4).enumerate() {
            w[i] = u32::from_be_bytes([word[0], word[1], word[2], word[3]]);
        }
        for i in 16..64 {
            let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
            let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
            w[i] = w[i - 16].wrapping_add(s0).wrapping_add(w[i - 7]).wrapping_add(s1);
        }
        let mut v = h;
        for i in 0..64 {
            let s1 = v[4].rotate_right(6) ^ v[4].rotate_right(11) ^ v[4].rotate_right(25);
            let ch = (v[4] & v[5]) ^ (!v[4] & v[6]);
            let t1 = v[7].wrapping_add(s1).wrapping_add(ch).wrapping_add(K[i]).wrapping_add(w[i]);
            let s0 = v[0].rotate_right(2) ^ v[0].rotate_right(13) ^ v[0].rotate_right(22);
            let maj = (v[0] & v[1]) ^ (v[0] & v[2]) ^ (v[1] & v[2]);
            let t2 = s0.wrapping_add(maj);
            v = [t1.wrapping_add(t2), v[0], v[1], v[2], v[3].wrapping_add(t1), v[4], v[5], v[6]];
        }
        for i in 0..8 {
            h[i] = h[i].wrapping_add(v[i]);
        }
    }
    h.iter().map(|x| format!("{x:08x}")).collect()
}

/// Text for the page: the content, or a note that it is withheld.
pub fn shown_text(path: &Path) -> (Option<String>, Option<String>) {
    match read_text(path) {
        None if path.exists() => (None, Some("Too large or not text, so it is not shown here.".into())),
        None => (None, None),
        Some(t) if looks_secret(&t) => (None, Some("This file may hold a credential, so it is not shown or edited here.".into())),
        Some(t) => (Some(t), None),
    }
}

/// Removes token-shaped values from a short string before it goes to the page.
pub fn clean(value: &str) -> String {
    static TOKEN: Lazy<Regex> = Lazy::new(|| Regex::new(r"\b(?:gh[pousr]_[A-Za-z0-9_]{16,}|github_pat_[A-Za-z0-9_]{16,}|sk-[A-Za-z0-9_-]{16,}|AKIA[A-Z0-9]{16})\b").unwrap());
    static PAIR: Lazy<Regex> = Lazy::new(|| Regex::new(r#"(?i)((?:authorization|password|passwd|secret|api[_-]?key|access[_-]?token|refresh[_-]?token)["']?\s*[:=]\s*)(?:"[^"\n]*"|'[^'\n]*'|[^\n,;)]+)"#).unwrap());
    let s = TOKEN.replace_all(value, "[redacted]");
    PAIR.replace_all(&s, "$1[redacted]").chars().take(500).collect()
}

const PROTECTED: &[&str] = &[
    "AGENTS.md",
    "projects/roots/control-plane.md",
    "rules/secret-protection.md",
    "rules/external-service-actions.md",
    "rules/tiers.json",
    "hooks/guardline-pre-tool-use.sh",
    "hooks/guardline/house-rules.toml",
];
const ROOT_FILES: &[&str] = &["AGENTS.md", "README.md", "permissions.json", "components.json", "stratarc.toml", "project.json"];
const DIRECTORIES: &[&str] = &["agents", "hooks", "rules", "skills", "models", "projects", "templates", "scaffolding", "ci"];
// A credential-shaped name: the word stands alone between dots or underscores (`credentials.json`,
// `client_secret.json`, a folder named `secrets`). A dash joins words of a name, so `design-tokens.json` and a
// skill about secret scanning are sources; what they hold is still checked by `looks_secret`.
static CREDENTIAL_NAME: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r"(?i)(?:^|[._])(?:credentials?|secrets?|tokens?|passwords?|private[-_]?key)(?:[._]|$)|^(?:auth|authentication|key|keys)\.(?:json|toml|ya?ml|pem|key)$").unwrap()
});
static LOCAL_FILE: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?i)(?:^|\.)local\.(?:json|toml|ya?ml)$").unwrap());
static SOURCE_EXT: Lazy<Regex> = Lazy::new(|| Regex::new(r"\.(?:md|json|toml|sh|py|mjs|js|yaml|yml)$").unwrap());

/// Why a global safety source may not be edited here, when it may not.
pub fn protected(relative: &str) -> bool {
    PROTECTED.contains(&relative)
}

/// True when `relative` names a configuration source this domain may show and edit.
pub fn approved(relative: &str) -> bool {
    if relative.is_empty() || relative.len() > 512 || relative.starts_with('/') || relative.contains('\\') || relative.contains('\0') {
        return false;
    }
    let parts: Vec<&str> = relative.split('/').collect();
    if parts.iter().any(|p| p.is_empty() || *p == "." || *p == ".." || *p == "local" || p.starts_with('.')) {
        return false;
    }
    if !protected(relative) && parts.iter().any(|p| CREDENTIAL_NAME.is_match(p) || LOCAL_FILE.is_match(p)) {
        return false;
    }
    if parts.len() == 1 {
        return ROOT_FILES.contains(&relative);
    }
    if !DIRECTORIES.contains(&parts[0]) || (parts[0] == "projects" && parts[1] != "roots") {
        return false;
    }
    SOURCE_EXT.is_match(parts[parts.len() - 1])
}

/// The full path of an approved source file, refusing links and ignored files. The file need not exist yet
/// when `may_create` is set, but its folder must.
pub fn source_file(ctx: &Ctx, relative: &str, may_create: bool) -> Result<PathBuf> {
    if !approved(relative) {
        bail!("{relative} is not an editable configuration source.");
    }
    let mut file = ctx.root.clone();
    let parts: Vec<&str> = relative.split('/').collect();
    for (i, part) in parts.iter().enumerate() {
        file = file.join(part);
        match std::fs::symlink_metadata(&file) {
            Ok(m) if m.file_type().is_symlink() => bail!("Linked source paths cannot be opened."),
            Ok(_) => {}
            Err(_) if may_create && i == parts.len() - 1 => {}
            Err(_) => bail!("{relative} does not exist in the source tree."),
        }
    }
    if ctx.root.join(".git").exists() && util::has_tool("git") {
        let out = util::run("git", &["check-ignore", "--no-index", "-q", "--", relative], Some(&ctx.root), 10)?;
        if out.code == 0 {
            bail!("{relative} is ignored by git, so it cannot be shown or edited here.");
        }
    }
    Ok(file)
}

/// Keeps what the Workbench keeps: permissions may only gain deny and ask entries; registered hooks stay.
pub fn protect_config(relative: &str, before: &str, content: &str) -> Result<()> {
    if !relative.ends_with(".json") {
        return Ok(());
    }
    let next: Value = serde_json::from_str(content).map_err(|e| anyhow!("The edited JSON is not valid: {e}"))?;
    if relative == "permissions.json" {
        let original: Value = serde_json::from_str(before).unwrap_or(json!({}));
        let list = |v: &Value, k: &str| v.get(k).and_then(|x| x.as_array()).cloned();
        let (Some(deny), Some(ask)) = (list(&next, "deny"), list(&next, "ask")) else {
            bail!("permissions.json needs deny and ask lists.");
        };
        let kept = |k: &str, now: &Vec<Value>| list(&original, k).unwrap_or_default().iter().all(|item| now.contains(item));
        let mut keys: Vec<String> = original.as_object().map(|o| o.keys().cloned().collect()).unwrap_or_default();
        keys.extend(next.as_object().map(|o| o.keys().cloned().collect::<Vec<_>>()).unwrap_or_default());
        let others_same = keys.iter().filter(|k| *k != "deny" && *k != "ask").all(|k| original.get(k) == next.get(k));
        if !kept("deny", &deny) || !kept("ask", &ask) || !others_same {
            bail!("Existing permission protections and settings must stay as they are. Here you can only add Always Blocked and Asks First entries.");
        }
    }
    if relative == "hooks/hooks.json" {
        let original: Value = serde_json::from_str(before).unwrap_or(json!({}));
        for (event, groups) in original.as_object().into_iter().flatten() {
            let now = next.get(event).and_then(|v| v.as_array()).cloned().unwrap_or_default();
            if groups.as_array().into_iter().flatten().any(|g| !now.contains(g)) {
                bail!("Existing registered hooks must stay unchanged. Switch a hook off in the Hooks table instead.");
            }
        }
    }
    Ok(())
}

/// The frontmatter block at the top of a Markdown file as ordered key and value pairs.
pub fn frontmatter(text: &str) -> Vec<(String, String)> {
    let Some(rest) = text.strip_prefix("---\n").or_else(|| text.strip_prefix("---\r\n")) else { return vec![] };
    let Some(end) = rest.find("\n---") else { return vec![] };
    let mut out: Vec<(String, String)> = Vec::new();
    for line in rest[..end].lines() {
        if line.starts_with(' ') || line.starts_with('\t') {
            if let Some(last) = out.last_mut() {
                last.1 = format!("{} {}", last.1, line.trim()).trim().to_string();
            }
            continue;
        }
        if let Some((k, v)) = line.split_once(':') {
            let v = v.trim().trim_matches(|c| c == '"' || c == '\'').to_string();
            let v = if v == ">" || v == "|" || v == ">-" || v == "|-" { String::new() } else { v };
            out.push((k.trim().to_string(), v));
        }
    }
    out
}

/// The first heading or first sentence of a Markdown body, for files with no frontmatter description.
pub fn first_paragraph(text: &str) -> String {
    let body = match text.strip_prefix("---\n").and_then(|r| r.find("\n---").map(|e| &r[e + 4..])) {
        Some(b) => b,
        None => text,
    };
    body.lines()
        .map(|l| l.trim())
        .find(|l| !l.is_empty() && !l.starts_with('#') && !l.starts_with("<!--") && !l.starts_with("```") && !l.starts_with('|'))
        .map(|l| l.chars().take(240).collect())
        .unwrap_or_default()
}

/// One commit that touched a file.
#[derive(Debug, Clone, PartialEq)]
pub struct Commit {
    pub hash: String,
    pub at: String,
    pub author: String,
    pub subject: String,
}

/// Parses `git log --format=%H%x1f%cI%x1f%an%x1f%s`.
pub fn parse_log(text: &str) -> Vec<Commit> {
    text.lines()
        .filter_map(|l| {
            let mut p = l.split('\u{1f}');
            Some(Commit { hash: p.next()?.to_string(), at: p.next()?.to_string(), author: p.next()?.to_string(), subject: p.next().unwrap_or("").to_string() })
        })
        .filter(|c| c.hash.len() >= 7 && c.at.len() >= 10)
        .collect()
}

/// The day of a commit on this Mac's calendar. A commit carries its author's offset (often `Z`), so its own
/// date can be a different day from the one the page shows for it.
pub fn local_day(at: &str) -> String {
    chrono::DateTime::parse_from_rfc3339(at).map(|t| t.with_timezone(&chrono::Local).format("%Y-%m-%d").to_string()).unwrap_or_else(|_| at.chars().take(10).collect())
}

/// History for the page: commits per local day (oldest first) and the newest commits.
pub fn history_json(commits: &[Commit]) -> Value {
    let mut days: BTreeMap<String, u64> = BTreeMap::new();
    for c in commits {
        *days.entry(local_day(&c.at)).or_default() += 1;
    }
    json!({
        "total": commits.len(),
        "first": commits.last().map(|c| c.at.clone()),
        "last": commits.first().map(|c| c.at.clone()),
        "byDay": days.iter().map(|(d, n)| json!({ "day": d, "commits": n })).collect::<Vec<_>>(),
        "recent": commits.iter().take(40).map(|c| json!({ "hash": c.hash[..7.min(c.hash.len())], "at": c.at, "author": c.author, "subject": clean(&c.subject) })).collect::<Vec<_>>(),
    })
}

/// The git history of one path inside a repository. Empty when git or the repository is missing.
pub fn history(repo: &Path, relative: &str) -> Vec<Commit> {
    if !repo.join(".git").exists() || !util::has_tool("git") {
        return vec![];
    }
    let follow = !repo.join(relative).is_dir();
    let mut args = vec!["log", "--format=%H%x1f%cI%x1f%an%x1f%s", "-n", "300"];
    if follow {
        args.push("--follow");
    }
    args.extend(["--", relative]);
    util::run("git", &args, Some(repo), 15).map(|o| parse_log(&o.stdout)).unwrap_or_default()
}

/// Newest commit date per source file, from one pass over the source tree's history.
pub fn last_changed(ctx: &Ctx) -> BTreeMap<String, (String, String)> {
    let mut out: BTreeMap<String, (String, String)> = BTreeMap::new();
    if !ctx.root.join(".git").exists() || !util::has_tool("git") {
        return out;
    }
    let Ok(o) = util::run(
        "git",
        &["log", "--format=%x1e%cI", "--name-only", "--", "skills", "rules", "hooks", "agents", "models", "components.json", "permissions.json", "stratarc.toml", "AGENTS.md", "projects/roots"],
        Some(&ctx.root),
        15,
    ) else {
        return out;
    };
    let mut when = String::new();
    for line in o.stdout.lines() {
        if let Some(d) = line.strip_prefix('\u{1e}') {
            when = d.trim().to_string();
        } else if !line.is_empty() && !when.is_empty() {
            // Newest first: the first date seen is the last change, the last seen is when it was added.
            let e = out.entry(line.to_string()).or_insert_with(|| (when.clone(), when.clone()));
            e.1 = when.clone();
        }
    }
    out
}

/// How many lines one text has that the other lacks: (only in `a`, only in `b`).
pub fn line_delta(a: &str, b: &str) -> (usize, usize) {
    let mut counts: BTreeMap<&str, i64> = BTreeMap::new();
    for l in a.lines() {
        *counts.entry(l).or_default() += 1;
    }
    for l in b.lines() {
        *counts.entry(l).or_default() -= 1;
    }
    let only_a = counts.values().filter(|v| **v > 0).sum::<i64>() as usize;
    let only_b = counts.values().filter(|v| **v < 0).map(|v| -v).sum::<i64>() as usize;
    (only_a, only_b)
}

pub fn modified_iso(path: &Path) -> Option<String> {
    let t = std::fs::metadata(path).ok()?.modified().ok()?;
    Some(chrono::DateTime::<chrono::Utc>::from(t).to_rfc3339_opts(chrono::SecondsFormat::Secs, true))
}

pub fn language_of(path: &str) -> &'static str {
    if path.ends_with(".json") {
        "json"
    } else if path.ends_with(".md") {
        "markdown"
    } else {
        "text"
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn approves_only_configuration_sources() {
        assert!(approved("skills/handoff/SKILL.md"));
        assert!(approved("permissions.json"));
        assert!(approved("projects/roots/jobs/AGENTS.md"));
        assert!(approved("rules/secret-protection.md"));
        assert!(!approved("../etc/passwd"));
        assert!(!approved("/etc/passwd"));
        assert!(!approved("local/handoff.md"));
        assert!(!approved("skills/.hidden/SKILL.md"));
        assert!(!approved("projects/registry.json"));
        assert!(!approved("skills/x/credentials.json"));
        assert!(!approved("hooks/settings.local.json"));
        assert!(!approved("skills/x/run.exe"));
        assert!(!approved("workbench/control-plane/server/index.mjs"));
        assert!(!approved("Untitled.md"));
    }

    #[test]
    fn history_counts_commits_by_local_day() {
        let at = "2026-11-22T04:58:08Z";
        let local = chrono::DateTime::parse_from_rfc3339(at).unwrap().with_timezone(&chrono::Local).format("%Y-%m-%d").to_string();
        assert_eq!(local_day(at), local);
        let h = history_json(&[Commit { hash: "abcdef1234".into(), at: at.into(), author: "a".into(), subject: "s".into() }]);
        assert_eq!(h["byDay"][0]["day"], json!(local));
        assert_eq!(local_day("not a date"), "not a date");
    }

    #[test]
    fn a_word_inside_a_dashed_name_is_not_a_credential() {
        // Sources whose names only mention the word.
        assert!(approved("skills/implementing-secret-scanning-with-tools/SKILL.md"));
        assert!(approved("hooks/private-repo-secret-pre-tool-use.sh"));
        assert!(approved("projects/roots/example/design/design-tokens.json"));
        assert!(approved("rules/secret-protection.md"));
        assert!(approved("skills/token-budget/SKILL.md"));
        // Credential-shaped names stay refused.
        assert!(!approved("skills/x/credentials.json"));
        assert!(!approved("skills/x/secrets.json"));
        assert!(!approved("skills/x/token.json"));
        assert!(!approved("skills/x/client_secret.json"));
        assert!(!approved("skills/x/app.secrets.json"));
        assert!(!approved("skills/secrets/SKILL.md"));
        assert!(!approved("hooks/settings.local.json"));
        assert!(!approved("hooks/auth.json"));
    }

    #[test]
    fn spots_credentials_and_lets_references_through() {
        assert!(looks_secret("token = \"abcdefghijklmnop1234\""));
        assert!(looks_secret(concat!("x\n-----BEGIN OPENSSH PRIV", "ATE KEY-----\n")));
        assert!(looks_secret("{\n  \"api_key\": \"hunter2\"\n}"));
        assert!(looks_secret("password: hunter2"));
        assert!(!looks_secret("{\n  \"api_key\": \"${OPENAI_API_KEY}\"\n}"));
        assert!(!looks_secret("token: secret://kc/gh"));
        assert!(!looks_secret("# Rules\n\nNever print a token to the log.\n"));
    }

    #[test]
    fn permissions_can_only_gain_blocks() {
        let before = r#"{"defaultMode":"auto","allow":["Read(a)"],"deny":["Bash(sudo *)"],"ask":[]}"#;
        let more = r#"{"defaultMode":"auto","allow":["Read(a)"],"deny":["Bash(sudo *)","Bash(rm -rf *)"],"ask":["Bash(git push)"]}"#;
        assert!(protect_config("permissions.json", before, more).is_ok());
        let fewer = r#"{"defaultMode":"auto","allow":["Read(a)"],"deny":[],"ask":[]}"#;
        assert!(protect_config("permissions.json", before, fewer).is_err());
        let wider = r#"{"defaultMode":"auto","allow":["Read(a)","Bash(*)"],"deny":["Bash(sudo *)"],"ask":[]}"#;
        assert!(protect_config("permissions.json", before, wider).is_err());
        assert!(protect_config("permissions.json", before, "{not json").is_err());
        let hooks = r#"{"PreToolUse":[{"matcher":"*","hooks":[{"type":"command","command":"a.sh"}]}]}"#;
        assert!(protect_config("hooks/hooks.json", hooks, r#"{"PreToolUse":[]}"#).is_err());
        assert!(protect_config("hooks/hooks.json", hooks, hooks).is_ok());
    }

    #[test]
    fn reads_frontmatter_history_and_deltas() {
        let fm = frontmatter("---\nname: handoff\ndescription: \"Compact the chat\"\nmodel: sonnet\n---\n\nBody line.\n");
        assert_eq!(fm[0], ("name".to_string(), "handoff".to_string()));
        assert_eq!(fm[1].1, "Compact the chat");
        assert_eq!(first_paragraph("---\nname: x\n---\n\n# Title\n\nFirst real line.\n"), "First real line.");
        let log = "aaaaaaaaaa\u{1f}2026-12-01T10:00:00+00:00\u{1f}Kev\u{1f}first\nbbbbbbbbbb\u{1f}2026-12-01T09:00:00+00:00\u{1f}Kev\u{1f}second\ncccccccccc\u{1f}2026-11-20T09:00:00+00:00\u{1f}Kev\u{1f}third\n";
        let commits = parse_log(log);
        assert_eq!(commits.len(), 3);
        let h = history_json(&commits);
        assert_eq!(h["byDay"][0]["day"], "2026-11-20");
        assert_eq!(h["byDay"][1]["commits"], 2);
        assert_eq!(h["recent"][0]["hash"], "aaaaaaa");
        assert_eq!(line_delta("a\nb\nc\n", "a\nc\nd\ne\n"), (1, 2));
    }

    #[test]
    fn etag_is_the_sha256_of_the_bytes() {
        assert_eq!(sha256_hex(b""), "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
        assert_eq!(sha256_hex(b"abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("a.md");
        std::fs::write(&file, "abc").unwrap();
        assert_eq!(etag_of(&file).as_deref(), Some("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"));
        assert!(etag_of(&dir.path().join("missing.md")).is_none());
        assert!(etag_of(dir.path()).is_none());
    }

    #[test]
    fn redacts_token_shaped_values() {
        assert_eq!(clean("Bash(curl -H authorization: abc123)"), "Bash(curl -H authorization: [redacted])");
        assert!(clean(concat!("ghp_", "abcdefghijklmnopqrstuv")).contains("[redacted]"));
    }
}
