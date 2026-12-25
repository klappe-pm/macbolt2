# Using MacBolt 2

## Start the day

Open **Today**. It shows, in this order: what is waiting for you, where you stopped in each project, what you can start, and what is running. Each row has the next action beside its name. **Yesterday**, **Plan**, **To-dos** and **Calendar** are the tabs next to it.

**Needs you**, also behind the bell, collects every waiting session, failing check, unpushed branch, drifted file and due item. Only rows that ask something of you count toward the bell; a repository that is merely behind its remote or a domain that renews by itself sits under **Later**. **Dismiss** puts a row aside for good and **Snooze a day** until tomorrow; the **Dismissed** tab lists both, with **Bring back** on each. A dismissal is tied to one state of one thing, so dismissing "behind" never hides a conflict in the same repository later.

When a source is slow, the overview shows its last answer and says so at the top: "Reading repositories again. Shown as of 3 min ago." An answer more than a day old is called out plainly, so an old list is never taken for a fresh one.

Press **⌘K** to find anything by name: screens, projects, sessions, prompts, commands, pull requests, plan items, to-dos, spaces, setups, repositories and their checked-out branches, running servers (by port too), containers, background jobs, skills, rules, hooks, agents, accounts, domains, views and workspaces. When there are more matches than it shows, it says so; type more to narrow them. **Actions** in the same list saves, renames, duplicates or deletes the current workspace, saves a new one, makes a new view, opens the Inspector, changes the look, and opens the **Hooks** tab on Agents to install the hook. Press **⌘\\** to fold the sidebar.

## The window

Closing the window hides it; MacBolt keeps running, so the next look is instant. Click the Dock icon to bring it back, or press the shortcut from **Settings → Shortcut** (a combination such as `option+space`; it hides the window again when it is already in front). **⌘Q** quits. **⌘+** and **⌘-** make the text bigger or smaller. The window opens where you left it, at the same size.

## Set a context

The control at the top left says which project or space you are working in. Choosing one filters the lists.

Anything that starts something (a session, a server, a terminal) runs in that context. A row that belongs to a project runs there without asking. With no context set, or a space of several projects, MacBolt asks which one first, so nothing launches in the wrong place: type a few letters and press Enter to take the first match. If a saved context's project is removed from this Mac, the context is cleared and a message says so.

You can also set it from where you are. A project's page and a space's page have **Set as context** at the top. When that project or space is already the context, the button reads **Clear context**. Two projects with the same name show their parent folder in the picker, so you can tell them apart.

While a context is set, **This context only** sits beside it. Turn it on to show only the context's rows in every list and panel; turn it off to show everything again. A table's own **show all** and **Show … only** line above it flips the same setting.

The button beside the bell cycles the look: light, dark, then **Match the Mac**. Its tooltip names the next one.

## What a button does

| Colour | Meaning |
| --- | --- |
| Blue | The suggested next step |
| Green | Running, or opens something that is running |
| Red | Stops or removes something |
| White | Other actions |

Before anything is published, overwritten, stopped or deleted, MacBolt shows the exact command and waits for you to confirm.

That includes project scripts and spaces: a script whose name or contents look like they delete, reset or publish something (`clean`, `uninstall`, `deploy`, `rm -rf`) asks first. The check reads words, so a harmless script may ask, and one with an innocent name that calls another file will not.

## Spaces

A space is one or more projects with what should open for them: terminals, windows, folders, links, documents and sessions. Every project already has a simple one. To make your own, open **Spaces**, choose **New space** and name it in your own words. Opening it starts everything in it, in order, with each project's own folder access and signed-in accounts. A server or agent that is already running in one of its projects is left as it is, and **Stop space** on the space's page stops them all after showing you which.

## Projects, repositories and pull requests

- **Projects**: what each project can run, what is running, its recent work and its agent files.
- **Repositories**: what to pull, push or commit. A new branch is published under its own name. A pushed branch with no pull request gets **Open pull request**; the flow's **Pull request** step opens one too.
- **A repository's page**: **Pop** brings a stash back and **Drop** deletes it. **Delete branch** shows only on a merged branch or one whose remote copy was deleted. **Remove** shows only on a clean linked worktree.
- **Pull requests**: yours, those waiting for your review, and merged ones. Lists are kept for five minutes; **Ask GitHub again** reads them now.

Committing everything leaves out files that look like keys.

## Agents

