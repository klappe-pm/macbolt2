//! One search across everything the overview reads: projects, sessions, prompts, commands, pull
//! requests, plan items, to-dos, spaces, setups, repositories and their branches, running servers,
//! containers, background jobs, configuration (skills, rules, hooks, agents), accounts, domains, views
//! (each leads to its own page) and workspaces (the palette switches to one when it is picked).

use super::notices::{pull_name, pull_to};
use super::sources::{clip, enc, num, st, Sources};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};

pub const KEYS: &[&str] = &[
    "projects", "sessions", "prompts", "commands", "pullsYours", "pullsReview", "prHistory", "plan", "todos", "spaces", "setups", "repos", "running", "containers", "jobs",
    "configSkills", "configRules", "configHooks", "configAgents", "accounts", "domains", "views", "workspaces",
];

/// The configuration sources and the kind each one lists, as the item route spells it.
const CONFIG: &[(&str, &str, &str)] = &[("configSkills", "skills", "Skill"), ("configRules", "rules", "Rule"), ("configHooks", "hooks", "Hook"), ("configAgents", "agents", "Agent")];

const CAP: usize = 50;
/// No kind may fill the whole list while others match too.
const PER_KIND: usize = 12;

struct Hit {
    score: u8,
    order: usize,
    kind: &'static str,
    value: Value,
}

/// How well a row matches: every word must be somewhere; the title counts most. `None` when it does not match.
fn score(words: &[String], phrase: &str, title: &str, rest: &str) -> Option<u8> {
    let (title, rest) = (title.to_lowercase(), rest.to_lowercase());
    if !words.iter().all(|w| title.contains(w.as_str()) || rest.contains(w.as_str())) {
        return None;
    }
    Some(if title == phrase {
        0
    } else if title.starts_with(phrase) {
        1
    } else if title.contains(phrase) {
        2
    } else if words.iter().all(|w| title.contains(w.as_str())) {
        3
    } else {
        4
    })
}

