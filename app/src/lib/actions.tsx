import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { call, useCall, type ActionResult, type Args, type BoltError, type Preview } from "@/lib/api";
import { appendAction } from "@/lib/actionlog";
import { useUi, type WorkContext } from "@/lib/store";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

/**
 * Every button in MacBolt is one of these.
 *
 * - `nav`: goes to another screen (`to`).
 * - `launch`: starts or opens something (a session, a server, a space, a terminal). It always runs in a
 *   context. A row that knows its project runs there. Otherwise the header's context is used; when that
 *   is a space of several projects, or there is none, the person is asked first.
 * - `change`: alters something (push, save, stop, delete, toggle). The Rust core answers first with a
 *   preview of the exact command; anything destructive waits for the person to confirm it.
 */
export interface ActionDef {
  label: string;
  kind: "nav" | "launch" | "change";
  /** For `nav`. */
  to?: string;
  /** For `launch` and `change`: the core command and its arguments. */
  cmd?: string;
  args?: Args;
  /** Shown as the main (blue), running (green) or stop (red) button. */
  tone?: "primary" | "go" | "stop" | "plain";
  /** The project this row belongs to (full path). A launch runs there without asking. */
  project?: string;
  /** Data domains to refresh when it finishes, e.g. ["running", "sessions"]. Defaults to the command's own. */
  refresh?: string[];
  /** The choice in force now, in a row of choices. Shown in ink: blue is kept for what to do next. */
  current?: boolean;
  disabled?: boolean;
  /** Why it is disabled, in plain words. */
  reason?: string;
  /** What the action acts on, for a screen reader: "Stop" reads as "Stop verdict dev server". Not drawn. */
  subject?: string;
}

interface Ctx {
  run: (action: ActionDef) => Promise<ActionResult | undefined>;
}

const ActionContext = createContext<Ctx | null>(null);

export function useRunAction() {
  const ctx = useContext(ActionContext);
  if (!ctx) throw new Error("useRunAction needs <ActionProvider>");
  return ctx.run;
}

/** One question waiting for the person, with the promise it settles. Several can wait; they are asked in turn. */
interface Queued<T, V> {
  item: T;
  resolve: (value: V) => void;
}

/** What is being asked: a context for this action, out of these choices (or every context when none are given). */
interface Ask {
  action: ActionDef;
  /** The projects of the header's space, when the launch must pick one of them. */
  choices?: WorkContext[];
  space?: WorkContext;
}

// ---- What is in flight -------------------------------------------------------------------------

/** One action is one command with one set of arguments. A second click on the same one while it runs does nothing. */
export function actionKey(action: ActionDef): string {
  return `${action.cmd ?? ""}\u0000${JSON.stringify(action.args ?? {})}`;
}

let inflight: ReadonlySet<string> = new Set();
const inflightListeners = new Set<() => void>();
function setInflight(key: string, on: boolean) {
  const next = new Set(inflight);
  if (on) next.add(key);
  else next.delete(key);
  inflight = next;
  for (const l of inflightListeners) l();
}
const subscribeInflight = (l: () => void) => {
  inflightListeners.add(l);
  return () => inflightListeners.delete(l);
};
const readInflight = () => inflight;

/** True while this action's command is running. */
export function useActionBusy(action: ActionDef): boolean {
  const set = useSyncExternalStore(subscribeInflight, readInflight, readInflight);
  return action.kind !== "nav" && !!action.cmd && set.has(actionKey(action));
}

/** The context a single project folder makes. */
export function projectContext(project: string, known?: WorkContext[]): WorkContext {
  const match = known?.find((c) => c.kind === "project" && c.id === project);
  return match ?? { kind: "project", id: project, name: project.split("/").filter(Boolean).pop() ?? project, projects: [project] };
}

