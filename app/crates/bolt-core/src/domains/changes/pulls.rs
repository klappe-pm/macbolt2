//! pulls.*: the pull requests that matter to the operator, read through GitHub's `gh` tool.

use super::{change, git, preview_of, Step};
use crate::domains::connections;
use crate::util;
use anyhow::{anyhow, Result};
use chrono::{DateTime, Duration, Local};
use regex::Regex;
use serde_json::{json, Map, Value};
use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};

const LIST_TIMEOUT: u64 = 25;
const VIEW_TIMEOUT: u64 = 20;
const REPO_TIMEOUT: u64 = 8;
const CHANGE_TIMEOUT: u64 = 90;
const MERGED_DAYS: i64 = 14;
const PAGE: usize = 50;

// ---------------------------------------------------------------------------------------------
// gh
// ---------------------------------------------------------------------------------------------

enum Gh {
    Out(String),
    /// Not installed or not signed in: a state the screen explains, not an error.
    Missing { reason: String, fix: String },
}

/// What a failed `gh` call means. Signed out is a state; anything else is an error to show.
fn failure(stderr: &str) -> Result<Gh> {
    let low = stderr.to_lowercase();
    let signed_out = ["gh auth login", "not logged in", "authentication required", "http 401", "bad credentials", "gh_token"];
    if signed_out.iter().any(|s| low.contains(s)) {
        return Ok(Gh::Missing { reason: "gh is not signed in to GitHub".into(), fix: "gh auth login".into() });
    }
    let first: Vec<&str> = stderr.lines().map(str::trim).filter(|l| !l.is_empty()).take(3).collect();
    Err(anyhow!("GitHub did not answer: {}", if first.is_empty() { "no message".to_string() } else { first.join(" ") }))
}

fn gh(args: &[&str], cwd: Option<&Path>, timeout: u64) -> Result<Gh> {
    if !util::has_tool("gh") {
        return Ok(Gh::Missing { reason: "GitHub's command line tool (gh) is not installed".into(), fix: "brew install gh".into() });
    }
    let out = util::run("gh", args, cwd, timeout)?;
    if out.ok {
        Ok(Gh::Out(out.stdout))
    } else {
        failure(&out.stderr)
    }
}

fn require_gh() -> Result<()> {
    if util::has_tool("gh") {
        Ok(())
    } else {
        Err(anyhow!("GitHub's command line tool is not installed. Install it with: brew install gh"))
    }
}

// ---------------------------------------------------------------------------------------------
// Ids and local clones
// ---------------------------------------------------------------------------------------------

/// "owner/repo#12" -> ("owner/repo", 12). Anything else from the page is refused.
pub(super) fn parse_id(id: &str) -> Result<(String, u64)> {
    static RE: once_cell::sync::Lazy<Regex> =
        once_cell::sync::Lazy::new(|| Regex::new(r"^([A-Za-z0-9][A-Za-z0-9_.-]*/[A-Za-z0-9_.-]+)#([0-9]{1,9})$").unwrap());
    let c = RE.captures(id).ok_or_else(|| anyhow!("not a pull request id: {id}"))?;
    Ok((c[1].to_string(), c[2].parse()?))
}

fn id_of(args: &Value) -> Result<(String, u64)> {
    parse_id(&util::arg::<String>(args, "id")?)
}

fn web_url(slug: &str, number: u64) -> String {
    format!("https://github.com/{slug}/pull/{number}")
}

/// One checkout of a GitHub repository on this Mac.
#[derive(Debug, Clone)]
pub(super) struct Clone {
    pub path: PathBuf,
    pub branch: Option<String>,
    pub linked: bool,
    /// The HEAD file `branch` was read from, so the page can name and open it.
    pub head_file: Option<PathBuf>,
}

/// GitHub repository (lower case) -> its checkouts on this Mac, main checkout first, then by path.
pub(super) type Clones = HashMap<String, Vec<Clone>>;

fn head_branch(dirs: &git::GitDirs) -> Option<String> {
    let head = std::fs::read_to_string(dirs.own.join("HEAD")).ok()?;
    head.trim().strip_prefix("ref: refs/heads/").map(str::to_string)
}

fn local_clones() -> Clones {
    let mut found: Vec<(String, Clone)> = super::repos()
        .into_iter()
        .filter_map(|repo| {
            let remotes = git::remotes_of(&repo);
            let slug = git::main_remote(&remotes)?.github.clone()?;
            let dirs = git::git_dirs(&repo)?;
            Some((slug.to_lowercase(), Clone { branch: head_branch(&dirs), linked: dirs.linked, head_file: Some(dirs.own.join("HEAD")), path: repo }))
        })
        .collect();
    found.sort_by(|a, b| (a.1.linked, &a.1.path).cmp(&(b.1.linked, &b.1.path)));
    let mut map: Clones = HashMap::new();
    for (slug, clone) in found {
        map.entry(slug).or_default().push(clone);
    }
    map
}

/// Where a pull request lives on this Mac: the checkout that has its branch out, else the main checkout.
pub(super) fn local_for<'a>(clones: &'a Clones, slug: &str, branch: Option<&str>) -> Option<&'a Clone> {
    let list = clones.get(&slug.to_lowercase())?;
    branch.and_then(|b| list.iter().find(|c| c.branch.as_deref() == Some(b))).or_else(|| list.first())
}

// ---------------------------------------------------------------------------------------------
// Parsers
// ---------------------------------------------------------------------------------------------

#[derive(Debug, Default, Clone, Copy, PartialEq)]
pub(super) struct Checks {
    pub pass: u64,
    pub fail: u64,
    pub pending: u64,
    pub skipped: u64,
}

impl Checks {
    fn add(&mut self, bucket: &str, n: u64) {
        match bucket {
            "pass" => self.pass += n,
            "fail" => self.fail += n,
            "pending" => self.pending += n,
            _ => self.skipped += n,
        }
    }
    fn state(&self) -> &'static str {
        if self.fail > 0 {
            "fail"
        } else if self.pending > 0 {
            "pending"
        } else if self.pass > 0 {
            "pass"
        } else {
            "none"
        }
    }
    fn json(&self) -> Value {
        json!({ "pass": self.pass, "fail": self.fail, "pending": self.pending, "skipped": self.skipped,
                "total": self.pass + self.fail + self.pending + self.skipped, "state": self.state() })
    }
}

/// Where one check run stands. `status` is QUEUED / IN_PROGRESS / COMPLETED, `conclusion` its result.
pub(super) fn run_bucket(status: &str, conclusion: &str) -> &'static str {
    match (status, conclusion) {
        (_, "SUCCESS") => "pass",
        (_, "NEUTRAL") | (_, "SKIPPED") | (_, "STALE") => "skipped",
        (_, "FAILURE") | (_, "TIMED_OUT") | (_, "CANCELLED") | (_, "ACTION_REQUIRED") | (_, "STARTUP_FAILURE") => "fail",
        ("COMPLETED", _) => "pass",
        _ => "pending",
    }
}

/// Where one commit status stands.
pub(super) fn status_bucket(state: &str) -> &'static str {
    match state {
        "SUCCESS" => "pass",
        "PENDING" | "EXPECTED" => "pending",
        _ => "fail",
    }
}

/// Counts from the GraphQL `checkRunCountsByState` and `statusContextCountsByState` lists.
fn checks_from_counts(contexts: &Value) -> Checks {
    let mut c = Checks::default();
    for item in contexts["checkRunCountsByState"].as_array().into_iter().flatten() {
        let state = item["state"].as_str().unwrap_or("");
        let n = item["count"].as_u64().unwrap_or(0);
        // The counted state is the conclusion when finished, else the status.
        let bucket = match state {
            "QUEUED" | "IN_PROGRESS" | "PENDING" | "WAITING" | "REQUESTED" => "pending",
            other => run_bucket("COMPLETED", other),
        };
        c.add(bucket, n);
    }
    for item in contexts["statusContextCountsByState"].as_array().into_iter().flatten() {
        c.add(status_bucket(item["state"].as_str().unwrap_or("")), item["count"].as_u64().unwrap_or(0));
    }
    c
}

/// Counts and rows from the `statusCheckRollup` list `gh pr view --json` gives.
fn checks_from_rollup(rollup: &Value) -> (Checks, Vec<Value>) {
    let mut c = Checks::default();
    let mut rows = Vec::new();
    for item in rollup.as_array().into_iter().flatten() {
        let s = |k: &str| item[k].as_str().unwrap_or("");
        let real = |k: &str| Some(s(k)).filter(|t| !t.is_empty() && !t.starts_with("0001-"));
        let is_run = s("__typename") != "StatusContext";
        let bucket = if is_run { run_bucket(s("status"), s("conclusion")) } else { status_bucket(s("state")) };
        c.add(bucket, 1);
        let started = real("startedAt");
        let completed = real("completedAt");
        let seconds = match (started.and_then(parse_time), completed.and_then(parse_time)) {
            (Some(a), Some(b)) => Some((b - a).num_seconds().max(0)),
            _ => None,
        };
        rows.push(json!({
            "name": if is_run { s("name") } else { s("context") },
            "workflow": Some(s("workflowName")).filter(|w| !w.is_empty()),
            "state": bucket,
            "result": if is_run { if s("conclusion").is_empty() { s("status") } else { s("conclusion") } } else { s("state") }.to_lowercase().replace('_', " "),
            "startedAt": started,
            "completedAt": completed,
            "seconds": seconds,
            "link": Some(if is_run { s("detailsUrl") } else { s("targetUrl") }).filter(|l| l.starts_with("https://")),
        }));
    }
    (c, rows)
}

fn parse_time(text: &str) -> Option<DateTime<chrono::FixedOffset>> {
    DateTime::parse_from_rfc3339(text).ok()
}

fn local_day(text: &str) -> Option<String> {
    parse_time(text).map(|t| t.with_timezone(&Local).format("%Y-%m-%d").to_string())
}

fn lower(v: &Value) -> Option<String> {
    v.as_str().filter(|s| !s.is_empty()).map(|s| s.to_lowercase())
}

fn text(v: &Value) -> Option<&str> {
    v.as_str().filter(|s| !s.is_empty())
}

