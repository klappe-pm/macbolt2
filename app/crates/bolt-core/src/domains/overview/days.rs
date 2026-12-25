//! Today, a past day and the activity timeline: what was done, where it stands now, and the one
//! action that continues it. Built from the other domains' answers and the commit log.

use super::git::{self, Commit, Me};
use super::notices::{follows_other, pull_name, pull_to, ready_to_merge};
use super::sources::{change, clip, enc, flag, launch, nav, num, opt, plural, rows, st, when, Sources};
use chrono::{DateTime, Duration, Local, NaiveDate, TimeZone, Timelike};
use once_cell::sync::Lazy;
use regex::Regex;
use serde_json::{json, Map, Value};
use std::collections::{BTreeMap, HashMap, HashSet};

/// What Today, a day and the timeline read (the notification list is read on its own).
pub const KEYS: &[&str] = &[
    "repos", "projects", "sessions", "prompts", "pullsYours", "prHistory", "plan", "todos", "running", "spaces", "setups", "commands",
    "usageToday", "jobs", "commits",
];

/// A project counts as "worked on recently" for this many days.
const RECENT_DAYS: i64 = 14;
/// At most this many projects, and this many worktrees of them.
const PICKUP_CAP: usize = 40;
const TIMELINE_CAP: usize = 2000;

fn local_day(iso: &str) -> Option<NaiveDate> {
    when(iso).map(|d| d.date_naive())
}

fn folder_name(path: &str) -> &str {
    path.trim_end_matches('/').rsplit('/').next().unwrap_or(path)
}

/// A plan table row can be only a code ("P4"), which tells nobody what to do next.
fn says_something(text: &str) -> bool {
    text.split_whitespace().count() > 1
}

static PASTE_MARK: Lazy<Regex> = Lazy::new(|| Regex::new(r"</?pasted_content[^>]*>").unwrap());

/// The first words of a prompt, without the marks the runtime puts around pasted text.
fn prompt_words(text: &str, max: usize) -> String {
    clip(&PASTE_MARK.replace_all(text, " "), max)
}

/// The other domains' rows, looked up by project.
pub struct Ctx<'a> {
    src: &'a Sources,
    me: Me,
    now: DateTime<Local>,
    repos: HashMap<&'a str, &'a Value>,
    projects: HashMap<&'a str, &'a Value>,
    /// Newest first.
    sessions: HashMap<&'a str, Vec<&'a Value>>,
    /// The operator's open pull requests.
    pulls: HashMap<&'a str, Vec<&'a Value>>,
    next: HashMap<&'a str, Value>,
    servers: HashMap<&'a str, Vec<&'a Value>>,
    agents: HashMap<&'a str, i64>,
    spaces: HashMap<&'a str, &'a Value>,
    commit_by: HashMap<&'a str, &'a str>,
    /// Linked worktree to the project it belongs to, for the projects in `repos`.
    mains: HashMap<&'a str, &'a str>,
    /// Pull requests carry `owner/repo`; this finds the folder on this Mac.
    by_github: HashMap<String, &'a str>,
}

impl<'a> Ctx<'a> {
    pub fn new(src: &'a Sources, commits: &'a [Commit], me: Me, now: DateTime<Local>) -> Ctx<'a> {
        let repos: HashMap<&str, &Value> = src.list("repos", "repos").iter().map(|r| (st(r, "id"), r)).collect();
        let mains = git::mains(src.list("repos", "repos"));
        let mut by_github: HashMap<String, &str> = HashMap::new();
        for r in src.list("repos", "repos") {
            if !flag(r, "linkedWorktree") && !st(r, "github").is_empty() {
                by_github.entry(st(r, "github").to_lowercase()).or_insert(st(r, "id"));
            }
        }
        let projects = src.list("projects", "projects").iter().map(|p| (st(p, "id"), p)).collect();
        let mut sessions: HashMap<&str, Vec<&Value>> = HashMap::new();
        for s in src.list("sessions", "sessions") {
            if !st(s, "project").is_empty() {
                sessions.entry(st(s, "project")).or_default().push(s);
            }
        }
        for list in sessions.values_mut() {
            list.sort_by(|a, b| st(b, "lastActive").cmp(st(a, "lastActive")));
        }
        let mut pulls: HashMap<&str, Vec<&Value>> = HashMap::new();
        for p in src.list("pullsYours", "yours") {
            if st(p, "state") == "open" && !st(p, "project").is_empty() {
                pulls.entry(st(p, "project")).or_default().push(p);
            }
        }
        // The first thing to do next per project: a plan item in progress, else an open one, else a to-do.
        let mut next: HashMap<&str, (u8, Value)> = HashMap::new();
        for item in src.list("plan", "items") {
            // A numbered step is often a line of explanation, so it is only used when there is nothing better.
            let rank = match st(item, "status") {
                _ if st(item, "written") == "numbered step" => 3,
                "in progress" => 0,
                "open" => 1,
                _ => continue,
            };
            let project = st(item, "project");
            if project.is_empty() || flag(item, "done") || st(item, "status") == "blocked" || !says_something(st(item, "text")) || next.get(project).map(|(r, _)| *r <= rank).unwrap_or(false) {
                continue;
            }
            next.insert(project, (rank, json!({ "text": clip(st(item, "text"), 120), "to": format!("/plan/{}", enc(st(item, "id"))), "kind": "Plan" })));
        }
        for item in src.list("todos", "items") {
            let project = st(item, "project");
            if project.is_empty() || flag(item, "done") || st(item, "kind") == "code" || next.get(project).map(|(r, _)| *r <= 2).unwrap_or(false) {
                continue;
            }
            next.insert(project, (2, json!({ "text": clip(st(item, "text"), 120), "to": format!("/todos/{}", enc(st(item, "id"))), "kind": "To-do" })));
        }
        let mut servers: HashMap<&str, Vec<&Value>> = HashMap::new();
        for s in src.list("running", "servers") {
            servers.entry(st(s, "project")).or_default().push(s);
        }
        let mut agents: HashMap<&str, i64> = HashMap::new();
        for a in src.list("running", "agents") {
            *agents.entry(st(a, "project")).or_default() += 1;
        }
        let mut spaces: HashMap<&str, &Value> = HashMap::new();
        for s in src.list("spaces", "spaces") {
            for p in rows(s, "projects") {
                let Some(p) = p.as_str() else { continue };
                // A space the operator saved wins over the default one of the project.
                if flag(s, "saved") || !spaces.contains_key(p) {
                    spaces.insert(p, s);
                }
            }
        }
        let commit_by = commits.iter().map(|c| (c.short.as_str(), c.by.as_str())).collect();
        Ctx { src, me, now, repos, projects, sessions, pulls, next: next.into_iter().map(|(k, (_, v))| (k, v)).collect(), servers, agents, spaces, commit_by, mains, by_github }
    }

    fn name_of(&self, project: &'a str) -> &'a str {
        if let Some(p) = self.projects.get(project) {
            let name = st(p, "name");
            if !name.is_empty() {
                return name;
            }
        }
        if let Some(r) = self.repos.get(project) {
            return st(r, "name");
        }
        folder_name(project)
    }

    /// The project a folder's work counts for: itself, or the main checkout of a linked worktree.
    fn fold<'b>(&self, project: &'b str) -> &'b str
    where
        'a: 'b,
    {
        self.mains.get(project).copied().unwrap_or(project)
    }

    /// The folder on this Mac a pull request belongs to (empty when its repository is not here) and its name.
    fn pull_project(&self, p: &Value) -> (String, String) {
        let own = st(p, "project");
        let project = if own.is_empty() { self.by_github.get(&st(p, "repo").to_lowercase()).copied().unwrap_or("") } else { self.fold(own) };
        if project.is_empty() { (String::new(), st(p, "repoName").to_string()) } else { (project.to_string(), self.name_of_owned(project, folder_name(project))) }
    }

    /// Adds `worktreeOf` and `known` to rows that carry a `project`.
    pub fn mark(&self, rows: &mut [Value]) {
        git::mark(rows, &self.mains, &|p| self.known(p));
    }

    fn known(&self, project: &str) -> bool {
        self.repos.contains_key(project) || self.projects.contains_key(project)
    }

    /// The open pull request that belongs to what is checked out: same branch first, then the one in most trouble.
    fn pull_of(&self, project: &str) -> Option<&'a Value> {
        let list = self.pulls.get(project)?;
        let branch = self.repos.get(project).map(|r| st(r, "branch")).unwrap_or("");
        list.iter()
            .find(|p| !branch.is_empty() && st(p, "branch") == branch)
            .or_else(|| list.iter().find(|p| st(&p["checks"], "state") == "fail"))
            .or_else(|| list.iter().find(|p| ready_to_merge(p)))
            .or_else(|| list.first())
            .copied()
    }

    /// One project as it stands now, with the one action that continues it.
    pub fn row(&self, project: &'a str) -> Value {
        let repo = self.repos.get(project).copied().unwrap_or(&Value::Null);
        let proj = self.projects.get(project).copied().unwrap_or(&Value::Null);
        let name = self.name_of(project);
        let session = self.sessions.get(project).and_then(|l| l.first()).copied();
        let pull = self.pull_of(project);
        let servers = self.servers.get(project).map(|v| v.as_slice()).unwrap_or(&[]);
        let agents = self.agents.get(project).copied().unwrap_or(0);
        let space = self.spaces.get(project).copied();
        let (changed, ahead, behind) = (num(repo, "changed"), num(repo, "ahead"), num(repo, "behind"));

        let commit_at = when(st(repo, "lastCommitAt"));
        let session_at = session.and_then(|s| when(st(s, "lastActive")));
        let session_newer = match (session_at, commit_at) {
            (Some(s), Some(c)) => s >= c,
            (Some(_), None) => true,
            _ => false,
        };
        let last = if session_newer { session.map(|s| st(s, "lastActive")).unwrap_or("") } else { st(repo, "lastCommitAt") };
        let (by, did, did_to) = if session_newer {
            let s = session.unwrap();
            (st(s, "runtime").to_string(), clip(st(s, "title"), 110), format!("/sessions/{}", enc(st(s, "id"))))
        } else {
            let short = st(repo, "lastCommitHash");
            let by = self
                .commit_by
                .get(short.get(..7).unwrap_or(short))
                .map(|b| b.to_string())
                .unwrap_or_else(|| git::by(st(repo, "lastCommitAuthor"), "", "", &self.me));
            (by, clip(st(repo, "lastCommitSubject"), 110), format!("/repos/{}", enc(project)))
        };

        let (suggested, tone) = self.suggest(project, repo, proj, session, pull, servers, space);
        let to = if self.known(project) {
            format!("/projects/{}", enc(project))
        } else {
            session.map(|s| format!("/sessions/{}", enc(st(s, "id")))).unwrap_or_else(|| "/sessions".to_string())
        };
        let next = self.next.get(project);
        let mut m = Map::new();
        m.insert("id".into(), json!(project));
        m.insert("project".into(), json!(project));
        m.insert("projectName".into(), json!(name));
        m.insert("known".into(), json!(self.known(project)));
        m.insert("to".into(), json!(to));
        m.insert("suggested".into(), suggested);
        m.insert("tone".into(), opt(tone));
        m.insert("branch".into(), opt(st(repo, "branch")));
        m.insert("lastWorked".into(), opt(last));
        m.insert("by".into(), opt(&by));
        m.insert("did".into(), opt(&did));
        m.insert("didTo".into(), json!(did_to));
        m.insert("next".into(), next.map(|n| n["text"].clone()).unwrap_or(Value::Null));
        m.insert("nextTo".into(), next.map(|n| n["to"].clone()).unwrap_or(Value::Null));
        m.insert("nextKind".into(), next.map(|n| n["kind"].clone()).unwrap_or(Value::Null));
        m.insert("changed".into(), json!(changed));
        m.insert("unpushed".into(), json!(ahead));
        m.insert("behind".into(), json!(behind));
        m.insert("repoTo".into(), if repo.is_null() { Value::Null } else { json!(format!("/repos/{}", enc(project))) });
        m.insert("pr".into(), pull.map(|p| json!(format!("#{}", num(p, "number")))).unwrap_or(Value::Null));
        m.insert("prTitle".into(), pull.map(|p| json!(clip(st(p, "title"), 90))).unwrap_or(Value::Null));
        m.insert("prTo".into(), pull.map(|p| json!(pull_to(p))).unwrap_or(Value::Null));
        m.insert("checks".into(), pull.map(|p| opt(st(&p["checks"], "state"))).unwrap_or(Value::Null));
        m.insert("checksText".into(), pull.map(|p| json!(checks_text(&p["checks"]))).unwrap_or(Value::Null));
        m.insert("running".into(), json!(servers.len() as i64 + agents));
        m.insert("servers".into(), json!(servers.len()));
        m.insert("agents".into(), json!(agents));
        m.insert("space".into(), space.map(|s| opt(st(s, "name"))).unwrap_or(Value::Null));
        m.insert("spaceTo".into(), space.map(|s| json!(format!("/spaces/{}", enc(st(s, "id"))))).unwrap_or(Value::Null));
        m.insert("spaceSaved".into(), json!(space.map(|s| flag(s, "saved")).unwrap_or(false)));
        m.insert("session".into(), session.map(|s| json!(st(s, "id"))).unwrap_or(Value::Null));
        m.insert("sessionStatus".into(), session.map(|s| opt(st(s, "status"))).unwrap_or(Value::Null));
        m.insert("sessionTo".into(), session.map(|s| json!(format!("/sessions/{}", enc(st(s, "id"))))).unwrap_or(Value::Null));
        Value::Object(m)
    }

    #[allow(clippy::too_many_arguments)]
    fn suggest(&self, project: &str, repo: &Value, proj: &Value, session: Option<&Value>, pull: Option<&Value>, servers: &[&Value], space: Option<&Value>) -> (Value, &'static str) {
        let repo_to = format!("/repos/{}", enc(project));
        let live = self.sessions.get(project).map(|l| l.as_slice()).unwrap_or(&[]);
        if let Some(s) = live.iter().find(|s| st(s, "status") == "waiting") {
            return (launch("Answer", "sessions.show", json!({ "id": st(s, "id") }), project, "primary"), "act");
        }
        if num(repo, "conflicts") > 0 {
            return (nav(&format!("Resolve {}", plural(num(repo, "conflicts"), "conflict")), &repo_to), "stop");
        }
        if let Some(p) = pull.filter(|p| st(&p["checks"], "state") == "fail") {
            return (nav(&format!("See checks on #{}", num(p, "number")), &pull_to(p)), "stop");
        }
        if let Some(s) = live.iter().find(|s| st(s, "status") == "running") {
            return (launch("Show session", "sessions.show", json!({ "id": st(s, "id") }), project, "go"), "go");
        }
        let ahead = num(repo, "ahead");
        if ahead > 0 && follows_other(repo) {
            return (nav(&format!("Publish {}", plural(ahead, "commit")), &repo_to), "act");
        }
        if ahead > 0 && num(repo, "behind") > 0 {
            return (nav("Review diverged branch", &repo_to), "warn");
        }
        if ahead > 0 {
            return (change(&format!("Push {}", plural(ahead, "commit")), "repos.push", json!({ "id": project }), project, "primary"), "act");
        }
        if let Some(p) = pull.filter(|p| ready_to_merge(p)) {
            return (change(&format!("Merge #{}", num(p, "number")), "pulls.merge", json!({ "id": st(p, "id"), "method": "merge", "head": st(p, "headOid") }), project, "primary"), "act");
        }
        let changed = num(repo, "changed");
        if let Some(s) = session {
            let recent = when(st(s, "lastActive")).map(|at| self.now - at <= Duration::days(7)).unwrap_or(false);
            let newer = when(st(repo, "lastCommitAt")).zip(when(st(s, "lastActive"))).map(|(c, a)| a >= c).unwrap_or(true);
            if st(s, "status") == "ended" && flag(s, "canResume") && recent && (changed > 0 || newer) {
                return (launch("Resume session", "sessions.resume", json!({ "id": st(s, "id") }), project, ""), "");
            }
        }
        if changed > 0 {
            return (nav(&format!("Review {}", plural(changed, "change")), &repo_to), "");
        }
        if num(repo, "behind") > 0 {
            return (change(&format!("Pull {}", num(repo, "behind")), "repos.pull", json!({ "id": project }), project, ""), "");
        }
        if let Some(s) = servers.iter().find(|s| !st(s, "url").is_empty()) {
            return (launch(&format!("Open :{}", num(s, "port")), "running.open", json!({ "id": st(s, "id") }), project, "go"), "go");
        }
        if let Some(s) = space.filter(|s| flag(s, "saved")) {
            return (launch("Open space", "spaces.launch", json!({ "id": st(s, "id") }), project, ""), "");
        }
        if let Some(script) = proj.get("devScript").filter(|d| d.is_object()) {
            return (launch("Start dev", "projects.run", json!({ "id": project, "script": st(script, "id") }), project, ""), "");
        }
        if self.known(project) {
            return (launch("Open terminal", "projects.open", json!({ "id": project, "target": "terminal" }), project, ""), "");
        }
        match session {
            Some(s) => (nav("Open session", &format!("/sessions/{}", enc(st(s, "id")))), ""),
            None => (nav("See sessions", "/sessions"), ""),
        }
    }

}

