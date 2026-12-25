# Product

<!-- impeccable:product-schema 1 -->

## Platform

ios

## Users

A product team of one: a single person doing the product, UX, research, design, technical and engineering work themselves, building LLM-native (with coding agents such as Claude Code, Codex and Cursor's agent) and running several projects at once on one Mac. Confirmed by the owner on 2026-12-24.

The README also addresses people who are new to this or in the middle: nobody should need to know what `launchctl` or `lsof` are to see what they would tell them.

## Product Purpose

MacBolt sits in the Dock. One click opens a window with every git project on the Mac, what each one can run, and everything running right now; another click, or Esc, puts it away. It exists because building with AI tools scatters scripts, dev servers, containers, agents and background jobs across terminals, and the person ends up remembering which command starts what and which port belongs to which project. Success is that they no longer have to hold any of that in their head.

## Positioning

One native Mac window that joins what a project can run with what is running now, across every project, with each process traced back to the project and folder it came from. It is read from the machine as it is (git folders, script files, ports, containers, agent processes, launch agents), with no account, no service and no dependencies.

## Operating Context

Used many times a day in short visits: open from the Dock or a keyboard shortcut (`==` or a recorded one), act, dismiss. Alongside a terminal, an editor, Docker or Apple containers, coding agents, and macOS Desktops (Spaces). Typical visits: find a project, start its database and dev server, start an agent in it, open its workspace on its own Desktop, run a git command, see and stop what is still running.

## Capabilities and Constraints

Six sections, with these names:

- **Home**: counts of local servers, containers, agents and background jobs; the six most recent projects; the commands run last; search across projects, scripts and commands.
- **Projects**: every git project under the chosen code folders, with its branch, the scripts it can run (`package.json`, Makefile, justfile, Procfile, Compose file, `scripts/*.sh`), what is running for it, and buttons for a terminal, the editor, the web page and a coding agent.
- **Commands**: a library of git and dev commands. Blanks such as `<branch>` are asked for; risky commands (title starting with ⚠︎) ask before they run; read-only ones save a dated Markdown report in the project's `docs/reports/`. The library is one JSON file the person can edit.
- **Running**: programs listening on a port with the project each belongs to, a warning when one is reachable from the network, Docker and Apple containers, agents and the folder each works in, terminal windows.
- **Background**: launch agents and daemons, shown as running, waiting or failing; start and stop your own.
- **Workspaces**: per project, the Desktop it opens on and what opens with it (editor, terminal or agent, dev server, pages).

Constraints:

- The app is a native macOS app written in SwiftUI (`Sources/`), targeting macOS 26. Impeccable's platform list has no macOS value, so `ios` above stands for "native Apple platform"; treat every screen as a Mac window with a sidebar, pointer and keyboard, never as a phone screen.
- Design focus for Impeccable is the Mac app (owner's choice, 2026-12-24). The website in `site/` (static HTML and CSS, macbolt.dev) is out of scope unless the owner asks.
- Supports light and dark mode, search and keyboard use.
- Anything destructive asks first. What the person types into a command is quoted.

Direction for content and capabilities (owner's instruction, 2026-12-24): look to the local Product Workbench UI, which the owner names as the main current working version. It is the control-plane console in `~/agent-runtime-config/workbench/control-plane` (started there with `npm start`; its sections and wording live in `src/` and `content/`). Open the running UI, or read that source, before design work on MacBolt. Supporting records: `docs/visual-session-control-plane.md` in that folder, and `~/projects/active/product-workbench/README.md`. Take content and capability direction from it, content most of all. Do not take its visual design, which the owner calls mediocre. Ideas recorded in the vision document, none of them built in MacBolt and none of them decided for it:

- Sessions and agents shown with their relations, live, as a graph and a connected agents view.
- Starting a session from a saved setup (skills, hooks, rules, runtime, model profile and effort level).
- A preview of what a session will load at start, compared with last time, with on and off switches for individual files, skills and rules.
- Rule and skill stores; control at global, organization and project scope.
- A chronological trail of what happened, with the detail underneath, not a dashboard of vanity metrics.
- Value for a solo operator or a small team who have no deep, inspectable governance over agent runtimes today.

Undecided: which of these ideas MacBolt takes on, and in what order.

Direction for the redesign (owner's instruction, 2026-12-24):

- Scope: redesign and refine the Mac app, with better organization and information architecture, project control, workspace management, opening a defined space, configuration options, and the fields that have been added to Product Workbench.
- Process: show mocks first and take the owner's feedback. Build nothing until the owner has approved a mock.
- Design library: use a common design library that lines up with the owner's design-system tooling (`@klappe/design-system` in `~/projects/active/design-system`, whose `ds sync` turns `DESIGN.md` into a spec, CSS variables and a Tailwind theme). The approach the owner chose is the official shadcn/ui React components on React and Tailwind, inside a Tauri desktop shell.
- Decided by the owner on 2026-12-24: the desktop shell is Tauri (Rust backend with macOS's own WebKit renderer), with React and shadcn/ui. Electron was the other option and was not chosen.
- State on 2026-12-24, recorded by the builder: MacBolt 2 is built in `app/` (Tauri, React, shadcn/ui, a Rust core) after the owner asked to see it built and working. It installs beside the SwiftUI app and shares its settings; `Sources/` is untouched. The six sections above describe MacBolt 1.x; what 2 does is in `app/docs/guide.md`.
- Still undecided by the owner: whether MacBolt 2 replaces the SwiftUI app. As first written: this replaces the current native SwiftUI app in `Sources/` and ends "no dependencies" as a literal claim (see Brand Commitments). What the system-reading code in `Sources/System.swift` and `Sources/Discovery.swift` becomes under the new shell is also open.

## Brand Commitments

- The name MacBolt, the bolt mark (`assets/`, `Resources/`), and the tagline "Everything you build with, one click from the Dock."
- A plain-language voice: short sentences, no assumed jargon, technical terms explained by what they would tell you.
- Free and open source (MIT), no dependencies, no account.

## Evidence on Hand

- Real screenshots of the app in `site/assets/screens/`.
- README.md and CHANGELOG.md for confirmed features; current release line 1.1.0.
- The worked example on the website (`site/index.html`): one project, `storefront`, from finding it to wrapping up.
- No testimonials, usage numbers, press or benchmarks exist. Do not invent any.

## Product Principles

1. Nothing to remember: the app reads the machine and shows it, so the person never recalls a command or a port.
2. Everything traces back to a project: a server, a container or an agent is always shown with the project and folder it belongs to.
3. Ask before anything destructive, and show the exact command.
4. Explain, don't assume: a newcomer and an expert should both understand every label.
5. All the detail, not a summary: built for one person who does every job and needs to see and steer the whole machine.
