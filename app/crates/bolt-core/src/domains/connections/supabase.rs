//! supabase: the hosted databases behind the projects, read with the signed-in `supabase` CLI and
//! matched to local folders (`supabase/.temp/project-ref`, `supabase/config.toml`, or a project address
//! in an env file). API keys and database passwords are never read.

use super::links::{self, Links, SupabaseLink};
use super::{cache_read, cache_write, now_iso, str_of, tool_message, unavailable, CACHE_SECS};
use crate::util::{self, arg, arg_opt};
use anyhow::{anyhow, Result};
use once_cell::sync::Lazy;
use regex::Regex;
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::path::Path;

pub fn dispatch(cmd: &str, args: &Value) -> Option<Result<Value>> {
    match cmd {
        "supabase.projects" => Some(projects(args)),
        "supabase.get" => Some(get(args)),
        "supabase.open" => Some(open(args)),
        "supabase.link" => Some(link(args)),
        _ => None,
    }
}

static REF: Lazy<Regex> = Lazy::new(|| Regex::new(r"^[a-z]{20}$").unwrap());
static MIGRATION: Lazy<Regex> = Lazy::new(|| Regex::new(r"^(\d{14})_(.+)\.sql$").unwrap());
static NUMBERED: Lazy<Regex> = Lazy::new(|| Regex::new(r"^(\d{1,13})_(.+)\.sql$").unwrap());
static FUNCTION_SLUG: Lazy<Regex> = Lazy::new(|| Regex::new(r"^[a-z0-9][a-z0-9_-]{0,63}$").unwrap());

fn sign_in_action() -> Value {
    json!({ "label": "Sign in to Supabase", "kind": "launch", "cmd": "accounts.signIn", "args": { "id": "supabase" }, "tone": "primary" })
}

/// Runs a read-only `supabase` command that prints JSON. `Err(state)` when the CLI is missing or signed out.
fn cli(args: &[&str]) -> Result<std::result::Result<Value, Value>> {
    if !util::has_tool("supabase") {
        return Ok(Err(unavailable("The Supabase CLI is not installed.", "brew install supabase/tap/supabase")));
    }
    let out = util::run("supabase", args, None, 20)?;
    let both = format!("{}\n{}", out.stdout, out.stderr);
    if both.contains("Access token not provided") || both.contains("supabase login") && !out.ok {
        return Ok(Err(unavailable("The Supabase CLI is not signed in.", "supabase login")));
    }
    if !out.ok {
        return Err(anyhow!("supabase {} did not work: {}", args.first().unwrap_or(&""), tool_message(&out)));
    }
    let v: Value = serde_json::from_str(out.stdout.trim()).map_err(|_| anyhow!("supabase {} printed something MacBolt could not read", args.first().unwrap_or(&"")))?;
    Ok(Ok(v))
}

fn status_label(status: Option<&str>) -> String {
    match status {
        Some("ACTIVE_HEALTHY") => "Healthy".into(),
        Some("ACTIVE_UNHEALTHY") => "Unhealthy".into(),
        Some("INACTIVE") => "Paused".into(),
        Some("COMING_UP") => "Starting".into(),
        Some("GOING_DOWN") | Some("PAUSING") => "Pausing".into(),
        Some("RESTORING") => "Restoring".into(),
        Some("REMOVED") => "Removed".into(),
        Some("UPGRADING") => "Upgrading".into(),
        Some("INIT_FAILED") | Some("RESTORE_FAILED") | Some("PAUSE_FAILED") => "Failed".into(),
        Some(other) => {
            let lower = other.replace('_', " ").to_lowercase();
            let mut chars = lower.chars();
            chars.next().map(|c| c.to_uppercase().collect::<String>() + chars.as_str()).unwrap_or_default()
        }
        None => "Unknown".into(),
    }
}

