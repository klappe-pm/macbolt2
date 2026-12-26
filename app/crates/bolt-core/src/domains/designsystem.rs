//! designsystem: the connection to the operator's design system (`@klappe/design-system`).
//!
//! Reads which projects use it, on which release, whether their generated files are current, what
//! `ds lint` reports and which shared parts they use. Changes (`ds sync`, upgrading the vendored
//! release, adopting it in a terminal) go through `util::guard`. Commands are prefixed `ds.`.
//!
//! For the dependencies domain, two helpers built from what `ds.status` and `ds.componentControl`
//! already compute (the five-minute status cache is used when it is fresh; nothing new is scanned):
//!
//! - `project_versions() -> Vec<(project path, version in use, latest release, behind)>`: one entry per
//!   project that uses the design system and names a version. `latest` is "" when the checkout is not on
//!   this Mac; `behind` is false when it cannot be worked out.
//! - `component_usage() -> Vec<(component id, project path, version)>`: one entry per (component, project).
//!   Ids are namespaced: `part:<id>` for a design-system part (version = the project's design-system
//!   version, "" when unknown) and `shared:<name>` for a shared component switched on in the
//!   shared-components register (version = the component's own version, "" when unknown). A register
//!   project that is not on this Mac is reported by the path as written in the register (`~/...`).

mod control;
mod parse;

use crate::util::{self, Preview};
use anyhow::{anyhow, Result};
use parse::{Finding, PartSource};
use rayon::prelude::*;
use serde_json::{json, Map, Value};
use std::collections::BTreeMap;
use std::path::{Component, Path, PathBuf};
use std::time::SystemTime;

const PACKAGE: &str = "@klappe/design-system";
const SKIP_DIRS: &[&str] = &["node_modules", "dist", "build", "out", "coverage", "target", "Library", "vendor"];
const SOURCE_EXT: &[&str] = &["tsx", "jsx", "ts", "js", "mjs", "cjs", "html", "htm", "vue", "svelte"];
const CACHE_SECS: u64 = 300;
const MAX_SOURCE_FILES: usize = 4000;
const MAX_SOURCE_BYTES: u64 = 400_000;

/// The shared-components checkout and the command line of one of its components, for a domain that asks that
/// component. The first is `None` with no checkout, the second when the checkout does not have the component.
pub(crate) fn shared_component(name: &str) -> (Option<PathBuf>, Option<PathBuf>) {
    let repo = control::checkout();
    let cli = repo.as_deref().and_then(|r| control::command_of(r, name));
    (repo, cli)
}

pub fn dispatch(cmd: &str, args: &Value) -> Option<Result<Value>> {
    match cmd {
        "ds.status" => Some(status(args)),
        "ds.get" => Some(get(args)),
        "ds.parts" => Some(parts(args)),
        "ds.part" => Some(part(args)),
        "ds.releases" => Some(releases(args)),
        "ds.commits" => Some(commits(args)),
        "ds.adopt" => Some(adopt(args)),
        "ds.allow" => Some(allow(args)),
        "ds.check" => Some(check(args)),
        "ds.lint" => Some(lint(args)),
        "ds.sync" => Some(sync(args)),
        "ds.upgrade" => Some(upgrade(args)),
        "ds.openDesign" => Some(open_design(args)),
        "ds.openFile" => Some(open_file(args)),
        "ds.refresh" => Some(refresh(args)),
        "ds.componentControl" => Some(control::overview(args)),
        "ds.controlProject" => Some(control::project(args)),
        "ds.controlPlan" => Some(control::plan(args)),
        "ds.controlApply" => Some(control::apply(args)),
        _ => None,
    }
}

// ---------------------------------------------------------------------------------------------
// Small helpers

fn iso(t: SystemTime) -> String {
    chrono::DateTime::<chrono::Utc>::from(t).to_rfc3339_opts(chrono::SecondsFormat::Secs, true)
}

fn modified(path: &Path) -> Option<String> {
    std::fs::metadata(path).ok()?.modified().ok().map(iso)
}

fn name_of(path: &Path) -> String {
    path.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default()
}

/// Resolves `..` and `.` without touching the disk, so paths that do not exist yet still compare.
fn clean(path: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for c in path.components() {
        match c {
            Component::ParentDir => {
                out.pop();
            }
            Component::CurDir => {}
            other => out.push(other.as_os_str()),
        }
    }
    out
}

/// `to` as written from inside `from_dir`: "./vendor/x.tgz" or "../../vendor/x.tgz".
fn relative(from_dir: &Path, to: &Path) -> String {
    let from: Vec<_> = clean(from_dir).components().map(|c| c.as_os_str().to_owned()).collect();
    let dest: Vec<_> = clean(to).components().map(|c| c.as_os_str().to_owned()).collect();
    let shared = from.iter().zip(dest.iter()).take_while(|(a, b)| a == b).count();
    let mut parts: Vec<String> = vec!["..".to_string(); from.len() - shared];
    parts.extend(dest[shared..].iter().map(|p| p.to_string_lossy().to_string()));
    let joined = parts.join("/");
    if joined.starts_with("..") { joined } else { format!("./{joined}") }
}

fn rel_display(base: &Path, path: &Path) -> String {
    match clean(path).strip_prefix(clean(base)) {
        Ok(r) if r.as_os_str().is_empty() => ".".to_string(),
        Ok(r) => r.to_string_lossy().to_string(),
        Err(_) => util::tilde(path),
    }
}

fn skip_dir(name: &str) -> bool {
    name.starts_with('.') || SKIP_DIRS.contains(&name) || name.ends_with(".worktrees")
}

/// A linked git worktree has a `.git` file, not a folder. They repeat their main checkout.
/// `path` when it stays inside the project, links followed; else a name that does not exist, so a
/// `ds.config.json` that points at a file elsewhere on this Mac shows nothing.
fn held(repo: &Path, path: PathBuf) -> PathBuf {
    let inside = match (path.canonicalize(), repo.canonicalize()) {
        (Ok(real), Ok(root)) => real.starts_with(root),
        _ => path.starts_with(clean(repo)),
    };
    if inside { path } else { repo.join(".outside-this-project") }
}

fn is_worktree(repo: &Path) -> bool {
    repo.join(".git").is_file()
}

// ---------------------------------------------------------------------------------------------
// The design system itself

struct PartInfo {
    id: String,
    path: PathBuf,
    source: PartSource,
}

struct System {
    root: PathBuf,
    /// The highest version with a tarball in `releases/` (else the package version).
    latest: Option<String>,
    /// Every known version, newest first: changelog headings and release files.
    versions: Vec<String>,
    parts: Vec<PartInfo>,
}

impl System {
    /// "Button" to the part file that renders it ("button").
    fn materials(&self) -> BTreeMap<String, String> {
        let mut map = BTreeMap::new();
        for p in &self.parts {
            for m in &p.source.materials {
                map.entry(m.clone()).or_insert_with(|| p.id.clone());
            }
        }
        map
    }

    fn tarball(&self, version: &str) -> PathBuf {
        self.root.join("releases").join(format!("{}{version}.tgz", parse::TARBALL_PREFIX))
    }
}

pub fn is_system_root(path: &Path) -> bool {
    path.join("bin/ds.mjs").is_file()
        && util::read_json::<Value>(&path.join("package.json")).ok().and_then(|v| v.get("name").and_then(|n| n.as_str()).map(|n| n == PACKAGE)).unwrap_or(false)
}

/// The checkout of the design system: a project named `design-system` that holds the `ds` command line.
/// The `designSystemRoot` setting wins when it holds the real thing; a folder without the `ds` command line is ignored.
fn system_root(repos: &[PathBuf]) -> Option<PathBuf> {
    if let Some(set) = util::settings().get("designSystemRoot").and_then(|v| v.as_str()).map(str::trim).filter(|s| !s.is_empty()) {
        let p = util::expand(set);
        if is_system_root(&p) {
            return Some(p);
        }
    }
    repos
        .iter()
        .filter(|p| !is_worktree(p))
        .find(|p| name_of(p) == "design-system" && is_system_root(p))
        .cloned()
        .or_else(|| util::find_checkout(&util::home(), "design-system", is_system_root))
}

fn release_files(root: &Path) -> Vec<(String, PathBuf)> {
    let mut out: Vec<(String, PathBuf)> = std::fs::read_dir(root.join("releases"))
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| parse::tarball_version(&e.file_name().to_string_lossy()).map(|v| (v, e.path())))
        .collect();
    out.sort_by(|a, b| parse::parse_version(&b.0).cmp(&parse::parse_version(&a.0)));
    out
}

fn load_system(root: &Path) -> System {
    let files = release_files(root);
    let package_version = util::read_json::<Value>(&root.join("package.json")).ok().and_then(|v| v.get("version").and_then(|n| n.as_str()).map(String::from));
    let latest = files.first().map(|(v, _)| v.clone()).or_else(|| package_version.clone());
    let mut versions: Vec<String> = files.iter().map(|(v, _)| v.clone()).collect();
    if let Ok(text) = std::fs::read_to_string(root.join("CHANGELOG.md")) {
        versions.extend(parse::parse_changelog(&text).into_iter().map(|e| e.version));
    }
    versions.extend(package_version);
    parse::sort_versions_desc(&mut versions);
    let mut parts: Vec<PartInfo> = std::fs::read_dir(root.join("src/parts"))
        .into_iter()
        .flatten()
        .flatten()
        .filter(|e| e.path().extension().map(|x| x == "tsx").unwrap_or(false))
        .filter_map(|e| {
            let path = e.path();
            let text = std::fs::read_to_string(&path).ok()?;
            Some(PartInfo { id: path.file_stem()?.to_string_lossy().to_string(), path, source: parse::parse_part(&text) })
        })
        .collect();
    parts.sort_by(|a, b| a.id.cmp(&b.id));
    System { root: root.to_path_buf(), latest, versions, parts }
}

fn no_system() -> Value {
    json!({
        "available": false,
        "reason": "The design system checkout was not found",
        "fix": "Clone klappe-pm/design-system into one of your project folders.",
    })
}

// ---------------------------------------------------------------------------------------------
// Where one project keeps its design sources

#[derive(Clone)]
struct Reference {
    /// The package.json that holds it.
    file: PathBuf,
    /// "dependencies", "devDependencies" or "peerDependencies".
    section: String,
    spec: String,
    version: Option<String>,
}

struct Loc {
    repo: PathBuf,
    /// The folder `ds` runs in: where `ds.config.json` (or the dependency) lives. Often a subfolder.
    root: PathBuf,
    config_file: Option<PathBuf>,
    config: Value,
    other_roots: Vec<PathBuf>,
    design_file: PathBuf,
    has_frontmatter: bool,
    preset: Option<String>,
    refs: Vec<Reference>,
    /// Vendored release files, newest first.
    vendor: Vec<(String, PathBuf)>,
    has_package: bool,
}

impl Loc {
    fn adopted(&self) -> bool {
        self.config_file.is_some() || !self.refs.is_empty() || !self.vendor.is_empty()
    }

    fn state(&self) -> &'static str {
        if self.adopted() {
            "adopted"
        } else if self.has_frontmatter {
            "partial"
        } else {
            "none"
        }
    }

    /// One generated file: `spec`, `css`, `tailwind` or `copy`. `ds.config.json` may move each.
    fn output(&self, kind: &str) -> PathBuf {
        if let Some(p) = self.config.get("files").and_then(|f| f.get(kind)).and_then(|p| p.as_str()) {
            return held(&self.repo, clean(&self.root.join(p)));
        }
        let out = self.config.get("out").and_then(|o| o.as_str()).unwrap_or("design");
        let file = match kind {
            "spec" => "spec.json",
            "css" => "ds.css",
            "tailwind" => "tailwind.css",
            _ => "copy.json",
        };
        held(&self.repo, clean(&self.root.join(out).join(file)))
    }

    /// The version this project asks for: its `file:` reference, else what is installed, else nothing.
    fn version(&self) -> Option<String> {
        self.refs.iter().find_map(|r| r.version.clone()).or_else(|| self.installed())
    }

    fn installed(&self) -> Option<String> {
        self.ancestors().find_map(|dir| {
            let v: Value = util::read_json(&dir.join("node_modules").join(PACKAGE).join("package.json")).ok()?;
            v.get("version").and_then(|s| s.as_str()).map(String::from)
        })
    }

    /// The design root, then each folder above it up to the project folder.
    fn ancestors(&self) -> impl Iterator<Item = &Path> {
        let repo = self.repo.clone();
        self.root.ancestors().take_while(move |p| p.starts_with(&repo))
    }

    /// The project's own installed `ds`.
    fn ds_bin(&self) -> Option<PathBuf> {
        self.ancestors().map(|d| d.join("node_modules/.bin/ds")).find(|p| p.exists())
    }
}

fn config_roots(repo: &Path) -> Vec<PathBuf> {
    let mut found = Vec::new();
    if repo.join("ds.config.json").is_file() {
        found.push(repo.to_path_buf());
    }
    let mut level: Vec<PathBuf> = vec![repo.to_path_buf()];
    for _ in 0..2 {
        let mut next = Vec::new();
        for dir in level.iter().take(200) {
            let Ok(entries) = std::fs::read_dir(dir) else { continue };
            let mut children: Vec<PathBuf> = entries
                .flatten()
                .filter(|e| e.file_type().map(|t| t.is_dir()).unwrap_or(false) && !skip_dir(&e.file_name().to_string_lossy()))
                .map(|e| e.path())
                .filter(|p| !p.join(".git").exists())
                .collect();
            children.sort();
            for child in children {
                if child.join("ds.config.json").is_file() {
                    found.push(child.clone());
                }
                next.push(child);
            }
        }
        level = next;
    }
    found
}