/// The fields both the list and the detail screen show. `v` uses GitHub's own field names, which
/// `gh pr view --json` and the GraphQL search share.
fn row(slug: &str, v: &Value, checks: Checks, comments: u64, locals: &Clones) -> Option<Value> {
    let number = v["number"].as_u64()?;
    let local = local_for(locals, slug, v["headRefName"].as_str());
    Some(json!({
        "id": format!("{slug}#{number}"),
        "repo": slug,
        "repoName": slug.rsplit('/').next().unwrap_or(slug),
        "number": number,
        "title": v["title"].as_str().unwrap_or(""),
        "state": lower(&v["state"]).unwrap_or_else(|| "open".into()),
        "draft": v["isDraft"].as_bool().unwrap_or(false),
        "checks": checks.json(),
        "review": lower(&v["reviewDecision"]),
        "mergeable": lower(&v["mergeable"]),
        "mergeState": lower(&v["mergeStateStatus"]),
        "autoMerge": lower(&v["autoMergeRequest"]["mergeMethod"]),
        "updatedAt": text(&v["updatedAt"]),
        "createdAt": text(&v["createdAt"]),
        "mergedAt": text(&v["mergedAt"]),
        "branch": text(&v["headRefName"]),
        // The commit these facts are about. A merge sends it back, so only what was shown can be merged.
        "headOid": text(&v["headRefOid"]),
        "base": text(&v["baseRefName"]),
        "additions": v["additions"].as_u64(),
        "deletions": v["deletions"].as_u64(),
        "changedFiles": v["changedFiles"].as_u64(),
        "comments": comments,
        "author": text(&v["author"]["login"]),
        "url": web_url(slug, number),
        "project": local.map(|c| c.path.to_string_lossy().to_string()),
        "projectName": local.and_then(|c| c.path.file_name()).map(|n| n.to_string_lossy().to_string()),
        "checkedOut": local.map(|c| c.branch.is_some() && c.branch.as_deref() == v["headRefName"].as_str()).unwrap_or(false),
        "headFile": local.and_then(|c| c.head_file.as_deref()).map(util::tilde),
    }))
}

pub(super) struct Found {
    pub rows: Vec<Value>,
    pub total: u64,
    pub login: Option<String>,
}

/// Parses the answer to `SEARCH_QUERY`.
pub(super) fn parse_search(body: &str, locals: &Clones) -> Result<Found> {
    let v: Value = serde_json::from_str(body).map_err(|_| anyhow!("GitHub's answer was not JSON"))?;
    if let Some(msg) = v["errors"][0]["message"].as_str() {
        if v["data"]["search"].is_null() {
            return Err(anyhow!("GitHub did not answer: {msg}"));
        }
    }
    let search = &v["data"]["search"];
    let rows = search["nodes"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|n| {
            let slug = n["repository"]["nameWithOwner"].as_str()?;
            let checks = checks_from_counts(&n["commits"]["nodes"][0]["commit"]["statusCheckRollup"]["contexts"]);
            row(slug, n, checks, n["comments"]["totalCount"].as_u64().unwrap_or(0), locals)
        })
        .collect::<Vec<_>>();
    Ok(Found {
        total: search["issueCount"].as_u64().unwrap_or(rows.len() as u64),
        rows,
        login: v["data"]["viewer"]["login"].as_str().map(str::to_string),
    })
}

const SEARCH_QUERY: &str = "query($q:String!,$n:Int!,$open:Boolean!){viewer{login} search(query:$q,type:ISSUE,first:$n){issueCount nodes{... on PullRequest{number title state isDraft updatedAt createdAt mergedAt headRefName headRefOid baseRefName additions deletions changedFiles reviewDecision mergeable @include(if:$open) mergeStateStatus @include(if:$open) autoMergeRequest @include(if:$open){mergeMethod} author{login} repository{nameWithOwner} comments{totalCount} commits(last:1){nodes{commit{statusCheckRollup{contexts{checkRunCountsByState{state count} statusContextCountsByState{state count}}}}}}}}}}";

fn search(query: &str, open: bool, locals: &Clones) -> Result<std::result::Result<Found, (String, String)>> {
    let q = format!("q={query}");
    let n = format!("n={PAGE}");
    let o = format!("open={open}");
    let query_arg = format!("query={SEARCH_QUERY}");
    match gh(&["api", "graphql", "-f", &query_arg, "-f", &q, "-F", &n, "-F", &o], None, LIST_TIMEOUT)? {
        Gh::Out(body) => Ok(Ok(parse_search(&body, locals)?)),
        Gh::Missing { reason, fix } => Ok(Err((reason, fix))),
    }
}

/// One search per day in a single question, because the list itself stops at `PAGE` pull requests.
/// `days` are (day, from, to) with the operator's own midnight.
fn merged_days_query(days: &[(String, String, String)]) -> String {
    let parts: Vec<String> = days
        .iter()
        .enumerate()
        .map(|(i, (_, from, to))| format!("d{i}:search(query:\"is:pr is:merged author:@me merged:{from}..{to}\",type:ISSUE,first:1){{issueCount}}"))
        .collect();
    format!("query{{{}}}", parts.join(" "))
}

fn parse_merged_days(body: &str, days: &[(String, String, String)]) -> Option<Vec<Value>> {
    let v: Value = serde_json::from_str(body).ok()?;
    days.iter().enumerate().map(|(i, (day, _, _))| Some(json!({ "day": day, "merged": v["data"][format!("d{i}")]["issueCount"].as_u64()? }))).collect()
}

/// The last `MERGED_DAYS` local days up to `today`, oldest first, as (day, from, to). Each day carries
/// its own UTC offset, so the days before a daylight-saving change keep their real midnight.
fn merged_window(today: chrono::NaiveDate) -> Vec<(String, String, String)> {
    use chrono::TimeZone;
    let at = |day: chrono::NaiveDate, h: u32, m: u32, s: u32, first: bool| {
        let naive = day.and_hms_opt(h, m, s).expect("a valid time of day");
        let local = Local.from_local_datetime(&naive);
        // A time skipped by a change (midnight in a few zones) falls back to an hour later.
        let local = if first { local.earliest() } else { local.latest() }
            .or_else(|| Local.from_local_datetime(&(naive + Duration::hours(1))).earliest())
            .unwrap_or_else(|| Local.from_utc_datetime(&naive));
        local.format("%Y-%m-%dT%H:%M:%S%:z").to_string()
    };
    (0..MERGED_DAYS)
        .rev()
        .map(|back| {
            let day = today - Duration::days(back);
            (day.format("%Y-%m-%d").to_string(), at(day, 0, 0, 0, true), at(day, 23, 59, 59, false))
        })
        .collect()
}

/// Where the merged list and the chart both start: the first day's local midnight, with its offset,
/// so GitHub does not read a bare date as UTC and the list counts the same days the chart shows.
fn merged_since() -> (String, String) {
    let days = merged_window(Local::now().date_naive());
    let (day, from, _) = days.into_iter().next().expect("MERGED_DAYS is at least one");
    (day, from)
}

/// Newest merge first. GitHub's search cannot sort by merge time, so the page is put in order here.
fn by_merged_desc(rows: &mut [Value]) {
    let at = |v: &Value| v["mergedAt"].as_str().and_then(|t| DateTime::parse_from_rfc3339(t).ok()).map(|t| t.timestamp());
    rows.sort_by(|a, b| at(b).cmp(&at(a)));
}

/// How many of the operator's pull requests merged on each of the last `MERGED_DAYS` days, oldest first.
/// Nothing when GitHub does not answer: the list is complete without the chart.
fn merged_by_day() -> Option<Vec<Value>> {
    let days = merged_window(Local::now().date_naive());
    let query = format!("query={}", merged_days_query(&days));
    match gh(&["api", "graphql", "-f", &query], None, LIST_TIMEOUT).ok()? {
        Gh::Out(body) => parse_merged_days(&body, &days),
        Gh::Missing { .. } => None,
    }
}

fn missing(reason: &str, fix: &str) -> Value {
    json!({
        "available": false, "reason": reason, "fix": fix,
        "yours": [], "review": [], "merged": [],
        "totals": { "yours": 0, "review": 0, "merged": 0 },
    })
}

const GROUPS: [&str; 3] = ["yours", "review", "merged"];

/// One list (`group`) is kept for five minutes, because GitHub takes 3 to 10 seconds to answer: `cachedAt` says
/// when it was read and `refresh` asks again. Answers with an error or signed out are never kept.
pub(super) fn list(args: &Value) -> Result<Value> {
    list_with(args, read_lists)
}

/// "2 hours", "3 days": how long ago a kept list was read.
fn age_words(secs: i64) -> String {
    let (n, unit) = if secs < 3600 {
        ((secs / 60).max(1), "minute")
    } else if secs < 86_400 {
        (secs / 3600, "hour")
    } else {
        (secs / 86_400, "day")
    };
    if n == 1 { format!("1 {unit}") } else { format!("{n} {unit}s") }
}

/// When GitHub cannot be reached, the last kept list, however old, beats an empty screen: it comes back
/// with `note` saying how old it is and what went wrong. Signed out or not installed is a state, not an
/// error, and is never papered over.
fn list_with(args: &Value, fetch: impl Fn(&Value) -> Result<Value>) -> Result<Value> {
    let Some(name) = util::arg_opt::<String>(args, "group").filter(|g| GROUPS.contains(&g.as_str())).map(|g| format!("pulls-{g}")) else {
        return fetch(args);
    };
    if !util::arg_opt::<bool>(args, "refresh").unwrap_or(false) {
        if let Some(saved) = connections::cache_read(&name, connections::CACHE_SECS) {
            return Ok(saved);
        }
    }
    let answer = match fetch(args) {
        Ok(answer) => answer,
        Err(e) => {
            let Some(mut saved) = connections::cache_read(&name, i64::MAX) else { return Err(e) };
            let age = saved["cachedAt"]
                .as_str()
                .and_then(|t| chrono::DateTime::parse_from_rfc3339(t).ok())
                .map(|t| Local::now().signed_duration_since(t.with_timezone(&Local)).num_seconds())
                .unwrap_or(0);
            let reason = e.to_string();
            let reason = reason.strip_prefix("GitHub did not answer: ").unwrap_or(&reason).to_string();
            saved["stale"] = json!(true);
            saved["ageSeconds"] = json!(age.max(0));
            saved["note"] = json!(format!("Showing the list from {} ago; GitHub could not be reached: {reason}", age_words(age)));
            // Not written back: the kept copy keeps its own date.
            return Ok(saved);
        }
    };
    if answer["available"] == true && answer["errors"].as_array().map(Vec::is_empty).unwrap_or(false) {
        connections::cache_write(&name, &answer);
    }
    Ok(answer)
}

