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
        "spaces.options" => run(options),
        "spaces.signins" => Some(signins(args)),
        "spaces.save" => run(save),
        "spaces.delete" => run(delete),
        "spaces.duplicate" => run(duplicate),
        "spaces.rename" => run(rename),
        "spaces.launch" => run(launch),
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
    fn write(&self, store: &Store) -> Result<()> {
        util::write_private(&self.store_file(), serde_json::to_string_pretty(store)?.as_bytes())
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
    #[serde(skip)]
    act: Act,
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
    let mut act = Act::Nothing;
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
            let mut what = String::new();
            if let Some(reference) = &reference {
                if let Some(id) = reference.strip_prefix("script:") {
                    what = id.rsplit_once(':').map(|(_, n)| n).unwrap_or(id).to_string();
                    let found: Vec<Script> = pdir.map(|p| scripts::discover(Path::new(p))).unwrap_or_default();
                    match scripts::find(&found, id) {
                        Some(s) => {
                            text = Some(s.command.clone());
                            source = Some(s.file.clone());
                        }
                        None if pdir.is_some() => miss(format!("The script {what} is no longer in this project")),
                        None => need_project(&mut miss),
                    }
                } else if let Some(key) = reference.strip_prefix("saved:") {
                    what = key.rsplit_once('/').map(|(_, t)| t).unwrap_or(key).to_string();
                    match ctx.saved.iter().find(|(g, t, _)| format!("{g}/{t}") == key || t == key) {
                        Some((_, _, c)) if c.contains('<') && c.contains('>') => miss(format!("The saved command “{what}” has a blank to fill in, so it cannot run by itself")),
                        Some((_, _, c)) => {
                            text = Some(c.clone());
                            source = Some("commands.json".into());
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
        act: if ready { act } else { Act::Nothing },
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

fn list(env: &Env, _args: &Value) -> Result<Value> {
    // A broken spaces.json is a state to show, not a reason to hide every project's default space.
    let (store, broken) = match env.load() {
        Ok(store) => (store, None),
        Err(e) => (Store::default(), Some(format!("{e:#}"))),
    };
    let ctx = Ctx::new(env);
    let running: Vec<Proc> = if env.live { system::running(&env.agent_tools()) } else { vec![] };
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
    let id: String = util::arg(args, "id")?;
    let store = env.load()?;
    let loaded = find_space(env, &store, &id)?;
    let s = &loaded.space;
    let ctx = Ctx::new(env);
    let steps: Vec<Step> = s.items.iter().map(|i| resolve(&ctx, s, i)).collect();
    let wants_signins = env.live && !s.signins.is_empty();
    let ((running, desk), signed) = rayon::join(
        || if env.live { rayon::join(|| system::running(&env.agent_tools()), system::desktops) } else { (vec![], Desktops::default()) },
        || if wants_signins { system::signins(false) } else { vec![] },
    );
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
        "available": true,
        "space": s,
        "saved": loaded.saved,
        "source": loaded.source,
        "file": util::tilde(&env.dir.join(if loaded.source.is_empty() { "spaces.json" } else { loaded.source })),
        "projectNames": s.projects.iter().map(|p| name_of(p)).collect::<Vec<_>>(),
        "items": steps,
        "plan": plan,
        "access": access,
        "signins": signins,
        "running": live,
        "desktops": desk,
        "terminalApp": util::terminal_app(),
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

/// Live sign-in states for gh, vercel and supabase. `{"fresh": true}` skips the one-minute memory.
fn signins(args: &Value) -> Result<Value> {
    let fresh = util::arg_opt::<bool>(args, "fresh").unwrap_or(false);
    Ok(json!({ "signins": system::signins(fresh) }))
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
    let mut store = env.load()?;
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
    let mut store = env.load()?;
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

fn duplicate(env: &Env, args: &Value) -> Result<Value> {
    let id: String = util::arg(args, "id")?;
    let mut store = env.load()?;
    let mut space = find_space(env, &store, &id)?.space;
    let wanted: Option<String> = util::arg_opt(args, "name");
    let base = wanted.map(|n| n.trim().to_string()).filter(|n| !n.is_empty()).unwrap_or_else(|| format!("{} copy", space.name));
    let taken = |n: &str| store.spaces.iter().any(|s| s.kind == "custom" && s.name.eq_ignore_ascii_case(n));
    let name = if !taken(&base) { base.clone() } else { (2..).map(|n| format!("{base} {n}")).find(|n| !taken(n)).unwrap() };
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
    let mut store = env.load()?;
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
    let mut store = env.load()?;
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

fn launch(env: &Env, args: &Value) -> Result<Value> {
    let id: String = util::arg(args, "id")?;
    let only: Option<Vec<String>> = util::arg_opt(args, "only");
    let mut store = env.load()?;
    let loaded = find_space(env, &store, &id)?;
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
        match &x.problem {
            None => lines.push(format!("{}. {wait}{}", n + 1, x.command)),
            Some(why) => lines.push(format!("{}. skipped ({}): {why}", n + 1, x.label)),
        }
    }
    let ready = steps.iter().filter(|x| x.ready).count();
    let skipped = steps.len() - ready;
    // A space runs scripts too, so the same scripts that ask on a project's screen ask here.
    let risky = steps.iter().any(|x| x.ready && matches!(&x.act, Act::Terminal { dir, command: Some(c), .. } if super::projects::command_is_risky(dir, c)));
    let preview = Preview {
        effect: format!(
            "{}Opens {ready} thing{} for {}{} in {}.{}",
            if risky { "One of these may delete, reset or publish something, so read them first. " } else { "" },
            if ready == 1 { "" } else { "s" },
            s.name,
            if only.is_some() { " (only the selected items)" } else { "" },
            util::terminal_app(),
            if skipped > 0 { format!(" {skipped} cannot be opened and will be skipped.") } else { String::new() }
        ),
        command: lines.join("\n"),
        cwd: None,
        destructive: risky,
    };
    if let Some(mut v) = util::guard(args, &preview) {
        v["steps"] = serde_json::to_value(&steps)?;
        return Ok(v);
    }

    let mut results = Vec::new();
    let mut notes: Vec<String> = Vec::new();
    let mut at = 0i64;
    let mut opened_here = false;
    for x in &steps {
        if !x.ready {
            results.push(json!({ "id": x.id, "label": x.label, "command": x.command, "ok": false, "skipped": true, "message": x.problem }));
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
    store.opened.push(Opened { id: s.id.clone(), name: s.name.clone(), at: now(), steps: results.len(), failed, partial: only.is_some() });
    let extra = store.opened.len().saturating_sub(2000);
    store.opened.drain(..extra);
    env.write(&store)?;
    let mut message = if failed == 0 { format!("Opened {}: {} things", s.name, results.len()) } else { format!("Opened {} of {} things for {}", results.len() - failed, results.len(), s.name) };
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
    fn capture_previews_a_space_for_a_known_project_only() {
        let f = fixture();
        let out = capture(&f.env, &json!({ "name": "Now", "project": f.project })).unwrap();
        assert_eq!(out["id"], "s-now");
        assert!(out["preview"]["effect"].as_str().unwrap().contains("jobbing"));
        assert!(capture(&f.env, &json!({ "name": "Now", "project": "/etc" })).is_err());
    }
}
