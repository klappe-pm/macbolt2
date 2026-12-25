//! Tests on an invented tree in a temp folder. Nothing here is taken from a real configuration.

use super::*;
use std::os::unix::fs::PermissionsExt;
use std::path::Path;

const LITERAL: &str = "abcdefghijklmnop1234";
const RULE_MARK: &str = "INVENTED-RULE-BODY-7f3a";

fn pretty(v: &Value) -> String {
    format!("{}\n", serde_json::to_string_pretty(v).unwrap())
}

fn put(root: &Path, rel: &str, text: &str) {
    let p = root.join(rel);
    std::fs::create_dir_all(p.parent().unwrap()).unwrap();
    std::fs::write(p, text).unwrap();
}

const MATRIX: &str = "# delivery\n\n## projects\n\n| project | status | origin |\n|---|---|---|\n| demo-project | active | me/demo-project |\n\n## rules\n\n| option | tier | global | demo-project |\n|---|---|---|---|\n| [rule:example-rule](../../rules/example-rule.md) | global | x | x |\n\n## skills\n\n| option | global | demo-project |\n|---|---|---|\n| [skill:example-skill](../../skills/example-skill/SKILL.md) | x |  |\n";

/// An invented tree: two runtimes, one rule, one hook and its registration, made-up permissions, one MCP
/// server whose env holds a token-shaped literal, a two-row matrix and one project.
fn fixture(root: &Path) {
    put(root, "stratarc.toml", "# engine\n[runtimes.alpha]\nenabled = true\ntarget = \"~/.alpha\"\n\n[runtimes.beta]\nenabled = false\ntarget = \"~/.beta\"\n\n[validate]\nstrict = true\n");
    put(root, "project.json", &pretty(&json!({ "name": "example", "layout": "flat" })));
    put(root, "AGENTS.md", "# Derived\n");
    put(root, "rules/example-rule.md", &format!("# Example rule\n\n{RULE_MARK}\n"));
    put(root, "rules/tiers.json", &pretty(&json!({ "global": ["example-rule"] })));
    put(root, "hooks/example-hook.sh", "#!/bin/sh\necho example\n");
    put(root, "hooks/example-hook.test.sh", "#!/bin/sh\necho test\n");
    for f in ["hooks/example-hook.sh", "hooks/example-hook.test.sh"] {
        std::fs::set_permissions(root.join(f), std::fs::Permissions::from_mode(0o755)).unwrap();
    }
    put(root, "hooks/hooks.json", &pretty(&json!({ "SessionStart": [{ "matcher": "", "hooks": [{ "type": "command", "command": "~/.alpha/hooks/example-hook.sh" }] }] })));
    put(root, "permissions.json", &pretty(&json!({ "schemaVersion": 1, "defaultMode": "ask", "allow": ["Read(./example/**)", "Bash(echo example)"], "deny": ["Read(./invented/**)"], "ask": [] })));
    put(
        root,
        "components.json",
        &pretty(&json!({
            "version": 1,
            "runtime_settings": { "alpha": { "theme": "plain" } },
            "mcp_servers": [{ "name": "example-server", "owner": "me", "wanted": true, "runtimes": ["alpha"], "command": "example-mcp",
                "env": { "EXAMPLE_API_KEY": LITERAL, "OTHER": "${OTHER_NAME}" } }],
        })),
    );
    put(root, "models/example.json", &pretty(&json!({ "provider": "example", "models": [{ "model_id": "m-1" }] })));
    put(root, "models/index.json", &pretty(&json!({ "models": { "example/m-1": { "model_id": "m-1", "provider": "example" } }, "aliases": { "m1": ["example/m-1"] } })));
    put(root, "skills/example-skill/SKILL.md", "---\nname: example-skill\n---\nAn invented skill.\n");
    put(root, "projects/registry.json", &pretty(&json!({ "projects": [{ "id": "demo-project", "name": "Demo", "state": "active" }] })));
    put(root, "projects/roots/remotes.json", &pretty(&json!({ "demo-project": "me/demo-project" })));
    put(root, "projects/roots/control-plane.md", MATRIX);
    put(root, "projects/roots/demo-project/project.md", "# Demo brief\n");
    put(root, "projects/roots/demo-project/AGENTS.md", "# Demo instructions\n");
    put(root, "docs/notes.md", "Not configuration.\n");
}

fn git(root: &Path, args: &[&str]) {
    let mut all = vec!["-c", "user.name=test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false"];
    all.extend_from_slice(args);
    let out = util::run("git", &all, Some(root), 30).unwrap();
    assert!(out.ok, "git {args:?}: {}", out.stderr);
}

fn mode(p: &Path) -> u32 {
    std::fs::metadata(p).unwrap().permissions().mode() & 0o777
}

fn revisions_count() -> i64 {
    let conn = store::open(false).unwrap();
    conn.query_row("SELECT count(*) FROM revisions", [], |r| r.get(0)).unwrap()
}

fn class_count(v: &Value, mode: &str, class: &str) -> u64 {
    v["totals"][mode][class].as_u64().unwrap()
}

#[test]
fn import_render_and_parity_on_an_invented_tree() {
    if !util::has_tool("git") {
        return;
    }
    let _lock = util::test_lock();
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("tree");
    let data = tmp.path().join("data");
    let instructions = tmp.path().join("instructions");
    fixture(&root);
    put(&instructions, "example.md", "Invented shared instructions.\n");
    git(&root, &["init", "-q"]);
    git(&root, &["add", "-A"]);
    git(&root, &["commit", "-q", "-m", "fixture"]);
    std::env::set_var("BOLT_DATA_DIR", &data);
    std::env::set_var("BOLT_CONFIG_SOURCE", &root);
    std::env::set_var("BOLT_INSTRUCTIONS_SOURCE", &instructions);
    std::env::set_var("BOLT_RULES_SOURCE", "");
    std::env::remove_var("BOLT_DRY_RUN");

    // Reading makes nothing.
    let s = crate::dispatch("configstore.status", json!({})).unwrap();
    assert_eq!(s["exists"], false);
    assert!(!store::dir().exists());

    // The preview counts and writes nothing.
    let p = crate::dispatch("configstore.import", json!({})).unwrap();
    assert!(p["preview"].is_object());
    assert!(p["plan"]["byKind"]["permission_entries"].as_u64().unwrap() == 3);
    assert_eq!(p["plan"]["credentials"]["flagged"], 1);
    assert_eq!(p["plan"]["unmapped"][0]["location"], "docs/");
    assert!(!store::dir().exists());

    let first = crate::dispatch("configstore.import", json!({ "confirm": true })).unwrap();
    assert_eq!(first["done"], true, "{first}");
    assert!(first["added"].as_u64().unwrap() > 10);
    assert_eq!(first["credentials"]["references"], 1);
    assert_eq!(first["credentials"]["flagged"], 1);
    assert_eq!(first["scopes"]["inAllFour"], 1);

    // Private: the folder 0700, the database and its sidecars 0600 (checked while a connection is open).
    {
        let conn = store::open(false).unwrap();
        let _: i64 = conn.query_row("SELECT count(*) FROM sources", [], |r| r.get(0)).unwrap();
        assert_eq!(mode(&store::dir()), 0o700);
        for f in store::db_files() {
            assert!(f.exists(), "{} missing", f.display());
            assert_eq!(mode(&f), 0o600, "{}", f.display());
        }
        // The tree's rule files are kept as a hash and no blob, whichever way the switch is set; `rules` is
        // the default.
        assert_eq!(store::rule_text_owner(&conn), "rules");
        let body: Option<String> = conn.query_row("SELECT body_sha FROM texts WHERE path = 'rules/example-rule.md'", [], |r| r.get(0)).unwrap();
        assert!(body.is_none());
        // Neither the literal nor the rule body is anywhere in the database files.
        for f in store::db_files() {
            let bytes = std::fs::read(&f).unwrap();
            let text = String::from_utf8_lossy(&bytes);
            assert!(!text.contains(LITERAL), "literal found in {}", f.display());
            assert!(!text.contains(RULE_MARK), "rule body found in {}", f.display());
        }
    }

    // A second import of the same tree writes no revision.
    let before = revisions_count();
    let second = crate::dispatch("configstore.import", json!({ "confirm": true })).unwrap();
    assert_eq!((second["added"].as_u64(), second["changed"].as_u64(), second["removed"].as_u64()), (Some(0), Some(0), Some(0)), "{second}");
    assert_eq!(revisions_count(), before);

    // Items, one item with its revision, revisions.
    let items = crate::dispatch("configstore.items", json!({ "kind": "permission_entries" })).unwrap();
    assert_eq!(items["total"], 3);
    let id = items["items"][0]["id"].as_i64().unwrap();
    let one = crate::dispatch("configstore.item", json!({ "kind": "permission_entries", "id": id })).unwrap();
    assert_eq!(one["source"]["path"], "permissions.json");
    assert_eq!(one["revisions"].as_array().unwrap().len(), 1);
    let revs = crate::dispatch("configstore.revisions", json!({ "kind": "permission_entries", "id": id })).unwrap();
    assert_eq!(revs["items"][0]["op"], "insert");
    let creds = crate::dispatch("configstore.items", json!({ "kind": "credentials" })).unwrap();
    assert_eq!(creds["total"], 2);

    // Parity: the frame is the tree byte for byte, apart from the withheld credential.
    let parity = crate::dispatch("configstore.parity", json!({ "confirm": true })).unwrap();
    for m in ["frame", "rows"] {
        for c in ["changed", "missing", "extra", "text-moved"] {
            assert_eq!(class_count(&parity, m, c), 0, "{m} {c}: {}", parity["differences"]);
        }
    }
    assert_eq!(class_count(&parity, "frame", "withheld"), 1);
    assert_eq!(parity["clean"], true);
    let out = Path::new(parity["out"].as_str().unwrap()).join("frame");
    let mut compared = 0;
    for e in walkdir::WalkDir::new(&out).into_iter().filter_map(|e| e.ok()).filter(|e| e.file_type().is_file()) {
        let rel = e.path().strip_prefix(&out).unwrap();
        let rendered = std::fs::read(e.path()).unwrap();
        let original = std::fs::read(root.join(rel)).unwrap();
        if rel == Path::new("components.json") {
            assert_ne!(rendered, original);
            assert!(!String::from_utf8_lossy(&rendered).contains(LITERAL));
        } else {
            assert_eq!(rendered, original, "{}", rel.display());
        }
        compared += 1;
    }
    assert!(compared >= 15, "{compared}");
    let status = crate::dispatch("configstore.status", json!({})).unwrap();
    assert_eq!(status["parity"]["clean"], true);
    assert_eq!(status["treeMoved"], false);

    // One edit to a store-owned file gives exactly one `changed`, at that file.
    put(&root, "permissions.json", &pretty(&json!({ "schemaVersion": 1, "defaultMode": "ask", "allow": ["Read(./example/**)", "Bash(echo example)", "Bash(echo added)"], "deny": ["Read(./invented/**)"], "ask": [] })));
    let parity = crate::dispatch("configstore.parity", json!({ "confirm": true })).unwrap();
    let changed: Vec<&Value> = parity["differences"].as_array().unwrap().iter().filter(|d| d["class"] == "changed").collect();
    assert_eq!(class_count(&parity, "frame", "changed"), 1, "{}", parity["differences"]);
    assert_eq!(class_count(&parity, "rows", "changed"), 1);
    assert!(changed.iter().all(|d| d["path"] == "permissions.json"));
    assert_eq!(changed.iter().find(|d| d["mode"] == "rows").unwrap()["pointer"], "/allow/2");
    assert_eq!(parity["treeMoved"]["moved"], true);

    // The newest check can be read again, and one difference opens as two texts; credentials stay references.
    let last = crate::dispatch("configstore.parityLast", json!({})).unwrap();
    assert_eq!(last["run"], parity["id"]);
    assert_eq!(last["differences"], parity["differences"]);
    let run = parity["id"].as_str().unwrap();
    let d = crate::dispatch("configstore.diff", json!({ "run": run, "mode": "rows", "path": "permissions.json" })).unwrap();
    assert!(d["tree"].as_str().unwrap().contains("Bash(echo added)"), "{d}");
    assert!(!d["store"].as_str().unwrap().contains("Bash(echo added)"));
    assert_eq!(d["language"], "json");
    let c = crate::dispatch("configstore.diff", json!({ "run": run, "mode": "frame", "path": "components.json" })).unwrap();
    assert!(!c.to_string().contains(LITERAL), "{c}");
    assert!(c["tree"].is_null() && c["note"].is_string(), "{c}");
    assert!(c["store"].as_str().unwrap().contains("secret://macbolt/"), "{c}");
    for bad in [json!({ "run": run, "mode": "frame", "path": "../x" }), json!({ "run": "../x", "mode": "frame", "path": "permissions.json" }), json!({ "run": run, "mode": "other", "path": "permissions.json" })] {
        assert!(crate::dispatch("configstore.diff", bad).is_err());
    }

    // A rule edited where it lives is `text-moved`, never copied.
    put(&root, "rules/example-rule.md", "# Example rule\n\nEdited.\n");
    let parity = crate::dispatch("configstore.parity", json!({ "confirm": true })).unwrap();
    assert_eq!(class_count(&parity, "frame", "text-moved"), 1);

    // Importing the edits: one entry added, the rule's hash updated, and nothing else.
    let third = crate::dispatch("configstore.import", json!({ "confirm": true })).unwrap();
    assert_eq!(third["byKind"]["permission_entries"]["added"], 1, "{third}");
    assert_eq!(third["byKind"]["texts"]["changed"], 1);

    std::env::remove_var("BOLT_DATA_DIR");
    std::env::remove_var("BOLT_CONFIG_SOURCE");
    std::env::remove_var("BOLT_INSTRUCTIONS_SOURCE");
    std::env::remove_var("BOLT_RULES_SOURCE");
}

