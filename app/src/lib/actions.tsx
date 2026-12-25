import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { call, useCall, type ActionResult, type Args, type Preview } from "@/lib/api";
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
 *   context. If the header has no context set, the person is asked which one first.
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
  /** The project this row belongs to (full path). Offered first when asking for a context. */
  project?: string;
  /** Data domains to refresh when it finishes, e.g. ["running", "sessions"]. Defaults to the command's own. */
  refresh?: string[];
  /** The choice in force now, in a row of choices. Shown in ink: blue is kept for what to do next. */
  current?: boolean;
  disabled?: boolean;
  /** Why it is disabled, in plain words. */
  reason?: string;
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

interface Pending<T> {
  resolve: (value: T) => void;
}

export function ActionProvider({ children }: { children: ReactNode }) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [confirm, setConfirm] = useState<{ action: ActionDef; preview: Preview } | null>(null);
  const [ask, setAsk] = useState<ActionDef | null>(null);
  const confirmRef = useRef<Pending<boolean> | null>(null);
  const askRef = useRef<Pending<WorkContext | null> | null>(null);

  const run = useCallback(
    async (action: ActionDef): Promise<ActionResult | undefined> => {
      if (action.disabled) return;
      if (action.kind === "nav") {
        if (action.to) navigate(action.to);
        return;
      }
      if (!action.cmd) return;
      let context = useUi.getState().context;
      if (action.kind === "launch" && !context) {
        context = await new Promise<WorkContext | null>((resolve) => {
          askRef.current = { resolve };
          setAsk(action);
        });
        if (!context) return; // cancelled: nothing launches without a context
      }
      const args: Args = { ...action.args };
      if (action.kind === "launch" && context) args.context = context;
      try {
        let result = await call<ActionResult>(action.cmd, args);
        if (result?.preview && !result.done) {
          const preview = result.preview;
          if (preview.destructive) {
            const ok = await new Promise<boolean>((resolve) => {
              confirmRef.current = { resolve };
              setConfirm({ action, preview });
            });
            if (!ok) return;
          }
          result = await call<ActionResult>(action.cmd, { ...args, confirm: true });
        }
        if (result?.dryRun) {
          toast.message("Preview only: nothing was changed", { description: result.preview?.command });
        } else if (result?.ok === false) {
          toast.error(result.message || `${action.label} did not work`, {
            description: (result.stderr || result.stdout || "").toString().slice(0, 400) || undefined,
          });
        } else {
          toast.success(result?.message || `${action.label}: done`);
        }
        const domains = action.refresh ?? [action.cmd.split(".")[0]];
        for (const d of domains) queryClient.invalidateQueries({ queryKey: [d] });
        queryClient.invalidateQueries({ queryKey: ["overview"] });
        return result;
      } catch (e) {
        toast.error(`${action.label} did not work`, { description: e instanceof Error ? e.message : String(e) });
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
          if (!open) {
            confirmRef.current?.resolve(false);
            setConfirm(null);
          }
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
              onClick={() => {
                confirmRef.current?.resolve(false);
                setConfirm(null);
              }}
            >
              Cancel
            </Button>
            <Button
              className="bg-stop text-[var(--ds-role-on-error)] hover:bg-stop/85"
              onClick={() => {
                confirmRef.current?.resolve(true);
                setConfirm(null);
              }}
            >
              {confirm?.action.label}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <ContextAsk
        action={ask}
        onDone={(ctx) => {
          askRef.current?.resolve(ctx);
          setAsk(null);
        }}
      />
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

/** The same list, and whether it is still being read: an empty list is only "nothing" once it is not. */
export function useContextList(): { list: WorkContext[]; loading: boolean } {
  const projects = useCall<{ projects: ProjectRow[] }>("projects.list", {}, { staleTime: 60_000 });
  const spaces = useCall<{ spaces: SpaceRow[] }>("spaces.list", {}, { staleTime: 60_000, retry: false });
  const loading = projects.isLoading || spaces.isLoading;
  const list = useMemo(() => {
    const out: WorkContext[] = [];
    for (const s of (spaces.data?.spaces ?? []).filter((s) => s.kind !== "project"))
      out.push({ kind: "space", id: s.id, name: s.name, projects: s.projects ?? [] });
    for (const p of projects.data?.projects ?? []) out.push({ kind: "project", id: p.id, name: p.name, projects: [p.id] });
    return out;
  }, [projects.data, spaces.data]);
  return { list, loading };
}

function ContextAsk({ action, onDone }: { action: ActionDef | null; onDone: (ctx: WorkContext | null) => void }) {
  const { list: contexts, loading } = useContextList();
  const setContext = useUi((s) => s.setContext);
  const [query, setQuery] = useState("");
  const [keep, setKeep] = useState(true);
  const q = query.trim().toLowerCase();
  const sorted = useMemo(() => {
    const list = contexts.filter((c) => !q || c.name.toLowerCase().includes(q));
    if (!action?.project) return list;
    const mine = (c: WorkContext) => (c.projects.includes(action.project!) ? 0 : 1);
    return [...list].sort((a, b) => mine(a) - mine(b));
  }, [contexts, q, action]);
  const pick = (c: WorkContext) => {
    if (keep) setContext(c);
    setQuery("");
    onDone(c);
  };
  return (
    <Dialog open={!!action} onOpenChange={(open) => !open && onDone(null)}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Which context should this run in?</DialogTitle>
          <DialogDescription>
            “{action?.label}” starts something, and no context is set in the header. Pick the space or project it
            belongs to.
          </DialogDescription>
        </DialogHeader>
        <Input autoFocus placeholder="Find a space or project" value={query} onChange={(e) => setQuery(e.target.value)} />
        <div className="max-h-64 overflow-auto rounded-md border border-hair" role="listbox" aria-label="Contexts">
          {sorted.length === 0 ? (
            <div className="p-3 text-mute">{loading ? "Reading your spaces and projects…" : query ? `Nothing matches “${query}”.` : "No spaces or projects found on this Mac."}</div>
          ) : (
            sorted.slice(0, 80).map((c) => (
              <button
                key={c.kind + c.id}
                role="option"
                aria-selected={false}
                className={cn(
                  "flex w-full items-center justify-between gap-3 border-b border-hair px-3 py-1.5 text-left last:border-0 hover:bg-act-soft",
                  action?.project && c.projects.includes(action.project) && "bg-act-soft",
                )}
                onClick={() => pick(c)}
              >
                <span className="min-w-0 truncate font-semibold">{c.name}</span>
                <span className="shrink-0 text-xs text-mute">
                  {action?.project && c.projects.includes(action.project) ? "Where this row belongs · " : ""}
                  {c.kind === "space" ? `Space · ${c.projects.length} projects` : "Project"}
                </span>
              </button>
            ))
          )}
        </div>
        <DialogFooter className="flex-row items-center justify-between sm:justify-between">
          <label className="flex items-center gap-2 text-xs text-mute">
            <Checkbox checked={keep} onCheckedChange={(v) => setKeep(v === true)} />
            Keep this as the context for the window
          </label>
          <Button variant="outline" onClick={() => onDone(null)}>
            Cancel
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
