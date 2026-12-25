import { useMemo } from "react";
import { Bars, DataTable, Go, Loading, Mono, Page, Problem, Section, Status, Tag, fmt, type ActionDef, type Column } from "@/components/bolt";
import { Button } from "@/components/ui/button";
import { clearActionLog, useActionLog, type ActionEntry } from "@/lib/actionlog";
import { Chips, FilterBar, SELECT_CLASS, useFilters } from "@/routes/planning/shared";
import { Notes, ProjectName, clock, longDay, projectOf, stillReading, useOverview, WORK_COLOR } from "./shared";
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
  // One fact per column; a column stays out while no listed row has it, so a day of commits shows sizes
  // and a day of sessions shows turns.
  { key: "short", header: "Id", value: (e) => e.short ?? null, mono: true, hideBlank: true },
  { key: "files", header: "Files", value: (e) => e.files ?? null, align: "right", hideBlank: true },
  { key: "additions", header: "Added", value: (e) => e.additions ?? null, align: "right", hideBlank: true },
  { key: "deletions", header: "Removed", value: (e) => e.deletions ?? null, align: "right", hideBlank: true },
  { key: "merge", header: "Merge", value: (e) => (e.merge ? "Yes" : null), hideBlank: true },
  { key: "turns", header: "Turns", value: (e) => e.turns ?? null, align: "right", hideBlank: true },
  { key: "model", header: "Model", value: (e) => e.model ?? null, mono: true, hideBlank: true },
  { key: "branch", header: "Branch", value: (e) => e.branch ?? null, mono: true, hideBlank: true },
  { key: "base", header: "Into", value: (e) => e.base ?? null, mono: true, hideBlank: true },
  { key: "steps", header: "Steps", value: (e) => e.steps ?? null, align: "right", hideBlank: true },
  { key: "failed", header: "Did not start", value: (e) => e.failed || null, align: "right", hideBlank: true },
  { key: "command", header: "Command", value: (e) => e.command ?? null, mono: true, hideBlank: true },
  { key: "lines", header: "Log lines", value: (e) => e.lines ?? null, align: "right", hideBlank: true },
  { key: "exit", header: "Exit", value: (e) => e.exit ?? null, hideBlank: true },
];

const ranColumns: Column<ActionEntry>[] = [
  { key: "when", header: "When", value: (e) => e.at, cell: (e) => <span className="font-mono text-xs font-normal">{fmt.dateTime(e.at)}</span> },
  { key: "what", header: "What", value: (e) => e.label },
  { key: "cmd", header: "Command", value: (e) => e.cmd, cell: (e) => <Mono>{e.cmd}</Mono> },
  {
    key: "result",
    header: "Result",
    value: (e) => (e.ok ? "Done" : "Failed"),
    cell: (e) => <Status tone={e.ok ? "go" : "stop"}>{e.ok ? "Done" : "Failed"}</Status>,
  },
  { key: "message", header: "Message", value: (e) => e.message },
  { key: "ms", header: "Took", align: "right", value: (e) => e.ms, cell: (e) => <span className="font-mono text-xs">{fmt.duration(Math.round(e.ms / 1000)) || `${e.ms} ms`}</span> },
  {
    key: "details",
    header: "Details",
    value: (e) => (e.output || Object.keys(e.args).length ? "Details" : ""),
    plain: true,
    cell: (e) =>
      e.output || Object.keys(e.args).length ? (
        <details className="whitespace-normal" onClick={(ev) => ev.stopPropagation()}>
          <summary className="cursor-pointer text-xs underline decoration-hair underline-offset-2">Details</summary>
          <div className="mt-1 space-y-1">
            {Object.keys(e.args).length ? <pre className="max-w-[60ch] overflow-auto font-mono text-xs whitespace-pre-wrap">{JSON.stringify(e.args, null, 1)}</pre> : null}
            {e.output ? <pre className="max-h-64 max-w-[80ch] overflow-auto rounded-sm bg-tint p-2 font-mono text-xs whitespace-pre-wrap">{e.output}</pre> : null}
          </div>
        </details>
      ) : null,
  },
];

