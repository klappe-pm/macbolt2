//! What the source declares for each kind of option, where each scope loads it, and whether the loaded
//! copy matches. The state rules follow the Workbench's `scan-managed-state.py`.

use super::files::{self, Ctx, Scope};
use super::hooks;
use super::matrix::{self, OptionRow, Snapshot};
use anyhow::{anyhow, Result};
use rayon::prelude::*;
use serde_json::{json, Map, Value};
use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};

pub const IN_SYNC: &str = "in sync";
pub const DRIFTED: &str = "drifted";
pub const MISSING: &str = "missing";
pub const UNMANAGED: &str = "unmanaged";
pub const OFF: &str = "off";
pub const NOT_CHECKED: &str = "not checked";

/// Every kind `config.inventory` answers for.
pub const KINDS: &[&str] = &["skills", "rules", "hooks", "mcp", "agents", "permissions", "runtimes", "models", "plugins", "commands", "instructions"];

pub fn kind_label(kind: &str) -> &'static str {
    match kind {
        "skills" => "Skill",
        "rules" => "Rule",
        "hooks" => "Hook",
        "mcp" => "MCP server",
        "agents" => "Agent",
        "permissions" => "Permission",
        "runtimes" => "Runtime",
        "models" => "Model",
        "plugins" => "Plugin",
        "commands" => "Command",
        "instructions" => "Instruction file",
        "agentfile" => "Agent file",
        _ => "Option",
    }
}

/// The matrix sections that hold a kind's rows.
pub fn section_matches(kind: &str, section: &str) -> bool {
    match kind {
        "skills" => section == "skills",
        "rules" => section == "rules",
        "hooks" => section.starts_with("hooks-"),
        "mcp" => section == "mcp-servers",
        "agents" => section == "agents",
        "plugins" => section == "plugins",
        "commands" => section == "commands",
        "runtimes" => section == "runtimes",
        "instructions" => section == "instruction-file" || section == "project-local-configuration",
        _ => false,
    }
}

/// The folder inside `.claude` that holds a file kind.
fn loaded_dir(kind: &str) -> Option<&'static str> {
    match kind {
        "skills" => Some("skills"),
        "rules" => Some("rules"),
        "hooks" => Some("hooks"),
        "agents" => Some("agents"),
        "commands" => Some("commands"),
        _ => None,
    }
}

/// One option in one scope.
#[derive(Debug, Clone)]
pub struct Delivery {
    pub scope: String,
    pub on: bool,
    pub state: &'static str,
    pub detail: String,
    /// The loaded file or folder, when the kind has one.
    pub loaded: Option<PathBuf>,
    /// Why this switch cannot be changed here.
    pub locked: Option<String>,
    /// Short words for what differs: "3 of 9 files", "+4 −1 lines".
    pub differs: String,
}

/// One row of a kind's table.
#[derive(Debug, Clone)]
pub struct Opt {
    pub id: String,
    pub name: String,
    pub kind: String,
    /// The matrix section and option label, for switching. Empty for rows the matrix does not hold.
    pub section: String,
    pub option: String,
    pub group: String,
    pub description: String,
    /// Relative to the source root.
    pub source: Option<String>,
    pub managed: bool,
    pub deliveries: Vec<Delivery>,
    pub extra: Map<String, Value>,
}

impl Opt {
    /// The worst state across scopes.
    pub fn state(&self) -> &'static str {
        for s in [DRIFTED, MISSING, UNMANAGED, IN_SYNC, NOT_CHECKED] {
            if self.deliveries.iter().any(|d| d.state == s) {
                return s;
            }
        }
        OFF
    }
    pub fn delivery(&self, scope: &str) -> Option<&Delivery> {
        self.deliveries.iter().find(|d| d.scope == scope)
    }
}

/// What the runtimes on this Mac have registered. Names only: these files can hold credentials.
#[derive(Debug, Default)]
pub struct Registered {
    /// Lower-case server name to the file that registers it.
    pub mcp_global: BTreeMap<String, (String, String)>,
    /// Checkout path to the server names registered for it in `~/.claude.json`.
    pub mcp_project: BTreeMap<String, Vec<String>>,
    /// Plugin name to (file, enabled).
    pub plugins: BTreeMap<String, (String, bool)>,
    /// Script names of hooks registered in `~/.claude/settings.json`, with the settings file found.
    pub hooks: Vec<String>,
    pub has_settings: bool,
    pub permissions: Option<Value>,
}

fn keys_of(v: Option<&Value>) -> Vec<String> {
    v.and_then(|x| x.as_object()).map(|o| o.keys().cloned().collect()).unwrap_or_default()
}

fn walk_commands(v: &Value, out: &mut Vec<String>) {
    match v {
        Value::Object(o) => {
            if let Some(c) = o.get("command").and_then(|c| c.as_str()) {
                out.push(c.to_string());
            }
            o.values().for_each(|x| walk_commands(x, out));
        }
        Value::Array(a) => a.iter().for_each(|x| walk_commands(x, out)),
        _ => {}
    }
}

pub use super::hooks::{hook_name, hook_script};

pub fn registered(ctx: &Ctx, kind: &str) -> Registered {
    let mut r = Registered::default();
    let settings = crate::util::read_json::<Value>(&ctx.home.join(".claude/settings.json")).ok();
    r.has_settings = settings.is_some();
    if kind == "mcp" {
        if let Ok(cj) = crate::util::read_json::<Value>(&ctx.home.join(".claude.json")) {
            for n in keys_of(cj.get("mcpServers")) {
                r.mcp_global.insert(n.to_lowercase(), (n, "~/.claude.json".into()));
            }
            for (path, pv) in cj.get("projects").and_then(|p| p.as_object()).into_iter().flatten() {
                let names = keys_of(pv.get("mcpServers"));
                if !names.is_empty() {
                    r.mcp_project.insert(path.clone(), names);
                }
            }
        }
        if let Some(t) = std::fs::read_to_string(ctx.home.join(".codex/config.toml")).ok().and_then(|s| s.parse::<toml::Value>().ok()) {
            for n in t.get("mcp_servers").and_then(|m| m.as_table()).map(|m| m.keys().cloned().collect::<Vec<_>>()).unwrap_or_default() {
                r.mcp_global.entry(n.to_lowercase()).or_insert((n, "~/.codex/config.toml".into()));
            }
        }
    }
    if kind == "plugins" {
        for (k, v) in settings.as_ref().and_then(|s| s.get("enabledPlugins")).and_then(|p| p.as_object()).into_iter().flatten() {
            let name = k.split('@').next().unwrap_or(k).to_string();
            r.plugins.insert(name, ("~/.claude/settings.json".into(), v.as_bool().unwrap_or(false)));
        }
        if let Ok(ip) = crate::util::read_json::<Value>(&ctx.home.join(".claude/plugins/installed_plugins.json")) {
            for k in keys_of(ip.get("plugins")) {
                let name = k.split('@').next().unwrap_or(&k).to_string();
                r.plugins.entry(name).or_insert(("~/.claude/plugins/installed_plugins.json".into(), true));
            }
        }
    }
    if kind == "hooks" {
        let mut cmds = Vec::new();
        if let Some(h) = settings.as_ref().and_then(|s| s.get("hooks")) {
            walk_commands(h, &mut cmds);
        }
        r.hooks = cmds;
    }
    if kind == "permissions" {
        r.permissions = settings.as_ref().and_then(|s| s.get("permissions")).cloned();
    }
    r
}

fn skip_file(name: &str) -> bool {
    name == ".DS_Store" || name == "__pycache__" || name.ends_with(".pyc")
}

/// The files under a folder, relative, sorted. Capped so a huge folder cannot stall a list.
pub fn tree_files(dir: &Path) -> Vec<String> {
    let mut out = Vec::new();
    let mut it = walkdir::WalkDir::new(dir).max_depth(8).follow_links(false).into_iter();
    while let Some(Ok(e)) = it.next() {
        let name = e.file_name().to_string_lossy().to_string();
        if e.depth() > 0 && skip_file(&name) {
            if e.file_type().is_dir() {
                it.skip_current_dir();
            }
            continue;
        }
        if e.file_type().is_file() {
            if let Ok(rel) = e.path().strip_prefix(dir) {
                out.push(rel.to_string_lossy().to_string());
            }
        }
        if out.len() >= 600 {
            break;
        }
    }
    out.sort();
    out
}