pub fn checks_text(c: &Value) -> String {
    if num(c, "total") == 0 && st(c, "state") != "fail" && st(c, "state") != "pending" && st(c, "state") != "pass" {
        return "None".to_string();
    }
    if num(c, "fail") > 0 || st(c, "state") == "fail" {
        return format!("{} failing", num(c, "fail").max(1));
    }
    if num(c, "pending") > 0 || st(c, "state") == "pending" {
        return format!("{} running", num(c, "pending").max(1));
    }
    format!("{} pass", num(c, "pass"))
}

/// One row per project worked on in the last two weeks, most recent first. Work in a linked worktree
/// counts for its project; the worktrees themselves follow as their own rows with `worktreeOf` set.
pub fn pickup(ctx: &Ctx) -> Vec<Value> {
    let cutoff = ctx.now - Duration::days(RECENT_DAYS);
    let recent = |iso: &str| when(iso).map(|d| d >= cutoff).unwrap_or(false);
    let mut seen: HashSet<&str> = HashSet::new();
    let mut picked: Vec<&str> = Vec::new();
    let mut pick = |p| {
        if seen.insert(p) {
            picked.push(p);
        }
    };
    for r in ctx.src.list("repos", "repos") {
        if recent(st(r, "lastCommitAt")) {
            pick(st(r, "id"));
        }
    }
    for s in ctx.src.list("sessions", "sessions") {
        if flag(s, "projectKnown") && !st(s, "project").is_empty() && recent(st(s, "lastActive")) {
            pick(st(s, "project"));
        }
    }
    for main in picked.clone().iter().filter_map(|p| ctx.mains.get(p)) {
        if seen.insert(main) {
            picked.push(main);
        }
    }
    let at = |r: &Value| when(st(r, "lastWorked")).map(|d| d.timestamp()).unwrap_or(0);
    let newest_first = |rows: &mut Vec<Value>| rows.sort_by_key(|r| std::cmp::Reverse(at(r)));
    let (mut trees, mut projects): (Vec<Value>, Vec<Value>) = picked.into_iter().map(|p| ctx.row(p)).partition(|r| ctx.mains.contains_key(st(r, "id")));
    newest_first(&mut trees);
    for t in &mut trees {
        let main = ctx.mains[st(t, "id")];
        t["worktreeOf"] = json!(main);
        t["worktreeOfName"] = json!(ctx.name_of(main));
    }
    for p in &mut projects {
        let own: Vec<&Value> = trees.iter().filter(|t| t["worktreeOf"] == p["id"]).collect();
        p["worktrees"] = json!(own.len());
        p["worktreesOpen"] = json!(own.iter().filter(|t| num(t, "changed") > 0 || num(t, "unpushed") > 0).count());
        // The project was last worked on wherever its newest work happened.
        if let Some(t) = own.first().filter(|t| at(t) > at(p)) {
            for key in ["lastWorked", "by", "did", "didTo"] {
                p[key] = t[key].clone();
            }
        }
    }
    newest_first(&mut projects);
    // Two folders can have the same name: say which one with the folder it is in.
    let mut names: HashMap<String, usize> = HashMap::new();
    for p in &projects {
        *names.entry(st(p, "projectName").to_string()).or_default() += 1;
    }
    for p in &mut projects {
        let name = st(p, "projectName").to_string();
        if names[&name] > 1 {
            let parent = st(p, "id").trim_end_matches('/').rsplit('/').nth(1).unwrap_or("").to_string();
            p["projectName"] = json!(format!("{parent}/{name}"));
        }
    }
    projects.truncate(PICKUP_CAP);
    trees.truncate(PICKUP_CAP);
    projects.extend(trees);
    projects
}

