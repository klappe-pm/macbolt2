import type { ReactNode } from "react";
import { Go, Mono, Status, fmt, useCall, type ActionDef, type Tone } from "@/components/bolt";
import type { Container, ContainerImage, Job, OpenFile, Proc } from "./types";

/** Live screens read again every 15 seconds while they are open. */
export function useLive<T>(cmd: string, args: Record<string, unknown> = {}, enabled = true) {
  return useCall<T>(cmd, args, { refetchInterval: 15_000, enabled });
}

/** A project's name as a link to its screen, or nothing when the row has no project. */
export function ProjectLink({ project, name }: { project: string | null | undefined; name: string | null | undefined }) {
  if (!project) return <span className="text-mute/60">–</span>;
  return <Go to={`/projects/${fmt.enc(project)}`}>{name || project}</Go>;
}

export function ProcLink({ pid, children }: { pid: number; children?: ReactNode }) {
  return <Go to={`/running/${pid}`}>{children ?? pid}</Go>;
}

/** The last lines of a log, as they were written. A named region, so the focus stop has a name. */
export function LogLines({ lines, label }: { lines: string[]; label: string }) {
  return (
    <pre
      className="max-h-80 overflow-auto border-b border-hair bg-tint px-4 py-2 font-mono text-xs whitespace-pre-wrap"
      role="region"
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

/**
 * Reads that did not finish, from the core's `problems`. Shown above the lists, so an empty table is not
 * mistaken for "nothing is running" while one of its sources is missing.
 */
export function Problems({ problems }: { problems: string[] | undefined }) {
  if (!problems?.length) return null;
  return (
    <ul className="space-y-0.5 border-b border-hair px-4 py-1.5 text-xs" aria-label="Reads that did not finish">
      {problems.map((p) => (
        <li key={p}>
          <Status tone="warn">Not fully read</Status> <span className="text-mute">{p}</span>
        </li>
      ))}
    </ul>
  );
}

/** The lines written on one day: the day's date is in the first 40 characters, as the core counts it. */
export const linesOfDay = (lines: string[], day: string | null) => (day ? lines.filter((l) => l.slice(0, 40).includes(day)) : lines);

/** A filter value from the URL when it is one of the screen's options, else the fallback: an unknown value is never applied as another filter. */
export const oneOf = <T extends string>(value: string | null, options: readonly T[], fallback: T): T =>
  (options as readonly string[]).includes(value ?? "") ? (value as T) : fallback;

/** The row's other actions, without the one already offered in its Suggested cell. */
export function others(suggested: ActionDef, actions: ActionDef[]): ActionDef[] {
  // Two links to the same screen under two names ("Review" and "Details") are one action.
  return actions.filter((a) => a.label !== suggested.label && !(a.kind === "nav" && suggested.kind === "nav" && a.to === suggested.to));
}

export const percent = (n: number) => `${n.toFixed(n < 10 ? 1 : 0)}%`;
export const portText = (port: number | null | undefined) => (port ? `:${port}` : "");

// ── Running ────────────────────────────────────────────────────────────────

export const procTo = (p: { pid: number }) => `/running/${p.pid}`;

/** What a row's buttons act on, for a screen reader: the session's name when it has one, else the process name. */
export const procSubject = (p: Proc) => p.session?.name || p.name;

/** Opens the server's page. The core builds the address from lsof and reads no context, so this is a `change` (see openFolder). */
export function openServer(p: Proc, port?: number): ActionDef {
  return {
    label: port ? `Open :${port}` : "Open",
    kind: "change",
    cmd: "running.open",
    args: port ? { id: p.id, port } : { id: p.id },
    project: p.project ?? undefined,
    refresh: [],
    subject: procSubject(p),
  };
}

export function stopProc(p: Proc): ActionDef {
  return { label: "Stop", kind: "change", cmd: "running.stop", args: { pid: p.pid }, tone: "stop", project: p.project ?? undefined, subject: procSubject(p) };
}

/**
 * A terminal in the folder the process runs in. The core takes the folder from lsof, not from here, and never
 * reads a context: so this is a `change`, not a `launch`, and no dialog asks "Which context?" for a server in no
 * project. The same choice as `inspect.open` in components/bolt/source.tsx; a `launch` would only add a question
 * whose answer is thrown away.
 */
export function openFolder(p: Proc): ActionDef {
  return { label: "Open in Terminal", kind: "change", cmd: "running.openFolder", args: { pid: p.pid }, project: p.project ?? undefined, refresh: [], subject: procSubject(p) };
}

/** Opens a file the process writes to. Only a path lsof listed for it is accepted by the core; no context is read. */
export function openProcLog(p: Proc, hint: OpenFile): ActionDef {
  return { label: "Open file", kind: "change", cmd: "running.openLog", args: { pid: p.pid, path: hint.path }, project: p.project ?? undefined, refresh: [], subject: hint.display };
}

const DAY = 86_400;

/** The one next step for a row of the Running screen. */
export function suggestProc(p: Proc): ActionDef {
  return { ...suggestProcStep(p), subject: procSubject(p) };
}

function suggestProcStep(p: Proc): ActionDef {
  if (p.kind === "server") {
    // A server nobody's project owns that has run for days is most likely left over: look at it first.
    // Stopping on age alone is not a suggestion; Stop stays among the row's other actions.
    if (!p.project && p.upSeconds > 2 * DAY) return { label: "Review", kind: "nav", to: procTo(p), tone: "primary" };
    // A database listens on a port but has no page to open.
    if (!p.url) return { label: "Details", kind: "nav", to: procTo(p) };
    return { ...openServer(p), tone: "go" };
  }
  // It has stopped and waits for the operator: the same button as on Today and Sessions.
  // sessions.show reads no context: a `change`, so an agent in no project does not ask "Which context?".
  if (p.session?.status === "idle")
    return { label: "Answer", kind: "change", cmd: "sessions.show", args: { id: p.session.id }, tone: "primary", project: p.project ?? undefined, refresh: [] };
  // Working: bring its window forward, as Today and Sessions do. Any other state leads to its transcript.
  if (p.session?.status === "busy" || p.session?.status === "shell")
    return { label: "Show", kind: "change", cmd: "sessions.show", args: { id: p.session.id }, tone: "go", project: p.project ?? undefined, refresh: [] };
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

/** The agent's state in plain words. */
export const AGENT_STATE: Record<string, string> = { busy: "Working", idle: "Waiting for you", shell: "Running a command" };

// ── Containers ─────────────────────────────────────────────────────────────

export const containerTo = (c: { id: string }) => `/containers/${fmt.enc(c.id)}`;
export const composeTo = (name: string) => `/containers/${fmt.enc(`compose:${name}`)}`;
/** The image screen is keyed on "repository:tag" (or an id), since one id can carry several tags. */
export const imageTo = (ref: string) => `/containers/${fmt.enc(`image:${ref}`)}`;
export const imageRef = (i: { repository: string; tag: string }) => `${i.repository}:${i.tag}`;
/** What a link to an image's screen carries: its name, or its id when it has none (every dangling image is "<none>:<none>"). */
export const imageKey = (i: { id: string; repository: string; tag: string }) => (i.repository === "<none>" || i.tag === "<none>" || !i.repository ? i.id : imageRef(i));

/**
 * An image reference as docker reads it: "postgres" is "postgres:latest" (a registry port is not a tag).
 * A "repo@sha256:" digest names no tag, so it gives null.
 */
export function withTag(ref: string): string | null {
  if (!ref || ref.includes("@")) return null;
  const last = ref.slice(ref.lastIndexOf("/") + 1);
  return last.includes(":") ? ref : `${ref}:latest`;
}

/** The image a screen key names: by "repository:tag" (a bare name meaning its latest tag), or by its id (with or without "sha256:"). */
export function findImage(images: ContainerImage[], key: string): ContainerImage | undefined {
  const bare = key.replace(/^sha256:/, "");
  const tagged = withTag(key);
  return (
    images.find((i) => imageRef(i) === key) ??
    images.find((i) => tagged != null && imageRef(i) === tagged) ??
    images.find((i) => i.id === key || i.id.replace(/^sha256:/, "") === bare || (bare.length >= 12 && i.id.replace(/^sha256:/, "").startsWith(bare)))
  );
}

/** The same rule the core uses for `usedBy` (image_used_by), so the count and the table never disagree. */
export const imageUsedBy = (c: Container, i: ContainerImage) => !!c.image && (i.id.includes(c.image) || withTag(c.image) === imageRef(i));

/** Opens the container's page. The core reads no context, so this is a `change` (see openFolder). */
export function openContainer(c: Container, port?: number): ActionDef {
  return {
    label: port ? `Open :${port}` : "Open",
    kind: "change",
    cmd: "containers.open",
    args: port ? { id: c.id, port } : { id: c.id },
    project: c.project ?? undefined,
    refresh: [],
    subject: c.name,
  };
}

export function containerActions(c: Container, canRestart: boolean): ActionDef[] {
  const project = c.project ?? undefined;
  const subject = c.name;
  const out: ActionDef[] = [];
  // Only a page is worth opening: the core leaves `url` empty for a database's port.
  if (c.running && c.url) out.push(openContainer(c));
  // Starting a container is a change, as DESIGN.md says: it runs where it is, so no context is asked for.
  if (!c.running) out.push({ label: "Start", kind: "change", cmd: "containers.start", args: { id: c.id }, tone: "go", project, subject });
  if (c.running && canRestart) out.push({ label: "Restart", kind: "change", cmd: "containers.restart", args: { id: c.id }, project, subject });
  if (c.running) out.push({ label: "Stop", kind: "change", cmd: "containers.stop", args: { id: c.id }, tone: "stop", project, subject });
  return out;
}

/**
 * `docker stop` ends a container with 143 (it exited on SIGTERM) or 137 (killed after the grace period), so
 * those are a stop, not a crash: MacBolt's own Stop button must not turn a row red.
 */
const STOP_EXITS = [137, 143];
export const containerFailed = (c: Container) =>
  !c.running && (c.state === "dead" || (c.exitCode != null && c.exitCode !== 0 && !STOP_EXITS.includes(c.exitCode)));

/** "See log" leads to the detail screen; "Open log file" (on the job detail) really opens a file. */
export function suggestContainer(c: Container): ActionDef {
  const project = c.project ?? undefined;
  const subject = c.name;
  if (containerFailed(c)) return { label: "See log", kind: "nav", to: containerTo(c), tone: "primary", subject };
  if (!c.running) return { label: "Start", kind: "change", cmd: "containers.start", args: { id: c.id }, tone: "go", project, subject };
  if (c.url) return { ...openContainer(c), tone: "go" };
  return { label: "See log", kind: "nav", to: containerTo(c), subject };
}

export function containerStateTone(c: Container): Tone {
  if (c.running) return "go";
  if (containerFailed(c)) return "stop";
  if (c.state === "paused" || c.state === "restarting") return "warn";
  return "none";
}

/** The runtime's state as a plain word, cased like the job states. */
export function containerStateWord(c: Container): string {
  if (c.running) return "Running";
  if (containerFailed(c)) return "Crashed";
  const words: Record<string, string> = { exited: "Stopped", stopped: "Stopped", paused: "Paused", created: "Created", restarting: "Restarting", dead: "Crashed" };
  return words[c.state] ?? (c.state ? c.state.charAt(0).toUpperCase() + c.state.slice(1) : "Not known");
}

// ── Background jobs ────────────────────────────────────────────────────────

export const jobTo = (j: { id: string }) => `/jobs/${fmt.enc(j.id)}`;

const NOT_YOURS = "MacBolt only starts and stops your own jobs.";

export function startJob(j: Job): ActionDef {
  return {
    label: j.loaded ? "Run now" : "Load",
    // Starting a background job is a change (DESIGN.md): launchd runs it where its plist says, so no context is asked for.
    kind: "change",
    cmd: "jobs.start",
    args: { id: j.id },
    project: j.project ?? undefined,
    disabled: !j.canControl,
    reason: j.canControl ? undefined : NOT_YOURS,
    subject: j.label,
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
    subject: j.label,
  };
}

// The three file opens below take their path from the job list in the core and never read a context, so they are
// `change` actions: a job in no project gets no "Which context?" dialog in front of a Finder window.

/** Really opens one of the job's log files with the Mac's default app. */
export function openJobLog(j: Job, which: "out" | "err"): ActionDef {
  return { label: "Open log file", kind: "change", cmd: "jobs.openLog", args: { id: j.id, which }, project: j.project ?? undefined, refresh: [], subject: j.label };
}

/** Shows the job's plist in Finder. */
export function revealJob(j: Job): ActionDef {
  return { label: "Show file", kind: "change", cmd: "jobs.reveal", args: { id: j.id }, project: j.project ?? undefined, refresh: [], subject: j.label };
}

/** Opens the job's plist in the editor. */
export function openJobFile(j: Job): ActionDef {
  return { label: "Open in editor", kind: "change", cmd: "jobs.openFile", args: { id: j.id }, project: j.project ?? undefined, refresh: [], subject: j.label };
}

export function suggestJob(j: Job): ActionDef {
  if (j.failed) return { label: j.stdoutPath || j.stderrPath ? "See log" : "See why", kind: "nav", to: jobTo(j), tone: "primary", subject: j.label };
  // A job that is not loaded never runs: loading it is the next step. A healthy waiting job needs nothing.
  if (j.canControl && !j.loaded && !j.disabled) return startJob(j);
  return { label: j.canControl && (j.stdoutPath || j.stderrPath) ? "See log" : "Details", kind: "nav", to: jobTo(j), subject: j.label };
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
