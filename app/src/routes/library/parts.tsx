import { useState, type ReactNode } from "react";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { ActionButton, fmt, useRunAction, type ActionDef, type WorkContext } from "@/components/bolt";
import { cn } from "@/lib/utils";
import type { Command } from "./types";

export const commandPath = (id: string) => `/commands/${fmt.enc(id)}`;
export const projectPath = (project: string) => `/projects/${fmt.enc(project)}`;
export const NEW = "new";

const lastPart = (path: string) => path.split("/").filter(Boolean).pop() ?? path;

/** Where a command will run, in words: its own folder, the home folder, or the context's first project. */
export function runsInLabel(c: Pick<Command, "runsIn" | "projectName">, context: WorkContext | null): string {
  if (c.runsIn === "project") return c.projectName ?? "A fixed folder";
  if (c.runsIn === "home") return "Home folder";
  if (!context) return "You pick a project";
  return context.projects[0] ? lastPart(context.projects[0]) : "Home folder";
}

/** Runs the command in a terminal. Risky ones come back from the core as a preview to confirm. */
export function runAction(c: Command, values?: Record<string, string>): ActionDef {
  return {
    label: "Run",
    kind: "launch",
    cmd: "commands.run",
    args: values ? { id: c.id, values } : { id: c.id },
    tone: c.danger ? "stop" : "plain",
    project: c.project ?? undefined,
    refresh: ["commands"],
  };
}

/** The one next step for a row: run it, or open it when it needs a value or a fix first. */
export function suggested(c: Command): ActionDef {
  if (c.blankProblem) return { label: "Fix the text", kind: "nav", to: commandPath(c.id) };
  if (c.asksFor.length) return { label: "Fill in and run", kind: "nav", to: commandPath(c.id) };
  return runAction(c);
}

export const selectClass = "h-7 max-w-full rounded-sm border border-rule/40 bg-background px-1.5 text-foreground";

/** A plain pick list that fits in a table cell. */
export function Pick({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: string;
  options: { value: string; label: string }[];
  onChange: (value: string) => void;
}) {
  return (
    <select aria-label={label} className={selectClass} value={value} onChange={(e) => onChange(e.target.value)}>
      {options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
  );
}

/** A pick list that saves as soon as a choice is made. */
export function SavePick({
  label,
  value,
  options,
  action,
}: {
  label: string;
  value: string;
  options: { value: string; label: string }[];
  action: (value: string) => ActionDef;
}) {
  const run = useRunAction();
  return <Pick label={label} value={value} options={options} onChange={(v) => void run(action(v))} />;
}

/** A switch that saves as soon as it is flipped. */
export function SaveSwitch({ label, checked, action }: { label: string; checked: boolean; action: (on: boolean) => ActionDef }) {
  const run = useRunAction();
  return (
    <span className="inline-flex items-center gap-2 font-normal">
      <Switch aria-label={label} checked={checked} onCheckedChange={(on) => void run(action(on))} />
      {checked ? "On" : "Off"}
    </span>
  );
}

/** A text box with its own button, for a value that is typed and then saved or added. */
export function SaveText({
  label,
  value,
  placeholder,
  button = "Save",
  mono,
  clearAfter,
  action,
  hint,
}: {
  label: string;
  value: string;
  placeholder?: string;
  button?: string;
  mono?: boolean;
  /** Empty the box once the change happened (for "add" boxes). */
  clearAfter?: boolean;
  action: (value: string) => ActionDef;
  hint?: ReactNode;
}) {
  const [text, setText] = useState<string | null>(null);
  const shown = text ?? value;
  const changed = shown.trim() !== value.trim();
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5 font-normal">
      <Input
        aria-label={label}
        className={cn("h-7 w-64 max-w-full", mono && "font-mono text-xs")}
        value={shown}
        placeholder={placeholder}
        onChange={(e) => setText(e.target.value)}
      />
      <ActionButton
        action={{ ...action(shown.trim()), label: button, disabled: !changed, reason: "Nothing has changed.", tone: changed ? "primary" : "plain" }}
        onDone={() => setText(clearAfter ? "" : null)}
      />
      {hint ? <span className="text-xs text-mute">{hint}</span> : null}
    </span>
  );
}