/// Things that can be started from Today: spaces, session setups and the commands used most recently.
pub fn start(ctx: &Ctx) -> Vec<Value> {
    let src = ctx.src;
    let mut out = Vec::new();
    let space_row = |s: &Value| {
        let id = st(s, "id");
        let project = st(s, "project");
        let names: Vec<&str> = rows(s, "projectNames").iter().filter_map(|n| n.as_str()).collect();
        let problem = st(s, "firstProblem");
        let detail = if problem.is_empty() { format!("{} in {}", plural(num(s, "items"), "step"), if names.is_empty() { "no project".to_string() } else { names.join(", ") }) } else { clip(problem, 100) };
        json!({
            "id": format!("space:{id}"), "kind": "Space", "name": st(s, "name"), "detail": detail,
            "project": opt(project), "projectName": opt(names.first().copied().unwrap_or("")),
            "to": format!("/spaces/{}", enc(id)), "last": opt(st(s, "lastOpened")), "used": num(s, "opens"),
            "action": launch("Open space", "spaces.launch", json!({ "id": id }), project, if flag(s, "saved") { "primary" } else { "" }),
        })
    };
    let all_spaces = src.list("spaces", "spaces");
    let mut saved: Vec<&Value> = all_spaces.iter().filter(|s| flag(s, "saved") || num(s, "opens") > 0).collect();
    saved.sort_by(|a, b| st(b, "lastOpened").cmp(st(a, "lastOpened")));
    for s in saved.into_iter().take(12) {
        out.push(space_row(s));
    }
    // The untouched default space of a project is not listed: its project is already a row of "Pick up".
    for s in src.list("setups", "setups") {
        let id = st(s, "id");
        let project = st(s, "projectPath");
        let problems = rows(s, "problems");
        let to = format!("/setups/{}", enc(id));
        let action = if problems.is_empty() { launch("Start session", "sessions.new", json!({ "setup": id }), project, "primary") } else { nav("Fix setup", &to) };
        out.push(json!({
            "id": format!("setup:{id}"), "kind": "Setup", "name": st(s, "name"),
            "detail": if problems.is_empty() { clip(st(s, "command"), 110) } else { clip(problems[0].as_str().unwrap_or("This setup has a problem"), 110) },
            "project": opt(project), "projectName": opt(st(s, "projectName")), "to": to, "last": Value::Null, "used": Value::Null, "action": action,
        }));
    }
    let mut used: Vec<&Value> = src.list("commands", "commands").iter().filter(|c| num(c, "timesUsed") > 0).collect();
    used.sort_by(|a, b| st(b, "lastUsed").cmp(st(a, "lastUsed")));
    for c in used.into_iter().take(8) {
        let id = st(c, "id");
        let to = format!("/commands/{}", enc(id));
        let project = if st(c, "project").is_empty() { st(c, "lastProject") } else { st(c, "project") };
        let needs_values = !rows(c, "asksFor").is_empty();
        let action = if needs_values { nav("Fill in and run", &to) } else { launch("Run", "commands.run", json!({ "id": id }), project, if flag(c, "danger") { "stop" } else { "" }) };
        out.push(json!({
            "id": format!("command:{id}"), "kind": "Command", "name": st(c, "title"), "detail": clip(st(c, "command"), 110),
            "project": opt(project), "projectName": opt(if project.is_empty() { "" } else { folder_name(project) }),
            "to": to, "last": opt(st(c, "lastUsed")), "used": num(c, "timesUsed"), "action": action,
        }));
    }
    out
}

/// Servers and agent sessions running now, each with its Open or Show and its Stop action. Servers
/// first, then the sessions that wait for an answer, then the ones at work.
pub fn running(src: &Sources) -> Vec<Value> {
    let mut out = Vec::new();
    let sessions: HashMap<i64, &Value> = src.list("sessions", "sessions").iter().filter(|s| st(s, "status") != "ended" && num(s, "pid") > 0).map(|s| (num(s, "pid"), s)).collect();
    for (list, kind) in [("servers", "Server"), ("agents", "Agent")] {
        // A helper process of an agent is part of the session above it.
        for p in src.list("running", list).iter().filter(|p| kind == "Server" || num(p, "parentAgentPid") == 0) {
            let pid = num(p, "pid");
            let project = st(p, "project");
            let session = sessions.get(&pid).copied().filter(|_| kind == "Agent");
            let waiting = session.map(|s| st(s, "status") == "waiting").unwrap_or(false);
            let open = if kind == "Server" && !st(p, "url").is_empty() {
                launch(&format!("Open :{}", num(p, "port")), "running.open", json!({ "id": st(p, "id") }), project, "go")
            } else if let Some(s) = session {
                launch(if waiting { "Answer" } else { "Show" }, "sessions.show", json!({ "id": st(s, "id") }), project, if waiting { "primary" } else { "go" })
            } else {
                Value::Null
            };
            out.push(json!({
                "id": st(p, "id"), "pid": pid, "kind": kind, "name": st(p, "name"), "project": opt(project), "projectName": opt(st(p, "projectName")),
                "port": p.get("port").cloned().unwrap_or(Value::Null), "url": opt(st(p, "url")), "exposed": flag(p, "exposed"),
                "started": opt(st(p, "started")), "upSeconds": num(p, "upSeconds"), "to": format!("/running/{pid}"),
                "title": session.map(|s| json!(clip(st(s, "title"), 90))).unwrap_or(Value::Null), "waiting": waiting,
                "open": open, "stop": change("Stop", "running.stop", json!({ "pid": pid }), project, "stop"),
            }));
        }
    }
    // What belongs to a project before what does not (test browsers, stray databases).
    out.sort_by_key(|r| (r["project"].is_null(), st(r, "kind") != "Server", !flag(r, "waiting"), r["open"].is_null()));
    out
}

fn pull_events(src: &Sources) -> Vec<(String, &'static str, &Value)> {
    let mut seen: HashSet<(String, &str)> = HashSet::new();
    let mut out = Vec::new();
    for (key, field) in [("pullsYours", "yours"), ("prHistory", "pulls")] {
        for p in src.list(key, field) {
            let id = st(p, "id").to_string();
            if !st(p, "createdAt").is_empty() && seen.insert((id.clone(), "Opened")) {
                out.push((st(p, "createdAt").to_string(), "Opened", p));
            }
            if !st(p, "mergedAt").is_empty() && seen.insert((id.clone(), "Merged")) {
                out.push((st(p, "mergedAt").to_string(), "Merged", p));
            } else if !st(p, "closedAt").is_empty() && seen.insert((id.clone(), "Closed")) {
                out.push((st(p, "closedAt").to_string(), "Closed", p));
            }
        }
    }
    out
}

/// A slash command on its own ("/clear", "/model"): the same rule as the prompt history screen, which hides
/// them unless asked, so a count that links there counts what it lists.
fn bare_command(p: &Value) -> bool {
    static BARE: Lazy<Regex> = Lazy::new(|| Regex::new(r"^/[A-Za-z0-9_:-]+$").unwrap());
    let full = if st(p, "full").is_empty() { st(p, "text") } else { st(p, "full") };
    BARE.is_match(full.trim())
}

fn hour_of(iso: &str) -> Option<usize> {
    when(iso).map(|d| d.hour() as usize)
}

#[derive(Default)]
struct DayStats<'a> {
    commits: Vec<&'a Commit>,
    sessions: Vec<&'a Value>,
    prompts: i64,
    /// Time, text and id of the first prompt that said something.
    first_prompt: Option<(&'a str, &'a str, &'a str)>,
    opened: Vec<&'a Value>,
    merged: Vec<&'a Value>,
    name: String,
    times: Vec<i64>,
    by: Vec<String>,
}

