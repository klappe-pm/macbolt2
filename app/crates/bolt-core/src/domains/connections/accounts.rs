//! accounts: every sign-in MacBolt can see on this Mac, how it was checked, and which projects use it.
//! Read with each tool's own status command. Tokens are never read or returned.

use super::links::{self, Links};
use super::providers::{self, PROVIDERS};
use super::{cache_clear, cache_read, cache_write, now_iso, str_of, tool_message, CACHE_SECS};
use crate::util::{self, arg, arg_opt};
use anyhow::{anyhow, Result};
use rayon::prelude::*;
use serde::Serialize;
use serde_json::{json, Value};

pub fn dispatch(cmd: &str, args: &Value) -> Option<Result<Value>> {
    match cmd {
        "accounts.list" => Some(list(args)),
        "accounts.get" => Some(get(args)),
        "accounts.signIn" => Some(sign_in(args)),
        "accounts.openGuide" => Some(open_guide(args)),
        _ => None,
    }
}

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Account {
    pub id: String,
    pub name: String,
    /// "Code host", "Hosting", "Database", "Agent", "Cloud CLI", "DNS provider", "Key".
    pub kind: String,
    /// signed-in, signed-out, not-installed, unknown, key-stored, no-key, set, not-set, present, none.
    pub state: String,
    pub state_label: String,
    pub who: Option<String>,
    /// One more fact: scopes, team, plan, key type.
    pub detail: Option<String>,
    /// The exact command (or file) the state was read with.
    pub checked_with: String,
    pub used_by: Option<usize>,
    pub used_by_label: Option<String>,
    pub suggested: Option<Value>,
    pub fields: Vec<Value>,
}

fn label_of(state: &str) -> &'static str {
    match state {
        "signed-in" => "Signed in",
        "signed-out" => "Signed out",
        "not-installed" => "Not installed",
        "key-stored" => "Key stored",
        "no-key" => "No key",
        "set" => "Set",
        "not-set" => "Not set",
        "present" => "On this Mac",
        "none" => "None found",
        _ => "Could not check",
    }
}

/// A tool MacBolt can check: how to ask whether it is signed in, and how to sign in.
struct Tool {
    id: &'static str,
    name: &'static str,
    kind: &'static str,
    bin: &'static str,
    check: &'static [&'static str],
    login: &'static str,
    guide: &'static str,
}

const TOOLS: &[Tool] = &[
    Tool { id: "github", name: "GitHub", kind: "Code host", bin: "gh", check: &["auth", "status", "--json", "hosts"], login: "gh auth login", guide: "https://cli.github.com" },
    Tool { id: "vercel", name: "Vercel", kind: "Hosting", bin: "vercel", check: &["whoami", "--json", "--non-interactive"], login: "vercel login", guide: "https://vercel.com/docs/cli" },
    Tool { id: "supabase", name: "Supabase", kind: "Database", bin: "supabase", check: &["whoami", "--output-format", "json"], login: "supabase login", guide: "https://supabase.com/docs/guides/local-development/cli/getting-started" },
    Tool { id: "claude", name: "Claude Code", kind: "Agent", bin: "claude", check: &["auth", "status"], login: "claude auth login", guide: "https://code.claude.com/docs" },
    Tool { id: "codex", name: "Codex", kind: "Agent", bin: "codex", check: &["login", "status"], login: "codex login", guide: "https://developers.openai.com/codex/cli" },
    Tool { id: "aws", name: "AWS", kind: "Cloud CLI", bin: "aws", check: &["sts", "get-caller-identity", "--output", "json", "--no-cli-pager"], login: "aws configure", guide: "https://docs.aws.amazon.com/cli/latest/userguide/getting-started-install.html" },
    Tool { id: "gcloud", name: "Google Cloud", kind: "Cloud CLI", bin: "gcloud", check: &["auth", "list", "--filter=status:ACTIVE", "--format=value(account)"], login: "gcloud auth login", guide: "https://cloud.google.com/sdk/docs/install" },
    Tool { id: "az", name: "Azure", kind: "Cloud CLI", bin: "az", check: &["account", "show", "--output", "json"], login: "az login", guide: "https://learn.microsoft.com/cli/azure/install-azure-cli" },
    Tool { id: "fly", name: "Fly.io", kind: "Cloud CLI", bin: "fly", check: &["auth", "whoami"], login: "fly auth login", guide: "https://fly.io/docs/flyctl/install/" },
    Tool { id: "railway", name: "Railway", kind: "Cloud CLI", bin: "railway", check: &["whoami"], login: "railway login", guide: "https://docs.railway.com/guides/cli" },
    Tool { id: "wrangler", name: "Cloudflare Wrangler", kind: "Cloud CLI", bin: "wrangler", check: &["whoami"], login: "wrangler login", guide: "https://developers.cloudflare.com/workers/wrangler/install-and-update/" },
];

fn tool(id: &str) -> Option<&'static Tool> {
    TOOLS.iter().find(|t| t.id == id)
}

