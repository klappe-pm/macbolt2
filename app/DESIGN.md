---
name: "MacBolt"
colors:
  ink: "#0d1420"
  paper: "#ffffff"
  tint: "#f2f5f8"
  hair: "#d5dbe3"
  mute: "#566273"
  blue: "#1456f0"
  blue-soft: "#e3ecff"
  green: "#0a7a43"
  green-soft: "#dff5e8"
  amber: "#8a5a00"
  amber-soft: "#fff1cc"
  red: "#b3261e"
  red-soft: "#fde7e5"
roles:
  primary: "{colors.blue}"
  on-primary: "{colors.paper}"
  primary-container: "{colors.blue-soft}"
  on-primary-container: "#0b2f8a"
  secondary: "{colors.green}"
  on-secondary: "{colors.paper}"
  secondary-container: "{colors.green-soft}"
  on-secondary-container: "#064d2a"
  tertiary: "{colors.amber}"
  on-tertiary: "{colors.paper}"
  tertiary-container: "{colors.amber-soft}"
  on-tertiary-container: "#5c3c00"
  error: "{colors.red}"
  on-error: "{colors.paper}"
  error-container: "{colors.red-soft}"
  on-error-container: "#7a1a14"
  background: "{colors.paper}"
  on-background: "{colors.ink}"
  surface: "{colors.paper}"
  on-surface: "{colors.ink}"
  surface-variant: "{colors.tint}"
  on-surface-variant: "{colors.mute}"
  surface-container-low: "{colors.tint}"
  surface-container: "#e9edf2"
  inverse-surface: "{colors.ink}"
  inverse-on-surface: "{colors.paper}"
  outline: "{colors.ink}"
  outline-variant: "{colors.hair}"
rolesDark:
  primary: "#6f9bff"
  on-primary: "#06122e"
  primary-container: "#14295c"
  on-primary-container: "#d5e2ff"
  secondary: "#3ecf82"
  on-secondary: "#03210f"
  secondary-container: "#0f3b24"
  on-secondary-container: "#c8f3da"
  tertiary: "#f0b93a"
  on-tertiary: "#2a1c00"
  tertiary-container: "#453100"
  on-tertiary-container: "#ffe7a8"
  error: "#ff8a80"
  on-error: "#2d0906"
  error-container: "#5a1712"
  on-error-container: "#ffdad6"
  background: "#0d1420"
  on-background: "#e8edf3"
  surface: "#0d1420"
  on-surface: "#e8edf3"
  surface-variant: "#161f2e"
  on-surface-variant: "#9aa7b8"
  surface-container-low: "#161f2e"
  surface-container: "#1d2838"
  inverse-surface: "#05090f"
  inverse-on-surface: "#e8edf3"
  outline: "#e8edf3"
  outline-variant: "#2b3748"
typography:
  body-medium: { fontFamily: "'Geist Variable', -apple-system, system-ui, sans-serif", fontSize: "0.8125rem", fontWeight: 400, lineHeight: 1.4 }
  label-small: { fontSize: "0.625rem", fontWeight: 700, letterSpacing: "0.08em" }
  title-medium: { fontSize: "1.0625rem", fontWeight: 800 }
  code: { fontFamily: "'Geist Mono Variable', ui-monospace, Menlo, monospace", fontSize: "0.75rem" }
spacing:
  unit: "4px"
rounded:
  small: "4px"
  medium: "6px"
---

# Design System: MacBolt

This page describes the app as it ships. The values above are the source for `design/ds.css` and `design/tailwind.css`: change them here, then run `pnpm ds:sync`. `src/index.css` gives them the short names used in code. How screens talk to the core is in `docs/architecture.md`.

## Overview

**Creative North Star: "Call sheet, recoloured for action"**

MacBolt looks like a printed call sheet. A near-black band sits on top. Below it are white, ruled tables. Heavy ink rules separate the regions and thin grey rules separate the rows. There are no cards.

Colour is saved for work. It says what to do next, what is running, what to check, and what is failing. Everything else is ink on paper.

The window is dense because one person uses it many times a day, in short visits. A row shows a name, the next step, and then the facts. A click on the row opens the full record.