#[test]
fn classify_keeps_to_the_allowlist() {
    use import::{classify, Class};
    let mapped = |p: &str| matches!(classify(p), Class::Map { .. });
    for p in ["stratarc.toml", "permissions.json", "hooks/hooks.json", "hooks/x.sh", "hooks/sub/rules.toml", "rules/x.md", "skills/s/SKILL.md", "projects/roots/p/project.md", "projects/roots/p/skills/s/a.md", "ci/list.txt"] {
        assert!(mapped(p), "{p}");
    }
    for p in ["docs/a.md", "scripts/run.sh", "README.md", "ci/check.py", "workbench/app/x.ts", "scaffolding/a"] {
        assert!(!mapped(p), "{p}");
    }
}

#[test]
fn skeleton_and_assemble_round_trip() {
    let doc = json!({ "a": 1, "list": ["x", "y"], "obj": { "k": { "deep": true } }, "z": [] });
    let mapped = vec!["/list/0".to_string(), "/list/1".to_string(), "/obj/k".to_string()];
    let skel = import::skeleton(&doc, &mapped);
    assert_eq!(skel, json!({ "a": 1, "list": [], "obj": { "k": null }, "z": [] }));
    let rows = vec![(0, "/list/0".to_string(), Some(json!("x"))), (1, "/list/1".to_string(), Some(json!("y"))), (2, "/obj/k".to_string(), Some(json!({ "deep": true })))];
    let back = render::assemble(Some(skel), &rows);
    assert_eq!(serde_json::to_string(&back).unwrap(), serde_json::to_string(&doc).unwrap());
}

/// The guards, the tree-moved flags, withholding and the rule-text switch, on the same invented tree.
#[test]
fn guards_moves_withholding_and_the_store_switch() {
    if !util::has_tool("git") {
        return;
    }
    let _lock = util::test_lock();
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("tree");
    let data = tmp.path().join("data");
    let outside = tmp.path().join("outside");
    fixture(&root);
    // A settings file whose credential is a number: no string literal to replace, so the whole file is withheld.
    const NUMBER: &str = "8765432109876543";
    put(&root, "ci/settings.json", &format!("{{\n  \"api_key\": {NUMBER}\n}}\n"));
    put(&outside, "SKILL.md", "Outside the tree.\n");
    git(&root, &["init", "-q"]);
    git(&root, &["add", "-A"]);
    git(&root, &["commit", "-q", "-m", "fixture"]);
    std::os::unix::fs::symlink(&outside, root.join("skills/linked")).unwrap();
    std::env::set_var("BOLT_DATA_DIR", &data);
    std::env::set_var("BOLT_CONFIG_SOURCE", &root);
    std::env::set_var("BOLT_INSTRUCTIONS_SOURCE", "");
    std::env::set_var("BOLT_RULES_SOURCE", "");

    // A dry run writes nothing even when confirmed.
    std::env::set_var("BOLT_DRY_RUN", "1");
    let dry = crate::dispatch("configstore.import", json!({ "confirm": true })).unwrap();
    assert_eq!(dry["dryRun"], true, "{dry}");
    std::env::remove_var("BOLT_DRY_RUN");
    assert!(!store::dir().exists());

    let first = crate::dispatch("configstore.import", json!({ "confirm": true })).unwrap();
    assert_eq!(first["done"], true, "{first}");
    {
        let conn = store::open(false).unwrap();
        let withheld: i64 = conn.query_row("SELECT withheld FROM sources WHERE path = 'ci/settings.json'", [], |r| r.get(0)).unwrap();
        assert_eq!(withheld, 1);
        for f in store::db_files() {
            let text = String::from_utf8_lossy(&std::fs::read(&f).unwrap()).to_string();
            assert!(!text.contains(NUMBER), "numeric credential found in {}", f.display());
        }
    }

    // The parity preview writes no render.
    let preview = crate::dispatch("configstore.parity", json!({})).unwrap();
    assert!(preview["preview"].is_object(), "{preview}");
    assert!(!store::dir().join("render").exists());
    let parity = crate::dispatch("configstore.parity", json!({ "confirm": true })).unwrap();
    assert_eq!(parity["clean"], true, "{}", parity["differences"]);
    let run = parity["id"].as_str().unwrap();
    let rendered = std::fs::read_to_string(Path::new(parity["out"].as_str().unwrap()).join("frame/ci/settings.json"));
    assert!(rendered.is_err(), "a withheld file was rendered");

    // `diff` shows only files the store keeps, and never through a link out of the tree.
    for path in [".git/config", "docs/notes.md"] {
        assert!(crate::dispatch("configstore.diff", json!({ "run": run, "mode": "frame", "path": path })).is_err(), "{path}");
    }
    let linked = crate::dispatch("configstore.diff", json!({ "run": run, "mode": "frame", "path": "skills/linked/SKILL.md" })).unwrap();
    assert!(linked["tree"].is_null(), "{linked}");

    // The derived file is not rendered, but a change to it in the tree is still a difference.
    put(&root, "AGENTS.md", "# Derived, edited\n");
    let parity = crate::dispatch("configstore.parity", json!({ "confirm": true })).unwrap();
    let derived: Vec<&Value> = parity["differences"].as_array().unwrap().iter().filter(|d| d["path"] == "AGENTS.md").collect();
    assert!(!derived.is_empty() && derived.iter().all(|d| d["class"] == "changed"), "{}", parity["differences"]);
    put(&root, "AGENTS.md", "# Derived\n");

    // A file already uncommitted at import, edited again, still moves the tree.
    let three = json!({ "schemaVersion": 1, "defaultMode": "ask", "allow": ["Read(./example/**)", "Bash(echo example)"], "deny": ["Read(./invented/**)"], "ask": [] });
    put(&root, "permissions.json", &pretty(&json!({ "schemaVersion": 1, "defaultMode": "ask", "allow": ["Read(./example/**)"], "deny": ["Read(./invented/**)"], "ask": [] })));
    let removed = crate::dispatch("configstore.import", json!({ "confirm": true })).unwrap();
    assert_eq!(removed["byKind"]["permission_entries"]["removed"], 1, "{removed}");
    let deletes = crate::dispatch("configstore.revisions", json!({ "kind": "permission_entries" })).unwrap();
    assert!(deletes["items"].as_array().unwrap().iter().any(|r| r["op"] == "delete"), "{deletes}");
    let status = crate::dispatch("configstore.status", json!({})).unwrap();
    assert_eq!(status["treeMoved"], false, "{status}");
    put(&root, "permissions.json", &pretty(&json!({ "schemaVersion": 1, "defaultMode": "ask", "allow": [], "deny": ["Read(./invented/**)"], "ask": [] })));
    let status = crate::dispatch("configstore.status", json!({})).unwrap();
    assert_eq!(status["treeMoved"], true, "{status}");
    let parity = crate::dispatch("configstore.parity", json!({ "confirm": true })).unwrap();
    assert_eq!(parity["treeMoved"]["moved"], true, "{}", parity["treeMoved"]);
    put(&root, "permissions.json", &pretty(&three));

    // Without shared-components/rules the switch to `rules` has nothing to point at; `tree` needs a confirm.
    let none = crate::dispatch("configstore.status", json!({})).unwrap();
    assert_eq!(none["rules"]["available"], false, "{none}");
    assert!(none["rules"]["fix"].as_str().unwrap().contains("sc-rules/work"));
    let tree = crate::dispatch("configstore.ruleTextOwner", json!({ "owner": "tree" })).unwrap();
    assert_eq!(tree["preview"]["destructive"], true, "{tree}");
    crate::dispatch("configstore.ruleTextOwner", json!({ "owner": "tree", "confirm": true })).unwrap();
    let back = crate::dispatch("configstore.ruleTextOwner", json!({ "owner": "rules", "confirm": true })).unwrap();
    assert_eq!(back["available"], false, "{back}");
    assert!(crate::dispatch("configstore.ruleTextOwner", json!({ "owner": "store" })).is_err());

    std::env::remove_var("BOLT_DATA_DIR");
    std::env::remove_var("BOLT_CONFIG_SOURCE");
    std::env::remove_var("BOLT_INSTRUCTIONS_SOURCE");
    std::env::remove_var("BOLT_RULES_SOURCE");
}

