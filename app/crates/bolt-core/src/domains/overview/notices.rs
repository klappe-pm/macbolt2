//! Everything that needs the operator, as one list: the notification center, the "Needs you" screen
//! and the sidebar counts. Built from the other domains' answers; nothing here reads the Mac itself.

use super::sources::{change, clip, enc, flag, launch, nav, num, plural, rows, st, when, Sources};
use chrono::{DateTime, Duration, Local};
use serde_json::{json, Map, Value};
use std::collections::{HashMap, HashSet};

/// The sources the notification list and the counts are built from.
pub const KEYS: &[&str] = &[
    "sessions", "repos", "pullsYours", "pullsReview", "drift", "jobs", "todos", "plan", "domains", "ds", "accounts", "projects", "running",
    "containers", "spaces", "setups", "usageBudget",
];

/// Spend against the monthly budget from which on Needs you says to look, and from which on it is over.
const BUDGET_WARN: f64 = 0.8;
const BUDGET_OVER: f64 = 1.0;

/// Tones that ask the operator to act: these count toward the bell. "none" is for information only.
pub fn needs_operator(item: &Value) -> bool {
    matches!(st(item, "tone"), "act" | "warn" | "stop")
}

/// A recently ended session is offered for resuming for this long.
const RESUME_HOURS: i64 = 72;
/// Drifted items listed one by one before the rest is summed up.
const DRIFT_CAP: usize = 30;

struct Notice {
    rank: u8,
    when: String,
    value: Value,
}

#[allow(clippy::too_many_arguments)]
fn notice(rank: u8, id: String, kind: &str, title: String, detail: String, project: &str, project_name: &str, tone: &str, to: String, at: &str, action: Value) -> Notice {
    let mut m = Map::new();
    m.insert("id".into(), json!(id));
    m.insert("kind".into(), json!(kind));
    m.insert("title".into(), json!(title));
    if !detail.is_empty() {
        m.insert("detail".into(), json!(detail));
    }
    if !project.is_empty() {
        m.insert("project".into(), json!(project));
        m.insert("projectName".into(), json!(if project_name.is_empty() { project } else { project_name }));
    }
    if !tone.is_empty() {
        m.insert("tone".into(), json!(tone));
    }
    m.insert("to".into(), json!(to));
    if !at.is_empty() {
        m.insert("when".into(), json!(at));
    }
    if !action.is_null() {
        m.insert("action".into(), action);
    }
    Notice { rank, when: at.to_string(), value: Value::Object(m) }
}

/// True when nothing stands between an open pull request and a merge (same rule as the pull request screens).
pub fn ready_to_merge(p: &Value) -> bool {
    let merge_state = st(p, "mergeState");
    let review = st(p, "review");
    let checks = st(&p["checks"], "state");
    st(p, "state") == "open"
        && !flag(p, "draft")
        && st(p, "mergeable") == "mergeable"
        && matches!(merge_state, "" | "clean" | "has_hooks" | "unknown")
        && matches!(review, "" | "approved")
        && matches!(checks, "pass" | "none")
}

pub fn pull_to(p: &Value) -> String {
    format!("/pulls/{}", enc(st(p, "id")))
}

pub fn pull_name(p: &Value) -> String {
    format!("{} #{}", st(p, "repoName"), num(p, "number"))
}

/// True when the branch follows a remote branch of another name (a new branch cut from `origin/main`).
/// A plain push would refuse, or land on that other branch, so it is never offered in one click.
pub fn follows_other(r: &Value) -> bool {
    let (branch, upstream) = (st(r, "branch"), st(r, "upstream"));
    !branch.is_empty() && !upstream.is_empty() && !upstream.ends_with(&format!("/{branch}"))
}

fn sessions(src: &Sources, now: DateTime<Local>, out: &mut Vec<Notice>) {
    let list = src.list("sessions", "sessions");
    let repos: HashMap<&str, &Value> = src.list("repos", "repos").iter().map(|r| (st(r, "id"), r)).collect();
    let mut live: HashSet<&str> = HashSet::new();
    for s in list {
        if st(s, "status") != "ended" {
            live.insert(st(s, "project"));
        }
        if st(s, "status") != "waiting" {
            continue;
        }
        let id = st(s, "id");
        out.push(notice(
            0,
            format!("session-waiting:{id}"),
            "Session waiting",
            clip(st(s, "title"), 90),
            format!("{} is waiting for your answer", st(s, "runtime")),
            st(s, "project"),
            st(s, "projectName"),
            "act",
            format!("/sessions/{}", enc(id)),
            st(s, "lastActive"),
            launch("Answer", "sessions.show", json!({ "id": id }), st(s, "project"), "primary"),
        ));
    }
    // The newest ended session of a project that still has work lying open in its folder.
    let mut newest: HashMap<&str, &Value> = HashMap::new();
    for s in list {
        if st(s, "status") != "ended" || !flag(s, "projectKnown") || st(s, "project").is_empty() {
            continue;
        }
        let entry = newest.entry(st(s, "project")).or_insert(s);
        if st(s, "lastActive") > st(entry, "lastActive") {
            *entry = s;
        }
    }
    let mut ended: Vec<&Value> = newest.into_values().collect();
    ended.sort_by(|a, b| st(b, "lastActive").cmp(st(a, "lastActive")));
    for s in ended {
        let project = st(s, "project");
        let Some(at) = when(st(s, "lastActive")) else { continue };
        if live.contains(project) || !flag(s, "canResume") || now - at > Duration::hours(RESUME_HOURS) {
            continue;
        }
        let Some(repo) = repos.get(project) else { continue };
        let (changed, ahead) = (num(repo, "changed"), num(repo, "ahead"));
        if changed == 0 && ahead == 0 {
            continue;
        }
        let mut left = Vec::new();
        if changed > 0 {
            left.push(plural(changed, "uncommitted file"));
        }
        if ahead > 0 {
            left.push(plural(ahead, "unpushed commit"));
        }
        let id = st(s, "id");
        out.push(notice(
            5,
            format!("session-resume:{id}"),
            "Session to resume",
            clip(st(s, "title"), 90),
            format!("{} ended with {} on {}", st(s, "runtime"), left.join(" and "), st(repo, "branch")),
            project,
            st(s, "projectName"),
            "none",
            format!("/sessions/{}", enc(id)),
            st(s, "lastActive"),
            launch("Resume session", "sessions.resume", json!({ "id": id }), project, ""),
        ));
    }
}

