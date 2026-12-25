import { Bars, DataTable, Go, Loading, Problem, Section, fmt, useCall, type Column } from "@/components/bolt";
import {
  Blank, Chips, Clipped, FilterBar, ProjectName, ResultCell, agentTo, clock, eventTone, hookInstalled, localDay, resultWord, shortId, useFilters,
} from "./shared";
import type { AgentRow, EventRow, HooksStatus, Timeline } from "./types";

/** Names every agent row the list knows, so an event says which session it was and not only its id. */
function namer(rows: AgentRow[] | undefined) {
  const byId = new Map((rows ?? []).map((r) => [r.id, r]));
  return (e: EventRow): string => {
    const own = byId.get(e.agent);
    const session = byId.get(e.sessionId);
    if (own && own.kind === "subagent") return `${own.agentType || own.title} in ${session?.title || shortId(e.sessionId)}`;
    if (e.agentType && e.agent !== e.sessionId) return `${e.agentType} in ${session?.title || shortId(e.sessionId)}`;
    return session?.title || shortId(e.sessionId);
  };
}

function countKinds(rows: EventRow[]): { event: string; count: number }[] {
  const m = new Map<string, number>();
  for (const e of rows) m.set(e.event, (m.get(e.event) ?? 0) + 1);
  return [...m.entries()].map(([event, count]) => ({ event, count })).sort((a, b) => b.count - a.count);
}

function columns(name: (e: EventRow) => string): Column<EventRow>[] {
  return [
    { key: "when", header: "When", value: (e) => e.receivedAt, cell: (e) => <span title={fmt.dateTime(e.receivedAt)}>{clock(e.receivedAt)}</span>, mono: true },
    { key: "session", header: "Session", value: (e) => name(e), cell: (e) => <Go to={agentTo(e.agent)}>{name(e)}</Go> },
    { key: "project", header: "Project", value: (e) => e.projectName, cell: (e) => <ProjectName project={e.project} name={e.projectName} known={e.projectKnown} /> },
    { key: "event", header: "Event", value: (e) => e.event },
    { key: "tool", header: "Tool", value: (e) => e.tool, mono: true, cell: (e) => e.tool ?? <Blank /> },
    { key: "detail", header: "Detail", value: (e) => e.detail, cell: (e) => <Clipped text={e.detail} /> },
    { key: "result", header: "Result", value: (e) => resultWord(e.ok, e.event), cell: (e) => <ResultCell ok={e.ok} event={e.event} /> },
  ];
}

/**
 * Every agent's hook events in time order, newest first: a trail to walk, not a dashboard. One day at a time;
 * the bars above pick the day.
 */
