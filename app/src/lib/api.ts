import { useQuery, type UseQueryOptions } from "@tanstack/react-query";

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

export async function call<T = unknown>(cmd: string, args: Args = {}): Promise<T> {
  try {
    if (typeof window !== "undefined" && window.__BOLT_MOCK__) {
      return (await window.__BOLT_MOCK__(cmd, args)) as T;
    }
    if (typeof window !== "undefined" && window.__TAURI_INTERNALS__) {
      const { invoke } = await import("@tauri-apps/api/core");
      return await invoke<T>("call", { cmd, args });
    }
    const res = await fetch("/__bolt/call", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ cmd, args }),
    });
    const body = await res.json();
    if (!res.ok) throw new Error(body?.error ?? `${cmd} failed`);
    return body as T;
  } catch (e) {
    throw new BoltError(cmd, e instanceof Error ? e.message : String(e));
  }
}

/** Reads data for a screen. Cached by command and arguments; refetches when the window regains focus. */
export function useCall<T = unknown>(
  cmd: string,
  args: Args = {},
  options: Partial<UseQueryOptions<T, BoltError>> = {},
) {
  return useQuery<T, BoltError>({
    queryKey: [cmd.split(".")[0], cmd, args],
    queryFn: () => call<T>(cmd, args),
    ...options,
  });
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
  dryRun?: boolean;
  done?: boolean;
  ok?: boolean;
  message?: string;
  stdout?: string | null;
  stderr?: string | null;
  [key: string]: unknown;
}