/// What was done on one day, per project, and where each of those projects stands now.
pub fn day_view(ctx: &Ctx, commits: &[Commit], day: NaiveDate) -> Value {
    let src = ctx.src;
    let today = ctx.now.date_naive();
    let on_day = |iso: &str| local_day(iso) == Some(day);
    let mut hours = vec![[0i64; 4]; 24]; // commits, sessions, prompts, pulls
    let mut per: BTreeMap<String, DayStats> = BTreeMap::new();
    let stamp = |iso: &str| when(iso).map(|d| d.timestamp()).unwrap_or(0);
    let add_by = |d: &mut DayStats, who: &str| {
        if !who.is_empty() && !d.by.iter().any(|b| b == who) {
            d.by.push(who.to_string());
        }
    };

    let day_text = day.format("%Y-%m-%d").to_string();
    let mut commit_list = Vec::new();
    for c in commits.iter().filter(|c| on_day(&c.at)) {
        if let Some(h) = hour_of(&c.at) {
            hours[h][0] += 1;
        }
        let d = per.entry(ctx.fold(&c.project).to_string()).or_default();
        d.name = c.project_name.clone();
        d.times.push(stamp(&c.at));
        add_by(d, &c.by);
        d.commits.push(c);
        commit_list.push(commit_row(ctx, c));
    }

    // Prompts typed that day say which sessions were worked in, and give each its first words.
    let mut prompts_by_session: HashMap<&str, (i64, &str, &str)> = HashMap::new();
    for p in src.list("prompts", "prompts").iter().filter(|p| on_day(st(p, "time"))) {
        // A bare command ("/clear") is counted nowhere: the prompt history the counts lead to hides them.
        let counted = !bare_command(p);
        if let (true, Some(h)) = (counted, hour_of(st(p, "time"))) {
            hours[h][2] += 1;
        }
        let project = ctx.fold(st(p, "project"));
        // "/clear" and friends are typed at the session, they do not say what the work was.
        let says = !st(p, "text").trim_start().starts_with('/');
        if !project.is_empty() {
            let d = per.entry(project.to_string()).or_default();
            if counted {
                d.prompts += 1;
            }
            d.times.push(stamp(st(p, "time")));
            if says && d.first_prompt.map(|(t, _, _)| st(p, "time") < t).unwrap_or(true) {
                d.first_prompt = Some((st(p, "time"), st(p, "text"), st(p, "id")));
            }
        }
        let e = prompts_by_session.entry(st(p, "sessionId")).or_insert((0, "", ""));
        if counted {
            e.0 += 1;
        }
        if says && (e.1.is_empty() || st(p, "time") < e.1) {
            e.1 = st(p, "time");
            e.2 = st(p, "text");
        }
    }

    let mut session_list = Vec::new();
    for s in src.list("sessions", "sessions") {
        let typed = prompts_by_session.get(st(s, "id"));
        if !(on_day(st(s, "started")) || on_day(st(s, "lastActive")) || typed.is_some()) {
            continue;
        }
        if on_day(st(s, "started")) {
            if let Some(h) = hour_of(st(s, "started")) {
                hours[h][1] += 1;
            }
        }
        let project = st(s, "project");
        if !project.is_empty() {
            let d = per.entry(ctx.fold(project).to_string()).or_default();
            if d.name.is_empty() {
                d.name = st(s, "projectName").to_string();
            }
            for t in ["started", "lastActive"] {
                if on_day(st(s, t)) {
                    d.times.push(stamp(st(s, t)));
                }
            }
            add_by(d, st(s, "runtime"));
            d.sessions.push(s);
        }
        session_list.push(json!({
            "id": st(s, "id"), "title": clip(st(s, "title"), 110), "runtime": st(s, "runtime"), "status": st(s, "status"), "canResume": flag(s, "canResume"),
            "project": opt(project), "projectName": opt(st(s, "projectName")), "started": opt(st(s, "started")), "lastActive": opt(st(s, "lastActive")),
            "prompts": typed.map(|t| t.0).unwrap_or(0), "firstPrompt": typed.map(|t| opt(&prompt_words(t.2, 160))).unwrap_or(Value::Null),
            "turns": num(s, "turns"), "to": format!("/sessions/{}", enc(st(s, "id"))),
        }));
    }

    let mut pull_list = Vec::new();
    for (at, event, p) in pull_events(src) {
        if !on_day(&at) {
            continue;
        }
        if let Some(h) = hour_of(&at) {
            hours[h][3] += 1;
        }
        // A pull request whose repository is not on this Mac is grouped under the repository's name.
        let (project, name) = ctx.pull_project(p);
        let d = per.entry(if project.is_empty() { format!("github:{}", st(p, "repo")) } else { project.clone() }).or_default();
        if d.name.is_empty() {
            d.name = name.clone();
        }
        d.times.push(stamp(&at));
        match event {
            "Opened" => d.opened.push(p),
            "Merged" => d.merged.push(p),
            _ => {}
        }
        pull_list.push(json!({
            "id": format!("{}:{}", st(p, "id"), event), "event": event, "at": at, "name": pull_name(p), "title": clip(st(p, "title"), 110),
            "branch": opt(st(p, "branch")), "project": opt(&project), "projectName": opt(&name), "to": pull_to(p),
        }));
    }
    pull_list.sort_by_key(|p| std::cmp::Reverse(stamp(st(p, "at"))));

    // Without GitHub's answer the numbers are unknown, not zero.
    let pulls_read = src.answered("prHistory");
    let mut totals = [0i64; 8]; // commits, sessions, prompts, opened, merged, files, additions, deletions
    let mut projects = Vec::new();
    for (key, d) in &per {
        let on_mac = !key.starts_with("github:");
        let mut row = if on_mac { ctx.row(key.as_str()) } else { Value::Object(Map::new()) };
        let files: i64 = d.commits.iter().map(|c| c.files).sum();
        let additions: i64 = d.commits.iter().map(|c| c.additions).sum();
        let deletions: i64 = d.commits.iter().map(|c| c.deletions).sum();
        // What was done first that day, and the record behind it. A commit has no screen of its own, so it
        // leads to that day's commits of the project.
        let (did, did_to, did_kind) = match (d.first_prompt, d.commits.first(), d.sessions.first(), d.merged.first().or(d.opened.first())) {
            (Some((_, text, id)), _, _, _) => (prompt_words(text, 140), format!("/prompts/{}", enc(id)), "Prompt"),
            (None, Some(c), _, _) => (clip(&c.subject, 140), format!("/yesterday?day={day_text}&part=commits&project={}", enc(key)), "Commit"),
            (None, None, Some(s), _) => (clip(st(s, "title"), 140), format!("/sessions/{}", enc(st(s, "id"))), "Session"),
            (None, None, None, Some(p)) => (clip(st(p, "title"), 140), pull_to(p), "Pull request"),
            _ => (String::new(), String::new(), ""),
        };
        let m = row.as_object_mut().unwrap();
        if !on_mac {
            let first_pull = d.merged.first().or(d.opened.first()).copied().unwrap_or(&Value::Null);
            let to = pull_to(first_pull);
            m.insert("id".into(), json!(key));
            m.insert("project".into(), Value::Null);
            m.insert("projectName".into(), json!(d.name));
            m.insert("known".into(), json!(false));
            m.insert("suggested".into(), nav("Open pull request", &to));
            m.insert("to".into(), json!(to));
        } else if st(&Value::Object(m.clone()), "projectName").is_empty() && !d.name.is_empty() {
            m.insert("projectName".into(), json!(d.name));
        }
        m.insert("commits".into(), json!(d.commits.len()));
        m.insert("sessions".into(), json!(d.sessions.len()));
        m.insert("prompts".into(), json!(d.prompts));
        m.insert("opened".into(), if pulls_read { json!(d.opened.len()) } else { Value::Null });
        m.insert("merged".into(), if pulls_read { json!(d.merged.len()) } else { Value::Null });
        m.insert("filesChanged".into(), json!(files));
        m.insert("additions".into(), json!(additions));
        m.insert("deletions".into(), json!(deletions));
        m.insert("first".into(), d.times.iter().min().and_then(|t| Local.timestamp_opt(*t, 0).single()).map(|t| json!(t.to_rfc3339())).unwrap_or(Value::Null));
        m.insert("last".into(), d.times.iter().max().and_then(|t| Local.timestamp_opt(*t, 0).single()).map(|t| json!(t.to_rfc3339())).unwrap_or(Value::Null));
        m.insert("doneBy".into(), json!(d.by));
        m.insert("didThen".into(), opt(&did));
        m.insert("didThenTo".into(), opt(&did_to));
        m.insert("didThenKind".into(), opt(did_kind));
        // The same facts one by one, for a table with one value per cell.
        let none = Value::Null;
        let repo = if on_mac { ctx.repos.get(key.as_str()).copied().unwrap_or(&none) } else { &none };
        let pull = if on_mac { ctx.pull_of(key) } else { None };
        m.insert("waiting".into(), json!(on_mac && ctx.sessions.get(key.as_str()).is_some_and(|l| l.iter().any(|s| st(s, "status") == "waiting"))));
        m.insert("conflicts".into(), json!(num(repo, "conflicts")));
        m.insert("changed".into(), json!(num(repo, "changed")));
        m.insert("unpushed".into(), json!(num(repo, "ahead")));
        m.insert("pr".into(), pull.map(|p| json!(format!("#{}", num(p, "number")))).unwrap_or(Value::Null));
        m.insert("prTo".into(), pull.map(|p| json!(pull_to(p))).unwrap_or(Value::Null));
        m.insert("checks".into(), pull.map(|p| p["checks"]["state"].clone()).unwrap_or(Value::Null));
        m.insert("checksText".into(), pull.map(|p| json!(checks_text(&p["checks"]))).unwrap_or(Value::Null));
        for (i, n) in [d.commits.len() as i64, d.sessions.len() as i64, d.prompts, d.opened.len() as i64, d.merged.len() as i64, files, additions, deletions].into_iter().enumerate() {
            totals[i] += n;
        }
        projects.push(row);
    }
    projects.sort_by_key(|r| std::cmp::Reverse(when(st(r, "last")).map(|d| d.timestamp()).unwrap_or(0)));

    let by_hour: Vec<Value> = hours.iter().enumerate().map(|(h, n)| json!({ "hour": format!("{h:02}"), "commits": n[0], "sessions": n[1], "prompts": n[2], "pulls": n[3] })).collect();
    let sessions_listed = session_list.len();
    let oldest = today - Duration::days(super::sources::WINDOW_DAYS - 1);
    json!({
        "day": day_text,
        "weekday": day.format("%A").to_string(),
        "isToday": day == today,
        "previous": if day > oldest { json!((day - Duration::days(1)).format("%Y-%m-%d").to_string()) } else { Value::Null },
        "next": if day < today { json!((day + Duration::days(1)).format("%Y-%m-%d").to_string()) } else { Value::Null },
        "projects": projects,
        "commits": commit_list,
        "sessions": session_list,
        "pulls": pull_list,
        "byHour": by_hour,
        "totals": {
            // Every session listed, with a project or not, so the count matches the list it opens.
            "projects": per.len(), "commits": totals[0], "sessions": sessions_listed, "prompts": hours.iter().map(|h| h[2]).sum::<i64>(),
            "opened": if pulls_read { json!(totals[3]) } else { Value::Null }, "merged": if pulls_read { json!(totals[4]) } else { Value::Null }, "filesChanged": totals[5], "additions": totals[6], "deletions": totals[7],
        },
        // The same names the notes and `reads` rows use, so one number traces to one command.
        "reads": {
            "commits": super::sources::command_of("commits"), "sessions": super::sources::command_of("sessions"),
            "prompts": super::sources::command_of("prompts"), "pulls": super::sources::command_of("prHistory"),
        },
    })
}

impl<'a> Ctx<'a> {
    /// The display name of a project that may not be in the lists any more.
    fn name_of_owned(&self, project: &str, fallback: &str) -> String {
        if let Some(p) = self.projects.get(project) {
            if !st(p, "name").is_empty() {
                return st(p, "name").to_string();
            }
        }
        if let Some(r) = self.repos.get(project) {
            return st(r, "name").to_string();
        }
        fallback.to_string()
    }
}

/// One commit as a table row. It leads to its repository: MacBolt has no screen for one commit.
pub fn commit_row(ctx: &Ctx, c: &Commit) -> Value {
    json!({
        "id": c.sha, "short": c.short, "at": c.at, "subject": c.subject, "by": c.by, "merge": c.merge, "files": c.files,
        "additions": c.additions, "deletions": c.deletions, "project": c.project, "projectName": ctx.name_of_owned(&c.project, &c.project_name),
        "to": format!("/repos/{}", enc(&c.project)),
    })
}

/// Every commit of the last `days` days (today counted as one), newest first: the rows behind the
/// commit counts, for panels.
pub fn commits_since(ctx: &Ctx, commits: &[Commit], days: i64) -> Vec<Value> {
    let first = ctx.now.date_naive() - Duration::days(days - 1);
    commits.iter().filter(|c| local_day(&c.at).map(|d| d >= first).unwrap_or(false)).map(|c| commit_row(ctx, c)).collect()
}

/// The few facts beside Today's chart. Each one leads to the screen that holds the detail and names
/// the command it was counted from.
pub fn facts(src: &Sources, view: &Value) -> Vec<Value> {
    let t = &view["totals"];
    let reads = &view["reads"];
    let day = st(view, "day");
    let list = |kind: &str| format!("/activity?days=30&day={day}&kind={}", enc(kind));
    let fact = |field: &str, value: Value, to: String, source: &str| json!({ "field": field, "value": value, "to": to, "source": source });
    let mut out = vec![
        fact("Commits", json!(num(t, "commits")), list("Commit"), st(reads, "commits")),
        fact("Files changed", json!(num(t, "filesChanged")), list("Commit"), st(reads, "commits")),
        fact("Lines added", json!(num(t, "additions")), list("Commit"), st(reads, "commits")),
        fact("Lines removed", json!(num(t, "deletions")), list("Commit"), st(reads, "commits")),
        fact("Sessions worked in", json!(num(t, "sessions")), format!("/yesterday?day={day}&part=sessions"), st(reads, "sessions")),
        fact("Prompts typed", json!(num(t, "prompts")), format!("/prompts?day={day}"), st(reads, "prompts")),
    ];
    if t["opened"].is_number() {
        out.push(fact("Pull requests opened", json!(num(t, "opened")), list("Pull request"), st(reads, "pulls")));
        out.push(fact("Pull requests merged", json!(num(t, "merged")), list("Pull request"), st(reads, "pulls")));
    }
    let usage = src.get("usageToday");
    if flag(view, "isToday") && usage.get("totals").is_some() && usage.get("available").and_then(|a| a.as_bool()).unwrap_or(true) {
        let u = &usage["totals"];
        let to = format!("/usage/days/{day}");
        let mut tokens = fact("Tokens used", u.get("tokens").cloned().unwrap_or(Value::Null), to.clone(), "usage.day");
        tokens["format"] = json!("count");
        out.push(tokens);
        if let Some(cost) = u.get("cost").filter(|c| c.is_number()) {
            let mut row = fact("Estimated cost", cost.clone(), to, "usage.day");
            row["format"] = json!("money");
            out.push(row);
        }
    }
    out
}

/// Turns "today", "yesterday" or a date into a day inside the window the overview reads.
pub fn parse_day(text: &str, now: DateTime<Local>) -> anyhow::Result<NaiveDate> {
    let today = now.date_naive();
    let day = match text {
        "" | "today" => today,
        "yesterday" => today - Duration::days(1),
        other => NaiveDate::parse_from_str(other, "%Y-%m-%d").map_err(|_| anyhow::anyhow!("day must be today, yesterday or a date like 2026-01-31"))?,
    };
    if day > today {
        anyhow::bail!("{} has not happened yet", day.format("%Y-%m-%d"));
    }
    if (today - day).num_days() >= super::sources::WINDOW_DAYS {
        anyhow::bail!("MacBolt reads the last {} days; {} is older", super::sources::WINDOW_DAYS, day.format("%Y-%m-%d"));
    }
    Ok(day)
}

