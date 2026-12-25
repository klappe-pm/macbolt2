//! vercel: the projects that ship to Vercel, read with the signed-in `vercel` CLI (`vercel api`, GET only)
//! and matched to local folders through `.vercel/project.json`.
//!
//! Vercel's raw answers carry environment variable values, emails and token claims. Nothing raw is
//! returned or cached: every row is rebuilt here from a fixed list of fields.

use super::links::{self, Links};
use super::{cache_read, cache_write, iso_of, now_iso, str_of, tool_message, unavailable, CACHE_SECS};
use crate::util::{self, arg, arg_opt};
use anyhow::{anyhow, Result};
use once_cell::sync::Lazy;
use regex::Regex;
use rayon::prelude::*;
use serde_json::{json, Value};
use std::collections::BTreeMap;

pub fn dispatch(cmd: &str, args: &Value) -> Option<Result<Value>> {
    match cmd {
        "vercel.projects" => Some(projects(args)),
        "vercel.get" => Some(get(args)),
        "vercel.redeploy" => Some(change(args, Kind::Redeploy)),
        "vercel.promote" => Some(change(args, Kind::Promote)),
        "vercel.open" => Some(open(args)),
        _ => None,
    }
}

static PROJECT_ID: Lazy<Regex> = Lazy::new(|| Regex::new(r"^prj_[A-Za-z0-9]{1,64}$").unwrap());
static DEPLOYMENT_ID: Lazy<Regex> = Lazy::new(|| Regex::new(r"^dpl_[A-Za-z0-9]{1,64}$").unwrap());
static TEAM_ID: Lazy<Regex> = Lazy::new(|| Regex::new(r"^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$").unwrap());
static DEPLOY_HOST: Lazy<Regex> = Lazy::new(|| Regex::new(r"^[a-z0-9][a-z0-9.-]{0,200}\.[a-z]{2,24}$").unwrap());

/// What went wrong reading Vercel: not installed or signed out (a state), or a real failure.
pub(crate) enum Off {
    State(Value),
    Broke(anyhow::Error),
}

pub(crate) fn off_state() -> Option<Value> {
    if !util::has_tool("vercel") {
        return Some(unavailable("The Vercel CLI is not installed.", "npm install -g vercel"));
    }
    None
}

/// `vercel whoami --json`, as the CLI printed it (user name, team, plan). `Ok(Some)` when signed in,
/// `Ok(None)` when signed out, `Err` when the CLI did not answer in time. A signed-in answer is kept for
/// five minutes in `cache/vercel-whoami.json` so the screens that ask (`vercel.projects`, `dns.providers`)
/// do not each run the CLI; a signed-out one is never kept, so a sign-in shows at once.
pub(crate) fn whoami(refresh: bool) -> Result<Option<Value>> {
    if !refresh {
        if let Some(cached) = cache_read("vercel-whoami", CACHE_SECS) {
            return Ok(Some(cached));
        }
    }
    let out = util::run("vercel", &["whoami", "--json", "--non-interactive"], None, 10)?;
    let Some(kept) = whoami_kept(&out.stdout) else { return Ok(None) };
    cache_write("vercel-whoami", &kept);
    Ok(Some(kept))
}

/// What `vercel whoami --json` printed, cut down to the names the page shows: `None` when it is not a
/// signed-in answer (an error line, an empty answer), so nothing is kept for a signed-out CLI. The raw
/// answer carries an email and token claims; they are dropped here.
fn whoami_kept(stdout: &str) -> Option<Value> {
    let v = serde_json::from_str::<Value>(stdout.trim()).ok().filter(|v| v.get("username").is_some())?;
    Some(json!({
        "username": str_of(&v, "username"),
        "team": v.get("team").map(|t| json!({ "slug": str_of(t, "slug"), "name": str_of(t, "name") })),
        "plan": str_of(&v, "plan"),
    }))
}

/// One GET through `vercel api`. The CLI adds the sign-in itself, so no token is ever handled here.
pub(crate) fn api(path: &str) -> std::result::Result<Value, Off> {
    if let Some(state) = off_state() {
        return Err(Off::State(state));
    }
    let out = util::run("vercel", &["api", path, "--raw", "--non-interactive"], None, 20).map_err(Off::Broke)?;
    let parsed: Option<Value> = serde_json::from_str(out.stdout.trim()).ok();
    if out.ok {
        if let Some(v) = parsed {
            if v.get("error").is_none() {
                return Ok(v);
            }
        }
    }
    let text = format!("{} {}", out.stdout, out.stderr).to_lowercase();
    if text.contains("not_authenticated") || text.contains("no existing credentials") || text.contains("not authenticated") || text.contains("vercel login") || text.contains("forbidden") && text.contains("token") {
        return Err(Off::State(unavailable("The Vercel CLI is not signed in.", "vercel login")));
    }
    let api_message = serde_json::from_str::<Value>(out.stdout.trim()).ok().and_then(|v| v.get("error").and_then(|e| str_of(e, "message")));
    Err(Off::Broke(anyhow!("Vercel did not answer {path}: {}", api_message.unwrap_or_else(|| tool_message(&out)))))
}

fn state_label(state: Option<&str>) -> &'static str {
    match state {
        Some("READY") => "Ready",
        Some("ERROR") => "Failed",
        Some("BUILDING") => "Building",
        Some("QUEUED") => "Queued",
        Some("INITIALIZING") => "Starting",
        Some("CANCELED") => "Cancelled",
        Some(_) => "Unknown",
        None => "Never deployed",
    }
}