export function ActionProvider({ children }: { children: ReactNode }) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  // Confirms and context questions wait in line: a second action's preview arriving while the first is on
  // screen is asked after it, so the first still ends (and leaves the in-flight set) when it is answered.
  const [confirms, setConfirms] = useState<Queued<{ action: ActionDef; preview: Preview }, boolean>[]>([]);
  const [asks, setAsks] = useState<Queued<Ask, WorkContext | null>[]>([]);
  const confirmHead = confirms[0] ?? null;
  const confirm = confirmHead?.item ?? null;
  const askHead = asks[0] ?? null;
  const ask = askHead?.item ?? null;
  const settleConfirm = (ok: boolean) => {
    if (!confirmHead) return;
    confirmHead.resolve(ok);
    setConfirms((q) => q.filter((x) => x !== confirmHead));
  };
  const settleAsk = (ctx: WorkContext | null) => {
    if (!askHead) return;
    askHead.resolve(ctx);
    setAsks((q) => q.filter((x) => x !== askHead));
  };
  // When one confirm follows another, the next appears under the same pointer: a double click must not confirm it.
  const guardUntil = useRef(0);
  const lastHead = useRef<typeof confirmHead>(null);
  useEffect(() => {
    if (lastHead.current && confirmHead && lastHead.current !== confirmHead) guardUntil.current = Date.now() + 400;
    lastHead.current = confirmHead;
  }, [confirmHead]);

  const run = useCallback(
    async (action: ActionDef): Promise<ActionResult | undefined> => {
      if (action.disabled) return;
      if (action.kind === "nav") {
        if (action.to) navigate(action.to);
        return;
      }
      if (!action.cmd) return;
      const key = actionKey(action);
      if (inflight.has(key)) return; // already running: the second click does nothing
      setInflight(key, true);
      const at = Date.now();
      const finish = (result: ActionResult | undefined, ok: boolean, message: string | undefined, args: Args) => {
        appendAction({
          cmd: action.cmd!,
          args,
          label: action.label,
          at,
          ms: Date.now() - at,
          ok,
          message,
          stdout: result?.stdout,
          stderr: result?.stderr,
        });
      };
      try {
        let context = useUi.getState().context;
        if (action.kind === "launch") {
          if (action.project) {
            // The row knows where it belongs: no need to ask.
            context = projectContext(action.project, context ? [context] : undefined);
          } else if (context?.kind === "space" && context.projects.length > 1) {
            const space = context;
            context = await new Promise<WorkContext | null>((resolve) => {
              setAsks((q) => [...q, { item: { action, space, choices: space.projects.map((p) => projectContext(p)) }, resolve }]);
            });
            if (!context) return;
          } else if (!context) {
            context = await new Promise<WorkContext | null>((resolve) => {
              setAsks((q) => [...q, { item: { action }, resolve }]);
            });
            if (!context) return; // cancelled: nothing launches without a context
          }
        }
        const args: Args = { ...action.args };
        if (action.kind === "launch" && context) args.context = context;
        try {
          let result = await call<ActionResult>(action.cmd, args);
          if (result?.preview && !result.done) {
            const { preview, expect } = result;
            if (preview.destructive) {
              const ok = await new Promise<boolean>((resolve) => {
                setConfirms((q) => [...q, { item: { action, preview }, resolve }]);
              });
              if (!ok) return;
            }
            result = await call<ActionResult>(action.cmd, { ...args, confirm: true, ...(expect === undefined ? {} : { expect }) });
          }
          if (result?.dryRun) {
            toast.message("Preview only: nothing was changed", { description: result.preview?.command });
            finish(result, true, "Preview only: nothing was changed", args);
          } else if (result?.ok === false || result?.available === false) {
            // An answer that says the thing is not available failed as surely as one that says ok: false.
            const message = result.message || (typeof result.reason === "string" ? result.reason : "") || `${action.label} did not work`;
            toast.error(message, {
              description: (result.stderr || result.stdout || (typeof result.fix === "string" ? result.fix : "") || "").toString().slice(0, 400) || undefined,
              duration: Infinity,
              closeButton: true,
            });
            finish(result, false, message, args);
          } else {
            toast.success(result?.message || `${action.label}: done`);
            finish(result, true, result?.message || `${action.label}: done`, args);
          }
          const domains = action.refresh ?? [action.cmd.split(".")[0]];
          for (const d of domains) queryClient.invalidateQueries({ queryKey: [d] });
          queryClient.invalidateQueries({ queryKey: ["overview"] });
          return result;
        } catch (e) {
          const reason = e instanceof Error ? e.message : String(e);
          toast.error(`${action.label} did not work`, { description: reason.slice(0, 400), duration: Infinity, closeButton: true });
          finish(undefined, false, reason, args);
        }
      } finally {
        setInflight(key, false);
      }
    },
    [navigate, queryClient],
  );

  const value = useMemo(() => ({ run }), [run]);

  return (
    <ActionContext.Provider value={value}>
      {children}
      <Dialog
        open={!!confirm}
        onOpenChange={(open) => {
          if (!open) settleConfirm(false);
        }}
      >
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{confirm?.action.label}?</DialogTitle>
            <DialogDescription>{confirm?.preview.effect}</DialogDescription>
          </DialogHeader>
          <div className="space-y-1">
            <div className="text-[10px] font-bold tracking-widest text-mute uppercase">This command will run</div>
            <pre className="max-h-48 overflow-auto rounded-md border border-hair bg-tint p-2 font-mono text-xs whitespace-pre-wrap">
              {confirm?.preview.command}
            </pre>
            {confirm?.preview.cwd ? (
              <div className="text-xs text-mute">
                In <span className="font-mono">{confirm.preview.cwd}</span>
              </div>
            ) : null}
          </div>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => settleConfirm(false)}
            >
              Cancel
            </Button>
            <Button
              className="bg-stop text-stop-on hover:bg-stop/85"
              onClick={() => {
                if (Date.now() < guardUntil.current) return;
                settleConfirm(true);
              }}
            >
              {confirm?.action.label}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <ContextAsk ask={ask} onDone={settleAsk} />
    </ActionContext.Provider>
  );
}

