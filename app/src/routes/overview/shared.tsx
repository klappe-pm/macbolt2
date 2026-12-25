import { keepPreviousData } from "@tanstack/react-query";
import { Bars, FieldTable, Go, Loading, Tag, fmt, inContext, useCall, useUi, type Series, type Tone, type WorkContext } from "@/components/bolt";
import type { Args } from "@/lib/api";
import type { Answer, Fact, HourRow, InProject, Need, SourceNote } from "./types";

const STILL_READING = "still reading";

/** Reads an overview answer. While a slow source is still being read it asks again shortly, then once a minute.
 * `keepPrevious` leaves the last answer on screen while a changed filter is read. */
export function useOverview<T extends Answer>(cmd: string, args: Args = {}, keepPrevious = false) {
  return useCall<T>(cmd, args, {
    ...(keepPrevious ? { placeholderData: keepPreviousData as never } : {}),
    refetchInterval: (query) => (query.state.data?.notes?.some((n) => n.problem === STILL_READING) ? 2500 : 60_000),
  });
}

/**
 * The project whose context a row belongs to: a worktree counts for the project it was made from,
 * unless the context is that worktree itself. Tables ask again whenever the context changes.
 */
export function projectOf(row: InProject): string | null | undefined {
  const { context } = useUi.getState();
  if (!row.worktreeOf || (context && row.project && inContext(row.project, context, true))) return row.project;
  return row.worktreeOf;
}

/** The first rows for a short list, with at most `perKind` of one kind so none crowds out the rest. */
export function topNeeds(items: Need[], context: WorkContext | null, filter: boolean, cap = 8, perKind = 3): { rows: Need[]; total: number } {
  const mine = items.filter((n) => inContext(projectOf(n), context, filter));
  const seen = new Map<string, number>();
  const rows = mine.filter((n) => {
    const k = (seen.get(n.kind) ?? 0) + 1;
    seen.set(n.kind, k);
    return k <= perKind;
  });
  return { rows: rows.slice(0, cap), total: mine.length };
}

/** True while one of these sources has no answer at all yet, so an empty list would claim too much. */
export const stillReading = (notes: SourceNote[] | undefined, sources?: string[]) =>
  (notes ?? []).some((n) => !n.stale && n.problem === STILL_READING && (!sources || sources.includes(n.source)));

const SOURCE_WORDS: Record<string, string> = {
  projects: "projects",
  repos: "repositories",
  running: "running processes",
  containers: "containers",
  jobs: "background jobs",
  pullsYours: "your open pull requests",
  pullsReview: "reviews asked of you",
  prHistory: "past pull requests",
  sessions: "sessions",
  prompts: "prompts",
  setups: "session setups",
  drift: "drift",
  spaces: "spaces",
  accounts: "accounts",
  domains: "domains",
  plan: "plan items",
  todos: "to-dos",
  ds: "design system",
  commands: "commands",
  usageToday: "today's usage",
  commits: "commits",
};
const words = (notes: SourceNote[]) => notes.map((n) => SOURCE_WORDS[n.source] ?? n.command).join(", ");

/** Says which parts are missing or old, so a short list is never mistaken for a complete one. */
export function Notes({ notes }: { notes: SourceNote[] | undefined }) {
  const all = notes ?? [];
  const missing = all.filter((n) => !n.stale && n.problem === STILL_READING);
  const old = all.filter((n) => n.stale && n.problem === STILL_READING);
  const broken = all.filter((n) => n.problem !== STILL_READING);
  if (!all.length) return null;
  return (
    <div role="status" className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-hair px-4 py-1 text-xs text-mute">
      {missing.length ? <span>Still reading, not shown yet: {words(missing)}.</span> : null}
      {old.length ? <span title={words(old)}>Reading {old.length === 1 ? words(old) : `${old.length} sources`} again. The last answer is shown until then.</span> : null}
      {broken.map((n) => (
        <span key={n.source}>
          <Tag tone="warn">{n.stale ? "Old" : "Not shown"}</Tag> {SOURCE_WORDS[n.source] ?? n.command}: {n.problem}
        </span>
      ))}
    </div>
  );
}