fn launch(label: &str, cmd: &str, id: &str, primary: bool) -> Value {
    json!({ "label": label, "kind": "launch", "cmd": cmd, "args": { "id": id }, "tone": if primary { "primary" } else { "plain" } })
}

fn nav(label: &str, to: &str) -> Value {
    json!({ "label": label, "kind": "nav", "to": to, "tone": "plain" })
}

fn field(name: &str, value: impl Into<Value>, source: &str) -> Value {
    json!({ "field": name, "value": value.into(), "source": source })
}

/// A field with the button that acts on it: an address with the action that opens it, a command with the one that runs it.
fn field_with(name: &str, value: impl Into<Value>, source: &str, action: Value) -> Value {
    json!({ "field": name, "value": value.into(), "source": source, "action": action })
}

/// The source of a value MacBolt itself knows (an install guide, a sign-in command): its own table of tools.
const BUILT_IN: &str = "MacBolt's list of tools";

fn list(args: &Value) -> Result<Value> {
    if !arg_opt::<bool>(args, "refresh").unwrap_or(false) {
        if let Some(cached) = cache_read("accounts", CACHE_SECS) {
            return Ok(cached);
        }
    } else {
        // Checking again means asking the CLIs again, including the vercel sign-in that dns.providers reuses.
        cache_clear("vercel-whoami");
    }
    let (accounts, _) = read(None);
    let settled = !accounts.iter().any(|a| a.state == "signed-out" || a.state == "unknown");
    let data = json!({ "accounts": accounts, "checkedAt": now_iso() });
    // An account that needs you is checked every time, so a sign-in shows at once.
    if settled {
        cache_write("accounts", &data);
    } else {
        cache_clear("accounts");
    }
    Ok(data)
}

/// Every account (or only the one with this id), checked in parallel, plus the link scan they were counted against.
fn read(only: Option<&str>) -> (Vec<Account>, Links) {
    let wanted = |id: &str| only.map(|o| o == id).unwrap_or(true);
    let (links, mut groups): (Links, Vec<Vec<Account>>) = rayon::join(links::scan, || {
        let mut jobs: Vec<Box<dyn Fn() -> Vec<Account> + Send + Sync>> = Vec::new();
        for t in TOOLS.iter().filter(|t| wanted(t.id)) {
            jobs.push(Box::new(move || vec![check_tool(t)]));
        }
        if wanted("git") {
            jobs.push(Box::new(|| vec![git_identity()]));
        }
        if only.map(|o| o.starts_with("ssh")).unwrap_or(true) {
            jobs.push(Box::new(ssh_keys));
        }
        for p in PROVIDERS.iter().filter(|p| !p.fields.is_empty() && wanted(&format!("dns:{}", p.id))) {
            jobs.push(Box::new(move || vec![dns_provider(p)]));
        }
        jobs.par_iter().map(|job| job()).collect()
    });
    let mut accounts: Vec<Account> = groups.drain(..).flatten().collect();
    for a in accounts.iter_mut() {
        let users = users_of(&a.id, &links);
        if a.state == "not-installed" {
            continue;
        }
        if let Some(list) = users {
            // Projects, not link rows: one project with two link files is still one project.
            let n = distinct_projects(&list);
            a.used_by = Some(n);
            a.used_by_label = Some(match n {
                1 => "1 project".to_string(),
                n => format!("{n} projects"),
            });
        } else if a.kind == "DNS provider" {
            let n = provider_domains(&a.id).len();
            if n > 0 || a.state == "key-stored" {
                a.used_by = Some(n);
                a.used_by_label = Some(if n == 1 { "1 domain".into() } else { format!("{n} domains") });
            }
        }
    }
    (accounts, links)
}

fn base(t: &Tool, state: &str) -> Account {
    Account {
        id: t.id.to_string(),
        name: t.name.to_string(),
        kind: t.kind.to_string(),
        state: state.to_string(),
        state_label: label_of(state).to_string(),
        checked_with: util::shell_line(t.bin, t.check),
        ..Default::default()
    }
}

fn check_tool(t: &Tool) -> Account {
    let Some(path) = util::which(t.bin) else {
        let mut a = base(t, "not-installed");
        a.suggested = Some(launch("Open install guide", "accounts.openGuide", t.id, false));
        a.fields = vec![field("Tool", format!("{} is not installed", t.bin), "PATH"), field_with("Install guide", t.guide, BUILT_IN, launch("Open guide", "accounts.openGuide", t.id, false))];
        return a;
    };
    let out = match util::run(t.bin, t.check, None, 15) {
        Ok(o) => o,
        Err(e) => {
            let mut a = base(t, "unknown");
            a.detail = Some(e.to_string());
            a.suggested = Some(json!({ "label": "Check again", "kind": "change", "cmd": "accounts.list", "args": { "refresh": true }, "tone": "primary" }));
            a.fields = vec![field("Tool", util::tilde(&path), "PATH"), field("Problem", e.to_string(), &a.checked_with.clone())];
            return a;
        }
    };
    let mut a = interpret(t, &out);
    a.fields.insert(0, field("Tool", util::tilde(&path), "PATH"));
    a.fields.push(field_with("Sign-in command", t.login, BUILT_IN, launch("Run in a terminal", "accounts.signIn", t.id, false)));
    if a.state == "signed-in" {
        let to = match t.id {
            "vercel" => "/vercel".to_string(),
            "supabase" => "/supabase".to_string(),
            _ => format!("/accounts/{}", t.id),
        };
        a.suggested = Some(nav(if to.starts_with("/accounts") { "Open" } else { "See projects" }, &to));
    } else {
        a.suggested = Some(launch("Sign in", "accounts.signIn", t.id, true));
    }
    a
}