const MERGED_MARK: &str = "INVENTED-MERGED-TEXT-41c2";

/// An invented shared-components/rules: two areas, three rules (one merged from the tree's rule, one the same
/// as a tree file, one new), and a retired id.
fn rules_fixture(rules: &Path, tree_rule_sha: &str, same_sha: &str) {
    put(
        rules,
        "alpha/RULES.md",
        &format!("# Alpha Rules\n\nIntro, not a rule.\n\n## Example Rule\n\nTier: global.\n\n{MERGED_MARK}\n\n### A Part\n\nStill the example rule.\n\n```md\n## Not a heading\n```\n\n## Same Rule\n\nSame body.\n"),
    );
    put(rules, "beta/RULES.md", "# Beta Rules\n\n## New Rule!\n\nOnly in the rules folder.\n");
    let index = json!([
        { "id": "example-rule", "title": "Example Rule", "area": "alpha", "tier": "global", "path": "alpha/RULES.md", "anchor": "example-rule",
          "sources": [{ "repo": "agent-runtime-config", "path": "rules/example-rule.md", "sha256": tree_rule_sha }, { "repo": "shared-components", "path": "instructions/example.md", "sha256": "00" }] },
        { "id": "same-rule", "title": "Same Rule", "area": "alpha", "tier": "common", "optedOut": ["demo-project"], "path": "alpha/RULES.md", "anchor": "same-rule",
          "sources": [{ "repo": "agent-runtime-config", "path": "rules/same-rule.md", "sha256": same_sha }] },
        { "id": "new-rule", "title": "New Rule!", "area": "beta", "tier": "project", "projects": ["demo-project"], "globs": ["**/*.md"], "userLevel": true, "path": "beta/RULES.md", "anchor": "new-rule", "sources": [] },
        { "id": "../bad", "area": "beta", "path": "beta/RULES.md", "anchor": "x" },
    ]);
    put(rules, "rules.json", &pretty(&index));
    put(rules, "retired.json", &pretty(&json!({ "retired": [{ "id": "gone-rule" }] })));
}

#[test]
fn rules_from_shared_components() {
    if !util::has_tool("git") {
        return;
    }
    let _lock = util::test_lock();
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("tree");
    let data = tmp.path().join("data");
    let rules_dir = tmp.path().join("shared/rules");
    fixture(&root);
    let same = "## Same Rule\n\nSame body.\n";
    put(&root, "rules/same-rule.md", same);
    put(&root, "rules/gone-rule.md", "# Gone\n");
    let tree_rule = std::fs::read(root.join("rules/example-rule.md")).unwrap();
    rules_fixture(&rules_dir, &store::sha_hex(&tree_rule), &store::sha_hex(same.as_bytes()));
    git(&root, &["init", "-q"]);
    git(&root, &["add", "-A"]);
    git(&root, &["commit", "-q", "-m", "fixture"]);
    std::env::set_var("BOLT_DATA_DIR", &data);
    std::env::set_var("BOLT_CONFIG_SOURCE", &root);
    std::env::set_var("BOLT_INSTRUCTIONS_SOURCE", "");
    std::env::set_var("BOLT_RULES_SOURCE", &rules_dir);
    std::env::remove_var("BOLT_DRY_RUN");

    let preview = crate::dispatch("configstore.import", json!({})).unwrap();
    assert_eq!(preview["plan"]["rules"], json!({ "via": "env", "rules": 3, "areas": 2, "withheld": 0, "noText": 0 }), "{}", preview["plan"]);
    assert!(preview["plan"]["notes"].as_array().unwrap().iter().any(|n| n.as_str().unwrap().contains("1 entries left out")));
    let first = crate::dispatch("configstore.import", json!({ "confirm": true })).unwrap();
    assert_eq!(first["byKind"]["rules"]["added"], 3, "{first}");
    let status = crate::dispatch("configstore.status", json!({})).unwrap();
    assert_eq!(status["ruleTextOwner"], "rules");
    assert_eq!((status["rules"]["via"].as_str(), status["rules"]["inStore"].as_i64(), status["rules"]["areas"].as_i64()), (Some("env"), Some(3), Some(2)), "{status}");

    // Each rule keeps its own section, `###` parts and fenced lines included, and nothing of the next rule.
    let items = crate::dispatch("configstore.items", json!({ "kind": "rules" })).unwrap();
    assert_eq!(items["total"], 3);
    let row = |id: &str| items["items"].as_array().unwrap().iter().find(|r| r["key"] == id).unwrap().clone();
    assert_eq!((row("new-rule")["tier"].as_str(), row("new-rule")["projects_json"].as_str(), row("new-rule")["user_level"].as_i64()), (Some("project"), Some("[\"demo-project\"]"), Some(1)));
    assert_eq!(row("same-rule")["opted_out_json"], "[\"demo-project\"]");
    assert_eq!(row("example-rule")["source"]["origin"], "rules");
    assert_eq!(row("example-rule")["source"]["path"], "alpha/RULES.md");
    let one = crate::dispatch("configstore.item", json!({ "kind": "rules", "id": row("example-rule")["id"] })).unwrap();
    let body = one["rule"]["body"].as_str().unwrap();
    assert!(body.starts_with("## Example Rule\n") && body.contains(MERGED_MARK) && body.contains("### A Part") && body.contains("## Not a heading"), "{body}");
    assert!(!body.contains("Same body") && !body.contains("Intro"), "{body}");
    assert_eq!(one["rule"]["sources"][0]["tree"], "same", "{}", one["rule"]);
    assert!(one["rule"]["sources"][1]["tree"].is_null());
    assert_eq!(one["revisions"].as_array().unwrap().len(), 1);

    // Parity: merged, same, a rule only in the store, and a retired tree file; the file check stays clean.
    let parity = crate::dispatch("configstore.parity", json!({ "confirm": true })).unwrap();
    assert_eq!(parity["clean"], true, "{}", parity["differences"]);
    let r = &parity["rules"];
    let totals = |r: &Value| ["same", "merged", "changed", "store-only", "tree-only", "withheld"].map(|c| r["totals"][c].as_u64().unwrap());
    assert_eq!(totals(r), [1, 1, 0, 1, 1, 0], "{r}");
    assert_eq!(r["clean"], true);
    let item = |r: &Value, id: &str| r["items"].as_array().unwrap().iter().find(|i| i["id"] == id).unwrap().clone();
    assert_eq!(item(r, "example-rule")["class"], "merged");
    assert_eq!(item(r, "example-rule")["sources"][0]["sha256"], json!(store::sha_hex(&tree_rule)));
    assert_eq!(item(r, "gone-rule")["retired"], true);
    let last = crate::dispatch("configstore.parityLast", json!({})).unwrap();
    assert_eq!(last["rules"]["totals"], r["totals"]);
    let d = crate::dispatch("configstore.diff", json!({ "run": parity["id"], "mode": "rules", "path": "example-rule" })).unwrap();
    assert!(d["tree"].as_str().unwrap().contains(RULE_MARK) && d["store"].as_str().unwrap().contains(MERGED_MARK), "{d}");
    assert_eq!(d["treePath"], "rules/example-rule.md");
    assert!(crate::dispatch("configstore.diff", json!({ "run": parity["id"], "mode": "rules", "path": "../x" })).is_err());

    // The tree's rule edited after the merge is `changed`; a tree rule no rule names is `tree-only`.
    put(&root, "rules/example-rule.md", "# Example rule\n\nEdited after the merge.\n");
    put(&root, "rules/stray-rule.md", "# Stray\n");
    git(&root, &["add", "-A"]);
    let parity = crate::dispatch("configstore.parity", json!({ "confirm": true })).unwrap();
    assert_eq!(totals(&parity["rules"]), [1, 0, 1, 1, 2, 0], "{}", parity["rules"]);
    assert_eq!(parity["rules"]["clean"], false);

    // A second import of the same rules writes nothing; an edited section is one update, with its revision.
    let again = crate::dispatch("configstore.import", json!({ "confirm": true })).unwrap();
    assert_eq!((again["byKind"]["rules"]["added"].as_u64(), again["byKind"]["rules"]["changed"].as_u64()), (Some(0), Some(0)), "{again}");
    let text = std::fs::read_to_string(rules_dir.join("alpha/RULES.md")).unwrap().replace(MERGED_MARK, "Edited in the rules folder.");
    put(&rules_dir, "alpha/RULES.md", &text);
    let moved = crate::dispatch("configstore.parity", json!({ "confirm": true })).unwrap();
    assert_eq!(moved["rules"]["moved"]["files"], 1, "{}", moved["rules"]["moved"]);
    let edited = crate::dispatch("configstore.import", json!({ "confirm": true })).unwrap();
    assert_eq!(edited["byKind"]["rules"]["changed"], 1, "{edited}");
    let revs = crate::dispatch("configstore.revisions", json!({ "kind": "rules", "id": row("example-rule")["id"] })).unwrap();
    assert_eq!(revs["items"].as_array().unwrap().iter().map(|r| r["op"].as_str().unwrap()).collect::<Vec<_>>(), ["update", "insert"]);

    // An index that holds no rule, or an area file that cannot be read, leaves the store's rules alone too.
    let index_text = std::fs::read_to_string(rules_dir.join("rules.json")).unwrap();
    for broken in ["{}", "[]"] {
        put(&rules_dir, "rules.json", broken);
        let r = crate::dispatch("configstore.import", json!({ "confirm": true })).unwrap();
        assert_eq!((r["byKind"]["rules"]["removed"].as_u64(), r["byKind"]["policies"]["removed"].as_u64()), (Some(0), Some(0)), "{broken}: {r}");
    }
    put(&rules_dir, "rules.json", &index_text);
    let beta = std::fs::read_to_string(rules_dir.join("beta/RULES.md")).unwrap();
    std::fs::remove_file(rules_dir.join("beta/RULES.md")).unwrap();
    let r = crate::dispatch("configstore.import", json!({ "confirm": true })).unwrap();
    assert_eq!(r["byKind"]["rules"]["removed"], 0, "{r}");
    put(&rules_dir, "beta/RULES.md", &beta);

    // Without the rules folder an import leaves the rules alone.
    std::env::set_var("BOLT_RULES_SOURCE", "");
    let without = crate::dispatch("configstore.import", json!({ "confirm": true })).unwrap();
    assert_eq!(without["byKind"]["rules"]["removed"], 0, "{without}");
    assert_eq!(without["byKind"]["policies"]["removed"], 0, "{without}");
    let status = crate::dispatch("configstore.status", json!({})).unwrap();
    assert_eq!((status["rules"]["available"].as_bool(), status["rules"]["inStore"].as_i64()), (Some(false), Some(3)), "{status}");

    // The switch, both ways, each with a revision of `meta`.
    let to_tree = crate::dispatch("configstore.ruleTextOwner", json!({ "owner": "tree", "confirm": true })).unwrap();
    assert_eq!(to_tree["ruleTextOwner"], "tree", "{to_tree}");
    assert_eq!(crate::dispatch("configstore.status", json!({})).unwrap()["ruleTextOwner"], "tree");
    let to_rules = crate::dispatch("configstore.ruleTextOwner", json!({ "owner": "rules", "confirm": true })).unwrap();
    assert_eq!(to_rules["ruleTextOwner"], "rules", "{to_rules}");
    {
        let conn = store::open(false).unwrap();
        let n: i64 = conn.query_row("SELECT count(*) FROM revisions WHERE table_name = 'meta' AND row_key = 'rule_text_owner' AND actor = 'macbolt'", [], |r| r.get(0)).unwrap();
        assert_eq!(n, 2);
    }

    std::env::remove_var("BOLT_DATA_DIR");
    std::env::remove_var("BOLT_CONFIG_SOURCE");
    std::env::remove_var("BOLT_INSTRUCTIONS_SOURCE");
    std::env::remove_var("BOLT_RULES_SOURCE");
}