fn strings(v: Option<&Value>) -> Vec<String> {
    v.and_then(|x| x.as_array()).map(|a| a.iter().filter_map(|s| s.as_str().map(|s| s.to_string())).collect()).unwrap_or_default()
}

/// Environment variable names and where each applies. Values are dropped here and go no further.
pub(crate) fn env_names(project: &Value) -> Vec<Value> {
    let mut rows: Vec<Value> = project
        .get("env")
        .and_then(|e| e.as_array())
        .map(|list| {
            list.iter()
                .filter_map(|e| {
                    let key = str_of(e, "key")?;
                    let targets = match e.get("target") {
                        Some(Value::Array(a)) => a.iter().filter_map(|t| t.as_str().map(|s| s.to_string())).collect(),
                        Some(Value::String(s)) => vec![s.clone()],
                        _ => vec![],
                    };
                    Some(json!({
                        "key": key,
                        "production": targets.iter().any(|t| t == "production"),
                        "preview": targets.iter().any(|t| t == "preview"),
                        "development": targets.iter().any(|t| t == "development"),
                        "kind": str_of(e, "type"),
                        "branch": str_of(e, "gitBranch"),
                        "updatedAt": iso_of(e.get("updatedAt")),
                    }))
                })
                .collect()
        })
        .unwrap_or_default();
    rows.sort_by(|a, b| a["key"].as_str().cmp(&b["key"].as_str()));
    rows
}

/// Puts the project's own domains on its row. The row only knows the names of the newest production deploy:
/// a domain added after that deploy is missing from them, and a deploy that failed or was cancelled never got
/// them, though the site is still served there. The project's domain list is the record, so it decides
/// `domains`, `domainCount` and the `aliases` the DNS screen matches domains against.
fn with_domains(row: &mut Value, domains: &[Value]) {
    let live = |d: &&Value| d["redirect"].is_null() && d["branch"].is_null();
    let custom: Vec<&str> = domains.iter().filter_map(|d| d["name"].as_str()).filter(|n| !n.ends_with(".vercel.app")).collect();
    let site = domains.iter().filter(live).filter_map(|d| d["name"].as_str()).find(|n| !n.ends_with(".vercel.app"));
    let site = site.or_else(|| domains.iter().filter(live).find_map(|d| d["name"].as_str())).map(|s| s.to_string());
    let mut aliases = strings(row.get("aliases"));
    for name in domains.iter().filter_map(|d| d["name"].as_str()) {
        if !aliases.iter().any(|a| a == name) {
            aliases.push(name.to_string());
        }
    }
    // A live deploy's own custom name stays the site; otherwise the project's first served domain is.
    let has_custom_site = row["site"].as_str().map(|s| !s.ends_with(".vercel.app")).unwrap_or(false);
    let replace_site = not_live(row) || !has_custom_site;
    row["domainCount"] = json!(custom.len());
    row["domains"] = json!(custom);
    row["aliases"] = json!(aliases);
    if let Some(site) = site.filter(|_| replace_site) {
        row["site"] = json!(site);
    }
}

/// Whether the newest production deploy did not go live, so its row lacks the project's names.
fn not_live(row: &Value) -> bool {
    row["state"].as_str().map(|s| s != "READY").unwrap_or(false)
}

/// One table row for a project, from Vercel's project object and the local link files.
pub(crate) fn project_row(p: &Value, links: &Links) -> Option<Value> {
    let id = str_of(p, "id")?;
    let name = str_of(p, "name")?;
    let prod = p.get("targets").and_then(|t| t.get("production")).filter(|v| v.is_object());
    let state = prod.and_then(|d| str_of(d, "readyState"));
    let aliases = strings(prod.and_then(|d| d.get("alias")));
    let custom: Vec<String> = aliases.iter().filter(|a| !a.ends_with(".vercel.app")).cloned().collect();
    let deployment_url = prod.and_then(|d| str_of(d, "url"));
    let site = custom.first().or(aliases.first()).cloned().or(deployment_url.clone());
    let meta = prod.and_then(|d| d.get("meta"));
    let link = links::best_vercel(&links.vercel, &id);
    let git = p.get("link").filter(|v| v.is_object());
    let repo = git.and_then(|g| match (str_of(g, "org"), str_of(g, "repo")) {
        (Some(o), Some(r)) => Some(format!("{o}/{r}")),
        (None, Some(r)) => Some(r),
        _ => None,
    });
    let suggested = match state.as_deref() {
        Some("ERROR") => json!({ "label": "See failed deploy", "kind": "nav", "to": format!("/vercel/{id}"), "tone": "primary" }),
        Some("READY") if site.is_some() => json!({ "label": "Open site", "kind": "launch", "cmd": "vercel.open", "args": { "id": id }, "tone": "plain" }),
        _ => json!({ "label": "Open", "kind": "nav", "to": format!("/vercel/{id}"), "tone": "plain" }),
    };
    Some(json!({
        "id": id,
        "name": name,
        "framework": str_of(p, "framework"),
        "state": state,
        "stateLabel": state_label(state.as_deref()),
        "site": site,
        "deploymentId": prod.and_then(|d| str_of(d, "id")),
        "deploymentUrl": deployment_url,
        "deployedAt": prod.and_then(|d| iso_of(d.get("createdAt"))),
        "branch": meta.and_then(|m| str_of(m, "githubCommitRef")),
        "commit": meta.and_then(|m| str_of(m, "githubCommitMessage")).map(|m| m.lines().next().unwrap_or("").chars().take(120).collect::<String>()),
        "domains": custom,
        "domainCount": custom.len(),
        "aliases": aliases,
        "project": link.map(|l| l.project.clone()),
        "projectName": link.map(|l| l.project_name.clone()),
        "linkedDir": link.map(|l| util::tilde(std::path::Path::new(&l.dir))),
        "linkSource": link.map(|l| l.source.clone()),
        "gitProvider": git.and_then(|g| str_of(g, "type")),
        "gitRepo": repo,
        "productionBranch": git.and_then(|g| str_of(g, "productionBranch")),
        "rootDirectory": str_of(p, "rootDirectory"),
        "nodeVersion": str_of(p, "nodeVersion"),
        "envCount": p.get("env").and_then(|e| e.as_array()).map(|a| a.len()).unwrap_or(0),
        "teamId": str_of(p, "accountId"),
        "createdAt": iso_of(p.get("createdAt")),
        "updatedAt": iso_of(p.get("updatedAt")),
        "suggested": suggested,
    }))
}

