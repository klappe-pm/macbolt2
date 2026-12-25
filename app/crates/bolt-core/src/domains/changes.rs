//! changes: local repositories against their remotes (`repos.*`) and the pull requests that matter (`pulls.*`).
//!
//! Reads come from `git` and `gh` as they are on this Mac. Every change is built as a list of exact
//! steps, shown through `util::guard` first, and only then run.

use crate::util::{self, Output, Preview};
use anyhow::{anyhow, Result};
use serde_json::Value;
use std::path::Path;

#[path = "changes/git.rs"]
mod git;
#[path = "changes/pulls.rs"]
mod pulls;

pub fn dispatch(cmd: &str, args: &Value) -> Option<Result<Value>> {
    let answer = run(cmd, args);
    if makes_lists_old(cmd) && matches!(&answer, Some(Ok(v)) if v["done"] == true) {
        pulls::forget_lists();
    }
    answer
}

/// A change that ran on GitHub makes the kept lists of pull requests old. So does one that moves which
/// branch is checked out where: the kept rows carry `checkedOut`, `project` and `headFile`.
fn makes_lists_old(cmd: &str) -> bool {
    matches!(
        cmd,
        "pulls.merge" | "pulls.ready" | "repos.openPr" | "repos.push" | "pulls.checkout" | "repos.checkout" | "repos.commit" | "repos.worktreeRemove" | "repos.branchDelete"
    )
}

fn run(cmd: &str, args: &Value) -> Option<Result<Value>> {
    match cmd {
        "repos.list" => Some(git::list(args)),
        "repos.get" => Some(git::get(args)),
        "repos.pulls" => Some(pulls::for_repo(args)),
        "repos.visibility" => Some(pulls::visibility(args)),
        "repos.diff" => Some(git::diff(args)),
        "repos.fetch" => Some(git::fetch(args)),
        "repos.pull" => Some(git::pull(args)),
        "repos.push" => Some(git::push(args)),
        "repos.commit" => Some(git::commit(args)),
        "repos.openPr" => Some(git::open_pr(args)),
        "repos.syncMain" => Some(git::sync_main(args)),
        "repos.stash" => Some(git::stash(args)),
        "repos.stashPop" => Some(git::stash_pop(args)),
        "repos.stashDrop" => Some(git::stash_drop(args)),
        "repos.branchDelete" => Some(git::branch_delete(args)),
        "repos.worktreeRemove" => Some(git::worktree_remove(args)),
        "repos.discard" => Some(git::discard(args)),
        "repos.openRemote" => Some(git::open_remote(args)),
        "pulls.list" => Some(pulls::list(args)),
        "pulls.refresh" => Some(pulls::refresh(args)),
        "pulls.get" => Some(pulls::get(args)),
        "pulls.merge" => Some(pulls::merge(args)),
        "pulls.ready" => Some(pulls::ready(args)),
        "pulls.checkout" => Some(pulls::checkout(args)),
        "pulls.open" => Some(pulls::open(args)),
        "pulls.openCheck" => Some(pulls::open_check(args)),
        "pulls.setup" => Some(pulls::setup(args)),
        "pulls.diff" => Some(pulls::diff(args)),
        "pulls.openSearch" => Some(pulls::open_search(args)),
        "repos.commits" => Some(git::commits(args)),
        "repos.show" => Some(git::show(args)),
        "repos.checkout" => Some(git::checkout(args)),
        _ => None,
    }
}

/// One program and its arguments. A change is a list of these: the preview is rendered from the
/// same list that runs, so what the person reads is what happens.
#[derive(Debug, Clone)]
pub(crate) struct Step {
    pub program: &'static str,
    pub args: Vec<String>,
}

impl Step {
    pub fn new(program: &'static str, args: &[&str]) -> Self {
        Step { program, args: args.iter().map(|a| a.to_string()).collect() }
    }
    pub fn line(&self) -> String {
        let refs: Vec<&str> = self.args.iter().map(String::as_str).collect();
        util::shell_line(self.program, &refs)
    }
}

