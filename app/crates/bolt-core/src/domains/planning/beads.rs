//! Beads: a project's `bd` work queue tied to its roadmap, features, plans and agent files, as one graph.
//!
//! The graph comes from `beads-visualizer/src/cli.mjs` in the shared-components checkout, which runs `bd` with
//! `--readonly` and prints JSON marked `beads-graph/1`. Nothing here changes a bead or a file.

use super::source;
use crate::domains::designsystem::shared_component;
use crate::util;
use anyhow::{anyhow, Result};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};

const SCHEMA: &str = "beads-graph/1";
const SECS: u64 = 30;

fn name_of(project: &Path) -> String {
    source::name_of(project)
}

/// beads.list: the projects with a work queue.
pub fn list(_args: &Value) -> Result<Value> {
    let mut projects: Vec<Value> = source::repos()
        .iter()
        .filter(|p| p.join(".beads").is_dir())
        .map(|p| json!({ "project": p.to_string_lossy(), "projectName": name_of(p) }))
        .collect();
    projects.sort_by_key(|p| p["projectName"].as_str().unwrap_or("").to_lowercase());
    Ok(json!({ "projects": projects }))
}

/// Why the graph cannot be read here, and what to do about it. `None` when everything is in place.
fn missing(repo: Option<&Path>, cli: Option<&Path>, has: &dyn Fn(&str) -> bool) -> Option<(&'static str, &'static str)> {
    if repo.is_none() {
        return Some(("The Beads Visualizer is not on this Mac", "Clone klappe-pm/shared-components into a projects folder. MacBolt looks for its beads-visualizer folder."));
    }
    if cli.is_none() {
        return Some(("This shared-components checkout has no Beads Visualizer yet", "Pull shared-components to get the latest."));
    }
    if !has("node") {
        return Some(("Node is not installed", "brew install node"));
    }
    if !has("bd") {
        return Some(("Beads is not installed", "brew install beads"));
    }
    None
}

/// The project a call names, as `(listed, canonical)`, when it is one of the operator's.
fn project_arg(args: &Value) -> Result<(PathBuf, PathBuf)> {
    let given: String = util::arg(args, "project")?;
    let given = PathBuf::from(given);
    source::project_of_listed(&given)
        .filter(|(_, real)| given.canonicalize().is_ok_and(|g| g == *real))
        .ok_or_else(|| anyhow!("That folder is not one of your projects"))
}

/// beads.graph { project }: the graph of one project.
pub fn graph(args: &Value) -> Result<Value> {
    let (listed, real) = project_arg(args)?;
    let (repo, cli) = shared_component("beads-visualizer");
    if let Some((reason, fix)) = missing(repo.as_deref(), cli.as_deref(), &util::has_tool) {
        return Ok(json!({ "available": false, "reason": reason, "fix": fix }));
    }
    if !real.join(".beads").is_dir() {
        return Ok(json!({ "available": false, "reason": "This project has no Beads work queue", "fix": "Run bd init in the project to start one." }));
    }
    let cli = cli.ok_or_else(|| anyhow!("the Beads Visualizer is gone"))?;
    let graph = ask("node", &cli, &real, &name_of(&listed))?;
    Ok(json!({ "available": true, "project": listed.to_string_lossy(), "projectName": name_of(&listed), "graph": graph }))
}

/// Runs the command and checks that the answer is the JSON this version of MacBolt knows.
fn ask(node: &str, cli: &Path, project: &Path, name: &str) -> Result<Value> {
    // `--project=` keeps a folder name that starts with a dash from being read as an option.
    let (root, name) = (format!("--root={}", project.display()), format!("--project={name}"));
    let out = util::run(node, &[&cli.to_string_lossy(), "graph", &root, &name], Some(project), SECS)?;
    if !out.ok {
        return Err(anyhow!("beads-visualizer: {}", out.stderr.trim().lines().last().unwrap_or("it gave no message")));
    }
    let graph: Value = serde_json::from_str(out.stdout.trim()).map_err(|_| anyhow!("beads-visualizer did not answer with JSON"))?;
    match graph.get("schema").and_then(|s| s.as_str()) {
        Some(SCHEMA) => Ok(graph),
        other => Err(anyhow!("beads-visualizer answered in the format {}, and this version of MacBolt reads {SCHEMA}", other.unwrap_or("(none)"))),
    }
}