/// Local folders linked to a Vercel project that the signed-in account did not list.
fn unlisted_links(links: &Links, rows: &[Value]) -> Vec<Value> {
    links
        .vercel
        .iter()
        .filter(|l| !rows.iter().any(|r| r["id"].as_str() == Some(l.project_id.as_str())))
        .map(|l| {
            json!({
                "id": l.project_id, "name": l.vercel_name, "project": l.project, "projectName": l.project_name,
                "linkedDir": util::tilde(std::path::Path::new(&l.dir)), "linkSource": l.source,
            })
        })
        .collect()
}

fn projects(args: &Value) -> Result<Value> {
    let refresh = arg_opt::<bool>(args, "refresh").unwrap_or(false);
    if !refresh {
        if let Some(cached) = cache_read("vercel", CACHE_SECS) {
            return Ok(cached);
        }
    }
    let links = links::scan();
    let (who, listed) = rayon::join(|| whoami(refresh), || api("/v9/projects?limit=100"));
    let raw = match listed {
        Ok(v) => v,
        Err(Off::State(mut state)) => {
            state["projects"] = json!([]);
            state["unlisted"] = json!(unlisted_links(&links, &[]));
            state["signIn"] = json!({ "label": "Sign in to Vercel", "kind": "launch", "cmd": "accounts.signIn", "args": { "id": "vercel" }, "tone": "primary" });
            return Ok(state);
        }
        Err(Off::Broke(e)) => return Err(e),
    };
    let whoami: Option<Value> = who.ok().flatten();
    let mut rows: Vec<Value> = raw.get("projects").and_then(|p| p.as_array()).map(|list| list.iter().filter_map(|p| project_row(p, &links)).collect()).unwrap_or_default();
    // Every project's own domain list: the newest deploy's names miss a domain added since, and a failed one has none.
    rows.par_iter_mut().for_each(|row| {
        let id = row["id"].as_str().unwrap_or_default().to_string();
        if let Ok(v) = api(&format!("/v9/projects/{id}/domains")) {
            with_domains(row, &domain_rows(&v));
        }
    });
    let more = raw.get("pagination").and_then(|p| p.get("next")).map(|n| !n.is_null()).unwrap_or(false);
    let data = json!({
        "available": true,
        "user": whoami.as_ref().and_then(|w| str_of(w, "username")),
        "team": whoami.as_ref().and_then(|w| w.get("team")).and_then(|t| str_of(t, "slug")),
        "projects": rows,
        "unlisted": unlisted_links(&links, &rows),
        "more": more,
        "readAt": now_iso(),
        "readWith": "vercel api '/v9/projects?limit=100'",
    });
    cache_write("vercel", &data);
    Ok(data)
}

fn deployment_row(d: &Value) -> Option<Value> {
    let id = str_of(d, "uid").or_else(|| str_of(d, "id"))?;
    let state = str_of(d, "readyState").or_else(|| str_of(d, "state"));
    let meta = d.get("meta");
    let created = d.get("createdAt").or(d.get("created")).and_then(|v| v.as_i64());
    let building = d.get("buildingAt").and_then(|v| v.as_i64());
    let ready = d.get("ready").and_then(|v| v.as_i64());
    // Only a finished build has a length. Vercel fills `ready` in early for one still running.
    let finished = matches!(state.as_deref(), Some("READY") | Some("ERROR"));
    let build_seconds = match (building, ready) {
        (Some(b), Some(r)) if finished && r >= b => Some((r - b) / 1000),
        _ => None,
    };
    let target = str_of(d, "target").unwrap_or_else(|| "preview".into());
    Some(json!({
        "id": id,
        "url": str_of(d, "url"),
        "state": state,
        "stateLabel": state_label(state.as_deref()),
        "target": target,
        "createdAt": created.and_then(super::ms_to_iso),
        "buildSeconds": build_seconds,
        "branch": meta.and_then(|m| str_of(m, "githubCommitRef")),
        "sha": meta.and_then(|m| str_of(m, "githubCommitSha")).map(|s| s.chars().take(7).collect::<String>()),
        "commit": meta.and_then(|m| str_of(m, "githubCommitMessage")).map(|m| m.lines().next().unwrap_or("").chars().take(120).collect::<String>()),
        "by": d.get("creator").and_then(|c| str_of(c, "username")),
        "source": str_of(d, "source"),
        "inspectorUrl": str_of(d, "inspectorUrl").filter(|u| u.starts_with("https://vercel.com/")),
        "canRollBack": d.get("isRollbackCandidate").and_then(|b| b.as_bool()),
    }))
}

