//! overview: Today, Yesterday, Needs you and Activity. Reads the other domains' own commands, all at
//! once, and joins their answers into what the operator does next. Nothing here owns data.

#[path = "overview/days.rs"]
mod days;
#[path = "overview/find.rs"]
mod find;
#[path = "overview/git.rs"]
mod git;
#[path = "overview/notices.rs"]
mod notices;
#[path = "overview/prs.rs"]
mod prs;
#[path = "overview/sources.rs"]
mod sources;

use crate::util::{self, arg_opt, Preview};
use anyhow::Result;
use chrono::Local;
use rayon::prelude::*;
use serde_json::{json, Value};
use sources::{flag, num, st, Sources};

pub fn dispatch(cmd: &str, args: &Value) -> Option<Result<Value>> {
    match cmd {
        "overview.notifications" => Some(notifications()),
        "overview.counts" => Some(counts()),
        "overview.today" => Some(today()),
        "overview.day" => Some(day(args)),
        "overview.activity" => Some(activity(args)),
        "overview.search" => Some(search(args)),
        "overview.refresh" => Some(refresh(args)),
        _ => None,
    }
}

fn notifications() -> Result<Value> {
    let src = sources::load(notices::KEYS);
    let now = Local::now();
    let mut items = notices::build(&src, now);
    days::Ctx::new(&src, &[], git::Me::default(), now).mark(&mut items);
    Ok(json!({ "total": items.len(), "kinds": notices::by_kind(&items), "items": items, "readAt": now.to_rfc3339(), "notes": src.notes }))
}

fn counts() -> Result<Value> {
    let src = sources::load(notices::KEYS);
    let inbox = notices::build(&src, Local::now()).len();
    Ok(notices::counts(&src, inbox))
}

fn today() -> Result<Value> {
    let mut keys: Vec<&'static str> = notices::KEYS.to_vec();
    keys.extend(days::KEYS.iter().filter(|k| !notices::KEYS.contains(k)));
    let src = sources::load(&keys);
    Ok(today_from(&src))
}

fn today_from(src: &Sources) -> Value {
    let now = Local::now();
    let commits = git::from_value(src.get("commits"));
    let ctx = days::Ctx::new(src, &commits, git::Me::real(), now);
    let mut items = notices::build(src, now);
    ctx.mark(&mut items);
    let mut running = days::running(src);
    ctx.mark(&mut running);
    let pickup = days::pickup(&ctx);
    let mut start = days::start(&ctx);
    ctx.mark(&mut start);
    let view = days::day_view(&ctx, &commits, now.date_naive());
    json!({
        "day": view["day"],
        "weekday": view["weekday"],
        "needs": items,
        "pickup": pickup,
        "start": start,
        "running": running,
        "byHour": view["byHour"],
        "facts": days::facts(src, &view),
        "readAt": now.to_rfc3339(),
        "notes": src.notes,
    })
}

fn day(args: &Value) -> Result<Value> {
    let now = Local::now();
    let day = days::parse_day(&arg_opt::<String>(args, "day").unwrap_or_default(), now)?;
    let src = sources::load(days::KEYS);
    let commits = git::from_value(src.get("commits"));
    let ctx = days::Ctx::new(&src, &commits, git::Me::real(), now);
    let mut view = days::day_view(&ctx, &commits, day);
    for list in ["sessions", "commits", "pulls"] {
        if let Some(rows) = view[list].as_array_mut() {
            ctx.mark(rows);
        }
    }
    view["facts"] = json!(days::facts(&src, &view));
    view["readAt"] = json!(now.to_rfc3339());
    view["notes"] = json!(src.notes);
    Ok(view)
}

/// Asks the owning domain for the full record of each id. What cannot be read is left out.
fn records(cmd: &str, ids: Vec<&str>) -> Vec<Value> {
    ids.par_iter().filter_map(|id| crate::dispatch(cmd, json!({ "id": id })).ok()).collect()
}

