//! Commits of the last weeks across every project, read with `git log` (read only, never a shell).

use super::sources::{flag, st};
use crate::util;
use chrono::{Duration, Local};
use once_cell::sync::Lazy;
use rayon::prelude::*;
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Commit {
    pub sha: String,
    pub short: String,
    /// Author time, ISO 8601.
    pub at: String,
    pub author: String,
    pub subject: String,
    /// "You", the agent runtime named as co-author, or the author's name.
    pub by: String,
    pub merge: bool,
    pub files: i64,
    pub additions: i64,
    pub deletions: i64,
    pub project: String,
    pub project_name: String,
}

/// The operator's git identity, to tell "You" from other authors.
#[derive(Debug, Clone, Default)]
pub struct Me {
    pub name: String,
    pub email: String,
}

impl Me {
    pub fn real() -> Me {
        let read = |key: &str| {
            util::run("git", &["config", "--global", key], None, 5).ok().filter(|o| o.ok).map(|o| o.stdout.trim().to_string()).unwrap_or_default()
        };
        Me { name: read("user.name"), email: read("user.email") }
    }
}

const FORMAT: &str = "--format=%x1e%H%x1f%aI%x1f%an%x1f%ae%x1f%P%x1f%s%x1f%(trailers:key=Co-authored-by,valueonly,separator=%x3B)%x1f";

static STAT: Lazy<Regex> = Lazy::new(|| Regex::new(r"(\d+) files? changed(?:, (\d+) insertions?\(\+\))?(?:, (\d+) deletions?\(-\))?").unwrap());

/// Who did the work: an agent named as co-author wins, then the operator, then whoever wrote it.
pub fn by(author: &str, email: &str, trailers: &str, me: &Me) -> String {
    let t = trailers.to_lowercase();
    if t.contains("claude") || t.contains("anthropic") {
        return "Claude Code".to_string();
    }
    if t.contains("codex") || t.contains("openai") {
        return "Codex".to_string();
    }
    if t.contains("cursor") {
        return "Cursor".to_string();
    }
    if t.contains("copilot") {
        return "Copilot".to_string();
    }
    let mine = (!me.name.is_empty() && author.eq_ignore_ascii_case(&me.name)) || (!me.email.is_empty() && email.eq_ignore_ascii_case(&me.email));
    if mine { "You".to_string() } else { author.to_string() }
}

/// Parses the output of `git log <FORMAT> --shortstat`.
pub fn parse_log(text: &str, project: &str, project_name: &str, me: &Me) -> Vec<Commit> {
    let mut out = Vec::new();
    for record in text.split('\u{1e}').skip(1) {
        let f: Vec<&str> = record.splitn(8, '\u{1f}').collect();
        if f.len() < 7 || f[0].len() < 7 {
            continue;
        }
        let stat = f.get(7).and_then(|rest| STAT.captures(rest));
        let n = |i: usize| stat.as_ref().and_then(|c| c.get(i)).and_then(|m| m.as_str().parse::<i64>().ok()).unwrap_or(0);
        out.push(Commit {
            sha: f[0].to_string(),
            short: f[0][..7].to_string(),
            at: f[1].to_string(),
            author: f[2].to_string(),
            subject: f[5].to_string(),
            by: by(f[2], f[3], f[6], me),
            merge: f[4].split_whitespace().count() > 1,
            files: n(1),
            additions: n(2),
            deletions: n(3),
            project: project.to_string(),
            project_name: project_name.to_string(),
        });
    }
    out
}

/// The project a linked worktree belongs to, read from its `.git` file. `None` for a main checkout.
pub fn main_checkout(dir: &Path) -> Option<PathBuf> {
    let file = dir.join(".git");
    if !file.is_file() {
        return None;
    }
    let text = std::fs::read_to_string(file).ok()?;
    let gitdir = text.strip_prefix("gitdir:")?.trim();
    let (main, _) = gitdir.split_once("/.git/worktrees/")?;
    Some(PathBuf::from(main))
}