fn same_file(a: &Path, b: &Path) -> bool {
    match (std::fs::metadata(a), std::fs::metadata(b)) {
        (Ok(ma), Ok(mb)) if ma.len() == mb.len() => std::fs::read(a).ok() == std::fs::read(b).ok(),
        _ => false,
    }
}

/// Source files a loaded folder lacks or holds differently: (differing, total).
pub fn tree_delta(source: &Path, loaded: &Path) -> (usize, usize) {
    let files = tree_files(source);
    let differing = files.iter().filter(|f| !same_file(&source.join(f), &loaded.join(f))).count();
    (differing, files.len())
}

/// The digest text of a rule: its `## binding` section.
pub fn rule_binding(text: &str) -> String {
    let Some(at) = text.find("## binding") else { return String::new() };
    let rest = &text[at + "## binding".len()..];
    let end = rest.find("\n## ").unwrap_or(rest.len());
    rest[..end].trim().to_string()
}

/// A rule as it is delivered: everything up to the end of its binding section. The engine adds a
/// pointer to the full rule after it.
pub fn rule_head(text: &str) -> String {
    let Some(at) = text.find("## binding") else { return text.to_string() };
    let rest = &text[at..];
    let end = rest.find("\n## ").unwrap_or(rest.len());
    text[..at + end].trim_end().to_string()
}

struct Build<'a> {
    ctx: &'a Ctx,
    kind: &'a str,
    scopes: &'a [Scope],
    reg: &'a Registered,
    declared_mcp: BTreeSet<String>,
    declared_plugins: BTreeSet<String>,
    global_instructions: Option<String>,
    /// Hook names each project checkout registers in its own `.claude/settings*.json`, by scope id.
    project_hooks: BTreeMap<String, Vec<String>>,
}

/// `+4 −1 lines` between a loaded file and its source, or `differs` when one cannot be read as text.
fn text_delta(loaded: &Path, source: &Path, rule: bool) -> String {
    match (files::read_text(loaded), files::read_text(source).map(|t| if rule { rule_head(&t) } else { t })) {
        (Some(l), Some(s)) => {
            let (only_l, only_s) = files::line_delta(&l, &s);
            format!("+{only_s} −{only_l} lines")
        }
        _ => "differs".into(),
    }
}

/// Hook names a project checkout registers in its own settings files. Names only.
pub fn project_hook_names(project: &Path) -> Vec<String> {
    let mut out = Vec::new();
    for rel in hooks::PROJECT_SETTINGS {
        for e in hooks::settings_entries(&project.join(rel)).unwrap_or_default() {
            if let Some(n) = e.name {
                if !out.contains(&n) {
                    out.push(n);
                }
            }
        }
    }
    out
}

impl Build<'_> {
    fn base(&self, scope: &Scope) -> Option<PathBuf> {
        if scope.is_global() {
            Some(self.ctx.home.join(".claude"))
        } else {
            scope.path.as_ref().map(|p| p.join(".claude"))
        }
    }

    fn delivery(&self, section: &str, row: &OptionRow, scope: &Scope) -> Delivery {
        let on = row.on(&scope.id);
        let name = row.name();
        let mut d = Delivery { scope: scope.id.clone(), on, state: if on { NOT_CHECKED } else { OFF }, detail: String::new(), loaded: None, locked: None, differs: String::new() };
        if on {
            d.locked = matrix::mandatory(section, &row.option, &row.tier).map(|s| s.to_string());
        }
        if self.kind == "runtimes" && !scope.is_global() {
            d.locked = Some("The engine reads runtime rows in the Global column only.".into());
            d.state = OFF;
            return d;
        }
        let Some(base) = self.base(scope) else {
            if on {
                d.detail = "This project has no checkout on this Mac.".into();
            }
            return d;
        };
        let source = row.source.as_ref().map(|s| self.ctx.rel(s));
        match self.kind {
            "hooks" => {
                // A hook is deployed when its script is in the runtime's hooks folder and the runtime's
                // settings register it. One without the other runs nothing.
                let Some(source) = source else { return d };
                let file = source.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
                let loaded = base.join("hooks").join(&file);
                let registered = if scope.is_global() {
                    self.reg.hooks.iter().any(|c| hook_name(c).as_deref() == Some(file.as_str()))
                } else {
                    self.project_hooks.get(&scope.id).map(|v| v.contains(&file)).unwrap_or(false)
                };
                let exists = loaded.is_file();
                d.loaded = Some(loaded.clone());
                if !on && !exists && !registered {
                    return d;
                }
                let same = exists && registered && same_file(&source, &loaded);
                let differs = if exists && !same { text_delta(&loaded, &source, false) } else { String::new() };
                let mut d = self.judge(d, on, exists && registered, same, "The deployed script differs from source.".into(), differs);
                let settings = if scope.is_global() { "~/.claude/settings.json".to_string() } else { ".claude/settings.json".to_string() };
                let folder = if scope.is_global() { "~/.claude/hooks".to_string() } else { ".claude/hooks".to_string() };
                if d.state == MISSING {
                    d.detail = match (exists, registered) {
                        (true, false) => format!("The script is in {folder} but {settings} does not register it. Run sync to register it."),
                        (false, true) => format!("{settings} registers it but the script is not in {folder}. Run sync to copy it."),
                        _ => format!("Not deployed: the script is not in {folder} and {settings} does not register it. Run sync to deliver it."),
                    };
                    d.differs = "not deployed".into();
                } else if d.state == UNMANAGED {
                    d.detail = format!("Deployed here ({settings}) but switched off in source.");
                }
                d
            }
            "skills" | "rules" | "agents" | "commands" => {
                let dir = loaded_dir(self.kind).unwrap();
                let Some(source) = source else { return d };
                if self.kind == "rules" && scope.is_global() && row.tier != "project" {
                    // Global and common rules reach a runtime as a digest inside its instruction file.
                    let file = self.ctx.home.join(".claude/CLAUDE.md");
                    d.loaded = Some(file.clone());
                    let present = self.global_instructions.as_deref().map(|t| t.contains(&format!("### {name}\n"))).unwrap_or(false);
                    let binding = files::read_text(&source).map(|t| rule_binding(&t)).unwrap_or_default();
                    let same = present && !binding.is_empty() && self.global_instructions.as_deref().map(|t| t.contains(&binding)).unwrap_or(false);
                    return self.judge(d, on, present, same, "Its digest in ~/.claude/CLAUDE.md differs from the rule's binding section.".into(), String::new());
                }
                let loaded = if self.kind == "skills" {
                    base.join(dir).join(name)
                } else {
                    base.join(dir).join(source.file_name().unwrap_or_default())
                };
                let present = loaded.exists();
                d.loaded = Some(loaded.clone());
                if !on && !present {
                    return d;
                }
                if self.kind == "skills" {
                    let src_dir = source.parent().map(|p| p.to_path_buf()).unwrap_or(source);
                    let (differing, total) = if present { tree_delta(&src_dir, &loaded) } else { (0, 0) };
                    self.judge(d, on, present, differing == 0, format!("{differing} of {total} files differ from source."), format!("{differing} of {total} files"))
                } else {
                    // A delivered rule is its binding section plus a pointer, so it is judged by the binding.
                    let rule = self.kind == "rules";
                    let binding = if rule { files::read_text(&source).map(|t| rule_binding(&t)).unwrap_or_default() } else { String::new() };
                    let same = present
                        && if rule && !binding.is_empty() {
                            files::read_text(&loaded).map(|t| t.contains(&binding)).unwrap_or(false)
                        } else {
                            same_file(&source, &loaded)
                        };
                    let differs = if present && !same { text_delta(&loaded, &source, rule) } else { String::new() };
                    self.judge(d, on, present, same, if rule { "The delivered rule's binding section differs from source.".into() } else { "The loaded copy differs from source.".into() }, differs)
                }
            }
            "mcp" => {
                let key = name.to_lowercase();
                let mut present = false;
                if scope.is_global() {
                    if let Some((_, file)) = self.reg.mcp_global.get(&key) {
                        present = true;
                        d.loaded = Some(crate::util::expand(file));
                    }
                } else if let Some(path) = &scope.path {
                    let own = crate::util::read_json::<Value>(&path.join(".mcp.json")).ok();
                    if keys_of(own.as_ref().and_then(|v| v.get("mcpServers"))).iter().any(|n| n.to_lowercase() == key) {
                        present = true;
                        d.loaded = Some(path.join(".mcp.json"));
                    } else if self.reg.mcp_project.get(&path.to_string_lossy().to_string()).map(|v| v.iter().any(|n| n.to_lowercase() == key)).unwrap_or(false) {
                        present = true;
                        d.loaded = Some(self.ctx.home.join(".claude.json"));
                    }
                }
                self.judge_registered(d, on, present, "Not registered with a runtime here.")
            }
            "plugins" => {
                let mut present = false;
                if scope.is_global() {
                    if let Some((file, _)) = self.reg.plugins.get(name) {
                        present = true;
                        d.loaded = Some(crate::util::expand(file));
                    }
                } else if let Some(path) = &scope.path {
                    let file = path.join(".claude/settings.json");
                    let enabled = crate::util::read_json::<Value>(&file).ok();
                    if keys_of(enabled.as_ref().and_then(|v| v.get("enabledPlugins"))).iter().any(|k| k.split('@').next() == Some(name)) {
                        present = true;
                        d.loaded = Some(file);
                    }
                }
                self.judge_registered(d, on, present, "Not installed or enabled here.")
            }
            "runtimes" => {
                let target = self.runtime_target(name);
                let present = target.as_ref().map(|t| t.is_dir()).unwrap_or(false);
                d.loaded = target;
                self.judge_registered(d, on, present, "Its folder does not exist on this Mac.")
            }
            "instructions" => {
                if section == "instruction-file" && scope.is_global() {
                    let loaded = self.ctx.home.join(".claude/CLAUDE.md");
                    let present = loaded.is_file();
                    let same = present && source.as_ref().map(|s| same_file(s, &loaded)).unwrap_or(false);
                    d.loaded = Some(loaded);
                    return self.judge(d, on, present, same, "~/.claude/CLAUDE.md differs from the source AGENTS.md.".into(), "differs".into());
                }
                if row.option == "project:AGENTS.md" && !scope.is_global() {
                    let src = self.ctx.rel(&format!("projects/roots/{}/AGENTS.md", scope.id));
                    let loaded = scope.path.as_ref().map(|p| p.join("AGENTS.md")).unwrap_or_default();
                    if !src.is_file() {
                        d.detail = format!("projects/roots/{}/AGENTS.md does not exist in source.", scope.id);
                        return d;
                    }
                    let present = loaded.is_file();
                    let same = present && same_file(&src, &loaded);
                    d.loaded = Some(loaded);
                    return self.judge(d, on, present, same, "The project's AGENTS.md differs from its source.".into(), "differs".into());
                }
                if on {
                    d.detail = "A group of files; see Agent files and Drift for each one.".into();
                }
                d
            }
            _ => d,
        }
    }

    fn judge(&self, mut d: Delivery, on: bool, present: bool, same: bool, drift_detail: String, differs: String) -> Delivery {
        match (on, present, same) {
            (true, true, true) => d.state = IN_SYNC,
            (true, true, false) => {
                d.state = DRIFTED;
                d.detail = drift_detail;
                d.differs = differs;
            }
            (true, false, _) => {
                d.state = MISSING;
                d.detail = "Switched on in source but not loaded here. Run sync to deliver it.".into();
                d.differs = "not loaded".into();
            }
            (false, true, _) => {
                d.state = UNMANAGED;
                d.detail = "Present here but switched off in source.".into();
                d.differs = "not in source for this scope".into();
            }
            (false, false, _) => d.state = OFF,
        }
        d
    }

    /// For things a runtime registers by name: present and declared is in sync whatever the switch says.
    fn judge_registered(&self, mut d: Delivery, on: bool, present: bool, missing: &str) -> Delivery {
        match (on, present) {
            (_, true) => {
                d.state = IN_SYNC;
                if !on {
                    d.detail = "Registered here by its own installer; the switch is off in source.".into();
                }
            }
            (true, false) => {
                d.state = MISSING;
                d.detail = missing.into();
                d.differs = "not loaded".into();
            }
            (false, false) => d.state = OFF,
        }
        d
    }

    fn runtime_target(&self, name: &str) -> Option<PathBuf> {
        let t = std::fs::read_to_string(self.ctx.rel("stratarc.toml")).ok()?.parse::<toml::Value>().ok()?;
        let target = t.get("runtimes")?.get(name)?.get("target")?.as_str()?.to_string();
        Some(match target.strip_prefix("~/") {
            Some(rest) => self.ctx.home.join(rest),
            None => PathBuf::from(target),
        })
    }
}

