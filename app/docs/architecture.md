# How MacBolt is built

MacBolt is a Tauri 2 app: a Rust core that reads this Mac and runs confirmed actions, and a React page that shows it. This page is the contract between the two and the rules every screen follows.

## Layout

| Path | What it holds |
|---|---|
| `crates/bolt-core/` | All logic. No UI code. One module per domain in `src/domains/`. |
| `crates/bolt-core/src/util.rs` | Shared helpers: `run`, `run_with_input`, `guard`, `Preview`, `find_repos`, `data_dir`, `arg`, `open_in_terminal`, `open_in_editor`, `write_private`, `write_keeping_mode`, `secret_set`, `app_version`. |
| `crates/bolt-core/src/bin/boltctl.rs` | Runs any command from the terminal and prints JSON. `-` as the arguments reads them from standard input. |
| `src-tauri/` | The window. Exposes two commands to the page: `call` (any core command) and `notify` (a macOS notification). Closing the window hides it; only Quit ends the process. Registers the `shortcut` setting (a combination such as `option+space`) with the system through the global-shortcut plugin, from Rust only, so the page gets no shortcut permission; it re-reads the setting every five seconds. |
| `src/components/bolt/` | Shared parts: `Page`, `Section`, `DataTable`, `FieldTable`, `ActionButton`, `Bars`, `Lines`, `Donut`, `Flow`, `CodeEditor`, `DiffView`, `Empty`, `Problem`, `Loading`. |
| `src/components/ui/` | shadcn/ui parts. |
| `src/lib/` | `api.ts` (`call`, `useCall`), `actions.tsx` (launch guard, confirm), `store.ts` (context, sidebar, theme), `format.ts`. |
| `src/app/` | `shell.tsx` (header, sidebar, notification center, find), `nav.ts` (the sidebar and its paths). |
| `src/routes/<domain>/` | One folder of screens per domain. `index.tsx` exports `routes`. |
| `DESIGN.md`, `design/` | Design tokens (source) and what `ds sync` generates from them. |

## One command in, JSON out

The page calls `call("domain.command", args)`. Rust answers with JSON.

```rust
// crates/bolt-core/src/domains/running.rs
pub fn dispatch(cmd: &str, args: &Value) -> Option<anyhow::Result<Value>> {
    match cmd {
        "running.list" => Some(list(args)),
        "running.stop" => Some(stop(args)),
        _ => None, // not mine
    }
}
```

```tsx
// src/routes/running/index.tsx
const q = useCall<{ servers: Proc[]; agents: Proc[] }>("running.list");
```

Try any command without the app: `cargo build -p bolt-core --bin boltctl && ./target/debug/boltctl running.list`.

JSON field names are camelCase (`#[serde(rename_all = "camelCase")]`). Dates are ISO 8601 strings. A project is always identified by its full folder path, in a field named `project` (and `projectName` for display). Two optional fields go with it: `worktreeOf` (the main checkout, when `project` is a linked worktree) and `known: false` (the folder has no project screen, so its name is not a link).

A link the core sends (`to`) is a path from the routes below, with ids encoded the way `fmt.enc` does it. `src/routes/routes.test.tsx` fails when a sidebar path, a link in a screen, or a link in the overview, configuration or planning code leads nowhere.

## Rules for the Rust core

1. **Read real things.** Read files, run the real tool (`git`, `gh`, `lsof`, `launchctl`, `vercel`, `supabase`, `docker`). Never return made-up rows.
2. **Missing is a state, not an error.** When a tool is not installed or not signed in, return `{"available": false, "reason": "Docker is not installed", "fix": "brew install --cask orbstack"}` beside empty lists. Errors are for things that broke.
3. **Never a shell.** Use `util::run(program, &[args], cwd, timeout)`. No `sh -c`, no string-built commands.
4. **Every change goes through `util::guard`.** Build a `Preview` (plain-sentence effect, the exact command, destructive or not), call `guard(args, &preview)`, return its value if it gives one, and only then act. `BOLT_DRY_RUN=1` makes every change a preview; tests set it. `destructive` is true for anything that stops, deletes, overwrites, pushes, merges or publishes: the page then shows the command and waits.
5. **Paths from the page are checked.** Before acting on a path, confirm it with `util::is_known_project` or against the list you produced.
6. **Open and write through the shared helpers.** `util::open_in_editor(args, path, line)` previews and opens a file in the `editorApp` setting (else the first editor found), at the line when that editor has a command for it. `util::write_keeping_mode` is for files in a repository, `util::write_private` for MacBolt's own. `util::open_in_terminal_saving` also keeps a command's output as a report in the project's reports folder.
7. **Be quick.** A list command should answer in under two seconds. Use `rayon` to fan out per project. Cap anything that walks the disk. Give every `run` a timeout. An answer that needs a slow service (GitHub, Vercel, Supabase, DNS) is kept for five minutes in `cache/`, says so with `cachedAt`, and is read again with `{"refresh": true}`; a change that makes it old clears it.
8. **Secrets stay out of JSON.** Say that a key exists (`"hasToken": true`); never return it. Keys live in the macOS Keychain (`security` tool, service `dev.macbolt.operator`).
9. **Reading a project never runs its programs.** `util::run` turns off `core.fsmonitor`, and for `status`, `diff` and `blame` also any filter named in the repository's own config (Git LFS excepted). Pass `--ignore-submodules=dirty` to `status` and `diff`: a submodule has a config of its own. A commit, stash or push the operator asked for still uses the project's hooks and filters.
10. **The core trusts the page's `confirm`.** The dialog is drawn by the page, so the safety of the whole app rests on the page running only its own code: keep the strict `csp` in `tauri.conf.json`, and never render HTML that came from a file, a session or the network.
11. **Tests.** Parsers take text so tests can feed them samples (`#[cfg(test)] mod tests` in the same file). Tests never touch the network or the operator's real repositories; use `tempfile` and `BOLT_DATA_DIR`. A test that sets or relies on `BOLT_DATA_DIR` or `BOLT_DRY_RUN` holds `util::test_lock()`.

