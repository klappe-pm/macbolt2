# MacBolt 2

One window for everything you run on this Mac: projects, agent sessions, servers, pull requests, agent configuration, usage, Vercel, Supabase and domains. It is a native app with a Rust core and no server or account of its own.

It installs beside MacBolt 1.x and shares its settings.

- Using it: [docs/guide.md](docs/guide.md)
- How it is built: [docs/architecture.md](docs/architecture.md)

## Install

You need Rust (`brew install rustup && rustup default stable`), pnpm (`brew install pnpm`) and the Xcode command line tools.

```sh
pnpm install:app                  # test, build, sign for this Mac, install to /Applications
scripts/install.sh --update       # get the latest code first (needs a clean app folder)
scripts/install.sh --rollback     # put back the version the last install replaced
scripts/install.sh --uninstall    # remove the app; your data stays
```

`--uninstall` removes only the app. `../scripts/uninstall.sh` also removes the background update job, the Claude Code hook and MacBolt 1.x, and asks before deleting settings and saved DNS keys.

An install takes two to three minutes. It stops before touching the installed app if a test fails.

The app is signed for this Mac only. To give it to someone else it must be signed with an Apple Developer ID and notarized, which needs an Apple developer account. Because the signature changes with every build, macOS may ask again for permissions you already gave.

## Work on it

```sh
pnpm app          # the real app, reloading as you edit
pnpm dev          # the screens in a browser at localhost:1420, with real data and no changes allowed
pnpm test         # screen tests
pnpm core:test    # Rust tests
pnpm typecheck
```

Every screen command also runs from a terminal:

```sh
BOLT_DRY_RUN=1 target/debug/boltctl projects.list
```

Some faults only exist in the packaged app, because the content policy, the signature and macOS permissions only apply there. After changing `src-tauri/`, install it and look at the window.

The website's screenshots show made-up projects. `scripts/screens/demo.py` fills an empty folder with them; start `pnpm dev` with that folder as `HOME`, then run `scripts/screens/shoot.mjs`. Never publish screenshots of your own Mac.
