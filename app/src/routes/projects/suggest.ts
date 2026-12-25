import { fmt, type ActionDef, type Tone } from "@/components/bolt";
import type { Project } from "./types";

export const projectPath = (id: string) => `/projects/${fmt.enc(id)}`;
export const repoPath = (id: string) => `/repos/${fmt.enc(id)}`;
/**
 * The commits behind one bar of the chart, and behind one contributor. Both land on the record's
 * commits section: the chart and the contributors sit in the side column, which stacks below the
 * main one on a narrow window, so without the hash the change would happen off screen.
 */
export const dayTo = (id: string, day: string) => `${projectPath(id)}?day=${encodeURIComponent(day)}#recent-commits`;
export const authorTo = (id: string, author: string) => `${projectPath(id)}?author=${encodeURIComponent(author)}#recent-commits`;
/**
 * A commit time in UTC, so rows sort by the moment and not by the text of each committer's offset.
 * Still a date in words, so the table's filter box matches "2026-12-20".
 */
export const timeOf = (at: string | null | undefined) => {
  const t = at ? Date.parse(at) : Number.NaN;
  return Number.isNaN(t) ? null : new Date(t).toISOString();
};

/**
 * The one next thing to do with a project, in this order: push what is unpushed, look at what has
 * changed, pull what is new, open what is running, start its dev script, else open a terminal there.
 */
export function suggested(p: Project): ActionDef {
  // Without an upstream the repository screen offers "Publish branch"; the word is the same here.
  if ((p.unpushed ?? 0) > 0) return { label: p.upstream ? "Push" : "Publish branch", kind: "nav", to: repoPath(p.id), tone: "primary" };
  if ((p.dirty ?? 0) > 0) return { label: "Review changes", kind: "nav", to: repoPath(p.id) };
  if ((p.behind ?? 0) > 0) return { label: "Pull", kind: "nav", to: repoPath(p.id) };
  if (p.isRunning)
    return { label: "Open", kind: "launch", cmd: "projects.open", args: { id: p.id, target: "web" }, tone: "go", project: p.id };
  if (p.devScript)
    return {
      label: "Start dev",
      kind: "launch",
      cmd: "projects.run",
      args: { id: p.id, script: p.devScript.id },
      project: p.id,
      refresh: ["projects", "running"],
    };
  return { label: "Open terminal", kind: "launch", cmd: "projects.open", args: { id: p.id, target: "terminal" }, project: p.id };
}

/** Blue when it needs a push, green when something of it is running, red when a merge is stuck. */
export function rowTone(p: Project): Tone | undefined {
  if (p.conflicts > 0) return "stop";
  if ((p.unpushed ?? 0) > 0) return "act";
  if (p.isRunning) return "go";
  return undefined;
}

export const STATE_TONE: Record<string, Tone> = { active: "go", inactive: "none", archived: "warn" };

export const stateLabel = (state: string | null | undefined) =>
  state ? state.charAt(0).toUpperCase() + state.slice(1) : "Not in registry";

/**
 * The buttons that open a project somewhere. All are launches, so each runs in a context. What is
 * running is not repeated here: the header suggests "Open" for it and every Running row has its port.
 */
export function openActions(p: Project, editor: string | undefined): ActionDef[] {
  const open = (label: string, target: string, extra: Partial<ActionDef> = {}): ActionDef => ({
    label,
    kind: "launch",
    cmd: "projects.open",
    args: { id: p.id, target },
    project: p.id,
    ...extra,
  });
  const remote = p.github ? "GitHub" : "Remote page";
  const out: ActionDef[] = [
    open("Terminal", "terminal"),
    editor
      ? open("Editor", "editor")
      : open("Editor", "editor", { disabled: true, reason: "No editor was found in Applications. Install Visual Studio Code or Cursor." }),
    open("Finder", "finder"),
    p.remoteWeb ? open(remote, "github") : open(remote, "github", { disabled: true, reason: "This project has no remote." }),
  ];
  return out;
}