/// One table row for a hosted project, from `supabase projects list --output json`.
pub(crate) fn project_row(p: &Value, links: &Links) -> Option<Value> {
    let project_ref = str_of(p, "ref").or_else(|| str_of(p, "id")).filter(|r| REF.is_match(r))?;
    let status = str_of(p, "status");
    let local = links::best_supabase(&links.supabase, &project_ref);
    let healthy = status.as_deref() == Some("ACTIVE_HEALTHY");
    let org = str_of(p, "organization_slug");
    let suggested = if !healthy {
        json!({ "label": "Open dashboard", "kind": "launch", "cmd": "supabase.open", "args": { "ref": project_ref }, "tone": "primary" })
    } else if local.map(|l| l.migrations > 0).unwrap_or(false) {
        json!({ "label": "See migrations", "kind": "nav", "to": format!("/supabase/{project_ref}"), "tone": "plain" })
    } else {
        json!({ "label": "Open", "kind": "nav", "to": format!("/supabase/{project_ref}"), "tone": "plain" })
    };
    Some(json!({
        "ref": project_ref,
        "name": str_of(p, "name"),
        "region": str_of(p, "region"),
        "status": status,
        "statusLabel": status_label(status.as_deref()),
        "healthy": healthy,
        "createdAt": str_of(p, "created_at"),
        "postgres": p.get("database").and_then(|d| str_of(d, "version")),
        "org": org,
        "viaVercel": org.as_deref().map(|o| o.starts_with("vercel_")).unwrap_or(false),
        "apiUrl": format!("https://{project_ref}.supabase.co"),
        "dashboard": format!("https://supabase.com/dashboard/project/{project_ref}"),
        "project": local.map(|l| l.project.clone()),
        "projectName": local.map(|l| l.project_name.clone()),
        "linkedDir": local.map(|l| util::tilde(Path::new(&l.dir))),
        "linkSource": local.map(|l| l.source.clone()),
        "localMigrations": local.map(|l| l.migrations),
        "suggested": suggested,
    }))
}

/// Local `supabase/` folders that point at no hosted project the account listed.
fn local_only(links: &Links, rows: &[Value]) -> Vec<Value> {
    let mut out: Vec<Value> = links
        .supabase
        .iter()
        .filter(|l| l.has_config)
        .filter(|l| match &l.project_ref {
            Some(r) => !rows.iter().any(|row| row["ref"].as_str() == Some(r.as_str())),
            None => true,
        })
        .map(local_row)
        .collect();
    out.sort_by(|a, b| a["dir"].as_str().cmp(&b["dir"].as_str()));
    out
}

fn local_row(l: &SupabaseLink) -> Value {
    json!({
        "dir": l.dir,
        "dirShown": util::tilde(Path::new(&l.dir)),
        "project": l.project,
        "projectName": l.project_name,
        "localId": l.local_id,
        "ref": l.project_ref,
        "migrations": l.migrations,
        "source": l.source,
        "suggested": { "label": "Link to a hosted project", "kind": "launch", "cmd": "supabase.link", "args": { "dir": l.dir }, "tone": "plain", "project": l.project },
    })
}

fn projects(args: &Value) -> Result<Value> {
    let refresh = arg_opt::<bool>(args, "refresh").unwrap_or(false);
    if !refresh {
        if let Some(cached) = cache_read("supabase", CACHE_SECS) {
            return Ok(cached);
        }
    }
    let (links, listed) = rayon::join(links::scan, || cli(&["projects", "list", "--output", "json"]));
    let raw = match listed? {
        Ok(v) => v,
        Err(mut state) => {
            state["projects"] = json!([]);
            state["local"] = json!(local_only(&links, &[]));
            state["signIn"] = sign_in_action();
            return Ok(state);
        }
    };
    let mut rows: Vec<Value> = raw.as_array().map(|l| l.iter().filter_map(|p| project_row(p, &links)).collect()).unwrap_or_default();
    rows.sort_by(|a, b| a["name"].as_str().cmp(&b["name"].as_str()));
    let data = json!({
        "available": true,
        "projects": rows,
        "local": local_only(&links, &rows),
        "readAt": now_iso(),
        "readWith": "supabase projects list --output json",
    });
    cache_write("supabase", &data);
    Ok(data)
}