/// Deploys per day for the last `days` days, split into ready, failed and other. Days with none are kept as zeros.
/// A day is a day where the operator is, not in UTC. When the list was `capped`, days before its oldest
/// deployment are left out: nothing is known about them, so they must not read as zero.
pub(crate) fn by_day<Tz: chrono::TimeZone>(deployments: &[Value], today: chrono::NaiveDate, days: i64, tz: &Tz, capped: bool) -> Vec<Value> {
    let day_of = |d: &Value| {
        let at = chrono::DateTime::parse_from_rfc3339(d.get("createdAt")?.as_str()?).ok()?;
        Some(at.with_timezone(tz).date_naive().format("%Y-%m-%d").to_string())
    };
    let mut counts: BTreeMap<String, (u32, u32, u32)> = BTreeMap::new();
    for i in (0..days).rev() {
        counts.insert((today - chrono::Duration::days(i)).format("%Y-%m-%d").to_string(), (0, 0, 0));
    }
    for d in deployments {
        let Some(day) = day_of(d) else { continue };
        if let Some(slot) = counts.get_mut(&day) {
            match d.get("state").and_then(|s| s.as_str()) {
                Some("READY") => slot.0 += 1,
                Some("ERROR") => slot.1 += 1,
                _ => slot.2 += 1,
            }
        }
    }
    if let Some(oldest) = deployments.iter().filter_map(day_of).min().filter(|_| capped) {
        counts.retain(|day, _| *day >= oldest);
    }
    counts.into_iter().map(|(day, (ready, failed, other))| json!({ "day": day, "ready": ready, "failed": failed, "other": other })).collect()
}

fn domain_rows(v: &Value) -> Vec<Value> {
    v.get("domains")
        .and_then(|d| d.as_array())
        .map(|list| {
            list.iter()
                .filter_map(|d| {
                    Some(json!({
                        "name": str_of(d, "name")?,
                        "apex": str_of(d, "apexName"),
                        "verified": d.get("verified").and_then(|b| b.as_bool()),
                        "redirect": str_of(d, "redirect"),
                        "branch": str_of(d, "gitBranch"),
                        "addedAt": iso_of(d.get("createdAt")),
                    }))
                })
                .collect()
        })
        .unwrap_or_default()
}

/// Puts the parent's ids on every sub-row, so a row pulled out of the answer on its own (a view panel, a
/// dataset) still knows which project it belongs to.
fn tag(rows: &mut [Value], extra: &[(&str, Value)]) {
    for row in rows.iter_mut() {
        if let Some(obj) = row.as_object_mut() {
            for (key, value) in extra {
                obj.insert((*key).to_string(), value.clone());
            }
        }
    }
}

fn checked_id(args: &Value) -> Result<String> {
    let id: String = arg(args, "id")?;
    if !PROJECT_ID.is_match(&id) {
        return Err(anyhow!("That is not a Vercel project id"));
    }
    Ok(id)
}

fn or_state(r: std::result::Result<Value, Off>) -> Result<std::result::Result<Value, Value>> {
    match r {
        Ok(v) => Ok(Ok(v)),
        Err(Off::State(s)) => Ok(Err(s)),
        Err(Off::Broke(e)) => Err(e),
    }
}

/// What `deployment_pages` read: the rows, whether Vercel has older ones it did not read (`more`), and whether
/// a later page failed (`broken`), so the list is cut short where it should not be.
struct Pages {
    rows: Vec<Value>,
    more: bool,
    broken: bool,
}

/// Up to `pages` pages of a project's deployments, newest first. Each page is one call.
fn deployment_pages(id: &str, pages: usize) -> std::result::Result<Pages, Off> {
    let mut rows: Vec<Value> = Vec::new();
    let mut until: Option<i64> = None;
    let mut broken = false;
    for page in 0..pages {
        let path = match until {
            Some(u) => format!("/v6/deployments?projectId={id}&limit=100&until={u}"),
            None => format!("/v6/deployments?projectId={id}&limit=100"),
        };
        let v = match api(&path) {
            Ok(v) => v,
            Err(e) if page == 0 => return Err(e),
            Err(_) => {
                broken = true;
                break;
            }
        };
        rows.extend(v.get("deployments").and_then(|d| d.as_array()).map(|l| l.iter().filter_map(deployment_row).collect::<Vec<_>>()).unwrap_or_default());
        until = v.get("pagination").and_then(|p| p.get("next")).and_then(|n| n.as_i64());
        if until.is_none() {
            break;
        }
    }
    Ok(Pages { rows, more: until.is_some() && !broken, broken })
}

/// The deployment serving production: the newest production deploy when it went live, else the newest ready
/// production deployment, which still holds the production domains after a failed or cancelled deploy.
fn live_deployment(row: &Value, deployments: &[Value]) -> Option<String> {
    if row["state"].as_str() == Some("READY") {
        return row["deploymentId"].as_str().map(|s| s.to_string());
    }
    deployments.iter().find(|d| d["target"].as_str() == Some("production") && d["state"].as_str() == Some("READY")).and_then(|d| d["id"].as_str()).map(|s| s.to_string())
}