fn components(ctx: &Ctx) -> Value {
    crate::util::read_json::<Value>(&ctx.rel("components.json")).unwrap_or(json!({}))
}

fn component<'a>(components: &'a Value, list: &str, name: &str) -> Option<&'a Value> {
    components.get(list)?.as_array()?.iter().find(|e| e.get("name").and_then(|n| n.as_str()).map(|n| n.eq_ignore_ascii_case(name)).unwrap_or(false))
}

fn hook_registration(hooks_json: &Value, file: &str) -> Option<(String, String, Option<u64>)> {
    for (event, groups) in hooks_json.as_object()? {
        for g in groups.as_array().into_iter().flatten() {
            for h in g.get("hooks").and_then(|h| h.as_array()).into_iter().flatten() {
                let cmd = h.get("command").and_then(|c| c.as_str()).unwrap_or("");
                if hook_script(cmd).as_deref() == Some(file) {
                    return Some((event.clone(), g.get("matcher").and_then(|m| m.as_str()).unwrap_or("").to_string(), h.get("timeout").and_then(|t| t.as_u64())));
                }
            }
        }
    }
    None
}

fn hook_comment(text: &str) -> String {
    text.lines()
        .skip(1)
        .take_while(|l| l.starts_with('#'))
        .map(|l| l.trim_start_matches('#').trim())
        .collect::<Vec<_>>()
        .join(" ")
        .split(". ")
        .next()
        .unwrap_or("")
        .chars()
        .take(240)
        .collect()
}

fn event_label(section: &str) -> String {
    let words: Vec<String> = section.trim_start_matches("hooks-").split('-').map(|w| w.to_string()).collect();
    let mut s = words.join(" ");
    if let Some(first) = s.get_mut(0..1) {
        first.make_ascii_uppercase();
    }
    s
}

