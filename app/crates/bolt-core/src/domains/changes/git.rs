//! repos.*: every local repository, what has changed in it, and the git steps that move it.

use super::{change, Step};
use crate::util;
use anyhow::{anyhow, Result};
use chrono::{DateTime, Duration, Local, NaiveDate, SecondsFormat, Utc};
use rayon::prelude::*;
use regex::Regex;
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::{Component, Path, PathBuf};

const READ_TIMEOUT: u64 = 8;
const NET_TIMEOUT: u64 = 90;
/// The most diff or file text sent to the page.
const TEXT_CAP: usize = 300_000;

// ---------------------------------------------------------------------------------------------
// Parsers (text in, values out)
// ---------------------------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(super) struct FileChange {
    pub path: String,
    /// The earlier path of a renamed or copied file.
    pub orig_path: Option<String>,
    /// "Staged", "Changed", "Staged and changed", "New" (untracked) or "Conflict".
    pub state: String,
    /// "Modified", "Added", "Deleted", "Renamed", "Copied", "Type changed", "Untracked", "Conflict".
    pub kind: String,
    pub staged: bool,
    pub unstaged: bool,
    pub untracked: bool,
    pub conflict: bool,
    pub additions: Option<u64>,
    pub deletions: Option<u64>,
}

#[derive(Debug, Clone, Default, PartialEq)]
pub(super) struct Status {
    pub oid: Option<String>,
    /// None when HEAD is detached.
    pub branch: Option<String>,
    pub upstream: Option<String>,
    pub ahead: u64,
    pub behind: u64,
    pub files: Vec<FileChange>,
}

impl Status {
    pub fn staged(&self) -> usize {
        self.files.iter().filter(|f| f.staged).count()
    }
    pub fn unstaged(&self) -> usize {
        self.files.iter().filter(|f| f.unstaged).count()
    }
    pub fn untracked(&self) -> usize {
        self.files.iter().filter(|f| f.untracked).count()
    }
    pub fn conflicts(&self) -> usize {
        self.files.iter().filter(|f| f.conflict).count()
    }
}

fn kind_word(code: char) -> &'static str {
    match code {
        'M' => "Modified",
        'A' => "Added",
        'D' => "Deleted",
        'R' => "Renamed",
        'C' => "Copied",
        'T' => "Type changed",
        _ => "Modified",
    }
}

fn tracked(xy: &str, path: &str, orig: Option<&str>) -> FileChange {
    let mut chars = xy.chars();
    let x = chars.next().unwrap_or('.');
    let y = chars.next().unwrap_or('.');
    let staged = x != '.';
    let unstaged = y != '.';
    FileChange {
        path: path.to_string(),
        orig_path: orig.map(str::to_string),
        state: match (staged, unstaged) {
            (true, true) => "Staged and changed",
            (true, false) => "Staged",
            _ => "Changed",
        }
        .to_string(),
        kind: kind_word(if staged { x } else { y }).to_string(),
        staged,
        unstaged,
        untracked: false,
        conflict: false,
        additions: None,
        deletions: None,
    }
}

/// Parses `git status --porcelain=v2 --branch -z`.
pub(super) fn parse_status(text: &str) -> Status {
    let mut st = Status::default();
    let mut it = text.split('\0');
    while let Some(entry) = it.next() {
        if entry.is_empty() {
            continue;
        }
        if let Some(rest) = entry.strip_prefix("# ") {
            if let Some(v) = rest.strip_prefix("branch.oid ") {
                st.oid = Some(v.to_string()).filter(|s| s != "(initial)");
            } else if let Some(v) = rest.strip_prefix("branch.head ") {
                st.branch = Some(v.to_string()).filter(|s| s != "(detached)");
            } else if let Some(v) = rest.strip_prefix("branch.upstream ") {
                st.upstream = Some(v.to_string());
            } else if let Some(v) = rest.strip_prefix("branch.ab ") {
                for part in v.split_whitespace() {
                    if let Some(n) = part.strip_prefix('+') {
                        st.ahead = n.parse().unwrap_or(0);
                    } else if let Some(n) = part.strip_prefix('-') {
                        st.behind = n.parse().unwrap_or(0);
                    }
                }
            }
            continue;
        }
        if let Some(rest) = entry.strip_prefix("1 ") {
            // XY sub mH mI mW hH hI path
            let parts: Vec<&str> = rest.splitn(8, ' ').collect();
            if parts.len() == 8 {
                st.files.push(tracked(parts[0], parts[7], None));
            }
        } else if let Some(rest) = entry.strip_prefix("2 ") {
            // XY sub mH mI mW hH hI Xscore path, then the original path as its own entry
            let parts: Vec<&str> = rest.splitn(9, ' ').collect();
            let orig = it.next();
            if parts.len() == 9 {
                st.files.push(tracked(parts[0], parts[8], orig));
            }
        } else if let Some(rest) = entry.strip_prefix("u ") {
            // XY sub m1 m2 m3 mW h1 h2 h3 path
            let parts: Vec<&str> = rest.splitn(10, ' ').collect();
            if parts.len() == 10 {
                st.files.push(FileChange {
                    path: parts[9].to_string(),
                    orig_path: None,
                    state: "Conflict".into(),
                    kind: "Conflict".into(),
                    staged: false,
                    unstaged: true,
                    untracked: false,
                    conflict: true,
                    additions: None,
                    deletions: None,
                });
            }
        } else if let Some(path) = entry.strip_prefix("? ") {
            st.files.push(FileChange {
                path: path.to_string(),
                orig_path: None,
                state: "New".into(),
                kind: "Untracked".into(),
                staged: false,
                unstaged: false,
                untracked: true,
                conflict: false,
                additions: None,
                deletions: None,
            });
        }
    }
    st
}

