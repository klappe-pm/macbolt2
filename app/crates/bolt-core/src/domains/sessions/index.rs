//! The sessions index: one summary per transcript, cached in `data_dir()/cache/sessions-index.json`.
//! A transcript is read again only when its size or modified time changes.

use super::model::{Parsed, Summary};
use super::{claude, codex};
use crate::util;
use once_cell::sync::Lazy;
use rayon::prelude::*;
use regex::Regex;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

const VERSION: u32 = 4;
/// Larger transcripts are counted but not read.
const MAX_BYTES: u64 = 400 * 1024 * 1024;

pub static SESSION_ID: Lazy<Regex> = Lazy::new(|| Regex::new(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$").unwrap());

/// Where the runtimes keep their files and where MacBolt keeps its own. Tests point these at temp folders.
#[derive(Debug, Clone)]
pub struct Roots {
    pub claude: PathBuf,
    pub codex: PathBuf,
    pub data: PathBuf,
}

impl Roots {
    pub fn real() -> Self {
        Roots { claude: util::home().join(".claude"), codex: util::home().join(".codex"), data: util::data_dir() }
    }
    pub fn cache_file(&self) -> PathBuf {
        self.data.join("cache/sessions-index.json")
    }
}

#[derive(Debug, Clone)]
pub struct Indexed {
    pub file: PathBuf,
    pub size: u64,
    pub summary: Summary,
}

#[derive(Debug, Default)]
pub struct Index {
    pub sessions: Vec<Indexed>,
    pub claude_files: usize,
    pub codex_files: usize,
    /// Transcripts read on this call (the rest came from the cache).
    pub read_now: usize,
    pub too_large: usize,
}

impl Index {
    pub fn find(&self, id: &str) -> Option<&Indexed> {
        self.sessions.iter().find(|s| s.summary.id == id)
    }
}

#[derive(Serialize, Deserialize, Default)]
struct Cache {
    version: u32,
    files: BTreeMap<String, Cached>,
}

#[derive(Serialize, Deserialize, Clone)]
struct Cached {
    size: u64,
    mtime: i64,
    /// `None` for a transcript with nothing in it.
    summary: Option<Summary>,
}

struct Candidate {
    file: PathBuf,
    size: u64,
    mtime: i64,
    codex: bool,
}

fn stat(path: &Path) -> Option<(u64, i64)> {
    let meta = std::fs::symlink_metadata(path).ok()?;
    if !meta.is_file() {
        return None; // links and folders are never followed
    }
    let mtime = meta.modified().ok()?.duration_since(std::time::UNIX_EPOCH).ok()?.as_millis() as i64;
    Some((meta.len(), mtime))
}

fn candidates(roots: &Roots) -> Vec<Candidate> {
    let mut out = Vec::new();
    if let Ok(folders) = std::fs::read_dir(roots.claude.join("projects")) {
        for folder in folders.flatten() {
            if !folder.file_type().map(|t| t.is_dir()).unwrap_or(false) {
                continue;
            }
            let Ok(files) = std::fs::read_dir(folder.path()) else { continue };
            for f in files.flatten() {
                let path = f.path();
                let named = path.extension().map(|e| e == "jsonl").unwrap_or(false)
                    && path.file_stem().and_then(|s| s.to_str()).map(|s| SESSION_ID.is_match(s)).unwrap_or(false);
                if !named {
                    continue;
                }
                if let Some((size, mtime)) = stat(&path) {
                    out.push(Candidate { file: path, size, mtime, codex: false });
                }
            }
        }
    }
    let codex_sessions = roots.codex.join("sessions");
    if codex_sessions.is_dir() {
        for entry in walkdir::WalkDir::new(&codex_sessions).max_depth(4).follow_links(false).into_iter().flatten() {
            let name = entry.file_name().to_string_lossy();
            if !entry.file_type().is_file() || !name.starts_with("rollout-") || !name.ends_with(".jsonl") {
                continue;
            }
            if let Some((size, mtime)) = stat(entry.path()) {
                out.push(Candidate { file: entry.path().to_path_buf(), size, mtime, codex: true });
            }
        }
    }
    out
}

/// The session id in a transcript's file name.
pub fn id_from_file(path: &Path) -> String {
    let stem = path.file_stem().and_then(|s| s.to_str()).unwrap_or("");
    if stem.len() >= 36 && SESSION_ID.is_match(&stem[stem.len() - 36..]) {
        stem[stem.len() - 36..].to_string()
    } else {
        stem.to_string()
    }
}

pub fn is_codex_file(path: &Path) -> bool {
    path.file_name().and_then(|n| n.to_str()).map(|n| n.starts_with("rollout-")).unwrap_or(false)
}

/// Reads one transcript in full.
pub fn parse_file(path: &Path) -> anyhow::Result<Parsed> {
    let bytes = std::fs::read(path)?;
    let id = id_from_file(path);
    Ok(if is_codex_file(path) { codex::parse(&id, &bytes) } else { claude::parse(&id, &bytes) })
}

/// Every session on this Mac, newest first. Reads only transcripts that changed since the last call.
pub fn load(roots: &Roots) -> Index {
    load_with(roots, true)
}

/// The index as it was last saved, without reading transcripts that changed since. For screens that only
/// need titles and folders (prompt history, setup options) and should not wait on live sessions.
/// Falls back to a full read when nothing has been saved yet.
pub fn load_saved(roots: &Roots) -> Index {
    if roots.cache_file().is_file() {
        load_with(roots, false)
    } else {
        load_with(roots, true)
    }
}

fn load_with(roots: &Roots, refresh: bool) -> Index {
    let found = candidates(roots);
    let cache_file = roots.cache_file();
    let mut cache: Cache = util::read_json(&cache_file).ok().filter(|c: &Cache| c.version == VERSION).unwrap_or_default();
    cache.version = VERSION;

    let mut index = Index::default();
    let mut stale: Vec<&Candidate> = Vec::new();
    for c in &found {
        if c.codex {
            index.codex_files += 1;
        } else {
            index.claude_files += 1;
        }
        let key = c.file.to_string_lossy();
        let fresh = cache.files.get(key.as_ref()).map(|e| e.size == c.size && e.mtime == c.mtime).unwrap_or(false);
        if !fresh && refresh {
            stale.push(c);
        }
    }
    index.read_now = stale.len();
    let read: Vec<(String, Cached)> = stale
        .par_iter()
        .map(|c| {
            let summary = if c.size > MAX_BYTES {
                None
            } else {
                parse_file(&c.file).ok().filter(|p| p.has_content()).map(|p| p.summary)
            };
            (c.file.to_string_lossy().to_string(), Cached { size: c.size, mtime: c.mtime, summary })
        })
        .collect();
    let mut changed = !read.is_empty();
    for (key, entry) in read {
        cache.files.insert(key, entry);
    }
    let live: std::collections::HashSet<String> = found.iter().map(|c| c.file.to_string_lossy().to_string()).collect();
    let before = cache.files.len();
    cache.files.retain(|k, _| live.contains(k));
    changed |= cache.files.len() != before;
    if changed {
        if let Ok(text) = serde_json::to_vec(&cache) {
            let _ = util::write_private(&cache_file, &text);
        }
    }

    for c in &found {
        if c.size > MAX_BYTES {
            index.too_large += 1;
        }
        let Some(entry) = cache.files.get(c.file.to_string_lossy().as_ref()) else { continue };
        let Some(summary) = entry.summary.clone() else { continue };
        index.sessions.push(Indexed { file: c.file.clone(), size: c.size, summary });
    }
    // Newest first; when one id has two files (a moved project), keep the newer.
    index.sessions.sort_by(|a, b| b.summary.last_active.cmp(&a.summary.last_active).then_with(|| a.summary.id.cmp(&b.summary.id)));
    let mut seen = std::collections::HashSet::new();
    index.sessions.retain(|s| seen.insert(s.summary.id.clone()));
    index
}

#[cfg(test)]
pub(crate) fn test_roots(dir: &Path) -> Roots {
    Roots { claude: dir.join("claude"), codex: dir.join("codex"), data: dir.join("data") }
}

/// Writes the two sample transcripts into temp roots and returns their ids (Claude Code, Codex).
#[cfg(test)]
pub(crate) fn write_samples(roots: &Roots) -> (String, String) {
    let cc = "11111111-2222-3333-4444-555555555555";
    let folder = roots.claude.join("projects/-Users-me-projects-jobbing");
    std::fs::create_dir_all(&folder).unwrap();
    std::fs::write(folder.join(format!("{cc}.jsonl")), claude::SAMPLE).unwrap();
    let cx = "01a299b9-f7e0-7623-87c1-4768f20cb8f0";
    let day = roots.codex.join("sessions/2026/12/21");
    std::fs::create_dir_all(&day).unwrap();
    std::fs::write(day.join(format!("rollout-2026-12-21T10-50-31-{cx}.jsonl")), codex::SAMPLE).unwrap();
    (cc.to_string(), cx.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn indexes_both_runtimes_and_reuses_the_cache() {
        let dir = tempfile::tempdir().unwrap();
        let roots = test_roots(dir.path());
        let (cc, cx) = write_samples(&roots);
        // A subagent transcript and a stray file must not be listed as sessions.
        let sub = roots.claude.join(format!("projects/-Users-me-projects-jobbing/{cc}/subagents"));
        std::fs::create_dir_all(&sub).unwrap();
        std::fs::write(sub.join("agent-a1.jsonl"), claude::SAMPLE).unwrap();
        std::fs::write(roots.claude.join("projects/-Users-me-projects-jobbing/notes.jsonl"), "{}").unwrap();

        let first = load(&roots);
        assert_eq!(first.sessions.len(), 2);
        assert_eq!(first.read_now, 2);
        assert_eq!(first.sessions[0].summary.id, cc, "newest first");
        assert_eq!(first.find(&cx).unwrap().summary.runtime, "Codex");
        assert!(roots.cache_file().is_file());

        let second = load(&roots);
        assert_eq!(second.read_now, 0, "nothing changed, nothing is read again");
        assert_eq!(load_saved(&roots).sessions.len(), 2);
        assert_eq!(second.sessions.len(), 2);

        // A changed transcript is read again; a deleted one leaves the index.
        let file = first.find(&cc).unwrap().file.clone();
        let mut text = std::fs::read_to_string(&file).unwrap();
        text.push_str("{\"type\":\"custom-title\",\"customTitle\":\"Renamed\",\"sessionId\":\"s1\"}\n");
        std::fs::write(&file, text).unwrap();
        std::fs::remove_file(&first.find(&cx).unwrap().file).unwrap();
        let third = load(&roots);
        assert_eq!(third.read_now, 1);
        assert_eq!(third.sessions.len(), 1);
        assert_eq!(third.sessions[0].summary.title, "Renamed");
    }

    #[test]
    fn missing_folders_give_an_empty_index() {
        let dir = tempfile::tempdir().unwrap();
        let index = load(&test_roots(dir.path()));
        assert!(index.sessions.is_empty());
        assert!(!test_roots(dir.path()).cache_file().exists(), "nothing to remember, nothing written");
    }

    #[test]
    fn takes_the_id_from_the_file_name() {
        assert_eq!(id_from_file(Path::new("/x/rollout-2026-12-21T10-50-31-01a299b9-f7e0-7623-87c1-4768f20cb8f0.jsonl")), "01a299b9-f7e0-7623-87c1-4768f20cb8f0");
        assert_eq!(id_from_file(Path::new("/x/11111111-2222-3333-4444-555555555555.jsonl")), "11111111-2222-3333-4444-555555555555");
    }
}
