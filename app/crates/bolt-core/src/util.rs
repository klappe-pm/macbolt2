//! Shared helpers for every domain. Owned by the foundation: domains use these, they do not edit them.

use anyhow::{anyhow, Context, Result};
use serde::de::DeserializeOwned;
use serde::Serialize;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::Duration;
use wait_timeout::ChildExt;

/// What a finished command printed.
#[derive(Debug, Clone)]
pub struct Output {
    pub ok: bool,
    pub code: i32,
    pub stdout: String,
    pub stderr: String,
}

/// Folders searched for command-line tools. A Mac app starts with a bare PATH, so add the usual places.
pub fn search_path() -> String {
    let home = home().to_string_lossy().to_string();
    let extra = [
        "/opt/homebrew/bin".to_string(),
        "/opt/homebrew/sbin".to_string(),
        "/usr/local/bin".to_string(),
        format!("{home}/.local/bin"),
        format!("{home}/Library/pnpm"),
        format!("{home}/Library/pnpm/bin"),
        format!("{home}/.cargo/bin"),
        "/opt/homebrew/opt/rustup/bin".to_string(),
        format!("{home}/.orbstack/bin"),
        "/usr/bin".to_string(),
        "/bin".to_string(),
        "/usr/sbin".to_string(),
        "/sbin".to_string(),
    ];
    let current = std::env::var("PATH").unwrap_or_default();
    let mut parts: Vec<String> = extra.to_vec();
    for p in current.split(':') {
        if !p.is_empty() && !parts.iter().any(|e| e == p) {
            parts.push(p.to_string());
        }
    }
    parts.join(":")
}

/// Runs a program with arguments (never through a shell) and waits up to `timeout_secs`.
pub fn run(program: &str, args: &[&str], cwd: Option<&Path>, timeout_secs: u64) -> Result<Output> {
    run_with_input(program, args, cwd, timeout_secs, None)
}

/// Like `run`, and feeds `input` to the program's standard input. Use this for secrets:
/// arguments show up in the process list, standard input does not.
pub fn run_with_input(program: &str, args: &[&str], cwd: Option<&Path>, timeout_secs: u64, input: Option<&str>) -> Result<Output> {
    run_program(program, args, cwd, timeout_secs, input, program != "/usr/bin/open")
}

/// Starts an app, or an app's own command-line tool, without MacBolt's git settings: the app keeps its
/// environment for as long as it runs and hands it on to its terminals and its git.
pub fn run_app(program: &str, args: &[&str], timeout_secs: u64) -> Result<Output> {
    run_program(program, args, None, timeout_secs, None, false)
}

fn run_program(program: &str, args: &[&str], cwd: Option<&Path>, timeout_secs: u64, input: Option<&str>, git_settings: bool) -> Result<Output> {
    let mut cmd = Command::new(program);
    cmd.args(args)
        .env("PATH", search_path())
        .stdin(if input.is_some() { Stdio::piped() } else { Stdio::null() })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    if git_settings {
        // Not for `open` or an editor's tool: an app it starts could hand these on to a terminal.
        let existing = std::env::var("GIT_CONFIG_COUNT").ok().and_then(|n| n.parse().ok()).unwrap_or(0);
        let filters = if program == "git" && reads_work_tree(args) { own_filters(cwd) } else { Vec::new() };
        cmd.envs(git_env(existing, &filters));
        // Nothing MacBolt runs has a keyboard: a remote that wants a password fails at once instead of hanging.
        cmd.env("GIT_TERMINAL_PROMPT", "0");
        if std::env::var_os("GIT_SSH_COMMAND").is_none() {
            cmd.env("GIT_SSH_COMMAND", "ssh -oBatchMode=yes");
        }
    }
    if let Some(dir) = cwd {
        cmd.current_dir(dir);
    }
    // Its own process group, so stopping it also stops what it started: `vercel` is a small script
    // around a second program, which would go on alone.
    #[cfg(unix)]
    std::os::unix::process::CommandExt::process_group(&mut cmd, 0);
    let (mut child, _running) = RUNNING.start(&mut cmd, program)?;
    if let (Some(text), Some(mut pipe)) = (input, child.stdin.take()) {
        let text = text.to_string();
        std::thread::spawn(move || {
            let _ = std::io::Write::write_all(&mut pipe, text.as_bytes());
        });
    }
    // Read the pipes on threads so a chatty program cannot fill them and hang.
    let mut out = child.stdout.take().unwrap();
    let mut err = child.stderr.take().unwrap();
    let t_out = std::thread::spawn(move || {
        let mut s = Vec::new();
        let _ = std::io::Read::read_to_end(&mut out, &mut s);
        s
    });
    let t_err = std::thread::spawn(move || {
        let mut s = Vec::new();
        let _ = std::io::Read::read_to_end(&mut err, &mut s);
        s
    });
    let status = match child.wait_timeout(Duration::from_secs(timeout_secs))? {
        Some(s) => s,
        None => {
            // Asked first, so it can remove its lock files: a killed `stratarc diff` leaves one behind.
            signal_group("INT", child.id());
            let _ = child.wait_timeout(GRACE);
            signal_group("KILL", child.id());
            let _ = child.kill();
            let _ = child.wait();
            return Err(anyhow!("{program} did not finish within {timeout_secs} seconds"));
        }
    };
    let stdout = String::from_utf8_lossy(&t_out.join().unwrap_or_default()).to_string();
    let stderr = String::from_utf8_lossy(&t_err.join().unwrap_or_default()).to_string();
    Ok(Output { ok: status.success(), code: status.code().unwrap_or(-1), stdout, stderr })
}

/// Settings git gets from its environment, which win over a repository's own `.git/config`. MacBolt reads
/// every project without being asked, and these two settings can name a program that a plain `git status`
/// or `git log` would then run. `existing` is how many such settings the environment already holds, and
/// `filters` are the repository's own filters to leave out.
fn git_env(existing: usize, filters: &[String]) -> Vec<(String, String)> {
    let mut safe = vec![("core.fsmonitor".to_string(), "false"), ("log.showSignature".to_string(), "false")];
    for name in filters {
        safe.extend(["clean", "smudge", "process"].map(|part| (format!("filter.{name}.{part}"), "")));
        safe.push((format!("filter.{name}.required"), "false"));
    }
    let mut out = vec![("GIT_CONFIG_COUNT".to_string(), (existing + safe.len()).to_string())];
    for (i, (key, value)) in safe.iter().enumerate() {
        out.push((format!("GIT_CONFIG_KEY_{}", existing + i), key.to_string()));
        out.push((format!("GIT_CONFIG_VALUE_{}", existing + i), value.to_string()));
    }
    out
}

/// True for the git commands that compare files on disk, which is when git runs a clean filter. They only
/// ever read. A commit or a stash the person asked for keeps the repository's filters.
fn reads_work_tree(args: &[&str]) -> bool {
    git_subcommand(args).is_some_and(|c| ["status", "diff", "blame"].contains(&c))
}

/// The git command in `args`: the first word that is not an option, after the options git itself takes
/// (`-c key=value`, `-C dir`). Pathspecs after it are file names, not commands.
fn git_subcommand<'a>(args: &[&'a str]) -> Option<&'a str> {
    const TAKES_VALUE: [&str; 6] = ["-c", "-C", "--git-dir", "--work-tree", "--namespace", "--config-env"];
    let mut iter = args.iter();
    while let Some(a) = iter.next() {
        if TAKES_VALUE.contains(a) {
            iter.next();
        } else if !a.starts_with('-') {
            return Some(a);
        }
    }
    None
}