/// Parses `git diff --numstat -z` into path -> (added, deleted). Binary files give no numbers.
pub(super) fn parse_numstat(text: &str) -> HashMap<String, (Option<u64>, Option<u64>)> {
    let mut map = HashMap::new();
    let mut it = text.split('\0');
    while let Some(entry) = it.next() {
        let parts: Vec<&str> = entry.splitn(3, '\t').collect();
        if parts.len() != 3 {
            continue;
        }
        let nums = (parts[0].parse().ok(), parts[1].parse().ok());
        if parts[2].is_empty() {
            // A rename: the old and new paths follow as their own entries.
            let _old = it.next();
            if let Some(new) = it.next() {
                map.insert(new.to_string(), nums);
            }
        } else {
            map.insert(parts[2].to_string(), nums);
        }
    }
    map
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(super) struct Remote {
    pub name: String,
    /// Never carries a user name with a password or a token.
    pub url: String,
    /// "owner/repo" when the remote is on GitHub.
    pub github: Option<String>,
}

/// Reads the remotes from the text of a `.git/config` file.
pub(super) fn parse_remotes(config: &str) -> Vec<Remote> {
    let mut remotes: Vec<Remote> = Vec::new();
    let mut current: Option<String> = None;
    for line in config.lines() {
        let line = line.trim();
        if line.starts_with('[') {
            current = line
                .strip_prefix("[remote \"")
                .and_then(|r| r.strip_suffix("\"]"))
                .map(str::to_string);
            continue;
        }
        let Some(name) = &current else { continue };
        if let Some((key, value)) = line.split_once('=') {
            if key.trim() == "url" && !remotes.iter().any(|r| &r.name == name) {
                let url = clean_url(value.trim());
                remotes.push(Remote { name: name.clone(), github: github_slug(&url), url });
            }
        }
    }
    remotes
}

/// Drops any password or token from a remote address (`https://user:token@host/x` -> `https://host/x`).
pub(super) fn clean_url(url: &str) -> String {
    let Some((scheme, rest)) = url.split_once("://") else { return url.to_string() };
    let (authority, path) = match rest.find('/') {
        Some(i) => (&rest[..i], &rest[i..]),
        None => (rest, ""),
    };
    let Some((userinfo, host)) = authority.rsplit_once('@') else { return url.to_string() };
    if scheme.starts_with("http") {
        return format!("{scheme}://{host}{path}");
    }
    let user = userinfo.split(':').next().unwrap_or("");
    format!("{scheme}://{user}@{host}{path}")
}

pub(super) fn github_slug(url: &str) -> Option<String> {
    static RE: once_cell::sync::Lazy<Regex> =
        once_cell::sync::Lazy::new(|| Regex::new(r"(?i)^(?:(?:https?|ssh|git)://)?(?:[^@/\s]+@)?(?:www\.)?github\.com(?::\d+)?[:/]+([A-Za-z0-9_.-]+)/([A-Za-z0-9_.-]+?)(?:\.git)?/?$").unwrap());
    RE.captures(url.trim()).map(|c| format!("{}/{}", &c[1], &c[2]))
}

/// "[ahead 2, behind 1]" -> (2, 1, false); "[gone]" -> (0, 0, true).
pub(super) fn parse_track(track: &str) -> (u64, u64, bool) {
    let inner = track.trim().trim_start_matches('[').trim_end_matches(']');
    let mut ahead = 0;
    let mut behind = 0;
    let mut gone = false;
    for part in inner.split(',') {
        let part = part.trim();
        if part == "gone" {
            gone = true;
        } else if let Some(n) = part.strip_prefix("ahead ") {
            ahead = n.parse().unwrap_or(0);
        } else if let Some(n) = part.strip_prefix("behind ") {
            behind = n.parse().unwrap_or(0);
        }
    }
    (ahead, behind, gone)
}

const BRANCH_FORMAT: &str =
    "%(refname:short)%1f%(upstream:short)%1f%(upstream:track)%1f%(committerdate:iso-strict)%1f%(subject)%1f%(HEAD)%1f%(objectname:short)%1f%(authorname)";

/// Parses `git for-each-ref refs/heads --format=BRANCH_FORMAT`.
pub(super) fn parse_branches(text: &str) -> Vec<Value> {
    text.lines()
        .filter_map(|line| {
            let p: Vec<&str> = line.split('\u{1f}').collect();
            if p.len() < 8 {
                return None;
            }
            let (ahead, behind, gone) = parse_track(p[2]);
            Some(json!({
                "name": p[0],
                "current": p[5].trim() == "*",
                "upstream": Some(p[1]).filter(|s| !s.is_empty()),
                "upstreamGone": gone,
                "ahead": ahead,
                "behind": behind,
                "lastCommitAt": Some(p[3]).filter(|s| !s.is_empty()),
                "subject": p[4],
                "hash": p[6],
                "author": p[7],
            }))
        })
        .collect()
}

/// Parses `git log --format=%h%x1f%cI%x1f%an%x1f%s`.
pub(super) fn parse_commits(text: &str) -> Vec<Value> {
    text.lines()
        .filter_map(|line| {
            let p: Vec<&str> = line.splitn(4, '\u{1f}').collect();
            (p.len() == 4).then(|| json!({ "hash": p[0], "at": p[1], "author": p[2], "subject": p[3] }))
        })
        .collect()
}

/// Parses `git stash list --format=%gd%x1f%cI%x1f%gs`.
pub(super) fn parse_stashes(text: &str) -> Vec<Value> {
    text.lines()
        .filter_map(|line| {
            let p: Vec<&str> = line.splitn(3, '\u{1f}').collect();
            (p.len() == 3).then(|| json!({ "ref": p[0], "at": p[1], "message": p[2] }))
        })
        .collect()
}

/// Parses `git worktree list --porcelain`.
pub(super) fn parse_worktrees(text: &str) -> Vec<Value> {
    let mut out = Vec::new();
    for block in text.split("\n\n") {
        let mut path = None;
        let mut head = None;
        let mut branch = None;
        let mut detached = false;
        let mut locked = false;
        let mut prunable = false;
        let mut bare = false;
        for line in block.lines() {
            if let Some(v) = line.strip_prefix("worktree ") {
                path = Some(v.to_string());
            } else if let Some(v) = line.strip_prefix("HEAD ") {
                head = Some(v.chars().take(8).collect::<String>());
            } else if let Some(v) = line.strip_prefix("branch ") {
                branch = Some(v.trim_start_matches("refs/heads/").to_string());
            } else if line == "detached" {
                detached = true;
            } else if line == "bare" {
                bare = true;
            } else if line.starts_with("locked") {
                locked = true;
            } else if line.starts_with("prunable") {
                prunable = true;
            }
        }
        if let Some(p) = path {
            let pb = PathBuf::from(&p);
            out.push(json!({
                "path": p,
                "shown": util::tilde(&pb),
                "head": head,
                "branch": branch,
                "detached": detached,
                "bare": bare,
                "locked": locked,
                "prunable": prunable,
                "main": out.is_empty(),
            }));
        }
    }
    out
}

/// One row per day for the `days` days ending `today`, counting the dates in `text` (one `YYYY-MM-DD` per line).
pub(super) fn days_series(text: &str, today: NaiveDate, days: i64) -> Vec<Value> {
    let mut counts: HashMap<&str, u64> = HashMap::new();
    for line in text.lines() {
        *counts.entry(line.trim()).or_insert(0) += 1;
    }
    (0..days)
        .rev()
        .map(|back| {
            let day = (today - Duration::days(back)).format("%Y-%m-%d").to_string();
            json!({ "day": day, "commits": counts.get(day.as_str()).copied().unwrap_or(0) })
        })
        .collect()
}

/// Files whose contents are never sent to the page: keys, tokens, environment files.
pub(super) fn is_sensitive(path: &str) -> bool {
    let name = path.trim_end_matches('/').rsplit('/').next().unwrap_or("").to_lowercase();
    let ext = name.rsplit_once('.').map(|(_, e)| e).unwrap_or("");
    if name == ".envrc" || ["tfstate", "tfvars"].contains(&ext) || name.ends_with(".tfstate.backup") {
        return true;
    }
    if name == ".env" || name.starts_with(".env.") || name.ends_with(".env") {
        return !(name.ends_with(".example") || name.ends_with(".sample") || name.ends_with(".template"));
    }
    if ["pem", "key", "p12", "pfx", "jks", "keystore", "mobileprovision"].contains(&ext) {
        return true;
    }
    if [".npmrc", ".netrc", ".pypirc", "id_rsa", "id_ed25519", "id_ecdsa", "id_dsa"].contains(&name.as_str()) {
        return true;
    }
    let code = ["rs", "ts", "tsx", "js", "jsx", "mjs", "swift", "py", "go", "md", "html", "css", "sql"];
    (name.contains("credential") || name.contains("secret") || name.contains("token")) && !code.contains(&ext)
}

/// A path from the page must stay inside the repository: relative, no `..`, no empty parts.
pub(super) fn safe_rel(path: &str) -> Result<String> {
    let p = Path::new(path);
    if path.is_empty() || path.contains('\0') || p.is_absolute() {
        return Err(anyhow!("not a file inside this repository: {path}"));
    }
    if p.components().any(|c| !matches!(c, Component::Normal(_))) {
        return Err(anyhow!("not a file inside this repository: {path}"));
    }
    // git's own folder: its config can hold a token.
    if in_git_folder(p) {
        return Err(anyhow!("{path} is part of git's own folder"));
    }
    Ok(path.to_string())
}

fn in_git_folder(path: &Path) -> bool {
    path.components().any(|c| c.as_os_str().eq_ignore_ascii_case(".git"))
}

fn cap(mut text: String) -> (String, bool) {
    if text.len() <= TEXT_CAP {
        return (text, false);
    }
    let mut end = TEXT_CAP;
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    text.truncate(end);
    (text, true)
}

// ---------------------------------------------------------------------------------------------
// Reading a repository
// ---------------------------------------------------------------------------------------------

/// Where a checkout keeps its git files. A linked worktree has its own folder plus the shared one.
pub(super) struct GitDirs {
    pub own: PathBuf,
    pub common: PathBuf,
    pub linked: bool,
}

pub(super) fn git_dirs(repo: &Path) -> Option<GitDirs> {
    let dot = repo.join(".git");
    if dot.is_dir() {
        return Some(GitDirs { own: dot.clone(), common: dot, linked: false });
    }
    let text = std::fs::read_to_string(&dot).ok()?;
    let target = text.lines().find_map(|l| l.strip_prefix("gitdir:"))?.trim();
    let own = if Path::new(target).is_absolute() { PathBuf::from(target) } else { repo.join(target) };
    let common = match std::fs::read_to_string(own.join("commondir")) {
        Ok(c) => {
            let c = c.trim();
            let joined = if Path::new(c).is_absolute() { PathBuf::from(c) } else { own.join(c) };
            // "worktrees/x/../.." reads badly on screen; use the real folder.
            joined.canonicalize().unwrap_or(joined)
        }
        Err(_) => own.clone(),
    };
    Some(GitDirs { own, common, linked: true })
}

pub(super) fn remotes_of(repo: &Path) -> Vec<Remote> {
    git_dirs(repo)
        .and_then(|d| std::fs::read_to_string(d.common.join("config")).ok())
        .map(|c| parse_remotes(&c))
        .unwrap_or_default()
}

/// The remote used for pushes and pull requests: `origin`, else the first one.
pub(super) fn main_remote(remotes: &[Remote]) -> Option<&Remote> {
    remotes.iter().find(|r| r.name == "origin").or_else(|| remotes.first())
}

fn default_branch(dirs: &GitDirs, remote: &str) -> Option<String> {
    let head = dirs.common.join("refs/remotes").join(remote).join("HEAD");
    if let Ok(text) = std::fs::read_to_string(head) {
        let prefix = format!("ref: refs/remotes/{remote}/");
        if let Some(name) = text.trim().strip_prefix(&prefix) {
            return Some(name.to_string());
        }
    }
    let packed = std::fs::read_to_string(dirs.common.join("packed-refs")).unwrap_or_default();
    for name in ["main", "master"] {
        let full = format!("refs/remotes/{remote}/{name}");
        if dirs.common.join(&full).exists() || packed.lines().any(|l| l.ends_with(&format!(" {full}"))) {
            return Some(name.to_string());
        }
    }
    None
}

fn iso(time: std::time::SystemTime) -> String {
    DateTime::<Utc>::from(time).to_rfc3339_opts(SecondsFormat::Secs, true)
}

fn fetched_at(dirs: &GitDirs) -> Option<String> {
    [&dirs.own, &dirs.common]
        .iter()
        .filter_map(|d| std::fs::metadata(d.join("FETCH_HEAD")).ok()?.modified().ok())
        .max()
        .map(iso)
}

fn stash_count(dirs: &GitDirs) -> usize {
    std::fs::read_to_string(dirs.common.join("logs/refs/stash")).map(|t| t.lines().count()).unwrap_or(0)
}

/// Local branches, counted from the files git keeps (loose refs plus packed ones), without running git.
fn branch_count(dirs: &GitDirs) -> usize {
    let heads = dirs.common.join("refs/heads");
    let mut names: std::collections::BTreeSet<String> = walkdir::WalkDir::new(&heads)
        .max_depth(8)
        .into_iter()
        .filter_map(|e| e.ok())
        .filter(|e| e.file_type().is_file())
        .filter_map(|e| e.path().strip_prefix(&heads).ok().map(|p| p.to_string_lossy().to_string()))
        .collect();
    if let Ok(packed) = std::fs::read_to_string(dirs.common.join("packed-refs")) {
        names.extend(packed.lines().filter_map(|l| l.split_once(" refs/heads/").map(|(_, n)| n.to_string())));
    }
    names.len()
}

fn worktree_count(dirs: &GitDirs) -> usize {
    1 + std::fs::read_dir(dirs.common.join("worktrees")).map(|d| d.filter_map(|e| e.ok()).filter(|e| e.path().is_dir()).count()).unwrap_or(0)
}

/// A read-only git call: never takes the index lock, so it cannot get in the way of other work.
fn git_read(repo: &Path, args: &[&str]) -> Result<util::Output> {
    // Hooks belong to changes the person asked for, not to a read.
    let mut full = vec!["--no-optional-locks", "-c", "core.hooksPath=/dev/null"];
    full.extend_from_slice(args);
    util::run("git", &full, Some(repo), READ_TIMEOUT)
}

pub(super) fn read_status(repo: &Path) -> Result<Status> {
    let out = git_read(repo, &["status", "--porcelain=v2", "--branch", "--ignore-submodules=dirty", "-z"])?;
    if !out.ok {
        return Err(anyhow!("git status did not work in {}: {}", util::tilde(repo), out.stderr.trim()));
    }
    Ok(parse_status(&out.stdout))
}

fn name_of(repo: &Path) -> String {
    repo.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default()
}

/// The fields shared by a list row and the detail screen.
fn summary(repo: &Path) -> Value {
    let id = repo.to_string_lossy().to_string();
    let mut row = json!({
        "id": id,
        "name": name_of(repo),
        "project": id,
        "projectName": name_of(repo),
        "path": util::tilde(repo),
    });
    let Some(dirs) = git_dirs(repo) else {
        row["error"] = json!("This folder's .git could not be read");
        return row;
    };
    let remotes = remotes_of(repo);
    let remote = main_remote(&remotes);
    row["remote"] = json!(remote.map(|r| r.name.clone()));
    row["remoteUrl"] = json!(remote.map(|r| r.url.clone()));
    row["github"] = json!(remote.and_then(|r| r.github.clone()));
    row["defaultBranch"] = json!(remote.and_then(|r| default_branch(&dirs, &r.name)));
    row["fetchedAt"] = json!(fetched_at(&dirs));
    row["stashes"] = json!(stash_count(&dirs));
    row["worktrees"] = json!(worktree_count(&dirs));
    row["branchCount"] = json!(branch_count(&dirs));
    row["linkedWorktree"] = json!(dirs.linked);
    if dirs.linked && dirs.common.file_name().map(|n| n == ".git").unwrap_or(false) {
        row["worktreeOf"] = json!(dirs.common.parent().map(|m| m.to_string_lossy().to_string()));
    }
    match read_status(repo) {
        Ok(st) => {
            row["branch"] = json!(st.branch);
            row["detached"] = json!(st.branch.is_none());
            row["head"] = json!(st.oid.as_ref().map(|o| o.chars().take(8).collect::<String>()));
            row["upstream"] = json!(st.upstream);
            row["ahead"] = json!(st.ahead);
            row["behind"] = json!(st.behind);
            row["staged"] = json!(st.staged());
            row["unstaged"] = json!(st.unstaged());
            row["untracked"] = json!(st.untracked());
            row["conflicts"] = json!(st.conflicts());
            row["changed"] = json!(st.files.len());
            // Without an upstream git has no "ahead": count what is on no remote at all.
            if st.upstream.is_none() && st.oid.is_some() && remote.is_some() {
                let n = git_read(repo, &["rev-list", "--count", "HEAD", "--not", "--remotes"]).ok().filter(|o| o.ok).and_then(|o| o.stdout.trim().parse::<u64>().ok());
                row["unpublished"] = json!(n.unwrap_or(0));
            }
        }
        Err(e) => {
            row["error"] = json!(e.to_string());
        }
    }
    if let Ok(out) = git_read(repo, &["log", "-1", "--format=%cI%x1f%s%x1f%h%x1f%an"]) {
        let p: Vec<&str> = out.stdout.trim_end().splitn(4, '\u{1f}').collect();
        if out.ok && p.len() == 4 {
            row["lastCommitAt"] = json!(p[0]);
            row["lastCommitSubject"] = json!(p[1]);
            row["lastCommitHash"] = json!(p[2]);
            row["lastCommitAuthor"] = json!(p[3]);
        }
    }
    row
}

pub(super) fn list(_args: &Value) -> Result<Value> {
    let repos = super::repos();
    let rows: Vec<Value> = repos.par_iter().map(|r| summary(r)).collect();
    Ok(json!({ "repos": rows, "roots": util::repo_roots().iter().map(|r| util::tilde(r)).collect::<Vec<_>>() }))
}

/// The repository an id from the page names. It must be one of the repositories `repos.list` shows.
pub(super) fn known_repo(args: &Value) -> Result<PathBuf> {
    let id: String = util::arg(args, "id")?;
    let real = util::expand(&id).canonicalize().map_err(|_| anyhow!("{id} is not a folder on this Mac"))?;
    super::repos()
        .into_iter()
        .find(|r| r.canonicalize().map(|c| c == real).unwrap_or(false))
        .ok_or_else(|| anyhow!("{id} is not one of your repositories"))
}

pub(super) fn get(args: &Value) -> Result<Value> {
    let repo = known_repo(args)?;
    let want_pulls = util::arg_opt::<bool>(args, "pulls").unwrap_or(true);
    let r = repo.as_path();
    let text = |a: &[&str]| git_read(r, a).ok().filter(|o| o.ok).map(|o| o.stdout).unwrap_or_default();

    let (base, status, numstat, branches, stashes, worktrees, commits, days, pulls) = std::thread::scope(|s| {
        let base = s.spawn(|| summary(r));
        let status = s.spawn(|| read_status(r));
        let numstat = s.spawn(|| text(&["diff", "HEAD", "--ignore-submodules=dirty", "--no-ext-diff", "--no-textconv", "--numstat", "-z"]));
        let branches = s.spawn(|| text(&["for-each-ref", "refs/heads", "--sort=-committerdate", &format!("--format={BRANCH_FORMAT}")]));
        let stashes = s.spawn(|| text(&["stash", "list", "--format=%gd%x1f%cI%x1f%gs"]));
        let worktrees = s.spawn(|| text(&["worktree", "list", "--porcelain"]));
        let commits = s.spawn(|| text(&["log", "-50", "--format=%h%x1f%cI%x1f%an%x1f%s"]));
        let days = s.spawn(|| text(&["log", "--branches", "--remotes", "--since=90.days.ago", "--format=%cd", "--date=short-local"]));
        let pulls = s.spawn(|| if want_pulls { super::pulls::open_for(r) } else { Value::Null });
        (
            base.join().unwrap(),
            status.join().unwrap(),
            numstat.join().unwrap(),
            branches.join().unwrap(),
            stashes.join().unwrap(),
            worktrees.join().unwrap(),
            commits.join().unwrap(),
            days.join().unwrap(),
            pulls.join().unwrap(),
        )
    });

    let mut files = status?.files;
    let stats = parse_numstat(&numstat);
    for f in &mut files {
        if let Some((a, d)) = stats.get(&f.path) {
            f.additions = *a;
            f.deletions = *d;
        }
    }
    let dirs = git_dirs(r);
    let mut out = base;
    out["files"] = json!(files);
    out["branches"] = json!(parse_branches(&branches));
    out["stashList"] = json!(parse_stashes(&stashes));
    out["worktreeList"] = json!(parse_worktrees(&worktrees));
    out["commits"] = json!(parse_commits(&commits));
    out["commitDays"] = json!(days_series(&days, Local::now().date_naive(), 90));
    out["remotes"] = json!(remotes_of(r));
    out["configFile"] = json!(dirs.map(|d| util::tilde(&d.common.join("config"))));
    if want_pulls {
        out["pulls"] = pulls;
    }
    Ok(out)
}

/// The most files named in one whole-tree diff.
const DIFF_FILES: usize = 400;

pub(super) fn diff(args: &Value) -> Result<Value> {
    let repo = known_repo(args)?;
    let Some(path) = util::arg_opt::<String>(args, "path") else {
        // Name each changed file, so the files whose contents are withheld one by one are left out here too.
        let status = read_status(&repo)?;
        let tracked: Vec<&FileChange> = status.files.iter().filter(|f| !f.untracked).collect();
        let shown: Vec<&str> = tracked.iter().filter(|f| !is_sensitive(&f.path)).map(|f| f.path.as_str()).take(DIFF_FILES).collect();
        let withheld = tracked.iter().filter(|f| is_sensitive(&f.path)).count();
        let left_out = tracked.len() - withheld - shown.len();
        let mut note = Vec::new();
        if withheld > 0 {
            note.push(format!("{withheld} file(s) that look like they hold keys or passwords are left out."));
        }
        if left_out > 0 {
            note.push(format!("Only the first {DIFF_FILES} files are shown; {left_out} more changed."));
        }
        let mut patch = String::new();
        let mut failed = false;
        if !shown.is_empty() {
            let mut a = vec!["--literal-pathspecs", "diff", "HEAD", "--no-color", "--ignore-submodules=dirty", "--no-ext-diff", "--no-textconv", "--"];
            a.extend_from_slice(&shown);
            let out = git_read(&repo, &a)?;
            failed = !out.ok;
            patch = out.stdout;
        }
        if failed {
            note.push("There is no commit to compare against yet.".to_string());
        }
        let (patch, truncated) = cap(patch);
        return Ok(json!({
            "path": null,
            "patch": patch,
            "truncated": truncated,
            "files": shown.len(),
            "command": "git diff HEAD",
            "note": if note.is_empty() { Value::Null } else { json!(note.join(" ")) },
        }));
    };
    let rel = safe_rel(path.trim_end_matches('/'))?;
    let mut out = json!({ "path": rel, "command": format!("git diff HEAD -- {}", util::shell_quote(&rel)) });
    if is_sensitive(&rel) {
        out["withheld"] = json!(true);
        out["note"] = json!("This looks like a file that holds keys or passwords, so MacBolt does not show its contents.");
        return Ok(out);
    }
    let full = repo.join(&rel);
    // A link that points outside the repository is not followed.
    if let (Ok(real), Ok(root)) = (full.canonicalize(), repo.canonicalize()) {
        if !real.starts_with(&root) {
            return Err(anyhow!("{rel} points outside this repository"));
        }
        // A link inside the repository can lead to a file whose contents are withheld.
        let target = real.strip_prefix(&root).unwrap_or(&real);
        if in_git_folder(target) || is_sensitive(&target.to_string_lossy()) {
            out["withheld"] = json!(true);
            out["note"] = json!("This leads to a file that holds keys or passwords, so MacBolt does not show its contents.");
            return Ok(out);
        }
    }
    if full.is_dir() {
        let mut names: Vec<String> = walkdir::WalkDir::new(&full)
            .max_depth(4)
            .into_iter()
            .filter_map(|e| e.ok())
            .filter(|e| e.file_type().is_file())
            .take(500)
            .filter_map(|e| e.path().strip_prefix(&repo).ok().map(|p| p.to_string_lossy().to_string()))
            .collect();
        names.sort();
        out["isFolder"] = json!(true);
        out["after"] = json!(names.join("\n"));
        out["note"] = json!("A new folder. These are the files in it.");
        return Ok(out);
    }
    let patch = git_read(&repo, &["--literal-pathspecs", "diff", "HEAD", "--no-color", "--ignore-submodules=dirty", "--no-ext-diff", "--no-textconv", "--", &rel])?;
    let before = git_read(&repo, &["show", &format!("HEAD:{rel}")])?;
    let after_bytes = if full.is_file() { std::fs::read(&full).unwrap_or_default() } else { Vec::new() };
    let binary = after_bytes.iter().take(8000).any(|b| *b == 0) || before.stdout.chars().take(8000).any(|c| c == '\0');
    if binary {
        out["binary"] = json!(true);
        out["note"] = json!("This is not a text file, so there is nothing to compare line by line.");
        return Ok(out);
    }
    let (patch_text, t1) = cap(if patch.ok { patch.stdout } else { String::new() });
    let (before_text, t2) = cap(if before.ok { before.stdout } else { String::new() });
    let (after_text, t3) = cap(String::from_utf8_lossy(&after_bytes).to_string());
    out["patch"] = json!(patch_text);
    out["before"] = json!(before_text);
    out["after"] = json!(after_text);
    out["isNew"] = json!(!before.ok);
    out["isDeleted"] = json!(!full.exists());
    out["truncated"] = json!(t1 || t2 || t3);
    Ok(out)
}

// ---------------------------------------------------------------------------------------------
// Changes
// ---------------------------------------------------------------------------------------------

fn git_step(args: &[&str]) -> Step {
    Step::new("git", args)
}

struct Ctx {
    repo: PathBuf,
    status: Status,
    remote: Option<Remote>,
    default_branch: Option<String>,
}

fn ctx(args: &Value) -> Result<Ctx> {
    let repo = known_repo(args)?;
    let status = read_status(&repo)?;
    let remotes = remotes_of(&repo);
    let remote = main_remote(&remotes).cloned();
    let default_branch = match (&remote, git_dirs(&repo)) {
        (Some(r), Some(d)) => default_branch(&d, &r.name),
        _ => None,
    };
    // Both come from files in .git and end up as arguments: git would read a leading dash as an option.
    for name in remote.iter().map(|r| r.name.as_str()).chain(status.branch.as_deref()).chain(status.upstream.as_deref()) {
        if name.starts_with('-') || name.chars().any(|c| c.is_control() || c.is_whitespace()) {
            return Err(anyhow!("{} has a branch or remote with an unsafe name: {name:?}. Rename it with git first.", name_of(&repo)));
        }
    }
    Ok(Ctx { repo, status, remote, default_branch })
}

impl Ctx {
    fn name(&self) -> String {
        name_of(&self.repo)
    }
    fn branch(&self) -> Result<&str> {
        self.status.branch.as_deref().ok_or_else(|| anyhow!("{} is not on a branch (detached HEAD). Check out a branch first.", self.name()))
    }
    fn remote(&self) -> Result<&Remote> {
        self.remote.as_ref().ok_or_else(|| anyhow!("{} has no remote to talk to. Add one with: git remote add origin <address>", self.name()))
    }
}

pub(super) fn fetch(args: &Value) -> Result<Value> {
    let c = ctx(args)?;
    let remote = c.remote()?;
    let steps = [git_step(&["fetch", &remote.name])];
    change(
        args,
        &format!("Downloads what is new on {} for {}. Your files and branches stay as they are.", remote.name, c.name()),
        &steps,
        Some(&c.repo),
        false,
        NET_TIMEOUT,
        &format!("Fetched {}", c.name()),
        "Fetch did not work",
    )
}

pub(super) fn pull(args: &Value) -> Result<Value> {
    let c = ctx(args)?;
    let branch = c.branch()?;
    let Some(upstream) = &c.status.upstream else {
        return Err(anyhow!("{branch} has no upstream branch to pull from. Push it first."));
    };
    let steps = [git_step(&["pull", "--ff-only"])];
    change(
        args,
        &format!("Brings {branch} up to date with {upstream}. Stops without changing anything if the two have diverged."),
        &steps,
        Some(&c.repo),
        false,
        NET_TIMEOUT,
        &format!("Pulled {branch}"),
        "Pull did not work",
    )
}

/// The branch's own upstream. A branch started from origin/main often still follows it, and pushing
/// there would put the work on main, so such an upstream does not count.
fn own_upstream(c: &Ctx) -> Option<&str> {
    let branch = c.status.branch.as_deref()?;
    c.status.upstream.as_deref().filter(|up| up.split_once('/').map(|(_, name)| name == branch).unwrap_or(false))
}

fn push_step(c: &Ctx) -> Result<Step> {
    let branch = c.branch()?;
    let remote = c.remote()?;
    // The destination is always named: a plain `git push` goes wherever the repository's config says.
    Ok(match own_upstream(c).and_then(|up| up.split_once('/')) {
        Some((to, _)) => git_step(&["push", to, branch]),
        None => git_step(&["push", "-u", &remote.name, branch]),
    })
}

pub(super) fn push(args: &Value) -> Result<Value> {
    let c = ctx(args)?;
    let branch = c.branch()?;
    let remote = c.remote()?;
    let steps = [push_step(&c)?];
    let effect = match own_upstream(&c) {
        Some(up) if c.status.ahead == 0 => format!("Publishes {branch} to {up}. As of the last fetch there is nothing new to send."),
        Some(up) => format!("Publishes {} commit(s) from {branch} to {up}.", c.status.ahead),
        None => format!("Publishes {branch} to {} for the first time and tracks it there.", remote.name),
    };
    change(args, &effect, &steps, Some(&c.repo), true, NET_TIMEOUT, &format!("Pushed {branch}"), "Push did not work")
}

/// Every new file git does not ignore, one by one.
fn untracked_files(repo: &Path) -> Result<Vec<String>> {
    let out = git_read(repo, &["ls-files", "--others", "--exclude-standard", "-z"])?;
    if !out.ok {
        return Err(anyhow!("git could not list the new files in {}: {}", util::tilde(repo), out.stderr.trim()));
    }
    Ok(out.stdout.split('\0').filter(|p| !p.is_empty()).map(|p| p.trim_end_matches('/').to_string()).collect())
}

pub(super) fn commit(args: &Value) -> Result<Value> {
    let c = ctx(args)?;
    let message: String = util::arg(args, "message")?;
    let message = message.trim().to_string();
    if message.is_empty() {
        return Err(anyhow!("Write a commit message first."));
    }
    let paths: Vec<String> = util::arg_opt::<Vec<String>>(args, "paths").unwrap_or_default();
    if c.status.files.is_empty() {
        return Err(anyhow!("There is nothing to commit in {}.", c.name()));
    }
    if c.status.conflicts() > 0 {
        return Err(anyhow!("{} has {} file(s) in conflict. Resolve them before committing.", c.name(), c.status.conflicts()));
    }
    let mut steps = Vec::new();
    let effect;
    // git names a new folder as one entry, so look at each new file in it.
    let new_files = untracked_files(&c.repo)?;
    let keys: Vec<&str> = new_files.iter().map(String::as_str).filter(|f| is_sensitive(f)).collect();
    if paths.is_empty() {
        // New files that look like they hold keys are never swept into a commit of everything.
        let mut a = vec!["add".to_string(), "-A".to_string()];
        if !keys.is_empty() {
            a.push("--".into());
            a.push(".".into());
            a.extend(keys.iter().map(|k| format!(":(exclude,literal){k}")));
        }
        steps.push(Step { program: "git", args: a });
        effect = format!(
            "Stages {} changed file(s) in {} and commits them on {}{}.",
            c.status.files.iter().filter(|f| !f.untracked).count() + new_files.len() - keys.len(),
            c.name(),
            c.status.branch.as_deref().unwrap_or("a detached HEAD"),
            if keys.is_empty() { String::new() } else { format!(". Leaves out {} new file(s) that look like they hold keys or passwords: {}", keys.len(), keys.join(", ")) },
        );
    } else {
        let mut a = vec!["--literal-pathspecs".to_string(), "add".to_string(), "--".to_string()];
        for p in &paths {
            let rel = safe_rel(p.trim_end_matches('/'))?;
            if !c.status.files.iter().any(|f| f.path.trim_end_matches('/') == rel) {
                return Err(anyhow!("{rel} is not one of the changed files."));
            }
            if let Some(key) = keys.iter().find(|k| Path::new(k).starts_with(&rel)) {
                return Err(anyhow!("{key} looks like it holds keys or passwords, so MacBolt will not commit it. Use git yourself if you mean to."));
            }
            a.push(rel);
        }
        steps.push(Step { program: "git", args: a });
        let already = c.status.files.iter().filter(|f| f.staged && !paths.iter().any(|p| p.trim_end_matches('/') == f.path.trim_end_matches('/'))).count();
        effect = format!(
            "Stages {} file(s) in {} and commits them on {}{}.",
            paths.len(),
            c.name(),
            c.status.branch.as_deref().unwrap_or("a detached HEAD"),
            if already > 0 { format!(", together with {already} file(s) that are already staged") } else { String::new() },
        );
    }
    steps.push(git_step(&["commit", "-m", &message]));
    change(args, &effect, &steps, Some(&c.repo), false, 60, "Committed", "Commit did not work")
}

pub(super) fn open_pr(args: &Value) -> Result<Value> {
    let c = ctx(args)?;
    let branch = c.branch()?;
    let remote = c.remote()?;
    let Some(slug) = &remote.github else {
        return Err(anyhow!("{} is not on GitHub, so MacBolt cannot open a pull request for it.", c.name()));
    };
    if !util::has_tool("gh") {
        return Err(anyhow!("GitHub's command line tool is not installed. Install it with: brew install gh"));
    }
    if c.default_branch.as_deref() == Some(branch) {
        return Err(anyhow!("You are on {branch}, the default branch. Create a branch for the change, then open the pull request."));
    }
    let title = util::arg_opt::<String>(args, "title").map(|t| t.trim().to_string()).filter(|t| !t.is_empty());
    let body = util::arg_opt::<String>(args, "body").filter(|b| !b.trim().is_empty());
    let mut gh = vec!["pr".to_string(), "create".to_string(), "--fill".to_string()];
    if let Some(t) = &title {
        gh.push("--title".into());
        gh.push(t.clone());
    }
    if let Some(b) = &body {
        gh.push("--body".into());
        gh.push(b.clone());
    }
    let steps = [git_step(&["push", "-u", &remote.name, branch]), Step { program: "gh", args: gh }];
    change(
        args,
        &format!("Publishes {branch} to {slug} and opens a pull request for it{}.", if title.is_none() { ", titled from its commits" } else { "" }),
        &steps,
        Some(&c.repo),
        true,
        NET_TIMEOUT,
        "Pull request opened",
        "Opening the pull request did not work",
    )
}

pub(super) fn sync_main(args: &Value) -> Result<Value> {
    let c = ctx(args)?;
    let branch = c.branch()?;
    let remote = c.remote()?;
    let Some(default) = &c.default_branch else {
        return Err(anyhow!("MacBolt could not tell which branch is the default for {}. Run: git remote set-head {} --auto", c.name(), remote.name));
    };
    if c.status.conflicts() > 0 {
        return Err(anyhow!("{} has files in conflict. Resolve them before syncing.", c.name()));
    }
    let target = format!("{}/{default}", remote.name);
    let steps = [git_step(&["fetch", &remote.name]), git_step(&["merge", "--no-edit", &target])];
    change(
        args,
        &format!("Downloads what is new, then merges {target} into {branch}. This can add a merge commit, and stops with conflicts to resolve if both changed the same lines."),
        &steps,
        Some(&c.repo),
        true,
        NET_TIMEOUT,
        &format!("{branch} now includes {target}"),
        "Sync did not finish",
    )
}

pub(super) fn stash(args: &Value) -> Result<Value> {
    let c = ctx(args)?;
    if c.status.files.is_empty() {
        return Err(anyhow!("There is nothing to stash in {}.", c.name()));
    }
    let steps = [git_step(&["stash", "push", "--include-untracked"])];
    change(
        args,
        &format!("Sets aside all {} changed file(s) in {} as a stash. Bring them back with: git stash pop", c.status.files.len(), c.name()),
        &steps,
        Some(&c.repo),
        false,
        60,
        "Changes stashed",
        "Stash did not work",
    )
}

pub(super) fn discard(args: &Value) -> Result<Value> {
    let c = ctx(args)?;
    let path: String = util::arg(args, "path")?;
    let rel = safe_rel(path.trim_end_matches('/'))?;
    let Some(file) = c.status.files.iter().find(|f| f.path.trim_end_matches('/') == rel) else {
        return Err(anyhow!("{rel} is not one of the changed files."));
    };
    if file.untracked && c.repo.join(&rel).is_dir() {
        return Err(anyhow!("{rel} is a whole new folder. MacBolt does not delete folders; remove it yourself if you mean to."));
    }
    let (step, effect) = if file.untracked {
        (git_step(&["--literal-pathspecs", "clean", "-f", "--", &rel]), format!("Deletes the new file {rel}. It was never committed, so it cannot be brought back."))
    } else if file.kind == "Added" {
        (git_step(&["--literal-pathspecs", "rm", "-f", "--", &rel]), format!("Deletes the newly added file {rel}. It was never committed, so it cannot be brought back."))
    } else {
        (
            git_step(&["--literal-pathspecs", "restore", "--source=HEAD", "--staged", "--worktree", "--", &rel]),
            format!("Throws away your changes to {rel} and puts back the last committed version. This cannot be undone."),
        )
    };
    change(args, &effect, &[step], Some(&c.repo), true, 30, &format!("Discarded {rel}"), "Discard did not work")
}

pub(super) fn open_remote(args: &Value) -> Result<Value> {
    let repo = known_repo(args)?;
    let remotes = remotes_of(&repo);
    let Some(slug) = main_remote(&remotes).and_then(|r| r.github.clone()) else {
        return Err(anyhow!("{} is not on GitHub.", name_of(&repo)));
    };
    let url = format!("https://github.com/{slug}");
    let steps = [Step::new("open", &[&url])];
    let preview = super::preview_of(&format!("Opens {slug} on GitHub in your browser."), &steps, None, false);
    if let Some(v) = util::guard(args, &preview) {
        return Ok(v);
    }
    let out = util::open_with(&url, None)?;
    Ok(util::done(&format!("Opened {slug}"), Some(&out)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domains::changes::testenv;

    #[test]
    fn status_reads_branch_counts_and_every_kind_of_file() {
        let text = [
            "# branch.oid 80dc77b42bd648011b4dc90ca120439a283459c7",
            "# branch.head feat/notes",
            "# branch.upstream origin/feat/notes",
            "# branch.ab +2 -3",
            "1 .M N... 100644 100644 100644 aaa bbb src/a file.rs",
            "1 A. N... 000000 100644 100644 aaa bbb src/new.rs",
            "1 MM N... 100644 100644 100644 aaa bbb both.rs",
            "2 R. N... 100644 100644 100644 aaa bbb R100 new name.rs",
            "old name.rs",
            "u UU N... 100644 100644 100644 100644 a b c clash.rs",
            "? notes/",
            "",
        ]
        .join("\0");
        let st = parse_status(&text);
        assert_eq!(st.branch.as_deref(), Some("feat/notes"));
        assert_eq!(st.upstream.as_deref(), Some("origin/feat/notes"));
        assert_eq!((st.ahead, st.behind), (2, 3));
        assert_eq!(st.files.len(), 6);
        assert_eq!(st.files[0].path, "src/a file.rs");
        assert_eq!(st.files[0].state, "Changed");
        assert_eq!(st.files[1].kind, "Added");
        assert_eq!(st.files[2].state, "Staged and changed");
        assert_eq!(st.files[3].path, "new name.rs");
        assert_eq!(st.files[3].orig_path.as_deref(), Some("old name.rs"));
        assert_eq!(st.files[3].kind, "Renamed");
        assert!(st.files[4].conflict);
        assert!(st.files[5].untracked);
        assert_eq!((st.staged(), st.unstaged(), st.untracked(), st.conflicts()), (3, 3, 1, 1));
    }

    #[test]
    fn status_handles_a_detached_head_and_a_new_repository() {
        let st = parse_status("# branch.oid (initial)\0# branch.head (detached)\0");
        assert_eq!(st.oid, None);
        assert_eq!(st.branch, None);
        assert_eq!(st.upstream, None);
    }

    #[test]
    fn numstat_reads_plain_renamed_and_binary_files() {
        let text = "3\t1\tsrc/a.rs\0-\t-\tlogo.png\x005\t0\t\0old.rs\0new.rs\0";
        let m = parse_numstat(text);
        assert_eq!(m["src/a.rs"], (Some(3), Some(1)));
        assert_eq!(m["logo.png"], (None, None));
        assert_eq!(m["new.rs"], (Some(5), Some(0)));
    }

    #[test]
    fn remotes_come_from_the_config_text_without_any_token() {
        let config = "[core]\n\tbare = false\n[remote \"origin\"]\n\turl = https://someone:ghp_abc123@github.com/klappe-pm/jobbing.git\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n[remote \"backup\"]\n\turl = git@example.com:me/jobbing.git\n[branch \"main\"]\n\tremote = origin\n";
        let r = parse_remotes(config);
        assert_eq!(r.len(), 2);
        assert_eq!(r[0].url, "https://github.com/klappe-pm/jobbing.git");
        assert!(!r[0].url.contains("ghp_"));
        assert_eq!(r[0].github.as_deref(), Some("klappe-pm/jobbing"));
        assert_eq!(r[1].github, None);
        assert_eq!(main_remote(&r).unwrap().name, "origin");
    }

    #[test]
    fn github_names_are_read_from_every_address_form() {
        assert_eq!(github_slug("git@github.com:klappe-pm/macbolt.git").as_deref(), Some("klappe-pm/macbolt"));
        assert_eq!(github_slug("https://github.com/klappe-pm/macbolt").as_deref(), Some("klappe-pm/macbolt"));
        assert_eq!(github_slug("ssh://git@github.com/klappe-pm/design.system.git/").as_deref(), Some("klappe-pm/design.system"));
        assert_eq!(github_slug("https://gitlab.com/a/b.git"), None);
        assert_eq!(github_slug("https://evil.test/github.com/a/b"), None);
        assert_eq!(github_slug("https://evilgithub.com/a/b"), None);
        assert_eq!(github_slug("git@evil.test:github.com/a/b"), None);
        assert_eq!(clean_url("ssh://git:pw@host/x.git"), "ssh://git@host/x.git");
        assert_eq!(clean_url("git@github.com:a/b.git"), "git@github.com:a/b.git");
    }

    #[test]
    fn branches_read_upstream_and_distance() {
        let text = "main\u{1f}origin/main\u{1f}[ahead 1, behind 4]\u{1f}2026-12-20T10:00:00+01:00\u{1f}fix: a thing\u{1f}*\u{1f}abc1234\u{1f}Kevin\nold\u{1f}origin/old\u{1f}[gone]\u{1f}2026-11-01T10:00:00+01:00\u{1f}wip\u{1f} \u{1f}def5678\u{1f}Kevin\nlocal\u{1f}\u{1f}\u{1f}2026-11-01T10:00:00+01:00\u{1f}wip\u{1f} \u{1f}def5678\u{1f}Kevin\n";
        let b = parse_branches(text);
        assert_eq!(b.len(), 3);
        assert_eq!(b[0]["current"], true);
        assert_eq!(b[0]["ahead"], 1);
        assert_eq!(b[0]["behind"], 4);
        assert_eq!(b[1]["upstreamGone"], true);
        assert!(b[2]["upstream"].is_null());
        assert_eq!(parse_track("[behind 7]"), (0, 7, false));
    }

    #[test]
    fn commits_stashes_and_worktrees_are_read() {
        let c = parse_commits("abc1234\u{1f}2026-12-20T10:00:00+01:00\u{1f}Kevin\u{1f}feat: one\u{1f}two\n");
        assert_eq!(c[0]["subject"], "feat: one\u{1f}two");
        let s = parse_stashes("stash@{0}\u{1f}2026-12-20T10:00:00+01:00\u{1f}WIP on main: abc fix\n");
        assert_eq!(s[0]["ref"], "stash@{0}");
        let w = parse_worktrees("worktree /p/app\nHEAD 0123456789abcdef\nbranch refs/heads/main\n\nworktree /p/app-wt\nHEAD fedcba9876543210\ndetached\nlocked\n");
        assert_eq!(w.len(), 2);
        assert_eq!(w[0]["branch"], "main");
        assert_eq!(w[0]["main"], true);
        assert_eq!(w[1]["detached"], true);
        assert_eq!(w[1]["locked"], true);
        assert_eq!(w[1]["main"], false);
    }

    #[test]
    fn days_are_filled_in_with_zeroes() {
        let today = NaiveDate::from_ymd_opt(2026, 12, 24).unwrap();
        let d = days_series("2026-12-24\n2026-12-24\n2026-12-22\n2020-01-01\n", today, 4);
        assert_eq!(d.len(), 4);
        assert_eq!(d[0]["day"], "2026-12-21");
        assert_eq!(d[0]["commits"], 0);
        assert_eq!(d[1]["commits"], 1);
        assert_eq!(d[3]["day"], "2026-12-24");
        assert_eq!(d[3]["commits"], 2);
    }

    #[test]
    fn key_files_are_withheld_and_paths_stay_inside() {
        assert!(is_sensitive(".env"));
        assert!(is_sensitive("apps/web/.env.local"));
        assert!(is_sensitive("certs/server.pem"));
        assert!(is_sensitive("config/credentials.json"));
        assert!(!is_sensitive(".env.example"));
        assert!(!is_sensitive("src/secrets.rs"));
        assert!(!is_sensitive("src/main.rs"));
        assert!(safe_rel("src/main.rs").is_ok());
        assert!(safe_rel("../other/file").is_err());
        assert!(safe_rel("/etc/passwd").is_err());
        assert!(safe_rel("a/../../b").is_err());
        assert!(safe_rel("").is_err());
        assert!(safe_rel(".git/config").is_err() && safe_rel("sub/.GIT/config").is_err());
        assert!(is_sensitive(".envrc") && is_sensitive("infra/prod.tfvars"));
    }

    /// A scratch repository that is the only one these commands know while the test runs.
    /// Nothing here reads or sets the shared environment, or touches the operator's own repositories.
    struct Scratch {
        dir: tempfile::TempDir,
        _only: testenv::Only,
    }
    impl Scratch {
        fn path(&self) -> &Path {
            self.dir.path()
        }
    }

    fn scratch() -> (Scratch, PathBuf) {
        let dir = tempfile::tempdir().unwrap();
        let repo = dir.path().join("code").join("demo");
        std::fs::create_dir_all(&repo).unwrap();
        assert!(util::run("git", &["init", "-q", "-b", "main"], Some(&repo), 20).unwrap().ok);
        std::fs::write(repo.join("notes.txt"), "hello\n").unwrap();
        std::fs::write(repo.join(".env"), "KEY=value\n").unwrap();
        let only = testenv::only(vec![repo.clone()]);
        (Scratch { dir, _only: only }, repo)
    }

    #[test]
    fn commit_only_previews_until_confirmed() {
        let (_tmp, repo) = scratch();
        let id = repo.to_string_lossy().to_string();

        let rows = list(&json!({})).unwrap();
        assert_eq!(rows["repos"].as_array().unwrap().len(), 1);
        assert_eq!(rows["repos"][0]["branch"], "main");
        assert_eq!(rows["repos"][0]["untracked"], 2);
        assert_eq!(rows["repos"][0]["branchCount"], 0);

        let v = commit(&json!({ "id": id, "message": "first", "paths": ["notes.txt"] })).unwrap();
        assert_eq!(v["preview"]["command"], "git --literal-pathspecs add -- notes.txt && git commit -m first");
        assert_eq!(v["preview"]["destructive"], false);
        assert!(v.get("done").is_none());

        // Committing everything leaves the new key file out, and says so.
        let v = commit(&json!({ "id": id, "message": "first", "confirm": false })).unwrap();
        assert!(v.get("done").is_none());
        assert_eq!(v["preview"]["command"], "git add -A -- . ':(exclude,literal).env' && git commit -m first");
        assert!(v["preview"]["effect"].as_str().unwrap().contains("Leaves out 1 new file(s)"));
        assert!(commit(&json!({ "id": id, "message": "x", "paths": [".env"] })).unwrap_err().to_string().contains("keys or passwords"));
        // Nothing was staged or committed.
        let st = read_status(&repo).unwrap();
        assert_eq!(st.oid, None);
        assert_eq!(st.untracked(), 2);
        assert_eq!(st.staged(), 0);

        assert!(commit(&json!({ "id": id, "message": "  " })).is_err());
        assert!(commit(&json!({ "id": id, "message": "x", "paths": ["../outside"] })).is_err());
        assert!(commit(&json!({ "id": id, "message": "x", "paths": ["not-changed.txt"] })).is_err());
    }

    #[test]
    fn keys_in_a_new_folder_are_never_committed() {
        let (_tmp, repo) = scratch();
        let id = repo.to_string_lossy().to_string();
        std::fs::create_dir_all(repo.join("api")).unwrap();
        std::fs::write(repo.join("api/.env"), "KEY=v\n").unwrap();
        std::fs::write(repo.join("api/main.ts"), "x\n").unwrap();
        let v = commit(&json!({ "id": id, "message": "m" })).unwrap();
        assert_eq!(v["preview"]["command"], "git add -A -- . ':(exclude,literal).env' ':(exclude,literal)api/.env' && git commit -m m");
        assert!(v["preview"]["effect"].as_str().unwrap().starts_with("Stages 2 changed file(s)"));
        // The command does what it says.
        assert!(util::run("git", &["add", "-A", "--", ".", ":(exclude,literal).env", ":(exclude,literal)api/.env"], Some(&repo), 10).unwrap().ok);
        let staged = util::run("git", &["diff", "--cached", "--name-only"], Some(&repo), 10).unwrap().stdout;
        assert_eq!(staged, "api/main.ts\nnotes.txt\n");
        assert!(util::run("git", &["rm", "-r", "-q", "--cached", "."], Some(&repo), 10).unwrap().ok);
        assert!(commit(&json!({ "id": id, "message": "m", "paths": ["api/"] })).unwrap_err().to_string().contains("api/.env"));
    }

    #[test]
    fn a_link_to_a_key_file_or_gits_folder_is_withheld() {
        let (_tmp, repo) = scratch();
        let id = repo.to_string_lossy().to_string();
        std::os::unix::fs::symlink(".env", repo.join("a.txt")).unwrap();
        std::os::unix::fs::symlink(".git/config", repo.join("b.txt")).unwrap();
        for path in ["a.txt", "b.txt"] {
            let d = diff(&json!({ "id": id, "path": path })).unwrap();
            assert_eq!(d["withheld"], true, "{path}");
            assert!(d.get("after").is_none());
        }
        assert!(diff(&json!({ "id": id, "path": ".git/config" })).is_err());
    }

    #[test]
    fn a_remote_named_like_an_option_is_refused() {
        let (_tmp, repo) = scratch();
        let id = repo.to_string_lossy().to_string();
        let config = repo.join(".git/config");
        let text = std::fs::read_to_string(&config).unwrap();
        std::fs::write(&config, format!("{text}[remote \"--upload-pack=touch x\"]\n\turl = https://github.com/a/b\n")).unwrap();
        assert!(fetch(&json!({ "id": id })).unwrap_err().to_string().contains("unsafe name"));
        assert!(push(&json!({ "id": id })).is_err());
    }

    #[test]
    fn changes_refuse_unknown_folders_and_say_what_is_destructive() {
        let (tmp, repo) = scratch();
        let id = repo.to_string_lossy().to_string();

        let outside = tmp.path().join("elsewhere");
        std::fs::create_dir_all(&outside).unwrap();
        assert!(fetch(&json!({ "id": outside.to_string_lossy() })).is_err());
        assert!(commit(&json!({ "id": "/definitely/not/here", "message": "x" })).is_err());

        // No remote: network actions explain that instead of running.
        assert!(push(&json!({ "id": id })).unwrap_err().to_string().contains("no remote"));
        assert!(fetch(&json!({ "id": id })).is_err());

        let v = discard(&json!({ "id": id, "path": "notes.txt" })).unwrap();
        assert_eq!(v["preview"]["destructive"], true);
        assert_eq!(v["preview"]["command"], "git --literal-pathspecs clean -f -- notes.txt");
        assert!(repo.join("notes.txt").exists());

        std::fs::create_dir_all(repo.join("newdir")).unwrap();
        std::fs::write(repo.join("newdir/a.txt"), "a\n").unwrap();
        assert!(discard(&json!({ "id": id, "path": "newdir/" })).unwrap_err().to_string().contains("whole new folder"));
        assert!(discard(&json!({ "id": id, "path": "missing.txt" })).is_err());

        let v = stash(&json!({ "id": id })).unwrap();
        assert_eq!(v["preview"]["destructive"], false);

        // The key file is listed but its contents are never returned.
        let d = diff(&json!({ "id": id, "path": ".env" })).unwrap();
        assert_eq!(d["withheld"], true);
        assert!(d.get("after").is_none());
        let d = diff(&json!({ "id": id, "path": "notes.txt" })).unwrap();
        assert_eq!(d["after"], "hello\n");
        assert_eq!(d["isNew"], true);
        assert!(diff(&json!({ "id": id, "path": "../x" })).is_err());
    }

    #[test]
    fn push_and_sync_preview_the_exact_steps() {
        let (_tmp, repo) = scratch();
        let id = repo.to_string_lossy().to_string();
        assert!(util::run("git", &["remote", "add", "origin", "https://github.com/example-owner/demo.git"], Some(&repo), 20).unwrap().ok);
        std::fs::create_dir_all(repo.join(".git/refs/remotes/origin")).unwrap();
        std::fs::write(repo.join(".git/refs/remotes/origin/HEAD"), "ref: refs/remotes/origin/main\n").unwrap();

        let v = push(&json!({ "id": id })).unwrap();
        assert_eq!(v["preview"]["command"], "git push -u origin main");
        assert_eq!(v["preview"]["destructive"], true);

        // A branch that still follows origin/main is published under its own name, never pushed to main.
        let git = |args: &[&str]| assert!(util::run("git", args, Some(&repo), 20).unwrap().ok, "{args:?}");
        git(&["-c", "user.name=Ada", "-c", "user.email=ada@example.com", "-c", "commit.gpgsign=false", "commit", "-q", "--allow-empty", "--no-verify", "-m", "start"]);
        git(&["update-ref", "refs/remotes/origin/main", "HEAD"]);
        git(&["checkout", "-q", "-b", "fix", "--track", "origin/main"]);
        assert_eq!(push(&json!({ "id": id })).unwrap()["preview"]["command"], "git push -u origin fix");
        git(&["checkout", "-q", "main"]);
        git(&["branch", "--set-upstream-to=origin/main"]);
        assert_eq!(push(&json!({ "id": id })).unwrap()["preview"]["command"], "git push origin main");
        git(&["branch", "--unset-upstream"]);

        let v = sync_main(&json!({ "id": id })).unwrap();
        assert_eq!(v["preview"]["command"], "git fetch origin && git merge --no-edit origin/main");

        let v = fetch(&json!({ "id": id })).unwrap();
        assert_eq!(v["preview"]["command"], "git fetch origin");
        assert_eq!(v["preview"]["destructive"], false);

        // No upstream yet, so there is nothing to pull from.
        assert!(pull(&json!({ "id": id })).is_err());

        let v = open_remote(&json!({ "id": id })).unwrap();
        assert_eq!(v["preview"]["command"], "open https://github.com/example-owner/demo");

        let row = summary(&repo);
        assert_eq!(row["github"], "example-owner/demo");
        assert_eq!(row["defaultBranch"], "main");
    }
}