/// Every option of one matrix-backed kind, with its state in every scope.
pub fn options(ctx: &Ctx, snap: &Snapshot, scopes: &[Scope], kind: &str) -> Vec<Opt> {
    let reg = registered(ctx, kind);
    let comps = if matches!(kind, "mcp" | "plugins" | "hooks") { components(ctx) } else { json!({}) };
    let names = |list: &str| -> BTreeSet<String> {
        comps.get(list).and_then(|l| l.as_array()).into_iter().flatten().filter_map(|e| e.get("name").and_then(|n| n.as_str())).map(|n| n.to_lowercase()).collect()
    };
    let build = Build {
        ctx,
        kind,
        scopes,
        reg: &reg,
        declared_mcp: names("mcp_servers"),
        declared_plugins: names("plugins"),
        global_instructions: if kind == "rules" { files::read_text(&ctx.home.join(".claude/CLAUDE.md")) } else { None },
        project_hooks: if kind == "hooks" {
            scopes.iter().filter(|s| !s.is_global()).filter_map(|s| s.path.as_ref().map(|p| (s.id.clone(), project_hook_names(p)))).collect()
        } else {
            BTreeMap::new()
        },
    };
    // Hooks: the registry hooks/hooks.json is the primary list. A matrix row adds the delivery switches; a
    // hook declared with no row is still listed, with no switch to flip.
    let hooks_json = if kind == "hooks" { crate::util::read_json::<Value>(&ctx.rel("hooks/hooks.json")).unwrap_or(json!({})) } else { json!({}) };
    let declared: Vec<hooks::Entry> = if kind == "hooks" { hooks::entries(&hooks_json) } else { vec![] };
    let readme = if kind == "hooks" { hooks::readme_table(&files::read_text(&ctx.rel("docs/hooks/README.md")).unwrap_or_default()) } else { BTreeMap::new() };
    let matrix_rows: Vec<(String, OptionRow)> = snap.sections.iter().filter(|s| section_matches(kind, &s.id)).flat_map(|s| s.rows.iter().map(move |r| (s.id.clone(), r.clone()))).collect();
    let mut rows = matrix_rows;
    if kind == "hooks" {
        let in_matrix: BTreeSet<String> = rows.iter().filter_map(|(_, r)| r.source.as_deref().and_then(|s| s.rsplit('/').next()).map(|s| s.to_string())).collect();
        let mut added = BTreeSet::new();
        for e in declared.iter() {
            let Some(name) = &e.name else { continue };
            if in_matrix.contains(name) || !added.insert(name.clone()) {
                continue;
            }
            let stem = name.rsplit_once('.').map(|(s, _)| s).unwrap_or(name);
            rows.push((format!("hooks-{}", hooks::event_slug(&e.event)), OptionRow { option: format!("hook:{stem}"), source: Some(format!("hooks/{name}")), tier: String::new(), values: vec![] }));
        }
    }
    let mut seen: BTreeMap<String, usize> = BTreeMap::new();
    for (_, r) in &rows {
        *seen.entry(r.name().to_string()).or_default() += 1;
    }
    let mut out: Vec<Opt> = rows
        .par_iter()
        .map(|(section, row)| {
            let section = section.as_str();
            let name = row.name().to_string();
            let id = if seen.get(&name).copied().unwrap_or(0) > 1 { format!("{section}~{name}") } else { name.clone() };
            let mut deliveries: Vec<Delivery> = build.scopes.iter().filter(|s| s.is_global() || row.values.iter().any(|(c, _)| *c == s.id)).map(|s| build.delivery(section, row, s)).collect();
            // A hook declared in hooks.json with no matrix row has nothing to switch.
            let no_row = kind == "hooks" && row.values.is_empty();
            if no_row {
                for d in deliveries.iter_mut() {
                    d.locked = Some("Declared in hooks/hooks.json but has no row in control-plane.md, so there is no switch here. Add a row to deliver it.".into());
                }
            }
            let mut extra = Map::new();
            let mut description = String::new();
            let mut group = row.tier.clone();
            let source_text = row.source.as_ref().and_then(|s| files::read_text(&ctx.rel(s)));
            match kind {
                "skills" | "agents" | "commands" => {
                    if let Some(t) = &source_text {
                        let fm = files::frontmatter(t);
                        description = fm.iter().find(|(k, _)| k == "description").map(|(_, v)| v.clone()).filter(|v| !v.is_empty()).unwrap_or_else(|| files::first_paragraph(t));
                        for key in ["model", "tools", "argument-hint", "disable-model-invocation"] {
                            if let Some((_, v)) = fm.iter().find(|(k, _)| k == key) {
                                extra.insert(key.replace('-', "_"), json!(v));
                            }
                        }
                    }
                    if kind == "skills" {
                        if let Some(dir) = row.source.as_ref().and_then(|s| ctx.rel(s).parent().map(|p| p.to_path_buf())) {
                            extra.insert("files".into(), json!(tree_files(&dir).len()));
                        }
                    }
                }
                "rules" => {
                    description = source_text.as_deref().map(rule_binding).map(|b| b.lines().next().unwrap_or("").chars().take(240).collect()).unwrap_or_default();
                    extra.insert("tier".into(), json!(row.tier));
                }
                "hooks" => {
                    group = event_label(section);
                    description = source_text.as_deref().map(hook_comment).unwrap_or_default();
                    let file = row.source.as_deref().and_then(|s| s.rsplit('/').next()).unwrap_or("").to_string();
                    let registration = hook_registration(&hooks_json, &file);
                    let registered_here = build.reg.hooks.iter().any(|c| hook_name(c).as_deref() == Some(file.as_str()));
                    let in_projects: Vec<&String> = build.project_hooks.iter().filter(|(_, names)| names.contains(&file)).map(|(id, _)| id).collect();
                    let global_script = ctx.home.join(".claude/hooks").join(&file).is_file();
                    let deployed = registered_here && global_script;
                    let (tag, label) = hooks::deployment(registration.is_some(), deployed, false);
                    let documented = readme.get(&file).cloned().unwrap_or_default();
                    // What it writes: from its page when it has one, else from the script's own header.
                    let (writes, writes_from): (Vec<String>, Option<String>) = match &documented.doc {
                        Some(doc) => (files::read_text(&ctx.rel(doc)).map(|t| hooks::writes_in(&t)).unwrap_or_default(), Some(doc.clone())),
                        None => (source_text.as_deref().map(|t| hooks::writes_in(&hooks::header_comment(t))).unwrap_or_default(), row.source.clone()),
                    };
                    extra.insert("event".into(), json!(registration.as_ref().map(|r| hooks::event_words(&r.0)).unwrap_or_else(|| group.clone())));
                    extra.insert("eventName".into(), json!(registration.as_ref().map(|r| r.0.clone())));
                    extra.insert("matcher".into(), json!(registration.as_ref().map(|r| r.1.clone()).unwrap_or_default()));
                    extra.insert("timeoutSeconds".into(), json!(registration.as_ref().and_then(|r| r.2)));
                    extra.insert("registeredInSource".into(), json!(registration.is_some()));
                    extra.insert("registeredHere".into(), json!(registered_here));
                    extra.insert("registeredInProjects".into(), json!(in_projects));
                    extra.insert("scriptDeployed".into(), json!(global_script));
                    extra.insert("inMatrix".into(), json!(!row.values.is_empty()));
                    extra.insert("deployment".into(), json!(tag));
                    extra.insert("deploymentLabel".into(), json!(label));
                    extra.insert("blocks".into(), json!(documented.blocks));
                    extra.insert("blocksNote".into(), json!(documented.blocks_note));
                    extra.insert("doc".into(), json!(documented.doc));
                    extra.insert("writes".into(), json!(writes.iter().map(|p| json!({ "path": p, "from": writes_from })).collect::<Vec<_>>()));
                    extra.insert("writesCount".into(), json!(writes.len()));
                    extra.insert("writesKnown".into(), json!(documented.doc.is_some() || source_text.is_some()));
                    // The beads worker profile (decision record 048): the line where the script steps aside, or null when it runs in every session.
                    let skip = source_text.as_deref().and_then(hooks::worker_skip_line);
                    extra.insert("workerSkip".into(), json!(source_text.as_ref().map(|_| skip.is_some())));
                    extra.insert("workerSkipAt".into(), json!(skip.and_then(|n| row.source.as_ref().map(|s| format!("{s}:{n}")))));
                }
                "mcp" | "plugins" => {
                    let entry = component(&comps, if kind == "mcp" { "mcp_servers" } else { "plugins" }, &name);
                    description = entry.and_then(|e| e.get("description")).and_then(|d| d.as_str()).map(files::clean).unwrap_or_default();
                    group = entry.and_then(|e| e.get("owner")).and_then(|d| d.as_str()).unwrap_or("").to_string();
                    extra.insert("owner".into(), json!(group));
                    extra.insert("wanted".into(), entry.and_then(|e| e.get("wanted")).cloned().unwrap_or(Value::Null));
                    extra.insert("runtimes".into(), json!(entry.and_then(|e| e.get("runtimes")).and_then(|r| r.as_array()).map(|a| a.iter().filter_map(|x| x.as_str()).collect::<Vec<_>>().join(", ")).unwrap_or_default()));
                    extra.insert("declared".into(), json!(entry.is_some()));
                }
                "runtimes" => {
                    let table = std::fs::read_to_string(ctx.rel("stratarc.toml")).ok().and_then(|s| s.parse::<toml::Value>().ok());
                    let rt = table.as_ref().and_then(|t| t.get("runtimes")).and_then(|r| r.get(&name));
                    let target = rt.and_then(|r| r.get("target")).and_then(|t| t.as_str()).unwrap_or("").to_string();
                    let cli = match name.as_str() {
                        "claude" => Some("claude"),
                        "codex" => Some("codex"),
                        "cursor" => Some("cursor-agent"),
                        "opencode" => Some("opencode"),
                        "agy" | "antigravity" => Some("agy"),
                        _ => None,
                    };
                    description = format!("Renders into {target}");
                    extra.insert("target".into(), json!(target));
                    extra.insert("engineEnabled".into(), json!(rt.and_then(|r| r.get("enabled")).and_then(|e| e.as_bool())));
                    extra.insert("command".into(), json!(cli));
                    extra.insert("installed".into(), json!(cli.map(crate::util::has_tool)));
                    extra.insert("adapter".into(), json!(ctx.rel(&format!("adapters/{name}.py")).is_file()));
                }
                "instructions" => {
                    group = if section == "instruction-file" { "Shared".into() } else { "Per project".into() };
                    description = if section == "instruction-file" {
                        "The shared instruction file every runtime reads.".into()
                    } else {
                        format!("Each project's own {} from projects/roots/<project>/.", name)
                    };
                }
                _ => {}
            }
            Opt { id, name, kind: kind.to_string(), section: section.to_string(), option: row.option.clone(), group, description, source: row.source.clone(), managed: true, deliveries, extra }
        })
        .collect();
    out.extend(unmanaged(&build, &comps, &out, snap));
    out
}

