# How MacBolt is built

MacBolt is a Tauri 2 app: a Rust core that reads this Mac and runs confirmed actions, and a React page that shows it. This page is the contract between the two and the rules every screen follows.

## Layout

| Path | What it holds |
|---|---|
| `crates/bolt-core/` | All logic. No UI code. One module per domain in `src/domains/`. |
| `crates/bolt-core/src/util.rs` | Shared helpers: `run`, `run_with_input`, `guard`, `Preview`, `find_repos`, `data_dir`, `arg`, `open_in_terminal`, `open_in_editor`, `write_private`, `write_keeping_mode`, `secret_set`, `app_version`. |
| `crates/bolt-core/src/bin/boltctl.rs` | Runs any command from the terminal and prints JSON. `-` as the arguments reads them from standard input. |
| `src-tauri/` | The window. Exposes one command, `call`, to the page. |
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

The palette (Command-K) lists screens, projects and contexts itself, and asks `overview.search {q}` for the rest from two characters on: sessions, pull requests, plan items, to-dos, commands, spaces, setups and prompts, each with the screen it opens. While an overview answer has a note with the problem "still reading", the page asks again after 2.5 seconds.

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
