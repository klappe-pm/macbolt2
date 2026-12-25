import { useState, type ReactNode } from "react";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { ActionButton, Mono, fmt, useRunAction, type ActionDef, type WorkContext } from "@/components/bolt";
import { cn } from "@/lib/utils";
import type { Command } from "./types";

export const commandPath = (id: string) => `/commands/${fmt.enc(id)}`;
export const projectPath = (project: string) => `/projects/${fmt.enc(project)}`;
export const NEW = "new";

/** The last part of a path: the folder or file name. */
export const lastPart = (path: string) => path.split("/").filter(Boolean).pop() ?? path;

/** The local day a time falls on, "2026-12-24", the way the core counts runs by day. */
export const dayOf = (at: string) => {
  const d = new Date(at);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

/**
 * Opens a file in the editor through `inspect.open`, which checks the path is inside a project, MacBolt's
 * data folder, ~/.claude, ~/.codex or the agent-runtime-config tree. A `change`, not a `launch`: MacBolt's own
 * files belong to no project, so there is no context to ask for. Nothing is refreshed afterwards.
 */
export const openFile = (path: string, label = `Open ${lastPart(path)}`, line?: number): ActionDef => ({
  label,
  kind: "change",
  cmd: "inspect.open",
  args: line ? { path, line } : { path },
  refresh: [],
});

/** Shows a file or folder in the Finder through `inspect.reveal`, under the same check as `openFile`. */
export const revealPath = (path: string, label = "Show in Finder"): ActionDef => ({ label, kind: "change", cmd: "inspect.reveal", args: { path }, refresh: [] });

/**
 * Where a value came from, when that is a file: the path in mono, and a click opens it in the editor at the
 * line when one is given. For a `FieldTable` source or a section note. The shared `Source` in
 * `components/bolt` does the same for a path-shaped string; this one also takes a short label as children
 * and shows keyboard focus.
 */
export function FileSource({ path, line, children }: { path: string; line?: number; children?: ReactNode }) {
  const run = useRunAction();
  return (
    <button
      type="button"
      title="Open in the editor"
      className="cursor-pointer text-left font-mono text-xs break-all underline decoration-mute/60 underline-offset-2 hover:text-act hover:decoration-act focus-visible:rounded-sm focus-visible:ring-2 focus-visible:ring-act focus-visible:outline-none"
      onClick={(e) => {
        e.stopPropagation();
        void run(openFile(path, `Open ${lastPart(path)}`, line));
      }}
    >
      {children ?? <Mono>{path}</Mono>}
    </button>
  );
}

/**
 * Where a command will run, in words: its own folder, the home folder, or the context's project. A space with
 * more than one project asks which one when it runs (the action runner does), so no folder is named for it.
 */
export function runsInLabel(c: Pick<Command, "runsIn" | "projectName">, context: WorkContext | null): string {
  if (c.runsIn === "project") return c.projectName ?? "A fixed folder";
  if (c.runsIn === "home") return "Home folder";
  if (!context) return "You pick a project";
  if (context.kind === "space" && context.projects.length > 1) return `You pick a project in ${context.name}`;
  return context.projects[0] ? lastPart(context.projects[0]) : "Home folder";
}

/** True when running the command will ask which project to run in. */
export function asksForProject(c: Pick<Command, "runsIn">, context: WorkContext | null): boolean {
  return c.runsIn === "context" && (!context || (context.kind === "space" && context.projects.length > 1));
}

/**
 * Runs the command in a terminal. Risky ones come back from the core as a preview to confirm. Only a command
 * that runs in the context is a `launch`: one fixed to the home folder or a folder of its own must not make the
 * runner ask for a context the core will not use.
 */
export function runAction(c: Command, values?: Record<string, string>): ActionDef {
  return {
    label: "Run",
    kind: c.runsIn === "context" ? "launch" : "change",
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

/** A plain pick list that fits in a table cell. With `id`, a visible `<label htmlFor>` names it instead of `aria-label`. */
export function Pick({
  label,
  id,
  value,
  options,
  onChange,
}: {
  label: string;
  id?: string;
  value: string;
  options: { value: string; label: string }[];
  onChange: (value: string) => void;
}) {
  return (
    <select id={id} aria-label={id ? undefined : label} className={selectClass} value={value} onChange={(e) => onChange(e.target.value)}>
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
  const run = useRunAction();
  const shown = text ?? value;
  const changed = shown.trim() !== value.trim();
  const def: ActionDef = { ...action(shown.trim()), label: button, disabled: !changed, reason: "Nothing has changed.", tone: changed ? "primary" : "plain" };
  const done = () => setText(clearAfter ? "" : null);
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5 font-normal">
      <Input
        aria-label={label}
        className={cn("h-7 w-64 max-w-full", mono && "font-mono text-xs")}
        value={shown}
        placeholder={placeholder}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          // Enter saves, as the button does; nothing happens while nothing has changed.
          if (e.key === "Enter" && changed) {
            e.preventDefault();
            void run(def).then((result) => {
              if (result?.done && result.ok !== false && !result.dryRun) done();
            });
          }
        }}
      />
      <ActionButton action={def} onDone={done} />
      {hint ? <span className="text-xs text-mute">{hint}</span> : null}
    </span>
  );
}