/// Things loaded on this Mac that the source does not declare.
fn unmanaged(build: &Build, comps: &Value, known: &[Opt], snap: &Snapshot) -> Vec<Opt> {
    let ctx = build.ctx;
    let kind = build.kind;
    let mut out = Vec::new();
    let mut push = |scope: &Scope, name: String, loaded: Option<PathBuf>, detail: String, extra: Map<String, Value>| {
        out.push(Opt {
            id: format!("unmanaged:{}:{}", scope.id, name),
            name,
            kind: kind.to_string(),
            section: String::new(),
            option: String::new(),
            group: "Not in source".into(),
            description: detail.clone(),
            source: None,
            managed: false,
            deliveries: vec![Delivery {
                scope: scope.id.clone(),
                on: false,
                state: UNMANAGED,
                detail,
                loaded,
                locked: Some(if ADOPTABLE.contains(&kind) { "Not in source, so there is nothing to switch. Adopt it first.".into() } else { "Not in source, so there is nothing to switch. Add it to the source by hand first.".into() }),
                differs: "not in source".into(),
            }],
            extra,
        });
    };
    if let Some(dir) = loaded_dir(kind) {
        let known_names: BTreeSet<String> = known
            .iter()
            .map(|o| if kind == "skills" { o.name.clone() } else { o.source.as_deref().and_then(|s| s.rsplit('/').next()).unwrap_or(&o.name).to_string() })
            .collect();
        let retired: BTreeSet<String> = if kind == "rules" {
            crate::util::read_json::<Value>(&ctx.rel("rules/retired.json")).ok().and_then(|v| v.get("retired").and_then(|r| r.as_array()).cloned()).unwrap_or_default().iter().filter_map(|x| x.as_str().map(|s| s.to_string())).collect()
        } else {
            BTreeSet::new()
        };
        let _ = snap;
        for scope in build.scopes {
            let Some(base) = build.base(scope) else { continue };
            let Ok(entries) = std::fs::read_dir(base.join(dir)) else { continue };
            let mut names: Vec<(String, PathBuf)> = entries
                .flatten()
                .map(|e| (e.file_name().to_string_lossy().to_string(), e.path()))
                .filter(|(n, p)| !n.starts_with('.') && if kind == "skills" { p.is_dir() } else { p.is_file() })
                .collect();
            names.sort();
            for (name, path) in names {
                if known_names.contains(&name) {
                    continue;
                }
                // A checkout's other files are the project's own (or come from its root in source).
                // Only a retired rule there is something the source still has a say over.
                if !scope.is_global() && !retired.contains(&name) {
                    continue;
                }
                if kind == "skills" && scope.is_global() && skill_declared(comps, &name) {
                    continue;
                }
                let mut extra = Map::new();
                let detail = if retired.contains(&name) {
                    extra.insert("retired".into(), json!(true));
                    "A retired rule. The next sync removes it.".to_string()
                } else {
                    format!("Loaded from {} but not declared in source.", ctx.show(&path))
                };
                push(scope, name, Some(path), detail, extra);
            }
        }
    }
    let global = &build.scopes[0];
    if kind == "mcp" {
        for (key, (name, file)) in &build.reg.mcp_global {
            if !build.declared_mcp.contains(key) {
                push(global, name.clone(), Some(crate::util::expand(file)), format!("Registered in {file} with no components.json entry."), Map::new());
            }
        }
        for (path, names) in &build.reg.mcp_project {
            for name in names {
                if build.declared_mcp.contains(&name.to_lowercase()) {
                    continue;
                }
                let scope = build.scopes.iter().find(|s| s.path.as_ref().map(|p| p.to_string_lossy() == path.as_str()).unwrap_or(false));
                let folder = Path::new(path).file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
                let mut extra = Map::new();
                extra.insert("project".into(), json!(path));
                extra.insert("projectName".into(), json!(folder));
                push(scope.unwrap_or(global), format!("{name} ({folder})"), Some(ctx.home.join(".claude.json")), format!("Registered for {folder} in ~/.claude.json with no components.json entry."), extra);
            }
        }
    }
    if kind == "plugins" {
        for (name, (file, enabled)) in &build.reg.plugins {
            if !build.declared_plugins.contains(&name.to_lowercase()) {
                push(global, name.clone(), Some(crate::util::expand(file)), format!("{} in {file} with no components.json entry.", if *enabled { "Enabled" } else { "Installed" }), Map::new());
            }
        }
    }
    if kind == "hooks" {
        let source_files: BTreeSet<String> = known.iter().filter_map(|o| o.source.as_deref().and_then(|s| s.rsplit('/').next()).map(|s| s.to_string())).collect();
        let settings = ctx.home.join(".claude/settings.json");
        let registered = hooks::settings_entries(&settings).unwrap_or_default();
        let mut done = BTreeSet::new();
        let mut wanted_rows: Vec<Opt> = Vec::new();
        for cmd in &build.reg.hooks {
            // Only a short name is kept: a command line can carry anything.
            let Some(script) = hook_name(cmd) else { continue };
            if source_files.contains(&script) || !done.insert(script.clone()) {
                continue;
            }
            let (declared, detail, extra) = foreign_hook(comps, cmd, &script, "~/.claude/settings.json", &registered);
            if declared {
                // A wanted foreign hook is declared in components.json: its installer owns it, and it is listed so nothing deployed is hidden.
                wanted_rows.push(Opt {
                    id: format!("unmanaged:global:{script}"),
                    name: script.clone(),
                    kind: kind.to_string(),
                    section: String::new(),
                    option: String::new(),
                    group: "Foreign hook".into(),
                    description: detail.clone(),
                    source: None,
                    managed: false,
                    deliveries: vec![Delivery { scope: "global".into(), on: false, state: IN_SYNC, detail, loaded: Some(settings.clone()), locked: Some("Declared as a foreign hook in components.json; its own installer registers it.".into()), differs: String::new() }],
                    extra,
                });
                continue;
            }
            push(global, script, Some(settings.clone()), detail, extra);
        }
        out.extend(wanted_rows);
    }
    out
}

