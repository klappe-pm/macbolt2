//! usage: tokens and estimated cost, read from Claude Code and Codex transcripts on this Mac and broken
//! down by day, model, project, runtime, hour and session.
//!
//! Cost is an estimate at API prices taken from the operator's own price files
//! (`~/agent-runtime-config/models/*.json`). A model that is not in those files has no price here.

mod index;
mod ledger;
mod prices;
mod report;

use crate::util::{self, Preview};
use anyhow::{anyhow, Result};
use chrono::{Datelike, Duration, Local, NaiveDate, TimeZone, Timelike};
use report::{Ctx, Scope};
use serde_json::{json, Value};
use std::path::PathBuf;

pub fn dispatch(cmd: &str, args: &Value) -> Option<Result<Value>> {
    match cmd {
        "usage.summary" => Some(summary(args)),
        "usage.day" => Some(day(args)),
        "usage.model" => Some(model(args)),
        "usage.project" => Some(project(args)),
        "usage.sessions" => Some(sessions(args)),
        "usage.prices" => Some(Ok(prices::Prices::load_all(&prices_dir()).to_json())),
        "usage.rebuild" => Some(rebuild(args)),
        "usage.open_prices" => Some(open_prices(args)),
        _ => None,
    }
}

/// Where transcripts are read from. The two variables exist so tests never read the operator's own.
fn roots() -> index::Roots {
    let mut roots = index::Roots::real();
    if let Ok(dir) = std::env::var("BOLT_CLAUDE_PROJECTS_DIR") {
        roots.claude = PathBuf::from(dir);
    }
    if let Ok(dir) = std::env::var("BOLT_CODEX_SESSIONS_DIR") {
        roots.codex = PathBuf::from(dir);
    }
    roots
}

fn prices_dir() -> PathBuf {
    std::env::var("BOLT_MODEL_PRICES_DIR").map(PathBuf::from).unwrap_or_else(|_| prices::default_dir())
}

fn local_clock(ts: i64) -> (NaiveDate, u32) {
    match Local.timestamp_opt(ts, 0).single() {
        Some(t) => (t.date_naive(), t.hour()),
        None => {
            let t = chrono::DateTime::from_timestamp(ts, 0).unwrap_or_default();
            (t.date_naive(), t.hour())
        }
    }
}

struct Loaded {
    roots: index::Roots,
    index: index::Index,
    refresh: index::Refresh,
    data: report::Data,
    prices: prices::Prices,
    today: NaiveDate,
}

fn load(rebuild: bool) -> Result<Loaded> {
    let roots = roots();
    let (index, refresh) = index::load(&roots, rebuild)?;
    let repos = util::find_repos();
    let data = report::flatten(&index, &repos, &local_clock);
    Ok(Loaded { roots, index, refresh, data, prices: prices::Prices::load_all(&prices_dir()), today: Local::now().date_naive() })
}

impl Loaded {
    fn ctx(&self) -> Ctx<'_> {
        Ctx { data: &self.data, prices: &self.prices, today: self.today }
    }

    /// Adds what every answer carries: whether transcripts exist, the price table and the state of the index.
    fn finish(&self, mut out: Value) -> Value {
        let available = self.roots.any_exists();
        out["available"] = json!(available);
        out["reason"] = if available { Value::Null } else { json!("No Claude Code or Codex transcripts were found on this Mac.") };
        out["fix"] = if available { Value::Null } else { json!("Run a Claude Code or Codex session, then open this screen again.") };
        if let Some(rows) = out.get_mut("sessions").and_then(|s| s.as_array_mut()).filter(|r| !r.is_empty()) {
            let titles = super::sessions::titles();
            for row in rows {
                row["title"] = json!(row["id"].as_str().and_then(|id| titles.get(id)));
            }
        }
        out["today"] = json!(self.today.to_string());
        out["prices"] = self.prices.to_json();
        let path = index::index_path();
        let count = |runtime: &str| self.index.files.values().filter(|f| f.runtime == runtime).count();
        out["index"] = json!({
            "path": util::tilde(&path),
            "bytes": std::fs::metadata(&path).map(|m| m.len()).unwrap_or(0),
            "builtAt": self.index.built_at,
            "files": self.index.files.len(),
            "requests": self.data.events.len(),
            "duplicates": self.data.duplicates,
            "readNow": self.refresh.parsed,
            "removedNow": self.refresh.removed,
            "tookMs": self.refresh.took_ms as u64,
            "sources": [
                { "runtime": "claude", "label": "Claude Code", "path": util::tilde(&self.roots.claude), "exists": self.roots.claude.is_dir(), "files": count("claude") },
                { "runtime": "codex", "label": "Codex", "path": util::tilde(&self.roots.codex), "exists": self.roots.codex.is_dir(), "files": count("codex") },
            ],
        });
        out
    }
}

