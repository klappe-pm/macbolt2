import { keepPreviousData } from "@tanstack/react-query";
import { ActionButton, Bars, FieldTable, Go, Loading, Mono, Status, Tag, fmt, inContext, useCall, useUi, type Series, type Tone, type WorkContext } from "@/components/bolt";
import type { Args } from "@/lib/api";
import type { Answer, Fact, HourRow, InProject, Need, SourceNote, SourceRead } from "./types";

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
  usageBudget: "the spend budget",
  configSkills: "skills",
  configRules: "rules",
  configHooks: "hooks",
  configAgents: "agents",
  commits: "commits",
  views: "views",
  workspaces: "workspaces",
  agents: "agent runs",
  reports: "reports",
};
const words = (notes: SourceNote[]) => notes.map((n) => SOURCE_WORDS[n.source] ?? n.command).join(", ");

const DAY = 86_400;

/** How old an answer is, in plain words: "3 min ago", "2 hours ago", "4 days ago". */
export function ageWords(seconds: number | null | undefined): string {
  if (seconds == null || !Number.isFinite(seconds)) return "";
  if (seconds < 60) return "under a minute ago";
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min ago`;
  if (seconds < DAY) {
    const h = Math.floor(seconds / 3600);
    return `${h} ${h === 1 ? "hour" : "hours"} ago`;
  }
  const d = Math.floor(seconds / DAY);
  return `${d} ${d === 1 ? "day" : "days"} ago`;
}

/** The oldest age among notes that carry one; undefined when none does. */
const oldest = (notes: SourceNote[]) => notes.reduce<number | undefined>((acc, n) => (n.ageSeconds == null ? acc : Math.max(acc ?? 0, n.ageSeconds)), undefined);

/**
 * Says which parts are missing or old, and how old, so a short list is never mistaken for a complete one.
 * With `reads`, it also opens to the list of commands the screen was read from, each with its age.
 */
export function Notes({ notes, reads }: { notes: SourceNote[] | undefined; reads?: SourceRead[] }) {
  const all = notes ?? [];
  const missing = all.filter((n) => !n.stale && n.problem === STILL_READING);
  const old = all.filter((n) => n.stale && n.problem === STILL_READING);
  const broken = all.filter((n) => n.problem !== STILL_READING);
  const dayOld = all.filter((n) => n.stale && (n.ageSeconds ?? 0) >= DAY);
  if (!all.length && !reads?.length) return null;
  const oldAge = oldest(old);
  return (
    <div role="status" className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-hair px-4 py-1 text-xs text-mute">
      {missing.length ? <span>Still reading, not shown yet: {words(missing)}.</span> : null}
      {old.length ? (
        <span title={words(old)}>
          Reading {old.length === 1 ? words(old) : `${old.length} sources`} again.{" "}
          {oldAge == null ? "The last answer is shown until then." : `Shown as of ${ageWords(oldAge)}.`}
        </span>
      ) : null}
      {broken.map((n) => (
        <span key={n.source} className="inline-flex flex-wrap items-center gap-1">
          <Tag tone="warn">{n.stale ? "Old" : "Not shown"}</Tag> {SOURCE_WORDS[n.source] ?? n.source} (<Mono>{n.command}</Mono>): {n.problem}
          {n.stale && n.ageSeconds != null ? ` (shown as of ${ageWords(n.ageSeconds)})` : ""}
          {n.action ? <ActionButton action={n.action} /> : null}
        </span>
      ))}
      {dayOld.length ? <span className="font-semibold text-warn">What is shown for {words(dayOld)} is more than a day old.</span> : null}
      {reads?.length ? <ReadFrom reads={reads} /> : null}
    </div>
  );
}

/** The commands a screen was read from, each with its age, behind one line. */
function ReadFrom({ reads }: { reads: SourceRead[] }) {
  const sorted = [...reads].sort((a, b) => a.source.localeCompare(b.source));
  return (
    <details className="basis-full">
      <summary className="cursor-pointer select-none">Read from {reads.length === 1 ? "1 command" : `${reads.length} commands`}</summary>
      <ul className="mt-1 grid gap-x-4 gap-y-0.5 sm:grid-cols-2 lg:grid-cols-3">
        {sorted.map((r) => (
          <li key={r.source} className="flex items-baseline justify-between gap-2">
            <span>
              {SOURCE_WORDS[r.source] ?? r.source} <Mono>{r.command}</Mono>
            </span>
            <span className="whitespace-nowrap">{r.ageSeconds < 60 ? "just now" : ageWords(r.ageSeconds)}</span>
          </li>
        ))}
      </ul>
    </details>
  );
}

export const Dash = () => <span className="text-mute/60">–</span>;

/** What the row colours mean, once, at the top of a screen that uses them. */
export function ColourKey() {
  return (
    <p className="flex flex-wrap items-center gap-x-4 gap-y-0.5 border-b border-hair px-4 py-1 text-xs text-mute">
      <Status tone="act">Do this next</Status>
      <Status tone="go">Running</Status>
      <Status tone="warn">Check this</Status>
      <Status tone="stop">Failing, or stops something</Status>
    </p>
  );
}

/** Names, one tag each, so a row never joins them into one cell. */
export function Names({ names }: { names: string[] | null | undefined }) {
  if (!names?.length) return <Dash />;
  return (
    <span className="inline-flex flex-wrap gap-1">
      {names.map((n) => (
        <Tag key={n}>{n}</Tag>
      ))}
    </span>
  );
}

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

/**
 * One colour per kind of work, the same wherever that kind is charted. Prompts are only on the hour
 * chart and jobs only on the timeline, so they share the fifth colour; commands are the sixth series
 * of the timeline, the mute grey.
 */
export const WORK_COLOR: Record<string, string> = {
  commits: "var(--chart-1)",
  sessions: "var(--chart-2)",
  prompts: "var(--chart-5)",
  pulls: "var(--chart-4)",
  jobs: "var(--chart-5)",
  spaces: "var(--chart-3)",
  commands: "var(--ds-role-on-surface-variant)",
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

/** The day's hours as a chart. A picked bar hands back its hour ("09") so the screen can list that hour. */
export function HourBars({ rows, onPick, reading }: { rows: HourRow[]; onPick?: (hour: string) => void; reading?: boolean }) {
  const hours = workedHours(rows);
  if (!hours.length && reading) return <Loading what="Reading commits" />;
  if (!hours.length) return <p className="px-4 py-2 text-mute">No commits, sessions, prompts or pull requests.</p>;
  return <Bars data={hours} xKey="hour" formatX={hourLabel} series={HOUR_SERIES} height={170} onPick={onPick ? (row) => onPick(String(row.hour ?? "")) : undefined} />;
}

const factValue = (f: Fact) => (typeof f.value === "number" ? (f.format === "money" ? fmt.money(f.value) : f.format === "count" ? fmt.count(f.value) : f.value.toLocaleString()) : (f.value ?? ""));

/** The numbers, each a link to the list behind it, with the command it was counted from. */
export function Facts({ facts }: { facts: Fact[] }) {
  return <FieldTable rows={facts.map((f) => ({ field: f.field, value: <Go to={f.to}>{factValue(f)}</Go>, source: f.source || undefined }))} />;
}
