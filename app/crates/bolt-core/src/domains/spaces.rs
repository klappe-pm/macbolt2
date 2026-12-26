//! spaces: what opens together. A space is one or more projects plus an ordered list of things to open
//! (terminals, sessions, apps, pages, documents, folders, servers), the folders its agents may use and the
//! sign-ins it expects. Every project has a default space until one is saved for it.
//!
//! Saved spaces live in `data_dir()/spaces.json`. The SwiftUI app's per-project plans in
//! `data_dir()/workspaces.json` are read as default spaces and never written.
//!
//! A space stores references (a script id, a saved command's title, an app name), never command text from
//! the page. The command is looked up again from the project's own files each time the space opens.

use crate::util::{self, Preview};
use anyhow::{anyhow, bail, Result};
use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::{Path, PathBuf};

mod scripts;
mod system;

use scripts::Script;
use system::{Desktops, Proc};

pub fn dispatch(cmd: &str, args: &Value) -> Option<Result<Value>> {
    let run = |f: fn(&Env, &Value) -> Result<Value>| Some(f(&Env::real(), args));
    match cmd {
        "spaces.list" => run(list),
        "spaces.get" => run(get),
        "spaces.openings" => run(openings),
        "spaces.options" => run(options),
        "spaces.signins" => Some(signins(args)),
        "spaces.save" => run(save),
        "spaces.delete" => run(delete),
        "spaces.duplicate" => run(duplicate),
        "spaces.rename" => run(rename),
        "spaces.launch" => run(launch),
        "spaces.stop" => run(stop),
        "spaces.capture" => run(capture),
        _ => None,
    }
}

// ---------- Model ----------

const KINDS: [&str; 7] = ["terminal", "session", "app", "url", "file", "folder", "server"];

/// One thing a space opens.
#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Item {
    pub id: String,
    pub on: bool,
    /// terminal, session, app, url, file, folder or server.
    pub kind: String,
    /// terminal: a folder (empty means the project). session: the agent tool's name. app: the app's name.
    /// url: the web address. file and folder: a path (relative to the project, `~/x` or full). server: a script id.
    pub target: String,
    /// Full path of the project it belongs to.
    pub project: Option<String>,
    /// terminal only: `script:<script id>` or `saved:<group>/<title>`.
    pub command: Option<String>,
    /// session only: "resume" (pick up the last one) or "new".
    pub mode: Option<String>,
    /// session only: the name of a setup from `setups.json`.
    pub setup: Option<String>,
    /// app only: a folder, file or web address the app opens.
    pub opens: Option<String>,
    /// url, file and folder: the app to open it with, when not the default.
    pub app: Option<String>,
    /// 0 is the Desktop you are on, 1 to 16 is that Desktop.
    pub desktop: i64,
    /// A note on where the window belongs ("Left half"). Shown; windows are not moved.
    pub position: String,
    /// Seconds to wait before this opens.
    pub delay: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Space {
    pub id: String,
    pub name: String,
    /// "project" (a project's own space) or "custom" (named by the operator).
    pub kind: String,
    pub projects: Vec<String>,
    pub items: Vec<Item>,
    /// Extra folders its agents may read and change, beside its projects.
    pub folders: Vec<String>,
    /// Command-line sign-ins it expects: gh, vercel, supabase.
    pub signins: Vec<String>,
    pub created: Option<String>,
    pub updated: Option<String>,
}

