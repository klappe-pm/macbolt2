# Setting MacBolt 2 up on a Mac

The commands that connect MacBolt 2 to Claude Code, the shared components and the agent configuration, in the order they were first run on 2026-12-25 and 2026-12-26. Each one changes something only with `"confirm":true`; without it, the same command prints what it would do and changes nothing. Every step can also be done from the app, on the screen named under it.

All commands use the command line that ships with the app's source:

```bash
B=~/projects/bolt/app/target/debug/boltctl
```

Build it first if it is missing (`cargo build -p bolt-core --bin boltctl` in `app/`).

## 1. Install MacBolt's hook

Lets the Agents screen read real states, tool calls and failures instead of guessing from processes. It saves a copy of `~/.claude/settings.json` beside it first, adds one entry per event (21 events) and leaves every other hook as it is. Events are kept in `~/Library/Application Support/MacBolt/events`, readable only by you, and deleted after 30 days.

```bash
$B hooks.status '{}'
```

```bash
$B hooks.install '{"confirm":true}'
```

In the app: **Agents → Hooks → Install the hook**. To undo it: **Remove the hook**, or `$B hooks.uninstall '{"confirm":true}'`.

## 2. Bring the shared-components checkout up to date

MacBolt reads the component updater (`component-updates/`) and the shared rules (`rules/`) from your shared-components checkout. After either changes on main, fast-forward the checkout. `--ff-only` refuses rather than merge over uncommitted work.

```bash
cd ~/projects/shared-components && git pull --ff-only
```

Check that MacBolt finds both:

```bash
$B updates.status '{}'
```

```bash
$B configstore.status '{}'
```

`updates.status` should say `"via": "checkout"`, and `configstore.status` should show rules with `"via": "checkout"`.

## 3. Turn on the background update check

Every 30 minutes it fetches shared-components and each project, prepares any new component update in a separate worktree beside the project and runs that project's checks. It publishes nothing unless step 5 is on. It is a launchd agent, `dev.macbolt.component-updates`.

```bash
$B updates.auto '{"on":true,"confirm":true}'
```

In the app: **Component updates → Automatic runs**. To turn it off: `{"on":false,"confirm":true}`. If the updater ever moves (for example from a temporary worktree to the checkout), turn it off and on again so it points at the new place.

## 4. Fill and check the configuration store

Imports the agent runtime configuration (runtimes, hooks, permissions, components, models, skills, policies) and the shared rules into MacBolt's own store, `~/Library/Application Support/MacBolt/config-store/`. It only reads `~/agent-runtime-config` and `shared-components/rules`. Files that look like they hold a secret are kept as a checksum only; credentials are stored as references, never values.

```bash
$B configstore.import '{"confirm":true}'
```

Then compare the store with what the source tree delivers today:

```bash
$B configstore.parity '{"confirm":true}'
```

A good result says `"clean": true`. Rules show as `merged` (the text was merged on purpose) or `store-only` (new in shared-components). Running either command again when nothing has changed reports everything `unchanged` and adds no history, so run them again only after changing the source tree or the shared rules.

In the app: **Configuration → Store → Import from the source tree** and **Check parity**.

## 5. Optional: publish updates automatically

With this on, the background check (step 3) opens a pull request in a project for each patch or minor update whose checks passed. A pull request merges on its own only where the project's main branch requires checks to pass; a major update always waits for your approval.

```bash
$B settings.save '{"patch":{"componentUpdatesPublish":true},"confirm":true}'
```

In the app: **Component updates → Publish automatically**. To turn it off, save `false`.

## Not yet: switching delivery to the store

The source tree still delivers configuration to each runtime. Before switching delivery to the store, run the engine comparison (level 2 in [config-store.md](config-store.md)), which compares what each runtime would actually receive. The switch is a separate, guarded step.
