import { useEffect, useMemo, useState } from "react";
import { ActionButton, Loading, Mono, Problem, fmt, useCall, useRunAction, useUi, type ActionDef, type WorkContext } from "@/components/bolt";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import type { SetupList, SetupRow } from "../sessions/types";

/** The address that opens the dialog: a link, so the button that opens it is a plain nav action. */
export const START_TO = "/agents?start=1";

/** The Agents screen's way to start an agent. Opens the dialog below. */
export const START: ActionDef = { label: "Start an agent", kind: "nav", to: START_TO, tone: "primary" };

/**
 * The launch the Session setups screen runs for a setup (`startAction` in src/routes/sessions/setups.tsx),
 * argument for argument: `sessions.new {setup}`, in the setup's own folder when it has one, else the context.
 * Only the screens it refreshes are wider, so the list here shows the new agent. A test keeps the two equal.
 */
export function startSetup(s: Pick<SetupRow, "id" | "name" | "projectPath" | "problems">): ActionDef {
  return {
    label: "Start",
    kind: "launch",
    cmd: "sessions.new",
    args: { setup: s.id },
    tone: "primary",
    project: s.projectPath ?? undefined,
    refresh: ["sessions", "setups", "agents", "running"],
    subject: s.name,
    disabled: s.problems.length > 0,
    reason: s.problems[0],
  };
}

/** True when a setup starts in the header's context: its folder is one of the context's projects. */
const inContextOf = (s: SetupRow, ctx: WorkContext | null) => !!ctx && !!s.projectPath && ctx.projects.includes(s.projectPath);

/**
 * The setups in the order the dialog offers them: those for the current context's projects first, then those
 * that start wherever the context is, then the rest. Within each, the most used first.
 */
export function orderSetups(setups: SetupRow[], ctx: WorkContext | null): SetupRow[] {
  const rank = (s: SetupRow) => (inContextOf(s, ctx) ? 0 : !s.projectPath ? 1 : 2);
  return [...setups].sort((a, b) => rank(a) - rank(b) || b.used - a.used || a.name.localeCompare(b.name));
}

/** The one to pick first: the first that can start, in the order above. */
export function preselect(setups: SetupRow[]): SetupRow | undefined {
  return setups.find((s) => !s.problems.length) ?? setups[0];
}

/** Where a setup will start, in words. */
function startsIn(s: SetupRow, ctx: WorkContext | null): string {
  if (s.projectPath) return s.projectName || s.projectPath;
  if (!ctx) return "Asks for a context";
  if (ctx.kind === "space" && ctx.projects.length > 1) return `Asks which project of ${ctx.name}`;
  return ctx.name;
}

/** Lists the setups, picks the one for the current context, and starts it as the Session setups screen does. */
export function StartDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const q = useCall<SetupList>("setups.list", {}, { enabled: open });
  const ctx = useUi((s) => s.context);
  const run = useRunAction();
  const setups = useMemo(() => orderSetups(q.data?.setups ?? [], ctx), [q.data, ctx]);
  const [picked, setPicked] = useState<string | null>(null);
  useEffect(() => {
    if (!open) setPicked(null);
    else if (!picked && setups.length) setPicked(preselect(setups)?.id ?? null);
  }, [open, picked, setups]);
  const chosen = setups.find((s) => s.id === picked);
  const action = chosen ? startSetup(chosen) : null;

  const start = () => {
    if (!action || action.disabled) return;
    // Close first: when the launch must ask for a context, its question is the only dialog on screen.
    onClose();
    void run(action);
  };

  return (
    <Dialog open={open} onOpenChange={(o) => (o ? null : onClose())}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Start an agent</DialogTitle>
          <DialogDescription>
            Starts a session from one of your setups, as Session setups does. {ctx ? <>The current context is {ctx.name}.</> : "No context is picked, so a setup without a folder asks for one."}
          </DialogDescription>
        </DialogHeader>
        {q.isLoading ? (
          <Loading what="Reading your setups" />
        ) : q.error ? (
          <Problem title="Your setups could not be read" error={q.error} retry={() => q.refetch()} />
        ) : !setups.length ? (
          <div className="space-y-2 border-y border-hair px-2 py-3">
            <p className="font-semibold">No setups yet</p>
            <p className="text-mute">A setup saves the runtime, model, permissions and folder to start a session with.</p>
            <ActionButton action={{ label: "New setup", kind: "nav", to: "/setups/new", tone: "primary" }} />
          </div>
        ) : (
          <div role="listbox" aria-label="Setup to start" className="max-h-72 overflow-y-auto border-y border-hair">
            {setups.map((s) => {
              const on = picked === s.id;
              return (
                <button
                  key={s.id}
                  type="button"
                  role="option"
                  aria-selected={on}
                  onClick={() => setPicked(s.id)}
                  onDoubleClick={() => {
                    setPicked(s.id);
                    if (!s.problems.length) {
                      onClose();
                      void run(startSetup(s));
                    }
                  }}
                  className={cn("block w-full border-b border-hair px-2 py-1 text-left last:border-b-0 hover:bg-tint", on && "bg-rule text-background hover:bg-rule")}
                >
                  <span className="flex items-baseline justify-between gap-3">
                    <span className="font-semibold">{s.name}</span>
                    <span className={cn("shrink-0 text-xs", on ? "text-background/80" : "text-mute")}>{s.runtimeLabel}</span>
                  </span>
                  <span className={cn("block text-xs", on ? "text-background/80" : "text-mute")}>
                    Starts in {startsIn(s, ctx)}
                    {inContextOf(s, ctx) ? " · this context" : ""}
                    {s.model ? <> · <Mono>{s.model}</Mono></> : null}
                    {s.lastUsed ? ` · used ${fmt.ago(s.lastUsed)}` : ""}
                  </span>
                  {s.problems.length ? <span className={cn("block text-xs", on ? "text-background" : "text-warn")}>{s.problems[0]}</span> : null}
                </button>
              );
            })}
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          {setups.length ? <ActionButton size="sm" action={{ label: "Edit setups", kind: "nav", to: "/setups" }} /> : null}
          <Button className="bg-act text-act-on hover:bg-act/85" disabled={!action || action.disabled} title={action?.reason} onClick={start}>
            {chosen ? `Start ${chosen.name}` : "Start"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
