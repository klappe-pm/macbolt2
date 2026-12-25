import type { ReactNode } from "react";
import { useSearchParams } from "react-router-dom";
import { Bars, DataTable, Go, Mono, Status, fmt, type ActionDef, type Column, type FieldRow, type TabDef } from "@/components/bolt";
import type { Tone } from "@/components/bolt";
import { cn } from "@/lib/utils";
import type { Commit, History, LineChange, PlanItem, PlanStatus, Todo } from "./types";

/** The five views of the working day. Yesterday and Today belong to the overview screens. */
export const DAY_TABS: TabDef[] = [
  { to: "/yesterday", label: "Yesterday" },
  { to: "/today", label: "Today" },
  { to: "/plan", label: "Plan" },
  { to: "/todos", label: "To-dos" },
  { to: "/calendar", label: "Calendar" },
];

export const projectTo = (project: string) => `/projects/${fmt.enc(project)}`;
export const planTo = (id: string) => `/plan/${fmt.enc(id)}`;
export const todoTo = (id: string) => `/todos/${fmt.enc(id)}`;

/** A `YYYY-MM-DD` day as a local date (not midnight UTC, which is the day before in the Americas). */
export function parseDay(iso: string): Date {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(y, (m || 1) - 1, d || 1);
}

export function isoDay(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export function addDays(iso: string, n: number): string {
  const d = parseDay(iso);
  d.setDate(d.getDate() + n);
  return isoDay(d);
}

export const todayIso = () => isoDay(new Date());

/** "Thu 24 Dec" */
export function dayLabel(iso: string): string {
  return parseDay(iso).toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" });
}

function daysBetween(a: string, b: string): number {
  return Math.round((parseDay(b).getTime() - parseDay(a).getTime()) / 86_400_000);
}

/** A due date in the words a person uses: "Today", "Tomorrow", "3 days late", "Thu 24 Dec". */
export function dueWords(due: string, today = todayIso()): string {
  const n = daysBetween(today, due);
  if (n === 0) return "Today";
  if (n === 1) return "Tomorrow";
  if (n === -1) return "Yesterday";
  if (n < 0) return `${-n} days late`;
  return dayLabel(due);
}

/** The due date cell: red when late and still open, blue when it is today. */
export function Due({ due, done, today = todayIso() }: { due: string | null; done?: boolean; today?: string }) {
  if (!due) return <span className="text-mute/60">–</span>;
  const late = !done && due < today;
  return (
    <span className={cn("whitespace-nowrap", late && "font-semibold text-stop", !done && due === today && "font-semibold text-act")} title={due}>
      {done ? dayLabel(due) : dueWords(due, today)}
    </span>
  );
}

const STATUS_TONE: Record<PlanStatus, Tone> = { "in progress": "go", blocked: "stop", open: "none", done: "none" };
const STATUS_WORD: Record<PlanStatus, string> = { "in progress": "In progress", blocked: "Blocked", open: "Open", done: "Done" };

export const statusWord = (s: PlanStatus) => STATUS_WORD[s] ?? s;

export function PlanStatusCell({ status }: { status: PlanStatus }) {
  return <Status tone={STATUS_TONE[status] ?? "none"}>{statusWord(status)}</Status>;
}

/** Only two things tint a whole row: it is blocked, or it is late. */
export function itemTone(item: { status?: string; due: string | null; done: boolean }, today = todayIso()): Tone | undefined {
  if (item.done) return undefined;
  if (item.status === "blocked") return "stop";
  if (item.due && item.due < today) return "warn";
  return undefined;
}

/** The project name, linked to its screen when the project is on this Mac. */
export function ProjectCell({ project, name }: { project: string | null; name: string | null }) {
  if (!name) return <span className="text-mute/60">–</span>;
  return project ? <Go to={projectTo(project)}>{name}</Go> : <span>{name}</span>;
}

/** Small filter buttons. One is always pressed. */
export function Chips<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: { value: T; label: string; count?: number }[];
  onChange: (value: T) => void;
}) {
  return (
    <div role="group" aria-label={label} className="flex flex-wrap items-center gap-1">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          aria-pressed={o.value === value}
          onClick={() => onChange(o.value)}
          className={cn(
            "rounded-sm border px-2 py-0.5 text-xs font-semibold whitespace-nowrap",
            o.value === value ? "border-rule bg-rule text-background" : "border-hair text-mute hover:bg-tint hover:text-foreground",
          )}
        >
          {o.label}
          {o.count != null ? <span className="ml-1 font-normal opacity-70">{o.count}</span> : null}
        </button>
      ))}
    </div>
  );
}

/** The strip of filters under the page header. */
export function FilterBar({ children }: { children: ReactNode }) {
  return <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 border-b border-hair px-4 py-1.5">{children}</div>;
}

export const SELECT_CLASS =
  "h-7 max-w-64 rounded-sm border border-rule/40 bg-background px-1.5 text-foreground outline-none focus-visible:border-act";