/// One timeline row. `at` is a full time, or only a date for things that are counted per day. `facts`
/// is an object of the row's own fields (sha and size for a commit, turns and model for a session...),
/// each its own column on the page.
#[allow(clippy::too_many_arguments)]
fn event(id: String, at: &str, kind: &str, what: String, project: &str, project_name: &str, by: &str, facts: Value, to: String) -> Value {
    let mut row = json!({
        "id": id, "at": at, "kind": kind, "what": what, "project": opt(project), "projectName": opt(project_name),
        "by": opt(by), "to": to,
    });
    if let (Some(m), Some(extra)) = (row.as_object_mut(), facts.as_object()) {
        for (k, v) in extra {
            m.insert(k.clone(), v.clone());
        }
    }
    row
}

/// Space openings, command runs and job log days, as timeline rows. `spaces` are `spaces.get` answers,
/// `commands` are `commands.get` answers and `jobs` are `jobs.get` answers.
pub fn history_rows(spaces: &[Value], commands: &[Value], jobs: &[Value]) -> Vec<Value> {
    let mut out = Vec::new();
    for s in spaces {
        let space = &s["space"];
        let id = if st(space, "id").is_empty() { st(s, "id") } else { st(space, "id") };
        let project = rows(space, "projects").first().and_then(|p| p.as_str()).unwrap_or("");
        for h in rows(s, "history") {
            out.push(event(
                format!("space:{id}:{}", st(h, "at")),
                st(h, "at"),
                "Space",
                format!("Opened space {}", st(h, "name")),
                project,
                if project.is_empty() { "" } else { folder_name(project) },
                "You",
                json!({ "steps": num(h, "steps"), "failed": num(h, "failed") }),
                format!("/spaces/{}", enc(id)),
            ));
        }
    }
    for c in commands {
        let id = st(c, "id");
        for h in rows(c, "history") {
            out.push(event(
                format!("command:{id}:{}", st(h, "at")),
                st(h, "at"),
                "Command",
                format!("Ran {}", st(c, "title")),
                st(h, "project"),
                st(h, "projectName"),
                "You",
                json!({ "command": clip(if st(h, "text").is_empty() { st(c, "command") } else { st(h, "text") }, 140) }),
                format!("/commands/{}", enc(id)),
            ));
        }
    }
    for j in jobs {
        let job = &j["job"];
        let id = st(job, "id");
        let to = format!("/jobs/{}", enc(id));
        for d in rows(j, "logByDay") {
            if num(d, "lines") > 0 {
                out.push(event(
                    format!("job:{id}:{}", st(d, "day")),
                    st(d, "day"),
                    "Job",
                    format!("{} ran", st(job, "label")),
                    st(job, "project"),
                    st(job, "projectName"),
                    "launchd",
                    json!({ "lines": num(d, "lines") }),
                    to.clone(),
                ));
            }
        }
        if flag(job, "failed") {
            let at = rows(j, "logs").iter().filter_map(|l| l["log"].get("modified").and_then(|m| m.as_str())).max().unwrap_or("");
            if !at.is_empty() {
                out.push(event(format!("job-failed:{id}"), at, "Job", format!("{} failed", st(job, "label")), st(job, "project"), st(job, "projectName"), "launchd", json!({ "exit": opt(st(job, "lastExitText")) }), to));
            }
        }
    }
    out
}

/// When a row happened, for ordering: a date without a time sorts as the start of that day.
pub(super) fn instant(at: &str) -> i64 {
    if let Some(d) = when(at) {
        return d.timestamp();
    }
    NaiveDate::parse_from_str(at.get(..10).unwrap_or(""), "%Y-%m-%d")
        .ok()
        .and_then(|d| d.and_hms_opt(0, 0, 0))
        .and_then(|d| Local.from_local_datetime(&d).earliest())
        .map(|d| d.timestamp())
        .unwrap_or(0)
}

fn day_of(at: &str) -> Option<NaiveDate> {
    local_day(at).or_else(|| NaiveDate::parse_from_str(at.get(..10)?, "%Y-%m-%d").ok())
}

/// The days the timeline reads: the range asked for, widened to hold a picked day, since rows before the
/// range are left out and the day would read as empty. Never more than the overview reads.
pub fn range_for(days: i64, day: Option<&str>, today: NaiveDate) -> i64 {
    let need = day.and_then(|d| NaiveDate::parse_from_str(d, "%Y-%m-%d").ok()).map(|d| (today - d).num_days() + 1).unwrap_or(0);
    days.max(need).clamp(1, super::sources::WINDOW_DAYS)
}

const KINDS: [(&str, &str); 6] = [("Commit", "commits"), ("Session", "sessions"), ("Pull request", "pulls"), ("Space", "spaces"), ("Command", "commands"), ("Job", "jobs")];

