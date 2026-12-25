# The configuration store

MacBolt 2 is to manage the agent runtime configuration itself: runtime options, hooks, permissions, components, models, enforcement and governance, and delivery. Today that configuration lives in the agent-runtime-config source tree, and the `stratarc` engine renders it into each runtime. This design adds a store that MacBolt owns. The tree is imported into the store, the store is rendered back into the same files, and the two are compared. **Delivery does not switch in this work.** The configuration screens keep editing the tree, and `config.syncRun` keeps running `stratarc` against the tree.

Status: import, render, level 1 parity, the rules import and comparison, and the rule text switch are built (see Commands); level 2 has been tried once, on a scratch copy of the tree. Delivery from the store is not built.

## What the tree holds (counts on 2026-12-25)

Counts only. Names, rule text, permission entries and paths stay out of this repository.

| Kind | Where in the tree | Count |
| --- | --- | --- |
| Runtimes | `stratarc.toml` `[runtimes.*]` | 9 declared, 8 enabled; 3 source adapters in `adapters/` |
| Engine settings | `stratarc.toml`, `project.json` | 3 tables plus top-level keys; 11 keys in `project.json` |
| Rules (text) | `rules/*.md` | 11 |
| Rules (shared-components) | `shared-components/rules`: `rules.json`, one `<area>/RULES.md` per area | 13 rules in 7 areas (tiers: 6 global, 6 common, 1 project); 11 merged from the tree's rule files, 2 new |
| Rule tiers | `rules/tiers.json`, `rules/retired.json` | 3 tiers (4, 6 and 1 rules), 35 retired names |
| Hooks | `hooks/*.sh`, `hooks/hooks.json` | 14 scripts, 14 tests, 14 registrations over 4 events |
| Hook settings | 2 folders under `hooks/` | 2 TOML files (guard rules), 1 calibration file for 8 runtimes |
| Permissions | `permissions.json` | 16 keys: allow 17, deny 89, ask 0, 5 extra folders, 8 runtime folders, 4 objects |
| Components | `components.json` | settings for 4 runtimes; 27 MCP servers (14 hosted), 30 plugins, 8 foreign hooks, 23 third-party skill sets, 33 dependencies |
| Credential candidates | MCP `env` entries | 6: 1 reference, 5 plain values (the detector decides which, if any, are secrets) |
| Models | `models/*.json` | 4 provider files and an index of 23 models and 38 aliases |
| Skills | `skills/<name>/` | 87 folders, 938 files |
| Agents, commands | `agents/`, `commands/` | 3 agents, 0 commands |
| Delivery matrix | `projects/roots/control-plane.md` | 20 sections, 19 with tables; option rows: skills 87, rules 11, hooks 14 (5 event sections empty), MCP 10, plugins 4, runtimes 8, agents 3, project-local 6, instruction file 1; 26 columns per option table (27 for rules), 5 in the projects table |
| Projects | four sources | 37 folders in `projects/roots/`, 40 in `projects/registry.json`, 39 in `remotes.json`, 30 rows in the matrix |
| Project files | `projects/roots/<p>/` | 223 files: 36 briefs, 30 instruction files, 7 rule files, 89 skill files (43 skills), 19 agents, 6 commands, 25 tool settings (TOML, two tools), 3 MCP, 3 surface, 2 hook, 1 script, 1 runtime file, 1 design note |
| Governance | `workbench/review-policy/`, waiver files | review defaults (11 gates, 3 outcomes, 8 escalations), 2 schemas, 1 example; 5 drift waivers, 0 review waivers, 7 public targets |
| Enforcement | `.pre-commit-config.yaml`, `ci/` | pre-commit config; `ci/` holds 21 tracked files: managed settings, 2 exemption lists, and checks (code) |
| Templates | `templates/project/` | 313 files |

## Ownership, and the one switch

MacBolt owns, and the store keeps the full content of: runtimes and engine settings, hooks (scripts, registrations, settings), permissions, components, credentials (as references), models, skills, agents, commands, source adapters, the delivery matrix and project list, per-project settings files, enforcement, governance and templates.

**Rule text** comes from `shared-components/rules` (decided 2026-12-25; see Decisions): one folder per area, each with its own `RULES.md`, indexed by `rules/rules.json`, an array of `{id, title, area, tier, projects?, optedOut?, globs?, userLevel?, path, anchor, sources: [{repo, path, sha256}]}`. It replaces the tree's `rules/` and `shared-components/instructions/main/rules` as the source of rule text. The store owns it: each rule is a `rules` row keyed by its id, with its `RULES.md` section as a blob, so an edited section is an `update` revision like any other row.