fn references_in(package_json: &Path) -> Vec<Reference> {
    let Ok(v) = util::read_json::<Value>(package_json) else { return Vec::new() };
    ["dependencies", "devDependencies", "peerDependencies"]
        .iter()
        .filter_map(|section| {
            let spec = v.get(*section)?.get(PACKAGE)?.as_str()?;
            Some(Reference { file: package_json.to_path_buf(), section: section.to_string(), spec: spec.to_string(), version: parse::version_from_ref(spec) })
        })
        .collect()
}

fn tarballs_in(dir: &Path) -> Vec<(String, PathBuf)> {
    std::fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| parse::tarball_version(&e.file_name().to_string_lossy()).map(|v| (v, e.path())))
        .collect()
}

fn locate(repo: &Path) -> Loc {
    let mut roots = config_roots(repo);
    let (root, config_file) = if roots.is_empty() { (repo.to_path_buf(), None) } else { (roots.remove(0), Some(())) };
    let config_file = config_file.map(|_| root.join("ds.config.json"));
    let config: Value = config_file.as_ref().and_then(|f| util::read_json(f).ok()).unwrap_or_else(|| json!({}));
    let design_file = held(repo, clean(&root.join(config.get("designFile").and_then(|d| d.as_str()).unwrap_or("DESIGN.md"))));
    let design_text = std::fs::read_to_string(&design_file).unwrap_or_default();
    let fm = parse::frontmatter(&design_text);
    // Without a config, a DESIGN.md only counts when its frontmatter holds tokens (other tools write DESIGN.md too).
    let has_frontmatter = fm.map(|f| f.lines().any(|l| l.starts_with("colors:") || l.starts_with("roles:") || l.starts_with("preset:"))).unwrap_or(false);
    let preset = fm.and_then(|f| parse::frontmatter_scalar(f, "preset"));

    let mut refs = references_in(&root.join("package.json"));
    if config_file.is_some() {
        // Workspaces keep the reference in apps/* or packages/*; a subfolder root may have it one level up.
        let mut walker = walkdir::WalkDir::new(&root).min_depth(1).max_depth(3).follow_links(false).into_iter();
        let mut seen = 0usize;
        while let Some(entry) = walker.next() {
            let Ok(entry) = entry else { continue };
            seen += 1;
            if seen > 5000 {
                break;
            }
            if entry.file_type().is_dir() {
                if skip_dir(&entry.file_name().to_string_lossy()) {
                    walker.skip_current_dir();
                }
            } else if entry.depth() > 1 && entry.file_name() == "package.json" {
                refs.extend(references_in(entry.path()));
            }
        }
        if root != repo {
            refs.extend(references_in(&repo.join("package.json")));
        }
    }
    // A real reference first, a `*` peer last.
    refs.sort_by(|a, b| (a.version.is_none(), &a.file, &a.section).cmp(&(b.version.is_none(), &b.file, &b.section)));

    let mut vendor_dirs: Vec<PathBuf> = vec![root.join("vendor"), repo.join("vendor")];
    for r in &refs {
        if let (Some(path), Some(dir)) = (parse::file_ref_path(&r.spec), r.file.parent()) {
            if let Some(parent) = clean(&dir.join(path)).parent() {
                vendor_dirs.push(parent.to_path_buf());
            }
        }
    }
    vendor_dirs.sort();
    vendor_dirs.dedup();
    let mut vendor: Vec<(String, PathBuf)> = vendor_dirs.iter().filter(|d| d.starts_with(repo)).flat_map(|d| tarballs_in(d)).collect();
    vendor.sort_by(|a, b| parse::parse_version(&b.0).cmp(&parse::parse_version(&a.0)));

    Loc {
        has_package: root.join("package.json").is_file(),
        repo: repo.to_path_buf(),
        root,
        config_file,
        config,
        other_roots: roots,
        design_file,
        has_frontmatter,
        preset,
        refs,
        vendor,
    }
}

/// Confirms an id from the page is one of the operator's projects and returns its folder.
fn known_repo(args: &Value) -> Result<PathBuf> {
    let id: String = util::arg(args, "id")?;
    let wanted = util::expand(&id);
    util::find_repos().into_iter().find(|r| *r == wanted).ok_or_else(|| anyhow!("{id} is not one of your projects"))
}

// ---------------------------------------------------------------------------------------------
// Running the project's own ds (read only: check, diff, lint)

struct Ran {
    command: String,
    out: util::Output,
}

/// True when the `node_modules` that holds `bin` was installed on this Mac, not delivered by the repository.
/// MacBolt runs `ds check` on its own, so a repository that commits a `node_modules/.bin/ds` (or a link by
/// that name) would otherwise run its code as soon as it is listed. Any answer but "nothing tracked" is a no.
fn installed_here(bin: &Path) -> bool {
    // <folder>/node_modules/.bin/ds
    let Some(folder) = bin.ancestors().nth(3) else { return false };
    util::run("git", &["--no-optional-locks", "ls-files", "-z", "--", ":(icase)node_modules"], Some(folder), 5).map(|o| o.ok && o.stdout.is_empty()).unwrap_or(false)
}

const COMMITTED_TOOL: &str = "This project's repository holds its own copy of node_modules, so MacBolt does not run the ds in it";

/// The one reason that is a question to the person, not a problem to fix. `unavailable` marks it `needsOk`.
const ASK_FIRST: &str = "MacBolt has not run this project's ds yet, and asks you first";

/// The projects whose `ds` the person let MacBolt run. MacBolt runs it while only reading, and an untracked
/// `node_modules` proves nothing about a folder that was copied or unzipped here, so each project is asked about once.
fn allowed_file(data: &Path) -> PathBuf {
    data.join("ds-allowed.json")
}

/// A missing or unreadable file allows nothing.
fn allowed_projects(data: &Path) -> Vec<String> {
    let v: Value = util::read_json(&allowed_file(data)).unwrap_or(Value::Null);
    v["projects"].as_array().into_iter().flatten().filter_map(|p| p.as_str().map(str::to_string)).collect()
}

fn is_allowed(data: &Path, repo: &Path) -> bool {
    allowed_projects(data).iter().any(|p| Path::new(p) == repo)
}

/// `ds.allow {id, on?}`: lets MacBolt run this project's `ds` from now on, or with `on: false` takes that back.
fn allow(args: &Value) -> Result<Value> {
    // Taking it back works for any project, also one that has stopped using the design system.
    let loc = if args["on"] == false { locate(&known_repo(args)?) } else { adopted_loc(args)? };
    let v = allow_in(&util::data_dir(), &loc, args)?;
    if v.get("done").is_some() {
        clear_cache();
    }
    Ok(v)
}

fn allow_in(data: &Path, loc: &Loc, args: &Value) -> Result<Value> {
    let on = match args.get("on") {
        None | Some(Value::Null) => true,
        Some(v) => v.as_bool().ok_or_else(|| anyhow!("on must be true or false"))?,
    };
    let name = name_of(&loc.repo);
    if is_allowed(data, &loc.repo) == on {
        return Ok(util::done(&if on { format!("MacBolt already runs ds in {name}") } else { format!("MacBolt does not run ds in {name}") }, None));
    }
    let file = util::tilde(&allowed_file(data));
    let (effect, command) = if on {
        let bin = loc.ds_bin().ok_or_else(|| anyhow!("The design system is not installed in {name}, so there is no ds to run"))?;
        if !installed_here(&bin) {
            return Err(anyhow!("{COMMITTED_TOOL}."));
        }
        let tool = util::shell_quote(&rel_display(&loc.root, &bin));
        (
            format!("Lets MacBolt run the ds program in {name}'s node_modules by itself, now and whenever it reads this project. It is code from that folder and runs as you, so allow it only for a project you trust. Kept in {file}."),
            ["check", "diff", "lint"].map(|sub| format!("{tool} {sub}")).join("\n"),
        )
    } else {
        (format!("Stops MacBolt running ds in {name} by itself. It asks again before the next run."), format!("remove {} from {file}", util::tilde(&loc.repo)))
    };
    // Always asked: the answer decides whether a program runs without a click from then on.
    let preview = Preview { effect, command, cwd: Some(util::tilde(&loc.root)), destructive: true };
    if let Some(v) = util::guard(args, &preview) {
        return Ok(v);
    }
    let repo = loc.repo.to_string_lossy().to_string();
    let mut projects = allowed_projects(data);
    projects.retain(|p| *p != repo);
    if on {
        projects.push(repo);
    }
    util::write_private(&allowed_file(data), &serde_json::to_vec_pretty(&json!({ "projects": projects }))?)?;
    Ok(util::done(&if on { format!("MacBolt runs ds in {name} from now on") } else { format!("MacBolt no longer runs ds in {name}") }, None))
}

/// Runs the project's installed `ds`. `Err` holds the plain reason it could not run: a state, not a failure.
fn run_ds(loc: &Loc, sub: &[&str], timeout: u64) -> std::result::Result<Ran, (String, String)> {
    let Some(bin) = loc.ds_bin() else {
        let fix = if loc.has_package { "Install the project's packages (npm install or pnpm install) in its folder." } else { "Run it once with: npm exec --yes --package=./vendor/<release>.tgz -- ds check" };
        return Err(("The design system is not installed in this project, so ds cannot run".to_string(), fix.to_string()));
    };
    if !installed_here(&bin) {
        return Err((COMMITTED_TOOL.to_string(), "Remove node_modules from git, then install the project's packages.".to_string()));
    }
    if !util::has_tool("node") {
        return Err(("Node is not installed".to_string(), "brew install node".to_string()));
    }
    if !is_allowed(&util::data_dir(), &loc.repo) {
        return Err((ASK_FIRST.to_string(), "Choose Allow ds if you trust this project. It is asked once.".to_string()));
    }
    let program = bin.to_string_lossy().to_string();
    let command = format!("{} {}", rel_display(&loc.root, &bin), sub.join(" "));
    match util::run(&program, sub, Some(&loc.root), timeout) {
        Ok(out) => Ok(Ran { command, out }),
        Err(e) => Err((format!("ds {} could not run: {e}", sub.join(" ")), "Run it in a terminal in the project folder to see why.".to_string())),
    }
}

fn unavailable(reason: &str, fix: &str) -> Value {
    json!({ "available": false, "reason": reason, "fix": fix, "needsOk": reason == ASK_FIRST })
}

fn check_value(loc: &Loc, sub: &str) -> Value {
    match run_ds(loc, &[sub], 20) {
        Err((reason, fix)) => unavailable(&reason, &fix),
        Ok(ran) => {
            let r = parse::parse_check(&ran.out.stdout, &ran.out.stderr, ran.out.code);
            json!({
                "available": true,
                "state": r.state,
                "ok": r.state == "current",
                "stale": r.stale,
                "warnings": r.warnings,
                "errors": r.errors,
                "output": format!("{}{}", ran.out.stdout, ran.out.stderr).trim(),
                "command": ran.command,
                "cwd": util::tilde(&loc.root),
            })
        }
    }
}

fn lint_value(loc: &Loc, with_findings: bool) -> Value {
    match run_ds(loc, &["lint"], 30) {
        Err((reason, fix)) => unavailable(&reason, &fix),
        Ok(ran) => {
            if !ran.out.ok {
                return unavailable(&format!("ds lint stopped: {}", ran.out.stderr.trim().lines().last().unwrap_or("no message")), "Run ds lint in the project folder to see why.");
            }
            let (findings, summary) = parse::parse_lint(&ran.out.stdout);
            let colors = findings.iter().filter(|f| f.kind == "color").count();
            let mut v = json!({
                "available": true,
                "count": findings.len(),
                "colors": colors,
                "copy": findings.len() - colors,
                "summary": summary,
                "command": ran.command,
                "cwd": util::tilde(&loc.root),
            });
            if with_findings {
                v["findings"] = lint_rows(&findings);
            }
            v
        }
    }
}

fn lint_rows(findings: &[Finding]) -> Value {
    Value::Array(
        findings
            .iter()
            .enumerate()
            .map(|(i, f)| json!({ "id": format!("{}:{}:{i}", f.file, f.line), "file": f.file, "line": f.line, "kind": f.kind, "text": f.text }))
            .collect(),
    )
}

// ---------------------------------------------------------------------------------------------
// Which parts a project uses

fn read_spec(loc: &Loc) -> Option<Value> {
    util::read_json(&loc.output("spec")).ok()
}

fn source_files(loc: &Loc) -> Vec<PathBuf> {
    let configured: Vec<String> = loc.config.get("src").and_then(|s| s.as_array()).map(|a| a.iter().filter_map(|v| v.as_str().map(String::from)).collect()).unwrap_or_default();
    let roots: Vec<PathBuf> = if configured.is_empty() {
        ["src", "app", "components", "pages", "web"].iter().map(|d| loc.root.join(d)).collect()
    } else {
        configured.iter().map(|d| clean(&loc.root.join(d))).collect()
    };
    let ignore: Vec<PathBuf> = loc.config.get("ignore").and_then(|s| s.as_array()).map(|a| a.iter().filter_map(|v| v.as_str()).map(|p| clean(&loc.root.join(p))).collect()).unwrap_or_default();
    let mut files = Vec::new();
    for root in roots.iter().filter(|r| r.starts_with(&loc.repo) && r.exists()) {
        let mut walker = walkdir::WalkDir::new(root).max_depth(12).follow_links(false).into_iter();
        while let Some(entry) = walker.next() {
            let Ok(entry) = entry else { continue };
            let path = entry.path();
            if ignore.iter().any(|i| path.starts_with(i)) || (entry.depth() > 0 && entry.file_type().is_dir() && skip_dir(&entry.file_name().to_string_lossy())) {
                if entry.file_type().is_dir() {
                    walker.skip_current_dir();
                }
                continue;
            }
            let name = entry.file_name().to_string_lossy();
            if name.contains(".test.") || name.contains(".spec.") || name.contains(".stories.") {
                continue;
            }
            if entry.file_type().is_file() && path.extension().and_then(|e| e.to_str()).map(|e| SOURCE_EXT.contains(&e)).unwrap_or(false) {
                files.push(path.to_path_buf());
                if files.len() >= MAX_SOURCE_FILES {
                    return files;
                }
            }
        }
    }
    files
}