fn pulls(src: &Sources, out: &mut Vec<Notice>) {
    for p in src.list("pullsYours", "yours") {
        if st(p, "state") != "open" {
            continue;
        }
        let id = st(p, "id");
        let to = pull_to(p);
        let checks = &p["checks"];
        let (rank, tone, detail, action) = if st(checks, "state") == "fail" {
            (1, "stop", format!("{} failing on {}", plural(num(checks, "fail"), "check"), st(p, "branch")), nav("See checks", &to))
        } else if st(p, "mergeable") == "conflicting" {
            (2, "warn", format!("Conflicts with {}", st(p, "base")), nav("See conflicts", &to))
        } else if st(p, "review") == "changes_requested" {
            (2, "warn", "Changes were requested".to_string(), nav("See review", &to))
        } else if ready_to_merge(p) {
            let why = if st(p, "review") == "approved" { "Approved, checks pass" } else { "Checks pass, nothing blocks it" };
            (2, "act", format!("{why}: ready to merge"), change("Merge", "pulls.merge", json!({ "id": id, "method": "merge", "head": st(p, "headOid") }), st(p, "project"), "primary"))
        } else {
            continue;
        };
        out.push(notice(
            rank,
            format!("pull:{id}"),
            "Pull request",
            format!("{}: {}", pull_name(p), clip(st(p, "title"), 80)),
            detail,
            st(p, "project"),
            st(p, "projectName"),
            tone,
            to,
            st(p, "updatedAt"),
            action,
        ));
    }
    for p in src.list("pullsReview", "review") {
        let id = st(p, "id");
        out.push(notice(
            2,
            format!("review:{id}"),
            "Pull request",
            format!("{}: {}", pull_name(p), clip(st(p, "title"), 80)),
            format!("{} asked for your review", if st(p, "author").is_empty() { "Someone" } else { st(p, "author") }),
            st(p, "project"),
            st(p, "projectName"),
            "act",
            pull_to(p),
            st(p, "updatedAt"),
            launch("Review", "pulls.open", json!({ "id": id, "view": "files" }), st(p, "project"), "primary"),
        ));
    }
}

fn repos(src: &Sources, out: &mut Vec<Notice>) {
    for r in src.list("repos", "repos") {
        let id = st(r, "id");
        let to = format!("/repos/{}", enc(id));
        let (ahead, behind, conflicts) = (num(r, "ahead"), num(r, "behind"), num(r, "conflicts"));
        let branch = st(r, "branch");
        // The state is part of the id, so dismissing "behind" never hides a conflict on the same repository later.
        let (rank, state, tone, title, detail, action) = if conflicts > 0 {
            (1, "conflict", "stop", format!("{} in {}", plural(conflicts, "conflict"), st(r, "name")), format!("A merge on {branch} is stuck"), nav("Resolve conflicts", &to))
        } else if ahead > 0 && behind > 0 {
            (3, "diverged", "warn", format!("{} has diverged", st(r, "name")), format!("{branch} is {ahead} ahead and {behind} behind {}", st(r, "upstream")), nav("Review diverged branch", &to))
        } else if ahead > 0 && follows_other(r) {
            (
                3,
                "unpublished",
                "act",
                format!("{} not published in {}", plural(ahead, "commit"), st(r, "name")),
                format!("{branch} follows {}, not a branch of its own", st(r, "upstream")),
                nav("Publish the branch", &to),
            )
        } else if ahead > 0 {
            (
                3,
                "push",
                "act",
                format!("{} to push in {}", plural(ahead, "commit"), st(r, "name")),
                format!("{branch} is ahead of {}", st(r, "upstream")),
                change(&format!("Push {}", plural(ahead, "commit")), "repos.push", json!({ "id": id }), id, "primary"),
            )
        } else if behind > 0 {
            (
                6,
                "behind",
                "none",
                format!("{} is {} behind", st(r, "name"), plural(behind, "commit")),
                format!("{branch} is behind {}", st(r, "upstream")),
                change(&format!("Pull {behind}"), "repos.pull", json!({ "id": id }), id, ""),
            )
        } else {
            continue;
        };
        out.push(notice(rank, format!("repo-{state}:{id}"), "Repository", title, detail, id, st(r, "projectName"), tone, to, st(r, "lastCommitAt"), action));
    }
}

fn drift(src: &Sources, out: &mut Vec<Notice>) {
    let items = src.list("drift", "items");
    let mut listed = 0usize;
    // Which items are listed one by one, so the sums below count only the others.
    let mut shown: HashSet<&str> = HashSet::new();
    let mut rest: Vec<(&str, i64)> = Vec::new();
    for tier in ["block", "decide"] {
        for d in items.iter().filter(|d| st(d, "tier") == tier) {
            if listed >= DRIFT_CAP {
                break;
            }
            listed += 1;
            let id = st(d, "id");
            shown.insert(id);
            let to = format!("/drift/{}", enc(id));
            let how = st(&d["suggested"], "how");
            let label = st(&d["suggested"], "label");
            let action = if how.is_empty() || label.is_empty() {
                nav("See what differs", &to)
            } else {
                change(label, "drift.resolve", json!({ "id": id, "how": how }), st(d, "project"), "")
            };
            out.push(notice(
                if tier == "block" { 1 } else { 4 },
                format!("drift:{id}"),
                "Drift",
                format!("{} {} ({})", st(d, "kindLabel"), st(d, "name"), st(d, "scopeName")),
                clip(st(d, "detail"), 140),
                st(d, "project"),
                st(d, "projectName"),
                if tier == "block" { "stop" } else { "warn" },
                to,
                st(d, "since"),
                action,
            ));
        }
    }
    // Everything not listed one by one is summed up per state, so the list stays short.
    let mut partly: HashSet<&str> = HashSet::new();
    for d in items {
        let tier = st(d, "tier");
        if (tier == "block" || tier == "decide") && shown.contains(st(d, "id")) {
            partly.insert(st(d, "state"));
            continue;
        }
        let state = st(d, "state");
        match rest.iter_mut().find(|(s, _)| *s == state) {
            Some((_, n)) => *n += 1,
            None => rest.push((state, 1)),
        }
    }
    for (state, n) in rest {
        // "3 more files" when some of the same state are listed above: the list it opens holds those too.
        let count = |one: &str| if partly.contains(state) { plural(n, one).replacen(' ', " more ", 1) } else { plural(n, one) };
        let (title, detail, action) = match state {
            "missing" => (
                format!("{} switched on in source but not loaded here", count("option")),
                "A sync delivers them.".to_string(),
                nav("Review sync", "/config/sync"),
            ),
            "drifted" => (format!("{} differ from their source", count("file")), "Edited here or in the source since the last sync.".to_string(), nav("See what differs", "/drift?state=drifted")),
            "finding" => (format!("{} from Stratarc", count("finding")), "Dead links, conflicting instructions, stale plans and the like. Each says what to do.".to_string(), nav("Review", "/drift?state=finding")),
            "unmanaged" => (format!("{} loaded here but not in the source", count("option")), "Adopt them into the source or leave them local.".to_string(), nav("Review", "/drift?state=unmanaged")),
            _ => continue,
        };
        // The summed count opens exactly the rows it counts: the drift list narrowed to that state.
        out.push(notice(10, format!("drift-sum:{state}"), "Drift", title, detail, "", "", "warn", format!("/drift?state={state}"), "", action));
    }
}