/// Forgets the kept lists after something changed on GitHub.
pub(super) fn forget_lists() {
    for g in GROUPS {
        connections::cache_clear(&format!("pulls-{g}"));
    }
}

/// The three lists. With `group` ("yours", "review" or "merged") only that one is asked for, so a
/// screen can show each as soon as GitHub answers it.
fn read_lists(args: &Value) -> Result<Value> {
    let only = util::arg_opt::<String>(args, "group");
    if let Some(g) = &only {
        if !GROUPS.contains(&g.as_str()) {
            return Err(anyhow!("{g} is not a list of pull requests. Use yours, review or merged."));
        }
    }
    if !util::has_tool("gh") {
        return Ok(missing("GitHub's command line tool (gh) is not installed", "brew install gh"));
    }
    let locals = local_clones();
    let (since_day, since) = merged_since();
    let merged_query = format!("is:pr is:merged author:@me merged:>={since} sort:updated-desc");
    let l = &locals;
    let want = |g: &str| only.as_deref().map(|o| o == g).unwrap_or(true);
    let (yours, review, merged, by_day) = std::thread::scope(|s| {
        let a = want("yours").then(|| s.spawn(|| search("is:pr is:open author:@me archived:false sort:updated-desc", true, l)));
        let b = want("review").then(|| s.spawn(|| search("is:pr is:open review-requested:@me archived:false sort:updated-desc", true, l)));
        let c = want("merged").then(|| s.spawn(|| search(&merged_query, false, l)));
        let d = want("merged").then(|| s.spawn(merged_by_day));
        (a.map(|h| h.join().unwrap()), b.map(|h| h.join().unwrap()), c.map(|h| h.join().unwrap()), d.and_then(|h| h.join().unwrap()))
    });

    let mut out = json!({ "available": true, "mergedSince": since_day, "mergedDays": MERGED_DAYS, "pageSize": PAGE });
    if let Some(days) = by_day {
        out["mergedByDay"] = json!(days);
    }
    let mut totals = Map::new();
    let mut errors = Vec::new();
    let mut worked = 0;
    for (key, result) in [("yours", yours), ("review", review), ("merged", merged)] {
        let Some(result) = result else { continue };
        match result {
            Ok(Ok(mut found)) => {
                worked += 1;
                if key == "merged" {
                    by_merged_desc(&mut found.rows);
                }
                if let Some(login) = found.login {
                    out["login"] = json!(login);
                }
                totals.insert(key.into(), json!(found.total));
                out[key] = json!(found.rows);
            }
            Ok(Err((reason, fix))) => return Ok(missing(&reason, &fix)),
            Err(e) => {
                totals.insert(key.into(), json!(0));
                out[key] = json!([]);
                errors.push(json!({ "group": key, "message": e.to_string() }));
            }
        }
    }
    if worked == 0 {
        return Err(anyhow!("{}", errors[0]["message"].as_str().unwrap_or("GitHub did not answer")));
    }
    out["totals"] = Value::Object(totals);
    out["errors"] = json!(errors);
    Ok(out)
}

/// How long the signed-in login is kept. It changes only when someone signs in as somebody else.
const LOGIN_CACHE_SECS: i64 = 6 * 3600;

/// The login `gh` is signed in as, kept for a while in `cache/`. None when GitHub cannot say.
pub(super) fn viewer_login() -> Option<String> {
    if let Some(saved) = connections::cache_read("gh-login", LOGIN_CACHE_SECS) {
        if let Some(login) = saved["login"].as_str() {
            return Some(login.to_string());
        }
    }
    match gh(&["api", "user", "--jq", ".login"], None, REPO_TIMEOUT).ok()? {
        Gh::Out(body) => {
            let login = body.trim().to_string();
            if login.is_empty() {
                return None;
            }
            connections::cache_write("gh-login", &json!({ "login": login }));
            Some(login)
        }
        Gh::Missing { .. } => None,
    }
}

/// Open pull requests of one local repository, for its detail screen. Never fails the screen. Every open
/// pull request of the repository is listed, whoever wrote it, so `login` says which are the operator's own
/// and `reviewRequested` which ones wait for their review.
pub(super) fn open_for(repo: &Path) -> Value {
    let remotes = git::remotes_of(repo);
    let Some(slug) = git::main_remote(&remotes).and_then(|r| r.github.clone()) else {
        return json!({ "available": false, "reason": "This repository is not on GitHub", "fix": null, "pulls": [] });
    };
    // The same facts the main list has: without mergeStateStatus a blocked or behind pull request would look ready.
    let fields = "number,title,state,isDraft,updatedAt,createdAt,headRefName,headRefOid,baseRefName,additions,deletions,changedFiles,reviewDecision,reviewRequests,mergeable,mergeStateStatus,autoMergeRequest,comments,author,statusCheckRollup";
    let dirs = git::git_dirs(repo);
    let branch = dirs.as_ref().and_then(head_branch);
    let head_file = dirs.as_ref().map(|d| d.own.join("HEAD"));
    let (listed, login) = std::thread::scope(|s| {
        let listed = s.spawn(|| gh(&["pr", "list", "-R", &slug, "--state", "open", "--limit", "30", "--json", fields], None, REPO_TIMEOUT));
        let login = s.spawn(viewer_login);
        (listed.join().unwrap(), login.join().unwrap())
    });
    match listed {
        Ok(Gh::Out(body)) => match parse_pr_list(&body, &slug, repo, branch.as_deref(), head_file.as_deref(), login.as_deref()) {
            Ok(rows) => json!({ "available": true, "repo": slug, "login": login, "pulls": rows }),
            Err(e) => json!({ "available": true, "repo": slug, "login": login, "error": e.to_string(), "pulls": [] }),
        },
        Ok(Gh::Missing { reason, fix }) => json!({ "available": false, "reason": reason, "fix": fix, "pulls": [] }),
        Err(e) => json!({ "available": true, "repo": slug, "login": login, "error": e.to_string(), "pulls": [] }),
    }
}

/// Parses `gh pr list --json ...` for one repository. `branch` is the one that checkout has out, so
/// `checkedOut` is true for its own pull request; `head_file` is where it was read. `login` is who `gh` is
/// signed in as: `reviewRequested` is true when they are asked to review the pull request. `comments` is a
/// list here, not a count.
pub(super) fn parse_pr_list(body: &str, slug: &str, repo: &Path, branch: Option<&str>, head_file: Option<&Path>, login: Option<&str>) -> Result<Vec<Value>> {
    let v: Value = serde_json::from_str(body).map_err(|_| anyhow!("GitHub's answer was not JSON"))?;
    let mut locals: Clones = HashMap::new();
    locals.insert(slug.to_lowercase(), vec![Clone { path: repo.to_path_buf(), branch: branch.map(str::to_string), linked: false, head_file: head_file.map(Path::to_path_buf) }]);
    Ok(v.as_array()
        .into_iter()
        .flatten()
        .filter_map(|n| {
            let comments = n["comments"].as_array().map(|c| c.len() as u64).or_else(|| n["comments"]["totalCount"].as_u64()).unwrap_or(0);
            let mut r = row(slug, n, checks_from_rollup(&n["statusCheckRollup"]).0, comments, &locals)?;
            let asked = login.is_some_and(|me| n["reviewRequests"].as_array().into_iter().flatten().any(|p| p["login"].as_str() == Some(me)));
            r["reviewRequested"] = json!(asked);
            Some(r)
        })
        .collect())
}

/// Parses `gh repo list --json nameWithOwner,visibility,isArchived` into "owner/repo" (lower case) -> facts.
pub(super) fn parse_repo_list(body: &str) -> Result<Value> {
    let v: Value = serde_json::from_str(body).map_err(|_| anyhow!("GitHub's answer was not JSON"))?;
    let mut map = Map::new();
    for r in v.as_array().into_iter().flatten() {
        if let Some(slug) = r["nameWithOwner"].as_str() {
            map.insert(slug.to_lowercase(), json!({ "visibility": lower(&r["visibility"]), "archived": r["isArchived"].as_bool().unwrap_or(false) }));
        }
    }
    Ok(Value::Object(map))
}

/// Which of the operator's own GitHub repositories are private or public. One call, for the list screen to join.
pub(super) fn visibility(_args: &Value) -> Result<Value> {
    match gh(&["repo", "list", "--limit", "500", "--json", "nameWithOwner,visibility,isArchived"], None, VIEW_TIMEOUT)? {
        Gh::Out(body) => Ok(json!({ "available": true, "repos": parse_repo_list(&body)? })),
        Gh::Missing { reason, fix } => Ok(json!({ "available": false, "reason": reason, "fix": fix, "repos": {} })),
    }
}

pub(super) fn for_repo(args: &Value) -> Result<Value> {
    let repo = git::known_repo(args)?;
    Ok(open_for(&repo))
}

const VIEW_FIELDS: &str = "number,title,state,isDraft,body,author,createdAt,updatedAt,mergedAt,closedAt,mergedBy,headRefName,baseRefName,headRefOid,additions,deletions,changedFiles,files,commits,statusCheckRollup,reviews,reviewRequests,reviewDecision,mergeable,mergeStateStatus,comments,labels,autoMergeRequest,isCrossRepository";

/// A comment as one readable line: no HTML, no link targets, no table rules, at most 400 characters.
fn plain(body: &str) -> String {
    static HTML: once_cell::sync::Lazy<Regex> = once_cell::sync::Lazy::new(|| Regex::new(r"(?s)<!--.*?-->|</?[a-zA-Z][^>]*>").unwrap());
    static LINK: once_cell::sync::Lazy<Regex> = once_cell::sync::Lazy::new(|| Regex::new(r"!?\[([^\]]*)\]\([^)]*\)").unwrap());
    let body = HTML.replace_all(body, " ");
    let kept: Vec<&str> = body
        .lines()
        .map(str::trim)
        // Reference lines ("[vc]: #...") and the rule under a table's header say nothing to a reader.
        .filter(|l| !(l.starts_with('[') && l.contains("]: ")) && !l.chars().all(|c| "|-: ".contains(c)))
        .collect();
    let text = LINK.replace_all(&kept.join(" "), "$1").replace(['|', '*', '`'], " ");
    let text = text.split_whitespace().filter(|w| !w.chars().all(|c| c == '#')).collect::<Vec<_>>().join(" ");
    if text.chars().count() > 400 {
        format!("{}…", text.chars().take(400).collect::<String>())
    } else {
        text
    }
}