export function TimelineTab({ agents, hooks }: { agents: AgentRow[] | undefined; hooks: HooksStatus | undefined }) {
  const filters = useFilters();
  const day = filters.get("day");
  const session = filters.get("session");
  const kind = filters.get("event");
  const args: Record<string, string> = {};
  if (day) args.day = day;
  if (session) args.session = session;
  const today = localDay(new Date());
  // Today's file keeps growing, so it is read again; a past day is settled.
  const q = useCall<Timeline>("agents.timeline", args, { refetchInterval: !day || day === today ? 15_000 : false });
  if (q.isLoading) return <Loading what="Reading the hook events" />;
  if (q.error || !q.data) return <Problem title="The hook events could not be read" error={q.error} retry={() => q.refetch()} />;
  const t = q.data;
  const name = namer(agents);
  const rows = kind ? t.rows.filter((e) => e.event === kind) : t.rows;
  const sessionName = session ? (agents?.find((r) => r.id === session)?.title || shortId(session)) : null;
  const pickedDay = t.day;
  // The core counts kinds over the whole day; with a session picked the chips count that session's rows.
  const kinds = session ? countKinds(t.rows) : t.byEvent;
  const installed = hooks ? hookInstalled(hooks) : false;
  // No event in the whole range: a chart of empty days says nothing the empty state below does not.
  const none = t.byDay.every((d) => d.count === 0) && t.total === 0;
  return (
    <>
      {none ? null : (
        <Section title="Events by day" note={`every session · last ${t.byDay.length} days · pick a day to walk it`}>
          <div className="px-2 pt-2">
            <Bars
              data={t.byDay}
              series={[{ key: "count", label: "Events" }]}
              height={140}
              onPick={(d) => filters.set({ day: String(d.day) === today ? null : String(d.day), event: null })}
            />
          </div>
        </Section>
      )}
      {none ? null : (
      <FilterBar>
        <Chips
          label="Day"
          value={pickedDay}
          options={[
            { value: pickedDay, label: fmt.day(pickedDay), title: pickedDay },
            ...(day ? [{ value: "__today", label: "Back to today" }] : []),
          ]}
          onChange={(v) => filters.set({ day: v === "__today" ? null : v })}
        />
        {kinds.length ? (
          <Chips
            label="Event"
            value={kind ?? "__all"}
            options={[{ value: "__all", label: "All events", count: t.total }, ...kinds.map((b) => ({ value: b.event, label: b.event, count: b.count }))]}
            onChange={(v) => filters.set({ event: v === "__all" ? null : v })}
          />
        ) : null}
        {session ? (
          <Chips
            label="Session"
            value={session}
            options={[{ value: session, label: <>Session: {sessionName} · show all</>, title: "Show every session's events" }]}
            onChange={() => filters.set({ session: null })}
          />
        ) : null}
      </FilterBar>
      )}
      <Section
        title="Trail"
        note={
          <>
            {none ? "none in the last 14 days" : <>
            {t.truncated ? `the newest ${t.rows.length} of ${t.total} events · ` : `${t.total} events · `}
            newest first</>}
            {t.unreadableLines ? ` · ${t.unreadableLines} lines could not be read` : ""}
          </>
        }
      >
        {t.truncated ? (
          <p className="border-b border-hair px-4 py-1.5 text-xs text-mute">
            This day has more events than one screen holds. The oldest {t.total - t.rows.length} are not shown; pick a session to see its whole day.
            {kind ? ` The ${kind} count covers the whole day; the rows are only those among the newest ${t.rows.length}.` : null}
          </p>
        ) : null}
        <DataTable
          id="agents-timeline"
          rows={rows}
          columns={columns(name)}
          rowKey={(e) => e.id}
          rowTo={(e) => agentTo(e.agent)}
          tone={eventTone}
          projectOf={(e) => e.project}
          empty={
            none
              ? {
                  title: `No hook events were recorded in the last ${t.byDay.length || 14} days`,
                  body: installed
                    ? "The hook is installed but has written nothing. The Hooks tab shows its registration and the last event it heard."
                    : "MacBolt's hook writes one line for each prompt, tool call, permission request and subagent. Install it to walk every agent's day here.",
                  action: { label: "Open the Hooks tab", kind: "nav", to: "/agents?view=hooks" },
                }
              : kind && t.rows.length
              ? { title: t.truncated ? `No ${kind} event among the newest ${t.rows.length}` : `No ${kind} event on this day`, action: { label: "Show all events", kind: "nav", to: `/agents?view=timeline${day ? `&day=${day}` : ""}${session ? `&session=${fmt.enc(session)}` : ""}` } }
              : session
                ? { title: "No event from this session on this day", body: "Pick another day above, or show every session's events." }
                : installed
                  ? { title: "No hook event on this day", body: "The hook is installed. Events appear here as sessions run." }
                  : {
                      title: "No hook events for this day",
                      body: "MacBolt's hook writes one line for each prompt, tool call, permission request and subagent. Install it to walk every agent's day here.",
                      action: { label: "Open the Hooks tab", kind: "nav", to: "/agents?view=hooks" },
                    }
          }
        />
      </Section>
    </>
  );
}
