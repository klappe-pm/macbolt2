<a href="https://macbolt.dev"><img src="assets/github/banner.png" alt="MacBolt: everything you build with, one click from the Dock. Projects, scripts, dev servers, containers, coding agents, background jobs and workspaces, in one Mac app."></a>

<h1 align="center">MacBolt</h1>

<p align="center">
  Everything you build with, one click from the Dock.
</p>

<p align="center">
  <a href="https://github.com/klappe-pm/macbolt2/actions/workflows/test.yml"><img src="https://img.shields.io/github/actions/workflow/status/klappe-pm/macbolt2/test.yml?branch=main&style=flat-square&label=tests&labelColor=162233" alt="Test status"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/klappe-pm/macbolt2?style=flat-square&color=5aa9ff&labelColor=162233&label=license" alt="MIT license"></a>
  <img src="https://img.shields.io/badge/platform-macOS-5aa9ff?style=flat-square&labelColor=162233" alt="Platform: macOS">
</p>

<p align="center">
  <a href="#installation">Installation</a> ·
  <a href="#what-it-does">What It Does</a> ·
  <a href="#how-it-works">How It Works</a> ·
  <a href="#contributing">Contributing</a> ·
  <a href="#security">Security</a>
</p>

---

MacBolt 2 is one window for everything you build with on your Mac: your projects, your Claude Code and Codex sessions, dev servers, pull requests, usage and costs. It shows what needs you next, and where you stopped.

<p align="center">
  <img src="site/assets/screens/v2-projects.png" width="860" alt="MacBolt 2's Projects screen: six projects, each with its suggested next step, branch, commits to push, running port and last commit">
</p>

## Installation

```sh
curl -fsSL https://macbolt.dev/install.sh | bash
```

It downloads the source, runs its tests, builds MacBolt 2 and installs it in Applications. Allow up to ten minutes the first time. [Read the script](site/install.sh) first if you like; it is short.

| You need | How to get it |
|---|---|
| A Mac with a current macOS | Each change is tested on macOS 26. |
| Command Line Tools | `xcode-select --install` |
| Rust | `brew install rustup && rustup default stable` |
| pnpm | `brew install pnpm` |
| About 3 GB of free space | For the source and what is built from it. |

`gh`, `vercel`, `supabase`, Docker, Claude Code and Codex are optional. MacBolt shows what they know, with the sign-in each already has.

From a checkout:

```sh
git clone https://github.com/klappe-pm/macbolt2.git
cd macbolt2/app
scripts/install.sh
```

**Update:** run the same command again, or choose **Update now** in Settings, Updates. Your settings stay, and the version you had is kept so you can put it back.

**Uninstall:**

```sh
curl -fsSL https://macbolt.dev/uninstall.sh | bash
```

Or from a checkout, `./scripts/uninstall.sh`. It removes the app, the source the installer keeps, its background job and its hook in `~/.claude/settings.json` (a copy of that file is saved first), its Dock tile, its preferences and the permissions macOS granted it. MacBolt 1 is removed too. In a terminal it asks before deleting your commands and settings, and asks again before deleting DNS keys saved in the Keychain. `--all` deletes both without asking; `--keep-settings` keeps both. Through `curl | bash` it cannot ask, so it keeps them unless you add `-s -- --all`.

## What It Does

| Screen | What you get |
|---|---|
| **Today** | What is waiting for you, where you stopped in each project, what you can start and what is running. |
| **Needs you** | Waiting sessions, failing checks, unpushed branches and due items in one list, to act on, snooze or dismiss. |
| **Projects**, **Repositories** | What each project can run, what is running, and what to pull, push or commit. |
| **Pull requests** | Yours, those waiting for your review, and merged ones. |
| **Sessions**, **Agents** | Claude Code and Codex sessions, live and past: read, search and resume them. |
| **Running** | Dev servers by port and project, containers and background jobs. |
| **Spaces** | What opens together for a project: terminals, windows, folders, links and sessions. |
| **Usage and costs** | By day, project, model and session, with an optional monthly budget. |
| **Configuration**, **Drift** | Skills, rules, hooks and MCP servers at each scope, and where a loaded file differs from its source. |
| **Accounts**, **Vercel**, **Supabase**, **Domains and DNS** | Which tools are signed in, and what they hold. |

Press `⌘K` to find anything by name. The [guide](app/docs/guide.md) explains every screen.

## How It Works

MacBolt 2 is a native app: a Rust core that reads your Mac, and a React window in Tauri. It has no server or account of its own. Every command the window sends also runs from a terminal with `boltctl`. See [the architecture notes](app/docs/architecture.md).

The earlier app, MacBolt 1, is written in Swift and is still here, in `Sources/`. See [MacBolt 1](docs/macbolt-1.md).

## Contributing

Issues and pull requests are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) first, and follow the [Code of Conduct](CODE_OF_CONDUCT.md). [app/README.md](app/README.md) says how to run and test MacBolt 2.

## Security

MacBolt 2 uses the network. It reads GitHub, Vercel, Supabase and DNS through the sign-in each tool already has, and calls a DNS provider's API only when you have saved a key. It has no telemetry, analytics or crash reports. See [SECURITY.md](SECURITY.md) for the details, and report a vulnerability privately through [GitHub security advisories](https://github.com/klappe-pm/macbolt2/security/advisories/new). In short:

- While it is open, also with its window hidden, it reads your projects, sessions and accounts again about every minute, without a terminal window and without a click.
- Reading a project does not run its code. A design system project's own `ds` program runs only after you choose Allow ds, and you can take that back.
- Anything marked as able to delete, overwrite or publish shows the exact command and waits for you. Other changes run on the click, and Activity lists what was sent.
- DNS provider keys are saved in your macOS Keychain and handed to `curl` through standard input, so they do not show in the process list.
- The Claude Code hook is optional. Its files stay on this Mac, readable only by you, and are deleted after 30 days.
- Automatic component updates are off until you turn them on.

## License

[MIT](LICENSE). Made by [lappe.ai](https://lappe.ai). Read the [Security](https://macbolt.dev/security), [Privacy Policy](https://macbolt.dev/privacy), [Terms of Use](https://macbolt.dev/terms) and [Legal](https://macbolt.dev/legal) pages. Say hello at hello@macbolt.dev.
