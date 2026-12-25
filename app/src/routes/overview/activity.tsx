import { Bars, DataTable, Go, Loading, Page, Problem, Section, Tag, fmt, type ActionDef, type Column } from "@/components/bolt";
import { Chips, FilterBar, SELECT_CLASS, useFilters } from "@/routes/planning/shared";
import { Dash, Notes, ProjectName, clock, longDay, projectOf, stillReading, useOverview, WORK_COLOR } from "./shared";
import type { ActivityAnswer, ActivityEvent } from "./types";

const columns: Column<ActivityEvent>[] = [
  {
    key: "time",
    header: "Time",
    value: (e) => (e.timed ? Date.parse(e.at) : Date.parse(`${e.day}T00:00:00`)),
    cell: (e) => (
      <span className="font-mono text-xs font-normal">
        {fmt.day(e.day)} {e.timed ? clock(e.at) : ""}
      </span>
    ),
  },
  { key: "what", header: "What", value: (e) => e.what, cell: (e) => <Go to={e.to}>{e.what}</Go> },
  { key: "kind", header: "Kind", value: (e) => e.kind, cell: (e) => <Tag>{e.kind}</Tag> },
  { key: "project", header: "Project", value: (e) => e.projectName, cell: (e) => <ProjectName row={e} /> },
  { key: "by", header: "By", value: (e) => e.by },
  { key: "detail", header: "Detail", value: (e) => e.detail, cell: (e) => e.detail ?? <Dash /> },
];

const RANGES = [7, 14, 30];
const LABELS: Record<string, string> = { Commit: "Commits", Session: "Sessions", "Pull request": "Pull requests", Space: "Spaces", Command: "Commands", Job: "Jobs" };

/** Everything that happened, newest first, under a chart that filters it to a day. */
export function ActivityScreen() {
  const filters = useFilters();
  const asked = Number(filters.get("days"));
  const days = RANGES.includes(asked) ? asked : 14;
  const kind = filters.get("kind");
  const day = filters.get("day");
  const q = useOverview<ActivityAnswer>("overview.activity", { days, day, kind }, true);
  const data = q.data;

  if (q.isLoading)
    return (
      <Page title="Activity">
        <Loading what="Reading commits, sessions, pull requests and jobs" />
      </Page>
    );
  if (q.error || !data)
    return (
      <Page title="Activity">
        <Problem error={q.error} retry={() => q.refetch()} />
      </Page>
    );

  const all = data.kinds.reduce((n, k) => n + k.count, 0);
  // A kind that never happened in this range would only add an empty entry to the legend.
  const seen = data.kinds.filter((k) => data.byDay.some((d) => Number(d[k.key]) > 0));
  const charted = seen.filter((k) => !kind || k.kind === kind);
  const actions: ActionDef[] = day ? [{ label: "See that day by project", kind: "nav", to: `/yesterday?day=${day}` }] : [];
  return (
    <Page title="Activity" sub="What was committed, started, opened, merged and run, newest first." actions={actions}>
      <Notes notes={data.notes} />
      <FilterBar>
        <Chips
          label="Range"
          value={String(days)}
          onChange={(v) => filters.set({ days: v === "14" ? null : v, day: null })}
          options={RANGES.map((n) => ({ value: String(n), label: `${n} days` }))}
        />
        <Chips<string>
          label="Kind"
          value={kind ?? ""}
          onChange={(v) => filters.set({ kind: v || null })}
          options={[
            { value: "", label: "All", count: all },
            ...seen.map((k) => ({ value: k.kind, label: LABELS[k.kind] ?? k.kind, count: k.count })),
          ]}
        />
        <label className="flex items-center gap-1.5 text-xs text-mute">
          Day
          <select className={SELECT_CLASS} aria-label="Day" value={day ?? ""} onChange={(e) => filters.set({ day: e.target.value || null })}>
            <option value="">Every day</option>
            {[...data.byDay].reverse().map((d) => (
              <option key={d.day} value={d.day}>
                {fmt.day(d.day)} ({d.total})
              </option>
            ))}
          </select>
        </label>
      </FilterBar>
      <Section title="By day" note={charted.length ? "Click a bar to see only that day" : undefined}>
        {charted.length ? (
          <Bars data={data.byDay} series={charted.map((k) => ({ key: k.key, label: LABELS[k.kind] ?? k.kind, color: WORK_COLOR[k.key] }))} height={190} onPick={(d) => filters.set({ day: d.day === day ? null : String(d.day) })} />
        ) : (
          <p className="px-4 py-2 text-mute">Nothing of this kind in the last {days} days.</p>
        )}
      </Section>
      <Section
        title={day ? longDay(day) : `Last ${days} days`}
        note={
          data.truncated ? (
            <span>
              The newest {data.events.length.toLocaleString()} of {data.total.toLocaleString()} are listed. Pick a day or a kind to see the rest.
            </span>
          ) : null
        }
        actions={day ? [{ label: "Show every day", kind: "nav", to: `/activity${days === 14 ? "" : `?days=${days}`}` }] : undefined}
      >
        {!data.events.length && stillReading(data.notes, ["commits", "sessions"]) ? (
          <Loading what="Reading what happened" />
        ) : (
          <DataTable
            key={`${day}|${kind}|${days}`}
            rows={data.events}
            columns={columns}
            rowKey={(e) => e.id}
            rowTo={(e) => e.to}
            projectOf={projectOf}
            empty={{
              title: day ? "Nothing was recorded that day" : `Nothing happened in the last ${days} days`,
              body: "Commits, agent sessions, your pull requests, spaces and commands run from MacBolt, and jobs that write a log are listed.",
              action: day || kind ? { label: "Show everything", kind: "nav", to: "/activity" } : undefined,
            }}
          />
        )}
      </Section>
    </Page>
  );
}