/// A version 1 store moves to `rules` and gains the `rules` table.
#[test]
fn a_version_one_store_moves_to_rules() {
    let _lock = util::test_lock();
    let tmp = tempfile::tempdir().unwrap();
    std::env::set_var("BOLT_DATA_DIR", tmp.path());
    {
        let conn = store::open(true).unwrap();
        conn.execute_batch("DROP TABLE rules; UPDATE meta SET value = '1' WHERE key = 'schema_version'; UPDATE meta SET value = 'tree' WHERE key = 'rule_text_owner';").unwrap();
    }
    let conn = store::open(false).unwrap();
    assert_eq!(store::meta(&conn, "schema_version").as_deref(), Some("2"));
    assert_eq!(store::rule_text_owner(&conn), "rules");
    let n: i64 = conn.query_row("SELECT count(*) FROM rules", [], |r| r.get(0)).unwrap();
    assert_eq!(n, 0);
    std::env::remove_var("BOLT_DATA_DIR");
}

#[test]
fn rules_are_found_and_cut_by_their_anchor() {
    assert_eq!(rules::slug("  New Rule! (v2) "), "new-rule-v2");
    assert_eq!(rules::slug("Read-Only Mode"), "read-only-mode");
    let text = "# Area\n\n## First One\n\nA.\n\n### Sub\n\nB.\n\n~~~\n## fenced\n~~~\n\n## Second\n\nC.\n";
    assert_eq!(rules::section(text, "first-one").unwrap(), "## First One\n\nA.\n\n### Sub\n\nB.\n\n~~~\n## fenced\n~~~\n");
    assert_eq!(rules::section(text, "second").unwrap(), "## Second\n\nC.\n");
    assert!(rules::section(text, "fenced").is_none());
    assert!(rules::section(text, "area").is_none());
    for bad in ["", "../x", ".hidden", "a/b"] {
        assert!(!rules::id_ok(bad), "{bad}");
    }

    let tmp = tempfile::tempdir().unwrap();
    let home = tmp.path().join("home");
    assert!(rules::locate_in(None, &home).is_none());
    put(&home, &format!("{}/rules/rules.json", rules::WORKTREE), "[]");
    let w = rules::locate_in(None, &home).unwrap();
    assert_eq!(w.via, "worktree");
    assert!(rules::via_note(&w).unwrap().contains("sc-rules/work"));
    put(&home, "projects/shared-components/rules/rules.json", "[]");
    assert_eq!(rules::locate_in(Some(""), &home).unwrap().via, "checkout");
    put(tmp.path(), "elsewhere/rules/rules.json", "[]");
    let set = rules::locate_in(Some(&tmp.path().join("elsewhere").to_string_lossy()), &home).unwrap();
    assert_eq!((set.via, set.root.clone()), ("setting", tmp.path().join("elsewhere/rules")));
    assert!(rules::via_note(&set).is_none());
    // A setting without the rules falls through to the usual places.
    assert_eq!(rules::locate_in(Some(&home.to_string_lossy()), &home).unwrap().via, "checkout");
}

// ---- Editing rules: save, overrides, the related check, export, effective rules --------------------------

const EDIT_MARK: &str = "INVENTED-EDIT-TEXT-9d1e";
const GUARD_MARK: &str = "INVENTED-GUARD-TEXT-5b0c";

/// An invented shared-components checkout (a git repository) with a rules folder: a global and a project rule
/// in `alpha`, a common rule with an opted out project in `beta`, and a test the export runs.
fn edit_fixture(repo: &Path) -> std::path::PathBuf {
    let rules = repo.join("rules");
    put(&rules, "alpha/RULES.md", &format!("# Alpha Rules\n\n## Alpha Guard\n\nTier: global. Every project receives it, and it overrides a project's own instruction files and plans.\n\n{GUARD_MARK}: run `example-tool` before a push.\n\n## Alpha Local\n\nTier: project. It reaches the projects demo-project.\n\nLocal text.\n"));
    put(&rules, "beta/RULES.md", "# Beta Rules\n\n## Beta Style\n\nTier: common. Every project receives it except these, which have opted out: other-project.\n\nWrite plainly.\n");
    let index = json!([
        { "id": "alpha-guard", "title": "Alpha Guard", "area": "alpha", "tier": "global", "path": "alpha/RULES.md", "anchor": "alpha-guard", "sources": [{ "repo": "shared-components", "path": "x.md", "sha256": "00" }] },
        { "id": "alpha-local", "title": "Alpha Local", "area": "alpha", "tier": "project", "projects": ["demo-project"], "path": "alpha/RULES.md", "anchor": "alpha-local", "sources": [] },
        { "id": "beta-style", "title": "Beta Style", "area": "beta", "tier": "common", "optedOut": ["other-project"], "path": "beta/RULES.md", "anchor": "beta-style", "sources": [] },
    ]);
    put(&rules, "rules.json", &pretty(&index));
    put(
        &rules,
        "test/rules.test.mjs",
        "import assert from 'node:assert/strict'\nimport { readFileSync } from 'node:fs'\nimport { test } from 'node:test'\nconst rules = JSON.parse(readFileSync(new URL('../rules.json', import.meta.url), 'utf8'))\ntest('every rule has its heading, and overrides name global or common rules', () => {\n  for (const r of rules) {\n    const text = readFileSync(new URL(`../${r.path}`, import.meta.url), 'utf8')\n    assert.ok(text.includes(`## ${r.title}\\n`), r.id)\n    for (const o of r.overrides ?? []) {\n      assert.ok(rules.some((x) => x.id === o.rule && x.tier !== 'project'), o.rule)\n      assert.match(o.setAt, /^\\d{4}-\\d{2}-\\d{2}$/)\n      assert.ok(o.reason.trim().length > 0)\n    }\n    assert.notEqual(r.id, 'never-commit')\n  }\n})\n",
    );
    git(repo, &["init", "-q", "-b", "main"]);
    git(repo, &["config", "user.name", "test"]);
    git(repo, &["config", "user.email", "test@example.invalid"]);
    git(repo, &["config", "commit.gpgsign", "false"]);
    git(repo, &["add", "-A"]);
    git(repo, &["commit", "-q", "-m", "fixture"]);
    rules
}

