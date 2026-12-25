import { useMemo } from "react";
import { Link } from "react-router-dom";
import { ActionButton, DataTable, Loading, Page, Problem, Section, Status, useCall, useRunAction, type ActionDef, type Column } from "@/components/bolt";
import type { Tone } from "@/components/bolt";
import { cn } from "@/lib/utils";
import { Chips, DAY_TABS, FilterBar, ProjectCell, addDays, dayLabel, parseDay, projectTo, useFilters } from "./shared";
import type { CalendarItem, CalendarKind, CalendarList, CalendarMilestones, CalendarSource } from "./types";

const KIND_WORD: Record<CalendarKind, string> = { plan: "Plan", todo: "To-do", job: "Scheduled job", milestone: "Milestone", release: "Release" };
const STATE_WORD: Record<CalendarItem["state"], string> = { due: "Due", overdue: "Late", done: "Done", scheduled: "Scheduled", planned: "Planned", released: "Released" };
const STATE_TONE: Record<CalendarItem["state"], Tone> = { due: "act", overdue: "stop", done: "none", scheduled: "go", planned: "none", released: "none" };
const LINE_TONE: Record<Tone, string> = { act: "text-act", stop: "text-stop", go: "text-go", warn: "text-warn", none: "text-foreground" };

/** The entry's one next step: its own screen when it has one, otherwise its source. */
function suggested(item: CalendarItem): ActionDef | null {
  if (item.kind === "plan" && item.to) return { label: "Open plan item", kind: "nav", to: item.to };
  if (item.kind === "todo" && item.to) return { label: "Open to-do", kind: "nav", to: item.to };
  if (item.kind === "job" && item.to) return { label: "Open jobs", kind: "nav", to: item.to };
  if (item.open) return { label: item.open, kind: "launch", cmd: "calendar.open", args: { id: item.id }, project: item.project ?? undefined };
  return null;
}

/** Its own screen, or its project's when it has none. */
const entryTo = (i: CalendarItem) => i.to ?? (i.project ? projectTo(i.project) : undefined);

const columns: Column<CalendarItem>[] = [
  { key: "what", header: "What", value: (i) => i.what },
  {
    key: "suggested",
    header: "Suggested",
    plain: true,
    cell: (i) => {
      const a = suggested(i);
      return a ? <ActionButton action={a} /> : <span className="text-mute/60">–</span>;
    },
  },
  { key: "date", header: "Date", value: (i) => `${i.date} ${i.time ?? ""}`, cell: (i) => dayLabel(i.date) },
  { key: "time", header: "Time", hideBlank: true, value: (i) => i.time, mono: true },
  { key: "project", header: "Project", value: (i) => i.projectName, cell: (i) => <ProjectCell project={i.project} name={i.projectName} /> },
  { key: "kind", header: "Kind", value: (i) => KIND_WORD[i.kind] },
  { key: "state", header: "State", value: (i) => STATE_WORD[i.state], cell: (i) => <Status tone={STATE_TONE[i.state]}>{STATE_WORD[i.state]}</Status> },
  { key: "source", header: "Source", value: (i) => i.source, mono: true },
];

const SOURCE_TO: Partial<Record<CalendarKind, { label: string; to: string }>> = {
  plan: { label: "Open plan", to: "/plan" },
  todo: { label: "Open to-dos", to: "/todos" },
  job: { label: "Open jobs", to: "/jobs" },
};
const sourceColumns: Column<CalendarSource>[] = [
  { key: "label", header: "Source", value: (s) => s.label },
  {
    key: "suggested",
    header: "Open",
    plain: true,
    cell: (s) => {
      const go = SOURCE_TO[s.kind];
      return go ? <ActionButton action={{ label: go.label, kind: "nav", to: go.to }} /> : <span className="text-mute/60">–</span>;
    },
  },
  { key: "count", header: "Dated", value: (s) => s.count, align: "right" },
  { key: "note", header: "What was found", value: (s) => s.note, cell: (s) => (s.available ? s.note : <><Status tone="warn">Not available</Status> {s.note}</>) },
  { key: "fix", header: "To fix it", value: (s) => s.fix, mono: true, hideBlank: true },
  { key: "reads", header: "Reads", value: (s) => s.reads, mono: true },
];

/** The first day of the week where this Mac is: Sunday in the US, Monday in most other places. */
function weekStart(): number {
  try {
    const locale = new Intl.Locale(navigator.language) as Intl.Locale & { getWeekInfo?: () => { firstDay: number }; weekInfo?: { firstDay: number } };
    const first = locale.getWeekInfo?.().firstDay ?? locale.weekInfo?.firstDay;
    if (first) return first % 7;
  } catch {
    // fall through
  }
  return /-(US|CA|MX|JP|IL|BR|AU)$/i.test(typeof navigator !== "undefined" ? navigator.language : "") ? 0 : 1;
}