/// Builds the detail screen's data from `gh pr view --json VIEW_FIELDS`.
pub(super) fn parse_view(body: &str, slug: &str, locals: &Clones) -> Result<Value> {
    let v: Value = serde_json::from_str(body).map_err(|_| anyhow!("GitHub's answer was not JSON"))?;
    let (checks, check_rows) = checks_from_rollup(&v["statusCheckRollup"]);
    let list = |k: &str| v[k].as_array().cloned().unwrap_or_default();
    let comments = list("comments");
    let mut out = row(slug, &v, checks, comments.len() as u64, locals).ok_or_else(|| anyhow!("GitHub's answer had no pull request in it"))?;

    let who = |p: &Value| text(&p["login"]).or(text(&p["name"])).or(text(&p["slug"])).unwrap_or("someone").to_string();
    let files: Vec<Value> = list("files")
        .iter()
        .map(|f| json!({ "path": f["path"], "additions": f["additions"], "deletions": f["deletions"], "change": lower(&f["changeType"]) }))
        .collect();
    let commits: Vec<Value> = list("commits")
        .iter()
        .map(|c| {
            json!({
                "hash": c["oid"].as_str().unwrap_or("").chars().take(8).collect::<String>(),
                "subject": c["messageHeadline"],
                "at": text(&c["committedDate"]).or(text(&c["authoredDate"])),
                "author": c["authors"][0].as_object().map(|_| who(&c["authors"][0])),
            })
        })
        .collect();
    let reviews: Vec<Value> = list("reviews")
        .iter()
        .map(|r| {
            json!({
                "author": who(&r["author"]),
                "state": lower(&r["state"]).map(|s| s.replace('_', " ")),
                "at": text(&r["submittedAt"]),
                "words": r["body"].as_str().map(|b| b.split_whitespace().count()).unwrap_or(0),
                "text": plain(r["body"].as_str().unwrap_or("")),
            })
        })
        .collect();
    let comment_rows: Vec<Value> = comments
        .iter()
        .map(|c| {
            json!({
                "author": who(&c["author"]),
                "at": text(&c["createdAt"]),
                "words": c["body"].as_str().map(|b| b.split_whitespace().count()).unwrap_or(0),
                "text": plain(c["body"].as_str().unwrap_or("")),
            })
        })
        .collect();

    // What happened, in order.
    let mut events: Vec<(String, &str, String, String)> = Vec::new();
    if let Some(at) = text(&v["createdAt"]) {
        events.push((at.into(), "opened", who(&v["author"]), "Opened the pull request".into()));
    }
    for c in &commits {
        if let Some(at) = c["at"].as_str() {
            events.push((at.into(), "commit", c["author"].as_str().unwrap_or("someone").into(), c["subject"].as_str().unwrap_or("").into()));
        }
    }
    for r in &reviews {
        if let Some(at) = r["at"].as_str() {
            events.push((at.into(), "review", r["author"].as_str().unwrap_or("someone").into(), format!("Review: {}", r["state"].as_str().unwrap_or("commented"))));
        }
    }
    for c in &comment_rows {
        if let Some(at) = c["at"].as_str() {
            events.push((at.into(), "comment", c["author"].as_str().unwrap_or("someone").into(), "Commented".into()));
        }
    }
    if let Some(at) = text(&v["mergedAt"]) {
        events.push((at.into(), "merged", who(&v["mergedBy"]), "Merged".into()));
    } else if let Some(at) = text(&v["closedAt"]) {
        events.push((at.into(), "closed", "someone".into(), "Closed without merging".into()));
    }
    events.sort_by_key(|e| parse_time(&e.0).map(|t| t.timestamp()).unwrap_or(0));
    let mut days: BTreeMap<String, [u64; 4]> = BTreeMap::new();
    for (at, kind, _, _) in &events {
        if let Some(day) = local_day(at) {
            let slot = days.entry(day).or_insert([0; 4]);
            slot[match *kind {
                "commit" => 0,
                "review" => 1,
                "comment" => 2,
                _ => 3,
            }] += 1;
        }
    }

    let body_text: String = v["body"].as_str().unwrap_or("").chars().take(20_000).collect();
    out["body"] = json!(body_text);
    out["closedAt"] = json!(text(&v["closedAt"]));
    out["mergedBy"] = json!(v["mergedBy"].as_object().map(|_| who(&v["mergedBy"])));
    out["head"] = json!(v["headRefOid"].as_str().map(|o| o.chars().take(8).collect::<String>()));
    out["fromFork"] = json!(v["isCrossRepository"].as_bool().unwrap_or(false));
    out["labels"] = json!(list("labels").iter().filter_map(|l| l["name"].as_str().map(str::to_string)).collect::<Vec<_>>());
    // People are logins that open on GitHub; a team is named as text, since its page is not github.com/<slug>.
    let requests = list("reviewRequests");
    let (teams, people): (Vec<&Value>, Vec<&Value>) = requests.iter().partition(|p| p["__typename"].as_str() == Some("Team") || (p["login"].is_null() && p["slug"].is_string()));
    out["reviewRequests"] = json!(people.iter().map(|p| who(p)).collect::<Vec<_>>());
    out["reviewTeams"] = json!(teams.iter().map(|t| text(&t["name"]).or(text(&t["slug"])).unwrap_or("a team").to_string()).collect::<Vec<_>>());
    out["files"] = json!(files);
    out["commits"] = json!(commits);
    out["checkList"] = json!(check_rows);
    out["reviews"] = json!(reviews);
    out["commentList"] = json!(comment_rows);
    out["events"] = json!(events.iter().map(|(at, kind, who, what)| json!({ "at": at, "kind": kind, "who": who, "what": what })).collect::<Vec<_>>());
    out["eventDays"] = json!(days
        .iter()
        .map(|(day, n)| json!({ "day": day, "commits": n[0], "reviews": n[1], "comments": n[2], "other": n[3] }))
        .collect::<Vec<_>>());
    out["available"] = json!(true);
    Ok(out)
}

pub(super) fn get(args: &Value) -> Result<Value> {
    let (slug, number) = id_of(args)?;
    let n = number.to_string();
    match gh(&["pr", "view", &n, "-R", &slug, "--json", VIEW_FIELDS], None, VIEW_TIMEOUT)? {
        Gh::Out(body) => parse_view(&body, &slug, &local_clones()),
        Gh::Missing { reason, fix } => Ok(json!({ "available": false, "reason": reason, "fix": fix, "id": format!("{slug}#{number}"), "repo": slug, "number": number })),
    }
}

// ---------------------------------------------------------------------------------------------
// Changes
// ---------------------------------------------------------------------------------------------

/// A full commit id: SHA-1 or SHA-256.
fn is_commit_id(text: &str) -> bool {
    [40, 64].contains(&text.len()) && text.bytes().all(|b| b.is_ascii_hexdigit())
}

/// Merges the commit the person was shown (`head`), never whatever the branch holds by then: a list can be
/// minutes old, and anyone who can push to the branch could add to it after it was read. GitHub refuses the
/// merge when the head has moved.
pub(super) fn merge(args: &Value) -> Result<Value> {
    let (slug, number) = id_of(args)?;
    let method = util::arg_opt::<String>(args, "method").unwrap_or_else(|| "squash".into());
    let (flag, how) = match method.as_str() {
        "merge" => ("--merge", "a merge commit"),
        "squash" => ("--squash", "its commits squashed into one"),
        "rebase" => ("--rebase", "its commits rebased onto the base branch"),
        other => return Err(anyhow!("{other} is not a way to merge. Use merge, squash or rebase.")),
    };
    let head = util::arg_opt::<String>(args, "head").unwrap_or_default();
    if !is_commit_id(&head) {
        return Err(anyhow!("MacBolt does not know which commit of #{number} you were shown, so it does not merge it. Refresh the page and try again."));
    }
    require_gh()?;
    let steps = [Step::new("gh", &["pr", "merge", &number.to_string(), "-R", &slug, flag, "--match-head-commit", &head])];
    change(
        args,
        &format!("Merges pull request #{number} of {slug} into its base branch with {how}, only if its newest commit is still {}. This publishes the change for everyone and cannot be undone from here.", &head[..8]),
        &steps,
        None,
        true,
        CHANGE_TIMEOUT,
        &format!("Merged #{number}"),
        "Merge did not work",
    )
}

pub(super) fn ready(args: &Value) -> Result<Value> {
    let (slug, number) = id_of(args)?;
    require_gh()?;
    let steps = [Step::new("gh", &["pr", "ready", &number.to_string(), "-R", &slug])];
    change(
        args,
        &format!("Marks draft pull request #{number} of {slug} as ready for review."),
        &steps,
        None,
        // Reviewers are told, so it waits for a yes.
        true,
        CHANGE_TIMEOUT,
        &format!("#{number} is ready for review"),
        "Marking it ready did not work",
    )
}

pub(super) fn checkout(args: &Value) -> Result<Value> {
    let (slug, number) = id_of(args)?;
    require_gh()?;
    let locals = local_clones();
    // Check out in the main checkout; a linked worktree keeps the branch it was made for.
    let Some(local) = locals.get(&slug.to_lowercase()).and_then(|l| l.first()).map(|c| c.path.clone()) else {
        return Err(anyhow!("{slug} is not cloned on this Mac. Clone it first with: gh repo clone {slug}"));
    };
    let local = &local;
    let steps = [Step::new("gh", &["pr", "checkout", &number.to_string()])];
    change(
        args,
        &format!("Switches {} to the branch of pull request #{number}, downloading it if needed. Git stops if that would overwrite uncommitted changes.", util::tilde(local)),
        &steps,
        Some(local),
        false,
        CHANGE_TIMEOUT,
        &format!("Checked out #{number}"),
        "Check out did not work",
    )
}