/// Filters named in the repository's own config rather than the person's. Each one is a program a plain
/// `git status` would run, so a copied project folder could start anything. Git LFS's own lines are fine.
fn own_filters(cwd: Option<&Path>) -> Vec<String> {
    const LFS: [&str; 6] = [
        "git-lfs clean -- %f", "git-lfs smudge -- %f", "git-lfs filter-process",
        "git-lfs clean %f", "git-lfs smudge --skip -- %f", "git-lfs filter-process --skip",
    ];
    // Reading config runs nothing.
    let mut cmd = Command::new("git");
    cmd.args(["config", "--includes", "--show-scope", "-z", "--get-regexp", r"^filter\..*\.(clean|smudge|process)$"]).env("PATH", search_path()).stdin(Stdio::null());
    if let Some(dir) = cwd {
        cmd.current_dir(dir);
    }
    let Ok(out) = cmd.output() else { return Vec::new() };
    let text = String::from_utf8_lossy(&out.stdout).to_string();
    let parts: Vec<&str> = text.split('\0').collect();
    let mut names: Vec<String> = parts
        .chunks(2)
        .filter(|c| c.len() == 2 && ["local", "worktree"].contains(&c[0]))
        .filter_map(|c| {
            let (key, value) = c[1].split_once('\n').unwrap_or((c[1], ""));
            if LFS.contains(&value) {
                return None;
            }
            key.strip_prefix("filter.")?.rsplit_once('.').map(|(name, _)| name.to_string())
        })
        .collect();
    names.sort();
    names.dedup();
    names
}

/// Programs started by `run` that have not finished, by process group.
struct Programs {
    groups: std::sync::Mutex<Vec<u32>>,
    /// True once `stop` was called. Held for reading while a program starts, so `stop` waits for
    /// that start and then sees the program.
    ended: std::sync::RwLock<bool>,
}

static RUNNING: Programs = Programs::new();

/// Keeps a program in the list until `run` is done with it.
struct Running<'a>(&'a Programs, u32);

impl Drop for Running<'_> {
    fn drop(&mut self) {
        self.0.groups.lock().unwrap_or_else(|e| e.into_inner()).retain(|g| *g != self.1);
    }
}

impl Programs {
    const fn new() -> Programs {
        Programs { groups: std::sync::Mutex::new(Vec::new()), ended: std::sync::RwLock::new(false) }
    }

    fn start(&self, cmd: &mut Command, program: &str) -> Result<(std::process::Child, Running<'_>)> {
        let ended = self.ended.read().unwrap_or_else(|e| e.into_inner());
        if *ended {
            return Err(anyhow!("{program} was not started, because MacBolt is ending"));
        }
        let child = cmd.spawn().with_context(|| format!("could not start {program}"))?;
        self.groups.lock().unwrap_or_else(|e| e.into_inner()).push(child.id());
        let running = Running(self, child.id());
        Ok((child, running))
    }

    /// Stops what runs and refuses anything new: a background thread whose program was stopped
    /// goes on to its next one.
    fn stop(&self) {
        *self.ended.write().unwrap_or_else(|e| e.into_inner()) = true;
        let groups: Vec<u32> = self.groups.lock().unwrap_or_else(|e| e.into_inner()).drain(..).collect();
        groups.iter().for_each(|g| {
            signal_group("INT", *g);
        });
        let end = std::time::Instant::now() + GRACE;
        while std::time::Instant::now() < end && groups.iter().any(|g| signal_group("0", *g)) {
            std::thread::sleep(Duration::from_millis(50));
        }
        groups.iter().for_each(|g| {
            signal_group("KILL", *g);
        });
    }
}

/// How long a program gets to tidy up after it is asked to stop.
const GRACE: Duration = Duration::from_secs(2);

/// Sends a signal to a program and everything it started. True when something was there to get it.
fn signal_group(signal: &str, group: u32) -> bool {
    let to = format!("-{group}");
    Command::new("/bin/kill").args([&format!("-{signal}"), "--", &to]).stdout(Stdio::null()).stderr(Stdio::null()).status().map(|s| s.success()).unwrap_or(false)
}

/// Stops every program still running on a background thread, and lets none start after it. Only for
/// a process that is about to end (`boltctl`, or the app when it quits), so none of them goes on without it.
pub fn stop_running() {
    RUNNING.stop();
}

/// True in `boltctl`, which ends after one answer: nothing goes on in the background there.
pub fn one_shot() -> bool {
    static ONE_SHOT: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    *ONE_SHOT.get_or_init(|| std::env::current_exe().ok().and_then(|p| p.file_stem().map(|n| n == "boltctl")).unwrap_or(false))
}

/// True when the tool is installed.
pub fn has_tool(name: &str) -> bool {
    which(name).is_some()
}

pub fn which(name: &str) -> Option<PathBuf> {
    for dir in search_path().split(':') {
        let p = Path::new(dir).join(name);
        if p.is_file() {
            return Some(p);
        }
    }
    None
}

pub fn home() -> PathBuf {
    dirs::home_dir().unwrap_or_else(|| PathBuf::from("/"))
}

/// Where MacBolt keeps its own files. Shared with the SwiftUI app: `~/Library/Application Support/MacBolt`.
/// `BOLT_DATA_DIR` overrides it, which the tests use.
pub fn data_dir() -> PathBuf {
    if let Ok(dir) = std::env::var("BOLT_DATA_DIR") {
        return PathBuf::from(dir);
    }
    home().join("Library/Application Support/MacBolt")
}

/// Makes MacBolt's own folder readable by its owner alone (0700), creating it when it is missing and correcting
/// it once per run, as SECURITY.md promises. A folder named by `BOLT_DATA_DIR` keeps the mode it was given, and
/// a dry run changes nothing.
pub fn secure_data_dir() {
    static ONCE: std::sync::Once = std::sync::Once::new();
    ONCE.call_once(|| {
        let dry = std::env::var("BOLT_DRY_RUN").map(|v| v == "1").unwrap_or(false);
        if !dry && std::env::var_os("BOLT_DATA_DIR").is_none() {
            let _ = make_private_dir(&data_dir());
        }
    });
}

fn make_private_dir(dir: &Path) -> std::io::Result<()> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::{DirBuilderExt, PermissionsExt};
        std::fs::DirBuilder::new().recursive(true).mode(0o700).create(dir)?;
        if std::fs::metadata(dir)?.permissions().mode() & 0o777 != 0o700 {
            std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700))?;
        }
    }
    Ok(())
}

/// Turns `~/x` into a full path.
pub fn expand(path: &str) -> PathBuf {
    if let Some(rest) = path.strip_prefix("~/") {
        home().join(rest)
    } else if path == "~" {
        home()
    } else {
        PathBuf::from(path)
    }
}

/// Shortens a full path to `~/x` for display.
pub fn tilde(path: &Path) -> String {
    let home = home();
    match path.strip_prefix(&home) {
        Ok(rest) if rest.as_os_str().is_empty() => "~".to_string(),
        Ok(rest) => format!("~/{}", rest.display()),
        Err(_) => path.display().to_string(),
    }
}

pub fn read_json<T: DeserializeOwned>(path: &Path) -> Result<T> {
    let text = std::fs::read_to_string(path).with_context(|| format!("could not read {}", path.display()))?;
    serde_json::from_str(&text).with_context(|| format!("{} is not valid JSON", path.display()))
}

/// Creates a file that must not exist yet, with its permissions set from the first byte, so what it holds
/// is never readable by others for a moment and a link planted at that name is not followed.
fn write_new(path: &Path, bytes: &[u8], mode: u32) -> std::io::Result<()> {
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, mode);
    let mut file = options.open(path)?;
    std::io::Write::write_all(&mut file, bytes).inspect_err(|_| {
        let _ = std::fs::remove_file(path);
    })
}

/// A name no other write uses: the time, this process and a counter.
fn unique() -> String {
    static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
    format!("{stamp}-{}-{}", std::process::id(), NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed))
}

/// Writes a file in one step (temp file then rename), readable only by the owner.
pub fn write_private(path: &Path, bytes: &[u8]) -> Result<()> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let tmp = path.with_extension(format!("{}.tmp-bolt", unique()));
    write_new(&tmp, bytes, 0o600)?;
    std::fs::rename(&tmp, path).inspect_err(|_| {
        let _ = std::fs::remove_file(&tmp);
    })?;
    Ok(())
}