/** Every change and launch MacBolt sent, newest first, with its answer. Kept on this Mac, not in the core. */
export function RanSection() {
  const log = useActionLog();
  const rows = useMemo(() => [...log].reverse(), [log]);
  return (
    <Section
      title="What MacBolt ran"
      note={
        rows.length ? (
          <>
            <span>{rows.length === 1 ? "1 action" : `${rows.length} actions`}, newest first</span>
            <Button size="xs" variant="outline" className="border-stop text-stop hover:bg-stop-soft" onClick={() => clearActionLog()}>
              Clear
            </Button>
          </>
        ) : undefined
      }
    >
      <DataTable id="activity.ran"
        rows={rows}
        columns={ranColumns}
        rowKey={(e) => e.id}
        tone={(e) => (e.ok ? undefined : "stop")}
        empty={{ title: "MacBolt has not run anything yet", body: "Every change and launch sent from a button is listed here with its answer, so a failure can be read back after its message is gone." }}
      />
    </Section>
  );
}

const RANGES = [7, 14, 30];
const LABELS: Record<string, string> = { Commit: "Commits", Session: "Sessions", "Pull request": "Pull requests", Space: "Spaces", Command: "Commands", Job: "Jobs" };
/** "4 PM" or "16", the way this Mac writes the hour. */
const hourWords = (h: number) => new Date(2000, 0, 1, h).toLocaleTimeString(undefined, { hour: "numeric" });

/** How many days before today a `YYYY-MM-DD` day is, on this Mac's calendar; 0 for anything unreadable. */
export function daysBack(day: string | null, now = new Date()): number {
  const m = day ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(day) : null;
  if (!m) return 0;
  const then = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.max(0, Math.round((today.getTime() - then.getTime()) / 86_400_000));
}

/** The range to read: the one asked for (14 days unless said), widened to the smallest that holds a picked
 * day, since the core leaves out every row before the range and the day would read as empty. */
export function rangeFor(asked: number, day: string | null, now = new Date()): number {
  const chosen = RANGES.includes(asked) ? asked : 14;
  const need = day ? daysBack(day, now) + 1 : 0;
  return RANGES.find((n) => n >= Math.max(chosen, need)) ?? RANGES[RANGES.length - 1];
}