fn checked_ref(args: &Value) -> Result<String> {
    let r: String = arg(args, "ref")?;
    if !REF.is_match(&r) {
        return Err(anyhow!("That is not a Supabase project ref"));
    }
    Ok(r)
}

fn branch_rows(v: &Value) -> Vec<Value> {
    v.as_array()
        .map(|l| {
            l.iter()
                .filter_map(|b| {
                    Some(json!({
                        "id": str_of(b, "id")?,
                        "name": str_of(b, "name"),
                        "gitBranch": str_of(b, "git_branch"),
                        "isDefault": b.get("is_default").and_then(|x| x.as_bool()).unwrap_or(false),
                        "persistent": b.get("persistent").and_then(|x| x.as_bool()),
                        "status": str_of(b, "status"),
                        "health": str_of(b, "preview_project_status").map(|s| status_label(Some(&s))),
                        "ref": str_of(b, "project_ref"),
                        "createdAt": str_of(b, "created_at"),
                        "updatedAt": str_of(b, "updated_at"),
                    }))
                })
                .collect()
        })
        .unwrap_or_default()
}

fn function_rows(v: &Value) -> Vec<Value> {
    v.as_array()
        .map(|l| {
            l.iter()
                .filter_map(|f| {
                    Some(json!({
                        "slug": str_of(f, "slug")?,
                        "name": str_of(f, "name"),
                        "status": str_of(f, "status"),
                        "version": f.get("version").and_then(|x| x.as_i64()),
                        "verifyJwt": f.get("verify_jwt").and_then(|x| x.as_bool()),
                        "updatedAt": super::iso_of(f.get("updated_at")),
                        "createdAt": super::iso_of(f.get("created_at")),
                    }))
                })
                .collect()
        })
        .unwrap_or_default()
}

/// A migration file name such as `20260101120000_init.sql` as `(version, name, ISO time)`.
pub(crate) fn parse_migration(file: &str) -> Option<(String, String, String)> {
    let c = MIGRATION.captures(file)?;
    let v = &c[1];
    let when = chrono::NaiveDateTime::parse_from_str(v, "%Y%m%d%H%M%S").ok()?;
    Some((v.to_string(), c[2].replace('_', " "), format!("{}Z", when.format("%Y-%m-%dT%H:%M:%S"))))
}

/// The day each file was first committed, from `git log --diff-filter=A --name-only --format=@%aI`.
fn parse_added(log: &str) -> BTreeMap<String, String> {
    let mut out = BTreeMap::new();
    let mut when = String::new();
    for line in log.lines().map(|l| l.trim()).filter(|l| !l.is_empty()) {
        if let Some(date) = line.strip_prefix('@') {
            when = date.to_string();
        } else if let Some(name) = line.rsplit('/').next() {
            // Newest first, so the last one seen is when the file first appeared.
            out.insert(name.to_string(), when.clone());
        }
    }
    out
}

fn local_migrations(dir: &Path) -> Vec<Value> {
    let folder = dir.join("supabase/migrations");
    let mut names: Vec<String> = std::fs::read_dir(&folder)
        .map(|d| d.filter_map(|e| e.ok()).map(|e| e.file_name().to_string_lossy().to_string()).filter(|n| n.ends_with(".sql")).collect())
        .unwrap_or_default();
    names.sort();
    // Files numbered 0001, 0002 carry no date in their name, so git says when each was added.
    let added = if names.iter().any(|n| parse_migration(n).is_none()) {
        util::run("git", &["log", "--diff-filter=A", "--name-only", "--format=@%aI", "--", "."], Some(&folder), 8).map(|o| parse_added(&o.stdout)).unwrap_or_default()
    } else {
        BTreeMap::new()
    };
    names
        .iter()
        .rev()
        .take(500)
        .map(|n| {
            let parsed = parse_migration(n);
            let numbered = NUMBERED.captures(n).map(|c| (c[1].to_string(), c[2].replace('_', " ")));
            let size = std::fs::metadata(folder.join(n)).map(|m| m.len()).unwrap_or(0);
            json!({
                "file": n,
                "version": parsed.as_ref().map(|p| p.0.clone()).or(numbered.as_ref().map(|p| p.0.clone())),
                "name": parsed.as_ref().map(|p| p.1.clone()).or(numbered.map(|p| p.1)).unwrap_or_else(|| n.clone()),
                "writtenAt": parsed.as_ref().map(|p| p.2.clone()).or(added.get(n).cloned()),
                "bytes": size,
                "path": util::tilde(&folder.join(n)),
            })
        })
        .collect()
}