const MAX_LINES = 3;

/** A dense month grid: one cell per day, entries as short lines, today marked. */
function MonthGrid({ data, items, picked, onPick }: { data: CalendarList; items: CalendarItem[]; picked: string | null; onPick: (day: string | null) => void }) {
  const run = useRunAction();
  const byDay = useMemo(() => {
    const m = new Map<string, CalendarItem[]>();
    for (const i of items) m.set(i.date, [...(m.get(i.date) ?? []), i]);
    return m;
  }, [items]);
  const weeks = useMemo(() => {
    const start = weekStart();
    let first = data.from;
    while (parseDay(first).getDay() !== start) first = addDays(first, -1);
    let last = data.to;
    while (parseDay(addDays(last, 1)).getDay() !== start) last = addDays(last, 1);
    const out: string[][] = [];
    for (let d = first; d <= last; d = addDays(d, 7)) out.push(Array.from({ length: 7 }, (_, k) => addDays(d, k)));
    return out;
  }, [data.from, data.to]);

  return (
    <div className="overflow-x-auto border-b border-hair">
      <table className="w-full table-fixed border-collapse" aria-label="Calendar">
        <thead>
          <tr>
            {weeks[0].map((d) => (
              <th key={d} scope="col" className="border-b border-rule bg-tint px-1.5 py-0.5 text-left text-[10px] font-bold tracking-[0.08em] uppercase">
                {parseDay(d).toLocaleDateString(undefined, { weekday: "short" })}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {weeks.map((week) => (
            // An empty week takes one line; a week with entries, or this one, gets room for them.
            <tr key={week[0]} className={week.some((d) => byDay.has(d) || d === data.today) ? "h-[58px]" : "h-[26px]"}>
              {week.map((d) => {
                const list = byDay.get(d) ?? [];
                const inWindow = d >= data.from && d <= data.to;
                const isToday = d === data.today;
                const date = parseDay(d);
                return (
                  <td
                    key={d}
                    data-day={d}
                    aria-current={isToday ? "date" : undefined}
                    className={cn(
                      "border border-hair px-1 py-0.5 align-top",
                      !inWindow && "bg-tint/60 text-mute",
                      isToday && "bg-act-soft outline-2 -outline-offset-2 outline-act",
                      picked === d && !isToday && "bg-tint",
                    )}
                  >
                    <div className="flex items-baseline justify-between gap-1">
                      <button
                        type="button"
                        className={cn("text-xs font-bold hover:text-act hover:underline", isToday && "text-act")}
                        aria-pressed={picked === d}
                        aria-label={`${dayLabel(d)}: ${list.length} ${list.length === 1 ? "entry" : "entries"}`}
                        onClick={() => onPick(picked === d ? null : d)}
                      >
                        {date.getDate() === 1 || d === weeks[0][0] ? date.toLocaleDateString(undefined, { day: "numeric", month: "short" }) : date.getDate()}
                      </button>
                      {isToday ? <span className="hidden text-[10px] font-bold tracking-wide text-act uppercase md:inline">Today</span> : null}
                    </div>
                    {list.slice(0, MAX_LINES).map((i) => {
                      const text = `${i.time ? `${i.time} ` : ""}${i.what}`;
                      const cls = cn("block truncate text-[11px] leading-[14px] hover:underline", LINE_TONE[STATE_TONE[i.state]], i.state === "done" && "text-mute line-through");
                      const a = suggested(i);
                      return i.to ? (
                        <Link key={i.id} to={i.to} className={cls} title={`${text} · ${KIND_WORD[i.kind]}`}>
                          {text}
                        </Link>
                      ) : a ? (
                        <button key={i.id} type="button" className={cn(cls, "w-full text-left")} title={`${text} · ${KIND_WORD[i.kind]}`} onClick={() => void run(a)}>
                          {text}
                        </button>
                      ) : (
                        <span key={i.id} className={cls} title={text}>
                          {text}
                        </span>
                      );
                    })}
                    {list.length > MAX_LINES ? (
                      <button type="button" className="block text-[11px] leading-[14px] text-mute underline" onClick={() => onPick(d)}>
                        {list.length - MAX_LINES} more
                      </button>
                    ) : null}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const DAY_CHOICES = ["14", "30", "60", "90"] as const;

export function CalendarScreen() {
  const filters = useFilters();
  const days = Number(filters.get("days")) > 0 ? Math.min(120, Number(filters.get("days"))) : 30;
  const picked = filters.get("day");
  const kind = (filters.get("kind") as CalendarKind | "all" | null) ?? "all";
  const q = useCall<CalendarList>("calendar.list", { days });
  // GitHub takes a few seconds, so milestones arrive on their own and join the list when they do.
  const milestones = useCall<CalendarMilestones>("calendar.milestones", { days }, { staleTime: 10 * 60_000, retry: false });

  const all = useMemo(() => {
    const seen = new Set<string>();
    const out: CalendarItem[] = [];
    for (const i of [...(q.data?.items ?? []), ...(milestones.data?.items ?? [])]) {
      if (seen.has(i.id)) continue;
      seen.add(i.id);
      out.push(i);
    }
    return out.sort((a, b) => `${a.date} ${a.time ?? "99"}`.localeCompare(`${b.date} ${b.time ?? "99"}`));
  }, [q.data, milestones.data]);
  const items = useMemo(() => all.filter((i) => kind === "all" || i.kind === kind), [all, kind]);

  if (q.isLoading)
    return (
      <Page title="Calendar" tabs={DAY_TABS}>
        <Loading what="Reading dates" />
      </Page>
    );
  if (q.error || !q.data)
    return (
      <Page title="Calendar" tabs={DAY_TABS}>
        <Problem error={q.error} retry={() => q.refetch()} />
      </Page>
    );
  const data = q.data;
  const shown = picked ? items.filter((i) => i.date === picked) : items;
  const ahead = shown.filter((i) => i.date >= data.today);
  const behind = shown.filter((i) => i.date < data.today);
  const count = (k: CalendarKind) => all.filter((i) => i.kind === k).length;
  const sources: CalendarSource[] = data.sources.map((s) => (s.kind === "milestone" && milestones.data ? milestones.data.source : s));

  return (
    <Page
      title="Calendar"
      sub="Dated things MacBolt can read: due dates, scheduled jobs, milestones and releases."
      tabs={DAY_TABS}
      actions={[{ label: "Add a to-do", kind: "nav", to: "/todos" }]}
    >
      <Section title={`${dayLabel(data.from)} to ${dayLabel(data.to)}`} note={`${all.length} dated ${all.length === 1 ? "entry" : "entries"}`}>
        <FilterBar>
          <Chips
            label="Days ahead"
            value={String(days)}
            onChange={(v) => filters.set({ days: v === "30" ? null : v, day: null })}
            options={[...new Set<string>([...DAY_CHOICES, String(days)])].sort((a, b) => Number(a) - Number(b)).map((d) => ({ value: d, label: `${d} days` }))}
          />
          <Chips<CalendarKind | "all">
            label="Kind"
            value={kind}
            onChange={(v) => filters.set({ kind: v === "all" ? null : v })}
            options={[
              { value: "all", label: "All", count: all.length },
              { value: "plan", label: "Plan", count: count("plan") },
              { value: "todo", label: "To-dos", count: count("todo") },
              { value: "job", label: "Jobs", count: count("job") },
              { value: "milestone", label: "Milestones", count: count("milestone") },
              { value: "release", label: "Releases", count: count("release") },
            ]}
          />
          {milestones.isLoading ? <span className="text-xs text-mute" role="status">Asking GitHub for milestones…</span> : null}
        </FilterBar>
        <MonthGrid data={data} items={items} picked={picked} onPick={(d) => filters.set({ day: d })} />
      </Section>
      <Section
        title={picked ? dayLabel(picked) : `Next ${data.days} days`}
        note={
          picked ? (
            <button type="button" className="underline" onClick={() => filters.set({ day: null })}>
              Show every day
            </button>
          ) : (
            `${ahead.length} ahead`
          )
        }
      >
        <DataTable
          rows={picked ? shown : ahead}
          columns={columns}
          rowKey={(i) => i.id}
          rowTo={entryTo}
          projectOf={(i) => i.project}
          tone={(i) => (i.state === "overdue" ? "warn" : undefined)}
          initialSort={{ key: "date" }}
          empty={{
            title: picked ? `Nothing dated on ${dayLabel(picked)}` : `Nothing dated in the next ${data.days} days`,
            body: "Write a date in a plan item or to-do, such as “due 2027-01-15” or “by 15 Jan”, and it shows here. Scheduled launchd jobs, GitHub milestones with a due date and dated CHANGELOG headings show too.",
            action: { label: "Add a to-do", kind: "nav", to: "/todos", tone: "primary" },
          }}
        />
      </Section>
      {!picked && behind.length ? (
        <Section title="Last 7 days" note={`${behind.length} behind`}>
          <DataTable
            rows={behind}
            columns={columns}
            rowKey={(i) => i.id}
            rowTo={entryTo}
            projectOf={(i) => i.project}
            tone={(i) => (i.state === "overdue" ? "warn" : undefined)}
            initialSort={{ key: "date", desc: true }}
          />
        </Section>
      ) : null}
      <Section title="What the calendar reads">
        <DataTable rows={sources} columns={sourceColumns} rowKey={(s) => s.kind} rowTo={(s) => SOURCE_TO[s.kind]?.to} tone={(s) => (s.available ? undefined : "warn")} searchable={false} />
      </Section>
    </Page>
  );
}
