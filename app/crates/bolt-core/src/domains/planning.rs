//! planning: the plan, the to-dos and the calendar, read from real files in every project.
//!
//! - `plan.*` reads `PLAN.md`, `ROADMAP.md`, `*-plan.md`, `plans/**/*.md` and `docs/plans/**/*.md`.
//! - `todos.*` reads `TODO.md`, `TASKS.md`, `tasks/*.md`, TODO/FIXME/HACK comments in tracked source,
//!   and open GitHub issues assigned to the operator. `todos.refresh` asks GitHub again.
//!
//! Lists are capped so they answer quickly: 25 files per plans or tasks folder, 40 code comments per project.
//! `plan.list {allFiles: true}` and `todos.list {allCode: true}` lift the caps (still bounded) for the rows a count named.
//! - `beads.*` shows a project's `bd` work queue tied to its plans, through the beads-visualizer component of the
//!   shared-components checkout. It only reads.
//! - `calendar.*` gathers every dated thing: due dates, launchd schedules, milestones, dated releases.
//!
//! Every item carries its file and line. Changes go through `util::guard` and edit one line only.

mod beads;
mod calendar;
mod parse;
mod plan;
mod source;
mod todos;

use serde_json::Value;

pub fn dispatch(cmd: &str, args: &Value) -> Option<anyhow::Result<Value>> {
    match cmd {
        "plan.list" => Some(plan::list(args)),
        "plan.get" => Some(plan::get(args)),
        "plan.setDone" => Some(plan::set_done(args)),
        "plan.open" => Some(plan::open(args)),
        "todos.list" => Some(todos::list(args)),
        "todos.get" => Some(todos::get(args)),
        "todos.add" => Some(todos::add(args)),
        "todos.complete" => Some(todos::complete(args)),
        "todos.refresh" => Some(todos::refresh(args)),
        "todos.open" => Some(todos::open(args)),
        "beads.list" => Some(beads::list(args)),
        "beads.graph" => Some(beads::graph(args)),
        "beads.open" => Some(beads::open(args)),
        "calendar.list" => Some(calendar::list(args)),
        "calendar.milestones" => Some(calendar::milestones_cmd(args)),
        "calendar.open" => Some(calendar::open(args)),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::path::Path;

    
    /// A made-up project in a temporary folder, with MacBolt pointed at it. Nothing real is read or written.
    fn with_project(files: &[(&str, &str)], body: impl FnOnce(&Path)) {
        let _lock = crate::util::test_lock();
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        let project = root.join("roots/demo");
        std::fs::create_dir_all(project.join(".git")).unwrap();
        for (name, text) in files {
            let p = project.join(name);
            std::fs::create_dir_all(p.parent().unwrap()).unwrap();
            std::fs::write(p, text).unwrap();
        }
        let data = root.join("data");
        std::fs::create_dir_all(&data).unwrap();
        std::fs::write(data.join("settings.json"), json!({ "repoRoots": [root.join("roots")] }).to_string()).unwrap();
        let before = std::env::var("BOLT_DATA_DIR").ok();
        std::env::set_var("BOLT_DATA_DIR", &data);
        std::env::set_var("BOLT_DRY_RUN", "1");
        let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| body(&project)));
        match before {
            Some(v) => std::env::set_var("BOLT_DATA_DIR", v),
            None => std::env::remove_var("BOLT_DATA_DIR"),
        }
        if let Err(e) = result {
            std::panic::resume_unwind(e);
        }
    }

    fn run(cmd: &str, args: Value) -> Value {
        dispatch(cmd, &args).expect("a planning command").expect("no error")
    }

    #[test]
    fn beads_lists_projects_with_a_queue_and_refuses_other_folders() {
        with_project(&[(".beads/metadata.json", "{}")], |project| {
            let v = run("beads.list", json!({}));
            assert_eq!(v["projects"][0]["projectName"], "demo");
            assert_eq!(v["projects"].as_array().unwrap().len(), 1);
            // No shared-components checkout among the projects: a state with a way out, not a failure.
            let v = run("beads.graph", json!({ "project": project }));
            assert_eq!(v["available"], false);
            assert!(v["fix"].as_str().unwrap().contains("shared-components"), "{v}");
            for bad in [project.join(".beads"), project.parent().unwrap().to_path_buf(), "/".into()] {
                assert!(dispatch("beads.graph", &json!({ "project": bad })).unwrap().is_err(), "{}", bad.display());
            }
        });
        with_project(&[("PLAN.md", "x")], |_| assert!(run("beads.list", json!({}))["projects"].as_array().unwrap().is_empty()));
    }

    /// Like `with_project`, but MacBolt is pointed at the projects through a link, and the project is a real git repository.
    fn with_linked_git_project(files: &[(&str, &str)], track: &[&str], body: impl FnOnce(&Path)) {
        let _lock = crate::util::test_lock();
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        let project = root.join("roots/demo");
        std::fs::create_dir_all(&project).unwrap();
        for (name, text) in files {
            let p = project.join(name);
            std::fs::create_dir_all(p.parent().unwrap()).unwrap();
            std::fs::write(p, text).unwrap();
        }
        assert!(crate::util::run("git", &["init", "-q"], Some(&project), 10).unwrap().ok);
        let mut add = vec!["add", "--"];
        add.extend(track);
        assert!(crate::util::run("git", &add, Some(&project), 10).unwrap().ok);
        std::os::unix::fs::symlink(root.join("roots"), root.join("linked")).unwrap();
        let data = root.join("data");
        std::fs::create_dir_all(&data).unwrap();
        std::fs::write(data.join("settings.json"), json!({ "repoRoots": [root.join("linked")] }).to_string()).unwrap();
        let before = std::env::var("BOLT_DATA_DIR").ok();
        std::env::set_var("BOLT_DATA_DIR", &data);
        std::env::set_var("BOLT_DRY_RUN", "1");
        let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| body(&root.join("linked/demo"))));
        match before {
            Some(v) => std::env::set_var("BOLT_DATA_DIR", v),
            None => std::env::remove_var("BOLT_DATA_DIR"),
        }
        if let Err(e) = result {
            std::panic::resume_unwind(e);
        }
    }

    #[test]
    fn a_detail_names_the_item_and_project_as_the_list_does_through_a_link() {
        with_linked_git_project(&[("PLAN.md", "- [ ] Draw the table\n"), ("TODO.md", "- [ ] Call the bank\n"), ("src/a.rs", "// TODO tidy this\n")], &["PLAN.md", "TODO.md", "src/a.rs"], |linked| {
            let plan = run("plan.list", json!({}));
            let row = &plan["items"][0];
            assert!(row["id"].as_str().unwrap().starts_with(&linked.to_string_lossy().to_string()));
            let got = run("plan.get", json!({ "id": row["id"] }));
            assert_eq!(got["item"]["id"], row["id"]);
            assert_eq!(got["item"]["project"], row["project"]);
            let todos = run("todos.list", json!({ "github": false }));
            for kind in ["task", "code"] {
                let row = todos["items"].as_array().unwrap().iter().find(|i| i["kind"] == kind).expect(kind);
                let got = run("todos.get", json!({ "id": row["id"] }));
                assert_eq!(got["item"]["id"], row["id"], "{kind}");
                assert_eq!(got["item"]["project"], row["project"], "{kind}");
            }
        });
    }

    #[test]
    fn a_code_id_reads_only_files_the_list_searches() {
        let secret = "# TODO rotate this key\nAPI_KEY=not-a-real-secret-123\n";
        with_linked_git_project(&[("src/a.rs", "// TODO tidy this\n"), (".env", secret), ("src/b.rs", "// TODO untracked\n")], &["src/a.rs"], |linked| {
            let listed = run("todos.list", json!({ "github": false }));
            let codes: Vec<&Value> = listed["items"].as_array().unwrap().iter().filter(|i| i["kind"] == "code").collect();
            assert_eq!(codes.len(), 1);
            for (name, text) in [(".env", "rotate this key"), ("src/b.rs", "untracked")] {
                let id = format!("code:{}:1:{}", linked.join(name).display(), parse::fingerprint(text));
                let err = dispatch("todos.get", &json!({ "id": id })).unwrap().unwrap_err();
                assert!(err.to_string().contains("not a source file MacBolt reads"), "{name}: {err}");
                assert!(!err.to_string().contains("API_KEY"));
                assert!(dispatch("todos.open", &json!({ "id": id })).unwrap().is_err());
            }
        });
    }

    #[test]
    fn plan_list_reads_items_with_their_file_and_line() {
        with_project(&[("PLAN.md", "# Plan\n\n## Build\n\n- [x] Parse\n- [ ] Draw the table\n"), ("docs/plans/next.md", "| item | status |\n|---|---|\n| Ship | BLOCKED |\n")], |project| {
            let v = run("plan.list", json!({}));
            let items = v["items"].as_array().unwrap();
            assert_eq!(items.len(), 3);
            assert_eq!(v["counts"]["open"], 2);
            assert_eq!(v["counts"]["done"], 1);
            assert_eq!(v["counts"]["blocked"], 1);
            // Blocked and open items come before done ones.
            assert_eq!(items[0]["text"], "Ship");
            assert_eq!(items[2]["text"], "Parse");
            let draw = items.iter().find(|i| i["text"] == "Draw the table").unwrap();
            assert_eq!(draw["project"].as_str().unwrap(), project.to_string_lossy());
            assert_eq!(draw["projectName"], "demo");
            assert_eq!(draw["source"], "PLAN.md:6");
            assert_eq!(draw["section"], "Build");
            assert_eq!(draw["suggested"], "markDone");
            assert_eq!(v["projects"][0]["files"], 2);
        });
    }

    #[test]
    fn plan_list_reads_every_folder_file_only_when_asked() {
        let files: Vec<(String, &str)> = (0..source::FOLDER_CAP + 3).map(|n| (format!("docs/plans/p{n}.md"), "- [ ] step\n")).collect();
        let refs: Vec<(&str, &str)> = files.iter().map(|(n, t)| (n.as_str(), *t)).collect();
        with_project(&refs, |_| {
            let capped = run("plan.list", json!({}));
            assert_eq!(capped["projects"][0]["skippedFiles"], 3);
            assert_eq!(capped["folderCap"], source::FOLDER_CAP);
            assert_eq!(capped["allFiles"], false);
            let every = run("plan.list", json!({ "allFiles": true }));
            assert_eq!(every["projects"][0]["skippedFiles"], 0);
            assert_eq!(every["projects"][0]["files"], source::FOLDER_CAP + 3);
            assert_eq!(every["allFiles"], true);
            // A row only the wider read lists still leads somewhere: its record, its file and its box all answer.
            let capped_paths: Vec<&str> = capped["files"].as_array().unwrap().iter().map(|f| f["path"].as_str().unwrap()).collect();
            let hidden = every["items"].as_array().unwrap().iter().find(|i| !capped_paths.contains(&i["path"].as_str().unwrap())).expect("an item from a file the capped read skipped");
            let id = hidden["id"].as_str().unwrap();
            let got = run("plan.get", json!({ "id": id }));
            assert_eq!(got["item"]["id"], id);
            let opened = run("plan.open", json!({ "id": id }));
            assert!(opened["preview"]["command"].as_str().unwrap().contains(hidden["rel"].as_str().unwrap()));
            let ticked = run("plan.setDone", json!({ "id": id, "done": true }));
            assert_eq!(ticked["preview"]["destructive"], false);
            assert!(ticked["preview"]["command"].as_str().unwrap().contains("+ - [x] step"));
        });
    }

    #[test]
    fn task_ids_reach_no_further_than_the_task_list_does() {
        // Task lists never lift their folder cap, so a task file past it is not one a row can name.
        let files: Vec<(String, &str)> = (0..source::FOLDER_CAP + 2).map(|n| (format!("tasks/t{n}.md"), "- [ ] chore\n")).collect();
        let refs: Vec<(&str, &str)> = files.iter().map(|(n, t)| (n.as_str(), *t)).collect();
        with_project(&refs, |project| {
            let listed = run("todos.list", json!({ "github": false }));
            let paths: Vec<String> = listed["items"].as_array().unwrap().iter().map(|i| i["path"].as_str().unwrap().to_string()).collect();
            assert_eq!(paths.len(), source::FOLDER_CAP);
            let beyond = (0..source::FOLDER_CAP + 2).map(|n| project.join(format!("tasks/t{n}.md"))).find(|p| !paths.contains(&p.to_string_lossy().to_string())).unwrap();
            let id = format!("task:{}:1:{}", beyond.display(), parse::fingerprint("chore"));
            let err = dispatch("todos.complete", &json!({ "id": id })).unwrap().unwrap_err();
            assert!(err.to_string().contains("not a task file MacBolt reads"));
        });
    }

    #[test]
    fn set_done_previews_then_stays_a_preview_in_a_dry_run() {
        let text = "# Plan\n\n- [ ] Draw the table\n";
        with_project(&[("PLAN.md", text)], |project| {
            let id = run("plan.list", json!({}))["items"][0]["id"].as_str().unwrap().to_string();
            let preview = run("plan.setDone", json!({ "id": id, "done": true }));
            assert_eq!(preview["preview"]["destructive"], false);
            let command = preview["preview"]["command"].as_str().unwrap();
            assert!(command.contains("PLAN.md:3"));
            assert!(command.contains("- - [ ] Draw the table"));
            assert!(command.contains("+ - [x] Draw the table"));
            assert!(preview.get("done").is_none());
            assert_eq!(std::fs::read_to_string(project.join("PLAN.md")).unwrap(), text);
            let dry = run("plan.setDone", json!({ "id": id, "done": true, "confirm": true }));
            assert_eq!(dry["dryRun"], true);
            assert_eq!(std::fs::read_to_string(project.join("PLAN.md")).unwrap(), text);
        });
    }

    #[test]
    fn set_done_refuses_a_line_that_changed_and_files_it_does_not_read() {
        with_project(&[("PLAN.md", "- [ ] Draw the table\n"), ("README.md", "- [ ] Not a plan\n")], |project| {
            let id = run("plan.list", json!({}))["items"][0]["id"].as_str().unwrap().to_string();
            std::fs::write(project.join("PLAN.md"), "- [ ] Draw a chart instead\n").unwrap();
            let changed = dispatch("plan.setDone", &json!({ "id": id, "done": true })).unwrap().unwrap_err();
            assert!(changed.to_string().contains("changed since it was read"));
            let readme = format!("{}:1:{}", project.join("README.md").display(), parse::fingerprint("Not a plan"));
            assert!(dispatch("plan.setDone", &json!({ "id": readme, "done": true })).unwrap().is_err());
            assert!(dispatch("plan.setDone", &json!({ "id": "/etc/hosts:1:00000000", "done": true })).unwrap().is_err());
        });
    }

    #[test]
    fn an_item_that_moved_down_is_still_found() {
        with_project(&[("PLAN.md", "- [ ] Draw the table\n")], |project| {
            let id = run("plan.list", json!({}))["items"][0]["id"].as_str().unwrap().to_string();
            std::fs::write(project.join("PLAN.md"), "# Plan\n\nNew words.\n\n- [ ] Draw the table\n").unwrap();
            let v = run("plan.get", json!({ "id": id }));
            assert_eq!(v["item"]["line"], 5);
            assert_eq!(v["context"]["text"], "# Plan\n\nNew words.\n\n- [ ] Draw the table");
            assert_eq!(v["siblings"].as_array().unwrap().len(), 1);
        });
    }

    #[test]
    fn todos_list_reads_task_files_and_add_previews_the_new_line() {
        with_project(&[("TODO.md", "# To-do\n\n- [ ] P1 Renew the domain by 2027-01-14 @robin\n- [x] Old\n"), ("PLAN.md", "- [ ] A plan item\n")], |project| {
            let v = run("todos.list", json!({ "github": false }));
            let tasks: Vec<&Value> = v["items"].as_array().unwrap().iter().filter(|i| i["kind"] == "task").collect();
            assert_eq!(tasks.len(), 1);
            assert_eq!(tasks[0]["priority"], "P1");
            assert_eq!(tasks[0]["due"], "2027-01-14");
            assert_eq!(tasks[0]["owner"], "robin");
            assert_eq!(tasks[0]["source"], "TODO.md:3");
            assert!(tasks[0]["id"].as_str().unwrap().starts_with("task:/"));
            let project_text = project.to_string_lossy().to_string();
            let add = run("todos.add", json!({ "project": project_text, "text": "Call the bank" }));
            assert_eq!(add["preview"]["destructive"], false);
            assert!(add["preview"]["effect"].as_str().unwrap().starts_with("Adds one line"));
            assert!(add["preview"]["command"].as_str().unwrap().contains("'- [ ] Call the bank'"));
            let dry = run("todos.add", json!({ "project": project_text, "text": "Call the bank", "confirm": true }));
            assert_eq!(dry["dryRun"], true);
            assert!(!std::fs::read_to_string(project.join("TODO.md")).unwrap().contains("Call the bank"));
            assert!(dispatch("todos.add", &json!({ "project": "/tmp", "text": "x" })).unwrap().is_err());
            assert!(dispatch("todos.add", &json!({ "project": project_text, "text": "two\nlines" })).unwrap().is_err());
            let complete = run("todos.complete", json!({ "id": tasks[0]["id"] }));
            assert!(complete["preview"]["command"].as_str().unwrap().contains("+ - [x] P1 Renew"));
        });
    }

    #[test]
    fn calendar_lists_due_dates_inside_the_window() {
        let soon = (source::today() + chrono::Duration::days(3)).to_string();
        let far = (source::today() + chrono::Duration::days(200)).to_string();
        let plan = format!("- [ ] Ship the table, due {soon}\n- [ ] Much later, due {far}\n");
        let changelog = format!("# Changelog\n\n## [2.0.0] - {soon}\n\n## 1.0.0 - 2020-01-01\n");
        let tasks = format!("- [ ] Pay the invoice by {soon}\n");
        with_project(&[("PLAN.md", plan.as_str()), ("TASKS.md", tasks.as_str()), ("CHANGELOG.md", changelog.as_str())], |_| {
            let v = run("calendar.list", json!({ "days": 30 }));
            let items = v["items"].as_array().unwrap();
            let kinds: Vec<&str> = items.iter().filter(|i| i["kind"] != "job" && i["kind"] != "milestone").map(|i| i["kind"].as_str().unwrap()).collect();
            assert_eq!(kinds.len(), 3);
            assert!(kinds.contains(&"plan") && kinds.contains(&"todo") && kinds.contains(&"release"));
            let plan_row = items.iter().find(|i| i["kind"] == "plan").unwrap();
            assert_eq!(plan_row["date"], soon);
            assert!(plan_row["to"].as_str().unwrap().starts_with("/plan/%2F"));
            assert_eq!(plan_row["state"], "due");
            assert_eq!(v["today"], source::today().to_string());
            assert_eq!(v["sources"].as_array().unwrap().len(), 5);
        });
    }
}
