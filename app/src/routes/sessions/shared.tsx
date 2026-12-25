import { useEffect, useState, type ReactNode } from "react";
import { Go, Status, fmt, type ActionDef, type TabDef, type Tone } from "@/components/bolt";
import type { PromptRow, SessionRow, SessionStatus } from "./types";

/** The three screens of this area share one row of tabs. */
export const TABS: TabDef[] = [
  { to: "/sessions", label: "Sessions" },
  { to: "/prompts", label: "Prompt history" },
  { to: "/setups", label: "Session setups" },
];

export const sessionPath = (id: string) => `/sessions/${fmt.enc(id)}`;
export const promptPath = (id: string) => `/prompts/${fmt.enc(id)}`;
export const setupPath = (id: string) => `/setups/${fmt.enc(id)}`;
export const projectPath = (path: string) => `/projects/${fmt.enc(path)}`;

export function statusTone(status: SessionStatus): Tone {
  return status === "running" ? "go" : status === "waiting" ? "act" : "none";
}

export function statusWord(s: Pick<SessionRow, "status" | "liveState">): string {
  if (s.status === "waiting") return "Waiting for you";
  if (s.status === "running") return s.liveState === "idle" ? "Open, idle" : "Running";
  return "Ended";
}

export function StatusCell({ session }: { session: Pick<SessionRow, "status" | "liveState"> }) {
  return <Status tone={statusTone(session.status)}>{statusWord(session)}</Status>;
}

/** The one next action for a session: answer it, show it, or resume it. */
export function suggestedAction(s: SessionRow): ActionDef {
  if (s.status === "waiting")
    return { label: "Answer", kind: "launch", cmd: "sessions.show", args: { id: s.id }, tone: "primary", project: s.project ?? undefined };
  if (s.status === "running")
    return { label: "Show", kind: "launch", cmd: "sessions.show", args: { id: s.id }, tone: "go", project: s.project ?? undefined };
  return {
    label: "Resume",
    kind: "launch",
    cmd: "sessions.resume",
    args: { id: s.id },
    project: s.project ?? undefined,
    disabled: !s.canResume,
    reason: s.resumeNote || undefined,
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
