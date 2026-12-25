//! Pull requests the operator opened in the last weeks, with when each was opened, merged or closed.
//! `pulls.list` stops at 50 merged ones, which a busy day fills on its own, so the days and the
//! timeline ask GitHub for this lighter, complete list.

use crate::util;
use chrono::{Duration, Local, NaiveDate};
use serde_json::{json, Value};

const QUERY: &str = "query($q:String!,$after:String){search(query:$q,type:ISSUE,first:100,after:$after){pageInfo{hasNextPage endCursor} nodes{... on PullRequest{number title state isDraft createdAt mergedAt closedAt headRefName baseRefName author{login} repository{name nameWithOwner}}}}}";
/// GitHub answers at most 1000 results for one search.
const MAX_PAGES: usize = 10;

pub struct Page {
    pub rows: Vec<Value>,
    pub next: Option<String>,
}

/// Parses one answer of the search.
pub fn parse_page(body: &str) -> Result<Page, String> {
    let v: Value = serde_json::from_str(body).map_err(|_| "GitHub's answer could not be read".to_string())?;
    let search = &v["data"]["search"];
    let Some(nodes) = search["nodes"].as_array() else {
        return Err(v["errors"][0]["message"].as_str().unwrap_or("GitHub's answer could not be read").to_string());
    };
    let rows = nodes
        .iter()
        .filter_map(|n| {
            let repo = n["repository"]["nameWithOwner"].as_str()?;
            let number = n["number"].as_i64()?;
            Some(json!({
                "id": format!("{repo}#{number}"), "repo": repo, "repoName": n["repository"]["name"], "number": number, "title": n["title"],
                "state": n["state"].as_str().unwrap_or("").to_lowercase(), "createdAt": n["createdAt"], "mergedAt": n["mergedAt"], "closedAt": n["closedAt"],
                "branch": n["headRefName"], "base": n["baseRefName"], "author": n["author"]["login"],
            }))
        })
        .collect();
    let info = &search["pageInfo"];
    let next = if info["hasNextPage"].as_bool() == Some(true) { info["endCursor"].as_str().map(|s| s.to_string()) } else { None };
    Ok(Page { rows, next })
}

/// The search ranges read side by side: the last days are the busiest, so they get the shortest ones.
/// Together they cover `since` to today without overlap.
pub fn ranges(today: NaiveDate, days: i64) -> Vec<String> {
    let back = |n: i64| (today - Duration::days(n)).format("%Y-%m-%d").to_string();
    // GitHub reads a bare date as UTC, where the Mac's today may already be tomorrow: leave the end open.
    let mut out = vec![format!("updated:>={}", back(0))];
    let mut end = 1;
    for start in [2, 7, 16, days] {
        let start = start.min(days);
        if start >= end {
            out.push(format!("updated:{}..{}", back(start), back(end)));
            end = start + 1;
        }
    }
    out
}

fn read_range(range: &str) -> Result<(Vec<Value>, bool), String> {
    let q = format!("q=is:pr author:@me {range} sort:updated-desc");
    let query = format!("query={QUERY}");
    let (mut rows, mut after) = (Vec::new(), None::<String>);
    for _ in 0..MAX_PAGES {
        let cursor = after.as_ref().map(|c| format!("after={c}"));
        let mut args = vec!["api", "graphql", "-f", &query, "-f", &q];
        if let Some(c) = &cursor {
            args.extend(["-f", c.as_str()]);
        }
        let out = util::run("gh", &args, None, 20).map_err(|e| format!("{e:#}"))?;
        if !out.ok {
            return Err(out.stderr.lines().next().unwrap_or("GitHub did not answer").to_string());
        }
        let page = parse_page(&out.stdout)?;
        rows.extend(page.rows);
        after = page.next;
        if after.is_none() {
            break;
        }
    }
    Ok((rows, after.is_none()))
}