fn get(args: &Value) -> Result<Value> {
    let id = checked_id(args)?;
    let refresh = arg_opt::<bool>(args, "refresh").unwrap_or(false);
    let cache_name = format!("vercel-{id}");
    if !refresh {
        if let Some(cached) = cache_read(&cache_name, CACHE_SECS) {
            return Ok(cached);
        }
    }
    let links = links::scan();
    let ((project, deployments), domains) = rayon::join(
        || rayon::join(|| api(&format!("/v9/projects/{id}")), || deployment_pages(&id, 3)),
        || api(&format!("/v9/projects/{id}/domains")),
    );
    let project = match or_state(project)? {
        Ok(p) => p,
        Err(mut state) => {
            state["id"] = json!(id);
            return Ok(state);
        }
    };
    let mut row = project_row(&project, &links).ok_or_else(|| anyhow!("Vercel has no project {id}"))?;
    let (mut deployments, more, broken): (Vec<Value>, bool, bool) = match deployments {
        Ok(p) => (p.rows, p.more, p.broken),
        Err(Off::Broke(e)) => return Err(e),
        Err(Off::State(_)) => (vec![], false, false),
    };
    let mut domains = match or_state(domains)? {
        Ok(v) => domain_rows(&v),
        Err(_) => vec![],
    };
    if !domains.is_empty() {
        with_domains(&mut row, &domains);
    }
    row["liveDeploymentId"] = json!(live_deployment(&row, &deployments));
    let team = cache_read("vercel", 60 * 60 * 24).and_then(|c| str_of(&c, "team"));
    let dashboard = team.as_ref().map(|t| format!("https://vercel.com/{t}/{}", row["name"].as_str().unwrap_or("")));
    // Cut short, by the page limit or by a page that failed: days before the oldest row read are unknown.
    let capped = more || broken;
    let mut days = by_day(&deployments, chrono::Local::now().date_naive(), 30, &chrono::Local, capped);
    let mut env = env_names(&project);
    // Every sub-row names its project: the Vercel id, and the local folder when one is linked.
    let owner = [("projectId", json!(id)), ("project", row["project"].clone()), ("projectName", row["projectName"].clone())];
    tag(&mut deployments, &owner);
    tag(&mut days, &owner[..1]);
    tag(&mut domains, &owner[..1]);
    tag(&mut env, &owner[..1]);
    let data = json!({
        "available": true,
        "project": row,
        "deployments": deployments,
        "deploymentsCapped": capped,
        "deploymentsBroken": broken,
        "byDay": days,
        "domains": domains,
        "env": env,
        "dashboard": dashboard,
        "readAt": now_iso(),
        "readWith": format!("vercel api '/v6/deployments?projectId={id}&limit=100'"),
    });
    // A list cut short by a failed page is shown once, never kept as if it were whole.
    if !broken {
        cache_write(&cache_name, &data);
    }
    Ok(data)
}

#[derive(Clone, Copy, PartialEq)]
enum Kind {
    Redeploy,
    Promote,
}

/// The exact `vercel` arguments for a redeploy or promote, and the sentence that explains it.
fn change_plan(kind: Kind, project_name: &str, team_id: Option<&str>, deployment: &Value) -> Result<(Vec<String>, String)> {
    let host = deployment.get("url").and_then(|u| u.as_str()).filter(|u| DEPLOY_HOST.is_match(u)).ok_or_else(|| anyhow!("That deployment has no address to act on"))?;
    let target = deployment.get("target").and_then(|t| t.as_str()).unwrap_or("preview");
    let mut args: Vec<String> = match kind {
        Kind::Redeploy => vec!["redeploy".into(), host.into(), "--no-wait".into()],
        Kind::Promote => vec!["promote".into(), host.into(), "--yes".into(), "--timeout".into(), "30s".into()],
    };
    args.push("--non-interactive".into());
    if let Some(team) = team_id.filter(|t| TEAM_ID.is_match(t)) {
        args.extend(["--scope".to_string(), team.to_string()]);
    }
    let effect = match kind {
        Kind::Redeploy => format!("Builds {host} again and publishes the result to {target} for {project_name}. A production redeploy replaces what visitors see."),
        Kind::Promote => format!("Makes {host} the production deployment of {project_name}. Every production domain points to it straight away."),
    };
    Ok((args, effect))
}

fn change(args: &Value, kind: Kind) -> Result<Value> {
    let id = checked_id(args)?;
    let deployment_id: String = arg(args, "deployment")?;
    if !DEPLOYMENT_ID.is_match(&deployment_id) {
        return Err(anyhow!("That is not a Vercel deployment id"));
    }
    // Confirm the deployment belongs to this project by reading the deployment itself, so any of the up to 300
    // the detail screen lists can be acted on, not only the newest 100.
    let (project, found) = rayon::join(|| api(&format!("/v9/projects/{id}")), || api(&format!("/v13/deployments/{deployment_id}")));
    let unwrap = |r: std::result::Result<Value, Off>| -> Result<Value> {
        match r {
            Ok(v) => Ok(v),
            Err(Off::State(s)) => Err(anyhow!("{} Run: {}", s["reason"].as_str().unwrap_or("Vercel is not available."), s["fix"].as_str().unwrap_or("vercel login"))),
            Err(Off::Broke(e)) => Err(e),
        }
    };
    let project = unwrap(project)?;
    let deployment = owned_deployment(&unwrap(found)?, &id, &deployment_id)?;
    let name = str_of(&project, "name").unwrap_or_else(|| id.clone());
    let (cli, effect) = change_plan(kind, &name, str_of(&project, "accountId").as_deref(), &deployment)?;
    let refs: Vec<&str> = cli.iter().map(|s| s.as_str()).collect();
    let preview = util::Preview { effect, command: util::shell_line("vercel", &refs), cwd: None, destructive: true };
    if let Some(v) = util::guard(args, &preview) {
        return Ok(v);
    }
    let out = util::run("vercel", &refs, None, 90)?;
    super::cache_clear("vercel");
    super::cache_clear(&format!("vercel-{id}"));
    let message = match (kind, out.ok) {
        (Kind::Redeploy, true) => format!("Redeploy of {name} started"),
        (Kind::Promote, true) => format!("Promoted to production for {name}"),
        (Kind::Redeploy, false) => format!("The redeploy of {name} did not start"),
        (Kind::Promote, false) => format!("The promotion for {name} did not finish"),
    };
    Ok(util::done(&message, Some(&out)))
}

