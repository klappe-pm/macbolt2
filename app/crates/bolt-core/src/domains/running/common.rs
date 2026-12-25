//! Small helpers shared by the three parts of the running domain.

use crate::util;
use chrono::{DateTime, Local};
use once_cell::sync::Lazy;
use regex::Regex;
use serde::Serialize;
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

/// The numeric id of the person using this Mac (the owner of the home folder).
pub fn my_uid() -> u32 {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        std::fs::metadata(util::home()).map(|m| m.uid()).unwrap_or(501)
    }
    #[cfg(not(unix))]
    {
        501
    }
}

/// Every project folder, read once and kept for a few seconds so a list does not walk the disk per row.
pub struct ProjectIndex {
    repos: Vec<(PathBuf, PathBuf)>,
}

static REPO_CACHE: Lazy<Mutex<Option<(Instant, Arc<Vec<(PathBuf, PathBuf)>>)>>> = Lazy::new(|| Mutex::new(None));

impl ProjectIndex {
    pub fn load() -> Self {
        let mut cache = REPO_CACHE.lock().unwrap_or_else(|e| e.into_inner());
        if let Some((at, repos)) = cache.as_ref() {
            if at.elapsed() < Duration::from_secs(20) {
                return Self { repos: repos.as_ref().clone() };
            }
        }
        let repos: Vec<(PathBuf, PathBuf)> =
            util::find_repos().into_iter().map(|p| (p.canonicalize().unwrap_or_else(|_| p.clone()), p)).collect();
        *cache = Some((Instant::now(), Arc::new(repos.clone())));
        Self { repos }
    }

    #[cfg(test)]
    pub fn from_paths(paths: &[&str]) -> Self {
        Self { repos: paths.iter().map(|p| (PathBuf::from(p), PathBuf::from(p))).collect() }
    }

    /// The project a path is inside: (full folder path, display name). The deepest match wins.
    pub fn of(&self, path: &str) -> Option<(String, String)> {
        if path.is_empty() || !path.starts_with('/') {
            return None;
        }
        let p = Path::new(path);
        self.repos
            .iter()
            .filter(|(real, shown)| p.starts_with(real) || p.starts_with(shown))
            .max_by_key(|(real, _)| real.components().count())
            .map(|(_, shown)| {
                (shown.to_string_lossy().to_string(), shown.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default())
            })
    }
}

/// Environment variable names look like `PATH` or `npm_config_registry`. Anything else found in
/// `ps -E` output is more likely a piece of a value, so it is dropped rather than shown.
pub fn is_env_name(name: &str) -> bool {
    if name.is_empty() || name.len() > 64 {
        return false;
    }
    let upper = name.chars().enumerate().all(|(i, c)| c == '_' || c.is_ascii_uppercase() || (i > 0 && c.is_ascii_digit()));
    if upper {
        return true;
    }
    const LOWER: [&str; 6] = ["npm_", "http_proxy", "https_proxy", "no_proxy", "all_proxy", "ftp_proxy"];
    let plain = name.chars().all(|c| c == '_' || c.is_ascii_lowercase() || c.is_ascii_digit());
    plain && LOWER.iter().any(|p| name.starts_with(p))
}

/// Names only from a list of `KEY=value` strings (docker's `Config.Env`). Values never leave this function.
pub fn names_of_pairs<'a>(pairs: impl Iterator<Item = &'a str>) -> Vec<String> {
    let mut names: Vec<String> = pairs
        .filter_map(|p| p.split_once('=').map(|(k, _)| k).or(Some(p)))
        .map(|k| k.trim().to_string())
        .filter(|k| !k.is_empty() && k.len() <= 128 && k.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '.' || c == '-'))
        .collect();
    names.sort();
    names.dedup();
    names
}

/// A file's last lines, for a log section on a detail screen.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LogTail {
    pub path: String,
    pub display: String,
    pub exists: bool,
    pub readable: bool,
    pub size: Option<u64>,
    pub modified: Option<String>,
    pub lines: Vec<String>,
}

const TAIL_BYTES: u64 = 256 * 1024;

/// Reads at most the last 256 KB of a file and returns its text (whole lines only).
fn tail_text(path: &Path) -> Option<String> {
    use std::io::{Read, Seek, SeekFrom};
    let mut file = std::fs::File::open(path).ok()?;
    let len = file.metadata().ok()?.len();
    let start = len.saturating_sub(TAIL_BYTES);
    file.seek(SeekFrom::Start(start)).ok()?;
    let mut buf = Vec::new();
    file.take(TAIL_BYTES).read_to_end(&mut buf).ok()?;
    let text = String::from_utf8_lossy(&buf).to_string();
    if start > 0 {
        // The first line is probably cut in half: drop it.
        Some(text.split_once('\n').map(|(_, rest)| rest.to_string()).unwrap_or_default())
    } else {
        Some(text)
    }
}