fn jobs(src: &Sources, out: &mut Vec<Notice>) {
    for j in src.list("jobs", "jobs") {
        if !flag(j, "failed") {
            continue;
        }
        let id = st(j, "id");
        let to = format!("/jobs/{}", enc(id));
        let action = if flag(j, "canControl") { change("Run again", "jobs.start", json!({ "id": id }), st(j, "project"), "") } else { nav("See log", &to) };
        let detail = if st(j, "lastExitText").is_empty() { "Its last run failed".to_string() } else { st(j, "lastExitText").to_string() };
        out.push(notice(1, format!("job:{id}"), "Job failed", st(j, "label").to_string(), detail, st(j, "project"), st(j, "projectName"), "stop", to, "", action));
    }
}

/// The file and line a notice was read from ("TODO.md:3"), as its own field: the page shows it in mono
/// beside the due words instead of joining the two in one cell.
fn sourced(source: &str, mut n: Notice) -> Notice {
    if !source.is_empty() {
        n.value["source"] = json!(source);
    }
    n
}

/// "Overdue by 2 days", "Due today", "Due in 1 day"; `None` when the date is further away or unreadable.
pub fn due_text(due: &str, now: DateTime<Local>) -> Option<(String, bool)> {
    let date = chrono::NaiveDate::parse_from_str(due.get(..10)?, "%Y-%m-%d").ok()?;
    let days = (date - now.date_naive()).num_days();
    match days {
        d if d < 0 => Some((format!("Overdue by {}", plural(-d, "day")), true)),
        0 => Some(("Due today".to_string(), false)),
        d if d <= 2 => Some((format!("Due in {}", plural(d, "day")), false)),
        _ => None,
    }
}

fn dated(src: &Sources, now: DateTime<Local>, out: &mut Vec<Notice>) {
    for t in src.list("todos", "items") {
        if flag(t, "done") {
            continue;
        }
        let Some((text, overdue)) = due_text(st(t, "due"), now) else { continue };
        let id = st(t, "id");
        let to = format!("/todos/{}", enc(id));
        // The level is part of the id: a dismissed "due soon" comes back once it is overdue.
        out.push(sourced(st(t, "source"), notice(
            if overdue { 1 } else { 4 },
            format!("todo-{}:{id}", if overdue { "overdue" } else { "due" }),
            "To-do",
            clip(st(t, "text"), 100),
            text,
            st(t, "project"),
            st(t, "projectName"),
            if overdue { "stop" } else { "warn" },
            to.clone(),
            st(t, "due"),
            nav("Open to-do", &to),
        )));
    }
    for p in src.list("plan", "items") {
        if flag(p, "done") {
            continue;
        }
        let Some((text, overdue)) = due_text(st(p, "due"), now) else { continue };
        let id = st(p, "id");
        let to = format!("/plan/{}", enc(id));
        out.push(sourced(st(p, "source"), notice(
            if overdue { 1 } else { 4 },
            format!("plan-{}:{id}", if overdue { "overdue" } else { "due" }),
            "Plan",
            clip(st(p, "text"), 100),
            text,
            st(p, "project"),
            st(p, "projectName"),
            if overdue { "stop" } else { "warn" },
            to.clone(),
            st(p, "due"),
            nav("Open plan item", &to),
        )));
    }
}

fn renewals(src: &Sources, out: &mut Vec<Notice>) {
    for d in src.list("domains", "domains") {
        let Some(days) = d.get("daysLeft").and_then(|v| v.as_i64()) else { continue };
        if days > 30 {
            continue;
        }
        let domain = st(d, "domain");
        let auto = d.get("autoRenew").and_then(|v| v.as_bool());
        let to = format!("/dns/{}", enc(domain));
        let (state, tone, detail) = match (days < 0, auto) {
            (true, _) => ("expired", "stop", format!("Expired {} ago", plural(-days, "day"))),
            (_, Some(true)) => ("auto", "none", format!("Renews by itself in {}", plural(days, "day"))),
            _ if days <= 7 => ("urgent", "stop", format!("Expires in {}, auto renew is not on", plural(days, "day"))),
            _ => ("soon", "warn", format!("Expires in {}, auto renew is not on", plural(days, "day"))),
        };
        let id = format!("renewal-{state}:{domain}");
        out.push(notice(7, id, "Renewal", domain.to_string(), detail, st(d, "project"), st(d, "projectName"), tone, to.clone(), st(d, "expires"), nav("Open domain", &to)));
    }
}

fn design_system(src: &Sources, out: &mut Vec<Notice>) {
    for p in src.list("ds", "projects") {
        let project = st(p, "project");
        let to = format!("/components/projects/{}", enc(project));
        let behind = num(p, "behind");
        if behind > 0 {
            out.push(notice(
                8,
                format!("ds-behind:{project}"),
                "Design system",
                format!("{} is {} behind", st(p, "projectName"), plural(behind, "release")),
                format!("On {}, latest is {}", if st(p, "version").is_empty() { "an older version" } else { st(p, "version") }, st(p, "latest")),
                project,
                st(p, "projectName"),
                "warn",
                to.clone(),
                "",
                nav("See the upgrade", &to),
            ));
        } else if st(p, "check") == "stale" {
            out.push(notice(
                8,
                format!("ds-stale:{project}"),
                "Design system",
                format!("{} has generated design files out of date", st(p, "projectName")),
                format!("{} to write again", plural(num(p, "stale").max(rows(p, "staleFiles").len() as i64), "file")),
                project,
                st(p, "projectName"),
                "warn",
                to,
                st(p, "lastSync"),
                change("Sync design files", "ds.sync", json!({ "id": project }), project, ""),
            ));
        }
    }
}