/// How one step of an opening went. No command text is kept: the command is looked up again each time.
#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq)]
#[serde(rename_all = "camelCase", default)]
struct OpenedStep {
    id: String,
    label: String,
    ok: bool,
    /// True when nothing was started: it was missing, or already running and left alone.
    skipped: bool,
    message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
struct Opened {
    id: String,
    name: String,
    at: String,
    steps: usize,
    failed: usize,
    /// True when only some items were opened.
    partial: bool,
    /// Each step's outcome. Empty for openings recorded before MacBolt kept them.
    results: Vec<OpenedStep>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
struct Store {
    version: u32,
    spaces: Vec<Space>,
    /// Every time a space was opened from MacBolt, oldest first.
    opened: Vec<Opened>,
}

/// The SwiftUI app's plan for one project (`workspaces.json`).
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct Plan {
    desktop: i64,
    editor: bool,
    terminal: bool,
    finder: bool,
    pull_requests: bool,
    dev_script: Option<String>,
    agent: Option<String>,
    urls: Vec<String>,
}

impl Default for Plan {
    fn default() -> Self {
        Plan { desktop: 0, editor: true, terminal: true, finder: false, pull_requests: false, dev_script: None, agent: None, urls: vec![] }
    }
}

/// Where things are read from. Tests build their own so they never touch the real data folder or projects.
pub(crate) struct Env {
    dir: PathBuf,
    repos: Vec<PathBuf>,
    apps: Vec<String>,
    settings: Value,
    /// False in tests: no processes, Desktops or sign-ins are read.
    live: bool,
}

impl Env {
    fn real() -> Env {
        Env { dir: util::data_dir(), repos: util::find_repos(), apps: system::installed_apps(), settings: util::settings(), live: true }
    }
    fn store_file(&self) -> PathBuf {
        self.dir.join("spaces.json")
    }
    fn knows(&self, project: &str) -> bool {
        self.repos.iter().any(|r| r.to_string_lossy() == project)
    }
    fn load(&self) -> Result<Store> {
        let file = self.store_file();
        if !file.exists() {
            return Ok(Store { version: 1, ..Default::default() });
        }
        util::read_json(&file)
    }
    /// The store, or an empty one with the reason when the file cannot be read. For reading only: a
    /// change must never write over a file the operator could still repair.
    fn load_or_default(&self) -> (Store, Option<String>) {
        match self.load() {
            Ok(store) => (store, None),
            Err(e) => (Store::default(), Some(format!("{e:#}"))),
        }
    }
    /// The store, for a change. A broken file is an error that says what to do.
    fn load_for_change(&self) -> Result<Store> {
        self.load().map_err(|e| anyhow!("Saved spaces could not be read ({e:#}). Repair or remove {} before changing or opening a space.", util::tilde(&self.store_file())))
    }
    fn write(&self, store: &Store) -> Result<()> {
        util::write_private(&self.store_file(), serde_json::to_string_pretty(store)?.as_bytes())
    }
    /// Appends one opening to the file as it is now, so a save, delete or other opening that finished
    /// while a space was opening is kept. Keeps the newest 2000.
    fn record_opening(&self, opened: Opened) -> Result<()> {
        let mut store = self.load_for_change()?;
        store.opened.push(opened);
        let extra = store.opened.len().saturating_sub(2000);
        store.opened.drain(..extra);
        self.write(&store)
    }
    fn plans(&self) -> HashMap<String, Plan> {
        util::read_json(&self.dir.join("workspaces.json")).unwrap_or_default()
    }
    fn json(&self, name: &str) -> Value {
        util::read_json(&self.dir.join(name)).unwrap_or(Value::Null)
    }
    fn agent_tools(&self) -> Vec<String> {
        system::runtimes(&self.settings).iter().filter_map(|(_, c)| c.split_whitespace().next().map(|t| t.rsplit('/').next().unwrap_or(t).to_string())).collect()
    }
}

fn now() -> String {
    chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, true)
}

fn name_of(path: &str) -> String {
    Path::new(path).file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_else(|| path.to_string())
}

fn project_id(path: &str) -> String {
    format!("project:{path}")
}

/// The same encoding as the page's `encodeURIComponent`, so a `to` path matches the routes.
fn enc(id: &str) -> String {
    let mut out = String::with_capacity(id.len() + 8);
    for b in id.bytes() {
        if b.is_ascii_alphanumeric() || b"-_.!~*'()".contains(&b) {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

fn slug(name: &str) -> String {
    let mut out = String::new();
    for c in name.to_lowercase().chars() {
        if c.is_ascii_alphanumeric() {
            out.push(c);
        } else if !out.ends_with('-') && !out.is_empty() {
            out.push('-');
        }
    }
    let out = out.trim_end_matches('-').to_string();
    if out.is_empty() { "space".into() } else { out.chars().take(40).collect() }
}

fn fresh_id(store: &Store, name: &str) -> String {
    let base = format!("s-{}", slug(name));
    let taken = |id: &str| store.spaces.iter().any(|s| s.id == id);
    if !taken(&base) {
        return base;
    }
    (2..).map(|n| format!("{base}-{n}")).find(|id| !taken(id)).unwrap()
}

// ---------- Default spaces ----------

fn item(id: &str, on: bool, kind: &str, target: &str, project: &str, desktop: i64) -> Item {
    Item { id: id.into(), on, kind: kind.into(), target: target.into(), project: Some(project.into()), desktop, ..Default::default() }
}

/// The space a project has before anyone saves one: its editor and a terminal, plus the usual extras switched off.
/// When the SwiftUI app has a plan for the project, the switches and the Desktop follow that plan.
fn default_space(env: &Env, project: &str, plan: Option<&Plan>) -> Space {
    let fallback = Plan::default();
    let p = plan.unwrap_or(&fallback);
    let dir = Path::new(project);
    let desktop = p.desktop.clamp(0, 16);
    let found = scripts::discover(dir);
    let web = system::project_web_url(dir);
    let mut items = Vec::new();
    if let Some(editor) = system::editor(&env.apps, &env.settings) {
        let mut it = item("editor", p.editor, "app", &editor, project, desktop);
        it.opens = Some(".".into());
        items.push(it);
    }
    items.push(item("finder", p.finder, "folder", ".", project, desktop));
    if let Some(web) = &web {
        items.push(item("pulls", p.pull_requests, "url", &format!("{web}/pulls"), project, desktop));
    }
    for (i, page) in p.urls.iter().filter(|u| system::is_web_address(u)).enumerate() {
        items.push(item(&format!("page-{}", i + 1), true, "url", page, project, desktop));
    }
    let planned = p.dev_script.as_deref().and_then(|r| scripts::find(&found, r)).map(|s| s.id.clone());
    match (&p.dev_script, planned) {
        (Some(_), Some(id)) => items.push(item("server", true, "server", &id, project, desktop)),
        // The plan names a script the project no longer has: keep it so the screen can say so.
        (Some(reference), None) => items.push(item("server", true, "server", reference, project, desktop)),
        (None, _) => {
            if let Some(dev) = found.iter().find(|s| s.dev_server && s.name != "up").or_else(|| found.iter().find(|s| s.dev_server)) {
                items.push(item("server", false, "server", &dev.id, project, desktop));
            }
        }
    }
    let agent = p.agent.as_deref().filter(|a| !a.is_empty());
    let mut session = item("session", agent.is_some() && p.terminal, "session", agent.unwrap_or("Claude Code"), project, desktop);
    session.mode = Some(if agent.is_some() { "new" } else { "resume" }.into());
    items.push(session);
    // The terminal opens last so it ends up in front, as in the SwiftUI app.
    items.push(item("terminal", agent.is_none() && p.terminal, "terminal", "", project, desktop));

    let mut signins = Vec::new();
    if web.as_deref().map(|w| w.starts_with("https://github.com/")).unwrap_or(false) {
        signins.push("gh".to_string());
    }
    if dir.join(".vercel/project.json").is_file() {
        signins.push("vercel".to_string());
    }
    if dir.join("supabase/config.toml").is_file() {
        signins.push("supabase".to_string());
    }
    Space { id: project_id(project), name: name_of(project), kind: "project".into(), projects: vec![project.into()], items, folders: vec![], signins, created: None, updated: None }
}

struct Loaded {
    space: Space,
    saved: bool,
    /// The file it was read from: "spaces.json", "workspaces.json", or "" for a plain default.
    source: &'static str,
}

fn all_spaces(env: &Env, store: &Store) -> Vec<Loaded> {
    let mut out: Vec<Loaded> = store.spaces.iter().map(|s| Loaded { space: s.clone(), saved: true, source: "spaces.json" }).collect();
    let saved: HashSet<&str> = store.spaces.iter().map(|s| s.id.as_str()).collect();
    let plans = env.plans();
    let defaults: Vec<Loaded> = env
        .repos
        .par_iter()
        .map(|r| r.to_string_lossy().to_string())
        .filter(|p| !saved.contains(project_id(p).as_str()))
        .map(|p| {
            let plan = plans.get(&p);
            Loaded { space: default_space(env, &p, plan), saved: false, source: if plan.is_some() { "workspaces.json" } else { "" } }
        })
        .collect();
    out.extend(defaults);
    out
}

fn find_space(env: &Env, store: &Store, id: &str) -> Result<Loaded> {
    if let Some(s) = store.spaces.iter().find(|s| s.id == id) {
        return Ok(Loaded { space: s.clone(), saved: true, source: "spaces.json" });
    }
    if let Some(path) = id.strip_prefix("project:") {
        if env.knows(path) {
            let plans = env.plans();
            let plan = plans.get(path);
            return Ok(Loaded { space: default_space(env, path, plan), saved: false, source: if plan.is_some() { "workspaces.json" } else { "" } });
        }
    }
    bail!("There is no space with the id {id}")
}

/// For other domains (workspaces): the name of each space id `spaces.launch` would find now, or `None` for an
/// id it would refuse. Reads the saved spaces and the project list only: no processes, Desktops or apps.
pub(crate) fn space_names(ids: &[String]) -> Result<Vec<(String, Option<String>)>> {
    let env = Env { dir: util::data_dir(), repos: util::find_repos(), apps: vec![], settings: Value::Null, live: false };
    let store = env.load_for_change()?;
    Ok(ids
        .iter()
        .map(|id| {
            let saved = store.spaces.iter().find(|s| &s.id == id).map(|s| s.name.clone());
            let default = id.strip_prefix("project:").filter(|p| env.knows(p)).map(name_of);
            (id.clone(), saved.or(default))
        })
        .collect())
}

// ---------- Resolving items into steps ----------

enum Act {
    Terminal { dir: PathBuf, command: Option<String>, label: String },
    Open { target: Option<String>, app: Option<String> },
    Nothing,
}

/// One item worked out against this Mac: what it would run, and whether everything it needs is there.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Step {
    id: String,
    on: bool,
    kind: String,
    /// What opens, in a few words: "Terminal in jobbing", "Visual Studio Code".
    label: String,
    /// The target as shown: a short path, an address, a script name.
    target: String,
    project: Option<String>,
    project_name: Option<String>,
    desktop: i64,
    position: String,
    delay: u64,
    /// "ready", "missing" or "off".
    state: String,
    ready: bool,
    /// What is missing, in plain words.
    problem: Option<String>,
    /// The exact command this step runs.
    command: String,
    cwd: Option<String>,
    /// The file the command was read from, when it is a project script or saved command.
    source: Option<String>,
    /// The full path of that file, for opening it in the editor.
    source_path: Option<String>,
    /// The process this step would start again, when it is already running (see `already_up`).
    running_pid: Option<u32>,
    #[serde(skip)]
    act: Act,
    /// How to recognise the program this step starts among the live ones, when it starts one.
    #[serde(skip)]
    runs: Option<Runs>,
}

/// What a terminal or server step's program looks like from outside: the line that starts it, the port its
/// script names, and the program word of the script's own text with its subcommand ("vite" and nothing for
/// a "dev" script that runs `vite`; "vite" and "preview" for `vite preview`).
#[derive(Debug, Clone, PartialEq)]
struct Runs {
    line: String,
    port: Option<u16>,
    word: Option<String>,
    sub: Option<String>,
}

/// Words that start a program rather than being one, and script names too common to tell anything apart.
const RUNNERS: [&str; 22] = ["npx", "pnpm", "pnpx", "npm", "yarn", "bun", "bunx", "run", "exec", "dlx", "cross-env", "dotenv", "env", "sh", "bash", "zsh", "node", "concurrently", "nodemon", "tsx", "ts-node", "--"];
const COMMON: [&str; 9] = ["dev", "start", "serve", "preview", "watch", "up", "build", "test", "web"];

/// A command-line token as a name: the file name without its folder or extension, in lower case.
fn norm(token: &str) -> String {
    let base = token.trim_matches(|c| c == '"' || c == '\'').rsplit('/').next().unwrap_or("");
    let stem = match base.rsplit_once('.') {
        Some((stem, ext)) if !stem.is_empty() && ext.len() <= 4 && ext.chars().all(|c| c.is_ascii_alphanumeric()) => stem,
        _ => base,
    };
    stem.to_lowercase()
}

/// The port a script names: `--port 1420`, `--port=1420`, `-p 6006` or `PORT=3000`.
fn named_port(body: &str) -> Option<u16> {
    let tokens: Vec<&str> = body.split_whitespace().collect();
    for (i, t) in tokens.iter().enumerate() {
        let next = || tokens.get(i + 1).and_then(|n| n.parse::<u16>().ok());
        let found = match *t {
            "--port" | "-p" => next(),
            _ => t.strip_prefix("--port=").or_else(|| t.strip_prefix("PORT=")).and_then(|n| n.parse::<u16>().ok()),
        };
        if found.is_some() {
            return found;
        }
    }
    None
}

/// The program a script runs, once runners, flags and settings are taken away, and the word after it when
/// that is a subcommand: ("vite", none) from `vite --host`, ("next", "dev") from `cross-env NODE_ENV=development
/// next dev -p 3001`, nothing from `pnpm dev`.
fn program_word(body: &str) -> Option<(String, Option<String>)> {
    let words: Vec<String> = body.split("&&").next().unwrap_or("").split_whitespace().filter(|t| !t.starts_with('-') && !t.contains('=')).map(norm).collect();
    let at = words.iter().position(|w| w.len() >= 2 && !RUNNERS.contains(&w.as_str()) && !COMMON.contains(&w.as_str()))?;
    Some((words[at].clone(), subcommand_after(&words, at)))
}

/// The word after a program when it names what the program does: a plain word such as `dev`, `preview` or
/// `start`, not a path, a number or a version in brackets.
fn subcommand_after(words: &[String], at: usize) -> Option<String> {
    words.get(at + 1).filter(|w| w.chars().all(|c| c.is_ascii_lowercase() || c == '-' || c == ':') && !w.is_empty()).cloned()
}

impl Runs {
    fn new(line: &str, body: Option<&str>) -> Runs {
        let body = body.unwrap_or(line);
        let (word, sub) = program_word(body).map(|(w, s)| (Some(w), s)).unwrap_or((None, None));
        Runs { line: line.to_string(), port: named_port(body), word, sub }
    }

    /// True when `args` is this step's own start line: its program (by name, so `npm-cli.js` is npm and
    /// `pnpm.cjs` is pnpm) followed by its words (`run` aside) as whole tokens, in order.
    fn is_start_line(&self, args: &str) -> bool {
        let mut want = self.line.split_whitespace().map(norm).filter(|w| w != "run" && w != "exec" && !w.is_empty());
        let Some(program) = want.next() else { return false };
        let have: Vec<String> = args.split_whitespace().map(norm).collect();
        let Some(mut at) = have.iter().position(|t| *t == program || t.starts_with(&format!("{program}-"))) else { return false };
        for w in want {
            match have[at + 1..].iter().position(|t| *t == w) {
                Some(i) => at += i + 1,
                None => return false,
            }
        }
        true
    }

    /// Whether `p` is the program this step starts, by one of three signs, surest first: 0, it or a parent
    /// runs this very start line; 1, it listens on the port the script names; 2, when no port is named, it
    /// runs the script's program with the same subcommand (`vite` is not `vite preview`).
    fn matches_at(&self, sign: u8, p: &Proc) -> bool {
        match sign {
            0 => p.lineage.iter().any(|args| self.is_start_line(args)),
            1 => self.port.is_some_and(|port| p.ports.contains(&port)),
            2 if self.port.is_none() => {
                let (Some(w), Some(own)) = (&self.word, p.lineage.first()) else { return false };
                let words: Vec<String> = own.split_whitespace().filter(|t| !t.starts_with('-') && !t.contains('=')).map(norm).collect();
                words.iter().position(|t| t == w || t.starts_with(&format!("{w}-"))).is_some_and(|at| subcommand_after(&words, at) == self.sub)
            }
            _ => false,
        }
    }

    #[cfg(test)]
    fn matches(&self, p: &Proc) -> bool {
        (0..3).any(|sign| self.matches_at(sign, p))
    }
}

struct Ctx<'a> {
    env: &'a Env,
    runtimes: Vec<(String, String)>,
    setups: Vec<system::Setup>,
    saved: Vec<(String, String, String)>,
}

impl<'a> Ctx<'a> {
    fn new(env: &'a Env) -> Ctx<'a> {
        Ctx {
            env,
            runtimes: system::runtimes(&env.settings),
            setups: system::setups(&env.json("setups.json")),
            saved: system::saved_commands(&env.json("commands.json")),
        }
    }
    fn app(&self, name: &str) -> Option<&String> {
        self.env.apps.iter().find(|a| a.eq_ignore_ascii_case(name))
    }
}

/// A path from an item: `~/x`, a full path, or one relative to the project.
fn item_path(target: &str, project: Option<&str>) -> Option<PathBuf> {
    let t = target.trim();
    if t.starts_with('/') || t.starts_with('~') {
        return Some(util::expand(t));
    }
    let base = PathBuf::from(project?);
    Some(if t.is_empty() || t == "." { base } else { base.join(t) })
}

/// Files that run when opened. A space opens documents, not programs.
fn runs_when_opened(path: &Path) -> bool {
    util::runs_when_opened(path)
}

/// True for a value that is safe to pass as one flag value: a model name, an effort, a permission mode.
fn plain_flag(value: &str) -> bool {
    !value.is_empty() && value.len() <= 100 && !value.starts_with('-') && value.chars().all(|c| c.is_ascii_alphanumeric() || "._:/-[]".contains(c))
}

/// The command line that starts or resumes a session. The space's folders are passed as `--add-dir`, and a
/// setup adds its model, effort, permission mode, folders and (for a new session) its first prompt, with
/// the same flags the Sessions screens use.
fn session_command(base: &str, resume: bool, add_dirs: &[String], setup: Option<&system::Setup>) -> String {
    let tool = base.split_whitespace().next().map(|t| t.rsplit('/').next().unwrap_or(t)).unwrap_or("");
    let mut line = base.trim().to_string();
    let flag = |line: &mut String, name: &str, value: Option<&str>| {
        if let Some(v) = value.filter(|v| plain_flag(v)) {
            line.push_str(&format!(" {name} {}", util::shell_quote(v)));
        }
    };
    let mut dirs: Vec<String> = add_dirs.to_vec();
    for extra in setup.map(|s| s.add_dirs.as_slice()).unwrap_or_default() {
        let path = util::expand(extra).to_string_lossy().to_string();
        if !dirs.contains(&path) {
            dirs.push(path);
        }
    }
    let prompt = setup.and_then(|s| s.prompt.as_deref()).filter(|_| !resume);
    match tool {
        "claude" => {
            if resume {
                line.push_str(" --continue");
            }
            flag(&mut line, "--model", setup.and_then(|s| s.model.as_deref()));
            flag(&mut line, "--effort", setup.and_then(|s| s.effort.as_deref()));
            flag(&mut line, "--permission-mode", setup.and_then(|s| s.permission_mode.as_deref()));
        }
        "codex" if resume => return format!("{line} resume --last"),
        "codex" => {
            flag(&mut line, "--model", setup.and_then(|s| s.model.as_deref()));
            flag(&mut line, "--ask-for-approval", setup.and_then(|s| s.permission_mode.as_deref()));
        }
        _ => return line,
    }
    for dir in &dirs {
        line.push_str(&format!(" --add-dir {}", util::shell_quote(dir)));
    }
    if let Some(p) = prompt {
        // "--" ends the options, so a prompt can never be read as a flag.
        line.push_str(&format!(" -- {}", util::shell_quote(p)));
    }
    line
}

fn open_line(target: Option<&str>, app: Option<&str>) -> String {
    let mut args: Vec<&str> = Vec::new();
    if let Some(a) = app {
        args.extend(["-a", a]);
    }
    if let Some(t) = target {
        args.push(t);
    }
    util::shell_line("open", &args)
}

fn resolve(ctx: &Ctx, space: &Space, it: &Item) -> Step {
    let project: Option<String> = it
        .project
        .clone()
        .filter(|p| space.projects.contains(p))
        .or_else(|| if space.projects.len() == 1 { space.projects.first().cloned() } else { None });
    let pname = project.as_deref().map(name_of);
    let pdir = project.as_deref().filter(|p| ctx.env.knows(p) && Path::new(p).is_dir());
    let mut problem: Option<String> = None;
    let mut miss = |text: String| {
        if problem.is_none() {
            problem = Some(text);
        }
    };
    if project.is_some() && pdir.is_none() {
        miss(format!("The project folder {} is not on this Mac", util::tilde(Path::new(project.as_deref().unwrap()))));
    }
    let need_project = |miss: &mut dyn FnMut(String)| {
        if project.is_none() {
            miss("Pick the project this belongs to".into());
        }
    };
    let mut label: String;
    let mut target = it.target.clone();
    let mut command = String::new();
    let mut cwd = None;
    let mut source = None;
    let mut source_path = None;
    let mut act = Act::Nothing;
    let mut runs: Option<Runs> = None;
    let in_project = pname.as_deref().map(|n| format!(" in {n}")).unwrap_or_default();

    match it.kind.as_str() {
        "terminal" | "server" => {
            let is_server = it.kind == "server";
            let dir = if is_server { pdir.map(PathBuf::from) } else { item_path(&it.target, pdir) };
            if is_server || it.target.trim().is_empty() {
                need_project(&mut miss);
            }
            let allowed = |d: &Path| {
                let Ok(real) = d.canonicalize() else { return false };
                space.projects.iter().chain(space.folders.iter()).any(|f| Path::new(f).canonicalize().map(|fc| real.starts_with(fc)).unwrap_or(false))
            };
            let dir_ok = match &dir {
                Some(d) if !d.is_dir() => {
                    miss(format!("The folder {} is missing", util::tilde(d)));
                    false
                }
                Some(d) if !allowed(d) => {
                    miss(format!("{} is outside this space's projects and folders", util::tilde(d)));
                    false
                }
                Some(_) => true,
                None => false,
            };
            let reference = if is_server { Some(format!("script:{}", it.target)) } else { it.command.clone().filter(|c| !c.is_empty()) };
            let mut text: Option<String> = None;
            let mut body: Option<String> = None;
            let mut what = String::new();
            if let Some(reference) = &reference {
                if let Some(id) = reference.strip_prefix("script:") {
                    what = id.rsplit_once(':').map(|(_, n)| n).unwrap_or(id).to_string();
                    let found: Vec<Script> = pdir.map(|p| scripts::discover(Path::new(p))).unwrap_or_default();
                    match scripts::find(&found, id) {
                        Some(s) => {
                            text = Some(s.command.clone());
                            body = s.body.clone();
                            source_path = pdir.map(|p| Path::new(p).join(&s.file).to_string_lossy().to_string());
                            source = Some(s.file.clone());
                        }
                        None if pdir.is_some() => miss(format!("The script {what} is no longer in this project")),
                        None => need_project(&mut miss),
                    }
                } else if let Some(key) = reference.strip_prefix("saved:") {
                    let found = ctx.saved.iter().find(|(g, t, _)| format!("{g}/{t}") == key || t == key);
                    // A title can hold a "/" itself ("Ahead / behind upstream"), so the found entry names it.
                    what = match found {
                        Some((_, t, _)) => t.clone(),
                        None => key.split_once('/').map(|(_, t)| t).unwrap_or(key).to_string(),
                    };
                    match found {
                        Some((_, _, c)) if c.contains('<') && c.contains('>') => miss(format!("The saved command “{what}” has a blank to fill in, so it cannot run by itself")),
                        Some((_, _, c)) => {
                            text = Some(c.clone());
                            body = Some(c.clone());
                            source = Some("commands.json".into());
                            source_path = Some(ctx.env.dir.join("commands.json").to_string_lossy().to_string());
                        }
                        None => miss(format!("The saved command “{what}” is no longer in commands.json")),
                    }
                } else {
                    miss("This command is not one of the project's scripts or a saved command".into());
                }
            }
            if is_server {
                target = what.clone();
            } else if let Some(d) = &dir {
                target = util::tilde(d);
            }
            label = if is_server { format!("Start {what}{in_project}") } else if what.is_empty() { format!("Terminal{in_project}") } else { format!("Terminal{in_project}: {what}") };
            if let Some(d) = &dir {
                let quoted = util::shell_quote(&d.to_string_lossy());
                command = match &text {
                    Some(c) => format!("cd {quoted} && {c}"),
                    None => format!("cd {quoted}"),
                };
                cwd = Some(util::tilde(d));
                if dir_ok {
                    let tab = match (&pname, what.is_empty()) {
                        (Some(n), false) => format!("{n} · {what}"),
                        (Some(n), true) => n.clone(),
                        (None, _) => name_of(&d.to_string_lossy()),
                    };
                    runs = text.as_deref().map(|t| Runs::new(t, body.as_deref()));
                    act = Act::Terminal { dir: d.clone(), command: text, label: tab };
                }
            }
        }
        "session" => {
            need_project(&mut miss);
            let setup = it.setup.as_deref().filter(|s| !s.is_empty()).map(|name| (name, ctx.setups.iter().find(|s| s.name == name || s.id == name)));
            if let Some((name, None)) = setup {
                miss(format!("The setup “{name}” is no longer in setups.json"));
            }
            let setup = setup.and_then(|(_, s)| s);
            // A setup is made for one agent tool, so it decides which one starts.
            let wanted = match setup.and_then(|s| s.runtime_name()) {
                Some(name) => name.to_string(),
                None if it.target.trim().is_empty() => "Claude Code".to_string(),
                None => it.target.clone(),
            };
            let runtime = ctx.runtimes.iter().find(|(n, _)| n.eq_ignore_ascii_case(&wanted));
            let resume = it.mode.as_deref() != Some("new");
            target = format!("{wanted}, {}", if resume { "resume last" } else { "new" });
            label = format!("{} {wanted}{in_project}", if resume { "Resume" } else { "New" });
            match runtime {
                None => miss(format!("{wanted} is not one of the agent tools in settings")),
                Some((_, base)) => {
                    let tool = base.split_whitespace().next().unwrap_or("");
                    let installed = if tool.starts_with('/') { Path::new(tool).is_file() } else { util::has_tool(tool) };
                    if !installed {
                        miss(format!("{wanted} is not installed (no {tool} command)"));
                    }
                    let extra: Vec<String> = space.projects.iter().chain(space.folders.iter()).filter(|f| Some(f.as_str()) != project.as_deref()).cloned().collect();
                    let line = session_command(base, resume, &extra, setup);
                    if let Some(p) = pdir {
                        command = format!("cd {} && {line}", util::shell_quote(p));
                        cwd = Some(util::tilde(Path::new(p)));
                        if installed {
                            act = Act::Terminal { dir: PathBuf::from(p), command: Some(line), label: format!("{} · {wanted}", name_of(p)) };
                        }
                    }
                }
            }
        }
        "app" => {
            let app = ctx.app(&it.target).cloned();
            label = app.clone().unwrap_or_else(|| it.target.clone());
            if app.is_none() {
                miss(format!("The app {} is not installed", it.target));
            }
            let mut opens: Option<String> = None;
            if let Some(o) = it.opens.as_deref().map(str::trim).filter(|o| !o.is_empty()) {
                if o.contains("://") {
                    if system::is_web_address(o) { opens = Some(o.to_string()) } else { miss(format!("{o} is not a web address")) }
                } else {
                    match item_path(o, pdir) {
                        Some(p) if p.exists() && !runs_when_opened(&p) => opens = Some(p.to_string_lossy().to_string()),
                        Some(p) if p.exists() => miss(format!("{} is a program, not a document", util::tilde(&p))),
                        Some(p) => miss(format!("{} is missing", util::tilde(&p))),
                        None => need_project(&mut miss),
                    }
                }
                if let Some(o) = &opens {
                    label = format!("{label}: {}", if o.contains("://") { o.clone() } else { name_of(o) });
                }
            }
            command = open_line(opens.as_deref(), Some(app.as_deref().unwrap_or(&it.target)));
            if app.is_some() {
                act = Act::Open { target: opens, app };
            }
        }
        "url" | "file" | "folder" => {
            let with = it.app.as_deref().filter(|a| !a.is_empty());
            let app = with.and_then(|a| ctx.app(a).cloned());
            if let (Some(a), None) = (with, &app) {
                miss(format!("The app {a} is not installed"));
            }
            let mut resolved: Option<String> = None;
            label = it.target.clone();
            if it.kind == "url" {
                label = it.target.trim_start_matches("https://").trim_start_matches("http://").to_string();
                if system::is_web_address(&it.target) { resolved = Some(it.target.clone()) } else { miss("This is not a web address (it must start with http:// or https://)".into()) }
            } else {
                match item_path(&it.target, pdir) {
                    None => need_project(&mut miss),
                    Some(p) => {
                        target = util::tilde(&p);
                        label = if it.kind == "folder" { format!("Folder {}", name_of(&p.to_string_lossy())) } else { name_of(&p.to_string_lossy()) };
                        let right_kind = if it.kind == "folder" { p.is_dir() } else { p.is_file() };
                        if !p.exists() {
                            miss(format!("{} is missing", util::tilde(&p)));
                        } else if !right_kind {
                            miss(format!("{} is not a {}", util::tilde(&p), if it.kind == "folder" { "folder" } else { "file" }));
                        } else if runs_when_opened(&p) {
                            miss(format!("{} is a program, not a document", util::tilde(&p)));
                        } else {
                            resolved = Some(p.to_string_lossy().to_string());
                        }
                    }
                }
            }
            command = open_line(Some(resolved.as_deref().unwrap_or(&target)), app.as_deref().or(with));
            if resolved.is_some() && (with.is_none() || app.is_some()) {
                act = Act::Open { target: resolved, app };
            }
        }
        other => {
            label = other.to_string();
            miss(format!("MacBolt does not know how to open a “{other}”"));
        }
    }
    if problem.is_none() && matches!(act, Act::Nothing) {
        problem = Some("This cannot be opened as it is".into());
    }
    let ready = problem.is_none();
    Step {
        id: it.id.clone(),
        on: it.on,
        kind: it.kind.clone(),
        label,
        target,
        project,
        project_name: pname,
        desktop: it.desktop,
        position: it.position.clone(),
        delay: it.delay,
        state: if !ready { "missing" } else if it.on { "ready" } else { "off" }.into(),
        ready,
        problem,
        command,
        cwd,
        source,
        source_path,
        running_pid: None,
        act: if ready { act } else { Act::Nothing },
        runs: if ready { runs } else { None },
    }
}

fn desktops_of(space: &Space) -> Vec<i64> {
    let mut d: Vec<i64> = space.items.iter().filter(|i| i.on).map(|i| i.desktop).collect();
    d.sort();
    d.dedup();
    d
}

// ---------- Reading ----------

fn last_opened(store: &Store) -> HashMap<&str, (&str, usize)> {
    let mut out: HashMap<&str, (&str, usize)> = HashMap::new();
    for o in &store.opened {
        let e = out.entry(o.id.as_str()).or_insert((o.at.as_str(), 0));
        if o.at.as_str() > e.0 {
            e.0 = o.at.as_str();
        }
        e.1 += 1;
    }
    out
}

fn list(env: &Env, args: &Value) -> Result<Value> {
    let running: Vec<Proc> = if env.live { system::running(&env.agent_tools()) } else { vec![] };
    list_with(env, args, &running)
}

fn list_with(env: &Env, _args: &Value, running: &[Proc]) -> Result<Value> {
    // A broken spaces.json is a state to show, not a reason to hide every project's default space.
    let (store, broken) = env.load_or_default();
    let ctx = Ctx::new(env);
    let opened = last_opened(&store);
    let mut rows: Vec<Value> = all_spaces(env, &store)
        .par_iter()
        .map(|l| {
            let s = &l.space;
            let on: Vec<Step> = s.items.iter().filter(|i| i.on).map(|i| resolve(&ctx, s, i)).collect();
            let missing = on.iter().filter(|x| !x.ready).count();
            let live: Vec<&Proc> = running.iter().filter(|p| s.projects.iter().any(|f| system::inside(&p.cwd, f))).collect();
            let seen = opened.get(s.id.as_str());
            json!({
                "id": s.id,
                "name": s.name,
                "kind": s.kind,
                "saved": l.saved,
                "source": l.source,
                "projects": s.projects,
                "projectNames": s.projects.iter().map(|p| name_of(p)).collect::<Vec<_>>(),
                "project": s.projects.first(),
                "worktree": s.kind == "project" && s.projects.first().map(|p| Path::new(p).join(".git").is_file()).unwrap_or(false),
                "items": on.len(),
                "itemsTotal": s.items.len(),
                "missing": missing,
                "firstProblem": on.iter().find_map(|x| x.problem.clone()),
                "desktops": desktops_of(s),
                "folders": s.projects.len() + s.folders.len(),
                "signins": s.signins,
                "running": live.len(),
                "ports": live.iter().flat_map(|p| p.ports.iter().copied()).collect::<Vec<u16>>(),
                // The same programs with their pids, so a port on the screen can lead to its process.
                "processes": live.iter().map(|p| json!({ "pid": p.pid, "command": p.command, "kind": p.kind, "ports": p.ports })).collect::<Vec<_>>(),
                "lastOpened": seen.map(|x| x.0),
                "opens": seen.map(|x| x.1).unwrap_or(0),
            })
        })
        .collect();
    // Named spaces first, then what was opened most recently, then what is running, then by name.
    rows.sort_by(|a, b| {
        let key = |v: &Value| (v["kind"] != "custom", std::cmp::Reverse(v["lastOpened"].as_str().unwrap_or("").to_string()), std::cmp::Reverse(v["running"].as_u64().unwrap_or(0)), v["name"].as_str().unwrap_or("").to_lowercase());
        key(a).cmp(&key(b))
    });
    Ok(json!({
        "available": broken.is_none(),
        "reason": broken.as_ref().map(|e| format!("Saved spaces could not be read: {e}")),
        "fix": broken.as_ref().map(|_| format!("Repair or remove {}", util::tilde(&env.store_file()))),
        "file": util::tilde(&env.store_file()),
        "saved": store.spaces.len(),
        "spaces": rows,
    }))
}

/// Every opening of every space from MacBolt, newest first: the rows behind the counts on the list.
fn openings(env: &Env, args: &Value) -> Result<Value> {
    let (store, broken) = env.load_or_default();
    let days = util::arg_opt::<i64>(args, "days").unwrap_or(30).clamp(1, 365);
    let since = (chrono::Utc::now() - chrono::Duration::days(days)).to_rfc3339_opts(chrono::SecondsFormat::Secs, true);
    let names: HashMap<&str, &Space> = store.spaces.iter().map(|s| (s.id.as_str(), s)).collect();
    let rows: Vec<Value> = store
        .opened
        .iter()
        .rev()
        .filter(|o| o.at >= since)
        .map(|o| {
            let project = o.id.strip_prefix("project:").map(str::to_string).or_else(|| names.get(o.id.as_str()).and_then(|s| s.projects.first().cloned()));
            let mut v = serde_json::to_value(o).unwrap_or(Value::Null);
            v["project"] = json!(project);
            v["projectName"] = json!(project.as_deref().map(name_of));
            // A deleted named space has no page any more; its openings stay, with nowhere to go.
            let exists = names.contains_key(o.id.as_str()) || o.id.strip_prefix("project:").is_some_and(|p| env.knows(p));
            v["to"] = if exists { json!(format!("/spaces/{}", enc(&o.id))) } else { Value::Null };
            v["deleted"] = json!(!exists);
            v
        })
        .collect();
    Ok(json!({
        "available": broken.is_none(),
        "reason": broken.as_ref().map(|e| format!("Saved spaces could not be read: {e}")),
        "fix": broken.as_ref().map(|_| format!("Repair or remove {}", util::tilde(&env.store_file()))),
        "file": util::tilde(&env.store_file()),
        "days": days,
        "openings": rows,
    }))
}

fn opens_by_day(opened: &[&Opened], days: i64) -> Vec<Value> {
    let today = chrono::Local::now().date_naive();
    let mut by: BTreeMap<String, (u64, u64)> = BTreeMap::new();
    for o in opened {
        if let Ok(at) = chrono::DateTime::parse_from_rfc3339(&o.at) {
            let day = at.with_timezone(&chrono::Local).date_naive().to_string();
            let e = by.entry(day).or_default();
            if o.failed > 0 { e.1 += 1 } else { e.0 += 1 }
        }
    }
    (0..days)
        .rev()
        .map(|back| {
            let day = (today - chrono::Duration::days(back)).to_string();
            let (ok, failed) = by.get(&day).copied().unwrap_or((0, 0));
            json!({ "day": day, "opened": ok, "withProblems": failed })
        })
        .collect()
}

fn get(env: &Env, args: &Value) -> Result<Value> {
    let running: Vec<Proc> = if env.live { system::running(&env.agent_tools()) } else { vec![] };
    get_with(env, args, &running)
}

fn get_with(env: &Env, args: &Value, running: &[Proc]) -> Result<Value> {
    let id: String = util::arg(args, "id")?;
    // A broken spaces.json still lets a project's default space be seen; saving or opening it says what to repair.
    let (store, broken) = env.load_or_default();
    let loaded = find_space(env, &store, &id).map_err(|e| match &broken {
        Some(why) => anyhow!("{e}. Saved spaces could not be read ({why}), so only project spaces can be shown."),
        None => e,
    })?;
    let s = &loaded.space;
    let ctx = Ctx::new(env);
    let mut steps: Vec<Step> = s.items.iter().map(|i| resolve(&ctx, s, i)).collect();
    let wants_signins = env.live && !s.signins.is_empty();
    let (desk, (signed, signins_cached_at)) = rayon::join(
        || if env.live { system::desktops() } else { Desktops::default() },
        || if wants_signins { signin_states(false) } else { (vec![], None) },
    );
    let up: Vec<Option<u32>> = already_up(&steps, running).iter().map(|p| p.map(|p| p.pid)).collect();
    for (x, pid) in steps.iter_mut().zip(up) {
        x.running_pid = pid;
    }
    let mut n = 0;
    let plan: Vec<Value> = steps
        .iter()
        .filter(|x| x.on)
        .map(|x| {
            n += 1;
            let mut v = serde_json::to_value(x).unwrap_or(Value::Null);
            v["step"] = json!(n);
            v["desktopNote"] = json!(if x.desktop > 0 && env.live { desk.blocked(x.desktop) } else { None });
            v
        })
        .collect();
    let access: Vec<Value> = s
        .projects
        .iter()
        .map(|p| (p, "project"))
        .chain(s.folders.iter().map(|f| (f, "folder")))
        .map(|(f, kind)| json!({ "folder": f, "shown": util::tilde(Path::new(f)), "kind": kind, "exists": Path::new(f).is_dir(), "known": kind == "folder" || env.knows(f) }))
        .collect();
    let live: Vec<Value> = running
        .iter()
        .filter_map(|p| {
            let project = s.projects.iter().find(|f| system::inside(&p.cwd, f))?;
            let mut v = serde_json::to_value(p).ok()?;
            v["project"] = json!(project);
            v["projectName"] = json!(name_of(project));
            v["cwd"] = json!(util::tilde(Path::new(&p.cwd)));
            Some(v)
        })
        .collect();
    let mine: Vec<&Opened> = store.opened.iter().filter(|o| o.id == s.id).collect();
    let history: Vec<&Opened> = mine.iter().rev().take(30).copied().collect();
    let signins: Vec<Value> = s
        .signins
        .iter()
        .map(|name| match signed.iter().find(|x| &x.name == name) {
            Some(x) => serde_json::to_value(x).unwrap_or(Value::Null),
            None => json!({ "name": name, "label": system::signin_label(name), "state": "unknown", "account": null, "check": "", "fix": null }),
        })
        .collect();
    Ok(json!({
        "available": broken.is_none(),
        "reason": broken.as_ref().map(|e| format!("Saved spaces could not be read: {e}")),
        "fix": broken.as_ref().map(|_| format!("Repair or remove {}", util::tilde(&env.store_file()))),
        "space": s,
        "saved": loaded.saved,
        "source": loaded.source,
        "file": util::tilde(&env.dir.join(if loaded.source.is_empty() { "spaces.json" } else { loaded.source })),
        "projectNames": s.projects.iter().map(|p| name_of(p)).collect::<Vec<_>>(),
        "items": steps,
        "plan": plan,
        "access": access,
        "signins": signins,
        "signinsCachedAt": signins_cached_at,
        "running": live,
        "desktops": desk,
        "desktopsSource": "defaults export com.apple.spaces · defaults export com.apple.symbolichotkeys",
        "terminalApp": util::terminal_app(),
        "settingsFile": util::tilde(&env.dir.join("settings.json")),
        "storeExists": env.store_file().exists(),
        "lastOpened": mine.last().map(|o| o.at.clone()),
        "opens": mine.len(),
        "history": history,
        "opensByDay": opens_by_day(&mine, 14),
    }))
}

/// Everything the editor's pickers offer: projects, their scripts, saved commands, setups, agent tools, apps.
fn options(env: &Env, args: &Value) -> Result<Value> {
    let wanted: Vec<String> = util::arg_opt(args, "projects").unwrap_or_default();
    let ctx = Ctx::new(env);
    let mut scripts_of = serde_json::Map::new();
    for p in wanted.iter().filter(|p| env.knows(p)) {
        scripts_of.insert(p.clone(), serde_json::to_value(scripts::discover(Path::new(p)))?);
    }
    let runtimes: Vec<Value> = ctx
        .runtimes
        .iter()
        .map(|(name, command)| {
            let tool = command.split_whitespace().next().unwrap_or("");
            json!({ "name": name, "command": command, "installed": if tool.starts_with('/') { Path::new(tool).is_file() } else { util::has_tool(tool) } })
        })
        .collect();
    Ok(json!({
        "projects": env.repos.iter().map(|r| json!({ "project": r.to_string_lossy(), "projectName": name_of(&r.to_string_lossy()), "shown": util::tilde(r) })).collect::<Vec<_>>(),
        "scripts": scripts_of,
        "savedCommands": ctx.saved.iter().map(|(g, t, c)| json!({ "id": format!("{g}/{t}"), "group": g, "title": t, "command": c, "runnable": !(c.contains('<') && c.contains('>')) })).collect::<Vec<_>>(),
        "setups": ctx.setups,
        "setupsFile": util::tilde(&env.dir.join("setups.json")),
        "runtimes": runtimes,
        "apps": env.apps,
        "editor": system::editor(&env.apps, &env.settings),
        "terminalApp": util::terminal_app(),
        "signins": system::SIGNINS.iter().map(|n| json!({ "name": n, "label": system::signin_label(n) })).collect::<Vec<_>>(),
        "desktops": if env.live { system::desktops() } else { Desktops::default() },
        "kinds": KINDS,
    }))
}

const SIGNINS_CACHE: &str = "spaces-signins";

/// The sign-in states, from the five-minute disk cache when it is fresh, else checked now (gh, vercel and
/// supabase each run with a short timeout; supabase reaches the network). A check that did not finish for
/// some tool is not cached, so the next read tries again. Returns when the cached copy was read.
fn signin_states(fresh: bool) -> (Vec<system::Signin>, Option<String>) {
    if !fresh {
        if let Some(cached) = super::connections::cache_read(SIGNINS_CACHE, super::connections::CACHE_SECS) {
            let at = cached["cachedAt"].as_str().map(str::to_string);
            if let Ok(list) = serde_json::from_value::<Vec<system::Signin>>(cached["signins"].clone()) {
                return (list, at);
            }
        }
    }
    let list = system::signins(fresh);
    keep_signins(&list);
    (list, None)
}

/// Caches a check only when it is settled, as Accounts does: every tool answered and none is signed out.
/// Otherwise the cache goes, so an older copy cannot come back and undo what this check found, and a
/// sign-in finished in a terminal shows on the next read rather than five minutes later.
fn keep_signins(list: &[system::Signin]) {
    if list.iter().any(|s| s.state == "unknown" || s.state == "signedOut") {
        super::connections::cache_clear(SIGNINS_CACHE);
    } else {
        super::connections::cache_write(SIGNINS_CACHE, &json!({ "signins": list }));
    }
}

/// What a fresh check found, for the toast: which tools answered and which did not.
fn signins_outcome(list: &[system::Signin]) -> (bool, String) {
    let names = |pick: &dyn Fn(&system::Signin) -> bool| -> String {
        let picked: Vec<&str> = list.iter().filter(|s| pick(s)).map(|s| s.label.as_str()).collect();
        match picked.split_last() {
            None => String::new(),
            Some((last, [])) => last.to_string(),
            Some((last, rest)) => format!("{} and {last}", rest.join(", ")),
        }
    };
    let answered = names(&|s| s.state != "unknown");
    let silent = names(&|s| s.state == "unknown");
    match (answered.is_empty(), silent.is_empty()) {
        (_, true) => (true, format!("Checked {answered}")),
        (true, false) => (false, format!("{silent} did not answer in time, so the sign-ins are not known")),
        (false, false) => (false, format!("{silent} did not answer in time; checked {answered}")),
    }
}

/// Live sign-in states for gh, vercel and supabase. `{"refresh": true}` (or `fresh`) checks again now and
/// says what answered, so the button that asked can report honestly.
fn signins(args: &Value) -> Result<Value> {
    let fresh = util::arg_opt::<bool>(args, "fresh").unwrap_or(false) || util::arg_opt::<bool>(args, "refresh").unwrap_or(false);
    let (list, cached_at) = signin_states(fresh);
    let mut out = json!({ "signins": list, "cachedAt": cached_at });
    if fresh {
        let (ok, message) = signins_outcome(&list);
        out["done"] = json!(true);
        out["ok"] = json!(ok);
        out["message"] = json!(message);
    }
    Ok(out)
}

// ---------- Changing ----------

/// Checks a space that arrived from the page and puts it in the shape that is stored.
fn clean(env: &Env, store: &Store, raw: Space) -> Result<Space> {
    let name = raw.name.trim().to_string();
    if name.is_empty() {
        bail!("Give the space a name");
    }
    if name.chars().count() > 80 {
        bail!("The name is longer than 80 characters");
    }
    let mut projects: Vec<String> = Vec::new();
    for p in &raw.projects {
        if !env.knows(p) {
            bail!("{p} is not one of your projects");
        }
        if !projects.contains(p) {
            projects.push(p.clone());
        }
    }
    if projects.is_empty() {
        bail!("Pick at least one project for the space");
    }
    let existing = store.spaces.iter().find(|s| s.id == raw.id);
    let (id, kind) = if let Some(path) = raw.id.strip_prefix("project:") {
        if projects.first().map(String::as_str) != Some(path) {
            bail!("The default space of {} must keep that project first", name_of(path));
        }
        (raw.id.clone(), "project")
    } else if raw.id.is_empty() || raw.id == "new" {
        (fresh_id(store, &name), "custom")
    } else if existing.is_some() {
        (raw.id.clone(), "custom")
    } else {
        bail!("There is no space with the id {}", raw.id)
    };
    if store.spaces.iter().any(|s| s.id != id && s.kind == "custom" && kind == "custom" && s.name.eq_ignore_ascii_case(&name)) {
        bail!("Another space is already called {name}");
    }
    if raw.items.len() > 60 {
        bail!("A space can open at most 60 things");
    }
    let mut seen = HashSet::new();
    let mut items = Vec::new();
    for (i, mut it) in raw.items.into_iter().enumerate() {
        if !KINDS.contains(&it.kind.as_str()) {
            bail!("Item {} has an unknown kind: {}", i + 1, it.kind);
        }
        it.target = it.target.trim().to_string();
        if it.target.len() > 2000 || it.target.starts_with('-') || it.target.contains('\n') {
            bail!("Item {} has a target that cannot be used", i + 1);
        }
        match it.kind.as_str() {
            "url" if !system::is_web_address(&it.target) => bail!("Item {}: {} is not a web address (it must start with http:// or https://)", i + 1, it.target),
            "app" | "server" | "url" | "file" | "folder" if it.target.is_empty() => bail!("Item {} needs a target", i + 1),
            _ => {}
        }
        if let Some(p) = &it.project {
            if !projects.contains(p) {
                bail!("Item {} belongs to a project that is not in this space", i + 1);
            }
        }
        let text = |v: Option<String>, what: &str| -> Result<Option<String>> {
            let v = v.map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
            if v.as_deref().map(|s| s.len() > 2000 || s.starts_with('-') || s.contains('\n')).unwrap_or(false) {
                bail!("Item {}: the {what} cannot be used", i + 1);
            }
            Ok(v)
        };
        it.command = text(it.command, "command")?;
        if let Some(c) = &it.command {
            if it.kind != "terminal" || !(c.starts_with("script:") || c.starts_with("saved:")) {
                bail!("Item {}: a command must be one of the project's scripts or a saved command", i + 1);
            }
        }
        it.setup = text(it.setup, "setup")?;
        it.opens = text(it.opens, "thing to open")?;
        it.app = text(it.app, "app")?;
        it.mode = if it.kind == "session" { Some(if it.mode.as_deref() == Some("new") { "new" } else { "resume" }.to_string()) } else { None };
        it.desktop = it.desktop.clamp(0, 16);
        it.delay = it.delay.min(60);
        it.position = it.position.trim().chars().take(40).collect();
        let ok_id = !it.id.is_empty() && it.id.len() <= 40 && it.id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_');
        if !ok_id || seen.contains(&it.id) {
            it.id = (1..).map(|n| format!("{}-{n}", it.kind)).find(|c| !seen.contains(c)).unwrap();
        }
        seen.insert(it.id.clone());
        items.push(it);
    }
    let mut folders = Vec::new();
    for f in &raw.folders {
        let path = util::expand(f.trim());
        if !path.is_absolute() || !path.is_dir() {
            bail!("{f} is not a folder on this Mac");
        }
        let real = path.canonicalize()?;
        if !real.starts_with(util::home()) && !env.repos.iter().any(|r| real.starts_with(r)) || real == util::home() {
            bail!("{f} must be a folder inside your home folder, not all of it");
        }
        let text = path.to_string_lossy().to_string();
        if !folders.contains(&text) && !projects.contains(&text) {
            folders.push(text);
        }
    }
    let mut signins: Vec<String> = Vec::new();
    for s in &raw.signins {
        if !system::SIGNINS.contains(&s.as_str()) {
            bail!("{s} is not a sign-in MacBolt can check");
        }
        if !signins.contains(s) {
            signins.push(s.clone());
        }
    }
    let stamp = now();
    Ok(Space { id, name, kind: kind.into(), projects, items, folders, signins, created: existing.and_then(|e| e.created.clone()).or_else(|| Some(stamp.clone())), updated: Some(stamp) })
}

fn put(store: &mut Store, space: Space) {
    match store.spaces.iter_mut().find(|s| s.id == space.id) {
        Some(slot) => *slot = space,
        None => store.spaces.push(space),
    }
}

fn file_preview(env: &Env, effect: String, destructive: bool) -> Preview {
    let file = util::tilde(&env.store_file());
    Preview { effect, command: format!("write {file}"), cwd: None, destructive }
}

fn finished(message: &str, id: &str) -> Value {
    let mut v = util::done(message, None);
    v["id"] = json!(id);
    v
}

fn save(env: &Env, args: &Value) -> Result<Value> {
    let raw: Space = util::arg(args, "space")?;
    let mut store = env.load_for_change()?;
    let space = clean(env, &store, raw)?;
    let on = space.items.iter().filter(|i| i.on).count();
    let preview = file_preview(env, format!("Saves the space {} ({} of {} items switched on, {} projects).", space.name, on, space.items.len(), space.projects.len()), false);
    if let Some(mut v) = util::guard(args, &preview) {
        v["id"] = json!(space.id);
        return Ok(v);
    }
    let (id, name) = (space.id.clone(), space.name.clone());
    put(&mut store, space);
    env.write(&store)?;
    Ok(finished(&format!("Saved {name}"), &id))
}

fn delete(env: &Env, args: &Value) -> Result<Value> {
    let id: String = util::arg(args, "id")?;
    let mut store = env.load_for_change()?;
    let Some(space) = store.spaces.iter().find(|s| s.id == id).cloned() else {
        bail!("There is no saved space with the id {id}. A project's default space has nothing to delete.")
    };
    let effect = if space.kind == "project" {
        format!("Deletes what was saved for {} ({} items). The project goes back to its default space.", space.name, space.items.len())
    } else {
        format!("Deletes the space {} ({} items, {} projects). The projects themselves are not touched.", space.name, space.items.len(), space.projects.len())
    };
    let mut preview = file_preview(env, effect, true);
    preview.command = format!("remove “{}” from {}", space.name, util::tilde(&env.store_file()));
    if let Some(v) = util::guard(args, &preview) {
        return Ok(v);
    }
    store.spaces.retain(|s| s.id != id);
    env.write(&store)?;
    Ok(finished(&format!("Deleted {}", space.name), &id))
}

/// The name of the `n`th copy ("<base> copy", then "<base> copy 2"). A made-up name has its base cut so the
/// whole keeps to the 80 characters a name may have; a name that was asked for (no tag) is left whole, so
/// one that is too long is refused rather than cut.
fn copy_name(base: &str, tag: &str, n: usize) -> String {
    let suffix = if n <= 1 { tag.to_string() } else { format!("{tag} {n}") };
    if tag.is_empty() {
        return format!("{base}{suffix}");
    }
    let room = 80usize.saturating_sub(suffix.chars().count());
    let cut: String = base.chars().take(room).collect();
    format!("{}{suffix}", cut.trim_end())
}

fn duplicate(env: &Env, args: &Value) -> Result<Value> {
    let id: String = util::arg(args, "id")?;
    let mut store = env.load_for_change()?;
    let mut space = find_space(env, &store, &id)?.space;
    let wanted: Option<String> = util::arg_opt(args, "name");
    let (base, tag) = match wanted.map(|n| n.trim().to_string()).filter(|n| !n.is_empty()) {
        Some(n) => (n, ""),
        None => (space.name.clone(), " copy"),
    };
    let taken = |n: &str| store.spaces.iter().any(|s| s.kind == "custom" && s.name.eq_ignore_ascii_case(n));
    let name = (1..).map(|n| copy_name(&base, tag, n)).find(|n| !taken(n)).unwrap();
    space.id = "new".into();
    space.name = name;
    let copy = clean(env, &store, space)?;
    let preview = file_preview(env, format!("Adds the space {} as a copy ({} items).", copy.name, copy.items.len()), false);
    if let Some(mut v) = util::guard(args, &preview) {
        v["id"] = json!(copy.id);
        return Ok(v);
    }
    let (new_id, name) = (copy.id.clone(), copy.name.clone());
    put(&mut store, copy);
    env.write(&store)?;
    Ok(finished(&format!("Added {name}"), &new_id))
}

fn rename(env: &Env, args: &Value) -> Result<Value> {
    let id: String = util::arg(args, "id")?;
    let name: String = util::arg(args, "name")?;
    let mut store = env.load_for_change()?;
    let mut space = find_space(env, &store, &id)?.space;
    let old = space.name.clone();
    space.name = name;
    let renamed = clean(env, &store, space)?;
    let preview = file_preview(env, format!("Renames the space {old} to {}.", renamed.name), false);
    if let Some(v) = util::guard(args, &preview) {
        return Ok(v);
    }
    let name = renamed.name.clone();
    put(&mut store, renamed);
    env.write(&store)?;
    Ok(finished(&format!("Renamed to {name}"), &id))
}

/// Makes a space from what is running now for one project: its default items, a page per listening port,
/// the server script when a server is up, and a resumed session per agent that is running there.
fn capture(env: &Env, args: &Value) -> Result<Value> {
    let name: String = util::arg(args, "name")?;
    let project: String = util::arg(args, "project")?;
    if !env.knows(&project) {
        bail!("{project} is not one of your projects");
    }
    let mut store = env.load_for_change()?;
    let running: Vec<Proc> = if env.live { system::running(&env.agent_tools()) } else { vec![] };
    let plans = env.plans();
    let mut space = default_space(env, &project, plans.get(&project));
    let mine: Vec<&Proc> = running.iter().filter(|p| system::inside(&p.cwd, &project)).collect();
    let mut ports: Vec<u16> = mine.iter().filter(|p| p.kind == "server").flat_map(|p| p.ports.iter().copied()).collect();
    ports.sort();
    ports.dedup();
    if !ports.is_empty() {
        if let Some(server) = space.items.iter_mut().find(|i| i.kind == "server") {
            server.on = true;
        }
    }
    for port in ports.iter().take(8) {
        let mut page = item(&format!("port-{port}"), true, "url", &format!("http://localhost:{port}"), &project, 0);
        page.delay = 2;
        space.items.push(page);
    }
    let runtimes = system::runtimes(&env.settings);
    let mut agents: Vec<&str> = mine.iter().filter(|p| p.kind == "agent").map(|p| p.command.as_str()).collect();
    agents.sort();
    agents.dedup();
    if !agents.is_empty() {
        space.items.retain(|i| i.kind != "session");
        for tool in &agents {
            if let Some((runtime, _)) = runtimes.iter().find(|(_, c)| c.split_whitespace().next().map(|t| t.rsplit('/').next().unwrap_or(t)) == Some(*tool)) {
                let mut s = item(&format!("session-{tool}"), true, "session", runtime, &project, 0);
                s.mode = Some("resume".into());
                space.items.push(s);
            }
        }
    }
    space.id = "new".into();
    space.name = name;
    let made = clean(env, &store, space)?;
    let on = made.items.iter().filter(|i| i.on).count();
    let preview = file_preview(env, format!("Adds the space {} from what is running in {} now: {} items switched on, {} ports, {} agents.", made.name, name_of(&project), on, ports.len(), agents.len()), false);
    if let Some(mut v) = util::guard(args, &preview) {
        v["id"] = json!(made.id);
        return Ok(v);
    }
    let (id, name) = (made.id.clone(), made.name.clone());
    put(&mut store, made);
    env.write(&store)?;
    Ok(finished(&format!("Added {name}"), &id))
}

// ---------- Opening ----------

/// For each step, the live program it would start again, when it is already up: the server this very
/// script started (see `Runs::matches_at`), or an agent session of the same tool in the step's project.
/// Another listener in the project is not a match: a storybook does not stand in for the dev server, so
/// the step starts. A live program is claimed by one step at most, the surest sign first, so two steps
/// that run the same program do not both point at one process. Pages, folders, documents and plain
/// terminals can open twice.
fn already_up<'a>(steps: &[Step], running: &'a [Proc]) -> Vec<Option<&'a Proc>> {
    let mut out: Vec<Option<&'a Proc>> = vec![None; steps.len()];
    let mut claimed: HashSet<u32> = HashSet::new();
    for sign in 0..3u8 {
        for (i, x) in steps.iter().enumerate() {
            if out[i].is_some() || !x.ready {
                continue;
            }
            let Some(project) = x.project.as_deref() else { continue };
            let found = running.iter().filter(|p| !claimed.contains(&p.pid) && system::inside(&p.cwd, project)).find(|p| match x.kind.as_str() {
                "terminal" | "server" => p.kind == "server" && x.runs.as_ref().is_some_and(|r| r.matches_at(sign, p)),
                "session" => sign == 0 && p.kind == "agent" && session_tool(x).is_some_and(|t| t == p.command),
                _ => false,
            });
            if let Some(p) = found {
                claimed.insert(p.pid);
                out[i] = Some(p);
            }
        }
    }
    out
}

/// The agent tool a session step starts: the file name of the first word of its own line (not the `cd`
/// before it, its folders or its prompt), as `session_command` and `Env::agent_tools` name it.
fn session_tool(x: &Step) -> Option<&str> {
    match &x.act {
        Act::Terminal { command: Some(line), .. } => line.split_whitespace().next().map(|t| t.rsplit('/').next().unwrap_or(t)),
        _ => None,
    }
}

fn up_note(p: &Proc) -> String {
    match (p.kind.as_str(), p.ports.first()) {
        ("server", Some(port)) => format!("already running on :{port}"),
        ("server", None) => "already running".to_string(),
        _ => format!("a {} session is already running there", p.command),
    }
}

fn launch(env: &Env, args: &Value) -> Result<Value> {
    let running: Vec<Proc> = if env.live { system::running(&env.agent_tools()) } else { vec![] };
    launch_with(env, args, &running)
}

/// Stops every server and agent running in the space's projects, however they were started, after a preview
/// that names them.
fn stop(env: &Env, args: &Value) -> Result<Value> {
    let running: Vec<Proc> = if env.live { system::running(&env.agent_tools()) } else { vec![] };
    stop_with(env, args, &running)
}

fn stop_with(env: &Env, args: &Value, running: &[Proc]) -> Result<Value> {
    let id: String = util::arg(args, "id")?;
    let (store, _) = env.load_or_default();
    let loaded = find_space(env, &store, &id)?;
    let s = &loaded.space;
    let live: Vec<&Proc> = running.iter().filter(|p| s.projects.iter().any(|f| system::inside(&p.cwd, f))).collect();
    if live.is_empty() {
        bail!("Nothing from {} is running, so there is nothing to stop", s.name);
    }
    let names: Vec<String> = live
        .iter()
        .map(|p| match (p.kind.as_str(), p.ports.first()) {
            ("server", Some(port)) => format!("{} on :{port}", p.command),
            _ => format!("{} in {}", p.command, name_of(&p.cwd)),
        })
        .collect();
    let pids: Vec<String> = live.iter().map(|p| p.pid.to_string()).collect();
    let agents = live.iter().filter(|p| p.kind == "agent").count();
    let preview = Preview {
        effect: format!(
            "Stops {} program{} running in {}: {}.{} Windows, pages and terminals stay open.",
            live.len(),
            if live.len() == 1 { "" } else { "s" },
            s.name,
            names.join(", "),
            if agents > 0 { format!(" {agents} agent session{} end{}; resume them later from Sessions.", if agents == 1 { "" } else { "s" }, if agents == 1 { "s" } else { "" }) } else { String::new() }
        ),
        command: util::shell_line("kill", &[&["-TERM"][..], &pids.iter().map(String::as_str).collect::<Vec<_>>()[..]].concat()),
        cwd: None,
        destructive: true,
    };
    if let Some(v) = util::guard(args, &preview) {
        return Ok(v);
    }
    let mut kill_args = vec!["-TERM"];
    kill_args.extend(pids.iter().map(String::as_str));
    let out = util::run("/bin/kill", &kill_args, None, 5)?;
    let message = if out.ok { format!("Stopped {} for {}", names.join(", "), s.name) } else { format!("Some of {} could not be stopped", s.name) };
    Ok(util::done(&message, Some(&out)))
}

/// What each step that would start now runs, one text per step. The preview answers with this list as `expect`, and
/// confirming compares it: a step is named by its item, its exact command and whether it is one that asks first.
fn starts(steps: &[Step], live: &[Option<&Proc>]) -> Vec<String> {
    steps
        .iter()
        .zip(live)
        .filter(|(x, up)| x.ready && up.is_none())
        .map(|(x, _)| json!([x.id, x.command, is_risky(x)]).to_string())
        .collect()
}

fn is_risky(x: &Step) -> bool {
    matches!(&x.act, Act::Terminal { dir, command: Some(c), .. } if super::projects::command_is_risky(dir, c))
}

/// Refuses a confirmed launch that would start anything its preview did not say it would. Starting less is fine:
/// a server that came up in between is left alone, which is what happens when two spaces share one.
fn check_expected(args: &Value, now: &[String], name: &str) -> Result<()> {
    let expect = match args.get("expect") {
        None | Some(Value::Null) => return Ok(()),
        Some(v) => v.as_array().ok_or_else(|| anyhow!("expect must be the list the preview gave"))?,
    };
    if args["confirm"] == true && now.iter().any(|n| !expect.iter().any(|e| e.as_str() == Some(n.as_str()))) {
        bail!("What opening {name} does has changed since its preview, so nothing was started. Open it again to see what it does now.");
    }
    Ok(())
}

fn launch_with(env: &Env, args: &Value, running: &[Proc]) -> Result<Value> {
    let id: String = util::arg(args, "id")?;
    let only: Option<Vec<String>> = util::arg_opt(args, "only");
    // Read only to find the space: the run below can take minutes (delays, Desktop switches), so the
    // opening is appended to a copy read again just before the write, never to this one.
    let store = env.load_for_change()?;
    let loaded = find_space(env, &store, &id)?;
    drop(store);
    let s = &loaded.space;
    for p in &s.projects {
        if !env.knows(p) {
            bail!("{} is not one of your projects any more, so the space was not opened", util::tilde(Path::new(p)));
        }
    }
    if let Some(ids) = &only {
        if let Some(unknown) = ids.iter().find(|i| !s.items.iter().any(|it| &it.id == *i)) {
            bail!("The space {} has no item {unknown}", s.name);
        }
    }
    let ctx = Ctx::new(env);
    let steps: Vec<Step> = s
        .items
        .iter()
        .filter(|i| match &only {
            Some(ids) => ids.contains(&i.id),
            None => i.on,
        })
        .map(|i| resolve(&ctx, s, i))
        .collect();
    if steps.is_empty() {
        bail!("Nothing to open: every item of {} is switched off", s.name);
    }
    let desk = if env.live && steps.iter().any(|x| x.desktop > 0) { system::desktops() } else { Desktops::default() };
    // The live program each step would start again, matched once and used for the preview and the run.
    let live: Vec<Option<&Proc>> = already_up(&steps, running);

    // The preview: every step with its exact command, and each Desktop switch where one happens.
    let mut lines = Vec::new();
    let mut at = 0i64;
    for (n, x) in steps.iter().enumerate() {
        if x.desktop > 0 && x.desktop != at && x.ready {
            match desk.blocked(x.desktop) {
                None => {
                    lines.push(format!("   {}", system::switch_command(x.desktop)));
                    at = x.desktop;
                }
                Some(why) => lines.push(format!("   # {why}")),
            }
        }
        let wait = if x.delay > 0 { format!("sleep {} && ", x.delay) } else { String::new() };
        match (&x.problem, live[n]) {
            (_, Some(p)) => lines.push(format!("{}. left as it is ({}): {}", n + 1, x.label, up_note(p))),
            (None, None) => lines.push(format!("{}. {wait}{}", n + 1, x.command)),
            (Some(why), None) => lines.push(format!("{}. skipped ({}): {why}", n + 1, x.label)),
        }
    }
    let up = live.iter().filter(|p| p.is_some()).count();
    let ready = steps.iter().filter(|x| x.ready).count() - up;
    let skipped = steps.len() - ready - up;
    // A space runs scripts too, so the same scripts that ask on a project's screen ask here.
    let risky = steps.iter().any(|x| x.ready && is_risky(x));
    let expect = starts(&steps, &live);
    check_expected(args, &expect, &s.name)?;
    let preview = Preview {
        effect: format!(
            "{}Opens {ready} thing{} for {}{} in {}.{}",
            if risky { "One of these may delete, reset or publish something, so read them first. " } else { "" },
            if ready == 1 { "" } else { "s" },
            s.name,
            if only.is_some() { " (only the selected items)" } else { "" },
            util::terminal_app(),
            match (up, skipped) {
                (0, 0) => String::new(),
                (u, 0) => format!(" {u} already running and left as {}.", if u == 1 { "it is" } else { "they are" }),
                (0, k) => format!(" {k} cannot be opened and will be skipped."),
                (u, k) => format!(" {u} already running and left alone; {k} cannot be opened and will be skipped."),
            }
        ),
        command: lines.join("\n"),
        cwd: None,
        destructive: risky,
    };
    if let Some(mut v) = util::guard(args, &preview) {
        v["steps"] = serde_json::to_value(&steps)?;
        v["expect"] = json!(expect);
        return Ok(v);
    }

    let mut results = Vec::new();
    let mut notes: Vec<String> = Vec::new();
    let mut at = 0i64;
    let mut opened_here = false;
    for (x, up) in steps.iter().zip(&live) {
        if !x.ready {
            results.push(json!({ "id": x.id, "label": x.label, "command": x.command, "ok": false, "skipped": true, "message": x.problem }));
            continue;
        }
        if let Some(p) = up {
            // Starting a second copy would fail on the port or double the agent: leave the live one alone.
            results.push(json!({ "id": x.id, "label": x.label, "command": x.command, "ok": true, "skipped": true, "message": format!("Left as it is: {}", up_note(p)) }));
            continue;
        }
        if x.delay > 0 {
            std::thread::sleep(std::time::Duration::from_secs(x.delay.min(60)));
        }
        if x.desktop > 0 && x.desktop != at {
            match desk.blocked(x.desktop) {
                None => {
                    if opened_here {
                        // Let the windows that were just asked for appear before leaving their Desktop.
                        std::thread::sleep(std::time::Duration::from_millis(1500));
                    }
                    if system::switch_to_desktop(x.desktop) {
                        at = x.desktop;
                    } else {
                        notes.push(format!("macOS did not let MacBolt switch to Desktop {} (it needs Accessibility permission), so that part opened on the current Desktop", x.desktop));
                    }
                }
                Some(why) => notes.push(why),
            }
        }
        let outcome = match &x.act {
            Act::Terminal { dir, command, label } => util::open_in_terminal(dir, command.as_deref(), label),
            Act::Open { target: Some(t), app } => util::open_with(t, app.as_deref()),
            Act::Open { target: None, app: Some(a) } => util::run("/usr/bin/open", &["-a", a], None, 15),
            _ => Err(anyhow!("there was nothing to open")),
        };
        opened_here = true;
        results.push(match outcome {
            Ok(o) if o.ok => json!({ "id": x.id, "label": x.label, "command": x.command, "ok": true, "skipped": false, "message": "Opened" }),
            Ok(o) => json!({ "id": x.id, "label": x.label, "command": x.command, "ok": false, "skipped": false, "message": o.stderr.trim() }),
            Err(e) => json!({ "id": x.id, "label": x.label, "command": x.command, "ok": false, "skipped": false, "message": e.to_string() }),
        });
    }
    notes.dedup();
    let failed = results.iter().filter(|r| r["ok"] == false).count();
    let kept: Vec<OpenedStep> = results
        .iter()
        .map(|r| OpenedStep {
            id: r["id"].as_str().unwrap_or("").to_string(),
            label: r["label"].as_str().unwrap_or("").to_string(),
            ok: r["ok"] == true,
            skipped: r["skipped"] == true,
            message: r["message"].as_str().unwrap_or("").to_string(),
        })
        .collect();
    // To the millisecond: two openings in one second would otherwise share the time that keys and selects them.
    let at = chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
    env.record_opening(Opened { id: s.id.clone(), name: s.name.clone(), at, steps: results.len(), failed, partial: only.is_some(), results: kept })?;
    let left = results.iter().filter(|r| r["ok"] == true && r["skipped"] == true).count();
    let mut message = if failed == 0 { format!("Opened {}: {} things", s.name, results.len()) } else { format!("Opened {} of {} things for {}", results.len() - failed, results.len(), s.name) };
    if left > 0 {
        message.push_str(&format!(" ({left} already running)"));
    }
    for note in &notes {
        message.push_str(&format!(". {note}"));
    }
    let problems: Vec<String> = results.iter().filter(|r| r["ok"] == false).map(|r| format!("{}: {}", r["label"].as_str().unwrap_or(""), r["message"].as_str().unwrap_or(""))).collect();
    Ok(json!({
        "done": true,
        "ok": failed < results.len(),
        "message": message,
        "stdout": null,
        "stderr": if problems.is_empty() { Value::Null } else { json!(problems.join("\n")) },
        "steps": results,
        "notes": notes,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A data folder and one project folder, both temporary. Nothing here reads the real ones.
    struct Fixture {
        _data: tempfile::TempDir,
        _work: tempfile::TempDir,
        env: Env,
        project: String,
    }

    fn fixture() -> Fixture {
        let data = tempfile::tempdir().unwrap();
        let work = tempfile::tempdir().unwrap();
        let project = work.path().canonicalize().unwrap().join("jobbing");
        std::fs::create_dir_all(project.join(".git")).unwrap();
        std::fs::write(project.join(".git/config"), "[remote \"origin\"]\n\turl = git@github.com:me/jobbing.git\n").unwrap();
        std::fs::write(project.join("package.json"), r#"{"scripts":{"dev":"vite","build":"tsc"}}"#).unwrap();
        std::fs::write(project.join("README.md"), "hello").unwrap();
        let env = Env { dir: data.path().to_path_buf(), repos: vec![project.clone()], apps: vec!["Zed".into(), "Firefox".into()], settings: json!({}), live: false };
        Fixture { _data: data, _work: work, env, project: project.to_string_lossy().to_string() }
    }

    fn custom(f: &Fixture) -> Space {
        let mut term = item("t", true, "terminal", "", &f.project, 2);
        term.command = Some("script:npm:dev".into());
        Space {
            id: "new".into(),
            name: "Launch week".into(),
            projects: vec![f.project.clone()],
            items: vec![term, item("u", true, "url", "https://github.com/me/jobbing/pulls", &f.project, 0), item("d", false, "file", "README.md", &f.project, 0)],
            signins: vec!["gh".into()],
            ..Default::default()
        }
    }

    #[test]
    fn every_project_has_a_default_space() {
        let f = fixture();
        let out = list(&f.env, &json!({})).unwrap();
        let rows = out["spaces"].as_array().unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0]["id"], project_id(&f.project));
        assert_eq!(rows[0]["name"], "jobbing");
        assert_eq!(rows[0]["kind"], "project");
        assert_eq!(rows[0]["saved"], false);
        assert_eq!(rows[0]["projects"][0], f.project);
        assert_eq!(rows[0]["items"], 2); // the editor and a terminal
        assert_eq!(rows[0]["missing"], 0);
        assert_eq!(rows[0]["signins"][0], "gh");
        assert!(!f.env.store_file().exists(), "reading must not write");
    }

    #[test]
    fn a_broken_file_is_a_state_for_the_list_and_an_error_for_changes() {
        let f = fixture();
        std::fs::write(f.env.store_file(), "{ not json").unwrap();
        let out = list(&f.env, &json!({})).unwrap();
        assert_eq!(out["available"], false);
        assert!(out["reason"].as_str().unwrap().contains("spaces.json"));
        assert_eq!(out["spaces"].as_array().unwrap().len(), 1);
        assert!(save(&f.env, &json!({ "space": custom(&f), "confirm": true })).is_err());
        assert_eq!(std::fs::read_to_string(f.env.store_file()).unwrap(), "{ not json");
    }

    #[test]
    fn swift_plans_are_read_as_spaces_and_left_alone() {
        let f = fixture();
        let plans = json!({ (f.project.clone()): { "desktop": 3, "editor": false, "pullRequests": true, "devScript": "dev", "agent": "Claude Code", "urls": ["http://localhost:3330", "file:///etc/passwd"] } });
        let file = f.env.dir.join("workspaces.json");
        let text = serde_json::to_string(&plans).unwrap();
        std::fs::write(&file, &text).unwrap();
        let out = get(&f.env, &json!({ "id": project_id(&f.project) })).unwrap();
        assert_eq!(out["source"], "workspaces.json");
        assert_eq!(out["saved"], false);
        let items = out["space"]["items"].as_array().unwrap();
        let by = |id: &str| items.iter().find(|i| i["id"] == id).unwrap();
        assert_eq!(by("editor")["on"], false);
        assert_eq!(by("pulls")["on"], true);
        assert_eq!(by("pulls")["target"], "https://github.com/me/jobbing/pulls");
        assert_eq!(by("server")["target"], "npm:dev");
        assert_eq!(by("server")["desktop"], 3);
        assert_eq!(by("session")["on"], true);
        assert_eq!(by("terminal")["on"], false);
        assert_eq!(items.iter().filter(|i| i["id"].as_str().unwrap().starts_with("page-")).count(), 1);
        assert_eq!(std::fs::read_to_string(&file).unwrap(), text);
    }

    #[test]
    fn save_previews_first_and_writes_only_when_confirmed() {
        let f = fixture();
        let out = save(&f.env, &json!({ "space": custom(&f) })).unwrap();
        assert_eq!(out["preview"]["destructive"], false);
        assert!(out["preview"]["command"].as_str().unwrap().contains("spaces.json"));
        assert_eq!(out["id"], "s-launch-week");
        assert!(!f.env.store_file().exists());

        // What a confirmed save does, without depending on BOLT_DRY_RUN being unset in this process.
        let mut store = f.env.load().unwrap();
        let space = clean(&f.env, &store, custom(&f)).unwrap();
        put(&mut store, space);
        f.env.write(&store).unwrap();
        let listed = list(&f.env, &json!({})).unwrap();
        let rows = listed["spaces"].as_array().unwrap();
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0]["name"], "Launch week"); // named spaces come first
        assert_eq!(rows[0]["items"], 2);
        assert_eq!(rows[0]["desktops"], json!([0, 2]));
    }

    #[test]
    fn save_refuses_what_it_cannot_trust() {
        let f = fixture();
        let store = Store::default();
        let bad = |change: &dyn Fn(&mut Space)| {
            let mut s = custom(&f);
            change(&mut s);
            clean(&f.env, &store, s).unwrap_err().to_string()
        };
        assert!(bad(&|s| s.projects = vec!["/etc".into()]).contains("not one of your projects"));
        assert!(bad(&|s| s.name = "  ".into()).contains("name"));
        assert!(bad(&|s| s.items[1].target = "file:///etc/passwd".into()).contains("not a web address"));
        assert!(bad(&|s| s.items[0].command = Some("rm -rf ~".into())).contains("scripts or a saved command"));
        assert!(bad(&|s| s.items[2].target = "-a Calculator".into()).contains("cannot be used"));
        assert!(bad(&|s| s.items[0].kind = "shell".into()).contains("unknown kind"));
        assert!(bad(&|s| s.signins = vec!["aws".into()]).contains("sign-in"));
        assert!(bad(&|s| s.folders = vec!["/".into()]).contains("inside your home folder"));
        assert!(bad(&|s| s.id = "s-nope".into()).contains("no space"));
        let ok = clean(&f.env, &store, { let mut s = custom(&f); s.items[0].id = "u".into(); s.items[0].desktop = 99; s }).unwrap();
        assert_eq!(ok.items[1].id, "url-1"); // a repeated id is replaced
        assert_eq!(ok.items[0].desktop, 16);
        assert_eq!(ok.kind, "custom");
    }

    #[test]
    fn delete_is_destructive_and_waits_for_a_yes() {
        let f = fixture();
        let mut store = f.env.load().unwrap();
        let space = clean(&f.env, &store, custom(&f)).unwrap();
        put(&mut store, space);
        f.env.write(&store).unwrap();
        let before = std::fs::read_to_string(f.env.store_file()).unwrap();
        let out = delete(&f.env, &json!({ "id": "s-launch-week" })).unwrap();
        assert_eq!(out["preview"]["destructive"], true);
        assert!(out["preview"]["effect"].as_str().unwrap().contains("Launch week"));
        assert!(out.get("done").is_none());
        assert_eq!(std::fs::read_to_string(f.env.store_file()).unwrap(), before);
        assert!(delete(&f.env, &json!({ "id": project_id(&f.project) })).is_err());
    }

    #[test]
    fn a_space_that_runs_a_risky_script_asks_first() {
        let f = fixture();
        std::fs::write(Path::new(&f.project).join("package.json"), r#"{"scripts":{"dev":"vite","fresh":"rm -rf dist"}}"#).unwrap();
        let mut store = f.env.load().unwrap();
        let mut space = custom(&f);
        space.items[0].command = Some("script:npm:fresh".into());
        let space = clean(&f.env, &store, space).unwrap();
        put(&mut store, space);
        f.env.write(&store).unwrap();
        let out = launch(&f.env, &json!({ "id": "s-launch-week" })).unwrap();
        assert_eq!(out["preview"]["destructive"], true, "{out}");
        assert!(out["preview"]["effect"].as_str().unwrap().contains("read them first"));
    }

    #[test]
    fn a_confirmed_launch_starts_nothing_its_preview_did_not_show() {
        // Dry run throughout: an accepted confirm answers `dryRun`, so no window ever opens.
        let _lock = util::test_lock();
        std::env::set_var("BOLT_DRY_RUN", "1");
        let f = fixture();
        let save = |raw: Space| {
            let mut store = f.env.load().unwrap();
            let space = clean(&f.env, &store, raw).unwrap();
            put(&mut store, space);
            f.env.write(&store).unwrap();
        };
        save(custom(&f));
        let ask = |expect: &Value| launch(&f.env, &json!({ "id": "s-launch-week", "confirm": true, "expect": expect }));
        let shown = launch(&f.env, &json!({ "id": "s-launch-week" })).unwrap()["expect"].clone();
        assert_eq!(shown.as_array().unwrap().len(), 2);
        let same = ask(&shown);
        // One step fewer is still only what was shown; one step more is not.
        let more = ask(&json!([shown[0]]));
        let odd = ask(&json!("anything"));
        // The same command, whose script now deletes something.
        std::fs::write(Path::new(&f.project).join("package.json"), r#"{"scripts":{"dev":"rm -rf data","build":"tsc"}}"#).unwrap();
        let riskier = ask(&shown);
        std::fs::write(Path::new(&f.project).join("package.json"), r#"{"scripts":{"dev":"vite","build":"tsc"}}"#).unwrap();
        // The same item, pointed at another address.
        let mut moved = custom(&f);
        moved.id = "s-launch-week".into();
        for i in moved.items.iter_mut().filter(|i| i.kind == "url") {
            i.target = "https://example.test/other".into();
        }
        save(moved);
        let moved = ask(&shown);
        let mut fewer = custom(&f);
        fewer.id = "s-launch-week".into();
        fewer.items.truncate(1);
        save(fewer);
        let less = ask(&shown);
        std::env::remove_var("BOLT_DRY_RUN");
        assert_eq!(same.unwrap()["dryRun"], true);
        assert_eq!(less.unwrap()["dryRun"], true);
        for refused in [more, riskier, moved] {
            let err = refused.unwrap_err().to_string();
            assert!(err.contains("changed since its preview"), "{err}");
        }
        assert!(odd.unwrap_err().to_string().contains("expect must be"));
    }

    #[test]
    fn launch_preview_lists_every_step_with_its_exact_command() {
        let f = fixture();
        let mut store = f.env.load().unwrap();
        let space = clean(&f.env, &store, custom(&f)).unwrap();
        put(&mut store, space);
        f.env.write(&store).unwrap();
        let before = std::fs::read_to_string(f.env.store_file()).unwrap();

        let out = launch(&f.env, &json!({ "id": "s-launch-week" })).unwrap();
        let command = out["preview"]["command"].as_str().unwrap();
        let quoted = util::shell_quote(&f.project);
        assert!(command.contains(&format!("1. cd {quoted} && npm run dev")), "{command}");
        assert!(command.contains("2. open https://github.com/me/jobbing/pulls"), "{command}");
        assert!(!command.contains("README"), "items that are off do not open");
        assert_eq!(out["preview"]["destructive"], false);
        assert_eq!(out["steps"].as_array().unwrap().len(), 2);
        assert_eq!(out["steps"][0]["source"], "package.json");
        assert!(out.get("done").is_none());
        assert_eq!(std::fs::read_to_string(f.env.store_file()).unwrap(), before, "a preview is not recorded as an opening");

        let only = launch(&f.env, &json!({ "id": "s-launch-week", "only": ["d"] })).unwrap();
        assert!(only["preview"]["command"].as_str().unwrap().contains("README.md"));
        assert!(launch(&f.env, &json!({ "id": "s-launch-week", "only": ["nope"] })).is_err());
        assert!(launch(&f.env, &json!({ "id": "project:/etc" })).is_err());
    }

    #[test]
    fn what_is_already_running_is_left_alone_and_can_be_stopped_as_one() {
        let _lock = util::test_lock(); // BOLT_DRY_RUN is set below; the variable is shared by every test
        let f = fixture();
        let mut store = f.env.load().unwrap();
        let space = clean(&f.env, &store, custom(&f)).unwrap();
        put(&mut store, space);
        f.env.write(&store).unwrap();
        let dev = Proc { pid: 4242, command: "node".into(), kind: "server".into(), ports: vec![5173], cwd: f.project.clone(), lineage: vec![format!("node {}/node_modules/vite/bin/vite.js", f.project), "node /opt/homebrew/lib/node_modules/pnpm/bin/pnpm.cjs run dev".into(), "-zsh".into()] };
        let agent = Proc { pid: 4243, command: "claude".into(), kind: "agent".into(), ports: vec![], cwd: f.project.clone(), lineage: vec!["claude".into()] };
        let live = vec![dev, agent];

        let out = launch_with(&f.env, &json!({ "id": "s-launch-week" }), &live).unwrap();
        let command = out["preview"]["command"].as_str().unwrap();
        assert!(command.contains("1. left as it is") && command.contains("already running on :5173"), "{command}");
        assert!(command.contains("2. open https://github.com/me/jobbing/pulls"), "pages still open: {command}");
        assert!(out["preview"]["effect"].as_str().unwrap().contains("1 already running and left as it is"), "{}", out["preview"]["effect"]);
        let none = launch_with(&f.env, &json!({ "id": "s-launch-week" }), &[]).unwrap();
        assert!(none["preview"]["command"].as_str().unwrap().contains("1. cd "), "without the server up, the script runs");

        // Stopping names every live program, asks first, and a dry run never kills anything.
        assert!(stop_with(&f.env, &json!({ "id": "s-launch-week" }), &[]).unwrap_err().to_string().contains("nothing to stop"));
        let stop = stop_with(&f.env, &json!({ "id": "s-launch-week" }), &live).unwrap();
        assert_eq!(stop["preview"]["destructive"], true);
        assert_eq!(stop["preview"]["command"], "kill -TERM 4242 4243");
        let effect = stop["preview"]["effect"].as_str().unwrap();
        assert!(effect.contains("running in Launch week") && effect.contains("node on :5173") && effect.contains("claude in jobbing") && effect.contains("1 agent session ends"), "{effect}");
        std::env::set_var("BOLT_DRY_RUN", "1");
        let dry = stop_with(&f.env, &json!({ "id": "s-launch-week", "confirm": true }), &live).unwrap();
        std::env::remove_var("BOLT_DRY_RUN");
        assert_eq!(dry["dryRun"], true, "{dry}");
    }

    #[test]
    fn missing_things_are_reported_not_run() {
        let f = fixture();
        let mut s = custom(&f);
        s.items[0].command = Some("script:npm:gone".into());
        s.items.push(item("a", true, "app", "No Such App", &f.project, 0));
        s.items.push(item("x", true, "file", "run.command", &f.project, 0));
        s.items.push(item("o", true, "terminal", "/", &f.project, 0));
        std::fs::write(Path::new(&f.project).join("run.command"), "echo").unwrap();
        let store = Store::default();
        let space = clean(&f.env, &store, s).unwrap();
        let ctx = Ctx::new(&f.env);
        let steps: Vec<Step> = space.items.iter().map(|i| resolve(&ctx, &space, i)).collect();
        assert!(steps[0].problem.as_deref().unwrap().contains("no longer in this project"));
        assert!(matches!(steps[0].act, Act::Nothing));
        assert!(steps[1].ready);
        assert_eq!(steps[2].state, "off");
        assert!(steps[3].problem.as_deref().unwrap().contains("not installed"));
        assert!(steps[4].problem.as_deref().unwrap().contains("program"));
        assert!(steps[5].problem.as_deref().unwrap().contains("outside this space"));
    }

    #[test]
    fn sessions_inherit_the_space_folders() {
        let setup = system::Setup {
            model: Some("opus".into()),
            effort: Some("high".into()),
            permission_mode: Some("plan".into()),
            add_dirs: vec!["/notes".into(), "/a b".into()],
            prompt: Some("it's time".into()),
            ..Default::default()
        };
        assert_eq!(session_command("claude", true, &["/a b".to_string()], None), "claude --continue --add-dir '/a b'");
        assert_eq!(
            session_command("claude", true, &["/a b".to_string()], Some(&setup)),
            "claude --continue --model opus --effort high --permission-mode plan --add-dir '/a b' --add-dir /notes"
        );
        assert_eq!(
            session_command("claude", false, &[], Some(&setup)),
            "claude --model opus --effort high --permission-mode plan --add-dir /notes --add-dir '/a b' -- 'it'\\''s time'"
        );
        let evil = system::Setup { model: Some("--evil".into()), effort: Some("x; rm".into()), ..Default::default() };
        assert_eq!(session_command("claude", false, &[], Some(&evil)), "claude");
        assert_eq!(session_command("codex", true, &["/a".to_string()], Some(&setup)), "codex resume --last");
        assert_eq!(session_command("codex", false, &["/a".to_string()], Some(&setup)), "codex --model opus --ask-for-approval plan --add-dir /a --add-dir /notes --add-dir '/a b' -- 'it'\\''s time'");
        assert_eq!(session_command("cursor-agent", true, &["/a".to_string()], Some(&setup)), "cursor-agent");
    }

    #[test]
    fn rename_and_duplicate_preview_and_history_counts_by_day() {
        let f = fixture();
        let id = project_id(&f.project);
        let out = rename(&f.env, &json!({ "id": id, "name": "Job hunt" })).unwrap();
        assert!(out["preview"]["effect"].as_str().unwrap().contains("jobbing to Job hunt"));
        let out = duplicate(&f.env, &json!({ "id": id })).unwrap();
        assert_eq!(out["id"], "s-jobbing-copy");
        assert!(!f.env.store_file().exists());

        let opened = vec![Opened { id: id.clone(), at: now(), steps: 2, failed: 0, ..Default::default() }, Opened { id: id.clone(), at: now(), steps: 2, failed: 1, ..Default::default() }];
        let days = opens_by_day(&opened.iter().collect::<Vec<_>>(), 14);
        assert_eq!(days.len(), 14);
        assert_eq!(days[13]["opened"], 1);
        assert_eq!(days[13]["withProblems"], 1);
        assert_eq!(slug("Launch week!"), "launch-week");
    }

    #[test]
    fn a_broken_file_still_shows_a_default_space_but_refuses_to_change_or_open_it() {
        let f = fixture();
        std::fs::write(f.env.store_file(), "{ not json").unwrap();
        let id = project_id(&f.project);
        // Reading a project's default space works and says what is wrong.
        let out = get(&f.env, &json!({ "id": id })).unwrap();
        assert_eq!(out["available"], false);
        assert!(out["reason"].as_str().unwrap().contains("spaces.json"), "{}", out["reason"]);
        assert!(out["fix"].as_str().unwrap().starts_with("Repair or remove"));
        assert_eq!(out["space"]["name"], "jobbing");
        // A saved space cannot be found behind a broken file, and the error says why.
        let err = get(&f.env, &json!({ "id": "s-launch-week" })).unwrap_err().to_string();
        assert!(err.contains("could not be read"), "{err}");
        // Opening, saving and duplicating stop before the preview, and never write over the file.
        for out in [launch(&f.env, &json!({ "id": id })), duplicate(&f.env, &json!({ "id": id })), rename(&f.env, &json!({ "id": id, "name": "X" }))] {
            let err = out.unwrap_err().to_string();
            assert!(err.contains("Repair or remove"), "{err}");
        }
        assert_eq!(std::fs::read_to_string(f.env.store_file()).unwrap(), "{ not json");
    }

    #[test]
    fn list_sends_each_running_program_with_its_pid_and_get_marks_the_step_it_belongs_to() {
        let f = fixture();
        let dev = Proc { pid: 4242, command: "node".into(), kind: "server".into(), ports: vec![5173], cwd: f.project.clone(), lineage: vec![format!("node {}/node_modules/vite/bin/vite.js", f.project)] };
        let out = list_with(&f.env, &json!({}), &[dev.clone()]).unwrap();
        let row = &out["spaces"][0];
        assert_eq!(row["running"], 1);
        assert_eq!(row["ports"], json!([5173]));
        assert_eq!(row["processes"], json!([{ "pid": 4242, "command": "node", "kind": "server", "ports": [5173] }]));

        let mut store = f.env.load().unwrap();
        let space = clean(&f.env, &store, custom(&f)).unwrap();
        put(&mut store, space);
        f.env.write(&store).unwrap();
        let got = get_with(&f.env, &json!({ "id": "s-launch-week" }), &[dev]).unwrap();
        let items = got["items"].as_array().unwrap();
        // The terminal that runs `npm run dev` is the server that is up; the page is not.
        assert_eq!(items[0]["runningPid"], 4242, "{}", items[0]);
        assert_eq!(items[1]["runningPid"], Value::Null);
        assert_eq!(items[0]["sourcePath"], format!("{}/package.json", f.project));
        assert!(got["desktopsSource"].as_str().unwrap().contains("com.apple.spaces"));
        assert_eq!(got["available"], true);
    }

    #[test]
    fn a_script_is_recognised_by_its_start_line_its_port_or_its_program() {
        assert_eq!(named_port("vite --host --port 1420"), Some(1420));
        assert_eq!(named_port("storybook dev -p 6006 --ci"), Some(6006));
        assert_eq!(named_port("PORT=3000 node server.js"), Some(3000));
        assert_eq!(named_port("next dev --port=3001"), Some(3001));
        assert_eq!(named_port("docker run -p 8080:80 img"), None);
        assert_eq!(named_port("vite"), None);
        assert_eq!(program_word("vite"), Some(("vite".to_string(), None)));
        assert_eq!(program_word("vite preview --port 4173"), Some(("vite".to_string(), Some("preview".to_string()))));
        assert_eq!(program_word("cross-env NODE_ENV=development next dev -p 3001"), Some(("next".to_string(), Some("dev".to_string()))));
        assert_eq!(program_word("node ./server.js"), Some(("server".to_string(), None)));
        assert_eq!(program_word("pnpm dev"), None);
        assert_eq!(program_word("npm run build && npm run start"), None);
        let dev = Runs::new("pnpm run dev", Some("vite"));
        assert!(dev.is_start_line("node /opt/homebrew/lib/node_modules/pnpm/bin/pnpm.cjs run dev"));
        assert!(!dev.is_start_line("npm run dev"), "another package manager is another start line; the program word still finds its server");
        assert!(Runs::new("npm run dev", None).is_start_line("node /usr/local/lib/node_modules/npm/bin/npm-cli.js run dev"));
        assert!(!dev.is_start_line("node pnpm.cjs run dev:api"), "whole words only");
        assert!(!dev.is_start_line("node pnpm.cjs run storybook"));
        assert!(Runs::new("make serve", None).is_start_line("make serve") && !Runs::new("make serve", None).is_start_line("make build"));
        // A next-server that re-parented to launchd looks the same whether `next dev` or `next start` began it,
        // so nothing can tell which step it belongs to: no step claims it, and the step starts.
        let detached = Proc { pid: 7, command: "next-server".into(), kind: "server".into(), ports: vec![3000], cwd: "/p".into(), lineage: vec!["next-server (v16.4.6)".into()] };
        assert!(!Runs::new("pnpm run dev", Some("next dev")).matches(&detached));
        assert!(Runs::new("pnpm run dev", Some("next")).matches(&detached), "a script that is just the program is known by its program");
        assert!(!Runs::new("pnpm run dev", Some("vite")).matches(&detached));
        assert!(Runs::new("pnpm run preview", Some("vite preview --port 4173")).matches(&Proc { ports: vec![4173], lineage: vec!["node vite.js preview --port 4173".into()], ..Default::default() }));
        assert!(!Runs::new("pnpm run preview", Some("vite preview --port 4173")).matches(&Proc { ports: vec![5173], lineage: vec!["node vite.js".into()], ..Default::default() }), "the port the script names decides");
        // The same program with another subcommand is another server: a vite preview is not the dev server.
        let preview = Proc { ports: vec![4173], lineage: vec!["node /p/node_modules/vite/bin/vite.js preview --port 4173".into()], ..Default::default() };
        assert!(!Runs::new("pnpm run dev", Some("vite")).matches(&preview));
        assert!(Runs::new("pnpm run dev", Some("vite")).matches(&Proc { ports: vec![5173], lineage: vec!["node /p/node_modules/vite/bin/vite.js".into()], ..Default::default() }));
        assert!(!Runs::new("pnpm run dev", Some("next dev")).matches(&Proc { ports: vec![3000], lineage: vec!["node /p/node_modules/next/dist/bin/next start".into()], ..Default::default() }));
        // Chains as `ps -axww -o pid=,ppid=,command=` shows them on this Mac.
        let storybook = Proc { ports: vec![3581], lineage: vec!["node /Users/me/sb/node_modules/.bin/storybook dev -p 3581 --ci --no-open".into(), "npm run storybook".into(), "/bin/zsh -c source ~/.zshrc".into()], ..Default::default() };
        assert!(Runs::new("npm run storybook", Some("storybook dev -p 3581 --ci --no-open")).matches(&storybook));
        assert!(!Runs::new("npm run dev", Some("vite")).matches(&storybook));
        let next = Proc { ports: vec![3560], lineage: vec!["next-server (v16.5.3)".into(), "npm exec next start -p 3560".into()], ..Default::default() };
        assert!(Runs::new("npm run start", Some("next start -p 3560")).matches(&next));
        assert!(!Runs::new("npm run dev", Some("next dev")).matches(&next), "a production server is not the dev server");
    }

    #[test]
    fn one_live_program_is_claimed_by_one_step_only() {
        let f = fixture();
        std::fs::write(Path::new(&f.project).join("package.json"), r#"{"scripts":{"dev":"vite","dev:admin":"vite -c admin.config.ts","preview":"vite preview --port 4173"}}"#).unwrap();
        let mut store = f.env.load().unwrap();
        let mut space = custom(&f);
        space.items = vec![item("dev", true, "server", "npm:dev", &f.project, 0), item("admin", true, "server", "npm:dev:admin", &f.project, 0), item("pv", true, "server", "npm:preview", &f.project, 0)];
        let space = clean(&f.env, &store, space).unwrap();
        put(&mut store, space);
        f.env.write(&store).unwrap();
        let proc = |pid: u32, ports: Vec<u16>, lineage: Vec<&str>| Proc { pid, command: "node".into(), kind: "server".into(), ports, cwd: f.project.clone(), lineage: lineage.into_iter().map(String::from).collect() };
        let pids = |running: &[Proc]| -> Vec<Value> {
            let got = get_with(&f.env, &json!({ "id": "s-launch-week" }), running).unwrap();
            ["dev", "admin", "pv"].iter().map(|id| got["items"].as_array().unwrap().iter().find(|i| i["id"] == *id).unwrap()["runningPid"].clone()).collect()
        };
        // Only a preview is up: the dev steps start, the preview is left alone.
        assert_eq!(pids(&[proc(1, vec![4173], vec!["node /p/node_modules/vite/bin/vite.js preview --port 4173"])]), vec![Value::Null, Value::Null, json!(1)]);
        // One detached vite, two steps that run vite: one of them claims it, never both.
        let detached = proc(2, vec![5173], vec!["node /p/node_modules/vite/bin/vite.js"]);
        let got = pids(&[detached.clone()]);
        assert_eq!(got.iter().filter(|p| **p == json!(2)).count(), 1, "{got:?}");
        assert_eq!(got[2], Value::Null);
        // When the parent says which script started it, that step gets it and the other starts.
        let admin = proc(3, vec![5174], vec!["node /p/node_modules/vite/bin/vite.js -c admin.config.ts", "node /usr/local/lib/node_modules/npm/bin/npm-cli.js run dev:admin"]);
        assert_eq!(pids(&[admin]), vec![Value::Null, json!(3), Value::Null]);
        let out = launch_with(&f.env, &json!({ "id": "s-launch-week" }), &[detached]).unwrap();
        assert!(out["preview"]["effect"].as_str().unwrap().starts_with("Opens 2 things"), "{}", out["preview"]["effect"]);
    }

    #[test]
    fn a_step_is_left_alone_only_for_its_own_server_not_for_any_listener_in_the_project() {
        let f = fixture();
        std::fs::write(Path::new(&f.project).join("package.json"), r#"{"scripts":{"dev":"vite","storybook":"storybook dev -p 6006","preview":"vite preview --port 4173"}}"#).unwrap();
        let mut store = f.env.load().unwrap();
        let mut space = custom(&f);
        space.items = vec![item("dev", true, "server", "npm:dev", &f.project, 0), item("sb", true, "server", "npm:storybook", &f.project, 0), item("pv", true, "server", "npm:preview", &f.project, 0)];
        let space = clean(&f.env, &store, space).unwrap();
        put(&mut store, space);
        f.env.write(&store).unwrap();
        let proc = |pid: u32, ports: Vec<u16>, lineage: Vec<&str>| Proc { pid, command: "node".into(), kind: "server".into(), ports, cwd: f.project.clone(), lineage: lineage.into_iter().map(String::from).collect() };
        let vite = proc(1, vec![5173], vec!["node /p/node_modules/vite/bin/vite.js", "node /opt/homebrew/lib/node_modules/pnpm/bin/pnpm.cjs run dev", "-zsh"]);
        let other = proc(2, vec![4000], vec!["node server.js", "-zsh"]);

        // One vite and an unrelated listener: only the dev step is up; storybook and preview start.
        let got = get_with(&f.env, &json!({ "id": "s-launch-week" }), &[vite.clone(), other.clone()]).unwrap();
        let pid_of = |id: &str| got["items"].as_array().unwrap().iter().find(|i| i["id"] == id).unwrap()["runningPid"].clone();
        assert_eq!(pid_of("dev"), json!(1));
        assert_eq!(pid_of("sb"), Value::Null);
        assert_eq!(pid_of("pv"), Value::Null);
        let out = launch_with(&f.env, &json!({ "id": "s-launch-week" }), &[vite.clone(), other.clone()]).unwrap();
        let command = out["preview"]["command"].as_str().unwrap();
        assert!(command.contains("1. left as it is (Start dev in jobbing): already running on :5173"), "{command}");
        assert!(command.contains("2. cd ") && command.contains("npm run storybook") && command.contains("3. cd ") && command.contains("npm run preview"), "{command}");
        assert!(out["preview"]["effect"].as_str().unwrap().starts_with("Opens 2 things"), "{}", out["preview"]["effect"]);

        // Only the unrelated listener: nothing is left alone, every step starts.
        let none = launch_with(&f.env, &json!({ "id": "s-launch-week" }), &[other]).unwrap();
        assert!(none["preview"]["effect"].as_str().unwrap().starts_with("Opens 3 things"), "{}", none["preview"]["effect"]);

        // Storybook up too, started by its own script: each step finds its own process.
        let sb = proc(3, vec![6006], vec!["node /p/node_modules/.bin/storybook dev -p 6006 --ci", "node /opt/homebrew/lib/node_modules/pnpm/bin/pnpm.cjs run storybook", "-zsh"]);
        let both = get_with(&f.env, &json!({ "id": "s-launch-week" }), &[vite, sb]).unwrap();
        let items = both["items"].as_array().unwrap();
        assert_eq!(items.iter().find(|i| i["id"] == "dev").unwrap()["runningPid"], json!(1));
        assert_eq!(items.iter().find(|i| i["id"] == "sb").unwrap()["runningPid"], json!(3));
        assert_eq!(items.iter().find(|i| i["id"] == "pv").unwrap()["runningPid"], Value::Null);
    }

    #[test]
    fn a_fresh_sign_in_check_says_what_answered() {
        let signin = |name: &str, label: &str, state: &str| system::Signin { name: name.into(), label: label.into(), state: state.into(), account: None, check: String::new(), fix: None };
        let all = [signin("gh", "GitHub", "signedIn"), signin("vercel", "Vercel", "signedOut"), signin("supabase", "Supabase", "notInstalled")];
        assert_eq!(signins_outcome(&all), (true, "Checked GitHub, Vercel and Supabase".to_string()));
        let one_silent = [signin("gh", "GitHub", "unknown"), signin("vercel", "Vercel", "signedIn"), signin("supabase", "Supabase", "signedIn")];
        assert_eq!(signins_outcome(&one_silent), (false, "GitHub did not answer in time; checked Vercel and Supabase".to_string()));
        let silent = [signin("gh", "GitHub", "unknown")];
        assert_eq!(signins_outcome(&silent), (false, "GitHub did not answer in time, so the sign-ins are not known".to_string()));
    }

    #[test]
    fn openings_are_listed_across_spaces_newest_first_with_their_steps() {
        let f = fixture();
        let id = project_id(&f.project);
        let mut store = f.env.load().unwrap();
        // An opening recorded before MacBolt kept each step reads with no results.
        let sixty_days_ago = (chrono::Utc::now() - chrono::Duration::days(60)).to_rfc3339_opts(chrono::SecondsFormat::Secs, true);
        let old: Opened = serde_json::from_value(json!({ "id": id, "name": "jobbing", "at": sixty_days_ago, "steps": 2, "failed": 0, "partial": false })).unwrap();
        assert!(old.results.is_empty());
        store.opened.push(old);
        store.opened.push(Opened {
            id: id.clone(),
            name: "jobbing".into(),
            at: now(),
            steps: 1,
            failed: 1,
            partial: true,
            results: vec![OpenedStep { id: "server".into(), label: "Start dev".into(), ok: false, skipped: true, message: "The script dev is no longer in this project".into() }],
        });
        f.env.write(&store).unwrap();
        let out = openings(&f.env, &json!({ "days": 365 })).unwrap();
        let rows = out["openings"].as_array().unwrap();
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0]["failed"], 1);
        assert_eq!(rows[0]["project"], f.project);
        assert_eq!(rows[0]["projectName"], "jobbing");
        assert_eq!(rows[0]["to"], format!("/spaces/{}", enc(&id)));
        assert_eq!(rows[0]["results"][0]["label"], "Start dev");
        assert_eq!(rows[1]["results"], json!([]));
        // The default window leaves out the old one.
        assert_eq!(openings(&f.env, &json!({})).unwrap()["openings"].as_array().unwrap().len(), 1);
        // The space's own history carries the same results.
        let got = get(&f.env, &json!({ "id": id })).unwrap();
        assert_eq!(got["history"][0]["results"][0]["ok"], false);
        assert_eq!(got["opens"], 2);
    }

    #[test]
    fn signins_come_from_the_disk_cache_when_it_is_fresh() {
        let _lock = util::test_lock();
        let data = tempfile::tempdir().unwrap();
        std::env::set_var("BOLT_DATA_DIR", data.path());
        let list = json!({ "signins": [{ "name": "gh", "label": "GitHub", "state": "signedIn", "account": "octo", "check": "gh auth status", "fix": null }] });
        super::super::connections::cache_write(SIGNINS_CACHE, &list);
        // Fresh in the cache: no tool runs, and the answer says when it was read.
        let out = signins(&json!({})).unwrap();
        std::env::remove_var("BOLT_DATA_DIR");
        assert_eq!(out["signins"][0]["account"], "octo");
        assert!(out["cachedAt"].is_string(), "{out}");
    }

    #[test]
    fn a_check_that_is_not_settled_clears_the_cache_so_it_cannot_come_back() {
        let _lock = util::test_lock();
        let data = tempfile::tempdir().unwrap();
        std::env::set_var("BOLT_DATA_DIR", data.path());
        let signin = |state: &str| -> system::Signin { serde_json::from_value(json!({ "name": "vercel", "label": "Vercel", "state": state, "account": null, "check": "vercel whoami", "fix": null })).unwrap() };
        let cached = || super::super::connections::cache_read(SIGNINS_CACHE, super::super::connections::CACHE_SECS);
        keep_signins(&[signin("signedIn")]);
        assert!(cached().is_some(), "a settled check is kept");
        keep_signins(&[signin("unknown")]);
        assert!(cached().is_none(), "a check where a tool timed out removes the older copy");
        keep_signins(&[signin("signedIn")]);
        keep_signins(&[signin("signedOut")]);
        let after = cached();
        std::env::remove_var("BOLT_DATA_DIR");
        assert!(after.is_none(), "signed out is checked again on every read, so a sign-in shows at once");
    }

    #[test]
    fn capture_previews_a_space_for_a_known_project_only() {
        let f = fixture();
        let out = capture(&f.env, &json!({ "name": "Now", "project": f.project })).unwrap();
        assert_eq!(out["id"], "s-now");
        assert!(out["preview"]["effect"].as_str().unwrap().contains("jobbing"));
        assert!(capture(&f.env, &json!({ "name": "Now", "project": "/etc" })).is_err());
    }

    fn opened(id: &str, at: &str) -> Opened {
        Opened { id: id.into(), name: id.into(), at: at.into(), steps: 1, failed: 0, partial: false, results: vec![] }
    }

    #[test]
    fn an_opening_is_added_to_the_file_as_it_is_when_the_run_ends() {
        // A launch reads the file, then runs for as long as its delays take. What was saved meanwhile stays.
        let f = fixture();
        let mut store = f.env.load().unwrap();
        let space = clean(&f.env, &store, custom(&f)).unwrap();
        put(&mut store, space);
        f.env.write(&store).unwrap();
        let mut meanwhile = f.env.load().unwrap();
        let mut other = custom(&f);
        other.name = "Saved meanwhile".into();
        let other = clean(&f.env, &meanwhile, other).unwrap();
        put(&mut meanwhile, other);
        meanwhile.opened.push(opened("s-saved-meanwhile", "2026-12-24T10:00:00Z"));
        f.env.write(&meanwhile).unwrap();
        f.env.record_opening(opened("s-launch-week", "2026-12-24T10:00:05Z")).unwrap();
        let after = f.env.load().unwrap();
        assert_eq!(after.spaces.len(), 2, "the space saved during the launch is kept");
        assert_eq!(after.opened.iter().map(|o| o.id.as_str()).collect::<Vec<_>>(), ["s-saved-meanwhile", "s-launch-week"]);
    }

    #[test]
    fn a_session_step_is_matched_by_its_own_tool_only() {
        // The tools live in a folder named "claude", so the Codex line holds the word "claude" in its path.
        let f = fixture();
        let bin = f._work.path().join("claude");
        std::fs::create_dir_all(&bin).unwrap();
        for tool in ["claude", "codex"] {
            std::fs::write(bin.join(tool), "").unwrap();
        }
        let settings = json!({ "runtimes": [
            { "name": "Claude Code", "command": bin.join("claude").to_string_lossy() },
            { "name": "Codex", "command": bin.join("codex").to_string_lossy() },
        ] });
        let env = Env { dir: f.env.dir.clone(), repos: f.env.repos.clone(), apps: f.env.apps.clone(), settings, live: false };
        let mut session = item("codex", true, "session", "Codex", &f.project, 0);
        session.mode = Some("new".into());
        let mut store = env.load().unwrap();
        let space = clean(&env, &store, Space { items: vec![session], ..custom(&f) }).unwrap();
        put(&mut store, space);
        env.write(&store).unwrap();
        let claude = Proc { pid: 4243, command: "claude".into(), kind: "agent".into(), ports: vec![], cwd: f.project.clone(), lineage: vec!["claude".into()] };
        let out = launch_with(&env, &json!({ "id": "s-launch-week" }), &[claude]).unwrap();
        let command = out["preview"]["command"].as_str().unwrap();
        assert!(!command.contains("left as it is"), "a running Claude does not stand in for Codex: {command}");
        let codex = Proc { pid: 4244, command: "codex".into(), kind: "agent".into(), ports: vec![], cwd: f.project.clone(), lineage: vec!["codex".into()] };
        let out = launch_with(&env, &json!({ "id": "s-launch-week" }), &[codex]).unwrap();
        assert!(out["preview"]["command"].as_str().unwrap().contains("left as it is"), "{}", out["preview"]["command"]);
    }

    #[test]
    fn a_long_name_still_duplicates() {
        let f = fixture();
        let mut store = f.env.load().unwrap();
        let long = "x".repeat(78);
        let space = clean(&f.env, &store, Space { name: long.clone(), ..custom(&f) }).unwrap();
        let id = space.id.clone();
        put(&mut store, space);
        f.env.write(&store).unwrap();
        let first = duplicate(&f.env, &json!({ "id": id, "confirm": true })).unwrap();
        assert_eq!(first["done"], true, "{first}");
        let second = duplicate(&f.env, &json!({ "id": id, "confirm": true })).unwrap();
        assert_eq!(second["done"], true, "{second}");
        let names: Vec<String> = f.env.load().unwrap().spaces.iter().map(|s| s.name.clone()).collect();
        assert!(names.iter().all(|n| n.chars().count() <= 80), "{names:?}");
        assert!(names.iter().any(|n| n.ends_with(" copy")) && names.iter().any(|n| n.ends_with(" copy 2")), "{names:?}");
        assert_eq!(copy_name("a b", " copy", 1), "a b copy");
        assert_eq!(copy_name("Mine", "", 2), "Mine 2");
        // A name that was asked for is never cut: too long is an error, as for any other name.
        assert!(duplicate(&f.env, &json!({ "id": id, "name": "y".repeat(81) })).is_err());
    }

    #[test]
    fn a_saved_command_with_a_slash_in_its_title_is_named_in_full() {
        let f = fixture();
        let tree = json!([{ "title": "Status & Inspect", "children": [{ "title": "Ahead / behind upstream", "command": "git status -sb" }] }]);
        std::fs::write(f.env.dir.join("commands.json"), tree.to_string()).unwrap();
        let mut term = item("t", true, "terminal", "", &f.project, 0);
        term.command = Some("saved:Status & Inspect/Ahead / behind upstream".into());
        let space = Space { items: vec![term.clone()], ..custom(&f) };
        let step = resolve(&Ctx::new(&f.env), &space, &term);
        assert!(step.label.ends_with(": Ahead / behind upstream"), "{}", step.label);
        assert!(step.ready, "{:?}", step.problem);
        std::fs::write(f.env.dir.join("commands.json"), "[]").unwrap();
        let gone = resolve(&Ctx::new(&f.env), &space, &term);
        assert!(gone.problem.as_deref().unwrap().contains("“Ahead / behind upstream”"), "{:?}", gone.problem);
    }

    #[test]
    fn openings_of_a_deleted_space_lead_nowhere() {
        let f = fixture();
        let mut store = f.env.load().unwrap();
        let now = now();
        store.opened.push(opened("s-gone", &now));
        store.opened.push(opened(&project_id(&f.project), &now));
        f.env.write(&store).unwrap();
        let out = openings(&f.env, &json!({})).unwrap();
        let rows = out["openings"].as_array().unwrap();
        let gone = rows.iter().find(|r| r["id"] == "s-gone").unwrap();
        assert!(gone["to"].is_null() && gone["deleted"] == true, "{gone}");
        let project = rows.iter().find(|r| r["id"] == project_id(&f.project).as_str()).unwrap();
        assert!(project["to"].as_str().unwrap().starts_with("/spaces/") && project["deleted"] == false, "{project}");
    }

    #[test]
    fn the_space_says_whether_spaces_json_exists_yet() {
        let f = fixture();
        assert_eq!(get(&f.env, &json!({ "id": project_id(&f.project) })).unwrap()["storeExists"], false);
        f.env.write(&f.env.load().unwrap()).unwrap();
        assert_eq!(get(&f.env, &json!({ "id": project_id(&f.project) })).unwrap()["storeExists"], true);
    }
}