/// Turns a status command's output into a state. Pure, so tests can feed it samples.
fn interpret(t: &Tool, out: &util::Output) -> Account {
    let src = util::shell_line(t.bin, t.check);
    let both = format!("{}\n{}", out.stdout, out.stderr);
    let parsed: Option<Value> = serde_json::from_str(out.stdout.trim()).ok();
    let mut a = base(t, if out.ok { "signed-in" } else { "signed-out" });
    match t.id {
        "github" => return github(t, parsed.as_ref(), out),
        "vercel" => {
            if let Some(v) = parsed.as_ref().filter(|v| v.get("username").is_some()) {
                a.who = str_of(v, "username");
                let team = v.get("team").and_then(|t| str_of(t, "slug"));
                a.detail = team.as_ref().map(|s| format!("team {s}"));
                a.fields.push(field("User", a.who.clone().unwrap_or_default(), &src));
                if let Some(team) = team {
                    a.fields.push(field("Team", team, &src));
                }
                if let Some(plan) = str_of(v, "plan") {
                    a.fields.push(field("Plan", plan, &src));
                }
                if let Some(ver) = str_of(v, "cliVersion") {
                    a.fields.push(field("CLI version", ver, &src));
                }
            } else {
                a = base(t, "signed-out");
            }
        }
        "supabase" => {
            if let Some(v) = parsed.as_ref().filter(|v| v.get("username").is_some() || v.get("email").is_some()) {
                a.who = str_of(v, "username").or_else(|| str_of(v, "email"));
                a.fields.push(field("User", a.who.clone().unwrap_or_default(), &src));
            } else if !out.ok || both.contains("Access token not provided") {
                a = base(t, "signed-out");
            }
        }
        "claude" => {
            if let Some(v) = parsed.as_ref() {
                let signed_in = v.get("loggedIn").and_then(|x| x.as_bool()).unwrap_or(false);
                a = base(t, if signed_in { "signed-in" } else { "signed-out" });
                if signed_in {
                    a.who = str_of(v, "email").or_else(|| str_of(v, "orgName"));
                    a.detail = str_of(v, "subscriptionType").map(|s| format!("{s} plan"));
                    for (name, key) in [("Signed in with", "authMethod"), ("Organisation", "orgName"), ("Plan", "subscriptionType"), ("Sign-in ends", "loginExpiresAt")] {
                        if let Some(val) = str_of(v, key) {
                            a.fields.push(field(name, val, &src));
                        }
                    }
                }
            } else if !out.ok {
                a = base(t, "signed-out");
            }
        }
        "codex" => {
            let line = both.lines().map(|l| l.trim()).find(|l| !l.is_empty()).unwrap_or("").to_string();
            if out.ok && line.to_lowercase().starts_with("logged in") {
                a.detail = Some(line.clone());
                a.fields.push(field("Status", line, &src));
            } else {
                a = base(t, "signed-out");
            }
        }
        "aws" => {
            if let Some(v) = parsed.as_ref().filter(|_| out.ok) {
                a.who = str_of(v, "Arn");
                a.detail = str_of(v, "Account").map(|s| format!("account {s}"));
            }
        }
        "az" => {
            if let Some(v) = parsed.as_ref().filter(|_| out.ok) {
                a.who = v.get("user").and_then(|u| str_of(u, "name"));
                a.detail = str_of(v, "name");
            }
        }
        "gcloud" => {
            let who = out.stdout.lines().map(|l| l.trim()).find(|l| !l.is_empty()).map(|l| l.to_string());
            if out.ok && who.is_some() {
                a.who = who;
            } else {
                a = base(t, "signed-out");
            }
        }
        _ => {
            // fly, railway, wrangler: the command succeeds and names the account when signed in.
            if out.ok && !both.to_lowercase().contains("not authenticated") && !both.to_lowercase().contains("not logged in") {
                a.who = out.stdout.lines().map(|l| l.trim()).filter(|l| !l.is_empty()).last().map(|l| l.chars().take(80).collect());
            } else {
                a = base(t, "signed-out");
            }
        }
    }
    if a.state == "signed-out" {
        let msg = tool_message(out);
        if !msg.is_empty() && !msg.starts_with('{') {
            a.detail = Some(msg);
        }
    }
    a
}