**Key Characteristics:**
- Ruled tables, not cards or tiles.
- One suggested action per row, right after the name.
- Whole-row tints for state.
- Small type, tight rows, little empty space.
- Light and dark looks with the same meanings.
- Plain words, with the exact command shown before anything destructive.

## Colors

Ink, paper and grey rules carry the page. Four working colours carry meaning. Dark mode has its own value for each role and keeps the meaning.

### The four working colours

| Colour | Name in code | Light | Dark | Meaning |
|---|---|---|---|---|
| Blue | `act` | #1456f0 | #6f9bff | Do this next |
| Green | `go` | #0a7a43 | #3ecf82 | Running, or in order |
| Amber | `warn` | #8a5a00 | #f0b93a | Check this: drifted, missing, late or exposed |
| Red | `stop` | #b3261e | #ff8a80 | Failing or blocked, or a button that stops or removes |

Each has a soft step for tints and tags, and a text colour for that step: `bg-act-soft` with `text-act-soft-on`, and so on.

### Buttons

- **Blue, filled** (`primary`): the next step. Answer, Push, Merge, Add price.
- **Green, filled** (`go`): shows or opens something that is running.
- **Red, outlined** (`stop`): stops, removes or overwrites.
- **White, outlined** (`plain`): optional. This is the default.
- **Ink, filled** (`current`): the choice in force now, in a row of choices.

Not every row has a blue button. When nothing is pressing, the suggested action is white.

### Row tints

- **Blue:** needs you.
- **Green:** running.
- **Amber:** drifted, or needs checking.
- **Red:** failing or blocked. In the command library, a command marked as dangerous.
- **None:** nothing to report.

The tint fills the whole row, at 60% for blue and green and 70% for amber and red. The row's button can have another colour: a red row with failing checks has a white "See checks" button.

Blue also marks your place. The active sidebar item is solid blue. A row you have picked, and a row under the pointer, are soft blue.

### Status

- **Tag:** a short word on the soft colour. "No price", "2 failing".
- **Status:** a coloured dot and a coloured word. "Running", "Missing". The word carries the meaning; the dot repeats it.

The key to the colours sits under the tabs on Today.

### Chart colours

Use them in this order. A sixth series is `mute` grey.

| Series | Light | Dark |
|---|---|---|
| `--chart-1` blue | #1456f0 | #5f8df5 |
| `--chart-2` pink | #e06bb0 | #d6559f |
| `--chart-3` violet | #6a4ce2 | #9887ef |
| `--chart-4` cyan | #0fa3b8 | #17a2b5 |
| `--chart-5` purple | #b0308a | #a848c0 |

The dark steps are picked for the dark ground. Dark `--chart-1` is not the dark button blue. These values live in `src/index.css`, not in the values above. The builder checked this order for colour-blind readers.

A state colour appears in a chart only when the series is that state, such as failed deployments in red.

### Neutral

- **Ink** (`rule`): text, heavy rules, the active tab. It turns light in dark mode.
- **Band:** the header. It is dark in both looks.
- **Paper** (`background`): the page.
- **Tint** (`tint`): the sidebar and column headers.
- **Hair** (`hair`): the thin rules between rows.
- **Mute** (`mute`): field names, notes and counts.

### Named Rules

**The One Meaning Rule.** A colour that means a state is never used as decoration. If a colour does not say one of the four things above, use ink, grey or white.

**The Words First Rule.** Colour never stands alone. A button, tag or status always has a word.

## Typography

**Body font:** Geist Variable, with the system font behind it. **Mono font:** Geist Mono Variable, with `ui-monospace` behind it. Both ship with the app.

The page base is 13px, set on `html`. So `1rem` is 13px, and every `rem` size is smaller than it would be on a 16px page. Digits are the same width everywhere, so numbers line up.

### Hierarchy

Sizes as they appear on screen:

- **Screen title** (17px, 800): one per screen.
- **Body** (13px, 400, line height 1.4): table cells and values. Names in the first column are 700. Field values are 600.
- **Section title** (11px, 800, uppercase, 0.1em): the heading of a ruled block.
- **Column header** (10px, 700, uppercase, 0.08em): table headers. Sidebar groups are the same with 0.1em.
- **Small** (`text-xs`, 9.75px): button labels, tags, notes and mono text.