/// `days` from the page: nothing or 0 means everything; otherwise 1 to 3660.
fn days_arg(args: &Value) -> Result<Option<i64>> {
    match util::arg_opt::<i64>(args, "days") {
        None | Some(0) => Ok(None),
        Some(n) if (1..=3660).contains(&n) => Ok(Some(n)),
        Some(n) => Err(anyhow!("days must be between 1 and 3660, not {n}")),
    }
}

fn summary(args: &Value) -> Result<Value> {
    let days = days_arg(args)?;
    let l = load(false)?;
    let ctx = l.ctx();
    let mut out = ctx.report(&Scope::Range(days), 20);
    let today = l.today;
    let monday = today - Duration::days(today.weekday().num_days_from_monday() as i64);
    let first = today.with_day(1).unwrap_or(today);
    out["now"] = json!({
        "today": ctx.quick(today, today),
        "yesterday": ctx.quick(today - Duration::days(1), today - Duration::days(1)),
        "week": ctx.quick(monday, today),
        "month": ctx.quick(first, today),
    });
    out["ledger"] = ledger::read(&ledger::default_dir());
    Ok(l.finish(out))
}

fn day(args: &Value) -> Result<Value> {
    let text: String = util::arg(args, "day")?;
    let l = load(false)?;
    let day = if text == "today" {
        l.today
    } else {
        NaiveDate::parse_from_str(&text, "%Y-%m-%d").map_err(|_| anyhow!("day must look like 2026-12-24, not {text}"))?
    };
    Ok(l.finish(l.ctx().report(&Scope::Day(day), 500)))
}

fn model(args: &Value) -> Result<Value> {
    let id: String = util::arg(args, "id")?;
    if id.is_empty() || id.len() > 200 {
        return Err(anyhow!("id must be a model name"));
    }
    let l = load(false)?;
    Ok(l.finish(l.ctx().report(&Scope::Model(id), 500)))
}

fn project(args: &Value) -> Result<Value> {
    let id: String = util::arg(args, "id")?;
    if id.len() > 1024 {
        return Err(anyhow!("id must be a project folder"));
    }
    // Only used to pick rows out of the index; nothing is read from or written to this path.
    let path = util::expand(&id).to_string_lossy().trim_end_matches('/').to_string();
    let l = load(false)?;
    Ok(l.finish(l.ctx().report(&Scope::Project(path), 500)))
}

fn sessions(args: &Value) -> Result<Value> {
    let days = days_arg(args)?;
    let l = load(false)?;
    let full = l.ctx().report(&Scope::Range(days), 1000);
    let out = json!({
        "scope": full["scope"], "totals": full["totals"], "sessions": full["sessions"], "sessionCount": full["sessionCount"],
    });
    Ok(l.finish(out))
}