fn github(t: &Tool, parsed: Option<&Value>, out: &util::Output) -> Account {
    let src = util::shell_line(t.bin, t.check);
    let entries: Vec<&Value> = parsed
        .and_then(|v| v.get("hosts"))
        .and_then(|h| h.as_object())
        .map(|hosts| hosts.values().filter_map(|list| list.as_array()).flatten().collect())
        .unwrap_or_default();
    let active = entries.iter().find(|e| e.get("active").and_then(|x| x.as_bool()).unwrap_or(false)).or(entries.first());
    let Some(entry) = active else {
        let mut a = base(t, "signed-out");
        let msg = tool_message(out);
        a.detail = if msg.is_empty() { None } else { Some(msg) };
        return a;
    };
    let ok = entry.get("state").and_then(|s| s.as_str()) == Some("success");
    let mut a = base(t, if ok { "signed-in" } else { "signed-out" });
    a.who = str_of(entry, "login");
    let scopes = str_of(entry, "scopes");
    a.detail = if ok { scopes.as_ref().map(|s| format!("scopes: {s}")) } else { Some("The saved token no longer works".to_string()) };
    for (name, key) in [("Account", "login"), ("Host", "host"), ("Scopes", "scopes"), ("Git protocol", "gitProtocol"), ("Token kept in", "tokenSource")] {
        if let Some(val) = str_of(entry, key) {
            a.fields.push(field(name, val, &src));
        }
    }
    if entries.len() > 1 {
        a.fields.push(field("Other accounts", entries.len() - 1, &src));
    }
    a
}

fn git_identity() -> Account {
    let check = ["config", "--global", "--get-regexp", "^user\\."];
    let cmd = util::shell_line("git", &check);
    let out = util::run("git", &check, None, 5);
    let text = out.as_ref().map(|o| o.stdout.clone()).unwrap_or_default();
    let (name, email) = parse_git_identity(&text);
    let set = name.is_some() || email.is_some();
    let state = if out.is_err() { "unknown" } else if set { "set" } else { "not-set" };
    let mut a = Account {
        id: "git".into(),
        name: "Git identity".into(),
        kind: "Code host".into(),
        state: state.into(),
        state_label: label_of(state).into(),
        checked_with: cmd.clone(),
        ..Default::default()
    };
    a.who = match (&name, &email) {
        (Some(n), Some(e)) => Some(format!("{n} <{e}>")),
        (Some(n), None) => Some(n.clone()),
        (None, Some(e)) => Some(e.clone()),
        _ => None,
    };
    a.detail = Some("The name and email on every commit".into());
    a.fields = vec![
        field("Name", name.clone().unwrap_or_else(|| "Not set".into()), "~/.gitconfig"),
        field("Email", email.clone().unwrap_or_else(|| "Not set".into()), "~/.gitconfig"),
    ];
    a.suggested = Some(if set && name.is_some() && email.is_some() {
        nav("Open", "/accounts/git")
    } else {
        launch("Set name and email", "accounts.signIn", "git", true)
    });
    a
}

/// `user.name` and `user.email` from `git config --get-regexp '^user\.'`.
pub fn parse_git_identity(text: &str) -> (Option<String>, Option<String>) {
    let mut name = None;
    let mut email = None;
    for line in text.lines() {
        if let Some(v) = line.strip_prefix("user.name ") {
            name = Some(v.trim().to_string()).filter(|s| !s.is_empty());
        } else if let Some(v) = line.strip_prefix("user.email ") {
            email = Some(v.trim().to_string()).filter(|s| !s.is_empty());
        }
    }
    (name, email)
}

/// Public key files in `~/.ssh`: the file name and key type only. Private keys are never opened.
fn ssh_keys() -> Vec<Account> {
    let dir = util::home().join(".ssh");
    let mut keys: Vec<Account> = Vec::new();
    if let Ok(entries) = std::fs::read_dir(&dir) {
        let mut names: Vec<String> = entries
            .filter_map(|e| e.ok())
            .map(|e| e.file_name().to_string_lossy().to_string())
            .filter(|n| n.ends_with(".pub"))
            .collect();
        names.sort();
        for n in names.into_iter().take(40) {
            let text = std::fs::read_to_string(dir.join(&n)).unwrap_or_default();
            let (kind, comment) = parse_pub_key(&text);
            let mut a = Account {
                id: format!("ssh:{n}"),
                name: format!("SSH key {}", n.trim_end_matches(".pub")),
                kind: "Key".into(),
                state: "present".into(),
                state_label: label_of("present").into(),
                who: comment.clone(),
                detail: kind.clone(),
                checked_with: "ls ~/.ssh/*.pub".into(),
                ..Default::default()
            };
            a.fields = vec![
                field("Public key file", format!("~/.ssh/{n}"), "~/.ssh"),
                field("Type", kind.unwrap_or_else(|| "Unknown".into()), &format!("~/.ssh/{n}")),
                field("Comment", comment.unwrap_or_default(), &format!("~/.ssh/{n}")),
            ];
            a.suggested = Some(nav("Open", &format!("/accounts/{}", urlencode(&a.id))));
            keys.push(a);
        }
    }
    if keys.is_empty() {
        let mut a = Account {
            id: "ssh".into(),
            name: "SSH keys".into(),
            kind: "Key".into(),
            state: "none".into(),
            state_label: label_of("none").into(),
            detail: Some("No public key files in ~/.ssh".into()),
            checked_with: "ls ~/.ssh/*.pub".into(),
            ..Default::default()
        };
        a.fields = vec![field("Folder", "~/.ssh", "ls ~/.ssh/*.pub"), field("Public keys", 0, "ls ~/.ssh/*.pub")];
        a.suggested = Some(launch("Create a key", "accounts.signIn", "ssh", false));
        keys.push(a);
    }
    keys
}