## Rules for screens

1. **Every row leads somewhere.** `DataTable` gets `rowTo` (a row it returns nothing for is not clickable); every name of a thing that has a detail screen is a `<Go to>` link. No dead links: if it is shown as a link, the route exists.
2. **One value per cell**, short header, and the row's one next action in a `Suggested` column right after the name.
3. **Every button is an `ActionDef`** run through `ActionButton` or `useRunAction` (`onDone` runs once it really happened): `nav` goes to a screen, `launch` starts or opens something (always in a context; MacBolt asks when none is set), `change` alters something (Rust previews it; destructive changes ask first and show the exact command).
4. **Detail screens are deep.** `Page` with `crumbs`, a `FieldTable` (field, value, source file, action), related tables, a chart of its history by day where one exists (`Bars`), a `Flow` where order matters.
5. **Honest states.** `Loading` while reading, `Problem` with the message and a retry on error, `Empty` that says what is missing and the one thing to do about it.
6. **Colour means one thing.** Blue (`act`): do this. Green (`go`): running or safe. Amber (`warn`): needs setup or has drifted. Red (`stop`): blocked or destructive. Use the tone props; do not hardcode colours (`ds lint` reports them).
7. **Dense, ruled, no cards.** Tables and sections separated by rules. No tile grids, no hero numbers, no decorative containers. Works at 390px wide: tables scroll sideways, `Split` stacks.
8. **Plain words.** Controls name their action. Errors say what went wrong and what to do.
9. **Pass `projectOf` to tables whose rows belong to a project**, so the header context filters them.

## Find

The palette (Command-K) lists screens, projects and contexts itself, and asks `overview.search {q}` for the rest from two characters on: sessions, pull requests, plan items, to-dos, commands, spaces, setups, prompts, repositories and branches, running servers and their ports, containers, background jobs, skills, rules, hooks, agent files, accounts and domains, each with the screen it opens. While an overview answer has a note with the problem "still reading", the page asks again after 2.5 seconds.

## Sidebar paths

`src/app/nav.ts` lists every sidebar path. A domain's `routes` must use those exact paths for its list screens and may add detail paths under them (`/projects/:id`). Ids in URLs are encoded with `fmt.enc` and read with `fmt.dec`. `Page` tabs may carry a query (`/projects?state=all`) for views that differ only by a filter.

## Commands for working on it

```sh
pnpm install
pnpm core:build        # builds boltctl, which the browser preview uses for real data
pnpm dev               # browser preview at http://localhost:1420 (changes are previews only)
pnpm app               # the real window (tauri dev)
pnpm test              # screen tests
pnpm core:test         # Rust tests
pnpm package           # builds MacBolt.app and a .dmg
```

Rust needs `/opt/homebrew/opt/rustup/bin` on `PATH` when installed with Homebrew's rustup.

## Programs the core starts

`util::run` starts each program in its own process group. At its time limit the group is interrupted, given two seconds to remove its lock files, then killed. `util::stop_running` does the same for everything still running when `boltctl` or the app ends.

## The packaged app

These only show in the packaged app, never in tests or the browser preview:

- `freezePrototype` stays off. It stops the bundled libraries and leaves a blank window. `src/test/packaging.test.ts` checks this.
- macOS asks before an app reads Desktop, Documents and similar folders, and the read waits for the answer. `util::find_repos` decides about a folder before opening it. Do not replace it with a walker that opens first (`walkdir` does).
- The release profile unwinds on panic, so one failing source does not close the app.

## Component control

`designsystem/control.rs` runs `component-control/src/cli.mjs` from the shared-components checkout and accepts only answers marked `component-control/1`. A change is made in a temporary worktree of `origin/main`, compared with the diff the person reviewed, and sent as a pull request. If main has moved, nothing is sent and the new diff is shown.

## Round two: views, workspaces, provenance, agents, reports, dependencies

Added on 2026-12-24 and brought in line with what was built on 2026-12-25. These are the contracts the new screens and domains follow. The shared files (`nav.ts`, `registry.tsx`, `store.ts`, `api.ts`, `datasets.ts`, `domains/mod.rs`) are owned by the foundation; a domain adds to its own folder only. The audit of the whole app after this round is in `docs/audit-2026-12-24.md`.

### Datasets

Every core command whose answer holds rows is described once as a `Dataset` (`src/lib/datasets.ts`). A dataset has:

