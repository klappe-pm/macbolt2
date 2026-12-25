import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { AlertTriangle, Inbox, Loader2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { useRunAction, type ActionDef } from "@/lib/actions";
import type { ActionResult } from "@/lib/api";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

export type Tone = "act" | "go" | "warn" | "stop" | "none";

const TAG: Record<Tone, string> = {
  act: "bg-act-soft text-act-soft-on",
  go: "bg-go-soft text-go-soft-on",
  warn: "bg-warn-soft text-warn-soft-on",
  stop: "bg-stop-soft text-stop-soft-on",
  none: "bg-secondary text-foreground",
};

/** A short state word: "Running", "Drifted", "Blocked". */
export function Tag({ tone = "none", children, className }: { tone?: Tone; children: ReactNode; className?: string }) {
  return (
    <span className={cn("inline-block rounded-sm px-1.5 py-px text-xs font-semibold whitespace-nowrap", TAG[tone], className)}>
      {children}
    </span>
  );
}

/** A dot plus a word. The word carries the meaning; the dot only repeats it. */
export function Status({ tone = "none", children }: { tone?: Tone; children: ReactNode }) {
  const dot = { act: "bg-act", go: "bg-go", warn: "bg-warn", stop: "bg-stop", none: "bg-mute" }[tone];
  const text = { act: "text-act", go: "text-go", warn: "text-warn", stop: "text-stop", none: "text-mute" }[tone];
  return (
    <span className={cn("inline-flex items-center gap-1.5 font-semibold whitespace-nowrap", text)}>
      <span className={cn("size-2 rounded-full", dot)} aria-hidden />
      {children}
    </span>
  );
}

export function Mono({ children, className }: { children: ReactNode; className?: string }) {
  return <span className={cn("font-mono text-xs", className)}>{children}</span>;
}

/** An underlined link to another screen. Use for every value that has a detail view. */
export function Go({ to, children, className }: { to: string; children: ReactNode; className?: string }) {
  return (
    <Link
      to={to}
      className={cn("underline decoration-hair underline-offset-2 hover:decoration-act hover:text-act", className)}
      onClick={(e) => e.stopPropagation()}
    >
      {children}
    </Link>
  );
}

const BTN: Record<NonNullable<ActionDef["tone"]>, string> = {
  primary: "bg-act text-act-on hover:bg-act/85 border-act",
  go: "bg-go text-go-on hover:bg-go/85 border-go",
  stop: "bg-background text-stop border-stop hover:bg-stop-soft",
  plain: "bg-background text-foreground border-rule/40 hover:bg-tint",
};

/**
 * The one button. Runs through the launch guard and the confirm step. `onDone` is called with the answer
 * only when it really happened: not after a cancel, a failure or a dry run.
 */
export function ActionButton({
  action,
  size = "xs",
  className,
  onDone,
}: {
  action: ActionDef;
  size?: "xs" | "sm";
  className?: string;
  onDone?: (result: ActionResult) => void;
}) {
  const run = useRunAction();
  const button = (
    <Button
      size={size}
      disabled={action.disabled}
      className={cn("border font-semibold", BTN[action.tone ?? "plain"], action.current && "border-rule bg-rule text-background hover:bg-rule/90 hover:text-background", className)}
      aria-pressed={action.current}
      onClick={(e) => {
        e.stopPropagation();
        void run(action).then((result) => {
          if (result?.done && result.ok !== false && !result.dryRun) onDone?.(result);
        });
      }}
    >
      {action.label}
    </Button>
  );
  if (action.disabled && action.reason) {
    return (
      <Tooltip>
        <TooltipTrigger asChild>
          <span tabIndex={0}>{button}</span>
        </TooltipTrigger>
        <TooltipContent>{action.reason}</TooltipContent>
      </Tooltip>
    );
  }
  return button;
}

export function Actions({ actions }: { actions: ActionDef[] }) {
  return (
    <span className="inline-flex items-center gap-1">
      {actions.map((a) => (
        <ActionButton key={a.label} action={a} />
      ))}
    </span>
  );
}

export function Loading({ what = "Reading this Mac" }: { what?: string }) {
  return (
    <div className="flex items-center gap-2 p-4 text-mute" role="status">
      <Loader2 className="size-4 animate-spin" aria-hidden />
      {what}…
    </div>
  );
}

/** Says what went wrong and what to do about it. */
export function Problem({ title = "This could not be read", error, retry }: { title?: string; error?: unknown; retry?: () => void }) {
  const message = error instanceof Error ? error.message : error ? String(error) : "";
  return (
    <div className="m-3 flex items-start gap-2 rounded-md border border-stop/40 bg-stop-soft p-3 text-stop-soft-on" role="alert">
      <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
      <div className="min-w-0 flex-1">
        <div className="font-semibold">{title}</div>
        {message ? <div className="font-mono text-xs break-words whitespace-pre-wrap">{message}</div> : null}
      </div>
      {retry ? (
        <Button size="xs" variant="outline" onClick={retry}>
          Try again
        </Button>
      ) : null}
    </div>
  );
}

/** An honest empty state: what is missing, why, and the one thing to do next. */
export function Empty({ title, body, action }: { title: string; body?: ReactNode; action?: ActionDef }) {
  return (
    <div className="flex items-start gap-3 p-4">
      <Inbox className="mt-0.5 size-4 shrink-0 text-mute" aria-hidden />
      <div className="space-y-1">
        <div className="font-semibold">{title}</div>
        {body ? <div className="max-w-[70ch] text-mute">{body}</div> : null}
        {action ? <ActionButton action={action} size="sm" className="mt-1" /> : null}
      </div>
    </div>
  );
}