/// A stand-in for the Claude Code CLI: records its arguments and input, then prints `answer`.
fn fake_cli(dir: &Path, name: &str, answer: &str, exit: i32, sleep: u32) -> std::path::PathBuf {
    let p = dir.join(name);
    let args = dir.join(format!("{name}.args"));
    let input = dir.join(format!("{name}.stdin"));
    let script = format!(
        "#!/bin/sh\nfor a in \"$@\"; do printf '[%s]\\n' \"$a\"; done > '{}'\ncat > '{}'\nsleep {sleep}\ncat <<'JSON'\n{answer}\nJSON\nexit {exit}\n",
        args.display(),
        input.display()
    );
    std::fs::write(&p, script).unwrap();
    std::fs::set_permissions(&p, std::fs::Permissions::from_mode(0o755)).unwrap();
    p
}

fn project_rule(overrides: Value) -> Value {
    json!({ "id": "demo-override", "title": "Demo Override", "area": "alpha", "tier": "project", "projects": ["demo-project", "other-project"],
            "body": format!("{EDIT_MARK}: run `example-tool` only on request.\n"), "overrides": overrides })
}

#[test]
fn rules_are_edited_checked_exported_and_resolved() {
    if !util::has_tool("git") {
        return;
    }
    let _lock = util::test_lock();
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("tree");
    let data = tmp.path().join("data");
    let repo = tmp.path().join("shared");
    fixture(&root);
    git(&root, &["init", "-q"]);
    git(&root, &["add", "-A"]);
    git(&root, &["commit", "-q", "-m", "fixture"]);
    let rules_dir = edit_fixture(&repo);
    std::env::set_var("BOLT_DATA_DIR", &data);
    std::env::set_var("BOLT_CONFIG_SOURCE", &root);
    std::env::set_var("BOLT_INSTRUCTIONS_SOURCE", "");
    std::env::set_var("BOLT_RULES_SOURCE", &rules_dir);
    std::env::set_var("BOLT_CLAUDE_BIN", tmp.path().join("no-such-claude"));
    std::env::remove_var("BOLT_CLAUDE_TIMEOUT");
    std::env::remove_var("BOLT_DRY_RUN");
    let first = crate::dispatch("configstore.import", json!({ "confirm": true })).unwrap();
    assert_eq!(first["byKind"]["rules"]["added"], 3, "{first}");

    // A global rule wins unless an override is set: the save refuses what the setting cannot mean.
    let save = |rule: Value, confirm: bool| crate::dispatch("configstore.rules.save", json!({ "rule": rule, "confirm": confirm }));
    // A save that changes what the related check reads needs that check. With no CLI here, its state is
    // `missing`, so the save says it was skipped, and why.
    let checked = |rule: Value| -> anyhow::Result<Value> {
        let c = crate::dispatch("configstore.rules.related", json!({ "rule": rule.clone(), "confirm": true }))?;
        let id = c["checkId"].as_str().unwrap().to_string();
        crate::dispatch("configstore.rules.save", json!({ "rule": rule, "confirm": true, "checkId": id, "checkSkipped": true, "reason": "Invented: no CLI in this test." }))
    };
    assert!(save(project_rule(json!([{ "rule": "", "override": true }])), false).unwrap_err().to_string().contains("no rule is selected"));
    assert!(save(project_rule(json!([{ "rule": "alpha-local", "override": true, "reason": "r" }])), false).unwrap_err().to_string().contains("only a global or common rule"));
    assert!(save(project_rule(json!([{ "rule": "gone-rule", "override": true, "reason": "r" }])), false).is_err());
    assert!(save(project_rule(json!([{ "rule": "alpha-guard", "override": true, "reason": " " }])), false).unwrap_err().to_string().contains("gives a reason"));
    let mut common = project_rule(json!([{ "rule": "alpha-guard", "override": true, "reason": "r" }]));
    common["tier"] = json!("common");
    common["projects"] = json!([]);
    assert!(save(common, false).unwrap_err().to_string().contains("Only a project rule overrides"));
    let mut bad = project_rule(json!([]));
    bad["area"] = json!("gamma");
    assert!(save(bad, false).unwrap_err().to_string().contains("not an area"));
    let mut bad = project_rule(json!([]));
    bad["id"] = json!("Demo_Override");
    assert!(save(bad, false).is_err());

    // The preview names which global rules stop applying to which projects; the common rule does not reach the
    // project that opted out of it.
    let both = json!([{ "rule": "alpha-guard", "override": true, "reason": "invented reason" }, { "rule": "beta-style", "override": true, "reason": "invented too" }]);
    let p = save(project_rule(both.clone()), false).unwrap();
    let effect = p["preview"]["effect"].as_str().unwrap();
    assert!(effect.contains("Alpha Guard (global) for demo-project and other-project; Beta Style (common) for demo-project."), "{effect}");
    assert_eq!(p["preview"]["destructive"], true);
    assert_eq!(p["stopsApplying"][1]["projects"], json!(["demo-project"]));
    assert!(p["section"].as_str().unwrap().starts_with("## Demo Override\n\nTier: project. It reaches the projects demo-project and other-project. For these projects it replaces Alpha Guard and Beta Style.\n\n"), "{}", p["section"]);
    let revs_before = revisions_count();
    // Saved without the related check, or with a check of another draft, or without saying it was skipped: refused.
    assert!(save(project_rule(both.clone()), true).unwrap_err().to_string().contains("Check the related rules first"));
    let other = crate::dispatch("configstore.rules.related", json!({ "rule": project_rule(json!([])), "confirm": true })).unwrap();
    assert_eq!(other["llm"]["state"], "missing", "{other}");
    let other_id = other["checkId"].as_str().unwrap().to_string();
    let with = |rule: Value, extra: Value| {
        let mut a = json!({ "rule": rule, "confirm": true });
        a.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
        crate::dispatch("configstore.rules.save", a)
    };
    let mut edited = project_rule(json!([]));
    edited["body"] = json!("Invented text changed after the check.\n");
    assert!(with(edited, json!({ "checkId": other_id, "checkSkipped": true, "reason": "x" })).unwrap_err().to_string().contains("changed since the related check"));
    assert!(with(project_rule(both.clone()), json!({ "checkId": other_id, "checkSkipped": true, "reason": "x" })).unwrap_err().to_string().contains("overrides changed"));
    assert!(with(project_rule(json!([])), json!({ "checkId": other_id })).unwrap_err().to_string().contains("checkSkipped"));
    assert!(with(project_rule(json!([])), json!({ "checkId": "0000000000000000", "checkSkipped": true, "reason": "x" })).unwrap_err().to_string().contains("No related check"));
    assert_eq!(revisions_count(), revs_before);
    let done = checked(project_rule(both)).unwrap();
    assert_eq!(done["done"], true, "{done}");
    assert_eq!(revisions_count(), revs_before + 1);
    {
        let conn = store::open(false).unwrap();
        let (actor, reason): (String, String) = conn.query_row("SELECT actor, reason FROM revisions ORDER BY id DESC LIMIT 1", [], |r| Ok((r.get(0)?, r.get(1)?))).unwrap();
        assert_eq!(actor, "macbolt");
        assert!(reason.contains("skipped (missing): Invented: no CLI in this test."), "{reason}");
    }
    let item = crate::dispatch("configstore.item", json!({ "kind": "rules", "id": done["rowId"] })).unwrap();
    assert_eq!(item["value"]["overrides"][0]["rule"], "alpha-guard");
    assert_eq!(item["value"]["overrides"][0]["override"], true);
    let set_at = item["value"]["overrides"][0]["setAt"].as_str().unwrap().to_string();
    assert!(set_at.len() == 10 && set_at.as_bytes()[4] == b'-' && set_at.as_bytes()[7] == b'-', "{set_at}");
    assert_eq!(item["value"]["overrides"][0].as_object().unwrap().keys().collect::<Vec<_>>(), ["rule", "override", "reason", "setAt"]);
    assert_eq!(item["rule"]["overrides"][0]["state"], "active");
    assert_eq!(item["rule"]["overrides"][0]["projects"], json!(["demo-project", "other-project"]));
    assert!(item["rule"]["parts"]["text"].as_str().unwrap().starts_with(EDIT_MARK));
    assert!(item["rule"]["edited"].is_object());

    // Effective rules: the overridden rules with the rule that overrides them.
    let eff = |p: &str| crate::dispatch("configstore.rules.effective", json!({ "project": p })).unwrap();
    let ids = |v: &Value, k: &str| v[k].as_array().unwrap().iter().map(|r| r["id"].as_str().unwrap().to_string()).collect::<Vec<_>>();
    let demo = eff("demo-project");
    assert_eq!(ids(&demo, "effective"), ["alpha-local", "demo-override"], "{demo}");
    assert_eq!(ids(&demo, "overridden"), ["alpha-guard", "beta-style"]);
    assert_eq!(demo["overridden"][0]["by"][0]["id"], "demo-override");
    let other = eff("other-project");
    assert_eq!((ids(&other, "effective"), ids(&other, "overridden")), (vec!["demo-override".to_string()], vec!["alpha-guard".to_string()]), "{other}");
    // A project the override does not reach keeps the global and common rules.
    let third = eff("third-project");
    assert_eq!(ids(&third, "effective"), ["alpha-guard", "beta-style"]);
    assert!(crate::dispatch("configstore.rules.effective", json!({})).unwrap()["projects"].as_array().unwrap().iter().any(|p| p == "other-project"));

    // The switch off: the rule stays named, and the global rule applies again.
    let off = save(project_rule(json!([{ "rule": "alpha-guard", "override": false, "reason": "invented reason" }])), false).unwrap();
    assert!(off["preview"]["effect"].as_str().unwrap().contains("No global or common rule stops applying"), "{off}");
    checked(project_rule(json!([{ "rule": "alpha-guard", "override": false, "reason": "invented reason" }]))).unwrap();
    let demo = eff("demo-project");
    assert!(ids(&demo, "effective").contains(&"alpha-guard".to_string()), "{demo}");
    assert!(demo["notes"][0]["note"].as_str().unwrap().contains("override off"));
    checked(project_rule(json!([{ "rule": "alpha-guard", "override": true, "reason": "invented reason" }]))).unwrap();
    // A reason alone is not read by the related check, so changing it needs no new check.
    let reworded = crate::dispatch("configstore.rules.save", json!({ "rule": project_rule(json!([{ "rule": "alpha-guard", "override": true, "reason": "invented, reworded" }])), "confirm": true })).unwrap();
    assert_eq!(reworded["done"], true, "{reworded}");

    // An import keeps a rule edited in MacBolt (new or changed) until the rules folder holds it as saved.
    let local = json!({ "id": "alpha-local", "title": "Alpha Local", "area": "alpha", "tier": "project", "projects": ["demo-project"], "body": "Local text, edited.\n" });
    checked(local.clone()).unwrap();
    let again = crate::dispatch("configstore.import", json!({ "confirm": true })).unwrap();
    assert_eq!(again["rules"]["keptEdits"], 2, "{again}");
    assert_eq!((again["byKind"]["rules"]["removed"].as_u64(), again["byKind"]["rules"]["changed"].as_u64()), (Some(0), Some(0)), "{again}");
    let items = crate::dispatch("configstore.items", json!({ "kind": "rules" })).unwrap();
    assert_eq!(items["total"], 4);
    // Only the text changed, so the tier line is kept as it was.
    let one = crate::dispatch("configstore.items", json!({ "kind": "rules", "q": "alpha-local" })).unwrap();
    let it = crate::dispatch("configstore.item", json!({ "kind": "rules", "id": one["items"][0]["id"] })).unwrap();
    assert_eq!(it["rule"]["body"], "## Alpha Local\n\nTier: project. It reaches the projects demo-project.\n\nLocal text, edited.\n");

    // A rule whose text looks like it holds a credential is not sent to the CLI at all.
    std::env::set_var("BOLT_CLAUDE_BIN", fake_cli(tmp.path(), "never", "{}", 0, 0));
    let mut leaky = project_rule(json!([]));
    leaky["body"] = json!("Use token = INVENTEDINVENTEDINVENTED00 here.\n");
    for confirm in [false, true] {
        let e = crate::dispatch("configstore.rules.related", json!({ "rule": leaky.clone(), "confirm": confirm })).unwrap_err().to_string();
        assert!(e.contains("not sent to the Claude Code CLI"), "{e}");
    }
    // The related check does not validate the id or projects as a save does, so they are checked too.
    for (k, v) in [("projects", json!(["token=INVENTEDINVENTEDINVENTED00"])), ("id", json!("token=INVENTEDINVENTEDINVENTED00"))] {
        let mut leaky = project_rule(json!([]));
        leaky[k] = v;
        let e = crate::dispatch("configstore.rules.related", json!({ "rule": leaky, "confirm": true })).unwrap_err().to_string();
        assert!(e.contains("not sent to the Claude Code CLI"), "{k}: {e}");
    }
    assert!(!tmp.path().join("never.stdin").exists() && !tmp.path().join("never.args").exists());
    std::env::set_var("BOLT_CLAUDE_BIN", tmp.path().join("no-such-claude"));

    // The related check: the pre-check without the CLI, then each state of a stand-in CLI. The rule selected to
    // override is not sent.
    let related = |confirm: bool| crate::dispatch("configstore.rules.related", json!({ "rule": project_rule(json!([{ "rule": "alpha-guard", "override": true }])), "confirm": confirm })).unwrap();
    let pre = related(false);
    assert!(pre["preview"]["effect"].as_str().unwrap().contains("Claude Code CLI"), "{pre}");
    assert!(pre["precheck"].as_array().unwrap().iter().any(|i| i["id"] == "alpha-local" && i["from"] == "precheck"), "{pre}");
    assert!(!pre["precheck"].as_array().unwrap().iter().any(|i| i["id"] == "alpha-guard"));
    let missing = related(true);
    assert_eq!(missing["llm"]["state"], "missing", "{missing}");
    let ok_answer = json!({ "type": "result", "is_error": false, "result": "", "structured_output": { "related": [
        { "id": "beta-style", "relation": "conflict", "reason": "Invented reason.", "confidence": 0.8 },
        { "id": "no-such-rule", "relation": "overlap", "reason": "x", "confidence": 0.5 },
        { "id": "alpha-guard", "relation": "needs-override", "reason": "x", "confidence": 0.5 },
        { "id": "alpha-local", "relation": "unrelated", "reason": "x", "confidence": 0.5 } ] } });
    std::env::set_var("BOLT_CLAUDE_BIN", fake_cli(tmp.path(), "ok", &ok_answer.to_string(), 0, 0));
    let ok = related(true);
    assert_eq!(ok["llm"]["state"], "ok", "{ok}");
    assert_eq!(ok["llm"]["items"].as_array().unwrap().len(), 1);
    assert_eq!((ok["llm"]["items"][0]["id"].as_str(), ok["llm"]["items"][0]["relation"].as_str(), ok["llm"]["items"][0]["from"].as_str()), (Some("beta-style"), Some("conflict"), Some("llm")));
    assert_eq!(ok["llm"]["dropped"], 3);
    let args = std::fs::read_to_string(tmp.path().join("ok.args")).unwrap();
    assert!(args.contains("[-p]\n") && args.contains("[--output-format]\n[json]\n") && args.contains("[--json-schema]\n") && args.contains("[--tools]\n[]\n") && args.contains("[--setting-sources]\n[]\n[--safe-mode]\n"), "{args}");
    let sent = std::fs::read_to_string(tmp.path().join("ok.stdin")).unwrap();
    assert!(sent.contains("Write plainly.") && sent.contains(EDIT_MARK) && !sent.contains(GUARD_MARK), "{sent}");
    // The answer as a JSON string in `result`, as older versions give it.
    let in_result = json!({ "type": "result", "is_error": false, "result": "```json\n{\"related\": []}\n```" });
    std::env::set_var("BOLT_CLAUDE_BIN", fake_cli(tmp.path(), "inresult", &in_result.to_string(), 0, 0));
    assert_eq!(related(true)["llm"]["state"], "ok");
    let signed_out = json!({ "type": "result", "is_error": true, "result": "Not logged in · Please run /login" });
    std::env::set_var("BOLT_CLAUDE_BIN", fake_cli(tmp.path(), "out", &signed_out.to_string(), 1, 0));
    assert_eq!(related(true)["llm"]["state"], "signed-out");
    std::env::set_var("BOLT_CLAUDE_BIN", fake_cli(tmp.path(), "bad", "not json at all", 0, 0));
    assert_eq!(related(true)["llm"]["state"], "invalid");
    std::env::set_var("BOLT_CLAUDE_BIN", fake_cli(tmp.path(), "slow", "{}", 0, 5));
    std::env::set_var("BOLT_CLAUDE_TIMEOUT", "1");
    let slow = related(true);
    assert_eq!(slow["llm"]["state"], "timeout", "{slow}");
    assert!(!slow["precheck"].as_array().unwrap().is_empty());
    std::env::remove_var("BOLT_CLAUDE_TIMEOUT");
    // An override switched off still applies, so its rule is sent, and the preview counts what is sent.
    std::env::set_var("BOLT_CLAUDE_BIN", fake_cli(tmp.path(), "offsent", &json!({ "is_error": false, "structured_output": { "related": [] } }).to_string(), 0, 0));
    let off_rule = project_rule(json!([{ "rule": "alpha-guard", "override": false, "reason": "r" }]));
    let p = crate::dispatch("configstore.rules.related", json!({ "rule": off_rule.clone() })).unwrap();
    assert_eq!(p["excluded"], json!([]), "{p}");
    let r = crate::dispatch("configstore.rules.related", json!({ "rule": off_rule, "confirm": true })).unwrap();
    let stdin = std::fs::read_to_string(tmp.path().join("offsent.stdin")).unwrap();
    let sent_ids = stdin.lines().filter(|l| l.starts_with("id: ")).count() - 1;
    assert!(stdin.contains("\nid: alpha-guard\n"), "{stdin}");
    assert_eq!(r["sent"].as_u64(), Some(sent_ids as u64), "{r}");
    assert!(p["preview"]["effect"].as_str().unwrap().contains(&format!("of {sent_ids} other rules")), "{p}");

    // The answers the save needs: each conflict and needs-override of the semantic check, override or keep, and
    // an override answered so must be on in the rule saved.
    let mut fresh = project_rule(json!([]));
    fresh["id"] = json!("demo-answers");
    fresh["title"] = json!("Demo Answers");
    // A check whose answer could not be read is not skipped: it is run again.
    std::env::set_var("BOLT_CLAUDE_BIN", fake_cli(tmp.path(), "bad2", "not json at all", 0, 0));
    let bad = crate::dispatch("configstore.rules.related", json!({ "rule": fresh.clone(), "confirm": true })).unwrap();
    assert_eq!(bad["llm"]["state"], "invalid");
    let e = with(fresh.clone(), json!({ "checkId": bad["checkId"], "checkSkipped": true, "reason": "x" })).unwrap_err().to_string();
    assert!(e.contains("did not finish (invalid)"), "{e}");
    std::env::set_var("BOLT_CLAUDE_BIN", fake_cli(tmp.path(), "answers", &ok_answer.to_string(), 0, 0));
    let c = crate::dispatch("configstore.rules.related", json!({ "rule": fresh.clone(), "confirm": true })).unwrap();
    assert_eq!(c["llm"]["state"], "ok", "{c}");
    let cid = c["checkId"].clone();
    let e = with(fresh.clone(), json!({ "checkId": cid })).unwrap_err().to_string();
    assert!(e.contains("Answer each conflict") && e.contains("alpha-guard, beta-style"), "{e}");
    let both_answers = json!([{ "id": "alpha-guard", "answer": "override" }, { "id": "beta-style", "answer": "keep" }]);
    let e = with(fresh.clone(), json!({ "checkId": cid, "answers": both_answers })).unwrap_err().to_string();
    assert!(e.contains("alpha-guard is answered override"), "{e}");
    let mut sneaky = fresh.clone();
    sneaky["overrides"] = json!([{ "rule": "beta-style", "override": true, "reason": "r" }]);
    let e = with(sneaky, json!({ "checkId": cid, "answers": both_answers })).unwrap_err().to_string();
    assert!(e.contains("overrides changed"), "{e}");
    let mut answered = fresh.clone();
    answered["overrides"] = json!([{ "rule": "alpha-guard", "override": true, "reason": "Typed by the person." }]);
    let ok_save = with(answered.clone(), json!({ "checkId": cid, "answers": both_answers })).unwrap();
    assert_eq!(ok_save["done"], true, "{ok_save}");
    // A check is used by one save.
    let left: i64 = store::open(false).unwrap().query_row("SELECT count(*) FROM rule_checks WHERE id = ?1", [cid.as_str().unwrap()], |r| r.get(0)).unwrap();
    assert_eq!(left, 0);
    std::env::set_var("BOLT_CLAUDE_BIN", tmp.path().join("no-such-claude"));

    // A new rule never overwrites one that exists, and a tier change is named in the preview.
    let taken = json!({ "id": "beta-style", "title": "Beta Taken", "area": "beta", "tier": "project", "projects": ["demo-project"], "body": "x\n" });
    assert!(crate::dispatch("configstore.rules.save", json!({ "rule": taken.clone(), "create": true })).unwrap_err().to_string().contains("already a rule"));
    let p = crate::dispatch("configstore.rules.save", json!({ "rule": taken })).unwrap();
    assert!(p["preview"]["effect"].as_str().unwrap().contains("Its tier changes from common to project"), "{p}");
    // A global rule that a project rule overrides cannot become a project rule.
    let to_project = json!({ "id": "alpha-guard", "title": "Alpha Guard", "area": "alpha", "tier": "project", "projects": ["demo-project"], "body": "x\n" });
    assert!(crate::dispatch("configstore.rules.save", json!({ "rule": to_project })).unwrap_err().to_string().contains("remove that override first"));

    // Export: a new branch in a new worktree beside the checkout, the rules folder's tests, a local commit. An
    // uncommitted change in the checkout is not carried.
    let alpha_text = std::fs::read_to_string(rules_dir.join("alpha/RULES.md")).unwrap().replace("# Alpha Rules\n\n", "# Alpha Rules\n\nINVENTED-UNCOMMITTED-NOTE\n\n");
    put(&rules_dir, "alpha/RULES.md", &alpha_text);
    let alpha_before = std::fs::read_to_string(rules_dir.join("alpha/RULES.md")).unwrap();
    let preview = crate::dispatch("configstore.rules.export", json!({})).unwrap();
    assert_eq!(preview["files"], json!(["rules/alpha/RULES.md", "rules/rules.json"]), "{preview}");
    assert_eq!(preview["preview"]["destructive"], true);
    let branch = preview["branch"].as_str().unwrap().to_string();
    assert!(branch.starts_with("sc-rules-edit/") && branch.ends_with("-1"), "{branch}");
    let out = crate::dispatch("configstore.rules.export", json!({ "confirm": true })).unwrap();
    assert_eq!(out["pushed"], false);
    let wt = tmp.path().join("shared.worktrees").join(branch.replace('/', "-"));
    assert!(wt.is_dir(), "{out}");
    let alpha = std::fs::read_to_string(wt.join("rules/alpha/RULES.md")).unwrap();
    assert!(!alpha.contains("INVENTED-UNCOMMITTED-NOTE"), "{alpha}");
    assert!(alpha.starts_with("# Alpha Rules\n\n## Alpha Guard\n") && alpha.contains(GUARD_MARK) && alpha.contains("Local text, edited.\n\n## Demo Override\n") && alpha.contains(EDIT_MARK), "{alpha}");
    let index: Value = serde_json::from_str(&std::fs::read_to_string(wt.join("rules/rules.json")).unwrap()).unwrap();
    assert_eq!(index[3]["overrides"][0]["rule"], "alpha-guard");
    // The checkout the rules are read from is not changed.
    assert_eq!(std::fs::read_to_string(rules_dir.join("alpha/RULES.md")).unwrap(), alpha_before);
    if util::has_tool("node") {
        assert_eq!((out["ok"].as_bool(), out["tests"]["ok"].as_bool()), (Some(true), Some(true)), "{out}");
        let log = util::run("git", &["log", "-1", "--format=%s", &branch], Some(&repo), 30).unwrap();
        assert!(log.stdout.contains("edited in MacBolt"), "{}", log.stdout);
        // Once the export is merged, an import takes the rows over again and the edit marks go.
        for f in ["alpha/RULES.md", "rules.json"] {
            std::fs::copy(wt.join("rules").join(f), rules_dir.join(f)).unwrap();
        }
        let merged = crate::dispatch("configstore.import", json!({ "confirm": true })).unwrap();
        assert_eq!(merged["rules"]["keptEdits"], 0, "{merged}");
        let conn = store::open(false).unwrap();
        assert!(rules::edited_keys(&conn).unwrap().is_empty());
    } else {
        assert_eq!(out["ok"], false, "{out}");
    }
    let next = crate::dispatch("configstore.rules.export", json!({ "ids": ["alpha-local"] })).unwrap();
    assert!(next["branch"].as_str().unwrap().ends_with("-2"), "{next}");
    // Tests that fail: nothing is committed, the branch stays at its base, the change waits in the worktree.
    if util::has_tool("node") {
        let never = json!({ "id": "never-commit", "title": "Never Commit", "area": "beta", "tier": "project", "projects": ["demo-project"], "body": "Invented.\n" });
        checked(never).unwrap();
        let failed = crate::dispatch("configstore.rules.export", json!({ "ids": ["never-commit"], "confirm": true })).unwrap();
        assert_eq!((failed["ok"].as_bool(), failed["tests"]["ran"].as_bool(), failed["tests"]["ok"].as_bool()), (Some(false), Some(true), Some(false)), "{failed}");
        assert!(failed["commit"].is_null());
        let b = failed["branch"].as_str().unwrap();
        let head = util::run("git", &["rev-parse", b], Some(&repo), 30).unwrap().stdout;
        let main = util::run("git", &["rev-parse", "main"], Some(&repo), 30).unwrap().stdout;
        assert_eq!(head, main);
        let beta = std::fs::read_to_string(tmp.path().join("shared.worktrees").join(b.replace('/', "-")).join("rules/beta/RULES.md")).unwrap();
        assert!(beta.contains("## Never Commit\n"), "{beta}");
    }

    for k in ["BOLT_DATA_DIR", "BOLT_CONFIG_SOURCE", "BOLT_INSTRUCTIONS_SOURCE", "BOLT_RULES_SOURCE", "BOLT_CLAUDE_BIN"] {
        std::env::remove_var(k);
    }
}

