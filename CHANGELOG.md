# Changelog

All notable changes to this project are documented in this file. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## Unreleased

Security fixes from a review of the app against SECURITY.md.

- A command with blanks is now also refused when it uses arithmetic (`((`, `$[`), a `${...}` expansion, a subscript holding a blank, a `$` directly before a blank, or a comment that starts a line or follows `;`, `&`, `|` or a bracket. In each of these a typed value could run as a command. If one of your own commands is now refused, move the blank out of that spot.
- A report is no longer started when a folder above the reports folder is a link that leaves the project. Before, no report was written, but an empty folder was made on the other side of the link.
- The check that a report stays inside the project compares the project path as text, so a project name with `*` or `[` cannot widen it under zsh's `glob_subst` option.
- A linked `scripts` or `bin` folder in a project is skipped, like linked script files already were.
- "Open on the Web" drops the query and fragment of the remote address, where a token can sit.
- Tests: the check for personal paths and secrets reported "clean" when it had found some, if there were enough files to scan. It now fails as intended.
- MacBolt 2: a pull request is merged only at the commit you were shown. Commits pushed after that stop the merge.
- MacBolt 2: its data folder is owner-only from the first run, also on a Mac that never had MacBolt 1.
- MacBolt 2: it asks once per project before it runs the project's own `ds` program. Before, a project folder copied from someone else could run its code as soon as MacBolt listed it.
- MacBolt 2: `stratarc`, the design system and `agent-runtime-config` are found in the project folders chosen in Settings, not in one built-in folder.
- MacBolt 2: opening a space is refused when it would start something its preview did not show. Before, a space edited in between ran as it was then, even when it had become one that asks first.
- MacBolt 2: **Stop allowing ds** on a project's page takes Allow ds back.
- `SECURITY.md` and the website's security page describe MacBolt 2.
- The uninstaller also removes MacBolt 2: the app, its background update job and its Claude Code hook. It asks before deleting settings, and again before deleting saved DNS keys.

- `curl -fsSL https://macbolt.dev/install.sh | bash` installs MacBolt 2, and updates it when run again. The source it is built from stays in `~/Library/Application Support/MacBolt/source`, and the uninstaller removes it. MacBolt 1 still installs from a checkout with `./scripts/install.sh`; its guide moved to `docs/macbolt-1.md`.

### MacBolt 2

MacBolt 2 is a new app in `app/`, built with Tauri, with a Rust core and a command-line twin, `boltctl`. It installs beside MacBolt 1.x and shares its settings. `app/docs/guide.md` says how to use it.

#### Added

