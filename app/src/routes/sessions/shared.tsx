import { useEffect, useState, type ReactNode } from "react";
import { Go, Status, fmt, type ActionDef, type TabDef, type Tone } from "@/components/bolt";
import { cn } from "@/lib/utils";
import type { PromptRow, SessionRow } from "./types";

/** The three screens of this area share one row of tabs. */
export const TABS: TabDef[] = [
  { to: "/sessions", label: "Sessions" },
  { to: "/prompts", label: "Prompt history" },
  { to: "/setups", label: "Session setups" },
];

export const sessionPath = (id: string) => `/sessions/${fmt.enc(id)}`;
/** The record of one agent a Claude Code session started. */
export const agentPath = (sessionId: string, agentId: string) => `/sessions/${fmt.enc(sessionId)}/agents/${fmt.enc(agentId)}`;
export const promptPath = (id: string) => `/prompts/${fmt.enc(id)}`;
export const setupPath = (id: string) => `/setups/${fmt.enc(id)}`;
export const projectPath = (path: string) => `/projects/${fmt.enc(path)}`;
/** The Changes screen of a pull request: its id there is "owner/repo#number". */
export const pullPath = (repository: string, number: number) => `/pulls/${fmt.enc(`${repository}#${number}`)}`;

/** `path` with the page's query, changed by `changes` (an empty value removes the key). */
export function withParams(path: string, params: URLSearchParams, changes: Record<string, string>): string {
  const p = new URLSearchParams(params);
  for (const [k, v] of Object.entries(changes)) {
    if (v === "") p.delete(k);
    else p.set(k, v);
  }
  const query = p.toString();
  return query ? `${path}?${query}` : path;
}

/** The local calendar day of a time, as YYYY-MM-DD; "" when there is none. */
export function localDay(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Opens a file in the editor, at a line when given. The core checks the path first (`inspect.open`). */
export function openInEditor(path: string, line?: number, label = "Open in editor"): ActionDef {
  return { label, kind: "change", cmd: "inspect.open", args: line ? { path, line } : { path }, refresh: [] };
}

/** Shows a file or folder in Finder. The core checks the path first (`inspect.reveal`). */
export function revealInFinder(path: string, label = "Show in Finder"): ActionDef {
  return { label, kind: "change", cmd: "inspect.reveal", args: { path }, refresh: [] };
}

/** One choice out of a few, as filter chips. The current one is solid ink. */
export function Chips<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: { value: T; label: string; count?: number }[];
  onChange: (value: T) => void;
}) {
  return (
    <span role="group" aria-label={label} className="inline-flex flex-wrap items-center gap-1">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          aria-pressed={o.value === value}
          onClick={() => onChange(o.value)}
          className={cn(
            "rounded-sm border px-1.5 py-0.5 text-xs font-semibold whitespace-nowrap",
            o.value === value ? "border-rule bg-rule text-background" : "border-hair text-mute hover:bg-tint hover:text-foreground",
          )}
        >
          {o.label}
          {o.count != null ? <span className="ml-1 font-normal opacity-70">{o.count}</span> : null}
        </button>
      ))}
    </span>
  );
}

type StateOf = Pick<SessionRow, "status" | "waitingFor" | "liveState">;

/** A waiting session that asked something or needs a tool call approved, as opposed to one where it is simply your turn. */
export function needsAnswer(s: Pick<SessionRow, "status" | "waitingFor">): boolean {
  return s.status === "waiting" && (s.waitingFor === "question" || s.waitingFor === "permission");
}

/** Blue when it needs you, green while it works, plain otherwise (your turn, or ended). */
export function statusTone(s: StateOf): Tone {
  if (s.status === "running") return "go";
  return needsAnswer(s) ? "act" : "none";
}

export function statusWord(s: StateOf): string {
  if (s.status === "waiting") return needsAnswer(s) ? "Needs an answer" : "Your turn";
  if (s.status === "running") return s.liveState === "idle" ? "Open, idle" : "Running";
  return "Ended";
}

/** One line more than the word: what the session is waiting on. */
export function statusNote(s: StateOf): string | undefined {
  if (s.status !== "waiting") return undefined;
  if (s.waitingFor === "question") return "The agent asked you something.";
  if (s.waitingFor === "permission") return "A tool call is waiting for your approval.";
  return "The agent finished its turn. Type the next step.";
}

export function StatusCell({ session }: { session: StateOf }) {
  return <Status tone={statusTone(session)}>{statusWord(session)}</Status>;
}

/**
 * The one next action for a session: answer it, show it, or resume it. Every one carries the session's
 * project, so the launch guard offers that project first.
 */
export function suggestedAction(s: SessionRow): ActionDef {
  const project = s.project ?? undefined;
  if (needsAnswer(s)) return { label: "Answer", kind: "launch", cmd: "sessions.show", args: { id: s.id }, tone: "primary", project };
  if (s.status === "running") return { label: "Show", kind: "launch", cmd: "sessions.show", args: { id: s.id }, tone: "go", project };
  // "Your turn": the session is still open, so the core brings its window forward instead of starting one.
  const open = s.status === "waiting";
  return {
    label: "Resume",
    kind: "launch",
    cmd: "sessions.resume",
    args: { id: s.id },
    project,
    disabled: !open && !s.canResume,
    reason: open ? undefined : s.resumeNote || undefined,
  };
}

/** Starts the same prompt again, in the folder it was first typed in. */
export function reuseAction(p: PromptRow, label = "Use again"): ActionDef {
  return {
    label,
    kind: "launch",
    cmd: "prompts.reuse",
    args: { id: p.id },
    project: p.project ?? undefined,
    refresh: ["sessions", "prompts"],
    disabled: !p.folderExists,
    reason: p.folderExists ? undefined : "The folder this prompt was typed in is gone. Open the prompt to use it in another project.",
  };
}

/** A project name that links to the project when MacBolt knows it, plain text when it does not. */
export function ProjectCell({ path, name, known }: { path: string | null; name: string; known: boolean }): ReactNode {
  if (!path || !name) return <span className="text-mute/60">–</span>;
  return known ? <Go to={projectPath(path)}>{name}</Go> : <span title={path}>{name}</span>;
}

/** "claude-opus-5-6" reads better without the vendor prefix in a narrow column. */
export function shortModel(model: string): string {
  return model.replace(/^claude-/, "");
}

/** One row per calendar day from the first to the last, so a day with nothing shows as a gap in a chart. */
export function everyDay<T extends { day: string }>(rows: T[], blank: Omit<T, "day">): T[] {
  if (rows.length < 2) return rows;
  const by = new Map(rows.map((r) => [r.day, r]));
  const out: T[] = [];
  const last = rows[rows.length - 1].day;
  for (const d = new Date(`${rows[0].day}T00:00:00Z`); out.length < 1000; d.setUTCDate(d.getUTCDate() + 1)) {
    const day = d.toISOString().slice(0, 10);
    out.push(by.get(day) ?? ({ ...blank, day } as T));
    if (day >= last) break;
  }
  return out;
}

export const dash = <span className="text-mute/60">–</span>;

/** The value, once it has stopped changing for a moment. Keeps typing from asking the core on every key. */
export function useSettled<T>(value: T, ms = 300): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return settled;
}