fn accounts(src: &Sources, out: &mut Vec<Notice>) {
    for a in src.list("accounts", "accounts") {
        if st(a, "state") != "signed-out" {
            continue;
        }
        let id = st(a, "id");
        let used = if st(a, "usedByLabel").is_empty() { String::new() } else { format!(" Used by {}.", st(a, "usedByLabel")) };
        out.push(notice(
            9,
            format!("account:{id}"),
            "Account",
            format!("{} is signed out", st(a, "name")),
            format!("Checked with {}.{used}", st(a, "checkedWith")),
            "",
            "",
            "warn",
            format!("/accounts/{}", enc(id)),
            "",
            launch("Sign in", "accounts.signIn", json!({ "id": id }), "", "primary"),
        ));
    }
}

/// "$12.50", or "$120" once the cents stop mattering.
fn dollars(usd: f64) -> String {
    if usd < 10.0 { format!("${usd:.2}") } else { format!("${}", usd.round() as i64) }
}

/// The month's spend against the budget in Settings: a word at 80 per cent, a red row once it is over.
fn budget(src: &Sources, out: &mut Vec<Notice>) {
    let b = &src.get("usageBudget")["budget"];
    let (Some(limit), Some(spent)) = (b.get("monthlyUsd").and_then(|v| v.as_f64()), b.get("spentThisMonthUsd").and_then(|v| v.as_f64())) else { return };
    if limit <= 0.0 {
        return;
    }
    let share = spent / limit;
    if share < BUDGET_WARN {
        return;
    }
    let month = st(b, "month");
    let (rank, level, tone, title, label) = if share >= BUDGET_OVER {
        (2, "over", "stop", "Over budget".to_string(), "Over budget")
    } else {
        (4, "near", "warn", "Check spend".to_string(), "Check spend")
    };
    let detail = format!("{} of {} this month ({}%)", dollars(spent), dollars(limit), (share * 100.0).round() as i64);
    out.push(notice(rank, format!("budget-{level}:{month}"), "Spend", title, detail, "", "", tone, "/usage".to_string(), "", nav(label, "/usage")));
}

/// The whole list, most pressing first, then newest first. Every row has a tone; "none" is information only.
pub fn build(src: &Sources, now: DateTime<Local>) -> Vec<Value> {
    let mut all = Vec::new();
    sessions(src, now, &mut all);
    pulls(src, &mut all);
    repos(src, &mut all);
    drift(src, &mut all);
    jobs(src, &mut all);
    dated(src, now, &mut all);
    renewals(src, &mut all);
    design_system(src, &mut all);
    accounts(src, &mut all);
    budget(src, &mut all);
    order(&mut all);
    all.into_iter().map(|n| n.value).collect()
}

/// Most pressing first, then newest first by the real instant: the sources write their times with
/// different offsets ("Z", "-07:00"), and a due date has no time at all, so the text alone does not sort.
fn order(all: &mut [Notice]) {
    all.sort_by_cached_key(|n| (n.rank, std::cmp::Reverse(super::days::instant(&n.when))));
}

/// The list in three parts: what needs the operator (the bell), what is only worth knowing, and what
/// was put aside.
pub struct Split {
    pub items: Vec<Value>,
    pub later: Vec<Value>,
    pub dismissed: Vec<Value>,
}

pub fn split(all: Vec<Value>, put_aside: &HashMap<String, super::dismissed::Entry>) -> Split {
    let mut out = Split { items: Vec::new(), later: Vec::new(), dismissed: Vec::new() };
    for mut item in all {
        if let Some(e) = put_aside.get(st(&item, "id")) {
            item["dismissedAt"] = json!(e.at);
            item["until"] = json!(e.until);
            out.dismissed.push(item);
        } else if needs_operator(&item) {
            out.items.push(item);
        } else {
            out.later.push(item);
        }
    }
    out
}

/// How many of each kind, in the order the kinds first appear.
pub fn by_kind(items: &[Value]) -> Vec<Value> {
    let mut kinds: Vec<(String, i64)> = Vec::new();
    for item in items {
        let kind = st(item, "kind");
        match kinds.iter_mut().find(|(k, _)| k == kind) {
            Some((_, n)) => *n += 1,
            None => kinds.push((kind.to_string(), 1)),
        }
    }
    kinds.into_iter().map(|(kind, count)| json!({ "kind": kind, "count": count })).collect()
}

/// Numbers for the sidebar. A source that could not be read leaves its number out, not at zero.
pub fn counts(src: &Sources, inbox: usize) -> Value {
    let mut m = Map::new();
    m.insert("inbox".into(), json!(inbox));
    if src.has("todos") {
        m.insert("todos".into(), json!(num(&src.get("todos")["counts"], "all")));
    }
    if src.has("spaces") {
        m.insert("spaces".into(), json!(src.list("spaces", "spaces").iter().filter(|s| flag(s, "saved")).count()));
    }
    if src.has("projects") {
        // What the Projects screen opens on: every project, with worktrees on their own tab.
        m.insert("projects".into(), json!(src.list("projects", "projects").iter().filter(|p| !flag(p, "worktree")).count()));
    }
    if src.has("sessions") {
        let c = &src.get("sessions")["counts"];
        m.insert("sessions".into(), json!(num(c, "running") + num(c, "waiting")));
    }
    if src.has("running") {
        let c = &src.get("running")["counts"];
        m.insert("running".into(), json!(num(c, "servers") + num(c, "agents")));
    }
    if src.has("containers") {
        m.insert("containers".into(), json!(num(&src.get("containers")["counts"], "running")));
    }
    if src.has("jobs") {
        m.insert("jobs".into(), json!(num(&src.get("jobs")["counts"], "total")));
    }
    if src.answered("pullsYours") {
        m.insert("pulls".into(), json!(src.list("pullsYours", "yours").len() + src.list("pullsReview", "review").len()));
    }
    if src.has("repos") {
        let needing = src.list("repos", "repos").iter().filter(|r| num(r, "changed") > 0 || num(r, "ahead") > 0 || num(r, "unpublished") > 0 || num(r, "behind") > 0 || num(r, "conflicts") > 0).count();
        m.insert("repos".into(), json!(needing));
    }
    if src.has("drift") {
        m.insert("drift".into(), json!(num(&src.get("drift")["counts"], "total")));
    }
    if src.has("setups") {
        m.insert("setups".into(), json!(src.list("setups", "setups").len()));
    }
    if src.answered("views") {
        m.insert("views".into(), json!(src.list("views", "views").len()));
    }
    if src.answered("agents") {
        // Live agents: at work, or waiting on the operator. `agents.list` counts its session rows itself
        // (`counts: {running, waiting, ..}`); the rows are counted only when it did not.
        let c = &src.get("agents")["counts"];
        let live = if c.is_object() { num(c, "running") + num(c, "waiting") } else { src.list("agents", "rows").iter().filter(|a| st(a, "kind") != "subagent" && matches!(agent_state(a), "running" | "waiting")).count() as i64 };
        m.insert("agents".into(), json!(live));
    }
    if src.answered("reports") {
        let r = src.get("reports");
        m.insert("reports".into(), json!(r.get("total").and_then(|t| t.as_i64()).unwrap_or(rows(r, "reports").len() as i64)));
    }
    Value::Object(m)
}