interface ProjectRow {
  id: string;
  name: string;
  path: string;
}
interface SpaceRow {
  id: string;
  name: string;
  projects?: string[];
  /** "project" rows are the unsaved default of one project, which the project list already covers. */
  kind?: string;
}

/** Every context a launch can run in: saved spaces first, then single projects. */
export function useContexts(): WorkContext[] {
  return useContextList().list;
}

/**
 * The same list, whether it is still being read (an empty list is only "nothing" once it is not), and which
 * halves have answered. Kept for five minutes and not read again on focus: it runs git in every project.
 */
export function useContextList(): {
  list: WorkContext[];
  loading: boolean;
  ready: { projects: boolean; spaces: boolean };
  /** Why a half could not be read, when it has no answer at all. */
  error: { projects: BoltError | null; spaces: BoltError | null };
  retry: () => void;
} {
  const projects = useCall<{ projects: ProjectRow[] }>("projects.list", {}, { staleTime: 5 * 60_000, refetchOnWindowFocus: false });
  const spaces = useCall<{ spaces: SpaceRow[] }>("spaces.list", {}, { staleTime: 5 * 60_000, refetchOnWindowFocus: false, retry: false });
  const loading = projects.isLoading || spaces.isLoading;
  const list = useMemo(() => {
    const out: WorkContext[] = [];
    for (const s of (spaces.data?.spaces ?? []).filter((s) => s.kind !== "project"))
      out.push({ kind: "space", id: s.id, name: s.name, projects: s.projects ?? [] });
    for (const p of projects.data?.projects ?? []) out.push({ kind: "project", id: p.id, name: p.name, projects: [p.id] });
    return out;
  }, [projects.data, spaces.data]);
  const ready = useMemo(() => ({ projects: projects.isSuccess, spaces: spaces.isSuccess }), [projects.isSuccess, spaces.isSuccess]);
  const error = useMemo(() => ({ projects: projects.error ?? null, spaces: spaces.error ?? null }), [projects.error, spaces.error]);
  const refetchProjects = projects.refetch;
  const refetchSpaces = spaces.refetch;
  const retry = useCallback(() => {
    void refetchProjects();
    void refetchSpaces();
  }, [refetchProjects, refetchSpaces]);
  return { list, loading, ready, error, retry };
}

/** A path with the home folder as "~", as the header shows it. */
export function tildePath(path: string): string {
  return path.replace(/^\/Users\/[^/]+(?=\/|$)/, "~");
}