- `id`, `domain`, `title` and `about` (one line about a row)
- the command and its arguments, and `needs`: the arguments it cannot run without that `args` does not hold, such as a record's `id`. A dataset with `needs` belongs to one record's screen (a session's tools, for example), so the Views "Add panel" list leaves it out.
- `rows` (how to pull the rows out) and `rowKey`
- the fields, with their kinds
- `nameField`, and optionally `projectField` and `dateField` (for grouping by day)
- a `tone`, `detailTo` (the row's record) and `listTo` (the list screen)
- `slow` and `refreshMs`

A domain lists its datasets in `src/routes/<domain>/datasets.ts` and exports them from its `index.tsx` as `datasets`. `src/routes/registry.tsx` gathers them into `DATASETS`. Every domain has one, so any list in the app can be a panel, apart from a dataset with `needs`. A dataset is the unit a panel shows and a view saves.

A date field holding a bare local day (`2026-03-01`) is grouped by that string, not by `new Date()`. Parsing it would put it at midnight UTC, a day early west of Greenwich.

### Views (`/views`, `/views/:id`, `views.*`)

A view is a saved page of panels. A panel is a dataset, a presentation, a filter and a place:

| Presentation | What it draws | Drill |
|---|---|---|
| `table` | `DataTable` of the chosen fields (id `view:<view>:<panel>`, so its columns are saved) | row → record |
| `count` | a one-row ruled table: title, the number, the time read | An Open link named after the list screen, as the sidebar names it ("Open Running"). When a filter narrows the count, "Show these rows" comes first: it draws the panel as a table of exactly the rows counted (`filter.rows`), with "Back to the count" |
| `byDay` | `Bars` over the date field, last 30 days | bar → that day's rows in the panel |
| `share` | `Donut` (top five and "All others") beside a table, grouped by a field | slice or row → those rows; "All others" too (`filter.others`) |
| `list` | the first N rows, name and an Open button | row → record; "See them all" → the list screen |

A chart adds up an amount where the dataset has one, and counts rows only when it has none. The amount is the panel's first chosen number field, else the dataset's first money field that is not a rate. One row filter (`panelRows`) feeds every presentation, the row count and the export, so they always agree.

**Layout and editing:**

- The rows are a vertical list. Each row is a horizontal `ResizableGroup` with id `view:<view>:<row>` from 1024px wide; below that its panels stack.
- A panel's grip drags it to another place (`@dnd-kit`). Its menu does the same from the keyboard (Move left, right, up a row, down a row, to a new row), and changes Show as, Fields, Group by, Limit and Filter. The filter has a "This context only" switch.
- A drag of a row's handle is written back to the row's `layout` and saved.
- No tiles, hero numbers or sparklines: a panel is a `Section`.
- The panel menu also has "Inspect this panel" (see the Inspector below).

**Saving:**

- Saved in `data_dir()/ui/views.json`: `{version, views: [{id, name, about, context?, rows: [{id, layout, panels: [{id, dataset, show, fields?, filter?, groupBy?, limit?, layoutId?}]}], created, updated}]}`.
- The page saves half a second after a change, before an export or duplicate, and when leaving.
- A panel whose dataset the registry no longer has says so and offers Remove.

**Commands:**

- `views.list`, `views.get {id}`, `views.save {view}`.
- `views.delete {id}`: destructive.
- `views.duplicate {id}`.
- `views.export {id, project, markdown}`: writes `<day>-<project>-<slug>.md` in the project's reports folder (the `reportsFolder` setting, `docs/reports` by default). It is previewed, refused for a project that is not known or a folder that leaves it, and destructive only when it would replace a file.

**Starter views.** Four starters ship from Rust: "Agents at a glance", "Costs", "Drift and health" and "Running". `views.list` returns them only while the file holds no view; the page reads them with `views.get` after that. The first change to a starter saves a copy and moves to it. A views file that cannot be read is a state with its path; the page then offers no starter.

### Workspaces (`workspaces.*`, header switcher)

A workspace is a saved arrangement of the MacBolt window. It is the `Layout` in `src/lib/store.ts`:

- the context and "filter to context"
- sidebar fold and width, open groups and sub-items
- split and panel sizes by group id
- table settings (order, hidden, widths) by table id
- the screen that was open, with its query

It is not a Space, and not the SwiftUI app's `workspaces.json`, which the module never touches. The theme is not part of it.

**Unsaved changes.** Every setter in the store that changes the layout marks it `dirty`. The exception is the sizes a group computes for itself on mount or on a window resize, so visiting a screen changes nothing.

**The header switcher.** It shows the workspace name, an amber dot and "unsaved" when dirty, or "No workspace". Its menu has:

- Save
- every saved workspace, to switch to
- per workspace: Rename, Duplicate, Delete
- "Save as new workspace" with a name

A switch with unsaved changes asks first: save and switch, switch without saving, or cancel. A saved layout is cleaned key by key (`cleanLayout`) before it is applied, because the file can be edited by hand. The palette lists workspaces under "Switch workspace". Its Actions group has Save workspace, Save as new workspace, Edit workspace and Open workspace (when it names something to open), and Rename, Duplicate and Delete of the current one (`WorkspacePaletteActions`). They run the header's own actions, so Delete asks first. Rename and Save as new need a name, so they open the header menu with the name field focused.

**Saved file and commands.** Saved in `data_dir()/ui/workspaces.json`: `{version, workspaces: [{id, name, layout, context, spaces, setups, screen, created, updated}], last}`. The layout is opaque JSON to the core. The commands are `workspaces.list`, `workspaces.get {id}`, `workspaces.save {id?, name, layout?, context?, spaces?, setups?, screen?}`, `workspaces.delete {id}` (destructive), `workspaces.rename {id, name}`, `workspaces.duplicate {id}` (the copy opens the same things) and `workspaces.open {id, confirm?, expect?}`.

**What a workspace opens.** Besides the layout, a workspace can name:

- `context`: a `WorkContext` (`{kind: "space" | "project", id, name, projects}`) or null
- `spaces`: space ids to open, in order
- `setups`: `[{setup, project?}]`, the sessions to start after the spaces
- `screen`: a path such as `/running`, or null

Files saved before these keys existed read as empty. `workspaces.open` falls back to the layout's `context` and `screen` when the workspace has none of its own.

How `workspaces.save` treats these keys:

- A key left out keeps its stored value, and `null` clears it. The header's Save sends only the layout, and Edit workspace sends no layout, so neither undoes the other.
- A new workspace still needs a layout.
- Each id is checked: spaces with `spaces::space_names` (saved spaces and `project:<path>` of a known project, without reading processes), setups with `sessions::setup_names`. An unknown id is refused, and the message names it.
- The `boltctl` line and the effect mention these keys only when they are sent.

**Opening (`workspaces.open`).** The workspace composes other commands and does not launch anything itself:

The answer to a `spaces.launch` preview also holds `expect`, the list of what it would start. Whoever confirms sends it back (the page does this for any command that answers with one), and `spaces.launch` refuses if anything it would now start is not on that list. Starting less is allowed. A confirm without `expect`, such as one typed into `boltctl`, is not compared.

1. Each part is first asked for its own preview, without `confirm`: `spaces.launch {id}` for each space, then `sessions.new {setup, project?, context}` for each setup. The workspace's context is passed, so `sessions.new` chooses the folder as it always does: the given project, else the setup's folder, else the context's first project.
2. The workspace's preview is one numbered line per part, with that part's effect and exact command. A part whose preview failed (a deleted space, no folder, a runtime that is not installed) is listed as skipped, with the reason.
3. The preview is destructive only when a part's is. The answer carries `items`, `context` and `screen`.
4. When confirmed, each previewed part runs through its own command with `confirm: true`, in order. A part that could not be previewed is reported and not tried. Confirming recomputes every preview; when the page sends `expect` (the preview's command list it showed) and it no longer matches, the open is refused before any part runs, so what runs is what was read.
5. The answer reports `ok`, `skipped` and `message` for each item (and the steps of a space), with every failure in `stderr`. `ok` is false only when every part failed. `BOLT_DRY_RUN=1` stops at the workspace's own guard, so no part runs.

The page (`src/app/workspaces.tsx`):

- **Edit workspace** is a sheet. It picks the context from the context list, spaces from `spaces.list` and setups from `setups.list`, each setup with an optional project, plus the screen. Ids that the lists no longer have are shown, so they can be unticked.
- **Open workspace** fetches the preview itself and shows it, item by item. Every open is confirmed there, because `useRunAction` confirms non-destructive changes without asking. The dialog then runs the `change` action with `confirm: true` and shows each part's result. It sends the command list it showed as `expect`; a refusal reads the preview again. After a run that was not a dry run and opened at least one part, it sets the context and goes to the screen. A dry run says that nothing started and shows no results.
- Both are in the header menu for the current workspace, and in the palette's Actions group.
- Switching still applies only the layout. A workspace that names spaces or setups asks before switching (unless it is the one already loaded with nothing unsaved), and offers **Switch** or **Switch and open**; when there are unsaved changes, **Switch and open** is a tick box. Choosing it applies the layout and then shows the open preview.

### The context: Set as context and This context only

The header picker stays the one place that holds the context. Two more ways reach it:

- **Set as context.** A project screen and a space screen have this page action (`useSetAsContext`, `src/app/context-action.ts`). It is a `nav` to the same screen with `?context=set`. The screen sets the same object the picker would set, taken from `useContextList`, then drops the parameter. When this is already the context, the action reads "Clear context" (`?context=clear`). It is disabled, with the reason, until the context list has answered, or when the list does not hold this project or space. A space of kind `project` sets its project.
- **This context only.** While a context is set, a switch with this name sits beside the picker (`ContextOnlyToggle`). It flips `filterToContext`, the same setting each table's own line flips, and has `aria-pressed`. Below md only its icon shows. With no context it is not shown.

The palette's "Set the context" group lists every project and space. Projects that share a name show their parent folder there and in the picker.

### Resizing and arranging

- `Split` is a horizontal `ResizableGroup` with a `ResizableHandle`. Its `id` defaults to the screen path, and its sizes are saved with `setSplit`. Under 1280px it stacks as before.
- The sidebar's right edge drags between 140 and 420px (`setSidebarWidth`). The arrow keys move it 8px, Home and End go to the ends, and a double-click puts it back to 200.
- `DataTable` takes an `id`. With one:
  - a header's right edge drags the column's width (Left and Right arrows move it 8px; Escape during a drag puts it back);
  - the "Columns" menu hides, shows and reorders columns (drag a handle, or the Up and Down arrows; Space picks a row up);
  - Reset clears it all;
  - the first column, the name, always stays first and shown;
  - the result is saved in the store (`setTable`).

  Without an id nothing is saved and nothing is offered. Every `DataTable` in `src/routes` has an id, so every table offers Columns. `src/routes/table-ids.test.ts` checks this, and that no two different tables share an id. The same table drawn in two states of one screen may share one.
- Sizes and orders live in the store, so saving the workspace saves them.

### Provenance and the Inspector

`call` records every command (`CallRecord` in `api.ts`): command, arguments, when, time taken, and the answer or the error. The log keeps the last 300 calls. The newest 40 keep their whole answer; older ones keep it only when it is small.

The Inspector is a sheet. It opens with ⌘I or the header button. It lists the calls made for the current screen, newest first, with "Show all" for the rest. A call belongs to a screen when:

- its domain is the screen's first path segment, or one the screen is known to read (Today reads `overview.*`, Agents also `hooks.*`, Dependencies `deps.*`); or
- its arguments name the screen's id.

Picking a call shows:

- the `boltctl` line to copy
- the arguments and the answer, in a read-only `CodeEditor`, clipped at 200 KB
- "Run again". A call that was a confirmed change runs again as a change, so it is previewed and asks first again.

**Inspect this panel.** A view panel's menu has "Inspect this panel". It puts an `InspectRequest {label, cmd, args}` in the store (`inspect`). The request is not part of a workspace and is not kept between launches. The shell opens the Inspector, which then lists only the calls with that command and the same arguments (`inspectMatches`). It names the panel ("Only the calls of the Local servers panel") and offers "Show the whole screen". The request is let go when the sheet closes. The palette's Actions group also has "Open the Inspector".

**Sources that open.** `Source` (`source.tsx`) turns a source that is a path (`~/…` or `/…`, with an optional `:line`) into a link. A `FieldTable` source given as a string goes through it. The link runs `inspect.open {path, line?}`. `inspect.open` and `inspect.reveal` act only on a path under:

- a known project
- `data_dir()`
- `~/.claude` or `~/.codex`
- the agent-runtime-config tree
- a launchd job's plist

`inspect.describe {cmd}` says what the core knows about a command without running it.

### Agents (`/agents`, `/agents/:id`, `agents.*`, `hooks.*`)

**The list.** The agent manager lists every live Claude Code and Codex session and subagent across all projects:

- project, state (`running`, `waiting` on you, `idle`, `finished`), since, last event and last tool
- tool calls, failures, cost today and setup
- the one next action: Answer, Show or Resume, plus Stop

Subagents are listed while they run, indented under their session. The tabs are Agents, Timeline (`?view=timeline`: every agent's events by time, with the last 14 days as bars) and Hooks (`?view=hooks`).

**Start an agent.** The page action "Start an agent" is a link to `/agents?start=1`, which opens a dialog (`start.tsx`). The empty list offers the same action. The dialog reads `setups.list` and orders the setups:

1. those whose folder is one of the context's projects;
2. those with no folder, which start in the context;
3. the rest.

Within each group the most used comes first. The first one that can start is picked. Start runs `sessions.new {setup}` as a `launch`, argument for argument the Start of the Session setups screen (a test keeps the two equal). It runs in the setup's own folder when it has one, else in the context, which is asked for when none is set or the space has several projects. A setup with a problem cannot be started, and the dialog shows why. With no setups the dialog offers New setup.

**The detail.** It shows the event trail, the subagents it started (`Flow`, and the same boxes as a table), "Loaded configuration", "Runtime configuration on this Mac" and the session's fields. Each row of the trail opens that event's own screen.

**Loaded configuration** (`agents/loaded.rs`, the `files` field of `agents.get`) lists the files the runtime looks for at start, and whether each one exists now:

- the session's folder: for Claude Code `CLAUDE.md`, `.claude/CLAUDE.md`, `CLAUDE.local.md`, `AGENTS.md`, `.claude/AGENTS.md`, `.claude/settings.json`, `.claude/settings.local.json` and `.mcp.json`; for Codex `AGENTS.md`;
- the repository root, when the folder is below it. The root is the nearest folder above with a `.git`; git is not run. Each row says what the file means there. For example, the shared `.claude/settings.json` at a root above the folder is marked as not read;
- yours: `~/.claude/CLAUDE.md` and `~/.claude/settings.json`, or `~/.codex/AGENTS.md` and `~/.codex/config.toml`;
- for Claude Code, the files an administrator sets for this Mac in `/Library/Application Support/ClaudeCode`.

Files are only checked for existence, never read. A path is a link only when `inspect.open` would open it. This is not what the session loaded: imports, settings that turn a file off, folders above the root and files changed since the session started are not seen, and the section's note says so. With no known folder the section says that instead. "Runtime configuration on this Mac" is a separate section: what every session on this Mac loads, from `config.summary`.

**An event** (`/agents/:id/events/:seq`, `event.tsx`). `seq` is `<day>:<line>`: the day's file and the event's line in it, counted from 0. `agents.event {id, agent?}` returns:

- the event's row;
- the file, and the line counted from 1, or null when only the end of a very large file was read;
- the line as the hook wrote it, scrubbed. `tool_response`, `last_assistant_message` and `attachments` are left out. A `prompt` is cut to one line. A value under a key that names a secret is hidden. Every other string is redacted and clipped at 2000 characters.

With `agent`, the event must belong to that agent's session. A missing day file, a line that is gone or is not an event, and another session's event are each an answer with `available: false` and the reason, not an error. The screen shows the fields with their sources, the scrubbed JSON read-only, and "Back to the trail" and "Open on the timeline". An event does not change, so it is read once.

**Status comes from hooks.** `hooks.install`:

- writes `data_dir()/hooks/macbolt-hook.sh`, a POSIX sh script that appends the event JSON it reads on stdin, with `receivedAt`, as one line to `data_dir()/events/<local day>.jsonl`. It prints nothing and always exits 0. Claude Code waits at most 2 s for it.
- registers it in `~/.claude/settings.json` as one command hook for each of 21 events (`hooks::EVENTS`): SessionStart, UserPromptSubmit, PreToolUse, PostToolUse, PostToolUseFailure, PermissionRequest, PermissionDenied, Notification, SubagentStart, SubagentStop, Stop, StopFailure, Interrupt, TaskCreated, TaskCompleted, TeammateIdle, PreCompact, PostCompact, ConfigChange, CwdChanged and SessionEnd. WorktreeCreate and WorktreeRemove are left out, because a command hook on WorktreeCreate replaces Claude Code's own worktree creation.

Hooks registered by others stay. Before the settings file is written, a copy is saved beside it as `settings.json.macbolt-backup-<date>-<time>`, with the file's own permissions. A missing settings file is created, with no copy. A settings file that is a link is refused. Install is previewed and destructive.

`hooks.uninstall` takes MacBolt's entries out, after the same copy. The script and the recorded events stay. `hooks.status` says:

- whether the script is in place and current
- which events are registered and which are missing
- which other forwarders it found
- when the last event came and how many arrived today
- that Codex sessions are read from their processes alone

Nothing else in MacBolt writes `~/.claude/settings.json`.

**State.** It is folded from the day's events and the process (`agents/state.rs`, whose header gives the precedence):

- A session with no hook event is `hooked: false`. Its state is the process's own word, or the sessions screen's reading of the transcript, and the core says "Status is guessed from each process until MacBolt's hook is installed".
- A row is red (`stop`) when its last tool failed or its last event is `StopFailure`, unless it is finished (`state::tone_of`). The state cell then says so in words, for example "Waiting on you, last tool failed", so red never stands for the state alone.

**Commands.** `agents.list`, `agents.get {id}`, `agents.events {session? (or id), day?}`, `agents.timeline {day?}` and `agents.event {id, agent?}` read the event files joined with `sessions::live`, `sessions.list` and the running agents. `agents.stop {pid}` sends `kill -TERM` to a pid that belongs to a listed session; it is destructive.

The event files hold each event as Claude Code sent it, tool input included. They are private to the user (mode 0600), and any `agents.*` call deletes day files older than 30 days (`events::KEEP_DAYS`). Nothing is deleted under `BOLT_DRY_RUN`.

### Reports (`/reports`, `/reports/:id`, `reports.*`)

`reports.list {kinds?, days?}` gathers every dated report on this Mac in twelve kinds:

- Command report (each known project's reports folder)
- Daily drift report and Drift ledger entry
- Runtime drift record
- Sandbox log and Session-save log
- Docs reads
- Product context receipt
- Control plane state and Control plane receipt
- GitHub settings report
- Local document (the source tree's `local/`)

A row has kind, title (from the front matter where there is one), project, when (the front-matter date, else the file's modification time), size, format, producer and path. Past 2000 files only the 2000 most recently changed are read, and a note says so.

`sources` has one entry per kind, always present, with where it is read, its producer, its file count and a state:

- `ok`
- `not deployed`: no files, and the hook that writes them is declared in the source tree's `hooks/hooks.json` but not registered in `~/.claude/settings.json`
- `empty`, with a note saying why

Nothing follows a link out of a project or the source tree.

The other commands:

- `reports.get {path}` returns up to 512 KB of text, the front matter, and for JSONL the last 500 lines parsed.
- `reports.open {path}` opens the file in the editor.
- `reports.reveal {path}` shows it in Finder.
- `get`, `open` and `reveal` all refuse a path `list` would not show.

The page renders Markdown with `Prose` (never as HTML), pretty-prints JSON in a read-only `CodeEditor`, draws JSONL as a table with a "Show raw" switch, and removes terminal colour codes from text. Reports (`reports.files`, `reports.sources`) and hook events (`agents.events`) are datasets too.

**Grouped by project.** The "Group by project" switch sets `?group=project`, so a grouped list is a link. The list then has one section per project, projects by name, newest first in each, and the reports of no project last. The header context is applied before grouping, so a project outside it gets no empty section, and the page says how many rows the context hides. Every section's table shares the id `reports:by-project`, so their columns are arranged once.

### Configuration → Store (`/config/store`, `/config/store/:kind/:id`, `/config/store/diff`, `configstore.*`)

MacBolt's own store of the agent runtime configuration, in `data_dir()/config-store/` (0700 folder, 0600 files), never in a repository. It is imported from the tree, rendered and compared; delivery still runs from the tree. The design, the schema, the commands and what stays out of this public repository are in [config-store.md](config-store.md). The screen reads `configstore.status`, `configstore.items`, `configstore.item`, `configstore.parityLast` (the newest check, kept beside its render) and `configstore.diff` (one file of a check as two texts, credentials as references); its two buttons run the guarded `configstore.import` and `configstore.parity`. The Rules section lists `configstore.items {kind: "rules"}` (shared-components/rules, found through the `sharedComponentsRoot` setting, the checkout or the sc-rules worktree) by area, with each rule's class from the parity answer's `rules` comparison; the Rule text row runs the guarded `configstore.ruleTextOwner`. Datasets: `config.store.parity` and `config.store.<kind>` for the kinds a person manages. The rules manager (`routes/config/rules-manager.tsx`) runs the guarded `configstore.rules.save`, `configstore.rules.related` (a pre-check and the local Claude Code CLI, `BOLT_CLAUDE_BIN` in tests) and `configstore.rules.export`, and reads `configstore.rules.effective` for the rules each project receives; see "Editing rules" in config-store.md.

### Configuration → Hooks (`config.inventory {kind: "hooks", project?}`, `config/hooks.rs`)

The hooks screen joins three sources: the registry the source declares (`hooks/hooks.json`), what this Mac registers (`~/.claude/settings.json`) and what the current project adds (`.claude/settings.json` and `.claude/settings.local.json`). A hook's command line is never sent to the page; a hook is named by its script. Two facts come from reading the hook's own files:

- **Worker sessions** (`worker_skip_line`). A script that checks for a linked worktree (`git-common-dir`) and has an `if` on `BEADS_WORKER` in code, not in a comment, is skipped in a beads worker session. The row says Skipped, and its record names the script and line. Any other script runs in every session, as the safety guards do. With no script in the source, it is not checked.
- **Writes** (`writes_in`). The paths the hook's page under `docs/hooks` says it writes, from sentences with a writing word, else from the comment at the top of its script, capped at twelve. A lock the hook takes inside a folder is listed with that folder, for example `<git dir>/source-save-session-end.flock`, because the bare file name says nothing about where it is. No page and no readable script reads "Not documented". A page that names no written path reads "None found" in the list and "No write found on its page" on the record, which is not proof that it writes nothing.

### Dependencies (`/dependencies`, `/dependencies/project|component|core/:id`, `deps.*`)

**The graph.** `deps.graph {context?, kinds?}` returns nodes and edges for `Flow`:

- the central cores: the agent-runtime-config source tree, the design-system package and the shared-components register
- their components: skills, rules, hooks, MCP servers, agents, plugins, commands, the design-system version, design-system parts and shared components
- the projects that take them

Each edge from a component to a project carries what the project has adopted (`label`), a link to its drift record when there is one (`driftTo`), and a state:

| State | Meaning | Tone |
|---|---|---|
| `current` | matches the centre | none |
| `notChecked` | nothing could be compared | none |
| `behind` | older than the centre | warn |
| `drifted` | the loaded copy differs | warn |
| `missing` | on at the centre, nothing in the project | warn for a source-tree delivery (a sync delivers it); stop for a shared component (nothing delivers it) |
| `unresolved` | recorded by the project, not in the centre | stop |

A component or project node takes the worst tone of its edges, and an unresolved component is stop. A core that is not on this Mac is amber (warn), not red: it is a state with its fix. Its node says where MacBolt looked, has no edges, and `cores` carries its `reason` and `fix`.

Only three things count as a dependency: a matrix delivery that is on, a shared component switched on or recorded in a project's `shared-components.json`, and a design-system reference in a project's `package.json`. The facts come from the owning domains (`config.inventory`, `drift.list`, `ds.status`, `ds.componentControl`). Past 60 components the drawn set keeps the ones that are not current, and `hidden` counts the rest.

**The screens.**

- The overview draws cores → kinds → the worst projects by default. With a kind chip set, or "Show all", it draws the components themselves.
- Picking a node opens that node's screen inside Dependencies: `/dependencies/project/:id`, `/dependencies/component/:id` or `/dependencies/core/:id`. A core's `to` is its own screen there.
- The overview's Cores table lists each core as Found or Not found, with Open, or How to fix for a missing one.
- A core's screen shows its folder, state, latest version, when the runtimes last synced, its components, and the reason and fix when it is missing. Its "Open its screen" goes to `manageTo`, the screen that manages the core: `/config` for the source tree, `/components` for the design system, `/components/control` for shared components.
- A project's and a component's screen link on to the owning project or component screen.
- `deps.project {project}` and `deps.component {id}` feed the two detail screens.

**Pushing an update** is the owning domain's guarded command, sent as a `change`, previewed and confirmed:

- "Sync project" (`config.syncProject`) for a source-tree component. It syncs the whole project.
- "Upgrade to <version>" (`ds.upgrade`) for a design system that is behind.
- A shared component that is behind in a project on this Mac: `updates.prepare {project, component}`, then `updates.publish {project, component}` once a prepared branch whose checks passed is on disk, then a link to the pull request. A major keeps a `pushNote` that its pull request waits for approval. `deps.project` also answers `pushShared` ("Update shared components", `updates.prepare {project}`). The run logs and whether the command line is found are read in `gather()` (files only, no plan), so the graph stays as fast as before.
- Other shared rows and design-system parts have no push. Their `pushNote` says why, and what to do instead:
  - a part moves with the project's design-system version;
  - a shared component that is behind when the component-updates command line is not on this Mac: merge it, or copy the newer version in by hand;
  - a missing shared component: copy it into the project and record it in `shared-components.json`, or switch it off for this project in Component control;
  - an unresolved one: remove it from the project's `shared-components.json`, or add it to shared-components.

  The project screen's "Push updates" section lists each distinct note under the buttons. When nothing can be pushed, it shows the first note, or says that everything is current.

### Component updates (`/updates`, `/updates/runs/:id`, `updates.*`)

`domains/updates.rs` runs `component-updates/src/cli.mjs` (the `bin` of `component-updates/package.json`) and accepts only answers marked `component-updates/1`; run logs are `component-updates/run/1`. It looks in the `sharedComponentsRoot` setting, `~/projects/shared-components`, a `shared-components` checkout among the projects, and last the unmerged worktree `~/projects/shared-components.worktrees/sc-updates` (`via: "worktree"`, said on screen). Every call passes `--state <data dir>/component-updates`, `--roots` and `--depth` from MacBolt's settings, so the logs land where MacBolt reads them and `BOLT_DATA_DIR` holds. Exit 1 still prints a reply (checks failed, refused): stdout is read first.

| Command | What it does |
|---|---|
| `updates.status` | where the command line is, gh installed and signed in, the launchd agent, the publish setting, the last automatic run |
| `updates.plan` | `plan --json`, each update joined to its last prepare and publish log, with `suggested` (Prepare, Publish or Open the pull request) |
| `updates.runs`, `updates.run {id}` | the run logs, from the state folder and each `sc-update-*` worktree's `.component-updates/`; `id` is a file name |
| `updates.prepare {project, component?}` | guarded, asks first (it runs the project's scripts); the preview is built without running anything, since prepare has no dry run |
| `updates.publish {project, component}` | guarded, destructive; the preview is the command line's own dry-run text; refused before any question when nothing is prepared; gh missing or signed out is a state with its fix |
| `updates.auto {on}` | guarded, destructive; writes `~/Library/LaunchAgents/dev.macbolt.component-updates.plist` (every 1800 s, no RunAtLoad) and `<data dir>/component-updates/auto-run.sh`, then `launchctl bootstrap gui/<uid>`; off boots it out and removes both |

The agent's script reads `componentUpdatesPublish` from settings.json at each run and adds `--publish --yes` only when it is true, so the setting needs no reinstall. `settings.save` accepts `componentUpdatesPublish` (stored only when on) and asks first when it turns it on. The script writes the reply to `last-run.json` and the exit code and time to `last-run.status`. Tests use a fixture command line, a launchctl recorder and a LaunchAgents folder in a temporary directory.

### Sidebar additions

Views under Work, Agents and Dependencies under Agent runtime, and Reports under Library. The six groups are unchanged. `overview.counts` gains `views`, `agents` and `reports`. The palette also finds views and workspaces; picking a workspace switches to it. Its Actions group has the workspace actions, New view, Open the Inspector, Toggle theme, and Install the hook, which opens the Hooks tab on Agents. When the search found more than it sent, the palette says "Showing N of TOTAL".

## Beads

`beads.list` names the projects with a `.beads` folder. `beads.graph {project}` runs `node beads-visualizer/src/cli.mjs graph` from the shared-components checkout (found as for the design system) and takes only an answer marked `beads-graph/1`. That command calls `bd` with `--readonly`. `beads.open {project, path}` opens a file inside the project in the editor.

MacBolt fits the shared screen to `DESIGN.md` from its own files, without changing the copies:

- `routes/planning/beads.css`, loaded after the package's `viz.css`, sets the `--viz-*` names: no card frame, a section title over a heavy rule, a box's group as its whole border, MacBolt's chart colours, and the controls at MacBolt's density.
- `labelCase="sentence"` asks the screen for its own words in sentence case. A bead's title, a label or a name is never changed.
- `renderList` hands the list to `routes/planning/beads-list.tsx`: one `Section` per group and one `DataTable` (id `beads:list`) per section. A click on a row opens the item's details.

The screen in `src/components/beads/` and the parts `empty`, `field`, `native-select`, `toggle` and `toggle-group` in `src/components/ui/` are copies from shared-components: `design-system-manager/components/`. Change them there first, then copy. The drawing and the graph's helpers are the two `shared-components-*.tgz` packages in `vendor/`. They are private packages with no open licence, so review them before this repository is made public.