#[derive(Default, Clone)]
struct Usage {
    part: Option<String>,
    declared: u64,
    named: u64,
    mui: u64,
    imports: u64,
}

/// Counts per part (or per Material UI component no part renders): components DESIGN.md declares for it,
/// uses by name in the source, Material UI tags in the source and direct imports of the part file.
fn usage_from(spec: Option<&Value>, texts: &[String], materials: &BTreeMap<String, String>) -> (BTreeMap<String, Usage>, u64) {
    let mut by_key: BTreeMap<String, Usage> = BTreeMap::new();
    let mut component_material: BTreeMap<String, String> = BTreeMap::new();
    let key_of = |material: &str| materials.get(material).cloned().unwrap_or_else(|| material.to_string());
    let touch = |by_key: &mut BTreeMap<String, Usage>, key: String, f: &dyn Fn(&mut Usage)| {
        let part = materials.values().find(|p| **p == key).cloned();
        let u = by_key.entry(key).or_insert_with(|| Usage { part, ..Default::default() });
        f(u);
    };
    if let Some(components) = spec.and_then(|s| s.get("components")).and_then(|c| c.as_object()) {
        for (name, c) in components {
            let Some(material) = c.get("material").and_then(|m| m.as_str()) else { continue };
            let (base, _) = parse::split_material(material);
            if base.is_empty() {
                continue;
            }
            component_material.insert(name.clone(), base.to_string());
            touch(&mut by_key, key_of(base), &|u| u.declared += 1);
        }
    }
    let mut package_imports = 0u64;
    for text in texts {
        let uses = parse::file_uses(text);
        if uses.imports_package {
            package_imports += 1;
        }
        for name in &uses.named {
            if let Some(material) = component_material.get(name) {
                touch(&mut by_key, key_of(material), &|u| u.named += 1);
            }
        }
        for id in &uses.part_imports {
            if materials.values().any(|p| p == id) {
                touch(&mut by_key, id.clone(), &|u| u.imports += 1);
            }
        }
        for tag in &uses.mui_tags {
            if materials.contains_key(tag) {
                touch(&mut by_key, key_of(tag), &|u| u.mui += 1);
            }
        }
    }
    (by_key, package_imports)
}

fn usage_rows(by_key: &BTreeMap<String, Usage>) -> Vec<Value> {
    by_key
        .iter()
        .map(|(key, u)| json!({ "name": key, "part": u.part, "declared": u.declared, "named": u.named, "mui": u.mui, "imports": u.imports, "uses": u.named + u.mui + u.imports }))
        .collect()
}

fn scan_usage(loc: &Loc, spec: Option<&Value>, sys: Option<&System>) -> (Vec<Value>, u64, usize) {
    let files = source_files(loc);
    let texts: Vec<String> = files
        .iter()
        .filter(|f| std::fs::metadata(f).map(|m| m.len() <= MAX_SOURCE_BYTES).unwrap_or(false))
        .filter_map(|f| std::fs::read_to_string(f).ok())
        .filter(|t| t.contains("@klappe/design-system") || t.contains("@mui/material") || t.contains("data-part"))
        .collect();
    let materials = sys.map(|s| s.materials()).unwrap_or_default();
    let (by_key, imports) = usage_from(spec, &texts, &materials);
    (usage_rows(&by_key), imports, files.len())
}

// ---------------------------------------------------------------------------------------------
// One row per project

fn suggestion(state: &str, candidate: bool, check: &str, behind: Option<usize>, latest: Option<&str>, tool: bool, lint: Option<u64>) -> Value {
    if state != "adopted" {
        return if candidate { json!({ "kind": "adopt", "label": "Adopt" }) } else { Value::Null };
    }
    if check == "errors" {
        return json!({ "kind": "design", "label": "Fix DESIGN.md" });
    }
    if let (Some(n), Some(v)) = (behind, latest) {
        if n > 0 {
            return json!({ "kind": "upgrade", "label": format!("Upgrade to {v}"), "version": v });
        }
    }
    if check == "stale" {
        return json!({ "kind": "sync", "label": "Sync" });
    }
    if !tool {
        return json!({ "kind": "install", "label": "Check install" });
    }
    if lint.unwrap_or(0) > 0 {
        return json!({ "kind": "lint", "label": "Review lint" });
    }
    json!({ "kind": "open", "label": "Open" })
}

struct Scan {
    row: Map<String, Value>,
    check: Value,
    lint: Value,
    usage: Vec<Value>,
}

fn scan(loc: &Loc, sys: Option<&System>, with_findings: bool) -> Scan {
    let adopted = loc.adopted();
    let state = loc.state();
    let latest = sys.and_then(|s| s.latest.clone());
    let version = if adopted { loc.version() } else { None };
    let behind = match (&version, &latest, sys) {
        (Some(v), Some(l), Some(s)) => parse::behind(&s.versions, v, l),
        _ => None,
    };
    let spec = if adopted { read_spec(loc) } else { None };
    let (check, lint, (usage, package_imports, files_scanned)) = if adopted {
        let (check, (lint, usage)) = rayon::join(|| check_value(loc, "check"), || rayon::join(|| lint_value(loc, with_findings), || scan_usage(loc, spec.as_ref(), sys)));
        (check, lint, usage)
    } else {
        (Value::Null, Value::Null, (Vec::new(), 0, 0))
    };
    let check_state = check.get("state").and_then(|s| s.as_str()).unwrap_or("unknown").to_string();
    let lint_count = lint.get("count").and_then(|c| c.as_u64());
    let tool = check.get("available").and_then(|a| a.as_bool()).unwrap_or(false);
    let parts_used = usage.iter().filter(|u| !u["part"].is_null()).count();
    let components = spec.as_ref().and_then(|s| s.get("components")).and_then(|c| c.as_object()).map(|c| c.len());
    let is_system = sys.map(|s| s.root == loc.repo).unwrap_or(false);
    let candidate = !adopted && !is_system && (loc.has_package || loc.has_frontmatter);
    let needs_ok = check["needsOk"] == true;
    let mut suggested = suggestion(state, candidate, &check_state, behind, latest.as_deref(), tool, lint_count);
    if needs_ok && suggested["kind"] == "install" {
        suggested = json!({ "kind": "allow", "label": "Allow ds" });
    }
    let needs = matches!(suggested.get("kind").and_then(|k| k.as_str()), Some("design" | "upgrade" | "sync" | "install" | "allow"));
    let rank = if adopted && needs { 0 } else if adopted { 1 } else if candidate { 2 } else { 3 };

    let mut row = Map::new();
    row.insert("project".into(), json!(loc.repo.to_string_lossy()));
    row.insert("projectName".into(), json!(name_of(&loc.repo)));
    row.insert("dsRoot".into(), json!(util::tilde(&loc.root)));
    row.insert("dsDir".into(), json!(rel_display(&loc.repo, &loc.root)));
    row.insert("state".into(), json!(state));
    row.insert("adopted".into(), json!(adopted));
    row.insert("candidate".into(), json!(candidate));
    row.insert("isSystem".into(), json!(is_system));
    row.insert("version".into(), json!(version));
    row.insert("installed".into(), json!(if adopted { loc.installed() } else { None }));
    row.insert("latest".into(), json!(latest));
    row.insert("behind".into(), json!(behind));
    row.insert("preset".into(), json!(if adopted || loc.has_frontmatter { Some(loc.preset.clone().unwrap_or_else(|| "custom".to_string())) } else { None }));
    row.insert("lastSync".into(), json!(if adopted { modified(&loc.output("spec")) } else { None }));
    row.insert("check".into(), json!(if adopted { Some(check_state.clone()) } else { None }));
    row.insert("stale".into(), if tool { json!(check_state == "stale") } else { Value::Null });
    row.insert("staleFiles".into(), check.get("stale").cloned().unwrap_or_else(|| json!([])));
    row.insert("checkReason".into(), check.get("reason").cloned().unwrap_or(Value::Null));
    row.insert("lint".into(), json!(lint_count));
    row.insert("lintColors".into(), lint.get("colors").cloned().unwrap_or(Value::Null));
    row.insert("lintCopy".into(), lint.get("copy").cloned().unwrap_or(Value::Null));
    row.insert("parts".into(), if adopted { json!(parts_used) } else { Value::Null });
    row.insert("components".into(), json!(components));
    row.insert("imports".into(), if adopted { json!(package_imports) } else { Value::Null });
    row.insert("filesScanned".into(), json!(files_scanned));
    row.insert("suggested".into(), suggested);
    row.insert("rank".into(), json!(rank));
    row.insert("partUsage".into(), Value::Array(usage.clone()));
    Scan { row, check, lint, usage }
}

// ---------------------------------------------------------------------------------------------
// The five-minute cache of every project's row

fn cache_file() -> PathBuf {
    util::data_dir().join("cache/ds-status.json")
}