/// Opens the pull request on GitHub. The address is built here from the checked id, never taken from the page.
pub(super) fn open(args: &Value) -> Result<Value> {
    let (slug, number) = id_of(args)?;
    let view = util::arg_opt::<String>(args, "view").unwrap_or_default();
    let (suffix, what) = match view.as_str() {
        "" | "conversation" => (String::new(), "pull request"),
        "files" => ("/files".to_string(), "changed files of pull request"),
        "checks" => ("/checks".to_string(), "checks of pull request"),
        "user" => (String::new(), "author or reviewer of pull request"),
        "label" => (String::new(), "label of pull request"),
        "commits" => match util::arg_opt::<String>(args, "commit") {
            // One commit of the pull request: the hash comes from GitHub's own answer and is checked again here.
            Some(hash) => {
                if hash.len() < 7 || hash.len() > 40 || !hash.chars().all(|c| c.is_ascii_hexdigit()) {
                    return Err(anyhow!("{hash} is not a commit hash"));
                }
                (format!("/commits/{hash}"), "commit of pull request")
            }
            None => ("/commits".to_string(), "commits of pull request"),
        },
        other => return Err(anyhow!("{other} is not a part of a pull request MacBolt can open")),
    };
    // A person or a label of the pull request: pages beside it, not under it.
    let url = match view.as_str() {
        "user" => {
            let login: String = util::arg(args, "user")?;
            // A bot shows up as "app/<name>"; its page is github.com/apps/<name>.
            let (prefix, name) = match login.strip_prefix("app/") {
                Some(name) => ("apps/", name),
                None => ("", login.as_str()),
            };
            if name.is_empty() || name.len() > 39 || !name.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
                return Err(anyhow!("{login:?} is not a GitHub login"));
            }
            format!("https://github.com/{prefix}{name}")
        }
        "label" => {
            let label: String = util::arg(args, "label")?;
            if label.trim().is_empty() || label.len() > 100 || label.chars().any(char::is_control) {
                return Err(anyhow!("{label:?} is not a label"));
            }
            format!("https://github.com/{slug}/labels/{}", url_encode(&label))
        }
        _ => format!("{}{suffix}", web_url(&slug, number)),
    };
    let steps = [Step::new("open", &[&url])];
    let preview = preview_of(&format!("Opens the {what} #{number} of {slug} on GitHub in your browser."), &steps, None, false);
    if let Some(v) = util::guard(args, &preview) {
        return Ok(v);
    }
    let out = util::open_with(&url, None)?;
    Ok(util::done(&format!("Opened #{number}"), Some(&out)))
}

/// Opens the log of one check. The page names the check; the address comes from GitHub.
pub(super) fn open_check(args: &Value) -> Result<Value> {
    let (slug, number) = id_of(args)?;
    let name: String = util::arg(args, "name")?;
    if name.trim().is_empty() || name.len() > 300 {
        return Err(anyhow!("not a check name"));
    }
    let lookup = Step::new("gh", &["pr", "view", &number.to_string(), "-R", &slug, "--json", "statusCheckRollup"]);
    let preview = util::Preview {
        effect: format!("Looks up the check \u{201c}{name}\u{201d} on pull request #{number} of {slug} and opens its log in your browser."),
        command: format!("{} && open <the address GitHub gives for that check>", lookup.line()),
        cwd: None,
        destructive: false,
    };
    if let Some(v) = util::guard(args, &preview) {
        return Ok(v);
    }
    let body = match gh(&["pr", "view", &number.to_string(), "-R", &slug, "--json", "statusCheckRollup"], None, VIEW_TIMEOUT)? {
        Gh::Out(body) => body,
        Gh::Missing { reason, fix } => return Err(anyhow!("{reason}. Run: {fix}")),
    };
    let v: Value = serde_json::from_str(&body).map_err(|_| anyhow!("GitHub's answer was not JSON"))?;
    let link = checks_from_rollup(&v["statusCheckRollup"])
        .1
        .iter()
        .find(|c| c["name"].as_str() == Some(name.as_str()))
        .and_then(|c| c["link"].as_str().map(str::to_string))
        .unwrap_or_else(|| format!("{}/checks", web_url(&slug, number)));
    let out = util::open_with(&link, None)?;
    Ok(util::done(&format!("Opened {name}"), Some(&out)))
}

/// Opens a terminal on the one command that makes GitHub available: install `gh`, or sign it in.
pub(super) fn setup(args: &Value) -> Result<Value> {
    let command = if util::has_tool("gh") { "gh auth login" } else { "brew install gh" };
    let home = util::home();
    let preview = util::terminal_preview(&home, Some(command));
    if let Some(v) = util::guard(args, &preview) {
        return Ok(v);
    }
    let out = util::open_in_terminal(&home, Some(command), "GitHub")?;
    Ok(util::done("Opened a terminal to set up GitHub", Some(&out)))
}

// ---------------------------------------------------------------------------------------------
// The difference a pull request makes, and the search behind a list
// ---------------------------------------------------------------------------------------------

/// Reads a path git wrote in C quotes (`"caf\303\251.txt"`): the escapes `\\`, `\"`, `\n`, `\t` and so on,
/// and `\NNN` octal bytes. Returns the text between the quotes and what follows the closing quote.
fn unquote_c(text: &str) -> Option<(String, &str)> {
    let inner = text.strip_prefix('"')?;
    let bytes = inner.as_bytes();
    let mut out: Vec<u8> = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'"' => return Some((String::from_utf8_lossy(&out).into_owned(), &inner[i + 1..])),
            b'\\' => {
                i += 1;
                let c = *bytes.get(i)?;
                if c.is_ascii_digit() {
                    let end = (i + 3).min(bytes.len());
                    let digits = &inner[i..end];
                    let digits = &digits[..digits.bytes().take_while(u8::is_ascii_digit).count()];
                    out.push(u8::from_str_radix(digits, 8).ok()?);
                    i += digits.len();
                    continue;
                }
                out.push(match c {
                    b'a' => 7,
                    b'b' => 8,
                    b't' => b'\t',
                    b'n' => b'\n',
                    b'v' => 11,
                    b'f' => 12,
                    b'r' => b'\r',
                    other => other,
                });
            }
            b => out.push(b),
        }
        i += 1;
    }
    None
}

/// The new path (`b/...`) in the rest of a `diff --git` header. Either path may be in C quotes when it
/// holds characters git does not print bare.
pub(super) fn header_path(rest: &str) -> String {
    let rest = rest.trim_end();
    let b_side = if rest.starts_with('"') {
        // The old path is quoted: whatever follows it is the new one.
        unquote_c(rest).map(|(_, after)| after.trim_start()).unwrap_or("")
    } else if rest.ends_with('"') {
        // Only the new path is quoted: it starts at the last ` "b/`.
        rest.rfind(" \"b/").map(|i| &rest[i + 1..]).unwrap_or("")
    } else {
        rest.rsplit_once(" b/").map(|(_, b)| b).unwrap_or("")
    };
    let path = match unquote_c(b_side) {
        Some((unquoted, _)) => unquoted,
        None => b_side.to_string(),
    };
    path.strip_prefix("b/").map(str::to_string).unwrap_or(path)
}

/// Splits a unified diff into (path, section) pairs at each `diff --git a/x b/y` header. The path is
/// the new one (`b/`), so a renamed file is found under the name it has now.
pub(super) fn split_patch(text: &str) -> Vec<(String, String)> {
    let mut out: Vec<(String, String)> = Vec::new();
    for line in text.split_inclusive('\n') {
        if let Some(rest) = line.strip_prefix("diff --git ") {
            let path = header_path(rest);
            out.push((path, line.to_string()));
        } else if let Some((_, section)) = out.last_mut() {
            section.push_str(line);
        }
    }
    out
}

/// The part of a pull request's diff the page asked for: one file, or every file whose contents may be shown.
pub(super) fn pick_diff(text: &str, path: Option<&str>, command: &str) -> Value {
    let sections = split_patch(text);
    if let Some(rel) = path {
        let mut out = json!({ "path": rel, "command": command });
        if git::is_sensitive(rel) {
            out["withheld"] = json!(true);
            out["note"] = json!("This looks like a file that holds keys or passwords, so MacBolt does not show its contents.");
            return out;
        }
        match sections.iter().find(|(p, _)| p == rel) {
            Some((_, section)) => {
                let (patch, truncated) = git::cap(section.clone());
                out["patch"] = json!(patch);
                out["truncated"] = json!(truncated);
            }
            None => {
                out["patch"] = json!("");
                out["truncated"] = json!(false);
                out["note"] = json!("GitHub's diff of this pull request does not include this file. Very large pull requests are cut short by GitHub.");
            }
        }
        return out;
    }
    let withheld = sections.iter().filter(|(p, _)| git::is_sensitive(p)).count();
    let shown: Vec<&str> = sections.iter().filter(|(p, _)| !git::is_sensitive(p)).map(|(_, s)| s.as_str()).collect();
    let (patch, truncated) = git::cap(shown.concat());
    json!({
        "path": null,
        "command": command,
        "patch": patch,
        "truncated": truncated,
        "files": shown.len(),
        "note": if withheld > 0 { json!(format!("{withheld} file(s) that look like they hold keys or passwords are left out.")) } else { Value::Null },
    })
}

/// `pulls.diff {id, path?}`: what the pull request changes, as GitHub has it. One file when `path` is given.
pub(super) fn diff(args: &Value) -> Result<Value> {
    let (slug, number) = id_of(args)?;
    let path = match util::arg_opt::<String>(args, "path") {
        Some(p) => Some(git::safe_rel(p.trim_end_matches('/'))?),
        None => None,
    };
    let n = number.to_string();
    let command = format!("gh pr diff {n} -R {slug}");
    match gh(&["pr", "diff", &n, "-R", &slug], None, VIEW_TIMEOUT)? {
        Gh::Out(body) => Ok(pick_diff(&body, path.as_deref(), &command)),
        Gh::Missing { reason, fix } => Ok(json!({ "available": false, "reason": reason, "fix": fix, "path": path, "command": command, "patch": "" })),
    }
}

/// The search GitHub is asked for one list, in words and as the exact `gh` call behind it.
fn list_words(group: &str, since: &str) -> Result<(&'static str, String)> {
    let (what, q) = match group {
        "yours" => ("your open pull requests", "is:pr is:open author:@me archived:false sort:updated-desc".to_string()),
        "review" => ("the pull requests waiting for your review", "is:pr is:open review-requested:@me archived:false sort:updated-desc".to_string()),
        "merged" => ("your pull requests merged in the last two weeks", format!("is:pr is:merged author:@me merged:>={since} sort:updated-desc")),
        other => return Err(anyhow!("{other} is not a list of pull requests. Use yours, review or merged.")),
    };
    Ok((what, q))
}

