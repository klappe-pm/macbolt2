//! planning: the plan, the to-dos and the calendar, read from real files in every project.
//!
//! - `plan.*` reads `PLAN.md`, `ROADMAP.md`, `*-plan.md`, `plans/**/*.md` and `docs/plans/**/*.md`.
//! - `todos.*` reads `TODO.md`, `TASKS.md`, `tasks/*.md`, TODO/FIXME/HACK comments in tracked source,
//!   and open GitHub issues assigned to the operator.
//! - `calendar.*` gathers every dated thing: due dates, launchd schedules, milestones, dated releases.
//!
//! Every item carries its file and line. Changes go through `util::guard` and edit one line only.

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
        "todos.open" => Some(todos::open(args)),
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
        with_project(&[("TODO.md", "# To-do\n\n- [ ] P1 Renew the domain by 2027-01-14 @kevin\n- [x] Old\n"), ("PLAN.md", "- [ ] A plan item\n")], |project| {
            let v = run("todos.list", json!({ "github": false }));
            let tasks: Vec<&Value> = v["items"].as_array().unwrap().iter().filter(|i| i["kind"] == "task").collect();
            assert_eq!(tasks.len(), 1);
            assert_eq!(tasks[0]["priority"], "P1");
            assert_eq!(tasks[0]["due"], "2027-01-14");
            assert_eq!(tasks[0]["owner"], "kevin");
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