pub fn last_lines(text: &str, count: usize) -> Vec<String> {
    let lines: Vec<&str> = text.lines().collect();
    let from = lines.len().saturating_sub(count);
    // Programs print connection strings and tokens into their logs.
    lines[from..].iter().map(|l| clip(&redact(l), 2000)).collect()
}

pub fn clip(text: &str, max: usize) -> String {
    if text.chars().count() <= max {
        text.to_string()
    } else {
        let cut: String = text.chars().take(max).collect();
        format!("{cut}…")
    }
}

/// The last `count` lines of a log file plus, when its lines carry dates, how many lines each day wrote.
pub fn read_log(path: &str, count: usize) -> (LogTail, Vec<DayCount>) {
    let full = util::expand(path);
    let meta = std::fs::metadata(&full).ok().filter(|m| m.is_file());
    let mut tail = LogTail {
        path: full.to_string_lossy().to_string(),
        display: util::tilde(&full),
        exists: meta.is_some(),
        readable: false,
        size: meta.as_ref().map(|m| m.len()),
        modified: meta.as_ref().and_then(|m| m.modified().ok()).map(|t| DateTime::<Local>::from(t).to_rfc3339_opts(chrono::SecondsFormat::Secs, false)),
        lines: Vec::new(),
    };
    if meta.is_none() || !full.is_absolute() {
        return (tail, Vec::new());
    }
    match tail_text(&full) {
        Some(text) => {
            tail.readable = true;
            tail.lines = last_lines(&text, count);
            (tail, lines_by_day(&text))
        }
        None => (tail, Vec::new()),
    }
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DayCount {
    pub day: String,
    pub lines: u64,
}

static DAY_RE: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?:^|\D)(20\d\d-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01]))(?:\D|$)").unwrap());

/// Counts log lines per day for lines that start with a date (within the first 40 characters).
pub fn lines_by_day(text: &str) -> Vec<DayCount> {
    let mut days: BTreeMap<String, u64> = BTreeMap::new();
    for line in text.lines() {
        let head: String = line.chars().take(40).collect();
        if let Some(m) = DAY_RE.captures(&head).and_then(|c| c.get(1)) {
            *days.entry(m.as_str().to_string()).or_default() += 1;
        }
    }
    days.into_iter().map(|(day, lines)| DayCount { day, lines }).collect()
}

const SECRET_WORD: &str = "(?:token|secret|password|passwd|api[-_]?key|apikey|auth|credential)";
/// `--token abc`: a dashed flag, then the value as the next word.
static SECRET_FLAG: Lazy<Regex> =
    Lazy::new(|| Regex::new(&format!(r"(?i)((?:^|[\s'\x22])-{{1,2}}[a-z0-9_.-]*{SECRET_WORD}[a-z0-9_.-]*\s+)([^\s'\x22-][^\s'\x22]*)")).unwrap());
/// `API_KEY=abc`, `--token=abc`, `Authorization: abc`.
static SECRET_PAIR: Lazy<Regex> =
    Lazy::new(|| Regex::new(&format!(r"(?i)((?:^|[\s'\x22])-{{0,2}}[a-z0-9_.-]*{SECRET_WORD}[a-z0-9_.-]*(?:=|:\s*))([^\s'\x22]+)")).unwrap());