The `rem` sizes under `typography` above assume a 16px page. Screens do not use those classes. Use the sizes listed here.

### Mono

Use mono for paths, branches, commands, ids, versions and the source column. Use Geist for names, dates, counts and money.

## Layout

One spacing step is 3.25px on screen: Tailwind's `0.25rem` step at the 13px base. The 4px `spacing` unit above is the same step on a 16px page. The left edge of every title, section and first column is 4 steps in.

### Header

A dark band, `h-11`, about 36px high. It drags the window. From the left: room for the window buttons, the bolt icon (goes to Today), the sidebar button, Back and Forward (dimmed when there is nowhere to go; hidden on a narrow window), the context filter. From the right: the bell with its count, the light or dark button, and Find (Command-K).

The context filter is outlined when nothing is set. It turns solid green when a space or project is set. The context decides where launches run and which rows tables show.

### Sidebar

200px wide on the grey tint, with a 2px ink rule on its right. It folds to a strip of icons, about 36px, with the button or Command-\\. Labels then show as tooltips.

There are six groups: Work, Live, Changes, Agent runtime, Connections, Library. Each group folds. Sub-items stay hidden until their parent is opened. Counts sit at the right. `src/app/nav.ts` is the whole list.

### Page frame

Every screen uses `Page`: a title, one line that says what it is for, buttons on the right, then tabs if there are any. A 2px ink rule closes it. The active tab is solid ink. Only the content below scrolls. Detail screens start with breadcrumbs.

Inside, use `Section` for each block: an uppercase title, a note or buttons on the right, a 2px rule, then the content. Use `Split` when a screen needs a side column. The side column is 30% wide and at least 340px. It drops below the main column when the window is under 1280px.

### Phone width

The window can be as narrow as 380px.

- **Under 768px:** the sidebar becomes a drawer behind a menu button. Find becomes an icon. The line under the title is cut to two lines. Two or more page buttons get their own line. The name column wraps to two lines and takes at most 46% of the width, so the suggested action stays in view.
- **In a narrow column (about 545px or less), or on a phone:** in a `FieldTable`, the source moves under the value.
- **Charts of steps:** a `Flow` narrower than 560px runs down the page, unless it has more than two rows of branches.
- **File differences:** `DiffView` goes from two columns to one under 560px.

Tables still scroll sideways. They do not turn into cards.

## Elevation & Depth

The page is flat. Rules and tints make the regions. Nothing on the page itself casts a shadow.

Only things that float above the page have depth. Menus and popovers have a thin ring and a medium shadow. The phone drawer has a large shadow. Dialogs have a thin ring over a 40% black cover.

**The Flat Page Rule.** If it scrolls with the page, it has no shadow.

## Shapes

Corners are nearly square. At the 13px base, tags, tabs, filter chips and sidebar items are about 3px. Table buttons and dialogs are about 4px. Inputs and menus are about 5px. These come from `--radius` in `src/index.css` at the 13px base. Screens do not use the `rounded` values above. Only dots, switches and the bell's count are round.

Rules come in two weights. The 2px ink rule separates regions. The 1px hair rule separates rows. Column headers close with a 1px ink rule.

## Components

### ActionButton

Small, bold and direct. The label is a verb that names the result: "Push 84 commits", "Open :1420", "Remove folder".

- **Size:** about 20px high in tables (`xs`), about 23px under an empty state (`sm`).
- **Hover:** filled buttons fade to 85%. Outlined buttons take a soft fill.
- **Focus:** a visible ring in the button blue.
- **Disabled:** half strength. A tooltip says why.
- **Kinds:** `nav` goes to a screen. `launch` starts or opens something in a context. `change` alters something.

`ActionButton` runs the launch guard and the confirm step, so use it for every action. A form that must collect values first uses `useRunAction`, which runs the same steps.

### DataTable

The main part of the app. Every list screen is one.

