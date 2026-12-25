import type { ReactNode } from "react";
import { Go, Mono, fmt, useCall, type ActionDef, type Tone } from "@/components/bolt";
import type { Container, Job, Proc } from "./types";

/** Live screens read again every 15 seconds while they are open. */
export function useLive<T>(cmd: string, args: Record<string, unknown> = {}) {
  return useCall<T>(cmd, args, { refetchInterval: 15_000 });
}

/** A project's name as a link to its screen, or nothing when the row has no project. */
export function ProjectLink({ project, name }: { project: string | null | undefined; name: string | null | undefined }) {
  if (!project) return <span className="text-mute/60">–</span>;
  return <Go to={`/projects/${fmt.enc(project)}`}>{name || project}</Go>;
}

export function ProcLink({ pid, children }: { pid: number; children?: ReactNode }) {
  return <Go to={`/running/${pid}`}>{children ?? pid}</Go>;
}

/** The last lines of a log, as they were written. */
export function LogLines({ lines, label }: { lines: string[]; label: string }) {
  return (
    <pre
      className="max-h-80 overflow-auto border-b border-hair bg-tint px-4 py-2 font-mono text-xs whitespace-pre-wrap"
      aria-label={label}
      tabIndex={0}
    >
      {lines.join("\n")}
    </pre>
  );
}

/** Names in one wrapped line of small type. Used for environment variable names. */
export function NameList({ names }: { names: string[] }) {
  return (
    <p className="border-b border-hair px-4 py-2 font-mono text-xs leading-relaxed break-words">
      {names.join("  ")}
    </p>
  );
}

/** The row's other actions, without the one already offered in its Suggested cell. */
export function others(suggested: ActionDef, actions: ActionDef[]): ActionDef[] {
  return actions.filter((a) => a.label !== suggested.label);
}

export const percent = (n: number) => `${n.toFixed(n < 10 ? 1 : 0)}%`;
export const portText = (port: number | null | undefined) => (port ? `:${port}` : "");

// ── Running ────────────────────────────────────────────────────────────────

export const procTo = (p: { pid: number }) => `/running/${p.pid}`;

export function openServer(p: Proc, port?: number): ActionDef {
  return {
    label: port ? `Open :${port}` : "Open",
    kind: "launch",
    cmd: "running.open",
    args: port ? { id: p.id, port } : { id: p.id },
    project: p.project ?? undefined,
    refresh: [],
  };
}

export function stopProc(p: Proc): ActionDef {
  return { label: "Stop", kind: "change", cmd: "running.stop", args: { pid: p.pid }, tone: "stop", project: p.project ?? undefined };
}

const DAY = 86_400;

/** The one next step for a row of the Running screen. */
export function suggestProc(p: Proc): ActionDef {
  if (p.kind === "server") {
    // A server nobody's project owns that has run for days is most likely left over.
    if (!p.project && p.upSeconds > 2 * DAY) return stopProc(p);
    // A database listens on a port but has no page to open.
    if (!p.url) return { label: "Details", kind: "nav", to: procTo(p) };
    return { ...openServer(p), tone: "go" };
  }
  // It has stopped and waits for the operator: the same button as on Today and Sessions.
  if (p.session?.status === "idle")
    return { label: "Answer", kind: "launch", cmd: "sessions.show", args: { id: p.session.id }, tone: "primary", project: p.project ?? undefined };
  // Working: bring its window forward, as Today and Sessions do. Any other state leads to its transcript.
  if (p.session?.status === "busy" || p.session?.status === "shell")
    return { label: "Show", kind: "launch", cmd: "sessions.show", args: { id: p.session.id }, tone: "go", project: p.project ?? undefined };
  if (p.session) return { label: "Open session", kind: "nav", to: sessionTo(p.session.id) };
  // An agent that has sat idle for days: look at it before it is forgotten.
  if (p.kind === "agent" && p.upSeconds > 2 * DAY && p.cpu < 1) return { label: "Review", kind: "nav", to: procTo(p), tone: "primary" };
  return { label: "Details", kind: "nav", to: procTo(p) };
}