/// The deployment Vercel returned for `/v13/deployments/{id}`, as a row, when it is that id and belongs to `project_id`.
fn owned_deployment(found: &Value, project_id: &str, deployment_id: &str) -> Result<Value> {
    let row = deployment_row(found).filter(|d| d["id"].as_str() == Some(deployment_id));
    match row {
        Some(d) if str_of(found, "projectId").as_deref() == Some(project_id) => Ok(d),
        _ => Err(anyhow!("That deployment does not belong to this project")),
    }
}

/// Opens a project's live site, or one deployment's page on vercel.com, in the browser.
fn open(args: &Value) -> Result<Value> {
    let id = checked_id(args)?;
    let what: String = arg_opt(args, "what").unwrap_or_else(|| "site".into());
    let rows = match cache_read("vercel", 60 * 60 * 24) {
        Some(c) => c,
        None => projects(&json!({}))?,
    };
    let row = rows
        .get("projects")
        .and_then(|p| p.as_array())
        .and_then(|l| l.iter().find(|r| r["id"].as_str() == Some(id.as_str())))
        .cloned()
        .ok_or_else(|| anyhow!("Vercel did not list a project {id}"))?;
    let name = row["name"].as_str().unwrap_or("").to_string();
    let url = match what.as_str() {
        "site" => row["site"].as_str().filter(|h| DEPLOY_HOST.is_match(h)).map(|h| format!("https://{h}")),
        "dashboard" => rows.get("team").and_then(|t| t.as_str()).filter(|t| TEAM_ID.is_match(t)).map(|t| format!("https://vercel.com/{t}/{name}")),
        // One deployment's page: the address Vercel itself gave for it, looked up in the project's own list.
        "deployment" => {
            let wanted: String = arg(args, "deployment")?;
            if !DEPLOYMENT_ID.is_match(&wanted) {
                return Err(anyhow!("That is not a Vercel deployment id"));
            }
            let detail = match cache_read(&format!("vercel-{id}"), 60 * 60 * 24) {
                Some(c) => c,
                None => get(&json!({ "id": id }))?,
            };
            detail
                .get("deployments")
                .and_then(|d| d.as_array())
                .and_then(|l| l.iter().find(|d| d["id"].as_str() == Some(wanted.as_str())))
                .and_then(|d| d["inspectorUrl"].as_str())
                .filter(|u| u.starts_with("https://vercel.com/") && !u.chars().any(|c| c.is_whitespace() || c.is_control()))
                .map(|u| u.to_string())
        }
        _ => None,
    }
    .ok_or_else(|| anyhow!("{name} has nothing to open yet"))?;
    let preview = util::Preview {
        effect: match what.as_str() {
            "site" => format!("Opens the live site of {name} in your browser."),
            "deployment" => format!("Opens this deployment of {name}, with its build log, on vercel.com."),
            _ => format!("Opens {name} on vercel.com in your browser."),
        },
        command: util::shell_line("open", &[&url]),
        cwd: None,
        destructive: false,
    };
    if let Some(v) = util::guard(args, &preview) {
        return Ok(v);
    }
    let out = util::open_with(&url, None)?;
    Ok(util::done(&format!("Opened {url}"), Some(&out)))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_project() -> Value {
        json!({
            "id": "prj_abc123", "name": "shop", "framework": "nextjs", "nodeVersion": "24.x", "accountId": "team_1",
            "createdAt": 1700000000000i64, "updatedAt": 1700000500000i64, "rootDirectory": "site",
            "env": [
                { "key": "SUPABASE_URL", "value": "ENCRYPTED-SECRET-VALUE", "type": "encrypted", "target": ["production", "preview"], "updatedAt": 1700000000000i64, "createdBy": "u1" },
                { "key": "API_TOKEN", "value": "ANOTHER-SECRET", "type": "sensitive", "target": "production" }
            ],
            "link": { "type": "github", "org": "acme", "repo": "shop", "productionBranch": "main", "gitCredentialId": "cred_SECRET" },
            "targets": { "production": {
                "id": "dpl_prod1", "url": "shop-abc.vercel.app", "readyState": "READY", "createdAt": 1700000400000i64,
                "alias": ["shop.example.com", "shop.vercel.app"],
                "creator": { "email": "ada@example.com", "username": "ada" },
                "meta": { "githubCommitRef": "main", "githubCommitMessage": "Fix checkout\n\nlong body", "githubCommitAuthorEmail": "ada@example.com" },
                "oidcTokenClaims": { "sub": "owner:acme:SECRET-CLAIM" }
            } }
        })
    }

    fn sample_links() -> Links {
        Links {
            vercel: vec![links::VercelLink {
                project: "/p/shop".into(), project_name: "shop".into(), dir: "/p/shop/site".into(), source: "/p/shop/site/.vercel/project.json".into(),
                project_id: "prj_abc123".into(), org_id: "team_1".into(), vercel_name: "shop".into(),
            }],
            ..Default::default()
        }
    }

    #[test]
    fn rows_keep_names_and_drop_every_secret() {
        let row = project_row(&sample_project(), &sample_links()).unwrap();
        assert_eq!(row["site"], "shop.example.com");
        assert_eq!(row["stateLabel"], "Ready");
        assert_eq!(row["domains"], json!(["shop.example.com"]));
        assert_eq!(row["project"], "/p/shop");
        assert_eq!(row["gitRepo"], "acme/shop");
        assert_eq!(row["commit"], "Fix checkout");
        assert_eq!(row["envCount"], 2);
        assert_eq!(row["suggested"]["cmd"], "vercel.open");
        let env = env_names(&sample_project());
        assert_eq!(env[0]["key"], "API_TOKEN");
        assert_eq!((env[0]["production"].as_bool(), env[0]["preview"].as_bool()), (Some(true), Some(false)));
        let text = format!("{row}{}", Value::Array(env));
        for secret in ["SECRET", "ada@example.com", "oidc", "cred_"] {
            assert!(!text.contains(secret), "{secret} leaked");
        }
    }

    #[test]
    fn a_failed_production_deploy_asks_to_be_looked_at() {
        let mut p = sample_project();
        p["targets"]["production"]["readyState"] = json!("ERROR");
        let row = project_row(&p, &Links::default()).unwrap();
        assert_eq!(row["stateLabel"], "Failed");
        assert_eq!(row["suggested"]["to"], "/vercel/prj_abc123");
        assert!(row["project"].is_null());
        let mut never = sample_project();
        never["targets"] = json!({});
        let mut failed = project_row(&p, &Links::default()).unwrap();
        failed["state"] = json!("ERROR");
        assert!(not_live(&failed));
        with_domains(&mut failed, &domain_rows(&json!({ "domains": [{ "name": "www.shop.dev", "redirect": "shop.dev" }, { "name": "shop.dev" }, { "name": "shop.vercel.app" }] })));
        assert_eq!((failed["site"].as_str(), failed["domainCount"].as_u64()), (Some("shop.dev"), Some(2)));
        assert_eq!(project_row(&never, &Links::default()).unwrap()["stateLabel"], "Never deployed");
    }

    #[test]
    fn a_domain_added_after_the_last_deploy_still_counts() {
        // casework: its newest production deploy only knows the vercel.app names; the project lists its own domains.
        let mut p = sample_project();
        p["targets"]["production"]["alias"] = json!(["casework-rho.vercel.app", "casework-acme.vercel.app"]);
        let mut row = project_row(&p, &Links::default()).unwrap();
        assert_eq!(row["domainCount"], 0);
        with_domains(&mut row, &domain_rows(&json!({ "domains": [{ "name": "www.casework.legal", "redirect": "casework.legal" }, { "name": "casework.legal" }, { "name": "casework-rho.vercel.app" }] })));
        assert_eq!(row["domains"], json!(["www.casework.legal", "casework.legal"]));
        assert_eq!(row["domainCount"], 2);
        assert!(row["aliases"].as_array().unwrap().iter().any(|a| a == "casework.legal"), "the DNS screen matches domains against these");
        assert_eq!(row["site"], "casework.legal");
        // A live deploy's own custom name stays the site.
        let mut live = project_row(&sample_project(), &Links::default()).unwrap();
        with_domains(&mut live, &domain_rows(&json!({ "domains": [{ "name": "other.example.com" }, { "name": "shop.example.com" }] })));
        assert_eq!(live["site"], "shop.example.com");
        assert_eq!(live["domainCount"], 2);
    }

    #[test]
    fn after_a_failed_deploy_the_last_ready_one_is_live() {
        let mut p = sample_project();
        p["targets"]["production"]["readyState"] = json!("ERROR");
        let row = project_row(&p, &Links::default()).unwrap();
        let deployments = vec![
            json!({ "id": "dpl_prod1", "state": "ERROR", "target": "production" }),
            json!({ "id": "dpl_prev", "state": "READY", "target": "preview" }),
            json!({ "id": "dpl_old", "state": "READY", "target": "production" }),
            json!({ "id": "dpl_older", "state": "READY", "target": "production" }),
        ];
        assert_eq!(live_deployment(&row, &deployments).as_deref(), Some("dpl_old"));
        let ready = project_row(&sample_project(), &Links::default()).unwrap();
        assert_eq!(live_deployment(&ready, &deployments).as_deref(), Some("dpl_prod1"));
        assert_eq!(live_deployment(&row, &deployments[..2]), None, "no ready production deployment was read");
    }

    #[test]
    fn a_deployment_is_checked_against_its_own_project() {
        let found = json!({ "id": "dpl_6BZ8", "projectId": "prj_abc123", "url": "shop-7ux458y7a.vercel.app", "readyState": "READY", "target": null, "createdAt": 1797350818179i64 });
        let d = owned_deployment(&found, "prj_abc123", "dpl_6BZ8").unwrap();
        assert_eq!((d["url"].as_str(), d["target"].as_str()), (Some("shop-7ux458y7a.vercel.app"), Some("preview")));
        assert!(owned_deployment(&found, "prj_other", "dpl_6BZ8").is_err(), "another project's deployment is refused");
        assert!(owned_deployment(&found, "prj_abc123", "dpl_else").is_err());
        assert!(owned_deployment(&json!({ "error": { "code": "not_found" } }), "prj_abc123", "dpl_6BZ8").is_err());
    }

    #[test]
    fn deployments_are_counted_by_day() {
        let raw = json!({ "uid": "dpl_1", "url": "shop-1.vercel.app", "readyState": "READY", "target": "production", "created": 1700000000000i64, "buildingAt": 1700000001000i64, "ready": 1700000039000i64,
            "creator": { "username": "ada", "email": "ada@example.com" }, "meta": { "githubCommitSha": "0123456789abcdef", "githubCommitRef": "main" }, "inspectorUrl": "https://vercel.com/acme/shop/abc" });
        let a = deployment_row(&raw).unwrap();
        assert_eq!((a["buildSeconds"].as_i64(), a["sha"].as_str(), a["createdAt"].as_str()), (Some(38), Some("0123456"), Some("2023-11-14T22:13:20Z")));
        assert!(!a.to_string().contains("ada@example.com"));
        let failed = json!({ "id": "dpl_2", "state": "ERROR", "createdAt": "2023-11-14T09:00:00Z" });
        let today = chrono::NaiveDate::from_ymd_opt(2023, 11, 15).unwrap();
        let rows = [a, failed];
        let days = by_day(&rows, today, 3, &chrono::Utc, false);
        assert_eq!(days.len(), 3);
        assert_eq!(days[1], json!({ "day": "2023-11-14", "ready": 1, "failed": 1, "other": 0 }));
        assert_eq!(days[2]["ready"], 0);
        assert_eq!(by_day(&rows, today, 3, &chrono::Utc, true).len(), 2, "a capped list says nothing about days before its oldest row");
        let east = chrono::FixedOffset::east_opt(9 * 3600).unwrap();
        assert_eq!(by_day(&rows, today, 3, &east, false)[2]["ready"], 1, "22:13 UTC is already the next day in Tokyo");
        let running = json!({ "uid": "dpl_3", "readyState": "BUILDING", "buildingAt": 1700000001000i64, "ready": 1700000001000i64 });
        assert!(deployment_row(&running).unwrap()["buildSeconds"].is_null());
    }

    #[test]
    fn sub_rows_carry_their_project() {
        let mut rows = vec![json!({ "id": "dpl_1" }), json!({ "id": "dpl_2" })];
        tag(&mut rows, &[("projectId", json!("prj_1")), ("project", Value::Null)]);
        assert_eq!(rows[1]["projectId"], "prj_1");
        assert!(rows[0]["project"].is_null());
    }

    #[test]
    fn whoami_keeps_only_the_names_shown_and_nothing_when_signed_out() {
        // Signed out: the CLI prints an error line, not JSON. Nothing is kept, so a sign-in shows at once.
        assert!(whoami_kept("Error: No existing credentials found. Please run `vercel login`").is_none());
        assert!(whoami_kept("").is_none());
        assert!(whoami_kept(r#"{"error":"not signed in"}"#).is_none(), "JSON without a username is not a signed-in answer");
        // Signed in: the email and token claims the CLI prints are dropped; the names the page shows stay.
        let raw = r#"{"username":"ada","email":"ada@example.com","id":"usr_1","team":{"slug":"acme","name":"Acme","id":"team_1"},"plan":"pro","token":{"scope":"x"}}"#;
        let v = whoami_kept(raw).unwrap();
        assert_eq!(v, json!({ "username": "ada", "team": { "slug": "acme", "name": "Acme" }, "plan": "pro" }));
        assert!(v.get("email").is_none() && v.get("token").is_none() && v["team"].get("id").is_none());
    }

    #[test]
    fn whoami_reads_a_kept_answer_without_running_the_cli() {
        let _g = crate::util::test_lock();
        let dir = tempfile::tempdir().unwrap();
        std::env::set_var("BOLT_DATA_DIR", dir.path());
        assert!(cache_read("vercel-whoami", CACHE_SECS).is_none());
        cache_write("vercel-whoami", &json!({ "username": "ada", "team": { "slug": "acme", "name": "Acme" }, "plan": "pro" }));
        let v = whoami(false).unwrap().unwrap();
        assert_eq!((v["username"].as_str(), v["team"]["slug"].as_str()), (Some("ada"), Some("acme")));
        std::env::remove_var("BOLT_DATA_DIR");
    }

    #[test]
    fn redeploy_and_promote_build_exact_commands() {
        let d = json!({ "id": "dpl_1", "url": "shop-1.vercel.app", "target": "production" });
        let (args, effect) = change_plan(Kind::Redeploy, "shop", Some("team_1"), &d).unwrap();
        assert_eq!(args.join(" "), "redeploy shop-1.vercel.app --no-wait --non-interactive --scope team_1");
        assert!(effect.contains("production"));
        let (args, _) = change_plan(Kind::Promote, "shop", None, &d).unwrap();
        assert_eq!(args.join(" "), "promote shop-1.vercel.app --yes --timeout 30s --non-interactive");
        assert!(change_plan(Kind::Redeploy, "shop", None, &json!({ "url": "x; rm -rf /" })).is_err());
    }

    #[test]
    fn ids_from_the_page_are_checked_before_anything_runs() {
        assert!(change(&json!({ "id": "../etc", "deployment": "dpl_1" }), Kind::Redeploy).is_err());
        assert!(change(&json!({ "id": "prj_abc", "deployment": "dpl_1 --prod" }), Kind::Promote).is_err());
        assert!(get(&json!({ "id": "prj_abc/../../v2/user" })).is_err());
        assert!(open(&json!({ "id": "nope" })).is_err());
    }
}
