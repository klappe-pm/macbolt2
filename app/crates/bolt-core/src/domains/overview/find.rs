//! One search across everything the overview reads: projects, sessions, prompts, commands, pull
//! requests, plan items, to-dos, spaces and setups.

use super::notices::{pull_name, pull_to};
use super::sources::{clip, enc, st, Sources};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};

pub const KEYS: &[&str] = &["projects", "sessions", "prompts", "commands", "pullsYours", "pullsReview", "prHistory", "plan", "todos", "spaces", "setups"];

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
}