/// Migration files written per day, oldest first. A day is a day on this Mac, as the screen's chart and its
/// `?day=` filter count it, not the UTC day of a timestamped file name.
pub(crate) fn migrations_by_day(migrations: &[Value]) -> Vec<Value> {
    migrations_by_day_in(migrations, &chrono::Local)
}

fn migrations_by_day_in<Tz: chrono::TimeZone>(migrations: &[Value], tz: &Tz) -> Vec<Value> {
    let mut days: BTreeMap<String, u32> = BTreeMap::new();
    for m in migrations {
        let Some(at) = m.get("writtenAt").and_then(|w| w.as_str()) else { continue };
        let day = match chrono::DateTime::parse_from_rfc3339(at) {
            Ok(t) => Some(t.with_timezone(tz).date_naive().format("%Y-%m-%d").to_string()),
            Err(_) => at.get(0..10).map(|d| d.to_string()),
        };
        if let Some(day) = day {
            *days.entry(day).or_default() += 1;
        }
    }
    days.into_iter().map(|(day, files)| json!({ "day": day, "files": files })).collect()
}

fn get(args: &Value) -> Result<Value> {
    let project_ref = checked_ref(args)?;
    let refresh = arg_opt::<bool>(args, "refresh").unwrap_or(false);
    let cache_name = format!("supabase-{project_ref}");
    if !refresh {
        if let Some(cached) = cache_read(&cache_name, CACHE_SECS) {
            return Ok(cached);
        }
    }
    let list = projects(&json!({ "refresh": refresh }))?;
    if list.get("available").and_then(|a| a.as_bool()) == Some(false) {
        let mut state = list.clone();
        state["ref"] = json!(project_ref);
        return Ok(state);
    }
    // A ref the account does not list (a branch of another project, a project in another org) is a state the
    // screen can show, with the dashboard as the way on, not a failure.
    let Some(row) = list
        .get("projects")
        .and_then(|p| p.as_array())
        .and_then(|l| l.iter().find(|r| r["ref"].as_str() == Some(project_ref.as_str())))
        .cloned()
    else {
        return Ok(json!({
            "available": true,
            "found": false,
            "ref": project_ref,
            "reason": format!("The signed-in Supabase account does not list a project {project_ref}."),
            "readWith": "supabase projects list --output json",
            "readAt": now_iso(),
        }));
    };
    let remote = format!("--remote={project_ref}");
    let (branches, functions) = rayon::join(
        || cli(&["branches", "list", &remote, "--output", "json"]),
        || cli(&["functions", "list", &remote, "--output", "json"]),
    );
    // A project without the branching add-on answers with an error: that is "no branches", not a failure.
    let (branch_list, branch_note) = match branches {
        Ok(Ok(v)) => (branch_rows(&v), None),
        Ok(Err(state)) => (vec![], state["reason"].as_str().map(|s| s.to_string())),
        Err(e) => (vec![], Some(e.to_string())),
    };
    let (function_list, function_note) = match functions {
        Ok(Ok(v)) => (function_rows(&v), None),
        Ok(Err(state)) => (vec![], state["reason"].as_str().map(|s| s.to_string())),
        Err(e) => (vec![], Some(e.to_string())),
    };
    let mut migrations = row["project"].as_str().and(row["linkedDir"].as_str()).map(|d| local_migrations(&util::expand(d))).unwrap_or_default();
    let mut days = migrations_by_day(&migrations);
    let mut branch_list = branch_list;
    let mut function_list = function_list;
    // Every sub-row names the project it belongs to, so a row on its own (a view panel) still leads back.
    let owner = [("projectRef", json!(project_ref)), ("project", row["project"].clone()), ("projectName", row["projectName"].clone())];
    for rows in [&mut branch_list, &mut function_list, &mut migrations, &mut days] {
        tag(rows, &owner);
    }
    let data = json!({
        "available": true,
        "found": true,
        "project": row,
        "branches": branch_list,
        "branchesNote": branch_note,
        "functions": function_list,
        "functionsNote": function_note,
        "migrations": migrations,
        "migrationsByDay": days,
        "remoteMigrations": {
            "available": false,
            "reason": "Reading the hosted migration history needs a database login, which MacBolt does not make. This list is the files on this Mac.",
            "fix": format!("supabase migration list --remote={project_ref}"),
        },
        "readAt": now_iso(),
        "readWith": format!("supabase branches list {remote} --output json"),
    });
    cache_write(&cache_name, &data);
    Ok(data)
}