- **Name first.** The first column is the thing itself. It is bold and links to its record.
- **Suggested second.** On list screens the next column is `Suggested`, with one button. Tables of plain facts, such as commits, images or reviewers, leave it out. So does Activity, a log that starts with the time.
- **One value per cell.** Do not join two facts in one cell. Add a column.
- **Short headers.** One or two words: "Since", "Branch", "Est. cost".
- **Numbers right.** Counts, sizes and money align right.
- **Blank is a dash.** An empty cell shows a quiet "–". Use `hideBlank` to drop a column while no row has a value.
- **Sideways scroll.** Cells stay on one line and are cut at 360px. The table scrolls sideways inside its section.
- **Pinned first column.** The name stays in view while the rest scrolls. Its cell is solid, with the row's tint mixed in.
- **Click a row** to open its record. Enter does the same. Rows with nowhere to go are not clickable.
- **Sort** by clicking a header: up, down, off. Blanks go last.
- **Filter box** above the table when there are more than 12 rows.
- **100 rows** at a time, then "Show more" or "Show all".
- **Context:** pass `projectOf` when rows belong to a project. The table then shows only the current context and says how many rows it hid.

### FieldTable

The main part of a detail screen. One row per field, with four parts: field, value, source, action.

- **Field:** grey, normal weight.
- **Value:** semibold ink.
- **Source:** small grey mono. The file or command the value came from.
- **Action:** at the right. The button that changes this value.

When its container is wider than about 624px the columns have fixed widths, so they line up from one section to the next.

### Links

Names with their own screen are `Go` links: ink text with a grey underline that turns blue on hover.

### Filter chips

Small outlined buttons for one choice out of a few. The current one is solid ink. Filters stay in the address, so a filtered list can be linked and Back works.

### Charts and flows

`Bars` and `Lines` show history by day. `Donut` shows shares, for up to six slices, with a table beside it. `Flow` shows order: what leads to what. Its boxes use the soft colours with a border in the full colour. Charts do not animate. Legends are ink text with a coloured square.

### Launch guard

An action of kind `launch` always runs in a context. A row that carries its `project` runs there and never asks. Otherwise the header's context is used; when that is a space of more than one project, a dialog asks which of those projects, and the window keeps the space. If the header has none, a dialog asks "Which context should this run in?". The project the row belongs to is offered first and marked. "Keep this as the context for the window" is ticked. Cancel starts nothing. The list is a real listbox: Arrow keys move the highlight and Enter takes it, so a few typed letters and Enter is enough.

While an action runs its button is disabled and shows a spinner; a second click does nothing. Every change and launch is written to a log on this Mac ("What MacBolt ran" on Activity, the last 300, with output clipped to 4000 characters and anything that looks like a key blanked).

`change` actions do not ask for a context. Starting a container or a background job is a `change`.

### Confirm step

The core answers every launch or change with a preview before it acts. When the preview is marked destructive, a dialog opens:

1. The action's name as a question: "Merge?"
2. One sentence on what will happen.
3. "This command will run", with the exact command and its folder.
4. Cancel, and a filled red button with the action's name.

Destructive means it stops, deletes, overwrites, pushes, merges or publishes. Project scripts that look like they delete, reset or publish are treated the same way. The step depends on the preview, not on the button's colour: a blue Push asks too.

A short message at the bottom right says how it went. A failure stays until it is closed, with the first 400 characters of the output; a success fades by itself.

### Loading, empty and error

- **Loading:** a spinner and what is being read: "Reading your projects…". After 8 s a second line says this can take a while the first time; after 30 s, how long it has been. Today keeps its frame and fills in block by block.
- **A failed refresh:** a table that already has an answer keeps it, and one message says the refresh failed (once per command every five minutes). `Problem` is for a screen that has nothing to show.
- **A broken screen:** a rendering fault shows "This screen hit a problem" with the message, "Try again" and "Go to Today" in the screen's place; the header and sidebar keep working.
- **Still reading:** when some sources are slow, a line under the header names what is not shown yet. An empty list is not called empty until its source has answered.
- **Empty:** a bold line that says what is missing, a line on what would appear here, and one button when there is something to do.
- **Not available:** a tool that is not installed or signed in is an empty state with its fix. It is not an error.
- **Error** (`Problem`): a soft red box with what failed, the message in mono, and "Try again".

### Motion

Very little. The sidebar folds in 150ms. Dialogs and menus fade in 100ms. With reduced motion set on the Mac, both are instant.

### Workspace switcher