/// What components.json says about a hook command that is not in hooks.json: whether it is a wanted foreign
/// hook, the words for the row, and the fields the hooks table shows for it. Never the command text.
fn foreign_hook(comps: &Value, cmd: &str, script: &str, settings_file: &str, registered: &[hooks::Entry]) -> (bool, String, Map<String, Value>) {
    let foreign = comps.get("foreign_hooks").and_then(|f| f.as_array()).cloned().unwrap_or_default();
    let declared = foreign.iter().find(|f| f.get("match").and_then(|m| m.as_str()).map(|m| !m.is_empty() && cmd.contains(m)).unwrap_or(false));
    // A foreign hook counts as declared for Claude Code only when its entry wants it there (or names no runtimes).
    let for_claude = declared.and_then(|f| f.get("runtimes")).and_then(|r| r.as_array()).map(|r| r.iter().any(|x| x.as_str() == Some("claude"))).unwrap_or(true);
    let wanted = declared.and_then(|f| f.get("wanted")).and_then(|w| w.as_bool()) == Some(true) && for_claude;
    let mine: Vec<&hooks::Entry> = registered.iter().filter(|e| e.name.as_deref() == Some(script)).collect();
    let events: Vec<String> = mine.iter().map(|e| e.event.clone()).collect::<BTreeSet<_>>().into_iter().collect();
    let matcher = mine.iter().map(|e| e.matcher.clone()).find(|m| !m.is_empty()).unwrap_or_default();
    let (tag, label) = hooks::deployment(false, true, wanted);
    let detail = match (declared, wanted) {
        (Some(f), true) => format!("Declared in components.json as a wanted foreign hook ({}); registered in {settings_file} by its installer.", f.get("name").and_then(|n| n.as_str()).unwrap_or("foreign hook")),
        (Some(f), false) if !for_claude => format!(
            "Declared in components.json ({}) for {}, not for Claude Code, yet registered in {settings_file}.",
            f.get("name").and_then(|n| n.as_str()).unwrap_or("foreign hook"),
            f.get("runtimes").and_then(|r| r.as_array()).map(|r| r.iter().filter_map(|x| x.as_str()).collect::<Vec<_>>().join(", ")).unwrap_or_default()
        ),
        (Some(f), false) => format!("Declared in components.json as unwanted ({}), still registered in {settings_file}.", f.get("name").and_then(|n| n.as_str()).unwrap_or("foreign hook")),
        (None, _) => format!("Registered in {settings_file}; not in hooks/hooks.json and not a declared foreign hook."),
    };
    let mut extra = Map::new();
    extra.insert("event".into(), json!(events.iter().map(|e| hooks::event_words(e)).collect::<Vec<_>>().join(", ")));
    extra.insert("eventName".into(), json!(events.first()));
    extra.insert("events".into(), json!(events));
    extra.insert("matcher".into(), json!(matcher));
    extra.insert("timeoutSeconds".into(), json!(mine.iter().find_map(|e| e.timeout)));
    extra.insert("registeredInSource".into(), json!(false));
    extra.insert("registeredHere".into(), json!(settings_file.starts_with("~/.claude/")));
    extra.insert("registeredInProjects".into(), json!([] as [String; 0]));
    // The command names its own program; whether that file exists is not checked, so this is not known.
    extra.insert("scriptDeployed".into(), Value::Null);
    extra.insert("inMatrix".into(), json!(false));
    extra.insert("deployment".into(), json!(tag));
    extra.insert("deploymentLabel".into(), json!(label));
    extra.insert("blocks".into(), Value::Null);
    extra.insert("blocksNote".into(), json!(""));
    extra.insert("doc".into(), Value::Null);
    extra.insert("writes".into(), json!([] as [Value; 0]));
    extra.insert("writesCount".into(), json!(0));
    extra.insert("writesKnown".into(), json!(false));
    if let Some(f) = declared {
        extra.insert("foreignName".into(), f.get("name").cloned().unwrap_or(Value::Null));
        extra.insert("owner".into(), f.get("owner").cloned().unwrap_or(Value::Null));
        extra.insert("wanted".into(), json!(wanted));
    }
    (wanted, detail, extra)
}

/// Adds what the current project's own settings files register: a column for the declared hooks and a
/// row for each hook only the project registers. Only for a checkout MacBolt knows.
pub fn overlay_project_hooks(ctx: &Ctx, opts: &mut Vec<Opt>, project: &Path) -> Value {
    let name = project.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
    let mut files = Vec::new();
    let mut names: Vec<(String, String)> = Vec::new();
    for rel in hooks::PROJECT_SETTINGS {
        let file = project.join(rel);
        let entries = hooks::settings_entries(&file);
        files.push(json!({ "file": rel, "path": ctx.show(&file), "found": entries.is_some(), "hooks": entries.as_ref().map(|e| e.len()).unwrap_or(0) }));
        for e in entries.unwrap_or_default() {
            if let Some(n) = e.name {
                if !names.iter().any(|(x, _)| *x == n) {
                    names.push((n, rel.to_string()));
                }
            }
        }
    }
    let comps = components(ctx);
    let known: BTreeSet<String> = opts.iter().map(|o| o.name.clone()).collect();
    for o in opts.iter_mut() {
        let file = o.source.as_deref().and_then(|s| s.rsplit('/').next()).unwrap_or(&o.name).to_string();
        o.extra.insert("registeredInProject".into(), json!(names.iter().any(|(n, _)| *n == file)));
    }
    for (n, rel) in &names {
        if known.contains(n) {
            continue;
        }
        let file = project.join(rel);
        let registered = hooks::settings_entries(&file).unwrap_or_default();
        // The command is read only to match a foreign-hook declaration; it goes no further.
        let cmd = crate::util::read_json::<Value>(&file).ok().and_then(|s| {
            let mut cmds = Vec::new();
            walk_commands(s.get("hooks").unwrap_or(&Value::Null), &mut cmds);
            cmds.into_iter().find(|c| hook_name(c).as_deref() == Some(n.as_str()))
        }).unwrap_or_default();
        let shown = format!("{name}/{rel}");
        let (wanted, detail, mut extra) = foreign_hook(&comps, &cmd, n, &shown, &registered);
        extra.insert("registeredHere".into(), json!(false));
        extra.insert("registeredInProject".into(), json!(true));
        extra.insert("project".into(), json!(project.to_string_lossy()));
        extra.insert("projectName".into(), json!(name));
        extra.insert("settingsFile".into(), json!(ctx.show(&file)));
        // These rows have no record of their own: the project screen is where they lead.
        extra.insert("to".into(), json!(format!("/projects/{}", urlencode(&project.to_string_lossy()))));
        opts.push(Opt {
            id: format!("unmanaged:project:{n}"),
            name: n.clone(),
            kind: "hooks".into(),
            section: String::new(),
            option: String::new(),
            group: if wanted { "Foreign hook".into() } else { "Not in source".into() },
            description: detail.clone(),
            source: None,
            managed: false,
            deliveries: vec![Delivery { scope: format!("project:{name}"), on: false, state: if wanted { IN_SYNC } else { UNMANAGED }, detail, loaded: Some(file), locked: Some(format!("Registered by {name} in its own settings file; there is nothing to switch in the source.")), differs: if wanted { String::new() } else { "not in source".into() } }],
            extra,
        });
    }
    json!({ "project": project.to_string_lossy(), "projectName": name, "files": files, "hooks": names.len() })
}

/// True when components.json says a third party installer owns this skill.
fn skill_declared(comps: &Value, name: &str) -> bool {
    comps.get("third_party_skills").and_then(|l| l.as_array()).into_iter().flatten().any(|e| {
        let en = e.get("name").and_then(|n| n.as_str()).unwrap_or("");
        en == name || (!en.is_empty() && name.starts_with(&format!("{en}-")))
    })
}

/// Kinds whose loaded-but-not-in-source items Drift can adopt into the source. A hook is not one: its
/// command line can carry anything, so it is copied in by hand. `drift::resolutions` offers adopt by this list.
pub const ADOPTABLE: &[&str] = &["skills", "rules", "agents", "commands", "mcp", "plugins"];

fn suggested(opt: &Opt) -> Value {
    let item = format!("/config/item/{}/{}", opt.kind, urlencode(&opt.id));
    let first = |state: &str| opt.deliveries.iter().find(|d| d.state == state).map(|d| format!("/drift/{}", urlencode(&delivery_drift_id(opt, d))));
    // A row with no record of its own (a hook only a project registers) leads where it says.
    if let Some(to) = opt.extra.get("to").and_then(|t| t.as_str()) {
        return json!({ "label": "Open project", "to": to, "tone": "plain" });
    }
    match opt.state() {
        DRIFTED => json!({ "label": "Compare", "to": first(DRIFTED).unwrap_or(item), "tone": "primary" }),
        MISSING => json!({ "label": "Preview sync", "to": "/config/sync", "tone": "primary" }),
        UNMANAGED if !opt.managed && ADOPTABLE.contains(&opt.kind.as_str()) => json!({ "label": "Adopt", "to": first(UNMANAGED).unwrap_or(item), "tone": "primary" }),
        // Drift has no adopt step for this kind, so the row promises only the comparison.
        UNMANAGED if !opt.managed => json!({ "label": "Details", "to": first(UNMANAGED).unwrap_or(item), "tone": "plain" }),
        UNMANAGED => json!({ "label": "Switch on in source", "to": first(UNMANAGED).unwrap_or(item), "tone": "primary" }),
        _ if !opt.managed => json!({ "label": "Details", "to": item, "tone": "plain" }),
        // A protected source opens read only, so the row must not promise an edit.
        _ if opt.source.as_deref().map(files::protected).unwrap_or(false) => json!({ "label": "Open", "to": item, "tone": "plain" }),
        _ => json!({ "label": "Edit", "to": item, "tone": "plain" }),
    }
}

/// The id Drift lists this delivery under. Instruction files are listed there one by one, by their path.
pub fn delivery_drift_id(opt: &Opt, d: &Delivery) -> String {
    match (&d.loaded, opt.kind.as_str()) {
        (Some(path), "instructions") => drift_id("agentfile", &path.to_string_lossy(), &d.scope),
        _ => drift_id(&opt.kind, &opt.id, &d.scope),
    }
}

pub fn drift_id(kind: &str, id: &str, scope: &str) -> String {
    format!("{kind}|{id}|{scope}")
}

