-- The configuration store, schema version 2 (2 added `rules`). See docs/config-store.md.
-- Every kind table has the same provenance columns; `value_json` is the node the row was mapped from (at
-- `pointer` in its source file, credentials already replaced by references), which the `rows` render
-- reassembles. `documents` keeps what a structured file holds besides its mapped rows.

CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);

CREATE TABLE IF NOT EXISTS imports (
  id INTEGER PRIMARY KEY, started_at TEXT NOT NULL, finished_at TEXT, source_root TEXT, source_head TEXT,
  dirty_paths TEXT, engine_version TEXT, counts_json TEXT, unmapped_json TEXT, status TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sources (
  id INTEGER PRIMARY KEY, origin TEXT NOT NULL, path TEXT NOT NULL, kind TEXT NOT NULL, scope TEXT NOT NULL,
  format TEXT NOT NULL, sha256 TEXT NOT NULL, size INTEGER NOT NULL, exec INTEGER NOT NULL DEFAULT 0,
  frame_sha TEXT, withheld INTEGER NOT NULL DEFAULT 0, last_import_id INTEGER, deleted_at TEXT,
  UNIQUE (origin, path)
);

CREATE TABLE IF NOT EXISTS blobs (sha256 TEXT PRIMARY KEY, size INTEGER NOT NULL, body BLOB NOT NULL);

CREATE TABLE IF NOT EXISTS revisions (
  id INTEGER PRIMARY KEY, at TEXT NOT NULL, import_id INTEGER, actor TEXT NOT NULL, table_name TEXT NOT NULL,
  scope TEXT NOT NULL, row_key TEXT NOT NULL, op TEXT NOT NULL, before_json TEXT, after_json TEXT, reason TEXT
);
CREATE INDEX IF NOT EXISTS revisions_row ON revisions (table_name, scope, row_key);

CREATE TABLE IF NOT EXISTS unmapped (import_id INTEGER NOT NULL, location TEXT NOT NULL, count INTEGER NOT NULL, reason TEXT NOT NULL);

CREATE TABLE IF NOT EXISTS parity_runs (
  id TEXT PRIMARY KEY, at TEXT NOT NULL, import_id INTEGER, level INTEGER NOT NULL, out TEXT,
  totals_json TEXT NOT NULL, clean INTEGER NOT NULL
);

-- Kind tables. The block between the markers is repeated for each by `schema::kind_tables`.
-- @kind runtimes: name TEXT, enabled INTEGER, target TEXT, adapter TEXT, adapter_source_id INTEGER
-- @kind engine_settings: section TEXT, name TEXT
-- @kind scopes: name TEXT, status TEXT, origin TEXT, in_matrix INTEGER, in_registry INTEGER, in_remotes INTEGER, has_folder INTEGER, registry_state TEXT
-- @kind options: section TEXT, kind TEXT, name TEXT, tier TEXT, source_path TEXT
-- @kind deliveries: option_key TEXT, scope_ref TEXT, enabled INTEGER
-- @kind permission_settings: name TEXT
-- @kind permission_entries: list TEXT, entry TEXT
-- @kind hooks: name TEXT, script_blob TEXT, test_blob TEXT, script_path TEXT, test_path TEXT
-- @kind hook_registrations: event TEXT, matcher TEXT, type TEXT, command TEXT, timeout INTEGER
-- @kind components: kind TEXT, name TEXT, owner TEXT, wanted INTEGER, runtimes_json TEXT
-- @kind runtime_settings: runtime TEXT, name TEXT
-- @kind credentials: name TEXT, form TEXT, reference TEXT, table_name TEXT, row_key TEXT, flagged INTEGER, reason TEXT
-- @kind models: model_id TEXT, provider TEXT, origin TEXT
-- @kind model_aliases: alias TEXT, model_ids_json TEXT
-- @kind bundles: kind TEXT, name TEXT
-- @kind bundle_files: bundle_key TEXT, rel_path TEXT, blob_sha TEXT, exec INTEGER, withheld INTEGER
-- @kind texts: kind TEXT, origin TEXT, path TEXT, text_sha TEXT, size INTEGER, body_sha TEXT
-- @kind policies: kind TEXT, format TEXT
-- @kind project_files: rel_path TEXT, kind TEXT, format TEXT
-- @kind documents: format TEXT
-- @kind rules: title TEXT, area TEXT, tier TEXT, projects_json TEXT, opted_out_json TEXT, globs_json TEXT, user_level INTEGER, path TEXT, anchor TEXT, body_sha TEXT, size INTEGER, withheld INTEGER