fn urlencode(s: &str) -> String {
    s.bytes()
        .map(|b| if b.is_ascii_alphanumeric() || b"-_.~".contains(&b) { (b as char).to_string() } else { format!("%{b:02X}") })
        .collect()
}

/// The type and comment of one public key line: `ssh-ed25519 AAAA... me@mac`.
pub fn parse_pub_key(text: &str) -> (Option<String>, Option<String>) {
    let mut parts = text.split_whitespace();
    let kind = parts.next().map(|k| match k {
        "ssh-ed25519" => "Ed25519".to_string(),
        "ssh-rsa" => "RSA".to_string(),
        "ssh-dss" => "DSA".to_string(),
        k if k.starts_with("ecdsa-") => "ECDSA".to_string(),
        k if k.starts_with("sk-") => "Security key".to_string(),
        other => other.to_string(),
    });
    let _key = parts.next();
    let comment = Some(parts.collect::<Vec<_>>().join(" ")).filter(|s| !s.is_empty());
    (kind, comment)
}

fn dns_provider(p: &providers::ProviderDef) -> Account {
    let missing: Vec<&str> = p.fields.iter().filter(|f| !util::secret_exists(&providers::keychain_account(p.id, f.key))).map(|f| f.label).collect();
    let state = if missing.is_empty() { "key-stored" } else { "no-key" };
    let first = p.fields.first().map(|f| providers::keychain_account(p.id, f.key)).unwrap_or_default();
    let mut a = Account {
        id: format!("dns:{}", p.id),
        name: format!("{} API key", p.name),
        kind: "DNS provider".into(),
        state: state.into(),
        state_label: label_of(state).into(),
        detail: Some(if missing.is_empty() { "In the macOS Keychain".to_string() } else { format!("Needs: {}", missing.join(", ")) }),
        checked_with: util::shell_line("security", &["find-generic-password", "-s", util::KEYCHAIN_SERVICE, "-a", &first]),
        ..Default::default()
    };
    a.fields = p
        .fields
        .iter()
        .map(|f| {
            let stored = !missing.contains(&f.label);
            field(f.label, if stored { "Stored" } else { "Not stored" }, &format!("Keychain: {}", providers::keychain_account(p.id, f.key)))
        })
        .collect();
    a.fields.push(field_with("Where to get a key", p.docs, BUILT_IN, launch("Open guide", "accounts.openGuide", &format!("dns:{}", p.id), false)));
    a.suggested = Some(if missing.is_empty() {
        nav("See domains", "/dns")
    } else {
        json!({ "label": "Add API key", "kind": "nav", "to": format!("/dns?key={}", p.id), "tone": if super::dns::not_needed(p.id) { "plain" } else { "primary" } })
    });
    a
}

/// Domains the last `dns.domains` read placed at this provider (`dns:porkbun`). Empty when never read.
fn provider_domains(account_id: &str) -> Vec<Value> {
    let Some(id) = account_id.strip_prefix("dns:") else { return vec![] };
    let Some(cache) = super::dns::last_read(60 * 60 * 24 * 30) else { return vec![] };
    // The same rule as the Providers table's count and the /dns?provider= filter, so the three agree.
    cache
        .get("domains")
        .and_then(|d| d.as_array())
        .map(|rows| rows.iter().filter(|r| super::dns::at_provider(r, id)).cloned().collect())
        .unwrap_or_default()
}