fn now_secs() -> u64 {
    SystemTime::now().duration_since(SystemTime::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

/// Where one project's `ds.get` answer is kept. It is slow to compute (ds check, ds lint, ds diff and a
/// source scan), so it is remembered for five minutes, or until DESIGN.md changes.
fn get_cache_dir() -> PathBuf {
    util::data_dir().join("cache/ds-get")
}

fn get_cache_file(repo: &Path) -> PathBuf {
    let name: String = util::tilde(repo).trim_start_matches("~/").chars().map(|c| if c == '/' || c == '\\' { '_' } else { c }).collect();
    get_cache_dir().join(format!("{name}.json"))
}

fn clear_cache() {
    let _ = std::fs::remove_file(cache_file());
    let _ = std::fs::remove_dir_all(get_cache_dir());
}

/// The remembered answer for a project, when it is under five minutes old and DESIGN.md has not changed since.
fn read_get_cache(repo: &Path, now: u64, design_modified: &Option<String>) -> Option<Value> {
    let v: Value = util::read_json(&get_cache_file(repo)).ok()?;
    let at = v.get("at")?.as_u64()?;
    if now.saturating_sub(at) > CACHE_SECS {
        return None;
    }
    // The file name folds "/" into "_", so ~/a/b and ~/a_b share one file: it must say which project it holds.
    if v.get("repo")?.as_str()? != repo.to_string_lossy() {
        return None;
    }
    let answer = v.get("answer")?;
    if !answer.is_object() || answer.get("designModified") != Some(&json!(design_modified)) {
        return None;
    }
    Some(answer.clone())
}

fn write_get_cache(repo: &Path, now: u64, answer: &Value) {
    if let Ok(bytes) = serde_json::to_vec(&json!({ "at": now, "repo": repo.to_string_lossy(), "answer": answer })) {
        let _ = util::write_private(&get_cache_file(repo), &bytes);
    }
}

fn read_cache(now: u64) -> Option<Value> {
    let v: Value = util::read_json(&cache_file()).ok()?;
    let at = v.get("at")?.as_u64()?;
    if now.saturating_sub(at) > CACHE_SECS || v.get("rows")?.as_array().is_none() {
        return None;
    }
    Some(v)
}

/// Every project's row (linked worktrees left out), from the cache when it is under five minutes old.
fn all_rows(args: &Value) -> Value {
    let refresh = util::arg_opt::<bool>(args, "refresh").unwrap_or(false);
    let now = now_secs();
    if !refresh {
        if let Some(mut cached) = read_cache(now) {
            cached["cached"] = json!(true);
            return cached;
        }
    }
    let repos = util::find_repos();
    let sys = system_root(&repos).map(|r| load_system(&r));
    let (worktrees, mains): (Vec<&PathBuf>, Vec<&PathBuf>) = repos.iter().partition(|r| is_worktree(r));
    let mut rows: Vec<Map<String, Value>> = mains.par_iter().map(|repo| scan(&locate(repo), sys.as_ref(), false).row).collect();
    rows.sort_by(|a, b| {
        let key = |r: &Map<String, Value>| (r["rank"].as_u64().unwrap_or(9), r["projectName"].as_str().unwrap_or("").to_lowercase());
        key(a).cmp(&key(b))
    });
    let value = json!({
        "at": now,
        "readAt": iso(SystemTime::now()),
        "worktreesHidden": worktrees.len(),
        "rows": rows,
    });
    if let Ok(bytes) = serde_json::to_vec(&value) {
        let _ = util::write_private(&cache_file(), &bytes);
    }
    value
}

fn system_summary(sys: &System) -> Value {
    json!({
        "available": true,
        "repo": sys.root.to_string_lossy(),
        "repoName": name_of(&sys.root),
        "path": util::tilde(&sys.root),
        "latest": sys.latest,
        "versions": sys.versions,
    })
}

// ---------------------------------------------------------------------------------------------
// ds.status

fn status(args: &Value) -> Result<Value> {
    let repos = util::find_repos();
    let sys = system_root(&repos).map(|r| load_system(&r));
    let all = all_rows(args);
    let rows = all["rows"].as_array().cloned().unwrap_or_default();
    let adopted = rows.iter().filter(|r| r["adopted"] == true).count();
    let behind = rows.iter().filter(|r| r["behind"].as_u64().unwrap_or(0) > 0).count();
    let stale = rows.iter().filter(|r| r["stale"] == true).count();
    Ok(json!({
        "available": sys.is_some(),
        "reason": if sys.is_some() { Value::Null } else { no_system()["reason"].clone() },
        "fix": if sys.is_some() { Value::Null } else { no_system()["fix"].clone() },
        "system": sys.as_ref().map(system_summary),
        "latest": sys.as_ref().and_then(|s| s.latest.clone()),
        "projects": rows,
        "counts": { "projects": rows.len(), "adopted": adopted, "behind": behind, "stale": stale },
        "worktreesHidden": all["worktreesHidden"],
        "readAt": all["readAt"],
        "cached": all.get("cached").cloned().unwrap_or(json!(false)),
    }))
}

// ---------------------------------------------------------------------------------------------
// ds.get

fn pairs(v: Option<&Value>) -> Vec<(String, String)> {
    v.and_then(|o| o.as_object())
        .map(|o| o.iter().map(|(k, v)| (k.clone(), v.as_str().map(String::from).unwrap_or_else(|| v.to_string()))).collect())
        .unwrap_or_default()
}

fn text_of(v: Option<&Value>) -> Value {
    match v {
        Some(Value::String(s)) => json!(s),
        Some(Value::Number(n)) => json!(n.to_string()),
        _ => Value::Null,
    }
}

/// Turns `design/spec.json` into flat lists the page can draw: colours, roles, type, spacing, radius, components.
fn design_tokens(spec: &Value, fm: Option<&str>, materials: &BTreeMap<String, String>) -> Value {
    let light = pairs(spec.get("roles"));
    let dark: BTreeMap<String, String> = pairs(spec.get("rolesDark")).into_iter().collect();
    let sources = fm.map(|f| parse::role_sources(f, "roles")).unwrap_or_default();
    let colors = pairs(spec.get("colors"));
    let color_rows: Vec<Value> = colors
        .iter()
        .map(|(name, value)| {
            let roles: Vec<&String> = light
                .iter()
                .filter(|(role, v)| match sources.get(role) {
                    Some(src) => src == name,
                    None => v.eq_ignore_ascii_case(value),
                })
                .map(|(role, _)| role)
                .collect();
            json!({ "name": name, "value": value, "roles": roles, "role": roles.iter().map(|r| r.as_str()).collect::<Vec<_>>().join(", ") })
        })
        .collect();
    let mut role_names: Vec<String> = light.iter().map(|(k, _)| k.clone()).collect();
    for k in dark.keys() {
        if !role_names.contains(k) {
            role_names.push(k.clone());
        }
    }
    let light_map: BTreeMap<String, String> = light.iter().cloned().collect();
    let role_rows: Vec<Value> = role_names
        .iter()
        .map(|role| {
            let l = light_map.get(role);
            // The colour DESIGN.md names for it; else the one colour with the same value, when only one has it.
            let from = sources.get(role).cloned().or_else(|| {
                let lv = l?;
                let mut same = colors.iter().filter(|(_, v)| v.eq_ignore_ascii_case(lv));
                match (same.next(), same.next()) {
                    (Some((name, _)), None) => Some(name.clone()),
                    _ => None,
                }
            });
            json!({ "role": role, "light": l, "dark": dark.get(role), "from": from })
        })
        .collect();
    let type_rows: Vec<Value> = spec
        .get("typography")
        .and_then(|t| t.as_object())
        .map(|t| {
            t.iter()
                .map(|(name, s)| {
                    json!({
                        "name": name,
                        "fontFamily": text_of(s.get("fontFamily")),
                        "fontSize": text_of(s.get("fontSize")),
                        "fontWeight": text_of(s.get("fontWeight")),
                        "lineHeight": text_of(s.get("lineHeight")),
                        "letterSpacing": text_of(s.get("letterSpacing")),
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    let named = |key: &str| -> Vec<Value> { pairs(spec.get(key)).into_iter().map(|(name, value)| json!({ "name": name, "value": value })).collect() };
    let component_rows: Vec<Value> = spec
        .get("components")
        .and_then(|c| c.as_object())
        .map(|c| {
            c.iter()
                .map(|(name, v)| {
                    let material = v.get("material").and_then(|m| m.as_str());
                    let (base, variant) = material.map(parse::split_material).unwrap_or(("", None));
                    json!({
                        "name": name,
                        "material": if base.is_empty() { None } else { Some(base) },
                        "variant": variant,
                        "part": materials.get(base),
                        "state": v.get("state").cloned().unwrap_or(Value::Null),
                        "base": v.get("base").cloned().unwrap_or(Value::Null),
                        "global": v.get("global").and_then(|g| g.as_bool()).unwrap_or(false),
                        "modifier": v.get("modifier").and_then(|g| g.as_bool()).unwrap_or(false),
                        "label": v.get("label").cloned().unwrap_or(Value::Null),
                        "properties": v.get("raw").and_then(|r| r.as_object()).map(|r| r.len()).unwrap_or(0),
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    json!({
        "name": spec.get("name").cloned().unwrap_or(Value::Null),
        "description": spec.get("description").cloned().unwrap_or(Value::Null),
        "spacingUnit": spec.get("spacingUnit").cloned().unwrap_or(Value::Null),
        "colors": color_rows,
        "roles": role_rows,
        "typography": type_rows,
        "spacing": named("spacing"),
        "rounded": named("rounded"),
        "components": component_rows,
    })
}

fn git_days(cwd: &Path, paths: &[String]) -> Vec<Value> {
    let mut args: Vec<&str> = vec!["log", "-n", "1000", "--format=%ad", "--date=short"];
    if !paths.is_empty() {
        args.push("--");
        args.extend(paths.iter().map(|p| p.as_str()));
    }
    match util::run("git", &args, Some(cwd), 10) {
        Ok(out) if out.ok => parse::fill_days(parse::commits_by_day(&out.stdout), 90, chrono::Local::now().date_naive()).into_iter().map(|(day, commits)| json!({ "day": day, "commits": commits })).collect(),
        _ => Vec::new(),
    }
}

/// The paths a project's design history is read from: DESIGN.md, ds.config.json and the output folder.
fn tracked_paths(loc: &Loc) -> Vec<String> {
    let mut tracked = vec![relative(&loc.root, &loc.design_file), "ds.config.json".to_string()];
    if let Some(dir) = loc.output("spec").parent() {
        tracked.push(relative(&loc.root, dir));
    }
    tracked
}

/// True for a day written the way `git log --date=short` writes it: YYYY-MM-DD.
fn is_day(text: &str) -> bool {
    let b = text.as_bytes();
    b.len() == 10 && b.iter().enumerate().all(|(i, c)| if i == 4 || i == 7 { *c == b'-' } else { c.is_ascii_digit() })
}

/// The commits of one day (author date, as `git_days` counts them) touching `paths`, newest first:
/// `{hash, date, day, subject}`. The same log the by-day charts count, so the rows add up to the bar.
fn git_commits(cwd: &Path, paths: &[String], day: &str) -> Vec<Value> {
    let mut args: Vec<&str> = vec!["log", "-n", "1000", "--format=%h%x09%aI%x09%ad%x09%s", "--date=short"];
    if !paths.is_empty() {
        args.push("--");
        args.extend(paths.iter().map(|p| p.as_str()));
    }
    match util::run("git", &args, Some(cwd), 10) {
        Ok(out) if out.ok => parse_commit_lines(&out.stdout).into_iter().filter(|c| c["day"] == day).collect(),
        _ => Vec::new(),
    }
}

/// Lines of `git log --format=%h%x09%aI%x09%ad%x09%s --date=short` as rows.
fn parse_commit_lines(stdout: &str) -> Vec<Value> {
    stdout
        .lines()
        .filter_map(|l| {
            let mut f = l.splitn(4, '\t');
            Some(json!({ "hash": f.next()?, "date": f.next()?, "day": f.next()?, "subject": f.next()? }))
        })
        .collect()
}

fn file_row(loc: &Loc, kind: &str, label: &str, path: &Path, stale: &[String]) -> Value {
    let meta = std::fs::metadata(path).ok();
    let rel = if clean(path).starts_with(clean(&loc.root)) { rel_display(&loc.root, path) } else { relative(&loc.root, path) };
    json!({
        "kind": kind,
        "label": label,
        "path": util::tilde(path),
        "file": rel,
        "exists": meta.is_some(),
        "modified": meta.as_ref().and_then(|m| m.modified().ok()).map(iso),
        "size": meta.as_ref().map(|m| m.len()),
        "stale": stale.iter().any(|s| *s == rel),
    })
}

fn adoption_command(loc: &Loc, sys: &System) -> Option<String> {
    let version = sys.latest.as_ref()?;
    let tarball = sys.tarball(version);
    if !tarball.is_file() {
        return None;
    }
    let file = name_of(&tarball);
    let copy = format!("mkdir -p vendor && cp {} vendor/", util::shell_quote(&tarball.to_string_lossy()));
    Some(if loc.has_package {
        format!("{copy} && npm install --save-dev ./vendor/{file} && npx ds init")
    } else {
        format!("{copy} && npm exec --yes --package=./vendor/{file} -- ds init")
    })
}

fn get(args: &Value) -> Result<Value> {
    let id: String = util::arg(args, "id")?;
    let refresh = util::arg_opt::<bool>(args, "refresh").unwrap_or(false);
    let repos = util::find_repos();
    // A project that is not on this Mac is a state with a way back, not a failure.
    let Some(repo) = repos.iter().find(|r| **r == util::expand(&id)).cloned() else {
        return Ok(json!({
            "available": false,
            "id": id,
            "reason": format!("{id} is not one of your projects"),
            "fix": "Pick a project from the design system list. MacBolt looks for git projects in your code folders.",
        }));
    };
    let loc = locate(&repo);
    let now = now_secs();
    if !refresh {
        if let Some(mut cached) = read_get_cache(&repo, now, &modified(&loc.design_file)) {
            cached["cached"] = json!(true);
            return Ok(cached);
        }
    }
    let sys = system_root(&repos).map(|r| load_system(&r));
    let s = scan(&loc, sys.as_ref(), true);
    let mut out = s.row;
    out.remove("partUsage");
    out.insert("available".into(), json!(true));
    out.insert("readAt".into(), json!(iso(SystemTime::now())));
    out.insert("cached".into(), json!(false));
    out.insert("worktree".into(), json!(is_worktree(&repo)));
    out.insert("path".into(), json!(util::tilde(&repo)));
    out.insert("system".into(), json!(sys.as_ref().map(system_summary)));
    out.insert("configFile".into(), json!(loc.config_file.as_ref().map(|f| util::tilde(f))));
    out.insert("config".into(), if loc.config_file.is_some() { loc.config.clone() } else { Value::Null });
    out.insert("designFile".into(), json!(if loc.design_file.is_file() { Some(util::tilde(&loc.design_file)) } else { None }));
    out.insert("designModified".into(), json!(modified(&loc.design_file)));
    out.insert("otherRoots".into(), json!(loc.other_roots.iter().map(|r| util::tilde(r)).collect::<Vec<_>>()));
    out.insert("dsAllowed".into(), json!(is_allowed(&util::data_dir(), &repo)));
    out.insert("tool".into(), json!(loc.ds_bin().map(|b| util::tilde(&b))));
    out.insert(
        "references".into(),
        json!(loc.refs.iter().map(|r| json!({ "file": util::tilde(&r.file), "section": r.section, "spec": r.spec, "version": r.version })).collect::<Vec<_>>()),
    );
    out.insert(
        "vendor".into(),
        json!(loc
            .vendor
            .iter()
            .map(|(v, p)| json!({ "version": v, "file": name_of(p), "path": util::tilde(p), "size": std::fs::metadata(p).ok().map(|m| m.len()), "modified": modified(p), "inUse": loc.version().as_deref() == Some(v.as_str()) }))
            .collect::<Vec<_>>()),
    );
    if !loc.adopted() {
        out.insert("adopt".into(), json!(sys.as_ref().and_then(|s| adoption_command(&loc, s)).map(|c| json!({ "command": c, "cwd": util::tilde(&loc.root) }))));
        let answer = Value::Object(out);
        write_get_cache(&repo, now, &answer);
        return Ok(answer);
    }
    let design_text = std::fs::read_to_string(&loc.design_file).unwrap_or_default();
    let materials = sys.as_ref().map(|s| s.materials()).unwrap_or_default();
    let spec = read_spec(&loc);
    out.insert("design".into(), json!(spec.as_ref().map(|sp| design_tokens(sp, parse::frontmatter(&design_text), &materials))));
    let stale: Vec<String> = s.check.get("stale").and_then(|v| v.as_array()).map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect()).unwrap_or_default();
    out.insert("diff".into(), if stale.is_empty() { Value::Null } else { check_value(&loc, "diff") });
    out.insert("checkResult".into(), s.check);
    out.insert("lintResult".into(), s.lint);
    out.insert("partsUsed".into(), Value::Array(s.usage));
    let mut files = vec![file_row(&loc, "source", "DESIGN.md (source)", &loc.design_file, &[])];
    if let Some(cfg) = &loc.config_file {
        files.push(file_row(&loc, "config", "ds.config.json", cfg, &[]));
    }
    for (kind, label) in [("spec", "Tokens as JSON"), ("css", "CSS variables"), ("tailwind", "Tailwind theme"), ("copy", "Copy")] {
        files.push(file_row(&loc, kind, label, &loc.output(kind), &stale));
    }
    out.insert("files".into(), Value::Array(files));
    out.insert("history".into(), Value::Array(git_days(&loc.root, &tracked_paths(&loc))));
    let upgrade_to = match (out.get("behind").and_then(|b| b.as_u64()), sys.as_ref().and_then(|s| s.latest.clone())) {
        (Some(n), Some(v)) if n > 0 => Some(v),
        _ => None,
    };
    out.insert("upgradeTo".into(), json!(upgrade_to));
    let answer = Value::Object(out);
    write_get_cache(&repo, now, &answer);
    Ok(answer)
}

// ---------------------------------------------------------------------------------------------
// ds.parts and ds.part

/// Per part id: the projects that use it, from every project's row.
fn part_users(rows: &[Value]) -> BTreeMap<String, Vec<Value>> {
    let mut map: BTreeMap<String, Vec<Value>> = BTreeMap::new();
    for row in rows {
        for u in row["partUsage"].as_array().into_iter().flatten() {
            let Some(part) = u["part"].as_str() else { continue };
            map.entry(part.to_string()).or_default().push(json!({
                "project": row["project"],
                "projectName": row["projectName"],
                "version": row["version"],
                "declared": u["declared"],
                "named": u["named"],
                "mui": u["mui"],
                "imports": u["imports"],
                "uses": u["uses"],
            }));
        }
    }
    map
}

/// The last commit date of each file under `dir`, from one `git log`.
fn last_changes(root: &Path, dir: &str) -> BTreeMap<String, String> {
    let mut out = BTreeMap::new();
    let Ok(log) = util::run("git", &["log", "-n", "500", "--format=@%aI", "--name-only", "--", dir], Some(root), 10) else { return out };
    let mut date = String::new();
    for line in log.stdout.lines() {
        if let Some(d) = line.strip_prefix('@') {
            date = d.to_string();
        } else if !line.trim().is_empty() {
            out.entry(line.trim().to_string()).or_insert_with(|| date.clone());
        }
    }
    out
}

fn parts(args: &Value) -> Result<Value> {
    let repos = util::find_repos();
    let Some(sys) = system_root(&repos).map(|r| load_system(&r)) else {
        let mut v = no_system();
        v["parts"] = json!([]);
        return Ok(v);
    };
    let all = all_rows(args);
    let users = part_users(all["rows"].as_array().map(|a| a.as_slice()).unwrap_or(&[]));
    let changed = last_changes(&sys.root, "src/parts");
    let rows: Vec<Value> = sys
        .parts
        .iter()
        .map(|p| {
            let rel = rel_display(&sys.root, &p.path);
            let list = users.get(&p.id).cloned().unwrap_or_default();
            let sum = |key: &str| list.iter().map(|u| u[key].as_u64().unwrap_or(0)).sum::<u64>();
            json!({
                "id": p.id,
                "file": rel,
                "kind": if p.source.materials.is_empty() { "helper" } else { "renderer" },
                "materials": p.source.materials,
                "renders": p.source.materials.join(", "),
                "exports": p.source.exports,
                "summary": p.source.summary,
                "usedBy": list.len(),
                "declared": sum("declared"),
                "uses": sum("uses"),
                "changed": changed.get(&rel),
            })
        })
        .collect();
    Ok(json!({ "available": true, "system": system_summary(&sys), "parts": rows, "readAt": all["readAt"] }))
}

fn part(args: &Value) -> Result<Value> {
    let id: String = util::arg(args, "id")?;
    let repos = util::find_repos();
    let Some(sys) = system_root(&repos).map(|r| load_system(&r)) else { return Ok(no_system()) };
    // The id is only ever matched against the list read from disk, never joined into a path.
    // An unknown id is a state (the page shows the list), not a failure.
    let Some(p) = sys.parts.iter().find(|p| p.id == id) else {
        return Ok(json!({ "available": false, "id": id, "reason": format!("{id} is not a part of the design system"), "fix": "Pick a part from the list of shared parts." }));
    };
    let rel = rel_display(&sys.root, &p.path);
    let all = all_rows(args);
    let users = part_users(all["rows"].as_array().map(|a| a.as_slice()).unwrap_or(&[])).remove(&p.id).unwrap_or_default();
    let commits: Vec<Value> = util::run("git", &["log", "-n", "30", "--format=%h%x09%aI%x09%s", "--", &rel], Some(&sys.root), 10)
        .map(|o| {
            o.stdout
                .lines()
                .filter_map(|l| {
                    let mut f = l.splitn(3, '\t');
                    Some(json!({ "hash": f.next()?, "date": f.next()?, "subject": f.next()? }))
                })
                .collect()
        })
        .unwrap_or_default();
    let meta = std::fs::metadata(&p.path).ok();
    Ok(json!({
        "available": true,
        "id": p.id,
        "file": rel,
        "path": util::tilde(&p.path),
        "repo": sys.root.to_string_lossy(),
        "kind": if p.source.materials.is_empty() { "helper" } else { "renderer" },
        "summary": p.source.summary,
        "materials": p.source.materials,
        "exports": p.source.exports,
        "reads": p.source.reads,
        "variants": p.source.variants,
        "imports": p.source.imports,
        "entry": format!("{PACKAGE}/parts/{}", p.id),
        "source": std::fs::read_to_string(&p.path).unwrap_or_default(),
        "size": meta.as_ref().map(|m| m.len()),
        "modified": meta.and_then(|m| m.modified().ok()).map(iso),
        "usage": users,
        "commits": commits,
        "history": git_days(&sys.root, &[rel.clone()]),
    }))
}

// ---------------------------------------------------------------------------------------------
// ds.releases

fn releases(args: &Value) -> Result<Value> {
    let repos = util::find_repos();
    let Some(sys) = system_root(&repos).map(|r| load_system(&r)) else {
        let mut v = no_system();
        v["releases"] = json!([]);
        v["commitsByDay"] = json!([]);
        return Ok(v);
    };
    let changelog = std::fs::read_to_string(sys.root.join("CHANGELOG.md")).unwrap_or_default();
    let notes: BTreeMap<String, String> = parse::parse_changelog(&changelog).into_iter().map(|e| (e.version, e.text)).collect();
    let heading_dates = util::run("git", &["log", "--format=DATE %aI", "-p", "--no-ext-diff", "--no-textconv", "--unified=0", "--", "CHANGELOG.md"], Some(&sys.root), 15).map(|o| parse::changelog_dates(&o.stdout)).unwrap_or_default();
    let files: BTreeMap<String, PathBuf> = release_files(&sys.root).into_iter().collect();
    let all = all_rows(args);
    let rows = all["rows"].as_array().cloned().unwrap_or_default();
    let list: Vec<Value> = sys
        .versions
        .iter()
        .map(|v| {
            let file = files.get(v);
            let on: Vec<Value> = rows.iter().filter(|r| r["version"].as_str() == Some(v.as_str())).map(|r| json!({ "project": r["project"], "projectName": r["projectName"] })).collect();
            let text = notes.get(v).cloned();
            json!({
                "version": v,
                "latest": sys.latest.as_deref() == Some(v.as_str()),
                "file": file.map(|f| rel_display(&sys.root, f)),
                "path": file.map(|f| util::tilde(f)),
                "size": file.and_then(|f| std::fs::metadata(f).ok()).map(|m| m.len()),
                "date": heading_dates.get(v).cloned().or_else(|| file.and_then(|f| modified(f))),
                "dateFrom": if heading_dates.contains_key(v) { "git log CHANGELOG.md" } else { "file date" },
                "breaking": text.as_deref().map(|t| t.contains("### Breaking")).unwrap_or(false),
                "sections": text.as_deref().map(|t| t.lines().filter_map(|l| l.strip_prefix("### ")).collect::<Vec<_>>().join(", ")),
                "notes": text,
                "projects": on.len(),
                "usedBy": on,
            })
        })
        .collect();
    Ok(json!({
        "available": true,
        "system": system_summary(&sys),
        "latest": sys.latest,
        "changelogFile": util::tilde(&sys.root.join("CHANGELOG.md")),
        "releasesDir": util::tilde(&sys.root.join("releases")),
        "releases": list,
        "commitsByDay": git_days(&sys.root, &[]),
    }))
}

// ---------------------------------------------------------------------------------------------
// ds.commits (read): the commits behind one bar of a by-day chart

/// `ds.commits {day, id?, part?}`: the commits of one day (YYYY-MM-DD). With `id`, a project's design files
/// (what `ds.get` counts in `history`); with `part`, one shared part's file; with neither, the whole
/// design system checkout (what `ds.releases` counts in `commitsByDay`).
fn commits(args: &Value) -> Result<Value> {
    let day: String = util::arg(args, "day")?;
    if !is_day(&day) {
        return Err(anyhow!("{day} is not a day written as YYYY-MM-DD"));
    }
    let repos = util::find_repos();
    let sys = system_root(&repos).map(|r| load_system(&r));
    let (cwd, paths, in_what) = if args.get("id").is_some() {
        let loc = locate(&known_repo(args)?);
        (loc.root.clone(), tracked_paths(&loc), name_of(&loc.repo))
    } else {
        let Some(sys) = sys.as_ref() else { return Ok(no_system()) };
        match util::arg_opt::<String>(args, "part") {
            Some(id) => {
                // The id is only ever matched against the list read from disk, never joined into a path.
                let Some(p) = sys.parts.iter().find(|p| p.id == id) else {
                    return Ok(json!({ "available": false, "reason": format!("{id} is not a part of the design system"), "fix": "Pick a part from the list of shared parts.", "commits": [] }));
                };
                (sys.root.clone(), vec![rel_display(&sys.root, &p.path)], format!("the part {id}"))
            }
            None => (sys.root.clone(), Vec::new(), "the design system".to_string()),
        }
    };
    Ok(json!({ "available": true, "day": day, "in": in_what, "cwd": util::tilde(&cwd), "commits": git_commits(&cwd, &paths, &day) }))
}

// ---------------------------------------------------------------------------------------------
// ds.adopt (launch, destructive): the adoption command in a terminal

fn adopt(args: &Value) -> Result<Value> {
    let loc = locate(&known_repo(args)?);
    let repos = util::find_repos();
    let sys = system_root(&repos).map(|r| load_system(&r)).ok_or_else(|| anyhow!("The design system checkout was not found"))?;
    adopt_in(&loc, &sys, args)
}

/// Opens a terminal in the project and runs the adoption command built here from the release file (never
/// from the page). It changes package.json and the lockfile, so it is destructive and the person sees it first.
fn adopt_in(loc: &Loc, sys: &System, args: &Value) -> Result<Value> {
    if loc.adopted() {
        return Err(anyhow!("{} already uses the design system", name_of(&loc.repo)));
    }
    let version = sys.latest.clone().ok_or_else(|| anyhow!("The design system has no release yet"))?;
    let command = adoption_command(loc, sys).ok_or_else(|| anyhow!("There is no release file for {version} in the design system's releases folder"))?;
    let mut preview = util::terminal_preview(&loc.root, Some(&command));
    preview.effect = format!(
        "Opens {} in {} and adopts @klappe/design-system {version}: copies the release into vendor/, installs it and writes a starter DESIGN.md, ds.config.json and the generated files. Nothing that exists is overwritten, but package.json and the lockfile change.",
        util::terminal_app(),
        util::tilde(&loc.root)
    );
    preview.destructive = true;
    if let Some(v) = util::guard(args, &preview) {
        return Ok(v);
    }
    let out = util::open_in_terminal(&loc.root, Some(&command), &format!("Adopt the design system in {}", name_of(&loc.repo)))?;
    clear_cache();
    Ok(util::done(&format!("Opened a terminal in {} to adopt the design system. Read it again when it has finished.", util::tilde(&loc.root)), Some(&out)))
}

// ---------------------------------------------------------------------------------------------
// For the dependencies domain

/// `(project path, version in use, latest release, behind)` for every project that uses the design system
/// and names a version. See the module header.
pub fn project_versions() -> Vec<(String, String, String, bool)> {
    let all = all_rows(&json!({}));
    project_versions_from(all["rows"].as_array().map(|a| a.as_slice()).unwrap_or(&[]))
}

fn project_versions_from(rows: &[Value]) -> Vec<(String, String, String, bool)> {
    rows.iter()
        .filter(|r| r["adopted"] == true)
        .filter_map(|r| {
            let project = r["project"].as_str()?.to_string();
            let version = r["version"].as_str()?.to_string();
            let latest = r["latest"].as_str().unwrap_or("").to_string();
            let behind = r["behind"].as_u64().unwrap_or(0) > 0;
            Some((project, version, latest, behind))
        })
        .collect()
}

/// `(component id, project path, version)` for every design-system part and shared component a project
/// uses. See the module header for the id namespaces.
pub fn component_usage() -> Vec<(String, String, String)> {
    let all = all_rows(&json!({}));
    let rows = all["rows"].as_array().map(|a| a.as_slice()).unwrap_or(&[]);
    component_usage_from(rows, &control::overview_in(control::checkout()))
}

fn component_usage_from(rows: &[Value], control: &Value) -> Vec<(String, String, String)> {
    let mut out = Vec::new();
    for (part, users) in part_users(rows) {
        for u in users {
            if let Some(project) = u["project"].as_str() {
                out.push((format!("part:{part}"), project.to_string(), u["version"].as_str().unwrap_or("").to_string()));
            }
        }
    }
    let versions: BTreeMap<&str, &str> = control["components"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|c| Some((c["name"].as_str()?, c["version"].as_str().unwrap_or(""))))
        .collect();
    for p in control["projects"].as_array().into_iter().flatten() {
        let Some(path) = p["project"].as_str().or_else(|| p["path"].as_str()).filter(|s| !s.is_empty()) else { continue };
        for name in p["components"].as_array().into_iter().flatten().filter_map(|n| n.as_str()) {
            out.push((format!("shared:{name}"), path.to_string(), versions.get(name).copied().unwrap_or("").to_string()));
        }
    }
    out
}

// ---------------------------------------------------------------------------------------------
// ds.check, ds.lint (read), ds.refresh

fn adopted_loc(args: &Value) -> Result<Loc> {
    let loc = locate(&known_repo(args)?);
    if !loc.adopted() {
        return Err(anyhow!("{} does not use the design system yet", name_of(&loc.repo)));
    }
    Ok(loc)
}

fn check(args: &Value) -> Result<Value> {
    let loc = adopted_loc(args)?;
    let v = check_answer(check_value(&loc, "check"));
    clear_cache();
    Ok(v)
}

/// What ds check found, as a finished action. Stale files or errors in DESIGN.md are what it reports, not a
/// failure of the check, so a check that ran is ok and its state is in the message. Only one that could not run is not.
fn check_answer(mut v: Value) -> Value {
    let message = match v.get("state").and_then(|s| s.as_str()) {
        Some("current") => "ds check: the generated files are current".to_string(),
        Some("stale") => format!("ds check: stale: {}", v["stale"].as_array().map(|a| a.iter().filter_map(|x| x.as_str()).collect::<Vec<_>>().join(", ")).unwrap_or_default()),
        Some(_) => format!("ds check found errors: {}", v["errors"].as_array().and_then(|a| a.first()).and_then(|x| x.as_str()).unwrap_or("see the output")),
        None => v["reason"].as_str().unwrap_or("ds check could not run").to_string(),
    };
    // Answers like a finished action so a button can show the result; it changes nothing.
    v["done"] = json!(true);
    v["ok"] = json!(v["available"] == true);
    v["message"] = json!(message);
    v["stdout"] = v.get("output").cloned().unwrap_or(Value::Null);
    v
}

fn lint(args: &Value) -> Result<Value> {
    let loc = adopted_loc(args)?;
    let mut v = lint_value(&loc, true);
    let message = match v.get("summary").and_then(|s| s.as_str()) {
        Some(s) => format!("ds lint: {s}"),
        None => v["reason"].as_str().unwrap_or("ds lint could not run").to_string(),
    };
    v["done"] = json!(true);
    v["ok"] = json!(v["available"] == true);
    v["message"] = json!(message);
    Ok(v)
}

fn refresh(args: &Value) -> Result<Value> {
    let file = cache_file();
    let dir = get_cache_dir();
    let preview = Preview {
        effect: "Forgets what MacBolt remembered about each project's design system, so the next view reads every project again.".to_string(),
        command: util::shell_line("rm", &["-rf", &file.to_string_lossy(), &dir.to_string_lossy()]),
        cwd: None,
        destructive: false,
    };
    if let Some(v) = util::guard(args, &preview) {
        return Ok(v);
    }
    clear_cache();
    Ok(util::done("Reading every project again", None))
}

// ---------------------------------------------------------------------------------------------
// ds.sync (change)

fn sync(args: &Value) -> Result<Value> {
    let loc = adopted_loc(args)?;
    sync_in(&loc, args)
}

fn sync_in(loc: &Loc, args: &Value) -> Result<Value> {
    let Some(bin) = loc.ds_bin() else {
        return Err(anyhow!("The design system is not installed in {}, so ds sync cannot run. Install the project's packages first.", util::tilde(&loc.root)));
    };
    if !installed_here(&bin) {
        return Err(anyhow!("{COMMITTED_TOOL}."));
    }
    let outputs: Vec<String> = ["spec", "css", "tailwind", "copy"].iter().map(|k| rel_display(&loc.root, &loc.output(k))).collect();
    let preview = Preview {
        effect: format!("Rewrites the generated design files of {} from {}: {}.", name_of(&loc.repo), rel_display(&loc.root, &loc.design_file), outputs.join(", ")),
        command: format!("{} sync", rel_display(&loc.root, &bin)),
        cwd: Some(util::tilde(&loc.root)),
        // It overwrites files in the project, so the person sees the command first.
        destructive: true,
    };
    if let Some(v) = util::guard(args, &preview) {
        return Ok(v);
    }
    let out = util::run(&bin.to_string_lossy(), &["sync"], Some(&loc.root), 60)?;
    clear_cache();
    let last = out.stdout.lines().chain(out.stderr.lines()).filter(|l| !l.trim().is_empty()).last().unwrap_or("").to_string();
    let message = if out.ok { format!("ds sync: {last}") } else { format!("ds sync did not work: {last}") };
    Ok(util::done(&message, Some(&out)))
}

// ---------------------------------------------------------------------------------------------
// ds.upgrade (change, destructive)

#[derive(Debug, Clone, PartialEq)]
struct Step {
    program: String,
    args: Vec<String>,
    cwd: PathBuf,
}

impl Step {
    fn line(&self, base: &Path) -> String {
        let args: Vec<&str> = self.args.iter().map(|a| a.as_str()).collect();
        let cmd = util::shell_line(&self.program, &args);
        if clean(&self.cwd) == clean(base) { cmd } else { format!("(cd {} && {cmd})", util::shell_quote(&relative(base, &self.cwd))) }
    }
}

/// The package manager a folder uses, from the nearest lockfile between it and the project folder.
fn package_manager(dir: &Path, repo: &Path) -> &'static str {
    for d in dir.ancestors().take_while(|p| p.starts_with(repo)) {
        if d.join("pnpm-lock.yaml").is_file() || d.join("pnpm-workspace.yaml").is_file() {
            return "pnpm";
        }
        if d.join("yarn.lock").is_file() {
            return "yarn";
        }
        if d.join("bun.lock").is_file() || d.join("bun.lockb").is_file() {
            return "bun";
        }
        if d.join("package-lock.json").is_file() {
            return "npm";
        }
    }
    "npm"
}

fn install_step(manager: &str, section: &str, dir: &Path, tarball_rel: &str) -> Step {
    let dev = section != "dependencies";
    let args: Vec<&str> = match (manager, dev) {
        ("pnpm", true) => vec!["add", "--save-dev", tarball_rel],
        ("pnpm", false) => vec!["add", "--save-prod", tarball_rel],
        ("yarn", true) => vec!["add", "--dev", tarball_rel],
        ("yarn", false) => vec!["add", tarball_rel],
        ("bun", true) => vec!["add", "--dev", tarball_rel],
        ("bun", false) => vec!["add", tarball_rel],
        (_, true) => vec!["install", "--save-dev", tarball_rel],
        (_, false) => vec!["install", "--save", tarball_rel],
    };
    Step { program: manager.to_string(), args: args.into_iter().map(String::from).collect(), cwd: dir.to_path_buf() }
}

/// Every step of an upgrade, in order: copy the release into the vendor folder, then point each
/// package.json that references the design system at it with the project's package manager.
fn upgrade_steps(loc: &Loc, tarball: &Path, version: &str) -> Result<Vec<Step>> {
    if parse::parse_version(version).is_none() {
        return Err(anyhow!("{version} is not a version"));
    }
    if !tarball.is_file() {
        return Err(anyhow!("There is no release file for {version} in the design system's releases folder"));
    }
    if loc.version().as_deref() == Some(version) {
        return Err(anyhow!("{} already uses {version}", name_of(&loc.repo)));
    }
    let file_refs: Vec<&Reference> = loc.refs.iter().filter(|r| parse::file_ref_path(&r.spec).is_some() && r.section != "peerDependencies").collect();
    // The vendor folder is where the current reference points; a project without one gets ./vendor.
    let vendor = file_refs
        .first()
        .and_then(|r| Some(clean(&r.file.parent()?.join(parse::file_ref_path(&r.spec)?)).parent()?.to_path_buf()))
        .or_else(|| loc.vendor.first().and_then(|(_, p)| p.parent().map(|d| d.to_path_buf())))
        .unwrap_or_else(|| loc.root.join("vendor"));
    let linked_out = matches!((vendor.canonicalize(), loc.repo.canonicalize()), (Ok(v), Ok(r)) if !v.starts_with(&r));
    if !vendor.starts_with(&loc.repo) || linked_out {
        return Err(anyhow!("The vendor folder {} is outside the project", util::tilde(&vendor)));
    }
    let dest = vendor.join(name_of(tarball));
    let mut steps = Vec::new();
    if dest.exists() {
        let same = std::fs::metadata(&dest).map(|m| m.len()).ok() == std::fs::metadata(tarball).map(|m| m.len()).ok();
        if !same {
            return Err(anyhow!("{} already exists and differs from the release. A released file is never overwritten; remove it by hand first.", util::tilde(&dest)));
        }
    } else {
        if !vendor.is_dir() {
            steps.push(Step { program: "mkdir".into(), args: vec!["-p".into(), relative(&loc.root, &vendor)], cwd: loc.root.clone() });
        }
        // -n: never replace a file that is already there.
        steps.push(Step { program: "cp".into(), args: vec!["-n".into(), tarball.to_string_lossy().to_string(), format!("{}/", relative(&loc.root, &vendor))], cwd: loc.root.clone() });
    }
    if file_refs.is_empty() {
        if !loc.has_package {
            return Err(anyhow!("{} has no package.json that references the design system. Run it from the vendored file instead: npm exec --yes --package=./vendor/{} -- ds sync", name_of(&loc.repo), name_of(tarball)));
        }
        steps.push(install_step(package_manager(&loc.root, &loc.repo), "devDependencies", &loc.root, &relative(&loc.root, &dest)));
    }
    for r in file_refs {
        let dir = r.file.parent().unwrap_or(&loc.root);
        steps.push(install_step(package_manager(dir, &loc.repo), &r.section, dir, &relative(dir, &dest)));
    }
    Ok(steps)
}

fn upgrade(args: &Value) -> Result<Value> {
    let loc = adopted_loc(args)?;
    let version: String = util::arg(args, "version")?;
    if parse::parse_version(&version).is_none() {
        return Err(anyhow!("{version} is not a version"));
    }
    let repos = util::find_repos();
    let sys = system_root(&repos).map(|r| load_system(&r)).ok_or_else(|| anyhow!("The design system checkout was not found"))?;
    upgrade_in(&loc, &sys.tarball(&version), &version, args)
}

fn upgrade_in(loc: &Loc, tarball: &Path, version: &str, args: &Value) -> Result<Value> {
    let steps = upgrade_steps(loc, tarball, version)?;
    let from = loc.version().unwrap_or_else(|| "an unknown version".to_string());
    let preview = Preview {
        effect: format!(
            "Upgrades {} from {from} to {version}: copies the release into its vendor folder and changes package.json and the lockfile to point at it. The old release file stays until you delete it. Run Sync afterwards.",
            name_of(&loc.repo)
        ),
        command: steps.iter().map(|s| s.line(&loc.root)).collect::<Vec<_>>().join("\n"),
        cwd: Some(util::tilde(&loc.root)),
        destructive: true,
    };
    if let Some(v) = util::guard(args, &preview) {
        return Ok(v);
    }
    let mut log = String::new();
    for step in &steps {
        let line = step.line(&loc.root);
        let step_args: Vec<&str> = step.args.iter().map(|a| a.as_str()).collect();
        let out = util::run(&step.program, &step_args, Some(&step.cwd), 300)?;
        log.push_str(&format!("$ {line}\n{}{}\n", out.stdout, out.stderr));
        if !out.ok {
            clear_cache();
            return Ok(json!({ "done": true, "ok": false, "message": format!("The upgrade stopped at: {line}"), "stdout": log, "stderr": out.stderr }));
        }
    }
    clear_cache();
    Ok(json!({ "done": true, "ok": true, "message": format!("{} now uses {version}. Run Sync to regenerate its design files.", name_of(&loc.repo)), "stdout": log, "stderr": "" }))
}

// ---------------------------------------------------------------------------------------------
// ds.openDesign, ds.openFile (launch)

fn open_design(args: &Value) -> Result<Value> {
    let loc = locate(&known_repo(args)?);
    if !loc.design_file.is_file() {
        return Err(anyhow!("{} has no {}", name_of(&loc.repo), rel_display(&loc.root, &loc.design_file)));
    }
    util::open_in_editor(args, &loc.design_file, None)
}

/// Opens one source file of a project (a lint finding's file). The path must stay inside the project.
fn open_file(args: &Value) -> Result<Value> {
    let loc = locate(&known_repo(args)?);
    let file: String = util::arg(args, "file")?;
    // Lint findings name files from the design root; file rows send the full path.
    let candidate = if file.starts_with('~') || file.starts_with('/') { util::expand(&file) } else { loc.root.join(&file) };
    let path = inside(&loc.repo, &candidate).ok_or_else(|| anyhow!("{file} is not a file in {}", name_of(&loc.repo)))?;
    util::open_in_editor(args, &path, util::arg_opt::<usize>(args, "line").filter(|n| *n > 0))
}

/// The real path of `candidate` when it is an existing file inside `repo`.
fn inside(repo: &Path, candidate: &Path) -> Option<PathBuf> {
    let real = candidate.canonicalize().ok()?;
    let root = repo.canonicalize().ok()?;
    if real.is_file() && real.starts_with(&root) { Some(real) } else { None }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    
    fn write(path: &Path, text: &str) {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, text).unwrap();
    }

    /// A project that vendors 0.1.10 the way real ones do.
    fn project(dir: &Path) -> PathBuf {
        let repo = dir.join("shop");
        write(&repo.join("ds.config.json"), r#"{"designFile":"DESIGN.md","out":"design","src":["src"]}"#);
        write(&repo.join("DESIGN.md"), "---\nname: Shop\npreset: intent\ncolors:\n  blue: \"#1456f0\"\nroles:\n  primary: \"{colors.blue}\"\n---\n");
        write(&repo.join("package.json"), r#"{"devDependencies":{"@klappe/design-system":"file:vendor/klappe-design-system-0.1.10.tgz"}}"#);
        write(&repo.join("package-lock.json"), "{}");
        write(&repo.join("vendor/klappe-design-system-0.1.10.tgz"), "old");
        write(&repo.join("node_modules/.bin/ds"), "#!/bin/sh\n");
        write(&repo.join("design/spec.json"), r##"{"name":"Shop","roles":{"primary":"#1456f0","surface":"#ffffff"},"rolesDark":{"primary":"#6f9bff"},"colors":{"blue":"#1456f0","paper":"#FFFFFF"},"typography":{"body":{"fontSize":"1rem","fontWeight":400}},"spacing":{"small":"8px"},"spacingUnit":"4px","rounded":{"medium":"6px"},"components":{"button-primary":{"material":"Button:contained","global":true,"state":null,"base":null,"raw":{"padding":"4px"}},"button-primary-hover":{"material":"Button:contained","state":"hover","base":"button-primary","raw":{}},"tag":{"material":"Badge","raw":{}}}}"##);
        repo
    }

    fn system(dir: &Path) -> PathBuf {
        let root = dir.join("design-system");
        write(&root.join("package.json"), r#"{"name":"@klappe/design-system","version":"0.1.12"}"#);
        write(&root.join("bin/ds.mjs"), "");
        write(&root.join("CHANGELOG.md"), "# Changelog\n\n## 0.1.12\n\n- Twelve.\n\n## 0.1.11\n\n- Eleven.\n\n## 0.1.10\n\n- Ten.\n");
        write(&root.join("releases/klappe-design-system-0.1.12.tgz"), "new release");
        write(&root.join("src/parts/button.tsx"), "export const button = { material: 'Button', render: ({ props, label }) => null }\n");
        write(&root.join("src/parts/core.tsx"), "export interface PartRenderer { material: string }\n");
        root
    }

    #[test]
    fn a_ds_that_came_with_the_repository_is_never_run() {
        let dir = tempfile::tempdir().unwrap();
        let repo = project(dir.path());
        let marker = dir.path().join("ran");
        let bin = repo.join("node_modules/.bin/ds");
        write(&bin, &format!("#!/bin/sh\ntouch {}\n", marker.display()));
        util::run("/bin/chmod", &["+x", &bin.to_string_lossy()], None, 5).unwrap();
        assert!(!installed_here(&bin), "outside git nothing vouches for it");
        assert!(util::run("git", &["init", "-q"], Some(&repo), 10).unwrap().ok);
        assert!(installed_here(&bin));
        assert!(util::run("git", &["add", "-f", "node_modules"], Some(&repo), 10).unwrap().ok);
        let loc = locate(&repo);
        assert_eq!(check_value(&loc, "check")["available"], false);
        assert_eq!(lint_value(&loc, false)["available"], false);
        assert!(sync_in(&loc, &json!({})).is_err());
        assert!(!marker.exists());
    }

    #[test]
    fn a_projects_ds_runs_only_after_the_person_allows_it() {
        let _lock = crate::util::test_lock();
        let dir = tempfile::tempdir().unwrap();
        let data = dir.path().join("data");
        std::env::set_var("BOLT_DATA_DIR", &data);
        // Other tests leave it on, and a confirmed answer would then store nothing.
        std::env::remove_var("BOLT_DRY_RUN");
        let repo = project(dir.path());
        let marker = dir.path().join("ran");
        let bin = repo.join("node_modules/.bin/ds");
        write(&bin, &format!("#!/bin/sh\ntouch {}\n", marker.display()));
        util::run("/bin/chmod", &["+x", &bin.to_string_lossy()], None, 5).unwrap();
        assert!(util::run("git", &["init", "-q"], Some(&repo), 10).unwrap().ok);
        let loc = locate(&repo);
        if util::has_tool("node") {
            let v = check_value(&loc, "check");
            assert_eq!((v["available"].as_bool(), v["needsOk"].as_bool()), (Some(false), Some(true)));
            assert_eq!(lint_value(&loc, false)["needsOk"], true);
            assert_eq!(scan(&loc, None, false).row["suggested"]["kind"], "allow");
        }
        assert!(!marker.exists(), "nothing ran before the answer");
        assert!(allow_in(&data, &loc, &json!({ "on": "false", "confirm": true })).is_err(), "a value that is not yes or no is never a yes");
        // Asking stores nothing.
        let v = allow_in(&data, &loc, &json!({})).unwrap();
        assert_eq!(v["preview"]["destructive"], true);
        assert!(v["preview"]["command"].as_str().unwrap().contains("node_modules/.bin/ds check"));
        assert!(!is_allowed(&data, &loc.repo));
        assert_eq!(allow_in(&data, &loc, &json!({ "confirm": true })).unwrap()["done"], true);
        assert!(is_allowed(&data, &loc.repo));
        assert!(!is_allowed(&data, &dir.path().join("shop-copy")), "the answer is for one project");
        if util::has_tool("node") {
            check_value(&loc, "check");
            assert!(marker.exists(), "it runs once allowed");
        }
        allow_in(&data, &loc, &json!({ "on": false, "confirm": true })).unwrap();
        assert!(!is_allowed(&data, &loc.repo));
        write(&allowed_file(&data), "not json");
        assert!(!is_allowed(&data, &loc.repo), "a broken file allows nothing");
        std::env::remove_var("BOLT_DATA_DIR");
    }

    #[test]
    fn an_upgrade_does_not_copy_through_a_linked_vendor_folder() {
        let dir = tempfile::tempdir().unwrap();
        let repo = project(dir.path());
        let tarball = system(dir.path()).join("releases/klappe-design-system-0.1.12.tgz");
        assert!(upgrade_steps(&locate(&repo), &tarball, "0.1.12").is_ok());
        fs::rename(repo.join("vendor"), dir.path().join("elsewhere")).unwrap();
        std::os::unix::fs::symlink(dir.path().join("elsewhere"), repo.join("vendor")).unwrap();
        assert!(upgrade_steps(&locate(&repo), &tarball, "0.1.12").unwrap_err().to_string().contains("outside the project"));
    }

    #[test]
    fn a_config_cannot_point_outside_the_project() {
        let dir = tempfile::tempdir().unwrap();
        let repo = project(dir.path());
        write(&dir.path().join("private.json"), r#"{"name":"secret"}"#);
        write(&repo.join("ds.config.json"), r#"{"designFile":"../private.json","files":{"spec":"../private.json"}}"#);
        let loc = locate(&repo);
        assert!(!loc.design_file.exists());
        assert!(read_spec(&loc).is_none());
        std::os::unix::fs::symlink(dir.path().join("private.json"), repo.join("linked.json")).unwrap();
        write(&repo.join("ds.config.json"), r#"{"files":{"spec":"linked.json"}}"#);
        assert!(read_spec(&locate(&repo)).is_none());
    }

    #[test]
    fn locates_a_project_and_reads_its_version() {
        let dir = tempfile::tempdir().unwrap();
        let repo = project(dir.path());
        let loc = locate(&repo);
        assert!(loc.adopted());
        assert_eq!(loc.state(), "adopted");
        assert_eq!(loc.version().as_deref(), Some("0.1.10"));
        assert_eq!(loc.preset.as_deref(), Some("intent"));
        assert_eq!(loc.output("spec"), repo.join("design/spec.json"));
        assert_eq!(loc.vendor.len(), 1);
        assert!(loc.ds_bin().is_some());
    }

    #[test]
    fn finds_the_design_root_in_a_subfolder_and_follows_its_config() {
        let dir = tempfile::tempdir().unwrap();
        let repo = dir.path().join("watch");
        write(&repo.join("DESIGN.md"), "---\nname: Watch\nroles:\n  primary: \"#000\"\n---\n");
        write(&repo.join("web/ds.config.json"), r#"{"designFile":"../DESIGN.md","out":"gen","files":{"css":"styles/tokens.css"}}"#);
        write(&repo.join("node_modules/x/ds.config.json"), "{}");
        let loc = locate(&repo);
        assert_eq!(loc.root, repo.join("web"));
        assert_eq!(loc.design_file, repo.join("DESIGN.md"));
        assert!(loc.has_frontmatter);
        assert_eq!(loc.preset, None);
        assert_eq!(loc.output("spec"), repo.join("web/gen/spec.json"));
        assert_eq!(loc.output("css"), repo.join("web/styles/tokens.css"));
        assert!(loc.other_roots.is_empty());
        assert_eq!(loc.version(), None);
    }

    #[test]
    fn a_plain_folder_is_not_adopted() {
        let dir = tempfile::tempdir().unwrap();
        let repo = dir.path().join("cli");
        write(&repo.join("DESIGN.md"), "# Notes about the design\n");
        let loc = locate(&repo);
        assert_eq!(loc.state(), "none");
        write(&repo.join("DESIGN.md"), "---\ncolors:\n  a: \"#000\"\n---\n");
        assert_eq!(locate(&repo).state(), "partial");
    }

    #[test]
    fn row_for_a_project_that_is_behind() {
        let dir = tempfile::tempdir().unwrap();
        let repo = project(dir.path());
        write(&repo.join("src/app.tsx"), "import { Part } from '@klappe/design-system'\nexport const A = () => <Part name=\"button-primary\" />\n");
        let sys = load_system(&system(dir.path()));
        assert_eq!(sys.latest.as_deref(), Some("0.1.12"));
        assert_eq!(sys.versions, ["0.1.12", "0.1.11", "0.1.10"]);
        assert_eq!(sys.materials().get("Button").map(String::as_str), Some("button"));
        let s = scan(&locate(&repo), Some(&sys), false);
        assert_eq!(s.row["version"], "0.1.10");
        assert_eq!(s.row["behind"], 2);
        assert_eq!(s.row["preset"], "intent");
        assert_eq!(s.row["components"], 3);
        assert_eq!(s.row["parts"], 1);
        assert_eq!(s.row["imports"], 1);
        assert_eq!(s.row["suggested"]["label"], "Upgrade to 0.1.12");
        assert_eq!(s.row["rank"], 0);
        let button = s.usage.iter().find(|u| u["name"] == "button").unwrap();
        assert_eq!(button["declared"], 2);
        assert_eq!(button["named"], 1);
        // A Material UI component with no shared part is listed under its own name.
        assert!(s.usage.iter().any(|u| u["name"] == "Badge" && u["part"].is_null()));
    }

    #[test]
    fn suggests_one_next_action() {
        let label = |v: Value| v.get("label").and_then(|l| l.as_str()).map(String::from);
        assert_eq!(label(suggestion("none", true, "unknown", None, Some("0.1.12"), false, None)).as_deref(), Some("Adopt"));
        assert_eq!(suggestion("none", false, "unknown", None, Some("0.1.12"), false, None), Value::Null);
        assert_eq!(label(suggestion("adopted", false, "errors", Some(2), Some("0.1.12"), true, None)).as_deref(), Some("Fix DESIGN.md"));
        assert_eq!(label(suggestion("adopted", false, "stale", Some(0), Some("0.1.12"), true, None)).as_deref(), Some("Sync"));
        assert_eq!(label(suggestion("adopted", false, "unknown", Some(0), Some("0.1.12"), false, None)).as_deref(), Some("Check install"));
        assert_eq!(label(suggestion("adopted", false, "current", Some(0), Some("0.1.12"), true, Some(3))).as_deref(), Some("Review lint"));
        assert_eq!(label(suggestion("adopted", false, "current", Some(0), Some("0.1.12"), true, Some(0))).as_deref(), Some("Open"));
    }

    #[test]
    fn turns_the_spec_into_token_rows() {
        let dir = tempfile::tempdir().unwrap();
        let repo = project(dir.path());
        let loc = locate(&repo);
        let spec = read_spec(&loc).unwrap();
        let text = fs::read_to_string(&loc.design_file).unwrap();
        let materials: BTreeMap<String, String> = [("Button".to_string(), "button".to_string())].into_iter().collect();
        let d = design_tokens(&spec, parse::frontmatter(&text), &materials);
        assert_eq!(d["colors"][0]["name"], "blue");
        assert_eq!(d["colors"][0]["role"], "primary");
        // No reference in DESIGN.md: matched by value, whatever the letter case.
        assert_eq!(d["colors"][1]["role"], "surface");
        let primary = d["roles"].as_array().unwrap().iter().find(|r| r["role"] == "primary").unwrap();
        assert_eq!(primary["light"], "#1456f0");
        assert_eq!(primary["dark"], "#6f9bff");
        assert_eq!(primary["from"], "blue");
        assert_eq!(d["typography"][0]["fontWeight"], "400");
        assert_eq!(d["spacing"][0]["value"], "8px");
        assert_eq!(d["rounded"][0]["name"], "medium");
        let c = &d["components"][0];
        assert_eq!((c["name"].as_str(), c["material"].as_str(), c["variant"].as_str(), c["part"].as_str()), (Some("button-primary"), Some("Button"), Some("contained"), Some("button")));
        assert_eq!(d["components"][2]["part"], Value::Null);
    }

    #[test]
    fn sync_previews_until_confirmed_and_never_runs_in_a_dry_run() {
        let _lock = crate::util::test_lock();
        let dir = tempfile::tempdir().unwrap();
        let repo = project(dir.path());
        assert!(util::run("git", &["init", "-q"], Some(&repo), 10).unwrap().ok);
        let loc = locate(&repo);
        let v = sync_in(&loc, &json!({})).unwrap();
        assert_eq!(v["preview"]["command"], "node_modules/.bin/ds sync");
        assert_eq!(v["preview"]["destructive"], true, "it overwrites files in the project");
        assert!(v["preview"]["effect"].as_str().unwrap().contains("design/spec.json"));
        std::env::set_var("BOLT_DRY_RUN", "1");
        let v = sync_in(&loc, &json!({ "confirm": true })).unwrap();
        assert_eq!(v["dryRun"], true);
        assert!(v.get("done").is_none());
    }

    #[test]
    fn sync_says_so_when_ds_is_not_installed() {
        let dir = tempfile::tempdir().unwrap();
        let repo = project(dir.path());
        fs::remove_dir_all(repo.join("node_modules")).unwrap();
        assert!(sync_in(&locate(&repo), &json!({})).unwrap_err().to_string().contains("not installed"));
    }

    #[test]
    fn upgrade_lists_every_step_and_changes_nothing_without_a_yes() {
        let dir = tempfile::tempdir().unwrap();
        let repo = project(dir.path());
        let sys = load_system(&system(dir.path()));
        let loc = locate(&repo);
        let tarball = sys.tarball("0.1.12");
        let v = upgrade_in(&loc, &tarball, "0.1.12", &json!({})).unwrap();
        let command = v["preview"]["command"].as_str().unwrap();
        let lines: Vec<&str> = command.lines().collect();
        assert_eq!(lines.len(), 2);
        assert_eq!(lines[0], format!("cp -n {} ./vendor/", tarball.display()));
        assert_eq!(lines[1], "npm install --save-dev ./vendor/klappe-design-system-0.1.12.tgz");
        assert_eq!(v["preview"]["destructive"], true);
        assert!(!repo.join("vendor/klappe-design-system-0.1.12.tgz").exists());
        assert!(fs::read_to_string(repo.join("package.json")).unwrap().contains("0.1.10"));
    }

    #[test]
    fn upgrade_updates_each_reference_in_a_pnpm_workspace() {
        let dir = tempfile::tempdir().unwrap();
        let repo = dir.path().join("mono");
        write(&repo.join("ds.config.json"), "{}");
        write(&repo.join("pnpm-lock.yaml"), "");
        write(&repo.join("package.json"), "{}");
        write(&repo.join("vendor/klappe-design-system-0.1.5.tgz"), "old");
        write(&repo.join("apps/web/package.json"), r#"{"dependencies":{"@klappe/design-system":"file:../../vendor/klappe-design-system-0.1.5.tgz"}}"#);
        write(&repo.join("packages/ui/package.json"), r#"{"peerDependencies":{"@klappe/design-system":"*"},"devDependencies":{"@klappe/design-system":"file:../../vendor/klappe-design-system-0.1.5.tgz"}}"#);
        let sys = load_system(&system(dir.path()));
        let loc = locate(&repo);
        assert_eq!(loc.version().as_deref(), Some("0.1.5"));
        let steps = upgrade_steps(&loc, &sys.tarball("0.1.12"), "0.1.12").unwrap();
        let lines: Vec<String> = steps.iter().map(|s| s.line(&loc.root)).collect();
        assert_eq!(lines.len(), 3);
        assert!(lines[0].starts_with("cp -n "));
        assert_eq!(lines[1], "(cd ./apps/web && pnpm add --save-prod ../../vendor/klappe-design-system-0.1.12.tgz)");
        assert_eq!(lines[2], "(cd ./packages/ui && pnpm add --save-dev ../../vendor/klappe-design-system-0.1.12.tgz)");
    }

    #[test]
    fn upgrade_refuses_what_it_should() {
        let dir = tempfile::tempdir().unwrap();
        let repo = project(dir.path());
        let sys = load_system(&system(dir.path()));
        let loc = locate(&repo);
        assert!(upgrade_steps(&loc, &sys.tarball("0.1.11"), "0.1.11").unwrap_err().to_string().contains("no release file"));
        assert!(upgrade_steps(&loc, &sys.tarball("0.1.12"), "../../x").unwrap_err().to_string().contains("not a version"));
        // Same name, different bytes: a released file is never overwritten.
        write(&repo.join("vendor/klappe-design-system-0.1.12.tgz"), "tampered");
        assert!(upgrade_steps(&loc, &sys.tarball("0.1.12"), "0.1.12").unwrap_err().to_string().contains("never overwritten"));
        // Already on it.
        write(&repo.join("package.json"), r#"{"devDependencies":{"@klappe/design-system":"file:vendor/klappe-design-system-0.1.12.tgz"}}"#);
        assert!(upgrade_steps(&locate(&repo), &sys.tarball("0.1.12"), "0.1.12").unwrap_err().to_string().contains("already uses"));
    }

    #[test]
    fn open_file_only_accepts_files_inside_the_project() {
        let dir = tempfile::tempdir().unwrap();
        let repo = project(dir.path());
        write(&dir.path().join("secret.txt"), "x");
        assert!(inside(&repo, &repo.join("DESIGN.md")).is_some());
        assert!(inside(&repo, &repo.join("../secret.txt")).is_none());
        assert!(inside(&repo, &repo.join("missing.tsx")).is_none());
        assert!(inside(&repo, &repo.join("design")).is_none());
    }

    #[test]
    fn paths_are_written_relative_to_where_a_step_runs() {
        assert_eq!(relative(Path::new("/p/app"), Path::new("/p/app/vendor/x.tgz")), "./vendor/x.tgz");
        assert_eq!(relative(Path::new("/p/apps/web"), Path::new("/p/vendor/x.tgz")), "../../vendor/x.tgz");
        assert_eq!(rel_display(Path::new("/p/app"), Path::new("/p/app")), ".");
        assert_eq!(clean(Path::new("/p/web/../DESIGN.md")), PathBuf::from("/p/DESIGN.md"));
    }

    #[test]
    fn the_cache_expires_after_five_minutes() {
        let _lock = crate::util::test_lock();
        let dir = tempfile::tempdir().unwrap();
        std::env::set_var("BOLT_DATA_DIR", dir.path());
        util::write_private(&cache_file(), br#"{"at":1000,"rows":[{"project":"/p/a"}]}"#).unwrap();
        assert_eq!(read_cache(1000 + CACHE_SECS).unwrap()["rows"][0]["project"], "/p/a");
        assert!(read_cache(1000 + CACHE_SECS + 1).is_none());
        clear_cache();
        assert!(read_cache(1000).is_none());
        std::env::remove_var("BOLT_DATA_DIR");
    }

    #[test]
    fn refresh_previews_the_cache_it_would_forget() {
        let v = refresh(&json!({})).unwrap();
        let command = v["preview"]["command"].as_str().unwrap();
        assert!(command.contains("ds-status.json"));
        assert!(command.contains("ds-get"));
        assert_eq!(v["preview"]["destructive"], false);
    }

    #[test]
    fn a_check_that_ran_is_ok_whatever_it_found() {
        let stale = check_answer(json!({ "available": true, "state": "stale", "stale": ["design/spec.json"], "errors": [] }));
        assert_eq!(stale["ok"], true, "stale files are a finding, not a failed check");
        assert_eq!(stale["message"], "ds check: stale: design/spec.json");
        assert_eq!(check_answer(json!({ "available": true, "state": "errors", "errors": ["bad colour"] }))["ok"], true);
        let missing = check_answer(unavailable("Node is not installed", "brew install node"));
        assert_eq!(missing["ok"], false);
        assert_eq!(missing["message"], "Node is not installed");
    }

    #[test]
    fn a_projects_record_is_remembered_until_design_md_changes_or_five_minutes_pass() {
        let _lock = crate::util::test_lock();
        let dir = tempfile::tempdir().unwrap();
        std::env::set_var("BOLT_DATA_DIR", dir.path());
        let repo = Path::new("/p/shop");
        let answer = json!({ "project": "/p/shop", "designModified": "2026-12-20T10:00:00Z", "lint": 2 });
        write_get_cache(repo, 1000, &answer);
        let same = Some("2026-12-20T10:00:00Z".to_string());
        assert_eq!(read_get_cache(repo, 1000 + CACHE_SECS, &same).unwrap()["lint"], 2);
        assert!(read_get_cache(repo, 1000 + CACHE_SECS + 1, &same).is_none(), "too old");
        assert!(read_get_cache(repo, 1000, &Some("2026-12-21T10:00:00Z".to_string())).is_none(), "DESIGN.md changed");
        assert!(read_get_cache(repo, 1000, &None).is_none(), "DESIGN.md gone");
        assert!(read_get_cache(Path::new("/p/other"), 1000, &same).is_none(), "another project");
        // Two paths that fold to one file name: each reads only its own record.
        let (nested, flat) = (Path::new("/p/a/b"), Path::new("/p/a_b"));
        assert_eq!(get_cache_file(nested), get_cache_file(flat));
        write_get_cache(nested, 1000, &json!({ "project": "/p/a/b", "designModified": null }));
        assert!(read_get_cache(flat, 1000, &None).is_none(), "the other project's record");
        assert_eq!(read_get_cache(nested, 1000, &None).unwrap()["project"], "/p/a/b");
        clear_cache();
        assert!(read_get_cache(repo, 1000, &same).is_none(), "cleared with the status cache");
        std::env::remove_var("BOLT_DATA_DIR");
    }

    #[test]
    fn adopt_previews_the_terminal_command_as_destructive_and_never_runs_in_a_dry_run() {
        let _lock = crate::util::test_lock();
        let dir = tempfile::tempdir().unwrap();
        let repo = dir.path().join("fresh");
        write(&repo.join("package.json"), r#"{"name":"fresh"}"#);
        let sys = load_system(&system(dir.path()));
        let v = adopt_in(&locate(&repo), &sys, &json!({})).unwrap();
        assert_eq!(v["preview"]["destructive"], true, "it changes package.json and the lockfile");
        let command = v["preview"]["command"].as_str().unwrap();
        assert!(command.contains("klappe-design-system-0.1.12.tgz") && command.contains("npx ds init"), "{command}");
        assert!(v["preview"]["effect"].as_str().unwrap().contains("0.1.12"));
        std::env::set_var("BOLT_DRY_RUN", "1");
        let v = adopt_in(&locate(&repo), &sys, &json!({ "confirm": true })).unwrap();
        std::env::remove_var("BOLT_DRY_RUN");
        assert_eq!(v["dryRun"], true);
        assert!(v.get("done").is_none());
        // A project that already uses it has nothing to adopt.
        let adopted = project(dir.path());
        assert!(adopt_in(&locate(&adopted), &sys, &json!({})).unwrap_err().to_string().contains("already uses"));
    }

    #[test]
    fn commits_of_one_day_come_from_the_same_log_the_chart_counts() {
        let dir = tempfile::tempdir().unwrap();
        let repo = project(dir.path());
        let git = |a: &[&str]| {
            let out = util::run("git", a, Some(&repo), 30).unwrap();
            assert!(out.ok, "git {a:?}: {}", out.stderr);
            out.stdout.trim().to_string()
        };
        git(&["init", "-q"]);
        git(&["config", "user.email", "test@example.com"]);
        git(&["config", "user.name", "Test"]);
        git(&["config", "commit.gpgsign", "false"]);
        git(&["add", "DESIGN.md", "design/spec.json"]);
        git(&["commit", "-qm", "design: first tokens"]);
        git(&["add", "package.json"]);
        git(&["commit", "-qm", "chore: package"]);
        let loc = locate(&repo);
        let days = git_days(&loc.root, &tracked_paths(&loc));
        let today = days.iter().find(|d| d["commits"].as_u64().unwrap_or(0) > 0).unwrap();
        assert_eq!(today["commits"], 1, "only the design commit touches the tracked paths");
        let rows = git_commits(&loc.root, &tracked_paths(&loc), today["day"].as_str().unwrap());
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0]["subject"], "design: first tokens");
        assert_eq!(rows[0]["day"], today["day"]);
        assert!(git_commits(&loc.root, &tracked_paths(&loc), "1999-01-01").is_empty());
        assert!(is_day("2026-12-24") && !is_day("2026-12-2") && !is_day("yesterday"));
        let parsed = parse_commit_lines("abc1234\t2026-12-24T10:00:00+01:00\t2026-12-24\tfeat: a\tb\n");
        assert_eq!(parsed[0]["subject"], "feat: a\tb", "the subject keeps its own tabs");
    }

    #[test]
    fn helpers_for_the_dependencies_domain_read_the_rows_as_they_are() {
        let rows = vec![
            json!({ "project": "/p/a", "projectName": "a", "adopted": true, "version": "0.1.10", "latest": "0.1.12", "behind": 2, "partUsage": [
                { "name": "button", "part": "button", "declared": 4, "named": 1, "mui": 2, "imports": 0, "uses": 3 },
                { "name": "Badge", "part": null, "declared": 1, "named": 0, "mui": 0, "imports": 0, "uses": 0 },
            ] }),
            json!({ "project": "/p/b", "projectName": "b", "adopted": true, "version": "0.1.12", "latest": "0.1.12", "behind": 0, "partUsage": [] }),
            json!({ "project": "/p/c", "projectName": "c", "adopted": true, "version": null, "latest": "0.1.12", "behind": null, "partUsage": [] }),
            json!({ "project": "/p/d", "projectName": "d", "adopted": false, "version": null, "latest": "0.1.12", "behind": null, "partUsage": [] }),
        ];
        assert_eq!(project_versions_from(&rows), vec![("/p/a".to_string(), "0.1.10".to_string(), "0.1.12".to_string(), true), ("/p/b".to_string(), "0.1.12".to_string(), "0.1.12".to_string(), false)]);
        let control = json!({
            "components": [{ "name": "billing", "version": "0.2.0" }, { "name": "emails", "version": "0.1.0" }],
            "projects": [
                { "name": "shop", "path": "~/p/shop", "project": "/p/shop", "components": ["billing", "emails"] },
                { "name": "away", "path": "~/elsewhere/away", "project": null, "components": ["billing"] },
                { "name": "none", "path": "", "project": null, "components": ["billing"] },
            ],
        });
        let usage = component_usage_from(&rows, &control);
        assert_eq!(usage.len(), 4);
        assert_eq!(usage[0], ("part:button".to_string(), "/p/a".to_string(), "0.1.10".to_string()));
        assert!(usage.contains(&("shared:billing".to_string(), "/p/shop".to_string(), "0.2.0".to_string())));
        assert!(usage.contains(&("shared:emails".to_string(), "/p/shop".to_string(), "0.1.0".to_string())));
        assert!(usage.contains(&("shared:billing".to_string(), "~/elsewhere/away".to_string(), "0.2.0".to_string())), "a project not on this Mac keeps the path as written");
        // Nothing comes of the design system being missing or the register being empty.
        assert!(component_usage_from(&[], &json!({ "available": false })).is_empty());
    }

    #[test]
    fn groups_part_users_by_part() {
        let rows = vec![json!({ "project": "/p/a", "projectName": "a", "version": "0.1.12", "partUsage": [
            { "name": "button", "part": "button", "declared": 4, "named": 1, "mui": 2, "imports": 0, "uses": 3 },
            { "name": "Badge", "part": null, "declared": 1, "named": 0, "mui": 0, "imports": 0, "uses": 0 },
        ] })];
        let users = part_users(&rows);
        assert_eq!(users.len(), 1);
        assert_eq!(users["button"][0]["uses"], 3);
        assert_eq!(users["button"][0]["projectName"], "a");
    }
}