/// Puts the parent's ids on every sub-row.
fn tag(rows: &mut [Value], extra: &[(&str, Value)]) {
    for row in rows.iter_mut() {
        if let Some(obj) = row.as_object_mut() {
            for (key, value) in extra {
                obj.insert((*key).to_string(), value.clone());
            }
        }
    }
}

/// `supabase.open {ref, function?}`: the project's dashboard page, or one edge function's page on it. The function
/// must be one the project's last read listed; the slug is checked before it goes into an address.
fn open(args: &Value) -> Result<Value> {
    let project_ref = checked_ref(args)?;
    let function: Option<String> = arg_opt(args, "function");
    let url = match &function {
        Some(slug) => {
            if !FUNCTION_SLUG.is_match(slug) {
                return Err(anyhow!("That is not an edge function name"));
            }
            let detail = match cache_read(&format!("supabase-{project_ref}"), 60 * 60 * 24) {
                Some(c) => c,
                None => get(&json!({ "ref": project_ref }))?,
            };
            let listed = detail.get("functions").and_then(|f| f.as_array()).map(|l| l.iter().any(|f| f["slug"].as_str() == Some(slug.as_str()))).unwrap_or(false);
            if !listed {
                return Err(anyhow!("{project_ref} has no edge function called {slug}"));
            }
            format!("https://supabase.com/dashboard/project/{project_ref}/functions/{slug}")
        }
        None => format!("https://supabase.com/dashboard/project/{project_ref}"),
    };
    let preview = util::Preview {
        effect: match &function {
            Some(slug) => format!("Opens the {slug} edge function of {project_ref} on the Supabase dashboard."),
            None => format!("Opens the Supabase dashboard for {project_ref} in your browser."),
        },
        command: util::shell_line("open", &[&url]),
        cwd: None,
        destructive: false,
    };
    if let Some(v) = util::guard(args, &preview) {
        return Ok(v);
    }
    let out = util::open_with(&url, None)?;
    Ok(util::done("Opened the Supabase dashboard", Some(&out)))
}