/** Filters kept in the address, so a filtered list is a link and Back works. */
export function useFilters() {
  const [params, setParams] = useSearchParams();
  const set = (changes: Record<string, string | null>) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(changes)) {
      if (v == null || v === "") next.delete(k);
      else next.set(k, v);
    }
    setParams(next, { replace: true });
  };
  return { get: (key: string) => params.get(key), set };
}

export function planActions(item: PlanItem): { tick?: ActionDef; open: ActionDef } {
  const open: ActionDef = { label: "Open file", kind: "launch", cmd: "plan.open", args: { id: item.id }, project: item.project };
  if (!item.canTick) return { open };
  const tick: ActionDef = item.done
    ? { label: "Mark open", kind: "change", cmd: "plan.setDone", args: { id: item.id, done: false }, refresh: ["plan", "calendar"] }
    : { label: "Mark done", kind: "change", cmd: "plan.setDone", args: { id: item.id, done: true }, tone: "primary", refresh: ["plan", "calendar"] };
  return { tick, open };
}

/** The one next step for a plan row: tick the box when there is one to tick, otherwise open the file. */
export function planSuggested(item: PlanItem): ActionDef {
  const a = planActions(item);
  return item.suggested === "markDone" && a.tick ? a.tick : a.open;
}

export function todoActions(todo: Todo): { complete?: ActionDef; open: ActionDef } {
  const open: ActionDef = {
    label: todo.kind === "issue" ? "Open issue" : "Open file",
    kind: "launch",
    cmd: "todos.open",
    args: { id: todo.id },
    project: todo.project ?? undefined,
  };
  if (todo.done) return { open };
  if (todo.kind === "task")
    return { open, complete: { label: "Mark done", kind: "change", cmd: "todos.complete", args: { id: todo.id }, tone: "primary", refresh: ["todos", "calendar"] } };
  if (todo.kind === "issue")
    return { open, complete: { label: "Close issue", kind: "change", cmd: "todos.complete", args: { id: todo.id }, tone: "stop", refresh: ["todos", "calendar"] } };
  return { open };
}

/** Ticking a box is one click. Closing an issue is not the default: the row offers the issue itself. */
export function todoSuggested(todo: Todo): ActionDef {
  const a = todoActions(todo);
  return todo.kind === "task" && a.complete ? a.complete : a.open;
}

export const KIND_WORD: Record<Todo["kind"], string> = { task: "Task file", code: "Code comment", issue: "Issue" };

/** Field rows that say when the line last changed and who changed it. */
export function changeRows(line: LineChange | null, modified: string | null | undefined, file: string | null): FieldRow[] {
  const rows: FieldRow[] = [];
  if (line) {
    rows.push({
      field: "Line last changed",
      value: line.committed ? `${fmt.ago(line.when)} by ${line.author}` : "Not committed yet",
      source: line.hash ? `git blame · ${line.hash}` : "git blame",
    });
    if (line.committed && line.subject) rows.push({ field: "In the change", value: line.subject, source: line.hash ?? undefined });
  }
  if (modified) rows.push({ field: "File last saved", value: `${fmt.ago(modified)} (${fmt.dateTime(modified)})`, source: file ?? undefined });
  return rows;
}

const commitColumns: Column<Commit>[] = [
  { key: "subject", header: "Change", value: (c) => c.subject },
  { key: "day", header: "Day", value: (c) => c.day, cell: (c) => dayLabel(c.day) },
  { key: "author", header: "By", value: (c) => c.author },
  { key: "hash", header: "Commit", value: (c) => c.hash, mono: true },
];

/** Fills the quiet days in, so the space between two bars is the time between them. */
function everyDay(days: History["days"]): History["days"] {
  if (days.length < 1) return days;
  const sorted = [...days].sort((a, b) => a.day.localeCompare(b.day));
  const last = sorted[sorted.length - 1].day;
  // At least two weeks, so one busy day does not look like the whole story. Long histories keep only their busy days.
  const first = sorted[0].day < addDays(last, -13) ? sorted[0].day : addDays(last, -13);
  if (daysBetween(first, last) > 120) return sorted;
  const byDay = new Map(sorted.map((d) => [d.day, d]));
  const out: History["days"] = [];
  for (let d = first; d <= last; d = addDays(d, 1)) out.push(byDay.get(d) ?? ({ day: d, commits: 0, events: 0 } as History["days"][number]));
  return out;
}

/** How often the source changed, by day, and the changes themselves. */
export function HistoryBlock({ history, unit, project }: { history: History; unit: "commits" | "events"; project: string | null }) {
  const label = unit === "commits" ? "Commits to the file" : "Comments and changes";
  return (
    <>
      <Bars data={everyDay(history.days)} series={[{ key: unit, label }]} height={150} />
      {history.commits.length ? (
        <DataTable
          rows={history.commits}
          columns={commitColumns}
          rowKey={(c) => c.hash}
          rowTo={project ? () => `/repos/${fmt.enc(project)}` : undefined}
          searchable={false}
        />
      ) : null}
      {history.command ? (
        <div className="px-4 py-1 text-xs text-mute">
          From <Mono>{history.command}</Mono>
        </div>
      ) : null}
    </>
  );
}