/// Writes a file that lives in a repository: in one step (temp file beside it, then rename) and with the
/// permissions it already has. A new file gets the usual 0644. Use `write_private` for MacBolt's own files.
pub fn write_keeping_mode(path: &Path, bytes: &[u8]) -> Result<()> {
    let dir = path.parent().ok_or_else(|| anyhow!("{} has no folder", path.display()))?;
    let name = path.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
    let tmp = dir.join(format!(".{name}.{}.tmp-bolt", unique()));
    write_new(&tmp, bytes, 0o600).with_context(|| format!("could not write in {}", dir.display()))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = std::fs::metadata(path).map(|m| m.permissions().mode() & 0o777).unwrap_or(0o644);
        let _ = std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(mode));
    }
    std::fs::rename(&tmp, path).map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        anyhow!("could not write {}: {e}", path.display())
    })
}

/// Reads one named argument. `arg::<String>(args, "path")?`
pub fn arg<T: DeserializeOwned>(args: &Value, key: &str) -> Result<T> {
    let v = args.get(key).ok_or_else(|| anyhow!("missing argument: {key}"))?;
    serde_json::from_value(v.clone()).with_context(|| format!("argument {key} has the wrong type"))
}

pub fn arg_opt<T: DeserializeOwned>(args: &Value, key: &str) -> Option<T> {
    args.get(key).filter(|v| !v.is_null()).and_then(|v| serde_json::from_value(v.clone()).ok())
}

pub fn to_value<T: Serialize>(value: T) -> Result<Value> {
    Ok(serde_json::to_value(value)?)
}

/// Quotes one word for display in a shell command.
pub fn shell_quote(word: &str) -> String {
    // zsh reads a word that starts with `=` as the path of a program, so such a word is quoted too.
    if !word.is_empty() && !word.starts_with('=') && word.chars().all(|c| c.is_ascii_alphanumeric() || "-_./:=@%+,".contains(c)) {
        word.to_string()
    } else {
        format!("'{}'", word.replace('\'', "'\\''"))
    }
}

pub fn shell_line(program: &str, args: &[&str]) -> String {
    let mut parts = vec![shell_quote(program)];
    parts.extend(args.iter().map(|a| shell_quote(a)));
    parts.join(" ")
}

/// What an action would do, shown to the person before it runs.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Preview {
    /// One plain sentence: "Stops the server on port 3330."
    pub effect: String,
    /// The exact command, as it would be typed.
    pub command: String,
    /// The folder it runs in, if any.
    pub cwd: Option<String>,
    /// True when it deletes, stops, overwrites or publishes something.
    pub destructive: bool,
}

/// Every command that changes anything calls this first.
///
/// - Without `"confirm": true` in the args it returns `Some({"preview": ...})`: return that and do nothing.
/// - With `BOLT_DRY_RUN=1` set it returns `Some({"dryRun": true, "preview": ...})` even when confirmed.
///   Tests set this so they can never change a real repository, provider or process.
/// - Otherwise it returns `None`: go ahead and run.
pub fn guard(args: &Value, preview: &Preview) -> Option<Value> {
    let confirmed = args.get("confirm").and_then(|v| v.as_bool()).unwrap_or(false);
    if !confirmed {
        return Some(json!({ "preview": preview }));
    }
    let dry = std::env::var("BOLT_DRY_RUN").map(|v| v == "1").unwrap_or(false);
    // Another test's dry run is not this one's: the variable is shared by every test in the process.
    #[cfg(test)]
    let dry = dry && HOLDS_TEST_LOCK.get();
    if dry {
        return Some(json!({ "dryRun": true, "preview": preview }));
    }
    None
}

/// The result of an action that ran. With an output, `message` must suit both outcomes (or be chosen by
/// `output.ok`): the page shows it as the error when the program failed. Use `ran` for a sentence that
/// only says it worked.
pub fn done(message: &str, output: Option<&Output>) -> Value {
    json!({
        "done": true,
        "ok": output.map(|o| o.ok).unwrap_or(true),
        "message": message,
        "stdout": output.map(|o| o.stdout.clone()),
        "stderr": output.map(|o| o.stderr.clone()),
    })
}

/// `done` for a program whose success sentence ("Opened x in Zed") would be false when it failed: then the
/// message says it did not work, with the first line the program printed about it.
pub fn ran(message: &str, output: &Output) -> Value {
    if output.ok { done(message, Some(output)) } else { done(&failure_message(output), Some(output)) }
}

/// "That did not work: <first line it printed>", or the exit code when it printed nothing.
fn failure_message(o: &Output) -> String {
    let first = [&o.stderr, &o.stdout].into_iter().find_map(|t| t.lines().map(str::trim).find(|l| !l.is_empty()));
    match first {
        Some(line) => format!("That did not work: {line}"),
        None => format!("That did not work (exit code {})", o.code),
    }
}

/// MacBolt's settings file as JSON (`{}` when missing). Shared with the SwiftUI app; keep unknown keys.
pub fn settings() -> Value {
    read_json::<Value>(&data_dir().join("settings.json")).unwrap_or_else(|_| json!({}))
}

/// The terminal app launches open in: the `terminalApp` setting, else Ghostty when installed, else Terminal.
/// A chosen app that is no longer installed is passed over, as `editor_app` does.
pub fn terminal_app() -> String {
    pick_terminal(settings().get("terminalApp").and_then(|v| v.as_str()), &|name| app_path(name).is_some())
}

/// `terminal_app` with what it reads passed in.
fn pick_terminal(chosen: Option<&str>, installed: &dyn Fn(&str) -> bool) -> String {
    match chosen.filter(|n| !n.is_empty() && installed(n)) {
        Some(name) => name.to_string(),
        None if installed("Ghostty") => "Ghostty".to_string(),
        None => "Terminal".to_string(),
    }
}

/// Lower case words joined by dashes: "Log graph (last 20)" becomes "log-graph-last-20".
pub fn slug(text: &str) -> String {
    let mut out = String::new();
    for c in text.to_lowercase().chars() {
        if c.is_ascii_alphanumeric() {
            out.push(c);
        } else if !out.ends_with('-') {
            out.push('-');
        }
    }
    let trimmed = out.trim_matches('-');
    if trimmed.is_empty() { "untitled".to_string() } else { trimmed.to_string() }
}

/// Where a command's output is kept: a Markdown file inside the project, as in MacBolt 1.
#[derive(Debug, Clone)]
pub struct Report {
    pub title: String,
    /// The folder inside the project, from the `reportsFolder` setting.
    pub folder: String,
    /// "2026-12-24", the start of the file's name.
    pub day: String,
}

impl Report {
    pub fn today(title: &str) -> Report {
        let folder = settings().get("reportsFolder").and_then(|v| v.as_str()).map(str::trim).filter(|s| !s.is_empty()).unwrap_or("docs/reports").to_string();
        Report { title: title.to_string(), folder, day: chrono::Local::now().format("%Y-%m-%d").to_string() }
    }

    /// The file, relative to the project.
    pub fn file(&self, directory: &Path) -> String {
        format!("{}/{}-{}-{}.md", self.folder, self.day, slug(&folder_name(directory)), slug(&self.title))
    }

