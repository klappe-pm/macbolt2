# Using MacBolt 2

## Start the day

Open **Today**. It shows, in this order: what is waiting for you, where you stopped in each project, what you can start, and what is running. Each row has the next action beside its name. **Yesterday**, **Plan**, **To-dos** and **Calendar** are the tabs next to it.

**Needs you**, also behind the bell, collects every waiting session, failing check, unpushed branch, drifted file and due item.

Press **⌘K** to find anything by name. Press **⌘\\** to fold the sidebar.

## Set a context

The control at the top left says which project or space you are working in. Choosing one filters the lists.

Anything that starts something (a session, a server, a terminal) runs in that context. With none set, MacBolt asks which one first, so nothing launches in the wrong place.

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

A space is one or more projects with what should open for them: terminals, windows, folders, links, documents and sessions. Every project already has a simple one. To make your own, open **Spaces**, choose **New space** and name it in your own words. Opening it starts everything in it, in order, with each project's own folder access and signed-in accounts.

## Projects, repositories and pull requests

- **Projects**: what each project can run, what is running, its recent work and its agent files.
- **Repositories**: what to pull, push or commit. A new branch is published under its own name.
- **Pull requests**: yours, those waiting for your review, and merged ones. Lists are kept for five minutes; **Ask GitHub again** reads them now.

Committing everything leaves out files that look like keys.

## Agents

- **Sessions**: resume, read or search past Claude Code and Codex sessions. **Prompt history** has every prompt.
- **Session setups**: a saved way to start a session (tool, model, permissions, folder).
- **Configuration**: skills, rules, hooks, MCP servers, agent files, permissions, models and plugins at each scope. Switch them on or off, edit them, and save to their source. **New** adds a skill, rule, hook or agent definition. MCP servers and plugins are added by their own installers, then adopted from Drift.
- **Drift**: where a loaded file differs from its source. Compare the two, then keep one.
- **Usage and costs**: by day, project, model and session. Your own price files come first. A model they do not list uses its provider's published price, which ships with MacBolt and shows the day it was checked. A model with neither shows **No price**.

## Design system and shared components

**Design system** shows which projects use the shared design system, their version, and what is out of date.

**Component control** switches shared components on or off for a project. It shows the exact change, then sends it as a pull request. It records the choice and installs nothing in the project.

## Accounts, Vercel, Supabase and domains

**Accounts** shows which tools are signed in and how to fix those that are not. To manage DNS records at a registrar, add its API key there. Keys are kept in the macOS Keychain. Namecheap can be read but not changed.

## Settings

Choose your project folders, terminal, editor and appearance.

If your home folder is one of the project folders, MacBolt passes by Desktop, Documents, Downloads, Movies, Music and Pictures, so macOS does not ask for access to them. To include one, add it as a project folder yourself.

## When something looks wrong

| What you see | What to do |
| --- | --- |
| A list says a source is still being read | Wait a few seconds; it fills in by itself |
| macOS asks for access to a folder | The screen waits until you answer. Saying no only hides that folder |
| "Another source update is in progress" and nothing is running | A sync was cut off. Remove the empty `.control-plane-write-lock` folder it names |
| Pull requests are missing | Check GitHub in **Accounts** |
| A new version is worse | `scripts/install.sh --rollback` |

Your data is in `~/Library/Application Support/MacBolt`. Removing the app leaves it there.