- **Sessions**: resume, read or search past Claude Code and Codex sessions. **Prompt history** has every prompt.
- **Session setups**: a saved way to start a session (tool, model, permissions, folder).
- **Configuration**: skills, rules, hooks, MCP servers, agent files, permissions, models and plugins at each scope. Switch them on or off, edit them, and save to their source. **New** adds a skill, rule, hook or agent definition. MCP servers and plugins are added by their own installers, then adopted from Drift.
- **Save to source** is safe to leave and come back to. Your edits stay in the editor until you save or discard them, shown by an **Unsaved** tag, and they are kept if you open another screen and return. If the file changes on disk while you are editing, a **Changed on disk** bar appears: **Reload** takes the new text and drops your edits, **Keep mine** keeps yours and the next save replaces the newer copy after you confirm. MacBolt never writes over a file that changed since you opened it unless you chose to.
- **Drift**: where a loaded file differs from its source. Compare the two, then keep one.
- **Usage and costs**: by day, project, model and session. Your own price files come first. A model they do not list uses its provider's published price, which ships with MacBolt and shows the day it was checked. A model with neither shows **No price**. With a **Monthly budget** set in Settings, a thin line above the charts shows how much of it this month has used; at 80 per cent **Needs you** gets an amber **Check spend** row, and once over, a red **Over budget** one.

An open session says what it is waiting on. **Needs an answer** (blue) means the agent asked you something or a tool call is waiting for your approval; **Answer** brings its window forward. **Your turn** means it finished and said so; **Resume** brings an open session forward too, and starts the session again once it has ended. In Terminal and iTerm2 the tab the session runs in is picked; other apps, such as Ghostty, are only brought to the front, so look for the session there. A working session is green, and **Show** brings it forward.

## Design system and shared components

**Design system** shows which projects use the shared design system, their version, and what is out of date.

**Component control** switches shared components on or off for a project. It shows the exact change, then sends it as a pull request. It records the choice and installs nothing in the project.

## Accounts, Vercel, Supabase and domains

**Accounts** shows which tools are signed in and how to fix those that are not. To manage DNS records at a registrar, add its API key there. Keys are kept in the macOS Keychain. Namecheap can be read but not changed.

## Settings

Choose your project folders, terminal, editor and appearance. **Sources** shows the folders MacBolt reads your agent configuration, the stratarc engine and model prices from, and lets you point it elsewhere. **Updates** tells you when newer code is on your branch and installs it with one button. **Costs** holds the **Monthly budget**: the estimated spend, in dollars, at which Needs you starts to say so; leave it blank for none.

Until a project folder is set, Today says **No project folder is set** in place of its project list, and every overview screen notes it at the top, rather than showing an empty list.

If your home folder is one of the project folders, MacBolt passes by Desktop, Documents, Downloads, Movies, Music and Pictures, so macOS does not ask for access to them. To include one, add it as a project folder yourself.

## Workspaces

A workspace is how this window is arranged:

- the context and whether lists are filtered to it
- the sidebar's width and which groups are open
- the sizes of split screens and view panels
- the columns of each table
- the screen you were on

It is not a space: a space is what opens for a project, and a workspace is how MacBolt itself looks. The light or dark look is not part of it.

The workspace button sits in the header, next to the context. It shows the workspace's name, or **No workspace**.

- **Save a new one:** arrange the window, open the menu, type a name at the bottom and choose **Save as new workspace**.
- **Save changes:** once you change the arrangement, a dot and the word **unsaved** appear on the button. **Save** writes the changes to the current workspace.
- **Switch:** choose a workspace in the menu, or press **⌘K** and pick it under **Switch workspace**. With unsaved changes, MacBolt asks first: **Save and switch**, **Switch without saving**, or **Cancel**.
- **Manage:** the **…** beside a workspace holds **Rename**, **Duplicate** and **Delete**. Delete asks first.

Workspaces are kept in `~/Library/Application Support/MacBolt/ui/workspaces.json`.

## Views

A view is a page you put together yourself. It is made of panels. Each panel shows one set of data MacBolt reads, such as running servers, costs by day, drift or pull requests. A panel can show it as:

- a table
- a count
- bars by day
- a share, as a ring and a table
- a short list

Open **Views** under Work.

**Starter views.** Four ship with MacBolt: **Agents at a glance**, **Costs**, **Drift and health** and **Running**. Your first change to a starter saves a copy of your own, and you keep working on the copy. **Save a copy** on the list does the same without a change.

**Make a view.**

1. Choose **New view**.
2. Give it a name, and a line on what it is for if you like.
3. Choose **Create view**.
4. Choose **Add panel** and pick the data. The list is grouped by area, and you can type to search it.

