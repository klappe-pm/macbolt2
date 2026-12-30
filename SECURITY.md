# Security

This policy is also published at [macbolt.dev/security](https://macbolt.dev/security).

## Reporting a problem

Please report a suspected vulnerability privately, through GitHub security advisories: open this repository's **Security** tab and choose **Report a vulnerability**, or go to <https://github.com/klappe-pm/macbolt2/security/advisories/new>. Do not open a public issue for it. Include your macOS version, the steps that show the problem and, if it involves your configuration, the relevant part with anything private removed.

Only the latest release and the `main` branch receive security fixes.

## MacBolt 2

This is the app the web installer installs. Its code is in the `app/` folder.

- **It uses the network.** It reads pull requests and issues through `gh`, projects and domains through `vercel` and `supabase`, and DNS through `dig`, each with the sign-in that tool already has. For Porkbun, GoDaddy, Cloudflare and Namecheap it calls their own API addresses, and only when you have saved a key. To see whether newer code exists it runs `git fetch` in the checkout it was built from. Buttons such as Fetch, Pull and Publish contact whatever their command names. It has no telemetry, analytics or crash reports, and the window itself cannot reach the network.
- **It works in the background.** While it is open, also with its window hidden, it reads your projects, sessions and accounts again, about every minute and more often on live screens, and shows notices. Those reads run tools such as `git`, `gh` and `ps` without a terminal window, and they contact GitHub, Vercel and any DNS provider you saved a key for without a click.
- **Reading a project does not run its code.** MacBolt starts git with the repository's file-system monitor, signature check and filters switched off for these reads. A design system project's own `ds` program runs only after you choose Allow ds for that project, and you can take that back.
- **It does run some tools you keep.** The design system, component and configuration screens run `node` or `python` programs from your own `shared-components` and `stratarc` checkouts, found in the project folders you chose. Treat those folders like installed software.
- **Changes run directly.** A button that changes something runs its command without a terminal window. Anything marked as able to delete, overwrite or publish shows the exact command and waits for you; other changes run on the click. Activity lists what was sent and its result. Git actions you start, such as commit or pull, run that repository's own hooks and filters, as git does in a terminal.
- **What runs is what was shown.** Opening a space or a workspace is refused when it would start something its preview did not list. A pull request is merged only at the commit you were shown.
- **Keys stay in the Keychain.** DNS provider keys are saved in your macOS Keychain and handed to `curl` through standard input, so they do not show in the process list. The window is told only that a key exists.
- **The Claude Code hook is optional.** If you install it, it writes each hook event to MacBolt's folder on this Mac, prompts and tool output included. The files are readable only by you and are deleted after 30 days, when MacBolt next tidies them.
- **Automatic component updates are off until you turn them on.** They add a launch agent that runs every 30 minutes, also when MacBolt is closed. It fetches your projects, prepares updates in separate worktrees and runs those projects' own install and check scripts. Only if you also turn on publishing does it push, open pull requests and let passing patch or minor updates merge by themselves.
- **The installer is a script you can read.** It clones the main branch into `~/Library/Application Support/MacBolt/source`, fetches the libraries the app is built from at the exact versions the repository records, runs the tests, and stops before touching an installed app if one fails. It replaces only an app with MacBolt 2's own identifier.
- **The uninstaller removes only MacBolt.** It takes out MacBolt 2, its source folder, its background job and the Claude Code hooks that run exactly its script, after saving a copy of that settings file. It deletes settings and saved DNS keys only when you say yes or pass `--all`.

## MacBolt 1

MacBolt 1 is the earlier app, in `Sources/`. It installs from a checkout with `./scripts/install.sh`. The rest of this section describes it.

MacBolt runs on your Mac, as you. It needs no administrator rights, makes no network requests and collects nothing. It reads your git folders, the process list and launchd's job list, and it opens apps and terminals when you ask.

Your files in `~/Library/Application Support/MacBolt` are the trust boundary. Anyone who can edit `commands.json` or `settings.json` can decide what a click runs, so protect them like any file that leads to code running as you. MacBolt keeps that folder owner-only (0700) and its files owner-only (0600), and corrects the permissions at every launch.

### Protections in MacBolt 1

- **Commands run where you can see them.** Every command opens in a terminal window with the command printed first. Nothing is run silently.
- **Blanks cannot become commands.** A value typed into a `<placeholder>` is quoted for the spot it sits in: bare, inside double quotes or inside single quotes, so the shell sees one literal value and `$(...)`, backticks, `;`, globs and newlines stay text. A command with blanks that also uses `$(...)`, backticks, `$'...'`, a here-document or a comment is refused, because quoting cannot be guaranteed there. The tests run hostile values through zsh to prove it.
- **Risky commands ask first.** Commands marked ⚠︎ show the exact command and need Run Anyway.
- **Run scripts are private and delete themselves.** Each is written with a random name and owner-only permissions in an owner-only folder, and removes itself as soon as it starts. The folder is also cleared at every launch.
- **Stopping asks first.** Stopping a server, container or job needs a confirmation. A server is stopped with SIGTERM, only among your own processes, and only after MacBolt checks that the same process still holds the port.
- **System jobs are read-only.** MacBolt starts and stops only your own launch agents, through `launchctl` in your user session. Jobs for all users and system daemons are shown, never changed.
- **Only web pages open.** Workspace pages must be `http` or `https` addresses; others are dropped when the file is read. Remote addresses that carry a user name or password are ignored, so a token in a git remote is never shown.
- **The shortcut keeps nothing.** With the shortcut on, MacBolt compares each key typed in other apps with the shortcut character and drops it. It never stores, logs or sends keys.
- **Network exposure is flagged.** A dev server listening on every interface is marked as open to your network.
- **The installer replaces only MacBolt.** It will not overwrite an app named MacBolt with another bundle identifier. The uninstaller removes only apps carrying MacBolt's bundle identifiers, and only Dock tiles with those identifiers or at MacBolt's exact install paths.
- **Reports stay in the project.** A report is saved only when its folder resolves inside the project and the report file is not a link, so a cloned repository cannot redirect the output into another file.
- **Scans run nothing and read little.** Scanning reads git's own files directly and starts no git process. It skips links, hidden folders, and anything that is not a regular file or is larger than a megabyte.
- **Tools run directly.** System tools (`lsof`, `launchctl`, `ps`, `docker`) are started with argument lists, never through a shell. The one exception is a fixed AppleScript line that opens Mission Control to add a Desktop; it contains no outside values.

## Limits worth knowing

- MacBolt is built and signed ad hoc on your Mac. It is not notarized and is not meant to be copied to another Mac.
- Accessibility, if you grant it to MacBolt 1, lets it press keys for you (the Desktop shortcuts) and see keys typed in other apps (the `==` shortcut). A key combination such as ⌥Space does not need it. Leave it off if you use neither.
- Agents in your `runtimes` start with the command you give. Adding an approve-without-asking flag is your choice.
- Reports saved by read-only commands contain whatever the command printed. Check them before committing.
- Project scripts (package.json, Makefile, Procfile and the like) run exactly as written in the project. Running a script from a repository is trusting that repository, as it would be in a terminal.
- The web installer builds the latest code on the `main` branch. If you would rather not pipe a script into a shell, clone the repository and run `app/scripts/install.sh`.