#[test]
fn precedence_and_sections() {
    let live = |id: &str, tier: &str, projects: &[&str], opted: &[&str], value: Value| rule_edit::Live {
        row_id: 1, id: id.into(), title: id.into(), area: "a".into(), tier: tier.into(), projects: projects.iter().map(|s| s.to_string()).collect(),
        opted_out: opted.iter().map(|s| s.to_string()).collect(), value, body_sha: None, withheld: false, source_id: None, ord: 0, edited: None,
    };
    let all = vec![
        live("g", "global", &[], &[], json!({})),
        live("c", "common", &[], &["p2"], json!({})),
        live("x", "project", &["p1"], &[], json!({})),
        live("o", "project", &["p1", "p2"], &[], json!({ "overrides": [
            { "rule": "g", "override": true, "reason": "r", "setAt": "2026-12-25" }, { "rule": "c", "override": true, "reason": "r", "setAt": "2026-12-25" },
            { "rule": "x", "override": true, "reason": "r", "setAt": "2026-12-25" }, { "rule": "gone", "override": true, "reason": "r", "setAt": "2026-12-25" }] })),
    ];
    let (eff, over, notes) = rule_edit::resolve(&all, "p1");
    let names = |v: &[Value]| v.iter().map(|r| r["id"].as_str().unwrap().to_string()).collect::<Vec<_>>();
    assert_eq!((names(&eff), names(&over)), (vec!["x".to_string(), "o".to_string()], vec!["g".to_string(), "c".to_string()]));
    assert_eq!(notes.len(), 2, "{notes:?}");
    let (eff, over, _) = rule_edit::resolve(&all, "p2");
    assert_eq!((names(&eff), names(&over)), (vec!["o".to_string()], vec!["g".to_string()]));
    let (eff, _, _) = rule_edit::resolve(&all, "p3");
    assert_eq!(names(&eff), ["g", "c"]);

    let text = "# A\n\n## One\n\nA.\n\n## Two\n\nB.\n";
    assert_eq!(export::put_section(text, Some("one"), "## One\n\nNew.\n"), "# A\n\n## One\n\nNew.\n\n## Two\n\nB.\n");
    assert_eq!(export::put_section(text, Some("two"), "## Two\n\nC.\n"), "# A\n\n## One\n\nA.\n\n## Two\n\nC.\n");
    assert_eq!(export::put_section(text, None, "## Three\n\nD.\n"), "# A\n\n## One\n\nA.\n\n## Two\n\nB.\n\n## Three\n\nD.\n");
    assert_eq!(export::drop_section(text, "one"), "# A\n\n## Two\n\nB.\n");
    let parts = rule_edit::split("## One\n\nTier: global. Every project.\n\nBody.\n\n### Part\n\nMore.\n");
    assert_eq!((parts.tier_line.as_deref(), parts.text.as_str()), (Some("Tier: global. Every project."), "Body.\n\n### Part\n\nMore.\n"));

    // The CLI's answer: unknown ids and relations are dropped and counted.
    let (st, _, list) = related::read_answer(true, &json!({ "is_error": false, "structured_output": { "related": [{ "id": "g", "relation": "overlap", "reason": "r", "confidence": 2 }] } }).to_string(), "");
    assert_eq!(st, "ok");
    let sent: Vec<(&rule_edit::Live, Option<String>)> = all.iter().map(|r| (r, None)).collect();
    let (items, dropped) = related::validate(&list.unwrap(), &sent);
    assert_eq!((items.len(), dropped, items[0]["confidence"].as_f64()), (1, 0, Some(1.0)));
    assert_eq!(related::read_answer(false, "", "Error: Invalid API key").0, "signed-out");
    assert_eq!(related::read_answer(true, "{\"is_error\": false, \"result\": \"no list here\"}", "").0, "invalid");
    assert!(rule_edit::new_id_ok("demo-rule-2") && !rule_edit::new_id_ok("Demo") && !rule_edit::new_id_ok("a--b") && !rule_edit::new_id_ok("-a"));
}