export const Dash = () => <span className="text-mute/60">–</span>;

/** A project's name, linked when it has a screen of its own. */
export function ProjectName({ row }: { row: InProject }) {
  if (!row.projectName) return <Dash />;
  return (
    <span title={row.project ?? undefined}>
      {row.project && row.known !== false ? <Go to={`/projects/${fmt.enc(row.project)}`}>{row.projectName}</Go> : row.projectName}
    </span>
  );
}

/** A number that leads to its detail; zero stays quiet. */
export function Num({ n, to }: { n: number | null | undefined; to?: string | null }) {
  if (n == null) return <Dash />;
  if (!n) return <span className="text-mute/60">0</span>;
  return to ? <Go to={to}>{n.toLocaleString()}</Go> : <>{n.toLocaleString()}</>;
}

/** "3h ago" for the past, the date itself for a due or renewal date. */
export function since(when: string | null | undefined): string {
  if (!when) return "";
  if (/^\d{4}-\d{2}-\d{2}$/.test(when) || Date.parse(when) > Date.now() + 60_000) return fmt.day(when);
  return fmt.ago(when);
}

export function clock(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
}

export function longDay(day: string): string {
  return new Date(`${day}T00:00:00`).toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" });
}

export const checksTone = (state: string | null): Tone => (state === "fail" ? "stop" : state === "pending" ? "warn" : state === "pass" ? "go" : "none");

/** One colour per kind of work, the same on every chart of the day. */
export const WORK_COLOR: Record<string, string> = {
  commits: "var(--chart-1)",
  sessions: "var(--chart-2)",
  prompts: "var(--chart-5)",
  pulls: "var(--chart-4)",
  jobs: "var(--ds-role-on-surface-variant)",
  spaces: "var(--chart-3)",
  commands: "var(--ds-role-outline)",
};
export const HOUR_SERIES: Series[] = [
  { key: "commits", label: "Commits", color: WORK_COLOR.commits },
  { key: "sessions", label: "Sessions started", color: WORK_COLOR.sessions },
  { key: "prompts", label: "Prompts", color: WORK_COLOR.prompts },
  { key: "pulls", label: "Pull requests", color: WORK_COLOR.pulls },
];
/** "4 PM" or "16", the way this Mac writes the hour. */
const hourLabel = (h: string) => new Date(2000, 0, 1, Number(h)).toLocaleTimeString(undefined, { hour: "numeric" });

/** The hours from the first to the last one with work in it. */
export function workedHours(rows: HourRow[]): HourRow[] {
  const busy = rows.map((r) => r.commits + r.sessions + r.prompts + r.pulls > 0);
  const first = busy.indexOf(true);
  return first < 0 ? [] : rows.slice(first, busy.lastIndexOf(true) + 1);
}

export function HourBars({ rows, onPick, reading }: { rows: HourRow[]; onPick?: () => void; reading?: boolean }) {
  const hours = workedHours(rows);
  if (!hours.length && reading) return <Loading what="Reading commits" />;
  if (!hours.length) return <p className="px-4 py-2 text-mute">No commits, sessions, prompts or pull requests.</p>;
  return <Bars data={hours} xKey="hour" formatX={hourLabel} series={HOUR_SERIES} height={170} onPick={onPick} />;
}

const factValue = (f: Fact) => (typeof f.value === "number" ? (f.format === "money" ? fmt.money(f.value) : f.format === "count" ? fmt.count(f.value) : f.value.toLocaleString()) : (f.value ?? ""));

export function Facts({ facts }: { facts: Fact[] }) {
  return <FieldTable rows={facts.map((f) => ({ field: f.field, value: <Go to={f.to}>{factValue(f)}</Go> }))} />;
}