/// `pulls.refresh {group}`: asks GitHub again for one list, whatever MacBolt has kept. A change like any
/// other: previewed, never destructive. The answer says when the kept list had to be shown instead.
pub(super) fn refresh(args: &Value) -> Result<Value> {
    let group: String = util::arg(args, "group")?;
    let (_, since) = merged_since();
    let (what, q) = list_words(&group, &since)?;
    let n = PAGE.to_string();
    let open = (group != "merged").to_string();
    let preview = util::Preview {
        effect: format!("Asks GitHub again for {what} and replaces the list MacBolt kept."),
        command: util::shell_line("gh", &["api", "graphql", "-f", "query=<the search MacBolt uses>", "-f", &format!("q={q}"), "-F", &format!("n={n}"), "-F", &format!("open={open}")]),
        cwd: None,
        destructive: false,
    };
    if let Some(v) = util::guard(args, &preview) {
        return Ok(v);
    }
    let answer = list(&json!({ "group": group, "refresh": true }))?;
    if answer["available"] == false {
        let reason = answer["reason"].as_str().unwrap_or("GitHub is not available");
        let fix = answer["fix"].as_str().unwrap_or("gh auth login");
        return Ok(json!({ "done": true, "ok": false, "message": format!("{reason}. Run: {fix}") }));
    }
    if answer["stale"] == true {
        return Ok(json!({ "done": true, "ok": false, "message": answer["note"].as_str().unwrap_or("GitHub could not be reached; the kept list is shown") }));
    }
    let count = answer[&group].as_array().map(Vec::len).unwrap_or(0);
    let total = answer["totals"][&group].as_u64().unwrap_or(count as u64);
    let message = if total as usize > count { format!("Read {count} of {total} {what} from GitHub") } else { format!("Read {count} {what} from GitHub") };
    Ok(json!({ "done": true, "ok": true, "message": message }))
}