function ContextAsk({ ask, onDone }: { ask: Ask | null; onDone: (ctx: WorkContext | null) => void }) {
  const action = ask?.action ?? null;
  const { list: contexts, loading, error, retry } = useContextList();
  const setContext = useUi((s) => s.setContext);
  const [query, setQuery] = useState("");
  const [keep, setKeep] = useState(true);
  const [highlight, setHighlight] = useState(0);
  const q = query.trim().toLowerCase();
  const inSpace = !!ask?.choices;
  const sorted = useMemo(() => {
    // In a space the choices are its projects, named from the project list when it has them.
    const pool = ask?.choices ? ask.choices.map((c) => projectContext(c.id, contexts)) : contexts;
    // A project is also found by its folder path: two projects can share a name.
    const list = pool.filter((c) => !q || c.name.toLowerCase().includes(q) || (c.kind === "project" && tildePath(c.id).toLowerCase().includes(q)));
    if (!action?.project) return list;
    const mine = (c: WorkContext) => (c.projects.includes(action.project!) ? 0 : 1);
    return [...list].sort((a, b) => mine(a) - mine(b));
  }, [contexts, q, action, ask]);
  const shown = sorted.slice(0, 80);
  // Two projects can share a folder name ("resources" in two places): those show their path, so the right one is picked.
  const shared = useMemo(() => {
    const seen = new Map<string, number>();
    const pool = ask?.choices ? ask.choices.map((c) => projectContext(c.id, contexts)) : contexts;
    for (const c of pool) if (c.kind === "project") seen.set(c.name, (seen.get(c.name) ?? 0) + 1);
    return new Set([...seen].filter(([, n]) => n > 1).map(([name]) => name));
  }, [contexts, ask]);
  useEffect(() => setHighlight(0), [q, ask]);
  // Each question starts with an empty search: a cancelled one must not leave the next one filtered.
  useEffect(() => setQuery(""), [ask]);
  const problem = !loading && !inSpace && (error.projects || error.spaces) ? error : null;
  const pick = (c: WorkContext) => {
    if (keep && !inSpace) setContext(c);
    setQuery("");
    onDone(c);
  };
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setHighlight((h) => Math.min(shown.length - 1, h + 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setHighlight((h) => Math.max(0, h - 1));
    } else if (e.key === "Enter") {
      e.preventDefault();
      const c = shown[highlight] ?? shown[0];
      if (c) pick(c);
    }
  };
  const optionId = (c: WorkContext) => `ctx-${c.kind}-${encodeURIComponent(c.id)}`;
  const active = shown[highlight];
  return (
    <Dialog open={!!ask} onOpenChange={(open) => !open && onDone(null)}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{inSpace ? `Which project in ${ask?.space?.name} should this run in?` : "Which context should this run in?"}</DialogTitle>
          <DialogDescription>
            {inSpace
              ? `“${action?.label}” starts something, and the space ${ask?.space?.name} has ${ask?.choices?.length} projects. Pick the one it should run in.`
              : `“${action?.label}” starts something, and no context is set in the header. Pick the space or project it belongs to.`}
          </DialogDescription>
        </DialogHeader>
        <Input
          autoFocus
          placeholder={inSpace ? "Find a project" : "Find a space or project"}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={onKey}
          role="combobox"
          aria-expanded
          aria-controls="context-ask-options"
          aria-activedescendant={active ? optionId(active) : undefined}
          aria-autocomplete="list"
        />
        {problem?.projects ? (
          <div role="alert" className="flex items-start justify-between gap-3 rounded-md border border-stop/40 bg-stop-soft px-3 py-2 text-xs text-stop-soft-on">
            <span>
              {`Couldn't read your projects: ${problem.projects.message}.`}
              {problem.spaces ? ` Saved spaces could not be read either: ${problem.spaces.message}.` : ""}
            </span>
            <Button size="xs" variant="outline" onClick={retry}>
              Try again
            </Button>
          </div>
        ) : problem?.spaces ? (
          // Only the saved spaces failed: every project can still be picked, so this is a note, not an alarm.
          <div role="status" className="flex items-start justify-between gap-3 px-1 text-xs text-mute">
            <span>{`Saved spaces could not be read (${problem.spaces.message}). Projects are listed below.`}</span>
            <Button size="xs" variant="outline" onClick={retry}>
              Try again
            </Button>
          </div>
        ) : null}
        <div id="context-ask-options" className="max-h-64 overflow-auto rounded-md border border-hair" role="listbox" aria-label={inSpace ? "Projects" : "Contexts"}>
          {shown.length === 0 ? (
            <div className="p-3 text-mute">
              {loading
                ? "Reading your spaces and projects…"
                : problem?.projects
                  ? "Nothing to pick until your projects can be read."
                  : query
                    ? `Nothing matches “${query}”.`
                    : "No spaces or projects found on this Mac."}
            </div>
          ) : (
            shown.map((c, i) => (
              <button
                key={c.kind + c.id}
                id={optionId(c)}
                role="option"
                aria-selected={i === highlight}
                tabIndex={-1}
                className={cn(
                  "flex w-full items-center justify-between gap-3 border-b border-hair px-3 py-1.5 text-left last:border-0 hover:bg-act-soft",
                  i === highlight && "bg-act-soft",
                )}
                onMouseMove={() => setHighlight(i)}
                onClick={() => pick(c)}
              >
                <span className="flex min-w-0 flex-col">
                  <span className="truncate font-semibold">{c.name}</span>
                  {c.kind === "project" && shared.has(c.name) ? <span className="truncate font-mono text-xs text-mute">{tildePath(c.id)}</span> : null}
                </span>
                <span className="shrink-0 text-xs text-mute">
                  {action?.project && c.projects.includes(action.project) ? "Where this row belongs · " : ""}
                  {c.kind === "space" ? `Space · ${c.projects.length} projects` : "Project"}
                </span>
              </button>
            ))
          )}
        </div>
        <DialogFooter className="flex-row items-center justify-between sm:justify-between">
          {inSpace ? (
            <span className="text-xs text-mute">The window keeps {ask?.space?.name} as its context.</span>
          ) : (
            <label className="flex items-center gap-2 text-xs text-mute">
              <Checkbox checked={keep} onCheckedChange={(v) => setKeep(v === true)} />
              Keep this as the context for the window
            </label>
          )}
          <Button variant="outline" onClick={() => onDone(null)}>
            Cancel
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