fn rebuild(args: &Value) -> Result<Value> {
    let roots = roots();
    let path = index::index_path();
    let preview = Preview {
        effect: "Reads every Claude Code and Codex transcript again and rewrites MacBolt's own usage index. No transcript is changed.".into(),
        command: format!(
            "rewrite {} from {} and {}",
            util::shell_quote(&util::tilde(&path)),
            util::shell_quote(&util::tilde(&roots.claude)),
            util::shell_quote(&util::tilde(&roots.codex)),
        ),
        cwd: None,
        destructive: false,
    };
    if let Some(v) = util::guard(args, &preview) {
        return Ok(v);
    }
    let l = load(true)?;
    let mut out = util::done(
        &format!("Read {} transcripts in {} ms and indexed {} requests.", l.refresh.parsed, l.refresh.took_ms, l.data.events.len()),
        None,
    );
    out["files"] = json!(l.refresh.parsed);
    out["requests"] = json!(l.data.events.len());
    out["tookMs"] = json!(l.refresh.took_ms as u64);
    Ok(out)
}

/// Opens a price file (or the folder of them) so a missing price can be added at its source.
fn open_prices(args: &Value) -> Result<Value> {
    let table = prices::Prices::load_all(&prices_dir());
    let target = match util::arg_opt::<String>(args, "file") {
        // Only a file this command itself listed can be opened.
        Some(file) => {
            if !table.files.iter().any(|f| f == &file) {
                return Err(anyhow!("{file} is not one of the price files in {}", util::tilde(&table.dir)));
            }
            table.dir.join(file)
        }
        None => table.dir.clone(),
    };
    if !target.exists() {
        return Err(anyhow!("{} does not exist. Create it, then add a pricing block per model.", util::tilde(&target)));
    }
    let shown = target.to_string_lossy().to_string();
    let preview = Preview {
        effect: format!("Opens {} so you can add or correct a price. Nothing is changed until you save there.", util::tilde(&target)),
        command: util::shell_line("open", &[&shown]),
        cwd: None,
        destructive: false,
    };
    if let Some(v) = util::guard(args, &preview) {
        return Ok(v);
    }
    let out = util::open_with(&shown, None)?;
    Ok(util::done(&format!("Opened {}", util::tilde(&target)), Some(&out)))
}

#[cfg(test)]
mod tests {
    use super::*;

    
    struct Sandbox {
        dir: tempfile::TempDir,
    }

    const KEYS: [&str; 4] = ["BOLT_DATA_DIR", "BOLT_CLAUDE_PROJECTS_DIR", "BOLT_CODEX_SESSIONS_DIR", "BOLT_MODEL_PRICES_DIR"];