/// Linked worktree to main checkout, for the rows of `repos.list`.
pub fn mains(repos: &[Value]) -> HashMap<&str, &str> {
    let ids: HashSet<&str> = repos.iter().map(|r| st(r, "id")).collect();
    repos
        .iter()
        .filter(|r| flag(r, "linkedWorktree"))
        .filter_map(|r| {
            let main = main_checkout(Path::new(st(r, "id")))?;
            Some((st(r, "id"), *ids.get(main.to_string_lossy().as_ref())?))
        })
        .collect()
}

/// Says on every row what the page cannot know from the path: `worktreeOf` when the project is a linked
/// worktree, so it shows in the context of the project it belongs to, and `known: false` when the folder
/// is not a project MacBolt lists, so its name is not a link to a screen that does not exist.
pub fn mark(rows: &mut [Value], mains: &HashMap<&str, &str>, known: &dyn Fn(&str) -> bool) {
    for row in rows {
        let project = st(row, "project").to_string();
        if project.is_empty() {
            continue;
        }
        if let Some(main) = mains.get(project.as_str()) {
            row["worktreeOf"] = json!(main);
        }
        if !known(&project) {
            row["known"] = json!(false);
        }
    }
}

/// Keeps one row per commit, for two clones of the same repository.
pub fn dedupe(rows: Vec<Commit>) -> Vec<Commit> {
    let mut seen = HashSet::new();
    let mut out: Vec<Commit> = rows.into_iter().filter(|c| seen.insert(c.sha.clone())).collect();
    out.sort_by(|a, b| b.at.cmp(&a.at).then_with(|| a.sha.cmp(&b.sha)));
    // ISO strings with different offsets do not sort by text alone: order by the real instant.
    out.sort_by_key(|c| std::cmp::Reverse(super::sources::when(&c.at).map(|d| d.timestamp()).unwrap_or(0)));
    out
}

/// One repository's commits, or why `git log` could not read them.
fn log_of(repo: &Path, since: &str, me: &Me) -> Result<Vec<Commit>, String> {
    let dir = repo.to_string_lossy().to_string();
    let name = repo.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_else(|| dir.clone());
    let since_arg = format!("--since={since}");
    let args = ["-C", &dir, "log", "--exclude=refs/stash", "--exclude=refs/notes/*", "--exclude=refs/dolt/*", "--all", "--no-color", &since_arg, "--date=iso-strict", FORMAT, "--shortstat", "-n", "2000"];
    match util::run("git", &args, None, 10) {
        Ok(o) if o.ok => Ok(parse_log(&o.stdout, &dir, &name, me)),
        Ok(o) => Err(o.stderr.lines().map(str::trim).find(|l| !l.is_empty()).unwrap_or("git log failed").to_string()),
        Err(e) => Err(format!("{e:#}")),
    }
}

/// Puts every repository's answer together. When `git log` failed in every repository there is no answer:
/// zero commits would pass for a quiet month, so it is an error and the last good answer stays in use.
/// When only some failed, the answer names them (`failed`, `unread`) so the screens can say they count too few.
pub fn gather(per_repo: Vec<(String, Result<Vec<Commit>, String>)>, days: i64) -> Result<Value, String> {
    let read = per_repo.len();
    let mut commits = Vec::new();
    let mut unread: Vec<Value> = Vec::new();
    let mut first_problem = String::new();
    for (repo, answer) in per_repo {
        match answer {
            Ok(rows) => commits.extend(rows),
            Err(problem) => {
                if first_problem.is_empty() {
                    first_problem = problem.clone();
                }
                unread.push(json!({ "project": repo, "problem": problem }));
            }
        }
    }
    if read > 0 && unread.len() == read {
        let missing = first_problem.contains("xcrun") || first_problem.contains("developer path") || first_problem.to_lowercase().contains("no such file");
        return Err(if missing {
            format!("git could not run ({first_problem}). To fix it: xcode-select --install")
        } else {
            format!("git log failed in every project ({first_problem})")
        });
    }
    let mut all = dedupe(commits);
    all.truncate(8000);
    let failed = unread.len();
    unread.truncate(20);
    Ok(json!({ "commits": all, "days": days, "repos": read, "failed": failed, "unread": unread, "command": "git log --all --since=<date> --shortstat" }))
}