export const sessionTo = (id: string) => `/sessions/${fmt.enc(id)}`;

export function procTone(p: Proc): Tone | undefined {
  if (p.exposed && p.kind === "server") return "warn";
  const s = p.session?.status;
  return s === "idle" ? "act" : s === "busy" || s === "shell" ? "go" : undefined;
}

// ── Containers ─────────────────────────────────────────────────────────────

export const containerTo = (c: { id: string }) => `/containers/${fmt.enc(c.id)}`;
export const composeTo = (name: string) => `/containers/${fmt.enc(`compose:${name}`)}`;
export const imageTo = (id: string) => `/containers/${fmt.enc(`image:${id}`)}`;

export function containerActions(c: Container, canRestart: boolean): ActionDef[] {
  const project = c.project ?? undefined;
  const out: ActionDef[] = [];
  if (c.running && c.hostPorts.length) out.push({ label: "Open", kind: "launch", cmd: "containers.open", args: { id: c.id }, project, refresh: [] });
  if (!c.running) out.push({ label: "Start", kind: "change", cmd: "containers.start", args: { id: c.id }, tone: "go", project });
  if (c.running && canRestart) out.push({ label: "Restart", kind: "change", cmd: "containers.restart", args: { id: c.id }, project });
  if (c.running) out.push({ label: "Stop", kind: "change", cmd: "containers.stop", args: { id: c.id }, tone: "stop", project });
  return out;
}

export const containerFailed = (c: Container) => !c.running && (c.state === "dead" || (c.exitCode != null && c.exitCode !== 0));

export function suggestContainer(c: Container): ActionDef {
  const project = c.project ?? undefined;
  if (containerFailed(c)) return { label: "Open log", kind: "nav", to: containerTo(c), tone: "primary" };
  if (!c.running) return { label: "Start", kind: "change", cmd: "containers.start", args: { id: c.id }, tone: "go", project };
  if (c.hostPorts.length) return { label: "Open", kind: "launch", cmd: "containers.open", args: { id: c.id }, tone: "go", project, refresh: [] };
  return { label: "Logs", kind: "nav", to: containerTo(c) };
}

export function containerStateTone(c: Container): Tone {
  if (c.running) return "go";
  if (containerFailed(c)) return "stop";
  if (c.state === "paused" || c.state === "restarting") return "warn";
  return "none";
}

// ── Background jobs ────────────────────────────────────────────────────────

export const jobTo = (j: { id: string }) => `/jobs/${fmt.enc(j.id)}`;

const NOT_YOURS = "MacBolt only starts and stops your own jobs.";

export function startJob(j: Job): ActionDef {
  return {
    label: j.loaded ? "Run now" : "Load",
    kind: "change",
    cmd: "jobs.start",
    args: { id: j.id },
    project: j.project ?? undefined,
    disabled: !j.canControl,
    reason: j.canControl ? undefined : NOT_YOURS,
  };
}

export function stopJob(j: Job): ActionDef {
  return {
    label: "Stop",
    kind: "change",
    cmd: "jobs.stop",
    args: { id: j.id },
    tone: "stop",
    project: j.project ?? undefined,
    disabled: !j.canControl || j.pid == null,
    reason: !j.canControl ? NOT_YOURS : j.pid == null ? "It is not running." : undefined,
  };
}

export function suggestJob(j: Job): ActionDef {
  if (j.failed) return { label: j.stdoutPath || j.stderrPath ? "Open log" : "See why", kind: "nav", to: jobTo(j), tone: "primary" };
  // A job that is not loaded never runs: loading it is the next step. A healthy waiting job needs nothing.
  if (j.canControl && !j.loaded && !j.disabled) return startJob(j);
  return { label: j.canControl && (j.stdoutPath || j.stderrPath) ? "Open log" : "Details", kind: "nav", to: jobTo(j) };
}

export function jobStateTone(j: Job): Tone {
  if (j.failed) return "stop";
  if (j.pid != null) return "go";
  if (!j.loaded) return "warn";
  return "none";
}

export function PathText({ children }: { children: ReactNode }) {
  return <Mono className="break-all">{children}</Mono>;
}
