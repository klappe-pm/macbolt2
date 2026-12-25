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
            Some((slug.to_lowercase(), Clone { branch: head_branch(&dirs), linked: dirs.linked, path: repo }))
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

const SEARCH_QUERY: &str = "query($q:String!,$n:Int!,$open:Boolean!){viewer{login} search(query:$q,type:ISSUE,first:$n){issueCount nodes{... on PullRequest{number title state isDraft updatedAt createdAt mergedAt headRefName baseRefName additions deletions changedFiles reviewDecision mergeable @include(if:$open) mergeStateStatus @include(if:$open) autoMergeRequest @include(if:$open){mergeMethod} author{login} repository{nameWithOwner} comments{totalCount} commits(last:1){nodes{commit{statusCheckRollup{contexts{checkRunCountsByState{state count} statusContextCountsByState{state count}}}}}}}}}}";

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

/// How many of the operator's pull requests merged on each of the last `MERGED_DAYS` days, oldest first.
/// Nothing when GitHub does not answer: the list is complete without the chart.
fn merged_by_day() -> Option<Vec<Value>> {
    let now = Local::now();
    let zone = now.format("%:z").to_string();
    let days: Vec<(String, String, String)> = (0..MERGED_DAYS)
        .rev()
        .map(|back| {
            let day = (now - Duration::days(back)).format("%Y-%m-%d").to_string();
            (day.clone(), format!("{day}T00:00:00{zone}"), format!("{day}T23:59:59{zone}"))
        })
        .collect();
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
    let Some(name) = util::arg_opt::<String>(args, "group").filter(|g| GROUPS.contains(&g.as_str())).map(|g| format!("pulls-{g}")) else {
        return read_lists(args);
    };
    if !util::arg_opt::<bool>(args, "refresh").unwrap_or(false) {
        if let Some(saved) = connections::cache_read(&name, connections::CACHE_SECS) {
            return Ok(saved);
        }
    }
    let answer = read_lists(args)?;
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
    let since = (Local::now() - Duration::days(MERGED_DAYS)).format("%Y-%m-%d").to_string();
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

    let mut out = json!({ "available": true, "mergedSince": since, "mergedDays": MERGED_DAYS, "pageSize": PAGE });
    if let Some(days) = by_day {
        out["mergedByDay"] = json!(days);
    }
    let mut totals = Map::new();
    let mut errors = Vec::new();
    let mut worked = 0;
    for (key, result) in [("yours", yours), ("review", review), ("merged", merged)] {
        let Some(result) = result else { continue };
        match result {
            Ok(Ok(found)) => {
                worked += 1;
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

/// Open pull requests of one local repository, for its detail screen. Never fails the screen.
pub(super) fn open_for(repo: &Path) -> Value {
    let remotes = git::remotes_of(repo);
    let Some(slug) = git::main_remote(&remotes).and_then(|r| r.github.clone()) else {
        return json!({ "available": false, "reason": "This repository is not on GitHub", "fix": null, "pulls": [] });
    };
    let fields = "number,title,state,isDraft,updatedAt,createdAt,headRefName,baseRefName,additions,deletions,changedFiles,reviewDecision,mergeable,author,statusCheckRollup";
    match gh(&["pr", "list", "-R", &slug, "--state", "open", "--limit", "30", "--json", fields], None, REPO_TIMEOUT) {
        Ok(Gh::Out(body)) => match parse_pr_list(&body, &slug, repo) {
            Ok(rows) => json!({ "available": true, "repo": slug, "pulls": rows }),
            Err(e) => json!({ "available": true, "repo": slug, "error": e.to_string(), "pulls": [] }),
        },
        Ok(Gh::Missing { reason, fix }) => json!({ "available": false, "reason": reason, "fix": fix, "pulls": [] }),
        Err(e) => json!({ "available": true, "repo": slug, "error": e.to_string(), "pulls": [] }),
    }
}

/// Parses `gh pr list --json ...` for one repository.
pub(super) fn parse_pr_list(body: &str, slug: &str, repo: &Path) -> Result<Vec<Value>> {
    let v: Value = serde_json::from_str(body).map_err(|_| anyhow!("GitHub's answer was not JSON"))?;
    let mut locals: Clones = HashMap::new();
    locals.insert(slug.to_lowercase(), vec![Clone { path: repo.to_path_buf(), branch: None, linked: false }]);
    Ok(v.as_array()
        .into_iter()
        .flatten()
        .filter_map(|n| row(slug, n, checks_from_rollup(&n["statusCheckRollup"]).0, 0, &locals))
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
    out["reviewRequests"] = json!(list("reviewRequests").iter().map(who).collect::<Vec<_>>());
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

pub(super) fn merge(args: &Value) -> Result<Value> {
    let (slug, number) = id_of(args)?;
    let method = util::arg_opt::<String>(args, "method").unwrap_or_else(|| "squash".into());
    let (flag, how) = match method.as_str() {
        "merge" => ("--merge", "a merge commit"),
        "squash" => ("--squash", "its commits squashed into one"),
        "rebase" => ("--rebase", "its commits rebased onto the base branch"),
        other => return Err(anyhow!("{other} is not a way to merge. Use merge, squash or rebase.")),
    };
    require_gh()?;
    let steps = [Step::new("gh", &["pr", "merge", &number.to_string(), "-R", &slug, flag])];
    change(
        args,
        &format!("Merges pull request #{number} of {slug} into its base branch with {how}. This publishes the change for everyone and cannot be undone from here."),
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
        "" | "conversation" => ("", "pull request"),
        "files" => ("/files", "changed files of pull request"),
        "checks" => ("/checks", "checks of pull request"),
        "commits" => ("/commits", "commits of pull request"),
        other => return Err(anyhow!("{other} is not a part of a pull request MacBolt can open")),
    };
    let url = format!("{}{suffix}", web_url(&slug, number));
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

#[cfg(test)]
mod tests {
    use super::*;

    fn locals() -> Clones {
        let mut m: Clones = HashMap::new();
        m.insert(
            "example-owner/demo".to_string(),
            vec![
                Clone { path: PathBuf::from("/code/demo"), branch: Some("main".into()), linked: false },
                Clone { path: PathBuf::from("/code/demo.worktrees/other"), branch: Some("feat/other".into()), linked: true },
            ],
        );
        m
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
        assert_eq!(v["reviewRequests"], json!(["second", "Core"]));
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
        if !util::has_tool("gh") {
            assert!(merge(&json!({ "id": id, "method": "squash" })).is_err());
            return;
        }
        let v = merge(&json!({ "id": id, "method": "squash" })).unwrap();
        assert_eq!(v["preview"]["command"], "gh pr merge 12 -R example-owner/demo --squash");
        assert_eq!(v["preview"]["destructive"], true);
        assert!(v.get("done").is_none());
        let v = merge(&json!({ "id": id, "method": "rebase", "confirm": false })).unwrap();
        assert_eq!(v["preview"]["command"], "gh pr merge 12 -R example-owner/demo --rebase");
        let v = merge(&json!({ "id": id })).unwrap();
        assert_eq!(v["preview"]["command"], "gh pr merge 12 -R example-owner/demo --squash");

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

        assert!(merge(&json!({ "id": id, "method": "force" })).is_err());
        assert!(merge(&json!({ "id": "example-owner/demo#12 --admin", "method": "squash" })).is_err());
        assert!(ready(&json!({ "id": "nope" })).is_err());
        assert!(checkout(&json!({ "id": "../x#1" })).is_err());
    }
}