/// One timeline of the last `days` days, newest first, with counts per day and kind for the chart.
/// `day`, `hour` and `kind` narrow the listed rows, never the chart, so a picked day is always listed in
/// full. An `hour` lists only rows with a time of day in it; rows known by their day alone stay out.
pub fn activity(ctx: &Ctx, commits: &[Commit], extra: Vec<Value>, days: i64, day: Option<&str>, hour: Option<u32>, kind: Option<&str>) -> Value {
    let src = ctx.src;
    let today = ctx.now.date_naive();
    let first = today - Duration::days(days - 1);
    let mut all: Vec<Value> = Vec::new();
    for c in commits {
        all.push(event(
            format!("commit:{}", c.sha),
            &c.at,
            "Commit",
            clip(&c.subject, 140),
            &c.project,
            &ctx.name_of_owned(&c.project, &c.project_name),
            &c.by,
            json!({ "short": c.short, "merge": c.merge, "files": c.files, "additions": c.additions, "deletions": c.deletions }),
            format!("/repos/{}", enc(&c.project)),
        ));
    }
    for s in src.list("sessions", "sessions") {
        all.push(event(
            format!("session:{}", st(s, "id")),
            st(s, "started"),
            "Session",
            format!("Started: {}", clip(st(s, "title"), 120)),
            st(s, "project"),
            st(s, "projectName"),
            st(s, "runtime"),
            json!({ "turns": num(s, "turns"), "model": opt(st(s, "model")) }),
            format!("/sessions/{}", enc(st(s, "id"))),
        ));
    }
    for (at, what, p) in pull_events(src) {
        let (project, name) = ctx.pull_project(p);
        all.push(event(
            format!("pull:{}:{what}", st(p, "id")),
            &at,
            "Pull request",
            format!("{what} {}: {}", pull_name(p), clip(st(p, "title"), 110)),
            &project,
            &name,
            "You",
            json!({ "branch": opt(st(p, "branch")), "base": opt(st(p, "base")) }),
            pull_to(p),
        ));
    }
    all.extend(extra);
    let mut by_day: BTreeMap<NaiveDate, [i64; 6]> = BTreeMap::new();
    let mut d = first;
    while d <= today {
        by_day.insert(d, [0; 6]);
        d += Duration::days(1);
    }
    let mut kind_counts = [0i64; 6];
    let mut keyed: Vec<(i64, Value)> = Vec::new();
    for mut row in all {
        let Some(date) = day_of(st(&row, "at")) else { continue };
        let Some(slot) = by_day.get_mut(&date) else { continue };
        let Some(k) = KINDS.iter().position(|(kind, _)| *kind == st(&row, "kind")) else { continue };
        slot[k] += 1;
        let date = date.format("%Y-%m-%d").to_string();
        if day.map(|d| d != date).unwrap_or(false) {
            continue;
        }
        if let Some(h) = hour {
            if when(st(&row, "at")).map(|t| t.hour() != h).unwrap_or(true) {
                continue;
            }
        }
        kind_counts[k] += 1;
        if kind.map(|want| want != KINDS[k].0).unwrap_or(false) {
            continue;
        }
        row["day"] = json!(date);
        row["timed"] = json!(when(st(&row, "at")).is_some());
        keyed.push((instant(st(&row, "at")), row));
    }
    keyed.sort_by_key(|(t, _)| std::cmp::Reverse(*t));
    let total = keyed.len();
    let events: Vec<Value> = keyed.into_iter().take(TIMELINE_CAP).map(|(_, r)| r).collect();
    let chart: Vec<Value> = by_day
        .iter()
        .map(|(day, n)| {
            let mut m = Map::new();
            m.insert("day".into(), json!(day.format("%Y-%m-%d").to_string()));
            for (i, (_, key)) in KINDS.iter().enumerate() {
                m.insert((*key).into(), json!(n[i]));
            }
            m.insert("total".into(), json!(n.iter().sum::<i64>()));
            Value::Object(m)
        })
        .collect();
    json!({
        "days": days,
        "from": first.format("%Y-%m-%d").to_string(),
        "to": today.format("%Y-%m-%d").to_string(),
        "day": day,
        "hour": hour,
        "kind": kind,
        "events": events,
        "total": total,
        "truncated": total > TIMELINE_CAP,
        "byDay": chart,
        "kinds": KINDS.iter().enumerate().map(|(i, (kind, key))| json!({ "kind": kind, "key": key, "count": kind_counts[i] })).collect::<Vec<_>>(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn now() -> DateTime<Local> {
        Local.with_ymd_and_hms(2026, 3, 10, 15, 0, 0).unwrap()
    }

    fn me() -> Me {
        Me { name: "Ada Lovelace".into(), email: "ada@example.com".into() }
    }

    /// A local time on a March 2026 day, as ISO text, so the tests hold in any time zone.
    fn at(day: u32, hour: u32) -> String {
        Local.with_ymd_and_hms(2026, 3, day, hour, 0, 0).unwrap().to_rfc3339()
    }

    fn commit(sha: &str, when: &str, project: &str, by: &str) -> Commit {
        Commit {
            sha: format!("{sha}0000000"), short: sha.to_string(), at: when.to_string(), author: "Ada Lovelace".into(), subject: format!("Commit {sha}"),
            by: by.into(), merge: false, files: 2, additions: 10, deletions: 3, project: project.into(), project_name: folder_name(project).into(),
        }
    }

    fn sample() -> (Sources, Vec<Commit>) {
        let src = Sources::of(vec![
            ("repos", json!({ "repos": [
                { "id": "/p/calc", "name": "calc", "branch": "parser", "changed": 0, "ahead": 2, "behind": 0, "conflicts": 0, "lastCommitAt": at(10, 9), "lastCommitHash": "aaaaaaa", "lastCommitSubject": "Commit aaaaaaa", "lastCommitAuthor": "Ada Lovelace" },
                { "id": "/p/site", "name": "site", "branch": "main", "changed": 3, "ahead": 0, "behind": 0, "conflicts": 0, "lastCommitAt": at(9, 11), "lastCommitHash": "bbbbbbb", "lastCommitSubject": "Commit bbbbbbb", "lastCommitAuthor": "Grace Hopper" },
                { "id": "/p/old", "name": "old", "branch": "main", "changed": 0, "ahead": 0, "behind": 0, "conflicts": 0, "lastCommitAt": "2025-01-01T10:00:00Z", "lastCommitHash": "ccccccc", "lastCommitSubject": "Long ago", "lastCommitAuthor": "Ada Lovelace" },
                { "id": "/p/tool", "name": "tool", "branch": "main", "changed": 0, "ahead": 0, "behind": 0, "conflicts": 0, "lastCommitAt": at(8, 11), "lastCommitHash": "ddddddd", "lastCommitSubject": "Commit ddddddd", "lastCommitAuthor": "Ada Lovelace" },
            ] })),
            ("projects", json!({ "projects": [
                { "id": "/p/calc", "name": "calc", "devScript": { "id": "pnpm:dev", "name": "dev", "command": "pnpm dev" } },
                { "id": "/p/tool", "name": "tool", "devScript": { "id": "pnpm:dev", "name": "dev", "command": "pnpm dev" } },
            ] })),
            ("sessions", json!({ "sessions": [
                { "id": "s-wait", "status": "waiting", "title": "Tighten the parser", "runtime": "Claude Code", "project": "/p/calc", "projectName": "calc", "projectKnown": true, "started": at(10, 10), "lastActive": at(10, 14), "canResume": true, "turns": 4, "model": "fable" },
                { "id": "s-site", "status": "ended", "title": "Rework the header", "runtime": "Codex", "project": "/p/site", "projectName": "site", "projectKnown": true, "started": at(9, 13), "lastActive": at(9, 16), "canResume": true, "turns": 9, "model": "astra" },
                { "id": "s-home", "status": "ended", "title": "Scratch", "runtime": "Claude Code", "project": "/Users/ada", "projectName": "ada", "projectKnown": false, "started": at(9, 8), "lastActive": at(9, 8), "canResume": true, "turns": 1, "model": "fable" },
            ] })),
            ("prompts", json!({ "prompts": [
                { "id": "p1", "time": at(9, 13), "text": "Rework the header so it fits on a phone", "sessionId": "s-site", "project": "/p/site", "projectName": "site" },
                { "id": "p2", "time": at(9, 15), "text": "Now the footer", "sessionId": "s-site", "project": "/p/site", "projectName": "site" },
                { "id": "p3", "time": at(10, 10), "text": "Tighten the parser", "sessionId": "s-wait", "project": "/p/calc", "projectName": "calc" },
            ] })),
            ("pullsYours", json!({ "yours": [
                { "id": "ada/calc#7", "repo": "ada/calc", "repoName": "calc", "number": 7, "title": "Parser", "state": "open", "draft": false, "checks": { "state": "fail", "fail": 1, "total": 4 }, "review": null, "mergeable": "mergeable", "mergeState": "unstable", "branch": "parser", "base": "main", "createdAt": at(9, 17), "mergedAt": null, "author": "ada", "project": "/p/calc", "projectName": "calc" },
            ] })),
            ("prHistory", json!({ "pulls": [
                { "id": "ada/gone#3", "repo": "ada/gone", "repoName": "gone", "number": 3, "title": "Last fix", "state": "merged", "checks": { "state": "pass" }, "branch": "fix", "base": "main", "createdAt": at(8, 9), "mergedAt": at(9, 10), "closedAt": at(9, 10), "author": "ada" },
            ] })),
            ("plan", json!({ "items": [
                { "id": "/p/site/PLAN.md:4:a", "text": "Write the pricing page", "status": "open", "done": false, "project": "/p/site" },
                { "id": "/p/site/PLAN.md:9:b", "text": "Ship the header", "status": "in progress", "done": false, "project": "/p/site" },
                { "id": "/p/site/PLAN.md:2:c", "text": "Done thing", "status": "done", "done": true, "project": "/p/site" },
            ] })),
            ("todos", json!({ "items": [
                { "id": "task:/p/calc/TODO.md:1:x", "text": "Add a test for negatives", "kind": "task", "done": false, "project": "/p/calc" },
                { "id": "task:/p/site/TODO.md:1:y", "text": "Not shown, the plan wins", "kind": "task", "done": false, "project": "/p/site" },
            ] })),
            ("running", json!({
                "servers": [{ "id": "4242", "pid": 4242, "name": "node vite", "project": "/p/tool", "projectName": "tool", "port": 5173, "url": "http://localhost:5173", "upSeconds": 60, "started": at(10, 14) }],
                "agents": [{ "id": "4300", "pid": 4300, "name": "Claude Code", "project": "/p/calc", "projectName": "calc", "port": null, "url": null, "upSeconds": 600 }],
            })),
            ("spaces", json!({ "spaces": [
                { "id": "project:/p/calc", "name": "calc", "kind": "project", "saved": false, "projects": ["/p/calc"], "projectNames": ["calc"], "project": "/p/calc", "items": 2, "opens": 0, "lastOpened": null },
                { "id": "morning", "name": "Morning", "kind": "custom", "saved": true, "projects": ["/p/site", "/p/calc"], "projectNames": ["site", "calc"], "project": "/p/site", "items": 4, "opens": 3, "lastOpened": at(10, 8) },
            ] })),
            ("setups", json!({ "setups": [
                { "id": "review", "name": "Careful review", "command": "claude --model fable", "projectPath": "/p/calc", "projectName": "calc", "problems": [] },
                { "id": "broken", "name": "Broken", "command": "codex", "projectPath": "", "projectName": "", "problems": ["Codex is not installed"] },
            ] })),
            ("commands", json!({ "commands": [
                { "id": "git/status", "title": "Status", "command": "git status -sb", "danger": false, "asksFor": [], "timesUsed": 4, "lastUsed": at(10, 9), "project": null, "lastProject": "/p/calc" },
                { "id": "git/branch", "title": "New branch", "command": "git switch -c {name}", "danger": false, "asksFor": ["name"], "timesUsed": 1, "lastUsed": at(8, 9), "project": null, "lastProject": null },
                { "id": "git/never", "title": "Never used", "command": "git gc", "danger": false, "asksFor": [], "timesUsed": 0, "lastUsed": null },
            ] })),
            ("usageToday", json!({ "available": true, "totals": { "tokens": 120000, "cost": 1.5 } })),
        ]);
        let commits = vec![
            commit("aaaaaaa", &at(10, 9), "/p/calc", "Claude Code"),
            commit("bbbbbbb", &at(9, 11), "/p/site", "Grace Hopper"),
            commit("eeeeeee", &at(9, 9), "/p/site", "You"),
            commit("ddddddd", &at(8, 11), "/p/tool", "You"),
        ];
        (src, commits)
    }

    fn by_id<'a>(rows: &'a [Value], id: &str) -> &'a Value {
        rows.iter().find(|r| r["id"] == id).unwrap_or_else(|| panic!("no row {id}"))
    }

    #[test]
    fn pickup_lists_recent_projects_newest_first_with_their_next_step() {
        let (src, commits) = sample();
        let ctx = Ctx::new(&src, &commits, me(), now());
        let rows = pickup(&ctx);
        let ids: Vec<&str> = rows.iter().map(|r| r["id"].as_str().unwrap()).collect();
        assert_eq!(ids, vec!["/p/calc", "/p/site", "/p/tool"], "old projects and unknown folders stay out");

        let calc = &rows[0];
        assert_eq!(calc["suggested"]["label"], "Answer");
        assert_eq!(calc["suggested"]["kind"], "launch");
        assert_eq!(calc["tone"], "act");
        assert_eq!((calc["by"].as_str(), calc["did"].as_str()), (Some("Claude Code"), Some("Tighten the parser")));
        assert_eq!((calc["pr"].as_str(), calc["checks"].as_str(), calc["checksText"].as_str()), (Some("#7"), Some("fail"), Some("1 failing")));
        assert_eq!(calc["prTo"], "/pulls/ada%2Fcalc%237");
        assert_eq!((calc["next"].as_str(), calc["nextKind"].as_str()), (Some("Add a test for negatives"), Some("To-do")));
        assert_eq!((calc["unpushed"].as_i64(), calc["running"].as_i64()), (Some(2), Some(1)));
        assert_eq!((calc["space"].as_str(), calc["spaceSaved"].as_bool()), (Some("Morning"), Some(true)));
        assert_eq!(calc["to"], "/projects/%2Fp%2Fcalc");

        let site = &rows[1];
        assert_eq!(site["suggested"]["cmd"], "sessions.resume");
        assert_eq!((site["next"].as_str(), site["nextTo"].as_str()), (Some("Ship the header"), Some("/plan/%2Fp%2Fsite%2FPLAN.md%3A9%3Ab")));
        assert_eq!(site["by"], "Codex");
        assert_eq!(site["changed"], 3);

        let tool = &rows[2];
        assert_eq!(tool["suggested"], json!({ "label": "Open :5173", "kind": "launch", "cmd": "running.open", "args": { "id": "4242" }, "project": "/p/tool", "tone": "go" }));
        assert_eq!((tool["by"].as_str(), tool["did"].as_str()), (Some("You"), Some("Commit ddddddd")));
        assert!(tool["pr"].is_null());
    }

    #[test]
    fn worktrees_count_for_their_project_and_still_get_a_row() {
        let tmp = tempfile::tempdir().unwrap();
        let main = tmp.path().join("calc").to_string_lossy().to_string();
        let tree = tmp.path().join("calc.worktrees/parser").to_string_lossy().to_string();
        std::fs::create_dir_all(&tree).unwrap();
        std::fs::write(format!("{tree}/.git"), format!("gitdir: {main}/.git/worktrees/parser\n")).unwrap();
        let src = Sources::of(vec![
            ("repos", json!({ "repos": [
                { "id": main, "name": "calc", "github": "Ada/Calc", "branch": "main", "lastCommitAt": "2025-01-01T10:00:00Z", "lastCommitSubject": "Old" },
                { "id": tree, "name": "parser", "github": "Ada/Calc", "linkedWorktree": true, "branch": "parser", "upstream": "origin/main", "ahead": 2, "lastCommitAt": at(10, 9), "lastCommitSubject": "Newest" },
            ] })),
            ("sessions", json!({ "sessions": [{ "id": "s1", "status": "ended", "title": "Parser", "runtime": "Codex", "project": tree, "projectKnown": true, "started": at(9, 9), "lastActive": at(9, 9) }] })),
            ("prompts", json!({ "prompts": [
                { "id": "p1", "time": at(9, 8), "text": "/clear", "sessionId": "s1", "project": tree },
                { "id": "p2", "time": at(9, 9), "text": "Write the parser", "sessionId": "s1", "project": tree },
            ] })),
            ("prHistory", json!({ "pulls": [{ "id": "ada/calc#3", "repo": "ada/calc", "repoName": "calc", "number": 3, "title": "Fix", "createdAt": at(9, 10), "mergedAt": null, "closedAt": at(9, 11) }] })),
        ]);
        let ctx = Ctx::new(&src, &[], me(), now());
        let rows = pickup(&ctx);
        assert_eq!(rows.iter().map(|r| r["id"].as_str().unwrap()).collect::<Vec<_>>(), vec![main.as_str(), tree.as_str()]);
        assert_eq!((rows[0]["did"].as_str(), rows[0]["worktrees"].as_i64(), rows[0]["worktreesOpen"].as_i64()), (Some("Newest"), Some(1), Some(1)));
        assert!(rows[0].get("worktreeOf").is_none());
        assert_eq!((rows[1]["worktreeOf"].as_str(), rows[1]["worktreeOfName"].as_str()), (Some(main.as_str()), Some("calc")));
        assert_eq!((rows[1]["suggested"]["kind"].as_str(), rows[1]["suggested"]["label"].as_str()), (Some("nav"), Some("Publish 2 commits")), "never a one-click push to main");

        let v = day_view(&ctx, &[], NaiveDate::from_ymd_opt(2026, 3, 9).unwrap());
        let projects = v["projects"].as_array().unwrap();
        assert_eq!(projects.len(), 1, "{projects:?}");
        assert_eq!((projects[0]["id"].as_str(), projects[0]["didThen"].as_str()), (Some(main.as_str()), Some("Write the parser")));
        assert_eq!((projects[0]["opened"].as_i64(), projects[0]["merged"].as_i64()), (Some(1), Some(0)));
        assert_eq!(v["sessions"][0]["firstPrompt"], "Write the parser");
        assert_eq!(v["pulls"].as_array().unwrap().iter().map(|p| p["event"].as_str().unwrap()).collect::<Vec<_>>(), vec!["Closed", "Opened"]);
    }

    #[test]
    fn two_projects_of_one_name_are_told_apart() {
        let repo = |id: &str, name: &str| json!({ "id": id, "name": name, "branch": "main", "lastCommitAt": at(10, 9) });
        let src = Sources::of(vec![("repos", json!({ "repos": [repo("/p/active/resources", "resources"), repo("/p/legal/resources", "resources"), repo("/p/site", "site")] }))]);
        let ctx = Ctx::new(&src, &[], me(), now());
        let names: Vec<String> = pickup(&ctx).iter().map(|r| st(r, "projectName").to_string()).collect();
        assert_eq!(names, vec!["active/resources", "legal/resources", "site"]);
    }

    #[test]
    fn pull_request_numbers_are_unknown_when_github_did_not_answer() {
        let ctx_src = Sources::of(vec![]);
        let commits = vec![commit("aaaaaaa", &at(10, 9), "/p/calc", "You")];
        let ctx = Ctx::new(&ctx_src, &commits, me(), now());
        let v = day_view(&ctx, &commits, now().date_naive());
        assert!(v["totals"]["merged"].is_null() && v["projects"][0]["opened"].is_null());
        assert!(facts(&ctx_src, &v).iter().all(|f| f["field"] != "Pull requests merged"));
    }

    #[test]
    fn next_prefers_a_real_item_over_a_numbered_step() {
        let src = Sources::of(vec![
            ("plan", json!({ "items": [
                { "id": "a", "text": "It works with any runtime.", "status": "open", "written": "numbered step", "project": "/p/a" },
                { "id": "b", "text": "Blocked one", "status": "blocked", "written": "table row", "project": "/p/a" },
                { "id": "c", "text": "P4", "status": "in progress", "written": "table row", "project": "/p/a" },
            ] })),
            ("todos", json!({ "items": [{ "id": "t", "text": "Write the docs", "kind": "task", "project": "/p/a" }] })),
        ]);
        assert_eq!(Ctx::new(&src, &[], me(), now()).row("/p/a")["next"], "Write the docs");
    }

    #[test]
    fn suggestions_fall_back_in_order() {
        let (mut_src, commits) = sample();
        let _ = mut_src;
        let src = Sources::of(vec![
            ("repos", json!({ "repos": [
                { "id": "/p/push", "name": "push", "branch": "main", "ahead": 1, "changed": 4, "lastCommitAt": at(10, 9) },
                { "id": "/p/dirty", "name": "dirty", "branch": "main", "ahead": 0, "changed": 1, "lastCommitAt": at(10, 8) },
                { "id": "/p/dev", "name": "dev", "branch": "main", "lastCommitAt": at(10, 7) },
                { "id": "/p/plain", "name": "plain", "branch": "main", "lastCommitAt": at(10, 6) },
                { "id": "/p/stuck", "name": "stuck", "branch": "main", "conflicts": 2, "ahead": 3, "lastCommitAt": at(10, 5) },
            ] })),
            ("projects", json!({ "projects": [{ "id": "/p/dev", "name": "dev", "devScript": { "id": "npm:dev" } }, { "id": "/p/plain", "name": "plain", "devScript": null }] })),
        ]);
        let ctx = Ctx::new(&src, &commits, me(), now());
        let rows = pickup(&ctx);
        assert_eq!(by_id(&rows, "/p/push")["suggested"]["label"], "Push 1 commit");
        assert_eq!(by_id(&rows, "/p/push")["suggested"]["cmd"], "repos.push");
        assert_eq!(by_id(&rows, "/p/dirty")["suggested"], json!({ "label": "Review 1 change", "kind": "nav", "to": "/repos/%2Fp%2Fdirty" }));
        assert_eq!(by_id(&rows, "/p/dev")["suggested"]["args"], json!({ "id": "/p/dev", "script": "npm:dev" }));
        assert_eq!(by_id(&rows, "/p/plain")["suggested"]["label"], "Open terminal");
        assert_eq!((by_id(&rows, "/p/stuck")["suggested"]["label"].as_str(), by_id(&rows, "/p/stuck")["tone"].as_str()), (Some("Resolve 2 conflicts"), Some("stop")));
    }

    #[test]
    fn a_day_says_what_was_done_per_project_and_what_is_still_open() {
        let (src, commits) = sample();
        let ctx = Ctx::new(&src, &commits, me(), now());
        let v = day_view(&ctx, &commits, NaiveDate::from_ymd_opt(2026, 3, 9).unwrap());
        assert_eq!((v["day"].as_str(), v["weekday"].as_str(), v["isToday"].as_bool()), (Some("2026-03-09"), Some("Monday"), Some(false)));
        assert_eq!((v["previous"].as_str(), v["next"].as_str()), (Some("2026-03-08"), Some("2026-03-10")));
        let projects = v["projects"].as_array().unwrap();
        let site = by_id(projects, "/p/site");
        assert_eq!((site["commits"].as_i64(), site["sessions"].as_i64(), site["prompts"].as_i64()), (Some(2), Some(1), Some(2)));
        assert_eq!((site["filesChanged"].as_i64(), site["additions"].as_i64(), site["deletions"].as_i64()), (Some(4), Some(20), Some(6)));
        assert_eq!(site["didThen"], "Rework the header so it fits on a phone");
        assert_eq!((site["didThenTo"].as_str(), site["didThenKind"].as_str()), (Some("/prompts/p1"), Some("Prompt")));
        assert_eq!(site["doneBy"], json!(["Grace Hopper", "You", "Codex"]));
        assert!(site.get("leftOpen").is_none(), "nothing is sent that no screen shows");
        assert_eq!(site["suggested"]["cmd"], "sessions.resume");
        let calc = by_id(projects, "/p/calc");
        assert_eq!((calc["opened"].as_i64(), calc["commits"].as_i64()), (Some(1), Some(0)));
        assert_eq!((calc["didThenKind"].as_str(), calc["didThenTo"].as_str()), (Some("Pull request"), Some("/pulls/ada%2Fcalc%237")));
        let gone_did = by_id(projects, "github:ada/gone");
        assert_eq!(gone_did["didThenKind"], "Pull request");
        assert_eq!((calc["waiting"].as_bool(), calc["changed"].as_i64(), calc["unpushed"].as_i64()), (Some(true), Some(0), Some(2)));
        assert_eq!((calc["pr"].as_str(), calc["checksText"].as_str()), (Some("#7"), Some("1 failing")));
        assert_eq!((site["waiting"].as_bool(), site["changed"].as_i64(), site["pr"].is_null()), (Some(false), Some(3), true));
        let gone = by_id(projects, "github:ada/gone");
        assert_eq!((gone["projectName"].as_str(), gone["merged"].as_i64(), gone["to"].as_str()), (Some("gone"), Some(1), Some("/pulls/ada%2Fgone%233")));
        assert_eq!(gone["suggested"]["kind"], "nav");
        let home = by_id(projects, "/Users/ada");
        assert_eq!((home["known"].as_bool(), home["to"].as_str()), (Some(false), Some("/sessions/s-home")));

        assert_eq!(v["totals"], json!({ "projects": 4, "commits": 2, "sessions": 2, "prompts": 2, "opened": 1, "merged": 1, "filesChanged": 4, "additions": 20, "deletions": 6 }));
        let hours = v["byHour"].as_array().unwrap();
        assert_eq!(hours.len(), 24);
        assert_eq!(hours[13], json!({ "hour": "13", "commits": 0, "sessions": 1, "prompts": 1, "pulls": 0 }));
        assert_eq!(hours[11]["commits"], 1);
        assert_eq!(hours[17]["pulls"], 1);
        assert_eq!(v["sessions"].as_array().unwrap().iter().find(|s| s["id"] == "s-site").unwrap()["firstPrompt"], "Rework the header so it fits on a phone");
        assert_eq!(v["pulls"].as_array().unwrap().len(), 2);
        assert_eq!(v["commits"][0]["to"], "/repos/%2Fp%2Fsite");
    }

    #[test]
    fn a_day_counts_what_its_links_list() {
        let src = Sources::of(vec![
            ("sessions", json!({ "sessions": [
                { "id": "s1", "title": "In a project", "project": "/p/site", "projectName": "site", "started": at(9, 10), "lastActive": at(9, 11) },
                { "id": "s2", "title": "In no project", "project": "", "started": at(9, 12), "lastActive": at(9, 12) },
            ] })),
            ("prompts", json!({ "prompts": [
                { "id": "p1", "time": at(9, 10), "text": "Fix the header", "full": "Fix the header", "project": "/p/site", "sessionId": "s1" },
                { "id": "p2", "time": at(9, 10), "text": "/clear", "full": " /clear ", "project": "/p/site", "sessionId": "s1" },
                { "id": "p3", "time": at(9, 11), "text": "/model opus", "full": "/model opus", "project": "/p/site", "sessionId": "s1" },
            ] })),
        ]);
        let ctx = Ctx::new(&src, &[], me(), now());
        let v = day_view(&ctx, &[], NaiveDate::from_ymd_opt(2026, 3, 9).unwrap());
        // "Sessions worked in" opens the whole list, sessions without a project too.
        assert_eq!((v["totals"]["sessions"].as_i64(), v["sessions"].as_array().unwrap().len()), (Some(2), 2));
        // A bare "/clear" is hidden by the prompt history these counts open, so it is not counted.
        assert_eq!(v["totals"]["prompts"], 2);
        assert_eq!(by_id(v["projects"].as_array().unwrap(), "/p/site")["prompts"], 2);
        assert_eq!(v["byHour"].as_array().unwrap().iter().map(|h| h["prompts"].as_i64().unwrap()).sum::<i64>(), 2);
        assert_eq!(v["sessions"].as_array().unwrap().iter().find(|s| s["id"] == "s1").unwrap()["prompts"], 2);
    }

    #[test]
    fn the_timeline_widens_to_hold_a_picked_day() {
        let today = NaiveDate::from_ymd_opt(2026, 12, 25).unwrap();
        assert_eq!(range_for(14, Some("2026-12-05"), today), 21);
        assert_eq!(range_for(14, Some("2026-12-20"), today), 14);
        assert_eq!(range_for(14, None, today), 14);
        assert_eq!(range_for(14, Some("2026-01-01"), today), super::super::sources::WINDOW_DAYS);
    }

    #[test]
    fn a_day_with_nothing_is_empty_not_an_error() {
        let (src, commits) = sample();
        let ctx = Ctx::new(&src, &commits, me(), now());
        let v = day_view(&ctx, &commits, NaiveDate::from_ymd_opt(2026, 3, 1).unwrap());
        assert!(v["projects"].as_array().unwrap().is_empty());
        assert_eq!(v["totals"]["commits"], 0);
        assert_eq!(v["byHour"].as_array().unwrap().len(), 24);
    }

    #[test]
    fn days_are_checked() {
        let n = now();
        assert_eq!(parse_day("today", n).unwrap(), NaiveDate::from_ymd_opt(2026, 3, 10).unwrap());
        assert_eq!(parse_day("yesterday", n).unwrap(), NaiveDate::from_ymd_opt(2026, 3, 9).unwrap());
        assert_eq!(parse_day("2026-03-01", n).unwrap(), NaiveDate::from_ymd_opt(2026, 3, 1).unwrap());
        assert!(parse_day("2026-03-11", n).is_err(), "the future");
        assert!(parse_day("2025-03-01", n).is_err(), "older than the window");
        assert!(parse_day("../etc", n).is_err());
    }

    #[test]
    fn start_offers_spaces_setups_and_used_commands() {
        let (src, commits) = sample();
        let ctx = Ctx::new(&src, &commits, me(), now());
        let rows = start(&ctx);
        let ids: Vec<&str> = rows.iter().map(|r| r["id"].as_str().unwrap()).collect();
        assert_eq!(ids, vec!["space:morning", "setup:review", "setup:broken", "command:git/status", "command:git/branch"]);
        assert_eq!(rows[0]["action"], json!({ "label": "Open space", "kind": "launch", "cmd": "spaces.launch", "args": { "id": "morning" }, "project": "/p/site", "tone": "primary" }));
        assert_eq!(rows[0]["detail"], "4 steps in site, calc");
        assert_eq!(rows[1]["action"]["args"], json!({ "setup": "review" }));
        assert_eq!(rows[2]["action"], json!({ "label": "Fix setup", "kind": "nav", "to": "/setups/broken" }));
        assert_eq!(rows[2]["detail"], "Codex is not installed");
        assert_eq!((rows[3]["action"]["cmd"].as_str(), rows[3]["project"].as_str()), (Some("commands.run"), Some("/p/calc")));
        assert_eq!(rows[4]["action"]["label"], "Fill in and run");
    }

    #[test]
    fn running_rows_have_open_and_stop() {
        let (src, _) = sample();
        let rows = running(&src);
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0]["open"]["cmd"], "running.open");
        assert_eq!(rows[0]["stop"], json!({ "label": "Stop", "kind": "change", "cmd": "running.stop", "args": { "pid": 4242 }, "project": "/p/tool", "tone": "stop" }));
        assert_eq!(rows[0]["to"], "/running/4242");
        assert!(rows[1]["open"].is_null());
        assert_eq!(rows[1]["kind"], "Agent");
    }

    #[test]
    fn the_timeline_merges_every_kind_newest_first_and_counts_by_day() {
        let (src, commits) = sample();
        let ctx = Ctx::new(&src, &commits, me(), now());
        let extra = history_rows(
            &[json!({ "space": { "id": "morning", "projects": ["/p/site"] }, "history": [{ "id": "morning", "name": "Morning", "at": at(10, 8), "steps": 4, "failed": 1 }] })],
            &[json!({ "id": "git/status", "title": "Status", "command": "git status -sb", "history": [{ "at": at(10, 9), "project": "/p/calc", "projectName": "calc", "text": "git status -sb" }] })],
            &[json!({ "job": { "id": "user:com.me.backup", "label": "com.me.backup", "failed": false }, "logByDay": [{ "day": "2026-03-09", "lines": 12 }, { "day": "2026-03-08", "lines": 0 }] })],
        );
        assert_eq!(extra.len(), 3);
        let v = activity(&ctx, &commits, extra.clone(), 3, None, None, None);
        assert_eq!((v["from"].as_str(), v["to"].as_str()), (Some("2026-03-08"), Some("2026-03-10")));
        let events = v["events"].as_array().unwrap();
        // 4 commits, 3 sessions, 3 pull request events, 1 space, 1 command, 1 job day.
        assert_eq!(events.len(), 13, "{events:#?}");
        let times: Vec<i64> = events.iter().map(|e| instant(e["at"].as_str().unwrap())).collect();
        assert!(times.windows(2).all(|w| w[0] >= w[1]), "newest first");
        assert_eq!(events[0]["id"], "session:s-wait");
        let job = events.iter().find(|e| e["kind"] == "Job").unwrap();
        assert_eq!((job["what"].as_str(), job["timed"].as_bool(), job["day"].as_str(), job["to"].as_str()), (Some("com.me.backup ran"), Some(false), Some("2026-03-09"), Some("/jobs/user%3Acom.me.backup")));
        let space = events.iter().find(|e| e["kind"] == "Space").unwrap();
        assert_eq!((space["what"].as_str(), space["steps"].as_i64(), space["failed"].as_i64(), space["to"].as_str()), (Some("Opened space Morning"), Some(4), Some(1), Some("/spaces/morning")));
        assert!(space.get("detail").is_none(), "facts come one per field, never joined");
        let command = events.iter().find(|e| e["kind"] == "Command").unwrap();
        assert_eq!((command["what"].as_str(), command["project"].as_str(), command["command"].as_str()), (Some("Ran Status"), Some("/p/calc"), Some("git status -sb")));
        let merged = events.iter().find(|e| e["id"] == "pull:ada/gone#3:Merged").unwrap();
        assert_eq!((merged["what"].as_str(), merged["branch"].as_str(), merged["base"].as_str()), (Some("Merged gone #3: Last fix"), Some("fix"), Some("main")));
        let commit = events.iter().find(|e| e["id"] == "commit:aaaaaaa0000000").unwrap();
        assert_eq!((commit["short"].as_str(), commit["files"].as_i64(), commit["additions"].as_i64(), commit["deletions"].as_i64(), commit["merge"].as_bool()), (Some("aaaaaaa"), Some(2), Some(10), Some(3), Some(false)));
        let session = events.iter().find(|e| e["id"] == "session:s-wait").unwrap();
        assert_eq!((session["turns"].as_i64(), session["model"].as_str()), (Some(4), Some("fable")));
        assert_eq!((job["lines"].as_i64(), job["timed"].as_bool()), (Some(12), Some(false)));
        let days = v["byDay"].as_array().unwrap();
        assert_eq!(days.len(), 3);
        assert_eq!(days[1], json!({ "day": "2026-03-09", "commits": 2, "sessions": 2, "pulls": 2, "spaces": 0, "commands": 0, "jobs": 1, "total": 7 }));
        assert_eq!(days[2]["spaces"], 1);
        assert_eq!(v["kinds"][0], json!({ "kind": "Commit", "key": "commits", "count": 4 }));
        assert_eq!(v["truncated"], false);

        let one = activity(&ctx, &commits, extra.clone(), 3, Some("2026-03-09"), None, Some("Commit"));
        assert_eq!((one["events"].as_array().unwrap().len(), one["total"].as_i64()), (2, Some(2)));
        assert_eq!(one["byDay"], v["byDay"], "the chart keeps every day");
        assert_eq!(one["kinds"][1], json!({ "kind": "Session", "key": "sessions", "count": 2 }), "the other kinds of that day stay on offer");
        assert_eq!((one["day"].as_str(), one["hour"].is_null(), one["kind"].as_str()), (Some("2026-03-09"), true, Some("Commit")));

        // One hour of a day: only what has a time of day in it. The 11 o'clock commit, and nothing counted by day.
        let hour = activity(&ctx, &commits, extra, 3, Some("2026-03-09"), Some(11), None);
        let ids: Vec<&str> = hour["events"].as_array().unwrap().iter().map(|e| e["id"].as_str().unwrap()).collect();
        assert_eq!(ids, vec!["commit:bbbbbbb0000000"], "{ids:?}");
        assert_eq!(hour["hour"], 11);
        assert_eq!(hour["byDay"], v["byDay"], "the chart keeps every day");
    }

    #[test]
    fn the_commit_rows_behind_the_counts() {
        let (src, commits) = sample();
        let ctx = Ctx::new(&src, &commits, me(), now());
        let rows = commits_since(&ctx, &commits, 2);
        assert_eq!(rows.iter().map(|r| r["short"].as_str().unwrap()).collect::<Vec<_>>(), vec!["aaaaaaa", "bbbbbbb", "eeeeeee"], "today and yesterday");
        assert_eq!((rows[0]["projectName"].as_str(), rows[0]["to"].as_str(), rows[0]["by"].as_str()), (Some("calc"), Some("/repos/%2Fp%2Fcalc"), Some("Claude Code")));
        assert_eq!(commits_since(&ctx, &commits, 30).len(), 4);
    }

    #[test]
    fn facts_link_to_the_screen_with_the_detail() {
        let (src, commits) = sample();
        let ctx = Ctx::new(&src, &commits, me(), now());
        let v = day_view(&ctx, &commits, now().date_naive());
        let f = facts(&src, &v);
        assert_eq!(f[0], json!({ "field": "Commits", "value": 1, "to": "/activity?days=30&day=2026-03-10&kind=Commit", "source": "git log --all --shortstat in every project" }));
        assert!(f.iter().all(|x| x["to"].as_str().unwrap().starts_with('/')));
        assert!(f.iter().all(|x| !st(x, "source").is_empty()), "every fact names the command it was counted from");
        assert_eq!(f.iter().find(|x| x["field"] == "Prompts typed").unwrap()["to"], "/prompts?day=2026-03-10", "the day's prompts, not every day");
        assert_eq!(f.iter().find(|x| x["field"] == "Sessions worked in").unwrap()["to"], "/yesterday?day=2026-03-10&part=sessions");
        let cost = f.iter().find(|x| x["field"] == "Estimated cost").unwrap();
        assert_eq!((cost["format"].as_str(), cost["to"].as_str(), cost["source"].as_str()), (Some("money"), Some("/usage/days/2026-03-10"), Some("usage.day")));
    }

    #[test]
    fn prompts_lose_their_paste_marks() {
        assert_eq!(prompt_words("Fix <pasted_content id=\"1\"> the <b>header</b></pasted_content>", 80), "Fix the <b>header</b>");
    }

    #[test]
    fn checks_read_plainly() {
        assert_eq!(checks_text(&json!({ "state": "none", "total": 0 })), "None");
        assert_eq!(checks_text(&json!({ "state": "pending", "pending": 3, "total": 5 })), "3 running");
        assert_eq!(checks_text(&json!({ "state": "pass", "pass": 5, "total": 5 })), "5 pass");
    }
}