/// A file of the project, named by its path from the project's folder. A path or link that leaves the project is refused.
fn file_in(project: &Path, rel: &str) -> Result<PathBuf> {
    let file = project.join(rel).canonicalize().map_err(|_| anyhow!("{rel} is not in the project"))?;
    if !file.starts_with(project) || !file.is_file() {
        return Err(anyhow!("{rel} is not a file in the project"));
    }
    Ok(file)
}

/// beads.open { project, path }: opens a file a bead names in the editor.
pub fn open(args: &Value) -> Result<Value> {
    let (_, real) = project_arg(args)?;
    let rel: String = util::arg(args, "path")?;
    util::open_in_editor(args, &file_in(&real, &rel)?, None)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    /// A stand-in for node: a script that prints what the test gives it.
    fn script(dir: &Path, body: &str) -> String {
        use std::os::unix::fs::PermissionsExt;
        let path = dir.join("fake-node");
        fs::write(&path, format!("#!/bin/sh\n{body}\n")).unwrap();
        fs::set_permissions(&path, fs::Permissions::from_mode(0o755)).unwrap();
        path.to_string_lossy().to_string()
    }

    #[test]
    fn says_what_is_missing_and_how_to_get_it() {
        let here = Path::new("/x");
        let all = |_: &str| true;
        assert!(missing(None, None, &all).unwrap().1.starts_with("Clone"));
        assert!(missing(Some(here), None, &all).unwrap().1.starts_with("Pull"));
        assert_eq!(missing(Some(here), Some(here), &|t| t != "node").unwrap().1, "brew install node");
        assert_eq!(missing(Some(here), Some(here), &|t| t != "bd").unwrap().1, "brew install beads");
        assert!(missing(Some(here), Some(here), &all).is_none());
    }

    #[test]
    fn asks_for_the_graph_and_takes_only_the_format_it_knows() {
        let dir = tempfile::tempdir().unwrap();
        let cli = dir.path().join("cli.mjs");
        let good = script(dir.path(), r#"printf '{"schema":"beads-graph/1","args":"%s"}' "$2 $4""#);
        let v = ask(&good, &cli, dir.path(), "-demo").unwrap();
        assert_eq!(v["args"], "graph --project=-demo");
        let other = script(dir.path(), r#"echo '{"schema":"beads-graph/9"}'"#);
        assert!(ask(&other, &cli, dir.path(), "x").unwrap_err().to_string().contains("beads-graph/9"));
        let text = script(dir.path(), "echo hello");
        assert!(ask(&text, &cli, dir.path(), "x").unwrap_err().to_string().contains("JSON"));
        let fails = script(dir.path(), "echo BD-FAILED: bd list failed >&2; exit 2");
        assert!(ask(&fails, &cli, dir.path(), "x").unwrap_err().to_string().contains("BD-FAILED"));
    }

    #[test]
    fn opens_only_a_file_inside_the_project() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        let project = root.join("demo");
        fs::create_dir_all(project.join("docs")).unwrap();
        fs::write(project.join("docs/PLAN.md"), "x").unwrap();
        fs::write(root.join("secret.md"), "x").unwrap();
        std::os::unix::fs::symlink(root.join("secret.md"), project.join("link.md")).unwrap();
        assert_eq!(file_in(&project, "docs/PLAN.md").unwrap(), project.join("docs/PLAN.md"));
        for bad in ["../secret.md", "link.md", "docs", "gone.md", &root.join("secret.md").to_string_lossy()] {
            assert!(file_in(&project, bad).is_err(), "{bad}");
        }
    }
}