The tree's own texts (its rule files, the per-project instruction files, briefs and rule files) and the instruction documents in `shared-components/instructions` are still kept as a reference (origin root, relative path), a SHA-256 and a size, never the body: `texts.body_sha` is null, render reads the body from its origin and checks the hash, and a mismatch is a parity difference (`text-moved`), never a silent copy. `text_body` is the one reader of those; `rules::body` is the one reader of the store's own rule text.

The switch is one row: `meta.rule_text_owner`.

- `rules` (the default): rule text is shared-components/rules, as the store holds it.
- `tree`: the old behaviour, kept for parity during the switch: rule text is the tree's rule files. The rules are still imported, for the comparison.
- A version 1 store held `tree` as its default (nothing could set it then) or `store` (tests only; that value is gone); opening it as version 2 sets `rules`.
- `configstore.ruleTextOwner {owner, confirm}` sets it, with a revision of `meta` (actor `macbolt`). It is a destructive guard, and it refuses an owner the store holds no text from (`rules` before rules were imported, `tree` before the tree was). Delivery does not read the store yet, so no runtime receives anything different either way.

**Where the rules are found**, in order, as `updates.rs` finds component-updates: the `sharedComponentsRoot` setting (its `rules/rules.json`), `~/projects/shared-components/rules`, then the unmerged worktree `~/projects/shared-components.worktrees/sc-rules/rules`. `configstore.status` says which (`rules.via`: `setting`, `checkout` or `worktree`; `env` for `BOLT_RULES_SOURCE`, which tests and scratch runs use) with a note while it is the worktree. When none has them, rules are reported unavailable with the fix "merge sc-rules/work in shared-components", and an import leaves the store's rules, their sources and `retired.json` as they are rather than deleting the text the store owns.

The root `AGENTS.md` is derived (stratarc builds it from the rules and tiers). It is recorded with its hash, marked `derived`, and never rendered.

## Storage engine

SQLite through `rusqlite` with the `bundled` feature (`cargo add rusqlite --features bundled`; 0.44 at writing).

- One file, transactions: an import is all or nothing, and a revision is written in the same transaction as its change.
- Revisions, provenance and parity are queries. The JSON1 functions read stored documents in place.
- `bundled` compiles a pinned SQLite into the binary, so the app does not depend on the macOS system library's version or build options. The cost is a C build step and about 1 MB.
- Not JSON files in `data_dir()` (as `views.json` is): no transactions, and history would be hand-rolled. Not an embedded key-value store: no SQL, and nothing can inspect it from outside. Not a server: MacBolt is one operator on one Mac.

Location: `data_dir()/config-store/` (`~/Library/Application Support/MacBolt/config-store/`), folder 0700. `store.sqlite3` and its `-wal` and `-shm` sidecars are 0600: create the empty file at 0600 before the first open (make `util::write_new` public, or add a helper beside `util::write_private`), run `PRAGMA journal_mode=WAL`, then check and fix the sidecar modes. `renders/<id>/` and `parity/<id>/` sit beside it, 0700. `BOLT_DATA_DIR` moves all of it for tests. Nothing goes in the repository.

## Schema

Every kind table has the same provenance columns:

```
id INTEGER PRIMARY KEY,
scope TEXT NOT NULL,                                  -- "global" or a project id
key TEXT NOT NULL,                                    -- natural key, never a position: a hook
                                                      -- registration is event + command
-- UNIQUE (scope, key)
source_id INTEGER REFERENCES sources(id),             -- the file it came from
pointer TEXT,                                         -- JSON pointer, TOML path or matrix line
sha256 TEXT NOT NULL,                                 -- of this row's canonical JSON
ord INTEGER NOT NULL,                                 -- order in the source, for render
extra_json TEXT,                                      -- fields the mapper did not know, kept as is
imported_at TEXT, updated_at TEXT, deleted_at TEXT    -- soft delete
```

Bookkeeping:

- `meta(key PRIMARY KEY, value)`: `schema_version`, `rule_text_owner`, `created_at`.
- `imports(id, started_at, finished_at, source_root, source_head, dirty_paths, engine_version, counts_json, unmapped_json, status)`.
- `sources(id, origin, path, kind, sha256, size, exec, frame_sha, last_import_id)`. `origin` is `tree`, `instructions` or `rules` (`rules.json`, `retired.json` and each area's `RULES.md`, kept whole). `frame_sha` points at the file's bytes in `blobs` with any credential value replaced by its reference; see Render.
- `blobs(sha256 PRIMARY KEY, size, body BLOB)`: content-addressed bodies.
- `revisions(id, at, import_id, actor, table_name, row_key, op, before_json, after_json, reason)`. `op` is `insert`, `update` or `delete`; `actor` is `import` for now and `macbolt` once the screens write.
- `unmapped(import_id, location, count, reason)`.

Kind tables:

| Table | Rows from |
| --- | --- |
| `runtimes(name, enabled, target, adapter, adapter_source_id)` | `stratarc.toml`, `adapters/` |
| `engine_settings(section, name, value_json)` | `stratarc.toml`, `project.json` |
| `scopes(id, name, status, origin, in_matrix, in_registry, in_remotes, has_folder, registry_state)` | the four project sources, kept side by side |
| `options(section, kind, name, tier, source_path)` and `deliveries(option_id, scope_id, on)` | the matrix |
| `permission_settings(name, value_json)` and `permission_entries(list, value, ord)` | `permissions.json` |
| `hooks(name, script_blob, test_blob)` and `hook_registrations(event, matcher, type, command, timeout)` | `hooks/` |
| `components(kind, name, owner, wanted, runtimes_json, spec_json)` and `runtime_settings(runtime, name, value_json)` | `components.json` |
| `credentials(id, name, form, reference, table_name, row_key, pointer, flagged, reason)` | any value field |
| `models(id, provider, spec_json)` and `model_aliases(alias, model_ids_json)` | `models/` |
| `bundles(kind, scope, name)` and `bundle_files(bundle_id, rel_path, blob_sha, exec)` | skills, agents, commands, adapters, templates |
| `texts(kind, scope, origin, path, sha256, size, body_sha)` | the tree's texts and the instruction documents, by reference (`body_sha` is null) |
| `rules(title, area, tier, projects_json, opted_out_json, globs_json, user_level, path, anchor, body_sha, size, withheld)` | `shared-components/rules`: key the rule id, `value_json` its `rules.json` entry (with its sources), `pointer` `#<anchor>`, the body a blob (schema version 2) |
| `policies(kind, scope, format, parsed_json, frame_source_id)` | review policy, waivers, public targets, guard rules, calibration, pre-commit, managed settings, exemption lists, rule tiers |
| `project_files(scope, rel_path, kind, parsed_json)` | other per-project settings files |

`policies` and `project_files` hold the parsed document; field-level tables come when a screen edits them.

**Credentials.** A value field holds a value or a reference: `${NAME}` or `$NAME` (environment), `secret://...` (the stratarc form), or `keychain:<service>/<account>`. Plain values that are not secrets stay in the row's `spec_json`; only references and flagged literals get a `credentials` row. When the import meets a literal that `files::looks_secret` matches (the same detector the config screens use), it stores the reference `secret://macbolt/<credential id>`, sets `flagged = 1` with a reason, and the import report lists the location (table, key, pointer), never the value. Every stored blob passes the same check. A script that matches (a hook that scans for secrets will) is kept as a hash only and listed as withheld, until the operator marks it "reviewed, not a secret" (`config.store.release`). The mark holds that file's hash, so a changed file is checked again.

## Import

`config.store.import`: read-only on the tree, idempotent, one transaction.

1. Read the file list from git (`git ls-files -z`, `git rev-parse HEAD`, `git status --porcelain=v1 -z`), always with `GIT_OPTIONAL_LOCKS=0` so git writes nothing. Record the head and the dirty paths. Content is read from the working tree, as stratarc reads it.
2. Keep only allowlisted paths: the files in the table above. Everything else becomes an `unmapped` row counted by top folder, with a reason: the workbench (666 tracked files, a web app and notes), `docs/` (82), `scripts/` (13), `scaffolding/` (14), the root plans and readme, and the `ci/` check code (referenced by hash). Untracked and ignored files, including `local/`, are never read.
3. Map each file to rows. Fields the mapper does not know go to `extra_json` and are reported. Cross-source mismatches are report categories, not errors: projects missing from one of the four lists, matrix options with no source file, and components with no matrix row (27 MCP servers against 10 rows, 30 plugins against 4).
4. Upsert by `key`. A row whose `sha256` is unchanged is not touched, and its `imported_at` stays. A changed row gets an `update` revision, a new one `insert`, and a row no longer in the source is soft-deleted with a `delete` revision. A second import of the same tree writes zero revisions.
5. Rules: read `rules.json`, `retired.json` (a `policies` row, key `rules:retired.json`) and each area's `RULES.md`. A rule's body is its section: from the `## ` heading whose anchor (the slug `@shared-components/rules` makes: lower case, `a-z`, digits, spaces and dashes, each space a dash) is the rule's `anchor`, to the next heading of level 1 or 2, outside code fences. Its `###` parts belong to it. A body passes the same credential check as every blob; one that fails is kept as `withheld` with no text. An index entry with no id, area, path or anchor, a path out of the folder, or a repeated id is left out with a note. An index with no usable entry, or an area file that cannot be read, makes the import leave the store's rules as they are, as when the folder is not found.
6. Answer: `{importId, sourceHead, dirty, added, changed, unchanged, removed, byKind, unmapped, credentials: {total, references, flagged}, rules: {via, rules, areas, withheld, noText}}`.

It never runs `stratarc`, the hooks or the tree's scripts. It writes only `data_dir()/config-store/`.

## Render

`config.store.render` writes the store as the files stratarc reads into `renders/<id>/`, never into the tree. It has two modes, and parity uses both:

- `frame`: each file from its frame blob, byte for byte, credentials as references, the tree's texts read where they live and checked by hash. This proves the import kept everything.
- `rows`: each structured file regenerated from the kind tables alone (JSON with 2-space indent, the source key order from `ord` and a final newline; matrix tables rebuilt into the frame's prose). This proves the rows are enough to cut over on.

TOML, YAML and the matrix's prose keep their comments only through the frame. In `rows` mode they are compared parsed, not byte for byte.

## Parity

`config.store.parity` renders and compares. Every difference has `{scope, runtime?, kind, path, pointer?, class, detail}`, and the answer groups counts by scope, runtime and kind.

Classes: `same`, `format` (parsed equal, bytes differ), `changed`, `missing` (in the tree, not the render), `extra` (in the render, not the tree), `withheld` (a flagged credential or script; expected), `text-moved` (rule text hash changed since import), `tree-moved` (the head or a dirty file changed since import: import again first).

**Level 1, files (required).** Render both modes, then compare each with the allowlisted tree files. `frame` must be all `same` apart from `withheld`. `rows` may also show `format`. The matrix is compared through `matrix::snapshot`, so its prose does not count.

**Level 2, engine (optional; it needs `Engine::find`, Python 3.11 or newer).** stratarc has no render or plan command. Its non-writing modes are `diff`, `check` and `sync --diff`/`--dry-run`, and they compare against runtime folders. So level 2 runs the engine only inside `parity/<id>/`:

1. Copy every tracked file of the tree (not only the allowlist: the engine validates the whole root) to `A/root`, as a plain copy (no `git worktree`, no `stash`). Copy them again to `B/root` and overlay the `rows` render on it.
2. Make one `home/`, with every enabled runtime's target folder (stratarc only reaches target folders that exist), and an empty `projects/`.
3. For each side, run `<engine> --root X/root --home <home> diff` with `HOME`, `STRATARC_HOME` and `STRATARC_PROJECTS_DIR` set to the scratch folders, and `PYTHONDONTWRITEBYTECODE=1`. `projects_root` in `stratarc.toml` expands `~` from `HOME`, and the engine starts runtime programs to read their versions, which write state under `HOME`. So `HOME` must be redirected too.
4. Compare the two outputs line by line. Each section is headed `sync: <runtime> (<target>) would:` or `projects: <project> would:`, so each difference has its runtime or project and the path.

Checked once on a scratchpad copy of the real tree (2026-12-25): validation passed without a `.git` folder, exit 0, every runtime and 24 project sections listed, the copy's files byte-identical afterwards, and only a runtime program's lock file was written, under the scratch home.

**Rules comparison.** Each run also compares every rule's body in the store with the tree's `rules/<id>.md` (the path its `agent-runtime-config` source names). It is reported apart from the file totals, as `rules: {totals, items, clean, moved}`:

- `same`: equal bytes.
- `merged`: they differ, and the tree's file still has the SHA-256 that `rules.json` records for it. The merge changed the text, which is expected; the item carries the sources and their hashes.
- `changed`: they differ, and the tree's file is not the one recorded. It changed after the merge, or no tree source was recorded.
- `store-only`: a rule the tree has no file for.
- `tree-only`: a tree rule file no rule names. One listed in `retired.json` says so.
- `withheld`: the store keeps no text for it.

The rules are clean when nothing is `changed` and no tree file is unaccounted for. `moved` counts the area files and the index that changed since the import. `configstore.diff {run, mode: "rules", path: <id>}` shows the tree's file beside the store's text.

`diff` compares the paths and actions, not the bytes; level 1 covers the bytes. A write run (`sync`) into two scratch homes would compare the rendered bytes as well, but it also rewrites `AGENTS.md` in its root, and its project layout has not been checked. It is not part of this work. If it is added later, its first test is a hash of the real tree, the real runtime folders and the projects folder before and after.

## Cutover plan (not executed)

1. **Store** (this work): import, render, parity, revisions. Read-only on the tree. The status shows on the Configuration screen.
2. **Shadow**: after every tree write the existing screens make (`config.save`, `config.toggle`, `config.create`, `config.agentFile.save`, `drift.resolve`), import again and run level 1. Exit check: 14 days and every import clean (no `changed`, `missing` or `extra`), and a level 2 run with no differences.
3. **Store edits**: the screens write to the store, with a revision per change. "Write to the source tree" renders into the tree behind a destructive preview that shows the diff. Commits in the tree stay the operator's.
4. **Delivery**: `config.syncRun` runs stratarc with `--root` set to a full root: a copy of the tree's tracked files with a fresh render laid over it. Checks before it is offered: flagged credentials resolved (each a reference that exists in the environment or Keychain); level 1 and level 2 clean; `stratarc validate` passes on the render; `stratarc check` from the render and from the tree report the same thing against the real home; a store snapshot (SQLite backup API) taken; Kevin's approval. Rollback is pointing `--root` back at the tree.
5. **Rule text**: decided 2026-12-25 for shared-components/rules, which the switch now names by default. What is left is delivering it (below), checked against what the tree's rule files deliver today; `tree` stays available until that check is clean.
6. The tree becomes an export of the store, or is retired.

## Editing rules

The store owns rule text, so a rule is written or edited in MacBolt (Configuration → Store → Rules, "New project rule" or a rule's "Edit") and kept in the store; shared-components/rules changes only when the rules are exported. `rule_edit.rs`, `related.rs` and `export.rs` in `domains/configstore/` hold it.

**Precedence.** A global rule wins by default, and so does a common rule for every project that has not opted out. A project rule replaces one for its own projects only when it says so: its `overrides` (the shape `@shared-components/rules` 0.2.0 gives a project rule and its `validateRules` checks) is a list of `{rule, override, reason, setAt}`, where `rule` names a global or common rule, `override` is the setting, `reason` says why (required) and `setAt` is the date, `YYYY-MM-DD`, the entry was added or its setting flipped. While `override` is true, that rule stops applying to the project rule's projects that it would otherwise reach; while it is false, the rule is named but both apply. `configstore.rules.effective {project}` resolves a project as the component's `resolveFor` does: the rules that reach it by tier, `projects` and `optedOut`, less each global or common rule named by an active override of a project rule that reaches the same project. Both lists are in index order (`ord`: rules.json's order, a new rule at the end), not grouped by area file, and where two project rules override one rule the first in index order is `by`. An override that names a rule the store does not hold, or one that is not global or common, overrides nothing and is listed as a note; so is one that is on without a reason or a real `setAt` date, which `validateRules` rejects: it is not applied, and the rule it names stays (fail closed). The Store tab shows the result per project, with each overridden rule beside the rule that overrides it.

**Saving.** `configstore.rules.save {rule: {id, title, area, tier, projects?, body, overrides?}, answers?, checkId?, checkSkipped?, reason?, create?, confirm?}` is a guarded change; it is destructive when it edits a rule or an override is on. The preview names exactly which global and common rules stop applying to which projects, and says when the save changes a rule's tier. It refuses an id that is already a rule when `create` is true (the screen's "New project rule" sends it, so a new rule never overwrites an existing one), an id the rules folder's tests would refuse (lower case words joined by dashes), an area the rules do not already have, `projects` on a rule that is not a project rule, an override on a rule that is not a project rule, an override whose target is not a global or common rule of the store, an override with no reason, a rule selected twice, and `override: true` with no rule selected. `body` is the text under the heading; the section is written as `## <title>`, a blank line, the `Tier:` line (kept as it was when the tier, projects and overrides did not change, else written from them, naming every project and each rule replaced), a blank line and the text. The text passes the same credential check as every blob. The row gets a revision with actor `macbolt` and is marked edited (`extra_json.edit`, with the answers given to the related check). An import keeps an edited rule, new or changed, until shared-components/rules holds it as saved (the same entry and the same text), then takes the row over and the mark goes; its answer counts them as `rules.keptEdits`.

**The related check.** Before a save the screen runs `configstore.rules.related {rule}`, which lists other rules that relate to the one being written and that the person did not select: `overlap`, `conflict`, `needs-override`, `duplicate` or `depends`, each with a reason and a confidence from 0 to 1. Two parts, marked apart (`from`):

- `precheck`, which runs without a model, so the screen always shows something: the same title, the same tool or path named in both (in backticks or as a path), shared key terms, the same area. Its answer is in the preview too.
- `llm`, a semantic check by the person's own Claude Code CLI: `claude -p --output-format json --json-schema <schema> --tools "" --strict-mcp-config --disable-slash-commands --no-session-persistence --setting-sources "" --safe-mode`, with the prompt on standard input, run in the store's own `related/` folder with a 120 second limit. The CLI is `BOLT_CLAUDE_BIN`, else `claude` on the search path (tests use only `BOLT_CLAUDE_BIN`, pointing at a fixture script). It sends the rule (its id, title, area, tier, projects and text) and the ids, titles, areas, tiers and text of the other rules (a withheld rule by title only; a text over 6,000 characters cut), which the preview says, with the number of rules sent and how many by title only. Only a rule this one overrides with the switch on is left out; one named with the switch off still applies, so it is sent. Before anything is sent, the rule's title and text pass the same credential check a save makes, and so does everything of the rule the prompt carries (its id, area and projects, which the check does not validate as a save does); if it trips, the check refuses and nothing goes to the CLI. `--setting-sources ""` keeps the CLI from reading any user, project or local settings file, so the person's hooks, permissions, plugins and settings env do not load; tried once against Claude Code 2.1.358 with an empty rule list, it answered `{"related":[]}` signed in with OAuth, with no skills, no MCP servers and only its built-in plugins. `--safe-mode` (the CLI's help: it starts "with all customizations (CLAUDE.md, skills, installed plugins, hooks, MCP servers, ...) disabled", auth working normally) keeps CLAUDE.md files out; tried once with these exact flags, from a folder holding a CLAUDE.md that asked for an extra item, it answered `{"related":[]}` signed in with OAuth and did not follow that file. Whether it reads its auto-memory folder was not seen, and the preview says so. The answer is read from `structured_output`, or from `result` as JSON; an item naming a rule that was not sent, or a relation not in the list, is dropped and counted. Its states are `ok`, `missing` (no CLI), `signed-out`, `timeout`, `invalid` (no list the schema asks for) and `failed`; any state but `ok` leaves the pre-check alone on the screen.

The sheet shows each related rule with "Override it" (offered for a global or common rule: it selects it and turns the setting on), "Keep both" and "Edit my rule". Saving is allowed only when every `conflict` and `needs-override` from the semantic check is answered "Override it" or "Keep both"; a change to the rule after the check makes the check stale, and it runs again. "Override it" selects the rule with the switch on and an empty reason (the check's words are only the placeholder: the person types why); answering otherwise afterwards puts the entry back as it was at the check, so an entry it added goes and one saved off is off again.

`configstore.rules.save` enforces the check itself. Each confirmed run of `configstore.rules.related` is recorded in the store's `rule_checks` table (made when first needed; the last 100 kept) with a `checkId`, a hash of what it read (id, title, area, tier, projects, text, and each override as rule and setting; reasons are never sent, so they are not part of it), the CLI's state, every rule it named and those it named as a conflict or needs-override. A save that changes any of those (a new rule included; a reason alone does not) must give that `checkId`: the draft must match it, its overrides may differ only by turning on a rule the check named and that is answered `override`, and each conflict and needs-override must be answered `override` (with that override on) or `keep`. When the CLI could not be asked (`missing`, `timeout`, `signed-out`) the save must also say `checkSkipped: true` with a `reason`, which the revision records; a check that `failed` or was `invalid` is run again. A check is used by one save. The screen sends all of this. Each selected rule keeps its own setting: the switch turns on the rules checked under it, and an entry saved with its setting off stays off when the rule is edited, until it is checked again. A rule's screen shows its overrides (the rule named, the setting, the projects where it stops applying, why, when it was set), the project rules that override it, and "Check related rules" to run the check again.

**Export.** `configstore.rules.export {ids?, confirm?}` (destructive guard) writes the rules edited in MacBolt (or those named) into a new branch of the repository the rules folder is in, in a new worktree beside the others: branch `sc-rules-edit/<date>-<n>`, folder `<repo>.worktrees/sc-rules-edit-<date>-<n>`, from the commit the rules folder is on (uncommitted changes there are not carried, and the preview says so). Each rule's section of its area's `RULES.md` is replaced in place (a new rule is added at the end of its area; a rule that moved area leaves the old one), the rest of each file byte for byte as it was, and its `rules.json` entry is written as the store holds it. The preview lists the files. The rules folder's tests (`node --test test/*.test.mjs`) run in the worktree; only when they pass is the change committed there. Nothing is pushed, and the checkout the rules are read from is not written. Before any file is written, each target path and every folder on the way to it inside the worktree is checked with `symlink_metadata`: if one is a symbolic link the export writes nothing and says so (the new worktree stays, with no change). The rules folder's tests require each rule to name a source, so a new rule made in MacBolt (which has none) fails them and is not committed: the answer says so and leaves the change in the worktree.

## Delivering rules (described, not built)

Delivery into a project writes `vendor/rules/<area>/RULES.md` in that project, holding only the rules that apply to it by `tier`, `projects` and `optedOut`. The tiers, as `shared-components/rules` defines them:

- `global`: every project receives it.
- `common`: every project receives it by default; a project in `optedOut` does not.
- `project`: only the projects in `projects` receive it.

Each file written is recorded with its SHA-256 in the project's `shared-components.json`, the same record the instructions component uses.

- A project's own `AGENTS.md` wins over a shared rule. The rules folder's README says a `global` rule overrides a project's own instruction files, so the two need reconciling before delivery is built. Between shared rules the order is decided (see Editing rules): a global rule wins unless a project rule overrides it with the setting on. The component's `resolveFor` (0.2.0) also says a project's own instruction files never skip a rule, only an override does, which contradicts the decision that a project's `AGENTS.md` wins: it needs settling before delivery is built.
- Delivery writes the rules `configstore.rules.effective` gives for the project, so an overridden rule is left out of that project's files.
- Cloud sessions read only the project, so delivery must write into the project.
- `globs` (a project rule that applies only to some files) and `userLevel` (the user level receives a project rule too) are kept in the store; how delivery uses them is not decided here.

## Decisions

- 2026-12-25: rule text lives in `shared-components/rules`, one folder per area with its own `RULES.md`, indexed by `rules/rules.json`. It replaces the tree's `rules/` and `shared-components/instructions/main/rules` as the source of rule text. Until `sc-rules/work` is merged the store reads the worktree, and says so.
- 2026-12-25: the store owns rule text. Rules are imported with full bodies, keyed by rule id, with revisions. `rule_text_owner` is now `rules` (the default) or `tree` (the old behaviour, kept for parity during the switch); the old `store` value is gone.
- 2026-12-25: parity compares the store's rules with the tree's rule files. A rule whose tree file is still the one the merge recorded is `merged`, not `changed`.
- 2026-12-25: delivery writes `vendor/rules/<area>/RULES.md` into each project and records each file with its SHA-256 in `shared-components.json`. A project's `AGENTS.md` wins over a shared rule. Cloud sessions read only the project. Described, not built.
- 2026-12-25 (Kevin): a global rule wins by default. A project rule replaces a global rule for its projects only when it names that rule in `overrides` and its override setting is true, set in the rules manager by selecting the rule to override. When a project rule is written or edited, a semantic check by an LLM agent (the local Claude Code CLI) lists the other rules that relate to it which the person did not select, each with a reason, and the person answers each one.

## What stays out of the public repository

- The store, renders and parity folders: all under `data_dir()`, never in the repository, never in a fixture.
- Real names (projects, rules, rule ids and areas, skills, hooks, agents, models, servers), rule text, permission entries, hook bodies, paths of private projects, credential names and values. Docs give counts and kind names only, as here.
- Tests build an invented tree in `tempfile`: a `stratarc.toml` with two runtimes, one rule, one hook and its registration, a `permissions.json` with made-up entries, a `components.json` with one MCP server whose env holds a made-up token-shaped literal, and a two-row matrix. They assert: a second import writes zero revisions; the `frame` render equals the fixture byte for byte apart from the withheld credential; the literal appears nowhere in the database file; the tree's rule files are kept as a hash, never a body; the folder is 0700 and the database, `-wal` and `-shm` are 0600; one edit to the fixture gives exactly one `changed` difference. Level 2 is not run in tests.
- Rule editing tests build an invented shared-components repository (git, with a rules folder of two areas, a global, a common and a project rule, and a node test) and point `BOLT_RULES_SOURCE` at it, and `BOLT_CLAUDE_BIN` at fixture scripts (or at nothing): no test runs the real CLI. They assert the refusals of a save, the preview's rules that stop applying, the revision by `macbolt`, effective and overridden rules per project with the setting on and off, an import keeping edited rules, each state of the related check with unknown ids dropped, the overridden rule not sent and a rule named with the switch off sent (the preview's count matching what the fixture received), a rule with a credential never reaching the CLI, the save refused without a check, with a check of another draft, with unanswered conflicts or an override not answered, and without `checkSkipped` when the CLI was missing (and recording the reason when it says so), precedence in index order with areas interleaved and an override without a reason or `setAt` not applied, an export refusing a symbolic link, and an export to a new branch and worktree beside the fixture with the checkout unchanged and a local commit when the tests pass.
- Rules tests build an invented rules folder (two areas, three invented rule ids, a retired id) and point `BOLT_RULES_SOURCE` at it; the other tests set it empty, so no test reads the real rules. They assert each section is cut at its anchor, `###` parts and fenced lines kept; the `merged`, `same`, `changed`, `store-only` and `tree-only` classes; a second import writes nothing and an edited section is one `update`; an import without the folder, with an index that names no rule, or with an unreadable area file removes nothing; the switch both ways, each with a revision; and a version 1 store moving to `rules`.
- Screenshots of the store screens use the fixture tree.

## Commands

As built, the commands are named `configstore.*` (not `config.store.*`) and live in `domains/configstore.rs` and `domains/configstore/` (`rules.rs` holds the rules source, the import of rules, their comparison and their diff); `render` and `release` are not built yet. `configstore.ruleTextOwner {owner: "rules" | "tree", confirm}` is built as described under the switch. Two read-only commands serve the screen (`/config/store`): `configstore.parityLast {}` answers the newest parity check again, from `render/<id>/report.json` (0600, pruned with its render), and `configstore.diff {run, mode, path}` answers one file of that check as `{tree, store, language, note}` text, with credentials as references, a side left out when it is withheld, looks secret, is over 1 MB or is not text. The table below is the design.

All are in `config.rs` dispatch (add them to `known`) and in `config/store/{mod,schema,import,render,parity,secrets}.rs`. The migration SQL is `config/store/schema.sql`, with `include_str!`. When the tree or the engine is missing, `import`, `render` and `parity` answer `{available: false, reason, fix}`. `status` and `revisions` read only the store and work without the tree.

| Command | Arguments | Answer |
| --- | --- | --- |
| `config.store.status` | `{}` | `{available, path, schemaVersion, ruleTextOwner, lastImport: {id, at, sourceHead, dirty}, counts: {kind: n}, flaggedCredentials, unmapped, treeMoved}` |
| `config.store.import` | `{confirm?}` | guarded, not destructive (it writes MacBolt's own folder only); the import answer above |
| `config.store.render` | `{mode: "frame"\|"rows", confirm?}` | guarded; `{id, out, files, withheld}` |
| `config.store.parity` | `{engine?: bool, confirm?}` | guarded; `{id, level, summary: [{scope, runtime, kind, same, format, changed, missing, extra, withheld}], differences: [...]}` |
| `config.store.release` | `{credentialId, confirm}` | guarded; marks a withheld file or value "reviewed, not a secret" for its current hash |
| `config.store.revisions` | `{table?, key?, importId?, limit?}` | `{items: [{id, at, actor, table, key, op, reason}]}`; bodies on request by id only |
| `config.store.ruleTextOwner` | `{owner: "rules"\|"tree", confirm}` | destructive guard; refused when the store holds no text from that owner |
| `configstore.rules.save` (built) | `{rule: {id, title, area, tier, projects?, body, overrides?}, answers?, checkId?, checkSkipped?, reason?, create?, confirm?}` (a changed rule needs `checkId`) | guarded; preview adds `stopsApplying: [{rule, title, tier, projects}]` and `section`; `{done, id, rowId, stopsApplying}` |
| `configstore.rules.related` (built) | `{rule, confirm?}` | guarded, not destructive (it sends text to the local CLI); preview holds `precheck`; `{precheck, llm: {state, message, items, dropped, ms}, excluded, sent, checkId}` |
| `configstore.rules.export` (built) | `{ids?, confirm?}` | destructive guard; preview `{files, branch, path, rules}`; `{done, ok, branch, path, files, commit, tests: {ran, ok, command, output}, pushed: false}` |
| `configstore.rules.effective` (built) | `{project?}` | `{projects}`; with a project `{project, known, effective, overridden: [{..., by}], notes}` |

Try them without the app:

```
cargo build -p bolt-core --bin boltctl
./target/debug/boltctl configstore.import '{"confirm":true}'
./target/debug/boltctl configstore.parity '{"confirm":true}'
BOLT_DATA_DIR=$(mktemp -d) BOLT_CONFIG_SOURCE=<fixture> ./target/debug/boltctl configstore.status
```