/// The same invented index through `resolve` gives what `resolveFor` of @shared-components/rules 0.2.0 gives
/// (run on it by hand): an override off, an opted out common rule, two rules overriding one rule (the first in
/// index order is `by`), globs that do not narrow an override, and a project no override reaches.
#[test]
fn precedence_matches_the_components_resolve_for() {
    let set = "\"reason\": \"r\", \"setAt\": \"2026-12-25\"";
    let index: Value = serde_json::from_str(&format!(
        r#"[
        {{ "id": "g1", "tier": "global" }}, {{ "id": "g2", "tier": "global" }},
        {{ "id": "c1", "tier": "common", "optedOut": ["p2"] }}, {{ "id": "c2", "tier": "common" }},
        {{ "id": "pa", "tier": "project", "projects": ["p1", "p2"], "overrides": [{{ "rule": "g1", "override": true, {set} }}, {{ "rule": "c1", "override": true, {set} }}, {{ "rule": "g2", "override": false, {set} }}] }},
        {{ "id": "pb", "tier": "project", "projects": ["p1"], "globs": ["**/*.sh"], "overrides": [{{ "rule": "g1", "override": true, {set} }}, {{ "rule": "c2", "override": true, {set} }}] }},
        {{ "id": "pc", "tier": "project", "projects": ["p3"], "overrides": [{{ "rule": "g2", "override": true, {set} }}] }},
        {{ "id": "pd", "tier": "project", "projects": ["p2"] }}
    ]"#
    ))
    .unwrap();
    let list = |v: &Value, k: &str| v.get(k).and_then(|x| x.as_array()).map(|a| a.iter().filter_map(|s| s.as_str().map(String::from)).collect()).unwrap_or_default();
    let all: Vec<rule_edit::Live> = index
        .as_array()
        .unwrap()
        .iter()
        .enumerate()
        .map(|(i, e)| rule_edit::Live {
            row_id: i as i64, id: e["id"].as_str().unwrap().into(), title: String::new(), area: "a".into(), tier: e["tier"].as_str().unwrap().into(),
            projects: list(e, "projects"), opted_out: list(e, "optedOut"), value: e.clone(), body_sha: None, withheld: false, source_id: None, ord: i as i64, edited: None,
        })
        .collect();
    // resolveFor's answer: effective ids, then each overridden id with the first rule that overrides it.
    for (project, eff_want, over_want) in [
        ("p1", "g2,pa,pb", "g1<pa,c1<pa,c2<pb"),
        ("p2", "g2,c2,pa,pd", "g1<pa"),
        ("p3", "g1,c1,c2,pc", "g2<pc"),
        ("p4", "g1,g2,c1,c2", ""),
    ] {
        let (eff, over, _) = rule_edit::resolve(&all, project);
        let eff_got = eff.iter().map(|r| r["id"].as_str().unwrap()).collect::<Vec<_>>().join(",");
        let mut over_got: Vec<(i64, String)> = over.iter().map(|r| (r["rowId"].as_i64().unwrap(), format!("{}<{}", r["id"].as_str().unwrap(), r["by"][0]["id"].as_str().unwrap()))).collect();
        over_got.sort();
        let over_got = over_got.into_iter().map(|(_, s)| s).collect::<Vec<_>>().join(",");
        assert_eq!((project, eff_got.as_str(), over_got.as_str()), (project, eff_want, over_want));
    }

    // Areas interleaved in the index: each area file is its own source, so the store's old order (source, then
    // ord) is not index order. Given in that order, resolve still answers in index order, as resolveFor does
    // (run on this index by hand: "g1,pa,pb,c1" and "g2<pb,g3<pa").
    let on = |rule: &str| json!({ "rule": rule, "override": true, "reason": "r", "setAt": "2026-12-25" });
    let entry = |ord: i64, id: &str, tier: &str, area: &str, source: i64, projects: &[&str], overrides: Vec<Value>| rule_edit::Live {
        row_id: ord, id: id.into(), title: String::new(), area: area.into(), tier: tier.into(), projects: projects.iter().map(|s| s.to_string()).collect(),
        opted_out: Vec::new(), value: json!({ "overrides": overrides }), body_sha: None, withheld: false, source_id: Some(source), ord, edited: None,
    };
    let index = vec![
        entry(0, "g1", "global", "a", 1, &[], vec![]),
        entry(1, "pa", "project", "b", 2, &["p1"], vec![on("g3")]),
        entry(2, "g2", "global", "b", 2, &[], vec![]),
        entry(3, "g3", "global", "a", 1, &[], vec![]),
        entry(4, "pb", "project", "a", 1, &["p1"], vec![on("g2"), on("g3")]),
        entry(5, "c1", "common", "b", 2, &[], vec![]),
    ];
    let mut by_source: Vec<&rule_edit::Live> = index.iter().collect();
    by_source.sort_by_key(|r| (r.source_id, r.ord));
    let by_source: Vec<rule_edit::Live> = by_source.into_iter().cloned().collect();
    assert_eq!(by_source.iter().map(|r| r.id.as_str()).collect::<Vec<_>>(), ["g1", "g3", "pb", "pa", "g2", "c1"]);
    for given in [&index, &by_source] {
        let (eff, over, _) = rule_edit::resolve(given, "p1");
        let eff = eff.iter().map(|r| r["id"].as_str().unwrap()).collect::<Vec<_>>().join(",");
        let over = over.iter().map(|r| format!("{}<{}", r["id"].as_str().unwrap(), r["by"][0]["id"].as_str().unwrap())).collect::<Vec<_>>().join(",");
        assert_eq!((eff.as_str(), over.as_str()), ("g1,pa,pb,c1", "g2<pb,g3<pa"));
    }

    // An override that is on without a reason or a real setAt date is one validateRules rejects: it is not
    // applied, the global rule stays, and a note says why.
    for bad in [json!({ "rule": "g1", "override": true, "setAt": "2026-12-25" }), json!({ "rule": "g1", "override": true, "reason": " ", "setAt": "2026-12-25" }),
                json!({ "rule": "g1", "override": true, "reason": "r" }), json!({ "rule": "g1", "override": true, "reason": "r", "setAt": "2026-02-30" })] {
        let all = vec![entry(0, "g1", "global", "a", 1, &[], vec![]), entry(1, "pa", "project", "a", 1, &["p1"], vec![bad.clone()])];
        let (eff, over, notes) = rule_edit::resolve(&all, "p1");
        assert_eq!((eff.len(), over.len()), (2, 0), "{bad}");
        assert!(notes[0]["note"].as_str().unwrap().contains("rules component rejects"), "{notes:?}");
    }
}