    impl Sandbox {
        fn new() -> Self {
            let dir = tempfile::tempdir().unwrap();
            for (key, sub) in KEYS.iter().zip(["data", "claude", "codex", "prices"]) {
                std::env::set_var(key, dir.path().join(sub));
            }
            Sandbox { dir }
        }
        fn write(&self, rel: &str, text: &str) {
            let path = self.dir.path().join(rel);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, text).unwrap();
        }
    }

    impl Drop for Sandbox {
        fn drop(&mut self) {
            for key in KEYS {
                std::env::remove_var(key);
            }
        }
    }

    fn line(request: &str, model: &str, ts: &str, tokens: u64) -> String {
        json!({"type": "assistant", "requestId": request, "timestamp": ts, "cwd": "/w/app",
            "message": {"id": request, "model": model, "usage": {"input_tokens": tokens, "output_tokens": 0}}})
        .to_string()
    }

    #[test]
    fn rebuild_previews_and_touches_nothing_until_confirmed() {
        let _lock = crate::util::test_lock();
        let sandbox = Sandbox::new();
        sandbox.write("claude/-w-app/s1.jsonl", &line("r1", "model-a", "2026-03-01T12:00:00Z", 10));
        let index_file = sandbox.dir.path().join("data/cache/usage-index.json");

        let v = dispatch("usage.rebuild", &json!({})).unwrap().unwrap();
        assert_eq!(v["preview"]["destructive"], false);
        assert!(v["preview"]["command"].as_str().unwrap().contains("usage-index.json"));
        assert!(!index_file.exists(), "a preview must not write the index");

        // With a confirmation the guard either lets it through or, under BOLT_DRY_RUN, answers with a dry run.
        let confirmed = dispatch("usage.rebuild", &json!({"confirm": true})).unwrap().unwrap();
        if confirmed["dryRun"] == true {
            assert!(!index_file.exists(), "a dry run must not write the index");
            let l = load(true).unwrap();
            assert_eq!(l.data.events.len(), 1);
        } else {
            assert_eq!(confirmed["done"], true);
            assert_eq!(confirmed["requests"], 1);
        }
        assert!(index_file.exists());
    }

    #[test]
    fn summary_reads_transcripts_and_prices_what_it_can() {
        let _lock = crate::util::test_lock();
        let sandbox = Sandbox::new();
        let text = [line("r1", "model-a", "2026-03-01T12:00:00Z", 1_000_000), line("r2", "model-zz", "2026-03-01T12:01:00Z", 500)].join("\n");
        sandbox.write("claude/-w-app/s1.jsonl", &text);
        sandbox.write("prices/acme.json", prices::tests::SAMPLE);

        let v = dispatch("usage.summary", &json!({})).unwrap().unwrap();
        assert_eq!(v["available"], true);
        assert_eq!(v["totals"]["tokens"], 1_000_500);
        assert_eq!(v["totals"]["cost"], 4.0);
        assert_eq!(v["totals"]["unpricedTokens"], 500);
        assert_eq!(v["index"]["readNow"], 1);
        assert_eq!(v["index"]["sources"][0]["files"], 1);
        assert_eq!(v["prices"]["files"][0], "acme.json");
        assert_eq!(v["byModel"][1]["cost"], Value::Null);
        assert!(v["now"]["today"]["tokens"].is_u64());

        // The second call finds nothing new to read.
        let again = dispatch("usage.sessions", &json!({"days": 0})).unwrap().unwrap();
        assert_eq!(again["index"]["readNow"], 0);
        assert_eq!(again["sessions"][0]["id"], "s1");
        assert_eq!(again["sessions"][0]["projectName"], "app");

        let model = dispatch("usage.model", &json!({"id": "model-zz"})).unwrap().unwrap();
        assert_eq!(model["scope"]["priced"], false);
        assert_eq!(model["totals"]["tokens"], 500);
        let project = dispatch("usage.project", &json!({"id": "/w/app/"})).unwrap().unwrap();
        assert_eq!(project["totals"]["requests"], 2);
    }

    #[test]
    fn no_transcripts_is_a_state_not_an_error() {
        let _lock = crate::util::test_lock();
        let _sandbox = Sandbox::new();
        let v = dispatch("usage.summary", &json!({"days": 7})).unwrap().unwrap();
        assert_eq!(v["available"], false);
        assert!(v["reason"].as_str().unwrap().contains("No Claude Code or Codex transcripts"));
        assert_eq!(v["totals"]["tokens"], 0);
        assert!(v["sessions"].as_array().unwrap().is_empty());
        // With no price files of the operator's own, the published prices still stand.
        assert_eq!(v["prices"]["files"], json!([]));
        assert_eq!(v["prices"]["available"], true);
    }

    #[test]
    fn arguments_from_the_page_are_checked() {
        let _lock = crate::util::test_lock();
        let sandbox = Sandbox::new();
        sandbox.write("prices/acme.json", prices::tests::SAMPLE);
        assert!(dispatch("usage.day", &json!({"day": "../etc"})).unwrap().is_err());
        assert!(dispatch("usage.day", &json!({})).unwrap().is_err());
        assert!(dispatch("usage.summary", &json!({"days": -3})).unwrap().is_err());
        assert!(dispatch("usage.model", &json!({"id": ""})).unwrap().is_err());
        assert!(dispatch("usage.open_prices", &json!({"file": "../../secrets.json"})).unwrap().is_err());
        let v = dispatch("usage.open_prices", &json!({"file": "acme.json"})).unwrap().unwrap();
        assert!(v["preview"]["command"].as_str().unwrap().starts_with("open "));
        assert_eq!(v["preview"]["destructive"], false);
        assert!(dispatch("usage.nothing", &json!({})).is_none());
    }
}
