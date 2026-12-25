import { useQuery, type UseQueryOptions } from "@tanstack/react-query";
import { useSyncExternalStore } from "react";
import { useEffect } from "react";
import { toast } from "sonner";
import { refreshToastDue } from "@/lib/actionlog";

/**
 * The one way the page talks to MacBolt's Rust core: `call("domain.command", args)`.
 * In the app this is a Tauri command. In a plain browser during development it goes
 * through Vite's dev bridge (which never confirms changes). Tests set `window.__BOLT_MOCK__`.
 */
export type Args = Record<string, unknown>;

declare global {
  interface Window {
    __TAURI_INTERNALS__?: unknown;
    __BOLT_MOCK__?: (cmd: string, args: Args) => unknown | Promise<unknown>;
  }
}

export class BoltError extends Error {
  cmd: string;
  constructor(cmd: string, message: string) {
    super(message);
    this.cmd = cmd;
  }
}

/** One call the page made, kept for the Inspector: what was asked, how long it took, and the raw answer. */
export interface CallRecord {
  seq: number;
  cmd: string;
  args: Args;
  /** When it was sent, ms since the epoch. */
  at: number;
  /** The screen that was open when it was sent (the window's route, without its query). Unset outside the app's router. */
  path?: string;
  ms: number;
  ok: boolean;
  /**
   * The answer as the core sent it (or the error message). The newest 40 calls keep it whole; the Inspector
   * clips it when drawing. Older ones keep it only when it is small: a polled 1 MB answer kept 300 times over
   * would hold hundreds of MB the query cache has already let go.
   */
  answer: unknown;
  error?: string;
}

const LOG_CAP = 300;
/** How many of the newest calls keep a large answer whole. */
export const KEEP_WHOLE = 40;
/** An answer longer than this, as JSON, is large. */
const LARGE = 50_000;
let seq = 0;
let log: CallRecord[] = [];
const listeners = new Set<() => void>();

/** A record leaving the newest few: a large answer is swapped for a note that says what it was. */
function slim(r: CallRecord): CallRecord {
  if (!r.answer || typeof r.answer !== "object") return r;
  let size = 0;
  try {
    size = JSON.stringify(r.answer)?.length ?? 0;
  } catch {
    return r;
  }
  if (size <= LARGE) return r;
  return { ...r, answer: { notKept: `The answer was ${size.toLocaleString()} characters. Only the newest ${KEEP_WHOLE} calls keep an answer that large. Run the boltctl line to read it again.` } };
}

function record(r: CallRecord) {
  const next = [...log.slice(-(LOG_CAP - 1)), r];
  // Each call pushes exactly one record out of the newest KEEP_WHOLE: slim that one, once.
  const aged = next.length - KEEP_WHOLE - 1;
  if (aged >= 0) next[aged] = slim(next[aged]);
  log = next;
  for (const l of listeners) l();
}

/** The recent calls, newest last, outside React. */
export function readCallLog(): CallRecord[] {
  return log;
}

/** The recent calls, newest last. Read by the Inspector. */
export function useCallLog(): CallRecord[] {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => log,
    () => log,
  );
}

/** The `boltctl` line that runs the same command from a terminal. */
export function boltctlLine(cmd: string, args: Args): string {
  const json = JSON.stringify(args ?? {});
  return json === "{}" ? `boltctl ${cmd}` : `boltctl ${cmd} '${json.replace(/'/g, "'\\''")}'`;
}

export async function call<T = unknown>(cmd: string, args: Args = {}): Promise<T> {
  const at = Date.now();
  const mine = ++seq;
  // Taken when the call is sent: a slow answer must not be filed under a screen opened while it was on its way.
  const path = typeof window !== "undefined" && window.location.hash.startsWith("#/") ? window.location.hash.slice(1).split("?")[0] : undefined;
  try {
    let result: T;
    if (typeof window !== "undefined" && window.__BOLT_MOCK__) {
      result = (await window.__BOLT_MOCK__(cmd, args)) as T;
    } else if (typeof window !== "undefined" && window.__TAURI_INTERNALS__) {
      const { invoke } = await import("@tauri-apps/api/core");
      result = await invoke<T>("call", { cmd, args });
    } else {
      const res = await fetch("/__bolt/call", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ cmd, args }),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body?.error ?? `${cmd} failed`);
      result = body as T;
    }
    record({ seq: mine, cmd, args, at, path, ms: Date.now() - at, ok: true, answer: result });
    return result;
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    record({ seq: mine, cmd, args, at, path, ms: Date.now() - at, ok: false, answer: null, error: message });
    throw new BoltError(cmd, message);
  }
}

/** Reads data for a screen. Cached by command and arguments; refetches when the window regains focus. */
export function useCall<T = unknown>(
  cmd: string,
  args: Args = {},
  options: Partial<UseQueryOptions<T, BoltError>> = {},
) {
  const q = useQuery<T, BoltError>({
    queryKey: [cmd.split(".")[0], cmd, args],
    queryFn: () => call<T>(cmd, args),
    ...options,
  });
  // A refetch that fails while an answer is on screen keeps the answer: the failure is `refreshError`,
  // said once in a toast (per command, every five minutes), and `error` stays null so the table stands.
  const refreshError = q.data !== undefined && q.error ? q.error : null;
  useEffect(() => {
    if (refreshError && refreshToastDue(cmd)) toast.message(`Couldn't refresh ${cmd}: ${refreshError.message}. Showing the last answer.`);
  }, [cmd, refreshError]);
  // Built over the query's own result, not copied from it: reading every field would make each screen
  // re-render on any change, and the library only re-renders for the fields a screen reads.
  const own = (value: unknown) => ({ value, enumerable: true, configurable: true });
  const out = Object.create(q) as typeof q & { refreshError: BoltError | null };
  Object.defineProperties(out, {
    refreshError: own(refreshError),
    ...(refreshError ? { error: own(null), isError: own(false), isRefetchError: own(false), isSuccess: own(true), status: own("success") } : {}),
  });
  return out;
}

/** What a changing command answers before it is confirmed. */
export interface Preview {
  effect: string;
  command: string;
  cwd?: string | null;
  destructive: boolean;
}

export interface ActionResult {
  preview?: Preview;
  /** What the preview would start. Sent back with the confirm, so the core refuses when that has changed since. */
  expect?: unknown;
  dryRun?: boolean;
  done?: boolean;
  ok?: boolean;
  message?: string;
  stdout?: string | null;
  stderr?: string | null;
  [key: string]: unknown;
}