/// The agent manager says `status`; its contract also names the same thing `state`. Either reads.
fn agent_state(a: &Value) -> &str {
    let s = st(a, "status");
    if s.is_empty() { st(a, "state") } else { s }
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::TimeZone;

    fn now() -> DateTime<Local> {
        Local.with_ymd_and_hms(2026, 3, 10, 12, 0, 0).unwrap()
    }

    fn pull(id: &str, checks: &str, mergeable: &str, merge_state: &str, review: Value) -> Value {
        json!({
            "id": id, "repoName": "calc", "number": 7, "title": "Add the parser", "state": "open", "draft": false,
            "checks": { "state": checks, "fail": 2 }, "review": review, "mergeable": mergeable, "mergeState": merge_state, "headOid": "0123456789abcdef0123456789abcdef01234567",
            "branch": "parser", "base": "main", "updatedAt": "2026-03-10T10:00:00Z", "project": "/p/calc", "projectName": "calc", "author": "grace"
        })
    }

    fn find<'a>(items: &'a [Value], id: &str) -> &'a Value {
        items.iter().find(|i| i["id"] == id).unwrap_or_else(|| panic!("no notice {id} in {items:?}"))
    }

    #[test]
    fn a_waiting_session_comes_first_with_an_answer_action() {
        let src = Sources::of(vec![
            ("sessions", json!({ "sessions": [
                { "id": "s1", "status": "waiting", "title": "Fix the build", "runtime": "Claude Code", "project": "/p/calc", "projectName": "calc", "projectKnown": true, "lastActive": "2026-03-10T18:00:00Z", "canResume": true },
            ] })),
            ("pullsYours", json!({ "yours": [pull("me/calc#7", "fail", "mergeable", "unstable", Value::Null)] })),
        ]);
        let items = build(&src, now());
        assert_eq!(items[0]["id"], "session-waiting:s1");
        assert_eq!(items[0]["to"], "/sessions/s1");
        assert_eq!(items[0]["tone"], "act");
        assert_eq!(items[0]["action"], json!({ "label": "Answer", "kind": "launch", "cmd": "sessions.show", "args": { "id": "s1" }, "project": "/p/calc", "tone": "primary" }));
        assert_eq!(items[1]["id"], "pull:me/calc#7");
    }

    #[test]
    fn pull_requests_are_listed_only_when_they_need_him() {
        let src = Sources::of(vec![
            ("pullsYours", json!({ "yours": [
                pull("me/calc#1", "fail", "mergeable", "unstable", Value::Null),
                pull("me/calc#2", "pass", "mergeable", "clean", json!("approved")),
                pull("me/calc#3", "pending", "mergeable", "blocked", Value::Null),
                pull("me/calc#4", "pass", "conflicting", "dirty", Value::Null),
                pull("me/calc#5", "pass", "mergeable", "blocked", Value::Null),
            ] })),
            ("pullsReview", json!({ "review": [pull("you/lib#9", "pass", "mergeable", "clean", Value::Null)] })),
        ]);
        let items = build(&src, now());
        assert_eq!(items.len(), 4, "{items:?}");
        let failing = find(&items, "pull:me/calc#1");
        assert_eq!((failing["tone"].as_str(), failing["to"].as_str(), failing["action"]["kind"].as_str()), (Some("stop"), Some("/pulls/me%2Fcalc%231"), Some("nav")));
        assert_eq!(failing["detail"], "2 checks failing on parser");
        let ready = find(&items, "pull:me/calc#2");
        assert_eq!(ready["action"]["cmd"], "pulls.merge");
        assert_eq!(ready["action"]["args"]["head"], "0123456789abcdef0123456789abcdef01234567");
        assert_eq!(ready["action"]["kind"], "change");
        assert_eq!(find(&items, "pull:me/calc#4")["action"]["label"], "See conflicts");
        let review = find(&items, "review:you/lib#9");
        assert_eq!((review["action"]["cmd"].as_str(), review["action"]["kind"].as_str()), (Some("pulls.open"), Some("launch")));
        assert_eq!(review["detail"], "grace asked for your review");
    }

    #[test]
    fn repositories_to_push_and_pull_get_the_matching_action() {
        let src = Sources::of(vec![("repos", json!({ "repos": [
            { "id": "/p/a", "name": "a", "projectName": "a", "branch": "main", "upstream": "origin/main", "ahead": 2, "behind": 0, "changed": 0, "conflicts": 0 },
            { "id": "/p/b", "name": "b", "projectName": "b", "branch": "main", "upstream": "origin/main", "ahead": 0, "behind": 3, "changed": 0, "conflicts": 0 },
            { "id": "/p/c", "name": "c", "projectName": "c", "branch": "main", "upstream": "origin/main", "ahead": 1, "behind": 1, "changed": 0, "conflicts": 0 },
            { "id": "/p/d", "name": "d", "projectName": "d", "branch": "main", "upstream": "origin/main", "ahead": 0, "behind": 0, "changed": 5, "conflicts": 0 },
            { "id": "/p/e", "name": "e", "projectName": "e", "branch": "fix", "upstream": "origin/main", "ahead": 2, "behind": 0, "changed": 0, "conflicts": 0 },
        ] }))]);
        let items = build(&src, now());
        assert_eq!(items.len(), 4);
        assert_eq!(find(&items, "repo-unpublished:/p/e")["action"], json!({ "label": "Publish the branch", "kind": "nav", "to": "/repos/%2Fp%2Fe" }), "never a one-click push to main");
        let push = find(&items, "repo-push:/p/a");
        assert_eq!(push["action"], json!({ "label": "Push 2 commits", "kind": "change", "cmd": "repos.push", "args": { "id": "/p/a" }, "project": "/p/a", "tone": "primary" }));
        assert_eq!(push["to"], "/repos/%2Fp%2Fa");
        let behind = find(&items, "repo-behind:/p/b");
        assert_eq!(behind["action"]["cmd"], "repos.pull");
        assert_eq!(behind["tone"], "none", "being behind is worth knowing, not a thing to do");
        assert!(!needs_operator(behind) && needs_operator(push));
        assert_eq!(find(&items, "repo-diverged:/p/c")["action"]["kind"], "nav");
    }

    #[test]
    fn every_notice_has_a_tone_and_only_the_pressing_ones_count() {
        let src = Sources::of(vec![
            ("sessions", json!({ "sessions": [
                { "id": "s1", "status": "waiting", "title": "Fix", "runtime": "Claude Code", "project": "/p/a", "projectName": "a", "projectKnown": true, "lastActive": "2026-03-10T10:00:00Z", "canResume": true },
                { "id": "s2", "status": "ended", "title": "Work", "runtime": "Codex", "project": "/p/b", "projectName": "b", "projectKnown": true, "lastActive": "2026-03-10T10:00:00Z", "canResume": true },
            ] })),
            ("repos", json!({ "repos": [
                { "id": "/p/b", "name": "b", "branch": "main", "upstream": "origin/main", "changed": 2, "ahead": 0, "behind": 3, "conflicts": 0 },
            ] })),
            ("domains", json!({ "domains": [{ "domain": "auto.dev", "daysLeft": 20, "autoRenew": true }, { "domain": "gone.dev", "daysLeft": -2 }] })),
        ]);
        let all = build(&src, now());
        assert!(all.iter().all(|i| !st(i, "tone").is_empty()), "{all:?}");
        let s = split(all, &HashMap::new());
        let ids = |v: &[Value]| v.iter().map(|i| st(i, "id").to_string()).collect::<Vec<_>>();
        assert_eq!(ids(&s.items), vec!["session-waiting:s1", "renewal-expired:gone.dev"]);
        assert_eq!(ids(&s.later), vec!["session-resume:s2", "repo-behind:/p/b", "renewal-auto:auto.dev"]);
        assert!(s.dismissed.is_empty());
    }

    #[test]
    fn put_aside_notices_are_set_apart_with_when_they_come_back() {
        let src = Sources::of(vec![("repos", json!({ "repos": [
            { "id": "/p/a", "name": "a", "branch": "main", "upstream": "origin/main", "ahead": 2, "behind": 0, "changed": 0, "conflicts": 0 },
            { "id": "/p/b", "name": "b", "branch": "main", "upstream": "origin/main", "ahead": 1, "behind": 0, "changed": 0, "conflicts": 0 },
        ] }))]);
        let mut aside = HashMap::new();
        aside.insert("repo-push:/p/a".to_string(), super::super::dismissed::Entry { at: "2026-03-10T09:00:00Z".into(), until: Some("2026-03-11T09:00:00Z".into()) });
        aside.insert("repo-conflict:/p/b".to_string(), super::super::dismissed::Entry { at: "2026-03-01T09:00:00Z".into(), until: None });
        let s = split(build(&src, now()), &aside);
        assert_eq!(s.items.len(), 1, "a dismissal of another state of the same repository does not hide this one");
        assert_eq!(s.items[0]["id"], "repo-push:/p/b");
        assert_eq!(s.dismissed.len(), 1);
        assert_eq!((s.dismissed[0]["id"].as_str(), s.dismissed[0]["until"].as_str(), s.dismissed[0]["dismissedAt"].as_str()), (Some("repo-push:/p/a"), Some("2026-03-11T09:00:00Z"), Some("2026-03-10T09:00:00Z")));
    }

    #[test]
    fn spend_against_the_budget_warns_at_80_per_cent_and_stops_at_100() {
        let at = |spent: f64| Sources::of(vec![("usageBudget", json!({ "available": true, "budget": { "monthlyUsd": 50, "spentThisMonthUsd": spent, "share": spent / 50.0, "month": "2026-03" } }))]);
        assert!(build(&at(39.9), now()).is_empty());
        let warn = build(&at(40.0), now());
        assert_eq!(warn.len(), 1);
        assert_eq!((warn[0]["id"].as_str(), warn[0]["tone"].as_str(), warn[0]["title"].as_str(), warn[0]["to"].as_str()), (Some("budget-near:2026-03"), Some("warn"), Some("Check spend"), Some("/usage")));
        assert_eq!(warn[0]["detail"], "$40 of $50 this month (80%)");
        let over = build(&at(62.5), now());
        assert_eq!((over[0]["id"].as_str(), over[0]["tone"].as_str(), over[0]["title"].as_str()), (Some("budget-over:2026-03"), Some("stop"), Some("Over budget")));
        assert_eq!(over[0]["detail"], "$63 of $50 this month (125%)");
        assert_eq!(over[0]["action"], json!({ "label": "Over budget", "kind": "nav", "to": "/usage" }));
        assert!(build(&Sources::of(vec![("usageBudget", json!({ "available": true, "budget": null }))]), now()).is_empty(), "no budget set");
        assert_eq!(dollars(1.5), "$1.50");
    }

    #[test]
    fn an_ended_session_is_offered_only_when_work_is_left_open() {
        let session = |id: &str, project: &str, last: &str| json!({ "id": id, "status": "ended", "title": "Work", "runtime": "Codex", "project": project, "projectName": "x", "projectKnown": true, "lastActive": last, "canResume": true });
        let repo = |id: &str, changed: i64| json!({ "id": id, "name": "x", "branch": "main", "changed": changed, "ahead": 0, "behind": 0, "conflicts": 0 });
        let src = Sources::of(vec![
            ("sessions", json!({ "sessions": [
                session("old", "/p/a", "2026-03-09T10:00:00Z"),
                session("new", "/p/a", "2026-03-10T10:00:00Z"),
                session("clean", "/p/b", "2026-03-10T10:00:00Z"),
                session("ancient", "/p/c", "2026-02-01T10:00:00Z"),
            ] })),
            ("repos", json!({ "repos": [repo("/p/a", 4), repo("/p/b", 0), repo("/p/c", 2)] })),
        ]);
        let items = build(&src, now());
        assert_eq!(items.len(), 1, "{items:?}");
        assert_eq!(items[0]["id"], "session-resume:new");
        assert_eq!(items[0]["detail"], "Codex ended with 4 uncommitted files on main");
        assert_eq!(items[0]["action"]["cmd"], "sessions.resume");
    }

    #[test]
    fn drift_lists_what_must_be_decided_and_sums_up_the_rest() {
        let item = |id: &str, tier: &str, state: &str| json!({ "id": id, "tier": tier, "state": state, "kindLabel": "Rule", "name": id, "scopeName": "Global", "detail": "Differs.", "since": "2026-03-01T00:00:00Z", "suggested": { "label": "Restore from source", "how": "take-source" } });
        let src = Sources::of(vec![("drift", json!({ "items": [
            item("rules|a|global", "block", "drifted"), item("rules|b|global", "decide", "drifted"),
            item("rules|c|global", "warn", "missing"), item("rules|d|global", "warn", "missing"), item("rules|e|global", "warn", "unmanaged"),
        ] }))]);
        let items = build(&src, now());
        assert_eq!(items.len(), 4);
        assert_eq!(items[0]["id"], "drift:rules|a|global");
        assert_eq!(items[0]["tone"], "stop");
        assert_eq!(items[0]["to"], "/drift/rules%7Ca%7Cglobal");
        assert_eq!(items[0]["action"]["args"], json!({ "id": "rules|a|global", "how": "take-source" }));
        let sum = find(&items, "drift-sum:missing");
        assert_eq!(sum["title"], "2 options switched on in source but not loaded here");
        assert_eq!(sum["action"], json!({ "label": "Review sync", "kind": "nav", "to": "/config/sync" }));
        assert_eq!(find(&items, "drift-sum:unmanaged")["to"], "/drift?state=unmanaged");
        assert_eq!(find(&items, "drift-sum:unmanaged")["action"]["to"], "/drift?state=unmanaged");
        assert_eq!(sum["to"], "/drift?state=missing");
    }

    #[test]
    fn what_only_stratarc_found_is_counted_once() {
        let item = |id: &str, tier: &str| json!({ "id": id, "tier": tier, "state": "finding", "kindLabel": "lv-dead-reference", "name": "AGENTS.md", "scopeName": "Alpha", "detail": "docs/x.md does not exist", "suggested": { "label": "Review", "to": "/drift/x" } });
        let src = Sources::of(vec![("drift", json!({ "items": [item("stratarc|1", "block"), item("stratarc|2", "warn"), item("stratarc|3", "warn")] }))]);
        let items = build(&src, now());
        assert_eq!(items.len(), 2, "{items:?}");
        assert_eq!(items[0]["id"], "drift:stratarc|1");
        assert_eq!(items[0]["title"], "lv-dead-reference AGENTS.md (Alpha)");
        assert_eq!(items[0]["action"]["kind"], "nav");
        let sum = find(&items, "drift-sum:finding");
        assert_eq!((sum["title"].as_str(), sum["to"].as_str()), (Some("2 more findings from Stratarc"), Some("/drift?state=finding")));
    }

    #[test]
    fn notices_of_one_rank_are_ordered_by_the_real_time() {
        let n = |id: &str, at: &str| notice(1, id.into(), "Repository", id.into(), String::new(), "", "", "stop", "/".into(), at, Value::Null);
        // 23:36 at -07:00 is 06:36 UTC the next day: newer than 04:00 UTC, older than 07:00 UTC.
        let mut all = vec![n("pull", "2026-12-25T04:00:00Z"), n("repo", "2026-12-24T23:36:04-07:00"), n("later", "2026-12-25T07:00:00Z"), n("due", "2026-12-20"), n("none", "")];
        order(&mut all);
        assert_eq!(all.iter().map(|n| n.value["id"].as_str().unwrap()).collect::<Vec<_>>(), vec!["later", "repo", "pull", "due", "none"]);
    }

    #[test]
    fn drift_sums_only_what_is_not_listed_one_by_one() {
        let item = |id: String, tier: &str, state: &str| json!({ "id": id, "tier": tier, "state": state, "kindLabel": "Rule", "name": "x", "scopeName": "Global" });
        // Decide items first in the list, block items after: block is listed first, so 10 decide items are left.
        let mut items: Vec<Value> = (0..20).map(|i| item(format!("d{i}"), "decide", "missing")).collect();
        items.extend((0..20).map(|i| item(format!("b{i}"), "block", "drifted")));
        let src = Sources::of(vec![("drift", json!({ "items": items }))]);
        let all = build(&src, now());
        assert_eq!(all.iter().filter(|n| n["id"].as_str().unwrap().starts_with("drift:")).count(), DRIFT_CAP);
        assert_eq!(find(&all, "drift-sum:missing")["title"], "10 more options switched on in source but not loaded here");
        assert!(all.iter().all(|n| n["id"] != "drift-sum:drifted"), "every drifted item is listed, none is summed again");
    }

    #[test]
    fn dates_jobs_renewals_design_and_accounts() {
        let src = Sources::of(vec![
            ("todos", json!({ "items": [
                { "id": "task:/p/a/TODO.md:3:x", "text": "Ship it", "due": "2026-03-08", "source": "TODO.md:3", "project": "/p/a", "projectName": "a" },
                { "id": "task:/p/a/TODO.md:4:y", "text": "Later", "due": "2026-04-01", "source": "TODO.md:4", "project": "/p/a", "projectName": "a" },
                { "id": "task:/p/a/TODO.md:5:z", "text": "Done", "due": "2026-03-01", "done": true },
            ] })),
            ("plan", json!({ "items": [{ "id": "/p/a/PLAN.md:9:q", "text": "Cut the release", "due": "2026-03-11", "source": "PLAN.md:9", "project": "/p/a", "projectName": "a" }] })),
            ("jobs", json!({ "jobs": [
                { "id": "user:com.me.backup", "label": "com.me.backup", "failed": true, "canControl": true, "lastExitText": "Exited with 1" },
                { "id": "all:com.apple.x", "label": "com.apple.x", "failed": false },
            ] })),
            ("domains", json!({ "domains": [
                { "domain": "example.com", "daysLeft": 5, "autoRenew": false, "expires": "2026-03-15" },
                { "domain": "auto.dev", "daysLeft": 20, "autoRenew": true },
                { "domain": "far.dev", "daysLeft": 200, "autoRenew": false },
                { "domain": "unknown.dev", "daysLeft": null },
            ] })),
            ("ds", json!({ "projects": [
                { "project": "/p/a", "projectName": "a", "behind": 2, "version": "0.1.1", "latest": "0.1.3" },
                { "project": "/p/b", "projectName": "b", "behind": 0, "check": "stale", "stale": 3 },
                { "project": "/p/c", "projectName": "c", "behind": null, "check": "current" },
            ] })),
            ("accounts", json!({ "accounts": [
                { "id": "vercel", "name": "Vercel", "state": "signed-out", "checkedWith": "vercel whoami", "usedByLabel": "3 projects" },
                { "id": "aws", "name": "AWS", "state": "not-installed" },
                { "id": "github", "name": "GitHub", "state": "signed-in" },
            ] })),
        ]);
        let items = build(&src, now());
        let ids: Vec<&str> = items.iter().map(|i| i["id"].as_str().unwrap()).collect();
        assert_eq!(ids.len(), 8, "{ids:?}");
        let todo = find(&items, "todo-overdue:task:/p/a/TODO.md:3:x");
        assert_eq!((todo["detail"].as_str(), todo["source"].as_str(), todo["tone"].as_str()), (Some("Overdue by 2 days"), Some("TODO.md:3"), Some("stop")));
        let plan = find(&items, "plan-due:/p/a/PLAN.md:9:q");
        assert_eq!((plan["detail"].as_str(), plan["source"].as_str()), (Some("Due in 1 day"), Some("PLAN.md:9")));
        let job = find(&items, "job:user:com.me.backup");
        assert_eq!((job["to"].as_str(), job["action"]["cmd"].as_str()), (Some("/jobs/user%3Acom.me.backup"), Some("jobs.start")));
        let urgent = find(&items, "renewal-urgent:example.com");
        assert_eq!((urgent["detail"].as_str(), urgent["tone"].as_str()), (Some("Expires in 5 days, auto renew is not on"), Some("stop")));
        assert_eq!(find(&items, "renewal-auto:auto.dev")["detail"], "Renews by itself in 20 days");
        assert_eq!(find(&items, "renewal-auto:auto.dev")["tone"], "none");
        assert_eq!(find(&items, "ds-behind:/p/a")["to"], "/components/projects/%2Fp%2Fa");
        assert_eq!(find(&items, "ds-stale:/p/b")["action"]["cmd"], "ds.sync");
        let account = find(&items, "account:vercel");
        assert_eq!(account["action"], json!({ "label": "Sign in", "kind": "launch", "cmd": "accounts.signIn", "args": { "id": "vercel" }, "tone": "primary" }));
        assert!(account.get("project").is_none());
    }

    #[test]
    fn nothing_to_report_is_an_empty_list() {
        assert!(build(&Sources::of(vec![]), now()).is_empty());
        assert!(by_kind(&[]).is_empty());
    }

    #[test]
    fn counts_leave_out_what_could_not_be_read() {
        let src = Sources::of(vec![
            ("sessions", json!({ "counts": { "running": 2, "waiting": 1 } })),
            ("repos", json!({ "repos": [{ "changed": 1 }, { "ahead": 0 }, { "behind": 2 }] })),
            ("spaces", json!({ "spaces": [{ "saved": true }, { "saved": false }] })),
            ("projects", json!({ "projects": (0..9).map(|_| json!({ "worktree": false })).chain([json!({ "worktree": true })]).collect::<Vec<_>>() })),
            ("pullsYours", json!({ "yours": [{}, {}] })),
        ]);
        let signed_out = Sources::of(vec![("pullsYours", json!({ "available": false, "yours": [] }))]);
        assert!(counts(&signed_out, 0).get("pulls").is_none(), "unknown is not zero");
        let c = counts(&src, 5);
        assert_eq!(c, json!({ "inbox": 5, "spaces": 1, "projects": 9, "sessions": 3, "pulls": 2, "repos": 2 }));
    }

    #[test]
    fn counts_the_new_screens_from_their_own_lists() {
        let src = Sources::of(vec![
            ("views", json!({ "views": [{ "id": "a" }, { "id": "b" }] })),
            // The shape `agents.list` really sends: session and subagent rows under `rows`, each with `state`, and its own counts.
            ("agents", json!({ "available": true, "rows": [
                { "id": "a", "kind": "session", "state": "running" }, { "id": "b", "kind": "session", "state": "waiting" }, { "id": "c", "kind": "session", "state": "idle" },
                { "id": "a/sub", "kind": "subagent", "state": "running" }, { "id": "d", "kind": "session", "state": "finished" },
            ], "counts": { "running": 1, "waiting": 1, "idle": 1, "finished": 1, "subagents": 1 } })),
            ("reports", json!({ "total": 7, "reports": [{}] })),
        ]);
        let c = counts(&src, 0);
        assert_eq!((c["views"].as_i64(), c["agents"].as_i64(), c["reports"].as_i64()), (Some(2), Some(2), Some(7)));
        // Without counts the rows are read, sessions only: a subagent is part of its session, not a second agent.
        let rows_only = Sources::of(vec![("agents", json!({ "rows": [{ "kind": "session", "state": "running" }, { "kind": "subagent", "state": "running" }, { "kind": "session", "status": "waiting" }] }))]);
        assert_eq!(counts(&rows_only, 0)["agents"], 2);
        let no_total = Sources::of(vec![("reports", json!({ "reports": [{}, {}] }))]);
        assert_eq!(counts(&no_total, 0)["reports"], 2);
        let broken = Sources::of(vec![("views", json!({ "available": false, "reason": "views.json could not be read", "views": [] }))]);
        assert!(counts(&broken, 0).get("views").is_none(), "a source that could not be read leaves its number out");
    }

    #[test]
    fn kinds_are_counted_in_order() {
        let items = vec![json!({ "kind": "Drift" }), json!({ "kind": "Pull request" }), json!({ "kind": "Drift" })];
        assert_eq!(by_kind(&items), vec![json!({ "kind": "Drift", "count": 2 }), json!({ "kind": "Pull request", "count": 1 })]);
    }
}