/// Percent-encodes one URL segment the way the page's `fmt.enc` does.
pub fn urlencode(s: &str) -> String {
    let mut out = String::new();
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || b"-_.!~*'()".contains(&b) {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

pub fn opt_json(ctx: &Ctx, opt: &Opt, dates: &BTreeMap<String, (String, String)>) -> Value {
    let mut on = Map::new();
    let mut states = Map::new();
    let mut locked = Map::new();
    let mut details = Map::new();
    for d in &opt.deliveries {
        on.insert(d.scope.clone(), json!(d.on));
        states.insert(d.scope.clone(), json!(d.state));
        if let Some(why) = &d.locked {
            locked.insert(d.scope.clone(), json!(why));
        }
        if !d.detail.is_empty() {
            details.insert(d.scope.clone(), json!(d.detail));
        }
    }
    let global = opt.delivery("global");
    let date_key = opt.source.as_deref().map(|s| if opt.kind == "skills" { s.to_string() } else { s.to_string() });
    let when = date_key.as_ref().and_then(|k| dates.get(k));
    let mut v = json!({
        "id": opt.id,
        "name": opt.name,
        "kind": opt.kind,
        "group": opt.group,
        "description": opt.description,
        "source": opt.source.as_ref().map(|s| ctx.show(&ctx.rel(s))),
        "sourceRel": opt.source,
        "loaded": opt.deliveries.iter().find(|d| d.scope == "global").or(opt.deliveries.first()).and_then(|d| d.loaded.as_ref()).map(|p| ctx.show(p)),
        "state": opt.state(),
        "detail": global.map(|d| d.detail.clone()).filter(|d| !d.is_empty()).or_else(|| opt.deliveries.iter().find(|d| d.state == opt.state()).map(|d| d.detail.clone())).unwrap_or_default(),
        "managed": opt.managed,
        "suggested": suggested(opt),
        "on": on,
        "states": states,
        "locked": locked,
        "details": details,
        "deliveredTo": opt.deliveries.iter().filter(|d| d.on).count(),
        "pending": opt.deliveries.iter().filter(|d| d.state == DRIFTED || d.state == MISSING).count(),
        "changed": when.map(|w| w.0.clone()),
        "added": when.map(|w| w.1.clone()),
    });
    if let Some(o) = v.as_object_mut() {
        for (k, x) in &opt.extra {
            o.insert(k.clone(), x.clone());
        }
    }
    v
}

fn counts(opts: &[Opt]) -> Value {
    let n = |s: &str| opts.iter().filter(|o| o.state() == s).count();
    json!({ "total": opts.len(), "inSync": n(IN_SYNC), "drifted": n(DRIFTED), "missing": n(MISSING), "unmanaged": n(UNMANAGED), "off": n(OFF), "notChecked": n(NOT_CHECKED) })
}

/// `config.inventory {kind}` for the kinds the matrix holds.
/// The table for one kind, with the current project's own settings files read as a fourth hook source when
/// `project` names a checkout MacBolt knows. Other kinds ignore it.
pub fn matrix_inventory_for(ctx: &Ctx, kind: &str, project: Option<&Path>) -> Result<Value> {
    let snap = ctx.snapshot()?;
    let scopes = files::scopes(ctx, &snap);
    let mut opts = options(ctx, &snap, &scopes, kind);
    let mut project_section = Value::Null;
    if kind == "hooks" {
        let in_control_plane = |p: &Path| scopes.iter().any(|s| s.path.as_deref() == Some(p));
        project_section = match project {
            Some(p) if in_control_plane(p) || crate::util::is_known_project(p) => overlay_project_hooks(ctx, &mut opts, p),
            Some(p) => json!({ "project": p.to_string_lossy(), "projectName": p.file_name().map(|n| n.to_string_lossy().to_string()), "files": [], "hooks": 0, "unknown": true }),
            None => Value::Null,
        };
    }
    let dates = files::last_changed(ctx);
    // A project column is worth showing when something is switched on there or needs attention there.
    let overrides: Vec<&str> = scopes
        .iter()
        .filter(|s| !s.is_global())
        .filter(|s| opts.iter().filter_map(|o| o.delivery(&s.id)).any(|d| d.on || [DRIFTED, MISSING, UNMANAGED].contains(&d.state)))
        .map(|s| s.id.as_str())
        .collect();
    let used: Vec<&Scope> = scopes.iter().filter(|s| s.is_global() || opts.iter().any(|o| o.delivery(&s.id).is_some())).collect();
    Ok(json!({
        "available": true,
        "kind": kind,
        "label": kind_label(kind),
        "sourceRoot": ctx.show(&ctx.root),
        "matrixFile": ctx.show(&ctx.rel(matrix::MATRIX_FILE)),
        "scopes": used.iter().map(|s| s.to_json()).collect::<Vec<_>>(),
        "overrideScopes": overrides,
        "options": opts.iter().map(|o| opt_json(ctx, o, &dates)).collect::<Vec<_>>(),
        "counts": counts(&opts),
        "pending": opts.iter().map(|o| o.deliveries.iter().filter(|d| d.state == DRIFTED || d.state == MISSING).count()).sum::<usize>(),
        "project": project_section,
        "deployment": if kind == "hooks" { json!(deployment_counts(&opts)) } else { Value::Null },
    }))
}

/// How many hooks stand in each deployment state.
fn deployment_counts(opts: &[Opt]) -> Map<String, Value> {
    let mut m: BTreeMap<String, usize> = BTreeMap::new();
    for o in opts {
        if let Some(tag) = o.extra.get("deployment").and_then(|t| t.as_str()) {
            *m.entry(tag.to_string()).or_default() += 1;
        }
    }
    m.into_iter().map(|(k, v)| (k, json!(v))).collect()
}

/// What a permission rule lets an agent do, in plain words.
pub fn permission_does(rule: &str) -> (&'static str, String) {
    let tool = rule.split('(').next().unwrap_or(rule).trim().to_string();
    let does = match tool.as_str() {
        "Bash" => "Run a command",
        "Read" | "Glob" | "Grep" | "LS" => "Read files",
        "Edit" | "Write" | "MultiEdit" | "NotebookEdit" => "Change files",
        "WebFetch" | "WebSearch" => "Fetch web pages",
        t if t.starts_with("mcp__") => "Use a connected tool",
        _ => "Use a tool",
    };
    (does, tool)
}

const PERMISSION_GROUPS: &[(&str, &str)] = &[("allow", "Always allowed"), ("ask", "Asks first"), ("deny", "Always blocked")];

fn string_list(v: Option<&Value>, key: &str) -> Vec<String> {
    v.and_then(|x| x.get(key)).and_then(|x| x.as_array()).into_iter().flatten().filter_map(|x| x.as_str().map(|s| s.to_string())).collect()
}

/// `config.inventory {kind: "permissions"}`: the three lists, checked against what Claude Code has loaded.
pub fn permissions_inventory(ctx: &Ctx) -> Result<Value> {
    let file = ctx.rel("permissions.json");
    let source: Value = crate::util::read_json(&file)?;
    let reg = registered(ctx, "permissions");
    let dates = files::last_changed(ctx);
    let mut rules = Vec::new();
    let mut pending = 0;
    for (key, action) in PERMISSION_GROUPS {
        let loaded = string_list(reg.permissions.as_ref(), key);
        let declared = string_list(Some(&source), key);
        for rule in &declared {
            let (does, tool) = permission_does(rule);
            let state = if loaded.contains(rule) { IN_SYNC } else { MISSING };
            pending += usize::from(state == MISSING);
            rules.push(json!({
                "id": format!("{key}:{rule}"), "rule": files::clean(rule), "group": key, "action": action, "does": does, "tool": tool,
                "scope": "Global", "state": state, "source": "permissions.json", "managed": true,
                "suggested": if state == MISSING { json!({ "label": "Preview sync", "to": "/config/sync", "tone": "primary" }) } else { json!({ "label": "Edit", "to": format!("/config/item/permissions/{}", urlencode(&format!("{key}:{rule}"))), "tone": "plain" }) },
            }));
        }
        for rule in loaded.iter().filter(|r| !declared.contains(r)) {
            let (does, tool) = permission_does(rule);
            rules.push(json!({
                "id": format!("{key}:{rule}"), "rule": files::clean(rule), "group": key, "action": action, "does": does, "tool": tool,
                "scope": "Global", "state": UNMANAGED, "source": "~/.claude/settings.json", "managed": false,
                "suggested": json!({ "label": "Review", "to": format!("/config/item/permissions/{}", urlencode(&format!("{key}:{rule}"))), "tone": "plain" }),
            }));
        }
    }
    let setting = |k: &str| source.get(k).cloned().unwrap_or(Value::Null);
    let audit = crate::util::read_json::<Value>(&ctx.rel("workbench/control-plane/data/project-permissions.json")).ok();
    let repos: BTreeMap<String, String> = crate::util::find_repos()
        .into_iter()
        .filter_map(|p| Some((p.file_name()?.to_str()?.to_string(), p.to_str()?.to_string())))
        .collect();
    let projects: Vec<Value> = audit
        .as_ref()
        .and_then(|a| a.get("projects"))
        .and_then(|p| p.as_array())
        .into_iter()
        .flatten()
        .map(|p| {
            json!({
                "name": p.get("project"),
                "project": p.get("project").and_then(|n| n.as_str()).and_then(|n| repos.get(n)),
                "status": p.get("status"),
                "inherits": p.get("inherits_user_level"),
                "sandbox": p.pointer("/effective/claude_sandbox/value"),
                "sandboxFrom": p.pointer("/effective/claude_sandbox/from"),
                "codexSandbox": p.pointer("/effective/codex_sandbox_mode/value"),
                "codexFrom": p.pointer("/effective/codex_sandbox_mode/from"),
                "ownLevels": p.get("levels").and_then(|l| l.as_object()).map(|l| l.keys().cloned().collect::<Vec<_>>().join(", ")).unwrap_or_default(),
            })
        })
        .collect();
    Ok(json!({
        "available": true,
        "kind": "permissions",
        "label": "Permission",
        "source": ctx.show(&file),
        "sourceRel": "permissions.json",
        "loaded": "~/.claude/settings.json",
        "loadedFound": reg.has_settings,
        "changed": dates.get("permissions.json").map(|d| d.0.clone()),
        "settings": [
            { "field": "Default mode", "value": setting("defaultMode"), "key": "defaultMode" },
            { "field": "Codex approval policy", "value": setting("codexApprovalPolicy"), "key": "codexApprovalPolicy" },
            { "field": "Codex approvals reviewer", "value": setting("codexApprovalsReviewer"), "key": "codexApprovalsReviewer" },
            { "field": "Sandbox", "value": setting("sandboxEnabled"), "key": "sandboxEnabled" },
            { "field": "Block reads outside the working folder", "value": setting("blockReadsOutsideWorkingDirectories"), "key": "blockReadsOutsideWorkingDirectories" },
            { "field": "Policy version", "value": setting("policyVersion"), "key": "policyVersion" },
            { "field": "Extra folders agents may use", "value": string_list(Some(&source), "additionalDirectories").join(", "), "key": "additionalDirectories" },
        ],
        "options": rules,
        "counts": {
            "allow": string_list(Some(&source), "allow").len(),
            "ask": string_list(Some(&source), "ask").len(),
            "deny": string_list(Some(&source), "deny").len(),
        },
        "pending": pending,
        "projects": projects,
        "projectsGenerated": audit.as_ref().and_then(|a| a.get("generated")).cloned(),
        "projectsSource": "workbench/control-plane/data/project-permissions.json",
    }))
}

/// `config.inventory {kind: "models"}`: the catalog in `models/index.json`.
/// Each agent definition and the model its frontmatter names.
pub fn agent_models(ctx: &Ctx) -> Vec<(String, String)> {
    std::fs::read_dir(ctx.rel("agents"))
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| {
            let text = files::read_text(&e.path())?;
            let model = files::frontmatter(&text).into_iter().find(|(k, _)| k == "model")?.1;
            Some((e.path().file_stem()?.to_string_lossy().to_string(), model))
        })
        .collect()
}

/// The agents whose frontmatter names this model, by family or exact id.
pub fn agents_using(agents: &[(String, String)], family: &str, model_id: &str) -> Vec<String> {
    agents.iter().filter(|(_, model)| !model.is_empty() && (family.ends_with(model.as_str()) || model_id == model)).map(|(a, _)| a.clone()).collect()
}

pub fn models_inventory(ctx: &Ctx) -> Result<Value> {
    let index: Value = crate::util::read_json(&ctx.rel("models/index.json"))?;
    let dates = files::last_changed(ctx);
    let agents = agent_models(ctx);
    let mut rows = Vec::new();
    for (id, m) in index.get("models").and_then(|m| m.as_object()).into_iter().flatten() {
        let s = |k: &str| m.get(k).and_then(|v| v.as_str()).unwrap_or("").to_string();
        let provider = s("provider");
        let source = format!("models/{provider}.json");
        let family = s("family");
        let used_by = agents_using(&agents, &family, &s("model_id"));
        rows.push(json!({
            "id": id,
            "name": s("display_name"),
            "kind": "models",
            "group": provider,
            "provider": provider,
            "modelId": s("model_id"),
            "family": family,
            "status": s("status"),
            "contextWindow": m.get("context_window"),
            "maxOutput": m.get("max_output_tokens"),
            "inputPerMtok": m.pointer("/pricing/input_per_mtok_usd"),
            "outputPerMtok": m.pointer("/pricing/output_per_mtok_usd"),
            "free": m.pointer("/pricing/free"),
            "efforts": m.pointer("/reasoning/efforts").and_then(|e| e.as_array()).map(|a| a.iter().filter_map(|x| x.as_str()).collect::<Vec<_>>().join(", ")).unwrap_or_default(),
            "lastVerified": s("last_verified"),
            "description": s("strengths"),
            "usedBy": used_by.join(", "),
            "usedByAgents": used_by,
            "aliases": index.get("aliases").and_then(|a| a.as_object()).map(|a| a.iter().filter(|(_, ids)| ids.as_array().map(|x| x.iter().any(|v| v.as_str() == Some(id.as_str()))).unwrap_or(false)).map(|(k, _)| k.clone()).collect::<Vec<_>>()).unwrap_or_default(),
            "source": ctx.show(&ctx.rel(&source)),
            "sourceRel": source,
            "changed": dates.get(&source).map(|d| d.0.clone()),
            "state": if ctx.rel(&source).is_file() { IN_SYNC } else { MISSING },
            "managed": true,
            "suggested": { "label": "Edit", "to": format!("/config/item/models/{}", urlencode(id)), "tone": "plain" },
        }));
    }
    Ok(json!({
        "available": true,
        "kind": "models",
        "label": "Model",
        "source": ctx.show(&ctx.rel("models/index.json")),
        "options": rows,
        "aliases": index.get("aliases").and_then(|a| a.as_object()).map(|a| a.len()).unwrap_or(0),
        "aliasList": index.get("aliases").and_then(|a| a.as_object()).map(|a| a.iter().map(|(k, ids)| json!({ "alias": k, "models": ids })).collect::<Vec<_>>()).unwrap_or_default(),
        "pending": 0,
    }))
}

/// The inventory of one kind. The current project, when given, is a fourth source for the hooks table.
pub fn inventory_for(ctx: &Ctx, kind: &str, project: Option<&Path>) -> Result<Value> {
    match kind {
        "permissions" => permissions_inventory(ctx),
        "models" => models_inventory(ctx),
        k if KINDS.contains(&k) => matrix_inventory_for(ctx, k, project),
        other => Err(anyhow!("{other} is not a kind of configuration. Use one of: {}.", KINDS.join(", "))),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_the_script_of_a_hook_command() {
        assert_eq!(hook_script("$HOME/.claude/hooks/guardline-pre-tool-use.sh").as_deref(), Some("guardline-pre-tool-use.sh"));
        assert_eq!(hook_script("node \"/x/y/hook.js\" --flag").as_deref(), Some("hook.js"));
        assert_eq!(hook_script("echo hi"), None);
    }

    #[test]
    fn reads_a_rule_binding_and_permission_words() {
        assert_eq!(rule_binding("# r\n\n## binding\n\nDo the thing.\n\nAlways.\n\n## more\n\nx\n"), "Do the thing.\n\nAlways.");
        assert_eq!(permission_does("Bash(sudo *)"), ("Run a command", "Bash".to_string()));
        assert_eq!(permission_does("Read(~/projects/**)").0, "Read files");
        assert_eq!(permission_does("mcp__vercel__deploy").0, "Use a connected tool");
        assert_eq!(urlencode("a b/c|d"), "a%20b%2Fc%7Cd");
    }
}