/// Opens a terminal in a local `supabase/` folder's parent and runs `supabase link`, which asks which project.
fn link(args: &Value) -> Result<Value> {
    let dir: String = arg(args, "dir")?;
    let path = util::expand(&dir);
    if !path.join("supabase/config.toml").is_file() || !util::is_known_project(&path) {
        return Err(anyhow!("{dir} is not a Supabase folder inside one of your projects"));
    }
    let command = "supabase link";
    let preview = util::terminal_preview(&path, Some(command));
    if let Some(v) = util::guard(args, &preview) {
        return Ok(v);
    }
    let out = util::open_in_terminal(&path, Some(command), "Link Supabase project")?;
    super::cache_clear("supabase");
    Ok(util::done("Pick the project in the terminal window", Some(&out)))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn listed() -> Value {
        json!([{
            "created_at": "2026-12-07T20:15:20.420346Z",
            "database": { "host": "db.abcdefghijklmnopqrst.supabase.co", "postgres_engine": "17", "release_channel": "ga", "version": "17.12.0.002" },
            "id": "abcdefghijklmnopqrst", "linked": false, "name": "shop-db", "organization_id": "org1", "organization_slug": "vercel_icfg_x",
            "ref": "abcdefghijklmnopqrst", "region": "us-west-1", "status": "ACTIVE_HEALTHY"
        }])
    }

    #[test]
    fn rows_from_the_cli_list() {
        let links = Links {
            supabase: vec![SupabaseLink {
                project: "/p/shop".into(), project_name: "shop".into(), dir: "/p/shop/web".into(), source: "/p/shop/web/supabase/.temp/project-ref".into(),
                project_ref: Some("abcdefghijklmnopqrst".into()), local_id: Some("shop".into()), migrations: 3, has_config: true,
            }],
            ..Default::default()
        };
        let row = project_row(&listed()[0], &links).unwrap();
        assert_eq!(row["statusLabel"], "Healthy");
        assert_eq!(row["apiUrl"], "https://abcdefghijklmnopqrst.supabase.co");
        assert_eq!(row["project"], "/p/shop");
        assert_eq!(row["viaVercel"], true);
        assert_eq!(row["suggested"]["label"], "See migrations");
        assert!(local_only(&links, &[row]).is_empty());
        let mut paused = listed()[0].clone();
        paused["status"] = json!("INACTIVE");
        let row = project_row(&paused, &Links::default()).unwrap();
        assert_eq!((row["statusLabel"].as_str(), row["suggested"]["cmd"].as_str()), (Some("Paused"), Some("supabase.open")));
        assert!(project_row(&json!({ "ref": "../../etc", "name": "x" }), &Links::default()).is_none());
    }

    #[test]
    fn unlinked_local_folders_are_listed_on_their_own() {
        let links = Links {
            supabase: vec![SupabaseLink {
                project: "/p/jobs".into(), project_name: "jobs".into(), dir: "/p/jobs/web".into(), source: "/p/jobs/web/supabase/config.toml".into(),
                project_ref: None, local_id: Some("jobs-web".into()), migrations: 2, has_config: true,
            }],
            ..Default::default()
        };
        let local = local_only(&links, &[]);
        assert_eq!(local.len(), 1);
        assert_eq!(local[0]["suggested"]["cmd"], "supabase.link");
        assert_eq!(local[0]["suggested"]["args"]["dir"], "/p/jobs/web");
    }

    #[test]
    fn branches_functions_and_migrations() {
        let b = branch_rows(&json!([{ "created_at": "2026-12-21T20:58:34.805136+00:00", "git_branch": "main", "id": "ed7f917b", "is_default": true, "name": "main", "parent_project_ref": "x", "persistent": false, "preview_project_status": "ACTIVE_HEALTHY", "project_ref": "abcdefghijklmnopqrst", "status": "FUNCTIONS_DEPLOYED", "updated_at": "2026-12-21T21:00:00+00:00", "with_data": false }]));
        assert_eq!((b[0]["isDefault"].as_bool(), b[0]["health"].as_str()), (Some(true), Some("Healthy")));
        let f = function_rows(&json!([{ "id": "1", "slug": "hello", "name": "hello", "status": "ACTIVE", "version": 4, "created_at": 1700000000000i64, "updated_at": 1700000000000i64, "verify_jwt": true }]));
        assert_eq!((f[0]["slug"].as_str(), f[0]["version"].as_i64(), f[0]["updatedAt"].as_str()), (Some("hello"), Some(4), Some("2023-11-14T22:13:20Z")));
        assert_eq!(parse_migration("20260101120000_add_users.sql").unwrap(), ("20260101120000".into(), "add users".into(), "2026-01-01T12:00:00Z".into()));
        assert!(parse_migration("notes.sql").is_none());
        let added = parse_added("@2026-12-09T10:00:00-07:00\n\nweb/supabase/migrations/0002_b.sql\n@2026-12-07T10:00:00-07:00\n\nweb/supabase/migrations/0001_a.sql\n");
        assert_eq!(added["0001_a.sql"], "2026-12-07T10:00:00-07:00");
        assert_eq!(added.len(), 2);
        let dir = tempfile::tempdir().unwrap();
        let folder = dir.path().join("supabase/migrations");
        std::fs::create_dir_all(&folder).unwrap();
        for n in ["20260101120000_init.sql", "20260101130000_more.sql", "20260103090000_fix.sql", "readme.md"] {
            std::fs::write(folder.join(n), "select 1;").unwrap();
        }
        let m = local_migrations(dir.path());
        assert_eq!(m.len(), 3);
        assert_eq!(m[0]["file"], "20260103090000_fix.sql");
        assert_eq!(migrations_by_day_in(&m, &chrono::Utc), vec![json!({ "day": "2026-01-01", "files": 2 }), json!({ "day": "2026-01-03", "files": 1 })]);
        // 03:00 UTC on the 25th is still the 24th in Los Angeles, where the screen's ?day= filter counts it.
        let la = chrono::FixedOffset::west_opt(8 * 3600).unwrap();
        let early = [json!({ "writtenAt": "2026-12-25T03:00:00Z" }), json!({ "writtenAt": "2026-12-07T10:00:00-07:00" })];
        assert_eq!(migrations_by_day_in(&early, &la), vec![json!({ "day": "2026-12-07", "files": 1 }), json!({ "day": "2026-12-24", "files": 1 })]);
        // The same, from a real file name as `local_migrations` reads it.
        let late = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(late.path().join("supabase/migrations")).unwrap();
        std::fs::write(late.path().join("supabase/migrations/20261225030000_x.sql"), "select 1;").unwrap();
        assert_eq!(migrations_by_day_in(&local_migrations(late.path()), &la), vec![json!({ "day": "2026-12-24", "files": 1 })]);
    }

    #[test]
    fn changing_commands_check_their_arguments_and_only_preview() {
        assert!(open(&json!({ "ref": "abc" })).is_err());
        assert!(get(&json!({ "ref": "ABCDEFGHIJKLMNOPQRST" })).is_err());
        let v = open(&json!({ "ref": "abcdefghijklmnopqrst" })).unwrap();
        assert_eq!(v["preview"]["command"], "open https://supabase.com/dashboard/project/abcdefghijklmnopqrst");
        assert!(v.get("done").is_none());
        assert!(link(&json!({ "dir": "/etc" })).is_err());
        assert!(open(&json!({ "ref": "abcdefghijklmnopqrst", "function": "../x" })).is_err());
    }

    #[test]
    fn a_function_page_opens_only_for_a_listed_function() {
        let _g = crate::util::test_lock();
        let dir = tempfile::tempdir().unwrap();
        std::env::set_var("BOLT_DATA_DIR", dir.path());
        super::super::cache_write("supabase-abcdefghijklmnopqrst", &json!({ "functions": [{ "slug": "hello" }] }));
        let v = open(&json!({ "ref": "abcdefghijklmnopqrst", "function": "hello" })).unwrap();
        assert_eq!(v["preview"]["command"], "open https://supabase.com/dashboard/project/abcdefghijklmnopqrst/functions/hello");
        assert!(v.get("done").is_none());
        assert!(open(&json!({ "ref": "abcdefghijklmnopqrst", "function": "other" })).is_err());
        std::env::remove_var("BOLT_DATA_DIR");
    }

    #[test]
    fn sub_rows_carry_their_project() {
        let mut rows = vec![json!({ "file": "a.sql" })];
        tag(&mut rows, &[("projectRef", json!("abcdefghijklmnopqrst")), ("project", Value::Null)]);
        assert_eq!(rows[0]["projectRef"], "abcdefghijklmnopqrst");
        assert!(rows[0]["project"].is_null());
    }
}