/// The projects that use an account: `(project path, how it is used)`. `None` when MacBolt cannot tell.
fn users_of(id: &str, links: &Links) -> Option<Vec<(String, String, String)>> {
    let from_repos = |pick: &dyn Fn(&links::RepoFacts) -> Option<String>| -> Vec<(String, String, String)> {
        links.repos.iter().filter_map(|r| pick(r).map(|how| (r.project.clone(), r.project_name.clone(), how))).collect()
    };
    let mut rows = match id {
        "github" => from_repos(&|r| if r.remote_host.as_deref() == Some("github.com") { r.remote.clone() } else { None }),
        "git" => from_repos(&|r| if r.own_email.is_none() { Some("Uses the global name and email".into()) } else { None }),
        "claude" => from_repos(&|r| if r.claude { Some("Has a .claude folder or CLAUDE.md".into()) } else { None }),
        "codex" => from_repos(&|r| if r.codex { Some("Has a .codex folder or AGENTS.md".into()) } else { None }),
        "fly" => from_repos(&|r| if r.fly { Some("Has fly.toml".into()) } else { None }),
        "railway" => from_repos(&|r| if r.railway { Some("Has a Railway config file".into()) } else { None }),
        "wrangler" => from_repos(&|r| if r.wrangler { Some("Has a Wrangler config file".into()) } else { None }),
        "vercel" => links.vercel.iter().map(|l| (l.project.clone(), l.project_name.clone(), format!("Linked to {} in {}", l.vercel_name, l.source))).collect(),
        "supabase" => links
            .supabase
            .iter()
            .map(|l| {
                let what = l.project_ref.clone().or_else(|| l.local_id.clone()).unwrap_or_default();
                (l.project.clone(), l.project_name.clone(), format!("{} in {}", what, l.source))
            })
            .collect(),
        "ssh" => from_repos(&|r| if r.ssh_remote { r.remote.clone() } else { None }),
        // Nothing read here ties one key to one repository (no ~/.ssh/config or agent lookup), so a key's
        // users are unknown rather than every project with an ssh remote.
        _ => return None,
    };
    rows.sort();
    rows.dedup_by(|a, b| a.0 == b.0 && a.2 == b.2);
    Some(rows)
}

/// How many different projects a list of `users_of` rows names.
fn distinct_projects(rows: &[(String, String, String)]) -> usize {
    let mut paths: Vec<&str> = rows.iter().map(|r| r.0.as_str()).collect();
    paths.sort();
    paths.dedup();
    paths.len()
}

fn get(args: &Value) -> Result<Value> {
    let id: String = arg(args, "id")?;
    let (accounts, links) = read(Some(&id));
    let account = accounts.into_iter().find(|a| a.id == id).ok_or_else(|| anyhow!("There is no account called {id}"))?;
    let projects: Vec<Value> = users_of(&id, &links)
        .unwrap_or_default()
        .into_iter()
        .map(|(project, project_name, how)| json!({ "project": project, "projectName": project_name, "how": how }))
        .collect();
    let overrides: Vec<Value> = if id == "git" {
        links
            .repos
            .iter()
            .filter_map(|r| r.own_email.as_ref().map(|e| json!({ "project": r.project, "projectName": r.project_name, "how": format!("Commits as {e}"), "source": format!("{}/.git/config", util::tilde(std::path::Path::new(&r.project))) })))
            .collect()
    } else {
        vec![]
    };
    let domains = provider_domains(&id);
    // How the sign-in reaches a project, left to right.
    let tool_name = tool(&id).map(|t| t.bin.to_string());
    let mut chain: Vec<Value> = Vec::new();
    if account.kind == "DNS provider" {
        chain.push(json!({ "id": "store", "label": "macOS Keychain", "detail": util::KEYCHAIN_SERVICE }));
        chain.push(json!({ "id": "tool", "label": "MacBolt", "detail": "sends the key in a request header" }));
        chain.push(json!({ "id": "account", "label": account.name, "detail": account.state_label, "state": account.state }));
        chain.push(json!({ "id": "users", "label": format!("{} domains", domains.len()), "detail": "from the last read" }));
    } else {
        if let Some(bin) = &tool_name {
            chain.push(json!({ "id": "tool", "label": format!("{bin} CLI"), "detail": if account.state == "not-installed" { "not installed" } else { "installed" } }));
        } else if id == "git" {
            chain.push(json!({ "id": "tool", "label": "~/.gitconfig", "detail": "global settings" }));
        } else {
            chain.push(json!({ "id": "tool", "label": "~/.ssh", "detail": "public key files" }));
        }
        chain.push(json!({ "id": "account", "label": account.who.clone().unwrap_or_else(|| account.name.clone()), "detail": account.state_label, "state": account.state }));
        chain.push(json!({ "id": "users", "label": account.used_by_label.clone().unwrap_or_else(|| "Projects not tracked".into()), "detail": "on this Mac" }));
    }
    Ok(json!({ "account": account, "projects": projects, "overrides": overrides, "domains": domains, "chain": chain, "checkedAt": now_iso() }))
}

/// The command a "Sign in" button runs in a terminal. Fixed text per account; nothing from the page.
fn login_command(id: &str) -> Option<(&'static str, String)> {
    match id {
        "git" => Some(("git config --global --edit", "Set git name and email".into())),
        "ssh" => Some(("ssh-keygen -t ed25519", "Create an SSH key".into())),
        other => tool(other).map(|t| (t.login, format!("Sign in to {}", t.name))),
    }
}