A workspace is how the window is arranged: context, sidebar, panel sizes and columns. It is not a Space. The switcher sits in the header, right after the context control.

- **Button:** a layout icon and the workspace's name, or "No workspace". Unsaved changes add a small `warn` dot and the word "unsaved". Below md the name folds to the icon, but "unsaved" stays.
- **Menu:**
  - A heading, with one line saying what a workspace is.
  - The current name and a Save button. Save is filled `act` while there are unsaved changes.
  - The saved workspaces. Each one switches on click. The current one has a `go` check and the word "current".
  - Each workspace's options (…): a name box with Rename, then Duplicate and Delete. Delete has the `stop` tone.
  - A name box with "Save as new workspace" at the foot. The button is disabled until a name is typed, and says why.
- **Switching with unsaved changes** asks first: "Switch to X?", with Cancel, "Switch without saving" and "Save and switch".
- **Honest states:**
  - "Reading your workspaces…" while the list loads.
  - "No saved workspaces yet. Arrange the window, then save it below." when there are none.
  - A file that cannot be read is named with the reason.
  - A workspace deleted elsewhere says so, and offers to save the arrangement as a new one.

The palette lists every workspace under "Switch workspace".

### Inspector

A sheet from the right that shows what the current screen asked the core. ⌘I or the header's inspect button opens it.

- **Head:** the title "Inspector", one line on what it shows, and the screen's path in mono.
- **Calls:** a ruled table with Command (mono, bold), Took (ms), At and Result. A failed call has a soft `stop` tint and the word "error". Only this screen's calls are shown; "Show all" shows the rest.
- **A picked call** opens beneath its row:
  - "From a terminal": the `boltctl` line and a Copy button. Where there is no clipboard, the line is selected for ⌘C.
  - "Arguments" and "Answer" (or "Error") in a read-only editor. An answer over 200 KB is cut, and the cut is stated.
  - "Run again", with one line saying what it will do. A confirmed change runs as a change, so it is previewed and asks again.
- **Focus** starts on the title, so a screen reader says where it is. Each row's one control has `aria-expanded`.

### Resizable handle

The rule between two panels that can be resized: the side column of a `Split`, panels in a view's row, and the sidebar's edge.

- **At rest:** the 2px ink rule that separates any two sections. Nothing tells it apart until the pointer is near.
- **Hit area:** 8px wide, centred on the rule.
- **Hover and drag:** the band turns soft `act` and the rule `act`.
- **Focus:** the whole band fills with `act`, so it is plain in both themes. Arrow keys move it; Home and End go to the ends.
- **Sidebar edge:** the same look over the sidebar's own rule, between 140 and 420px. The arrow keys move it 8px. A double-click puts it back to 200px.
- **Label:** every handle names what it resizes ("Resize the side column").
- **No motion.** Sizes are saved when a person moves the handle, not when the window resizes.

Under 1280px a `Split` stacks and has no handle. Under 1024px a view's row stacks.

### Columns menu

Tables with an `id` can be arranged. A small ghost "Columns" button sits beside the filter box. When columns are hidden, it says how many.

- **Menu:** a "Columns" heading with Reset (disabled, with its reason, until something has changed), then one row per column: a grip, a checkbox and the column's name. The name column comes first, stays shown and says "always shown".
- **Move:** drag a grip. From the keyboard, the Up and Down arrows on a grip move one step, and Space picks it up for a longer move.
- **Resize:** drag a header's right edge, no narrower than 56px. The edge is a focusable separator: Left and Right move it 8px, and Escape during a drag puts the width back.
- **Help:** one line at the foot says how to move and resize.
- **Saved:** the settings are kept with the window's layout, so saving the workspace keeps them.

### Panel

One piece of a view: a dataset shown one way. A panel is a ruled `Section`, never a card.

- **Head:**
  - A grip to drag the panel to another place.
  - The title in the section label style.
  - A quiet note with the rows shown, of how many, and when they were read.
  - The "Panel options" menu: Show as, Fields, Group by, Limit, Filter…, the Move items and Remove.