pub(crate) fn preview_of(effect: &str, steps: &[Step], cwd: Option<&Path>, destructive: bool) -> Preview {
    Preview {
        effect: effect.to_string(),
        command: steps.iter().map(Step::line).collect::<Vec<_>>().join(" && "),
        cwd: cwd.map(util::tilde),
        destructive,
    }
}

/// Runs the steps in order and stops at the first one that fails. Returns everything they printed.
pub(crate) fn run_steps(steps: &[Step], cwd: Option<&Path>, timeout_secs: u64) -> Result<Output> {
    let mut all = Output { ok: true, code: 0, stdout: String::new(), stderr: String::new() };
    for step in steps {
        let refs: Vec<&str> = step.args.iter().map(String::as_str).collect();
        let out = util::run(step.program, &refs, cwd, timeout_secs)?;
        all.stdout.push_str(&out.stdout);
        all.stderr.push_str(&out.stderr);
        all.ok = out.ok;
        all.code = out.code;
        if !out.ok {
            break;
        }
    }
    Ok(all)
}

/// Guard, then run. `done_message` is used when every step worked; `failed_message` when one did not.
pub(crate) fn change(
    args: &Value,
    effect: &str,
    steps: &[Step],
    cwd: Option<&Path>,
    destructive: bool,
    timeout_secs: u64,
    done_message: &str,
    failed_message: &str,
) -> Result<Value> {
    if steps.is_empty() {
        return Err(anyhow!("nothing to run"));
    }
    let preview = preview_of(effect, steps, cwd, destructive);
    if let Some(v) = util::guard(args, &preview) {
        return Ok(v);
    }
    let out = run_steps(steps, cwd, timeout_secs)?;
    Ok(util::done(if out.ok { done_message } else { failed_message }, Some(&out)))
}

/// The operator's repositories. Tests name their own scratch repositories on their own thread
/// instead, so they never read or change the environment other tests share.
pub(crate) fn repos() -> Vec<std::path::PathBuf> {
    #[cfg(test)]
    if let Some(list) = testenv::REPOS.with(|r| r.borrow().clone()) {
        return list;
    }
    util::find_repos()
}

#[cfg(test)]
pub(crate) mod testenv {
    use std::cell::RefCell;
    use std::path::PathBuf;

    thread_local! {
        pub static REPOS: RefCell<Option<Vec<PathBuf>>> = const { RefCell::new(None) };
    }

    /// While this is alive, `repos()` on this thread answers with the given list.
    pub struct Only;
    pub fn only(list: Vec<PathBuf>) -> Only {
        REPOS.with(|r| *r.borrow_mut() = Some(list));
        Only
    }
    impl Drop for Only {
        fn drop(&mut self) {
            REPOS.with(|r| *r.borrow_mut() = None);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn changes_that_move_a_checkout_forget_the_kept_pull_lists() {
        for cmd in ["pulls.merge", "pulls.ready", "repos.openPr", "repos.push", "pulls.checkout", "repos.checkout", "repos.commit", "repos.worktreeRemove", "repos.branchDelete"] {
            assert!(makes_lists_old(cmd), "{cmd} should forget the kept lists");
        }
        for cmd in ["repos.list", "pulls.list", "repos.fetch", "pulls.open"] {
            assert!(!makes_lists_old(cmd), "{cmd} should keep them");
        }
    }

    #[test]
    fn preview_is_rendered_from_the_steps_that_run() {
        let steps = vec![Step::new("git", &["add", "--", "my file.txt"]), Step::new("git", &["commit", "-m", "it's done"])];
        let p = preview_of("Commits one file.", &steps, None, false);
        assert_eq!(p.command, "git add -- 'my file.txt' && git commit -m 'it'\\''s done'");
        assert!(!p.destructive);
    }

    #[test]
    fn run_steps_stops_at_the_first_failure() {
        let steps = vec![Step::new("false", &[]), Step::new("touch", &["/nonexistent-dir/should-not-run"])];
        let out = run_steps(&steps, None, 5).unwrap();
        assert!(!out.ok);
    }

    #[test]
    fn unknown_commands_are_not_mine() {
        assert!(dispatch("running.list", &json!({})).is_none());
        assert!(dispatch("repos.nope", &json!({})).is_none());
    }
}
