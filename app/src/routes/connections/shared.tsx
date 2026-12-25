import type { ReactNode } from "react";
import { ActionButton, Empty, Go, Mono, Status, fmt, type ActionDef, type Tone } from "@/components/bolt";
import type { Off, Suggest } from "./types";

/** Turns the core's description of a row's next action into a button definition. */
export function toAction(s: Suggest, project?: string | null): ActionDef {
  return {
    label: s.label,
    kind: s.kind,
    to: s.to,
    cmd: s.cmd,
    args: s.args,
    tone: s.tone ?? "plain",
    project: s.project ?? project ?? undefined,
  };
}

/** The Suggested cell: the row's one next action, as a button. */
export function Suggested({ action, project }: { action?: Suggest | null; project?: string | null }) {
  if (!action) return <span className="text-mute/60">–</span>;
  return <ActionButton action={toAction(action, project)} />;
}

/** Reads a cached list again. Runs as an action so the screen refreshes when it is done. */
export function readAgain(cmd: string, args: Record<string, unknown> = {}, refresh?: string[]): ActionDef {
  return { label: "Read again", kind: "change", cmd, args: { ...args, refresh: true }, refresh };
}

const STATE_TONE: Record<string, Tone> = {
  "signed-in": "go",
  "key-stored": "go",
  set: "go",
  "signed-out": "warn",
  unknown: "warn",
};

/** A sign-in state as a dot and a word: green when it works, amber when it needs you, grey otherwise. */
export function StateWord({ state, label }: { state: string; label: string }) {
  return <Status tone={STATE_TONE[state] ?? "none"}>{label}</Status>;
}

export const stateTone = (state: string): Tone | undefined => (state === "signed-out" || state === "unknown" ? "warn" : undefined);

/** A tool that is missing or signed out: what is wrong, the command that fixes it, and the button that runs it. */
export function Unavailable({ off, command = true }: { off: Off; command?: boolean }) {
  const body: ReactNode = off.fix ? (
    command ? (
      <>
        To fix it, run <Mono>{off.fix}</Mono> in a terminal.
      </>
    ) : (
      off.fix
    )
  ) : undefined;
  return <Empty title={off.reason ?? "This is not available"} body={body} action={off.signIn ? toAction(off.signIn) : undefined} />;
}

/** A link to a local project's screen, or a dash when the row has none. */
export function ProjectLink({ project, name }: { project?: string | null; name?: string | null }) {
  if (!project) return <span className="text-mute/60">–</span>;
  return <Go to={`/projects/${fmt.enc(project)}`}>{name ?? project}</Go>;
}

/** "Read 3m ago with `command`": when a section's data was read and how. */
export function ReadNote({ at, cachedAt, command }: { at?: string; cachedAt?: string; command?: string }) {
  const when = cachedAt ?? at;
  if (!when) return null;
  return (
    <span>
      Read {fmt.ago(when)}
      {command ? (
        <span className="hidden md:inline">
          {" with "}
          <Mono>{command}</Mono>
        </span>
      ) : null}
    </span>
  );
}

/** The operator's own day ("2026-12-24") for a moment. */
export function localDay(iso: string | null | undefined): string {
  const d = new Date(iso ?? "");
  if (Number.isNaN(d.getTime())) return "";
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export const yesNo = (v: boolean | null | undefined) => (v == null ? "" : v ? "Yes" : "No");