**Arrange panels.**

- **Move:** drag a panel by the grip beside its title to another place, in the same row or another one. From the keyboard, open **Panel options** and choose **Move left**, **Move right**, **Move up a row**, **Move down a row** or **Move to new row**.
- **Resize:** drag the rule between two panels in a row. Panels sit side by side when the window is at least 1024 pixels wide; narrower, they stack.
- **Change what a panel shows:** **Panel options** has **Show as**, **Fields**, **Group by**, **Limit** and **Filter…**. A filter can apply to the current context only.
- **Find the rows behind a number:** click a bar or a slice to see the rows behind it, **All others** included; **Clear day** or **Clear** goes back. On a count, **Open** and the list's name go to the full list. When a filter narrows the count, **Show these rows** comes first and shows exactly the rows counted; **Back to the count** returns.
- **See where a panel's data comes from:** **Panel options** → **Inspect this panel** opens the Inspector on that panel's calls only.

A view saves itself as you change it. The line under its name says **Saving…**, then **Saved**. The menu beside the name has **Rename**, **Duplicate** and **Delete**. Delete asks first.

**Export as report** writes the view as a dated Markdown file into a project you choose. The file goes in the project's reports folder: `docs/reports` unless you changed **Reports folder** in Settings. Each panel becomes a heading and a table of its rows, up to 200. If a file of that name is already there, MacBolt asks before replacing it. The report then shows on **Reports**.

## The Inspector

Press **⌘I**, or the inspect button in the header, to see what the current screen asked MacBolt's core. Each call shows:

- the command
- how long it took
- when it ran
- whether it worked

Pick a call to see:

- **From a terminal:** the same command as a `boltctl` line, with **Copy**. `boltctl` is not installed with the app. Build it from the source with `pnpm core:build` in the `app` folder; it lands in `app/target/debug/boltctl`. Put that folder on your `PATH`, or replace `boltctl` at the start of the line with its full path.
- **Arguments** and **Answer:** exactly what was sent and what came back.
- **Run again:** sends it once more and refreshes the screen. A change you confirmed before is shown to you again, and anything that deletes, overwrites or stops asks again.

**Show all** lists the calls of every screen, up to the last 300.

From a view, **Inspect this panel** in a panel's options opens the Inspector on that panel's calls only. **Show the whole screen** goes back to all of the screen's calls. Closing the Inspector lets go of the panel, so it opens on the whole screen next time.

A source on a detail screen that is a file path is a link. Click it to open the file in your editor, at the line when one is given.

## Columns

Every table has a **Columns** button above it: the main lists, the tables on detail screens and the tables in views. What you change is kept per table and saved with the workspace.

- **Resize:** drag the right edge of a column's header. With the edge focused, the Left and Right arrow keys do the same, and Escape during a drag puts the width back.
- **Reorder:** open **Columns** above the table and drag a row by its grip. With the grip focused, the Up and Down arrow keys move it one step.
- **Hide:** untick a column in **Columns**. The button then says how many are hidden. The first column, the name, always stays.
- **Reset:** **Reset** in **Columns** puts the table back as it was.

## The Agents screen

**Agents**, under Agent runtime, lists every Claude Code and Codex session open on this Mac, across all projects, and the subagents each one has started. For each one it shows:

- its project
- its state: **Running**, **Waiting on you**, **Idle** or **Finished**
- how long it has been in that state
- the last tool it used and how many tool calls it made
- how many failed
- what it cost today
- the setup it was started from

The button beside the name is the next step: **Answer**, **Show** or **Resume**. **Stop** ends the agent's process after showing you which one. A row is red when its last tool call failed, and its state then says so, as in **Waiting on you, last tool failed**.

**Start an agent**, at the top, starts a new session from one of your setups. The setups for the current context come first, then those that start wherever the context is, then the rest, the most used first. The first one that can start is already picked. A setup that cannot start says why. **Start** does what **Start** on **Session setups** does: it runs in the setup's own folder, or in the context, and asks which project when there is none or the space has several. With no setups yet, choose **New setup**.

- **Timeline:** every agent's events in time order, by day.
- **Pick an agent:** its trail of events, the subagents it started, and its session.
- **Loaded configuration**, on an agent's page: the files Claude Code or Codex looks for when it starts in that session's folder, its repository and your home, and whether each one is there now. A file that is there opens in the editor. This is not proof of what the session actually loaded: a file added after it started, an import, or a setting that turns a file off is not seen. **Runtime configuration on this Mac**, below it, is what every session on this Mac loads.
- **Pick an event** in the trail to open it on its own page: its time, tool, result, how long it took, its project and folder, and the file and line the hook wrote it to. Below that is the event as the hook wrote it, read-only. What a tool answered, the agent's reply and attachments are left out, a prompt is cut to one line, and anything that looks like a key is hidden. **Back to the trail** and **Open on the timeline** are at the top.