/** Everything that happened, newest first, under a chart that filters it to a day. */
export function ActivityScreen() {
  const filters = useFilters();
  const wantKind = filters.get("kind");
  const wantDay = filters.get("day");
  const wantDays = rangeFor(Number(filters.get("days")), wantDay);
  // One hour of a day, from a bar on Today or Yesterday. Only with a day: an hour of every day means nothing here.
  const hourAsked = Number(filters.get("hour"));
  const wantHour = wantDay && filters.get("hour") !== null && Number.isInteger(hourAsked) && hourAsked >= 0 && hourAsked < 24 ? hourAsked : null;
  const q = useOverview<ActivityAnswer>("overview.activity", { days: wantDays, day: wantDay, hour: wantHour, kind: wantKind }, true);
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
        <RanSection />
      </Page>
    );

  // While a newly picked filter is read, the last answer stays on screen: its title, words and links then
  // name that answer's own filters, so the rows of one day never sit under another day's name.
  const reading = q.isPlaceholderData;
  const [days, day, hour, kind] = reading ? [data.days, data.day, data.hour, data.kind] : [wantDays, wantDay, wantHour, wantKind];
  const all = data.kinds.reduce((n, k) => n + k.count, 0);
  // A kind that never happened in this range would only add an empty entry to the legend.
  const seen = data.kinds.filter((k) => data.byDay.some((d) => Number(d[k.key]) > 0));
  const charted = seen.filter((k) => !kind || k.kind === kind);
  const actions: ActionDef[] = day ? [{ label: "See that day by project", kind: "nav", to: `/yesterday?day=${day}` }] : [];
  const kindWords = kind ? (LABELS[kind] ?? kind).toLowerCase() : null;
  const range = `?days=${days}`;
  const whole = `/activity${range}${day ? `&day=${day}` : ""}${kind ? `&kind=${fmt.enc(kind)}` : ""}`;
  // The hour bars on Today and Yesterday count prompts too, but prompts are not timeline rows: an hour
  // picked for its prompts leads on to the prompt history screen, which lists the day's.
  const hourActions: ActionDef[] = hour == null ? [] : [{ label: "Show the whole day", kind: "nav", to: whole }, { label: "Prompts typed that day", kind: "nav", to: `/prompts?day=${day}` }];
  return (
    <Page title="Activity" sub="What was committed, started, opened, merged and run, newest first." actions={actions}>
      <Notes notes={data.notes} reads={data.reads} />
      <FilterBar>
        <Chips
          label="Range"
          value={String(wantDays)}
          onChange={(v) => filters.set({ days: v === "14" ? null : v, day: null, hour: null })}
          options={RANGES.map((n) => ({ value: String(n), label: `${n} days` }))}
        />
        <Chips<string>
          label="Kind"
          value={wantKind ?? ""}
          onChange={(v) => filters.set({ kind: v || null })}
          options={[
            { value: "", label: "All", count: all },
            ...seen.map((k) => ({ value: k.kind, label: LABELS[k.kind] ?? k.kind, count: k.count })),
          ]}
        />
        <label className="flex items-center gap-1.5 text-xs text-mute">
          Day
          <select className={SELECT_CLASS} aria-label="Day" value={wantDay ?? ""} onChange={(e) => filters.set({ day: e.target.value || null, hour: null })}>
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
          <Bars data={data.byDay} series={charted.map((k) => ({ key: k.key, label: LABELS[k.kind] ?? k.kind, color: WORK_COLOR[k.key] }))} height={190} onPick={(d) => filters.set({ day: d.day === day ? null : String(d.day), hour: null })} />
        ) : (
          <p className="px-4 py-2 text-mute">{kindWords ? `No ${kindWords} in the last ${days} days.` : `Nothing in the last ${days} days.`}</p>
        )}
      </Section>
      <Section
        title={day ? (hour == null ? longDay(day) : `${longDay(day)}, ${hourWords(hour)}`) : `Last ${days} days`}
        note={
          reading ? (
            <span role="status">Reading {wantDay ? fmt.day(wantDay) : `the last ${wantDays} days`}…</span>
          ) : data.truncated ? (
            <span>
              The newest {data.events.length.toLocaleString()} of {data.total.toLocaleString()} are listed. Pick a day or a kind to see the rest.
            </span>
          ) : null
        }
        actions={day ? [...hourActions, { label: "Show every day", kind: "nav", to: `/activity${days === 14 ? "" : range}${kind ? `${days === 14 ? "?" : "&"}kind=${fmt.enc(kind)}` : ""}` }] : undefined}
      >
        {!data.events.length && stillReading(data.notes, ["commits", "sessions"]) ? (
          <Loading what="Reading what happened" />
        ) : (
          <DataTable id="activity.events"
            key={`${day}|${hour}|${kind}|${days}`}
            rows={data.events}
            columns={columns}
            rowKey={(e) => e.id}
            rowTo={(e) => e.to}
            projectOf={projectOf}
            empty={{
              title:
                hour != null
                  ? `Nothing ${kindWords ? `of kind ${kindWords} ` : ""}was recorded at ${hourWords(hour)} that day`
                  : day
                    ? kindWords
                      ? `No ${kindWords} were recorded that day`
                      : "Nothing was recorded that day"
                    : kindWords
                      ? `No ${kindWords} in the last ${days} days`
                      : `Nothing happened in the last ${days} days`,
              body:
                hour != null
                  ? "Prompts typed are counted on the hour chart but listed on the prompt history screen, and a job known by its day alone has no hour."
                  : "Commits, agent sessions, your pull requests, spaces and commands run from MacBolt, and jobs that write a log are listed.",
              action: hour != null ? { label: "Prompts typed that day", kind: "nav", to: `/prompts?day=${day}` } : day || kind ? { label: "Show everything", kind: "nav", to: "/activity" } : undefined,
            }}
          />
        )}
      </Section>
      <RanSection />
    </Page>
  );
}