/// Every commit of the last `days` days on any branch of any project, newest first.
pub fn collect_value(days: i64) -> Result<Value, String> {
    let me = Me::real();
    let since = (Local::now() - Duration::days(days)).format("%Y-%m-%dT00:00:00").to_string();
    let mut repos = util::find_repos();
    // `--all` also reads what every linked worktree has checked out, so the main checkout answers for them.
    let all: HashSet<PathBuf> = repos.iter().cloned().collect();
    repos.retain(|r| main_checkout(r).map(|m| !all.contains(&m)).unwrap_or(true));
    let per_repo: Vec<(String, Result<Vec<Commit>, String>)> = repos.par_iter().map(|r| (r.to_string_lossy().to_string(), log_of(r, &since, &me))).collect();
    gather(per_repo, days)
}

/// Reads the commits back out of the remembered source.
pub fn from_value(v: &Value) -> Vec<Commit> {
    v.get("commits").cloned().and_then(|c| serde_json::from_value(c).ok()).unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn me() -> Me {
        Me { name: "Ada Lovelace".into(), email: "ada@example.com".into() }
    }

    const SAMPLE: &str = "\u{1e}aaaaaaa1111\u{1f}2026-03-02T09:15:00-08:00\u{1f}Ada Lovelace\u{1f}ada@example.com\u{1f}bbbbbbb2222\u{1f}Add the parser\u{1f}\u{1f}\n\n 3 files changed, 40 insertions(+), 2 deletions(-)\n\u{1e}bbbbbbb2222\u{1f}2026-03-01T18:00:00-08:00\u{1f}Ada Lovelace\u{1f}ada@example.com\u{1f}ccc ddd\u{1f}Merge branch 'x'\u{1f}Claude Fable <noreply@anthropic.com>\u{1f}\n\u{1e}ccccccc3333\u{1f}2026-03-01T10:00:00+01:00\u{1f}Grace Hopper\u{1f}grace@example.com\u{1f}\u{1f}Fix: a typo\u{1f}\u{1f}\n\n 1 file changed, 1 insertion(+)\n";

    #[test]
    fn parses_commits_with_their_size_and_who_did_them() {
        let c = parse_log(SAMPLE, "/p/calc", "calc", &me());
        assert_eq!(c.len(), 3);
        assert_eq!((c[0].short.as_str(), c[0].by.as_str(), c[0].files, c[0].additions, c[0].deletions, c[0].merge), ("aaaaaaa", "You", 3, 40, 2, false));
        assert_eq!((c[1].by.as_str(), c[1].merge, c[1].files), ("Claude Code", true, 0));
        assert_eq!((c[2].by.as_str(), c[2].subject.as_str(), c[2].files, c[2].additions, c[2].deletions), ("Grace Hopper", "Fix: a typo", 1, 1, 0));
        assert_eq!(c[0].project, "/p/calc");
    }

    #[test]
    fn ignores_text_that_is_not_a_log() {
        assert!(parse_log("fatal: not a git repository", "/p/x", "x", &me()).is_empty());
        assert!(parse_log("", "/p/x", "x", &me()).is_empty());
    }

    #[test]
    fn counts_a_shared_commit_once_and_orders_by_real_time() {
        let mut rows = parse_log(SAMPLE, "/p/calc", "calc", &me());
        rows.extend(parse_log(SAMPLE, "/p/calc.worktrees/a", "a", &me()));
        let d = dedupe(rows);
        assert_eq!(d.len(), 3);
        assert!(d.iter().all(|c| c.project == "/p/calc"));
        // 10:00+01:00 is earlier than 18:00-08:00 on the same date.
        assert_eq!(d.iter().map(|c| c.short.as_str()).collect::<Vec<_>>(), vec!["aaaaaaa", "bbbbbbb", "ccccccc"]);
    }

    #[test]
    fn a_linked_worktree_names_its_main_checkout() {
        let tmp = tempfile::tempdir().unwrap();
        std::fs::write(tmp.path().join(".git"), "gitdir: /p/calc/.git/worktrees/parser\n").unwrap();
        assert_eq!(main_checkout(tmp.path()), Some(PathBuf::from("/p/calc")));
        std::fs::write(tmp.path().join(".git"), "gitdir: ../.git/modules/sub\n").unwrap();
        assert_eq!(main_checkout(tmp.path()), None, "a submodule is not a worktree");
        assert_eq!(main_checkout(Path::new("/p/none")), None);
    }

    #[test]
    fn rows_of_a_worktree_say_which_project_they_belong_to() {
        let mains = HashMap::from([("/p/calc.worktrees/a", "/p/calc")]);
        let mut rows = vec![json!({ "project": "/p/calc.worktrees/a" }), json!({ "project": "/p/site" }), json!({ "id": "no project" })];
        mark(&mut rows, &mains, &|p| p != "/p/site");
        assert_eq!(rows[0]["worktreeOf"], "/p/calc");
        assert!(rows[1].get("worktreeOf").is_none() && rows[2].get("worktreeOf").is_none());
        assert_eq!(rows[1]["known"], false);
        assert!(rows[0].get("known").is_none() && rows[2].get("known").is_none());
    }

    #[test]
    fn names_the_agent_only_from_a_co_author_line() {
        assert_eq!(by("Ada Lovelace", "x@y", "", &me()), "You");
        assert_eq!(by("Someone", "ada@example.com", "", &me()), "You");
        assert_eq!(by("Ada Lovelace", "x@y", "Codex <codex@openai.com>", &me()), "Codex");
        assert_eq!(by("Bob", "bob@example.com", "", &Me::default()), "Bob");
    }

    #[test]
    fn a_git_log_that_failed_everywhere_is_no_answer() {
        let ok = || Ok(parse_log(SAMPLE, "/p/calc", "calc", &me()));
        // Every repository failed: not "no commits", an error, so it is not remembered as fresh.
        let all_failed = gather(vec![("/p/a".into(), Err("git did not finish within 10 seconds".into())), ("/p/b".into(), Err("fatal: bad object".into()))], 30);
        assert!(all_failed.unwrap_err().contains("every project"));
        let no_tools = gather(vec![("/p/a".into(), Err("xcrun: error: invalid active developer path".into()))], 30);
        assert!(no_tools.unwrap_err().contains("xcode-select --install"));
        // Some failed: the commits that were read, and which were not.
        let some = gather(vec![("/p/calc".into(), ok()), ("/p/b".into(), Err("git did not finish within 10 seconds".into()))], 30).unwrap();
        assert_eq!((from_value(&some).len(), some["repos"].as_u64(), some["failed"].as_u64()), (3, Some(2), Some(1)));
        assert_eq!(some["unread"][0]["project"], "/p/b");
        // None failed, or nothing to read: a plain answer.
        assert_eq!(gather(vec![("/p/calc".into(), ok())], 30).unwrap()["failed"], 0);
        assert_eq!(gather(vec![], 30).unwrap()["commits"], json!([]));
    }

    #[test]
    fn round_trips_through_the_remembered_form() {
        let c = parse_log(SAMPLE, "/p/calc", "calc", &me());
        let v = json!({ "commits": c });
        assert_eq!(from_value(&v), c);
        assert_eq!(v["commits"][0]["projectName"], "calc");
    }
}