/// The best matches (at most 50) and how many rows matched in all.
pub fn search(src: &Sources, q: &str) -> (Vec<Value>, usize) {
    let phrase = q.trim().to_lowercase();
    let words: Vec<String> = phrase.split_whitespace().map(|w| w.to_string()).collect();
    if words.is_empty() {
        return (Vec::new(), 0);
    }
    let mut hits: Vec<Hit> = Vec::new();
    let mut add = |kind: &'static str, title: &str, detail: String, more: &str, to: String| {
        if let Some(score) = score(&words, &phrase, title, &format!("{detail} {more}")) {
            let order = hits.len();
            hits.push(Hit { score, order, kind, value: json!({ "kind": kind, "title": clip(title, 120), "detail": clip(&detail, 140), "to": to }) });
        }
    };
    for p in src.list("projects", "projects") {
        add("Project", st(p, "name"), st(p, "path").to_string(), st(p, "branch"), format!("/projects/{}", enc(st(p, "id"))));
    }
    for s in src.list("spaces", "spaces").iter().filter(|s| st(s, "kind") != "project") {
        add("Space", st(s, "name"), "Space".to_string(), "", format!("/spaces/{}", enc(st(s, "id"))));
    }
    for s in src.list("setups", "setups") {
        add("Setup", st(s, "name"), st(s, "command").to_string(), "", format!("/setups/{}", enc(st(s, "id"))));
    }
    for v in src.list("views", "views") {
        add("View", st(v, "name"), st(v, "about").to_string(), "", format!("/views/{}", enc(st(v, "id"))));
    }
    // A workspace is not a screen: the palette switches to it when the hit is picked, finding it by the id in `to`.
    // Anything else that follows the link lands on the views screen, which ignores the parameter.
    for w in src.list("workspaces", "workspaces") {
        add("Workspace", st(w, "name"), "Workspace".to_string(), "", format!("/views?workspace={}", enc(st(w, "id"))));
    }
    let mut seen: HashSet<&str> = HashSet::new();
    for (key, field) in [("pullsYours", "yours"), ("pullsReview", "review"), ("prHistory", "pulls")] {
        for p in src.list(key, field).iter().filter(|p| seen.insert(st(p, "id"))) {
            add("Pull request", st(p, "title"), pull_name(p), st(p, "branch"), pull_to(p));
        }
    }
    for c in src.list("commands", "commands") {
        add("Command", st(c, "title"), st(c, "command").to_string(), st(c, "category"), format!("/commands/{}", enc(st(c, "id"))));
    }
    for i in src.list("plan", "items") {
        add("Plan", st(i, "text"), format!("{} · {}", st(i, "projectName"), st(i, "source")), "", format!("/plan/{}", enc(st(i, "id"))));
    }
    for i in src.list("todos", "items") {
        add("To-do", st(i, "text"), format!("{} · {}", st(i, "projectName"), st(i, "source")), "", format!("/todos/{}", enc(st(i, "id"))));
    }
    for s in src.list("sessions", "sessions") {
        add("Session", st(s, "title"), format!("{} · {}", st(s, "runtime"), st(s, "projectName")), st(s, "branch"), format!("/sessions/{}", enc(st(s, "id"))));
    }
    for p in src.list("prompts", "prompts") {
        add("Prompt", st(p, "text"), format!("{} · {}", st(p, "runtime"), st(p, "projectName")), "", format!("/prompts/{}", enc(st(p, "id"))));
    }
    for r in src.list("repos", "repos") {
        let to = format!("/repos/{}", enc(st(r, "id")));
        let (name, branch) = (st(r, "name"), st(r, "branch"));
        add("Repository", name, if branch.is_empty() { st(r, "path").to_string() } else { format!("on {branch} · {}", st(r, "path")) }, st(r, "github"), to.clone());
        // The branch that is checked out, so a branch name finds its repository too.
        if !branch.is_empty() && branch != name {
            add("Branch", branch, format!("checked out in {name}"), st(r, "upstream"), to);
        }
    }
    for p in src.list("running", "servers") {
        let port = num(p, "port");
        let detail = match (port > 0, st(p, "projectName")) {
            (true, "") => format!("port {port}"),
            (true, project) => format!("port {port} · {project}"),
            (false, project) => project.to_string(),
        };
        // The list, not the process: a quick search may serve a list a little old, and a pid does not outlive its process.
        add("Server", st(p, "name"), detail, &format!("{} {} :{port}", st(p, "url"), st(p, "command")), "/running".to_string());
    }
    for c in src.list("containers", "containers") {
        add("Container", st(c, "name"), format!("{} · {}", st(c, "image"), st(c, "status")), st(c, "composeProject"), format!("/containers/{}", enc(st(c, "id"))));
    }
    for j in src.list("jobs", "jobs") {
        add("Job", st(j, "label"), format!("{} · {}", st(j, "state"), st(j, "schedule")), st(j, "programDisplay"), format!("/jobs/{}", enc(st(j, "id"))));
    }
    for (key, kind, label) in CONFIG {
        for o in src.list(key, "options") {
            add(label, st(o, "name"), clip(st(o, "description"), 140), st(o, "group"), format!("/config/item/{kind}/{}", enc(st(o, "id"))));
        }
    }
    for a in src.list("accounts", "accounts") {
        add("Account", st(a, "name"), format!("{} · {}", st(a, "kind"), st(a, "stateLabel")), st(a, "who"), format!("/accounts/{}", enc(st(a, "id"))));
    }
    for d in src.list("domains", "domains") {
        let detail = [st(d, "registrar"), st(d, "state")].iter().filter(|s| !s.is_empty()).cloned().collect::<Vec<_>>().join(" · ");
        add("Domain", st(d, "domain"), detail, st(d, "projectName"), format!("/dns/{}", enc(st(d, "domain"))));
    }
    let total = hits.len();
    hits.sort_by_key(|h| (h.score, h.order));
    let mut per: HashMap<&str, usize> = HashMap::new();
    let (mut first, mut later) = (Vec::new(), Vec::new());
    for h in hits {
        let n = per.entry(h.kind).or_default();
        *n += 1;
        if *n <= PER_KIND { first.push(h.value) } else { later.push(h.value) }
    }
    first.extend(later);
    first.truncate(CAP);
    (first, total)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn src() -> Sources {
        let prompts: Vec<Value> = (0..80).map(|i| json!({ "id": format!("p{i}"), "text": format!("fix the parser {i}"), "runtime": "Codex", "projectName": "calc" })).collect();
        Sources::of(vec![
            ("projects", json!({ "projects": [{ "id": "/p/parser", "name": "parser", "path": "~/p/parser" }, { "id": "/p/site", "name": "site", "path": "~/p/site" }] })),
            ("prompts", json!({ "prompts": prompts })),
            ("plan", json!({ "items": [{ "id": "/p/site/PLAN.md:1:a", "text": "Write the parser page", "projectName": "site", "source": "PLAN.md:1" }] })),
            ("pullsYours", json!({ "yours": [{ "id": "me/calc#7", "repoName": "calc", "number": 7, "title": "New parser", "branch": "x" }] })),
        ])
    }

    #[test]
    fn best_match_first_and_no_kind_crowds_out_the_rest() {
        let (hits, total) = search(&src(), "Parser");
        assert_eq!(hits[0], json!({ "kind": "Project", "title": "parser", "detail": "~/p/parser", "to": "/projects/%2Fp%2Fparser" }));
        assert_eq!((hits.len(), total), (50, 83));
        let kinds: Vec<&str> = hits.iter().take(16).map(|h| h["kind"].as_str().unwrap()).collect();
        assert!(kinds.contains(&"Pull request") && kinds.contains(&"Plan"));
        assert_eq!(hits.iter().find(|h| h["kind"] == "Pull request").unwrap()["to"], "/pulls/me%2Fcalc%237");
    }

    #[test]
    fn every_word_must_match_somewhere() {
        assert_eq!(search(&src(), "page site").1, 1, "one word in the text, one in the project");
        assert!(search(&src(), "nothing here").0.is_empty());
        assert!(search(&src(), "   ").0.is_empty());
    }

    #[test]
    fn the_rest_of_the_mac_is_found_too_and_every_hit_leads_somewhere() {
        let src = Sources::of(vec![
            ("repos", json!({ "repos": [{ "id": "/p/shop", "name": "shop", "branch": "fix-login", "upstream": "origin/fix-login", "path": "~/p/shop", "github": "me/shop" }] })),
            ("running", json!({ "servers": [{ "id": "4242", "name": "vite", "port": 5173, "projectName": "shop", "url": "http://localhost:5173", "command": "node" }] })),
            ("containers", json!({ "containers": [{ "id": "abc123", "name": "shop-db", "image": "postgres:16", "status": "Up 2 hours", "composeProject": "shop" }] })),
            ("jobs", json!({ "jobs": [{ "id": "user:com.me.backup", "label": "com.me.backup", "state": "Waiting", "schedule": "Daily at 02:00", "programDisplay": "~/bin/backup" }] })),
            ("configSkills", json!({ "options": [{ "id": "notes", "name": "notes", "description": "Write release notes.", "group": "writing" }] })),
            ("configHooks", json!({ "options": [{ "id": "check-pre-tool-use", "name": "check", "description": "Checks a call before a tool runs." }] })),
            ("accounts", json!({ "accounts": [{ "id": "github", "name": "GitHub", "kind": "Code host", "stateLabel": "Signed in", "who": "grace" }] })),
            ("domains", json!({ "domains": [{ "domain": "shop.example", "registrar": "Porkbun", "state": "OK", "projectName": "shop" }] })),
            ("views", json!({ "views": [{ "id": "v-shop", "name": "Shop at a glance", "about": "Servers and commits of the shop" }] })),
            ("workspaces", json!({ "workspaces": [{ "id": "w1", "name": "Shop desk", "layout": {} }, { "id": "w 2/b", "name": "Night desk", "layout": {} }] })),
        ]);
        let hit = |q: &str, kind: &str| search(&src, q).0.into_iter().find(|h| h["kind"] == kind).unwrap_or_else(|| panic!("no {kind} for {q}"));
        assert_eq!(hit("shop", "Repository"), json!({ "kind": "Repository", "title": "shop", "detail": "on fix-login · ~/p/shop", "to": "/repos/%2Fp%2Fshop" }));
        assert_eq!(hit("fix-login", "Branch"), json!({ "kind": "Branch", "title": "fix-login", "detail": "checked out in shop", "to": "/repos/%2Fp%2Fshop" }));
        assert_eq!(hit("5173", "Server"), json!({ "kind": "Server", "title": "vite", "detail": "port 5173 · shop", "to": "/running" }));
        assert_eq!(hit("postgres", "Container")["to"], "/containers/abc123");
        assert_eq!(hit("backup", "Job"), json!({ "kind": "Job", "title": "com.me.backup", "detail": "Waiting · Daily at 02:00", "to": "/jobs/user%3Acom.me.backup" }));
        assert_eq!(hit("release notes", "Skill")["to"], "/config/item/skills/notes");
        assert_eq!(hit("check", "Hook")["to"], "/config/item/hooks/check-pre-tool-use");
        assert_eq!(hit("grace", "Account"), json!({ "kind": "Account", "title": "GitHub", "detail": "Code host · Signed in", "to": "/accounts/github" }));
        assert_eq!(hit("porkbun", "Domain"), json!({ "kind": "Domain", "title": "shop.example", "detail": "Porkbun · OK", "to": "/dns/shop.example" }));
        assert_eq!(hit("glance", "View"), json!({ "kind": "View", "title": "Shop at a glance", "detail": "Servers and commits of the shop", "to": "/views/v-shop" }));
        assert_eq!(hit("desk", "Workspace")["to"], "/views?workspace=w1");
        // An id is encoded, so the palette reads back the id it was given.
        assert_eq!(hit("night", "Workspace")["to"], "/views?workspace=w%202%2Fb");
        // Every hit has the four fields the palette renders, and nothing more.
        for h in search(&src, "shop").0 {
            assert_eq!(h.as_object().unwrap().keys().collect::<Vec<_>>(), vec!["kind", "title", "detail", "to"], "{h}");
        }
    }
}