**The hook.** MacBolt learns what an agent is doing from a small hook that Claude Code runs on each event. Until it is installed, a line under the header says **Status is guessed from processes until MacBolt's hook is installed**, and states come from each process and its transcript.

To install it, open the **Hooks** tab and choose **Install the hook**. MacBolt shows what it will do and asks first. Installing:

- writes the hook script to `~/Library/Application Support/MacBolt/hooks/macbolt-hook.sh`;
- saves a copy of your settings in the same folder as `~/.claude/settings.json`, named like `settings.json.macbolt-backup-20261225-093000` (the date and time);
- adds one entry per event to `~/.claude/settings.json`, so Claude Code runs the script on each of 21 events. Hooks you or other tools added stay as they are.

If you have no `~/.claude/settings.json`, it is created, and there is nothing to copy. Nothing else in MacBolt changes that file.

Each event is added as one line to a file for that day in `~/Library/Application Support/MacBolt/events`. The script prints nothing and always lets Claude Code carry on; Claude Code waits at most 2 seconds for it. The events are stored as Claude Code sent them, tool input included, so only you can read the files, and MacBolt deletes those older than 30 days.

To remove it, choose **Remove the hook** on the same tab. MacBolt asks first and saves a copy of the settings file again. Other hooks stay, and so do the script and the events already recorded, until they are 30 days old. Status is then guessed from processes again.

Codex sessions are always read from their processes, because MacBolt does not install a hook for Codex.

## Configuration → Hooks

**Configuration → Hooks** lists every hook your agent configuration source declares in `hooks/hooks.json`, and every hook this Mac or the current project runs that the source does not declare. A hook's command line is never shown, because it can hold anything; a hook is named by its script.

**Where hooks are registered**, at the top, names the three files the screen reads, with the number each holds: `hooks/hooks.json` in the source, `~/.claude/settings.json` on this Mac, and the current project's `.claude/settings.json` and `.claude/settings.local.json`. A hook runs only where a settings file registers it and its script is in place.

**Deployment** says where a hook stands between the source and this Mac. The chips above the table filter by it, with a count for each:

- **Declared and deployed**: in `hooks.json`, registered in `~/.claude/settings.json`, and its script is in `~/.claude/hooks`.
- **Declared, not deployed**: in `hooks.json`, but not registered on this Mac or its script is missing. When it is switched on for this Mac, **Preview sync** delivers it.
- **Deployed, not declared**: this Mac or the project runs it, but the source does not declare it. **Details** opens it in Drift.
- **Deployed, declared foreign**: it runs here and is not in `hooks.json`, but the source's `components.json` lists it as a wanted foreign hook.
- **Not in hooks.json**: the control plane has a row for it, but `hooks.json` has no entry, so nothing registers it.

**Blocks** comes from the Blocks column of `docs/hooks/README.md` in the source: **Yes** for a hook that can stop a tool call, **No** for one that only reports, and **Not documented** for a hook that table does not list. The hook's record shows the README's words about what it blocks.

**Worker sessions** says whether the hook runs in a beads worker session. **Skipped** means its script exits at once when `BEADS_WORKER` is set and the session is in a linked worktree; hover it for the script and line. The update, save and drift hooks are skipped there, so only the coordinating session saves and reports. **Runs** means the script does not check, as the safety guards do not. **Not checked** means there was no script in the source to read.

**This Mac** versus the project: **This Mac** is Yes when `~/.claude/settings.json` registers the hook, which makes it run in every session. When the header's context is one project, a column named after that project says whether the project's own `.claude/settings.json` or `.claude/settings.local.json` registers it, and hooks only that project registers are listed too, with **Open project**. With no project set, or a space with several projects, only the source and this Mac are read, and the screen says so. **In hooks.json** and **Script here** say whether the source declares it and whether its script is in `~/.claude/hooks`.

**Writes** counts the paths the hook's documentation says it writes. They come from its page under `docs/hooks`, from sentences that say it writes, appends, saves or creates something, else from the comment at the top of its script. A lock file it takes is listed with the folder it sits in, such as `<git dir>/source-save-session-end.flock`. **Not documented** means there is no page and no readable script; **None found** means the page names no path that way, which is not proof the hook writes nothing. Click the count to see each path and the file that says so.

