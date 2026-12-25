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