fn sign_in(args: &Value) -> Result<Value> {
    let id: String = arg(args, "id")?;
    let (command, label) = login_command(&id).ok_or_else(|| anyhow!("MacBolt has no sign-in command for {id}"))?;
    if let Some(t) = tool(&id) {
        if !util::has_tool(t.bin) {
            return Err(anyhow!("{} is not installed, so it cannot sign in. Install it first: {}", t.bin, t.guide));
        }
    }
    let home = util::home();
    let preview = util::terminal_preview(&home, Some(command));
    if let Some(v) = util::guard(args, &preview) {
        return Ok(v);
    }
    let out = util::open_in_terminal(&home, Some(command), &label)?;
    Ok(util::done(&format!("{label}: finish in the terminal window"), Some(&out)))
}

/// The guide page for an account: a tool's install guide, or where a DNS provider's API key is made. Fixed
/// addresses from MacBolt's own tables; nothing from the page.
fn guide_of(id: &str) -> Option<(&'static str, String)> {
    if let Some(p) = id.strip_prefix("dns:").and_then(providers::provider) {
        return Some((p.docs, format!("{} API key guide", p.name)));
    }
    tool(id).map(|t| (t.guide, format!("{} install guide", t.name)))
}

fn open_guide(args: &Value) -> Result<Value> {
    let id: String = arg(args, "id")?;
    let (url, label) = guide_of(&id).ok_or_else(|| anyhow!("MacBolt has no guide for {id}"))?;
    let preview = util::Preview {
        effect: format!("Opens the {label} in your browser."),
        command: util::shell_line("open", &[url]),
        cwd: None,
        destructive: false,
    };
    if let Some(v) = util::guard(args, &preview) {
        return Ok(v);
    }
    let out = util::open_with(url, None)?;
    Ok(util::done(&format!("Opened the {label}"), Some(&out)))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn out(ok: bool, stdout: &str, stderr: &str) -> util::Output {
        util::Output { ok, code: if ok { 0 } else { 1 }, stdout: stdout.into(), stderr: stderr.into() }
    }

    #[test]
    fn reads_github_hosts_without_a_token() {
        let json = r#"{"hosts":{"github.com":[{"state":"success","active":true,"host":"github.com","login":"octo","tokenSource":"keyring","scopes":"gist, repo","gitProtocol":"https"}]}}"#;
        let a = interpret(tool("github").unwrap(), &out(true, json, ""));
        assert_eq!(a.state, "signed-in");
        assert_eq!(a.who.as_deref(), Some("octo"));
        assert_eq!(a.detail.as_deref(), Some("scopes: gist, repo"));
        assert!(!serde_json::to_string(&a).unwrap().contains("gho_"));
    }

    #[test]
    fn a_failed_github_token_is_signed_out() {
        let json = r#"{"hosts":{"github.com":[{"state":"error","active":true,"host":"github.com","login":"octo"}]}}"#;
        let a = interpret(tool("github").unwrap(), &out(true, json, ""));
        assert_eq!(a.state, "signed-out");
        let none = interpret(tool("github").unwrap(), &out(false, r#"{"hosts":{}}"#, "You are not logged into any GitHub hosts."));
        assert_eq!(none.state, "signed-out");
    }

    #[test]
    fn reads_vercel_whoami() {
        let json = r#"{"team":{"id":"team_1","slug":"acme","name":"Acme"},"plan":"pro","username":"ada","email":"ada@example.com","cliVersion":"68.6.0"}"#;
        let a = interpret(tool("vercel").unwrap(), &out(true, json, ""));
        assert_eq!(a.state, "signed-in");
        assert_eq!(a.who.as_deref(), Some("ada"));
        assert_eq!(a.detail.as_deref(), Some("team acme"));
        let off = interpret(tool("vercel").unwrap(), &out(false, r#"{"status":"error","reason":"not_authenticated"}"#, "Error: No existing credentials found."));
        assert_eq!(off.state, "signed-out");
    }

    #[test]
    fn reads_supabase_claude_and_codex() {
        let s = interpret(tool("supabase").unwrap(), &out(true, r#"{"id":"1","email":"a@b.co","username":"ada"}"#, ""));
        assert_eq!((s.state.as_str(), s.who.as_deref()), ("signed-in", Some("ada")));
        let s2 = interpret(tool("supabase").unwrap(), &out(false, "", "Access token not provided. Supply an access token by running `supabase login`"));
        assert_eq!(s2.state, "signed-out");
        let c = interpret(tool("claude").unwrap(), &out(true, r#"{"loggedIn":true,"authMethod":"claude.ai","email":"a@b.co","subscriptionType":"max"}"#, ""));
        assert_eq!((c.state.as_str(), c.detail.as_deref()), ("signed-in", Some("max plan")));
        let c2 = interpret(tool("claude").unwrap(), &out(true, r#"{"loggedIn":false}"#, ""));
        assert_eq!(c2.state, "signed-out");
        let x = interpret(tool("codex").unwrap(), &out(true, "", "Logged in using ChatGPT\n"));
        assert_eq!(x.state, "signed-in");
        let x2 = interpret(tool("codex").unwrap(), &out(false, "", "Not logged in\n"));
        assert_eq!(x2.state, "signed-out");
    }

    #[test]
    fn parses_identity_and_key_lines() {
        assert_eq!(parse_git_identity("user.email a@b.co\nuser.name Ada L\n"), (Some("Ada L".into()), Some("a@b.co".into())));
        assert_eq!(parse_pub_key("ssh-ed25519 AAAAC3Nza ada@mac\n"), (Some("Ed25519".into()), Some("ada@mac".into())));
        assert_eq!(parse_pub_key("ssh-rsa AAAAB3\n"), (Some("RSA".into()), None));
    }

    #[test]
    fn sign_in_previews_a_fixed_command_and_never_runs_unconfirmed() {
        let v = sign_in(&json!({ "id": "git" })).unwrap();
        assert!(v["preview"]["command"].as_str().unwrap().ends_with("git config --global --edit"));
        assert_eq!(v["preview"]["destructive"], false);
        assert!(v.get("done").is_none());
        assert!(sign_in(&json!({ "id": "rm -rf /" })).is_err());
        assert!(login_command("github").unwrap().0 == "gh auth login");
    }

    #[test]
    fn every_field_has_a_source_and_addresses_have_a_button() {
        let a = interpret(tool("github").unwrap(), &out(true, r#"{"hosts":{"github.com":[{"state":"success","active":true,"host":"github.com","login":"octo"}]}}"#, ""));
        for f in &a.fields {
            assert!(!f["source"].as_str().unwrap_or("").is_empty(), "{} has no source", f["field"]);
        }
        let key = dns_provider(providers::provider("porkbun").unwrap());
        let guide = key.fields.iter().find(|f| f["field"] == "Where to get a key").unwrap();
        assert_eq!(guide["source"], BUILT_IN);
        assert_eq!((guide["action"]["cmd"].as_str(), guide["action"]["args"]["id"].as_str()), (Some("accounts.openGuide"), Some("dns:porkbun")));
        assert!(key.fields.iter().all(|f| !f["source"].as_str().unwrap_or("").is_empty()));
    }

    #[test]
    fn the_guide_opens_fixed_addresses_only_after_a_preview() {
        let v = open_guide(&json!({ "id": "dns:porkbun" })).unwrap();
        assert_eq!(v["preview"]["command"], "open https://porkbun.com/account/api");
        assert!(v.get("done").is_none());
        let v = open_guide(&json!({ "id": "aws" })).unwrap();
        assert!(v["preview"]["command"].as_str().unwrap().starts_with("open https://docs.aws.amazon.com/"));
        assert!(open_guide(&json!({ "id": "dns:nope" })).is_err());
        assert!(open_guide(&json!({ "id": "https://evil.example" })).is_err());
    }

    #[test]
    fn counts_projects_per_account() {
        let repo = |name: &str, remote: Option<&str>, claude: bool| links::RepoFacts {
            project: format!("/p/{name}"), project_name: name.into(), remote: remote.map(|s| s.to_string()),
            remote_host: remote.and_then(links::remote_host), ssh_remote: remote.map(|r| r.starts_with("git@")).unwrap_or(false),
            own_email: None, claude, codex: false, fly: false, railway: false, wrangler: false,
        };
        let l = Links { repos: vec![repo("a", Some("https://github.com/x/a.git"), true), repo("b", Some("git@gitlab.com:x/b.git"), false), repo("c", None, false)], ..Default::default() };
        assert_eq!(users_of("github", &l).unwrap().len(), 1);
        assert_eq!(users_of("claude", &l).unwrap().len(), 1);
        assert_eq!(users_of("git", &l).unwrap().len(), 3);
        assert_eq!(users_of("ssh", &l).unwrap().len(), 1);
        assert!(users_of("aws", &l).is_none());
        assert!(users_of("ssh:id_ed25519.pub", &l).is_none(), "nothing ties one key to one repository");
    }

    #[test]
    fn a_project_with_two_links_is_one_project() {
        let link = |project: &str, dir: &str, name: &str| links::VercelLink {
            project: project.into(), project_name: "dibs".into(), dir: dir.into(), source: format!("{dir}/.vercel/project.json"),
            project_id: format!("prj_{name}"), org_id: "team_1".into(), vercel_name: name.into(),
        };
        let l = Links { vercel: vec![link("/p/dibs", "/p/dibs/frontend", "dibs"), link("/p/dibs", "/p/dibs/agents/ops", "dibs-ops"), link("/p/shop", "/p/shop", "shop")], ..Default::default() };
        let rows = users_of("vercel", &l).unwrap();
        assert_eq!(rows.len(), 3, "the detail table keeps one row per link");
        assert_eq!(distinct_projects(&rows), 2);
    }
}