## Reports

**Reports**, under Library, lists every dated report on this Mac in one place:

- the Markdown reports commands save into each project's reports folder
- the daily drift reports and drift ledger
- runtime drift records
- the sandbox and session-save logs
- docs reads
- product context receipts
- the control plane's state and receipts
- GitHub settings reports
- the documents in your agent configuration's `local` folder

Each row shows its kind, project, date and path. Filter by kind with the chips at the top, or by project with the header's context. Turn on **Group by project** to see one section per project, newest first in each, with the reports that belong to no project (the drift ledger, the sandbox log) last. The switch is kept in the address, so a grouped list is a link. Open one to read it. Markdown is shown as text with headings and lists, JSON is laid out, and JSONL logs are a table. **Open in editor** and **Show in Finder** are at the top.

The **Sources** tab lists every kind, even those with no files, and where each one is read from. A kind marked **Not deployed** has no files because the hook that writes them is in your agent configuration source but is not registered in `~/.claude/settings.json`, so nothing has written one yet. The button beside it takes you to the fix: **Deliver hook** opens **Configuration → Hooks**, where you sync the hook from your source, and **Install hook** opens the **Hooks** tab on Agents. Then start a session. A kind marked **Empty** has no files for another reason, which the row names.

## Dependencies

**Dependencies**, under Agent runtime, shows what your projects take from the shared sources, and what is out of date. The graph reads left to right:

1. **The cores:** your agent configuration source tree, the design system and shared components.
2. **What each one provides:** skills, rules, hooks, MCP servers, agents, plugins, commands, the design-system version and its parts, and shared components.
3. **The projects that take them.**

An amber line is behind, has drifted, or is switched on in the source but not delivered to the project yet; **Sync project** fixes that. A red one is a shared component the project should have and does not, which nothing here can deliver, or something the project uses that is not in the source. By default the graph groups by kind and shows the projects that most need work. Pick a kind, or **Show all**, to see each component. Click any box to open its screen. The tables under the graph list the same things.

**The cores.** The **Cores** table at the top says whether each core is on this Mac. Each core has its own page: where it lives, its latest version, when the runtimes last synced, and the components it provides. **Open its screen** goes to where you manage it: **Configuration** for the source tree, **Design system** for the design system, and **Component control** for shared components. A core that is not on this Mac is amber, not red: its page says where MacBolt looked and how to fix it.

**Push an update.** Open a project from the graph or the Projects table. **Push updates** lists what it can take:

- **Sync project** brings the project's skills, rules, hooks and other configuration up to the source. It syncs the whole project at once.
- **Upgrade to** a version moves the project to the newest design system.

MacBolt shows the exact command and asks before it runs. Shared components and design-system parts cannot be pushed from here yet. The screen says why, and what to do instead:

- A design-system part moves with the project's design-system version.
- A shared component that is out of date has to be copied into the project by hand; **Component control** only changes which components are switched on.
- A shared component that is missing: copy it into the project and record it in `shared-components.json`, or switch it off for this project in **Component control**.
- A shared component the source does not have: remove it from the project's `shared-components.json`, or add it to shared components.

## When something looks wrong

| What you see | What to do |
| --- | --- |
| A list says a source is still being read | Wait a few seconds; it fills in by itself |
| "This screen hit a problem" | Press **Try again**, or **Go to Today**. The rest of the window keeps working |
| "Couldn't refresh …" at the bottom right | The last answer stays on screen; the next refresh tries again |
| A red message about something that did not work | It stays until you close it. **Activity → What MacBolt ran** keeps every command MacBolt sent, with its output, until you clear it |
| macOS asks for access to a folder | The screen waits until you answer. Saying no only hides that folder |
| "Another source update is in progress" and nothing is running | A sync was cut off. Remove the empty `.control-plane-write-lock` folder it names |
| Pull requests are missing | Check GitHub in **Accounts** |
| A new version is worse | **Settings → Updates → Put it back**, or `scripts/install.sh --rollback` |
| Newer code is on the branch | **Settings → Updates → Update now**, or `scripts/install.sh --update` |
| "Status is guessed from processes until MacBolt's hook is installed" on Agents | Open the **Hooks** tab and choose **Install the hook**. Until then, states come from each process and can lag |
| A panel says its data source is not available any more | That data was renamed or removed in this version. Choose **Remove**, then add it again from **Add panel** |

Your data is in `~/Library/Application Support/MacBolt`. Removing the app leaves it there.