fn activity(args: &Value) -> Result<Value> {
    let days = arg_opt::<i64>(args, "days").unwrap_or(14).clamp(1, sources::WINDOW_DAYS);
    let day = match arg_opt::<String>(args, "day").filter(|d| !d.is_empty()) {
        Some(d) => Some(days::parse_day(&d, Local::now())?.format("%Y-%m-%d").to_string()),
        None => None,
    };
    let kind = arg_opt::<String>(args, "kind").filter(|k| !k.is_empty());
    let src = sources::load(days::KEYS);
    let commits = git::from_value(src.get("commits"));
    let ctx = days::Ctx::new(&src, &commits, git::Me::real(), Local::now());
    let spaces = records("spaces.get", src.list("spaces", "spaces").iter().filter(|s| num(s, "opens") > 0).map(|s| st(s, "id")).take(40).collect());
    let commands = records("commands.get", src.list("commands", "commands").iter().filter(|c| num(c, "timesUsed") > 0).map(|c| st(c, "id")).take(60).collect());
    let jobs = records("jobs.get", src.list("jobs", "jobs").iter().filter(|j| flag(j, "canControl") || flag(j, "failed")).map(|j| st(j, "id")).take(60).collect());
    let mut out = days::activity(&ctx, &commits, days::history_rows(&spaces, &commands, &jobs), days, day.as_deref(), kind.as_deref());
    if let Some(events) = out["events"].as_array_mut() {
        ctx.mark(events);
    }
    out["maxDays"] = json!(sources::WINDOW_DAYS);
    out["readAt"] = json!(Local::now().to_rfc3339());
    out["notes"] = json!(src.notes);
    Ok(out)
}

fn search(args: &Value) -> Result<Value> {
    let q = arg_opt::<String>(args, "q").unwrap_or_default();
    if q.trim().chars().count() < 2 {
        return Ok(json!({ "q": q, "results": [], "total": 0, "notes": [] }));
    }
    let src = sources::load_quick(find::KEYS);
    let (results, total) = find::search(&src, &q);
    Ok(json!({ "q": q, "results": results, "total": total, "notes": src.notes }))
}

/// Drops what the overview remembers, so the next read asks every source again.
fn refresh(args: &Value) -> Result<Value> {
    let dir = sources::cache_dir();
    let preview = Preview {
        effect: "Forgets MacBolt's saved copy of the overview, so every source is read again. Nothing else is touched.".to_string(),
        command: util::shell_line("rm", &["-rf", &dir.to_string_lossy()]),
        cwd: None,
        destructive: false,
    };
    if let Some(answer) = util::guard(args, &preview) {
        return Ok(answer);
    }
    sources::forget()?;
    Ok(util::done("Reading everything again", None))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn refresh_previews_first_and_only_then_forgets() {
        let _lock = util::test_lock();
        let tmp = tempfile::tempdir().unwrap();
        let old = std::env::var("BOLT_DATA_DIR").ok();
        let old_dry = std::env::var("BOLT_DRY_RUN").ok();
        std::env::set_var("BOLT_DATA_DIR", tmp.path());
        std::env::remove_var("BOLT_DRY_RUN");
        let file = sources::cache_dir().join("repos.json");
        util::write_private(&file, b"{}").unwrap();
        let beside = tmp.path().join("cache/other.json");
        util::write_private(&beside, b"{}").unwrap();

        let v = refresh(&json!({})).unwrap();
        assert_eq!(v["preview"]["destructive"], false);
        assert!(v["preview"]["command"].as_str().unwrap().ends_with("/cache/overview"));
        assert!(file.exists(), "a preview changes nothing");

        std::env::set_var("BOLT_DRY_RUN", "1");
        assert_eq!(refresh(&json!({ "confirm": true })).unwrap()["dryRun"], true);
        assert!(file.exists(), "a dry run changes nothing");
        std::env::remove_var("BOLT_DRY_RUN");

        assert_eq!(refresh(&json!({ "confirm": true })).unwrap()["done"], true);
        assert!(!file.exists());
        assert!(beside.exists(), "other caches stay");
        assert_eq!(refresh(&json!({ "confirm": true })).unwrap()["done"], true, "nothing to forget is fine");

        match old {
            Some(v) => std::env::set_var("BOLT_DATA_DIR", v),
            None => std::env::remove_var("BOLT_DATA_DIR"),
        }
        if let Some(v) = old_dry {
            std::env::set_var("BOLT_DRY_RUN", v);
        }
    }

    #[test]
    fn today_with_nothing_readable_is_empty_not_an_error() {
        let v = today_from(&Sources::of(vec![]));
        assert_eq!(v["needs"], json!([]));
        assert_eq!(v["pickup"], json!([]));
        assert_eq!(v["byHour"].as_array().unwrap().len(), 24);
    }

    #[test]
    fn unknown_commands_are_left_to_others() {
        assert!(dispatch("overview.nope", &json!({})).is_none());
        assert_eq!(dispatch("overview.search", &json!({ "q": "a" })).unwrap().unwrap()["results"], json!([]));
        assert!(dispatch("overview.day", &json!({ "day": "../x" })).unwrap().is_err());
    }
}
