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

## Delivering rules (described, not built)

Delivery into a project writes `vendor/rules/<area>/RULES.md` in that project, holding only the rules that apply to it by `tier`, `projects` and `optedOut`. The tiers, as `shared-components/rules` defines them:

- `global`: every project receives it.
- `common`: every project receives it by default; a project in `optedOut` does not.
- `project`: only the projects in `projects` receive it.

Each file written is recorded with its SHA-256 in the project's `shared-components.json`, the same record the instructions component uses.

- A project's own `AGENTS.md` wins over a shared rule. The rules folder's README says a `global` rule overrides a project's own instruction files, so the two need reconciling before delivery is built.
- Cloud sessions read only the project, so delivery must write into the project.
- `globs` (a project rule that applies only to some files) and `userLevel` (the user level receives a project rule too) are kept in the store; how delivery uses them is not decided here.

## Decisions

- 2026-12-25: rule text lives in `shared-components/rules`, one folder per area with its own `RULES.md`, indexed by `rules/rules.json`. It replaces the tree's `rules/` and `shared-components/instructions/main/rules` as the source of rule text. Until `sc-rules/work` is merged the store reads the worktree, and says so.
- 2026-12-25: the store owns rule text. Rules are imported with full bodies, keyed by rule id, with revisions. `rule_text_owner` is now `rules` (the default) or `tree` (the old behaviour, kept for parity during the switch); the old `store` value is gone.
- 2026-12-25: parity compares the store's rules with the tree's rule files. A rule whose tree file is still the one the merge recorded is `merged`, not `changed`.
- 2026-12-25: delivery writes `vendor/rules/<area>/RULES.md` into each project and records each file with its SHA-256 in `shared-components.json`. A project's `AGENTS.md` wins over a shared rule. Cloud sessions read only the project. Described, not built.

## What stays out of the public repository

- The store, renders and parity folders: all under `data_dir()`, never in the repository, never in a fixture.
- Real names (projects, rules, rule ids and areas, skills, hooks, agents, models, servers), rule text, permission entries, hook bodies, paths of private projects, credential names and values. Docs give counts and kind names only, as here.
- Tests build an invented tree in `tempfile`: a `stratarc.toml` with two runtimes, one rule, one hook and its registration, a `permissions.json` with made-up entries, a `components.json` with one MCP server whose env holds a made-up token-shaped literal, and a two-row matrix. They assert: a second import writes zero revisions; the `frame` render equals the fixture byte for byte apart from the withheld credential; the literal appears nowhere in the database file; the tree's rule files are kept as a hash, never a body; the folder is 0700 and the database, `-wal` and `-shm` are 0600; one edit to the fixture gives exactly one `changed` difference. Level 2 is not run in tests.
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

Try them without the app:

```
cargo build -p bolt-core --bin boltctl
./target/debug/boltctl configstore.import '{"confirm":true}'
./target/debug/boltctl configstore.parity '{"confirm":true}'
BOLT_DATA_DIR=$(mktemp -d) BOLT_CONFIG_SOURCE=<fixture> ./target/debug/boltctl configstore.status
```
