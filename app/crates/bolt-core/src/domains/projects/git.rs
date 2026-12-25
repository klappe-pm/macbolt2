//! Reading a project's git state. Read only: status, log, remote. The parsers take text.

use crate::util;
use chrono::{DateTime, Duration, Local, NaiveDate};
use serde::Serialize;
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

/// Separates fields in `git log --format`.
pub const SEP: char = '\u{1f}';

#[derive(Debug, Clone, Default, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    /// The branch name, or None on a detached HEAD.
    pub branch: Option<String>,
    pub upstream: Option<String>,
    /// Commits here that the upstream does not have. None when there is no upstream.
    pub ahead: Option<u32>,
    pub behind: Option<u32>,
    /// Files changed, staged or untracked.
    pub dirty: u32,
    pub untracked: u32,
    pub conflicts: u32,
    /// False when the repository has no commit yet.
    pub has_commits: bool,
}

/// Parses `git status --porcelain=v2 --branch`.
pub fn parse_status(text: &str) -> Status {
    let mut s = Status { has_commits: true, ..Default::default() };
    for line in text.lines() {
        if let Some(rest) = line.strip_prefix("# branch.oid ") {
            s.has_commits = rest.trim() != "(initial)";
        } else if let Some(rest) = line.strip_prefix("# branch.head ") {
            let name = rest.trim();
            s.branch = if name == "(detached)" { None } else { Some(name.to_string()) };
        } else if let Some(rest) = line.strip_prefix("# branch.upstream ") {
            s.upstream = Some(rest.trim().to_string());
        } else if let Some(rest) = line.strip_prefix("# branch.ab ") {
            for part in rest.split_whitespace() {
                if let Some(n) = part.strip_prefix('+') {
                    s.ahead = n.parse().ok();
                } else if let Some(n) = part.strip_prefix('-') {
                    s.behind = n.parse().ok();
                }
            }
        } else if line.starts_with("1 ") || line.starts_with("2 ") {
            s.dirty += 1;
        } else if line.starts_with("u ") {
            s.dirty += 1;
            s.conflicts += 1;
        } else if line.starts_with("? ") {
            s.dirty += 1;
            s.untracked += 1;
        }
    }
    s
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Remote {
    /// The remote address with any sign-in details removed.
    pub url: String,
    pub host: String,
    pub owner: String,
    pub repo: String,
    /// `owner/repo`.
    pub slug: String,
    /// The page for it in a browser.
    pub web: String,
    pub is_github: bool,
}

/// Removes `user:password@` from an address so a token saved in a remote never leaves this Mac.
pub fn strip_credentials(url: &str) -> String {
    if let Some((scheme, rest)) = url.split_once("://") {
        let (authority, path) = match rest.find('/') {
            Some(i) => (&rest[..i], &rest[i..]),
            None => (rest, ""),
        };
        let host = authority.rsplit_once('@').map(|(_, h)| h).unwrap_or(authority);
        // Keep the conventional "git@" of ssh addresses: it is not a secret.
        let user = authority.rsplit_once('@').map(|(u, _)| u).filter(|u| *u == "git" && scheme == "ssh");
        return match user {
            Some(u) => format!("{scheme}://{u}@{host}{path}"),
            None => format!("{scheme}://{host}{path}"),
        };
    }
    url.to_string()
}

/// Reads `git@host:owner/repo.git`, `https://host/owner/repo` and `ssh://git@host/owner/repo.git`.
pub fn parse_remote(raw: &str) -> Option<Remote> {
    let raw = raw.trim();
    if raw.is_empty() {
        return None;
    }
    let url = strip_credentials(raw);
    let (host, path) = if let Some((_, rest)) = url.split_once("://") {
        let (authority, path) = rest.split_once('/')?;
        let host = authority.rsplit_once('@').map(|(_, h)| h).unwrap_or(authority);
        (host.split(':').next().unwrap_or(host).to_string(), path.to_string())
    } else if let Some((left, path)) = url.split_once(':') {
        // scp form: git@github.com:owner/repo.git
        if left.contains('/') {
            return None;
        }
        (left.rsplit_once('@').map(|(_, h)| h).unwrap_or(left).to_string(), path.to_string())
    } else {
        return None;
    };
    let path = path.trim_matches('/');
    let path = path.strip_suffix(".git").unwrap_or(path);
    let mut parts: Vec<&str> = path.split('/').filter(|p| !p.is_empty()).collect();
    if parts.len() < 2 {
        return None;
    }
    let repo = parts.pop()?.to_string();
    let owner = parts.join("/");
    let safe = |s: &str| !s.is_empty() && s.chars().all(|c| c.is_ascii_alphanumeric() || "-_./".contains(c)) && !s.contains("..");
    if !safe(&owner) || !safe(&repo) || !safe(&host) {
        return None;
    }
    Some(Remote {
        url,
        is_github: host.eq_ignore_ascii_case("github.com"),
        web: format!("https://{host}/{owner}/{repo}"),
        slug: format!("{owner}/{repo}"),
        host,
        owner,
        repo,
    })
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Commit {
    pub sha: String,
    /// ISO 8601.
    pub at: String,
    pub subject: String,
    pub author: String,
}

/// Parses lines of `%H<SEP>%cI<SEP>%s<SEP>%an`.
pub fn parse_log(text: &str) -> Vec<Commit> {
    text.lines()
        .filter_map(|line| {
            let mut p = line.split(SEP);
            let sha = p.next()?.trim();
            let at = p.next()?;
            if sha.len() < 7 {
                return None;
            }
            Some(Commit {
                sha: sha.chars().take(12).collect(),
                at: at.to_string(),
                subject: p.next().unwrap_or("").chars().take(200).collect(),
                author: p.next().unwrap_or("").chars().take(120).collect(),
            })
        })
        .collect()
}

/// The local day (`YYYY-MM-DD`) of an ISO 8601 time, bucketed the same way `commits_by_day` does it.
pub fn local_day(at: &str) -> Option<String> {
    DateTime::parse_from_rfc3339(at.trim()).ok().map(|when| when.with_timezone(&Local).date_naive().format("%Y-%m-%d").to_string())
}

/// The commits made on one local day, newest first. git was asked for the day in local time; its
/// edges (a commit at exactly midnight) are decided here, the way the chart buckets them, so a bar
/// and the rows behind it agree.
pub fn commits_on_day(commits: Vec<Commit>, day: &str) -> Vec<Commit> {
    commits.into_iter().filter(|c| local_day(&c.at).as_deref() == Some(day)).collect()
}

/// The commits by one author, matched on the whole name. `git log --author` matches a part of the
/// name, so "T" would also bring "Tim"; this narrows it to the person asked for.
pub fn commits_by_author(commits: Vec<Commit>, author: &str) -> Vec<Commit> {
    commits.into_iter().filter(|c| c.author == author).collect()
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct DayCount {
    /// Local day, `YYYY-MM-DD`.
    pub day: String,
    pub commits: u32,
    pub merges: u32,
}

/// Counts commits per local day for the `days` days ending on `today`, oldest first, every day present.
/// `text` is lines of `%cI %P` (commit time, then parent hashes).
pub fn commits_by_day(text: &str, today: NaiveDate, days: i64) -> Vec<DayCount> {
    let start = today - Duration::days(days - 1);
    let mut map: BTreeMap<NaiveDate, (u32, u32)> = (0..days).map(|i| (start + Duration::days(i), (0, 0))).collect();
    for line in text.lines() {
        let mut parts = line.split_whitespace();
        let Some(stamp) = parts.next() else { continue };
        let Ok(when) = DateTime::parse_from_rfc3339(stamp) else { continue };
        let day = when.with_timezone(&Local).date_naive();
        if let Some(entry) = map.get_mut(&day) {
            entry.0 += 1;
            if parts.count() > 1 {
                entry.1 += 1;
            }
        }
    }
    map.into_iter().map(|(d, (commits, merges))| DayCount { day: d.format("%Y-%m-%d").to_string(), commits, merges }).collect()
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Contributor {
    pub name: String,
    pub commits: u32,
    /// ISO 8601 time of their latest commit.
    pub last: String,
}

/// Counts commits per author from lines of `%an<SEP>%cI`, newest first. Most commits first.
pub fn contributors(text: &str) -> Vec<Contributor> {
    let mut map: BTreeMap<String, Contributor> = BTreeMap::new();
    for line in text.lines() {
        let Some((name, at)) = line.split_once(SEP) else { continue };
        let name = name.trim();
        if name.is_empty() {
            continue;
        }
        map.entry(name.to_string())
            .and_modify(|c| c.commits += 1)
            .or_insert_with(|| Contributor { name: name.chars().take(120).collect(), commits: 1, last: at.to_string() });
    }
    let mut list: Vec<Contributor> = map.into_values().collect();
    list.sort_by(|a, b| b.commits.cmp(&a.commits).then(a.name.cmp(&b.name)));
    list
}

/// Runs one read-only git command in a project and returns what it printed, or None when it failed.
pub fn git(dir: &Path, args: &[&str], timeout: u64) -> Option<String> {
    let mut full = vec!["--no-optional-locks"];
    full.extend_from_slice(args);
    let out = util::run("git", &full, Some(dir), timeout).ok()?;
    if out.ok {
        Some(out.stdout)
    } else {
        None
    }
}

pub fn status(dir: &Path) -> Option<Status> {
    git(dir, &["status", "--porcelain=v2", "--branch", "--ignore-submodules=dirty"], 10).map(|t| parse_status(&t))
}

pub fn last_commit(dir: &Path) -> Option<Commit> {
    let format = format!("--format=%H{SEP}%cI{SEP}%s{SEP}%an");
    git(dir, &["log", "-1", &format], 8).and_then(|t| parse_log(&t).into_iter().next())
}

/// True when the folder is a linked worktree (its `.git` is a file pointing at the main checkout).
pub fn is_worktree(dir: &Path) -> bool {
    dir.join(".git").is_file()
}

/// The main checkout a linked worktree belongs to.
pub fn main_checkout(dir: &Path) -> Option<PathBuf> {
    if !is_worktree(dir) {
        return None;
    }
    let common = common_dir(dir)?;
    let common = common.canonicalize().unwrap_or(common);
    // A submodule's shared folder is not called `.git`, and it is no worktree of anything.
    (common.file_name()? == ".git").then(|| common.parent().map(Path::to_path_buf)).flatten()
}

/// The folder that holds the repository's shared files (`config`, refs), also for a linked worktree.
pub fn common_dir(dir: &Path) -> Option<PathBuf> {
    let dot = dir.join(".git");
    if dot.is_dir() {
        return Some(dot);
    }
    let text = std::fs::read_to_string(&dot).ok()?;
    let target = text.lines().find_map(|l| l.strip_prefix("gitdir:"))?.trim();
    let git_dir = if Path::new(target).is_absolute() { PathBuf::from(target) } else { dir.join(target) };
    match std::fs::read_to_string(git_dir.join("commondir")) {
        Ok(common) => {
            let common = common.trim();
            // Usually "../..": resolved, so the path shown for its config file has no dots in it.
            let joined = if Path::new(common).is_absolute() { PathBuf::from(common) } else { git_dir.join(common) };
            Some(joined.canonicalize().unwrap_or(joined))
        }
        Err(_) => Some(git_dir),
    }
}

/// Reads remote addresses out of a git `config` file: `(name, url)` in file order.
pub fn remotes_in_config(text: &str) -> Vec<(String, String)> {
    let mut out = Vec::new();
    let mut current: Option<String> = None;
    for line in text.lines() {
        let line = line.trim();
        if line.starts_with('[') {
            current = line.strip_prefix("[remote \"").and_then(|r| r.strip_suffix("\"]")).map(String::from);
        } else if let (Some(name), Some((key, value))) = (&current, line.split_once('=')) {
            if key.trim() == "url" && !out.iter().any(|(n, _)| n == name) {
                out.push((name.clone(), value.trim().to_string()));
            }
        }
    }
    out
}

/// The `origin` remote, else the first remote there is. Read from the config file, so no program runs.
pub fn remote(dir: &Path) -> Option<Remote> {
    let config = common_dir(dir)?.join("config");
    if std::fs::metadata(&config).map(|m| m.len() > 512 * 1024).unwrap_or(true) {
        return None;
    }
    let remotes = remotes_in_config(&std::fs::read_to_string(config).ok()?);
    let pick = remotes.iter().find(|(n, _)| n == "origin").or_else(|| remotes.first())?;
    parse_remote(&pick.1)
}

/// True when the repository has any remote at all.
pub fn has_remote(dir: &Path) -> bool {
    common_dir(dir).and_then(|c| std::fs::read_to_string(c.join("config")).ok()).map(|t| !remotes_in_config(&t).is_empty()).unwrap_or(false)
}

/// Commits that are on no remote at all. Used when the branch has no upstream but the project has a remote.
pub fn unpushed_without_upstream(dir: &Path) -> Option<u32> {
    git(dir, &["rev-list", "--count", "HEAD", "--not", "--remotes"], 8).and_then(|t| t.trim().parse().ok())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_branch_ahead_behind_and_changes() {
        let text = "# branch.oid 051021b340afae696b8c09b5623761491c7ed099\n# branch.head feat/notes\n# branch.upstream origin/feat/notes\n# branch.ab +2 -1\n1 .M N... 100644 100644 100644 a b src/a.ts\n2 R. N... 100644 100644 100644 a b R100 new.ts\told.ts\nu UU N... 1 2 3 4 a b c conflict.ts\n? notes.md\n! ignored.log\n";
        let s = parse_status(text);
        assert_eq!(s.branch.as_deref(), Some("feat/notes"));
        assert_eq!(s.upstream.as_deref(), Some("origin/feat/notes"));
        assert_eq!((s.ahead, s.behind), (Some(2), Some(1)));
        assert_eq!((s.dirty, s.untracked, s.conflicts), (4, 1, 1));
        assert!(s.has_commits);
    }

    #[test]
    fn reads_a_detached_head_and_a_new_repository() {
        let s = parse_status("# branch.oid (initial)\n# branch.head (detached)\n");
        assert_eq!(s.branch, None);
        assert_eq!(s.ahead, None);
        assert!(!s.has_commits);
    }

    #[test]
    fn reads_remote_addresses() {
        for raw in ["git@github.com:klappe-pm/jobbing.git", "https://github.com/klappe-pm/jobbing.git\n", "ssh://git@github.com/klappe-pm/jobbing", "https://github.com/klappe-pm/jobbing/"] {
            let r = parse_remote(raw).unwrap();
            assert_eq!(r.slug, "klappe-pm/jobbing", "{raw}");
            assert_eq!(r.web, "https://github.com/klappe-pm/jobbing");
            assert!(r.is_github);
        }
        let gl = parse_remote("git@gitlab.com:group/sub/app.git").unwrap();
        assert_eq!((gl.owner.as_str(), gl.repo.as_str(), gl.is_github), ("group/sub", "app", false));
        assert!(parse_remote("/local/path/repo.git").is_none());
        assert!(parse_remote("").is_none());
    }

    #[test]
    fn a_token_in_a_remote_never_comes_out() {
        let r = parse_remote("https://robin:ghp_SECRETTOKEN@github.com/klappe-pm/jobbing.git").unwrap();
        assert_eq!(r.url, "https://github.com/klappe-pm/jobbing.git");
        assert!(!serde_json::to_string(&r).unwrap().contains("SECRET"));
        assert_eq!(strip_credentials("ssh://git@github.com/a/b.git"), "ssh://git@github.com/a/b.git");
    }

    #[test]
    fn reads_remotes_from_a_config_file_and_follows_a_worktree() {
        let text = "[core]\n\tbare = false\n[remote \"upstream\"]\n\turl = https://github.com/other/app.git\n[remote \"origin\"]\n\turl = git@github.com:klappe-pm/app.git\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n[branch \"main\"]\n\tremote = origin\n";
        assert_eq!(remotes_in_config(text), [("upstream".to_string(), "https://github.com/other/app.git".to_string()), ("origin".to_string(), "git@github.com:klappe-pm/app.git".to_string())]);

        let dir = tempfile::tempdir().unwrap();
        let main = dir.path().join("app");
        let tree = dir.path().join("app.worktrees/x");
        std::fs::create_dir_all(main.join(".git/worktrees/x")).unwrap();
        std::fs::create_dir_all(&tree).unwrap();
        std::fs::write(main.join(".git/config"), text).unwrap();
        std::fs::write(main.join(".git/worktrees/x/commondir"), "../..\n").unwrap();
        std::fs::write(tree.join(".git"), format!("gitdir: {}\n", main.join(".git/worktrees/x").display())).unwrap();
        assert!(!is_worktree(&main));
        assert!(is_worktree(&tree));
        assert_eq!(remote(&main).unwrap().slug, "klappe-pm/app");
        assert_eq!(remote(&tree).unwrap().slug, "klappe-pm/app");
        assert!(has_remote(&tree));
        assert!(remote(dir.path()).is_none());
    }

    #[test]
    fn reads_log_lines() {
        let text = format!("80dc77b2a5a24200000000000000000000000000{SEP}2026-12-08T10:00:00-08:00{SEP}chore(brand): add the logo{SEP}Kevin\nshort\n");
        let commits = parse_log(&text);
        assert_eq!(commits.len(), 1);
        assert_eq!(commits[0].sha, "80dc77b2a5a2");
        assert_eq!(commits[0].subject, "chore(brand): add the logo");
        assert_eq!(commits[0].author, "Kevin");
    }

    #[test]
    fn counts_commits_per_day_with_empty_days() {
        let today = NaiveDate::from_ymd_opt(2026, 12, 24).unwrap();
        let noon = |d: &str| format!("{d}T12:00:00{}", Local::now().format("%:z"));
        let text = format!("{} a\n{} a b\n{} a\n{} a\nnot a date\n", noon("2026-12-24"), noon("2026-12-24"), noon("2026-12-22"), noon("2026-11-01"));
        let days = commits_by_day(&text, today, 3);
        assert_eq!(days.len(), 3);
        assert_eq!(days[0], DayCount { day: "2026-12-22".into(), commits: 1, merges: 0 });
        assert_eq!(days[1].commits, 0);
        assert_eq!(days[2], DayCount { day: "2026-12-24".into(), commits: 2, merges: 1 });
    }

    #[test]
    fn counts_contributors() {
        let text = format!("Kevin{SEP}2026-12-08T10:00:00Z\nClaude{SEP}2026-12-07T10:00:00Z\nKevin{SEP}2026-12-01T10:00:00Z\n");
        let list = contributors(&text);
        assert_eq!(list[0], Contributor { name: "Kevin".into(), commits: 2, last: "2026-12-08T10:00:00Z".into() });
        assert_eq!(list[1].name, "Claude");
    }

    #[test]
    fn picks_the_commits_of_one_day_and_of_one_author() {
        let text = format!(
            "aaaaaaaaaaaaaaaa{s}2026-12-20T10:00:00-08:00{s}one{s}T\nbbbbbbbbbbbbbbbb{s}2026-12-20T23:30:00-08:00{s}two{s}Tim\ncccccccccccccccc{s}2026-12-21T00:10:00-08:00{s}three{s}T\n",
            s = SEP
        );
        let commits = parse_log(&text);
        let day = local_day("2026-12-20T10:00:00-08:00").unwrap();
        let on_day = commits_on_day(commits.clone(), &day);
        // The first commit is on that day wherever the Mac is; the others depend on the zone, so only the anchor is asserted.
        assert!(on_day.iter().any(|c| c.sha == "aaaaaaaaaaaa"), "{on_day:?}");
        assert!(on_day.iter().all(|c| local_day(&c.at).as_deref() == Some(day.as_str())));
        assert_eq!(commits_on_day(commits.clone(), "1999-01-01"), vec![]);
        let by_t = commits_by_author(commits.clone(), "T");
        assert_eq!(by_t.iter().map(|c| c.subject.as_str()).collect::<Vec<_>>(), vec!["one", "three"], "whole name only, not Tim");
        assert_eq!(commits_by_author(commits, "Nobody"), vec![]);
        assert_eq!(local_day("not a time"), None);
    }
}