/// A missing or signed-out `gh` is a state, not an error: said with the one thing to do about it.
fn unavailable(reason: &str, fix: &str) -> Value {
    json!({ "available": false, "reason": reason, "fix": fix, "pulls": [], "complete": true })
}

/// True when GitHub's answer means `gh` is not signed in.
pub fn signed_out(problem: &str) -> bool {
    let p = problem.to_lowercase();
    p.contains("gh auth login") || p.contains("not logged in") || p.contains("http 401") || p.contains("bad credentials")
}

/// Every pull request of the operator that changed in the last `days` days.
pub fn collect_value(days: i64) -> Result<Value, String> {
    if !util::has_tool("gh") {
        return Ok(unavailable("The GitHub tool (gh) is not installed", "brew install gh"));
    }
    let ranges = ranges(Local::now().date_naive(), days);
    let answers: Vec<_> = std::thread::scope(|s| {
        let running: Vec<_> = ranges.iter().map(|r| s.spawn(move || read_range(r))).collect();
        running.into_iter().map(|t| t.join().unwrap_or_else(|_| Err("stopped unexpectedly".to_string()))).collect()
    });
    let (mut pulls, mut complete) = (Vec::new(), true);
    for answer in answers {
        let (rows, all) = match answer {
            Err(problem) if signed_out(&problem) => return Ok(unavailable("GitHub is not signed in", "gh auth login")),
            other => other?,
        };
        pulls.extend(rows);
        complete &= all;
    }
    Ok(json!({ "pulls": pulls, "complete": complete }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_a_page_and_its_cursor() {
        let p = parse_page(r#"{"data":{"search":{"pageInfo":{"hasNextPage":true,"endCursor":"abc"},"nodes":[
            {"number":7,"title":"Parser","state":"MERGED","createdAt":"2026-03-09T10:00:00Z","mergedAt":"2026-03-10T10:00:00Z","closedAt":"2026-03-10T10:00:00Z","headRefName":"parser","baseRefName":"main","author":{"login":"ada"},"repository":{"name":"calc","nameWithOwner":"ada/calc"}},{}]}}}"#).unwrap();
        assert_eq!((p.rows.len(), p.next.as_deref()), (1, Some("abc")));
        assert_eq!((p.rows[0]["id"].as_str(), p.rows[0]["state"].as_str(), p.rows[0]["repoName"].as_str()), (Some("ada/calc#7"), Some("merged"), Some("calc")));
    }

    #[test]
    fn ranges_cover_the_window_once() {
        let d = NaiveDate::from_ymd_opt(2026, 3, 31).unwrap();
        assert_eq!(ranges(d, 30), vec!["updated:>=2026-03-31", "updated:2026-03-29..2026-03-30", "updated:2026-03-24..2026-03-28", "updated:2026-03-15..2026-03-23", "updated:2026-03-01..2026-03-14"]);
        assert_eq!(ranges(d, 5), vec!["updated:>=2026-03-31", "updated:2026-03-29..2026-03-30", "updated:2026-03-26..2026-03-28"]);
    }

    #[test]
    fn a_missing_or_signed_out_gh_is_a_state_with_its_fix() {
        let v = unavailable("The GitHub tool (gh) is not installed", "brew install gh");
        assert_eq!((v["available"].as_bool(), v["fix"].as_str(), v["complete"].as_bool()), (Some(false), Some("brew install gh"), Some(true)));
        assert!(signed_out("To get started with GitHub CLI, please run:  gh auth login"));
        assert!(signed_out("HTTP 401: Bad credentials (https://api.github.com/graphql)"));
        assert!(!signed_out("Rate limited"));
    }

    #[test]
    fn says_what_github_said_when_it_fails() {
        assert_eq!(parse_page(r#"{"data":null,"errors":[{"message":"Rate limited"}]}"#).err().unwrap(), "Rate limited");
        assert!(parse_page("<html>").is_err());
    }
}