/// Export writes no file through a symbolic link inside the worktree.
#[test]
fn export_refuses_symbolic_links() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("wt");
    std::fs::create_dir_all(root.join("rules/alpha")).unwrap();
    std::fs::create_dir_all(tmp.path().join("elsewhere")).unwrap();
    std::fs::write(root.join("rules/rules.json"), "[]").unwrap();
    assert!(export::refuse_links(&root, &["rules/rules.json".into(), "rules/alpha/RULES.md".into(), "rules/new/RULES.md".into()]).is_ok());
    std::os::unix::fs::symlink(tmp.path().join("elsewhere/RULES.md"), root.join("rules/alpha/RULES.md")).unwrap();
    let e = export::refuse_links(&root, &["rules/rules.json".into(), "rules/alpha/RULES.md".into()]).unwrap_err().to_string();
    assert!(e.contains("rules/alpha/RULES.md is a symbolic link"), "{e}");
    std::fs::remove_file(root.join("rules/alpha/RULES.md")).unwrap();
    std::fs::remove_dir(root.join("rules/alpha")).unwrap();
    std::os::unix::fs::symlink(tmp.path().join("elsewhere"), root.join("rules/alpha")).unwrap();
    let e = export::refuse_links(&root, &["rules/alpha/RULES.md".into()]).unwrap_err().to_string();
    assert!(e.contains("rules/alpha is a symbolic link"), "{e}");
    assert!(export::refuse_links(&root, &["../outside".into()]).is_err());
    assert!(!tmp.path().join("elsewhere/RULES.md").exists());
}
