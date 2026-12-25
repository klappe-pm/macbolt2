//! Which local projects are linked to which service, read from files only (no git or provider calls):
//! `.vercel/project.json`, `supabase/config.toml`, `supabase/.temp/project-ref`, `.git/config`, and a
//! Supabase project address in an env file (only the project ref is kept, never a key).

use super::name_of;
use crate::util;
use once_cell::sync::Lazy;
use rayon::prelude::*;
use regex::Regex;
use serde::Serialize;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VercelLink {
    /// The project's folder (the git root).
    pub project: String,
    pub project_name: String,
    /// The folder inside it that holds `.vercel`.
    pub dir: String,
    pub source: String,
    pub project_id: String,
    pub org_id: String,
    pub vercel_name: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SupabaseLink {
    pub project: String,
    pub project_name: String,
    /// The folder that holds `supabase/` (or the env file).
    pub dir: String,
    /// The file the link was read from.
    pub source: String,
    /// The hosted project's ref, when the folder is linked or an env file names it.
    pub project_ref: Option<String>,
    /// `project_id` in `supabase/config.toml`: the name of the local stack.
    pub local_id: Option<String>,
    pub migrations: usize,
    pub has_config: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RepoFacts {
    pub project: String,
    pub project_name: String,
    /// The `origin` address with any password removed.
    pub remote: Option<String>,
    pub remote_host: Option<String>,
    pub ssh_remote: bool,
    /// An email set in this project's own git config, which overrides the global one.
    pub own_email: Option<String>,
    pub claude: bool,
    pub codex: bool,
    pub fly: bool,
    pub railway: bool,
    pub wrangler: bool,
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Links {
    pub vercel: Vec<VercelLink>,
    pub supabase: Vec<SupabaseLink>,
    pub repos: Vec<RepoFacts>,
}

const SKIP: &[&str] = &["node_modules", "target", "dist", "build", "vendor", "Pods", "DerivedData", "venv", "__pycache__"];
const MAX_DIRS: usize = 400;

static SUPABASE_URL: Lazy<Regex> = Lazy::new(|| Regex::new(r"https://([a-z]{20})\.supabase\.co").unwrap());
static REF: Lazy<Regex> = Lazy::new(|| Regex::new(r"^[a-z]{20}$").unwrap());

/// Reads every project's link files. Fast: a capped walk three folders deep, in parallel.
pub fn scan() -> Links {
    scan_repos(&util::find_repos())
}

pub fn scan_repos(repos: &[PathBuf]) -> Links {
    let parts: Vec<Links> = repos.par_iter().map(|r| scan_repo(r)).collect();
    let mut all = Links::default();
    for p in parts {
        all.vercel.extend(p.vercel);
        all.supabase.extend(p.supabase);
        all.repos.extend(p.repos);
    }
    all
}

fn scan_repo(repo: &Path) -> Links {
    let mut out = Links::default();
    let project = repo.to_string_lossy().to_string();
    let project_name = name_of(repo);
    out.repos.push(repo_facts(repo));
    let mut seen = 0usize;
    let mut it = walkdir::WalkDir::new(repo).max_depth(3).follow_links(false).into_iter();
    while let Some(entry) = it.next() {
        let Ok(entry) = entry else { continue };
        if !entry.file_type().is_dir() {
            continue;
        }
        let name = entry.file_name().to_string_lossy().to_string();
        if entry.depth() > 0 && (name.starts_with('.') || SKIP.contains(&name.as_str())) {
            it.skip_current_dir();
            continue;
        }
        seen += 1;
        if seen > MAX_DIRS {
            break;
        }
        let dir = entry.path();
        if let Some(link) = vercel_link(dir) {
            out.vercel.push(VercelLink { project: project.clone(), project_name: project_name.clone(), ..link });
        }
        if let Some(link) = supabase_link(dir) {
            out.supabase.push(SupabaseLink { project: project.clone(), project_name: project_name.clone(), ..link });
        } else if entry.depth() <= 2 {
            for r in env_refs(dir) {
                out.supabase.push(SupabaseLink { project: project.clone(), project_name: project_name.clone(), ..r });
            }
        }
    }
    out
}

fn vercel_link(dir: &Path) -> Option<VercelLink> {
    let file = dir.join(".vercel/project.json");
    let v: serde_json::Value = util::read_json(&file).ok()?;
    let project_id = v.get("projectId")?.as_str()?.to_string();
    Some(VercelLink {
        project: String::new(),
        project_name: String::new(),
        dir: dir.to_string_lossy().to_string(),
        source: util::tilde(&file),
        project_id,
        org_id: v.get("orgId").and_then(|x| x.as_str()).unwrap_or("").to_string(),
        vercel_name: v.get("projectName").and_then(|x| x.as_str()).unwrap_or("").to_string(),
    })
}

fn supabase_link(dir: &Path) -> Option<SupabaseLink> {
    let base = dir.join("supabase");
    let config = base.join("config.toml");
    let ref_file = base.join(".temp/project-ref");
    let has_config = config.is_file();
    let project_ref = std::fs::read_to_string(&ref_file).ok().map(|s| s.trim().to_string()).filter(|s| REF.is_match(s));
    if !has_config && project_ref.is_none() {
        return None;
    }
    let local_id = std::fs::read_to_string(&config).ok().and_then(|t| local_id_of(&t));
    let migrations = migration_count(dir);
    Some(SupabaseLink {
        project: String::new(),
        project_name: String::new(),
        dir: dir.to_string_lossy().to_string(),
        source: util::tilde(if project_ref.is_some() { &ref_file } else { &config }),
        project_ref,
        local_id,
        migrations,
        has_config,
    })
}

/// The SQL files in a folder's `supabase/migrations`.
fn migration_count(dir: &Path) -> usize {
    std::fs::read_dir(dir.join("supabase/migrations"))
        .map(|d| d.filter_map(|e| e.ok()).filter(|e| e.file_name().to_string_lossy().ends_with(".sql")).count())
        .unwrap_or(0)
}

/// `project_id = "name"` from a Supabase config file.
pub fn local_id_of(config_toml: &str) -> Option<String> {
    let v: toml::Value = toml::from_str(config_toml).ok()?;
    v.get("project_id").and_then(|x| x.as_str()).filter(|s| !s.is_empty()).map(|s| s.to_string())
}

/// Hosted Supabase project refs named in this folder's env files. Only the ref leaves this function.
fn env_refs(dir: &Path) -> Vec<SupabaseLink> {
    let mut out: Vec<SupabaseLink> = Vec::new();
    for name in [".env.local", ".env", ".env.development.local", ".env.production.local"] {
        let file = dir.join(name);
        let Ok(meta) = std::fs::metadata(&file) else { continue };
        if !meta.is_file() || meta.len() > 256 * 1024 {
            continue;
        }
        let Ok(text) = std::fs::read_to_string(&file) else { continue };
        for r in refs_in(&text) {
            if out.iter().any(|l| l.project_ref.as_deref() == Some(r.as_str())) {
                continue;
            }
            out.push(SupabaseLink {
                project: String::new(),
                project_name: String::new(),
                dir: dir.to_string_lossy().to_string(),
                source: util::tilde(&file),
                project_ref: Some(r),
                local_id: None,
                // A folder can hold migrations without a config file, when only an env file names the project.
                migrations: migration_count(dir),
                has_config: false,
            });
        }
    }
    out
}

/// The Supabase project refs in a block of text (`https://<ref>.supabase.co`).
pub fn refs_in(text: &str) -> Vec<String> {
    let mut found: Vec<String> = Vec::new();
    for c in SUPABASE_URL.captures_iter(text) {
        let r = c[1].to_string();
        if !found.contains(&r) {
            found.push(r);
        }
    }
    found
}

fn repo_facts(repo: &Path) -> RepoFacts {
    let config = std::fs::read_to_string(repo.join(".git/config")).unwrap_or_default();
    let (remote, own_email) = parse_git_config(&config);
    let remote = remote.map(|r| strip_credentials(&r));
    let ssh_remote = remote.as_deref().map(|r| r.starts_with("git@") || r.starts_with("ssh://")).unwrap_or(false);
    let remote_host = remote.as_deref().and_then(remote_host);
    RepoFacts {
        project: repo.to_string_lossy().to_string(),
        project_name: name_of(repo),
        remote,
        remote_host,
        ssh_remote,
        own_email,
        claude: repo.join(".claude").is_dir() || repo.join("CLAUDE.md").is_file(),
        codex: repo.join(".codex").is_dir() || repo.join("AGENTS.md").is_file(),
        fly: repo.join("fly.toml").is_file(),
        railway: repo.join("railway.json").is_file() || repo.join("railway.toml").is_file(),
        wrangler: repo.join("wrangler.toml").is_file() || repo.join("wrangler.jsonc").is_file() || repo.join("wrangler.json").is_file(),
    }
}

/// The `origin` address and any `[user] email` from the text of a `.git/config`.
pub fn parse_git_config(text: &str) -> (Option<String>, Option<String>) {
    let mut section = String::new();
    let mut remote = None;
    let mut email = None;
    for line in text.lines() {
        let line = line.trim();
        if line.starts_with('[') {
            section = line.trim_matches(|c| c == '[' || c == ']').to_string();
            continue;
        }
        let Some((key, value)) = line.split_once('=') else { continue };
        let (key, value) = (key.trim(), value.trim());
        if section == "remote \"origin\"" && key == "url" && remote.is_none() {
            remote = Some(value.to_string());
        } else if section == "user" && key == "email" {
            email = Some(value.to_string());
        }
    }
    (remote, email)
}

/// Removes `user:password@` from an address so a token saved in a remote is never shown. An ssh address
/// keeps its user name, which is part of how it is written.
pub fn strip_credentials(url: &str) -> String {
    if let Some((scheme, rest)) = url.split_once("://") {
        if scheme == "ssh" {
            let (authority, path) = rest.split_at(rest.find('/').unwrap_or(rest.len()));
            if let Some((user, host)) = authority.rsplit_once('@') {
                return format!("ssh://{}@{host}{path}", user.split(':').next().unwrap_or(""));
            }
        } else {
            if let Some((before_path, _)) = rest.split_once('/').or(Some((rest, ""))) {
                if let Some(at) = before_path.rfind('@') {
                    return format!("{scheme}://{}", &rest[at + 1..]);
                }
            }
        }
    }
    url.to_string()
}

pub fn remote_host(url: &str) -> Option<String> {
    let rest = url.split_once("://").map(|(_, r)| r).unwrap_or(url);
    let rest = rest.rsplit_once('@').map(|(_, r)| r).unwrap_or(rest);
    let host = rest.split(|c| c == '/' || c == ':').next()?;
    if host.is_empty() { None } else { Some(host.to_lowercase()) }
}

/// One link per Vercel project: the one outside a worktree and with the shortest path wins.
pub fn best_vercel<'a>(links: &'a [VercelLink], project_id: &str) -> Option<&'a VercelLink> {
    links.iter().filter(|l| l.project_id == project_id).min_by_key(|l| (l.dir.contains(".worktrees"), l.dir.len(), l.dir.clone()))
}

pub fn best_supabase<'a>(links: &'a [SupabaseLink], project_ref: &str) -> Option<&'a SupabaseLink> {
    links
        .iter()
        .filter(|l| l.project_ref.as_deref() == Some(project_ref))
        .min_by_key(|l| (l.dir.contains(".worktrees"), !l.has_config, l.dir.len(), l.dir.clone()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_remote_and_own_email() {
        let text = "[core]\n\tbare = false\n[remote \"origin\"]\n\turl = https://x-access-token:abc123@github.com/acme/app.git\n\tfetch = +refs/heads/*\n[user]\n\temail = me@example.com\n";
        let (remote, email) = parse_git_config(text);
        assert_eq!(email.as_deref(), Some("me@example.com"));
        let clean = strip_credentials(&remote.unwrap());
        assert_eq!(clean, "https://github.com/acme/app.git");
        assert!(!clean.contains("abc123"));
        assert_eq!(strip_credentials("ssh://git:hunter2@host.test/a/b.git"), "ssh://git@host.test/a/b.git");
        assert_eq!(strip_credentials("ssh://git@github.com/a/b.git"), "ssh://git@github.com/a/b.git");
        assert_eq!(remote_host(&clean).as_deref(), Some("github.com"));
        assert_eq!(remote_host("git@github.com:acme/app.git").as_deref(), Some("github.com"));
    }

    #[test]
    fn finds_only_the_ref_in_env_text() {
        let text = "NEXT_PUBLIC_SUPABASE_URL=https://abcdefghijklmnopqrst.supabase.co\nSUPABASE_SERVICE_ROLE_KEY=eyJhbGciOi.secret\n";
        assert_eq!(refs_in(text), vec!["abcdefghijklmnopqrst".to_string()]);
    }

    #[test]
    fn an_env_file_link_counts_the_migrations_beside_it() {
        let root = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(root.path().join("supabase/migrations")).unwrap();
        std::fs::write(root.path().join("supabase/migrations/0001_init.sql"), "select 1;").unwrap();
        std::fs::write(root.path().join(".env.local"), "URL=https://abcdefghijklmnopqrst.supabase.co\n").unwrap();
        let found = env_refs(root.path());
        assert_eq!((found.len(), found[0].migrations), (1, 1));
    }

    #[test]
    fn scans_link_files_in_subfolders() {
        let root = tempfile::tempdir().unwrap();
        let repo = root.path().join("shop");
        std::fs::create_dir_all(repo.join(".git")).unwrap();
        std::fs::create_dir_all(repo.join("site/.vercel")).unwrap();
        std::fs::write(repo.join("site/.vercel/project.json"), r#"{"projectId":"prj_abc","orgId":"team_1","projectName":"shop-site"}"#).unwrap();
        std::fs::create_dir_all(repo.join("web/supabase/migrations")).unwrap();
        std::fs::create_dir_all(repo.join("web/supabase/.temp")).unwrap();
        std::fs::write(repo.join("web/supabase/config.toml"), "project_id = \"shop\"\n[api]\nport = 54321\n").unwrap();
        std::fs::write(repo.join("web/supabase/.temp/project-ref"), "abcdefghijklmnopqrst\n").unwrap();
        std::fs::write(repo.join("web/supabase/migrations/20260101120000_init.sql"), "select 1;").unwrap();
        std::fs::create_dir_all(repo.join("node_modules/x/.vercel")).unwrap();
        std::fs::write(repo.join("node_modules/x/.vercel/project.json"), r#"{"projectId":"prj_no"}"#).unwrap();
        let links = scan_repos(&[repo.clone()]);
        assert_eq!(links.vercel.len(), 1);
        assert_eq!(links.vercel[0].project, repo.to_string_lossy());
        assert!(links.vercel[0].dir.ends_with("/site"));
        assert_eq!(links.supabase.len(), 1);
        assert_eq!(links.supabase[0].project_ref.as_deref(), Some("abcdefghijklmnopqrst"));
        assert_eq!(links.supabase[0].local_id.as_deref(), Some("shop"));
        assert_eq!(links.supabase[0].migrations, 1);
        assert_eq!(best_vercel(&links.vercel, "prj_abc").unwrap().vercel_name, "shop-site");
    }

    #[test]
    fn prefers_the_main_checkout_over_a_worktree() {
        let mk = |dir: &str| VercelLink {
            project: dir.into(), project_name: "a".into(), dir: dir.into(), source: String::new(),
            project_id: "prj_1".into(), org_id: String::new(), vercel_name: "a".into(),
        };
        let links = vec![mk("/p/app.worktrees/x/site"), mk("/p/app/site")];
        assert_eq!(best_vercel(&links, "prj_1").unwrap().dir, "/p/app/site");
    }
}