- **Disabled choices** stay in the menu with their reason, such as "It is already first in its row".
- **Presentations:** table, count, by day, share and list. A count is a one-row ruled table: title, number, time read and Open. By day is `Bars` over the last 30 days. Share is a `Donut` of the top five and "All others", with a table beside it.
- **Every number leads to rows.** A bar or slice filters the panel to its rows, and "Clear day" or a clear button puts it back. A count opens the list screen, and each row opens its record.
- **Honest states:**
  - a tool that is missing shows its fix;
  - a filter that leaves nothing says so;
  - a panel whose data source is gone says "This panel's data source (…) is not available any more", with Remove.

### Source link

Where a value came from, in the source column of a `FieldTable`. It uses small grey mono, the same as any source.

- **A path** (`~/…` or `/…`, with an optional `:line`) is a link with a quiet underline that turns `act` on hover. A click opens the file in the editor, at the line when one is given. The tooltip says so. The core first checks that the file is in a project, MacBolt's data folder, `~/.claude`, `~/.codex` or the agent-runtime-config tree.
- **Anything else** (a command, a service, "file size") is plain text.
- A click on a source never opens the row it sits in.

### Agent row states

Each agent row has one state word, and its tone follows the word:

| State | Word | Tone |
|---|---|---|
| running | Running | `go` |
| waiting | Waiting on you | `act` |
| idle | Idle | none |
| finished | Finished | none |

- **A failed last tool turns the row `stop`**, whatever its state. The Failures column says "n failed", so the colour always has a word on the same row.
- **Subagents** are indented under their session, with the parent's name in their own column.
- **Suggested** is the one next action: Answer when the agent waits on a question or a permission, Show while it runs, else Resume. Stop is a separate column, with the `stop` tone.
- **Hook line.** A line under the header says how status is read. Until MacBolt's hook is installed it is a `warn` line, "Status is guessed from processes until MacBolt's hook is installed.", with a link to the Hooks tab. Once installed, it gives the last event and today's count.
- **Cost today** is a quiet "–" when it is not known. A tooltip says why: no price, still being read, or counted with its session.

### Dependency graph

A `Flow` from the central cores, through what they provide, to the projects that take it. It reads left to right, in three columns.

- **Boxes:** cores, then kinds or components, then projects. Each box has a label and a short detail ("67 of 89 out of date").
- **Edges** carry the state's tone: none when current or not checked; `warn` when behind, drifted, or switched on but not yet delivered (a sync delivers it); `stop` when a project lacks a component its record expects, or the item is not in the source. A box takes the worst tone of its edges, so red stays rare and means broken.
- **Size:** by default the graph is grouped by kind, with the projects that most need work. With a kind chip, or "Show all", it draws the components themselves, and folds the current ones into a count. A note under the graph says how many are shown and how many are folded.
- **Picking a box** opens that core's, component's or project's screen. The boxes are focusable, and a hidden list repeats them for screen readers. The tables under the graph list the same things, so nothing is reachable only through the picture.
- **Push buttons** are the owning screen's guarded command: "Sync project" or "Upgrade to <version>". Where nothing can be pushed, one sentence says why.
- **A core that is not on this Mac** is a `warn` box that says where MacBolt looked. Its row in the Cores table has a "How to fix" button. It is not an error.

## Do's and Don'ts

### Do:

- **Do** put the name first and `Suggested` second where rows can be acted on.
- **Do** use the tone names (`act`, `go`, `warn`, `stop`) for state and buttons.
- **Do** give every row a place to go, and every shown fact its source where there is one.
- **Do** show the exact command before anything destructive.
- **Do** say what is missing and the one thing to do about it.
- **Do** check each screen in light, in dark and at 390px wide.

### Don't:

- **Don't** use cards, tile grids or hero numbers. Use a ruled table or a `FieldTable`.
- **Don't** mark a row with a coloured side stripe. Tint the whole row.
- **Don't** put two values in one cell.
- **Don't** use green, amber or red for a chart series that is not a state.
- **Don't** use Tailwind's `secondary` for green. Here `bg-secondary` is grey. Use `go`.
- **Don't** write colour values in a screen. Use the names.
- **Don't** call the core straight from a button. Go through `ActionButton` or `useRunAction`, or the guard and the confirm step are skipped.
- **Don't** show an error for a tool that is only missing.
- **Don't** hide a disabled action's reason.
- **Don't** add a shadow to anything that scrolls with the page.