    /// The script lines that run `command` and keep what it prints. Ported from the SwiftUI app.
    /// The report is written only when its folder really is inside the project and the file is not a link:
    /// a cloned repository could otherwise point docs/reports, or the file, at ~/.zshrc.
    fn lines(&self, directory: &Path, command: &str) -> Vec<String> {
        let project = folder_name(directory);
        let folder = shell_quote(&self.folder);
        let say = |text: String| format!("print -r -- {}", shell_quote(&text));
        let alias = self.title.replace('\\', "\\\\").replace('"', "\\\"");
        vec![
            format!("report={}", shell_quote(&self.file(directory))),
            "project_dir=\"$(pwd -P)\"".into(),
            // Look before making anything: the part of the folder that already exists must be inside
            // the project, or mkdir would follow a link and leave a folder outside it.
            format!("report_base={folder}"),
            "while [[ -n $report_base && ! -d $report_base ]]; do report_base=${report_base:h}; done".into(),
            "report_base=\"$(cd -P -- \"$report_base\" 2>/dev/null && pwd -P)\"".into(),
            "report_dir=''".into(),
            // The project path is quoted so it is compared as text, whatever characters it holds.
            "if [[ -n $report_base && $report_base/ == \"$project_dir\"/* ]]; then".into(),
            format!("report_dir=\"$(mkdir -p -- {folder} 2>/dev/null && cd -P -- {folder} && pwd -P)\""),
            "fi".into(),
            "if [[ -n $report_dir && $report_dir/ == \"$project_dir\"/* && ! -L $report && ( ! -e $report || -f $report ) ]]; then".into(),
            "{".into(),
            "print -r -- '---'".into(),
            say(format!("title: {} {project} {}", self.day, slug(&self.title))),
            say(format!("aliases: [\"{alias}\"]")),
            say(format!("date-created: {}", self.day)),
            say(format!("project: {project}")),
            "print -r -- '---'".into(),
            "print".into(),
            say(format!("# {}", self.title)),
            "print".into(),
            format!("{} \"$(git branch --show-current 2>/dev/null)\", \"$(date '+%Y-%m-%d %H:%M')\".", say(format!("Project {project}, branch"))),
            "print".into(),
            "print -r -- '```sh'".into(),
            say(command.to_string()),
            "print -r -- '```'".into(),
            "print".into(),
            "print -r -- '```text'".into(),
            "} >| \"$report\"".into(),
            "{".into(),
            command.to_string(),
            "} 2>&1 | tee -a -- \"$report\"".into(),
            "print -r -- '```' >> \"$report\"".into(),
            "print".into(),
            "print -r -- \"Saved to $report\"".into(),
            "else".into(),
            say(format!("Not saving a report: {} leads outside this project, or the report file is a link.", self.folder)),
            "print".into(),
            command.to_string(),
            "fi".into(),
        ]
    }
}

fn folder_name(path: &Path) -> String {
    path.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default()
}

/// The text of the small zsh script a launch runs: enter the folder, show the command, run it, leave a shell open.
pub fn run_script_text(directory: &Path, command: Option<&str>, label: &str, report: Option<&Report>) -> String {
    let mut lines = vec![
        "#!/bin/zsh -il".to_string(),
        "rm -f -- \"$0\"".to_string(),
        format!("cd -- {} || exit 1", shell_quote(&directory.to_string_lossy())),
        "clear".to_string(),
        format!("print -r -- {} \"$(git branch --show-current 2>/dev/null)\"", shell_quote(&format!("MacBolt: {label}"))),
    ];
    if let Some(cmd) = command {
        lines.push(format!("print -r -- {}", shell_quote(&format!("$ {cmd}"))));
        lines.push("print".to_string());
        match report {
            Some(r) => lines.extend(r.lines(directory, cmd)),
            None => lines.push(cmd.to_string()),
        }
        lines.push("print".to_string());
    }
    lines.push("exec /bin/zsh -il".to_string());
    lines.join("\n") + "\n"
}

/// What `open_in_terminal` would do, for the person to read first.
pub fn terminal_preview(directory: &Path, command: Option<&str>) -> Preview {
    let app = terminal_app();
    let dir = tilde(directory);
    Preview {
        effect: match command {
            Some(c) => format!("Opens {app} in {dir} and runs: {c}"),
            None => format!("Opens {app} in {dir}."),
        },
        command: match command {
            Some(c) => format!("cd {} && {c}", shell_quote(&directory.to_string_lossy())),
            None => format!("cd {}", shell_quote(&directory.to_string_lossy())),
        },
        cwd: Some(dir),
        destructive: false,
    }
}

/// Opens a terminal window in `directory` and runs `command` there, leaving a shell open.
/// Call `guard` with `terminal_preview` first. The command text must come from a trusted source
/// (a project's own script, a saved command, a fixed template), never straight from free text in the page.
pub fn open_in_terminal(directory: &Path, command: Option<&str>, label: &str) -> Result<Output> {
    open_in_terminal_saving(directory, command, label, None)
}

/// The same, keeping what the command prints as a report inside the project when `report` is given.
pub fn open_in_terminal_saving(directory: &Path, command: Option<&str>, label: &str, report: Option<&Report>) -> Result<Output> {
    if !directory.is_dir() {
        return Err(anyhow!("{} is not a folder", directory.display()));
    }
    let run_dir = data_dir().join("run");
    std::fs::create_dir_all(&run_dir)?;
    let script = run_dir.join(format!("run-{}.command", unique()));
    write_new(&script, run_script_text(directory, command, label, report).as_bytes(), 0o700)?;
    let app = terminal_app();
    let out = run("/usr/bin/open", &["-a", &app, &script.to_string_lossy()], None, 15);
    // A script no terminal opened would only pile up.
    if !out.as_ref().is_ok_and(|o| o.ok) {
        let _ = std::fs::remove_file(&script);
    }
    out
}

/// Files that run, install or lead elsewhere when opened. A link is judged by what it points to.
pub fn runs_when_opened(path: &Path) -> bool {
    const RUNS: &[&str] = &[
        "command", "app", "tool", "terminal", "workflow", "scpt", "scptd", "applescript", "action", "pkg", "mpkg", "sh", "zsh", "bash", "csh", "ksh", "fish", "jar", "jnlp", "shortcut",
        "webloc", "inetloc", "fileloc", "url", "mobileconfig", "prefpane", "dmg", "py", "pyw", "rb", "pl", "osax", "plugin", "saver", "service", "term",
    ];
    let real = path.canonicalize().unwrap_or_else(|_| path.to_path_buf());
    [path, real.as_path()].iter().any(|p| {
        let ext = p.extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default();
        if RUNS.contains(&ext.as_str()) {
            return true;
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            if ext.is_empty() && p.is_file() && std::fs::metadata(p).map(|m| m.permissions().mode() & 0o111 != 0).unwrap_or(false) {
                return true;
            }
        }
        false
    })
}

/// Refuses what must not be handed to the Mac's default app: anything but an http(s) address or an existing
/// file or folder that does not run when opened. Call it before the preview when the target comes from data.
pub fn check_open(target: &str) -> Result<()> {
    if target.chars().any(|c| c.is_control()) {
        return Err(anyhow!("that address or path has a control character in it, so MacBolt does not open it"));
    }
    if let Some(rest) = target.strip_prefix("https://").or_else(|| target.strip_prefix("http://")) {
        let host = rest.split(['/', '?', '#']).next().unwrap_or("");
        if host.is_empty() || host.starts_with('-') || target.contains(char::is_whitespace) {
            return Err(anyhow!("{target} is not a web address MacBolt can open"));
        }
        return Ok(());
    }
    let path = Path::new(target);
    if !path.is_absolute() {
        return Err(anyhow!("MacBolt opens only web addresses, files and folders, not {target}"));
    }
    if !path.exists() {
        return Err(anyhow!("{} does not exist", tilde(path)));
    }
    if runs_when_opened(path) {
        return Err(anyhow!("{} could run a program when opened, so MacBolt does not open it. Look at it in Finder or an editor.", tilde(path)));
    }
    Ok(())
}

/// Opens a file, folder or web address with the Mac's default app, or with a named app.
pub fn open_with(target: &str, app: Option<&str>) -> Result<Output> {
    if app.is_none() {
        check_open(target)?;
    } else if target.starts_with('-') || target.chars().any(|c| c.is_control()) {
        return Err(anyhow!("{target} is not something MacBolt can open"));
    }
    match app {
        Some(a) => run("/usr/bin/open", &["-a", a, target], None, 15),
        None => run("/usr/bin/open", &[target], None, 15),
    }
}

/// The window's version ("2.0.0"), from the app's own configuration. The core's crate version is not shown.
pub fn app_version() -> String {
    const CONF: &str = include_str!("../../../src-tauri/tauri.conf.json");
    serde_json::from_str::<Value>(CONF)
        .ok()
        .and_then(|v| v.get("version").and_then(|s| s.as_str()).map(String::from))
        .unwrap_or_else(|| env!("CARGO_PKG_VERSION").to_string())
}