/// Percent-encodes a search for a GitHub address. Letters, digits, `-`, `.`, `_` and `~` stay as they are.
pub(super) fn url_encode(text: &str) -> String {
    let mut out = String::with_capacity(text.len() * 2);
    for b in text.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'.' | b'_' | b'~' => out.push(b as char),
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

/// The GitHub search behind one list, as the search page would show it.
pub(super) fn search_url(group: &str, since: &str) -> Result<String> {
    let (_, q) = list_words(group, since)?;
    Ok(format!("https://github.com/pulls?q={}", url_encode(&q)))
}

/// `pulls.openSearch {group}`: opens the whole list on GitHub, for the rows beyond the page MacBolt reads.
pub(super) fn open_search(args: &Value) -> Result<Value> {
    let group: String = util::arg(args, "group")?;
    let (_, since) = merged_since();
    let url = search_url(&group, &since)?;
    let steps = [Step::new("open", &[&url])];
    let (what, _) = list_words(&group, &since)?;
    let preview = preview_of(&format!("Opens the GitHub search for {what} in your browser."), &steps, None, false);
    if let Some(v) = util::guard(args, &preview) {
        return Ok(v);
    }
    let out = util::open_with(&url, None)?;
    Ok(util::done("Opened the search on GitHub", Some(&out)))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn locals() -> Clones {
        let mut m: Clones = HashMap::new();
        m.insert(
            "example-owner/demo".to_string(),
            vec![
                Clone { path: PathBuf::from("/code/demo"), branch: Some("main".into()), linked: false, head_file: Some(PathBuf::from("/code/demo/.git/HEAD")) },
                Clone { path: PathBuf::from("/code/demo.worktrees/other"), branch: Some("feat/other".into()), linked: true, head_file: None },
            ],
        );
        m
    }

    #[test]
    fn when_github_cannot_be_reached_the_kept_list_is_shown_with_its_age() {
        let _lock = util::test_lock();
        let tmp = tempfile::tempdir().unwrap();
        let old = std::env::var("BOLT_DATA_DIR").ok();
        std::env::set_var("BOLT_DATA_DIR", tmp.path());
        let restore = |old: Option<String>| match old {
            Some(v) => std::env::set_var("BOLT_DATA_DIR", v),
            None => std::env::remove_var("BOLT_DATA_DIR"),
        };
        let down = |_: &Value| -> Result<Value> { Err(anyhow!("GitHub did not answer: could not resolve host api.github.com")) };
        let args = json!({ "group": "yours" });

        // Nothing kept yet: the error stands.
        assert!(list_with(&args, down).is_err());

        // A list kept two hours ago, past the five minutes it is normally served for.
        let kept = json!({ "available": true, "yours": [{ "id": "o/r#1", "title": "Fix" }], "totals": { "yours": 1 }, "errors": [] });
        let two_hours_ago = (Local::now() - Duration::hours(2)).to_rfc3339_opts(chrono::SecondsFormat::Secs, true);
        let file = tmp.path().join("cache/pulls-yours.json");
        util::write_private(&file, serde_json::to_string(&json!({ "savedAt": two_hours_ago, "data": kept })).unwrap().as_bytes()).unwrap();

        let v = list_with(&args, down).unwrap();
        assert_eq!(v["available"], true);
        assert_eq!(v["yours"][0]["id"], "o/r#1");
        assert_eq!(v["stale"], true);
        assert_eq!(v["note"], "Showing the list from 2 hours ago; GitHub could not be reached: could not resolve host api.github.com");
        assert!(v["cachedAt"].is_string());
        // An asked-for refresh that fails falls back the same way, and the kept copy keeps its own date.
        assert_eq!(list_with(&json!({ "group": "yours", "refresh": true }), down).unwrap()["stale"], true);
        let on_disk: Value = util::read_json(&file).unwrap();
        assert_eq!(on_disk["savedAt"], two_hours_ago);

        // Signed out is a state the fetch answers with, not an error: it is shown as it is.
        let signed_out = |_: &Value| -> Result<Value> { Ok(missing("gh is not signed in to GitHub", "gh auth login")) };
        let v = list_with(&json!({ "group": "yours", "refresh": true }), signed_out).unwrap();
        assert_eq!(v["available"], false);
        assert!(v.get("note").is_none());

        assert_eq!(age_words(90), "1 minute");
        assert_eq!(age_words(3 * 86_400 + 5), "3 days");
        restore(old);
    }

    #[test]
    fn a_pull_request_points_at_the_checkout_that_has_its_branch() {
        let l = locals();
        assert_eq!(local_for(&l, "Example-Owner/Demo", Some("feat/other")).unwrap().path, PathBuf::from("/code/demo.worktrees/other"));
        assert_eq!(local_for(&l, "example-owner/demo", Some("feat/unknown")).unwrap().path, PathBuf::from("/code/demo"));
        assert_eq!(local_for(&l, "example-owner/demo", None).unwrap().path, PathBuf::from("/code/demo"));
        assert!(local_for(&l, "someone/else", Some("main")).is_none());
    }

    #[test]
    fn ids_from_the_page_are_checked() {
        assert_eq!(parse_id("klappe-pm/design.system#92").unwrap(), ("klappe-pm/design.system".to_string(), 92));
        for bad in ["", "repo#1", "a/b", "a/b#", "a/b#x", "a/b#1 --admin", "-R/x#1", "a/b/c#1", "a/b#1\n2"] {
            assert!(parse_id(bad).is_err(), "{bad:?} should be refused");
        }
    }

    #[test]
    fn the_repository_list_becomes_a_lookup_by_name() {
        let v = parse_repo_list(r#"[{"nameWithOwner":"Example-Owner/Demo","visibility":"PRIVATE","isArchived":false},{"nameWithOwner":"example-owner/site","visibility":"PUBLIC","isArchived":true}]"#).unwrap();
        assert_eq!(v["example-owner/demo"]["visibility"], "private");
        assert_eq!(v["example-owner/site"]["archived"], true);
        assert!(parse_repo_list("nope").is_err());
    }

    #[test]
    fn check_results_fall_into_four_groups() {
        assert_eq!(run_bucket("COMPLETED", "SUCCESS"), "pass");
        assert_eq!(run_bucket("COMPLETED", "SKIPPED"), "skipped");
        assert_eq!(run_bucket("COMPLETED", "TIMED_OUT"), "fail");
        assert_eq!(run_bucket("IN_PROGRESS", ""), "pending");
        assert_eq!(run_bucket("QUEUED", ""), "pending");
        assert_eq!(status_bucket("ERROR"), "fail");
        assert_eq!(status_bucket("EXPECTED"), "pending");
    }

    #[test]
    fn search_answers_become_rows_with_counts_and_the_local_folder() {
        let body = json!({ "data": { "viewer": { "login": "someone" }, "search": { "issueCount": 7, "nodes": [
            {
                "number": 12, "title": "Add the thing", "state": "OPEN", "isDraft": true,
                "updatedAt": "2026-12-24T20:55:21Z", "createdAt": "2026-12-23T08:00:00Z", "mergedAt": null,
                "headRefName": "feat/thing", "baseRefName": "main", "additions": 40, "deletions": 2, "changedFiles": 3,
                "reviewDecision": "APPROVED", "mergeable": "CONFLICTING", "author": { "login": "someone" },
                "repository": { "nameWithOwner": "Example-Owner/demo" }, "comments": { "totalCount": 4 },
                "commits": { "nodes": [ { "commit": { "statusCheckRollup": { "contexts": {
                    "checkRunCountsByState": [ { "state": "SUCCESS", "count": 3 }, { "state": "FAILURE", "count": 1 }, { "state": "IN_PROGRESS", "count": 2 }, { "state": "SKIPPED", "count": 1 } ],
                    "statusContextCountsByState": [ { "state": "SUCCESS", "count": 1 }, { "state": "PENDING", "count": 0 } ]
                } } } } ] }
            },
            {},
            {
                "number": 13, "title": "No checks", "state": "MERGED", "isDraft": false, "mergedAt": "2026-12-24T10:00:00Z",
                "reviewDecision": null, "author": null, "repository": { "nameWithOwner": "other/place" },
                "comments": { "totalCount": 0 }, "commits": { "nodes": [ { "commit": { "statusCheckRollup": null } } ] }
            }
        ] } } })
        .to_string();
        let found = parse_search(&body, &locals()).unwrap();
        assert_eq!(found.total, 7);
        assert_eq!(found.login.as_deref(), Some("someone"));
        assert_eq!(found.rows.len(), 2);
        let a = &found.rows[0];
        assert_eq!(a["id"], "Example-Owner/demo#12");
        assert_eq!(a["checks"], json!({ "pass": 4, "fail": 1, "pending": 2, "skipped": 1, "total": 8, "state": "fail" }));
        assert_eq!(a["review"], "approved");
        assert_eq!(a["mergeable"], "conflicting");
        assert_eq!(a["draft"], true);
        assert_eq!(a["comments"], 4);
        assert_eq!(a["project"], "/code/demo");
        assert_eq!(a["projectName"], "demo");
        assert_eq!(a["url"], "https://github.com/Example-Owner/demo/pull/12");
        let b = &found.rows[1];
        assert_eq!(b["state"], "merged");
        assert_eq!(b["checks"]["state"], "none");
        assert!(b["project"].is_null());
        assert!(b["review"].is_null());
    }

    #[test]
    fn a_repository_list_reads_the_merge_state_comments_and_the_branch_that_is_out() {
        let body = json!([
            { "number": 4, "title": "Fix", "state": "OPEN", "isDraft": false, "headRefName": "feat/x", "headRefOid": "0123456789abcdef0123456789abcdef01234567", "baseRefName": "main",
              "reviewDecision": "APPROVED", "mergeable": "MERGEABLE", "mergeStateStatus": "BLOCKED", "autoMergeRequest": { "mergeMethod": "SQUASH" },
              "comments": [ { "body": "a" }, { "body": "b" } ], "author": { "login": "someone" }, "statusCheckRollup": [],
              "reviewRequests": [ { "__typename": "User", "login": "me" } ] },
            { "number": 5, "title": "Theirs", "state": "OPEN", "isDraft": false, "headRefName": "feat/y", "baseRefName": "main",
              "reviewDecision": null, "mergeable": "MERGEABLE", "mergeStateStatus": "CLEAN", "comments": [], "author": { "login": "colleague" },
              "statusCheckRollup": [], "reviewRequests": [] }
        ])
        .to_string();
        let head = Path::new("/code/demo/.git/HEAD");
        let rows = parse_pr_list(&body, "Example-Owner/demo", Path::new("/code/demo"), Some("feat/x"), Some(head), Some("me")).unwrap();
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0]["mergeState"], "blocked");
        assert_eq!(rows[0]["autoMerge"], "squash");
        assert_eq!(rows[0]["headOid"], "0123456789abcdef0123456789abcdef01234567");
        assert!(SEARCH_QUERY.contains(" headRefOid ") && VIEW_FIELDS.contains(",headRefOid,"));
        assert_eq!(rows[0]["comments"], 2);
        assert_eq!(rows[0]["checkedOut"], true);
        assert_eq!(rows[0]["project"], "/code/demo");
        assert_eq!(rows[0]["headFile"], "/code/demo/.git/HEAD");
        // Whose review is wanted is read against the signed-in login; a colleague's clean pull request is not "yours".
        assert_eq!(rows[0]["reviewRequested"], true);
        assert_eq!(rows[1]["reviewRequested"], false);
        assert_eq!(rows[1]["author"], "colleague");
        let rows = parse_pr_list(&body, "Example-Owner/demo", Path::new("/code/demo"), Some("main"), None, None).unwrap();
        assert_eq!(rows[0]["checkedOut"], false);
        assert!(rows[0]["headFile"].is_null());
        assert_eq!(rows[0]["reviewRequested"], false);
    }

    #[test]
    fn a_pull_request_diff_is_split_by_file_and_key_files_stay_out() {
        let text = "diff --git a/src/a.rs b/src/a.rs\n--- a/src/a.rs\n+++ b/src/a.rs\n@@ -1 +1 @@\n-old\n+new\ndiff --git a/.env b/.env\n+KEY=value\ndiff --git a/old.rs b/new.rs\nrename from old.rs\nrename to new.rs\n";
        let parts = split_patch(text);
        assert_eq!(parts.iter().map(|(p, _)| p.as_str()).collect::<Vec<_>>(), vec!["src/a.rs", ".env", "new.rs"]);
        // A path git quotes (non-ASCII, a quote or a backslash) is read back, so a key file in such a folder stays out too.
        assert_eq!(header_path(r#""a/caf\303\251/.env" "b/caf\303\251/.env""#), "café/.env");
        assert_eq!(header_path(r#"a/plain.txt "b/with \"quote\".txt""#), "with \"quote\".txt");
        assert_eq!(header_path(r#""a/tab\there" b/plain.txt"#), "plain.txt");
        assert_eq!(header_path("a/my file.txt b/my file.txt"), "my file.txt");
        let quoted = "diff --git \"a/caf\\303\\251/.env\" \"b/caf\\303\\251/.env\"\n+KEY=value\n";
        assert_eq!(split_patch(quoted)[0].0, "café/.env");
        assert_eq!(pick_diff(quoted, None, "c")["files"], 0);
        assert!(!pick_diff(quoted, None, "c")["patch"].as_str().unwrap().contains("KEY=value"));
        let one = pick_diff(text, Some("src/a.rs"), "gh pr diff 1 -R o/r");
        assert!(one["patch"].as_str().unwrap().starts_with("diff --git a/src/a.rs"));
        assert!(!one["patch"].as_str().unwrap().contains(".env"));
        assert_eq!(one["command"], "gh pr diff 1 -R o/r");
        assert_eq!(pick_diff(text, Some(".env"), "c")["withheld"], true);
        assert_eq!(pick_diff(text, Some("missing.rs"), "c")["patch"], "");
        let whole = pick_diff(text, None, "c");
        assert_eq!(whole["files"], 2);
        assert!(!whole["patch"].as_str().unwrap().contains("KEY=value"));
        assert!(whole["note"].as_str().unwrap().contains("1 file(s)"));
    }

    #[test]
    fn the_merged_list_and_the_chart_cover_the_same_local_days() {
        use chrono::{NaiveDate, TimeZone};
        let today = NaiveDate::from_ymd_opt(2027, 3, 20).unwrap();
        let days = merged_window(today);
        assert_eq!(days.len() as i64, MERGED_DAYS);
        // MERGED_DAYS days ending today, not one more: the list's `merged:>=` starts at the chart's first bar.
        assert_eq!(days[0].0, "2027-03-07");
        assert_eq!(days.last().unwrap().0, "2027-03-20");
        for (day, from, to) in &days {
            // Each day carries its own offset, so a daylight-saving change inside the window moves no day.
            let d = NaiveDate::parse_from_str(day, "%Y-%m-%d").unwrap();
            let midnight = Local.from_local_datetime(&d.and_hms_opt(0, 0, 0).unwrap()).earliest().unwrap();
            assert_eq!(from, &midnight.format("%Y-%m-%dT%H:%M:%S%:z").to_string());
            assert!(from.starts_with(&format!("{day}T00:00:00")) && to.starts_with(&format!("{day}T23:59:59")), "{from} {to}");
            assert!(DateTime::parse_from_rfc3339(from).is_ok() && DateTime::parse_from_rfc3339(to).is_ok());
        }
        let (since_day, since) = merged_since();
        assert!(since.starts_with(&format!("{since_day}T00:00:00")), "{since}");
    }

    #[test]
    fn merged_rows_come_newest_merge_first() {
        let mut rows = vec![
            json!({ "id": "a", "mergedAt": "2026-12-24T15:00:30-07:00" }),
            json!({ "id": "b", "mergedAt": "2026-12-24T20:00:00Z" }),
            json!({ "id": "c", "mergedAt": null }),
            json!({ "id": "d", "mergedAt": "2026-12-23T08:00:00Z" }),
        ];
        by_merged_desc(&mut rows);
        let ids: Vec<&str> = rows.iter().map(|r| r["id"].as_str().unwrap()).collect();
        assert_eq!(ids, ["a", "b", "d", "c"]);
    }

    #[test]
    fn the_search_behind_a_list_and_one_commit_open_on_github() {
        assert_eq!(url_encode("is:pr author:@me merged:>=2026-12-10"), "is%3Apr%20author%3A%40me%20merged%3A%3E%3D2026-12-10");
        assert_eq!(search_url("yours", "x").unwrap(), "https://github.com/pulls?q=is%3Apr%20is%3Aopen%20author%3A%40me%20archived%3Afalse%20sort%3Aupdated-desc");
        assert!(search_url("merged", "2026-12-10").unwrap().contains("merged%3A%3E%3D2026-12-10"));
        assert!(search_url("all", "x").is_err());
        let v = open_search(&json!({ "group": "review" })).unwrap();
        assert_eq!(v["preview"]["destructive"], false);
        let command = v["preview"]["command"].as_str().unwrap();
        assert!(command.starts_with("open ") && command.contains("review-requested%3A%40me"), "{command}");
        assert!(v.get("done").is_none());
        assert!(open_search(&json!({ "group": "nope" })).is_err());
        // One commit of a pull request: the hash is checked before it becomes part of an address.
        let o = open(&json!({ "id": "example-owner/demo#12", "view": "commits", "commit": "0123abcd" })).unwrap();
        assert_eq!(o["preview"]["command"], "open https://github.com/example-owner/demo/pull/12/commits/0123abcd");
        assert!(open(&json!({ "id": "example-owner/demo#12", "view": "commits", "commit": "../x" })).is_err());
        let u = open(&json!({ "id": "example-owner/demo#12", "view": "user", "user": "some-one" })).unwrap();
        assert_eq!(u["preview"]["command"], "open https://github.com/some-one");
        // A bot's login is "app/<name>"; its page is under /apps. Anything else with a slash is refused.
        let bot = open(&json!({ "id": "example-owner/demo#12", "view": "user", "user": "app/dependabot" })).unwrap();
        assert_eq!(bot["preview"]["command"], "open https://github.com/apps/dependabot");
        assert!(open(&json!({ "id": "example-owner/demo#12", "view": "user", "user": "a/b" })).is_err());
        assert!(open(&json!({ "id": "example-owner/demo#12", "view": "user", "user": "app/" })).is_err());
        assert!(open(&json!({ "id": "example-owner/demo#12", "view": "user", "user": "app/x/y" })).is_err());
        let l = open(&json!({ "id": "example-owner/demo#12", "view": "label", "label": "good first issue" })).unwrap();
        assert_eq!(l["preview"]["command"], "open https://github.com/example-owner/demo/labels/good%20first%20issue");
        // A path from the page stays inside the repository, before GitHub is asked anything.
        assert!(diff(&json!({ "id": "example-owner/demo#12", "path": "../x" })).is_err());
    }

    #[test]
    fn asking_github_again_is_a_previewed_change_that_never_destroys() {
        let v = refresh(&json!({ "group": "yours" })).unwrap();
        assert_eq!(v["preview"]["destructive"], false);
        assert!(v.get("done").is_none());
        let command = v["preview"]["command"].as_str().unwrap();
        assert!(command.starts_with("gh api graphql") && command.contains("author:@me") && command.contains("open=true"), "{command}");
        assert!(v["preview"]["effect"].as_str().unwrap().contains("your open pull requests"));
        let m = refresh(&json!({ "group": "merged" })).unwrap();
        assert!(m["preview"]["command"].as_str().unwrap().contains("open=false"));
        assert!(refresh(&json!({ "group": "nope" })).is_err());
        assert!(refresh(&json!({})).is_err());
    }

    #[test]
    fn a_comment_becomes_one_plain_line() {
        assert_eq!(plain("[vc]: #abc:def\n<!-- hidden -->\n## The latest\n| Name | Status |\n| :-- | :-- |\n| **web** | [Ready](https://example.com/x) |"), "The latest Name Status web Ready");
        assert_eq!(plain(&"word ".repeat(200)).chars().count(), 401);
        assert_eq!(plain(""), "");
    }

    #[test]
    fn merges_are_counted_per_day() {
        let days = vec![("2026-12-23".to_string(), "2026-12-23T00:00:00-07:00".to_string(), "2026-12-23T23:59:59-07:00".to_string()), ("2026-12-24".into(), "a".into(), "b".into())];
        assert!(merged_days_query(&days).contains("d0:search(query:\"is:pr is:merged author:@me merged:2026-12-23T00:00:00-07:00..2026-12-23T23:59:59-07:00\""));
        let got = parse_merged_days(r#"{"data":{"d0":{"issueCount":4},"d1":{"issueCount":0}}}"#, &days).unwrap();
        assert_eq!(got, vec![json!({ "day": "2026-12-23", "merged": 4 }), json!({ "day": "2026-12-24", "merged": 0 })]);
        assert!(parse_merged_days(r#"{"data":{"d0":{"issueCount":4}}}"#, &days).is_none());
    }

    #[test]
    fn a_failed_search_is_an_error_and_signed_out_is_a_state() {
        let body = json!({ "data": { "search": null }, "errors": [ { "message": "Something went wrong" } ] }).to_string();
        assert!(parse_search(&body, &locals()).is_err());
        assert!(parse_search("<html>502</html>", &locals()).is_err());
        assert!(matches!(failure("To get started with GitHub CLI, please run:  gh auth login").unwrap(), Gh::Missing { .. }));
        assert!(matches!(failure("gh: Bad credentials (HTTP 401)").unwrap(), Gh::Missing { .. }));
        assert!(failure("gh: HTTP 502").is_err());
    }

    #[test]
    fn a_pull_request_view_becomes_checks_files_reviews_and_a_timeline() {
        let body = json!({
            "number": 12, "title": "Add the thing", "state": "OPEN", "isDraft": false, "body": "Why and how.",
            "author": { "login": "someone" }, "createdAt": "2026-12-22T09:00:00Z", "updatedAt": "2026-12-24T09:00:00Z",
            "mergedAt": null, "closedAt": null, "mergedBy": null, "headRefName": "feat/thing", "baseRefName": "main",
            "headRefOid": "0123456789abcdef0123", "additions": 40, "deletions": 2, "changedFiles": 1,
            "files": [ { "path": "src/a.rs", "additions": 40, "deletions": 2, "changeType": "MODIFIED" } ],
            "commits": [ { "oid": "0123456789abcdef0123", "messageHeadline": "feat: thing", "committedDate": "2026-12-22T08:59:00Z",
                           "authors": [ { "login": "someone", "name": "Some One", "email": "hidden@example.com" } ] } ],
            "statusCheckRollup": [
                { "__typename": "CheckRun", "name": "build", "workflowName": "ci", "status": "COMPLETED", "conclusion": "SUCCESS",
                  "startedAt": "2026-12-22T09:00:10Z", "completedAt": "2026-12-22T09:01:40Z", "detailsUrl": "https://github.com/example-owner/demo/actions/runs/1" },
                { "__typename": "CheckRun", "name": "lint", "workflowName": "ci", "status": "QUEUED", "conclusion": "",
                  "startedAt": "2026-12-22T09:00:10Z", "completedAt": "0001-01-01T00:00:00Z", "detailsUrl": "" },
                { "__typename": "StatusContext", "context": "Deploy", "state": "FAILURE", "startedAt": "2026-12-22T09:02:00Z", "targetUrl": "https://example.com/d/1" }
            ],
            "reviews": [ { "author": { "login": "reviewer" }, "state": "CHANGES_REQUESTED", "submittedAt": "2026-12-23T12:00:00Z", "body": "Please fix this" } ],
            "reviewRequests": [ { "__typename": "User", "login": "second" }, { "__typename": "Team", "name": "Core", "slug": "core" } ],
            "reviewDecision": "CHANGES_REQUESTED", "mergeable": "MERGEABLE", "mergeStateStatus": "BLOCKED",
            "comments": [ { "author": { "login": "bot" }, "createdAt": "2026-12-22T09:05:00Z", "body": "one two three" } ],
            "labels": [ { "name": "feature" } ], "autoMergeRequest": { "mergeMethod": "SQUASH" }, "isCrossRepository": false
        })
        .to_string();
        let v = parse_view(&body, "example-owner/demo", &locals()).unwrap();
        assert_eq!(v["id"], "example-owner/demo#12");
        assert_eq!(v["checks"], json!({ "pass": 1, "fail": 1, "pending": 1, "skipped": 0, "total": 3, "state": "fail" }));
        assert_eq!(v["checkList"][0]["seconds"], 90);
        assert_eq!(v["checkList"][0]["link"], "https://github.com/example-owner/demo/actions/runs/1");
        assert!(v["checkList"][1]["completedAt"].is_null());
        assert!(v["checkList"][1]["link"].is_null());
        assert_eq!(v["checkList"][2]["name"], "Deploy");
        assert_eq!(v["checkList"][2]["state"], "fail");
        assert_eq!(v["files"][0]["change"], "modified");
        assert_eq!(v["commits"][0]["hash"], "01234567");
        assert_eq!(v["commits"][0]["author"], "someone");
        assert_eq!(v["reviews"][0]["state"], "changes requested");
        // A person is a login that opens on GitHub; a team is named apart, since github.com/<slug> is not its page.
        assert_eq!(v["reviewRequests"], json!(["second"]));
        assert_eq!(v["reviewTeams"], json!(["Core"]));
        assert_eq!(v["headFile"], "/code/demo/.git/HEAD");
        assert_eq!(v["comments"], 1);
        assert_eq!(v["commentList"][0]["words"], 3);
        assert_eq!(v["commentList"][0]["text"], "one two three");
        assert_eq!(v["reviews"][0]["text"], "Please fix this");
        assert_eq!(v["autoMerge"], "squash");
        assert_eq!(v["mergeState"], "blocked");
        assert_eq!(v["checkedOut"], false);
        assert_eq!(v["project"], "/code/demo");
        let kinds: Vec<&str> = v["events"].as_array().unwrap().iter().map(|e| e["kind"].as_str().unwrap()).collect();
        assert_eq!(kinds, ["commit", "opened", "comment", "review"]);
        let days = v["eventDays"].as_array().unwrap();
        assert_eq!(days.iter().map(|d| d["commits"].as_u64().unwrap() + d["reviews"].as_u64().unwrap() + d["comments"].as_u64().unwrap() + d["other"].as_u64().unwrap()).sum::<u64>(), 4);
        // The author's email address never reaches the page.
        assert!(!v.to_string().contains("hidden@example.com"));
    }

    /// Only previews are asked for here (no `confirm`), so nothing can reach GitHub or a browser
    /// whatever another test does to the environment.
    #[test]
    fn merging_asks_first_and_every_change_is_previewed_exactly() {
        let id = "example-owner/demo#12";
        let head = "0123456789abcdef0123456789abcdef01234567";
        // Without the commit that was shown there is nothing safe to merge.
        for bad in [json!(null), json!(""), json!("01234567"), json!("--admin"), json!(format!("{} --admin", &head[..32]))] {
            let err = merge(&json!({ "id": id, "method": "squash", "head": bad, "confirm": false })).unwrap_err().to_string();
            assert!(err.contains("which commit"), "{err}");
        }
        if !util::has_tool("gh") {
            assert!(merge(&json!({ "id": id, "method": "squash", "head": head })).is_err());
            return;
        }
        let v = merge(&json!({ "id": id, "method": "squash", "head": head })).unwrap();
        assert_eq!(v["preview"]["command"], format!("gh pr merge 12 -R example-owner/demo --squash --match-head-commit {head}"));
        assert_eq!(v["preview"]["destructive"], true);
        assert!(v.get("done").is_none());
        let v = merge(&json!({ "id": id, "method": "rebase", "head": head, "confirm": false })).unwrap();
        assert_eq!(v["preview"]["command"], format!("gh pr merge 12 -R example-owner/demo --rebase --match-head-commit {head}"));
        let v = merge(&json!({ "id": id, "head": head })).unwrap();
        assert_eq!(v["preview"]["command"], format!("gh pr merge 12 -R example-owner/demo --squash --match-head-commit {head}"));

        let r = ready(&json!({ "id": id })).unwrap();
        assert_eq!(r["preview"]["command"], "gh pr ready 12 -R example-owner/demo");
        assert_eq!(r["preview"]["destructive"], true);

        let o = open(&json!({ "id": id })).unwrap();
        assert_eq!(o["preview"]["command"], "open https://github.com/example-owner/demo/pull/12");
        let o = open(&json!({ "id": id, "view": "checks" })).unwrap();
        assert_eq!(o["preview"]["command"], "open https://github.com/example-owner/demo/pull/12/checks");
        assert!(open(&json!({ "id": id, "view": "../../settings" })).is_err());

        let c = open_check(&json!({ "id": id, "name": "build" })).unwrap();
        assert!(c.get("done").is_none());
        assert!(c["preview"]["command"].as_str().unwrap().starts_with("gh pr view 12 -R example-owner/demo --json statusCheckRollup"));
        assert!(open_check(&json!({ "id": id, "name": "" })).is_err());

        let s = setup(&json!({})).unwrap();
        assert_eq!(s["preview"]["destructive"], false);
        assert!(s["preview"]["command"].as_str().unwrap().ends_with("gh auth login"));

        assert!(merge(&json!({ "id": id, "method": "force", "head": head })).is_err());
        assert!(merge(&json!({ "id": "example-owner/demo#12 --admin", "method": "squash", "head": head })).is_err());
        assert!(ready(&json!({ "id": "nope" })).is_err());
        assert!(checkout(&json!({ "id": "../x#1" })).is_err());
    }
}
