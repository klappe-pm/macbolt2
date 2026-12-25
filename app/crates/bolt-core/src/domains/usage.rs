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
use report::{Ctx, Filter, Scope};
use serde_json::{json, Value};
use std::path::PathBuf;

pub fn dispatch(cmd: &str, args: &Value) -> Option<Result<Value>> {
    match cmd {
        "usage.summary" => Some(summary(args)),
        "usage.budget" => Some(budget()),
        "usage.day" => Some(day(args)),
        "usage.model" => Some(model(args)),
        "usage.project" => Some(project(args)),
        "usage.sessions" => Some(sessions(args)),
        "usage.requests" => Some(requests(args)),
        "usage.files" => Some(files(args)),
        "usage.ledger" => Some(Ok(ledger_json())),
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

pub fn prices_dir() -> PathBuf {
    std::env::var("BOLT_MODEL_PRICES_DIR").map(PathBuf::from).unwrap_or_else(|_| prices::default_dir())
}

/// Where the Workbench writes its cost receipts. `BOLT_COST_LEDGER_DIR` overrides it, so tests never read the operator's own.
fn ledger_dir() -> PathBuf {
    std::env::var("BOLT_COST_LEDGER_DIR").map(PathBuf::from).unwrap_or_else(|_| ledger::default_dir())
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
    repos: Vec<PathBuf>,
    data: report::Data,
    prices: prices::Prices,
    today: NaiveDate,
}

fn load(rebuild: bool) -> Result<Loaded> {
    let roots = roots();
    let (index, refresh) = index::load(&roots, rebuild)?;
    let repos = util::find_repos();
    let data = report::flatten(&index, &repos, &local_clock);
    Ok(Loaded { roots, index, refresh, repos, data, prices: prices::Prices::load_all(&prices_dir()), today: Local::now().date_naive() })
}

/// The ledger as the Workbench recorded it, with nothing else loaded. Cheap: it never reads a transcript.
fn ledger_json() -> Value {
    ledger::read(&ledger_dir())
}

impl Loaded {
    fn ctx(&self) -> Ctx<'_> {
        Ctx { data: &self.data, prices: &self.prices, today: self.today }
    }

    /// True when the file was read by the last refresh that read anything, whichever call ran it. The
    /// summary's count and the files list are built from this same test, so they agree.
    fn read_last(&self, f: &index::FileEntry) -> bool {
        !f.read_at.is_empty() && f.read_at == self.index.built_at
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
                let id = row["id"].as_str().unwrap_or("");
                let title = titles.get(id).cloned();
                // What the session was about, else its id: the name a list shows first.
                row["name"] = json!(title.clone().unwrap_or_else(|| format!("Session {}", id.chars().take(8).collect::<String>())));
                row["title"] = json!(title);
            }
        }
        out["today"] = json!(self.today.to_string());
        out["prices"] = self.prices.to_json();
        let path = index::index_path();
        let count = |runtime: &str| self.index.files.values().filter(|f| f.runtime == runtime).count();
        let read_last = self.index.files.values().filter(|f| self.read_last(f)).count();
        out["index"] = json!({
            "path": util::tilde(&path),
            "bytes": std::fs::metadata(&path).map(|m| m.len()).unwrap_or(0),
            "builtAt": self.index.built_at,
            "files": self.index.files.len(),
            "requests": self.data.events.len(),
            "duplicates": self.data.duplicates,
            "readNow": self.refresh.parsed,
            "readLast": read_last,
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

/// An optional argument that must have the right type when it is given. `util::arg_opt` drops a value of the
/// wrong type, which would widen a list instead of refusing it; here `{"runtime": 5}` is an error.
fn typed_opt<T: serde::de::DeserializeOwned>(args: &Value, key: &str, what: &str) -> Result<Option<T>> {
    match args.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(v) => serde_json::from_value(v.clone()).map(Some).map_err(|_| anyhow!("{key} must be {what}, not {v}")),
    }
}

/// `days` from the page: nothing or 0 means everything; otherwise 1 to 3660.
fn days_arg(args: &Value) -> Result<Option<i64>> {
    match typed_opt::<i64>(args, "days", "a number of days")? {
        None | Some(0) => Ok(None),
        Some(n) if (1..=3660).contains(&n) => Ok(Some(n)),
        Some(n) => Err(anyhow!("days must be between 1 and 3660, not {n}")),
    }
}

fn date_arg(args: &Value, key: &str) -> Result<Option<NaiveDate>> {
    match typed_opt::<String>(args, key, "a date like 2026-12-24")? {
        None => Ok(None),
        Some(t) if t.is_empty() => Ok(None),
        Some(t) => NaiveDate::parse_from_str(&t, "%Y-%m-%d").map(Some).map_err(|_| anyhow!("{key} must look like 2026-12-24, not {t}")),
    }
}

/// Which days a list covers: one `day`, a `from`..`to` span, or the last `days` (0 or none is all time).
fn scope_arg(args: &Value, today: NaiveDate) -> Result<Scope> {
    if let Some(text) = typed_opt::<String>(args, "day", "a date like 2026-12-24")?.filter(|t| !t.is_empty()) {
        return Ok(Scope::Day(if text == "today" { today } else { date_arg(args, "day")?.unwrap() }));
    }
    match (date_arg(args, "from")?, date_arg(args, "to")?) {
        (None, None) => Ok(Scope::Range(days_arg(args)?)),
        (from, to) => {
            let from = from.unwrap_or(today - Duration::days(3660));
            let to = to.unwrap_or(today);
            if from > to {
                return Err(anyhow!("from must not be after to"));
            }
            if (to - from).num_days() > 3660 {
                return Err(anyhow!("a span can cover at most 3660 days"));
            }
            Ok(Scope::Span(from, to))
        }
    }
}

/// The optional narrowing a list accepts: runtime, hour, model, project ("" for no folder), session, agent.
fn filter_arg(args: &Value) -> Result<Filter> {
    let mut f = Filter::default();
    if let Some(r) = typed_opt::<String>(args, "runtime", "claude or codex")?.filter(|r| !r.is_empty()) {
        f.runtime = Some(report::RUNTIMES.iter().position(|(id, _)| *id == r).ok_or_else(|| anyhow!("runtime must be claude or codex, not {r}"))? as u8);
    }
    if let Some(h) = args.get("hour").filter(|v| !v.is_null()) {
        // The page sends the bar's label ("09"); a number is accepted too. An empty string is no filter.
        let n = match h {
            Value::Number(n) => n.as_i64().ok_or_else(|| anyhow!("hour must be 0 to 23"))?,
            Value::String(t) if t.is_empty() => -1,
            Value::String(t) => t.parse::<i64>().map_err(|_| anyhow!("hour must be 0 to 23, not {t}"))?,
            _ => return Err(anyhow!("hour must be 0 to 23")),
        };
        if n >= 0 {
            if n > 23 {
                return Err(anyhow!("hour must be 0 to 23, not {n}"));
            }
            f.hour = Some(n as u8);
        }
    }
    if let Some(m) = typed_opt::<String>(args, "model", "a model name")?.filter(|m| !m.is_empty()) {
        if m.len() > 200 {
            return Err(anyhow!("model must be a model name"));
        }
        f.model = Some(m);
    }
    if let Some(p) = typed_opt::<String>(args, "project", "a folder")? {
        if p.len() > 1024 {
            return Err(anyhow!("project must be a folder"));
        }
        // "" selects the requests with no folder recorded; anything else is a folder, only used to pick rows.
        // "/" stays "/", the way `resolve_project` names it; trimmed to "" it would pick the no-folder group.
        f.project = Some(if p.is_empty() {
            p
        } else {
            match util::expand(&p).to_string_lossy().trim_end_matches('/') {
                "" => "/".to_string(),
                trimmed => trimmed.to_string(),
            }
        });
    }
    if let Some(id) = typed_opt::<String>(args, "session", "a session id")?.filter(|s| !s.is_empty()) {
        if id.len() > 200 || id.chars().any(char::is_control) {
            return Err(anyhow!("session must be a session id"));
        }
        f.session = Some(id);
    }
    f.agent = typed_opt::<bool>(args, "agent", "true or false")?;
    Ok(f)
}

fn summary(args: &Value) -> Result<Value> {
    let days = days_arg(args)?;
    let l = load(false)?;
    let ctx = l.ctx();
    let mut out = ctx.report(&Scope::Range(days), &Filter::default(), 20);
    let today = l.today;
    let monday = today - Duration::days(today.weekday().num_days_from_monday() as i64);
    let first = today.with_day(1).unwrap_or(today);
    out["now"] = json!({
        "today": ctx.quick(today, today),
        "yesterday": ctx.quick(today - Duration::days(1), today - Duration::days(1)),
        "week": ctx.quick(monday, today),
        "month": ctx.quick(first, today),
    });
    out["budget"] = budget_block(&ctx, today);
    out["ledger"] = ledger::read(&ledger_dir());
    Ok(l.finish(out))
}

/// The monthly budget from Settings (`monthlyBudgetUsd`); none when it is blank or not a number above zero.
fn monthly_budget() -> Option<f64> {
    util::settings().get("monthlyBudgetUsd").and_then(|v| v.as_f64()).filter(|n| n.is_finite() && *n > 0.0)
}

/// This month's estimated cost against the budget, or null when no budget is set. `share` is spent
/// over budget (1.0 is exactly on it); `unpricedTokens` says how much of the month has no price.
fn budget_block(ctx: &Ctx, today: NaiveDate) -> Value {
    let Some(limit) = monthly_budget() else { return Value::Null };
    let first = today.with_day(1).unwrap_or(today);
    let month = ctx.quick(first, today);
    let spent = month["cost"].as_f64().unwrap_or(0.0);
    json!({
        "monthlyUsd": limit,
        "spentThisMonthUsd": spent,
        "share": (spent / limit * 10_000.0).round() / 10_000.0,
        "month": first.format("%Y-%m").to_string(),
        "from": first.to_string(),
        "to": today.to_string(),
        "unpricedTokens": month["unpricedTokens"],
    })
}

/// `usage.budget {}`: the budget block alone, for the Needs you list. Light: totals only, no breakdown.
fn budget() -> Result<Value> {
    if monthly_budget().is_none() {
        return Ok(json!({ "available": true, "budget": Value::Null }));
    }
    let l = load(false)?;
    Ok(json!({ "available": l.roots.any_exists(), "budget": budget_block(&l.ctx(), l.today) }))
}

fn day(args: &Value) -> Result<Value> {
    let text: String = util::arg(args, "day")?;
    let l = load(false)?;
    let day = if text == "today" {
        l.today
    } else {
        NaiveDate::parse_from_str(&text, "%Y-%m-%d").map_err(|_| anyhow!("day must look like 2026-12-24, not {text}"))?
    };
    Ok(l.finish(l.ctx().report(&Scope::Day(day), &Filter::default(), 500)))
}

fn model(args: &Value) -> Result<Value> {
    let id: String = util::arg(args, "id")?;
    if id.is_empty() || id.len() > 200 {
        return Err(anyhow!("id must be a model name"));
    }
    let l = load(false)?;
    Ok(l.finish(l.ctx().report(&Scope::Model(id), &Filter::default(), 500)))
}

fn project(args: &Value) -> Result<Value> {
    let id: String = util::arg(args, "id")?;
    if id.len() > 1024 {
        return Err(anyhow!("id must be a project folder"));
    }
    // Only used to pick rows out of the index; nothing is read from or written to this path.
    let path = util::expand(&id).to_string_lossy().trim_end_matches('/').to_string();
    let l = load(false)?;
    Ok(l.finish(l.ctx().report(&Scope::Project(path), &Filter::default(), 500)))
}

/// `usage.sessions {days?|day?|from?,to?, runtime?, hour?, model?, project?, session?, agent?}`: every session in the
/// scope that the filter keeps, most tokens first (capped at 1000; `sessionCount` is the true number). The totals
/// cover the same filtered requests, so the numbers above the list and the rows agree.
fn sessions(args: &Value) -> Result<Value> {
    let filter = filter_arg(args)?;
    let l = load(false)?;
    let scope = scope_arg(args, l.today)?;
    let full = l.ctx().report(&scope, &filter, 1000);
    let out = json!({
        "scope": full["scope"], "filter": full["filter"], "totals": full["totals"], "sessions": full["sessions"], "sessionCount": full["sessionCount"],
    });
    Ok(l.finish(out))
}

/// `usage.requests {same arguments as usage.sessions}`: the model calls themselves, newest first (capped at 2000;
/// `requestCount` is the true number). The lowest record behind every count on the usage screens.
fn requests(args: &Value) -> Result<Value> {
    let filter = filter_arg(args)?;
    let l = load(false)?;
    let scope = scope_arg(args, l.today)?;
    Ok(l.finish(l.ctx().requests(&scope, &filter, 2000)))
}

/// `usage.files {runtime?, session?, changed?, duplicates?}`: every transcript the index read, with what was
/// counted from it. `changed` keeps the files read by the last refresh that read anything (the ones behind the
/// summary's count, whichever call did the reading); `duplicates` keeps the files with a request already counted
/// from another file.
fn files(args: &Value) -> Result<Value> {
    let filter = filter_arg(args)?;
    // A file holds many models, folders and hours, so these filters cannot pick files; dropping them quietly
    // would widen the list, so they are refused.
    for (key, given) in [("model", filter.model.is_some()), ("project", filter.project.is_some()), ("hour", filter.hour.is_some()), ("agent", filter.agent.is_some())] {
        if given {
            return Err(anyhow!("usage.files takes runtime, session, changed and duplicates, not {key}"));
        }
    }
    let changed_only = typed_opt::<bool>(args, "changed", "true or false")?.unwrap_or(false);
    let duplicates_only = typed_opt::<bool>(args, "duplicates", "true or false")?.unwrap_or(false);
    let l = load(false)?;
    let mut rows: Vec<Value> = l
        .index
        .files
        .iter()
        .filter(|(path, f)| {
            filter.runtime.is_none_or(|r| report::RUNTIMES[r as usize].0 == f.runtime)
                && filter.session.as_ref().is_none_or(|s| s == &f.session)
                && (!changed_only || l.read_last(f))
                && (!duplicates_only || l.data.duplicates_by_file.get(path.as_str()).is_some_and(|n| *n > 0))
        })
        .map(|(path, f)| {
            let project = f.folders.first().map(|folder| report::resolve_project(folder, &l.repos));
            let label = report::RUNTIMES.iter().find(|(id, _)| *id == f.runtime).map(|(_, l)| *l).unwrap_or(f.runtime.as_str());
            json!({
                "path": util::tilde(std::path::Path::new(path)),
                "fullPath": path,
                "name": std::path::Path::new(path).file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_else(|| path.clone()),
                "runtime": f.runtime,
                "runtimeLabel": label,
                "session": f.session,
                "agent": f.agent,
                "size": f.size,
                "modified": chrono::DateTime::from_timestamp(f.mtime, 0).map(|t| t.to_rfc3339_opts(chrono::SecondsFormat::Secs, true)),
                "requests": f.events.len(),
                "counted": l.data.counted_by_file.get(path).copied().unwrap_or(0),
                "duplicates": l.data.duplicates_by_file.get(path).copied().unwrap_or(0),
                "models": f.models.len(),
                "folder": f.folders.first(),
                "project": project.as_ref().map(|p| p.path.clone()),
                "projectName": project.as_ref().map(|p| p.name.clone()),
                "known": project.as_ref().map(|p| p.known).unwrap_or(false),
                "readAt": if f.read_at.is_empty() { Value::Null } else { json!(f.read_at) },
                "readLast": l.read_last(f),
            })
        })
        .collect();
    rows.sort_by(|a, b| b["modified"].as_str().cmp(&a["modified"].as_str()));
    let count = rows.len();
    Ok(l.finish(json!({ "filter": full_filter_json(&filter, changed_only, duplicates_only), "files": rows, "fileCount": count })))
}

fn full_filter_json(filter: &Filter, changed: bool, duplicates: bool) -> Value {
    json!({
        "runtime": filter.runtime.map(|r| report::RUNTIMES[r as usize].0),
        "session": filter.session,
        "changed": changed,
        "duplicates": duplicates,
    })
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

    const KEYS: [&str; 5] = ["BOLT_DATA_DIR", "BOLT_CLAUDE_PROJECTS_DIR", "BOLT_CODEX_SESSIONS_DIR", "BOLT_MODEL_PRICES_DIR", "BOLT_COST_LEDGER_DIR"];

    impl Sandbox {
        fn new() -> Self {
            let dir = tempfile::tempdir().unwrap();
            for (key, sub) in KEYS.iter().zip(["data", "claude", "codex", "prices", "ledger"]) {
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
    fn the_budget_is_this_month_against_the_setting() {
        let _lock = crate::util::test_lock();
        let sandbox = Sandbox::new();
        let now = chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, true);
        // One million input tokens of model-a this month: $4 at the sample price.
        sandbox.write("claude/-w-app/s1.jsonl", &line("r1", "model-a", &now, 1_000_000));
        sandbox.write("prices/acme.json", prices::tests::SAMPLE);

        // No budget set: the block is null and nothing is read for it.
        assert_eq!(dispatch("usage.summary", &json!({})).unwrap().unwrap()["budget"], Value::Null);
        assert_eq!(dispatch("usage.budget", &json!({})).unwrap().unwrap(), json!({ "available": true, "budget": null }));

        sandbox.write("data/settings.json", r#"{ "monthlyBudgetUsd": 5 }"#);
        let v = dispatch("usage.summary", &json!({})).unwrap().unwrap();
        let b = &v["budget"];
        assert_eq!((b["monthlyUsd"].as_f64(), b["spentThisMonthUsd"].as_f64(), b["share"].as_f64()), (Some(5.0), Some(4.0), Some(0.8)));
        assert_eq!(b["month"], Local::now().format("%Y-%m").to_string());
        let light = dispatch("usage.budget", &json!({})).unwrap().unwrap();
        assert_eq!(light["available"], true);
        assert_eq!(light["budget"]["share"], 0.8);
        assert!(light.get("byModel").is_none(), "totals only");

        // Zero or nonsense in the file means no budget, never a division by zero.
        sandbox.write("data/settings.json", r#"{ "monthlyBudgetUsd": 0 }"#);
        assert_eq!(dispatch("usage.budget", &json!({})).unwrap().unwrap()["budget"], Value::Null);
        sandbox.write("data/settings.json", r#"{ "monthlyBudgetUsd": "fifty" }"#);
        assert_eq!(dispatch("usage.budget", &json!({})).unwrap().unwrap()["budget"], Value::Null);
    }

    #[test]
    fn lists_narrow_to_what_the_page_asks_for() {
        let _lock = crate::util::test_lock();
        let sandbox = Sandbox::new();
        let text = [line("r1", "model-a", "2026-03-01T12:00:00Z", 100), line("r2", "model-zz", "2026-03-01T15:00:00Z", 500)].join("\n");
        sandbox.write("claude/-w-app/s1.jsonl", &text);
        sandbox.write("claude/-w-app/s2.jsonl", &line("r3", "model-a", "2026-03-02T12:00:00Z", 7));
        sandbox.write("prices/acme.json", prices::tests::SAMPLE);
        // The report counts in the local clock, so the days the page would name come from it too.
        let local = |ts: &str| local_clock(chrono::DateTime::parse_from_rfc3339(ts).unwrap().timestamp());
        let day1 = local("2026-03-01T12:00:00Z").0.to_string();
        let day2 = local("2026-03-02T12:00:00Z").0.to_string();

        // One day, one model: only the session that used it that day, and totals over the same requests.
        let v = dispatch("usage.sessions", &json!({"day": day1, "model": "model-a"})).unwrap().unwrap();
        assert_eq!(v["sessionCount"], 1);
        assert_eq!(v["sessions"][0]["id"], "s1");
        assert_eq!(v["sessions"][0]["name"], "Session s1");
        assert_eq!(v["totals"]["requests"], 1);
        assert_eq!(v["filter"]["model"], "model-a");
        assert_eq!(v["scope"]["kind"], "day");

        // A span of days, as the Periods table links it.
        let span = dispatch("usage.sessions", &json!({"from": day2, "to": day2})).unwrap().unwrap();
        assert_eq!(span["sessions"][0]["id"], "s2");
        assert_eq!((span["scope"]["kind"].as_str(), span["scope"]["from"].as_str()), (Some("range"), Some(day2.as_str())));

        // The hour the bar names, in the local clock the report used.
        let (_, hour) = local("2026-03-01T15:00:00Z");
        let at = dispatch("usage.requests", &json!({"hour": format!("{hour:02}"), "days": 0})).unwrap().unwrap();
        assert_eq!(at["requestCount"], 1);
        assert_eq!(at["requests"][0]["model"], "model-zz");
        assert_eq!(at["requests"][0]["cost"], Value::Null);
        assert_eq!(at["requests"][0]["session"], "s1");

        // Requests newest first, with the project the folder resolved to and a price where there is one.
        let all = dispatch("usage.requests", &json!({"days": 0})).unwrap().unwrap();
        assert_eq!(all["requestCount"], 3);
        assert_eq!(all["requests"][0]["time"], "2026-03-02T12:00:00Z");
        assert_eq!(all["requests"][0]["projectName"], "app");
        assert!(all["requests"][0]["cost"].as_f64().unwrap() > 0.0);

        // The files behind the counts, each with what was counted from it.
        let files = dispatch("usage.files", &json!({})).unwrap().unwrap();
        assert_eq!(files["fileCount"], 2);
        assert_eq!(files["files"].as_array().unwrap().iter().map(|f| f["requests"].as_u64().unwrap()).sum::<u64>(), 3);
        // The first call above read both files; this call read nothing. "Changed" still lists the two, because
        // each file remembers the refresh that read it, so the count on the summary and this list agree.
        assert_eq!(files["index"]["readNow"], 0);
        assert_eq!(files["index"]["readLast"], 2);
        assert_eq!(files["files"][0]["readLast"], true);
        assert_eq!(files["files"][0]["readAt"], files["index"]["builtAt"]);
        let changed = dispatch("usage.files", &json!({"changed": true})).unwrap().unwrap();
        assert_eq!(changed["fileCount"], 2);
        assert_eq!(changed["filter"]["changed"], true);
        let one = dispatch("usage.files", &json!({"session": "s2"})).unwrap().unwrap();
        assert_eq!(one["fileCount"], 1);
        assert_eq!(one["files"][0]["name"], "s2.jsonl");

        // A new transcript that repeats a request already counted from s1: the next refresh reads only it, so it
        // alone is "changed", and it is the one file with a duplicate.
        std::thread::sleep(std::time::Duration::from_millis(1100));
        sandbox.write("claude/-w-app/s3.jsonl", &[line("r1", "model-a", "2026-03-01T12:00:00Z", 100), line("r4", "model-a", "2026-03-03T12:00:00Z", 9)].join("\n"));
        let changed = dispatch("usage.files", &json!({"changed": true})).unwrap().unwrap();
        assert_eq!(changed["index"]["readNow"], 1);
        assert_eq!(changed["index"]["readLast"], 1);
        assert_eq!(changed["fileCount"], 1);
        assert_eq!(changed["files"][0]["name"], "s3.jsonl");
        assert_eq!(changed["files"][0]["duplicates"], 1);
        let dups = dispatch("usage.files", &json!({"duplicates": true})).unwrap().unwrap();
        assert_eq!(dups["fileCount"], 1);
        assert_eq!(dups["files"][0]["name"], "s3.jsonl");
        assert_eq!(dups["index"]["duplicates"], 1);
        assert_eq!(dispatch("usage.files", &json!({"changed": true, "runtime": "codex"})).unwrap().unwrap()["fileCount"], 0);

        // "" is the group with no folder recorded, distinct from no filter at all.
        let none = dispatch("usage.sessions", &json!({"project": ""})).unwrap().unwrap();
        assert_eq!(none["sessionCount"], 0);
        assert_eq!(none["filter"]["project"], "");
        let app = dispatch("usage.sessions", &json!({"project": "/w/app/"})).unwrap().unwrap();
        assert_eq!(app["sessionCount"], 3);

        // Bad filters are refused before anything is read, and so is a value of the wrong type: a filter that
        // was quietly dropped would widen the list instead of refusing it.
        assert!(dispatch("usage.sessions", &json!({"runtime": "vim"})).unwrap().is_err());
        assert!(dispatch("usage.sessions", &json!({"hour": 24})).unwrap().is_err());
        assert!(dispatch("usage.sessions", &json!({"from": day2, "to": day1})).unwrap().is_err());
        assert!(dispatch("usage.requests", &json!({"day": "yesterday"})).unwrap().is_err());
        assert!(dispatch("usage.sessions", &json!({"runtime": 5, "days": 7})).unwrap().is_err());
        assert!(dispatch("usage.sessions", &json!({"agent": "yes", "days": 7})).unwrap().is_err());
        assert!(dispatch("usage.sessions", &json!({"days": "7"})).unwrap().is_err());
        assert!(dispatch("usage.requests", &json!({"model": 3})).unwrap().is_err());
        assert!(dispatch("usage.requests", &json!({"project": ["a"]})).unwrap().is_err());
        assert!(dispatch("usage.files", &json!({"changed": "yes"})).unwrap().is_err());
        // usage.files cannot narrow by these, so it refuses them instead of listing every file.
        for arg in [json!({"model": "nope"}), json!({"project": "/x"}), json!({"project": ""}), json!({"hour": 3}), json!({"agent": true})] {
            assert!(dispatch("usage.files", &arg).unwrap().is_err(), "{arg}");
        }
        assert!(dispatch("usage.files", &json!({"model": "", "hour": ""})).unwrap().is_ok());
        // Null is the same as leaving the argument out.
        assert_eq!(dispatch("usage.sessions", &json!({"runtime": null, "days": null, "agent": null})).unwrap().unwrap()["sessionCount"], 3);

        // The ledger alone never loads the index; the sandbox has no receipts, which is a state.
        let ledger = dispatch("usage.ledger", &json!({})).unwrap().unwrap();
        assert_eq!(ledger["available"], false);
        assert!(ledger["rows"].as_array().unwrap().is_empty());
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
        assert!(dispatch("usage.summary", &json!({"days": "7"})).unwrap().is_err());
        assert!(dispatch("usage.model", &json!({"id": ""})).unwrap().is_err());
        assert!(dispatch("usage.open_prices", &json!({"file": "../../secrets.json"})).unwrap().is_err());
        let v = dispatch("usage.open_prices", &json!({"file": "acme.json"})).unwrap().unwrap();
        assert!(v["preview"]["command"].as_str().unwrap().starts_with("open "));
        assert_eq!(v["preview"]["destructive"], false);
        assert!(dispatch("usage.nothing", &json!({})).is_none());
    }
}