static AUTH_SCHEME: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?i)\b(bearer|basic)\s+[^\s'\x22]+").unwrap());
static URL_PASSWORD: Lazy<Regex> = Lazy::new(|| Regex::new(r"(://[^/\s:@]*:)([^@\s/]+)@").unwrap());

/// Hides values that look like secrets in a command line before it leaves the core:
/// `--token abc`, `API_KEY=abc`, `Authorization: Bearer abc`, `postgres://user:pass@host`.
pub fn redact(text: &str) -> String {
    let step = URL_PASSWORD.replace_all(text, "${1}(hidden)@");
    let step = AUTH_SCHEME.replace_all(&step, "${1} (hidden)");
    let step = SECRET_PAIR.replace_all(&step, "${1}(hidden)");
    SECRET_FLAG.replace_all(&step, "${1}(hidden)").to_string()
}

/// The same hiding for a list of arguments: each one on its own, and a value that follows a secret-looking flag.
pub fn redact_args(args: &[String]) -> Vec<String> {
    args.iter()
        .enumerate()
        .map(|(i, arg)| {
            if i > 0 && redact(&format!("{} {arg}", args[i - 1])).ends_with(" (hidden)") && !arg.starts_with('-') {
                "(hidden)".to_string()
            } else {
                redact(arg)
            }
        })
        .collect()
}

/// Seconds as an ISO time that many seconds before now.
pub fn started_iso(seconds_ago: u64) -> String {
    (Local::now() - chrono::Duration::seconds(seconds_ago as i64)).to_rfc3339_opts(chrono::SecondsFormat::Secs, false)
}

pub fn basename(path: &str) -> &str {
    path.trim_end_matches('/').rsplit('/').next().unwrap_or(path)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn env_names_keep_conventional_names_only() {
        assert!(is_env_name("PATH"));
        assert!(is_env_name("AWS_SECRET_ACCESS_KEY"));
        assert!(is_env_name("npm_config_registry"));
        assert!(is_env_name("__CF_USER_TEXT_ENCODING"));
        assert!(!is_env_name("dXNlcjpwYXNz")); // a piece of a base64 value
        assert!(!is_env_name("9LIVES"));
        assert!(!is_env_name(""));
        assert!(!is_env_name("lowercase"));
    }

    #[test]
    fn hides_secrets_in_command_lines() {
        assert_eq!(redact("node server.js --port 3000"), "node server.js --port 3000");
        assert_eq!(redact("redis://:hunter2@localhost:6379"), "redis://:(hidden)@localhost:6379");
        assert_eq!(last_lines("a\nAPI_KEY=abc123", 5), ["a", "API_KEY=(hidden)"]);
        assert_eq!(redact("cli --token sk-abc123 --verbose"), "cli --token (hidden) --verbose");
        assert_eq!(redact("cli --api-key=sk-abc123"), "cli --api-key=(hidden)");
        assert_eq!(redact("env GITHUB_TOKEN=ghp_abc node x.js"), "env GITHUB_TOKEN=(hidden) node x.js");
        assert_eq!(redact("psql postgres://me:hunter2@localhost:5432/db"), "psql postgres://me:(hidden)@localhost:5432/db");
        let auth = redact("curl -H 'Authorization: Bearer abc.def' https://x.test");
        assert!(!auth.contains("abc.def"), "{auth}");
        assert!(auth.ends_with("https://x.test"));
        assert_eq!(redact("vite --host http://localhost:5173"), "vite --host http://localhost:5173");
        assert_eq!(redact("node auth-server.js --port 3000"), "node auth-server.js --port 3000");
        assert_eq!(redact("node /p/token-service/main.js start"), "node /p/token-service/main.js start");
        assert_eq!(redact("cli --password --force"), "cli --password --force");
        let args: Vec<String> = ["/bin/tool", "--token", "sk-abc", "--name", "my job", "KEY_SECRET=x"].iter().map(|s| s.to_string()).collect();
        assert_eq!(redact_args(&args), vec!["/bin/tool", "--token", "(hidden)", "--name", "my job", "KEY_SECRET=(hidden)"]);
    }

    #[test]
    fn pair_names_drop_values() {
        let names = names_of_pairs(["TOKEN=abc=def", "PATH=/usr/bin", "EMPTY", "bad name=1"].into_iter());
        assert_eq!(names, vec!["EMPTY", "PATH", "TOKEN"]);
        assert!(!serde_json::to_string(&names).unwrap().contains("abc"));
    }

    #[test]
    fn project_index_picks_the_deepest_project() {
        let idx = ProjectIndex::from_paths(&["/p/mono", "/p/mono/apps/web", "/p/other"]);
        assert_eq!(idx.of("/p/mono/apps/web/src").unwrap().0, "/p/mono/apps/web");
        assert_eq!(idx.of("/p/mono/tools").unwrap().1, "mono");
        assert!(idx.of("/p/monolith").is_none());
        assert!(idx.of("relative/path").is_none());
    }

    #[test]
    fn counts_log_lines_by_day() {
        let text = "2026-12-23T06:00:01Z start\n2026-12-23 06:00:02 done\n[2026-12-24 06:00:00] start\na line whose date comes far too late to be its time: 2026-12-25\n12026-12-250 is not a date\n";
        let days = lines_by_day(text);
        assert_eq!(days, vec![DayCount { day: "2026-12-23".into(), lines: 2 }, DayCount { day: "2026-12-24".into(), lines: 1 }]);
    }

    #[test]
    fn reads_the_end_of_a_log() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("job.log");
        let text: String = (1..=100).map(|i| format!("line {i}\n")).collect();
        std::fs::write(&file, text).unwrap();
        let (tail, days) = read_log(&file.to_string_lossy(), 40);
        assert!(tail.exists && tail.readable);
        assert_eq!(tail.lines.len(), 40);
        assert_eq!(tail.lines.last().unwrap(), "line 100");
        assert!(days.is_empty());
        let (missing, _) = read_log(&dir.path().join("none.log").to_string_lossy(), 40);
        assert!(!missing.exists && missing.lines.is_empty());
    }
}