- Drift also shows what `stratarc drift` finds, such as dead links, conflicting instructions and stale plans, each with its rule, file and what to do. An item both find is one row. When Stratarc is missing, too old or could not finish, the screen says so instead of showing less drift than there may be. The tiers are read from `drift.json` when the source has one.
- Back and Forward: arrows in the header, ⌘[ and ⌘], and the side buttons of a mouse.
- Screens for the day's work, projects and pull requests, sessions, running servers and jobs, agent configuration and drift, usage and costs, the design system, accounts and domains, planning, and spaces. Counts lead to their rows, rows to their record, and a record to the file it came from.
- Views: pages you put together from panels. A panel shows any list MacBolt reads as a table, a count, bars by day, a share or a short list. Panels can be dragged, resized and filtered. A view can be exported as a dated Markdown report. Four starter views ship with it.
- Workspaces: save how the window is arranged (context, sidebar, panel sizes, columns and the open screen) and switch between arrangements from the header. Before a switch, MacBolt offers to save any unsaved changes.
- Resizable side columns and sidebar. Tables let you resize, reorder and hide their columns, and the layout is kept with the workspace.
- The Inspector (⌘I): every command the screen sent to the core, with its arguments, its answer, the time it took and the same call as a `boltctl` line. File paths in detail screens open in the editor.
- Agents: every live Claude Code and Codex session and its subagents, with state, last tool, failures and cost today, plus a timeline. An optional hook makes the state exact. Installing it adds MacBolt's entries to `~/.claude/settings.json`, after saving a copy of that file, and **Remove the hook** takes them out again. Nothing is installed until you choose it.
- Reports: every dated report on this Mac in one list, read from disk. A kind with no files says why, including when the hook that writes it is not registered.
- Dependencies: a graph of what each project takes from the agent configuration source, the design system and shared components, what is out of date, and a button to push an update where one exists.
- Beads: a project's `bd` work queue tied to its roadmap, features, plans and agent files, as a tree, as connections or as a list. Find, filter, sort and group by up to three things. Every item opens its details, with what it waits on and the files it names. It only reads, and it needs `bd`, Node and an up-to-date shared-components checkout; without one it says which is missing.
- Component updates: a screen that lists each project behind on a shared component and carries the new version to it. **Prepare** makes a branch in a worktree beside the project, copies the files in and runs the project's checks; **Publish** opens the pull request. Nothing merges on its own unless the checks passed, the release is a patch or minor, and the project has required checks on GitHub; a major waits for your approval. **Automatic runs** installs a background job that prepares and checks new updates every 30 minutes, and publishes only while **Publish automatically** is on (off by default). Dependencies offers the same steps on behind shared components, and **Update shared components** on a project.
- Workspaces now hold a context, the spaces to open and the agent sessions to start, not only the layout. **Open workspace** shows everything it will launch and asks first; switching still changes only the layout unless you choose **Switch and open**.
- Configuration has a **Store** tab: MacBolt keeps its own copy of the agent runtime configuration (runtimes, hooks, permissions, components, models, skills) with a history of every change, imported read only from the source tree. Rule text comes from the shared rules, one folder per area. A parity check compares the store with the source tree; the source tree still delivers until you switch.
- Configuration → Store: a rules manager. **New project rule** and **Edit** write a rule into the store with a revision. A global rule wins unless a project rule names it under **Overrides a global rule** with the setting on, and the preview names which rules stop applying to which projects. Before saving, a check lists related rules you did not select, from a pre-check and from your local Claude Code CLI (run with no tools); each conflict or needed override must be answered. **Effective rules by project** shows what each project receives and what is overridden. **Export edited rules** writes them to a new branch in a new shared-components worktree, runs the rules' tests and commits locally, never pushing.
- Dependencies: each core (the agent configuration source, the design system, shared components) has its own page, with **Open its screen** to where you manage it. A core that is not on this Mac is shown in amber with how to fix it. Where nothing can be pushed, the page says why and what to do instead.
- Agents: **Start an agent** starts a session from one of your setups, with the setups for the current context first. Each event in an agent's trail opens on its own page, with the line the hook wrote, keys hidden. An agent's page lists the configuration files its runtime looks for in that folder and whether each one is there. Hook events are kept for 30 days.
- **Set as context** on a project or space page, and a **This context only** switch beside the context in the header.
- ⌘K finds views and workspaces, and its **Actions** group saves, renames, duplicates or deletes the current workspace, makes a new view and opens the Inspector.
- Views: **Show these rows** on a filtered count shows exactly the rows counted, and **Inspect this panel** opens the Inspector on one panel's calls.
- Every table has **Columns**, to resize, reorder and hide its columns.
- Reports can be grouped by project.
- Configuration → Hooks says which hooks a beads worker session skips, and lists the lock files a hook takes with the folder they sit in.
- Every action that changes something is previewed with the exact command first, and anything that deletes, overwrites or stops asks before it runs.
- A missing tool or unreadable file is shown as a state with its fix, not as an empty list.

## 1.1.0

- Search everything from Home: projects, the chosen project's scripts, your commands and sections. The arrow keys choose and Return opens it.
- Keyboard: ⌘1 to ⌘6 switch sections, ⌘, opens Settings, ⌘K searches everything, ⌘F finds in the section, ⌘R scans again. In Projects and Commands the arrow keys move through the list and Return opens or runs the highlighted item.
- Pick your own shortcut to open MacBolt: a combination such as ⌥Space, which needs no permission, or any key typed twice.
- Appearance: follow macOS, or always Light or Dark, from Settings or the View menu.
- The Home counts open Running at the matching group.
- Agents show how long they have run, and can be brought forward, shown in Finder or stopped.
- Stop buttons say Stop. Stopping a container says when it has stopped, or that it could not.
- The note about servers open to your network is one line, with the fix in a popover.
- The Commands categories wrap instead of running off the edge. Rows say Run when you point at them.
- The sidebar picks the project commands run in. Lists with no projects offer Add Folder… there and then.
- The header shows when MacBolt last scanned.
- "List dot files" moved from AI Agents to Local Dev.
- The web installer works with the bash that comes with macOS again.

## 1.0.0

The first public release.

- A larger window with a sidebar: Home, Projects, Commands, Running, Background, Workspaces and Settings.
- Projects list their own scripts from package.json, Makefile, justfile, Procfile, Compose files and shell scripts.
- Running shows local servers (with a warning when one is open to the network), Docker and Apple containers, coding agents and Terminal windows.
- Background shows launch agents and daemons, and starts or stops your own.
- Workspaces open a project with its editor, terminal or agent, dev server and pages on the Desktop you choose.
- A setup window on first launch; install and uninstall scripts; a new icon.
- Values typed into command blanks are now always quoted for the shell.