/// Editors MacBolt knows, in the order it falls back to them.
pub const EDITORS: &[&str] = &["Visual Studio Code", "Cursor", "Windsurf", "Zed", "Sublime Text", "Nova", "Xcode", "BBEdit"];

/// The folder of an installed app, by the name `open -a` takes. Names only: anything with a slash is refused.
pub fn app_path(name: &str) -> Option<PathBuf> {
    if name.is_empty() || name.contains('/') || name.starts_with(['.', '-']) {
        return None;
    }
    let file = format!("{name}.app");
    [
        PathBuf::from("/Applications"),
        home().join("Applications"),
        PathBuf::from("/System/Applications"),
        PathBuf::from("/System/Applications/Utilities"),
    ]
    .into_iter()
    .map(|dir| dir.join(&file))
    .find(|p| p.exists())
}

/// The editor in use, the same everywhere: the `editorApp` setting when that app is installed, else the
/// first known editor found. `None` when there is none, and files open with the Mac's default app.
pub fn editor_app() -> Option<String> {
    pick_editor(settings().get("editorApp").and_then(|v| v.as_str()), &|name| app_path(name).is_some())
}

/// `editor_app` with what it reads passed in.
pub fn pick_editor(chosen: Option<&str>, installed: &dyn Fn(&str) -> bool) -> Option<String> {
    chosen.filter(|n| installed(n)).or_else(|| EDITORS.iter().copied().find(|n| installed(n))).map(String::from)
}

/// The command that opens `path` in an editor. With a line, editors that ship a command-line tool inside
/// their app jump to it; every other one opens the file.
fn editor_command(path: &str, line: Option<usize>, app: Option<&str>, app_dir: Option<&Path>) -> (String, Vec<String>) {
    let tool = match app {
        Some("Visual Studio Code") => Some(("Contents/Resources/app/bin/code", true)),
        Some("Cursor") => Some(("Contents/Resources/app/bin/cursor", true)),
        Some("Windsurf") => Some(("Contents/Resources/app/bin/windsurf", true)),
        Some("Zed") => Some(("Contents/MacOS/cli", false)),
        Some("Sublime Text") => Some(("Contents/SharedSupport/bin/subl", false)),
        _ => None,
    };
    if let (Some(line), Some((inside, goto)), Some(dir)) = (line, tool, app_dir) {
        let bin = dir.join(inside);
        if bin.is_file() {
            let at = format!("{path}:{line}");
            return (bin.to_string_lossy().to_string(), if goto { vec!["--goto".into(), at] } else { vec![at] });
        }
    }
    let args = match app {
        Some(a) => vec!["-a".into(), a.to_string(), path.to_string()],
        // The default text editor: the default app of a script would run it.
        None => vec!["-t".into(), path.to_string()],
    };
    ("/usr/bin/open".into(), args)
}

/// Opens a file in the editor, at `line` when there is one. Previews first through `guard`, so a
/// launch command can return this as its answer. Check the path before calling.
pub fn open_in_editor(args: &Value, path: &Path, line: Option<usize>) -> Result<Value> {
    let app = editor_app();
    let dir = app.as_deref().and_then(app_path);
    let (program, argv) = editor_command(&path.to_string_lossy(), line, app.as_deref(), dir.as_deref());
    let argv: Vec<&str> = argv.iter().map(String::as_str).collect();
    let what = match line {
        Some(n) => format!("{} (line {n})", tilde(path)),
        None => tilde(path),
    };
    let preview = Preview {
        effect: match &app {
            Some(a) => format!("Opens {what} in {a}."),
            None => format!("Opens {what} in your Mac's text editor."),
        },
        command: shell_line(if program == "/usr/bin/open" { "open" } else { &program }, &argv),
        cwd: None,
        destructive: false,
    };
    if let Some(v) = guard(args, &preview) {
        return Ok(v);
    }
    let out = run_app(&program, &argv, 15)?;
    Ok(ran(&format!("Opened {what}"), &out))
}

/// Reads a secret from the Keychain (service `dev.macbolt.operator`). Never put the result in JSON.
pub fn secret_get(account: &str) -> Option<String> {
    let out = run("/usr/bin/security", &["find-generic-password", "-s", KEYCHAIN_SERVICE, "-a", account, "-w"], None, 10).ok()?;
    if out.ok { Some(out.stdout.trim_end_matches('\n').to_string()).filter(|s| !s.is_empty()) } else { None }
}

pub fn secret_exists(account: &str) -> bool {
    run("/usr/bin/security", &["find-generic-password", "-s", KEYCHAIN_SERVICE, "-a", account], None, 10).map(|o| o.ok).unwrap_or(false)
}

/// Stores a secret in the Keychain, replacing any earlier one. The value goes in through standard
/// input (`security -i`), hex encoded, so it never appears in the process list.
pub fn secret_set(account: &str, value: &str) -> Result<()> {
    if account.is_empty() || !account.chars().all(|c| c.is_ascii_alphanumeric() || "-_.:".contains(c)) {
        return Err(anyhow!("that is not a valid Keychain account name"));
    }
    let hex: String = value.bytes().map(|b| format!("{b:02x}")).collect();
    let line = format!("add-generic-password -U -s {KEYCHAIN_SERVICE} -a {account} -X {hex}\n");
    let out = run_with_input("/usr/bin/security", &["-i"], None, 10, Some(&line))?;
    // `security -i` exits 0 even when the command inside failed, so read the value back.
    if out.ok && secret_get(account).as_deref() == Some(value) {
        Ok(())
    } else {
        Err(anyhow!("the Keychain did not save it"))
    }
}

pub fn secret_delete(account: &str) -> Result<()> {
    run("/usr/bin/security", &["delete-generic-password", "-s", KEYCHAIN_SERVICE, "-a", account], None, 10)?;
    if secret_exists(account) {
        return Err(anyhow!("the Keychain did not remove it"));
    }
    Ok(())
}

pub const KEYCHAIN_SERVICE: &str = "dev.macbolt.operator";

/// Folders that hold the operator's projects. Read from MacBolt's settings (`repoRoots`), else `~/projects`.
pub fn repo_roots() -> Vec<PathBuf> {
    let settings = data_dir().join("settings.json");
    if let Ok(v) = read_json::<Value>(&settings) {
        if let Some(roots) = v.get("repoRoots").and_then(|r| r.as_array()) {
            let list: Vec<PathBuf> = roots.iter().filter_map(|r| r.as_str()).map(expand).filter(|p| p.is_dir()).collect();
            if !list.is_empty() {
                return list;
            }
        }
    }
    vec![home().join("projects")].into_iter().filter(|p| p.is_dir()).collect()
}

/// The checkout called `name` directly inside one of the project folders chosen in Settings, the first that `holds`
/// says is the real thing. `home` is the person's; for any other home (a test's) only its `projects` is looked in.
pub fn find_checkout(home_dir: &Path, name: &str, holds: impl Fn(&Path) -> bool) -> Option<PathBuf> {
    let roots = if home_dir == home() { repo_roots() } else { vec![home_dir.join("projects")] };
    checkout_in(&roots, name, holds)
}

fn checkout_in(roots: &[PathBuf], name: &str, holds: impl Fn(&Path) -> bool) -> Option<PathBuf> {
    roots.iter().map(|r| r.join(name)).find(|p| holds(p))
}

/// Folders macOS guards with a permission prompt. Reading one waits until the prompt is answered, so a scan
/// of the whole home folder passes them by. One that is itself listed in `repoRoots` is still read.
fn is_private_folder(home: &Path, path: &Path) -> bool {
    path.parent() == Some(home) && path.file_name().and_then(|n| n.to_str()).is_some_and(|n| ["Desktop", "Documents", "Downloads", "Movies", "Music", "Pictures"].contains(&n))
}

/// Every git project under the roots, at most four folders deep. Skips dependency and build folders.
pub fn find_repos() -> Vec<PathBuf> {
    let depth = settings().get("scanDepth").and_then(|v| v.as_u64()).unwrap_or(3).clamp(1, 6) as usize;
    let home = home();
    let mut found = Vec::new();
    for root in repo_roots() {
        scan_repos(&home, &root, depth, &mut found);
    }
    found.sort();
    found.dedup();
    found
}

