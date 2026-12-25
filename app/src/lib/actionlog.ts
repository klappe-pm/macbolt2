import { useSyncExternalStore } from "react";
import type { Args } from "@/lib/api";

/**
 * What MacBolt ran: every change and launch the page sent, with its result. Kept in localStorage
 * under "macbolt-actions" (the last 300), so a failure can be read back after the toast is gone.
 * Nothing secret goes in: arguments whose names look like a key are blanked, a file body is kept only as its
 * length, and output is clipped.
 */
export interface ActionEntry {
  id: string;
  cmd: string;
  /** The arguments as sent, with anything secret-looking blanked. */
  args: Args;
  /** The button's label. */
  label: string;
  /** When it was sent, ms since the epoch. */
  at: number;
  ms: number;
  ok: boolean;
  message?: string;
  /** stdout and stderr, each clipped to 4000 characters. */
  output?: string;
}

export const ACTION_LOG_KEY = "macbolt-actions";
const CAP = 300;
const CLIP = 4000;
/** Longest string argument kept: a saved file body is not worth the storage. */
const ARG_CLIP = 1000;
/** Argument names that hold a key or password, in any case: `token`, `API_KEY`, `ssh-key`, `basicAuth`, `Authorization`. Not `author`. */
const SECRET = /token|secret|password|passwd|credential|apikey|api_key|(^|[_-])key$|auth$|auth(token|header|orization)/i;
/** `privateKey`, `private_pem`: secret, unless the value is only a yes or no (a repository's `private: true`). */
const PRIVATE = /private/i;
/** The same in camelCase, which only an upper-case K marks: `accessKey`, `sshKey`, `privateKey`. Not `monkey`. */
const SECRET_CAMEL = /[a-z0-9]Key$/;
/** Arguments that carry a whole file or body (`config.save` sends `text`): only their length is kept, as a token can sit anywhere in them. */
const BODY = /^(text|content|contents|body)$/i;
/** Commands that store a key: every value they carry is blanked, whatever it is named, except what names the thing. */
const SECRET_CMD = /(set|add|store|save|put|update)?(key|token|secret|password|credential)s?$/i;
const NAMES_THING = /^(id|provider|project|name|kind|scope|confirm|context)$/;

let entries: ActionEntry[] | null = null;
const listeners = new Set<() => void>();

function storage(): Storage | null {
  try {
    return typeof window !== "undefined" ? window.localStorage : null;
  } catch {
    return null;
  }
}

function load(): ActionEntry[] {
  if (entries) return entries;
  try {
    const raw = storage()?.getItem(ACTION_LOG_KEY);
    const parsed = raw ? (JSON.parse(raw) as unknown) : [];
    entries = Array.isArray(parsed) ? (parsed as ActionEntry[]).filter((e) => e && typeof e.cmd === "string") : [];
  } catch {
    entries = [];
  }
  return entries;
}

function save(next: ActionEntry[]) {
  entries = next;
  try {
    storage()?.setItem(ACTION_LOG_KEY, JSON.stringify(next));
  } catch {
    // Full or blocked storage loses history, never the action.
  }
  for (const l of listeners) l();
}

/**
 * Blanks any argument whose name looks like a key or password, and every value of a command that stores
 * one (`dns.setKey` sends `fields: { apikey, secretapikey }`; a later one might call its field `value`).
 * Nested objects are walked; long strings are clipped.
 */
export function redactArgs(args: Args | undefined, cmd = ""): Args {
  const storesSecret = SECRET_CMD.test(cmd.split(".").pop() ?? "");
  const walk = (v: unknown, name: string, depth: number): unknown => {
    if (Array.isArray(v)) return v.map((x) => walk(x, name, depth + 1));
    if (v && typeof v === "object") {
      const out: Record<string, unknown> = {};
      for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
        const blank = SECRET.test(k) || SECRET_CAMEL.test(k) || (PRIVATE.test(k) && typeof val !== "boolean") || (storesSecret && typeof val === "string" && !(depth === 0 && NAMES_THING.test(k)));
        if (blank) out[k] = "•••";
        else if (BODY.test(k) && typeof val === "string") out[k] = `(${val.length.toLocaleString()} characters, not kept)`;
        else out[k] = walk(val, k, depth + 1);
      }
      return out;
    }
    if (typeof v === "string" && v.length > ARG_CLIP) return `${v.slice(0, ARG_CLIP)}…`;
    return v;
  };
  return walk(args ?? {}, "", 0) as Args;
}

export function clip(text: string | null | undefined, max = CLIP): string {
  const s = (text ?? "").toString();
  return s.length > max ? `${s.slice(0, max)}\n… ${(s.length - max).toLocaleString()} more characters not kept` : s;
}

/** Appends one result. Newest last; the oldest beyond 300 is dropped. */
export function appendAction(entry: Omit<ActionEntry, "id" | "args" | "output"> & { args?: Args; stdout?: string | null; stderr?: string | null }): ActionEntry {
  const { stdout, stderr, args, ...rest } = entry;
  const parts = [stdout ? clip(stdout) : "", stderr ? clip(stderr) : ""].filter(Boolean);
  const row: ActionEntry = {
    ...rest,
    id: `${entry.at}-${Math.random().toString(36).slice(2, 8)}`,
    args: redactArgs(args, entry.cmd),
    output: parts.length ? parts.join("\n") : undefined,
  };
  save([...load().slice(-(CAP - 1)), row]);
  return row;
}

export function clearActionLog() {
  save([]);
}

/** The log, oldest first. Screens reverse it. */
export function readActionLog(): ActionEntry[] {
  return load();
}

export function useActionLog(): ActionEntry[] {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    load,
    load,
  );
}

/** Test helper: forgets the in-memory copy so the next read comes from storage. */
export function resetActionLogForTests() {
  entries = null;
}

const REFRESH_TOAST_GAP = 5 * 60_000;
const lastRefreshToast = new Map<string, number>();

/** True at most once per command every five minutes: a failed background refresh is said once, not on every tick. */
export function refreshToastDue(cmd: string, now = Date.now()): boolean {
  const last = lastRefreshToast.get(cmd);
  if (last != null && now - last < REFRESH_TOAST_GAP) return false;
  lastRefreshToast.set(cmd, now);
  return true;
}
