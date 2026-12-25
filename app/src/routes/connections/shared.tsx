import { useEffect, type ReactNode } from "react";
import { useLocation, useSearchParams } from "react-router-dom";
import { ActionButton, Empty, Go, Mono, Source as OpenSource, Status, fmt, type ActionDef, type Tone } from "@/components/bolt";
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

/** The account record for a DNS provider id: the Vercel CLI sign-in, or the provider's stored API key. */
export const providerAccountTo = (id: string) => (id === "vercel" ? "/accounts/vercel" : `/accounts/${fmt.enc(`dns:${id}`)}`);

/** A provider's name as a link to its account record. Ids are what the core sends (`porkbun`, `vercel`). */
export function ProviderLink({ id, name }: { id?: string | null; name?: string | null }) {
  if (!id) return <span className="text-mute/60">–</span>;
  return <Go to={providerAccountTo(id)}>{name ?? id}</Go>;
}

/** "Read 3m ago with `command`": when a section's data was read and how. The command wraps rather than hides on a phone. */
export function ReadNote({ at, cachedAt, command }: { at?: string; cachedAt?: string; command?: string }) {
  const when = cachedAt ?? at;
  if (!when) return null;
  return (
    <span className="min-w-0 break-all">
      Read {fmt.ago(when)}
      {command ? (
        <>
          {" with "}
          <Mono>{command}</Mono>
        </>
      ) : null}
    </span>
  );
}

/** A path with `~` or `/Users/<name>` taken off, so a source and its project compare whichever way each was written. */
const rel = (path: string) => path.replace(/^~(?=\/|$)/, "").replace(/^\/Users\/[^/]+(?=\/|$)/, "");

/** The home folders `inspect.open` accepts besides a known project and MacBolt's own data folder (inspect.rs `allowed_roots`), home taken off. */
const OPEN_ROOTS = /^\/(\.claude|\.codex)\//;

/**
 * True when the core will open this path: it is inside the row's project, or in one of the home folders
 * `inspect.open` allows. A git config, an SSH key or an AWS file is a source the page can name but not open.
 */
export function canOpen(path: string | null | undefined, project?: string | null): path is string {
  if (!path || !/^[~/]/.test(path)) return false;
  const r = rel(path);
  if (project) {
    const pr = rel(project);
    if (pr && (r === pr || r.startsWith(`${pr}/`))) return true;
  }
  return OPEN_ROOTS.test(r);
}

/**
 * Where a value came from, for a FieldTable's source column or a table cell. A path the core will open is
 * the shared `Source` button (`inspect.open`, run as a change, so no context is asked for); any other path,
 * a command or a note stays as mono text.
 */
export function Source({ of, project }: { of: string | null | undefined; project?: string | null }) {
  if (!of) return null;
  if (!canOpen(of, project)) return <Mono>{of}</Mono>;
  return <OpenSource value={of} className="font-mono text-xs break-all" />;
}

/** A section a link can land on: `/vercel/<id>#env`. */
export function Anchor({ id, children }: { id: string; children: ReactNode }) {
  return (
    <div id={id} className="scroll-mt-2">
      {children}
    </div>
  );
}

/** Scrolls to the section the address names (`#env`) once the screen has its data. */
export function useScrollToHash(ready: boolean) {
  const { hash } = useLocation();
  useEffect(() => {
    if (!ready || !hash) return;
    const el = document.getElementById(hash.slice(1));
    if (el && typeof el.scrollIntoView === "function") el.scrollIntoView({ block: "start" });
  }, [ready, hash]);
}

/**
 * Filters kept in the address, so a filtered list is a link and Back works. `set` merges; a null value clears
 * its key. A filter choice is pushed, so Back undoes it; closing a dialog passes `replace` so Back does not reopen it.
 */
export function useFilters() {
  const [params, setParams] = useSearchParams();
  const set = (changes: Record<string, string | null>, replace = false) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(changes)) {
      if (v == null || v === "") next.delete(k);
      else next.set(k, v);
    }
    setParams(next, { replace });
  };
  return { get: (key: string) => params.get(key), set, params };
}

/** A path plus the filters in force, so a link to a list keeps the person's view. */
export function withQuery(path: string, query: Record<string, string | null | undefined>): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) if (v) q.set(k, v);
  const s = q.toString();
  return s ? `${path}?${s}` : path;
}

/** The operator's own day ("2026-12-24") for a moment. */
export function localDay(iso: string | null | undefined): string {
  const d = new Date(iso ?? "");
  if (Number.isNaN(d.getTime())) return "";
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export const yesNo = (v: boolean | null | undefined) => (v == null ? "" : v ? "Yes" : "No");