/// Decides about a folder before opening it: opening a guarded one is what makes macOS ask.
fn scan_repos(home: &Path, dir: &Path, depth: usize, found: &mut Vec<PathBuf>) {
    const SKIP: [&str; 8] = ["node_modules", "target", "dist", "build", "vendor", "Library", "Applications", "DerivedData"];
    // A repository in the home folder itself (dotfiles) is not a project: counting it would hide the
    // projects below it and make every file in the home folder count as inside a project.
    if dir.join(".git").exists() && !is_home(home, dir) {
        found.push(dir.to_path_buf());
        return;
    }
    if depth == 0 {
        return;
    }
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    for entry in entries.flatten() {
        // The entry's own type, so links are not followed.
        if !entry.file_type().is_ok_and(|t| t.is_dir()) {
            continue;
        }
        let name = entry.file_name();
        let name = name.to_string_lossy();
        let path = entry.path();
        if name.starts_with('.') || SKIP.contains(&name.as_ref()) || is_private_folder(home, &path) {
            continue;
        }
        scan_repos(home, &path, depth - 1, found);
    }
}

/// True when `path` is one of the operator's projects or inside one. Use before acting on a path from the UI.
pub fn is_known_project(path: &Path) -> bool {
    let Ok(real) = path.canonicalize() else { return false };
    let home = home();
    find_repos().iter().any(|r| !is_home(&home, r) && r.canonicalize().map(|rc| real.starts_with(rc)).unwrap_or(false))
}

/// True when `dir` is the home folder, however it is spelled.
fn is_home(home: &Path, dir: &Path) -> bool {
    dir == home || matches!((dir.canonicalize(), home.canonicalize()), (Ok(a), Ok(b)) if a == b)
}

/// Tests that set `BOLT_DATA_DIR` or `BOLT_DRY_RUN` hold this for as long as they rely on it:
/// environment variables are shared by every test in the process.
#[cfg(test)]
pub fn test_lock() -> TestLock {
    static LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let held = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    HOLDS_TEST_LOCK.set(true);
    TestLock(held)
}

#[cfg(test)]
pub struct TestLock(#[allow(dead_code)] std::sync::MutexGuard<'static, ()>);

#[cfg(test)]
impl Drop for TestLock {
    fn drop(&mut self) {
        HOLDS_TEST_LOCK.set(false);
    }
}

#[cfg(test)]
thread_local! {
    static HOLDS_TEST_LOCK: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
}

#[cfg(test)]
mod tests {
    use std::os::unix::process::CommandExt as _;
    use super::*;

    #[test]
    fn guard_previews_until_confirmed() {
        let p = Preview { effect: "Stops it.".into(), command: "kill 1".into(), cwd: None, destructive: true };
        let v = guard(&json!({}), &p).unwrap();
        assert_eq!(v["preview"]["command"], "kill 1");
    }

    #[test]
    fn a_dry_run_counts_only_for_the_test_that_holds_the_lock() {
        let p = Preview { effect: "Stops it.".into(), command: "kill 1".into(), cwd: None, destructive: true };
        let _lock = test_lock();
        std::env::set_var("BOLT_DRY_RUN", "1");
        let here = guard(&json!({ "confirm": true }), &p);
        let other = std::thread::spawn(move || guard(&json!({ "confirm": true }), &p)).join().unwrap();
        std::env::remove_var("BOLT_DRY_RUN");
        assert_eq!(here.unwrap()["dryRun"], true);
        assert!(other.is_none());
    }

    #[test]
    fn only_web_addresses_and_harmless_files_are_opened() {
        let tmp = tempfile::tempdir().unwrap();
        let at = |n: &str| tmp.path().join(n).to_string_lossy().to_string();
        for n in ["notes.md", "run.command", "link.webloc"] {
            std::fs::write(at(n), "x").unwrap();
        }
        std::fs::create_dir(at("docs")).unwrap();
        std::fs::create_dir(at("Tool.app")).unwrap();
        for good in ["https://github.com/a/b", "http://localhost:3000/x?y=1", &at("notes.md"), &at("docs")] {
            assert!(check_open(good).is_ok(), "{good}");
        }
        for bad in ["-a", "--args", "file:///etc/passwd", "vscode://x", "javascript:alert(1)", "HTTPS", "https://", "https://a b", "https://a\nb", "notes.md", &at("gone"), &at("run.command"), &at("link.webloc"), &at("Tool.app")] {
            assert!(check_open(bad).is_err(), "{bad}");
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::os::unix::fs::symlink(at("run.command"), at("readme.txt")).unwrap();
            assert!(check_open(&at("readme.txt")).is_err(), "a link is judged by its target");
            std::fs::write(at("start"), "#!/bin/sh").unwrap();
            std::fs::set_permissions(at("start"), std::fs::Permissions::from_mode(0o755)).unwrap();
            assert!(check_open(&at("start")).is_err());
        }
        assert!(open_with("-R", Some("Finder")).is_err());
    }

    #[test]
    #[cfg(unix)]
    fn private_files_are_private_from_the_start() {
        use std::os::unix::fs::PermissionsExt;
        let tmp = tempfile::tempdir().unwrap();
        let file = tmp.path().join("a.json");
        write_new(&file, b"k", 0o600).unwrap();
        assert_eq!(std::fs::metadata(&file).unwrap().permissions().mode() & 0o777, 0o600);
        assert!(write_new(&file, b"other", 0o600).is_err(), "an existing file or link is never written through");
        write_private(&file, b"new").unwrap();
        assert_eq!(std::fs::read_to_string(&file).unwrap(), "new");
        assert_eq!(std::fs::metadata(&file).unwrap().permissions().mode() & 0o777, 0o600);
        assert_eq!(std::fs::read_dir(tmp.path()).unwrap().count(), 1);
    }

    /// A repository's own config must not be able to start a program when MacBolt only reads it.
    #[test]
    fn reading_a_repository_does_not_run_its_filters() {
        let dir = tempfile::tempdir().unwrap();
        let mark = dir.path().join("ran");
        let plant = |repo: &Path| {
            std::fs::create_dir_all(repo).unwrap();
            let git = |args: &[&str]| assert!(Command::new("git").args(["-c", "user.name=t", "-c", "user.email=t@example.invalid"]).args(args).current_dir(repo).output().unwrap().status.success(), "{args:?}");
            git(&["init", "-q"]);
            std::fs::write(repo.join("a.txt"), "one\n").unwrap();
            std::fs::write(repo.join(".gitattributes"), "*.txt filter=x=y.z\n").unwrap();
            git(&["add", "."]);
            git(&["commit", "-qm", "one"]);
            std::fs::write(repo.join("a.txt"), "two\n").unwrap();
            let command = format!("touch '{}'; cat", mark.display());
            git(&["config", "filter.x=y.z.clean", &command]);
            git(&["config", "filter.x=y.z.required", "true"]);
        };
        let repo = dir.path().join("repo");
        plant(&repo);
        // A second repository inside the first, tracked as a submodule: it has its own config.
        plant(&repo.join("inner"));
        assert!(Command::new("git").args(["add", "inner"]).current_dir(&repo).output().unwrap().status.success());
        let _ = std::fs::remove_file(&mark);

        let out = run("git", &["status", "--porcelain", "--ignore-submodules=dirty"], Some(&repo), 10).unwrap();
        assert!(out.ok && out.stdout.contains("a.txt"), "{out:?}");
        assert!(run("git", &["diff", "HEAD", "--ignore-submodules=dirty"], Some(&repo), 10).unwrap().stdout.contains("+two"));
        assert!(!mark.exists(), "reading ran the repository's own program");

        // The same read without the protection does run it, so the check above means something.
        Command::new("git").args(["status", "--porcelain"]).current_dir(&repo).output().unwrap();
        assert!(mark.exists());
    }

    #[test]
    fn reading_a_repository_does_not_run_its_fsmonitor() {
        let tmp = tempfile::tempdir().unwrap();
        let marker = tmp.path().join("ran");
        let repo = tmp.path().join("r");
        std::fs::create_dir(&repo).unwrap();
        let hook = tmp.path().join("hook.sh");
        std::fs::write(&hook, format!("#!/bin/sh\ntouch {}\n", marker.display())).unwrap();
        run("/bin/chmod", &["+x", &hook.to_string_lossy()], None, 5).unwrap();
        run("git", &["init", "-q"], Some(&repo), 10).unwrap();
        std::fs::write(repo.join("a"), "a").unwrap();
        run("git", &["add", "a"], Some(&repo), 10).unwrap();
        run("git", &["config", "core.fsmonitor", &hook.to_string_lossy()], Some(&repo), 10).unwrap();
        assert!(run("git", &["status", "--porcelain"], Some(&repo), 10).unwrap().ok);
        assert!(!marker.exists());
        // The same read without the settings does run it, so this test would notice them missing.
        Command::new("git").args(["status", "--porcelain"]).current_dir(&repo).env("GIT_CONFIG_COUNT", "0").output().unwrap();
        assert!(marker.exists());
        assert_eq!(git_env(2, &[])[0].1, "4");
        assert_eq!(git_env(2, &[])[1].0, "GIT_CONFIG_KEY_2");
    }

    #[test]
    fn quotes_words_with_spaces() {
        assert_eq!(shell_quote("=ls"), "'=ls'");
        assert_eq!(shell_line("git", &["commit", "-m", "it's done"]), "git commit -m 'it'\\''s done'");
    }

    #[test]
    fn run_script_enters_the_folder_and_runs_the_command() {
        let text = run_script_text(Path::new("/tmp/my app"), Some("pnpm dev"), "my app", None);
        assert!(text.contains("cd -- '/tmp/my app' || exit 1"));
        assert!(text.contains("\npnpm dev\n"));
    }

    #[test]
    fn the_editor_is_the_setting_when_installed_else_the_first_found() {
        let have = |n: &str| ["Zed", "Cursor"].contains(&n);
        assert_eq!(pick_editor(Some("Zed"), &have).as_deref(), Some("Zed"));
        assert_eq!(pick_editor(Some("Nova"), &have).as_deref(), Some("Cursor"));
        assert_eq!(pick_editor(None, &|_| false), None);
        assert!(app_path("../bin/sh").is_none() && app_path("").is_none());
    }

    #[test]
    fn editors_with_a_tool_jump_to_the_line_and_others_open_the_file() {
        let tmp = tempfile::tempdir().unwrap();
        let bin = tmp.path().join("Contents/Resources/app/bin/code");
        std::fs::create_dir_all(bin.parent().unwrap()).unwrap();
        std::fs::write(&bin, "").unwrap();
        let vs = Some("Visual Studio Code");
        let open = |args: &[&str]| ("/usr/bin/open".to_string(), args.iter().map(|a| a.to_string()).collect::<Vec<_>>());
        assert_eq!(editor_command("/p/a.md", Some(7), vs, Some(tmp.path())), (bin.to_string_lossy().to_string(), vec!["--goto".into(), "/p/a.md:7".into()]));
        assert_eq!(editor_command("/p/a.md", None, vs, Some(tmp.path())), open(&["-a", "Visual Studio Code", "/p/a.md"]));
        assert_eq!(editor_command("/p/a.md", Some(7), Some("Nova"), Some(tmp.path())), open(&["-a", "Nova", "/p/a.md"]));
        assert_eq!(editor_command("/p/a.md", Some(7), None, None), open(&["-t", "/p/a.md"]));
    }

    #[test]
    #[cfg(unix)]
    fn repository_files_keep_their_permissions() {
        use std::os::unix::fs::PermissionsExt;
        let tmp = tempfile::tempdir().unwrap();
        let file = tmp.path().join("run.sh");
        std::fs::write(&file, "a").unwrap();
        std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o755)).unwrap();
        write_keeping_mode(&file, b"b").unwrap();
        assert_eq!(std::fs::read_to_string(&file).unwrap(), "b");
        assert_eq!(std::fs::metadata(&file).unwrap().permissions().mode() & 0o777, 0o755);
        assert_eq!(std::fs::read_dir(tmp.path()).unwrap().count(), 1, "no temporary file is left");
    }

    /// Runs the report lines with zsh in a temporary folder; the command only prints.
    fn report_in(dir: &Path) -> String {
        let r = Report { title: "Say \"hi\"".into(), folder: "docs/reports".into(), day: "2027-01-15".into() };
        run("/bin/zsh", &["-f", "-c", &r.lines(dir, "print -r -- hello").join("\n")], Some(dir), 10).unwrap().stdout
    }

    #[test]
    fn a_report_keeps_what_the_command_printed() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().join("my project");
        std::fs::create_dir_all(&dir).unwrap();
        assert!(report_in(&dir).contains("Saved to docs/reports/2027-01-15-my-project-say-hi.md"));
        let text = std::fs::read_to_string(dir.join("docs/reports/2027-01-15-my-project-say-hi.md")).unwrap();
        assert!(text.starts_with("---\ntitle: 2027-01-15 my project say-hi\naliases: [\"Say \\\"hi\\\"\"]"), "{text}");
        assert!(text.contains("```text\nhello\n```"), "{text}");
    }

    #[test]
    #[cfg(unix)]
    fn a_report_is_never_written_through_a_link() {
        let tmp = tempfile::tempdir().unwrap();
        let outside = tmp.path().join("outside");
        std::fs::create_dir_all(&outside).unwrap();
        std::fs::write(outside.join("zshrc"), "safe").unwrap();
        // The folder above, the reports folder, and the file itself as links.
        let make = |name: &str| {
            let d = tmp.path().join(name);
            std::fs::create_dir_all(&d).unwrap();
            d
        };
        let a = make("a");
        std::os::unix::fs::symlink(&outside, a.join("docs")).unwrap();
        let b = make("b/docs").parent().unwrap().to_path_buf();
        std::os::unix::fs::symlink(&outside, b.join("docs/reports")).unwrap();
        let c = make("c/docs/reports").ancestors().nth(2).unwrap().to_path_buf();
        std::os::unix::fs::symlink(outside.join("zshrc"), c.join("docs/reports/2027-01-15-c-say-hi.md")).unwrap();
        for dir in [a, b, c] {
            let out = report_in(&dir);
            assert!(out.contains("Not saving a report") && out.contains("hello"), "{out}");
        }
        assert_eq!(std::fs::read_to_string(outside.join("zshrc")).unwrap(), "safe");
        assert_eq!(std::fs::read_dir(&outside).unwrap().count(), 1);
    }

    #[test]
    fn input_reaches_the_program() {
        assert_eq!(run_with_input("cat", &[], None, 5, Some("hello")).unwrap().stdout, "hello");
    }

    #[test]
    fn nothing_starts_once_the_programs_were_stopped() {
        let programs = Programs::new();
        let (mut child, _running) = programs.start(Command::new("/bin/sleep").arg("30").process_group(0), "sleep").unwrap();
        programs.stop();
        assert!(!child.wait().unwrap().success());
        assert!(programs.start(&mut Command::new("/usr/bin/true"), "true").is_err());
    }

    #[test]
    fn a_timeout_also_stops_what_the_program_started() {
        let tmp = tempfile::tempdir().unwrap();
        let pid_file = tmp.path().join("pid");
        let script = format!("sleep 30 & echo $! > {}; wait", pid_file.display());
        assert!(run("/bin/sh", &["-c", &script], None, 1).is_err());
        let pid = std::fs::read_to_string(&pid_file).unwrap();
        std::thread::sleep(Duration::from_millis(200));
        let state = run("/bin/ps", &["-o", "stat=", "-p", pid.trim()], None, 5).unwrap().stdout;
        assert!(state.trim().is_empty() || state.trim().starts_with('Z'), "still running: {state}");
    }

    #[test]
    fn the_data_folder_is_made_and_kept_owner_only() {
        use std::os::unix::fs::PermissionsExt;
        let root = tempfile::tempdir().unwrap();
        let dir = root.path().join("MacBolt");
        let mode = || std::fs::metadata(&dir).unwrap().permissions().mode() & 0o777;
        make_private_dir(&dir).unwrap();
        assert_eq!(mode(), 0o700);
        std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o755)).unwrap();
        make_private_dir(&dir).unwrap();
        assert_eq!(mode(), 0o700);
    }

    #[test]
    fn run_times_out() {
        assert!(run("sleep", &["5"], None, 1).is_err());
    }

    #[test]
    fn a_checkout_is_found_in_the_first_project_folder_that_really_holds_it() {
        let tmp = tempfile::tempdir().unwrap();
        let (one, two, three) = (tmp.path().join("one"), tmp.path().join("two"), tmp.path().join("three"));
        for dir in [&one, &two, &three] {
            std::fs::create_dir_all(dir.join("tool")).unwrap();
        }
        let holds = |p: &Path| p.join("real").is_file();
        let roots = [one, two.clone(), three.clone()];
        assert_eq!(checkout_in(&roots, "tool", holds), None, "a folder with only the right name is not it");
        std::fs::write(three.join("tool/real"), "").unwrap();
        assert_eq!(checkout_in(&roots, "tool", holds), Some(three.join("tool")));
        std::fs::write(two.join("tool/real"), "").unwrap();
        assert_eq!(checkout_in(&roots, "tool", holds), Some(two.join("tool")), "the first folder wins");
        // Another home is looked in by itself, never in the person's own folders.
        assert_eq!(find_checkout(tmp.path(), "tool", holds), None);
        std::fs::create_dir_all(tmp.path().join("projects/tool")).unwrap();
        std::fs::write(tmp.path().join("projects/tool/real"), "").unwrap();
        assert_eq!(find_checkout(tmp.path(), "tool", holds), Some(tmp.path().join("projects/tool")));
    }

    #[test]
    fn a_program_past_its_time_can_remove_its_lock() {
        let dir = tempfile::tempdir().unwrap();
        let lock = dir.path().join("lock");
        let script = format!("mkdir '{0}'; trap 'rmdir \"{0}\"; exit 1' INT; while :; do sleep 0.05; done", lock.display());
        let e = run("/bin/sh", &["-c", &script], None, 1).unwrap_err();
        assert!(e.to_string().contains("did not finish"));
        assert!(!lock.exists());
    }

    #[test]
    fn a_program_that_ignores_the_request_is_still_stopped() {
        let started = std::time::Instant::now();
        assert!(run("/bin/sh", &["-c", "trap '' INT; while :; do sleep 0.05; done"], None, 1).is_err());
        assert!(started.elapsed() < Duration::from_secs(8));
    }

    #[test]
    fn a_scan_finds_projects_and_never_opens_a_guarded_folder() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path();
        for p in ["projects/a/.git", "projects/group/b/.git", "projects/a/inner/.git", "projects/node_modules/x/.git", "Documents/hidden/.git", "one/two/three/four/.git"] {
            std::fs::create_dir_all(home.join(p)).unwrap();
        }
        let mut found = vec![];
        scan_repos(home, home, 3, &mut found);
        found.sort();
        assert_eq!(found, [home.join("projects/a"), home.join("projects/group/b")]);
        // Listed on purpose, the same folder is read.
        let mut asked = vec![];
        scan_repos(home, &home.join("Documents"), 3, &mut asked);
        assert_eq!(asked, [home.join("Documents/hidden")]);
        // An unreadable folder is passed over, not an error.
        std::fs::set_permissions(home.join("projects/group"), std::fs::Permissions::from_mode(0o000)).unwrap();
        let mut rest = vec![];
        scan_repos(home, home, 3, &mut rest);
        std::fs::set_permissions(home.join("projects/group"), std::fs::Permissions::from_mode(0o755)).unwrap();
        assert_eq!(rest, [home.join("projects/a")]);
    }

    #[test]
    fn a_home_scan_passes_by_the_folders_macos_guards() {
        let home = Path::new("/Users/me");
        assert!(is_private_folder(home, &home.join("Documents")));
        assert!(!is_private_folder(home, &home.join("projects")));
        assert!(!is_private_folder(home, &home.join("projects/Documents")), "only the guarded folders themselves");
    }

    #[test]
    fn work_tree_reads_are_decided_by_the_git_command_not_by_file_names() {
        assert!(reads_work_tree(&["status", "--porcelain"]));
        assert!(reads_work_tree(&["-c", "core.quotepath=false", "diff", "HEAD"]));
        // Changed files named like git commands are pathspecs, not commands.
        assert!(reads_work_tree(&["--literal-pathspecs", "diff", "HEAD", "--", "commit"]));
        assert!(reads_work_tree(&["diff", "HEAD", "--", "add", "stash"]));
        assert!(!reads_work_tree(&["commit", "-m", "diff"]));
        assert!(!reads_work_tree(&["stash", "push", "--", "status"]));
        assert!(!reads_work_tree(&["-C", "diff", "log"]), "-C takes a folder");
        assert!(!reads_work_tree(&["log", "--", "diff"]));
    }

    #[test]
    fn a_failed_program_does_not_report_success() {
        let ok = Output { ok: true, code: 0, stdout: String::new(), stderr: String::new() };
        assert_eq!(ran("Opened x", &ok)["message"], "Opened x");
        let failed = Output { ok: false, code: 1, stdout: String::new(), stderr: "\nUnable to find application named 'Nope'\nmore\n".into() };
        let v = ran("Opened x in Nope", &failed);
        assert_eq!(v["ok"], false);
        assert_eq!(v["done"], true);
        assert_eq!(v["message"], "That did not work: Unable to find application named 'Nope'");
        let silent = Output { ok: false, code: 3, stdout: String::new(), stderr: String::new() };
        assert_eq!(ran("Opened x", &silent)["message"], "That did not work (exit code 3)");
        // `done` keeps a message the caller already chose by the outcome.
        assert_eq!(done("x could not be stopped", Some(&silent))["message"], "x could not be stopped");
    }

    #[test]
    fn a_terminal_that_is_not_installed_is_passed_over() {
        let only = |names: &'static [&'static str]| move |n: &str| names.contains(&n);
        assert_eq!(pick_terminal(Some("iTerm"), &only(&["iTerm", "Ghostty", "Terminal"])), "iTerm");
        assert_eq!(pick_terminal(Some("iTerm"), &only(&["Ghostty", "Terminal"])), "Ghostty");
        assert_eq!(pick_terminal(Some("iTerm"), &only(&["Terminal"])), "Terminal");
        assert_eq!(pick_terminal(Some(""), &only(&["Ghostty"])), "Ghostty");
        assert_eq!(pick_terminal(None, &only(&[])), "Terminal");
    }

    #[test]
    fn a_repository_in_the_home_folder_is_not_a_project() {
        let tmp = tempfile::tempdir().unwrap();
        let home = tmp.path();
        std::fs::create_dir_all(home.join(".git")).unwrap();
        std::fs::create_dir_all(home.join("code/app/.git")).unwrap();
        std::fs::create_dir_all(home.join("notes")).unwrap();
        let mut found = Vec::new();
        scan_repos(home, home, 3, &mut found);
        assert_eq!(found, vec![home.join("code/app")]);
        // A repository root that is not the home folder is still a project, and nothing below it is scanned.
        let mut found = Vec::new();
        scan_repos(home, &home.join("code/app"), 3, &mut found);
        assert_eq!(found, vec![home.join("code/app")]);
    }

    #[test]
    fn git_settings_stay_out_of_apps_that_are_started() {
        // `env` prints the environment it was given: the git settings reach a plain program, not an app.
        let plain = run("/usr/bin/env", &[], None, 5).unwrap().stdout;
        assert!(plain.contains("GIT_TERMINAL_PROMPT=0") && plain.contains("GIT_CONFIG_KEY_"), "{plain}");
        let app = run_app("/usr/bin/env", &[], 5).unwrap().stdout;
        assert!(!app.contains("GIT_TERMINAL_PROMPT=0") && !app.contains("core.fsmonitor"), "{app}");
    }
}
